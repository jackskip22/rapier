// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';

const te = new TextEncoder();
const ALLOWED_FILE_HOSTS = new Set([
	'fixture.files.1drv.com',
	'public.bn.files.1drv.com',
	'contoso.sharepoint.com',
	'my.microsoftpersonalcontent.com',
]);

function makeFolder(id) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async key => data.get(key)?.slice() ?? null,
		list: async (prefix = '') => [...data.keys()]
			.filter(name => prefix ? name.startsWith(prefix + '/') && !name.slice(prefix.length + 1).includes('/') : !name.includes('/'))
			.map(name => prefix ? name.slice(prefix.length + 1) : name),
		write: async (key, bytes) => { data.set(key, bytes.slice()); },
		remove: async key => { data.delete(key); },
	};
	return {folder: createFolder({store, shared: false, namespace: () => id}), data};
}

function makeTempauthWorld({omitRefreshToken = false} = {}) {
	const state = {
		tempauthRetired: false,
		rejectFileBearer: false,
		rejectRefresh: false,
		downloadUrlTransform: url => url,
		uploadUrlTransform: url => url,
		failOnce503OnFileHost: false,
		mutateDuringDownload: null,
		fileCalls: [],
		foreignCalls: [],
		liveTokens: new Set(),
	};
	const base = otherWorld({onedriveUploadHost: 'fixture.files.1drv.com'});

	async function fetch(input, init = {}) {
		const raw = String(input), url = new URL(raw), headers = new Headers(init.headers);
		const auth = headers.get('authorization');

		if (ALLOWED_FILE_HOSTS.has(url.hostname)) {
			state.fileCalls.push({href: url.href, host: url.hostname, method: (init.method || 'GET').toUpperCase(), auth});
			if (state.mutateDuringDownload) {
				const fn = state.mutateDuringDownload;
				state.mutateDuringDownload = null;
				fn(base);
			}
			if (state.tempauthRetired) {
				if (!auth) return new Response(JSON.stringify({error: {code: 'unauthenticated'}}), {status: 401, headers: {'content-type': 'application/json'}});
				const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
				if (state.rejectFileBearer || !state.liveTokens.has(bearer)) {
					return new Response(JSON.stringify({error: {code: 'invalidAuthenticationToken'}}), {status: 401, headers: {'content-type': 'application/json'}});
				}
			} else if (auth) {
				return new Response('unexpected bearer while tempauth active', {status: 400});
			}
			if (state.failOnce503OnFileHost) {
				state.failOnce503OnFileHost = false;
				return new Response('transient', {status: 503, headers: {'retry-after': '0'}});
			}
			const rewritten = new URL(url.href);
			rewritten.hostname = 'fixture.files.1drv.com';
			const strippedHeaders = new Headers(headers);
			strippedHeaders.delete('authorization');
			return base.fetch(rewritten.href, {...init, headers: strippedHeaders});
		}

		if (url.origin !== 'https://graph.microsoft.com' && url.origin !== 'https://login.microsoftonline.com') {
			state.foreignCalls.push({href: url.href, auth});
			return new Response('foreign host reached', {status: 200});
		}

		if (url.origin === 'https://login.microsoftonline.com' && state.rejectRefresh && typeof init.body === 'string' && init.body.includes('grant_type=refresh_token')) {
			return new Response(JSON.stringify({error: 'invalid_grant'}), {status: 400, headers: {'content-type': 'application/json'}});
		}

		const response = await base.fetch(input, init);
		if (url.origin === 'https://login.microsoftonline.com' && response.status === 200) {
			const body = await response.json();
			if (body?.access_token) state.liveTokens.add(body.access_token);
			if (omitRefreshToken) delete body.refresh_token;
			return Response.json(body);
		}
		if (url.origin === 'https://graph.microsoft.com' && (response.status === 200 || response.status === 201)) {
			const text = await response.text();
			if (!text) return new Response(null, {status: response.status, headers: response.headers});
			const json = JSON.parse(text);
			const patchRow = row => {
				if (row?.parentReference) row.parentReference.driveId = 'fixture-drive';
				if (row && typeof row['@microsoft.graph.downloadUrl'] === 'string') {
					row['@microsoft.graph.downloadUrl'] = state.downloadUrlTransform(row['@microsoft.graph.downloadUrl']);
				}
			};
			if (Array.isArray(json?.value)) json.value.forEach(patchRow);
			else patchRow(json);
			if (typeof json?.['@odata.deltaLink'] === 'string') {
				json['@odata.deltaLink'] = json['@odata.deltaLink'].replace('/me/drive<local-path>?', '/me/drive/delta?');
			}
			if (typeof json?.uploadUrl === 'string') json.uploadUrl = state.uploadUrlTransform(json.uploadUrl);
			return new Response(JSON.stringify(json), {status: response.status, headers: response.headers});
		}
		return response;
	}

	return {base, state, fetch};
}

async function directStore(world) {
	const reg = REGISTRATIONS.onedrive;
	const began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.base.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({
		code: back.searchParams.get('code'),
		verifier: began.verifier,
	});
	const store = createOneDrivePlainStore({fetch: world.fetch, wait: async () => {}, token, folder: 'Notes'});
	await store.destinationIdentity({create: true});
	await store.connect();
	return {store, token};
}

