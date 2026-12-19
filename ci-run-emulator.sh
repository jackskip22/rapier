#!/bin/bash
set -euo pipefail

APP="${CI_APP:?}"
API="${CI_API:?}"
TARGET="${CI_TARGET:-google_apis}"
NEWEST_API="${CI_NEWEST_API:-36}"
WALK_PART="${CI_WALK_PART:-all}"
CI_RELEASE_BUILD="${CI_RELEASE_BUILD:-0}"
DEBUG_PKG="${CI_DEBUG_PKG:?}"
TEST_PKG="${CI_TEST_PKG:-}"
SYNC_DEBUG_PKG="${CI_SYNC_DEBUG_PKG:-}"

OUT="$PWD/ci-out"
mkdir -p "$OUT/logs" "$OUT/screenshots"

DEBUG_APK="ci-build-inputs/debug.apk"
TEST_APK="ci-build-inputs/androidTest.apk"
SYNC_APK="ci-build-inputs/sync-debug.apk"
RELEASE_AAB="ci-build-inputs/release.aab"
[ -f "$OUT/apk-info.json" ] || [ ! -f ci-build-inputs/apk-info.json ] || cp ci-build-inputs/apk-info.json "$OUT/apk-info.json"

bundletool_ready() {
  [ -f "$RUNNER_TEMP/ci-release.jks" ] && return 0
  curl -fsSL -o "$RUNNER_TEMP/bundletool.jar" https://github.com/google/bundletool/releases/download/1.18.3/bundletool-all-1.18.3.jar
  echo "a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29  $RUNNER_TEMP/bundletool.jar" | sha256sum -c -
  keytool -genkeypair -keystore "$RUNNER_TEMP/ci-release.jks" -storepass android -keypass android -alias ci \
    -dname CN=rapier-ci -keyalg RSA -keysize 2048 -validity 2 -noprompt >/dev/null 2>&1
}
sdk_ready() { for _ in $(seq 1 30); do [ -n "$(adb shell getprop ro.build.version.sdk 2>/dev/null | tr -d '\r')" ] && return 0; sleep 2; done; echo "adb root: no SDK answer in 60 s"; }
bundle_install() {
  if [ "$API" -eq 30 ]; then adb root >/dev/null 2>&1 || true; adb wait-for-device; sdk_ready; fi
  java -jar "$RUNNER_TEMP/bundletool.jar" install-apks --apks="$1"
  if [ "$API" -eq 30 ]; then
    local pkg="${2:-app.rapier}" uid
    uid=$(adb shell stat -c %u "/data/data/$pkg" 2>/dev/null | tr -d '\r')
    if [ -n "$uid" ] && adb shell "[ -d /data/media/0/Android/data/$pkg ]" 2>/dev/null; then
      adb shell "chown -R $uid:1078 /data/media/0/Android/data/$pkg && chmod -R u+rwX,g+rwX,o+rX /data/media/0/Android/data/$pkg && restorecon -RF /data/media/0/Android/data/$pkg"
      adb shell ls -ldZ "/data/media/0/Android/data/$pkg/files/local_testing" 2>&1 || true
    fi
    adb unroot >/dev/null 2>&1 || true; adb wait-for-device; sdk_ready
  fi
}
plant_leftovers() {
  if [ -f ci-upgrade-plant ]; then
    echo "== Upgrade: planting $(cat ci-upgrade-plant) =="
    adb root >/dev/null 2>&1 || true; adb wait-for-device; sdk_ready
    PREFS=/data/data/$1/shared_prefs/rapier_state.xml
    adb shell cat "$PREFS" > "$RUNNER_TEMP/rapier_state.xml" || true
    python3 - "$RUNNER_TEMP/rapier_state.xml" "$(cat ci-upgrade-plant)" <<'PLANT'
import hashlib, html, json, re, sys, time
p, kinds = sys.argv[1], sys.argv[2].strip().split(",")
x = open(p).read() if open(p).read().strip().startswith("<?xml") else "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n</map>\n"
rows = []
for n in range(8):
  digest = hashlib.sha256(f"planted-{n}".encode()).hexdigest()
  detail = {"requestId": f"save-planted-{n}", "payloadDigest": digest, "purpose": "saveAs", "documentAuthority": "planted",
            "documentGeneration": 1, "documentRevision": 1, "payloadLength": 4, "fileGeneration": f"sha256:{digest}:4",
            "status": "failed", "ok": False, "verified": False, "bindingPublished": False, "destinationSelected": False,
            "destinationName": "", "error": "planted by the upgrade walk"}
  rows.append({"requestId": detail["requestId"], "message": json.dumps({"type": "event", "event": "document.saveResult", "detail": detail})})
def put(name, value):
  global x
  x = re.sub(r'\s*<string name="' + name + r'">.*?</string>', '', x, flags=re.S)
  x = x.replace("</map>", '    <string name="' + name + '">' + html.escape(value, quote=True) + "</string>\n</map>")
if "results" in kinds:
  put("pending_save_events", json.dumps(rows))
if "unreadable" in kinds:
  bad = json.loads(rows[-1]["message"]); bad["detail"]["status"] = "written-unverified"
  put("pending_save_events", json.dumps(rows[:-1] + [{"requestId": rows[-1]["requestId"], "message": json.dumps(bad)}]))
if "journal" in kinds:
  put("pending_save", json.dumps({"version": 1, "purpose": "saveAs", "stagedPath": "rapier-planted.part", "length": 4,
      "digest": "b" * 64, "name": "planted.md", "mime": "text/markdown", "requestId": "save-planted-journal",
      "documentAuthority": "planted", "documentGeneration": 1, "documentRevision": 1,
      "createdAt": int(time.time() * 1000), "transferIncomplete": True}))
open(p, "w").write(x)
print("planted", kinds)
PLANT
    adb push "$RUNNER_TEMP/rapier_state.xml" "$PREFS"
    APP_UID=$(adb shell stat -c %u /data/data/$1 | tr -d '\r')
    adb shell chown "$APP_UID:$APP_UID" "$PREFS"; adb shell chmod 660 "$PREFS"
    adb shell "grep -c pending_save $PREFS" | tee "$OUT/logs/upgrade-planted.txt" || true
    cp ci-upgrade-plant "$OUT/logs/upgrade-plant.txt"
    adb unroot >/dev/null 2>&1 || true; adb wait-for-device; sleep 2
  fi
}

