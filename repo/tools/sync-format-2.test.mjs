// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {replica} from '../notes/sync-replica.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const gitBlob = bytes => createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), Buffer.from(bytes)])).digest('hex');

const COMMENTS_V2 = '# Review\n\nFirst section.\n\n<!-- md-comments:v2 {"schema":2,"anchors":[{"at":10,"id":"t1"}]} -->\n';
const CONFLICT_V2 = '# Draft\n\n<!-- note-conflict:v2 {"id":"c1","mode":"split"} -->\nLeft\n===\nRight\n<!-- /note-conflict:v2 -->\n';
const NEIGHBOR = '# Neighbor\n\nOrdinary readable note.\n';
const BAD_UTF8 = Uint8Array.of(0x23, 0x20, 0xff, 0xfe, 0x80, 0x0a);
const SURROGATE_UTF8 = Uint8Array.of(0x23, 0x20, 0xed, 0xa0, 0x80, 0x0a);

function memoryDisk() {
	const data = new Map();
	return {
		async get(k) { return data.get(k)?.slice(); },
		async put(k, v) { data.set(k, v.slice()); },
		async delete(k) { return data.delete(k); },
		async keys(p = '') { return [...data.keys()].filter(k => k.startsWith(p)); },
	};
}

function memoryStore(place = 'fmt2:store') {
	const rows = new Map();
	let seq = 0;
	const fault = code => Object.assign(new Error(code), {code});
	const writeRaw = (full, bytes) => {
		const rev = 'rev-' + (++seq);
		rows.set(full, {rev, bytes: bytes.slice()});
		return {rev};
	};
	const view = (area = '') => ({
		place,
		area: area ? undefined : sub => view(sub),
		async list() {
			const out = [];
			for (const [full, row] of rows) {
				const s = full.indexOf('/'), ra = s < 0 ? '' : full.slice(0, s), leaf = s < 0 ? full : full.slice(s + 1);
				if (ra === area && !leaf.includes('/')) out.push({name: leaf, rev: row.rev, size: row.bytes.length});
			}
			return out;
		},
		async get(leaf) {
			const full = area ? area + '/' + leaf : leaf, r = rows.get(full);
			return r ? {rev: r.rev, bytes: r.bytes.slice()} : null;
		},
		async put(leaf, bytes, cond = {}) {
			const full = area ? area + '/' + leaf : leaf, prior = rows.get(full);
			if (cond.ifAbsent ? prior : !prior || prior.rev !== cond.ifRev) throw fault('conflict');
			return writeRaw(full, bytes);
		},
		async remove(leaf, cond = {}) {
			const full = area ? area + '/' + leaf : leaf, prior = rows.get(full);
			if (!prior) return false;
			if (prior.rev !== cond.ifRev) throw fault('conflict');
			rows.delete(full);
			return true;
		},
	});
	return {store: view(''), rows, writeRaw};
}

