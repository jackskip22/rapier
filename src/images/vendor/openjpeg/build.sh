#!/bin/sh
# Builds openjpeg.js (the decoder alone, its wasm inside) from OpenJPEG 2.5.4 and decode.c. Needs Emscripten on the PATH.
# Usage: sh build.sh <folder holding the unpacked openjpeg-2.5.4>
set -e
here=$(cd "$(dirname "$0")" && pwd)
src=$1/openjpeg-2.5.4
emcmake cmake -S "$src" -B "$src/bld" -DCMAKE_BUILD_TYPE=Release -DBUILD_CODEC=OFF -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF
cmake --build "$src/bld" -j4
emcc -O3 -flto "$here/decode.c" "$src/bld/bin/libopenjp2.a" -I"$src/src/lib/openjp2" -I"$src/bld/src/lib/openjp2" \
	-sMODULARIZE -sEXPORT_NAME=RapierOpenJpeg -sENVIRONMENT=web,worker,node -sFILESYSTEM=0 -sDYNAMIC_EXECUTION=0 -sASSERTIONS=0 \
	-sSINGLE_FILE -sSINGLE_FILE_BINARY_ENCODE=0 -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=4GB -sEXPORTED_FUNCTIONS=_decode,_malloc,_free \
	-sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP32 -o "$here/openjpeg.js"
