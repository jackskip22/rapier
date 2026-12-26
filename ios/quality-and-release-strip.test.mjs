// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { QUALITY } from '../jxl/choices.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function readSwift(...parts) {
	return readFileSync(join(here, ...parts), 'utf8');
}

test('Item 1: Library Advanced, Convert, and Settings share one Quality choice (High 90, Very high 95, Lossless 100) matching repo/jxl/choices.mjs and migrate stored numbers', () => {
	const prefs = readSwift('JPEGXL', 'UI', 'JXLConverterPreferences.swift');
	const sheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');
	const library = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const vm = readSwift('JPEGXL', 'UI', 'JXLConvertViewModel.swift');

	assert.deepEqual(QUALITY, { high: 90, veryhigh: 95, lossless: 100 });
	assert.match(prefs, /enum\s+JXLQualityChoice:\s*Int,\s*CaseIterable,\s*Identifiable,\s*Sendable/);
	assert.match(prefs, /case\s+high\s*=\s*90\b/);
	assert.match(prefs, /case\s+veryHigh\s*=\s*95\b/);
	assert.match(prefs, /case\s+lossless\s*=\s*100\b/);
	assert.match(prefs, /case\s+\.high:\s*return\s*String\(localized: "High"\)/);
	assert.match(prefs, /case\s+\.veryHigh:\s*return\s*String\(localized: "Very high"\)/);
	assert.match(prefs, /case\s+\.lossless:\s*return\s*String\(localized: "Lossless"\)/);
	assert.match(prefs, /static\s+func\s+nearest\(to\s+value:\s*Int\)\s*->\s*JXLQualityChoice/);

	assert.match(sheet, /struct\s+JXLQualityPicker:\s+View/);
	assert.match(sheet, /JXLQualityPicker\(convertVM:\s*convertVM,\s*identifierPrefix:\s*identifierPrefix\)/);
	assert.match(sheet, /\.accessibilityIdentifier\("\\\(identifierPrefix\)-quality-picker"\)/);
	assert.doesNotMatch(sheet, /Quality number/);
	assert.doesNotMatch(sheet, /quality-slider/);
	assert.match(library, /JXLConverterSettingsCard\(\s*convertVM:\s*convertVM,\s*identifierPrefix:\s*"jxl-home"/);
	assert.equal((sheet.match(/JXLConverterSettingsCard\(convertVM:\s*convertVM\)/g) || []).length, 2);
	assert.match(vm, /public\s+func\s+setQualityChoice\(_\s+choice:\s*JXLQualityChoice/);
});

test('Item 2: Control-explaining captions and About control paragraphs are removed across converter, large-photo, about, and scene views', () => {
	const sheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');
	const about = readSwift('JPEGXL', 'UI', 'JXLConverterAboutSheet.swift');
	const large = readSwift('JPEGXL', 'UI', 'JXLLargePhotoSheet.swift');
	const scene = readSwift('JPEGXL', 'UI', 'JXLSceneScreen.swift');
	const types = readSwift('Shared', 'JXLTypes.swift');

	for (const banned of [
		'Higher takes longer and saves a little more.',
		'Effort 9 is slow and saves a little more.',
		'Size limit and longer side apply to Smaller.',
		'Saved images and screenshots.',
	]) {
		assert.equal(sheet.includes(banned), false, `JXLConvertSheet.swift must not contain "${banned}"`);
	}

	assert.doesNotMatch(about, /Section\("Quality"\)/);
	assert.doesNotMatch(about, /Section\("Effort"\)/);
	assert.doesNotMatch(about, /Section\("Advanced"\)/);
	assert.match(about, /Section\("About rapier-jxl"\)/);
	assert.match(about, /Section\("What Is Kept"\)/);
	assert.match(about, /Section\("Links"\)/);
	assert.match(about, /Button\("Licenses"\)/);
	assert.match(about, /JXLLicensesSheet/);

	assert.equal(large.includes('50 seconds to encode'), false);
	assert.equal(types.includes('50 seconds to encode'), false);
	assert.doesNotMatch(large, /jxl-large-photo-slow-note/);

	assert.doesNotMatch(scene, /Text\("Drag to spin and tilt/);
	assert.equal(scene.includes('Move device or drag to look around'), false);
	assert.doesNotMatch(scene, /Text\("Drag to look around/);
});

function walkSwiftFiles(dir, excludedFileNames = new Set()) {
	const out = [];
	for (const entry of readdirSync(dir)) {
		if (excludedFileNames.has(entry)) continue;
		const full = join(dir, entry);
		const st = statSync(full);
		if (st.isDirectory()) {
			out.push(...walkSwiftFiles(full, excludedFileNames));
		} else if (entry.endsWith('.swift')) {
			out.push(full);
		}
	}
	return out;
}

function stripInactiveDebugBlocks(swiftSource) {
	const lines = swiftSource.split(/\r?\n/);
	const stack = [];
	const activeLines = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (/^#if\b/.test(trimmed)) {
			const cond = trimmed.replace(/^#if\s+/, '');
			const parentActive = stack.every((f) => f.active);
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
		if (stack.every((f) => f.active)) {
			activeLines.push(line);
		}
	}
	assert.equal(stack.length, 0, 'Unbalanced #if / #endif directives');
	return activeLines.join('\n');
}

test('Item 3: Test-only SC button is removed everywhere and Release configuration compiles out JXLUITestHarness via SWIFT_ACTIVE_COMPILATION_CONDITIONS and EXCLUDED_SOURCE_FILE_NAMES', () => {
	const harness = readSwift('JPEGXL', 'UI', 'JXLUITestHarness.swift');
	assert.doesNotMatch(harness, /Button\("SC"\)|jxl-uitest-run-selfcheck/);

	const yml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.match(yml, /configs:\s*\n\s*Debug:\s*debug\s*\n\s*Release:\s*release/);

	const jpegxlTargetBlock = /targets:\s*\n\s*JPEGXL:([\s\S]*?)\n\s*JPEGXLShareExtension:/.exec(yml);
	assert.ok(jpegxlTargetBlock, 'Expected JPEGXL target block in project.yml');
	const releaseSection = /Release:\s*\n([\s\S]*?)\n\s*info:/.exec(jpegxlTargetBlock[1]);
	assert.ok(releaseSection, 'Expected Release config block on JPEGXL target');
	assert.match(releaseSection[1], /SWIFT_ACTIVE_COMPILATION_CONDITIONS:\s*""/);
	assert.match(releaseSection[1], /EXCLUDED_SOURCE_FILE_NAMES:\s*"DemoLibrary JXLUITestHarness\.swift"/);

	const excludedMatch = /EXCLUDED_SOURCE_FILE_NAMES:\s*"([^"]+)"/.exec(releaseSection[1]);
	const excludedSet = new Set(excludedMatch[1].trim().split(/\s+/));
	assert.equal(excludedSet.has('JXLUITestHarness.swift'), true);

	const releaseFiles = [
		...walkSwiftFiles(join(here, 'JPEGXL'), excludedSet),
		...walkSwiftFiles(join(here, 'Shared'), excludedSet),
	];
	assert.ok(releaseFiles.length > 20);
	for (const file of releaseFiles) {
		const releaseActive = stripInactiveDebugBlocks(readFileSync(file, 'utf8'));
		assert.doesNotMatch(releaseActive, /jxl-uitest-run-selfcheck/, `Release active code in ${file} must not contain jxl-uitest-run-selfcheck`);
		assert.doesNotMatch(releaseActive, /jxl-uitest-status/, `Release active code in ${file} must not contain jxl-uitest-status`);
		assert.doesNotMatch(releaseActive, /JXLUITestHarness\b/, `Release active code in ${file} must not reference JXLUITestHarness`);
		assert.doesNotMatch(releaseActive, /JXLAutoUITestSupport\b/, `Release active code in ${file} must not reference JXLAutoUITestSupport`);
	}
});

test('Item 4: iPad empty-library Exact and Smaller cards use a centered 520 pt column with natural fixed vertical card sizing in light and dark', () => {
	const library = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const sheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');

	assert.match(library, /public\s+static\s+let\s+regularMaxColumnWidth:\s*CGFloat\s*=\s*520\b/);
	assert.match(library, /public\s+static\s+let\s+regularGridSpacing:\s*CGFloat\s*=\s*16\b/);
	const emptySection = library.slice(library.indexOf('struct JXLEmptyLibrary'));
	assert.match(emptySection, /\.fixedSize\(horizontal:\s*false,\s*vertical:\s*true\)/);
	assert.doesNotMatch(emptySection, /colorScheme\s*==\s*\.dark|colorScheme\s*==\s*\.light/);
	assert.equal((sheet.match(/\.fixedSize\(horizontal:\s*false,\s*vertical:\s*true\)/g) || []).length >= 3, true);
});

test('Item 5: Video trim sheet CSP allows jxl-app: media, hydrates video/poster via Blob & posterDataUrl before opened, and preloads before sheet presentation', async () => {
	const trimHtml = readFileSync(join(here, 'JPEGXL', 'EngineWeb', 'trim.html'), 'utf8');
	const scheme = readSwift('JPEGXL', 'Engine', 'JXLSchemeHandler.swift');
	const makerModel = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerModel.swift');
	const makerScreen = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');

	for (const directive of ['script-src', 'connect-src', 'img-src', 'media-src']) {
		const re = new RegExp(`${directive}[^;]*jxl-app:`);
		assert.match(trimHtml, re, `trim.html CSP ${directive} must allow jxl-app:`);
		assert.match(scheme, re, `JXLSchemeHandler.trimPageCSP ${directive} must allow jxl-app:`);
	}

	assert.match(makerModel, /AVAssetImageGenerator\(asset:\s*asset\)/);
	assert.match(makerScreen, /final class JXLVideoTrimPreloadController:/);
	assert.match(makerScreen, /await controller\.waitUntilReadyToPresent\(\)/);
	assert.match(makerScreen, /payload\["posterDataUrl"\]/);
	assert.match(makerScreen, /setURLSchemeHandler\(session\.schemeHandler, forURLScheme: JXLSchemeHandler\.urlScheme\)/);

	const scratch = mkdtempSync(join(tmpdir(), 'ios-polish-trim-'));
	try {
		mkdirSync(join(scratch, 'vendor'), { recursive: true });
		cpSync(join(here, 'JPEGXL', 'EngineWeb', 'trim.mjs'), join(scratch, 'trim.mjs'));
		cpSync(join(here, '..', 'family', 'video-trim.mjs'), join(scratch, 'vendor', 'video-trim.mjs'));
		const { hydrateMediaSource } = await import(`${pathToFileURL(join(scratch, 'trim.mjs')).href}?t=${Date.now()}`);
		class FakeURL {
			constructor(rel, base) {
				this.href = new URL(rel, base).href;
			}
			static createObjectURL(blob) {
				assert.equal(blob.type, 'video/mp4');
				return 'blob:jxl-app/mock-video-1';
			}
			static revokeObjectURL() {}
		}
		const hydrated = await hydrateMediaSource('./in/trim-clip-1', 'video/mp4', {
			loc: { protocol: 'jxl-app:', href: 'jxl-app://local/trim.html' },
			urlApi: FakeURL,
			fetchImpl: async (url) => {
				assert.equal(url, 'jxl-app://local/in/trim-clip-1');
				return {
					ok: true,
					headers: { get: () => 'video/mp4' },
					async arrayBuffer() {
						return new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]).buffer;
					},
				};
			},
		});
		assert.equal(hydrated, 'blob:jxl-app/mock-video-1');
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
