// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateWatercolorIntentsSwift } from '../tools/ios-intents.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = join(here, 'Watercolor');
const nativeDir = join(appDir, 'Native');
const testsDir = join(here, 'WatercolorTests');
const uiTestsDir = join(here, 'WatercolorUITests');

function walkSwift(dir, out = []) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === 'WebBundle') continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkSwift(full, out);
		else if (entry.name.endsWith('.swift')) out.push(full);
	}
	return out.sort();
}

function stripLineComments(line) {
	let inQuote = false;
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQuote) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inQuote = false;
			continue;
		}
		if (ch === '"') {
			inQuote = true;
			continue;
		}
		if (ch === '/' && line[i + 1] === '/') return line.slice(0, i);
	}
	return line;
}

test('App Intents generator emits immutable static let metadata with zero stored static var properties', () => {
	const generated = generateWatercolorIntentsSwift();
	const onDisk = readFileSync(join(appDir, 'Generated', 'WatercolorIntents.swift'), 'utf8');
	assert.equal(generated, onDisk);
	assert.doesNotMatch(onDisk, /static\s+var\s+(?:title|description|openAppWhenRun)\b/);
	assert.match(onDisk, /static\s+let\s+title:\s*LocalizedStringResource\s*=/);
	assert.match(onDisk, /static\s+let\s+description\s*=\s*IntentDescription\(/);
	assert.match(onDisk, /static\s+let\s+openAppWhenRun:\s*Bool\s*=\s*true/);
});

test('All Watercolor Swift targets have zero redundant iOS 26 checks, zero force-unwraps/try!/as!, valid raw strings, and @MainActor XCTest classes', () => {
	const allSwift = [
		...walkSwift(appDir),
		...walkSwift(testsDir),
		...walkSwift(uiTestsDir),
	];
	assert.equal(allSwift.length, 40);

	for (const file of allSwift) {
		const rel = relative(here, file);
		const text = readFileSync(file, 'utf8');
		assert.doesNotMatch(text, /@#?available\(iOS 26\b|available\(iOS 26/, `${rel} contains redundant iOS 26 availability check`);

		const lines = text.split('\n');
		for (let i = 0; i < lines.length; i++) {
			const code = stripLineComments(lines[i]);
			assert.doesNotMatch(code, /\btry!|\bas!/, `${rel}:${i + 1} uses try! or as!`);
			if (!code.includes('WKNavigation!')) {
				for (const match of code.matchAll(/[A-Za-z0-9_\)\]\}]!(?!=)/g)) {
					const prefix = code.slice(0, match.index);
					const quoteCount = (prefix.match(/"/g) || []).length;
					assert.equal(quoteCount % 2, 1, `${rel}:${i + 1} contains force-unwrap: ${lines[i].trim()}`);
				}
			}
			for (const rawMatch of lines[i].matchAll(/(^|[^#])#"([^"]*)"#/g)) {
				const tail = lines[i].slice((rawMatch.index ?? 0) + rawMatch[0].length);
				assert.doesNotMatch(tail, /^[0-9A-Fa-f]{6}"/, `${rel}:${i + 1} closes #"..."# early on hex literal`);
			}
		}
	}

	for (const testFile of [...walkSwift(testsDir), ...walkSwift(uiTestsDir)]) {
		const rel = relative(here, testFile);
		const text = readFileSync(testFile, 'utf8');
		assert.doesNotMatch(text, /Task\.sleep\(nanoseconds:/, `${rel} uses deprecated Task.sleep(nanoseconds:)`);
		if (/class\s+\w+\s*:\s*XCTestCase\b/.test(text)) {
			assert.match(text, /@MainActor\s*\n(?:final\s+)?class\s+\w+\s*:\s*XCTestCase\b/, `${rel} XCTestCase must be @MainActor`);
		}
	}
});

test('Swift 6 concurrency primitives, typed errors, Encodable payloads, and extracted modules stay wired cleanly', () => {
	const expectedModules = [
		join(appDir, 'BackgroundTaskGuard.swift'),
		join(appDir, 'LiveStagingRegistry.swift'),
		join(appDir, 'PaintingShareItemSource.swift'),
		join(appDir, 'WatercolorViewController+UITestProbe.swift'),
		join(nativeDir, 'WatercolorDocumentMenu.swift'),
		join(nativeDir, 'WatercolorSliderRow.swift'),
		join(nativeDir, 'WatercolorStudioNotices.swift'),
		join(nativeDir, 'WatercolorStudioTrays.swift'),
	];
	for (const mod of expectedModules) {
		assert.equal(existsSync(mod), true, `Missing extracted module ${relative(here, mod)}`);
	}

	const probe = readFileSync(join(appDir, 'WatercolorViewController+UITestProbe.swift'), 'utf8').trim();
	assert.match(probe, /^\/\/ SPDX-License-Identifier: AGPL-3\.0-only\n#if DEBUG\b/);
	assert.match(probe, /#endif$/);

	const registry = readFileSync(join(appDir, 'LiveStagingRegistry.swift'), 'utf8');
	assert.match(registry, /enum WatercolorDocumentError:\s*LocalizedError,\s*CustomNSError,\s*Equatable,\s*Sendable/);
	assert.match(registry, /final class LiveStagingRegistry:\s*Sendable/);
	assert.match(registry, /Mutex<State>/);
	assert.doesNotMatch(registry, /\bNSLock\b|@unchecked Sendable/);

	const server = readFileSync(join(appDir, 'LocalAssetServer.swift'), 'utf8');
	assert.match(server, /enum LocalAssetServerError:\s*LocalizedError,\s*CustomNSError,\s*Equatable,\s*Sendable/);
	assert.match(server, /Mutex<LocalAssetServer\?>/);
	assert.doesNotMatch(server, /NSError\(\s*domain:\s*"LocalAssetServer"/);

	const docs = readFileSync(join(appDir, 'WatercolorDocuments.swift'), 'utf8');
	assert.match(docs, /BackgroundTaskGuard\(name:\s*"app\.watercolor\.document-save"\)/);
	assert.doesNotMatch(docs, /NSError\(\s*domain:\s*"WatercolorDocuments"/);
	assert.doesNotMatch(docs, /\bNSLock\b|DispatchQueue\.main\.asyncAfter|func byte\(at index:/);

	const vc = readFileSync(join(appDir, 'WatercolorViewController.swift'), 'utf8');
	assert.doesNotMatch(vc, /Timer\.scheduledTimer|DispatchQueue\.main\.asyncAfter/);
	assert.ok(vc.split('\n').length <= 2100);

	const app = readFileSync(join(appDir, 'WatercolorApp.swift'), 'utf8');
	assert.match(app, /BackgroundTaskGuard\(name:\s*"app\.watercolor\.pause-checkpoint"\)/);
	assert.match(app, /watercolor-startup-retry/);
	assert.doesNotMatch(app, /DispatchQueue\.global|Task\.sleep\(nanoseconds:/);

	const controlStore = readFileSync(join(nativeDir, 'ControlStore.swift'), 'utf8');
	assert.match(controlStore, /\.withoutEscapingSlashes/);
	assert.match(controlStore, /static func encodePayload<T:\s*Encodable>/);
	assert.match(controlStore, /func invokeEncoded<T:\s*Encodable>/);
});

test('Document Save submenu, StudioSheet state machine, async Licenses load, and init-seeded sheet states hold', () => {
	const docMenu = readFileSync(join(nativeDir, 'WatercolorDocumentMenu.swift'), 'utf8');
	assert.match(docMenu, /WatercolorDocuments\.paintingDisplayTitle\(raw\)/);
	assert.match(docMenu, /jxl:\\\(currentJxlQuality\)/);
	for (const id of [
		'wc-doc-option-save',
		'wc-doc-export-png',
		'wc-doc-export-jpeg',
		'wc-doc-export-ora',
		'wc-doc-jxl-lossless',
		'wc-doc-jxl-veryhigh',
		'wc-doc-jxl-high',
	]) {
		assert.ok(docMenu.includes(`"${id}"`), `WatercolorDocumentMenu missing action identifier ${id}`);
	}
	assert.doesNotMatch(docMenu, /UIAction\(title:\s*"(?:PNG|JPEG|Layers \(\.ora\)|Lossless|Very high|High)"/);

	const studio = readFileSync(join(nativeDir, 'WatercolorStudio.swift'), 'utf8');
	assert.match(studio, /private enum StudioSheet:\s*String,\s*Identifiable/);
	assert.match(studio, /private enum PendingExactFollowUp/);
	assert.match(studio, /\.onGeometryChange\(for:\s*CGFloat\.self\)/);
	assert.match(studio, /BackgroundTaskGuard\(name:\s*"app\.watercolor\.studio-import"\)/);
	assert.doesNotMatch(studio, /Task\.sleep\(for:\s*\.milliseconds\(250\)\)/);
	assert.ok(studio.split('\n').length <= 2200);

	const adv = readFileSync(join(nativeDir, 'WatercolorAdvancedControls.swift'), 'utf8');
	assert.match(adv, /WatercolorSliderRow\(\s*\n\s*title:\s*control\.label/);
	assert.match(adv, /_words = State\(initialValue: currentWords\)/);
	assert.match(adv, /_targetColor = State\(initialValue:/);

	const drawChrome = readFileSync(join(nativeDir, 'WatercolorDrawChrome.swift'), 'utf8');
	assert.match(drawChrome, /_opacity = State\(initialValue: initialOpacity\)/);
	assert.match(drawChrome, /_text = State\(initialValue: pendingEdit\?\.initialText \?\? initialText\)/);

	const feedbackSheet = readFileSync(join(nativeDir, 'WatercolorFeedbackSheet.swift'), 'utf8');
	assert.match(feedbackSheet, /WatercolorFeedback\.validationError\(for:\s*next\)/);
	assert.match(feedbackSheet, /Task\.detached\(priority:\s*\.userInitiated\)\s*\{\s*Self\.combinedLicensesText\(\)/);
	assert.doesNotMatch(feedbackSheet, /WatercolorLegacySheetMaterialModifier/);
});
