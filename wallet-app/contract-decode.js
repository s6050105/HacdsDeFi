/* =============================================================================
   contract-decode.js —— 从 kind=44 的 codes 解出「调用了哪个合约的哪个函数」

   原理（2026-12-10 从 fullnode 源码核实）
   -------------------------------------
   FitSH 的 external 函数在字节码里用 **4 字节 selector** 标识：

       selector = sha3_256(函数名) 的前 4 字节

   调用指令 CALLEXT（opcode 0x14）的立即数 5 字节： [lib:u8][selector:4]

   ⚠ 必须按 opcode 边界扫描，不能用子串匹配 "1401" ——
     PBUF 里装着 16 字节的 u128 参数，金额字节里完全可能出现 14 01。

   ⚠⚠ 函数名相同 ≠ 同一个合约（2026-12-10 踩过）
   ------------------------------------------------
   实测发现链上大量 `pay_rent_shares`（selector 0e948b92）的调用，
   它们是**金库合约 B** 的续租交易，和合约 A 毫无关系。
   如果只按 selector 查名字就当成"我们的交易"，交易历史里会混进
   一堆别人的操作（实测占到 80% 以上）。

   所以：
     · selector 表带上合约归属前缀（A: / B:）
     · decodeCall 接受 expected 参数，只认指定合约
     · 地址不在字节码里，由调用方（扫描器）按 tx 的地址表判断

   已收录：合约 A 59 个 external + 合约 B 16 个 external。
   ============================================================================= */
'use strict';

const { fnSelectorHex } = require('./keccak.js');

/** sha3_256(name) 的前 4 字节，即 FitSH 的函数 selector。 */
function fnSelector(name) {
  return fnSelectorHex(name);
}

/* 由 sha3_256(函数名)[:4] 现算生成的 selector 表。
   合约 A（HacdsDeFi3000）：59 个 external
   合约 B（HacdsVault）  ：16 个 external
   值格式 "A:函数名" / "B:函数名"，前缀标明归属哪个合约。 */
const FN_BY_SIG = {
  '6b84491c': 'A:swap_hac_to_ds',
  '12859fa9': 'A:swap_ds_to_hac',
  '0f2ba3cd': 'A:add_liquidity',
  '11f13cc7': 'A:remove_liquidity',
  '7d38e432': 'A:lp_harvest',
  'b6e791c9': 'A:pool_price',
  '91d219d7': 'A:loan_add_collateral',
  'a4fea537': 'A:loan_borrow',
  '5e1a69d3': 'A:loan_repay',
  '3e403fb8': 'A:loan_liquidate',
  'dfd17a76': 'A:loan_status',
  '53bda30a': 'A:rent_keys',
  '9ecc529f': 'A:topup_keys',
  'c4279f8c': 'A:balance_ds',
  '03f8df82': 'A:treasury_pending',
  '5a84f88c': 'A:amm_reserves',
  'a10655fe': 'A:amm_reserve_ds',
  '469289ee': 'A:quote_score',
  '983eb826': 'A:loan_debt_of',
  '9162a035': 'A:loan_coll_of',
  'b5fb75b3': 'A:total_staked',
  '2d561abd': 'A:lp_share_of',
  '96620390': 'A:lp_pending_hac',
  '570a5717': 'A:lp_pending_ds',
  '0b7cf236': 'A:lp_total',
  'ed80978f': 'A:ref_price_of',
  'a99a3f63': 'A:ref_price_zhu_per_ds',
  '879fb36f': 'A:ref_height',
  '31e355f8': 'A:bad_of',
  '625a6f49': 'A:treasury_ds',
  '00f55a8d': 'A:hcut',
  '1292971a': 'A:lcut',
  'd4c650a9': 'A:balance_hac',
  'd13b9a3d': 'A:balance_hac_nominal',
  '3691247d': 'A:tot_hac',
  'dcd23a8e': 'A:tot_hac_nominal',
  '3a73d79a': 'A:providers_total',
  'b3630d4a': 'A:lendable_amm',
  '67fc5017': 'A:utilization',
  'ac872a47': 'A:total_debt',
  '25584e48': 'A:net_claims',
  'c573cccd': 'A:reserve_hac',
  '2bbc85ba': 'A:deficit_hac',
  '41fb7f18': 'A:lpr_hac_effective',
  '6287d38b': 'A:borrow_paused',
  '33b449cb': 'A:ref_paused',
  '76de0670': 'A:loan_debt_now',
  '91055eae': 'A:loan_health',
  '7ecf90a1': 'A:borrow_coll_ratio',
  '9899148d': 'A:rent_keys_group',
  'b771e616': 'A:rent_key_group_count',
  '7a8aa71d': 'A:rent_key_len_at',
  'dd1bb5cd': 'A:self_check',
  'bcb29bdb': 'A:hacd_score_total',
  '2c3df32d': 'A:hacd_count',
  '8c41a1c0': 'A:hacd_avg_score',
  '1729c74b': 'A:hacd_coverage',
  '43b48f5b': 'A:quote_redeem',
  '97daa2dc': 'A:liq_coll_ratio',
  'dffb09e7': 'B:claim',
  '723bd35a': 'B:pay_rent',
  '712ae7e9': 'B:pay_rent_ahac',
  '0e948b92': 'B:pay_rent_shares',
  'ae087cd3': 'B:get_claimable',
  'af85c055': 'B:get_reserve',
  '7ef20b08': 'B:get_current_rpu',
  '29098b7a': 'B:get_shares',
  '2b3f6363': 'B:get_due',
  '24eabab9': 'B:get_checkpoint',
  'e7807b67': 'B:get_total_dividend',
  'b1df451c': 'B:share_serial',
  'fca74468': 'B:share_total',
  'e70eecda': 'B:rent_ratio_bps',
  'd76d899c': 'B:rpu_scale',
  'a0448e73': 'B:ahac_group_count',
};

