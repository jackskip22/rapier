// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function readSwift(...parts) {
	return readFileSync(join(here, ...parts), 'utf8');
}

test('Convert sheet, Home Advanced disclosure, and About sheet polish: 44pt Close, Exact mode lossy-sizing disable, and AX5-safe multi-sentence rows', () => {
	const convertSheet = readSwift('JPEGXL', 'UI', 'JXLConvertSheet.swift');
	const aboutSheet = readSwift('JPEGXL', 'UI', 'JXLConverterAboutSheet.swift');
	const libraryScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const placeholderVMs = readSwift('JPEGXL', 'UI', 'JXLConvertViewModel.swift');

	assert.match(convertSheet, /\.accessibilityIdentifier\("jxl-convert-close"\)/);
	assert.match(convertSheet, /\.keyboardShortcut\(\.cancelAction\)/);
	assert.match(convertSheet, /\.accessibilityLabel\("Close"\)/);

	const prefs = readSwift('JPEGXL', 'UI', 'JXLConverterPreferences.swift');
	assert.match(prefs, /public enum JXLQualityChoice:\s*Int/);
	assert.match(prefs, /case high = 90/);
	assert.match(prefs, /case veryHigh = 95/);
	assert.match(prefs, /case lossless = 100/);
	assert.match(convertSheet, /\.accessibilityIdentifier\("\\\(identifierPrefix\)-quality-picker"\)/);
	assert.doesNotMatch(convertSheet, /quality-slider/);
	assert.doesNotMatch(convertSheet, /Size limit and longer side apply to Smaller\./);
	assert.doesNotMatch(convertSheet, /Higher takes longer and saves a little more\./);
	assert.doesNotMatch(convertSheet, /Saved images and screenshots\./);
	assert.doesNotMatch(convertSheet, /exact-sizing-note/);

	assert.match(convertSheet, /private var isExactMode: Bool \{\s*convertVM\.mode == \.exact\s*\}/);
	assert.match(convertSheet, /if convertVM\.sizeLimitEnabled && !isExactMode/);
	assert.match(placeholderVMs, /if !exactLossless && sizeLimitEnabled/);
	assert.match(placeholderVMs, /if !exactLossless && longerSide != \.original/);

	assert.match(convertSheet, /if dynamicTypeSize\.isAccessibilitySize, !showingAdvanced, let summary = convertVM\.advancedSummary/);
	assert.match(libraryScreen, /if dynamicTypeSize\.isAccessibilitySize, !showingAdvanced, let summary = convertVM\.advancedSummary/);

	assert.equal((convertSheet.match(/\.accessibilityHidden\(true\)/g) || []).length >= 2, true);

	const harness = readSwift('JPEGXL', 'UI', 'JXLUITestHarness.swift');
	assert.doesNotMatch(harness, /Button\("SC"\)|jxl-uitest-run-selfcheck/);
	assert.match(convertSheet, /\.frame\(maxWidth:\s*560\)/);
	assert.match(libraryScreen, /public static let regularMaxColumnWidth: CGFloat = 520\b/);

	assert.doesNotMatch(aboutSheet, /LabeledContent\("Smaller"\)/);
	assert.doesNotMatch(aboutSheet, /LabeledContent\("Exact"\)/);
	assert.doesNotMatch(aboutSheet, /LabeledContent\("Size limit"\)/);
	assert.doesNotMatch(aboutSheet, /Section\("Quality"\)|Section\("Effort"\)|Section\("Advanced"\)/);
	assert.match(aboutSheet, /\.presentationDetents\(dynamicTypeSize\.isAccessibilitySize \? \[\.large\] : \[\.medium, \.large\]\)/);
	assert.match(aboutSheet, /Button\("Licenses"\)/);
	assert.match(aboutSheet, /\.navigationTitle\("Licenses"\)/);
	assert.doesNotMatch(aboutSheet, /Open Source Licenses|Mediabunny 1\.66\.5|Third-Party Notices/);
});

