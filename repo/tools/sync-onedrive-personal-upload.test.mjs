// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';

test('a 5 MiB file uploads through an upload session on my.microsoftpersonalcontent.com and reads back whole', async () => {
	const world = otherWorld({onedriveUploadHost: 'my.microsoftpersonalcontent.com'});
	const reg = REGISTRATIONS.onedrive;
	const began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const store = createOneDrivePlainStore({fetch: world.fetch, wait: async () => {}, token, folder: 'Notes'});
	await store.destinationIdentity({create: true}); await store.connect();
	const bytes = new Uint8Array(5 * 1024 * 1024); bytes[0] = 7; bytes[bytes.length - 1] = 9;
	const put = await store.area('audio').put('voice.m4a', bytes, {ifAbsent: true});
	assert.ok(put.rev);
	const hosts = new Set(world.requests.map(r => new URL(r.url ?? r).hostname));
	assert.ok(hosts.has('my.microsoftpersonalcontent.com'), 'the ranges went to the personal upload host: ' + [...hosts]);
	const got = await store.area('audio').get('voice.m4a');
	assert.equal(got.bytes.length, bytes.length);
	assert.equal(got.bytes[0], 7); assert.equal(got.bytes[bytes.length - 1], 9);
});
