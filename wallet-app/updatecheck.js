/* =============================================================================
   updatecheck.js —— 检查官网是否有更新的全节点，有就下载覆盖

   需求
   ----
   「自动下载官网最新的全节点（打包一个当前最新版，与官网的最新版本进行对比，
     如果官网新就下载覆盖，防止连不上 github 的情况也要能正常使用）」

   设计
   ----
   1. **安装包自带一份可用的节点** → 连不上 GitHub 也能正常跑。
      这是「防止连不上」的核心，不是可选项。

   2. **启动时后台检查更新** → 有新版才下载。
      用 manifest（版本 + SHA256 + URL）判断，不靠文件名。

   3. **校验之后才替换** → 下载到 .new 文件，SHA256 对上了才原子改名覆盖。
      中途断网 / CDN 返回错误页 / 被篡改，都不会破坏现有可用的节点。

   4. **失败静默** → 更新是增强，不是依赖。检查失败只是少一次升级，
      绝不能让钱包启动失败或弹错误框骚扰用户。

   5. **替换只在下次启动生效** → 运行中的 fullnode.exe 被系统锁定（Windows），
      当前进程无法覆盖。下载完成后写标记，下次启动时在拉起节点前替换。
   ============================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

/* 更新源的候选清单。
   第一个是自建服务（可控、国内可达），第二个是 GitHub 兜底。
   两个都失败就用安装包自带的版本。 */
const MANIFEST_URLS = [
  'https://api.hacds.com/node/manifest.json',
  'https://raw.githubusercontent.com/s6050105/HacdsDeFi/main/node-manifest.json',
];

/** 下载到内存，带超时和大小上限（防止被塞一个巨大的文件把磁盘写满）。 */
function fetchBuffer(url, { timeoutMs = 60000, maxBytes = 200 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
    try {
      const req = https.get(url, {
        timeout: timeoutMs,
        headers: { 'User-Agent': 'HacdsDeFi-wallet-updater' },
      }, (res) => {
        // 跟随重定向（GitHub release 会 302 到 CDN）
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return fetchBuffer(res.headers.location, { timeoutMs, maxBytes })
            .then((b) => done(resolve, b), (e) => done(reject, e));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return done(reject, new Error('HTTP ' + res.statusCode));
        }
        const chunks = [];
        let total = 0;
        res.on('data', (c) => {
          total += c.length;
          if (total > maxBytes) {
            req.destroy();
            return done(reject, new Error('文件过大，已中止'));
          }
          chunks.push(c);
        });
        res.on('end', () => done(resolve, Buffer.concat(chunks)));
      });
      req.on('timeout', () => { req.destroy(); done(reject, new Error('超时')); });
      req.on('error', (e) => done(reject, e));
    } catch (e) {
      done(reject, e);
    }
  });
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}

/** 读本地节点文件的版本（跑 `--version` 取输出里的 vX.Y.Z）。取不到返回 null。 */
function localNodeVersion(exePath) {
  try {
    if (!fs.existsSync(exePath)) return null;
    const r = spawnSync(exePath, ['--version'], {
      timeout: 4000, windowsHide: true, encoding: 'utf8',
    });
    const out = String((r.stdout || '') + (r.stderr || ''));
    const m = /v?(\d+\.\d+\.\d+)/.exec(out);
    return m ? m[1] : null;
  } catch (e) {
    return null;
  }
}

/** 语义化版本比较。a > b 返回正数。 */
function cmpVer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d;
  }
  return 0;
}

class NodeUpdater {
  /**
   * @param {object} opts
   * @param {string} opts.binDir    节点所在目录（resources/bin）
   * @param {string} opts.stateDir  存放下载临时文件与标记的目录（userData）
   * @param {function} opts.log     日志回调
   */
  constructor(opts) {
    this.binDir = opts.binDir;
    this.stateDir = opts.stateDir;
    this.log = opts.log || (() => {});
    this.exePath = path.join(this.binDir, 'fullnode.exe');
    this.pendingPath = path.join(this.stateDir, 'fullnode.exe.new');
    this.pendingMeta = path.join(this.stateDir, 'fullnode.pending.json');
    this.stampPath = path.join(this.stateDir, 'update-check.json');
  }

  /* ---- 启动时：先把上次下载好的新版本落地 ---- */
  applyPending() {
    try {
      if (!fs.existsSync(this.pendingPath) || !fs.existsSync(this.pendingMeta)) {
        return { applied: false };
      }
      const meta = JSON.parse(fs.readFileSync(this.pendingMeta, 'utf8'));

      // 再校验一次 —— 文件可能在磁盘上躺了几周，也可能被杀毒软件动过
      const buf = fs.readFileSync(this.pendingPath);
      if (sha256(buf) !== String(meta.sha256 || '').toLowerCase()) {
        this.log('[update] 待安装的节点文件校验失败，丢弃');
        fs.unlinkSync(this.pendingPath);
        fs.unlinkSync(this.pendingMeta);
        return { applied: false, reason: 'hash_mismatch' };
      }

      // 备份当前版本，替换失败可回滚
      const bak = this.exePath + '.bak';
      try {
        if (fs.existsSync(this.exePath)) fs.copyFileSync(this.exePath, bak);
        fs.copyFileSync(this.pendingPath, this.exePath);
        fs.unlinkSync(this.pendingPath);
        fs.unlinkSync(this.pendingMeta);
        this.log('[update] 已应用新节点 ' + (meta.version || '') + '（旧版备份在 fullnode.exe.bak）');
        return { applied: true, version: meta.version };
      } catch (e) {
        // 覆盖失败（文件被占用 / 权限不足）：保留 pending，下次再试
        this.log('[update] 应用失败，保留待安装文件：' + e.message);
        return { applied: false, reason: 'write_failed' };
      }
    } catch (e) {
      this.log('[update] applyPending 异常：' + e.message);
      return { applied: false, reason: 'exception' };
    }
  }

