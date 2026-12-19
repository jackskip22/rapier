// SPDX-License-Identifier: AGPL-3.0-only

function skipLiteral(source, idx) {
	const ch = source[idx], next = source[idx + 1];
	if (ch === '/' && next === '/') { const nl = source.indexOf('\n', idx + 2); return nl < 0 ? source.length : nl + 1; }
	if (ch === '/' && next === '*') { const end = source.indexOf('*/', idx + 2); return end < 0 ? source.length : end + 2; }
	if (ch === "'" || ch === '"' || ch === '`') {
		let i = idx + 1;
		while (i < source.length) {
			if (source[i] === '\\') { i += 2; continue; }
			if (ch === '`' && source[i] === '$' && source[i + 1] === '{') {
				i += 2;
				let depth = 1;
				while (i < source.length && depth > 0) {
					const sub = skipLiteral(source, i);
					if (sub >= 0) { i = sub; continue; }
					if (source[i] === '{') depth++;
					else if (source[i] === '}') depth--;
					i++;
				}
				continue;
			}
			if (source[i] === ch) return i + 1;
			i++;
		}
		return source.length;
	}
	return -1;
}

function findBraceEnd(source, openBraceIdx) {
	let i = openBraceIdx, b = 0;
	while (i < source.length) {
		const j = skipLiteral(source, i);
		if (j >= 0) { i = j; continue; }
		if (source[i] === '{') b++;
		else if (source[i] === '}' && --b === 0) return i + 1;
		i++;
	}
	throw new Error('Unbalanced braces starting at ' + openBraceIdx);
}

function findFn(source, name) {
	for (const prefix of ['export async function ', 'export function ', 'async function ', 'function ']) {
		let searchFrom = 0;
		while (searchFrom < source.length) {
			const start = source.indexOf(prefix + name + '(', searchFrom);
			if (start < 0) break;
			if (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1])) { searchFrom = start + 1; continue; }
			let i = source.indexOf('(', start), p = 0;
			while (i < source.length) {
				const j = skipLiteral(source, i);
				if (j >= 0) { i = j; continue; }
				if (source[i] === '(') p++;
				else if (source[i] === ')' && --p === 0) { i++; break; }
				i++;
			}
			while (i < source.length && source[i] !== '{') i++;
			const end = findBraceEnd(source, i);
			return {start, bodyStart: i, end, prefix};
		}
	}
	return null;
}

function dropFn(source, name) {
	const span = findFn(source, name);
	if (!span) throw new Error('ios-split: missing function ' + name);
	let end = span.end;
	if (source[end] === '\n') end++;
	return source.slice(0, span.start) + source.slice(end);
}

function replaceFnBody(source, name, bodyText) {
	const span = findFn(source, name);
	if (!span) throw new Error('ios-split: missing function ' + name);
	return source.slice(0, span.bodyStart) + bodyText + source.slice(span.end);
}

function mustReplace(source, pattern, replacement, label) {
	const next = typeof pattern === 'string'
		? (source.includes(pattern) ? source.replaceAll(pattern, replacement) : null)
		: (pattern.test(source) ? source.replace(pattern, replacement) : null);
	if (next === null || next === source) throw new Error('ios-split: unmatched transform ' + label);
	return next;
}

function dropObjectMethod(source, header) {
	const idx = source.indexOf(header);
	if (idx < 0) throw new Error('ios-split: missing method ' + header);
	const brace = source.indexOf('{', idx);
	let end = findBraceEnd(source, brace);
	while (end < source.length && (source[end] === ' ' || source[end] === '\t')) end++;
	if (source[end] === ',') end++;
	if (source[end] === '\n') end++;
	return source.slice(0, idx) + source.slice(end);
}

function neutraliseAppsAndBenchFlags(text) {
	return text
		.replaceAll('globalThis.RAPIER_APPS_HOST === true', 'false')
		.replaceAll('globalThis.RAPIER_APPS_HOST !== true', 'true')
		.replaceAll("typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string'", 'false')
		.replaceAll("typeof globalThis.RAPIER_PAIRED_DOCUMENT !== 'string'", 'true')
		.replaceAll('globalThis.RapierBenchRoute === true', 'false')
		.replaceAll('globalThis.RapierBenchRoute !== true', 'true')
		.replaceAll('globalThis.RapierBenchSession?.active === true', 'false')
		.replaceAll('globalThis.RapierBenchSession?.active !== true', 'true')
		.replaceAll('globalThis.RapierMcpApp', 'null')
		.replaceAll('window.RapierMcpApp', 'null');
}

