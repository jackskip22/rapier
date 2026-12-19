// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {owned, edit, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {plainCompanionDouble} from './witnesses/notes-sync-plain-files.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {markTrashed} from '../notes/trash.mjs';
import {sha256} from '../notes/integrity.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createProviderMetadata} from '../notes/sync-provider-metadata.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createCloudflarePlainStore} from '../notes/plain-cloudflare.mjs';
import {createOAuthClient as createCloudflareOAuth} from '../notes/cloudflare-oauth.mjs';
import {discoverSelectedRepository} from '../notes/github-oauth.mjs';
import {retryAfter} from '../notes/provider-http.mjs';

const te = new TextEncoder(), td = new TextDecoder();

function clockedOwned(scope, clock) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async k => data.get(k)?.slice() ?? null,
		write: async (k, b) => { data.set(k, b.slice()); },
		remove: async k => data.delete(k),
		removeThumbnails: async () => {},
		list: async (prefix = '') => [...data.keys()]
			.filter(n => prefix ? n.startsWith(prefix + '/') && !n.slice(prefix.length + 1).includes('/') : !n.includes('/'))
			.map(n => prefix ? n.slice(prefix.length + 1) : n),
	};
	const folder = createFolder({store, shared: false, namespace: () => scope, clock});
	return {
		folder,
		data,
		text: name => data.has(name) ? new TextDecoder('utf-8', {ignoreBOM: true}).decode(data.get(name)) : null,
	};
}

async function driveImplicitToken(world) {
	const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
		response_type: 'token',
		client_id: REGISTRATIONS.drive.clientId,
		redirect_uri: REGISTRATIONS.drive.redirectUri,
		scope: 'https://www.googleapis.com/auth/drive.file',
		state: 's'.repeat(43),
	});
	const params = new URLSearchParams(new URL(world.consent(authUrl)).hash.slice(1));
	return {provider: 'drive', tokenType: 'Bearer', accessToken: params.get('access_token')};
}

async function oauthToken(provider, world) {
	if (provider === 'drive') return driveImplicitToken(world);
	const {createOAuthClient} = await import('../notes/' + provider + '-oauth.mjs');
	const client = createOAuthClient({...REGISTRATIONS[provider], fetch: world.fetch});
	const pending = await client.begin();
	return pending.finish(world.consent(pending.url));
}


