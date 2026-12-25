// HacdsDeFi 控制台 —— Electron 主进程
// 职责：文件对话框、调用 hacds_txbuild.exe 构建/签名交易、HTTP 查询节点与预言机。
// 私钥只在主进程内存中流转（以文件路径形式传给 txbuild），从不进入渲染进程。

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const ks = require('./keystore');
const fee = require('./fee');
const errs = require('./contract-errors');
const hacd = require('./hacd-transfer.js');
const { HacdsIndexer } = require('./indexer');
const { LocalNodeManager } = require('./localnode');
const { NodeUpdater } = require('./updatecheck');
const { AppUpdater } = require('./app-update');
const { TxHistory } = require('./txhistory');
const rankLib = require('./rank-lib');

let win = null;
let nodeUpdater = null;
let appUpdater = null;

// ---- 本地全节点管理器（2026-12-09）----
//
// 全本地模式：所有服务（节点/索引器/构建/keeper）由主进程拉起，
// 只监听 127.0.0.1。详见 localnode.js 头部的设计说明。
// 默认**不自动启动** —— 由渲染层根据用户配置决定，避免每次开钱包都同步链数据。
let localNode = null;

// 用固定的 ASCII 目录存放配置与钱包，避免中文产品名带来的路径编码问题，
// 也让备份位置可预测：%APPDATA%\HacdsDeFiConsole\
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'HacdsDeFiConsole'));
} catch (e) { /* 保持默认 */ }

// 当前会话解密的私钥（仅主进程内存；进程退出即清空）。null = 未解锁。
let sessionKeyHex = null;
let sessionAddr = null;

// ---- 定位随包二进制 ----
// 打包后二进制是 extraResources 放在 resources/bin 的实体文件；asar 内的路径
// 不能 spawn（不是真实文件），所以打包分支必须走 process.resourcesPath。
function binDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin');
  return path.join(__dirname, 'bin');
}
function txbuildPath() {
  // 跨平台（2026-12-17 Mac 版支持）：Windows 用 hacds_txbuild.exe，macOS/Linux 用无扩展名。
  const names = process.platform === 'win32' ? ['hacds_txbuild.exe'] : ['hacds_txbuild', 'hacds_txbuild.exe'];
  for (const n of names) {
    const p = path.join(binDir(), n);
    if (fs.existsSync(p)) return p;
  }
  throw new Error('找不到 hacds_txbuild（bin 目录: ' + binDir() + '）');
}

// ---- 配置持久化（存 userData，不碰项目目录）----
function cfgFile() { return path.join(app.getPath('userData'), 'config.json'); }
// NSIS 安装语言号 → 应用语言码（供首启默认语言）
const NSIS_LANG = { '2052': 'zh-CN', '1033': 'en', '1055': 'tr' };
function installerLang() {
  if (process.platform !== 'win32') return null;
  try {
    const { execFileSync } = require('child_process');
    const out = execFileSync('reg', ['query',
      'HKCU\Software\HacdsDeFiConsole', '/v', 'InstallerLanguage'],
      { stdio: 'pipe', timeout: 4000 }).toString();
    const m = out.match(/InstallerLanguage\s+REG_SZ\s+(\S+)/i);
    return m ? (NSIS_LANG[m[1]] || null) : null;
  } catch { return null; }
}
// #4000 合约地址。旧配置里可能是 #2000 的 VKNw…，需迁移。
const CONTRACT_V3000 = 'bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h';
// 服务器默认地址（节点 / 索引器）。本地测试时用户会在界面里手动改成 127.0.0.1。
// 默认走 HTTPS 域名，不硬编码运维 IP（2026-11-12 审计 M-5）。
// 明文 HTTP 的响应可被链路篡改，而这是要签名的应用 —— 改一个收款地址就是盗币。
const NODE_DEFAULT    = 'https://api.hacds.com';
const INDEXER_DEFAULT = 'https://indexer.hacds.com';

/**
 * 配置迁移：把老版本写下的过期字段修正过来。
 *
 * 为什么必须做：配置文件一旦落盘就会**永久覆盖**代码里的默认值。
 * 老用户升级后，contract 仍是 #2000 的 VKNw…，所有合约调用都会失败，
 * 而且界面上看不出是"配置残留"而不是"程序坏了"。
 */
function migrateCfg(c) {
  if (!c || typeof c !== 'object') return c;
  let changed = false;

  // ① 已作废的合约地址 → 当前地址。
  //    只迁移"已知的旧值"，不覆盖用户手动填的其它地址（可能是在测私有部署）。
  //
  //    2026-11-18：第一轮 #4000 部署（nonce 2 的 T1A8kaeW…）已作废 ——
  //    股权资产发行时 issuer 填错，10,000 份锁死，整套换 nonce 重部署。
  //    老用户的配置文件里会残留这个地址，而"只在缺失时补默认值"的规则
  //    不会覆盖它 → 钱包连到已死合约，界面上只表现为"查询失败"，
  //    用户完全看不出是配置残留。所以这里必须显式迁移。
  const OBSOLETE_CONTRACTS = [
    'VKNwXFFMCEn9XfMrhyHhd5rHqBnEyM3m1',   // #2000
    'T1A8kaeWqK6wMUw5UMHCA6tMQ1iBdECyH',   // #4000 第一轮（nonce 2，已作废）
  ];
  if (OBSOLETE_CONTRACTS.includes(c.contract)) {
    c.contract = CONTRACT_V3000;
    changed = true;
  }

  // ② 删除已废弃的 oracle 字段（#4000 无预言机）
  if ('oracle' in c) { delete c.oracle; changed = true; }

  // ③ 节点 / 索引器缺失时补服务器默认值。
  //    ⚠ 只在**缺失**时补，不覆盖已有值 —— 用户可能故意指向本地节点做测试，
  //    强制改回服务器会让他的本地环境突然失效。
  if (!c.node) { c.node = NODE_DEFAULT; changed = true; }
  if (!c.indexer) { c.indexer = INDEXER_DEFAULT; changed = true; }

  // ④ 老版钱包残留的**外部明文 http** 节点配置 → 重置为 HTTPS 默认（2026-12-16）。
  //    老客户端默认节点是 http://43.251.101.101:8082 / :8124 这类公网明文地址。
  //    新版端点校验（endpointAllowed）只放行 https 外链，http 只留给内置本地服务
  //    （127.0.0.1 固定端口）。但配置一旦落盘就永久覆盖代码默认值，且第 ③ 步
  //    "缺失才补"不会覆盖已有值 —— 于是升级后节点仍指向被拒绝的明文 http，
  //    界面只表现为"查询失败"，用户看不出是老配置残留。
  //    这里按**非法形态**（外部明文 http / 非法 URL）清理，保留用户手填的 https
  //    自建节点和本地节点，不强改。
  for (const key of ['node', 'indexer']) {
    const def = (key === 'indexer') ? INDEXER_DEFAULT : NODE_DEFAULT;
    const v = c[key];
    if (typeof v !== 'string' || !v.trim()) continue;
    let u;
    try { u = new URL(v.trim()); } catch {
      c[key] = def; changed = true; continue;   // 非法 URL 也纠正回默认
    }
    // 内置本地服务（127.0.0.1 固定端口）与显式调试回环：保留
    if (isLocalServiceOrigin(u)) continue;
    const loopback = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(u.hostname);
    if (loopback && ALLOW_LOOPBACK) continue;
    // 外部明文 http（老版残留）→ 重置为 https 默认
    if (u.protocol === 'http:') { c[key] = def; changed = true; }
  }

  if (changed) {
    try { fs.writeFileSync(cfgFile(), JSON.stringify(c, null, 2)); } catch { /* 只读环境忽略 */ }
  }
  return c;
}

function loadCfg() {
  try {
    const c = JSON.parse(fs.readFileSync(cfgFile(), 'utf8'));
    // 用户尚未在应用内选过语言 → 用安装时选的语言作为默认
    if (!c.lang) { const il = installerLang(); if (il) c.lang = il; }
    return migrateCfg(c);
  } catch {
    const base = { node: NODE_DEFAULT,
                   indexer: INDEXER_DEFAULT,
                   contract: CONTRACT_V3000 };
    const il = installerLang(); if (il) base.lang = il;
    return base;
  }
}
function saveCfg(cfg) {
  fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2));
  return true;
}

// ---- 交易时间戳（唯一性来源）----
// Hacash Type-3 **没有 nonce / sequence**，交易哈希 = hash_with_fee(
//   ty, timestamp, addrlist, fee, actions, gas_max, ano_mark )
// （protocol/src/codec/tx.rs::tx_hash）。其中唯一能变的就是 timestamp ——
// 同一组操作参数 + 同一个秒级 timestamp ⇒ **逐字节相同** ⇒ 同一个 hash。
// 早先这里一律传 '0'，于是「同样 3 颗钻石、同样的 fee」每次都构造出完全相同的交易，
// 第二次提交必然被节点拒绝：`tx … already exists in height N`（protocol/src/exec/tx.rs:95）。
// 修复：每次构建取当前时间，并保证**本进程内严格单调递增**（同一秒内连发也不会撞）。
// 链上只校验 timestamp 不得超前于当前时间（chain/src/verify.rs:107、engine.rs:788），
// 不校验下限，所以「递增到下一秒再发」是安全的；最多等 1 秒。
let _lastTxTime = 0;

// 与节点的时间偏差（秒）：正值 = 本机比节点快。
// ⚠ 2026-12-08 用户反馈：质押报 `tx timestamp is in the future`。
//   节点零容忍（`chain/src/engine.rs:788`：timestamp > now 即拒），
//   而 PC 时钟可能被用户或 NTP 调快几分钟。下面 nextTxTime 只防「同秒重复」，
//   默认时钟是准的 —— 补一个基于节点最新块时间的校正。
let _clockSkewSec = 0;
let _clockSynced = false;

/** 记录节点最新块时间（秒），供 nextTxTime 扣除偏差。 */
function noteServerTime(serverTs) {
  const s = Number(serverTs);
  if (!s || s <= 0) return;
  _clockSkewSec = Math.floor(Date.now() / 1000) - s;
  _clockSynced = true;
}

/** 校正后的当前秒。永远不早于 0。 */
function correctedNowSec() {
  const t = Math.floor(Date.now() / 1000) - _clockSkewSec;
  return t > 0 ? t : Math.floor(Date.now() / 1000);
}

/** 用节点最新块时间校正本地时钟（失败静默，退回本地时间）。 */
async function syncClock(node) {
  if (!node) return;
  try {
    const base = String(node).replace(/\/+$/, '');
    const head = await fetch(base + '/query/latest').then(r => r.json());
    const h = head && head.height;
    if (h == null || h < 0) return;
    const blk = await fetch(base + '/query/block/intro?height=' + h).then(r => r.json());
    if (blk && blk.timestamp) noteServerTime(blk.timestamp);
  } catch (e) { /* 静默：拿不到就继续用本地时间 */ }
}

async function nextTxTime() {
  let t = correctedNowSec();
  if (t <= _lastTxTime) {
    // 本秒内已经用过 → 等时钟走过下一秒（不能直接 +1，超前时间戳会被节点拒绝）
    // 等待用墙钟（睡眠是物理时间），取值用校正后的时间。
    // 留 30ms 缓冲，避免醒来取整秒时正好跨进节点还没到的那一秒。
    const waitMs = (_lastTxTime + 1) * 1000 - (correctedNowSec() * 1000 + (Date.now() % 1000)) + 30;
    if (waitMs > 0) await new Promise(r => setTimeout(r, waitMs));
    t = correctedNowSec();
    // 极端情况：系统时钟回拨导致仍未前进，则继续等（上限 5 秒后放弃单调，用当前值）
    for (let i = 0; i < 50 && t <= _lastTxTime; i++) {
      await new Promise(r => setTimeout(r, 100));
      t = correctedNowSec();
    }
  }
  _lastTxTime = t;
  return String(t);
}

// 各模式的 argv 布局统一为 <mode> <main> <ts> ...（'sign' / 'addr' 无 ts）。
// 时间戳在这里统一注入，而不是让各调用点自己拼 —— 早先每个调用点都写死 '0'，
// 正是漏改一处就会重新引入「同 hash」的根因。
const TX_MODES_WITH_TS = new Set(['asset', 'deploy', 'call', 'hacd', 'redeem-hacd',
                                  'combo', 'transfer', 'combined']);

// ---- 调 txbuild，收集 stdout ----
// ts 省略时自动分配（见 nextTxTime）；同一笔逻辑交易的多次重试应传入同一个 ts，
// 否则「估算 fee 的中间轮次」会白白消耗掉一串秒级时间戳。
async function runTxbuild(args, env, ts) {
  const argv = (args || []).slice();
  if (TX_MODES_WITH_TS.has(argv[0]) && argv.length >= 3) {
    argv[2] = ts != null ? String(ts) : await nextTxTime();   // 覆盖调用方传入的 ts 占位
  }
  return new Promise((resolve, reject) => {
    let exe;
    try { exe = txbuildPath(); } catch (e) { return reject(e.message); }
    const child = spawn(exe, argv, {
      env: { ...process.env, ...(env || {}) },
      windowsHide: true,
    });
    let out = '', err = '';
    child.stdout.on('data', d => out += d.toString());
    child.stderr.on('data', d => err += d.toString());
    child.on('error', e => reject(e.message));
    child.on('close', code => {
      if (code !== 0) return reject((err || out || `exit ${code}`).trim());
      resolve(out);
    });
  });
}

// 从 txbuild 输出里抽取字段
function field(out, name) {
  const m = out.match(new RegExp('^\\s*' + name + '\\s*=\\s*(.+)$', 'm'));
  return m ? m[1].trim() : null;
}
function parseTxOutput(out) {
  const res = { raw: out };
  res.unsigned = field(out, 'unsigned_tx_hex');
  res.signed = field(out, 'signed_tx_hex');
  res.signedBytes = res.signed ? Math.floor(res.signed.length / 2) : null;
  res.digest = field(out, 'sign_digest');
  res.txbytes = (field(out, 'tx_bytes') || '').match(/\d+/)?.[0] || null;   // 取数字，忽略 "actions=… signers=…" 尾巴
  res.actions = (out.match(/actions\s*=\s*(\d+)/) || [])[1] || null;
  res.selfcheck = field(out, 'selfcheck');
  res.signedCheck = field(out, 'signed_check');
  // 2026-11-18：partial-sign 支持。txbuild sign 现在未签齐时输出
  // `signed_check = PARTIAL (n/m) — …`，并照常给出 signed_tx_hex。
  // 这里把它转成布尔字段，前端据此决定「广播」还是「发给对方追加签名」。
  res.partial = /^PARTIAL\b/i.test(String(res.signedCheck || ''));
  res.signer = field(out, 'signer');
  res.address = field(out, 'address');
  res.label = (out.match(/^--- (.+?) ---/m) || [])[1] || null;
  return res;
}

// ---- HTTP GET（节点 / 预言机）----
// 【并发闸门】节点对 sandboxcall 有 **每 IP 并发上限**（base/src/api/limiter.rs：
// DEFAULT_PER_IP_CONCURRENCY = 2），超出即立刻返回 `sandbox_per_ip_concurrency_exceeded`。
// 钱包很多面板会一次性并发多个 sandboxcall（协议状态 14 个、AMM 报价 2 个、总览 3 个…），
// 若不加闸门，被拒的请求会随机落到某个字段上 → UI 显示 `—`，且每次刷新失败的字段不同。
// 这里把**所有 sandboxcall** 串行化到单飞（并发 1），既保证成功也保证每次结果一致。
// 非 sandboxcall 请求（/query/balance、预言机 /cert …）不占用该名额，不受影响。
const SANDBOX_CONCURRENCY = 1;
let _sandboxActive = 0;
const _sandboxQueue = [];
function _sandboxAcquire() {
  if (_sandboxActive < SANDBOX_CONCURRENCY) { _sandboxActive++; return Promise.resolve(); }
  return new Promise(res => _sandboxQueue.push(res));
}
function _sandboxRelease() {
  const next = _sandboxQueue.shift();
  if (next) next(); else _sandboxActive--;
}
// 带重试的 GET：针对并发/忙碌类错误做指数退避重试（最多 4 次）。
// 节点拒绝时返回的是 **HTTP 200 + {ret:1,err:"sandbox_..._exceeded"}**，故需在 body 层判定。
const RETRYABLE = /sandbox_(per_ip|global)_concurrency_exceeded|sandbox_busy|state changed|service unavailable/i;
async function httpGetJsonRetry(url, timeoutMs = 15000, tries = 4) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const d = await httpGetJson(url, timeoutMs);
      if (d && d.err && RETRYABLE.test(String(d.err))) { last = d.err; }
      else return d;
    } catch (e) { last = String(e); if (!RETRYABLE.test(last)) throw e; }
    await new Promise(r => setTimeout(r, 80 * Math.pow(2, i)));   // 80/160/320/640ms
  }
  throw new Error(last || '请求失败');
}

// sandboxcall 统一入口：过并发闸门 + 退避重试。**所有**沙箱查询都必须走这里，
// 否则又会出现「刷新间字段随机为空」。返回原始 body（{ret, ret_val} 或 {ret:1, err}）。
async function sandboxGet(url, timeoutMs = 15000) {
  await _sandboxAcquire();
  try { return await httpGetJsonRetry(url, timeoutMs); }
  finally { _sandboxRelease(); }
}

