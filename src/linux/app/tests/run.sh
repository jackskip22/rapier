#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"; out=../../../dist/linux/tests; mkdir -p "$out"; out=$(cd "$out" && pwd)
check=(cc -std=gnu11 -O1 -g -fsanitize=address,undefined -Wall -Wextra -Werror -D_GNU_SOURCE $(pkg-config --cflags gio-unix-2.0))
"${check[@]}" tests.c ../src/{files,json,install,shortcut,save,folder,outside,hosts,sync}.c -o "$out/tests" $(pkg-config --libs gio-unix-2.0) -Wl,--wrap=dlopen -ldl
"${check[@]}" folder-broker.c ../src/{files,json,folder}.c -o "$out/folder-broker" $(pkg-config --libs gio-unix-2.0)
export ASAN_OPTIONS=detect_leaks=0
room=$(mktemp -d); trap 'rm -r "$room"' EXIT; cp "$out/tests" "$room/"; chmod 777 "$room"; cd "$room"
as=(); [ "$(id -u)" = 0 ] && as=(setpriv --reuid=65534 --regid=65534 --clear-groups)
"${as[@]}" env HOME="$room" TMPDIR="$room" "$room/tests"
RAPIER_FOLDER_BROKER="$out/folder-broker" node "$OLDPWD/interrupted-write.mjs"
