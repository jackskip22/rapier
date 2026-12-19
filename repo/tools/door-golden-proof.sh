#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
BASE_REF=${1:-ac241a640}; TIP_REF=${2:-HEAD}; OUT=${3:-$(mktemp -d /tmp/door-golden-proof.XXXXXX)}
mkdir -p "$OUT"; ROOT=$(git rev-parse --show-toplevel); PREFIX=$(git rev-parse --show-prefix)
HARNESS="tools/bench-door-cpu.mjs tools/bench-door-golden-ext.mjs tools/door-golden-proof.mjs"
WT=$(mktemp -d /tmp/door-golden-wt.XXXXXX)
cleanup() { for s in base tip; do git -C "$ROOT" worktree remove --force "$WT/$s" 2>/dev/null || true; done; rm -rf "$WT"; }
trap cleanup EXIT
for side in base tip; do
  ref=$BASE_REF; [ $side = tip ] && ref=$TIP_REF
  git -C "$ROOT" worktree add -q --detach "$WT/$side" "$ref"
  for f in $HARNESS; do cp "$f" "$WT/$side/$PREFIX$f"; done
  for m in mcp tools; do [ -d "$m/node_modules" ] && ln -sfn "$PWD/$m/node_modules" "$WT/$side/$PREFIX$m/node_modules"; done
  (cd "$WT/$side/$PREFIX" && node tools/door-golden-proof.mjs --record "$OUT/$side.json")
done
node tools/door-golden-proof.mjs --compare "$OUT/base.json" "$OUT/tip.json" "$OUT/manifest.tsv"
echo "base $(git rev-parse "$BASE_REF")  tip $(git rev-parse "$TIP_REF")  node $(node -v)  out $OUT"
