// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
if (typeof globalThis.gc !== 'function') {
	v8.setFlagsFromString('--expose-gc');
	globalThis.gc = vm.runInNewContext('gc');
}
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {otherWorld, REGISTRATIONS, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {owned, edit, metadata} from './witnesses/_notes-rig.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createCloudflarePlainStore} from '../notes/plain-cloudflare.mjs';
import {createCompanionPlainStore} from '../notes/plain-companion.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex, orderAfter} from '../notes/model.mjs';
import {freshCanonical, emptyManifest, appendCanonical, recordVersion} from '../notes/history.mjs';

const te = new TextEncoder(), td = new TextDecoder();
const sha256Hex = bytes => createHash('sha256').update(bytes).digest('hex');

test('a second device whose tab closes halfway through writing pulled notes adopts peer edits and card changes on reopen without false conflict', async t => {
	const world = otherWorld();
	const mkDav = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'JoinPause/',
		authorizeEndpoint: async () => true,
	});
	const dev1 = owned('join-pause-dev1');
	const dev2 = owned('join-pause-dev2');
	t.after(async () => { await dev1.folder.close(); await dev2.folder.close(); });

	for (let i = 1; i <= 6; i++) {
		await dev1.folder.create(`# Note ${i}\n\nOriginal words ${i}.\n`, `Note-${i}.md`);
	}
	const store1 = mkDav();
	await store1.destinationIdentity({create: true});
	await store1.connect();
	const s1 = createPlainSession({folder: dev1.folder, store: store1, provider: 'webdav', place: 'JoinPause', device: 'dev1'});
	await s1.connect();
	assert.equal((await s1.syncNow()).state, 'synced');

	const store2a = mkDav();
	await store2a.destinationIdentity();
	await store2a.connect();
	let writtenNotes = 0, cut = true;
	dev2.hook(async (op, name) => {
		if (cut && op === 'write' && /^Note-\d+\.md$/.test(name)) {
			writtenNotes++;
			if (writtenNotes === 4) throw Object.assign(new Error('tab closed'), {code: 'cancelled'});
		}
	});
	const s2a = createPlainSession({folder: dev2.folder, store: store2a, provider: 'webdav', place: 'JoinPause', device: 'dev2'});
	await s2a.connect();
	await s2a.syncNow().catch(() => {});
	await s2a.pause();

	await edit(dev1, '# Note 1\n\nUpdated on dev1 while dev2 was closed.\n', 'Note-1.md');
	await metadata(dev1, {pinned: true, colour: 'yellow', order: 'z9'}, 'Note-2.md');
	assert.equal((await s1.syncNow()).state, 'synced');
	await s1.pause();

	cut = false;
	dev2.hook(async () => {});
	const store2b = mkDav();
	await store2b.destinationIdentity();
	await store2b.connect();
	const s2b = createPlainSession({folder: dev2.folder, store: store2b, provider: 'webdav', place: 'JoinPause', device: 'dev2'});
	const res = await s2b.syncNow();
	await s2b.pause();

	assert.equal(res.state, 'synced', `expected synced without false conflict or card hold, got ${JSON.stringify(res)}`);
	assert.deepEqual(await s2b.conflicts(), []);
	assert.equal(dev2.text('Note-1.md'), '# Note 1\n\nUpdated on dev1 while dev2 was closed.\n');
	const idx2 = (await dev2.folder.read()).index;
	assert.equal(idx2.notes['Note-2.md'].pinned, true);
	assert.equal(idx2.notes['Note-2.md'].colour, 'yellow');
	assert.equal(idx2.notes['Note-2.md'].order, 'z9');
	assert.equal(Object.keys(idx2.notes).length, 6);
});

