import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const readSwift = (...parts) => readFileSync(join(here, ...parts), 'utf8');

test('Item 1: Convert, Large Photo, Animated, Scene, Glitch, and Feedback share JXLBottomActionBarModifier with 20/10/12 insets and safe-area animation', () => {
	const convertSheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');
	const largeSheet = readSwift('JPEGXL', 'UI', 'JXLLargePhotoSheet.swift');
	const animScreen = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');
	const sceneScreen = readSwift('JPEGXL', 'UI', 'JXLSceneScreen.swift');
	const glitchScreen = readSwift('JPEGXL', 'UI', 'JXLGlitchScreen.swift');
	const feedback = readSwift('JPEGXL', 'UI', 'JXLFeedback.swift');

	assert.match(convertSheet, /public enum JXLActionBarMetrics/);
	assert.match(convertSheet, /public static let horizontalInset: CGFloat = 20\b/);
	assert.match(convertSheet, /public static let topInset: CGFloat = 10\b/);
	assert.match(convertSheet, /public static let bottomInset: CGFloat = 12\b/);
	assert.match(convertSheet, /struct JXLBottomActionBarModifier<BarContent: View>: ViewModifier/);
	assert.match(convertSheet, /\.safeAreaBar\(edge: \.bottom, spacing: 0\)/);
	assert.match(convertSheet, /geo\.safeAreaInsets\.bottom/);

	assert.match(convertSheet, /\.jxlBottomActionBar\(maxWidth: 560\)/);
	assert.match(largeSheet, /\.jxlBottomActionBar\(maxWidth: 560\)/);
	assert.equal((animScreen.match(/\.jxlBottomActionBar/g) || []).length, 2);
	assert.equal((sceneScreen.match(/\.jxlBottomActionBar/g) || []).length, 4);
	assert.equal((glitchScreen.match(/\.jxlBottomActionBar/g) || []).length, 2);
	assert.equal((feedback.match(/\.jxlBottomActionBar/g) || []).length, 1);

	for (const [name, src] of [
		['JXLAnimationMakerScreen.swift', animScreen],
		['JXLSceneScreen.swift', sceneScreen],
		['JXLGlitchScreen.swift', glitchScreen],
		['JXLFeedback.swift', feedback],
		['JXLLargePhotoSheet.swift', largeSheet],
	]) {
		assert.doesNotMatch(src, /\.safeAreaInset\(edge: \.bottom\)/, `${name} must not use legacy .safeAreaInset(edge: .bottom)`);
		assert.doesNotMatch(src, /\.safeAreaBar\(edge: \.bottom/, `${name} must route bottom bars through .jxlBottomActionBar`);
	}
});

test('Item 2: Photos button labels enforce single-line non-hyphenating layout across Scene, Animated, Glitch, and Library', () => {
	const sceneScreen = readSwift('JPEGXL', 'UI', 'JXLSceneScreen.swift');
	const animScreen = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');
	const glitchScreen = readSwift('JPEGXL', 'UI', 'JXLGlitchScreen.swift');
	const libScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');

	assert.match(
		sceneScreen,
		/Text\(savedToPhotos \? "Saved" : "Photos"\)[\s\S]{0,160}?\.lineLimit\(1\)[\s\S]{0,120}?\.minimumScaleFactor\(0\.85\)[\s\S]{0,120}?\.fixedSize\(horizontal: true, vertical: false\)/
	);
	assert.match(sceneScreen, /\.accessibilityIdentifier\("jxl-scene-planet-photos"\)/);
	assert.match(
		animScreen,
		/Label\(makerVM\.savedToPhotos \? "Saved" : "Photos",[\s\S]{0,220}?\.lineLimit\(1\)[\s\S]{0,120}?\.minimumScaleFactor\(0\.85\)[\s\S]{0,120}?\.fixedSize\(horizontal: true, vertical: false\)/
	);
	assert.match(
		glitchScreen,
		/Label\(glitchVM\.savedToPhotos \? "Saved" : "Save to Photos",[\s\S]{0,260}?\.lineLimit\(1\)[\s\S]{0,120}?\.minimumScaleFactor\(0\.85\)/
	);
	assert.match(
		libScreen,
		/Label\("Choose Photos", systemImage: "photo\.on\.rectangle"\)[\s\S]{0,140}?\.lineLimit\(dynamicTypeSize\.isAccessibilitySize \? 2 : 1\)[\s\S]{0,80}?\.minimumScaleFactor\(0\.85\)/
	);
});

test('Item 3: iPad empty-library home screen anchors Advanced at an invariant top offset without collapsing top Spacer jump', () => {
	const libScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const emptySection = libScreen.slice(libScreen.indexOf('struct JXLEmptyLibrary'));

	assert.match(libScreen, /public static func regularTopOffset\(effectiveAvailableHeight: CGFloat\) -> CGFloat/);
	assert.doesNotMatch(emptySection, /!showingAdvanced\s*&&\s*effectiveAvailableHeight/);
	assert.match(emptySection, /\.padding\(\.top, stageTopOffset\)/);
});

test('Item 4: Every sheet view and picker sheet sets explicit presentationDetents, presentationSizing, and solid presentationBackground', () => {
	const sheetChecks = [
		['JXLConvertSheet.swift', 2],
		['JXLLargePhotoSheet.swift', 1],
		['JXLConverterAboutSheet.swift', 2],
		['JXLFeedback.swift', 1],
		['JXLItemDetailsSheet.swift', 1],
		['JXLPhotoScreen.swift', 1],
		['JXLRootView.swift', 2],
		['JXLAnimationMakerScreen.swift', 2],
		['JXLPanoramaCameraSheet.swift', 1],
		['JXLSceneScreen.swift', 4],
		['JXLGlitchScreen.swift', 1],
	];

	let totalDetents = 0;
	let totalSizing = 0;
	let totalBackgrounds = 0;
	for (const [file, expected] of sheetChecks) {
		const src = readSwift('JPEGXL', 'UI', file);
		const detents = (src.match(/\.presentationDetents\(/g) || []).length;
		const sizing = (src.match(/\.presentationSizing\(/g) || []).length;
		const backgrounds = (src.match(/\.presentationBackground\(/g) || []).length;
		assert.equal(detents, expected, `${file} presentationDetents count`);
		assert.equal(sizing, expected, `${file} presentationSizing count`);
		assert.equal(backgrounds, expected, `${file} presentationBackground count`);
		totalDetents += detents;
		totalSizing += sizing;
		totalBackgrounds += backgrounds;
	}
	assert.equal(totalDetents, 18);
	assert.equal(totalSizing, 18);
	assert.equal(totalBackgrounds, 18);
});

test('Item 5 & 6: Dark Library thumbnails apply alpha contrast matte, border framing, and viewer fallback, and Share Extension stops spinner on missing App Group', () => {
	const libModel = readSwift('JPEGXL', 'UI', 'LibraryModel.swift');
	const libScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const listScreen = readSwift('JPEGXL', 'UI', 'JXLResultsListView.swift');
	const shareVC = readSwift('JPEGXLShareExtension', 'ShareViewController.swift');

	assert.match(libModel, /static func normalizeThumbnailForContrast\(_ cgImage: CGImage\) -> CGImage/);
	assert.match(libModel, /private func loadViewerFallback\(/);
	assert.match(libModel, /JXLMediaViewerLoader\.load\(atPath: resolvedPath\)/);
	assert.match(libScreen, /JXLThumbnails\.borderColor\(increasedContrast:/);
	assert.match(listScreen, /JXLThumbnails\.borderColor\(increasedContrast:/);

	assert.match(
		shareVC,
		/guard JXLSharedContainer\.shared\.isSharedWithAppGroup else \{\s*finishedStaging = true\s*activityIndicator\.stopAnimating\(\)\s*updateActionButtonState\(\)/
	);
});