test('notes failing UTF-8 or surrogate decode hold only themselves with unreadable while neighbors settle in both directions', async () => {
	{
		const remote = memoryStore('fmt2:decode-pull');
		remote.writeRaw('BadUtf8.md', BAD_UTF8);
		remote.writeRaw('Surrogate.md', SURROGATE_UTF8);
		remote.writeRaw('Neighbor.md', te.encode(NEIGHBOR));
		const r = await replica({disk: memoryDisk(), store: remote.store, device: 'phone'});
		await r.save('LocalOk.md', te.encode('# Local\n\nFine.\n'));
		await r.sync();

		assert.equal(r.status().state, 'attention');
		assert.deepEqual(
			[...r.status().attention].sort((a, b) => a.name.localeCompare(b.name)),
			[{name: 'BadUtf8.md', reason: 'unreadable'}, {name: 'Surrogate.md', reason: 'unreadable'}],
		);
		const local = await r.files();
		assert.deepEqual(Object.keys(local).sort(), ['LocalOk.md', 'Neighbor.md']);
		assert.equal(td.decode(local['Neighbor.md']), NEIGHBOR);
		assert.deepEqual(remote.rows.get('BadUtf8.md').bytes, BAD_UTF8);
		assert.deepEqual(remote.rows.get('Surrogate.md').bytes, SURROGATE_UTF8);
		assert.equal(td.decode(remote.rows.get('LocalOk.md').bytes), '# Local\n\nFine.\n');
	}

	{
		const remote = memoryStore('fmt2:decode-push');
		remote.writeRaw('RemoteOk.md', te.encode('# Remote\n\nFine.\n'));
		const r = await replica({disk: memoryDisk(), store: remote.store, device: 'phone'});
		await r.save('BadUtf8.md', BAD_UTF8);
		await r.save('Surrogate.md', SURROGATE_UTF8);
		await r.save('Neighbor.md', te.encode(NEIGHBOR));
		await r.sync();

		assert.equal(r.status().state, 'attention');
		assert.deepEqual(
			[...r.status().attention].sort((a, b) => a.name.localeCompare(b.name)),
			[{name: 'BadUtf8.md', reason: 'unreadable'}, {name: 'Surrogate.md', reason: 'unreadable'}],
		);
		const local = await r.files();
		assert.deepEqual(local['BadUtf8.md'], BAD_UTF8);
		assert.deepEqual(local['Surrogate.md'], SURROGATE_UTF8);
		assert.equal(td.decode(local['RemoteOk.md']), '# Remote\n\nFine.\n');
		assert.equal(remote.rows.has('BadUtf8.md'), false);
		assert.equal(remote.rows.has('Surrogate.md'), false);
		assert.equal(td.decode(remote.rows.get('Neighbor.md').bytes), NEIGHBOR);
	}
});

test('quoted v2 markers inside fenced, tilde, list-indented, 4-space indented, and inline code stay inert', async () => {
	const remote = memoryStore('fmt2:code-inert');
	const doc = [
		'# Quoted Markup Examples',
		'',
		'Inline `<!-- md-comments:v2 {"schema":2} -->` and `<!-- note-conflict:v2 {"id":"0"} -->` stay inert.',
		'',
		'~~~html',
		'<!-- md-comments:v2 {"schema":2} -->',
		'<!-- note-conflict:v2 {"id":"0"} -->',
		'~~~',
		'',
		'- List item:',
		'',
		'  ```markdown',
		'  <!-- md-comments:v2 {"schema":2} -->',
		'  <!-- note-conflict:v2 {"id":"0"} -->',
		'  ```',
		'',
		'Indented block:',
		'',
		'    <!-- md-comments:v2 {"schema":2} -->',
		'    <!-- note-conflict:v2 {"id":"0"} -->',
		'',
	].join('\n');
	const r = await replica({disk: memoryDisk(), store: remote.store, device: 'phone'});
	await r.save('Examples.md', te.encode(doc));
	await r.sync();
	assert.equal(r.status().state, 'synced');
	assert.deepEqual(r.status().attention, []);
	assert.equal(td.decode(remote.rows.get('Examples.md').bytes), doc);
});

