import assert from 'node:assert/strict';
import test from 'node:test';
import {replica} from '../notes/sync-replica.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';

test('replica saveBatch uses disk.putMany once and quiet pass keeps base object custody intact', async () => {
	const storeData = new Map();
	let putManyCalls = 0;
	const disk = {
		async keys() { return [...storeData.keys()]; },
		async get(k) { return storeData.get(k) ?? null; },
		async put(k, v) { storeData.set(k, v.slice()); },
		async putMany(entries) {
			putManyCalls++;
			for (const [k, v] of entries) storeData.set(k, v.slice());
		},
		async delete(k) { return storeData.delete(k); },
	};
	const remote = memoryPlainStore();
	remote.store.place = 'mem:scale:Notes';
	const r = await replica({disk, store: remote.store});
	const te = new TextEncoder();
	await r.saveBatch([
		['A.md', te.encode('# A\n')],
		['B.md', te.encode('# B\n')],
		['C.md', te.encode('# C\n')],
	]);
	assert.equal(putManyCalls, 1, 'saveBatch batches multiple new blobs into one putMany call');
	await r.sync();
	assert.equal(r.status().state, 'synced');
	const snapBefore = r.snapshot();
	await r.sync();
	assert.equal(r.status().state, 'synced');
	assert.equal(r.snapshot().seq, snapBefore.seq, 'quiet pass within 5 minutes writes no redundant journal');
});
