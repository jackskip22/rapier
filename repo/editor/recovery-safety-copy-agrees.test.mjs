// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {functionSource, SOURCE_ROOT} from '../tools/witnesses/_export-source-lib.mjs';

const KEY = 'rapier-recovery-snapshot';
function quotaStorage(quota) {
	const items = new Map(), used = () => [...items].reduce((n, [k, v]) => n + k.length + v.length, 0);
	return {
		items,
		get length() { return items.size; },
		key: at => [...items.keys()][at] ?? null,
		getItem: key => items.has(key) ? items.get(key) : null,
		setItem(key, value) {
			value = String(value);
			if (used() - (items.has(key) ? key.length + items.get(key).length : 0) + key.length + value.length > quota) {
				const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error;
			}
			items.set(key, value);
		},
		removeItem: key => { items.delete(key); },
	};
}
function writer(localStorage) {
	const context = vm.createContext({
		localStorage, crypto: {randomUUID}, console, window: {},
		RAPIER_DOC_ID: 'doc-1', _rapierEmbed: {active: false, refused: false},
		_rapierPersistenceRuntime: {recoveryHeld: false, recoveryBase: '', snapshotSequence: 0, snapshotWritten: 0},
		rapierHolds: () => false, _rapierSavedBaselineValid: () => true, _rapierSavedBaseline: value => value ?? null,
		_rapierLocalSnapshotFits: () => true, _rapierRecoverySnapshotKey: () => KEY, _rapierNormalizeVirtualDocumentKind: () => '',
		_classifyDocKind: () => 'svg', _rapierSegmentIdentity: () => [], _rapierRecoveryStateIntegrity: () => 'state',
		_rapierTextIntegrity: text => String(text).length, _rapierSeenAwaiting: () => false, _rapierIntegrityOf: text => ({chars: text.length}),
		_rapierRecoveryBomManifest: () => '', _rapierRecoveryEncodingManifest: () => '',
		_rapierDepartureDocKey: authority => authority ? KEY + ':doc:' + encodeURIComponent(authority) : '',
		RapierLedger: {historyEnvelope: () => ({}), readLedger: () => {}},
		RapierRecoveryWorker: {preparedSnapshot: () => null, preparedLedger: () => true, recoveryHistoryDigest: () => 'digest',
			recoveryBodyParts: text => [text], recoveryHeaderIntegrity: header => header.saveAsRequired + ':' + header.bodyKey},
	});
	vm.runInContext(functionSource(SOURCE_ROOT, 'editor/engine.js', '_writeLocalSnapshot'), context);
	return context._writeLocalSnapshot;
}
const painting = 'x'.repeat(1_000_000), authority = 'doc:painting';
const ledger = {format: 'rapier-ledger/2', documentAuthority: authority, complete: true, head: {revision: 3, root: 'r', metadata: {filename: 'Painting.svg', docKind: 'svg'}}};
const write = (write, saveAsRequired, savedGeneration) => write(painting, 'Painting.svg', 3, 3, true, savedGeneration, authority, '', saveAsRequired, 'svg', 1, [], ledger, false, {});
const header = (storage, key = KEY) => JSON.parse(storage.getItem(key));

test('a save at the same generation rewrites the safety copy even when storage has no room for another body', () => {
	const storage = quotaStorage(2_600_000), save = writer(storage);
	assert.equal(write(save, true, 1), true, 'the unsaved painting has its safety copy');
	const before = header(storage);
	assert.equal(write(save, false, 3), true, 'the save rewrote the safety copy');
	for (const key of [KEY, KEY + ':doc:' + encodeURIComponent(authority)]) {
		const after = header(storage, key);
		assert.equal(after.saveAsRequired, false, `${key} still asks for Save As after the save`);
		assert.equal(after.savedGeneration, 3, `${key} does not know the painting was saved`);
		assert.equal(storage.getItem(after.bodyKey), painting, `${key} lost its body`);
	}
	assert.equal(header(storage).bodyKey, before.bodyKey, 'the unchanged body was copied, not reused');
	assert.equal([...storage.items.keys()].filter(key => key.includes(':body:')).length, 2, 'a body was left behind');
});

test('new text still gets a new body, and the old one goes', () => {
	const storage = quotaStorage(10_000_000), save = writer(storage);
	write(save, true, 1);
	const first = header(storage).bodyKey;
	assert.equal(save(painting + 'y', 'Painting.svg', 4, 4, true, 1, authority, '', true, 'svg', 1, [], {...ledger, head: {...ledger.head, revision: 4}}, false, {}), true);
	const next = header(storage);
	assert.notEqual(next.bodyKey, first);
	assert.equal(storage.getItem(first), null, 'the old body was not removed');
	assert.equal(storage.getItem(next.bodyKey), painting + 'y');
});

test('a refused header leaves the old copy and its body whole', () => {
	const storage = quotaStorage(2_600_000), save = writer(storage);
	write(save, true, 1);
	const before = storage.getItem(KEY), body = header(storage).bodyKey;
	const setItem = storage.setItem;
	storage.setItem = (key, value) => { if (key === KEY) { const error = new Error('quota'); error.name = 'QuotaExceededError'; throw error; } return setItem(key, value); };
	assert.equal(write(save, false, 3), false);
	assert.equal(storage.getItem(KEY), before);
	assert.equal(storage.getItem(body), painting, 'the kept body was removed with the refused header');
});
