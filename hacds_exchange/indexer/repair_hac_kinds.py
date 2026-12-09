#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""修正 HAC/HACD 存取记录的方向与对手方（一次性修复，2026-12-12）。

背景
----
hacds_txindex.py 的 kind==1 分支原来把 me（**合约地址**）当成了钱包用户：

    if to == me and main != me:
        kind = 'hac-recv'        # 错：这是用户「存进合约」，不是收到转账
        counterparty = main      # 错：写成了发起人自己

于是钱包「最近活动」里出现「转入 HAC 4900，来自我自己」——
用户实际是把 HAC 充进合约，却被显示成别人给他转了钱。

修正后：
    to == 合约    → 'hac-in'  （存入 HAC），counterparty = 合约
    main == 合约  → 'hac-out' （取出 HAC），counterparty = 收款地址

kind 6/7 的 hacd-out 同样把 counterparty 从「合约自己」改成收款地址。

已有数据是用旧逻辑写进去的，光改代码不会自动纠正 ——
本脚本把受影响的块找出来，删掉旧记录再重扫一遍重写。

用法
----
    python -I repair_hac_kinds.py --node http://127.0.0.1:8082 \
        --contract bw2sRCNPw3DsvAyS9o8CeMbJJhQ9NJ37h \
        --db "%APPDATA%/HacdsDeFiConsole/txindex.db"

带 --dry-run 只报告不写库。
"""
import argparse
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hacds_txindex import TxIndex  # noqa: E402

# 受影响的分类：这些记录的 kind / counterparty 由 kind 1/6/7 分支产生
AFFECTED = ('hac-in', 'hac-out', 'hac-recv', 'hacd-in', 'hacd-out')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--node', default='http://127.0.0.1:8082')
    ap.add_argument('--contract', required=True)
    ap.add_argument('--db', required=True)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    db = os.path.expandvars(args.db)
    if not os.path.exists(db):
        print(f'数据库不存在：{db}')
        return 1

    con = sqlite3.connect(db)
    ph = ','.join('?' * len(AFFECTED))
    heights = [r[0] for r in con.execute(
        f'SELECT DISTINCT height FROM tx WHERE kind IN ({ph}) ORDER BY height', AFFECTED)]

    print('受影响分类：' + ', '.join(AFFECTED))
    print(f'涉及 {len(heights)} 个块，共 '
          f'{con.execute(f"SELECT COUNT(*) FROM tx WHERE kind IN ({ph})", AFFECTED).fetchone()[0]} 条记录')
    if heights:
        print(f'块范围：{min(heights)} ~ {max(heights)}')

    if args.dry_run:
        for h in heights:
            n = con.execute(f'SELECT COUNT(*) FROM tx WHERE height=? AND kind IN ({ph})',
                            (h, *AFFECTED)).fetchone()[0]
            print(f'  {h}: {n} 条')
        print('\n--dry-run：未做任何修改')
        return 0

    # ① 删旧记录
    con.execute(f'DELETE FROM tx WHERE kind IN ({ph})', AFFECTED)
    con.commit()
    print(f'已删除旧记录，开始重扫 {len(heights)} 个块…')

    # ② 重扫这些块
    idx = TxIndex(args.node, args.contract, db, start_height=min(heights or [800000]))
    total = 0
    for i, h in enumerate(heights, 1):
        recs = idx.scan_block(h)
        total += idx._insert(recs)
        if i % 20 == 0 or i == len(heights):
            print(f'  {i}/{len(heights)} … 新增 {total} 条')

    # ③ 汇总
    print('\n修复后：')
    for row in con.execute(
            f'SELECT kind, COUNT(*) FROM tx WHERE kind IN ({ph}) GROUP BY kind ORDER BY kind',
            AFFECTED):
        print(f'  {row[0]:10s} {row[1]}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
