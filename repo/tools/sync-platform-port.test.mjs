// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {proStateSource} from '../family/pro-state.mjs';
import {nativeProduct, pageProductsSource} from '../family/products.mjs';
import * as RapierPreferenceDefinitions from '../shell/preferences.mjs';

function bootPlatform({platformId = 'android', capabilities = {syncTransport: true}} = {}) {
	const sent = [];
	const hostListeners = new Set();
	const RapierHost = {
		onmessage: null,
		addEventListener(type, fn) { if (type === 'message') hostListeners.add(fn); },
		removeEventListener(type, fn) { hostListeners.delete(fn); },
		postMessage(raw) {
			const msg = JSON.parse(raw);
			sent.push(msg);
			let result = {};
			if (msg.operation === 'platform.state') {
				result = {
					platformId,
					capabilities,
					notesStoreGeneration: 'gen-1',
					pro: {...nativeProduct(platformId === 'windows' ? 'windows' : 'android', 'rapier'), revision: 1, state: 'unlocked', ownership: 'owned', message: ''},
				};
			} else if (msg.operation === 'sync.status') {
				result = {state: 'ready', listing: true, ready: true};
			} else if (msg.operation === 'sync.bootstrap') {
				result = {schema: 1, available: true, providers: []};
			}
			queueMicrotask(() => {
				const ev = {data: JSON.stringify({type: 'response', id: msg.id, ok: true, result})};
				if (typeof RapierHost.onmessage === 'function') RapierHost.onmessage(ev);
				for (const fn of hostListeners) fn(ev);
			});
		},
	};
	const el = () => ({
		style: {},
		classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
		setAttribute() {},
		removeAttribute() {},
		appendChild() {},
		remove() {},
		addEventListener() {},
	});
	const doc = {
		documentElement: el(),
		head: el(),
		body: el(),
		getElementById: () => null,
		querySelector: () => null,
		querySelectorAll: () => [],
		createElement: () => el(),
		addEventListener() {},
		removeEventListener() {},
	};
	const win = {
		RapierPreferenceDefinitions,
		name: '',
		__RAPIER_NATIVE_PLATFORM_ID: platformId,
		RapierHost,
		document: doc,
		location: {href: 'https://appassets.androidplatform.net/assets/rapier.html', origin: 'https://appassets.androidplatform.net', protocol: 'https:', pathname: '/assets/rapier.html', search: '', hash: ''},
		history: {state: null, length: 1, replaceState() {}, pushState() {}, go() {}},
		navigator: {userAgent: 'Mozilla/5.0', storage: {}},
		localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		matchMedia: () => ({matches: false, addEventListener() {}}),
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() { return true; },
		CustomEvent: class CustomEvent { constructor(t, i = {}) { this.type = t; this.detail = i.detail; } },
		Event: class Event { constructor(t) { this.type = t; } },
		URL,
		Blob,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Promise,
		Object,
		Number,
		String,
		Boolean,
		Math,
		Date,
		RegExp,
		Map,
		Set,
		WeakMap,
		Error,
		TypeError,
		RangeError,
		DOMException,
		crypto,
		btoa,
		atob,
		structuredClone,
		queueMicrotask,
		setTimeout,
		clearTimeout,
		console,
	};
	win.window = win;
	win.self = win;
	win.top = win;
	win.parent = win;
	win.globalThis = win;
	const ctx = vm.createContext(win);
	vm.runInContext(pageProductsSource(), ctx);
	vm.runInContext(proStateSource(), ctx);
	vm.runInContext('globalThis.RapierStorage = {scope: "", preferences: new Proxy({}, {get: (_, k) => ({key: "pref:" + String(k)})})};', ctx);
	vm.runInContext(readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8'), ctx);
	return {win, sent};
}

test('RapierPlatform.host.syncTransport is exposed on the shipped platform port when capability syncTransport is enabled', async () => {
	const android = bootPlatform({platformId: 'android', capabilities: {syncTransport: true}});
	await android.win.RapierPlatform.environment.ready();
	assert.equal(typeof android.win.RapierPlatform.host.syncTransport, 'function');
	const status = await android.win.RapierPlatform.host.syncTransport('status', {});
	assert.deepEqual({...status}, {state: 'ready', listing: true, ready: true});
	assert.equal(android.sent.at(-1)?.operation, 'sync.status');

	const locked = bootPlatform({platformId: 'android', capabilities: {syncTransport: false}});
	await locked.win.RapierPlatform.environment.ready();
	assert.equal(locked.win.RapierPlatform.host.syncTransport, null);

	const windows = bootPlatform({platformId: 'windows', capabilities: {syncTransport: true}});
	await windows.win.RapierPlatform.environment.ready();
	assert.equal(typeof windows.win.RapierPlatform.host.syncTransport, 'function');
	await assert.rejects(() => windows.win.RapierPlatform.host.syncTransport('file.open', {}), /unsupported sync operation/);
	const boot = await windows.win.RapierPlatform.host.syncTransport('sync.bootstrap', {});
	assert.equal(boot.available, true);
});
