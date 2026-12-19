// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, edit} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';

const PNG_OLD = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 1, 1, 1);
const PNG_NEW = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 2, 2, 2, 2);
const OGG_OLD = Uint8Array.of(79, 103, 103, 83, 0, 2, 1, 1);
const OGG_NEW = Uint8Array.of(79, 103, 103, 83, 0, 2, 9, 9);

function withStat(dev) {
	dev.folder.store.stat ??= async key => dev.data.has(key) ? {size: dev.data.get(key).length} : null;
	return dev;
}

test('Finding 1: replacing a picture or recording under the same name through Saved files uploads the new bytes instead of reporting a false synced over stale storage', async t => {
	const world = otherWorld();
	const mkDav = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'ReplaceMedia/',
		authorizeEndpoint: async () => true,
	});
	const laptop = withStat(owned('f1-laptop'));
	const phone = withStat(owned('f1-phone'));
	t.after(async () => { await laptop.folder.close(); await phone.folder.close(); });

	const store1 = mkDav();
	await store1.destinationIdentity({create: true});
	await store1.connect();
	const s1 = createPlainSession({folder: laptop.folder, store: store1, provider: 'webdav', place: 'ReplaceMedia', device: 'laptop'});
	await s1.connect();

	await laptop.folder.createAttachment('diagram.png', PNG_OLD, {exact: true});
	await laptop.folder.createAudio('Field.md', '', OGG_OLD, 'take-1.ogg', {exact: true});
	await laptop.folder.create('# Field\n\n![Diagram](attachments/diagram.png)\n\n[Take](audio/take-1.ogg)\n', 'Field.md');
	assert.equal((await s1.syncNow()).state, 'synced');

	await edit(laptop, '# Field\n\n![Diagram](attachments/diagram.png)\n', 'Field.md');
	const picRev = await laptop.folder.reviewAttachmentDeletion('diagram.png');
	await laptop.folder.deleteAttachment(picRev, {confirmed: true});
	const recRev = await laptop.folder.reviewRecordingDeletion('take-1.ogg');
	await laptop.folder.deleteRecording(recRev, {confirmed: true});

	await laptop.folder.createAttachment('diagram.png', PNG_NEW, {exact: true});
	await laptop.folder.createAudio('Field.md', '', OGG_NEW, 'take-1.ogg', {exact: true});
	await edit(laptop, '# Field\n\n![Diagram](attachments/diagram.png)\n\n[Take](audio/take-1.ogg)\n', 'Field.md');

	const afterReplace = await s1.syncNow();
	assert.equal(afterReplace.state, 'synced');

	const store2 = mkDav();
	await store2.destinationIdentity();
	await store2.connect();
	const s2 = createPlainSession({folder: phone.folder, store: store2, provider: 'webdav', place: 'ReplaceMedia', device: 'phone'});
	await s2.connect();
	assert.equal((await s2.syncNow()).state, 'synced');
	assert.deepEqual(await phone.folder.store.read('attachments/diagram.png'), PNG_NEW);
	assert.deepEqual(await phone.folder.store.read('audio/take-1.ogg'), OGG_NEW);
});

test('Finding 2: deleting pictures and recordings forever in Saved files on one device removes them on the second device instead of resurrecting them back into storage', async t => {
	const world = otherWorld();
	const mkDav = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'DeleteMedia/',
		authorizeEndpoint: async () => true,
	});
	const phone = withStat(owned('f2-phone'));
	const laptop = withStat(owned('f2-laptop'));
	t.after(async () => { await phone.folder.close(); await laptop.folder.close(); });

	const storePhone = mkDav(), storeLaptop = mkDav();
	await storePhone.destinationIdentity({create: true});
	await storePhone.connect();
	const sPhone = createPlainSession({folder: phone.folder, store: storePhone, provider: 'webdav', place: 'DeleteMedia', device: 'phone'});
	await sPhone.connect();

	await phone.folder.createAttachment('photo.png', PNG_OLD, {exact: true});
	await phone.folder.createAttachment('old-scan.png', PNG_NEW, {exact: true});
	await phone.folder.createAudio('Trip.md', '', OGG_OLD, 'clip.ogg', {exact: true});
	await phone.folder.create('# Trip\n\n![Photo](attachments/photo.png)\n\n[Clip](audio/clip.ogg)\n', 'Trip.md');
	assert.equal((await sPhone.syncNow()).state, 'synced');

	await storeLaptop.destinationIdentity();
	await storeLaptop.connect();
	const sLaptop = createPlainSession({folder: laptop.folder, store: storeLaptop, provider: 'webdav', place: 'DeleteMedia', device: 'laptop'});
	await sLaptop.connect();
	assert.equal((await sLaptop.syncNow()).state, 'synced');

	await edit(laptop, '# Trip\n\nText only now.\n', 'Trip.md');
	for (const pic of ['photo.png', 'old-scan.png']) {
		const rev = await laptop.folder.reviewAttachmentDeletion(pic);
		await laptop.folder.deleteAttachment(rev, {confirmed: true});
	}
	const recRev = await laptop.folder.reviewRecordingDeletion('clip.ogg');
	await laptop.folder.deleteRecording(recRev, {confirmed: true});
	assert.equal((await sLaptop.syncNow()).state, 'synced');

	const phonePass1 = await sPhone.syncNow();
	assert.equal(phonePass1.state, 'synced');
	assert.equal(await phone.folder.store.read('attachments/photo.png'), null);
	assert.equal(await phone.folder.store.read('attachments/old-scan.png'), null);
	assert.equal(await phone.folder.store.read('audio/clip.ogg'), null);

	assert.equal((await sPhone.syncNow()).state, 'synced');
	assert.equal((await sLaptop.syncNow()).state, 'synced');
	assert.deepEqual(await laptop.folder.store.list('attachments'), []);
	assert.deepEqual(await laptop.folder.store.list('audio'), []);
});

