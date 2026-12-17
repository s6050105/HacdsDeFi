/* ==========================================================================
   hacds.com — 常用操作视频教程（2026-12-17）
   --------------------------------------------------------------------------
   · 中文语音旁白：Web Speech API（浏览器中文语音；无中文语音时降级为静音+字幕）
   · 中英双语字幕：每步 zh / en 同步显示
   · 分步演示：用轻量 DOM 动画模拟真实控制台操作，配高亮聚光
   · 控制：播放/暂停、上一步/下一步、进度条、字幕开关、语音开关、语速

   ⚠ 教程是「 illustrative 演示」，不连真实节点、不发起任何交易；
     画面用简化的控制台 UI 复刻，步骤与官网 /app 一致。
   ========================================================================== */
(function () {
  'use strict';

  const T = k => (window.I18N && window.I18N.t ? window.I18N.t(k) : k);

  /* ---------- 步骤脚本（中文旁白 + 中英字幕 + 演示场景） ---------- */
  const STEPS = [
    {
      scene: 'open',
      narr: '欢迎使用 hacds。这是 Hacash 主网上的 DeFi 协议，把 HACD 钻石的评分变成可以自由流通的链上资产。接下来用一分钟，走一遍最常用的操作。',
      zh: '欢迎使用 hacds —— 把钻石评分变成可流通链上资产的 DeFi 协议',
      en: 'Welcome to hacds - the DeFi protocol that turns diamond scores into tradable on-chain assets.',
    },
    {
      scene: 'enter',
      narr: '打开官网，点「进入应用」，直接进入控制台。不需要先连接钱包——协议、池子、流通量这些公开数据，未连接也能看。',
      zh: '点「进入应用」直接进控制台，公开数据不用连钱包就能看',
      en: 'Open the app directly. Public data is visible without connecting a wallet.',
    },
    {
      scene: 'proto',
      narr: '左侧栏是钱包、DeFi、系统三组。协议页展示流通与通缩、AMM 池子和覆盖率与储备，都是公开数据，任何人都能核对。',
      zh: '协议页：流通与通缩 / AMM 池子 / 覆盖率与储备，全部公开可核对',
      en: 'Protocol page: supply & burn, AMM pool, coverage & reserves - all public.',
    },
    {
      scene: 'connect',
      narr: '只有需要签名的时候才连钱包。点顶栏的「连接钱包」，在 MoneyNex 插件里确认。网站只看得到你的地址，签名和广播都在钱包里完成。',
      zh: '只在签名时连钱包：网站只见地址，私钥与签名都在插件里',
      en: 'Connect only to sign: the site sees your address; keys and signing stay in the extension.',
    },
    {
      scene: 'pool',
      narr: 'HACD 页面右边是合约池。点「加载合约池」，可以按形状、样式、最低分筛选，点钻石看详情，填名字就能赎回。',
      zh: '合约池：加载后按形状 / 样式 / 最低分筛选，点击钻石查看详情',
      en: 'Pool HACD: load, filter by shape / style / min score, click a diamond for details.',
    },
    {
      scene: 'mint',
      narr: '左边「我的钻石」点加载，勾选要存的钻石，一次最多两百颗，点「批量存入兑换」。一次交易、一次签名就完成。',
      zh: '存入钻石：加载我的钻石 → 勾选（最多 200 颗）→ 批量存入',
      en: 'Deposit: load my diamonds → select (max 200) → deposit in one batch.',
    },
    {
      scene: 'fund',
      narr: '存入后拿到的是合约内配额。要在「资金」页点「领取 hacds」，才会变成你地址里的链上资产。合约内积分和链上资产是两笔账，别搞混。',
      zh: '存入得到合约配额；到「资金」页领取，才是你地址里的链上资产',
      en: 'Deposit gives in-contract quota; claim on the Funds page to get on-chain assets.',
    },
    {
      scene: 'swap',
      narr: '兑换页做 HAC 和 hacds 的互换。输入数量，下面会实时显示能换到多少、池价和最小得到量。波动大时填最小得到量，防止被抢跑。',
      zh: '兑换：实时报价 / 池价 / 最小得到量，波动大时填滑点保护',
      en: 'Swap: live quote, price and min received; set slippage protection when volatile.',
    },
    {
      scene: 'liquidity',
      narr: '流动性页，填 HAC 侧数量，hacds 侧会按池内比例自动算出来，防止配错比例白送钱。交易手续费的八成分给流动性提供者。',
      zh: '加流动性：填 HAC 侧，hacds 自动配平；交易费 80% 分给 LP',
      en: 'Add liquidity: enter HAC, hacds auto-balanced; LPs earn 80% of trading fees.',
    },
    {
      scene: 'loan',
      narr: '借贷页，先追加抵押，抵押的是合约内的 hacds 配额，最多借抵押价值的一半。健康度到清算线会被清算，别借满，留缓冲。',
      zh: '借贷：追加抵押 → 借出（最多 50% LTV），盯紧健康度别借满',
      en: 'Lending: add collateral → borrow (max 50% LTV); watch your health, do not max out.',
    },
    {
      scene: 'history',
      narr: '交易记录页可以按全部、池交易、HACD 三类筛选，每笔都能在区块浏览器上核对。官网不托管资产，也不接触你的私钥。',
      zh: '交易记录：全部 / 池交易 / HACD 分类筛选，每笔链上可核对',
      en: 'History: filter All / Pool / HACD; every transaction is verifiable on-chain.',
    },
    {
      scene: 'end',
      narr: '最后提醒：私钥自己保管，大额操作建议用 PC 钱包或安卓应用。想看详细步骤，点官网的「操作说明书」。祝使用顺利。',
      zh: '私钥自己保管 · 大额用 PC / 安卓 · 详细步骤见「操作说明书」',
      en: 'Keep your keys safe. Use PC/Android for large amounts. See the user guide for details.',
    },
  ];

  /* ---------- 场景画面（DOM 演示） ---------- */
  function stageHtml(kind) {
    const side = `
      <div class="tv-side">
        <div class="tv-brand">hacds <span>v0.4.8</span></div>
        <div class="tv-group">钱包</div>
        <div class="tv-item${kind === 'home' ? ' on' : ''}">概览</div>
        <div class="tv-item">资产</div>
        <div class="tv-item${kind === 'proto' ? ' on' : ''}">协议</div>
        <div class="tv-item">转账</div>
        <div class="tv-item${kind === 'history' ? ' on' : ''}">交易记录</div>
        <div class="tv-group">DeFi</div>
        <div class="tv-item${kind === 'swap' ? ' on' : ''}">兑换</div>
        <div class="tv-item${kind === 'liquidity' ? ' on' : ''}">流动性</div>
        <div class="tv-item${kind === 'hacd' || kind === 'mint' || kind === 'pool' ? ' on' : ''}">HACD</div>
        <div class="tv-item${kind === 'loan' ? ' on' : ''}">借贷</div>
        <div class="tv-item${kind === 'fund' ? ' on' : ''}">资金</div>
      </div>`;
    const top = `<div class="tv-top"><span class="tv-page" id="tvPage"></span><span class="tv-conn" id="tvConn">未连接</span></div>`;
    let body = '';

    switch (kind) {
      case 'open':
        body = `<div class="tv-hero">
          <div class="tv-badge">Hacash 主网 · 首个 DeFi 合约</div>
          <div class="tv-h1">把 HACD 的流动性<br>真正释放出来</div>
          <div class="tv-p">存入 HACD 铸造 hacds，随时赎回。全程链上，无托管，可验证。</div>
          <div class="tv-btn" id="tvFocus">进入应用 →</div>
        </div>`;
        break;
      case 'enter':
        body = `<div class="tv-hero tv-enter">
          <div class="tv-h1">控制台</div>
          <div class="tv-note">公开查看模式 · 未连接钱包也能看协议与池子数据</div>
          <div class="tv-kpis">
            <div class="tv-kpi"><span>池价</span><b id="tvFocus">1.7e-8</b></div>
            <div class="tv-kpi"><span>流通 hacds</span><b>5.96e15</b></div>
            <div class="tv-kpi"><span>池 HAC</span><b>128.4</b></div>
          </div>
          <div class="tv-note dim">顶栏右侧：连接钱包 / 刷新</div>
        </div>`;
        break;
      case 'proto':
        body = `<div class="tv-card">
          <div class="tv-card-hd">协议状态（公开）</div>
          <div class="tv-rows" id="tvFocus">
            <div><span>实际流通 hacds</span><b>5,963,298,700,000,000</b></div>
            <div><span>已存入 HACD 兑换总量</span><b>5,963,298,700,000,000</b></div>
            <div><span>已回收销毁（通缩）</span><b>0</b></div>
            <div><span>AMM 池 HAC / hacds</span><b>128.4 / 7.4e9</b></div>
            <div><span>覆盖率 / 储备</span><b>102.4% / 41.2 HAC</b></div>
          </div>
        </div>`;
        break;
      case 'connect':
        body = `<div class="tv-topbar-demo">
          <span>控制台</span>
          <button class="tv-btn" id="tvFocus">连接钱包</button>
        </div>
        <div class="tv-card">
          <div class="tv-card-hd">MoneyNex 插件钱包</div>
          <div class="tv-rows">
            <div><span>请求</span><b>连接网站</b></div>
            <div><span>可见信息</span><b>仅地址，不含私钥</b></div>
            <div><span>签名</span><b>在插件里确认</b></div>
          </div>
          <div class="tv-note">网站只构建交易体，签名与广播都在钱包里完成。</div>
        </div>`;
        break;
      case 'pool':
        body = `<div class="tv-card">
          <div class="tv-card-hd">合约池 → 赎回</div>
          <div class="tv-filter" id="tvFocus">形状 ▾　样式 ▾　最低分 [0]　排序 ▾　清除</div>
          <div class="tv-diamond-grid">
            <div class="tv-diamond">◆<br>AAAAAA</div>
            <div class="tv-diamond">◆<br>BBBBBB</div>
            <div class="tv-diamond">◆<br>CCCCCC</div>
            <div class="tv-diamond">◆<br>DDDDDD</div>
          </div>
          <div class="tv-note">点钻石看详情与评分；填名字即可赎回（一次一颗）。</div>
        </div>`;
        break;
      case 'mint':
        body = `<div class="tv-card">
          <div class="tv-card-hd">我的钻石 → 存入</div>
          <div class="tv-filter">全选　清空　加载我的钻石</div>
          <div class="tv-diamond-grid">
            <div class="tv-diamond picked">◆<br>AAAAAA</div>
            <div class="tv-diamond picked">◆<br>BBBBBB</div>
            <div class="tv-diamond">◆<br>CCCCCC</div>
          </div>
          <div class="tv-note">已选 2 颗 · 预计铸出 ≈ 3.55 亿 hacds</div>
          <div class="tv-btn primary" id="tvFocus">批量存入兑换</div>
        </div>`;
        break;
      case 'fund':
        body = `<div class="tv-card">
          <div class="tv-card-hd">资金：合约内资产 ⇄ 链上资产</div>
          <div class="tv-rows">
            <div><span>合约内 HAC 积分</span><b>12.5 HAC</b></div>
            <div><span>合约内 hacds 配额（due）</span><b id="tvFocus">355,000,000</b></div>
          </div>
          <div class="tv-actions">
            <span class="tv-btn">充 HAC</span><span class="tv-btn">提 HAC</span>
            <span class="tv-btn primary">领取 hacds</span><span class="tv-btn">充 hacds</span>
          </div>
          <div class="tv-note">只有「领取」后才是你地址里的标准链上资产。</div>
        </div>`;
        break;
      case 'swap':
        body = `<div class="tv-card">
          <div class="tv-card-hd">AMM 兑换</div>
          <div class="tv-swap">
            <div class="tv-swap-row"><span>投入</span><b>1 HAC</b></div>
            <div class="tv-swap-arrow">⇅</div>
            <div class="tv-swap-row"><span>得到</span><b id="tvFocus">≈ 56,800,000 hacds</b></div>
          </div>
          <div class="tv-rows">
            <div><span>池价</span><b>1.7e-8 HAC/hacds</b></div>
            <div><span>最小得到（滑点保护）</span><b>56,516,000</b></div>
          </div>
        </div>`;
        break;
      case 'liquidity':
        body = `<div class="tv-card">
          <div class="tv-card-hd">加流动性</div>
          <div class="tv-swap">
            <div class="tv-swap-row"><span>HAC 侧</span><b>1 HAC</b></div>
            <div class="tv-swap-arrow">自动配平 ⇅</div>
            <div class="tv-swap-row"><span>hacds 侧</span><b id="tvFocus">56,800,000</b></div>
          </div>
          <div class="tv-note">手续费 80% 分给 LP · 撤池先领奖励再撤流动性（钱包自动拆两笔）。</div>
        </div>`;
        break;
      case 'loan':
        body = `<div class="tv-card">
          <div class="tv-card-hd">借贷</div>
          <div class="tv-rows" id="tvFocus">
            <div><span>我的抵押</span><b>355,000,000 hacds</b></div>
            <div><span>我的债务</span><b>0 HAC</b></div>
            <div><span>健康度</span><b style="color:var(--green)">安全</b></div>
            <div><span>可借上限（50% LTV）</span><b>0.42 HAC</b></div>
          </div>
          <div class="tv-actions">
            <span class="tv-btn">追加抵押</span><span class="tv-btn primary">借出</span><span class="tv-btn">还款</span>
          </div>
          <div class="tv-note">清算线 160% 抵押率，无宽限期；别借满。</div>
        </div>`;
        break;
      case 'history':
        body = `<div class="tv-card">
          <div class="tv-card-hd">交易记录</div>
          <div class="tv-filter" id="tvFocus">全部 ▾　池交易　HACD</div>
          <div class="tv-rows">
            <div><span>存入 HACD</span><b>AAAAAA → 3.55 亿 hacds</b></div>
            <div><span>兑换</span><b>1 HAC → 56.8M hacds</b></div>
            <div><span>领取 hacds</span><b>355,000,000 → 链上</b></div>
          </div>
          <div class="tv-note">每笔都能在区块浏览器核对；官网不托管资产、不碰私钥。</div>
        </div>`;
        break;
      case 'end':
        body = `<div class="tv-hero">
          <div class="tv-h1">开始使用</div>
          <div class="tv-rows">
            <div><span>私钥</span><b>自己保管，不存官网</b></div>
            <div><span>大额</span><b>用 PC 钱包 / 安卓应用</b></div>
            <div><span>详细步骤</span><b>看官网「操作说明书」</b></div>
          </div>
          <div class="tv-btn primary" id="tvFocus">进入应用 →</div>
        </div>`;
        break;
      default:
        body = '';
    }

    return `<div class="tv-shell">${side}<div class="tv-main">${top}<div class="tv-body">${body}</div></div></div>`;
  }

  /* ---------- 状态 ---------- */
  let cur = 0;
  let playing = false;
  let subtitlesOn = true;
  let voiceOn = true;
  let rate = 1;
  let timer = null;
  let spoken = false;

  const $ = s => document.querySelector(s);
  const stage = () => $('#tvStage');
  const synth = () => (typeof window.speechSynthesis !== 'undefined' ? window.speechSynthesis : null);

  function zhVoice() {
    const s = synth();
    if (!s) return null;
    const vs = s.getVoices() || [];
    return vs.find(v => /^zh(-|_)?(CN|Hans)?/i.test(v.lang)) ||
           vs.find(v => /^zh/i.test(v.lang)) || null;
  }

  function cancelSpeech() {
    const s = synth();
    if (s) { try { s.cancel(); } catch (e) { /* ignore */ } }
  }

  function speak(text, onDone) {
    const s = synth();
    if (!voiceOn || !s) { onDone(); return; }
    let done = false;
    const finish = () => { if (done) return; done = true; onDone(); };
    try {
      const u = new SpeechSynthesisUtterance(text);
      const v = zhVoice();
      if (v) u.voice = v;
      u.lang = 'zh-CN';
      u.rate = rate;
      u.pitch = 1;
      u.onend = finish;
      u.onerror = finish;
      s.cancel();
      s.speak(u);
      // 兜底：语音无声音/无 onend 时按字数估时推进
      const est = Math.max(4000, text.length * 170 / rate);
      setTimeout(finish, est + 3000);
    } catch (e) {
      finish();
    }
  }

  function renderStep() {
    cancelSpeech();
    clearTimeout(timer);
    spoken = false;
    const st = STEPS[cur];
    if (stage()) stage().innerHTML = stageHtml(st.scene);
    const pg = $('#tvPage');
    if (pg) pg.textContent = '步骤 ' + (cur + 1) + ' / ' + STEPS.length;
    const conn = $('#tvConn');
    if (conn && (st.scene === 'connect' || ['mint','fund','swap','liquidity','loan','history'].indexOf(st.scene) >= 0)) {
      conn.textContent = '已连接';
    }
    // 字幕
    const subZh = $('#tvSubZh'), subEn = $('#tvSubEn');
    if (subZh) subZh.textContent = st.zh;
    if (subEn) subEn.textContent = st.en;
    const bar = $('#tvSubtitle');
    if (bar) bar.classList.toggle('hidden', !subtitlesOn);
    // 聚光高亮
    const focus = $('#tvFocus');
    if (focus) focus.classList.add('spotlight');
    // 进度
    const fill = $('#tvProgressFill');
    if (fill) fill.style.width = ((cur + 1) / STEPS.length * 100) + '%';
    const label = $('#tvCounter');
    if (label) label.textContent = (cur + 1) + ' / ' + STEPS.length;
    // 步骤列表高亮
    document.querySelectorAll('.tv-step').forEach((el, i) => el.classList.toggle('on', i === cur));
    // 语音旁白（仅播放状态下）
    if (playing) speak(st.narr, () => { if (playing && !spoken) { spoken = true; timer = setTimeout(next, 900); } });
  }

  function next() {
    if (cur >= STEPS.length - 1) { pause(); return; }
    cur++;
    renderStep();
  }
  function prev() {
    if (cur <= 0) return;
    cur--;
    renderStep();
  }
  function play() {
    playing = true;
    const btn = $('#btnPlay');
    if (btn) btn.textContent = '⏸ 暂停';
    renderStep();
  }
  function pause() {
    playing = false;
    cancelSpeech();
    clearTimeout(timer);
    const btn = $('#btnPlay');
    if (btn) btn.textContent = '▶ 播放';
  }
  function togglePlay() { playing ? pause() : play(); }

  function buildSteps() {
    const wrap = $('#tvSteps');
    if (!wrap) return;
    wrap.innerHTML = STEPS.map((s, i) =>
      '<button class="tv-step" data-i="' + i + '">' + (i + 1) + ' · ' +
      String(s.zh).slice(0, 16) + '…</button>').join('');
    wrap.querySelectorAll('.tv-step').forEach(b => {
      b.addEventListener('click', () => {
        cur = Number(b.dataset.i);
        renderStep();
        if (!playing) play();
      });
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (window.I18N) window.I18N.init();
    buildSteps();
    renderStep();

    const on = (sel, fn) => { const e = $(sel); if (e) e.addEventListener('click', fn); };
    on('#btnPlay', togglePlay);
    on('#btnNext', next);
    on('#btnPrev', prev);
    on('#btnRestart', () => { cur = 0; play(); });
    on('#btnVoice', () => {
      voiceOn = !voiceOn;
      const b = $('#btnVoice');
      if (b) b.textContent = voiceOn ? '🔊 语音' : '🔇 静音';
      if (!voiceOn) cancelSpeech();
    });
    on('#btnSub', () => {
      subtitlesOn = !subtitlesOn;
      const bar = $('#tvSubtitle');
      if (bar) bar.classList.toggle('hidden', !subtitlesOn);
      const b = $('#btnSub');
      if (b) b.textContent = subtitlesOn ? '字幕 开' : '字幕 关';
    });
    const rateSel = $('#tvRate');
    if (rateSel) rateSel.addEventListener('change', () => { rate = Number(rateSel.value) || 1; if (playing) renderStep(); });

    document.addEventListener('keydown', e => {
      if (e.key === ' ' && e.target === document.body) { e.preventDefault(); togglePlay(); }
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') prev();
    });
  });

  window.HacdsTutorial = { play, pause, next, prev, get step() { return cur; } };
})();
