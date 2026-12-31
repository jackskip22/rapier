// SPDX-License-Identifier: AGPL-3.0-only
import {profileChunk, writePng} from './png-write.mjs';
import {heicCicp, heicMetadata, heicTurn, isHeic, parseHeicMeta} from './heic-head.mjs';
import {withMetadata, withPngMetadata} from '../jxl/meta.mjs';
import {turned, uprightExif, uprightXmp} from './turn.mjs';
export {heicCicp, heicSize, isHeic, parseHeicMeta} from './heic-head.mjs';

export const HEIC_VERSION = 'libheif-1.23.7';
export const HEIC_FILES = Object.freeze([
	Object.freeze({
		name: 'runtime',
		flat: 'libheif-1.23.7.js',
		url: 'https://rapier.website/plugins/libheif-1.23.7.js',
		path: 'images/vendor/libheif/libheif.js',
		bytes: 91309,
		sha256: 'ec22b8b60ac056c354d476168e5e27e8f7db92250a0b6f607a96e52ff11db926',
		sri: 'BGZ7YU3CxrG9NMDJNqyQNRf1j849LIDvSPRX5mll2boqkCAMEKc/cwddND7uLbWd',
		license: 'LGPL-3.0-or-later',
	}),
	Object.freeze({
		name: 'wasm',
		flat: 'libheif-1.23.7.wasm',
		url: 'https://rapier.website/plugins/libheif-1.23.7.wasm',
		path: 'images/vendor/libheif/libheif.wasm',
		bytes: 1456884,
		sha256: '9bf5bc3831018db9c8a44772afe4bdd4580d958564284178de141985606e3ede',
		sri: 'RaOY6ttgC/jsF/Gmn0IzUnq/c7q4sV+fvpLHWiN+eOHDcj+/cXu39MPXLKHrAzNu',
		license: 'LGPL-3.0-or-later',
	}),
]);

export const hostedHeicFile = file => 'rapier-heic-' + file.name + '-' + file.sha256.slice(0, 16) + '.txt';

const MAX_DIMENSION = 65536;
const MAX_PIXELS = 268_435_456;

const toBytes = input => input instanceof Uint8Array ? input : input instanceof ArrayBuffer ? new Uint8Array(input) : ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : null;


export const carryHeicMetadata = (made, meta) => made[0] === 0x89 ? withPngMetadata(made, meta) : withMetadata(made, meta);


let runtimeLoaded = false;
let assetPromise = null;
let workerState = null;

export function isHeicLoaded() {
	return runtimeLoaded;
}

async function verifySri(bytes, expectedSri) {
	if (!expectedSri || !globalThis.crypto?.subtle) return true;
	const expectedB64 = expectedSri.startsWith('sha384-') ? expectedSri.slice(7) : expectedSri;
	if (!expectedB64) return true;
	const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-384', bytes));
	let bin = '';
	for (let i = 0; i < digest.length; i++) bin += String.fromCharCode(digest[i]);
	return btoa(bin) === expectedB64;
}

function expectedSameOrigin() {
	if (typeof globalThis.__RAPIER_HEIC_ORIGIN === 'string' && globalThis.__RAPIER_HEIC_ORIGIN) {
		return globalThis.__RAPIER_HEIC_ORIGIN;
	}
	const loc = globalThis.location;
	if (loc && typeof loc.origin === 'string' && loc.origin && loc.origin !== 'null') {
		return loc.origin;
	}
	return '';
}

function assertSameOriginUrl(url, origin) {
	const resolved = origin ? new URL(url, origin) : new URL(url);
	if (origin && resolved.origin !== origin) {
		throw Object.assign(new Error('Refused cross-origin HEIC decoder URL.'), {code: 'IMAGE_UNSUPPORTED'});
	}
	return resolved.href;
}

