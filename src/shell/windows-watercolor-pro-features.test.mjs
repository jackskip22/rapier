// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierAdultGate from '../family/adult-gate.mjs';
import * as RapierProState from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import * as RapierNativeOps from './native-ops.mjs';
import * as RapierNativeTransport from './native-transport.mjs';
import * as RapierPreferenceDefinitions from './preferences.mjs';

const platformSrc = readFileSync(new URL('./platform.js', import.meta.url), 'utf8');
const productsSrc = readFileSync(new URL('../family/products.mjs', import.meta.url), 'utf8');
const RapierProducts = pageProducts();

async function bootWindowsWatercolor({unlocked = false, shareSupported = true, shareResult = {shared: true}} = {}) {
	const store = new Map();
	const ops = [];
	const storage = {
		getItem(k) { return store.has(k) ? store.get(k) : null; },
		setItem(k, v) { store.set(k, String(v)); },
		removeItem(k) { store.delete(k); },
	};

	const host = {
		onmessage: null,
		postMessage(payload) {
			const msg = JSON.parse(String(payload));
			if (msg && (msg.v === 1 || msg.op)) {
				ops.push({lane: 'frame', op: msg.op, meta: msg.meta});
				queueMicrotask(() => {
					host.onmessage?.({
						data: JSON.stringify({
							v: 1,
							op: msg.op,
							requestId: msg.requestId,
							generation: msg.generation,
							meta: {ok: true, result: {sequence: msg.meta ? msg.meta.sequence : 0, received: 8}},
						}),
					});
				});
				return;
			}
			ops.push({lane: 'request', operation: msg.operation, arguments: msg.arguments});
			const reply = (ok, result = {}, error = '') => {
				queueMicrotask(() => {
					host.onmessage?.({data: JSON.stringify({type: 'response', id: msg.id, ok, result, error})});
				});
			};
			if (msg.operation === 'platform.state') {
				const capabilities = {
					documentPicker: true,
					saveAs: true,
					chooseSave: true,
					artifactExport: true,
					print: true,
					wallpaper: true,
					windowClose: true,
					windowTheme: true,
					recents: true,
				};
				if (shareSupported) capabilities.share = true;
				reply(true, {
					platformId: 'windows',
					accent: '#0078d4',
					capabilities,
					pro: {
						app: 'watercolor',
						product: RapierProducts.NATIVE_PRODUCTS.windows.watercolor.product,
						revision: 1,
						state: unlocked ? 'unlocked' : 'locked',
						ownership: unlocked ? 'owned' : 'absent',
						message: '',
					},
					recents: [],
					pendingIntake: false,
					currentFileBound: false,
				});
				return;
			}
			if (msg.operation === 'transfer.begin') {
				reply(true, {accepted: true, chunkBytes: 131072, generation: 'gen-1'});
				return;
			}
			if (msg.operation === 'transfer.end') {
				reply(true, shareResult);
				return;
			}
			reply(true, {});
		},
	};

	const win = {
		__RAPIER_NATIVE_PLATFORM_ID: 'windows',
		__RAPIER_NATIVE_WINDOW: 1,
		__RAPIER_NATIVE_APP: 'watercolor',
		__RAPIER_CARRIED_PARTS: Object.freeze(['draw', 'jxl']),
		RapierHost: host,
		RapierIntake: {onmessage: null, postMessage() {}},
		RapierPro: RapierProState,
		RapierProducts,
		RapierAdultGate,
		RapierLedger,
		RapierNativeOps,
		RapierPreferenceDefinitions,
		RapierNativeTransport,
		localStorage: storage,
		sessionStorage: storage,
		location: {origin: 'https://rapier.local', protocol: 'https:', hostname: 'rapier.local', pathname: '/rapier.html', href: 'https://rapier.local/rapier.html', hash: '', search: ''},
		navigator: {userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'},
		matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
		document: {
			documentElement: {classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }}, style: {setProperty() {}, removeProperty() {}}, dataset: {}, setAttribute() {}, removeAttribute() {}},
			head: {appendChild() {}},
			body: {classList: {add() {}, remove() {}, toggle() {}}},
			getElementById() { return null; },
			createElement() { return {id: '', textContent: '', style: {}, setAttribute() {}, remove() {}}; },
			addEventListener() {},
			removeEventListener() {},
			querySelector() { return null; },
			querySelectorAll() { return []; },
		},
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() {},
		CustomEvent: function (type, init) { this.type = type; this.detail = init && init.detail; },
		Event: function (type) { this.type = type; },
		DOMException: globalThis.DOMException,
		URL,
		Blob,
		File,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Promise,
		JSON,
		Math,
		Date,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Error,
		TypeError,
		RangeError,
		RegExp,
		Map,
		Set,
		WeakMap,
		WeakSet,
		Symbol,
		structuredClone,
		parseInt,
		parseFloat,
		isFinite,
		isNaN,
		encodeURIComponent,
		decodeURIComponent,
		btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
		atob: (s) => Buffer.from(s, 'base64').toString('binary'),
		TextEncoder,
		TextDecoder,
		crypto: webcrypto,
		performance: globalThis.performance,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		queueMicrotask,
		console,
	};
	win.window = win;
	win.self = win;
	win.top = win;
	win.parent = win;
	win.globalThis = win;

	vm.runInNewContext(platformSrc, win);
	await win.RapierPlatform.environment.ready();
	return {win, store, ops};
}