test('Finding 3: WebDAV sync-collection REPORT accepts unquoted XML getetag values and ignores weak ETags in non-sync subfolders while keeping one idle poll request', async t => {
	const world = otherWorld();
	world.stores.webdav.set('/dav/UnquotedDav/.obsidian/workspace.json', {bytes: new Uint8Array([123, 125]), etag: 'W/"obs-1"', type: 'application/json'});
	let markerReads = 0;
	const customFetch = async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase();
		if (method === 'GET' && decodeURIComponent(url.pathname).endsWith('/.rapier-sync')) markerReads++;
		const res = await world.fetch(input, init);
		if ((method === 'REPORT' || method === 'PROPFIND') && res.status === 207) {
			const xmlText = await res.text();
			const unquoted = xmlText.replace(/<d:getetag>&quot;([^<&]+)&quot;<\/d:getetag>/g, '<d:getetag>$1</d:getetag>')
				.replace(/<d:getetag>"([^<&"]+)"<\/d:getetag>/g, '<d:getetag>$1</d:getetag>');
			return new Response(unquoted, {status: res.status, headers: res.headers});
		}
		return res;
	};

	const dev = withStat(owned('f3-webdav'));
	t.after(() => dev.folder.close());

	const store = createWebDAVPlainStore({
		fetch: customFetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'UnquotedDav/',
		authorizeEndpoint: async () => true,
	});
	await store.destinationIdentity({create: true});
	await store.connect();
	const session = createPlainSession({folder: dev.folder, store, provider: 'webdav', place: 'UnquotedDav', device: 'desk'});
	await session.connect();

	await dev.folder.create('# Nextcloud\n\nSynced over RFC 6578 REPORT.\n', 'Nextcloud.md');
	assert.equal((await session.syncNow()).state, 'synced');

	const markerReadsBeforeIdle = markerReads;
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(markerReads, markerReadsBeforeIdle, 'idle WebDAV poll must not re-read .rapier-sync due to unquoted XML getetag mismatch');
});

test('Nextcloud: a files endpoint that answers sync-collection REPORT with 415 is read by its ordinary listing, and the note arrives', async t => {
	const world = otherWorld();
	let reports = 0;
	const customFetch = async (input, init = {}) => {
		if ((init.method || 'GET').toUpperCase() === 'REPORT') { reports++; return new Response('<?xml version="1.0" encoding="utf-8"?><d:error xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns"><s:exception>Sabre\\DAV\\Exception\\ReportNotSupported</s:exception><s:message>The {DAV:}sync-collection REPORT is not supported on this url.</s:message></d:error>', {status: 415, headers: {'content-type': 'application/xml; charset=utf-8'}}); }
		return world.fetch(input, init);
	};
	const dev = withStat(owned('nextcloud-415'));
	t.after(() => dev.folder.close());
	const store = createWebDAVPlainStore({fetch: customFetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'NoReport/', authorizeEndpoint: async () => true});
	await store.destinationIdentity({create: true});
	await store.connect();
	const session = createPlainSession({folder: dev.folder, store, provider: 'webdav', place: 'NoReport', device: 'desk'});
	await session.connect();
	await dev.folder.create('# On Nextcloud\n\nRead by its listing.\n', 'On Nextcloud.md');
	assert.equal((await session.syncNow()).state, 'synced');
	assert.ok(reports > 0, 'the REPORT was asked first');
	assert.ok([...world.stores.webdav.keys()].some(key => key.startsWith('/dav/NoReport/') && key.endsWith('.md')), 'the note reached the server');
});

