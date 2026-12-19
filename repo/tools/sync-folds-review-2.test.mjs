// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {otherWorld, REGISTRATIONS, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, edit, te, td, contentHash} from './witnesses/_notes-rig.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {replica} from '../notes/sync-replica.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {markTrashed} from '../notes/trash.mjs';

const PNG_BYTES = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64',
));
const sha256Hex = value => createHash('sha256').update(value).digest('hex');

function disk() {
	const rows = new Map();
	return {
		get: async name => rows.get(name)?.slice(),
		put: async (name, value) => { rows.set(name, value.slice()); },
		delete: async name => rows.delete(name),
		keys: async () => [...rows.keys()],
	};
}

async function trashNote(dev, file) {
	const before = (await dev.folder.read()).index;
	const digest = await contentHash(dev.text(file));
	await dev.folder.metadata(before, markTrashed(before, file, {digest, now: Date.now()}));
}

async function renameNote(dev, from, to) {
	const {index} = await dev.folder.read();
	const digest = await contentHash(dev.text(from));
	return dev.folder.rename({file: from, id: index.notes[from].id, expectedDigest: digest, wanted: to});
}

async function openDropbox(world, folder = '/Notes') {
	const reg = REGISTRATIONS.dropbox;
	const began = await beginProviderSignIn('dropbox', {clientId: reg.clientId, redirectUri: reg.redirectUri});
	const back = new URL(world.consent(began.url));
	const token = await providerOAuth('dropbox', {fetch: world.fetch, ...reg}).exchange({
		code: back.searchParams.get('code'),
		verifier: began.verifier,
	});
	const store = createDropboxPlainStore({fetch: world.fetch, token, folder});
	await store.destinationIdentity({create: true});
	await store.connect();
	return store;
}

const DESTINATION = '6'.repeat(32), MARKER = '8'.repeat(32);
const refused = (code, message = 'Rapier Sync (' + code + ')') => Object.assign(new Error(message), {refused: code});

