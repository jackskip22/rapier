// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createGraphFake} from './witnesses/_graph-personal-fake.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';

const te = new TextEncoder();

async function readBack(fake, wrapFetch = fn => fn) {
	const seen = [];
	const fetch = wrapFetch(async (input, init = {}) => {
		const url = new URL(String(input));
		if (url.hostname !== 'graph.microsoft.com') seen.push({host: url.hostname, bearer: new Headers(init.headers).has('authorization')});
		return fake.fetch(input, init);
	});
	const token = {provider: 'onedrive', tokenType: 'Bearer', accessToken: 'fake-access-1'};
	const store = createOneDrivePlainStore({fetch, wait: async () => {}, token, folder: 'Notes'});
	await store.destinationIdentity({create: true}); await store.connect();
	await store.put('note.md', te.encode('# kept words'), {ifAbsent: true});
	const got = await store.get('note.md');
	return {text: new TextDecoder().decode(got.bytes), seen};
}

function browserRedirectFetch(baseFetch, {hostCheck = null} = {}) {
	return async (input, init = {}) => {
		const response = await baseFetch(input, init);
		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get('location');
			if (init.redirect === 'manual') {
				return Object.freeze({status: 0, type: 'opaqueredirect', redirected: false, url: '', headers: new Headers(), body: null});
			}
			if (init.redirect === 'follow' && location) {
				if (hostCheck) hostCheck(location);
				const nextHeaders = new Headers(init.headers);
				if (new URL(location).origin !== new URL(String(input)).origin) nextHeaders.delete('authorization');
				const final = await baseFetch(location, {...init, headers: nextHeaders, redirect: 'follow'});
				const bytes = new Uint8Array(await final.arrayBuffer());
				const wrapped = new Response(bytes, {status: final.status, headers: final.headers});
				Object.defineProperty(wrapped, 'url', {value: location});
				Object.defineProperty(wrapped, 'redirected', {value: true});
				return wrapped;
			}
		}
		return response;
	};
}

test('today: a pre-authenticated download goes without the bearer and omits $select on read()', async () => {
	const fake = createGraphFake({});
	const {text, seen} = await readBack(fake);
	assert.equal(text, '# kept words');
	assert.ok(seen.length > 0 && seen.every(row => row.host === 'my.microsoftpersonalcontent.com' && !row.bearer), JSON.stringify(seen));
	const noteReads = fake.log.filter(line => /^GET \/v1\.0\/me\/drive\/items\/[^/]+:\/note\.md(?:\?|$)/.test(line));
	assert.ok(noteReads.some(line => !line.includes('$select=')), 'expected a read() GET without $select: ' + JSON.stringify(noteReads));
});

test('personal or direct-endpoint shape: @content.downloadUrl works without falling back', async () => {
	const fake = createGraphFake({downloadUrlKey: '@content.downloadUrl'});
	const {text, seen} = await readBack(fake);
	assert.equal(text, '# kept words');
	assert.ok(seen.length > 0 && seen.every(row => row.host === 'my.microsoftpersonalcontent.com' && !row.bearer));
	assert.equal(fake.log.some(line => /^GET .+\/content(?:\?|$)/.test(line)), false, 'no GET /content fallback needed when @content.downloadUrl is present');
});

test('personal account without downloadUrl property falls back to /items/{id}/content (302 manual redirect, bare and tempauth-retired)', async () => {
	for (const tempauthRetired of [false, true]) {
		const fake = createGraphFake({downloadUrlKey: null, tempauthRetired});
		const {text, seen} = await readBack(fake);
		assert.equal(text, '# kept words');
		assert.ok(fake.log.some(line => /^GET \/v1\.0\/me\/drive\/items\/[^/]+\/content$/.test(line)), 'expected /items/{id}/content fallback');
		assert.ok(seen.every(row => row.host === 'my.microsoftpersonalcontent.com'));
		if (!tempauthRetired) assert.ok(seen.every(row => !row.bearer));
		else assert.ok(seen.some(row => row.bearer));
	}
});

