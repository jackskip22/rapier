// SPDX-License-Identifier: MIT
// App Review Guidelines & Human Interface Guidelines regression suite for JPEG XL iOS (`IOS-SOLID-JPEGXL`):
// - Privacy manifests (`PrivacyInfo.xcprivacy`) required-reason UserDefaults declarations (`CA92.1` + `1C8F.1`)
// - `EngineWeb/encoder.mjs` `cropPixels` defensive bounds and malformed-buffer guards
// - `EngineWeb/trim.html` `prefers-contrast: more` (light + dark) and `prefers-reduced-motion: reduce` support
// - Swift source invariants for adaptive AX5 segmented pickers, iPad Split View / Slide Over container-width fallbacks,
//   44x44pt HIG minimum hit targets, VoiceOver custom crop actions, and loopback/WebContent crash recovery hooks.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { cropPixels } from './JPEGXL/EngineWeb/encoder.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function extractUserDefaultsReasons(plistXml) {
	const categoryIdx = plistXml.indexOf('<string>NSPrivacyAccessedAPICategoryUserDefaults</string>');
	assert.ok(categoryIdx >= 0, 'Expected NSPrivacyAccessedAPICategoryUserDefaults in PrivacyInfo.xcprivacy');
	const dictStart = plistXml.lastIndexOf('<dict>', categoryIdx);
	const dictEnd = plistXml.indexOf('</dict>', categoryIdx);
	assert.ok(dictStart >= 0 && dictEnd > categoryIdx, 'Expected enclosing <dict> for UserDefaults category');
	const slice = plistXml.slice(dictStart, dictEnd);
	const reasonsMatch = slice.match(
		/<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/
	);
	assert.ok(reasonsMatch, 'Expected NSPrivacyAccessedAPITypeReasons array');
	return [...reasonsMatch[1].matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
}

