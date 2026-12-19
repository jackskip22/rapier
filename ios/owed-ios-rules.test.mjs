// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);
const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');

function walkSwift(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSwift(full));
    else if (entry.name.endsWith('.swift')) out.push(full);
  }
  return out;
}

test('H10-B42: Every iOS testflight.sh selects newest Xcode, enforces iOS 27+ SDK, and checks upload log SDK line before completion', () => {
  const scripts = ['ios/testflight.sh', 'ios-jpegxl/testflight.sh', 'ios-opus/testflight.sh'];
  for (const rel of scripts) {
    const src = readRepo(rel);
    assert.match(src, /rapier_select_latest_xcode_and_require_ios27/, `${rel} must select newest Xcode and check iOS 27+ SDK`);
    assert.match(src, /rapier_verify_upload_sdk_line "\$upload_log"/, `${rel} must verify upload log SDK line`);
    const verifyPos = src.lastIndexOf('rapier_verify_upload_sdk_line "$upload_log"');
    const donePos = src.lastIndexOf('uploaded to TestFlight');
    assert.ok(verifyPos > 0 && donePos > verifyPos, `${rel} must verify upload log SDK line BEFORE printing uploaded to TestFlight`);

    const tmp = mkdtempSync(join(tmpdir(), 'ios-sdk27-'));
    try {
      const bin = join(tmp, 'bin');
      const apps = join(tmp, 'Applications');
      mkdirSync(bin, {recursive: true});
      mkdirSync(join(apps, 'Xcode_16.app/Contents/Developer'), {recursive: true});
      mkdirSync(join(apps, 'Xcode_27.app/Contents/Developer'), {recursive: true});

      const pb = join(bin, 'PlistBuddy');
      writeFileSync(pb, '#!/usr/bin/env bash\ncase "$*" in *Xcode_27*) echo 27.1 ;; *) echo 16.4 ;; esac\n');
      chmodSync(pb, 0o755);

      writeFileSync(join(bin, 'xcrun'), `#!/usr/bin/env bash
if [[ "\${MOCK_SDK_VER:-}" != "" ]]; then echo "\$MOCK_SDK_VER"; exit 0; fi
if [[ "\${DEVELOPER_DIR:-}" == *"Xcode_27.app"* ]]; then echo "27.1"; else echo "18.2"; fi
`);
      chmodSync(join(bin, 'xcrun'), 0o755);

      const scriptPath = join(repoRoot, rel);
      const runHelper = (cmd, extraEnv = {}) => spawnSync('bash', ['-c', `
        set -euo pipefail
        export PATH="${bin}:$PATH"
        export RAPIER_APPLICATIONS_DIR="${apps}"
        export RAPIER_PLISTBUDDY="${pb}"
        RAPIER_SOURCE_TESTFLIGHT_HELPERS_ONLY=1 source "${scriptPath}"
        ${cmd}
      `], {encoding: 'utf8', env: {...process.env, ...extraEnv}});

      const autoPick = runHelper('unset DEVELOPER_DIR; rapier_select_latest_xcode_and_require_ios27 && [[ "$DEVELOPER_DIR" == *"Xcode_27.app"* ]]');
      assert.equal(autoPick.status, 0, autoPick.stderr);

      const oldSdk = runHelper('rapier_select_latest_xcode_and_require_ios27', {MOCK_SDK_VER: '26.4'});
      assert.notEqual(oldSdk.status, 0, `${rel} must refuse iOS 26 SDK`);

      const badLog = join(tmp, 'bad.log');
      writeFileSync(badLog, 'Exported IPA\nArchive DTSDKName: iphoneos26.2\n');
      assert.notEqual(runHelper(`rapier_verify_upload_sdk_line "${badLog}"`).status, 0);

      const emptyLog = join(tmp, 'empty.log');
      writeFileSync(emptyLog, 'Done without SDK line\n');
      assert.notEqual(runHelper(`rapier_verify_upload_sdk_line "${emptyLog}"`).status, 0);

      const goodLog = join(tmp, 'good.log');
      writeFileSync(goodLog, 'Archive DTSDKName: iphoneos27.1\nUpload succeeded\n');
      assert.equal(runHelper(`rapier_verify_upload_sdk_line "${goodLog}"`).status, 0);
    } finally {
      rmSync(tmp, {recursive: true, force: true});
    }
  }
});

test('H10-B43, B44, B46, B47, B48, B49 & B50: iOS apps are free (no StoreKit/price), use Apple system font (no Geist), Liquid Glass & Duo layout, ProRAW, no Video Shrinker iOS, and native Watercolor/Opus Swift UI', () => {
  assert.equal(existsSync(join(repoRoot, 'ios-video-shrinker')), false, 'There must be no Video Shrinker for iOS');
  assert.equal(existsSync(join(repoRoot, 'ios-shrinker')), false, 'There must be no Video Shrinker for iOS');

  for (const appDir of ['ios', 'ios-jpegxl', 'ios-opus']) {
    const swiftFiles = walkSwift(join(repoRoot, appDir));
    assert.ok(swiftFiles.length > 0);
    for (const file of swiftFiles) {
      if (file.includes('Tests/')) continue;
      const code = readFileSync(file, 'utf8');
      assert.doesNotMatch(code, /\bimport\s+StoreKit\b|Product\.products\(for:/, `${file} must remain free with no StoreKit purchase`);
    }
  }

  for (const appSub of ['ios-jpegxl/JPEGXL', 'ios-opus/OpusConverter']) {
    const combined = walkSwift(join(repoRoot, appSub)).map(f => readFileSync(f, 'utf8')).join('\n');
    assert.doesNotMatch(combined, /Font\.custom\(\s*"Geist/i);
    assert.match(combined, /\.system\(/);
  }

  const jxlAll = walkSwift(join(repoRoot, 'ios-jpegxl/JPEGXL')).map(f => readFileSync(f, 'utf8')).join('\n');
  assert.match(jxlAll, /Exact/);
  assert.match(jxlAll, /Smaller/);
  assert.match(jxlAll, /Advanced/);
  assert.equal(existsSync(join(repoRoot, 'ios-jpegxl/JPEGXL/Engine/JXLDNGConverter.swift')), true);

  const opusAll = walkSwift(join(repoRoot, 'ios-opus/OpusConverter')).map(f => readFileSync(f, 'utf8')).join('\n');
  assert.match(opusAll, /horizontalSizeClass|Duo|Split/i);
  assert.match(opusAll, /glassEffect|Glass/);

  const iosAll = walkSwift(join(repoRoot, 'ios')).map(f => readFileSync(f, 'utf8')).join('\n');
  assert.match(iosAll, /Watercolor|Studio|Command/i);
});
