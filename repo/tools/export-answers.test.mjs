// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const engine = readFileSync(resolve(root, 'editor/engine.js'), 'utf8');
const share = readFileSync(resolve(root, 'editor/share-part.js'), 'utf8');

async function exportWith(result, native = true) {
	const toasts = [];
	const ctx = vm.createContext({Object, String, showToast: (msg, type) => toasts.push([msg, type]),
		window: {RapierPlatform: {environment: {native}}}, _download: async () => true});
	vm.runInContext(declarations(engine, ['_rapierExportOutcome']) + '\n' + declarations(share, ['_rapierExportSave']), ctx);
	const saved = await ctx._rapierExportSave(new Blob(['x']), 'note.txt', async () => result, {check() {}});
	return {saved, toasts};
}

test('a confirmed native export says it was saved', async () => {
	const {saved, toasts} = await exportWith({status: 'confirmed', confirmed: true, destinationName: 'note.txt'});
	assert.equal(saved, true);
	assert.deepEqual(toasts.map(t => t[0]), ['Saved note.txt']);
});

test('an export Android never answered says it was not saved', async () => {
	const {saved, toasts} = await exportWith({status: 'unconfirmed', confirmed: false});
	assert.equal(saved, false);
	assert.deepEqual(toasts.map(t => t[0]), ['Couldn’t save note.txt']);
});

test('a cancelled picker stays quiet, and a browser download adds no line', async () => {
	assert.deepEqual((await exportWith({status: 'cancelled', confirmed: false})).toasts, []);
	assert.deepEqual((await exportWith({status: 'confirmed', confirmed: true}, false)).toasts, []);
});
