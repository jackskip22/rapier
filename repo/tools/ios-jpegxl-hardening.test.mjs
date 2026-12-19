// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const iosDir = resolve(here, '../ios-jpegxl');

test('Glitch Patch Echo wraps 64-bit patch hash products cleanly into UInt32', () => {
	const glitch = readFileSync(join(iosDir, 'JPEGXL', 'UI', 'JXLGlitchModel.swift'), 'utf8');
	assert.doesNotMatch(glitch, /UInt32\(p\s*\*\s*265_443_576\s*\+\s*73\)/);
	assert.match(glitch, /UInt32\(truncatingIfNeeded:\s*p\s*&\*\s*265_443_576\s*&\+\s*73\)/);
});

test('project.yml declares single-scene windowing and truthful Photos purpose string matching REVIEW-NOTES.md', () => {
	const yml = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	const purposeMatch = /^\s*NSPhotoLibraryUsageDescription:\s*"([^"]+)"/m.exec(yml);
	assert.ok(purposeMatch, 'Expected NSPhotoLibraryUsageDescription in project.yml');
	assert.match(purposeMatch[1], /new pictures/);
	assert.match(purposeMatch[1], /album/);
	assert.match(purposeMatch[1], /remove originals/);
	assert.equal(purposeMatch[1].includes(';'), false);
	assert.match(yml, /UIApplicationSupportsMultipleScenes:\s*false/);

	const notes = readFileSync(join(iosDir, 'REVIEW-NOTES.md'), 'utf8');
	assert.equal(notes.includes(';'), false);
	assert.doesNotMatch(notes, /bitstream|seed controls/i);
	for (const heading of [
		'## No Account Required',
		'## First Launch',
		'## How to Try Each Feature',
		'## Why Each Permission Is Asked',
	]) {
		assert.ok(notes.includes(heading), `Expected heading ${heading} in REVIEW-NOTES.md`);
	}
	for (const key of [
		'NSPhotoLibraryUsageDescription',
		'NSPhotoLibraryAddUsageDescription',
		'NSCameraUsageDescription',
		'NSDocumentsFolderUsageDescription',
	]) {
		assert.ok(notes.includes(key), `Expected ${key} explained in REVIEW-NOTES.md`);
	}
});

