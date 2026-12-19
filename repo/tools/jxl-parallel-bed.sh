#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
files=${1:-phone09-iphone16}; levels=${2:-1,2,3,4,5,6,7}
command -v vips >/dev/null && command -v lzip >/dev/null || apt-get install -y -qq libvips-tools lzip >/dev/null 2>&1
if [ ! -x /tmp/jxl/tools/cjxl ]; then
  curl -sSL -o /tmp/jxl.tar.lz https://github.com/libjxl/libjxl/releases/download/v0.12.0/jxl-linux-x86_64-static.tar.lz
  echo "5318a1ea40adad76d023e0c17a03d4627f8282f83cb2b575e69be8e74f1ff456  /tmp/jxl.tar.lz" | sha256sum -c
  mkdir -p /tmp/jxl && lzip -dc /tmp/jxl.tar.lz | tar -x -C /tmp/jxl
fi
{ lscpu; nproc; free -m; node --version; /tmp/jxl/tools/cjxl --version | head -1; } > "$OUT/machine.txt" 2>&1
for t in 1 2 4 8; do
  node repo/tools/jxl-parallel-curve.mjs ours --corpus jxl-bench-corpus --tools /tmp/jxl/tools --files "$files" --levels "$levels" --threads $t --out "$OUT" 2>> "$OUT/curve.log"
  node repo/tools/jxl-parallel-curve.mjs cjxl --corpus jxl-bench-corpus --tools /tmp/jxl/tools --files "$files" --threads $t --out "$OUT" 2>> "$OUT/curve.log"
done
node repo/tools/jxl-parallel-curve.mjs summary --out "$OUT" > /dev/null
node repo/tools/jxl-parallel-check.mjs --corpus jxl-bench-corpus --files "$files" --efforts "$levels" --workers 1,2,4,8 --out "$OUT/identity.jsonl" 2>> "$OUT/identity.log" >/dev/null