echo "== Waiting for emulator boot =="
adb wait-for-device
for _ in $(seq 1 90); do
  boot=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$boot" = "1" ] && break
  sleep 2
done
for _ in $(seq 1 90); do
  adb shell pm path android >/dev/null 2>&1 && adb shell service check webviewupdate 2>/dev/null | grep -q ': found' && break
  sleep 2
done
adb shell wm dismiss-keyguard || true
adb shell settings put global window_animation_scale 0 || true
adb shell settings put global transition_animation_scale 0 || true
adb shell settings put global animator_duration_scale 0 || true
adb shell settings put secure anr_show_background 0 || true
adb shell settings put global hide_error_dialogs 1 || true
adb shell dumpsys webviewupdate | head -n 25 || true

FAILED=0
RESULTS_NDJSON="$OUT/logs/results.ndjson"
MATRIX_NDJSON="$OUT/logs/matrix.ndjson"
: > "$RESULTS_NDJSON"
: > "$MATRIX_NDJSON"
LOGCAT_LIVE="$OUT/logs/logcat-live.txt"
adb logcat -c || true
adb logcat -v time > "$LOGCAT_LIVE" 2>&1 &
LOGCAT_PID=$!
trap 'kill "$LOGCAT_PID" 2>/dev/null || true' EXIT