test('batch planning, atomic cohort commit, and companion outbox hold unsupported or undecodable notes without queueing them', async t => {
	{
		const remote = memoryStore('fmt2:batch-plan');
		const r = await replica({disk: memoryDisk(), store: remote.store, device: 'phone'});
		await r.save('CommentsV2.md', te.encode(COMMENTS_V2));
		await r.save('Broken.md', BAD_UTF8);
		await assert.rejects(r.batch(), err => ['newer', 'unreadable'].includes(err.code));
		assert.equal(r.status().state, 'attention');
		assert.deepEqual(
			[...r.status().attention].sort((a, b) => a.name.localeCompare(b.name)),
			[{name: 'Broken.md', reason: 'unreadable'}, {name: 'CommentsV2.md', reason: 'newer'}],
		);
		assert.deepEqual(r.snapshot().pending, {});
		assert.equal(r.snapshot().batch, undefined);
	}

	{
		const files = new Map();
		let head = '1'.repeat(40), commitSeq = 1;
		const atomicStore = {
			place: 'github:42:main:notes',
			get observedHead() { return head; },
			area: sub => ({
				async list() {
					return [...files.entries()].filter(([k]) => k.startsWith(sub + '/')).map(([k, v]) => ({
						name: k.slice(sub.length + 1), rev: gitBlob(v), size: v.length,
					}));
				},
				async get(leaf) {
					const b = files.get(sub + '/' + leaf);
					return b ? {rev: gitBlob(b), bytes: b.slice()} : null;
				},
			}),
			async list() {
				return [...files.entries()].filter(([k]) => !k.includes('/')).map(([k, v]) => ({
					name: k, rev: gitBlob(v), size: v.length,
				}));
			},
			async get(leaf) {
				const b = files.get(leaf);
				return b ? {rev: gitBlob(b), bytes: b.slice()} : null;
			},
			async commitBatch(manifest, bodies) {
				assert.equal(manifest.expectedHead, head);
				const receipts = [];
				for (let i = 0; i < manifest.operations.length; i++) {
					const op = manifest.operations[i], body = bodies[i];
					const key = op.area === 'notes' ? op.name : op.area + '/' + op.name;
					files.set(key, body.slice());
					receipts.push({id: op.id, rev: gitBlob(body), sha256: op.sha256});
				}
				head = String(++commitSeq).padStart(40, '0');
				return {id: manifest.id, place: manifest.place, expectedHead: manifest.expectedHead, commit: head, tree: 'b'.repeat(40), receipts};
			},
		};
		const r = await replica({disk: memoryDisk(), store: atomicStore, device: 'phone'});
		await r.save('CommentsV2.md', te.encode(COMMENTS_V2));
		await r.save('ConflictV2.md', te.encode(CONFLICT_V2));
		await r.save('Broken.md', BAD_UTF8);
		await r.save('Neighbor.md', te.encode(NEIGHBOR));
		await r.sync();

		assert.equal(r.status().state, 'attention');
		assert.deepEqual(
			[...r.status().attention].sort((a, b) => a.name.localeCompare(b.name)),
			[
				{name: 'Broken.md', reason: 'unreadable'},
				{name: 'CommentsV2.md', reason: 'newer'},
				{name: 'ConflictV2.md', reason: 'newer'},
			],
		);
		assert.deepEqual([...files.keys()], ['Neighbor.md']);
		assert.equal(td.decode(files.get('Neighbor.md')), NEIGHBOR);
	}

	{
		const DESTINATION = '6'.repeat(32), MARKER = '8'.repeat(32);
		const jobs = new Map(), bodies = new Map(), transfers = new Map(), remote = new Map();
		let serial = 0, revSeq = 0;
		const writeRemote = (area, name, raw) => {
			const buf = Uint8Array.from(typeof raw === 'string' ? te.encode(raw) : raw);
			const row = {bytes: buf, sha256: sha256(buf), rev: '"r' + (++revSeq) + '"'};
			remote.set(area + '/' + name, row);
			return row;
		};
		const receipt = r => ({
			operationId: r.operationId, op: r.op, size: r.size, sha256: r.sha256, state: r.state,
			batchId: r.batchId, batchIndex: r.batchIndex, batchSize: r.batchSize, queued: r.state === 'queued',
			...(r.rev ? {rev: r.rev} : {}),
		});
		const drain = () => {
			for (const job of jobs.values()) {
				if (job.state !== 'queued') continue;
				const saved = writeRemote(job.area, job.name, bodies.get(job.operationId));
				job.state = 'verified';
				job.rev = saved.rev;
			}
		};
		async function call(method, args = {}) {
			if (method === 'status') return {state: 'ready', listing: false, ready: true};
			if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: DESTINATION, service: 'webdav', marker: MARKER}]};
			if (method === 'pause' || method === 'cancel' || method === 'plain.get.end') return {};
			if (method === 'resume') return {verifiedObjects: 0, keptObjects: 0};
			if (method === 'plain.list') {
				const prefix = args.area + '/';
				return {files: [...remote.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({name: k.slice(prefix.length), rev: v.rev, size: v.bytes.length}))};
			}
			if (method === 'plain.get.begin') {
				const found = remote.get(args.area + '/' + args.name);
				if (!found) return {missing: true};
				const transfer = (++serial).toString(16).padStart(32, '0');
				transfers.set(transfer, {bytes: found.bytes});
				return {transfer, rev: found.rev, size: found.bytes.length, sha256: found.sha256};
			}
			if (method === 'plain.get.chunk') {
				const held = transfers.get(args.transfer);
				return {offset: args.offset, bytes: held.bytes.slice(args.offset, args.offset + args.size)};
			}
			if (method === 'plain.outbox.list') {
				return {
					jobs: [...jobs.values()].filter(r => r.state !== 'acknowledged').map(r => ({
						operationId: r.operationId, op: r.op, size: r.size, sha256: r.sha256, state: r.state,
						batchId: r.batchId, batchIndex: r.batchIndex, batchSize: r.batchSize, queued: r.state === 'queued',
						...(r.rev ? {rev: r.rev} : {}), area: r.area, name: r.name, ifAbsent: r.ifAbsent === true,
						...(r.ifRev ? {ifRev: r.ifRev} : {}), dependencies: structuredClone(r.dependencies || []),
					})),
					retirements: [],
				};
			}
			if (method === 'plain.enqueue.begin') {
				const transfer = (++serial).toString(16).padStart(32, '0');
				transfers.set(transfer, {binding: structuredClone(args), chunks: [], length: 0});
				return {transfer};
			}
			if (method === 'plain.put.chunk') {
				const held = transfers.get(args.transfer);
				held.chunks.push(Uint8Array.from(args.bytes));
				held.length += args.bytes.length;
				return {offset: held.length};
			}
			if (method === 'plain.enqueue.end') {
				const held = transfers.get(args.transfer);
				const row = {...held.binding, state: 'staged'};
				bodies.set(row.operationId, new Uint8Array(Buffer.concat(held.chunks)));
				jobs.set(row.operationId, row);
				return receipt(row);
			}
			if (method === 'plain.batch.commit') {
				for (const id of args.operationIds) jobs.get(id).state = 'queued';
				return {batchId: args.batchId, committed: true, count: args.operationIds.length};
			}
			if (method === 'plain.outbox.ack') {
				jobs.get(args.operationId).state = 'acknowledged';
				return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
			}
			throw new Error('unexpected companion call: ' + method);
		}

		const row = owned('fmt2-companion');
		t.after(() => row.folder.close());
		await row.folder.create(COMMENTS_V2, 'CommentsV2.md');
		await row.folder.create(CONFLICT_V2, 'ConflictV2.md');
		await row.folder.create(NEIGHBOR, 'Neighbor.md');
		writeRemote('notes', 'StoreUnsupported.md', COMMENTS_V2);
		writeRemote('notes', 'StoreNeighbor.md', '# Store Neighbor\n\nFrom store.\n');

		const open = () => createPlainCompanionSession({folder: row.folder, call, now: () => 1776168000000});
		const first = await open().connect(DESTINATION);
		assert.equal(first.state, 'attention');
		await open().handoffLocal();
		drain();
		const settled = await open().syncNow();
		assert.equal(settled.state, 'attention');
		assert.deepEqual(
			[...settled.attention].sort((a, b) => a.name.localeCompare(b.name)),
			[
				{name: 'CommentsV2.md', reason: 'newer'},
				{name: 'ConflictV2.md', reason: 'newer'},
				{name: 'StoreUnsupported.md', reason: 'newer'},
			],
		);
		assert.equal(remote.has('notes/CommentsV2.md'), false, 'CommentsV2.md never published through outbox');
		assert.equal(remote.has('notes/ConflictV2.md'), false, 'ConflictV2.md never published through outbox');
		assert.equal(td.decode(remote.get('notes/Neighbor.md').bytes), NEIGHBOR);
		assert.equal(row.text('StoreNeighbor.md'), '# Store Neighbor\n\nFrom store.\n');
		assert.equal((await row.folder.read()).index.notes['StoreUnsupported.md'], undefined);
	}
});

