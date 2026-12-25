/* =============================================================================
   localnode.js —— 本地全节点 + 索引器 + keeper 的生命周期管理

   目标
   ----
   让「全本地运行」的 PC 钱包成为可能：不依赖任何远程服务，
   钱包启动时把 4 个进程一起拉起来，退出时一起收掉。

       fullnode.exe           Hacash 全节点（RPC :8082）
       hacds_indexer.py       索引器（HTTP :8124）
       hacds_build_server.py  交易构建服务（HTTP :8125）
       hacds_keeper.py        存储键续租（无需端口）

   设计取舍
   --------
   1. **只用本地回环**：所有服务只监听 127.0.0.1，不对外暴露。
      全节点 p2p 端口仍需对外（要跟其它节点同步），但 RPC 不暴露。

   2. **链数据放 userData，不放安装目录**：
      主网链数据会持续增长到几十 GB。放 Program Files 会：
        · 触发 UAC（普通用户无法写入）
        · 卸载时误删用户数据
      所以统一放 `%APPDATA%/HacdsDeFi控制台/node-data/`。

   3. **不打包链数据**：
      安装包保持 ~120 MB（Electron + 节点 + Python 运行时），
      首次启动后台同步。UI 必须明确告知「正在同步，此时钱包可用但数据较慢」。

   4. **进程退出要可靠**：
      Windows 上 Electron 退出后子进程可能残留。用 taskkill /T 杀进程树，
      并在 app 退出事件里同步清理。

   5. **keeper 默认关闭**：
      keeper 需要一个私钥去签名续租交易，会花费 HAC。
      本地用户不该被默认扣费。只有用户显式开启才跑。
   ============================================================================= */
'use strict';

/** 宽松取整（'abc' / null / undefined → 0）。健康文件里的 klen/count/period 都是整数。 */
function int(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : 0; }

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

/* ---------- 默认配置 ---------- */

// 节点可执行文件名（与官方发布包一致）
// 跨平台（2026-12-17 Mac 版支持）：Windows 用 hacash_fullnode_windows.exe，
// macOS/Linux 用 hacash_fullnode（官方各平台发布包的文件名）。
const NODE_EXE = process.platform === 'win32' ? 'hacash_fullnode_windows.exe' : 'hacash_fullnode';

const PORTS = {
  node: 8082,       // 全节点 RPC
  nodeP2P: 3337,    // 全节点 p2p（需对外，用于与其它节点同步）
  indexer: 8124,
  build: 8125,
};

/* 本地节点落后主网多少块之内，才允许接管查询（2026-12-09）。
   用户定的阈值是 3 块——主网 5 分钟一块，3 块约 15 分钟。
   取这么严是因为本地节点落后时合约状态可能与链上不一致，
   切过去会让用户看到过期的余额。 */
const READY_GAP = 3;

/* ---------- 主网节点配置模板 ---------- */
//
// 参照官方 config.md 的最小主网示例。关键项：
//   chain_id = 0        主网
//   diamond_form = true 钻石形态共识（genesis 期就定了，之后不能改）
//   server.listen_port  与钱包配置的节点端口一致
//
// ⚠ 不要用测试网的 chain_id=1，那会连到错误的链上。
//
// ⚠⚠ 2026-12-09：v1.4.0 全节点有**两种**独立的同步死锁，都实测过。
//
//   死锁 A —— 历史块应用失败（fast_sync=false 时）
//     日志反复刷：
//         [MsgHandler] inbound failed: [revert] address "..." balance 0:0 is insufficient
//         [MsgHandler] inbound failed: tx timestamp ... is in the future
//         [MsgHandler] inbound failed: future block height ... exceeds local head ...
//     某一块校验不过 → 后续块全部无法应用 → 5 个 peer 60 秒超时退出 → 永久停摆。
//     解法：**fast_sync = true**（跳过历史块的完整校验）。实测有效：
//     同一份卡在 300000 的数据改 true 后立即恢复，连续推进 30 万块，
//     区块哈希与主网逐块一致（已核对）。
//
//   死锁 B —— 请求范围越过对端 tip（**fast_sync 管不着**）
//     日志只有一条，且**没有任何 "sync blocks ... inserting" 记录**（一个块都没收到）：
//         [P2P] sync with peer N ended: no response or apply progress for 60s;
//              next_request=810001 next_apply=800001 remote_tip=806863
//              in_flight=1 pending=0 apply_queue=0/3 local_head=800000
//     节点要请求 800001..810001（1001 个块），但对端 tip 只到 806863，
//     越界 4138 个块 → 对端不应答 → 60 秒超时 → 重启后仍算同一个越界值 → 永久卡死。
//     对照：同样的 fast_sync=true，local_head=300000 的节点能正常收块并推进 ——
//     因为它的请求范围完全落在 tip 以内。
//
//   ⚠ 死锁 B 目前**没有配置项可解**（config.md 里不存在控制同步批量的选项）。
//     唯一可靠办法是清空 node-data 重新从 0 同步：全程请求范围都在 tip 以内，
//     只有追到最后 1000 块时才会短暂进入危险区。
//     这也是本文件加「停摆自动重启」的原因之一 —— 见 _startMonitor。
//
//   代价（fast_sync=true）：不重放历史交易校验。对钱包用途可以接受——
//   区块头哈希仍逐块对齐主网，而钱包真正关心的合约状态由索引器从链上读，
//   不依赖本地重放结果。
function mainnetIni(dataDir, ports) {
  return `; HacdsDeFi 本地全节点配置（由钱包自动生成）
; 主网 chain_id = 0
[engine]
data_dir = ${dataDir}
; ⚠ 必须 true：false 会在历史块校验失败处永久卡死（见上方注释）
fast_sync = true
show_miner_name = true

[p2p]
listen_ip = 0.0.0.0
listen_port = ${ports.nodeP2P}
node_name =
; 官方 boot_nodes 里的 54.193.49.59 已经下线（connect timeout），
; 换成本机实测可连的 3.145.123.7 —— 死节点会让每次握手多等一个超时。
boot_nodes = 182.92.163.225:3337,3.145.123.7:3337,54.219.80.127:3337

[server]
enable = true
listen_ip = 127.0.0.1
listen_port = ${ports.node}

[mint]
chain_id = 0
diamond_form = true

[txpool]
maxs =

[miner]
enable = false

[diamond_miner]
enable = false

[vm]
log_enable = false
log_open_height = 0
log_delete_auth_hash =
`;
}

