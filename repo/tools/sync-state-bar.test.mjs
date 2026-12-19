// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';

import {createFolder} from '../notes/folder.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {memoryDevice} from './witnesses/_notes-rig.mjs';

const te = new TextEncoder();
const td = new TextDecoder();

function makeByteStore() {
	const data = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
	return {
		data,
		kind: 'opfs',
		ascii: false,
		async prepare() { return true; },
		async read(key) { return data.has(key) ? data.get(key).slice() : null; },
		async write(key, bytes) { data.set(key, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
		async remove(key) { data.delete(key); },
		async list(prefix = '') {
			const out = [];
			for (const key of data.keys()) {
				if (!prefix) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(prefix + '/')) {
					const rest = key.slice(prefix.length + 1);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out.sort();
		},
		async removeThumbnails() {},
	};
}

test('disjoint concurrent edits that hit a 412 conditional write race merge cleanly in syncNow without flashing false attention', async () => {
	const world = otherWorld();
	const settings = {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password};

	const folderA = createFolder({store: makeByteStore(), shared: false, namespace: () => 'dev-a'});
	const folderB = createFolder({store: makeByteStore(), shared: false, namespace: () => 'dev-b'});
	await folderA.create('# Shared\n\nAlpha paragraph.\n\nOmega paragraph.\n', 'Shared.md');

	const devA = Api.createPlainKeySession({folder: folderA, fetch: world.fetch, device: Api.createRememberedDevice({storage: memoryDevice()})});
	const devB = Api.createPlainKeySession({folder: folderB, fetch: world.fetch, device: Api.createRememberedDevice({storage: memoryDevice()})});

	assert.equal((await devA.connect({provider: 'webdav', place: 'Vault', settings})).state, 'synced');
	assert.equal((await devB.connect({provider: 'webdav', place: 'Vault', settings})).state, 'synced');

	const snapA = await folderA.read();
	await folderA.save({
		file: 'Shared.md',
		id: snapA.index.notes['Shared.md'].id,
		expectedDigest: snapA.index.notes['Shared.md'].revision.slice(7),
		text: '# Shared\n\nAlpha paragraph edited on A.\n\nOmega paragraph.\n',
	});
	assert.equal((await devA.syncNow()).state, 'synced');

	const snapB = await folderB.read();
	await folderB.save({
		file: 'Shared.md',
		id: snapB.index.notes['Shared.md'].id,
		expectedDigest: snapB.index.notes['Shared.md'].revision.slice(7),
		text: '# Shared\n\nAlpha paragraph.\n\nOmega paragraph edited on B.\n',
	});
	const outB = await devB.syncNow();
	assert.equal(outB.state, 'synced', 'disjoint 412 race reconciles cleanly to synced without false attention');
	assert.equal(outB.conflicts, 0);
	assert.deepEqual(await devB.conflicts(), []);

	const mergedB = td.decode(await folderB.readFile('Shared.md'));
	assert.match(mergedB, /Alpha paragraph edited on A\./);
	assert.match(mergedB, /Omega paragraph edited on B\./);
});

test('overlapping concurrent edits that hit a 412 write race materialize both versions in the folder before returning attention', async () => {
	const world = otherWorld();
	const settings = {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password};

	const folderA = createFolder({store: makeByteStore(), shared: false, namespace: () => 'conf-a'});
	const folderB = createFolder({store: makeByteStore(), shared: false, namespace: () => 'conf-b'});
	await folderA.create('# Shared\n\nSame line.\n', 'Shared.md');

	const devA = Api.createPlainKeySession({folder: folderA, fetch: world.fetch, device: Api.createRememberedDevice({storage: memoryDevice()})});
	const devB = Api.createPlainKeySession({folder: folderB, fetch: world.fetch, device: Api.createRememberedDevice({storage: memoryDevice()})});

	await devA.connect({provider: 'webdav', place: 'ConflictVault', settings});
	await devB.connect({provider: 'webdav', place: 'ConflictVault', settings});

	const snapA = await folderA.read();
	await folderA.save({
		file: 'Shared.md',
		id: snapA.index.notes['Shared.md'].id,
		expectedDigest: snapA.index.notes['Shared.md'].revision.slice(7),
		text: '# Shared\n\nDevice A line.\n',
	});
	assert.equal((await devA.syncNow()).state, 'synced');

	const snapB = await folderB.read();
	await folderB.save({
		file: 'Shared.md',
		id: snapB.index.notes['Shared.md'].id,
		expectedDigest: snapB.index.notes['Shared.md'].revision.slice(7),
		text: '# Shared\n\nDevice B line.\n',
	});
	const outB = await devB.syncNow();
	assert.equal(outB.state, 'attention');
	const conflicts = await devB.conflicts();
	assert.equal(conflicts.length, 1, 'conflict markers are materialized in folder before attention is returned');
	const textB = td.decode(await folderB.readFile('Shared.md'));
	assert.match(textB, /Device A line\./);
	assert.match(textB, /Device B line\./);
});

test('transient 429/503 holds report waiting rather than attention, and queued handoffLocal never reports stale synced', async () => {
	for (const statusCode of [429, 503]) {
		const world = otherWorld();
		const settings = {endpoint: WEBDAV_FIXTURE.endpoint, username: WEBDAV_FIXTURE.username, password: WEBDAV_FIXTURE.password};
		let failPuts = false;
		const transientFetch = async (url, init) => {
			if (failPuts && init?.method === 'PUT' && String(url).endsWith('/Note.md')) {
				return new Response('busy', {status: statusCode, headers: {'Retry-After': '1'}});
			}
			return world.fetch(url, init);
		};
		const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'tr-' + statusCode});
		const session = Api.createPlainKeySession({folder, fetch: transientFetch, device: Api.createRememberedDevice({storage: memoryDevice()})});
		await session.connect({provider: 'webdav', place: 'TrVault' + statusCode, settings});
		await folder.create('# Note\n\nBody.\n', 'Note.md');
		failPuts = true;
		const out = await session.syncNow();
		assert.equal(out.state, 'waiting', `HTTP ${statusCode} transient hold reports waiting, not attention`);
	}

	const world = otherWorld();
	let gate = null;
	const gatedFetch = async (url, init) => {
		if (gate) await gate;
		return world.fetch(url, init);
	};
	const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'queued-handoff'});
	await folder.create('# Note\n\nInitial.\n', 'Note.md');
	const store = createWebDAVPlainStore({
		endpoint: (WEBDAV_FIXTURE.endpoint.endsWith('/') ? WEBDAV_FIXTURE.endpoint : WEBDAV_FIXTURE.endpoint + '/') + 'WaitVault/',
		username: WEBDAV_FIXTURE.username,
		password: WEBDAV_FIXTURE.password,
		fetch: gatedFetch,
		authorizeEndpoint: () => true,
	});
	await store.destinationIdentity({create: true});
	await store.connect();
	const plain = createPlainSession({folder, store, provider: 'webdav', place: 'WaitVault', device: 'dev1'});
	await plain.connect({expectedConnectionId: null});
	assert.equal((await plain.syncNow()).state, 'synced');
	assert.equal(plain.status().state, 'synced');

	let releaseGate;
	gate = new Promise(r => { releaseGate = r; });
	const runningSync = plain.syncNow();
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);

	const snap = await folder.read();
	await folder.save({
		file: 'Note.md',
		id: snap.index.notes['Note.md'].id,
		expectedDigest: snap.index.notes['Note.md'].revision.slice(7),
		text: '# Note\n\nEdited while sync running.\n',
	});
	const handoffPromise = plain.handoffLocal();
	assert.equal(plain.status().state, 'waiting', 'queued handoffLocal reports waiting instead of stale synced');

	gate = null;
	releaseGate();
	await runningSync;
	await handoffPromise;
});
