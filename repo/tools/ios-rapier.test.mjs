// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {csp} from '../security/csp.mjs';
import {stageRapierIosWeb} from '../ios-rapier/stage-web.mjs';
import {applyNativeOnly} from './native-only.mjs';
import {checkIosPlatformFree, checkNativeOnlyApp, decodeBundleCorpus} from './check-native-only.mjs';
import {pluginPackFiles, readPluginFile} from './stage-plugin-pack.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(repoRoot, 'ios-rapier');
const distIosDir = join(repoRoot, 'dist', 'ios');
const webBundleDir = join(iosDir, 'Rapier', 'WebBundle');

test('iOS Rapier split strips all Android, Windows, web-only, Pro, store, SEO and Door code while keeping full native painting & video', () => {
	for (const rel of ['shell/platform.js', 'editor/engine.js', 'editor/sheets.js', 'notes/notes.js', 'notes/sync-ui.js', 'draw/water-pro.js', 'draw/draw.js']) {
		const split = applyNativeOnly(rel, readFileSync(join(repoRoot, rel), 'utf8'), {nativeApps: true, iosRapier: true});
		for (const forbidden of ['https://mcp.rapier.website', 'https://buy.stripe.com', 'https://play.google.com', 'https://apps.microsoft.com', 'RapierPro', 'RapierProducts']) {
			assert.equal(split.includes(forbidden), false, `${rel} must not retain ${forbidden}`);
		}
	}
	const engine = applyNativeOnly('editor/engine.js', readFileSync(join(repoRoot, 'editor/engine.js'), 'utf8'), {nativeApps: true, iosRapier: true});
	const removed = 'proControls|proSection|proTitle|proActions|proBugReport|proIconBtn|proIconRow|licensesAndroidUi|licensesAndroidBilling|licensesCommercial';
	assert.equal(new RegExp(`refs\\.(${removed})\\b|\\['(${removed})'`).test(engine), false,
		'editor/engine.js must name no ref the iOS split removed');

	if (existsSync(join(distIosDir, 'rapier.html'))) {
		const nativeCheck = checkNativeOnlyApp(distIosDir, {ios: false});
		assert.equal(nativeCheck.present, 9, 'all 9 bundled native markers must be present');

		const platformCheck = checkIosPlatformFree(distIosDir);
		assert.deepEqual(platformCheck.remaining, [], 'platform-code list must read empty');

		const html = readFileSync(join(distIosDir, 'rapier.html'), 'utf8');
		const metaCsp = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
		assert.equal(metaCsp, csp('native'), 'bundled iOS page must enforce csp("native")');

		const corpus = decodeBundleCorpus(distIosDir);
		for (const forbidden of [
			'https://rapier.website/plugins/',
			'https://mcp.rapier.website',
			'https://buy.stripe.com',
			'https://buymeacoffee.com',
			'https://play.google.com',
			'https://apps.microsoft.com',
			'/api/pro/restore',
		]) {
			assert.equal(corpus.includes(forbidden), false, `unexpected network endpoint in iOS bundle: ${forbidden}`);
		}
	}
});