test('turning sync on for the first time with 96 MiB of recordings streams media one file at a time instead of holding every file in memory', async t => {
	let now = 1700000000000;
	const data = new Map();
	const index = emptyIndex();
	index.folderDeviceId = 'mem-dev';
	const specs = [];
	const template = new Uint8Array(8 * 1024 * 1024);
	for (let i = 1; i <= 12; i++) {
		template[0] = i;
		specs.push({path: `audio/rec-${String(i).padStart(2, '0')}.m4a`, size: template.length, seed: i, sha256: sha256Hex(template)});
	}
	let order = '';
	for (let i = 1; i <= 2; i++) {
		const file = `Note-${i}.md`, body = `# Note ${i}\n\n[Recording](${specs[i - 1].path})\n`, bytes = te.encode(body);
		data.set(file, bytes);
		order = orderAfter(order);
		index.notes[file] = {id: `mem:${i}`, created: now, modified: now, order, pinned: false, colour: '', archived: false, revision: 'sha256:' + sha256Hex(bytes)};
	}
	data.set('notes.json', te.encode(serializeIndex(index)));
	const virtualMedia = new Map(specs.map(s => [s.path, s]));
	global.gc?.();
	let peakDeltaMiB = 0;
	const baseAB = process.memoryUsage().arrayBuffers;
	const sample = (forceGC = false) => { if (forceGC) global.gc?.();
		const delta = (process.memoryUsage().arrayBuffers - baseAB) / (1024 * 1024);
		if (delta > peakDeltaMiB) peakDeltaMiB = delta;
	};
	const localStore = {
		async read(key) {
			if (virtualMedia.has(key)) {
				sample(true);
				const s = virtualMedia.get(key), buf = new Uint8Array(s.size);
				buf[0] = s.seed;
				sample();
				return buf;
			}
			sample();
			return data.get(key) ?? null;
		},
		async list(dir = '') {
			const sub = dir ? dir + '/' : '';
			return [...data.keys(), ...virtualMedia.keys()]
				.filter(k => !dir ? !k.includes('/') : k.startsWith(sub) && !k.slice(sub.length).includes('/'))
				.map(k => dir ? k.slice(sub.length) : k);
		},
		async write(key, value) {
			sample();
			for (const s of virtualMedia.values()) {
				if (key === 'history/blobs/' + s.sha256 || key === '.rapier-save-stage-' + s.sha256 + '.tmp') { virtualMedia.set(key, s); return; }
			}
			data.set(key, value.slice());
		},
		async remove(key) { data.delete(key); virtualMedia.delete(key); },
	};
	const folder = createFolder({store: localStore, shared: false, namespace: () => 'mem', clock: () => (now += 1000)});
	t.after(() => folder.close());

	let rev = 0;
	const remoteMap = new Map();
	const remoteArea = (prefix = '') => ({
		place: 'mem:remote',
		area: name => remoteArea(prefix + name + '/'),
		async list() {
			return [...remoteMap].filter(([k]) => prefix ? k.startsWith(prefix) && !k.slice(prefix.length).includes('/') : !k.includes('/'))
				.map(([k, r]) => ({name: prefix ? k.slice(prefix.length) : k, rev: r.rev, size: r.size}));
		},
		async get(name) {
			const r = remoteMap.get(prefix + name);
			if (!r) return null;
			if (r.spec) { const b = new Uint8Array(r.spec.size); b[0] = r.spec.seed; return {bytes: b, rev: r.rev}; }
			return {bytes: r.bytes.slice(), rev: r.rev};
		},
		async put(name, bytes, cond) { global.gc?.();
			const k = prefix + name, old = remoteMap.get(k);
			if (cond.ifAbsent ? old : !old || old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			const nextRev = `"r${++rev}"`, spec = specs.find(s => s.path === k);
			remoteMap.set(k, spec ? {rev: nextRev, size: bytes.length, spec} : {rev: nextRev, size: bytes.length, bytes: bytes.slice()});
			return {rev: nextRev};
		},
		async remove(name, cond) {
			const k = prefix + name, old = remoteMap.get(k);
			if (old && old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			return remoteMap.delete(k);
		},
	});
	const session = createPlainSession({folder, store: remoteArea(''), provider: 'webdav', place: 'Mem', device: 'phone', now: () => now});
	await session.connect();
	const res = await session.syncNow();
	await session.pause();
	assert.equal(res.state, 'synced');
	assert.ok(peakDeltaMiB < 65, `expected streaming media memory < 65 MiB for 96 MiB vault, got ${Math.round(peakDeltaMiB)} MiB`);
});

test('turning sync on on an Android phone with 600 notes and over 512 MiB of recordings packs cohorts without batch_limit or wedging the outbox', async () => {
	const {replica} = await import('../notes/sync-replica.mjs');
	const mem = new Map();
	const disk = {
		keys: async () => [...mem.keys()],
		get: async k => mem.get(k) ?? null,
		put: async (k, v) => { mem.set(k, v); },
		delete: async k => mem.delete(k),
	};
	let txSeq = 0;
	const staged = new Map(), queued = [];
	const comp = createCompanionPlainStore({
		destination: '1'.repeat(32), marker: '2'.repeat(32), service: 'drive', outbox: true,
		call: async (op, args) => {
			if (op === 'plain.enqueue.begin' || op === 'plain.upload.stage') {
				const transfer = (++txSeq).toString(16).padStart(32, '0');
				staged.set(transfer, {...args, received: 0});
				return {transfer};
			}
			if (op === 'plain.put.chunk') {
				const row = staged.get(args.transfer);
				row.received += args.bytes.byteLength;
				return {offset: row.received};
			}
			if (op === 'plain.enqueue.end') {
				const s = staged.get(args.transfer);
				staged.delete(args.transfer);
				const job = {
					operationId: s.operationId, op: s.op, size: s.size, sha256: s.sha256,
					state: 'queued', queued: true,
					batchId: s.batchId, batchIndex: s.batchIndex, batchSize: s.batchSize,
					area: s.area, name: s.name, ifAbsent: s.ifAbsent === true,
					...(s.ifRev ? {ifRev: s.ifRev} : {}), dependencies: s.dependencies ?? [],
				};
				queued.push(job);
				return job;
			}
			if (op === 'plain.batch.commit') return {committed: true, batchId: args.batchId, count: args.operationIds.length};
			if (op === 'plain.outbox.list') {
				const jobs = queued.splice(0).map((r, i) => ({...r, state: 'verified', rev: 'r-' + i}));
				return {jobs, retirements: []};
			}
			if (op === 'plain.outbox.ack') return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
			return {files: []};
		},
	});
	const r = await replica({disk, store: comp, device: 'phone'});
	for (let i = 1; i <= 540; i++) await r.save(`Note-${i}.md`, te.encode(`# Note ${i}\n`));
	const b1 = await r.batch();
	assert.equal(b1.operations.length, 512);
	await comp.enqueueBatch({id: b1.id, operations: b1.operations.map(x => x.operation)}, b1.operations.map(x => x.bytes));
	for (const rec of await comp.receipts()) await r.settle(rec);
	await r.acknowledge();
	const b2 = await r.batch();
	assert.equal(b2.operations.length, 28);
	await comp.enqueueBatch({id: b2.id, operations: b2.operations.map(x => x.operation)}, b2.operations.map(x => x.bytes));
	for (const rec of await comp.receipts()) await r.settle(rec);
	await r.acknowledge();
	assert.equal(await r.batch(), null);

	const mem2 = new Map();
	const disk2 = {keys: async () => [...mem2.keys()], get: async k => mem2.get(k) ?? null, put: async (k, v) => { mem2.set(k, v); }, delete: async k => mem2.delete(k)};
	const r2 = await replica({disk: disk2, store: comp, device: 'phone'});
	const links = [];
	for (let i = 1; i <= 65; i++) { await r2.save(`attachments/p-${i}.png`, Uint8Array.of(i)); links.push(`![](attachments/p-${i}.png)`); }
	await r2.save('Album.md', te.encode(links.join('\n') + '\n'));
	await assert.rejects(r2.batch(), {code: 'dependencies'});
	assert.equal(r2.snapshot().batch, undefined, 'oversized dependency graph must not wedge snapshot.batch');
});

test('turning sync on for the first time with 100 notes finishes in seconds without per-note local observation commits', async t => {
	let now = 1700000000000, checkpointWrites = 0;
	const data = new Map(), index = emptyIndex();
	index.folderDeviceId = 'fast-dev';
	let order = '';
	for (let i = 1; i <= 100; i++) {
		const file = `Note-${String(i).padStart(4, '0')}.md`, bytes = te.encode(`# Note ${i}\n\nWords ${i}.\n`);
		data.set(file, bytes); order = orderAfter(order);
		index.notes[file] = {id: `fast:${i}`, created: now, modified: now, order, pinned: false, colour: '', archived: false, revision: 'sha256:' + sha256Hex(bytes)};
	}
	data.set('notes.json', te.encode(serializeIndex(index)));
	const store = {
		read: async k => data.get(k) ?? null,
		list: async (d = '') => [...data.keys()].filter(k => !d ? !k.includes('/') : k.startsWith(d + '/') && !k.slice(d.length + 1).includes('/')).map(k => d ? k.slice(d.length + 1) : k),
		write: async (k, v) => { if (k === '.rapier-sync.json') checkpointWrites++; data.set(k, v.slice()); },
		remove: async k => data.delete(k),
	};
	const folder = createFolder({store, shared: false, namespace: () => 'fast', clock: () => (now += 1000)});
	t.after(() => folder.close());
	const world = otherWorld();
	const dav = createWebDAVPlainStore({
		fetch: async (i, init) => { const r = await world.fetch(i, init); world.requests.length = 0; return r; },
		...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Fast250/', authorizeEndpoint: async () => true,
	});
	await dav.destinationIdentity({create: true}); await dav.connect();
	const session = createPlainSession({folder, store: dav, provider: 'webdav', place: 'Fast250', device: 'phone', now: () => now});
	await session.connect();
	checkpointWrites = 0;
	const t0 = performance.now();
	const res = await session.syncNow();
	const elapsed = performance.now() - t0;
	await session.pause();
	assert.equal(res.state, 'synced');
	assert.ok(elapsed < 45000, `expected 100-note first sync < 45s, took ${Math.round(elapsed)}ms`);
	assert.ok(checkpointWrites < 350, `expected batched local observation (< 350 checkpoint writes), got ${checkpointWrites}`);
});

test('a second device paused halfway through downloading a folder resumes from checkpointed files instead of restarting from the first file, and active large downloads do not time out at the idle deadline', async t => {
	const world = otherWorld();
	const mkDav = (fetchFn = world.fetch) => createWebDAVPlainStore({
		fetch: fetchFn, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'ResumePull/', authorizeEndpoint: async () => true,
	});
	const d1 = owned('resume-pull-d1'), d2 = owned('resume-pull-d2');
	t.after(async () => { await d1.folder.close(); await d2.folder.close(); });
	for (let i = 1; i <= 20; i++) await d1.folder.create(`# Note ${i}\n\nBody ${i}.\n`, `Note-${String(i).padStart(2, '0')}.md`);
	const st1 = mkDav(); await st1.destinationIdentity({create: true}); await st1.connect();
	const s1 = createPlainSession({folder: d1.folder, store: st1, provider: 'webdav', place: 'ResumePull', device: 'd1'});
	await s1.connect(); assert.equal((await s1.syncNow()).state, 'synced'); await s1.pause();

	let gets = 0, armPause = false, s2a;
	const fetchPause = async (input, init = {}) => {
		const u = new URL(input), m = (init.method || 'GET').toUpperCase();
		if (armPause && m === 'GET' && !u.pathname.includes('.rapier-sync')) {
			gets++;
			if (gets === 13) void s2a.pause();
		}
		return world.fetch(input, init);
	};
	const st2a = mkDav(fetchPause); await st2a.destinationIdentity(); await st2a.connect();
	s2a = createPlainSession({folder: d2.folder, store: st2a, provider: 'webdav', place: 'ResumePull', device: 'd2'});
	await s2a.connect();
	armPause = true;
	await s2a.syncNow().catch(() => {});

	let getsResume = 0;
	const st2b = mkDav(async (input, init = {}) => {
		const u = new URL(input), m = (init.method || 'GET').toUpperCase();
		if (m === 'GET' && !u.pathname.includes('.rapier-sync')) getsResume++;
		return world.fetch(input, init);
	});
	await st2b.destinationIdentity(); await st2b.connect();
	getsResume = 0;
	const s2b = createPlainSession({folder: d2.folder, store: st2b, provider: 'webdav', place: 'ResumePull', device: 'd2'});
	const res = await s2b.syncNow();
	await s2b.pause();
	assert.equal(res.state, 'synced');
	assert.ok(getsResume <= 16, `expected second pass to skip already-checkpointed batch instead of re-downloading all 21 files, got ${getsResume} GETs`);

	const {createHTTP} = await import('../notes/provider-http.mjs');
	let chunkIdx = 0;
	const stream = new ReadableStream({
		async pull(controller) {
			await new Promise(r => setTimeout(r, 15));
			if (++chunkIdx > 6) { controller.close(); return; }
			controller.enqueue(new Uint8Array(1024).fill(chunkIdx));
		},
	});
	const http = createHTTP({timeoutMs: 40, fetch: async () => new Response(stream, {status: 200, headers: {'content-length': '6144'}})});
	const streamed = await http.request('https://provider.example.test/rec.m4a', {origin: 'https://provider.example.test', maxBytes: 10000});
	assert.equal(streamed.bytes.length, 6144);
});

test('uploading a 10 MiB recording to OneDrive uses createUploadSession above Graph 4 MiB simple PUT limit and resumes a dropped chunk', async () => {
	const world = otherWorld();
	const sessions = new Map();
	let sessionSeq = 0, droppedChunkOnce = false;
	const fetch = async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase(), headers = new Headers(init.headers);
		const body = typeof init.body === 'string' ? te.encode(init.body) : init.body ? new Uint8Array(init.body) : new Uint8Array();
		if (method === 'PUT' && url.hostname === 'graph.microsoft.com' && url.pathname.endsWith(':/content') && body.length > 4 * 1024 * 1024) {
			return Response.json({error: {code: 'RequestEntityTooLarge', message: 'Simple upload only supports files up to 4 MiB'}}, {status: 413});
		}
		const m = /^\/v1\.0\/me\/drive\/items\/([^/:]+):\/([^:/]+):\/createUploadSession$/.exec(url.pathname);
		if (m && method === 'POST') {
			const parent = decodeURIComponent(m[1]), name = decodeURIComponent(m[2]);
			const payload = JSON.parse(td.decode(body));
			const existing = [...world.stores.onedrive.values()].find(r => r.parent === parent && r.name.toLowerCase() === name.toLowerCase());
			if (payload.item?.['@microsoft.graph.conflictBehavior'] === 'fail' && existing) return Response.json({error: {code: 'nameAlreadyExists'}}, {status: 409});
			const id = 'od-up-' + (++sessionSeq);
			sessions.set(id, {parent, name, chunks: [], received: 0});
			return Response.json({uploadUrl: 'https://fixture.files.1drv.com/upload/' + id}, {status: 200});
		}
		if (url.hostname === 'fixture.files.1drv.com' && url.pathname.startsWith('/upload/')) {
			assert.equal(headers.has('authorization'), false, 'OneDrive uploadUrl must never receive the Graph bearer token');
			const s = sessions.get(url.pathname.split('/').pop());
			if (method === 'GET') return Response.json({nextExpectedRanges: [`${s.received}-`]}, {status: 200});
			const rm = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers.get('content-range') || '');
			assert.ok(rm);
			const start = Number(rm[1]), total = Number(rm[3]);
			if (start > 0 && !droppedChunkOnce) { droppedChunkOnce = true; throw new TypeError('transient mobile drop'); }
			assert.equal(start, s.received);
			s.chunks.push(body.slice()); s.received += body.length;
			if (s.received < total) return Response.json({nextExpectedRanges: [`${s.received}-`]}, {status: 202});
			const full = new Uint8Array(total); let at = 0;
			for (const c of s.chunks) { full.set(c, at); at += c.length; }
			const itemId = 'od-big-' + sessionSeq, eTag = '"etag-' + sessionSeq + '"';
			world.stores.onedrive.set(itemId, {id: itemId, name: s.name, parent: s.parent, bytes: full, tag: 'etag-' + sessionSeq});
			return Response.json({id: itemId, name: s.name, size: full.length, file: {}, parentReference: {id: s.parent, driveId: 'fixture-drive'}, eTag}, {status: 201});
		}
		return world.fetch(input, init);
	};
	const reg = REGISTRATIONS.onedrive;
	const began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const od = createOneDrivePlainStore({fetch, wait: async () => {}, token, folder: 'Notes'});
	await od.destinationIdentity({create: true}); await od.connect();
	const rec = new Uint8Array(10 * 1024 * 1024); rec[0] = 77; rec[rec.length - 1] = 88;
	const putRes = await od.area('audio').put('voice.m4a', rec, {ifAbsent: true});
	assert.ok(putRes.rev);
	assert.equal(droppedChunkOnce, true);
	const got = await od.area('audio').get('voice.m4a');
	assert.equal(got.bytes.length, rec.length);
	assert.equal(got.bytes[0], 77);
	assert.equal(got.bytes[rec.length - 1], 88);
});

