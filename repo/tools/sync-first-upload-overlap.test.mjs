// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {otherWorld, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, metadata} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {replica} from '../notes/sync-replica.mjs';

const te = new TextEncoder();
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const M4A = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0]);

function sleep(ms, signal) {
	if (!ms) return Promise.resolve();
	return new Promise((resolve, reject) => {
		if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
		const onAbort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
		const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
		signal?.addEventListener('abort', onAbort, {once: true});
	});
}

function memDisk() {
	const map = new Map();
	return {
		keys: async () => [...map.keys()],
		get: async k => map.get(k)?.slice(),
		put: async (k, v) => { map.set(k, v.slice()); },
		delete: async k => map.delete(k),
	};
}

test('first upload overlaps independent ifAbsent puts up to TRANSFERS and keeps media-before-note and notes-before-cards order', async t => {
	const world = otherWorld();
	let activePuts = 0, peakPuts = 0;
	const putEvents = [];
	const fetch = async (input, init = {}) => {
		const url = new URL(input), method = init.method || 'GET';
		const prefix = '/rapier-notes/Notes/';
		const key = url.pathname.startsWith(prefix) ? decodeURIComponent(url.pathname.slice(prefix.length)) : null;
		const tracked = method === 'PUT' && key && !key.startsWith('.rapier-plain-check') && key !== '.rapier-sync';
		if (tracked) {
			activePuts++;
			if (activePuts > peakPuts) peakPuts = activePuts;
			putEvents.push({phase: 'start', key});
		}
		try {
			await sleep(12, init.signal);
			const res = await world.fetch(input, init);
			await sleep(12, init.signal);
			if (tracked) putEvents.push({phase: 'done', key, status: res.status});
			return res;
		} finally {
			if (tracked) activePuts--;
		}
	};

	const row = owned('overlap-order');
	t.after(() => row.folder.close());

	for (let i = 1; i <= 8; i++) {
		const pic = PNG.slice(); pic[pic.length - 1] = i;
		await row.folder.createAttachment(`pic-${i}.png`, pic, {exact: true});
	}
	for (let i = 1; i <= 4; i++) {
		const rec = M4A.slice(); rec[rec.length - 1] = i;
		await row.folder.createAudio(`Note-01.md`, '', rec, `voice-${i}.m4a`, {exact: true});
	}
	for (let i = 1; i <= 18; i++) {
		const name = `Note-${String(i).padStart(2, '0')}.md`;
		const picLink = i <= 8 ? `\n![Pic](attachments/pic-${i}.png)\n` : '';
		const recLink = i <= 4 ? `\n[Voice](audio/voice-${i}.m4a)\n` : '';
		await row.folder.create(`# Note ${i}\n\nBody ${i}.${picLink}${recLink}`, name);
		if (i === 1) await metadata(row, {pinned: true, colour: 'yellow'}, name);
	}

	const store = createS3PlainStore({
		...S3_FIXTURE, fetch, addressingStyle: 'path', folder: 'Notes',
	});
	await store.destinationIdentity({create: true});
	const session = createPlainSession({folder: row.folder, store, provider: 's3', place: 'Notes', device: 'laptop'});
	await session.connect();
	const res = await session.syncNow();
	await session.pause();

	assert.equal(res.state, 'synced');
	assert.equal(peakPuts, 6, `expected peak concurrent PUTs to reach TRANSFERS (6), got ${peakPuts}`);

	const doneIndex = key => putEvents.findIndex(e => e.phase === 'done' && e.key === key);
	const startIndex = key => putEvents.findIndex(e => e.phase === 'start' && e.key === key);

	for (let i = 1; i <= 8; i++) {
		const mediaDone = doneIndex(`attachments/pic-${i}.png`);
		const noteStart = startIndex(`Note-${String(i).padStart(2, '0')}.md`);
		assert.ok(mediaDone >= 0 && noteStart > mediaDone, `pic-${i}.png must be stored before Note-0${i}.md starts`);
	}
	for (let i = 1; i <= 4; i++) {
		const mediaDone = doneIndex(`audio/voice-${i}.m4a`);
		const noteStart = startIndex(`Note-${String(i).padStart(2, '0')}.md`);
		assert.ok(mediaDone >= 0 && noteStart > mediaDone, `voice-${i}.m4a must be stored before Note-0${i}.md starts`);
	}

	const cardsStart = startIndex('.rapier-cards.json');
	assert.ok(cardsStart >= 0, '.rapier-cards.json was uploaded');
	for (let i = 1; i <= 18; i++) {
		const noteDone = doneIndex(`Note-${String(i).padStart(2, '0')}.md`);
		assert.ok(noteDone >= 0 && cardsStart > noteDone, `.rapier-cards.json started before Note-${String(i).padStart(2, '0')}.md finished`);
	}
});