function androidCompanion({destination = DESTINATION, marker = MARKER, service = 'webdav'} = {}) {
	let paused = false, armed = false, online = true, serial = 0, revSeq = 0;
	const jobs = new Map(), bodies = new Map(), manifests = [], retirements = new Map();
	const remote = new Map(), transfers = new Map();
	const keyOf = (area, name) => area + '/' + name;
	const nextRev = () => '"etag-' + (++revSeq) + '"';

	const writeRemote = (area, name, bytes) => {
		const buf = Uint8Array.from(typeof bytes === 'string' ? te.encode(bytes) : bytes);
		const row = {bytes: buf, sha256: sha256Hex(buf), rev: nextRev()};
		remote.set(keyOf(area, name), row);
		return row;
	};
	const readRemoteText = (name, area = 'notes') => {
		const row = remote.get(keyOf(area, name));
		return row ? td.decode(row.bytes) : null;
	};
	const receipt = row => ({
		operationId: row.operationId, op: row.op, size: row.size, sha256: row.sha256,
		state: row.state, batchId: row.batchId, batchIndex: row.batchIndex, batchSize: row.batchSize,
		queued: row.state === 'queued',
		...(row.rev !== undefined ? {rev: row.rev} : {}),
		...(row.code ? {code: row.code} : {}),
	});

	async function call(method, args = {}) {
		if (method === 'status') return {state: 'ready', listing: false, ready: true};
		if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: destination, service, marker}]};
		if (method === 'pause') { paused = true; return {}; }
		if (method === 'cancel') { transfers.delete(args.transfer); return {}; }
		if (method === 'resume') { armed = true; paused = false; return {verifiedObjects: 0, keptObjects: 0}; }
		if (method === 'plain.put.begin' || method === 'plain.remove') throw refused('CAPABILITY');
		if (method === 'plain.list' || method === 'plain.get.begin') {
			if (!online) throw refused('NETWORK', 'offline (NETWORK)');
		}
		if (method === 'plain.list') {
			const prefix = args.area + '/';
			return {files: [...remote.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({
				name: k.slice(prefix.length), rev: v.rev, size: v.bytes.length,
			}))};
		}
		if (method === 'plain.get.begin') {
			const found = remote.get(keyOf(args.area, args.name));
			if (!found) return {missing: true};
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {bytes: found.bytes});
			return {transfer, rev: found.rev, size: found.bytes.length, sha256: found.sha256};
		}
		if (method === 'plain.get.chunk') {
			const held = transfers.get(args.transfer);
			return {offset: args.offset, bytes: held.bytes.slice(args.offset, args.offset + args.size)};
		}
		if (method === 'plain.get.end') { transfers.delete(args.transfer); return {}; }
		const fenced = new Set([...retirements.values()].flatMap(r => r.operations.map(m => m.id)));
		if (method === 'plain.outbox.list') {
			return {
				jobs: [...jobs.values()].filter(r => r.destination === args.destination && r.state !== 'acknowledged' && !fenced.has(r.operationId)).map(r => ({
					...receipt(r), area: r.area, name: r.name, ifAbsent: r.ifAbsent === true,
					...(r.ifRev ? {ifRev: r.ifRev} : {}), dependencies: structuredClone(r.dependencies),
				})),
				retirements: [...retirements.values()].filter(r => r.destination === args.destination && r.operations.some(m => !r.acknowledged.has(m.id)))
					.map(r => ({batchId: r.batchId, operations: structuredClone(r.operations), reason: 'never_dispatched'})),
			};
		}
		if (method === 'plain.outbox.get.begin') {
			const row = jobs.get(args.operationId), body = bodies.get(args.operationId);
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {bytes: body});
			return {transfer, operationId: args.operationId, size: body.length, sha256: row.sha256};
		}
		if (method === 'plain.enqueue.begin') {
			if (!armed || paused) throw refused('PAUSED');
			if (fenced.has(args.operationId)) throw refused('RETIRED');
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {binding: structuredClone(args), chunks: [], length: 0});
			return {transfer};
		}
		if (method === 'plain.put.chunk') {
			const held = transfers.get(args.transfer);
			held.chunks.push(Uint8Array.from(args.bytes)); held.length += args.bytes.length;
			return {offset: held.length};
		}
		if (method === 'plain.enqueue.end') {
			const held = transfers.get(args.transfer);
			const bytes = new Uint8Array(Buffer.concat(held.chunks)), binding = held.binding;
			if (!jobs.has(binding.operationId)) {
				bodies.set(binding.operationId, bytes);
				jobs.set(binding.operationId, {...binding, state: 'staged'});
			}
			transfers.delete(args.transfer);
			return receipt(jobs.get(binding.operationId));
		}
		if (method === 'plain.batch.commit') {
			if (!armed || paused) throw refused('PAUSED');
			const prior = manifests.find(m => m.batchId === args.batchId);
			if (!prior) {
				if (manifests.some(b => b.destination === args.destination && b.operationIds.some(id => !['verified', 'acknowledged', 'retired'].includes(jobs.get(id).state)))) {
					throw refused('BUSY');
				}
				args.operationIds.forEach(id => { jobs.get(id).state = 'queued'; });
				manifests.push({destination: args.destination, batchId: args.batchId, operationIds: [...args.operationIds]});
			}
			return {committed: true, batchId: args.batchId, count: args.operationIds.length};
		}
		if (method === 'plain.batch.retire') {
			const operations = args.operationIds.map((id, i) => ({id, sha256: args.sha256s[i]}));
			for (const m of operations) {
				const row = jobs.get(m.id);
				if (row && (row.attempted || !['staged', 'queued'].includes(row.state))) {
					return {retired: false, batchId: args.batchId, count: operations.length};
				}
			}
			retirements.set(args.batchId, {destination: args.destination, batchId: args.batchId, operations, acknowledged: new Set()});
			for (const m of operations) if (jobs.has(m.id)) jobs.get(m.id).state = 'retired';
			return {retired: true, batchId: args.batchId, count: operations.length};
		}
		if (method === 'plain.outbox.retire') {
			const row = jobs.get(args.operationId);
			if (row && row.state !== 'acknowledged') { row.state = 'retired'; delete row.code; }
			return {retired: true, operationId: args.operationId, sha256: args.sha256};
		}
		if (method === 'plain.outbox.ack') {
			const row = jobs.get(args.operationId);
			row.state = 'acknowledged'; row.acknowledgedAs = args.disposition; delete row.code; bodies.delete(args.operationId);
			return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
		}
		throw new Error('Unexpected companion method: ' + method);
	}

	function drain({strictIfAbsent = false} = {}) {
		if (!online || !armed || paused) return;
		for (;;) {
			let next = null;
			for (const batch of manifests) {
				if (retirements.has(batch.batchId)) continue;
				const ordered = batch.operationIds.map(id => jobs.get(id));
				if (ordered.every(r => r.state === 'acknowledged')) continue;
				const pending = ordered.find(r => r.state !== 'verified' && !(r.state === 'acknowledged' && r.acknowledgedAs === 'verified'));
				if (!pending) continue;
				if (pending.state === 'queued') next = pending;
				break;
			}
			if (!next) return;
			for (const dep of next.dependencies) {
				const got = remote.get(keyOf(dep.area, dep.name));
				if (!got || got.sha256 !== dep.sha256 || got.bytes.length !== dep.size) {
					next.state = 'held'; next.code = 'DEPENDENCY'; return;
				}
			}
			const k = keyOf(next.area, next.name), current = remote.get(k);
			if (!strictIfAbsent && next.op === 'put' && current && current.sha256 === next.sha256 && current.bytes.length === next.size) {
				next.rev = current.rev; next.state = 'verified'; continue;
			}
			if (next.op === 'remove' && !current) {
				next.rev = null; next.state = 'verified'; continue;
			}
			if (next.op === 'put' ? (next.ifAbsent ? !!current : !current || current.rev !== next.ifRev) : (!current || current.rev !== next.ifRev)) {
				next.state = 'held'; next.code = 'CONFLICT'; return;
			}
			if (next.op === 'put') {
				const put = writeRemote(next.area, next.name, bodies.get(next.operationId));
				next.rev = put.rev; next.state = 'verified';
			} else {
				remote.delete(k); next.rev = null; next.state = 'verified';
			}
		}
	}

	return {call, jobs, writeRemote, readRemoteText, drain, setOnline: v => { online = v; }};
}


