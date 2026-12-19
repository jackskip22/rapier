// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

test('quiet poll on an already-synced library does not flip status from synced to waiting', async () => {
	const folder = createFolder({store: createByteStore({memory: new Map()}), shared: false});
	await folder.create('# Quiet\n\nStill synced.\n', 'Quiet.md');
	const {store: baseRemote} = memoryPlainStore();
	const observedDuringList = [];
	let session;
	const wrappedRemote = {
		...baseRemote,
		async list(...args) {
			if (session) observedDuringList.push(session.status().state);
			return baseRemote.list(...args);
		},
	};
	session = createPlainSession({folder, store: wrappedRemote, provider: 'webdav', place: 'Notes', device: 'devA'});
	await session.connect();
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(session.status().state, 'synced');

	observedDuringList.length = 0;
	const second = await session.syncNow();
	assert.equal(second.state, 'synced');
	assert.ok(observedDuringList.length >= 1 && observedDuringList.every(s => s === 'synced'), 'quiet poll must not flash waiting while nothing is pending');
});

test('local save, create, rename and trash immediately flip session.status() from synced to waiting before observe runs', async () => {
	const folder = createFolder({store: createByteStore({memory: new Map()}), shared: false});
	await folder.create('# Alpha\n\nInitial words.\n', 'Alpha.md');
	const {store: remote} = memoryPlainStore();
	const session = createPlainSession({folder, store: remote, provider: 'webdav', place: 'Notes', device: 'devA'});
	await session.connect();
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(session.status().state, 'synced');

	const row1 = (await folder.read()).index.notes['Alpha.md'];
	await folder.save({file: 'Alpha.md', id: row1.id, expectedDigest: row1.revision.slice(7), text: '# Alpha\n\nEdited words.\n'});
	assert.equal(session.status().state, 'waiting', 'local save immediately flips status to waiting');
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(session.status().state, 'synced');

	await folder.create('# Beta\n\nSecond note.\n', 'Beta.md');
	assert.equal(session.status().state, 'waiting', 'local create immediately flips status to waiting');
	assert.equal((await session.syncNow()).state, 'synced');

	const rowB = (await folder.read()).index.notes['Beta.md'];
	await folder.rename({file: 'Beta.md', id: rowB.id, expectedDigest: rowB.revision.slice(7), wanted: 'Beta-Renamed.md', linking: []});
	assert.equal(session.status().state, 'waiting', 'local rename immediately flips status to waiting');
	assert.equal((await session.syncNow()).state, 'synced');

	await folder.mark(['Beta-Renamed.md']);
	assert.equal(session.status().state, 'waiting', 'local trash mark immediately flips status to waiting');
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(session.status().state, 'synced');
});
