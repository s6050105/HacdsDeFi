/* =============================================================================
   app-update.js —— 钱包自身的更新检测 / 下载（2026-12-22 v0.5.1）

   需求
   ----
   「钱包添加一个更新检测功能，检测到 GitHub 有更新版本，提示是否下载更新。」

   与 updatecheck.js 的区别
   ----
   updatecheck.js 管的是**全节点可执行文件**（安装包自带一份，比对官网 manifest，
   有新版就静默下载、下次启动替换）。
   本文件管的是**钱包客户端自己**（比对 GitHub Release 的 tag，**不静默**，
   必须用户确认才下载，下载完由用户点「立即安装」）。

   设计要点
   ----
   1. 版本来源是 GitHub Releases API（/releases/latest），只认正式版：
      draft / prerelease 天然被 latest 排除。
   2. 国内直连 api.github.com 常被重置，所以走**镜像候选列表**：
      gh-proxy.com → ghproxy.net → 直连。任一成功即用，全失败就报错给 UI，
      不影响钱包本身（更新是增强，不是依赖）。
   3. 资产按平台/架构挑：
        win32  → HacdsDeFi-Setup-*.exe（安装版，推荐）/ HacdsDeFi-*-x64-fullnode.exe（免安装）
        darwin → *.dmg
   4. 下载**流式写盘**并回报进度；用 GitHub 资产自带的 `digest`（sha256:…）校验，
      不匹配就删掉，绝不把坏包交给用户。
   5. 下载产物落在 userData/updates/，不覆盖正在运行的任何文件 ——
      安装/替换交给安装程序或用户手动操作，避免「覆盖正在运行 exe」失败。
   6. 「稍后」记住被跳过的版本（userData/app-update.json），
      同一版本不再每次开钱包都弹，直到出现更新的版本或用户手动检查。
   ============================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { URL } = require('url');

const REPO = 's6050105/HacdsDeFi';

/* API 候选源。
 * 主源是 gh-proxy 反代（国内实测 200），直连放最后 ——
 * 直连在国内容易 ECONNRESET，但海外用户/有代理时它最可靠。 */
const API_URLS = [
  `https://gh-proxy.com/https://api.github.com/repos/${REPO}/releases/latest`,
  `https://ghproxy.net/https://api.github.com/repos/${REPO}/releases/latest`,
  `https://api.github.com/repos/${REPO}/releases/latest`,
];

/* 下载镜像前缀。空串表示直连。 */
const DL_MIRRORS = [
  'https://gh-proxy.com/',
  'https://ghproxy.net/',
  '',
];

const UA = 'HacdsDeFi-wallet-app-updater';

/* ---------------- 基础工具 ---------------- */

/** 语义化版本比较：a > b 返回正数。忽略前缀 v 与预发布后缀（1.2.3-beta → 1.2.3）。 */
function cmpVer(a, b) {
  const norm = (v) => String(v || '').replace(/^v/i, '').split(/[-+]/)[0].split('.').map((x) => parseInt(x, 10) || 0);
  const pa = norm(a), pb = norm(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex').toLowerCase()));
    s.on('error', reject);
  });
}

/** GET 一个 URL，跟随重定向，返回 Buffer（带超时与大小上限）。 */
function fetchBuffer(url, { timeoutMs = 15000, maxBytes = 4 * 1024 * 1024, redirects = 4 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    let u;
    try { u = new URL(url); } catch (e) { return done(reject, new Error('bad url')); }
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(url, {
      timeout: timeoutMs,
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects <= 0) return done(reject, new Error('too many redirects'));
        return fetchBuffer(new URL(res.headers.location, url).toString(),
          { timeoutMs, maxBytes, redirects: redirects - 1 }).then((b) => done(resolve, b), (e) => done(reject, e));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return done(reject, new Error('HTTP ' + res.statusCode));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) { req.destroy(); return done(reject, new Error('响应过大')); }
        chunks.push(c);
      });
      res.on('end', () => done(resolve, Buffer.concat(chunks)));
    });
    req.on('timeout', () => { req.destroy(); done(reject, new Error('超时')); });
    req.on('error', (e) => done(reject, e));
  });
}