async function fetchSameOriginPair(jsUrl, wasmUrl, origin, verifyPinned) {
	const safeJs = assertSameOriginUrl(jsUrl, origin);
	const safeWasm = assertSameOriginUrl(wasmUrl, origin);
	const [jsRes, wasmRes] = await Promise.all([
		fetch(safeJs, {credentials: 'same-origin'}),
		fetch(safeWasm, {credentials: 'same-origin'}),
	]);
	if (!jsRes.ok || !wasmRes.ok) return null;
	const [jsBytes, wasmBytes] = await Promise.all([jsRes.bytes(), wasmRes.bytes()]);
	if (jsBytes.length < 64 || wasmBytes.length < 8 || wasmBytes[0] !== 0x00 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6D) {
		return null;
	}
	if (verifyPinned) {
		const [okJs, okWasm] = await Promise.all([
			verifySri(jsBytes, HEIC_FILES[0].sri),
			verifySri(wasmBytes, HEIC_FILES[1].sri),
		]);
		if (!okJs || !okWasm) return null;
	}
	return {jsText: new TextDecoder().decode(jsBytes), jsBytes, wasmBytes};
}

function decodeResourcePayload(raw) {
	if (!raw) return null;
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
	if (typeof raw === 'string') {
		if (globalThis.RapierBundleIO?.fromBase64) return globalThis.RapierBundleIO.fromBase64(raw);
		const bin = atob(raw);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	}
	if (typeof raw === 'object' && raw.bytes) return decodeResourcePayload(raw.bytes);
	if (typeof raw === 'object' && raw.base64) return decodeResourcePayload(raw.base64);
	return null;
}

async function loadFromPlatformResources() {
	const res = globalThis.window?.RapierPlatform?.resources || globalThis.RapierPlatform?.resources;
	if (!res || typeof res.read !== 'function') return null;
	try {
		if (typeof res.ensure === 'function') {
			await res.ensure('rapier-heic-runtime');
			await res.ensure('rapier-heic-wasm');
		}
		const [rawJs, rawWasm] = await Promise.all([
			res.read('rapier-heic-runtime'),
			res.read('rapier-heic-wasm'),
		]);
		const jsBytes = decodeResourcePayload(rawJs);
		const wasmBytes = decodeResourcePayload(rawWasm);
		if (jsBytes?.length > 64 && wasmBytes?.length > 8 && wasmBytes[0] === 0x00 && wasmBytes[1] === 0x61) {
			return {jsText: new TextDecoder().decode(jsBytes), wasmBytes};
		}
	} catch (_) {}
	return null;
}

