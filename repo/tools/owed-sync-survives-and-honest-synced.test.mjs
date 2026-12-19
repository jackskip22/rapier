// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {createPersonalOwner} from '../notes/personal.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createReplicaSession} from '../notes/sync-replica-session.mjs';
import {edit, metadata, owned} from './witnesses/_notes-rig.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makePersonal(writerHex, now) {
	let held = {writer: writerHex, records: {}, blobs: {}, ledger: []};
	return createPersonalOwner({
		now,
		storage: {
			async read() { return structuredClone(held); },
			async update(fn) { held = structuredClone(fn(structuredClone(held))); return structuredClone(held); },
		},
	});
}

test('Words, pictures, and choices survive multi-device sync, offline edit, rename, and delete', async () => {
	const shared = memoryPlainStore();
	let clockMs = 1_765_200_000_000;
	const clock = () => ++clockMs;
	const devA = owned('survive-a'), devB = owned('survive-b');
	try {
		const personalA = makePersonal('1'.repeat(32), clock);
		const personalB = makePersonal('2'.repeat(32), clock);
		await personalA.ready; await personalB.ready;

		const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6);
		await devA.folder.createAttachment('Sketch.png', png, {exact: true});
		await devA.folder.create('# Trip\n\nInitial plan with ![Sketch](attachments/Sketch.png).\n', 'Trip.md');
		await devA.folder.create('# Scratch\n\nTemporary note.\n', 'Scratch.md');
		await personalA.set('preference/theme', 'dark');

		const baseRecord = {provider: 'webdav', place: shared.store.place, destination: 'e'.repeat(64), binding: {storePlace: shared.store.place}};
		const sA = createReplicaSession({folder: devA.folder, store: shared.store, record: {...baseRecord, device: 'dev-a'}, personal: personalA, now: clock});
		const sB = createReplicaSession({folder: devB.folder, store: shared.store, record: {...baseRecord, device: 'dev-b'}, personal: personalB, now: clock});
		await sA.connect(); await sB.connect();

		assert.equal((await sA.syncNow()).state, 'synced');
		assert.equal((await sB.syncNow()).state, 'synced');

		assert.equal(devB.text('Trip.md'), '# Trip\n\nInitial plan with ![Sketch](attachments/Sketch.png).\n');
		assert.deepEqual(devB.data.get('attachments/Sketch.png'), png);
		assert.equal(personalB.values('preference/').theme, 'dark');

		const failingStore = {
			...shared.store,
			async beginPoll() { throw Object.assign(new Error('offline'), {code: 'network'}); },
			async list() { throw Object.assign(new Error('offline'), {code: 'network'}); },
			async get() { throw Object.assign(new Error('offline'), {code: 'network'}); },
			async put() { throw Object.assign(new Error('offline'), {code: 'network'}); },
		};
		const sBOffline = createReplicaSession({folder: devB.folder, store: failingStore, record: {...baseRecord, device: 'dev-b'}, personal: personalB, now: clock});
		await sBOffline.connect();

		const saved = await edit(devB, '# Summer Trip\n\nUpdated offline with ![Sketch](attachments/Sketch.png).\n', 'Trip.md');
		const renamedFile = saved.file || 'Summer Trip.md';
		await metadata(devB, {trashed: true}, 'Scratch.md');
		await personalB.set('preference/accent', '#0ea5e9');

		let offlineClaimedSynced = false;
		try {
			const res = await sBOffline.syncNow();
			if (res?.state === 'synced') offlineClaimedSynced = true;
		} catch (_) {}
		assert.equal(offlineClaimedSynced, false, 'offline run must never claim synced');

		for (let i = 0; i < 3; i++) if ((await sB.syncNow()).state === 'synced') break;
		for (let i = 0; i < 3; i++) if ((await sA.syncNow()).state === 'synced') break;

		assert.equal(devA.text(renamedFile), '# Summer Trip\n\nUpdated offline with ![Sketch](attachments/Sketch.png).\n');
		assert.deepEqual(devA.data.get('attachments/Sketch.png'), png);
		const indexA = (await devA.folder.read()).index;
		assert.equal(Boolean(indexA.notes['Scratch.md']?.trashed || !indexA.notes['Scratch.md']), true);
		assert.equal(personalA.values('preference/').accent, '#0ea5e9');
	} finally {
		await devA.folder.close();
		await devB.folder.close();
	}
});

test('sync-ui replicaHasWaiting withholds synced badge whenever local edits, pending uploads, moves, or deletions remain unsynced', () => {
	const uiSrc = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const start = uiSrc.indexOf('const replicaHasWaiting = text =>');
	const end = uiSrc.indexOf('\n\tasync function finishRun', start);
	assert.ok(start > 0 && end > start);

	const ctx = vm.createContext({});
	vm.runInContext(uiSrc.slice(start, end) + '\nglobalThis.replicaHasWaiting = replicaHasWaiting;', ctx);
	const {replicaHasWaiting} = ctx;

	assert.equal(replicaHasWaiting(''), false);
	assert.equal(replicaHasWaiting(JSON.stringify({last: 'synced', pending: {}, moves: [], files: {'Note.md': 'h1'}, base: {'Note.md': {hash: 'h1'}}})), false);
	assert.equal(replicaHasWaiting(JSON.stringify({last: 'waiting', pending: {}, moves: [], files: {'Note.md': 'h1'}, base: {'Note.md': {hash: 'h1'}}})), true);
	assert.equal(replicaHasWaiting(JSON.stringify({last: 'synced', pending: {}, moves: [], files: {'Note.md': 'h2'}, base: {'Note.md': {hash: 'h1'}}})), true);
	assert.equal(replicaHasWaiting(JSON.stringify({last: 'synced', pending: {}, moves: [], files: {}, base: {'Deleted.md': {hash: 'h1'}}})), true);
});
