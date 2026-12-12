#!/bin/bash
# SPDX-License-Identifier: MIT
# Signs JPEGXL (`app.jpegxl` + `app.jpegxl.share`) with Xcode's cloud-managed certificates through an
# App Store Connect API key and uploads it to TestFlight. Run from ios-jpegxl/ on macOS after
# `node ios-jpegxl/stage-jxl.mjs --release`.
set -euo pipefail
cd "$(dirname "$0")"
: "${BUILD_NUMBER:?set BUILD_NUMBER}"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || { echo "BUILD_NUMBER must be a whole number" >&2; exit 1; }
missing=""
for name in APPLE_TEAM_ID ASC_KEY_ID ASC_ISSUER_ID ASC_PRIVATE_KEY; do [ -n "${!name:-}" ] || missing="$missing $name"; done
[ -z "$missing" ] || { echo "missing secrets:$missing" >&2; exit 1; }
[ -f JPEGXL/EngineWeb/manifest.json ] || { echo "the engine bundle is not staged (node ios-jpegxl/stage-jxl.mjs --release)" >&2; exit 1; }
[ -f JPEGXL/JPEGXLAppIcon.icon/icon.json ] || { echo "the app icon is missing (ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon)" >&2; exit 1; }

work="${RUNNER_TEMP:-$(mktemp -d)}/jpegxl-testflight"
rm -rf "$work"
mkdir -p "$work/keys"
chmod 700 "$work/keys"
trap 'rm -rf "$work/keys"' EXIT
key="$work/keys/AuthKey_${ASC_KEY_ID}.p8"
node ci-helpers.mjs prepare-signing "$key" "$work/ExportOptions.plist" ExportOptions.plist
/usr/libexec/PlistBuddy -c "Set :destination upload" "$work/ExportOptions.plist"
sed -i '' "s/^RAPIER_BUILD_NUMBER = .*/RAPIER_BUILD_NUMBER = $BUILD_NUMBER/" build-version.xcconfig

command -v xcodegen >/dev/null 2>&1 || brew install xcodegen
xcodegen generate

auth=(-allowProvisioningUpdates -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$key")
# The archive is unsigned: automatic signing for an archive wants a development profile, which needs a registered device.
# The export step signs for App Store Connect with cloud-managed distribution signing instead (Opus Converter, 30 Nov).
xcodebuild archive -project JPEGXL.xcodeproj -scheme JPEGXL -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$work/JPEGXL.xcarchive" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic CODE_SIGNING_ALLOWED=NO "${auth[@]}"
xcodebuild -exportArchive -archivePath "$work/JPEGXL.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/ExportOptions.plist" "${auth[@]}"
echo "JPEGXL $(sed -n 's/^RAPIER_MARKETING_VERSION = //p' build-version.xcconfig) build $BUILD_NUMBER uploaded to TestFlight"