/* ---------- 工具 ---------- */

/** 简单的 HTTP GET，用于健康探测。失败返回 null，不抛。 */
function httpGetJson(url, timeoutMs = 2000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      /* ⚠ 必须按协议选模块（2026-12-09）。
         早期实现固定用 http 模块，于是探测远程高度
         `https://api.hacds.com/query/latest` 永远失败 ——
         gap 恒为 null，就绪判定永远不成立，节点**永远不会切到本地**。
         这个 bug 只在同时用到 http 和 https 时才暴露。 */
      const isHttps = /^https:/i.test(url);
      const mod = isHttps ? require('https') : http;
      const req = mod.get(url, { timeout: timeoutMs }, (res) => {
        // 跟随重定向（Cloudflare 可能 301 到无尾斜杠的地址）
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return httpGetJson(res.headers.location, timeoutMs)
            .then((v) => finish(v), () => finish(null));
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          try { finish(JSON.parse(buf)); } catch (e) { finish(null); }
        });
      });
      req.on('timeout', () => { req.destroy(); finish(null); });
      req.on('error', () => finish(null));
    } catch (e) {
      finish(null);
    }
  });
}

/** 端口是否已有服务在监听（用能否建立连接判断）。 */
function portInUse(port) {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:' + port + '/', { timeout: 800 }, () => {
      resolve(true);
      req.destroy();
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

/**
 * 杀掉进程树。
 *
 * Windows 上 spawn 出来的 python/节点进程会再开子进程，
 * process.kill 只杀父进程，子进程会残留并继续占用端口。
 * 用 taskkill /T /F 杀整棵树。
 */
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore',
      });
    } else {
      try { process.kill(pid, 'SIGTERM'); } catch (e) { /* 已退出 */ }
    }
  } catch (e) { /* 忽略 */ }
}

/* ---------- 主类 ---------- */

class LocalNodeManager {
  /**
   * @param {object} opts
   * @param {string} opts.resourceRoot  打包后的 resources 目录（含 bin/ 与 services/）
   * @param {string} opts.userDataDir   Electron 的 userData 目录
   * @param {function} opts.log         日志回调 (line) => void
   * @param {function} opts.onState     状态变化回调 (state) => void
   */
  constructor(opts) {
    this.resourceRoot = opts.resourceRoot;
    this.userDataDir = opts.userDataDir;
    this.log = opts.log || (() => {});
    this.onState = opts.onState || (() => {});

    this.procs = {};              // name -> ChildProcess
    this.state = {
      enabled: false,
      node: 'stopped',            // stopped | starting | syncing | ready | failed
      indexer: 'stopped',
      build: 'stopped',
      keeper: 'stopped',
      height: null,
      error: null,
      // ---- 供顶栏「本地/远程」切换（2026-12-09）----
      readyForUsing: false,       // 本地节点是否可以接管查询
      remoteHeight: null,         // 远程（api.hacds.com）当前高度
      gap: null,                  // 本地落后多少块
      vmOk: false,                // 本地 VM 是否可用
    };
    this._monitor = null;
    this._shuttingDown = false;
    // 就绪判定的内部状态（见 _probeReadiness）
    this._remoteHeight = null;      // 上次探测到的远程高度
    this._lastGap = null;           // 上次的落后块数（判断差距是否在扩大）
    this._lagTicks = 0;             // 连续掉队次数（>=3 视为不健康）
    this._vmOk = false;
    this._vmCheck = 0;

    this.dataDir = path.join(this.userDataDir, 'node-data');
    this.iniPath = path.join(this.userDataDir, 'hacash.ini');
    // 记录上次跑到的最高高度，用来在下次启动前判断 node-data 是否处于
    // 同步死锁区（见 _checkSyncHealth）。单独一个文件，不进 node-data，
    // 因为 node-data 可能被整个清掉。
    this.progressPath = path.join(this.userDataDir, 'node-progress.json');
  }

  /* ---- 同步健康检查 ----
   *
   * ⚠ 2026-12-09，源码级确认的 v1.4.0 同步缺陷：
   *
   *   node/src/p2p/syncwire.rs:8      DEFAULT_MAX_BLOCKS = 10000（固定批量）
   *   node/src/sync_pipeline.rs:428   next_start = start + 10000（**不截断到 tip**）
   *   node/src/sync_pipeline.rs:123   窗口条件 next_start <= remote_tip
   *
   *   于是当 (tip − local_head) < 10000 时：
   *     发出唯一一次请求（如 800001..810001）→ next_start 变成 810001 > tip
   *     → 窗口永久关闭，此生不再补发 → 这一发若丢了就 60 秒超时死锁，**零重试**。
   *   服务端 protocol.rs:191/199 遇越界或空结果都 `return Ok(())`，静默丢弃，
   *   客户端只能干等超时。重启无效——下次算出来还是同一个 810001。
   *
   *   从 0 同步则完全不同：gap 极大 → 窗口常开；且每个响应被 20MiB
   *   (DEFAULT_MAX_BYTES) 截断成**短响应**，触发续拉，链路一直活着。
   *   实测全新目录 5~7 分钟就追平主网（`all blocks sync finished.`）。
   *
   *   ⚠ 所以**旧数据一旦停在"距 tip 不足 1 万块"的位置，就是废的**，
   *   唯一的出路是清空重同步。这里把它做成启动前自动处理：
   *   检测到高风险状态就把 node-data 改名备份、让节点从 0 重建。
   *
   *   判定不追求精确：宁可多重建一次（几分钟），也不要让用户开着一个
   *   永远不动、还不知道为什么的钱包。 */

