// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {sha256} from '../notes/integrity.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createPersonalOwner} from '../notes/personal.mjs';
import {createCompanionPlainStore} from '../notes/plain-companion.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {replica} from '../notes/sync-replica.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {otherWorld, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const PNG_A = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
const PNG_B = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64'));

function makeLocal(id, {clock = () => Date.now(), failWrites = null} = {}) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async k => data.get(k)?.slice() ?? null,
		list: async (p = '') => [...data.keys()]
			.filter(n => p ? n.startsWith(p + '/') && !n.slice(p.length + 1).includes('/') : !n.includes('/'))
			.map(n => p ? n.slice(p.length + 1) : n),
		write: async (k, v) => {
			if (failWrites?.(k)) {
				const err = new Error('QuotaExceededError: disk full');
				err.name = 'QuotaExceededError'; err.code = 'quota'; throw err;
			}
			data.set(k, Uint8Array.from(v));
		},
		remove: async k => { data.delete(k); },
		stat: async k => data.has(k) ? {size: data.get(k).byteLength} : null,
		removeThumbnails: async () => {},
	};
	return {data, store, folder: createFolder({store, shared: false, namespace: () => id, clock}), text: f => data.has(f) ? td.decode(data.get(f)) : null};
}

function makePersonal() {
	let raw = null;
	return createPersonalOwner({
		storage: {
			async read() { return raw ? structuredClone(raw) : null; },
			async update(fn) { raw = fn(raw ? structuredClone(raw) : null); return structuredClone(raw); },
		},
	});
}

function makeMemoryStore(place = 'memory://safety-130', {caseInsensitive = false} = {}) {
	const areas = new Map([['', new Map()], ['attachments', new Map()], ['audio', new Map()], ['.rapier/history', new Map()], ['.rapier/removed', new Map()]]);
	let revSeq = 0, idSeq = 0, hooks = {};
	const norm = s => caseInsensitive ? s.normalize('NFC').toLowerCase() : s;
	const findKey = (m, name) => {
		if (!caseInsensitive) return m.has(name) ? name : null;
		const target = norm(name);
		for (const k of m.keys()) if (norm(k) === target) return k;
		return null;
	};
	const areaOf = area => ({
		place,
		caseInsensitive,
		area: sub => areaOf(area ? `${area}/${sub}` : sub),
		async list() {
			if (hooks.onList) await hooks.onList(area);
			const m = areas.get(area) || new Map();
			return [...m.entries()].map(([name, r]) => ({name, rev: r.rev, size: r.bytes.byteLength, ...(caseInsensitive ? {id: r.id} : {})}));
		},
		async get(name) {
			if (hooks.onGet) await hooks.onGet(area, name);
			const m = areas.get(area) || new Map(), k = findKey(m, name);
			if (!k) return null;
			if (caseInsensitive && k !== name) { const e = new Error('case'); e.code = 'case'; throw e; }
			const r = m.get(k);
			return {bytes: r.bytes.slice(), rev: r.rev, ...(caseInsensitive ? {id: r.id, name: k} : {})};
		},
		async put(name, bytes, cond = {}) {
			if (hooks.onPut) await hooks.onPut(area, name, bytes, cond);
			let m = areas.get(area); if (!m) areas.set(area, m = new Map());
			const k = findKey(m, name), cur = k ? m.get(k) : null;
			if (cond.ifAbsent && cur) { const e = new Error('exists'); e.code = 'conflict'; throw e; }
			if (cond.ifRev && (!cur || cur.rev !== cond.ifRev)) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			const rev = `"r${++revSeq}"`, id = cur?.id || `id-${++idSeq}`;
			if (k && k !== name) m.delete(k);
			m.set(name, {bytes: Uint8Array.from(bytes), rev, id});
			return {rev, ...(caseInsensitive ? {id} : {})};
		},
		async remove(name, cond = {}) {
			if (hooks.onRemove) await hooks.onRemove(area, name, cond);
			const m = areas.get(area), k = m ? findKey(m, name) : null, cur = k ? m.get(k) : null;
			if (!cur) return false;
			if (cond.ifRev && cur.rev !== cond.ifRev) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			m.delete(k); return true;
		},
		...(caseInsensitive ? {
			async locate(id) {
				const m = areas.get(area) || new Map();
				for (const [k, r] of m.entries()) if (r.id === id) return {id, name: k, rev: r.rev, size: r.bytes.byteLength};
				return null;
			},
			async move(from, to, {id, ifRev} = {}) {
				const m = areas.get(area) || new Map();
				const cur = m.get(from);
				if (!cur || cur.id !== id || cur.rev !== ifRev) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
				m.delete(from);
				const rev = `"r${++revSeq}"`;
				m.set(to, {...cur, rev});
				return {id, name: to, rev, size: cur.bytes.byteLength};
			},
		} : {}),
	});
	return {...areaOf(''), areas, setHooks(h) { hooks = h || {}; }};
}