test('Share extension verifies group.app.jpegxl container availability and testflight.sh checks signed entitlements', () => {
	const container = readFileSync(join(iosDir, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
	assert.match(container, /public let isSharedWithAppGroup: Bool/);
	assert.match(container, /groupContainer:\s*\(String\)\s*->\s*URL\?/);
	assert.match(container, /self\.isSharedWithAppGroup = false/);

	const shareVC = readFileSync(join(iosDir, 'JPEGXLShareExtension', 'ShareViewController.swift'), 'utf8');
	assert.match(shareVC, /guard JXLSharedContainer\.shared\.isSharedWithAppGroup else/);
	assert.doesNotMatch(shareVC, /UIApplication\.shared/);

	const testflight = readFileSync(join(iosDir, 'testflight.sh'), 'utf8');
	assert.match(testflight, /JPEGXLShareExtension\.appex/);
	assert.match(testflight, /codesign -d --entitlements - --xml "\$bundle"/);
	assert.match(testflight, /grep -q "group\.app\.jpegxl"/);
});

test('JXLEngine enforces a startup ready timeout and reloads after unanswered job cancellation', () => {
	const engine = readFileSync(join(iosDir, 'JPEGXL', 'Engine', 'JXLEngine.swift'), 'utf8');
	assert.match(engine, /readyTimeout:\s*Duration\s*=\s*\.seconds\(30\)/);
	assert.match(engine, /cancelGrace:\s*Duration\s*=\s*\.seconds\(3\)/);
	assert.match(engine, /private func abandonJobIfStillActive\(id:\s*String\)/);
	assert.match(engine, /was restarted\. Try again\./);
});

test('JXLConversionQueue pauses on background expiry without self-restarting and completes BGProcessingTask immediately', () => {
	const queue = readFileSync(join(iosDir, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
	assert.match(queue, /private var pausedByBackgroundExpiry = false/);
	assert.match(queue, /!isPausedForDiskFull && !pausedByBackgroundExpiry && items\.contains/);
	assert.match(queue, /if once\.claim\(\) \{ task\.setTaskCompleted\(success: false\) \}/);
});

test('JXLDNGConverter checks raw dimensions, narrow FP predictor rows, and unpacked sample byte counts', () => {
	const dng = readFileSync(join(iosDir, 'JPEGXL', 'Engine', 'JXLDNGConverter.swift'), 'utf8');
	assert.match(dng, /width\.multipliedReportingOverflow\(by:\s*height\)/);
	assert.match(dng, /tw\.multipliedReportingOverflow\(by:\s*tl\)/);
	assert.match(dng, /across\.multipliedReportingOverflow\(by:\s*down\)/);
	assert.match(dng, /if byteStep < rowBytes \{/);
	assert.match(dng, /guard !bytesOverflow, unpacked\.count == expectedBytes else/);
});

test('JXLConversionQueue fails an item with JXL_INTERRUPTED after three interrupted launches and resets on reconvert', () => {
	const queue = readFileSync(join(iosDir, 'JPEGXL', 'Queue', 'JXLConversionQueue.swift'), 'utf8');
	assert.match(queue, /public var interruptedRuns: Int = 0/);
	assert.match(queue, /if copy\.interruptedRuns >= 3 \{/);
	assert.match(queue, /copy\.errorCode = "JXL_INTERRUPTED"/);
	assert.match(queue, /items\[idx\]\.interruptedRuns = 0/);
});

test('JXLAutoPhotoConverter reads PhotoKit persistent change history off the main thread', () => {
	const auto = readFileSync(join(iosDir, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
	assert.doesNotMatch(auto, /photoBackend\.fetchChanges\(since:\s*tokenData\)/);
	const detachedCount = (auto.match(/Task\.detached\(priority:\s*\.utility[\s\S]{0,120}?backend\.fetchChanges\(since:\s*tokenData\)/g) || []).length;
	assert.equal(detachedCount, 2, 'Expected both change-history call sites to run in Task.detached');
});

test('PlaceholderConvertViewModel resets Convert new pictures and surfaces a plain alert when Photos access is denied', () => {
	const auto = readFileSync(join(iosDir, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
	assert.match(auto, /public var hasPhotoLibraryAccess: Bool/);

	const vm = readFileSync(join(iosDir, 'JPEGXL', 'UI', 'PlaceholderViewModels.swift'), 'utf8');
	assert.match(vm, /if enabled, self\.convertNewPictures, !converter\.hasPhotoLibraryAccess/);
	assert.match(vm, /self\.convertNewPictures = false/);
	assert.match(vm, /Allow full Photos access in Settings to convert new pictures\./);
});

test('Shortcuts intents that invoke JXLEngine open the app so EngineWebHost attaches to a UIWindow', () => {
	const intents = readFileSync(join(iosDir, 'JPEGXL', 'Intents', 'ConvertToJPEGXLIntent.swift'), 'utf8');
	const convertBlock = /struct ConvertToJPEGXLIntent:[\s\S]*?func perform\(/.exec(intents);
	const restoreBlock = /struct RestoreJPEGFromJXLIntent:[\s\S]*?func perform\(/.exec(intents);
	assert.ok(convertBlock && /public static (?:let|var) openAppWhenRun:\s*Bool\s*=\s*true/.test(convertBlock[0]));
	assert.ok(restoreBlock && /public static (?:let|var) openAppWhenRun:\s*Bool\s*=\s*true/.test(restoreBlock[0]));
});

test('ConvertNewPicturesIntent also opens the app and clears stale background-expiry pause while REVIEW-NOTES matches Capture Panorama', () => {
	const intents = readFileSync(join(iosDir, 'JPEGXL', 'Intents', 'ConvertToJPEGXLIntent.swift'), 'utf8');
	assert.doesNotMatch(intents, /openAppWhenRun:\s*Bool\s*=\s*false/);
	assert.doesNotMatch(intents, /without opening the app/i);
	assert.equal((intents.match(/public static (?:let|var) openAppWhenRun:\s*Bool\s*=\s*true/g) || []).length, 3);

	const autoConv = readFileSync(join(iosDir, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
	assert.match(autoConv, /public func runShortcutPass\(\)[\s\S]*?queue\.clearBackgroundExpiryPause\(\)/);

	const notes = readFileSync(join(iosDir, 'REVIEW-NOTES.md'), 'utf8');
	assert.match(notes, /tap \*\*Capture Panorama\*\* in the top-right toolbar/);
});

test('JXLArchiver bounds moveOriginalsToRecentlyDeleted to one 90-second constant and checks PHAsset.fetchAssets behind JXLPhotoLibraryBackend', () => {
	const archiver = readFileSync(join(iosDir, 'JPEGXL', 'Archive', 'JXLArchiver.swift'), 'utf8');
	assert.equal((archiver.match(/public static let moveOriginalsTimeout:\s*Duration\s*=\s*\.seconds\(90\)/g) || []).length, 1);
	assert.equal((archiver.match(/\.seconds\(90\)/g) || []).length, 1);
	assert.match(archiver, /func existingOriginalIdentifiers\(in localIdentifiers:\s*\[String\]\) async -> Set<String>/);
	assert.match(archiver, /public func existingOriginalIdentifiers\(in localIdentifiers:\s*\[String\]\) async -> Set<String>[\s\S]*?PHAsset\.fetchAssets\(withLocalIdentifiers:\s*localIdentifiers,\s*options:\s*nil\)/);
	assert.match(archiver, /moveOutcome\.remainingOriginalIdentifiers\.contains\(entry\.id\)/);
});

test('JXLArchiveAssetCustody.qualificationFailureReason guards Portrait and Spatial originals reusing JXLAutoPhotoConverter detection', () => {
	const autoConv = readFileSync(join(iosDir, 'JPEGXL', 'Auto', 'JXLAutoPhotoConverter.swift'), 'utf8');
	const photos = readFileSync(join(iosDir, 'JPEGXL', 'IO', 'JXLPhotosService.swift'), 'utf8');
	assert.equal((autoConv.match(/\.photoDepthEffect/g) || []).length, 1);
	assert.equal((autoConv.match(/\.spatialMedia/g) || []).length, 1);
	assert.equal((photos.match(/\.photoDepthEffect|\.spatialMedia/g) || []).length, 0);
	assert.match(autoConv, /public static func depthOrSpatialQualificationFailureReason\(_ mediaSubtypes:\s*PHAssetMediaSubtype\) -> String\?/);
	assert.match(photos, /JXLPhotoAssetClassifier\.depthOrSpatialQualificationFailureReason\(mediaSubtypes\)/);
	assert.match(photos, /mediaSubtypes:\s*asset\.mediaSubtypes/);
});
