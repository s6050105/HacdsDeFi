/* =============================================================================
   rank-lib.js —— 排行榜的「链上重建」引擎（v0.5.0）

   两个需要遍历全节点建库的榜：

   1. 历史累计已领取 LP 奖励排行（lpEarned）
      ─────────────────────────────────────────────
      合约没有「累计领取」这个存储字段 —— lp_harvest 只是把待领奖励
      结算进 bal:hac / due，链上只有「当前待领」（lp_pending_*）。
      所以「累计已领取」必须靠**事件重放**精确重建：
        从部署高度开始，按区块顺序重放所有影响 LP 状态的事件
        （swap / add_liquidity / remove_liquidity / lp_harvest /
          hacd-in / hacd-out / ds-out），逐笔复刻合约的
        lpu（每份额累计奖励）、lpt（份额）、lch（检查点），
        每次 lpu 增长时按「谁持有份额」归属到对应地址。
      重放结果与链上状态核对（本地实测）：
        lpt:tot   722,007,083,595  == 链上 lp_total()
        poolHac/poolDs 误差 < 0.001%
        pending 误差 < 0.01%
      对账通过后，replay 得到的 realized 就是「累计已实现 LP 奖励」：
        · harvestHac / harvestDs —— 通过 lp_harvest 实际领走的
        · totalHac / totalDs     —— 含 add/remove 时自动结算的

   2. HACD 评分（稀有钻）排行（hacdScore）
      ─────────────────────────────────────────────
      遍历全节点全部 HACD（/query/diamond/views 分页，每页 200 颗），
      本地用 diamond-score.js（与合约 diamond_score 同算法）算 5 维分，
      建库到 userData/rank-hacd.db：
        · 首次全量遍历（约 14 万颗，实测 ~25 秒）
        · 之后增量：只查 latest_number 之后的新块
      榜按「单颗最高分」和「地址持有总分」两种口径展示。

   数据落盘：
     userData/rank-lp.json   —— LP 重放快照（含 lastHeight，增量续跑）
     userData/rank-hacd.db   —— HACD 评分库（SQLite，node:sqlite）
   ============================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

let _DS = null;
function diamondScore() {
  if (_DS) return _DS;
  // 复用渲染层的评分实现（与网页端 / 合约同算法）
  require(path.join(__dirname, 'renderer', 'diamond-score.js'));
  _DS = globalThis.DiamondScore || (typeof window !== 'undefined' && window.DiamondScore);
  if (!_DS) throw new Error('diamond-score.js not loaded');
  return _DS;
}

/* ---------- HTTP（带连接复用；rank 扫描并发较高，单连接会成瓶颈） ---------- */

