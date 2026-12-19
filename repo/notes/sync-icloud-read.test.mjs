// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from './folder.mjs';
import * as Model from './model.mjs';
import {createICloudPlainStore} from './plain-icloud.mjs';
import {readICloudNotes, icloudReadStore, ICLOUD_READ_FROM} from './sync-icloud-read.mjs';
import {ICLOUD_EMPTY_LINE} from './plain-icloud.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from '../tools/witnesses/_icloud-cloudkit-fake.mjs';

const te = new TextEncoder(), td = new TextDecoder();
const WRITES = /\/(records\/modify|zones\/modify|assets\/upload)$/;

function memStore() {
	const map = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
	return {
		async read(k) { return map.get(k)?.slice() ?? null; },
		async write(k, v) { map.set(k, v.slice()); },
		async remove(k) { map.delete(k); },
		async list(prefix = '') {
			return [...map.keys()]
				.filter(k => prefix ? k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/') : !k.includes('/'))
				.map(k => prefix ? k.slice(prefix.length + 1) : k).sort();
		},
	};
}

async function world({filled = true} = {}) {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const writes = [];
	const watched = async (input, init) => {
		const url = new URL(String(input));
		if (WRITES.test(url.pathname) || /contentws\.icloud\.com$/.test(url.hostname)) writes.push(url.pathname);
		return cloudkit.fetch(input, init);
	};
	const iphone = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Rapier Notes', fetch: cloudkit.fetch});
	if (filled) await iphone.destinationIdentity({create: true});
	const target = {containerId: ICLOUD_FIXTURE_REGISTRATION.containerId, apiToken: ICLOUD_FIXTURE_REGISTRATION.apiToken,
		environment: ICLOUD_FIXTURE_REGISTRATION.environment, webAuthToken: token, rotateWebAuthToken() {}};
	const reader = () => icloudReadStore({target, fetch: watched});
	const folder = createFolder({store: memStore(), shared: false, namespace: () => 'icloud-read', clock: () => 1700000000000});
	return {iphone, reader, folder, writes};
}
const notesOf = async folder => {
	const {index} = await folder.read();
	return Object.fromEntries(await Promise.all(Object.entries(index.notes).filter(([, e]) => !e.trashed).map(async ([file, entry]) =>
		[file, {text: td.decode(await folder.store.read(file)), from: entry.readOnlyFrom}])));
};

test('the iPhone\'s notes and attachments come into Notes marked read only, and nothing is written to iCloud', async () => {
	const {iphone, reader, folder, writes} = await world();
	await folder.create('# Here only\n\nNever sent.\n', 'Here.md');
	await iphone.put('Groceries.md', te.encode('# Groceries\n\nApples.\n'), {ifAbsent: true});
	await iphone.put('Trip.md', te.encode('# Trip\n\n![map](attachments/map.png)\n'), {ifAbsent: true});
	await iphone.area('attachments').put('map.png', Uint8Array.of(137, 80, 78, 71, 9, 9), {ifAbsent: true});

	const first = await readICloudNotes({folder, store: reader()});
	assert.deepEqual({created: first.created, attachments: first.attachments}, {created: 2, attachments: 1});
	const notes = await notesOf(folder);
	assert.deepEqual(notes['Groceries.md'], {text: '# Groceries\n\nApples.\n', from: ICLOUD_READ_FROM});
	assert.equal(notes['Trip.md'].from, ICLOUD_READ_FROM);
	assert.equal(notes['Here.md'].from, undefined, 'a note made here is not marked');
	assert.deepEqual(await folder.store.read('attachments/map.png'), Uint8Array.of(137, 80, 78, 71, 9, 9));

	const again = await readICloudNotes({folder, store: reader()});
	assert.deepEqual(again, {created: 0, updated: 0, trashed: 0, kept: 0, attachments: 0, recordings: 0, empty: false}, 'a second read with nothing new does nothing');
	assert.deepEqual(writes, [], 'nothing was written to iCloud');
});

test('a change in iCloud reaches the note, a note changed here is kept, and iCloud\'s removals trash only unchanged notes', async () => {
	const {iphone, reader, folder, writes} = await world();
	const a = await iphone.put('A.md', te.encode('# A\n\none\n'), {ifAbsent: true});
	const b = await iphone.put('B.md', te.encode('# B\n\none\n'), {ifAbsent: true});
	await iphone.put('C.md', te.encode('# C\n\none\n'), {ifAbsent: true});
	await iphone.put('D.md', te.encode('# D\n\none\n'), {ifAbsent: true});
	await readICloudNotes({folder, store: reader()});

	const {index} = await folder.read();
	await folder.save({file: 'B.md', id: index.notes['B.md'].id, expectedDigest: index.notes['B.md'].revision.slice(7), text: '# B\n\nchanged here\n'});

	await iphone.put('A.md', te.encode('# A\n\ntwo\n'), {ifRev: a.rev});
	await iphone.put('B.md', te.encode('# B\n\ntwo\n'), {ifRev: b.rev});
	const cRev = (await iphone.get('C.md')).rev, dRev = (await iphone.get('D.md')).rev;
	await iphone.remove('C.md', {ifRev: cRev});
	const {index: before} = await folder.read();
	await folder.save({file: 'D.md', id: before.notes['D.md'].id, expectedDigest: before.notes['D.md'].revision.slice(7), text: '# D\n\nchanged here\n'});
	await iphone.remove('D.md', {ifRev: dRev});

	const run = await readICloudNotes({folder, store: reader()});
	assert.deepEqual({updated: run.updated, trashed: run.trashed, kept: run.kept}, {updated: 1, trashed: 1, kept: 2});
	const notes = await notesOf(folder);
	assert.equal(notes['A.md'].text, '# A\n\ntwo\n', 'iCloud\'s change reached the unchanged note');
	assert.equal(notes['B.md'].text, '# B\n\nchanged here\n', 'the note changed here is kept');
	assert.equal(notes['C.md'], undefined, 'removed in iCloud and unchanged here: in Trash');
	assert.equal(notes['D.md'].text, '# D\n\nchanged here\n', 'removed in iCloud but changed here: kept');
	assert.deepEqual(writes, [], 'nothing was written to iCloud');
});

test('a note removed here stays removed, and is never sent', async () => {
	const {iphone, reader, folder, writes} = await world();
	await iphone.put('Gone.md', te.encode('# Gone\n'), {ifAbsent: true});
	await readICloudNotes({folder, store: reader()});
	await folder.mark(['Gone.md']);
	const run = await readICloudNotes({folder, store: reader()});
	assert.equal(run.created, 0);
	assert.equal((await notesOf(folder))['Gone.md'], undefined);
	assert.deepEqual(writes, []);
});

test('an iCloud the iPhone never filled reads as empty, so the sheet can say how to fill it', async () => {
	const {reader, folder, writes} = await world({filled: false});
	const run = await readICloudNotes({folder, store: reader()});
	assert.equal(run.empty, true);
	assert.equal(run.created, 0);
	assert.match(ICLOUD_EMPTY_LINE, /^Turn on Read these notes on other devices in Rapier for iPhone/);
	assert.deepEqual(writes, [], 'reading an empty iCloud wrote nothing, not even its zone');
});

test('the iPhone\'s recordings come in as recordings, and reading them makes no note', async () => {
	const {iphone, reader, folder, writes} = await world();
	await iphone.put('Voice memo.md', te.encode('# Voice memo\n\n![](audio/Memo 1.m4a)\n'), {ifAbsent: true});
	await iphone.area('audio').put('Memo 1.m4a', Uint8Array.of(0, 0, 0, 24, 102, 116, 121, 112), {ifAbsent: true});
	const run = await readICloudNotes({folder, store: reader()});
	assert.equal(run.recordings, 1, 'one recording came in');
	assert.deepEqual(await folder.store.read('audio/Memo 1.m4a'), Uint8Array.of(0, 0, 0, 24, 102, 116, 121, 112));
	assert.deepEqual(Object.keys(await notesOf(folder)).sort(), ['Voice memo.md'], 'only the iPhone\'s own note: the recording made none');
	const again = await readICloudNotes({folder, store: reader()});
	assert.equal(again.recordings, 0, 'a second read brings nothing new');
	assert.deepEqual(writes, []);
});