test('Finding 1: a second device that pulls notes from one provider, forgets that folder, and connects to an empty second provider uploads its notes instead of trashing them and saying synced', async t => {
	const world = otherWorld();
	const mkDavA = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'ProviderA/',
		authorizeEndpoint: async () => true,
	});
	const dev1 = owned('f1-dev1'), dev2 = owned('f1-dev2');
	t.after(async () => { await dev1.folder.close(); await dev2.folder.close(); });

	await dev1.folder.create('# Trip\n\nPack passport and charger.\n', 'Trip.md');
	await dev1.folder.create('# Ideas\n\nPlain files outlive every app.\n', 'Ideas.md');
	const store1 = mkDavA();
	await store1.destinationIdentity({create: true});
	await store1.connect();
	const s1 = createPlainSession({folder: dev1.folder, store: store1, provider: 'webdav', place: 'ProviderA', device: 'dev1'});
	await s1.connect();
	assert.equal((await s1.syncNow()).state, 'synced');
	await s1.pause();

	const store2a = mkDavA();
	await store2a.destinationIdentity();
	await store2a.connect();
	const s2a = createPlainSession({folder: dev2.folder, store: store2a, provider: 'webdav', place: 'ProviderA', device: 'dev2'});
	await s2a.connect();
	assert.equal((await s2a.syncNow()).state, 'synced');
	assert.equal((await dev2.folder.read()).index.notes['Trip.md']?.trashed, false);
	assert.equal((await dev2.folder.read()).index.notes['Ideas.md']?.trashed, false);

	await s2a.forget();
	const store2b = await openDropbox(world, '/FreshNotes');
	const s2b = createPlainSession({folder: dev2.folder, store: store2b, provider: 'dropbox', place: '/FreshNotes', device: 'dev2', caseInsensitive: true});
	await s2b.connect();
	const res = await s2b.syncNow();
	await s2b.pause();

	assert.equal(res.state, 'synced');
	const afterIdx = (await dev2.folder.read()).index;
	assert.equal(afterIdx.notes['Trip.md']?.trashed, false, 'Trip.md must remain live on Dev2, never silently moved to Trash');
	assert.equal(afterIdx.notes['Ideas.md']?.trashed, false, 'Ideas.md must remain live on Dev2, never silently moved to Trash');
	const dropboxNames = [...world.stores.dropbox.values()].filter(r => !r.folder && r.path?.startsWith('/freshnotes/') && r.name !== '.rapier-sync' && r.name !== '.rapier-cards.json').map(r => r.name).sort();
	assert.deepEqual(dropboxNames, ['Ideas.md', 'Trip.md'], 'both notes on Dev2 must upload into the new provider folder');
});