current_webview() {
  adb shell dumpsys webviewupdate 2>/dev/null | python3 -c 'import re,sys; m=re.search(r"Current WebView package \(name, version\):\s*\(([^,\s]+),\s*([^)\s]+)\)", sys.stdin.read()); print(f"{m.group(1)} {m.group(2)}" if m else "unknown")'
}
record_row() {
  python3 - "$RESULTS_NDJSON" "$1" "$2" "$3" "${4:-}" <<'PY'
import json, sys
p, name, status, detail, failure = sys.argv[1:6]
with open(p, "a") as fh:
    fh.write(json.dumps({"name": name, "status": status, "detail": detail, "failure": failure}) + "\n")
PY
}
record_matrix() {
  python3 - "$MATRIX_NDJSON" "$API" "$1" "$2" "$3" "$4" "$5" "$6" "${7:-}" <<'PY'
import json, sys
p, api, variant, part, status, mode, wv, detail, failure = sys.argv[1:10]
with open(p, "a") as fh:
    fh.write(json.dumps({
        "api": int(api), "variant": variant, "part": part,
        "status": status, "mode": mode, "webView": wv, "detail": detail, "failure": failure,
    }) + "\n")
PY
}

parse_sync_instrument() {
  local raw=$1 mode=$2
  python3 - "$raw" "$mode" "$RESULTS_NDJSON" <<'PY'
import json, re, sys
from pathlib import Path
raw = Path(sys.argv[1]).read_text(errors="replace")
mode = sys.argv[2]
ndjson = Path(sys.argv[3])
passed = "INSTRUMENTATION_RESULT: q8=PASS" in raw
checks_m = re.search(r"INSTRUMENTATION_RESULT: checks=(\d+)", raw)
measured_m = re.search(r"INSTRUMENTATION_RESULT: measured=([^\n]+)", raw)
fail_m = re.search(r"INSTRUMENTATION_RESULT: failure=([^\n]+)", raw)
detail = f"checks={checks_m.group(1) if checks_m else '?'}"
if measured_m:
    detail += f" ({measured_m.group(1).strip()})"
failure = ""
if not passed:
    failure = fail_m.group(1).strip() if fail_m else "\n".join(raw.splitlines()[-40:])
row = {"name": f"androidTest:SyncBoundaryInstrumentation({mode})", "status": "PASS" if passed else "FAIL", "detail": detail, "failure": failure}
with ndjson.open("a") as fh:
    fh.write(json.dumps(row) + "\n")
print(f"[{row['status']}] {row['name']}: {detail}")
if not passed:
    print(failure)
    sys.exit(1)
PY
}

prepare_rapier_bundle_apks() {
  [ -f "$RUNNER_TEMP/app.apks" ] && return 0
  [ -f "$RELEASE_AAB" ] || { echo "no release bundle was built ($RELEASE_AAB)"; exit 1; }
  bundletool_ready
  sha256sum "$RELEASE_AAB" | tee "$OUT/logs/bundle.sha256"
  java -jar "$RUNNER_TEMP/bundletool.jar" build-apks --bundle="$RELEASE_AAB" --output="$RUNNER_TEMP/app.apks" --local-testing --overwrite \
    --ks="$RUNNER_TEMP/ci-release.jks" --ks-pass=pass:android --ks-key-alias=ci --key-pass=pass:android 2>&1 | tee "$OUT/logs/build-apks.txt"
}