function splitPlatformJs(text) {
	let out = text;
	out = mustReplace(out, "var _androidPreferenceRestore = false, _androidPreferenceLoaded = false, _androidPreferenceWrites = Promise.resolve();\n", '', 'platform:_androidPreferenceVars');
	out = dropFn(out, '_androidPreferenceSnapshot');
	out = dropFn(out, '_androidPreferenceMirror');
	out = mustReplace(out, "\t\t_androidPreferenceMirror();\n", '', 'platform:mirrorCall');
	out = dropObjectMethod(out, 'restoreAndroid: function (values)');
	out = dropFn(out, '_rapierPwaFrameAdmission');
	out = mustReplace(out, /\tif \(globalThis\.RapierBenchRoute !== true[\s\S]*?\t\t\}\);\n\t\}\n/, '', 'platform:pwaManifest');
	out = mustReplace(out, "var hasSpeedracer = window.name === 'speedracer' && window.parent !== window;", 'var hasSpeedracer = false;', 'platform:hasSpeedracer');
	out = mustReplace(out, /const _nativeStoreRapier = [^\n]+;\n/, 'const _nativeStoreRapier = false;\n', 'platform:_nativeStoreRapier');
	out = mustReplace(out, /const _nativeStoreWatercolor = [^\n]+;\n/, 'const _nativeStoreWatercolor = false;\n', 'platform:_nativeStoreWatercolor');
	out = mustReplace(out, "\tvar _windowsWaterPalettesMemory = { revision: 'win-0', palettes: [] };\n", '', 'platform:_windowsWaterPalettesMemory');
	out = dropFn(out, '_windowsReadWaterPalettes');
	out = dropFn(out, '_windowsWriteWaterPalettes');
	out = dropFn(out, '_nativeApplyAccent');
	out = mustReplace(out, "\t\t\tlauncherIcon: { color: 'black' },\n", '', 'platform:stateLauncherIcon');
	out = mustReplace(out, "\t\tif (name === 'review.ready') { _nativeReview.ready(detail); return; }\n", '', 'platform:eventReviewReady');
	out = dropObjectMethod(out, "if (name === 'launcherIcon.changed')");
	out = dropObjectMethod(out, "if (name === 'voice.event')");
	out = mustReplace(out, /\tconst _hasFsaSave = \([\s\S]*?typeof window\.showSaveFilePicker === 'function'\);\n/, '\tconst _hasFsaSave = false;\n', 'platform:_hasFsaSave');
	for (const fn of [
		'_openIdb', '_idbGet', '_idbPut', '_idbDeleteHandle', '_handleWritable',
		'_writeToHandle', '_webDownload', '_webHandleRecord', '_webRecordForAuthority',
		'_webReadCurrentDocument', '_webCheckExternalFileChange', '_webPickSaveDestination', '_webPickerSave',
		'_webPrepareExportArtifact', '_webPickWritableFile', '_webSaveAs', '_webNextDownloadName',
		'_webChooseDocument', '_webForgetAuthority', '_webRefreshCurrentFileNow', '_webBindCurrentFileNow',
		'_webDropCurrentFileNow', '_webForgetCurrentFileNow', '_webDetachCurrentFile', '_webAcceptOpenedDocument',
		'_webSaveInPlace', '_createWebPlatform', '_createBenchPlatform',
	]) out = dropFn(out, fn);
	const proStart = out.indexOf("\tconst _defaultProState = RapierPro.createProState('', '');");
	const insetsStart = out.indexOf('\tfunction _applyNativeWindowInsets(value)');
	if (proStart < 0 || insetsStart < proStart) throw new Error('ios-split: missing native pro span');
	out = out.slice(0, proStart) +
		"\tconst _defaultProState = Object.freeze({ available: false, unlocked: false, billingStatus: 'unavailable', purchasePending: false, message: '' });\n" +
		"\tfunction _nativeProAuthority() { return false; }\n" +
		"\tfunction _normalizeProState() { return _defaultProState; }\n" +
		"\tfunction _currentProState() { return _defaultProState; }\n" +
		"\tfunction _emitPro() {}\n\n" +
		out.slice(insetsStart);
	out = mustReplace(out, /\t\t_nativeHostRuntime\.state\.launcherIcon =[\s\S]*?: \{ color: 'black' \};\n/, '', 'platform:applyLauncherIcon');
	out = mustReplace(out, "\t\t\t\t_nativeApplyAccent(state && state.accent);\n", '', 'platform:callApplyAccent');
	const callProStart = out.indexOf('\tfunction _callPro(operation, args)');
	const nativeIntakeStart = out.indexOf('\tasync function _nativeRequestIntake(operation, args, purpose)');
	if (callProStart < 0 || nativeIntakeStart < callProStart) throw new Error('ios-split: missing callPro..speedracer span');
	out = out.slice(0, callProStart) + out.slice(nativeIntakeStart);
	const webProStart = out.indexOf("\tconst _WEB_PRO_STORAGE_KEY = 'rapier:pro:license';");
	const nativeResRead = out.indexOf('\tfunction _nativeResourceRead(id)');
	if (webProStart < 0 || nativeResRead < webProStart) throw new Error('ios-split: missing webPro span');
	out = out.slice(0, webProStart) + out.slice(nativeResRead);
	out = mustReplace(out, "get paints() { return environment.app !== 'rapier'; },", "get paints() { return true; },", 'platform:paints');
	out = mustReplace(out, /get updateEngine\(\) \{ return [\s\S]*?: ''; \},/, "get updateEngine() { return ''; },", 'platform:updateEngine');
	out = mustReplace(
		out,
		/get originalFolder\(\) \{ return _nativeCapability\('originalFolder'\) \? Object\.freeze\(\{\n\t\t\t\tchoose: \(\) => _nativeHostCall\('folder\.choose', \{\}, 120000\),\n\t\t\t\tcall: \(token, method, args\) => _nativeHostCall\('folder\.call', \{token, method, args\}\),\n\t\t\t\tclose: token => _nativeHostCall\('folder\.close', \{token\}\),\n\t\t\t\}\) : null; \},/,
		"get originalFolder() { return _nativeCapability('originalFolder') ? Object.freeze({\n\t\t\t\tchoose: args => _nativeHostCall('folder.choose', args || {}, 120000),\n\t\t\t\tremembered: () => _nativeHostCall('folder.remembered', {}),\n\t\t\t\tcall: (token, method, args) => _nativeHostCall('folder.call', {token, method, args}),\n\t\t\t\tclose: token => _nativeHostCall('folder.close', {token}),\n\t\t\t}) : null; },",
		'platform:originalFolder'
	);
	out = mustReplace(
		out,
		/get syncTransport\(\) \{[\s\S]*?\} : null;\n\t\t\t\},/,
		"get syncTransport() {\n\t\t\t\treturn _nativeCapability('syncTransport') ? function (operation, args) {\n\t\t\t\t\tconst name = String(operation || '');\n\t\t\t\t\treturn _nativeHostCall(name.startsWith('sync.') ? name : 'sync.' + name, args || {}, 600000);\n\t\t\t\t} : null;\n\t\t\t},",
		'platform:syncTransport'
	);
	for (const line of [
		"\t\t\tget notesBackup() { return method('notesBackup'); },\n",
		"\t\t\tget requestNotesRole() { return method('requestNotesRole'); },\n",
		"\t\t\tget pinNote() { return method('pinNote'); },\n",
		"\t\t\tget noteOpened() { return method('noteOpened'); },\n",
		"\t\t\tget noteGone() { return method('noteGone'); },\n",
		"\t\t\tget voiceBegin() { return method('voiceBegin'); },\n",
		"\t\t\tget voicePcm() { return method('voicePcm'); },\n",
		"\t\t\tget voicePause() { return method('voicePause'); },\n",
		"\t\t\tget voiceEnd() { return method('voiceEnd'); },\n",
		"\t\t\tget voiceDialog() { return method('voiceDialog'); },\n",
		"\t\t\tget openSync() { return method('openSync'); },\n",
		"\t\t\tget storageReport() { return method('storageReport'); },\n",
		"\t\t\tget storageClearTemporary() { return method('storageClearTemporary'); },\n",
		"\t\t\tget storageCancel() { return method('storageCancel'); },\n",
		"\t\t\tget openAppStorage() { return method('openAppStorage'); },\n",
		"\t\t\tget reviewSaved() { return method('reviewSaved'); },\n",
		"\t\t\tget reviewFinished() { return method('reviewFinished'); },\n",
		"\t\t\tget launcherIcon() { return method('launcherIconState'); },\n",
		"\t\t\tget setLauncherIcon() { return method('setLauncherIcon'); },\n",
	]) out = mustReplace(out, line, '', 'platform:portGetter:' + line.trim());
	for (const optLine of [
		"\t\t\tget purchase() { return method('purchasePro'); },\n",
		"\t\t\tget restore() { return method('restorePro'); },\n",
		"\t\t\tget entry() { return raw.proEntry === true; },\n",
		"\t\t\tget redeemPage() { return method('redeemPagePro'); },\n",
		"\t\t\tget review() { return method('reviewPro'); },\n",
		"\t\t\tget supportState() { return method('supportState'); },\n",
		"\t\t\tget supportPurchase() { return method('supportPurchase'); },\n",
	]) out = out.replace(optLine, '');
	const nativePlatIdx = out.indexOf('function _createNativePlatform()');
	if (nativePlatIdx < 0) throw new Error('ios-split: missing _createNativePlatform');
	const dropNativePropIfPresent = header => {
		const idx = out.indexOf(header, nativePlatIdx);
		if (idx < 0) return false;
		let lineStart = out.lastIndexOf('\n', idx) + 1;
		const brace = out.indexOf('{', idx);
		const nl = out.indexOf('\n', idx);
		let end;
		if (brace >= 0 && (nl < 0 || brace < nl + 40)) {
			end = findBraceEnd(out, brace);
			while (end < out.length && (out[end] === ' ' || out[end] === '\t')) end++;
			if (out[end] === ',') end++;
			if (out[end] === '\n') end++;
		} else {
			end = nl < 0 ? out.length : nl + 1;
		}
		out = out.slice(0, lineStart) + out.slice(end);
		return true;
	};
	for (const h of [
		'get supportState()', 'get supportPurchase()', 'get reviewSaved()', 'get reviewFinished()',
		'get authorizeWaterPro()', 'get readWaterPalettes()', 'get writeWaterPalettes()', 'get shareWaterVideo()',
		'get purchasePro()', 'get restorePro()', 'get proEntry()', 'get redeemPagePro()', 'redeemPagePro:',
		'get refreshPro()', 'refreshPro:', 'get reviewPro()', 'reviewPro:',
	]) dropNativePropIfPresent(h);
	const waterAnchor = out.indexOf('get waterProAvailable()', nativePlatIdx);
	if (waterAnchor < 0) throw new Error('ios-split: missing waterProAvailable');
	const waterStart = out.lastIndexOf('\n', waterAnchor) + 1;
	let cutEnd = findBraceEnd(out, out.indexOf('{', waterAnchor));
	while (cutEnd < out.length && (out[cutEnd] === ' ' || out[cutEnd] === '\t')) cutEnd++;
	if (out[cutEnd] === ',') cutEnd++;
	if (out[cutEnd] === '\n') cutEnd++;
	const iosWaterBlock = `\t\t\tget waterProAvailable() { return true; },
\t\t\tauthorizeWaterPro: function () { return Promise.resolve({authorized: true}); },
\t\t\treadWaterPalettes: function () {
\t\t\t\ttry {
\t\t\t\t\tvar raw = typeof localStorage !== 'undefined' && localStorage ? localStorage.getItem('rapier:draw.water.palettes') : null;
\t\t\t\t\tif (raw) {
\t\t\t\t\t\tvar parsed = JSON.parse(raw);
\t\t\t\t\t\tif (parsed && typeof parsed.revision === 'string' && Array.isArray(parsed.palettes)) return Promise.resolve(structuredClone(parsed));
\t\t\t\t\t}
\t\t\t\t} catch (_) {}
\t\t\t\treturn Promise.resolve({ revision: 'ios-0', palettes: [] });
\t\t\t},
\t\t\twriteWaterPalettes: async function (value) {
\t\t\t\tvar current = await this.readWaterPalettes();
\t\t\t\tvar expected = value && typeof value.revision === 'string' ? value.revision : '';
\t\t\t\tif (expected && current.revision !== expected) throw new Error('This palette changed. Open Palettes again.');
\t\t\t\tvar nextNum = (Number(String(current.revision).replace(/^ios-/, '')) || 0) + 1;
\t\t\t\tvar next = { revision: 'ios-' + nextNum, palettes: Array.isArray(value?.palettes) ? structuredClone(value.palettes) : [] };
\t\t\t\ttry { if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem('rapier:draw.water.palettes', JSON.stringify(next)); } catch (_) {}
\t\t\t\treturn structuredClone(next);
\t\t\t},
\t\t\tshareWaterVideo: async function (blob, name, options) {
\t\t\t\tif (!(blob instanceof Blob) || blob.type !== 'video/mp4' || blob.size === 0 || blob.size > 64 * 1024 * 1024) throw new Error('The video is too large to share.');
\t\t\t\tvar fileName = name || 'painting.mp4';
\t\t\t\tif (_nativeCapability('share')) {
\t\t\t\t\tvar fingerprint = await _blobFingerprint(blob);
\t\t\t\t\tvar result = await _sendNativeTransfer('waterVideo', blob, fileName, 'video/mp4', options || {},
\t\t\t\t\t\t'water-video-' + Date.now().toString(36) + '-' + (++_nativeSaveRuntime.sequence).toString(36), fingerprint);
\t\t\t\t\tif (result?.shared === true) return true;
\t\t\t\t}
\t\t\t\tif (_nativeCapability('artifactExport')) {
\t\t\t\t\tvar saved = await _nativeExportArtifact(blob, fileName, Object.assign({ mime: 'video/mp4' }, options || {}));
\t\t\t\t\tif (saved?.cancelled === true) throw Object.assign(new Error('Sharing was canceled.'), {name: 'AbortError'});
\t\t\t\t\treturn true;
\t\t\t\t}
\t\t\t\tthrow new Error('The video could not be shared.');
\t\t\t},\n`;
	out = out.slice(0, waterStart) + iosWaterBlock + out.slice(cutEnd);
	for (const methodHeader of [
		'launcherIconState: function ()',
		'setLauncherIcon: function (color)',
		'get resourceRemove()',
		'get partEnsure()',
		'get storageReport()',
		'get storageClearTemporary()',
		'get storageCancel()',
		'get openAppStorage()',
		'get notesBackup()',
		'get pinNote()',
		'get noteOpened()',
		'get noteGone()',
		'get voiceBegin()',
		'get voicePcm()',
		'get voicePause()',
		'get voiceDialog()',
		'get voiceEnd()',
		'get requestNotesRole()',
		'get openSync()',
	]) out = dropObjectMethod(out, methodHeader);
	out = mustReplace(
		out,
		/\tconst appPreferences = new Map\(\);[\s\S]*?\n\t(?:if \([^\n]*\) )?Object\.freeze\(rawPlatform\);/,
		'\tconst rawPlatform = _createNativePlatform();\n\tObject.freeze(rawPlatform);',
		'platform:rawPlatform'
	);
	return neutraliseAppsAndBenchFlags(out);
}

