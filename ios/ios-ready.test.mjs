import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function parsePlistXmlValue(xml) {
  const tokenRe = /<(dict\/|dict|\/dict|array\/|array|\/array|key|string|integer|true\/|false\/)>([^<]*)(?:<\/(?:key|string|integer)>)?/g;
  const tokens = [];
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    tokens.push({ tag: m[1], text: m[2] });
  }
  let idx = 0;
  function readNode() {
    const tok = tokens[idx++];
    assert.ok(tok, 'Unexpected end of plist tokens');
    if (tok.tag === 'true/') return true;
    if (tok.tag === 'false/') return false;
    if (tok.tag === 'array/') return [];
    if (tok.tag === 'dict/') return {};
    if (tok.tag === 'string') return tok.text;
    if (tok.tag === 'integer') return Number(tok.text);
    if (tok.tag === 'array') {
      const arr = [];
      while (tokens[idx] && tokens[idx].tag !== '/array') {
        arr.push(readNode());
      }
      assert.equal(tokens[idx++]?.tag, '/array');
      return arr;
    }
    if (tok.tag === 'dict') {
      const obj = {};
      while (tokens[idx] && tokens[idx].tag !== '/dict') {
        const keyTok = tokens[idx++];
        assert.equal(keyTok?.tag, 'key');
        obj[keyTok.text] = readNode();
      }
      assert.equal(tokens[idx++]?.tag, '/dict');
      return obj;
    }
    throw new Error(`Unsupported plist tag: ${tok.tag}`);
  }
  return readNode();
}

test('Item A: PrivacyInfo.xcprivacy exists for app and share extension with exact required-reason APIs and project.yml wiring', () => {
  const targets = [
    join(here, 'OpusConverter', 'PrivacyInfo.xcprivacy'),
    join(here, 'OpusShareExtension', 'PrivacyInfo.xcprivacy'),
  ];
  const appParsed = parsePlistXmlValue(readFileSync(targets[0], 'utf8'));
  assert.equal(appParsed.NSPrivacyTracking, false);
  assert.deepEqual(appParsed.NSPrivacyTrackingDomains, []);
  assert.deepEqual(appParsed.NSPrivacyCollectedDataTypes, []);
  assert.deepEqual(appParsed.NSPrivacyAccessedAPITypes, [
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
      NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'],
    },
  ]);

  const shareParsed = parsePlistXmlValue(readFileSync(targets[1], 'utf8'));
  assert.equal(shareParsed.NSPrivacyTracking, false);
  assert.deepEqual(shareParsed.NSPrivacyTrackingDomains, []);
  assert.deepEqual(shareParsed.NSPrivacyCollectedDataTypes, []);
  assert.deepEqual(shareParsed.NSPrivacyAccessedAPITypes, [
    {
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
      NSPrivacyAccessedAPITypeReasons: ['C617.1', '3B52.1'],
    },
  ]);

  const appSwift = [join(here, 'OpusConverter'), join(here, 'Shared')]
    .flatMap(walkSwiftFiles)
    .map(f => readFileSync(f, 'utf8'))
    .join('\n');
  const shareSwift = [join(here, 'OpusShareExtension'), join(here, 'Shared')]
    .flatMap(walkSwiftFiles)
    .map(f => readFileSync(f, 'utf8'))
    .join('\n');
  assert.doesNotMatch(appSwift + shareSwift, /\.systemUptime\b|mach_absolute_time|mach_continuous_time/);
  assert.doesNotMatch(appSwift, /\bUserDefaults\b|\bAppStorage\b|activeInputModes|volumeAvailableCapacity|systemFreeSize/);

  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  assert.match(projectYml, /- path: OpusConverter\/PrivacyInfo\.xcprivacy\s*\n\s*buildPhase: resources/);
  assert.match(projectYml, /- path: OpusShareExtension\/PrivacyInfo\.xcprivacy\s*\n\s*buildPhase: resources/);
});

test('Item B: Info.plist usage strings, encryption, orientations, iPad multitasking, background modes, and App Group entitlements', () => {
  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  const britishWords = /\b(colour|colours|grey|greyed|cancelled|cancelling|licence|licences)\b/i;

  for (const entRel of ['OpusConverter/OpusConverter.entitlements', 'OpusShareExtension/OpusShareExtension.entitlements']) {
    const entPath = join(here, entRel);
    assert.equal(existsSync(entPath), true, `Missing ${entRel}`);
    const ent = parsePlistXmlValue(readFileSync(entPath, 'utf8'));
    assert.deepEqual(Object.keys(ent), ['com.apple.security.application-groups']);
    assert.deepEqual(ent['com.apple.security.application-groups'], ['group.app.opusconverter']);
  }

  assert.match(projectYml, /UILaunchScreen: \{\}/);
  assert.doesNotMatch(projectYml, /UIColorName: ""/);
  assert.doesNotMatch(projectYml, /UIImageName: ""/);
  assert.match(projectYml, /UIRequiresFullScreen: false/);
  assert.match(projectYml, /UIApplicationSupportsMultipleScenes: true/);
  assert.match(projectYml, /ITSAppUsesNonExemptEncryption: false/);

  const photosMatch = /NSPhotoLibraryUsageDescription:\s*(.+)/.exec(projectYml);
  const docsMatch = /NSDocumentsFolderUsageDescription:\s*(.+)/.exec(projectYml);
  assert.ok(photosMatch && photosMatch[1].length > 15);
  assert.match(photosMatch[1], /video/i);
  assert.ok(docsMatch && docsMatch[1].length > 15);
  for (const text of [photosMatch[1], docsMatch[1]]) {
    assert.equal(text.includes(';'), false, `Semicolon forbidden in usage string: ${text}`);
    assert.equal(britishWords.test(text), false, `Non-American spelling in usage string: ${text}`);
  }

  assert.doesNotMatch(projectYml, /NSAllowsLocalNetworking|NSAppTransportSecurity/);
  assert.doesNotMatch(projectYml, /NSCameraUsageDescription/);
  assert.doesNotMatch(projectYml, /NSMicrophoneUsageDescription/);
  assert.doesNotMatch(projectYml, /UIBackgroundModes/);
  assert.doesNotMatch(projectYml, /app\.opusconverter\.convert\.\*/);
  assert.match(projectYml, /BGTaskSchedulerPermittedIdentifiers:\s*\n\s*- app\.opusconverter\.convert\.continued\n\s*LSSupportsOpeningDocumentsInPlace:/);

  for (const ipadOrientation of [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
  ]) {
    assert.equal(projectYml.includes(ipadOrientation), true, `Missing iPad orientation ${ipadOrientation}`);
  }

  const vcSwift = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.doesNotMatch(vcSwift, /PHPickerConfiguration\(photoLibrary:/);
  assert.match(vcSwift, /PHPickerConfiguration\(\)/);
});

function walkSwiftFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSwiftFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.swift')) out.push(full);
  }
  return out;
}

