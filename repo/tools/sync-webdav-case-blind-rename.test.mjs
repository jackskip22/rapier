// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, contentHash} from './witnesses/_notes-rig.mjs';

const WORDS = '# note\n\nThe only copy of these words.\n';

function caseBlind(world) {
	const files = world.stores.webdav;
	return (url, init = {}) => {
		const target = new URL(url), same = [...files.keys()].find(key => key !== target.pathname && key.toLowerCase() === target.pathname.toLowerCase());
		if (same) target.pathname = same;
		return world.fetch(target.href, init);
	};
}

async function renameNote(dev, from, to) {
	const {index} = await dev.folder.read();
	return dev.folder.rename({file: from, id: index.notes[from].id, expectedDigest: await contentHash(dev.text(from)), wanted: to});
}

test('a case-only rename on a WebDAV server that ignores capitals keeps the note on the server and on every device', async t => {
	const world = otherWorld(), fetch = caseBlind(world);
	const open = () => createWebDAVPlainStore({fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Blind/', authorizeEndpoint: async () => true});
	const one = owned('webdav-blind-one'), two = owned('webdav-blind-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });
	await one.folder.create(WORDS, 'note.md');

	const storeOne = open();
	await storeOne.destinationIdentity({create: true});
	await storeOne.connect();
	const a = createPlainSession({folder: one.folder, store: storeOne, provider: 'webdav', place: 'Blind', device: 'one'});
	await a.connect(); await a.syncNow();
	const storeTwo = open(); await storeTwo.connect();
	const b = createPlainSession({folder: two.folder, store: storeTwo, provider: 'webdav', place: 'Blind', device: 'two'});
	await b.connect(); await b.syncNow();
	assert.equal(two.text('note.md'), WORDS, 'the second device has the note before the rename');

	await renameNote(one, 'note.md', 'Note.md');
	await a.syncNow(); await a.syncNow();
	const remote = [...world.stores.webdav.entries()].filter(([key]) => /\/note\.md$/i.test(key));
	assert.equal(remote.length, 1, 'the server keeps the note under one name: ' + JSON.stringify([...world.stores.webdav.keys()]));
	assert.equal(new TextDecoder().decode(remote[0][1].bytes), WORDS, 'with its words');
	assert.equal(one.text('Note.md'), WORDS, 'this device keeps the renamed note');

	await b.syncNow(); await b.syncNow();
	const kept = (await two.folder.read()).index.notes, live = Object.entries(kept).filter(([, entry]) => entry.trashed !== true).map(([name]) => name);
	assert.equal(live.filter(name => /^note\.md$/i.test(name)).length, 1, 'the other device still has the note: ' + JSON.stringify(live));
	assert.equal(two.text(live.find(name => /^note\.md$/i.test(name))), WORDS);
});

test('a case-only rename on a WebDAV server that keeps capitals apart still lands as the new name on every device', async t => {
	const world = otherWorld();
	const open = () => createWebDAVPlainStore({fetch: world.fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Exact/', authorizeEndpoint: async () => true});
	const one = owned('webdav-exact-one'), two = owned('webdav-exact-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });
	await one.folder.create(WORDS, 'note.md');
	const storeOne = open();
	await storeOne.destinationIdentity({create: true});
	await storeOne.connect();
	const a = createPlainSession({folder: one.folder, store: storeOne, provider: 'webdav', place: 'Exact', device: 'one'});
	await a.connect(); await a.syncNow();
	const storeTwo = open(); await storeTwo.connect();
	const b = createPlainSession({folder: two.folder, store: storeTwo, provider: 'webdav', place: 'Exact', device: 'two'});
	await b.connect(); await b.syncNow();

	await renameNote(one, 'note.md', 'Note.md');
	assert.equal((await a.syncNow()).state, 'synced');
	const names = [...world.stores.webdav.keys()].filter(key => /\/note\.md$/i.test(key)).map(key => key.split('/').at(-1));
	assert.deepEqual(names, ['Note.md'], 'the server holds the new name only');
	await b.syncNow(); await b.syncNow();
	const live = Object.entries((await two.folder.read()).index.notes).filter(([, entry]) => entry.trashed !== true).map(([name]) => name);
	assert.deepEqual(live.filter(name => /^note\.md$/i.test(name)), ['Note.md'], 'the other device follows the rename');
	assert.equal(two.text('Note.md'), WORDS);
});
