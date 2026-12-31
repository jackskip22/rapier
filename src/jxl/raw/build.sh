#!/bin/sh
set -eu
here=$(cd "$(dirname "$0")" && pwd); source=$(cd "$1" && pwd); out=$2; work=$(mktemp -d)
mkdir -p "$out"
flags="-Oz -flto -fwasm-exceptions -DLIBRAW_NOTHREADS -I$source"
for file in $(cd "$source/src" && find . -name '*.cpp' ! -name '*_ph.cpp' ! -name crx.cpp | sort); do
	object="$work/$(echo "$file" | tr './' '__').o"
	echo "em++ $flags -w -c $source/src/$file -o $object"
done | xargs -P "$(nproc)" -I{} sh -c '{}'
em++ $flags --no-entry "$here/part.cpp" "$here/cr3.cpp" "$work"/*.o -o "$out/libraw.js" \
	-sEXPORTED_FUNCTIONS=_raw_open,_raw_about,_raw_values,_raw_preview,_raw_preview_bytes,_raw_close,_malloc,_free \
	-sEXPORTED_RUNTIME_METHODS=HEAPU8,UTF8ToString -sMODULARIZE -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB \
	-sEXPORT_NAME=RapierRaw -sENVIRONMENT=web,worker,node -sFILESYSTEM=0 -sSTACK_SIZE=1MB -sINCOMING_MODULE_JS_API=wasmBinary
rm -rf "$work"
ls -l "$out"
