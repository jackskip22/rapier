// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned} from './witnesses/_notes-rig.mjs';

test('making notes one after another parses the index no more as the folder grows', async t => {
	const row = owned('index-create-scale'); t.after(() => row.folder.close());
	for (let i = 0; i < 40; i++) await row.folder.create(`# Note ${i}\n\nWords ${i}.\n`, `Note-${i}.md`);
	const before = row.folder.owner.indexParses;
	for (let i = 40; i < 50; i++) await row.folder.create(`# Note ${i}\n\nWords ${i}.\n`, `Note-${i}.md`);
	assert.equal(row.folder.owner.indexParses - before, 0, 'each new note reused the reading its own publication left');
	const {index} = await row.folder.read();
	assert.equal(Object.keys(index.notes).length, 50);
	assert.equal(new Set(Object.values(index.notes).map(entry => entry.id)).size, 50, 'every note has its own identity');
	const reopened = owned('index-create-scale');
	for (const [key, value] of row.data) reopened.data.set(key, value.slice());
	const cold = await reopened.folder.read();
	assert.deepEqual(cold.index.noteCounters, index.noteCounters, 'the counters on disk are the ones the cached reading kept');
	assert.deepEqual(Object.keys(cold.index.notes).sort(), Object.keys(index.notes).sort());
	await reopened.folder.close();
});

test('making a note copies none of the index, and the note it makes is the one a cold read finds', async t => {
	const row = owned('index-create-copies'); t.after(() => row.folder.close());
	for (let i = 0; i < 40; i++) await row.folder.create(`# Note ${i}\n\nWords ${i}.\n`, `Note-${i}.md`);
	const before = row.folder.owner.indexCopies;
	const made = [];
	for (let i = 40; i < 50; i++) made.push(await row.folder.create(`# Note ${i}\n\nWords ${i}.\n`, `Note-${i}.md`));
	assert.equal(row.folder.owner.indexCopies - before, 0, 'no whole-index copy for a new note');
	const {index} = await row.folder.read();
	for (const m of made) {
		assert.equal(index.notes[m.file].id, m.id);
		assert.match(index.notes[m.file].revision, /^sha256:[0-9a-f]{64}$/);
		assert.equal(index.notes[m.file].canonicalHistory, m.ledger.sha256);
	}
	const reopened = owned('index-create-copies');
	for (const [key, value] of row.data) reopened.data.set(key, value.slice());
	const cold = await reopened.folder.read();
	assert.deepEqual(cold.index, index, 'a cold reader sees exactly the index the owner kept');
	await reopened.folder.close();
});
