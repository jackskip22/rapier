// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

function makeDoorContext({keys, heldLocks = new Set()}) {
	let needCalls = 0;
	const indexedDB = {
		databases: async () => [{name: 'rapier-draw'}],
		open(name) {
			assert.equal(name, 'rapier-draw');
			const req = {result: null, transaction: {abort() {}}, onsuccess: null, onerror: null, onupgradeneeded: null};
			queueMicrotask(() => {
				req.result = {
					close() {},
					transaction: () => ({
						objectStore: () => ({
							count() {
								const r = {result: keys.length, onsuccess: null, onerror: null};
								queueMicrotask(() => r.onsuccess?.());
								return r;
							},
							getAllKeys() {
								const r = {result: keys.slice(), onsuccess: null, onerror: null};
								queueMicrotask(() => r.onsuccess?.());
								return r;
							},
						}),
					}),
				};
				req.onsuccess?.();
			});
			return req;
		},
	};
	const locks = {
		async request(name, opts, cb) {
			if (opts?.ifAvailable && heldLocks.has(name)) return cb(null);
			return cb({name});
		},
	};
	const ctx = vm.createContext({
		console, Promise, Set, Map, Array, String, Number, RegExp, setTimeout, clearTimeout,
		location: {pathname: '/', search: '', hash: ''},
		RapierPreferences: {read: () => ''},
		RAPIER_STORAGE_FORBIDDEN: false,
		_rapierPartAvailable: name => name === 'drawing',
		_rapierNotesDoor: {born: false},
		_rapierBootFactsPublished: Promise.resolve(),
		indexedDB,
		navigator: {locks},
		document: {documentElement: {classList: {toggle() {}}}},
		RapierParts: {
			ready: () => false,
			need: async name => { if (name === 'drawing') needCalls++; },
		},
	});
	ctx.globalThis = ctx;
	ctx.window = {addEventListener() {}};
	vm.runInContext(readFileSync(new URL('./door.js', import.meta.url), 'utf8'), ctx);
	return {ctx, getNeeds: () => needCalls};
}

test('door skips loading the Drawing part when every pending Draw backup is locked by a live tab', async () => {
	const idA = '11111111-2222-3333-4444-555555555555';
	const idB = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

	const heldOnly = makeDoorContext({
		keys: [`pending.${idA}.1.json`, `pending.${idA}.2.json`],
		heldLocks: new Set([`rapier.draw.${idA}`]),
	});
	await new Promise(r => setTimeout(r, 20));
	assert.equal(heldOnly.getNeeds(), 0);

	const oneFree = makeDoorContext({
		keys: [`pending.${idA}.1.json`, `pending.${idB}.3.json`],
		heldLocks: new Set([`rapier.draw.${idA}`]),
	});
	await new Promise(r => setTimeout(r, 20));
	assert.equal(oneFree.getNeeds(), 1);
});