/* ---------------- 主类 ---------------- */

class AppUpdater {
  /**
   * @param {object} opts
   * @param {string} opts.currentVersion 当前客户端版本（默认取 app.getVersion()）
   * @param {string} opts.stateDir       userData 目录（存状态与下载产物）
   * @param {function} opts.log          日志回调
   * @param {function} opts.onProgress   (progress) => void
   */
  constructor(opts) {
    this.currentVersion = String(opts.currentVersion || '0.0.0');
    this.stateDir = opts.stateDir;
    this.downloadDir = path.join(opts.stateDir, 'updates');
    this.statePath = path.join(opts.stateDir, 'app-update.json');
    this.log = opts.log || (() => {});
    this.onProgress = opts.onProgress || (() => {});
    this.platform = opts.platform || process.platform;
    this.arch = opts.arch || process.arch;
    this._cancel = false;
    this._downloading = null;   // 正在下载的 { version, file, got, total }
    this._lastCheck = null;     // 最近一次检查结果（供 UI 直接读，不重复打网络）
  }

  /* ---- 状态读写 ---- */

  _readState() {
    try {
      return JSON.parse(fs.readFileSync(this.statePath, 'utf8')) || {};
    } catch (e) { return {}; }
  }

  _writeState(patch) {
    try {
      const s = Object.assign(this._readState(), patch);
      fs.mkdirSync(this.stateDir, { recursive: true });
      fs.writeFileSync(this.statePath, JSON.stringify(s, null, 2));
      return s;
    } catch (e) {
      this.log('[app-update] 写状态失败：' + e.message);
      return null;
    }
  }

  /** 记住「这个版本用户说了稍后」，同一版本不再自动弹。 */
  skip(version) {
    this._writeState({ skippedVersion: String(version || '') });
    return { ok: true };
  }

  /** 供设置页展示：当前版本 / 上次检查结果 / 已下载文件 / 被跳过的版本。 */
  info() {
    const st = this._readState();
    let downloaded = [];
    try {
      downloaded = fs.readdirSync(this.downloadDir)
        .filter((f) => /\.(exe|dmg|zip)$/i.test(f))
        .map((f) => {
          const p = path.join(this.downloadDir, f);
          const s = fs.statSync(p);
          return { name: f, path: p, size: s.size, at: s.mtimeMs };
        })
        .sort((a, b) => b.at - a.at);
    } catch (e) { /* 目录不存在 */ }
    return {
      currentVersion: this.currentVersion,
      platform: this.platform,
      arch: this.arch,
      lastCheck: st.lastCheck || 0,
      skippedVersion: st.skippedVersion || '',
      latest: this._lastCheck,
      downloaded,
      downloading: this._downloading,
      downloadDir: this.downloadDir,
    };
  }

  /* ---- 检查更新 ----
   * @param {object} opts
   *   minIntervalMs  节流（默认 12 小时；手动检查传 0）
   *   force          忽略节流
   */
  async check({ minIntervalMs = 12 * 3600 * 1000, force = false } = {}) {
    const st = this._readState();
    if (!force && st.lastCheck && Date.now() - st.lastCheck < minIntervalMs) {
      return { ok: true, skipped: true, reason: 'too_soon', lastCheck: st.lastCheck,
               current: this.currentVersion, latest: st.latestVersion || '', hasUpdate: !!st.hasUpdate };
    }

    // ① 取 release 元数据（多源）
    let rel = null, usedUrl = null, lastErr = '';
    for (const u of API_URLS) {
      try {
        const buf = await fetchBuffer(u);
        rel = JSON.parse(buf.toString('utf8'));
        usedUrl = u;
        break;
      } catch (e) {
        lastErr = e.message;
        this.log('[app-update] 源失败（' + u.split('/')[2] + '）：' + e.message);
      }
    }
    if (!rel || !rel.tag_name) {
      this._writeState({ lastCheck: Date.now() });
      const r = { ok: false, reason: 'network', error: lastErr || 'no release',
                  current: this.currentVersion };
      this._lastCheck = r;
      return r;
    }

    const latest = String(rel.tag_name).replace(/^v/i, '');
    const hasUpdate = cmpVer(latest, this.currentVersion) > 0;

    // ② 挑资产
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const picked = this._pickAssets(assets, latest);

    const data = {
      ok: true,
      current: this.currentVersion,
      latest,
      hasUpdate,
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      notes: String(rel.body || '').slice(0, 4000),
      htmlUrl: rel.html_url || `https://github.com/${REPO}/releases`,
      publishedAt: rel.published_at || '',
      assets: picked,
      source: usedUrl,
      skippedVersion: st.skippedVersion || '',
      at: Date.now(),
    };
    this._writeState({
      lastCheck: Date.now(), latestVersion: latest, hasUpdate,
    });
    this._lastCheck = data;
    this.log('[app-update] 当前 ' + this.currentVersion + '，最新 ' + latest +
      (hasUpdate ? '（有更新）' : '（已是最新）'));
    return data;
  }

