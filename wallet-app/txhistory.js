/* =============================================================================
   txhistory.js —— 交易历史（本地缓存 + 增量扫描）

   需求
   ----
   「地址最近交易内容、手续费消耗、存入什么、取出什么，在钱包界面显示」
   以及「池子兑换历史」和「HACD 存入赎回记录」。

   设计
   ----
   1. **缓存到磁盘**：扫过的块不再重扫。首次扫一个窗口，之后只扫新增块。
      实测扫链约 7ms/块（本地节点），300 块 2.1 秒；远端节点会慢些。

   2. **只存和本地址/合约相关的交易**：完整区块数据不落地，
      否则几分钟就几十 MB。一条记录约 200 字节。

   3. **增量 = 记住上次扫到的高度**：下次启动从 lastHeight+1 开始。
      重组（reorg）极少见，且节点高度只增不减，这里不做回退处理，
      代价是极端情况下可能看到一条已被重组掉的记录。

   4. **分类在写入时算好**：把 action 翻译成「存入 HAC / 兑换 / 赎回…」
      存进记录里，界面直接用，不必每次重译。

   记录字段
   --------
     height   块高
     ts       区块时间戳（秒）
     hash     交易哈希
     dir      'in'（转入我）| 'out'（从我转出）
     kind     分类：'hac-in' | 'hac-out' | 'swap' | 'lp-add' | 'lp-remove'
              | 'hacd-in' | 'hacd-out' | 'stake' | 'unstake' | 'claim'
              | 'loan' | 'repay' | 'other'
     title    展示用短标题（由调用方按语言渲染，这里只存 kind）
     amount   涉及的金额（字符串，原值）
     unit     'HAC' | 'hacds' | 'HACD' | ''
     fee      手续费（原值字符串）
     counterparty  对手地址
   ============================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
// kind=44 的合约调用没有函数名，靠字节码解参数识别（见 contract-decode.js）
const { decodeCall } = require('./contract-decode.js');

/* ---------- HTTP ---------- */

function getJson(url, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const mod = /^https:/i.test(url) ? https : http;
      const req = mod.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return getJson(res.headers.location, timeoutMs).then(fin, () => fin(null));
        }
        let buf = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { buf += c; });
        res.on('end', () => { try { fin(JSON.parse(buf)); } catch (e) { fin(null); } });
      });
      req.on('timeout', () => { req.destroy(); fin(null); });
      req.on('error', () => fin(null));
    } catch (e) { fin(null); }
  });
}

/* ---------- Hacash 金额解析 ---------- */
//
// `hacash` 字段形如 "1:249"，含义是 值:精度，真实 HAC = 值 / 10^(248-精度)。
// 直接把冒号当成"整数:小数"来读会差 1e15 倍（安卓端踩过这个坑）。
// 这里返回**原子的十进制字符串**，前端只负责除以 1e8 显示。
function parseHacash(s) {
  if (s == null) return null;
  const str = String(s).trim();
  if (!str) return null;
  const idx = str.indexOf(':');
  if (idx < 0) return { raw: str, hac: null };
  const val = str.slice(0, idx).trim();
  const prec = Number(str.slice(idx + 1).trim());
  if (!Number.isFinite(prec)) return { raw: str, hac: null };
  // HAC 的十进制位 = 248 - 精度
  const dec = 248 - prec;
  let hac;
  if (dec <= 0) {
    hac = val + '0'.repeat(-dec);
  } else {
    const neg = val.startsWith('-');
    const v = neg ? val.slice(1) : val;
    const pad = v.padStart(dec + 1, '0');
    hac = (neg ? '-' : '') + pad.slice(0, pad.length - dec) + '.' + pad.slice(pad.length - dec);
  }
  return { raw: str, hac };
}