test('App and Share Extension PrivacyInfo.xcprivacy declare CA92.1 and 1C8F.1 for shared App Group UserDefaults', () => {
	const appPlist = readFileSync(join(here, 'JPEGXL', 'PrivacyInfo.xcprivacy'), 'utf8');
	const extPlist = readFileSync(join(here, 'JPEGXLShareExtension', 'PrivacyInfo.xcprivacy'), 'utf8');

	const appReasons = extractUserDefaultsReasons(appPlist);
	const extReasons = extractUserDefaultsReasons(extPlist);

	assert.deepEqual(new Set(appReasons), new Set(['CA92.1', '1C8F.1']));
	assert.deepEqual(new Set(extReasons), new Set(['CA92.1', '1C8F.1']));
	assert.match(appPlist, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
	assert.match(extPlist, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
});

test('encoder.mjs cropPixels rejects truncated, empty, and non-positive dimension buffers cleanly', () => {
	const validSpec = { angle: 0, cx: 0, cy: 0, hw: 0.4, hh: 0.4 };
	const tiltedSpec = { angle: 12, cx: 0.05, cy: -0.05, hw: 0.3, hh: 0.3 };

	// Truncated 8-bit buffer (needs 16 * 16 * 4 = 1024 elements, given 64)
	assert.throws(
		() => cropPixels({ width: 16, height: 16, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	// Truncated 16-bit buffer under rotated crop
	assert.throws(
		() => cropPixels({ width: 16, height: 16, data: new Uint16Array(100) }, tiltedSpec),
		/Invalid source pixel buffer for crop\./
	);
	// Zero or negative dimensions
	assert.throws(
		() => cropPixels({ width: 0, height: 16, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	assert.throws(
		() => cropPixels({ width: 16, height: -4, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	// Missing buffer
	assert.throws(() => cropPixels({ width: 8, height: 8, data: null }, validSpec), /Invalid source pixel buffer for crop\./);

	// Valid 8-bit and 16-bit buffers continue to crop accurately
	const ok8 = cropPixels({ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4).fill(200) }, validSpec);
	assert.equal(ok8.width, 6);
	assert.equal(ok8.height, 6);
	assert.equal(ok8.data.length, 6 * 6 * 4);

	const ok16 = cropPixels({ width: 8, height: 8, data: new Uint16Array(8 * 8 * 4).fill(50000) }, tiltedSpec);
	assert.ok(ok16.width >= 1 && ok16.height >= 1);
	assert.equal(ok16.data.length, ok16.width * ok16.height * 4);
});

test('trim.html honors prefers-contrast: more in light and dark mode and prefers-reduced-motion: reduce', () => {
	const trimHtml = readFileSync(join(here, 'JPEGXL', 'EngineWeb', 'trim.html'), 'utf8');
	assert.match(trimHtml, /@media\s*\(\s*prefers-contrast\s*:\s*more\s*\)/);
	assert.match(trimHtml, /@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*and\s*\(\s*prefers-contrast\s*:\s*more\s*\)/);
	assert.match(trimHtml, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/);
});

test('Swift UI and Engine sources maintain AX5 adaptive pickers, iPad Split View fallbacks, VoiceOver crop actions, and loopback rebind safety', () => {
	const convertSheet = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertSheet.swift'), 'utf8');
	assert.match(convertSheet, /struct\s+JXLAdaptiveSegmentedPickerStyle:\s+ViewModifier/);
	assert.match(convertSheet, /dynamicTypeSize\.isAccessibilitySize/);

	for (const screen of [
		'JXLLibraryScreen.swift',
		'JXLAnimationMakerScreen.swift',
		'JXLGlitchScreen.swift',
		'JXLSceneScreen.swift',
	]) {
		const text = readFileSync(join(here, 'JPEGXL', 'UI', screen), 'utf8');
		assert.match(
			text,
			/containerWidth\s*>=\s*680\s*&&\s*!dynamicTypeSize\.isAccessibilitySize/,
			`${screen} must fall back to compact layout in narrow iPad Split View / Slide Over and AX Dynamic Type`
		);
	}

	const cropSheet = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLCropSheet.swift'), 'utf8');
	assert.match(cropSheet, /\.accessibilityAction\(named:\s*"Pan left"\)/);
	assert.match(cropSheet, /\.accessibilityAction\(named:\s*"Pan right"\)/);
	assert.match(cropSheet, /\.accessibilityAction\(named:\s*"Shrink corner"\)/);
	assert.match(cropSheet, /\.accessibilityAction\(named:\s*"Expand corner"\)/);

	const shareVC = readFileSync(join(here, 'JPEGXLShareExtension', 'ShareViewController.swift'), 'utf8');
	assert.match(shareVC, /doneButton\.heightAnchor\.constraint\(greaterThanOrEqualToConstant:\s*44\)/);
	assert.match(shareVC, /registerForTraitChanges/);
	assert.doesNotMatch(shareVC, /UIApplication\.shared/, 'ShareExtension must remain APPLICATION_EXTENSION_API_ONLY clean');

	assert.equal(existsSync(join(here, 'JPEGXL', 'Engine', 'JXLLoopbackServer.swift')), false, 'JXLLoopbackServer.swift must be deleted');
	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.doesNotMatch(projectYml, /NSAllowsLocalNetworking|NSAppTransportSecurity/);

	const scheme = readFileSync(join(here, 'JPEGXL', 'Engine', 'JXLSchemeHandler.swift'), 'utf8');
	assert.match(scheme, /static let urlScheme = "jxl-app"/);
	assert.match(scheme, /statusCode = 206/);
	assert.match(scheme, /Content-Range/);
	assert.match(scheme, /hasPrefix\(prefix\)/, 'purgeJobInputsLocked must sweep <jobId>.* sibling buffers');
	assert.doesNotMatch(scheme, /Darwin\.socket|Darwin\.bind|Darwin\.listen|127\.0\.0\.1/);

	const engine = readFileSync(join(here, 'JPEGXL', 'Engine', 'JXLEngine.swift'), 'utf8');
	assert.match(engine, /setURLSchemeHandler\(schemeHandler, forURLScheme: JXLSchemeHandler\.urlScheme\)/);
	const makerScreen = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift'), 'utf8');
	assert.match(makerScreen, /setURLSchemeHandler\(session\.schemeHandler, forURLScheme: JXLSchemeHandler\.urlScheme\)/);
});