function splitRuntimeLoader(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = mustReplace(out, "document.querySelector('body > script[type=\"application/speedracer-app+json\"]')", 'null', 'loader:speedracer');
	out = out.replaceAll('globalThis.RapierAndroidWorkerSources', 'null');
	out = out.replaceAll('navigator.serviceWorker?.controller', 'false');
	out = out.replaceAll('globalThis.RapierBenchSession.startEditor?.()', 'undefined');
	out = out.replaceAll("'rapier-phone-bench-runtime'", "''");
	out = out.replaceAll("'rapier-apps-runtime'", "''");
	return out;
}

function splitStartupRelease() {
	return "globalThis.RapierStartupRelease = (() => { const release = '__RAPIER_BOOT_ID__'; let terminal = ''; const settle = state => { if (!terminal) terminal = state; }; return Object.freeze({release, ready() { settle('ready'); }, failed() { settle('failed'); }}); })();\n";
}

function splitPluginLoader(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = mustReplace(out, "var MERMAID_FONT_FAMILY = 'Geist, system-ui, sans-serif';", "var MERMAID_FONT_FAMILY = '-apple-system, BlinkMacSystemFont, system-ui, sans-serif';", 'plugin-loader:mermaidFont');
	out = out.replace(/var storeUrl = 'https:\/\/apps\.microsoft\.com\/detail\/[^']+';/g, "var storeUrl = '';");
	out = out.replace(/var playUrl = 'https:\/\/play\.google\.com\/store\/apps\/details\?id=[^']+';/g, "var playUrl = '';");
	out = out.replace(/if \(typeof location !== 'undefined' && location\.origin === 'https:\/\/rapier\.website' && typeof navigator !== 'undefined' && navigator\.serviceWorker[\s\S]*?\n\t\t\}/, '');
	return out;
}

export function iosSplitPluginUrls(text) {
	return text.replaceAll('https://rapier.website/plugins/', '/plugins/');
}

export function iosSplitUiHtml(ui) {
	let out = ui;
	const freeWritingControls =
		'<div class="settings-action-row" style="flex-direction:column;gap:var(--space-2)">' +
		'<div class="theme-switcher theme-switcher--joined theme-switcher--onoff" id="switch-focus" data-switch="focus" data-switch-label="Sentence focus" data-on="true" data-off="false" role="group" aria-label="sentence focus" style="width:100%">' +
		'<button type="button" class="theme-switcher__btn onoff-btn" data-action="switch" data-value="true" role="switch" aria-checked="false" style="flex:1;width:auto">SENTENCE FOCUS: OFF</button>' +
		'</div>' +
		'<div class="theme-switcher theme-switcher--joined theme-switcher--onoff" id="switch-typewriter" data-switch="typewriter" data-switch-label="Typewriter scrolling" data-on="true" data-off="false" role="group" aria-label="typewriter scrolling" style="width:100%">' +
		'<button type="button" class="theme-switcher__btn onoff-btn" data-action="switch" data-value="true" role="switch" aria-checked="false" style="flex:1;width:auto">TYPEWRITER SCROLLING: OFF</button>' +
		'</div>' +
		'<div class="settings-action-row">' +
		'<button type="button" class="settings-action-btn" id="settings-default-document-font" data-action="default-document-font" aria-haspopup="dialog">default document font</button>' +
		'</div>' +
		'</div>';
	out = mustReplace(
		out,
		/<div class="settings-disclosure-shell" id="settings-pro-section">[\s\S]*?(?=<div class="settings-disclosure-shell" id="settings-storage-section")/,
		freeWritingControls,
		'ui:proSection'
	);
	out = mustReplace(
		out,
		/<div class="settings-disclosure-shell" id="settings-storage-section"[\s\S]*?(?=<div class="settings-disclosure-shell" id="settings-plugins-section">)/,
		'',
		'ui:androidStorageSection'
	);
	out = out.replace(/<div class="license-row" id="licenses-android-ui"[^>]*>[\s\S]*?<\/div>\n?/g, '');
	out = out.replace(/<div class="license-row" id="licenses-android-billing"[^>]*>[\s\S]*?<\/div>\n?/g, '');
	out = out.replace(/<a[^>]*\bid="licenses-commercial"[^>]*>[\s\S]*?<\/a>\.?\n?/g, '');
	out = out.replace(' Lifetime commercial licenses offer alternative terms.', '');
	out = out.replace(/<p>[^<]*mcp\.rapier\.website[\s\S]*?<\/p>\s*/g, '');
	out = out.replace(/<p>[^<]*<a href="https:\/\/mcp\.rapier\.website\/oauth\/disconnect"[\s\S]*?<\/p>\s*/g, '');
	out = out.replace(/<button[^>]*\bid="share-live-document"[^>]*>[\s\S]*?<\/button>\s*/g, '');
	out = out.replace(/<button[^>]*\bid="share-agent"[^>]*>[\s\S]*?<\/button>\s*/g, '');
	return out;
}

function splitEngineJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = replaceFnBody(out, '_rapierProFeatures', '{ return []; }');
	out = replaceFnBody(out, '_rapierProFeaturesHere', '{ return []; }');
	out = replaceFnBody(out, '_rapierProEntry', '{ return false; }');
	out = replaceFnBody(out, '_rapierProStore', "{ return ''; }");
	out = replaceFnBody(out, '_rapierProUnlocked', '{ return true; }');
	out = replaceFnBody(out, '_rapierFeatureAllowedForPlatform', '{ return true; }');
	out = replaceFnBody(out, '_rapierFeatureAllowed', '{ return true; }');
	out = replaceFnBody(out, '_rapierRequireFeature', '{ return true; }');
	out = replaceFnBody(out, '_rapierAndroidBrowser', '{ return false; }');
	out = replaceFnBody(out, '_rapierOfferAndroidApp', '{ return false; }');
	out = replaceFnBody(out, '_rapierAndroidReinstallNotice', '{}');
	out = mustReplace(out, "\t_rapierAndroidReinstallNotice();\n", '', 'engine:callReinstall');
	out = replaceFnBody(out, '_rapierStorageOpenAndroid', '{}');
	out = mustReplace(
		out,
		/\t\t'# ' \+ _rapierFormatColorRun\('#04917a', 'get rapier'\),[\s\S]*?mcp\.rapier\.website\/mcp` with any agent\.",\n\t\t"",\n/,
		'',
		'engine:welcomeStoreAndDoorSection'
	);
	out = mustReplace(out, '\t\t"- [Agents](#agents)",\n', '', 'engine:welcomeContentsAgents');
	out = mustReplace(
		out,
		'"Convert at [rapier.website/jxl](https://rapier.website/jxl) or with [JPEG XL Converter for Windows](https://apps.microsoft.com/detail/9N1WNXSD3Z1H). In Rapier, open **Settings** and pick 🖼️ **JPEG XL**."',
		'"Convert at [rapier.website/jxl](https://rapier.website/jxl). In Rapier, open **Settings** and pick 🖼️ **JPEG XL**."',
		'engine:welcomeJxl'
	);
	out = out.replace(/\t\t"On Android, Sync works through the optional \*\*Rapier Sync\*\* app[^\n]+\n/, '');
	out = mustReplace(
		out,
		' In the Android app, a saved file then saves itself a moment after you stop typing.',
		'',
		'engine:welcomeAndroidAutosave'
	);
	out = mustReplace(
		out,
		/\t\t"---",\n\t\t"",\n\t\t"## Agents",[\s\S]*?\[agent-diagram\] <!--md-layout:v1 width=100%-->",\n\t\t"",\n/,
		'',
		'engine:welcomeAgentsSection'
	);
	out = mustReplace(
		out,
		/\t\t"&nbsp;",\n\t\t"",\n\t\t"\*\*More free apps\*\*",[\s\S]*?many other audio formats\.",\n\t\t"",\n/,
		'',
		'engine:welcomeMoreApps'
	);
	const proRenderStart = out.indexOf('\trefs.proSection.hidden = !facts.androidPro;');
	const mathRenderStart = out.indexOf('\trefs.mathAction.hidden = _rapierUiMath.installed();');
	if (proRenderStart < 0 || mathRenderStart < proRenderStart) throw new Error('ios-split: missing renderSettings pro block');
	const freeFeaturesRender = `\tfor (const name of ['layout', 'plugins']) {
\t\tconst controls = document.getElementById('settings-' + name + '-controls'), open = controls?.dataset.open === 'true';
\t\tif (!controls) continue;
\t\tcontrols.inert = !open;
\t\tfor (const button of document.querySelectorAll('[aria-controls="' + controls.id + '"]')) button.setAttribute('aria-expanded', open ? 'true' : 'false');
\t}
\trefs.focusSwitch.hidden = false;
\t_rapierFocusApply(!!RapierPreferences.read('focus'));
\trenderSwitch(refs.focusSwitch, document.documentElement.hasAttribute('data-focus'));
\tif (refs.statRead.hidden) { refs.statRead.hidden = refs.statReadLabel.hidden = false; renderStats(); }
\trefs.typewriterSwitch.hidden = false;
\tconst typewriter = !!RapierPreferences.read('typewriter');
\tif (_rapierKeyboardRuntime.typewriter !== typewriter) { _rapierKeyboardRuntime.typewriter = typewriter; _rapierScheduleKeyboardAccommodation(); }\n\n`;
	out = out.slice(0, proRenderStart) + freeFeaturesRender + out.slice(mathRenderStart);
	const uiProStart = out.indexOf('const _rapierUiPro = {');
	const mitStart = out.indexOf('function _rapierUiResolveConfirm(accepted)');
	if (uiProStart < 0 || mitStart < uiProStart) throw new Error('ios-split: missing _rapierUiPro span');
	out = out.slice(0, uiProStart) +
		"const _rapierUiPro = Object.freeze({ supported: false, unlocked: true, busy: false, iconBusy: false, launcherIcon: 'black', feature: '', returnFocus: null, returnSurface: '', apply() { _rapierDocumentFonts.preferenceChanged(); _rapierApplyDocumentSettings(); renderSettings(); }, applyIconState() {}, selectIcon() {}, purchase() {}, redeemPage() {}, restore() {} });\n" +
		"function renderProSheet() {}\n" +
		"function _rapierUiCloseProSheet() { return false; }\n\n" +
		out.slice(mitStart);
	out = mustReplace(
		out,
		/\tconst commercialLink = document\.getElementById\('licenses-commercial'\);[\s\S]*?\t\}\n/,
		'',
		'engine:commercialLink'
	);
	out = mustReplace(
		out,
		"\tfocusSwitch: 'switch-focus', typewriterSwitch: 'switch-typewriter', proSection: 'settings-pro-section', proTitle: 'settings-pro-title', proControls: 'settings-pro-controls',\n\tproActions: 'pro-status-actions', proBugReport: 'pro-bug-report-row',",
		"\tfocusSwitch: 'switch-focus', typewriterSwitch: 'switch-typewriter',",
		'engine:uiRefsPro'
	);
	out = mustReplace(
		out,
		"\tlicensesAndroidUi: 'licenses-android-ui', licensesAndroidBilling: 'licenses-android-billing', licensesCommercial: 'licenses-commercial',\n",
		'',
		'engine:uiRefsAndroid'
	);
	out = mustReplace(
		out,
		"\t['licensesAndroidUi', _rapierUiAndroid],\n\t['licensesAndroidBilling', _rapierUiAndroid],\n\t// Store apps link to no outside purchase (Play and App Store rules).\n\t['licensesCommercial', _rapierUiSells],\n",
		'',
		'engine:uiVisibleAndroid'
	);
	out = mustReplace(
		out,
		"\trefs.proIconBtn = refs.proControls.querySelector('[data-action=\"icon-colour\"]');\n\trefs.proIconRow = refs.proIconBtn.parentElement;\n",
		'',
		'engine:mountProIcon'
	);
	out = out.replace("\twindow.addEventListener('rapier:launcher-icon-changed', event => _rapierUiPro.applyIconState(event.detail));\n", '');
	out = out.replace("\twindow.addEventListener('rapier:pro-changed', () => _rapierUiPro.apply());\n", '');
	out = out.replace("\twindow.rapierProOpen = feature => _rapierUiOpenProSheet({ feature: String(feature || ''), source: 'native' });\n", '');
	out = mustReplace(out, /androidPro:\s*!!\([^\n]+\),/, 'androidPro: false,', 'engine:factsAndroidPro');
	return out;
}

function splitSheetsJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = mustReplace(out, /const _sheetsWindowsProTerms = app => `[^`]+`;/, "const _sheetsWindowsProTerms = () => '';", 'sheets:windowsProTerms');
	out = out.replace(/const _RAPIER_COMMERCIAL_CONFIG = [^\n]+;\n/, 'const _RAPIER_COMMERCIAL_CONFIG = null;\n');
	for (const fn of ['_sheetsEnsureProOverlay', '_sheetsEnsureCommercialOverlay', '_sheetsEnsureIconColourOverlay']) {
		if (findFn(out, fn)) out = replaceFnBody(out, fn, '{ return null; }');
	}
	out = replaceFnBody(out, '_sheetsOpenProSheet', '{ return false; }');
	out = replaceFnBody(out, '_sheetsRenderProSheet', '{}');
	return out;
}

