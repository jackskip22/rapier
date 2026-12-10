#!/bin/bash
# SPDX-License-Identifier: AGPL-3.0-only
# Signs Opus Converter (app.opusconverter, with its share extension) with Xcode's cloud-managed certificates through an App
# Store Connect API key and uploads it to TestFlight. Run from ios-opus/ on macOS after `node ios-opus/stage-opus.mjs` (the page
# bundle and the app icon staged). Needs APPLE_TEAM_ID, ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY (the .p8 text) and
# BUILD_NUMBER in the environment. The key is written to a private folder and deleted on exit. Watercolor's ios/testflight.sh
# is the same flow.
set -euo pipefail
cd "$(dirname "$0")"
: "${BUILD_NUMBER:?set BUILD_NUMBER}"
[[ "$BUILD_NUMBER" =~ ^[0-9]+$ ]] || { echo "BUILD_NUMBER must be a whole number" >&2; exit 1; }
missing=""
for name in APPLE_TEAM_ID ASC_KEY_ID ASC_ISSUER_ID ASC_PRIVATE_KEY; do [ -n "${!name:-}" ] || missing="$missing $name"; done
[ -z "$missing" ] || { echo "missing secrets:$missing" >&2; exit 1; }
[ -f OpusConverter/WebBundle/Opus.html ] || { echo "the page bundle is not staged (node ios-opus/stage-opus.mjs)" >&2; exit 1; }
[ -f OpusConverter/OpusAppIcon.icon/icon.json ] || { echo "the app icon is missing (ios-opus/OpusConverter/OpusAppIcon.icon)" >&2; exit 1; }

work="${RUNNER_TEMP:-$(mktemp -d)}/opus-testflight"
rm -rf "$work"
mkdir -p "$work/keys"
chmod 700 "$work/keys"
trap 'rm -rf "$work/keys"' EXIT
key="$work/keys/AuthKey_${ASC_KEY_ID}.p8"
# Writes the key and the ExportOptions with the Team ID using ios-opus's own ci-helpers.mjs.
node ./ci-helpers.mjs prepare-signing "$key" "$work/ExportOptions.plist" ExportOptions.plist
/usr/libexec/PlistBuddy -c "Set :destination upload" "$work/ExportOptions.plist"
sed -i '' "s/^RAPIER_BUILD_NUMBER = .*/RAPIER_BUILD_NUMBER = $BUILD_NUMBER/" build-version.xcconfig

command -v xcodegen >/dev/null 2>&1 || brew install xcodegen
xcodegen generate

auth=(-allowProvisioningUpdates -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID" -authenticationKeyPath "$key")
# The archive is unsigned: automatic signing for an archive wants a development profile, which needs a registered device.
# The export step signs for App Store Connect with cloud-managed distribution signing instead.
xcodebuild archive -project OpusConverter.xcodeproj -scheme OpusConverter -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$work/OpusConverter.xcarchive" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic CODE_SIGNING_ALLOWED=NO "${auth[@]}"
# destination upload: the export signs for App Store Connect and sends the build to TestFlight in one step.
xcodebuild -exportArchive -archivePath "$work/OpusConverter.xcarchive" -exportPath "$work/export" \
  -exportOptionsPlist "$work/ExportOptions.plist" "${auth[@]}"
echo "Opus Converter $(sed -n 's/^RAPIER_MARKETING_VERSION = //p' build-version.xcconfig) build $BUILD_NUMBER uploaded to TestFlight"
