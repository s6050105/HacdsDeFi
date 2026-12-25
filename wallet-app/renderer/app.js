'use strict';
const $ = (s) => document.querySelector(s);
// 取词（i18n.js 提供）
const t = (k, p) => window.I18N.t(k, p);
// HTML 转义：凡是要拼进 innerHTML 的**远端/外部文本**（节点或索引器返回的
// error / hint / description / ret_val 等）都必须先过这里，防止把远端内容当作
// HTML 注入界面（审计 D-1）。本地 i18n 文案与本地计算出的数字可不必转义。
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 把页面上带 data-i18n 的元素按当前语言刷新（用于静态标签）
function applyI18nStatic() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const k = el.dataset.i18n;
    el.textContent = window.I18N.t(k);
  });
  // 属性型文案（tooltip 等）
  document.querySelectorAll('[data-i18n-title]').forEach(el => {
    el.title = window.I18N.t(el.dataset.i18nTitle);
  });
}

// ===================== 状态 =====================
const S = {
  cfg: { node: 'https://api.hacds.com',
         indexer: 'https://indexer.hacds.com',
         contract: 'bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h' },
  // ---- 节点来源（2026-12-09）----
  // 主进程会自动跑本地全节点，就绪后推 'node:switch' 让我们切过去。
  // nodeSource 只用于 UI 显示与调试；真正的地址在 cfg.node / cfg.indexer。
  nodeSource: 'remote',        // 'remote' | 'local'
  nodeInfo: null,              // { localHeight, remoteHeight, gap }
  remoteCfg: null,             // 切到本地前的原始配置，用于切回
  nodeCustom: false,           // 用户自己填了节点地址 → 不再自动切换
  keyPath: null,
  addr: null,
  unlocked: false,
  // ⚠ #4000 无管理员概念：isAdmin 已删除
  pending: null,       // 最近一次构建结果
  tab: 'home',         // 默认页签：首页（2026-12-10）
  toolsGroup: 'query', // 工具页当前分组：query / ops / rent / advanced
  // ---- 协议状态缓存（2026-12-17 UI 优化：协议独立页 / 概览 KPI / 借贷页共用）----
  proto: null,         // 最近一次 protocol:overview 数据
  loanStatus: null,    // 最近一次 loan_status 查询（借贷页信息栏用）
  // ---- 我的地址（资产页，2026-12-17）----
  addrList: null,      // keystore 文件列表 [{file,path,address,label}]
  addrBal: {},         // address -> 余额缓存（按需刷新，不进页面自动拉）
  overview: null,      // 资产总览数据缓存
  hacdList: null,      // HACD 详情缓存（null = 未加载过，刷新时跳过）
  poolHacdList: null,  // 合约地址内的 HACD 缓存（null = 未加载过）
  poolHacdCount: 0,    // 合约地址内的 HACD 数量（未加载详情前用于按钮计数）
  hacdSel: null,       // 当前“查看详情”的钻石名
  hacdChecked: [],     // 批量勾选的钻石名（Ctrl/Shift）—— 左侧「我的钻石」，用于存入
  // 合约池的勾选独立（2026-12-10）：右边是赎回、左边是存入，
  // 共用一个集合会导致「勾了准备赎回，结果被左边的存入按钮当成要存」。
  poolChecked: [],     // 合约池勾选的钻石名，用于批量赎回
  hacdAnchor: null,    // Shift 连选的锚点
  combo: [],           // “加入组合”暂存的动作规格
  // ---- 金库分红（2026-11-18）----
  vaultHold: 0,        // 钱包持有的 3001 份数（链上余额）
  vaultStaked: 0,      // 已质押进合约 B 的份数
  vaultDue: 0,         // 已结算待提现（zhu）—— >0 时页签显示金色圆点
  vaultData: null,     // 上一次查询的完整数据（get_shares/get_due/...）
  vaultAt: 0,          // 上次刷新时间戳（30 秒缓存）
  vaultRefSeq: 0,      // 持仓引用序号（用于选择要质押的钻石/份额，预留）
  // ---- 股权 OTC 原子交易（2026-11-18）----
  // 卖家付出 3001，买家付出 HAC/HACD/资产（≤3 种）。字段见 otcState()
  otc: null,           // 表单状态，惰性初始化
  otcTx: null,         // 最近一次构建的未签名交易体
  otcPreview: null,    // 翻译结果（{ header, actions[] }）
  ver: '',             // 客户端版本（主进程 app.getVersion()，自更新页/顶栏共用）
  _pendingRent: null,   // 待记录的续租批次（广播成功后写健康文件）
  rankHacdPage: 0,     // 稀有钻榜当前页（0-based）
  rankHacdLastMode: '',// 上次口径，用于切换口径时把页码归零
};

const ASSETS = {
  hac:  'assets/hac.svg',
  hacd: 'assets/hacd.svg',
  hacds:'assets/hacds_icon_64.png',
  sat:  'assets/tokens/sat.svg',
};
// 按资产符号取图标（来自 hacashdex 的 assets/<sym>.(svg|png)）
function tokenIcon(sym) {
  const s = String(sym || '').toLowerCase();
  const map = { hac: 'assets/hac.svg', hacd: 'assets/hacd.svg', carat: 'assets/tokens/carat.png', hacp: 'assets/tokens/hacp.png' };
  return map[s] || '';
}

// 单位换算：HAC 字符串 "a:b" → 十进制
function hacToNum(hacStr) {
  if (!hacStr) return 0;
  const [a, b] = String(hacStr).split(':');
  const unit = parseInt(b || '248', 10);
  return parseInt(a || '0', 10) / Math.pow(10, 248 - unit);
}
const fmt = (n, d = 4) => (typeof n === 'number' && isFinite(n)) ? n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
// atoms（1e8 精度）→ 可读
// ⚠️ 单位约定（务必按字段用对函数）：
//   atoms（资产最小单位，decimal=8）—— hacds/due/loan:coll/amm:ds/链上资产余额
//   zhu（HAC 的 1:240，1 HAC = 1e8 zhu）—— bal:hac 积分 / amm:hac / loan:debt / 金库 HAC 侧
//   两者都是「数值 / 1e8 = 个数」，故换算公式相同；分开命名只为语义清晰、防错。
const ATOMS_PER_UNIT = 1e8;
const atoms = (n) => (n == null ? '—' : (Number(n) / ATOMS_PER_UNIT).toLocaleString('en-US', { maximumFractionDigits: 8 }));
const zhu   = (n) => (n == null ? '—' : (Number(n) / ATOMS_PER_UNIT).toLocaleString('en-US', { maximumFractionDigits: 8 }));
// LP 份额 lpt = √(hac×ds)，无定标（设计 v4 §7），直接按原值显示
const share = (n) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 4 }));
// 【展示专用】hacds 链上原始量（atoms）。
// #4000 是 **decimal=0**：1 atom = 1 hacds，atoms 原值**就是个数**，不需要 ÷1e8。
// （旧版 #2000 是 decimal=8，那时才要 ÷1e8；那套口径已作废。）
// 仅用于「只读展示面板」（资产总览的链上实物 / 协议状态的池与账单侧），
// 让链上数字与浏览器、交易所接口保持同一口径（raw atoms）。
// ⚠ 不要用在操作区（输入框 / swap / 注入）：那里也用原值，但走输入校验路径。
// 【单位约定 D55】HAC 一律用 HAC（人类单位）；hacds 一律用 atoms（raw）。
// 合约的 bal:hac / amm:hac / loan:debt 等是 **zhu**（1 HAC = 1e8 zhu），
// 显示与输入都要 ÷1e8 换成 HAC；旧代码直接把 zhu 原样输出（数字小得看不懂）。
// hacds 侧（#2000 amount）则统一保留 atoms 原值，不换算。
const hacOf = (zhuVal) => {
  if (zhuVal == null) return '—';
  const v = Number(zhuVal) / ATOMS_PER_UNIT;
  return (Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 8 }) : '—') + ' HAC';
};

/**
 * zhu → HAC 文本，用 BigInt 精确换算（2026-12-10）。
 *
 * 为什么不用 hacOf：储备金/赤字可能到 1e10+ zhu，Number 只有 53 位有效位，
 * 大数会丢精度甚至显示成科学计数法。这里整数除法保留 8 位小数。
 */
const zhuToHacText = (zhuVal) => {
  if (zhuVal == null || zhuVal === '') return '—';
  try {
    const z = BigInt(String(zhuVal));
    const neg = z < 0n;
    const a = neg ? -z : z;
    const SCALE = 100000000n;                    // 1 HAC = 1e8 zhu
    const int = a / SCALE;
    const frac = (a % SCALE).toString().padStart(8, '0').replace(/0+$/, '');
    const txt = int.toLocaleString('en-US') + (frac ? '.' + frac : '');
    return (neg ? '-' : '') + txt + ' HAC';
  } catch (e) {
    return '—';
  }
};
// HAC 输入框（人类单位）：填了数字就当 HAC，转成 zhu 上链。
//: 单笔存入的硬上限：合约 PayableHACD 走 rv64im 内核 score_sum，一次最多 200 颗。
//: 这个数字必须和 HacdsDeFi3000.fitsh 的 MAX_DEPOSIT_COUNT 保持一致。
const MINT_MAX = 200;

const HAC_RE = /^-?\d+(\.\d+)?$/;
function hacInputToZhu(str) {
  const s0 = String(str == null ? '' : str).trim();
  if (!HAC_RE.test(s0)) return null;
  const v = Number(s0);
  if (!Number.isFinite(v) || v < 0) return null;
  return String(Math.round(v * ATOMS_PER_UNIT));
}

const rawHacds = (n, withUnit) => {
  if (n == null) return '—';
  let v;
  try { v = BigInt(String(n)).toLocaleString('en-US'); }
  catch (e) { v = Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
  return withUnit ? v + ' hacds' : v;
};

// ===================== 日志 =====================
function log(msg, cls) {
  const el = document.createElement('div');
  const ts = new Date().toTimeString().slice(0, 8);   // 不能叫 t，会遮蔽取词函数
  el.innerHTML = `<span class="t">${ts}</span><span class="${cls || ''}"></span>`;
  el.lastChild.textContent = msg;
  $('#log').appendChild(el);
  $('#log').scrollTop = $('#log').scrollHeight;
}
function logErr(prefix, e) {
  // 错误可能是多种形状：{error} | {ok:false,error} | {ok:true,data:{ret,err}} | Error | string
  let msg = '', hint = '';
  if (e == null) msg = 'unknown error';
  else if (typeof e === 'string') msg = e;
  else if (e.error) { msg = e.error; hint = e.hint || ''; }
  else if (e.data && (e.data.err || e.data.error)) { msg = e.data.err || e.data.error; }
  else if (e.data && e.data.ret !== undefined && e.data.ret !== 0) { msg = 'ret=' + e.data.ret; }
  else if (e.raw && e.raw.err) { msg = e.raw.err; }
  else msg = (e.message || JSON.stringify(e));
  // 注：英文错误的翻译在主进程完成（contract-errors.js），渲染层只负责展示
  log(prefix + msg + (hint ? '（' + hint + '）' : ''), 'err');
}

// ===================== 配置 =====================
async function initCfg() {
  const c = await window.api.loadCfg();
  Object.assign(S.cfg, c || {});
  $('#node').value = S.cfg.node;
  $('#contract').value = S.cfg.contract;
  const ie = $('#indexer'); if (ie) ie.value = S.cfg.indexer || '';
  // 用户以前存过自定义节点 → 记住，别再自动切到本地
  markCustomNodeIfAny();
  // 不是自定义的话，记下这个远程地址，切本地时用它回切
  if (!S.nodeCustom) {
    S.remoteCfg = { node: S.cfg.node, indexer: S.cfg.indexer };
  }
}
function readCfgFromUI() {
  S.cfg.node = $('#node').value.trim();
  S.cfg.contract = $('#contract').value.trim();
  const ie = $('#indexer');
  if (ie) S.cfg.indexer = ie.value.trim();
  // 用户填了非默认、非本地的地址 → 视为自定义，自动切换不再覆盖它
  markCustomNodeIfAny();
}

/**
 * 判断当前输入框里的地址是否算「用户自定义」。
 *
 * 默认远程地址和本地地址都不算——前者是初始值，后者是我们自己填的。
 * 其余一律算自定义，此后停止自动切换，把控制权交回用户。
 */
function markCustomNodeIfAny() {
  const n = (S.cfg.node || '').replace(/\/+$/, '');
  const isLocal = n === LOCAL_NODE_URL;
  const isDefaultRemote = n === DEFAULT_REMOTE_NODE;
  S.nodeCustom = !isLocal && !isDefaultRemote;
}

// ===================== 节点来源切换（2026-12-09）=====================
//
// 主进程启动时会自动拉起本地全节点。未追平前一切查询走远程，
// 追平后推 'node:switch' 让我们切到本地。用户配的策略：
//   · 落后 ≤ 3 块才算追平
//   · 写操作照常走当前节点（不因本地没就绪就拦住）
//   · 本地起不来只标黄，不弹窗
//
// ⚠ 切节点必须清缓存：S.overview / vaultData 等都是**上一个节点**的快照，
//   混用会让用户看到两个节点的数据拼在一起。

const LOCAL_NODE_URL = 'http://127.0.0.1:8082';
const LOCAL_INDEXER_URL = 'http://127.0.0.1:8124';
const DEFAULT_REMOTE_NODE = 'https://api.hacds.com';

/** 清掉所有与节点来源相关的缓存，切节点前后必须调用。 */
function dropNodeCaches() {
  S.overview = null;
  S.hacdList = null;
  S.poolHacdList = null;
  S.poolHacdCount = 0;
  S.vaultData = null;
  S.vaultAt = 0;
  S.hacdSel = null;
}

/**
 * 切到指定节点来源。
 * @param {'local'|'remote'} target
 * @param {object} info 主进程给的 { localHeight, remoteHeight, gap }
 */
function switchNodeSource(target, info) {
  if (target === S.nodeSource) return;
  dropNodeCaches();

  if (target === 'local') {
    // 记住原配置，切回时原样恢复（用户可能自己填过自定义节点）
    if (!S.remoteCfg) {
      S.remoteCfg = { node: S.cfg.node, indexer: S.cfg.indexer };
    }
    S.cfg.node = LOCAL_NODE_URL;
    S.cfg.indexer = LOCAL_INDEXER_URL;
  } else {
    if (S.remoteCfg) {
      S.cfg.node = S.remoteCfg.node;
      S.cfg.indexer = S.remoteCfg.indexer;
    }
  }

  S.nodeSource = target;
  S.nodeInfo = info || null;

  // 顶栏输入框同步显示（用户能直接看到当前用的是哪个）
  const ne = $('#node'); if (ne) ne.value = S.cfg.node;
  const ie = $('#indexer'); if (ie) ie.value = S.cfg.indexer;

  renderNodeBadge();
  log(target === 'local'
    ? t('node.switchedLocal', { h: (info && info.localHeight) || '?' })
    : t('node.switchedRemote'), target === 'local' ? 'ok' : '');

  // 切完立刻重拉一次数据，否则界面上还是旧节点的数字
  if (S.addr) refreshOverview();
}

/** 侧栏底部的连接状态条（2026-12-17：原顶栏节点徽章迁入侧栏）。 */
function renderNodeBadge() {
  const dot = $('#sideConnDot'), txt = $('#sideConnTxt'), sub = $('#sideConnSub'), btn = $('#sideConn');
  if (!txt) return;
  const isLocal = S.nodeSource === 'local';
  const info = S.nodeInfo || {};
  if (dot) dot.className = 'side-conn-dot ' + (isLocal ? 'is-local' : 'is-remote');
  if (isLocal) {
    txt.textContent = t('node.badgeLocal', { h: info.localHeight != null ? info.localHeight : '—' });
    if (btn) btn.title = t('node.tipLocal');
  } else {
    // 远程有两种情况：本地在同步中 / 本地不可用
    const gap = info.gap;
    if (gap != null) {
      txt.textContent = t('node.badgeRemoteSyncing', { g: gap });
      if (btn) btn.title = t('node.tipRemoteSyncing');
    } else {
      txt.textContent = t('node.badgeRemote');
      if (btn) btn.title = t('node.tipRemote');
    }
  }
  // 第二行：区块高度（取本地/远程中已知的一个）
  if (sub) {
    const h = (info.localHeight != null ? info.localHeight
             : info.remoteHeight != null ? info.remoteHeight : null);
    sub.textContent = (h != null) ? (t('side.height') + ' ' + Number(h).toLocaleString('en-US')) : '';
  }
  // 兼容旧元素（若还有 #nodeBadge）
  const old = $('#nodeBadge');
  if (old) old.hidden = true;
}

/** 监听主进程的切换通知 + 本地节点状态（用于徽章上的进度）。 */
function initNodeSwitch() {
  if (!window.api || !window.api.onNodeSwitch) return;
  window.api.onNodeSwitch((info) => {
    if (!info) return;
    // 用户手动改过节点地址 → 尊重他的选择，不再自动切换到本地。
    // 判定依据：当前地址既不是远程默认，也不是本地地址。
    if (S.nodeCustom) return;
    switchNodeSource(info.target, info);
  });
  // 本地节点状态推送：只更新徽章上的落后块数，不切源
  if (window.api.onLocalNodeState) {
    window.api.onLocalNodeState((st) => {
      if (!st) return;
      S.nodeInfo = {
        localHeight: st.height,
        remoteHeight: st.remoteHeight,
        gap: st.gap,
      };
      renderNodeBadge();
    });
  }
  renderNodeBadge();
}

// ===================== 图标小工具 =====================
function assetIcon(kind) {
  const src = ASSETS[kind];
  if (!src) return '';
  if (src.endsWith('.svg')) return `<img src="${src}" alt="">`;
  return `<img src="${src}" alt="">`;
}

// ===================== 资产总览 + 协议状态 =====================
async function refreshOverview() {
  /* ⚠ 未解锁也要拉协议状态（2026-12-10）。
     池子 HAC / hacds、池价、LP 总量、储备金、hacds 流通量都是公开数据，
     不带个人色彩。原来 `if (!S.addr) return` 让新用户一进来什么都看不到。
     资产总览仍需地址，没解锁就跳过。 */
  readCfgFromUI();
  const addrOrEmpty = S.addr || '';

  const p = await window.api.protocolOverview({
    node: S.cfg.node, contract: S.cfg.contract, address: addrOrEmpty,
  });
  if (p.ok) {
    renderProtocol(p.data);
    renderLoanStatus(p.data);
    // 加流动性卡若正开着，同步刷新池比例与配平建议
    const lc = document.querySelector('[data-op-card="addLiq"]');
    if (lc) liquidityUpdate(OPS.find(o => o.id === 'addLiq'), lc);
  } else {
    logErr(t('r.protoFail'), p);
  }

  // 资产总览需要钱包地址
  if (S.addr) {
    const a = await window.api.assetOverview({
      node: S.cfg.node, contract: S.cfg.contract, address: S.addr,
    });
    if (a.ok) { S.overview = a.data; renderAssets(a.data); }
    else { logErr(t('r.assetsFail'), a); }
  }
  // 当前页正在看概览 / 资产页 → 用新数据重绘该页（不重跑 RPC，直接把缓存画出来）
  if (S.tab === 'home' && ($('#panels') || {}).innerHTML !== undefined) {
    const k = $('#panels .kpi-grid');
    if (k) renderHomeKpis(k);
  }
  if (S.tab === 'assets') {
    if (S.unlocked && S.overview) renderAssets(S.overview);
    renderHacdSummary();
  }
  // 顺带刷新块高缓存（deadline 自动填充用）
  await refreshHeightCache();

  // ⚠ 2026-11-18：必须在这里探一次金库，否则「金库分红」页签永远不出现。
  //
  //   原实现只在**切换到 vault 页签时**才调 refreshVault()（见 renderTabs 的
  //   onSelect），但页签是否渲染又取决于 S.vaultHold —— 于是形成死锁：
  //     不切过去 → 不查询 → vaultHold 永远是 0 → 页签不渲染 → 永远切不过去
  //
  //   持有 4001 的用户因此**根本看不到这个页签**（实测反馈）。
  //   现在改成每次刷新资产时顺带探一次；refreshVault 内部有 30 秒缓存，
  //   不会因为频繁刷新而多打 RPC。
  await refreshVault();
  renderTabs();          // 探测结果可能让页签出现/消失

  // 第二段：HACD 列表跟随刷新。
  // 必须放在 assetOverview 之后（loadHacdDetails 依赖 S.overview.diamonds）。
  await refreshHacdLists(true);
}

// 刷新「已经加载过」的 HACD 列表（我的收藏 + 合约地址内的池）。
// 只在 S.hacdList / S.poolHacdList 非 null（用户点过加载、看过面板）时才重拉，
// 避免每次刷新资产都多打一轮 RPC；加载过一次之后就始终保持新鲜。
// silent=true 时抑制常规成功日志（失败仍走 logErr 报出）。
async function refreshHacdLists(silent) {
  const jobs = [];
  if (S.hacdList != null) jobs.push(loadHacdDetails(silent));
  if (S.poolHacdList != null) jobs.push(loadPoolHacd(silent));
  if (jobs.length) await Promise.all(jobs);
  // 正在看 HACD 面板则重绘：已加载的列表换成新数据，未加载的也同步「加载 (n)」计数
  if (S.tab === 'hacd') renderHacdPanel();
}

function renderAssets(d) {
  const host = $('#assetGrid');
  // 资产页未打开（容器不存在）时只缓存数据，不报错
  if (!host) return;
  const hac = hacToNum(d.hac);
  // 预期 hacds：与链上量纲保持一致 —— 1 分 = SCORE_SCALE(1e8) atoms。
  // 【#4000 decimal=0】atoms 就是「个数」，**不再 ÷1e8**。
  //   旧代码 `expectedAtoms / 1e8` 是 #2000(decimal=8) 时代的写法，
  //   在 decimal=0 下会让显示值虚低 1e8 倍（存 3.55 分的钻石实际铸 3.55 亿，
  //   却显示「3.55 个」）。Android 端（HomeScreen.kt）早已按原值显示，此处对齐。
  let expectedAtoms = null, expectedKnown = false;
  if (S.hacdList) {
    const scoreSum = S.hacdList.reduce(
      (s, x) => s + DiamondScore.analyse(x.name, x.number, x.visual_gene).score, 0);
    expectedAtoms = scoreSum * 1e8;          // atoms（与合约 total = sc * SCORE_SCALE 一致）
    expectedKnown = true;
  }
  // decimal=0：atoms 即个数。用 rawHacds（BigInt）避免 3.55 亿级大数走科学计数法。
  const expectedCount = expectedKnown ? rawHacds(expectedAtoms, false) : null;
  const cells = [
    { icon: 'hac', name: t('ov.hac'), val: fmt(hac, 4), sub: '' },
    { icon: 'hacd', name: t('ov.hacd'), val: String(d.diamondCount || 0),
      sub: t('ov.expect') + ' ' + (expectedKnown ? expectedCount : '…') },
    // 【展示口径 D44】链上 hacds 侧（实物 + due 配额）一律按 #2000 原始 amount 显示，
    // 与浏览器 / 交易所接口同口径；操作区仍走 ÷1e8。副标题注明 raw 以免误读。
    { icon: 'hacds', name: t('ov.due'), val: rawHacds(d.due, true), sub: t('ov.dueSub') },
    { icon: 'hacds', name: t('ov.onchain'), val: rawHacds(d.hacdsOnchain, true), sub: t('ov.onchainSub') },
    { icon: 'hac', name: t('ov.hacPoints'), val: hacOf(d.hacPoints), sub: t('ov.hacPointsSub') },
    { icon: 'sat', name: t('ov.sat'), val: String(d.satoshi || 0), sub: '' },
  ];
  // 其它链上资产：每个 serial 一张卡（空时也提示）
  const others = (d.otherAssets || []);
  const otherCells = others.map(a => ({
    icon: tokenIcon(a.ticket || a.name) || 'hac',
    name: '#' + a.serial + ' ' + (a.ticket || a.name || ''),
    val: String(a.amount), sub: (a.decimal != null ? 'decimal ' + a.decimal : ''),
  }));
  const all = cells.concat(otherCells);
  // ⚠ c.name / c.sub 含节点返回的资产名与 serial 文本，是外部数据，必须转义
  //   （2026-11-12 审计 C-H3：同文件其他位置都用了 esc()，这里是遗漏）。
  host.innerHTML = all.map(c =>
    '<div class="asset">' + assetIcon(c.icon) +
      '<div class="a-body">' +
        '<div class="a-name">' + esc(c.name) + '</div>' +
        '<div class="a-val">' + esc(c.val) + '</div>' +
        (c.sub ? '<div class="a-sub">' + esc(c.sub) + '</div>' : '') +
      '</div></div>').join('');
  // 备注行：其它资产计数 + 加载 HACD 详情按钮
  const btn = '<button class="ghost" id="btnLoadHacd">' + t('ov.loadHacd') + '</button>';
  const othersTxt = others.length
    ? t('ov.others') + ' ' + others.length + ' ' + t('ov.othersUnit')
    : t('ov.others') + '：' + t('ov.noOthers');
  $('#assetNote').innerHTML = t('ov.totalDiamonds', { n: d.diamondCount || 0 }) + '　' + othersTxt + '　' + btn;
  // 资产页里 assetNote 可能被重建：也更新 HACD 摘要
  if (S.tab === 'assets') renderHacdSummary();
  const b = $('#btnLoadHacd');
  if (b) b.onclick = () => { loadHacdDetails(); };
}

/**
 * 池价文本（HAC/hacds）。
 *
 * ⚠ 2026-11-20：不要用合约的 `pool_price()` 返回值。
 *   合约里是 `mul_div(pool_hac, 1, pool_ds)` —— **整数除法**，
 *   4,900 HAC / 1,960 亿 hacds = 2.5，但整数除法截断成 2，丢了 0.5。
 *   典型的池子会出现 4,900 / 196e9 这种比值远小于 1 的情况，
 *   截断后直接变成 0，界面显示 "0.000000"（用户实测反馈）。
 *
 *   改用两个储备自己算：price = (pool_hac / 1e8) / pool_ds，保留 8 位小数。
 *   小数位取 8 是因为 1 atom 的价格可能就是 1e-9 量级。
 */
function poolPriceText(p) {
  const ph = p && p.poolHac != null ? Number(p.poolHac) : null;   // zhu
  const pd = p && p.poolDs != null ? Number(p.poolDs) : null;     // atoms
  if (!ph || !pd || pd <= 0) return '—';
  const price = (ph / 1e8) / pd;                                   // HAC per hacds
  if (!isFinite(price) || price <= 0) return '—';
  // 小于 1e-6 时用科学计数法，否则 8 位小数
  if (price < 1e-6) return price.toExponential(4).replace('e', 'e') + ' HAC/hacds';
  return price.toFixed(8) + ' HAC/hacds';
}

function renderProtocol(p) {
  S.proto = p || null;   // 缓存给概览 KPI / 借贷页共用
  // 【展示口径 D44】hacds 侧（amm:ds / pendDs / treDs / loan:coll）显示 #2000 原始 amount。
  // #4000：奖励分配已改（AMM 费 LP80/金库20，赎回费 LP80/金库20，利息给 HAC 存款人）。
  //       不再展示"质押/持仓奖励"（rpu 通道仅用于借贷利息，且无独立展示意义）。
  // HAC 侧（zhu）与份额、价格、健康度不受影响。
  /* ⚠ 2026-12-10：hacds 流通三件套单独列在最前面。
   *
   * 用户要求把这三个量讲清楚，因为「池里有 2155 亿 hacds」容易让人误以为
   * 那就是全部流通量。实际情况：
   *
   *   hacdScoreTotal  = res:hacd_score（池内 HACD 总分数）
   *                     mint 100% 不打折（MINT_HAIRCUT_BPS=10000），
   *                     所以它同时就是「已存入 HACD 换出的 hacds 总量」。
   *                     赎回会减少这个分数 → 这个数天然已扣掉赎回的部分。
   *
   *   treDs           = 已回收销毁（手续费 20%，永久退出流通）
   *   ammDs + lprDs   = 在池子里 / 待发给 LP 的，不在用户手上
   *
   *   流通量 = 总量 − 池 − 待发LP − 已销毁
   *
   * 三个数用 BigInt 做减法，避免 Number 在大数上丢精度。 */
  const HB = (v) => { try { return BigInt(String(v == null ? 0 : v)); } catch (e) { return 0n; } };
  const totalDs  = HB(p.hacdScoreTotal);
  const burnedDs = HB(p.treDs);
  const poolDs   = HB(p.poolDs);
  const lpPendDs = HB(p.pendDs);
  const circDs   = totalDs - poolDs - lpPendDs - burnedDs;
  const fmtDsRaw = (b) => b < 0n ? '—' : b.toLocaleString('en-US');

  /* 2026-12-20 重排：协议页的指标从「细行」改成「卡片格」——
     标签在上、大号数值在下，单位略小；首组三个流通指标用 24px 主指标。
     数值字符串里末尾的 HAC / hacds 单位拆出来渲染成小号 .pc-u。 */
  const cell = (k, v, o) => {
    o = o || {};
    let num = String(v == null ? '—' : v), unit = '';
    const m = num.match(/^(.*?)\s+(HAC\/hacds|HAC|hacds)$/);
    if (m) { num = m[1]; unit = m[2]; }
    const cls = 'pc-v' + (o.cls ? ' ' + o.cls : '');
    return `<div class="proto-cell">
      <div class="pc-k">${esc(k)}</div>
      <div class="${cls}">${esc(num)}${unit ? ` <span class="pc-u">${esc(unit)}</span>` : ''}</div>
      ${o.sub ? `<div class="pc-sub">${esc(o.sub)}</div>` : ''}
    </div>`;
  };
  const mk = (arr) => arr.map(a => cell(a[0], a[1], a[2] || {})).join('');

  const circRow = [
    [t('p.circulatingDs'), fmtDsRaw(circDs) + ' hacds',
      { cls: 'hl-green', sub: t('p.circulatingDsNote') }],
    [t('p.mintedDs'), fmtDsRaw(totalDs) + ' hacds', {}],
    [t('p.burnedDs'), fmtDsRaw(burnedDs) + ' hacds', { cls: 'hl-burn' }],
  ].map(a => cell(a[0], a[1], a[2])).join('');

  /* 2026-12-17：协议卡升级为独立「协议」页，按 4 组分容器渲染。
     若当前不在协议页（容器不存在），仍缓存 S.proto（上面已存），不报错。 */
  const rowHtml = (k, v) =>
    `<div class="proto-row"><span class="k">${k}</span><span class="v">${v}</span></div>`;

  const gFlow = $('#pgFlow');
  const gAmm = $('#pgAmm');
  const gFee = $('#pgFee');
  const gLoan = $('#pgLoan');
  const mkRows = (arr) => arr.map(([k, v]) => rowHtml(k, v)).join('');
  if (!gFlow && !gAmm && !gFee && !gLoan) {
    // 旧容器（若存在）—— 保底兼容（沿用旧 .proto-row 细行样式）
    const old = $('#protoGrid');
    if (old) {
      old.innerHTML = mkRows([
        [t('p.circulatingDs'), fmtDsRaw(circDs) + ' hacds'],
        [t('p.mintedDs'), fmtDsRaw(totalDs) + ' hacds'],
        [t('p.burnedDs'), fmtDsRaw(burnedDs) + ' hacds'],
      ]) + mkRows([
        [t('p.poolHac'), hacOf(p.poolHac)], [t('p.poolDs'), rawHacds(p.poolDs, true)],
        [t('p.price'), poolPriceText(p)],
        [t('p.lpTotal'), share(p.lpTotal)], [t('p.myLp'), share(p.myLp)],
        [t('p.pendHac'), hacOf(p.pendHac)], [t('p.pendDs'), rawHacds(p.pendDs, true)],
        [t('p.treHac'), hacOf(p.treHac)],
        [t('p.reserveHac'), zhuToHacText(p.reserveHac)],
        [t('p.deficitHac'), zhuToHacText(p.deficitHac)],
        [t('p.debt'), hacOf(p.debt)], [t('p.coll'), rawHacds(p.coll, true)],
        [t('p.health'), p.health == null ? '—' : (p.health === 999 ? t('p.noLoan') : (Number(p.health) / 100).toFixed(2))],
      ]);
    }
    checkSocialFactor();
    return;
  }

  if (gFlow) {
    // circRow 已含 实际流通 / 已存入HACD兑换总量 / 已回收销毁 三行，不再重复追加
    gFlow.innerHTML = circRow;
  }
  if (gAmm) {
    gAmm.innerHTML = mk([
      [t('p.poolHac'), hacOf(p.poolHac)],
      [t('p.poolDs'), rawHacds(p.poolDs, true)],
      [t('p.price'), poolPriceText(p)],
      [t('p.lpTotal'), share(p.lpTotal)],
      [t('p.myLp'), share(p.myLp)],
      [t('p.pendHac'), hacOf(p.pendHac)],
      [t('p.pendDs'), rawHacds(p.pendDs, true)],
    ]);
  }
  if (gFee) {
    gFee.innerHTML = mk([
      [t('p.treHac'), hacOf(p.treHac)],
      [t('p.treDs'), rawHacds(p.treDs, true)],
      [t('p.reserveHac'), zhuToHacText(p.reserveHac)],
      [t('p.deficitHac'), zhuToHacText(p.deficitHac)],
    ]);
  }
  if (gLoan) {
    gLoan.innerHTML = mk([
      [t('p.debt'), hacOf(p.debt)],
      [t('p.coll'), rawHacds(p.coll, true)],
      [t('p.health'), p.health == null ? '—' : (p.health === 999 ? t('p.noLoan') : (Number(p.health) / 100).toFixed(2))],
    ]);
  }
  // 社会化因子：只在异常时提示（见 UI重组方案-实施记录 §7）
  checkSocialFactor();
}

/**
 * 社会化因子（hcut / lcut）异常提示。
 *
 * 平时两者都是 1e12（=100%），不显示任何东西。
 * 只有在协议产生过坏账、损失被分摊时才会下降 —— 那时必须告诉用户，
 * 否则用户看到「存了 1 HAC，bal:hac 只有 0.98」会以为合约算错。
 *
 * ⚠ 关键：这不影响新存入和提取的 HAC 数量。
 *   存入时 hac_to_nominal 除以 hcut，提取时 nominal_to_hac 又乘回去，
 *   所以实际价值不变，只是账面数字按比例缩小。
 *
 * 为什么不提示 hacd_coverage：它正常恒等于 100%（所有操作分子分母配对）。
 *   一旦偏离说明合约有重大漏洞、需要停用并重新部署，那时提示用户没有意义。
 */
async function checkSocialFactor() {
  // 2026-12-17：社会化因子提示挂到协议页的「流通与通缩」分组（原 #ovProto 已移除）
  const host = $('#pgFlow') || $('#ovProto');
  if (!host) return;
  const old = host.querySelector('.sf-warn');
  if (old) old.remove();
  if (!S.cfg.contract) return;

  const SCALE = 1e12;
  const call = fn => window.api.contractCall({
    node: S.cfg.node, contract: S.cfg.contract, fn, caller: S.addr || S.cfg.contract,
  });
  let hcut = null, lcut = null;
  try {
    const [r1, r2] = await Promise.all([call('hcut'), call('lcut')]);
    if (r1.ok) hcut = Number(r1.data.ret_val);
    if (r2.ok) lcut = Number(r2.data.ret_val);
  } catch (e) { return; }
  if (hcut == null && lcut == null) return;

  const hPct = hcut == null ? null : (hcut / SCALE * 100);
  const lPct = lcut == null ? null : (lcut / SCALE * 100);
  const bad = (hPct != null && hPct < 99.999) || (lPct != null && lPct < 99.999);
  if (!bad) return;   // 正常：不显示

  const div = document.createElement('div');
  div.className = 'dirbanner sf-warn';
  div.style.cssText = 'margin-top:10px;font-weight:400;line-height:1.7';
  div.innerHTML =
    `<b>${t('sf.title')}</b><br>` +
    t('sf.ratio', {
      h: hPct == null ? '—' : hPct.toFixed(2),
      l: lPct == null ? '—' : lPct.toFixed(2),
    }) + '<br>' +
    t('sf.why') + '<br>' +
    `<b>${t('sf.impact')}</b>`;
  const body = host.querySelector('.ov-body') || host;
  body.appendChild(div);
}

// 2026-11-18：防重入标志。
// renderPanels 与 renderHacdPanel 都可能触发自动加载，
// 没有这个标志会并发发出两轮同样的 RPC（节点 sandbox 并发上限只有 2）。
let _hacdLoading = false;

async function loadHacdDetails(silent) {
  if (_hacdLoading) return;
  _hacdLoading = true;
  try { return await _loadHacdDetailsInner(silent); }
  finally { _hacdLoading = false; }
}

async function _loadHacdDetailsInner(silent) {
  if (!S.overview || !S.overview.diamonds || !S.overview.diamonds.length) {
    // 刷新场景静默，避免没有 HACD 的地址每次刷新都刷警告
    if (!silent) log(t('r.noHacd'), 'warn');
    // 曾经加载过但现在已无 HACD（如全部赎回）→ 清成空列表，别留着上一次的陈旧卡片
    if (S.hacdList != null && S.overview) {
      S.hacdList = [];
      renderAssets(S.overview);
      if (S.tab === 'hacd') renderHacdPanel();
    }
    return;
  }
  if (!silent) log(t('r.loadingHacd',{n:S.overview.diamonds.length}));
  const r = await window.api.hacdDetails({ node: S.cfg.node, names: S.overview.diamonds });
  if (!r.ok) return logErr(t('r.hacdFail'), r);
  S.hacdList = r.list;
  if (!silent) log(t('r.hacdLoaded',{n:r.list.length}), 'ok');
  renderAssets(S.overview);
  // ⚠ 必须显式重绘 HACD 面板：renderAssets 只管首页资产卡，不碰 HACD 页。
  //   原来漏了这行，导致点「加载」后数据已到但界面空白，
  //   直到点「全选」（它会调 renderHacdPanel）才突然出现。
  if (S.tab === 'hacd') renderHacdPanel();
}


// 加载「合约池」中的 HACD（可赎回的钻石，与个人地址无关）
async function loadPoolHacd(silent) {
  readCfgFromUI();
  const b = await window.api.httpGet({ url: S.cfg.node.replace(/\/$/, '') + '/query/balance?address=' + S.cfg.contract + '&diamonds=true' });
  if (!b.ok) return logErr(t('r.hacdFail'), b);
  const item = (b.data.list || [])[0] || {};
  const names = (item.diamonds || '').match(/.{6}/g) || [];
  S.poolHacdCount = names.length;
  if (!names.length) {
    S.poolHacdList = [];
    if (!silent) log(t('hacd.poolEmpty'), 'warn');
    if (S.tab === 'hacd') renderHacdPanel();
    return;
  }
  const r = await window.api.hacdDetails({ node: S.cfg.node, names });
  if (!r.ok) return logErr(t('r.hacdFail'), r);
  S.poolHacdList = r.list;
  if (!silent) log(t('r.hacdLoaded', { n: r.list.length }), 'ok');
  // 同上：显式重绘，否则点「加载」后界面不更新
  if (S.tab === 'hacd') renderHacdPanel();
}

// ===================== 资产 serial =====================
// ⚠ 必须传**数字** serial，不能传 'hacds' 别名。
//   hacds_txbuild 内部的 `HACDS_SERIAL` 常量仍停在旧版 2000，
//   而 #4000 版合约的 `HACDS_SERIAL` 是 4000；传别名会被 txbuild 拼成
//   serial=2000 的动作，链上 PermitAsset 校验 `serial != 4000` 直接 return 1。
//   （2026-11-15 测试网实测复现，详见 测试报告-v2.md 附三）
const HACDS_SERIAL = '4000';

// ===================== 操作目录 =====================
const OPS = [
  { id:'redeem', tab:'hacd', kind:'redeem', titleKey:'op.redeem.t',
    descKey:'op.redeem.d',
    fields:[{name:'names',labelKey:'f.names',hintKey:'f.namesHint'}],
    redeemBuild:(v)=>({ names: v.names.split(/[\s,]+/).filter(Boolean).map(s=>s.toUpperCase()) }) },
  { id:'claim', tab:'fund', kind:'transfer', titleKey:'op.claim.t',
    descKey:'op.claim.d',
    fields:[{name:'atoms',labelKey:'f.atoms',type:'u128',default:'100000000'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','asset-from-to',S.cfg.contract,main,HACDS_SERIAL,v.atoms]}) },
  { id:'hacIn', tab:'fund', kind:'transfer', titleKey:'op.hacIn.t',
    descKey:'op.hacIn.d',
    fields:[{name:'hac',labelKey:'f.hacAmt',type:'text',default:'1:248'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','hac-to',S.cfg.contract,v.hac]}) },
  { id:'hacOut', tab:'fund', kind:'transfer', titleKey:'op.hacOut.t',
    descKey:'op.hacOut.d',
    fields:[{name:'hac',labelKey:'f.hacAmt2',type:'text',default:'0.5'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','hac-from-to',S.cfg.contract,main,v.hac]}) },
  { id:'redeemHacd', tab:'hacd', kind:'redeemHacd', titleKey:'op.redeemHacd.t',
    descKey:'op.redeemHacd.d',
    fields:[{name:'names',labelKey:'f.names'},{name:'to',labelKey:'f.toAddrDef',type:'address'}],
    redeemBuild:(v)=>({ names: v.names.split(/[\s,]+/).filter(Boolean).map(s=>s.toUpperCase()), to: v.to }) },

  // 【单位 D55】hacFields 列出「以 HAC 计价」的输入字段（用户填 HAC，上链前 ×1e8 转 zhu）；
  //   未列出的字段保持原量纲（hacds 侧 = atoms；share 无定标）。
  //   注意 swap_ds_to_hac 的输出腿是 HAC，故其滑点保护 min_out 也以 HAC 计。
  // ⚠ #4000 合约签名已加滑点/deadline 保护（防 front-run 与延迟执行）：
  //   swap_*          (x, min_out, deadline)
  //   add_liquidity   (hac, ds, min_share, deadline)
  //   remove_liquidity(share, min_hac_out, min_ds_out, deadline)
  //   deadline 传 0 = 不检查（兼容/离线构建）；日常操作建议由钱包自动填「当前块高 + 窗口」。
  //   注：deadline 的单位是**块高**，不是时间戳（合约里比的是 block_height）。
  { id:'swapH2D', tab:'swap', kind:'call', ammV3000:true, fn:'swap_hac_to_ds', titleKey:'op.swapH2D.t',
    descKey:'op.swapH2D.d',
    quote:'swap_hac_to_ds',
    hacFields:['hac_in'],
    fields:[{name:'hac_in',labelKey:'f.hacInUnit',type:'u128',default:'1'},
            {name:'min_out',labelKey:'f.minOutAtoms',type:'u128',default:'0'},
            {name:'deadline',labelKey:'f.deadline',type:'u128',default:'0',autoDeadline:true}] },
  { id:'swapD2H', tab:'swap', kind:'call', ammV3000:true, fn:'swap_ds_to_hac', titleKey:'op.swapD2H.t',
    descKey:'op.swapD2H.d',
    quote:'swap_ds_to_hac',
    hacFields:['min_out'],
    fields:[{name:'ds_in',labelKey:'f.dsInAtoms',type:'u128',default:'100000000'},
            {name:'min_out',labelKey:'f.minOutHac',type:'u128',default:'0'},
            {name:'deadline',labelKey:'f.deadline',type:'u128',default:'0',autoDeadline:true}] },
  { id:'addLiq', tab:'lp', kind:'call', ammV3000:true, fn:'add_liquidity', titleKey:'op.addLiq.t',
    descKey:'op.addLiq.d',
    hacFields:['hac_amt'],
    liquidityHint:true,
    fields:[{name:'hac_amt',labelKey:'f.hacSideUnit',type:'u128',default:'1'},
            {name:'ds_amt',labelKey:'f.dsSideAtoms',type:'u128',default:'0'},
            {name:'min_share',labelKey:'f.minShare',type:'u128',default:'0'},
            {name:'deadline',labelKey:'f.deadline',type:'u128',default:'0',autoDeadline:true}] },
  { id:'rmLiq', tab:'lp', kind:'call', ammV3000:true, fn:'remove_liquidity', titleKey:'op.rmLiq.t',
    descKey:'op.rmLiq.d',
    fields:[{name:'share',labelKey:'f.share',type:'u128',default:'1000000'},
            {name:'min_hac_out',labelKey:'f.minHacOut',type:'u128',default:'0'},
            {name:'min_ds_out',labelKey:'f.minDsOut',type:'u128',default:'0'},
            {name:'deadline',labelKey:'f.deadline',type:'u128',default:'0',autoDeadline:true}] },
  { id:'harvest', tab:'lp', kind:'call', fn:'lp_harvest', titleKey:'op.harvest.t',
    descKey:'op.harvest.d', fields:[] },

  { id:'coll', tab:'loan', kind:'call', fn:'loan_add_collateral', titleKey:'op.coll.t',
    descKey:'op.coll.d',
    loanHint:true,
    fields:[{name:'ds_amt',labelKey:'f.dsCollAtoms',type:'u128',default:'100000000'}] },
  { id:'borrow', tab:'loan', kind:'call', fn:'loan_borrow', titleKey:'op.borrow.t',
    descKey:'op.borrow.d',
    loanHint:true,
    hacFields:['hac'],
    fields:[{name:'hac',labelKey:'f.borrowUnit',type:'u128',default:'0.5'}] },
  { id:'repay', tab:'loan', kind:'call', fn:'loan_repay', titleKey:'op.repay.t',
    descKey:'op.repay.d',
    hacFields:['hac'],
    fields:[{name:'hac',labelKey:'f.repayUnit',type:'u128',default:'0.5'}] },
  { id:'liq', tab:'loan', kind:'call', fn:'loan_liquidate', titleKey:'op.liq.t',
    descKey:'op.liq.d',
    fields:[{name:'who',labelKey:'f.borrower',type:'address'}] },

  { id:'trH2A', tab:'xfer', kind:'transfer', titleKey:'op.trH2A.t',
    descKey:'op.trH2A.d',
    fields:[{name:'to',labelKey:'f.toAddr',type:'address'},{name:'hac',labelKey:'f.hacAmt',type:'text',default:'1:248'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','hac-to',v.to,v.hac]}) },
  /* 【金库清扫】合约 → 金库（触发合约 PermitHAC，扣 tre:hac:）
   * ⚠ 必用 from-to 形态（from=合约）；写成 hac-to 是"用户转"，不会清扫。
   *
   * ⚠⚠ 2026-12-10：**hacds 侧的清扫（sweepDs）已删除，不要再加回来。**
   *   原因：合约 A 的 PermitAsset 在 cp==TREASURY 时扣 tre:ds 放行，
   *   但 TREASURY 指向的是金库分红合约 B，而 B 的 PayableAsset
   *   只接受 serial 4001（它自己的股权），对 hacds(4000) 直接 return 1。
   *   两边一个放一个拒 → 交易必然回滚，这个按钮**永远不可能成功**。
   *
   *   更根本的是：tre:ds 不是待分红资金，是合约 A 的坏账缓冲
   *   （源码注释：「20% 进金库 tre:ds（缓冲 A-3 坏账）」），
   *   并且是 coverage_ds() 覆盖率分子的组成部分，本就该留在 A 里。
   *
   *   HAC 侧则是对得上的：A 的 PermitHAC 扣 tre:hac: → B 的 PayableHAC
   *   接住并更新股东分红 rpu，这条路是真能分给股东的。 */
  { id:'sweepHac', tab:'tools', kind:'transfer', titleKey:'op.sweepHac.t',
    descKey:'op.sweepHac.d',
    fields:[{name:'amount',labelKey:'f.hacAmt',type:'text',default:'1:248'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','hac-from-to',S.cfg.contract,'1FbwjELGMmaomNQq3ZZ6hdgQ17GRGwzAzK',v.amount]}) },
  { id:'trA2C', tab:'fund', kind:'transfer', titleKey:'op.trA2C.t',
    descKey:'op.trA2C.d',
    fields:[{name:'atoms',labelKey:'f.atomsNum',type:'u128',default:'100000000'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','asset-to',S.cfg.contract,HACDS_SERIAL,v.atoms]}) },
  { id:'trA2A', tab:'xfer', kind:'transfer', titleKey:'op.trA2A.t',
    descKey:'op.trA2A.d',
    fields:[{name:'to',labelKey:'f.toAddr',type:'address'},{name:'atoms',labelKey:'f.atomsNum',type:'u128',default:'100000000'}],
    build:(v,[main])=>({mode:'transfer', args:[main,'0','asset-from-to',main,v.to,HACDS_SERIAL,v.atoms]}) },

  // HACD 点对点转账（D63）——链上一级转账，不碰合约、无需证书；由官方 hacash_sdk.wasm 本地签名
  { id:'trHacd', tab:'xfer', kind:'hacdTransfer', titleKey:'op.trHacd.t',
    descKey:'op.trHacd.d',
    fields:[{name:'names',labelKey:'f.hacdNames'},{name:'to',labelKey:'f.toAddr',type:'address'}] },

  // 其它资产（排除 hacds / 股权本身）
  { id:'trOther', tab:'xfer', kind:'transferOther', titleKey:'op.trOther.t',
    descKey:'op.trOther.d',
    fields:[{name:'serial',labelKey:'f.serialNum',type:'u128'},{name:'to',labelKey:'f.toAddr',type:'address'},{name:'atoms',labelKey:'f.atomsNum2',type:'u128'}],
    // serial 是纯数字（不带 #）；UI 别处显示为 #2000，故这里容错剥离前导 '#'。
    build:(v,[main])=>({mode:'transfer', args:[main,'0','asset-from-to',main,v.to,
        String(v.serial).trim().replace(/^#/, ''), v.atoms]}) },
];

// ⚠ #4000 无管理员：原 ADMIN_OPS 的 6 个函数（set_fee / set_loan_rate /
//   set_liquidate_bonus / set_paused / set_oracle / rent_batch）在
//   HacdsDeFi3000.fitsh 里全部不存在，整个管理员页签已删除。
//   续租改由链下 keeper 调用 rent_keys / topup_keys 完成，不走钱包 UI。

// btnKey = 整句按钮文案（比「查询 + 标签」拼接更自然，尤其中/土语）
const QUERIES = [
  { labelKey:'q.hac',     btnKey:'qb.hac',     fn:'balance_hac', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'q.due',     btnKey:'qb.due',     fn:'balance_ds', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'p.price',   btnKey:'qb.price',   fn:'pool_price', params:[] },
  { labelKey:'p.poolHac', btnKey:'qb.poolHac', fn:'amm_reserves', params:[] },
  { labelKey:'p.poolDs',  btnKey:'qb.poolDs',  fn:'amm_reserve_ds', params:[] },
  { labelKey:'p.health',  btnKey:'qb.health',  fn:'loan_status', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'p.debt',    btnKey:'qb.debt',    fn:'loan_debt_of', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'p.coll',    btnKey:'qb.coll',    fn:'loan_coll_of', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'q.lpShare', btnKey:'qb.lpShare', fn:'lp_share_of', params:[{name:'who',type:'address',labelKey:'q.fieldWho'}] },
  { labelKey:'p.lpTotal', btnKey:'qb.lpTotal', fn:'lp_total', params:[] },
  // #4000：AMM 费/赎回费给 LP，利息给 HAC 存款人 → total_staked 改名"总持仓（含 HAC 存款）"
  { labelKey:'q.stake',   btnKey:'qb.stake',   fn:'total_staked', params:[{name:'kind',type:'u128',labelKey:'q.fieldKind'}] },
];

// ===================== 界面构建 =====================
//
// 页签按「**对手方是谁**」划分（2026-11-11 重组）：
//   · 转账 xfer —— 链上地址 ↔ 链上地址，**不碰合约**
//   · 资金 fund —— 我的地址 ↔ **合约地址**，只做充提
//   · 兑换/流动性/借贷/HACD —— 与合约的具体业务交互
//   · 工具 tools —— 查询、运维、高级，收拢低频功能
//
// 原 9+1 个页签（含 1 个在 #4000 下完全无效的管理员页）收敛为 7 个，
// 且每个功能**只保留一个入口**。
// ============================================================================
// 金库分红合约 B 常量（2026-11-18）
//
// VAULT_ADDR：金库分红合约地址。由「部署者 15fv6cNE… + nonce 3」推导。
//             一旦主网实际部署地址与此不符，只需改这一处。
// SHARE_SERIAL：股权资产 serial，与合约 B 的 SHARE_SERIAL 常量必须一致。
// ============================================================================
const VAULT_ADDR   = 'duEkx1E3owCP2VhTq6LzvLUGeMJpjZXm4';
const SHARE_SERIAL = 4001;

/* 页签结构（2026-12-10 重组）
 *
 * 从 8 个收敛到 7 个，核心变化：
 *   · 新增「首页」—— 资产总览/协议状态/借贷状态只在首页显示，
 *     其它页面不再被这三张卡挤占（用户反馈：做兑换时上面还挂着借贷状态）
 *   · 「兑换」和「流动性」合并进「交易」，用分段控件切换 ——
 *     它们本来就是同一件事的两面
 *   · 「金库分红」并入「资金」
 *   · 「工具」改名「更多」，转账保持独立（高频操作，用户要求保留）
 */
/* 左侧栏导航（2026-12-17 UI 优化：横排页签 → 左侧栏 + 分组）
 *
 * 分组：
 *   钱包（个人资产的读写） 概览 / 资产 / 转账 / 交易记录
 *   DeFi（与合约的业务）   交易 / HACD / 借贷 / 资金
 *   系统（低频与配置）     更多 / 设置
 *
 * 说明：
 *   · 「协议」页（id:'proto'）未放进侧栏一级？—— 放进钱包组末尾，公开可看，
 *     未解锁也能看协议状态。放 wallet 组更贴近「查看」语义，且不新增分组。
 *   · vault（金库分红）仍为 fund 内的子视图（hidden），不占侧栏。
 *   · settings 是主区外的独立 section（#settingsPage），不占 #panels。
 */
const TABS = [
  // 钱包
  { id:'home',    group:'wallet', labelKey:'tab.home',    ico:'◈' },
  { id:'assets',  group:'wallet', labelKey:'tab.assets',  ico:'▤' },
  { id:'proto',   group:'wallet', labelKey:'tab.proto',   ico:'◉' },
  { id:'xfer',    group:'wallet', labelKey:'tab.xfer',    ico:'→' },
  { id:'history', group:'wallet', labelKey:'tab.history', ico:'☰' },
  // DeFi
  { id:'trade',   group:'defi',   labelKey:'tab.trade',   ico:'⇄' },
  { id:'hacd',    group:'defi',   labelKey:'tab.hacd',    ico:'◆' },
  { id:'loan',    group:'defi',   labelKey:'tab.loan',    ico:'¥' },
  { id:'fund',    group:'defi',   labelKey:'tab.fund',    ico:'▧' },
  // 金库分红：fund 内的子视图（保留旧 id 兼容直接跳转），不占侧栏
  { id:'vault',   group:'defi',   labelKey:'tab.vault',   cls:'vault', hidden:true },
  // 系统
  { id:'rank',     group:'system', labelKey:'tab.rank',    ico:'🏆' },
  { id:'tools',    group:'system', labelKey:'tab.tools',   ico:'⋯' },
  { id:'settings', group:'system', labelKey:'tab.settings', ico:'⚙' },
];
const NAV_GROUPS = [
  { id:'wallet', labelKey:'nav.wallet' },
  { id:'defi',   labelKey:'nav.defi' },
  { id:'system', labelKey:'nav.system' },
];

/** 旧三卡已拆分：概览/协议/资产为独立页面。保留这些 helper 供旧调用点安全返回。 */
function overviewVisible() { return S.tab === 'home'; }
function protoCardVisible() { return S.tab === 'proto'; }
function personalCardsVisible() { return S.tab === 'assets' && !!S.unlocked; }
function applyOverviewCards() { /* no-op：旧 #ovAssets/#ovProto/#ovLoan 已移除 */ }

/**
 * 页签是否对当前账户可见。
 *
 * ⚠ 判定条件必须是「钱包持有 3001 **或** 已质押 > 0」。
 *   只看钱包余额的话，用户把份额全部质押后会看不到页签 ——
 *   那笔钱就"凭空消失"了。
 */
function vaultVisible() {
  if (!S.addr) return false;
  return S.vaultHold > 0 || S.vaultStaked > 0;
}

/** 侧栏导航 + 顶栏标题刷新。 */
function renderTabs() {
  const nav = $('#sidenav');
  if (!nav) return;
  nav.innerHTML = '';
  NAV_GROUPS.forEach(g => {
    const items = TABS.filter(t => t.group === g.id && !t.hidden);
    if (!items.length) return;
    const h = document.createElement('div');
    h.className = 'side-group';
    h.textContent = t(g.labelKey);
    nav.appendChild(h);
    items.forEach(tab => {
      const b = document.createElement('button');
      const cls = [];
      if (S.tab === tab.id) cls.push('on');
      if (tab.cls) cls.push(tab.cls);
      // 有未领取分红时，「资金」项加金色小圆点（金库已并入资金页）
      if (tab.id === 'fund' && S.vaultDue > 0) cls.push('has-reward');
      b.className = cls.join(' ');
      b.dataset.nav = tab.id;
      b.title = t(tab.labelKey);
      const ico = document.createElement('span');
      ico.className = 'nav-ico'; ico.textContent = tab.ico || '·';
      const txt = document.createElement('span');
      txt.textContent = t(tab.labelKey);   // 注意：循环变量不能叫 t，会遮蔽取词函数
      b.appendChild(ico); b.appendChild(txt);
      b.onclick = () => selectTab(tab.id);
      nav.appendChild(b);
    });
  });
  updatePageHeader();
  // 顶部账户区显隐（解锁与否）
  const lv = $('#lockedView'), uv = $('#unlockedView');
  if (lv) lv.hidden = !!S.unlocked;
  if (uv) uv.hidden = !S.unlocked;
  renderNodeBadge();
}

/** 顶栏标题 + 副标题。 */
function updatePageHeader() {
  const cur = TABS.find(x => x.id === S.tab) || TABS[0];
  const el = $('#pageTitle');
  if (el) el.textContent = t(cur.labelKey);
  const sub = $('#pageSub');
  if (sub) sub.textContent = (S.tab === 'home') ? t('app.slogan') : '';
}

/** 切页统一入口（侧栏项、页面内跳转、旧 goTab 都走这里）。 */
function selectTab(id) {
  const tab = TABS.find(x => x.id === id);
  if (!tab) return;
  const prev = S.tab;
  S.tab = id;
  renderTabs();
  renderPanels();
  // 切回 HACD 页签时，若之前加载过列表就静默重拉一次，
  // 避免"离开后再回来看到的还是旧数据"（合约池可能已被他人变动）。
  if (id === 'hacd' && prev !== 'hacd' && S.addr) refreshHacdLists(true);
  /* 金库已并入「资金」页（2026-12-10）。
     vaultVisible() 依赖 S.vaultHold/S.vaultStaked，这两个值要 refreshVault
     填过才知道；首次进页面时它们是 0，金库块会不渲染。
     所以先刷新、再按新数据重渲染一次。 */
  if (id === 'fund' && S.addr) {
    refreshVault(true).then(() => {
      if (S.tab === 'fund') renderPanels();
    }).catch(() => {});
  }
}

/** 跳到指定页签（供页面内的「去资金页」「去 HACD 页」等链接使用） */
// ============================================================================
// 金库分红：数据刷新（2026-11-18）
//
// 数据来源：合约 B 的只读视图 + 节点余额查询。
// 并发约束：节点对 sandboxcall 有**每 IP 并发上限（2）**，所以这里**串行**调用。
// 缓存：30 秒。写操作后强制刷新（force=true）。
// ============================================================================

/** 串行查询合约视图，返回 ret_val（失败返回 null）。 */
async function vaultView(fn, params) {
  const r = await window.api.contractCall({
    node: S.cfg.node,
    contract: VAULT_ADDR,
    fn,
    caller: S.addr || VAULT_ADDR,
    params,
  });
  return (r && r.ok) ? (r.data && r.data.ret_val) : null;
}

/**
 * 读钱包里持有的 3001 份数。
 *
 * 用 assetOverview —— 它已经把 HAC / HACD / hacds(#2000) 之外的资产
 * 都归到 otherAssets 里，3001 就在其中。
 */
async function vaultHoldings() {
  try {
    const r = await window.api.assetOverview({
      node: S.cfg.node, contract: S.cfg.contract, address: S.addr,
    });
    if (!r || !r.ok) return 0;
    for (const a of (r.data && r.data.otherAssets) || []) {
      if (Number(a.serial) === SHARE_SERIAL) return Number(a.amount) || 0;
    }
  } catch (e) { /* 查询失败按 0 处理 */ }
  return 0;
}

/**
 * 刷新金库数据。
 * @param {boolean} force 忽略 30 秒缓存
 */
async function refreshVault(force) {
  if (!S.addr) { S.vaultHold = S.vaultStaked = S.vaultDue = 0; return; }
  const now = Date.now();
  if (!force && S.vaultData && now - S.vaultAt < 30000) return;

  const who = S.addr + ':address';
  // ⚠ 串行：节点 sandboxcall 并发上限 2，并发发会随机失败
  //
  // ① 先校验合约身份（设计文档 §9）：
  //    VAULT_ADDR 一旦配错（比如指到主协议 A），get_shares 之类的函数
  //    很可能不存在或语义完全不同。用 share_serial() 做身份校验 ——
  //    合约 B 必然返回 3001，别的合约不会。
  const serial = await vaultView('share_serial');
  if (serial === null || Number(serial) !== SHARE_SERIAL) {
    // 合约 B 未部署 / 地址不符 → 隐藏页签，不打扰用户
    console.warn('[vault] 金库合约校验失败：share_serial =', serial,
                 '（期望', SHARE_SERIAL, '，地址', VAULT_ADDR, '）');
    S.vaultData = null; S.vaultHold = 0; S.vaultStaked = 0; S.vaultDue = 0;
    renderTabs();
    return;
  }

  // 上一次成功的数据（网络失败时兜底用）
  const prevData = S.vaultData;

  const shares = await vaultView('get_shares', who);
  const due    = await vaultView('get_due', who);
  const claim  = await vaultView('get_claimable', who);
  const rpu    = await vaultView('get_current_rpu');
  const totdiv = await vaultView('get_total_dividend');
  const reserv = await vaultView('get_reserve');
  const hold   = await vaultHoldings();

  // 合约 B 不可用（未部署 / 地址不符）→ 整体隐藏
  if (shares === null) {
    // ⚠ 设计文档 §9「网络失败」：若之前成功过，**保留上次数据**并标记过期，
    //   而不是清空 —— 用户至少还能看到最近一次的状态。
    if (prevData) {
      S.vaultData = { ...prevData, stale: true };
      S.vaultAt = now;          // 避免每次渲染都重试
    } else {
      S.vaultData = null; S.vaultHold = 0; S.vaultStaked = 0;
    }
    renderTabs();
    return;
  }

  S.vaultHold   = hold;
  S.vaultStaked = Number(shares) || 0;
  S.vaultDue    = Number(due) || 0;
  S.vaultData = {
    hold:  S.vaultHold,
    staked: S.vaultStaked,
    due:   Number(due) || 0,
    claimable: Number(claim) || 0,
    // 未结算增量 = 总额 − 已结算
    pending: Math.max(0, (Number(claim) || 0) - (Number(due) || 0)),
    rpu:   Number(rpu) || 0,
    totdiv: Number(totdiv) || 0,
    reserve: Number(reserv) || 0,
    stale: false,
  };
  S.vaultAt = now;
  renderTabs();   // 份额变化会影响页签显隐与金色圆点
}

function goTab(id) {
  if (!TABS.some(x => x.id === id)) return;
  selectTab(id);
}
// 页签守卫：当前页签若不在 TABS 里（如旧配置残留 admin/trade），退回首页
function guardTab() { if (!TABS.some(x => x.id === S.tab)) S.tab = 'home'; }

function fieldEl(f, val) {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const lab = document.createElement('label');
  lab.textContent = f.labelKey ? t(f.labelKey) : (f.label || '');
  const inp = document.createElement('input');
  inp.dataset.fname = f.name;
  inp.value = val != null ? val : (f.default || '');
  inp.placeholder = f.hintKey ? t(f.hintKey) : (f.hint || '');
  wrap.appendChild(lab); wrap.appendChild(inp);
  return wrap;
}
function collectFields(card) {
  const v = {};
  card.querySelectorAll('input[data-fname]').forEach(i => { v[i.dataset.fname] = i.value.trim(); });
  return v;
}

function renderPanels() {
  guardTab();
  // settings 是主区外的独立 section（#settingsPage），不渲染进 #panels
  const isSettings = (S.tab === 'settings');
  const host = $('#panels');
  const setPage = $('#settingsPage');
  if (setPage) setPage.hidden = !isSettings;
  host.hidden = isSettings || (S.tab === 'hacd');
  host.innerHTML = '';
  // 2026-11-18：把当前页签写到 body，供 CSS 切换布局模式。
  //   只有 HACD 页需要"外层不滚动、内层滚动"（钻石多时要能下滑选取），
  //   其它页仍是普通的整页滚动。见 style.css 的 body[data-tab="hacd"] 规则。
  document.body.dataset.tab = S.tab;
  $('#hacdPanel').hidden = (S.tab !== 'hacd');
  updatePageHeader();

  if (isSettings) return;   // 设置页是静态 HTML（index.html），不重绘
  if (S.tab === 'home') { renderHomePage(host); return; }
  if (S.tab === 'trade') { renderTradePage(host); return; }
  if (S.tab === 'assets') { renderAssetsPage(host); return; }
  if (S.tab === 'proto')  { renderProtoPage(host); return; }
  if (S.tab === 'history') { renderHistoryPage(host); return; }

  if (S.tab === 'hacd')  {
    renderHacdPanel();
    // ⚠ 2026-11-18：进页面自动加载，否则整个面板只有两行"未加载"提示。
    //   原来的设计是"点『加载』才拉详情"，理由是省 RPC；但实际效果是
    //   用户进入 HACD 页看到的是一片空白，根本不知道该点什么。
    //   现在改成：进页面就拉（有钻石才拉，没钻石不会发请求）。
    if (S.hacdList == null && S.overview && (S.overview.diamonds || []).length) {
      loadHacdDetails(true).then(() => { if (S.tab === 'hacd') renderHacdPanel(); });
    }
    if (S.poolHacdList == null && S.poolHacdCount > 0) {
      loadPoolHacd().then(() => { if (S.tab === 'hacd') renderHacdPanel(); });
    }
    return;
  }
  if (S.tab === 'rank')  return renderRankPage(host);
  if (S.tab === 'tools') return renderToolsPanel(host);
  if (S.tab === 'fund')  return renderFundPanel(host);
  // vault 已并入 fund（2026-12-10），但保留该分支以兼容旧链接直接跳转
  if (S.tab === 'vault') return renderFundPanel(host);

  // 借贷 / 转账用网页端的左右分栏布局
  // （兑换/流动性已合入 trade 页，见 renderTradePage）
  if (S.tab === 'loan') { renderLoanPage(host); return; }
  if (S.tab === 'xfer') { renderXferPage(host); return; }

  const ops = OPS.filter(o => o.tab === S.tab);
  ops.forEach(op => host.appendChild(opCard(op)));
  applyOpPrefill();
}

/* ============================================================================
   首页 · 概览（2026-12-17 UI 优化）
   ----------------------------------------------------------------------------
   原三张重卡已拆走（协议 → 协议页 / 资产 → 资产页 / 借贷 → 借贷页）。
   首页只保留：关键指标 KPI + 快捷入口 + 最近活动，一屏看清。
   ============================================================================ */
function renderHomePage(host) {
  // ① 关键指标（未解锁时展示公开项；解锁后叠加个人资产）
  const kpi = document.createElement('div');
  kpi.className = 'kpi-grid';
  host.appendChild(kpi);
  renderHomeKpis(kpi);

  // ①.5 未解锁：首屏给「创建 / 导入 / 打开钱包」入口（不再必须先点进设置）
  if (!S.unlocked) {
    const box = document.createElement('div');
    box.className = 'ov-locked-note';
    box.innerHTML = `<span>${esc(t('home.needUnlock'))}</span>
      <span class="flex gap-2">
        <button class="primary" data-lock="create">${esc(t('acct.create'))}</button>
        <button class="ghost" data-lock="import">${esc(t('acct.import'))}</button>
        <button class="ghost" data-lock="open">${esc(t('acct.open'))}</button>
      </span>`;
    box.querySelectorAll('[data-lock]').forEach(b => {
      b.onclick = () => {
        const id = { create: 'btnCreate', import: 'btnImport', open: 'btnOpen' }[b.dataset.lock];
        const src = id && document.querySelector('#' + id);
        if (src) src.click();
      };
    });
    host.appendChild(box);
  }

  // ② 快捷入口
  const quick = document.createElement('div');
  quick.className = 'home-quick';
  const acts = [
    { key: 'home.qSwap',    tab: 'trade', icon: '⇄' },
    { key: 'home.qRedeem',  tab: 'hacd',  icon: '◆' },
    { key: 'home.qTransfer',tab: 'xfer',  icon: '→' },
    { key: 'home.qLoan',    tab: 'loan',  icon: '¥' },
  ];
  quick.innerHTML = acts.map(a =>
    `<button class="home-q" data-go="${a.tab}">
       <span class="home-q-icon">${a.icon}</span>
       <span>${t(a.key)}</span>
     </button>`).join('');
  quick.querySelectorAll('[data-go]').forEach(b => {
    b.onclick = () => selectTab(b.dataset.go);
  });
  host.appendChild(quick);

  // ③ 最近活动
  const act = document.createElement('div');
  act.className = 'card home-activity';
  act.innerHTML = `<div class="card-hd">${t('home.recent')}</div>
                   <div id="homeRecent" class="tx-list"><div class="muted">${t('home.recentEmpty')}</div></div>`;
  host.appendChild(act);
  // 首页只看自己的交易
  renderTxList(act.querySelector('#homeRecent'), { limit: 200, scope: 'all', data: 'mine', pageKey: 'home' });
}

/** 首页 KPI 卡（数据来自 S.overview / S.proto，不额外打 RPC）。 */
function renderHomeKpis(host) {
  if (!host) return;
  const d = S.overview;
  const p = S.proto;
  const items = [];
  if (S.unlocked && d) {
    items.push({ cls: 'kpi-blue', name: t('ov.hac'), val: fmt(hacToNum(d.hac), 4),
      sub: t('ov.hacd') + ' ' + String(d.diamondCount || 0) });
    items.push({ cls: 'kpi-gold', name: t('ov.due'),
      val: rawHacds(d.due, false), sub: t('ov.dueSub') });
    items.push({ cls: 'kpi-green', name: t('ov.onchain'),
      val: rawHacds(d.hacdsOnchain, false), sub: t('ov.onchainSub') });
    items.push({ name: t('ov.hacPoints'), val: hacOf(d.hacPoints), sub: t('ov.hacPointsSub') });
  } else {
    // 未解锁：展示公开协议指标
    const price = p ? poolPriceText(p) : '—';
    items.push({ cls: 'kpi-blue', name: t('p.price'), val: price, sub: t('home.kpiPublic') });
    items.push({ cls: 'kpi-green', name: t('p.circulatingDs'),
      val: (p ? bigSub(p.hacdScoreTotal, p.poolDs, p.pendDs, p.treDs) : '—'), sub: 'hacds' });
    if (p) {
      items.push({ name: t('p.poolHac'), val: hacOf(p.poolHac), sub: t('p.poolDs') + ' ' + rawHacds(p.poolDs, false) });
      items.push({ name: t('p.lpTotal'), val: share(p.lpTotal), sub: '' });
    }
  }
  host.innerHTML = items.map(x =>
    `<div class="kpi ${x.cls || ''}">
       <div class="k-name">${esc(x.name)}</div>
       <div class="k-val">${esc(String(x.val))}</div>
       ${x.sub ? `<div class="k-sub">${esc(x.sub)}</div>` : ''}
     </div>`).join('');
}

/** 计算流通 hacds = 总量 − 池 − 待发LP − 销毁（BigInt 防精度丢失）。 */
function bigSub(total, pool, pend, burned) {
  try {
    const HB = (v) => BigInt(String(v == null ? 0 : v));
    const r = HB(total) - HB(pool) - HB(pend) - HB(burned);
    return r < 0n ? '—' : r.toLocaleString('en-US');
  } catch (e) { return '—'; }
}

/* ============================================================================
   资产页（2026-12-17 UI 优化）
   ----------------------------------------------------------------------------
   原首页「资产总览」卡升级为独立页：
   ① 我的资产卡（复用 renderAssets 的全量口径）
   ② 我的地址（keystore 列表 + 按需刷新余额，串行查询，避免打爆 RPC）
   ③ HACD 摘要（数量 + 去 HACD 页）
   ============================================================================ */
function renderAssetsPage(host) {
  // ① 我的资产
  const assetCard = document.createElement('div');
  assetCard.className = 'card';
  assetCard.style.maxWidth = 'none';
  assetCard.innerHTML = `<div class="card-hd">${t('ov.assets')}</div>
    <div class="asset-grid" id="assetGrid">${S.unlocked ? '' : `<div class="muted">${t('home.needUnlock')}</div>`}</div>
    <div class="ov-note" id="assetNote"></div>`;
  host.appendChild(assetCard);

  // ② 我的地址
  const addrCard = document.createElement('div');
  addrCard.className = 'card addr-card';
  addrCard.innerHTML = `<div class="card-hd">${t('assets.addrs')}</div>
    <div class="addr-tools">
      <span class="muted">${t('assets.addrsNote')}</span>
      <span class="grow"></span>
      <button id="addrRefresh" class="ghost">${t('assets.refreshBal')}</button>
    </div>
    <div id="addrTableHost" class="muted">${t('ov.loading')}</div>`;
  host.appendChild(addrCard);
  addrCard.querySelector('#addrRefresh').onclick = () => loadAddrTable(true);
  loadAddrTable(false);

  // ③ HACD 摘要
  const hacdCard = document.createElement('div');
  hacdCard.className = 'card';
  hacdCard.innerHTML = `<div class="card-hd">${t('tab.hacd')}</div>
    <div class="proto-grid" id="hacdSummary"></div>`;
  host.appendChild(hacdCard);
  renderHacdSummary();

  // 如果已解锁且已有数据则立即重绘资产卡；未解锁显示提示
  if (S.unlocked && S.overview) renderAssets(S.overview);
}

/** HACD 摘要：我的钻石数 / 预期 hacds / 跳转 HACD 页。 */
function renderHacdSummary() {
  const host = $('#hacdSummary');
  if (!host) return;
  const d = S.overview;
  let expected = '…';
  if (S.hacdList) {
    const s = S.hacdList.reduce((a, x) => a + (DiamondScore.analyse(x.name, x.number, x.visual_gene).score || 0), 0);
    expected = rawHacds(s * 1e8, false);
  }
  const rows = [
    [t('ov.hacd'), d ? String(d.diamondCount || 0) : '—'],
    [t('ov.expect'), S.hacdList ? expected : t('ov.loadHacdCalc')],
  ];
  host.innerHTML = rows.map(([k, v]) =>
    `<div class="proto-row"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('');
}

/** 我的地址表：列出 keystore 文件；余额列**不自动全拉**（按需点刷新，串行查询）。 */
async function loadAddrTable(withBalance) {
  const host = $('#addrTableHost');
  if (!host) return;
  const r = await window.api.walletList();
  if (!r || !r.ok || !r.files) { host.innerHTML = `<div class="muted">${t('assets.noAddrs')}</div>`; return; }
  const files = r.files.slice().sort((a, b) => (b.address === S.addr) - (a.address === S.addr));
  if (!files.length) { host.innerHTML = `<div class="muted">${t('assets.noAddrs')}</div>`; return; }
  S.addrList = files;

  // walletList 现在带 label（2026-12-20），地址表也显示自定义名称
  const rows = files.map(f => {
    const cur = (f.address === S.addr);
    const bal = S.addrBal[f.address];
    return `<tr class="${cur ? 'addr-row-hl' : ''}">
      <td class="addr-col" title="${esc(f.path)}">${esc(f.address || '?')}${copyBtn(f.address)}
        ${cur ? ` <span class="admin-badge">${esc(t('w.current'))}</span>` : ''}</td>
      <td>${f.label ? esc(f.label) : '<span class="muted">—</span>'}</td>
      <td class="mono">${bal && bal.hac != null ? esc(fmt(hacToNum(bal.hac), 4)) : '<span class="muted">—</span>'}</td>
      <td class="mono">${bal && bal.diamondCount != null ? esc(String(bal.diamondCount)) : '<span class="muted">—</span>'}</td>
      <td>
        ${cur ? `<span class="muted">${esc(t('w.isCurrent'))}</span>`
              : `<button data-path="${esc(f.path)}" data-act="open">${esc(t('w.switch'))}</button>`}
      </td>
    </tr>`;
  }).join('');
  host.innerHTML = `<table class="wtable">
    <tr><th>${t('common.address')}</th><th>${t('w.label')}</th><th>HAC</th><th>HACD</th><th>${t('w.actions')}</th></tr>
    ${rows}</table>`;
  host.querySelectorAll('button[data-act="open"]').forEach(b => {
    b.onclick = async () => {
      const v = await modal({ title: t('w.unlockTitle'), okLabel: t('btn.ok'),
        fields: [{ name: 'password', label: t('w.password'), type: 'password' }],
        extraHtml: '<p class="muted" style="margin-top:8px">' + esc(b.dataset.path) + '</p>' });
      if (!v) return;
      const rr = await window.api.walletOpen({ filePath: b.dataset.path, password: v.password });
      if (!rr.ok) return logErr(t('w.unlockFail'), rr);
      log(t('w.unlocked', { a: rr.address }), 'ok');
      await setAccount(rr.address, true);
      renderPanels();
    };
  });

  if (!withBalance) return;
  // 按需刷新余额：串行（sandboxcall 并发上限 2，不并发轰炸）
  const btn = $('#addrRefresh'); if (btn) btn.disabled = true;
  for (const f of files) {
    if (!f.address) continue;
    try {
      const a = await window.api.assetOverview({ node: S.cfg.node, contract: S.cfg.contract, address: f.address });
      if (a && a.ok && a.data) S.addrBal[f.address] = { hac: a.data.hac, diamondCount: a.data.diamondCount };
    } catch (e) { /* 单个失败不影响其余 */ }
  }
  if (btn) btn.disabled = false;
  loadAddrTable(false);
}

/* ============================================================================
   协议页（2026-12-17 UI 优化）
   ----------------------------------------------------------------------------
   原首页「协议状态」卡升级为独立页（公开链上数据，未解锁可看）。
   按 4 组分区：流通与通缩 / AMM 池子 / 费用与金库 / 借贷总览。
   ============================================================================ */
function renderProtoPage(host) {
  const wrap = document.createElement('div');
  wrap.className = 'proto-groups';
  const defs = [
    { id: 'pgFlow',    title: t('proto.gFlow'),    tag: t('proto.gFlowTag'),    hero: true },
    { id: 'pgAmm',     title: t('proto.gAmm'),     tag: t('proto.gAmmTag') },
    { id: 'pgFee',     title: t('proto.gFee'),     tag: t('proto.gFeeTag') },
    { id: 'pgLoan',    title: t('proto.gLoan'),    tag: t('proto.gLoanTag') },
  ];
  defs.forEach(d => {
    const c = document.createElement('div');
    // proto-g-flow / -amm / -fee / -loan：宽屏双列排版按组名定位
    c.className = 'proto-group proto-g-' + d.id.replace(/^pg/, '').toLowerCase()
      + (d.hero ? ' proto-hero' : '');
    c.innerHTML = `<div class="pg-title">${esc(d.title)} <span class="pg-tag">${esc(d.tag)}</span></div>
      <div class="proto-grid" id="${d.id}"><span class="muted">${t('ov.loading')}</span></div>`;
    wrap.appendChild(c);
  });
  host.appendChild(wrap);
  // 若已有缓存则立刻画
  if (S.proto) renderProtocol(S.proto);
}

/* ============================================================================
   排行榜页（2026-12-22 v0.4.9）
   ----------------------------------------------------------------------------
   6 个公开榜，全部来自现有只读接口（主进程 rank:data 聚合，60s 缓存）：
     · hacds 持仓  —— 链上余额 + 合约内配额（due）
     · AMM 交易量  —— swap 成交额（HAC 侧，买入+卖出）
     · AMM 流动性  —— LP 份额 + 待领奖励（HAC / hacds）
     · HACD 持仓   —— 链上钻石数量
     · 借贷活跃    —— 有债务/抵押的地址（来自 /snapshot）
     · 活跃度      —— 与合约交互的交易笔数
   ============================================================================ */
const RANK_TABS = [
  { id: 'holders',  key: 'rank.tab.holders' },
  { id: 'vol',      key: 'rank.tab.vol' },
  { id: 'lp',       key: 'rank.tab.lp' },
  { id: 'lpEarned', key: 'rank.tab.lpEarned' },
  { id: 'hacd',     key: 'rank.tab.hacd' },
  { id: 'hacdScore',key: 'rank.tab.hacdScore' },
  { id: 'loan',     key: 'rank.tab.loan' },
  { id: 'active',   key: 'rank.tab.active' },
];

/** 地址缩写 + 复制按钮（复用全局 copyBtn）。 */
function _rankAddr(a) {
  const s = String(a || '');
  const short = s.length > 16 ? s.slice(0, 8) + '…' + s.slice(-6) : s;
  return `<span class="tx-peer" title="${esc(s)}">${esc(short)}</span>${copyBtn(s)}`
    + (S.addr && s === S.addr ? ` <span class="admin-badge">${esc(t('rank.you'))}</span>` : '');
}

/** hacds 数字格式化（带千分位）。 */
function _rankDs(v) {
  try { return BigInt(String(v || '0')).toLocaleString('en-US'); }
  catch (e) { return String(v || '0'); }
}
/** HAC（zhu → HAC，保留 4 位）。 */
function _rankHac(v) {
  const n = Number(v || 0) / 1e8;
  if (!isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function renderRankPage(host) {
  if (!S.rankTab) S.rankTab = 'holders';
  host.innerHTML = '';          // 切榜时先清空旧内容（否则会叠加两套表格）
  const wrap = document.createElement('div');
  wrap.className = 'rank-page';
  wrap.style.maxWidth = 'none';
  wrap.innerHTML = `
    <div class="card rank-head" style="max-width:none">
      <div class="card-hd" style="margin-bottom:8px">${t('rank.title')}
        <span class="muted" style="font-size:11.5px;font-weight:400;margin-left:8px">${t('rank.sub')}</span>
      </div>
      <div class="rank-tabs" id="rankTabs"></div>
      <div class="rank-note" id="rankNote"></div>
    </div>
    <div class="card" style="max-width:none" id="rankBody"><div class="muted">${t('rank.loading')}</div></div>`;
  host.appendChild(wrap);

  const tabsEl = wrap.querySelector('#rankTabs');
  tabsEl.innerHTML = RANK_TABS.map(x =>
    `<button class="rank-tab${S.rankTab === x.id ? ' on' : ''}" data-rt="${x.id}">${t(x.key)}</button>`).join('');
  tabsEl.querySelectorAll('[data-rt]').forEach(b => {
    b.onclick = () => { S.rankTab = b.dataset.rt; renderRankPage(host); };
  });

  const body = wrap.querySelector('#rankBody');
  const note = wrap.querySelector('#rankNote');

  const paint = (d) => {
    if (!d || !d.rows) { body.innerHTML = `<div class="muted">${t('rank.noData')}</div>`; return; }
    const rows = d.rows.slice();
    const tab = S.rankTab;
    const esc2 = esc;
    let head = '', html = '';
    if (tab === 'holders') {
      note.textContent = t('rank.holders.note');
      // 只显示真有 hacds 的（链上 + 合约配额 > 0）。原来把 0 值也列出来，
      // 看起来像「一堆地址持 0 却上榜」，用户会怀疑数据错了（2026-12-22）。
      const hv = rows.filter(r => { try { return BigInt(r.hacdsTotal || '0') > 0n; } catch (e) { return false; } });
      rows.length = 0; rows.push(...hv);
      rows.sort((a, b) => (BigInt(b.hacdsTotal || '0') > BigInt(a.hacdsTotal || '0') ? 1 : -1));
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.col.val')}</th>
        <th style="text-align:right">${t('rank.holders.onchain')}</th>
        <th style="text-align:right">${t('rank.holders.due')}</th></tr>`;
      html = rows.map((r, i) => `<tr>
        <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
        <td class="mono" style="text-align:right;font-weight:600">${esc2(_rankDs(r.hacdsTotal))} <span class="muted" style="font-weight:400">hacds</span></td>
        <td class="mono" style="text-align:right">${esc2(_rankDs(r.hacdsOnchain))}</td>
        <td class="mono" style="text-align:right">${esc2(_rankDs(r.hacdsDue))}</td></tr>`).join('');
    } else if (tab === 'vol') {
      note.textContent = t('rank.vol.note');
      /* 只显示真做过兑换的地址（2026-12-22）。
       * 地址池扩到全链 1779 个 HACD 持有人后，绝大多数地址没有 swap 记录，
       * hacVol=0、swapCount=0 却也进了榜 —— 榜尾一串 0，看着像数据坏了。
       * 判据用「成交额 > 0 或至少有 1 笔兑换」，两个都为零的直接不列。 */
      const vv = rows.filter(r => (Number(r.hacVol) || 0) > 0 || (Number(r.swapCount) || 0) > 0);
      vv.sort((a, b) => (b.hacVol || 0) - (a.hacVol || 0) || (b.swapCount || 0) - (a.swapCount || 0));
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.col.val')}</th>
        <th style="text-align:right">${t('rank.col.count')}</th></tr>`;
      html = vv.map((r, i) => `<tr>
        <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
        <td class="mono" style="text-align:right;font-weight:600">${esc2(_rankHac(r.hacVol * 1e8))} <span class="muted" style="font-weight:400">HAC</span></td>
        <td class="mono" style="text-align:right">${r.swapCount} ${esc2(t('rank.vol.deals'))}</td></tr>`).join('');
      if (!html) html = `<tr><td colspan="4" class="muted">${esc(t('rank.empty'))}</td></tr>`;
    } else if (tab === 'lp') {
      note.textContent = t('rank.lp.note');
      const totalLp = Number(d.pool && d.pool.lpTotal) || 0;
      rows.sort((a, b) => (Number(b.lpShare) || 0) - (Number(a.lpShare) || 0));
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.lp.share')}</th>
        <th style="text-align:right">${t('rank.lp.pct')}</th>
        <th style="text-align:right">${t('rank.lp.pendHac')}</th>
        <th style="text-align:right">${t('rank.lp.pendDs')}</th></tr>`;
      // 只列真有 LP 份额的地址（lpShare = 0 的地址跟这个榜无关）
      html = rows.filter(r => Number(r.lpShare) > 0).map((r, i) => {
        const pct = totalLp > 0 ? (Number(r.lpShare) / totalLp * 100) : 0;
        return `<tr>
          <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
          <td class="mono" style="text-align:right;font-weight:600">${esc2(_rankDs(r.lpShare))}</td>
          <td class="mono" style="text-align:right">${pct.toFixed(4)}%</td>
          <td class="mono" style="text-align:right;color:var(--green)">${esc2(_rankHac(r.pendHac))} <span class="muted" style="font-weight:400">HAC</span></td>
          <td class="mono" style="text-align:right;color:var(--gold)">${esc2(_rankDs(r.pendDs))} <span class="muted" style="font-weight:400">hacds</span></td></tr>`;
      }).join('');
      if (!html) html = `<tr><td colspan="6" class="muted">${esc(t('rank.empty'))}</td></tr>`;
    } else if (tab === 'hacd') {
      note.textContent = t('rank.hacd.note');
      const hdAll = rows.filter(r => (r.diamonds || 0) > 0).sort((a, b) => (b.diamonds || 0) - (a.diamonds || 0));
      const sum = hdAll.reduce((x, r) => x + (r.diamonds || 0), 0);
      // 只画前 100 名：全链 1778 个持有人一次性铺进 DOM 会明显卡顿，
      // 而第 100 名之后都是个位数颗，参考价值很低。总数在页脚注明。
      const hd = hdAll.slice(0, 100);
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">HACD</th>
        <th style="text-align:right">${t('rank.col.pct')}</th></tr>`;
      html = hd.map((r, i) => {
        const pct = sum > 0 ? (r.diamonds * 100 / sum) : 0;
        return `<tr>
        <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
        <td class="mono" style="text-align:right;font-weight:600">${r.diamonds}</td>
        <td class="mono muted" style="text-align:right;font-size:11.5px">${pct.toFixed(2)}%</td></tr>`;
      }).join('');
      // 底部注明覆盖范围，避免用户以为「全链只有这些」
      html += `<tr class="rk-sum"><td></td><td class="muted" style="font-size:11.5px">${esc(t('rank.hacd.cover', { n: hdAll.length, sum, top: hd.length }))}</td><td></td><td></td></tr>`;
    } else if (tab === 'loan') {
      note.textContent = t('rank.loan.note');
      const ls = (d.loans || []).slice().sort((a, b) => Number(b.debt || 0) - Number(a.debt || 0));
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.loan.debt')}</th>
        <th style="text-align:right">${t('rank.loan.coll')}</th>
        <th style="text-align:right">${t('rank.loan.health')}</th></tr>`;
      html = ls.map((r, i) => `<tr>
        <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
        <td class="mono" style="text-align:right;font-weight:600">${esc2(_rankHac(r.debt))} <span class="muted" style="font-weight:400">HAC</span></td>
        <td class="mono" style="text-align:right">${esc2(_rankDs(r.coll))} <span class="muted" style="font-weight:400">hacds</span></td>
        <td class="mono" style="text-align:right">${r.health == null ? '—' : (r.health === 999 ? t('p.noLoan') : (r.healthPct != null ? r.healthPct + '%' : r.health))}</td></tr>`).join('');
    } else {
      note.textContent = t('rank.active.note');
      rows.sort((a, b) => (b.txCount || 0) - (a.txCount || 0));
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.col.count')}</th>
        <th style="text-align:right">${t('rank.active.swaps')}</th></tr>`;
      html = rows.filter(r => (r.txCount || 0) > 0).map((r, i) => `<tr>
        <td class="rank-no">${i + 1}</td><td>${_rankAddr(r.addr)}</td>
        <td class="mono" style="text-align:right;font-weight:600">${r.txCount}</td>
        <td class="mono" style="text-align:right">${r.swapCount}</td></tr>`).join('');
    }
    if (!html) { body.innerHTML = `<div class="muted">${t('rank.empty')}</div>`; return; }
    body.innerHTML = `<table class="wtable rank-table">${head}${html}</table>`;
  };

  const fail = (msg) => { body.innerHTML = `<div class="muted">${esc(t('rank.fail'))}${esc(msg || '')}</div>`; };

  /* 建库必须本地节点（2026-12-22 用户要求）。
   * 主进程会返回 needLocalNode=true，这里画一个明确的引导块，
   * 而不是一句「加载失败」让用户不知道该怎么办。 */
  const needLocalNode = (r) => {
    const running = !!(r && r.state && r.state.enabled);
    const reason = (r && r.reason) || '';
    const title = t('rank.needLocal.title');
    const desc = running
      ? t('rank.needLocal.syncing', { h: (r && r.state && r.state.height) || '—' })
      : t('rank.needLocal.desc');
    body.innerHTML = `<div class="rank-needlocal">
      <div class="rnl-title">${esc(title)}</div>
      <div class="rnl-desc">${esc(desc)}</div>
      <div class="rnl-actions">
        ${running ? '' : `<button class="primary" id="rnlStart">${esc(t('rank.needLocal.start'))}</button>`}
        <button class="ghost" id="rnlRefresh">${esc(t('rank.needLocal.refresh'))}</button>
      </div>
      <div class="rnl-note">${esc(t('rank.needLocal.note'))}</div>
    </div>`;
    const sb = body.querySelector('#rnlStart');
    if (sb) sb.onclick = async () => {
      sb.disabled = true;
      sb.textContent = t('rank.needLocal.starting');
      try {
        await window.api.localNodeStart({ contract: S.cfg.contract, auto: true });
        log(t('rank.needLocal.starting'), '');
      } catch (e) { log(String(e && e.message || e), 'err'); }
      // 起节点要时间，先回列表让用户自己点刷新
      setTimeout(() => { if (S.tab === 'rank') renderPanels(); }, 1500);
    };
    const rb = body.querySelector('#rnlRefresh');
    if (rb) rb.onclick = () => { if (S.tab === 'rank') renderPanels(); };
  };
  /** 统一处理 need-local-node，其余错误走 fail。返回 true 表示已处理。 */
  const handleRankErr = (r) => {
    if (r && r.needLocalNode) { needLocalNode(r); return true; }
    return false;
  };

  /* 建库中（syncing）时自动重试：避免并发点击卡在「同步中」 */
  const _retrySync = async (fn, ms = 2500, max = 120) => {
    for (let i = 0; i < max; i++) {
      const r = await fn();
      if (!r || !r.syncing) return r;
      await new Promise(x => setTimeout(x, ms));
    }
    return { ok: false, error: 'syncing' };
  };

  /* ---- 新榜：LP 累计已领取（事件重放）---- */
  const loadLpEarned = async (force) => {
    body.innerHTML = `<div class="muted">${t('rank.lpEarned.syncing')}</div>
      <div class="rank-progress"><div class="rank-progress-bar"></div></div>
      <div class="rank-progress-txt">${t('rank.lpEarned.progress')} 0%</div>`;
    const prog = (p) => {
      const pct = p.total ? Math.floor(p.done * 100 / p.total) : 0;
      const bar = body.querySelector('.rank-progress-bar');
      if (bar) { bar.style.width = pct + '%'; const tx = body.querySelector('.rank-progress-txt'); if (tx) tx.textContent = `${t('rank.lpEarned.progress')} ${pct}% (${p.done}/${p.total})`; }
    };
    const off = window.api.onRankProgress ? window.api.onRankProgress((p) => { if (p.kind === 'lp') prog(p); }) : () => {};
    let r;
    try { r = await _retrySync(() => window.api.rankLpEarned({ node: S.cfg.node, contract: S.cfg.contract, force: !!force })); }
    catch (e) { off(); return fail(String(e)); }
    off();
    if (S.tab !== 'rank' || S.rankTab !== 'lpEarned') return;
    if (!r || !r.ok) {
      if (handleRankErr(r)) return;
      if (r && r.syncing) { body.innerHTML = `<div class="muted">${t('rank.lpEarned.syncing')}</div>`; return; }
      return fail((r && r.error) || '');
    }
    const d = r.data;
    if (!d.rows || !d.rows.length) {
      body.innerHTML = `<div class="muted">${t('rank.empty')}</div>
        <div style="margin-top:10px"><button class="rank-build" id="rankLpBuild">${t('rank.lpEarned.build')}</button></div>`;
      const bb = body.querySelector('#rankLpBuild'); if (bb) bb.onclick = () => loadLpEarned(true);
      return;
    }
    note.textContent = t('rank.lpEarned.note');
    const rows = d.rows.slice().sort((a, b) => Number(BigInt(b.totalHac) - BigInt(a.totalHac)));
    const head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
      <th style="text-align:right">${t('rank.lpEarned.harvestHac')}</th>
      <th style="text-align:right">${t('rank.lpEarned.harvestDs')}</th>
      <th style="text-align:right">${t('rank.lpEarned.total')}</th>
      <th style="text-align:right">${t('rank.lpEarned.ev')}</th></tr>`;
    const html = rows.map((r2, i) => `<tr>
      <td class="rank-no">${i + 1}</td><td>${_rankAddr(r2.addr)}</td>
      <td class="mono" style="text-align:right;color:var(--green)">${esc(_rankHac(r2.harvestHac))} <span class="muted" style="font-weight:400">HAC</span></td>
      <td class="mono" style="text-align:right;color:var(--gold)">${esc(_rankDs(r2.harvestDs))}</td>
      <td class="mono" style="text-align:right;font-weight:600">${esc(_rankHac(r2.totalHac))} <span class="muted" style="font-weight:400">HAC</span></td>
      <td class="mono" style="text-align:right">${r2.harvestEv}</td></tr>`).join('');
    body.innerHTML = `<table class="wtable rank-table">${head}${html}</table>
      <div class="muted" style="font-size:11.5px;margin-top:8px">${esc(t('rank.lpEarned.progress'))}: ${esc(String(d.lastHeight || 0))}</div>`;
  };

  /* ---- 新榜：HACD 稀有钻（评分库）---- */
  /* 稀有钻榜（2026-12-22 加分页）
   *   口径：diamonds = 按单颗钻石（分数门槛 ≥ MIN_SCORE，默认 20 分）
   *         owner    = 按地址持有总分（不设门槛，聚合口径本身就不是单颗）
   *   每页 100 条，服务端 LIMIT/OFFSET；翻页不重新建库。 */
  const HACD_MIN_SCORE = 20;
  const HACD_PAGE = 100;
  const loadHacdScore = async (force, mode, page) => {
    const m = mode || S.rankHacdMode || 'diamonds';
    S.rankHacdMode = m;
    // 换口径时页码归零；同口径翻页时保留
    if (mode && mode !== S.rankHacdLastMode) { S.rankHacdPage = 0; S.rankHacdLastMode = mode; }
    const pg = Math.max(0, Number(page != null ? page : (S.rankHacdPage || 0)) || 0);
    S.rankHacdPage = pg;
    body.innerHTML = `<div class="muted">${t('rank.hacdScore.syncing')}</div>
      <div class="rank-progress"><div class="rank-progress-bar"></div></div>
      <div class="rank-progress-txt">${t('rank.hacdScore.progress')} 0%</div>`;
    const off = window.api.onRankProgress ? window.api.onRankProgress((p) => {
      if (p.kind !== 'hacd') return;
      const pct = p.total ? Math.floor(p.done * 100 / p.total) : 0;
      const bar = body.querySelector('.rank-progress-bar');
      if (bar) { bar.style.width = pct + '%'; const tx = body.querySelector('.rank-progress-txt'); if (tx) tx.textContent = `${t('rank.hacdScore.progress')} ${pct}% (${p.done}/${p.total})`; }
    }) : () => {};
    let r;
    try {
      r = await _retrySync(() => window.api.rankHacdScore({
        node: S.cfg.node, force: !!force, mode: m,
        limit: HACD_PAGE, offset: pg * HACD_PAGE, minScore: HACD_MIN_SCORE,
      }));
    }
    catch (e) { off(); return fail(String(e)); }
    off();
    if (S.tab !== 'rank' || S.rankTab !== 'hacdScore') return;
    if (!r || !r.ok) {
      if (handleRankErr(r)) return;
      if (r && r.syncing) { body.innerHTML = `<div class="muted">${t('rank.hacdScore.syncing')}</div>`; return; }
      return fail((r && r.error) || '');
    }
    const d = r.data;
    note.textContent = t('rank.hacdScore.note');
    /* 口径切换（2026-12-22 合并）：
     *   原来三个按钮（地址总分 / 单颗最高分 / 单颗排名）里，后两个都是
     *   「按单颗钻石」看同一批数据 —— 只是排序列不同，拆成两个按钮反而
     *   让人以为数据不一样。现在合并成「单颗钻石」，一行一颗钻，
     *   同屏给出 HIP-5 图样、分数、全库名次和归属地址。
     */
    const seg = `<div class="seg" style="margin-bottom:10px">
      <button data-hm="diamonds" class="${m !== 'owner' ? 'on' : ''}">${t('rank.hacdScore.byDiamond')}</button>
      <button data-hm="owner" class="${m === 'owner' ? 'on' : ''}">${t('rank.hacdScore.byOwner')}</button>
    </div>`;
    let head = '', html = '';
    if (m === 'owner') {
      head = `<tr><th>${t('rank.col.rank')}</th><th>${t('rank.col.addr')}</th>
        <th style="text-align:right">${t('rank.hacdScore.col.total')}</th>
        <th style="text-align:right">${t('rank.hacdScore.col.cnt')}</th>
        <th style="text-align:right">${t('rank.hacdScore.col.best')}</th>
        <th>${t('rank.hacdScore.col.rep')}</th></tr>`;
      html = (d.rows || []).map((r2, i) => {
        // 代表作：该地址分数最高的那颗钻（带 HIP-5 图）
        const bd = r2.bestDiamond || null;
        let bsvg = '';
        if (bd && bd.visual_gene) {
          try { bsvg = window.CreateDiamondImageTagSVG(bd.visual_gene, 34); } catch (e) { bsvg = ''; }
        }
        const rep = bd
          ? `<span class="rk-rep" data-nm="${esc(bd.name)}">${bsvg}<span class="rk-rep-name">${esc(bd.name)}</span></span>`
          : '<span class="muted">—</span>';
        return `<tr>
          <td class="rank-no">${i + 1}</td><td>${_rankAddr(r2.owner)}</td>
          <td class="mono" style="text-align:right;font-weight:700">${r2.total}</td>
          <td class="mono" style="text-align:right">${r2.cnt}</td>
          <td class="mono" style="text-align:right">${r2.best}</td>
          <td>${rep}</td></tr>`;
      }).join('');
    } else {
      head = `<tr><th style="width:52px">${t('rank.col.rank')}</th><th style="width:48px"></th>
        <th>${t('rank.hacdScore.col.name')}</th>
        <th style="text-align:right">${t('rank.hacdScore.col.score')}</th>
        <th style="text-align:right">${t('rank.hacdScore.col.nat')}</th>
        <th>${t('rank.hacdScore.col.owner')}</th></tr>`;
      html = (d.rows || []).map((r2, i) => {
        let svg = '';
        if (r2.visual_gene) {
          try { svg = window.CreateDiamondImageTagSVG(r2.visual_gene, 44); } catch (e) { svg = ''; }
        }
        if (!svg) svg = '<span class="rk-nosvg">◆</span>';
        // 全库名次：与行号不同（行号只是本页顺序，名次是全库排名）
        const nat = r2.rank != null ? `#${r2.rank}` : '—';
        // 行号用全局序号（跨页连续），不是每页从 1 数
        const seq = (d.offset || 0) + i + 1;
        return `<tr>
          <td class="rank-no">${seq}</td>
          <td class="rk-thumb">${svg}</td>
          <td class="mono">${esc(r2.name)}<span class="muted" style="font-size:11px;margin-left:6px">#${r2.number}</span></td>
          <td class="mono" style="text-align:right;font-weight:700">${r2.score}</td>
          <td class="mono muted" style="text-align:right;font-size:11.5px">${nat}</td>
          <td>${_rankAddr(r2.owner)}</td></tr>`;
      }).join('');
    }
    const stats = d.stats || {};
    const total = d.total || 0;
    const pages = Math.max(1, Math.ceil(total / HACD_PAGE));
    const cur = pg + 1;

    /* 分页条：首页/上一页/页码/下一页/末页。
     * 页码只显示当前附近 5 个，避免 110 页把工具栏撑爆。 */
    let pager = '';
    if (m !== 'owner' && total > HACD_PAGE) {
      const nums = [];
      const win = 5;
      let from = Math.max(1, cur - 2), to = Math.min(pages, from + win - 1);
      from = Math.max(1, to - win + 1);
      for (let i = from; i <= to; i++) nums.push(i);
      const btn = (label, pageIdx, dis, on) =>
        `<button class="rank-pg${on ? ' on' : ''}" data-pg="${pageIdx}"${dis ? ' disabled' : ''}>${label}</button>`;
      pager = `<div class="rank-pager">
        ${btn('«', 0, cur === 1, false)}
        ${btn('‹', pg - 1, cur === 1, false)}
        ${nums.map(n => btn(String(n), n - 1, false, n === cur)).join('')}
        ${btn('›', pg + 1, cur === pages, false)}
        ${btn('»', pages - 1, cur === pages, false)}
        <span class="muted rank-pg-info">${esc(t('rank.pageInfo', { cur, pages, total, from: (d.offset || 0) + 1, to: Math.min((d.offset || 0) + HACD_PAGE, total) }))}</span>
      </div>`;
    }

    const cover = (m === 'owner')
      ? `${esc(t('rank.hacdScore.stats'))} ${stats.count || 0} ${esc(t('rank.hacdScore.diamonds'))}`
      : esc(t('rank.hacdScore.minScore', { n: HACD_MIN_SCORE })) + ' · ' +
        `${esc(t('rank.hacdScore.stats'))} ${stats.count || 0} ${esc(t('rank.hacdScore.diamonds'))}`;

    body.innerHTML = seg
      + (html ? `<table class="wtable rank-table">${head}${html}</table>` : `<div class="muted">${t('rank.empty')}</div>`)
      + pager
      + `<div class="muted" style="font-size:11.5px;margin-top:8px">${cover}</div>`;

    body.querySelectorAll('[data-hm]').forEach(b => {
      b.onclick = () => loadHacdScore(false, b.dataset.hm, 0);
    });
    body.querySelectorAll('[data-pg]').forEach(b => {
      if (b.disabled) return;
      b.onclick = () => {
        const np = Number(b.dataset.pg);
        if (np === pg) return;
        loadHacdScore(false, m, np);
        // 翻页后把表格滚回顶部，否则用户还停在上一页的底部位置
        const tb = body.querySelector('.rank-table');
        if (tb && tb.scrollIntoView) tb.scrollIntoView({ block: 'start', behavior: 'smooth' });
      };
    });
  };

  if (S.rankTab === 'lpEarned') { loadLpEarned(!!S.rankForce); S.rankForce = false; return; }
  if (S.rankTab === 'hacdScore') { loadHacdScore(!!S.rankForce, S.rankHacdMode || 'diamonds'); S.rankForce = false; return; }

  (async () => {
    const r = await window.api.rankData({ node: S.cfg.node, contract: S.cfg.contract, indexer: S.cfg.indexer, force: !!S.rankForce });
    S.rankForce = false;
    if (!r || !r.ok) {
      fail((r && r.error) || '');
      return;
    }
    if (S.tab !== 'rank') return;   // 已经切走就不画了
    paint(r.data);
  })().catch(e => {
    fail(String(e));
  });
}

/* ============================================================================
   交易记录页（2026-12-17 UI 优化）
   ----------------------------------------------------------------------------
   收拢原来分散在首页/交易页/HACD 页/我的地址的流水：本页看「我的全部流水」，
   可按分类筛选。数据来源仍是本地增量扫描（txhistory）。
   ============================================================================ */
function renderHistoryPage(host) {
  const card = document.createElement('div');
  card.className = 'card';
  card.style.maxWidth = 'none';
  card.innerHTML = `<div class="card-hd">${t('tab.history')}</div>
    <div class="seg" id="histSeg">
      <button data-scope="all">${t('history.all')}</button>
      <button data-scope="swap">${t('tx.poolTitle')}</button>
      <button data-scope="hacd">${t('tx.hacdTitle')}</button>
    </div>
    <div class="tx-list" id="historyTxList"><div class="muted">${t('tx.scanning')}</div></div>`;
  host.appendChild(card);
  if (!S.histScope) S.histScope = 'all';
  card.querySelectorAll('#histSeg button').forEach(b => {
    if (b.dataset.scope === S.histScope) b.classList.add('on');
    b.onclick = () => { S.histScope = b.dataset.scope; renderPanels(); };
  });
  renderTxList(card.querySelector('#historyTxList'),
    { limit: 200, scope: S.histScope, data: S.histScope === 'all' ? 'mine' : 'pool', pageKey: 'history' });
}

/* ============================================================================
   交易历史（2026-12-10）
   ----------------------------------------------------------------------------
   数据来自主进程的增量扫描（见 txhistory.js）。这里只负责画。
   scope 决定显示哪些：
     'all'  首页概览
     'swap' 交易页（兑换/流动性）
     'hacd' HACD 页（存入/赎回）
   ============================================================================ */

/** 分类 -> 文案键 + 图标 + 金额方向色 */
const TX_META = {
  'hac-in':       { key: 'tx.hacIn',      icon: '↓', cls: 'in'  },
  'hac-out':      { key: 'tx.hacOut',     icon: '↑', cls: 'out' },
  'hac-recv':     { key: 'tx.hacRecv',    icon: '↓', cls: 'in'  },
  /* 普通地址间转账（2026-12-11 补）——
     索引器原来只认「与合约有关」的 HAC 转账，两个普通地址之间
     的转账被丢弃，钱包里看不到自己的转出记录。 */
  'hac-send':     { key: 'tx.hacSend',    icon: '↑', cls: 'out' },
  'transfer-out': { key: 'tx.transferOut',icon: '↑', cls: 'out' },
  'swap':         { key: 'tx.swap',       icon: '⇄', cls: 'swap'},
  /* 2026-12-20：买入/卖出分开配色（之前都归 swap 蓝，看不出方向） */
  'swap-buy':     { key: 'tx.swapBuy',    icon: '⇄', cls: 'buy'},
  'swap-sell':    { key: 'tx.swapSell',   icon: '⇄', cls: 'sell'},
  'lp-add':       { key: 'tx.lpAdd',      icon: '↑',cls: 'out' },
  'lp-remove':    { key: 'tx.lpRemove',   icon: '↓',cls: 'in'  },
  'lp-claim':     { key: 'tx.lpClaim',    icon: '★', cls: 'in'  },
  'hacd-in':      { key: 'tx.hacdIn',     icon: '↑', cls: 'out' },
  'hacd-out':     { key: 'tx.hacdOut',    icon: '↓', cls: 'in'  },
  'hacd-recv':    { key: 'tx.hacdRecv',   icon: '↓', cls: 'in'  },
  'hacd-send':    { key: 'tx.hacdSend',   icon: '↑', cls: 'out' },
  'asset-in':     { key: 'tx.assetOut',   icon: '↑', cls: 'out' },
  'asset-out':    { key: 'tx.assetIn',    icon: '↓', cls: 'in'  },
  /* 链上资产转账（2026-12-11 补）。
     索引器原来完全不处理 kind=19，所以「从合约提现 hacds」这类记录
     在钱包里永远看不到。现在有数据了，这里补上分类映射。 */
  'ds-in':        { key: 'tx.dsIn',       icon: '↓', cls: 'in'  },
  'ds-out':       { key: 'tx.dsOut',      icon: '↑', cls: 'out' },
  'share-in':     { key: 'tx.shareIn',    icon: '↓', cls: 'in'  },
  'share-out':    { key: 'tx.shareOut',   icon: '↑', cls: 'out' },
  'stake':        { key: 'tx.stake',      icon: '↑', cls: 'out' },
  'unstake':      { key: 'tx.unstake',    icon: '↓', cls: 'in'  },
  'claim':        { key: 'tx.claim',      icon: '↓', cls: 'in' },
  'loan':         { key: 'tx.loan',       icon: '↓', cls: 'in'  },
  'repay':        { key: 'tx.repay',      icon: '↑', cls: 'out' },
  'contract-call':{ key: 'tx.contractCall', icon: '⚙', cls: 'swap'},
  /* 续租 / 充值键（2026-12-12）。
     这类是 keeper 或协议自身的运维操作，不是用户的资金动作。
     没有这条映射时它们落入 'other' → 显示「合约交互 23,300」，
     参数被当成钻石名，用户完全看不懂。 */
  'rent':         { key: 'tx.rent',       icon: '⟳', cls: ''    },
  'rent-other':   { key: 'tx.rentOther',  icon: '⟳', cls: ''    },
  'other':        { key: 'tx.other',      icon: '·', cls: ''    },
};

/** scope 允许的分类 */
/* 运维类分类：keeper 或协议自身发起的动作（续租、代付续租）。
   不是用户的资金动作，首页「最近活动」不该混进这些 ——
   实测 rent 有 4000+ 条，会把真实的存取/兑换记录全淹掉。 */
const OPS_KINDS = ['rent', 'rent-other'];

const SCOPE_KINDS = {
  /* 全部 = 用户自己的资金动作，排除运维类 */
  all: null,   // 过滤逻辑见 paint()，用 OPS_KINDS 排除
  /* 交易页：兑换 + 流动性 + 其它合约调用。
   * ⚠ 不列 'rent'（键续租）：那是协议运维操作，实测 3000 块里有 193 条，
   *   混进来会把真实的兑换/加池记录全淹掉。它们只出现在首页概览里
   *   （而且首页只显示自己的记录，数量很少）。 */
  swap: ['swap', 'swap-buy', 'swap-sell', 'lp-add', 'lp-remove', 'lp-claim'],
  hacd: ['hacd-in', 'hacd-out', 'hacd-recv', 'hacd-send'],
};

/** 格式化金额：HAC 保留 4 位，其余用原值加千分位 */
/**
 * 格式化交易金额。
 *
 * ⚠ HAC 的两个来源量纲不同，必须区分（2026-12-10）：
 *   · parseHacash() 返回的**已经换算好的十进制字符串**（如 "10.00000000"）
 *   · SWAP 参数直接拿到的**zhu 整数**（如 1000000000 = 10 HAC）
 * 原来只按 unit==='HAC' 一刀切，把 zhu 当 HAC 显示，
 * 实测出现 "1000000000 HAC"（实际是 10 HAC）。
 *
 * @param {string|number} amount
 * @param {string} unit
 * @param {boolean} isZhu  true = amount 是 zhu 整数，需要 ÷1e8
 */
function fmtTxAmount(amount, unit, isZhu) {
  if (amount == null || amount === '') return '';
  const n = Number(amount);
  if (!isFinite(n)) return String(amount) + (unit ? ' ' + unit : '');

  if (unit === 'HAC') {
    if (isZhu) {
      // zhu → HAC，保留最多 8 位小数并去掉尾零
      return (n / 1e8).toLocaleString('en-US',
        { maximumFractionDigits: 8 }) + ' HAC';
    }
    // 已是十进制字符串，只做位数裁剪
    const s = String(amount);
    const dot = s.indexOf('.');
    const txt = dot < 0 ? s : s.slice(0, dot + 5).replace(/\.?0+$/, '');
    return txt + ' HAC';
  }
  return n.toLocaleString('en-US') + (unit ? ' ' + unit : '');
}

function fmtTxFee(feeParsed) {
  if (!feeParsed || feeParsed.hac == null) return '';
  const s = String(feeParsed.hac);
  const dot = s.indexOf('.');
  const txt = dot < 0 ? s : s.slice(0, dot + 7).replace(/\.?0+$/, '');
  return txt + ' HAC';
}

function fmtTxTime(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts) * 1000);
  const p = (n) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? `${p(d.getHours())}:${p(d.getMinutes())}`
    : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * 金额量级分级（2026-12-20）：用于把「大额」在列表里加粗放大。
 * 返回 0=普通 / 1=中等 / 2=大额。
 *
 * 阈值按各资产的真实量级定：
 *   HAC     —— 钱包日常转账多在 0.01 ~ 几百，≥100 算大额，≥1 算中等
 *   hacds   —— decimal=0，动辄上亿，≥1 亿算大额，≥1000 万算中等
 * isZhu 表示金额是 zhu 整数（需 ÷1e8 换成 HAC）。
 */
function txAmtLevel(amount, unit, isZhu) {
  const n = Number(amount);
  if (!isFinite(n) || n <= 0) return 0;
  const v = (unit === 'HAC' && isZhu) ? n / 1e8 : n;
  if (unit === 'HAC') return v >= 100 ? 2 : v >= 1 ? 1 : 0;
  if (unit === 'hacds') return v >= 1e8 ? 2 : v >= 1e7 ? 1 : 0;
  return v >= 1e6 ? 1 : 0;
}

/**
 * 画交易列表。
 * @param {HTMLElement} host
 * @param {object} opts { limit, scope }
 */
/**
 * 给 HACD 记录补上「对应多少 hacds」（2026-12-10）。
 *
 * 用户要求：HACD 存取记录要显示具体的钻石名和对应的 hacds 数量。
 *
 * 难点：交易里只有钻石名，**没有 hacds 数量** —— 那个数是按钻石分数算出来的
 *   （hacds = Σ分数 × 1e8），而节点不给分数，只给 number + visual_gene。
 *   所以要先取基因、再用 DiamondScore.analyse 现算。
 *
 * 做法：先按原样画（只有钻石名），再异步补金额并就地更新 DOM，
 *   避免整页重绘造成闪烁。
 */
async function enrichHacdAmounts(host, records) {
  console.log('[tx] enrichHacdAmounts 被调用，records=' + (records ? records.length : 'null'));
  if (!host || !records) return;
  // 收集所有需要算分的钻石名
  const need = new Set();
  for (const r of records) {
    if (!String(r.kind).startsWith('hacd')) continue;
    for (const nm of (r.names || [])) {
      if (/^[A-Z]{6}$/.test(nm)) need.add(nm);
    }
  }
  console.log('[tx] 需要算分的钻石:', need.size, '颗');
  if (!need.size) return;

  let genes;
  try {
    genes = await window.api.hacdGenes({ node: S.cfg.node, names: [...need] });
  } catch (e) {
    console.warn('[tx] hacdGenes 调用失败:', e && e.message);
    return;
  }
  if (!genes || !genes.ok) {
    console.warn('[tx] hacdGenes 返回异常:', genes && genes.error);
    return;
  }
  console.log('[tx] hacdGenes 取到', (genes.list || []).length, '颗基因，需要', need.size, '颗');

  // 名字 → 分数
  const scoreOf = {};
  for (const g of genes.list) {
    try {
      const r = DiamondScore.analyse(g.name, g.number, g.visual_gene);
      scoreOf[g.name] = r.score || 0;
    } catch (e) { scoreOf[g.name] = 0; }
  }

  if (typeof DiamondScore === 'undefined' || !DiamondScore || !DiamondScore.analyse) {
    console.warn('[tx] DiamondScore 未加载，无法算 hacds 数量');
    return;
  }

  // 就地更新每行的金额显示（用元素上存的记录，不依赖下标）
  const rows = host.querySelectorAll('[data-rec]');
  for (const el of rows) {
    let rec;
    try { rec = JSON.parse(decodeURIComponent(el.dataset.rec)); } catch (e) { continue; }
    if (!rec || !String(rec.kind).startsWith('hacd')) continue;
    const names = rec.names || [];
    if (!names.length) continue;

    let total = 0, known = 0;
    for (const nm of names) {
      if (scoreOf[nm] != null) { total += scoreOf[nm]; known++; }
    }
    if (!known) continue;

    /* ⚠ 不用「≈」（2026-12-10）。
       实测验证：合约池 118 颗钻石，本地 DiamondScore 算分合计 2462，
       链上 res:hacd_score 也是 2462，**逐颗精确一致、差 0**。
       既然算得准，就该用等号 —— 「约等于」会让用户怀疑数字对不对。 */
    const hacds = total * 100000000;   // SCORE_SCALE
    const amtEl = el.querySelector('.tx-amt');
    /* 提钻（hacd-out）：金额是**面值**，实际还要付赎回费（2026-12-25）。
       面值 = 分数 × 1e8，但实扣 = 面值 + 0.5% + 挑钻溢价（最高 30%）。
       用户看到「28 亿」不知道实际花了 35.75 亿，所以补一行「含费 X」。
       费用由主进程按合约 quote_redeem 的算术算（BigInt 精确复刻）。 */
    let feeTag = '';
    if (rec.kind === 'hacd-out' && total > 0) {
      feeTag = `<span class="tx-sub tx-fee-tag" data-fee-for="${total}">${t('tx.feeCalc')}</span>`;
    }
    const txt = `${hacds.toLocaleString('en-US')} hacds`;
    if (amtEl) amtEl.innerHTML = esc(txt) + feeTag;
    else {
      const main = el.querySelector('.tx-main');
      if (main) {
        const sp = document.createElement('span');
        sp.className = 'tx-amt mono';
        sp.innerHTML = esc(txt) + feeTag;
        main.appendChild(sp);
      }
    }
  }

  /* 提钻手续费：按分数批量试算（2026-12-25）。
     同一批记录里同一分数的钻石很常见，先按分数去重，避免重复请求。
     合约不存历史价格，所以用当前池子试算 —— 显示时标「约」。 */
  const fees = [...host.querySelectorAll('[data-fee-for]')];
  if (fees.length) {
    const uniq = [...new Set(fees.map((el) => Number(el.dataset.feeFor)).filter((n) => n > 0))];
    const feeMap = {};
    for (const sc of uniq.slice(0, 20)) {          // 一次画面上最多试算 20 种分数
      try {
        const r = await window.api.hacdRedeemFee({ node: S.cfg.node, contract: S.cfg.contract, sc });
        if (r && r.ok && r.data) feeMap[sc] = r.data;
      } catch (e) { /* 算不出就保持「计算中」，不影响列表 */ }
    }
    for (const el of fees) {
      const sc = Number(el.dataset.feeFor);
      const d = feeMap[sc];
      if (!d) { el.textContent = ''; continue; }
      const feeH = (Number(d.fee) / 1e8);
      const totH = (Number(d.total) / 1e8);
      const pct = d.premBps ? (d.premBps / 100).toFixed(1) : '0';
      el.className = 'tx-sub tx-fee-tag';
      el.setAttribute('title',
        `${t('tx.feeGross')} ${(Number(d.gross) / 1e8).toLocaleString('en-US')}` +
        ` · ${t('tx.feeBase')} ${(Number(d.baseFee) / 1e8).toFixed(4)}` +
        ` · ${t('tx.feePrem')} ${(Number(d.premium) / 1e8).toFixed(4)}（${pct}%）`);
      el.innerHTML = `<span class="tx-fee-real">${t('tx.feeExtra')} ${feeH.toFixed(4)} hacds</span>` +
        ` <span class="muted">(${t('tx.feeTotal')} ${totH.toFixed(4)})</span>`;
    }
  }
}

/**
 * 交易页底部的「24 小时交易总量」（2026-12-10）。
 *
 * 需求：「流动性交易历史增加一个 24 小时交易总量显示」。
 *
 * 口径：把最近 24 小时内的 swap 记录按方向累加。
 *   · 买入 hacds（swap_hac_to_ds）：投入 HAC、产出 hacds
 *   · 卖出 hacds（swap_ds_to_hac）：投入 hacds、产出 HAC
 * 所以「HAC 侧流量」= 买方向的 amountIn + 卖方向的 amountOut。
 *
 * ⚠ 金额是 zhu / atoms 原始整数，用 BigInt 累加避免精度丢失。
 * ⚠ 只统计 swap，不含 lp-add / lp-remove（那是流动性增减，不是成交量）。
 * ⚠ 数据来自本地缓存（600 块 ≈ 50 小时），够覆盖 24 小时。
 *   如果用户很久没开钱包，窗口内可能不足 24 小时，此时标注实际覆盖时长。
 */
function render24hSummary(host, records) {
  if (!host || !records) return;
  /* 优先写进「同一个卡片里、列表之前」的槽位。
     ⚠ 不用 document.getElementById（2026-12-10）：
       同一个 id 在页面里可能出现多次（页面重绘、别的列表复用），
       getElementById 拿到的不一定是当前这个卡片里的。
     改成从 host（列表容器）向上找最近的 .card，再在里面找槽位。 */
  const card = host.closest ? host.closest('.card') : null;
  const slot = card ? card.querySelector('.tx-24h-slot') : null;

  const now = Math.floor(Date.now() / 1000);
  const since = now - 24 * 3600;

  let hacVol = 0n;      // HAC 侧总流量（zhu）
  let dsVol = 0n;       // hacds 侧总流量（atoms）
  let count = 0;
  let oldest = now;

  for (const r of records) {
    if (r.kind !== 'swap' && r.kind !== 'swap-buy' && r.kind !== 'swap-sell') continue;
    const ts = Number(r.ts || 0);
    if (!ts || ts < since) continue;
    count++;
    if (ts < oldest) oldest = ts;

    const inV = BigInt(String(r.amount || 0));
    const outV = BigInt(String(r.amountOut || 0));
    if (r.unit === 'HAC') {          // 买入 hacds：HAC 进、hacds 出
      hacVol += inV;
      dsVol += outV;
    } else {                          // 卖出 hacds：hacds 进、HAC 出
      dsVol += inV;
      hacVol += outV;
    }
  }

  const hacTxt = (Number(hacVol) / 1e8).toLocaleString('en-US', { maximumFractionDigits: 4 });
  const dsTxt = Number(dsVol).toLocaleString('en-US');

  /* ⚠ 不要用「最老一笔交易距今多久」判断覆盖范围（2026-12-12）。
   *
   *   原来算 spanH = 现在 - 最老那笔的 ts，然后说「缓存仅覆盖 N 小时」。
   *   这是错的：如果 7 小时前才有第一笔 swap，它就报「只覆盖 7 小时」，
   *   可实际上我们有时长远超 24 小时的完整历史（索引器从 797773 扫起）。
   *   「最近 7 小时没交易」不等于「数据只覆盖 7 小时」。
   *
   *   正确判据：**数据源能覆盖多久**，由调用方传入。
   *     · 索引器模式：有完整历史 → 不需要提示
   *     · 本地扫链模式：窗口是 2000 块 ≈ 7 天 → 也不需要提示
   *   只有明确的短窗口才提示 —— 现在两条路径都够长，所以默认不提示。
   */
  const coverNote = '';

  const el = document.createElement('div');
  el.className = slot ? 'tx-24h-inline' : 'tx-24h';
  el.innerHTML =
    `<div class="tx-24h-hd">${esc(t('tx.24hTitle'))}</div>` +
    `<div class="tx-24h-grid">` +
      `<div><span class="k">${esc(t('tx.24hHac'))}</span>` +
        `<b class="mono">${hacTxt} HAC</b></div>` +
      `<div><span class="k">${esc(t('tx.24hDs'))}</span>` +
        `<b class="mono">${dsTxt} hacds</b></div>` +
      `<div><span class="k">${esc(t('tx.24hCount'))}</span>` +
        `<b class="mono">${count}</b></div>` +
    `</div>` + coverNote;

  if (slot) {
    slot.innerHTML = '';
    slot.appendChild(el);
  } else {
    host.parentElement.appendChild(el);
  }
}

/* 分页状态（2026-12-12）：每个列表独立记住当前页。
   key 用 dataset.txKey 区分（home / trade / hacd）。 */
const TX_PAGE = {};                    // key -> 当前页（0 起）
/* 每页条数（2026-12-12 从 20 改为 10）。
   用户实测：HACD 记录 16 条，每页 20 → 只有 1 页 → 没有翻页按钮，
   看着像「只显示了 10 条、翻不到最早的」。改成 10 条一页，16 条就是 2 页，
   首条注池记录直接能翻过去。 */
const TX_PAGE_SIZE = 10;


async function renderTxList(host, opts = {}) {
  if (!host) return;
  const limit = opts.limit || 200;     // 一次拉多少条（不是每页多少）
  const pageKey = opts.pageKey || (host.id || 'default');
  const scope = opts.scope || 'all';        // 显示哪些分类
  const dataScope = opts.data || 'mine';    // 数据来源：mine=我的，pool=公共
  console.log('[tx] renderTxList scope=' + scope + ' data=' + dataScope + ' limit=' + limit);

  /* ⚠ 只有 mine 模式需要解锁（2026-12-10）。
     pool 模式展示的是「全体用户与合约的交互」，是公开链上数据 ——
     未解锁钱包也应该能看到。原来一刀切拦截，导致新用户一进来
     交易页和 HACD 页的历史区全是「请解锁钱包」，什么都看不到。 */
  if (dataScope !== 'pool' && !S.addr) {
    host.innerHTML = `<div class="muted">${t('tx.needUnlock')}</div>`;
    return;
  }

  const allowed = SCOPE_KINDS[scope];

  // 先用缓存画一版，避免空白等待
  /* 记录过滤后的全量列表（供分页用），由 paint 更新 */
  let allRows = [];

  const paint = (records, scanning) => {
    let full = records || [];
    if (allowed) full = full.filter(r => allowed.includes(r.kind));
    /* 首页「最近活动」排除运维类（2026-12-12）。
       rent 是 keeper 的续租操作，一条记录只有「钻石编号,续租块数」，
       对用户没有任何意义；而且数量极大（4000+），会把真实资金动作淹掉。 */
    if (scope === 'all') full = full.filter(r => !OPS_KINDS.includes(r.kind));
    allRows = full;

    // 当前页
    const totalPages = Math.max(1, Math.ceil(allRows.length / TX_PAGE_SIZE));
    let page = TX_PAGE[pageKey] || 0;
    if (page >= totalPages) page = totalPages - 1;
    if (page < 0) page = 0;
    TX_PAGE[pageKey] = page;

    const start = page * TX_PAGE_SIZE;
    const list = allRows.slice(start, start + TX_PAGE_SIZE);
    console.log('[tx] paint scope=' + scope + ' 总条数=' + allRows.length +
      ' 每页=' + TX_PAGE_SIZE + ' 总页数=' + totalPages + ' 当前页=' + (page + 1) +
      ' 本页=' + list.length);

    if (!list.length) {
      host.innerHTML = `<div class="muted">${scanning ? t('tx.scanning') : t('home.recentEmpty')}</div>`;
      return;
    }
    /* 列表改成表格样式（2026-12-19，参考区块浏览器）。
       每行多列：对手方地址（截断+可复制）/ 彩色类型徽标 / 金额 / 手续费 / 时间 / 详情箭头。
       窄屏用 CSS 隐藏次要列，不挤在一起。 */
    const addrShort = (a) => {
      const s = String(a || '');
      if (!s) return '';
      return s.length > 16 ? s.slice(0, 8) + '…' + s.slice(-6) : s;
    };
    const head = `<div class="tx-head">
      <span class="tx-icon"></span>
      <span class="tx-col-peer">${esc(t('tx.hPeer'))}</span>
      <span class="tx-col-type">${esc(t('tx.hType'))}</span>
      <span class="tx-col-amt">${esc(t('tx.hAmt'))}</span>
      <span class="tx-col-fee">${esc(t('tx.hFee'))}</span>
      <span class="tx-col-time">${esc(t('tx.hTime'))}</span>
      <span class="tx-go"></span>
    </div>`;
    host.innerHTML = head + list.map((r, idx) => {
      const m = TX_META[r.kind] || TX_META.other;
      /* 双向金额（2026-12-10）：swap 记录带 amountOut/unitOut，
         显示成「投入 → 保底产出」，比单个数字信息量大得多。
         合约调用没有金额时，退而显示解出的参数。
         r.isZhu = swap 参数给的是 zhu 整数，需要 ÷1e8。 */
      let amt = fmtTxAmount(r.amount, r.unit, r.isZhu);
      if (r.amountOut != null && r.amountOut !== '') {
        amt = fmtTxAmount(r.amount, r.unit, r.isZhu) + ' → ' +
              fmtTxAmount(r.amountOut, r.unitOut, r.isZhu);
      } else if (!amt && r.params && r.params.length) {
        amt = '参数 ' + r.params.join(', ');
      }
      /* 金额分级 + 方向色（2026-12-20）：转入绿、转出暖色、兑换蓝；
         大额加粗放大（.lv2），中等略加粗（.lv1）。 */
      const lvl = txAmtLevel(r.amount, r.unit, r.isZhu);
      const amtCls = 'tx-amt mono amt-' + (m.cls || 'swap') + (lvl ? ' lv' + lvl : '');
      const feeTxt = fmtTxFee(r.feeParsed);
      const names = (r.names && r.names.length) ? r.names.join(',') : '';
      /* 2026-12-20：对手方列优先显示「交易主体」。
         和合约交互的记录，counterparty 就是合约地址 —— 一列全是合约，
         看不出是谁在操作，所以命中合约地址时改显示 actor（发起人）。
         普通转账（两地址之间）counterparty 不是合约，照常显示对手方。 */
      const _contract = String((S.cfg && S.cfg.contract) || '').toLowerCase();
      const _isContract = (a) => !!a && !!_contract && String(a).toLowerCase() === _contract;
      let peer = (r.counterparty || r.actor || '');
      if (_isContract(peer) && r.actor) peer = r.actor;
      const peerShown = peer ? addrShort(peer) : '';
      const peerFull = peer ? `<span class="tx-peer" title="${esc(peer)}">${esc(peerShown)}</span>` : '';
      // 公共流水（不是我发起的）标一个淡色来源，避免误会成自己的操作
      const whoElse = (dataScope === 'pool' && r.mine === false && r.actor)
        ? `<span class="tx-actor">${esc(String(r.actor).slice(0, 10))}…</span>` : '';
      /* ⚠ 把记录对象直接存进 dataset（2026-12-10）。
       *   原来存的是 paint 内 list 的下标，但 enrichHacdAmounts 拿它去索引
       *   **原始 records 数组** —— 过滤/截断之后两者完全对不上，
       *   结果就是钻石名显示了、hacds 金额永远补不上。
       *   改成存 JSON，enrich 直接解析，不再依赖任何下标。 */
      /* 用 encodeURIComponent 存记录（比 HTML 实体更稳）。
       *   实体还原依赖浏览器实现，而且含引号的 JSON 放进属性里容易被截断。 */
      const recEnc = encodeURIComponent(JSON.stringify(r));
      return `<div class="tx-row" data-rec="${recEnc}" title="${esc(t('tx.clickDetail'))}">
        <span class="tx-icon ${m.cls}">${m.icon}</span>
        <span class="tx-col-peer">
          ${peerFull || `<span class="tx-peer muted" title="—">${esc(names || '—')}</span>`}
          ${names && peerShown ? `<span class="tx-sub">${esc(names)}</span>` : ''}
          ${whoElse}
        </span>
        <span class="tx-col-type"><span class="tx-badge ${m.cls}">${esc(t(m.key))}</span></span>
        <span class="tx-col-amt">${amt ? `<span class="${amtCls}">${esc(amt)}</span>` : '<span class="muted">—</span>'}</span>
        <span class="tx-col-fee">${feeTxt ? `<span class="tx-fee">${t('tx.fee')} ${esc(feeTxt)}</span>` : '<span class="muted">—</span>'}</span>
        <span class="tx-col-time"><span class="tx-time">${esc(fmtTxTime(r.ts))}</span></span>
        <span class="tx-go" aria-hidden="true">↗</span>
      </div>`;
    }).join('');

    /* 点任意一行 → 弹详情（2026-12-10）。
       记录里已带够了信息，不必再打节点。 */
    host.querySelectorAll('[data-rec]').forEach(el => {
      el.onclick = () => {
        try {
          const rec = JSON.parse(decodeURIComponent(el.dataset.rec));
          if (rec) showTxModal(rec);
        } catch (e) { /* 解析失败就不弹 */ }
      };
    });

    /* 翻页控件（2026-12-12）
     * 只在多于一页时出现。上一页/下一页 + 页码指示，
     * 按钮在首尾页自动禁用。
     *
     * ⚠ 必须先清旧条再插新条（2026-12-12 修 bug）。
     *   原来直接 appendChild，每点一次翻页就多出一条 ——
     *   用户实测点两次后堆了 8 条「上一页/下一页」。
     *   而 totalPages<=1 的分支又只 remove 一条，单页时也清不干净。
     *   现在按 pageKey 生成唯一标记，先把同 key 的旧条全删掉，
     *   再按需插一条。 */
    /* 翻页条防跳动：不再写 minHeight（2026-12-12 移除）。
     *
     * 原来这里按「渲染过的最高的那一页」给列表设内联 minHeight，
     * 想让翻页条位置固定。它确实解决了跳动，但代价是：
     *   首页/交易页的列表在普通文档流里，minHeight 只是让它变高，无害；
     *   HACD 页的列表在**定高卡片 + flex:1 + overflow:auto** 的容器里，
     *   minHeight=838px 直接把列表撑到 838，而卡片只有 566 ——
     *   列表溢出卡片、翻页条被推出可视区，整套滚动彻底失效。
     *   实测：列表 h=838 sh=838、翻页条 top=1078 而卡片只有 566。
     *
     * 现在两个列表都不需要它了：
     *   · HACD 页：卡片定高，列表 flex 分配剩余空间，自己滚，翻页条钉底
     *   · 首页/交易页：卡片高度由内容决定，翻页条紧跟列表，不会跳
     */

    const pagerSel = '.tx-pager[data-pager-for="' + pageKey + '"]';
    if (host.parentElement) {
      host.parentElement.querySelectorAll(pagerSel).forEach((el) => el.remove());
      if (totalPages > 1) {
        const pager = document.createElement('div');
        pager.className = 'tx-pager';
        pager.dataset.pagerFor = pageKey;
        pager.innerHTML =
          `<button class="ghost" data-pg="prev"${page === 0 ? ' disabled' : ''}>‹ ${esc(t('tx.prev'))}</button>` +
          `<span class="tx-pager-info">${page + 1} / ${totalPages}` +
            `<span class="tx-pager-total">（${allRows.length}）</span></span>` +
          `<button class="ghost" data-pg="next"${page >= totalPages - 1 ? ' disabled' : ''}>${esc(t('tx.next'))} ›</button>`;
        pager.querySelector('[data-pg="prev"]').onclick = () => {
          if (TX_PAGE[pageKey] > 0) { TX_PAGE[pageKey]--; paint(records, false); }
        };
        pager.querySelector('[data-pg="next"]').onclick = () => {
          if (TX_PAGE[pageKey] < totalPages - 1) { TX_PAGE[pageKey]++; paint(records, false); }
        };
        host.parentElement.appendChild(pager);
      }
    }

    /* 翻页 / 重绘后补算金额（2026-12-12 修 bug）。
     * ⚠ paint 会把 host.innerHTML 整个换掉，之前 enrich 补好的
     *   hacds 数量随之丢失，翻到第 2 页就退回「1 HACD」。
     *   所以补算必须挂在 paint 内部，跟着每次重绘走。
     *   分数已缓存在主进程内存，重复调用只是查表，没有额外开销。 */
    if (scope === 'hacd' && list.length) {
      enrichHacdAmounts(host, list).catch(() => {});
    }

  };

  try {
    /* 查交易历史：优先索引器（毫秒级），不可用才回退本地扫链（2026-12-12）。
       索引器有数据时**完全不触发扫链**，界面立刻出来。 */
    const cached = await window.api.txList({
      address: S.addr, contract: S.cfg.contract, limit: 200,
      /* ⚠ 传 scope（swap/hacd/all），不是 dataScope（mine/pool）（2026-12-12）。
       *   dataScope 只决定「要不要解锁」和「mine 标记怎么显示」，
       *   主进程用它去 SCOPE_TO_KINDS 查不到东西，会退化成返全部记录。
       *
       *   indexer 也不传：让主进程自己优先探本地 127.0.0.1:8124。
       *   传远程地址会让它跳过本地探测（而远程没有 /txlist 接口）。 */
      scope,
      /* ⚠ dataScope 也要传（2026-12-12）：
         'pool' = 公共流水（全体用户与合约的交互，不过滤地址）
         其它  = 我的流水（按地址过滤，避免串入别人的记录） */
      dataScope,
    });
    const recs0 = (cached && cached.ok && cached.data && cached.data.records) || [];
    /* 有缓存就**立即画**，不等扫描（2026-12-10）。
     * 2000 块窗口冷启动要 3 分钟，不能让界面一直转「正在扫描…」。 */
    const fromIndexer = (cached && cached.source === 'indexer');

    if (recs0.length) {
      paint(recs0, false);   // 内部会补 hacds 金额
      if (scope === 'swap') render24hSummary(host, recs0);
    } else {
      paint(recs0, true);   // 真没缓存才显示扫描中
    }

    /* 索引器命中 → 数据已经是全量历史，不必再扫链。
       只有回退到本地缓存时，才需要后台扫链补数据。 */
    if (fromIndexer) return;

    /* 扫描进度提示：后台扫描期间在列表底部显示一行小字，
       不遮挡已有内容。 */
    const showProgress = (txt) => {
      let el = host.parentElement && host.parentElement.querySelector('.tx-progress');
      if (!el && host.parentElement) {
        el = document.createElement('div');
        el.className = 'tx-progress';
        host.parentElement.appendChild(el);
      }
      if (el) el.textContent = txt;
    };
    const clearProgress = () => {
      const el = host.parentElement && host.parentElement.querySelector('.tx-progress');
      if (el) el.remove();
    };
    if (recs0.length) showProgress(t('tx.syncBg'));

    /* 后台增量扫描，完成后重画。
     * ⚠ 不要在这里写死 window（2026-12-10）。
     *   原来固定传 5000，覆盖了后端按 scope 定的默认值
     *   （pool=600 / mine=3000），导致 pool 模式每次都扫 5000 块 ——
     *   碰上密集区（每块 100+ 笔）要几分钟，中途还可能超时失败，
     *   lastHeight 推不动，用户看到的就是"记录一直不全"。
     *   现在不传，让后端自己决定。 */
    const r = await window.api.txSync({
      node: S.cfg.node, address: S.addr, contract: S.cfg.contract,
      /* ⚠ 这里传 scope（swap/hacd/all），不是 dataScope（2026-12-12）。
         原来传 dataScope（'mine'/'pool'），txhistory.js 拿它当分类过滤条件，
         认不出来就不过滤 —— 首页「最近活动」于是混进全网记录。 */
      scope,
      dataScope,
    });
    clearProgress();
    if (r && r.ok && r.data) {
      /* ⚠ 扫描返回的数据要再校验一次（2026-12-10）。
         实测偶发：sync 说 ok，但 data.records 是空的 ——
         因为主进程的 list() 里 contract 校验可能不匹配（比如 cfg 刚改过）。
         这时重读一次缓存，避免界面停在「暂无记录」。 */
      let recs = r.data.records || [];
      if (!recs.length) {
        const again = await window.api.txList({
          address: S.addr, contract: S.cfg.contract, limit: 200, scope, dataScope,
        });
        recs = (again && again.ok && again.data && again.data.records) || [];
        if (recs.length) console.warn('[tx] sync 返回空但缓存有数据，已从缓存重读');
      }
      paint(recs, false);   // 内部会补 hacds 金额
      // 交易页显示 24 小时汇总（2026-12-10，放在列表上方）
      if (scope === 'swap') render24hSummary(host, recs);
    }
  } catch (e) {
    console.warn('[tx] 加载异常:', e && e.message);
    const pg = host.parentElement && host.parentElement.querySelector('.tx-progress');
    if (pg) pg.remove();
    if (!host.innerHTML.trim()) {
      host.innerHTML = `<div class="muted">${t('tx.loadFail')}</div>`;
    }
  }
}

/**
 * 交易详情弹窗（2026-12-10）。
 * 用户反馈「交易内容应该能点开查看详细内容」——一条记录里能拿到的都列出来。
 */
function showTxModal(r) {
  const body = document.getElementById('txModalBody');
  const modal = document.getElementById('txModal');
  if (!body || !modal) return;

  const m = TX_META[r.kind] || TX_META.other;
  /* 2026-12-19：详情改成「区块浏览器」风格（参考截图）。
     左侧彩色类型徽标 + 大金额；下面是被描边卡片包起来的字段表，
     地址/哈希带复制按钮，方便核对与分享。 */
  // 表格行：label + 值（值可带复制按钮）。vHtml 是已转义的 HTML。
  const rowH = (k, vHtml) => (vHtml == null || vHtml === '')
    ? '' : `<div class="txd-row"><span class="txd-k">${esc(k)}</span><span class="txd-v">${vHtml}</span></div>`;
  const txt = (s) => esc(s == null ? '' : String(s));
  const copyable = (s) => {
    const v = String(s == null ? '' : s);
    if (!v) return '';
    return `<span class="txd-copyable"><span class="txd-code">${esc(v)}</span>${copyBtn(v)}</span>`;
  };

  const d = r.ts ? new Date(Number(r.ts) * 1000) : null;
  const timeStr = d ? d.toLocaleString() : '';

  // 金额（含双向 amountOut），复用列表的格式化逻辑
  let amt = fmtTxAmount(r.amount, r.unit, r.isZhu);
  if (r.amountOut != null && r.amountOut !== '') {
    amt = fmtTxAmount(r.amount, r.unit, r.isZhu) + ' → ' +
          fmtTxAmount(r.amountOut, r.unitOut, r.isZhu);
  }

  const rows = [
    rowH(t('tx.dType'), `<span class="txd-badge ${m.cls}">${m.icon} ${txt(t(m.key))}</span>`),
    r.fn ? rowH(t('tx.dFn'), copyable(r.fn)) : '',
    amt ? rowH(t('tx.dAmount'), `<span class="txd-amt mono">${txt(amt)}</span>`) : '',
    (r.names && r.names.length) ? rowH(t('tx.dNames'), txt(r.names.join(', '))) : '',
    r.dir ? rowH(t('tx.dDir'), txt(r.dir === 'in' ? t('tx.dirIn') : t('tx.dirOut'))) : '',
    r.counterparty ? rowH(t('tx.dCounter'), copyable(r.counterparty)) : '',
    r.actor ? rowH(t('tx.dActor'), copyable(r.actor)) : '',
    fmtTxFee(r.feeParsed) ? rowH(t('tx.dFee'), txt(fmtTxFee(r.feeParsed))) : '',
    r.height ? rowH(t('tx.dHeight'), `<span class="mono">${esc(String(r.height))}</span>`) : '',
    timeStr ? rowH(t('tx.dTime'), txt(timeStr)) : '',
    r.hash ? rowH(t('tx.dHash'), copyable(r.hash)) : '',
    (r.params && r.params.length) ? rowH(t('tx.dParams'), copyable(r.params.join(', '))) : '',
  ].filter(Boolean).join('');

  body.innerHTML =
    `<div class="txd">
      <div class="txd-head">
        <span class="txd-ico ${m.cls}">${m.icon}</span>
        <div class="txd-head-main">
          <div class="txd-title">${txt(t(m.key))}</div>
          ${amt ? `<div class="txd-amt-big mono">${txt(amt)}</div>` : ''}
        </div>
        <div class="txd-time">${txt(timeStr)}</div>
      </div>
      <div class="txd-rows">${rows}</div>
    </div>`;
  modal.hidden = false;
}

/* ============================================================================
   交易页（2026-12-10）
   ----------------------------------------------------------------------------
   把「兑换」和「流动性」合成一页，用分段控件切换。
   两者是同一件事的两面：换币和提供换币的池子。
   ============================================================================ */
function renderTradePage(host) {
  if (S.tradeSeg !== 'lp') S.tradeSeg = 'swap';

  const seg = document.createElement('div');
  seg.className = 'seg';
  seg.innerHTML = `
    <button data-seg="swap" class="${S.tradeSeg === 'swap' ? 'on' : ''}">${t('tab.swap')}</button>
    <button data-seg="lp"   class="${S.tradeSeg === 'lp'   ? 'on' : ''}">${t('tab.lp')}</button>`;
  seg.querySelectorAll('[data-seg]').forEach(b => {
    b.onclick = () => { S.tradeSeg = b.dataset.seg; renderPanels(); };
  });
  host.appendChild(seg);

  const body = document.createElement('div');
  host.appendChild(body);
  if (S.tradeSeg === 'lp') renderLpPage(body);
  else renderSwapPage(body);

  // 流动性池交易历史（2026-12-10）—— 兑换/加池/撤池/领奖励的流水
  const hist = document.createElement('div');
  hist.className = 'card';
  hist.style.marginTop = 'var(--sp-3)';
  /* 24 小时汇总放在**列表上方**（2026-12-10 用户要求）：
     先看总量再看明细，比滚到底部才看到统计更符合阅读习惯。 */
  hist.innerHTML = `<div class="card-hd">${t('tx.poolTitle')}</div>
                    <div class="tx-24h-slot"></div>
                    <div class="tx-list" id="tradeTxList"><div class="muted">${t('tx.scanning')}</div></div>`;
  host.appendChild(hist);
  // 交易页展示「全体用户与合约」的交互流水
  renderTxList(hist.querySelector('#tradeTxList'), { limit: 200, scope: 'swap', data: 'pool', pageKey: 'trade' });
}

function opCard(op) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.opCard = op.id;
  card.innerHTML = `<h3>${t(op.titleKey)}</h3><p class="desc">${t(op.descKey)}</p>`
    + (op.ammV3000 ? `<p class="hint" style="color:var(--warn,#d08770)">${t('amm.v3000only')}</p>` : '');
  const grid = document.createElement('div'); grid.className = 'grid';
  (op.fields || []).forEach(f => grid.appendChild(fieldEl(f)));
  card.appendChild(grid);

  // AMM 报价区
  if (op.quote) {
    const q = document.createElement('div'); q.className = 'readout'; q.hidden = true;
    q.dataset.quoteFor = op.id; card.appendChild(q);
    const rerender = () => quoteUpdate(op, card);
    card.querySelectorAll('input[data-fname]').forEach(i => i.addEventListener('input', rerender));
  }
  // 加流动性：两侧联动（改一侧自动配平另一侧），见 liquidityAuto
  if (op.liquidityHint) {
    const l = document.createElement('div'); l.className = 'readout';
    l.dataset.liqFor = op.id; card.appendChild(l);
    const rl = () => liquidityAuto(op, card);
    card.querySelectorAll('input[data-fname]').forEach(i => i.addEventListener('input', rl));
  }
  // 借贷页：实时显示「可借上限 / 需抵押」双向换算（合约 coll_to_hac 口径）
  if (op.loanHint) {
    const h = document.createElement('div'); h.className = 'readout';
    h.dataset.loanFor = op.id; card.appendChild(h);
    const re = () => loanHintUpdate(op, card);
    card.querySelectorAll('input[data-fname]').forEach(i => i.addEventListener('input', re));
  }

  const adv = document.createElement('details'); adv.className = 'adv';
  adv.innerHTML = `<summary>${t('adv.title')}</summary>`;
  const g2 = document.createElement('div'); g2.className = 'grid';
  g2.appendChild(fieldEl({ name:'__fee', labelKey:'f.feeAdv', hintKey:'f.feeAdvHint' }));
  g2.appendChild(fieldEl({ name:'__gas', labelKey:'f.gasMax' }));
  adv.appendChild(g2); card.appendChild(adv);

  // HACD 转账：把「高级选项」的手续费预填为 0.0002 × 颗数（用户手改后不再覆盖；清空则走自动估算）
  if (op.kind === 'hacdTransfer') {
    const nmEl = card.querySelector('input[data-fname="names"]');
    const feeEl = card.querySelector('input[data-fname="__fee"]');
    if (nmEl && feeEl) {
      let touched = false;
      feeEl.addEventListener('input', () => { touched = true; });
      const refresh = () => {
        const c = String(nmEl.value || '').split(/[\s,]+/).map(x => x.trim()).filter(Boolean).length;
        if (!touched) feeEl.value = c ? defHacdFee(c) : '';
      };
      nmEl.addEventListener('input', refresh);
      refresh();
    }
  }

  const row = document.createElement('div'); row.className = 'row';
  const btn = document.createElement('button'); btn.className = 'primary'; btn.textContent = t('btn.genTx2');
  btn.onclick = () => buildOp(op, card, btn);
  row.appendChild(btn);
  // “加入组合”：把当前填写内容转成 combo 动作，暂存到 S.combo（原子交易页使用）
  const addb = document.createElement('button'); addb.className = 'ghost'; addb.textContent = t('combo.addBtn');
  // ⚠ 必须包 try：buildCallParams 对非法 address 会抛异常（防参数注入），
  //   这里不接就会变成未捕获异常，用户点「加入组合」后毫无反应。
  addb.onclick = () => {
    try { if (addToCombo(op, card)) log(t('combo.added'), 'ok'); }
    catch (e) { log(e && e.message ? e.message : String(e), 'err'); }
  };
  row.appendChild(addb);
  card.appendChild(row);
  if (op.quote) quoteUpdate(op, card);
  if (op.loanHint) loanHintUpdate(op, card);
  if (op.liquidityHint) liquidityUpdate(op, card);
  return card;
}

// ===================== 借贷实时提示（LTV 双向换算） =====================
// 合约口径（HacdsDeFi.fitsh）：
//   coll_to_hac(coll) = coll × amm:hac / amm:ds      // hacds 抵押 → HAC 价值
//   loan_borrow 放行条件：(debt + hac_amt) × COLL_RATIO(2) ≤ coll_hac
// 因此：
//   可借上限 = coll_hac / 2 − debt
//   所需抵押 = (debt + 借款) × 2 × amm:ds / amm:hac
// 注意 COLL_RATIO 是合约常量（当前 = 2）。
const COLL_RATIO = 2;
async function loanHintUpdate(op, card) {
  const box = card.querySelector('[data-loan-for="' + op.id + '"]');
  if (!box) return;
  box.hidden = false;
  readCfgFromUI();
  if (!S.addr) { box.textContent = t('loan.locked'); return; }
  const me = S.addr;
  const call = async (fn, params) => {
    const r = await window.api.contractCall({
      node: S.cfg.node, contract: S.cfg.contract, fn, caller: me, params });
    return (r.ok && r.data) ? Number(r.data.ret_val) : null;
  };
  const [ph, pd, debt, coll] = await Promise.all([
    call('amm_reserves'), call('amm_reserve_ds'),
    call('loan_debt_of', `${me}:address`), call('loan_coll_of', `${me}:address`),
  ]);
  if (ph == null || pd == null || debt == null || coll == null) { box.textContent = t('ov.loading'); return; }
  if (pd === 0) { box.innerHTML = '<span class="warn">' + t('loan.noPool') + '</span>'; return; }

  const collHac = Math.floor(coll * ph / pd);        // 抵押的 HAC 价值（zhu）
  const maxBorrow = Math.max(0, Math.floor(collHac / COLL_RATIO) - debt);  // 可借上限（zhu）
  const v = collectFields(card);
  const lines = [];

  if (op.id === 'borrow') {
    // 用户填 HAC → 需抵押多少 hacds
    const z = hacInputToZhu(v.hac);
    const hacZ = z == null ? 0 : Number(z);
    const needCollHac = (debt + hacZ) * COLL_RATIO;                 // 需要的抵押 HAC 价值
    const needCollDs = ph === 0 ? null : Math.ceil(needCollHac * pd / ph);  // → hacds atoms
    lines.push(t('loan.maxBorrow', { a: hacOf(maxBorrow), b: hacOf(debt) }));
    lines.push(t('loan.haveColl', { a: rawHacds(coll, true), b: hacOf(collHac) }));
    if (hacZ > 0) {
      const okNow = hacZ <= maxBorrow;
      lines.push((okNow ? '<span class="ok">✔ </span>' : '<span class="err">✘ </span>')
        + t('loan.needCollFor', { a: rawHacds(needCollDs, true), b: hacOf(needCollHac) }));
      if (!okNow) lines.push('<span class="err">' + t('loan.exceed', { a: hacOf(maxBorrow) }) + '</span>');
    }
  } else {
    // 追加抵押：显示「这笔抵押能多借多少 / 追加后总可借」
    const addDs = Number(v.ds_amt || 0);
    const addHac = ph === 0 ? 0 : Math.floor(addDs * ph / pd);
    const newColl = coll + addDs;
    const newCollHac = ph === 0 ? 0 : Math.floor(newColl * ph / pd);
    const newMax = Math.max(0, Math.floor(newCollHac / COLL_RATIO) - debt);
    lines.push(t('loan.haveColl', { a: rawHacds(coll, true), b: hacOf(collHac) }));
    if (addDs > 0) {
      lines.push(t('loan.addGives', { a: hacOf(addHac), b: hacOf(newMax) }));
    }
    lines.push(t('loan.maxBorrow', { a: hacOf(maxBorrow), b: hacOf(debt) }));
  }
  box.innerHTML = lines.join('\n');
}

// HACD 转账默认手续费 = 0.0002 HAC × 颗数（仅作输入框默认值；留空则按节点费率自动估算）
function defHacdFee(n) {
  const c = Math.max(1, Number(n) || 1);
  return (0.0002 * c).toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

// ===================== 加流动性：两侧联动 =====================
// 合约 add_liquidity 的关键规则（HacdsDeFi.fitsh）：
//   非首注  share = min( lpttot×hac_amt/ph , lpttot×ds_amt/pd )
//   两腿比例不匹配时取小的那侧算份额，多注的那侧白送进池子。
//   首注    share = isqrt(hac_amt × ds_amt)
// 所以界面要让两侧保持池内比例：改一侧，自动把另一侧配平（下取整）。
let _loanProto = null;   // 最近一次协议状态数据（借贷常驻卡与联动共用）
let _liqBusy = false;    // 防止「自动填另一侧」触发第二轮联动
const ATOMS_PER = 100000000n;

// BigInt 安全解析
function bnOf(x) {
  const s = String(x == null ? '' : x).trim();
  if (!/^\d+$/.test(s)) return null;
  try { return BigInt(s); } catch (e) { return null; }
}
// zhu → HAC 字符串（8 位小数，去尾零）
function zhuToHacStr(z) {
  const whole = z / ATOMS_PER, frac = z % ATOMS_PER;
  let out = whole.toString();
  if (frac > 0n) out += '.' + frac.toString().padStart(8, '0').replace(/0+$/, '');
  return out;
}
// 千分位
function thou(v) { return v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
// 整数平方根（与合约 isqrt 同法：Newton 迭代）
function isqrtBig(n) {
  if (n < 2n) return n < 0n ? 0n : n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}

function liquidityAuto(op, card) {
  const hEl = card.querySelector('input[data-fname="hac_amt"]');
  const dEl = card.querySelector('input[data-fname="ds_amt"]');
  if (!hEl || !dEl || _liqBusy) return;
  const active = document.activeElement;
  const ph = _loanProto ? bnOf(_loanProto.poolHac) : null;
  const pd = _loanProto ? bnOf(_loanProto.poolDs) : null;
  const hasPool = ph != null && pd != null && ph > 0n && pd > 0n;

  if (hasPool) {
    if (active === hEl) {
      const hz = hacInputToZhu(hEl.value);        // HAC → zhu
      const h = hz == null ? null : bnOf(hz);
      if (h != null && h > 0n) {
        _liqBusy = true;
        dEl.value = (h * pd / ph).toString();     // zhu × pd / ph → atoms（下取整）
        _liqBusy = false;
      }
    } else if (active === dEl) {
      const d = bnOf(dEl.value);
      if (d != null && d > 0n) {
        _liqBusy = true;
        hEl.value = zhuToHacStr(d * ph / pd);     // atoms × ph / pd → zhu → HAC
        _liqBusy = false;
      }
    }
  }
  liquidityUpdate(op, card);
}

async function liquidityUpdate(op, card) {
  const box = card.querySelector('[data-liq-for="' + op.id + '"]');
  if (!box) return;
  box.hidden = false;
  readCfgFromUI();
  if (!S.addr) { box.textContent = t('loan.locked'); return; }
  const d = _loanProto;
  if (!d || d.poolHac == null) { box.textContent = t('ov.loading'); return; }

  const phS = bnOf(d.poolHac), pdS = bnOf(d.poolDs);
  const ph = phS == null || phS === 0n ? null : phS;
  const pd = pdS == null || pdS === 0n ? null : pdS;
  const v = collectFields(card);
  const hz = hacInputToZhu(v.hac_amt);            // HAC → zhu
  const h = hz == null ? null : bnOf(hz);
  const ds = bnOf(v.ds_amt);
  const lines = [];

  if (ph == null || pd == null) {
    // 首注：没有池内比例可对齐
    lines.push(t('liq.first'));
    if (h != null && h > 0n && ds != null && ds > 0n) {
      lines.push(t('liq.shares', { a: thou(isqrtBig(h * ds)) }));
    }
  } else {
    lines.push(t('liq.ratio', { h: hacOf(d.poolHac), d: rawHacds(d.poolDs, true) }));
    if (h != null && h > 0n && ds != null && ds > 0n) {
      // 按合约复刻份额：min(lpttot×hac/ph, lpttot×ds/pd)
      const lpttot = bnOf(d.lpTotal) || 0n;
      const s1 = lpttot * h / ph;
      const s2 = lpttot * ds / pd;
      const share = s1 < s2 ? s1 : s2;
      lines.push(t('liq.shares', { a: thou(share) }));
      // 只有「多出的量 > 1 个单位」才算真不匹配：下取整必然产生 1 单位差额，
      // 那不是用户填错，是算法取整，不该告警。
      const needDs = h * pd / ph;
      const needZhu = ds * ph / pd;
      const excessDs = ds - needDs;      // >0 表示 hacds 腿填多了
      const excessZhu = h - needZhu;     // >0 表示 HAC 腿填多了
      if (excessDs > 1n) {
        lines.push('<span class="warn">' + t('liq.imbalance', { side: 'hacds' }) + '</span>');
        lines.push(t('liq.suggestDs', { a: thou(needDs) }));
      } else if (excessZhu > 1n) {
        lines.push('<span class="warn">' + t('liq.imbalance', { side: 'HAC' }) + '</span>');
        lines.push(t('liq.suggestHac', { a: zhuToHacStr(needZhu) }));
      }
    } else if (h != null && h > 0n) {
      lines.push(t('liq.pendingDs', { a: thou(h * pd / ph) }));
    } else if (ds != null && ds > 0n) {
      lines.push(t('liq.pendingHac', { a: zhuToHacStr(ds * ph / pd) }));
    }
  }
  box.innerHTML = lines.join('\n');
}

// ===================== 借贷状态常驻卡（D61） =====================
// 「借贷页操作卡下方的实时提示」只有滚动到那才看得到；这里在首页顶部（资产总览/协议状态
// 同一排）做一张常驻卡，解锁后一直可见，不必进借贷页、不必滚动。
// 口径与 loanHintUpdate 完全一致（合约 HacdsDeFi.fitsh）：
//   抵押价值 coll_to_hac(coll) = coll × amm:hac / amm:ds   （zhu）
//   可借上限 = 抵押价值 / COLL_RATIO(2) − 债务
//   抵押率   = 抵押价值 × 100 / 债务     （合约 loan_status；清算门槛 200，见 loan_liquidate）
// 数据源 = 协议状态那一次调用（不额外打链）。
// _loanProto 声明见上方「加流动性」一节（两个功能共用）。
function renderLoanStatus(p) {
  if (p) _loanProto = p;
  // 2026-12-17：首页「借贷状态」卡已并入借贷页顶部信息栏（#lnInfoGrid）。
  //   若借贷页未打开，容器不存在则只更新 _loanProto，不报错。
  const host = $('#lnInfoGrid');
  if (!host) return;
  if (!S.addr || !S.unlocked) { host.innerHTML = `<span class="muted">${t('loan.needUnlock')}</span>`; return; }
  const d = _loanProto;
  if (!d || d.debt == null) { host.innerHTML = '<span class="muted">' + t('ov.loading') + '</span>'; return; }
  const ph = Number(d.poolHac || 0), pd = Number(d.poolDs || 0);
  const debt = Number(d.debt || 0), coll = Number(d.coll || 0);
  const collHac = pd === 0 ? 0 : Math.floor(coll * ph / pd);        // 抵押的 HAC 价值（zhu）
  const maxBorrow = Math.max(0, Math.floor(collHac / COLL_RATIO) - debt);
  const rows = [
    [t('p.debt'), hacOf(debt)],
    [t('p.coll'), rawHacds(coll, true)],
    [t('p.collValue'), hacOf(collHac)],
    [t('p.rate'), debt > 0 ? (collHac * 100 / debt).toFixed(2) + '%' : '—'],
    [t('p.maxBorrow'), hacOf(maxBorrow)],
  ];
  // 清算状态（合约 loan_liquidate：debt > coll_hac / 2 ⟺ 抵押率 < 200）
  if (debt === 0) rows.push([t('p.health'), t('loan.liqNone')]);
  else if (collHac * 100 < debt * 200) rows.push([t('p.health'), '<span class="err">' + t('loan.liqRisk') + '</span>']);
  else rows.push([t('p.health'), '<span class="ok">' + t('loan.liqSafe') + '</span>']);
  host.innerHTML = rows.map(([k, v]) =>
    `<div class="proto-row"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
}

// AMM 实时报价（本地恒定乘积）
async function quoteUpdate(op, card) {
  const v = collectFields(card);
  const box = card.querySelector('[data-quote-for="' + op.id + '"]');
  if (!box) return;
  const pot = S.overview ? null : null;
  // 用协议状态里的池储备（若已加载）或实时查
  let ph = null, pd = null;
  const pr = await window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn:'amm_reserves', caller:S.addr || S.cfg.contract });
  const pdr = await window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn:'amm_reserve_ds', caller:S.addr || S.cfg.contract });
  if (pr.ok) ph = Number(pr.data.ret_val);
  if (pdr.ok) pd = Number(pdr.data.ret_val);
  box.hidden = false;
  if (ph == null || pd == null) { box.textContent = t('ov.loading'); return; }
  if (ph === 0 || pd === 0) { box.textContent = t('ov.noPool'); return; }
  // 量纲（务必分清，D37）：
  //   ph / 输入 hac_in / 输出(swapD2H)  → zhu（HAC 的 1:240 积分，÷1e8 = HAC 个数）
  //   pd / 输入 ds_in  / 输出(swapH2D)  → atoms（hacds，÷1e8 = hacds 个数）
  // ★ 输入框现在是人类单位：HAC 腿填 HAC（×1e8 转 zhu 才能参与定价），hacds 腿填 atoms。
  //   之前直接把输入当 zhu，导致「填 3」被读成 3e-8 HAC，报价恒为 0。
  const rawIn = Number((op.id === 'swapH2D' ? v.hac_in : v.ds_in) || 0);
  const inAmt = op.id === 'swapH2D' ? Math.round(rawIn * ATOMS_PER_UNIT) : rawIn;
  const feeBps = 50; // 默认 0.5%（cfg:fee 无只读接口，按默认展示）
  const net = inAmt - Math.floor(inAmt * feeBps / 10000);
  let out;
  if (op.id === 'swapH2D') out = Math.floor(pd * net / (ph + net));   // → atoms
  else out = Math.floor(ph * net / (pd + net));                       // → zhu
  const price = inAmt ? out / inAmt : 0;
  // ★ 按「输出腿的单位」换算成人类可读值。直接 toLocaleString 会把
  //   8e-9 HAC（= 0.818 zhu）这类小量截断成 "0"，让用户误以为报价失效。
  // 【单位 D55】hacds 侧一律 atoms（raw），HAC 侧一律 HAC
  const outText = op.id === 'swapH2D' ? rawHacds(out, true) : hacOf(out);
  const inText = op.id === 'swapH2D' ? hacOf(inAmt) : rawHacds(inAmt, true);
  box.innerHTML = t('amm.inTpl', { a: inText, b: outText })
    + '\n' + t('amm.quoteLine', { p: price.toExponential(4), f: (feeBps/100).toFixed(2),
        h: hacOf(ph), d: rawHacds(pd, true) });
}

/**
 * 兑换页底部的「去充值」提示。
 *
 * 为什么需要：兑换扣的是**合约内积分**（bal:hac / due），不是钱包里的链上资产。
 * 用户在还没有积分时会看到「余额不足」，却不知道该先做什么。
 * 这里给一条直达资金页的链接。
 */
function swapFundHint() {
  const c = document.createElement('div');
  c.className = 'card';
  c.innerHTML = `<p class="desc">${t('swap.needFund')}</p>
    <button class="ghost" id="goFundFromSwap">${t('swap.goFund')}</button>`;
  c.querySelector('#goFundFromSwap').onclick = () => goTab('fund');
  return c;
}

/**
 * 兑换页（网页端布局）。
 *
 * 和原实现的差别：原来是「HAC→hacds」和「hacds→HAC」两张独立卡片，
 * 用户得先判断方向再选卡。现在是一张卡 + 中间翻转箭头，符合 DEX 通行习惯。
 *
 * 左侧：兑换表单（大号输入框 / 翻转 / 最少收到 / 滑点）
 * 右侧：行情栏（汇率 / 手续费 / 价格影响 / 最少收到）+ 池子储备
 */
function renderSwapPage(host) {
  if (S.swapDir == null) S.swapDir = 0;   // 0 = HAC→hacds, 1 = hacds→HAC

  const wrap = document.createElement('div');
  wrap.className = 'grid-2';
  wrap.innerHTML = `
    <div class="card">
      <div class="card-hd">${t('swap.title')}</div>
      <div class="swap-box">
        <div class="swap-side">
          <div class="swap-label swap-label-row">
            <span>${t('swap.from')}</span>
            <span class="swap-bal">
              <span id="swBalTxt">${t('swap.balanceShort')} —</span>
              <button class="swap-max" id="swMax" type="button">${t('swap.max')}</button>
            </span>
          </div>
          <div class="swap-row">
            <input class="swap-input mono" id="swIn" type="text" placeholder="0.0" inputmode="decimal">
            <span class="swap-token" id="swFrom">HAC</span>
          </div>
        </div>
        <button class="swap-arrow" id="swFlip" title="flip">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M7 16V4m0 0L3 8m4-4l4 4M17 8v12m0 0l4-4m-4 4l-4-4"/>
          </svg>
        </button>
        <div class="swap-side">
          <div class="swap-label swap-label-row">
            <span>${t('swap.to')}</span>
            <span class="swap-bal"><span id="swBalTo">${t('swap.balanceShort')} —</span></span>
          </div>
          <div class="swap-row">
            <input class="swap-input mono" id="swOut" type="text" placeholder="0.0" readonly>
            <span class="swap-token" id="swTo">hacds</span>
          </div>
        </div>
      </div>

      <div class="swap-meta">
        <span>${t('swap.minOut')}</span>
        <input class="meta-input mono" id="swMinOut" type="text" value="0" style="width:150px">
      </div>
      <div class="swap-meta">
        <span>${t('swap.slippage')}</span>
        <span class="mono" id="swSlip">0.50%</span>
      </div>

      <button class="btn-primary" id="swDo" style="width:100%;margin-top:var(--sp-5)">${t('swap.do')}</button>
      <p class="hint" style="margin-top:var(--sp-3);font-size:var(--fs-sm);color:var(--text-faint)">${t('swap.needFund')}</p>
      <button class="btn-ghost" id="swGoFund" style="width:100%;margin-top:var(--sp-2)">${t('swap.goFund')}</button>
    </div>

    <div class="card">
      <div class="card-hd">${t('swap.info')}</div>
      <div class="info-rows">
        <div class="info-row"><span>${t('swap.rate')}</span><span class="mono" id="swRate">—</span></div>
        <div class="info-row"><span>${t('swap.fee')}</span><span class="mono">0.50%</span></div>
        <div class="info-row"><span>${t('swap.impact')}</span><span class="mono" id="swImpact">—</span></div>
        <div class="info-row"><span>${t('swap.minReceived')}</span><span class="mono" id="swMin">—</span></div>
      </div>
      <div class="proto-strip" style="margin-top:var(--sp-5)">
        <div class="proto-item"><span class="pk">${t('swap.poolHac')}</span><span class="pv" id="swPH">—</span></div>
        <div class="proto-item"><span class="pk">${t('swap.poolDs')}</span><span class="pv" id="swPD">—</span></div>
      </div>
    </div>`;
  host.appendChild(wrap);

  const $ = sel => wrap.querySelector(sel);
  let poolHac = null, poolDs = null;

  // 切方向
  const syncDir = () => {
    $('#swFrom').textContent = S.swapDir === 0 ? 'HAC' : 'hacds';
    $('#swTo').textContent   = S.swapDir === 0 ? 'hacds' : 'HAC';
    $('#swIn').value = '';
    $('#swOut').value = '';
    renderSwapBalance();
    recalc();
  };

  /* 可用余额 + 「最大」按钮（2026-12-20）。
     兑换扣的是**合约内积分**：HAC 侧 = bal:hac（S.overview.hacPoints），
     hacds 侧 = due（S.overview.due）。这两个数来自 assetOverview。
     两侧都要显示（2026-12-20 用户反馈：只做了「支付」一侧）：
       #swBalTxt —— 支付侧（可输入方向，带「最大」按钮）
       #swBalTo  —— 获得侧（只读展示该资产余额，不填输入框）
     没解锁 / 没拉到数据就显示 —，按钮也不做无效填充。
     注意 hacds 是 decimal=0 的整数，最大只能填整数部分（向下取整）；HAC 留 8 位小数。 */
  const balOf = (dir) => {
    const d = S.overview;
    if (!S.unlocked || !d) return null;
    if (dir === 0) return d.hacPoints == null ? null : Number(d.hacPoints) / ATOMS_PER_UNIT; // zhu → HAC
    return d.due == null ? null : Number(d.due);                                              // atoms = 个数
  };
  const availOf = () => balOf(S.swapDir);
  const balTextOf = (dir) => {
    const v = balOf(dir);
    if (v == null) return t('swap.balanceShort') + ' —';
    return t('swap.balanceShort') + ' ' + (dir === 0
      ? fmt(v, 4) + ' HAC'
      : rawHacds(Math.floor(v), true));
  };
  function renderSwapBalance() {
    const el = $('#swBalTxt');
    if (el) {
      const v = availOf();
      const btn = $('#swMax');
      el.textContent = balTextOf(S.swapDir);
      if (btn) btn.disabled = (v == null);
    }
    const toEl = $('#swBalTo');
    if (toEl) toEl.textContent = balTextOf(S.swapDir === 0 ? 1 : 0);
  }

  // 实时报价
  const recalc = () => {
    const raw = Number($('#swIn').value || 0);
    if (!raw || !poolHac || !poolDs) {
      $('#swOut').value = '';
      $('#swRate').textContent = '—';
      $('#swImpact').textContent = '—';
      $('#swMin').textContent = '—';
      return;
    }
    // 单位：HAC 腿输入 HAC，×1e8 → zhu；hacds 腿输入 atoms
    const inAmt = S.swapDir === 0 ? Math.round(raw * ATOMS_PER_UNIT) : raw;
    const feeBps = 50;
    const net = inAmt - Math.floor(inAmt * feeBps / 10000);
    const out = S.swapDir === 0
      ? Math.floor(poolDs * net / (poolHac + net))    // → atoms
      : Math.floor(poolHac * net / (poolDs + net));   // → zhu
    const spot = S.swapDir === 0 ? poolDs / poolHac : poolHac / poolDs;
    const exec = inAmt ? out / inAmt : 0;
    const impact = inAmt ? Math.abs(exec / spot - 1) * 100 : 0;

    $('#swOut').value = S.swapDir === 0 ? rawHacds(out, false) : hacOf(out);
    $('#swRate').textContent = S.swapDir === 0
      ? (poolDs / poolHac).toFixed(6) + ' hacds/HAC'
      : (poolHac / poolDs).toFixed(6) + ' HAC/hacds';
    $('#swImpact').textContent = impact.toFixed(3) + '%';
    $('#swImpact').style.color = impact > 5 ? 'var(--red)'
                               : impact > 1 ? 'var(--amber)' : 'var(--text)';
    $('#swMin').textContent = S.swapDir === 0 ? rawHacds(out, true) : hacOf(out);
    // 自动填最少收到（0.5% 滑点保护）
    $('#swMinOut').value = String(Math.floor(out * 0.995));
  };

  // 拉池子储备
  (async () => {
    const [r1, r2] = await Promise.all([
      window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'amm_reserves', caller: S.addr || S.cfg.contract }),
      window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'amm_reserve_ds', caller: S.addr || S.cfg.contract }),
    ]);
    if (r1.ok) poolHac = Number(r1.data.ret_val);
    if (r2.ok) poolDs = Number(r2.data.ret_val);
    if (poolHac != null) $('#swPH').textContent = hacOf(poolHac);
    if (poolDs != null) $('#swPD').textContent = rawHacds(poolDs, true);
    recalc();
  })();

  $('#swIn').addEventListener('input', recalc);
  $('#swFlip').onclick = () => { S.swapDir = S.swapDir === 0 ? 1 : 0; syncDir(); };
  $('#swMax').onclick = () => {
    const v = availOf();
    if (v == null) return;
    // HAC 保留 8 位小数（zhu 精度）；hacds 是 decimal=0 整数，向下取整
    const txt = S.swapDir === 0
      ? (v > 0 ? v.toFixed(8).replace(/\.?0+$/, '') : '0')
      : String(Math.floor(v));
    $('#swIn').value = txt;
    recalc();
  };
  $('#swGoFund').onclick = () => goTab('fund');

  // 执行兑换
  $('#swDo').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const raw = $('#swIn').value.trim();
    if (!raw || Number(raw) <= 0) return log(t('swap.needAmt'), 'warn');
    const minOut = $('#swMinOut').value.trim() || '0';
    const btn = $('#swDo');
    btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const dl = await deadlineBlock();
      const fn = S.swapDir === 0 ? 'swap_hac_to_ds' : 'swap_ds_to_hac';
      const params = S.swapDir === 0
        ? `${Math.round(Number(raw) * ATOMS_PER_UNIT)}:u128,${minOut}:u128,${dl}:u128`
        : `${raw}:u128,${minOut}:u128,${dl}:u128`;
      log(t('r.buildingCall', { fn, ps: params }));
      const res = await window.api.buildTx({
        mode: 'call',
        args: [S.addr, '0', S.cfg.contract, fn, params],
        keyPath: S.keyPath, fee: null, gasMax: null,
        node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res;
      showPreview(res);
      log(t('common.signed', { n: res.signedBytes || res.txbytes }), 'ok');
    } catch (e) {
      logErr(t('common.buildFail'), e);
    } finally {
      btn.disabled = false; btn.textContent = t('swap.do');
    }
  };

  syncDir();

  // 余额是异步来的（S.overview 可能在打开页面后才到）：到了就刷新显示
  if (S.unlocked && S.overview) renderSwapBalance();
  else if (S.unlocked) {
    window.api.assetOverview({ node: S.cfg.node, contract: S.cfg.contract, address: S.addr })
      .then(r => {
        if (r && r.ok) {
          S.overview = r.data;
          if (document.querySelector('#swBalTxt')) renderSwapBalance();
        }
      }).catch(() => {});
  }
}

/**
 * 流动性页（网页端布局）。
 *
 * 左：加池（含两侧联动与份额预估）
 * 右：我的仓位（份额/待领）+ 领取奖励 + 撤池
 *
 * 把「我的仓位」和「撤池」放在同一栏，因为撤池要用份额数据，
 * 分开会让用户来回对照。
 */
function renderLpPage(host) {
  const wrap = document.createElement('div');
  wrap.className = 'grid-2';
  wrap.innerHTML = `
    <div class="card" id="lpAddCard">
      <div class="card-hd">${t('lp.addTitle')}</div>
      <label class="field-label">${t('lp.hacAmount')}</label>
      <input class="field-input mono" id="lpHac" type="text" placeholder="0.0" inputmode="decimal">
      <label class="field-label" style="margin-top:var(--sp-4)">${t('lp.dsAmount')}</label>
      <input class="field-input mono" id="lpDs" type="text" placeholder="0.0" inputmode="decimal">
      <div class="swap-meta" style="margin-top:var(--sp-3)">
        <span>${t('lp.minShare')}</span>
        <input class="meta-input mono" id="lpMinShare" type="text" value="0" style="width:140px">
      </div>
      <div id="lpHint" class="readout" style="margin-top:var(--sp-3);font-size:var(--fs-sm);color:var(--text-dim);white-space:pre-wrap"></div>
      <button class="btn-primary" id="lpDoAdd" style="width:100%;margin-top:var(--sp-4)">${t('lp.doAdd')}</button>
    </div>

    <div class="card">
      <div class="card-hd">${t('lp.myPos')}</div>
      <div class="info-rows">
        <div class="info-row"><span>${t('lp.myShares')}</span><span class="mono" id="lpShares">—</span></div>
        <div class="info-row"><span>${t('lp.pendingHac')}</span><span class="mono" id="lpPendHac">—</span></div>
        <div class="info-row"><span>${t('lp.pendingDs')}</span><span class="mono" id="lpPendDs">—</span></div>
      </div>
      <button class="btn-ghost" id="lpHarvest" style="width:100%;margin-top:var(--sp-4)">${t('lp.doHarvest')}</button>

      <div class="card-hd" style="margin-top:var(--sp-6)">${t('lp.rmTitle')}</div>
      <label class="field-label">${t('lp.shareBurn')}</label>
      <input class="field-input mono" id="rmShare" type="text" placeholder="0" inputmode="decimal">
      <div class="grid-2" style="margin-top:var(--sp-3);gap:var(--sp-2)">
        <div>
          <label class="field-label">${t('lp.minHacOut')}</label>
          <input class="field-input mono" id="rmMinHac" type="text" value="0">
        </div>
        <div>
          <label class="field-label">${t('lp.minDsOut')}</label>
          <input class="field-input mono" id="rmMinDs" type="text" value="0">
        </div>
      </div>
      <button class="btn-ghost" id="lpDoRm" style="width:100%;margin-top:var(--sp-4)">${t('lp.doRm')}</button>
    </div>`;
  host.appendChild(wrap);

  const $ = sel => wrap.querySelector(sel);
  let poolHac = null, poolDs = null, lpTotal = null;

  // 拉池子与我的仓位
  (async () => {
    const [r1, r2, r3] = await Promise.all([
      window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'amm_reserves', caller: S.addr || S.cfg.contract }),
      window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'amm_reserve_ds', caller: S.addr || S.cfg.contract }),
      window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'lp_total', caller: S.addr || S.cfg.contract }),
    ]);
    if (r1.ok) poolHac = Number(r1.data.ret_val);
    if (r2.ok) poolDs = Number(r2.data.ret_val);
    if (r3.ok) lpTotal = Number(r3.data.ret_val);
    if (S.addr) {
      const [u1, u2, u3] = await Promise.all([
        window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'lp_share_of', caller: S.addr, params: `${S.addr}:address` }),
        window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'lp_pending_hac', caller: S.addr, params: `${S.addr}:address` }),
        window.api.contractCall({ node: S.cfg.node, contract: S.cfg.contract, fn: 'lp_pending_ds', caller: S.addr, params: `${S.addr}:address` }),
      ]);
      if (u1.ok) $('#lpShares').textContent = thou(Number(u1.data.ret_val));
      if (u2.ok) $('#lpPendHac').textContent = hacOf(Number(u2.data.ret_val));
      if (u3.ok) $('#lpPendDs').textContent = rawHacds(Number(u3.data.ret_val), true);
    }
  })();

  // 两侧联动：改一侧自动配平另一侧
  const sync = src => {
    if (!poolHac || !poolDs) return;
    if (src === 'hac') {
      const h = Number($('#lpHac').value || 0);
      if (h > 0) $('#lpDs').value = String(Math.floor(h * ATOMS_PER_UNIT * poolDs / poolHac));
    } else {
      const d = Number($('#lpDs').value || 0);
      if (d > 0) $('#lpHac').value = String((d * poolHac / poolDs) / ATOMS_PER_UNIT);
    }
    hint();
  };

  const hint = () => {
    const el = $('#lpHint');
    if (!poolHac || !poolDs) { el.textContent = t('lp.first'); return; }
    el.textContent = t('lp.ratio', { h: hacOf(poolHac), d: rawHacds(poolDs, true) });
  };

  $('#lpHac').addEventListener('input', () => sync('hac'));
  $('#lpDs').addEventListener('input', () => sync('ds'));

  // 加池
  $('#lpDoAdd').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const h = $('#lpHac').value.trim(), d = $('#lpDs').value.trim();
    if (!h || !d) return log(t('lp.needBoth'), 'warn');
    const btn = $('#lpDoAdd'); btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const dl = await deadlineBlock();
      const params = `${Math.round(Number(h) * ATOMS_PER_UNIT)}:u128,${Math.floor(Number(d))}:u128,${$('#lpMinShare').value || 0}:u128,${dl}:u128`;
      const res = await window.api.buildTx({
        mode: 'call', args: [S.addr, '0', S.cfg.contract, 'add_liquidity', params],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
      log(t('common.signed', { n: res.signedBytes || res.txbytes }), 'ok');
    } catch (e) { logErr(t('common.buildFail'), e); }
    finally { btn.disabled = false; btn.textContent = t('lp.doAdd'); }
  };

  // 领奖励
  $('#lpHarvest').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    try {
      readCfgFromUI();
      const res = await window.api.buildTx({
        mode: 'call', args: [S.addr, '0', S.cfg.contract, 'lp_harvest', '-'],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
    } catch (e) { logErr(t('common.buildFail'), e); }
  };

  // 撤池：C-4 —— 单笔会撞 resource 上限，必须先 lp_harvest 再 remove_liquidity
  $('#lpDoRm').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const share = $('#rmShare').value.trim();
    if (!share || share === '0') return log(t('lp.needShare'), 'warn');
    const btn = $('#lpDoRm'); btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const dl = await deadlineBlock();
      // 第 1 步：先结算奖励（顺序不能反，先撤池会按减少后的份额结算）
      log(t('lp.rmStep1'));
      const h1 = await window.api.buildTx({
        mode: 'call', args: [S.addr, '0', S.cfg.contract, 'lp_harvest', '-'],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!h1.ok) throw h1;
      S.pending = h1; showPreview(h1);
      log(t('lp.rmStep1Built'), 'warn');
      // 第 2 步：撤池（记住参数，等第一笔广播后由用户再点一次）
      const params = `${Math.floor(Number(share))}:u128,${$('#rmMinHac').value || 0}:u128,${$('#rmMinDs').value || 0}:u128,${dl}:u128`;
      const h2 = await window.api.buildTx({
        mode: 'call', args: [S.addr, '0', S.cfg.contract, 'remove_liquidity', params],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!h2.ok) throw h2;
      S._pendingRemove = h2;
      log(t('lp.rmStep2Ready'), 'warn');
    } catch (e) { logErr(t('common.buildFail'), e); }
    finally { btn.disabled = false; btn.textContent = t('lp.doRm'); }
  };

  hint();
}

/**
 * 借贷页（网页端布局）。
 *
 * 左：借款 / 还款（顶部显示我的抵押、债务、健康度、可借上限）
 * 右：追加抵押
 *
 * 把健康数据搬进借款卡，是因为用户要「看着可借额度决定借多少」，
 * 分开放就得来回对照。
 */
/**
 * 借贷说明区块（2026-12-12，与网页版同步）。
 *
 * 原来的借贷页只有两栏操作卡 + 一句 loan.note，用户反馈「下面空缺很多」，
 * 而且几个关键约束完全没写：
 *   · 只有还清才解锁抵押（部分还款一点都不退）
 *   · 还款扣的是合约内 HAC 积分，不是钱包余额
 *   · 坏账由谁承担
 *   · 估值价格怎么来的（EMA 平滑 + 取低）
 *
 * 内容全部来自合约常量，合约不可升级 → 这些数字永远不会变，可以硬编码。
 * 两块较长的内容（坏账瀑布、EMA 公式）用 details 折叠，默认收起。
 */
function buildLoanDocs() {
  const wrap = document.createElement('div');
  wrap.className = 'loan-docs';

  const card = (title, inner) => {
    const d = document.createElement('div');
    d.className = 'card';
    d.innerHTML = `<div class="card-hd">${title}</div>${inner}`;
    return d;
  };

  const details = (title, inner) => {
    const d = document.createElement('details');
    d.className = 'card loan-details';
    d.innerHTML = `<summary class="card-hd">${title}</summary>${inner}`;
    return d;
  };

  const row = (a, b, c) => c === undefined
    ? `<tr><td>${a}</td><td>${b}</td></tr>`
    : `<tr><td>${a}</td><td>${b}</td></tr>`;
  const row3 = (a, b, c) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`;

  // ① 机制
  wrap.appendChild(card(t('loan.mechTitle'), `
    <p class="loan-p">${t('loan.mechP1')}</p>
    <p class="loan-p">${t('loan.mechP2')}</p>
    <p class="loan-p">${t('loan.mechP3')}</p>`));

  // ② 能借多少 + 利息
  wrap.appendChild(card(t('loan.limitTitle'), `
    <p class="loan-p">${t('loan.limitP1')}</p>
    <ul class="loan-list">
      <li>${t('loan.limitLi1')}</li>
      <li>${t('loan.limitLi2')}</li>
      <li>${t('loan.limitLi3')}</li>
    </ul>
    <h4 class="loan-h4">${t('loan.rateTitle')}</h4>
    <p class="loan-p">${t('loan.rateP1')}</p>
    <table class="loan-table">
      <thead><tr><th>${t('loan.rateThUtil')}</th><th>${t('loan.rateThApr')}</th></tr></thead>
      <tbody>
        <tr><td>0%</td><td>2%</td></tr>
        <tr class="loan-tr-hl"><td>${t('loan.rateKink')}</td><td>6%</td></tr>
        <tr><td>${t('loan.rateCap')}</td><td>46%</td></tr>
      </tbody>
    </table>
    <p class="loan-p dim">${t('loan.rateP2')}</p>`));

  // ③ 抵押与清算
  wrap.appendChild(card(t('loan.liqTitle'), `
    <p class="loan-p">${t('loan.liqP1')}</p>
    <p class="loan-p">${t('loan.liqP2')}</p>
    <table class="loan-table">
      <thead><tr><th>${t('loan.liqThRatio')}</th><th>${t('loan.liqThHow')}</th></tr></thead>
      <tbody>
        <tr><td>105% ~ 160%</td><td>${t('loan.liqNormal')}</td></tr>
        <tr class="loan-tr-hl"><td>${t('loan.liqBelow')}</td><td>${t('loan.liqDeep')}</td></tr>
      </tbody>
    </table>
    <p class="loan-p dim">${t('loan.liqP3')}</p>`));

  // ④ 坏账瀑布（折叠）
  wrap.appendChild(details(t('loan.lossTitle'), `
    <p class="loan-p">${t('loan.lossP1')}</p>
    <table class="loan-table">
      <thead><tr>
        <th>${t('loan.lossThOrder')}</th><th>${t('loan.lossThWho')}</th><th>${t('loan.lossThNote')}</th>
      </tr></thead>
      <tbody>
        ${row3('①', t('loan.lossR1Who'), t('loan.lossR1Note'))}
        ${row3('②', t('loan.lossR2Who'), t('loan.lossR2Note'))}
        ${row3('③', t('loan.lossR3Who'), t('loan.lossR3Note'))}
        ${row3('④', t('loan.lossR4Who'), t('loan.lossR4Note'))}
        ${row3('⑤', t('loan.lossR5Who'), t('loan.lossR5Note'))}
        <tr class="loan-tr-hl">${row3('⑥', t('loan.lossR6Who'), t('loan.lossR6Note'))}</tr>
      </tbody>
    </table>
    <p class="loan-p">${t('loan.lossP2')}</p>`));

  // ⑤ 估值价格 / EMA（折叠）
  wrap.appendChild(details(t('loan.emaTitle'), `
    <p class="loan-p">${t('loan.emaP1')}</p>
    <pre class="loan-code">${t('loan.emaFormula')}</pre>
    <ul class="loan-list">
      <li>${t('loan.emaLi1')}</li>
      <li>${t('loan.emaLi2')}</li>
      <li>${t('loan.emaLi3')}</li>
    </ul>
    <p class="loan-p">${t('loan.emaP2')}</p>
    <ul class="loan-list">
      <li>${t('loan.emaLi4')}</li>
      <li>${t('loan.emaLi5')}</li>
    </ul>
    <p class="loan-p">${t('loan.emaP3')}</p>`));

  return wrap;
}

function renderLoanPage(host) {
  const wrap = document.createElement('div');
  wrap.className = 'grid-2';
  wrap.innerHTML = `
    <div class="card" style="grid-column:1 / -1;max-width:none">
      <div class="card-hd">${t('ov.loan')} <span class="ov-tag">${t('loan.ltvTag')}</span></div>
      <div class="proto-grid" id="lnInfoGrid"><span class="muted">${t('ov.loading')}</span></div>
    </div>
    <div class="card">
      <div class="card-hd">${t('loan.borrowTitle')}</div>
      <!-- 我的抵押/债务/健康度/可借上限已并入顶部「借贷状态」栏（2026-12-17），此处不再重复 -->
      <label class="field-label">${t('loan.borrowAmt')}</label>
      <input class="field-input mono" id="lnBorrowAmt" type="text" placeholder="0.0" inputmode="decimal">
      <button class="btn-primary" id="lnDoBorrow" style="width:100%;margin-top:var(--sp-4)">${t('loan.doBorrow')}</button>
      <label class="field-label" style="margin-top:var(--sp-5)">${t('loan.repayAmt')}</label>
      <input class="field-input mono" id="lnRepayAmt" type="text" placeholder="0.0" inputmode="decimal">
      <!-- 还款扣的是合约内 HAC 积分，不是钱包余额（2026-12-12）——
           合约 loan_repay 里判断 bal < pay_nom 就 return 11，
           积分不足直接失败。原来界面没有任何提示，用户看到错误码 11
           完全不知道该先充值。注意：这段在模板字符串里，不能出现反引号。 -->
      <p class="hint" style="margin-top:var(--sp-2);font-size:var(--fs-xs);color:var(--text-faint);line-height:1.6">${t('loan.repayHint')}</p>
      <button class="btn-ghost" id="lnDoRepay" style="width:100%;margin-top:var(--sp-2)">${t('loan.doRepay')}</button>
    </div>

    <div class="card">
      <div class="card-hd">${t('loan.collTitle')}</div>
      <label class="field-label">${t('loan.collAmt')}</label>
      <input class="field-input mono" id="lnCollAmt" type="text" placeholder="0" inputmode="decimal">
      <button class="btn-primary" id="lnDoColl" style="width:100%;margin-top:var(--sp-4)">${t('loan.doColl')}</button>
      <p class="hint" style="margin-top:var(--sp-5);font-size:var(--fs-sm);color:var(--text-faint)">${t('loan.note')}</p>
    </div>`;
  host.appendChild(wrap);
  host.appendChild(buildLoanDocs());

  const $ = sel => wrap.querySelector(sel);

  // 拉健康数据
  (async () => {
    if (!S.addr) return;
    // 2026-12-17：顶部「借贷状态」栏走 S.proto（protocolOverview 已含 debt/coll/health，
    //   再查 loan_status 会多打一次 RPC 且与状态栏口径重复）。若 S.proto 还没到，等 refreshOverview。
    if (S.proto) renderLoanStatus(S.proto);
  })();

  // 借款
  $('#lnDoBorrow').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const a = $('#lnBorrowAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('swap.needAmt'), 'warn');
    const btn = $('#lnDoBorrow'); btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const res = await window.api.buildTx({
        mode: 'call',
        args: [S.addr, '0', S.cfg.contract, 'loan_borrow', `${Math.round(Number(a) * ATOMS_PER_UNIT)}:u128`],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
    } catch (e) { logErr(t('common.buildFail'), e); }
    finally { btn.disabled = false; btn.textContent = t('loan.doBorrow'); }
  };

  // 还款
  $('#lnDoRepay').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const a = $('#lnRepayAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('swap.needAmt'), 'warn');

    /* 先查合约内 HAC 积分（2026-12-12）。
       合约还款扣的是 bal:hac 积分，不是钱包余额；积分不足时返回 11。
       不预检的话，用户只会看到一个干巴巴的错误码。 */
    try {
      readCfgFromUI();
      const need = Math.round(Number(a) * ATOMS_PER_UNIT);
      const bres = await window.api.contractCall({
        node: S.cfg.node, contract: S.cfg.contract,
        fn: 'balance_hac', caller: S.addr, params: `${S.addr}:address`,
      });
      if (bres && bres.ok) {
        const have = Number(bres.data.ret_val || 0);
        if (have < need) {
          const fmt = (z) => (z / 1e8).toFixed(4).replace(/\.?0+$/, '');
          return log(have === 0
            ? t('err.repayNoPoints')
            : t('err.repayNeedDeposit', {
                have: fmt(have), need: fmt(need), short: fmt(need - have),
              }), 'warn');
        }
      }
    } catch (e) { /* 查询失败就放行，交给链上报错 */ }

    const btn = $('#lnDoRepay'); btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const res = await window.api.buildTx({
        mode: 'call',
        args: [S.addr, '0', S.cfg.contract, 'loan_repay', `${Math.round(Number(a) * ATOMS_PER_UNIT)}:u128`],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
    } catch (e) { logErr(t('common.buildFail'), e); }
    finally { btn.disabled = false; btn.textContent = t('loan.doRepay'); }
  };

  // 追加抵押
  $('#lnDoColl').onclick = async () => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    const a = $('#lnCollAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('swap.needAmt'), 'warn');
    const btn = $('#lnDoColl'); btn.disabled = true; btn.textContent = t('btn.gening');
    try {
      readCfgFromUI();
      const res = await window.api.buildTx({
        mode: 'call',
        args: [S.addr, '0', S.cfg.contract, 'loan_add_collateral', `${Math.floor(Number(a))}:u128`],
        keyPath: S.keyPath, fee: null, gasMax: null, node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
    } catch (e) { logErr(t('common.buildFail'), e); }
    finally { btn.disabled = false; btn.textContent = t('loan.doColl'); }
  };
}

// AMM 池状态卡
function poolStatusCard() {
  const c = document.createElement('div'); c.className = 'card';
  c.innerHTML = `<h3>${t('amm.poolStatus')}</h3><div class="proto-grid" id="ammPoolStatus"><span class="muted">${t('ov.loading')}</span></div>`;
  (async () => {
    const r = await window.api.protocolOverview({ node: S.cfg.node, contract: S.cfg.contract, address: S.addr });
    const host = c.querySelector('#ammPoolStatus');
    if (!r.ok) { host.innerHTML = `<span class="qerr">${esc(r.error)}</span>`; return; }
    const p = r.data;
    // 【展示口径 D44】hacds 侧与协议状态统一走 raw（#2000 原始 amount），
    // HAC 侧走 zhu、份额走 share。
    host.innerHTML = [
      [t('p.poolHac'), hacOf(p.poolHac)], [t('p.poolDs'), rawHacds(p.poolDs, true)],
      [t('p.price'), poolPriceText(p)],
      [t('p.lpTotal'), share(p.lpTotal)], [t('p.myLp'), share(p.myLp)],
      [t('p.pendHac'), hacOf(p.pendHac)], [t('p.pendDs'), rawHacds(p.pendDs, true)],
    ].map(([k,v])=>`<div class="proto-row"><span class="k">${k}</span><span class="v">${v}</span></div>`).join('');
  })();
  return c;
}

// 把某操作卡当前填写的内容转成 combo 动作规格（供“加入组合”与独立页复用）
// 由操作字段值构造合约 params 串。
// hacFields 内的字段按 HAC 计价：换算成 zhu 后上链；非法（空/非数字）填 0。
function buildCallParams(op, v) {
  const hacSet = new Set(op.hacFields || []);
  return (op.fields || []).map(f => {
    // deadline：用户没填（或填 0）时自动取「当前块高 + 窗口」。
    // 合约里比的是 block_height（不是时间戳）；窗口取 3600 块 ≈ 5 小时（300s/块），
    // 足够覆盖签名到上链的常规延迟，又不会久到失去保护意义。
    if (f.autoDeadline && !Number(v[f.name])) {
      return `${deadlineBlock()}:${f.type}`;
    }
    if (hacSet.has(f.name)) {
      const z = hacInputToZhu(v[f.name]);
      return `${z == null ? '0' : z}:${f.type}`;
    }
    // ⚠ 审计 C-H3 复核：address 类型来自索引器（外部数据），含 `,` 或 `:`
    //   会切开参数列表、注入额外参数位（`a,b:address` 会被当成两个参数）。
    //   这里强制 base58 字符集与长度。
    //
    //   ⚠ 非法时**抛异常中止**，不能返回空串：返回空串会拼出
    //     `,,100000000:u128` 这种畸形参数串，合约侧报一个看不懂的
    //     CallArgvTypeFail，用户以为是钱包坏了。抛出来才能干净地拦住。
    if (f.type === 'address') {
      const a = String(v[f.name] == null ? '' : v[f.name]).trim();
      if (!/^[1-9A-HJ-NP-Za-km-z]{26,36}$/.test(a)) {
        throw new Error(t('f.badAddress') + '：' + (a ? a.slice(0, 24) : '(空)'));
      }
      return `${a}:${f.type}`;
    }
    return `${v[f.name]}:${f.type}`;
  }).join(',') || '-';
}

// 块高缓存（10 秒有效）+ deadline 计算。
// 取不到块高时回退 0（= 合约不检查 deadline），宁可少一层保护也不要发不出交易。
let _heightCache = { h: 0, at: 0 };
async function refreshHeightCache() {
  try {
    const r = await window.api.httpGet({ url: `${S.cfg.node.replace(/\/$/, '')}/query/block/height/latest` });
    if (r.ok && r.data && r.data.height) {
      _heightCache = { h: Number(r.data.height), at: Date.now() };
    }
  } catch (e) { /* 静默：回退到 0 */ }
}
const DEADLINE_WINDOW = 3600;   // 块
function deadlineBlock() {
  if (!_heightCache.h) return 0;
  // 缓存过期（>10s）时用估算值兜底：本次交易从签名到上链通常 < 几分钟
  const age = Math.floor((Date.now() - _heightCache.at) / 1000);
  return _heightCache.h + Math.floor(age / 300) + DEADLINE_WINDOW;
}

function opToAction(op, v) {
  const me = S.addr || '';
  if (op.kind === 'call') {
    return { type: 'call', contract: S.cfg.contract, fn: op.fn, params: buildCallParams(op, v) };
  }
  if (op.kind === 'transfer') {
    const a = op.build(v, [me]).args;   // [main,0,sub,...]
    const sub = a[2];
    if (sub === 'hac-to') return { type: 'hac-to', to: a[3], hac: a[4] };
    if (sub === 'hac-from-to') return { type: 'hac-from-to', from: a[3], to: a[4], hac: a[5] };
    if (sub === 'asset-to') return { type: 'asset-to', to: a[3], serial: a[4], atoms: a[5] };
    if (sub === 'asset-from-to') return { type: 'asset-from-to', from: a[3], to: a[4], serial: a[5], atoms: a[6] };
  }
  return null;   // redeem / redeemHacd 走证书，组合里需 cert 文件，暂不支持
}
function addToCombo(op, card) {
  const v = collectFields(card);
  const act = opToAction(op, v);
  if (!act) { log(t('combo.notSupported'), 'err'); return false; }
  S.combo.push(act);
  return true;
}

// ===================== 清算 / 结算页（D51） =====================
// 三块：① LP 奖励结算 ② 金库清扫 ③ 借贷清算台（索引器台账）
let _liqOff = null;      // liq:progress 监听解绑
function liqHealthText(it) {
  if (it.noLoan) return t('liq.stNone');
  if (it.health === 999 || it.health === 0) return t('liq.stNone');
  if (it.health == null) return t('liq.stUnknown');
  return (it.health / 100).toFixed(2) + '%';
}
function liqStateTag(it) {
  if (it.health == null) return '<span class="muted">' + t('liq.stUnknown') + '</span>';
  if (it.liquidatable) return '<span class="err">' + t('liq.stLiq') + '</span>';
  if (it.noLoan) return '<span class="muted">' + t('liq.stNone') + '</span>';
  return '<span class="ok">' + t('liq.stSafe') + '</span>';
}

function renderLiqPanel(host) {
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML =
    '<h3>' + t('liq.title') + '</h3><p class="desc">' + t('liq.desc') + '</p>' +
    // ⚠ 2026-11-11 重组：原「① LP 奖励」已并入流动性页(lp_harvest 卡片)；
    //   原「② 金库清扫」已并入本页下文的 tools 卡片。
    //   本页只保留「③ 借贷清算台」。
    '<div class="liq-sec"><b>' + t('liq.secLoan') + '</b>' +
      '<div class="row">' +
        '<button class="primary" id="liqSync">' + t('liq.sync') + '</button>' +
        '<input id="liqAddAddr" placeholder="' + t('liq.addPh') + '" style="min-width:280px">' +
        '<button id="liqAddBtn">' + t('liq.add') + '</button>' +
      '</div>' +
      '<div class="hint" id="liqProg"></div>' +
      '<div class="hint" id="liqIdxState"></div>' +
      '<div id="liqTable" style="margin-top:8px"></div></div>';

  host.appendChild(card);

  // ③ 借贷清算台
  const renderTable = (list) => {
    const box = card.querySelector('#liqTable');
    if (!list || !list.length) { box.innerHTML = '<div class="muted">' + t('liq.empty') + '</div>'; return; }
    box.innerHTML = '<table class="wtable"><tr>' +
      ['liq.addr','liq.health','liq.debt','liq.coll','liq.state','liq.actions']
        .map(k => '<th>' + t(k) + '</th>').join('') + '</tr>' +
      // ⚠ it.address 来自索引器（外部数据），必须转义（2026-11-12 审计 C-H3）
      list.map(it => '<tr>' +
        '<td style="font-family:Consolas,monospace;font-size:11px">' + esc(it.address) + '</td>' +
        '<td>' + liqHealthText(it) + '</td>' +
        '<td>' + hacOf(it.debt) + '</td>' +
        '<td>' + rawHacds(it.coll, true) + '</td>' +
        '<td>' + liqStateTag(it) + '</td>' +
        // ⚠ data-a 是属性值，同样要转义 —— esc() 会转义双引号，可防止
        //   `"` 逃逸出属性注入新属性（审计 C-H3 复核补漏）。
        '<td>' + (it.liquidatable
            ? '<button class="primary liqGo" data-a="' + esc(it.address) + '">' + t('liq.liquidate') + '</button>'
            : '') +
          ' <button class="ghost liqDel" data-a="' + esc(it.address) + '">' + t('liq.del') + '</button></td>' +
        '</tr>').join('') + '</table>';
    box.querySelectorAll('.liqGo').forEach(b => b.onclick = () => {
      const addr = b.dataset.a;
      const it = (list || []).find(x => x.address === addr) || {};
      const info = t('liq.addr') + ': ' + addr + '\n' + t('liq.health') + ': ' + liqHealthText(it);
      if (!confirm(t('liq.liqConfirm') + '\n' + info)) return;
      buildCall('loan_liquidate', addr + ':address', card, b);
    });
    box.querySelectorAll('.liqDel').forEach(b => b.onclick = async () => {
      await window.api.liqWatch({ node:S.cfg.node, contract:S.cfg.contract, indexer:S.cfg.indexer, action:'remove', address:b.dataset.a });
      log(t('liq.removed') + b.dataset.a, 'ok'); loadSnap();
    });
  };
  const loadSnap = async () => {
    readCfgFromUI();
    if (_liqOff) { _liqOff(); _liqOff = null; }
    const r = await window.api.liqSnapshot({ node:S.cfg.node, contract:S.cfg.contract, indexer:S.cfg.indexer });
    if (!r.ok) { renderTable(null); return; }
    renderTable(r.list);
  };
  card.querySelector('#liqSync').onclick = async (e) => {
    readCfgFromUI();
    const btn = e.currentTarget; btn.disabled = true;
    const prog = card.querySelector('#liqProg');
    if (_liqOff) _liqOff();
    _liqOff = window.api.onLiqProgress(p => { prog.textContent = t('liq.syncing', { h:p.h, n:p.scanned, f:p.found }); });
    const r = await window.api.liqSync({ node:S.cfg.node, contract:S.cfg.contract, indexer:S.cfg.indexer });
    if (_liqOff) { _liqOff(); _liqOff = null; }
    btn.disabled = false; prog.textContent = '';
    if (!r.ok) { log(t('liq.syncFail') + r.error, 'err'); return; }
    log(t('liq.synced', { h:r.data.head, n:r.data.watched })
      + (r.source === 'server' ? ' ' + t('liq.viaServer') : ' ' + t('liq.viaLocal')), 'ok');
    loadSnap();
  };
  card.querySelector('#liqAddBtn').onclick = async () => {
    const inp = card.querySelector('#liqAddAddr');
    const a = (inp.value || '').trim();
    if (!a) { log(t('liq.needAddr'), 'warn'); return; }
    const r = await window.api.liqWatch({ node:S.cfg.node, contract:S.cfg.contract, indexer:S.cfg.indexer, action:'add', address:a });
    if (!r.ok) { log(t('liq.syncFail') + r.error, 'err'); return; }
    inp.value = ''; log(t('liq.added') + a, 'ok'); loadSnap();
  };
  // 服务端索引器状态提示
  (async () => {
    const st = await window.api.liqProbe({ indexer: S.cfg.indexer });
    const el = card.querySelector('#liqIdxState');
    if (!el) return;
    if (st.ok && st.up) el.textContent = t('liq.idxUp', { h: st.head, n: st.watched });
    else if (S.cfg.indexer) el.textContent = t('liq.idxDown');
    else el.textContent = '';
  })();

  loadSnap();
}

// 独立“原子交易”页
function renderComboPanel(host) {
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML = '<h3>' + t('combo.title') + '</h3><p class="desc">' + t('combo.desc') + '</p>' +
    '<div id="comboList"></div>' +
    '<div class="row">' +
      '<button id="comboBuild" class="primary">' + t('combo.buildBtn') + '</button>' +
      '<button id="comboClear" class="ghost">' + t('btn.clear') + '</button>' +
    '</div>' +
    '<details class="adv"><summary>' + t('combo.jsonTitle') + '</summary>' +
      '<textarea id="comboJson" rows="6" style="width:100%;background:var(--panel2);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:12px"></textarea>' +
      '<div class="row"><button id="comboLoadJson" class="ghost">' + t('combo.loadJson') + '</button></div>' +
    '</details>';
  host.appendChild(card);
  const list = card.querySelector('#comboList');
  const render = () => {
    if (!S.combo.length) { list.innerHTML = '<p class="muted">' + t('combo.empty') + '</p>'; return; }
    list.innerHTML = S.combo.map((a, i) =>
      '<div class="proto-row"><span class="k">' + (i + 1) + '. ' + a.type + '</span>' +
      '<span class="v">' + JSON.stringify(a).slice(0, 80) + ' <button class="ghost" data-del="' + i + '">×</button></span></div>').join('');
    list.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { S.combo.splice(+b.dataset.del, 1); render(); });
  };
  render();
  card.querySelector('#comboBuild').onclick = async () => {
    readCfgFromUI();
    if (!S.addr) return log(t('acct.locked'), 'err');
    if (S.combo.length < 1) return log(t('combo.empty'), 'err');
    const spec = { contract: S.cfg.contract, actions: S.combo };
    log(t('combo.building', { n: S.combo.length }));
    const r = await window.api.combo({ specObject: spec, mainAddr: S.addr, node: S.cfg.node, keyPath: S.keyPath, contract: S.cfg.contract });
    if (!r.ok) return logErr(t('common.buildFail'), r);
    S.pending = r; showPreview(r); log(t('common.signed', { n: r.signedBytes || r.txbytes }), 'ok');
  };
  card.querySelector('#comboClear').onclick = () => { S.combo = []; render(); };
  card.querySelector('#comboLoadJson').onclick = () => {
    try {
      const obj = JSON.parse(card.querySelector('#comboJson').value);
      const acts = Array.isArray(obj) ? obj : (obj.actions || []);
      if (!acts.length) throw new Error('empty');
      S.combo = acts; render(); log(t('combo.loadedJson', { n: acts.length }), 'ok');
    } catch (e) { log(t('off.badJson') + e.message, 'err'); }
  };
}

function renderQueryPanel(host) {
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML = `<h3>${t('q.title')}</h3><p class="desc">${t('q.desc')}</p>`;
  QUERIES.forEach(q => {
    const box = document.createElement('div');
    box.style.cssText = 'margin-bottom:12px;border-top:1px dashed var(--line);padding-top:10px';
    const grid = document.createElement('div'); grid.className = 'grid';
    q.params.forEach(p => grid.appendChild(fieldEl({ name:p.name, label:p.label, hint:p.type }, S.addr || '')));
    box.appendChild(grid);
    const row = document.createElement('div'); row.className = 'row';
    const b = document.createElement('button'); b.textContent = t(q.btnKey || 'btn.query');
    const out = document.createElement('div'); out.className = 'readout'; out.hidden = true;
    b.onclick = async () => {
      readCfgFromUI();
      const v = collectFields(box);
      const params = q.params.map(p => `${v[p.name]}:${p.type}`).join(',');
      const caller = S.addr || S.cfg.contract;
      const r = await window.api.contractCall({ node:S.cfg.node, contract:S.cfg.contract, fn:q.fn, caller, params });
      out.hidden = false;
      if (r.ok) {
        out.innerHTML = `<span class="qval">${esc(q.label)} = ${esc(r.data.ret_val)}</span>\n` +
          `<span class="muted">${esc(t('common.raw'))}${esc(JSON.stringify(r.data))}</span>`;
        log(t(q.btnKey || 'btn.query')+' = '+r.data.ret_val, 'ok');
      } else {
        out.innerHTML = `<span class="qerr">${esc(r.error)}</span>` + (r.hint ? `\n<span class="qhint">${esc(r.hint)}</span>` : '');
        log(t(q.btnKey || 'btn.query')+': '+r.error, 'err');
      }
    };
    row.appendChild(b); box.appendChild(row); box.appendChild(out);
    card.appendChild(box);
  });
  host.appendChild(card);
}

// ---- 资金页：本地址 ↔ 合约地址，只做充提 ----
//
// 设计边界（2026-11-11 重组）：
//   · 本页**只处理** HAC 与 hacds 两种资产与合约的充提
//   · HACD（钻石）与合约的交互在 HACD 页，本页不出现
//   · 链上地址之间的转账在「转账」页，本页不出现
/**
 * 转账页（网页端双卡布局）。
 *
 * 只做链上地址之间的转账，不碰合约：
 *   左卡 HAC 转账 / 右卡 hacds 转账（均用 asset-to，发送方隐含为交易主地址）
 *   下方 HACD 转账 + 其它资产转账
 */
function renderXferPage(host) {
  const wrap = document.createElement('div');
  wrap.className = 'grid-2';
  wrap.innerHTML = `
    <div class="card">
      <div class="card-hd">${t('xfer.hacTitle')}</div>
      <label class="field-label">${t('f.toAddr')}</label>
      <input class="field-input mono" id="xferHacTo" type="text" placeholder="1XXXXXXXX...">
      <label class="field-label" style="margin-top:var(--sp-4)">${t('f.hacAmt')}</label>
      <input class="field-input mono" id="xferHacAmt" type="text" placeholder="0.0" inputmode="decimal">
      <button class="btn-primary" id="btnXferHac" style="width:100%;margin-top:var(--sp-4)">${t('xfer.doHac')}</button>
    </div>

    <div class="card">
      <div class="card-hd">${t('xfer.dsTitle')}</div>
      <label class="field-label">${t('f.toAddr')}</label>
      <input class="field-input mono" id="xferDsTo" type="text" placeholder="1XXXXXXXX...">
      <label class="field-label" style="margin-top:var(--sp-4)">${t('f.atomsNum')}</label>
      <input class="field-input mono" id="xferDsAmt" type="text" placeholder="0" inputmode="decimal">
      <button class="btn-primary" id="btnXferDs" style="width:100%;margin-top:var(--sp-4)">${t('xfer.doDs')}</button>
    </div>`;
  host.appendChild(wrap);

  /* HACD 转账（2026-12-12：从整行改为网格内一格）。
     四张卡片（HAC / hacds / HACD / 其它资产）尺寸一致、2 列并排，
     原来后两张各占整行，视觉上前两张窄、后两张宽，很不整齐。 */
  const hacdCard = document.createElement('div');
  hacdCard.className = 'card';
  hacdCard.innerHTML = `
    <div class="card-hd">${t('xfer.hacdTitle')}</div>
    <p class="desc" style="font-size:12.5px">${t('xfer.hacdNote')}</p>
    <label class="field-label">${t('xfer.hacdNames')}</label>
    <input class="field-input mono" id="xferHacdNames" type="text" placeholder="WTYUIA,HYXYHY">
    <label class="field-label" style="margin-top:var(--sp-4)">${t('f.toAddr')}</label>
    <input class="field-input mono" id="xferHacdTo" type="text" placeholder="1XXXXXXXX...">
    <button class="btn-primary" id="btnXferHacd" style="width:100%;margin-top:var(--sp-4)">${t('xfer.doHacd')}</button>`;
  // 放进同一个 grid-2，与上面两张并排
  wrap.appendChild(hacdCard);

  // 其它资产（PC 端独有，网页端也已加）
  const otherCard = document.createElement('div');
  otherCard.className = 'card';
  otherCard.innerHTML = `
    <div class="card-hd">${t('op.trOther.t')}</div>
    <p class="desc" style="font-size:12.5px">${t('op.trOther.d')}</p>
    <!-- 卡片现在只占半屏宽，内部再分两列会挤，改成上下排 -->
    <label class="field-label">${t('f.serialNum')}</label>
    <input class="field-input mono" id="xferOtherSerial" type="text" placeholder="${HACDS_SERIAL}">
    <label class="field-label" style="margin-top:var(--sp-3)">${t('f.atomsNum2')}</label>
    <input class="field-input mono" id="xferOtherAtoms" type="text" placeholder="0">
    <label class="field-label" style="margin-top:var(--sp-3)">${t('f.toAddr')}</label>
    <input class="field-input mono" id="xferOtherTo" type="text" placeholder="1XXXXXXXX...">
    <button class="btn-primary" id="btnXferOther" style="width:100%;margin-top:var(--sp-4)">${t('op.trOther.t')}</button>`;
  wrap.appendChild(otherCard);

  // ---------------- 事件 ----------------
  const $w = sel => host.querySelector(sel);

  /** 统一构建 + 预览 */
  const build = async (sub, args) => {
    readCfgFromUI();
    if (!S.addr) return log(t('acct.locked'), 'err');
    try {
      log(t('xfer.building') || t('r.building'));
      const res = await window.api.buildTx({
        mode: 'transfer', args: [S.addr, '0', sub].concat(args),
        keyPath: S.keyPath, fee: null, gasMax: null,
        node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
      log(t('common.signed', { n: res.signedBytes || res.txbytes }), 'ok');
    } catch (e) {
      logErr(t('xfer.fail'), e);
    }
  };

  const needAddr = v => {
    if (!v) { log(t('xfer.needAddr'), 'warn'); return false; }
    return true;
  };
  const needAmt = v => {
    if (!v || Number(v) <= 0) { log(t('fund.needAmt'), 'warn'); return false; }
    return true;
  };

  $w('#btnXferHac').onclick = () => {
    const to = ($w('#xferHacTo').value || '').trim();
    const amt = ($w('#xferHacAmt').value || '').trim();
    if (!needAddr(to) || !needAmt(amt)) return;
    build('hac-to', [to, amt]);
  };

  $w('#btnXferDs').onclick = () => {
    const to = ($w('#xferDsTo').value || '').trim();
    const amt = ($w('#xferDsAmt').value || '').trim();
    if (!needAddr(to) || !needAmt(amt)) return;
    build('asset-to', [to, HACDS_SERIAL, String(Math.floor(Number(amt)))]);
  };

  $w('#btnXferHacd').onclick = () => {
    const names = ($w('#xferHacdNames').value || '').split(/[\s,]+/)
      .map(x => x.trim().toUpperCase()).filter(Boolean);
    const to = ($w('#xferHacdTo').value || '').trim();
    if (!names.length) { log(t('xfer.needNames'), 'warn'); return; }
    if (!needAddr(to)) return;
    build('hacd-to', [to, names.join(',')]);
  };

  $w('#btnXferOther').onclick = () => {
    const serial = ($w('#xferOtherSerial').value || '').trim().replace(/^#/, '');
    const atoms = ($w('#xferOtherAtoms').value || '').trim();
    const to = ($w('#xferOtherTo').value || '').trim();
    if (!needAddr(to) || !needAmt(atoms)) return;
    if (!/^\d+$/.test(serial)) { log(t('xfer.needSerial'), 'warn'); return; }
    build('asset-to', [to, serial, String(Math.floor(Number(atoms)))]);
  };
}

// ============================================================================
// 金库分红页（2026-11-18）
//
// 视觉：金色高亮，与其它页签区分（--vault-gold*，见 style.css）
// 语义（详见设计文档）：
//   · 「待结算」= 尚未 claim 的增量
//   · 「待提现」= 已 claim、还在合约里的 due
//   · 「总计可提取」= 两者之和
//   ⚠ get_claimable 返回的是「总计」，claim 之后数值不变 —— 不要写成"可领取"
// ============================================================================
// ============================================================================
// 股权 OTC 原子交易（2026-11-18）
//
// 设计文档：hacds_exchange/股权OTC原子交易-设计.md
//
// 核心：一笔 combo 交易里同时完成「3001 转让」与「对价支付」，原子生效。
// 签名：Type-3 交易**必须一次签齐所有签名者**（链上强制），所以流程是
//       ① 发起方构建未签名体 → 发给对方
//       ② 对方核对后与其私钥一起签（或由发起方收集签名）
//       实际工具链：txbuild 支持「签一个 → PARTIAL → 对方追加」，见 sign 命令。
// ⚠ 交易体**没有有效期**：签完发给对方后随时可能被广播，无法撤回。
// ============================================================================

/** OTC 表单状态（惰性初始化）。 */
function otcState() {
  if (!S.otc) {
    S.otc = {
      dir: 'sell',        // sell = 我卖 3001 换对价；buy = 我买 3001 付对价
      shares: '',         // 3001 份数
      counter: '',        // 对手方地址
      // 对价（最多 3 种）
      pay: [
        { on: true,  kind: 'hac',   amount: '' },
        // 默认给 hacds（serial 见 HACDS_SERIAL，当前 4000）—— 最常见的对价；用户可改成任意 serial
        { on: false, kind: 'asset', serial: HACDS_SERIAL, amount: '' },
        { on: false, kind: 'hacd',  names: '' },
      ],
      myKeyWho: 'me',     // 谁是发起方（我）
    };
  }
  // 对方给来的交易体（追加签名用）。必须与我自己的 S.otcTx 分开存 ——
  // 两处共用一个变量会让"签的是自己的、屏幕上显示的是对方的"这种盲签漏洞成立。
  if (S.otcOther === undefined) {
    S.otcOther = null;
    S.otcOtherVerified = false;
  }
  return S.otc;
}

/** 构建 OTC 的 combo spec。 */
function otcBuildSpec() {
  const st = otcState();
  const me = S.addr;
  const other = (st.counter || '').trim();
  const n = Math.floor(Number(st.shares));
  if (!me) throw new Error(t('acct.locked'));
  if (!other) throw new Error(t('otc.needCounter'));
  if (!(n > 0)) throw new Error(t('otc.badShares'));

  // 谁付 3001、谁收 3001
  const shareFrom = st.dir === 'sell' ? me : other;
  const shareTo   = st.dir === 'sell' ? other : me;

  const actions = [{
    type: 'asset-from-to', from: shareFrom, to: shareTo,
    serial: String(SHARE_SERIAL), atoms: String(n),
  }];

  // 对价：付款方是「不付 3001 的那一方」
  const payFrom = st.dir === 'sell' ? other : me;
  const payTo   = st.dir === 'sell' ? me : other;
  const picks = (st.pay || []).filter(p => p.on);
  if (!picks.length) throw new Error(t('otc.needCounterAsset'));
  if (picks.length > 3) throw new Error(t('otc.tooManyAssets'));

  for (const p of picks) {
    if (p.kind === 'hac') {
      const a = String(p.amount || '').trim();
      if (!a) throw new Error(t('otc.badAmount'));
      actions.push({ type: 'hac-from-to', from: payFrom, to: payTo, hac: a });
    } else if (p.kind === 'hacd') {
      const names = String(p.names || '').trim();
      if (!names) throw new Error(t('otc.badHacd'));
      actions.push({ type: 'hacd-from-to', from: payFrom, to: payTo, names });
    } else {
      const a = String(p.amount || '').trim();
      const sr = String(p.serial || '').trim();
      if (!a || !sr) throw new Error(t('otc.badAmount'));
      actions.push({ type: 'asset-from-to', from: payFrom, to: payTo,
                     serial: sr, atoms: a });
    }
  }
  return { contract: S.cfg.contract, actions };
}

/**
 * 把交易体翻译成人类可读的摘要。
 *
 * 优先用节点 /util/transaction/check 的 actions（结构化、权威）。
 * 拿不到时退回「按 spec 反推」，并在界面上标注"未校验"。
 *
 * @returns {Promise<{ok:boolean, me?:string, actions?:Array, viaNode?:boolean}>}
 */
async function otcTranslate(hex) {
  try {
    const r = await window.api.txTranslate({ node: S.cfg.node, hex });
    if (r && r.ok && r.data && Array.isArray(r.data.actions)) {
      return {
        ok: true,
        viaNode: true,
        main: r.data.main_address,
        actions: r.data.actions.map(x => ({
          raw: x.action || x,
          desc: x.description || '',
        })),
      };
    }
  } catch (e) { /* 退回本地反推 */ }
  return { ok: false, viaNode: false };
}

/** 本地把 spec 动作转成人类可读行（翻译器的 fallback）。 */
function otcDescribeLocal(actions, who) {
  return (actions || []).map(a => {
    if (a.type === 'asset-from-to' || a.type === 'asset-to') {
      const from = a.from || who;
      const dir = from === who ? 'out' : 'in';
      return { kind: 'asset', dir, serial: a.serial, amount: a.atoms,
               from, to: a.to };
    }
    if (a.type === 'hac-from-to' || a.type === 'hac-to') {
      const from = a.from || who;
      const dir = from === who ? 'out' : 'in';
      return { kind: 'hac', dir, amount: a.hac, from, to: a.to };
    }
    if (a.type === 'hacd-from-to' || a.type === 'hacd-to') {
      const from = a.from || who;
      const dir = from === who ? 'out' : 'in';
      return { kind: 'hacd', dir, names: a.names, from, to: a.to };
    }
    if (a.type === 'call') {
      return { kind: 'call', fn: a.fn, contract: a.contract };
    }
    return { kind: 'unknown', type: a.type };
  });
}

// ---- 金库操作 ----

/** 广播已构建的交易（统一错误处理）。 */
async function vaultBroadcast(r, okMsg) {
  if (!r.ok) { logErr(t('common.buildFail') || '', r); return false; }
  const b = await window.api.broadcast({ node: S.cfg.node, hex: r.signed });
  if (b && b.ok && b.data && b.data.ret === 0) {
    log(okMsg + '  ' + String(b.data.hash || '').slice(0, 16), 'ok');
    return true;
  }
  const msg = (b && b.translated) ? b.translated
            : ((b.data && (b.data.err || b.data.error)) || (b && b.error) || '');
  log(t('common.broadcastFail') + msg, 'err');
  return false;
}



/**
 * 质押：把 3001 转给合约 B。
 *
 * ⚠ 这不是"存入"，是**转账** —— 份额会离开钱包余额，进合约账本（sh:<addr>）。
 *   必须在确认框里讲清楚。
 */
async function openVaultStake(maxN) {
  if (!S.addr) return log(t('fund.needUnlock'), 'warn');
  const v = await modal({
    title: t('vault.stakeTitle'),
    okLabel: t('vault.stake'),
    fields: [{ name: 'n', label: t('vault.stakeAmount'), type: 'text',
               default: String(maxN || 0), hintKey: 'vault.stakeMax' }],
    warn: t('vault.stakeConfirm', { n: String(maxN || 0) }),
  });
  if (!v) return;
  const n = Math.floor(Number(v.n));
  if (!(n > 0)) return log(t('vault.badAmount'), 'warn');
  if (n > (S.vaultData ? S.vaultData.hold : 0)) return log(t('vault.exceedHold'), 'warn');

  const r = await window.api.buildTx({
    mode: 'transfer',
    args: [S.addr, '0', 'asset-from-to', S.addr, VAULT_ADDR, String(SHARE_SERIAL), String(n)],
    // ⚠ 2026-11-20 修复：gasMax 必须显式给 99。
    //
    //   原来传 null，走 main.js 的 gasMaxFor() 自动推断。那个函数靠
    //   `req.contract` 判断"目标是不是合约地址"，但这里**没有传 contract**，
    //   于是 isContract() 恒为 false，落到 `asset-from-to → gasByteForAssetCount(1)`
    //   → **gas = 50**（预算 4,065）。
    //
    //   质押 4001 会触发金库合约 B 的 PayableAsset 钩子，内部还要
    //   settle()（读 chk/sh、写 chk/due）+ 写 sh:/tot:staked，几次存储写下来
    //   远超 4,065 → 广播返回 "gas 不足"，用户完全不知道该怎么调。
    //
    //   合约调用类操作统一给 99（预算 111,911），与 claim 保持一致。
    keyPath: null, fee: null, gasMax: 99, node: S.cfg.node,
    contract: S.cfg.contract,
  });
  if (!r.ok) return logErr(t('vault.stakeFail'), r);
  await vaultBroadcast(r, t('vault.stakeOk', { n: String(n) }));
  await refreshVault(true);
  renderPanels();
}

/** 赎回：把份额从合约 B 转回自己（触发 PermitAsset，先结算再减份额）。 */
async function openVaultUnstake(maxN) {
  if (!S.addr) return log(t('fund.needUnlock'), 'warn');
  const v = await modal({
    title: t('vault.unstakeTitle'),
    okLabel: t('vault.unstake'),
    fields: [{ name: 'n', label: t('vault.unstakeAmount'), type: 'text',
               default: String(maxN || 0) }],
  });
  if (!v) return;
  const n = Math.floor(Number(v.n));
  if (!(n > 0)) return log(t('vault.badAmount'), 'warn');
  if (n > (S.vaultData ? S.vaultData.staked : 0)) return log(t('vault.exceedStaked'), 'warn');

  const r = await window.api.buildTx({
    mode: 'transfer',
    args: [S.addr, '0', 'asset-from-to', VAULT_ADDR, S.addr, String(SHARE_SERIAL), String(n)],
    // ⚠ 同上：赎回触发 PermitAsset（先 settle 再减 sh），必须给 99。
    keyPath: null, fee: null, gasMax: 99, node: S.cfg.node,
    contract: S.cfg.contract,
  });
  if (!r.ok) return logErr(t('vault.unstakeFail'), r);
  await vaultBroadcast(r, t('vault.unstakeOk', { n: String(n) }));
  await refreshVault(true);
  renderPanels();
}

/**
 * 领取并提现（一步完成）。
 *
 * ⚠ 两步缺一不可：
 *   claim()                    → 增量结算进 due（钱还在合约里）
 *   TransferHacFromTo(B→自己)  → 钱真正到钱包
 * 用 combo 原子交易把两步放进同一笔，顺序不能反。
 */
async function doVaultClaim(amountZhu) {
  if (!S.addr) return log(t('fund.needUnlock'), 'warn');
  const hac = (Number(amountZhu) / 1e8).toFixed(8);
  const ok = confirm(t('vault.claimConfirm', { hac }));
  if (!ok) return;

  const spec = {
    contract: VAULT_ADDR,
    actions: [
      { type: 'call', contract: VAULT_ADDR, fn: 'claim', params: '-' },
      { type: 'hac-from-to', from: VAULT_ADDR, to: S.addr, hac },
    ],
  };
  const r = await window.api.buildTx({
    mode: 'combo',
    args: [S.addr, '0'],
    spec,
    keyPath: null, fee: null, gasMax: 99, node: S.cfg.node,
  });
  if (!r.ok) return log(t('vault.claimFailed'), 'err') || logErr('', r);

  try {
    const b = await window.api.broadcast({ node: S.cfg.node, hex: r.signed });
    if (!b.ok || (b.data && b.data.ret !== 0)) {
      return log(t('vault.claimFailed') + ' ' + esc(String((b.data && b.data.err) || b.error || '')), 'err');
    }
    log(t('vault.claimOk', { hac }), 'ok');
    await refreshVault(true);
    renderPanels();
  } catch (e) {
    log(t('vault.claimFailed') + ' ' + esc(String(e)), 'err');
  }
}

// ============================================================================
// OTC 原子交易页（2026-11-18）
// ============================================================================
function renderOtcPage(host) {
  const st = otcState();
  const wrap = document.createElement('div');
  wrap.className = 'otc-wrap';
  host.appendChild(wrap);

  // ---- ① 构建器 ----
  const c1 = document.createElement('div');
  c1.className = 'card';
  c1.innerHTML = `<div class="card-hd">${esc(t('otc.builder'))}</div>` +
    `<p class="desc">${esc(t('otc.builderDesc'))}</p>`;

  // 方向
  const dirRow = document.createElement('div');
  dirRow.className = 'row';
  ['sell', 'buy'].forEach(d => {
    const b = document.createElement('button');
    b.className = st.dir === d ? 'primary' : 'ghost';
    b.textContent = t(d === 'sell' ? 'otc.dirSell' : 'otc.dirBuy');
    b.onclick = () => { st.dir = d; renderPanels(); };
    dirRow.appendChild(b);
  });
  c1.appendChild(dirRow);

  // 份额 + 对手方
  const g1 = document.createElement('div'); g1.className = 'grid';
  g1.appendChild(fieldEl({ name: '__shares', label: t('otc.shares'),
                           hintKey: 'otc.sharesHint' }, st.shares));
  g1.appendChild(fieldEl({ name: '__counter', label: t('otc.counter'),
                           hintKey: 'otc.counterHint' }, st.counter));
  c1.appendChild(g1);

  // 对价（最多 3 种）
  const payBox = document.createElement('div');
  payBox.innerHTML = `<div class="field-label" style="margin-top:12px">${esc(t('otc.paySide'))}</div>`;
  st.pay.forEach((p, i) => {
    const row = document.createElement('div');
    row.className = 'otc-pay-row';

    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = p.on;
    cb.onchange = () => { p.on = cb.checked; renderPanels(); };
    row.appendChild(cb);

    const sel = document.createElement('select');
    [['hac', t('otc.kindHac')], ['asset', t('otc.kindAsset')], ['hacd', t('otc.kindHacd')]]
      .forEach(([v, label]) => {
        const o = document.createElement('option');
        o.value = v; o.textContent = label; o.selected = (p.kind === v);
        sel.appendChild(o);
      });
    sel.onchange = () => { p.kind = sel.value; renderPanels(); };
    row.appendChild(sel);

    if (p.kind === 'hacd') {
      const inp = document.createElement('input');
      inp.className = 'mono'; inp.placeholder = t('otc.hacdHint');
      inp.value = p.names || '';
      inp.oninput = () => { p.names = inp.value; };
      row.appendChild(inp);
    } else {
      if (p.kind === 'asset') {
        const si = document.createElement('input');
        si.className = 'mono'; si.style.maxWidth = '90px';
        si.placeholder = 'serial';
        si.value = p.serial || '';
        si.oninput = () => { p.serial = si.value; };
        row.appendChild(si);
      }
      const ai = document.createElement('input');
      ai.className = 'mono'; ai.placeholder = t('otc.amountHint');
      ai.value = p.amount || '';
      ai.oninput = () => { p.amount = ai.value; };
      row.appendChild(ai);
    }
    payBox.appendChild(row);
  });
  c1.appendChild(payBox);

  const actRow = document.createElement('div');
  actRow.className = 'row'; actRow.style.marginTop = '12px';
  const bBuild = document.createElement('button');
  bBuild.className = 'primary';
  bBuild.textContent = t('otc.build');
  bBuild.onclick = doOtcBuild;
  actRow.appendChild(bBuild);

  const bSignMe = document.createElement('button');
  bSignMe.className = 'ghost';
  bSignMe.textContent = t('otc.signMine');
  bSignMe.disabled = !S.otcTx;
  bSignMe.onclick = doOtcSignMine;
  actRow.appendChild(bSignMe);
  c1.appendChild(actRow);
  wrap.appendChild(c1);

  // ---- ② 翻译 / 核对 ----
  const c2 = document.createElement('div');
  c2.className = 'card';
  c2.innerHTML = `<div class="card-hd">${esc(t('otc.preview'))}</div>`;
  const pv = document.createElement('div');
  pv.className = 'otc-preview';
  if (!S.otcTx) {
    pv.innerHTML = `<p class="muted">${esc(t('otc.noTx'))}</p>`;
  } else {
    pv.appendChild(otcPreviewEl());
  }
  c2.appendChild(pv);
  wrap.appendChild(c2);

  // ---- ③ 外部交易体核对（对方给我的）----
  const c3 = document.createElement('div');
  c3.className = 'card';
  c3.innerHTML = `<div class="card-hd">${esc(t('otc.verifyOther'))}</div>` +
    `<p class="desc">${esc(t('otc.verifyDesc'))}</p>` +
    `<textarea id="otcOtherHex" rows="4" style="width:100%;background:var(--panel2);` +
    `border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:8px;` +
    `font-family:Consolas,monospace;font-size:12px" placeholder="${esc(t('otc.pasteHex'))}"></textarea>`;
  const vRow = document.createElement('div'); vRow.className = 'row';
  const bVerify = document.createElement('button');
  bVerify.className = 'ghost';
  bVerify.textContent = t('otc.verifyBtn');
  bVerify.onclick = doOtcVerifyOther;
  vRow.appendChild(bVerify);

  // ⚠ 追加签名（我是接受方）：双签流程缺了它，B 就签不了
  //   必须**先核实**才可用 —— 盲签是签名应用的头号风险。
  const bSignOther = document.createElement('button');
  bSignOther.className = 'primary';
  bSignOther.textContent = t('otc.signThis');
  bSignOther.disabled = !S.otcOther || !S.otcOtherVerified;
  bSignOther.onclick = doOtcSignOther;
  vRow.appendChild(bSignOther);
  c3.appendChild(vRow);
  if (S.otcOther && !S.otcOtherVerified) {
    const w = document.createElement('p');
    w.className = 'otc-bad';
    w.style.fontSize = '12px';
    w.textContent = t('otc.mustVerifyFirst');
    c3.appendChild(w);
  }
  const vOut = document.createElement('div');
  vOut.id = 'otcVerifyOut'; vOut.className = 'otc-preview';
  c3.appendChild(vOut);
  wrap.appendChild(c3);

  // ---- ④ 风险警告 ----
  const warn = document.createElement('div');
  warn.className = 'otc-warn';
  warn.textContent = t('otc.noExpiryWarn');
  wrap.appendChild(warn);
}

/** 渲染当前待签交易的摘要。 */
function otcPreviewEl() {
  const box = document.createElement('div');
  const st = otcState();
  const who = S.addr;

  let desc;
  if (S.otcPreview && S.otcPreview.ok) {
    // 节点翻译：结构化 actions
    desc = (S.otcPreview.actions || []).map(x => {
      const a = x.raw || {};
      if (a.kind === 14 || a.hacash) {
        const dir = a.from === who ? 'out' : 'in';
        return { kind: 'hac', dir, amount: a.hacash, from: a.from, to: a.to };
      }
      if (a.asset) {
        const dir = a.from === who ? 'out' : 'in';
        return { kind: 'asset', dir, serial: String(a.asset.serial),
                 amount: a.asset.amount, from: a.from, to: a.to };
      }
      // ⚠ 节点协议字段名是 `diamonds`（TransferHacdFromTo）/ `diamond`（SingleTo），
      //   不是 spec 里的 `names` —— 两者混用会让 HACD 那一腿显示成空。
      const dn = a.diamonds || a.diamond;
      if (dn) {
        return { kind: 'hacd', dir: a.from === who ? 'out' : 'in', names: dn, from: a.from, to: a.to };
      }
      return { kind: 'other', desc: x.desc };
    });
  } else {
    desc = otcDescribeLocal((S.otcSpec && S.otcSpec.actions) || [], who);
  }

  const lines = desc.map(d => {
    const tag = d.dir === 'out'
      ? `<span class="otc-out">${esc(t('otc.youPay'))}</span>`
      : `<span class="otc-in">${esc(t('otc.youGet'))}</span>`;
    let what = '';
    if (d.kind === 'hac')   what = `${esc(String(d.amount))} HAC`;
    if (d.kind === 'asset') what = `${esc(String(d.amount))} × ${esc(t('otc.serialN', { n: String(d.serial) }))}`;
    if (d.kind === 'hacd')  what = `${esc(t('otc.hacdN', { n: String(d.names) }))}`;
    if (d.kind === 'other') what = esc(String(d.desc || ''));
    // 高亮：收款地址是我吗
    let tail = '';
    if (d.dir === 'in' && d.to && who) {
      tail = (d.to === who)
        ? ` <span class="otc-ok">✓ ${esc(t('otc.toIsYou'))}</span>`
        : ` <span class="otc-bad">⚠ ${esc(t('otc.toNotYou'))}</span>`;
    }
    return `<div class="otc-line">${tag} ${what}${tail}</div>`;
  }).join('');

  box.innerHTML = lines || `<p class="muted">${esc(t('otc.noActions'))}</p>`;
  if (!(S.otcPreview && S.otcPreview.ok)) {
    box.innerHTML += `<p class="muted" style="font-size:12px;margin-top:8px">` +
      `${esc(t('otc.unverified'))}</p>`;
  }
  return box;
}

async function doOtcBuild() {
  if (!S.addr) return log(t('acct.locked'), 'err');
  try {
    const spec = otcBuildSpec();
    S.otcSpec = spec;
    log(t('otc.building'));
    // 1) 生成未签名交易体（不注入私钥）
    const r = await window.api.buildUnsigned({
      mode: 'combo', args: [S.addr, '0'], spec, node: S.cfg.node, gasMax: 99,
    });
    if (!r.ok) return logErr(t('common.buildFail'), r);
    S.otcTx = r.unsigned;
    if (!S.otcTx) return log(t('otc.noUnsigned'), 'err');
    // 2) 翻译
    S.otcPreview = await otcTranslate(S.otcTx);
    log(t('otc.built', { n: String((S.otcTx.length / 2) | 0) }), 'ok');
    renderPanels();
  } catch (e) {
    log(t('otc.buildFail') + esc(String(e.message || e)), 'err');
  }
}

async function doOtcSignMine() {
  if (!S.addr) return log(t('acct.locked'), 'err');
  if (!S.otcTx) return log(t('otc.noTx'), 'warn');
  try {
    const r = await window.api.signRaw({ unsignedHex: S.otcTx });
    if (!r.ok) return logErr(t('otc.signFail'), r);
    const signed = r.signed || r.signedHex;
    if (!signed) return log(t('otc.signFail'), 'err');
    // 若已齐 → 可直接广播；否则提示发给对方
    const partial = (r.partial === true);
    S.otcTx = signed;
    if (partial) {
      log(t('otc.signedPartial'), 'warn');
      await copyToClipboard(signed);
      log(t('otc.copied'), 'ok');
    } else {
      log(t('otc.signedFull'), 'ok');
      const b = await window.api.broadcast({ node: S.cfg.node, hex: signed });
      if (b && b.ok && b.data && b.data.ret === 0) {
        log(t('common.broadcastOk', { h: String(b.data.hash || '').slice(0, 16) }), 'ok');
      } else {
        log(t('common.broadcastFail') + esc(String((b.data && (b.data.err || b.data.error)) || b.error || '')), 'err');
      }
    }
    renderPanels();
  } catch (e) {
    log(t('otc.signFail') + esc(String(e)), 'err');
  }
}

async function doOtcVerifyOther() {
  const el = document.getElementById('otcOtherHex');
  const out = document.getElementById('otcVerifyOut');
  if (!el || !out) return;
  const hex = (el.value || '').trim();
  if (!hex) return;
  out.innerHTML = `<span class="muted">${esc(t('otc.verifying'))}</span>`;
  const tr = await otcTranslate(hex);
  if (!tr.ok) {
    // 翻译失败 → 清空已核实的交易体，签名按钮自然禁用
    S.otcOther = null; S.otcOtherVerified = false;
    out.innerHTML = `<p class="otc-bad">${esc(t('otc.verifyFail'))}</p>`;
    renderPanels();
    return;
  }
  // ⚠ 必须**存下来**：追加签名签的就是这份 hex，不能只渲染到 DOM
  S.otcOther = hex;
  S.otcOtherVerified = true;
  const who = S.addr;
  const lines = (tr.actions || []).map(x => {
    const a = x.raw || {};
    let dir = 'other', what = esc(String(x.desc || ''));
    if (a.hacash)      { dir = a.from === who ? 'out' : 'in'; what = `${esc(String(a.hacash))} HAC`; }
    else if (a.asset)  { dir = a.from === who ? 'out' : 'in';
                         what = `${esc(String(a.asset.amount))} × serial ${esc(String(a.asset.serial))}`; }
    else if (a.diamonds || a.diamond) {
      dir = a.from === who ? 'out' : 'in';
      what = `HACD ${esc(String(a.diamonds || a.diamond))}`;
    }
    const tag = dir === 'out' ? `<span class="otc-out">${esc(t('otc.youPay'))}</span>`
              : dir === 'in'  ? `<span class="otc-in">${esc(t('otc.youGet'))}</span>`
              : `<span class="muted">${esc(t('otc.other'))}</span>`;
    let tail = '';
    if (dir === 'in' && a.to) {
      tail = (a.to === who) ? ` <span class="otc-ok">✓ ${esc(t('otc.toIsYou'))}</span>`
                            : ` <span class="otc-bad">⚠ ${esc(t('otc.toNotYou'))}</span>`;
    }
    return `<div class="otc-line">${tag} ${what}${tail}</div>`;
  }).join('');
  out.innerHTML = lines + `<p class="muted" style="font-size:12px;margin-top:8px">${esc(t('otc.verifyHint'))}</p>`;
  renderPanels();   // 让「追加我的签名」按钮变为可用
}

/**
 * 给**对方的**交易体追加我的签名（我是接受方）。
 *
 * 前置条件：必须已经翻译核实过（`S.otcOtherVerified`）—— 否则就是盲签。
 * 这是双签流程里 B 的那一半，缺了它整条链路走不通。
 */
async function doOtcSignOther() {
  if (!S.addr) return log(t('acct.locked'), 'err');
  if (!S.otcOther) return log(t('otc.noTx'), 'warn');
  if (!S.otcOtherVerified) return log(t('otc.mustVerifyFirst'), 'err');
  try {
    const r = await window.api.signRaw({ unsignedHex: S.otcOther });
    if (!r.ok) return logErr(t('otc.signFail'), r);
    const signed = r.signed || r.signedHex;
    if (!signed) return log(t('otc.signFail'), 'err');
    S.otcOther = signed;
    if (r.partial === true) {
      log(t('otc.signedPartial'), 'warn');
      await copyToClipboard(signed);
      log(t('otc.copied'), 'ok');
      S.otcOtherVerified = false;   // hex 已变，需要重新核实
    } else {
      log(t('otc.signedFull'), 'ok');
      const b = await window.api.broadcast({ node: S.cfg.node, hex: signed });
      if (b && b.ok && b.data && b.data.ret === 0) {
        log(t('common.broadcastOk', { h: String(b.data.hash || '').slice(0, 16) }), 'ok');
      } else {
        log(t('common.broadcastFail') + esc(String((b.data && (b.data.err || b.data.error)) || b.error || '')), 'err');
      }
    }
    renderPanels();
  } catch (e) {
    log(t('otc.signFail') + esc(String(e)), 'err');
  }
}

async function copyToClipboard(text) {
  /* 2026-12-19：优先走主进程 clipboard（不被网页权限策略拦截，win32/mac 都稳）。
     navigator.clipboard 在 file:// + 权限一律 deny 的环境下会抛异常，
     execCommand 兜底在 Electron 里也不可靠，所以先试 IPC。 */
  try {
    if (window.api && window.api.clipboardWrite) {
      const r = await window.api.clipboardWrite(text);
      if (r && r.ok) return;
    }
  } catch (_) { /* 继续兜底 */ }
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    // 兜底：创建临时 textarea
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (_) {}
    document.body.removeChild(ta);
  }
}

/** 复制文本并弹日志（2026-12-19 通用）：点一下按钮复制到剪贴板 + toast 反馈。 */
async function copyAndToast(text) {
  if (!text) return;
  await copyToClipboard(String(text));
  log(t('common.copied'), 'ok');
  toastCopy(t('common.copied'));
}

/** 短暂悬浮提示「已复制」。不依赖外部库，挂到 body 上用 CSS 动画消失。 */
function toastCopy(msg) {
  let el = document.getElementById('_copyToast');
  if (!el) {
    el = document.createElement('div');
    el.id = '_copyToast';
    el.className = 'copy-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg || t('common.copied');
  el.classList.remove('show');
  // 强制重排让动画重新开始
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(el._h);
  el._h = setTimeout(() => el.classList.remove('show'), 1400);
}

/** 生成一个行内复制小按钮（2026-12-19）。
 *  data-copy 携带要复制的值；全局点击委托统一处理。 */
function copyBtn(text) {
  const v = String(text == null ? '' : text);
  if (!v) return '';
  return `<button class="copy-btn" data-copy="${esc(v)}" title="${esc(t('addr.copy'))}">⧉</button>`;
}

/* 全局复制委托：任何 [data-copy] 点击都复制到剪贴板（2026-12-19）。
   用事件委托避免每处重复绑定；preventDefault 防止触发行/卡片点击。 */
document.addEventListener('click', (ev) => {
  const b = ev.target && ev.target.closest ? ev.target.closest('[data-copy]') : null;
  if (!b) return;
  ev.stopPropagation();
  copyAndToast(b.dataset.copy);
});

function renderVaultPage(host) {
  const wrap = document.createElement('div');
  wrap.className = 'vault-wrap';
  host.appendChild(wrap);

  const d = S.vaultData;
  if (!S.addr) {
    wrap.innerHTML = `<div class="card vault-card"><p class="muted">${esc(t('fund.needUnlock'))}</p></div>`;
    return;
  }
  if (!d) {
    wrap.innerHTML = `<div class="card vault-card"><p class="muted">${esc(t('vault.loading'))}</p></div>`;
    refreshVault(true).then(() => renderPanels());
    return;
  }

  /* ⚠ 2026-12-10 修正：未质押 ≠ 持有 − 已质押。
   *
   *   d.hold   = 链上 asset 4001 的余额（还在自己钱包里的股权）
   *   d.staked = 合约 B 里的 sh:<addr>（已质押进去的份额）
   *
   *   两者是**互斥的两堆**，不是"总量与已用"的关系：
   *   质押时股权会从钱包转到合约 B，所以 hold 会自动减少。
   *
   *   原实现写 `Math.max(0, hold - staked)`，在"质押多于钱包余额"时
   *   得出负数被截成 0 —— 实测用户持有 100、质押 1000，界面显示未质押 0，
   *   而正确答案就是钱包里那 100 份。
   *
   *   正确算法：**未质押 = 钱包里还持有的份额**（即 d.hold）。 */
  const unstaked = Math.max(0, Number(d.hold) || 0);
  const fmtHac = (zhu) => (Number(zhu || 0) / 1e8).toFixed(8);
  const fmtN = (n) => Number(n || 0).toLocaleString('en-US');

  // 数据过期提示（设计文档 §9「网络失败」）
  if (d.stale) {
    const st = document.createElement('div');
    st.className = 'vault-stale';
    st.textContent = t('vault.staleData');
    wrap.appendChild(st);
  }

  // ---- ① 我的权益 ----
  const c1 = document.createElement('div');
  c1.className = 'card vault-card';
  c1.innerHTML =
    `<div class="card-hd">${esc(t('vault.holdings'))}</div>` +
    `<div class="proto-grid">` +
      `<div><span class="muted">${esc(t('vault.walletHolds'))}</span><b>${fmtN(d.hold)}</b></div>` +
      `<div><span class="muted">${esc(t('vault.staked'))}</span><b class="gold">${fmtN(d.staked)}</b></div>` +
      `<div><span class="muted">${esc(t('vault.unstaked'))}</span>` +
        `<b class="${unstaked > 0 ? 'warn' : ''}">${fmtN(unstaked)}</b></div>` +
    `</div>`;
  wrap.appendChild(c1);

  // 未质押提示
  if (unstaked > 0) {
    const w = document.createElement('div');
    w.className = 'vault-warn';
    w.innerHTML = `<span>${esc(t('vault.warnUnstaked', { n: fmtN(unstaked) }))}</span>`;
    const btn = document.createElement('button');
    btn.className = 'gold-btn';
    btn.textContent = t('vault.stakeNow');
    btn.onclick = () => openVaultStake(unstaked);
    w.appendChild(btn);
    wrap.appendChild(w);
  }

  // ---- ② 分红 ----
  const hasStake = d.staked > 0;
  const c2 = document.createElement('div');
  c2.className = 'card vault-card dividend' + (hasStake ? '' : ' dim');
  if (!hasStake) {
    c2.innerHTML = `<div class="card-hd">${esc(t('vault.dividend'))}</div>` +
      `<p class="muted">${esc(t('vault.emptyStake'))}</p>`;
  } else {
    c2.innerHTML =
      `<div class="card-hd">${esc(t('vault.dividend'))}</div>` +
      `<div class="proto-grid">` +
        `<div><span class="muted">${esc(t('vault.pendingSettle'))}</span><b>${fmtHac(d.pending)} HAC</b></div>` +
        `<div><span class="muted">${esc(t('vault.pendingWithdraw'))}</span><b>${fmtHac(d.due)} HAC</b></div>` +
      `</div>` +
      `<div class="vault-total">` +
        `<span class="muted">${esc(t('vault.totalClaimable'))}</span>` +
        `<b class="amount primary gold">${fmtHac(d.claimable)} HAC</b>` +
      `</div>`;
    const btn = document.createElement('button');
    btn.className = 'gold-btn wide';
    btn.textContent = t('vault.claimAndWithdraw');
    btn.disabled = d.claimable <= 0;
    btn.onclick = () => doVaultClaim(d.claimable);
    c2.appendChild(btn);
  }
  wrap.appendChild(c2);

  // ---- ③ 全局 ----
  // 每份累计（HAC/份）。
  // ⚠ 2026-11-18 修正：原来是 `rpu / 1e12`，那是 **zhu**（合约里
  //   `mul_div(shares, rpu_delta, RPU_SCALE)` 的单位），当 HAC 显示会大 1e8 倍。
  //   实测数据可验：240 HAC 分给 25 份 → rpu = 9.6e20 → 应为 9.6 HAC/份。
  //   正确换算是 rpu / 1e12（去定点） / 1e8（zhu→HAC） = rpu / 1e20。
  const perShare = d.rpu > 0 ? (d.rpu / 1e20) : 0;
  const c3 = document.createElement('div');
  c3.className = 'card vault-card';
  c3.innerHTML =
    `<div class="card-hd">${esc(t('vault.global'))}</div>` +
    `<div class="proto-grid">` +
      `<div><span class="muted">${esc(t('vault.totalDividend'))}</span><b>${fmtHac(d.totdiv)} HAC</b></div>` +
      `<div><span class="muted">${esc(t('vault.rentReserve'))}</span><b>${fmtHac(d.reserve)} HAC</b></div>` +
      `<div><span class="muted">${esc(t('vault.perShare'))}</span><b>${perShare.toFixed(8)}</b></div>` +
    `</div>`;
  wrap.appendChild(c3);

  // ---- 操作区 ----
  const ops = document.createElement('div');
  ops.className = 'vault-ops';
  const b1 = document.createElement('button');
  b1.className = 'gold-btn'; b1.textContent = t('vault.stake');
  b1.onclick = () => openVaultStake(unstaked || d.hold);
  const b2 = document.createElement('button');
  b2.className = 'ghost'; b2.textContent = t('vault.unstake');
  b2.disabled = d.staked <= 0;
  b2.onclick = () => openVaultUnstake(d.staked);
  const b3 = document.createElement('button');
  b3.className = 'ghost'; b3.textContent = t('vault.refresh');
  b3.onclick = async () => { await refreshVault(true); renderPanels(); };
  ops.appendChild(b1); ops.appendChild(b2); ops.appendChild(b3);
  wrap.appendChild(ops);

  // ---- ④ 股权转让（原独立页签「股权交易」，2026-11-18 并入本页）----
  //
  // 为什么合并：两者是同一件事的两面 —— 上面管"持有份额怎么分红"，
  // 下面管"份额怎么转让"。分两个页签时用户要来回切，而且"股权交易"
  // 这个页签名本身不说明它和分红的关系。
  //
  // 实现上直接复用 renderOtcPage(host)：它只往 host 里 append 卡片，
  // 不依赖自己是独立页签；内部的 renderPanels() 重绘也仍是本页，无副作用。
  const otcHost = document.createElement('div');
  otcHost.className = 'vault-otc-section';
  otcHost.dataset.title = t('vault.otcSection');   // CSS ::before 显示
  wrap.appendChild(otcHost);
  renderOtcPage(otcHost);
}

function renderFundPanel(host) {
  // ① 顶部：合约内余额（PC 端独有，网页端没有）
  const bal = document.createElement('div');
  bal.className = 'card';
  bal.style.marginBottom = 'var(--sp-3)';
  bal.innerHTML = `<div class="card-hd">${t('fund.inContract')}</div>` +
    `<div class="proto-grid" id="fundBal"><span class="muted">${t('ov.loading')}</span></div>`;
  host.appendChild(bal);
  (async () => {
    const el = bal.querySelector('#fundBal');
    if (!S.addr) { el.innerHTML = `<span class="muted">${t('fund.needUnlock')}</span>`; return; }
    // ⚠ 2026-11-20 修复：这里原来调 protocolOverview，读 d.balHac / d.balDs ——
    //   但 protocolOverview 返回的是池子/LP/借贷那一组字段，**根本没有 balHac/balDs**，
    //   所以两项永远是 undefined，界面只显示 "—"。
    //
    //   合约内余额的两个字段实际来自 asset:overview（它单独 sandboxcall 了
    //   balance_hac 与 balance_ds）：
    //     hacPoints  ← balance_hac（HAC 积分，名义值）
    //     due        ← balance_ds （hacds 配额）
    const r = await window.api.assetOverview({ node: S.cfg.node, contract: S.cfg.contract, address: S.addr });
    if (!r.ok) { el.innerHTML = '<span class="qerr">' + esc(r.error) + '</span>'; return; }
    const d = r.data || {};
    el.innerHTML = [
      [t('fund.hacCredit'), d.hacPoints == null ? '—' : hacOf(d.hacPoints)],
      [t('fund.dsQuota'), d.due == null ? '—' : rawHacds(d.due, true)],
    ].map(([k, v]) => `<div class="proto-item"><span class="pk">${esc(k)}</span><span class="pv">${esc(v)}</span></div>`).join('');
  })();

  // ② 双卡：左 HAC 充提 / 右 hacds 充提
  const wrap = document.createElement('div');
  wrap.className = 'grid-2';
  wrap.innerHTML = `
    <div class="card">
      <div class="card-hd">${t('fund.hacTitle')}</div>

      <label class="field-label">${t('fund.hacIn')}</label>
      <input class="field-input mono" id="fundHacIn" type="text" placeholder="0.0" inputmode="decimal">
      <button class="btn-primary" id="btnFundHacIn" style="width:100%;margin-top:var(--sp-2)">${t('fund.doHacIn')}</button>

      <label class="field-label" style="margin-top:var(--sp-5)">${t('fund.hacOut')}</label>
      <input class="field-input mono" id="fundHacOut" type="text" placeholder="0.0" inputmode="decimal">
      <button class="btn-ghost" id="btnFundHacOut" style="width:100%;margin-top:var(--sp-2)">${t('fund.doHacOut')}</button>
    </div>

    <div class="card">
      <div class="card-hd">${t('fund.dsTitle')}</div>

      <label class="field-label">${t('fund.dsIn')}</label>
      <input class="field-input mono" id="fundDsIn" type="text" placeholder="0" inputmode="decimal">
      <button class="btn-primary" id="btnFundDsIn" style="width:100%;margin-top:var(--sp-2)">${t('fund.doDsIn')}</button>

      <label class="field-label" style="margin-top:var(--sp-5)">${t('fund.dsOut')}</label>
      <input class="field-input mono" id="fundDsOut" type="text" placeholder="0" inputmode="decimal">
      <button class="btn-ghost" id="btnFundDsOut" style="width:100%;margin-top:var(--sp-2)">${t('fund.doDsOut')}</button>

      <div class="note" style="margin-top:var(--sp-5);font-size:12.5px">
        ${t('fund.hacdNote')}
        <button class="ghost" id="goHacdFromFund" style="margin-left:8px">${t('fund.goHacd')}</button>
      </div>
    </div>`;
  host.appendChild(wrap);

  // ③ 事件
  const on = (sel, fn) => { const el = wrap.querySelector(sel); if (el) el.onclick = fn; };

  /** 四种充提：都走原生转账动作 */
  const doFund = async (kind) => {
    if (!S.addr) return log(t('acct.locked'), 'err');
    if (S.busy) return;
    const cfg = {
      'hac-in':  { input: '#fundHacIn',  sub: 'hac-to',        labelKey: 'fund.doHacIn',  unit: 'hac' },
      'hac-out': { input: '#fundHacOut', sub: 'hac-from-to',   labelKey: 'fund.doHacOut', unit: 'hac' },
      'ds-in':   { input: '#fundDsIn',   sub: 'asset-to',      labelKey: 'fund.doDsIn',   unit: 'atoms' },
      'ds-out':  { input: '#fundDsOut',  sub: 'asset-from-to', labelKey: 'fund.doDsOut',  unit: 'atoms' },
    }[kind];
    if (!cfg) return;
    const raw = (wrap.querySelector(cfg.input).value || '').trim();
    if (!raw || Number(raw) <= 0) return log(t('fund.needAmt'), 'warn');

    S.busy = true;
    try {
      log(t('fund.building'));
      const args = [S.addr, '0', cfg.sub];
      if (cfg.sub.endsWith('from-to')) args.push(S.cfg.contract);          // from = 合约
      args.push(kind.endsWith('-in') ? S.cfg.contract : S.addr);           // to
      if (cfg.unit === 'hac') args.push(raw);
      else { args.push(HACDS_SERIAL); args.push(String(Math.floor(Number(raw)))); }

      const res = await window.api.buildTx({
        mode: 'transfer', args, keyPath: S.keyPath, fee: null, gasMax: null,
        node: S.cfg.node, contract: S.cfg.contract,
      });
      if (!res.ok) throw res;
      S.pending = res; showPreview(res);
      log(t(cfg.labelKey) + ' — ' + t('common.signed', { n: res.signedBytes || res.txbytes }), 'ok');
    } catch (e) {
      logErr(t('fund.fail'), e);
    } finally { S.busy = false; }
  };

  on('#btnFundHacIn',  () => doFund('hac-in'));
  on('#btnFundHacOut', () => doFund('hac-out'));
  on('#btnFundDsIn',   () => doFund('ds-in'));
  on('#btnFundDsOut',  () => doFund('ds-out'));
  on('#goHacdFromFund', () => goTab('hacd'));

  /* ④ 金库分红（2026-12-10 从独立页签并入本页）
   *   只有持有或质押过 3001 股份才渲染，否则整块不出现。
   *   分红是"资金"的一部分：钱在合约里躺着，属于用户的资产。 */
  if (vaultVisible()) {
    const vaultHost = document.createElement('div');
    vaultHost.id = 'vaultInFund';
    host.appendChild(vaultHost);
    try { renderVaultPage(vaultHost); } catch (e) {
      console.warn('[vault] 渲染失败:', e && e.message);
      vaultHost.remove();
    }
  }
}

// ---- 工具页：查询 / 运维 / 高级 ----
//
// 子面板（renderQueryPanel / renderLiqPanel / renderComboPanel / renderOfflinePanel）
// 都各自生成带 <h3> 的 card，所以这里**只加分组小标题**，不再包一层 card，
// 否则会出现「工具标题 + 子面板标题」两个 h3 叠在一起。
function renderToolsPanel(host) {
  // 工具页用「分组选择器」，而不是把所有内容平铺一页。
  // 一页全展开会有 8+ 张卡片，滚动很长且找不到东西。
  const GROUPS = [
    { id: 'query',    labelKey: 'tools.query' },
    { id: 'ops',      labelKey: 'tools.ops' },
    { id: 'rent',     labelKey: 'tools.rent' },
    { id: 'keeper',   labelKey: 'tools.keeper' },
    { id: 'local',    labelKey: 'tools.local' },
    { id: 'advanced', labelKey: 'tools.advanced' },
  ];
  if (!GROUPS.some(g => g.id === S.toolsGroup)) S.toolsGroup = 'query';

  // 选择器
  const bar = document.createElement('div');
  bar.className = 'card';
  bar.style.padding = '10px 14px';
  bar.innerHTML = GROUPS.map(g =>
    `<button class="ghost" data-tg="${g.id}" style="margin-right:8px${S.toolsGroup === g.id ? ';font-weight:600' : ''}">${t(g.labelKey)}</button>`
  ).join('');
  host.appendChild(bar);
  bar.querySelectorAll('[data-tg]').forEach(b => {
    b.onclick = () => { S.toolsGroup = b.dataset.tg; renderPanels(); };
  });

  const g = S.toolsGroup;
  if (g === 'query') { renderQueryPanel(host); return; }
  if (g === 'advanced') { renderComboPanel(host); renderOfflinePanel(host); return; }
  if (g === 'rent') { renderRentPanel(host); return; }
  if (g === 'keeper') { renderKeeperPanel(host); return; }
  if (g === 'local') { renderLocalNodePanel(host); return; }

  // ---- ops：金库清扫 + 清算监控 ----
  const TREASURY = '1FbwjELGMmaomNQq3ZZ6hdgQ17GRGwzAzK';
  const treCard = document.createElement('div');
  treCard.className = 'card';
  treCard.innerHTML = `<h3>${t('liq.secTre')}</h3>` +
    `<div class="proto-grid" id="toolsTreGrid"><span class="muted">${t('ov.loading')}</span></div>` +
    `<div class="hint" id="toolsTreHint"></div>`;
  host.appendChild(treCard);
  treCard.querySelector('#toolsTreHint').textContent = t('liq.treHint', { a: TREASURY });
  (async () => {
    readCfgFromUI();
    const el = treCard.querySelector('#toolsTreGrid');
    const r = await window.api.liqTreasury({ node: S.cfg.node, contract: S.cfg.contract, caller: S.addr });
    if (!r.ok) { el.innerHTML = '<span class="qerr">' + esc(r.error) + '</span>'; return; }
    el.innerHTML = [[t('liq.treHac'), hacOf(r.hac)], [t('liq.treDs'), rawHacds(r.ds, true)]]
      .map(([k, v]) => '<div class="proto-row"><span class="k">' + k + '</span><span class="v">' + (v == null ? '—' : v) + '</span></div>').join('');
    window._treasuryCache = r;
  })();
  OPS.filter(o => o.tab === 'tools').forEach(op => host.appendChild(opCard(op)));
  renderLiqPanel(host);
}

/**
 * 续租面板（storage 键续期）。
 *
 * 为什么需要：Hacash 的 storage 是按租期计费的，键到期后 storage_load 会
 * 报 StorageNotActive(108)，导致该用户所有操作整笔回滚。所以账本键必须持续续租。
 *
 * 关键约束（合约 rent_keys）：
 *   · 入参是**原始键字节的连排**（如 "u:" + 地址21字节），钱包自己拼不出来
 *     —— 必须从索引器 /rent_batches 取。
 *   · 同批键必须**等长**（klen 一致），所以索引器按长度分组。
 *   · 单笔上限 RENT_MAX_KEYS = 10 键（storage 单桶 111,911 的限制）。
 *   · period 必须 >= 300 且 <= 3000，否则合约返回 62/63。
 *   · rent_keys **有报酬**（0.07 HAC/键，从 tre:hac 出），任何人可调。
 *   · topup_keys **无报酬**，用于首注后把新键从 100 期补到 300 期。
 */
/**
 * 续租批次的剩余租期标签（PC 钱包）。
 *
 * health 来自索引器估算（授予租期 − 距上次续租），链上查不到精确值：
 *   known=true  → 「剩余 N 天」，余量少时变红
 *   known=false → 「租期未知」，**不要**显示成健康
 */
function rentHealthHtml(h) {
  if (!h) return '';
  if (!h.known) return ' <span class="muted" style="font-size:12px">· 租期未知</span>';
  const d = Number(h.remain_days);
  if (!isFinite(d)) return '';
  const color = d <= 0 ? 'var(--danger,#bf616a)' : (d <= 30 ? 'var(--warn,#d08770)' : 'var(--text-faint)');
  /* 区分「精确」与「估算」（2026-12-25）。
     精确 = 有续租记录（keeper 或钱包写入），时间基准可靠；
     估算 = 完全没有记录，按协议初始 100 期倒推，只是下限参考。
     不区分的话用户会以为估算是实测值，误判「还有很多时间」。 */
  const estimated = (h.basis === 'estimated');
  const txt = d <= 0
    ? `· 已过期 ${Math.abs(d).toFixed(0)} 天`
    : `· ${estimated ? '估计剩余' : '剩余约'} ${d.toFixed(0)} 天`;
  const tail = estimated
    ? '<span class="muted" style="font-size:11px"> (估算)</span>'
    : '';
  const tip = estimated
    ? `title="${h.note || '未找到续租记录'}"`
    : `title="上次续租距今 ${h.elapsed_days ?? '?'} 天"`;
  return ` <span style="font-size:12px;color:${color}" ${tip}>${txt}${tail}</span>`;
}

/**
 * 本地全节点面板（2026-12-09）。
 *
 * 一键把 fullnode / 索引器 / 构建服务 / keeper 全部拉起来，只监听 127.0.0.1。
 * 用户不需要懂这些是什么 —— 面板只说三件事：
 *   1. 现在是什么状态（同步中 / 就绪 / 未启动）
 *   2. 链数据存在哪、占多大
 *   3. 节点版本，以及能不能更新
 */
/**
 * Keeper 页签（2026-12-09）。
 *
 * 一键续租：用自己的余额和私钥，定期把合约的存储键续上。
 * 不续的后果：键过期 → 所有相关操作整笔回滚（StorageNotActive 108）。
 *
 * ⚠ 这是持续花钱的操作（gas + 每键报酬），必须让用户看清成本再开。
 */
function renderKeeperPanel(host) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <h3>${t('keeper.title')}</h3>
    <p class="muted" style="font-size:13px;line-height:1.7;margin-bottom:12px">
      ${t('keeper.desc')}
    </p>
    <div class="proto-grid" id="keeperStateGrid">
      <span class="muted">${t('ov.loading')}</span>
    </div>
    <div class="note warning mt-3" style="font-size:12.5px">
      ${t('keeper.costNote')}
    </div>
    <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
      <button class="primary" id="keeperStart">${t('keeper.start')}</button>
      <button class="ghost" id="keeperStop">${t('keeper.stop')}</button>
    </div>
    <div class="muted" id="keeperHint" style="font-size:12.5px;margin-top:10px"></div>`;
  host.appendChild(card);

  const grid = card.querySelector('#keeperStateGrid');
  const hint = card.querySelector('#keeperHint');

  const STATE_TXT = {
    stopped: t('keeper.stopped'), starting: t('keeper.starting'),
    ready: t('keeper.running'), failed: t('keeper.failed'),
  };

  function render(st) {
    st = st || {};
    const k = st.keeper || 'stopped';
    grid.innerHTML =
      `<div class="proto-item"><span class="pk">${t('keeper.status')}</span>` +
      `<span class="pv" style="color:${
        k === 'ready' ? 'var(--ok,#a3be8c)' :
        k === 'failed' ? 'var(--danger,#bf616a)' : 'inherit'}">${
        STATE_TXT[k] || k}</span></div>` +
      `<div class="proto-item"><span class="pk">${t('keeper.account')}</span>` +
      `<span class="pv mono" style="font-size:12px">${S.addr || '—'}</span></div>`;

    const sb = card.querySelector('#keeperStart');
    const tb = card.querySelector('#keeperStop');
    if (sb) sb.disabled = (k === 'ready' || k === 'starting');
    if (tb) tb.disabled = (k === 'stopped');

    // 未解锁时提示
    if (!S.addr && sb) { sb.disabled = true; hint.textContent = t('keeper.needUnlock'); }
  }

  window.api.localNodeState().then(render).catch(() => render({}));
  if (window.__keeperUnsub) { try { window.__keeperUnsub(); } catch (e) {} }
  window.__keeperUnsub = window.api.onLocalNodeState(render);

  card.querySelector('#keeperStart').onclick = async () => {
    if (!S.addr) { hint.textContent = t('keeper.needUnlock'); return; }
    hint.textContent = t('keeper.starting');
    try {
      const r = await window.api.startKeeper({
        contract: S.cfg.contract,
        interval: 1800,     // 30 分钟一轮
        period: 3000,       // 与服务器一致
      });
      if (r && r.ok) {
        hint.textContent = t('keeper.started');
      } else {
        hint.textContent = t('keeper.err') + (r && r.error || '');
      }
    } catch (e) {
      hint.textContent = t('keeper.err') + (e.message || e);
    }
  };

  card.querySelector('#keeperStop').onclick = async () => {
    try {
      await window.api.stopKeeper();
      hint.textContent = t('keeper.stopped');
    } catch (e) {
      hint.textContent = t('keeper.err') + (e.message || e);
    }
  };
}

function renderLocalNodePanel(host) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `
    <h3>${t('local.title')}</h3>
    <p class="muted" style="font-size:13px;line-height:1.7;margin-bottom:12px">
      ${t('local.desc')}
    </p>
    <div class="proto-grid" id="localStateGrid">
      <span class="muted">${t('ov.loading')}</span>
    </div>
    <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
      <button class="primary" id="localStart">${t('local.start')}</button>
      <button class="ghost" id="localStop">${t('local.stop')}</button>
      <button class="ghost" id="localCheckUpd">${t('local.checkUpdate')}</button>
    </div>
    <div class="muted" id="localHint" style="font-size:12.5px;margin-top:10px"></div>
    <div class="muted" id="localLog" style="font-size:12px;margin-top:10px;
         max-height:160px;overflow:auto;font-family:var(--mono);
         background:var(--bg-elev);padding:8px;border-radius:6px"></div>`;
  host.appendChild(card);

  const grid = card.querySelector('#localStateGrid');
  const hint = card.querySelector('#localHint');
  const logBox = card.querySelector('#localLog');

  const STATE_TXT = {
    stopped: '未启动', starting: '启动中…', syncing: '同步中',
    ready: '就绪', failed: '失败',
  };
  const STATE_COLOR = {
    stopped: 'var(--text-faint)', starting: 'var(--warn,#d08770)',
    syncing: 'var(--warn,#d08770)', ready: 'var(--ok,#a3be8c)',
    failed: 'var(--danger,#bf616a)',
  };

  function render(st) {
    st = st || {};
    const row = (k, v, color) =>
      `<div class="proto-item"><span class="pk">${k}</span>` +
      `<span class="pv" style="color:${color || 'inherit'}">${v}</span></div>`;
    grid.innerHTML = [
      row(t('local.node'), STATE_TXT[st.node] || st.node || '—', STATE_COLOR[st.node]),
      row(t('local.height'), st.height != null ? String(st.height) : '—'),
      row(t('local.indexer'), STATE_TXT[st.indexer] || st.indexer || '—', STATE_COLOR[st.indexer]),
      row(t('local.build'), STATE_TXT[st.build] || st.build || '—', STATE_COLOR[st.build]),
      row(t('local.keeper'), STATE_TXT[st.keeper] || st.keeper || '—', STATE_COLOR[st.keeper]),
    ].join('');

    const startBtn = card.querySelector('#localStart');
    const stopBtn = card.querySelector('#localStop');
    if (startBtn) startBtn.disabled = !!st.enabled;
    if (stopBtn) stopBtn.disabled = !st.enabled;

    if (st.node === 'syncing') {
      hint.textContent = t('local.syncingHint');
    } else if (st.error) {
      hint.textContent = t('local.err') + st.error;
    } else {
      hint.textContent = '';
    }
  }

  function appendLog(line) {
    if (!logBox) return;
    const div = document.createElement('div');
    div.textContent = line;
    logBox.appendChild(div);
    // 只保留最后 200 行，避免无限增长拖慢渲染
    while (logBox.childNodes.length > 200) logBox.removeChild(logBox.firstChild);
    logBox.scrollTop = logBox.scrollHeight;
  }

  // 初始状态
  window.api.localNodeState().then(render).catch(() => render({}));
  window.api.localNodeInfo().then((info) => {
    if (info && info.dataDir) {
      hint.textContent = t('local.dataDir') + info.dataDir + '  (' + info.sizeHuman + ')';
    }
  }).catch(() => {});

  // 订阅状态与日志（返回的取消函数在面板销毁时没有钩子，这里只做一次性绑定；
  // 重复进入面板会重复绑定，所以先把旧监听清掉）
  if (window.__localNodeUnsub) {
    try { window.__localNodeUnsub(); } catch (e) { /* 忽略 */ }
  }
  const offState = window.api.onLocalNodeState(render);
  const offLog = window.api.onLocalNodeLog(appendLog);
  window.__localNodeUnsub = () => { offState && offState(); offLog && offLog(); };

  card.querySelector('#localStart').onclick = async () => {
    hint.textContent = t('local.starting');
    try {
      const st = await window.api.localNodeStart({
        contract: S.cfg.contract,
      });
      render(st);
      if (st && st.error) hint.textContent = t('local.err') + st.error;
    } catch (e) {
      hint.textContent = t('local.err') + (e.message || e);
    }
  };

  card.querySelector('#localStop').onclick = async () => {
    try {
      const st = await window.api.localNodeStop();
      render(st);
      hint.textContent = t('local.stopped');
    } catch (e) {
      hint.textContent = t('local.err') + (e.message || e);
    }
  };

  card.querySelector('#localCheckUpd').onclick = async () => {
    hint.textContent = t('local.checking');
    try {
      const r = await window.api.checkNodeUpdate();
      const info = r && r.info || {};
      const res = r && r.result || {};
      if (res.upToDate) {
        hint.textContent = t('local.upToDate', { v: info.currentVersion || '?' });
      } else if (res.downloaded) {
        hint.textContent = t('local.downloaded', { v: res.version });
      } else {
        hint.textContent = t('local.checkFail') + (res.reason || '');
      }
    } catch (e) {
      hint.textContent = t('local.err') + (e.message || e);
    }
  };
}

function renderRentPanel(host) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML =
    `<h3>${t('rent.title')}</h3>` +
    `<p class="desc">${t('rent.desc')}</p>` +
    `<div class="proto-grid" id="rentStat"><span class="muted">${t('ov.loading')}</span></div>` +
    `<div class="row" style="margin-top:10px">` +
      `<button class="primary" id="rentLoad">${t('rent.load')}</button>` +
      `<button id="rentDo" disabled>${t('rent.do')}</button>` +
      `<span class="hint" id="rentHint"></span>` +
    `</div>` +
    `<div id="rentBatches" style="margin-top:12px"></div>`;
  host.appendChild(card);

  const btnLoad = card.querySelector('#rentLoad');
  const btnDo = card.querySelector('#rentDo');
  const hint = card.querySelector('#rentHint');
  const stat = card.querySelector('#rentStat');
  const listBox = card.querySelector('#rentBatches');
  let batches = [];

  // ① 先从索引器拉续租批次
  btnLoad.onclick = async () => {
    readCfgFromUI();
    btnLoad.disabled = true;
    hint.textContent = t('rent.loading');
    try {
      /* 走主进程 → 强制本地索引器（2026-12-25）。
         /rent_batches 依赖本地索引器的地址台账 + keeper_health.json，
         远程 indexer.hacds.com 只有公开数据，health 全是 known:false，
         界面会永远显示「租期未知」。所以这里不能直接打 S.cfg.indexer。 */
      const r = await window.api.rentBatches({ max: 10 });
      if (!r.ok) {
        if (r.needLocalIndexer) {
          const st = r.state || {};
          hint.innerHTML = `<span style="color:var(--amber)">${t('rent.needLocal')}</span>`;
          listBox.innerHTML = `<div class="warnbox" style="margin-top:8px">${t('rent.needLocalDesc')}</div>`;
          btnDo.disabled = true;
          return;
        }
        hint.textContent = t('rent.loadFail') + (r.error || '');
        return;
      }
      // 实测返回：{ ret, batches:[{klen,blob,count,keys,health}], total, ... }
      const all = (r.data && r.data.batches) || [];
      // ⚠ 只列「剩余租期 ≤ RENT_HEALTHY_DAYS 天」的批次。
      //   链上查不到精确 live 值，索引器用「授予租期 − 距上次续租」估算。
      //   known=false（keeper 未跑过 / 新键无记录）→ **仍然列出**，
      //   因为"不知道"不等于"安全"。
      const RENT_HEALTHY_DAYS = 100;
      batches = all.filter(b => {
        const h = b.health || {};
        if (!h.known) return true;
        return (h.remain_days == null) || (h.remain_days <= RENT_HEALTHY_DAYS);
      });
      const total = batches.reduce((a, b) => a + (b.count || 0), 0);
      stat.innerHTML = `<div class="proto-item"><span class="pk">${t('rent.batchCount')}</span><span class="pv">${batches.length}</span></div>`
        + `<div class="proto-item"><span class="pk">${t('rent.keyTotal')}</span><span class="pv">${total}</span></div>`;
      if (!batches.length) {
        /* 两种「空」要分开说（2026-12-25）：
           · 索引器压根没数据     → 台账里还没有地址（用户该去查索引器）
           · 有数据但都健康       → 无需操作（这是好消息，不该显示成异常）
           原来先写 rent.empty 再改 hint，列表区永远是「台账里还没有地址」，
           有数据时也这么显示，看着像故障。 */
        if (all.length) {
          listBox.innerHTML = `<div class="okbox">${t('rent.allHealthy', { days: RENT_HEALTHY_DAYS })}</div>`;
          hint.textContent = t('rent.healthSummary', { n: all.length, days: RENT_HEALTHY_DAYS });
        } else {
          listBox.innerHTML = `<div class="muted">${t('rent.empty')}</div>`;
          hint.textContent = '';
        }
        return;
      }
      listBox.innerHTML = batches.map((b, i) =>
        `<div class="proto-row"><span class="k">#${i + 1}</span>` +
        `<span class="v">klen=${b.klen} · ${b.count} ${t('rent.keys')}${rentHealthHtml(b.health)}</span></div>`).join('');
      btnDo.disabled = false;
      hint.textContent = t('rent.ready', { n: batches.length })
        + ((r.data && r.data.truncated) ? ' ' + t('rent.truncated') : '');
    } catch (e) {
      hint.textContent = t('rent.loadFail') + (e.message || e);
    } finally { btnLoad.disabled = false; }
  };

  // ② 生成续租交易（逐批构建，交给统一的预览+签名流程）
  //
  // 复用 buildTx + showPreview：钱包不自动广播，用户在预览卡里确认后签名。
  // 逐批是因为合约单笔上限 10 键；每批单独确认，出问题容易定位。
  btnDo.onclick = async () => {
    if (!S.addr) { log(t('acct.locked'), 'err'); return; }
    if (!batches.length) return;
    btnDo.disabled = true;
    try {
      let built = 0;
      for (let i = 0; i < batches.length; i++) {
        const b = batches[i];
        // rent_keys(keys: bytes, klen: u128, period: u128)
        // keys 是连排的原始键字节（hex），klen 决定合约如何切分；period 取 300（RENT_PERIOD）
        const params = `${b.blob}:bytes,${b.klen}:u128,300:u128`;
        hint.textContent = t('rent.sending', { i: i + 1, n: batches.length });
        const res = await window.api.buildTx({
          mode: 'call',
          args: [S.addr, '0', S.cfg.contract, 'rent_keys', params],
          keyPath: S.keyPath, fee: null, gasMax: null,
          node: S.cfg.node, contract: S.cfg.contract,
        });
        if (!res.ok) {
          log(t('rent.failOne', { i: i + 1 }) + (res.error || ''), 'err');
          continue;
        }
        built++;
        S.pending = res;
        /* 记下「本笔续租了哪些批次」，广播成功后写入 keeper_health.json
         * （2026-12-25）。不记的话界面永远显示「租期未知」—— 键续上了，
         * 但索引器不知道什么时候续的。 */
        S._pendingRent = { period: 300, klen: b.klen, count: b.count };
        showPreview(res);
        log(t('rent.built', { i: i + 1, n: batches.length }), 'ok');
        // 多批时只生成第一笔，避免一次弹出多张预览卡；
        // 用户签完再点一次「生成」拿下一批。
        if (batches.length > 1) { hint.textContent = t('rent.oneAtATime'); break; }
      }
      if (built === 1 && batches.length === 1) hint.textContent = t('rent.builtOne');
    } catch (e) {
      logErr(t('common.buildFail'), e);
    } finally { btnDo.disabled = false; }
  };
}

// ---- 离线签名面板 ----
function renderOfflinePanel(host) {
  // ---- ① 构建未签名交易体（离线，无需私钥）----
  const build = document.createElement('div'); build.className = 'card';
  build.innerHTML =
    '<h3>' + t('off.buildTitle') + '</h3>' +
    '<p class="desc">' + t('off.buildDesc') + '</p>' +
    '<div class="grid">' +
      '<div class="field"><label>' + t('off.mainAddr') + '</label>' +
        '<input data-b="main" value="' + (S.addr || '') + '"></div>' +
      '<div class="field"><label>' + t('off.kind') + '</label>' +
        '<select data-b="kind">' +
          '<option value="transfer">' + t('off.kTransfer') + '</option>' +
          '<option value="call">' + t('off.kCall') + '</option>' +
          '<option value="combo">' + t('off.kCombo') + '</option>' +
        '</select></div>' +
    '</div>' +
    '<div class="grid" id="bTransfer">' +
      '<div class="field"><label>' + t('off.trType') + '</label>' +
        '<select data-b="trtype">' +
          '<option value="hac-to">hac-to</option>' +
          '<option value="hac-from-to">hac-from-to</option>' +
          '<option value="asset-to">asset-to</option>' +
          '<option value="asset-from-to">asset-from-to</option>' +
        '</select></div>' +
      '<div class="field"><label>' + t('off.trTo') + '</label><input data-b="trto"></div>' +
      '<div class="field"><label>' + t('off.trAmt') + '</label><input data-b="tramt" placeholder="1:248 / hacds 100000000"></div>' +
    '</div>' +
    '<div class="grid" id="bCall" hidden>' +
      '<div class="field"><label>' + t('off.cFn') + '</label><input data-b="cfn" placeholder="swap_hac_to_ds"></div>' +
      '<div class="field"><label>' + t('off.cParams') + '</label><input data-b="cparams" placeholder="1000000:u128,0:u128"></div>' +
    '</div>' +
    '<div class="field" id="bCombo" hidden><label>' + t('off.comboSpec') + '</label>' +
      '<textarea data-b="combo" rows="6" spellcheck="false" style="width:100%;background:var(--panel2);border:1px solid var(--line);color:var(--fg);border-radius:8px;padding:8px;font-family:Consolas,monospace;font-size:12px"></textarea>' +
      '<div class="hint">' + t('off.comboHint') + '</div></div>' +
    '<div class="row"><button id="offBuild" class="primary">' + t('off.buildBtn') + '</button>' +
      '<button id="offBuildSign" class="ghost">' + t('off.buildSignBtn') + '</button></div>';
  host.appendChild(build);

  const bsel = build.querySelector('[data-b="kind"]');
  bsel.onchange = function () {
    build.querySelector('#bTransfer').hidden = bsel.value !== 'transfer';
    build.querySelector('#bCall').hidden = bsel.value !== 'call';
    build.querySelector('#bCombo').hidden = bsel.value !== 'combo';
  };
  const bv = (k) => { const e = build.querySelector('[data-b="' + k + '"]'); return e ? e.value.trim() : ''; };
  let pending = null;

  async function doBuild() {
    const main = bv('main') || S.addr;
    if (!main) return log(t('off.needMain'), 'err');
    const kind = bv('kind');
    if (kind === 'combo') {
      let obj;
      try { obj = JSON.parse(bv('combo')); } catch (e) { return log(t('off.badJson') + e.message, 'err'); }
      const r = await window.api.buildUnsigned({ mode: 'combo', args: [main, '0'], spec: obj, contract: S.cfg.contract });
      if (!r.ok) return logErr(t('common.buildFail'), r);
      pending = r; fill(r); return;
    }
    let mode, args;
    if (kind === 'call') {
      const fn = bv('cfn'); if (!fn) return log(t('off.needArgs'), 'err');
      mode = 'call'; args = [main, '0', S.cfg.contract, fn, bv('cparams') || '-'];
    } else {
      const tt = bv('trtype'), to = bv('trto'), amt = bv('tramt');
      if (!to || !amt) return log(t('off.needArgs'), 'err');
      mode = 'transfer';
      if (tt === 'hac-to') args = [main, '0', 'hac-to', to, amt];
      else if (tt === 'hac-from-to') args = [main, '0', 'hac-from-to', main, to, amt];
      else if (tt === 'asset-to') args = [main, '0', 'asset-to', to, HACDS_SERIAL, amt.replace('hacds', '').trim()];
      else args = [main, '0', 'asset-from-to', main, to, HACDS_SERIAL, amt.replace('hacds', '').trim()];
    }
    const r = await window.api.buildUnsigned({ mode: mode, args: args, contract: S.cfg.contract });
    if (!r.ok) return logErr(t('common.buildFail'), r);
    pending = r; fill(r);
  }
  function fill(r) {
    const box = document.querySelector('#offUnsigned');
    if (box) box.value = '0x' + (r.unsigned || '');
    log(t('off.built', { n: r.txbytes || '?' }), 'ok');
  }
  build.querySelector('#offBuild').onclick = doBuild;
  build.querySelector('#offBuildSign').onclick = async () => { await doBuild(); if (pending) document.querySelector('#offSign').click(); };

  // ---- ② 签名 + 校验 + 翻译 + 广播 ----
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML =
    '<h3>' + t('off.title') + '</h3>' +
    '<p class="desc">' + t('off.desc') + '</p>' +
    '<div class="grid">' +
      '<div class="field"><label>' + t('off.unsigned') + '</label><input id="offUnsigned"></div>' +
      '<div class="field"><label>' + t('off.signed') + '</label><input id="offSigned"></div>' +
    '</div>' +
    '<div class="row">' +
      '<button id="offSign" class="primary">' + t('off.sign') + '</button>' +
      '<button id="offCheck" class="ghost">' + t('off.check') + '</button>' +
      '<button id="offTranslate" class="ghost">' + t('off.translate') + '</button>' +
      '<button id="offBroadcast" class="ghost">' + t('off.broadcast') + '</button>' +
      '<button id="offQr" class="ghost">' + t('qr.show') + '</button>' +
    '</div>' +
    '<div id="offQrBox" style="margin-top:10px" hidden></div>';
  host.appendChild(card);
  const get = (id) => document.querySelector('#' + id).value.trim().replace(/^0x/, '');
  card.querySelector('#offSign').onclick = async () => {
    readCfgFromUI();
    const u = get('offUnsigned'); if (!u) return log(t('off.needUnsigned'), 'err');
    const r = await window.api.signRaw({ unsignedHex: u, keyPath: S.keyPath });
    if (!r.ok) return logErr(t('off.needUnsigned'), r);
    document.querySelector('#offSigned').value = '0x' + r.signed;
    log(t('common.signed', { n: r.signedBytes || r.txbytes }), 'ok');
  };
  card.querySelector('#offCheck').onclick = async () => {
    readCfgFromUI();
    const u = get('offUnsigned'); if (!u) return log(t('off.needUnsigned'), 'err');
    const r = await window.api.checkTx({ node: S.cfg.node, hex: u });
    if (r.ok) log(t('common.checkRet', { r: (r.data || {}).ret }), (r.data || {}).ret === 0 ? 'ok' : 'warn');
    else logErr(t('common.checkFail'), r);
  };
  card.querySelector('#offTranslate').onclick = async () => {
    readCfgFromUI();
    const u = get('offSigned') || get('offUnsigned'); if (!u) return log(t('off.needUnsigned'), 'err');
    const r = await window.api.translateTx({ node: S.cfg.node, hex: u });
    if (!r.ok) return logErr(t('common.translateFail'), r);
    log(t('common.translated') + ': ' + ((r.data || {}).description || ''), 'ok');
  };
  // ---- 二维码：把交易体显示为二维码（大交易自动分片）----
  const qrState = { parts: [], idx: 0 };
  function makeQrSvg(text, px) {
    const q = qrcode(0, 'M');       // 自动版本，纠错 M
    q.addData(text); q.make();
    const n = q.getModuleCount();
    const cell = Math.max(2, Math.floor(px / n));
    const size = cell * n;
    let path = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++)
      if (q.isDark(r, c)) path += 'M' + (c * cell) + ',' + (r * cell) + 'h' + cell + 'v' + cell + 'h-' + cell + 'z';
    return '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" style="background:#fff;border-radius:6px">' +
      '<path d="' + path + '" fill="#000"/></svg>';
  }
  function splitParts(hex, maxPer) {
    // 每片带包头 HXDS/<seq>/<total>/<crc>/<data>
    const total = Math.max(1, Math.ceil(hex.length / maxPer));
    const parts = [];
    for (let i = 0; i < total; i++) {
      const data = hex.slice(i * maxPer, (i + 1) * maxPer);
      // 简易校验：片内字符和（模 65536），十六进制
      let sum = 0; for (const ch of data) sum = (sum + ch.charCodeAt(0)) & 0xffff;
      parts.push('HXDS/' + (i + 1) + '/' + total + '/' + sum.toString(16) + '/' + data);
    }
    return parts;
  }
  function renderQr() {
    const body = document.querySelector('#offQrBox');
    const hex = get('offSigned') || get('offUnsigned');
    if (!hex) { body.hidden = true; return log(t('off.needUnsigned'), 'err'); }
    body.hidden = false;
    if (!qrState.parts.length) {
      // 单张上限约 1200 字符（QR 版本 40 左右），超出分片
      qrState.parts = splitParts(hex, 1200);
      qrState.idx = 0;
    }
    const parts = qrState.parts;
    const svg = (() => { try { return makeQrSvg(parts[qrState.idx], 260); } catch (e) { return '<div class="qerr">' + t('qr.tooLong') + '</div>'; } })();
    const nav = parts.length > 1
      ? '<div class="row" style="margin-top:6px">' +
          '<button id="qrPrev" class="ghost">' + t('qr.prev') + '</button>' +
          '<span>' + t('qr.part', { i: qrState.idx + 1, n: parts.length }) + '</span>' +
          '<button id="qrNext" class="ghost">' + t('qr.next') + '</button>' +
        '</div>'
      : '';
    body.innerHTML = '<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:flex-start">' +
      '<div>' + svg + '</div>' +
      '<div style="max-width:320px"><b>' + t('qr.title') + '</b><p class="muted" style="font-size:12px">' + t('qr.hint') + '</p>' + nav + '</div>' +
      '</div>';
    if (parts.length > 1) {
      body.querySelector('#qrPrev').onclick = () => { qrState.idx = (qrState.idx - 1 + parts.length) % parts.length; renderQr(); };
      body.querySelector('#qrNext').onclick = () => { qrState.idx = (qrState.idx + 1) % parts.length; renderQr(); };
    }
  }
  card.querySelector('#offQr').onclick = () => {
    qrState.parts = []; qrState.idx = 0;   // 重新分片（内容可能已改）
    renderQr();
  };
  card.querySelector('#offBroadcast').onclick = async () => {
    readCfgFromUI();
    const s = get('offSigned'); if (!s) return log(t('off.needSigned'), 'err');
    const r = await window.api.broadcast({ node: S.cfg.node, hex: s });
    if (r.ok && r.data && r.data.ret === 0) { log(t('common.broadcastOk', { h: r.data.hash }), 'ok'); refreshOverview(); }
    else {
      const msg = (r && r.translated) ? r.translated : ((r.data && (r.data.err || r.data.error)) || '');
      log(t('common.broadcastFail') + msg + (r && r.hint ? '（' + r.hint + '）' : ''), 'err');
    }
  };
}

// ⚠ #4000 无管理员：renderAdminPanel 已整块删除（对应 6 个合约函数全部不存在）

// ===================== 构建 =====================
async function buildOp(op, card, btn) {
  readCfgFromUI();
  if (!S.addr) return log(t('log.ready'), 'err');
  const v = collectFields(card);
  const fee = v.__fee || null, gasMax = v.__gas || null;
  btn.disabled = true; btn.textContent = t('btn.gening');
  try {
    let res;
    if (op.kind === 'redeem') {
      const spec = op.redeemBuild(v);
      if (!spec.names.length) throw new Error(t('off.needArgs'));
      // v1.3.0 calc 内核上线后，PayableHACD 一次最多收 200 颗（打包成一笔交易）。
      // 超上限直接拒绝，不静默截断 —— 用户得知道哪些没进去。
      if (spec.names.length > MINT_MAX) {
        throw new Error(t('hacd.tooMany', { n: spec.names.length, max: MINT_MAX }));
      }
      log(t('r.fetchCerts',{n:spec.names.length}));
      res = await window.api.redeem({ names:spec.names, node:S.cfg.node,
        keyPath:S.keyPath, contract:S.cfg.contract, fee, gasMax, mainAddr:S.addr });
      if (res.ok) log(t('r.certTotal',{n:res.totalScore}), 'ok');
    } else if (op.kind === 'redeemHacd') {
      const spec = op.redeemBuild(v);
      const to = spec.to || S.addr;
      if (!spec.names.length) throw new Error(t('off.needArgs'));
      log(t('r.fetchCertsRedeem',{n:spec.names.length}));
      res = await window.api.redeemHacd({ names:spec.names, node:S.cfg.node,
        keyPath:S.keyPath, contract:S.cfg.contract, toAddr:to, fee, gasMax, mainAddr:S.addr });
    } else if (op.kind === 'hacdTransfer') {
      // HACD 点对点：主进程用官方 WASM 本地签名，返回 tx_body（hex）
      const nm = String(v.names || '').split(/[\s,]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
      if (!nm.length) throw new Error(t('op.trHacd.needNames'));
      const to = String(v.to || '').trim();
      if (!to) throw new Error(t('op.trHacd.needAddr'));
      // 高级选项留空 → 主进程按节点费率自动估算；填了 → 按用户填的走
      const feeStr = (v.__fee && String(v.__fee).trim()) || '';
      log(t('op.trHacd.building', { n: nm.length, f: feeStr || t('op.trHacd.feeAuto') }));
      res = await window.api.hacdTransfer({ toAddr: to, names: nm, fee: feeStr, node: S.cfg.node });
    } else if (op.kind === 'call') {
      const params = buildCallParams(op, v);
      log(t('r.buildingCall',{fn:op.fn,ps:params}));
      res = await window.api.buildTx({ mode:'call', args:[S.addr,'0',S.cfg.contract,op.fn,params], keyPath:S.keyPath, fee, gasMax, node:S.cfg.node, contract:S.cfg.contract });
    } else {
      const spec = op.build(v, [S.addr]);
      log(t('r.building',{mode:spec.mode,args:spec.args.join(' ')}));
      res = await window.api.buildTx({ mode:spec.mode, args:spec.args, keyPath:S.keyPath, fee, gasMax, node:S.cfg.node, contract:S.cfg.contract });
    }
    if (!res.ok) throw res;   // res.error 交给 logErr
    S.pending = res; showPreview(res); log(t('common.signed',{n:res.signedBytes || res.txbytes}), 'ok');
  } catch (e) {
    logErr(t('common.buildFail'), e);
  } finally { btn.disabled = false; btn.textContent = t('btn.genTx'); }
}

async function buildCall(fn, params, card, btn, minPurity) {
  readCfgFromUI();
  if (!S.addr) return log(t('acct.locked'), 'err');
  const v = collectFields(card);
  const fee = v.__fee || null, gasMax = v.__gas || null;
  btn.disabled = true; btn.textContent = t('btn.gening');
  try {
    // C-4：remove_liquidity 单笔会撞主网 resource 上限（6,102 > 6,100）。
    // resource_limit_byte=56 是主网参数，独立于 gas_max，调高 gas 也绕不过。
    // 合约不可升级，所以在钱包侧拆成两笔：先 lp_harvest 结算奖励，再撤池。
    // 顺序不能反：先撤池会按减少后的 lpt 结算，用户少拿奖励。
    if (fn === 'remove_liquidity') {
      const h = await window.api.buildTx({
        mode:'call', args:[S.addr,'0',S.cfg.contract,'lp_harvest','-'],
        keyPath:S.keyPath, fee, gasMax, node:S.cfg.node, contract:S.cfg.contract
      });
      if (!h.ok) throw h;
      S.pending = h; showPreview(h);
      log(t('amm.splitHarvest'), 'warn');
      log(t('common.signed',{n:h.signedBytes || h.txbytes}), 'ok');
      // 记住撤池参数，等第一笔广播后再生成第二笔
      S._pendingRemove = { params, card };
      return;
    }
    const res = await window.api.buildTx({ mode:'call', args:[S.addr,'0',S.cfg.contract,fn,params], keyPath:S.keyPath, fee, gasMax, node:S.cfg.node, contract:S.cfg.contract });
    if (!res.ok) throw res;
    S.pending = res; showPreview(res); log(t('common.signed',{n:res.signedBytes || res.txbytes}), 'ok');
  } catch (e) { logErr(t('common.buildFail'), e); }
  finally { btn.disabled = false; btn.textContent = t('btn.genTx'); }
}

// C-4 第二步：lp_harvest 广播成功后，自动生成 remove_liquidity 交易体。
async function buildRemoveAfterHarvest() {
  const p = S._pendingRemove;
  if (!p) return;
  S._pendingRemove = null;
  readCfgFromUI();
  try {
    const res = await window.api.buildTx({
      mode:'call', args:[S.addr,'0',S.cfg.contract,'remove_liquidity',p.params],
      keyPath:S.keyPath, node:S.cfg.node, contract:S.cfg.contract
    });
    if (!res.ok) throw res;
    S.pending = res; showPreview(res);
    log(t('amm.splitRemove'), 'ok');
    log(t('common.signed',{n:res.signedBytes || res.txbytes}), 'ok');
  } catch (e) {
    // 第 1 步（lp_harvest）已成功上链，只是第 2 步构建失败——没有资金损失。
    log(t('amm.splitStep2Fail'), 'warn');
    logErr(t('common.buildFail'), e);
  }
}

// ===================== 预览 / 校验 / 广播 =====================
function showPreview(res) {
  $('#preview').hidden = false;
  $('#pvLabel').textContent = res.label || 'tx';
  $('#pvBytes').textContent = res.txbytes || '—';
  $('#pvFee').textContent = (res.feeUsed || '—') + (res.feeAuto ? t('common.auto') : '');
  $('#pvDigest').textContent = res.digest || '—';
  $('#pvSelf').textContent = res.selfcheck || '';
  $('#pvSelf').className = res.selfcheck ? 'ok' : '';
  $('#pvHex').value = '0x' + (res.signed || res.unsigned || '');
  $('#pvTrans').hidden = true;
  const note = $('#pvFeeNote');
  if (res.feeAuto && res.rounds && res.rounds.length) {
    const changed = res.rounds.length > 1 || (res.rounds[0] && res.rounds[0].fee !== res.feeUsed);
    note.innerHTML = t('pv.feeNote',{mp:res.minPurity,sz:(res.sizeUsed||res.txbytes),fee:res.feeUsed})
      + (changed ? ' <span class="up">' + t('pv.feeRaised', { n: res.rounds.length }) + '</span>' : '');
    note.hidden = false;
  } else note.hidden = true;
}
$('#pvClose').onclick = () => { $('#preview').hidden = true; S.pending = null; };
$('#pvCopy').onclick = async () => { await copyAndToast($('#pvHex').value); };
$('#pvSave').onclick = () => {
  const blob = new Blob([$('#pvHex').value + '\n'], { type:'text/plain' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = 'hacds_tx_' + Date.now() + '.hex'; a.click(); URL.revokeObjectURL(a.href);
  log(t('common.saved'), 'ok');
};
$('#pvCheck').onclick = async () => {
  if (!S.pending) return; readCfgFromUI();
  const hex = ($('#pvHex').value || '').replace(/^0x/, '');
  const r = await window.api.checkTx({ node:S.cfg.node, hex });
  if (r.ok) log(t('common.checkRet',{r:(r.data||{}).ret}), (r.data||{}).ret===0?'ok':'warn');
  else logErr(t('common.checkFail'), r);
};
$('#pvTranslate').onclick = async () => {
  if (!S.pending) return; readCfgFromUI();
  const hex = ($('#pvHex').value || '').replace(/^0x/, '');
  const r = await window.api.translateTx({ node:S.cfg.node, hex });
  const box = $('#pvTrans'); box.hidden = false;
  if (!r.ok) { box.innerHTML = `<span class="qerr">${esc(r.error)}</span>`; return; }
  const d = r.data || {};
  box.innerHTML = `<b>${t('common.translTitle')}</b>: ${esc(d.description || t('common.none2'))}\n` +
    (d.actions || []).map((a,i) => `  [${i+1}] ${esc(a.description || JSON.stringify(a.action))}`).join('\n');
  log(t('common.translated'), 'ok');
};
$('#pvSend').onclick = async () => {
  if (!S.pending) return; readCfgFromUI();
  const hex = ($('#pvHex').value || '').replace(/^0x/, '');
  $('#pvSend').disabled = true; log(t('btn.broadcast'));
  const r = await window.api.broadcast({ node:S.cfg.node, hex });
  $('#pvSend').disabled = false;
  if (r.ok && r.data && r.data.ret === 0) {
    log(t('common.broadcastOk',{h:r.data.hash}), 'ok');
    refreshOverview();               // 立即刷新：合约内账目（due/积分）本笔已生效的会立刻反映
    schedulePostBroadcastRefresh();  // 链上余额需等打包，按出块节奏延迟再刷
    // 续租交易：广播成功即记入续租健康文件，让「剩余 N 天」立刻算得出来
    if (S._pendingRent) {
      const pr = S._pendingRent;
      S._pendingRent = null;
      try {
        const rr = await window.api.recordRent({ period: pr.period, batches: [{ klen: pr.klen, count: pr.count }], main: S.addr });
        if (rr && rr.ok) log(t('rent.recorded', { n: pr.count }), 'ok');
      } catch (e) { /* 记录失败不影响交易本身 */ }
    }
    // C-4 第二步：lp_harvest 已上链，接着生成 remove_liquidity 的交易体
    if (S._pendingRemove) setTimeout(buildRemoveAfterHarvest, 400);
  }
  else if (r && r.chain) {
    // 已在链上 / 已在待打包池：交易并非失败，链上状态已由它决定
    log(t('common.broadcastChain', { h: r.height || '?' }), 'warn');
    refreshOverview();
    schedulePostBroadcastRefresh();
    if (S._pendingRemove) setTimeout(buildRemoveAfterHarvest, 400);
  }
  else {
    const msg = (r && r.translated) ? r.translated : ((r.data && (r.data.err || r.data.error)) || '');
    log(t('common.broadcastFail') + msg + (r && r.hint ? '（' + r.hint + '）' : ''), 'err');
  }
};

// 广播之后的延迟刷新。
// Hacash 出块目标 300s（hacash-params: each_block_target_time = 300），交易进入
// mempool 后要等下一个块才落到链上状态；这段时间刷新只能看到旧余额，看起来像
// 「广播成功但资产没变」。这里按出块节奏补几次刷新，并在日志里说明原因。
let _postRefreshTimers = [];
function schedulePostBroadcastRefresh() {
  _postRefreshTimers.forEach(clearTimeout); _postRefreshTimers = [];
  const steps = [15, 45, 90, 180, 320];   // 秒；最后一次跨过一个完整出块周期
  log(t('r.broadcastPending'));
  steps.forEach((s, i) => {
    _postRefreshTimers.push(setTimeout(async () => {
      if (!S.addr) return;
      await refreshOverview();
      if (i === steps.length - 1) log(t('r.broadcastSettled'), 'ok');
    }, s * 1000));
  });
}

// ===================== 顶部动作 =====================
$('#saveNet').onclick = async () => {
  readCfgFromUI();
  /* ⚠ 落盘时**绝不能存本地地址**（2026-12-09）。
     本地节点是启动时自动拉起的临时服务，下次开钱包时它还没起来，
     存进去的话用户会遇到「钱包连不上、要手动改回远程」。
     所以保存时永远写用户自己配的那个地址（S.remoteCfg）。 */
  let toSave = S.cfg;
  if (S.nodeSource === 'local' && S.remoteCfg) {
    toSave = Object.assign({}, S.cfg, {
      node: S.remoteCfg.node,
      indexer: S.remoteCfg.indexer,
    });
    // 用户此时看到的输入框是本地地址，要跟他说明白存的是什么
    log(t('net.savedRemoteNode'), 'ok');
  }
  // 主进程会校验端点格式（审计 C-H4），失败要告诉用户，不能假装成功
  const r = await window.api.saveCfg(toSave);
  if (r && r.ok === false) log(t('net.saveFail') + '：' + (r.error || ''), 'err');
  else if (S.nodeSource !== 'local') log(t('net.saved'), 'ok');
};
$('#pingNet').onclick = async () => {
  readCfgFromUI();
  const h = await window.api.httpGet({ url: `${S.cfg.node}/query/block/height/latest` });
  log(h.ok ? t('net.nodeOk',{h:h.data.height}) : t('net.nodeFail')+h.error, h.ok?'ok':'err');
  if (S.cfg.indexer) {
    const ix = await window.api.httpGet({ url: `${S.cfg.indexer}/health` });
    log(ix.ok ? t('net.idxOk',{h:ix.data.head}) : t('net.idxFail')+ix.error, ix.ok?'ok':'err');
  }
};
$('#clearLog').onclick = () => { $('#log').innerHTML = ''; };
$('#btnRefresh').onclick = () => {
  if (S.tab === 'rank') { S.rankForce = true; renderPanels(); return; }   // 排行榜页：重绘即强制刷新
  refreshOverview();
};

// ===================== 钱包 UI =====================
async function setAccount(addr, unlocked) {
  // 切换地址时清空上一个地址的 HACD 缓存/选中（避免残留显示）
  if (addr !== S.addr) {
    S.hacdList = null; S.poolHacdList = null; S.poolHacdCount = 0;
    S.hacdSel = null; S.overview = null;
    S.hacdChecked = []; S.hacdAnchor = null;
    if (typeof renderHacdPanel === 'function') { /* 面板在切页时重建 */ }
  }
  S.addr = addr; S.unlocked = !!unlocked;
  /* ⚠ 解锁状态变化时，pool 缓存里的 mine 标记需要重算（2026-12-10）。
     pool 扫描在未解锁时 address 为空，所有记录 mine=false；
     解锁后带着真实地址重扫，才能正确标出「哪些是我自己的操作」。
     这里清掉已加载标记，下次进页面会重扫。 */
  const _hc = document.querySelector('#hacdPanel #hacdTxList');
  if (_hc) delete _hc.dataset.lastScan;
  $('#lockedView').hidden = !!unlocked;
  $('#unlockedView').hidden = !unlocked;
  // 设置页里的第二套账户视图（2026-12-17）
  const lv2 = $('#lockedView2'), uv2 = $('#unlockedView2');
  if (lv2) lv2.hidden = !!unlocked;
  if (uv2) uv2.hidden = !unlocked;
  if (addr) $('#addr').textContent = addr;
  if (!unlocked) { renderTabs(); renderPanels(); return; }
  // #4000 无管理员：不再做 adminProbe 探测
  readCfgFromUI();
  renderTabs();
  await refreshOverview();
  renderPanels();
}

function modal({ title, fields, okLabel, warn, extraHtml, onMount }) {
  return new Promise((resolve) => {
    $('#mTitle').textContent = title;
    const body = $('#mBody'); body.innerHTML = '';
    const grid = document.createElement('div'); grid.className = 'grid';
    (fields || []).forEach(f => {
      const w = document.createElement('div'); w.className = 'field';
      const l = document.createElement('label'); l.textContent = f.label;
      const i = document.createElement('input');
      i.dataset.mname = f.name;
      i.type = f.type === 'password' ? 'password' : 'text';
      i.value = f.default || ''; if (f.readonly) i.readOnly = true;
      w.appendChild(l); w.appendChild(i); grid.appendChild(w);
    });
    body.appendChild(grid);
    if (warn) { const d = document.createElement('div'); d.className='warnbox'; d.textContent = warn; body.appendChild(d); }
    if (extraHtml) { const d = document.createElement('div'); d.innerHTML = extraHtml; body.appendChild(d); }
    $('#modal').hidden = false;
    // onMount：元素已进 DOM 后回调，供调用方绑定额外的交互
    //（私钥打码/显示就是靠它，见 walletExportKey）
    if (typeof onMount === 'function') { try { onMount(); } catch (e) { console.warn(e); } }
    const close = (val) => { $('#modal').hidden = true; resolve(val); };
    $('#mOk').textContent = okLabel || t('btn.ok2');
    $('#mOk').onclick = () => {
      const v = {}; body.querySelectorAll('input[data-mname]').forEach(i => v[i.dataset.mname] = i.value); close(v);
    };
    $('#mCancel').onclick = () => close(null);
  });
}

$('#btnCreate').onclick = async () => {
  // ⚠ 2026-11-15 审计 B-3：删掉了「口令钱包」分支。
  //   原界面让用户二选一：随机私钥，或「口令当私钥」（sha2_256(口令)）。
  //   后者可离线枚举口令盗币，已彻底移除。现在**只有一种创建方式**：
  //   随机私钥 + 口令加密。口令不再决定私钥，只决定能否解开本地文件。
  const v = await modal({ title:t('w.createRandTitle'), okLabel:t('w.createBtn'),
    fields:[{name:'password',label:t('w.createRandLabel'),type:'password'}],
    warn:t('w.createPwNewWarn') });
  if (!v) return;
  const r = await window.api.walletCreate({ kind:'random', password:v.password });
  if (!r.ok) return logErr(t('w.createFail'), r);
  log(t('w.created')+r.address, 'ok'); log(t('w.keystore')+r.file);
  setAccount(r.address, true);
};
$('#btnImport').onclick = async () => {
  const v = await modal({ title:t('w.import'), okLabel:t('w.importBtn'),
    fields:[{name:'content',label:t('w.importPaste')},{name:'password',label:t('w.importPwLabel'),type:'password'}],
    warn:t('w.importWarn') });
  if (!v) return;
  const r = await window.api.walletImport({ content:v.content, password:v.password });
  if (!r.ok) return logErr(t('w.importFail'), r);
  log(t('w.imported')+r.address, 'ok'); if (r.file) log(t('w.importSaved')+r.file);
  setAccount(r.address, true);
};
$('#btnOpen').onclick = async () => {
  const f = await window.api.walletPickFile(); if (!f) return;
  const v = await modal({ title:t('w.openTitle'), okLabel:t('w.btnUnlock2'), fields:[{name:'password',label:t('w.beforeLockShort'),type:'password'}], extraHtml:`<p class="muted" style="margin-top:8px">${f}</p>` });
  if (!v) return;
  const r = await window.api.walletOpen({ filePath:f, password:v.password });
  if (!r.ok) return logErr(t('w.unlockFail'), r);
  log(t('w.unlockedLog')+r.address, 'ok'); setAccount(r.address, true);
};
$('#pickKey').onclick = async () => {
  const p = await window.api.pickKey(); if (!p) return;
  try { S.keyPath = p; S.addr = await window.api.keyAddr(p); log(t('w.extKey')+S.addr, 'ok'); setAccount(S.addr, true); }
  catch (e) { log(t('w.extKeyFail')+e, 'err'); }
};
$('#btnLock').onclick = async () => {
  await window.api.walletLock(); S.keyPath = null;
  log(t('w.lock')); setAccount(null, false);
};
$('#btnExportKey').onclick = async () => {
  if (!S.addr) return;
  const ok = confirm(t('w.exportConfirm'));
  if (!ok) return;
  const r = await window.api.walletExportKey();
  if (!r.ok) return logErr(t('w.exportFail'), r);
  // ⚠ 私钥确实要进渲染层 —— 导出功能本身就是"把它显示给用户"，
  //   这一点无法消除。能做的是**收窄暴露面**（2026-11-12 审计 C-M4）：
  //     ① 默认打码，必须点一下才显示（防旁观/录屏）；
  //     ② 弹窗关闭即销毁，不留在 DOM 里；
  //     ③ 不写进日志、不进剪贴板自动化（复制由用户主动点）。
  //   原来直接把 0x… 明文塞进 innerHTML，弹窗关掉后仍留在 DOM 树中。
  const masked = '•'.repeat(64);
  await modal({ title:t('w.exportTitle'), okLabel:t('w.beforeLock'),
    fields:[{name:'__addr',label:t('w.addrField'),default:r.address,readonly:true}],
    warn:t('w.exportWarn'),
    extraHtml:`<div class="secret" id="keySecret" data-shown="0">${masked}</div>
      <button class="ghost" id="keyReveal" style="margin-top:8px">${t('w.revealKey')}</button>`,
    onMount:() => {
      const el = document.getElementById('keySecret');
      const btn = document.getElementById('keyReveal');
      if (!el || !btn) return;
      btn.onclick = () => {
        const shown = el.dataset.shown === '1';
        el.textContent = shown ? masked : '0x' + r.keyHex;
        el.dataset.shown = shown ? '0' : '1';
        btn.textContent = shown ? t('w.revealKey') : t('w.hideKey');
        if (shown) r.keyHex = '';        // 重新打码时清掉内存里的副本
      };
      // 弹窗销毁时确保 DOM 里不留明文
      const obs = new MutationObserver(() => {
        if (!document.body.contains(el)) { el.textContent = ''; r.keyHex = ''; obs.disconnect(); }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    } });
};
// 点击顶部钱包地址 → 直接弹出可切换地址列表（热切换，无需先进「钱包管理」）
// 复用 #mBody 的 data-act="open" 委托：选中即输密码解锁目标地址。
// 顶栏地址旁的「复制地址」按钮（2026-12-19）
if ($('#addrCopy')) $('#addrCopy').onclick = () => { if (S.addr) copyAndToast(S.addr); };
$('#addr').onclick = async () => {
  if (!S.addr) return;
  const r = await window.api.walletList();
  if (!r.ok) return logErr(t('w.listFail'), r);
  if (!r.files || !r.files.length) { log(t('w.none'), 'warn'); return; }
  const rows = r.files.map(f => {
    const cur = (f.address === S.addr);
    return '<tr>' +
      // ⚠ 2026-11-15 审计 B-2：address / label / path 来自 keystore 文件，
      //   是本地数据但仍可能被篡改后注入。全部转义（原实现裸拼 innerHTML 与属性）。
      '<td class="mono">' + esc(f.address || '?') + copyBtn(f.address) +
        (cur ? ' <span class="admin-badge">' + t('w.current') + '</span>' : '') + '</td>' +
      '<td>' + (f.label ? esc(f.label) : '<span class="muted">—</span>') + '</td>' +
      '<td>' + (cur
        ? '<span class="muted">' + t('w.isCurrent') + '</span>'
        : '<button data-path="' + esc(f.path) + '" data-act="open">' + t('w.switch') + '</button>') +
      '</td></tr>';
  }).join('');
  const html = '<table class="wtable"><tr><th>' + t('common.address') + '</th><th>' + t('w.label') +
    '</th><th>' + t('liq.actions') + '</th></tr>' + rows + '</table>';
  await modal({ title: t('w.pickTitle'), okLabel: t('btn.close'), fields: [], extraHtml: html });
};

$('#btnWalletMgr').onclick = async () => {
  const r = await window.api.walletList();
  if (!r.ok) return logErr(t('w.listFail'), r);
  const rows = r.files.map(f => {
    const cur = (f.address === S.addr);
    return '<tr>' +
      // ⚠ 2026-11-15 审计 B-2：同上，全部转义
      '<td class="mono">' + esc(f.address || '?') + copyBtn(f.address) + (cur ? ' <span class="admin-badge">' + t('w.current') + '</span>' : '') + '</td>' +
      '<td>' + (f.label ? esc(f.label) : '<span class="muted">—</span>') + '</td>' +
      '<td><button data-path="' + esc(f.path) + '" data-act="open">' + (cur ? t('w.relock') : t('w.switch')) + '</button>' +
          '<button data-path="' + esc(f.path) + '" data-act="rename" data-label="' + esc(f.label || '') + '">' + t('w.rename') + '</button>' +
          '<button data-path="' + esc(f.path) + '" data-act="delete" class="danger">' + t('w.delete') + '</button></td></tr>';
  }).join('');
  const html = r.files.length
    ? '<table class="wtable"><tr><th>' + t('common.address') + '</th><th>' + t('w.label') + '</th><th>' + t('w.actions') + '</th></tr>' + rows + '</table>'
    : '<p class="muted">' + t('w.none') + '</p>';
  await modal({ title: t('acct.mgr'), okLabel: t('btn.close'), fields: [], extraHtml: html });
};

// 钱包管理表内按钮（用事件委托）
$('#mBody').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-act]'); if (!b) return;
  const p = b.dataset.path, act = b.dataset.act;
  if (act === 'open') {
    // 热切换：直接输密码解锁另一地址，无需先锁定
    const v = await modal({ title: t('w.unlockTitle'), okLabel: t('btn.ok'),
      fields: [{ name:'password', label: t('w.password'), type:'password' }],
      extraHtml: '<p class="muted" style="margin-top:8px">' + p + '</p>' });
    if (!v) return;
    const r = await window.api.walletOpen({ filePath: p, password: v.password });
    if (!r.ok) return logErr(t('w.unlockFail'), r);
    log(t('w.unlocked', { a: r.address }), 'ok');
    await setAccount(r.address, true);     // setAccount 内已清空旧地址的 HACD 缓存
    $('#modal').hidden = true;
    $('#btnWalletMgr').click();            // 刷新列表（显示当前地址）
  } else if (act === 'rename') {
    // 预填当前 label（2026-12-20）：原来输入框是空的，手滑点保存会把已有名称清掉
    const v = await modal({ title: t('w.renameTitle'), okLabel: t('btn.save'),
      fields: [{ name:'label', label: t('w.label'), default: b.dataset.label || '' }] });
    if (!v) return;
    const r = await window.api.walletRename({ filePath: p, label: v.label });
    if (!r.ok) return logErr(t('w.renameFail'), r);
    log(t('w.renamed'), 'ok'); $('#modal').hidden = true;
    // 当前钱包改名后刷新顶栏的 title（悬停显示 label · address），其它页签看不到变化
    const curF = (S.addrList || []).find(x => x.path === p);
    if (curF) curF.label = String(v.label || '');
    if (S.addr === (curF && curF.address) && $('#addr')) {
      $('#addr').title = (v.label ? v.label + ' · ' : '') + S.addr;
    }
    $('#btnWalletMgr').click();
  } else if (act === 'delete') {
    if (!confirm(t('w.deleteConfirm'))) return;
    const r = await window.api.walletDelete({ filePath: p });
    if (!r.ok) return logErr(t('w.deleteFail'), r);
    log(t('w.deleted'), 'ok'); $('#modal').hidden = true; $('#btnWalletMgr').click();
  }
});

// ===================== HACD 赎回定价（2026-12-10）=====================
//
// 用户要求：显示赎回要消耗多少 hacds。
//
// ⚠ 价格**必须**从链上取，不能自己算。合约的赎回成本有三段：
//
//     gross    = score × SCORE_SCALE(1e8)
//     base_fee = gross × REDEEM_FEE_BPS(50)  / 10000      ← 固定 0.5%
//     premium  = gross × premium_bps / 10000              ← 挑钻溢价，动态
//     total    = gross + base_fee + premium
//
// premium 按「本次赎回的均分」与「池子均分」的差额算（CHERRY_SLOPE_BPS，
// 上限 CHERRY_PREMIUM_MAX_BPS=3000 即 30%）—— 挑走比平均分高的稀有钻要加价。
// 这个算法在合约里（HacdsDeFi3000.fitsh 的 quote_redeem），任何前端自算
// 都可能与实扣不符。所以直接调 quote_redeem(sc)，拿到就是准的。
//
// 返回格式（实测）：
//   {"ret":0,"ret_val":{"$tuple":[201000000, 1000000, 0, 1]}}
//                                 ↑total    ↑fee    ↑prem_bps ↑ok
//   flag=0 表示池子为空或分数不足（无法赎回）。

/**
 * 查赎回报价。
 * @param {number} sc 这些钻石的总分数（合约里是整数分，不是 ×1e8 后的值）
 * @returns {Promise<{ok:boolean,total:number,fee:number,premiumBps:number}|null>}
 */
async function quoteRedeem(sc) {
  try {
    const r = await window.api.contractCall({
      node: S.cfg.node,
      contract: S.cfg.contract,
      fn: 'quote_redeem',
      caller: S.addr || S.cfg.contract,
      params: sc + ':u128',
    });
    if (!r || !r.ok) return null;
    const tup = r.data && r.data.ret_val && r.data.ret_val.$tuple;
    if (!Array.isArray(tup) || tup.length < 4) return null;
    const [total, fee, premiumBps, flag] = tup.map(Number);
    if (flag !== 1) return { ok: false, total: 0, fee: 0, premiumBps: 0 };
    return { ok: true, total, fee, premiumBps };
  } catch (e) { return null; }
}

/**
 * 多颗赎回报价 = 逐颗报价再相加（2026-12-16 修复）。
 *
 * ⚠ 为什么不能像以前那样把分数加起来只调一次 quote_redeem(totalScore)：
 *   1) 合约的 PermitHACD 只接受单颗（count != 1 直接返回 48），链上赎回本来就是
 *      逐颗扣费，redeemBatch 也是拆成 N 笔逐笔广播 —— 一次合并报价本身就与实扣口径不符。
 *   2) 挑钻溢价对分数是**非线性**的：premium_bps = (gross - avg)/avg，封顶 30%，
 *      其中 avg = 池子总分 / 颗数（单颗均分）。把 N 颗的分数合并成一个 gross 去比
 *      "单颗均分"，bps 会被顶到上限，显示的手续费/溢价远高于逐颗赎回的真实总和。
 *
 *   正确口径：每颗用它自己的分数调 quote_redeem，再把 total / fee 累加。
 *
 * @param {number[]} scores 每颗钻石各自的分数
 * @returns {Promise<{ok:boolean,total:number,fee:number}|null>}
 */
async function quoteRedeemMany(scores) {
  if (!Array.isArray(scores) || !scores.length) return null;
  const qs = await Promise.all(scores.map(sc => quoteRedeem(sc)));
  if (qs.some(q => !q)) return null;                       // 任一报价查询失败
  if (qs.some(q => !q.ok)) return { ok: false, total: 0, fee: 0 }; // 任一颗不可赎回 → 整批不可赎回
  return {
    ok: true,
    total: qs.reduce((s, q) => s + q.total, 0),
    fee:   qs.reduce((s, q) => s + q.fee, 0),
  };
}

/** 把 atoms 转为人类可读的 hacds 数量（atoms 就是个数，decimal=0）。 */
function fmtDs(atoms) {
  const n = Number(atoms) || 0;
  if (n === 0) return '0';
  // 整数就直接显示，带小数保留 2 位
  return Number.isInteger(n) ? n.toLocaleString('en-US')
                             : n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/**
 * 渲染赎回成本预览块。
 * @param {HTMLElement} host 挂载点
 * @param {Array} picked 选中的钻石对象（要有 score）
 */
function renderRedeemCost(host, picked) {
  if (!host) return;
  if (!picked || !picked.length) { host.innerHTML = ''; return; }

  const scores = picked.map(d => Number(d.score) || 0);
  const totalScore = scores.reduce((s, x) => s + x, 0);

  host.innerHTML = `<div class="redeem-cost">
      <div class="rc-row"><span>${t('rc.score')}</span><span class="mono">${totalScore} ${t('hacd.scoreUnit')}</span></div>
      <div class="rc-row muted" id="rcCalc">${t('rc.calculating')}</div>
    </div>`;

  const calcEl = host.querySelector('#rcCalc');

  // 逐颗报价再相加：溢价对分数非线性，合并分数会把 bps 顶到上限而高估成本（见 quoteRedeemMany 注释）。
  quoteRedeemMany(scores).then((q) => {
    if (!host.isConnected || !calcEl) return;     // 面板已重绘，放弃这次结果
    if (!q) {
      calcEl.className = 'rc-row muted';
      calcEl.textContent = t('rc.quoteFail');
      return;
    }
    if (!q.ok) {
      calcEl.className = 'rc-row rc-warn';
      calcEl.textContent = t('rc.poolEmpty');
      return;
    }
    // 基础费固定 0.5%（线性），直接从合并本金算；溢价 = 实付 fee - 基础费。
    // 关键：这里用逐颗累加的 q.total / q.fee，而不是拿合并 gross 反推 bps —— 后者正是
    // 老 bug（合并价格后按单颗口径算溢价），会把溢价显示得虚高。
    const grossAtoms = totalScore * 100000000;
    const baseFee = Math.round(grossAtoms * 50 / 10000);   // REDEEM_FEE_BPS = 50
    const premium = Math.max(0, q.fee - baseFee);          // 逐颗溢价之和
    const effBps = grossAtoms > 0 ? Math.round(premium * 10000 / grossAtoms) : 0; // 仅用于展示的等效 bps
    const rows = [];
    rows.push(`<div class="rc-row"><span>${t('rc.gross')}</span><span class="mono">${fmtDs(grossAtoms)}</span></div>`);
    if (baseFee > 0) {
      rows.push(`<div class="rc-row muted"><span>${t('rc.baseFee')}</span><span class="mono">+${fmtDs(baseFee)}</span></div>`);
    }
    if (premium > 0) {
      rows.push(`<div class="rc-row muted"><span>${t('rc.premium', { bps: effBps })}</span><span class="mono">+${fmtDs(premium)}</span></div>`);
    }
    calcEl.outerHTML =
      rows.join('') +
      `<div class="rc-row rc-total"><span>${t('rc.total')}</span><span class="mono">${fmtDs(q.total)} hacds</span></div>`;
  }).catch(() => { if (calcEl) calcEl.textContent = t('rc.quoteFail'); });
}

/**
 * 刷新赎回成本预览。
 *
 * 数据来源按**方向**取，不能只看勾选：
 *   · 存入（in）  → 自己钱包里的钻石 S.hacdList（可勾选）
 *   · 赎回（out） → 合约池里的钻石 S.poolHacdList
 *
 * ⚠ 池子里的钻石是**不可勾选**的（cardHtml(i, false, false)），
 *   赎回走输入框 #redeemName 填名字。所以这里必须同时认
 *   「勾选集合」和「输入框内容」两个来源 —— 只认勾选的话，
 *   默认赎回路径永远拿不到数据，成本预览永远是空的。
 */
function refreshRedeemCost() {
  const host = $('#redeemCost');
  if (!host) return;

  const byName = new Map();
  for (const x of [].concat(S.hacdList || [], S.poolHacdList || [])) {
    if (!byName.has(x.name)) byName.set(x.name, x);
  }

  /* 名字来源（2026-12-10 支持多选）：
     ① 合约池的勾选 S.poolChecked —— 赎回的主路径
     ② 输入框（可能逗号/空格分隔多个）
     注意**不再**掺入 S.hacdChecked：那是左侧"存入"的勾选，混进来会算错。 */
  const names = new Set(S.poolChecked || []);
  const fromInput = (($('#redeemName') && $('#redeemName').value) || '')
    .trim().toUpperCase();
  for (const part of fromInput.split(/[\s,]+/)) {
    if (/^[WTYUIAHXVMEKBSZN]{6}$/.test(part)) names.add(part);
  }

  const scored = [];
  for (const n of names) {
    const it = byName.get(n);
    if (!it) continue;
    scored.push({
      name: n,
      score: DiamondScore.analyse(it.name, it.number, it.visual_gene).score || 0,
    });
  }
  renderRedeemCost(host, scored);
}

// ===================== HACD 收藏 =====================
function renderHacdPanel() {
  const myGrid = $('#hacdGrid'), poolGrid = $('#poolHacdGrid'), filter = $('#hacdFilter');

  // ================= 左：我的钻石 =================
  const mine = S.hacdList;   // null = 未加载
  if (!mine) {
    if (filter) filter.innerHTML = '';
    // 加载中：画骨架块而不是一行小字。
    // 一行字会让整个面板看起来是空的（用户实测反馈"空很多"），
    // 骨架块能撑住布局，加载完成后直接替换成真卡片，视觉上不跳动。
    // 骨架块：撑住布局，加载完成后替换成真卡片。
    // 触发加载统一放在 renderPanels() 里（避免两处都发请求）。
    myGrid.innerHTML = Array.from({ length: 24 }, () =>
      '<div class="hacd-card hacd-skeleton"></div>').join('');
  } else if (!mine.length) {
    if (filter) filter.innerHTML = '';
    myGrid.innerHTML = '<div class="muted" style="font-size:12px">' + t('hacd.none') + '</div>';
  } else {
    const items = mine.map(x => {
      const r = DiamondScore.analyse(x.name, x.number, x.visual_gene);
      return { ...x, score: r.score, dims: r };
    });

    // 筛选栏（只作用于左侧「我的钻石」）
    if (filter) {
      const fShape = window._hf_shape || '', fStyle = window._hf_style || '', fMin = window._hf_min || '';
      const sortBy = window._hf_sort || 'scoreDesc';
      const shapes = [...new Set(items.map(i => i.dims.shapes))].sort();
      const styles = [...new Set(items.map(i => i.dims.styles_or_color))].sort();
      const opt = (arr, sel) => '<option value="">' + t('hacd.all') + '</option>' +
        arr.map(v => '<option value="' + v + '"' + (v === sel ? ' selected' : '') + '>' + v + '</option>').join('');
      const sopt = (v, lk) => '<option value="' + v + '"' + (sortBy === v ? ' selected' : '') + '>' + t(lk) + '</option>';

      filter.innerHTML =
        t('hacd.filterShape') + ' <select id="hfShape">' + opt(shapes, fShape) + '</select>' +
        ' ' + t('hacd.filterStyle') + ' <select id="hfStyle">' + opt(styles, fStyle) + '</select>' +
        ' ' + t('hacd.filterMin') + ' <input id="hfMin" style="width:56px" value="' + fMin + '" placeholder="0">' +
        ' <select id="hfSort">' +
          sopt('scoreDesc', 'hacd.sortScore') + sopt('scoreAsc', 'hacd.sortScoreAsc') +
          sopt('numAsc', 'hacd.sortNum') + sopt('numDesc', 'hacd.sortNumDesc') + sopt('name', 'hacd.sortName') +
        '</select>' +
        ' <button id="hfClear" class="ghost">' + t('btn.clear') + '</button>';
      filter.querySelector('#hfShape').onchange = e => { window._hf_shape = e.target.value; renderHacdPanel(); };
      filter.querySelector('#hfStyle').onchange = e => { window._hf_style = e.target.value; renderHacdPanel(); };
      filter.querySelector('#hfMin').onchange = e => { window._hf_min = e.target.value; renderHacdPanel(); };
      filter.querySelector('#hfSort').onchange = e => { window._hf_sort = e.target.value; renderHacdPanel(); };
      filter.querySelector('#hfClear').onclick = () => {
        window._hf_shape = window._hf_style = window._hf_min = '';
        window._hf_sort = 'scoreDesc';
        renderHacdPanel();
      };
    }

    // 过滤 + 排序
    let shown = items.filter(i =>
      (!window._hf_shape || i.dims.shapes === window._hf_shape) &&
      (!window._hf_style || i.dims.styles_or_color === window._hf_style) &&
      (!window._hf_min || i.score >= Number(window._hf_min)));
    const cmp = {
      scoreDesc: (a, b) => b.score - a.score,
      scoreAsc:  (a, b) => a.score - b.score,
      numAsc:    (a, b) => Number(a.number) - Number(b.number),
      numDesc:   (a, b) => Number(b.number) - Number(a.number),
      name:      (a, b) => a.name.localeCompare(b.name),
    }[window._hf_sort || 'scoreDesc'];
    shown.sort(cmp);

    myGrid.innerHTML = shown.map(i => cardHtml(i, S.hacdChecked.includes(i.name))).join('');
    if (!shown.length) myGrid.innerHTML = '<div class="muted" style="font-size:12px">' + t('hacd.none') + '</div>';

    myGrid.querySelectorAll('.hacd-card').forEach(el => {
      el.onclick = ev => {
        const n = el.dataset.name;
        const item = items.find(x => x.name === n);
        // 点右上角圆点 = 只切换勾选
        if (ev.target.closest('[data-check]')) {
          const k = S.hacdChecked.indexOf(n);
          if (k >= 0) S.hacdChecked.splice(k, 1); else S.hacdChecked.push(n);
          renderHacdPanel();
          return;
        }
        // 点其它区域 = 只看详情，不改勾选
        if (item) showHacdModal(item);
      };
    });
  }

  // ================= 右：合约池 =================
  const pool = S.poolHacdList;   // null = 未加载
  if (!pool) {
    poolGrid.innerHTML = '<div class="muted" style="font-size:12px">' + t('hacd.poolEmpty') + '</div>';
  } else if (!pool.length) {
    poolGrid.innerHTML = '<div class="muted" style="font-size:12px">' + t('hacd.poolEmpty') + '</div>';
  } else {
    const pitems = pool.map(x => {
      const r = DiamondScore.analyse(x.name, x.number, x.visual_gene);
      return { ...x, score: r.score, dims: r };
    }).sort((a, b) => b.score - a.score);

    /* 合约池筛选（2026-12-10）
       和左侧「我的钻石」用同一套筛选维度，但状态分开存（_pf_* vs _hf_*），
       否则调左边会把右边的筛选也改掉。 */
    const poolFilter = $('#poolFilter');
    if (poolFilter) {
      const fShape = window._pf_shape || '', fStyle = window._pf_style || '', fMin = window._pf_min || '';
      const sortBy = window._pf_sort || 'scoreDesc';
      const shapes = [...new Set(pitems.map(i => i.dims.shapes))].sort();
      const styles = [...new Set(pitems.map(i => i.dims.styles_or_color))].sort();
      const opt = (arr, sel) => '<option value="">' + t('hacd.all') + '</option>' +
        arr.map(v => '<option value="' + v + '"' + (v === sel ? ' selected' : '') + '>' + v + '</option>').join('');
      const sopt = (v, lk) => '<option value="' + v + '"' + (sortBy === v ? ' selected' : '') + '>' + t(lk) + '</option>';
      poolFilter.innerHTML =
        t('hacd.filterShape') + ' <select id="pfShape">' + opt(shapes, fShape) + '</select>' +
        ' ' + t('hacd.filterStyle') + ' <select id="pfStyle">' + opt(styles, fStyle) + '</select>' +
        ' ' + t('hacd.filterMin') + ' <input id="pfMin" style="width:56px" value="' + fMin + '" placeholder="0">' +
        ' <select id="pfSort">' +
          sopt('scoreDesc', 'hacd.sortScore') + sopt('scoreAsc', 'hacd.sortScoreAsc') +
          sopt('numAsc', 'hacd.sortNum') + sopt('numDesc', 'hacd.sortNumDesc') + sopt('name', 'hacd.sortName') +
        '</select>' +
        ' <button id="pfClear" class="ghost">' + t('btn.clear') + '</button>';
      poolFilter.querySelector('#pfShape').onchange = e => { window._pf_shape = e.target.value; renderHacdPanel(); };
      poolFilter.querySelector('#pfStyle').onchange = e => { window._pf_style = e.target.value; renderHacdPanel(); };
      poolFilter.querySelector('#pfMin').onchange = e => { window._pf_min = e.target.value; renderHacdPanel(); };
      poolFilter.querySelector('#pfSort').onchange = e => { window._pf_sort = e.target.value; renderHacdPanel(); };
      poolFilter.querySelector('#pfClear').onclick = () => {
        window._pf_shape = window._pf_style = window._pf_min = '';
        window._pf_sort = 'scoreDesc';
        renderHacdPanel();
      };
    }

    // 应用筛选与排序
    let shown = pitems.slice();
    const fShape = window._pf_shape || '', fStyle = window._pf_style || '', fMin = window._pf_min || '';
    if (fShape) shown = shown.filter(i => i.dims.shapes === fShape);
    if (fStyle) shown = shown.filter(i => i.dims.styles_or_color === fStyle);
    if (fMin) { const m = Number(fMin); if (isFinite(m)) shown = shown.filter(i => i.score >= m); }
    const sortBy = window._pf_sort || 'scoreDesc';
    const cmp = {
      scoreDesc: (a, b) => b.score - a.score,
      scoreAsc:  (a, b) => a.score - b.score,
      numAsc:    (a, b) => (a.number || 0) - (b.number || 0),
      numDesc:   (a, b) => (b.number || 0) - (a.number || 0),
      name:      (a, b) => String(a.name).localeCompare(String(b.name)),
    }[sortBy] || ((a, b) => b.score - a.score);
    shown.sort(cmp);

    if (!shown.length) {
      poolGrid.innerHTML = '<div class="muted" style="font-size:12px">' + t('hacd.noMatch') + '</div>';
    } else {
      // pickable=true —— 现在池子里的钻石可以勾选，用于批量赎回
      poolGrid.innerHTML = shown.map(i => cardHtml(i, S.poolChecked.includes(i.name), true)).join('');
      poolGrid.querySelectorAll('.hacd-card').forEach(el => {
        el.onclick = ev => {
          const n = el.dataset.name;
          // 点勾选圈 = 切换选中，不弹详情
          if (ev.target.closest('[data-check]')) {
            const k = S.poolChecked.indexOf(n);
            if (k >= 0) S.poolChecked.splice(k, 1); else S.poolChecked.push(n);
            // 同步到输入框，让成本预览跟着更新
            const inp = $('#redeemName');
            if (inp) inp.value = S.poolChecked.join(',');
            renderHacdPanel();
            return;
          }
          // 点其它区域 = 填进输入框 + 弹详情
          const inp = $('#redeemName');
          if (inp) { inp.value = n; S.poolChecked = [n]; refreshRedeemCost(); }
          const item = pitems.find(x => x.name === n);
          if (item) showHacdModal(item);
        };
      });
    }

    // 池内选择计数
    const pcEl = $('#poolSelCount');
    if (pcEl) pcEl.textContent = String(S.poolChecked.length);
  }

  // 同步「已选 N 颗」与预估
  const cnt = S.hacdChecked.length;
  const cntEl = $('#mintCount');
  if (cntEl) cntEl.textContent = String(cnt);
  const tagEl = $('#mintSelCount');
  if (tagEl) tagEl.textContent = cnt ? t('hacd.selCount2', { n: cnt }) : t('hacd.selNone2b');
  const bulk = $('#hacdDepositBulk');
  if (bulk) bulk.textContent = cnt ? t('hacd.depositBulk', { n: cnt }) : t('hacd.batchIn');
  const outBtn = $('#hacdBatchOut');
  if (outBtn) outBtn.textContent = t('hacd.batchOut');
  const est = $('#mintTotalEst');
  if (est) {
    if (!cnt) est.textContent = '—';
    else {
      const sel = (S.hacdList || []).filter(x => S.hacdChecked.includes(x.name));
      const total = sel.reduce((s, x) => s + (DiamondScore.analyse(x.name, x.number, x.visual_gene).score || 0), 0);
      est.textContent = total * 1e8 >= 1e15 ? (total / 1e7).toFixed(2) + 'e15' : String(total) + 'e8';
    }
  }

  // 赎回成本预览（2026-12-10）—— 见 refreshRedeemCost 的注释
  refreshRedeemCost();

  // ---- 事件绑定（每次重渲染都重新绑，元素是新建的）----
  const on = (sel, fn) => { const el = $(sel); if (el) el.onclick = fn; };

  on('#hacdLoadMine', () => loadHacdDetails());
  on('#hacdLoadPool', () => loadPoolHacd());

  /* 赎回输入框：输入/粘贴后实时刷新成本（防抖 400ms，避免每个字符打一次节点） */
  {
    const inp = $('#redeemName');
    if (inp) {
      let timer = null;
      inp.oninput = () => {
        clearTimeout(timer);
        timer = setTimeout(() => refreshRedeemCost(), 400);
      };
    }
  }

  on('#hacdSelAll', () => {
    S.hacdChecked = (S.hacdList || []).map(x => x.name);
    renderHacdPanel();
  });
  on('#hacdSelNone', () => {
    S.hacdChecked = [];
    renderHacdPanel();
  });

  // 批量存入（左卡）
  on('#hacdDepositBulk', () => {
    if (!S.hacdChecked.length) { log(t('hacd.needPick'), 'warn'); return; }
    runBatchHacd('in', S.hacdChecked.slice());
  });

  /* 批量赎回（右卡）—— 2026-12-10 改成支持多选
     优先级：池内勾选 > 输入框里的单个名字。
     原来是「输入框 > S.hacdChecked」，但 hacdChecked 是**左侧存入**的勾选集，
     拿来赎回会张冠李戴（勾了要存的钻，结果被当成要赎回的）。 */
  on('#hacdBatchOut', () => {
    let names = S.poolChecked.slice();
    if (!names.length) {
      const inp = ($('#redeemName') && $('#redeemName').value || '').trim().toUpperCase();
      if (/^[WTYUIAHXVMEKBSZN]{6}$/.test(inp)) names = [inp];
    }
    if (!names.length) { log(t('hacd.needPick'), 'warn'); return; }
    runBatchHacd('out', names);
  });

  // 池内全选 / 清空（2026-12-10）
  on('#poolSelAll', () => {
    const all = (S.poolHacdList || []);
    let shown = all.slice();
    const fShape = window._pf_shape || '', fStyle = window._pf_style || '', fMin = window._pf_min || '';
    if (fShape || fStyle || fMin) {
      shown = all.map(x => {
        const r = DiamondScore.analyse(x.name, x.number, x.visual_gene);
        return { ...x, score: r.score, dims: r };
      }).filter(i => {
        if (fShape && i.dims.shapes !== fShape) return false;
        if (fStyle && i.dims.styles_or_color !== fStyle) return false;
        if (fMin) { const m = Number(fMin); if (isFinite(m) && i.score < m) return false; }
        return true;
      });
    }
    S.poolChecked = shown.map(x => x.name);
    const inp = $('#redeemName');
    if (inp) inp.value = S.poolChecked.join(',');
    renderHacdPanel();
  });
  on('#poolSelNone', () => {
    S.poolChecked = [];
    const inp = $('#redeemName');
    if (inp) inp.value = '';
    renderHacdPanel();
  });

  /* 合约池存取记录（2026-12-10）
     容器在 #hacdPanel 里（不是 #panels）。

     ⚠ 不能简单地用 dataset.loaded 做一次性防抖（改过两次都不对）：
       · renderHacdPanel 每次勾选钻石都会重绘，若每次都重扫会打爆节点
       · 但设了标记后如果 renderTxList 抛异常 / 被别的渲染覆盖，
         标记还在，就永久卡在「正在扫描…」（用户实测遇到的）
     现在用**时间戳节流**：60 秒内不重复扫，超时了重新扫。
     这样既不会打爆节点，也能自愈。 */
  {
    const listEl = document.querySelector('#hacdPanel #hacdTxList');
    if (listEl) {
      const last = Number(listEl.dataset.lastScan || 0);
      const now = Date.now();
      // 节流：60 秒内不重扫；或列表还是空的（上次失败）就重试
      const isEmpty = !listEl.querySelector('.tx-row');
      if (now - last > 60000 || isEmpty) {
        listEl.dataset.lastScan = String(now);
        renderTxList(listEl, { limit: 200, scope: 'hacd', data: 'pool', pageKey: 'hacd' })
          .catch((e) => {
            console.warn('[tx] HACD 历史加载失败:', e && e.message);
            listEl.innerHTML = `<div class="muted">${t('tx.loadFail')}</div>`;
          });
      }
    }
  }
}

/** 一张钻石卡片（双卡布局共用） */
/**
 * 一张钻石卡片。
 *
 * 点击区域分两种（方案 B）：
 *   · 右上角圆点 .hc-check —— 只切换勾选，不弹窗
 *   · 卡片其它区域         —— 只弹详情，不改勾选
 *
 * 原来整张卡点击会同时做两件事，批量勾选时被弹窗打断，只看详情时又
 * 顺手改了勾选状态。
 *
 * @param {boolean} pickable  是否能勾选（合约池的钻石不可勾选）
 */
function cardHtml(i, picked, pickable) {
  let svg = '';
  try { svg = window.CreateDiamondImageTagSVG(i.visual_gene, 84); } catch (e) { svg = ''; }
  const check = pickable === false
    ? ''
    : '<div class="hc-check' + (picked ? ' on' : '') + '" data-check="1" title="' + t('hacd.selectHint') + '"></div>';
  return '<div class="hacd-card' + (picked ? ' picked' : '') + '" data-name="' + i.name + '">' +
    check + svg +
    '<div class="hc-name">' + i.name + '</div>' +
    '<div class="hc-score">' + i.score + ' ' + t('hacd.scoreUnit') + '</div></div>';
}

/** 详情弹窗（替代原右侧常驻面板） */
function showHacdModal(i) {
  const modal = $('#hacdModal'), body = $('#hacdModalBody');
  if (!modal || !body) return;
  let svg = '';
  try { svg = window.CreateDiamondImageTagSVG(i.visual_gene, 240); } catch (e) {}
  // 「标签：值」连写，不用 space-between —— 后者会把两者推到两端，
  // 中间一条长空白，读起来像两段无关的文字（用户反馈过）。
  //
  // ⚠ k / v 都可能是外部数据（钻石名、所属地址、铭文内容），必须转义
  //   （2026-11-12 审计 C-H3）。extra 是内部拼的 class 属性，不走 esc。
  const row = (k, v, extra) => v == null || v === ''
    ? ''
    : `<div class="det-row"><span class="k">${esc(k)}</span><span class="v"${extra || ''}>${esc(v)}</span></div>`;
  body.innerHTML =
    '<div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start">' +
      '<div style="flex:0 0 240px">' + svg + '</div>' +
      '<div class="det" style="flex:1;min-width:180px;font-size:12.5px">' +
        row(t('hacd.name'), i.name) +
        row(t('hacd.number'), i.number) +
        row(t('hacd.score'), i.score, ' style="color:var(--gold);font-weight:600"') +
        row(t('hacd.shape'), i.dims && i.dims.shapes) +
        row(t('hacd.style'), i.dims && i.dims.styles_or_color) +
        row(t('hacd.namelit'), i.dims && i.dims.nameliteral) +
        row(t('hacd.numlit'), i.dims && i.dims.numberliteral) +
        row(t('hacd.vg'), i.visual_gene) +
        (i.belong ? `<div class="det-row"><span class="k">${esc(t('hacd.owner'))}</span><span class="v">${esc(i.belong)}${copyBtn(i.belong)}</span></div>` : '') +
        (i.inscriptions && i.inscriptions.length ? row(t('hacd.insc'), i.inscriptions.join(', ')) : '') +
      '</div>' +
    '</div>';
  modal.hidden = false;
  const close = $('#hacdModalClose');
  if (close) close.onclick = () => { modal.hidden = true; };
  modal.onclick = ev => { if (ev.target === modal) modal.hidden = true; };
}

/** 交易详情弹窗的关闭 —— 在 boot() 里绑一次即可（元素是静态的）。 */
function initTxModal() {
  const modal = $('#txModal');
  if (!modal) return;
  const close = $('#txModalClose');
  if (close) close.onclick = () => { modal.hidden = true; };
  modal.onclick = ev => { if (ev.target === modal) modal.hidden = true; };
}


// showHacdDetail 已被 showHacdModal 取代（详情改为弹窗）

// ===================== 批量转入 / 批量赎回（D43） =====================
//
// v1.3.0（2026-11-11）之后两端行为不再对称：
//   • 存入：合约 PayableHACD 走 rv64im 内核 score_sum，一次最多 200 颗
//           → **打包成一笔交易，只签一次**。
//   • 赎回：仍是 1 颗/笔（要逐颗算挑钻溢价，内核只返回总和，拆不出单颗）
//           → 仍拆成 N 笔逐笔广播。
async function runBatchHacd(kind, names) {
  if (!names || !names.length) { log(t('hacd.needPick'), 'warn'); return; }
  readCfgFromUI();
  if (!S.addr) { log(t('acct.locked'), 'err'); return; }

  // 存入超上限直接拒绝，不静默截断
  if (kind === 'in' && names.length > MINT_MAX) {
    log(t('hacd.tooMany', { n: names.length, max: MINT_MAX }), 'warn');
    return;
  }

  const opLabel = t(kind === 'in' ? 'hacd.batchOpIn' : 'hacd.batchOpOut');

  // ★ 防呆 1：方向横幅。批量存入/赎回的按钮相邻，实测出现过「刚赎回完又误点存入、
  //   同一颗钻石 42 秒内先出后进」的情况，故在确认框顶部用醒目色标出资金方向。
  const dirText = t(kind === 'in' ? 'hacd.dirIn' : 'hacd.dirOut', { n: names.length });
  const dirHtml = '<div class="dirbanner ' + (kind === 'in' ? 'dir-in' : 'dir-out') + '">' + dirText + '</div>';

  // 二次确认：明确告知方向；存入告知打包成一笔，赎回告知拆成 N 笔
  const okGo = await modal({
    title: t('hacd.batchTitle', { op: opLabel, n: names.length }),
    fields: [], okLabel: t('btn.ok'),
    warn: kind === 'in'
      ? t('hacd.batchPlanOne', { n: names.length })
      : t('hacd.batchPlan', { n: names.length }),
    extraHtml: dirHtml + '<div class="muted" style="margin-top:6px;font-family:Consolas,monospace">' + names.join(',') + '</div>',
  });
  if (!okGo) return;

  log(t('hacd.batchStart', { op: opLabel, n: names.length }), 'ok');

  // ---- 存入：一次打包（主进程 hacd 模式接受名字列表，一次构造 + 一次广播） ----
  // ⚠ 必须用 redeemBatch 而不是 redeem：tx:redeem 只构造不广播。
  if (kind === 'in') {
    const r1 = await window.api.redeemBatch({
      names, kind, toAddr: undefined,
      node: S.cfg.node, contract: S.cfg.contract, mainAddr: S.addr,
    });
    if (!r1.ok) { logErr(t('hacd.batchIn'), r1); return; }
    const it = (r1.items || [])[0];
    if (it && it.ok) log(t('hacd.batchOneOk', { n: names.length }), 'ok');
    else logErr(t('hacd.batchIn'), it || r1);
    S.hacdChecked = [];
    refreshOverview();
    startBatchCooldown('out');
    if (S.tab === 'hacd') renderHacdPanel();
    return;
  }

  // ---- 赎回：仍逐颗（合约限制） ----
  const toAddr = S.addr;
  const r = await window.api.redeemBatch({
    names, kind, toAddr,
    node: S.cfg.node, contract: S.cfg.contract, mainAddr: S.addr,
  });
  if (!r.ok) { logErr(t('hacd.batchIn'), r); return; }

  (r.items || []).forEach((it, i) => {
    const n = r.total;
    if (it.alreadyOnChain) {
      // 该交易此前已上链（hash 已存在于链上）：资产状态已生效，不算失败
      log(t('hacd.batchItemChain', { i: i + 1, n, name: it.name, h: it.height || '?' }), 'warn');
    } else if (it.ok) {
      log(t('hacd.batchItemOk', { i: i + 1, n, name: it.name, hash: (it.hash || '').slice(0, 16) + '…' }), 'ok');
    } else log(t('hacd.batchItemFail', { i: i + 1, n, name: it.name, err: it.translated || it.error }), 'err');
  });
  if (r.failed === 0) {
    log(t('hacd.batchAllOk', { op: opLabel, n: r.total }) + (r.onChain ? t('hacd.batchOnChainNote', { n: r.onChain }) : ''), 'ok');
  } else log(t('hacd.batchDone', { op: opLabel, ok: r.succeeded, fail: r.failed, n: r.total }), r.succeeded ? 'warn' : 'err');
  // 全部成功则清空勾选，避免误重复提交
  if (r.failed === 0) { S.hacdChecked = []; }
  refreshOverview();
  // ★ 防呆 2：给「反方向」按钮加短冷却，防止刚赎回完又误点存入
  startBatchCooldown(kind === 'in' ? 'out' : 'in');
  if (S.tab === 'hacd') renderHacdPanel();
}

// 批量操作后的反向冷却（秒）。期间反向按钮禁用并倒数，避免连点造成
// 「刚赎回又存回」这类反向误操作。
let _batchCooldown = { until: 0, kind: null, timer: null };
function startBatchCooldown(kind, secs = 30) {
  _batchCooldown = { until: Date.now() + secs * 1000, kind, timer: null };
  log(t('hacd.cool', { op: t(kind === 'in' ? 'hacd.batchOpIn' : 'hacd.batchOpOut'), s: secs }), 'warn');
  const tick = () => {
    const left = Math.ceil((_batchCooldown.until - Date.now()) / 1000);
    if (left <= 0) { _batchCooldown = { until: 0, kind: null, timer: null }; renderHacdPanel(); return; }
    if (S.tab === 'hacd') renderHacdPanel();
    _batchCooldown.timer = setTimeout(tick, 1000);
  };
  _batchCooldown.timer = setTimeout(tick, 1000);
}
function cooldownLeft(kind) {
  if (_batchCooldown.kind !== kind) return 0;
  const left = Math.ceil((_batchCooldown.until - Date.now()) / 1000);
  return left > 0 ? left : 0;
}

// 把钻石名列表填入「存入兑换 hacds」操作卡的 names 输入框，并切到该页
function fillDepositNames(names) {
  const csv = names.join(',');
  window._opPrefill = Object.assign({}, window._opPrefill, { redeem: { names: csv } });
  // redeem（存入兑换 hacds）属于 HACD 页签，不是交易页
  S.tab = 'hacd'; renderTabs(); renderPanels();
  applyOpPrefill();
  log(t('hacd.fillBulk', { n: names.length }) + csv, 'ok');
}
// 填入「赎回 HACD」操作卡的 names 输入框
function fillRedeemNames(names) {
  const csv = names.join(',');
  window._opPrefill = Object.assign({}, window._opPrefill, { redeemHacd: { names: csv } });
  // redeemHacd（赎回 HACD）同样属于 HACD 页签
  S.tab = 'hacd'; renderTabs(); renderPanels();
  applyOpPrefill();
  log(t('hacd.fillBulk', { n: names.length }) + csv, 'ok');
}
// 渲染操作页后把暂存的预填值写进对应输入框（渲染即清空，故每帧重放）
function applyOpPrefill() {
  const pf = window._opPrefill;
  if (!pf) return;
  OPS.forEach(op => {
    const vals = pf[op.id];
    if (!vals) return;
    const card = document.querySelector('[data-op-card="' + op.id + '"]');
    if (!card) return;
    Object.keys(vals).forEach(fn => {
      const inp = card.querySelector('input[data-fname="' + fn + '"]');
      if (inp) inp.value = vals[fn];
    });
  });
}

// ===================== 启动 =====================
// ===================== 语言切换 =====================
function initLang() {
  const I = window.I18N;
  const saved = S.cfg.lang;
  const lang = I.SUPPORTED.includes(saved) ? saved : I.detectDefault();
  I.setLang(lang);
  const sel = $('#langSel');
  if (sel) {
    sel.value = lang;
    sel.onchange = async () => {
      I.setLang(sel.value);
      S.cfg.lang = sel.value;
      readCfgFromUI();
      await window.api.saveCfg(S.cfg);
      applyI18nStatic();
      renderTabs(); renderPanels();
      if (S.overview) renderAssets(S.overview);
      renderLoanStatus();
      log('Language: ' + sel.value);
    };
  }
}

// ===================== 界面密度 / 折叠 / 缩放（D49） =====================
// 笔记本小屏优化：面板可折叠、日志可拖拽高度、字号可缩放并持久化。
const UI = { zoom: 1, collapsed: {} };

// 把界面偏好（缩放/折叠/日志高度）写回配置，与网络配置同存 config.json。
// 先 readCfgFromUI 保留 node/indexer/contract 的当前输入，再落盘。
async function saveCfg() {
  try {
    S.cfg.zoom = UI.zoom;
    S.cfg.collapsed = UI.collapsed;
    if (UI.logH) S.cfg.logH = UI.logH;
    await window.api.saveCfg(S.cfg);
  } catch (e) { /* 配置写入失败不影响使用 */ }
}

function applyZoom() {
  try { document.documentElement.style.fontSize = (13 * UI.zoom) + 'px'; } catch (e) {}
  const el = $('#zoomVal'); if (el) el.textContent = Math.round(UI.zoom * 100) + '%';
}
function setCollapsed(paneEl, on) {
  if (!paneEl) return;
  paneEl.classList.toggle('ov-collapsed', !!on);
  const t = paneEl.querySelector('.ov-toggle');
  if (t) t.setAttribute('aria-expanded', on ? 'false' : 'true');
}
function initPanelToggles() {
  // 2026-12-17：原首页三卡折叠控件已随三卡移除（概览/资产/协议/借贷各自成页）。
  // 2026-12-22（v0.4.9）：日志改为**默认显示**（用户要求）——底部常驻，可点 ✕ 收起，
  //   或从「设置 → 查看日志」再打开。
  const logwrap = $('#logwrap');
  if (logwrap) {
    logwrap.hidden = false;
    const lg0 = $('#log'); if (lg0) lg0.scrollTop = lg0.scrollHeight;
  }
  const openLog = () => {
    if (!logwrap) return;
    logwrap.hidden = !logwrap.hidden;
    if (!logwrap.hidden) {
      const lg = $('#log'); if (lg) lg.scrollTop = lg.scrollHeight;
    }
  };
  const logBtn = $('#btnLogOpen'); if (logBtn) logBtn.onclick = openLog;
  const logClose = $('#logClose'); if (logClose) logClose.onclick = () => { if (logwrap) logwrap.hidden = true; };
  // 日志高度可拖拽（抽屉内）
  const rz = $('#logResize'), logEl = $('#log');
  if (rz && logEl) {
    let dragging = false, startY = 0, startH = 0;
    rz.onmousedown = (e) => {
      dragging = true; startY = e.clientY; startH = logEl.offsetHeight;
      document.body.style.userSelect = 'none'; e.preventDefault();
    };
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const h = Math.max(60, Math.min(startH + (startY - e.clientY), window.innerHeight * 0.6));
      logEl.style.height = h + 'px';
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false; document.body.style.userSelect = '';
      UI.logH = logEl.offsetHeight; saveCfg();
    });
    if (UI.logH) logEl.style.height = UI.logH + 'px';
  }
  // 缩放按钮（设置页内）
  const zi = $('#zoomIn'), zo = $('#zoomOut'), zr = $('#zoomReset');
  if (zi) zi.onclick = () => { UI.zoom = Math.min(1.6, +(UI.zoom + 0.1).toFixed(2)); applyZoom(); saveCfg(); };
  if (zo) zo.onclick = () => { UI.zoom = Math.max(0.8, +(UI.zoom - 0.1).toFixed(2)); applyZoom(); saveCfg(); };
  if (zr) zr.onclick = () => { UI.zoom = 1; applyZoom(); saveCfg(); };
  applyZoom();
}

/** 顶栏「设置」按钮 + 侧栏设置项已走 selectTab；这里只绑设置页里的按钮。 */
function initSettings() {
  const b = $('#btnSettings');
  if (b) b.onclick = () => selectTab('settings');
  // 未解锁时顶栏的「打开钱包文件…」快捷入口
  const bo = $('#btnOpenTop');
  if (bo) bo.onclick = () => { const o = $('#btnOpen'); if (o) o.click(); };
  // 钱包管理（设置页内第二个按钮）
  const m2 = $('#btnWalletMgr2');
  if (m2) m2.onclick = () => { const m = $('#btnWalletMgr'); if (m) m.click(); };
  // 复制合约地址（2026-12-19）：读取输入框当前值
  const cc = $('#contractCopy');
  if (cc) cc.onclick = () => { const v = ($('#contract') && $('#contract').value || '').trim(); if (v) copyAndToast(v); };
}

// ===================== 钱包自更新（2026-12-22 v0.5.1）=====================
//
// 需求：「检测到 GitHub 有更新版本，提示是否下载更新。」
//
// 分工：
//   · 主进程（app-update.js）负责网络、版本比较、下载、SHA-256 校验；
//   · 渲染层只负责展示与用户决策，不碰文件、不碰网络。
//
// 三条通路：
//   1. 启动 8 秒后主进程静默检查，有新版推 'appupdate:available' -> 弹窗询问
//   2. 设置页「关于与更新」里手动检查 -> 内联展示状态
//   3. 下载是流式的，进度走 'appupdate:progress'
//
// 为什么下载完不自动装：安装程序会替换正在运行的 exe（Windows 会拒绝），
// 强制重启会让用户以为钱包崩了。改成「打开安装包」让用户自己走完向导，
// 也顺便让用户看清装的是什么。

const UPD = {
  info: null,          // 最近一次 check 的结果
  downloading: false,
  downloadedPath: '',  // 已下载且校验通过的安装包
  busy: false,
  pct: 0,
};

/** 把字节数变成 123.4 MB。 */
const updSize = (n) => {
  const b = Number(n) || 0;
  if (b >= 1024 * 1024 * 1024) return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(0) + ' KB';
  return b + ' B';
};

/** 更新说明里只保留纯文本（Release body 是 markdown，这里不做渲染，避免注入）。 */
function updNotesText(md) {
  return String(md || '')
    .replace(/\r/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*/g, '')
    .replace(/`/g, '')
    .replace(/\[(.*?)\]\((.*?)\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 设置页的状态文案重绘。 */
function updRenderSettings() {
  const cur = $('#updCurVer');
  if (cur) cur.textContent = 'v' + String(S.ver || '—');
  const st = $('#updStatus');
  const dlBtn = $('#btnUpdDownload');
  const inBtn = $('#btnUpdInstall');
  if (!st) return;

  st.className = 'muted';
  if (UPD.downloading) {
    st.textContent = t('upd.downloading', { pct: UPD.pct || 0 });
    st.className = '';
  } else if (UPD.downloadedPath) {
    st.textContent = t('upd.dlDone');
    st.className = 'upd-ok';
  } else if (UPD.info && UPD.info.ok && UPD.info.hasUpdate) {
    st.textContent = t('upd.newVerShort', { v: UPD.info.latest });
    st.className = 'upd-ok';
  } else if (UPD.info && UPD.info.ok) {
    st.textContent = t('upd.upToDate');
  } else if (UPD.info && UPD.info.ok === false) {
    st.textContent = t('upd.checkFail', { e: UPD.info.error || UPD.info.reason || '—' });
    st.className = 'upd-err';
  } else {
    st.textContent = t('upd.notChecked');
  }

  if (dlBtn) {
    const show = !UPD.downloading && !UPD.downloadedPath &&
      !!(UPD.info && UPD.info.ok && UPD.info.hasUpdate && UPD.info.assets && UPD.info.assets.primary);
    dlBtn.hidden = !show;
    dlBtn.textContent = t('upd.download');
  }
  if (inBtn) inBtn.hidden = !UPD.downloadedPath;
}

/** 进度条（设置页 + 弹窗各一套，统一更新）。 */
function updSetProgress(pct, txt) {
  UPD.pct = (pct == null ? 0 : pct);
  const p1 = $('#updProgressBar'), w1 = $('#updProgressWrap'), t1 = $('#updProgressTxt');
  const p2 = $('#updModalProgBar'), w2 = $('#updModalProgWrap'), t2 = $('#updModalProgTxt');
  if (w1) w1.hidden = (pct == null);
  if (w2) w2.hidden = (pct == null);
  if (p1) p1.style.width = (pct == null ? 0 : pct) + '%';
  if (p2) p2.style.width = (pct == null ? 0 : pct) + '%';
  if (t1) { t1.hidden = (txt == null); t1.textContent = txt || ''; }
  if (t2) { t2.hidden = (txt == null); t2.textContent = txt || ''; }
}

/** 检查更新（手动）。settingsOnly=true 时结果落在设置页，不弹窗。 */
async function updCheck({ settingsOnly = false } = {}) {
  if (UPD.busy) return;
  UPD.busy = true;
  const st = $('#updStatus');
  if (st && settingsOnly) { st.textContent = t('upd.checking'); st.className = 'muted'; }
  try {
    const r = await window.api.checkAppUpdate({});
    UPD.info = r;
    updRenderSettings();
    if (!r || !r.ok) {
      log(t('upd.checkFail', { e: (r && (r.error || r.reason)) || '—' }), 'err');
      return r;
    }
    if (r.hasUpdate) {
      log(t('upd.newVer', { v: r.latest }), 'ok');
      if (!settingsOnly) updShowModal(r);
    } else {
      log(t('upd.upToDate'), 'ok');
    }
    return r;
  } catch (e) {
    UPD.info = { ok: false, error: String(e && e.message || e) };
    updRenderSettings();
    log(t('upd.checkFail', { e: String(e && e.message || e) }), 'err');
  } finally { UPD.busy = false; }
}

/** 弹出「发现新版本」对话框。 */
function updShowModal(info) {
  const m = $('#updModal'), body = $('#updModalBody');
  if (!m || !body) return;
  const a = (info.assets && info.assets.primary) || null;

  body.innerHTML = `
    <div class="upd-meta">
      <span>${t('upd.current')} <b>v${info.current}</b></span>
      <span>${t('upd.asset')} <b>v${info.latest}</b><span class="upd-tag">${a ? (a.kind === 'setup' ? 'Setup' : (a.kind || 'portable')) : ''}</span></span>
      ${a && a.size ? `<span>${t('upd.size')} <b>${updSize(a.size)}</b></span>` : ''}
      ${info.publishedAt ? `<span>${t('upd.published')} <b>${String(info.publishedAt).slice(0, 10)}</b></span>` : ''}
    </div>
    <div class="upd-notes" id="updNotesBox"></div>`;
  const nb = body.querySelector('#updNotesBox');
  const txt = updNotesText(info.notes);
  nb.textContent = txt || t('upd.notes');

  const go = $('#updGo'), later = $('#updLater');
  if (UPD.downloadedPath) {
    // 已经下好了 -> 按钮改成「打开安装包」
    if (go) { go.disabled = false; go.textContent = t('upd.install'); go.className = 'primary'; go.onclick = updOpenInstaller; }
    if (later) { later.textContent = t('upd.later'); later.onclick = updCloseModal; }
  } else {
    if (go) { go.disabled = false; go.textContent = t('upd.download'); go.className = 'primary'; go.onclick = updStartDownload; }
    // 「稍后」= 跳过这个版本：记进配置，同一版本不再自动提示
    if (later) { later.textContent = t('upd.skipThis'); later.onclick = updSkipVersion; }
  }
  updSetProgress(null, null);
  m.hidden = false;
}

function updCloseModal() {
  const m = $('#updModal');
  if (m) m.hidden = true;
}

async function updSkipVersion() {
  const v = UPD.info && UPD.info.latest;
  if (v) {
    try { await window.api.skipAppVersion(v); } catch (e) {}
    log(t('upd.skipThis') + ' v' + v, '');
  }
  updCloseModal();
}

/** 开始下载（弹窗与设置页共用）。 */
async function updStartDownload() {
  if (UPD.downloading) return;
  const info = UPD.info;
  const a = info && info.assets && info.assets.primary;
  if (!a) { log(t('upd.dlFail', { e: 'no asset' }), 'err'); return; }

  UPD.downloading = true;
  const go = $('#updGo');
  if (go) { go.disabled = true; go.textContent = t('upd.checking'); }
  updRenderSettings();
  updSetProgress(0, t('upd.downloading', { pct: 0 }));

  try {
    const r = await window.api.downloadAppUpdate(a);
    if (r && r.ok) {
      UPD.downloadedPath = r.path;
      log((r.reused ? t('upd.reused') : t('upd.dlDone')) + ' · ' + updSize(r.size), 'ok');
      if (r.sha256) log(t('upd.verifyOk') + ' · ' + r.sha256.slice(0, 16) + '…', 'ok');
      updSetProgress(100, t('upd.dlDone'));
      const m = $('#updModal');
      if (m && !m.hidden) updShowModal(UPD.info);   // 弹窗内按钮切成「打开安装包」
      setTimeout(() => { if (!UPD.downloading) updSetProgress(null, null); }, 1200);
    } else {
      const why = (r && (r.error || r.reason)) || '—';
      if (why === 'cancelled') log(t('upd.dlCancel'), '');
      else log(t('upd.dlFail', { e: why }), 'err');
      updSetProgress(null, null);
      if (go) { go.disabled = false; go.textContent = t('upd.download'); }
    }
  } catch (e) {
    log(t('upd.dlFail', { e: String(e && e.message || e) }), 'err');
    updSetProgress(null, null);
  } finally {
    UPD.downloading = false;
    if (!UPD.downloadedPath && go) go.disabled = false;
    updRenderSettings();
  }
}

/** 打开已下载的安装包。 */
async function updOpenInstaller() {
  const p = UPD.downloadedPath;
  if (!p) return;
  try {
    const r = await window.api.installAppUpdate(p);
    if (r && r.ok) { log(t('upd.installing'), 'ok'); updCloseModal(); }
    else log(t('upd.openFail', { e: (r && r.error) || '—' }), 'err');
  } catch (e) {
    log(t('upd.openFail', { e: String(e && e.message || e) }), 'err');
  }
}

/** 绑事件 + 监听主进程推送。只调一次。 */
function initAppUpdate() {
  const c1 = $('#btnCheckApp');
  if (c1) c1.onclick = () => updCheck({ settingsOnly: true });
  const d1 = $('#btnUpdDownload');
  if (d1) d1.onclick = updStartDownload;
  const i1 = $('#btnUpdInstall');
  if (i1) i1.onclick = updOpenInstaller;
  const r1 = $('#btnUpdRelease');
  if (r1) r1.onclick = async () => { try { await window.api.openAppRelease(); } catch (e) {} };
  const x1 = $('#updModalClose');
  if (x1) x1.onclick = updCloseModal;

  // 进度推送
  if (window.api.onAppUpdateProgress) {
    window.api.onAppUpdateProgress((p) => {
      if (!p) return;
      if (p.phase === 'downloading') {
        const txt = t('upd.downloading', { pct: p.pct }) +
          '  ' + updSize(p.got) + ' / ' + updSize(p.total);
        updSetProgress(p.pct, txt);
        const go = $('#updGo');
        if (go) go.textContent = t('upd.checking');
        updRenderSettings();
      } else if (p.phase === 'cancelled') {
        updSetProgress(null, null);
      }
    });
  }
  // 主进程的下载/校验日志（让用户看见进度之外发生了什么）
  if (window.api.onAppUpdateLog) {
    window.api.onAppUpdateLog((line) => { if (line) log(String(line).replace(/^\[app-update\]\s*/, ''), ''); });
  }
  // 启动时的静默检查结果：有新版才弹
  if (window.api.onAppUpdateAvailable) {
    window.api.onAppUpdateAvailable((info) => {
      if (!info || !info.hasUpdate) return;
      UPD.info = info;
      updRenderSettings();
      log(t('upd.newVer', { v: info.latest }), 'ok');
      updShowModal(info);
    });
  }

  // 读当前版本 + 已下载文件（可能有上次下好没装的）
  (async () => {
    try {
      const inf = await window.api.appUpdateInfo();
      if (inf && inf.currentVersion) {
        const v = String(inf.currentVersion).replace(/^v/, '');
        if (v !== String(S.ver || '')) S.ver = v;
      }
      if (inf && Array.isArray(inf.downloaded) && inf.downloaded.length) {
        UPD.downloadedPath = inf.downloaded[0].path;
      }
    } catch (e) {}
    updRenderSettings();
  })();
}

// ===================== 启动 =====================
// 顶栏版本号：以主进程 package.json 为准，避免 UI 写死版本与发布版本漂移（index.html
// 里的静态文本仅作未加载时的兜底）。取不到就保留静态值，不影响启动。
async function initAppVersion() {
  try {
    const v = await window.api.appVersion();
    if (v) S.ver = String(v).replace(/^v/, '');
    const el = document.querySelector('.ver');
    if (v && el) el.textContent = 'v' + String(v).replace(/^v/, '');
    updRenderSettings();   // 设置页「当前版本」跟着刷新
  } catch { /* 保留 index.html 的静态兜底版本 */ }
}

(async function boot() {
  await initCfg();
  initAppVersion();   // 不 await：取版本失败也不能阻塞启动
  initLang();
  UI.zoom = S.cfg.zoom || 1;
  UI.collapsed = S.cfg.collapsed || {};
  UI.logH = S.cfg.logH || 0;
  applyI18nStatic();
  initPanelToggles();
  initSettings();        // 顶栏设置按钮 / 设置页内快捷入口（2026-12-17）
  initAppUpdate();       // 钱包自更新：检查 GitHub 新版本、提示下载（2026-12-22）
  initNodeSwitch();      // 节点来源徽章 + 自动切换监听（2026-12-09）
  initTxModal();         // 交易详情弹窗关闭（2026-12-10）
  renderTabs();
  renderPanels();
  const st = await window.api.walletStatus();
  if (st.unlocked) {
    setAccount(st.address, true);
    log(t('w.unlocked', { a: st.address }), 'ok');
  } else {
    /* 未解锁也要拉一次协议状态（2026-12-10）。
       池子、价格、LP、hacds 流通量都是公开数据，首页应该直接可见。
       setAccount 在未解锁时会提前 return，走不到 refreshOverview。 */
    log(t('log.ready'));
    refreshOverview().catch(() => {});
  }
})();
