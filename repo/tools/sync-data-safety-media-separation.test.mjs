// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const recA = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3);
const recB = Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7);
const picA = Uint8Array.of(137, 80, 78, 71, 11, 22);
const picB = Uint8Array.of(137, 80, 78, 71, 33, 44);

test('a trashed note referencing a same-name recording or picture is relocated cleanly without blocking live notes', async t => {
	const a = owned('trash-media-a'), b = owned('trash-media-b');
	t.after(async () => { await a.folder.close(); await b.folder.close(); });

	await a.folder.createAudio('Ideas.md', '', recA, 'Ideas.1.webm', {exact: true});
	await a.folder.create('# Ideas A\n\n[Recording 0:05](audio/Ideas.1.webm)\n', 'Ideas.md');

	await b.folder.createAudio('Ideas.md', '', recB, 'Ideas.1.webm', {exact: true});
	await b.folder.create('# Ideas B\n\n[Recording 0:09](audio/Ideas.1.webm)\n', 'Draft.md');
	await b.folder.mark(['Draft.md']);
	await b.folder.create('# Important\n\nLive note that must sync.\n', 'Important.md');

	const cloud = memoryPlainStore();
	cloud.store.place = 'trash-media:fixture:marker';
	const sA = createPlainSession({folder: a.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devA', now: () => 1796217600000});
	const sB = createPlainSession({folder: b.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devB', now: () => 1796217600000});
	await sA.connect(); await sB.connect();

	await sA.syncNow();
	await sB.syncNow();
	assert.equal((await sB.syncNow()).state, 'synced');
	assert.equal((await sA.syncNow()).state, 'synced');
	assert.equal(a.text('Important.md'), '# Important\n\nLive note that must sync.\n');
	assert.deepEqual(await b.folder.store.read('audio/Ideas.1.webm'), recA);
	const audioB = await b.folder.store.list('audio');
	const copyLeaf = audioB.find(n => n !== 'Ideas.1.webm');
	assert.ok(copyLeaf);
	assert.deepEqual(await b.folder.store.read('audio/' + copyLeaf), recB);
	assert.ok(b.text('Draft.md').includes(encodeURIComponent(copyLeaf).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())));
});

test('fresh same-name picture separation keeps Obsidian wikilink embeds unencoded instead of writing %20%28', async t => {
	const a = owned('wiki-media-a'), b = owned('wiki-media-b');
	t.after(async () => { await a.folder.close(); await b.folder.close(); });

	await a.folder.createAttachment('pic.png', picA, {exact: true});
	await a.folder.create('# A\n\n![[attachments/pic.png]]\n', 'A.md');
	await b.folder.createAttachment('pic.png', picB, {exact: true});
	await b.folder.create('# B\n\n![[attachments/pic.png]]\n', 'B.md');

	const cloud = memoryPlainStore();
	cloud.store.place = 'wiki-media:fixture:marker';
	const sA = createPlainSession({folder: a.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devA', now: () => 1796217600000});
	const sB = createPlainSession({folder: b.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devB', now: () => 1796217600000});
	await sA.connect(); await sB.connect();

	for (let pass = 0; pass < 2; pass++) { await sA.syncNow(); await sB.syncNow(); }
	assert.equal((await sB.syncNow()).state, 'synced');
	const textB = b.text('B.md');
	assert.ok(textB.includes('![[attachments/pic (conflict 2026-12-02).png]]'), textB);
	assert.ok(!textB.includes('%20'), textB);
});