async function sessionFixture(world, id) {
	const local = makeFolder(id);
	const data = new Map();
	const pendingStorage = {getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k)};
	const session = createProviderSession({
		folder: local.folder,
		provider: 'onedrive',
		mode: 'provider',
		fetch: world.fetch,
		pendingStorage,
		environment: {url: 'https://rapier.website/notes'},
		registrations: REGISTRATIONS,
		listed: [{id: 'onedrive', ready: true}],
	});
	const url = await session.beginSignIn();
	const cb = new URL(world.base.consent(url));
	await session.finishSignIn(cb.search, cb.href);
	return {local, session};
}

test('web download GET goes bare first, retries 401 once with Bearer across allowed hosts, and keeps read-again and 5xx retry', async () => {
	const world = makeTempauthWorld();
	const {store, token} = await directStore(world);
	const payload = te.encode('# Hello\n\ntempauth download words\n');
	await store.put('Hello.md', payload, {ifAbsent: true});

	world.state.fileCalls.length = 0;
	const bareRead = await store.get('Hello.md');
	assert.deepEqual(bareRead.bytes, payload);
	assert.equal(world.state.fileCalls.length, 1);
	assert.equal(world.state.fileCalls[0].auth, null);

	world.state.tempauthRetired = true;
	for (const host of ['fixture.files.1drv.com', 'public.bn.files.1drv.com', 'contoso.sharepoint.com', 'my.microsoftpersonalcontent.com']) {
		world.state.downloadUrlTransform = raw => { const u = new URL(raw); u.hostname = host; return u.href; };
		world.state.fileCalls.length = 0;
		const got = await store.get('Hello.md');
		assert.deepEqual(got.bytes, payload);
		assert.equal(world.state.fileCalls.length, 2, 'expected bare then bearer GET on ' + host);
		assert.equal(world.state.fileCalls[0].host, host);
		assert.equal(world.state.fileCalls[0].auth, null);
		assert.equal(world.state.fileCalls[1].host, host);
		assert.equal(world.state.fileCalls[1].auth, 'Bearer ' + token.accessToken);
		assert.ok(world.state.fileCalls.every(c => !c.href.includes(token.accessToken)));
	}

	world.state.failOnce503OnFileHost = true;
	assert.deepEqual((await store.get('Hello.md')).bytes, payload);
	world.state.mutateDuringDownload = base => {
		const row = [...base.stores.onedrive.values()].find(r => r.name === 'Hello.md');
		row.tag = 'changed-during-read';
	};
	await assert.rejects(store.get('Hello.md'), {code: 'busy'});

	const peer = await sessionFixture(world, 'web-session-pull');
	try {
		await peer.session.plainConnect({place: 'Notes'});
		const snap = await peer.local.folder.read({bodies: ['Hello.md']});
		assert.deepEqual(snap.bodies.get('Hello.md'), payload);
	} finally {
		await peer.local.folder.close();
	}
});

test('web upload-session PUT goes bare first and retries 401 once with Bearer including resume probe GET', async () => {
	const world = makeTempauthWorld();
	const {store, token} = await directStore(world);
	const audio = store.area('audio');

	const fiveMiB = new Uint8Array(5 * 1024 * 1024);
	fiveMiB[0] = 11; fiveMiB[fiveMiB.length - 1] = 22;
	world.state.fileCalls.length = 0;
	await audio.put('bare.m4a', fiveMiB, {ifAbsent: true});
	assert.equal(world.state.fileCalls.length, 1);
	assert.equal(world.state.fileCalls[0].method, 'PUT');
	assert.equal(world.state.fileCalls[0].auth, null);

	world.state.tempauthRetired = true;
	world.state.uploadUrlTransform = raw => { const u = new URL(raw); u.hostname = 'contoso.sharepoint.com'; return u.href; };
	world.state.downloadUrlTransform = raw => { const u = new URL(raw); u.hostname = 'my.microsoftpersonalcontent.com'; return u.href; };
	const nineMiB = new Uint8Array(9 * 1024 * 1024 + 19);
	for (let i = 0; i < nineMiB.length; i += 4093) nineMiB[i] = (i * 17) & 0xff;
	world.state.fileCalls.length = 0;
	world.state.failOnce503OnFileHost = true;
	const written = await audio.put('authed.m4a', nineMiB, {ifAbsent: true});
	assert.ok(written.rev);

	assert.ok(world.state.fileCalls.length >= 6);
	for (let i = 0; i < world.state.fileCalls.length; i += 2) {
		assert.equal(world.state.fileCalls[i].auth, null);
		assert.equal(world.state.fileCalls[i + 1].auth, 'Bearer ' + token.accessToken);
		assert.equal(world.state.fileCalls[i + 1].method, world.state.fileCalls[i].method);
		assert.ok(!world.state.fileCalls[i + 1].href.includes(token.accessToken));
	}
	assert.ok(world.state.fileCalls.some(c => c.method === 'GET' && c.host === 'contoso.sharepoint.com'), 'resume progress GET also retried 401 with Bearer');

	const back = await audio.get('authed.m4a');
	assert.deepEqual(back.bytes, nineMiB);
});