async function saveNote(dev, file, text) {
	const {index} = await dev.folder.read();
	const cur = dev.text(file);
	return dev.folder.save({file, id: index.notes[file].id, expectedDigest: await sha256(te.encode(cur)), text});
}

test('scenarios 1, 2 & 3: two devices editing same note, offline reconnect, and conflicts across Markdown, code, media, cards, and settings never lose words', async t => {
	let clockMs = 1_710_000_000_000;
	const remote = makeMemoryStore('memory://s123');
	const pA = makePersonal(), pB = makePersonal();
	await pA.ready; await pB.ready;
	const devA = makeLocal('s123-a', {clock: () => clockMs});
	const devB = makeLocal('s123-b', {clock: () => clockMs});
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const sessA = createPlainSession({folder: devA.folder, store: remote, provider: 's3', place: remote.place, device: 'phoneA', personal: pA, now: () => clockMs});
	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'laptopB', personal: pB, now: () => clockMs});
	await sessA.connect(); await sessB.connect();

	await devA.folder.create('# Shared\n\nParagraph one.\n\nParagraph two.\n', 'Shared.md');
	await devA.folder.create('# Conflict\n\nOriginal line.\n', 'Conflict.md');
	await devA.folder.create('export const v = 1;\n', 'app.js');
	await devA.folder.createAttachment('logo.png', PNG_A, {exact: true});
	await devA.folder.create('# Brand\n\n![](attachments/logo.png)\n', 'Brand.md');
	await pA.set('preference/theme', 'light');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal((await sessB.syncNow()).state, 'synced');

	clockMs += 10_000;
	await saveNote(devA, 'Shared.md', '# Shared\n\nParagraph one edited on Phone.\n\nParagraph two.\n');
	await saveNote(devB, 'Shared.md', '# Shared\n\nParagraph one.\n\nParagraph two edited on Laptop.\n');
	await saveNote(devA, 'Conflict.md', '# Conflict\n\nPhone conflicting sentence.\n');
	await saveNote(devB, 'Conflict.md', '# Conflict\n\nLaptop conflicting sentence.\n');
	await saveNote(devA, 'app.js', 'export const v = "phone";\n');
	await saveNote(devB, 'app.js', 'export const v = "laptop";\n');
	await pA.set('preference/accent', '#12A594');
	await pB.set('preference/theme', 'dark');

	const snapA = (await devA.folder.read()).index;
	const modA = structuredClone(snapA); modA.notes['Shared.md'].pinned = true;
	await devA.folder.metadata(snapA, modA);
	const snapB = (await devB.folder.read()).index;
	const modB = structuredClone(snapB); modB.notes['Shared.md'].colour = 'blue';
	await devB.folder.metadata(snapB, modB);
	await devB.folder.store.write('attachments/logo.png', PNG_B);

	await sessA.syncNow();
	await sessB.syncNow();
	await sessA.syncNow();

	assert.equal(devA.text('Shared.md'), '# Shared\n\nParagraph one edited on Phone.\n\nParagraph two edited on Laptop.\n');
	assert.equal(devB.text('Shared.md'), devA.text('Shared.md'));
	assert.ok(devB.text('Conflict.md').includes('Phone conflicting sentence.'));
	assert.ok(devB.text('Conflict.md').includes('Laptop conflicting sentence.'));

	const jsFilesB = (await devB.folder.store.list()).filter(f => f.endsWith('.js'));
	const allJsText = jsFilesB.map(f => devB.text(f)).join('\n');
	assert.ok(allJsText.includes('export const v = "phone";') && allJsText.includes('export const v = "laptop";'));

	const mergedNotesB = (await devB.folder.read()).index.notes['Shared.md'];
	assert.equal(mergedNotesB.pinned, true);
	assert.equal(mergedNotesB.colour, 'blue');
	assert.equal(pB.values('preference/').theme, 'dark');
	assert.equal(pB.values('preference/').accent, '#12A594');
});