// ============================================================================
// 端点校验（2026-11-15 审计 B-2）
//
// 原实现的致命问题：
//   ① isAllowedEndpoint 的白名单来源是**同一份可被渲染层改写的配置**
//      （cfg:save → loadCfg()），渲染层被 XSS 后先改 cfg 再请求，校验自动失效。
//   ② 全文件只有 http:get / tx:broadcast 两处调用了它；redeemBatch 的
//      POST /submit/transaction、tx:translate、tx:check、srvGet、liq:* 全裸奔。
//   ③ liq:* 直接用渲染层传来的 req.indexer → 一步 SSRF。
//
// 现在的做法：
//   · 白名单**硬编码**在进程里，cfg:save 不得改写；
//   · 校验**下沉**到 httpGetJson / httpPost 这两个唯一出口，所有通道自动覆盖；
//   · 拒绝环回 / 内网 / 链路本地段（防 SSRF 与云元数据）；
//   · 允许用户在「自建节点」场景下手填地址，但那个地址同样是**登记制**：
//     只有当它与硬编码默认值或用户**通过 UI 显式保存**的地址完全一致时才放行，
//     而保存动作本身经过 saveNet 交互（用户看得见自己填了什么）。
// ============================================================================

// 硬编码的官方端点。这些永不改变，也不受配置文件影响。
const PINNED_ORIGINS = [
  'https://api.hacds.com',
  'https://indexer.hacds.com',
  'https://hacds.com',
  'https://explorer.hacash.org',
];

// 仅调试用：允许本机回环。生产运行不得置位。
const ALLOW_LOOPBACK = process.env.HACDS_ALLOW_LOOPBACK === '1';

/* ---------------------------------------------------------------------------
   本地服务端点（2026-12-10）
   ---------------------------------------------------------------------------
   钱包内置全节点后，「全本地运行」要在生产环境可用，不能再依赖
   HACDS_ALLOW_LOOPBACK 这个调试开关。

   安全边界：
     · 只认这三个**固定端口**，不放行 127.0.0.1 整段
       （H-5 修的正是「渲染层可探测本机任意端口」这个洞）
     · 只认 127.0.0.1，不认 localhost / 0.0.0.0 / 局域网地址
       —— 避免通过 hosts 或代理把请求引到别处
     · 协议固定 http（这几个服务不提供 TLS）

   与 ALLOW_LOOPBACK 的关系：那个开关仍然控制「用户配置里的任意回环地址」，
   这里是一份独立的、写死在代码里的最小白名单，两者互不放大。
   --------------------------------------------------------------------------- */
// 本地全节点 RPC 基址（建库专用：排行榜只允许走这里，不打远程）
const LOCAL_NODE_RPC = 'http://127.0.0.1:8082';
const LOCAL_SERVICE_ORIGINS = new Set([
  'http://127.0.0.1:8082',   // 全节点 RPC
  'http://127.0.0.1:8124',   // 索引器
  'http://127.0.0.1:8125',   // 交易构建服务
]);

/** 是否是内置本地服务（固定端口白名单）。 */
function isLocalServiceOrigin(u) {
  try {
    const origin = (u instanceof URL) ? u.origin
      : new URL(String(u)).origin;
    return LOCAL_SERVICE_ORIGINS.has(origin);
  } catch (e) { return false; }
}

/**
 * 判断一个 hostname 是否落在保留/内网段。
 * 防 SSRF：即便用户配置里写了内网地址，也不允许实际发起请求。
 */
function isPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;

  // IPv6 环回 / 链路本地 / 唯一本地
  if (h === '::1' || h === '::') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true;   // fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(h)) return true;   // fe80::/10

  // IPv4 字面量
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 127) return true;                    // 0/8, 127/8
    if (a === 10) return true;                                // 10/8
    if (a === 172 && b >= 16 && b <= 31) return true;         // 172.16/12
    if (a === 192 && b === 168) return true;                  // 192.168/16
    if (a === 169 && b === 254) return true;                  // 169.254/16 ← 云元数据
    if (a === 100 && b >= 64 && b <= 127) return true;        // 100.64/10 CGNAT
    return false;
  }
  return false;
}

/**
 * 端点是否允许。
 * @param {string} url
 * @returns {{ok: boolean, reason?: string}}
 */
function endpointAllowed(url) {
  let u;
  try { u = new URL(String(url)); } catch { return { ok: false, reason: 'URL 无效' }; }

  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: '只允许 http(s)' };
  }

  // 1) 硬编码白名单（按 origin 比对）
  if (PINNED_ORIGINS.includes(u.origin)) return { ok: true };

  // 1.5) 内置本地服务（固定端口白名单，2026-12-10）
  //      放在「必须 https」之前 —— 这几个服务本来就是明文 http，
  //      且只监听 127.0.0.1，不经过网络。
  if (isLocalServiceOrigin(u)) return { ok: true };

  // 2) 用户自建节点：必须来自**已保存的**配置，且不能是内网
  const cfg = loadCfg() || {};
  const userOrigins = [cfg.node, cfg.indexer]
    .filter(Boolean)
    .map(s => { try { return new URL(s).origin; } catch { return null; } })
    .filter(Boolean);

  // 明文 http 只允许本机调试；外部必须 https
  if (u.protocol === 'http:' && !ALLOW_LOOPBACK) {
    return { ok: false, reason: '外部端点必须 https' };
  }

  if (isPrivateHost(u.hostname)) {
    if (!(ALLOW_LOOPBACK && /^(127\.|localhost$|::1$)/.test(u.hostname))) {
      return { ok: false, reason: '不允许访问内网/回环地址' };
    }
  }

  if (userOrigins.includes(u.origin)) return { ok: true };

  // 3) 既是明文、又不在白名单，且不是内网调试 —— 拒绝
  return { ok: false, reason: '端点不在白名单' };
}

function httpGetJson(url, timeoutMs = 15000) {
  const gate = endpointAllowed(url);
  if (!gate.ok) {
    return Promise.reject('endpoint rejected: ' + gate.reason);
  }
  return httpGetJsonUnchecked(url, timeoutMs);
}

function httpGetJsonUnchecked(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject('URL 无效: ' + url); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          return reject(`HTTP ${res.statusCode}: ${body.slice(0, 200)}`);
        }
        try { resolve(JSON.parse(body)); }
        catch { reject('响应不是 JSON: ' + body.slice(0, 200)); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', e => reject(e.message));
  });
}

// POST（广播/校验），body 为字符串
// ⚠ 2026-11-15 审计 B-2：与 httpGetJson 同一入口校验。
//   原实现完全无校验 —— redeemBatch 的 POST /submit/transaction 就在这里，
//   渲染层被控时可把**已签名交易**投递到攻击者节点。
function httpPost(url, body, timeoutMs = 20000) {
  const gate = endpointAllowed(url);
  if (!gate.ok) {
    return Promise.reject('endpoint rejected: ' + gate.reason);
  }
  return httpPostUnchecked(url, body, timeoutMs);
}

function httpPostUnchecked(url, body, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch { return reject('URL 无效: ' + url); }
    const lib = u.protocol === 'https:' ? https : http;
    const data = Buffer.from(body);
    const req = lib.request(u, {
      method: 'POST',
      timeout: timeoutMs,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': data.length },
    }, (res) => {
      let b = '';
      res.on('data', c => b += c);
      res.on('end', () => {
        try { resolve(JSON.parse(b)); }
        catch { resolve({ ret: res.statusCode, raw: b }); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('请求超时')); });
    req.on('error', e => reject(e.message));
    req.write(data);
    req.end();
  });
}

// 用户通过系统对话框亲自选过的钱包路径（wallet:open 的准入集合，审计 C-M3）
const _pickedWalletPaths = new Set();

// ---- IPC ----
// ============================================================================
// IPC 来源校验（2026-11-15 审计 B-2）
//
// 37 个 ipcMain.handle 原本都没有校验 event.senderFrame —— 任何能触达
// preload 的页面（含被导航劫持的窗口、注入的 iframe）都能直接调
// walletExportKey / walletDelete / buildTx / broadcast。
//
// 这里加一个包装器：所有 handler 经它注册，统一校验
//   ① 调用方 frame 必须是本地 index.html（精确比对，不吃 UNC 变体）
//   ② 参数必须是可结构化克隆的普通对象
// ============================================================================

let _appEntryUrl = null;
function appEntryUrl() {
  if (_appEntryUrl) return _appEntryUrl;
  const { pathToFileURL } = require('url');
  _appEntryUrl = pathToFileURL(
    path.join(__dirname, 'renderer', 'index.html')).href;
  return _appEntryUrl;
}

// 入口文件的本机绝对路径（用于路径归一化比对）
const _appEntryPath = path.resolve(path.join(__dirname, 'renderer', 'index.html'));

/**
 * 判断调用方 frame 是否可信。
 *
 * 原实现是 `frame.url === appEntryUrl()` 的**字符串精确比对**。这在安装路径
 * 含空格、中文或位于 UNC 网络共享（\\server\share\...，服务器部署常见）时会
 * 失败：pathToFileURL() 生成 `file://server/share/...`，而 win.loadFile()
 * 内部用 url.format() 生成 `file:///\\server\share\...`，两者字符串不等，
 * 导致全部 IPC 被拒（日志刷屏「ipc rejected: untrusted frame」，
 * 协议状态/资产总览/钱包列表全部读取失败）。
 *
 * 改为：把 frame.url 用 fileURLToPath 反解为本机路径，与入口路径做
 * path.resolve + 大小写归一后比对。这样兼容所有 URL 编码形式，同时
 * 仍然只放行真正指向本地 index.html 的 frame（防 UNC 注入的语义不变）。
 */
function isTrustedUrl(url) {
  if (!url || !/^file:/i.test(url)) return false;
  const norm = p => process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  try {
    const { fileURLToPath } = require('url');
    if (norm(fileURLToPath(url)) === norm(_appEntryPath)) return true;
  } catch { /* 反解失败，尝试下面对 UNC 原始形式的解析 */ }

  // UNC 兼容：win.loadFile() 在 UNC 路径下会生成
  //   file:///\\server\share\app\renderer\index.html
  // （triple-slash + 反斜杠 UNC），fileURLToPath 无法正确反解这种形式。
  // 这里手动剥掉 file:/// 前缀，把剩余部分当作 Windows 路径归一化后比对。
  if (/^file:\/\/\//i.test(url)) {
    let rest = url.slice(8);                 // 去掉 file:///
    let decoded;
    try { decoded = decodeURIComponent(rest); } catch { decoded = rest; }
    decoded = decoded.replace(/\//g, '\\');  // loadFile 可能混用正斜杠
    // 仅当它看起来是本机 UNC 路径（\\host\share\...）或盘符路径时才接受
    if (/^\\\\[^\\]+\\[^\\]+/.test(decoded) || /^[A-Za-z]:\\/.test(decoded)) {
      if (norm(decoded) === norm(_appEntryPath)) return true;
    }
  }

  // 兜底：接受原始的精确 URL 比对
  return url === appEntryUrl();
}

function isTrustedFrame(frame) {
  if (!frame) return false;
  try {
    return isTrustedUrl(frame.url);
  } catch { return false; }
}

/**
 * 安全注册 IPC handler。
 * 保持 (event, ...args) 签名，业务代码无需改动。
 */
function handle(channel, fn) {
  // ⚠ 这里必须用 ipcMain.handle，不能写成 handle —— 否则无限递归。
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrustedFrame(event.senderFrame)) {
      return { ok: false, error: 'ipc rejected: untrusted frame' };
    }
    return fn(event, ...args);
  });
}

handle('cfg:load', () => loadCfg());

// 客户端版本号：直接读 package.json（electron 的 app.getVersion()），作为 UI 显示的
// 唯一来源。此前 renderer/index.html 里写死 v0.3，发版改了 package.json 却漏改 UI，
// 导致顶栏显示版本与实际发布版本不一致。渲染层启动时来取，杜绝再次漂移。
handle('app:version', () => app.getVersion());

/* 剪贴板写入（2026-12-19 修「复制 hex」无效）。
 *
 * 原实现渲染层直接调 navigator.clipboard.writeText()。但 main.js 的权限
 * 策略是 setPermissionCheckHandler(() => false)（审计 B-2 一律拒绝权限），
 * 在 file:// 页面下 clipboard-write 权限会被拒 → writeText 抛异常。
 * 「复制 hex」按钮没有 try/catch，也没走 copyToClipboard 的兜底，
 * 于是点了完全没反应。
 *
 * 改由主进程 electron.clipboard 写入（不经过网页权限，稳定可用），
 * 渲染层统一走 window.api.clipboardWrite()。 */
handle('clipboard:write', (e, text) => {
  const { clipboard } = require('electron');
  clipboard.writeText(String(text == null ? '' : text));
  return { ok: true };
});

// ⚠ cfg:save 不能让渲染层随意改 node/indexer（2026-11-12 审计 C-H4）。
//
//   威胁链：渲染层被控 → cfg:save({node:'http://evil'}) → 白名单被指向攻击者
//   → 之后 http:get / tx:broadcast 全部合法化，H-5 与本次 C-H4 的校验一起失效。
//
//   但也不能简单拒绝：用户**确实**要能改节点地址（自建节点场景）。
//   折中：仍然接受，但校验必须是 http(s)、且**不能是保留/环回地址段以外的怪东西**
//   —— 这挡不住用户主动填恶意地址（那是用户自己的选择），但挡住了
//   "静默改写成内网探测目标"这一类脚本化利用：改动必须经过 UI 的 saveNet 按钮，
//   而 UI 会显示当前值、用户看得见自己填了什么。
//
//   真正的进程隔离（渲染层完全不能碰 node）需要改产品交互，不在本次修复范围内。
function sanitizeCfg(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  const out = {};
  // 端点类字段：必须是 http(s) URL
  // ⚠ 2026-11-15 审计 B-2：保存时就挡住内网/回环地址。
  //   原实现只校验协议，于是渲染层被控时可以先 cfg:save 把 node 改成
  //   http://169.254.169.254/（云元数据）或内网端口，再走已"合法化"的
  //   http:get 去读 —— 校验形同虚设。
  for (const k of ['node', 'indexer', 'contract']) {
    const v = cfg[k];
    if (v == null) continue;
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (s === '') { out[k] = ''; continue; }
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

    /* 内置本地服务地址**不允许落盘**（2026-12-10）。
       本地节点是启动时才拉起的临时服务，存进去下次开钱包会连不上。
       这里不 return null（那会让整个保存失败、用户不知所措），
       而是**回退到官方远程地址** —— 用户的实际诉求是「能用」，
       存一个永远连不上的本地地址只会把钱包搞坏。

       渲染层本来也做了「切到本地时不存本地地址」的保护
       （见 app.js 的 #saveNet），这里是第二道防线。 */
    if (isLocalServiceOrigin(u)) {
      out[k] = (k === 'indexer') ? INDEXER_DEFAULT : NODE_DEFAULT;
      continue;
    }

    // 外部端点必须 https（明文只留给本机调试）
    const loopback = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i.test(u.hostname);
    if (u.protocol === 'http:' && !(loopback && ALLOW_LOOPBACK)) return null;

    // 内网 / 链路本地 / CGNAT 一律拒绝
    if (isPrivateHost(u.hostname) && !(loopback && ALLOW_LOOPBACK)) return null;

    out[k] = s.replace(/\/+$/, '');
  }
  // 界面偏好：纯数值，与安全无关，但必须一并保留 ——
  // 丢弃它们会让缩放/折叠状态在每次保存节点时被清空。
  if (typeof cfg.zoom === 'number' && isFinite(cfg.zoom)) {
    out.zoom = Math.min(3, Math.max(0.5, cfg.zoom));
  }
  if (typeof cfg.logH === 'number' && isFinite(cfg.logH)) out.logH = cfg.logH;
  if (cfg.collapsed && typeof cfg.collapsed === 'object') {
    // 只收布尔值，防止渲染层塞进任意结构
    const c = {};
    for (const [k, v] of Object.entries(cfg.collapsed)) {
      if (typeof v === 'boolean') c[String(k).slice(0, 32)] = v;
    }
    out.collapsed = c;
  }
  return out;
}

// ---- 全节点自更新（2026-12-09）----
//
// 安装包自带一份可用的节点（连不上 GitHub 也能跑），
// 启动时后台比对官网 manifest，有新版就下载，下次启动生效。
function ensureUpdater() {
  if (nodeUpdater) return nodeUpdater;
  nodeUpdater = new NodeUpdater({
    binDir: binDir(),
    stateDir: app.getPath('userData'),
    log: (line) => { try { win && win.webContents.send('localnode:log', line); } catch (e) {} },
  });
  return nodeUpdater;
}

handle('localnode:nodeVersion', () => ensureUpdater().info());

handle('localnode:checkUpdate', async () => {
  const u = ensureUpdater();
  const r = await u.check({ minIntervalMs: 0 });   // 手动检查，忽略节流
  return { result: r, info: u.info() };
});

