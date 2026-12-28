// SPDX-License-Identifier: AGPL-3.0-only
import {carriedSource} from './carried-palette.mjs';
import {iosSplitSource, iosValidateAndStripMarkers} from './ios-split.mjs';

export const IOS_FORBIDDEN_PLATFORM_MARKERS = Object.freeze([
	Object.freeze({category: 'android-bridge', label: 'RapierAndroidWorkerSources', marker: 'RapierAndroidWorkerSources'}),
	Object.freeze({category: 'android-bridge', label: 'Android settings backup', marker: '_androidPreferenceMirror'}),
	Object.freeze({category: 'android-bridge', label: 'Android notes backup', marker: 'notes.backup.pending'}),
	Object.freeze({category: 'android-bridge', label: 'Android launcher icon', marker: 'launcherIcon.set'}),
	Object.freeze({category: 'android-bridge', label: 'Android pin shortcut', marker: 'notes.pinShortcut'}),
	Object.freeze({category: 'android-bridge', label: 'Android notes role', marker: 'notes.requestRole'}),
	Object.freeze({category: 'android-bridge', label: 'Android voice recognizer', marker: 'voice.begin'}),
	Object.freeze({category: 'android-bridge', label: 'Android review prompt', marker: 'review.finished'}),
	Object.freeze({category: 'android-bridge', label: 'Android companion sync', marker: 'sync.connect'}),
	Object.freeze({category: 'android-bridge', label: 'Android part packs', marker: 'parts.ensure'}),
	Object.freeze({category: 'android-bridge', label: 'Android storage handoff', marker: 'platform.appStorage'}),
	Object.freeze({category: 'android-bridge', label: 'Android Families gate', marker: 'RapierAdultGate'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows water palettes', marker: '_windowsReadWaterPalettes'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows accent sheet', marker: 'rapier-windows-accent'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows loopback OAuth', marker: '127.0.0.1:53682'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows WebView2 prompt', marker: 'Edge WebView2 Runtime'}),
	Object.freeze({category: 'web-bridge', label: 'Service Worker registration', marker: 'navigator.serviceWorker'}),
	Object.freeze({category: 'web-bridge', label: 'File System Access picker', marker: 'showSaveFilePicker'}),
	Object.freeze({category: 'web-bridge', label: 'Speedracer host wire', marker: 'website.rapier/speedracer'}),
	Object.freeze({category: 'web-bridge', label: 'Speedracer descriptor', marker: 'application/speedracer-app+json'}),
	Object.freeze({category: 'web-bridge', label: 'Phone benchmark runtime', marker: 'rapier-phone-bench'}),
	Object.freeze({category: 'web-bridge', label: 'Remote plug-in download URL', marker: 'https://rapier.website/plugins/'}),
	Object.freeze({category: 'pro-purchase', label: 'RapierPro state machine', marker: 'RapierPro'}),
	Object.freeze({category: 'pro-purchase', label: 'RapierProducts catalog', marker: 'RapierProducts'}),
	Object.freeze({category: 'pro-purchase', label: 'Stripe checkout host', marker: 'buy.stripe.com'}),
	Object.freeze({category: 'pro-purchase', label: 'Web Pro restore endpoint', marker: '/api/pro/restore'}),
	Object.freeze({category: 'pro-purchase', label: 'Native Pro purchase op', marker: 'pro.purchase'}),
	Object.freeze({category: 'pro-purchase', label: 'Buy Me a Coffee link', marker: 'buymeacoffee.com'}),
	Object.freeze({category: 'pro-purchase', label: 'Commercial checkout link', marker: 'https://rapier.website/commercial'}),
	Object.freeze({category: 'store-links', label: 'Google Play Store link', marker: 'play.google.com'}),
	Object.freeze({category: 'store-links', label: 'Microsoft Store link', marker: '//apps.microsoft.com'}),
	Object.freeze({category: 'search-pages', label: 'Schema.org JSON-LD', marker: 'application/ld+json'}),
	Object.freeze({category: 'search-pages', label: 'SEO door templates', marker: 'RAPIER_DOOR_'}),
	Object.freeze({category: 'door', label: 'Hosted MCP Door', marker: 'mcp.rapier.website'}),
	Object.freeze({category: 'door', label: 'ChatGPT plugin link', marker: 'chatgpt.com/plugins'}),
	Object.freeze({category: 'door', label: 'MCP Apps host flag', marker: 'RAPIER_APPS_HOST'}),
	Object.freeze({category: 'door', label: 'Door grant client', marker: 'rapier-door-grant'}),
	Object.freeze({category: 'door', label: 'Share with agent row', marker: 'share-agent'}),
	Object.freeze({category: 'door', label: 'Live share row', marker: 'share-live-document'}),
	Object.freeze({category: 'door', label: 'MCP Apps bridge object', marker: 'RapierMcpApp'}),
	Object.freeze({category: 'door', label: 'Export sheet Door help row', marker: 'YOUR AGENT — Hands the document to your AI assistant.'}),
	Object.freeze({category: 'android-bridge', label: 'Android preferences snapshot', marker: '_androidPreferenceSnapshot'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows Sync plain fetch', marker: 'createWindowsPlainFetch'}),
	Object.freeze({category: 'windows-bridge', label: 'Windows Sync folder picker', marker: 'createWindowsFolderPicker'}),
	Object.freeze({category: 'web-bridge', label: 'Web platform constructor', marker: '_createWebPlatform'}),
	Object.freeze({category: 'web-bridge', label: 'Speedracer platform constructor', marker: '_createSpeedracerPlatform'}),
	Object.freeze({category: 'pro-purchase', label: 'Settings Pro section shell', marker: 'settings-pro-section'}),
	Object.freeze({category: 'pro-purchase', label: 'Commercial checkout config token', marker: 'RAPIER_COMMERCIAL_CHECKOUT_CONFIG'}),
]);

function restoreBuildMjsNonIos(text) {
	return text.replace(/\/\* RAPIER_IOS_ORIG:([A-Za-z0-9+/=]*) \*\/[\s\S]*?\/\* RAPIER_IOS_END \*\//g,
		(_, b64) => Buffer.from(b64, 'base64').toString('utf8'));
}

export const NATIVE_ONLY_SWITCH = 'RAPIER_NATIVE_APPS';

export const NATIVE_ONLY_FILES = Object.freeze([
	'draw/water-pigments.mjs',
	'draw/water-specialty.mjs',
	'draw/water-materials.mjs',
	'draw/water-materials-k.mjs',
	'draw/paper-field.mjs',
	'draw/water-paper-field.mjs',
	'draw/water-color.mjs',
	'draw/water-video.mjs',
	'draw/water-mp4.mjs',
	'draw/water-pro.js',
]);

const decode = text => Buffer.from(text, 'base64').toString('utf8');
export const NATIVE_ONLY_MARKERS = Object.freeze([
	Object.freeze({file: 'draw/water-pigments.mjs', marker: decode('NDIuMTc0NQ=='), bundled: true, iosCarried: true}),
	Object.freeze({file: 'draw/water-specialty.mjs', marker: decode('LjQ0LC4zNiwuOTI='), bundled: true, iosCarried: true}),
	Object.freeze({file: 'draw/water-materials.mjs', marker: decode('c3BsYXk6LjI1'), bundled: true, iosCarried: true}),
	Object.freeze({file: 'draw/water-materials-k.mjs', marker: decode('d3BfbmVpZ2hib3JzKA=='), bundled: true, iosCarried: false}),
	Object.freeze({file: 'draw/paper-field.mjs', marker: decode('MTYwLDE2MCwzLDIwMCw='), bundled: true, iosCarried: false}),
	Object.freeze({file: 'draw/water-paper-field.mjs', marker: decode('Y29uc3Qgc2VlZCA9IE1hdGgudHJ1bmMoTWF0aC5mcm91bmQoTWF0aC5mcm91bmQoc2VlZFZhbHVlKSAqIDc5MTkpKSA+Pj4gMDs='), bundled: false, iosCarried: false}),
	Object.freeze({file: 'draw/water-color.mjs', marker: decode('LjAyLC4wNSwuMSwuMiwuMzUsLjYsMSwxLjYsMi41'), bundled: true, iosCarried: false}),
	Object.freeze({file: 'draw/water-video.mjs', marker: decode('VmlkZW8gZXhwb3J0IGNhbmNlbGVkLg=='), bundled: true, iosCarried: false}),
	Object.freeze({file: 'draw/water-mp4.mjs', marker: decode('VGhlIHZpZGVvIGVuY29kZXIgZGlkIG5vdCByZXR1cm4gYmFzZWxpbmUgQVZDLg=='), bundled: true, iosCarried: false}),
	Object.freeze({file: 'draw/water-pro.js', marker: decode('S2VlcCB5b3VyIHBpZ21lbnRzIGFuZCBtaXhlcyB0b2dldGhlci4='), bundled: true, iosCarried: false}),
]);

const VIDEO_SHELL = "// SPDX-License-Identifier: AGPL-3.0-only\nexport const WATER_VIDEO_MAX_BYTES = 67108864;\nexport async function exportDrawingVideo() { throw new Error('Available in the apps.'); }\nexport async function waterVideoFrame() { throw new Error('Available in the apps.'); }\nexport function waterVideoPlan() { return null; }\n";
const MP4_SHELL = "// SPDX-License-Identifier: AGPL-3.0-only\nexport const WATER_VIDEO_MAX_BYTES = 64 * 1024 * 1024;\nexport class WaterMP4 { constructor() { throw new Error('Available in the apps.'); } }\n";

const KEEP_WATER_PRO_FNS = new Set([
	'_rapierWaterOwner',
	'_rapierWaterProAvailable',
	'_rapierWaterProOffered',
	'_rapierWaterProLocked',
	'_rapierWaterFreeTier',
	'_rapierWaterProFree',
	'_rapierWaterCarriedHost',
	'_rapierWaterAllPigments',
	'_rapierWaterAllBrushes',
	'_rapierWaterCarried',
	'_rapierWaterMoreInRapier',
	'_rapierWaterChoiceLocked',
	'_rapierWaterProBrushAvailable',
	'_rapierWaterProPigmentsHTML',
	'_rapierWaterProToolsHTML',
	'_rapierWaterProChanged',
	'_rapierWaterProError',
	'_rapierWaterProAuthorizeActions',
	'_rapierWaterProRefuseAgent',
	'_rapierWaterProChoose',
]);

function skipLiteral(source, idx) {
	const ch = source[idx], next = source[idx + 1];
	if (ch === '/' && next === '/') { const nl = source.indexOf('\n', idx + 2); return nl < 0 ? source.length : nl + 1; }
	if (ch === '/' && next === '*') { const end = source.indexOf('*/', idx + 2); return end < 0 ? source.length : end + 2; }
	if (ch === "'" || ch === '"' || ch === '`') {
		let i = idx + 1;
		while (i < source.length) { if (source[i] === '\\') { i += 2; continue; } if (source[i] === ch) return i + 1; i++; }
		return source.length;
	}
	return -1;
}

function findFn(source, name) {
	for (const prefix of ['export async function ', 'export function ', 'async function ', 'function ']) {
		const start = source.indexOf(prefix + name + '(');
		if (start < 0) continue;
		let i = source.indexOf('(', start), p = 0;
		while (i < source.length) {
			const j = skipLiteral(source, i);
			if (j >= 0) { i = j; continue; }
			if (source[i] === '(') p++;
			else if (source[i] === ')' && --p === 0) { i++; break; }
			i++;
		}
		while (i < source.length && source[i] !== '{') i++;
		const bodyStart = i;
		let b = 0;
		while (i < source.length) {
			const j = skipLiteral(source, i);
			if (j >= 0) { i = j; continue; }
			if (source[i] === '{') b++;
			else if (source[i] === '}' && --b === 0) return {start, bodyStart, end: i + 1, prefix};
			i++;
		}
	}
	return null;
}

function replaceFnBody(source, name, bodyText) {
	const span = findFn(source, name);
	if (!span) return source;
	return source.slice(0, span.bodyStart) + bodyText + source.slice(span.end);
}

function stripWgslSwitchCases(source) {
	return source.replace(/switch\s*\([^)]+\)\s*\{([\s\S]*?)default:\s*\{([\s\S]*?)\}\s*\}/, (_m, _cases, defBody) => {
		return 'switch (0u) { default: {' + defBody + '} }';
	});
}

function transformPaperField(text) {
	return replaceFnBody(text, 'paperRaw', `{
 if (kind !== 0) return [.5, .5, .5];
 const [cx, cy] = displace(x, y, 20, 6, 100, seed);
 const felt = .6 * hills(cx, cy, 80, 110, seed) + .4 * hills(cx, cy, 140, 115, seed);
 const raw = .55 * felt + .3 * fractal(cx, cy, 48, 48, 4, 120, seed) + .07 * noise(x, y, 520, 520, 130, seed);
 const formation = fractal(x, y, 10, 10, 4, 140, seed);
 return [raw, formation, .5];
}`);
}

function transformWaterPaperField(text) {
	return replaceFnBody(text, 'paperField', '{ return [.5, .5, .5]; }');
}

function transformWaterMaterials(text) {
	let out = carriedSource('draw/water-materials.mjs', text, 'ios');
	out = stripWgslSwitchCases(out);
	return out;
}

function transformWaterMaterialsK(text) {
	let out = carriedSource('draw/water-materials-k.mjs', text, 'ios');
	out = out.replace(/export const PAPER_WGSL = `[\s\S]*?`;/, 'export const PAPER_WGSL = `fn waterPaperTile(point:vec2<f32>,seedValue:f32,kind:u32)->vec3<f32> { return vec3<f32>(0.5, 0.5, 0.5); }`;');
	return out;
}

function transformWaterColor(text) {
	let out = text
		.replace(/const LMS=\[[\s\S]*?const oklab=[^\n]+\n/, '')
		.replace(/const LMS\s*=\s*\[[\s\S]*?const oklab\s*=[^\n]+\n/, '');
	out = replaceFnBody(out, 'waterMixes', '{ return []; }');
	return out;
}

function transformWaterPro(text) {
	const fnRe = /(?:^|\n)(?:async\s+)?function\s+(_rapierWater[A-Za-z0-9_]+)\s*\(/g;
	const names = [];
	let m;
	while ((m = fnRe.exec(text)) !== null) {
		if (!KEEP_WATER_PRO_FNS.has(m[1]) && !names.includes(m[1])) names.push(m[1]);
	}
	let out = text;
	for (const name of names) {
		if (name === '_rapierWaterHollow') {
			out = replaceFnBody(out, name, '{ return true; }');
		} else if (name === '_rapierWaterProAction') {
			out = replaceFnBody(out, name, `{
	if (!['palettes','mix','find','values','video','paletteBack','paletteNew','paletteKeep','paletteEdit','paletteEntryEdit','palettePick','palettePigment'].includes(act)) return false;
	_rapierWaterProLocked({video:'video', mix:'mixing', find:'mixing', values:'values'}[act] || 'palettes');
	return true;
}`);
		} else if (name === '_rapierWaterProReadPalettes') {
			out = replaceFnBody(out, name, '{ return []; }');
		} else if (name === '_rapierWaterProPalettesRender') {
			out = replaceFnBody(out, name, "{ if (root) root.replaceChildren(); }");
		} else if (name === '_rapierWaterProAuthorize') {
			out = replaceFnBody(out, name, "{ throw new Error('Available in the apps.'); }");
		} else {
			out = replaceFnBody(out, name, '{ return null; }');
		}
	}
	return out;
}

function transformPlatformWeb(text) {
	let out = text;
	for (const [fn, body] of [
		['_windowsReadWaterPalettes', '{ return { revision: "win-0", palettes: [] }; }'],
		['_windowsWriteWaterPalettes', '{ return next; }'],
		['_nativeApplyAccent', '{}'],
		['_validWindowsICloudToken', '{ return false; }'],
		['_readWindowsICloudStored', '{ return null; }'],
		['_writeWindowsICloudStored', '{ return null; }'],
		['_windowsICloudTarget', '{ return Promise.resolve(null); }'],
		['_parseWindowsICloudReturn', '{ return []; }'],
		['_onWindowsICloudSignedIn', '{}'],
		['_windowsICloudSignIn', '{ return Promise.resolve(null); }'],
		['_windowsICloudFetch', '{ return Promise.reject(new Error("unavailable")); }'],
	]) {
		out = replaceFnBody(out, fn, body);
	}
	return out;
}

export function isNativeAppsEnabled(env = process.env) {
	return env?.[NATIVE_ONLY_SWITCH] === '1';
}

export function nativeOnlyShell(path, text) {
	const rel = String(path || '').replace(/^[\\/]+/, '').replace(/\\/g, '/');
	text = iosValidateAndStripMarkers(rel, text);
	if (rel === 'draw/water-pigments.mjs' || rel === 'draw/water-specialty.mjs') return carriedSource(rel, text, 'ios');
	if (rel === 'draw/water-materials.mjs') return transformWaterMaterials(text);
	if (rel === 'draw/water-materials-k.mjs') return transformWaterMaterialsK(text);
	if (rel === 'draw/paper-field.mjs') return transformPaperField(text);
	if (rel === 'draw/water-paper-field.mjs') return transformWaterPaperField(text);
	if (rel === 'draw/water-color.mjs') return transformWaterColor(text);
	if (rel === 'draw/water-video.mjs') return VIDEO_SHELL;
	if (rel === 'draw/water-mp4.mjs') return MP4_SHELL;
	if (rel === 'draw/water-pro.js') return transformWaterPro(text);
	if (rel === 'shell/platform.js') return transformPlatformWeb(text);
	return text;
}

export function applyNativeOnly(path, text, {nativeApps = isNativeAppsEnabled(), iosRapier = false} = {}) {
	const rel = String(path || '').replace(/^[\\/]+/, '').replace(/\\/g, '/');
	if (!iosRapier && rel === 'tools/build.mjs') return restoreBuildMjsNonIos(text);
	if (iosRapier) return iosSplitSource(rel, text);
	const clean = iosValidateAndStripMarkers(rel, text);
	if (nativeApps) return clean;
	return nativeOnlyShell(path, clean);
}