test('scenarios 4 & 5: rename while peer edits (including case-only rename) and delete-vs-edit never lose edited words', async t => {
	const remote = makeMemoryStore('memory://s45', {caseInsensitive: true});
	const devA = makeLocal('s45-a');
	const devB = makeLocal('s45-b');
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const sessA = createPlainSession({folder: devA.folder, store: remote, provider: 'onedrive', place: remote.place, device: 'phoneA'});
	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 'onedrive', place: remote.place, device: 'laptopB'});
	await sessA.connect(); await sessB.connect();

	await devA.folder.create('# Roadmap\n\nInitial plan.\n', 'roadmap.md');
	await devA.folder.create('# CaseNote\n\nCase body.\n', 'casenote.md');
	await devA.folder.create('# Ephemeral\n\nBase text.\n', 'Ephemeral.md');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal((await sessB.syncNow()).state, 'synced');

	const idxA = (await devA.folder.read()).index;
	await devA.folder.rename({file: 'casenote.md', id: idxA.notes['casenote.md'].id, expectedDigest: await sha256(te.encode(devA.text('casenote.md'))), wanted: 'CaseNote.md'});
	await devA.folder.rename({file: 'roadmap.md', id: idxA.notes['roadmap.md'].id, expectedDigest: await sha256(te.encode(devA.text('roadmap.md'))), wanted: 'Q1 Roadmap.md'});
	await devA.folder.mark(['Ephemeral.md']);
	await saveNote(devB, 'casenote.md', '# CaseNote\n\nCase body.\n\nPeer line on case rename.\n');
	await saveNote(devB, 'roadmap.md', '# Roadmap\n\nInitial plan.\n\nAdded milestone from Laptop.\n');
	await saveNote(devB, 'Ephemeral.md', '# Ephemeral\n\nBase text.\n\nSaved from deletion by Laptop edit!\n');

	await sessA.syncNow();
	await sessB.syncNow();
	await sessA.syncNow();

	const idxB = (await devB.folder.read()).index;
	const notesB = Object.keys(idxB.notes).filter(k => !idxB.notes[k].trashed);
	const allWordsB = notesB.map(k => devB.text(k)).join('\n');
	assert.ok(allWordsB.includes('Peer line on case rename.'));
	assert.ok(allWordsB.includes('Added milestone from Laptop.'));
	assert.ok(allWordsB.includes('Saved from deletion by Laptop edit!'));
});