test('uploading a 20 MiB recording to Google Drive resumes from the confirmed byte range when a middle chunk drops instead of restarting from zero', async () => {
	const world = otherWorld();
	let chunkPuts = 0, rangeQueries = 0, dropped = false;
	const fetch = async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase(), headers = new Headers(init.headers);
		if (method === 'PUT' && url.pathname.startsWith('/upload/drive/v3/files')) {
			const cr = headers.get('content-range') || '';
			if (cr.startsWith('bytes */')) rangeQueries++;
			else {
				chunkPuts++;
				if (chunkPuts === 2 && !dropped) { dropped = true; throw new TypeError('connection reset mid-upload'); }
			}
		}
		return world.fetch(input, init);
	};
	const reg = REGISTRATIONS.drive;
	const began = await beginProviderSignIn('drive', reg);
	const back = new URLSearchParams(new URL(world.consent(began.url)).hash.slice(1));
	const token = {provider: 'drive', tokenType: 'Bearer', accessToken: back.get('access_token')};
	const opsMap = new Map();
	const operations = {get: async k => opsMap.get(k) ?? null, put: async (k, v) => { opsMap.set(k, structuredClone(v)); }};
	const drv = createDrivePlainStore({fetch, wait: async () => {}, token, folder: 'Notes', operations});
	await drv.destinationIdentity({create: true}); await drv.connect();
	const rec = new Uint8Array(20 * 1024 * 1024); rec[0] = 11; rec[rec.length - 1] = 22;
	const res = await drv.area('audio').put('talk.m4a', rec, {ifAbsent: true, operationId: 'a'.repeat(32)});
	assert.ok(res.rev);
	assert.equal(rangeQueries, 1, 'must query bytes */total and resume from 8 MiB instead of restarting');
	assert.equal(chunkPuts, 4, '3 chunks + 1 retried chunk (not restarting chunk 1)');
});