async function fetchLibheifAssets() {
	if (assetPromise) return assetPromise;
	assetPromise = (async () => {
		const origin = expectedSameOrigin();

		if (globalThis.__RAPIER_LIBHEIF_URLS) {
			const {jsUrl, wasmUrl} = globalThis.__RAPIER_LIBHEIF_URLS;
			const loaded = await fetchSameOriginPair(jsUrl, wasmUrl, origin, false);
			if (!loaded) throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
			return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
		}

		if (!origin && typeof process === 'object' && process.versions?.node) {
			const fsMod = await import('node:' + 'fs/promises');
			const stackMatch = /(file:\/\/[^\s)]+\/images\/heic\.mjs)/.exec(new Error().stack || '');
			const baseUrl = stackMatch ? stackMatch[1] : new URL('file://' + process.cwd() + '/repo/images/heic.mjs').href;
			const [jsBuf, wasmBuf] = await Promise.all([
				fsMod.readFile(new URL('./vendor/libheif/libheif.js', baseUrl)),
				fsMod.readFile(new URL('./vendor/libheif/libheif.wasm', baseUrl)),
			]);
			return {
				jsText: new TextDecoder().decode(jsBuf),
				wasmBytes: new Uint8Array(wasmBuf.buffer, wasmBuf.byteOffset, wasmBuf.byteLength),
			};
		}

		if (origin === 'https://rapier.local') {
			// Check user-replaceable plugins/libheif.{js,wasm} first (LGPL-3.0 Section 4), then embedded rapier-heic-{runtime,wasm}
			const replaceable = await fetchSameOriginPair('https://rapier.local/plugins/libheif.js', 'https://rapier.local/plugins/libheif.wasm', origin, false).catch(() => null);
			if (replaceable) return {jsText: replaceable.jsText, wasmBytes: replaceable.wasmBytes};
			const embedded = await fetchSameOriginPair('https://rapier.local/plugins/rapier-heic-runtime', 'https://rapier.local/plugins/rapier-heic-wasm', origin, true).catch(() => null);
			if (embedded) return {jsText: embedded.jsText, wasmBytes: embedded.wasmBytes};
		}
		const fromPlatform = await loadFromPlatformResources();
		if (fromPlatform) return fromPlatform;

		if (globalThis.RAPIER_ASSET_BASE !== undefined) {
			const base = new URL(globalThis.RAPIER_ASSET_BASE), [jsUrl, wasmUrl] = HEIC_FILES.map(file => new URL(hostedHeicFile(file), base).href);
			const loaded = await fetchSameOriginPair(jsUrl, wasmUrl, base.origin, true);
			if (loaded) return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
			throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
		}

		if (!origin || (!origin.startsWith('http://') && !origin.startsWith('https://'))) {
			throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable offline.'), {code: 'IMAGE_UNSUPPORTED'});
		}

		const store = typeof RapierBundleIO === 'object' ? RapierBundleIO.store?.('heic') : null;
		const jsKey = 'runtime:' + HEIC_VERSION, wasmKey = 'wasm:' + HEIC_VERSION;
		if (store) {
			try {
				const [cachedJs, cachedWasm] = await Promise.all([store.get(jsKey), store.get(wasmKey)]);
				const jb = decodeResourcePayload(cachedJs), wb = decodeResourcePayload(cachedWasm);
				if (jb && wb && await verifySri(jb, HEIC_FILES[0].sri) && await verifySri(wb, HEIC_FILES[1].sri)) {
					return {jsText: new TextDecoder().decode(jb), wasmBytes: wb};
				}
			} catch (_) {}
		}

		const candidates = [];
		try {
			const paramDir = new URL(globalThis.location.href).searchParams.get('plugins');
			if (paramDir) {
				const base = assertSameOriginUrl(paramDir.endsWith('/') ? paramDir : paramDir + '/', origin);
				candidates.push([new URL(HEIC_FILES[0].flat, base).href, new URL(HEIC_FILES[1].flat, base).href, true]);
				candidates.push([new URL('libheif.js', base).href, new URL('libheif.wasm', base).href, false]);
			}
		} catch (err) {
			if (err?.code === 'IMAGE_UNSUPPORTED') throw err;
		}
		candidates.push([
			new URL('/plugins/' + HEIC_FILES[0].flat, origin).href,
			new URL('/plugins/' + HEIC_FILES[1].flat, origin).href,
			true,
		]);
		candidates.push([
			new URL('/plugins/heic/' + HEIC_FILES[0].flat, origin).href,
			new URL('/plugins/heic/' + HEIC_FILES[1].flat, origin).href,
			true,
		]);
		candidates.push([
			new URL('/plugins/libheif.js', origin).href,
			new URL('/plugins/libheif.wasm', origin).href,
			false,
		]);

		for (const [jUrl, wUrl, pinned] of candidates) {
			const loaded = await fetchSameOriginPair(jUrl, wUrl, origin, pinned);
			if (loaded) {
				if (store && pinned) {
					await Promise.all([store.put(jsKey, loaded.jsBytes), store.put(wasmKey, loaded.wasmBytes)]).catch(() => {});
				}
				return {jsText: loaded.jsText, wasmBytes: loaded.wasmBytes};
			}
		}

		throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
	})().catch(err => {
		assetPromise = null;
		throw err;
	});
	return assetPromise;
}