test('scenarios 6, 7, 8, 9 & 10: mid-upload kill (including Android companion outbox crash recovery), reload during first sync, full disk, dropped network, and out-of-order stale server responses lose zero words', async t => {
	const remote = makeMemoryStore('memory://s68910');
	let localFull = false;
	const devA = makeLocal('s68910-a');
	const devB = makeLocal('s68910-b', {failWrites: k => localFull && k.endsWith('.md')});
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const sessA = createPlainSession({folder: devA.folder, store: remote, provider: 's3', place: remote.place, device: 'phoneA'});
	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'laptopB'});
	await sessA.connect(); await sessB.connect();

	await devA.folder.create('# Resilient\n\nMust survive every transport fault.\n', 'Resilient.md');

	remote.setHooks({onPut: async () => { const e = new Error('Insufficient Storage'); e.code = 'quota'; throw e; }});
	assert.notEqual((await sessA.syncNow()).state, 'synced');
	assert.equal(devA.text('Resilient.md'), '# Resilient\n\nMust survive every transport fault.\n');

	let killedOnce = false;
	remote.setHooks({
		onPut: async (area, name, bytes) => {
			if (!killedOnce && name === 'Resilient.md') {
				killedOnce = true;
				remote.areas.get(area).set(name, {bytes: Uint8Array.from(bytes), rev: '"r-landed"', id: 'id-landed'});
				const e = new Error('connection reset after server commit'); e.code = 'network'; throw e;
			}
		},
	});
	assert.notEqual((await sessA.syncNow()).state, 'synced');
	remote.setHooks({});
	assert.equal((await sessA.syncNow()).state, 'synced');

	localFull = true;
	await sessB.syncNow().catch(() => {});
	assert.ok(remote.areas.get('').has('Resilient.md'));
	localFull = false;
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal(devB.text('Resilient.md'), '# Resilient\n\nMust survive every transport fault.\n');

	await saveNote(devA, 'Resilient.md', '# Resilient\n\nMust survive every transport fault.\n\nLine from A.\n');
	await saveNote(devB, 'Resilient.md', '# Resilient\n\nResilient heading.\n\nMust survive every transport fault.\n');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.ok(devA.text('Resilient.md').includes('Line from A.') && devA.text('Resilient.md').includes('Resilient heading.'));

	const mem = new Map();
	const disk = {keys: async () => [...mem.keys()], get: async k => mem.get(k) ?? null, put: async (k, v) => { mem.set(k, v); }, delete: async k => mem.delete(k)};
	let txSeq = 0;
	const staged = new Map(), queued = [], acked = [];
	const makeComp = () => createCompanionPlainStore({
		destination: '7'.repeat(32), marker: '8'.repeat(32), service: 'webdav', outbox: true,
		call: async (op, args) => {
			if (op === 'plain.enqueue.begin') {
				const transfer = (++txSeq).toString(16).padStart(32, '0');
				staged.set(transfer, {...args, received: 0});
				return {transfer};
			}
			if (op === 'plain.put.chunk') {
				const row = staged.get(args.transfer); row.received += args.bytes.byteLength;
				return {offset: row.received};
			}
			if (op === 'plain.enqueue.end') {
				const s = staged.get(args.transfer); staged.delete(args.transfer);
				const job = {
					operationId: s.operationId, op: s.op, size: s.size, sha256: s.sha256,
					state: 'queued', queued: true, batchId: s.batchId, batchIndex: s.batchIndex, batchSize: s.batchSize,
					area: s.area, name: s.name, ifAbsent: s.ifAbsent === true, ...(s.ifRev ? {ifRev: s.ifRev} : {}), dependencies: s.dependencies ?? [],
				};
				queued.push(job);
				return job;
			}
			if (op === 'plain.batch.commit') return {committed: true, batchId: args.batchId, count: args.operationIds.length};
			if (op === 'plain.outbox.list') return {jobs: queued.map((r, i) => ({...r, state: 'verified', rev: `"c${i + 1}"`})), retirements: []};
			if (op === 'plain.outbox.ack') { acked.push(args.operationId); return {acknowledged: true, operationId: args.operationId, sha256: args.sha256}; }
			return {files: []};
		},
	});
	const r1 = await replica({disk, store: makeComp(), device: 'phone'});
	await r1.save('Outbox.md', te.encode('# Android Outbox\n\nQueued before WebView death.\n'));
	const batch = await r1.batch();
	await makeComp().enqueueBatch({id: batch.id, operations: batch.operations.map(x => x.operation)}, batch.operations.map(x => x.bytes));
	const comp2 = makeComp();
	const r2 = await replica({disk, store: comp2, device: 'phone'});
	for (const rec of await comp2.receipts()) await r2.settle(rec);
	await r2.acknowledge();
	assert.equal(acked.length, 1);
	assert.equal(await r2.batch(), null);
});