function splitInfoJs(text) {
	let out = text;
	out = out.replace(/\s*'YOUR AGENT — Hands the document to your AI assistant\.',/, '');
	out = mustReplace(out, /\s*pro: window\.RapierPlatform\?\.environment\?\.id === 'web'[\s\S]*?'RESTORE PURCHASE — Use the Google Play account you bought with\.'\],/, '', 'info:pro');
	return out;
}

function splitUiOpenJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = replaceFnBody(out, '_rapierUiOpenProSheet', '{ return false; }');
	out = replaceFnBody(out, '_rapierUiOpenIconColour', '{}');
	out = mustReplace(
		out,
		/\tif \(name === 'commercial' && !document\.getElementById\('commercial-overlay'\)\) \{[\s\S]*?\t\treturn;\n\t\}\n/,
		"\tif (name === 'commercial') return;\n",
		'ui-open:commercial'
	);
	return out;
}

function splitPopJs(text) {
	let out = text;
	if (findFn(out, '_rapierAdultGate')) out = replaceFnBody(out, '_rapierAdultGate', '{ return Promise.resolve(true); }');
	out = out.replace(/globalThis\.RapierAdultGate = Object\.freeze\(\{check: _rapierAdultGate\}\);\n?/, '');
	return out;
}

function splitToolFooterJs(text) {
	return mustReplace(
		text,
		/\tconst environment = globalThis\.RapierPlatform\?\.environment;[\s\S]*?\t\}\n/,
		'',
		'tool-footer:coffee'
	);
}

function splitSharePartJs(text) {
	let out = text;
	out = mustReplace(
		out,
		/\t\tconst live = choice\('', '', 'Collaborate live'[\s\S]*?group\('more', live, quote, choice\('share-choice', 'agent', 'Your agent', '', 'share-agent', 'Share document with your AI assistant\.'\), sendBack\);\n\t\tconst wear = \(\) => \{[\s\S]*?\t\t\}\);\n/,
		"\t\tgroup('more', quote, sendBack);\n",
		'share-part:moreGroup'
	);
	return out;
}

function splitLiveJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = out.replaceAll('https://mcp.rapier.website/mcp', '');
	return out;
}

function splitWaterProJs(text) {
	let out = text;
	out = replaceFnBody(out, '_rapierWaterCarriedHost', "{ return ''; }");
	out = replaceFnBody(out, '_rapierWaterProAvailable', '{ return true; }');
	out = replaceFnBody(out, '_rapierWaterProOffered', '{ return false; }');
	out = replaceFnBody(out, '_rapierWaterProLocked', '{ return false; }');
	out = replaceFnBody(out, '_rapierWaterProFree', '{ return true; }');
	out = replaceFnBody(out, '_rapierWaterChoiceLocked', '{ return false; }');
	return out;
}

