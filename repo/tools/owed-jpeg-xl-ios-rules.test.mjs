// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || resolve(here, '..'));

const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');

function walkFiles(dir, predicate = () => true) {
	if (!existsSync(dir)) return [];
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, predicate));
		else if (entry.isFile() && predicate(full, entry.name)) out.push(full);
	}
	return out.sort();
}

function extractBraceBlock(source, anchor) {
	const idx = typeof anchor === 'string' ? source.indexOf(anchor) : (anchor.exec(source)?.index ?? -1);
	assert.ok(idx >= 0, `Missing anchor ${String(anchor)}`);
	const open = source.indexOf('{', idx);
	assert.ok(open >= 0, `Missing opening brace after ${String(anchor)}`);
	let depth = 0;
	for (let i = open; i < source.length; i++) {
		const ch = source[i], next = source[i + 1];
		if (ch === '/' && next === '/') {
			const nl = source.indexOf('\n', i + 2);
			i = nl < 0 ? source.length : nl;
			continue;
		}
		if (ch === '/' && next === '*') {
			const end = source.indexOf('*/', i + 2);
			i = end < 0 ? source.length : end + 1;
			continue;
		}
		if (ch === '"') {
			if (source.slice(i, i + 3) === '"""') {
				const end = source.indexOf('"""', i + 3);
				i = end < 0 ? source.length : end + 2;
				continue;
			}
			for (i++; i < source.length && source[i] !== '"'; i++) {
				if (source[i] === '\\') i++;
			}
			continue;
		}
		if (ch === '{') depth++;
		else if (ch === '}' && --depth === 0) return source.slice(idx, i + 1);
	}
	assert.fail(`Unbalanced braces for ${String(anchor)}`);
}

