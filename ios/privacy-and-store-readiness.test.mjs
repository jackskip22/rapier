// SPDX-License-Identifier: MIT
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

function extractCategoryReasons(plistXml, category) {
	const needle = `<string>${category}</string>`;
	const categoryIdx = plistXml.indexOf(needle);
	if (categoryIdx < 0) return null;
	const dictStart = plistXml.lastIndexOf('<dict>', categoryIdx);
	const dictEnd = plistXml.indexOf('</dict>', categoryIdx);
	assert.ok(dictStart >= 0 && dictEnd > categoryIdx, `Expected enclosing <dict> for ${category}`);
	const slice = plistXml.slice(dictStart, dictEnd);
	const reasonsMatch = slice.match(
		/<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>/
	);
	assert.ok(reasonsMatch, `Expected NSPrivacyAccessedAPITypeReasons array for ${category}`);
	return [...reasonsMatch[1].matchAll(/<string>([^<]+)<\/string>/g)].map((m) => m[1]);
}

test('App and Share Extension PrivacyInfo.xcprivacy declare exact required-reason APIs including SystemBootTime on app target', () => {
	const appPlist = readFileSync(join(here, 'JPEGXL', 'PrivacyInfo.xcprivacy'), 'utf8');
	const extPlist = readFileSync(join(here, 'JPEGXLShareExtension', 'PrivacyInfo.xcprivacy'), 'utf8');

	const appReasons = extractUserDefaultsReasons(appPlist);
	const extReasons = extractUserDefaultsReasons(extPlist);

	assert.deepEqual(new Set(appReasons), new Set(['CA92.1', '1C8F.1']));
	assert.deepEqual(new Set(extReasons), new Set(['CA92.1', '1C8F.1']));
	assert.deepEqual(new Set(extractCategoryReasons(appPlist, 'NSPrivacyAccessedAPICategoryFileTimestamp')), new Set(['C617.1', '3B52.1']));
	assert.deepEqual(new Set(extractCategoryReasons(appPlist, 'NSPrivacyAccessedAPICategoryDiskSpace')), new Set(['E174.1']));
	assert.deepEqual(new Set(extractCategoryReasons(appPlist, 'NSPrivacyAccessedAPICategorySystemBootTime')), new Set(['35F9.1']));
	assert.equal(extractCategoryReasons(extPlist, 'NSPrivacyAccessedAPICategorySystemBootTime'), null);
	assert.match(appPlist, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
	assert.match(extPlist, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
});

test('project.yml Info.plist declares Files usage string, clean UILaunchScreen, document roles, pointer support, and Share Extension export compliance', () => {
	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	for (const key of [
		'NSPhotoLibraryUsageDescription',
		'NSPhotoLibraryAddUsageDescription',
		'NSCameraUsageDescription',
		'NSDocumentsFolderUsageDescription',
	]) {
		const match = new RegExp(`^\\s*${key}:\\s*"([^"]+)"`, 'm').exec(projectYml);
		assert.ok(match && match[1].trim().length > 15, `${key} must be a non-empty plain English sentence`);
		assert.equal(match[1].includes(';'), false, `${key} must not contain semicolons`);
	}
	assert.match(projectYml, /^\s*UILaunchScreen:\s*\{\}/m);
	assert.doesNotMatch(projectYml, /UIColorName:\s*""/);
	assert.doesNotMatch(projectYml, /UIImageName:\s*""/);
	assert.match(projectYml, /^\s*UIApplicationSupportsIndirectInputEvents:\s*true\b/m);
	assert.equal((projectYml.match(/^\s*ITSAppUsesNonExemptEncryption:\s*false\b/gm) || []).length, 2, 'Both JPEGXL and JPEGXLShareExtension must declare ITSAppUsesNonExemptEncryption: false');
	const docBlock = /CFBundleDocumentTypes:([\s\S]*?)dependencies:/.exec(projectYml);
	assert.ok(docBlock, 'Expected CFBundleDocumentTypes block in project.yml');
	assert.equal((docBlock[1].match(/CFBundleTypeName:/g) || []).length, 2);
	assert.equal((docBlock[1].match(/CFBundleTypeRole:\s*Editor\b/g) || []).length, 2);
});

test('encoder.mjs cropPixels rejects truncated, empty, and non-positive dimension buffers cleanly', () => {
	const validSpec = { angle: 0, cx: 0, cy: 0, hw: 0.4, hh: 0.4 };
	const tiltedSpec = { angle: 12, cx: 0.05, cy: -0.05, hw: 0.3, hh: 0.3 };

	assert.throws(
		() => cropPixels({ width: 16, height: 16, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	assert.throws(
		() => cropPixels({ width: 16, height: 16, data: new Uint16Array(100) }, tiltedSpec),
		/Invalid source pixel buffer for crop\./
	);
	assert.throws(
		() => cropPixels({ width: 0, height: 16, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	assert.throws(
		() => cropPixels({ width: 16, height: -4, data: new Uint8Array(64) }, validSpec),
		/Invalid source pixel buffer for crop\./
	);
	assert.throws(() => cropPixels({ width: 8, height: 8, data: null }, validSpec), /Invalid source pixel buffer for crop\./);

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


test('REVIEW-NOTES.md documents account-free first launch, Exact and Smaller modes, all four tabs, Share Extension, Shortcuts, and local execution without semicolons', () => {
	const notesPath = join(here, 'REVIEW-NOTES.md');
	assert.equal(existsSync(notesPath), true, 'Missing repo/ios-jpegxl/REVIEW-NOTES.md');
	const notes = readFileSync(notesPath, 'utf8');
	assert.equal(notes.includes(';'), false, 'REVIEW-NOTES.md must contain no semicolons');
	const britishWords = /\b(colour|colours|grey|greyed|cancelled|cancelling|licence|licences)\b/i;
	assert.equal(britishWords.test(notes), false, 'REVIEW-NOTES.md must use American English');
	for (const required of ['First Launch', 'no account', 'Exact', 'Smaller', 'Advanced', 'Animated', 'Scene', 'Glitch', 'Convert to JPEG XL', 'Shortcuts']) {
		assert.match(notes, new RegExp(required, 'i'), `REVIEW-NOTES.md missing ${required}`);
	}
});

test('Home screen (JXLEmptyLibrary) keeps Exact and Smaller Liquid Glass tiles, collapsed Advanced disclosure, and dedicated iPhone and iPad layouts', () => {
	const lib = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLLibraryScreen.swift'), 'utf8');
	const sheet = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertSheet.swift'), 'utf8');

	assert.match(lib, /struct\s+JXLEmptyLibrary:\s+View/);
	assert.match(lib, /var\s+convertVM:\s+JXLConvertViewModel/);
	assert.match(lib, /ForEach\(JXLConvertMode\.allCases\)/, 'Home screen must present Exact and Smaller choices directly');
	assert.match(lib, /identifierPrefix:\s*"jxl-home-mode"/, 'Home screen mode tiles must use non-colliding jxl-home-mode identifiers');
	assert.match(lib, /\.accessibilityIdentifier\("jxl-home-advanced"\)/, 'Home screen must expose collapsed Advanced disclosure');
	assert.match(lib, /@State\s+private\s+var\s+showingAdvanced\s*=\s*false/, 'Home screen Advanced section must start collapsed');
	assert.match(lib, /if\s+showingAdvanced\s*\{[\s\S]*?JXLConverterSettingsCard\(/, 'Everything else must sit inside collapsed Advanced');
	assert.match(lib, /usesRegularHome/, 'Home screen must adapt layout between iPhone compact and iPad regular widths');
	assert.match(lib, /\.buttonStyle\(\.glassProminent\)/);
	assert.match(lib, /\.buttonStyle\(\.glass\)/);
	assert.doesNotMatch(lib, /photo\.stack/, 'Old placeholder wireframe stack icon must be removed from home screen');

	assert.match(sheet, /var\s+identifierPrefix:\s*String\s*=\s*"jxl"/);
	assert.match(sheet, /var\s+identifierPrefix:\s*String\s*=\s*"jxl-mode"/);
});

test('Photos purpose string names what the prompt is for, one scene, notes match Glitch', () => {
	const yml = readFileSync(join(here, 'project.yml'), 'utf8');
	const purpose = /^\s*NSPhotoLibraryUsageDescription:\s*"([^"]+)"/m.exec(yml)[1];
	assert.match(purpose, /new pictures/);
	assert.match(purpose, /album/);
	assert.match(yml, /UIApplicationSupportsMultipleScenes:\s*false/);
	assert.doesNotMatch(readFileSync(join(here, 'REVIEW-NOTES.md'), 'utf8'), /bitstream|seed controls/);
});

test('Apple Review compliance: Release builds strip launch-argument test hooks and REVIEW-NOTES matches named Quality and unified Licenses', () => {
	const app = readFileSync(join(here, 'JPEGXL', 'JPEGXLApp.swift'), 'utf8');
	const lib = readFileSync(join(here, 'JPEGXL', 'UI', 'LibraryModel.swift'), 'utf8');
	const root = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLRootView.swift'), 'utf8');
	const vm = readFileSync(join(here, 'JPEGXL', 'UI', 'JXLConvertViewModel.swift'), 'utf8');
	const notes = readFileSync(join(here, 'REVIEW-NOTES.md'), 'utf8');

	const shared = readFileSync(join(here, 'Shared', 'JXLSharedContainer.swift'), 'utf8');
	assert.match(app, /#if DEBUG[\s\S]*?JXLTestEnvironment\.current\.launch\.isConfigured[\s\S]*?#else\s+return false\s+#endif/);
	assert.match(shared, /#if DEBUG[\s\S]*?JXLTestLaunch\.environmentKey[\s\S]*?#else\s+public static var current: JXLTestEnvironment \{ \.live \}\s+#endif/);
	assert.match(root, /#if DEBUG[\s\S]*?JXLUITestLaunchSupport\.prepareLaunchPick[\s\S]*?#endif/);
	assert.match(vm, /#if DEBUG[\s\S]*?launch\.resetPreferences[\s\S]*?#endif/);
	assert.doesNotMatch(lib, /JXLSampleLibrary/);

	assert.match(notes, /\*\*Quality\*\* \(\*\*High\*\*, \*\*Very high\*\*, or \*\*Lossless\*\*\)/);
	assert.match(notes, /tap \*\*Licenses\*\*/);
	assert.doesNotMatch(notes, /Quality number|Open Source Licenses/);
});