run_full_walk() {
  local variant_tag=$1 shot_pref=${2:-} test_pref=${3:-}
  local run_failed=0

  if [ "$APP" = watercolor ]; then
    if [ -f ci-upgrade-from.aab ] && [ -z "$test_pref" ]; then
      echo "== Watercolor update: the previous bundle, then this one over it =="
      bundletool_ready
      adb shell ls -1 /sdcard/Download > "$RUNNER_TEMP/download-before.txt" 2>/dev/null || true
      sha256sum ci-upgrade-from.aab | tee "$OUT/logs/upgrade-from.sha256"
      [ -f "$RELEASE_AAB" ] || { echo "no Watercolor release bundle was built"; return 1; }
      sha256sum "$RELEASE_AAB" | tee "$OUT/logs/bundle.sha256"
      for b in from:ci-upgrade-from.aab new:$RELEASE_AAB; do
        java -jar "$RUNNER_TEMP/bundletool.jar" build-apks --bundle="${b#*:}" --output="$RUNNER_TEMP/${b%%:*}.apks" --mode=universal --overwrite \
          --ks="$RUNNER_TEMP/ci-release.jks" --ks-pass=pass:android --ks-key-alias=ci --key-pass=pass:android > "$OUT/logs/build-apks-${b%%:*}.txt" 2>&1
        unzip -p "$RUNNER_TEMP/${b%%:*}.apks" universal.apk > "$RUNNER_TEMP/${b%%:*}.apk"
      done
      adb uninstall app.watercolor >/dev/null 2>&1 || true
      adb install -r -g "$RUNNER_TEMP/from.apk"
      adb shell am start -W -n app.watercolor/app.rapier.MainActivity >/dev/null 2>&1 || true; sleep 5; adb shell am force-stop app.watercolor
      adb root >/dev/null 2>&1 || true; adb wait-for-device; sdk_ready
      WC_PREFS=/data/data/app.watercolor/shared_prefs/rapier_state.xml
      adb shell "mkdir -p /data/data/app.watercolor/shared_prefs; cat $WC_PREFS 2>/dev/null" > "$RUNNER_TEMP/wc_state.xml" || true
      python3 - "$RUNNER_TEMP/wc_state.xml" <<'GRANT'
import re, sys
p = sys.argv[1]
x = open(p).read()
if not x.strip().startswith("<?xml"):
    x = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n</map>\n"
x = re.sub(r'\s*<boolean name="play_review_access"[^>]*/>', '', x).replace("</map>", '    <boolean name="play_review_access" value="true" />\n</map>')
open(p, "w").write(x)
GRANT
      adb push "$RUNNER_TEMP/wc_state.xml" "$WC_PREFS"
      WC_UID=$(adb shell stat -c %u /data/data/app.watercolor | tr -d '\r')
      adb shell chown "$WC_UID:$WC_UID" "$WC_PREFS"; adb shell chmod 660 "$WC_PREFS"
      adb unroot >/dev/null 2>&1 || true; adb wait-for-device; sleep 2
      adb shell dumpsys package app.watercolor | grep -m1 versionCode | tee "$OUT/logs/upgrade-from-version.txt"
      set +e
      CI_DEBUG_PKG=app.watercolor CI_UPGRADE_PHASE=before CI_RESULTS_NDJSON="$RESULTS_NDJSON" python3 ci-walk-watercolor-update.py 2>&1 | tee "$OUT/logs/walk-upgrade-before.log"
      set -e
      adb shell am force-stop app.watercolor || true
      plant_leftovers app.watercolor
      adb install -r -g "$RUNNER_TEMP/new.apk" 2>&1 | tee "$OUT/logs/install-update.txt"
      adb shell dumpsys package app.watercolor | grep -m1 versionCode | tee "$OUT/logs/installed-version.txt"
      set +e
      CI_DEBUG_PKG=app.watercolor CI_UPGRADE_PHASE=after CI_RESULTS_NDJSON="$RESULTS_NDJSON" python3 ci-walk-watercolor-update.py 2>&1 | tee "$OUT/logs/walk-upgrade-after.log"
      [ "${PIPESTATUS[0]}" -eq 0 ] || run_failed=1
      set -e
      adb uninstall app.watercolor >/dev/null 2>&1 || true
      adb shell ls -1 /sdcard/Download 2>/dev/null | tr -d '\r' | grep -vxF -f "$RUNNER_TEMP/download-before.txt" | while IFS= read -r made; do
        [ -n "$made" ] && adb shell rm -f "\"/sdcard/Download/$made\"" </dev/null
      done || true
    fi
    echo "== Installing Watercolor debug APK ($variant_tag) =="
    adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
    adb install -r -g "$DEBUG_APK"
    set +e
    CI_DEBUG_PKG="$DEBUG_PKG" CI_PLAY_BUNDLE=0 CI_SHOT_PREFIX="$shot_pref" CI_TEST_PREFIX="$test_pref" CI_RESULTS_NDJSON="$RESULTS_NDJSON" \
      python3 ci-walk-watercolor.py 2>&1 | tee "$OUT/logs/walk-watercolor-${variant_tag}.log"
    [ "${PIPESTATUS[0]}" -eq 0 ] || run_failed=1
    set -e
    return "$run_failed"
  fi

  if [ "$WALK_PART" != files ] && [ -z "$test_pref" ]; then
    echo "== Installing Rapier debug APK and androidTest APK =="
    adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
    adb uninstall "$TEST_PKG" >/dev/null 2>&1 || true
    adb uninstall "$SYNC_DEBUG_PKG" >/dev/null 2>&1 || true
    adb install -r -g "$DEBUG_APK"
    adb install -r -g "$TEST_APK"

    echo "== 1. SyncBoundaryInstrumentation (mode=absent) =="
    set +e
    timeout 120 adb shell am instrument -w -r -e mode absent "${TEST_PKG}/app.rapier.SyncBoundaryInstrumentation" > "$OUT/logs/instrument-sync-absent.txt" 2>&1
    set -e
    parse_sync_instrument "$OUT/logs/instrument-sync-absent.txt" "absent" || run_failed=1

    device_modes="symlink back"
    unzip -p "$TEST_APK" 'classes*.dex' 2>/dev/null | grep -ac 'app/rapier/DeviceBoundary' >/dev/null || device_modes=""
    for device_mode in $device_modes; do
      echo "== DeviceBoundary (mode=$device_mode) =="
      set +e
      timeout 180 adb shell am instrument -w -r -e mode $device_mode "${TEST_PKG}/app.rapier.SyncBoundaryInstrumentation" > "$OUT/logs/instrument-device-$device_mode.txt" 2>&1
      set -e
      parse_sync_instrument "$OUT/logs/instrument-device-$device_mode.txt" "$device_mode" || run_failed=1
    done

    if [ -f "$SYNC_APK" ]; then
      echo "== 2. SyncBoundaryInstrumentation (mode=paired) =="
      adb install -r -g "$SYNC_APK"
      set +e
      timeout 120 adb shell am instrument -w -r -e mode paired "${TEST_PKG}/app.rapier.SyncBoundaryInstrumentation" > "$OUT/logs/instrument-sync-paired.txt" 2>&1
      set -e
      parse_sync_instrument "$OUT/logs/instrument-sync-paired.txt" "paired" || run_failed=1

      if [ -f ci-walk-signing.py ] && [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -ge 33 ]; then
        echo "== 2b. The signing notice: a link handed over, the notification question, a signature, the notice =="
        set +e
        CI_DEBUG_PKG="$DEBUG_PKG" CI_SYNC_DEBUG_PKG="$SYNC_DEBUG_PKG" CI_PLAY_BUNDLE=0 CI_RESULTS_NDJSON="$RESULTS_NDJSON" \
          python3 ci-walk-signing.py 2>&1 | tee "$OUT/logs/walk-signing-${variant_tag}.log"
        [ "${PIPESTATUS[0]}" -eq 0 ] || run_failed=1
        set -e
      fi

      echo "== 3. SyncBoundaryInstrumentation (mode=wrong-signature) =="
      WORK_SIGN=$(mktemp -d)
      EPHEM_KS="$WORK_SIGN/impostor.p12"
      IMPOSTOR_APK="$WORK_SIGN/sync-impostor.apk"
      keytool -genkeypair -keystore "$EPHEM_KS" -storetype PKCS12 -storepass android -keypass android \
        -alias impostor -keyalg RSA -keysize 2048 -validity 2 -dname "CN=CI Impostor Test" >/dev/null 2>&1
      BT_DIR=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)
      cp "$SYNC_APK" "$IMPOSTOR_APK"
      "$BT_DIR/apksigner" sign --ks "$EPHEM_KS" --ks-type PKCS12 --ks-pass pass:android --key-pass pass:android "$IMPOSTOR_APK"
      adb uninstall "$SYNC_DEBUG_PKG" >/dev/null 2>&1 || true
      adb install -r -g "$IMPOSTOR_APK"
      rm -rf "$WORK_SIGN"
      set +e
      timeout 120 adb shell am instrument -w -r -e mode wrong-signature "${TEST_PKG}/app.rapier.SyncBoundaryInstrumentation" > "$OUT/logs/instrument-sync-wrong-signature.txt" 2>&1
      set -e
      parse_sync_instrument "$OUT/logs/instrument-sync-wrong-signature.txt" "wrong-signature" || run_failed=1
      adb uninstall "$SYNC_DEBUG_PKG" >/dev/null 2>&1 || true
    fi
  fi

  local walk_pkg="$DEBUG_PKG" play_bundle=0 up_phase=""
  if [ "$CI_RELEASE_BUILD" = 1 ]; then
    echo "== Release bundle installed the Play way ($variant_tag) =="
    prepare_rapier_bundle_apks
    adb uninstall app.rapier >/dev/null 2>&1 || true
    if [ -f ci-upgrade-from.aab ] && [ "$WALK_PART" != screens ] && [ -z "$test_pref" ]; then
      echo "== Upgrade: the previous bundle, then this one over it as an update =="
      sha256sum ci-upgrade-from.aab | tee "$OUT/logs/upgrade-from.sha256"
      java -jar "$RUNNER_TEMP/bundletool.jar" build-apks --bundle=ci-upgrade-from.aab --output="$RUNNER_TEMP/from.apks" --local-testing --overwrite \
        --ks="$RUNNER_TEMP/ci-release.jks" --ks-pass=pass:android --ks-key-alias=ci --key-pass=pass:android 2>&1 | tee "$OUT/logs/build-apks-from.txt"
      bundle_install "$RUNNER_TEMP/from.apks" 2>&1 | tee "$OUT/logs/install-apks-from.txt"
      adb shell dumpsys package app.rapier | grep -m1 versionCode | tee "$OUT/logs/upgrade-from-version.txt"
      set +e
      CI_DEBUG_PKG=app.rapier CI_PLAY_BUNDLE=1 CI_UPGRADE_PHASE=before CI_RESULTS_NDJSON="$RESULTS_NDJSON" \
        python3 ci-walk-rapier.py 2>&1 | tee "$OUT/logs/walk-upgrade-before.log"
      set -e
      adb shell am force-stop app.rapier || true
      plant_leftovers app.rapier
      up_phase="after"
    fi
    bundle_install "$RUNNER_TEMP/app.apks" 2>&1 | tee "$OUT/logs/install-apks.txt"
    adb shell dumpsys package app.rapier | grep -m1 versionCode | tee "$OUT/logs/installed-version.txt"
    adb shell pm path app.rapier | tee "$OUT/logs/installed-splits.txt"
    adb shell ls -R /sdcard/Android/data/app.rapier/files 2>&1 | head -n 60 > "$OUT/logs/local-testing-packs.txt" || true
    walk_pkg="app.rapier"
    play_bundle=1
  else
    adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
    adb install -r -g "$DEBUG_APK"
  fi
  echo "== 4. Rapier UI walk ($variant_tag, part=$WALK_PART) =="
  set +e
  CI_DEBUG_PKG="$walk_pkg" CI_PLAY_BUNDLE="$play_bundle" CI_UPGRADE_PHASE="$up_phase" \
    CI_SHOT_PREFIX="$shot_pref" CI_TEST_PREFIX="$test_pref" CI_RESULTS_NDJSON="$RESULTS_NDJSON" \
    python3 ci-walk-rapier.py 2>&1 | tee "$OUT/logs/walk-rapier-${variant_tag}.log"
  [ "${PIPESTATUS[0]}" -eq 0 ] || run_failed=1
  set -e
  return "$run_failed"
}

