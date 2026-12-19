// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlainKeySession} from '../notes/sync-plain-keys.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {otherWorld, WEBDAV_FIXTURE, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, memoryDevice} from './witnesses/_notes-rig.mjs';

for (const provider of ['webdav', 's3']) test(provider + ': mistyped re-entered key stays provisional (keyHeld false) and S3 bad credentials report auth', async t => {
	const world = otherWorld();
	const row = owned('key-typo-' + provider);
	const storage = memoryDevice();
	t.after(async () => { await row.folder.close(); });
	await row.folder.create('# Safe\n\nLocal words stay intact.\n', 'Safe.md');

	const open = (remember = true) => createPlainKeySession({
		folder: row.folder,
		fetch: world.fetch,
		device: remember ? createRememberedDevice({storage}) : null,
	});

	const good = provider === 'webdav' ? WEBDAV_FIXTURE : S3_FIXTURE;
	const first = open(true);
	await first.connect({provider, place: 'notes', settings: good});
	assert.equal((await first.status()).keyHeld, true);

	const cold = open(false);
	assert.equal((await cold.status()).keyHeld, false);
	const wrongSecret = provider === 'webdav'
		? {...good, password: 'wrong-password'}
		: {...good, secretAccessKey: 'wrong-secret-access-key-000000'};
	await assert.rejects(cold.syncNow({settings: wrongSecret}), {code: 'auth'});
	assert.equal((await cold.status()).keyHeld, false, 'mistyped key must not set keyHeld true and hide input fields');

	if (provider === 's3') {
		const wrongId = {...good, accessKeyId: 'AKIAWRONGKEY00000000'};
		await assert.rejects(cold.syncNow({settings: wrongId}), {code: 'auth'});
		assert.equal((await cold.status()).keyHeld, false);
	}

	const ok = await cold.syncNow({settings: good});
	assert.equal(ok.state, 'synced');
	assert.equal((await cold.status()).keyHeld, true);
	assert.equal(row.text('Safe.md'), '# Safe\n\nLocal words stay intact.\n');
});