/* ---------- 分类 ---------- */
//
// 合约函数名到分类的映射。hacash 的 action 里 `kind` 是动作类型，
// 合约调用（kind=44）会带 function 名。
const FN_KIND = {
  swap_hac_to_ds:   'swap',
  swap_ds_to_hac:   'swap',
  add_liquidity:    'lp-add',
  remove_liquidity: 'lp-remove',
  lp_harvest:       'lp-claim',
  prepay:           'hacd-in',      // HACD 存入兑换 hacds
  redeem:           'hacd-out',
  stake:            'stake',
  unstake:          'unstake',
  claim:            'claim',
  borrow:           'loan',
  repay:            'repay',
  deposit_hac:      'hac-in',
  withdraw_hac:     'hac-out',
  deposit_ds:       'hacd-in',
  withdraw_ds:      'hacd-out',
};

/**
 * 把一条链上交易翻译成 0..N 条记录（一笔交易可能同时有多个动作）。
 * @param {object} tx      /query/transaction 的返回
 * @param {string} me      本人地址
 * @param {string} contract 合约地址
 */
function classify(tx, me, contract, scope) {
  const pool = (scope === 'pool');
  const out = [];
  const base = {
    height: tx.block && tx.block.height,
    ts: tx.block && tx.block.timestamp,
    hash: tx.hash,
    fee: tx.fee,
    feeParsed: parseHacash(tx.fee),
    // 谁发起的这笔交易（展示公共流水时要用）
    actor: tx.main_address || '',
  };
  const isMe = (a) => a && String(a) === me;
  const isC = (a) => a && String(a) === contract;
  // 交易发起人是不是我 —— 决定「合约调用」这类没有显式 from 的动作算不算我的
  const mainIsMe = isMe(tx.main_address);

  for (const a of (tx.actions || [])) {
    const kind = Number(a.kind);
    const to = a.to || a.address || '';
    const from = a.from || '';

    /* ---- kind 44：合约调用 ----
     * 两种模式：
     *   scope='mine' —— 只有**我发起的**合约调用算数。
     *     否则扫一个块会把全网调用都收进来（实测 3000 块抓了 3305 条别人的）。
     *   scope='pool' —— 「全体用户与合约的交互」，这正是指定要看的：
     *     交易页/ HACD 页展示公共流水，谁发起的都收。
     *
     * 链上返回的 kind=44 **没有 function 字段**（只有 codes 十六进制），
     * 也没有合约地址。所以这里用 contract-decode 从字节码解参数，
     * 能识别出 swap（含方向）和无参数调用；其余记 other。 */
    if (kind === 44 || a.function || a.fn) {
      if (!pool && !mainIsMe) continue;
      const fn = a.function || a.fn || '';

      // 有 function 字段（某些钱包/工具会带）→ 直接按表分类
      if (fn) {
        const cat = FN_KIND[fn] || 'other';
        out.push(Object.assign({}, base, {
          dir: cat.endsWith('-in') || cat === 'swap' ? 'out' : 'in',
          kind: cat, fn,
          amount: a.hacash ? (parseHacash(a.hacash) || {}).hac : (a.amount || ''),
          unit: a.hacash ? 'HAC' : (a.amount ? 'hacds' : ''),
          counterparty: contract,
          mine: mainIsMe,
        }));
        continue;
      }

      /* ---- 无 function 字段：从字节码解 selector ----
       * FitSH 用 sha3_256(函数名)[:4] 作 selector，写在 CALLEXT 指令里。
       *
       * ⚠⚠ 必须限定合约（2026-12-10 实测踩坑）：
       *   链上有大量 `pay_rent_shares`（selector 0e948b92）的调用，
       *   那是**金库合约 B** 的续租交易，和合约 A 毫无关系。
       *   只按 selector 查名字就当"我们的交易"，会把别人的操作全收进来
       *   —— 实测交易历史里 80% 以上都是这种噪音。
       *
       * 两张函数的 selector 表零冲突（已验证），所以 selector 能唯一
       * 确定是哪个合约，不需要额外判断地址。 */
      const dec = decodeCall(a, 'A');
      if (dec.foreign) continue;      // 是合约 B 的调用，跳过

      if (dec.type === 'swap' && dec.swap) {
        const sw = dec.swap;
        out.push(Object.assign({}, base, {
          dir: 'swap',
          kind: 'swap',
          fn: dec.fn,
          amount:    String(sw.amountIn),
          unit:      sw.unitIn,
          amountOut: String(sw.amountOut),
          unitOut:   sw.unitOut,
          // swap 的参数是 zhu 整数（1e8 = 1 HAC），前端要 ÷1e8 再显示
          isZhu: (sw.unitIn === 'HAC' || sw.unitOut === 'HAC'),
          counterparty: contract,
          mine: mainIsMe,
        }));
        continue;
      }

      /* ---- 加/撤流动性：显示投入的 HAC 与 hacds 数量 ----
       *
       * ⚠ 只处理**简单调用**（4 个 u128 参数）。
       *   实测还有一类「组合交易」：codes 长达 2500 字节，
       *   参数是 PBUF 打包的复杂结构（含 JSON 字符串），
       *   解不出 u128 序列 —— 那种落到下面的通用分支，
       *   只显示函数名，不显示金额（总比显示 undefined 强）。 */
      if (dec.type === 'liquidity' && dec.liquid && (dec.params || []).length >= 4) {
        const lq = dec.liquid;
        const isAdd = (dec.kind === 'lp-add');
        out.push(Object.assign({}, base, {
          dir: isAdd ? 'out' : 'in',
          kind: dec.kind,
          fn: dec.fn,
          // 加：投入 50 HAC + 20亿 hacds；撤：销毁 N 份额换回两种币
          amount:    String(isAdd ? lq.hac : lq.minShare),
          unit:      isAdd ? 'HAC' : 'LP',
          amountOut: isAdd ? String(lq.ds) : '',
          unitOut:   isAdd ? 'hacds' : '',
          isZhu: isAdd,
          params: dec.params || [],
          counterparty: contract,
          mine: mainIsMe,
        }));
        continue;
      }

      // 其它已知函数：用函数名对应的分类
      if (dec.fn) {
        out.push(Object.assign({}, base, {
          dir: 'out',
          kind: dec.kind || 'contract-call',
          fn: dec.fn,
          amount: '', unit: '',
          params: dec.params || [],
          counterparty: contract,
          mine: mainIsMe,
        }));
        continue;
      }

      /* selector 不在我们的表里，或解不出参数。
       *
       * ⚠ 这种记录**不收录**（2026-12-10）：
       *   实测交易页出现过「合约调用 / 空参数 / 手续费 0.00593 HAC」这类条目，
       *   既看不出调了什么，也看不出金额，纯属噪音。
       *   宁可少一条，也不要让用户对着一行没信息量的记录猜。
       *   （真需要排查时可以从区块浏览器按哈希查。） */
      continue;
    }

    /* ---- kind 1：普通转账 ----
     * hacash 的普通转账只有 `to`，没有 from —— 发起人就是 tx.main_address。
     * 所以判断分三种：
     *   ① 我 → 合约          = 存入（hac-in）
     *   ② 合约 → 我          = 取出（hac-out）   ← 这笔交易的 main 是合约或别人
     *   ③ 我 → 任意地址      = 转出（transfer-out）
     * 其它（别人的转账）一律跳过。 */
    if (kind === 1) {
      const amt = parseHacash(a.hacash);
      /* 涉及合约的转账（任一方向）—— 公共流水要收，个人流水只看是否与我相关 */
      const touchesContract = isC(to) || isC(tx.main_address);
      if (isC(to) && (pool || mainIsMe)) {
        out.push(Object.assign({}, base, {
          dir: 'out', kind: 'hac-in',
          amount: amt && amt.hac, unit: 'HAC', counterparty: contract,
          mine: mainIsMe,
        }));
      } else if (isMe(to)) {
        /* 有人转 HAC 给我。
         *
         * ⚠ 2026-12-10 修正分类：原来一律标成 'hac-out'（取出 HAC），
         *   但「别人转给我」和「我从合约取出」是两回事 ——
         *   前者应该叫「转入 HAC」。用户实测反馈过：
         *   首页显示 "取出 HAC 0.0001 HAC"，其实是别人打过来的。
         *
         *   区分方式：发起人（tx.main_address）是不是合约。
         *     · 合约发起 → 我从合约取出（hac-out）
         *     · 其它地址 → 转入（hac-recv）
         *
         * ⚠ 灰尘过滤：链上有人批量给大量地址打 0.00001 HAC 的微额转账
         *   （刷地址/试探）。实测一个窗口能收几百条，全是噪音。
         *   阈值 0.0001 HAC（1e4 zhu）。 */
        const v = amt && amt.hac ? Number(amt.hac) : 0;
        if (isFinite(v) && v < 0.0001) continue;
        const fromContract = isC(tx.main_address);
        out.push(Object.assign({}, base, {
          dir: 'in',
          kind: fromContract ? 'hac-out' : 'hac-recv',
          amount: amt && amt.hac, unit: 'HAC',
          counterparty: fromContract ? contract : (tx.main_address || ''),
          mine: true,
        }));
      } else if (touchesContract && pool) {
        // 公共流水：合约收/发的转账，即使与我无关也记
        out.push(Object.assign({}, base, {
          dir: 'out', kind: 'hac-in',
          amount: amt && amt.hac, unit: 'HAC', counterparty: contract,
          mine: false,
        }));
      } else if (mainIsMe && to) {
        out.push(Object.assign({}, base, {
          dir: 'out', kind: 'transfer-out',
          amount: amt && amt.hac, unit: 'HAC', counterparty: to,
        }));
      }
      continue;
    }

    /* ---- kind 6：TransferHacdFromTo（HACD 钻石转账）----
     *
     * ⚠ 2026-12-10 补：HACD 转账**不是** kind 19，是独立的 kind 6。
     *   实测最近 800 块里有 187 笔 kind=6、只有 2 笔 kind=19 ——
     *   不给它单独分支，"HACD 存取记录"永远扫不出东西。
     *
     * 字段形态：{kind:6, from:"...", to:"...", diamonds:"ABC123"}
     *   diamonds 是钻石名（可能是逗号分隔的多个）
     *   from/to 是显式的，不像 kind 1 那样只有 to
     *
     * 方向判定：
     *   to   == 合约 → 存入（hacd-in）
     *   from == 合约 → 取出/赎回（hacd-out）
     *   to   == 我   → 收到钻石
     *   from == 我   → 转出钻石
     */
    if (kind === 6) {
      const names = String(a.diamonds || a.names || a.name || '')
        .split(/[,\s]+/).filter(Boolean);
      const fromC = isC(a.from);
      const toC = isC(to);
      const inbound = isMe(to);           // 转进我这
      const outbound = isMe(a.from) || (mainIsMe && !toC);

      // 与合约相关的（存入/赎回）优先级最高；其次是与我的转账
      let cat = null, dir = '';
      if (toC)                          { cat = 'hacd-in';  dir = 'out'; }
      else if (fromC)                   { cat = 'hacd-out'; dir = 'in';  }
      else if (inbound)                 { cat = 'hacd-recv'; dir = 'in'; }
      else if (outbound)                { cat = 'hacd-send'; dir = 'out'; }

      if (!cat) continue;                 // 和我、和合约都无关 → 跳过

      out.push(Object.assign({}, base, {
        dir,
        kind: cat,
        amount: String(names.length || 1),
        unit: 'HACD',
        counterparty: inbound ? (a.from || '') : (to || ''),
        names: names.length ? names : null,
        mine: inbound || outbound,
      }));
      continue;
    }

    // ---- kind 19：TransferAssetFromTo（链上资产，非 HACD）----
    if (kind === 19) {
      const serial = a.serial || a.asset_serial;
      const inbound = isMe(to);          // 转进我这
      const fromMe = mainIsMe;           // 我发起的转出
      // 与我无关的资产转移跳过
      if (!inbound && !fromMe) continue;
      out.push(Object.assign({}, base, {
        dir: inbound ? 'in' : 'out',
        kind: inbound ? 'asset-in' : 'asset-out',
        amount: a.amount || '',
        unit: serial ? '#' + serial : '',
        counterparty: inbound ? (a.from || tx.main_address || '') : (to || ''),
        names: a.names || (a.name ? [a.name] : null),
      }));
      continue;
    }
  }
  return out;
}