STOCK_MAJOR=$(current_webview | awk '{split($2,v,"."); print v[1]+0}')
adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
BELOW_MIN=$(adb install -r -g "$DEBUG_APK" 2>&1 || true)
if printf '%s' "$BELOW_MIN" | grep -q INSTALL_FAILED_OLDER_SDK; then
  echo "== API $API is under the app's minSdk: it does not install =="
  record_row "api${API}:belowMinSdk" "PASS" "the APK is refused: INSTALL_FAILED_OLDER_SDK"
  record_matrix "stock" "$WALK_PART" "PASS" "below-min-sdk" "$(current_webview)" "does not install under the app's minSdk"
  record_matrix "current" "$WALK_PART" "PASS" "below-min-sdk" "$(current_webview)" "does not install under the app's minSdk"
elif [ "$API" -lt "$NEWEST_API" ] || [ "${STOCK_MAJOR:-0}" -lt "${CI_WEBVIEW_FLOOR:-140}" ]; then
  STOCK_WV=$(current_webview)
  echo "== API $API / stock WebView ($STOCK_WV, part=$WALK_PART) =="
  STOCK_PKG="$DEBUG_PKG"
  NO_CLEAR_ARGS=()
  if [ "$APP" = rapier ] && [ "$CI_RELEASE_BUILD" = 1 ]; then
    prepare_rapier_bundle_apks
    adb uninstall app.rapier >/dev/null 2>&1 || true
    bundle_install "$RUNNER_TEMP/app.apks" > "$OUT/logs/install-apks-stock.txt" 2>&1
    STOCK_PKG="app.rapier"
    NO_CLEAR_ARGS=(--no-clear)
  else
    adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
    adb install -r -g "$DEBUG_APK"
  fi
  set +e
  python3 ci-webview.py check-stock "$STOCK_PKG" "app.rapier.MainActivity" "$CI_APP_LABEL" "$OUT" \
    --api "$API" --app "$APP" --prefix stock "${NO_CLEAR_ARGS[@]}" > "$OUT/logs/stock-check.json" 2>&1
  STOCK_RC=$?
  set -e
  if [ "$STOCK_RC" -eq 0 ]; then
    DETAIL=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("detail",""))' "$OUT/stock-report.json" 2>/dev/null || echo "Update button opened Play page")
    record_row "api${API}/stock:webviewUpdateScreen" "PASS" "$DETAIL"
    record_matrix "stock" "$WALK_PART" "PASS" "webview-update-screen" "$STOCK_WV" "$DETAIL"
  elif [ "$STOCK_RC" -eq 10 ]; then
    echo "== API $API / stock WebView opened app; running walk ($WALK_PART) to verify =="
    if run_full_walk "stock" "stock-" "api${API}/stock:"; then
      record_matrix "stock" "$WALK_PART" "PASS" "full-walk" "$STOCK_WV" "walk passed on stock WebView"
    else
      FAILED=1
      record_matrix "stock" "$WALK_PART" "FAIL" "full-walk" "$STOCK_WV" "" "walk failed on stock WebView"
    fi
  else
    FAILED=1
    FAIL_MSG=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d.get("failure","stock WebView check failed"))' "$OUT/stock-report.json" 2>/dev/null || cat "$OUT/logs/stock-check.json")
    record_row "api${API}/stock:webviewUpdateScreen" "FAIL" "webView=$STOCK_WV" "$FAIL_MSG"
    record_matrix "stock" "$WALK_PART" "FAIL" "webview-update-screen" "$STOCK_WV" "" "$FAIL_MSG"
  fi
  adb uninstall "$STOCK_PKG" >/dev/null 2>&1 || true
  adb shell "rm -rf /sdcard/Download/* /sdcard/Documents/*" >/dev/null 2>&1 || true

  echo "== API $API / installing pinned Chromium SystemWebView =="
  set +e
  python3 ci-webview.py install "$API" "$RUNNER_TEMP/SystemWebView.apk" > "$OUT/logs/webview-install.json" 2> "$OUT/logs/webview-install.err"
  WV_RC=$?
  set -e
  cat "$OUT/logs/webview-install.err" >&2 || true
  if [ "$WV_RC" -ne 0 ]; then
    FAILED=1
    ERR=$(tail -n 40 "$OUT/logs/webview-install.err")
    record_row "api${API}/current:webviewInstall" "FAIL" "" "$ERR"
    record_matrix "current" "$WALK_PART" "FAIL" "full-walk" "install-failed" "" "$ERR"
  else
    CUR_WV=$(current_webview)
    record_row "api${API}/current:webviewInstall" "PASS" "$CUR_WV"
    CUR_MAJOR=$(echo "$CUR_WV" | awk '{split($2,v,"."); print v[1]+0}')
    if [ "${CUR_MAJOR:-0}" -lt "${CI_WEBVIEW_FLOOR:-140}" ]; then
      echo "== API $API / current WebView ($CUR_WV) is under the floor ${CI_WEBVIEW_FLOOR:-140}: update screen check =="
      if [ "$APP" = rapier ] && [ "$CI_RELEASE_BUILD" = 1 ]; then
        adb uninstall app.rapier >/dev/null 2>&1 || true
        bundle_install "$RUNNER_TEMP/app.apks" > "$OUT/logs/install-apks-current.txt" 2>&1
      else
        adb uninstall "$DEBUG_PKG" >/dev/null 2>&1 || true
        adb install -r -g "$DEBUG_APK"
      fi
      [ ! -f "$OUT/stock-report.json" ] || mv "$OUT/stock-report.json" "$OUT/stock-report.kept"
      set +e
      python3 ci-webview.py check-stock "$STOCK_PKG" "app.rapier.MainActivity" "$CI_APP_LABEL" "$OUT" \
        --api "$API" --app "$APP" --prefix current "${NO_CLEAR_ARGS[@]}" > "$OUT/logs/current-floor-check.json" 2>&1
      CUR_RC=$?
      set -e
      [ ! -f "$OUT/stock-report.json" ] || mv "$OUT/stock-report.json" "$OUT/current-floor-report.json"
      [ ! -f "$OUT/stock-report.kept" ] || mv "$OUT/stock-report.kept" "$OUT/stock-report.json"
      if [ "$CUR_RC" -eq 0 ]; then
        record_row "api${API}/current:webviewUpdateScreen" "PASS" "webView=$CUR_WV under the floor"
        record_matrix "current" "$WALK_PART" "PASS" "webview-update-screen" "$CUR_WV" "under the floor: the update screen"
      else
        FAILED=1
        record_row "api${API}/current:webviewUpdateScreen" "FAIL" "webView=$CUR_WV under the floor" "check-stock exited $CUR_RC"
        record_matrix "current" "$WALK_PART" "FAIL" "webview-update-screen" "$CUR_WV" "" "under the floor and no update screen (exit $CUR_RC)"
      fi
    elif run_full_walk "current" "" ""; then
      record_matrix "current" "$WALK_PART" "PASS" "full-walk" "$CUR_WV" "full walk passed"
    else
      FAILED=1
      record_matrix "current" "$WALK_PART" "FAIL" "full-walk" "$CUR_WV" "" "full walk failed on current WebView"
    fi
  fi
