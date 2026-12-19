import assert from 'node:assert/strict';
import test from 'node:test';
import {parseJSON, stringifyJSON, cloneJSON, inheritJSON, equalJSON} from '../notes/json-custody.mjs';
import {parseIndex, serializeIndex, stampNoteControls} from '../notes/model.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {readSyncStateFrozen, readSyncStateBytes, encodeSyncState, SYNC_STATE_FILE} from '../notes/sync-state.mjs';
import {createProviderMetadata} from '../notes/sync-provider-metadata.mjs';

test('json-custody preserves numeric literals, escaped and duplicate keys, deep nesting, and special refusals', () => {
	const raw = '{"dup":1.50,"dup":2.50,"esc\\"key\\\\\\u0041":[1e400,null,true,false,"hi"],"sub":{"z":12345678901234567890}}';
	const parsed = parseJSON(raw);
	assert.equal(parsed.dup, 2.5);
	assert.equal(parsed['esc"key\\A'][0], Infinity);
	const cloned = cloneJSON(parsed);
	const out = stringifyJSON(cloned, 1);
	assert(out.includes('2.50'));
	assert(!out.includes('1.50'));
	assert(out.includes('1e400'));
	assert(out.includes('12345678901234567890'));
	assert.equal(stringifyJSON(parseJSON(out), 1), out);
	assert.equal(equalJSON(parsed, cloned), true);

	const sparse = {a: 1, u: undefined, fn() {}, sym: Symbol('x'), arr: [1, undefined, () => {}, Symbol('y'), 2]};
	assert.equal(stringifyJSON(sparse), '{"a":1,"arr":[1,null,null,null,2]}');
	assert.equal(stringifyJSON(undefined), undefined);

	const leaf = {x: 1};
	assert.equal(stringifyJSON([leaf, leaf]), '[{"x":1},{"x":1}]');
	const cyclic = {a: 1};
	cyclic.self = cyclic;
	assert.throws(() => stringifyJSON(cyclic), TypeError);
	assert.throws(() => stringifyJSON({b: 1n}), TypeError);

	let deep = {v: 42};
	for (let i = 0; i < 15000; i++) deep = {n: deep};
	const deepStr = stringifyJSON(deep);
	assert(deepStr.endsWith('{"v":42}' + '}'.repeat(15000)));
});

test('stampNoteControls matches scalar and reminder changes without mutating unchanged controlVersions', () => {
	const before = {
		id: 'dev:1',
		pinned: false,
		colour: '',
		category: 'Work',
		archived: false,
		trashed: false,
		remind: {at: 1000, repeat: 'daily'},
		controlVersions: {section: 3},
	};
	const unchanged = {...before, controlVersions: {section: 3}};
	stampNoteControls(before, unchanged, 9, []);
	assert.deepEqual(unchanged.controlVersions, {section: 3});

	const pinnedChanged = {...before, pinned: true};
	stampNoteControls(before, pinnedChanged, 9, []);
	assert.deepEqual(pinnedChanged.controlVersions, {section: 3, pinned: 9});

	const touchedColour = {...before};
	stampNoteControls(before, touchedColour, 11, ['colour']);
	assert.deepEqual(touchedColour.controlVersions, {section: 3, colour: 11});
});

test('owner sidecar memoization, per-store sync-state cache, and no-op provider metadata puts stay isolated and consistent', async () => {
	const memA = new Map(), memB = new Map();
	const storeA = createByteStore({memory: memA});
	const storeB = createByteStore({memory: memB});
	await storeA.write(SYNC_STATE_FILE, encodeSyncState({plain: {provider: 'webdav', place: 'a', connectionId: 'c1'}}));
	await storeB.write(SYNC_STATE_FILE, encodeSyncState({plain: {provider: 'dropbox', place: 'b', connectionId: 'c2'}}));

	const frozenA1 = await readSyncStateFrozen(storeA);
	const frozenB1 = await readSyncStateFrozen(storeB);
	const frozenA2 = await readSyncStateFrozen(storeA);
	assert.equal(frozenA1, frozenA2, 'interleaved store reads must keep per-store frozen checkpoint reference');
	assert.notEqual(frozenA1, frozenB1);
	const mutableA = (await readSyncStateBytes(storeA)).state;
	mutableA.plain.place = 'mutated';
	assert.equal((await readSyncStateFrozen(storeA)).plain.place, 'a');

	const folder = createFolder({store: storeA, shared: false, namespace: () => 'dev'});
	try {
		await folder.create('# Alpha\n', 'Alpha.md');
		const r1 = await folder.read();
		r1.index.notes['Alpha.md'].colour = 'red';
		const r2 = await folder.read();
		assert.equal(r2.index.notes['Alpha.md'].colour, '', 'caller mutation must not leak into cached sidecar reading');

		const meta = createProviderMetadata({folder, provider: 'drive', admit: plain => plain?.connectionId === 'c1'});
		await meta.operations.put('file:Alpha.md', {id: 'drv-1'});
		const genAfterFirst = (await folder.read()).generation;
		await meta.operations.put('file:Alpha.md', {id: 'drv-1'});
		const genAfterRepeat = (await folder.read()).generation;
		assert.equal(genAfterRepeat, genAfterFirst, 'no-op provider metadata put must not rewrite notes.json');
		assert.deepEqual(await meta.operations.get('file:Alpha.md'), {id: 'drv-1'});
	} finally {
		folder.close();
	}
});