test('Item C: shipping Swift code has zero force unwraps, zero placeholders, zero external purchase links (3.1.1), and enforces container confinement', () => {
  const prodDirs = [
    join(here, 'OpusConverter'),
    join(here, 'OpusShareExtension'),
    join(here, 'Shared'),
  ];
  const swiftFiles = prodDirs.flatMap(walkSwiftFiles);
  assert.ok(swiftFiles.length >= 12);

  const placeholderRe = /\b(TODO|FIXME|TBD|Lorem ipsum)\b/i;
  for (const file of swiftFiles) {
    const text = readFileSync(file, 'utf8');
    assert.equal(placeholderRe.test(text), false, `Placeholder text found in ${file}`);
    assert.doesNotMatch(text, /\btry!/, `try! forbidden in ${file}`);
    assert.doesNotMatch(text, /\bas!/, `as! forbidden in ${file}`);
    assert.doesNotMatch(text, /URL\(string:[^)]+\)!/, `URL force unwrap forbidden in ${file}`);
  }

  assert.equal(existsSync(join(here, 'OpusConverter', 'LocalAssetServer.swift')), false, 'LocalAssetServer.swift must be deleted');
  const osh = readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8');
  assert.match(osh, /static let urlScheme = "opus-app"/);
  assert.match(osh, /static let requiredNoticeFiles: \[String\] = \["MPL-2\.0\.txt", "THIRD_PARTY_NOTICES\.txt"\]/);
  assert.match(osh, /static func buildSchemePageURL\(\) -> URL/);
  assert.doesNotMatch(osh, /Darwin\.socket|Darwin\.bind|Darwin\.listen|127\.0\.0\.1/);

  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /static func isURLConfined\(_ targetURL: URL, inside directoryURL: URL\) -> Bool/);
  assert.match(osc, /if isExtensionProcess \{\s*throw OpusSharedContainerError\.containerUnavailable/);

  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vc, /wv\.allowsLinkPreview = false/);
  assert.match(vc, /static func isAllowedWebNavigationURL/);
  assert.match(vc, /setURLSchemeHandler\(schemeHandler, forURLScheme: OpusSchemeHandler\.urlScheme\)/);

  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const controlStore = readFileSync(join(here, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');
  assert.doesNotMatch(bridge, /bytesBase64|base64EncodedString|files\.chunk/);
  assert.match(bridge, /"artworkUrl": registered\.url/);
  assert.doesNotMatch(bridge, /\bfunc pushPricingMode\b/);
  assert.doesNotMatch(controlStore, /\bfunc (stringBinding|boolBinding|doubleBinding)\b/);
});

test('Item D: REVIEW-NOTES.md covers first launch, trying every feature with no account, and on-device execution with no semicolons', () => {
  const notesPath = join(here, 'REVIEW-NOTES.md');
  assert.equal(existsSync(notesPath), true, 'Missing REVIEW-NOTES.md');
  const notes = readFileSync(notesPath, 'utf8');
  assert.equal(notes.includes(';'), false, 'REVIEW-NOTES.md must not contain semicolons');
  const britishWords = /\b(colour|colours|grey|greyed|cancelled|cancelling|licence|licences)\b/i;
  assert.equal(britishWords.test(notes), false, 'REVIEW-NOTES.md must use American English');
  assert.match(notes, /First Launch/);
  assert.match(notes, /no account/i);
  assert.match(notes, /on the device|on-device|locally on the iPhone or iPad/i);
  assert.match(notes, /Choose Audio/);
  assert.match(notes, /Video from Photos/);
  assert.match(notes, /\*\*Settings\*\*/);
  assert.match(notes, /\*\*Trim\*\*/);
  assert.match(notes, /edit the metadata/);
  assert.doesNotMatch(notes, /Output Settings|More Tags|inspector|preset pill|Close File/);
  assert.match(notes, /Share Extension/);
  assert.match(notes, /Shortcuts/);
  assert.doesNotMatch(notes, /\bPhotos Video\b|\bTrim Audio\b/);
});

test('Item E: Share Extension classifies media vs unsupported files plainly, removes deprecated openURL selector, and defers batch claim until engine ready', () => {
  const shareVC = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.doesNotMatch(shareVC, /sel_registerName\("openURL:"\)/, 'Deprecated/private openURL: responder walk must be removed');
  assert.match(shareVC, /presentNoticeAndWaitForDismissal/);
  assert.match(shareVC, /OpusSharedContainer\.classifyAttachment/);

  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /case unsupportedFile\(String\?\)/);
  assert.match(osc, /\.claiming/);
  assert.match(osc, /static func validateSupportedMedia/);

  const mainVC = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(mainVC, /guard controlStore\.isPageReady else \{ return \}/);
  assert.match(mainVC, /while controlStore\.state\.hasQueuedFile != true, !fileStore\.holdsUnreadImport/);
});

