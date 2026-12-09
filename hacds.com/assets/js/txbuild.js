/* ==========================================================================
   hacds.com — 交易体构建
   --------------------------------------------------------------------------
   设计决策：**不在浏览器里重新实现合约调用编码**。

   Type-3 交易体涉及：动作编码、selector 计算、参数 pack、fee 定价、gas 预算。
   在 JS 里重写一遍，等于给"链上行为"造了第二份实现，一旦与合约/节点不一致，
   用户签的就是一笔错误的交易，而且现场无法调试。

   因此：构建请求发给后端 txbuild 服务（复用 wallet-app 的
   hacds_txbuild 逻辑，已验证），浏览器只拿回 txbody 交给钱包签名。

   后端接口（需要在 API 代理里暴露）：
     POST /api/build
     { fn, params: [...], main, fee?, gasMax? }
     → { txbody, fee, description? }
   ========================================================================== */
(function () {
  'use strict';

  const CFG = window.HACDS_CONFIG;

  /** i18n 取值（错误文案不能硬编码中文，否则 EN/TR 界面会混出中文） */
  const t = (k, ...a) => {
    let s = (window.I18N && window.I18N.t(k)) || k;
    a.forEach((v, i) => { s = s.replace('{' + i + '}', v); });
    return s;
  };

  function base() {
    return CFG.useLocal ? CFG.localNode : CFG.apiBase;
  }

  /**
   * 请求后端构建交易体。
   *
   * @param {string} fn     合约函数名（如 'swap_hac_to_ds'）
   * @param {Array}  params 参数数组，元素为 {v, t} 或纯字符串（默认 u128）
   * @param {string} main   交易主地址（当前钱包地址）
   * @param {object} opts   { fee, gasMax }
   * @returns {Promise<{txbody: string, fee: string}>}
   */
  async function build(fn, params, main, opts) {
    opts = opts || {};

    const r = await fetch(base() + '/api/build', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fn,
        params: (params || []).map(p => {
          if (p && typeof p === 'object') return p.v + ':' + p.t;
          return String(p) + ':u128';
        }).join(','),
        main,
        fee: opts.fee || null,
        gasMax: opts.gasMax || 99,
        // 2026-11-18：金库合约 B 的调用（如 claim）需显式指定 target。
        // 服务端只允许 VAULT_ONLY_FNS 里的函数这么做，且 target 必须在白名单内。
        ...(opts.target ? { target: opts.target } : {}),
      }),
    }).then(x => x.json());

    // M-8：把服务端/Worker 的可读原因透出来，而不是只报一个错误码。
    //   build_service_unconfigured → 后端没部署
    //   fn_not_allowed             → 该函数不在白名单（前端传错了）
    //   rate_limited               → 请求太频繁
    if (r.error) {
      const map = {
        build_service_unconfigured: t('tx.buildUnconfigured'),
        fn_not_allowed: t('tx.fnNotAllowed'),
        rate_limited: t('tx.rateLimited'),
        build_failed: t('tx.buildFailed') + (r.detail || ''),
        engine_missing: t('tx.engineMissing'),
      };
      throw new Error(map[r.error] || (r.detail ? r.error + ': ' + r.detail : r.error));
    }
    if (!r.txbody) throw new Error(t('tx.emptyTxbody'));
    return r;
  }

  /**
   * 当前块高 + 窗口 → deadline 参数。
   * 合约比较的是 block_height（不是时间戳）。
   */
  const DEADLINE_WINDOW = 3600;   // 块 ≈ 5 小时

  async function deadline() {
    try {
      const h = await window.HacdsAPI.blockHeight();
      return h + DEADLINE_WINDOW;
    } catch (e) {
      return 0;   // 取不到就不检查（合约里 0 = 跳过）
    }
  }

  /* ---------- 具体操作 ---------- */

  // 兑换：HAC → hacds
  async function swapHacToDs(main, hacInZhu, minOut, deadlineBlock) {
    return build('swap_hac_to_ds', [
      { v: hacInZhu, t: 'u128' },
      { v: minOut || 0, t: 'u128' },
      { v: deadlineBlock || 0, t: 'u128' },
    ], main, { gasMax: 99 });
  }

  // 兑换：hacds → HAC
  async function swapDsToHac(main, dsInAtoms, minOutZhu, deadlineBlock) {
    return build('swap_ds_to_hac', [
      { v: dsInAtoms, t: 'u128' },
      { v: minOutZhu || 0, t: 'u128' },
      { v: deadlineBlock || 0, t: 'u128' },
    ], main, { gasMax: 99 });
  }

  // 加池
  async function addLiquidity(main, hacZhu, dsAtoms, minShare, deadlineBlock) {
    return build('add_liquidity', [
      { v: hacZhu, t: 'u128' },
      { v: dsAtoms, t: 'u128' },
      { v: minShare || 0, t: 'u128' },
      { v: deadlineBlock || 0, t: 'u128' },
    ], main, { gasMax: 99 });
  }

  // 撤池
  async function removeLiquidity(main, shareBurn, minHacOut, minDsOut, deadlineBlock) {
    return build('remove_liquidity', [
      { v: shareBurn, t: 'u128' },
      { v: minHacOut || 0, t: 'u128' },
      { v: minDsOut || 0, t: 'u128' },
      { v: deadlineBlock || 0, t: 'u128' },
    ], main, { gasMax: 99 });
  }

  // 借贷
  async function borrow(main, hacZhu) {
    return build('loan_borrow', [{ v: hacZhu, t: 'u128' }], main, { gasMax: 99 });
  }
  async function repay(main, hacZhu) {
    return build('loan_repay', [{ v: hacZhu, t: 'u128' }], main, { gasMax: 99 });
  }
  async function addCollateral(main, dsAtoms) {
    return build('loan_add_collateral', [{ v: dsAtoms, t: 'u128' }], main, { gasMax: 99 });
  }

  // 领 LP 奖励
  async function harvest(main) {
    return build('lp_harvest', [], main, { gasMax: 99 });
  }

  // ── HACD 存入 / 赎回：官网暂不支持 ────────────────────────────────
  //
  // ⚠ D-1（上线前审计）：旧实现调用 `deposit_hacd` / `redeem_hacd`，
  //   但**这两个合约函数根本不存在**。HACD 收支是抽象钩子
  //   （`PayableHACD` / `PermitHACD`），必须由 `TransferHacdTo` /
  //   `TransferHacdFromTo` 转账动作触发，属于 **Type-3 多动作交易**。
  //
  //   官网的 build() 只走后端 `/api/build`，而该端点尚不存在（M-8）；
  //   即使存在，它也只产出单动作 ContractMainCall，构不出 HACD 转账。
  //
  //   因此官网**明确不支持**这两项，直接返回可读错误，而不是让用户
  //   拿到一个必然失败的交易。PC 钱包与 Android 已适配无证书路径。
  async function mintHacd(main, name) {
    return {
      ok: false,
      error: t('tx.mintUnsupported'),
      unsupported: true,
    };
  }

  /**
   * 构建纯转账动作的交易体（不经过合约函数）。
   *
   * 为什么单独一个函数：TX.build() 用于合约调用，POST 的是 {fn, params, main}；
   * 转账走的是原生 action（hac-to / asset-from-to 等），后端用 mode:"transfer" 分流。
   *
   * ⚠ 安全约束（后端已强制）：`from` 必须是合约地址。
   *   前端这里也做一次检查，给出可读错误而不是等服务端拒绝。
   *
   * @param {string} sub   子形式：hac-to | hac-from-to | asset-to | asset-from-to | hacd-to | hacd-from-to
   * @param {object} req   { main, to, from?, hac?, serial?, atoms?, names?, fee? }
   * @returns {Promise<{txbody, fee, sub}>}
   */
  async function transfer(sub, req) {
    req = req || {};
    if (!req.main) throw new Error(t('tx.needMain'));
    if (!req.to) throw new Error(t('tx.needTo'));

    const body = { mode: 'transfer', sub, main: req.main, to: req.to };
    if (req.from) body.from = req.from;
    if (req.hac != null) body.hac = String(req.hac);
    if (req.serial != null) body.serial = String(req.serial);
    if (req.atoms != null) body.atoms = String(req.atoms);
    if (req.names != null) body.names = req.names;
    if (req.fee) body.fee = req.fee;

    const r = await fetch(base() + '/api/build', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(x => x.json());

    if (r.error) {
      const map = {
        build_service_unconfigured: t('tx.buildUnconfigured'),
        bad_sub: t('tx.badSub'),
        bad_to: t('tx.badTo'),
        bad_from: t('tx.badFrom'),
        from_must_be_contract: t('tx.fromMustBeContract'),
        bad_hac_amount: t('tx.badHacAmt'),
        bad_serial: t('tx.badSerial'),
        bad_atoms: t('tx.badAtoms'),
        bad_hacd_names: t('tx.badHacdNames'),
        rate_limited: t('tx.rateLimited'),
        build_failed: t('tx.buildFailed') + (r.detail || ''),
      };
      throw new Error(map[r.error] || (r.detail ? r.error + ': ' + r.detail : r.error));
    }
    if (!r.txbody) throw new Error(t('tx.emptyTxbody'));
    return r;
  }

  /**
   * 用 hacds 赎回 HACD。
   *
   * ⚠ 2026-12-09：此前这里直接返回「暂不支持，请用桌面钱包」，理由写的是
   *   「该操作需要多动作交易」—— 这个说法不准确。桌面版走的是 txbuild 的
   *   顶层 `redeem-hacd` 子命令，**单笔交易**即可。真正的限制是构建服务
   *   没实现这个 mode，官网拿不到交易体。现在服务端已补上，官网同步支持。
   *
   * @param {string} main  交易主地址（付费 + 签名）
   * @param {string|string[]} name 钻石名或名字数组
   * @param {string} [to]  指定赎回给谁，默认 main
   */
  async function redeemHacd(main, name, to) {
    const names = (Array.isArray(name) ? name : String(name).split(/[\s,]+/))
      .map(s => String(s).trim().toUpperCase())
      .filter(Boolean);
    if (!names.length) throw new Error(t('tx.badHacdNames'));

    const r = await fetch(base() + '/api/build', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: 'redeem-hacd',
        main,
        contract: CFG.contract,
        to: to || main,
        names,
      }),
    }).then(x => x.json());

    if (r.error) {
      const map = {
        build_service_unconfigured: t('tx.buildUnconfigured'),
        bad_main: t('tx.badMain'),
        bad_contract: t('tx.badContract'),
        contract_not_allowed: t('tx.contractNotAllowed'),
        bad_to: t('tx.badTo'),
        bad_names: t('tx.badHacdNames'),
        bad_name: t('tx.badHacdNames'),
        duplicate_names: t('tx.dupNames'),
        too_many_names: t('tx.tooManyNames'),
        bad_fee: t('tx.badFee'),
        rate_limited: t('tx.rateLimited'),
        build_failed: t('tx.buildFailed') + (r.detail || ''),
      };
      throw new Error(map[r.error] || (r.detail ? r.error + ': ' + r.detail : r.error));
    }
    if (!r.txbody) throw new Error(t('tx.emptyTxbody'));
    return r;
  }

  /* ---------- 单位换算 ---------- */

  /** HAC 文本 → zhu（整数，字符串安全） */
  function hacToZhu(s) {
    if (!s) return '0';
    const str = String(s).trim();
    if (!/^\d*\.?\d*$/.test(str) || str === '.' || str === '') return null;
    const [i, f = ''] = str.split('.');
    const frac = (f + '00000000').slice(0, 8);
    const v = BigInt(i || '0') * 100000000n + BigInt(frac);
    return v.toString();
  }

  /** zhu → HAC 文本 */
  function zhuToHac(z) {
    if (z == null) return '0';
    const v = BigInt(String(z));
    const i = v / 100000000n;
    const f = (v % 100000000n).toString().padStart(8, '0').replace(/0+$/, '');
    return f ? i.toString() + '.' + f : i.toString();
  }

  // ── hacds 数量换算 ──────────────────────────────────────────────
  // 【#4000 decimal=0】1 atom = 1 hacds，**atoms 原值就是个数**。
  // 旧实现按 #2000 的 decimal=8 做 ÷1e8 / ×1e8，在 #4000 下会让用户输入
  // 放大 1 亿倍（输入 100 → 上链 10,000,000,000），属于资金级错误。
  // 现在两个函数都是**恒等映射**，只做格式校验与规范化。

  /** atoms → 显示值（decimal=0：原值即个数） */
  function atomsToDisplay(a) {
    if (a == null) return '0';
    return BigInt(String(a)).toString();
  }

  /** 显示值 → atoms（decimal=0：原值即个数，不接受小数） */
  function displayToAtoms(s) {
    if (!s) return '0';
    let str = String(s).trim();
    // decimal=0 只接受非负整数。
    // 但尾随的 `.000…` 要放行 —— 自动配平/报价可能写出 "33183372.00000000"，
    // 这等价于整数，拒绝它只会让用户看到莫名其妙的构建失败。
    // 真正的 0.5 这类小数仍然判非法，不静默截断。
    if (/^\d+\.0+$/.test(str)) str = str.replace(/\.0+$/, '');
    if (!/^\d+$/.test(str)) return null;
    return BigInt(str).toString();
  }

  window.HacdsTx = {
    build, deadline, DEADLINE_WINDOW,
    swapHacToDs, swapDsToHac, addLiquidity, removeLiquidity,
    borrow, repay, addCollateral, harvest, mintHacd, redeemHacd,
    transfer,
    hacToZhu, zhuToHac, atomsToDisplay, displayToAtoms,
  };
})();
