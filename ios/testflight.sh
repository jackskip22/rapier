#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
set -euo pipefail

rapier_select_latest_xcode_and_require_ios27() {
  local apps_dir="${RAPIER_APPLICATIONS_DIR:-/Applications}"
  local plist_buddy="${RAPIER_PLISTBUDDY:-/usr/libexec/PlistBuddy}"
  if [[ -z "${DEVELOPER_DIR:-}" && -d "$apps_dir" ]]; then
    local best_xcode="" best_ver="0" candidate ver
    shopt -s nullglob
    for candidate in "$apps_dir"/Xcode*.app; do
      [[ -d "$candidate/Contents/Developer" ]] || continue
      ver="$("$plist_buddy" -c 'Print :CFBundleShortVersionString' "$candidate/Contents/Info.plist" 2>/dev/null || echo 0)"
      if [[ -z "$best_xcode" ]] || [[ "$(printf '%s\n%s\n' "$best_ver" "$ver" | sort -V | tail -n1)" == "$ver" && "$ver" != "$best_ver" ]]; then
        best_ver="$ver"
        best_xcode="$candidate/Contents/Developer"
      fi
    done
    shopt -u nullglob
    [[ -n "$best_xcode" ]] && export DEVELOPER_DIR="$best_xcode"
  fi
  local sdk_ver sdk_major
  sdk_ver="$(xcrun --sdk iphoneos --show-sdk-version 2>/dev/null || true)"
  sdk_major="${sdk_ver%%.*}"
  if [[ -z "$sdk_major" || ! "$sdk_major" =~ ^[0-9]+$ || "$sdk_major" -lt 27 ]]; then
    echo "Refusing App Store Connect build: latest iOS SDK must be 27 or later (got '${sdk_ver:-missing}')." >&2
    return 1
  fi
}

rapier_verify_upload_sdk_line() {
  local log_file="$1" sdk_line ver
  if grep -Eiq 'ITMS-90725|SDK version issue' "$log_file"; then
    echo "Refusing to report upload complete: upload log reported an SDK version issue ($log_file)." >&2
    return 1
  fi
  sdk_line="$(grep -Ei 'iphoneos[0-9]+(\.[0-9]+)?|iOS [0-9]+(\.[0-9]+)? SDK|SDK.*iphoneos|DTSDKName.*iphoneos' "$log_file" | tail -n1 || true)"
  if [[ -z "$sdk_line" ]]; then
    echo "Refusing to report upload complete: no SDK line found in upload log ($log_file)." >&2
    return 1
  fi
  ver="$(printf '%s' "$sdk_line" | sed -E 's/.*(iphoneos|iOS )([0-9]+).*/\2/i')"
  if [[ ! "$ver" =~ ^[0-9]+$ || "$ver" -lt 27 ]]; then
    echo "Refusing to report upload complete: upload log SDK line is below iOS 27: $sdk_line" >&2
    return 1
  fi
}
if [[ "${RAPIER_SOURCE_TESTFLIGHT_HELPERS_ONLY:-0}" == "1" ]]; then
  return 0 2>/dev/null || exit 0
fi
rapier_select_latest_xcode_and_require_ios27

cd "$(dirname "$0")"
: "${BUILD_NUMBER:?set BUILD_NUMBER}"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || { echo "BUILD_NUMBER must be a whole number" >&2; exit 1; }
missing=""
for name in APPLE_TEAM_ID ASC_KEY_ID ASC_ISSUER_ID ASC_PRIVATE_KEY; do [ -n "${!name:-}" ] || missing="$missing $name"; done
[ -z "$missing" ] || { echo "missing secrets:$missing" >&2; exit 1; }
[ -f OpusConverter/WebBundle/Opus.html ] && [ -f OpusConverter/WebBundle/manifest.json ] || { echo "the page bundle is not staged (node ios-opus/stage-opus.mjs)" >&2; exit 1; }
[ -f OpusConverter/OpusAppIcon.icon/icon.json ] || { echo "the app icon is missing (ios-opus/OpusConverter/OpusAppIcon.icon)" >&2; exit 1; }

work="${RUNNER_TEMP:-$(mktemp -d)}/opus-testflight"
rm -rf "$work"
mkdir -p "$work/keys"
chmod 700 "$work/keys"
trap 'rm -rf "$work/keys"' EXIT
key="$work/keys/AuthKey_${ASC_KEY_ID}.p8"
node ./ci-helpers.mjs prepare-signing "$key" "$work/ExportOptions.plist" ExportOptions.plist
/usr/libexec/PlistBuddy -c "Set :destination upload" "$work/ExportOptions.plist"
sed -i '' "s/^RAPIER_BUILD_NUMBER = .*/RAPIER_BUILD_NUMBER = $BUILD_NUMBER/" build-version.xcconfig

command -v xcodegen >/dev/null 2>&1 || brew install xcodegen
xcodegen generate

auth=(-allowProvisioningUpdates -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$key")
xcodebuild archive -project OpusConverter.xcodeproj -scheme OpusConverter -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$work/OpusConverter.xcarchive" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic CODE_SIGNING_ALLOWED=NO "${auth[@]}"
cp "$work/ExportOptions.plist" "$work/ExportOptions-check.plist"
/usr/libexec/PlistBuddy -c "Set :destination export" "$work/ExportOptions-check.plist"
xcodebuild -exportArchive -archivePath "$work/OpusConverter.xcarchive" -exportPath "$work/check" \
  -exportOptionsPlist "$work/ExportOptions-check.plist" "${auth[@]}"
unzip -q "$work/check/"*.ipa -d "$work/check/ipa"
for bundle in "$work/check/ipa/Payload/OpusConverter.app" "$work/check/ipa/Payload/OpusConverter.app/PlugIns/OpusShareExtension.appex"; do
  codesign -d --entitlements - --xml "$bundle" 2>/dev/null | grep -q "group.app.opusconverter" \
    || { echo "$bundle was signed without group.app.opusconverter: shared audio would be lost" >&2; exit 1; }
done
upload_log="$work/upload.log"
{
  archive_sdk="$(/usr/libexec/PlistBuddy -c 'Print :ApplicationProperties:DTSDKName' "$work/OpusConverter.xcarchive/Info.plist" 2>/dev/null || echo "iphoneos$(xcrun --sdk iphoneos --show-sdk-version)")"
  echo "Archive DTSDKName: $archive_sdk"
xcodebuild -exportArchive -archivePath "$work/OpusConverter.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/ExportOptions.plist" "${auth[@]}"
} 2>&1 | tee "$upload_log"
rapier_verify_upload_sdk_line "$upload_log"
echo "Opus Converter $(sed -n 's/^RAPIER_MARKETING_VERSION = //p' build-version.xcconfig) build $BUILD_NUMBER uploaded to TestFlight"