/* ---------- 缓存管理 ---------- */

class TxHistory {
  /**
   * @param {object} opts
   * @param {string} opts.stateDir  缓存目录（userData）
   * @param {function} opts.log
   */
  constructor(opts) {
    this.stateDir = opts.stateDir;
    this.log = opts.log || (() => {});
    this.file = path.join(this.stateDir, 'tx-history.json');
    // ⚠ 两种 scope 分文件存（2026-12-10）：
    //   mine = 「我的交易」，pool = 「全体与合约的交互」。
    //   两者扫描起点/条数完全不同，混在一个文件里会互相冲掉 ——
    //   pool 模式扫几万条会把 mine 的记录挤没，lastHeight 也会打架。
    this.files = {
      mine: path.join(this.stateDir, 'tx-history-mine.json'),
      pool: path.join(this.stateDir, 'tx-history-pool.json'),
    };
    this.cache = { mine: null, pool: null };
    this._scanning = false;
  }

  _fileOf(scope) { return this.files[scope === 'pool' ? 'pool' : 'mine']; }

  _load(scope) {
    const key = scope === 'pool' ? 'pool' : 'mine';
    if (this.cache[key]) return this.cache[key];
    try {
      const d = JSON.parse(fs.readFileSync(this._fileOf(key), 'utf8'));
      if (d && Array.isArray(d.records)) { this.cache[key] = d; return d; }
    } catch (e) { /* 首次或损坏 */ }
    this.cache[key] = { address: '', contract: '', lastHeight: 0, records: [] };
    return this.cache[key];
  }