test('Windows Watercolor Pro exposes RapierPlatform.water.{readPalettes,writePalettes,shareVideo} matching water-pro.js', async () => {
	assert.match(productsSrc, /watercolorUnlocks[\s\S]*?'palettes'[\s\S]*?'video'/);
	const {win, ops} = await bootWindowsWatercolor({unlocked: true});

	assert.equal(win.RapierPlatform.water.available, true);
	assert.equal(typeof win.RapierPlatform.water.readPalettes, 'function');
	assert.equal(typeof win.RapierPlatform.water.writePalettes, 'function');
	assert.equal(typeof win.RapierPlatform.water.shareVideo, 'function');

	const initial = await win.RapierPlatform.water.readPalettes();
	assert.equal(typeof initial.revision, 'string');
	assert.deepEqual(initial.palettes, []);

	const saved = await win.RapierPlatform.water.writePalettes({
		revision: initial.revision,
		palettes: [{id: 'p1', name: 'Monsoon', entries: []}],
	});
	assert.equal(typeof saved.revision, 'string');
	assert.notEqual(saved.revision, initial.revision);
	assert.equal(saved.palettes.length, 1);

	const reread = await win.RapierPlatform.water.readPalettes();
	assert.equal(reread.revision, saved.revision);
	assert.equal(reread.palettes[0].name, 'Monsoon');

	await assert.rejects(
		() => win.RapierPlatform.water.writePalettes({revision: initial.revision, palettes: []}),
		/This palette changed/
	);

	const mp4 = new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70])], {type: 'video/mp4'});
	const shared = await win.RapierPlatform.water.shareVideo(mp4, 'drawing.mp4');
	assert.equal(shared, true);
	assert.ok(ops.some((o) => o.operation === 'transfer.begin' && o.arguments?.purpose === 'waterVideo'));
});

test('Windows Watercolor gates palette writes and video sharing when Pro is locked', async () => {
	const {win} = await bootWindowsWatercolor({unlocked: false});

	assert.equal(win.RapierPlatform.water.available, false);
	assert.equal(typeof win.RapierPlatform.water.readPalettes, 'function');
	assert.equal(typeof win.RapierPlatform.water.shareVideo, 'function');

	await assert.rejects(
		() => win.RapierPlatform.water.writePalettes({revision: 'win-0', palettes: []}),
		/Pro watercolor is unavailable/
	);
	const mp4 = new Blob([new Uint8Array([1, 2, 3, 4])], {type: 'video/mp4'});
	await assert.rejects(
		() => win.RapierPlatform.water.shareVideo(mp4, 'drawing.mp4'),
		/Pro watercolor is unavailable/
	);
});
