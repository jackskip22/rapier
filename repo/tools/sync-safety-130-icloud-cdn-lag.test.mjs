// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {sha256} from '../notes/integrity.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createICloudPlainStore, CHUNK_BYTES} from '../notes/plain-icloud.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});

function makeLocal(id) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async k => data.get(k)?.slice() ?? null,
		list: async (p = '') => [...data.keys()]
			.filter(n => p ? n.startsWith(p + '/') && !n.slice(p.length + 1).includes('/') : !n.includes('/'))
			.map(n => p ? n.slice(p.length + 1) : n),
		write: async (k, v) => { data.set(k, Uint8Array.from(v)); },
		remove: async k => { data.delete(k); },
		stat: async k => data.has(k) ? {size: data.get(k).byteLength} : null,
		removeThumbnails: async () => {},
	};
	return {
		data,
		store,
		folder: createFolder({store, shared: false, namespace: () => id}),
		text: f => data.has(f) ? td.decode(data.get(f)) : null,
	};
}

test('A chunk not found under a live head holds the note instead of trashing it as deleted', async t => {
	const srv = createICloudFake();
	const token = srv.mintSession();
	let chunksMissing = false;
	const wrappedFetch = async (url, init) => {
		const u = new URL(String(url));
		const body = init?.body ? td.decode(init.body) : '';
		if (chunksMissing && u.pathname.endsWith('/records/lookup') && body.includes('"rc_')) {
			return Response.json({records: JSON.parse(body).records.map(row => ({recordName: row.recordName, serverErrorCode: 'NOT_FOUND', reason: 'record not found'}))});
		}
		return srv.fetch(url, init);
	};

	const openStore = async ({create = false} = {}) => {
		const s = createICloudPlainStore({
			fetch: wrappedFetch,
			containerId: ICLOUD_FIXTURE_REGISTRATION.containerId,
			apiToken: ICLOUD_FIXTURE_REGISTRATION.apiToken,
			environment: ICLOUD_FIXTURE_REGISTRATION.environment,
			token: {provider: 'icloud', tokenType: 'Bearer', accessToken: token},
			folder: 'Rapier Notes',
		});
		await s.destinationIdentity({create});
		await s.connect();
		return s;
	};

	const devA = makeLocal('icloud-a');
	const devB = makeLocal('icloud-b');
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const v1 = '# Journal\n\nDay 1 words that must never be trashed.\n';
	const v2 = '# Journal\n\nDay 1 words that must never be trashed.\nDay 2 update.\n' + 'A long day. '.repeat(Math.ceil(CHUNK_BYTES / 12) + 10) + '\n';
	await devA.folder.create(v1, 'Journal.md');

	const sessA = createPlainSession({folder: devA.folder, store: await openStore({create: true}), provider: 'icloud', place: 'Rapier Notes', device: 'iphone'});
	await sessA.connect();
	assert.equal((await sessA.syncNow()).state, 'synced');

	const sessB = createPlainSession({folder: devB.folder, store: await openStore({create: false}), provider: 'icloud', place: 'Rapier Notes', device: 'mac'});
	await sessB.connect();
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal(devB.text('Journal.md'), v1);

	const {index} = await devA.folder.read();
	await devA.folder.save({file: 'Journal.md', id: index.notes['Journal.md'].id, expectedDigest: await sha256(te.encode(v1)), text: v2});
	assert.equal((await sessA.syncNow()).state, 'synced');

	chunksMissing = true;
	for (let pass = 0; pass < 2; pass++) {
		const res = await sessB.syncNow();
		assert.notEqual(res.state, 'synced', 'a missing chunk under a live head must not claim synced');
		const entryB = (await devB.folder.read()).index.notes['Journal.md'];
		assert.ok(entryB && !entryB.trashed, 'Journal.md must not be trashed while its chunks are missing');
		assert.equal(devB.text('Journal.md'), v1, 'Journal.md keeps v1 locally until v2 reads whole');
	}

	chunksMissing = false;
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal(devB.text('Journal.md'), v2);
	assert.equal((await devB.folder.read()).index.notes['Journal.md'].trashed, false);
});