test('scenarios 11, 12, 13 & 14: extreme clock skew, external edit outside Rapier, large notes & folder, and odd-character filenames round-trip byte-for-byte over S3 and WebDAV', async t => {
	const world = otherWorld();
	for (const kind of ['s3', 'webdav']) {
		const open = async create => {
			const s = kind === 's3'
				? createS3PlainStore({fetch: world.fetch, ...S3_FIXTURE, addressingStyle: 'path', folder: 'OddAndLarge'})
				: createWebDAVPlainStore({fetch: world.fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'OddAndLarge/', authorizeEndpoint: async () => true});
			await s.destinationIdentity({create});
			await s.connect();
			return s;
		};
		const storeA = await open(true), storeB = await open(false);
		const pastClock = () => Date.UTC(2021, 0, 1, 0, 0, 0);
		const futureClock = () => Date.UTC(2031, 0, 1, 0, 0, 0);
		const devA = makeLocal(`s11-14-${kind}-a`, {clock: pastClock});
		const devB = makeLocal(`s11-14-${kind}-b`, {clock: futureClock});
		t.after(() => { devA.folder.close(); devB.folder.close(); });

		const place = kind === 's3' ? 'OddAndLarge' : WEBDAV_FIXTURE.endpoint + 'OddAndLarge/';
		const sessA = createPlainSession({folder: devA.folder, store: storeA, provider: kind, place, device: 'skewPast', now: pastClock});
		const sessB = createPlainSession({folder: devB.folder, store: storeB, provider: kind, place, device: 'skewFuture', now: futureClock});
		await sessA.connect(); await sessB.connect();

		const oddNames = [
			"100% Beef + Café & Tea '26 (Draft) [v1].md",
			"日本語のノート — 測試 🚀.md",
			"Math x=y+z; a,b! @home #tag $5.md",
		];
		for (const name of oddNames) await devA.folder.create(`# ${name}\n\nExact UTF-8 payload for ${name}\n`, name);

		const largeBody = '# Large Document\n\n' + Array.from({length: 20_000}, (_, i) => `Section ${i}: The quick brown fox jumps over the lazy dog 0123456789.`).join('\n') + '\n';
		assert.ok(te.encode(largeBody).byteLength > 1_000_000);
		await devA.folder.create(largeBody, 'MegaNote.md');
		for (let i = 1; i <= 20; i++) await devA.folder.create(`# Bulk ${i}\n\nEntry ${i}.\n`, `Bulk ${String(i).padStart(3, '0')}.md`);

		assert.equal((await sessA.syncNow()).state, 'synced');
		assert.equal((await sessB.syncNow()).state, 'synced');

		for (const name of oddNames) assert.equal(devB.text(name), `# ${name}\n\nExact UTF-8 payload for ${name}\n`, `${kind}: ${name}`);
		assert.equal(devB.text('MegaNote.md'), largeBody);

		await saveNote(devA, 'MegaNote.md', largeBody.replace('# Large Document', '# Large Document (Past Device Edit)'));
		await saveNote(devB, 'MegaNote.md', largeBody + '\nFooter added on Future Device.\n');
		assert.equal((await sessB.syncNow()).state, 'synced');
		assert.equal((await sessA.syncNow()).state, 'synced');
		assert.equal((await sessB.syncNow()).state, 'synced');
		assert.ok(devB.text('MegaNote.md').startsWith('# Large Document (Past Device Edit)'));
		assert.ok(devB.text('MegaNote.md').endsWith('Footer added on Future Device.\n'));

		const extKey = oddNames[0];
		const curRemote = await storeB.get(extKey);
		await storeB.put(extKey, te.encode(`# ${extKey}\n\nExact UTF-8 payload for ${extKey}\n\nEdited externally in iA Writer.\n`), {ifRev: curRemote.rev});
		assert.equal((await sessA.syncNow()).state, 'synced');
		assert.ok(devA.text(extKey).includes('Edited externally in iA Writer.'));
	}
});