test('Library intake, live Paste Photos menu, multi-.jxl drop parity, Reading cancel, Hold-to-Stop hint, and VoiceOver hints', () => {
	const rootView = readSwift('JPEGXL', 'UI', 'JXLRootView.swift');
	const libraryScreen = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	const resultsListView = readSwift('JPEGXL', 'UI', 'JXLResultsListView.swift');
	const placeholderVMs = readSwift('JPEGXL', 'UI', 'JXLConvertViewModel.swift');

	assert.equal((rootView.match(/urls\.allSatisfy\(\{\s*\$0\.pathExtension\.lowercased\(\) == "jxl"\s*\}\)/g) || []).length, 2);
	assert.match(placeholderVMs, /No image found on the clipboard\./);

	assert.match(rootView, /Hold Stop to cancel/);
	assert.match(rootView, /JXLHoldToStopButton\(queue: queue, onShortTapBlocked: flashHoldHint\)/);

	assert.match(libraryScreen, /@State private var hasPasteboardImages = UIPasteboard\.general\.hasImages/);
	assert.match(libraryScreen, /UIPasteboard\.changedNotification/);
	assert.match(libraryScreen, /\.accessibilityIdentifier\("jxl-reading-stop"\)/);
	assert.match(placeholderVMs, /public func cancelActiveImports\(\)/);
	assert.doesNotMatch(libraryScreen, /stageDroppedProvider\(/);

	assert.match(libraryScreen, /static func itemAccessibilityHint\(for item: JXLQueueItem, defaultHint: String\) -> String/);
	assert.match(libraryScreen, /\.accessibilityLabel\("Crop \\\(item\.displayStem\)"\)/);
	assert.match(resultsListView, /JXLLibraryScreen\.itemAccessibilityHint\(for: item/);
	assert.match(resultsListView, /if item\.savedToPhotosAssetIdentifier == nil/);
});

test('Photo screen, standalone JXL viewer, animated replay policy, and wordless Crop sheet polish', () => {
	const photoScreen = readSwift('JPEGXL', 'UI', 'JXLPhotoScreen.swift');
	const animatedViewer = readSwift('JPEGXL', 'UI', 'JXLAnimatedHDRViewer.swift');
	const rootView = readSwift('JPEGXL', 'UI', 'JXLRootView.swift');
	const cropSheet = readSwift('JPEGXL', 'UI', 'JXLCropSheet.swift');
	const placeholderVMs = readSwift('JPEGXL', 'UI', 'JXLConvertViewModel.swift');

	assert.match(animatedViewer, /public enum JXLPlaybackPolicy/);
	assert.match(animatedViewer, /indexWhenStartingPlayback\(currentIndex: frameIndex, frameCount: frameCount\)/);
	assert.doesNotMatch(animatedViewer, /\.onTapGesture\s*\{\s*isPlaying\.toggle\(\)/);
	assert.doesNotMatch(animatedViewer, /chromeHidden:\s*true/);

	assert.match(photoScreen, /\.onTapGesture\(count: 2\)/);
	assert.match(photoScreen, /JXLLoupeAccessibilityActionsModifier\(loupeOn: loupeOn/);
	assert.match(photoScreen, /\.accessibilityIdentifier\("jxl-photo-failed-banner"\)/);
	assert.match(photoScreen, /\.accessibilityIdentifier\("jxl-photo-retry"\)/);
	assert.doesNotMatch(photoScreen, /Task\.sleep\(for: \.milliseconds\(220\)\)/);

	assert.doesNotMatch(rootView, /\.accessibilityLabel\("JPEG XL picture"\)/);
	assert.match(rootView, /\.accessibilityIdentifier\("jxl-viewer-save-photos"\)/);
	assert.match(placeholderVMs, /public func saveOpenedJXLToPhotos\(\) async -> Bool/);
	assert.match(placeholderVMs, /public func flushPendingExporterAfterViewerDismiss\(\)/);
	assert.doesNotMatch(placeholderVMs, /Task\.sleep\(for: \.milliseconds\(220\)\)/);

	assert.match(cropSheet, /\.dynamicTypeSize\(\.\.\.DynamicTypeSize\.xxLarge\)/);
	assert.match(cropSheet, /TapGesture\(count: 2\)/);
	assert.match(cropSheet, /\.accessibilityAction\(named: "Reset angle"\)/);
	assert.match(cropSheet, /\.accessibilityAction\(named: "Reset crop"\)/);
});

test('Animated, Glitch, Scene, Capture Panorama, and Share Extension interaction and accessibility polish', () => {
	const makerScreen = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift');
	const makerModel = readSwift('JPEGXL', 'UI', 'JXLAnimationMakerModel.swift');
	const glitchScreen = readSwift('JPEGXL', 'UI', 'JXLGlitchScreen.swift');
	const glitchModel = readSwift('JPEGXL', 'UI', 'JXLGlitchModel.swift');
	const sceneScreen = readSwift('JPEGXL', 'UI', 'JXLSceneScreen.swift');
	const sceneRenderer = readSwift('JPEGXL', 'UI', 'JXLSceneRenderer.swift');
	const cameraSheet = readSwift('JPEGXL', 'UI', 'JXLPanoramaCameraSheet.swift');
	const shareVC = readSwift('JPEGXLShareExtension', 'ShareViewController.swift');

	assert.match(makerScreen, /@FocusState private var focusedNumericField: NumericFocusField\?/);
	assert.match(makerScreen, /\.scrollDismissesKeyboard\(\.interactively\)/);
	assert.match(makerScreen, /\.accessibilityIdentifier\("jxl-maker-keyboard-done"\)/);
	assert.match(makerScreen, /Button\("Start Over", systemImage: "trash", role: \.destructive\)/);
	assert.match(makerModel, /public func startOver\(\)/);
	assert.match(makerScreen, /\.frame\(minWidth: 44, minHeight: 44\)/);
	assert.match(makerScreen, /case "opened":/);
	assert.match(makerScreen, /didFinish navigation: WKNavigation!/);
	assert.match(makerScreen, /@Observable\s+final class JXLVideoTrimPreloadController:/);
	assert.match(makerScreen, /private\(set\) var isOpened = false/);

	assert.match(glitchModel, /@Observable\s+public final class JXLGlitchViewModel/);
	assert.match(glitchModel, /public private\(set\) var isLoadingPicture = false/);
	assert.match(glitchScreen, /Grid\(horizontalSpacing: 8, verticalSpacing: 8\)/);
	assert.match(glitchScreen, /\.accessibilityValue\("\\\(chosenValue\) percent"\)/);
	assert.doesNotMatch(glitchScreen, /\.accessibilityValue\("\\\(chosenSegment\.name\)/);

	assert.match(cameraSheet, /\.preferredColorScheme\(\.dark\)/);
	assert.match(cameraSheet, /\.accessibilityIdentifier\("jxl-pano-camera-open-settings"\)/);
	assert.match(cameraSheet, /shots ready \\u\{00B7\} add more or tap Stitch/);
	assert.match(sceneScreen, /Label\("Capture Panorama", systemImage: "camera\.viewfinder"\)/);
	assert.doesNotMatch(sceneScreen, /asyncAfter\(deadline:/);
	assert.match(sceneScreen, /\.accessibilityIdentifier\("jxl-scene-stitch-cancel"\)/);
	assert.match(sceneRenderer, /func cancelStitching\(\)/);

	assert.match(shareVC, /UIActivityIndicatorView\(style: \.medium\)/);
	assert.match(shareVC, /config\.title = finishedStaging \? String\(localized: "Done"\) : String\(localized: "Cancel"\)/);
	assert.doesNotMatch(shareVC, /UIApplication\.shared/);
});

test('All modified UI Swift files use plain American English copy with zero semicolons in user-facing literals', () => {
	const uiFiles = [
		['JPEGXL', 'UI', 'JXLConvertSheet.swift'],
		['JPEGXL', 'UI', 'JXLConverterAboutSheet.swift'],
		['JPEGXL', 'UI', 'JXLLibraryScreen.swift'],
		['JPEGXL', 'UI', 'JXLResultsListView.swift'],
		['JPEGXL', 'UI', 'JXLRootView.swift'],
		['JPEGXL', 'UI', 'JXLPhotoScreen.swift'],
		['JPEGXL', 'UI', 'JXLAnimatedHDRViewer.swift'],
		['JPEGXL', 'UI', 'JXLCropSheet.swift'],
		['JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift'],
		['JPEGXL', 'UI', 'JXLGlitchScreen.swift'],
		['JPEGXL', 'UI', 'JXLSceneScreen.swift'],
		['JPEGXL', 'UI', 'JXLPanoramaCameraSheet.swift'],
		['JPEGXLShareExtension', 'ShareViewController.swift'],
	];
	const britishWords = /\b(colour|colours|grey|greyed|cancelling|licence|licences)\b/i;

	for (const parts of uiFiles) {
		const src = readSwift(...parts);
		const name = parts.join('/');
		for (const m of src.matchAll(/(?:Text|Label|Button|accessibilityLabel|accessibilityHint|navigationTitle)\(\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g)) {
			const literal = m[1];
			assert.equal(literal.includes(';'), false, `${name} user-facing string contains semicolon: ${literal}`);
			assert.equal(britishWords.test(literal), false, `${name} user-facing string contains British spelling: ${literal}`);
		}
	}
});

test('Every .controlSize(.small) interactive control meets 44pt hit targets, JXLPhotoScreen enforces compact bar frames, and JXLFeedbackSheet dismisses the keyboard', () => {
	for (const parts of [
		['JPEGXL', 'UI', 'JXLLibraryScreen.swift'],
		['JPEGXL', 'UI', 'JXLPhotoScreen.swift'],
		['JPEGXL', 'UI', 'JXLAnimationMakerScreen.swift'],
		['JPEGXL', 'UI', 'JXLSceneScreen.swift'],
	]) {
		const src = readSwift(...parts);
		const lines = src.split('\n');
		for (let i = 0; i < lines.length; i++) {
			if (!/\.controlSize\(\.small\)/.test(lines[i])) continue;
			const prev = lines.slice(Math.max(0, i - 6), i + 1).join('\n');
			if (/ProgressView\(\)\s*\n\s*\.controlSize\(\.small\)/.test(prev)) continue;
			const around = lines.slice(Math.max(0, i - 4), Math.min(lines.length, i + 6)).join('\n');
			assert.match(around, /minHeight:\s*44/, `${parts.join('/')}:${i + 1} .controlSize(.small) control must enforce >= 44pt hit target`);
		}
	}

	const photo = readSwift('JPEGXL', 'UI', 'JXLPhotoScreen.swift');
	assert.equal((photo.match(/JXLToolbarHitTargetEnforcer\(\)/g) || []).length, 2);

	const lib = readSwift('JPEGXL', 'UI', 'JXLLibraryScreen.swift');
	assert.match(lib, /private func resolveBottomToolbar\(\) -> UIToolbar\?/);

	const fb = readSwift('JPEGXL', 'UI', 'JXLFeedback.swift');
	assert.match(fb, /^import UIKit$/m);
	assert.match(fb, /\.scrollDismissesKeyboard\(\.interactively\)/);
	assert.match(fb, /\.accessibilityIdentifier\("jxl-feedback-keyboard-done"\)/);
	assert.match(fb, /UIAccessibility\.post\(notification: \.announcement/);
});
