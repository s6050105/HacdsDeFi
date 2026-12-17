#!/usr/bin/env bash
# =============================================================================
# build.sh —— 把 hacds.com/ 摊成可部署的静态站
#
# 为什么要摊：
#   hacds.com/ 里有不该公开的东西（worker/index.js 是反代服务源码、
#   README.md、部署指南.md）。直接在这个目录 deploy 会把它们一起传上去。
#   实测过一次：/worker/index.js 返回 200。
#
# 用法：
#   bash deploy-site/build.sh          # 只摊，不部署
#   bash deploy-site/build.sh --deploy # 摊完直接部署
# =============================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "$HERE/.." && pwd)"
OUT="$HERE/.build"

echo "源目录: $SRC"
echo "输出:   $OUT/public"

rm -rf "$OUT"
mkdir -p "$OUT/public"

# 只拷要公开的文件（白名单，不用通配）
FILES=(
  index.html
  tutorial/index.html
  assets/css/tutorial.css
  assets/js/tutorial.js
  app/index.html
  docs/index.html
  whitepaper/index.html
  docs/user-guide/index.html
  docs/rpc/index.html
  # 三份文档 × 三语（md 供在线阅读，pdf 供下载）
  whitepaper/HacdsDeFi-白皮书.md
  whitepaper/HacdsDeFi-白皮书.pdf
  whitepaper/HacdsDeFi-Whitepaper.en.md
  whitepaper/HacdsDeFi-Whitepaper.en.pdf
  whitepaper/HacdsDeFi-Whitepaper.tr.md
  whitepaper/HacdsDeFi-Whitepaper.tr.pdf
  whitepaper/HacdsDeFi-操作说明书.md
  whitepaper/HacdsDeFi-操作说明书.pdf
  whitepaper/HacdsDeFi-User-Guide.en.md
  whitepaper/HacdsDeFi-User-Guide.en.pdf
  whitepaper/HacdsDeFi-User-Guide.tr.md
  whitepaper/HacdsDeFi-User-Guide.tr.pdf
  whitepaper/HacdsDeFi-RPC文档.md
  whitepaper/HacdsDeFi-RPC文档.pdf
  whitepaper/HacdsDeFi-RPC-Doc.en.md
  whitepaper/HacdsDeFi-RPC-Doc.en.pdf
  whitepaper/HacdsDeFi-RPC-Doc.tr.md
  whitepaper/HacdsDeFi-RPC-Doc.tr.pdf
  assets/css/main.css
  assets/css/app.css
  assets/css/docs.css
  # 与 PC 钱包共用的设计变量（app/index.html 引用）
  assets/css/design-tokens.css
  assets/js/api.js
  assets/js/app.js
  assets/js/config.js
  assets/js/docs.js
  assets/js/home.js
  assets/js/guide.js
  assets/js/i18n.js
  assets/js/markdown.js
  assets/js/txbuild.js
  assets/js/txhistory.js
  assets/js/wallet.js
  # 通用文档查看器（白皮书 / 使用说明 / RPC 三页共用）
  assets/js/docview.js
  # HACD 卡片渲染 / 评分 / 基因解析（app/index.html 引用，缺一个就白屏）
  assets/js/hacd-ui.js
  assets/js/diamond-score.js
  assets/js/diamondgene.js
  assets/js/diamondsvgimg.js
  assets/img/hac.svg
  assets/img/hacd.svg
  assets/img/hacds_icon_32.png
  assets/img/hacds_icon_64.png

  # 全节点更新清单（2026-12-09）
  # PC 钱包启动时拉这个文件判断要不要下载新节点。
  # ⚠ 必须放在静态站里，而不能只放 GitHub 仓库 —— 客户端走
  #   https://api.hacds.com/node/manifest.json，Worker 只服务静态资源，
  #   文件不在 public/ 里就是 404。
  node/manifest.json

  # 文章（2026-11-20）
  # 两篇技术复盘，三语 md 由 docview.js 在线渲染。
  # ⚠ 新增/改名文章时**必须同步改这里** —— build.sh 是白名单，
  #   漏加不会报错，只会静默地 404。
  articles/index.html
  articles/ai-agent-scope-creep/index.html
  articles/mainnet-postmortem/index.html
  articles/AI-Agent越权反思.md
  articles/AI-Agent-Scope-Creep.en.md
  articles/AI-Agent-Scope-Creep.tr.md
  articles/主网部署事故复盘.md
  articles/Mainnet-Deployment-Postmortem.en.md
  articles/Mainnet-Deployment-Postmortem.tr.md
)