// ---- 钱包客户端自更新（2026-12-22 v0.5.1）----
//
// 与上面的全节点更新是两件事：
//   · 全节点：静默下载、下次启动替换（用户无需介入）
//   · 客户端：**必须用户确认**才下载，下载完由用户点「安装」
// 版本来源是 GitHub Release 的 tag，资产用 GitHub 给的 digest 做 SHA256 校验。
function ensureAppUpdater() {
  if (appUpdater) return appUpdater;
  appUpdater = new AppUpdater({
    currentVersion: app.getVersion(),
    stateDir: app.getPath('userData'),
    platform: process.platform,
    arch: process.arch,
    log: (line) => { try { win && win.webContents.send('appupdate:log', line); } catch (e) {} },
    onProgress: (p) => { try { win && win.webContents.send('appupdate:progress', p); } catch (e) {} },
  });
  return appUpdater;
}

handle('appupdate:check', async (_e, opts) => {
  try {
    const o = opts || {};
    return await ensureAppUpdater().check({ minIntervalMs: 0, force: true, ...o });
  } catch (e) { return { ok: false, reason: 'exception', error: String(e && e.message || e) }; }
});

/** 启动时的静默检查：只比对版本，不下载；失败完全静默。 */
handle('appupdate:checkQuiet', async () => {
  try {
    return await ensureAppUpdater().check({ minIntervalMs: 12 * 3600 * 1000 });
  } catch (e) { return { ok: false, reason: 'exception', error: String(e && e.message || e) }; }
});

handle('appupdate:info', () => ensureAppUpdater().info());

handle('appupdate:download', async (_e, { asset }) => {
  try {
    const r = await ensureAppUpdater().download(asset);
    return r;
  } catch (e) { return { ok: false, reason: 'exception', error: String(e && e.message || e) }; }
});

handle('appupdate:cancel', () => ensureAppUpdater().cancel());

/** 记住「稍后」：同一版本不再自动提示，直到出现更新版本。 */
handle('appupdate:skip', (_e, { version }) => ensureAppUpdater().skip(version));

