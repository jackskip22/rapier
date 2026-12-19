// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const iosDir = join(repoRoot, 'ios-rapier');

function listSwiftFiles(dir) {
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...listSwiftFiles(full));
		else if (entry.isFile() && entry.name.endsWith('.swift')) out.push(full);
	}
	return out.sort();
}

function sliceSwiftBlock(source, headerRe) {
	const match = headerRe.exec(source);
	assert.ok(match, `Missing Swift block matching ${headerRe}`);
	const open = source.indexOf('{', match.index + match[0].length - 1);
	assert.notEqual(open, -1, `Missing opening brace for ${headerRe}`);
	let depth = 0;
	let inStr = false;
	let esc = false;
	for (let i = open; i < source.length; i++) {
		const ch = source[i];
		if (inStr) {
			if (esc) esc = false;
			else if (ch === '\\') esc = true;
			else if (ch === '"') inStr = false;
			continue;
		}
		if (ch === '"') {
			inStr = true;
			continue;
		}
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return source.slice(match.index, i + 1);
		}
	}
	assert.fail(`Unclosed Swift block for ${headerRe}`);
}

test('RapierTests and RapierJourneyUITests isolate UI/host tests on @MainActor and keep await outside XCTest @autoclosure arguments', () => {
	const hostTests = readFileSync(join(iosDir, 'RapierTests', 'RapierHostTests.swift'), 'utf8');
	const uiTests = readFileSync(join(iosDir, 'RapierJourneyUITests', 'RapierJourneyUITests.swift'), 'utf8');

	assert.match(hostTests, /@MainActor\s+final class RapierHostTests:\s*XCTestCase/);
	assert.match(uiTests, /@MainActor\s+func testReleaseJourneyFirstLaunchFilesHandwriteSaveReopenAndShortcut\(/);

	for (const [name, src] of [['RapierHostTests.swift', hostTests], ['RapierJourneyUITests.swift', uiTests]]) {
		assert.doesNotMatch(src, /\bXCT(?:Unwrap|Assert\w*)\([^;\n]*\bawait\b/, `${name} must not pass await inside XCTest @autoclosure parameters`);
	}
});

test('RapierSyncSession and RapierDocuments isolate @escaping UIKit and bridge callbacks on @MainActor', () => {
	const syncSwift = readFileSync(join(iosDir, 'Rapier', 'RapierSyncSession.swift'), 'utf8');
	const docsSwift = readFileSync(join(iosDir, 'Rapier', 'RapierDocuments.swift'), 'utf8');
	const bridgeSwift = readFileSync(join(iosDir, 'Rapier', 'RapierBridge.swift'), 'utf8');

	assert.match(syncSwift, /private let windowProvider:\s*@MainActor \(\) -> UIWindow\?/);
	assert.match(syncSwift, /init\(windowProvider:\s*@escaping @MainActor \(\) -> UIWindow\?\)/);
	assert.match(bridgeSwift, /RapierSyncSession\(windowProvider:\s*\{\s*\[weak viewController\] in\s*viewController\?\.view\.window\s*\}\)/);

	assert.match(docsSwift, /var sendEvent:\s*\(@MainActor \(String, \[String: Any\]\) -> Void\)\?/);
	assert.match(docsSwift, /var sendIntakeControl:\s*\(@MainActor \(\[String: Any\]\) -> Void\)\?/);
	assert.match(docsSwift, /var sendIntakeChunk:\s*\(@MainActor \(String, String, Int, Data\) -> Void\)\?/);
});

test('RapierLocalAssetServer satisfies Swift 6 SE-0412 static Sendable rules and keeps concurrent asset tables immutable', () => {
	const serverSwift = readFileSync(join(iosDir, 'Rapier', 'RapierLocalAssetServer.swift'), 'utf8');

	assert.match(serverSwift, /private let acceptQueueKey = DispatchSpecificKey<Bool>\(\)/);
	assert.match(serverSwift, /private let assetsByPath:\s*\[String: ServedAsset\]/);
	assert.match(serverSwift, /private let diskPluginsByPath:\s*\[String: DiskPluginEntry\]/);
	assert.match(serverSwift, /private let pluginIds:\s*Set<String>/);
	assert.doesNotMatch(serverSwift, /private var (?:assetsByPath|diskPluginsByPath|pluginIds)\b/);

	for (const file of listSwiftFiles(iosDir)) {
		const text = readFileSync(file, 'utf8');
		const lines = text.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i];
			if (/\bstatic\s+var\b/.test(line) && !line.includes('{') && !line.includes('nonisolated(unsafe)')) {
				assert.fail(`Unisolated stored static var in ${file}:${i + 1}: ${line.trim()}`);
			}
		}
	}
});