/**
 * 扫字节码里的所有调用点。
 * @param {Buffer} codes
 * @returns {Array<{offset,opcode,lib,selector}>}
 */
function scanCalls(codes) {
  // 带立即数的 opcode。来源 vm/src/rt/bytecode.rs
  const OPC_PARAM_LEN = {
    0x12: 5, 0x13: 6,
    0x14: 5, 0x15: 5, 0x16: 5, 0x17: 5,
    0x18: 4, 0x19: 4, 0x1a: 4, 0x1b: 4, 0x1c: 4,
    0x20: 1, 0x21: 2,
    0x37: 1, 0x3b: 1, 0x45: 1, 0x49: 1,
    0x7b: 1, 0x7c: 1, 0x7f: 1,
    0x89: 2, 0x8a: 1, 0x8b: 2, 0x8c: 1, 0x8f: 1,
    0xca: 1, 0xcb: 1, 0xcc: 1, 0xcd: 1, 0xce: 1, 0xcf: 1,
    0xe0: 2, 0xe1: 1, 0xe2: 2, 0xe3: 2, 0xe4: 1, 0xe5: 2, 0xe6: 2, 0xf0: 2, 0xfd: 2,
  };

  const out = [];
  let i = 0;
  const n = codes.length;

  while (i < n) {
    const off = i;
    const op = codes[i];
    i += 1;

    // PBUF / PBUFL 变长：跳过 payload
    if (op === 0x22 || op === 0x23) {
      const kLen = (op === 0x22) ? 1 : 2;
      if (i + kLen > n) break;
      const len = (kLen === 1) ? codes[i] : ((codes[i] << 8) | codes[i + 1]);
      i += kLen + len;
      continue;
    }

    const plen = OPC_PARAM_LEN[op] || 0;
    if (i + plen > n) break;
    const imm = codes.subarray(i, i + plen);
    i += plen;

    if (op >= 0x14 && op <= 0x17) {
      out.push({ offset: off, opcode: op, lib: imm[0],
                 selector: imm.subarray(1, 5).toString('hex') });
    } else if (op >= 0x18 && op <= 0x1c) {
      out.push({ offset: off, opcode: op, lib: null,
                 selector: imm.subarray(0, 4).toString('hex') });
    }
  }
  return out;
}

/** 从 codes 解出 u128 参数（供展示金额）。 */
function parseParams(hex) {
  if (!hex || typeof hex !== 'string') return [];
  const s = hex.startsWith('0x') ? hex.slice(2) : hex;
  let buf;
  try { buf = Buffer.from(s, 'hex'); } catch (e) { return []; }

  const out = [];
  let i = 0;
  while (i + 18 <= buf.length) {
    if (buf[i] === 0x22 && buf[i + 1] === 0x10) {
      const big = BigInt('0x' + buf.subarray(i + 2, i + 18).toString('hex'));
      out.push(big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big.toString());
      i += 18;
      if (i < buf.length && buf[i] === 0x34) i += 1;
    } else {
      i += 1;
    }
  }
  return out;
}

