// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {createPersonalOwner, decodePersonalSettings} from '../notes/personal.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createReplicaSession} from '../notes/sync-replica-session.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

function makePersonal(writerHex, clock) {
	let data = {writer: writerHex, records: {}, blobs: {}, ledger: []};
	const owner = createPersonalOwner({
		now: clock,
		storage: {
			async read() { return structuredClone(data); },
			async update(fn) { data = structuredClone(fn(structuredClone(data))); return structuredClone(data); },
		},
	});
	return owner;
}

test('Personal shelf settings sync (.rapier-settings.json and .rapier-settings assets) round-trips and merges across two plain-sync devices on web and Android', async () => {
	const syncUi = read('notes/sync-ui.js');
	const companionMjs = read('notes/sync-plain-companion.mjs');
	const protocolKt = read('android/sync-contract/kotlin/app/rapier/sync/SyncProtocol.kt');
	const plainFilesKt = read('android-sync/src/main/java/app/rapier/sync/PlainFiles.kt');
	const plainOutboxKt = read('android-sync/src/main/java/app/rapier/sync/PlainOutbox.kt');
	assert.ok(/personal:\s*personalShelf\(\)/.test(syncUi), 'website sync-ui wires personalShelf into sync sessions');
	assert.ok(/personal/.test(companionMjs), 'Android companion session forwards personal shelf');
	assert.ok(protocolKt.includes('".rapier-settings"') && /\.rapier-settings\.json/.test(plainFilesKt) && /\.rapier-settings/.test(plainOutboxKt), 'Android PlainFiles and PlainOutbox admit .rapier-settings area and .rapier-settings.json');

	const shared = memoryPlainStore();
	let now = 1_765_100_000_000;
	const clock = () => ++now;
	const rigA = owned('shelf-a'), rigB = owned('shelf-b');
	try {
		const personalA = makePersonal('a'.repeat(32), clock);
		const personalB = makePersonal('b'.repeat(32), clock);
		await personalA.ready; await personalB.ready;

		const record = {provider: 'webdav', place: shared.store.place, destination: 'c'.repeat(64), binding: {storePlace: shared.store.place}};
		const sessionA = createReplicaSession({folder: rigA.folder, store: shared.store, record: {...record, device: 'dev-a'}, personal: personalA, now: clock});
		const sessionB = createReplicaSession({folder: rigB.folder, store: shared.store, record: {...record, device: 'dev-b'}, personal: personalB, now: clock});
		await sessionA.connect(); await sessionB.connect();

		await personalA.set('preference/theme', 'dark');
		await personalA.set('preference/accent', '#2563eb');
		await personalA.putAsset('brush/own/ink', {id: 'own/ink', name: 'Fine Ink', size: 6});
		assert.equal((await sessionA.syncNow()).state, 'synced');

		const rawSettings = await shared.store.get('.rapier-settings.json');
		assert.ok(rawSettings?.bytes, '.rapier-settings.json written to plain store');
		const decoded = await decodePersonalSettings(rawSettings.bytes);
		assert.equal(decoded.records['preference/theme']?.value, 'dark');

		await personalB.set('preference/font', 'serif');
		await personalB.set('preference/fontSize', 'large');
		assert.equal((await sessionB.syncNow()).state, 'synced');
		assert.equal((await sessionA.syncNow()).state, 'synced');

		assert.equal(personalB.values('preference/').theme, 'dark');
		assert.equal(personalB.values('preference/').accent, '#2563eb');
		assert.equal(personalB.values('preference/').font, 'serif');
		assert.equal(personalB.values('preference/').fontSize, undefined, 'device-local fontSize stays off the synced shelf');
		assert.deepEqual(personalB.values('brush/own/').ink, {id: 'own/ink', name: 'Fine Ink', size: 6});
		assert.equal(personalA.values('preference/').font, 'serif');
	} finally {
		await rigA.folder.close();
		await rigB.folder.close();
	}
});
