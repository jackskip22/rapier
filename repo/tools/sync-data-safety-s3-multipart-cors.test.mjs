// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {plainCorsRule} from '../notes/sync-plain-keys.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {otherWorld, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

test('copied S3 CORS rule permits multipart POST uploads for pictures and recordings over 8 MiB', async () => {
	const origin = 'https://rapier.website';
	const [rule] = plainCorsRule(origin);
	const world = otherWorld();
	const corsEnforcedFetch = async (input, init = {}) => {
		const method = (init.method || 'GET').toUpperCase();
		if (!rule.AllowedOrigins.includes(origin) || !rule.AllowedMethods.includes(method)) {
			throw new TypeError('Failed to fetch: CORS method ' + method + ' blocked by bucket rule');
		}
		return world.fetch(input, init);
	};
	const store = createS3PlainStore({
		fetch: corsEnforcedFetch,
		...S3_FIXTURE,
		addressingStyle: 'path',
		folder: 'notes',
		authorizeEndpoint: async () => true,
		wait: async () => {},
	});
	await store.destinationIdentity({create: true});
	await store.connect();

	const largeMedia = new Uint8Array(8 * 1024 * 1024 + 4096);
	largeMedia[0] = 0x1a; largeMedia[largeMedia.length - 1] = 0xa5;
	const area = store.area('attachments');
	const receipt = await area.put('lecture-recording.webm', largeMedia, {ifAbsent: true});
	assert.ok(receipt.rev);
	assert.equal((await area.get('lecture-recording.webm'))?.bytes.length, largeMedia.length);
});