test('uploading a 20 MiB recording to Dropbox uses chunked upload_session instead of timing out a single files/upload request and recovers correct_offset', async () => {
	const world = otherWorld();
	const sessions = new Map();
	let seq = 0, droppedAppend = false;
	const fetch = async (input, init = {}) => {
		const url = new URL(input), headers = new Headers(init.headers);
		const body = typeof init.body === 'string' ? te.encode(init.body) : init.body ? new Uint8Array(init.body) : new Uint8Array();
		if (url.pathname === '/2/files/upload' && body.length > 8 * 1024 * 1024) {
			throw new TypeError('single monolithic upload timed out on mobile link');
		}
		if (url.pathname === '/2/files/upload_session/start') {
			const id = 'dbx-sess-' + (++seq);
			sessions.set(id, {parts: [body.slice()], offset: body.length});
			return Response.json({session_id: id}, {status: 200});
		}
		if (url.pathname === '/2/files/upload_session/append_v2') {
			const arg = JSON.parse(headers.get('dropbox-api-arg'));
			const s = sessions.get(arg.cursor.session_id);
			if (arg.cursor.offset !== s.offset) {
				return Response.json({error_summary: 'incorrect_offset/', error: {'.tag': 'incorrect_offset', correct_offset: s.offset}}, {status: 409});
			}
			if (body.length > 0 && !droppedAppend) {
				s.parts.push(body.slice()); s.offset += body.length;
				droppedAppend = true;
				throw new TypeError('connection dropped after append');
			}
			if (body.length > 0) { s.parts.push(body.slice()); s.offset += body.length; }
			return Response.json(null, {status: 200});
		}
		if (url.pathname === '/2/files/upload_session/finish') {
			const arg = JSON.parse(headers.get('dropbox-api-arg'));
			const s = sessions.get(arg.cursor.session_id);
			assert.equal(arg.cursor.offset, s.offset);
			const full = new Uint8Array(s.offset); let at = 0;
			for (const p of s.parts) { full.set(p, at); at += p.length; }
			return world.fetch('https://content.dropboxapi.com/2/files/upload', {
				method: 'POST',
				headers: {Authorization: headers.get('authorization'), 'Dropbox-API-Arg': JSON.stringify(arg.commit), 'Content-Type': 'application/octet-stream'},
				body: full,
			});
		}
		return world.fetch(input, init);
	};
	const reg = REGISTRATIONS.dropbox;
	const began = await beginProviderSignIn('dropbox', reg);
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('dropbox', {fetch: world.fetch, ...reg}).exchange({code: back.searchParams.get('code'), verifier: began.verifier});
	const dbx = createDropboxPlainStore({fetch, wait: async () => {}, token, folder: '/Notes'});
	await dbx.destinationIdentity({create: true}); await dbx.connect();
	const rec = new Uint8Array(20 * 1024 * 1024); rec[0] = 55; rec[rec.length - 1] = 66;
	const res = await dbx.area('audio').put('memo.m4a', rec, {ifAbsent: true});
	assert.ok(res.rev);
	assert.equal(droppedAppend, true);
	const got = await dbx.area('audio').get('memo.m4a');
	assert.equal(got.bytes.length, rec.length);
});

