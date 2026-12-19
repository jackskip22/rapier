// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function walkSwiftFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSwiftFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.swift')) out.push(full);
  }
  return out;
}

export function assertWatercolorSwiftHygiene() {
  const prodDir = join(here, 'Watercolor');
  const swiftFiles = walkSwiftFiles(prodDir).filter(f => !f.includes('WebBundle'));
  const placeholderRe = /\b(TODO|FIXME|TBD|Lorem ipsum)\b/i;

  for (const file of swiftFiles) {
    const raw = readFileSync(file, 'utf8');
    assert.equal(placeholderRe.test(raw), false, `Placeholder text found in ${file}`);
    assert.doesNotMatch(raw, /\btry!/, `try! forbidden in ${file}`);
  }

  const componentsSwift = readFileSync(join(prodDir, 'Native', 'NativeComponents.swift'), 'utf8');
  assert.doesNotMatch(componentsSwift, /<<|>>/, 'Bitshift operators forbidden in NativeComponents.swift');
  assert.doesNotMatch(componentsSwift, /control\.unit!/);

  for (const rel of [
    join('Native', 'WatercolorDrawChrome.swift'),
    join('Native', 'WatercolorLayersAndTools.swift'),
    join('Native', 'WatercolorStudio.swift'),
  ]) {
    const swift = readFileSync(join(prodDir, rel), 'utf8');
    assert.doesNotMatch(swift, /"oil"|"acrylic"/, `${rel} must not carry Oil or Acrylic on iOS`);
  }

  const vcSwift = readFileSync(join(prodDir, 'WatercolorViewController.swift'), 'utf8');
  for (const kind of ['Action', 'Response']) {
    const sig = new RegExp(
      `decidePolicyFor\\s+\\w+:\\s*WKNavigation${kind},\\s*decisionHandler:\\s*((?:@\\w+\\s+)*)\\(WKNavigation${kind}Policy\\)\\s*->\\s*Void`,
    ).exec(vcSwift);
    assert.ok(sig, `Missing WKNavigation${kind} policy signature`);
    for (const attr of ['@escaping', '@MainActor', '@Sendable']) {
      assert.ok(sig[1].includes(attr), `WKNavigation${kind} handler missing ${attr}`);
    }
  }
}

test('Item 5: WatercolorDocuments handles interactive sheet dismissal and lost remote picker presentation, guards active saves with a background task, and coordinates cloud downloads off-main', () => {
  const docs = readFileSync(join(here, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');

  assert.match(docs, /final class WatercolorDocuments:\s*NSObject,\s*UIDocumentPickerDelegate,\s*UIAdaptivePresentationControllerDelegate/);
  assert.match(docs, /picker\.presentationController\?\.delegate = self/);
  assert.match(docs, /func presentationControllerDidDismiss\(_ presentationController: UIPresentationController\)/);
  assert.match(docs, /func reconcileLostDocumentPickerPresentationIfNeeded\(/);
  assert.match(docs, /documentPickerPresentationDelayLimit:\s*TimeInterval\s*=\s*4\.0/);

  assert.match(docs, /app\.watercolor\.document-save/);
  assert.match(docs, /FileProtectionType\.completeUntilFirstUserAuthentication/);

  assert.match(docs, /static func requiresCloudDownload\(for url: URL\) -> Bool/);
  assert.match(docs, /static func materializeUbiquitousFileOffMainActor\(/);

  assertWatercolorSwiftHygiene();
});

test('Item 6: WatercolorViewController releases all touch-holding recognizers across scene deactivation/activation and SceneDelegate clears non-background resign checkpoints on activation', () => {
  const vc = readFileSync(join(here, 'Watercolor', 'WatercolorViewController.swift'), 'utf8');
  const app = readFileSync(join(here, 'Watercolor', 'WatercolorApp.swift'), 'utf8');

  assert.match(vc, /static func releaseHeldTouchRecognizers\(in rootView: UIView\?\)/);
  assert.match(vc, /func onSceneDidBecomeActive\(\)/);
  assert.match(vc, /didReceiveTouchSinceResign/);

  assert.match(app, /func handleSceneDidBecomeActive\(\)/);
  assert.match(app, /rootController\?\.onSceneDidBecomeActive\(\)/);

  assertWatercolorSwiftHygiene();
});

test('Item 7: WatercolorImageAdmission and makeSharePreviewThumbnail enforce decompression-bomb ceilings and LocalAssetServer caches recent loopback proof across navigation callbacks', () => {
  const docs = readFileSync(join(here, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');
  const las = readFileSync(join(here, 'Watercolor', 'LocalAssetServer.swift'), 'utf8');
  const vc = readFileSync(join(here, 'Watercolor', 'WatercolorViewController.swift'), 'utf8');

  assert.match(docs, /static func canDownsampleWhileDecoding\(/);
  assert.match(docs, /static func isWithinDecodeBudget\(/);
  assert.match(docs, /kCGImagePropertyPNGInterlaceType/);
  assert.match(docs, /kCGImagePropertyAPNGDelayTime/);
  assert.match(docs, /kCGImagePropertyTIFFTileWidth/);
  assert.match(docs, /maxStreamDownsampledPixels:\s*Int64\s*=\s*100_000_000/);
  assert.match(docs, /WatercolorImageAdmission\.validateImageSourceForThumbnailing\(source/);

  assert.match(las, /private var lastProbeSuccessUptime:\s*TimeInterval\s*=\s*0/);
  assert.match(las, /func invalidateCachedProbe\(\)/);
  assert.match(las, /timeval\(tv_sec:\s*0,\s*tv_usec:\s*300_000\)/);
  assert.match(vc, /assetServer\.invalidateCachedProbe\(\)/);

  assertWatercolorSwiftHygiene();
});

test('Item 8: WatercolorFeedbackDraft preserves one UUID v4 report ID across retries of the same draft and rotates it on message edits', () => {
  const feedback = readFileSync(join(here, 'Watercolor', 'WatercolorFeedback.swift'), 'utf8');
  const sheet = readFileSync(join(here, 'Watercolor', 'Native', 'WatercolorFeedbackSheet.swift'), 'utf8');

  assert.match(feedback, /struct WatercolorFeedbackDraft:\s*Equatable,\s*Sendable/);
  assert.match(feedback, /private\(set\)\s+var\s+reportID:\s*UUID\s*=\s*UUID\(\)/);
  assert.match(feedback, /if\s+message\s*!=\s*oldValue\s*\{\s*reportID\s*=\s*UUID\(\)/);
  assert.match(feedback, /WatercolorFeedback\.reportURL\(message:\s*message,\s*version:\s*version,\s*id:\s*reportID\)/);

  assert.match(sheet, /@State\s+private\s+var\s+draft\s*=\s*WatercolorFeedbackDraft\(\)/);
  assert.match(sheet, /\$draft\.message/);
  assert.match(sheet, /submittedDraft\.reportURL\(\)/);
  assert.doesNotMatch(sheet, /WatercolorFeedback\.reportURL\(message:\s*submittedMessage\)/);

  assertWatercolorSwiftHygiene();
});