  /** 读上次记录的进度（没有/损坏都返回 null）。 */
  _readProgress() {
    try {
      const d = JSON.parse(fs.readFileSync(this.progressPath, 'utf8'));
      if (d && Number.isFinite(d.maxHeight)) return d;
    } catch (e) { /* 首次启动或文件损坏 */ }
    return null;
  }

  /**
   * 记录当前高度（只在高度前进时写，避免频繁落盘）。
   *
   * ⚠ 必须保留 prev.completed —— 这个字段表示「曾经追平过主网」，
   * 是 _checkSyncHealth 判断旧数据值不值得保留的唯一依据。
   * 早期版本这里直接写新对象，会把 completed 冲掉，导致每次启动
   * 都误判成「从未追平」，反复清空数据。 */
  _writeProgress(height) {
    try {
      const prev = this._readProgress();
      if (prev && Number.isFinite(prev.maxHeight) && prev.maxHeight >= height) {
        return;
      }
      fs.writeFileSync(this.progressPath, JSON.stringify({
        maxHeight: height,
        completed: !!(prev && prev.completed),
        updatedAt: new Date().toISOString(),
      }, null, 2));
    } catch (e) { /* 写不了就算了，不影响主流程 */ }
  }

  /**
   * 启动前确保 node-data 不是「该死锁」的状态。
   * @returns {Promise<{reset:boolean, reason?:string}>}
   */
  async _checkSyncHealth() {
    if (!fs.existsSync(this.dataDir)) return { reset: false };

    // 只有真正有链数据才值得检查（空目录 / 只有 node.id 就不管）
    const hasChain = fs.existsSync(path.join(this.dataDir, 'block')) ||
                     fs.existsSync(path.join(this.dataDir, 'state_v1'));
    if (!hasChain) return { reset: false, reason: 'no_chain_data' };

    const prog = this._readProgress();

    /* 没有进度记录 —— 老版本（0.4.4 及更早）升级上来就是这种情况：
       那时还没有 node-progress.json。它们的链数据很可能正卡在死锁区
       （实测用户现场就是 local_head=800000、tip≈806800）。
       无法判断好坏，交给运行期的看门狗处理更稳妥：启动后若 5 分钟
       零进展且从未追平，会自动清盘重来（见 _startMonitor 情况 B）。
       这里**不**盲目清空，避免把刚好可用的数据也删掉。 */
    if (!prog || !Number.isFinite(prog.maxHeight)) {
      return { reset: false, reason: 'no_progress_record' };
    }

    // 曾经追平过主网 → 数据是好的，只是暂时落后，保留
    if (prog.completed === true) {
      return { reset: false, reason: 'synced_before' };
    }

    // 从未追平，且已经爬到一定高度（说明不是刚起步）→ 判定卡死
    // 门槛 1000：放过刚启动还没同步多少的正常情况
    if (prog.maxHeight > 1000) {
      this.log('[local] 检测到上次同步卡在高度 ' + prog.maxHeight +
        '（从未追平主网）—— 这是 v1.4.0 已知的同步死锁区，清空链数据重新同步');

      // 改名而不是删除：万一判断错了，用户的数据还在，可以手工改回来
      const bak = this.dataDir + '.stalled-' + Date.now();
      try {
        fs.renameSync(this.dataDir, bak);
        this.log('[local] 旧链数据已备份到: ' + bak);
        try { fs.unlinkSync(this.progressPath); } catch (e) { /* 本来就没有 */ }
        return { reset: true, reason: 'stalled_at_' + prog.maxHeight };
      } catch (e) {
        // 改名失败（文件被占用）：不能删，只能继续用旧数据试试
        this.log('[local] 备份旧链数据失败（' + e.message + '），继续使用现有数据');
        return { reset: false, reason: 'backup_failed' };
      }
    }

    return { reset: false, reason: 'too_early' };
  }

  /* ---- 路径 ---- */

  binPath(name) {
    return path.join(this.resourceRoot, 'bin', name);
  }

  servicesPath(name) {
    /* 打包后：resources/services/<name>（electron-builder 的 extraResources）
       开发模式：resourceRoot 是 wallet-app/，而脚本在 build/extra/services/
       —— build-fullnode-local.ps1 把服务拷到那里再打包。
       两个位置都找，省得开发时手动软链。 */
    const packed = path.join(this.resourceRoot, 'services', name);
    if (fs.existsSync(packed)) return packed;
    const dev = path.join(this.resourceRoot, 'build', 'extra', 'services', name);
    if (fs.existsSync(dev)) return dev;
    return packed;
  }

  /** Python 运行时：优先用随包的，其次系统 PATH 里的。 */
  pythonPath() {
    const bundled = this.binPath(
      process.platform === 'win32' ? 'python.exe' : 'python3');
    if (fs.existsSync(bundled)) return bundled;
    const embedded = this.binPath(
      process.platform === 'win32' ? 'python-embed/python.exe' : 'python-embed/bin/python3');
    if (fs.existsSync(embedded)) return embedded;
    // 回退：系统 Python（用户可能自己装过）
    return process.platform === 'win32' ? 'python' : 'python3';
  }

  /* ---- 状态 ---- */

  _setState(patch) {
    Object.assign(this.state, patch);
    try { this.onState(Object.assign({}, this.state)); } catch (e) { /* 忽略 */ }
  }

  getState() { return Object.assign({}, this.state); }

  /* ---- 启动 ---- */