test('uploading a 20 MiB recording to S3 uses conditional Multipart Upload after proving CompleteMultipartUpload enforces If-None-Match and retries a dropped part', async () => {
	const world = otherWorld();
	const mpUploads = new Map();
	let mpSeq = 0, droppedPart = false;
	const fetch = async (input, init = {}) => {
		const url = new URL(input), method = (init.method || 'GET').toUpperCase(), headers = new Headers(init.headers);
		const body = typeof init.body === 'string' ? te.encode(init.body) : init.body ? new Uint8Array(init.body) : new Uint8Array();
		if (method === 'PUT' && !url.searchParams.has('uploadId') && body.length > 8 * 1024 * 1024) {
			throw new TypeError('monolithic S3 PUT timed out on mobile link');
		}
		const key = decodeURIComponent(url.pathname.slice(S3_FIXTURE.bucket.length + 2));
		if (method === 'POST' && url.searchParams.has('uploads')) {
			const id = 'mp-' + (++mpSeq);
			mpUploads.set(id, {key, parts: new Map()});
			return new Response(`<InitiateMultipartUploadResult><Bucket>${S3_FIXTURE.bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`, {status: 200, headers: {'content-type': 'application/xml'}});
		}
		if (url.searchParams.has('uploadId')) {
			const id = url.searchParams.get('uploadId'), up = mpUploads.get(id);
			if (method === 'DELETE') { mpUploads.delete(id); return new Response(null, {status: 204}); }
			if (method === 'PUT') {
				const pn = Number(url.searchParams.get('partNumber'));
				if (pn === 2 && !droppedPart) { droppedPart = true; throw new TypeError('part 2 reset'); }
				const etag = '"' + sha256Hex(body).slice(0, 32) + '"';
				up.parts.set(pn, {bytes: body.slice(), etag});
				return new Response(null, {status: 200, headers: {etag}});
			}
			if (method === 'POST') {
				const existing = world.stores.s3.get(key);
				if (headers.get('if-none-match') === '*' && existing) return new Response('<Error><Code>PreconditionFailed</Code></Error>', {status: 412});
				if (headers.has('if-match') && !existing) return new Response('<Error><Code>NoSuchKey</Code></Error>', {status: 404});
				if (headers.has('if-match') && headers.get('if-match') !== '"' + sha256Hex(existing) + '"') return new Response('<Error><Code>PreconditionFailed</Code></Error>', {status: 412});
				const ordered = [...up.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v.bytes);
				const total = ordered.reduce((n, b) => n + b.length, 0), full = new Uint8Array(total);
				let at = 0; for (const b of ordered) { full.set(b, at); at += b.length; }
				world.stores.s3.set(key, full);
				const finalTag = '"' + sha256Hex(full) + '"';
				mpUploads.delete(id);
				return new Response(`<CompleteMultipartUploadResult><Bucket>${S3_FIXTURE.bucket}</Bucket><Key>${key}</Key><ETag>${finalTag.replace(/"/g, '&quot;')}</ETag></CompleteMultipartUploadResult>`, {status: 200, headers: {etag: finalTag, 'content-type': 'application/xml'}});
			}
		}
		return world.fetch(input, init);
	};
	const s3 = createS3PlainStore({fetch, wait: async () => {}, ...S3_FIXTURE, addressingStyle: 'path', folder: 'Notes'});
	await s3.destinationIdentity({create: true}); await s3.connect();
	const rec = new Uint8Array(20 * 1024 * 1024); rec[0] = 33; rec[rec.length - 1] = 44;
	const putRes = await s3.area('audio').put('field.m4a', rec, {ifAbsent: true});
	assert.ok(putRes.rev);
	assert.equal(droppedPart, true);
	const got = await s3.area('audio').get('field.m4a');
	assert.equal(got.bytes.length, rec.length);
});

