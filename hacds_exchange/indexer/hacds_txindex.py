#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
hacds_txindex.py —— 合约交易明细索引（2026-12-12）

为什么需要
----------
钱包原来自己扫链找「和合约相关的交易」：2000 块要 50 秒，因为每笔交易
都要发一次 HTTP 请求。区块浏览器之所以快，是因为它**自建索引库**，
不是节点自带这个能力（我把 fullnode 的全部 API 路由列过，没有任何
「按地址查交易历史」的接口）。

本模块就是这个索引层：索引器常驻跑着，把合约相关交易持久化到本地，
钱包查询变成一次 HTTP GET，毫秒级。

设计
----
1. **一次扫到底**：从合约部署高度开始（默认 806000，可用 --from 覆盖），
   一直追到链头。首次约几十分钟（取决于窗口大小），之后只处理新增块。

2. **按块推进、可中断**：每扫完一批就把 last_height 落盘。
   进程被杀、节点重启都不会丢进度，下次从断点继续。

3. **只存和合约相关的**：HAC 转账、HACD 转账、合约调用。
   无关交易直接丢弃，库不会膨胀。

4. **分类在写入时算好**：把 action 翻译成 'swap' / 'hacd-in' / 'lp-add' …
   界面直接用，不必每次重算。

5. **SQLite 存储**：单文件、零运维、支持索引查询。
   地址查询走 idx_ts / idx_kind 索引，10 万条记录也是毫秒级。

表结构
------
    tx (
        hash TEXT, height INTEGER, ts INTEGER,
        kind TEXT,          -- swap / hacd-in / hacd-out / lp-add / ...
        fn TEXT,            -- 合约函数名（能解出时）
        amount TEXT, unit TEXT,
        amount_out TEXT, unit_out TEXT,
        is_zhu INTEGER,
        names TEXT,         -- HACD 钻石名（逗号分隔）
        counterparty TEXT,
        actor TEXT,         -- 交易发起人
        mine_of TEXT,       -- 这条记录属于哪个地址（用于按地址筛）
        PRIMARY KEY (hash, kind, height)
    )

用法
----
    python hacds_txindex.py --node http://127.0.0.1:8082 \
        --contract bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h \
        --db txindex.db --from 806000

    # 单独测试
    python hacds_txindex.py --once --to 806950