test('Nextcloud: a server whose ETag survives a write in the same second is refused, even when the first checks straddle seconds', async t => {
	const world = otherWorld();
	const times = [0.95, 1.95, 2.95, 3.30, 3.60, 3.90, 4.20, 4.50, 4.80, 5.10], probes = new Map();
	let tick = 0;
	const answer = (status, headers = {}, body = null) => new Response(body, {status, headers});
	const customFetch = async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase(), path = decodeURIComponent(url.pathname);
		if (!path.includes('.rapier-plain-check-')) return world.fetch(input, init);
		const headers = new Headers(init.headers || {}), file = probes.get(path), match = headers.get('if-match');
		if (method === 'GET' || method === 'HEAD') return file ? answer(200, {etag: file.etag, 'last-modified': new Date(file.second * 1000).toUTCString(), 'content-length': String(file.bytes.length)}, method === 'GET' ? file.bytes : null) : answer(404);
		if ((headers.get('if-none-match') === '*' && file) || (match && (!file || match !== file.etag))) return answer(412);
		if (method === 'DELETE') { if (!file) return answer(404); probes.delete(path); return answer(204); }
		const second = Math.floor(times[Math.min(tick++, times.length - 1)]);
		const bytes = new Uint8Array(init.body ? await new Response(init.body).arrayBuffer() : new ArrayBuffer(0));
		const etag = file && file.second === second ? file.etag : '"' + crypto.randomUUID().replace(/-/g, '') + '"';
		probes.set(path, {bytes, etag, second});
		return answer(file ? 204 : 201, {etag});
	};
	const dev = withStat(owned('nextcloud-same-second'));
	t.after(() => dev.folder.close());
	const store = createWebDAVPlainStore({fetch: customFetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'SameSecond/', authorizeEndpoint: async () => true});
	const refusal = await (async () => {
		await store.destinationIdentity({create: true});
		await store.connect();
		const session = createPlainSession({folder: dev.folder, store, provider: 'webdav', place: 'SameSecond', device: 'desk'});
		await session.connect();
		await dev.folder.create('# Same second\n\nNever written to a server that cannot refuse it.\n', 'Same second.md');
		return session.syncNow();
	})().then(result => result, error => ({refused: error}));
	assert.notEqual(refusal?.state, 'synced', 'the probe refuses a server whose ETag survives a same-second write');
	assert.match(JSON.stringify({code: refusal?.refused?.code, message: refusal?.refused?.message, state: refusal}), /conditional/);
	assert.ok(![...world.stores.webdav.keys()].some(key => key.startsWith('/dav/SameSecond/') && key.endsWith('.md')), 'no note was written');
});