test('publishing and cold-reading a 100 MB attachment on GitHub finishes in seconds without hanging in quadratic base64 encoding', async () => {
	global.gc?.();
	const {Worker} = await import('node:worker_threads');
	const repoUrl = new URL('../', import.meta.url).href;
	const state = new Int32Array(new SharedArrayBuffer(4));
	const result = await new Promise((resolve, reject) => {
		const worker = new Worker(`
			const {parentPort, workerData} = require('node:worker_threads');
			const {performance} = require('node:perf_hooks');
			(async () => {
				const state = new Int32Array(workerData.sab);
				const {gitServer} = await import(workerData.repoUrl + 'tools/witnesses/_sync-plain-github-server.mjs');
				const {createGitHubPlainStore} = await import(workerData.repoUrl + 'notes/plain-github.mjs');
				const te = new TextEncoder();
				const srv = await gitServer({files: {'notes/.rapier-sync': te.encode('0123456789abcdef0123456789abcdef\\n')}});
				try {
					const diskMap = new Map();
					const disk = {get: async k => diskMap.get(k) ?? null, put: async (k, v) => { diskMap.set(k, structuredClone(v)); }};
					let maxStallMs = 0, lastTick = performance.now();
					const ticker = setInterval(() => { const n = performance.now(); if (n - lastTick > maxStallMs) maxStallMs = n - lastTick; lastTick = n; }, 40);
					try {
						const opts = {
							fetch: srv.fetch, wait: async () => {}, timeoutMs: 60000,
							token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_100mb'},
							repository: 'owner/notes', branch: 'main', folder: 'notes', disk,
						};
						Atomics.store(state, 0, 1);
						const gh = createGitHubPlainStore(opts);
						await gh.connect();
						const big = new Uint8Array(100_000_000);
						big[0] = 91; big[big.length - 1] = 92;
						Atomics.store(state, 0, 2);
						lastTick = performance.now();
						const t0 = performance.now();
						const putRes = await gh.area('attachments').put('archive.bin', big, {ifAbsent: true});
						const elapsed = performance.now() - t0;
						const gap = performance.now() - lastTick; if (gap > maxStallMs) maxStallMs = gap;
						Atomics.store(state, 0, 3);
						const cold = createGitHubPlainStore({...opts, binding: gh.binding});
						await cold.connect({reconnect: true});
						const got = await cold.area('attachments').get('archive.bin');
						parentPort.postMessage({ok: true, maxStallMs, rev: putRes.rev, elapsed, len: got.bytes.length, first: got.bytes[0], last: got.bytes[got.bytes.length - 1]});
					} catch (err) {
						const gap = performance.now() - lastTick; if (gap > maxStallMs) maxStallMs = gap;
						parentPort.postMessage({ok: false, maxStallMs, message: err?.message || String(err), code: err?.code});
					} finally {
						clearInterval(ticker);
					}
				} finally {
					await srv.close();
				}
			})().catch(err => parentPort.postMessage({ok: false, maxStallMs: 0, message: err?.message || String(err), code: err?.code}));
		`, {eval: true, workerData: {repoUrl, sab: state.buffer}});
		const timer = setTimeout(async () => {
			const phase = Atomics.load(state, 0);
			await worker.terminate();
			reject(new Error(`100 MB GitHub put hung > 35s in quadratic base64 encoding (phase=${phase})`));
		}, 35000);
		worker.once('message', msg => { clearTimeout(timer); resolve(msg); });
		worker.once('error', err => { clearTimeout(timer); reject(err); });
	});
	assert.ok(result.maxStallMs < 6000, `100 MB GitHub put stalled event loop for ${Math.round(result.maxStallMs)}ms in quadratic base64 encoding`);
	assert.equal(result.ok, true, result.message);
	assert.ok(result.rev);
	assert.ok(result.elapsed < 35000, `expected 100 MB GitHub put < 35s, took ${Math.round(result.elapsed)}ms`);
	assert.equal(result.len, 100_000_000);
	assert.equal(result.first, 91);
	assert.equal(result.last, 92);
});

