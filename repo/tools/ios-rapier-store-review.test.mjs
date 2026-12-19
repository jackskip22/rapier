// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHTTP} from '../notes/provider-http.mjs';
import {applyNativeOnly} from './native-only.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(repoRoot, 'ios-rapier');
const appDir = join(iosDir, 'Rapier');
const controlDir = join(iosDir, 'RapierControlExtension');
const sharedIntentsDir = join(iosDir, 'SharedIntents');

function readSwiftTree(dir) {
	if (!existsSync(dir)) return '';
	return readdirSync(dir)
		.filter(name => name.endsWith('.swift'))
		.sort()
		.map(name => readFileSync(join(dir, name), 'utf8'))
		.join('\n');
}

function parsePrivacyReasons(xml) {
	const out = new Map();
	const dictRe = /<dict>\s*<key>NSPrivacyAccessedAPIType<\/key>\s*<string>([^<]+)<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array>([\s\S]*?)<\/array>\s*<\/dict>/g;
	let m;
	while ((m = dictRe.exec(xml)) !== null) {
		const reasons = [...m[2].matchAll(/<string>([^<]+)<\/string>/g)].map(r => r[1]);
		out.set(m[1], reasons);
	}
	return out;
}

test('Item 1: PrivacyInfo.xcprivacy declares exact required-reason APIs for app container and user-picked Files access', () => {
	const appXml = readFileSync(join(appDir, 'PrivacyInfo.xcprivacy'), 'utf8');
	const extXml = readFileSync(join(controlDir, 'PrivacyInfo.xcprivacy'), 'utf8');
	for (const xml of [appXml, extXml]) {
		assert.match(xml, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
		assert.match(xml, /<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
		assert.match(xml, /<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
	}

	const appReasons = parsePrivacyReasons(appXml);
	assert.deepEqual(
		appReasons.get('NSPrivacyAccessedAPICategoryFileTimestamp'),
		['C617.1', '3B52.1'],
		'Rapier accesses timestamps inside its container (C617.1) and on user-picked Files/folders (3B52.1), never DDA9.1'
	);
	assert.deepEqual(
		appReasons.get('NSPrivacyAccessedAPICategoryUserDefaults'),
		['CA92.1'],
		'Rapier uses UserDefaults.standard within the app only (CA92.1)'
	);

	const extReasons = parsePrivacyReasons(extXml);
	assert.equal(extReasons.size, 0, 'RapierControlExtension uses zero required-reason APIs');

	const appSwift = readSwiftTree(appDir) + '\n' + readSwiftTree(sharedIntentsDir);
	const extSwift = readSwiftTree(controlDir) + '\n' + readSwiftTree(sharedIntentsDir);

	assert.match(appSwift, /\blstat\(/, 'RapierDocuments/RapierNotesStore read POSIX file timestamps');
	assert.match(appSwift, /\bUserDefaults\b/, 'RapierDocuments stores security-scoped bookmarks in UserDefaults');
	assert.doesNotMatch(appSwift, /UserDefaults\(suiteName:/, 'App target must not use App Group UserDefaults without 1C8F.1');
	assert.doesNotMatch(extSwift, /\bUserDefaults\b|\blstat\(|\bfstat\(|\bstat\(/, 'Control extension must not call undeclared required-reason APIs');

	for (const undeclared of [
		/\bsystemUptime\b/,
		/\bmach_absolute_time\b/,
		/\bvolumeAvailableCapacity/,
		/\bsystemFreeSize\b/,
		/\bsystemSize\b/,
		/\bactiveInputModes\b/,
	]) {
		assert.doesNotMatch(appSwift, undeclared, `Undeclared required-reason API matched ${undeclared}`);
		assert.doesNotMatch(extSwift, undeclared, `Undeclared required-reason API in extension matched ${undeclared}`);
	}
});

test('Item 2: Info.plist purpose strings match every permission requested, WKUIDelegate suppresses duplicate 127.0.0.1 microphone prompt, and dead Android alarm settings copy is stripped', () => {
	const infoPlist = readFileSync(join(appDir, 'Info.plist'), 'utf8');
	const expectedKeys = [
		'NSMicrophoneUsageDescription',
		'NSCameraUsageDescription',
		'NSPhotoLibraryAddUsageDescription',
		'NSDocumentsFolderUsageDescription',
	];
	const actualUsageKeys = [...infoPlist.matchAll(/<key>(NS[A-Za-z]+UsageDescription)<\/key>\s*<string>([^<]*)<\/string>/g)];
	assert.deepEqual(actualUsageKeys.map(m => m[1]).sort(), [...expectedKeys].sort(), 'Info.plist must declare exact permission keys');
	for (const [, key, text] of actualUsageKeys) {
		assert.ok(text.startsWith('Rapier '), `${key} must name Rapier and state concrete user action`);
		assert.ok(text.endsWith('.'), `${key} must be a complete sentence`);
		assert.equal(text.includes(';'), false, `${key} must avoid semicolons`);
		assert.doesNotMatch(text, /\bon this device\b|\bbytes?\b/i, `${key} must follow project wording rules`);
	}

	const appSwift = readSwiftTree(appDir);
	assert.doesNotMatch(appSwift, /CLLocationManager|CNContactStore|EKEventStore|UNUserNotificationCenter|PHPhotoLibrary\b|ATTrackingManager/, 'No undeclared iOS permission framework calls');

	const vcSwift = readFileSync(join(appDir, 'RapierViewController.swift'), 'utf8');
	assert.match(vcSwift, /requestMediaCapturePermissionFor origin: WKSecurityOrigin/);
	assert.match(vcSwift, /decisionHandler: @escaping @MainActor @Sendable \(WKPermissionDecision\) -> Void/);
	assert.match(vcSwift, /type == \.microphone/);
	assert.match(vcSwift, /originHost\.lowercased\(\) == "127\.0\.0\.1"/);

	const splitNotes = applyNativeOnly('notes/notes.js', readFileSync(join(repoRoot, 'notes', 'notes.js'), 'utf8'), {nativeApps: true, iosRapier: true});
	assert.equal(splitNotes.includes('Alarms & reminders'), false, 'iOS Notes split must not retain Android Alarms & reminders settings prompt');
	assert.equal(splitNotes.includes('Open Settings > Rapier > Notifications.'), false, 'iOS Notes split must not retain Android notification settings prompt');
});

test('Item 3: Export compliance declares ITSAppUsesNonExemptEncryption=false on app and widget extension and includes ExportOptions.plist', () => {
	for (const rel of ['Rapier/Info.plist', 'RapierControlExtension/Info.plist']) {
		const plist = readFileSync(join(iosDir, rel), 'utf8');
		assert.match(plist, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/, `${rel} must set ITSAppUsesNonExemptEncryption to false`);
	}
	const exportOpts = readFileSync(join(iosDir, 'ExportOptions.plist'), 'utf8');
	assert.match(exportOpts, /<key>method<\/key>\s*<string>app-store-connect<\/string>/);
	assert.match(exportOpts, /<key>signingStyle<\/key>\s*<string>automatic<\/string>/);
	assert.match(exportOpts, /<key>teamID<\/key>\s*<string>__APPLE_TEAM_ID__<\/string>/);
	assert.match(exportOpts, /<key>uploadSymbols<\/key>\s*<true\/>/);
});

test('Item 4: Free iOS app carries zero StoreKit, zero Pro purchase or Restore Purchase prompts, and zero competing store badges', () => {
	const appSwift = readSwiftTree(appDir);
	const projectYml = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	assert.doesNotMatch(appSwift, /\bStoreKit\b|\bSKPaymentQueue\b/);
	assert.doesNotMatch(projectYml, /StoreKit\.framework/);

	const checks = [
		['agent/controls.mjs', ['Get Watercolor Pro', 'Restore purchase', 'Watercolor Pro', 'pro.buy', 'pro.restore']],
		['editor/sheets.js', ['Restore Purchase', 'one Windows device ID', 'get Rapier Pro']],
		['notes/sync-ui.js', ['rapier pro is required to sync your notes.', 'Rapier Pro is required to sync your notes.']],
		['draw/water-tool.js', ['Microsoft Store', 'Google Play', 'RAPIER_WATERCOLOR_APPS_BADGES', 'More in the apps']],
	];
	for (const [rel, forbiddenList] of checks) {
		const splitSrc = applyNativeOnly(rel, readFileSync(join(repoRoot, rel), 'utf8'), {nativeApps: true, iosRapier: true});
		for (const forbidden of forbiddenList) {
			assert.equal(splitSrc.includes(forbidden), false, `${rel} iOS split must not contain "${forbidden}"`);
		}
	}
});

test('Item 5: Rapier has its own Icon Composer icon, the Geist Mono r, wired like JPEG XL and Opus Converter', () => {
	const stageSrc = readFileSync(join(iosDir, 'stage-web.mjs'), 'utf8');
	assert.equal(stageSrc.includes('fallbackDir'), false, 'stage-web.mjs must not borrow another app icon');
	const bundle = join(appDir, 'RapierAppIcon.icon');
	const icon = JSON.parse(readFileSync(join(bundle, 'icon.json'), 'utf8'));
	const layers = icon.groups.flatMap(group => group.layers);
	assert.deepEqual(layers.map(layer => layer['image-name']), ['r.svg']);
	assert.equal(layers[0].glass, true);
	assert.match(readFileSync(join(bundle, 'Assets', 'r.svg'), 'utf8'), /viewBox="0 0 1024 1024"[\s\S]*<path fill="#FFFFFF" d="M/);
	const project = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	assert.match(project, /ASSETCATALOG_COMPILER_APPICON_NAME: RapierAppIcon\n/);
	assert.match(project, /- path: Rapier\/RapierAppIcon\.icon\n\s+type: file\n\s+buildPhase: resources/);
});

test('Item 6: UILaunchScreen uses a clean system dictionary with no dangling empty UIColorName asset lookup', () => {
	const infoPlist = readFileSync(join(appDir, 'Info.plist'), 'utf8');
	assert.match(infoPlist, /<key>UILaunchScreen<\/key>\s*<dict\/>/, 'UILaunchScreen must be an empty <dict/>');
	assert.equal(infoPlist.includes('UIColorName'), false, 'UILaunchScreen must not reference an empty UIColorName');
	assert.equal(infoPlist.includes('UILaunchStoryboardName'), false, 'modern UILaunchScreen plist must not use legacy storyboard');
});

test('Item 7: iPad multitasking tracks multiple scenes with shared RapierNotesStore actor, recovers from WebContent eviction, and sets standard iPhone/iPad orientations', () => {
	const infoPlist = readFileSync(join(appDir, 'Info.plist'), 'utf8');
	assert.match(infoPlist, /<key>UIRequiresFullScreen<\/key>\s*<false\/>/);
	assert.match(infoPlist, /<key>UIApplicationSupportsMultipleScenes<\/key>\s*<true\/>/);

	const iphoneOrient = /<key>UISupportedInterfaceOrientations<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(infoPlist)?.[1] || '';
	const ipadOrient = /<key>UISupportedInterfaceOrientations~ipad<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(infoPlist)?.[1] || '';
	assert.equal(iphoneOrient.includes('UIInterfaceOrientationPortraitUpsideDown'), false, 'iPhone orientations omit upside-down');
	assert.equal((iphoneOrient.match(/<string>/g) || []).length, 3, 'iPhone supports 3 standard orientations');
	assert.equal((ipadOrient.match(/<string>/g) || []).length, 4, 'iPad supports all 4 orientations for Split View and Stage Manager');

	const appSwift = readFileSync(join(appDir, 'RapierApp.swift'), 'utf8');
	assert.match(appSwift, /func detach\(_ viewController: RapierViewController\)/);
	assert.match(appSwift, /nextWindowSlot/);
	assert.match(appSwift, /coordinator\.handleIncomingURL\(url, target: controllerBox\.controller\)/);

	const bridgeSwift = readFileSync(join(appDir, 'RapierBridge.swift'), 'utf8');
	assert.match(bridgeSwift, /notesStore: RapierNotesStore = \.shared/);
	assert.match(bridgeSwift, /"windowSlot": windowSlot/);

	const vcSwift = readFileSync(join(appDir, 'RapierViewController.swift'), 'utf8');
	assert.match(vcSwift, /wk\.allowsLinkPreview = false/);
	assert.match(vcSwift, /func webViewWebContentProcessDidTerminate\(_ webView: WKWebView\)/);
	assert.match(vcSwift, /func webView\(_ webView: WKWebView, didFailProvisionalNavigation/);
});

test('Item 8: Dynamic Type scales WKWebView root rem and native fallback UI, Increase Contrast rules inject cleanly, and VoiceOver posts screen/Pencil announcements without property-call bugs', () => {
	const vcSwift = readFileSync(join(appDir, 'RapierViewController.swift'), 'utf8');
	assert.match(vcSwift, /UITraitPreferredContentSizeCategory\.self/);
	assert.match(vcSwift, /UIFont\.preferredFont\(forTextStyle: \.body/);
	assert.match(vcSwift, /label\.adjustsFontForContentSizeCategory = true/);
	assert.match(vcSwift, /greaterThanOrEqualToConstant: 44/);
	assert.match(vcSwift, /UIAccessibility\.post\(notification: \.screenChanged, argument: label\)/);
	assert.match(vcSwift, /UIAccessibility\.post\(notification: \.announcement, argument: spoken\)/);
	assert.match(vcSwift, /guard UIAccessibility\.isVoiceOverRunning else/);

	const allSwift = readSwiftTree(appDir) + '\n' + readSwiftTree(controlDir);
	assert.doesNotMatch(allSwift, /isVoiceOverRunning\s*\(|isReduceMotionEnabled\s*\(|isDarkerSystemColorsEnabled\s*\(/, 'UIAccessibility properties must never be called as functions');
	assert.doesNotMatch(allSwift, /\.accessibilityFrameInContainerSpace\b/, 'UIView does not declare accessibilityFrameInContainerSpace');

	const bridgeSwift = readFileSync(join(appDir, 'RapierBridge.swift'), 'utf8');
	assert.match(bridgeSwift, /__rapierApplyDynamicTypePx/);
	assert.match(bridgeSwift, /prefers-contrast: more/);
});

test('Item 9: project.yml deployment target is iOS 26.2 across all targets to match unguarded WebKit 26.2 runtime features', () => {
	const projectYml = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	assert.equal(projectYml.includes('"18.0"'), false, 'project.yml must not advertise iOS 18.0 where WebKit 26.2 features are unguarded');
	assert.match(projectYml, /iOS: "26\.2"/);
	assert.match(projectYml, /IPHONEOS_DEPLOYMENT_TARGET: "26\.2"/);
	const targetMatches = projectYml.match(/deploymentTarget: "26\.2"/g) || [];
	assert.equal(targetMatches.length, 4, 'all 4 Xcode targets must share iOS 26.2 deploymentTarget');

	const engineJs = readFileSync(join(repoRoot, 'editor', 'engine.js'), 'utf8');
	const stylesDir = join(repoRoot, 'editor', 'styles');
	const allCss = readdirSync(stylesDir).filter(name => name.endsWith('.css')).map(name => readFileSync(join(stylesDir, name), 'utf8')).join('\n');
	assert.ok(engineJs.includes("'scrollend'"), 'engine.js relies on WebKit 26.2 scrollend event');
	assert.ok(/field-sizing:\s*content/.test(allCss) && /anchor-name:\s*--/.test(allCss), 'stylesheets rely on WebKit 26.0-26.2 anchor positioning and field-sizing');
});

test('Item 10: Rapier Sync handles OneDrive manual 302 redirects without cross-origin token leaks, attaches Origin for CloudKit and Microsoft PKCE, removes beta/coming-soon UI on iOS, and drops unused applinks entitlement', async () => {
	const ent = readFileSync(join(appDir, 'Rapier.entitlements'), 'utf8');
	assert.equal(ent.includes('applinks:rapier.website'), false, 'unused Universal Links entitlement must not be claimed without applinks handler');
	assert.equal(ent.includes('webcredentials:rapier.website'), true, 'webcredentials:rapier.website kept for ASWebAuthenticationSession HTTPS callbacks');

	const syncSwift = readFileSync(join(appDir, 'RapierSyncSession.swift'), 'utf8');
	assert.match(syncSwift, /static func requiredWebOriginHeader\(for destination: URL\) -> String\?/);
	assert.match(syncSwift, /api\.apple-cloudkit\.com/);
	assert.match(syncSwift, /\/common\/oauth2\/v2\.0\/token/);

	const doorSplit = applyNativeOnly('notes/door.js', readFileSync(join(repoRoot, 'notes', 'door.js'), 'utf8'), {nativeApps: true, iosRapier: true});
	assert.match(doorSplit, /const beta = document\.getElementById\('notes-sync-beta'\); if \(beta\) beta\.hidden = true;/);
	assert.match(doorSplit, /const sync = document\.getElementById\('notes-sync-btn'\); if \(sync\) sync\.hidden = true;/);

	const syncUiSplit = applyNativeOnly('notes/sync-ui.js', readFileSync(join(repoRoot, 'notes', 'sync-ui.js'), 'utf8'), {nativeApps: true, iosRapier: true});
	assert.equal(syncUiSplit.includes("'cloudflare beta'"), false);
	assert.equal(syncUiSplit.includes("'sync beta'"), false);
	assert.equal(syncUiSplit.includes("choice(labelOf(id), 'coming soon'"), false);
	assert.ok(syncUiSplit.includes('if (gate.soon) continue;'));

	const swSrc = applyNativeOnly('notes/sync-windows.mjs', readFileSync(join(repoRoot, 'notes', 'sync-windows.mjs'), 'utf8'), {nativeApps: true, iosRapier: true})
		.replace(
			"import {fail, refuse, asBytes} from './provider-http.mjs';",
			`import {fail, refuse, asBytes} from '${pathToFileURL(resolve(repoRoot, 'notes', 'provider-http.mjs')).href}';`
		);
	const {createNativeSyncFetch} = await import('data:text/javascript;base64,' + Buffer.from(swSrc).toString('base64'));
	const seenHeaders = [];
	const transfers = new Map();
	let seq = 0;
	const sha256Hex = b => createHash('sha256').update(b).digest('hex');
	const syncFetch = createNativeSyncFetch({
		call: async (op, args = {}) => {
			if (op === 'sync.http.begin') {
				const id = (++seq).toString(16).padStart(32, '0');
				transfers.set(id, {...args, chunks: [], res: Buffer.alloc(0)});
				return {transfer: id};
			}
			if (op === 'sync.http.write') {
				const t = transfers.get(args.transfer);
				const buf = Buffer.from(args.bytes, 'base64');
				t.chunks.push(buf);
				return {offset: Buffer.concat(t.chunks).length};
			}
			if (op === 'sync.http.send') {
				const t = transfers.get(args.transfer);
				seenHeaders.push({url: t.url, headers: t.headers});
				if (t.url.startsWith('https://graph.microsoft.com/')) {
					return {
						url: t.url,
						redirected: false,
						status: 302,
						headers: {location: 'https://my.microsoftpersonalcontent.com/personal/file.md'},
						size: 0,
						sha256: sha256Hex(Buffer.alloc(0)),
					};
				}
				const payload = Buffer.from('# Synced from OneDrive\n');
				t.res = payload;
				return {
					url: t.url,
					redirected: false,
					status: 200,
					headers: {'content-type': 'text/markdown', 'content-length': String(payload.length)},
					size: payload.length,
					sha256: sha256Hex(payload),
				};
			}
			if (op === 'sync.http.read') {
				const t = transfers.get(args.transfer);
				return {offset: args.offset, bytes: t.res.subarray(args.offset, args.offset + args.size).toString('base64')};
			}
			transfers.delete(args.transfer);
			return {closed: true};
		},
	});
	const http = createHTTP({fetch: syncFetch});
	await assert.rejects(
		http.request('https://graph.microsoft.com/v1.0/me/drive/special/approot:/Note.md:/content', {
			origin: 'https://graph.microsoft.com',
			headers: {Authorization: 'Bearer secret-token'},
		}),
		err => err.code === 'redirect'
	);
	const hop1 = await http.request('https://graph.microsoft.com/v1.0/me/drive/special/approot:/Note.md:/content', {
		origin: 'https://graph.microsoft.com',
		headers: {Authorization: 'Bearer secret-token'},
		manualRedirects: true,
		inspect: r => r.status === 200,
	});
	assert.equal(hop1.status, 302);
	assert.equal(hop1.headers.get('location'), 'https://my.microsoftpersonalcontent.com/personal/file.md');
	const hop2 = await http.request(hop1.headers.get('location'), {
		origin: 'https://my.microsoftpersonalcontent.com',
	});
	assert.equal(new TextDecoder().decode(hop2.bytes), '# Synced from OneDrive\n');
	assert.equal(seenHeaders[seenHeaders.length - 1].headers.authorization, undefined);
});

test('Item 11: First launch hashes WebBundle off MainActor, and opens straight into Notes without login or permission walls', () => {
	const vcSwift = readFileSync(join(appDir, 'RapierViewController.swift'), 'utf8');
	assert.match(vcSwift, /RapierLocalAssetServer\.sharedOffMainActor\(\)/, 'cold launch must hash WebBundle off MainActor');
	assert.doesNotMatch(vcSwift, /RapierLocalAssetServer\.shared\(\)/, 'viewDidLoad must not block MainActor with synchronous shared()');
	assert.match(vcSwift, /pendingNewNoteBeforeBridge/);
	assert.match(vcSwift, /pendingDocumentURLsBeforeBridge/);

	const tf = readFileSync(join(iosDir, 'testflight.sh'), 'utf8');
	assert.match(tf, /rapier_select_latest_xcode_and_require_ios27/);
	assert.match(tf, /rapier_verify_upload_sdk_line/);
	assert.match(tf, /Rapier\/WebBundle\/manifest\.json/);
	assert.match(tf, /Rapier\/RapierAppIcon\.icon\/icon\.json/);
	assert.match(tf, /node \.\.\/ios\/ci-helpers\.mjs prepare-signing/, 'Rapier signs with the shared Watercolor helper, never a copy');
});
