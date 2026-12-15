/* ==========================================================================
   hacds.com — 交易历史（2026-12-12）
   --------------------------------------------------------------------------
   数据来自索引器的 /txlist（经 api.hacds.com Worker 转发，解决 CORS）。

   与 PC 钱包的对齐点：
     · 分类（swap-buy / swap-sell / lp-add / hacd-in / hac-in …）与 PC 完全一致，
       因为两边读的是同一套索引器字段。
     · 金额按资产精度显示：hacds 整数、HAC 8 位小数（走 API.fmtDs / fmtHac）。
     · 运维类记录（rent / rent-other）不展示 —— 那是 keeper 的续租动作，
       不是用户的资金动作，而且数量极大。

   分页：每页 10 条，与 PC 钱包一致。
   ========================================================================== */
(function () {
  'use strict';

  const API = window.HacdsAPI;
  const CFG = window.HACDS_CONFIG;
  const t = (k, ...a) => {
    let s = (window.I18N && window.I18N.t(k)) || k;
    a.forEach((v, i) => { s = s.replace('{' + i + '}', v); });
    return s;
  };
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const PAGE_SIZE = 10;
  const pageState = {};          // pageKey → 当前页（0 起）

  /* 分类 → 图标 / 文案 / 方向色。与 PC 钱包的 TX_META 保持一致。 */
  const META = {
    'hac-in':      { key: 'tx.hacIn',      icon: '↓', cls: 'in'   },
    'hac-out':     { key: 'tx.hacOut',     icon: '↑', cls: 'out'  },
    'hac-recv':    { key: 'tx.hacRecv',    icon: '↓', cls: 'in'   },
    'hac-send':    { key: 'tx.hacSend',    icon: '→', cls: 'out'  },
    'ds-in':       { key: 'tx.dsIn',       icon: '←', cls: 'in'   },
    'ds-out':      { key: 'tx.dsOut',      icon: '→', cls: 'out'  },
    'share-in':    { key: 'tx.shareIn',    icon: '←', cls: 'in'   },
    'share-out':   { key: 'tx.shareOut',   icon: '→', cls: 'out'  },
    'swap':        { key: 'tx.swap',       icon: '⇄', cls: 'swap' },
    'swap-buy':    { key: 'tx.swapBuy',    icon: '⇄', cls: 'swap' },
    'swap-sell':   { key: 'tx.swapSell',   icon: '⇄', cls: 'swap' },
    'lp-add':      { key: 'tx.lpAdd',      icon: '＋', cls: 'out' },
    'lp-remove':   { key: 'tx.lpRemove',   icon: '－', cls: 'in'  },
    'lp-claim':    { key: 'tx.lpClaim',    icon: '★', cls: 'in'  },
    'hacd-in':     { key: 'tx.hacdIn',     icon: '◆', cls: 'out' },
    'hacd-out':    { key: 'tx.hacdOut',    icon: '◆', cls: 'in'  },
    'hacd-recv':   { key: 'tx.hacdRecv',   icon: '◆', cls: 'in'  },
    'hacd-send':   { key: 'tx.hacdSend',   icon: '◆', cls: 'out' },
    'loan':        { key: 'tx.loan',       icon: '¥', cls: 'in'  },
    'repay':       { key: 'tx.repay',      icon: '¥', cls: 'out' },
    'claim':       { key: 'tx.claim',      icon: '💰', cls: 'in' },
    'other':       { key: 'tx.other',      icon: '·', cls: ''    },
  };

  /* scope → 允许的分类。null = 全部（但仍排除运维类）。 */
  const SCOPE = {
    all:  null,
    swap: ['swap', 'swap-buy', 'swap-sell', 'lp-add', 'lp-remove', 'lp-claim'],
    hacd: ['hacd-in', 'hacd-out', 'hacd-recv', 'hacd-send'],
  };

  /* 运维类：keeper 的续租动作，不展示 */
  const OPS = ['rent', 'rent-other'];

  /* ---------- 格式化 ---------- */

  function fmtAmount(r) {
    if (r.amountOut != null && r.amountOut !== '') {
      return fmtOne(r.amount, r.unit, r.isZhu) + ' → ' + fmtOne(r.amountOut, r.unitOut, r.isZhu);
    }
    if (r.amount != null && r.amount !== '') return fmtOne(r.amount, r.unit, r.isZhu);
    return '';
  }

  function fmtOne(v, unit, isZhu) {
    const raw = String(v);
    if (unit === 'hacds') return API.fmtDs(raw) + ' hacds';
    if (unit === 'HAC') {
      // isZhu=1 表示这是 zhu 原始整数（合约调用的金额），需要 ÷1e8
      return (isZhu ? API.fmtHac(raw) : API.fmtHac(Number(raw) * 1e8)) + ' HAC';
    }
    if (unit === 'HACD') return raw + ' HACD';
    if (unit === '块') return raw + ' ' + unit;
    return raw + (unit ? ' ' + unit : '');
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts) * 1000);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /* ---------- 取数 ---------- */

  async function fetchList(opts) {
    const base = (CFG.apiBase || '').replace(/\/+$/, '');
    const q = new URLSearchParams();
    q.set('limit', String(opts.limit || 200));
    if (opts.kind) q.set('kind', opts.kind);
    if (opts.actor) q.set('actor', opts.actor);
    const r = await fetch(`${base}/api/txlist?${q}`).then(x => x.json());
    if (!r || r.ret !== 0 || !Array.isArray(r.list)) {
      throw new Error((r && r.err) || 'txlist_failed');
    }
    return r.list.map(x => ({
      hash: x.hash,
      height: x.height,
      ts: x.ts,
      kind: x.kind,
      fn: x.fn || '',
      amount: x.amount || '',
      unit: x.unit || '',
      amountOut: x.amount_out || '',
      unitOut: x.unit_out || '',
      isZhu: Number(x.is_zhu) === 1,
      names: Array.isArray(x.names) ? x.names : [],
      actor: x.actor || '',
      counterparty: x.counterparty || '',
    }));
  }

  /* ---------- 渲染 ---------- */

  /**
   * 把一个列表渲染进 host 容器。
   *
   * @param {Element} host
   * @param {object} opts { scope, actor, pageKey, limit }
   *   scope  : 'all' | 'swap' | 'hacd'
   *   actor  : 地址；传了才只看这个地址的记录。不传 = 公共流水。
   */
  async function render(host, opts) {
    if (!host) return;
    opts = opts || {};
    const scope = opts.scope || 'all';
    const allowed = SCOPE[scope];

    host.innerHTML = `<div class="muted">${esc(t('tx.loading'))}</div>`;

    let rows;
    try {
      rows = await fetchList({
        limit: opts.limit || 200,
        kind: allowed ? allowed.join(',') : '',
        actor: opts.actor || '',
      });
    } catch (e) {
      host.innerHTML = `<div class="muted">${esc(t('tx.loadFail'))}</div>`;
      return;
    }

    renderRows(host, rows, { scope, pageKey: opts.pageKey });
  }

  /**
   * 拿已经取好的行直接渲染（调用方需要复用同一份数据时用，
   * 比如交易页既要画列表又要算 24 小时汇总，不该拉两次）。
   */
  /* 记住每次渲染用的原始数据与参数（2026-12-16）。
     用途：切换语言时用同一份数据重绘，不必重新请求索引器。
     key 用 host 元素本身（WeakMap），避免给 DOM 挂属性。 */
  const lastRender = new WeakMap();

  /* 跟踪需要随语言切换重绘的宿主容器（2026-12-16）。
     用数组而不是 WeakSet，因为要遍历。 */
  const trackedHosts = [];

  function renderRows(host, rawRows, opts) {
    if (!host) return;
    opts = opts || {};
    const scope = opts.scope || 'all';
    const pageKey = opts.pageKey || (host.id || 'default');
    const allowed = SCOPE[scope];

    // 存下来供语言切换时重绘
    lastRender.set(host, { rows: rawRows, opts: { scope, pageKey } });
    if (!trackedHosts.includes(host)) trackedHosts.push(host);

    // 排除运维类（all 视图里仍然可能混进来）
    let rows = (rawRows || []).filter(r => !OPS.includes(r.kind));
    // 索引器返回按 ts 倒序，再按分类过滤一次（kind 参数已过滤，这里兜底）
    if (allowed) rows = rows.filter(r => allowed.includes(r.kind));

    if (!rows.length) {
      host.innerHTML = `<div class="muted">${esc(t('tx.empty'))}</div>`;
      clearPager(host, pageKey);
      return;
    }

    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    let page = pageState[pageKey] || 0;
    if (page >= totalPages) page = totalPages - 1;
    if (page < 0) page = 0;
    pageState[pageKey] = page;

    const paint = () => {
      const start = page * PAGE_SIZE;
      const slice = rows.slice(start, start + PAGE_SIZE);

      host.innerHTML = slice.map(r => {
        const m = META[r.kind] || META.other;
        const amt = fmtAmount(r);
        const names = (r.names || []).join(',');
        return `<div class="tx-row" data-hash="${esc(r.hash)}">
          <span class="tx-icon ${m.cls}">${m.icon}</span>
          <span class="tx-main">
            <span class="tx-title">${esc(t(m.key))}</span>
            ${names ? `<span class="tx-sub">${esc(names)}</span>` : ''}
            ${amt ? `<span class="tx-amt mono">${esc(amt)}</span>` : ''}
          </span>
          <span class="tx-side">
            <span class="tx-time">${esc(fmtTime(r.ts))}</span>
            <span class="tx-h">#${esc(r.height)}</span>
          </span>
        </div>`;
      }).join('');

      // 点行 → 打开区块浏览器（网页版没有本地详情，交给浏览器更可靠）
      host.querySelectorAll('[data-hash]').forEach(el => {
        el.onclick = () => {
          const h = el.dataset.hash;
          /* ⚠ 路径是 /tx/{hash}，不是 /transaction/{hash}（2026-12-12 修）。
             参考：https://explorer.hacash.org/tx/637af254... */
          if (h) window.open(`${CFG.links.explorer}/tx/${h}`, '_blank', 'noopener');
        };
      });

      // 翻页条：按 pageKey 唯一，先清旧再插新
      clearPager(host, pageKey);
      if (totalPages > 1 && host.parentElement) {
        const pager = document.createElement('div');
        pager.className = 'tx-pager';
        pager.dataset.pagerFor = pageKey;
        pager.innerHTML =
          `<button class="btn btn-ghost btn-sm" data-pg="prev"${page === 0 ? ' disabled' : ''}>‹ ${esc(t('tx.prev'))}</button>` +
          `<span class="tx-pager-info">${page + 1} / ${totalPages}` +
            `<span class="tx-pager-total">（${rows.length}）</span></span>` +
          `<button class="btn btn-ghost btn-sm" data-pg="next"${page >= totalPages - 1 ? ' disabled' : ''}>${esc(t('tx.next'))} ›</button>`;
        pager.querySelector('[data-pg="prev"]').onclick = () => {
          if (page > 0) { page--; pageState[pageKey] = page; paint(); }
        };
        pager.querySelector('[data-pg="next"]').onclick = () => {
          if (page < totalPages - 1) { page++; pageState[pageKey] = page; paint(); }
        };
        host.parentElement.appendChild(pager);
      }
    };

    paint();
  }

  function clearPager(host, pageKey) {
    if (!host || !host.parentElement) return;
    host.parentElement
      .querySelectorAll(`.tx-pager[data-pager-for="${pageKey}"]`)
      .forEach(el => el.remove());
  }

  /* ---------- 24 小时汇总（交易页用） ---------- */

  /**
   * 统计最近 24 小时的成交，写进 host 所在卡片里的 .tx-24h-slot。
   *
   * 口径：只算 swap（兑换），不含 lp-add / lp-remove —— 那是流动性增减，
   * 不是成交量。HAC 侧流量 = 买方向的投入 + 卖方向的产出。
   */
  function render24h(host, rows) {
    if (!host) return;
    const card = host.closest ? host.closest('.card') : null;
    const slot = card ? card.querySelector('.tx-24h-slot') : null;
    if (!slot) return;

    const since = Math.floor(Date.now() / 1000) - 24 * 3600;
    let hacVol = 0n, dsVol = 0n, count = 0;

    for (const r of rows) {
      if (!['swap', 'swap-buy', 'swap-sell'].includes(r.kind)) continue;
      if (Number(r.ts || 0) < since) continue;
      count++;
      try {
        if (r.kind === 'swap-buy') {
          hacVol += BigInt(r.amount || 0);                  // 投入 HAC (zhu)
          if (r.amountOut) dsVol += BigInt(r.amountOut);
        } else if (r.kind === 'swap-sell') {
          dsVol += BigInt(r.amount || 0);                   // 投入 hacds
          if (r.amountOut) hacVol += BigInt(r.amountOut);
        }
      } catch (e) { /* BigInt 解析失败就跳过 */ }
    }

    if (!count) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `<div class="tx-24h">` +
      `<span class="tx-24h-k">${esc(t('tx.vol24h'))}</span>` +
      `<span class="tx-24h-v mono">${esc(API.fmtHac(hacVol.toString(), 4))} HAC</span>` +
      `<span class="tx-24h-sep">/</span>` +
      `<span class="tx-24h-v mono">${esc(API.fmtDs(dsVol))} hacds</span>` +
      `<span class="tx-24h-n">${count} ${esc(t('tx.deals'))}</span>` +
      `</div>`;
  }

  /**
   * 语言切换后重绘所有已渲染过的列表（2026-12-16）。
   *
   * 为什么需要：app.js 的 langchange 处理器只重绘它自己管的元素，
   * 交易历史是 txhistory.js 独立渲染的，不在那份清单里 ——
   * 结果就是切到英文后，列表标题和分类还是中文。
   *
   * 这里用 renderRows 存下的数据重画，不重新请求索引器。
   */
  function relocalizeAll() {
    for (const host of trackedHosts) {
      const saved = lastRender.get(host);
      if (!saved) continue;
      try { renderRows(host, saved.rows, saved.opts); } catch (e) { /* 单个失败不影响其它 */ }
    }
  }


  window.HacdsTxHistory = {
    render, renderRows, render24h, fetch: fetchList,
    relocalizeAll,
  };

  /* 语言切换时自动重绘 */
  window.addEventListener('langchange', () => {
    // 收集当前页面上仍然存活的宿主
    const live = [];
    for (const h of trackedHosts) {
      if (h && h.isConnected && lastRender.has(h)) live.push(h);
    }
    trackedHosts.length = 0;
    trackedHosts.push(...live);
    relocalizeAll();
  });
})();