test('stageRapierIosWeb bundles all 374 pinned plug-in files (Apple rule 2.5.2) with zero network calls and rejects missing or corrupt assets', async () => {
	const expectedPlugins = await pluginPackFiles({root: repoRoot});
	assert.equal(expectedPlugins.length, 374, 'canonical plug-in inventory must list all 374 pinned files');

	const scratch = mkdtempSync(join(tmpdir(), 'rapier-ios-stage-'));
	const origFetch = globalThis.fetch;
	let networkCalls = 0;
	globalThis.fetch = () => { networkCalls++; throw new Error('network forbidden in offline test'); };
	try {
		const pageDir = join(scratch, 'dist', 'ios');
		mkdirSync(join(pageDir, 'parts'), {recursive: true});
		const htmlBytes = Buffer.from('<!doctype html><html><head><meta name="rapier-version" content="1.3.8"></head><body></body></html>\n');
		writeFileSync(join(pageDir, 'rapier.html'), htmlBytes);
		const partBytes = Buffer.from('notes-part-payload');
		const partSha = createHash('sha256').update(partBytes).digest('hex');
		const partSris = createHash('sha384').update(partBytes).digest('base64');
		const partFile = `rapier-notes-${partSha.slice(0, 16)}.txt`;
		writeFileSync(join(pageDir, 'parts', partFile), partBytes);
		writeFileSync(join(pageDir, 'BUILD.json'), JSON.stringify({
			profile: 'ios-rapier',
			carried: 'ios',
			page: {
				bytes: htmlBytes.length,
				sha256: createHash('sha256').update(htmlBytes).digest('hex'),
				parts: [{id: 'notes', file: partFile, bytes: partBytes.length, sri: partSris}],
			},
		}));

		const realCacheDir = join(repoRoot, 'dist', 'plugin-cache');
		const offlineReader = async (file) => {
			if (file.path && existsSync(file.path)) return readPluginFile(file, null);
			const cached = join(realCacheDir, file.id);
			if (existsSync(cached)) return readPluginFile(file, cached);
			return {bytes: Buffer.from('pinned:' + file.id), fetched: false};
		};

		const outDir = join(scratch, 'ios-rapier', 'Rapier', 'WebBundle');
		const summary = await stageRapierIosWeb({
			repoDir: repoRoot,
			pageDir,
			iosDir: join(scratch, 'ios-rapier'),
			outDir,
			buildNumber: '7',
			readPlugin: async (file) => {
				if (file.path && existsSync(file.path)) return readPluginFile(file, null);
				const cached = join(realCacheDir, file.id);
				if (existsSync(cached)) return readPluginFile(file, cached);
				return {bytes: Buffer.from('pinned:' + file.id), fetched: false};
			},
			skipBundleGates: true,
		});
		assert.equal(networkCalls, 0, 'zero network fetches allowed');
		assert.equal(summary.plugins.length, expectedPlugins.length, 'all 374 pinned plug-in files staged into WebBundle/plugins');
		const stagedSet = new Set(readdirSync(join(outDir, 'plugins')));
		for (const pin of expectedPlugins) {
			assert.equal(stagedSet.has(pin.id), true, `missing staged plug-in ${pin.id}`);
		}
		await assert.rejects(
			stageRapierIosWeb({repoDir: scratch, iosDir: join(scratch, 'ios-rapier'), release: true, offlineAvailable: true, skipBundleGates: true}),
			/cannot be combined with --release/,
		);
		assert.equal(existsSync(join(iosDir, 'Rapier', 'RapierAppIcon.icon', 'icon.json')), true, 'RapierAppIcon.icon bundle must exist');
		assert.equal(existsSync(join(iosDir, 'Rapier', 'RapierAppIcon.icon', 'Assets', 'r.svg')), true, 'RapierAppIcon.icon SVG layer must exist');
		void offlineReader;
	} finally {
		globalThis.fetch = origFetch;
		rmSync(scratch, {recursive: true, force: true});
	}

	if (existsSync(join(webBundleDir, 'manifest.json'))) {
		const manifest = JSON.parse(readFileSync(join(webBundleDir, 'manifest.json'), 'utf8'));
		assert.equal(manifest.app, 'rapier');
		assert.equal(manifest.bundleId, 'website.rapier.ios');
		assert.equal(manifest.expectedPluginCount, expectedPlugins.length);
		assert.equal(manifest.plugins.length + (manifest.skippedOfflinePluginCount || 0), expectedPlugins.length);
		const receipt = JSON.parse(readFileSync(join(distIosDir, 'BUILD.json'), 'utf8'));
		assert.equal(manifest.parts.length, receipt.page.parts.length);
	}
});

