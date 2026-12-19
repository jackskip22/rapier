// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const RED = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 1, 1, 1), BLUE = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 2, 2, 2, 2);
const TEXT = '# Picture note\n\n![](attachments/Picture.png)\n';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const HELD = /^Picture \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)\.png$/;

for (const version of ['remote', 'local']) test('keep ' + (version === 'remote' ? 'the other copy' : 'this device’s copy') + ' links the conflict copy the hold already made, and adds no file', async t => {
	const row = owned('held-media-copies-' + version); t.after(() => row.folder.close());
	await row.folder.createAttachment('Picture.png', RED, {exact: true});
	await row.folder.create(TEXT, 'Picture note.md');
	const {store} = memoryPlainStore();
	await store.put('Picture note.md', new TextEncoder().encode(TEXT), {ifAbsent: true});
	await store.area('attachments').put('Picture.png', BLUE, {ifAbsent: true});
	const session = createPlainSession({folder: row.folder, store, provider: 'dropbox', place: 'Rapier Notes', device: 'phone'});
	await session.connect();
	const run = await session.syncNow();
	assert.ok(run.media?.held?.some(held => held.name === 'attachments/Picture.png'), 'the picture is held: ' + JSON.stringify(run));
	const held = (await row.folder.store.list('attachments')).sort();
	assert.equal(held.length, 3, 'the hold keeps Picture.png and a conflict copy of each side: ' + held);

	const id = (await row.folder.read()).index.notes['Picture note.md'].id;
	const choice = await session.mediaChoice({file: 'Picture note.md', id, path: 'attachments/Picture.png'});
	const saved = await session.resolve({...choice, version});
	assert.equal(saved.act.operation, 'notes.sync.media');

	const files = (await row.folder.store.list('attachments')).sort();
	assert.deepEqual(files, held, 'choosing adds no file: ' + files);
	const chosen = version === 'remote' ? BLUE : RED, leaf = saved.media.selected.slice('attachments/'.length);
	assert.match(leaf, HELD, 'the note links the conflict copy of the chosen side');
	assert.equal(sha(await row.folder.store.read(saved.media.selected)), sha(chosen));
	const linked = decodeURIComponent(row.text('Picture note.md'));
	assert.ok(linked.includes('](attachments/' + leaf + ')') && !linked.includes('](attachments/Picture.png)'), 'the note links it: ' + row.text('Picture note.md'));
	assert.equal(sha(await row.folder.store.read('attachments/Picture.png')), sha(RED), 'this device keeps its original under its name');
	const there = await store.area('attachments').get(leaf);
	assert.equal(there && sha(there.bytes), sha(chosen), 'storage holds the linked copy');
	assert.equal(new Set(await Promise.all(files.map(async name => sha(await row.folder.store.read('attachments/' + name))))).size, 2, 'each picture is kept');
});
