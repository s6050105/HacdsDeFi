#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
md2pdf.py —— 把白皮书/说明书 markdown 转成适合打印的自包含 HTML，
再交给 cindy_docs 的 render_pdf 渲染成 PDF。

为什么单独写一个脚本而不是手搓 HTML：
    白皮书有 100+ 表格行、代码块、引用块、嵌套列表，手写必漏。
    这个脚本做「markdown → 排版好的 HTML」这一步，render_pdf 做「HTML → PDF」。

历史踩过的坑（都体现在下面的样式里）：
    1. `table { page-break-inside: avoid }` 会把长表格整个推到下一页，
       留下大半页空白 → 改成 auto + thead 重复表头。
    2. `overflow-wrap: anywhere` 让 min-content-width 缩到 1 字符，
       出现 "who:addres / s" 这种把标识符劈开的断行 → 用 break-word。
    3. HTML 实体二次转义（&amp;lt;）→ 先转义再处理 markdown 语法。
    4. 有序列表全部显示 "1."  → 用 CSS counter 而不是依赖 <ol>。

用法：
    python tools/md2pdf.py <输入.md> <输出.html> [--title "标题"] [--lang zh|en|tr]
"""

import argparse
import html
import os
import re
import sys


def esc(s):
    """先做 HTML 转义，防止 & < > 破坏结构。"""
    return html.escape(s, quote=False)


def inline(s):
    """行内语法：代码、粗体、斜体、链接。必须在 esc() 之后调用。

    ⚠ 处理顺序有讲究（2026-12-10 修正）：
       原来先按反引号切分、再在非代码片段里处理粗体，结果是
       **`bw2sRC...`** 这种「粗体包住代码」的写法被切成
       ['**', '`bw2sRC...`', '**']，两段 ** 各自孤立匹配不上，
       最终原样输出星号。白皮书里多处这样写，渲染出来很难看。

       现在改成：先占位保护代码片段 → 再处理粗体/斜体/链接 → 最后还原代码。
       这样 **`xxx`** 能正确变成 <strong><code>xxx</code></strong>。
    """
    codes = []

    def stash(m):
        codes.append(m.group(1))
        return '\x00%d\x00' % (len(codes) - 1)

    # 第一步：把行内代码抽出来用占位符替换（\x00 不会出现在正文里）
    t = re.sub(r'`([^`]+)`', stash, s)

    # 第二步：在「没有代码干扰」的文本上处理粗体、斜体、链接
    t = re.sub(r'\*\*([^*]+)\*\*', r'<strong>\1</strong>', t)
    t = re.sub(r'(?<!\*)\*([^*]+)\*(?!\*)', r'<em>\1</em>', t)
    t = re.sub(r'\[([^\]]+)\]\(([^)]+)\)', r'<a href="\2">\1</a>', t)

    # 第三步：把代码还原回去
    def restore(m):
        idx = int(m.group(1))
        return '<code>%s</code>' % codes[idx]

    t = re.sub(r'\x00(\d+)\x00', restore, t)
    return t


def join_soft_wraps(md):
    """把段落内的软换行合并成单行（2026-12-10）。

    ⚠ 为什么需要：英文/土耳其语版白皮书的源文件是**硬换行**的，
    一个段落被切成多行，粗体标记经常跨行：

        ...composition, **the ecosystem
        vault and early co-builders' rights**, current status...

    逐行解析时 `**` 在行尾、`**` 在行中被拆开，两段孤立匹配不上，
    渲染出来就是字面的星号（实测英文版残留 38 处）。

    中文版段落都是整行，没这个问题 —— 所以只处理「连续非空行」：
      · 遇到空行、标题、列表、引用、代码围栏、表格 → 不合并
      · 其余连续行 → 用空格连起来
    """
    out = []
    buf = []

    def flush():
        if buf:
            out.append(' '.join(x.strip() for x in buf))
            buf.clear()

    in_code = False
    # 上一行是否是「列表项或引用块」，供判定续行用
    last_structural = None

    for raw in md.split('\n'):
        line = raw.rstrip()
        s = line.strip()

        if s.startswith('```'):
            flush()
            in_code = not in_code
            out.append(line)
            last_structural = None
            continue
        if in_code:
            out.append(line)
            continue

        is_list_item = bool(re.match(r'^([-*+]|\d+\.)\s+', s))
        is_quote = s.startswith('>')

        # 引用块内「每行都带 `>`」的情况（英文/土文版白皮书就是这样）：
        # 若上一行也是引用块，本行应并入上一条，而不是另起一个 blockquote。
        if is_quote and last_structural == 'quote' and out and not buf:
            out[-1] = out[-1] + ' ' + s[1:].strip()
            continue
        # 缩进行 = 上一行是列表/引用，且本行以空格开头（Markdown 的续行写法）
        # 续行判定（2026-12-10）：
        #   · 列表：续行通常带缩进
        #   · 引用块：源文件里往往**只有第一行写 `>`**，后续行连缩进都没有，
        #     所以对引用块不要求缩进，只要本行不是结构性行就并入上一行
        #     （实测英文版有 2 处 `**...**` 因此被劈开）。
        is_indented_cont = (
            not s.startswith('|')
            and (
                (last_structural == 'list' and bool(line[:1].isspace()))
                or (last_structural == 'quote'
                    and not s.startswith('#')
                    and not re.match(r'^([-*+]|\d+\.)\s+', s)
                    and not re.fullmatch(r'-{3,}|\*{3,}|_{3,}', s))
            )
        )

        # 结构性行 → 断段
        if (not s
                or s.startswith('#')
                or is_quote
                or s.startswith('|')
                or is_list_item
                or re.fullmatch(r'-{3,}|\*{3,}|_{3,}', s)):
            flush()
            out.append(line)
            last_structural = ('quote' if is_quote
                               else 'list' if is_list_item else None)
            continue

        # 列表 / 引用块的续行：并入**上一行**，不另起段落
        # ⚠ 这是 EN/TR 版「一个列表项被拆成两个 bullet」的根因（2026-12-10）：
        #   源文件把长条目硬换行成多行，逐行处理时续行变成新的 <li>。
        if is_indented_cont and out and not buf:
            out[-1] = out[-1] + ' ' + s
            continue

        buf.append(s)
        last_structural = None

    flush()
    return '\n'.join(out)


def convert(md, title='', lang='zh'):
    md = join_soft_wraps(md)
    lines = md.split('\n')
    out = []
    i = 0
    n = len(lines)

    # 状态
    in_code = False
    code_buf = []
    in_table = False
    table_rows = []
    list_stack = []      # 'ul' / 'ol'
    in_blockquote = False
    bq_buf = []
    # 空行后待定：列表是否真的结束（见「空行」分支的说明）
    pending_list_close = False

    def flush_table():
        nonlocal table_rows, in_table
        if not table_rows:
            in_table = False
            return
        out.append('<table>')
        # 第一行是表头
        # ⚠ 单元格必须先 esc() 再 inline()，否则 **粗体** 会原样显示成星号
        hdr = table_rows[0]
        out.append('<thead><tr>' + ''.join('<th>%s</th>' % inline(esc(c)) for c in hdr) + '</tr></thead>')
        out.append('<tbody>')
        for row in table_rows[1:]:
            out.append('<tr>' + ''.join('<td>%s</td>' % inline(esc(c)) for c in row) + '</tr>')
        out.append('</tbody></table>')
        table_rows = []
        in_table = False

    def flush_list():
        while list_stack:
            out.append('</%s>' % list_stack.pop())

    def flush_bq():
        nonlocal bq_buf, in_blockquote
        if bq_buf:
            out.append('<blockquote>%s</blockquote>' % '<br>'.join(bq_buf))
        bq_buf = []
        in_blockquote = False

    def close_all():
        flush_table()
        flush_list()
        flush_bq()

    while i < n:
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        # ---- 代码块 ----
        if stripped.startswith('```'):
            if in_code:
                out.append('<pre><code>%s</code></pre>' % esc('\n'.join(code_buf)))
                code_buf = []
                in_code = False
            else:
                close_all()
                in_code = True
            i += 1
            continue
        if in_code:
            code_buf.append(raw)
            i += 1
            continue

        # ---- 表格 ----
        if stripped.startswith('|') and stripped.endswith('|'):
            cells = [c.strip() for c in stripped.strip('|').split('|')]
            # 分隔行（|---|:--:|）跳过
            if all(re.fullmatch(r':?-{2,}:?', c or '-') for c in cells):
                i += 1
                continue
            if not in_table:
                close_all()
                in_table = True
            table_rows.append(cells)
            i += 1
            continue
        else:
            if in_table:
                flush_table()

        # ---- 空行 ----
        # ⚠ 不能在这里 flush_list()（2026-12-10）。
        #   Markdown 的列表项之间常有空行（"1. xxx\n\n2. yyy" 完全合法），
        #   一遇空行就关列表会把一个有序列表拆成 N 个 <ol>，
        #   每项都从 1 重新编号 —— 实测白皮书 4 条设计理由全显示成 "1."。
        #   正确做法：空行只标记「可能结束列表」，等下一个非列表行再真正关闭。
        if not stripped:
            pending_list_close = True
            flush_bq()
            i += 1
            continue
        if pending_list_close:
            # 下一行不是列表项 → 列表确实结束了
            if not re.match(r'^([-*+]|\d+\.)\s+', stripped):
                flush_list()
            pending_list_close = False

        # ---- 引用块 ----
        if stripped.startswith('>'):
            txt = stripped[1:].strip()
            if not in_blockquote:
                flush_list()
                in_blockquote = True
            bq_buf.append(inline(esc(txt)))
            i += 1
            continue
        elif in_blockquote:
            flush_bq()

        # ---- 分隔线 ----
        if re.fullmatch(r'-{3,}|\*{3,}|_{3,}', stripped):
            flush_list()
            out.append('<hr>')
            i += 1
            continue

        # ---- 标题 ----
        m = re.match(r'^(#{1,6})\s+(.*)$', stripped)
        if m:
            flush_list()
            lvl = len(m.group(1))
            out.append('<h%d>%s</h%d>' % (lvl, inline(esc(m.group(2))), lvl))
            i += 1
            continue

        # ---- 列表 ----
        # ⚠ 有序列表的「序号」必须是**从 1 开始的小数字**（2026-12-10）。
        #   英文版 FAQ 里有一句 "200. One transaction, one signature."，
        #   它其实是「200 颗。一次交易、一次签名」的正文，但以 `数字.` 开头，
        #   被当成有序列表项 → 渲染成 "1. One transaction..."，**数字 200 丢失**。
        #   真实的有序列表序号不会跳过 1~99，所以用这个范围做判别。
        m_ul = re.match(r'^[-*+]\s+(.*)$', stripped)
        m_ol = re.match(r'^(\d+)\.\s+(.*)$', stripped)
        # 序号超出合理范围 → 不是列表，落回普通段落
        if m_ol and not (1 <= int(m_ol.group(1)) <= 99):
            m_ol = None
        if m_ul or m_ol:
            want = 'ul' if m_ul else 'ol'
            content = (m_ul.group(1) if m_ul else m_ol.group(2))
            if not list_stack:
                out.append('<%s>' % want)
                list_stack.append(want)
            elif list_stack[-1] != want:
                out.append('</%s>' % list_stack.pop())
                out.append('<%s>' % want)
                list_stack.append(want)
            out.append('<li>%s</li>' % inline(esc(content)))
            i += 1
            continue

        # ---- 普通段落 ----
        # ⚠ 不要在这里生成 <li>（2026-12-10）。
        #   列表项的续行已经在 join_soft_wraps() 里并进了上一行，
        #   若这里再包一层 <li>，一个条目会变成两个 bullet
        #   （实测 EN 版 3.1 节 3 条 → 渲染出 6 个 bullet）。
        #   能走到这里说明是真正的段落，列表到此结束。
        flush_list()
        out.append('<p>%s</p>' % inline(esc(stripped)))
        i += 1

    if in_code and code_buf:
        out.append('<pre><code>%s</code></pre>' % esc('\n'.join(code_buf)))
    close_all()

    body = '\n'.join(out)
    return HTML_TMPL.replace('__TITLE__', esc(title)).replace('__LANG__', lang).replace('__BODY__', body)


# 中文字体族 + 打印优化
CJK_FONT = ('-apple-system, "PingFang SC", "Hiragino Sans GB", '
            '"Microsoft YaHei", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif')
MONO_FONT = 'ui-monospace, "SF Mono", Consolas, "Liberation Mono", monospace'

HTML_TMPL = """<!DOCTYPE html>
<html lang="__LANG__">
<head>
<meta charset="utf-8">
<title>__TITLE__</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  body {
    font-family: %s;
    font-size: 10.5pt;
    line-height: 1.75;
    color: #1a1a1a;
    margin: 0;
  }
  h1 { font-size: 20pt; margin: 0 0 6mm; padding-bottom: 3mm;
       border-bottom: 2pt solid #2b6cb0; color: #12314f; page-break-after: avoid; }
  h2 { font-size: 14.5pt; margin: 8mm 0 3mm; color: #12314f;
       border-left: 3pt solid #2b6cb0; padding-left: 3mm; page-break-after: avoid; }
  h3 { font-size: 12pt; margin: 6mm 0 2mm; color: #1f4e79; page-break-after: avoid; }
  h4 { font-size: 11pt; margin: 5mm 0 2mm; color: #1f4e79; page-break-after: avoid; }
  p  { margin: 0 0 2.5mm; text-align: justify; }

  /* ⚠ 不用 page-break-inside: avoid —— 会把长表格整个推到下一页，留大片空白。
     改用 auto，并让表头在每页重复。 */
  table { width: 100%%; border-collapse: collapse; margin: 3mm 0 4mm;
          font-size: 9.5pt; page-break-inside: auto; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th { background: #eef3f8; text-align: left; font-weight: 600;
       border: 0.5pt solid #c3d0dd; padding: 1.6mm 2mm; }
  td { border: 0.5pt solid #d8e0e8; padding: 1.4mm 2mm; vertical-align: top; }
  tbody tr:nth-child(even) { background: #fafbfc; }

  code { font-family: %s; font-size: 9pt; background: #f2f4f7;
         padding: 0.3mm 1.2mm; border-radius: 2pt; }
  pre { background: #f6f8fa; border: 0.5pt solid #d8dee6; border-radius: 2pt;
        padding: 3mm; overflow-x: auto; page-break-inside: avoid;
        /* ⚠ 用 break-word 而不是 anywhere：
           anywhere 会把 min-content 缩到 1 字符，导致标识符被劈开 */
        white-space: pre-wrap; overflow-wrap: break-word; }
  pre code { background: none; padding: 0; font-size: 8.5pt; }

  blockquote { margin: 3mm 0; padding: 2.5mm 3mm; background: #f8f6ef;
               border-left: 2.5pt solid #d0a84c; color: #4a4a4a;
               font-size: 9.5pt; page-break-inside: avoid; }

  ul, ol { margin: 2mm 0 3mm; padding-left: 6mm; }
  li { margin: 0.8mm 0; }
  hr { border: none; border-top: 0.5pt solid #d8dee6; margin: 5mm 0; }
  a { color: #1f6feb; text-decoration: none; }

  /* 避免标题孤零零落在页底 */
  h1, h2, h3, h4 { break-after: avoid-page; }
</style>
</head>
<body>
__BODY__
</body>
</html>
""" % (CJK_FONT, MONO_FONT)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('dst')
    ap.add_argument('--title', default='')
    ap.add_argument('--lang', default='zh')
    a = ap.parse_args()

    with open(a.src, encoding='utf-8') as f:
        md = f.read()

    title = a.title or os.path.splitext(os.path.basename(a.src))[0]
    out = convert(md, title, a.lang)

    with open(a.dst, 'w', encoding='utf-8') as f:
        f.write(out)
    print('written: %s (%d bytes)' % (a.dst, len(out.encode('utf-8'))))


if __name__ == '__main__':
    main()
