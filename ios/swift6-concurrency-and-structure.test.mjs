import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...parts) => readFileSync(join(here, ...parts), 'utf8');

function collectSwiftFiles(dir, acc = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			collectSwiftFiles(full, acc);
		} else if (entry.name.endsWith('.swift')) {
			acc.push(full);
		}
	}
	return acc.sort();
}

function stripCommentsAndStrings(src) {
	return src
		.replace(new RegExp('\\x2f\\*[\\s\\S]*?\\*\\x2f', 'g'), '')
		.replace(new RegExp('\\x2f\\x2f.*$', 'gm'), '')
		.replace(/"(?:\\.|[^"\\])*"/g, '""');
}

test('Swift 6 strict concurrency is enabled and Combine / ObservableObject are completely removed', () => {
	const projectYml = read('project.yml');
	assert.match(projectYml, /SWIFT_VERSION:\s*"6\.0"/);
	assert.doesNotMatch(projectYml, /SWIFT_VERSION:\s*"5\.0"/);

	const swiftFiles = collectSwiftFiles(here);
	assert.ok(swiftFiles.length >= 84);
	for (const file of swiftFiles) {
		const clean = stripCommentsAndStrings(readFileSync(file, 'utf8'));
		assert.doesNotMatch(clean, /\bimport\s+Combine\b/, file);
		assert.doesNotMatch(clean, /\bObservableObject\b/, file);
		assert.doesNotMatch(clean, /@(?:Published|ObservedObject|StateObject)\b/, file);
	}
});