function slowNextcloud(world, {honorsPin = true} = {}) {
	const probes = new Map();
	let clock = 1000;
	const answer = (status, headers = {}, body = null) => new Response(body, {status, headers});
	return async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase(), path = decodeURIComponent(url.pathname);
		if (!path.includes('.rapier-plain-check-')) return world.fetch(input, init);
		clock += 1.2;
		const headers = new Headers(init.headers || {}), file = probes.get(path), match = headers.get('if-match');
		if (method === 'PROPFIND') {
			if (!file) return answer(404);
			const asked = String(init.body || ''), oc = asked.includes('http://owncloud.org/ns') && /fileid/.test(asked);
			return answer(207, {'content-type': 'application/xml; charset=utf-8'}, `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"${oc ? ' xmlns:oc="http://owncloud.org/ns"' : ''}><d:response><d:href>${url.pathname}</d:href><d:propstat><d:prop><d:getetag>${file.etag}</d:getetag>${oc ? '<oc:fileid>4242</oc:fileid>' : ''}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
		}
		if (method === 'GET' || method === 'HEAD') return file ? answer(200, {etag: file.etag, 'last-modified': new Date(file.second * 1000).toUTCString(), 'content-length': String(file.bytes.length)}, method === 'GET' ? file.bytes : null) : answer(404);
		if ((headers.get('if-none-match') === '*' && file) || (match && (!file || match !== file.etag))) return answer(412);
		if (method === 'DELETE') { if (!file) return answer(404); probes.delete(path); return answer(204); }
		const pinned = honorsPin ? Number(headers.get('x-oc-mtime')) : NaN, second = Number.isInteger(pinned) && pinned > 0 ? pinned : Math.floor(clock);
		const bytes = new Uint8Array(init.body ? await new Response(init.body).arrayBuffer() : new ArrayBuffer(0));
		const etag = file && file.second === second ? file.etag : '"' + crypto.randomUUID().replace(/-/g, '') + '"';
		probes.set(path, {bytes, etag, second});
		return answer(file ? 204 : 201, {etag});
	};
}

for (const [name, honorsPin] of [['whose ETag survives a write that pins its time', true], ['behind a proxy that strips X-OC-Mtime', false]]) {
	test(`Nextcloud: a server ${name} is refused, even over a link too slow for two writes in one second`, async t => {
		const world = otherWorld(), place = honorsPin ? 'SlowLink' : 'Stripped';
		const dev = withStat(owned('nextcloud-' + place));
		t.after(() => dev.folder.close());
		const store = createWebDAVPlainStore({fetch: slowNextcloud(world, {honorsPin}), ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + place + '/', authorizeEndpoint: async () => true});
		const refusal = await (async () => {
			await store.destinationIdentity({create: true});
			await store.connect();
			const session = createPlainSession({folder: dev.folder, store, provider: 'webdav', place, device: 'desk'});
			await session.connect();
			await dev.folder.create('# Slow link\n\nNever written to a server that cannot refuse it.\n', 'Slow link.md');
			return session.syncNow();
		})().then(result => result, error => ({refused: error}));
		assert.notEqual(refusal?.state, 'synced', 'the probe refuses Nextcloud over a slow link');
		assert.match(JSON.stringify({code: refusal?.refused?.code, message: refusal?.refused?.message, state: refusal}), /conditional/);
		assert.ok(![...world.stores.webdav.keys()].some(key => key.startsWith('/dav/' + place + '/') && key.endsWith('.md')), 'no note was written');
	});
}

test('a WebDAV server that is not Nextcloud or ownCloud is never sent X-OC-Mtime, so its CORS need not allow it (only a Nextcloud must), and the note arrives', async t => {
	const world = otherWorld();
	let pinned = 0;
	const customFetch = async (input, init = {}) => {
		if (new Headers(init.headers || {}).has('x-oc-mtime')) pinned++;
		return world.fetch(input, init);
	};
	const dev = withStat(owned('webdav-no-pin'));
	t.after(() => dev.folder.close());
	const store = createWebDAVPlainStore({fetch: customFetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Plain/', authorizeEndpoint: async () => true});
	await store.destinationIdentity({create: true});
	await store.connect();
	const session = createPlainSession({folder: dev.folder, store, provider: 'webdav', place: 'Plain', device: 'desk'});
	await session.connect();
	await dev.folder.create('# Plain\n\nOn a sound server.\n', 'Plain.md');
	assert.equal((await session.syncNow()).state, 'synced');
	assert.equal(pinned, 0, 'no request carried X-OC-Mtime');
	assert.ok([...world.stores.webdav.keys()].some(key => key.startsWith('/dav/Plain/') && key.endsWith('.md')), 'the note reached the server');
});

test('Finding 4: Android CloudflareSetup.ownedWorkerVersion refuses logpush, tail_consumers and observability settings before mutating the public route', async () => {
	const {readFileSync} = await import('node:fs');
	const kt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt', import.meta.url), 'utf8');
	const start = kt.indexOf('private fun ownedWorkerVersion(');
	const end = kt.indexOf('private fun multipart(', start);
	assert.ok(start > 0 && end > start, 'ownedWorkerVersion must exist in CloudflareSetup.kt');
	const fnBody = kt.slice(start, end);
	for (const token of ['"logpush"', '"tail_consumers"', '"observability"', '"logs"']) {
		assert.ok(fnBody.includes(token), 'CloudflareSetup.ownedWorkerVersion must reject ' + token + ' before treating a Worker as owned');
	}
});

test('Finding 5: Android GitHub, WebDAV REPORT and S3 plain stores skip non-sync subdirectories before enforcing single-area file admission', async () => {
	const {readFileSync} = await import('node:fs');
	const ghKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/GitHubPlainStore.kt', import.meta.url), 'utf8');
	const storesKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainStores.kt', import.meta.url), 'utf8');

	const snapStart = ghKt.indexOf('private fun snapshotTree(');
	const snapEnd = ghKt.indexOf('private fun raw(', snapStart);
	const snapBody = ghKt.slice(snapStart, snapEnd);
	assert.ok(snapBody.includes('setOf("attachments", "audio")'), 'GitHubPlainStore.snapshotTree must skip subdirectories outside attachments and audio');

	const davStart = storesKt.indexOf('class WebDavPlainStore(');
	const s3Start = storesKt.indexOf('class S3PlainStore(', davStart);
	const oneDriveStart = storesKt.indexOf('class OneDrivePlainStore(', s3Start);
	const davBody = storesKt.slice(davStart, s3Start);
	const s3Body = storesKt.slice(s3Start, oneDriveStart);

	assert.ok(davBody.includes('inSyncArea('), 'WebDavPlainStore.refresh must scope file ETag and name checks to notes, attachments and audio');
	assert.ok(s3Body.includes('setOf("attachments", "audio")'), 'S3PlainStore.refresh must skip subdirectories outside attachments and audio');
});