  async start(opts = {}) {
    if (this.state.enabled) {
      this.log('[local] 已经在运行，忽略重复启动');
      return this.getState();
    }
    this._shuttingDown = false;
    this._setState({ enabled: true, error: null });

    // 契约地址随版本变，从调用方传进来（避免硬编码两份）
    this.contract = opts.contract || '';

    try {
      // ⓪ 先体检：旧链数据若停在同步死锁区，清掉重来（见 _checkSyncHealth）
      const health = await this._checkSyncHealth();
      if (health.reset) {
        this.log('[local] 链数据已重置（原因：' + health.reason + '），将从 0 重新同步');
      }

      // ① 准备目录与配置
      fs.mkdirSync(this.dataDir, { recursive: true });
      const ini = mainnetIni(this.dataDir.replace(/\\/g, '/'), PORTS);
      fs.writeFileSync(this.iniPath, ini, 'utf8');
      this.log('[local] 配置文件已写入: ' + this.iniPath);

      // ② 全节点
      await this._startNode();

      // ③ 索引器 + 构建服务（可并行，都依赖节点 RPC）
      await Promise.all([
        this._startIndexer(),
        this._startBuild(),
      ]);

      // ④ keeper：默认不启动（要花 HAC）
      if (opts.keeper) {
        await this._startKeeper(opts.keeper);
      }

      // ⑤ 后台监控
      this._startMonitor();

      return this.getState();
    } catch (e) {
      this.log('[local] 启动失败: ' + (e && e.message || e));
      this._setState({ error: String(e && e.message || e), node: 'failed' });
      await this.stop();
      return this.getState();
    }
  }

