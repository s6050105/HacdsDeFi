/* ==========================================================================
   hacds.com — 节点与合约客户端
   所有链上读取都走这里。不依赖任何外部库。
   ========================================================================== */
(function () {
  'use strict';

  const CFG = window.HACDS_CONFIG;

  /* ---------- 底层 HTTP ---------- */

  async function get(path, timeoutMs) {
    const base = CFG.useLocal ? CFG.localNode : CFG.apiBase;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs || 12000);
    try {
      const r = await fetch(base + path, { signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally {
      clearTimeout(timer);
    }
  }

  /** 调合约视图（sandboxcall，只读、不耗 gas、不上链） */
  async function callView(fn, params, caller) {
    return callViewAt(CFG.contract, fn, params, caller);
  }

  /**
   * 指定合约地址的只读调用（2026-11-18：用于金库分红合约 B）。
   *
   * @param {string} contract 目标合约地址
   * @param {string} fn       函数名
   * @param {string} [params] "值:类型,..." 形式
   * @param {string} [caller] 调用者（默认用部署者地址，保证 gas 预扣不会失败）
   */
  async function callViewAt(contract, fn, params, caller) {
    const me = caller || '15fv6cNEapTNqYhigMPr38pC1XRKn3Wh5q';
    let q = '/query/contract/sandboxcall?contract=' + encodeURIComponent(contract) +
            '&function=' + encodeURIComponent(fn) + '&caller=' + encodeURIComponent(me);
    if (params) q += '&params=' + encodeURIComponent(params);
    const r = await get(q);
    if (r.ret !== 0) throw new Error(r.err || ('contract error ' + r.ret));
    return r.ret_val;
  }

  /* ---------- 链上查询 ---------- */

  /** 最新区块高度 */
  async function blockHeight() {
    const r = await get('/query/block/height/latest');
    return Number(r.height);
  }

  /** 地址余额（HAC / HACD / 资产） */
  async function balance(addr) {
    const r = await get('/query/balance?address=' + encodeURIComponent(addr) + '&assets=true&diamonds=true');
    const item = (r.list || [])[0] || {};
    return {
      hac: item.hacash || '0:248',
      hacdCount: Number(item.diamond || 0),
      diamonds: (item.diamonds || '').match(/.{6}/g) || [],
      assets: item.assets || [],
    };
  }

  /** 合约池内的 HACD（可赎回的） */
  async function poolHacd() {
    const b = await balance(CFG.contract);
    return b.diamonds;
  }

  /**
   * HACD 详情（名字 → 基因/编号），用于本地算分。
   *
   * ⚠ 必须分片（2026-12-16）。
   *
   * 索引器的 /api/diamond/details 硬限制 `len(names) <= 200`，超过直接 400。
   * 而前端原来是一次性把池内全部名字传过去 —— 池子涨到 276 颗后，
   * 整个请求被拒，details 变成 undefined，调用方只能退化成
   * `{number: 0, visual_gene: ''}`，于是**所有钻石**都画不出图、
   * 详情显示「error imgstuffhex length」。
   *
   * 症状容易误判成「Mac 上不显示」，其实是池子长大的必然结果。
   *
   * 分片大小取 100：留足余量，同时并发不宜过多（索引器对节点有并发闸门）。
   */
  const DETAIL_CHUNK = 100;

  async function diamondDetails(names) {
    if (!names || !names.length) return [];
    const base = CFG.useLocal ? CFG.localNode : CFG.apiBase;

    const chunks = [];
    for (let i = 0; i < names.length; i += DETAIL_CHUNK) {
      chunks.push(names.slice(i, i + DETAIL_CHUNK));
    }

    /* 串行而不是 Promise.all：索引器后面要逐颗查节点，
       并发太多反而慢，还可能撞到它自己的并发上限。 */
    const out = [];
    for (const part of chunks) {
      try {
        const r = await fetch(base + '/api/diamond/details', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ names: part }),
        }).then(x => x.json());
        if (r && Array.isArray(r.list)) out.push(...r.list);
      } catch (e) {
        /* 单批失败不影响其它批 —— 拿到的照样能画，缺的走兜底 */
        console.warn('[diamondDetails] 批次失败:', e && e.message);
      }
    }
    return out;
  }

  /* ---------- 协议状态（#4000） ---------- */

  const PROTO_VIEWS = [
    ['ammHac',        'amm_reserves'],
    ['ammDs',         'amm_reserve_ds'],
    ['poolPrice',     'pool_price'],
    ['lpTotal',       'lp_total'],
    ['totalHac',      'tot_hac'],
    ['totHacNominal', 'tot_hac_nominal'],
    ['providers',     'providers_total'],
    ['lendableAmm',   'lendable_amm'],
    ['utilization',   'utilization'],
    ['totalDebt',     'total_debt'],
    ['netClaims',     'net_claims'],
    ['reserveHac',    'reserve_hac'],
    ['deficitHac',    'deficit_hac'],
    ['hcut',          'hcut'],
    ['lcut',          'lcut'],
    ['borrowPaused',  'borrow_paused'],
    ['refPrice',      'ref_price_of'],
    /* 价格熔断（2026-12-12）：现货偏离平滑价超 ±20% 时置 1，
       只暂停新增借款，不影响清算。没有这个字段时界面点「借款」
       只会弹一个错误码，用户不知道为什么借不了。 */
    ['refPaused',     'ref_paused'],
    ['hacdScore',     'hacd_score_total'],
    ['hacdCount',     'hacd_count'],
    ['hacdAvg',       'hacd_avg_score'],
    ['coverage',      'hacd_coverage'],
    ['liqRatio',      'liq_coll_ratio'],
    ['borrowRatio',   'borrow_coll_ratio'],
  ];

  /**
   * hacds 流通三件套（2026-12-12）。
   *
   * 「池里有 2393 亿 hacds」容易让人以为那就是全部流通量。实际要拆开看：
   *
   *   已存入 HACD 兑换总量 = res:hacd_score
   *     mint 100% 不打折（MINT_HAIRCUT_BPS=10000），所以这个分数同时就是
   *     「已换出的 hacds 总量」。赎回会减少它 → 天然已扣掉赎回的那部分。
   *
   *   已回收销毁 = tre:ds（赎回费 20%，合约里没有提取函数，永久退出流通）
   *
   *   实际流通 = 总量 − 池内 − 已销毁
   *
   * ⚠ 没有扣「待发 LP 奖励」：合约的 lp_pending_ds 是**按地址**算的
   *   （lp_pending_ds(who)），拿不到全局总量。实测用当前地址算出的
   *   126,549,337 扣进去会得到 4,782,572,491，与钱包显示的对不上 ——
   *   说明钱包侧也没扣。这里保持同样口径，数值才能对上。
   */
  async function circulationDs(caller) {
    const [minted, burned, pool] = await Promise.all([
      callView('hacd_score_total', null, caller).catch(() => null),
      callView('treasury_pending', '1:u128', caller).catch(() => null),
      callView('amm_reserve_ds', null, caller).catch(() => null),
    ]);
    const B = (v) => { try { return BigInt(String(v == null ? 0 : v)); } catch (e) { return 0n; } };
    const m = B(minted), b = B(burned), p = B(pool);
    // 任一关键量为空就不给流通量，避免拿 0 减出个假数
    const ok = minted != null && burned != null && pool != null;
    return {
      mintedDs: minted, burnedDs: burned, poolDs: pool,
      circDs: ok ? (m - p - b).toString() : null,
      ok,
    };
  }

  /** 批量拉协议状态。任一失败不影响其他（返回 null）。 */
  async function protocolState(caller) {
    const out = {};
    const results = await Promise.allSettled(
      PROTO_VIEWS.map(([, fn]) => callView(fn, null, caller))
    );
    results.forEach((r, i) => {
      out[PROTO_VIEWS[i][0]] = r.status === 'fulfilled' ? r.value : null;
    });
    return out;
  }

  /** 单用户状态 */
  async function userState(addr) {
    const p = addr + ':address';
    const views = [
      ['due',       () => callView('balance_ds', p, addr)],
      ['hacBal',    () => callView('balance_hac', p, addr)],
      ['lpShares',  () => callView('lp_share_of', p, addr)],
      ['lpPendingHac', () => callView('lp_pending_hac', p, addr)],
      ['lpPendingDs',  () => callView('lp_pending_ds', p, addr)],
      ['debt',      () => callView('loan_debt_of', p, addr)],
      ['coll',      () => callView('loan_coll_of', p, addr)],
      ['debtNow',   () => callView('loan_debt_now', p, addr)],
      ['health',    () => callView('loan_health', p, addr)],
      ['bad',       () => callView('bad_of', p, addr)],
    ];
    const out = {};
    const rs = await Promise.allSettled(views.map(([, f]) => f()));
    rs.forEach((r, i) => { out[views[i][0]] = r.status === 'fulfilled' ? r.value : null; });
    return out;
  }

  /* ---------- 版本探测 ---------- */

  let _version = null;

  /**
   * 探测合约版本：#4000 有 hcut() 视图，#2000 没有。
   * 结果缓存，避免每次调用都探一次。
   */
  async function detectVersion() {
    if (_version) return _version;
    try {
      await callView('hcut');
      _version = 'v4000';
    } catch (e) {
      _version = 'v2000';
    }
    return _version;
  }

  /* ---------- 格式化 ---------- */

  const ZHU = 1e8;

  /** "4:240" → HAC 数值 */
  function parseHac(s) {
    if (!s) return 0;
    if (typeof s === 'number') return s;
    const i = String(s).indexOf(':');
    if (i < 0) return Number(s) || 0;
    return Number(s.slice(0, i)) / Math.pow(10, 248 - Number(s.slice(i + 1)));
  }

  /** atoms / zhu 数值 → 可读字符串 */
  function fmt(n, decimals) {
    if (n == null || isNaN(n)) return '—';
    const d = decimals == null ? 2 : decimals;
    return Number(n).toLocaleString(undefined, {
      minimumFractionDigits: d, maximumFractionDigits: d,
    });
  }

  /** 大整数安全格式化（超过 2^53 时用字符串处理） */
  function fmtBig(s) {
    if (s == null) return '—';
    return String(s).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* ==========================================================================
     按资产精度格式化金额（2026-12-12 新增）
     --------------------------------------------------------------------------
     为什么要有这一层：hacds 是 decimal=0 的整数资产，HAC 有 8 位小数。
     直接用 Number(x).toFixed(8) 画 hacds，会显示成
     「5672987989.34339619」—— 一个根本不可能存在的数量。
     兑换输出框就是这么错的。

     现在所有金额显示都必须走这两个函数之一，不要再手工 toFixed。
     ========================================================================== */

  /**
   * hacds 数量（decimal=0，整数）。
   * @param {string|number|bigint} v  atoms 原值（= 个数，不除以 1e8）
   * @param {object} [opt]  { floor:true } 浮点输入时向下取整（报价场景用）
   */
  function fmtDs(v, opt) {
    if (v == null || v === '') return '—';
    let s;
    try {
      // 优先 BigInt：5.9e15 已经超过 Number.MAX_SAFE_INTEGER，用 Number 会丢精度
      s = BigInt(typeof v === 'number' ? Math.floor(v) : String(v)).toString();
    } catch (e) {
      const n = Number(v);
      if (!isFinite(n)) return '—';
      s = String(opt && opt.floor ? Math.floor(n) : Math.round(n));
    }
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * HAC 数量。输入是 zhu（1 HAC = 1e8 zhu）。
   * @param {string|number|bigint} zhu
   * @param {number} [dec=8]  保留几位小数（末尾 0 会去掉）
   */
  function fmtHac(zhu, dec) {
    if (zhu == null || zhu === '') return '—';
    let v;
    try { v = Number(BigInt(String(zhu))) / 1e8; }
    catch (e) { v = Number(zhu) / 1e8; }
    if (!isFinite(v)) return '—';
    const d = dec == null ? 8 : dec;
    const s = v.toFixed(d);
    // 去掉末尾多余的 0（"100.00000000" → "100"）
    const trimmed = s.includes('.') ? s.replace(/\.?0+$/, '') : s;

    /* ⚠ 千分位只能加在**整数部分**（2026-12-12 修）。
       原来对整个字符串跑 /\B(?=(\d{3})+(?!\d))/g，小数位也被分组 ——
       451.118978 被切成 "451.118,978"，读起来像三百多万。 */
    const dot = trimmed.indexOf('.');
    const intPart = dot < 0 ? trimmed : trimmed.slice(0, dot);
    const fracPart = dot < 0 ? '' : trimmed.slice(dot);
    const withSep = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return withSep + fracPart;
  }

  /** 万分比 → 百分比字符串 */
  function fmtBps(bps, d) {
    if (bps == null) return '—';
    return fmt(Number(bps) / 100, d == null ? 2 : d) + '%';
  }

  /** 地址缩略 */
  function shortAddr(a) {
    if (!a) return '—';
    return a.length > 14 ? a.slice(0, 7) + '…' + a.slice(-6) : a;
  }

  /**
   * 积分覆盖率监控（索引器 /backing）。
   *
   * `loan_borrow` 是「积分先行、转出在后」：借款人若把借到的 HAC 留在合约里
   * 不转出，那部分会以 bal:hac 积分的形式暂留（= 对合约 HAC 的索取权），
   * 使 providers() 虚高、利用率偏低。
   *
   * 返回 { tot_hac_eff, real_hac, ratio_bps, ok, note }
   *   ratio_bps ≤ 10000 → 积分未超过真实储备，正常
   *   ratio_bps > 10000 → 异常，应立即告警
   */
  async function backing() {
    const r = await get('/api/backing');
    if (r && r.ret !== 0 && r.ret != null) throw new Error(r.err || 'backing_unavailable');
    return r || {};
  }

  window.HacdsAPI = {
    get, callView, callViewAt, blockHeight, balance, poolHacd, diamondDetails,
    protocolState, userState, detectVersion, backing,
    parseHac, fmt, fmtBig, fmtBps, shortAddr,
    fmtDs, fmtHac,          // 按资产精度格式化，金额显示一律走这两个
    circulationDs,          // hacds 流通三件套（总量 / 销毁 / 实际流通）
    CFG,
  };
})();