test('Item F: OpusAudioSessionCoordinator uses ambient mixWithOthers while converting and fails only active unsealed file on phone call or route change', () => {
  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  assert.match(projectYml, /- sdk: AVFAudio\.framework/);

  const audioSwift = readFileSync(join(here, 'OpusConverter', 'OpusAudioSessionCoordinator.swift'), 'utf8');
  assert.match(audioSwift, /\.setCategory\(\.ambient, mode: \.default, options: \[\.mixWithOthers\]\)/);
  assert.match(audioSwift, /AVAudioSession\.interruptionNotification/);
  assert.match(audioSwift, /AVAudioSession\.routeChangeNotification/);

  const bridgeSwift = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  assert.match(bridgeSwift, /fileStore\.abortUnsealedOutputs\(\)/);
  assert.doesNotMatch(audioSwift + bridgeSwift, /Disruption/);

  const britishWords = /\b(colour|colours|grey|greyed|cancelled|cancelling|licence|licences)\b/i;
  for (const literalMatch of audioSwift.matchAll(/"([^"\\]+)"/g)) {
    const str = literalMatch[1];
    assert.equal(str.includes(';'), false, `Semicolon forbidden in audio session copy: ${str}`);
    assert.equal(britishWords.test(str), false, `British spelling forbidden in audio session copy: ${str}`);
  }
});

test('Staging utilities: extractOpusVersion, computeVersionCode, extractNoticesFromOpusHtml, and stageAppIconCatalog work cleanly', async () => {
  const { readFileSync: rfs } = await import('node:fs');
  const stageSrc = rfs(join(here, 'stage-opus.mjs'), 'utf8');
  assert.match(stageSrc, /export function extractOpusVersion/);
  assert.match(stageSrc, /export function stageOpusWeb/);
  assert.match(stageSrc, /export function stageAppIconCatalog/);
  assert.match(stageSrc, /export function adaptOpusHtmlForScheme/);
  const { extractNoticesFromOpusHtml, adaptOpusHtmlForScheme } = await import('./stage-opus.mjs');
  const sampleHtml = [
    '<div id="third-party-notices">',
    '<p>Opus Converter uses MediaBunny.</p>',
    '<details><summary>MediaBunny 1.66.5 · MPL 2.0</summary><div>Mozilla Public License Version 2.0\nFull text</div></details>',
    '<p>The Android host also uses AndroidX by the Android Open Source Project and Kotlin by JetBrains, under the Apache License 2.0.</p>',
    '<details><summary>AndroidX and Kotlin · Apache 2.0</summary><div>Apache License Version 2.0</div></details>',
    '</div></div></aside>',
  ].join('\n');
  const extracted = extractNoticesFromOpusHtml(sampleHtml);
  assert.match(extracted.mplText, /Mozilla Public License Version 2\.0/);
  assert.match(extracted.plainNotices, /MediaBunny/);
  assert.doesNotMatch(extracted.plainNotices, /AndroidX|Android host|Kotlin/i, 'iOS THIRD_PARTY_NOTICES.txt must omit Android host libraries');

  const rawOpusHtml = rfs(join(here, '..', '..', 'apps', 'opus-converter', 'Opus.html'), 'utf8');
  const adapted = adaptOpusHtmlForScheme(rawOpusHtml);
  assert.doesNotMatch(adapted, /play\.google\.com\/store/i, 'Staged iOS Opus.html must strip Google Play store URLs');
  assert.doesNotMatch(adapted, /apps\.microsoft\.com\/detail/i, 'Staged iOS Opus.html must strip Microsoft Store URLs');
  assert.doesNotMatch(adapted, /Get it on Google Play|Get it from Microsoft/i, 'Staged iOS Opus.html must strip competing store badges');
  assert.doesNotMatch(adapted, /buymeacoffee\.com/i, 'Staged iOS Opus.html must strip external tip/donation URLs');
  assert.doesNotMatch(adapted, /one-time purchase in the Android app/i, 'Staged iOS Opus.html must strip Android purchase copy');
  assert.match(adapted, /id="family-line"[^>]*hidden/, 'Staged iOS Opus.html keeps #family-line hidden without link');
  assert.match(adapted, /const ABOUT_APPS = null;/, 'Staged iOS Opus.html replaces ABOUT_APPS store table with null');

  const realNotices = extractNoticesFromOpusHtml(rawOpusHtml);
  assert.doesNotMatch(realNotices.plainNotices, /AndroidX|Android host|Kotlin/i);
});

test('Item G: user-facing iOS Swift strings and Info.plist descriptions avoid byte words, semicolons, British spellings, and "on this device"', () => {
  const prodDirs = [
    join(here, 'OpusConverter'),
    join(here, 'OpusShareExtension'),
    join(here, 'Shared'),
  ];
  const swiftFiles = prodDirs.flatMap(walkSwiftFiles).filter(f => !f.includes('WebBundle'));
  const byteWords = /\b(byte|bytes|kib|mib|gib)\b/i;
  const onDeviceWords = /on (this|your) device/i;
  const britishWords = /\b(colour|colours|grey|greyed|cancelled|cancelling|licence|licences)\b/i;

  for (const file of swiftFiles) {
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const line of lines) {
      if (line.trim().startsWith('//')) continue;
      for (const m of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
        const s = m[1];
        if (s.startsWith("default-src ") || s.includes("__opusHostDeliver") || s.includes("charset=")) continue;
        assert.equal(byteWords.test(s), false, `Byte word forbidden in ${file}: ${s}`);
        assert.equal(onDeviceWords.test(s), false, `"on this device" forbidden in ${file}: ${s}`);
        assert.equal(britishWords.test(s), false, `British spelling forbidden in ${file}: ${s}`);
        assert.equal(s.includes(';'), false, `Semicolon forbidden in ${file}: ${s}`);
      }
    }
  }

  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  for (const key of ['NSPhotoLibraryUsageDescription', 'NSDocumentsFolderUsageDescription']) {
    const match = new RegExp(`${key}:\\s*(.+)`).exec(projectYml);
    assert.ok(match, `Missing ${key}`);
    assert.equal(byteWords.test(match[1]), false, `Byte word in ${key}`);
    assert.equal(onDeviceWords.test(match[1]), false, `"on this device" in ${key}`);
  }
});