  async _startNode() {
    const exe = this.binPath(NODE_EXE);
    if (!fs.existsSync(exe)) {
      throw new Error('找不到全节点程序: ' + exe);
    }
    this._setState({ node: 'starting' });
    this.log('[local] 启动全节点…');

    // 全节点把第一个参数当**配置文件路径**（不是命令行开关）
    const child = spawn(exe, [this.iniPath], {
      cwd: path.dirname(exe),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.procs.node = child;

    child.stdout.on('data', (d) => this._pipe('node', d));
    child.stderr.on('data', (d) => this._pipe('node', d));
    child.on('exit', (code) => {
      if (this._shuttingDown) return;
      // 被 _restartNode 主动杀掉时不要报错 —— 那是预期行为
      if (this.procs.node !== child) return;
      this.log('[local] 全节点退出，code=' + code);
      this._setState({ node: code === 0 ? 'stopped' : 'failed' });
    });
    child.on('error', (e) => {
      this.log('[local] 全节点启动错误: ' + e.message);
      this._setState({ node: 'failed', error: e.message });
    });
  }

  async _startIndexer() {
    const script = this.servicesPath('hacds_indexer.py');
    if (!fs.existsSync(script)) {
      this.log('[local] 跳过索引器：找不到 ' + script);
      return;
    }
    this.log('[local] 启动索引器…');
    this._setState({ indexer: 'starting' });

    /* ⚠ 所有持久化文件必须显式指到 userData（2026-12-12）。
     *
     * 索引器脚本默认把 watch.json / txindex.db 放在**脚本同目录** ——
     * 开发时那是 wallet-app/build/extra/services/，打包后是
     * Program Files 下的 resources/services/，**普通用户不可写**，
     * 且升级安装会整个替换掉目录，历史数据全丢。
     *
     * 所以这里显式把两个路径都指到 userData：
     *   %APPDATA%/HacdsDeFiConsole/indexer-state.json
     *   %APPDATA%/HacdsDeFiConsole/txindex.db
     * 升级、重装、换安装位置都不影响。 */
    const args = [script, 'serve',
      '--node', 'http://127.0.0.1:' + PORTS.node,
      '--host', '127.0.0.1',
      '--port', String(PORTS.indexer),
      '--state', path.join(this.userDataDir, 'indexer-state.json'),
      '--tx-db', path.join(this.userDataDir, 'txindex.db'),
      // 扫描起点 = 首次注池高度（801040）。合约部署在 800000，
      // 但部署到首次有人注池之间没有业务交易，不必白扫 1000 块。
      '--tx-from', '801000'];
    if (this.contract) args.push('--contract', this.contract);

    const child = spawn(this.pythonPath(), args, {
      cwd: this.userDataDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.procs.indexer = child;

    child.stdout.on('data', (d) => this._pipe('indexer', d));
    child.stderr.on('data', (d) => this._pipe('indexer', d));
    child.on('exit', (code) => {
      if (this._shuttingDown) return;
      this.log('[local] 索引器退出，code=' + code);
      this._setState({ indexer: code === 0 ? 'stopped' : 'failed' });
    });
    child.on('error', (e) => {
      this.log('[local] 索引器启动错误: ' + e.message);
      this._setState({ indexer: 'failed' });
    });
  }

  async _startBuild() {
    const script = this.servicesPath('hacds_build_server.py');
    if (!fs.existsSync(script)) {
      this.log('[local] 跳过构建服务：找不到 ' + script);
      return;
    }
    this.log('[local] 启动构建服务…');
    this._setState({ build: 'starting' });

    const txbuild = this.binPath(process.platform === 'win32' ? 'hacds_txbuild.exe' : 'hacds_txbuild');
    const args = [script,
      '--node', 'http://127.0.0.1:' + PORTS.node,
      '--host', '127.0.0.1',
      '--port', String(PORTS.build),
      '--txbuild', txbuild];
    if (this.contract) args.push('--contract', this.contract);

    const child = spawn(this.pythonPath(), args, {
      cwd: this.userDataDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.procs.build = child;

    child.stdout.on('data', (d) => this._pipe('build', d));
    child.stderr.on('data', (d) => this._pipe('build', d));
    child.on('exit', (code) => {
      if (this._shuttingDown) return;
      this.log('[local] 构建服务退出，code=' + code);
      this._setState({ build: code === 0 ? 'stopped' : 'failed' });
    });
    child.on('error', (e) => {
      this.log('[local] 构建服务启动错误: ' + e.message);
      this._setState({ build: 'failed' });
    });
  }

  /**
   * keeper 需要一个私钥（hex）来签名续租交易。
   * 由调用方显式传入，**不落盘**——只放在环境变量里给子进程。
   */
  async _startKeeper(keeperOpts) {
    return this.startKeeper(keeperOpts);
  }

  /**
   * 独立启动 keeper（2026-12-09）。
   *
   * 与 start() 分开，因为 keeper 是**按需开启**的：它会持续花费 HAC
   * （每键 0.07 HAC 的报酬从金库出，gas 从 keeper 地址出），
   * 不该跟着钱包启动就默认跑。
   *
   * 用主钱包的私钥和余额：续租交易的 tx.main 就是 mainAddr，
   * gas 从它扣，报酬也回到它。
   */
  async startKeeper(opts) {
    const script = this.servicesPath('hacds_keeper.py');
    if (!fs.existsSync(script)) {
      throw new Error('找不到 keeper 脚本: ' + script);
    }
    if (!opts || !opts.hexKey) {
      throw new Error('未提供私钥');
    }
    if (this.procs.keeper) {
      this.log('[local] keeper 已在运行');
      return;
    }

    this.log('[local] 启动 keeper…');
    this._setState({ keeper: 'starting' });

    const node = 'http://127.0.0.1:' + PORTS.node;
    const args = [
      script, 'daemon',
      '--node', node,
      '--indexer', 'http://127.0.0.1:' + PORTS.indexer,
      '--contract', opts.contract || this.contract,
      '--main', opts.mainAddr,
      '--interval', String(opts.interval || 1800),
      '--period', String(opts.period || 3000),
      '--include-addr-keys',
    ];
    if (opts.vault) {
      args.push('--vault', opts.vault, '--vault-period', '1000');
    }

    const child = spawn(this.pythonPath(), args, {
      cwd: this.userDataDir,
      windowsHide: true,
      // 私钥只经环境变量传给子进程，不进 argv（ps / 进程列表看不到）
      env: Object.assign({}, process.env, {
        HACDS_KEEPER_KEY_HEX: opts.hexKey,
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.procs.keeper = child;

    child.stdout.on('data', (d) => this._pipe('keeper', d));
    child.stderr.on('data', (d) => this._pipe('keeper', d));
    child.on('exit', (code) => {
      delete this.procs.keeper;
      if (this._shuttingDown) return;
      this.log('[local] keeper 退出，code=' + code);
      this._setState({ keeper: code === 0 ? 'stopped' : 'failed' });
    });
    child.on('error', (e) => {
      delete this.procs.keeper;
      this.log('[local] keeper 启动错误: ' + e.message);
      this._setState({ keeper: 'failed' });
    });
  }

  /* ---- 健康状态文件（2026-12-25）----
   *
   * 租期健康值的唯一数据源是 keeper_health.json，但**它原来只有 Python
   * keeper 会写**。用户在钱包里点「续租」走的是另一条路径（主进程直接
   * buildTx 广播），所以续租成功后界面依然显示「租期未知」—— 键确实续上了，
   * 只是没有任何记录告诉索引器「刚刚续过」。
   *
   * 这里补上：续租交易广播成功后，钱包也往同一个文件写一条批次记录。
   * 格式与 hacds_keeper.py 的 _write_health() 保持一致，索引器两种来源
   * 都能直接读。
   *
   * @param {object} o
   *   o.uid    本次续租的唯一标识（通常用 tx hash 或时间戳）
   *   o.period 本次授予的期数（300 期 = 300×100 块 ≈ 104 天）
   *   o.batches [{ klen, count }] 成功的批次
   */
  writeKeeperHealth(o) {
    const opts = o || {};
    const period = int(opts.period) || 0;
    const batches = Array.isArray(opts.batches) ? opts.batches : [];
    if (!period || !batches.length) return { ok: false, reason: 'nothing_to_record' };

    /* 健康文件必须和索引器读的**同一路径**（2026-12-25 修）。
       索引器的 KEEPER_HEALTH_FILE 是 `os.path.dirname(__file__)/keeper_health.json`
       —— 也就是**脚本所在目录**，而脚本路径是 servicesPath() 解析出来的。
       所以这里不能用 resourceRoot/services（开发模式下那是 wallet-app/services，
       和真正的 build/extra/services 不是一个目录，写了索引器读不到）。
       直接复用 servicesPath()，两者必然一致。 */
    /* ⚠ 不能直接用 servicesPath('keeper_health.json')（2026-12-25）。
       servicesPath 优先返回 resourceRoot/services/<file>（打包版的布局），
       但**索引器读的是它自己脚本所在目录**下的 keeper_health.json。
       开发模式下脚本在 build/extra/services/，两者不是同一个目录 ——
       写进去索引器照样读不到，界面还是「租期未知」（实测踩过）。
       所以：先定位**索引器脚本的真实位置**，健康文件就放它旁边。 */
    const target = path.join(path.dirname(this.servicesPath('hacds_indexer.py')), 'keeper_health.json');
    const now = int(Date.now() / 1000);
    const rec = {
      ts: now,
      ts_human: new Date(now * 1000).toISOString().replace('T', ' ').slice(0, 19),
      func: 'rent_keys',
      source: 'wallet',            // 标明由钱包 UI 写入（区别于 Python keeper）
      batches_ok: batches.length,
      batches_fail: 0,
      keys_total: batches.reduce((a, b) => a + (int(b.count) || 0), 0),
      period,
      contract: this.contract || '',
      main: opts.main || '',
    };

    /* 合并已有的逐批记录：同一 (klen, count) 只保留最新的 ts。
     * keeper 的语义是「失败不刷新时间戳，让健康值持续下降」，
     * 所以只有这次成功的批次才更新，没续的保持原值。 */
    let prev = {};
    try {
      if (fs.existsSync(target)) {
        const p = JSON.parse(fs.readFileSync(target, 'utf8'));
        for (const b of (p.batches || [])) prev[int(b.klen) + ':' + int(b.count)] = b;
      }
    } catch (e) { prev = {}; }

    for (const b of batches) {
      const klen = int(b.klen), count = int(b.count);
      if (!klen || !count) continue;
      prev[klen + ':' + count] = { klen, count, ok: true, ts: now };
    }
    rec.batches = Object.keys(prev).map((k) => prev[k]).sort((a, b) => (a.klen - b.klen) || (a.count - b.count));

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, JSON.stringify(rec, null, 2), 'utf8');
      this.log('[local] 已记录续租健康状态（period=' + period + '，' + batches.length + ' 批）');
      return { ok: true, path: target, period };
    } catch (e) {
      this.log('[local] 写健康状态失败: ' + e.message);
      return { ok: false, error: String(e && e.message || e) };
    }
  }

  /** 独立停止 keeper，不影响其它服务。 */
  stopKeeper() {
    const p = this.procs.keeper;
    if (!p) { this._setState({ keeper: 'stopped' }); return; }
    this.log('[local] 停止 keeper…');
    killTree(p.pid);
    delete this.procs.keeper;
    this._setState({ keeper: 'stopped' });
  }

  /* ---- 日志节流 ----
     全节点同步时会疯狂刷屏（每秒几十行）。全部转发给 UI 会把界面卡死，
     也会把日志面板撑爆。这里只保留关键行，并且限制频率。 */
  _pipe(tag, buf) {
    const text = buf.toString('utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;

      // 捕获「同步完成」这个事实 —— 它决定下次启动时旧链数据值不值得保留。
      // 节点追平主网时会打印 "all blocks sync finished."
      if (tag === 'node' && /all blocks sync finished/i.test(line)) {
        this._synced = true;
        try {
          const r = this._readProgress();
          fs.writeFileSync(this.progressPath, JSON.stringify({
            maxHeight: (r && r.maxHeight) || this.state.height || 0,
            completed: true,
            updatedAt: new Date().toISOString(),
          }, null, 2));
        } catch (e) { /* 忽略 */ }
        this.log('[local] 全节点已追平主网');
      }

      // 只透出有价值的行
      const interesting =
        /\b(error|failed|panic|warn)\b/i.test(line) ||
        /\b(sync|height|block|listen|started|ready)\b/i.test(line);
      if (!interesting) continue;
      const now = Date.now();
      if (!this._lastLog) this._lastLog = {};
      if (now - (this._lastLog[tag] || 0) < 500) continue;   // 每个服务 2 行/秒上限
      this._lastLog[tag] = now;
      this.log('[' + tag + '] ' + line.slice(0, 200));
    }
  }

  /* ---- 监控 ----
     每 5 秒探测一次节点高度，决定 UI 显示「同步中」还是「就绪」。

     ⚠ 2026-12-09 加了两道保护，对应 v1.4.0 同步管道的两个已知缺陷
     （源码依据见 _checkSyncHealth / mainnetIni 上方的注释）：

     ① **进度记录**：把跑到的最高高度写进 node-progress.json，
        并记下「是否曾经追平过主网」(_synced)。下次启动时
        _checkSyncHealth 靠它判断旧数据还剩多少价值。

     ② **停摆恢复**：高度连续 STALL_LIMIT 次不变，就按下面两条区分：

          peers == 0                → 节点躺着不动了，重启
          peers > 0 且从未追平过     → 死锁区（gap < 10000，窗口永久关闭）。
                                      重启没用（算出来还是同一个 next_start），
                                      只能清空链数据从 0 重来。

        为什么要求「从未追平过」：追平过的节点只是暂时落后，等新块即可；
        而从未追平又停在半路的，几乎必然是撞上了那个单发窗口缺陷。 */
  _startMonitor() {
    if (this._monitor) return;
    /* 两个门槛不是一回事：
       · 无 peer → 重启（便宜、安全），60s 足够
       · 判死锁 → 清链数据（昂贵、有风险），必须收敛得多。
         主网 5 分钟一个块，一个「已追平但在等新块」的节点本来就会看起来
         长时间不动，所以这里给 5 分钟，并且要求从未追平过。 */
    const STALL_LIMIT = 12;        // 12 × 5s = 60s 无进展  → 判定 peer 掉线
    const DEADLOCK_LIMIT = 60;     // 60 × 5s = 5min 无进展 → 才考虑清数据
    const MAX_RESTARTS = 12;       // 每次会话最多重启 12 次（约每小时 12 次）
    let lastHeight = null;
    let stallCount = 0;
    let restarting = false;
    let restartCount = 0;        // 本次会话因 peer 掉线重启过几次
    let stalledResets = 0;       // 本次会话因死锁重置过几次（防止无限重建）
    // 从进度记录恢复「曾经追平过」—— 否则每次启动都会把好数据当成死锁
    const prog = this._readProgress();
    this._synced = !!(prog && prog.completed);

    this._monitor = setInterval(async () => {
      if (this._shuttingDown) return;
      const r = await httpGetJson(
        'http://127.0.0.1:' + PORTS.node + '/query/latest', 2000);
      if (r && typeof r.height === 'number') {
        const h = r.height;
        if (h !== lastHeight) {
          stallCount = 0;
          lastHeight = h;
          this._writeProgress(h);
        } else {
          stallCount++;
        }
        // 高度 > 1 就认为连上了链；同步中仍然可用（只是数据慢）
        this._setState({
          node: h > 1 ? 'ready' : 'syncing',
          height: h,
        });
      } else {
        // 节点还没起来
        if (this.state.node !== 'failed') this._setState({ node: 'syncing' });
      }

      /* 就绪判定（供顶栏「本地/远程」切换用）——
         见 _probeReadiness 的注释：高度接近主网还不够，必须同时在长。 */
      this._probeReadiness(lastHeight).catch(() => {});

      /* 停摆检测 */
      if (stallCount >= STALL_LIMIT && !restarting) {
        const st = await httpGetJson(
          'http://127.0.0.1:' + PORTS.node + '/status', 2000);
        const peers = st && typeof st.peers === 'number' ? st.peers : null;

        if (peers === 0) {
          /* 情况 A：连 peer 都没了 —— 重启拉起来就行。
             实测这是**最常见**的卡住形式：三个 boot node 会同时断开，
             节点之后再也不主动重连（源码里没有重连定时器）。而重启
             立刻见效——实测把 30000 的家底一次拉到 150000，连续 5 批成功。
             额外保护：重启次数上限，避免在完全断网的机器上空转。 */
          if (restartCount < MAX_RESTARTS) {
            restarting = true;
            restartCount++;
            this.log('[local] 同步停摆（高度 ' + lastHeight + ' 已 60s 不变且无 peer），' +
              '重启全节点（第 ' + restartCount + '/' + MAX_RESTARTS + ' 次）…');
            await this._restartNode();
            stallCount = 0;
            restarting = false;
          } else {
            stallCount = 0;
            this.log('[local] 已重启 ' + MAX_RESTARTS + ' 次仍连不上 peer，' +
              '请检查网络。链数据保留在本地，恢复后继续同步。');
          }

        } else if (stallCount >= DEADLOCK_LIMIT && !this._synced && stalledResets < 2) {
          /* 情况 B：有 peer，连续 5 分钟零进展，且从未追平过 → 死锁区。
             重启无效（next_start 从本地状态重算，每次都一样），
             只能清空链数据从 0 重来。最多自动做 2 次，之后只告警，
             避免在异常环境下无限重建、反复清盘。 */
          restarting = true;
          stalledResets++;
          this.log('[local] 同步死锁（高度卡在 ' + lastHeight + '，有 ' + peers +
            ' 个 peer 但 5 分钟零进展）—— 清空链数据重新同步（第 ' + stalledResets + ' 次）');
          await this._resetChainData();
          stallCount = 0;
          restarting = false;

        } else if (stallCount >= DEADLOCK_LIMIT && !this._synced) {
          // 已经自动重建过 2 次还是不行：不再折腾磁盘，留给用户判断
          stallCount = 0;
          this.log('[local] 同步仍然没有进展（高度 ' + lastHeight + '）。' +
            '已自动重建 2 次，请检查网络或改用远程节点。');

        } else {
          /* 追平过的节点暂时落后是正常的（主网 5 分钟一块），不折腾 */
          stallCount = 0;
        }
      }

      // 顺带探索引器 / 构建服务是否活着
      const idx = await httpGetJson(
        'http://127.0.0.1:' + PORTS.indexer + '/health', 1500);
      this._setState({ indexer: idx ? 'ready' : (this.procs.indexer ? 'starting' : 'stopped') });

      const bld = await httpGetJson(
        'http://127.0.0.1:' + PORTS.build + '/health', 1500);
      this._setState({ build: bld ? 'ready' : (this.procs.build ? 'starting' : 'stopped') });
    }, 5000);
  }

  /* ---- 本地节点就绪判定 ----
   *
   * 用途：顶栏显示「本地/远程」，以及决定什么时候把 cfg.node 从远程切到本地。
   *
   * ⚠ 为什么不能只看「高度接近主网」：
   *   实测过——磁盘上可能躺着一份高度很高但**已经死掉**的链数据
   *   （peer 掉线后节点不重连，高度永久冻结）。这种数据高度看着正常，
   *   切过去用户会看到**过期的余额和合约状态**，比直接用远程更危险。
   *
   * 三条同时满足才算就绪：
   *   ① 高度 >= 远程高度 − READY_GAP(3)
   *   ② 本地**跟随**远程（差距没有持续扩大）—— 证明不是僵死数据
   *   ③ 本地 RPC 能正常应答一次合约查询（证明 VM 状态可用）
   *
   * 关于 ② 的演变：最初写成「本地高度最近涨过」，结果在**已追平**的节点上
   * 必然误判 —— 主网 5 分钟一个块，而监控 5 秒一次，高度长时间不变是常态。
   * 改成比较「与远程的差距是否扩大」后，平静期不会误伤，掉队时又能抓住。
   */
  async _probeReadiness(localHeight) {
    if (typeof localHeight !== 'number' || localHeight <= 1) {
      this._setState({ readyForUsing: false, remoteHeight: null, gap: null });
      return;
    }

    // ① 远程高度（用于算落后多少）。失败就沿用上次的值，避免网络抖动误判
    let remoteHeight = this._remoteHeight;
    try {
      const rr = await httpGetJson(
        'https://api.hacds.com/query/latest', 4000);
      if (rr && typeof rr.height === 'number') {
        remoteHeight = rr.height;
        this._remoteHeight = remoteHeight;
      }
    } catch (e) { /* 沿用旧值 */ }

    const gap = (typeof remoteHeight === 'number')
      ? remoteHeight - localHeight : null;

    /* ② 是否「活着」—— 判据是**本地跟随远程**，不是「本地高度在涨」。
     *
     * ⚠ 2026-12-10 修正：原实现要求「本地高度最近涨过」，这是错的。
     *   主网约 5 分钟出一个块（block_target_seconds=300），而监控每 5 秒
     *   探一次 —— 高度 60 秒不涨才是常态。于是 grewTicks 每 60 秒就耗尽，
     *   已追平的节点被判成「僵死」，立刻切回远程，过一会儿又切回来，
     *   界面上表现为反复横跳。
     *
     * 真正要防的是「高度很高但永远追不上链头的冻结数据」—— 那个用
     * 「和远程的差距是否在扩大」来判才准确：
     *
     *   · 远程涨、本地也涨   → 跟随正常，健康
     *   · 远程涨、本地不动   → 差距越拉越大，这才是不健康
     *   · 远程也不动         → 平静期，什么都不说明，沿用上次结论
     *
     * 滑差窗口：连续 3 次探测（15 秒）差距没有扩大即视为跟随正常。
     * 主网 5 分钟才出一个块，就算本地刚好错过一轮，也有充足余量。 */
    const prevGap = this._lastGap;
    if (typeof gap === 'number' && typeof prevGap === 'number') {
      if (gap > prevGap + READY_GAP) {
        // 差距明显扩大 → 本地掉队了
        this._lagTicks = (this._lagTicks || 0) + 1;
      } else {
        this._lagTicks = 0;      // 跟上了（或远程也没动）
      }
    }
    this._lastGap = gap;
    const following = (this._lagTicks || 0) < 3;

    // ③ VM 可用：查一个合约的只读视图
    let vmOk = false;
    if (!this.contract) {
      // 还没配合约地址（启动早期）—— 无法验证，按不可用处理，别急着切
      vmOk = false;
    } else if (typeof this._vmCheck === 'number' && Date.now() - this._vmCheck < 60000) {
      vmOk = this._vmOk;                       // 60 秒内验过就不重复打
    } else {
      /* 参数名是 function，不是 fn —— 写错会得到 "function cannot be empty"。
       *
       * 判据是「节点答了没」而不是「ret 是不是 0」：
       * 同步早期合约章节还没到，sandboxcall 会回
       *   {"ret":1,"err":"NotFindContract(N): cannot find contract edition ..."}
       * 这**恰恰证明** RPC 和 VM 通路是通的，只是链高还不够。
       * 若按 ret===0 判，追平前的每一次探测都会失败，永远不 ready。 */
      const vs = await httpGetJson(
        'http://127.0.0.1:' + PORTS.node + '/query/contract/sandboxcall' +
        '?contract=' + encodeURIComponent(this.contract) +
        '&caller=' + encodeURIComponent(this.contract) +
        '&function=amm_reserves', 3000);
      vmOk = !!vs;                       // 有应答即可（含 NotFindContract）
      this._vmOk = vmOk;
      this._vmCheck = Date.now();
    }

    const ready = (gap !== null && gap <= READY_GAP) && following && vmOk;

    this._setState({
      readyForUsing: ready,
      remoteHeight: typeof remoteHeight === 'number' ? remoteHeight : null,
      gap,
      vmOk,
    });
  }

  /** 杀掉并重新拉起全节点（数据留在磁盘，只重新握手）。 */
  async _restartNode() {
    try {
      const p = this.procs.node;
      if (p) {
        killTree(p.pid);
        delete this.procs.node;
        this._setState({ node: 'starting' });
        // 等 taskkill 真正落地，否则新进程会撞上数据目录锁
        await new Promise((r) => setTimeout(r, 2500));
      }
      await this._startNode();
      this.log('[local] 全节点已重启');
    } catch (e) {
      this.log('[local] 重启全节点失败: ' + (e && e.message || e));
      this._setState({ node: 'failed' });
    }
  }

  /**
   * 清空链数据并让节点从 0 重新同步。
   *
   * 只用于「同步死锁区」这一种情况——重启解决不了，因为
   * node/src/sync_pipeline.rs 的 next_start 是从本地状态重算的，
   * 每次算出来还是同一个越界值（详见 _checkSyncHealth 的注释）。
   *
   * 旧数据改名备份而不是删除：万一判断有误，用户的数据还在。
   * 备份目录会持续累积，所以顺手清掉更早的备份（只留最近一份）。
   */
  async _resetChainData() {
    try {
      const p = this.procs.node;
      if (p) {
        killTree(p.pid);
        delete this.procs.node;
        this._setState({ node: 'starting' });
        await new Promise((r) => setTimeout(r, 2500));
      }

      // 清掉旧的备份，避免磁盘被反复占满
      try {
        const dir = path.dirname(this.dataDir);
        const base = path.basename(this.dataDir) + '.stalled-';
        for (const name of fs.readdirSync(dir)) {
          if (name.startsWith(base)) {
            fs.rmSync(path.join(dir, name), { recursive: true, force: true });
          }
        }
      } catch (e) { /* 清理失败不影响主流程 */ }

      const bak = this.dataDir + '.stalled-' + Date.now();
      try {
        fs.renameSync(this.dataDir, bak);
        this.log('[local] 旧链数据已备份到: ' + bak);
      } catch (e) {
        // 改名失败就不删了，硬删有丢数据风险；让它继续用旧数据
        this.log('[local] 备份失败（' + e.message + '），保留现有数据');
        await this._startNode();
        return;
      }

      // 进度记录一并作废，否则下次启动会按旧高度再判一次
      try { fs.unlinkSync(this.progressPath); } catch (e) { /* 本来就没有 */ }

      fs.mkdirSync(this.dataDir, { recursive: true });
      await this._startNode();
      this._synced = false;
      this.log('[local] 已清空链数据，全节点重新同步中');
    } catch (e) {
      this.log('[local] 重置链数据失败: ' + (e && e.message || e));
      this._setState({ node: 'failed' });
    }
  }

  /* ---- 停止 ---- */

  async stop() {
    this._shuttingDown = true;
    if (this._monitor) {
      clearInterval(this._monitor);
      this._monitor = null;
    }
    const names = ['keeper', 'build', 'indexer', 'node'];
    for (const n of names) {
      const p = this.procs[n];
      if (!p) continue;
      this.log('[local] 停止 ' + n + '…');
      killTree(p.pid);
      delete this.procs[n];
    }
    // 给 taskkill 一点时间真正结束进程
    await new Promise((r) => setTimeout(r, 800));
    this._setState({
      enabled: false,
      node: 'stopped', indexer: 'stopped',
      build: 'stopped', keeper: 'stopped',
      height: null,
    });
  }

  /** 同步停止（给 process.on('exit') 用，不能 await）。 */
  stopSync() {
    this._shuttingDown = true;
    for (const n of Object.keys(this.procs)) {
      killTree(this.procs[n] && this.procs[n].pid);
      delete this.procs[n];
    }
  }
}

module.exports = { LocalNodeManager, PORTS, mainnetIni };