  /** 从资产列表里按平台挑出「安装版 / 免安装版」。 */
  _pickAssets(assets, version) {
    const want = this.platform === 'darwin' ? ['.dmg', '.zip'] : ['.exe'];
    const list = assets.filter((a) => {
      const n = String(a.name || '').toLowerCase();
      return want.some((ext) => n.endsWith(ext));
    });
    const pack = (a) => (a ? {
      name: a.name,
      url: a.browser_download_url,
      size: a.size,
      sha256: String(a.digest || '').replace(/^sha256:/i, '').toLowerCase(),
    } : null);

    if (this.platform === 'darwin') {
      // dmg 优先，zip 兜底
      const dmg = list.find((a) => /\.dmg$/i.test(a.name));
      const zip = list.find((a) => /\.zip$/i.test(a.name));
      return { primary: pack(dmg || zip), alt: pack(dmg ? zip : null) };
    }

    // Windows：安装版（NSIS）优先 —— 能原地升级，不用手动换文件
    const setup = list.find((a) => /setup/i.test(a.name));
    const portable = list.find((a) => !/setup/i.test(a.name));
    const a = pack(setup || portable);
    const b = pack(setup ? portable : null);
    if (a) a.kind = setup ? 'setup' : 'portable';
    if (b) b.kind = 'portable';
    return { primary: a, alt: b };
  }

  /* ---- 下载 ---- */