else
  STOCK_WV=$(current_webview)
  if run_full_walk "stock" "" ""; then
    record_matrix "stock" "$WALK_PART" "PASS" "full-walk" "$STOCK_WV" "full walk passed"
  else
    FAILED=1
    record_matrix "stock" "$WALK_PART" "FAIL" "full-walk" "$STOCK_WV" "" "full walk failed"
  fi
fi

python3 - "$RESULTS_NDJSON" "$MATRIX_NDJSON" "$OUT/summary.json" "$APP" "$API" "$TARGET" "$WALK_PART" "$FAILED" "$OUT/screenshots" <<'PY'
import json, sys
from pathlib import Path
rows = [json.loads(line) for line in Path(sys.argv[1]).read_text().splitlines() if line.strip()]
mat = [json.loads(line) for line in Path(sys.argv[2]).read_text().splitlines() if line.strip()]
shots = sorted(p.name for p in Path(sys.argv[9]).glob("*.png"))
Path(sys.argv[3]).write_text(json.dumps({
    "app": sys.argv[4],
    "api": int(sys.argv[5]),
    "target": sys.argv[6],
    "part": sys.argv[7],
    "failed": sys.argv[8] != "0",
    "matrix": mat,
    "tests": rows,
    "screenshots": shots,
}, indent=2) + "\n")
PY

[ "$FAILED" = 0 ]
