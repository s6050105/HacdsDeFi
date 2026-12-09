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

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

/* ---------- 默认配置 ---------- */

// 节点可执行文件名（与官方发布包一致）
const NODE_EXE = 'hacash_fullnode_windows.exe';

const PORTS = {
  node: 8082,       // 全节点 RPC
  nodeP2P: 3337,    // 全节点 p2p（需对外，用于与其它节点同步）
  indexer: 8124,
  build: 8125,
};

/* ---------- 主网节点配置模板 ---------- */
//
// 参照官方 config.md 的最小主网示例。关键项：
//   chain_id = 0        主网
//   diamond_form = true 钻石形态共识（genesis 期就定了，之后不能改）
//   server.listen_port  与钱包配置的节点端口一致
//
// ⚠ 不要用测试网的 chain_id=1，那会连到错误的链上。
function mainnetIni(dataDir, ports) {
  return `; HacdsDeFi 本地全节点配置（由钱包自动生成）
; 主网 chain_id = 0
[engine]
data_dir = ${dataDir}
fast_sync = false
show_miner_name = true

[p2p]
listen_ip = 0.0.0.0
listen_port = ${ports.nodeP2P}
node_name =
boot_nodes = 182.92.163.225:3337,54.193.49.59:3337,54.219.80.127:3337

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
      const req = http.get(url, { timeout: timeoutMs }, (res) => {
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
    };
    this._monitor = null;
    this._shuttingDown = false;

    this.dataDir = path.join(this.userDataDir, 'node-data');
    this.iniPath = path.join(this.userDataDir, 'hacash.ini');
  }

  /* ---- 路径 ---- */

  binPath(name) {
    return path.join(this.resourceRoot, 'bin', name);
  }

  servicesPath(name) {
    return path.join(this.resourceRoot, 'services', name);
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

    const args = [script, 'serve',
      '--node', 'http://127.0.0.1:' + PORTS.node,
      '--host', '127.0.0.1',
      '--port', String(PORTS.indexer)];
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

    const txbuild = this.binPath('hacds_txbuild.exe');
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
     每 5 秒探测一次节点高度，决定 UI 显示「同步中」还是「就绪」。 */
  _startMonitor() {
    if (this._monitor) return;
    let lastHeight = null;
    let stallCount = 0;

    this._monitor = setInterval(async () => {
      if (this._shuttingDown) return;
      const r = await httpGetJson(
        'http://127.0.0.1:' + PORTS.node + '/query/latest', 2000);
      if (r && typeof r.height === 'number') {
        const h = r.height;
        if (h !== lastHeight) {
          stallCount = 0;
          lastHeight = h;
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

      // 顺带探索引器 / 构建服务是否活着
      const idx = await httpGetJson(
        'http://127.0.0.1:' + PORTS.indexer + '/health', 1500);
      this._setState({ indexer: idx ? 'ready' : (this.procs.indexer ? 'starting' : 'stopped') });

      const bld = await httpGetJson(
        'http://127.0.0.1:' + PORTS.build + '/health', 1500);
      this._setState({ build: bld ? 'ready' : (this.procs.build ? 'starting' : 'stopped') });
    }, 5000);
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