test('Three-hour recordings: bridge long-operation timeout and Shortcut cleanup', () => {
  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  assert.match(bridge, /static func invokeTimeoutNanoseconds\(for controlId: String\) -> UInt64/);
  assert.match(bridge, /30 \* 60 \* 1_000_000_000/);

  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vc, /72_000/);
  assert.match(vc, /fileStore\.releaseOutput\(token: outToken\)/);
});

test('DRM-protected media: OpusSharedContainer, ShareViewController, and OpusViewController reject protected files plainly', () => {
  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /case protectedMedia\(String\?\)/);
  assert.match(osc, /case protected\(fileName: String\?\)/);
  assert.match(osc, /static let protectedExtensions: Set<String> = \[/);
  assert.match(osc, /"m4p"/);
  assert.match(osc, /"com\.apple\.protected-mpeg-4-audio"/);
  assert.match(osc, /static func hasDRMHeaderSignature\(at url: URL\) -> Bool/);

  const shareVC = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(shareVC, /case \.protected\(/);

  const mainVC = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(mainVC, /case \.protected\(/);
});

test('Shared files from other apps: extensionless UTType resolution, manifest-failure orphan cleanup, and Inbox cleanup', () => {
  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /static func resolvedMediaFileName\(/);
  assert.match(osc, /static func removeStagedItem\(/);

  const shareVC = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(shareVC, /OpusSharedContainer\.stage(?:FromItemProvider|FirstValidCandidate)/);
  assert.match(shareVC, /OpusSharedContainer\.removeStagedItem\(staged\)/);

  const appSwift = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  assert.match(appSwift, /Documents\/Inbox/);
  assert.match(appSwift, /deleteWhenReleased: isInboxCopy/);
});

test('Damaged and empty files: OpusSharedContainer and OpusFileStore reject 0-byte and non-regular files, and numeric formatters guard huge/NaN values', () => {
  const oscSwift = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  const fsSwift = readFileSync(join(here, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');
  assert.match(oscSwift, /verifyNonEmptyRegularFileIfPresent/);
  assert.match(fsSwift, /S_IFREG/);
  assert.match(fsSwift, /guard st\.st_size > 0 else \{[\s\S]*?throw OpusSharedContainerError\.emptyFile/);

  const lgSwift = readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8');
  assert.match(lgSwift, /359_999_999/);

  const crSwift = readFileSync(join(here, 'OpusConverter', 'Native', 'ControlRegistry.swift'), 'utf8');
  assert.match(crSwift, /guard n\.isFinite else/);

  const bgSwift = readFileSync(join(here, 'OpusConverter', 'OpusBackgroundCoordinator.swift'), 'utf8');
  assert.match(bgSwift, /fraction\.isFinite/);
});

test('Foreground resume and background WebKit termination: off-main-thread probe and complete resource cleanup', () => {
  const appSwift = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  assert.doesNotMatch(appSwift, /schemeHandler\.ensureReady\(\)|assetServer\.ensureReady\(\)/, 'SceneDelegate must not block main thread on launch');
  assert.match(appSwift, /verifyEngineAfterForegroundResume\(\)/);

  const vcSwift = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vcSwift, /func verifyEngineAfterForegroundResume\(\)/);
  assert.match(vcSwift, /bridge\.handleWebProcessTerminated\(\)/);
  assert.match(vcSwift, /fileStore\.abortUnsealedOutputs\(\)/);
  assert.match(vcSwift, /fileStore\.releaseAllImports\(\)/);

  const bridgeSwift = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  assert.match(bridgeSwift, /func handleWebProcessTerminated\(\)/);

  const csSwift = readFileSync(join(here, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');
  assert.match(csSwift, /func resetAfterEngineCrash\(\)/);
});

test('100 files at once: Share Extension supports 100-item selection, and drop forwards ignoredCount', () => {
  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  assert.match(projectYml, /NSExtensionActivationSupportsFileWithMaxCount: 100/);
  assert.match(projectYml, /NSExtensionActivationSupportsMovieWithMaxCount: 100/);

  const vcSwift = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vcSwift, /func importDroppedItemProvider\(_ provider: NSItemProvider, ignoredCount: Int = 0\)/);
});

test('Full disk: partial staged/output files are removed on write failure and HTTP chunk errors carry storage message', () => {
  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /static func isOutOfSpaceError\(/);

  const osh = readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8');
  assert.match(osh, /507 Insufficient Storage/);
  assert.match(osh, /let statusCode = isStorageError \? 507 : 409/);
});

test('Accessibility VoiceOver: every symbol, bare field and trim target has a name, and headings are headings', () => {
  const native = name => readFileSync(join(here, 'OpusConverter', 'Native', name), 'utf8');
  const root = native('OpusRoot.swift'), screens = native('OpusFileScreen.swift'), sheets = native('OpusSheets.swift');
  const trim = native('OpusTrimControls.swift'), report = native('OpusFeedback.swift');
  const share = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');

  assert.match(screens, /struct OpusIcon: View[\s\S]*?\.accessibilityLabel\(label\)/);
  assert.equal((screens.match(/Image\(systemName: symbol\)/g) || []).length, 1, 'a bare symbol is always an OpusIcon');
  assert.doesNotMatch(root, /Image\(/);
  assert.match(sheets, /OpusArtwork\(store: store, side: 96\)[\s\S]*?\.accessibilityLabel\(store\.hasArtwork \? "Artwork" : "Add Artwork"\)/);
  assert.match(sheets, /TextField\("", text: \$draft[\s\S]*?\.accessibilityLabel\(descriptor\.label\)/);
  assert.match(sheets, /\.accessibilityLabel\(name\)\s*\.accessibilityValue\(label\)/, 'a menu that shows only its value says what it is');
  assert.match(report, /\.accessibilityLabel\("Feedback"\)/);
  assert.match(trim, /\.accessibilityLabel\(isPlaying \? "Pause" : "Play"\)/);
  for (const name of ['Move Start Earlier', 'Move Start Later', 'Move End Earlier', 'Move End Later', 'Back', 'Forward']) {
    assert.ok(trim.includes(`"${name}"`), name);
  }
  assert.match(trim, /\.accessibilityAdjustableAction \{/);
  assert.match(trim, /\.accessibilityAddTraits\(\.isButton\)\s*\.accessibilityAction \{/);
  assert.match(screens, /"\\\(percent\) percent"/);
  assert.equal((screens.match(/\.accessibilityAddTraits\(\.isHeader\)/g) || []).length, 3, 'the start, file and done titles');
  assert.match(sheets, /\.navigationTitle\(title\)/, 'iOS makes a sheet\'s title a heading');

  assert.match(sheets, /https:\/\/shrinker\.video\/privacy/);
  assert.match(sheets, /Text\("Privacy Policy"\)/);
  assert.match(sheets, /\.accessibilityIdentifier\("opus\.privacyPolicy"\)/);
  assert.match(sheets, /Text\("Licenses"\)/);
  assert.match(sheets, /\.accessibilityIdentifier\("opus\.licenses"\)/);
  assert.doesNotMatch(sheets, /Mediabunny/);

  assert.match(share, /cancelButton\.accessibilityLabel = "Cancel"/);
  assert.match(share, /cancelButton\.accessibilityHint = /);
  assert.match(share, /cancelButton\.accessibilityIdentifier = "opus\.shareCancel"/);
  assert.match(share, /func cancelStaging\(\)/);
  assert.match(share, /NSUserCancelledError/);
  assert.match(share, /doneButton\.accessibilityLabel = "Done"/);
  assert.match(share, /doneButton\.accessibilityHint = /);
});

test('Nothing springs: screens fade, a handle is picked up and put down, and with Reduce Motion it has its size at once', () => {
  const native = name => readFileSync(join(here, 'OpusConverter', 'Native', name), 'utf8');
  for (const name of ['OpusRoot.swift', 'OpusFileScreen.swift', 'OpusSheets.swift', 'OpusTrimControls.swift', 'OpusFeedback.swift', 'OpusHandleLight.swift', 'LiquidGlassComponents.swift']) {
    const source = native(name);
    assert.doesNotMatch(source.replace('.scaleEffect(trueSize)', ''), /withAnimation|contentTransition|scaleEffect|navigationTransition|symbolEffect|Spring\(|\.(?:spring|snappy|smooth|bouncy|interactiveSpring)\b(?!step)/, name);
    for (const line of source.split('\n').filter(l => /\.animation\(/.test(l))) {
      assert.match(line, /\.animation\(OpusTheme\.fade, value: |\.animation\(\.linear\(duration: isDown \? 0\.05 : 0\.16\), value: isDown\)|TimelineView\(\.animation\(paused: !isMoving\)\)/, `${name}: ${line.trim()}`);
    }
  }
  assert.match(native('LiquidGlassComponents.swift'), /static let fade: Animation = \.easeInOut\(duration: 0\.2\)/);
  assert.match(native('OpusTrimControls.swift'), /poses\(at: now, held: held, isStill: reduceMotion\)/);
  assert.match(native('OpusTrimControls.swift'), /if reduceTransparency \{\s*Capsule\(\)\.fill\([^}]*?\} else \{[\s\S]*?on: pose\.light/, 'no light comes through a handle that is not clear');
});

test('Accessibility Dynamic Type: the share sheet, every screen and every sheet grow with the text and scroll when they are taller', () => {
  const share = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(share, /statusLabel\.adjustsFontForContentSizeCategory = true/);
  const screens = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusFileScreen.swift'), 'utf8');
  assert.match(screens, /struct OpusCenteredScreen[\s\S]*?ScrollView \{[\s\S]*?minHeight: screen\.size\.height/);
  assert.equal((screens.match(/OpusCenteredScreen(?:\(sheet: store\.activeSheet\))? \{/g) || []).length, 3);
  const sheets = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');
  assert.match(sheets, /struct OpusSheet<Content: View>[\s\S]*?ScrollView \{\s*OpusTrueSize\(scale: trueSize\) \{\s*content/);
});

test('Swift 6 SDK & type-checker guards: @MainActor @Sendable WKNavigationDelegate handlers', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vc, /decidePolicyFor navigationAction:\s*WKNavigationAction,\s*decisionHandler:\s*@escaping @MainActor @Sendable \(WKNavigationActionPolicy\) -> Void/);
  assert.match(vc, /decidePolicyFor navigationResponse:\s*WKNavigationResponse,\s*decisionHandler:\s*@escaping @MainActor @Sendable \(WKNavigationResponsePolicy\) -> Void/);

  const intents = readFileSync(join(here, 'OpusConverter', 'Generated', 'OpusIntents.swift'), 'utf8');
  assert.match(intents, /@AppShortcutsBuilder\s+static var appShortcuts:\s*\[AppShortcut\]/);
});

test('Cold launch: OpusSchemeHandler defers 3 MB HTML verification off the main thread when loadEngineImmediately is false', () => {
  const osh = readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8');
  assert.match(osh, /startImmediately:\s*Bool = true/);
  assert.match(osh, /if startImmediately \{[\s\S]*?try ensureHtmlAssetLoaded\(\)[\s\S]*?try ensureReady\(\)/);

  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vc, /startImmediately:\s*loadEngineImmediately/);
  assert.match(vc, /func startLoadingEnginePageAsync\(\)/);
  assert.match(vc, /if !session\.hasStartedEngineLoad \{\s*session\.startLoadingEnginePageAsync\(\)/);
});

test('48 MP artwork safety: prepareArtworkPayload normalizes ImageIO thumbnails to 8-bit sRGB, mounts headless WebViews in-window, and syncs artwork state', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  assert.match(vc, /CGImageSourceCreateThumbnailAtIndex/);
  assert.match(vc, /kCGImageSourceThumbnailMaxPixelSize/);
  assert.match(vc, /normalizeThumbnailToSRGB/);
  assert.match(vc, /CGColorSpace\.sRGB/);
  assert.match(vc, /attachHeadlessWebViewIfNeeded/);
  assert.match(vc, /removeScriptMessageHandler\(forName: OpusBridge\.handlerName\)/);
  assert.doesNotMatch(vc, /UIImage\(data:/);
  assert.match(bridge, /publishControlsState\?\.\(window\.RapierControls\.state\(\)\)/);
});

test('Resource lifecycle: single security-scoped import handoff, immediate export slot cleanup, and Share Extension cancel cleanup', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  assert.match(vc, /alreadySecurityScoped:\s*scoped/);
  assert.match(vc, /cleanUpExportSlot\(token:\s*token\)/);
  assert.match(vc, /opusBridge\.onImportReleased/);

  const share = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(share, /stagingTask\?\.cancel\(\)/);

  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  assert.match(osc, /if Task\.isCancelled \{\s*throw CancellationError\(\)/);
});

test('Accessibility Increase Contrast, a short screen, a pointer and a keyboard', () => {
  const trim = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusTrimControls.swift'), 'utf8');
  assert.match(trim, /private var isBold: Bool \{ contrast == \.increased \|\| legibilityWeight == \.bold \}/);
  assert.match(trim, /private var stroke: CGFloat \{ isBold \? 3 : 1\.5 \}/);
  assert.match(trim, /\.hoverEffect\(\)/);
  assert.match(trim, /\.focusable\(\)\s*\.onKeyPress\(keys: \[\.leftArrow, \.rightArrow, \.upArrow, \.downArrow\]\)/);
  assert.match(readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8'), /colorSchemeContrast/);
  const screens = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusFileScreen.swift'), 'utf8');
  assert.match(screens, /verticalSizeClass == \.compact && !typeSize\.isAccessibilitySize/);
  assert.match(readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8'), /override var keyCommands:\s*\[UIKeyCommand\]\?/);
});

test('Info.plist document types and imported UTTypes cover Opus, Ogg, FLAC, Matroska, and WebM with Alternate Viewer rank', () => {
  const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
  assert.match(projectYml, /CFBundleTypeRole:\s*Viewer/);
  assert.match(projectYml, /UTImportedTypeDeclarations:/);
  for (const uti of ['org.xiph.opus', 'org.xiph.ogg-audio', 'org.xiph.flac', 'org.matroska.mkv', 'org.webmproject.webm']) {
    assert.match(projectYml, new RegExp(uti.replace(/\./g, '\\.')));
  }
});

test('Video Shrinker attribution: shown only when opened media is video, linked to https://shrinker.video with exact wording', () => {
  const lg = readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8');
  const screens = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusFileScreen.swift'), 'utf8');
  const cs = readFileSync(join(here, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');
  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');

  assert.match(lg, /static let labelText = "powered by Video Shrinker"/);
  assert.match(lg, /static let urlString = "https:\/\/shrinker\.video"/);
  assert.match(lg, /\.accessibilityIdentifier\("opus\.videoShrinkerLink"\)/);
  assert.match(screens, /if store\.isLoadedMediaVideo \{\s*OpusVideoShrinkerCredit\(\)/);
  assert.match(cs, /var isLoadedMediaVideo: Bool/);
  assert.match(osc, /static func isVideoMedia\(/);
});

test('iPad Share popover anchors to Share button and UI tests dismiss outside ActivityListView instead of tapping (0.5, 0.5)', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const lg = readFileSync(join(here, 'OpusConverter', 'Native', 'LiquidGlassComponents.swift'), 'utf8');
  const uit = readFileSync(join(here, 'OpusConverterUITests', 'OpusConverterUITests.swift'), 'utf8')
    + '\n' + readFileSync(join(here, 'OpusConverterUITests', 'OpusUITestHelpers.swift'), 'utf8');

  assert.match(lg, /OpusShareAnchorProbe/);
  assert.match(vc, /static func configureSharePopover\(/);
  assert.match(vc, /final class ExportModalContinuationGate/);
  assert.doesNotMatch(uit, /popoverDismiss\.tap\(\)/);
  assert.match(uit, /func dismissShareSheet\(/);
});

test('A time that cannot be is refused in one line under the buttons, only after someone typed', () => {
  const trim = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusTrimControls.swift'), 'utf8');
  assert.match(trim, /if hasTyped, let error = store\.state\.trimStatus, !error\.isEmpty \{[\s\S]*?\.accessibilityIdentifier\("opus\.trimStatus"\)/);
  assert.match(trim, /if entry != text \{ commit\(entry\) \}/);
});

test('First-frame launch responsiveness: cold launch defers AVAudioSession IPC and WKWebView instantiation until after viewDidAppear', () => {
  const app = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const audio = readFileSync(join(here, 'OpusConverter', 'OpusAudioSessionCoordinator.swift'), 'utf8');

  assert.doesNotMatch(app, /configureNonInterruptingSession\(\)/);
  assert.match(audio, /private var cachedSession: AVAudioSession\?/);
  assert.match(vc, /var isWebViewCreated: Bool/);
  assert.match(vc, /override func viewDidAppear\(_ animated: Bool\)/);
  assert.match(vc, /private func runPostFirstFrameBootstrap\(\)/);
});

test('IOS-SOLID-OPUS: multi-scene loopback fallback, scene disconnect tearDown, coordinator observers, Shortcut serialization, and version parity', () => {
  const xcconfig = readFileSync(join(here, 'build-version.xcconfig'), 'utf8');
  const testflight = readFileSync(join(here, 'testflight.sh'), 'utf8');
  const ciHelpers = readFileSync(join(here, 'ci-helpers.mjs'), 'utf8');
  const stagedHtml = readFileSync(join(here, '..', '..', 'apps', 'opus-converter', 'Opus.html'), 'utf8');
  const versionMatch = /<meta\s+name="opus-version"\s+content="([^"]+)"/i.exec(stagedHtml);
  assert.ok(versionMatch, 'Staged Opus.html must declare opus-version');
  assert.match(xcconfig, new RegExp(`RAPIER_MARKETING_VERSION = ${versionMatch[1].replace(/\./g, '\\.')}`));
  assert.match(testflight, /node \.\/ci-helpers\.mjs prepare-signing/);
  assert.match(ciHelpers, /exportTemplatePath = 'ExportOptions\.plist'/);

  const osh = readFileSync(join(here, 'OpusConverter', 'OpusSchemeHandler.swift'), 'utf8');
  const app = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  const bg = readFileSync(join(here, 'OpusConverter', 'OpusBackgroundCoordinator.swift'), 'utf8');
  const audio = readFileSync(join(here, 'OpusConverter', 'OpusAudioSessionCoordinator.swift'), 'utf8');
  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const intents = readFileSync(join(here, 'OpusConverter', 'OpusIntentDispatcher.swift'), 'utf8');

  assert.match(osh, /func startTask\(_ urlSchemeTask: any WKURLSchemeTask\)/);
  assert.match(osh, /func stopTask\(_ urlSchemeTask: any WKURLSchemeTask\)/);
  assert.match(osh, /func releaseCachedHtmlAsset\(\)/);
  assert.match(app, /func sceneDidDisconnect\(_ scene: UIScene\)/);
  assert.match(app, /sessionController\.tearDown\(\)/);
  assert.match(app, /static func importCoalescedFileEntries\(/);
  assert.match(app, /fallback\.view\.safeAreaLayoutGuide/);
  assert.match(bg, /func addStatusObserver\(/);
  assert.match(audio, /func addPreviewInterruptionObserver\(/);
  assert.match(bridge, /func detachCoordinatorObservers\(\)/);
  assert.match(bridge, /func resolvedImportsForCurrentOrigin\(/);
  assert.match(intents, /func runSerialized</);
  assert.match(intents, /func releaseIdleHeadlessSession\(\)/);
});

test('IOS-SOLID-OPUS: memory warning handling, off-main-actor WebContent crash recovery, leased reads, and picker swipe-dismiss delegates', () => {
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const fs = readFileSync(join(here, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');
  const osc = readFileSync(join(here, 'Shared', 'OpusSharedContainer.swift'), 'utf8');
  const cs = readFileSync(join(here, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');

  assert.match(vc, /override func didReceiveMemoryWarning\(\)/);
  assert.match(vc, /func handleMemoryWarning\(\)/);
  assert.match(vc, /func tearDown\(\)/);
  assert.match(vc, /fileStore\.releaseAllOutputs\(\)/);
  assert.doesNotMatch(vc, /try\?\s*(?:self\.)?startLoadingEnginePage\(\)/, 'Foreground resume and crash recovery must use async off-main-thread loader');
  assert.equal((vc.match(/picker\.presentationController\?\.delegate = delegate/g) || []).length, 2, 'Both shared Photos and Document picker helpers must wire adaptive dismiss delegates');
  assert.equal((vc.match(/presentPhotosPicker\(/g) || []).length, 3, 'Both Photos pickers must route through presentPhotosPicker');
  assert.equal((vc.match(/presentDocumentPicker\(/g) || []).length, 4, 'All three Document pickers must route through presentDocumentPicker');
  assert.match(fs, /static func sweepStaleWorkspaces\(/);
  assert.match(fs, /func releaseAllOutputs\(\) -> Int/);
  assert.match(fs, /A read leases its record[\s\S]*?defer \{ endLease\(record\) \}/);
  assert.match(osc, /static func sweepOrphanedStagedFiles\(/);
  assert.match(cs, /static func voiceOverAnnouncement\(/);
});

test('IOS-SOLID-OPUS: one screen for every window, and a share sheet that scrolls and speaks', () => {
  const root = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusRoot.swift'), 'utf8');
  assert.doesNotMatch(root, /horizontalSizeClass|userInterfaceIdiom|NavigationSplitView/);
  const screens = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusFileScreen.swift'), 'utf8');
  assert.match(screens, /static func numberSize\(digits: Int, in screen: CGSize\) -> CGFloat/);
  const sheets = readFileSync(join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');
  assert.match(sheets, /ProposedViewSize\(width: 420, height: height\)/, 'on iPad a sheet is as wide as a hand');
  const share = readFileSync(join(here, 'OpusShareExtension', 'ShareViewController.swift'), 'utf8');
  assert.match(share, /let scrollView = UIScrollView\(\)/);
  assert.match(share, /UIAccessibility\.post\(notification: \.screenChanged, argument: statusLabel\)/);
});

test('IOS-OPUS-REOPEN: security-scoped open-file bookmark persistence, stale refresh, silent missing/refused clear, and mid-conversion workspace sweep', () => {
  const store = readFileSync(join(here, 'OpusConverter', 'OpusOpenFileStore.swift'), 'utf8');
  const app = readFileSync(join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');
  const vc = readFileSync(join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const fs = readFileSync(join(here, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');
  const bridge = readFileSync(join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const tests = readFileSync(join(here, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');
  const uit = readFileSync(join(here, 'OpusConverterUITests', 'OpusConverterUITests.swift'), 'utf8')
    + '\n' + readFileSync(join(here, 'OpusConverterUITests', 'OpusUITestHelpers.swift'), 'utf8');

  assert.match(store, /options:\s*\[\.withSecurityScope\]/);
  assert.doesNotMatch(store, /\.minimalBookmark/);
  assert.match(store, /#else\s+return try url\.bookmarkData\(\s*options:\s*\[\]/);
  assert.match(store, /bookmarkDataIsStale:\s*&isStale/);
  assert.match(store, /\.applicationSupportDirectory/);
  assert.match(store, /open-file-session\.json/);
  assert.match(store, /if isStale \{/);
  assert.match(store, /if record\.securityScoped && !scoped \{\s*return nil/);

  assert.match(app, /openFileStore:\s*OpusOpenFileStore\(\)/);
  assert.match(app, /opusSession\.restorePersistedOpenFileIfNeeded\(\)/);
  assert.match(app, /excluding:\s*OpusFileStore\.activeWorkspaceURLs\(\),\s*minimumAgeSeconds:\s*0/);

  assert.match(fs, /static func activeWorkspaceURLs\(\) -> Set<URL>/);
  assert.match(fs, /static func isActiveWorkspace\(_ url: URL\) -> Bool/);
  assert.match(fs, /excludedPaths\.contains\(canonical\) \|\| Self\.isActiveWorkspace\(entry\)/);
  assert.match(bridge, /var suppressPreviewAudio:\s*Bool = false/);
  assert.match(bridge, /onExportCompleted\?\(token\)/);
  assert.match(vc, /func restorePersistedOpenFileIfNeeded\(\)/);
  assert.match(vc, /private func applyRestoredSettingsToEngine\(/);

  assert.match(tests, /func testOpenFileBookmarkSavedOnOpenRestoresFileAndSettingsAndClearsOnResetFinishAndNewFile\(\)/);
  assert.match(tests, /func testStaleBookmarkRefreshesWhileSecurityScopeIsOpenAndRestoresMovedFileWithCopySettings\(\)/);
  assert.match(tests, /func testMissingFileAndRefusedSecurityScopeClearBookmarkSilentlyWithNoError\(\)/);
  assert.match(tests, /func testMidConversionTerminationSweepsHalfWrittenOutputAndRestoresFileReadyToConvertAgain\(\)/);
  assert.match(uit, /func testOpenInPlaceFileAndSettingsRestoreAfterBackgroundTerminationAndClearOnReset\(\)/);
});

test('Submission copy polish: the three explanatory lines stay out', () => {
  const read = (...name) => readFileSync(join(here, 'OpusConverter', ...name), 'utf8');
  assert.doesNotMatch(read('Native', 'LiquidGlassComponents.swift') + read('Native', 'OpusSheets.swift'), /Keeps original audio without re-encoding\./);
  assert.doesNotMatch(read('Native', 'OpusFeedback.swift'), /Opens in your browser\./);
  assert.doesNotMatch(read('OpusBackgroundCoordinator.swift'), /Keep Opus Converter open until this finishes\./);
});

test('Apple Review compliance: OPUS_NATIVE_CHROME is Debug-only, staged CSP drops Android origin, and REVIEW-NOTES reflects unified Licenses', () => {
  const switches = readFileSync(join(here, 'OpusConverter', 'OpusFeatureSwitches.swift'), 'utf8');
  assert.match(switches, /#if DEBUG[\s\S]*?OPUS_NATIVE_CHROME[\s\S]*?#endif\s+return nativeInterfaceDefault/);

  const stageOpus = readFileSync(join(here, 'stage-opus.mjs'), 'utf8');
  assert.match(stageOpus, /'connect-src opus-app: blob:'/);

  const notes = readFileSync(join(here, 'REVIEW-NOTES.md'), 'utf8');
  assert.match(notes, /tap \*\*Licenses\*\*/);
  assert.doesNotMatch(notes, /Mediabunny \(MPL 2\.0\)/);
});

function stripInactiveDebugBlocks(swiftSource) {
  const lines = swiftSource.split(/\r?\n/);
  const stack = [];
  const activeLines = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#if\b/.test(trimmed)) {
      const cond = trimmed.replace(/^#if\s+/, '');
      const parentActive = stack.every(f => f.active);
      const thisTrue = !/\bDEBUG\b/.test(cond);
      stack.push({ parentActive, branchTaken: thisTrue, active: parentActive && thisTrue });
      continue;
    }
    if (/^#elseif\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top) {
        const cond = trimmed.replace(/^#elseif\s+/, '');
        const thisTrue = !top.branchTaken && !/\bDEBUG\b/.test(cond);
        top.branchTaken = top.branchTaken || thisTrue;
        top.active = top.parentActive && thisTrue;
      }
      continue;
    }
    if (/^#else\b/.test(trimmed)) {
      const top = stack[stack.length - 1];
      if (top) {
        const thisTrue = !top.branchTaken;
        top.branchTaken = true;
        top.active = top.parentActive && thisTrue;
      }
      continue;
    }
    if (/^#endif\b/.test(trimmed)) {
      stack.pop();
      continue;
    }
    if (stack.every(f => f.active)) activeLines.push(line);
  }
  assert.equal(stack.length, 0, 'Unbalanced #if / #endif directives');
  return activeLines.join('\n');
}

test('Opus project.yml sets Debug/Release compilation conditions, extension SKIP_INSTALL, and iPad indirect input events', () => {
  const yml = readFileSync(join(here, 'project.yml'), 'utf8');
  assert.match(yml, /configs:\s*\n\s*Debug:\s*debug\s*\n\s*Release:\s*release/);
  assert.match(yml, /^\s*UIApplicationSupportsIndirectInputEvents:\s*true\b/m);
  assert.equal((yml.match(/^\s*ITSAppUsesNonExemptEncryption:\s*false\b/gm) || []).length, 2);

  const appBlock = /targets:\s*\n\s*OpusConverter:([\s\S]*?)\n\s*OpusShareExtension:/.exec(yml);
  assert.ok(appBlock, 'Expected OpusConverter target block');
  assert.match(appBlock[1], /Debug:\s*\n\s*SWIFT_ACTIVE_COMPILATION_CONDITIONS:\s*DEBUG/);
  assert.match(appBlock[1], /Release:\s*\n\s*SWIFT_ACTIVE_COMPILATION_CONDITIONS:\s*""/);

  const extBlock = /\n\s*OpusShareExtension:([\s\S]*?)\n\s*OpusConverterTests:/.exec(yml);
  assert.ok(extBlock, 'Expected OpusShareExtension target block');
  assert.match(extBlock[1], /^\s*SKIP_INSTALL:\s*YES\b/m);

  const releaseFiles = [
    join(here, 'OpusConverter'),
    join(here, 'OpusShareExtension'),
    join(here, 'Shared'),
  ].flatMap(walkSwiftFiles);
  assert.ok(releaseFiles.length >= 17);
  for (const file of releaseFiles) {
    const releaseActive = stripInactiveDebugBlocks(readFileSync(file, 'utf8'));
    assert.doesNotMatch(
      releaseActive,
      /OPUS_NATIVE_CHROME|OPUS_FRESH_WEB_STATE|OPUS_SAMPLE_|OPUS_SIMULATE_QUEUED_SHARE|OPUS_PAUSE_AMBIENT_MOTION|\bOpusSampleAudio\b/,
      `Release active code in ${file} must strip all debug launch/environment test hooks`
    );
  }
});