test('unknown conflict v1 metadata preserves one-sided values byte-identically across side orders and holds competing values untouched', async () => {
	const {mergeText} = await import('../kit/ledger/text-merge.mjs');
	const envOneSided = [
		'<!-- note-conflict:v1 {"id":"0","variants":[{"device":"files","length":13,"at":1776168000000},{"device":"laptop","length":14,"at":1776168000500}],"origin":"ios-2.0"} -->',
		'',
		'**Version from files**',
		'',
		'```markdown',
		'Store draft.',
		'```',
		'',
		'**Version from laptop**',
		'',
		'```markdown',
		'Laptop draft.',
		'```',
		'',
		'<!-- /note-conflict:v1 -->',
		'',
	].join('\n');
	const plainThird = 'Phone third draft.\n';

	const forward = mergeText(null, plainThird, envOneSided, {oursId: 'phone', theirsId: 'files'});
	const reverse = mergeText(null, envOneSided, plainThird, {oursId: 'files', theirsId: 'phone'});
	assert.equal(forward.text, reverse.text, 'both side orders produce byte-identical text');

	const envCompeting = envOneSided
		.replace('"at":1776168000000', '"at":1776168001000')
		.replace('"origin":"ios-2.0"', '"origin":"android-2.0"');
	assert.throws(() => mergeText(null, envOneSided, envCompeting, {oursId: 'phone', theirsId: 'files'}), {code: 'conflict'});
	assert.throws(() => mergeText(null, envCompeting, envOneSided, {oursId: 'files', theirsId: 'phone'}), {code: 'conflict'});

	const envAlpha = envOneSided.replace('"origin":"ios-2.0"', '"alpha":1');
	const envBeta = envOneSided.replace('"origin":"ios-2.0"', '"beta":2').replace('Laptop draft.', 'Tablet draft.');
	assert.throws(() => mergeText(null, envAlpha, envBeta, {oursId: 'phone', theirsId: 'files'}), {code: 'conflict'});
	assert.throws(() => mergeText(null, envBeta, envAlpha, {oursId: 'files', theirsId: 'phone'}), {code: 'conflict'});
});

