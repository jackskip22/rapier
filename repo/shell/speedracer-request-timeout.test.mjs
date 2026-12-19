import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierAdultGate from '../family/adult-gate.mjs';
import * as RapierProState from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {ownCommentHits} from '../tools/own-comments.mjs';
import * as RapierNativeOps from './native-ops.mjs';
import * as RapierNativeTransport from './native-transport.mjs';
import * as RapierPreferenceDefinitions from './preferences.mjs';

const platformSrc = readFileSync(new URL('./platform.js', import.meta.url), 'utf8');
const selfSrc = readFileSync(new URL('./speedracer-request-timeout.test.mjs', import.meta.url), 'utf8');
const RapierProducts = pageProducts();

function createClock() {
	let now = 1000;
	let seq = 0;
	const timers = new Map();
	return {
		timers,
		setTimeout(fn, ms, ...args) {
			const delay = Math.max(0, Number(ms) || 0);
			const id = ++seq;
			timers.set(id, {id, due: now + delay, delay, fn, args});
			return id;
		},
		clearTimeout(id) {
			timers.delete(id);
		},
		advance(ms) {
			const target = now + ms;
			for (;;) {
				let next = null;
				for (const item of timers.values()) {
					if (item.due <= target && (!next || item.due < next.due || (item.due === next.due && item.id < next.id))) {
						next = item;
					}
				}
				if (!next) break;
				timers.delete(next.id);
				now = next.due;
				next.fn(...next.args);
			}
			now = target;
		},
	};
}

async function flushMicrotasks(turns = 12) {
	for (let i = 0; i < turns; i++) await Promise.resolve();
}

async function bootSpeedracer({autoInitialize = true} = {}) {
	const clock = createClock();
	const posted = [];
	const listeners = new Map();
	const store = new Map();
	const storage = {
		getItem(k) { return store.has(k) ? store.get(k) : null; },
		setItem(k, v) { store.set(k, String(v)); },
		removeItem(k) { store.delete(k); },
	};
	const parentWindow = {
		postMessage(message, targetOrigin) {
			posted.push({message, targetOrigin});
		},
	};
	const win = {
		name: 'speedracer',
		RapierPro: RapierProState,
		RapierProducts,
		RapierAdultGate,
		RapierLedger,
		RapierNativeOps,
		RapierPreferenceDefinitions,
		RapierNativeTransport,
		localStorage: storage,
		sessionStorage: storage,
		location: {origin: 'https://rapier.app', protocol: 'https:', hostname: 'rapier.app', pathname: '/', href: 'https://rapier.app/', hash: '', search: ''},
		navigator: {userAgent: 'Mozilla/5.0'},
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
		addEventListener(type, fn) {
			const list = listeners.get(type) || [];
			list.push(fn);
			listeners.set(type, list);
		},
		removeEventListener(type, fn) {
			const list = listeners.get(type) || [];
			const idx = list.indexOf(fn);
			if (idx >= 0) list.splice(idx, 1);
		},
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
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
		setInterval: () => 0,
		clearInterval: () => {},
		queueMicrotask,
		console: {warn() {}, error() {}, log() {}},
	};
	win.window = win;
	win.self = win;
	win.top = parentWindow;
	win.parent = parentWindow;
	win.globalThis = win;

	function deliverHostReply(payload, origin = 'https://host.speedracer.test') {
		for (const fn of listeners.get('message') || []) {
			fn({source: parentWindow, origin, data: Object.assign({jsonrpc: '2.0'}, payload)});
		}
	}

	vm.runInNewContext(platformSrc, win);

	if (autoInitialize) {
		const initReq = posted.find((entry) => entry.message.method === 'ui/initialize');
		assert.ok(initReq);
		deliverHostReply({
			id: initReq.message.id,
			result: {
				protocolVersion: '2026-01-26',
				hostCapabilities: {
					openLinks: true,
					extensions: {'website.rapier/speedracer': {store: true, files: true}},
				},
			},
		});
		await flushMicrotasks();
		for (const entry of posted.filter((item) => item.message.method === 'speedracer/store/get')) {
			deliverHostReply({id: entry.message.id, result: {value: null, version: 0}});
		}
		await win.RapierPlatform.environment.ready();
		clock.advance(10000);
	}

	return {win, clock, posted, deliverHostReply};
}