test('TRANSFER_BYTES bounds concurrent large uploads while moves, deletes and conditional replaces keep their order', async () => {
	let activeBytes = 0, peakBytes = 0, rev = 0;
	const remote = new Map(), log = [];
	const makeArea = (prefix = '') => ({
		place: 'mem:bounds',
		area: prefix ? undefined : sub => makeArea(sub + '/'),
		async list() {
			return [...remote].filter(([k]) => prefix ? k.startsWith(prefix) && !k.slice(prefix.length).includes('/') : !k.includes('/'))
				.map(([k, v]) => ({name: prefix ? k.slice(prefix.length) : k, rev: v.rev, size: v.bytes.length}));
		},
		async get(name) {
			const v = remote.get(prefix + name);
			return v ? {bytes: v.bytes.slice(), rev: v.rev} : null;
		},
		async put(name, bytes, cond) {
			const key = prefix + name;
			activeBytes += bytes.length;
			if (activeBytes > peakBytes) peakBytes = activeBytes;
			log.push((cond.ifAbsent ? 'create:' : 'replace:') + key);
			try {
				await sleep(10);
				const old = remote.get(key);
				if (cond.ifAbsent ? old : !old || old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
				const nextRev = `r${++rev}`;
				remote.set(key, {bytes: bytes.slice(), rev: nextRev});
				return {rev: nextRev};
			} finally {
				activeBytes -= bytes.length;
			}
		},
		async remove(name, cond) {
			const key = prefix + name;
			log.push('remove:' + key);
			await sleep(5);
			const old = remote.get(key);
			if (old && old.rev !== cond.ifRev) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			return remote.delete(key);
		},
	});

	const r = await replica({disk: memDisk(), store: makeArea()});
	await r.save('B-delete.md', te.encode('# Delete me\n'));
	await r.save('D-replace.md', te.encode('# Before\n'));
	await r.save('M-old.md', te.encode('# Move me\n'));
	await r.sync();
	assert.equal(r.status().state, 'synced');
	log.length = 0;
	peakBytes = 0;

	const fiveMiB1 = new Uint8Array(5 * 1024 * 1024); fiveMiB1[0] = 1;
	const fiveMiB2 = new Uint8Array(5 * 1024 * 1024); fiveMiB2[0] = 2;
	await r.save('attachments/big-1.png', fiveMiB1);
	await r.save('attachments/big-2.png', fiveMiB2);
	await r.remove('B-delete.md');
	await r.save('D-replace.md', te.encode('# After\n'));
	await r.rename('M-old.md', 'M-new.md');
	for (const n of ['A1.md', 'A2.md', 'C1.md', 'C2.md', 'E1.md']) await r.save(n, te.encode(`# ${n}\n`));

	await r.sync();
	assert.equal(r.status().state, 'synced');
	assert.ok(peakBytes <= 8 * 1024 * 1024, `expected in-flight bytes <= 8 MiB, got ${peakBytes}`);

	const idx = entry => log.indexOf(entry);
	assert.ok(idx('remove:B-delete.md') > idx('create:A1.md') && idx('remove:B-delete.md') < idx('create:C1.md'), `delete stayed in sorted order: ${log.join(', ')}`);
	assert.ok(idx('replace:D-replace.md') > idx('create:C1.md') && idx('replace:D-replace.md') < idx('create:E1.md'), `replace stayed in sorted order: ${log.join(', ')}`);
	assert.ok(idx('create:M-new.md') > idx('create:E1.md') && idx('remove:M-old.md') > idx('create:M-new.md'), `move stayed after reconcile loop and put before remove: ${log.join(', ')}`);
});

test('closing the tab halfway through an overlapped first upload and reopening loses nothing, sends nothing twice and never says synced early', async t => {
	const world = otherWorld();
	const serverPuts = new Map();
	let completedPuts = 0, cutAfter = 22, cutTriggered = false, onCut = null;
	const fetch = async (input, init = {}) => {
		const url = new URL(input), method = init.method || 'GET';
		const prefix = '/dav/Halfway/';
		const key = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length).split('/').map(decodeURIComponent).join('/') : null;
		const tracked = method === 'PUT' && key && !key.startsWith('.rapier-plain-check') && key !== '.rapier-sync';
		await sleep(8, init.signal);
		const res = await world.fetch(input, init);
		if (tracked && (res.status === 200 || res.status === 201 || res.status === 204)) {
			serverPuts.set(key, (serverPuts.get(key) || 0) + 1);
			completedPuts++;
			if (!cutTriggered && completedPuts === cutAfter) {
				cutTriggered = true;
				onCut?.();
			}
		}
		await sleep(8, init.signal);
		return res;
	};

	const writer = owned('halfway-writer'), reader = owned('halfway-reader');
	t.after(async () => { await writer.folder.close(); await reader.folder.close(); });

	for (let i = 1; i <= 8; i++) {
		const pic = PNG.slice(); pic[pic.length - 1] = i;
		await writer.folder.createAttachment(`img-${i}.png`, pic, {exact: true});
	}
	for (let i = 1; i <= 36; i++) {
		const name = `Note-${String(i).padStart(2, '0')}.md`;
		const link = i <= 8 ? `\n![](attachments/img-${i}.png)\n` : '';
		await writer.folder.create(`# Note ${i}\n\nParagraph ${i}.${link}`, name);
		if (i % 5 === 0) await metadata(writer, {pinned: true, colour: 'blue'}, name);
	}

	const mkStore = () => createWebDAVPlainStore({
		...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'Halfway/', fetch, authorizeEndpoint: async () => true,
	});
	const store1 = mkStore();
	await store1.destinationIdentity({create: true});
	const tab1 = createPlainSession({folder: writer.folder, store: store1, provider: 'webdav', place: 'Halfway', device: 'laptop'});
	await tab1.connect();

	let stopPromise;
	onCut = () => { stopPromise = tab1.pause(); };
	const firstOutcome = await tab1.syncNow().catch(err => err);
	await stopPromise;

	assert.ok(cutTriggered, 'tab closed halfway through the upload');
	assert.notEqual(firstOutcome?.state, 'synced', 'interrupted syncNow must not return synced');
	assert.notEqual(tab1.status().state, 'synced', 'status before completion must not say synced');

	onCut = null;
	const store2 = mkStore();
	await store2.destinationIdentity();
	const tab2 = createPlainSession({folder: writer.folder, store: store2, provider: 'webdav', place: 'Halfway', device: 'laptop'});
	const resumed = await tab2.syncNow();
	await tab2.pause();

	assert.equal(resumed.state, 'synced');
	assert.equal(serverPuts.size, 45, `expected 45 objects stored, got ${serverPuts.size}`);
	for (const [key, count] of serverPuts) {
		assert.equal(count, 1, `expected ${key} to be sent once, got ${count}`);
	}

	const storePeer = mkStore();
	await storePeer.destinationIdentity();
	const peer = createPlainSession({folder: reader.folder, store: storePeer, provider: 'webdav', place: 'Halfway', device: 'phone'});
	await peer.connect();
	assert.equal((await peer.syncNow()).state, 'synced');
	await peer.pause();

	const peerIndex = (await reader.folder.read()).index;
	assert.equal(Object.keys(peerIndex.notes).length, 36);
	assert.equal(peerIndex.notes['Note-05.md']?.pinned, true);
	assert.equal(peerIndex.notes['Note-05.md']?.colour, 'blue');
	for (let i = 1; i <= 8; i++) {
		assert.ok(await reader.folder.store.read(`attachments/img-${i}.png`), `missing img-${i}.png on peer`);
	}
});