test('Finding 2a: a second device whose first pull closes before checkpoint and that renames one pulled note and trashes another before syncing again propagates both instead of losing the rename and resurrecting the trashed note', async t => {
	const world = otherWorld();
	const mkDav = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'InterruptOps/',
		authorizeEndpoint: async () => true,
	});
	const dev1 = owned('f2a-dev1'), dev2 = owned('f2a-dev2');
	t.after(async () => { await dev1.folder.close(); await dev2.folder.close(); });

	for (let i = 1; i <= 4; i++) {
		await dev1.folder.create(`# Note ${i}\n\nWords ${i}.\n`, `Note-${i}.md`);
	}
	const store1 = mkDav();
	await store1.destinationIdentity({create: true});
	await store1.connect();
	const s1 = createPlainSession({folder: dev1.folder, store: store1, provider: 'webdav', place: 'InterruptOps', device: 'dev1'});
	await s1.connect();
	assert.equal((await s1.syncNow()).state, 'synced');
	await s1.pause();

	const store2a = mkDav();
	await store2a.destinationIdentity();
	await store2a.connect();
	let count = 0, cut = true;
	dev2.hook(async (op, name) => {
		if (cut && op === 'write' && /^Note-\d+\.md$/.test(name)) {
			count++;
			if (count === 4) throw Object.assign(new Error('tab closed'), {code: 'cancelled'});
		}
	});
	const s2a = createPlainSession({folder: dev2.folder, store: store2a, provider: 'webdav', place: 'InterruptOps', device: 'dev2'});
	await s2a.connect();
	await s2a.syncNow().catch(() => {});
	await s2a.pause();
	cut = false;
	dev2.hook(async () => {});

	await renameNote(dev2, 'Note-1.md', 'Renamed-1.md');
	await trashNote(dev2, 'Note-2.md');

	const store2b = mkDav();
	await store2b.destinationIdentity();
	await store2b.connect();
	const s2b = createPlainSession({folder: dev2.folder, store: store2b, provider: 'webdav', place: 'InterruptOps', device: 'dev2'});
	const res = await s2b.syncNow();
	await s2b.pause();

	assert.equal(res.state, 'synced', `expected synced, got ${JSON.stringify(res)}`);
	const idx2 = (await dev2.folder.read()).index;
	assert.equal(idx2.notes['Renamed-1.md']?.trashed, false, 'Renamed-1.md must stay live');
	assert.equal(idx2.notes['Note-1.md'], undefined, 'old Note-1.md must not be re-pulled alongside Renamed-1.md');
	assert.equal(idx2.notes['Note-2.md']?.trashed, true, 'trashed Note-2.md must stay in Trash, not be resurrected');
	const davNames = [...world.stores.webdav.keys()]
		.filter(k => k.startsWith('/dav/InterruptOps/') && !k.endsWith('/') && !k.endsWith('.rapier-sync') && !k.endsWith('.rapier-cards.json'))
		.map(k => decodeURIComponent(k.slice('/dav/InterruptOps/'.length))).sort();
	assert.deepEqual(davNames, ['Note-3.md', 'Note-4.md', 'Renamed-1.md']);
});

