// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {plainKeySettings} from '../notes/sync-plain-keys.mjs';
import {otherWorld, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const te = new TextEncoder(), td = new TextDecoder();
const typed = (endpoint, bucket = S3_FIXTURE.bucket) => ({endpoint, bucket, region: S3_FIXTURE.region,
	accessKeyId: S3_FIXTURE.accessKeyId, secretAccessKey: S3_FIXTURE.secretAccessKey});

test('an AWS endpoint is addressed by the bucket host, every other store keeps path style', () => {
	for (const endpoint of ['https://s3.amazonaws.com', 's3.us-east-1.amazonaws.com', 'https://s3.dualstack.eu-west-1.amazonaws.com',
		'https://s3-eu-west-1.amazonaws.com', 'https://S3.AP-SOUTHEAST-2.AMAZONAWS.COM/', 'https://s3.cn-north-1.amazonaws.com.cn'])
		assert.equal(plainKeySettings('s3', typed(endpoint)).addressingStyle, 'virtual-host', endpoint);
	for (const endpoint of ['https://minio.example.com', 'https://0123456789abcdef.r2.cloudflarestorage.com', S3_FIXTURE.endpoint,
		'https://s3.eu-central-1.wasabisys.com', 'https://notamazonaws.com', 'https://s3.amazonaws.com.evil.example'])
		assert.equal(plainKeySettings('s3', typed(endpoint)).addressingStyle, 'path', endpoint);
	assert.equal(plainKeySettings('s3', typed('https://s3.amazonaws.com', 'notes.example.com')).addressingStyle, 'path', 'a dotted bucket keeps path style');
});

test('a bucket AWS made since 2020 syncs: no request is redirected and the note arrives', async () => {
	const s3 = {...S3_FIXTURE, endpoint: 'https://s3.us-east-1.amazonaws.com'};
	const world = otherWorld({s3, s3VirtualHostOnly: true}), statuses = [];
	const fetch = async (url, init) => { const response = await world.fetch(url, init); statuses.push(response.status); return response; };
	const store = createS3PlainStore({...plainKeySettings('s3', typed(s3.endpoint)), folder: 'Notes', fetch});
	await store.destinationIdentity({create: true});
	await store.put('A.md', te.encode('hello from aws'), {ifAbsent: true});
	assert.equal(td.decode(world.stores.s3.get('Notes/A.md')), 'hello from aws');
	assert.equal(statuses.filter(status => status >= 300 && status < 400).length, 0, 'no path-style request reached the bucket');
});

test('the double still serves path style for a store that needs it', async () => {
	const world = otherWorld();
	const store = createS3PlainStore({...plainKeySettings('s3', typed(S3_FIXTURE.endpoint)), folder: 'Notes', fetch: world.fetch});
	await store.destinationIdentity({create: true});
	await store.put('B.md', te.encode('path style'), {ifAbsent: true});
	assert.equal(td.decode(world.stores.s3.get('Notes/B.md')), 'path style');
});
