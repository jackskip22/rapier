// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned} from './witnesses/_notes-rig.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

test('item 3: a local recording with a non-portable name is held with attention while portable notes sync', async t => {
	const local = owned('review-recording-name'), cloud = memoryPlainStore();
	t.after(() => local.folder.close());

	await local.folder.create('# Portable\n\nStill reaches storage.\n', 'Portable.md');
	await local.folder.store.write('audio/take:1.webm', Uint8Array.of(26, 69, 223, 163));

	const session = createPlainSession({folder: local.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'desk'});
	await session.connect();
	const res = await session.syncNow();

	assert.equal(cloud.app.read('Portable.md'), '# Portable\n\nStill reaches storage.\n');
	assert.equal(session.status().state, 'attention');
	assert.ok(res.media.held.some(row => row.name === 'audio/take:1.webm' && row.why === 'authority'));
});

test('item 6: cold stores wrap and construct sessions before connect and companion admits GitHub places', async t => {
	const {withWikiPictures} = await import('../notes/plain-wiki-pictures.mjs');
	const {createPlainCompanionSession} = await import('../notes/sync-plain-companion.mjs');

	let connected = false;
	const coldStore = {
		get place() { if (!connected) throw Object.assign(new Error('cold place'), {code: 'connection'}); return 's3:bucket:Notes'; },
		get binding() { if (!connected) throw Object.assign(new Error('cold binding'), {code: 'connection'}); return {branch: 'main'}; },
		async connect() { connected = true; },
		async list() { return []; },
		async get() { return null; },
		async put() { return {rev: 'r1'}; },
		async remove() { return true; },
	};
	const wrapped = withWikiPictures(coldStore);
	assert.equal(connected, false);

	const row = owned('review-cold-store');
	t.after(() => row.folder.close());
	const session = createPlainSession({folder: row.folder, store: coldStore, provider: 's3', place: 'Notes', device: 'desk'});
	await session.connect();
	assert.equal(connected, true);
	assert.equal(wrapped.binding.branch, 'main');

	const destId = '1'.repeat(32), markerId = '2'.repeat(32);
	const companion = createPlainCompanionSession({
		folder: row.folder,
		call: async () => ({offered: true, outbox: true, destinations: [{id: destId, service: 'github', marker: markerId}]}),
	});
	const places = await companion.places();
	assert.equal(places.places[0].service, 'github');
});

test('item 7: Cloudflare Worker setup refuses logging settings before mutating the public route', async () => {
	const {ensureCloudflareSyncWorker, RAPIER_SYNC_WORKER_VERSION} = await import('../cloudflare-setup-server.mjs');
	const accountId = 'a'.repeat(32);
	for (const logging of [
		{logpush: true},
		{tail_consumers: [{service: 'logger'}]},
		{observability: {enabled: true}},
		{observability: {logs: {enabled: true}}},
	]) {
		const mutations = [];
		const fetch = async (input, init = {}) => {
			const url = new URL(input), method = init.method || 'GET';
			if (method !== 'GET') mutations.push(method + ' ' + url.pathname);
			if (url.pathname === '/client/v4/accounts') return Response.json({success: true, result: [{id: accountId, name: 'Test'}]});
			if (url.pathname.endsWith('/settings')) {
				return Response.json({
					success: true,
					result: {
						...logging,
						bindings: [
							{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
							{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
							{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
						],
					},
				});
			}
			if (url.pathname.endsWith('/workers/subdomain')) return Response.json({success: true, result: {subdomain: 'rapier-acct'}});
			if (url.pathname.endsWith('/subdomain')) return Response.json({success: true, result: {enabled: true}});
			throw new Error('unexpected ' + url.pathname);
		};
		await assert.rejects(
			ensureCloudflareSyncWorker({fetch, token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: 'cf-tok'}, create: true}),
			{code: 'connection'}
		);
		assert.deepEqual(mutations, []);
	}
});

test('item 8: thin blade removes unused exports and dead enabled arguments on createPlainSession callers', async () => {
	const {readFileSync} = await import('node:fs');
	const wiki = await import('../notes/plain-wiki-pictures.mjs');
	const gh = await import('../notes/plain-github.mjs');
	const relay = await import('../notes/plain-relay.mjs');

	assert.deepEqual(Object.keys(wiki), ['withWikiPictures']);
	assert.equal(Object.hasOwn(gh, 'GITHUB_API_ORIGIN'), false);
	assert.equal(Object.hasOwn(gh, 'validGitBranch'), false);
	assert.equal(Object.hasOwn(relay, 'RELAY_PAGE'), false);

	const keysSrc = readFileSync(new URL('../notes/sync-plain-keys.mjs', import.meta.url), 'utf8');
	const compSrc = readFileSync(new URL('../notes/sync-plain-companion.mjs', import.meta.url), 'utf8');
	assert.equal(/createPlainSession\(\{[^}]*\benabled\s*:/.test(keysSrc), false);
	assert.equal(/createPlainSession\(\{[^}]*\benabled\s*:/.test(compSrc), false);
});
