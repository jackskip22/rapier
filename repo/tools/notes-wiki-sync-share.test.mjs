// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {owned, contentHash, te} from './witnesses/_notes-rig.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

const settle = async session => {
	let result;
	for (let pass = 0; pass < 4; pass++) {
		result = await session.syncNow();
		if (result.state === 'synced') return result;
	}
	assert.equal(result.state, 'synced', JSON.stringify(result));
	return result;
};

test('Sync preserves [[Topic]], [[Topic#Heading]], [[Topic|shown text]], and ![[attachments/pic.png]] byte for byte before and after rename', async t => {
	const remote = memoryPlainStore();
	const deviceA = owned('wiki-sync-a');
	const deviceB = owned('wiki-sync-b');
	t.after(() => deviceA.folder.close());
	t.after(() => deviceB.folder.close());

	const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82);
	const topicBody = '# Topic\r\n\r\n## Details\r\n\r\nSome facts.\r\n';
	const firstBody = '\uFEFF# First\r\n\r\nSee [[Topic]], [[Topic#Details]], [[Topic|shown text]], ![[attachments/pic.png]], and [md](Topic.md).\r\n';

	await deviceA.folder.createAttachment('pic.png', png, {exact: true});
	await deviceA.folder.create(topicBody, 'Topic.md');
	await deviceA.folder.create(firstBody, 'First.md');

	const opts = device => ({
		folder: device.folder, store: remote.store, provider: 'webdav', place: 'Notes',
		device: device === deviceA ? 'wiki-a' : 'wiki-b', destination: 'b'.repeat(64),
		binding: {storePlace: remote.store.place}, media: true, cards: true,
	});
	const sessionA = createPlainSession(opts(deviceA));
	const sessionB = createPlainSession(opts(deviceB));

	await sessionA.connect();
	await settle(sessionA);
	await sessionB.connect();
	await settle(sessionB);

	assert.equal(remote.app.read('First.md'), firstBody);
	assert.equal(remote.app.read('Topic.md'), topicBody);
	assert.equal(deviceB.text('First.md'), firstBody);
	assert.equal(deviceB.text('Topic.md'), topicBody);
	assert.deepEqual(deviceB.data.get('attachments/pic.png'), png);

	const before = await deviceA.folder.read();
	const renamed = await deviceA.folder.rename({
		file: 'Topic.md',
		id: before.index.notes['Topic.md'].id,
		expectedDigest: await contentHash(topicBody),
		wanted: 'New name.md',
	});
	const expectedFirst = '\uFEFF# First\r\n\r\nSee [[New name]], [[New name#Details]], [[New name|shown text]], ![[attachments/pic.png]], and [md](New%20name.md).\r\n';
	assert.equal(renamed.file, 'New name.md');
	assert.equal(deviceA.text('First.md'), expectedFirst);

	await settle(sessionA);
	await settle(sessionB);

	assert.equal(remote.app.read('Topic.md'), null);
	assert.equal(remote.app.read('New name.md'), topicBody);
	assert.equal(remote.app.read('First.md'), expectedFirst);
	assert.equal(deviceB.data.has('Topic.md'), false);
	assert.equal(deviceB.text('New name.md'), topicBody);
	assert.equal(deviceB.text('First.md'), expectedFirst);
});
