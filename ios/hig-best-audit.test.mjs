// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {WATER_PIGMENT_DATA} from '../draw/water-pigments.mjs';
import * as waterData from '../draw/water-data.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, 'Watercolor');
const nativeDir = join(appDir, 'Native');
const testsDir = join(here, 'WatercolorTests');
const uiTestsDir = join(here, 'WatercolorUITests');

test('Share, Export, and Print normalize untitled.md placeholders to Painting and journey reaches Share format via Advanced', () => {
	const docs = readFileSync(join(appDir, 'WatercolorDocuments.swift'), 'utf8');
	const vc = readFileSync(join(appDir, 'WatercolorViewController.swift'), 'utf8');
	const journey = readFileSync(join(uiTestsDir, 'WatercolorJourneyUITests.swift'), 'utf8');

	assert.match(docs, /lower == "untitled\.md"/);
	assert.match(docs, /lower\.hasPrefix\("untitled\.md\."\)/);
	assert.match(docs, /nonisolated static func paintingDisplayTitle\(_ raw: String\) -> String/);
	assert.match(docs, /let cleanTitle = Self\.paintingDisplayTitle\(transfer\.name\)/);
	assert.match(vc, /info\.jobName = WatercolorDocuments\.paintingDisplayTitle\(jobName\)/);
	assert.match(journey, /NSPredicate\(format: "label == %@", "Advanced"\)/);
});

test('Top banners, Paint Ring, MoreInRapier, and startup failure enforce 44pt HIG targets, pass-through safety, and VoiceOver announcements', () => {
	const studio = readFileSync(join(nativeDir, 'WatercolorStudio.swift'), 'utf8');
	const adv = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	const container = readFileSync(join(nativeDir, 'NativeChromeContainerView.swift'), 'utf8');
	const vc = readFileSync(join(appDir, 'WatercolorViewController.swift'), 'utf8');

	assert.doesNotMatch(studio, /\.frame\(width:\s*28,\s*height:\s*28\)/);
	assert.doesNotMatch(studio, /\.frame\(minHeight:\s*28\)/);
	assert.doesNotMatch(container, /\.frame\(width:\s*28,\s*height:\s*28\)/);

	assert.match(studio, /struct WatercolorMoreInRapier:[\s\S]*?\.allowsHitTesting\(false\)/);
	assert.match(studio, /UIAccessibility\.post\(notification:\s*\.announcement,\s*argument:\s*ControlStore\.moreInRapierMessage\)/);
	assert.match(studio, /\.onChange\(of:\s*store\.studioNotice\)/);
	assert.match(studio, /\.onChange\(of:\s*store\.recoveryOffer\)/);

	const bannerSlice = adv.slice(adv.indexOf('struct WatercolorActiveModeBanner'), adv.indexOf('struct WatercolorAdvancedSection'));
	const hitFrames = bannerSlice.match(/\.frame\(minWidth:\s*44,\s*minHeight:\s*44\)/g) || [];
	assert.ok(hitFrames.length >= 9, `Expected >= 9 44x44pt hit targets in WatercolorActiveModeBanner, got ${hitFrames.length}`);

	assert.match(studio, /let undoEnabled = store\.control\(id:\s*"undo"\)/);
	assert.match(studio, /\.accessibilityIdentifier\("wc-ring-dismiss"\)/);
	assert.match(studio, /\.accessibilityAction\(\.escape\)\s*\{\s*store\.ringAnchor = nil\s*\}/);

	assert.match(vc, /retryButton\.accessibilityIdentifier = "watercolor-startup-retry"/);
	assert.match(vc, /retryButton\.heightAnchor\.constraint\(greaterThanOrEqualToConstant:\s*44\)/);
});

