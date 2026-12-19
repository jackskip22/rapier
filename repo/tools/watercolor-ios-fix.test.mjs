// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {carriedSets} from './carried-palette.mjs';
import {WATER_BRUSHES} from '../draw/water-data.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(here);
const iosRoot = join(repoRoot, 'ios');

function sliceSwiftFunc(source, headerPattern) {
	const match = headerPattern.exec(source);
	assert.ok(match, `Missing Swift declaration matching ${headerPattern}`);
	const openBrace = source.indexOf('{', match.index + match[0].length - 1);
	assert.notEqual(openBrace, -1, `Missing opening brace for ${headerPattern}`);
	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = openBrace; i < source.length; i++) {
		const ch = source[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') {
			inString = true;
			continue;
		}
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return source.slice(match.index, i + 1);
		}
	}
	assert.fail(`Unclosed braces for ${headerPattern}`);
}

test('Finding 1: foreground resume, WKNavigationDelegate policies, and crash recovery prove LocalAssetServer off MainActor', () => {
	const vc = readFileSync(join(iosRoot, 'Watercolor', 'WatercolorViewController.swift'), 'utf8');

	const onForeground = sliceSwiftFunc(vc, /func onSceneForeground\(\)\s*\{/);
	assert.doesNotMatch(onForeground, /\bproveAssetServer\(\)/, 'onSceneForeground must not block on proveAssetServer()');
	assert.doesNotMatch(onForeground, /\bloadWatercolorPage\(\)/, 'onSceneForeground must not block on loadWatercolorPage()');
	assert.match(onForeground, /await\s+self\?\.retryAssetServerOffMainActor\(\)/);

	const retryFn = sliceSwiftFunc(vc, /private func retryAssetServerOffMainActor\(\)\s*async\s*\{/);
	assert.match(retryFn, /ensureReadyOffMainActor\(\)/);
	assert.match(retryFn, /showStartFailure\(\)/, 'retryAssetServerOffMainActor catch must show start failure cover');
	assert.match(retryFn, /assetServerRetryQueued/, 'retryAssetServerOffMainActor must queue overlapping foreground retries');

	const actionPolicy = sliceSwiftFunc(vc, /func webView\(\s*_ webView: WKWebView,\s*decidePolicyFor navigationAction: WKNavigationAction,[\s\S]*?\)\s*\{/);
	assert.doesNotMatch(actionPolicy, /\bproveAssetServer\(\)/, 'navigationAction policy must not block on proveAssetServer()');
	assert.match(actionPolicy, /await\s+self\.proveAssetServerOffMainActor\(\)/);

	const responsePolicy = sliceSwiftFunc(vc, /func webView\(\s*_ webView: WKWebView,\s*decidePolicyFor navigationResponse: WKNavigationResponse,[\s\S]*?\)\s*\{/);
	assert.doesNotMatch(responsePolicy, /\bproveAssetServer\(\)/, 'navigationResponse policy must not block on proveAssetServer()');
	assert.match(responsePolicy, /await\s+self\.proveAssetServerOffMainActor\(\)/);

	const fallbackFn = sliceSwiftFunc(vc, /private func fallBackToPageChrome\(\)\s*\{/);
	assert.doesNotMatch(fallbackFn, /\bloadWatercolorPage\(\)/);
	assert.match(fallbackFn, /loadWatercolorPageOffMainActor\(\)/);

	const provisionalFn = sliceSwiftFunc(vc, /func webView\(_ webView: WKWebView, didFailProvisionalNavigation[\s\S]*?\)\s*\{/);
	assert.doesNotMatch(provisionalFn, /\bproveAssetServer\(\)/);
	assert.doesNotMatch(provisionalFn, /\bloadWatercolorPage\(\)/);
	assert.match(provisionalFn, /loadWatercolorPageOffMainActor\(\)/);

	const terminateFn = sliceSwiftFunc(vc, /func webViewWebContentProcessDidTerminate\(_ webView: WKWebView\)\s*\{/);
	assert.doesNotMatch(terminateFn, /\bloadWatercolorPage\(\)/);
	assert.match(terminateFn, /loadWatercolorPageOffMainActor\(\)/);
});

test('Finding 2: WatercolorDocuments and RapierBridge run file coordination, SHA-256 hashing, and intake reading off MainActor', () => {
	const docs = readFileSync(join(iosRoot, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');
	const bridge = readFileSync(join(iosRoot, 'Watercolor', 'RapierBridge.swift'), 'utf8');

	const fgCheck = sliceSwiftFunc(docs, /func notifyForegroundCheck\(\)\s*\{/);
	assert.doesNotMatch(fgCheck, /\bcheckExternalChange\(/, 'notifyForegroundCheck must not hash bound files on MainActor');
	assert.match(fgCheck, /await\s+self\.checkExternalChangeOffMainActor\(/);

	const pumpQueue = sliceSwiftFunc(docs, /private func pumpQueuedExternalOpen\(\)\s*\{/);
	assert.doesNotMatch(pumpQueue, /\bstartIntake\(/);
	assert.match(pumpQueue, /Task\.detached\(priority:\s*\.userInitiated\)/);
	assert.match(pumpQueue, /WatercolorDocuments\.prepareIntakePayload\(/);

	const didPick = sliceSwiftFunc(docs, /func documentPicker\(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: \[URL\]\)\s*\{/);
	assert.doesNotMatch(didPick, /\bstartIntake\(/, 'Open picker delegate must not run startIntake synchronously on MainActor');
	assert.doesNotMatch(didPick, /\bcoordinatedDigestAndLength\(/, 'Export picker delegate must not hash synchronously on MainActor');
	assert.match(didPick, /Task\.detached\(priority:\s*\.userInitiated\)/);
	assert.match(didPick, /await\s+self\.startIntakeOffMainActor\(/);

	const dispatchOp = sliceSwiftFunc(bridge, /private func dispatchOperation\(id: String, operation: String, args: \[String: Any\]\)\s*\{/);
	assert.doesNotMatch(dispatchOp, /documents\.readCurrentDocument\(/);
	assert.doesNotMatch(dispatchOp, /documents\.checkExternalChange\(/);
	assert.doesNotMatch(dispatchOp, /documents\.openRecent\(/);
	assert.match(dispatchOp, /readCurrentDocumentOffMainActor\(/);
	assert.match(dispatchOp, /checkExternalChangeOffMainActor\(/);
	assert.match(dispatchOp, /openRecentOffMainActor\(/);
});

test('Finding 3: project.yml keeps only purpose strings exercised by code and declares no Camera or Photo Library read keys', () => {
	const projectYml = readFileSync(join(iosRoot, 'project.yml'), 'utf8');
	const docs = readFileSync(join(iosRoot, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');
	const studio = readFileSync(join(iosRoot, 'Watercolor', 'Native', 'WatercolorStudio.swift'), 'utf8');

	assert.match(projectYml, /^\s*NSPhotoLibraryAddUsageDescription:\s*"[^";]+"/m);
	assert.match(projectYml, /^\s*NSDocumentsFolderUsageDescription:\s*"[^";]+"/m);
	assert.doesNotMatch(projectYml, /\bNSPhotoLibraryUsageDescription\b/);
	assert.doesNotMatch(projectYml, /\bNSCameraUsageDescription\b/);

	assert.match(docs, /UIActivityViewController\(activityItems:/, 'Share sheet Save Image requires NSPhotoLibraryAddUsageDescription');
	assert.match(docs, /UIDocumentPickerViewController\(forOpeningContentTypes:/, 'Files open picker uses NSDocumentsFolderUsageDescription');
	assert.match(docs, /UIDocumentPickerViewController\(forExporting:/, 'Files export picker uses NSDocumentsFolderUsageDescription');
	assert.match(studio, /\.fileImporter\(/, 'Studio fileImporter uses NSDocumentsFolderUsageDescription');

	assert.doesNotMatch(projectYml, /Photos\.framework|PhotosUI\.framework|AVFoundation\.framework/);
	for (const rel of [
		'Watercolor/WatercolorApp.swift',
		'Watercolor/WatercolorViewController.swift',
		'Watercolor/WatercolorDocuments.swift',
		'Watercolor/RapierBridge.swift',
		'Watercolor/Native/WatercolorStudio.swift',
	]) {
		const swift = readFileSync(join(iosRoot, rel), 'utf8');
		assert.doesNotMatch(swift, /\bimport\s+(?:AVFoundation|Photos|PhotosUI)\b/, `${rel} must not import Camera or Photos frameworks`);
		assert.doesNotMatch(swift, /\bUIImagePickerController\b|\bAVCaptureDevice\b|\bPHPhotoLibrary\b/);
	}
});

test('Finding 4: IntakeSession streams chunks from a staged snapshot FileHandle instead of retaining up to 64 MB Data', () => {
	const docs = readFileSync(join(iosRoot, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');
	const bridge = readFileSync(join(iosRoot, 'Watercolor', 'RapierBridge.swift'), 'utf8');

	const sessionStruct = sliceSwiftFunc(docs, /struct IntakeSession\s*\{/);
	assert.doesNotMatch(sessionStruct, /\b(?:let|var)\s+data\s*:\s*Data\b/, 'IntakeSession must not retain full document Data');
	assert.match(sessionStruct, /\blet\s+totalBytes\s*:\s*Int\b/);
	assert.match(sessionStruct, /\bvar\s+fileHandle\s*:\s*FileHandle\?/);
	assert.match(sessionStruct, /\bvar\s+stagingDirectory\s*:\s*URL\?/);

	const prepareFn = sliceSwiftFunc(docs, /private nonisolated static func prepareIntakePayload\([\s\S]*?\)\s*throws\s*->\s*PreparedIntakePayload\s*\{/);
	assert.doesNotMatch(prepareFn, /\bcoordinatedRead\(/, 'prepareIntakePayload must stage and stream-hash instead of loading 64 MB Data');
	assert.match(prepareFn, /streamedDigestAndLength\(at:\s*staged\)/);
	assert.match(prepareFn, /read\(upToCount:\s*8192\)/);

	const sendChunk = sliceSwiftFunc(docs, /private func sendNextIntakeChunk\(_ session: inout IntakeSession\)\s*\{/);
	assert.match(sendChunk, /session\.fileHandle\?\.read\(upToCount:\s*countToRead\)/);
	assert.match(sendChunk, /closeAndCleanIntake\(&session\)/);

	const postFn = sliceSwiftFunc(bridge, /private func postToChannel\(_ channel: String, object: \[String: Any\]\)\s*\{/);
	assert.match(postFn, /autoreleasepool\s*\{/);
});

test('Finding 5: Save As / Export picker waits for delayed File Provider materialization and retains staging on written-unverified', () => {
	const docs = readFileSync(join(iosRoot, 'Watercolor', 'WatercolorDocuments.swift'), 'utf8');

	const didPick = sliceSwiftFunc(docs, /func documentPicker\(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: \[URL\]\)\s*\{/);
	assert.doesNotMatch(didPick, /defer\s*\{\s*cleanupStaging\(transfer\.stagingDirectory\)\s*\}/,
		'didPickDocumentsAt must not delete staging before readback verification completes');
	assert.match(didPick, /WatercolorDocuments\.verifyExportedDestination\(/);
	assert.match(didPick, /LiveStagingRegistry\.shared\.unregister\(stagingDir,\s*owner:\s*ownerId\)/);

	const verifyFn = sliceSwiftFunc(docs, /private nonisolated static func verifyExportedDestination\([\s\S]*?\)\s*async\s*->\s*PickerReadbackOutcome\s*\{/);
	assert.match(verifyFn, /for attempt in 0\.\.\.retryDelaysNanoseconds\.count/);
	assert.match(verifyFn, /Task\.sleep\(nanoseconds:\s*retryDelaysNanoseconds\[attempt\]\)/);
	assert.match(verifyFn, /coordinatedWriteAndVerify\(stagedFile:\s*stagedFileURL,\s*to:\s*chosenURL\)/);
});

test('REVIEW-NOTES.md matches actual permissions, carried iOS brushes, tool labels, and CSP img-src https: network behavior', () => {
	const notes = readFileSync(join(iosRoot, 'REVIEW-NOTES.md'), 'utf8');
	const server = readFileSync(join(iosRoot, 'Watercolor', 'LocalAssetServer.swift'), 'utf8');

	assert.equal(notes.includes(';'), false, 'REVIEW-NOTES.md must contain no semicolons');
	assert.doesNotMatch(notes, /\b(we|our|us|ourselves)\b/i);
	assert.doesNotMatch(notes, /\bdesktop\b/i);

	assert.doesNotMatch(notes, /taking a reference photo/i);
	assert.doesNotMatch(notes, /importing a picture from Photos/i);
	assert.doesNotMatch(notes, /zero automatic external network requests/i);
	assert.doesNotMatch(notes, /Works identically in Airplane Mode/i);

	assert.match(server, /img-src 'self' data: blob: https:/);
	assert.match(notes, /img-src 'self' data: blob: https:/);
	assert.match(notes, /Save Image in the Share sheet/);
	assert.match(notes, /Effects \(Beta\)/);

	const {brushes: carriedBrushIds} = carriedSets('ios');
	for (const brush of WATER_BRUSHES) {
		if (!carriedBrushIds.has(brush.id)) {
			assert.doesNotMatch(notes, new RegExp(`\\b${brush.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`),
				`Locked brush "${brush.name}" (${brush.id}) must not be listed as carried in REVIEW-NOTES.md`);
		}
	}
	for (const carriedName of ['Round', 'Detail', 'Rigger', 'Filbert', 'Mop', 'Spatter']) {
		assert.match(notes, new RegExp(`\\b${carriedName}\\b`), `Carried brush ${carriedName} should be named in REVIEW-NOTES.md`);
	}
});

test('Touched Swift sources and XCTests avoid Swift 6 concurrency and XCTest assertion build traps', () => {
	for (const rel of [
		'Watercolor/LocalAssetServer.swift',
		'Watercolor/WatercolorViewController.swift',
		'Watercolor/WatercolorDocuments.swift',
		'Watercolor/RapierBridge.swift',
		'WatercolorTests/WatercolorHostTests.swift',
		'WatercolorTests/WatercolorInPlaceSaveTests.swift',
		'WatercolorTests/WatercolorSaveAdmissionTests.swift',
		'WatercolorTests/WatercolorNativeTests.swift',
	]) {
		const swift = readFileSync(join(iosRoot, rel), 'utf8');
		assert.doesNotMatch(swift, /\bXCTAssert\w*\([^;\n]*\bawait\b/, `${rel} must not put await inside XCTAssert arguments`);
		assert.doesNotMatch(swift, /accessibilityFrameInContainerSpace/, `${rel} must not call accessibilityFrameInContainerSpace on UIView`);
		assert.doesNotMatch(swift, /isDarkerSystemColorsEnabled\s*\(/, `${rel} must not call property isDarkerSystemColorsEnabled as a function`);
	}
});
