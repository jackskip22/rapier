// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, contentHash} from './witnesses/_notes-rig.mjs';

function makeSession(dev, world, folderName) {
	const store = createWebDAVPlainStore({
		fetch: world.fetch,
		...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + folderName + '/',
		authorizeEndpoint: async () => true,
	});
	return {
		store,
		session: createPlainSession({folder: dev.folder, store, provider: 'webdav', place: folderName, device: dev.folder.scope}),
	};
}

test('two devices creating live todo.md and Todo.md never spawn todo 2.md/todo 3.md, hold the pair as case, and sync other notes', async t => {
	const world = otherWorld();
	const one = owned('case-live-one'), two = owned('case-live-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });

	await one.folder.create('# todo\n\nFrom desktop.\n', 'todo.md');
	const a = makeSession(one, world, 'CaseLive');
	await a.store.destinationIdentity({create: true});
	await a.store.connect();
	await a.session.connect();
	await a.session.syncNow();

	await two.folder.create('# Todo\n\nFrom phone offline.\n', 'Todo.md');
	await two.folder.create('# Journal\n\nMust still sync cleanly.\n', 'Journal.md');
	const b = makeSession(two, world, 'CaseLive');
	await b.store.connect();
	await b.session.connect();

	await b.session.syncNow();
	const second = await b.session.syncNow();
	const notesTwo = Object.keys((await two.folder.read()).index.notes).sort();
	assert.deepEqual(notesTwo, ['Journal.md', 'Todo.md'], 'no todo 2.md or todo 3.md duplicates spawned: ' + JSON.stringify(notesTwo));
	assert.equal(two.text('Todo.md'), '# Todo\n\nFrom phone offline.\n');
	assert.ok(second.attention.some(row => row.reason === 'case'), 'colliding pair held as case: ' + JSON.stringify(second));

	const remoteKeys = [...world.stores.webdav.keys()].filter(k => k.endsWith('.md')).map(k => k.split('/').at(-1)).sort();
	assert.deepEqual(remoteKeys, ['Journal.md', 'todo.md']);

	const {index} = await two.folder.read();
	await two.folder.rename({file: 'Todo.md', id: index.notes['Todo.md'].id, expectedDigest: await contentHash(two.text('Todo.md')), wanted: 'Todo-phone.md'});
	assert.equal((await b.session.syncNow()).state, 'synced');
	assert.equal(two.text('todo.md'), '# todo\n\nFrom desktop.\n');
	assert.equal(two.text('Todo-phone.md'), '# Todo\n\nFrom phone offline.\n');
	assert.equal((await a.session.syncNow()).state, 'synced');
	assert.equal(one.text('Journal.md'), '# Journal\n\nMust still sync cleanly.\n');
	assert.equal(one.text('Todo-phone.md'), '# Todo\n\nFrom phone offline.\n');
});

test('renaming note.md to Note.md and editing its words in one pass converges on the second device without spawning Note 2.md', async t => {
	const world = otherWorld();
	const one = owned('case-rename-edit-one'), two = owned('case-rename-edit-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });

	await one.folder.create('# note\n\nFirst draft.\n', 'note.md');
	const a = makeSession(one, world, 'CaseRenameEdit');
	await a.store.destinationIdentity({create: true});
	await a.store.connect();
	await a.session.connect();
	await a.session.syncNow();

	const b = makeSession(two, world, 'CaseRenameEdit');
	await b.store.connect();
	await b.session.connect();
	await b.session.syncNow();

	const idx1 = (await one.folder.read()).index;
	await one.folder.rename({file: 'note.md', id: idx1.notes['note.md'].id, expectedDigest: await contentHash(one.text('note.md')), wanted: 'Note.md'});
	const afterRename = (await one.folder.read()).index;
	const updated = '# Note\n\nFirst draft.\n\nSecond paragraph added after rename.\n';
	await one.folder.save({file: 'Note.md', id: afterRename.notes['Note.md'].id, expectedDigest: await contentHash(one.text('Note.md')), text: updated});
	assert.equal((await a.session.syncNow()).state, 'synced');

	const resB = await b.session.syncNow();
	assert.equal(resB.state, 'synced', 'second device settles cleanly: ' + JSON.stringify(resB));
	const liveTwo = Object.entries((await two.folder.read()).index.notes).filter(([, entry]) => entry.trashed !== true).map(([name]) => name);
	assert.deepEqual(liveTwo, ['Note.md']);
	assert.equal(two.text('Note.md'), updated);
});

test('case-colliding attachments (photo.png vs Photo.png) hold with case without blocking unrelated notes', async t => {
	const world = otherWorld();
	const one = owned('case-pic-one'), two = owned('case-pic-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });

	const picA = Uint8Array.of(137, 80, 78, 71, 1, 2, 3, 4);
	const picB = Uint8Array.of(137, 80, 78, 71, 5, 6, 7, 8);
	await one.folder.createAttachment('photo.png', picA, {exact: true});
	await one.folder.create('# A\n\n![a](attachments/photo.png)\n', 'A.md');
	const a = makeSession(one, world, 'CasePic');
	await a.store.destinationIdentity({create: true});
	await a.store.connect();
	await a.session.connect();
	await a.session.syncNow();

	await two.folder.createAttachment('Photo.png', picB, {exact: true});
	await two.folder.create('# B\n\n![b](attachments/Photo.png)\n', 'B.md');
	await two.folder.create('# Unrelated\n\nPlain text note.\n', 'Unrelated.md');
	const b = makeSession(two, world, 'CasePic');
	await b.store.connect();
	await b.session.connect();
	const resB = await b.session.syncNow();
	assert.ok(resB.attention.some(row => row.reason === 'case'), JSON.stringify(resB));
	assert.deepEqual(await two.folder.store.read('attachments/Photo.png'), picB);

	await a.session.syncNow();
	assert.equal(one.text('Unrelated.md'), '# Unrelated\n\nPlain text note.\n');
});