test('Finding 2b: on Android companion, reopening offline after an interrupted pull of a pictured note and editing or renaming before coming back online syncs cleanly instead of queuing synthetic rev pulled or re-uploading the pulled picture', async t => {
	const comp = androidCompanion();
	comp.writeRemote('attachments', 'sketch.png', PNG_BYTES);
	comp.writeRemote('notes', 'Note-1.md', '# Note 1\n\n![](attachments/sketch.png)\n\nOriginal one.\n');
	comp.writeRemote('notes', 'Note-2.md', '# Note 2\n\nOriginal two.\n');
	comp.writeRemote('notes', 'Note-3.md', '# Note 3\n\nOriginal three.\n');

	const dev = owned('f2b-android');
	t.after(async () => { await dev.folder.close(); });

	let cut = true;
	dev.hook(async (op, name) => {
		if (cut && op === 'write' && name === 'Note-3.md') {
			cut = false;
			throw Object.assign(new Error('app backgrounded'), {code: 'cancelled'});
		}
	});
	const s1 = createPlainCompanionSession({folder: dev.folder, call: comp.call});
	await s1.connect(DESTINATION);
	await s1.syncNow().catch(() => {});
	await s1.pause();
	cut = false;
	dev.hook(async () => {});

	comp.setOnline(false);
	await edit(dev, '# Note 1\n\n![](attachments/sketch.png)\n\nEdited offline on phone.\n', 'Note-1.md');
	await renameNote(dev, 'Note-2.md', 'Renamed-2.md');
	const sOffline = createPlainCompanionSession({folder: dev.folder, call: comp.call});
	await sOffline.syncNow().catch(e => { if (e?.code !== 'network') throw e; });
	await sOffline.pause();

	const queuedJobs = [...comp.jobs.values()];
	assert.equal(queuedJobs.some(j => j.ifRev === 'pulled'), false, 'must never queue synthetic ifRev="pulled" into Android PlainOutbox');
	assert.equal(queuedJobs.some(j => j.area === 'attachments' && j.name === 'sketch.png'), false, 'must not re-queue already-pulled picture attachments/sketch.png with ifAbsent');

	comp.setOnline(true);
	comp.drain({strictIfAbsent: true});
	const sOnline = createPlainCompanionSession({folder: dev.folder, call: comp.call});
	let finalStatus;
	for (let i = 0; i < 4; i++) {
		finalStatus = await sOnline.syncNow();
		comp.drain({strictIfAbsent: true});
		if (finalStatus.state === 'synced') break;
	}
	await sOnline.pause();

	assert.equal(finalStatus.state, 'synced', `expected synced after coming back online, got ${JSON.stringify(finalStatus)}`);
	assert.equal(comp.readRemoteText('Note-1.md'), '# Note 1\n\n![](attachments/sketch.png)\n\nEdited offline on phone.\n');
	assert.equal(comp.readRemoteText('Renamed-2.md'), '# Note 2\n\nOriginal two.\n');
	assert.equal(comp.readRemoteText('Note-2.md'), null);
	assert.equal((await dev.folder.read()).index.notes['Note-3.md']?.trashed, false);
});


test('Finding 3a: when note.md is in Trash on this device and Note.md arrives from storage, Sync receives Note.md cleanly instead of spawning Note 2.md, Note 3.md on every sync and staying stuck in taken', async t => {
	const world = otherWorld();
	const mkDav = () => createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'TrashCaseArrive/',
		authorizeEndpoint: async () => true,
	});
	const dev1 = owned('f3a-dev1'), dev2 = owned('f3a-dev2');
	t.after(async () => { await dev1.folder.close(); await dev2.folder.close(); });

	await dev2.folder.create('# old scratch\n\ndiscarded draft.\n', 'note.md');
	await trashNote(dev2, 'note.md');

	await dev1.folder.create('# Note\n\nFresh words from Dev1.\n', 'Note.md');
	const store1 = mkDav();
	await store1.destinationIdentity({create: true});
	await store1.connect();
	const s1 = createPlainSession({folder: dev1.folder, store: store1, provider: 'webdav', place: 'TrashCaseArrive', device: 'dev1'});
	await s1.connect();
	assert.equal((await s1.syncNow()).state, 'synced');
	await s1.pause();

	const store2 = mkDav();
	await store2.destinationIdentity();
	await store2.connect();
	const s2 = createPlainSession({folder: dev2.folder, store: store2, provider: 'webdav', place: 'TrashCaseArrive', device: 'dev2'});
	await s2.connect();
	const first = await s2.syncNow().catch(e => ({error: e.code || e.message}));
	const second = await s2.syncNow().catch(e => ({error: e.code || e.message}));
	await s2.pause();

	const idx2 = (await dev2.folder.read()).index;
	assert.equal(idx2.notes['Note 2.md'], undefined, `must never spawn duplicate Note 2.md, found: ${Object.keys(idx2.notes).join(', ')}`);
	assert.equal(idx2.notes['Note 3.md'], undefined, `must never spawn duplicate Note 3.md, found: ${Object.keys(idx2.notes).join(', ')}`);
	assert.equal(first.state ?? second.state, 'synced', `expected synced, got first=${JSON.stringify(first)} second=${JSON.stringify(second)}`);
	assert.equal(idx2.notes['Note.md']?.trashed, false);
	assert.equal(dev2.text('Note.md'), '# Note\n\nFresh words from Dev1.\n');
});

