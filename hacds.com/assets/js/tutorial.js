/* ==========================================================================
   hacds.com — 常用操作视频教程（2026-12-17）
   --------------------------------------------------------------------------
   · 两版：中文版（中文旁白 + 界面中文） / English（英文旁白 + 界面英文）
   · 字幕始终中英双语，主次随版本切换（中文版中文主，英文版英文主）
   · 旁白：Web Speech API；长文按句号切分逐句朗读 + 心跳保活，避免 Chrome 15s 截断
   · 分步演示：轻量 DOM 复刻控制台操作，配聚光高亮
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- 步骤脚本：中文旁白 / 英文旁白 / 中英双语字幕 / 场景 ---------- */
  const STEPS = [
    {
      scene: 'open',
      narrZh: '欢迎使用 hacds。这是 Hacash 主网上的 DeFi 协议，把 HACD 钻石的评分变成可以自由流通的链上资产。接下来用一分钟，走一遍最常用的操作。',
      narrEn: 'Welcome to hacds. This is a DeFi protocol on Hacash mainnet that turns the score of HACD diamonds into a freely transferable on-chain asset. In the next minute we walk through the most common operations.',
      zh: '欢迎使用 hacds —— 把钻石评分变成可流通链上资产的 DeFi 协议',
      en: 'Welcome to hacds - the DeFi protocol that turns diamond scores into tradable on-chain assets.',
    },
    {
      scene: 'enter',
      narrZh: '打开官网，点「进入应用」，直接进入控制台。不需要先连接钱包，协议、池子、流通量这些公开数据，未连接也能看。',
      narrEn: 'Open the site and click Launch App. You go straight into the console. No need to connect a wallet first - protocol, pool and circulating data are public and visible without connecting.',
      zh: '点「进入应用」直接进控制台，公开数据不用连钱包就能看',
      en: 'Open the app directly. Public data is visible without connecting a wallet.',
    },
    {
      scene: 'proto',
      narrZh: '左侧栏是钱包、DeFi、系统三组。协议页展示流通与通缩、AMM 池子和覆盖率与储备，都是公开数据，任何人都能核对。',
      narrEn: 'The sidebar has three groups: Wallet, DeFi and System. The Protocol page shows supply and burn, the AMM pool, coverage and reserves. All of it is public and anyone can verify it.',
      zh: '协议页：流通与通缩 / AMM 池子 / 覆盖率与储备，全部公开可核对',
      en: 'Protocol page: supply & burn, AMM pool, coverage & reserves - all public.',
    },
    {
      scene: 'connect',
      narrZh: '只有需要签名的时候才连钱包。点顶栏的「连接钱包」，在 MoneyNex 插件里确认。网站只看得到你的地址，签名和广播都在钱包里完成。',
      narrEn: 'The wallet is only requested when you need to sign. Click Connect Wallet in the top bar and approve in the MoneyNex extension. The site only sees your address; signing and broadcasting happen inside the wallet.',
      zh: '只在签名时连钱包：网站只见地址，私钥与签名都在插件里',
      en: 'Connect only to sign: the site sees your address; keys and signing stay in the extension.',
    },
    {
      scene: 'pool',
      narrZh: 'HACD 页面右边是合约池。点「加载合约池」，可以按形状、样式、最低分筛选，点钻石看详情，填名字就能赎回。',
      narrEn: 'On the HACD page, the right side is the contract pool. Click Load Pool, filter by shape, style or minimum score, click a diamond for details, and redeem it by name.',
      zh: '合约池：加载后按形状 / 样式 / 最低分筛选，点击钻石查看详情',
      en: 'Pool HACD: load, filter by shape / style / min score, click a diamond for details.',
    },
    {
      scene: 'mint',
      narrZh: '左边「我的钻石」点加载，勾选要存的钻石，一次最多两百颗，点「批量存入兑换」。一次交易、一次签名就完成。',
      narrEn: 'On the left, click Load under My Diamonds, select the diamonds to deposit - up to 200 at a time - and click Deposit in Batch. One transaction, one signature.',
      zh: '存入钻石：加载我的钻石 → 勾选（最多 200 颗）→ 批量存入',
      en: 'Deposit: load my diamonds → select (max 200) → deposit in one batch.',
    },
    {
      scene: 'fund',
      narrZh: '存入后拿到的是合约内配额。要在「资金」页点「领取 hacds」，才会变成你地址里的链上资产。合约内积分和链上资产是两笔账，别搞混。',
      narrEn: 'A deposit gives you in-contract quota. Click Claim hacds on the Funds page to turn it into an on-chain asset at your address. In-contract points and on-chain assets are two separate ledgers - do not confuse them.',
      zh: '存入得到合约配额；到「资金」页领取，才是你地址里的链上资产',
      en: 'Deposit gives in-contract quota; claim on the Funds page to get on-chain assets.',
    },
    {
      scene: 'swap',
      narrZh: '兑换页做 HAC 和 hacds 的互换。输入数量，下面会实时显示能换到多少、池价和最小得到量。波动大时填最小得到量，防止被抢跑。',
      narrEn: 'The Swap page exchanges HAC and hacds. Enter an amount and you see the live quote, pool price and minimum received. When volatile, set a minimum received to protect against front-running.',
      zh: '兑换：实时报价 / 池价 / 最小得到量，波动大时填滑点保护',
      en: 'Swap: live quote, price and min received; set slippage protection when volatile.',
    },
    {
      scene: 'liquidity',
      narrZh: '流动性页，填 HAC 侧数量，hacds 侧会按池内比例自动算出来，防止配错比例白送钱。交易手续费的八成分给流动性提供者。',
      narrEn: 'On the Liquidity page, enter the HAC side and the hacds side is calculated from the pool ratio, so you cannot mis-balance and lose money. Eighty percent of trading fees go to liquidity providers.',
      zh: '加流动性：填 HAC 侧，hacds 自动配平；交易费 80% 分给 LP',
      en: 'Add liquidity: enter HAC, hacds auto-balanced; LPs earn 80% of trading fees.',
    },
    {
      scene: 'loan',
      narrZh: '借贷页，先追加抵押，抵押的是合约内的 hacds 配额，最多借抵押价值的一半。健康度到清算线会被清算，别借满，留缓冲。',
      narrEn: 'On the Lending page, add collateral first - the in-contract hacds quota - and borrow up to half its value. If health reaches the liquidation line you can be liquidated, so do not max out; leave a buffer.',
      zh: '借贷：追加抵押 → 借出（最多 50% LTV），盯紧健康度别借满',
      en: 'Lending: add collateral → borrow (max 50% LTV); watch your health, do not max out.',
    },
    {
      scene: 'history',
      narrZh: '交易记录页可以按全部、池交易、HACD 三类筛选，每笔都能在区块浏览器上核对。官网不托管资产，也不接触你的私钥。',
      narrEn: 'The History page filters All, Pool trades and HACD. Every transaction is verifiable on a block explorer. The site never custody your assets or touches your private key.',
      zh: '交易记录：全部 / 池交易 / HACD 分类筛选，每笔链上可核对',
      en: 'History: filter All / Pool / HACD; every transaction is verifiable on-chain.',
    },

    /* ---- 三个具体案例 ---- */
    {
      scene: 'case1',
      narrZh: '第一个具体案例，做一笔完整的流动性收益。先在资金页把 HAC 充进合约，再到 HACD 页把钻石存入合约，换到 hacds 配额。接着打开流动性页，填入 HAC 数量，hacds 会自动按池内比例配平，点添加流动性成为 LP。过一段时间回到流动性页，点领取 LP 奖励，拿到累积的 HAC 和 hacds。最后在资金页把 HAC 提出、把 hacds 领取到链上，收益就回到你的主网地址了。',
      narrEn: 'Case one: a complete liquidity yield path. First deposit HAC into the contract on the Funds page, then deposit diamonds on the HACD page to get hacds quota. On the Liquidity page enter the HAC amount; hacds is auto-balanced and you add liquidity to become an LP. Later, return to the Liquidity page and claim LP rewards to collect the accrued HAC and hacds. Finally, withdraw HAC and claim hacds on the Funds page - the rewards are back at your mainnet address.',
      zh: '案例一：存 HAC + HACD → 加流动性 → 领 LP 奖励 → 提回主网地址',
      en: 'Case 1: deposit HAC + HACD → add liquidity → claim LP rewards → withdraw to mainnet',
    },
    {
      scene: 'case2',
      narrZh: '第二个案例，用配额换池子里的另一颗钻石。第一步，在 HACD 页加载我的钻石，勾选后批量存入合约，得到合约内的 hacds 配额。第二步，看右边合约池，点加载合约池，挑一颗你想要的钻石，点开看它的评分和细节。第三步，在赎回框填入那颗钻石的名字，确认要消耗的配额和挑钻溢价，签名广播。完成后，池里那颗 HACD 就转到你的地址了。',
      narrEn: 'Case two: redeem a different diamond from the pool with your quota. First, on the HACD page load your diamonds, select and deposit them into the contract to get in-contract hacds quota. Second, load the contract pool on the right, pick a diamond you like and check its score and details. Third, enter that diamond name in the redeem box, confirm the quota and premium cost, then sign and broadcast. The pool diamond arrives at your address.',
      zh: '案例二：存入 HACD 得配额 → 用配额赎回合约池的另一颗 HACD',
      en: 'Case 2: deposit HACD for quota → redeem another HACD from the pool with quota',
    },
    {
      scene: 'case3',
      narrZh: '第三个案例，把钻石变成能自由转账的链上资产。在 HACD 页加载我的钻石，勾选要存的，点批量存入合约，拿到合约内配额。然后到资金页，找到领取 hacds，填入数量，签名广播。这样 hacds 就从合约配额变成了你地址里的标准资产，可以转到任何支持 Hacash 资产的地方。',
      narrEn: 'Case three: turn diamonds into transferable on-chain assets. On the HACD page load your diamonds, select and deposit them into the contract for quota. Then on the Funds page, claim hacds: enter the amount, sign and broadcast. Your hacds becomes a standard asset at your address, transferable anywhere that supports Hacash assets.',
      zh: '案例三：存入 HACD → 资金页领取 hacds → 落到主网地址',
      en: 'Case 3: deposit HACD → claim hacds on Funds → receive on mainnet',
    },

    {
      scene: 'end',
      narrZh: '最后提醒：私钥自己保管，大额操作建议用 PC 钱包或安卓应用。想看详细步骤，点官网的「操作说明书」。祝使用顺利。',
      narrEn: 'Final reminder: keep your private keys safe. For large amounts, use the PC wallet or the Android app. For detailed steps, see the User Guide on the site. Enjoy.',
      zh: '私钥自己保管 · 大额用 PC / 安卓 · 详细步骤见「操作说明书」',
      en: 'Keep your keys safe. Use PC/Android for large amounts. See the user guide for details.',
    },
  ];

  /* ---------- 场景画面 ---------- */
  function stageHtml(kind, en) {
    const L = (zh, e) => (en ? e : zh);
    const side = `
      <div class="tv-side">
        <div class="tv-brand">hacds <span>v0.4.8</span></div>
        <div class="tv-group">${L('钱包', 'Wallet')}</div>
        <div class="tv-item${kind === 'home' ? ' on' : ''}">${L('概览', 'Home')}</div>
        <div class="tv-item">${L('资产', 'Assets')}</div>
        <div class="tv-item${kind === 'proto' ? ' on' : ''}">${L('协议', 'Protocol')}</div>
        <div class="tv-item">${L('转账', 'Transfers')}</div>
        <div class="tv-item${kind === 'history' ? ' on' : ''}">${L('交易记录', 'History')}</div>
        <div class="tv-group">DeFi</div>
        <div class="tv-item${kind === 'swap' ? ' on' : ''}">${L('兑换', 'Swap')}</div>
        <div class="tv-item${kind === 'liquidity' || kind === 'case1' ? ' on' : ''}">${L('流动性', 'Liquidity')}</div>
        <div class="tv-item${kind === 'hacd' || kind === 'mint' || kind === 'pool' || kind === 'case2' || kind === 'case3' ? ' on' : ''}">HACD</div>
        <div class="tv-item${kind === 'loan' ? ' on' : ''}">${L('借贷', 'Lending')}</div>
        <div class="tv-item${kind === 'fund' || kind === 'case1' || kind === 'case3' ? ' on' : ''}">${L('资金', 'Funds')}</div>
      </div>`;
    const top = `<div class="tv-top"><span class="tv-page" id="tvPage"></span><span class="tv-conn" id="tvConn">${L('未连接', 'Not connected')}</span></div>`;
    let body = '';

    switch (kind) {
      case 'open':
        body = `<div class="tv-hero">
          <div class="tv-badge">${L('Hacash 主网 · 首个 DeFi 合约', 'Hacash mainnet · first DeFi protocol')}</div>
          <div class="tv-h1">${L('把 HACD 的流动性<br>真正释放出来', 'Unlocking HACD<br>liquidity')}</div>
          <div class="tv-p">${L('存入 HACD 铸造 hacds，随时赎回。全程链上，无托管，可验证。', 'Deposit HACD to mint hacds, redeem anytime. Fully on-chain, non-custodial, verifiable.')}</div>
          <div class="tv-btn" id="tvFocus">${L('进入应用 →', 'Launch app →')}</div>
        </div>`;
        break;
      case 'enter':
        body = `<div class="tv-hero tv-enter">
          <div class="tv-h1">${L('控制台', 'Console')}</div>
          <div class="tv-note">${L('公开查看模式 · 未连接钱包也能看协议与池子数据', 'Public view mode · protocol and pool data visible without a wallet')}</div>
          <div class="tv-kpis">
            <div class="tv-kpi"><span>${L('池价', 'Pool price')}</span><b id="tvFocus">1.7e-8</b></div>
            <div class="tv-kpi"><span>${L('流通 hacds', 'Circulating hacds')}</span><b>5.96e15</b></div>
            <div class="tv-kpi"><span>${L('池 HAC', 'Pool HAC')}</span><b>128.4</b></div>
          </div>
          <div class="tv-note dim">${L('顶栏右侧：连接钱包 / 刷新', 'Top bar: Connect wallet / Refresh')}</div>
        </div>`;
        break;
      case 'proto':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('协议状态（公开）', 'Protocol status (public)')}</div>
          <div class="tv-rows" id="tvFocus">
            <div><span>${L('实际流通 hacds', 'Circulating hacds')}</span><b>5,963,298,700,000,000</b></div>
            <div><span>${L('已存入 HACD 兑换总量', 'Total minted via HACD')}</span><b>5,963,298,700,000,000</b></div>
            <div><span>${L('已回收销毁（通缩）', 'Burned (deflation)')}</span><b>0</b></div>
            <div><span>${L('AMM 池 HAC / hacds', 'AMM pool HAC / hacds')}</span><b>128.4 / 7.4e9</b></div>
            <div><span>${L('覆盖率 / 储备', 'Coverage / reserve')}</span><b>102.4% / 41.2 HAC</b></div>
          </div>
        </div>`;
        break;
      case 'connect':
        body = `<div class="tv-topbar-demo">
          <span>${L('控制台', 'Console')}</span>
          <button class="tv-btn" id="tvFocus">${L('连接钱包', 'Connect Wallet')}</button>
        </div>
        <div class="tv-card">
          <div class="tv-card-hd">MoneyNex</div>
          <div class="tv-rows">
            <div><span>${L('请求', 'Request')}</span><b>${L('连接网站', 'Connect site')}</b></div>
            <div><span>${L('可见信息', 'Visible info')}</span><b>${L('仅地址，不含私钥', 'Address only, no private key')}</b></div>
            <div><span>${L('签名', 'Signing')}</span><b>${L('在插件里确认', 'Approved in extension')}</b></div>
          </div>
          <div class="tv-note">${L('网站只构建交易体，签名与广播都在钱包里完成。', 'The site only builds transactions; signing and broadcasting happen in the wallet.')}</div>
        </div>`;
        break;
      case 'pool':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('合约池 → 赎回', 'Contract pool → Redeem')}</div>
          <div class="tv-filter" id="tvFocus">${L('形状', 'Shape')} ▾　${L('样式', 'Style')} ▾　${L('最低分', 'Min score')} [0]　${L('排序', 'Sort')} ▾　${L('清除', 'Clear')}</div>
          <div class="tv-diamond-grid">
            <div class="tv-diamond">◆<br>AAAAAA</div><div class="tv-diamond">◆<br>BBBBBB</div>
            <div class="tv-diamond">◆<br>CCCCCC</div><div class="tv-diamond">◆<br>DDDDDD</div>
          </div>
          <div class="tv-note">${L('点钻石看详情与评分；填名字即可赎回（一次一颗）。', 'Click a diamond for score and details; redeem by name (one at a time).')}</div>
        </div>`;
        break;
      case 'mint':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('我的钻石 → 存入', 'My diamonds → Deposit')}</div>
          <div class="tv-filter">${L('全选', 'All')}　${L('清空', 'Clear')}　${L('加载我的钻石', 'Load my diamonds')}</div>
          <div class="tv-diamond-grid">
            <div class="tv-diamond picked">◆<br>AAAAAA</div><div class="tv-diamond picked">◆<br>BBBBBB</div><div class="tv-diamond">◆<br>CCCCCC</div>
          </div>
          <div class="tv-note">${L('已选 2 颗 · 预计铸出 ≈ 3.55 亿 hacds', '2 selected · est. ≈ 355M hacds')}</div>
          <div class="tv-btn primary" id="tvFocus">${L('批量存入兑换', 'Deposit in batch')}</div>
        </div>`;
        break;
      case 'fund':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('资金：合约内资产 ⇄ 链上资产', 'Funds: in-contract ⇄ on-chain')}</div>
          <div class="tv-rows">
            <div><span>${L('合约内 HAC 积分', 'HAC points in contract')}</span><b>12.5 HAC</b></div>
            <div><span>${L('合约内 hacds 配额（due）', 'hacds quota (due)')}</span><b id="tvFocus">355,000,000</b></div>
          </div>
          <div class="tv-actions">
            <span class="tv-btn">${L('充 HAC', 'Deposit HAC')}</span><span class="tv-btn">${L('提 HAC', 'Withdraw HAC')}</span>
            <span class="tv-btn primary">${L('领取 hacds', 'Claim hacds')}</span><span class="tv-btn">${L('充 hacds', 'Deposit hacds')}</span>
          </div>
          <div class="tv-note">${L('只有「领取」后才是你地址里的标准链上资产。', 'Only after claiming is it a standard on-chain asset at your address.')}</div>
        </div>`;
        break;
      case 'swap':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('AMM 兑换', 'AMM Swap')}</div>
          <div class="tv-swap">
            <div class="tv-swap-row"><span>${L('投入', 'Pay')}</span><b>1 HAC</b></div>
            <div class="tv-swap-arrow">⇅</div>
            <div class="tv-swap-row"><span>${L('得到', 'Receive')}</span><b id="tvFocus">≈ 56,800,000 hacds</b></div>
          </div>
          <div class="tv-rows">
            <div><span>${L('池价', 'Pool price')}</span><b>1.7e-8 HAC/hacds</b></div>
            <div><span>${L('最小得到（滑点保护）', 'Min received (slippage)')}</span><b>56,516,000</b></div>
          </div>
        </div>`;
        break;
      case 'liquidity':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('加流动性', 'Add liquidity')}</div>
          <div class="tv-swap">
            <div class="tv-swap-row"><span>HAC</span><b>1 HAC</b></div>
            <div class="tv-swap-arrow">${L('自动配平 ⇅', 'Auto-balanced ⇅')}</div>
            <div class="tv-swap-row"><span>hacds</span><b id="tvFocus">56,800,000</b></div>
          </div>
          <div class="tv-note">${L('手续费 80% 分给 LP · 撤池先领奖励再撤流动性。', '80% of fees to LPs · claim rewards before removing liquidity.')}</div>
        </div>`;
        break;
      case 'loan':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('借贷', 'Lending')}</div>
          <div class="tv-rows" id="tvFocus">
            <div><span>${L('我的抵押', 'My collateral')}</span><b>355,000,000 hacds</b></div>
            <div><span>${L('我的债务', 'My debt')}</span><b>0 HAC</b></div>
            <div><span>${L('健康度', 'Health')}</span><b style="color:var(--green)">${L('安全', 'Safe')}</b></div>
            <div><span>${L('可借上限（50% LTV）', 'Max borrow (50% LTV)')}</span><b>0.42 HAC</b></div>
          </div>
          <div class="tv-actions">
            <span class="tv-btn">${L('追加抵押', 'Add collateral')}</span><span class="tv-btn primary">${L('借出', 'Borrow')}</span><span class="tv-btn">${L('还款', 'Repay')}</span>
          </div>
          <div class="tv-note">${L('清算线 160% 抵押率，无宽限期；别借满。', 'Liquidation at 160% collateral ratio, no grace period; do not max out.')}</div>
        </div>`;
        break;
      case 'history':
        body = `<div class="tv-card">
          <div class="tv-card-hd">${L('交易记录', 'History')}</div>
          <div class="tv-filter" id="tvFocus">${L('全部', 'All')} ▾　${L('池交易', 'Pool trades')}　HACD</div>
          <div class="tv-rows">
            <div><span>${L('存入 HACD', 'Deposit HACD')}</span><b>AAAAAA → 3.55 亿 hacds</b></div>
            <div><span>${L('兑换', 'Swap')}</span><b>1 HAC → 56.8M hacds</b></div>
            <div><span>${L('领取 hacds', 'Claim hacds')}</span><b>355,000,000 → ${L('链上', 'on-chain')}</b></div>
          </div>
          <div class="tv-note">${L('每笔都能在区块浏览器核对；官网不托管资产、不碰私钥。', 'Every transaction is verifiable on-chain; the site never custody assets or touch keys.')}</div>
        </div>`;
        break;

      /* ---- 案例 1：HAC + HACD → LP → 奖励 → 主网 ---- */
      case 'case1':
        body = `<div class="tv-case">
          <div class="tv-case-hd">${L('案例一 · 完整的流动性收益路径', 'Case 1 · Complete liquidity yield path')}</div>
          <div class="tv-flow" id="tvFocus">
            <div class="tv-flow-step"><b>1 ${L('资金页', 'Funds')}</b><span>${L('充 HAC 进合约', 'Deposit HAC into contract')}</span></div>
            <div class="tv-flow-step"><b>2 HACD</b><span>${L('存钻石 → hacds 配额', 'Deposit diamonds → hacds quota')}</span></div>
            <div class="tv-flow-step"><b>3 ${L('流动性', 'Liquidity')}</b><span>${L('HAC + hacds 加池 → LP', 'Add HAC + hacds → LP')}</span></div>
            <div class="tv-flow-step"><b>4 ${L('领奖励', 'Claim rewards')}</b><span>${L('累积 HAC + hacds', 'Accrued HAC + hacds')}</span></div>
            <div class="tv-flow-step"><b>5 ${L('回主网', 'To mainnet')}</b><span>${L('提 HAC / 领 hacds 到地址', 'Withdraw HAC / claim hacds')}</span></div>
          </div>
          <div class="tv-note">${L('撤池前先点「领取 LP 奖励」；钱包把结算与撤池拆成两笔交易。', 'Claim LP rewards before removing liquidity; the wallet splits settlement and removal into two transactions.')}</div>
        </div>`;
        break;

      /* ---- 案例 2：存 HACD → 配额赎回池内其它 HACD ---- */
      case 'case2':
        body = `<div class="tv-case">
          <div class="tv-case-hd">${L('案例二 · 用配额换池里的钻石', 'Case 2 · Redeem a pool diamond with quota')}</div>
          <div class="tv-flow" id="tvFocus">
            <div class="tv-flow-step"><b>1 ${L('存入', 'Deposit')}</b><span>${L('我的钻石 → 批量存入', 'My diamonds → deposit')}</span></div>
            <div class="tv-flow-step"><b>2 ${L('得配额', 'Get quota')}</b><span>${L('合约内 hacds', 'In-contract hacds')}</span></div>
            <div class="tv-flow-step"><b>3 ${L('挑钻石', 'Pick diamond')}</b><span>${L('加载合约池 → 看评分', 'Load pool → check score')}</span></div>
            <div class="tv-flow-step"><b>4 ${L('赎回', 'Redeem')}</b><span>${L('填名字 → 确认溢价 → 签名', 'Enter name → confirm premium → sign')}</span></div>
            <div class="tv-flow-step"><b>5 ${L('到账', 'Received')}</b><span>${L('那颗 HACD 到你的地址', 'The HACD arrives at your address')}</span></div>
          </div>
          <div class="tv-note">${L('赎回一次一颗；高分钻石有挑钻溢价，签名前会显示成本。', 'One diamond per redemption; high-score diamonds carry a premium shown before signing.')}</div>
        </div>`;
        break;

      /* ---- 案例 3：存 HACD → 领取 hacds 到主网 ---- */
      case 'case3':
        body = `<div class="tv-case">
          <div class="tv-case-hd">${L('案例三 · 钻石变可转账资产', 'Case 3 · Diamonds to transferable assets')}</div>
          <div class="tv-flow" id="tvFocus">
            <div class="tv-flow-step"><b>1 ${L('加载', 'Load')}</b><span>${L('我的钻石', 'My diamonds')}</span></div>
            <div class="tv-flow-step"><b>2 ${L('存入', 'Deposit')}</b><span>${L('勾选 → 批量存入合约', 'Select → deposit in batch')}</span></div>
            <div class="tv-flow-step"><b>3 ${L('得配额', 'Get quota')}</b><span>${L('合约内 hacds（due）', 'In-contract hacds (due)')}</span></div>
            <div class="tv-flow-step"><b>4 ${L('领取', 'Claim')}</b><span>${L('资金页 → 领取 hacds → 签名', 'Funds → Claim hacds → sign')}</span></div>
            <div class="tv-flow-step"><b>5 ${L('主网地址', 'Mainnet address')}</b><span>${L('标准资产，可自由转账', 'Standard asset, freely transferable')}</span></div>
          </div>
          <div class="tv-note">${L('存入不等于到账；「领取」这一步不能少。', 'Depositing is not receiving; do not skip the Claim step.')}</div>
        </div>`;
        break;

      case 'end':
        body = `<div class="tv-hero">
          <div class="tv-h1">${L('开始使用', 'Start using hacds')}</div>
          <div class="tv-rows">
            <div><span>${L('私钥', 'Private key')}</span><b>${L('自己保管，不存官网', 'Keep it yourself, never on this site')}</b></div>
            <div><span>${L('大额', 'Large amounts')}</span><b>${L('用 PC 钱包 / 安卓应用', 'Use the PC wallet / Android app')}</b></div>
            <div><span>${L('详细步骤', 'Detailed steps')}</span><b>${L('看官网「操作说明书」', 'See the User Guide')}</b></div>
          </div>
          <div class="tv-btn primary" id="tvFocus">${L('进入应用 →', 'Launch app →')}</div>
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
  let speechSeq = 0;
  let tlang = 'zh';               // 'zh' | 'en'

  const $ = s => document.querySelector(s);
  const stage = () => $('#tvStage');
  const synth = () => (typeof window.speechSynthesis !== 'undefined' ? window.speechSynthesis : null);
  const isEn = () => tlang === 'en';

  function pickVoice(lang) {
    const s = synth(); if (!s) return null;
    const vs = s.getVoices() || [];
    if (/^zh/i.test(lang)) {
      return vs.find(v => /^zh[-_]?CN/i.test(v.lang)) || vs.find(v => /^zh/i.test(v.lang)) || null;
    }
    return vs.find(v => /^en[-_]?US/i.test(v.lang)) || vs.find(v => /^en/i.test(v.lang)) || null;
  }

  function cancelSpeech() {
    speechSeq++;
    const s = synth();
    if (s) { try { s.cancel(); } catch (e) { /* ignore */ } }
  }

  /** 按句读切分，逐句朗读；每句 onend 驱动下一句，避免长文被 Chrome 15s 截断。 */
  function splitNarr(text) {
    const out = []; let buf = '';
    for (const ch of String(text)) {
      buf += ch;
      if ('。！？!?；;'.indexOf(ch) >= 0) { out.push(buf.trim()); buf = ''; }
    }
    if (buf.trim()) out.push(buf.trim());
    return out.filter(Boolean);
  }

  function speak(text, lang, onDone) {
    const s = synth();
    const seq = ++speechSeq;
    if (!voiceOn || !s) { onDone(); return; }

    const parts = splitNarr(text);
    let idx = 0, finished = false, keep = null;

    const finish = () => {
      if (finished || seq !== speechSeq) return;
      finished = true;
      if (keep) { clearInterval(keep); keep = null; }
      onDone();
    };

    const speakPart = () => {
      if (finished || seq !== speechSeq) return;
      if (idx >= parts.length) { finish(); return; }
      const part = parts[idx++];
      let done = false;
      const partDone = () => { if (done) return; done = true; setTimeout(speakPart, 140); };
      try {
        const u = new SpeechSynthesisUtterance(part);
        const v = pickVoice(lang);
        if (v) u.voice = v;
        u.lang = lang; u.rate = rate; u.pitch = 1;
        u.onend = partDone; u.onerror = partDone;
        s.speak(u);
        // 兜底：onend 不触发时也能继续（按字数给足时间）
        setTimeout(partDone, Math.max(3000, part.length * 400 / rate));
      } catch (e) { partDone(); }
    };

    // Chrome 长时间朗读静默 bug：定时 pause/resume 保活
    keep = setInterval(() => {
      if (finished || seq !== speechSeq) { clearInterval(keep); return; }
      try { if (s.speaking && !s.paused) { s.pause(); s.resume(); } } catch (e) { /* ignore */ }
    }, 4000);

    try { s.cancel(); } catch (e) { /* ignore */ }
    setTimeout(speakPart, 80);
  }

  function renderStep() {
    cancelSpeech();
    clearTimeout(timer);
    const st = STEPS[cur];
    if (stage()) stage().innerHTML = stageHtml(st.scene, isEn());
    const pg = $('#tvPage');
    if (pg) pg.textContent = (isEn() ? 'Step ' : '步骤 ') + (cur + 1) + ' / ' + STEPS.length;
    const conn = $('#tvConn');
    if (conn && (st.scene === 'connect' || ['mint','fund','swap','liquidity','loan','history','case1','case2','case3'].indexOf(st.scene) >= 0)) {
      conn.textContent = isEn() ? 'Connected' : '已连接';
    }
    if ($('#tvSubZh')) $('#tvSubZh').textContent = st.zh;
    if ($('#tvSubEn')) $('#tvSubEn').textContent = st.en;
    const bar = $('#tvSubtitle');
    if (bar) {
      bar.classList.toggle('hidden', !subtitlesOn);
      bar.classList.toggle('en-first', isEn());
    }
    const focus = $('#tvFocus');
    if (focus) focus.classList.add('spotlight');
    const fill = $('#tvProgressFill');
    if (fill) fill.style.width = ((cur + 1) / STEPS.length * 100) + '%';
    const label = $('#tvCounter');
    if (label) label.textContent = (cur + 1) + ' / ' + STEPS.length;
    document.querySelectorAll('.tv-step').forEach((el, i) => el.classList.toggle('on', i === cur));
    if (playing) {
      speak(isEn() ? st.narrEn : st.narrZh, isEn() ? 'en-US' : 'zh-CN',
        () => { if (playing) timer = setTimeout(next, 900); });
    }
  }

  function next() { if (cur >= STEPS.length - 1) { pause(); return; } cur++; renderStep(); }
  function prev() { if (cur <= 0) return; cur--; renderStep(); }
  function play() {
    playing = true;
    const b = $('#btnPlay'); if (b) b.textContent = isEn() ? '⏸ Pause' : '⏸ 暂停';
    renderStep();
  }
  function pause() {
    playing = false;
    cancelSpeech(); clearTimeout(timer);
    const b = $('#btnPlay'); if (b) b.textContent = isEn() ? '▶ Play' : '▶ 播放';
  }
  function togglePlay() { playing ? pause() : play(); }

  function buildSteps() {
    const wrap = $('#tvSteps'); if (!wrap) return;
    wrap.innerHTML = STEPS.map((s, i) =>
      '<button class="tv-step" data-i="' + i + '">' + (i + 1) + ' · ' +
      (isEn() ? s.en : s.zh).slice(0, 22) + '…</button>').join('');
    wrap.querySelectorAll('.tv-step').forEach(b => {
      b.addEventListener('click', () => {
        cur = Number(b.dataset.i);
        renderStep();
        if (!playing) play();
      });
    });
  }

  function applyLangUI() {
    const zh = $('#btnLangZh'), en = $('#btnLangEn');
    if (zh) zh.classList.toggle('on', !isEn());
    if (en) en.classList.toggle('on', isEn());
    const voice = $('#btnVoice');
    if (voice) voice.textContent = voiceOn ? (isEn() ? '🔊 Voice' : '🔊 语音') : (isEn() ? '🔇 Muted' : '🔇 静音');
    const sub = $('#btnSub');
    if (sub) sub.textContent = subtitlesOn ? (isEn() ? 'Subtitles on' : '字幕 开') : (isEn() ? 'Subtitles off' : '字幕 关');
    const play = $('#btnPlay');
    if (play) play.textContent = playing ? (isEn() ? '⏸ Pause' : '⏸ 暂停') : (isEn() ? '▶ Play' : '▶ 播放');
    const prev = $('#btnPrev'); if (prev) prev.textContent = isEn() ? '◀ Prev' : '◀ 上一步';
    const next = $('#btnNext'); if (next) next.textContent = isEn() ? 'Next ▶' : '下一步 ▶';
    const restart = $('#btnRestart'); if (restart) restart.textContent = isEn() ? '↻ Replay' : '↻ 重播';
    const rateLbl = $('.tv-rate'); if (rateLbl) rateLbl.firstChild.textContent = isEn() ? 'Speed ' : '语速 ';
  }

  function setLang(lang) {
    tlang = (lang === 'en') ? 'en' : 'zh';
    try { localStorage.setItem('hacds.tutorial.lang', tlang); } catch (e) { /* ignore */ }
    if (window.I18N && window.I18N.setLang) window.I18N.setLang(tlang);
    applyLangUI();
    buildSteps();
    renderStep();
  }

  document.addEventListener('DOMContentLoaded', () => {
    let initial = 'zh';
    try {
      const q = new URLSearchParams(location.search).get('lang');
      const saved = localStorage.getItem('hacds.tutorial.lang');
      if (q === 'en' || q === 'zh') initial = q;
      else if (saved === 'en' || saved === 'zh') initial = saved;
    } catch (e) { /* ignore */ }
    tlang = initial;
    if (window.I18N && window.I18N.setLang) window.I18N.setLang(tlang);
    applyLangUI();
    buildSteps();
    renderStep();

    const on = (sel, fn) => { const e = $(sel); if (e) e.addEventListener('click', fn); };
    on('#btnPlay', togglePlay);
    on('#btnNext', next);
    on('#btnPrev', prev);
    on('#btnRestart', () => { cur = 0; play(); });
    on('#btnLangZh', () => setLang('zh'));
    on('#btnLangEn', () => setLang('en'));
    on('#btnVoice', () => { voiceOn = !voiceOn; if (!voiceOn) cancelSpeech(); applyLangUI(); });
    on('#btnSub', () => {
      subtitlesOn = !subtitlesOn;
      const bar = $('#tvSubtitle');
      if (bar) bar.classList.toggle('hidden', !subtitlesOn);
      applyLangUI();
    });
    const rateSel = $('#tvRate');
    if (rateSel) rateSel.addEventListener('change', () => { rate = Number(rateSel.value) || 1; if (playing) renderStep(); });

    document.addEventListener('keydown', e => {
      if (e.key === ' ' && e.target === document.body) { e.preventDefault(); togglePlay(); }
      if (e.key === 'ArrowRight') next();
      if (e.key === 'ArrowLeft') prev();
    });
  });

  window.HacdsTutorial = {
    play, pause, next, prev, setLang,
    get step() { return cur; },
    get lang() { return tlang; },
    get steps() { return STEPS.length; },
  };
})();