test('JPEG XL for iOS asks least Photos access first and keeps its whole auto-convert and delete-originals feature', () => {
	const photosService = readRepo('ios-jpegxl/JPEGXL/IO/JXLPhotosService.swift');
	const pickerFn = extractBraceBlock(photosService, 'public static func makeFullQualityPickerConfiguration');
	assert.match(pickerFn, /PHPickerConfiguration\(photoLibrary:\s*\.shared\(\)\)/);
	assert.match(pickerFn, /preferredAssetRepresentationMode\s*=\s*\.current/);
	assert.doesNotMatch(pickerFn, /requestAuthorization|askStatus/);

	assert.match(photosService, /readStatus\(\.addOnly\)/);
	assert.match(photosService, /await\s+askStatus\(\.addOnly\)/);

	const vmSource = readRepo('ios-jpegxl/JPEGXL/UI/PlaceholderViewModels.swift');
	const setConvertFn = extractBraceBlock(vmSource, 'public func setConvertNewPictures');
	assert.match(setConvertFn, /handleConvertNewPicturesChanged\(isEnabled:\s*enabled\)/);

	const autoConverter = readRepo('ios-jpegxl/JPEGXL/Auto/JXLAutoPhotoConverter.swift');
	const handleChanged = extractBraceBlock(autoConverter, 'public func handleConvertNewPicturesChanged');
	assert.match(handleChanged, /if\s+isEnabled\s*\{\s*let\s+status\s*=\s*await\s+ensureAuthorizationIfNeeded\(\)/);
	const ensureAuth = extractBraceBlock(autoConverter, 'private func ensureAuthorizationIfNeeded()');
	assert.match(ensureAuth, /requestReadWriteAuthorization\(\)/);
	assert.match(autoConverter, /public\s+func\s+enqueueNewPicturesIfEnabled\(/);
	assert.match(autoConverter, /public\s+func\s+offerPendingDeletionIfEligible\(/);
});

test('JPEG XL for iOS auto-converts new pictures via three off-by-default switches with camera nested under saved images and never auto-enabled', () => {
	const prefs = readRepo('ios-jpegxl/JPEGXL/UI/JXLConverterPreferences.swift');
	assert.match(prefs, /convertNewPictures:\s*Bool\s*=\s*false/);
	assert.match(prefs, /includeCameraPhotos:\s*Bool\s*=\s*false/);
	assert.match(prefs, /deleteVerifiedOriginals:\s*Bool\s*=\s*false/);

	const loadFn = extractBraceBlock(prefs, 'public static func load(from defaults: UserDefaults)');
	assert.match(loadFn, /Keys\.convertNewPictures\)\s*as\?\s*Bool\)\s*\?\?\s*false/);
	assert.match(loadFn, /Keys\.includeCameraPhotos\)\s*as\?\s*Bool\)\s*\?\?\s*false/);
	assert.match(loadFn, /Keys\.deleteVerifiedOriginals\)\s*as\?\s*Bool\)\s*\?\?\s*false/);

	const vmSource = readRepo('ios-jpegxl/JPEGXL/UI/PlaceholderViewModels.swift');
	const setConvertFn = extractBraceBlock(vmSource, 'public func setConvertNewPictures');
	assert.doesNotMatch(setConvertFn, /includeCameraPhotos\s*=/);
	assert.doesNotMatch(setConvertFn, /setIncludeCameraPhotos\(/);

	const resetFn = extractBraceBlock(vmSource, 'public func resetToDefaults');
	assert.match(resetFn, /convertNewPictures\s*=\s*false/);
	assert.match(resetFn, /includeCameraPhotos\s*=\s*false/);
	assert.match(resetFn, /deleteVerifiedOriginals\s*=\s*false/);

	const convertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	const autoBlock = extractBraceBlock(convertSheet, 'private var autoConvertControl: some View');
	assert.match(autoBlock, /Toggle\(\s*"Convert new pictures to JPEG XL"/);
	const cameraGuard = extractBraceBlock(autoBlock, 'if convertVM.convertNewPictures');
	assert.match(cameraGuard, /Toggle\(\s*"Include camera photos"/);

	const deleteBlock = extractBraceBlock(convertSheet, 'private var deleteVerifiedOriginalsControl: some View');
	assert.match(deleteBlock, /Toggle\(\s*"Delete originals after a verified conversion"/);

	const autoConverter = readRepo('ios-jpegxl/JPEGXL/Auto/JXLAutoPhotoConverter.swift');
	assert.match(autoConverter, /verifyConvertedOutput\(/);
});

test('JPEG XL for iOS implements all six minimo photo study decisions and keeps zero running total of space saved', () => {
	const photoScreen = readRepo('ios-jpegxl/JPEGXL/UI/JXLPhotoScreen.swift');
	assert.match(photoScreen, /@State\s+private\s+var\s+showingOriginalComparison\s*=\s*false/);
	assert.match(photoScreen, /if\s+canCompareWithOriginal/);
	assert.match(photoScreen, /showingOriginalComparison\.toggle\(\)/);
	assert.doesNotMatch(photoScreen, /\bSlider\s*\(/);

	const libraryScreen = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	const readingPos = libraryScreen.indexOf('if convertVM.readingCount > 0');
	assert.ok(readingPos >= 0, 'Missing readingCount banner in JXLLibraryScreen');
	const readingSlice = libraryScreen.slice(readingPos, readingPos + 1800);
	assert.match(readingSlice, /showingSettings\s*=\s*true/);
	assert.match(readingSlice, /"jxl-reading-settings"/);

	const vmSource = readRepo('ios-jpegxl/JPEGXL/UI/PlaceholderViewModels.swift');
	assert.match(vmSource, /let\s+liveOpts\s*=\s*self\.currentOptions\(\)/);

	const prefs = readRepo('ios-jpegxl/JPEGXL/UI/JXLConverterPreferences.swift');
	assert.match(prefs, /keepScreenAwake:\s*Bool\s*=\s*false/);
	assert.match(prefs, /Keys\.keepScreenAwake\)\s*as\?\s*Bool\)\s*\?\?\s*false/);
	const convertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	const keepAwakeBlock = extractBraceBlock(convertSheet, 'private var keepScreenAwakeControl: some View');
	assert.match(keepAwakeBlock, /Toggle\(\s*"Keep screen awake"/);
	const awakePolicy = extractBraceBlock(vmSource, 'public enum JXLScreenAwakePolicy');
	assert.match(awakePolicy, /largeImportPhotoThreshold\s*=\s*5/);
	assert.match(awakePolicy, /highEffortThreshold\s*=\s*7/);
	assert.match(awakePolicy, /largeBatchPhotoThreshold\s*=\s*20/);
	assert.match(vmSource, /isIdleTimerDisabled/);

	const queueSource = readRepo('ios-jpegxl/JPEGXL/Queue/JXLConversionQueue.swift');
	const unsavedProp = extractBraceBlock(queueSource, 'public var unsavedCompletedCount: Int');
	assert.match(unsavedProp, /!\$0\.isSavedOrExported/);
	const warningFn = extractBraceBlock(queueSource, 'public static func unsavedClearWarningMessage');
	assert.match(warningFn, /haven\\u\{2019\}t been saved to Photos or Files\.|haven’t been saved to Photos or Files\./);
	assert.match(libraryScreen, /unsavedClearWarningMessage/);

	const holdPolicy = extractBraceBlock(queueSource, 'public enum JXLHoldToStopPolicy');
	assert.match(holdPolicy, /largeBatchThreshold:\s*Int\s*=\s*20/);
	assert.match(holdPolicy, /holdDuration:\s*TimeInterval\s*=\s*0\.85/);
	assert.match(holdPolicy, /batchPhotoCount\s*>\s*largeBatchThreshold/);
	const rootView = readRepo('ios-jpegxl/JPEGXL/UI/JXLRootView.swift');
	assert.match(rootView, /JXLHoldToStopPolicy\.isComplete\(/);

	const allSwift = walkFiles(join(repoRoot, 'ios-jpegxl/JPEGXL'), (_, name) => name.endsWith('.swift'));
	assert.ok(allSwift.length > 0);
	for (const file of allSwift) {
		const src = readFileSync(file, 'utf8');
		assert.doesNotMatch(
			src,
			/\b(?:lifetimeBytesSaved|cumulativeBytesSaved|totalLifetimeSpaceSaved|lifetimeSpaceSaved|allTimeBytesSaved)\b/i,
			`${file} must not track a running lifetime total of space saved`,
		);
	}
	assert.doesNotMatch(prefs, /BytesSaved|SpaceSaved|totalSaved/i);
});

test('JPEG XL for iOS provides an off-by-default tucked-away settings switch that files saved JPEG XL photos into a JPEG XL album', () => {
	const album = readRepo('ios-jpegxl/JPEGXL/IO/JXLPhotosAlbum.swift');
	const albumEnum = extractBraceBlock(album, 'public enum JXLPhotosAlbum');
	assert.match(albumEnum, /public\s+static\s+let\s+title\s*=\s*"JPEG XL"/);
	assert.match(albumEnum, /static\s+let\s+defaultsKey\s*=\s*"jxl\.photos\.fileIntoJPEGXLAlbum"/);
	const isOnFn = extractBraceBlock(albumEnum, 'public static func isOn');
	assert.match(isOnFn, /defaults\.bool\(forKey:\s*defaultsKey\)/);
	assert.doesNotMatch(album, /register\(defaults:/);
	const shouldFileFn = extractBraceBlock(albumEnum, 'public static func shouldFile');
	assert.match(shouldFileFn, /isOn\s*&&\s*isJPEGXL\s*&&\s*access\s*==\s*\.authorized/);
	assert.match(album, /PHAssetCollectionChangeRequest\.creationRequestForAssetCollection\(withTitle:\s*title\)/);

	const convertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	const settingsCard = extractBraceBlock(convertSheet, 'struct JXLConverterSettingsCard: View');
	assert.match(settingsCard, /\bjpegXLAlbumControl\b/);
	const albumControl = extractBraceBlock(convertSheet, 'private var jpegXLAlbumControl: some View');
	assert.match(albumControl, /Toggle\(\s*"JPEG XL album"/);

	const libraryScreen = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	const emptyLibrary = extractBraceBlock(libraryScreen, 'struct JXLEmptyLibrary: View');
	assert.doesNotMatch(emptyLibrary, /JPEG XL album|fileIntoJPEGXLAlbum/);
});

test('JPEG XL for iOS Share Extension shows Convert to JPEG XL, exact singular and plural staged messages, one Done button, and no Open button', () => {
	const shareVC = readRepo('ios-jpegxl/JPEGXLShareExtension/ShareViewController.swift');
	assert.match(shareVC, /titleLabel\.text\s*=\s*"Convert to JPEG XL"/);

	const addedFn = extractBraceBlock(shareVC, 'nonisolated static func addedMessage');
	assert.match(addedFn, /count\s*==\s*1\s*\?\s*"Added 1 photo"\s*:\s*"Added \\\(count\) photos"/);
	assert.match(addedFn, /count\s*==\s*1\s*\?\s*"It"\s*:\s*"They"/);
	assert.match(addedFn, /will convert the next time you open the app\./);

	const buttonFn = extractBraceBlock(shareVC, 'private func updateActionButtonState()');
	assert.match(buttonFn, /finishedStaging\s*\?\s*"Done"\s*:\s*"Cancel"/);

	assert.doesNotMatch(shareVC, /"Open(?:\s+App|\s+JPEG XL)?"/);
	assert.doesNotMatch(shareVC, /extensionContext\?\.open\s*\(|UIApplication\.shared/);
});

test('JPEG XL for iOS start screen omits Smaller photos title and caption while keeping full-width Choose Photos, Open Files, and website link', () => {
	const libraryScreen = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	const emptyLibrary = extractBraceBlock(libraryScreen, 'struct JXLEmptyLibrary: View');

	assert.doesNotMatch(emptyLibrary, /Smaller photos?/i);
	assert.doesNotMatch(emptyLibrary, /Convert your photos|Save storage space|without losing quality/i);

	const intakeBlock = extractBraceBlock(emptyLibrary, 'private var intakeButtons: some View');
	assert.match(intakeBlock, /Label\("Choose Photos",\s*systemImage:\s*"photo\.on\.rectangle"\)[\s\S]*?\.frame\(maxWidth:\s*\.infinity\)/);
	assert.match(intakeBlock, /Label\("Open Files",\s*systemImage:\s*"folder"\)[\s\S]*?\.frame\(maxWidth:\s*\.infinity\)/);

	assert.match(emptyLibrary, /\.frame\(maxWidth:\s*stageMaxWidth\)/);
	assert.match(emptyLibrary, /JXLWebsiteLink\(verticalPadding:\s*12\)\s*\.frame\(maxWidth:\s*stageMaxWidth\)/);
});

test('JPEG XL for iOS Exact choice detail reads only Lossless, no pixels changed. JPEG files restore exactly.', () => {
	const libraryModel = readRepo('ios-jpegxl/JPEGXL/UI/LibraryModel.swift');
	const modeEnum = extractBraceBlock(libraryModel, 'enum JXLConvertMode');
	const detailBlock = extractBraceBlock(modeEnum, 'var detail: String');
	const exactMatch = /case\s+\.exact:\s*return\s+"([^"]*)"/.exec(detailBlock);
	assert.ok(exactMatch, 'Missing .exact detail string in JXLConvertMode');
	assert.equal(exactMatch[1], 'Lossless, no pixels changed. JPEG files restore exactly.');
});

test('JPEG XL for iOS parks the JPEG XL camera and immediately prompts in one system popup on next app open to delete verified originals', () => {
	const rootView = readRepo('ios-jpegxl/JPEGXL/UI/JXLRootView.swift');
	const sectionEnum = extractBraceBlock(rootView, 'enum JXLSection');
	assert.doesNotMatch(sectionEnum, /\bcase\s+camera\b/i);
	assert.doesNotMatch(rootView, /Tab\("Camera"/i);

	const appSource = readRepo('ios-jpegxl/JPEGXL/JPEGXLApp.swift');
	assert.match(appSource, /await\s+JXLAutoPhotoConverter\.shared\.onAppDidBecomeActive\(\)/);

	const autoConverter = readRepo('ios-jpegxl/JPEGXL/Auto/JXLAutoPhotoConverter.swift');
	const activeFn = extractBraceBlock(autoConverter, 'public func onAppDidBecomeActive()');
	const offerPos = activeFn.indexOf('await offerPendingDeletionIfEligible()');
	const enqueuePos = activeFn.indexOf('enqueueNewPicturesIfEnabled');
	assert.ok(offerPos > 0 && enqueuePos > offerPos, 'onAppDidBecomeActive must immediately offer pending verified original deletion upon app open');

	assert.match(autoConverter, /PHAssetChangeRequest\.deleteAssets\(assets\)/);
	const offerFn = extractBraceBlock(autoConverter, 'public func offerPendingDeletionIfEligible()');
	assert.doesNotMatch(offerFn, /UIAlertController|\.confirmationDialog\(/);
});

test('JPEG XL for iOS orders iPhone tabs Library, Animated, Scene, Glitch and upgrades Scene into a full panorama creator', () => {
	const rootView = readRepo('ios-jpegxl/JPEGXL/UI/JXLRootView.swift');
	const sectionEnum = extractBraceBlock(rootView, 'enum JXLSection');
	const sectionCases = [...sectionEnum.matchAll(/^\s*case\s+([A-Za-z0-9_]+)/gm)].map(m => m[1]);
	assert.deepEqual(sectionCases, ['library', 'animated', 'scene', 'glitch']);

	const tabTitles = [...rootView.matchAll(/Tab\("([^"]+)",\s*systemImage:/g)].map(m => m[1]);
	assert.deepEqual(tabTitles, ['Library', 'Animated', 'Scene', 'Glitch']);

	const sceneScreen = readRepo('ios-jpegxl/JPEGXL/UI/JXLSceneScreen.swift');
	const stitcher = readRepo('ios-jpegxl/JPEGXL/UI/JXLPanoramaStitcher.swift');
	const cameraSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLPanoramaCameraSheet.swift');
	assert.match(sceneScreen, /JXLPanoramaCameraSheet/);
	assert.match(sceneScreen, /Little Planet|littlePlanet/i);
	assert.match(stitcher, /stitch/i);
	assert.match(cameraSheet, /struct\s+JXLPanoramaCameraSheet:\s*View/);
});

test('JPEG XL for iOS locks JPEGXLAppIcon.icon to the chosen light and dark Liquid Glass tile', () => {
	const iconJsonRaw = readRepo('ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/icon.json');
	const icon = JSON.parse(iconJsonRaw);

	assert.deepEqual(icon.fill, {
		'linear-gradient': [
			'srgb:0.94118,0.95686,0.97255,1.00000',
			'srgb:0.83529,0.87451,0.91373,1.00000',
		],
	});
	assert.deepEqual(icon['fill-specializations'], [
		{
			appearance: 'dark',
			value: {
				'linear-gradient': [
					'srgb:0.07843,0.09412,0.12157,1.00000',
					'srgb:0.00000,0.00000,0.00000,1.00000',
				],
			},
		},
	]);

	assert.equal(Array.isArray(icon.groups), true);
	const frontGroup = icon.groups.find(g => g.name === 'Front');
	const dotGroup = icon.groups.find(g => g.name === 'Dot');
	assert.ok(frontGroup && dotGroup, 'Missing Front or Dot group in JPEGXLAppIcon.icon/icon.json');

	assert.equal(frontGroup.specular, true);
	assert.deepEqual(frontGroup.translucency, {enabled: true, value: 0.5});
	assert.equal(frontGroup.layers?.[0]?.['image-name'], '02_JXL_Letters.svg');
	assert.equal(frontGroup.layers?.[0]?.opacity, 0.82);
	assert.equal(frontGroup.layers?.[0]?.glass, true);

	assert.equal(dotGroup.specular, true);
	assert.equal(dotGroup.layers?.[0]?.['image-name'], '01_Dot.svg');
	assert.equal(dotGroup.layers?.[0]?.fill?.solid, 'srgb:0.07059,0.64706,0.58039,1.00000');
	assert.equal(dotGroup.layers?.[0]?.glass, true);

	assert.equal(existsSync(join(repoRoot, 'ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/02_JXL_Letters.svg')), true);
	assert.equal(existsSync(join(repoRoot, 'ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/01_Dot.svg')), true);

	const projectYml = readRepo('ios-jpegxl/project.yml');
	assert.match(projectYml, /ASSETCATALOG_COMPILER_APPICON_NAME:\s*JPEGXLAppIcon/);

	const stageJxl = readRepo('ios-jpegxl/stage-jxl.mjs');
	assert.doesNotMatch(stageJxl, /writeFileSync\([^)]*JPEGXLAppIcon\.icon/);
});
