// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createCluster} from './sync-settle.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, contentHash} from './witnesses/_notes-rig.mjs';

const WORDS = '# Café\n\nNotes from the morning meeting.\n';
const NFD = 'Cafe\u0301.md';
const NFC = 'Caf\u00e9.md';
const fold = s => s.normalize('NFC').toLowerCase();

function normalizingWebDAV(world) {
	const files = world.stores.webdav;
	return (url, init = {}) => {
		const target = new URL(url);
		const wanted = fold(decodeURIComponent(target.pathname));
		const same = [...files.keys()].find(key => key !== target.pathname && fold(decodeURIComponent(key)) === wanted);
		if (same) target.pathname = same;
		return world.fetch(target.href, init);
	};
}

async function renameNote(dev, from, to) {
	const {index} = await dev.folder.read();
	return dev.folder.rename({file: from, id: index.notes[from].id, expectedDigest: await contentHash(dev.text(from)), wanted: to});
}

test('an NFD-to-NFC rename on a Unicode-normalizing WebDAV server never erases the server copy or trashes the note', async t => {
	const world = otherWorld(), fetch = normalizingWebDAV(world);
	const open = () => createWebDAVPlainStore({fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'APFS/', authorizeEndpoint: async () => true});
	const one = owned('webdav-nfc-one'), two = owned('webdav-nfc-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });

	const storeOne = open();
	await storeOne.destinationIdentity({create: true});
	await storeOne.connect();
	world.stores.webdav.set('/dav/APFS/' + encodeURIComponent(NFD), {bytes: new TextEncoder().encode(WORDS), etag: '"macos-nfd-1"'});

	const a = createPlainSession({folder: one.folder, store: storeOne, provider: 'webdav', place: 'APFS', device: 'one'});
	await a.connect(); await a.syncNow();
	assert.equal(one.text(NFD), WORDS);

	const storeTwo = open(); await storeTwo.connect();
	const b = createPlainSession({folder: two.folder, store: storeTwo, provider: 'webdav', place: 'APFS', device: 'two'});
	await b.connect(); await b.syncNow();
	assert.equal(two.text(NFD), WORDS);

	await renameNote(one, NFD, NFC);
	await a.syncNow(); await a.syncNow();
	const remote = [...world.stores.webdav.entries()].filter(([key]) => fold(decodeURIComponent(key)).endsWith('/caf\u00e9.md'));
	assert.equal(remote.length, 1, 'server keeps the note instead of erasing the only copy: ' + JSON.stringify([...world.stores.webdav.keys()]));
	assert.equal(new TextDecoder().decode(remote[0][1].bytes), WORDS);

	await b.syncNow(); await b.syncNow();
	const liveTwo = Object.entries((await two.folder.read()).index.notes).filter(([, entry]) => entry.trashed !== true).map(([name]) => name);
	assert.equal(liveTwo.filter(name => fold(name) === 'caf\u00e9.md').length, 1, 'second device keeps live note instead of trashing it: ' + JSON.stringify(liveTwo));
	assert.equal(two.text(liveTwo.find(name => fold(name) === 'caf\u00e9.md')), WORDS);
});

for (const driver of ['dropbox', 'onedrive']) {
	test(driver + ': an NFD-to-NFC rename uses the native item move and preserves provider file ID across devices', async () => {
		const cluster = await createCluster(driver);
		try {
			const [a, b] = cluster.devices;
			await a.sync(); await b.sync();
			if (driver === 'dropbox') {
				const root = [...cluster.backend.world.stores.dropbox.values()].find(row => row.folder && row.path !== '/apps/rapier');
				const path = root.path + '/' + NFD.toLowerCase();
				cluster.backend.world.stores.dropbox.set(path, {id: 'id:fl-nfd-seed', name: NFD, path, bytes: new TextEncoder().encode(WORDS), rev: '100000099'});
			} else {
				const root = [...cluster.backend.world.stores.onedrive.values()].find(row => row.folder && row.id !== 'app-root-fixture');
				cluster.backend.world.stores.onedrive.set('of-nfd-seed', {id: 'of-nfd-seed', name: NFD, parent: root.id, bytes: new TextEncoder().encode(WORDS), tag: 't-nfd-seed'});
			}
			await a.sync(); await b.sync();
			assert.equal(new TextDecoder().decode((await a.replica.files())[NFD]), WORDS);
			assert.equal(new TextDecoder().decode((await b.replica.files())[NFD]), WORDS);
			const beforeId = driver === 'dropbox' ? 'id:fl-nfd-seed' : 'of-nfd-seed';

			await a.renameNote(NFD, NFC);
			for (let pass = 0; pass < 4; pass++) { await a.sync(); await b.sync(); }
			const afterRows = [...cluster.backend.world.stores[driver].values()].filter(row => row.bytes && fold(row.name) !== '.rapier-sync');
			assert.equal(afterRows.length, 1);
			assert.equal(afterRows[0].name, NFC);
			assert.equal(afterRows[0].id, beforeId, 'provider file ID preserved through native move rather than upload+delete');
			assert.deepEqual(a.replica.status(), {state: 'synced', attention: []});
			assert.deepEqual(b.replica.status(), {state: 'synced', attention: []});
			assert.equal(new TextDecoder().decode((await b.replica.files())[NFC]), WORDS);
		} finally { await cluster.close(); }
	});
}
