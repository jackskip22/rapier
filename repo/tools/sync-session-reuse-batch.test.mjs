import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import {createByteStore} from '../notes/opfs.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';

test('session reuses open core without relisting history/blobs on warm passes and coalesces rapid handoffLocal bursts', async () => {
	const memory = new Map();
	let blobListCalls = 0;
	const rawStore = createByteStore({memory});
	const store = {
		...rawStore,
		async list(prefix = '') {
			if (prefix === 'history/blobs') blobListCalls++;
			return rawStore.list(prefix);
		},
	};
	const folder = createFolder({store, shared: false, namespace: () => 'dev'});
	const remote = memoryPlainStore();
	remote.store.place = 'mem:test:Notes';
	let gateResolve;
	const gatePromise = new Promise(r => { gateResolve = r; });
	let blockList = false;
	const origRemoteList = remote.store.list.bind(remote.store);
	remote.store.list = async (...args) => {
		if (blockList) await gatePromise;
		return origRemoteList(...args);
	};
	const session = createPlainSession({folder, store: remote.store, provider: 'webdav', place: 'Notes', device: 'phone'});
	try {
		await folder.create('# Note 1\n', 'Note-1.md');
		await session.connect();
		await session.syncNow();
		const afterFirstOpen = blobListCalls;
		assert.equal(afterFirstOpen, 1, 'initial openCore lists history/blobs once');

		await session.syncNow();
		await session.syncNow();
		assert.equal(blobListCalls, 1, 'warm syncNow passes reuse open core without relisting history/blobs');

		blockList = true;
		const slowSync = session.syncNow();
		await new Promise(r => setTimeout(r, 15));
		const noteId = (await folder.read()).index.notes['Note-1.md'].id;
		let expectedDigest = (await folder.readCanonical({file: 'Note-1.md', id: noteId})).digest;
		const handoffs = [];
		for (let i = 1; i <= 6; i++) {
			const res = await folder.save({file: 'Note-1.md', id: noteId, expectedDigest, text: `# Note 1\nEdit ${i}\n`});
			expectedDigest = res.digest;
			handoffs.push(session.handoffLocal());
		}
		blockList = false;
		gateResolve();
		await slowSync;
		await Promise.all(handoffs);
		await session.syncNow();
		assert.equal(new TextDecoder().decode((await remote.store.get('Note-1.md')).bytes), '# Note 1\nEdit 6\n');
		assert.equal(blobListCalls, 1, 'coalesced handoffs also reuse open core');
	} finally {
		folder.close();
	}
});

test('createPulledBatch commits multiple pulled notes with identical and distinct bodies in a single sidecar generation', async () => {
	const memory = new Map();
	const folder = createFolder({store: createByteStore({memory}), shared: false, namespace: () => 'dev'});
	try {
		const beforeGen = (await folder.read()).generation;
		const receipt = await folder.createPulledBatch([
			{name: 'Arrived-1.md', text: '# Same body\n', extra: {pulledFrom: {connectionId: 'c1', file: 'Arrived-1.md', hash: 'a'.repeat(64), rev: 'r1', size: 12}}},
			{name: 'Arrived-2.md', text: '# Same body\n', extra: {pulledFrom: {connectionId: 'c1', file: 'Arrived-2.md', hash: 'a'.repeat(64), rev: 'r2', size: 12}}},
			{name: 'Arrived-3.md', text: '# Distinct body\n', extra: {pulledFrom: {connectionId: 'c1', file: 'Arrived-3.md', hash: 'b'.repeat(64), rev: 'r3', size: 16}}},
		]);
		assert.equal(receipt.generation, beforeGen + 1, 'all 3 pulled notes land in one sidecar generation bump');
		for (const file of ['Arrived-1.md', 'Arrived-2.md', 'Arrived-3.md']) {
			const proved = await folder.readCanonical({file});
			assert.equal(proved.file, file);
		}
	} finally {
		folder.close();
	}
});