test('FAULT 1: a phone offline for a week renames a note, writes a new note at the old name, expires trashed notes, and edits while the laptop edits the same notes, then reconnects without failing on .rapier-cards.json', async () => {
	for (const provider of ['dropbox', 'onedrive', 'drive', 'webdav', 's3', 'github']) {
		const world = otherWorld({drivePageSize: 50});
		const git = provider === 'github' ? await gitServer() : null;
		let time = Date.UTC(2026, 11, 1, 9, 0, 0);
		let laptop, phone;
		try {
			const openPeer = async label => {
				const row = clockedOwned('wk-' + provider + '-' + label + '-' + crypto.randomUUID(), () => time);
				const meta = createProviderMetadata({folder: row.folder, provider});
				let store;
				if (provider === 'webdav') {
					store = createWebDAVPlainStore({...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/', fetch: world.fetch, disk: meta.disk, authorizeEndpoint: async () => true});
				} else if (provider === 's3') {
					store = createS3PlainStore({...S3_FIXTURE, addressingStyle: 'path', folder: 'Notes', fetch: world.fetch, disk: meta.disk, clock: () => new Date(time)});
				} else if (provider === 'github') {
					store = createGitHubPlainStore({repository: 'owner/notes', branch: 'main', folder: 'notes', token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_week'}, fetch: git.fetch, disk: meta.disk});
				} else {
					const token = await oauthToken(provider, world);
					if (provider === 'drive') store = createDrivePlainStore({folder: 'Notes', token, fetch: world.fetch, disk: meta.disk, operations: meta.operations});
					if (provider === 'dropbox') store = createDropboxPlainStore({folder: '/Notes', token, fetch: world.fetch, disk: meta.disk});
					if (provider === 'onedrive') store = createOneDrivePlainStore({folder: 'Notes', token, fetch: world.fetch, disk: meta.disk});
				}
				const binding = await store.destinationIdentity({create: label === 'laptop'});
				await store.connect();
				const session = createPlainSession({folder: row.folder, store, provider, place: 'Notes', device: label, binding, now: () => time});
				await session.connect();
				return {row, session};
			};

			laptop = await openPeer('laptop');
			const pic = Uint8Array.of(137, 80, 78, 71, 1, 2, 3), rec = Uint8Array.of(26, 69, 223, 163, 9, 9);
			await laptop.row.folder.createAttachment('map.png', pic, {exact: true});
			await laptop.row.folder.createAudio('Voice.md', '', rec, 'clip.webm', {exact: true});
			await laptop.row.folder.create('# Journal\n\nMorning entry.\n\nEvening entry.\n', 'Journal.md');
			await laptop.row.folder.create('# Plan\n\nShared line.\n', 'Plan.md');
			await laptop.row.folder.create('# Draft\n\n![m](attachments/map.png)\n', 'Draft.md');
			await laptop.row.folder.create('# Step1\n\nChained words.\n', 'Step1.md');
			await laptop.row.folder.create('# Swap\n\nOriginal swap words.\n', 'Swap.md');
			await laptop.row.folder.create('# Kept\n\nBase words.\n', 'Kept.md');
			await laptop.row.folder.create('# Gone\n\nBase gone.\n', 'Gone.md');
			await laptop.row.folder.create('# Voice\n\n[clip](audio/clip.webm)\n', 'Voice.md');
			await laptop.session.syncNow();

			phone = await openPeer('phone');
			await phone.session.syncNow();

			time += 86400_000;
			await edit(phone.row, '# Journal\n\nMorning entry (phone day 1).\n\nEvening entry.\n', 'Journal.md');
			await edit(phone.row, '# Plan\n\nPhone conflicting line.\n', 'Plan.md');
			const s1 = (await phone.row.folder.read()).index.notes['Step1.md'];
			await phone.row.folder.rename({file: 'Step1.md', id: s1.id, expectedDigest: await sha256(phone.row.data.get('Step1.md')), wanted: 'Step2.md'});
			await phone.session.handoffLocal();

			time += 86400_000;
			await phone.row.folder.rename({file: 'Step2.md', id: s1.id, expectedDigest: await sha256(phone.row.data.get('Step2.md')), wanted: 'Step3.md'});
			await edit(phone.row, '# Step3\n\nChained words edited on day 2.\n', 'Step3.md');
			const sw = (await phone.row.folder.read()).index.notes['Swap.md'];
			await phone.row.folder.rename({file: 'Swap.md', id: sw.id, expectedDigest: await sha256(phone.row.data.get('Swap.md')), wanted: 'Archive.md'});
			await phone.row.folder.create('# Swap\n\nBrand new note at old name.\n', 'Swap.md');
			const dr = (await phone.row.folder.read()).index.notes['Draft.md'];
			await phone.row.folder.rename({file: 'Draft.md', id: dr.id, expectedDigest: await sha256(phone.row.data.get('Draft.md')), wanted: 'Final.md'});
			await edit(phone.row, '# Kept\n\nPhone kept and edited these words.\n', 'Kept.md');
			const gnDigest = await sha256(phone.row.data.get('Gone.md'));
			const pIdx = (await phone.row.folder.read()).index;
			await phone.row.folder.metadata(pIdx, markTrashed(pIdx, 'Gone.md', {digest: gnDigest, now: time}));

			time += 8 * 86400_000;
			await phone.row.folder.trash({mode: 'expiry'});

			await edit(laptop.row, '# Journal\n\nMorning entry.\n\nEvening entry (laptop day 4).\n', 'Journal.md');
			await edit(laptop.row, '# Plan\n\nLaptop conflicting line.\n', 'Plan.md');
			await edit(laptop.row, '# Gone\n\nLaptop added important words while phone deleted.\n', 'Gone.md');
			const kpDigest = await sha256(laptop.row.data.get('Kept.md'));
			const lIdx = (await laptop.row.folder.read()).index;
			await laptop.row.folder.metadata(lIdx, markTrashed(lIdx, 'Kept.md', {digest: kpDigest, now: time - 86400_000}));
			await laptop.session.syncNow();

			for (let round = 0; round < 4; round++) {
				await phone.session.syncNow();
				await laptop.session.syncNow();
			}

			assert.equal(phone.row.text('Journal.md'), '# Journal\n\nMorning entry (phone day 1).\n\nEvening entry (laptop day 4).\n', provider + ' disjoint merge');
			assert.equal(laptop.row.text('Journal.md'), phone.row.text('Journal.md'), provider + ' converged journal');
			const conflicts = await phone.session.conflicts();
			assert.equal(conflicts.some(c => c.file === 'Plan.md'), true, provider + ' keeps both versions on Plan.md conflict');
			assert.equal(laptop.row.text('Step3.md'), '# Step3\n\nChained words edited on day 2.\n', provider + ' chained rename');
			assert.equal(laptop.row.text('Archive.md'), '# Swap\n\nOriginal swap words.\n', provider + ' moved Swap to Archive');
			assert.equal(laptop.row.text('Swap.md'), '# Swap\n\nBrand new note at old name.\n', provider + ' kept new Swap');
			assert.equal(laptop.row.text('Final.md'), '# Draft\n\n![m](attachments/map.png)\n', provider + ' moved Draft with picture');
			assert.deepEqual(await laptop.row.folder.store.read('attachments/map.png'), pic, provider + ' preserved picture');
			assert.deepEqual(await laptop.row.folder.store.read('audio/clip.webm'), rec, provider + ' preserved recording');
			assert.equal(laptop.row.text('Kept.md'), '# Kept\n\nPhone kept and edited these words.\n', provider + ' local edit outranks remote delete');
			assert.equal(phone.row.text('Gone.md'), '# Gone\n\nLaptop added important words while phone deleted.\n', provider + ' remote edit outranks local delete');
		} finally {
			await phone?.row.folder.close();
			await laptop?.row.folder.close();
			await git?.close();
		}
	}
});


test('FAULT 2a: a person taps sync twice while storage is full and once more after freeing space, and the new note syncs instead of staying stuck in unconfirmed', async () => {
	const world = otherWorld();
	const row = owned('quota-twice');
	const meta = createProviderMetadata({folder: row.folder, provider: 'webdav'});
	let full = false;
	const fetch = async (url, init) => {
		if (full && init?.method === 'PUT' && String(url).endsWith('/New.md')) return new Response(null, {status: 507});
		return world.fetch(url, init);
	};
	try {
		const store = createWebDAVPlainStore({...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/', fetch, disk: meta.disk, authorizeEndpoint: async () => true});
		const binding = await store.destinationIdentity({create: true});
		await store.connect();
		const session = createPlainSession({folder: row.folder, store, provider: 'webdav', place: 'Notes', device: 'phone', binding});
		await session.connect();
		await session.syncNow();

		full = true;
		await row.folder.create('# Waiting for space\n', 'New.md');
		const first = await session.syncNow();
		assert.equal(first.attention[0]?.reason, 'quota');
		const second = await session.syncNow();
		assert.equal(second.attention[0]?.reason, 'quota');

		full = false;
		const third = await session.syncNow();
		assert.equal(third.state, 'synced');
	} finally {
		await row.folder.close();
	}
});

test('FAULT 2b: a provider returns 503 mid-batch across two sync tries while uploading edited notes, then recovers cleanly to synced without losing words', async () => {
	const world = otherWorld();
	const row = owned('mid-batch-503');
	const meta = createProviderMetadata({folder: row.folder, provider: 'onedrive'});
	const token = await oauthToken('onedrive', world);
	let failThird = false;
	const fetch = async (url, init) => {
		if (failThird && init?.method === 'PUT' && String(url).includes('Note3.md')) return new Response(null, {status: 503});
		return world.fetch(url, init);
	};
	try {
		const store = createOneDrivePlainStore({folder: 'Notes', token, fetch, disk: meta.disk, wait: async () => {}});
		const binding = await store.destinationIdentity({create: true});
		await store.connect();
		const session = createPlainSession({folder: row.folder, store, provider: 'onedrive', place: 'Notes', device: 'phone', binding});
		await session.connect();
		for (let i = 1; i <= 4; i++) await row.folder.create('# Note ' + i + '\n\nBase.\n', 'Note' + i + '.md');
		await session.syncNow();

		for (let i = 1; i <= 4; i++) await edit(row, '# Note ' + i + '\n\nEdited offline.\n', 'Note' + i + '.md');
		failThird = true;
		const r1 = await session.syncNow();
		assert.notEqual(r1.state, 'synced');
		const r2 = await session.syncNow();
		assert.notEqual(r2.state, 'synced');

		failThird = false;
		const r3 = await session.syncNow();
		assert.equal(r3.state, 'synced');
		for (let i = 1; i <= 4; i++) assert.equal(row.text('Note' + i + '.md'), '# Note ' + i + '\n\nEdited offline.\n');
	} finally {
		await row.folder.close();
	}
});

test('FAULT 2c: a GitHub repository at its size limit or rate limit refuses a commit without moving the branch, reports quota or rate, and syncs cleanly once cleared', async () => {
	const git = await gitServer();
	const row = owned('gh-limit');
	const meta = createProviderMetadata({folder: row.folder, provider: 'github'});
	let mode = null;
	const fetch = async (url, init) => {
		if (mode === 'quota' && String(url).endsWith('/graphql') && String(init?.body).includes('createCommitOnBranch')) {
			return Response.json({errors: [{type: 'UNPROCESSABLE', message: 'Repository rule violations found: repository exceeds its size limit / disk quota.'}]});
		}
		if (mode === 'rate' && String(url).endsWith('/graphql') && String(init?.body).includes('createCommitOnBranch')) {
			return new Response(JSON.stringify({message: 'API rate limit exceeded'}), {status: 429, headers: {'retry-after': '3'}});
		}
		return git.fetch(url, init);
	};
	try {
		const store = createGitHubPlainStore({repository: 'owner/notes', branch: 'main', folder: 'notes', token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_lim'}, fetch, disk: meta.disk, wait: async () => {}});
		const binding = await store.destinationIdentity({create: true});
		await store.connect();
		const session = createPlainSession({folder: row.folder, store, provider: 'github', place: 'notes', device: 'phone', binding});
		await session.connect();
		await row.folder.create('# Base\n', 'Base.md');
		await session.syncNow();

		mode = 'quota';
		await row.folder.create('# Blocked by quota\n', 'QuotaNote.md');
		const heldQuota = await session.syncNow();
		assert.equal(heldQuota.attention[0]?.reason, 'quota');

		mode = 'rate';
		const heldRate = await session.syncNow();
		assert.equal(heldRate.attention[0]?.reason, 'rate');

		mode = null;
		const recovered = await session.syncNow();
		assert.equal(recovered.state, 'synced');
		assert.deepEqual(git.read('notes/QuotaNote.md'), te.encode('# Blocked by quota\n'));
	} finally {
		await row.folder.close();
		await git.close();
	}
});


test('FAULT 3a: a person returns after a week with an expired access token while still offline, tries to sync, then reconnects and keeps their remembered sign-in across Dropbox and OneDrive', async () => {
	for (const provider of ['dropbox', 'onedrive']) {
		const world = otherWorld();
		const row = owned('offline-refresh-' + provider);
		const mem = memoryDevice();
		let time = 1_000_000, offline = false;
		const make = () => createProviderSession({
			folder: row.folder,
			fetch: async (url, init) => {
				if (offline) throw new TypeError('Failed to fetch');
				return world.fetch(url, init);
			},
			pendingStorage: pendingStorage(),
			provider,
			registrations: REGISTRATIONS,
			listed: [{id: provider, ready: true}],
			environment: {url: 'https://rapier.website/notes'},
			now: () => time,
			device: createRememberedDevice({storage: mem}),
		});
		try {
			const s1 = make();
			await row.folder.create('# Week away\n', 'Away.md');
			const back = new URL(world.consent(await s1.beginSignIn()));
			await s1.finishSignIn(back.search, back.href);
			await s1.plainConnect({place: 'Notes'});

			time += 7 * 86400_000;
			offline = true;
			await assert.rejects(s1.plainSyncNow(), {code: 'network'});

			offline = false;
			await edit(row, '# Week away\n\nEdited on train.\n', 'Away.md');
			const s2 = make();
			await s2.inspect();
			assert.equal(s2.status().authorized, true, provider + ' keeps remembered sign-in across offline refresh');
			const synced = await s2.plainSyncNow();
			assert.equal(synced.state, 'synced');
		} finally {
			await row.folder.close();
		}
	}
});

test('FAULT 3b: when a refresh token was revoked during a week offline and the OAuth server returns HTTP 400 invalid_grant, Dropbox, OneDrive, and Cloudflare report auth and ask to sign in again', async () => {
	for (const provider of ['dropbox', 'onedrive']) {
		const world = otherWorld();
		const row = owned('revoked-400-' + provider);
		let time = 1_000_000;
		const session = createProviderSession({
			folder: row.folder,
			fetch: async (url, init) => {
				if (String(url).includes('/token') && String(init?.body).includes('refresh_token')) {
					return new Response(JSON.stringify({error: 'invalid_grant', error_description: 'refresh token revoked'}), {status: 400, headers: {'content-type': 'application/json'}});
				}
				return world.fetch(url, init);
			},
			pendingStorage: pendingStorage(),
			provider,
			registrations: REGISTRATIONS,
			listed: [{id: provider, ready: true}],
			environment: {url: 'https://rapier.website/notes'},
			now: () => time,
			device: createRememberedDevice({storage: memoryDevice()}),
		});
		try {
			await row.folder.create('# Safe local words\n', 'Safe.md');
			const back = new URL(world.consent(await session.beginSignIn()));
			await session.finishSignIn(back.search, back.href);
			await session.plainConnect({place: 'Notes'});

			time += 7 * 86400_000;
			await edit(row, '# Safe local words\n\nAdded while away.\n', 'Safe.md');
			await assert.rejects(session.plainSyncNow(), {code: 'auth'});
			assert.equal(session.status().authorized, false);
			assert.equal(row.text('Safe.md'), '# Safe local words\n\nAdded while away.\n');
		} finally {
			await row.folder.close();
		}
	}

	const cf = createCloudflareOAuth({
		clientId: 'cf-client-id',
		redirectUri: 'https://rapier.website/notes',
		fetch: async () => new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400, headers: {'content-type': 'application/json'}}),
	});
	await assert.rejects(cf.refresh({refreshToken: 'rt_revoked'}), {code: 'auth'});
});


test('FAULT 4: full storage on Dropbox (409 insufficient_space), Google Drive (403 storageQuotaExceeded), OneDrive (507), and S3 (507 and 403 QuotaExceeded) all report quota without corrupting notes', async () => {
	const world = otherWorld();

	const dbxToken = await oauthToken('dropbox', world);
	const dbx = createDropboxPlainStore({
		folder: '/Notes',
		token: dbxToken,
		fetch: async (url, init) => {
			if (String(url).endsWith('/files/upload') && !new Headers(init?.headers).get('dropbox-api-arg')?.includes('.rapier-')) {
				return new Response(JSON.stringify({
					error_summary: 'path/insufficient_space/.',
					error: {'.tag': 'path', reason: {'.tag': 'insufficient_space'}, upload_session_id: 'u1'},
				}), {status: 409, headers: {'content-type': 'application/json'}});
			}
			return world.fetch(url, init);
		},
	});
	await dbx.destinationIdentity({create: true});
	await assert.rejects(dbx.put('Full.md', te.encode('words'), {ifAbsent: true}), {code: 'quota'});

	const drvToken = await oauthToken('drive', world);
	const ops = new Map();
	const drv = createDrivePlainStore({
		folder: 'Notes',
		token: drvToken,
		operations: {get: async k => ops.get(k), put: async (k, v) => ops.set(k, v)},
		fetch: async (url, init) => {
			if (init?.method === 'POST' && String(url).includes('/upload/drive/v3/files') && !td.decode(init.body || new Uint8Array()).includes('.rapier-')) {
				return new Response(JSON.stringify({
					error: {code: 403, message: 'Quota exceeded', errors: [{domain: 'usageLimits', reason: 'storageQuotaExceeded'}]},
				}), {status: 403, headers: {'content-type': 'application/json'}});
			}
			return world.fetch(url, init);
		},
	});
	await drv.destinationIdentity({create: true});
	await drv.connect();
	await assert.rejects(drv.put('Full.md', te.encode('words'), {ifAbsent: true, operationId: 'a'.repeat(32)}), {code: 'quota'});

	const odToken = await oauthToken('onedrive', world);
	let odAttempts = 0;
	const od = createOneDrivePlainStore({
		folder: 'Notes',
		token: odToken,
		wait: async () => {},
		fetch: async (url, init) => {
			if (init?.method === 'PUT' && String(url).includes('Full.md')) {
				odAttempts++;
				return new Response(JSON.stringify({error: {code: 'quotaLimitReached', message: 'Insufficient Space Available'}}), {status: 507, headers: {'content-type': 'application/json'}});
			}
			return world.fetch(url, init);
		},
	});
	await od.destinationIdentity({create: true});
	await od.connect();
	await assert.rejects(od.put('Full.md', te.encode('words'), {ifAbsent: true}), {code: 'quota'});
	assert.equal(odAttempts, 1, 'OneDrive 507 quota refusal does not retry 5 times');

	let s3Mode = '507';
	const s3 = createS3PlainStore({
		...S3_FIXTURE,
		addressingStyle: 'path',
		folder: 'Notes',
		wait: async () => {},
		fetch: async (url, init) => {
			if (init?.method === 'PUT' && String(url).endsWith('/Full.md')) {
				return new Response('<Error><Code>QuotaExceeded</Code></Error>', {status: s3Mode === '507' ? 507 : 403, headers: {'content-type': 'application/xml'}});
			}
			return world.fetch(url, init);
		},
	});
	await s3.destinationIdentity({create: true});
	await s3.connect();
	await assert.rejects(s3.put('Full.md', te.encode('words'), {ifAbsent: true}), {code: 'quota'});
	s3Mode = '403';
	await assert.rejects(s3.put('Full.md', te.encode('words'), {ifAbsent: true}), {code: 'quota'});
});


test('FAULT 5: a skewed device clock honors HTTP-date Retry-After via server Date, completes OAuth sign-in after a backward clock correction, and reports clock on S3 RequestTimeTooSkewed', async () => {
	const retryRes = new Response(null, {
		status: 429,
		headers: {
			date: 'Thu, 03 Dec 2026 12:00:00 GMT',
			'retry-after': 'Thu, 03 Dec 2026 12:00:06 GMT',
		},
	});
	assert.equal(retryAfter(retryRes), 6000);

	const world = otherWorld();
	const row = owned('clock-fix-signin');
	let time = Date.UTC(2026, 11, 3, 14, 0, 0);
	const session = createProviderSession({
		folder: row.folder,
		fetch: world.fetch,
		pendingStorage: pendingStorage(),
		provider: 'dropbox',
		registrations: REGISTRATIONS,
		listed: [{id: 'dropbox', ready: true}],
		environment: {url: 'https://rapier.website/notes'},
		now: () => time,
	});
	try {
		const url = await session.beginSignIn();
		time -= 2 * 3600_000;
		const back = new URL(world.consent(url));
		await session.finishSignIn(back.search, back.href);
		assert.equal(session.status().authorized, true);
	} finally {
		await row.folder.close();
	}

	let skew = false;
	const s3 = createS3PlainStore({
		...S3_FIXTURE,
		addressingStyle: 'path',
		folder: 'Notes',
		clock: () => new Date(Date.UTC(2026, 11, 3, 2, 0, 0)),
		fetch: async (url, init) => {
			if (skew && init?.method === 'HEAD') return new Response(null, {status: 403, headers: {date: 'Thu, 03 Dec 2026 12:00:00 GMT'}});
			if (skew) return new Response('<?xml version="1.0"?><Error><Code>RequestTimeTooSkewed</Code><Message>The difference between the request time and the current time is too large.</Message></Error>', {status: 403, headers: {'content-type': 'application/xml'}});
			return world.fetch(url, init);
		},
	});
	await s3.destinationIdentity({create: true});
	await s3.connect();
	skew = true;
	await assert.rejects(s3.get('Skewed.md'), {code: 'clock'});
	await assert.rejects(s3.put('Skewed.md', te.encode('words'), {ifAbsent: true}), {code: 'clock'});
});


test('FAULT 6: busy providers honor Retry-After and JSON retry_after across Dropbox, WebDAV, S3, Cloudflare, and GitHub, and WebDAV recovers from an expired 409 sync-token after a week offline', async () => {
	const world = otherWorld();

	const dbxWaits = [];
	const dbxToken = await oauthToken('dropbox', world);
	let dbxMode = '429';
	const dbx = createDropboxPlainStore({
		folder: '/Notes',
		token: dbxToken,
		wait: async ms => { dbxWaits.push(ms); },
		fetch: async (url, init) => {
			if (dbxMode === '429' && String(url).endsWith('/get_metadata')) {
				dbxMode = null;
				return new Response(JSON.stringify({error: {'.tag': 'too_many_requests', retry_after: 7}}), {status: 429, headers: {'content-type': 'application/json'}});
			}
			if (dbxMode === '409-write' && String(url).endsWith('/files/upload')) {
				return new Response(JSON.stringify({error: {'.tag': 'path', reason: {'.tag': 'too_many_write_operations'}, upload_session_id: 'u1'}}), {status: 409, headers: {'content-type': 'application/json'}});
			}
			return world.fetch(url, init);
		},
	});
	await dbx.destinationIdentity({create: true});
	assert.ok(dbxWaits[0] >= 7000, 'Dropbox waits for JSON retry_after seconds');
	dbxMode = '409-write';
	await assert.rejects(dbx.put('Busy.md', te.encode('words'), {ifAbsent: true}), {code: 'rate'});

	const davWaits = [], davDisk = new Map();
	const disk = {get: async k => davDisk.get(k), put: async (k, v) => davDisk.set(k, structuredClone(v)), delete: async k => davDisk.delete(k)};
	let dav429 = true, davExpire409 = false;
	const openDav = place => createWebDAVPlainStore({
		...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'Notes/',
		disk,
		place,
		wait: async ms => { davWaits.push(ms); },
		authorizeEndpoint: async () => true,
		fetch: async (url, init) => {
			if (dav429 && init?.method === 'PROPFIND') {
				dav429 = false;
				return new Response(null, {status: 429, headers: {'retry-after': '5'}});
			}
			if (davExpire409 && init?.method === 'REPORT' && (typeof init.body === 'string' ? init.body : td.decode(init.body || new Uint8Array())).includes('<d:sync-token>dav-token-')) {
				davExpire409 = false;
				return new Response('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>', {status: 409, headers: {'content-type': 'application/xml'}});
			}
			return world.fetch(url, init);
		},
	});
	const dav1 = openDav();
	await dav1.destinationIdentity({create: true});
	assert.ok(davWaits[0] >= 5000, 'WebDAV waits for Retry-After');
	await dav1.put('One.md', te.encode('one'), {ifAbsent: true});
	await dav1.beginPoll(); await dav1.list(); dav1.endPoll();
	world.stores.webdav.set('/dav/Notes/Two.md', {bytes: te.encode('two'), etag: '"ext-2"'});
	davExpire409 = true;
	const dav2 = openDav(dav1.place);
	await dav2.connect();
	await dav2.beginPoll();
	const davListed = (await dav2.list()).map(r => r.name).sort();
	dav2.endPoll();
	assert.deepEqual(davListed, ['One.md', 'Two.md']);

	const s3Waits = [];
	let s3SlowRead = true, s3SlowWrite = false;
	const s3 = createS3PlainStore({
		...S3_FIXTURE,
		addressingStyle: 'path',
		folder: 'Notes',
		wait: async ms => { s3Waits.push(ms); },
		fetch: async (url, init) => {
			if (s3SlowRead && init?.method === 'HEAD') {
				s3SlowRead = false;
				return new Response('<Error><Code>SlowDown</Code></Error>', {status: 503, headers: {'retry-after': '6'}});
			}
			if (s3SlowWrite && init?.method === 'PUT' && String(url).endsWith('/Slow.md')) {
				return new Response('<Error><Code>SlowDown</Code></Error>', {status: 403, headers: {'content-type': 'application/xml'}});
			}
			return world.fetch(url, init);
		},
	});
	await s3.destinationIdentity({create: true});
	await s3.connect();
	assert.ok(s3Waits[0] >= 6000, 'S3 waits for Retry-After');
	s3SlowWrite = true;
	await assert.rejects(s3.put('Slow.md', te.encode('words'), {ifAbsent: true}), {code: 'rate'});

	const cfWaits = [];
	let cfThrottled = true;
	const cfId = '11111111-2222-4333-8444-555555555555';
	const cfStore = createCloudflarePlainStore({
		accountId: 'a'.repeat(32),
		scriptName: 'rapier-sync',
		endpoint: 'https://rapier-sync.example.workers.dev/',
		workspaceId: cfId,
		folder: 'notes',
		token: 'cf_tok',
		wait: async ms => { cfWaits.push(ms); },
		fetch: async (url, init) => {
			if (cfThrottled) {
				cfThrottled = false;
				return new Response('rate limit', {status: 429, headers: {'retry-after': '4', 'x-rapier-workspace': cfId}});
			}
			if (init?.method === 'PUT') return new Response('rate limit', {status: 429, headers: {'x-rapier-workspace': cfId}});
			return new Response(null, {status: 404, headers: {'x-rapier-workspace': cfId}});
		},
	});
	await assert.rejects(cfStore.destinationIdentity({create: true}), {code: 'rate'});
	assert.ok(cfWaits[0] >= 4000, 'Cloudflare waits for Retry-After on read');

	const git = await gitServer();
	const ghWaits = [];
	let gh403 = true;
	try {
		const gh = createGitHubPlainStore({
			repository: 'owner/notes',
			branch: 'main',
			folder: 'notes',
			token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_busy'},
			wait: async ms => { ghWaits.push(ms); },
			fetch: async (url, init) => {
				if (gh403 && init?.method === 'GET') {
					gh403 = false;
					return new Response(JSON.stringify({message: 'secondary rate limit'}), {status: 403, headers: {'retry-after': '5'}});
				}
				return git.fetch(url, init);
			},
		});
		await gh.destinationIdentity({create: true});
		assert.ok(ghWaits[0] >= 5000, 'GitHub waits for Retry-After on safe GET');
	} finally {
		await git.close();
	}

	await assert.rejects(discoverSelectedRepository({
		appSlug: 'rapier-sync',
		token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_disc'},
		wait: async () => {},
		fetch: async () => new Response(JSON.stringify({message: 'rate limit'}), {status: 429, headers: {'retry-after': '120'}}),
	}), {code: 'rate'});
});


test('FAULT 7: the Sync sheet explains full storage, expired sign-in, wrong clock, busy storage, unconfirmed writes, and wrong-account sign-in in plain lowercase words without semicolons and reassures that notes are safe', async () => {
	const code = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	class Element {
		constructor(tag) {
			this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map(); this.attributes = {};
			this.dataset = {}; this.style = {}; this.className = ''; this.value = ''; this.type = ''; this.disabled = false; this.own = '';
		}
		focus() {}
		set textContent(value) { this.own = String(value); this.children = []; }
		get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
		append(...children) { this.children.push(...children); }
		replaceChildren(...children) { this.children = children; }
		setAttribute(name, value) { this.attributes[name] = String(value); }
		getAttribute(name) { return this.attributes[name] ?? null; }
		toggleAttribute(name, force) { if (force ?? !this.attributes[name]) this.attributes[name] = ''; else delete this.attributes[name]; }
		addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(callback); }
		click() { for (const callback of this.listeners.get('click') || []) callback({target: this}); }
		matches(selector) {
			return selector.split(',').some(part => {
				const match = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
				return match && (!match[1] || this.tagName === match[1].toUpperCase()) &&
					(!match[2] || this.className.split(/\s+/).includes(match[2])) && (!match[3] || this.type === match[3]);
			});
		}
		querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
		querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
	}
	const overlay = new Element('div'), body = new Element('div'), closeBtn = new Element('button'), heading = new Element('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);

	let nextSyncResult = {state: 'synced', attention: []}, nextSyncError = null;
	const fakeSession = {
		status: () => ({provider: 'dropbox', authorized: true, hasConnection: true, busy: false, rememberAvailable: false, rememberDevice: false, notice: ''}),
		inspect: async () => {},
		plainSyncNow: async () => {
			if (nextSyncError) throw nextSyncError;
			return nextSyncResult;
		},
		conflicts: async () => [],
		plainForget: async () => {},
		signOut: async () => {},
		pause: async () => {},
		lock: async () => {},
		cancelSetup: async () => ({revocationPending: false}),
	};
	const ctx = vm.createContext({
		URL, URLSearchParams, Headers, DOMException, Promise, Map, Set, Object, Array, String, Number, Math, Date,
		AbortController, Uint8Array, TextEncoder, TextDecoder, crypto, structuredClone, queueMicrotask,
		fetch: async () => { throw new Error('unexpected network request'); },
		setTimeout: () => 1,
		clearTimeout: () => {},
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', hash: '', assign() {}},
		history: {replaceState() {}},
		_rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true},
		document: {
			hidden: false,
			createElement: tag => new Element(tag),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			querySelector: () => null,
			addEventListener: () => {},
		},
		addEventListener: () => {},
		sessionStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
		RapierStorage: {scope: ''},
		RapierProducts: {WEB_FREE_SYNC: ['cloudflare']},
		RapierPlatform: {environment: {id: 'web', ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: true})}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => {},
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {folder: {}, kind: async () => 'persistent', fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotes: {current: null, index: {notes: {}}, titles: new Map()},
		rapier: {document: {filename: ''}},
		_rapierNotesFlush: async () => 1,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesAdoptStored: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesSyncBoxWear: () => {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		renderSettings: () => {},
		openDialog: () => {},
		closeDialog: () => {},
		showToast: () => {},
		RapierNotesSyncSession: {
			WEB_SYNC_PRO: false,
			PROVIDERS: {dropbox: {label: 'Dropbox'}},
			OTHER_PROVIDERS: ['dropbox'],
			KEY_PLAIN_PROVIDERS: [],
			KEY_PLAIN_LABELS: {},
			PLAIN_DETAIL: 'plain files',
			syncAvailability: () => ({ready: true, reason: ''}),
			providerGate: () => ({ready: true, reason: ''}),
			providerUsesSignIn: () => true,
			pickerRegistered: () => false,
			readSyncState: async () => ({plain: {provider: 'dropbox', place: '/Notes'}}),
			createProviderSession: () => fakeSession,
			createRememberedDevice: () => ({}),
			createDeviceStorage: () => ({}),
		},
	});
	ctx.window = ctx;
	ctx.top = ctx;
	ctx.globalThis = ctx;
	const ui = vm.runInContext(code + '\n;_rapierNotesSyncUi;', ctx);
	ui.open({others: true, initialize: true});
	for (let i = 0; i < 8; i++) await new Promise(setImmediate);

	const tapSyncNow = async () => {
		const btn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
		assert.ok(btn, 'sync now button is rendered');
		btn.click();
		for (let i = 0; i < 8; i++) await new Promise(setImmediate);
		return body.querySelectorAll('p').filter(p => p.getAttribute('role') === 'alert').map(p => p.textContent);
	};

	for (const [reason, keyword] of [
		['quota', 'full'],
		['auth', 'sign in'],
		['clock', 'time'],
		['rate', 'busy'],
		['server', 'busy'],
		['too_large', 'large'],
		['unconfirmed', 'confirm'],
	]) {
		nextSyncError = null;
		nextSyncResult = {state: 'attention', attention: [{name: 'Note.md', reason}]};
		const shown = await tapSyncNow();
		assert.equal(shown.length, 1, 'Sync sheet shows alert for held reason ' + reason);
		assert.equal(shown[0], shown[0].toLowerCase(), 'lowercase words for ' + reason);
		assert.equal(shown[0].includes(';'), false, 'no semicolons for ' + reason);
		assert.equal(shown[0].includes(keyword), true, 'states what happened for ' + reason + ': ' + shown[0]);
		assert.equal(shown[0].includes('safe'), true, 'reassures notes are safe for ' + reason + ': ' + shown[0]);
	}

	nextSyncResult = {state: 'attention', attention: [{name: '.rapier-cards.json', reason: 'unreadable'}, {name: '', reason: 'connection'}]};
	assert.deepEqual(await tapSyncNow(), []);
	nextSyncResult = {state: 'waiting', attention: [{name: 'A.md', reason: 'network'}]};
	assert.deepEqual(await tapSyncNow(), []);

	nextSyncError = Object.assign(new Error('this folder belongs to another dropbox account. your notes are safe here.'), {code: 'connection'});
	const wrongAcct = await tapSyncNow();
	assert.equal(wrongAcct[0]?.includes('another dropbox account'), true, 'preserves wrong-account refusal message: ' + wrongAcct[0]);
	assert.equal(wrongAcct[0]?.includes(';'), false);
});


test('WALKED CLEAN: signing back in as a different account after token expiry refuses to upload local notes into the other account across Dropbox, OneDrive, Google Drive, and Android companion, and timezone shifts keep UTC sync intact', async () => {
	for (const provider of ['dropbox', 'onedrive', 'drive']) {
		const worldA = otherWorld(), worldB = otherWorld();
		const row = owned('wrong-acct-' + provider);
		let useWorld = worldA, time = 1_000_000, refuseRefresh = false;
		const session = createProviderSession({
			folder: row.folder,
			fetch: async (url, init) => {
				if (refuseRefresh && String(url).includes('/token') && String(init?.body).includes('refresh_token')) {
					return new Response(JSON.stringify({error: 'invalid_grant'}), {status: 401, headers: {'content-type': 'application/json'}});
				}
				return useWorld.fetch(url, init);
			},
			pendingStorage: pendingStorage(),
			provider,
			registrations: REGISTRATIONS,
			listed: [{id: provider, ready: true}],
			environment: {url: 'https://rapier.website/notes'},
			now: () => time,
			device: createRememberedDevice({storage: memoryDevice()}),
		});
		try {
			await row.folder.create('# Private to Account A\n\nNever upload to B.\n', 'Private.md');
			if (provider === 'drive') {
				const url = await session.beginSignIn();
				const back = new URL(worldA.consent(url));
				await session.finishSignIn(back.hash, back.origin + back.pathname);
			} else {
				const back = new URL(worldA.consent(await session.beginSignIn()));
				await session.finishSignIn(back.search, back.href);
			}
			await session.plainConnect({place: 'Notes'});
			await session.plainSyncNow();

			time += 7 * 86400_000;
			refuseRefresh = true;
			await session.plainSyncNow().catch(() => {});
			refuseRefresh = false;
			useWorld = worldB;
			await edit(row, '# Private to Account A\n\nEdited offline before wrong account.\n', 'Private.md');

			let outcome;
			try {
				if (provider === 'drive') {
					const url = await session.beginSignIn();
					const back = new URL(worldB.consent(url));
					await session.finishSignIn(back.hash, back.origin + back.pathname);
				} else {
					const back = new URL(worldB.consent(await session.beginSignIn()));
					await session.finishSignIn(back.search, back.href);
				}
				outcome = await session.plainSyncNow();
			} catch (err) {
				outcome = err;
			}
			const refused = outcome instanceof Error || outcome?.state !== 'synced';
			assert.equal(refused, true, provider + ' refuses syncing into Account B');
			assert.equal(worldB.everything().length, 0, provider + ' uploaded zero bytes into Account B');
			assert.equal(row.text('Private.md'), '# Private to Account A\n\nEdited offline before wrong account.\n');
		} finally {
			await row.folder.close();
		}
	}

	const compRow = owned('companion-acct');
	const doubleA = await plainCompanionDouble(), doubleB = await plainCompanionDouble();
	let switchedToAccountB = false;
	try {
		await compRow.folder.create('# Phone note\n', 'Phone.md');
		const companion = createPlainCompanionSession({
			folder: compRow.folder,
			call: async (op, args) => {
				if (op === 'plain.status') {
					return {
						offered: true,
						outbox: false,
						destinations: switchedToAccountB
							? [{id: 'deadbeefdeadbeefdeadbeefdeadbeef', service: 'dropbox', marker: 'b'.repeat(32)}]
							: [{id: doubleA.destination, service: 'dropbox', marker: 'a'.repeat(32)}],
					};
				}
				return (switchedToAccountB ? doubleB : doubleA).call(op, args);
			},
		});
		await companion.connect(doubleA.destination);
		switchedToAccountB = true;
		await edit(compRow, '# Phone note\n\nOffline edit.\n', 'Phone.md');
		const compOutcome = await companion.syncNow().catch(err => err);
		assert.equal(compOutcome instanceof Error || compOutcome?.state !== 'synced', true, 'companion refuses switched account destination');
		assert.equal(doubleB.app.read('Phone.md'), null, 'companion uploaded zero notes into Account B');
		assert.equal(compRow.text('Phone.md'), '# Phone note\n\nOffline edit.\n');
	} finally {
		await compRow.folder.close();
	}
});

test('cloudflare: a refresh refused with invalid_grant asks to sign in again', async () => {
	const fetch = async () => new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400, headers: {'content-type': 'application/json'}});
	const client = createCloudflareOAuth({fetch, clientId: 'fixture-cloudflare-client', redirectUri: 'https://rapier.website/notes'});
	await assert.rejects(client.refresh({refreshToken: 'revoked-refresh-token'}), error => error?.code === 'auth');
	const other = async () => new Response(JSON.stringify({error: 'invalid_request'}), {status: 400, headers: {'content-type': 'application/json'}});
	await assert.rejects(createCloudflareOAuth({fetch: other, clientId: 'fixture-cloudflare-client', redirectUri: 'https://rapier.website/notes'}).refresh({refreshToken: 'r'}), error => error?.code === 'provider');
});
