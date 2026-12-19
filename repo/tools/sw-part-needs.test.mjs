// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash, webcrypto} from 'node:crypto';
import vm from 'node:vm';
import {PARTS} from './parts.mjs';

const source = await readFile(new URL('../shell/service-worker.js', import.meta.url), 'utf8');
const start = source.indexOf('const PART_FORMAT = 1;'), end = source.indexOf('\n}\n', source.indexOf('async function keepParts()')) + 3;
const body = new Map([['notes', new Uint8Array([1, 2, 3])], ['partshared', new Uint8Array([4, 5])], ['archive', new Uint8Array([6])], ['drawing', new Uint8Array([7])]]);
const sri = bytes => createHash('sha384').update(bytes).digest('base64');
const pin = id => ({id, file: 'rapier-' + id + '-0000000000000000.txt', bytes: body.get(id).length, sri: sri(body.get(id)), release: '9.9.9',
	...(PARTS.find(part => part.id === id).needs ? {needs: PARTS.find(part => part.id === id).needs} : {})});
async function install(stored) {
	const files = new Map(stored.map(key => [key, {release: '9.9.8'}])), fetched = [];
	const store = {getAllKeys: () => request([...files.keys()]), get: key => request(files.get(key)), put: (value, key) => { files.set(key, value); return request(key); },
		delete: key => { files.delete(key); return request(undefined); }};
	function request(result) { return {result}; }
	const db = {transaction: () => { const tx = {objectStore: () => store}; queueMicrotask(() => tx.oncomplete?.()); return tx; }, close() {}};
	const indexedDB = {open: () => { const req = {result: db}; queueMicrotask(() => req.onsuccess?.()); return req; }};
	const pins = ['archive', 'partshared', 'notes', 'drawing'].map(pin);
	const context = {indexedDB, crypto: webcrypto, btoa, URL, Request, Uint8Array, Promise, self: {location: 'https://rapier.website/sw.js'},
		fetch: async request => { const id = /rapier-([a-z]+)-/.exec(new URL(request.url).pathname)[1]; fetched.push(id); return new Response(body.get(id)); }};
	vm.runInNewContext('const SHELL_PARTS = ' + JSON.stringify(pins) + ";\nconst PART_DIRECTORY = 'parts/';\n" + source.slice(start, end) + '\nglobalThis.keepParts = keepParts;', context);
	await context.keepParts();
	return {fetched: fetched.sort(), files};
}

test('an update brings each used part and every part it needs, nothing else', async () => {
	assert.ok(PARTS.find(part => part.id === 'notes').needs.includes('partshared'), 'Notes needs Shared since B2');
	const notes = await install(['parts/rapier-notes-1111111111111111.txt']);
	assert.deepEqual(notes.fetched, ['archive', 'notes', 'partshared'], 'Notes brings Archive and Shared');
	assert.ok(notes.files.has('parts/rapier-partshared-0000000000000000.txt'));
	assert.deepEqual((await install([])).fetched, [], 'a person who used no part gets none');
});
