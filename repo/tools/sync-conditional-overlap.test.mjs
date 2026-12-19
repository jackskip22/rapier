import assert from 'node:assert/strict';
import test from 'node:test';
import {replica} from '../notes/sync-replica.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';

test('independent conditional note updates and deletes overlap up to TRANSFERS = 6 with verified readback', async () => {
	const storeData = new Map();
	const disk = {
		async keys() { return [...storeData.keys()]; },
		async get(k) { return storeData.get(k) ?? null; },
		async put(k, v) { storeData.set(k, v.slice()); },
		async putMany(entries) { for (const [k, v] of entries) storeData.set(k, v.slice()); },
		async delete(k) { return storeData.delete(k); },
	};
	const remote = memoryPlainStore();
	remote.store.place = 'mem:overlap:Notes';
	let activeOps = 0, maxActiveOps = 0;
	const wrap = fn => async (...args) => {
		activeOps++;
		if (activeOps > maxActiveOps) maxActiveOps = activeOps;
		try {
			await new Promise(r => setTimeout(r, 25));
			return await fn(...args);
		} finally {
			activeOps--;
		}
	};
	const te = new TextEncoder();
	const r = await replica({disk, store: remote.store});
	const initial = [];
	for (let i = 1; i <= 8; i++) initial.push([`Note-${i}.md`, te.encode(`# Note ${i}\nInitial\n`)]);
	await r.saveBatch(initial);
	await r.sync();

	remote.store.put = wrap(remote.store.put.bind(remote.store));
	remote.store.remove = wrap(remote.store.remove.bind(remote.store));
	maxActiveOps = 0;

	const edits = [];
	for (let i = 1; i <= 6; i++) edits.push([`Note-${i}.md`, te.encode(`# Note ${i}\nUpdated offline\n`)]);
	await r.saveBatch(edits, ['Note-7.md', 'Note-8.md']);
	await r.sync();
	assert.equal(r.status().state, 'synced');
	assert(maxActiveOps >= 4 && maxActiveOps <= 6, `expected 4..6 overlapped conditional writes/deletes, saw ${maxActiveOps}`);
	assert.equal(await remote.store.get('Note-7.md'), null);
	assert.equal(await remote.store.get('Note-8.md'), null);
	assert.equal(new TextDecoder().decode((await remote.store.get('Note-6.md')).bytes), '# Note 6\nUpdated offline\n');
});