function httpGetJson(url, timeoutMs = 8000, agent) {
  return new Promise((resolve) => {
    let done = false;
    const fin = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const isHttps = /^https:/i.test(url);
      const mod = isHttps ? https : http;
      const opts = { timeout: timeoutMs };
      if (agent) opts.agent = agent;
      const req = mod.get(url, opts, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return httpGetJson(res.headers.location, timeoutMs, agent).then(fin);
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

/* ---------- FitSH 字节码解码（识别本合约调用 + 取参数） ---------- */

const OPC_PARAM_LEN = {
  0x12: 5, 0x13: 6, 0x14: 5, 0x15: 5, 0x16: 5, 0x17: 5,
  0x18: 4, 0x19: 4, 0x1a: 4, 0x1b: 4, 0x1c: 4,
  0x20: 1, 0x21: 2, 0x37: 1, 0x3b: 1, 0x45: 1, 0x49: 1,
  0x7b: 1, 0x7c: 1, 0x7f: 1,
  0x89: 2, 0x8a: 1, 0x8b: 2, 0x8c: 1, 0x8f: 1,
  0xca: 1, 0xcb: 1, 0xcc: 1, 0xcd: 1, 0xce: 1, 0xcf: 1,
  0xe0: 2, 0xe1: 1, 0xe2: 2, 0xe3: 2, 0xe4: 1, 0xe5: 2, 0xe6: 2,
  0xf0: 2, 0xfd: 2,
};

// 本合约（HacdsDeFi3000，serial 4000）相关的 external selector
// 只有 lib=1（CALLEXT 立即数第 1 字节）才是本合约 —— 链上有别的 DEX 池子
// 用了同名 selector（lib=2），不筛 lib 会把别人的 add_liquidity 当成我们的。
const SEL_FN = {
  '6b84491c': 'swap_hac_to_ds',
  '12859fa9': 'swap_ds_to_hac',
  '0f2ba3cd': 'add_liquidity',
  '11f13cc7': 'remove_liquidity',
  '7d38e432': 'lp_harvest',
};

/**
 * 解 kind=44 的 codes：返回 { sels:[{lib,sel}], vals:[hex字符串] }。
 * vals 里只保留 PBUF 的 payload（u128 是 16 字节 → 32 hex，u64 8 字节 → 16 hex）。
 */
function decodeCallCodes(codesHex) {
  const raw = String(codesHex || '').replace(/^0x/, '');
  let buf;
  try { buf = Buffer.from(raw, 'hex'); } catch (e) { return { sels: [], vals: [] }; }
  const sels = [];
  const vals = [];
  let i = 0;
  while (i < buf.length) {
    const op = buf[i]; i++;
    if (op === 0x22) {                       // PBUF: len(u8) + payload
      if (i >= buf.length) break;
      const len = buf[i]; i++;
      if (i + len > buf.length) break;
      const p = buf.subarray(i, i + len); i += len;
      vals.push({ t: len === 16 ? 'u128' : (len === 8 ? 'u64' : 'bytes'), hex: p.toString('hex') });
      continue;
    }
    if (op === 0x23) {                       // PBUFL: len(u16) + payload
      if (i + 2 > buf.length) break;
      const len = (buf[i] << 8) | buf[i + 1]; i += 2;
      if (i + len > buf.length) break;
      const p = buf.subarray(i, i + len); i += len;
      vals.push({ t: len === 16 ? 'u128' : (len === 8 ? 'u64' : 'bytes'), hex: p.toString('hex') });
      continue;
    }
    if (op === 0x20) {                       // PU8
      if (i >= buf.length) break;
      vals.push({ t: 'u8', hex: String(buf[i]) }); i += 1;
      continue;
    }
    if (op >= 0x24 && op <= 0x27) {          // P0..P3
      vals.push({ t: 'u8', hex: String(op - 0x24) }); continue;
    }
    if (op === 0x28) { vals.push({ t: 'nil', hex: '0' }); continue; }
    const pl = OPC_PARAM_LEN[op] || 0;
    if (i + pl > buf.length) break;
    const imm = buf.subarray(i, i + pl); i += pl;
    if (op >= 0x14 && op <= 0x17) {
      sels.push({ lib: imm[0], sel: imm.subarray(1, 5).toString('hex') });
    } else if (op >= 0x18 && op <= 0x1c) {
      sels.push({ lib: null, sel: imm.subarray(0, 4).toString('hex') });
    }
  }
  return { sels, vals };
}

/* ---------- 地址 → 21 字节（用于区分地址，省内存） ---------- */
function addrKey(a) { return String(a || ''); }

/* =============================================================================
   1. LP 奖励重放引擎
   ============================================================================= */

const RPU_SCALE = 1000000000000n;
const FEE_BPS = 50n;
const LP_BPS = 8000n;
const REDEEM_FEE_BPS = 50n;
const CHERRY_SLOPE_BPS = 10000n;
const CHERRY_PREMIUM_MAX_BPS = 3000n;
const SCORE_SCALE = 100000000n;
const MINT_HAIRCUT_BPS = 10000n;
const MIN_LIQUIDITY = 1000n;
const INT_PROVIDER_BPS = 8000n;

const b = (x) => BigInt(x || 0);
const div = (x, y) => x / y;
/** vals 里的 u128 是 32 位 hex 串（来自 decodeCallCodes）→ 转成十进制串再 BigInt。 */
const hexToDec = (h) => {
  const s = String(h == null ? '0' : h).replace(/^0x/, '');
  if (!s) return '0';
  return BigInt('0x' + s).toString();
};

function isqrt(a) {
  if (a === 0n) return 0n;
  if (a < 4n) return 1n;
  let bits = 0n, t = a;
  while (t > 0n) { t >>= 1n; bits += 1n; }
  let s = 1n; const half = (bits + 1n) / 2n;
  for (let i = 0n; i < half; i++) s <<= 1n;
  let prev = 0n;
  while (s !== prev) { prev = s; const q = a / s; s = (s + q) / 2n; if (s > prev) { s = prev; break; } }
  while (s > 0n) { if (s <= a / s) break; s -= 1n; }
  return s;
}

/**
 * 一次重放的状态机（纯内存；可序列化续跑）。
 * 事件格式（统一）：
 *   { h, fn, who, vals?[], names?[], amt? }
 * 支持增量：把 snapshot 存盘，下次从 lastHeight+1 继续。
 */
class LpReplay {
  constructor(snap) {
    const s = snap || {};
    this.poolHac = b(s.poolHac);
    this.poolDs = b(s.poolDs);
    this.lptTot = b(s.lptTot);
    this.lpuH = b(s.lpuH);
    this.lpuD = b(s.lpuD);
    this.resScore = b(s.resScore);
    this.resCount = b(s.resCount);
    this.lpt = new Map((s.lpt || []).map(([k, v]) => [k, b(v)]));
    this.lchH = new Map((s.lchH || []).map(([k, v]) => [k, b(v)]));
    this.lchD = new Map((s.lchD || []).map(([k, v]) => [k, b(v)]));
    this.due = new Map((s.due || []).map(([k, v]) => [k, b(v)]));
    this.realized = new Map((s.realized || []).map(([k, v]) => [k, {
      hac: b(v.hac), ds: b(v.ds), ev: v.ev || 0,
      harvHac: b(v.harvHac), harvDs: b(v.harvDs), harvEv: v.harvEv || 0,
    }]));
    this.lastHeight = s.lastHeight || 0;
  }

  toJSON() {
    const arr = (m) => [...m.entries()].map(([k, v]) => [k, v.toString()]);
    const real = [...this.realized.entries()].map(([k, v]) => [k, {
      hac: v.hac.toString(), ds: v.ds.toString(), ev: v.ev,
      harvHac: v.harvHac.toString(), harvDs: v.harvDs.toString(), harvEv: v.harvEv,
    }]);
    return {
      poolHac: this.poolHac.toString(), poolDs: this.poolDs.toString(),
      lptTot: this.lptTot.toString(), lpuH: this.lpuH.toString(), lpuD: this.lpuD.toString(),
      resScore: this.resScore.toString(), resCount: this.resCount.toString(),
      lpt: arr(this.lpt), lchH: arr(this.lchH), lchD: arr(this.lchD), due: arr(this.due),
      realized: real, lastHeight: this.lastHeight,
    };
  }

  _settle(who, tag) {
    const lp = this.lpt.get(who) || 0n;
    const ch = this.lchH.get(who) || 0n;
    const cd = this.lchD.get(who) || 0n;
    let gH = 0n, gD = 0n;
    if (lp > 0n) {
      if (this.lpuH > ch) gH = (lp * (this.lpuH - ch)) / RPU_SCALE;
      if (this.lpuD > cd) gD = (lp * (this.lpuD - cd)) / RPU_SCALE;
    }
    this.lchH.set(who, this.lpuH);
    this.lchD.set(who, this.lpuD);
    if (gH > 0n || gD > 0n) {
      let c = this.realized.get(who);
      if (!c) { c = { hac: 0n, ds: 0n, ev: 0, harvHac: 0n, harvDs: 0n, harvEv: 0 }; this.realized.set(who, c); }
      c.hac += gH; c.ds += gD; c.ev += 1;
      if (tag === 'harvest') { c.harvHac += gH; c.harvDs += gD; c.harvEv += 1; }
    }
    return { gH, gD };
  }

  _chargeFee(kind, fee) {
    if (fee === 0n) return;
    const lpPart = (fee * LP_BPS) / 10000n;
    if (this.lptTot > 0n) {
      const inc = (lpPart * RPU_SCALE) / this.lptTot;
      if (kind === 0) this.lpuH += inc; else this.lpuD += inc;
    }
  }

  _ammSwap(dir, inAmt) {
    let fee, net, out;
    if (dir === 0) {
      fee = (inAmt * FEE_BPS) / 10000n; net = inAmt - fee;
      out = (this.poolDs * net) / (this.poolHac + net);
      this._chargeFee(0, fee);
      this.poolHac += net; this.poolDs -= out;
    } else {
      fee = (inAmt * FEE_BPS) / 10000n; net = inAmt - fee;
      out = (this.poolHac * net) / (this.poolDs + net);
      this._chargeFee(1, fee);
      this.poolDs += net; this.poolHac -= out;
    }
    return out;
  }

  /** 处理一条事件。返回 null 或错误字符串（用于对账诊断）。 */
  apply(e) {
    const who = e.who;
    // vals 现在统一是十进制串（scanContractEvents 里已转好）；若是老格式 hex 也兜底转
    if (Array.isArray(e.vals) && e.vals.length) {
      e.vals = e.vals.map(v => {
        const sv = String(v == null ? '0' : v);
        if (/^[0-9]+$/.test(sv)) return sv;
        try { return BigInt('0x' + sv.replace(/^0x/, '')).toString(); } catch (x) { return '0'; }
      });
    }
    if (e.fn === 'swap_hac_to_ds') {
      const out = this._ammSwap(0, b(e.vals[0]));
      this.due.set(who, (this.due.get(who) || 0n) + out);
    } else if (e.fn === 'swap_ds_to_hac') {
      const dsIn = b(e.vals[0]);
      this.due.set(who, (this.due.get(who) || 0n) - dsIn);
      this._ammSwap(1, dsIn);
    } else if (e.fn === 'add_liquidity') {
      const hac = b(e.vals[0]), ds = b(e.vals[1]);
      if (hac === 0n || ds === 0n) return null;
      this._settle(who);
      let hacUse, dsUse, share;
      if (this.lptTot === 0n) {
        share = isqrt(hac * ds);
        if (share <= MIN_LIQUIDITY) return 'add:share<=MIN';
        const mint = share - MIN_LIQUIDITY;
        this.lpt.set('__burn__', (this.lpt.get('__burn__') || 0n) + MIN_LIQUIDITY);
        this.lpt.set(who, (this.lpt.get(who) || 0n) + mint);
        this.lptTot += share;
        this.poolHac += hac; this.poolDs += ds;
        hacUse = hac; dsUse = ds;
      } else {
        const s1 = (this.lptTot * hac) / this.poolHac;
        const s2 = (this.lptTot * ds) / this.poolDs;
        if (s1 <= s2) { hacUse = hac; dsUse = (hac * this.poolDs) / this.poolHac; share = s1; }
        else { dsUse = ds; hacUse = (ds * this.poolHac) / this.poolDs; share = s2; }
        if (share === 0n || dsUse === 0n || hacUse === 0n) return 'add:zero';
        this.poolHac += hacUse; this.poolDs += dsUse;
        this.lptTot += share;
        this.lpt.set(who, (this.lpt.get(who) || 0n) + share);
      }
      this.due.set(who, (this.due.get(who) || 0n) - dsUse);
    } else if (e.fn === 'remove_liquidity') {
      const burn = b(e.vals[0]);
      const my = this.lpt.get(who) || 0n;
      if (my < burn || this.lptTot < burn || this.lptTot === 0n) return 'remove:insufficient';
      this._settle(who);
      const hacOut = (this.poolHac * burn) / this.lptTot;
      const dsOut = (this.poolDs * burn) / this.lptTot;
      this.poolHac -= hacOut; this.poolDs -= dsOut;
      this.lptTot -= burn;
      this.lpt.set(who, my - burn);
      this.due.set(who, (this.due.get(who) || 0n) + dsOut);
    } else if (e.fn === 'lp_harvest') {
      const g = this._settle(who, 'harvest');
      this.due.set(who, (this.due.get(who) || 0n) + g.gD);
    } else if (e.fn === 'hacd-in') {
      // PayableHACD: 100% 发行 → due += Σscore × 1e8
      const gross = b(e.score) * SCORE_SCALE;
      const mint = (gross * MINT_HAIRCUT_BPS) / 10000n;
      this.resScore += gross;
      this.resCount += b(e.count);
      this.due.set(who, (this.due.get(who) || 0n) + mint);
    } else if (e.fn === 'hacd-out') {
      // PermitHACD: 单颗；挑钻溢价 + 基础费；不足自动经 AMM 补足
      const gross = b(e.score) * SCORE_SCALE;
      if (this.resCount === 0n || this.resScore < gross) return 'redeem:pool';
      let premiumBps = 0n;
      const avg = this.resScore / this.resCount;
      if (avg > 0n && gross > avg) {
        premiumBps = ((gross - avg) * CHERRY_SLOPE_BPS) / avg;
        if (premiumBps > CHERRY_PREMIUM_MAX_BPS) premiumBps = CHERRY_PREMIUM_MAX_BPS;
      }
      const baseFee = (gross * REDEEM_FEE_BPS) / 10000n;
      const premium = (gross * premiumBps) / 10000n;
      const fee = baseFee + premium;
      const charge = gross + fee;
      let d0 = this.due.get(who) || 0n;
      if (d0 < charge) {
        const shortfall = charge - d0;
        let hacNeed = (shortfall * this.poolHac) / this.poolDs;
        hacNeed = (hacNeed * 102n) / 100n + 1n;
        const out = this._ammSwap(0, hacNeed);
        if (out < shortfall) return 'redeem:topup';
        d0 += out;
      }
      this.due.set(who, d0 - charge);
      this._chargeFee(1, fee);
      this.resScore -= gross;
      this.resCount -= 1n;
    } else if (e.fn === 'ds-out') {
      this.due.set(who, (this.due.get(who) || 0n) - b(e.amt));
    }
    return null;
  }
}

/* =============================================================================
   2. 链上事件采集（扫块，带并发）
   ============================================================================= */

const CONTRACT_DEFAULT = 'bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h';
// 部署高度（HacdsDeFi3000 serial 4000 部署于 800000 附近）
const DEPLOY_HEIGHT = 800000;

/**
 * 扫块采集合约事件。返回 { events, maxHeight }。
 * onProgress({ done, total, height }) 可选。
 */
async function scanContractEvents(nodeBase, contract, fromHeight, toHeight, onProgress, opts) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
  const base = nodeBase.replace(/\/$/, '');
  const C = contract || CONTRACT_DEFAULT;
  const events = [];
  let done = 0;
  const total = Math.max(1, toHeight - fromHeight + 1);
  let next = fromHeight;

  async function worker() {
    while (true) {
      const h = next++;
      if (h > toHeight) break;
      const blk = await httpGetJson(`${base}/query/block/intro?height=${h}&tx_hash_list=true`, 8000, agent).catch(() => null);
      if (blk && blk.ret === 0) {
        const txs = blk.tx_hash_list || [];
        for (const txh of txs) {
          const tx = await httpGetJson(`${base}/query/transaction?hash=${txh}&action=true`, 8000, agent).catch(() => null);
          if (!tx || tx.ret !== 0) continue;
          const main = tx.main_address || '';
          for (const a of (tx.actions || [])) {
            const k = Number(a.kind);
            if (k === 44) {
              const d = decodeCallCodes(a.codes);
              for (const s of d.sels) {
                if (s.lib !== 1) continue;
                const fn = SEL_FN[s.sel];
                if (!fn) continue;
                // ⚠ 只收「简单参数」调用：add/remove 要 4 个 u128、swap 要 2~3 个 u128。
                //   链上还有别的 DEX 池子（HCASHDEX2/HPAIRTX1…）用同名 selector，
                //   它们的第一个参数是 bytes（PBUF 长 payload），必须剔除，
                //   否则 hex 串会被当金额 → 状态爆炸（实测过）。
                const v0 = d.vals[0];
                const isNum = (x) => x && (x.t === 'u128' || x.t === 'u64' || x.t === 'u8');
                // lp_harvest 无参数，直接收
                if (fn !== 'lp_harvest') {
                  if (!isNum(v0)) continue;
                  if ((fn === 'add_liquidity' || fn === 'remove_liquidity') && !(isNum(d.vals[1]) && isNum(d.vals[2]) && isNum(d.vals[3]))) continue;
                  if ((fn === 'swap_hac_to_ds' || fn === 'swap_ds_to_hac') && !isNum(d.vals[1])) continue;
                }
                // 直接转成十进制串（hex 串若恰好全是 0-9 会被误当十进制 → 数值差几个数量级）
                const vals = d.vals.map(x => {
                  if (x.t === 'u128' || x.t === 'u64' || x.t === 'u8') {
                    try { return BigInt('0x' + String(x.hex || '0')).toString(); } catch (e) { return '0'; }
                  }
                  return String(x.hex || '0');
                });
                events.push({ h, fn, who: main, vals, tx: txh });
                break; // 一笔交易里同函数只记一次
              }
            } else if (k === 6 || k === 7) {
              const frm = a.from || '', to = a.to || '';
              const names = String(a.diamonds || '').split(/[ ,]+/).filter(Boolean);
              if (!names.length) continue;
              if (to === C) {
                events.push({ h, fn: 'hacd-in', who: main, names, tx: txh });
              } else if (frm === C) {
                // 赎回单颗（合约限制 count==1）
                events.push({ h, fn: 'hacd-out', who: main, names, tx: txh });
              }
            } else if (k === 17 || k === 18 || k === 19) {
              const ast = a.asset || {};
              const serial = Number(ast.serial || 0);
              if (serial !== 4000) continue;
              const frm = a.from || main, to = a.to || '';
              if (frm === C && to !== C) {
                events.push({ h, fn: 'ds-out', who: main, amt: String(ast.amount || 0), tx: txh });
              }
            }
          }
        }
      }
      done++;
      if (onProgress && (done % 50 === 0 || done === total)) {
        try { onProgress({ done, total, height: h }); } catch (e) {}
      }
    }
  }
  await Promise.all(Array.from({ length: 16 }, worker));
  agent.destroy();
  // 按高度 + 事件类型排序（同块内：存入 → LP/兑换 → 领取 → 赎回 → 提现）
  const tie = { 'hacd-in': 0, add_liquidity: 1, swap_hac_to_ds: 2, swap_ds_to_hac: 3, lp_harvest: 4, remove_liquidity: 5, 'hacd-out': 6, 'ds-out': 7 };
  events.sort((x, y) => (x.h - y.h) || ((tie[x.fn] || 0) - (tie[y.fn] || 0)));
  return { events };
}

/* =============================================================================
   3. HACD 评分库（SQLite）
   ============================================================================= */

let _sqliteWarned = false;
function sqlite() {
  try {
    return require('node:sqlite');
  } catch (e) {
    if (!_sqliteWarned) { _sqliteWarned = true; console.warn('[rank] node:sqlite unavailable:', e.message); }
    return null;
  }
}

class HacdScoreDb {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
  }
  open() {
    if (this.db) return this.db;
    const sq = sqlite();
    if (!sq) throw new Error('node:sqlite not available');
    this.db = new sq.DatabaseSync(this.dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS hacd (
        number INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        score INTEGER NOT NULL,
        shapes TEXT,
        color TEXT,
        namelit TEXT,
        numlit TEXT,
        owner TEXT,
        visual_gene TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_score ON hacd(score DESC);
      CREATE INDEX IF NOT EXISTS idx_owner ON hacd(owner);
    `);
    /* 老库迁移（2026-12-22）：v0.5.0 建的表没有 visual_gene。
       榜单要显示 HIP-5 图样（CreateDiamondImageTagSVG 吃 visual_gene），
       所以补一列；已有行留空，由 fillGenes() 只补上榜的那几百颗，
       不必重扫 14 万颗。 */
    try {
      const cols = this.db.prepare('PRAGMA table_info(hacd)').all();
      if (!cols.some((c) => c.name === 'visual_gene')) {
        this.db.exec('ALTER TABLE hacd ADD COLUMN visual_gene TEXT');
      }
    } catch (e) { /* 加不上就退化为无图，不影响排序 */ }
    return this.db;
  }
  close() { if (this.db) { try { this.db.close(); } catch (e) {} this.db = null; } }
  metaGet(k) {
    const db = this.open();
    const r = db.prepare('SELECT v FROM meta WHERE k=?').get(k);
    return r ? r.v : null;
  }
  metaSet(k, v) {
    const db = this.open();
    db.prepare('INSERT OR REPLACE INTO meta(k,v) VALUES(?,?)').run(k, String(v));
  }
  lastNumber() {
    const v = this.metaGet('last_number');
    return v ? parseInt(v, 10) : 0;
  }
  /**
   * 拉取并评分 number 范围（从 start 到 latest），写库。
   * onProgress({ done, total, latest }) 可选。
   */
  async sync(nodeBase, onProgress) {
    const db = this.open();
    const base = nodeBase.replace(/\/$/, '');
    const agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
    const DS = diamondScore();

    // 1) 取最新编号
    const first = await httpGetJson(`${base}/query/diamond/views?limit=1&desc=true`, 8000, agent);
    const latest = first && first.latest_number ? Number(first.latest_number) : 0;
    if (!latest) { agent.destroy(); return { ok: false, error: 'cannot fetch latest_number' }; }

    // 2) 已有编号：从 lastNumber+1 开始（首次从 1）
    let from = this.lastNumber() + 1;
    if (from < 1) from = 1;
    if (from > latest) {
      // 没有新增；仍刷新 owner（地址可能变了）
      agent.destroy();
      return { ok: true, latest, added: 0, refreshed: false };
    }

    // 3) 分页拉 views（每页 200；按 number 升序）
    //    views 只给 name/number/bid_fee/life_gene；分数用 life_gene 本地派生 vg
    //    持有者（belong）需要 /query/diamond?number= 逐颗取 —— 只在需要时拉
    const total = latest - from + 1;
    let done = 0;
    const ins = db.prepare(`INSERT OR REPLACE INTO hacd(number,name,score,shapes,color,namelit,numlit,owner,visual_gene)
                            VALUES(?,?,?,?,?,?,?,?,?)`);
    // 并发拉详情（含 belong + visual_gene）—— 单颗 0.18ms，16 并发约 25s/14 万。
    // ⚠ 必须「每批一个事务」：node:sqlite 默认每条 INSERT 自动提交（含 fsync），
    //   14 万行逐条提交会跑几十分钟（实测 7 分钟还没到 1/10）。批量事务后 < 30 秒。
    let next = from;
    const pageSize = 500;
    while (next <= latest) {
      const batchEnd = Math.min(latest, next + pageSize - 1);
      const tasks = [];
      for (let n = next; n <= batchEnd; n++) tasks.push(n);
      next = batchEnd + 1;
      const rows = await Promise.all(tasks.map(async (n) => {
        const d = await httpGetJson(`${base}/query/diamond?number=${n}`, 8000, agent).catch(() => null);
        done++;
        if (onProgress && (done % 1000 === 0 || done === total)) {
          try { onProgress({ done, total, latest }); } catch (e) {}
        }
        if (d && d.ret === 0) {
          const vg = d.visual_gene || '';
          const r = DS.analyse(d.name, d.number, vg);
          return [Number(d.number), String(d.name), Number(r.score || 0),
            String(r.shapes || ''), String(r.styles_or_color || ''),
            String(r.nameliteral || ''), String(r.numberliteral || ''), String(d.belong || ''),
            String(vg)];
        }
        return null;
      }));
      db.exec('BEGIN');
      try {
        for (const row of rows) if (row) ins.run(row[0], row[1], row[2], row[3], row[4], row[5], row[6], row[7], row[8]);
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; }
    }
    this.metaSet('last_number', latest);
    agent.destroy();
    return { ok: true, latest, added: total };
  }
  /* ---- 榜单查询 ----
   *
   * 2026-12-22 起「单颗最高分」与「单颗排名」合并成一个口径：
   *   一颗钻石同时有「分数」和「归属地址」，把这两个视角塞进一张表即可 ——
   *   每行 = 一颗钻石（#序号 / 图样 / 名字 / 分数 / 持有者 / 全库名次），
   *   用户既能看谁的分最高，也能点名字跳到该钻石所在的名次。
   *   原来的两个 mode 其实查的是同一批行（hacd 表按 score 排），
   *   只是「按 owner 聚合」和「按单颗」两种展示 —— 合并后按钻看，
   *   地址信息作为一列，比拆两榜更直观。
   *
   * visual_gene 用于前端生成 HIP-5 图样（CreateDiamondImageTagSVG）。
   */
  topByScore(limit = 100, offset = 0, minScore = 0) {
    const db = this.open();
    return db.prepare(`SELECT number,name,score,shapes,color,namelit,numlit,owner,visual_gene
                       FROM hacd WHERE score >= ? ORDER BY score DESC, number ASC
                       LIMIT ? OFFSET ?`).all(minScore, limit, offset);
  }
  /** 满足分数门槛的钻石总数（分页要用）。 */
  countByScore(minScore = 0) {
    const db = this.open();
    const r = db.prepare('SELECT COUNT(*) AS n FROM hacd WHERE score >= ?').get(minScore);
    return (r && r.n) || 0;
  }
  topByOwner(limit = 100) {
    const db = this.open();
    return db.prepare(`SELECT owner, COUNT(*) AS cnt, SUM(score) AS total, MAX(score) AS best
                       FROM hacd WHERE owner IS NOT NULL AND owner != '' GROUP BY owner
                       ORDER BY total DESC, cnt DESC LIMIT ?`).all(limit);
  }
  /** 某地址持有钻石里分数最高的那颗（用于「地址持有总分」榜展开显示代表作）。 */
  bestDiamondOf(owner) {
    const db = this.open();
    return db.prepare(`SELECT number,name,score,visual_gene FROM hacd
                       WHERE owner = ? ORDER BY score DESC, number ASC LIMIT 1`).get(owner) || null;
  }
  /** 批量取若干地址的最高分钻石（一次查完，避免 N+1）。 */
  bestDiamondsOf(owners, limit = 60) {
    const db = this.open();
    const out = {};
    const st = db.prepare(`SELECT number,name,score,visual_gene FROM hacd
                           WHERE owner = ? ORDER BY score DESC, number ASC LIMIT 1`);
    for (const o of (owners || []).slice(0, limit)) {
      const r = st.get(o);
      if (r) out[o] = r;
    }
    return out;
  }
  /** 全库名次（1-based）：返回 number -> rank。用于在榜单行里标「全库第 N」。
   *  分页时整页只需一次批量查询即可（按 score/number 排序的序号就是名次）。 */
  ranksOf(numbers) {
    const db = this.open();
    const out = {};
    const st = db.prepare('SELECT COUNT(*) AS n FROM hacd WHERE score > ? OR (score = ? AND number < ?)');
    const sel = db.prepare('SELECT score,number FROM hacd WHERE number = ?');
    for (const num of numbers || []) {
      const row = sel.get(num);
      if (!row) continue;
      const c = st.get(row.score, row.score, row.number);
      out[num] = (c && c.n != null ? c.n : 0) + 1;
    }
    return out;
  }
  /** 补拉某些编号缺失的 visual_gene（只补上榜的几百颗，不做全量重扫）。 */
  async fillGenes(nodeBase, numbers, agent) {
    const db = this.open();
    const base = nodeBase.replace(/\/$/, '');
    const need = [];
    const chk = db.prepare("SELECT visual_gene FROM hacd WHERE number = ?");
    for (const n of numbers || []) {
      const r = chk.get(n);
      if (r && !r.visual_gene) need.push(n);
    }
    if (!need.length) return { filled: 0 };
    const ownAgent = agent || new http.Agent({ keepAlive: true, maxSockets: 8 });
    const upd = db.prepare('UPDATE hacd SET visual_gene = ? WHERE number = ?');
    let filled = 0;
    const par = 8;
    for (let i = 0; i < need.length; i += par) {
      const batch = need.slice(i, i + par);
      const rs = await Promise.all(batch.map(async (n) => {
        const d = await httpGetJson(`${base}/query/diamond?number=${n}`, 8000, ownAgent).catch(() => null);
        return (d && d.ret === 0 && d.visual_gene) ? [n, String(d.visual_gene)] : null;
      }));
      db.exec('BEGIN');
      try {
        for (const r of rs) if (r) { upd.run(r[1], r[0]); filled++; }
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} }
    }
    if (!agent) ownAgent.destroy();
    return { filled, needed: need.length };
  }
  /** 全部持有人地址（去重）。排行榜当「候选地址池」用 —— 比索引器的
   *  几十个地址全得多（实测全链 1778 个持有人 vs 索引器 16 个）。
   *  注意：owner 是建库时的快照，钻石可能已转手，所以命中后**必须**
   *  再用节点 /query/balance 的钻石数复核，不能直接采信。 */
  allOwners() {
    const db = this.open();
    return db.prepare(`SELECT owner, COUNT(*) AS cnt FROM hacd
                       WHERE owner IS NOT NULL AND owner != '' GROUP BY owner`).all();
  }
  stats() {
    const db = this.open();
    const t = db.prepare('SELECT COUNT(*) AS n, MAX(number) AS mx, AVG(score) AS avg FROM hacd').get();
    return { count: t.n || 0, maxNumber: t.mx || 0, avgScore: t.avg || 0, lastNumber: this.lastNumber() };
  }
}

/* =============================================================================
   4. 对外：LP 累计奖励榜数据（带缓存文件）
   ============================================================================= */

function lpSnapPath(userDataDir) {
  return path.join(userDataDir, 'rank-lp.json');
}

function loadLpSnap(userDataDir) {
  try {
    const p = lpSnapPath(userDataDir);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) { return null; }
}

function saveLpSnap(userDataDir, snap) {
  try {
    const p = lpSnapPath(userDataDir);
    fs.writeFileSync(p, JSON.stringify(snap));
    return true;
  } catch (e) { return false; }
}

/**
 * 跑一次 LP 重放：从 snap.lastHeight+1 到 head（或从部署高度全量）。
 * 返回 { ok, state, lastHeight, added, errors }
 */
async function syncLpReplay(nodeBase, contract, userDataDir, onProgress) {
  const base = nodeBase.replace(/\/$/, '');
  const C = contract || CONTRACT_DEFAULT;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 8 });
  const headRes = await httpGetJson(`${base}/query/latest`, 8000, agent).catch(() => null);
  const head = headRes && headRes.height ? Number(headRes.height) : 0;
  if (!head) { agent.destroy(); return { ok: false, error: 'node unreachable' }; }
  agent.destroy();

  let snap = loadLpSnap(userDataDir);
  let state = new LpReplay(snap);
  let from = (state.lastHeight || 0) + 1;
  if (!snap || from < DEPLOY_HEIGHT) from = DEPLOY_HEIGHT;
  // 只重放到稳定高度（留 3 块余量防重组）
  const to = Math.max(from - 1, head - 3);
  let added = 0;
  const errors = [];
  if (from <= to) {
    const { events } = await scanContractEvents(base, C, from, to, onProgress);
    // 预取 hacd 事件需要的分数（按名字查详情，缓存）
    const DS = diamondScore();
    const scoreCache = new Map();
    const agent2 = new http.Agent({ keepAlive: true, maxSockets: 16 });
    async function scoreOf(name) {
      if (scoreCache.has(name)) return scoreCache.get(name);
      const d = await httpGetJson(`${base}/query/diamond?name=${name}`, 8000, agent2).catch(() => null);
      let sc = 0;
      if (d && d.ret === 0) { const r = DS.analyse(d.name, d.number, d.visual_gene || ''); sc = r.score || 0; }
      scoreCache.set(name, sc);
      return sc;
    }
    for (const e of events) {
      if (e.fn === 'hacd-in') {
        let s = 0; for (const nm of e.names) s += await scoreOf(nm);
        e.score = s; e.count = e.names.length;
      } else if (e.fn === 'hacd-out') {
        e.score = await scoreOf(e.names[0]); e.count = 1;
      }
      const err = state.apply(e);
      if (err) errors.push({ h: e.h, fn: e.fn, err });
      added++;
    }
    agent2.destroy();
    state.lastHeight = to;
    saveLpSnap(userDataDir, state.toJSON());
  }
  return { ok: true, state, lastHeight: state.lastHeight, added, errors, head };
}

/** 把重放状态转成榜单行（地址 → 累计已领取 HAC / hacds）。 */
function lpEarnedRows(state) {
  const rows = [];
  for (const [addr, c] of state.realized) {
    if (addr === '__burn__') continue;
    if (c.harvEv === 0 && c.ev === 0) continue;
    rows.push({
      addr,
      harvestHac: c.harvHac.toString(),
      harvestDs: c.harvDs.toString(),
      harvestEv: c.harvEv,
      totalHac: c.hac.toString(),
      totalDs: c.ds.toString(),
      totalEv: c.ev,
    });
  }
  rows.sort((x, y) => {
    const xh = BigInt(x.totalHac), yh = BigInt(y.totalHac);
    if (yh !== xh) return yh > xh ? 1 : -1;
    const xd = BigInt(x.totalDs), yd = BigInt(y.totalDs);
    return yd > xd ? 1 : (yd < xd ? -1 : 0);
  });
  return rows;
}

module.exports = {
  LpReplay, HacdScoreDb, scanContractEvents,
  syncLpReplay, loadLpSnap, saveLpSnap, lpEarnedRows, lpSnapPath,
  decodeCallCodes, diamondScore,
  CONTRACT_DEFAULT, DEPLOY_HEIGHT,
};