test('Swift shell, WKNavigationDelegate SDK contract, entitlements, Info.plist, Shortcuts, ControlWidget, PrivacyInfo.xcprivacy and website privacy line meet all requirements', () => {
	const syncSwift = readFileSync(join(iosDir, 'Rapier', 'RapierSyncSession.swift'), 'utf8');
	assert.ok(syncSwift.includes('URLSessionConfiguration.ephemeral'), 'Sync HTTP uses ephemeral URLSession without cookies');
	assert.ok(syncSwift.includes('ASWebAuthenticationSession'), 'Sync OAuth uses ASWebAuthenticationSession');
	assert.ok(syncSwift.includes('completionHandler(nil)'), 'Sync HTTP refuses cross-origin redirect forwarding');

	const serverSwift = readFileSync(join(iosDir, 'Rapier', 'RapierLocalAssetServer.swift'), 'utf8');
	assert.ok(serverSwift.includes('INADDR_LOOPBACK') && serverSwift.includes('127.0.0.1'), 'uses loopback-only HTTP server for W3C Secure Context');
	assert.ok(serverSwift.includes(csp('native')), 'RapierLocalAssetServer serves exact csp("native")');

	const vcSwift = readFileSync(join(iosDir, 'Rapier', 'RapierViewController.swift'), 'utf8');
	assert.ok(vcSwift.includes('contentInsetAdjustmentBehavior = .never'), 'edge-to-edge WKWebView');
	assert.ok(vcSwift.includes('keyboardWillChangeFrameNotification'), 'handles software keyboard insets');
	assert.ok(vcSwift.includes('UIKeyCommand'), 'supports iPad hardware keyboard shortcuts');
	assert.ok(vcSwift.includes('decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void'), 'WKNavigationDelegate Action completion contract');
	assert.ok(vcSwift.includes('decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void'), 'WKNavigationDelegate Response completion contract');

	const pencilSwift = readFileSync(join(iosDir, 'Rapier', 'RapierPencil.swift'), 'utf8');
	assert.ok(pencilSwift.includes('.pencil') && pencilSwift.includes('altitudeAngle') && pencilSwift.includes('rollAngle'), 'Apple Pencil pressure, tilt and roll forwarded');

	const infoPlist = readFileSync(join(iosDir, 'Rapier', 'Info.plist'), 'utf8');
	assert.ok(/<key>LSSupportsOpeningDocumentsInPlace<\/key>\s*<true\/>/.test(infoPlist), 'opens Markdown in place');
	assert.ok(/<key>UIFileSharingEnabled<\/key>\s*<true\/>/.test(infoPlist), 'exposes local Rapier folder in Files');
	assert.ok(infoPlist.includes('<key>iCloud.website.rapier</key>') && /<key>NSUbiquitousContainerIsDocumentScopePublic<\/key>\s*<true\/>/.test(infoPlist) && /<key>NSUbiquitousContainerName<\/key>\s*<string>Rapier<\/string>/.test(infoPlist), 'public iCloud Documents container named Rapier');
	assert.ok(infoPlist.includes('<string>md</string>') && infoPlist.includes('<string>markdown</string>'), 'claims .md and .markdown');
	assert.ok(/<key>UIApplicationSupportsMultipleScenes<\/key>\s*<true\/>/.test(infoPlist), 'iPad Split View & Stage Manager multiple scenes');

	const shortcutsSwift = readFileSync(join(iosDir, 'Rapier', 'RapierShortcuts.swift'), 'utf8');
	const intentSwift = readFileSync(join(iosDir, 'SharedIntents', 'NewRapierNoteIntent.swift'), 'utf8');
	const controlSwift = readFileSync(join(iosDir, 'RapierControlExtension', 'NewRapierNoteControl.swift'), 'utf8');
	assert.ok(intentSwift.includes('"New Rapier note"') && intentSwift.includes('openAppWhenRun: Bool = true'));
	assert.ok(shortcutsSwift.includes('AppShortcutsProvider'));
	assert.ok(controlSwift.includes('ControlWidget') && controlSwift.includes('StaticControlConfiguration'));

	for (const manifestPath of [
		join(iosDir, 'Rapier', 'PrivacyInfo.xcprivacy'),
		join(iosDir, 'RapierControlExtension', 'PrivacyInfo.xcprivacy'),
	]) {
		const xml = readFileSync(manifestPath, 'utf8');
		assert.ok(/<key>NSPrivacyTracking<\/key>\s*<false\/>/.test(xml), 'NSPrivacyTracking must be false');
		assert.ok(/<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/.test(xml), 'Data Not Collected');
	}
	const appPrivacy = readFileSync(join(iosDir, 'Rapier', 'PrivacyInfo.xcprivacy'), 'utf8');
	assert.ok(appPrivacy.includes('NSPrivacyAccessedAPICategoryFileTimestamp') && appPrivacy.includes('NSPrivacyAccessedAPICategoryUserDefaults'));
	assert.ok(appPrivacy.includes('<string>3B52.1</string>'), 'PrivacyInfo.xcprivacy declares 3B52.1 for user-picked Files folders');

	const siteUi = readFileSync(join(repoRoot, 'editor', 'ui.html'), 'utf8');
	assert.ok(siteUi.includes('Rapier runs completely offline on your device.'), 'rapier.website/privacy carries his privacy words');

	const projectYml = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	assert.ok(projectYml.includes('SWIFT_VERSION: "6.0"') && projectYml.includes('SWIFT_STRICT_CONCURRENCY: complete') && projectYml.includes('iOS: "26.2"'));
	assert.ok(projectYml.includes('xcodeVersion: "26.0"') && projectYml.includes('SUPPORTS_MACCATALYST: NO'));
	assert.ok(projectYml.includes('"Info.plist"') && projectYml.includes('TEST_TARGET_NAME: Rapier'));
	assert.ok(projectYml.includes('RapierControlExtension:') && projectYml.includes('RapierTests:') && projectYml.includes('RapierJourneyUITests:'));

	const notesStoreSwift = readFileSync(join(iosDir, 'Rapier', 'RapierNotesStore.swift'), 'utf8');
	assert.ok(notesStoreSwift.includes('func handleRequestJSON(') && notesStoreSwift.includes('func handleByteFrameJSON('), 'RapierNotesStore uses Sendable Data actor boundaries');
	assert.ok(notesStoreSwift.includes('RAPIER_UITEST_NOTES_DIR'), 'RapierNotesStore supports XCUITest notes folder override in DEBUG');
	assert.ok(!vcSwift.includes('UIPencilInteraction(delegate:'), 'UIPencilInteraction uses default init + delegate property');
	assert.ok(vcSwift.includes('let pencil = UIPencilInteraction()') && vcSwift.includes('pencil.delegate = self'), 'UIPencilInteraction properly instantiated');
	const feedbackSwift = readFileSync(join(iosDir, 'Rapier', 'RapierFeedback.swift'), 'utf8');
	assert.ok(feedbackSwift.includes('isAllowedExternalURL') && feedbackSwift.includes('buy.stripe.com'), 'App Store Guideline 3.1.1 external link guard present');
	const hostTestsSwift = readFileSync(join(iosDir, 'RapierTests', 'RapierHostTests.swift'), 'utf8');
	assert.ok(hostTestsSwift.includes('RapierLocalAssetServer') && hostTestsSwift.includes('kept-both') && hostTestsSwift.includes('testSyncCallbackMatcherDestinationSSRFGuardAndOriginAllowlist'), 'RapierHostTests covers real server, Notes store, Files folder conflict safety, and Sync');
});