missing=0
for f in "${FILES[@]}"; do
  if [ -f "$SRC/$f" ]; then
    mkdir -p "$OUT/public/$(dirname "$f")"
    cp -p "$SRC/$f" "$OUT/public/$f"
  else
    echo "⚠ 缺失: $f"
    missing=$((missing+1))
  fi
done

# 安全头（Worker 也补，这里兜底，二者不冲突）
cat > "$OUT/public/_headers" <<'EOF'
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: SAMEORIGIN
  Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()
  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https://api.hacds.com http://127.0.0.1:8082; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'; upgrade-insecure-requests

/assets/js/*
  Cache-Control: public, max-age=300, must-revalidate

/assets/css/*
  Cache-Control: public, max-age=300, must-revalidate

/assets/img/*
  Cache-Control: public, max-age=86400

/whitepaper/*
  Cache-Control: public, max-age=600
EOF

cp -p "$HERE/worker.js"   "$OUT/worker.js"

# wrangler.jsonc 要针对 .build 目录重新生成 —— 源目录那份的
# assets.directory 是 "../public"（相对 deploy-site/），
# 拷到 .build/ 后就会指向不存在的路径。
cat > "$OUT/wrangler.jsonc" <<'EOF'
{
  "name": "hacds",
  "main": "worker.js",
  "compatibility_date": "2026-10-23",
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": true
  }
}
EOF

n=$(find "$OUT/public" -type f | wc -l | tr -d ' ')
echo "已摊 $n 个文件（缺失 $missing）"

# ---- 自动版本戳（2026-12-12）----
#
# 背景：index.html 里每处 /assets/js/x.js?v=<数字> 是缓存破坏标记。
# 改了 js 却忘了改这个数字，浏览器就用缓存里的旧文件 ——
# 实测踩过：i18n.js 明明更新了，页面上还是显示 circ.title 这种原始键名。
#
# 现在每次构建按**内容哈希**自动重写，改了就变、没改就复用缓存：
#   版本号 = 所有 assets/js/*.js 与 assets/css/*.css 的内容 md5 前 8 位
HASH=$(cd "$OUT/public" && find assets/js assets/css -type f \
         \( -name '*.js' -o -name '*.css' \) -print0 \
       | sort -z | xargs -0 cat | md5sum | cut -c1-8)
VER=$((16#$HASH))
for f in "$OUT/public/index.html" "$OUT/public/app/index.html" \
         "$OUT/public/docs/index.html" "$OUT/public/whitepaper/index.html" \
         "$OUT/public/tutorial/index.html"; do
  [ -f "$f" ] || continue
  sed -i -E "s/\?v=[0-9]+/?v=$VER/g" "$f"
done
echo "✔ 已注入版本戳 v=$VER（内容哈希 $HASH）"

# 自检：不该出现的文件
for bad in worker README.md 部署指南.md 前端约定.md wrangler.jsonc .assetsignore worker.js; do
  if [ -e "$OUT/public/$bad" ]; then
    echo "✘ 严重：$bad 出现在 public/ 里" >&2
    exit 1
  fi
done
echo "✔ 自检通过：worker/ 与文档未进入 public/"

if [ "${1:-}" = "--deploy" ]; then
  : "${CLOUDFLARE_ACCOUNT_ID:?请设置 CLOUDFLARE_ACCOUNT_ID}"
  npx --yes wrangler@4 deploy --cwd "$OUT"
fi