function splitDrawFiles(rel, text) {
	let out = neutraliseAppsAndBenchFlags(text);
	if (rel === 'draw/controls.js') {
		out = out.replaceAll('globalThis.RapierPro.proStateUnlocked(platform.pro.state())', 'true');
		out = out.replaceAll('globalThis.RapierPro.proStateUnlocked(raw)', 'true');
		out = out.replaceAll('globalThis.RapierPro.proStateWaits(raw)', 'false');
	} else if (rel === 'draw/draw.js') {
		out = out.replace(/globalThis\.RapierDocumentPort\?\.offerAndroidApp\([^\n]+\);/g, 'void 0;');
		out = out.replace(/const RAPIER_WATERCOLOR_PRO_CHOICES = [\s\S]*?;\n/, "const RAPIER_WATERCOLOR_PRO_CHOICES = '';\n");
		out = replaceFnBody(out, '_rapierWatercolorDemo', '{ return false; }');
		out = replaceFnBody(out, '_rapierWatercolorBuy', '{ return true; }');
		out = replaceFnBody(out, '_rapierWatercolorProOffer', '{}');
	} else if (rel === 'draw/water-tool.js') {
		out = replaceFnBody(out, '_rapierWaterWebSite', '{ return false; }');
		out = replaceFnBody(out, '_rapierWaterMoreInApps', '{ return null; }');
	} else if (rel === 'draw/watercolor-order.mjs') {
		out = out.replace('globalThis.RapierProducts?.WATERCOLOR_FREE?.[app] || WATERCOLOR_FREE[app]', 'WATERCOLOR_FREE[app]');
	} else if (rel === 'draw/watercolor-page.js') {
		out = out.replace(/Object\.freeze\(\{label: 'Windows', href: 'https:\/\/apps\.microsoft\.com\/[^']+'\}\),?\s*/, '');
	} else if (rel === 'jxl/view.js') {
		out = out.replace(/const ANDROID_APP = '[^']+';\n/, '');
		out = out.replace(/const android = typeof _rapierAndroidBrowser[\s\S]*?: \[\];/, 'const android = [];');
	}
	return out;
}

function splitNotesDoorJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = mustReplace(
		out,
		"if (_rapierNotesDoorsShown && _rapierNotesPart && globalThis.RapierPlatform?.environment?.id === 'web') return;",
		"if (_rapierNotesDoorsShown && _rapierNotesPart && ['web', 'ios'].includes(globalThis.RapierPlatform?.environment?.id)) return;",
		'notes-door:repaintGuard'
	);
	out = mustReplace(
		out,
		"(_rapierBareLaunch() && RapierPreferences.read('lastMode') === 'notes')",
		"(_rapierBareLaunch() && (RapierPreferences.read('lastMode') === 'notes' || !RapierPreferences.chosen('lastMode')))",
		'notes-door:firstLaunch'
	);
	out = mustReplace(
		out,
		"const sync = document.getElementById('notes-sync-btn'); if (sync) sync.hidden = !reachable;",
		"const sync = document.getElementById('notes-sync-btn'); if (sync) sync.hidden = true;",
		'notes-door:hideUnregisteredCloudflareBeforeBoot'
	);
	out = mustReplace(
		out,
		"const beta = document.getElementById('notes-sync-beta'); if (beta) beta.hidden = android;",
		"const beta = document.getElementById('notes-sync-beta'); if (beta) beta.hidden = true;",
		'notes-door:hideBetaCaption'
	);
	return out;
}

function splitNotesJs(text) {
	let out = neutraliseAppsAndBenchFlags(text);
	out = dropObjectMethod(out, 'async restoreAndroid()');
	out = out.replace('\t\t\t\t\tawait this.restoreAndroid();\n', '');
	out = out.replace("const systemBackup = kind === 'native' && globalThis.RapierPlatform?.host?.notesBackup ? ' ' + _rapierNotesAndroidBackupSentence() : '';", "const systemBackup = '';");
	out = out.replace(/if \(_rapierNotesStore\.native && typeof globalThis\.RapierPlatform\?\.host\?\.notesBackup === 'function'\) \{[\s\S]*?\n\t\}/, '');
	out = out.replace(/if \(_rapierNotesStore\.native && globalThis\.RapierPlatform\?\.host\?\.notesBackup\) \{[\s\S]*?\n\t\}/, '');
	out = out.replace(/if \(globalThis\.RapierPlatform\?\.host\?\.requestNotesRole\)[^\n]+\n/, '');
	out = out.replace(/const homePin = typeof globalThis\.RapierPlatform\?\.host\?\.pinNote === 'function'[^\n]+\n/, 'const homePin = [];\n');
	out = out.replace(/if \(entry && !await globalThis\.RapierPlatform\?\.host\?\.pinNote\?\.\([^\n]+\n/, '');
	if (findFn(out, '_rapierNotesExportAndroidBackup')) out = replaceFnBody(out, '_rapierNotesExportAndroidBackup', '{}');
	if (findFn(out, '_rapierNotesAndroidBackupSentence')) out = replaceFnBody(out, '_rapierNotesAndroidBackupSentence', "{ return ''; }");
	out = out.replace(/await RapierPlatform\.host\.requestNotesRole\(\)/g, 'null');
	out = mustReplace(
		out,
		"(RapierPreferences.read('lastMode') === 'notes' || RAPIER_NOTES_DOOR_AT_BIRTH)",
		"(RapierPreferences.read('lastMode') === 'notes' || !RapierPreferences.chosen('lastMode') || RAPIER_NOTES_DOOR_AT_BIRTH)",
		'notes:firstLaunchOpen'
	);
	out = out.replaceAll(
		"syncAvailability?.({url: location.href, native: false,",
		"syncAvailability?.({url: 'https://rapier.website/notes', native: false,"
	);
	out = mustReplace(
		out,
		"b.hidden = !_rapierNotesSyncShown();",
		"b.hidden = !_rapierNotesSyncShown() || (!facts.connected && globalThis.RapierNotesSyncSession?.syncAvailability?.({url: 'https://rapier.website/notes', native: false, framed: false, verification: typeof _rapierNotesSyncUi === 'object' && _rapierNotesSyncUi?.verification?.() === true})?.ready !== true);",
		'notes:hideUnregisteredCloudflareBox'
	);
	out = mustReplace(
		out,
		/    if \(typeof host\?\.scheduleReminder !== 'function'\) \{ showToast\(set, 'info', null\); return; \}[\s\S]*?        showToast\('Reminder set\. Check Rapier’s notifications\.', 'info'\);\n    \}/,
		"    showToast(set, 'info', null);",
		'notes:androidReminderToast'
	);
	out = mustReplace(
		out,
		"if (navigator.onLine === false && ((options?.others && !(typeof window?.showDirectoryPicker === 'function')) || (!options?.others && !connected)))",
		"if (navigator.onLine === false && ((options?.others && !globalThis.RapierPlatform?.host?.originalFolder) || (!options?.others && !connected)))",
		'notes:offlineFolderSync'
	);
	return out;
}

function splitOriginalFolderIndex(text) {
	let out = text;
	out = mustReplace(
		out,
		'export async function remembered({handles = handleStore()} = {}) { return (await keptHandle(handles))?.name || null; }',
		'export async function remembered({handles = handleStore(), platform = globalThis.RapierPlatform} = {}) {\n  if (typeof platform?.host?.originalFolder?.remembered === "function") return (await platform.host.originalFolder.remembered())?.name || null;\n  return (await keptHandle(handles))?.name || null;\n}',
		'original-folder:remembered'
	);
	out = mustReplace(
		out,
		"export async function resume(platform = globalThis.RapierPlatform, {handles = handleStore()} = {}) {\n  if (platform?.environment?.id !== 'web') return {status: 'none'};",
		"export async function resume(platform = globalThis.RapierPlatform, {handles = handleStore()} = {}) {\n  const host = platform?.host?.originalFolder;\n  if (host) {\n    const selected = await host.choose({resume: true});\n    if (!selected || selected.cancelled || selected.status === 'none' || selected.status === 'denied') return {status: selected?.status || 'none'};\n    if (selected.status === 'unavailable') return Object.freeze(selected);\n    const call = async (method, args = {}) => { const reply = await host.call(selected.token, method, args); if (reply.error) throw fail(reply.error); return reply.value; };\n    const folder = new Folder(nativeTree(selected, call, () => host.close(selected.token)));\n    return Object.freeze({status: 'selected', folder, capabilities: folder.capabilities});\n  }\n  if (platform?.environment?.id !== 'web') return {status: 'none'};",
		'original-folder:resume'
	);
	return out;
}

function splitNotesLibraryJs(text) {
	return mustReplace(
		text,
		"if (globalThis.RapierPlatform?.environment?.id === 'web' || typeof globalThis.showDirectoryPicker === 'function') void _rapierOriginalFolderRemember();",
		"if (typeof _rapierBootFactsPublished !== 'undefined') _rapierBootFactsPublished.then(() => { if (globalThis.RapierPlatform?.host?.originalFolder) void _rapierOriginalFolderRemember(); });\nif (globalThis.RapierPlatform?.environment?.id === 'web' || typeof globalThis.showDirectoryPicker === 'function' || globalThis.RapierPlatform?.host?.originalFolder) void _rapierOriginalFolderRemember();",
		'library:rememberNative'
	);
}

function splitSyncWindowsMjs() {
	return `// SPDX-License-Identifier: AGPL-3.0-only
import {fail, refuse, asBytes} from './provider-http.mjs';
function publicStorageAddress(address) {
	if (!(address instanceof URL) || address.protocol !== 'https:' || address.username || address.password || address.port) return false;
	const host = address.hostname.toLowerCase();
	if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
	if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(host) || host.startsWith('[')) return false;
	return host.includes('.');
}

const CHUNK = 128 * 1024, MAX_BYTES = 150000000, ID = /^[a-f0-9]{32}$/, HEX = /^[a-f0-9]{64}$/;
const PLAIN_METHODS = Object.freeze(['GET', 'HEAD', 'PUT', 'POST', 'PATCH', 'DELETE', 'PROPFIND', 'MKCOL', 'REPORT']);
const utf8 = new TextEncoder();
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
const to64 = bytes => { let out = ''; for (let at = 0; at < bytes.length; at += 8192) out += String.fromCharCode(...bytes.subarray(at, at + 8192)); return btoa(out); };
function from64(text, expected) {
	if (typeof text !== 'string' || text.length !== Math.ceil(expected / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) refuse('response', 'the native transfer did not return complete bytes');
	const raw = atob(text), bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
	if (bytes.length !== expected || to64(bytes) !== text) refuse('response', 'the native transfer did not return complete bytes');
	return bytes;
}
function headerObject(value, address) {
	const source = new Headers(value), result = {};
	for (const [name, content] of source) {
		const allowedWebOrigin = name === 'origin' && content === 'https://rapier.website' && (
			(address?.origin === 'https://rapier.website' && address?.pathname?.startsWith('/api/github/oauth/')) ||
			(address?.origin === 'https://api.apple-cloudkit.com' && address?.pathname?.startsWith('/database/1/iCloud.website.rapier/')) ||
			(address?.origin === 'https://login.microsoftonline.com' && address?.pathname === '/common/oauth2/v2.0/token')
		);
		if (content.length > 16384 || (!allowedWebOrigin && ['cookie', 'cookie2', 'host', 'connection', 'content-length', 'proxy-authorization', 'referer', 'origin', 'transfer-encoding', 'upgrade', 'te'].includes(name))) refuse('authority', 'the native request contains a browser-owned header');
		result[name] = content;
	}
	if (Object.keys(result).length > 64) refuse('authority', 'the native request contains too many headers');
	return result;
}
function responseHeaders(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 64) refuse('response', 'the native response headers are invalid');
	let total = 0;
	for (const [name, content] of Object.entries(value)) {
		if (!/^[!#$%&'*+.^_\`|~0-9A-Za-z-]{1,128}$/.test(name) || typeof content !== 'string' || content.length > 16384 || /[\\x00-\\x08\\x0a-\\x1f\\x7f]/.test(content) || (total += name.length + content.length) > 128 * 1024) refuse('response', 'the native response headers are invalid');
	}
	return new Headers(value);
}
function exactId(value) { if (!ID.test(value || '')) refuse('response', 'the native host returned no transfer identity'); return value; }
async function boundedClose(action) {
	let timer;
	try { return await Promise.race([Promise.resolve().then(action), new Promise((_, reject) => { timer = setTimeout(() => reject(fail('timeout', 'the native cleanup was not acknowledged')), 1000); })]); }
	finally { clearTimeout(timer); }
}

export function createNativeSyncFetch({call, timeoutMs = 30000} = {}) {
	if (typeof call !== 'function') refuse('config', 'Sync failed. Try again.');
	return async function nativeSyncFetch(url, options = {}) {
		let address;
		try { address = new URL(String(url)); } catch { throw fail('authority', 'the storage address must be a public https server, with no name or password in it.'); }
		if (!publicStorageAddress(address) || address.hash)
			throw fail('authority', 'the storage address must be a public https server, with no name or password in it.');
		const method = String(options.method || 'GET').toUpperCase();
		if (!PLAIN_METHODS.includes(method)) refuse('authority', 'unsupported storage request method');
		const headers = headerObject(options.headers, address);
		if (options.redirect && !['error', 'manual'].includes(options.redirect) || options.credentials && options.credentials !== 'omit')
			refuse('authority', 'native requests neither follow redirects nor carry browser credentials');
		const body = options.body == null ? new Uint8Array() : typeof options.body === 'string' ? utf8.encode(options.body) : asBytes(options.body).slice();
		if (body.length > MAX_BYTES || ['GET', 'HEAD'].includes(method) && body.length) refuse('too_large', 'the native request body is invalid');
		let transfer = null, cancelled = false, timedOut = false, timer, rejectStop;
		const abortError = () => new DOMException('The request was aborted.', 'AbortError');
		const stop = new Promise((_, reject) => { rejectStop = reject; });
		const cancel = () => { cancelled = true; rejectStop(abortError()); if (transfer) void Promise.resolve().then(() => call('sync.http.cancel', {transfer})).catch(() => {}); };
		const signal = options.signal;
		if (signal?.aborted) throw abortError();
		signal?.addEventListener('abort', cancel, {once: true});
		timer = setTimeout(() => { timedOut = true; cancel(); }, timeoutMs);
		const check = () => { if (cancelled) throw abortError(); };
		const ask = (operation, args) => Promise.race([Promise.resolve().then(() => { check(); return call(operation, args); }), stop]);
		try {
			const sha256 = await Promise.race([digest(body), stop]); check();
			const begun = Promise.resolve().then(() => { check(); return call('sync.http.begin', {service: 'plain', purpose: 'plain', sourceReceipt: null, url: address.href, method, headers, size: body.length, sha256, maxBytes: MAX_BYTES, timeoutMs}); });
			begun.then(answer => { if (cancelled && ID.test(answer?.transfer || '')) void Promise.resolve().then(() => call('sync.http.cancel', {transfer: answer.transfer})).catch(() => {}); }, () => {});
			transfer = exactId((await Promise.race([begun, stop]))?.transfer);
			for (let offset = 0; offset < body.length; offset += CHUNK) {
				const bytes = body.subarray(offset, Math.min(body.length, offset + CHUNK));
				const answer = await ask('sync.http.write', {transfer, offset, bytes: to64(bytes)});
				if (answer?.offset !== offset + bytes.length) refuse('response', 'the native host did not receive the whole request');
			}
			const answer = await ask('sync.http.send', {transfer});
			if (!answer || answer.url !== address.href || answer.redirected !== false || !Number.isInteger(answer.status) || answer.status < 200 || answer.status > 599 ||
				!Number.isSafeInteger(answer.size) || answer.size < 0 || answer.size > MAX_BYTES || !HEX.test(answer.sha256 || ''))
				refuse('response', 'the native host did not return a complete response');
			const receivedHeaders = responseHeaders(answer.headers);
			const isRedirect = answer.status >= 300 && answer.status < 400 && answer.status !== 304 &&
				!(answer.status === 308 && !receivedHeaders.has('location'));
			if (isRedirect) {
				if (options.redirect === 'manual') {
					const response = new Response(null, {status: answer.status, headers: receivedHeaders});
					Object.defineProperty(response, 'url', {value: answer.url});
					return response;
				}
				refuse('redirect', 'the storage server redirected; credentials were not forwarded');
			}
			if (([204, 205, 304].includes(answer.status) || method === 'HEAD') && answer.size)
				refuse('response', 'the storage server returned an unexpected response body');
			const received = new Uint8Array(answer.size);
			for (let offset = 0; offset < received.length; offset += CHUNK) {
				const size = Math.min(CHUNK, received.length - offset), part = await ask('sync.http.read', {transfer, offset, size});
				if (part?.offset !== offset) refuse('response', 'the native response changed its byte position');
				received.set(from64(part.bytes, size), offset);
			}
			if (await Promise.race([digest(received), stop]) !== answer.sha256) refuse('response', 'the native response did not arrive whole');
			check();
			const response = new Response([204, 205, 304].includes(answer.status) || method === 'HEAD' ? null : received, {status: answer.status, headers: receivedHeaders});
			Object.defineProperty(response, 'url', {value: answer.url});
			return response;
		} catch (error) {
			if (timedOut) throw fail('timeout', 'the native request timed out');
			if (error?.name === 'AbortError' || error?.code) throw error;
			throw new TypeError('Failed to fetch');
		} finally {
			clearTimeout(timer); signal?.removeEventListener('abort', cancel);
			if (transfer) { try { await boundedClose(() => call('sync.http.close', {transfer})); } catch {} }
		}
	};
}

function brokerDomError(code) {
	if (code === 'missing') return new DOMException('Entry not found.', 'NotFoundError');
	if (code === 'not_directory' || code === 'not_file' || code === 'is_directory') return new DOMException('Entry type mismatch.', 'TypeMismatchError');
	if (code === 'symlink_refused' || code === 'escape_refused' || code === 'hardlink_refused' || code === 'revoked') return new DOMException('Access refused.', 'NotAllowedError');
	if (code === 'write_limit') return new DOMException('Storage quota exceeded.', 'QuotaExceededError');
	return new DOMException('Folder operation failed: ' + String(code || 'unavailable'), 'InvalidStateError');
}

export function createNativeFolderPicker(originalFolder) {
	if (!originalFolder || typeof originalFolder.choose !== 'function' || typeof originalFolder.call !== 'function') return null;
	const READ_CHUNK = 65536, WRITE_CHUNK = 8192;
	return async function pickNativeFolder() {
		const chosen = await originalFolder.choose({purpose: 'sync'});
		if (!chosen || chosen.cancelled === true) throw new DOMException('The user aborted a request.', 'AbortError');
		if (chosen.status === 'unavailable' || !chosen.token || !chosen.root?.id)
			throw fail('permission', 'rapier cannot change this folder. your notes are safe here.');
		const token = chosen.token, rootId = chosen.root.id, rootName = String(chosen.root.name || 'Rapier Notes');
		const call = async (method, args = {}) => {
			const answer = await originalFolder.call(token, method, args);
			if (answer && typeof answer.error === 'string' && answer.error) throw brokerDomError(answer.error);
			return answer?.value;
		};
		const releasePin = id => id && id !== rootId ? call('release', {ids: [id]}).catch(() => {}) : Promise.resolve();
		const resolveDirPin = async (dirPath, create = false) => {
			if (!dirPath) return {id: rootId, owned: false};
			if (!create) {
				const row = await call('lookup', {path: dirPath});
				if (row?.kind !== 'directory') { await releasePin(row?.id); throw brokerDomError('not_directory'); }
				return {id: row.id, owned: true};
			}
			let currentId = rootId, owned = false;
			for (const part of dirPath.split('/')) {
				let next;
				try { next = await call('mkdir', {id: currentId, name: part}); }
				finally { if (owned) await releasePin(currentId); }
				currentId = next.id; owned = true;
			}
			return {id: currentId, owned};
		};
		const makeFileHandle = (dirPath, name) => {
			const fullPath = dirPath ? dirPath + '/' + name : name;
			return Object.freeze({
				kind: 'file',
				name,
				async getFile() {
					const row = await call('lookup', {path: fullPath});
					if (row?.kind !== 'file') { await releasePin(row?.id); throw brokerDomError('not_file'); }
					let readToken = null;
					try {
						const started = await call('readStart', {id: row.id});
						readToken = started.read;
						const size = Number(started.size || 0), out = new Uint8Array(size);
						for (let offset = 0; offset < size; offset += READ_CHUNK) {
							const length = Math.min(READ_CHUNK, size - offset);
							const chunk = await call('readChunk', {read: readToken, offset, length});
							out.set(from64(chunk.data, length), offset);
						}
						const lastModified = Number(started.mtimeMs || 0);
						return Object.freeze({size, lastModified, arrayBuffer: async () => out.buffer.slice(out.byteOffset, out.byteLength + out.byteOffset)});
					} finally {
						if (readToken) await call('readClose', {read: readToken}).catch(() => {});
						await releasePin(row.id);
					}
				},
				async createWritable() {
					const parent = await resolveDirPin(dirPath, true);
					let fileId = null, writeToken = null, staged = new Uint8Array(0);
					try {
						const found = await call('lookup', {path: fullPath}).catch(err => { if (err?.name === 'NotFoundError') return null; throw err; });
						if (found) {
							if (found.kind !== 'file') { await releasePin(found.id); throw brokerDomError('not_file'); }
							fileId = found.id;
						} else {
							const created = await call('create', {id: parent.id, name});
							fileId = created.id;
						}
					} finally { if (parent.owned) await releasePin(parent.id); }
					return Object.freeze({
						async write(data) {
							staged = data instanceof Uint8Array ? data : typeof data === 'string' ? utf8.encode(data) : new Uint8Array(data);
						},
						async truncate(size) {
							const len = Math.max(0, Math.min(staged.length, Number(size) || 0));
							staged = staged.subarray(0, len);
						},
						async close() {
							try {
								const sha = await digest(staged);
								writeToken = await call('writeStart', {id: fileId, size: staged.length, digest: sha});
								for (let offset = 0; offset < staged.length; offset += WRITE_CHUNK) {
									const slice = staged.subarray(offset, Math.min(staged.length, offset + WRITE_CHUNK));
									await call('writeChunk', {write: writeToken, offset, data: to64(slice)});
								}
								await call('writeFinish', {write: writeToken});
							} finally {
								if (writeToken) await call('writeClose', {write: writeToken}).catch(() => {});
								await releasePin(fileId);
							}
						},
						async abort() { await releasePin(fileId); },
					});
				},
			});
		};
		const makeDirHandle = (dirPath, name) => Object.freeze({
			kind: 'directory',
			name,
			queryPermission: async () => 'granted',
			requestPermission: async () => 'granted',
			async getDirectoryHandle(childName, options = {}) {
				const nextPath = dirPath ? dirPath + '/' + childName : childName;
				const pin = await resolveDirPin(nextPath, options.create === true);
				if (pin.owned) await releasePin(pin.id);
				return makeDirHandle(nextPath, childName);
			},
			async getFileHandle(childName, options = {}) {
				const fullPath = dirPath ? dirPath + '/' + childName : childName;
				const row = await call('lookup', {path: fullPath}).catch(err => { if (err?.name === 'NotFoundError') return null; throw err; });
				if (row) {
					const isFile = row.kind === 'file';
					await releasePin(row.id);
					if (!isFile) throw brokerDomError('not_file');
					return makeFileHandle(dirPath, childName);
				}
				if (options.create !== true) throw brokerDomError('missing');
				const parent = await resolveDirPin(dirPath, true);
				try {
					const created = await call('create', {id: parent.id, name: childName});
					await releasePin(created.id);
				} finally { if (parent.owned) await releasePin(parent.id); }
				return makeFileHandle(dirPath, childName);
			},
			async removeEntry(childName, options = {}) {
				const parent = await resolveDirPin(dirPath, false);
				try { await call('remove', {id: parent.id, name: childName, recursive: options.recursive === true}); }
				finally { if (parent.owned) await releasePin(parent.id); }
			},
			async *entries() {
				const pin = await resolveDirPin(dirPath, false);
				let cursor = null;
				try {
					cursor = await call('listStart', {id: pin.id});
					for (;;) {
						const page = await call('listNext', {cursor, limit: 128});
						for (const item of page.entries || []) {
							const handle = item.kind === 'directory'
								? makeDirHandle(dirPath ? dirPath + '/' + item.name : item.name, item.name)
								: makeFileHandle(dirPath, item.name);
							yield [item.name, handle];
						}
						if (page.done) break;
					}
				} finally {
					if (cursor) await call('listClose', {cursor}).catch(() => {});
					if (pin.owned) await releasePin(pin.id);
				}
			},
			[Symbol.asyncIterator]() { return this.entries(); },
			async *values() { for await (const [, h] of this.entries()) yield h; },
		});
		return makeDirHandle('', rootName);
	};
}
`;
}

function splitSyncApiMjs(text) {
	let out = text;
	out = out.replace("import {createPlainCompanionSession} from './sync-plain-companion.mjs';\n", '');
	out = out.replace("import {createPlainRelay} from './plain-relay.mjs';\n", '');
	out = out.replaceAll(', windowsProviderGate', '');
	out = out.replace("import {createWindowsPlainFetch, createWindowsFolderPicker} from './sync-windows.mjs';", "import {createNativeSyncFetch, createNativeFolderPicker} from './sync-windows.mjs';");
	out = out.replace('createPlainCompanionSession, createPlainRelay, ', '');
	out = out.replace('createWindowsPlainFetch, createWindowsFolderPicker,', 'createNativeSyncFetch, createNativeFolderPicker,');
	return out;
}

function splitSyncProviderSessionMjs(text) {
	let out = text;
	out = out.replace("import {createDoorGrantClient} from './door-grant-client.mjs';", 'const createDoorGrantClient = () => null;');
	out = out.replace("import {createWindowsAccount, windowsProviderGate} from './sync-windows.mjs';", 'const createWindowsAccount = () => null, windowsProviderGate = () => ({ready: false, soon: true, reason: ""});');
	return out;
}

function splitDoorGrantConsumer(text) {
	let out = text.replace("import {createDoorGrantClient} from './door-grant-client.mjs';", 'const createDoorGrantClient = () => null;');
	out = out.replace(
		"environment = () => ({url: globalThis.location?.href, native: ['android', 'windows'].includes(globalThis.RapierPlatform?.environment?.id),\n\t\tframed: typeof window !== 'undefined' && window.top !== window})",
		"environment = () => ({url: 'https://rapier.website/notes', native: false, framed: false})"
	);
	return out;
}

function splitSyncUiJs(text) {
	let out = text;
	out = mustReplace(out, /const PRO_REQUIRED = '[^']+';/, "const PRO_REQUIRED = '';", 'sync-ui:proRequired');
	out = mustReplace(
		out,
		/const proLocked = provider => [\s\S]*?_rapierFeatureAllowed\('sync'\)\)\);/,
		'const proLocked = () => false;',
		'sync-ui:proLocked'
	);
	out = mustReplace(
		out,
		/const environment = \(\) => \(\{url: location\.href, native: \['android', 'windows'\]\.includes\(platformId\(\)\), framed: window\.top !== window,\n\t\tverification: verificationDoor \|\| location\.hash === '#sync-verify'\}\);/,
		"const environment = () => ({url: 'https://rapier.website/notes', native: false, framed: false, verification: verificationDoor || location.hash === '#sync-verify'});",
		'sync-ui:environment'
	);
	out = mustReplace(
		out,
		/const oauthGate = \(\) => platformId\(\) === 'windows' \? [\s\S]*? : \(api\(\)\?\.syncAvailability\(environment\(\)\) \|\| \{ready: false, reason: 'Sync didn’t load\. Use Backup for now\.'\}\);/,
		"const oauthGate = () => api()?.syncAvailability(environment()) || {ready: false, reason: 'Sync didn’t load. Use Backup for now.'};",
		'sync-ui:oauthGate'
	);
	out = mustReplace(
		out,
		/\tlet companion = null, plainCompanion = null, companionPlaces = null, windowsAccess = null;\n\tconst companionSeam[\s\S]*?\tfunction openCompanion\(\) \{[^\n]+\}\n/,
		"\tconst companionSeam = () => { try { const host = globalThis.RapierPlatform?.host; return typeof host?.syncTransport === 'function' ? host : null; } catch (_) { return null; } };\n" +
		"\tconst personalShelf = () => typeof _rapierPersonal !== 'undefined' && _rapierPersonal ? _rapierPersonal : null;\n" +
		"\tasync function _iosAuthorizeSignIn(authUrl) {\n" +
		"\t\tconst host = companionSeam();\n" +
		"\t\tif (!host) throw new Error('Sign-in is unavailable right now.');\n" +
		"\t\tconst returned = await host.syncTransport('sync.authorize', {url: authUrl});\n" +
		"\t\tif (returned?.cancelled === true) return false;\n" +
		"\t\tconst cb = new URL(String(returned?.url || ''));\n" +
		"\t\tif (cb.pathname === '/sync/github') {\n" +
		"\t\t\tsessionStorage.setItem('rapier:github:return' + RapierStorage.scope, JSON.stringify({callback: 'https://rapier.website/sync/github', search: cb.search}));\n" +
		"\t\t\tqueueMicrotask(() => consume({params: new URLSearchParams(), hash: ''}));\n" +
		"\t\t\treturn true;\n" +
		"\t\t}\n" +
		"\t\tqueueMicrotask(() => consume({search: cb.search, hash: cb.hash, params: cb.searchParams}));\n" +
		"\t\treturn true;\n" +
		"\t}\n",
		'sync-ui:companionAndWindows'
	);
	out = out.replaceAll(', windowsAccess', '');
	out = mustReplace(
		out,
		"const mode = () => platformId() === 'android' ? 'companion' : folderMode ? 'folder' : keyId ? 'key' : workspace ? 'workspace' : providerId ? 'provider' : 'start';",
		"const mode = () => folderMode ? 'folder' : keyId ? 'key' : workspace ? 'workspace' : providerId ? 'provider' : 'start';",
		'sync-ui:mode'
	);
	out = mustReplace(
		out,
		/\tconst doorOrigin = \(\) =>[^\n]+\n\tconst doorStorage = \(\) =>[^\n]+\n/,
		'\tconst doorOrigin = () => "";\n\tconst doorStorage = () => null;\n',
		'sync-ui:doorOriginStorage'
	);
	out = replaceFnBody(out, 'refreshDoorGrant', '{ return doorGrant; }');
	out = dropFn(out, 'paintDoorStateLine');
	out = replaceFnBody(out, 'paintDoorGrant', '{}');
	if (findFn(out, 'detectBrowserBlock')) out = replaceFnBody(out, 'detectBrowserBlock', '{ return false; }');
	out = mustReplace(
		out,
		/\tfunction providerOwner\(provider\) \{[\s\S]*?\t\treturn api\(\)\.createProviderSession\(/,
		"\tfunction providerOwner(provider) {\n\t\tconst access = {fetch: plainFetch, storageFetch: plainFetch, pendingStorage: sessionStorage,\n\t\t\tdevice: api().createRememberedDevice({storage: api().createDeviceStorage({scope: RapierStorage.scope})})};\n\t\treturn api().createProviderSession(",
		'sync-ui:providerOwner'
	);
	out = out.replaceAll('await askWindows(); ', '');
	out = out.replaceAll('await askWindows();\n', '');
	out = out.replace("\t\t\tif (windowsAccess) await prior?.lock();\n", '');
	out = out.replace('!windowsAccess && ', '');
	out = out.replace("\t\t\tif (platformId() === 'windows') \n", '');
	out = out.replace("if (mode() === 'companion') paintCompanion();\n\t\telse ", '');
	out = out.replace("if (mode() === 'companion') companion = null;\n", '');
	out = out.replace(/\t\t\tif \(mode\(\) === 'companion'\) \{[^\n]+\}\n/, '');
	out = dropFn(out, 'paintCompanion');
	out = out.replace("\t\tif (plainKept.provider === 'companion') return companionSeam() ? '' : 'notes_sync_not_configured';\n", '');
	out = out.replace("\t\tif (provider === 'companion') return plainThroughCompanion();\n", '');
	out = mustReplace(
		out,
		"heading.textContent = mode() === 'start' && !others || mode() === 'provider' && providerId === 'cloudflare' ? 'cloudflare beta' : 'sync beta';",
		"heading.textContent = mode() === 'start' && !others || mode() === 'provider' && providerId === 'cloudflare' ? 'cloudflare' : 'sync';",
		'sync-ui:noBetaHeading'
	);
	out = mustReplace(
		out,
		"if (gate.soon) { choice(labelOf(id), 'coming soon', () => comingSoon(gate), {enabled: !acting && !status().busy, key: 'provider:' + id, muted: true}); continue; }",
		"if (gate.soon) continue;",
		'sync-ui:omitUnregisteredComingSoonRows'
	);
	out = mustReplace(out, "platformId() === 'web' ? Object.keys(api().PROVIDERS) : api().OTHER_PROVIDERS", 'Object.keys(api().PROVIDERS)', 'sync-ui:allProvidersListed');
	out = mustReplace(out, "platformId() === 'web' && id === 'cloudflare'", "id === 'cloudflare'", 'sync-ui:cfDirect');
	out = mustReplace(out, "if (visible || platformId() !== 'web' || typeof id !== 'string' || id === 'cloudflare') return sheet();", "if (visible || typeof id !== 'string' || id === 'cloudflare') return sheet();", 'sync-ui:directSignIn');
	out = mustReplace(
		out,
		"if (platformId() !== 'web' || typeof api()?.createRememberedDevice !== 'function') return null;",
		"if (typeof api()?.createRememberedDevice !== 'function') return null;",
		'sync-ui:signedInElsewhere'
	);
	out = mustReplace(
		out,
		"void booted.then(() => { if (platformId() === 'web') return wake(); }).catch(() => {});",
		"void booted.then(() => wake()).catch(() => {});",
		'sync-ui:wakeOnIos'
	);
	out = out.replaceAll('location.assign(url)', 'await _iosAuthorizeSignIn(url)');
	out = out.replaceAll('location.assign(began.url)', 'await _iosAuthorizeSignIn(began.url)');
	out = out.replaceAll('location.assign(next)', 'await _iosAuthorizeSignIn(next)');
	out = mustReplace(
		out,
		/\tconst relayPossible = \(\) =>[\s\S]*?\tconst plainFetch = \(url, init\) => \{[\s\S]*?\t\};\n/,
		"\tconst hostPlainPossible = () => Boolean(companionSeam()) && typeof api()?.createNativeSyncFetch === 'function';\n" +
		"\tfunction keyReachable() { return hostPlainPossible(); }\n" +
		"\tlet hostPlain = null;\n" +
		"\tconst plainFetch = (url, init) => {\n" +
		"\t\thostPlain ||= api().createNativeSyncFetch({call: (operation, args) => companionSeam().syncTransport(operation, args)});\n" +
		"\t\treturn hostPlain(url, init);\n" +
		"\t};\n",
		'sync-ui:plainFetch'
	);
	out = out.replace('doorFetch: window.fetch.bind(window), origin: location.origin,\n\t\t\tdoorStorage: doorStorage(),', "doorFetch: plainFetch, origin: 'https://rapier.website',");
	out = mustReplace(
		out,
		/\tlet windowsFolderPick = null;\n\tconst hostFolderPicker = \(\) =>[^\n]+\n[^\n]+\n/,
		"\tlet nativeFolderPick = null;\n\tconst hostFolderPicker = () => typeof globalThis.RapierPlatform?.host?.originalFolder?.choose === 'function' && typeof api()?.createNativeFolderPicker === 'function'\n\t\t? (nativeFolderPick ||= api().createNativeFolderPicker(globalThis.RapierPlatform.host.originalFolder)) : null;\n",
		'sync-ui:folderPicker'
	);
	out = out.replace('fetch: window.fetch.bind(window),\n\t\t\tdoorStorage: doorStorage(),', 'fetch: plainFetch,');
	out = mustReplace(
		out,
		'api().detectBrowserBlock(request, {fetch: window.fetch.bind(window), pageOrigin: location.origin})',
		"api().detectBrowserBlock(request, {fetch: plainFetch, pageOrigin: 'https://rapier.website'})",
		'sync-ui:detectBrowserBlock'
	);
	out = mustReplace(
		out,
		'api().icloudReadStore({target, fetch: window.fetch.bind(window)})',
		'api().icloudReadStore({target, fetch: plainFetch})',
		'sync-ui:icloudReadFetch'
	);
	out = mustReplace(
		out,
		"const at = new URL(location.href), search = fragment || (icloudCallback ? raw : context.params.toString()), callback = handoff?.callback || at.origin + at.pathname;",
		"const search = fragment || (icloudCallback ? raw : context.params.toString()), callback = handoff?.callback || 'https://rapier.website/notes';",
		'sync-ui:consumeCallback'
	);
	return out;
}

export function iosSplitSource(rel, text) {
	return iosSplitPluginUrls(_iosSplitSourceInner(rel, text));
}

function splitAgentControlsMjs(text) {
	let out = mustReplace(
		text,
		"\t\t{id: 'pro', label: 'Watercolor Pro', symbol: 'sparkles'},\n",
		'',
		'agent-controls:proGroup'
	);
	out = mustReplace(
		out,
		/\t\twithIcon\(\{\n\t\t\tid: 'pro\.buy',[\s\S]*?id: 'pro\.restore',[\s\S]*?\}, 'unlock'\),\n/,
		'',
		'agent-controls:proEntries'
	);
	return out;
}

function _iosSplitSourceInner(rel, text) {
	if (rel === 'agent/controls.mjs') return splitAgentControlsMjs(text);
	if (rel === 'skills/rapier-html/return-address.mjs') return text.replace("'https://mcp.rapier.website'", "''");
	if (rel === 'presets/browser.js') return text.replace("if (!allowed(agent)) throw new Error('Starters need Rapier Pro.');", '');
	if (rel === 'editor/math-view.js') return neutraliseAppsAndBenchFlags(text);
	if (rel === 'editor/compare-block.js') return replaceFnBody(neutraliseAppsAndBenchFlags(text), '_rapierComparePreviewGate', '{ return document.createElement("div"); }');
	if (rel === 'shell/platform.js') return splitPlatformJs(text);
	if (rel === 'tools/runtime-loader.js') return splitRuntimeLoader(text);
	if (rel === 'tools/startup-release.js') return splitStartupRelease(text);
	if (rel === 'shell/plugin-loader.js') return splitPluginLoader(text);
	if (rel === 'editor/engine.js') return splitEngineJs(text);
	if (rel === 'editor/sheets.js') return splitSheetsJs(text);
	if (rel === 'editor/info.js') return splitInfoJs(text);
	if (rel === 'editor/ui-open.js') return splitUiOpenJs(text);
	if (rel === 'editor/pop.js') return splitPopJs(text);
	if (rel === 'editor/tool-footer.js') return splitToolFooterJs(text);
	if (rel === 'editor/share-part.js') return splitSharePartJs(text);
	if (rel === 'editor/share.js') return text.replace(", 'application/speedracer-app+json'", '');
	if (rel === 'editor/live.js') return splitLiveJs(text);
	if (rel === 'draw/water-pro.js') return splitWaterProJs(text);
	if (['draw/controls.js', 'draw/draw.js', 'draw/water-tool.js', 'draw/watercolor-order.mjs', 'draw/watercolor-page.js', 'jxl/view.js'].includes(rel)) {
		return splitDrawFiles(rel, text);
	}
	if (rel === 'notes/door.js') return splitNotesDoorJs(text);
	if (rel === 'notes/notes.js') return splitNotesJs(text);
	if (rel === 'notes/original-folder/index.mjs') return splitOriginalFolderIndex(text);
	if (rel === 'notes/library.js') return splitNotesLibraryJs(text);
	if (rel === 'notes/recorder.js') return replaceFnBody(text, '_rapierRecorderVoiceHost', '{ return null; }');
	if (rel === 'notes/backup.mjs') {
		return text
			.replace("import {restoreAndroidBackups, exportAndroidBackup} from './android-backup.mjs';\n", '')
			.replace("export {restoreAndroidBackups, exportAndroidBackup};\n", '');
	}
	if (rel === 'notes/sync-windows.mjs') return splitSyncWindowsMjs();
	if (rel === 'notes/sync-api.mjs') return splitSyncApiMjs(text);
	if (rel === 'notes/sync-provider-session.mjs') return splitSyncProviderSessionMjs(text);
	if (rel === 'notes/sync-plain-keys.mjs' || rel === 'notes/workspace-credential-session.mjs') return splitDoorGrantConsumer(text);
	if (rel === 'notes/sync-ui.js') return splitSyncUiJs(text);
	if (rel === 'signature/view.js') {
		return mustReplace(
			neutraliseAppsAndBenchFlags(text).replace(/if \(typeof navigator !== 'undefined' && navigator\.serviceWorker\) \{[\s\S]*?\n\t\}\n/, ''),
			'(globalThis.RapierProducts?.SIGNING_CHECK_APPS || [])',
			'[]',
			'signature:signingCheckApps'
		);
	}
	if (rel === 'images/browser.js') return mustReplace(text, 'font-family="Geist Mono, ui-monospace, monospace"', 'font-family="ui-monospace, SFMono-Regular, Menlo, monospace"', 'images:placeholderFont');
	if (rel === 'agent/feedback-forward.mjs') return text.replace("https://mcp.rapier.website/door/mcp", '');
	if ([
		'shell/boot-recovery.mjs', 'agent/browser.js', 'draw/door.js', 'draw/draw-document.js',
		'editor/agent-bar.js', 'editor/mode-selector.js',
		'editor/parts.js', 'editor/sheets-document.js',
	].includes(rel)) {
		return neutraliseAppsAndBenchFlags(text);
	}
	return text;
}