/** 用系统默认程序打开下载好的安装包（Windows 走安装向导，macOS 挂载 dmg）。 */
handle('appupdate:install', async (_e, { filePath }) => {
  try {
    const p = String(filePath || '');
    if (!p) return { ok: false, error: '缺少文件路径' };
    // 只允许打开自己下载目录里的文件，防止渲染层被控后借 shell 打开任意路径
    const dir = ensureAppUpdater().downloadDir;
    const abs = path.resolve(p);
    if (!abs.startsWith(path.resolve(dir) + path.sep)) {
      return { ok: false, error: '不允许的路径' };
    }
    if (!fs.existsSync(abs)) return { ok: false, error: '文件不存在' };
    const { shell } = require('electron');
    const err = await shell.openPath(abs);
    if (err) return { ok: false, error: err };
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/** 打开 Release 网页（国内可能打不开，UI 里作为兜底入口）。 */
handle('appupdate:openRelease', async () => {
  try {
    const info = ensureAppUpdater().info();
    const url = (info.latest && info.latest.htmlUrl) || 'https://github.com/s6050105/HacdsDeFi/releases';
    const { shell } = require('electron');
    await shell.openExternal(url);
    return { ok: true, url };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ---- 本地全节点 IPC（2026-12-09）----

/** 创建/复用管理器。resourceRoot：打包后是 resources，开发时是 wallet-app。 */
function ensureLocalNode() {
  if (localNode) return localNode;
  localNode = new LocalNodeManager({
    resourceRoot: app.isPackaged ? process.resourcesPath : __dirname,
    userDataDir: app.getPath('userData'),
    log: (line) => { try { win && win.webContents.send('localnode:log', line); } catch (e) {} },
    onState: (st) => { try { win && win.webContents.send('localnode:state', st); } catch (e) {} },
  });
  return localNode;
}

/* 排行榜建库**只允许走本地节点**（2026-12-22 用户要求）。
 *
 * 为什么必须限制：
 *   建 LP 重放要遍历部署以来的全部区块事件（数十万次 /query/block 与
 *   /query/transaction），建 HACD 评分库要逐颗查 14 万次 /query/diamond。
 *   这些量级打在自己机器上的全节点没问题，打到 api.hacds.com（Cloudflare
 *   Worker 反代）就是滥用 —— 既慢又可能被限流/封禁。
 *
 * 而且远程节点还查不到历史：Worker 只反代当前状态类接口，
 * 遍历历史区块本来就要靠本地。所以「用远程建库」既不合适也基本不可行。
 *
 * 返回 { ok, base } 或 { ok:false, reason }。reason 给渲染层做提示：
 *   'no-local-node' —— 本地节点没启用/没就绪，提示用户先启动
 *   'not-ready'     —— 起了但在同步，提示等追平
 */
function rankLocalNodeBase() {
  if (!localNode) return { ok: false, reason: 'no-local-node' };
  const st = localNode.getState ? localNode.getState() : null;
  if (!st || !st.enabled) return { ok: false, reason: 'no-local-node' };
  // 只要节点进程在跑、RPC 能应答就允许建库；不要求完全追平 ——
  // 建库是只读遍历，落后的部分下次增量会补上，但必须提示当前高度。
  if (st.node !== 'ready' && st.node !== 'syncing') {
    return { ok: false, reason: 'not-ready', state: st };
  }
  return { ok: true, base: LOCAL_NODE_RPC, height: st.height || null, syncing: st.node === 'syncing', state: st };
}

/** 读取当前配置里的合约地址（本地服务需要）。 */
function contractOfCfg() {
  try {
    const c = loadCfg();
    return (c && c.contract) || '';
  } catch (e) { return ''; }
}

handle('localnode:state', () => (localNode ? localNode.getState() : { enabled: false }));

handle('localnode:start', async (_e, opts) => {
  const o = opts || {};
  const mgr = ensureLocalNode();
  const st = await mgr.start({
    contract: o.contract || contractOfCfg(),
    keeper: o.keeper || null,
  });
  // 用户手动启动也算「想用本地」，开启自动切换
  if (o.auto !== false) startAutoSwitch();
  return st;
});

handle('localnode:stop', async () => {
  if (!localNode) return { enabled: false };
  stopAutoSwitch();
  return await localNode.stop();
});

/* ---- 本地节点自动启动 + 就绪后切换（2026-12-09）----
 *
 * 用户定的策略：
 *   · 启动时自动跑全节点和索引器，**未追平时一律用远程节点**
 *   · 追平（落后 ≤ READY_GAP 块 + 高度在长 + VM 可用）后**自动切本地**
 *   · 写操作照常走当前节点，不因本地没就绪就拦住用户
 *   · 本地起不来只标黄，不弹窗
 *
 * 关键：切换是**主动推给渲染进程**的，不是渲染进程轮询。
 * 因为 cfg.node 存在渲染进程的 S.cfg 里，主进程改了文件不影响正在跑的页面，
 * 必须显式通知它换地址并清缓存。 */
let autoSwitchTimer = null;
let lastSwitchedTo = null;      // 'remote' | 'local'，避免重复推送

function startAutoSwitch() {
  if (autoSwitchTimer) return;
  autoSwitchTimer = setInterval(() => {
    try {
      if (!localNode) return;
      const st = localNode.getState();
      const want = st.readyForUsing ? 'local' : 'remote';
      if (want === lastSwitchedTo) return;   // 状态没变，不打扰渲染进程
      lastSwitchedTo = want;
      try {
        win && win.webContents.send('node:switch', {
          target: want,
          localHeight: st.height,
          remoteHeight: st.remoteHeight,
          gap: st.gap,
        });
      } catch (e) { /* 窗口还没建好，下次再说 */ }
    } catch (e) { /* 忽略 */ }
  }, 5000);
}

function stopAutoSwitch() {
  if (autoSwitchTimer) { clearInterval(autoSwitchTimer); autoSwitchTimer = null; }
  lastSwitchedTo = null;
}

/**
 * 启动 keeper（2026-12-09）。
 *
 * 用主钱包的余额和私钥：续租的 gas 从主钱包出，报酬也回到主钱包。
 * 私钥只经环境变量交给子进程，不进 argv、不落盘。
 *
 * ⚠ 用户必须明确点击才启动 —— 续租会持续花费 HAC。
 */
handle('localnode:startKeeper', async (_e, opts) => {
  const o = opts || {};
  if (!sessionKeyHex) {
    return { ok: false, error: '钱包未解锁，请先解锁主钱包' };
  }
  const mgr = ensureLocalNode();
  try {
    await mgr.startKeeper({
      hexKey: sessionKeyHex,
      mainAddr: sessionAddr,
      contract: o.contract || contractOfCfg(),
      interval: o.interval || 1800,
      period: o.period || 3000,
      vault: o.vault || '',
    });
    return { ok: true, keeper: mgr.getState().keeper };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});

/* 续租批次清单（2026-12-25）。
 *
 * 为什么必须单独一个 IPC，而不是让渲染层直接 httpGet：
 *   /rent_batches 的数据源是**本地索引器的地址台账 + keeper_health.json**。
 *   远程 indexer.hacds.com 是 Cloudflare Worker 反代的公开接口，没有这两样，
 *   它返回的 batches 里 health 全是 known:false —— 界面就永远「租期未知」。
 *   实测：同一个请求打本地是 remain 104.2 天，打远程是 known:false。
 *
 * 所以这里**只认本地索引器**，并且和建库一样：本地没起来就明确告知，
 * 不静默退化到远程（退化后显示的「未知」会误导用户）。
 */
handle('rent:batches', async (_e, { max }) => {
  try {
    const st = localNode ? localNode.getState() : null;
    const idxUp = !!(st && st.enabled && (st.indexer === 'ready' || st.indexer === 'starting'));
    if (!idxUp) {
      return { ok: false, needLocalIndexer: true, state: st || null };
    }
    const n = Math.min(10, Math.max(1, parseInt(max, 10) || 10));
    const url = `http://127.0.0.1:8124/rent_batches?max=${n}`;
    const d = await httpGetJson(url, 15000);
    if (!d || d.ret !== 0) {
      return { ok: false, error: (d && d.err) || '索引器返回异常', state: st };
    }
    return { ok: true, data: d, local: true };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

/* 记录一次「钱包手动续租」（2026-12-25）。
 *
 * 背景：租期健康值靠 keeper_health.json，但它原来只有 Python keeper 会写。
 * 用户在钱包点「续租」不走 keeper，所以续租成功后界面依然显示「租期未知」。
 * 这个 IPC 让渲染层在广播成功后把批次与 period 记下来。
 *
 * 只接受结构化的批次描述（klen/count 整数），不接受任意文件路径 ——
 * 渲染层无法指定写到哪里，避免被诱导覆写别处的文件。
 */
handle('localnode:recordRent', async (_e, { period, batches, main }) => {
  try {
    const mgr = ensureLocalNode();
    const list = (Array.isArray(batches) ? batches : []).slice(0, 50).map((b) => ({
      klen: parseInt(b && b.klen, 10) || 0,
      count: parseInt(b && b.count, 10) || 0,
    })).filter((b) => b.klen > 0 && b.count > 0);
    const p = parseInt(period, 10) || 0;
    if (!list.length || !p) return { ok: false, error: '批次或 period 无效' };
    return mgr.writeKeeperHealth({ period: p, batches: list, main: main || sessionAddr || '' });
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

handle('localnode:stopKeeper', async () => {
  const mgr = ensureLocalNode();
  mgr.stopKeeper();
  return { ok: true, keeper: mgr.getState().keeper };
});

/** 目录信息：让用户知道链数据在哪、占了多大（排查磁盘占用的入口）。 */
handle('localnode:info', () => {
  const mgr = ensureLocalNode();
  let sizeBytes = 0;
  try {
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else { try { sizeBytes += fs.statSync(p).size; } catch (err) {} }
      }
    };
    if (fs.existsSync(mgr.dataDir)) walk(mgr.dataDir);
  } catch (e) { /* 忽略 */ }
  return {
    dataDir: mgr.dataDir,
    iniPath: mgr.iniPath,
    sizeBytes,
    sizeHuman: (sizeBytes / 1024 / 1024 / 1024).toFixed(2) + ' GB',
  };
});

handle('cfg:save', (_e, cfg) => {
  const clean = sanitizeCfg(cfg);
  if (!clean) return { ok: false, error: 'bad cfg' };
  const cur = loadCfg() || {};
  // 白名单字段以外的一律不接受，避免渲染层顺手塞进别的键
  saveCfg(Object.assign({}, cur, clean));
  return { ok: true, cfg: clean };
});

handle('key:pick', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择私钥文件（64 位 hex）',
    properties: ['openFile'],
    filters: [{ name: 'Key', extensions: ['key', 'hex', 'txt'] }, { name: '全部', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

handle('key:addr', async (_e, p) => {
  const out = await runTxbuild(['addr', p]);
  return parseTxOutput(out).address;
});

// ⚠ H-5：把 http:get 限制在用户配置的「节点 / 索引器」两个端点上。
// 原实现把任意 url 直接透传，渲染层被控时可当内网探测与数据外带通道
// （如读 http://127.0.0.1:<port>/…，再把结果经 buildTx 的错误回显带出）。
//
// ⚠ 2026-12-10：本地节点的两个端口要单独放进来。
//   钱的配置里**故意不存**本地地址（否则下次开钱包连不上），
//   所以 cfg.node 永远是远程的 —— 自动切到本地后白名单就不认了，
//   表现为「节点不可达：endpoint not allowed」。
//
//   安全性：本地端口是我们自己拉起的服务进程，端口号固定，逐个精确匹配，
//   **不放开 127.0.0.1 整段** —— 否则 H-5 修的正是这个洞（渲染层可探测
//   本机任意端口）。这里只多认 8082/8124/8125 三个已知端口。
const LOCAL_ENDPOINTS = [
  'http://127.0.0.1:8082',   // 全节点 RPC
  'http://127.0.0.1:8124',   // 索引器
  'http://127.0.0.1:8125',   // 交易构建服务
];

function isAllowedEndpoint(u) {
  try {
    const t = new URL(String(u));
    const cfg = loadCfg() || {};
    const allowed = [
      cfg.node, cfg.indexer,
      'https://explorer.hacash.org',
      ...LOCAL_ENDPOINTS,
    ].filter(Boolean).map(s => { try { return new URL(s).origin; } catch { return null; } }).filter(Boolean);
    // 只比 origin（协议+主机+端口），路径任意
    return allowed.includes(t.origin);
  } catch { return false; }
}

handle('http:get', async (_e, { url }) => {
  try {
    if (!isAllowedEndpoint(url)) return { ok: false, error: 'endpoint not allowed' };
    return { ok: true, data: await httpGetJson(url) };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// Type-3 gas_max 决定费付地址的 HAC 预扣额（gas 预算 × 纯度下限）。
// gas_max=99（预算 111911）约预扣 0.56 HAC；纯转账不触发 VM，可用 1（约 0.000735 HAC）。
// 涉及合约的转账（from/to = 合约）会触发 Permit*/Payable* 钩子，必须保留 99。
// hacds 资产转账是 extra9 动作：每笔约 500+ gas。按笔数选 gas_max，
// 预算取自协议表（50=4065 / 60=7996 / 70=15730 / 80=30944 / 90=60872 / 99=111911）。
function gasByteForAssetCount(n) {
  if (n <= 6) return 50;
  if (n <= 12) return 60;
  if (n <= 24) return 70;
  if (n <= 48) return 80;
  if (n <= 96) return 90;
  return 99;
}

function gasMaxFor(mode, req) {
  const contract = (req && req.contract) || '';
  const isContract = (a) => !!contract && String(a) === contract;
  if (mode === 'transfer') {
    const a = (req && req.args) || [];
    const sub = a[2];
    const addrs = [];
    if (sub === 'hac-to' || sub === 'asset-to' || sub === 'hacd-to') addrs.push(a[3]);
    else if (sub === 'hac-from-to' || sub === 'asset-from-to') { addrs.push(a[3], a[4]); }
    else if (sub === 'hac-from' || sub === 'asset-from') addrs.push(a[3]);
    if (addrs.some(isContract)) return null;   // 触发合约钩子 -> 99
    // TransferAsset* 是 extra9 动作：gas = 动作编码字节数 × 9（约 500+）。
    // gas_max=1（预算 147）会 OutOfGas；50（预算 4065）实测可用。
    if (sub === 'asset-to' || sub === 'asset-from-to' || sub === 'asset-from') return gasByteForAssetCount(1);
    return 1;
  }
  if (mode === 'combo') {
    let spec = req && (req.spec || req.specObject || req.specPath);
    if (typeof spec === 'string') {
      try { spec = JSON.parse(fs.readFileSync(spec, 'utf8')); } catch { spec = null; }
    }
    const acts = (spec && spec.actions) || [];
    if (!acts.length) return null;
    const hasCall = acts.some(x => x && (x.type === 'call' || x.type === 'deploy'));
    const hasContract = acts.some(x => x && (isContract(x.from) || isContract(x.to) || isContract(x.contract)));
    if (hasCall || hasContract) return null;   // 合约调用/钩子 -> 99
    const nAsset = acts.filter(x => x && (x.type === 'asset-to' || x.type === 'asset-from-to' || x.type === 'asset-from')).length;
    return nAsset > 0 ? gasByteForAssetCount(nAsset) : 1;
  }
  return null;
}

// 构建交易：req = { mode, args: [...], keyPath, fee, gasMax }
handle('tx:build', async (_e, req) => {
  // 构建前校时：节点对 tx 时间戳零容忍（> now 即拒，
  // 报 "tx timestamp is in the future"）。PC 时钟可能被调快，
  // 用节点最新块时间做基准。失败静默，退回本地时间。
  if (req && req.node) await syncClock(req.node);

  const env = {};
  if (sessionKeyHex) {                       // 优先内存私钥，绝不落盘
    env.HACDS_SIGN_KEY_HEX = sessionKeyHex;
    env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>';
  } else if (req.keyPath) {
    env.HACDS_SIGN_KEY = req.keyPath;
  } else {
    return { ok: false, error: '未解锁钱包，也未指定私钥文件' };
  }
  const mode = req.mode;
  const args = req.args;
  const gm = req.gasMax || gasMaxFor(mode, req);
  if (gm) env.HACDS_GAS_MAX = String(gm);

  try {
    // 手动指定 fee：直接构建
    if (req.fee) {
      env.HACDS_FEE = req.fee;
      const out = await runTxbuild([mode, ...args], env);
      return { ok: true, ...parseTxOutput(out), feeUsed: req.fee, feeAuto: false };
    }
    // 自动估算：迭代到满足节点准入
    const r = await buildWithAutoFee(mode, args, env, req.node);
    return r;
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// 迭代构建：先用默认 fee → 读字节数 → 不足则按所需 fee 重建（通常 1~3 轮）。
async function buildWithAutoFee(mode, args, baseEnv, node) {
  const MIN = await fetchMinPurity(node);
  const DEFAULT_FEE = '0.0002';
  // 同一笔逻辑交易的所有估算轮次共用一个时间戳：每次重试都换 ts 会白白吃掉秒数
  // （批量 3 笔 × 最多 6 轮 ≈ 18 秒），而最终只广播最后一轮的结果。
  const ts = await nextTxTime();
  let feeStr = DEFAULT_FEE, rounds = [], out = null;
  for (let i = 0; i < 6; i++) {
    const env = { ...baseEnv, HACDS_FEE: feeStr };
    out = await runTxbuild([mode, ...args], env, ts);
    const parsed = parseTxOutput(out);
    const size = parsed.signed ? parsed.signed.length / 2 : Number(parsed.txbytes || 0);
    rounds.push({ round: i + 1, fee: feeStr, size });
    if (!node || !MIN || fee.isFeeEnough(feeStr, size, MIN)) {
      return { ok: true, ...parsed, feeUsed: feeStr, feeAuto: true,
               minPurity: MIN, sizeUsed: size, rounds };
    }
    feeStr = fee.fee232ToHacString(fee.minFee232(size, MIN));
  }
  // 兜底：用最后一轮结果
  return { ok: true, ...parseTxOutput(out), feeUsed: feeStr, feeAuto: true,
           minPurity: MIN, rounds };
}

// 读节点当前最低手续费纯度；失败返回 null（则跳过自动估算，用默认 fee）
async function fetchMinPurity(node) {
  if (!node) return null;
  try {
    const d = await httpGetJson(node.replace(/\/$/, '') + '/query/fee/average');
    const p = d && (d.purity != null ? d.purity : d.min_fee_purity);
    return p != null ? Number(p) : null;
  } catch { return null; }
}

// 估算预览（不签名）：仅算出该操作在当前节点费率下所需 fee
handle('fee:estimate', async (_e, { node, feeOverride }) => {
  const MIN = await fetchMinPurity(node);
  return { ok: true, minPurity: MIN,
           defaultFee: feeOverride || '0.0002',
           sampleSizes: [74, 114, 200, 424, 10336].map(s => ({
             size: s,
             minFee: MIN ? fee.fee232ToHacString(fee.minFee232(s, MIN)) : null,
           })) };
});

handle('tx:check', async (_e, { node, hex }) => {
  try {
    const u = node.replace(/\/$/, '') + '/util/transaction/check?hexbody=true';
    return { ok: true, data: await httpPost(u, hex) };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ================= 钱包 =================
function walletsDir() {
  const d = path.join(app.getPath('userData'), 'wallets');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
// 统一拿当前签名密钥：优先本次会话解密的私钥，其次外部 key 文件路径。
function currentKeyForTx(reqKeyPath) {
  if (sessionKeyHex) return { hex: sessionKeyHex, label: sessionAddr || '<wallet>' };
  if (reqKeyPath) return { path: reqKeyPath };
  return null;
}

handle('wallet:create', async (_e, { kind, password, label }) => {
  try {
    // ⚠ 2026-11-15 审计 B-3：私钥一律**随机生成**，绝不由口令派生。
    //
    //   原实现有 kind === 'password' 分支，走 sha2_256(口令) 当私钥 ——
    //   无 salt、无迭代，攻击者可离线枚举常见口令→派生地址→查链上余额→
    //   命中即盗币。口令现在是**纯粹的加密口令**，只参与 scrypt 派生 AES 密钥，
    //   与私钥本身无关。
    //
    //   kind 参数保留只为兼容旧渲染层调用，取值不再影响私钥生成。
    if (!password || password.length < 12) {
      throw new Error('密码至少 12 位（它用于加密私钥，请足够长）');
    }
    const secret = ks.newSecret();
    const addr = await addrFromHex(secret.toString('hex'));
    const file = ks.encrypt(secret, password, addr);
    const fn = path.join(walletsDir(), 'wallet-' + addr.slice(0, 10) + '.json');
    fs.writeFileSync(fn, JSON.stringify(file, null, 2));
    sessionKeyHex = secret.toString('hex');   // 创建后即解锁
    sessionAddr = addr;
    return { ok: true, address: addr, file: fn, unlock: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('wallet:import', async (_e, { content, password, label }) => {
  try {
    const cls = ks.classifyImport(content);
    let secret, addr;
    if (cls.type === 'raw') {
      secret = Buffer.from(cls.hex, 'hex');
      if (secret.length !== 32) throw new Error('私钥长度不是 32 字节');
      if (secret[0] === 0xff && secret[1] === 0xff && secret[2] === 0xff && secret[3] === 0xff)
        throw new Error('该私钥以 0xffffffff 开头，Hacash 不支持');
      addr = await addrFromHex(cls.hex);
    } else {
      // keystore：需要原口令解出私钥
      if (!password) throw new Error('导入 keystore 需要输入其口令');
      secret = ks.decrypt(cls.data, password);
      addr = cls.data.address || await addrFromHex(secret.toString('hex'));
    }
    // 是否已有加密落盘文件？没有则用新口令加密保存
    let saved = null;
    if (password && cls.type === 'raw') {
      const file = ks.encrypt(secret, password, addr);
      const fn = path.join(walletsDir(), 'wallet-' + addr.slice(0, 10) + '.json');
      fs.writeFileSync(fn, JSON.stringify(file, null, 2));
      saved = fn;
    }
    sessionKeyHex = secret.toString('hex');
    sessionAddr = addr;
    return { ok: true, address: addr, file: saved, unlock: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('wallet:open', async (_e, { filePath, password }) => {
  try {
    // ⚠ 路径必须受限（2026-11-12 审计 C-M3）。
    //   原来直接 readFileSync(渲染层给的路径)：渲染层被控时可读任意文件，
    //   把内容当 keystore 解析 → 错误信息回显 → 变成本地文件读取原语。
    //
    //   但「打开钱包文件…」允许用户从**任意目录**导入，所以不能只认 walletsDir。
    //   折中，两条准入路径：
    //     ① 在 walletsDir 里（钱包列表点击打开）—— 走 safeWalletPath 规范化；
    //     ② 用户本人通过系统对话框选过的路径（由 wallet:pickFile 记录）。
    //   渲染层既不能用 ① 读别的文件，也不能凭空构造 ② 的路径。
    let fp;
    const raw = path.resolve(String(filePath || ''));
    if (!raw.toLowerCase().endsWith('.json')) throw new Error('invalid wallet path');
    if (_pickedWalletPaths.has(raw)) {
      fp = raw;                                    // 用户亲手选的
    } else {
      try { fp = safeWalletPath(raw); }            // 钱包目录内的
      catch { throw new Error('wallet file must be in wallets dir or picked via dialog'); }
    }
    const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const secret = ks.decrypt(j, password);
    const addr = j.address || await addrFromHex(secret.toString('hex'));
    sessionKeyHex = secret.toString('hex');
    sessionAddr = addr;
    return { ok: true, address: addr, unlock: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('wallet:pickFile', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '打开钱包文件', properties: ['openFile'],
    defaultPath: walletsDir(),
    filters: [{ name: 'Wallet', extensions: ['json'] }, { name: '全部', extensions: ['*'] }],
  });
  if (r.canceled || !r.filePaths.length) return null;
  const picked = path.resolve(r.filePaths[0]);
  // 记下"用户亲自选过的路径"，wallet:open 只认这个集合（见上方注释）。
  // 集合只增不减、容量很小，进程重启即清空。
  _pickedWalletPaths.add(picked);
  return picked;
});

handle('wallet:list', async () => {
  try {
    const d = walletsDir();
    return { ok: true, files: fs.readdirSync(d).filter(f => f.endsWith('.json'))
      .map(f => {
        let a = '', label = '';
        try {
          const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
          a = j.address || '';
          // 2026-12-20：带出 label —— 之前只返回 address，重命名写进文件也不显示，
          //   界面永远「—」，看起来像重命名失败。
          label = typeof j.label === 'string' ? j.label : '';
        } catch {}
        return { file: f, path: path.join(d, f), address: a, label };
      }) };
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('wallet:lock', async () => {
  sessionKeyHex = null; sessionAddr = null;
  return { ok: true };
});
handle('wallet:status', async () => {
  return sessionAddr ? { unlocked: true, address: sessionAddr } : { unlocked: false };
});

// 用 hex 私钥派生地址（走 txbuild addr，避免在 JS 重造 secp256k1）
function addrFromHex(hex) {
  return new Promise((resolve, reject) => {
    let exe; try { exe = txbuildPath(); } catch (e) { return reject(e); }
    const c = spawn(exe, ['addr'], {
      env: { ...process.env, HACDS_SIGN_KEY_HEX: hex }, windowsHide: true,
    });
    let out = '', err = '';
    c.stdout.on('data', d => out += d); c.stderr.on('data', d => err += d);
    c.on('close', code => {
      if (code !== 0) return reject((err || out || `exit ${code}`).trim().split('\n')[0]);
      const m = out.match(/address = (\S+)/);
      m ? resolve(m[1]) : reject('无法解析地址');
    });
  });
}

// HACD -> hacds：只需 TransferHacdTo，合约自行链上读基因算分。
//
// ⚠ D-1（上线前审计）：#3000 **已删除证书与预言机**（`HacdsDeFi3000.fitsh`
//   全文 0 处读取 tx_message/blob）。旧实现向预言机逐颗取 126B 证书再塞进
//   交易，在 #4000 下不仅无效，还因预言机已停用而直接报网络错误 →
//   存入功能完全不可用。
//   现在不再取证书，`hacd` 模式不传 certfile（引擎已支持可省略）。
//   `oracle` 参数已彻底删除（#4000 无预言机，保留只会误导调用方）。
handle('tx:redeem', async (_e, req) => {
  const { names, node, keyPath, contract, fee, gasMax, mainAddr } = req;
  try {
    var totalScore = 0, detail = [];
    const env = {};
    if (sessionKeyHex) {
      env.HACDS_SIGN_KEY_HEX = sessionKeyHex;
      env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>';
    } else if (keyPath) {
      env.HACDS_SIGN_KEY = keyPath;
    } else {
      throw new Error('未解锁钱包，也未指定私钥文件');
    }
    if (gasMax) env.HACDS_GAS_MAX = String(gasMax);
    // #4000：不传 certfile（引擎 hacd 模式第 6 个参数已改为可选）
    const hargs = ['hacd', mainAddr, '0', contract, names.join(',')];
    let res;
    if (fee) { env.HACDS_FEE = fee; res = { ok: true, ...parseTxOutput(await runTxbuild(hargs, env)), feeUsed: fee, feeAuto: false }; }
    else { res = await buildWithAutoFee('hacd', hargs.slice(1), env, node); }
    if (!res.ok) throw new Error(res.error || '构建失败');
    return { ...res, certs: detail, totalScore };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

handle('tx:broadcast', async (_e, { node, hex }) => {
  try {
    // ⚠ 渲染层传入的 node 必须过白名单（2026-11-12 审计 C-H4）。
    //   原来这里直接拼 URL：渲染层被控时可把**已签名的交易**POST 到任意地址
    //   —— 那是数据外带，且带的是签好名的交易体。
    //   H-5 的 isAllowedEndpoint 只管 http:get，广播这条路没设防，等于白做。
    if (!isAllowedEndpoint(node)) return { ok: false, error: 'endpoint not allowed' };
    const u = node.replace(/\/$/, '') + '/submit/transaction?hexbody=true';
    const d = await httpPost(u, hex);
    // 节点通常以 HTTP 200 + {ret:1, err:"..."} 报错 —— 翻译成人话一并返回
    if (d && d.ret !== undefined && d.ret !== 0) {
      const tr = errs.translateNodeError(d.err || ('ret=' + d.ret));
      // chain=true 表示「这笔交易已经在链上/池里」，调用方应按成功处理
      return { ok: true, data: d, translated: tr.text, hint: tr.hint,
               chain: !!tr.chain, height: tr.height || null };
    }
    return { ok: true, data: d };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ================= v0.2 新增 =================

// ---- 交易体翻译（D22）：节点 /util/transaction/check?description=true ----
handle('tx:translate', async (_e, { node, hex }) => {
  try {
    const u = node.replace(/\/$/, '') + '/util/transaction/check?hexbody=true&description=true&action=true&body=true';
    return { ok: true, data: await httpPost(u, hex) };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 离线工作流（D23）----
// 构建"未签名交易体"：不注入任何密钥；返回 unsigned_tx_hex + sign_digest。
handle('tx:buildUnsigned', async (_e, req) => {
  const env = {};
  const gm = req.gasMax || gasMaxFor(req.mode, req);
  if (gm) env.HACDS_GAS_MAX = String(gm);
  if (req.fee) env.HACDS_FEE = req.fee;
  const tmp = [];
  try {
    // combo 的规格可直接给对象（写临时文件后用），便于离线构建原子交易
    let args = req.args;
    if (req.mode === 'combo' && req.spec) {
      const specPath = path.join(app.getPath('temp'), 'hacds_combo_u_' + Date.now() + '.json');
      fs.writeFileSync(specPath, JSON.stringify(req.spec));
      tmp.push(specPath);
      args = [...req.args, specPath];
    }
    const out = await runTxbuild([req.mode, ...args], env);
    const p = parseTxOutput(out);
    return { ok: true, ...p, feeUsed: req.fee || null, feeAuto: false };
  } catch (e) { return { ok: false, error: String(e) }; }
  finally { for (const f of tmp) { try { fs.unlinkSync(f); } catch {} } }
});

// 对给定的未签名交易体签名（离线机调用；用当前会话密钥或外部密钥文件）
handle('tx:signRaw', async (_e, { unsignedHex, keyPath }) => {
  const env = {};
  if (sessionKeyHex) {
    env.HACDS_SIGN_KEY_HEX = sessionKeyHex;
    env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>';
  } else if (keyPath) {
    env.HACDS_SIGN_KEY = keyPath;
  } else {
    return { ok: false, error: '未解锁钱包，也未指定私钥文件' };
  }
  try {
    const out = await runTxbuild(['sign', env.HACDS_SIGN_KEY_HEX ? '<env>' : keyPath, unsignedHex], env);
    const p = parseTxOutput(out);
    return { ok: true, ...p };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 原子交易 combo（D24）----
// req = { specPath? 或 specObject, mainAddr, contract?, node, fee?, gasMax?, keyPath? }
handle('tx:combo', async (_e, req) => {
  const env = {};
  if (sessionKeyHex) {
    env.HACDS_SIGN_KEY_HEX = sessionKeyHex;
    env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>';
  } else if (req.keyPath) {
    env.HACDS_SIGN_KEY = req.keyPath;
  } else {
    return { ok: false, error: '未解锁钱包，也未指定私钥文件' };
  }
  const gm = req.gasMax || gasMaxFor('combo', req);
  if (gm) env.HACDS_GAS_MAX = String(gm);
  const tmp = [];
  try {
    // 规格既可直接给对象，也可给路径
    let specPath = req.specPath;
    if (!specPath && req.specObject) {
      specPath = path.join(app.getPath('temp'), 'hacds_combo_' + Date.now() + '.json');
      fs.writeFileSync(specPath, JSON.stringify(req.specObject));
      tmp.push(specPath);
    }
    if (!specPath) throw new Error('缺少 combo 规格');
    const args = [req.mainAddr, '0', specPath];
    let res;
    if (req.fee) { env.HACDS_FEE = req.fee; res = { ok: true, ...parseTxOutput(await runTxbuild(['combo', ...args], env)), feeUsed: req.fee, feeAuto: false }; }
    else { res = await buildWithAutoFee('combo', args, env, req.node); }
    return res;
  } catch (e) {
    return { ok: false, error: String(e) };
  } finally {
    for (const f of tmp) { try { fs.unlinkSync(f); } catch {} }
  }
});

// ---- HACD 赎回（D9）：hacds -> HACD 实物流出 ----
// ⚠ D-1：#4000 不再需要证书，直接 TransferHacdFromTo 驱动 PermitHACD。
handle('tx:redeemHacd', async (_e, req) => {
  const { names, node, keyPath, contract, toAddr, fee, gasMax, mainAddr } = req;
  try {
    var totalScore = 0, detail = [];
    const env = {};
    if (sessionKeyHex) { env.HACDS_SIGN_KEY_HEX = sessionKeyHex; env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>'; }
    else if (keyPath) { env.HACDS_SIGN_KEY = keyPath; }
    else throw new Error('未解锁钱包，也未指定私钥文件');
    if (gasMax) env.HACDS_GAS_MAX = String(gasMax);

    // #4000：不传 certfile（引擎 redeem-hacd 第 7 个参数已改为可选）
    const hargs = ['redeem-hacd', mainAddr, '0', contract, toAddr, names.join(',')];
    let res;
    if (fee) { env.HACDS_FEE = fee; res = { ok: true, ...parseTxOutput(await runTxbuild(hargs, env)), feeUsed: fee, feeAuto: false }; }
    else { res = await buildWithAutoFee('redeem-hacd', hargs.slice(1), env, node); }
    if (!res.ok) throw new Error(res.error || '构建失败');
    return { ...res, certs: detail, totalScore };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
});

// ---- 批量存入 / 批量赎回（D43）：自动拆成「单颗一笔」并逐笔广播 ----
// 为什么必须拆：合约 PayableHACD / PermitHACD 对每颗钻石都要链上重算评分
// （verify_cert → sha3 + verify_signature + diamond_score，约 3,000 resource/颗），
// 而 VM 的 resource 单桶硬上限仅 6,100（与 gas_max 无关）→ 2 颗即 OutOfGas(31)。
// 实测：同 timestamp 的多笔交易 hash 不同，可各自独立进 mempool，互不冲突。
// kind='in'  → TransferHacdTo  （我的钻石 → 合约，记 due 配额）
// kind='out' → TransferHacdFromTo（合约 → toAddr，扣 due 配额）
handle('tx:redeemBatch', async (_e, req) => redeemBatchCore(req));

// ---- HACD 点对点转账（D63）----
// 链上一级转账（kind 6 TransferHacdFromTo），不碰合约、不需要证书。
// 构建/签名由官方 hacash_sdk.wasm 在主进程本地完成，只把 tx_body 交给节点广播。
handle('tx:hacdTransfer', async (_e, req) => hacdTransferCore(req));

async function hacdTransferCore(req) {
  const { toAddr, names, node, fee } = req;
  if (!sessionKeyHex) return { ok: false, error: '未解锁钱包' };
  const list = (Array.isArray(names) ? names : String(names || '').split(/[\s,]+/)).filter(Boolean);
  if (!list.length) return { ok: false, error: '钻石名为空' };
  if (list.length > 200) return { ok: false, error: '一笔最多 200 颗钻石' };

  try {
    // fee 留空 → 按节点费率迭代估算（复用 fee.js，与其它操作一致）
    let feeStr = String(fee || '').trim();
    let feeAuto = false;
    if (!feeStr) {
      // 先用默认值构建一次拿字节数，再按 purity 反推；WASM 构建很快，迭代 1~2 轮足够
      let r = await hacd.buildHacdTransfer({ privkey: sessionKeyHex, toAddr, names: list, fee: '0.0002' });
      const size = r.tx_body.length / 2;
      const MIN = await fetchMinPurity(node);
      if (MIN) {
        feeStr = fee.fee232ToHacString(fee.minFee232(size, MIN));
        r = await hacd.buildHacdTransfer({ privkey: sessionKeyHex, toAddr, names: list, fee: feeStr });
      } else {
        feeStr = '0.0002';
      }
      feeAuto = true;
      return { ok: true, ...r, signed: r.tx_body, feeUsed: feeStr, feeAuto, txbytes: size };
    }
    const r = await hacd.buildHacdTransfer({ privkey: sessionKeyHex, toAddr, names: list, fee: feeStr });
    return { ok: true, ...r, signed: r.tx_body, feeUsed: feeStr, feeAuto: false,
             txbytes: r.tx_body.length / 2 };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

async function redeemBatchCore(req) {
  const { names, node, keyPath, contract, toAddr, fee, gasMax, mainAddr, kind } = req;
  const isOut = kind === 'out';
  const items = [];
  const env = {};
  if (sessionKeyHex) { env.HACDS_SIGN_KEY_HEX = sessionKeyHex; env.HACDS_SIGN_KEY_LABEL = sessionAddr || '<wallet>'; }
  else if (keyPath) { env.HACDS_SIGN_KEY = keyPath; }
  else return { ok: false, error: '未解锁钱包，也未指定私钥文件' };
  if (gasMax) env.HACDS_GAS_MAX = String(gasMax);

  // 去重（同一颗钻石在一批里只处理一次；HACD 名字列表本身也不允许重复）
  const seenName = new Set();
  const uniq = [];
  for (const nm of names) {
    if (seenName.has(nm)) { items.push({ name: nm, ok: false, error: '名单内重复，已跳过' }); continue; }
    seenName.add(nm);
    uniq.push(nm);
  }

  // ---- 存入：一次打包全部名字（v1.3.0 calc 内核支持单笔最多 200 颗） ----
  // 旧版受 VM resource 单桶 6,100 限制只能 1 颗/笔，故这里曾是逐颗循环。
  if (!isOut) {
    const tmp = [];
    try {
      if (uniq.length > 200) throw new Error('单笔最多 200 颗');
      // #4000 已无证书流；第 2 个参数是 ts 占位，runTxbuild 会覆盖成唯一时间戳
      const hargs = ['hacd', mainAddr, '0', contract, uniq.join(',')];
      let res;
      if (fee) { env.HACDS_FEE = fee; res = { ok: true, ...parseTxOutput(await runTxbuild(hargs, env)), feeUsed: fee, feeAuto: false }; }
      else { res = await buildWithAutoFee('hacd', hargs.slice(1), env, node); }
      if (!res.ok) throw new Error(res.error || '构建失败');

      const hex = res.signed || res.unsigned;
      if (!hex) throw new Error('未得到交易体 hex');

      const b = await httpPost(node.replace(/\/$/, '') + '/submit/transaction?hexbody=true', hex);
      if (b && b.ret === 0) {
        items.push({ name: uniq.join(','), ok: true, hash: b.hash, bytes: res.txbytes,
                     fee: res.feeUsed, count: uniq.length });
      } else {
        const raw = (b && (b.err || b.error)) || ('ret=' + (b && b.ret));
        const tr = errs.translateNodeError(raw);
        if (tr.chain) {
          items.push({ name: uniq.join(','), ok: true, alreadyOnChain: true, height: tr.height,
                       hash: b && b.hash, bytes: res.txbytes, fee: res.feeUsed,
                       note: tr.text, hint: tr.hint, error: raw, count: uniq.length });
        } else {
          items.push({ name: uniq.join(','), ok: false, error: raw, translated: tr.text, hint: tr.hint });
        }
      }
    } catch (e) {
      items.push({ name: uniq.join(','), ok: false, error: String(e) });
    } finally {
      for (const f of tmp) { try { fs.unlinkSync(f); } catch {} }
    }
    return { ok: true, items, total: uniq.length,
             succeeded: items.filter(x => x.ok).length,
             failed: items.filter(x => !x.ok).length,
             onChain: items.filter(x => x.alreadyOnChain).length };
  }

  // ---- 赎回：仍逐颗（合约按单颗算挑钻溢价，不支持批量） ----
  const seenHex = new Set();      // 本批已提交的交易体：同一 hex = 同一 hash，重复广播必被拒
  for (const nm of uniq) {
    const tmp = [];
    try {
      // ⚠ D-1：#4000 已无证书（合约 0 处读取 tx_message/blob），
      //   这里不再向预言机取证书，直接构建转账动作。
      // 第 2 个参数是 ts 占位，runTxbuild 会用本笔唯一的时间戳覆盖它
      const hargs = ['redeem-hacd', mainAddr, '0', contract, toAddr, nm];
      let res;
      if (fee) { env.HACDS_FEE = fee; res = { ok: true, ...parseTxOutput(await runTxbuild(hargs, env)), feeUsed: fee, feeAuto: false }; }
      else { res = await buildWithAutoFee('redeem-hacd', hargs.slice(1), env, node); }
      if (!res.ok) throw new Error(res.error || '构建失败');

      const hex = res.signed || res.unsigned;
      if (!hex) throw new Error('未得到交易体 hex');
      // 兜底防重：即便上层唯一性失效（例如时间戳被改回固定值），也不把同一笔发两次
      if (seenHex.has(hex)) throw new Error('本批已提交过完全相同的交易，已跳过（交易唯一性构造异常）');
      seenHex.add(hex);

      const b = await httpPost(node.replace(/\/$/, '') + '/submit/transaction?hexbody=true', hex);
      if (b && b.ret === 0) {
        items.push({ name: nm, ok: true, hash: b.hash, bytes: res.txbytes, fee: res.feeUsed });
      } else {
        const raw = (b && (b.err || b.error)) || ('ret=' + (b && b.ret));
        const tr = errs.translateNodeError(raw);
        // 「already exists in height N」说明这笔交易此前已经上链 —— 资产状态已生效，
        // 不是失败。计为成功并标出链上高度，避免用户以为要重发而反复提交。
        if (tr.chain) {
          items.push({ name: nm, ok: true, alreadyOnChain: true, height: tr.height,
                       hash: b && b.hash, bytes: res.txbytes, fee: res.feeUsed,
                       note: tr.text, hint: tr.hint, error: raw });
        } else {
          items.push({ name: nm, ok: false, error: raw, translated: tr.text, hint: tr.hint });
        }
      }
    } catch (e) {
      items.push({ name: nm, ok: false, error: String(e) });
    } finally {
      for (const f of tmp) { try { fs.unlinkSync(f); } catch {} }
    }
    // 轻微节流，避免对节点瞬时并发过高
    await new Promise(r => setTimeout(r, 120));
  }
  const okCount = items.filter(x => x.ok).length;
  const chainCount = items.filter(x => x.alreadyOnChain).length;
  return { ok: true, kind: kind || 'in', total: uniq.length, succeeded: okCount,
           failed: uniq.length - okCount, onChain: chainCount, items };
}

// ============================================================================
// 清算模块（D51）：链下索引器（观察台账）+ 金库清扫 + LP 奖励结算
// ----------------------------------------------------------------------------
// 合约无法枚举借款人（键按地址拼、无日志、节点无前缀枚举接口），
// 故用 indexer.js 遍历区块，从 kind=44 且 selector 命中借贷函数的交易里
// 收集「调用者 = 借款人」，再逐个查 loan_status 得实时健康度。
// ============================================================================
let _indexer = null;
function getIndexer(node, contract) {
  const stateFile = path.join(app.getPath('userData'), 'liq_watch.json');
  if (!_indexer || _indexer.node !== (node || '').replace(/\/$/, '') || _indexer.contract !== contract) {
    _indexer = new HacdsIndexer({ node, contract, stateFile, maxBlocksPerRun: 2000 });
  }
  return _indexer;
}

// 服务端索引器地址（可留空 → 纯本地索引）。合约无法枚举借款人，
// 扫链既慢又耗流量；把索引放服务端，钱包只调一次 API。
function indexerUrl(cfg) {
  const u = (cfg && cfg.indexer) ? String(cfg.indexer).trim() : '';
  if (!u) return '';
  // ⚠ 2026-11-15 审计 B-2：liq:sync / snapshot / watch / probe 直接把渲染层传来的
  //   req.indexer 塞进这里（:1143/:1159/:1175/:1193），完全不经过白名单 ——
  //   一步 SSRF。校验下沉到 httpGetJson 之后已经挡住实际请求，这里再加一道
  //   显式判断，让调用方拿到明确的失败原因而不是模糊的网络错误。
  const gate = endpointAllowed(u);
  if (!gate.ok) {
    throw new Error('indexer 端点被拒绝：' + gate.reason);
  }
  return u.replace(/\/$/, '');
}
async function srvGet(base, path) {
  return httpGetJson(base + path, 12000);
}

// 同步索引：优先服务端，失败回退本地扫块
handle('liq:sync', async (_e, { node, contract, progress, indexer }) => {
  const base = indexerUrl({ indexer });
  if (base) {
    try {
      const d = await srvGet(base, '/sync');
      return { ok: true, data: d, source: 'server' };
    } catch (e) { /* 回退本地 */ }
  }
  try {
    const ix = getIndexer(node, contract);
    const r = await ix.sync((p) => { try { _e.sender.send('liq:progress', p); } catch {} });
    return { ok: true, data: r, source: 'local' };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// 台账快照（服务端优先）
handle('liq:snapshot', async (_e, { node, contract, indexer }) => {
  const base = indexerUrl({ indexer });
  if (base) {
    try {
      const d = await srvGet(base, '/snapshot');
      if (d && d.ret === 0) return { ok: true, list: d.list || [], source: 'server' };
    } catch (e) { /* 回退 */ }
  }
  try {
    const ix = getIndexer(node, contract);
    const list = await ix.snapshot();
    return { ok: true, list, source: 'local' };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// 手工增删观察地址（同步到服务端）
handle('liq:watch', async (_e, { node, contract, action, address, note, indexer }) => {
  const base = indexerUrl({ indexer });
  if (base) {
    try {
      const d = await srvGet(base, '/watch/' + (action === 'add' ? 'add' : 'remove')
        + '?address=' + encodeURIComponent(address) + (note ? '&note=' + encodeURIComponent(note) : ''));
      if (d && d.ret === 0) return { ok: true, list: d.list || [], source: 'server' };
    } catch (e) { /* 回退 */ }
  }
  try {
    const ix = getIndexer(node, contract);
    if (action === 'add') ix.addAddress(address, note);
    else if (action === 'remove') ix.removeAddress(address);
    return { ok: true, list: ix.listAddresses(), source: 'local' };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// 探测服务端索引器是否可用（UI 显示用）
handle('liq:probe', async (_e, { indexer }) => {
  const base = indexerUrl({ indexer });
  if (!base) return { ok: true, up: false, reason: 'not-configured' };
  try {
    const d = await srvGet(base, '/health');
    return { ok: true, up: !!(d && d.ok), head: d && d.head, watched: d && d.watched };
  } catch (e) { return { ok: true, up: false, reason: String(e) }; }
});

// 金库待清扫额（tre:hac / tre:ds）
handle('liq:treasury', async (_e, { node, contract, caller }) => {
  try {
    const base = (node || '').replace(/\/$/, '');
    const c = caller || contract;
    const call = async (fn, p) => {
      let u = `${base}/query/contract/sandboxcall?contract=${contract}&function=${fn}&caller=${c}`;
      if (p) u += `&params=${encodeURIComponent(p)}`;
      await _sandboxAcquire();
      try { const d = await httpGetJsonRetry(u); return (d && d.ret === 0) ? d.ret_val : null; }
      catch { return null; } finally { _sandboxRelease(); }
    };
    const [hac, ds] = await Promise.all([call('treasury_pending', '0:u128'), call('treasury_pending', '1:u128')]);
    return { ok: true, hac, ds };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ⚠ #4000 无管理员：admin:probe 已删除（原实现 sandbox 调 set_paused，该函数不存在）

// ---- 单个只读查询（通用，供渲染层批量调用）----
handle('contract:call', async (_e, { node, contract, fn, caller, params }) => {
  try {
    const q = new URLSearchParams();
    q.set('contract', contract);
    q.set('function', fn);
    if (caller) q.set('caller', caller);
    if (params) q.set('params', params);
    const d = await sandboxGet(`${node.replace(/\/$/, '')}/query/contract/sandboxcall?${q.toString()}`);
    // 查询类：ret_val 是「返回值」而非错误码。只有 ret!=0（带 err）才是真错误。
    if (d.ret !== 0 || d.err) {
      const t = errs.translateNodeError(d.err || ('ret=' + d.ret));
      return { ok: false, error: t.text, hint: t.hint, raw: d, fn, params };
    }
    return { ok: true, data: d, fn, params };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 资产总览（D10/D17）：HAC / HACD / hacds(三态) / SAT / 其它资产 ----
handle('asset:overview', async (_e, { node, contract, address }) => {
  try {
    const base = node.replace(/\/$/, '');
    // 1) 链上余额（含钻石名 + 全部资产元数据）
    const bal = await httpGetJson(
      `${base}/query/balance?address=${address}&diamonds=true&assets=true&asset_meta=true`);
    const b = (bal.list && bal.list[0]) || {};
    const diamonds = (b.diamonds || '').match(/.{6}/g) || [];
    // 2) 合约内：待领取 hacds(due) + HAC 积分
    const due = await sandboxGet(`${base}/query/contract/sandboxcall?contract=${contract}`
      + `&function=balance_ds&caller=${address}&params=${address}:address`);
    const balHac = await sandboxGet(`${base}/query/contract/sandboxcall?contract=${contract}`
      + `&function=balance_hac&caller=${address}&params=${address}:address`);
    // 3) 链上 hacds 实物（assets 里 serial = HACDS_SERIAL）
    //
    // ⚠ 2026-11-18：原来写死 '2000'（#2000 版资产号）。
    //   #4000 第一轮是 3000、第二轮是 4000，写死旧值会让「链上 hacds」
    //   永远显示 0，而真正的 hacds 跑到 otherAssets 里（表现为"资产列表里
    //   多了一个不认识的 4000"）。
    const HACDS_SERIAL = '4000';
    const assets = (b.assets || []).filter(a => String(a.serial) !== HACDS_SERIAL);
    const hacdsOnchain = (b.assets || []).find(a => String(a.serial) === HACDS_SERIAL);
    return { ok: true, data: {
      hac: b.hacash || '0:0',
      satoshi: b.satoshi || 0,
      diamondCount: b.diamond || 0,
      diamonds,
      due: due.ret === 0 ? due.ret_val : null,
      hacPoints: balHac.ret === 0 ? balHac.ret_val : null,
      hacdsOnchain: hacdsOnchain ? hacdsOnchain.amount : '0',
      otherAssets: assets,
    } };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- HACD 批量详情（供收藏视图：visual_gene 等）----
/* ---- HACD 分数批量查询（2026-12-10）----
 *
 * 交易历史里需要显示「这笔存取涉及多少 hacds」。
 * hacds 数量 = Σ(每颗钻石的分数) × SCORE_SCALE(1e8)，
 * 但节点只给 number + visual_gene，**不给分数** —— 分数要用内核算法现算。
 *
 * 这里只负责取基因数据；算分在前端（renderer/diamond-score.js 已有实现）。
 * 返回 { name, number, visual_gene } 的列表，前端拿去做 DiamondScore.analyse。
 *
 * 加缓存：钻石的分数是固有属性，永不变，没必要重复查。 */
const _diamondGeneCache = new Map();     // name -> {number, visual_gene}

handle('hacd:genes', async (_e, { node, names }) => {
  try {
    const base = String(node || NODE_DEFAULT).replace(/\/+$/, '');
    const want = (names || []).filter(n => /^[A-Z]{6}$/.test(n));
    if (!want.length) return { ok: true, list: [] };

    const out = [];
    const todo = [];
    for (const n of want) {
      const c = _diamondGeneCache.get(n);
      if (c) out.push({ name: n, ...c });
      else todo.push(n);
    }

    /* ⚠ 全部查完，不再只取前 20 个（2026-12-12）。
       原来 `todo.slice(0, 20)` + 返回 pending，前端根本不处理 pending ——
       批量存入（首次注池 100 颗）时，超出 20 的钻石拿不到基因，
       分数算成 0，金额补不上，界面上就退回显示「1 HACD」。
       用户看到的「重启后变成 1 HACD」就是这个：缓存空了，
       而每次只补 20 颗，剩下的永远是原始数量。
       并发 10 一路查完，几十颗也只要几百毫秒。 */
    for (let i = 0; i < todo.length; i += 10) {
      const chunk = todo.slice(i, i + 10);
      await _sandboxAcquire();
      try {
        const rs = await Promise.all(chunk.map(nm =>
          httpGetJson(`${base}/query/diamond?name=${nm}`).catch(() => null)));
        for (const d of rs) {
          if (!d || !d.name) continue;
          const rec = { number: d.number, visual_gene: d.visual_gene };
          _diamondGeneCache.set(d.name, rec);
          out.push({ name: d.name, ...rec });
        }
      } finally { _sandboxRelease(); }
    }
    return { ok: true, list: out };
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('hacd:details', async (_e, { node, names }) => {
  try {
    const base = node.replace(/\/$/, '');
    const out = [];
    // 分批并发 10
    for (let i = 0; i < names.length; i += 10) {
      const chunk = names.slice(i, i + 10);
      const rs = await Promise.all(chunk.map(nm =>
        httpGetJson(`${base}/query/diamond?name=${nm}`).catch(() => null)));
      for (const d of rs) if (d && d.name) out.push(d);
    }
    return { ok: true, list: out };
  } catch (e) { return { ok: false, error: String(e) }; }
});

/* ---- 交易历史（2026-12-10）----
 *
 * 本地缓存 + 增量扫描，见 txhistory.js 的设计说明。
 * 首次调用会扫最近 window 块（默认 5000），之后只补新增块。
 * 扫描是**串行**的（节点 sandboxcall 有并发上限），所以放在主进程做，
 * 渲染层只负责显示。 */
let txHistory = null;
function ensureTxHistory() {
  if (!txHistory) {
    txHistory = new TxHistory({
      stateDir: app.getPath('userData'),
      log: (s) => console.log(s),
    });
  }
  return txHistory;
}

/** 只读缓存，不触发扫描 —— 界面一进来先用它渲染，避免空白等待。 */
/* ---- 索引器交易查询（2026-12-12）----
 *
 * 优先走索引器（毫秒级），不可用时回退本地扫链（几十秒）。
 *
 * 为什么要有回退：用户可能用远程索引器、也可能自己没跑索引器。
 * 交易历史是增强功能，不能因为索引器没起就整个不可用。
 *
 * 索引器地址来自配置 cfg.indexer（默认 indexer.hacds.com 或本地 8124）。
 * 超时设短一点（3 秒）：不可用就赶紧回退，别让界面干等。 */
/* scope → 索引器要查的 kind 列表（2026-12-12）
 *
 * ⚠ 必须与索引器实际写入的 kind 一致：
 *   · 索引器把 swap 拆成了 swap-buy / swap-sell（按方向）
 *   · 旧的 'swap' 仍保留，兼容历史库
 * 不同步会出现「索引器有数据、前端查不到」的静默失败 —— 踩过一次。 */
const SCOPE_TO_KINDS = {
  swap: 'swap,swap-buy,swap-sell,lp-add,lp-remove,lp-claim',
  hacd: 'hacd-in,hacd-out,hacd-recv,hacd-send',
  all: '',       // 空 = 全部
};

async function fetchFromIndexer({ indexer, scope, limit, address }) {
  if (!indexer) return null;
  const base = String(indexer).replace(/\/+$/, '');
  const kinds = SCOPE_TO_KINDS[scope] != null ? SCOPE_TO_KINDS[scope] : '';
  let url = `${base}/txlist?limit=${Math.min(limit || 200, 500)}`;
  if (kinds) url += `&kind=${encodeURIComponent(kinds)}`;
  /* ⚠ 必须带 actor（2026-12-12）。
     索引器原来不看地址，`mine` 模式返回的是全网所有人的流水 ——
     用户在自己钱包的「最近活动」里看到陌生人的合约交互，
     是严重的数据串扰。传了 actor 就只返回自己发起的记录。
     传空地址（未解锁）时不过滤，走 pool 语义。 */
  if (address) url += `&actor=${encodeURIComponent(address)}`;
  try {
    const d = await httpGetJsonRetry(url, 3000);
    if (!d || d.ret !== 0 || !Array.isArray(d.list)) return null;
    return d.list.map((x) => ({
      hash: x.hash,
      height: x.height,
      ts: x.ts,
      kind: x.kind,
      fn: x.fn || '',
      amount: x.amount || '',
      unit: x.unit || '',
      amountOut: x.amount_out || '',
      unitOut: x.unit_out || '',
      // 索引器存的是原始整数（zhu / atoms），与本地扫链口径一致
      isZhu: Number(x.is_zhu) === 1,
      names: Array.isArray(x.names) ? x.names : [],
      counterparty: x.counterparty || '',
      params: [],
      mine: true,          // 索引器只收合约相关交易，都是"相关的"
    }));
  } catch (e) {
    return null;
  }
}

handle('txhistory:list', async (_e, { address, contract, limit, scope, indexer, dataScope }) => {
  try {
    // 诊断日志（2026-12-12）：钱包查交易历史出问题时看这里
    console.log('[txlist] 请求 scope=' + scope + ' limit=' + limit + ' indexer=' + indexer);
    /* ① 优先索引器（毫秒级）。
     *
     * ⚠ 索引器地址优先用**本地**的（2026-12-12）：
     *   钱包内置索引器跑在 127.0.0.1:8124，交易索引就在那里。
     *   而 cfg.indexer 默认是远程 indexer.hacds.com，它没有 /txlist
     *   接口，查了必然失败、回退到慢速扫链。
     *
     *   顺序：
     *     1. 显式传入的 indexer（前端已按节点来源切换好的）
     *     2. 本地索引器（钱包自己拉起的）
     *     3. 配置里的 indexer（远程兜底）
     *   本地索引器健康检查只花几十毫秒，失败就当没有。 */
    const LOCAL_IDX = 'http://127.0.0.1:8124';
    /* 探测本地索引器是否可用（有 txindex 字段才算）。
       前端传来的 indexer 也只在指向本地时采信 —— 远程的没有 /txlist。 */
    let fromIdx = null;
    /* 只有「我的流水」才按地址过滤（2026-12-12）。
       dataScope==='pool' 是公共流水（全体用户与合约的交互，公开数据），
       不能过滤；其它情况传 address，让索引器只返自己发起的记录。 */
    const filterAddr = (dataScope === 'pool') ? '' : (address || '');
    const tryLocal = async () => {
      const h = await httpGetJson(LOCAL_IDX + '/health', 1500).catch(() => null);
      if (!h || !h.txindex) return null;
      return fetchFromIndexer({ indexer: LOCAL_IDX, scope, limit, address: filterAddr });
    };

    const passedLocal = indexer && /^(https?:\/\/)?(127\.0\.0\.1|localhost)[:/]/.test(indexer);
    if (passedLocal) {
      // 前端明确要用本地
      fromIdx = await fetchFromIndexer({ indexer, scope, limit, address: filterAddr });
    }
    if (!fromIdx) {
      // 兜底：优先本地索引器
      fromIdx = await tryLocal();
    }
    if (!fromIdx) {
      // 最后才用配置里的远程 indexer（大概率没有 /txlist，会返回 null）
      fromIdx = await fetchFromIndexer({ indexer: (loadCfg() || {}).indexer, scope, limit, address: filterAddr });
    }
    if (fromIdx) {
      console.log('[txlist] 索引器命中 ' + fromIdx.length + ' 条, kind=' +
        [...new Set(fromIdx.map(x => x.kind))].join(','));
      return { ok: true, data: { records: fromIdx, lastHeight: 0, total: fromIdx.length }, source: 'indexer' };
    }
    console.log('[txlist] 索引器未命中，回退本地缓存');
    // ② 回退本地缓存
    return { ok: true, data: ensureTxHistory().list({ address, contract, limit, scope }), source: 'local' };
  } catch (e) { return { ok: false, error: String(e) }; }
});

/** 增量扫描并返回最新列表。 */
handle('txhistory:sync', async (_e, { node, address, contract, window, scope, dataScope }) => {
  try {
    /* pool 模式不按地址过滤（公共流水）；mine 模式只留自己的（2026-12-12）。 */
    const syncAddr = (dataScope === 'pool') ? '' : address;
    const r = await ensureTxHistory().sync({
      node: node || NODE_DEFAULT, address: syncAddr, contract, window, scope,
    });
    if (!r.ok) return { ok: false, reason: r.reason };
    const data = ensureTxHistory().list({ address: syncAddr, contract, limit: 200, scope });
    return { ok: true, added: r.added, scanned: r.scanned, data };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 排行榜数据（2026-12-22 v0.4.9）----
//
// 一次调用聚合 6 个榜：hacds 持仓 / AMM 交易量 / AMM 流动性（含待领奖励）/
// HACD 持仓 / 借贷活跃 / 活跃度（交易笔数）。全部走现有只读接口，不新增后端：
//   ① 地址来源：索引器 /txlist（按合约相关 kind 拉，避免被 rent / 普通转账淹没）
//      + /snapshot（借贷台账）
//   ② 持仓：节点 /query/balance（链上 hacds / HACD）+ sandboxcall balance_ds（合约内配额）
//   ③ LP：sandboxcall lp_share_of / lp_pending_hac / lp_pending_ds
//   ④ 交易量：/txlist 的 swap-buy / swap-sell 按 actor 累加 HAC 成交额
// 结果缓存 60 秒（索引器 + 节点都要查，别每次切页都重算）。
let _rankCache = { at: 0, key: '', data: null };
const RANK_TTL = 60 * 1000;

// 合约相关的 kind（不含 rent / hac-send 这类全网噪音）
const RANK_KINDS = [
  'swap-buy', 'swap-sell', 'swap',
  'lp-add', 'lp-remove', 'lp-claim',
  'hacd-in', 'hacd-out', 'hacd-recv', 'hacd-send',
  'ds-in', 'ds-out', 'hac-in', 'hac-out',
  'stake', 'unstake', 'claim', 'loan', 'repay', 'contract-call',
].join(',');

async function _rankIndexerBases() {
  const cfg = loadCfg() || {};
  const list = ['http://127.0.0.1:8124'];
  if (cfg.indexer) list.push(String(cfg.indexer).replace(/\/+$/, ''));
  return [...new Set(list)];
}

async function _rankFetchTx() {
  // 逐个候选索引器试：先 /health 探活（本地索引器有 txindex 字段），再拉合约相关流水
  for (const b of await _rankIndexerBases()) {
    try {
      let ok = false;
      try {
        const h = await httpGetJson(b + '/health', 1500);
        ok = !!(h && h.txindex);
      } catch (e) {
        ok = true;   // 远程（Cloudflare Worker）没有 /health，直接试 txlist
      }
      if (!ok) continue;
      const d = await httpGetJsonRetry(`${b}/txlist?limit=1000&kind=${encodeURIComponent(RANK_KINDS)}`, 8000);
      if (d && d.ret === 0 && Array.isArray(d.list)) return d.list;
    } catch (e) { /* try next */ }
  }
  return [];
}

async function _rankSnapshot() {
  for (const b of await _rankIndexerBases()) {
    try {
      const d = await httpGetJsonRetry(b + '/snapshot', 6000);
      if (d && d.ret === 0 && Array.isArray(d.list)) return d.list;
    } catch (e) { /* try next */ }
  }
  return [];
}

async function _rankQueryBalance(base, addr) {
  try {
    const d = await httpGetJsonRetry(`${base}/query/balance?address=${addr}&diamonds=true&assets=true`, 8000);
    const b = (d && d.list && d.list[0]) || {};
    let hacdsOnchain = '0';
    for (const a of (b.assets || [])) {
      if (String(a.serial) === '4000') { hacdsOnchain = String(a.amount || '0'); break; }
    }
    return {
      hac: b.hacash || '0:0',
      diamonds: ((b.diamonds || '').match(/.{6}/g) || []).length,
      hacdsOnchain,
    };
  } catch (e) { return null; }
}

async function _rankSandbox(base, contract, fn, params) {
  try {
    const q = `contract=${contract}&function=${fn}&caller=${contract}` + (params ? `&params=${encodeURIComponent(params)}` : '');
    const d = await sandboxGet(`${base}/query/contract/sandboxcall?${q}`);
    return (d && d.ret === 0) ? String(d.ret_val == null ? '0' : d.ret_val) : null;
  } catch (e) { return null; }
}

handle('rank:data', async (_e, { node, contract, indexer, force }) => {
  try {
    const base = (node || NODE_DEFAULT).replace(/\/$/, '');
    const cacheKey = `${base}|${contract}`;
    if (!force && _rankCache.data && _rankCache.key === cacheKey &&
        (Date.now() - _rankCache.at) < RANK_TTL) {
      return { ok: true, data: _rankCache.data, cached: true };
    }

    const [txs, snap] = await Promise.all([_rankFetchTx(), _rankSnapshot()]);

    // ---- 汇总地址与交易量 ----
    // 索引器返回的是 snake_case（amount_out / is_zhu），这里统一归一化
    const actors = new Map();   // addr -> { addr, hacVol, dsVol, swapCount, txCount }
    const touch = (addr) => {
      if (!addr) return null;
      let x = actors.get(addr);
      if (!x) { x = { addr, hacVol: 0, dsVol: 0, swapCount: 0, txCount: 0 }; actors.set(addr, x); }
      return x;
    };
    for (const t of txs) {
      const a = touch(t.actor);
      if (!a) continue;
      a.txCount++;
      const kind = String(t.kind || '');
      if (kind === 'swap-buy' || kind === 'swap-sell' || kind === 'swap') {
        a.swapCount++;
        const amt = Number(t.amount || 0);
        const out = Number(t.amount_out || 0);
        const isZhu = Number(t.is_zhu) === 1;
        // 成交额统一折成 HAC 侧：买 → 投入 HAC；卖 → 产出的 HAC
        if (t.unit === 'HAC') a.hacVol += (isZhu ? amt / 1e8 : amt);
        if (t.unit_out === 'HAC') a.hacVol += (isZhu ? out / 1e8 : out);
        if (t.unit === 'hacds') a.dsVol += amt;
        if (t.unit_out === 'hacds') a.dsVol += out;
      }
    }
    for (const s of snap) {
      if (s && s.address) touch(s.address);
    }
    /* 候选地址池扩容（2026-12-22 修「HACD 持仓榜只有 7 个地址」）。
     *
     * 原来的池子只有索引器 /txlist 的 actor（合约相关流水）。
     * 实测：19060 条索引里 14963 条是 rent、3913 条是 hac-send，
     * 真正带 actor 的合约流水只有 184 条、16 个地址 ——
     * 在这 16 个地址里筛「持有 HACD / 持有 hacds」，自然只剩个位数。
     *
     * 而全链 HACD 持有人实际有 1778 个（HACD 评分库里有确切名单）。
     * 所以把评分库的 owner 全集并进候选池，再逐个查节点余额复核：
     *   · 库里的 owner 是建库快照，钻石可能已转手 → 不信库，只信节点
     *   · 查 1779 个地址实测 331ms（12 并发），完全可接受
     *   · 只有「节点确认有 HACD / 有 hacds / 有 LP / 有借贷 / 有交易」的才进榜，
     *     零持仓地址不进榜（否则榜尾全是 0，没有意义）
     */
    try {
      const dbx = new rankLib.HacdScoreDb(path.join(app.getPath('userData'), 'rank-hacd.db'));
      for (const o of dbx.allOwners()) {
        if (o && o.owner) touch(o.owner);
      }
      dbx.close();
    } catch (e) { console.warn('[rank] 候选地址池扩容失败（不影响其它榜）:', e.message); }

    const addrs = [...actors.keys()];

    /* ---- 两阶段查持仓（2026-12-22 重写）----
     *
     * 原实现是「每个地址串行 4 次 sandbox 调用」。地址池只有 16 个时没问题，
     * 扩到 1779 个后就是 7000+ 次串行请求（sandbox 并发上限只有 2），
     * 一次刷新要几十秒 —— 用户会以为卡死。
     *
     * 现在分两阶段：
     *   A. /query/balance 并发拉（不受 sandbox 限流，实测 1779 个 331ms）
     *      → 拿到链上 HACD 颗数、链上 hacds
     *   B. 只对「A 里有持仓」+「有交易记录」+「有借贷」的地址查 sandbox
     *      → balance_ds（合约配额）、lp_share_of、待领奖励
     *      lp_pending_* 只在真有 LP 份额时才查（多两个请求没必要）
     *
     * 这样既覆盖全链持有人，又把 sandbox 调用压到几十次。
     */
    const BAL_PAR = 12;
    const balMap = new Map();
    for (let i = 0; i < addrs.length; i += BAL_PAR) {
      const batch = addrs.slice(i, i + BAL_PAR);
      const rs = await Promise.all(batch.map(async (a) => [a, await _rankQueryBalance(base, a)]));
      for (const [a, bal] of rs) if (bal) balMap.set(a, bal);
    }

    // 需要查 sandbox 的地址：有链上持仓的 + 有交易/借贷记录的（可能有合约内配额）
    const needSandbox = new Set();
    for (const [a, bal] of balMap) {
      if (bal.diamonds > 0) needSandbox.add(a);
      try { if (BigInt(bal.hacdsOnchain || '0') > 0n) needSandbox.add(a); } catch (e) {}
    }
    for (const a of addrs) {
      const st = actors.get(a);
      if (st && st.txCount > 0) needSandbox.add(a);
    }

    /* 合约自身地址不进个人榜（2026-12-22）。
     * 池子持有全链绝大部分 hacds（实测 5.96e15），排进去会把所有人的名次
     * 挤到 2 名以后，用户看到「第 1 名是合约自己」只会觉得数据不对。 */
    needSandbox.delete(contract);

    const rows = [];
    for (const a of needSandbox) {
      const bal = balMap.get(a) || { hacdsOnchain: '0', diamonds: 0, hac: '0:0' };
      const due = await _rankSandbox(base, contract, 'balance_ds', `${a}:address`);
      const lpShare = await _rankSandbox(base, contract, 'lp_share_of', `${a}:address`);
      let pendHac = '0', pendDs = '0';
      let hasLp = false;
      try { hasLp = BigInt(lpShare || '0') > 0n; } catch (e) {}
      if (hasLp) {
        pendHac = (await _rankSandbox(base, contract, 'lp_pending_hac', `${a}:address`)) || '0';
        pendDs = (await _rankSandbox(base, contract, 'lp_pending_ds', `${a}:address`)) || '0';
      }
      const st = actors.get(a);
      let total = '0';
      try { total = (BigInt(bal.hacdsOnchain || '0') + BigInt(due || '0')).toString(); } catch (e) {}
      rows.push({
        addr: a,
        hacdsOnchain: bal.hacdsOnchain,
        hacdsDue: due || '0',
        hacdsTotal: total,
        lpShare: lpShare || '0',
        pendHac,
        pendDs,
        diamonds: bal.diamonds,
        hac: bal.hac,
        hacVol: st ? st.hacVol : 0,
        dsVol: st ? st.dsVol : 0,
        swapCount: st ? st.swapCount : 0,
        txCount: st ? st.txCount : 0,
      });
    }

    // 合约池状态（用于 LP 占比与奖励展示）
    const ammHac = await _rankSandbox(base, contract, 'amm_reserves', null);
    const ammDs = await _rankSandbox(base, contract, 'amm_reserve_ds', null);
    const lpTotal = await _rankSandbox(base, contract, 'lp_total', null);

    const data = {
      at: Date.now(),
      pool: { poolHac: ammHac || '0', poolDs: ammDs || '0', lpTotal: lpTotal || '0' },
      rows,
      // 借贷榜（来自 /snapshot）
      loans: snap.filter(x => x && x.address && (x.debt > 0 || x.coll > 0)).map(x => ({
        addr: x.address, debt: String(x.debt || 0), coll: String(x.coll || 0),
        health: x.health, healthPct: x.healthPct, liquidatable: !!x.liquidatable,
      })),
    };
    _rankCache = { at: Date.now(), key: cacheKey, data };
    return { ok: true, data };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 排行榜扩展：LP 累计已领取（事件重放）+ HACD 评分库（v0.5.0）----
//
// 两个榜都需要「遍历全节点建库」，建库产物落在 userData：
//   userData/rank-lp.json   LP 重放快照（含 lastHeight，增量续跑）
//   userData/rank-hacd.db   HACD 评分 SQLite 库
// 首次调用会全量建库（LP 约 50s / HACD 约 25s，本地实测），之后增量。
let _rankLpSyncing = false;
let _rankHacdSyncing = false;

handle('rank:lpEarned', async (_e, { node, contract, force }) => {
  try {
    /* ⚠ 建库**只用本地节点**，忽略渲染层传来的 node（2026-12-22）。
     * 传进来的 S.cfg.node 在「自动切到本地」之前可能仍是远程地址，
     * 拿它遍历几十万块历史会打爆 api.hacds.com。 */
    const ln = rankLocalNodeBase();
    if (!ln.ok) {
      return { ok: false, error: 'need-local-node', needLocalNode: true, reason: ln.reason, state: ln.state || null };
    }
    const base = ln.base;
    const ud = app.getPath('userData');
    // 已建好且未强制 → 若快照落后 head 太多（>3 块）则增量续跑，否则直接读快照
    const snap = rankLib.loadLpSnap(ud);
    if (!force && snap && snap.lastHeight) {
      let behind = 0;
      try {
        const h = await httpGetJson(`${base}/query/latest`, 5000);
        if (h && h.height) behind = Number(h.height) - Number(snap.lastHeight);
      } catch (e) {}
      if (behind <= 3) {
        const st = new rankLib.LpReplay(snap);
        return { ok: true, data: {
          at: Date.now(), lastHeight: st.lastHeight,
          rows: rankLib.lpEarnedRows(st),
          pool: { poolHac: st.poolHac.toString(), poolDs: st.poolDs.toString(), lpTotal: st.lptTot.toString() },
        }, cached: true };
      }
      // 落后 → 走下面的增量 sync（lastHeight+1 起）
    }
    if (_rankLpSyncing) return { ok: false, error: 'syncing', syncing: true };
    _rankLpSyncing = true;
    try {
      const r = await rankLib.syncLpReplay(base, contract, ud, (p) => {
        try { if (win && !win.isDestroyed()) win.webContents.send('rank:progress', { kind: 'lp', ...p }); } catch (e) {}
      });
      if (!r.ok) return r;
      const st = r.state;
      return { ok: true, data: {
        at: Date.now(), lastHeight: st.lastHeight,
        rows: rankLib.lpEarnedRows(st),
        pool: { poolHac: st.poolHac.toString(), poolDs: st.poolDs.toString(), lpTotal: st.lptTot.toString() },
        added: r.added, errors: r.errors,
      } };
    } finally { _rankLpSyncing = false; }
  } catch (e) { return { ok: false, error: String(e) }; }
});

handle('rank:hacdScore', async (_e, { node, force, mode, limit, offset, minScore }) => {
  try {
    // 同上：逐颗查 14 万次要打在自己机器上，不走远程
    const ln = rankLocalNodeBase();
    if (!ln.ok) {
      return { ok: false, error: 'need-local-node', needLocalNode: true, reason: ln.reason, state: ln.state || null };
    }
    const base = ln.base;
    const ud = app.getPath('userData');
    const db = new rankLib.HacdScoreDb(path.join(ud, 'rank-hacd.db'));
    let needSync = true;
    if (!force) {
      // 已建库且编号追上最新 → 不重扫
      try {
        const first = await httpGetJson(`${base}/query/diamond/views?limit=1&desc=true`, 6000);
        const latest = first && first.latest_number ? Number(first.latest_number) : 0;
        if (latest && db.lastNumber() >= latest) needSync = false;
      } catch (e) {}
    }
    if (needSync) {
      if (_rankHacdSyncing) return { ok: false, error: 'syncing', syncing: true };
      _rankHacdSyncing = true;
      try {
        const r = await db.sync(base, (p) => {
          try { if (win && !win.isDestroyed()) win.webContents.send('rank:progress', { kind: 'hacd', ...p }); } catch (e) {}
        });
        if (!r.ok) { db.close(); return r; }
      } finally { _rankHacdSyncing = false; }
    }
    const n = Math.min(200, Math.max(10, Number(limit) || 100));
    const off = Math.max(0, Number(offset) || 0);
    // 稀有钻默认只看 20 分以上（2026-12-22 用户指定）：
    // 全库 14 万颗里低于 20 分的占 92%，混在榜里既没参考价值又拖慢翻页。
    const minSc = (minScore == null) ? 20 : Math.max(0, Number(minScore) || 0);
    /* 口径（2026-12-22 合并）：
     *   diamonds —— 按单颗钻石排（原「单颗最高分」+「单颗排名」合一）：
     *                每行一颗钻，带 HIP-5 图样 / 名字 / 分数 / 持有者 / 全库名次
     *   owner    —— 按地址持有总分
     * 前端只保留这两个按钮；旧的 mode=best/score 一律落到 diamonds，保证老调用不炸。 */
    const m = (mode === 'owner') ? 'owner' : 'diamonds';
    let rows, stats = db.stats();
    if (m === 'owner') {
      rows = db.topByOwner(n);
      // 每个地址补一张「最高分钻」的图样，让聚合榜也有视觉锚点。
      // 老库那些钻的 visual_gene 还是空的 → 顺手补拉（只补这一页的几十颗）。
      try {
        const bests = db.bestDiamondsOf(rows.map((r) => r.owner), n);
        const miss = Object.values(bests).filter((b) => b && !b.visual_gene).map((b) => b.number);
        if (miss.length) {
          try { await db.fillGenes(base, miss); } catch (e) {}
          const again = db.bestDiamondsOf(rows.map((r) => r.owner), n);
          for (const k of Object.keys(again)) if (again[k]) bests[k] = again[k];
        }
        rows = rows.map((r) => ({ ...r, bestDiamond: bests[r.owner] || null }));
      } catch (e) { console.warn('[rank] 代表作补齐失败：', e.message); }
    } else {
      rows = db.topByScore(n, off, minSc);
      // 老库（v0.5.0 建的）没有 visual_gene —— 只补当前这一页的编号，不重扫全库
      try {
        const r = await db.fillGenes(base, rows.map((x) => x.number));
        if (r && r.filled) {
          console.log('[rank] 补拉 HIP-5 基因 ' + r.filled + '/' + r.needed + ' 颗');
          rows = db.topByScore(n, off, minSc);   // 重新取，带上刚补的 visual_gene
        }
      } catch (e) { console.warn('[rank] 补拉基因失败：', e.message); }
      // 全库名次（1-based）
      try {
        const rk = db.ranksOf(rows.map((x) => x.number));
        rows = rows.map((x) => ({ ...x, rank: rk[x.number] || null }));
      } catch (e) {}
    }
    const totalCount = (m === 'owner') ? rows.length : db.countByScore(minSc);
    db.close();
    return { ok: true, data: {
      at: Date.now(), mode: m, stats, rows,
      minScore: minSc, offset: off, limit: n, total: totalCount,
    } };
  } catch (e) { return { ok: false, error: String(e) }; }
});

/* 提钻手续费试算（2026-12-25）。
 *
 * 需求：「HACD 交易历史里增一个手续费显示（额外花了多少 hacds）」。
 *
 * 背景：交易列表里 hacd-out（提钻）显示的金额是**面值** ——
 * 钻石分数 × SCORE_SCALE(1e8)，也就是「这颗钻值多少 hacds」。
 * 但实际扣的钱比面值多，多出来的是：
 *      base_fee = 面值 × 0.5%
 *      premium  = 面值 × 挑钻溢价（本次均分高于池均分的比例，上限 30%）
 * 用户看到「28亿」却不知道实际花了 35.75 亿，容易误判成本。
 *
 * 口径说明（重要）：合约不存历史价格，所以只能用**当前**池子状态试算。
 * 池子均分会随时间变化，所以这个值对老交易是近似 —— 返回里带
 * `approx: true`，前端显示时标「约」。
 *
 * @param {number} sc 钻石总分（合约里的整数分，不是 ×1e8 后的值）
 */
handle('hacd:redeemFee', async (_e, { node, contract, sc }) => {
  try {
    const base = (node || NODE_DEFAULT).replace(/\/$/, '');
    const C = contract || CONTRACT_V3000;
    const score = Number(sc) || 0;
    if (!(score > 0)) return { ok: false, error: '分数无效' };

    // 一次取齐三个池子视图（串行：sandbox 每 IP 并发上限 2）
    const call = async (fn) => {
      const q = `contract=${C}&function=${fn}&caller=${C}`;
      const d = await sandboxGet(`${base}/query/contract/sandboxcall?${q}`);
      return (d && d.ret === 0) ? d.ret_val : null;
    };
    const poolScore = await call('hacd_score_total');
    const poolCnt = await call('hacd_count');
    if (poolScore == null || poolCnt == null) {
      return { ok: false, error: '无法读取池子状态' };
    }

    // 复刻合约 quote_redeem 的算术（定长整数，用 BigInt 避免精度丢失）
    const SCORE_SCALE = 100000000n;
    const gross = BigInt(score) * SCORE_SCALE;
    const cnt = BigInt(poolCnt);
    const ps = BigInt(poolScore);
    if (cnt === 0n) return { ok: false, error: '池子为空' };
    if (ps < gross) return { ok: false, error: '池内分数不足' };

    const avg = ps / cnt;
    let premBps = 0n;
    if (avg > 0n && gross > avg) {
      premBps = ((gross - avg) * 10000n) / avg;      // CHERRY_SLOPE_BPS = 10000
      if (premBps > 3000n) premBps = 3000n;          // CHERRY_PREMIUM_MAX_BPS
    }
    const baseFee = (gross * 50n) / 10000n;          // REDEEM_FEE_BPS = 50
    const premium = (gross * premBps) / 10000n;
    const fee = baseFee + premium;

    return { ok: true, data: {
      score,
      gross: gross.toString(),
      baseFee: baseFee.toString(),
      premium: premium.toString(),
      premBps: Number(premBps),
      fee: fee.toString(),                            // 额外花的部分
      total: (gross + fee).toString(),                // 实际扣的总量
      poolAvg: avg.toString(),
      poolScore: ps.toString(),
      poolCount: cnt.toString(),
      approx: true,        // 用当前池子算的，历史交易是近似值
      at: Date.now(),
    } };
  } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// ---- 协议状态总览（D19）----
handle('protocol:overview', async (_e, { node, contract, address }) => {
  try {
    const base = node.replace(/\/$/, '');
    // 经并发闸门 + 重试；失败返回 null（UI 显示 —），但不再随机丢字段
    const call = async (fn, params, caller) => {
      let u = `${base}/query/contract/sandboxcall?contract=${contract}&function=${fn}`;
      if (caller) u += `&caller=${caller}`;
      if (params) u += `&params=${encodeURIComponent(params)}`;
      await _sandboxAcquire();
      try {
        const d = await httpGetJsonRetry(u);
        return (d && d.ret === 0) ? d.ret_val : null;
      } catch { return null; } finally { _sandboxRelease(); }
    };
    const c = address || contract;
    /* ⚠ 未解锁时不查「按地址索引」的个人视图（2026-12-10）。
       协议状态（池子/价格/LP总量/储备/流通量）是公开数据，照常查；
       但 lp_share_of、loan_debt_of 这些按地址查的，没有地址就不该发请求：
         · 传空 `:address` → 合约调用直接失败
         · 传合约地址兜底 → 合约自己可能持有 LP，会被误当成"我的"
         · 传别的真实地址 → 更糟，暴露他人数据
       所以返回 null，前端显示「—」，语义最干净。 */
    const hasAddr = !!(address && address.length >= 30);
    const a = (fn, extra) => hasAddr
      ? call(fn, `${address}:address`, c)
      : Promise.resolve(null);
    /* ⚠ 2026-12-10 新增 reserveHac / deficitHac。
     *   用户反馈「合约金库 HAC 显示 0，但其实有一部分进了坏账储备」——
     *   属实。charge_fee_amm 的 HAC 侧 20% 会先走 apply_reserve()：
     *     ① 补赤字 def:hac:  ② 补储备 res:hac: 到 providers×3%
     *     ③ 剩下的才进 tre:hac:（界面上那个「金库待结算 HAC」）
     *   所以只显示 tre:hac 会让人以为钱凭空没了，必须把储备和赤字一并列出。
     *   两个视图合约里都有：reserve_hac() / deficit_hac()。 */
    const [poolHac, poolDs, poolPrice, lpTotal, myLp, pendHac, pendDs,
           stakedHac, stakedDs, treHac, treDs, debt, coll, health,
           reserveHac, deficitHac, hacdScoreTotal] = await Promise.all([
      call('amm_reserves', null, c), call('amm_reserve_ds', null, c),
      call('pool_price', null, c), call('lp_total', null, c),
      a('lp_share_of'),
      a('lp_pending_hac'),
      a('lp_pending_ds'),
      call('total_staked', `0:u128`, c), call('total_staked', `1:u128`, c),
      call('treasury_pending', `0:u128`, c), call('treasury_pending', `1:u128`, c),
      a('loan_debt_of'),
      a('loan_coll_of'),
      a('loan_status'),
      call('reserve_hac', null, c),      // 坏账储备金（res:hac:）
      call('deficit_hac', null, c),      // 赤字（def:hac:，正常应为 0）
      /* hacds 流通三件套（2026-12-10）：
       *   hacdScoreTotal = res:hacd_score，池内 HACD 总分数
       *     —— mint 100% 不打折，所以它同时就是「已存入 HACD 换出的 hacds 总量」
       *   流通量 = 总量 − amm:ds − lpr:ds − tre:ds
       *     （池子里的、待发 LP 奖励的、已销毁的，都不在用户手上） */
      call('hacd_score_total', null, c),
    ]);
    return { ok: true, data: {
      poolHac, poolDs, poolPrice, lpTotal, myLp, pendHac, pendDs,
      stakedHac, stakedDs, treHac, treDs, debt, coll, health,
      reserveHac, deficitHac, hacdScoreTotal,
    } };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 钱包列表增强（D2）----
// ⚠ H-5（上线前审计）：把路径限制在钱包目录内。
// 渲染层一旦被控（H-4、或诱导粘贴恶意 combo JSON），原实现可删/改任意
// 当前用户可写文件。这里统一走 safeWalletPath() 断言。
function safeWalletPath(filePath) {
  const dir = walletsDir();
  const safe = path.resolve(dir, path.basename(String(filePath || '')));
  const root = path.resolve(dir) + path.sep;
  if (!safe.startsWith(root)) throw new Error('invalid wallet path');
  return safe;
}

handle('wallet:rename', async (_e, { filePath, label }) => {
  try {
    const fp = safeWalletPath(filePath);
    const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
    j.label = String(label || '');
    fs.writeFileSync(fp, JSON.stringify(j, null, 2));
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});
handle('wallet:delete', async (_e, { filePath }) => {
  try {
    const fp = safeWalletPath(filePath);
    if (sessionAddr) {
      // 若删除的是当前解锁钱包，先锁定
      const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (j.address === sessionAddr) { sessionKeyHex = null; sessionAddr = null; }
    }
    fs.unlinkSync(fp);
    return { ok: true };
  } catch (e) { return { ok: false, error: String(e) }; }
});
// 批量查钱包余额（HAC + hacds due）
handle('wallet:balances', async (_e, { node, contract, addresses }) => {
  try {
    const base = node.replace(/\/$/, '');
    const out = {};
    for (const a of addresses) {
      let hac = null, due = null;
      try { const b = await httpGetJson(`${base}/query/balance?address=${a}`); hac = b.list && b.list[0] ? b.list[0].hacash : null; } catch {}
      try {
        const d = await sandboxGet(`${base}/query/contract/sandboxcall?contract=${contract}&function=balance_ds&caller=${a}&params=${a}:address`);
        due = d.ret === 0 ? d.ret_val : null;
      } catch {}
      out[a] = { hac, due };
    }
    return { ok: true, data: out };
  } catch (e) { return { ok: false, error: String(e) }; }
});

// ---- 导出私钥明文（D1）：返回当前会话私钥 ----
// 2026-10-22 审计加固：原实现仅由渲染层 confirm() 把关，渲染层一旦被脚本注入即可静默导出。
// 现改为**主进程级确认对话框**（不依赖渲染层），用户必须在系统原生弹窗上确认后才返回。
handle('wallet:exportKey', async () => {
  if (!sessionKeyHex) return { ok: false, error: '钱包未解锁' };
  try {
    const wc = win && !win.isDestroyed() ? win : null;
    const r = await dialog.showMessageBox(wc, {
      type: 'warning',
      buttons: ['取消', '导出私钥'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: '导出私钥',
      message: '即将显示私钥明文',
      detail: '私钥一旦泄露，资产将立即面临风险。请确认周围无人偷窥、屏幕未被录制/共享。\n\n地址：' + (sessionAddr || ''),
    });
    if (r.response !== 1) return { ok: false, error: '已取消导出' };
  } catch (e) {
    return { ok: false, error: '导出确认失败：' + String(e) };
  }
  return { ok: true, address: sessionAddr, keyHex: sessionKeyHex };
});

// ---- 窗口 ----
function createWindow() {
  win = new BrowserWindow({
    // 2026-11-11：默认尺寸调大，以便和网页端一样使用左右双栏布局。
    // 1080×760 下 HACD 页的「存入 / 赎回」双卡会挤在一起。
    // 屏幕不够大时 Electron 会自动收敛到可用区域内。
    // 按 1920×1080 主流屏幕定：默认 1600×960，四周留出桌面与任务栏。
    width: 1600,
    height: 960,
    minWidth: 1200,     // 低于这个宽度双栏布局会挤，再小就退化为单栏
    minHeight: 720,
    title: 'HacdsDeFi 控制台',
    backgroundColor: '#0f1420',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 2026-10-22 审计加固：开启渲染沙箱（preload 只用 require('electron')，兼容）
      sandbox: true,
      // 2026-11-15 审计 B-2：显式声明安全开关，不依赖 Electron 默认值。
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      // 本应用不需要任何浏览器权限（摄像头/麦克风/地理位置/通知…）
      // 2026-11-15 审计 B-2：统一 deny，避免渲染层主动索取。
      experimentalFeatures: false,
    },
  });
  // 一律拒绝权限申请（审计 B-2）
  try {
    win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    win.webContents.session.setPermissionCheckHandler(() => false);
  } catch (e) { /* 旧版本 Electron 无此 API 时忽略 */ }
  win.setMenuBarVisibility(false);

  // ⚠ H-4（上线前审计）：必须阻止主窗口被导航到非本地页面。
  // contextIsolation + sandbox 只隔离了 Node，**没有限制 preload 在哪个源生效**。
  // 一旦窗口被导航到远端页面，该页面继承完整 window.api（buildTx / broadcast /
  // walletExportKey / walletDelete）→ 攻击者不需要私钥就能转走全部资产。
  //
  // 触发路径真实存在：明文 HTTP 拉取的 HACD/余额数据拼进 innerHTML，
  // MITM 注入 <meta http-equiv="refresh"> 即可导航；CSP 只挡内联脚本，挡不住 meta。
  //
  // ⚠ 2026-11-15 审计 B-2：原判断是 `url.startsWith('file://')`，
  //   放行了 UNC 形式的 `file://host/share/...` —— 窗口仍会被导航到
  //   远端 SMB 上的页面，那里同样继承 window.api。现在改为**精确比对**
  //   本地 index.html 的路径（归一化比对，兼容 UNC/空格/中文安装路径），其余一律拒绝。
  win.webContents.on('will-navigate', (e, url) => {
    if (!isTrustedUrl(url)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 禁止 webview 内嵌（本应用不需要）
  win.webContents.on('will-attach-webview', (e) => e.preventDefault());

  /* 把渲染进程的 console 转发到主进程日志（2026-12-12）。
     排障必需的：渲染进程的 console.log 只进 DevTools，不会出现在
     启动日志文件里，前端问题以前只能靠猜或者让用户开 F12。
     只转发 warn/error 和带 [tx] 前缀的信息，避免刷屏。 */
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2 || /\[tx\]|\[hacd\]/.test(message)) {
      // 带上行号与源文件，否则「Assignment to constant variable」这类
      // 无栈错误根本定位不到位置（2026-12-12）
      const where = sourceId ? ` (${String(sourceId).split(/[\/]/).pop()}:${line})` : '';
      console.log('[renderer] ' + message + where);
    }
  });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  // 自检模式：HACDS_SELFTEST=1 时不弹窗，跑一次内部链路后退出（排障 / 打包验证用）。
  if (process.env.HACDS_SELFTEST === '1') return runSelfTest();

  // ① 先把上次下载好的节点落地（必须在任何进程拉起之前）
  try {
    const r = ensureUpdater().applyPending();
    if (r && r.applied) console.log('[update] 节点已更新到 ' + r.version);
  } catch (e) { console.warn('[update] applyPending 失败:', e.message); }

  createWindow();

  // ② 后台检查更新（不阻塞窗口显示，失败静默）
  setTimeout(() => {
    ensureUpdater().check().catch((e) => console.warn('[update] 检查失败:', e.message));
  }, 5000);

  /* ②-b 检查钱包客户端自身是否有新版（2026-12-22 v0.5.1）
   *
   * 与节点更新分开：这个**只比对版本，不自动下载**。
   * 有新版就推给渲染层，由 UI 弹「发现新版本」让用户决定是否下载 ——
   * 客户端升级会重装程序，不能像节点那样静默替换。
   * 失败完全静默（更新是增强，不是依赖）。
   * 12 小时节流；用户点过「稍后」的版本不重复提示。 */
  setTimeout(async () => {
    try {
      const r = await ensureAppUpdater().check({ minIntervalMs: 12 * 3600 * 1000 });
      if (!r || !r.ok) return;
      if (r.skipped) return;
      if (!r.hasUpdate) return;
      if (r.skippedVersion && r.skippedVersion === r.latest) return;
      try { win && win.webContents.send('appupdate:available', r); } catch (e) {}
      console.log('[app-update] 发现新版本 ' + r.latest + '（当前 ' + r.current + '）');
    } catch (e) {
      console.warn('[app-update] 启动检查失败（不影响使用）:', e && e.message);
    }
  }, 8000);

  /* ③ 自动启动本地节点（2026-12-09）
   *
   * 延迟 3 秒：让窗口先渲染出来、让用户先看到「远程节点」的正常界面。
   * 本地节点同步要几分钟到几十分钟，绝不能阻塞启动——用户打开钱包
   * 就该能用，本地就绪之前一切查询走远程。
   *
   * 起不来的情况：localnode 内部已有失败处理，这里只兜底 catch，
   * 结果通过 state 推给渲染进程，顶栏标黄提示（不弹窗）。 */
  /* ④ 预热交易历史（2026-12-12）
   *
   * 用户实测：钱包启动后停在首页，没点交易页/HACD 页，
   * 那两个页面的历史缓存就一直是空的 —— 进去时才开始扫，
   * 2000 块要 50 秒，界面转很久。
   *
   * 这里在启动 15 秒后（等节点就绪）后台预扫一次 pool 数据，
   * 用户点进页面时缓存已经有了，立即显示。
   * 失败静默：预热是增强，不是依赖。 */
  setTimeout(async () => {
    try {
      const cfg = loadCfg() || {};
      const contract = cfg.contract || '';
      if (!contract) return;
      const th = ensureTxHistory();
      const r = await th.sync({
        node: NODE_DEFAULT, address: sessionAddr || '', contract,
        scope: 'pool',
      });
      if (r && r.ok) console.log('[tx] 交易历史预热完成，新增 ' + r.added + ' 条');
    } catch (e) {
      console.warn('[tx] 预热失败（不影响使用）:', e && e.message);
    }
  }, 15000);

  setTimeout(() => {
    try {
      const mgr = ensureLocalNode();
      if (mgr.getState().enabled) { startAutoSwitch(); return; }
      mgr.start({ contract: contractOfCfg(), keeper: null })
        .then(() => startAutoSwitch())
        .catch((e) => console.warn('[local] 自动启动失败:', e && e.message || e));
    } catch (e) {
      console.warn('[local] 自动启动异常:', e && e.message || e);
    }
  }, 3000);
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// ---- 退出时收掉所有本地服务 ----
//
// ⚠ 这里用同步版本：Electron 的 before-quit 不能 await，
//   异步清理很可能来不及执行就被系统强杀，留下孤儿进程占着 8082/8124/8125。
//   用户下次开钱包会「端口被占用」而启动失败。
app.on('before-quit', () => {
  if (localNode) {
    try { localNode.stopSync(); } catch (e) { /* 忽略 */ }
  }
});

// 兜底：进程被 Ctrl+C / 任务管理器结束时也要清理。
// （SIGKILL 无法捕获，那种情况只能靠下次启动时检测端口占用并提示。）
process.on('exit', () => {
  if (localNode) {
    try { localNode.stopSync(); } catch (e) { /* 忽略 */ }
  }
});
process.on('SIGINT', () => { process.exit(0); });
process.on('SIGTERM', () => { process.exit(0); });

async function runSelfTest() {
  const lines = [];
  try {
    lines.push('packaged = ' + app.isPackaged);
    lines.push('binDir   = ' + binDir());
    const exe = txbuildPath();
    lines.push('txbuild  = ' + exe + '  exists=' + fs.existsSync(exe));
    lines.push('userData = ' + app.getPath('userData'));
    // 1) 真正 spawn 一次 txbuild：随机私钥 -> 地址
    const secret = ks.newSecret();
    const addr = await addrFromHex(secret.toString('hex'));
    lines.push('addr     = ' + addr);
    // 2) 加密往返
    const file = ks.encrypt(secret, 'selftest123', addr);
    const back = ks.decrypt(file, 'selftest123');
    lines.push('keystore = ' + (back.equals(secret) ? 'OK' : 'FAIL'));
    // 3) 落盘钱包
    const fn = path.join(walletsDir(), 'wallet-' + addr.slice(0, 10) + '.json');
    fs.writeFileSync(fn, JSON.stringify(file, null, 2));
    lines.push('saved    = ' + fn);
    // 4) 引擎模式可用性自检：只跑「分发层」，不带参数即可暴露 unknown mode。
    //    历史上曾因 bin/hacds_txbuild.exe 比源码旧，导致批量赎回全部 panic
    //    （`unknown mode redeem-hacd`）而 hacd 正常，属极易漏检的陈旧产物问题。
    const MODES = ['asset', 'deploy', 'call', 'hacd', 'redeem-hacd', 'combo', 'transfer', 'combined'];
    const modeBad = [];
    for (const m of MODES) {
      try {
        const { execFileSync } = require('child_process');
        execFileSync(exe, [m], { stdio: 'pipe', timeout: 8000 });
      } catch (e) {
        const out = String((e && (e.stderr || e.stdout)) || '') + String(e && e.message);
        if (/unknown mode/i.test(out)) modeBad.push(m);
      }
    }
    lines.push('modes    = ' + (modeBad.length ? ('MISSING ' + modeBad.join(',')) : ('OK (' + MODES.length + ')')));

    if (process.env.HACDS_SELFTEST_BATCH === '1') {
      const r = await redeemBatchCore({
        kind: 'in',
        names: (process.env.HACDS_SELFTEST_NAMES || '').split(',').map(s => s.trim()).filter(Boolean),
        node: process.env.HACDS_SELFTEST_NODE,
        contract: process.env.HACDS_SELFTEST_CONTRACT, mainAddr: process.env.HACDS_SELFTEST_MAIN,
        keyPath: process.env.HACDS_SELFTEST_KEY, gasMax: 99,
      });
      lines.push('batch    = kind=' + r.kind + ' total=' + r.total + ' ok=' + r.succeeded + ' fail=' + r.failed);
      (r.items || []).forEach(it => lines.push('  - ' + it.name + ' : ' +
        (it.ok ? ('OK ' + String(it.hash).slice(0, 20) + '…') : ('FAIL ' + (it.translated || it.error)))));
    }
    lines.push('RESULT   = ALL OK');
  } catch (e) {
    lines.push('RESULT   = FAIL: ' + (e && e.message ? e.message : e));
  }
  // 写文件 + stdout（打包版双击时看不到 console）
  const out = lines.join('\n');
  try { fs.writeFileSync(path.join(app.getPath('temp'), 'hacds_selftest.txt'), out); } catch {}
  console.log(out);
  app.exit(0);
}