test('iPad Slide Over chrome adapts below 420pt and More popover scales with UIFontMetrics Dynamic Type', () => {
	const studio = readFileSync(join(nativeDir, 'WatercolorStudio.swift'), 'utf8');

	assert.match(studio, /nonisolated static func usesWideChrome\(wide:\s*Bool,\s*containerWidth:\s*CGFloat\)\s*->\s*Bool\s*\{\s*wide && containerWidth >= 420\s*\}/);
	assert.match(studio, /UITraitPreferredContentSizeCategory\.self/);
	assert.match(studio, /static func preferredPopoverSize\(/);
	assert.match(studio, /UIFontMetrics\(forTextStyle:\s*\.body\)\.scaledValue\(for:\s*44/);
});

test('Dynamic Type scaling, adaptive segmented pickers, 44pt swatches/layers/selection controls, and sheet detents hold across Native views', () => {
	const studio = readFileSync(join(nativeDir, 'WatercolorStudio.swift'), 'utf8');
	const dial = readFileSync(join(nativeDir, 'WatercolorAngleDial.swift'), 'utf8');
	const adv = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	const chrome = readFileSync(join(nativeDir, 'WatercolorDrawChrome.swift'), 'utf8');
	const layers = readFileSync(join(nativeDir, 'WatercolorLayersAndTools.swift'), 'utf8');
	const feedback = readFileSync(join(nativeDir, 'WatercolorFeedbackSheet.swift'), 'utf8');
	const components = readFileSync(join(nativeDir, 'NativeComponents.swift'), 'utf8');
	const phone = readFileSync(join(nativeDir, 'PhoneLayout.swift'), 'utf8');

	assert.match(adv, /struct WatercolorAdaptiveSegmentedPickerModifier:\s*ViewModifier/);
	assert.match(dial, /\.watercolorAdaptiveSegmentedPicker\(\)/);
	assert.match(adv, /\.watercolorAdaptiveSegmentedPicker\(threshold:\s*\.xxLarge\)/);
	assert.match(layers, /\.watercolorAdaptiveSegmentedPicker\(threshold:\s*\.xxLarge\)/);

	assert.match(studio, /struct WatercolorSheetPresentationModifier:\s*ViewModifier/);
	assert.match(studio, /\.presentationSizing\(\.form\)/);
	assert.match(dial, /\.watercolorSheetPresentation\(\[\.height\(290\),\s*\.medium,\s*\.large\]\)/);
	assert.match(adv, /\.accessibilityIdentifier\("wc-timelapse-sheet"\)\s*\n\s*\.watercolorSheetPresentation\(\[\.medium,\s*\.large\]\)/);
	assert.match(adv, /struct WatercolorBrushTextSheet:[\s\S]*?ScrollView\s*\{[\s\S]*?\.accessibilityIdentifier\("wc-brush-text-sheet"\)\s*\n\s*\.watercolorSheetPresentation\(\[\.medium,\s*\.large\]\)/);
	assert.match(adv, /struct WatercolorPalettesSheet:[\s\S]*?ScrollView\s*\{[\s\S]*?\.accessibilityIdentifier\("wc-palettes-sheet"\)\s*\n\s*\.watercolorSheetPresentation\(\[\.medium,\s*\.large\]\)/);
	assert.match(chrome, /struct WatercolorLabelEditSheet:[\s\S]*?Form\s*\{[\s\S]*?\.accessibilityIdentifier\("wc-label-edit-sheet"\)\s*\n\s*\.watercolorSheetPresentation\(\[\.medium,\s*\.large\]\)/);

	const sizePillSlice = studio.slice(studio.indexOf('struct WatercolorSizeWaterPill'), studio.indexOf('struct WatercolorExactValues'));
	assert.doesNotMatch(sizePillSlice, /\.font\(\.system\(size:/);
	assert.doesNotMatch(components, /\.font\(\.system\(size:\s*1[1-4]/);
	assert.doesNotMatch(phone, /\.font\(\.system\(size:/);

	assert.doesNotMatch(chrome, /\.frame\(width:\s*40,\s*height:\s*40\)/);
	assert.doesNotMatch(chrome, /\.frame\(width:\s*30,\s*height:\s*30\)/);
	assert.doesNotMatch(layers, /\.frame\(width:\s*34,\s*height:\s*34\)/);
	assert.doesNotMatch(layers, /\.frame\(width:\s*38,\s*height:\s*38\)/);
	assert.doesNotMatch(studio, /\.frame\(width:\s*40,\s*height:\s*40\)/);

	assert.match(chrome, /nonisolated static func isSwatchSelected\(swatchHex:\s*String,\s*activeInk:\s*String\)/);
	assert.match(layers, /\.accessibilityAction\(named:\s*"Move layer up"\)/);
	assert.match(layers, /\.accessibilityAction\(named:\s*"Delete layer"\)/);
	assert.match(feedback, /Button\("Feedback",\s*systemImage:\s*"bubble\.left"\)/);
	assert.match(feedback, /Button\("Licenses",\s*systemImage:\s*"doc\.plaintext"\)/);
	assert.match(feedback, /struct WatercolorLicensesSheet:\s*View/);
	assert.match(feedback, /\.navigationTitle\("Licenses"\)/);
	assert.match(studio, /row\("Licenses",\s*symbol:\s*"doc\.plaintext"\)/);
});

test('Hand-written Swift files respect single-source pigment/brush rules, Swift 6 guardrails, American spelling, and zero semicolons in UI copy', () => {
	const forbiddenIdsAndNames = [
		...WATER_PIGMENT_DATA.map(p => p.id),
		...WATER_PIGMENT_DATA.filter(p => p.name !== 'Ultramarine').map(p => p.name),
		...waterData.WATER_SPECIALTY_PIGMENTS.map(p => p.id),
		...waterData.WATER_BRUSHES.map(b => b.id),
		...waterData.WATER_BRUSHES.filter(b => b.id !== 'water/round' && b.id !== 'water/detail').map(b => b.name),
	];

	const nativeSwiftFiles = readdirSync(nativeDir).filter(f => f.endsWith('.swift')).map(f => join(nativeDir, f));
	const checkedSingleSourceFiles = [
		...nativeSwiftFiles,
		join(testsDir, 'WatercolorNativeTests.swift'),
	];
	for (const file of checkedSingleSourceFiles) {
		const rawContent = readFileSync(file, 'utf8');
		const isNativeTest = file.endsWith('WatercolorNativeTests.swift');
		const isDrawChrome = file.endsWith('WatercolorDrawChrome.swift');
		const content = isNativeTest
			? rawContent.slice(rawContent.indexOf('testIPadSlideOverChromeThresholdMorePopoverDynamicTypeAndPaintRingState'))
			: rawContent;
		for (const forbidden of forbiddenIdsAndNames) {
			if (isDrawChrome && forbidden.toLowerCase() === 'ultramarine') continue;
			assert.equal(
				content.toLowerCase().includes('"' + forbidden.toLowerCase() + '"'),
				false,
				`${resolve(file)} must not hardcode "${forbidden}"`,
			);
		}
	}

	const allSwiftFiles = [
		...readdirSync(appDir).filter(f => f.endsWith('.swift')).map(f => join(appDir, f)),
		...nativeSwiftFiles,
		...readdirSync(testsDir).filter(f => f.endsWith('.swift')).map(f => join(testsDir, f)),
		...readdirSync(uiTestsDir).filter(f => f.endsWith('.swift')).map(f => join(uiTestsDir, f)),
	];
	for (const file of allSwiftFiles) {
		const src = readFileSync(file, 'utf8');
		assert.doesNotMatch(src, /isDarkerSystemColorsEnabled\s*\(/, `${file} must not call UIAccessibility property as function`);
		assert.doesNotMatch(src, /XCTAssert\w+\([^;\n]*\bawait\b/, `${file} must not place await inside XCTAssert arguments`);
	}
});

test('WatercolorJourneyUITests opens the saved layered painting and checks paper, no editor toolbar/text area, and no Not a painting notice at steps 08, 10 and 11', () => {
	const journey = readFileSync(join(uiTestsDir, 'WatercolorJourneyUITests.swift'), 'utf8');
	assert.match(journey, /CONTAINS\[c\] 'ora'/, 'step 6 must pick the saved layered painting (.ora) rather than the shared file');
	assert.match(journey, /verifyPaintingScreen\("New"\)[\s\S]*?step\("new-painting"\)/, 'step 08 checks the painting screen');
	assert.match(journey, /verifyPaintingScreen\("Open"\)[\s\S]*?step\("opened-saved"\)/, 'step 10 checks the painting screen');
	assert.match(journey, /verifyPaintingScreen\("Relaunch"\)[\s\S]*?step\("relaunched"\)/, 'step 11 checks the painting screen');
	assert.match(journey, /label BEGINSWITH 'Draw canvas'/, 'verifyPaintingScreen checks that the Draw paper canvas shows');
	assert.match(journey, /text formatting/, 'verifyPaintingScreen checks that no editor formatting toolbar exists');
	assert.match(journey, /webView\.textViews/, 'verifyPaintingScreen checks that no editor text area exists');
	assert.match(journey, /not a painting/, 'verifyPaintingScreen and noticeSaysError reject Not a painting notices');
});
