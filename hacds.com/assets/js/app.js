/* ==========================================================================
   hacds.com/app — 控制台主逻辑
   ========================================================================== */
(function () {
  'use strict';

  const API = window.HacdsAPI;
  const W = window.HacdsWallet;
  const TX = window.HacdsTx;
  const CFG = window.HACDS_CONFIG;

  // 金库分红合约 B（2026-11-18）
  // 地址由「部署者 15fv6cNE… + nonce 3」推导。主网实际部署后若与此不符，只改这里。
  const VAULT_ADDR   = 'duEkx1E3owCP2VhTq6LzvLUGeMJpjZXm4';
  const SHARE_SERIAL = 4001;

  /* 剪贴板 + 复制提示（2026-12-19，与 PC 钱包对齐）
     网页端 navigator.clipboard 可能需要安全上下文/权限，带兜底。 */
  async function copyText(text) {
    const v = String(text == null ? '' : text);
    if (!v) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(v);
        return true;
      }
    } catch (_) { /* 走兜底 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = v; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) {}
      document.body.removeChild(ta);
      return ok;
    } catch (_) { return false; }
  }
  function toastCopy(msg) {
    let el = document.getElementById('_copyToast');
    if (!el) {
      el = document.createElement('div');
      el.id = '_copyToast'; el.className = 'copy-toast';
      document.body.appendChild(el);
    }
    el.textContent = msg || t('common.copied') || '已复制';
    el.classList.remove('show'); void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(el._h);
    el._h = setTimeout(() => el.classList.remove('show'), 1400);
  }
  async function copyAndToast(text) {
    if (!text) return;
    const ok = await copyText(text);
    if (ok) { log(t('common.copied') || '已复制', 'ok'); toastCopy(t('common.copied')); }
  }
  /* 暴露给 txhistory.js（它有自己的 IIFE） */
  window.HacdsCopy = { copyText, copyAndToast, toastCopy };

  const S = {
    addr: null,
    tab: 'home',       // 当前页签（2026-12-12 新增首页）
    overview: null,
    user: null,
    proto: null,
    swapDir: 0,        // 0 = HAC→hacds, 1 = hacds→HAC
    pool: [],
    busy: false,
    // ---- 金库分红 ----
    vault: null,       // 最近一次查询的数据
    vaultAt: 0,        // 缓存时间戳（30 秒）
  };

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));

  //: 单笔存入的硬上限：合约 PayableHACD 走 rv64im 内核 score_sum，一次最多 200 颗。
  //: 必须与 HacdsDeFi3000.fitsh 的 MAX_DEPOSIT_COUNT 一致。
  //: ⚠ 放在文件顶部：updateMintSelection 等函数在渲染时就会用到它。
  const MINT_MAX = 200;

  /**
   * i18n 取值。
   * app.js 里大量日志/提示是运行时拼出来的，不走 data-i18n，
   * 必须显式调 t()，否则英文/土耳其语界面会混出中文。
   */
  const t = (k, ...a) => {
    let s = (window.I18N && window.I18N.t(k)) || k;
    a.forEach((v, i) => { s = s.replace('{' + i + '}', v); });
    return s;
  };

  /* ---------- 日志 ---------- */

  /**
   * HTML 转义（2026-12-16 补）。
   *
   * ⚠ 这个函数在 app.js 里被用了 18 次，却从来没定义过 ——
   *   所有调用点（全是 renderVaultPanel 里的模板字符串）都会抛
   *   ReferenceError: esc is not defined。
   *
   *   之所以一直没暴露：renderVaultPanel 此前几乎没被真正调用过
   *   （refreshVault 的成功路径只在「当前就在金库页签」时才渲染），
   *   错误被 catch 吞掉，界面停在 HTML 占位符上，看着像「一直在加载」。
   *
   *   实现与 txhistory.js / hacd-ui.js 保持一致：四个字符全转，
   *   因为返回值既进文本节点也进属性值。
   */
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  function log(msg, kind) {
    const box = $('#appLog');
    const line = document.createElement('div');
    line.className = 'log-line' + (kind ? ' ' + kind : '');
    const t = new Date().toLocaleTimeString();
    line.innerHTML = '<span class="log-time">' + t + '</span>' +
      String(msg).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
    box.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }

  function errMsg(e) {
    const m = String(e && e.message || e);
    const map = {
      wallet_not_found: t('err.walletNotFound'),
      connect_rejected: t('err.connectRejected'),
      need_connect: t('err.needConnect'),
      sign_refused:  t('err.signRefused'),
      empty_txbody:  t('err.emptyTxbody'),
    };
    return map[m] || m;
  }

  /* ---------- 初始化 ---------- */

  document.addEventListener('DOMContentLoaded', async () => {
    window.I18N.init();
    bindUI();
    // 首屏是首页：总览卡片显示、快捷入口可见（2026-12-12）
    document.body.dataset.tab = S.tab;

    // 语言切换后重建动态内容。
    // i18n.apply 只处理页面里已有的 data-i18n 元素；
    // innerHTML 动态插入的部分必须由各页面自己重绘。
    window.addEventListener('langchange', () => {
      renderSwapBalance();
      updateSwapQuote();
      if (!S.addr) return;
      renderUserPosition();
      renderMyHacd();
      if (S.pool && S.pool.length) renderPool();
    });

    // 2026-12-17：直接进入控制台（公开模式），不再先弹连接钱包。
    //   公开数据（协议 / 池子 / 流通量）不依赖钱包；个人资产与签名才需要连接。
    showConsole();
    refreshPublic();
    loadHistory();

    // 尝试自动恢复已授权连接（静默；未授权时留在公开模式）
    await W.waitReady(1500);
    if (!W.isAvailable()) return;
    try {
      const a = await W.getWallet();
      if (a) await enterApp(a);
    } catch (e) {
      // 未授权：公开模式，不打扰
    }
  });



  function bindUI() {
    // ⚠ 必须声明在最前面。
    //   2026-12-08 用户反馈「合约池点加载没反应」，控制台报：
    //     ReferenceError: Cannot access 'on' before initialization
    //   原因：`const on` 原本声明在本函数中部（金库区块之后），
    //   但金库区块在它**之前**就调用了 on(...) —— const 有暂时性死区，
    //   先用后声明直接抛 ReferenceError，bindUI 整个中断，
    //   后面所有绑定（含 btnLoadPool / btnMint / btnRedeem）全部失效。
    //   表现就是：界面能显示，但按钮点了没反应。
    const on = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };

    $('#btnConnect').addEventListener('click', doConnect);
    $('#btnRefresh').addEventListener('click', async () => {
      if (S.addr) await refreshAll(); else await refreshPublic();
      // 手动刷新时历史也重拉一次（自动轮询不碰它，历史变化慢、索引器是共享服务）
      loadHistory(true).catch(() => {});
    });

    // 侧栏导航（2026-12-17 UI 优化：原横排 .tab 改为左侧栏 .side-item）
    bindNav();
    // Swap
    $('#swapIn').addEventListener('input', updateSwapQuote);
    renderSwapBalance();
    $('#swapFlip').addEventListener('click', () => {
      S.swapDir = S.swapDir ? 0 : 1;
      $('#swapFromSym').textContent = S.swapDir ? 'hacds' : 'HAC';
      $('#swapToSym').textContent = S.swapDir ? 'HAC' : 'hacds';
      $('#swapIn').value = '';
      renderSwapBalance();
      updateSwapQuote();
    });
    $('#swapMax').addEventListener('click', fillSwapMax);
    $('#btnSwap').addEventListener('click', doSwap);

    // Liquidity
    $('#btnAddLiq').addEventListener('click', doAddLiq);
    $('#btnRmLiq').addEventListener('click', doRmLiq);
    $('#btnHarvest').addEventListener('click', doHarvest);
    $('#liqHac').addEventListener('input', syncLiqRatio);

    // Loan
    $('#btnBorrow').addEventListener('click', doBorrow);
    $('#btnRepay').addEventListener('click', doRepay);
    $('#btnCollateral').addEventListener('click', doCollateral);

    // HACD
    $('#btnLoadMine').addEventListener('click', loadMyHacd);

    /* ---------- 金库分红（2026-11-18）---------- */
    on('#btnVaultStake', doVaultStake);
    on('#btnVaultUnstake', doVaultUnstake);
    on('#btnVaultStakeNow', doVaultStake);
    on('#btnVaultRefresh', async () => { await refreshVault(true); renderVaultPanel(); });

    /* ---------- 资金：HAC / hacds 与合约的充提 ---------- */
    // （on 辅助函数已在函数开头声明，见上方注释）
    on('#btnFundHacIn', () => runFund('hac-in'));
    on('#btnFundHacOut', () => runFund('hac-out'));
    on('#btnFundDsIn', () => runFund('ds-in'));
    on('#btnFundDsOut', () => runFund('ds-out'));

    const goHacd = $('#fundGoHacd');
    if (goHacd) goHacd.addEventListener('click', e => {
      e.preventDefault();
      const b = document.querySelector('[data-tab="hacd"]');
      if (b) b.click();
    });

    /* ---------- 转账 ---------- */
    on('#btnXferHac', () => runXfer('hac'));
    on('#btnXferDs', () => runXfer('ds'));
    on('#btnXferHacd', () => runXfer('hacd'));
    on('#btnXferOther', () => runXfer('other'));

    /* ---------- 工具：续租 ---------- */
    on('#btnRentLoad', loadRentBatches);
    on('#btnRentDo', doRent);

    renderQueryGrid();

    $('#btnLoadPool').addEventListener('click', loadPool);
    $('#btnSelAll').addEventListener('click', () => {
      S.mintPicked = (S.myHacd || []).slice();
      renderMyHacd();
    });
    $('#btnSelNone').addEventListener('click', () => {
      S.mintPicked = [];
      renderMyHacd();
    });
    $('#btnRedeem').addEventListener('click', doRedeem);
    $('#btnMint').addEventListener('click', doMint);
    $('#redeemName').addEventListener('input', updateRedeemCost);
  }

  /* ---------- 侧栏导航 / 页面标题 / 历史页（2026-12-17 UI 优化） ---------- */

  /** 侧栏切页：唯一入口（侧栏项、页面内跳转都走这里）。 */
  function goTab(id) {
    if (!id) return;
    const items = $$(".side-item");
    const btn = items.find(x => x.dataset.tab === id);
    if (!btn) return;
    // 隐藏项（如金库）不允许切过去
    if (btn.classList.contains("hidden")) return;
    S.tab = id;
    items.forEach(x => x.classList.toggle("on", x === btn));
    $$(".panel").forEach(p => p.classList.toggle("hidden", p.dataset.panel !== id));
    document.body.dataset.tab = id;
    const title = $("#pageTitle");
    if (title) title.textContent = btn.dataset.i18n ? t(btn.dataset.i18n) : btn.textContent;
    if (id === "home") loadHistory();
    if (id === "history") loadHistoryPage();
    // 金库：先渲染缓存，再刷新（原逻辑保留，2026-12-16 修「一直加载中」）。
    if (id === "vault") {
      try { renderVaultPanel(); } catch (e) { /* 首渲失败不影响后续 */ }
      refreshVault().then(renderVaultPanel).catch(() => {
        window.__vaultFailed = window.__vaultFailed || "refreshVault rejected";
        try { renderVaultPanel(); } catch (e) {}
      });
    }
  }

  /** 绑定侧栏项 + 首页快捷入口。 */
  function bindNav() {
    $$(".side-item").forEach(b => {
      if (b.dataset.navBound) return;
      b.dataset.navBound = "1";
      b.addEventListener("click", () => goTab(b.dataset.tab));
    });
    $$("[data-go]").forEach(b => {
      if (b.dataset.goBound) return;
      b.dataset.goBound = "1";
      b.addEventListener("click", () => goTab(b.dataset.go));
    });
    // 首屏标题（连接后也能立即显示）
    const cur = $(".side-item.on");
    const title = $("#pageTitle");
    if (cur && title) title.textContent = cur.dataset.i18n ? t(cur.dataset.i18n) : cur.textContent;
    // 复制地址（2026-12-19）：顶栏地址旁的 ⧉ 按钮
    const ac = $("#acctCopy");
    if (ac) ac.addEventListener("click", () => { const a = $("#acctAddr"); if (a && a.textContent.trim()) copyAndToast(a.textContent.trim()); });
    // 全局 [data-copy] 委托（交易详情/地址表里的复制按钮复用）
    document.addEventListener("click", (ev) => {
      const b = ev.target && ev.target.closest ? ev.target.closest("[data-copy]") : null;
      if (!b) return;
      ev.stopPropagation();
      copyAndToast(b.dataset.copy);
    });
  }

  /** 交易记录页（我的全部流水 + 分类切换）。 */
  let _histPageLoaded = false;
  async function loadHistoryPage(force) {
    const H = window.HacdsTxHistory;
    if (!H) return;
    if (!S.addr) {
      const host0 = $("#historyTxList");
      if (host0) host0.innerHTML = '<div class="muted">' + t("tx.needConnect") + "</div>";
      return;
    }
    if (_histPageLoaded && !force) return;
    _histPageLoaded = true;
    const seg = $("#histSeg");
    if (seg) {
      $$("#histSeg [data-hscope]").forEach(b => {
        if (b.dataset.bound) return;
        b.dataset.bound = "1";
        b.addEventListener("click", () => {
          $$("#histSeg [data-hscope]").forEach(x => x.classList.toggle("on", x === b));
          S.histScope = b.dataset.hscope;
          loadHistoryPage(true);
        });
      });
    }
    const host = $("#historyTxList");
    if (!host) return;
    const scope = S.histScope || "all";
    try {
      const allowed = scope === "swap" ? "swap,swap-buy,swap-sell,lp-add,lp-remove,lp-claim"
                    : scope === "hacd" ? "hacd-in,hacd-out,hacd-recv,hacd-send" : "";
      const rows = await H.fetch({ limit: 200, kind: allowed, actor: S.addr });
      H.renderRows(host, rows, { scope, pageKey: "history" });
    } catch (e) {
      host.innerHTML = '<div class="muted">' + t("tx.loadFail") + "</div>";
    }
  }

  /** 侧栏底部连接状态。 */
  function setSideConn(ok) {
    const d = $("#sideConnDot"), txt = $("#sideConnTxt");
    if (d) d.className = "side-conn-dot" + (ok ? " is-on" : "");
    if (txt) txt.textContent = t(ok ? "app.connected2" : "app.notConnected2");
  }

  /* ---------- 连接 / 公开模式（2026-12-17） ---------- */

  /** 显示控制台（公开模式）：未连接钱包也能浏览协议与公开数据。 */
  function showConsole() {
    const nc = $('#notConnected'), c = $('#connected');
    if (nc) nc.classList.add('hidden');
    if (c) c.classList.remove('hidden');
    const note = $('#ovLockedNote');
    if (note) note.classList.toggle('hidden', !!S.addr);
    // 首页：未连接显示公开指标网格，已连接显示个人 KPI 网格
    const kpPersonal = $('#homeKpiGrid'), kpPublic = $('#homeKpiPublic');
    if (kpPersonal && kpPublic) {
      kpPersonal.classList.toggle('hidden', !S.addr);
      kpPublic.classList.toggle('hidden', !!S.addr);
    }
    if (!S.addr) {
      const a = $('#acctAddr');
      if (a) a.textContent = '';
      document.body.classList.remove('is-connected');
      setSideConn(false);
    } else {
      document.body.classList.add('is-connected');
      setSideConn(true);
    }
  }

  /**
   * 需要钱包（个人数据 / 签名）时才提示连接插件钱包。
   * 成功返回 true；用户拒绝或未安装返回 false。
   */
  async function ensureConnected() {
    if (S.addr) return true;
    // 未连接：尝试弹出插件钱包连接；doConnect 会记录结果/错误
    await doConnect();
    return !!S.addr;
  }

  async function doConnect() {
    try {
      const acc = await W.connect();
      await enterApp(acc.address);
      log(t('log.connected') + ' ' + API.shortAddr(acc.address), 'ok');
    } catch (e) {
      log(errMsg(e), 'err');
    }
  }

  async function enterApp(addr) {
    S.addr = addr;
    showConsole();
    $('#btnConnect').textContent = API.shortAddr(addr);
    $('#acctAddr').textContent = addr;
    document.body.classList.add('is-connected');
    setSideConn(true);
    /* 金库与主刷新并行，不等 refreshAll 完成 */
    scheduleVaultRefresh();
    await refreshAll();
    loadHistory(true);
    if (S.tab === 'history') loadHistoryPage(true);
  }

  /* ---------- 交易历史（2026-12-12）----------
   *
   * 数据来自索引器 /txlist（经 api.hacds.com 转发，绕开 CORS）。
   * 只在进入应用时加载一次 —— 历史变化慢，没必要跟主面板一起轮询，
   * 否则每 15 秒拉一遍 200 条很浪费（索引器是共享服务）。
   * 用户想刷新时点「刷新」按钮会重新拉（见 bindUI 的 btnRefresh）。
   */
  let _histLoaded = false;

  /**
   * 加载两块公共流水。
   *
   * @param {boolean} force  true = 重新拉取（点「刷新」时用）
   *
   * ⚠ 交易页要算 24 小时汇总，而 render() 内部只把过滤后的行留在 DOM 上、
   *   并不外泄原始数组。所以这里**自己取一次数据**，既画列表又算汇总，
   *   不重复请求。
   */
  async function loadHistory(force) {
    const H = window.HacdsTxHistory;
    if (!H) return;
    if (_histLoaded && !force) return;
    _histLoaded = true;

    const tradeEl = $('#tradeTxList');
    if (tradeEl) {
      try {
        const rows = await H.fetch({ limit: 200, kind: 'swap,swap-buy,swap-sell,lp-add,lp-remove,lp-claim' });
        H.renderRows(tradeEl, rows, { scope: 'swap', pageKey: 'trade' });
        H.render24h(tradeEl, rows);
      } catch (e) {
        tradeEl.innerHTML = `<div class="muted">${t('tx.loadFail')}</div>`;
      }
    }

    const hacdEl = $('#hacdTxList');
    if (hacdEl) {
      try {
        const rows = await H.fetch({ limit: 200, kind: 'hacd-in,hacd-out,hacd-recv,hacd-send' });
        H.renderRows(hacdEl, rows, { scope: 'hacd', pageKey: 'hacd' });
      } catch (e) {
        hacdEl.innerHTML = `<div class="muted">${t('tx.loadFail')}</div>`;
      }
    }

    /* 首页「最近活动」只看**自己**的流水。
       actor 传钱包地址 —— 索引器按 actor 过滤，不带这个参数会返回全网记录
       （PC 钱包早期就踩过这个坑：用户在自己钱包里看到陌生人的合约交互）。 */
    const homeEl = $('#homeRecent');
    if (homeEl) {
      if (!S.addr) {
        homeEl.innerHTML = `<div class="muted">${t('tx.needConnect')}</div>`;
      } else {
        try {
          const rows = await H.fetch({ limit: 200, actor: S.addr });
          H.renderRows(homeEl, rows, { scope: 'all', pageKey: 'home' });
        } catch (e) {
          homeEl.innerHTML = `<div class="muted">${t('tx.loadFail')}</div>`;
        }
      }
    }
  }

  /* ---------- 刷新 ---------- */

  /** 公开数据刷新（未连接钱包也能看协议 / 池子 / 流通量 / 覆盖率）。 */
  async function refreshPublic() {
    try {
      const pr = await API.protocolState();
      S.proto = pr;
      renderProtoFields(pr);
      refreshBacking();
      refreshCirculation();
      renderLoanPaused(pr);
      updateSwapQuote();
    } catch (e) {
      log(t('log.refreshFail') + errMsg(e), 'err');
    }
  }

  /**
   * 协议页指标格写值：数字大号 + 单位小号（2026-12-20 排版对齐 PC 端）。
   * 与 PC 端 cell() 同一口径：末尾的 HAC / hacds / HAC/hacds 拆成 .pc-u。
   */
  function setProtoCell(el, txt) {
    if (!el) return;
    const s = String(txt == null ? '—' : txt);
    const m = s.match(/^(.*?)\s+(HAC\/hacds|HAC|hacds)$/);
    if (!m) { el.textContent = s; return; }
    el.innerHTML = '';
    el.appendChild(document.createTextNode(m[1] + ' '));
    const u = document.createElement('span');
    u.className = 'pc-u';
    u.textContent = m[2];
    el.appendChild(u);
  }

  /** 把协议状态字段写进「协议」页与首页「合约池 HACD」KPI（公开数据）。 */
  function renderProtoFields(p) {
    if (!p) return;
    const pk = (id, txt) => { const el = $(id); if (el) el.textContent = txt; };
    // 合约池 HACD —— 合约持有的钻石总数
    const poolEl = $('#balPool');
    if (poolEl) poolEl.textContent = (p.hacdCount != null) ? p.hacdCount : '—';
    if (p.ammHac != null) setProtoCell($('#pHac'), API.fmt(Number(p.ammHac) / 1e8, 4) + ' HAC');
    if (p.ammDs != null) setProtoCell($('#pDs'), API.fmtDs(p.ammDs) + ' hacds');
    if (p.lpTotal != null) setProtoCell($('#pLp'), API.fmtBig(p.lpTotal));
    if (p.utilization != null) setProtoCell($('#pUtil'), API.fmtBps(p.utilization, 1));
    if (p.coverage != null) setProtoCell($('#pCov'), API.fmtBps(p.coverage, 1));
    /* 池价（2026-12-12 修）。
       ⚠ 不要用合约 pool_price() 的返回值 —— 合约里是整数除法，
         池价 1.7e-8 这种小比值直接被截成 0 或 1。用两个储备自己算。

       ⚠ 字段名是 ammHac / ammDs（PROTO_VIEWS 里的 key），
         原代码写的 poolHac / poolDs 根本不存在 → 两个都是 0
         → 价格恒为 0 → 界面永远显示「—」。这是个存在很久的 bug。 */
    const ph = Number(p.ammHac);
    const pd = Number(p.ammDs);
    const priceEl = $('#pPrice');
    if (priceEl) {
      if (isFinite(ph) && isFinite(pd) && ph > 0 && pd > 0) {
        const price = (ph / 1e8) / pd;       // HAC / hacds
        const txt = price < 1e-6 ? price.toExponential(4) : price.toFixed(8);
        setProtoCell(priceEl, txt + ' HAC/hacds');
      } else {
        priceEl.textContent = '—';
      }
    }
    // 公开 KPI 网格（未连接首页）：textContent，不要带 .pc-u 的 HTML
    pk('#pkPrice', (() => {
      if (!(isFinite(ph) && isFinite(pd) && ph > 0 && pd > 0)) return '—';
      const price = (ph / 1e8) / pd;
      return price < 1e-6 ? price.toExponential(4) : price.toFixed(8);
    })());
    pk('#pkPoolHac', p.ammHac != null ? API.fmt(Number(p.ammHac) / 1e8, 4) : '—');
    pk('#pkPoolDs', p.ammDs != null ? API.fmtDs(p.ammDs) : '—');
    pk('#pkLp', p.lpTotal != null ? API.fmtBig(p.lpTotal) : '—');
    pk('#pkPoolHacd', p.hacdCount != null ? String(p.hacdCount) : '—');
  }

  async function refreshAll() {
    if (!S.addr) { await refreshPublic(); return; }
    try {
      /* ⚠ 加超时保护（2026-12-16）。
         原来 Promise.all 里任一请求挂住（网络黑洞、连接半开），
         await 就永久阻塞 —— refreshAll 后面的 renderUserPosition、
         refreshVault 全都不执行，金库面板永远停在占位符上。
         用户看到的就是「三项数据都正常、金库永远加载中」。

         API 内部的 get() 有 12s AbortController，但 protocolState
         会并发发 20+ 个 sandboxcall，其中某个挂住时整体就卡了。
         这里再套一层 20s 硬超时兜底。 */
      const withTimeout = (p, ms, label) => Promise.race([
        p,
        new Promise((_, rej) => setTimeout(
          () => rej(new Error(label + ' 超时 ' + ms + 'ms')), ms)),
      ]);
      const [ov, us, pr] = await Promise.all([
        withTimeout(API.balance(S.addr), 20000, 'balance'),
        withTimeout(API.userState(S.addr), 20000, 'userState'),
        withTimeout(API.protocolState(S.addr), 25000, 'protocolState'),
      ]);
      S.overview = ov; S.user = us; S.proto = pr;

      /* 账户栏（2026-12-12 补齐）。
         ⚠ 钱包里的 HAC 和合约内的 HAC 积分是两笔账：充值进合约后
           钱包余额变小、积分变大。原来只显示钱包余额，用户会以为钱丢了。

         还要分清「钱包持有的 hacds」和「合约内可领取的配额」——
           钱包里没持有并不等于没有资产，配额是记在合约 due: 里的。 */
      $('#balHac').textContent = API.fmt(API.parseHac(ov.hac), 4);

      // 钱包里实际持有的 hacds（链上资产余额，不是合约配额）
      const walletDs = (ov.assets || []).find(a => Number(a.serial) === 4000);
      $('#balDs').textContent = walletDs
        ? API.fmtDs(walletDs.amount)
        : '0';

      // 合约内 HAC 积分（bal:hac）
      const hbEl = $('#balHacIn');
      if (hbEl) {
        hbEl.textContent = (us.hacBal != null && us.hacBal !== '')
          ? API.fmt(Number(us.hacBal) / 1e8, 4) + ' HAC'
          : '—';
      }

      // 待领取 hacds（due: 账本）
      const dueEl = $('#balDsDue');
      if (dueEl) dueEl.textContent = API.fmtDs(us.due) + ' hacds';

      // 兑换页「可用余额 + 最大」跟随刷新
      renderSwapBalance();

      $('#balHacd').textContent = ov.hacdCount;

      // 资金页的「合约内余额」（2026-12-09 用户反馈：投入/取出之前看不到手头有多少）
      //   fundHacBal ← balance_hac（合约内 HAC 积分，zhu）
      //   fundDsBal  ← balance_ds （合约内 hacds 配额 due，个数）
      // 两个元素可能不存在（老缓存页面），用可选链保护。
      const fhb = $('#fundHacBal');
      if (fhb) {
        fhb.textContent = (us.hacBal != null && us.hacBal !== '')
          ? API.fmt(Number(us.hacBal) / 1e8, 4) + ' HAC'
          : '—';
      }
      const fdb = $('#fundDsBal');
      if (fdb) {
        fdb.textContent = us.due != null ? API.fmtDs(us.due) + ' hacds' : '—';
      }

      // 协议状态（与公开模式共用渲染）
      const p = pr;
      renderProtoFields(p);

      // 储备覆盖率（索引器 /backing）——独立刷新，失败不影响主面板
      refreshBacking();

      // hacds 流通三件套 —— 独立刷新，失败只留「—」
      refreshCirculation();

      // 价格熔断提示（借不了款时告诉用户为什么）
      renderLoanPaused(p);

      // 用户仓位
      renderUserPosition();
      updateSwapQuote();
    } catch (e) {
      log(t('log.refreshFail') + errMsg(e), 'err');
    }
    /* 金库数据单独拉：它依赖合约 B，失败不影响主面板。
       ⚠ 2026-12-16：这行原来在 try/catch 之后，但只要上面 await 挂住
         就永远执行不到。现在改为在 enterApp 里独立触发，见下。 */
    refreshVault().catch(() => {});
  }

  /**
   * 金库刷新（独立入口，2026-12-16）。
   *
   * 为什么不放在 refreshAll 末尾：refreshAll 里 Promise.all 三个请求，
   * 任一挂住就整条链阻塞 —— 实测用户看到「资产、协议状态都显示了，
   * 但金库永远正在加载」，就是卡在这里。
   *
   * 这里用 setTimeout(0) 让它和主刷新并行，互不阻塞。
   */
  function scheduleVaultRefresh() {
    setTimeout(() => { refreshVault().catch(() => {}); }, 0);
  }

  /**
   * 储备覆盖率（索引器 /backing）。
   *
   * 为什么单独刷新而不是并进主面板：
   *   数据来自索引器（不是节点），索引器可能没跑或 Worker 没配 INDEXER_ORIGIN。
   *   那种情况下主面板仍应正常工作，只把这一格显示成「不可用」。
   */
  /* ==========================================================================
     金库分红（2026-11-18）

     语义（见 hacds_exchange/钱包-金库分红页签-设计.md）：
       · 待结算   = 尚未 claim 的增量
       · 待提现   = 已 claim、仍在合约里的 due
       · 总计可提取 = 两者之和
     ⚠ get_claimable 返回「总计」，claim 后数值不变 —— 不能写成"可领取"
     ========================================================================== */

  /** 页签是否显示：持有 3001 或已质押 > 0（只看钱包余额的话质押后会消失）。 */
  function vaultVisible() {
    if (!S.addr) return false;
    const v = S.vault;
    return (v && (v.hold > 0 || v.staked > 0));
  }

  /** 刷新金库数据（30 秒缓存）。 */
  async function refreshVault(force) {
    if (!S.addr) { S.vault = null; return; }
    const now = Date.now();
    if (!force && S.vault && now - S.vaultAt < 30000) return;
    const prev = S.vault;   // 失败时兜底用（§9 网络失败）

    try {
      // 串行调用：节点 sandboxcall 有每 IP 并发上限
      //
      // ① 先校验合约身份（设计文档 §9）：
      //    VAULT_ADDR 配错时（比如指到主协议 A），get_shares 之类的函数
      //    要么不存在、要么语义完全不同。用 share_serial() 做身份校验 ——
      //    合约 B 必然返回 3001，别的合约不会。
      const serial = await API.callViewAt(VAULT_ADDR, 'share_serial');
      if (serial == null || Number(serial) !== SHARE_SERIAL) {
        console.warn('[vault] 金库合约校验失败：share_serial =', serial,
                     '（期望', SHARE_SERIAL, '，地址', VAULT_ADDR, '）');
        S.vault = null; updateVaultTab(); return;
      }

      const shares = await API.callViewAt(VAULT_ADDR, 'get_shares', S.addr + ':address');
      if (shares == null) {
        // ② 网络/合约失败：若之前成功过，保留上次数据并标记过期（§9）
        console.warn('[vault] get_shares 返回空，地址', S.addr);
        if (prev) { S.vault = { ...prev, stale: true }; S.vaultAt = now; updateVaultTab(); return; }
        S.vault = null; updateVaultTab(); return;
      }
      const due   = await API.callViewAt(VAULT_ADDR, 'get_due', S.addr + ':address');
      const claim = await API.callViewAt(VAULT_ADDR, 'get_claimable', S.addr + ':address');
      const rpu   = await API.callViewAt(VAULT_ADDR, 'get_current_rpu');
      const tdiv  = await API.callViewAt(VAULT_ADDR, 'get_total_dividend');
      const rsv   = await API.callViewAt(VAULT_ADDR, 'get_reserve');

      // 钱包持有多少份股权（serial 4001）
      //
      // ⚠ 2026-11-20 修复：这里原本读 `ov.otherAssets`，但 API.balance()
      //   返回的字段叫 `assets` —— `otherAssets` 在任何地方都不存在，
      //   于是 hold 恒为 0，兜底分支又调用了不存在的 API.baseNode()，
      //   抛 TypeError 被外层 catch 吞掉 → S.vault = null → 页签永久隐藏。
      //   这就是股东反馈「网页版不显示金库页签」的原因。
      //   现在直接读 balance() 已经返回的 assets，不再自己拼 URL。
      let hold = 0;
      const ov = S.overview || {};
      for (const a of (ov.assets || [])) {
        if (Number(a.serial) === SHARE_SERIAL) hold = Number(a.amount) || 0;
      }
      // overview 尚未加载（cold start）时补查一次；用 API.balance 而不是裸 fetch
      if (!ov.assets) {
        try {
          const bal = await API.balance(S.addr);
          for (const a of (bal.assets || [])) {
            if (Number(a.serial) === SHARE_SERIAL) hold = Number(a.amount) || 0;
          }
        } catch (e) { /* 忽略：拿不到持仓不影响已质押的人看到页签 */ }
      }

      S.vault = {
        hold,
        staked: Number(shares) || 0,
        due: Number(due) || 0,
        claimable: Number(claim) || 0,
        pending: Math.max(0, (Number(claim) || 0) - (Number(due) || 0)),
        rpu: Number(rpu) || 0,
        totdiv: Number(tdiv) || 0,
        reserve: Number(rsv) || 0,
        stale: false,
      };
      S.vaultAt = now;
      window.__vaultFailed = '';
      updateVaultTab();
      if (S.tab === 'vault') renderVaultPanel();
    } catch (e) {
      // 金库不可用不影响主面板。
      // ⚠ 但**必须留下痕迹**：这个 catch 曾把一个「读错字段名 + 调用不存在的方法」
      //   的 bug 完整吞掉，股东只看到页签消失、控制台一片安静，排查了很久。
      //   任何吞掉异常的兜底都要至少写一条 warn。
      console.warn('[vault] 刷新失败，页签将隐藏：', e && e.message ? e.message : e);
      /* 2026-12-16：用户反馈面板一直卡在「正在读取金库数据…」。
         这里补上失败细节 —— 光是 message 看不出卡在哪一步，
         串行 8 个调用，任何一个挂了都会走到这里。 */
      window.__vaultFailed = e && e.message ? e.message : String(e);
      console.warn('[vault] 失败详情:', {
        name: e && e.name, message: e && e.message,
        addr: S.addr, vaultAddr: VAULT_ADDR,
      });
      S.vault = null;
      updateVaultTab();
      /* 2026-12-16：失败时也要渲染一次。
         原来只 updateVaultTab()，面板里的占位符「正在读取金库数据…」
         原样留着 —— 用户永远看到加载中，看不出是失败。
         renderVaultPanel 在 S.vault 为 null 但 __vaultFailed 有值时
         会显示错误原因。 */
      renderVaultPanel();
    }
  }

  /** 更新侧栏金库项的显隐与金色圆点（2026-12-17：页签→侧栏项）。 */
  function updateVaultTab() {
    const btn = document.querySelector('.side-item[data-tab="vault"]');
    if (!btn) return;
    const vis = vaultVisible();
    btn.classList.toggle('hidden', !vis);
    const hasReward = !!(S.vault && S.vault.due > 0);
    btn.classList.toggle('has-reward', hasReward);
  }

  /** 渲染金库面板。 */
  function renderVaultPanel() {
    const d = S.vault;
    const wrap = document.querySelector('[data-panel="vault"]');
    if (!wrap) return;
    if (!S.addr) {
      $('#vaultHoldings').innerHTML = `<span class="muted">${esc(t('err.needConnect'))}</span>`;
      return;
    }
    if (!d) {
      /* 2026-12-16：把诊断直接画在页面上。
         用户环境打不开控制台（Mac Safari/Firefox 默认藏起来了），
         所以不能只往 console 写 —— 必须让状态在界面上可见。
         等这个 bug 收口后，这段缩回纯文案。 */
      const failed = window.__vaultFailed || '';
      const html = failed
        ? `<span style="color:var(--amber)">${esc(t('vault.loadFail'))}</span>` +
          `<br><span class="muted" style="font-size:11px">${esc(failed)}</span>`
        : `<span class="muted">${esc(t('vault.loading'))}</span>`;
      ['#vaultHoldings', '#vaultDividendBody', '#vaultGlobal'].forEach(sel => {
        const el = $(sel);
        if (el) el.innerHTML = html;
      });
      return;
    }

    const fmtHac = z => (Number(z || 0) / 1e8).toFixed(8);
    const fmtN = n => Number(n || 0).toLocaleString('en-US');
    const unstaked = Math.max(0, d.hold - d.staked);

    // 数据过期提示（设计文档 §9「网络失败」）
    const staleEl = document.getElementById('vaultStale');
    if (staleEl) {
      staleEl.classList.toggle('hidden', !d.stale);
      if (d.stale) staleEl.textContent = t('vault.staleData');
    }

    // ① 我的权益
    $('#vaultHoldings').innerHTML = [
      `<div><span class="muted">${esc(t('vault.walletHolds'))}</span><b>${fmtN(d.hold)}</b></div>`,
      `<div><span class="muted">${esc(t('vault.staked'))}</span><b class="gold">${fmtN(d.staked)}</b></div>`,
      `<div><span class="muted">${esc(t('vault.unstaked'))}</span><b class="${unstaked > 0 ? 'warn' : ''}">${fmtN(unstaked)}</b></div>`,
    ].join('');

    // 未质押警告
    const warn = $('#vaultWarn');
    if (warn) {
      warn.classList.toggle('hidden', unstaked <= 0);
      const wt = $('#vaultWarnText');
      if (wt) wt.textContent = t('vault.warnUnstaked', { n: fmtN(unstaked) });
    }

    // ② 分红
    const body = $('#vaultDividendBody');
    const card = $('#vaultDividend');
    if (body) {
      if (d.staked <= 0) {
        card && card.classList.add('dim');
        body.innerHTML = `<p class="muted">${esc(t('vault.emptyStake'))}</p>`;
      } else {
        card && card.classList.remove('dim');
        body.innerHTML =
          `<div class="proto-grid">` +
            `<div><span class="muted">${esc(t('vault.pendingSettle'))}</span><b>${fmtHac(d.pending)} HAC</b></div>` +
            `<div><span class="muted">${esc(t('vault.pendingWithdraw'))}</span><b>${fmtHac(d.due)} HAC</b></div>` +
          `</div>` +
          `<div class="vault-total">` +
            `<span class="muted">${esc(t('vault.totalClaimable'))}</span>` +
            `<b class="amount primary gold">${fmtHac(d.claimable)} HAC</b>` +
          `</div>` +
          `<button class="gold-btn wide" id="btnVaultClaim" ${d.claimable <= 0 ? 'disabled' : ''}>` +
            `${esc(t('vault.claimAndWithdraw'))}</button>`;
        const cb = $('#btnVaultClaim');
        if (cb) cb.addEventListener('click', doVaultClaim);
      }
    }

    // ③ 全局
    const g = $('#vaultGlobal');
    if (g) {
      // ⚠ 2026-11-18 修正：rpu 是 ×1e12 的定点数，且单位是 **zhu**（不是 HAC）。
      //   合约里 `mul_div(shares, rpu_delta, RPU_SCALE)` 得到 zhu，
      //   所以每份 HAC = rpu / 1e12 / 1e8 = rpu / 1e20。
      //   （原写法 rpu/1e12 把 zhu 当 HAC 显示，数值会大 1e8 倍。）
      const per = d.rpu > 0 ? (d.rpu / 1e20) : 0;
      g.innerHTML = [
        `<div><span class="muted">${esc(t('vault.totalDividend'))}</span><b>${fmtHac(d.totdiv)} HAC</b></div>`,
        `<div><span class="muted">${esc(t('vault.rentReserve'))}</span><b>${fmtHac(d.reserve)} HAC</b></div>`,
        `<div><span class="muted">${esc(t('vault.perShare'))}</span><b>${per.toFixed(8)}</b></div>`,
      ].join('');
    }
  }

  /** 官网不能签名 —— 构建后交给钱包。 */
  async function doVaultStake() {
    if (!(await ensureConnected())) return;
    const d = S.vault;
    if (!d) return log(t('err.needConnect'), 'warn');
    const n = Number(prompt(t('vault.stakeAmount'), String(d.hold - d.staked)));
    if (!(n > 0)) return;
    try {
      const res = await TX.transfer('asset-from-to', {
        main: S.addr, from: S.addr, to: VAULT_ADDR,
        serial: String(SHARE_SERIAL), atoms: String(Math.floor(n)),
      });
      if (res && res.ok === false) return log(res.error || t('vault.stakeFail'), 'warn');
      await sendTx(res, t('vault.stakeOk', { n: String(Math.floor(n)) }));
      await refreshVault(true);
    } catch (e) { log(t('vault.stakeFail') + errMsg(e), 'err'); }
  }

  async function doVaultUnstake() {
    if (!(await ensureConnected())) return;
    const d = S.vault;
    if (!d) return log(t('err.needConnect'), 'warn');
    const n = Number(prompt(t('vault.unstakeAmount'), String(d.staked)));
    if (!(n > 0)) return;
    try {
      const res = await TX.transfer('asset-from-to', {
        main: S.addr, from: VAULT_ADDR, to: S.addr,
        serial: String(SHARE_SERIAL), atoms: String(Math.floor(n)),
      });
      if (res && res.ok === false) return log(res.error || t('vault.unstakeFail'), 'warn');
      await sendTx(res, t('vault.unstakeOk', { n: String(Math.floor(n)) }));
      await refreshVault(true);
    } catch (e) { log(t('vault.unstakeFail') + errMsg(e), 'err'); }
  }

  /** 领取分红：官网只做 claim（提现需在钱包里完成，或由钱包 combo 一步做完）。 */
  async function doVaultClaim() {
    if (!(await ensureConnected())) return;
    const d = S.vault;
    if (!d) return log(t('err.needConnect'), 'warn');
    if (d.claimable <= 0) return;
    const hac = (d.claimable / 1e8).toFixed(8);
    if (!confirm(t('vault.claimConfirm', { hac }))) return;
    try {
      const res = await TX.build('claim', [], S.addr, { target: VAULT_ADDR });
      if (res && res.ok === false) return log(res.error || t('vault.claimFailed'), 'warn');
      await sendTx(res, t('vault.claimOk', { hac }));
      await refreshVault(true);
    } catch (e) { log(t('vault.claimFailed') + errMsg(e), 'err'); }
  }

  /**
   * hacds 流通三件套（2026-12-12）。
   *
   * 池里那 2393 亿 hacds 容易被误当成全部流通量，这三项把账摊开：
   * 实际流通 / 已存入 HACD 兑换总量 / 已回收销毁。
   * 独立刷新 —— 失败只让这几格留「—」，不影响主面板。
   */
  async function refreshCirculation() {
    const circEl = $('#circDs');
    const mintEl = $('#mintedDs');
    const burnEl = $('#burnedDs');
    if (!circEl && !mintEl && !burnEl) return;
    try {
      const c = await API.circulationDs(S.addr || undefined);
      setProtoCell(mintEl, API.fmtDs(c.mintedDs) + ' hacds');
      setProtoCell(burnEl, API.fmtDs(c.burnedDs) + ' hacds');
      setProtoCell(circEl, c.circDs != null ? API.fmtDs(c.circDs) + ' hacds' : '—');
      const pkCirc = $('#pkCirc');
      if (pkCirc) pkCirc.textContent = c.circDs != null ? API.fmtDs(c.circDs) : '—';
    } catch (e) {
      [circEl, mintEl, burnEl].forEach(el => { if (el) el.textContent = '—'; });
    }
  }

  async function refreshBacking() {
    const el = $('#pBacking');
    if (!el) return;
    try {
      const b = await API.backing();
      if (!b || b.real_hac == null) {
        el.textContent = t('app.backingNa');
        el.style.color = 'var(--text-dim)';
        return;
      }
      const bps = Number(b.ratio_bps || 0);
      el.textContent = API.fmtBps(bps, 1);
      // >100% 说明合约内部积分超过真实储备 —— 有人凭空多了索取权，必须显眼
      el.style.color = bps > 10000 ? 'var(--red)'
                     : bps > 9500 ? 'var(--amber)'
                     : 'var(--text)';
      el.title = t('app.backingTip') + '\n'
        + 'tot_hac_eff = ' + b.tot_hac_eff + '\n'
        + 'real_hac    = ' + b.real_hac;
      if (bps > 10000) log(t('log.backingOver', (bps / 100).toFixed(2)), 'err');
    } catch (e) {
      el.textContent = t('app.backingNa');
      el.style.color = 'var(--text-dim)';
      el.title = String(e && e.message || e);
    }
  }

  function renderUserPosition() {
    const u = S.user || {};
    // LP
    $('#myShares').textContent = u.lpShares != null ? API.fmtBig(u.lpShares) : '—';
    $('#myPendHac').textContent = u.lpPendingHac != null ? API.fmt(Number(u.lpPendingHac) / 1e8, 6) : '—';
    $('#myPendDs').textContent = API.fmtDs(u.lpPendingDs);

    // 借贷
    const coll = u.coll != null ? u.coll : 0;
    const debt = u.debtNow != null ? u.debtNow : (u.debt || 0);
    $('#myColl').textContent = API.fmtDs(coll);
    $('#myDebt').textContent = API.fmt(Number(debt) / 1e8, 4) + ' HAC';

    const health = u.health != null ? Number(u.health) : null;
    const el = $('#myHealth');
    if (health == null || debt === 0) {
      el.textContent = '—';
      el.style.color = '';
    } else {
      el.textContent = (health / 100).toFixed(2) + '%';
      el.style.color = health < 10000 ? 'var(--red)' : health < 12000 ? 'var(--amber)' : 'var(--green)';
    }
    $('#myMaxBorrow').textContent = calcMaxBorrow() + ' HAC';
  }

  function calcMaxBorrow() {
    const p = S.proto || {};
    const u = S.user || {};
    if (!p.poolPrice || !u.coll) return '0';
    // 抵押价值(HAC) = coll(atoms) × price(zhu/atom) / 1e8(zhu→HAC)
    // decimal=0 下 coll 的 atoms 原值就是个，不需要再除一次；
    // 旧代码多除了一个 1e8，导致可借额度被低估 1 亿倍。
    const collValue = Number(u.coll) * Number(p.poolPrice) / 1e8;
    const maxDebt = collValue / 2;                        // 50% LTV
    const cur = Number(u.debtNow || u.debt || 0) / 1e8;
    const left = Math.max(0, maxDebt - cur);
    return API.fmt(left, 4);
  }

  /* ---------- 兑换 ---------- */

  /**
   * 可用余额（2026-12-20）：兑换扣的是**合约内积分**。
   *   HAC 侧 → bal:hac（S.user.hacBal，单位 zhu）
   *   hacds 侧 → due: 账本（S.user.due，decimal=0 个数）
   * 未连接返回 null。
   */
  function swapAvail() {
    if (!S.addr || !S.user) return null;
    if (S.swapDir === 0) {
      return (S.user.hacBal == null || S.user.hacBal === '') ? null : Number(S.user.hacBal) / 1e8;
    }
    return S.user.due == null ? null : Number(S.user.due);
  }

  /** 刷新「余额 + 最大」显示（方向切换 / 数据刷新 / 语言切换后都调用） */
  function renderSwapBalance() {
    const el = $('#swapBalTxt');
    const btn = $('#swapMax');
    if (!el) return;
    const v = swapAvail();
    if (v == null) {
      el.textContent = t('app.swapBalance') + ' —';
      if (btn) btn.disabled = true;
      return;
    }
    if (btn) btn.disabled = false;
    el.textContent = t('app.swapBalance') + ' ' + (S.swapDir === 0
      ? API.fmt(v, 4) + ' HAC'
      : API.fmtDs(Math.floor(v)) + ' hacds');
  }

  /** 「最大」：把可用余额填进输入框（hacds 向下取整，HAC 保留到 8 位小数） */
  function fillSwapMax() {
    const v = swapAvail();
    if (v == null) return;
    $('#swapIn').value = S.swapDir === 0
      ? (v > 0 ? v.toFixed(8).replace(/\.?0+$/, '') : '0')
      : String(Math.floor(v));
    updateSwapQuote();
  }

  function updateSwapQuote() {
    const p = S.proto || {};
    const inp = $('#swapIn').value.trim();
    const out = $('#swapOut');
    const rate = $('#siRate');
    const impact = $('#siImpact');
    const minEl = $('#siMin');

    if (!p.ammHac || !p.ammDs || Number(p.ammHac) === 0 || Number(p.ammDs) === 0) {
      out.value = '';
      rate.textContent = '—';
      impact.textContent = '—';
      minEl.textContent = '—';
      return;
    }

    const hac = Number(p.ammHac) / 1e8;      // zhu → HAC（HAC 仍是 1e8 zhu）
    const ds = Number(p.ammDs);              // #4000 decimal=0：atoms 原值就是个数，不 ÷1e8
    const FEE = 0.005;

    if (!inp || isNaN(Number(inp))) {
      out.value = '';
      rate.textContent = (ds / hac).toFixed(6) + ' hacds / HAC';
      impact.textContent = '—';
      minEl.textContent = '—';
      return;
    }

    const amt = Number(inp);
    let got, spot;

    if (S.swapDir === 0) {
      // HAC → hacds
      const net = amt * (1 - FEE);
      got = ds * net / (hac + net);
      spot = ds / hac;
    } else {
      // hacds → HAC
      const net = amt * (1 - FEE);
      got = hac * net / (ds + net);
      spot = hac / ds;
    }

    /* ⚠ 输出量的精度跟着**资产本身**走（2026-12-12 修）。
       hacds 是 decimal=0 的整数资产；HAC 才有 8 位小数。
       原来两个方向都写 got.toFixed(8)，HAC→hacds 就显示成
       「5672987989.34339619」—— 一个根本不可能存在的数量。
       现在统一走 API.fmtDs / API.fmtHac，不再手工 toFixed。 */
    const gotText = S.swapDir === 0 ? API.fmtDs(got) : API.fmtHac(got);
    out.value = gotText;

    const execPrice = amt > 0 ? got / amt : 0;
    const imp = amt > 0 ? Math.abs(execPrice / spot - 1) * 100 : 0;

    rate.textContent = (S.swapDir === 0 ? (ds / hac) : (hac / ds)).toFixed(6) +
      (S.swapDir === 0 ? ' hacds/HAC' : ' HAC/hacds');
    impact.textContent = imp.toFixed(3) + '%';
    impact.style.color = imp > 5 ? 'var(--red)' : imp > 1 ? 'var(--amber)' : 'var(--text)';

    /* 最少得到（展示用，带千分位）：
       hacds 侧必须向下取整 —— 不能承诺用户拿不到的量。 */
    const minVal = got * 0.995;
    minEl.textContent = S.swapDir === 0
      ? API.fmtDs(minVal, { floor: true })
      : API.fmtHac(minVal);

    /* ⚠ 表单值必须是**纯数字，不能带千分位逗号**（2026-12-12）。
       displayToAtoms 用 /^\d+$/ 校验 hacds，逗号会让它返回 null，
       用户看到的是「构建失败」这种莫名其妙的报错。
       所以展示走 fmtDs（带逗号），输入走这里（不带）。 */
    $('#swapMinOut').value = S.swapDir === 0
      ? String(Math.floor(minVal))
      : (minVal).toFixed(8);
  }

  async function doSwap() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const inp = $('#swapIn').value.trim();
    if (!inp || Number(inp) <= 0) return log(t('err.needAmount'), 'warn');

    S.busy = true;
    try {
      const dl = await TX.deadline();
      let res;
      if (S.swapDir === 0) {
        const zhu = TX.hacToZhu(inp);
        const minOut = TX.displayToAtoms($('#swapMinOut').value || '0');
        log(t('log.buildingSwap'));
        res = await TX.swapHacToDs(S.addr, zhu, minOut || '0', dl);
      } else {
        const atoms = TX.displayToAtoms(inp);
        const minOut = TX.hacToZhu($('#swapMinOut').value || '0');
        log(t('log.buildingSwap'));
        res = await TX.swapDsToHac(S.addr, atoms, minOut || '0', dl);
      }
      await sendTx(res, t('act.swap'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally {
      S.busy = false;
    }
  }

  /* ---------- 流动性 ---------- */

  function syncLiqRatio() {
    const p = S.proto || {};
    if (!p.ammHac || !p.ammDs) return;
    const hz = TX.hacToZhu($('#liqHac').value.trim());   // HAC → zhu（BigInt 字符串）
    if (hz == null) return;
    let a, b, c;
    try {
      a = BigInt(hz); b = BigInt(p.ammDs); c = BigInt(p.ammHac);
    } catch (e) { return; }
    if (c === 0n || a === 0n) return;
    // ⚠ 两处都不能用 Number：
    //   ① hacds 是 decimal=0，必须写**纯整数**。旧代码 `.toFixed(8)` 产出
    //      "33183372.00000000"，而提交时 displayToAtoms 只收 /^\d+$/ → 返回 null → 构建失败。
    //   ② h × ammDs 会轻易超过 Number.MAX_SAFE_INTEGER（ammDs 上限 5.9e15，
    //      乘个 2 就到 1.2e16），Number 乘法会丢低位，算出的 hacds 数量不准，
    //      轻则配比偏差、重则 add_liquidity 因比例越界回退。
    //   下取整是有意的：偏差方向永远是"少做"，多出来的余额留在钱包里。
    $('#liqDs').value = (a * b / c).toString();
  }

  async function doAddLiq() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const h = $('#liqHac').value.trim();
    const d = $('#liqDs').value.trim();
    if (!h || !d) return log(t('err.needBothSides'), 'warn');
    S.busy = true;
    try {
      const dl = await TX.deadline();
      const minShare = $('#liqMinShare').value.trim() || '0';
      log(t('log.buildingAddLiq'));
      const res = await TX.addLiquidity(S.addr, TX.hacToZhu(h), TX.displayToAtoms(d), minShare, dl);
      await sendTx(res, t('act.addLiq'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  // C-4：remove_liquidity 单笔会撞主网 resource 上限（6,102 > 6,100）。
  // resource_limit_byte=56 是主网参数，独立于 gas_max，调高 gas 绕不过；
  // 合约不可升级，所以这里拆成两笔：先 lp_harvest 结算奖励，再撤池。
  //
  // 顺序不能反：lp_settle 用**撤池前**的 lpt 计算收益，先撤池会按减少后的
  // 份额结算，用户少拿奖励。
  //
  // sendTx 的 autosubmit 只等签名+广播（拿到 hash 即返回），不等打包，
  // 所以两笔可以连续发；第一笔失败时不发第二笔。
  async function doRmLiq() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const s = $('#rmShare').value.trim();
    if (!s || s === '0') return log(t('err.needShare'), 'warn');
    S.busy = true;
    try {
      const dl = await TX.deadline();
      const minHac = TX.hacToZhu($('#rmMinHac').value || '0');
      const minDs = TX.displayToAtoms($('#rmMinDs').value || '0');

      // 第 1 步：结算 LP 奖励
      log(t('log.rmStep1'));
      const h = await TX.harvest(S.addr);
      await sendTx(h, t('act.settleLp'));

      // 第 2 步：撤池
      log(t('log.rmStep2'));
      const res = await TX.removeLiquidity(S.addr, s, minHac, minDs, dl);
      await sendTx(res, t('act.rmLiq'));
    } catch (e) {
      // 区分是哪一步失败：第 1 步已成功时资金无损失，只是没撤成
      log(errMsg(e), 'err');
      log(t('log.rmHint'), 'warn');
    } finally { S.busy = false; }
  }

  async function doHarvest() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    S.busy = true;
    try {
      log(t('log.buildingHarvest'));
      const res = await TX.harvest(S.addr);
      await sendTx(res, t('act.harvest'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  /* ---------- 借贷 ---------- */

  /**
   * 价格熔断提示（2026-12-12）。
   *
   * ref_paused = 1 表示现货价偏离平滑价超过 ±20%，新增借款暂停。
   * 原来点「借款」只返回错误码 51，界面上什么提示都没有 ——
   * 用户只会觉得「按钮坏了」。这里把原因和两个价格都摆出来。
   *
   * 注意：熔断**只停借款**，清算和估值照常。文案里要写清楚，
   * 否则用户会误以为仓位不安全。
   */
  function renderLoanPaused(p) {
    const el = $('#loanPaused');
    if (!el) return;
    // 内容只来自本文件的常量与数值，不含用户输入；仍统一转义一次
    const safe = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    if (!p || !p.refPaused) {
      el.classList.add('hidden');
      return;
    }
    // 平滑价与现货都是 PRICE_SCALE(=1e8) 口径的 zhu-per-atom
    const ref = Number(p.refPrice) / 1e8;
    const spot = (Number(p.ammHac) > 0 && Number(p.ammDs) > 0)
      ? (Number(p.ammHac) / Number(p.ammDs))
      : 0;
    /* ⚠ 分两种情况（2026-12-12）。
       熔断状态由链上 ref:paused 决定，而它只在有人调用
       loan_borrow / loan_liquidate / loan_add_collateral 时
       经 ref_refresh() 重新判断 —— 没有后台定时器，期间不会自动清零。

       所以会出现两种完全不同的情形：
         A. 偏离仍在 ±20% 外 → 真的借不了
         B. 偏离已回到带内，但标志残留 → 点一下「借款」就会解除，实际能借
       原来两种情况都写「超过 20% 阈值」，在 B 情形下自相矛盾，
       用户会以为按钮坏了。 */
    const dev = Math.abs(spot / ref - 1) * 100;
    const inBand = dev <= 20;
    const body = t(inBand ? 'loanPaused.stale' : 'loanPaused.active')
      .replace('{spot}', spot.toPrecision(5))
      .replace('{ref}', ref.toPrecision(5))
      .replace('{dev}', (spot < ref ? '-' : '+') + dev.toFixed(1) + '%');
    el.classList.toggle('info', inBand);
    el.classList.toggle('warn', !inBand);
    el.innerHTML = `<b>${safe(t(inBand ? 'loanPaused.staleTitle' : 'loanPaused.title'))}</b><br>${safe(body)}`;
    el.classList.remove('hidden');
  }

  async function doBorrow() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const a = $('#borrowAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('err.needBorrowAmt'), 'warn');
    S.busy = true;
    try {
      log(t('log.buildingBorrow'));
      const res = await TX.borrow(S.addr, TX.hacToZhu(a));
      await sendTx(res, t('act.borrow'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  async function doRepay() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const a = $('#repayAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('err.needRepayAmt'), 'warn');
    S.busy = true;
    try {
      /* ⚠ 还款扣的是**合约内 HAC 积分**，不是钱包余额（2026-12-12）。
         合约里：
             var bal = self.ld_bal(main, 0)        // bal:hac 积分
             if bal < pay_nom { return 11 }
         而网页版的构建服务只生成单个 loan_repay 调用，不会自动补前置的
         TransferHacTo —— 所以合约积分为 0 时点还款，交易必然失败，
         用户只会看到一个干巴巴的错误码 11。

         这里先查一次积分，不够就明确提示去「资金」页充值。 */
      const need = TX.hacToZhu(a);
      let balHac = 0n;
      try {
        const v = await API.callView('balance_hac', S.addr + ':address', S.addr);
        if (v != null) balHac = BigInt(String(v));
      } catch (e) { /* 查不到就放行，交给链上报错 */ }

      if (balHac > 0n && balHac < BigInt(need)) {
        const short = Number(need - balHac) / 1e8;
        return log(
          t('err.repayNeedDeposit')
            .replace('{have}', API.fmt(Number(balHac) / 1e8, 4))
            .replace('{need}', API.fmt(Number(need) / 1e8, 4))
            .replace('{short}', API.fmt(short, 4)),
          'warn');
      }
      if (balHac === 0n) {
        return log(t('err.repayNoPoints'), 'warn');
      }

      log(t('log.buildingRepay'));
      const res = await TX.repay(S.addr, need);
      await sendTx(res, t('act.repay'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  async function doCollateral() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const a = $('#collAmt').value.trim();
    if (!a || Number(a) <= 0) return log(t('err.needCollAmt'), 'warn');
    S.busy = true;
    try {
      log(t('log.buildingColl'));
      const res = await TX.addCollateral(S.addr, TX.displayToAtoms(a));
      await sendTx(res, t('act.addColl'));
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  /* ---------- HACD ---------- */

  /* ---------- 存入：HACD → hacds（多选，一次交易最多 200 颗） ---------- */

  // 已勾选的钻石名
  S.mintPicked = [];

  // 载入用户自己持有的 HACD
  //
  // ⚠ 光有名字画不出钻石图、也算不了分（评分需要 visual_gene + number）。
  //   所以拿到名字列表后必须再查一次详情。
  async function loadMyHacd() {
    if (!(await ensureConnected())) return;
    try {
      const ov = await API.balance(S.addr);
      S.overview = ov;
      const names = ov.diamonds || [];
      if (!names.length) {
        S.myHacd = [];
        renderMyHacd();
        log(t('log.loadedHacd', 0), 'ok');
        return;
      }
      log(t('log.loadingHacdDetail', { n: names.length }));
      const details = await API.diamondDetails(names);
      // 详情可能缺项（节点查不到某颗），用名字兜底保证列表完整
      const byName = new Map((details || []).map(d => [d.name, d]));
      S.myHacd = names.map(n => byName.get(n) || { name: n, number: 0, visual_gene: '' });
      renderMyHacd();
      log(t('log.loadedHacd', names.length), 'ok');
    } catch (e) {
      log(t('log.loadFail') + errMsg(e), 'err');
    }
  }

  /**
   * 渲染「我的钻石」列表。
   *
   * 2026-11-11：从纯文字按钮改为带 SVG 的卡片，并加筛选/排序
   * （移植自 PC 钱包 wallet-app/renderer/app.js 的 renderHacdPanel）。
   *
   * 评分用 DiamondScore 本地算，不请求网络 —— 与合约的 5 维算法一致。
   */
  // HACD 网格的来源：'mine' = 我的钻石，'pool' = 合约池
  S.hacdSrc = S.hacdSrc || 'mine';

  function renderMyHacd() {
    const grid = $('#myHacdGrid');
    const filter = $('#hacdFilter');
    const list = S.myHacd || [];

    if (!list.length) {
      if (filter) filter.innerHTML = '';
      grid.innerHTML = '<div class="dim" style="font-size:13px;grid-column:1/-1">'
        + window.I18N.t('app.noHacd') + '</div>';
      updateMintSelection();
      return;
    }

    // 常规为名字数组；若已是对象数组（含 visual_gene/number）直接用
    const items = list.map(x => typeof x === 'string'
      ? window.HacdUI.enrich({ name: x, number: 0, visual_gene: '' })
      : window.HacdUI.enrich(x));

    // 筛选栏
    if (filter) {
      filter.innerHTML = window.HacdUI.buildFilterBar(items, renderMyHacd);
      window.HacdUI.wireFilterBar(filter, renderMyHacd);
    }

    const shown = window.HacdUI.applyFilter(items);
    grid.innerHTML = shown.map(i =>
      window.HacdUI.cardHtml(i, S.mintPicked.includes(i.name))).join('');
    if (!shown.length) {
      grid.innerHTML = '<div class="dim" style="font-size:13px;grid-column:1/-1">没有符合筛选条件的钻石</div>';
    }

    // 点击分派（方案 B，与 PC 钱包一致）：
    //   右上角圆点 → 只切换勾选
    //   其它区域   → 只弹详情，不改勾选
    grid.querySelectorAll('.hacd-card').forEach(el => {
      el.addEventListener('click', ev => {
        const n = el.dataset.name;
        const item = items.find(x => x.name === n);

        if (ev.target.closest('[data-check]')) {
          const k = S.mintPicked.indexOf(n);
          if (k >= 0) S.mintPicked.splice(k, 1); else S.mintPicked.push(n);
          renderMyHacd();
          return;
        }
        if (item) window.HacdUI.showDetail(item);
      });
    });
    updateMintSelection();
  }

  // 选区变化 → 更新计数与预估
  async function updateMintSelection() {
    const n = S.mintPicked.length;
    $('#mintCount').textContent = n;
    // 超过 200 颗时明确标红，别等点了按钮才报错
    const over = n > MINT_MAX;
    $('#mintSelCount').textContent = n
      ? window.I18N.t(over ? 'app.selOver' : 'app.selCount')
          .replace('{n}', n).replace('{max}', MINT_MAX)
      : window.I18N.t('app.selNone');
    $('#mintSelCount').className = 'tag' + (over ? ' red' : n ? ' blue' : '');

    if (!n) { $('#mintTotalEst').textContent = '—'; return; }

    // 估算总分：逐个查评分后累加
    $('#mintTotalEst').textContent = '…';
    try {
      // 上限 200，且并发别一次打满 —— 分 8 个一批，避免瞬间 200 个请求
      const picked = S.mintPicked.slice(0, MINT_MAX);
      const details = [];
      for (let i = 0; i < picked.length; i += 8) {
        details.push(...await Promise.all(picked.slice(i, i + 8).map(fetchDiamondDetail)));
      }
      // ⚠ 分数 ≠ hacds 数量（2026-11-12 审计 C-H2）。
      //   合约按 `score × SCORE_SCALE(1e8)` 铸币：3.55 分 → 3.55 亿个 hacds。
      //   原来把分数之和直接标成 "hacds"，显示 "3 hacds"，实际铸 3e8 —— 差 1e8 倍。
      //   这里把分数与铸币量**分开显示**，避免用户拿错数量去判断。
      //
      // ⚠ 2026-12-20 修：接口返回的对象里**没有 score 字段**
      //   （只有 name/number/visual_gene），原代码读 d.score 恒为 undefined → 0，
      //   于是已选 3 颗显示「0.00 分 → 0 hacds」。
      //   改成与卡片/PC 端同源：用 DiamondScore.analyse 本地现算。
      let scoreSum = 0, ok = true;
      for (const d of details) {
        if (!d) { ok = false; continue; }
        const r = (window.DiamondScore && d.visual_gene)
          ? window.DiamondScore.analyse(d.name, d.number, d.visual_gene)
          : null;
        if (r && r.score != null) scoreSum += Number(r.score);
        else ok = false;   // 基因缺失：不编一个 0 分出来
      }
      const minted = Math.floor(scoreSum * 100000000);   // SCORE_SCALE = 1e8
      const txt = scoreSum.toFixed(2) + ' 分 → ' + minted.toLocaleString('en-US') + ' hacds';
      $('#mintTotalEst').textContent = ok ? txt : txt + ' ' + t('app.partialUnknown');
    } catch (e) {
      $('#mintTotalEst').textContent = '—';
    }
  }

  async function fetchDiamondDetail(name) {
    try {
      const base = CFG.useLocal ? CFG.localNode : CFG.apiBase;
      const r = await fetch(base + '/api/diamond/details', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names: [name] }),
      }).then(x => x.json());
      return (r.list || [])[0] || null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 存入（HACD → hacds）。
   *
   * 2026-11-11：合约升到 v1.3.0 的 calc 内核后，`PayableHACD` 一次最多收 200 颗，
   * 所以不再拆成 N 笔 —— **一次交易打包全部选中的名字**，只签一次。
   *
   * 实现方式：纯转账 `hacd-to` 打到合约地址，链上触发 PayableHACD 钩子记账。
   * 不是合约调用（合约没有 mint 这个 external 函数）。
   */
  async function doMint() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    let names = S.mintPicked.slice();
    if (!names.length) return log(window.I18N.t('app.pickFirst'), 'warn');

    // 合约硬上限 200 颗；超出的留在已选里，提示用户分批
    if (names.length > MINT_MAX) {
      const rest = names.length - MINT_MAX;
      names = names.slice(0, MINT_MAX);
      log(t('log.mintOverflow', MINT_MAX, rest), 'warn');
    }

    S.busy = true;
    const btn = $('#btnMint');
    btn.disabled = true;
    btn.textContent = t('app.minting', names.length, names.length);

    try {
      log(t('log.mintStart', names.length));
      const res = await TX.transfer('hacd-to', {
        main: S.addr,
        to: CFG.contract,
        names: names.join(','),
      });
      await sendTx(res, t('act.mint') + ' ×' + names.length);
      // 成功的从已选移除
      names.forEach(n => {
        const k = S.mintPicked.indexOf(n);
        if (k >= 0) S.mintPicked.splice(k, 1);
      });
      log(t('log.mintDone', names.length), 'ok');
      renderMyHacd();
      setTimeout(() => { loadMyHacd(); refreshAll(); }, 4000);
    } catch (e) {
      log(t('log.failed') + errMsg(e), 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = window.I18N.t('app.mintBtn');
      S.busy = false;
    }
  }

  /* ---------- 赎回：hacds → HACD ---------- */
  /* ---------- 赎回：hacds → HACD ---------- */

  function updateRedeemCost() {
    const name = ($('#redeemName').value || '').trim().toUpperCase();
    const el = $('#redeemCost');
    if (!/^[A-Z]{6}$/.test(name)) { el.textContent = '—'; return; }
    // #2000 赎回无手续费；#4000 有 0.5% + 挑钻石溢价
    // 这里显示基础估计，实际以合约为准
    el.textContent = '≈ 20 hacds';
  }

  /**
   * 渲染合约池里的钻石（右侧赎回卡）。
   *
   * 与左侧「我的钻石」用同一套卡片（带 SVG + 分数），
   * 点击 = 填入赎回名字 + 弹窗看详情。
   */
  function renderPool() {
    const grid = $('#poolHacdGrid');
    const filter = $('#poolFilter');
    const list = S.poolDetail || [];
    if (!grid) return;
    if (!list.length) {
      if (filter) filter.innerHTML = '';
      grid.innerHTML = '<div class="dim" style="font-size:13px;grid-column:1/-1">'
        + window.I18N.t('app.poolEmpty') + '</div>';
      return;
    }
    const items = list.map(x => typeof x === 'string'
      ? window.HacdUI.enrich({ name: x, number: 0, visual_gene: '' })
      : window.HacdUI.enrich(x));

    // 筛选栏（2026-12-17）：与「我的钻石」同一套维度，状态独立（key='pool'）
    if (filter) {
      filter.innerHTML = window.HacdUI.buildFilterBar(items, renderPool, 'pool');
      window.HacdUI.wireFilterBar(filter, renderPool, 'pool');
    }

    const shown = window.HacdUI.applyFilter(items, 'pool');
    if (!shown.length) {
      grid.innerHTML = '<div class="dim" style="font-size:13px;grid-column:1/-1">'
        + window.I18N.t('hacd.noMatch') + '</div>';
      return;
    }
    grid.innerHTML = shown.map(i => window.HacdUI.cardHtml(i, false, false)).join('');
    grid.querySelectorAll('.hacd-card').forEach(el => {
      el.addEventListener('click', () => {
        const n = el.dataset.name;
        $('#redeemName').value = n;
        const item = items.find(x => x.name === n);
        if (item) window.HacdUI.showDetail(item);
      });
    });
  }

  async function loadPool() {
    try {
      log(t('log.loadingPool'));
      const names = await API.poolHacd();
      S.pool = names;
      if (!names.length) {
        S.poolDetail = [];
        renderPool();
        log(t('log.poolCount', 0), 'ok');
        return;
      }
      // 与「我的钻石」一样：光有名字画不出图，必须补详情
      const details = await API.diamondDetails(names);
      const byName = new Map((details || []).map(d => [d.name, d]));
      /* 拿不到详情的钻石标 missing，渲染时显示「数据缺失」而不是画个空图。
         常见原因不是网络问题，而是名字非法（Hacash 只有 16 个合法字母）。 */
      S.poolDetail = names.map(n => byName.get(n) || { name: n, number: 0, visual_gene: '', missing: true });
      renderPool();
      log(t('log.poolCount', names.length), 'ok');
    } catch (e) {
      log(t('log.loadFail') + errMsg(e), 'err');
    }
  }

  async function doRedeem() {
    if (S.busy) return;
    if (!(await ensureConnected())) return;
    const name = ($('#redeemName').value || '').trim().toUpperCase();
    if (!/^[A-Z]{6}$/.test(name)) return log(t('err.badDiamondName'), 'warn');
    S.busy = true;
    try {
      log(t('log.buildingRedeem'));
      const res = await TX.redeemHacd(S.addr, name);
      // E-1：同 doMint —— 官网的 redeemHacd 返回 {ok:false}，必须自己接住。
      if (res && res.ok === false) {
        log(res.error || t('err.unsupported'), 'warn');
        return;
      }
      await sendTx(res, t('act.redeem') + ' ' + name);
    } catch (e) {
      log(errMsg(e), 'err');
    } finally { S.busy = false; }
  }

  /**
   * 签名前确认框（2026-11-15 审计 H-5）。
   *
   * 用原生 confirm() 而不是自绘弹窗：签名前的确认必须**同步阻塞**，
   * 自绘异步弹窗一旦被绕过（比如脚本注入点直接调 sendTx）就形同虚设。
   * 原生 confirm 由浏览器保证阻塞主线程。
   */
  function confirmDialog(title, body) {
    return Promise.resolve(window.confirm(title + '\n\n' + body));
  }

  /* ---------- 发送 ---------- */

  async function sendTx(res, label, extra) {
    // ⚠ 2026-11-15 审计 H-5：签名前**必须**让用户看到这笔交易要做什么。
    //
    //   原流程：build → 直接 signTx(autosubmit:true) → 进内存池。
    //   用户从未看到任何"这笔交易做什么"的信息，等于盲签。
    //
    //   现在：若服务端返回了 description（结构化摘要），先展示并要用户确认；
    //   没有 description 时至少显示 label 与 txbody 前 32 字符。
    const desc = (res && res.description) || null;
    let summary;
    if (desc && desc.summary) {
      summary = desc.summary;
    } else {
      summary = (label || '') + '\n\n交易体（前 32 字符）：' +
        String((res && res.txbody) || '').slice(0, 32) + '…';
    }
    if (!(await confirmDialog(t('log.confirmSign') || '确认签名并广播这笔交易？', summary))) {
      log(t('log.signCancelled') || '已取消签名', 'warn');
      const e = new Error('user_cancelled');
      e.code = 'user_cancelled';
      throw e;
    }

    log(t('log.signing'));
    const opts = Object.assign({ autosubmit: true }, extra || {});
    try {
      const r = await W.signTx(res.txbody, opts);
      const hash = r.hash || r.hash_with_fee || '';
      log('✓ ' + label + ' ' + t('log.succeeded') + API.shortAddr(hash), 'ok');
      if (r.description && r.description.length) {
        r.description.forEach(d => log('  ' + d));
      }
      setTimeout(refreshAll, 3000);
      setTimeout(refreshAll, 12000);
    } catch (e) {
      if (e.code === 'submit_failed') {
        log(t('log.signedBroadcastFail') + e.message, 'err');
        log(t('log.retryBroadcast') + String(e.body || '').slice(0, 40) + '…', 'warn');
      } else {
        log(label + ' ' + t('log.failed') + errMsg(e), 'err');
      }
      throw e;
    }
  }

  /* ===================== 资金页 ===================== */

  /**
   * 四种充提。都通过 TX.transfer 走原生动作：
   *   hac-in   → hac-to         （我 → 合约，触发 PayableHAC）
   *   hac-out  → hac-from-to    （合约 → 我，触发 PermitHAC）
   *   ds-in    → asset-to       （我 → 合约，触发 PayableAsset）
   *   ds-out   → asset-from-to  （合约 → 我，触发 PermitAsset）
   */
  async function runFund(kind) {
    if (!(await ensureConnected())) return;
    if (S.busy) return;

    const cfg = {
      'hac-in':  { input: '#fundHacIn',  sub: 'hac-to',        label: t('fund.doHacIn'),  unit: 'hac' },
      'hac-out': { input: '#fundHacOut', sub: 'hac-from-to',   label: t('fund.doHacOut'), unit: 'hac' },
      'ds-in':   { input: '#fundDsIn',   sub: 'asset-to',      label: t('fund.doDsIn'),   unit: 'atoms' },
      'ds-out':  { input: '#fundDsOut',  sub: 'asset-from-to', label: t('fund.doDsOut'),  unit: 'atoms' },
    }[kind];
    if (!cfg) return;

    const raw = ($(cfg.input) && $(cfg.input).value || '').trim();
    if (!raw || Number(raw) <= 0) return log(t('fund.needAmt'), 'warn');

    S.busy = true;
    try {
      log(t('fund.building'));
      const req = { main: S.addr, to: kind.endsWith('-in') ? CFG.contract : S.addr };
      // from-to 形态需要显式 from = 合约
      if (cfg.sub.endsWith('from-to')) req.from = CFG.contract;
      if (cfg.unit === 'hac') req.hac = raw;
      else { req.serial = '4000'; req.atoms = String(Math.floor(Number(raw))); }

      const res = await TX.transfer(cfg.sub, req);
      await sendTx(res, cfg.label);
      // 交易进 mempool 后余额会变（出块前是待确认状态）。
      // 延迟刷新一次，让「合约内余额」不用手动刷新也能跟上。
      setTimeout(() => { refreshAll().catch(() => {}); }, 3000);
    } catch (e) {
      log(t('fund.fail') + errMsg(e), 'err');
    } finally {
      S.busy = false;
    }
  }

  /* ===================== 转账页 ===================== */

  /**
   * 三种转账。
   *   hac  → hac-to       （我 → 他人，不碰合约）
   *   ds   → asset-from-to（我 → 他人，from = 我自己）
   *   hacd → hacd-to      （我 → 他人）
   */
  async function runXfer(kind) {
    if (!(await ensureConnected())) return;
    if (S.busy) return;

    let sub, req, label;
    if (kind === 'hac') {
      const to = ($('#xferHacTo') && $('#xferHacTo').value || '').trim();
      const amt = ($('#xferHacAmt') && $('#xferHacAmt').value || '').trim();
      if (!to) return log(t('xfer.needAddr'), 'warn');
      if (!amt || Number(amt) <= 0) return log(t('fund.needAmt'), 'warn');
      sub = 'hac-to'; req = { main: S.addr, to, hac: amt }; label = t('xfer.doHac');

    } else if (kind === 'ds') {
      const to = ($('#xferDsTo') && $('#xferDsTo').value || '').trim();
      const amt = ($('#xferDsAmt') && $('#xferDsAmt').value || '').trim();
      if (!to) return log(t('xfer.needAddr'), 'warn');
      if (!amt || Number(amt) <= 0) return log(t('fund.needAmt'), 'warn');
      // 我 → 他人：用 asset-to（发送方隐含为交易主地址），不需要 from
      sub = 'asset-to';
      req = { main: S.addr, to, serial: '4000', atoms: String(Math.floor(Number(amt))) };
      label = t('xfer.doDs');

    } else if (kind === 'other') {
      // 其它资产转账：serial 是纯数字（UI 别处显示为 #2000，这里容错剥离 #）
      const serial = ($('#xferOtherSerial') && $('#xferOtherSerial').value || '').trim().replace(/^#/, '');
      const atoms = ($('#xferOtherAtoms') && $('#xferOtherAtoms').value || '').trim();
      const to = ($('#xferOtherTo') && $('#xferOtherTo').value || '').trim();
      if (!to) return log(t('xfer.needAddr'), 'warn');
      if (!atoms || Number(atoms) <= 0) return log(t('fund.needAmt'), 'warn');
      if (!/^\d+$/.test(serial)) return log(t('xfer.needSerial'), 'warn');
      sub = 'asset-to';
      req = { main: S.addr, to, serial, atoms: String(Math.floor(Number(atoms))) };
      label = t('xfer.doOther');

    } else {
      const names = ($('#xferHacdNames') && $('#xferHacdNames').value || '')
        .split(/[\s,]+/).map(x => x.trim().toUpperCase()).filter(Boolean);
      const to = ($('#xferHacdTo') && $('#xferHacdTo').value || '').trim();
      if (!names.length) return log(t('xfer.needNames'), 'warn');
      if (!to) return log(t('xfer.needAddr'), 'warn');
      sub = 'hacd-to';
      req = { main: S.addr, to, names: names.join(',') };
      label = t('xfer.doHacd');
    }

    S.busy = true;
    try {
      log(t('xfer.building'));
      const res = await TX.transfer(sub, req);
      await sendTx(res, label);
    } catch (e) {
      log(t('xfer.fail') + errMsg(e), 'err');
    } finally {
      S.busy = false;
    }
  }

  /* ===================== 工具页 ===================== */

  /** 18 个常用只读视图，点一下把结果打到底部日志 */
  function renderQueryGrid() {
    const grid = $('#queryGrid');
    if (!grid || grid.dataset.built === '1') return;
    grid.dataset.built = '1';

    const items = [
      ['pool_price', '池价'], ['amm_reserves', '池 HAC'], ['amm_reserve_ds', '池 hacds'],
      ['lp_total', 'LP 总量'], ['utilization', '利用率'], ['total_debt', '总债务'],
      ['providers_total', 'HAC 提供者'], ['net_claims', '净债权'], ['reserve_hac', '储备'],
      ['deficit_hac', '赤字'], ['hacd_count', 'HACD 颗数'], ['hacd_score_total', 'HACD 总分'],
      ['hacd_avg_score', 'HACD 均分'], ['hacd_coverage', 'HACD 覆盖率'],
      ['hcut', 'hcut'], ['lcut', 'lcut'], ['borrow_paused', '借款暂停'], ['ref_price_of', '参考价'],
    ];
    grid.innerHTML = items.map(([fn, label]) =>
      `<button class="btn btn-ghost" data-q="${fn}" style="font-size:12px">${label}</button>`).join('');

    grid.querySelectorAll('[data-q]').forEach(b => {
      b.onclick = async () => {
        const fn = b.dataset.q;
        try {
          const v = await API.callView(fn);
          b.title = String(v);
          log(`${fn} = ${v}`, 'ok');
        } catch (e) {
          log(fn + errMsg(e), 'err');
        }
      };
    });
  }

  /**
   * 续租批次的剩余租期标签。
   *
   * health 来自索引器估算（授予租期 − 距上次续租），链上查不到精确值：
   *   known=true  → 显示「剩余 N 天」并按余量上色
   *   known=false → 显示「租期未知」，**不要**显示成健康
   */
  function rentHealthLabel(h) {
    if (!h) return '';
    const dim = ' style="color:var(--text-faint)"';
    const warn = ' style="color:var(--warn,#d08770)"';
    const bad = ' style="color:var(--danger,#bf616a)"';
    if (!h.known) {
      return `<span${dim}> · 租期未知</span>`;
    }
    const d = Number(h.remain_days);
    if (!isFinite(d)) return '';
    let st = dim;
    if (d <= 0) st = bad;
    else if (d <= 30) st = warn;
    const txt = d <= 0
      ? ` · 已过期 ${Math.abs(d).toFixed(0)} 天`
      : ` · 剩余约 ${d.toFixed(0)} 天`;
    return `<span${st}>${txt}</span>`;
  }

  /** 从索引器取续租批次 */
  let _rentBatches = [];
  async function loadRentBatches() {
    const hint = $('#rentHint');
    if (!hint) return;
    // ⚠ 索引器地址在 CFG（window.HACDS_CONFIG）里，不在 S 里。
    //   原来写 S.cfg.indexer —— S 没有 cfg 字段，点「续租」必抛 TypeError（审计 C-M6）。
    if (!CFG.indexer) { hint.textContent = t('tools.rentNoIdx'); return; }
    hint.textContent = t('tools.rentLoading');
    try {
      const r = await fetch(CFG.indexer.replace(/\/$/, '') + '/rent_batches?max=10')
        .then(x => x.json());
      const all = r.batches || [];
      // ⚠ 只列出「剩余租期 ≤ RENT_HEALTHY_DAYS 天」的批次。
      //   链上查不到精确 live 值，索引器用「授予租期 − 距上次续租」估算，
      //   返回 b.health = { known, remain_days, grant_days, elapsed_days }。
      //   · known=false（keeper 没跑过 / 新键无记录）→ **仍然列出**，
      //     因为"不知道"不等于"安全"，静默隐藏会让用户错过真正过期的键。
      //   · known=true 且 remain_days > 阈值 → 健康，隐藏。
      const RENT_HEALTHY_DAYS = 100;
      _rentBatches = all.filter(b => {
        const h = b.health || {};
        if (!h.known) return true;                       // 未知 → 列出
        return (h.remain_days == null) || (h.remain_days <= RENT_HEALTHY_DAYS);
      });

      const list = $('#rentList');
      if (!_rentBatches.length) {
        list.innerHTML = `<div class="dim" style="font-size:13px">${t('tools.rentEmpty')}</div>`;
        hint.textContent = all.length
          ? t('tools.rentAllHealthy', { days: RENT_HEALTHY_DAYS })
          : '';
        $('#btnRentDo').disabled = true;
        return;
      }
      list.innerHTML = _rentBatches.map((b, i) =>
        // ⚠ 2026-11-15 审计 H-3：b.klen / b.count 来自**索引器响应**（外部数据），
        //   原实现裸拼 innerHTML —— 索引器被攻破或被中间人篡改时直接 XSS。
        //   这是要用户签名的站点，XSS 的代价就是丢币。
        `<div class="info-row"><span>#${i + 1}</span><span class="mono">klen=${esc(String(b.klen))} · ${esc(String(b.count))} ${esc(t('tools.rentKeys'))}${rentHealthLabel(b.health)}</span></div>`).join('');
      hint.textContent = t('tools.rentReady', { n: _rentBatches.length });
      $('#btnRentDo').disabled = false;
    } catch (e) {
      hint.textContent = t('tools.rentFail') + (e.message || e);
    }
  }

  /** 逐批构建续租交易（合约单笔上限 10 键） */
  async function doRent() {
    if (!(await ensureConnected())) return;
    if (!_rentBatches.length) return;
    const b = _rentBatches[0];
    try {
      log(t('tools.rentBuilding'));
      const params = `${b.blob}:bytes,${b.klen}:u128,300:u128`;
      const res = await TX.build('rent_keys', [{ v: b.blob, t: 'bytes' }, { v: b.klen, t: 'u128' }, { v: 300, t: 'u128' }], S.addr, {});
      await sendTx(res, t('tools.rentDo'));
      _rentBatches.shift();
      if (!_rentBatches.length) {
        $('#btnRentDo').disabled = true;
        $('#rentHint').textContent = t('tools.rentDone');
      } else {
        $('#rentHint').textContent = t('tools.rentRemain', { n: _rentBatches.length });
      }
    } catch (e) {
      log(t('tools.rentFail') + errMsg(e), 'err');
    }
  }

})();