test('listing over 1,000 Cloudflare workspace files restarts cleanly on HTTP 409 workspace_changed between pages and WebDAV handles 15,000 multi-propstat entries', async () => {
	const wsId = '01234567-89ab-4cde-8f01-23456789abcd';
	let armed = false, seq = 1, page1Served = false;
	const cf = createCloudflarePlainStore({
		accountId: '0123456789abcdef0123456789abcdef', scriptName: 'rapier-sync', workspaceId: wsId,
		endpoint: 'https://sync.example.com', folder: 'notes', authorizedFetch: true,
		fetch: async input => {
			const u = new URL(input), h = {'X-Rapier-Workspace': wsId, 'X-Rapier-Sequence': String(seq)};
			if (u.searchParams.get('path') === 'notes/.rapier-sync') {
				return new Response('0123456789abcdef0123456789abcdef\n', {status: 200, headers: {...h, etag: '"m1"'}});
			}
			if (!armed) {
				return Response.json({files: [{path: 'notes/.rapier-sync', etag: 'm1', bytes: 33}], complete: true, seq}, {status: 200, headers: h});
			}
			if (!u.searchParams.has('cursor') && !page1Served) {
				page1Served = true;
				const files = [{path: 'notes/.rapier-sync', etag: 'm1', bytes: 33}, ...Array.from({length: 999}, (_, i) => ({path: `notes/Note-${i}.md`, etag: `e${i}`, bytes: 10}))];
				seq = 2;
				return Response.json({files, complete: false, cursor: 'c1', seq: 1}, {status: 200, headers: {'X-Rapier-Workspace': wsId, 'X-Rapier-Sequence': '1'}});
			}
			if (u.searchParams.get('cursor') === 'c1') {
				return Response.json({error: 'workspace_changed'}, {status: 409, headers: {'X-Rapier-Workspace': wsId, 'X-Rapier-Sequence': String(seq)}});
			}
			if (!u.searchParams.has('cursor')) {
				const files = [{path: 'notes/.rapier-sync', etag: 'm1', bytes: 33}, ...Array.from({length: 1000}, (_, i) => ({path: `notes/Note-${i}.md`, etag: `e${i}`, bytes: 10}))];
				return Response.json({files, complete: false, cursor: 'c2', seq}, {status: 200, headers: h});
			}
			const tail = Array.from({length: 250}, (_, i) => ({path: `notes/Note-${1000 + i}.md`, etag: `e${1000 + i}`, bytes: 10}));
			return Response.json({files: tail, complete: true, seq}, {status: 200, headers: h});
		},
	});
	await cf.destinationIdentity(); await cf.connect();
	armed = true;
	await cf.beginPoll();
	const cfListed = await cf.list();
	cf.endPoll();
	assert.equal(cfListed.length, 1250);

	const {parseWebDAVMultistatus} = await import('../notes/webdav-wire.mjs');
	const items = Array.from({length: 15000}, (_, i) =>
		`<d:response><d:href>/dav/Notes/attachments/p-${i}.png</d:href>` +
		`<d:propstat><d:prop><d:resourcetype/><d:getcontentlength>12</d:getcontentlength><d:getetag>"e-${i}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>` +
		`<d:propstat><d:prop><c:getctag xmlns:c="http://calendarserver.org/ns/"/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`
	).join('');
	const xmlBytes = te.encode(`<d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/Notes/attachments/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>${items}</d:multistatus>`);
	const parsed = parseWebDAVMultistatus(xmlBytes);
	assert.equal(parsed.length, 15001);
});
