// ============================================================================
// HACD 页增强：带 SVG 卡片 + 筛选 + 排序
// ----------------------------------------------------------------------------
// 原实现只有纯文字按钮列表（pick-item），无法按形状/样式/分数筛选，
// 也没有排序。这里移植 PC 钱包（wallet-app/renderer/app.js）的完整实现。
//
// 依赖：
//   window.DiamondScore          —— 5 维评分（本地算，与合约一致）
//   window.CreateDiamondImageTagSVG —— 钻石 SVG 渲染
//
// 状态：window._hacdUI = { shape, style, min, sort, sel }
// ============================================================================

(function () {
  'use strict';

  // HTML 文本 + **属性值** 双重转义。
  // ⚠ 必须转义引号：返回值既用于文本节点，也用于 data-name="…" 这样的属性。
  //   只转 <>& 时，一个含 " 的 name 就能闭合属性、注入任意标签
  //   （2026-11-12 审计 C-H1）。
  //   本文件有两个 IIFE，各自需要独立的 esc —— 这里这个是卡片渲染用的。
  function esc(s) {
    return String(s == null ? '' : s).replace(/[<>&"']/g, c => ({
      '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  const STATE = {
    shape: '',      // 形状筛选（我的钻石）
    style: '',      // 样式/颜色筛选（我的钻石）
    min: '',        // 最低分（我的钻石）
    sort: 'scoreDesc',
    sel: null,      // 当前查看详情的钻石名（全局共用，只用于详情高亮）
  };
  // 合约池的筛选状态单独存（2026-12-17），否则调左边会把右边筛选也改掉。
  const STATE_POOL = {
    shape: '',
    style: '',
    min: '',
    sort: 'scoreDesc',
    sel: null,
  };
  const stateOf = key => (key === 'pool' ? STATE_POOL : STATE);
  // 文案：优先走 i18n，缺失时回退中文（hacd-ui.js 也可能被独立引用）
  const tt = (k, fb) => {
    const v = window.I18N && window.I18N.t ? window.I18N.t(k) : '';
    return v && v !== k ? v : fb;
  };

  /** 给一颗钻石补齐评分维度 */
  function enrich(item) {
    const r = window.DiamondScore.analyse(item.name, item.number, item.visual_gene);
    // score 可能是 null（基因缺失，见 DiamondScore.analyse）。
    // 筛选/排序把它当成 -1，卡片上显示「—」，不能伪装成 0 分或某个具体分。
    return Object.assign({}, item, {
      score: r.score,
      scoreText: r.score == null ? '—' : String(r.score),
      dims: r,
    });
  }

  /**
   * 渲染筛选栏（我的钻石 / 合约池共用，2026-12-17）。
   * @param {string} key 'mine'（默认）| 'pool' —— 决定状态与控件 id 前缀
   */
  function buildFilterBar(items, onChange, key) {
    key = key === 'pool' ? 'pool' : 'mine';
    const st = stateOf(key);
    const pfx = key === 'pool' ? 'pf' : 'hf';
    const shapes = [...new Set(items.map(i => i.dims.shapes))].sort();
    const styles = [...new Set(items.map(i => i.dims.styles_or_color))].sort();
    const opt = (arr, sel) => '<option value="">' + esc(tt('hacd.all', '全部')) + '</option>' +
      arr.map(v => `<option value="${esc(v)}"${v === sel ? ' selected' : ''}>${esc(v)}</option>`).join('');
    const sopt = (v, lk) => `<option value="${v}"${st.sort === v ? ' selected' : ''}>${esc(lk)}</option>`;

    return `
      <div class="hacd-filter-bar">
        ${esc(tt('hacd.filterShape', '形状'))} <select id="${pfx}Shape">${opt(shapes, st.shape)}</select>
        ${esc(tt('hacd.filterStyle', '样式'))} <select id="${pfx}Style">${opt(styles, st.style)}</select>
        ${esc(tt('hacd.filterMin', '最低分'))} <input id="${pfx}Min" style="width:64px" value="${esc(st.min)}" placeholder="0">
        ${esc(tt('hacd.sortBy', '排序'))} <select id="${pfx}Sort">
          ${sopt('scoreDesc', tt('hacd.sortScore', '分数 高→低'))}
          ${sopt('scoreAsc', tt('hacd.sortScoreAsc', '分数 低→高'))}
          ${sopt('numAsc', tt('hacd.sortNum', '编号 小→大'))}
          ${sopt('numDesc', tt('hacd.sortNumDesc', '编号 大→小'))}
          ${sopt('name', tt('hacd.sortName', '名称'))}
        </select>
        <button class="btn btn-ghost btn-xs" id="${pfx}Clear">${esc(tt('hacd.clear', '清除'))}</button>
      </div>`;
  }

  function wireFilterBar(root, rerender, key) {
    key = key === 'pool' ? 'pool' : 'mine';
    const st = stateOf(key);
    const pfx = key === 'pool' ? 'pf' : 'hf';
    const g = id => root.querySelector('#' + pfx + id);
    const bind = (id, prop) => {
      const el = g(id);
      if (el) {
        el.onchange = () => { st[prop] = el.value; rerender(); };
      }
    };
    bind('Shape', 'shape');
    bind('Style', 'style');
    bind('Min', 'min');
    bind('Sort', 'sort');
    const clr = g('Clear');
    if (clr) clr.onclick = () => {
      st.shape = st.style = st.min = '';
      st.sort = 'scoreDesc';
      rerender();
    };
  }

  /** 应用筛选与排序（key 可选，默认 mine） */
  function applyFilter(items, key) {
    const st = stateOf(key === 'pool' ? 'pool' : 'mine');
    const minNum = st.min === '' ? NaN : Number(st.min);
    let out = items.filter(i =>
      (!st.shape || i.dims.shapes === st.shape) &&
      (!st.style || i.dims.styles_or_color === st.style) &&
      (!isFinite(minNum) || (i.score != null && i.score >= minNum)));
    const cmp = {
      scoreDesc: (a, b) => (b.score == null ? -1 : b.score) - (a.score == null ? -1 : a.score),
      scoreAsc:  (a, b) => (a.score == null ? -1 : a.score) - (b.score == null ? -1 : b.score),
      numAsc:    (a, b) => Number(a.number) - Number(b.number),
      numDesc:   (a, b) => Number(b.number) - Number(a.number),
      name:      (a, b) => (a.name || '').localeCompare(b.name || ''),
    }[st.sort] || ((a, b) => (b.score == null ? -1 : b.score) - (a.score == null ? -1 : a.score));
    return out.sort(cmp);
  }

  /** 渲染一张钻石卡片（带 SVG） */
  /**
   * 一张钻石卡片。
   *
   * 点击区域分两种（与 PC 钱包一致）：
   *   · 右上角圆点 .hc-check —— 只切换勾选，不弹窗
   *   · 卡片其它区域         —— 只弹详情，不改勾选
   *
   * @param {boolean} pickable 是否能勾选（合约池的钻石不可勾选）
   */
  function cardHtml(item, picked, pickable) {
    /* 数据缺失时不画图，直接给一个可读的占位（2026-12-16）。
       原来无论有没有基因都调 CreateDiamondImageTagSVG，
       基因是空串时那个函数返回 "<p>error imgstuffhex length</p>" ——
       一句对用户毫无意义的内部提示。 */
    let svg = '';
    if (item.missing || !item.visual_gene) {
      svg = '<div class="hc-missing" style="width:96px;height:96px;display:flex;' +
            'align-items:center;justify-content:center;font-size:11px;' +
            'color:var(--text-faint);background:var(--bg-elev);border-radius:8px;">' +
            '数据缺失</div>';
    } else {
      try { svg = window.CreateDiamondImageTagSVG(item.visual_gene, 96); } catch (e) { svg = ''; }
    }
    const check = pickable === false
      ? ''
      : '<div class="hc-check' + (picked ? ' on' : '') + '" data-check="1"></div>';
    // ⚠ item.name 来自节点/索引器返回，是**外部数据**，四处都要转义
    //   （2026-11-12 审计 C-H1：原来全部裸拼，可注入任意 HTML/脚本）。
    return '<div class="hacd-card' + (picked ? ' picked' : '') +
      (STATE.sel === item.name ? ' on' : '') + '" data-name="' + esc(item.name) + '">' +
      check + svg +
      '<div class="hc-name">' + esc(item.name) + '</div>' +
      '<div class="hc-score">' + esc(item.scoreText) +
        (item.score == null ? '' : ' 分') + '</div>' +
      '</div>';
  }

  // ---- 对外接口 ----
  window.HacdUI = {
    enrich, buildFilterBar, wireFilterBar, applyFilter, cardHtml,
    get state() { return STATE; },
    get poolState() { return STATE_POOL; },
  };
})();
// ============================================================================
// HACD 详情面板（移植自 PC 钱包 showHacdDetail）
//
// 显示：大图、名字、编号、分数、形状、样式、命名加成、编号加成、视觉基因、
//       持有者、铭文。
// 网页端之前没有这个面板，导致用户无法判断一颗钻石的质量再决定是否赎回。
// ============================================================================

(function () {
  'use strict';

  // HTML 文本 + **属性值** 双重转义。
  // ⚠ 必须转义引号：这个函数的返回值既用于文本节点，也用于 data-name="…"
  //   这样的属性里。只转 <>& 时，一个含 " 的 name 就能闭合属性、
  //   注入任意标签（2026-11-12 审计 C-H1）。
  function escDetail(s) {
    return String(s == null ? '' : s).replace(/[<>&"']/g, c => ({
      '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  /**
   * 在 #hacdRight 渲染一颗钻石的详情。
   * @param {object} i  { name, number, visual_gene, score, dims, belong?, inscriptions? }
   */
  /**
   * 在弹窗里显示钻石详情。
   *
   * 为什么用弹窗而不是常驻侧栏：双卡布局要保持简洁清爽，
   * 详情只在用户主动点开时出现，看完关掉。
   */
  function show(i) {
    const modal = document.getElementById('hacdModal');
    const body = document.getElementById('hacdModalBody');
    if (!modal || !body || !i) return;

    let svg = '';
    try { svg = window.CreateDiamondImageTagSVG(i.visual_gene || '', 240); } catch (e) { svg = ''; }

    const d = i.dims || {};
    // 「标签：值」连写，不用 space-between（会把两者推到两端，中间长空白）
    const row = (k, v, extra) => v == null || v === ''
      ? ''
      : `<div class="det-row"><span class="k">${escDetail(k)}</span><span class="v"${extra || ''}>${escDetail(v)}</span></div>`;

    body.innerHTML =
      '<div style="display:flex;gap:16px;flex-wrap:wrap;align-items:flex-start">' +
        '<div style="flex:0 0 240px">' + svg + '</div>' +
        '<div class="det" style="flex:1;min-width:180px;font-size:12.5px">' +
          row('名称', i.name) +
          row('编号', i.number) +
          row('评分', i.score, ' style="color:var(--gold);font-weight:600"') +
          row('形状', d.shapes) +
          row('样式/颜色', d.styles_or_color) +
          row('命名加成', d.nameliteral) +
          row('编号加成', d.numberliteral) +
          row('视觉基因', i.visual_gene) +
          row('持有者', i.belong) +
          (i.inscriptions && i.inscriptions.length ? row('铭文', i.inscriptions.join(', ')) : '') +
        '</div>' +
      '</div>';
    modal.hidden = false;

    const close = document.getElementById('hacdModalClose');
    if (close) close.onclick = () => { modal.hidden = true; };
    modal.onclick = ev => { if (ev.target === modal) modal.hidden = true; };
  }

  window.HacdUI = window.HacdUI || {};
  window.HacdUI.showDetail = show;
})();
