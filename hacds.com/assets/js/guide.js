/* ==========================================================================
   hacds.com — 新手引导弹窗（2026-12-17）
   --------------------------------------------------------------------------
   官网首页第一次打开时自动弹出，分步说明 hacds 是什么、怎么开始。
   关闭/跳过一次后不再自动弹（localStorage: hacds.guideSeen = '1'）；
   点顶栏的「新手引导」可以随时重看。
   ========================================================================== */
(function () {
  'use strict';

  const STORE_KEY = 'hacds.guideSeen';
  const T = k => (window.I18N && window.I18N.t ? window.I18N.t(k) : k);

  // 引导步骤（文案走 i18n：guide.sN.t / guide.sN.d；sN.liX 为要点列表）
  // links: 该步骤的要点渲染成可点击链接（label 走 i18n，href 固定）
  const STEPS = [
    { ico: '◈', t: 'guide.s1.t', d: 'guide.s1.d' },
    { ico: '◉', t: 'guide.s2.t', d: 'guide.s2.d' },
    { ico: '◆', t: 'guide.s3.t', d: 'guide.s3.d' },
    { ico: '→', t: 'guide.s4.t', d: 'guide.s4.d', links: [
      { key: 'guide.s4.li1', href: '/docs/user-guide/' },
      { key: 'guide.s4.li2', href: 'https://github.com/s6050105/HacdsDeFi/releases', external: true },
      { key: 'guide.s4.li3', href: '/whitepaper/' },
    ] },
  ];

  let modal, cur = 0;

  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  function build() {
    modal = el('div', 'guide-modal');
    modal.hidden = true;
    modal.innerHTML = `
      <div class="guide-box" role="dialog" aria-modal="true">
        <div class="guide-head">
          <span class="guide-eyebrow">${T('guide.eyebrow')}</span>
          <button class="guide-x" id="guideX" aria-label="close">×</button>
        </div>
        <div class="guide-body" id="guideBody"></div>
        <div class="guide-foot">
          <div class="guide-dots" id="guideDots"></div>
          <div class="guide-actions">
            <button class="btn btn-ghost btn-sm" id="guidePrev"></button>
            <button class="btn btn-primary btn-sm" id="guideNext"></button>
          </div>
        </div>
        <div class="guide-skip">
          <button class="guide-link" id="guideSkip"></button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    modal.addEventListener('click', e => { if (e.target === modal) close(); });
    modal.querySelector('#guideX').addEventListener('click', close);
    modal.querySelector('#guidePrev').addEventListener('click', () => go(cur - 1));
    modal.querySelector('#guideNext').addEventListener('click', () => {
      if (cur >= STEPS.length - 1) { close(); location.href = '/app/'; }
      else go(cur + 1);
    });
    modal.querySelector('#guideSkip').addEventListener('click', close);
    document.addEventListener('keydown', e => {
      if (modal.hidden) return;
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowLeft') go(cur - 1);
      if (e.key === 'ArrowRight') go(cur + 1);
    });
    window.addEventListener('langchange', () => { if (modal && !modal.hidden) render(); });
  }

  function render() {
    const s = STEPS[cur];
    const body = modal.querySelector('#guideBody');
    const lis = [];
    if (s.links && s.links.length) {
      s.links.forEach(lk => {
        const label = T(lk.key);
        if (!label || label === lk.key) return;
        const ext = lk.external ? ' target="_blank" rel="noopener"' : '';
        lis.push('<li><a class="guide-link-a" href="' + lk.href + '"' + ext + '>' +
          label + (lk.external ? ' ↗' : '') + '</a></li>');
      });
    } else {
      for (let i = 1; i <= 3; i++) {
        const k = 'guide.s' + (cur + 1) + '.li' + i;
        const v = T(k);
        if (v && v !== k) lis.push('<li>' + v + '</li>');
      }
    }
    body.innerHTML =
      '<div class="guide-ico">' + s.ico + '</div>' +
      '<h3 class="guide-title">' + T(s.t) + '</h3>' +
      '<p class="guide-desc">' + T(s.d) + '</p>' +
      (lis.length ? '<ul class="guide-list">' + lis.join('') + '</ul>' : '');

    const dots = modal.querySelector('#guideDots');
    dots.innerHTML = STEPS.map((_, i) =>
      '<span class="guide-dot' + (i === cur ? ' on' : '') + '"></span>').join('');

    const prev = modal.querySelector('#guidePrev');
    prev.textContent = T('guide.prev');
    prev.style.visibility = cur === 0 ? 'hidden' : 'visible';

    const next = modal.querySelector('#guideNext');
    next.textContent = cur === STEPS.length - 1 ? T('guide.start') : T('guide.next');

    modal.querySelector('#guideSkip').textContent = T('guide.skip');
    modal.querySelector('.guide-eyebrow').textContent = T('guide.eyebrow');
  }

  function go(i) {
    if (i < 0 || i >= STEPS.length) return;
    cur = i;
    render();
  }

  function open() {
    if (!modal) build();
    cur = 0;
    render();
    modal.hidden = false;
  }

  function close() {
    if (!modal) return;
    modal.hidden = true;
    try { localStorage.setItem(STORE_KEY, '1'); } catch (e) { /* ignore */ }
  }

  document.addEventListener('DOMContentLoaded', () => {
    // 顶栏「新手引导」入口
    const openBtn = document.getElementById('guideOpen');
    if (openBtn) {
      openBtn.addEventListener('click', e => { e.preventDefault(); open(); });
    }
    // 第一次访问自动弹出
    let seen = false;
    try { seen = localStorage.getItem(STORE_KEY) === '1'; } catch (e) { /* ignore */ }
    if (!seen) setTimeout(open, 400);
  });

  window.HacdsGuide = { open, close };
})();
