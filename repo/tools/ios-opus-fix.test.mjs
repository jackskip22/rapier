import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IOS_OPUS = path.resolve(HERE, '../ios-opus');

test('Finding 1: sweepStaleWorkspaces consults the live active workspace registry dynamically across symlinks', () => {
  const fsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'OpusFileStore.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.match(fsSwift, /private static func canonicalWorkspacePath\(_ url: URL\) -> String/);
  assert.match(fsSwift, /resolvingSymlinksInPath\(\)/);
  assert.match(fsSwift, /static func isActiveWorkspace\(_ url: URL\) -> Bool/);
  assert.match(fsSwift, /if excludedPaths\.contains\(canonical\) \|\| Self\.isActiveWorkspace\(entry\)/);
  assert.match(fsSwift, /guard now\.timeIntervalSince\(modified\) >= minimumAgeSeconds,\s*!Self\.isActiveWorkspace\(entry\) else/);
  assert.match(testsSwift, /func testSweepStaleWorkspacesNeverDeletesLiveRegisteredWorkspaceWithoutExclusionSnapshot\(\) throws/);
});

test('Finding 2: ControlStore caches artwork SHA-256 digests across renders and OpusBridge decodes typed state envelopes in one pass', () => {
  const csSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');
  const bridgeSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.match(csSwift, /@ObservationIgnored private var artDigestCache:\s*\(art: String, digest: String\)\?/);
  assert.match(csSwift, /@ObservationIgnored private var artCountCache:\s*Int\s*=\s*0/);
  assert.match(csSwift, /else if let cached = artDigestCache, cached\.art == art/);
  assert.match(csSwift, /artDigestCache = \(art, artDigest\)/);
  assert.match(csSwift, /parts\.append\("art=\\\(artCount\)-\\\(artDigest\)"\)/);
  assert.doesNotMatch(csSwift, /parts\.append\("art=\\\(art\.count\)-\\\(artDigest\)"\)/);
  assert.match(csSwift, /var effectiveStatusText: String\?[\s\S]*?guard let status = state\.statusText, !status\.isEmpty else \{ return nil \}/);
  assert.match(bridgeSwift, /private struct BridgeTypedEnvelope<Arguments: Decodable>: Decodable/);
  assert.match(bridgeSwift, /JSONDecoder\(\)\.decode\(BridgeTypedEnvelope<ControlStateSnapshot>\.self, from: rawData\)/);
  assert.match(testsSwift, /func testArtworkFingerprintCachesDigestAcrossRendersAndUpdatesWhenArtworkChanges\(\)/);
});

test('Risk 2 (Guideline 2.5.4): project.yml omits unused UIBackgroundModes while keeping BGContinuedProcessingTask identifier', () => {
  const projectYml = readFileSync(path.join(IOS_OPUS, 'project.yml'), 'utf8');
  const bgSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'OpusBackgroundCoordinator.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.doesNotMatch(projectYml, /UIBackgroundModes/);
  assert.match(projectYml, /BGTaskSchedulerPermittedIdentifiers:\s*\n\s*- app\.opusconverter\.convert\.continued/);
  assert.match(bgSwift, /BGContinuedProcessingTaskRequest/);
  assert.doesNotMatch(bgSwift, /BGProcessingTaskRequest/);
  assert.match(testsSwift, /XCTAssertNil\(info\["UIBackgroundModes"\]/);
});

test('Risk 4: connecting headphones (.newDeviceAvailable / .routeConfigurationChange) does not cancel an active conversion', () => {
  const audioSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'OpusAudioSessionCoordinator.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.match(audioSwift, /case \.oldDeviceUnavailable:\s*return true/);
  assert.match(audioSwift, /case \.unknown,\s*\.categoryChange,\s*\.newDeviceAvailable,\s*\.override,\s*\.wakeFromSleep,\s*\.noSuitableRouteForCategory,\s*\.routeConfigurationChange:\s*return false/);
  assert.match(testsSwift, /func testHeadphonesConnectingMidConvertDoesNotCancelActiveOrBatchConversion\(\) async throws/);
});

test('Risk 6: OpusOpenFileStore creates full iOS bookmarks (options: []) instead of .minimalBookmark so security scope survives reopen', () => {
  const storeSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'OpusOpenFileStore.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.doesNotMatch(storeSwift, /\.minimalBookmark/);
  assert.match(storeSwift, /#if os\(macOS\)[\s\S]*?options:\s*\[\.withSecurityScope\][\s\S]*?#else\s+return try url\.bookmarkData\(\s*options:\s*\[\]/);
  assert.match(testsSwift, /func testReopenBookmarkMintsFullSecurityScopedBookmarkWhileAccessIsActive\(\) async throws/);
});

test('Risk 7: ControlStateSnapshot, ControlDocumentSummary, and ControlRegistry decode fractional JSON numbers without failing state updates', () => {
  const regSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverter', 'Native', 'ControlRegistry.swift'), 'utf8');
  const testsSwift = readFileSync(path.join(IOS_OPUS, 'OpusConverterTests', 'OpusConverterTests.swift'), 'utf8');

  assert.match(regSwift, /func decodeLossyInt\(forKey key: Key\) throws -> Int/);
  assert.match(regSwift, /func decodeLossyIntIfPresent\(forKey key: Key\) throws -> Int\?/);
  assert.match(regSwift, /func decodeLossyInt64IfPresent\(forKey key: Key\) throws -> Int64\?/);
  assert.match(regSwift, /self\.sampleRate = try c\.decodeLossyIntIfPresent\(forKey: \.sampleRate\)/);
  assert.match(regSwift, /self\.scanDirection = try c\.decodeLossyIntIfPresent\(forKey: \.scanDirection\)/);
  assert.match(regSwift, /self\.scanRate = try c\.decodeLossyIntIfPresent\(forKey: \.scanRate\)/);
  assert.match(testsSwift, /func testControlStateSnapshotAndBridgeDecodeFractionalNumbersCleanly\(\) async throws/);
});

test('Opus testflight.sh verifies iOS 27+ SDK, staged manifest, and signed group.app.opusconverter entitlements on app and share extension', () => {
  const tf = readFileSync(path.join(IOS_OPUS, 'testflight.sh'), 'utf8');
  assert.match(tf, /OpusConverter\/WebBundle\/manifest\.json/);
  assert.match(tf, /OpusShareExtension\.appex/);
  assert.match(tf, /codesign -d --entitlements - --xml "\$bundle"/);
  assert.match(tf, /grep -q "group\.app\.opusconverter"/);
  assert.match(tf, /-lt 27/);
});