test('competing unknown fields or non-note entries in .rapier-cards.json hold untouched in both side orders', async () => {
	const baseCards = JSON.stringify({
		version: 1,
		notes: {'Alpha.md': {at: 100, pinned: false, colour: '', category: '', archived: false, order: 'V'}},
		sections: {at: 100, list: []},
	});
	const cardsA = JSON.stringify({
		version: 1,
		notes: {
			'Alpha.md': {at: 200, pinned: true, colour: '', category: '', archived: false, order: 'V', icon: 'star'},
			'Board.canvas': {at: 180, zoom: 2},
		},
		sections: {at: 200, list: [], icons: {Next: 'bolt'}},
		workspace: {grid: true},
	});
	const cardsB = JSON.stringify({
		version: 1,
		notes: {
			'Alpha.md': {at: 300, pinned: false, colour: 'blue', category: '', archived: false, order: 'V', icon: 'moon'},
			'Board.canvas': {at: 290, zoom: 4},
		},
		sections: {at: 300, list: [], icons: {Next: 'flame'}},
		workspace: {grid: false},
	});

	for (const [label, localText, remoteText] of [
		['order-a', cardsA, cardsB],
		['order-b', cardsB, cardsA],
	]) {
		const remote = memoryStore('fmt2:cards-' + label);
		remote.writeRaw('Alpha.md', te.encode('Alpha.\n'));
		remote.writeRaw('.rapier-cards.json', te.encode(baseCards));
		const r = await replica({disk: memoryDisk(), store: remote.store, device: 'phone'});
		await r.save('Alpha.md', te.encode('Alpha.\n'));
		await r.save('.rapier-cards.json', te.encode(baseCards));
		await r.sync();
		assert.equal(r.status().state, 'synced');

		await r.save('.rapier-cards.json', te.encode(localText));
		await r.save('Neighbor.md', te.encode(NEIGHBOR));
		const putRev = remote.writeRaw('.rapier-cards.json', te.encode(remoteText)).rev;
		await r.sync();

		assert.equal(r.status().state, 'attention', label + ' holds cards');
		assert.deepEqual(r.status().attention, [{name: '.rapier-cards.json', reason: 'conflict'}]);
		assert.equal(td.decode((await r.files())['.rapier-cards.json']), localText, label + ' keeps exact local cards');
		assert.equal(td.decode(remote.rows.get('.rapier-cards.json').bytes), remoteText, label + ' keeps exact remote cards');
		assert.equal(remote.rows.get('.rapier-cards.json').rev, putRev, label + ' leaves remote rev untouched');
		assert.equal(td.decode(remote.rows.get('Neighbor.md').bytes), NEIGHBOR, label + ' neighbor settles');
	}
});