  _save(scope) {
    const key = scope === 'pool' ? 'pool' : 'mine';
    try {
      fs.mkdirSync(this.stateDir, { recursive: true });
      const f = this._fileOf(key);
      const tmp = f + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.cache[key]), 'utf8');
      fs.renameSync(tmp, f);
    } catch (e) {
      this.log('[tx] 缓存写入失败: ' + e.message);
    }
  }

  /** 读缓存（不触发扫描）。 */
  list({ address, contract, limit = 50, scope = 'mine' } = {}) {
    const d = this._load(scope);
    /* ⚠ pool 模式不绑定钱包地址（2026-12-10）。
       公共流水是「全体用户与合约的交互」，换钱包地址不该让它失效。
       原来一律校验 address，导致未解锁（address=''）与已解锁（真实地址）
       之间来回切换时，缓存永远对不上，每次都要重扫。
       实测表现：每次打开钱包都重新拉一遍，等 40 秒以上。 */
    if (scope !== 'pool') {
      if (d.address !== address) return { records: [], lastHeight: 0 };
    }
    if (d.contract !== contract) return { records: [], lastHeight: 0 };
    let recs = d.records;
    // scope='mine' 只留与我相关的；'pool' 全都要（公共流水）
    if (scope !== 'pool') recs = recs.filter(r => r.mine !== false);
    recs = recs.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    return { records: recs.slice(0, limit), lastHeight: d.lastHeight, total: recs.length };
  }

  /**
   * 增量扫描。
   * @param {object} p
   * @param {string} p.node     节点 URL
   * @param {string} p.address  钱包地址
   * @param {string} p.contract 合约地址
   * @param {number} p.window   首次扫描回看多少块（默认 5000 ≈ 17 天）
   * @returns {Promise<{ok, added, lastHeight, scanned}>}
   */
  async sync({ node, address, contract, window, scope = 'mine' } = {}) {
    if (this._scanning) return { ok: false, reason: 'busy' };
    /* ⚠ pool 模式**不需要钱包地址**（2026-12-10）。
       它扫的是「全体用户与合约的交互」，是公开链上数据，
       未解锁钱包时也应该能看到。address 只在 mine 模式下必需。 */
    if (!node) return { ok: false, reason: 'missing_params' };
    if (scope !== 'pool' && !address) return { ok: false, reason: 'missing_params' };

    this._scanning = true;
    try {
      const base = String(node).replace(/\/+$/, '');
      const head = await getJson(base + '/query/latest', 8000);
      if (!head || typeof head.height !== 'number') {
        return { ok: false, reason: 'node_unreachable' };
      }
      const headH = head.height;

      /* 窗口按 scope 定（2026-12-10）。
       *
       * ⚠ 原来默认 window=5000，两个 scope 都用它 —— 结果是
       *   from = head - 5000，扫 600 块只能到 head-4400，
       *   落在很久以前的空段上（实测链上交易密度极不均匀：
       *   最近 600 块每块 3.8 笔，往前 1000 块每块 123 笔）。
       *
       *   现在：窗口就是「从当前高度往回看多少块」，直接决定
       *   能不能覆盖到最近的交易。
       *   · mine：600 块 ≈ 2 天，足够看到自己的操作
       *   · pool：600 块，与后端 maxBlocks 对齐
       */
      /* 窗口（2026-12-10 扩大到 2000 块）。
       *
       * 用户反馈「交易记录显示有点少」—— 600 块只有 6 小时覆盖，
       * 24 小时汇总都凑不满。2000 块 ≈ 7 天，够覆盖 24h 并留出历史。
       *
       * 代价：碰上密集区（每块 100+ 笔）扫描会变慢，靠 MAX_TX_FETCH
       * 硬预算兜底（2 万笔封顶），超了就分批，下次接着扫。 */
      const win = (typeof window === 'number' && window > 0)
        ? window
        : 2000;

      // 换了地址/合约就从头来
      const key = scope === 'pool' ? 'pool' : 'mine';
      let d = this._load(key);
      /* pool 模式只校验合约，不校验钱包地址 ——
         但 address 仍用于标 mine，所以缓存里记一下最新一次的地址（不参与比对）。 */
      const addrMismatch = (key === 'pool') ? false : (d.address !== address);
      if (addrMismatch || d.contract !== contract) {
        d = this.cache[key] = {
          address: (key === 'pool') ? '' : address,
          contract, lastHeight: 0, records: [],
        };
      }

      // 起点：上次扫到哪就从哪继续；首次则回看 window 块
      const from = d.lastHeight > 0
        ? Math.max(d.lastHeight + 1, headH - win)
        : Math.max(1, headH - win);

      if (from > headH) return { ok: true, added: 0, lastHeight: d.lastHeight, scanned: 0 };

      let added = 0;
      const seen = new Set(d.records.map(r => r.hash + '|' + r.kind));
      /* 单次扫描上限（2026-12-10）。
       * pool 模式平均每块 100+ 笔交易，5000 块 = 50 万笔请求，
       * 按实测 1369 笔/秒要 6 分钟 —— 用户等不起。
       * 600 块约 6 万笔、45 秒，是「能出内容」与「可接受等待」的折中。
       * 只要用户开着页面，后续增量只有新增块，很快。
       * mine 模式只留自己的记录，块数可以大些。 */
      /* maxBlocks 必须 >= win，否则扫不到 head；但也不能太大，
       * 否则碰上空段时白扫几千个块。取 win 的 1.2 倍留点余量。 */
      const maxBlocks = Math.max(win + 200, 300);   // 与窗口对齐，保证能扫到 head
      const to = Math.min(headH, from + maxBlocks - 1);

      /* ⚠ 必须并发（2026-12-10）。
       * 原来每块一次 await、每笔交易一次 await，串行跑 3000 块要 270 秒，
       * 界面等不起。改成：块级并发 12 + 交易级并发 8。
       *
       * 并发上限不能太高：远端节点对同一 IP 有连接/并发限制，
       * 打太猛会被限流反而更慢（本地节点 8082 无此问题，但要兼容远端）。
       * 12/8 是本地节点实测吞吐与远端安全性的折中。
       *
       * ⚠ 块必须按高度顺序处理：d.lastHeight 要连续推进，
       *   否则中间漏一块下次不会补扫。这里用「分批并发 + 每批内按序收集」。 */
      /* 并发度（2026-12-10 实测校正）
       * ⚠ 反直觉结论：**并发越高越慢**。本地节点是单线程处理请求，
       *   多并发只是增加排队开销。实测 400 笔的吞吐：
       *     并发 8  → 1369 笔/秒   ← 最快
       *     并发 24 →  664 笔/秒
       *     并发 100→  313 笔/秒
       *   所以固定用 8/8，不再按节点类型上调。
       *
       * ⚠ 真正的瓶颈是「要查的交易太多」：Hacash 上有批量刷交易，
       *   实测平均每块 100+ 笔（局部采样只有 3 笔，严重低估）。
       *   3000 块 = 30 万笔，按 1369 笔/秒也要 220 秒。
       *   所以 pool 模式的窗口必须小得多 —— 见 maxBlocks。 */
      const BLOCK_CONC = 8;
      const TX_CONC    = 8;

      // 简单的并发池：跑 fn 于 items，同时最多 n 个
      const mapLimit = async (items, n, fn) => {
        const out = new Array(items.length);
        let i = 0;
        const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
          while (true) {
            const idx = i++;
            if (idx >= items.length) break;
            out[idx] = await fn(items[idx], idx);
          }
        });
        await Promise.all(workers);
        return out;
      };

      /* 硬预算：无论窗口设多大，本次扫描最多拉这么多笔交易就停。
       *
       * 为什么需要：链上交易密度极不均匀 —— 实测最近 600 块平均每块
       * 3.8 笔，但往前 1000 块平均 123 笔（有人批量刷交易）。窗口固定
       * 不代表工作量固定，一个"扫 600 块"的请求可能变成 7 万次 HTTP。
       *
       * 撞到预算就停下并把 lastHeight 推进到实际扫到的地方，
       * 下次调用接着扫 —— 用户看到的是"一点点变多"而不是"转 5 分钟"。 */
      /* 单次最多拉多少笔交易（2026-12-10 从 2 万提到 8 万）。
       *
       * 2000 块窗口里实测有 6~8 万笔交易（每块 100+ 笔的密集区），
       * 2 万根本不够 —— 撞顶后即使正确回退，也要分 3~4 次才能扫完，
       * 用户看到的是"记录一点点变多"。
       * 8 万笔按实测 1369 笔/秒约 58 秒，冷启动还能接受；
       * 增量扫描只处理新增块，通常几秒。 */
      /* 单次最多拉多少笔交易（2026-12-10，用户选方案 A：窗口 2000 块）。
       *
       * 实测 2000 块 = 25.4 万笔（每块 127 笔），按 1369 笔/秒约 3 分钟。
       * 预算设 30 万留余量，保证一次能扫完，不必分多次。
       *
       * ⚠ 界面不会干等：缓存有内容时先画，扫描在后台跑，
       *   列表底部显示「正在后台同步更早的记录…」。 */
      const MAX_TX_FETCH = 300000;
      let fetchedTx = 0;
      let scannedTo = from - 1;

      for (let batchStart = from; batchStart <= to; batchStart += BLOCK_CONC) {
        if (fetchedTx >= MAX_TX_FETCH) break;
        const batchEnd = Math.min(to, batchStart + BLOCK_CONC - 1);
        const heights = [];
        for (let h = batchStart; h <= batchEnd; h++) heights.push(h);

        // ① 并发拉这一批的块头
        const intros = await mapLimit(heights, BLOCK_CONC, (h) =>
          getJson(`${base}/query/block/intro?height=${h}&tx_hash_list=true`, 6000));

        // ② 收集这一批里所有交易哈希
        const hashList = [];
        for (const intro of intros) {
          if (!intro) continue;
          for (const th of (intro.tx_hash_list || [])) hashList.push(th);
        }
        if (!hashList.length) { scannedTo = batchEnd; continue; }

        /* ③ 并发拉交易详情。
         *
         * ⚠⚠ 预算撞顶时必须**回退**，不能继续推进 lastHeight（2026-12-10）。
         *
         *   原实现：remain 用完后 take=[]，交易一条都不处理，
         *   但 scannedTo 照样 = batchEnd —— lastHeight 推进了、
         *   那一批的交易却永远没被收录，**下次扫描也不会补**
         *   （因为起点变成了 lastHeight+1）。
         *
         *   实测后果：2000 块窗口只收录到 805428，而目标高度是 806950，
         *   中间 1500 块的交易全部丢失，用户看到"记录很少"。
         *
         *   正确做法：额度不够处理整批就停下，scannedTo 停在上一个
         *   处理完的批次的末尾，下次从那里继续。
         */
        const remain = MAX_TX_FETCH - fetchedTx;
        if (remain < hashList.length) {
          // 剩余额度不够这一批，收工；scannedTo 保持上一批的位置
          break;
        }
        fetchedTx += hashList.length;
        const txs = await mapLimit(hashList, TX_CONC, (th) =>
          getJson(`${base}/query/transaction?hash=${th}&action=true`, 6000));
        scannedTo = batchEnd;

        // ④ 按序分类入库（顺序不影响正确性，只是便于排查）
        for (const tx of txs) {
          if (!tx) continue;
          const recs = classify(tx, address, contract, key);
          for (const r of recs) {
            const k = r.hash + '|' + r.kind;
            if (seen.has(k)) continue;
            seen.add(k);
            d.records.push(r);
            added++;
          }
        }
      }

      // 用实际扫到的位置推进（可能因预算提前停）
      d.lastHeight = (scannedTo >= from) ? scannedTo : to;
      /* 裁剪策略（2026-12-10 修正）。
       *
       * ⚠ 原来一刀切「按时间保留最近 N 条」，实测出问题：
       *   rent（键续租）交易量极大（3000 块里 193 条），
       *   会把 swap / hacd / lp 这些真正有价值的记录全挤出缓存 ——
       *   用户看到的就是"流动性池交易：暂无记录"，而缓存里明明有。
       *
       * 改成**按类别分别限流**：
       *   rent 只留最近 100 条（纯运维日志，看趋势够了）
       *   其它类别各留 500 条（真正的业务记录）
       * 这样任何一类的量都不会挤占别的类。 */
      const CAPS = { rent: 100, 'rent-other': 100 };
      const DEFAULT_CAP = 500;

      const byKind = {};
      for (const r of d.records) {
        (byKind[r.kind] || (byKind[r.kind] = [])).push(r);
      }
      d.records = [];
      for (const [kind, list] of Object.entries(byKind)) {
        const cap = CAPS[kind] || DEFAULT_CAP;
        list.sort((a, b) => (b.ts || 0) - (a.ts || 0));
        d.records.push(...list.slice(0, cap));
      }
      d.records.sort((a, b) => (b.ts || 0) - (a.ts || 0));
      this._save(key);

      return { ok: true, added, lastHeight: to, scanned: to - from + 1, head: headH };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    } finally {
      this._scanning = false;
    }
  }
}

module.exports = { TxHistory, classify, parseHacash };