test('All state synchronization uses Synchronization.Mutex with zero NSLock or OSAllocatedUnfairLock and minimal @unchecked Sendable', () => {
	const swiftFiles = collectSwiftFiles(here);
	let mutexUses = 0;
	const appUnchecked = [];
	const testUnchecked = [];

	for (const file of swiftFiles) {
		const raw = readFileSync(file, 'utf8');
		const clean = stripCommentsAndStrings(raw);
		assert.doesNotMatch(clean, /\bNSLock\b/, file);
		assert.doesNotMatch(clean, /\bOSAllocatedUnfairLock\b/, file);
		assert.doesNotMatch(clean, /\.(?:lock|unlock)\s*\(\)/, file);
		assert.doesNotMatch(clean, /\bnonisolated\(unsafe\)/, file);
		mutexUses += (clean.match(/\bMutex\b/g) || []).length;

		const matches = clean.match(/@unchecked\s+Sendable/g) || [];
		if (matches.length > 0) {
			const rel = file.slice(here.length + 1);
			if (rel.startsWith('JPEGXLTests/') || rel.startsWith('JPEGXLUITests/')) {
				testUnchecked.push(...matches.map(() => rel));
			} else {
				appUnchecked.push(...matches.map(() => rel));
			}
		}
	}

	assert.ok(mutexUses >= 35, `Expected Mutex across app and tests, found ${mutexUses}`);
	assert.deepEqual(
		appUnchecked.sort(),
		[
			'JPEGXL/Engine/JXLSchemeHandler.swift',
			'JPEGXL/IO/JXLPhotosService.swift',
			'JPEGXL/IO/JXLPhotosService.swift',
			'JPEGXL/Queue/JXLConversionQueue.swift',
			'JPEGXL/UI/JXLSceneRenderer.swift',
			'JPEGXL/UI/JXLThumbnailPrefetch.swift',
			'Shared/JXLSharedContainer.swift',
		],
	);
	assert.deepEqual(testUnchecked, ['JPEGXLTests/JPEGXLEngineAndPlumbingTests.swift']);

	const libModel = stripCommentsAndStrings(read('JPEGXL', 'UI', 'LibraryModel.swift'));
	const fallbackStart = libModel.indexOf('private func loadViewerFallback');
	const fallbackEnd = libModel.indexOf('func prefetch(', fallbackStart);
	assert.ok(fallbackStart > 0 && fallbackEnd > fallbackStart);
	const fallbackBody = libModel.slice(fallbackStart, fallbackEnd);
	assert.match(fallbackBody, /lock\.withLock\s*\{/);
});

test('XCTestCase subclasses avoid @MainActor class setUp/tearDown data-race traps and isolate UI tests', () => {
	for (const dirName of ['JPEGXLTests', 'JPEGXLUITests']) {
		for (const file of collectSwiftFiles(join(here, dirName))) {
			const clean = stripCommentsAndStrings(readFileSync(file, 'utf8'));
			assert.doesNotMatch(clean, /\bnonisolated\s+override\s+func\s+(?:setUp|tearDown)/, file);
			if (/@MainActor\s+final\s+class\s+\w+\s*:\s*XCTestCase/.test(clean)) {
				assert.doesNotMatch(clean, /\boverride\s+func\s+(?:setUp|tearDown)/, file);
			}
		}
	}
	for (const file of collectSwiftFiles(join(here, 'JPEGXLUITests'))) {
		if (file.endsWith('JPEGXLUITestHelpers.swift')) continue;
		const clean = stripCommentsAndStrings(readFileSync(file, 'utf8'));
		assert.doesNotMatch(clean, /@MainActor\s+final\s+class\s+\w+\s*:\s*XCTestCase/, file);
		const lines = clean.split('\n');
		for (let i = 0; i < lines.length; i++) {
			if (/^\s{4}func\s+test\w+\s*\(/.test(lines[i])) {
				const prev = (lines[i - 1] || '').trim();
				assert.ok(lines[i].includes('@MainActor') || prev === '@MainActor', `${file}:${i + 1}`);
			}
		}
	}
});

test('Typed JXLErrorCode covers all 29 error codes and modular splits and deduplications hold', () => {
	const types = read('Shared', 'JXLTypes.swift');
	assert.match(types, /public enum JXLErrorCode:\s*String,\s*Equatable,\s*Hashable,\s*Sendable,\s*CaseIterable/);
	const cases = [...types.matchAll(/case\s+`?\w+`?\s*=\s*"(JXL_[A-Z_]+)"/g)].map((m) => m[1]);
	assert.equal(new Set(cases).size, 29);
	assert.match(types, /public static func isPNG\(_ data: Data\) -> Bool/);
	assert.match(types, /public static func isPNG\(at url: URL\) -> Bool/);

	for (const rel of [
		['Shared', 'JXLCropMath.swift'],
		['JPEGXL', 'UI', 'JXLImageMemoryCache.swift'],
		['JPEGXL', 'UI', 'JXLGlitchPipeline.swift'],
		['JPEGXL', 'UI', 'JXLMakerLogic.swift'],
		['JPEGXL', 'UI', 'JXLSceneGPU.swift'],
		['JPEGXLTests', 'JPEGXLCodeReviewTests.swift'],
	]) {
		assert.equal(existsSync(join(here, ...rel)), true, rel.join('/'));
	}

	const queue = read('JPEGXL', 'Queue', 'JXLConversionQueue.swift');
	assert.match(queue, /nonisolated public static func canDirectLosslesslyRecompressJPEG\(/);
	assert.equal((queue.match(/Self\.canDirectLosslesslyRecompressJPEG\(/g) || []).length, 3);

	const zip = read('JPEGXL', 'IO', 'JXLZipArchive.swift');
	assert.equal((zip.match(/0x04034B50/g) || []).length, 1);
	assert.equal((zip.match(/0x02014B50/g) || []).length, 1);
	assert.equal((zip.match(/0x06054B50/g) || []).length, 1);

	const photoScreen = read('JPEGXL', 'UI', 'JXLPhotoScreen.swift');
	const rootView = read('JPEGXL', 'UI', 'JXLRootView.swift');
	const makerScreen = read('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');
	assert.match(photoScreen, /public enum JXLZoomViewportMath/);
	assert.match(rootView, /JXLZoomViewportMath\.fittedFrame\(/);
	assert.match(rootView, /JXLZoomViewportMath\.zoomedFrame\(/);
	assert.doesNotMatch(makerScreen, /struct JXLMediaPickerSheet/);
	assert.match(makerScreen, /FullQualityPhotoPickerSheet\(selectionLimit: 0, filter: \.any\(of: \[\.images, \.videos\]\)\)/);

	const viewer = read('JPEGXL', 'UI', 'JXLAnimatedHDRViewer.swift');
	assert.match(viewer, /public static func clampedDisplayFrameNumber\(/);

	const compliance = read('JPEGXLTests', 'JPEGXLAppReviewComplianceTests.swift');
	const fnSlice = compliance.slice(compliance.indexOf('func testCaptureShareExtensionProposalBeforeAfterScreenshots'));
	assert.match(fnSlice, /XCTAssertNotEqual\(beforePNG, afterPNG\)/);
});
