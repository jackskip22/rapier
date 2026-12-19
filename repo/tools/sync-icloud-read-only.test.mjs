// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createICloudPlainStore, ICLOUD_READ_ONLY_LINE} from '../notes/plain-icloud.mjs';
import {plainStore} from '../notes/plain-stores.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';

const te = new TextEncoder();
const WRITES = /\/(records\/modify|zones\/modify|assets\/upload)$/;

function watched() {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const writes = [];
	const fetch = async (input, init) => {
		const url = new URL(String(input));
		if (WRITES.test(url.pathname) || /contentws\.icloud\.com$/.test(url.hostname)) writes.push(url.pathname);
		return cloudkit.fetch(input, init);
	};
	return {cloudkit, token, writes, fetch};
}

test('the read-only iCloud store refuses every write before any request', async () => {
	const {token, writes, fetch} = watched();
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Rapier Notes', fetch, readOnly: true});
	await assert.rejects(store.destinationIdentity({create: true}), {code: 'read_only', message: ICLOUD_READ_ONLY_LINE});
	await assert.rejects(store.put('Note.md', te.encode('# Note\n'), {ifAbsent: true}), {code: 'read_only'});
	await assert.rejects(store.remove('Note.md', {ifRev: 'etag_1'}), {code: 'read_only'});
	await assert.rejects(store.area('attachments').put('a.png', new Uint8Array([1, 2, 3]), {ifAbsent: true}), {code: 'read_only'});
	assert.deepEqual(writes, [], 'no write request left the page');
});

test('the read-only iCloud store still reads what Rapier for iPhone wrote', async () => {
	const {token, writes, fetch, cloudkit} = watched();
	const writer = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Rapier Notes', fetch: cloudkit.fetch});
	await writer.destinationIdentity({create: true});
	await writer.put('From iPhone.md', te.encode('# From iPhone\n'), {ifAbsent: true});
	const reader = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Rapier Notes', fetch, readOnly: true, place: writer.place});
	await reader.destinationIdentity({create: false});
	assert.equal(new TextDecoder().decode((await reader.get('From iPhone.md')).bytes), '# From iPhone\n');
	assert.deepEqual(writes, [], 'reading sent no write');
});

test('Sync builds the read-only store for iCloud', async () => {
	const {token, writes, fetch} = watched();
	const store = plainStore('icloud', {place: 'Rapier Notes', token, settings: ICLOUD_FIXTURE_REGISTRATION, fetch});
	await assert.rejects(store.put('Note.md', te.encode('# Note\n'), {ifAbsent: true}), {code: 'read_only'});
	assert.deepEqual(writes, []);
});

test('the website\'s own iCloud registration never turns writes on', () => {
	assert.equal(OTHER_SYNC.icloud?.readOnly, undefined, 'only tests of the shared record engine may say readOnly false');
});
