// SPDX-License-Identifier: AGPL-3.0-only
import {unpack} from '../jxl/raw.mjs';

export const RAW_VERSION = 'libraw-0.22.3-3';
export const RAW_FILES = Object.freeze([
	Object.freeze({name: 'runtime', flat: 'libraw-0.22.3-3.js', url: 'https://rapier.website/plugins/libraw-0.22.3-3.js', path: 'images/vendor/libraw/libraw.js', bytes: 12491, sha256: 'de201a5c41b9c7fb2377c6091272572f13f9120bf3906f5916a459d11e2aa78d', sri: 'SgvoPmCD4rWG8z4V7O2LuChQt0/4evjMb2xPEiI6xx055ywliOGUOQ4gL7SvkKjm'}),
	Object.freeze({name: 'wasm', flat: 'libraw-0.22.3-3.wasm', url: 'https://rapier.website/plugins/libraw-0.22.3-3.wasm', path: 'images/vendor/libraw/libraw.wasm', bytes: 512352, sha256: '8247c7137bc452431bb4bdb46a4bdc50fd8cdd5ac28314e2de3e562d1817eb39', sri: 'Jo9ZMyNlB2z53RLrlhMnR2NSbcN12g1v7YuS4fL/7Y7ywbZivKdF50O2y+fiNF0O'}),
]);
export const hostedRawFile = file => 'rapier-raw-' + file.name + '-' + file.sha256.slice(0, 16) + '.txt';

const here = () => /(file:\/\/[^\s)]+\/images\/raw\.mjs)/.exec(new Error().stack || '')?.[1] ?? 'file://' + process.cwd() + '/images/raw.mjs';

const missing = () => Object.assign(new Error('Camera RAW part not reached'), {code: 'IMAGE_UNSUPPORTED'});

async function pinned(bytes, file) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', bytes));
	return btoa(String.fromCharCode(...digest)) === file.sri;
}

async function pair(urls, check) {
	try {
		const got = await Promise.all(urls.map(async url => { const answer = await fetch(url, {credentials: 'same-origin'}); return answer.ok ? answer.bytes() : null; }));
		if (got.some(each => !each) || got[1][0] !== 0 || got[1][1] !== 0x61) return null;
		if (check && !(await Promise.all(got.map((each, i) => pinned(each, RAW_FILES[i])))).every(Boolean)) return null;
		return got;
	} catch (_) { return null; }
}

async function files() {
	if (typeof process === 'object' && process.versions?.node && !globalThis.location) {
		const {readFile} = await import('node:' + 'fs/promises');
		return Promise.all(['js', 'wasm'].map(async ending => new Uint8Array(await readFile(new URL('./vendor/libraw/libraw.' + ending, here())))));
	}
	const origin = globalThis.location?.origin, at = (folder, names) => names.map(name => new URL(folder + name, origin).href);
	const flat = RAW_FILES.map(file => file.flat);
	if (globalThis.RAPIER_ASSET_BASE !== undefined) {
		const found = await pair(RAW_FILES.map(file => new URL(hostedRawFile(file), globalThis.RAPIER_ASSET_BASE).href), true);
		if (found) return found;
		throw missing();
	}
	const resources = globalThis.RapierPlatform?.resources;
	if (resources?.read) {
		try {
			const got = await Promise.all(RAW_FILES.map(async file => { await resources.ensure?.('rapier-raw-' + file.name); const raw = await resources.read('rapier-raw-' + file.name); return raw.bytes ?? raw; }));
			if ((await Promise.all(got.map((each, i) => pinned(each, RAW_FILES[i])))).every(Boolean)) return got;
		} catch (_) {}
	}
	const store = typeof RapierBundleIO === 'object' ? RapierBundleIO.store?.('raw') : null;
	const kept = store && await Promise.all(RAW_FILES.map(file => store.get(RAW_VERSION + ':' + file.name))).catch(() => null);
	if (kept?.every(Boolean) && (await Promise.all(kept.map((each, i) => pinned(each, RAW_FILES[i])))).every(Boolean)) return kept;
	const found = origin === 'https://rapier.local' && (await pair(at('/plugins/', ['libraw.js', 'libraw.wasm']), false) || await pair(at('/plugins/', ['rapier-raw-runtime', 'rapier-raw-wasm']), true))
		|| await pair(at('/plugins/', flat), true) || await pair(at('/plugins/', ['libraw.js', 'libraw.wasm']), false);
	if (!found) throw missing();
	if (store && await pinned(found[0], RAW_FILES[0]) && await pinned(found[1], RAW_FILES[1])) await Promise.all(RAW_FILES.map((file, i) => store.put(RAW_VERSION + ':' + file.name, found[i]))).catch(() => {});
	return found;
}

let loading = null;
const loaded = () => loading ||= files().catch(error => { loading = null; throw error; });

export async function unpackRaw(bytes, {signal} = {}) {
	const [script, wasm] = await loaded();
	signal?.throwIfAborted();
	const text = new TextDecoder().decode(script);
	if (typeof Worker !== 'function') {
		const {runInThisContext} = await import('node:' + 'vm'), {createRequire} = await import('node:' + 'module');
		const start = runInThisContext('(require, __filename, __dirname) => {' + text + '\nreturn RapierRaw}')(createRequire(here()), '', '');
		return unpack(bytes, await start({wasmBinary: wasm}));
	}
	const url = URL.createObjectURL(new Blob([text, '\n;const unpack = ', unpack.toString(), `;
self.onmessage = async ({data: {bytes, wasm}}) => {
	try {
		const found = unpack(bytes, await RapierRaw({wasmBinary: wasm}));
		self.postMessage({found}, found ? [found.values.buffer, ...found.preview ? [found.preview.buffer] : []] : []);
	} catch (error) { self.postMessage({failed: String(error?.message || error)}); }
};`], {type: 'text/javascript'}));
	const worker = new Worker(url);
	try {
		return await new Promise((resolve, reject) => {
			signal?.addEventListener('abort', () => reject(signal.reason), {once: true});
			worker.onmessage = ({data}) => data.failed ? reject(Object.assign(new Error(data.failed), {code: 'JXL_MEMORY'})) : resolve(data.found);
			worker.onerror = () => reject(missing());
			worker.postMessage({bytes, wasm});
		});
	} finally {
		worker.terminate();
		URL.revokeObjectURL(url);
	}
}
