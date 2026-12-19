// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const NAMES = ['Sales up 50%.md', '100%Beef.md', 'Caf%C3%A9.md'];
const td = new TextDecoder();

test('WebDAV lists percent names back exactly, and the folder keeps syncing every note', async t => {
	const world = otherWorld();
	const open = () => createWebDAVPlainStore({fetch: world.fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Percent/', authorizeEndpoint: async () => true});
	const one = owned('webdav-percent-one'), two = owned('webdav-percent-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });
	await one.folder.create('# Plain\n\nNo percent here.\n', 'Plain.md');
	for (const name of NAMES) await one.folder.create('# ' + name + '\n\nWords of ' + name + '.\n', name);

	const store = open();
	await store.destinationIdentity({create: true});
	await store.connect();
	const first = createPlainSession({folder: one.folder, store, provider: 'webdav', place: 'Percent', device: 'one'});
	await first.connect();
	await first.syncNow();
	const again = await first.syncNow();
	assert.equal(again.state, 'synced', 'the second pass over the same folder: ' + JSON.stringify(again));

	const listed = (await open().list()).map(row => row.name).filter(name => name.endsWith('.md')).sort();
	assert.deepEqual(listed, ['Plain.md', ...NAMES].sort(), 'the listing names every file exactly as written');

	const peer = open();
	await peer.connect();
	const second = createPlainSession({folder: two.folder, store: peer, provider: 'webdav', place: 'Percent', device: 'two'});
	await second.connect();
	const joined = await second.syncNow();
	assert.equal(joined.state, 'synced', 'a second device joins: ' + JSON.stringify(joined));
	for (const name of NAMES) assert.equal(two.text(name), '# ' + name + '\n\nWords of ' + name + '.\n', name + ' arrives with its exact words');
	assert.ok(td.decode(world.stores.webdav.get('/dav/Percent/Rapier%20Notes/100%25Beef.md')?.bytes || new Uint8Array()).includes('100%Beef') ||
		[...world.stores.webdav.keys()].some(key => key.endsWith('/100%25Beef.md')), 'stored under its percent-encoded name');
});