test('Finding 3b: on Dropbox, when a device moves note.md to Trash and syncs its deletion, and Note.md with the same words is later put back in storage, Sync restores it as Note.md and settles synced instead of spawning Note 2.md or failing taken', async t => {
	const world = otherWorld();
	const dev = owned('f3b-dev');
	t.after(async () => { await dev.folder.close(); });

	const words = '# Note\n\nShared words restored with capital N.\n';
	await dev.folder.create(words, 'note.md');
	const store = await openDropbox(world, '/CaseRestore');
	const s = createPlainSession({folder: dev.folder, store, provider: 'dropbox', place: '/CaseRestore', device: 'dev', caseInsensitive: true});
	await s.connect();
	assert.equal((await s.syncNow()).state, 'synced');

	await trashNote(dev, 'note.md');
	assert.equal((await s.syncNow()).state, 'synced');

	world.stores.dropbox.set('/caserestore/note.md', {
		id: 'id:restoredCase1',
		name: 'Note.md',
		path: '/caserestore/note.md',
		bytes: te.encode(words),
		rev: 'd0000000099',
	});

	const res = await s.syncNow();
	await s.pause();

	assert.equal(res.state, 'synced', `expected synced when Note.md returns with same words, got ${JSON.stringify(res)}`);
	const idx = (await dev.folder.read()).index;
	assert.equal(idx.notes['Note 2.md'], undefined, 'must not spawn Note 2.md');
	assert.equal(idx.notes['Note.md']?.trashed, false, 'Note.md must be live');
	assert.equal(dev.text('Note.md'), words);
});


test('Finding 4: a delete raced after census by restoring the note from storage recycle bin with the same words restores the note from Trash and settles synced instead of sticking in conflict forever', async () => {
	const remote = memoryPlainStore();
	const trashed = new Map();
	const r = await replica({
		disk: disk(),
		store: remote.store,
		canRestore: async (name, hash) => trashed.get(name)?.hash === hash,
	});
	const original = '# Note\n\nWords kept in recycle bin.\n';
	await r.save('Note.md', te.encode(original));
	await r.sync();
	assert.equal(r.status().state, 'synced');

	trashed.set('Note.md', {hash: sha256Hex(te.encode(original)), bytes: te.encode(original)});
	await r.remove('Note.md');

	const realRemove = remote.store.remove.bind(remote.store);
	let racedOnce = false;
	remote.store.remove = async (...args) => {
		if (!racedOnce && args[0] === 'Note.md') {
			racedOnce = true;
			remote.app.write('Note.md', original);
		}
		return realRemove(...args);
	};

	await r.sync();
	if (r.status().state !== 'synced') await r.sync();

	assert.equal(r.status().state, 'synced', `expected synced after restoring Note.md, got ${JSON.stringify(r.status())}`);
	assert.equal(remote.app.read('Note.md'), original, 'restored Note.md stays in storage');
	assert.equal(td.decode((await r.files())['Note.md']), original, 'Note.md is restored locally');
});