test('this test file carries no comments', () => {
	assert.deepEqual(ownCommentHits('repo/shell/speedracer-request-timeout.test.mjs', selfSrc), []);
});

test('a speedracer request with no reply rejects after timeout, frees waiting queues, and ignores a late reply', async () => {
	const {win, clock, posted, deliverHostReply} = await bootSpeedracer();
	const beforeCount = posted.length;

	let openSettled = null;
	const opening = win.RapierPlatform.files.open().then(
		(value) => { openSettled = {ok: true, value}; },
		(error) => { openSettled = {ok: false, error}; },
	);
	await flushMicrotasks();

	const openReq = posted.slice(beforeCount).find((entry) => entry.message.method === 'speedracer/files/open');
	assert.ok(openReq, 'expected speedracer/files/open request');
	const requestTimers = [...clock.timers.values()];
	assert.equal(requestTimers.length, 1);
	const timeoutMs = requestTimers[0].delay;
	assert.equal(timeoutMs, 120000);

	let firstWriteError = null;
	const firstWrite = win.RapierPlatform.preferences.write('theme', 'dark').catch((error) => {
		firstWriteError = error;
	});
	await flushMicrotasks();
	const firstPut = posted.find((entry) => entry.message.method === 'speedracer/store/put');
	assert.ok(firstPut);

	let secondWriteDone = false;
	const secondWrite = win.RapierPlatform.preferences.write('theme', 'light').then((res) => {
		secondWriteDone = true;
		return res;
	});

	clock.advance(timeoutMs - 1);
	await flushMicrotasks();
	assert.equal(openSettled, null);
	assert.equal(firstWriteError, null);
	assert.equal(secondWriteDone, false);

	clock.advance(1);
	await opening;
	await firstWrite;
	await flushMicrotasks();

	assert.equal(openSettled?.ok, false);
	assert.equal(openSettled?.error?.code, 'timeout');
	assert.match(String(openSettled?.error?.message || ''), /speedracer\/files\/open/);
	assert.equal(firstWriteError?.code, 'timeout');

	const puts = posted.filter((entry) => entry.message.method === 'speedracer/store/put');
	assert.equal(puts.length, 2, 'second write must be freed once the hung first write times out');
	assert.equal(puts[1].message.params.ifVersion, 0);

	deliverHostReply({
		id: openReq.message.id,
		result: {id: 'late-file', name: 'late.md', version: '1', type: 'text/markdown', content: new Blob(['# Late\n'])},
	});
	deliverHostReply({
		id: firstPut.message.id,
		result: {version: 999},
	});
	await flushMicrotasks();

	deliverHostReply({
		id: puts[1].message.id,
		result: {version: 1},
	});
	await secondWrite;
	assert.equal(secondWriteDone, true);

	const thirdWrite = win.RapierPlatform.preferences.write('theme', 'sepia');
	await flushMicrotasks();
	const thirdPut = posted.filter((entry) => entry.message.method === 'speedracer/store/put')[2];
	assert.equal(thirdPut.message.params.ifVersion, 1, 'late reply from timed-out put must not overwrite preferenceVersion');
	deliverHostReply({id: thirdPut.message.id, result: {version: 2}});
	await thirdWrite;
	assert.equal(clock.timers.size, 0);
});

test('in-time reply clears its request timer and non-host 10s initialize fallback leaves no dangling timer', async () => {
	const {win, clock, posted, deliverHostReply} = await bootSpeedracer();
	const countBefore = posted.length;
	const linkPromise = win.RapierPlatform.host.externalOpen('https://rapier.website');
	await flushMicrotasks();
	const linkReq = posted.slice(countBefore).find((entry) => entry.message.method === 'ui/open-link');
	assert.ok(linkReq);
	assert.equal(clock.timers.size, 1);
	deliverHostReply({id: linkReq.message.id, result: {}});
	assert.equal(await linkPromise, true);
	assert.equal(clock.timers.size, 0);

	const unhosted = await bootSpeedracer({autoInitialize: false});
	let readyError = null;
	const waiting = unhosted.win.RapierPlatform.environment.ready().catch((error) => { readyError = error; });
	unhosted.clock.advance(10000);
	await waiting;
	assert.match(String(readyError?.message || ''), /speedracer host/);
	assert.equal(unhosted.win.RapierPlatform.recovery.ownsStore, false);
	assert.equal(unhosted.clock.timers.size, 0);
});