  /* ---- 后台检查更新 ---- */
  async check({ minIntervalMs = 24 * 3600 * 1000 } = {}) {
    try {
      // 24 小时节流：别每次开钱包都打网络
      try {
        if (fs.existsSync(this.stampPath)) {
          const st = JSON.parse(fs.readFileSync(this.stampPath, 'utf8'));
          if (st && st.lastCheck && Date.now() - st.lastCheck < minIntervalMs) {
            return { skipped: true, reason: 'too_soon', lastCheck: st.lastCheck };
          }
        }
      } catch (e) { /* 读不到就正常检查 */ }

      fs.mkdirSync(this.stateDir, { recursive: true });

      // ① 取 manifest（逐个候选试）
      let manifest = null, usedUrl = null;
      for (const u of MANIFEST_URLS) {
        try {
          const buf = await fetchBuffer(u, { timeoutMs: 15000, maxBytes: 1024 * 1024 });
          manifest = JSON.parse(buf.toString('utf8'));
          usedUrl = u;
          break;
        } catch (e) {
          this.log('[update] manifest 失败（' + u + '）：' + e.message);
        }
      }
      if (!manifest) {
        this._stamp();
        return { ok: false, reason: 'no_manifest' };
      }

      const remoteVer = String(manifest.version || '');
      const localVer = localNodeVersion(this.exePath);
      if (!remoteVer) {
        this._stamp();
        return { ok: false, reason: 'bad_manifest' };
      }

      // ② 比较版本
      if (localVer && cmpVer(remoteVer, localVer) <= 0) {
        this._stamp();
        this.log('[update] 节点已是最新 ' + localVer);
        return { ok: true, upToDate: true, version: localVer };
      }

      // ③ 下载
      this.log('[update] 发现新节点 ' + remoteVer +
        '（本地 ' + (localVer || '未知') + '），开始下载…');
      const ok = await this.download(manifest, remoteVer);
      this._stamp();
      return ok;
    } catch (e) {
      this.log('[update] 检查异常：' + e.message);
      return { ok: false, reason: 'exception' };
    }
  }

  /** 下载并校验，成功则落到 pendingPath，等下次启动应用。 */
  async download(manifest, version) {
    const url = manifest.url || manifest.download_url;
    const expect = String(manifest.sha256 || '').toLowerCase();
    if (!url || !expect) {
      this.log('[update] manifest 缺少 url 或 sha256，拒绝下载');
      return { ok: false, reason: 'bad_manifest' };
    }
    try {
      const buf = await fetchBuffer(url, { timeoutMs: 180000 });
      const got = sha256(buf);
      if (got !== expect) {
        this.log('[update] SHA256 不匹配，丢弃（期望 ' + expect.slice(0, 12) +
          '… 实得 ' + got.slice(0, 12) + '…）');
        return { ok: false, reason: 'hash_mismatch' };
      }
      fs.mkdirSync(this.stateDir, { recursive: true });
      fs.writeFileSync(this.pendingPath, buf);
      fs.writeFileSync(this.pendingMeta, JSON.stringify({
        version, sha256: got, downloadedAt: Date.now(), url,
      }, null, 2));
      this.log('[update] 下载完成 ' + version + '（' +
        (buf.length / 1024 / 1024).toFixed(1) + ' MB），下次启动生效');
      return { ok: true, downloaded: true, version, bytes: buf.length };
    } catch (e) {
      this.log('[update] 下载失败：' + e.message);
      return { ok: false, reason: 'download_failed' };
    }
  }

  _stamp() {
    try {
      fs.mkdirSync(this.stateDir, { recursive: true });
      fs.writeFileSync(this.stampPath, JSON.stringify({ lastCheck: Date.now() }));
    } catch (e) { /* 忽略 */ }
  }

  /** 供 UI 显示：当前版本 / 待安装版本 / 数据目录大小。 */
  info() {
    let pending = null;
    try {
      if (fs.existsSync(this.pendingMeta)) {
        pending = JSON.parse(fs.readFileSync(this.pendingMeta, 'utf8'));
      }
    } catch (e) { /* 忽略 */ }
    return {
      currentVersion: localNodeVersion(this.exePath),
      pending,
      exePath: this.exePath,
    };
  }
}

module.exports = { NodeUpdater, localNodeVersion, cmpVer, sha256 };
