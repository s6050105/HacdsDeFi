const { contextBridge, ipcRenderer } = require('electron');

// 只暴露白名单能力，渲染进程拿不到 Node / fs / 私钥。
contextBridge.exposeInMainWorld('api', {
  // 账户（外部 key 文件）
  pickKey: () => ipcRenderer.invoke('key:pick'),
  keyAddr: (path) => ipcRenderer.invoke('key:addr', path),

  // 钱包（加密 keystore）
  walletCreate: (req) => ipcRenderer.invoke('wallet:create', req),
  walletImport: (req) => ipcRenderer.invoke('wallet:import', req),
  walletOpen: (req) => ipcRenderer.invoke('wallet:open', req),
  walletPickFile: () => ipcRenderer.invoke('wallet:pickFile'),
  walletList: () => ipcRenderer.invoke('wallet:list'),
  walletLock: () => ipcRenderer.invoke('wallet:lock'),
  walletStatus: () => ipcRenderer.invoke('wallet:status'),
  walletRename: (req) => ipcRenderer.invoke('wallet:rename', req),
  walletDelete: (req) => ipcRenderer.invoke('wallet:delete', req),
  walletBalances: (req) => ipcRenderer.invoke('wallet:balances', req),
  walletExportKey: () => ipcRenderer.invoke('wallet:exportKey'),

  // 交易
  buildTx: (req) => ipcRenderer.invoke('tx:build', req),
  buildUnsigned: (req) => ipcRenderer.invoke('tx:buildUnsigned', req),
  signRaw: (req) => ipcRenderer.invoke('tx:signRaw', req),
  redeem: (req) => ipcRenderer.invoke('tx:redeem', req),
  redeemHacd: (req) => ipcRenderer.invoke('tx:redeemHacd', req),
  redeemBatch: (req) => ipcRenderer.invoke('tx:redeemBatch', req),
  hacdTransfer: (req) => ipcRenderer.invoke('tx:hacdTransfer', req),
  combo: (req) => ipcRenderer.invoke('tx:combo', req),
  broadcast: (req) => ipcRenderer.invoke('tx:broadcast', req),
  checkTx: (req) => ipcRenderer.invoke('tx:check', req),
  translateTx: (req) => ipcRenderer.invoke('tx:translate', req),

  // 资产 / 协议 / 管理员
  assetOverview: (req) => ipcRenderer.invoke('asset:overview', req),
  hacdDetails: (req) => ipcRenderer.invoke('hacd:details', req),
  // 只取钻石基因（number + visual_gene），供前端算分数用（2026-12-10）
  hacdGenes: (req) => ipcRenderer.invoke('hacd:genes', req),
  // 提钻手续费试算（2026-12-25）：按钻石分数算实际扣多少 hacds（含费）
  hacdRedeemFee: (req) => ipcRenderer.invoke('hacd:redeemFee', req),
  protocolOverview: (req) => ipcRenderer.invoke('protocol:overview', req),

  // ---- 交易历史（2026-12-10）----
  // txList 只读缓存（快），txSync 触发增量扫描（慢，首次几秒）
  txList: (req) => ipcRenderer.invoke('txhistory:list', req),
  txSync: (req) => ipcRenderer.invoke('txhistory:sync', req),
  // 排行榜聚合数据（2026-12-22 v0.4.9）
  rankData: (req) => ipcRenderer.invoke('rank:data', req),
  // 排行榜扩展（v0.5.0）：LP 累计已领取（事件重放）+ HACD 评分库
  rankLpEarned: (req) => ipcRenderer.invoke('rank:lpEarned', req),
  rankHacdScore: (req) => ipcRenderer.invoke('rank:hacdScore', req),
  onRankProgress: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('rank:progress', h); return () => ipcRenderer.removeListener('rank:progress', h); },
  // 清算模块（D51）
  liqSync: (req) => ipcRenderer.invoke('liq:sync', req),
  liqSnapshot: (req) => ipcRenderer.invoke('liq:snapshot', req),
  liqWatch: (req) => ipcRenderer.invoke('liq:watch', req),
  liqTreasury: (req) => ipcRenderer.invoke('liq:treasury', req),
  liqProbe: (req) => ipcRenderer.invoke('liq:probe', req),
  onLiqProgress: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('liq:progress', h); return () => ipcRenderer.removeListener('liq:progress', h); },
  contractCall: (req) => ipcRenderer.invoke('contract:call', req),

  // 通用
  // 客户端版本号（来自 package.json / app.getVersion()），供顶栏显示，避免 UI 写死版本漂移
  appVersion: () => ipcRenderer.invoke('app:version'),
  // 剪贴板写入（2026-12-19）：走主进程 clipboard，绕开被禁用的网页 clipboard 权限
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write', text),
  httpGet: (req) => ipcRenderer.invoke('http:get', req),
  loadCfg: () => ipcRenderer.invoke('cfg:load'),
  saveCfg: (cfg) => ipcRenderer.invoke('cfg:save', cfg),

  // ---- 本地全节点（2026-12-09）----
  localNodeState: () => ipcRenderer.invoke('localnode:state'),
  localNodeStart: (opts) => ipcRenderer.invoke('localnode:start', opts),
  localNodeStop: () => ipcRenderer.invoke('localnode:stop'),
  localNodeInfo: () => ipcRenderer.invoke('localnode:info'),
  onLocalNodeState: (cb) => {
    const h = (_e, st) => cb(st);
    ipcRenderer.on('localnode:state', h);
    return () => ipcRenderer.removeListener('localnode:state', h);
  },
  onLocalNodeLog: (cb) => {
    const h = (_e, line) => cb(line);
    ipcRenderer.on('localnode:log', h);
    return () => ipcRenderer.removeListener('localnode:log', h);
  },
  // 本地节点就绪 / 失联时，主进程主动通知切换查询地址（2026-12-09）
  onNodeSwitch: (cb) => {
    const h = (_e, info) => cb(info);
    ipcRenderer.on('node:switch', h);
    return () => ipcRenderer.removeListener('node:switch', h);
  },
  nodeVersionInfo: () => ipcRenderer.invoke('localnode:nodeVersion'),
  checkNodeUpdate: () => ipcRenderer.invoke('localnode:checkUpdate'),
  startKeeper: (opts) => ipcRenderer.invoke('localnode:startKeeper', opts),
  // 钱包手动续租成功后记录健康状态（2026-12-25）
  recordRent: (req) => ipcRenderer.invoke('localnode:recordRent', req),
  // 续租批次清单：只读本地索引器（远程没有健康数据，2026-12-25）
  rentBatches: (req) => ipcRenderer.invoke('rent:batches', req),
  stopKeeper: () => ipcRenderer.invoke('localnode:stopKeeper'),

  // ---- 钱包客户端自更新（2026-12-22 v0.5.1）----
  // 检查 -> 提示 -> 用户确认 -> 下载（带进度）-> 打开安装包
  checkAppUpdate: (opts) => ipcRenderer.invoke('appupdate:check', opts),
  checkAppUpdateQuiet: () => ipcRenderer.invoke('appupdate:checkQuiet'),
  appUpdateInfo: () => ipcRenderer.invoke('appupdate:info'),
  downloadAppUpdate: (asset) => ipcRenderer.invoke('appupdate:download', { asset }),
  cancelAppUpdate: () => ipcRenderer.invoke('appupdate:cancel'),
  skipAppVersion: (version) => ipcRenderer.invoke('appupdate:skip', { version }),
  installAppUpdate: (filePath) => ipcRenderer.invoke('appupdate:install', { filePath }),
  openAppRelease: () => ipcRenderer.invoke('appupdate:openRelease'),
  onAppUpdateAvailable: (cb) => {
    const h = (_e, info) => cb(info);
    ipcRenderer.on('appupdate:available', h);
    return () => ipcRenderer.removeListener('appupdate:available', h);
  },
  onAppUpdateProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('appupdate:progress', h);
    return () => ipcRenderer.removeListener('appupdate:progress', h);
  },
  onAppUpdateLog: (cb) => {
    const h = (_e, line) => cb(line);
    ipcRenderer.on('appupdate:log', h);
    return () => ipcRenderer.removeListener('appupdate:log', h);
  },
});