  /**
   * 下载指定资产到 userData/updates/。
   * @param {object} asset { name, url, size, sha256 }
   */
  async download(asset) {
    if (this._downloading) {
      return { ok: false, reason: 'busy', error: '已有下载任务在进行' };
    }
    if (!asset || !asset.url || !asset.name) {
      return { ok: false, reason: 'bad_asset', error: '资产信息不完整' };
    }
    // 文件名做白名单化，防止 ../../ 之类的路径穿越
    const safeName = path.basename(String(asset.name)).replace(/[^\w.\-]/g, '_');
    const outPath = path.join(this.downloadDir, safeName);
    const partPath = outPath + '.part';

    // 同样文件名 + 大小一致 + 哈希对得上 → 直接复用，不重复下载 120 MB
    try {
      if (fs.existsSync(outPath) && asset.size && fs.statSync(outPath).size === asset.size) {
        if (!asset.sha256 || (await sha256File(outPath)) === asset.sha256) {
          this.log('[app-update] 已存在校验通过的安装包，直接复用：' + safeName);
          return { ok: true, reused: true, path: outPath, name: safeName, size: asset.size };
        }
      }
    } catch (e) { /* 校验失败就重下 */ }

    try { fs.mkdirSync(this.downloadDir, { recursive: true }); } catch (e) {}

    // 镜像前缀只对 GitHub 域名有意义：hacds.com 或别的 CDN 拼上前缀只会 404/403。
    const isGithub = /^https:\/\/[^/]*github(usercontent)?\.com\//i.test(String(asset.url));
    const mirrors = isGithub ? DL_MIRRORS : [''];

    this._cancel = false;
    let lastErr = '';
    for (const prefix of mirrors) {
      const url = prefix + asset.url;
      try {
        const info = await this._downloadOne(url, partPath, safeName, asset.size || 0);
        // 校验
        let hash = '';
        if (asset.sha256) {
          hash = await sha256File(partPath);
          if (hash !== asset.sha256) {
            this.log('[app-update] SHA256 不匹配，丢弃该文件（期望 ' +
              asset.sha256.slice(0, 10) + '… 实得 ' + hash.slice(0, 10) + '…）');
            try { fs.unlinkSync(partPath); } catch (e) {}
            lastErr = 'hash mismatch';
            continue;
          }
        }
        // 原子改名
        try { fs.renameSync(partPath, outPath); } catch (e) {
          fs.copyFileSync(partPath, outPath);
          try { fs.unlinkSync(partPath); } catch (e2) {}
        }
        this._downloading = null;
        this.log('[app-update] 下载完成 ' + safeName + '（' + (info.got / 1024 / 1024).toFixed(1) + ' MB）');
        this.onProgress({ phase: 'done', got: info.got, total: info.total, pct: 100, name: safeName, path: outPath });
        return { ok: true, path: outPath, name: safeName, size: info.got, sha256: hash };
      } catch (e) {
        lastErr = e.message;
        try { if (fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch (e2) {}
        if (this._cancel) {
          this._downloading = null;
          this.onProgress({ phase: 'cancelled', pct: 0 });
          return { ok: false, reason: 'cancelled' };
        }
        this.log('[app-update] 下载源失败（' + (prefix ? prefix.split('/')[2] : '直连') + '）：' + e.message);
      }
    }
    this._downloading = null;
    return { ok: false, reason: 'download_failed', error: lastErr };
  }

  /** 单源下载，流式写盘并回报进度。 */
  _downloadOne(url, partPath, name, expectSize) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      let u;
      try { u = new URL(url); } catch (e) { return done(reject, new Error('bad url')); }
      const mod = u.protocol === 'http:' ? http : https;
      const req = mod.get(url, {
        timeout: 60000,
        headers: { 'User-Agent': UA },
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          // 重定向目标可能仍是镜像前缀形式，简单跟随即可
          return this._downloadOne(new URL(res.headers.location, url).toString(), partPath, name, expectSize)
            .then((v) => done(resolve, v), (e) => done(reject, e));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return done(reject, new Error('HTTP ' + res.statusCode));
        }
        const total = Number(res.headers['content-length'] || expectSize || 0);
        const ws = fs.createWriteStream(partPath);
        let got = 0;
        this._downloading = { name, got: 0, total, pct: 0, startedAt: Date.now() };
        let lastTick = 0;
        res.on('data', (c) => {
          got += c.length;
          ws.write(c);
          this._downloading.got = got;
          const now = Date.now();
          // 200ms 推一次，避免 IPC 刷爆
          if (now - lastTick > 200) {
            lastTick = now;
            const pct = total ? Math.min(99, Math.floor((got / total) * 100)) : 0;
            this._downloading.pct = pct;
            this.onProgress({ phase: 'downloading', name, got, total, pct });
          }
          if (this._cancel) {
            req.destroy();
            ws.end();
            done(reject, new Error('cancelled'));
          }
        });
        res.on('end', () => {
          ws.end(() => {
            if (expectSize && got !== expectSize) {
              return done(reject, new Error('大小不符（期望 ' + expectSize + ' 实得 ' + got + '）'));
            }
            done(resolve, { got, total: total || got });
          });
        });
        res.on('error', (e) => { try { ws.end(); } catch (e2) {} done(reject, e); });
      });
      req.on('timeout', () => { req.destroy(); done(reject, new Error('超时')); });
      req.on('error', (e) => done(reject, e));
    });
  }

  cancel() {
    if (this._downloading) {
      this._cancel = true;
      return { ok: true };
    }
    return { ok: false, reason: 'idle' };
  }
}

module.exports = { AppUpdater, cmpVer };