"""

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

# 默认库路径（同目录），索引器 import 时用
TXINDEX_DB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "txindex.db")

# ---------------------------------------------------------------------------
# selector 表：sha3_256(函数名)[:4]，值形如 'A:swap_hac_to_ds'
# 与钱包端 contract-decode.js 的表保持一致
# ---------------------------------------------------------------------------
def _sig(name):
    return hashlib.sha3_256(name.encode()).hexdigest()[:8]


_A_FNS = [
    'swap_hac_to_ds', 'swap_ds_to_hac', 'add_liquidity', 'remove_liquidity',
    'lp_harvest', 'pool_price', 'amm_reserves', 'amm_reserve_ds', 'lp_total',
    'lp_share_of', 'lp_pending_hac', 'lp_pending_ds',
    'deposit_hac', 'withdraw_hac', 'balance_ds', 'treasury_pending',
    'loan_add_collateral', 'loan_borrow', 'loan_repay', 'loan_liquidate',
    'loan_status', 'loan_debt_of', 'loan_coll_of', 'loan_coll_ratio',
    'quote_score', 'quote_redeem', 'hacd_count', 'hacd_score_total',
    'rent_keys', 'topup_keys', 'rent_key_len_at', 'rent_keys_group',
    'total_staked', 'coverage_ds', 'utilization_bps', 'providers',
    'reserve_hac', 'deficit_hac', 'reserve_ds', 'deficit_ds',
    'amm_ref', 'ref_refresh_view',
]
_B_FNS = [
    'claim', 'pay_rent', 'pay_rent_ahac', 'pay_rent_shares',
    'get_claimable', 'get_reserve', 'get_current_rpu', 'get_shares',
    'get_due', 'get_checkpoint', 'get_total_dividend', 'share_serial',
    'share_total', 'rent_ratio_bps', 'rpu_scale', 'ahac_group_count',
]

FN_BY_SIG = {}
for _n in _A_FNS:
    FN_BY_SIG[_sig(_n)] = 'A:' + _n
for _n in _B_FNS:
    FN_BY_SIG[_sig(_n)] = 'B:' + _n

FN_KIND = {
    'swap_hac_to_ds': 'swap', 'swap_ds_to_hac': 'swap',
    'add_liquidity': 'lp-add', 'remove_liquidity': 'lp-remove',
    'lp_harvest': 'lp-claim',
    'deposit_hac': 'hac-in', 'withdraw_hac': 'hac-out',
    'loan_borrow': 'loan', 'loan_repay': 'repay',
    'loan_add_collateral': 'coll-add', 'loan_liquidate': 'liquidate',
    'rent_keys': 'rent', 'topup_keys': 'rent',
    'claim': 'claim',
    'pay_rent': 'rent-other', 'pay_rent_ahac': 'rent-other',
    'pay_rent_shares': 'rent-other',
}

# 字节码指令的立即数长度。来源 vm/src/rt/bytecode.rs
OPC_PARAM_LEN = {
    0x12: 5, 0x13: 6,
    0x14: 5, 0x15: 5, 0x16: 5, 0x17: 5,
    0x18: 4, 0x19: 4, 0x1a: 4, 0x1b: 4, 0x1c: 4,
    0x20: 1, 0x21: 2,
    0x37: 1, 0x3b: 1, 0x45: 1, 0x49: 1,
    0x7b: 1, 0x7c: 1, 0x7f: 1,
    0x89: 2, 0x8a: 1, 0x8b: 2, 0x8c: 1, 0x8f: 1,
    0xca: 1, 0xcb: 1, 0xcc: 1, 0xcd: 1, 0xce: 1, 0xcf: 1,
    0xe0: 2, 0xe1: 1, 0xe2: 2, 0xe3: 2, 0xe4: 1, 0xe5: 2, 0xe6: 2, 0xf0: 2, 0xfd: 2,
}


def scan_calls(codes: bytes):
    """按 opcode 边界扫描字节码里的 CALLEXT/CALLTHIS，返回 selector 列表。

    ⚠ 不能用子串找 '1401' —— PBUF 里的 16 字节 u128 可能刚好含这两个字节。
    """
    out = []
    i, n = 0, len(codes)
    while i < n:
        op = codes[i]
        i += 1
        if op in (0x22, 0x23):                    # PBUF / PBUFL 变长
            klen = 1 if op == 0x22 else 2
            if i + klen > n:
                break
            ln = codes[i] if klen == 1 else (codes[i] << 8) | codes[i + 1]
            i += klen + ln
            continue
        plen = OPC_PARAM_LEN.get(op, 0)
        if i + plen > n:
            break
        imm = codes[i:i + plen]
        i += plen
        if 0x14 <= op <= 0x17:
            out.append(imm[1:5].hex())
        elif 0x18 <= op <= 0x1c:
            out.append(imm[0:4].hex())
    return out


def parse_params(hexstr: str):
    """从 codes 解出 u128 参数（PBUF 16 + CU128 序列）。"""
    s = hexstr[2:] if hexstr.startswith('0x') else hexstr
    try:
        buf = bytes.fromhex(s)
    except ValueError:
        return []
    out, i = [], 0
    while i + 18 <= len(buf):
        if buf[i] == 0x22 and buf[i + 1] == 0x10:
            out.append(int.from_bytes(buf[i + 2:i + 18], 'big'))
            i += 18
            if i < len(buf) and buf[i] == 0x34:
                i += 1
        else:
            i += 1
    return out


def parse_hacash(s):
    """'值:精度' → 十进制字符串（HAC = 值 / 10^(248-精度)）。"""
    if not s:
        return None
    s = str(s).strip()
    if ':' not in s:
        return s
    val, _, prec = s.partition(':')
    try:
        prec = int(prec)
    except ValueError:
        return s
    dec = 248 - prec
    v = val.strip()
    if dec <= 0:
        return v + '0' * (-dec)
    neg = v.startswith('-')
    if neg:
        v = v[1:]
    v = v.rjust(dec + 1, '0')
    return ('-' if neg else '') + v[:-dec] + '.' + v[-dec:]


# ---------------------------------------------------------------------------

class TxIndex:
    """合约交易明细索引。"""

    def __init__(self, node, contract, db_path, start_height=801000,
                 workers=8, log=print):
        self.node = node.rstrip('/')
        self.contract = contract
        self.db_path = db_path
        self.start_height = start_height
        # 合约 A 主网部署在 800000（白皮书 RPC 文档 + 部署清单双重确认）。
        # ⚠ 扫描起点必须 >= 这个值：
        #   第一轮旧合约 T1A8kaeW… 的函数签名与新版**完全相同**，
        #   selector 也相同，光看字节码分不出来。若从更低的高度扫，
        #   会把旧合约的交易全记成新合约的（实测 797773 就有 5 条误判）。
        self.deploy_height = 800000

        # 业务起点（2026-12-12 实测定位）：
        #   · 首次注池 add_liquidity 在 801040（部署者，2500 HAC + 1000亿 hacds）
        #   · 首次 HACD 存入 hacd-in 在 806758（比注池晚约 20 天）
        # 从 801000 起扫就够覆盖全部业务，比 800000 少扫 1000 块。
        self.business_start = 801000
        self.workers = workers
        self.log = log
        # ⚠ SQLite 连接不能跨线程共享（2026-12-12 实测踩坑）：
        #   HTTP handler 线程和后台扫描线程各自访问会抛
        #   "SQLite objects created in a thread can only be used in that same thread"。
        #   改成 thread-local：每个线程一条独立连接（WAL 模式支持多读一写）。
        self._local = threading.local()
        self._init_db()

    # ---- 存储 ----

    def _conn_get(self):
        c = getattr(self._local, 'conn', None)
        if c is None:
            c = sqlite3.connect(self.db_path, timeout=30)
            c.execute('PRAGMA journal_mode=WAL')
            c.execute('PRAGMA synchronous=NORMAL')
            self._local.conn = c
        return c

    def _init_db(self):
        c = self._conn_get()
        c.executescript('''
            CREATE TABLE IF NOT EXISTS meta (
                k TEXT PRIMARY KEY,
                v TEXT
            );
            CREATE TABLE IF NOT EXISTS tx (
                hash TEXT NOT NULL,
                height INTEGER NOT NULL,
                ts INTEGER,
                kind TEXT,
                fn TEXT,
                amount TEXT,
                unit TEXT,
                amount_out TEXT,
                unit_out TEXT,
                is_zhu INTEGER DEFAULT 0,
                names TEXT,
                counterparty TEXT,
                actor TEXT,
                PRIMARY KEY (hash, kind, height)
            );
            CREATE INDEX IF NOT EXISTS idx_height ON tx(height);
            CREATE INDEX IF NOT EXISTS idx_ts ON tx(ts DESC);
            CREATE INDEX IF NOT EXISTS idx_kind ON tx(kind);
        ''')
        c.commit()

    def last_height(self):
        c = self._conn_get()
        row = c.execute("SELECT v FROM meta WHERE k='last_height'").fetchone()
        return int(row[0]) if row else 0

    def _set_last_height(self, h):
        c = self._conn_get()
        c.execute("INSERT OR REPLACE INTO meta(k,v) VALUES('last_height',?)", (str(h),))
        c.commit()

    # ---- 网络 ----

    def _get(self, path, timeout=8):
        url = self.node + path
        for _ in range(2):
            try:
                with urllib.request.urlopen(url, timeout=timeout) as r:
                    return json.loads(r.read().decode('utf-8'))
            except Exception:
                time.sleep(0.3)
        return None

    def _head(self):
        d = self._get('/query/latest')
        return d.get('height') if d else None

    # ---- 分类 ----

    def classify(self, tx):
        """把一笔链上交易翻译成若干条记录。"""
        out = []
        me = self.contract
        main = tx.get('main_address') or ''
        blk = tx.get('block') or {}
        base = {
            'hash': tx.get('hash'),
            'height': blk.get('height'),
            'ts': blk.get('timestamp'),
            'actor': main,
            'counterparty': '',
            'amount': '', 'unit': '',
            'amount_out': '', 'unit_out': '',
            'is_zhu': 0, 'names': '', 'fn': '',
        }

        for a in (tx.get('actions') or []):
            kind = int(a.get('kind') or 0)

            # ---- kind 44：合约调用 ----
            if kind == 44:
                # 部署高度之前不可能有本合约的调用，直接跳过
                if (blk.get('height') or 0) < self.deploy_height:
                    continue
                codes = str(a.get('codes') or '')

                # 2026-12-12：A+B 双重过滤
                #
                # A. 排除官方 DEX 模板：链上还有别的 DEX 池子
                #    （如 T3w9aYRJUo3eNaduCTuUuk5JD6VwBijii），它们的
                #    add_liquidity / remove_liquidity selector 与我们的完全相同，
                #    光看字节码分不出来。识别特征：codes 里含
                #    "hcash/dex-template" 段（base64 编码的参数 JSON 里）。
                #
                # B. 参数结构必须匹配：只收 4 个 u128 的简单调用。
                #    解不出参数的复杂结构（PBUF + JSON）一律跳过 ——
                #    既然拿不到金额，记下来也没有信息量。
                try:
                    _raw = codes[2:] if codes.startswith('0x') else codes
                    _bytes = bytes.fromhex(_raw)
                    _txt = _bytes.decode('latin-1', errors='ignore')
                    if 'dex-template' in _txt or 'HCASHDEX' in _txt:
                        continue          # 别的 DEX，跳过
                except Exception:
                    pass
                selectors = scan_calls(bytes.fromhex(codes[2:] if codes.startswith('0x') else codes))
                fn = ''
                for sel in selectors:
                    tagged = FN_BY_SIG.get(sel)
                    if tagged and tagged.startswith('A:'):
                        fn = tagged[2:]
                        break
                if not fn:
                    continue                        # 不是合约 A 的调用，跳过
                params = parse_params(codes)
                cat = FN_KIND.get(fn, 'contract-call')

                # 2026-12-12：两个方向用不同的 kind，界面才能显示准确标题
                #   swap-buy  = 用 HAC 买 hacds
                #   swap-sell = 卖 hacds 换 HAC
                if fn == 'swap_hac_to_ds' and len(params) >= 3:
                    rec = dict(base, kind='swap-buy', fn=fn,
                               amount=str(params[0]), unit='HAC',
                               amount_out=str(params[1]), unit_out='hacds',
                               is_zhu=1, counterparty=me)
                    out.append(rec)
                elif fn == 'swap_ds_to_hac' and len(params) >= 3:
                    rec = dict(base, kind='swap-sell', fn=fn,
                               amount=str(params[0]), unit='hacds',
                               amount_out=str(params[1]), unit_out='HAC',
                               is_zhu=1, counterparty=me)
                    out.append(rec)
                elif fn in ('add_liquidity', 'remove_liquidity') and len(params) == 4:
                    is_add = (fn == 'add_liquidity')
                    rec = dict(base, kind=('lp-add' if is_add else 'lp-remove'), fn=fn,
                               amount=str(params[0] if is_add else params[2]),
                               unit=('HAC' if is_add else 'LP'),
                               amount_out=(str(params[1]) if is_add else ''),
                               unit_out=('hacds' if is_add else ''),
                               is_zhu=(1 if is_add else 0), counterparty=me)
                    out.append(rec)
                else:
                    # B：解不出参数的流动性调用直接丢弃（没有信息量）
                    if fn in ('add_liquidity', 'remove_liquidity'):
                        continue
                    # ⚠ rent / topup 的参数是「钻石编号,续租块数」，
                    #   不是钻石名（2026-12-12 修）。
                    #   原来一律塞进 names，前端按钻石名渲染，
                    #   界面上就出现「合约交互　23,300」—— 用户完全看不懂。
                    #   这类运维操作本来也不该出现在钱包流水里，
                    #   参数不写 names，交给前端按「续租」单独展示。
                    _is_rent = (cat in ('rent', 'rent-other'))
                    if _is_rent and len(params) >= 2:
                        # 参数含义：钻石编号, 续租块数。存成可读文本，
                        # 前端直接显示「续租 3000 块」，不再当成钻石名。
                        rec_extra = {'amount': str(params[1]), 'unit': '块'}
                    else:
                        rec_extra = {}
                    out.append(dict(base, kind=cat, fn=fn,
                                    counterparty=me,
                                    names='' if _is_rent
                                          else (','.join(map(str, params)) if params else ''),
                                    **rec_extra))
                continue

            # ---- kind 6 / 7：HACD 转账 ----
            #
            # ⚠ 2026-12-12 关键修正：HACD 转入**合约**用的是 kind=7，
            #   不是 kind=6！实测：
            #     kind=6 普通地址 ↔ 普通地址
            #     kind=7 {to: 合约, diamonds: "A,B,C..."}  ← 存入合约
            #   只处理 kind=6 会漏掉全部存入（实测池里有 118 颗，
            #   索引里只有 1 条 hacd-in）。
            #
            # 两种 kind 的字段结构完全相同（from/to/diamonds），
            # 合并处理：按 to/from 是否等于合约地址判断方向。
            if kind in (6, 7):
                frm = a.get('from') or ''
                to = a.get('to') or ''
                names = str(a.get('diamonds') or a.get('names') or a.get('name') or '')
                nm_list = [x for x in names.replace(',', ' ').split() if x]
                if to == me:
                    cat, cp = 'hacd-in', me
                elif frm == me:
                    # 合约赎回给用户：对手方是收款地址，不是合约自己
                    cat, cp = 'hacd-out', to
                else:
                    continue
                out.append(dict(base, kind=cat,
                                amount=str(len(nm_list) or 1), unit='HACD',
                                names=','.join(nm_list), counterparty=cp))
                continue

            # ---- kind 1：普通 HAC 转账 ----
            #
            # ⚠ 这里的 me 是**合约地址**，不是钱包用户（2026-12-12 修）。
            #   原来的判断把「用户往合约转 HAC」归成 'hac-recv'（转入 HAC），
            #   counterparty 还写成发起人自己 —— 于是用户钱包里出现
            #   「转入 HAC 4900，来自我自己」，看着像别人给他转了钱，
            #   实际是他充值进合约。语义完全反了。
            #
            #   合约视角只有两个方向：
            #     to == 合约     → 用户存进合约   → 'hac-in'（存入 HAC）
            #     main == 合约   → 合约转出给用户 → 'hac-out'（取出 HAC）
            #   counterparty 一律记**对手方**：存入时是合约，取出时是收款地址。
            if kind == 1:
                to = a.get('to') or ''
                amt = parse_hacash(a.get('hacash'))
                try:
                    va = float(amt or 0)
                except (TypeError, ValueError):
                    va = 0
                if to == me:
                    # 存进合约。main == me 是合约自己转自己（几乎不存在），同样按存入记。
                    out.append(dict(base, kind='hac-in', amount=amt or '', unit='HAC',
                                    counterparty=me))
                elif main == me:
                    # 合约转出 → 用户提回链上
                    if va >= 0.0001:
                        out.append(dict(base, kind='hac-out', amount=amt or '', unit='HAC',
                                        counterparty=to))
                else:
                    # ⚠ 普通地址之间的 HAC 转账（2026-12-11 补）。
                    #
                    # 原来这里什么都不记 —— 上面的两个分支一个要求 to==合约、
                    # 一个要求 main==合约，两个普通地址之间的转账两头都不满足，
                    # 直接被丢掉了。
                    #
                    # 实测：地址 12xapCsTx... 有三笔「转给其他地址」的 HAC
                    # 从钱包历史里凭空消失（807018 转 keeper 10 HAC、
                    # 807453 转 113STzkQ 5 HAC 等）。
                    #
                    # 这不是合约事件，但钱包要展示自己的资金进出，一样得记。
                    # `main` 是发起人：main==某人 → 他转出；他不等于双方时
                    # 说明是别人的转账，与本条记录无关（actor 已记在 base 里）。
                    # 阈值 0.01 HAC。
                    #
                    # 比 hac-recv 的 0.0001 高两个数量级 —— 普通地址间转账是全网的，
                    # 链上有人用 0.00001 HAC 批量刷地址试探，全收进来会污染流水。
                    # 实测 4400 块产出约 1300 条，绝大多数是 0.01 HAC 的批量浇水
                    # （块 807348 一个块里就有十几笔），量虽大但金额区间清晰，
                    # 保留它们可以看到完整的资金流向。
                    if va >= 0.01:
                        out.append(dict(base, kind='hac-send', amount=amt or '', unit='HAC',
                                        counterparty=to))
                continue

            # ---- kind 17 / 18 / 19：链上资产转账（三种格式）----
            #
            # Hacash 把资产转账拆成三个 kind，字段不同：
            #   kind 17  TransferAssetTo     {to,   asset}   只有收款方
            #   kind 18  TransferAssetFrom   {from, asset}   只有付款方
            #   kind 19  TransferAssetFromTo {from, to, asset}
            #
            # ⚠ 2026-12-11：原来三个都没处理。补的时候只加了 19，
            #   实测还是漏 —— 地址 12xapCsTx... 转出 hacds 用的是 kind=17
            #   （txbuild 默认走 To 格式），两笔预测性地没进索引。
            #
            #   识别方式：付款方 = from 字段，没有就用 tx.main_address；
            #   收款方 = to 字段。这样三种格式都能统一处理。
            #
            # ⚠ 2026-12-11 补漏：原来 txindex 只处理 44 / 6 / 7 / 1，完全跳过了
            #   资产转账。而「从合约提现 hacds 到钱包」正是 kind=19 ——
            #   结果钱包交易历史里永远看不到提现记录。
            #
            #   实测：地址 12xapCsTx... 链上有 99,999,999 hacds 的资产余额
            #   （从合约配额提现出来的），但 txlist 查出来只有「充值 300 HAC」
            #   和「买入 hacds」两笔，提现那笔凭空消失。
            #
            #   注意与 hacds_indexer.py 的区别：
            #     那边记的是**续租台账**（地址 → 是否要续租键）
            #     这边记的是**交易流水**（钱包要展示的明细）
            #   两者用的字段不同，不能互相替代 —— 之前只修了索引器，漏了 txindex。
            if kind in (17, 18, 19):
                # kind 17 没有 from → 付款方就是交易发起人
                frm = a.get('from') or main or ''
                to = a.get('to') or ''
                ast = a.get('asset') or {}
                try:
                    serial = int(ast.get('serial') or 0)
                except (TypeError, ValueError):
                    serial = 0
                # serial 4000 = hacds，4001 = HACDS-SHARE（金库股权）。
                # 其它 serial 是别人的资产，与我们无关。
                if serial not in (4000, 4001):
                    continue
                if serial == 4001:
                    unit, cat_in, cat_out = 'HACDS-SHARE', 'share-in', 'share-out'
                else:
                    unit, cat_in, cat_out = 'hacds', 'ds-in', 'ds-out'

                # 方向：from == 合约 → 从合约提出来（给我）；to == 合约 → 打进合约。
                # 两个都不是合约时是普通地址间转账，同样要记（钱包需要看自己的进出）。
                if frm == me:
                    out.append(dict(base, kind=cat_out, amount=str(ast.get('amount') or ''),
                                    unit=unit, counterparty=to))
                elif to == me:
                    out.append(dict(base, kind=cat_in, amount=str(ast.get('amount') or ''),
                                    unit=unit, counterparty=me))
                elif main == frm:
                    # 我转给别人：记转出，对手方是收款地址
                    out.append(dict(base, kind=cat_out, amount=str(ast.get('amount') or ''),
                                    unit=unit, counterparty=to))
                elif main == to:
                    # 别人转给我
                    out.append(dict(base, kind=cat_in, amount=str(ast.get('amount') or ''),
                                    unit=unit, counterparty=frm))
                continue

        return [r for r in out if r['hash'] and r['height']]

    # ---- 扫描 ----

    def scan_block(self, height):
        """扫描单个块，返回记录列表。

        ⚠ 块拿不到时**抛异常**，不能返回空列表（2026-12-12 修）。
          原来 `if not intro: return []` —— 节点超时/并发打满时 _get 返回 None，
           这一块就被当成「没有交易」跳过，而 sync() 里 `_set_last_height(end)`
           照常推进。结果：**这段历史永久丢失，之后也不会补扫**。
           实测服务器上 806500~806988 整段就这样丢光了
           （7 条 hacd-in、8 条 hacd-out 全没了）。

           现在抛异常 → sync() 中断 → lastHeight 停在安全的断点
           → 下轮从断点重扫。宁可重复扫一小段，也不能漏。
        """
        intro = self._get(f'/query/block/intro?height={height}&tx_hash_list=true')
        if not intro:
            raise RuntimeError(
                f'块 {height} 拉取失败（节点超时或 RPC 打满），本轮中止以免丢数据')
        hashes = intro.get('tx_hash_list') or []
        if not hashes:
            return []

        # ---- 密集块降速（2026-12-12）----
        #
        # 主网有一批"刷量块"：单块 999 笔普通转账，全与合约无关。
        # 实测 805600~805799 这 200 块里 48% 是 500+ 笔，合计 4.5 万笔
        # → 4.5 万次 HTTP 请求换来 **0 条记录**（命中率 0.000%）。
        # 整段历史 1390 块约 63 万次请求，会把节点 RPC 打爆；
        # 服务器上还有 Indexer 主线程在同时扫块，两边抢资源后
        # 速度从 105 块/秒崩到 42 块/秒，最终整个 txindex 线程停摆。
        #
        # 对策：交易数越多，并发压得越低。
        # 不丢任何数据 —— 每笔照常拉取、照常分类，只是放慢节奏。
        ntx = len(hashes)
        if ntx > 300:
            cov_workers = 3
        elif ntx > 100:
            cov_workers = 5
        else:
            cov_workers = self.workers

        def fetch(th):
            return self._get(f'/query/transaction?hash={th}&action=true')

        recs = []
        with ThreadPoolExecutor(max_workers=max(1, cov_workers)) as ex:
            for th, tx in zip(hashes, ex.map(fetch, hashes)):
                if not tx:
                    # ⚠ 单笔交易拉不到同样要中止（2026-12-12）。
                    #   原来 `continue` 跳过 —— 这一块的 intro 明知有这笔交易，
                    #   漏掉它等于少一条流水，而 lastHeight 照样推进，
                    #   以后不会再回来补。
                    raise RuntimeError(
                        f'块 {height} 的交易 {th[:16]}… 拉取失败，本轮中止以免丢数据')
                recs.extend(self.classify(tx))

        # 密集块扫完歇一下，把节点让给 Indexer 主线程（2026-12-12）。
        # 放在块**之间**而不是每个请求之间 —— 后者会把吞吐砍到 1/N，
        # 实测 999 笔的块会从 0.3 秒变成 25 秒，得不偿失。
        if ntx > 300:
            time.sleep(0.3)
        elif ntx > 100:
            time.sleep(0.1)
        return recs

    def _insert(self, recs):
        if not recs:
            return 0
        c = self._conn_get()
        n = 0
        for r in recs:
            try:
                c.execute(
                    'INSERT OR IGNORE INTO tx'
                    '(hash,height,ts,kind,fn,amount,unit,amount_out,unit_out,'
                    ' is_zhu,names,counterparty,actor)'
                    ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (r['hash'], r['height'], r['ts'], r['kind'], r.get('fn', ''),
                     r.get('amount', ''), r.get('unit', ''),
                     r.get('amount_out', ''), r.get('unit_out', ''),
                     r.get('is_zhu', 0), r.get('names', ''),
                     r.get('counterparty', ''), r.get('actor', '')))
                n += 1
            except sqlite3.Error as e:
                self.log(f'[txindex] 插入失败: {e}')
        c.commit()
        return n

    def sync(self, to_height=None, batch=200):
        """从断点扫到 to_height（默认链头）。返回本次新增条数。"""
        head = self._head()
        if head is None:
            return -1
        to = min(to_height, head) if to_height else head
        cur = self.last_height()
        start = max(self.start_height, cur + 1) if cur else self.start_height
        if start > to:
            return 0

        self.log(f'[txindex] 扫描 {start} ~ {to}（共 {to - start + 1} 块）')
        total = 0
        t0 = time.time()
        h = start
        while h <= to:
            end = min(to, h + batch - 1)
            recs = []
            for bh in range(h, end + 1):
                recs.extend(self.scan_block(bh))
            total += self._insert(recs)
            self._set_last_height(end)

            done = end - start + 1
            alln = to - start + 1
            el = time.time() - t0
            rate = done / el if el > 0 else 0
            eta = (alln - done) / rate if rate > 0 else 0
            self.log(f'[txindex] {end}/{to} ({done*100//max(alln,1)}%) '
                     f'新增 {total} 条, {rate:.0f} 块/秒, 剩余 {eta/60:.0f} 分钟')
            h = end + 1
        return total

    # ---- 查询 ----

    def query(self, kind=None, limit=100, since_ts=None, until_ts=None, actor=None):
        """按类别查记录（按时间倒序）。

        actor：只返回该地址发起的记录（2026-12-12）。
          钱包首页「最近活动」是自己的流水，但索引器原来不认地址，
          返回的是全网所有人的操作 —— 用户在自己的钱包里看到陌生人的
          合约交互，这是严重的数据串扰，必须按 actor 过滤。
        """
        c = self._conn_get()
        sql = ('SELECT hash,height,ts,kind,fn,amount,unit,amount_out,unit_out,'
               'is_zhu,names,counterparty,actor FROM tx WHERE 1=1')
        args = []
        if kind:
            kinds = [k.strip() for k in kind.split(',') if k.strip()]
            sql += f' AND kind IN ({",".join("?" * len(kinds))})'
            args.extend(kinds)
        if actor:
            sql += ' AND actor = ?'
            args.append(actor)
        if since_ts:
            sql += ' AND ts >= ?'
            args.append(int(since_ts))
        if until_ts:
            sql += ' AND ts <= ?'
            args.append(int(until_ts))
        sql += ' ORDER BY ts DESC LIMIT ?'
        args.append(int(limit))

        rows = c.execute(sql, args).fetchall()
        cols = ['hash', 'height', 'ts', 'kind', 'fn', 'amount', 'unit',
                'amount_out', 'unit_out', 'is_zhu', 'names', 'counterparty', 'actor']
        out = []
        for r in rows:
            d = dict(zip(cols, r))
            d['names'] = [x for x in (d['names'] or '').split(',') if x]
            d['params'] = []
            out.append(d)
        return out

    def stats(self):
        c = self._conn_get()
        n = c.execute('SELECT COUNT(*) FROM tx').fetchone()[0]
        lo, hi = c.execute('SELECT MIN(height), MAX(height) FROM tx').fetchone()
        kinds = dict(c.execute('SELECT kind, COUNT(*) FROM tx GROUP BY kind').fetchall())
        return {
            'total': n, 'minHeight': lo, 'maxHeight': hi,
            'lastHeight': self.last_height(), 'kinds': kinds,
        }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--node', default='http://127.0.0.1:8082')
    ap.add_argument('--contract', default='bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h')
    ap.add_argument('--db', default='txindex.db')
    ap.add_argument('--from', dest='start', type=int, default=806000)
    ap.add_argument('--to', type=int, default=None)
    ap.add_argument('--workers', type=int, default=8)
    ap.add_argument('--once', action='store_true', help='扫到 --to 就退出')
    ap.add_argument('--status', action='store_true', help='只打印统计')
    a = ap.parse_args()

    idx = TxIndex(a.node, a.contract, a.db, a.start, a.workers)

    if a.status:
        print(json.dumps(idx.stats(), ensure_ascii=False, indent=2))
        return

    total = idx.sync(to_height=a.to)
    print(f'本次新增 {total} 条')
    print(json.dumps(idx.stats(), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