test('RapierSyncSession avoids iOS 26 deprecated ASPresentationAnchor()/UIWindow() and guards OAuth continuation resumption', () => {
	for (const file of listSwiftFiles(iosDir)) {
		const text = readFileSync(file, 'utf8');
		assert.doesNotMatch(text, /\bASPresentationAnchor\(\)/, `Deprecated ASPresentationAnchor() in ${file}`);
		assert.doesNotMatch(text, /\bUIWindow\(\)/, `Deprecated parameterless UIWindow() in ${file}`);
	}

	const syncSwift = readFileSync(join(iosDir, 'Rapier', 'RapierSyncSession.swift'), 'utf8');
	assert.match(syncSwift, /UIWindow\(windowScene:\s*scene\)/);
	assert.match(syncSwift, /private final class PresentationAnchorProvider:\s*NSObject,\s*ASWebAuthenticationPresentationContextProviding/);
	assert.match(syncSwift, /private final class OnceGate:\s*@unchecked Sendable/);
	const authFn = sliceSwiftBlock(syncSwift, /private func authorizeWithWebAuthenticationSession\([\s\S]*?\)\s*async throws -> \[String: Any\]\s*\{/);
	assert.match(authFn, /guard let anchor = resolvePresentationWindow\(\) else/);
	assert.match(authFn, /guard gate\.claim\(\) else \{ return \}/);
	assert.match(authFn, /if gate\.claim\(\) \{/);
});

test('RapierViewController and shipping Swift discard registerForTraitChanges registration, avoid force unwraps, start server off MainActor, and recover WebContent termination', () => {
	const vcSwift = readFileSync(join(iosDir, 'Rapier', 'RapierViewController.swift'), 'utf8');

	assert.match(vcSwift, /_ = registerForTraitChanges\(\[UITraitUserInterfaceStyle\.self, UITraitPreferredContentSizeCategory\.self\]\)/);
	assert.match(vcSwift, /private\(set\) var webView:\s*WKWebView\?/);
	assert.match(vcSwift, /private\(set\) var bridge:\s*RapierBridge\?/);
	assert.match(vcSwift, /wk\.allowsLinkPreview = false/);
	assert.match(vcSwift, /RapierLocalAssetServer\.sharedOffMainActor\(\)/);
	assert.doesNotMatch(vcSwift, /RapierLocalAssetServer\.shared\(\)/);
	assert.match(vcSwift, /ensureReadyOffMainActor\(maxBindAttempts:\s*5\)/);
	assert.match(vcSwift, /func webViewWebContentProcessDidTerminate\(_ webView: WKWebView\)/);
	assert.match(vcSwift, /#rapier-notes-surface \[data-notes-act="menu"\]/);
	assert.match(vcSwift, /#btn-notes-kebab/);
	assert.match(vcSwift, /#btn-overflow/);
	assert.doesNotMatch(vcSwift, /getElementById\('settings-btn'\)/);

	const syncAppearance = sliceSwiftBlock(vcSwift, /private func syncAppearanceIfNeeded\(\)\s*\{/);
	assert.match(syncAppearance, /applyPageTheme\("system"\)/);

	const shippingDirs = [
		join(iosDir, 'Rapier'),
		join(iosDir, 'SharedIntents'),
		join(iosDir, 'RapierControlExtension'),
	];
	for (const file of shippingDirs.flatMap(listSwiftFiles)) {
		const text = readFileSync(file, 'utf8');
		assert.doesNotMatch(text, /\btry!/, `try! forbidden in ${file}`);
		assert.doesNotMatch(text, /\bas!/, `as! forbidden in ${file}`);
		assert.doesNotMatch(text, /\bcomponents\.url!/, `components.url! forbidden in ${file}`);
		assert.doesNotMatch(text, /\bresolvedRoot!/, `resolvedRoot! forbidden in ${file}`);
		assert.doesNotMatch(text, /\.last!/, `.last! forbidden in ${file}`);
		assert.doesNotMatch(text, /:\s*(?:WKWebView|RapierBridge|Pin)!/, `IUO property forbidden in ${file}`);
	}
});

test('RapierDocuments and FolderBrokerSession convert signed dev_t via bitPattern and refresh stale bookmarks under active security scope', () => {
	const docsSwift = readFileSync(join(iosDir, 'Rapier', 'RapierDocuments.swift'), 'utf8');

	assert.doesNotMatch(docsSwift, /UInt64\(st\.st_dev\)/);
	const walkFn = sliceSwiftBlock(docsSwift, /private func walkConfined\(parts: \[String\]\) throws -> \(url: URL, stat: FileStat\)\s*\{/);
	assert.match(walkFn, /UInt64\(bitPattern:\s*Int64\(st\.st_dev\)\) != rootStat\.dev/);

	const resumeFn = sliceSwiftBlock(docsSwift, /private func resumeRememberedFolder\(purpose: String\) -> \[String: Any\]\s*\{/);
	assert.doesNotMatch(resumeFn, /\.bookmarkData\(/, 'resumeRememberedFolder must wait until openFolderSession starts security scope');

	const openFolderFn = sliceSwiftBlock(docsSwift, /func openFolderSession\(for url: URL, purpose: String = "original"\) -> \[String: Any\]\s*\{/);
	assert.match(openFolderFn, /let scoped = url\.startAccessingSecurityScopedResource\(\)[\s\S]*?url\.bookmarkData\(options:\s*\[\]/);

	const checkFn = sliceSwiftBlock(docsSwift, /func checkExternalChange\(\) -> \[String: Any\]\s*\{/);
	assert.match(checkFn, /let \(url, stale\) = resolveBookmark\(for: bound\)\s+let scoped = url\.startAccessingSecurityScopedResource\(\)[\s\S]*?if stale, let refreshed = try\? url\.bookmarkData/);
});

test('RapierShortcutsProvider and NewRapierNoteIntent satisfy Swift 6 @AppShortcutsBuilder and AppIntents metadata processor rules', () => {
	const shortcutsSwift = readFileSync(join(iosDir, 'Rapier', 'RapierShortcuts.swift'), 'utf8');
	const intentSwift = readFileSync(join(iosDir, 'SharedIntents', 'NewRapierNoteIntent.swift'), 'utf8');

	assert.match(shortcutsSwift, /@AppShortcutsBuilder\s+static var appShortcuts:\s*\[AppShortcut\]/);
	assert.match(intentSwift, /static let description = IntentDescription\(/);
	assert.doesNotMatch(intentSwift, /IntentDescription\?/);
	assert.match(intentSwift, /\binit\(\)\s*\{\}/);
});

test('project.yml, Info.plist, RapierControlExtension/Info.plist, and RapierJourneyUITests match XcodeGen Mac build and DOM contracts', () => {
	const projectYml = readFileSync(join(iosDir, 'project.yml'), 'utf8');
	assert.match(projectYml, /generateEmptyDirectories:\s*true/);
	assert.match(projectYml, /- "WebBundle"\s*\n\s*- "WebBundle\/\*\*"/);
	assert.match(projectYml, /APPLICATION_EXTENSION_API_ONLY:\s*YES/);
	assert.match(projectYml, /run:\s*\n\s*config:\s*Debug/);
	assert.match(projectYml, /test:\s*\n\s*config:\s*Debug\s*\n\s*gatherCoverageData:\s*false/);
	assert.match(projectYml, /archive:\s*\n\s*config:\s*Release/);

	const appPlist = readFileSync(join(iosDir, 'Rapier', 'Info.plist'), 'utf8');
	assert.match(appPlist, /<key>UILaunchScreen<\/key>\s*<dict\/>/);
	assert.doesNotMatch(appPlist, /UIColorName/);
	assert.match(appPlist, /<key>UISupportsDocumentBrowser<\/key>\s*<false\/>/);
	assert.match(appPlist, /<key>UIViewControllerBasedStatusBarAppearance<\/key>\s*<true\/>/);

	const extPlist = readFileSync(join(iosDir, 'RapierControlExtension', 'Info.plist'), 'utf8');
	assert.match(extPlist, /<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);

	const uiTests = readFileSync(join(iosDir, 'RapierJourneyUITests', 'RapierJourneyUITests.swift'), 'utf8');
	const uiHtml = readFileSync(join(repoRoot, 'editor', 'ui.html'), 'utf8');
	const firstScreen = readFileSync(join(repoRoot, 'editor', 'first-screen.json'), 'utf8');
	const drawJs = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');

	assert.match(uiTests, /OS_ACTIVITY_DT_MODE/);
	assert.match(uiTests, /add a note/);
	assert.match(uiTests, /label ==\[c\] 'Note'/);
	assert.match(uiTests, /textViews\["document editor"\]/);
	assert.match(uiTests, /buttons\["draw a picture"\]/);
	assert.match(uiTests, /CONTAINS\[c\] 'done'/);

	assert.ok(firstScreen.includes('aria-label=\\"add a note\\"'));
	assert.ok(firstScreen.includes('>Note</button>'));
	assert.ok(uiHtml.includes('id="btn-overflow" aria-label="settings"'));
	assert.ok(uiHtml.includes('aria-label="draw a picture"'));
	assert.ok(drawJs.includes('data-draw-act="done">Done</button>'));
});
