// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import * as RapierRecoveryWorker from '../editor/recovery-worker.mjs';
import {_rapierRecoveryStateFields} from '../editor/recovery-policy.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const engine = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
const names = ['_rapierSegmentIdentity', '_rapierRecoveryStateManifest', '_rapierRecoveryStateIntegrity', '_rapierRecoveryStateEntry',
	'_rapierNormalizeVirtualDocumentKind', '_classifyDocKind', '_rapierTextIntegrity'];

const context = owner => {
	const counts = {hash: 0};
	const ctx = vm.createContext({RapierRecoveryWorker: owner, _rapierRecoveryStateFields,
		RapierSourceStore: {textIntegrity: text => (counts.hash++, 'i' + text.length)}});
	vm.runInContext(declarations(engine, names) + '\nObject.assign(globalThis, {' + names.join(',') + '});', ctx);
	return {ctx, counts};
};

const table = size => RapierRecoveryWorker.recoveryRows(Array.from({length: size}, (_, index) =>
	RapierRecoveryWorker.recoveryRow(index + 1, 'paragraph', index * 10, index * 10 + 8, 'h' + index)));

test('a module table is checked and stated once per copy, with the same answers', () => {
	const {ctx, counts} = context(RapierRecoveryWorker);
	const rows = table(2000);
	const state = {filename: 'big.md', docKind: 'markdown', generation: 3, documentRevision: 3, nextBlockId: 2001, segmentIdentity: rows};
	const fresh = context(null).ctx;
	const expected = fresh._rapierRecoveryStateManifest(state);
	assert.equal(ctx._rapierRecoveryStateManifest(state), expected);
	const first = ctx._rapierRecoveryStateIntegrity(state);
	assert.equal(ctx._rapierRecoveryStateIntegrity({...state}), first);
	assert.equal(ctx._rapierRecoveryStateIntegrity({...state}), first);
	assert.equal(counts.hash, 1);
	assert.equal(first, fresh._rapierRecoveryStateIntegrity(state));
	const later = {...state, generation: 4};
	assert.equal(ctx._rapierRecoveryStateManifest(later), fresh._rapierRecoveryStateManifest(later));
	assert.notEqual(ctx._rapierRecoveryStateIntegrity(later), undefined);
	assert.equal(counts.hash, 2);
	assert.equal(ctx._rapierSegmentIdentity(rows, 2001), rows);
	assert.equal(ctx._rapierSegmentIdentity(rows, 2000), null);
});

test('a checked module table is not walked again', () => {
	const {ctx} = context(RapierRecoveryWorker);
	const rows = table(500);
	assert.equal(ctx._rapierSegmentIdentity(rows), rows);
	let walked = 0;
	const spy = Object.getOwnPropertyDescriptor(Array.prototype, 'every');
	Object.defineProperty(Array.prototype, 'every', {...spy, value(...args) { if (this === rows) walked++; return spy.value.apply(this, args); }});
	try {
		for (let i = 0; i < 3; i++) assert.equal(ctx._rapierSegmentIdentity(rows), rows);
	} finally { Object.defineProperty(Array.prototype, 'every', spy); }
	assert.equal(walked, 0);
});

test('plain rows are still copied into their written types and refused when wrong', () => {
	const {ctx} = context(RapierRecoveryWorker);
	assert.deepEqual(JSON.parse(JSON.stringify(ctx._rapierSegmentIdentity([['1', 'p', '0', '2', 'h']]))), [[1, 'p', 0, 2, 'h']]);
	assert.equal(ctx._rapierSegmentIdentity([[1, 'p', 0, 2, 'h'], [1, 'p', 2, 3, 'h']]), null);
	assert.equal(ctx._rapierSegmentIdentity([[1, 'p', 4, 2, 'h']]), null);
	assert.equal(ctx._rapierSegmentIdentity([[1, 'p', 0, 2, 'h']], 1), null);
	assert.notEqual(ctx._rapierSegmentIdentity([[1, 'p', 0, 2, 'h']], 2), null);
});
