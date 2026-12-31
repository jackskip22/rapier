#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail
elf="$(realpath "$1")"
if [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then exec xvfb-run -a bash "$0" "$elf"; fi
if [ -z "${RAPIER_IN_BUS:-}" ]; then RAPIER_IN_BUS=1 exec dbus-run-session -- bash "$0" "$elf"; fi
home="$(mktemp -d)"; app=""
trap '[ -z "$app" ] || { kill "$app" 2>/dev/null; wait "$app" 2>/dev/null; }; sleep 3; rm -rf "$home"' EXIT
chrome="$(command -v google-chrome google-chrome-stable chromium | sed -n 1p)"
printf '#!/bin/sh\nexec %s %s --remote-debugging-port=9472 "$@"\n' "$chrome" "$([ "$(id -u)" = 0 ] && echo --no-sandbox)" > "$home/browser"
chmod 755 "$home/browser"
printf '# Opens\n' > "$home/opens-check.md"
HOME="$home" XDG_CONFIG_HOME="$home/config" XDG_DATA_HOME="$home/data" XDG_CACHE_HOME="$home/cache" XDG_STATE_HOME="$home/state" \
  RAPIER_BROWSER="$home/browser" "$elf" "$home/opens-check.md" > "$home/said" 2>&1 & app=$!
for _ in $(seq 120); do
  if curl -s --noproxy '*' http://127.0.0.1:9472/json/list | grep -q '"title": "Rapier — opens-check.md'; then echo "opens a file: yes"; exit 0; fi
  sleep 0.5
done
echo "refused: the built app did not open the file it was given." >&2; cat "$home/said" >&2
curl -s --noproxy '*' http://127.0.0.1:9472/json/list | grep '"title"' >&2 || true
exit 1