test('browser fetch on /items/{id}/content follows opaque 302 safely (bare and post-tempauth 401 retry) and keeps session authorized', async () => {
	for (const tempauthRetired of [false, true]) {
		const fake = createGraphFake({downloadUrlKey: null, tempauthRetired});
		const {text, seen} = await readBack(fake, fn => browserRedirectFetch(fn));
		assert.equal(text, '# kept words');
		assert.ok(fake.log.some(line => /^GET \/v1\.0\/me\/drive\/items\/[^/]+\/content$/.test(line)));
		assert.ok(seen.every(row => row.host === 'my.microsoftpersonalcontent.com'));
		if (tempauthRetired) assert.ok(seen.some(row => row.bearer), 'post-tempauth 401 on followed host retried with Bearer');
	}

	const fake = createGraphFake({downloadUrlKey: null, tempauthRetired: true});
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const memStore = {
		read: async k => data.get(k)?.slice() ?? null,
		list: async (p = '') => [...data.keys()].filter(n => p ? n.startsWith(p + '/') && !n.slice(p.length + 1).includes('/') : !n.includes('/')).map(n => p ? n.slice(p.length + 1) : n),
		write: async (k, b) => { data.set(k, b.slice()); },
		remove: async k => { data.delete(k); },
	};
	const folder = createFolder({store: memStore, shared: false, namespace: () => 'od-content-browser'});
	try {
		await folder.create('# browser fallback\n', 'Fallback.md');
		const pending = new Map();
		const session = createProviderSession({
			folder, provider: 'onedrive', mode: 'provider',
			fetch: browserRedirectFetch(fake.fetch),
			pendingStorage: {getItem: k => pending.get(k) ?? null, setItem: (k, v) => pending.set(k, v), removeItem: k => pending.delete(k)},
			environment: {url: 'https://rapier.website/notes'},
			registrations: REGISTRATIONS,
			listed: [{id: 'onedrive', ready: true}],
		});
		const authUrl = await session.beginSignIn();
		const consent = await fake.fetch(authUrl, {redirect: 'manual'});
		const cb = new URL(consent.headers.get('location'));
		await session.finishSignIn(cb.search, cb.href);
		const run = await session.plainConnect({place: 'Notes'});
		assert.equal(run.state, 'synced');
		assert.equal(session.status().authorized, true, 'session stays authorized after /content 302 + 401 Bearer retry');
		assert.ok(fake.files('Notes').some(f => f.name === 'Fallback.md' && f.text.includes('browser fallback')));
	} finally {
		await folder.close();
	}
});

test('work/school shape works with and without @microsoft.graph.downloadUrl on SharePoint', async () => {
	for (const downloadUrlKey of ['@microsoft.graph.downloadUrl', null]) {
		const fake = createGraphFake({quoted: true, download: 'contoso.sharepoint.com', deltaLinks: 'drives', downloadUrlKey});
		const {text, seen} = await readBack(fake);
		assert.equal(text, '# kept words');
		assert.ok(seen.every(row => row.host === 'contoso.sharepoint.com'));
	}
});

test('after tempauth retires: the download host answers 401, and the store asks once more with the Graph bearer', async () => {
	const {text, seen} = await readBack(createGraphFake({tempauthRetired: true}));
	assert.equal(text, '# kept words');
	assert.ok(seen.some(row => row.bearer), JSON.stringify(seen));
	seen.forEach((row, at) => { if (row.bearer) assert.ok(at > 0 && !seen[at - 1].bearer && seen[at - 1].host === row.host, JSON.stringify(seen)); });
	assert.ok(seen.every(row => row.host === 'my.microsoftpersonalcontent.com'), JSON.stringify(seen));
});

test('a download host outside Microsoft never gets the bearer: refused in metadata and in /items/{id}/content redirects', async () => {
	for (const downloadUrlKey of ['@microsoft.graph.downloadUrl', null]) {
		const fake = createGraphFake({download: 'downloads.evil.example', tempauthRetired: true, downloadUrlKey});
		const sent = [];
		const fetch = async (input, init = {}) => { const url = new URL(String(input)); if (url.hostname !== 'graph.microsoft.com') sent.push(url.hostname); return fake.fetch(input, init); };
		const token = {provider: 'onedrive', tokenType: 'Bearer', accessToken: 'fake-access-1'};
		const store = createOneDrivePlainStore({fetch, wait: async () => {}, token, folder: 'Notes'});
		await assert.rejects((async () => {
			await store.destinationIdentity({create: true}); await store.connect();
			await store.put('note.md', te.encode('# kept words'), {ifAbsent: true});
			await store.get('note.md');
		})(), {code: 'authority'});
		assert.deepEqual(sent, []);
	}
	const fake = createGraphFake({download: 'downloads.evil.example', downloadUrlKey: null});
	const token = {provider: 'onedrive', tokenType: 'Bearer', accessToken: 'fake-access-1'};
	const store = createOneDrivePlainStore({fetch: browserRedirectFetch(fake.fetch), wait: async () => {}, token, folder: 'Notes'});
	await assert.rejects((async () => {
		await store.destinationIdentity({create: true}); await store.connect();
		await store.put('note.md', te.encode('# kept words'), {ifAbsent: true});
		await store.get('note.md');
	})(), {code: 'authority'});
});
