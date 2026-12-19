// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || resolve(here, '..'));
const sourceRoot = resolve(process.env.RAPIER_TEST_SOURCE_ROOT || resolve(repoRoot, '..'));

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

async function importRepoModule(rel) {
	const url = pathToFileURL(join(repoRoot, rel)).href + '?t=' + Date.now() + '-' + Math.random();
	return import(url);
}

test('iOS home screens use minimal native Liquid Glass design across JPEG XL, Opus Converter, and Watercolor', () => {
	const jxlLibrary = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	const emptyLibrary = extractBraceBlock(jxlLibrary, 'struct JXLEmptyLibrary: View');
	assert.doesNotMatch(emptyLibrary, /Smaller photos?/i);
	assert.doesNotMatch(emptyLibrary, /photo\.stack/);
	assert.match(emptyLibrary, /GlassEffectContainer/);
	assert.match(emptyLibrary, /ForEach\(JXLConvertMode\.allCases\)/);
	assert.match(emptyLibrary, /JXLModeTile\(/);
	assert.match(emptyLibrary, /\.glassEffectID\(/);
	assert.match(emptyLibrary, /Label\("Choose Photos"/);
	assert.match(emptyLibrary, /\.buttonStyle\(\.glassProminent\)/);
	assert.match(emptyLibrary, /Label\("Open Files"/);
	assert.match(emptyLibrary, /\.buttonStyle\(\.glass\)/);
	assert.match(emptyLibrary, /@State\s+private\s+var\s+showingAdvanced\s*=\s*false/);
	assert.match(emptyLibrary, /JXLWebsiteLink\(/);

	const convertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	const modeTile = extractBraceBlock(convertSheet, 'struct JXLModeTile: View');
	assert.match(modeTile, /\.glassEffect\(/);

	const opusLayout = readRepo('ios-opus/OpusConverter/Native/DuoAndPadLayout.swift');
	const opusButtons = extractBraceBlock(opusLayout, 'private var openButtons: some View');
	assert.match(opusButtons, /GlassEffectContainer/);
	assert.match(opusButtons, /Text\("Choose Audio"\)/);
	assert.match(opusButtons, /\.buttonStyle\(\.glass\(/);
	assert.match(opusButtons, /Text\("Video from Photos"\)/);

	const wcContainer = readRepo('ios/Watercolor/Native/NativeChromeContainerView.swift');
	const wcStudio = readRepo('ios/Watercolor/Native/WatercolorStudio.swift');
	assert.match(wcContainer, /WatercolorStudio\(store:\s*store,\s*wide:\s*layout\s*!=\s*\.phone,\s*duo:\s*layout\s*==\s*\.duo\)/);
	assert.match(wcStudio, /\.glassEffect\(/);
});

test('Every iOS App Store Connect upload script selects newest Xcode, requires iOS 27+ SDK, verifies upload log SDK line, and never auto-submits to App Store review', () => {
	const scripts = [
		'ios/testflight.sh',
		'ios-jpegxl/testflight.sh',
		'ios-opus/testflight.sh',
		'ios-rapier/testflight.sh',
	];

	for (const rel of scripts) {
		const scriptPath = join(repoRoot, rel);
		assert.equal(existsSync(scriptPath), true, `Missing ${rel}`);
		const src = readFileSync(scriptPath, 'utf8');
		const selectCallPos = src.indexOf('\nrapier_select_latest_xcode_and_require_ios27');
		const archivePos = src.indexOf('xcodebuild archive');
		const verifyPos = src.lastIndexOf('rapier_verify_upload_sdk_line "$upload_log"');
		const donePos = src.lastIndexOf('uploaded to TestFlight');
		assert.ok(selectCallPos > 0 && archivePos > selectCallPos, `${rel} must select newest Xcode and check iOS 27+ SDK before archiving`);
		assert.ok(verifyPos > archivePos && donePos > verifyPos, `${rel} must verify upload log SDK line after export and before reporting completion`);
		assert.doesNotMatch(src, /appStoreReviewSubmissions|--submit-for-review/i);

		const exportPlistPath = join(dirname(scriptPath), 'ExportOptions.plist');
		assert.equal(existsSync(exportPlistPath), true, `Missing ExportOptions.plist next to ${rel}`);
		const exportPlist = readFileSync(exportPlistPath, 'utf8');
		assert.match(exportPlist, /<key>method<\/key>\s*<string>app-store-connect<\/string>/);

		const tmp = mkdtempSync(join(tmpdir(), 'rapier-ios27-sdk-'));
		try {
			const bin = join(tmp, 'bin');
			const apps = join(tmp, 'Applications');
			mkdirSync(bin, {recursive: true});
			mkdirSync(join(apps, 'Xcode_26.app/Contents/Developer'), {recursive: true});
			mkdirSync(join(apps, 'Xcode_27_2.app/Contents/Developer'), {recursive: true});

			const pb = join(bin, 'PlistBuddy');
			writeFileSync(pb, '#!/usr/bin/env bash\ncase "$*" in *Xcode_27_2*) echo 27.2 ;; *) echo 26.4 ;; esac\n');
			chmodSync(pb, 0o755);

			const xcrun = join(bin, 'xcrun');
			writeFileSync(xcrun, [
				'#!/usr/bin/env bash',
				'if [[ "${MOCK_SDK_VER:-}" != "" ]]; then echo "$MOCK_SDK_VER"; exit 0; fi',
				'if [[ "${DEVELOPER_DIR:-}" == *"Xcode_27_2.app"* ]]; then echo "27.2"; else echo "26.4"; fi',
				'',
			].join('\n'));
			chmodSync(xcrun, 0o755);

			const runHelper = (cmd, extraEnv = {}) => spawnSync('bash', ['-c', `
				set -euo pipefail
				export PATH="${bin}:$PATH"
				export RAPIER_APPLICATIONS_DIR="${apps}"
				export RAPIER_PLISTBUDDY="${pb}"
				RAPIER_SOURCE_TESTFLIGHT_HELPERS_ONLY=1 source "${scriptPath}"
				${cmd}
			`], {encoding: 'utf8', env: {...process.env, ...extraEnv}});

			const picked = runHelper('unset DEVELOPER_DIR; rapier_select_latest_xcode_and_require_ios27 && printf "%s" "$DEVELOPER_DIR"');
			assert.equal(picked.status, 0, picked.stderr);
			assert.ok(picked.stdout.endsWith('Xcode_27_2.app/Contents/Developer'), `${rel} did not select newest Xcode`);

			const rejectedOld = runHelper('rapier_select_latest_xcode_and_require_ios27', {MOCK_SDK_VER: '26.4'});
			assert.notEqual(rejectedOld.status, 0, `${rel} must refuse iOS 26 SDK`);

			const badSdkLog = join(tmp, 'sdk26.log');
			writeFileSync(badSdkLog, 'Archive DTSDKName: iphoneos26.4\nUpload complete\n');
			assert.notEqual(runHelper(`rapier_verify_upload_sdk_line "${badSdkLog}"`).status, 0, `${rel} must refuse upload log below iOS 27`);

			const itmsIssueLog = join(tmp, 'itms.log');
			writeFileSync(itmsIssueLog, 'Archive DTSDKName: iphoneos27.2\nWARNING ITMS-90725: SDK version issue\n');
			assert.notEqual(runHelper(`rapier_verify_upload_sdk_line "${itmsIssueLog}"`).status, 0, `${rel} must refuse ITMS-90725 SDK warning`);

			const missingSdkLog = join(tmp, 'missing.log');
			writeFileSync(missingSdkLog, 'Exported and uploaded archive\n');
			assert.notEqual(runHelper(`rapier_verify_upload_sdk_line "${missingSdkLog}"`).status, 0, `${rel} must refuse log missing SDK line`);

			const validSdkLog = join(tmp, 'sdk27.log');
			writeFileSync(validSdkLog, 'Archive DTSDKName: iphoneos27.2\nUpload succeeded\n');
			assert.equal(runHelper(`rapier_verify_upload_sdk_line "${validSdkLog}"`).status, 0, `${rel} must accept iOS 27.2 SDK upload log`);
		} finally {
			rmSync(tmp, {recursive: true, force: true});
		}
	}

	const workflow = readRepo('.github/workflows/watercolor-ios.yml');
	assert.match(workflow, /if:\s*github\.event_name\s*==\s*'workflow_dispatch'\s*&&\s*inputs\.upload_testflight\s*==\s*true/);
	assert.match(workflow, /bash ios\/testflight\.sh/);
	assert.doesNotMatch(workflow, /appStoreReviewSubmissions|--submit-for-review/i);
});

test('All four iOS apps are free with zero StoreKit, zero Paid Apps price or purchase path, and full features unlocked until GST registration', async () => {
	const iosApps = [
		{dir: 'ios', prodSubdirs: ['Watercolor']},
		{dir: 'ios-jpegxl', prodSubdirs: ['JPEGXL', 'JPEGXLShareExtension', 'Shared']},
		{dir: 'ios-opus', prodSubdirs: ['OpusConverter', 'OpusShareExtension', 'Shared']},
		{dir: 'ios-rapier', prodSubdirs: ['Rapier', 'RapierControlExtension', 'SharedIntents']},
	];

	for (const app of iosApps) {
		const projectYml = readRepo(`${app.dir}/project.yml`);
		assert.doesNotMatch(projectYml, /StoreKit|storeKitConfiguration|\.storekit/i, `${app.dir}/project.yml must carry no StoreKit config`);
		const storekitFiles = walkFiles(join(repoRoot, app.dir), (_, name) => name.endsWith('.storekit'));
		assert.deepEqual(storekitFiles, [], `${app.dir} must carry zero .storekit files`);

		for (const sub of app.prodSubdirs) {
			const swiftFiles = walkFiles(join(repoRoot, app.dir, sub), (_, name) => name.endsWith('.swift'));
			assert.ok(swiftFiles.length > 0, `Expected Swift files in ${app.dir}/${sub}`);
			for (const file of swiftFiles) {
				const code = readFileSync(file, 'utf8');
				assert.doesNotMatch(
					code,
					/\bimport\s+StoreKit\b|Product\.products\(for:|SKPaymentQueue|AppStore\.sync\(|https:\/\/buy\.stripe\.com|https:\/\/(?:www\.)?buymeacoffee\.com/i,
					`${file} must remain free with no StoreKit or external purchase`,
				);
			}
		}
	}

	const opusSwitches = readRepo('ios-opus/OpusConverter/OpusFeatureSwitches.swift');
	const pricingEnum = extractBraceBlock(opusSwitches, 'enum OpusPricingMode');
	assert.match(pricingEnum, /\bcase\s+allFormatsFree\b/);
	assert.doesNotMatch(pricingEnum, /\bcase\s+(?:paid|pro|locked|trial)\b/i);
	assert.match(opusSwitches, /var\s+currentMode:\s*OpusPricingMode\s*\{\s*\.allFormatsFree\s*\}/);

	const {stripExternalPurchaseMarkup} = await importRepoModule('ios/stage-web.mjs');
	const strippedWatercolor = stripExternalPurchaseMarkup(
		'<!-- RAPIER_COMMERCIAL_BEGIN --><div id="commercial-overlay">Buy $5</div><!-- RAPIER_COMMERCIAL_END -->' +
		'<a id="licenses-commercial" href="https://rapier.website/commercial">Buy Pro</a>' +
		'<div id="licenses-android-billing">Google Play billing</div>',
	);
	assert.doesNotMatch(strippedWatercolor, /Buy \$5|rapier\.website\/commercial|Google Play billing/);
	assert.match(strippedWatercolor, /<a id="licenses-commercial" class="licenses-link" hidden><\/a>/);

	const {stripExternalStoreAndPurchaseMarkup} = await importRepoModule('ios-opus/stage-opus.mjs');
	const strippedOpus = stripExternalStoreAndPurchaseMarkup(
		'<p id="about-pro">Unlock MP3 and FLAC for $1.</p><a id="about-coffee" href="https://buymeacoffee.com/x">Coffee</a>',
	);
	assert.match(strippedOpus, /Opus Converter is free\./);
	assert.match(strippedOpus, /<a id="about-coffee" hidden><\/a>/);

	const {applyNativeOnly} = await importRepoModule('tools/native-only.mjs');
	const splitPlatform = applyNativeOnly('shell/platform.js', readRepo('shell/platform.js'), {nativeApps: true, iosRapier: true});
	assert.match(splitPlatform, /get waterProAvailable\(\)\s*\{\s*return true;\s*\}/);
	assert.equal(splitPlatform.includes('buy.stripe.com'), false);
	const splitSync = applyNativeOnly('notes/sync-ui.js', readRepo('notes/sync-ui.js'), {nativeApps: true, iosRapier: true});
	assert.match(splitSync, /const proLocked = \(\) => false;/);
	const splitPresets = applyNativeOnly('presets/browser.js', readRepo('presets/browser.js'), {nativeApps: true, iosRapier: true});
	assert.equal(splitPresets.includes('Starters need Rapier Pro.'), false);

	const {familyProduct} = await importRepoModule('family/products.mjs');
	const iosWatercolor = familyProduct('ios-watercolor');
	assert.equal(iosWatercolor.status, 'Pro free until GST registration');
});

test('iOS apps keep Liquid Glass minimal presentation, Exact and Smaller on JPEG XL with collapsed Advanced section, and full underlying parity', () => {
	const libraryModel = readRepo('ios-jpegxl/JPEGXL/UI/LibraryModel.swift');
	const modeBlock = extractBraceBlock(libraryModel, 'enum JXLConvertMode');
	const cases = [...modeBlock.matchAll(/^\s*case\s+([A-Za-z0-9_]+)/gm)].map(m => m[1]);
	assert.deepEqual(cases, ['exact', 'smaller']);
	assert.match(modeBlock, /case\s+\.exact:\s*return\s+"Exact"/);
	assert.match(modeBlock, /case\s+\.smaller:\s*return\s+"Smaller"/);

	const jxlLibrary = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	const emptyLibrary = extractBraceBlock(jxlLibrary, 'struct JXLEmptyLibrary: View');
	assert.match(emptyLibrary, /@State\s+private\s+var\s+showingAdvanced\s*=\s*false/);
	assert.match(emptyLibrary, /Text\("Advanced"\)/);
	assert.match(emptyLibrary, /if\s+showingAdvanced\s*\{\s*JXLConverterSettingsCard\(/);

	const convertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
	assert.match(convertSheet, /@State\s+private\s+var\s+showingAdvanced\s*=\s*false/);
	const advancedBlock = extractBraceBlock(convertSheet, 'private var advancedSection: some View');
	assert.match(advancedBlock, /Text\("Advanced"\)/);
	assert.match(advancedBlock, /if\s+showingAdvanced\s*\{\s*JXLConverterSettingsCard\(/);

	const settingsCard = extractBraceBlock(convertSheet, 'struct JXLConverterSettingsCard: View');
	for (const control of [
		'effortControl',
		'sizeLimitControl',
		'longerSideControl',
		'removeLocationControl',
		'progressiveControl',
		'autoConvertControl',
		'deleteVerifiedOriginalsControl',
		'keepScreenAwakeControl',
		'jpegXLAlbumControl',
	]) {
		assert.match(settingsCard, new RegExp(`\\b${control}\\b`), `Advanced JXLConverterSettingsCard must hold ${control}`);
	}

	const wcAdvanced = readRepo('ios/Watercolor/Native/WatercolorAdvancedControls.swift');
	assert.match(wcAdvanced, /\.glassEffect\(/);
	const opusGlass = readRepo('ios-opus/OpusConverter/Native/LiquidGlassComponents.swift');
	assert.match(opusGlass, /\.glassEffect\(/);
});

test('All four iOS apps use Apple system fonts rather than Rapier Geist across Swift views and WebView bootstraps', async () => {
	const prodDirs = [
		'ios/Watercolor',
		'ios-jpegxl/JPEGXL',
		'ios-jpegxl/JPEGXLShareExtension',
		'ios-opus/OpusConverter',
		'ios-opus/OpusShareExtension',
		'ios-rapier/Rapier',
		'ios-rapier/RapierControlExtension',
	];

	for (const relDir of prodDirs) {
		const swiftFiles = walkFiles(join(repoRoot, relDir), (_, name) => name.endsWith('.swift'));
		assert.ok(swiftFiles.length > 0, `Expected Swift files in ${relDir}`);
		for (const file of swiftFiles) {
			const code = readFileSync(file, 'utf8');
			assert.doesNotMatch(code, /Font\.custom\(\s*"Geist|UIFont\(\s*name:\s*"Geist/i, `${file} must not load Geist in Swift`);
		}
		const fontAssets = walkFiles(join(repoRoot, relDir), (_, name) => /geist.*\.(?:woff2?|ttf|otf)$/i.test(name));
		assert.deepEqual(fontAssets, [], `${relDir} must bundle zero Geist font files`);
	}

	for (const plistRel of ['ios-rapier/Rapier/Info.plist']) {
		assert.doesNotMatch(readRepo(plistRel), /UIAppFonts|Geist/i);
	}

	const trimHtml = readRepo('ios-jpegxl/JPEGXL/EngineWeb/trim.html');
	assert.match(trimHtml, /--font-sans:\s*-apple-system/);
	assert.match(trimHtml, /--font-mono:\s*ui-monospace/);
	assert.doesNotMatch(trimHtml, /Geist/i);

	const wcBridge = readRepo('ios/Watercolor/RapierBridge.swift');
	const wcConfigFn = extractBraceBlock(wcBridge, 'function configureNativePage()');
	const wcProps = new Map();
	const wcAppended = [];
	vm.runInNewContext(`${wcConfigFn}\nconfigureNativePage();`, {
		document: {
			documentElement: {style: {webkitTouchCallout: '', setProperty: (k, v) => wcProps.set(k, v)}},
			head: {appendChild: el => wcAppended.push(el)},
			createElement: tag => ({tag, textContent: ''}),
		},
	});
	assert.match(String(wcProps.get('--font-sans') || ''), /-apple-system/);
	assert.doesNotMatch(String(wcProps.get('--font-sans') || ''), /Geist/i);
	assert.match(String(wcProps.get('--font-mono') || ''), /-apple-system|ui-monospace/);
	assert.doesNotMatch(String(wcProps.get('--font-mono') || ''), /Geist/i);

	const rapierBridge = readRepo('ios-rapier/Rapier/RapierBridge.swift');
	const bootMatch = /static let systemFontScript = """\n([\s\S]*?)\n    """/.exec(rapierBridge);
	assert.ok(bootMatch, 'Missing RapierBridge.systemFontScript');
	const bootScript = bootMatch[1];
	const rapierProps = new Map();
	const rapierStyles = [];
	const win = {
		addEventListener: () => {},
	};
	win.window = win;
	vm.runInNewContext(bootScript, {
		window: win,
		document: {
			documentElement: {style: {webkitTouchCallout: '', setProperty: (k, v) => rapierProps.set(k, v)}},
			head: {appendChild: el => rapierStyles.push(el)},
			getElementById: () => null,
			createElement: tag => ({tag, id: '', textContent: ''}),
			addEventListener: () => {},
		},
	});
	assert.match(String(rapierProps.get('--font-sans') || ''), /-apple-system/);
	assert.doesNotMatch(String(rapierProps.get('--font-sans') || ''), /Geist/i);
	assert.match(String(rapierProps.get('--font-mono') || ''), /ui-monospace|-apple-system/);
	assert.doesNotMatch(String(rapierProps.get('--font-mono') || ''), /Geist/i);
	assert.ok(
		rapierStyles.some(el => el.textContent.includes('#editor-blocks .md-render')
			&& el.textContent.includes('--md-font-sans: var(--rapier-doc-face, var(--font-sans))')
			&& el.textContent.includes('--md-font-mono: var(--rapier-doc-mono-face, var(--font-mono))')),
		'iOS Rapier bootstrap must override #editor-blocks .md-render default --md-font-sans and --md-font-mono away from Geist',
	);

	const {applyNativeOnly} = await importRepoModule('tools/native-only.mjs');
	const splitLoader = applyNativeOnly('shell/plugin-loader.js', readRepo('shell/plugin-loader.js'), {nativeApps: true, iosRapier: true});
	assert.doesNotMatch(splitLoader, /MERMAID_FONT_FAMILY\s*=\s*['"]Geist/i);
	assert.match(splitLoader, /MERMAID_FONT_FAMILY\s*=\s*'-apple-system/);

	const splitImages = applyNativeOnly('images/browser.js', readRepo('images/browser.js'), {nativeApps: true, iosRapier: true});
	assert.doesNotMatch(splitImages, /Geist Mono/i);
	assert.match(splitImages, /ui-monospace, SFMono-Regular/);
});

test('Every native SwiftUI iOS app builds a real Duo and wide split layout on system components and Liquid Glass', () => {
	const wcContainer = readRepo('ios/Watercolor/Native/NativeChromeContainerView.swift');
	const layoutBlock = extractBraceBlock(wcContainer, 'enum WatercolorDeviceLayoutKind');
	assert.match(layoutBlock, /case\s+duo/);
	assert.match(layoutBlock, /bounds\.width\s*\/\s*bounds\.height\s*>=\s*1\.85[\s\S]*?return\s+\.duo/);
	assert.match(layoutBlock, /horizontalSizeClass\s*==\s*\.regular\s*&&\s*bounds\.width\s*>=\s*680[\s\S]*?return\s+\.duo/);
	const wcDuo = readRepo('ios/Watercolor/Native/DuoLayout.swift');
	assert.match(wcDuo, /struct\s+DuoLayout:\s*View/);

	const jxlLibrary = readRepo('ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift');
	assert.match(jxlLibrary, /NavigationSplitView/);
	assert.match(jxlLibrary, /NavigationStack/);
	const jxlRoot = readRepo('ios-jpegxl/JPEGXL/UI/JXLRootView.swift');
	assert.match(jxlRoot, /TabView/);

	const opusDuo = readRepo('ios-opus/OpusConverter/Native/DuoAndPadLayout.swift');
	assert.match(opusDuo, /@Environment\(\\\.horizontalSizeClass\)/);
	assert.match(opusDuo, /NavigationStack/);
	const opusGlass = readRepo('ios-opus/OpusConverter/Native/LiquidGlassComponents.swift');
	assert.match(opusGlass, /GlassEffectContainer/);
	assert.match(opusGlass, /struct\s+OpusGlassHeroLogo:\s*View/);
	assert.match(opusGlass, /\.glassEffect\(/);
});

test('JPEG XL for iOS uses the native design standard and automatic best-result behavior, with ProRAW DNG 1.7 enabled by default and native feature controls', () => {
	const jxlTypes = readRepo('ios-jpegxl/Shared/JXLTypes.swift');
	const proRawSwitch = extractBraceBlock(jxlTypes, 'public enum JXLProRAWDNGSwitch');
	assert.match(proRawSwitch, /private\s+static\s+var\s+_isEnabled:\s*Bool\s*=\s*true/);
	assert.match(jxlTypes, /public\s+var\s+effectivePreserveProRAWDNG:\s*Bool\s*\{\s*preserveProRAWDNG\s*\?\?\s*JXLProRAWDNGSwitch\.isEnabled\s*\}/);

	const dngConverter = readRepo('ios-jpegxl/JPEGXL/Engine/JXLDNGConverter.swift');
	assert.match(dngConverter, /52546/);
	assert.match(dngConverter, /public\s+static\s+func\s+canConvertAsProRAWDNG\(/);

	const vmSource = readRepo('ios-jpegxl/JPEGXL/UI/PlaceholderViewModels.swift');
	const currentOptions = extractBraceBlock(vmSource, 'public func currentOptions() -> JXLEncodeOptions');
	assert.match(currentOptions, /gainMapInContainer:\s*true/);
	assert.match(currentOptions, /preserveMetadata:\s*true/);
	assert.match(currentOptions, /compareCarriedJPEG:\s*!isExact/);

	for (const screen of [
		'ios-jpegxl/JPEGXL/UI/JXLLibraryScreen.swift',
		'ios-jpegxl/JPEGXL/UI/JXLAnimationMakerScreen.swift',
		'ios-jpegxl/JPEGXL/UI/JXLSceneScreen.swift',
		'ios-jpegxl/JPEGXL/UI/JXLGlitchScreen.swift',
		'ios-jpegxl/JPEGXL/UI/JXLCropSheet.swift',
		'ios-jpegxl/JPEGXL/UI/JXLItemDetailsSheet.swift',
		'ios-jpegxl/JPEGXL/UI/JXLLargePhotoSheet.swift',
	]) {
		assert.equal(existsSync(join(repoRoot, screen)), true, `Missing native JPEG XL feature control ${screen}`);
	}
});

test('There is no Video Shrinker for iOS anywhere in repo or apps, and Opus Converter defaults to its native Liquid Glass interface', async () => {
	for (const forbidden of ['ios-video-shrinker', 'ios-shrinker', 'ios-videoshrinker']) {
		assert.equal(existsSync(join(repoRoot, forbidden)), false, `Forbidden directory repo/${forbidden}`);
	}

	const videoShrinkerDir = join(sourceRoot, 'apps', 'video-shrinker');
	if (existsSync(videoShrinkerDir)) {
		const iosArtifacts = walkFiles(
			videoShrinkerDir,
			(full, name) => !full.includes(`${join('apps', 'video-shrinker', 'tests')}`)
				&& (/\.(?:swift|xcodeproj|xcworkspace|pbxproj)$/i.test(name) || name === 'Podfile' || name === 'project.yml'),
		);
		assert.deepEqual(iosArtifacts, [], 'apps/video-shrinker must contain zero iOS targets or Swift files');
	}

	const {FAMILY_PRODUCTS} = await importRepoModule('family/products.mjs');
	const iosShrinkerRows = FAMILY_PRODUCTS.filter(row => row.app === 'videoshrinker' && row.platform === 'ios');
	assert.deepEqual(iosShrinkerRows, [], 'FAMILY_PRODUCTS must contain no iOS Video Shrinker product');

	const opusSwitches = readRepo('ios-opus/OpusConverter/OpusFeatureSwitches.swift');
	assert.match(opusSwitches, /static\s+let\s+nativeInterfaceDefault:\s*Bool\s*=\s*true/);
	assert.equal(existsSync(join(repoRoot, 'ios-opus/OpusConverter/Native/LiquidGlassComponents.swift')), true);
	assert.equal(existsSync(join(repoRoot, 'ios-opus/OpusConverter/Native/DuoAndPadLayout.swift')), true);
});

test('Watercolor for iOS uses the shared command registry with zero hardcoded pigments or brushes, native Swift controls, and the WatercolorStudio fusion', () => {
	const nativeDir = join(repoRoot, 'ios/Watercolor/Native');
	const nativeSwiftFiles = walkFiles(nativeDir, (_, name) => name.endsWith('.swift'));
	assert.ok(nativeSwiftFiles.length >= 10);

	const registry = readRepo('ios/Watercolor/Native/ControlRegistry.swift');
	const store = readRepo('ios/Watercolor/Native/ControlStore.swift');
	assert.match(registry, /struct\s+ControlOptionDescriptor:\s*Codable/);
	assert.match(registry, /struct\s+ControlSwatch:\s*Codable/);
	assert.match(store, /controls\.invoke|sendInvoke|applyDescription|applyState/);

	for (const file of nativeSwiftFiles) {
		const code = readFileSync(file, 'utf8');
		assert.doesNotMatch(
			code,
			/\b(?:Burnt Sienna|Yellow Ochre|Alizarin Crimson|Payne's Gray|Viridian|Cerulean|Sap Green|Raw Umber)\b/,
			`${file} must read watercolor pigment options from the shared command registry instead of hardcoding pigment names`,
		);
	}

	const studio = readRepo('ios/Watercolor/Native/WatercolorStudio.swift');
	const container = readRepo('ios/Watercolor/Native/NativeChromeContainerView.swift');
	const angleDial = readRepo('ios/Watercolor/Native/WatercolorAngleDial.swift');
	const vc = readRepo('ios/Watercolor/WatercolorViewController.swift');
	assert.match(studio, /struct\s+WatercolorStudio:\s*View/);
	assert.match(studio, /struct\s+WatercolorPaintRing:\s*View/);
	assert.match(studio, /store\.control\(id:\s*"pigment"\)/);
	assert.match(studio, /onBar:\s*Set<String>\s*=\s*\["drawTool",\s*"pigment",\s*"brush",\s*"well",\s*"set"\]/);
	assert.match(studio, /store\.ringAnchor/);
	assert.match(vc, /UIPencilInteraction/);
	assert.match(vc, /didReceiveSqueeze/);
	assert.match(container, /final\s+class\s+PassThroughHostingView:\s*UIView/);
	assert.match(angleDial, /struct\s+WatercolorAngleDial:\s*View/);
});