test('web second 401 on download GET or upload-session PUT enters sign-in-again path without leaking token', async () => {
	const world = makeTempauthWorld();
	const {store, token} = await directStore(world);
	await store.put('Doc.md', te.encode('hello\n'), {ifAbsent: true});

	world.state.tempauthRetired = true;
	world.state.rejectFileBearer = true;

	world.state.fileCalls.length = 0;
	await assert.rejects(store.get('Doc.md'), err => {
		assert.equal(err.code, 'auth');
		assert.ok(!String(err.message).includes(token.accessToken));
		return true;
	});
	assert.equal(world.state.fileCalls.length, 2);
	assert.equal(world.state.fileCalls[0].auth, null);
	assert.equal(world.state.fileCalls[1].auth, 'Bearer ' + token.accessToken);

	world.state.fileCalls.length = 0;
	const big = new Uint8Array(5 * 1024 * 1024);
	await assert.rejects(store.area('audio').put('fail.m4a', big, {ifAbsent: true}), err => {
		assert.equal(err.code, 'auth');
		assert.ok(!String(err.message).includes(token.accessToken));
		return true;
	});
	assert.equal(world.state.fileCalls.length, 2);
	assert.equal(world.state.fileCalls[0].auth, null);
	assert.equal(world.state.fileCalls[1].auth, 'Bearer ' + token.accessToken);

	const sessionWorld = makeTempauthWorld({omitRefreshToken: true});
	const s2 = await sessionFixture(sessionWorld, 'web-session-reauth');
	try {
		await s2.local.folder.create('local note\n', 'Local.md');
		await s2.session.plainConnect({place: 'Notes'});
		assert.equal(s2.session.status().authorized, true);

		const notesFolder = [...sessionWorld.base.stores.onedrive.values()].find(r => r.folder && r.name === 'Notes');
		sessionWorld.base.stores.onedrive.set('remote-doc', {
			id: 'remote-doc', name: 'Remote.md', parent: notesFolder.id, bytes: te.encode('remote words\n'),
		});
		sessionWorld.state.tempauthRetired = true;
		sessionWorld.state.rejectFileBearer = true;
		sessionWorld.state.fileCalls.length = 0;

		let caught = null, result = null;
		try { result = await s2.session.plainSyncNow(); } catch (err) { caught = err; }
		assert.equal(sessionWorld.state.fileCalls.length, 2);
		assert.equal(sessionWorld.state.fileCalls[0].auth, null);
		assert.match(sessionWorld.state.fileCalls[1].auth || '', /^Bearer /);
		assert.equal(s2.session.status().authorized, false, 'second 401 marks session unauthorized for sign-in again');
		assert.ok(caught?.code === 'auth' || result?.attention?.some(r => r?.reason === 'auth'));
	} finally {
		await s2.local.folder.close();
	}
});

test('web bearer token never reaches another host or non-HTTPS, custom port, userinfo or fragment URL', async () => {
	const world = makeTempauthWorld();
	world.state.tempauthRetired = true;
	const {store, token} = await directStore(world);
	const body = te.encode('safe\n');
	await store.put('Safe.md', body, {ifAbsent: true});

	world.state.downloadUrlTransform = raw => { const u = new URL(raw); u.hostname = 'contoso.sharepoint.com'; return u.href; };
	assert.deepEqual((await store.get('Safe.md')).bytes, body);

	const disallowed = [
		'https://evil.example/download/1',
		'https://files.1drv.com.evil.example/download/1',
		'https://sharepoint.com.evil.example/download/1',
		'https://microsoftpersonalcontent.com.evil.example/download/1',
		'https://.files.1drv.com/download/1',
		'https://a..files.1drv.com/download/1',
		'https://sub.contoso.sharepoint.com/download/1',
		'https://sub.my.microsoftpersonalcontent.com/download/1',
		'http://fixture.files.1drv.com/download/1',
		'https://fixture.files.1drv.com:8443/download/1',
		'https://user:pass@fixture.files.1drv.com/download/1',
		'https://fixture.files.1drv.com/download/1#frag',
	];

	const big = new Uint8Array(5 * 1024 * 1024);
	for (const bad of disallowed) {
		world.state.fileCalls.length = 0;
		world.state.foreignCalls.length = 0;
		world.state.downloadUrlTransform = () => bad;
		await assert.rejects(store.get('Safe.md'), {code: 'authority'}, 'download must reject ' + bad);
		assert.equal(world.state.fileCalls.length, 0);
		assert.equal(world.state.foreignCalls.length, 0);

		world.state.uploadUrlTransform = () => bad;
		await assert.rejects(store.area('audio').put('bad-' + Math.random().toString(36).slice(2, 8) + '.m4a', big, {ifAbsent: true}), {code: 'authority'}, 'upload session must reject ' + bad);
		assert.equal(world.state.fileCalls.length, 0);
		assert.equal(world.state.foreignCalls.length, 0);
	}
	assert.ok(!JSON.stringify(world.state.foreignCalls).includes(token.accessToken));
});