/* 函数名 → UI 分类 */
const FN_KIND = {
  swap_hac_to_ds:   'swap',
  swap_ds_to_hac:   'swap',
  add_liquidity:    'lp-add',
  remove_liquidity: 'lp-remove',
  lp_harvest:       'lp-claim',
  deposit_hac:      'hac-in',
  withdraw_hac:     'hac-out',
  loan_borrow:      'loan',
  loan_repay:       'repay',
  loan_add_collateral: 'coll-add',
  loan_liquidate:   'liquidate',
  rent_keys:        'rent',
  topup_keys:       'rent',
  // 合约 B
  claim:            'claim',
  pay_rent:         'rent-other',
  pay_rent_ahac:    'rent-other',
  pay_rent_shares:  'rent-other',
};

/**
 * 解一次合约调用。
 * @param {object} action { kind, codes }
 * @param {string} [only] 只认哪个合约的调用：'A' | 'B' | 不传=都认
 * @returns {{type,fn,kind,contract,params,calls,foreign}}
 *   foreign=true 表示 selector 属于另一个合约（不是我们要的）
 */
function decodeCall(action, only) {
  const empty = { type: 'unknown', fn: '', kind: 'other',
                  contract: '', params: [], calls: [], foreign: false };
  if (!action || Number(action.kind) !== 44) return empty;

  const s = String(action.codes || '').replace(/^0x/, '');
  let buf;
  try { buf = Buffer.from(s, 'hex'); } catch (e) { return empty; }

  const calls = scanCalls(buf);
  const params = parseParams(s);

  // 取第一个能识别的 selector
  for (const c of calls) {
    const tagged = FN_BY_SIG[c.selector];
    if (!tagged) continue;
    const [contract, fn] = tagged.split(':');

    // 指定了目标合约，但这个 selector 属于别的合约 → 标 foreign
    if (only && contract !== only) {
      return { type: 'contract', fn, kind: 'other', contract,
               params, calls, foreign: true };
    }

    const kind = FN_KIND[fn] || 'contract-call';

    /* ---- 加/撤流动性：add_liquidity(hac, ds, min_share, deadline) ----
     * 用户要求「添加流动性可以显示具体数量」。
     * 参数顺序固定：① HAC 数量（zhu）② hacds 数量（atoms）
     *              ③ 最少份额 ④ deadline（块高） */
    if (fn === 'add_liquidity' || fn === 'remove_liquidity') {
      const [hac, ds, minShare, deadline] = params;
      const isAdd = (fn === 'add_liquidity');
      return {
        type: 'liquidity', fn, kind: isAdd ? 'lp-add' : 'lp-remove',
        contract, params, calls, foreign: false,
        liquid: {
          hac: hac,            // zhu
          ds: ds,              // atoms
          minShare: minShare,
          deadline: deadline,
          amountIn: isAdd ? hac : minShare,
          amountOut: isAdd ? ds : 0,
          unitIn: isAdd ? 'HAC' : 'LP',
          unitOut: isAdd ? 'hacds' : '',
        },
      };
    }

    if (fn === 'swap_hac_to_ds' || fn === 'swap_ds_to_hac') {
      const [a, b, dl] = params;
      const hacToDs = (fn === 'swap_hac_to_ds');
      return {
        type: 'swap', fn, kind: 'swap', contract, params, calls, foreign: false,
        swap: {
          dir: hacToDs ? 'hac2ds' : 'ds2hac',
          amountIn: a, amountOut: b, deadline: dl,
          unitIn:  hacToDs ? 'HAC' : 'hacds',
          unitOut: hacToDs ? 'hacds' : 'HAC',
        },
      };
    }

    return { type: 'contract', fn, kind, contract, params, calls, foreign: false };
  }

  // selector 都不认识
  return { type: 'contract', fn: '', kind: 'contract-call',
           contract: '', params, calls, foreign: false };
}

module.exports = { decodeCall, scanCalls, parseParams, fnSelector, FN_BY_SIG };