function decodeWithLib(lib, bytes, wide, fallbackDepth, maxDim, maxPx, primaryHint) {
	function hasHeifError(err, l) {
		if (!err || err.code === undefined || err.code === null) return false;
		const okCode = l && l.heif_error_code && l.heif_error_code.heif_error_Ok;
		if (err.code === okCode) return false;
		const okVal = typeof okCode === 'object' && okCode !== null && 'value' in okCode ? okCode.value : (typeof okCode === 'number' ? okCode : 0);
		const codeVal = typeof err.code === 'object' && err.code !== null && 'value' in err.code ? err.code.value : err.code;
		return Boolean(codeVal) && codeVal !== okVal;
	}
	const ctx = lib.heif_context_alloc();
	if (!ctx) {
		const e = new Error('HEIC decoder allocation failed.');
		e.code = 'IMAGE_UNREADABLE';
		throw e;
	}
	let handle = null;
	let img = null;
	try {
		const readFn = typeof lib.heif_context_read_from_memory === 'function'
			? lib.heif_context_read_from_memory.bind(lib)
			: lib.heif_context_read_from_memory_without_copy.bind(lib);
		const readErr = readFn(ctx, bytes);
		if (hasHeifError(readErr, lib)) {
			const e = new Error(readErr.message || 'Unreadable HEIC container.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (typeof lib.heif_js_context_get_primary_image_handle === 'function') {
			const primary = lib.heif_js_context_get_primary_image_handle(ctx);
			if (primary && !hasHeifError(primary, lib)) {
				handle = primary;
			} else if (primaryHint != null && typeof lib.heif_js_context_get_image_handle === 'function') {
				const byId = lib.heif_js_context_get_image_handle(ctx, primaryHint);
				if (byId && !hasHeifError(byId, lib)) handle = byId;
			}
			if (!handle && typeof lib.heif_js_context_get_list_of_top_level_image_IDs === 'function') {
				const list = lib.heif_js_context_get_list_of_top_level_image_IDs(ctx);
				if (Array.isArray(list) && list.length) {
					const chosen = primaryHint != null && list.includes(primaryHint) ? primaryHint : list[0];
					const byList = lib.heif_js_context_get_image_handle(ctx, chosen);
					if (byList && !hasHeifError(byList, lib)) handle = byList;
				}
			}
		} else {
			const hRes = lib.heif_context_get_primary_image_handle(ctx);
			if (hRes && !hasHeifError(hRes.error || hRes, lib)) handle = hRes.handle || hRes;
		}
		if (!handle || hasHeifError(handle, lib)) {
			const e = new Error((handle && handle.message) || 'No primary image in HEIC container.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		const hWidth = lib.heif_image_handle_get_width(handle);
		const hHeight = lib.heif_image_handle_get_height(handle);
		if (!(hWidth > 0 && hHeight > 0)) {
			const e = new Error('Invalid HEIC dimensions.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (hWidth > maxDim || hHeight > maxDim || hWidth * hHeight > maxPx) {
			const e = new Error('HEIC dimensions exceed maximum pixel limit.');
			e.code = 'IMAGE_DIMENSIONS';
			throw e;
		}
		const lumaBits = fallbackDepth || 8;
		const csRgb = lib.heif_colorspace.heif_colorspace_RGB;
		const chroma8 = lib.heif_chroma.heif_chroma_interleaved_RGBA;
		const chroma16 = lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE !== undefined
			? lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE
			: lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_BE;
		const isBigEndian16 = lib.heif_chroma.heif_chroma_interleaved_RRGGBBAA_LE === undefined;
		let use16 = Boolean(wide && lumaBits > 8 && chroma16 !== undefined);

		img = lib.heif_js_decode_image2(handle, csRgb, use16 ? chroma16 : chroma8);
		if ((!img || hasHeifError(img, lib) || !img.channels || !img.channels.length) && use16) {
			if (img && img.image && typeof lib.heif_image_release === 'function') lib.heif_image_release(img.image);
			use16 = false;
			img = lib.heif_js_decode_image2(handle, csRgb, chroma8);
		}
		if (!img || hasHeifError(img, lib) || !img.channels || !img.channels.length) {
			const e = new Error((img && img.message) || 'HEIC bitstream decode failed.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		const ch = img.channels.find(c => c.id === lib.heif_channel.heif_channel_interleaved) || img.channels[0];
		const width = ch.width || img.width || hWidth;
		const height = ch.height || img.height || hHeight;
		if (!(width > 0 && height > 0)) {
			const e = new Error('Invalid HEIC dimensions.');
			e.code = 'IMAGE_UNREADABLE';
			throw e;
		}
		if (width > maxDim || height > maxDim || width * height > maxPx) {
			const e = new Error('Decoded HEIC dimensions exceed maximum pixel limit.');
			e.code = 'IMAGE_DIMENSIONS';
			throw e;
		}
		const plane = ch.data;

		if (use16) {
			const stride = ch.stride || width * 8;
			const out16 = new Uint16Array(width * height * 4);
			const maxSample = (1 << lumaBits) - 1;
			let alreadyScaled = false;
			for (let k = 0; k + 1 < Math.min(plane.length, 128); k += 2) {
				const v = isBigEndian16 ? ((plane[k] << 8) | plane[k + 1]) : (plane[k] | (plane[k + 1] << 8));
				if (v > maxSample) { alreadyScaled = true; break; }
			}
			for (let y = 0; y < height; y++) {
				const rowOff = y * stride;
				const dstRow = y * width * 4;
				for (let x = 0; x < width * 4; x++) {
					const p = rowOff + x * 2;
					let sample = isBigEndian16 ? ((plane[p] << 8) | plane[p + 1]) : (plane[p] | (plane[p + 1] << 8));
					if (!alreadyScaled && lumaBits < 16 && sample <= maxSample) {
						sample = Math.round((sample * 65535) / maxSample);
					}
					out16[dstRow + x] = sample;
				}
			}
			return {width, height, data: out16, bitDepth: 16, sourceBitDepth: lumaBits};
		}

		const stride = ch.stride || width * 4;
		const rowBytes = width * 4;
		const out8 = new Uint8Array(rowBytes * height);
		if (stride === rowBytes && plane.length >= out8.length) {
			out8.set(plane.subarray(0, out8.length));
		} else {
			for (let y = 0; y < height; y++) {
				out8.set(plane.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
			}
		}
		return {width, height, data: out8, bitDepth: 8, sourceBitDepth: lumaBits};
	} finally {
		if (img && img.image && typeof lib.heif_image_release === 'function') {
			try { lib.heif_image_release(img.image); } catch (_) {}
		}
		if (handle && typeof lib.heif_image_handle_release === 'function') {
			try { lib.heif_image_handle_release(handle); } catch (_) {}
		}
		if (ctx && typeof lib.heif_context_free === 'function') {
			try { lib.heif_context_free(ctx); } catch (_) {}
		}
	}
}

async function instantiateLibheifInline(jsText, wasmBytes) {
	const bin = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
	if (typeof process === 'object' && process.versions?.node) {
		const vmMod = await import('node:' + 'vm');
		const mod = {exports: {}};
		const sandbox = {
			process: undefined, require: undefined, __dirname: '', module: mod, exports: mod.exports,
			WebAssembly, Uint8Array, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array, Float32Array, Float64Array,
			ArrayBuffer, DataView, TextDecoder, TextEncoder, URL, crypto, console, setTimeout, clearTimeout, queueMicrotask, performance,
			Math, Date, JSON, Object, Array, Map, Set, WeakMap, WeakSet, Promise, Error, TypeError, RangeError, Symbol, Number, String, Boolean, RegExp, Reflect, Proxy,
		};
		sandbox.self = sandbox;
		sandbox.globalThis = sandbox;
		vmMod.runInNewContext(jsText, sandbox);
		const fn = (mod.exports && (mod.exports.default || mod.exports)) || (typeof sandbox.libheif === 'function' ? sandbox.libheif : null);
		if (typeof fn !== 'function') throw Object.assign(new Error('HEIC decoder runtime failed to initialize.'), {code: 'IMAGE_UNSUPPORTED'});
		return Promise.resolve(fn({wasmBinary: bin, print() {}, printErr() {}}));
	}
	if (typeof document === 'object' && document.head && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
		const slot = '__rapierLibheifFactory_' + Math.random().toString(36).slice(2);
		const wrapped = '(() => { var process = undefined, require = undefined, __dirname = "", module = {exports: {}}, exports = module.exports;\n' +
			jsText + '\nglobalThis[' + JSON.stringify(slot) + '] = (module.exports && (module.exports.default || module.exports)) || (typeof libheif === "function" ? libheif : null); })();';
		const blobUrl = URL.createObjectURL(new Blob([wrapped], {type: 'text/javascript'}));
		try {
			if (globalThis.RAPIER_APPS_HOST === true) {
				const el = document.createElement('script'); el.textContent = wrapped;
				document.head.appendChild(el); el.remove();
			} else
			await new Promise((resolveLoad, rejectLoad) => {
				const el = document.createElement('script');
				el.onload = () => { el.remove(); resolveLoad(); };
				el.onerror = () => { el.remove(); rejectLoad(new Error('HEIC decoder script failed to load.')); };
				el.src = blobUrl;
				document.head.appendChild(el);
			});
			const fn = globalThis[slot];
			if (typeof fn !== 'function') throw Object.assign(new Error('HEIC decoder runtime failed to initialize.'), {code: 'IMAGE_UNSUPPORTED'});
			return Promise.resolve(fn({wasmBinary: bin, print() {}, printErr() {}}));
		} finally {
			delete globalThis[slot];
			URL.revokeObjectURL(blobUrl);
		}
	}
	throw Object.assign(new Error('This picture could not be opened: the HEIC decoder is unavailable.'), {code: 'IMAGE_UNSUPPORTED'});
}

async function inlineDecodeRunner(jsText, wasmBytes, bytes, wide, fallbackDepth, maxDim, maxPx, cachedLib) {
	const lib = cachedLib || await instantiateLibheifInline(jsText, wasmBytes);
	const decoded = decodeWithLib(lib, bytes, wide, fallbackDepth, maxDim, maxPx);
	return {lib, decoded};
}

let inlineLibInstance = null;

function ensureWorker(jsText, wasmBytes) {
	if (workerState) return workerState.ready.then(() => workerState);
	if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function') {
		return Promise.resolve(null);
	}
	const workerCode = [
		'function __rapierLoadLibheif(wasmBinary) {',
		'  var process = undefined, require = undefined, __dirname = "", module = {exports: {}}, exports = module.exports;',
		jsText,
		'  var fn = (module.exports && (module.exports.default || module.exports)) || (typeof libheif === "function" ? libheif : null);',
		'  var bin = wasmBinary instanceof Uint8Array ? wasmBinary : new Uint8Array(wasmBinary);',
		'  return Promise.resolve(fn({wasmBinary: bin, print: function(){}, printErr: function(){}}));',
		'}',
		'const __rapierDecodeWithLib = ' + decodeWithLib.toString() + ';',
		`let libPromise = null;
self.onmessage = async event => {
	const msg = event.data;
	if (msg.op === 'init') {
		try {
			libPromise = __rapierLoadLibheif(msg.wasmBytes);
			await libPromise;
			self.postMessage({id: msg.id, ok: true});
		} catch (err) {
			self.postMessage({id: msg.id, ok: false, message: err && err.message || String(err), code: err && err.code || 'IMAGE_UNSUPPORTED'});
		}
		return;
	}
	if (msg.op === 'decode') {
		try {
			const lib = await libPromise;
			const res = __rapierDecodeWithLib(lib, new Uint8Array(msg.bytes), msg.wide, msg.fallbackDepth, msg.maxDim, msg.maxPx);
			self.postMessage({id: msg.id, ok: true, result: res}, [res.data.buffer]);
		} catch (err) {
			self.postMessage({id: msg.id, ok: false, message: err && err.message || String(err), code: err && err.code || 'IMAGE_UNREADABLE'});
		}
	}
};`,
	].join('\n');
	let blobUrl = null;
	try {
		blobUrl = URL.createObjectURL(new Blob([workerCode], {type: 'text/javascript'}));
		const worker = new Worker(blobUrl);
		let seq = 1;
		const pending = new Map();
		worker.onmessage = event => {
			const {id, ok, result, message, code} = event.data || {};
			const entry = pending.get(id);
			if (!entry) return;
			pending.delete(id);
			if (ok) entry.resolve(result);
			else entry.reject(Object.assign(new Error(message || 'HEIC worker failed.'), {code: code || 'IMAGE_UNREADABLE'}));
		};
		worker.onerror = event => {
			const err = Object.assign(new Error(event?.message || 'HEIC worker crashed.'), {code: 'IMAGE_UNSUPPORTED'});
			for (const entry of pending.values()) entry.reject(err);
			pending.clear();
			resetHeicWorker();
		};
		const call = (payload, transfer = [], signal = null) => new Promise((resolveCall, rejectCall) => {
			if (signal?.aborted) { rejectCall(signal.reason || new DOMException('Aborted', 'AbortError')); return; }
			const id = seq++;
			const onAbort = () => {
				pending.delete(id);
				resetHeicWorker();
				rejectCall(signal.reason || new DOMException('Aborted', 'AbortError'));
			};
			if (signal) signal.addEventListener('abort', onAbort, {once: true});
			pending.set(id, {
				resolve: val => { if (signal) signal.removeEventListener('abort', onAbort); resolveCall(val); },
				reject: err => { if (signal) signal.removeEventListener('abort', onAbort); rejectCall(err); },
			});
			worker.postMessage({...payload, id}, transfer);
		});
		const wasmCopy = wasmBytes.slice();
		const ready = call({op: 'init', wasmBytes: wasmCopy.buffer}, [wasmCopy.buffer]).finally(() => {
			if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (_) {} blobUrl = null; }
		});
		workerState = {worker, call, pending, ready};
		return ready.then(() => workerState, () => {
			resetHeicWorker();
			return null;
		});
	} catch (_) {
		if (blobUrl) { try { URL.revokeObjectURL(blobUrl); } catch (_) {} }
		return Promise.resolve(null);
	}
}

export function resetHeicWorker() {
	if (workerState) {
		try { workerState.worker.terminate(); } catch (_) {}
		for (const entry of workerState.pending.values()) {
			entry.reject(new DOMException('Aborted', 'AbortError'));
		}
		workerState.pending.clear();
		workerState = null;
	}
	inlineLibInstance = null;
	assetPromise = null;
	runtimeLoaded = false;
}

async function toBytesFromInput(input) {
	const direct = toBytes(input);
	if (direct) return direct;
	if (input && typeof input.bytes === 'function') return input.bytes();
	return null;
}

export async function decodeHeic(input, {wide = false, signal = null, maxDimension = MAX_DIMENSION, maxPixels = MAX_PIXELS} = {}) {
	signal?.throwIfAborted();
	const bytes = await toBytesFromInput(input);
	if (!bytes || !isHeic(bytes)) {
		throw Object.assign(new Error('Not a HEIC or HEIF container.'), {code: 'IMAGE_UNREADABLE'});
	}
	const meta = parseHeicMeta(bytes);
	const {size} = meta;
	if (size && (size.width > maxDimension || size.height > maxDimension || size.width * size.height > maxPixels)) {
		throw Object.assign(new Error('HEIC dimensions exceed maximum pixel limit.'), {code: 'IMAGE_DIMENSIONS'});
	}

	let decoded;
	if (typeof globalThis.__RAPIER_LIBHEIF_FACTORY === 'function') {
		const lib = inlineLibInstance || await globalThis.__RAPIER_LIBHEIF_FACTORY();
		inlineLibInstance = lib;
		runtimeLoaded = true;
		const res = await inlineDecodeRunner('', new Uint8Array(0), bytes, wide, meta.bitDepth, maxDimension, maxPixels, lib);
		decoded = res.decoded;
	} else {
		const assets = await fetchLibheifAssets();
		signal?.throwIfAborted();
		const w = await ensureWorker(assets.jsText, assets.wasmBytes);
		if (w) {
			const copy = bytes.slice();
			decoded = await w.call(
				{op: 'decode', bytes: copy.buffer, wide: Boolean(wide), fallbackDepth: meta.bitDepth, maxDim: maxDimension, maxPx: maxPixels},
				[copy.buffer],
				signal,
			);
			runtimeLoaded = true;
		} else {
			const res = await inlineDecodeRunner(assets.jsText, assets.wasmBytes, bytes, Boolean(wide), meta.bitDepth, maxDimension, maxPixels, inlineLibInstance);
			inlineLibInstance = res.lib;
			decoded = res.decoded;
			runtimeLoaded = true;
		}
	}

	const {width, height, data} = turned(decoded, heicTurn(bytes)), {exif, xmp} = heicMetadata(bytes);
	return {
		width, height, data,
		bitDepth: decoded.bitDepth,
		sourceBitDepth: decoded.sourceBitDepth || meta.bitDepth,
		icc: meta.icc,
		cicp: heicCicp(bytes),
		exif: exif && uprightExif(exif),
		xmp: xmp && uprightXmp(xmp),
	};
}

function downscale16To8(data16) {
	const out = new Uint8Array(data16.length);
	for (let i = 0; i < data16.length; i++) out[i] = (data16[i] + 128) >> 8;
	return out;
}

const pngFrom = async (decoded, data) => withPngMetadata(await writePng({...decoded, data}, decoded.icc ? [await profileChunk(decoded.icc)] : []), decoded);

export async function heicToBitmap(input, {signal = null} = {}) {
	if (input instanceof Blob) {
		try { return await createImageBitmap(input); } catch (_) {}
	}
	const decoded = await decodeHeic(input, {wide: false, signal});
	const rgba8 = decoded.data instanceof Uint16Array ? downscale16To8(decoded.data) : decoded.data;
	return createImageBitmap(new ImageData(new Uint8ClampedArray(rgba8.buffer, rgba8.byteOffset, rgba8.byteLength), decoded.width, decoded.height));
}

export async function heicToBlob(input, {type = 'image/png', quality = 0.92, signal = null} = {}) {
	const decoded = await decodeHeic(input, {wide: false, signal});
	const rgba8 = decoded.data instanceof Uint16Array ? downscale16To8(decoded.data) : decoded.data;
	if (type === 'image/png') {
		const png = await pngFrom(decoded, rgba8);
		return new Blob([png], {type: 'image/png'});
	}
	if (typeof OffscreenCanvas === 'function') {
		const cv = new OffscreenCanvas(decoded.width, decoded.height);
		cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba8.buffer, rgba8.byteOffset, rgba8.byteLength), decoded.width, decoded.height), 0, 0);
		return cv.convertToBlob({type, quality});
	}
	const png = await pngFrom(decoded, rgba8);
	return new Blob([png], {type: 'image/png'});
}

export async function heicToBlobUrl(input, options = {}) {
	const blob = await heicToBlob(input, options);
	const url = URL.createObjectURL(blob);
	return {url, blob, revoke: () => URL.revokeObjectURL(url)};
}
