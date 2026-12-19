// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test, {after} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import {owned, edit, metadata, contentHash, pendingStorage} from './witnesses/_notes-rig.mjs';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as Model from '../notes/model.mjs';
import * as Attachments from '../notes/attachments.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {readSyncState} from '../notes/sync-state.mjs';
import {siblingHref} from '../notes/sibling-links.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const refused = (code, message = 'Rapier Sync (' + code + ')') => Object.assign(new Error(message), {refused: code});
const DESTINATION = '6'.repeat(32), MARKER = '8'.repeat(32);
const PNG_A = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4);
const PNG_B = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6);

function androidCompanion({destination = DESTINATION, marker = MARKER, service = 'webdav', state = 'ready'} = {}) {
	let companionState = state, paused = false, armed = false, serial = 0, revSeq = 0;
	const jobs = new Map(), bodies = new Map(), manifests = [], retirements = new Map();
	const remote = new Map(), calls = [];
	const keyOf = (area, name) => area + '/' + name;
	const nextRev = () => '"etag-' + (++revSeq) + '"';
	const transfers = new Map();

	const writeRemote = (area, name, bytes) => {
		const buf = Uint8Array.from(typeof bytes === 'string' ? te.encode(bytes) : bytes);
		const row = {bytes: buf, sha256: sha(buf), rev: nextRev()};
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
		calls.push({method, args: structuredClone(args)});
		if (method === 'status') return {state: companionState, listing: false, ready: companionState === 'ready'};
		if (companionState !== 'ready') throw refused(companionState === 'absent' ? 'UNAVAILABLE' : 'IMPOSTOR');
		if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: destination, service, marker}]};
		if (method === 'pause') { paused = true; return {}; }
		if (method === 'cancel') { transfers.delete(args.transfer); return {}; }
		if (method === 'resume') { armed = true; paused = false; return {verifiedObjects: 0, keptObjects: 0}; }
		if (method === 'plain.put.begin' || method === 'plain.remove') {
			throw refused('CAPABILITY', 'Use the journaled courier for this operation.');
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
		if (method === 'plain.enqueue.begin') {
			if (!armed || paused) throw refused('PAUSED');
			if (fenced.has(args.operationId)) throw refused('RETIRED');
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {binding: structuredClone(args), chunks: [], length: 0});
			return {transfer};
		}
		if (method === 'plain.put.chunk') {
			const held = transfers.get(args.transfer);
			assert.equal(args.offset, held.length);
			held.chunks.push(Uint8Array.from(args.bytes)); held.length += args.bytes.length;
			return {offset: held.length};
		}
		if (method === 'plain.enqueue.end') {
			const held = transfers.get(args.transfer);
			const bytes = new Uint8Array(Buffer.concat(held.chunks)), binding = held.binding;
			assert.equal(bytes.length, binding.size); assert.equal(sha(bytes), binding.sha256);
			if (!jobs.has(binding.operationId)) {
				bodies.set(binding.operationId, bytes);
				jobs.set(binding.operationId, {...binding, state: 'staged'});
			}
			transfers.delete(args.transfer);
			return receipt(jobs.get(binding.operationId));
		}
		if (method === 'plain.batch.commit') {
			if (!armed || paused) throw refused('PAUSED');
			if (retirements.has(args.batchId)) throw refused('RETIRED');
			const prior = manifests.find(m => m.batchId === args.batchId);
			if (!prior) {
				if (manifests.some(b => b.destination === args.destination && b.operationIds.some(id => !['verified', 'acknowledged', 'retired'].includes(jobs.get(id).state)))) {
					throw refused('BUSY');
				}
				args.operationIds.forEach((id, index) => {
					const row = jobs.get(id);
					assert.ok(row); assert.equal(row.batchId, args.batchId); assert.equal(row.batchIndex, index);
					row.state = 'queued';
				});
				manifests.push({destination: args.destination, batchId: args.batchId, operationIds: [...args.operationIds]});
			}
			return {committed: true, batchId: args.batchId, count: args.operationIds.length};
		}
		if (method === 'plain.batch.retire') {
			const operations = args.operationIds.map((id, i) => ({id, sha256: args.sha256s[i]}));
			const prev = retirements.get(args.batchId);
			if (prev) return {retired: true, batchId: args.batchId, count: operations.length};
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
			if (row && row.state !== 'acknowledged') {
				assert.equal(row.sha256, args.sha256);
				row.state = 'retired'; delete row.code;
			}
			return {retired: true, operationId: args.operationId, sha256: args.sha256};
		}
		if (method === 'plain.outbox.ack') {
			for (const r of retirements.values()) {
				if (r.operations.some(m => m.id === args.operationId)) {
					assert.equal(args.disposition, 'kept');
					r.acknowledged.add(args.operationId);
					if (jobs.has(args.operationId)) {
						jobs.get(args.operationId).state = 'acknowledged';
						jobs.get(args.operationId).acknowledgedAs = 'kept';
					}
					bodies.delete(args.operationId);
					return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
				}
			}
			const row = jobs.get(args.operationId);
			assert.ok(row, 'acknowledge requires native custody');
			assert.equal(row.sha256, args.sha256);
			assert.ok(row.state === 'verified' && args.disposition === 'verified' || ['held', 'retired'].includes(row.state) && args.disposition === 'kept');
			row.state = 'acknowledged'; row.acknowledgedAs = args.disposition; delete row.code; bodies.delete(args.operationId);
			return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
		}
		throw new Error('Unexpected companion method: ' + method);
	}

	function drain({cutMidUpload = null} = {}) {
		if (!armed || paused) return;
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
			if (next.op === 'put' && current && current.sha256 === next.sha256 && current.bytes.length === next.size) {
				next.rev = current.rev; next.state = 'verified'; continue;
			}
			if (next.op === 'remove' && !current) {
				next.rev = null; next.state = 'verified'; continue;
			}
			if (next.attempted) {
				next.state = 'held'; next.code = 'UNCONFIRMED'; return;
			}
			if (next.op === 'put' ? (next.ifAbsent ? !!current : !current || current.rev !== next.ifRev) : (!current || current.rev !== next.ifRev)) {
				next.state = 'held'; next.code = 'CONFLICT'; return;
			}
			next.attempted = true;
			if (cutMidUpload && cutMidUpload(next, bodies.get(next.operationId), {writeRemote})) {
				const after = remote.get(k);
				if (next.op === 'put' && after && after.sha256 === next.sha256) {
					next.rev = after.rev; next.state = 'verified'; continue;
				}
				next.state = 'held'; next.code = 'UNCONFIRMED'; return;
			}
			if (next.op === 'put') {
				const put = writeRemote(next.area, next.name, bodies.get(next.operationId));
				next.rev = put.rev; next.state = 'verified';
			} else {
				remote.delete(k); next.rev = null; next.state = 'verified';
			}
		}
	}

	return {
		call, calls, jobs, manifests, remote, writeRemote, readRemoteText, drain,
		setCompanionState: next => { companionState = next; },
		markAttempted: id => { jobs.get(id).attempted = true; },
	};
}

async function syncUntilSettled(open, companion, passes = 4) {
	let last;
	for (let i = 0; i < passes; i++) {
		last = await open().syncNow();
		companion.drain();
		if (last.state === 'synced') return last;
	}
	return last;
}

class Element {
	constructor(tag) { Object.assign(this, {tagName: tag.toUpperCase(), children: [], listeners: {}, attributes: {}, dataset: {}, style: {}, className: '', value: '', own: '', disabled: false, open: false}); }
	set textContent(v) { this.own = String(v); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	appendChild(node) { this.children.push(node); return node; }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	toggleAttribute(k, f) { const n = f === undefined ? !(k in this.attributes) : !!f; if (n) this.attributes[k] = ''; else delete this.attributes[k]; return n; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	click() { for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	close() { this.open = false; }
	showModal() { this.open = true; }
	querySelectorAll(sel) {
		const out = [], match = el => sel.split(',').some(part => {
			const p = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			return p && (!p[1] || el.tagName === p[1].toUpperCase()) && (!p[2] || el.className.split(/\s+/).includes(p[2])) && (!p[3] || el.type === p[3]);
		});
		const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
		walk(this); return out;
	}
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

const pageTimers = new Set();
const trackedSetTimeout = (fn, delay, ...args) => { const id = setTimeout(fn, delay, ...args); pageTimers.add(id); return id; };
after(() => { for (const id of pageTimers) clearTimeout(id); });

test('item 1a: losing the network mid-upload (UNCONFIRMED receipt after app close) recovers instead of wedging at batch_pending', async t => {
	const row = owned('mid-upload'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await open().connect(DESTINATION);
	companion.drain();
	await syncUntilSettled(open, companion);

	await row.folder.create('# Field notes\n\nWritten on the train.\n', 'Train.md');
	await open().handoffLocal();
	let dropped = false;
	companion.drain({
		cutMidUpload: job => {
			if (job.name !== 'Train.md' || dropped) return false;
			dropped = true;
			return true;
		},
	});
	assert.equal(dropped, true);

	const final = await syncUntilSettled(open, companion);
	assert.equal(final.state, 'synced');
	assert.equal(companion.readRemoteText('Train.md'), '# Field notes\n\nWritten on the train.\n');
});

test('item 1b: a picture conflict in a multi-file batch retires the blocked note suffix and separates both pictures instead of wedging at batch_pending', async t => {
	const row = owned('blocked-suffix'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await open().connect(DESTINATION);
	companion.drain();
	await syncUntilSettled(open, companion);

	companion.writeRemote('attachments', 'photo.png', PNG_B);
	await row.folder.createAttachment('photo.png', PNG_A, {exact: true});
	await row.folder.create('# Trip\n\n![Photo](attachments/photo.png)\n', 'Field.md');
	await open().handoffLocal();
	companion.drain();

	const final = await syncUntilSettled(open, companion, 5);
	assert.equal(final.state, 'synced');
	assert.deepEqual(companion.remote.get('attachments/photo.png').bytes, PNG_B);
	const conflictCopy = [...companion.remote.keys()].find(k => k.startsWith('attachments/photo (conflict '));
	assert.ok(conflictCopy, 'phone picture kept beside under conflict name');
	assert.deepEqual(companion.remote.get(conflictCopy).bytes, PNG_A);
	assert.ok(companion.readRemoteText('Field.md').includes(siblingHref('attachments', conflictCopy.slice('attachments/'.length))), 'note rewritten to kept phone picture');
});

test('item 1c: conflicting edits to the same note keep both versions and allow other notes to continue syncing instead of throwing conflict in syncNow', async t => {
	const row = owned('same-note-conflict'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Shared heading\n', 'Shared.md');
	await open().connect(DESTINATION);
	companion.drain();
	await syncUntilSettled(open, companion);

	companion.writeRemote('notes', 'Shared.md', 'Website words\n');
	companion.writeRemote('notes', 'FromWeb.md', 'Arrived from website\n');
	await edit(row, 'Phone words\n', 'Shared.md');
	await open().handoffLocal();
	companion.drain();

	await open().syncNow();
	companion.drain();

	await row.folder.create('Milk and bread\n', 'Shopping.md');
	const afterSettle = await open().syncNow();
	companion.drain();
	await open().syncNow();

	assert.equal(afterSettle.conflicts, 1, 'reports 1 note conflict for review instead of throwing');
	assert.equal(row.text('FromWeb.md'), 'Arrived from website\n');
	assert.equal(companion.readRemoteText('Shopping.md'), 'Milk and bread\n', 'other notes keep syncing while Shared.md awaits review');
	const conflicts = await open().conflicts();
	assert.equal(conflicts.length, 1);
	assert.equal(conflicts[0].file, 'Shared.md');
});

test('item 1d: courier writes staged during core.sync() when no prior batch failed (redacting a locked note from .rapier-cards.json) are queued to PlainOutbox', async t => {
	const row = owned('cards-redaction'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Private draft\n', 'Secret.md');
	await row.folder.create('Public note\n', 'Public.md');
	await metadata(row, {pinned: true}, 'Public.md');
	await open().connect(DESTINATION);
	companion.drain();
	await syncUntilSettled(open, companion);

	await open().lock();
	const current = await row.folder.readCanonical({file: 'Secret.md', id: (await row.folder.read()).index.notes['Secret.md'].id});
	await row.folder.lockNote({file: 'Secret.md', id: current.id, digest: current.digest}, async () => {});

	companion.writeRemote('notes', '.rapier-cards.json', JSON.stringify({
		version: 1,
		notes: {
			'Secret.md': {at: 1796216400001, pinned: true, colour: '', category: '', archived: false, order: 'V'},
			'Public.md': {at: 1796216400001, pinned: true, colour: '', category: '', archived: false, order: 'W'},
		},
		sections: {at: 0, list: []},
	}));

	await open().syncNow();
	companion.drain();
	assert.equal(companion.readRemoteText('.rapier-cards.json').includes('Secret.md'), false, 'redacted cards uploaded in background after single syncNow');
});

test('item 2: rename and delete reconciled through core.sync() use the courier instead of calling disabled plainRemove (CAPABILITY) or dropping move ancestry early', async t => {
	const row = owned('rename-delete-courier'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Original body\n', 'Old.md');
	await row.folder.create('Delete me\n', 'Gone.md');
	await open().connect(DESTINATION);
	companion.drain();
	await syncUntilSettled(open, companion);

	companion.writeRemote('notes', 'Trigger.md', 'Website trigger\n');
	await row.folder.create('Phone trigger\n', 'Trigger.md');
	await open().handoffLocal();
	companion.drain();

	const snap1 = (await row.folder.read()).index;
	await row.folder.rename({file: 'Old.md', id: snap1.notes['Old.md'].id, expectedDigest: await contentHash(row.text('Old.md')), wanted: 'New.md'});
	await metadata(row, {trashed: 1796216400000}, 'Gone.md');
	await row.folder.trash({files: ['Gone.md'], mode: 'confirmed'});

	await open().syncNow();
	assert.equal(companion.calls.some(c => c.method === 'plain.remove'), false, 'never calls disabled foreground plainRemove');
	const midJournal = JSON.parse((await readSyncState(row.folder)).plain.replica.text);
	assert.ok(midJournal.base['Old.md'], 'base[Old.md] kept until courier remove settles');
	assert.ok(midJournal.moves.some(m => m.from === 'Old.md' && m.to === 'New.md'), 'move kept until courier settles');

	companion.drain();
	await open().syncNow();
	assert.equal(companion.readRemoteText('Old.md'), null);
	assert.equal(companion.readRemoteText('Gone.md'), null);
	assert.equal(companion.readRemoteText('New.md'), 'Original body\n');
});

test('item 3a: resolving a text conflict queues the chosen note to PlainOutbox immediately without waiting for another edit', async t => {
	const row = owned('resolve-text-courier'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Line 1\n', 'Note.md');
	await open().connect(DESTINATION); companion.drain(); await syncUntilSettled(open, companion);

	companion.writeRemote('notes', 'Note.md', 'Website version\n');
	await edit(row, 'Phone version\n', 'Note.md');
	await open().handoffLocal(); companion.drain();
	await open().syncNow(); companion.drain();
	await open().handoffLocal().catch(() => {});

	const [conflict] = await open().conflicts();
	assert.ok(conflict, 'proven conflict ready for choice');
	const batchesBefore = companion.manifests.length;
	const phoneIdx = conflict.conflict.variants.findIndex(v => v.text.includes('Phone version'));
	await open().resolve({...conflict, variant: phoneIdx});
	assert.equal(companion.manifests.length, batchesBefore + 1, 'resolved note queued immediately for background upload');
	companion.drain();
	assert.equal(companion.readRemoteText('Note.md'), 'Phone version\n');
});

test('item 3b: resolving a media conflict on Android queues both immutable sync-<hash> copies through the courier instead of failing with readback', async t => {
	const row = owned('resolve-media-courier'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('# Diagram\n\n![Pic](attachments/diagram.bin)\n', 'Spec.md');
	await row.folder.createAttachment('diagram.bin', PNG_A, {exact: true});
	await open().connect(DESTINATION); companion.drain(); await syncUntilSettled(open, companion);

	companion.writeRemote('attachments', 'diagram.bin', PNG_B);
	const id = (await row.folder.read()).index.notes['Spec.md'].id;
	const choice = await open().mediaChoice({file: 'Spec.md', id, path: 'attachments/diagram.bin'});
	let resolved = null;
	try { resolved = await open().resolve({...choice, version: 'remote'}); }
	catch (error) {
		assert.notEqual(error.code, 'readback', 'must not fail with unqueued readback');
		companion.drain();
		const refreshed = await open().mediaChoice({file: 'Spec.md', id, path: 'attachments/diagram.bin'});
		resolved = await open().resolve({...refreshed, version: 'remote'});
	}
	assert.equal(resolved.act.operation, 'notes.sync.media');
	companion.drain();
	assert.ok(companion.readRemoteText('Spec.md')?.includes('attachments/sync-' + sha(PNG_B) + '.bin'));
});

test('item 4a: per-note Lock blocks dirty-flush handoff and concurrent syncNow while sealing', async t => {
	if (typeof Uint8Array.prototype.toBase64 !== 'function') {
		Uint8Array.prototype.toBase64 = function () { return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64'); };
		Uint8Array.fromBase64 = text => new Uint8Array(Buffer.from(text, 'base64'));
		t.after(() => { delete Uint8Array.prototype.toBase64; delete Uint8Array.fromBase64; });
	}
	const notesProgram = declarations(readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8'), [
		'_rapierNotesSave', '_rapierNotesTake', '_rapierNotesDocumentBound', '_rapierNotesCopyIndex', '_rapierNotesIsLocked', '_rapierNotesLock',
	]);
	const sheetProgram = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');

	const row = owned('note-lock-window'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const held = await row.folder.create('Initial\n', 'Secret.md');
	const session = createPlainCompanionSession({folder: row.folder, call: companion.call});
	await session.connect(DESTINATION); companion.drain(); await syncUntilSettled(() => session, companion);

	const overlay = new Element('div'), body = new Element('div'), closeBtn = new Element('button');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; overlay.append(body, closeBtn);
	let sealEntered, releaseSeal;
	const sealGate = new Promise(r => { sealEntered = r; }), sealHold = new Promise(r => { releaseSeal = r; });
	let dirty = true;
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', read: async name => row.text(name)};
	const state = {
		current: 'Secret.md', index: held.index, texts: new Map([['Secret.md', 'Initial\n']]),
		attempted: new Map(), attemptedLedger: new Map(), captured: new Set(), selected: new Set(),
		thumbQueue: [], thumbBusy: false, locking: false,
	};
	const identity = {authority: held.ledger.documentAuthority, epoch: 1};
	state.currentProof = Object.freeze({
		file: 'Secret.md', id: held.id, text: 'Initial\n', digest: held.digest,
		ledger: held.ledger.sha256, folder: row.folder, bytes: row.folder.store, authority: identity.authority, epoch: 1,
	});
	const ctx = vm.createContext({
		console, crypto, btoa, atob, URL, URLSearchParams, DOMException, TextEncoder, TextDecoder, Uint8Array, Blob, AbortController, structuredClone,
		setTimeout: trackedSetTimeout, clearTimeout, window: {top: null}, location: new URL('https://rapier.website/notes'),
		navigator: {onLine: true}, sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, addEventListener() {}, createElement: tag => new Element(tag), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: Api, RapierNotesIntegrity: Integrity, RapierNotesModel: Model, RapierStorage: {scope: '/lock-test'},
		RapierPlatform: {
			environment: {id: 'android'},
			host: {
				syncTransport: (op, args) => companion.call(op, args),
				notesStore: async (op, args) => {
					if (op === 'notes.store.seal.begin') return {id: 'seal-1'};
					if (op === 'notes.store.seal.chunk') return {offset: args.offset + Buffer.from(args.base64, 'base64').length};
					if (op === 'notes.store.seal.stage') { sealEntered(); await sealHold; return {}; }
					return {};
				},
			},
		},
		_rapierBootFactsPublished: Promise.resolve(), _rapierNotes: state, _rapierNotesStore: store,
		rapier: {identity, document: {filename: 'Secret.md'}},
		_rapierNotesReady: async () => {}, _rapierNotesRemindSync() {}, _rapierNotesAskPersistenceOnce() {},
		_rapierNotesFolderChanged: async () => {}, _rapierNotesPending: {known: () => null},
		_rapierMutationStamp: () => ({}), _rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent', _rapierIsDirty: () => false,
		_rapierNotesHasStore: () => true, _rapierRequireFeature: () => true, _rapierNotesModel: () => Model,
		_rapierNotesCloseSheet() {}, _rapierNotesEditor: async () => true,
		_rapierNotesLockInput: async (_id, fn) => fn(), _rapierNotesLockedPlace() {},
		_rapierNotesClearLockProjections: async () => {}, _rapierNotesLoad: async () => {}, _rapierNotesRender() {}, _rapierNotesLockedLoad: async () => {},
		_rapierNotesFlush: async () => {
			if (dirty) { dirty = false; await ctx._rapierNotesSave('Secret.md', 'Top secret words\n'); }
			return {};
		},
	});
	ctx.window.top = ctx.window;
	let inflight = 0;
	ctx.RapierNotesSyncSession = {...Api, createPlainCompanionSession: opts => {
		const inner = Api.createPlainCompanionSession(opts);
		return {...inner, handoffLocal: (...a) => { inflight++; return inner.handoffLocal(...a).finally(() => { inflight--; }); }};
	}};
	vm.runInContext(notesProgram + '\n' + sheetProgram + '\n;globalThis.__sync = _rapierNotesSyncUi;', ctx);
	const waitIdle = async () => { for (let idle = 0; idle < 6;) { await new Promise(r => setTimeout(r, 10)); idle = inflight ? 0 : idle + 1; } };

	const batchesBefore = companion.manifests.length;
	const lockPromise = ctx._rapierNotesLock();
	try {
		await Promise.race([sealGate, lockPromise.then(() => { throw new Error('Lock exited before sealing'); })]);
		await waitIdle();
		assert.equal(companion.manifests.length, batchesBefore, 'dirty flush during Lock must not enqueue Top secret words');
		const midSync = await Promise.race([
			ctx.__sync.syncNow(),
			new Promise((_, rej) => setTimeout(() => rej(new Error('syncNow entered runSync while per-note Lock held the folder lease')), 150)),
		]);
		assert.equal(midSync.synced, false, 'syncNow must refuse while per-note Lock is sealing');
	} finally {
		releaseSeal();
		await lockPromise;
	}
	companion.drain();
	assert.notEqual(companion.readRemoteText('Secret.md'), 'Top secret words\n', 'locked words never reached remote storage');
});

test('item 4b: adding a picture to a note queues picture and note together so an in-flight picture upload cannot strand the note', async t => {
	const notesProgram = declarations(readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8'), [
		'_rapierNotesSave', '_rapierNotesTake', '_rapierNotesDocumentBound', '_rapierNotesCopyIndex', '_rapierNotesIsLocked',
	]);
	const attachmentsProgram = declarations(readFileSync(new URL('../notes/attachments.js', import.meta.url), 'utf8'), [
		'_rapierAttachmentsAdd',
	]);
	const sheetProgram = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const createAttachmentMatch = /async createAttachment\(wanted, blob, options = \{\}\) \{[\s\S]*?\n\t\},/.exec(
		readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8')
	);
	assert.ok(createAttachmentMatch);

	const row = owned('picture-intake-batch'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	row.folder.store.streamingAttachments = true;
	row.folder.store.writeBlob = async (path, blob) => {
		const bytes = new Uint8Array(await blob.arrayBuffer());
		await row.folder.store.write(path, bytes);
		return {size: bytes.length, sha256: sha(bytes)};
	};
	const companion = androidCompanion();
	const held = await row.folder.create('# Trip\n', 'Trip.md');
	const session = createPlainCompanionSession({folder: row.folder, call: companion.call});
	await session.connect(DESTINATION); companion.drain(); await syncUntilSettled(() => session, companion);
	const batchesBefore = companion.manifests.length;

	const autoAttemptCall = async (method, args) => {
		const res = await companion.call(method, args);
		if (method === 'plain.batch.commit') for (const id of args.operationIds) companion.markAttempted(id);
		return res;
	};

	const overlay = new Element('div'), body = new Element('div'), closeBtn = new Element('button');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; overlay.append(body, closeBtn);
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent'};
	const state = {
		current: 'Trip.md', index: held.index, texts: new Map([['Trip.md', '# Trip\n']]),
		attempted: new Map(), attemptedLedger: new Map(), captured: new Set(), selected: new Set(),
		thumbQueue: [], thumbBusy: false, locking: false,
	};
	const identity = {authority: held.ledger.documentAuthority, epoch: 1};
	state.currentProof = Object.freeze({
		file: 'Trip.md', id: held.id, text: '# Trip\n', digest: held.digest,
		ledger: held.ledger.sha256, folder: row.folder, bytes: row.folder.store, authority: identity.authority, epoch: 1,
	});
	const sheet = new Element('dialog');
	const ctx = vm.createContext({
		console, crypto, btoa, atob, URL, URLSearchParams, DOMException, TextEncoder, TextDecoder, Uint8Array, Blob, AbortController, structuredClone,
		setTimeout: trackedSetTimeout, clearTimeout, window: {top: null}, location: new URL('https://rapier.website/notes'),
		navigator: {onLine: true}, sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, body: new Element('body'), addEventListener() {}, createElement: tag => new Element(tag), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: Api, RapierNotesIntegrity: Integrity, RapierNotesModel: Model, RapierNotesAttachments: Attachments, RapierStorage: {scope: '/pic-test'},
		RapierPlatform: {environment: {id: 'android'}, host: {syncTransport: (op, args) => autoAttemptCall(op, args)}},
		_rapierBootFactsPublished: Promise.resolve(), _rapierNotes: state, _rapierNotesStore: store,
		rapier: {identity, document: {filename: 'Trip.md'}},
		_rapierNotesReady: async () => {}, _rapierNotesRemindSync() {}, _rapierNotesAskPersistenceOnce() {},
		_rapierNotesFolderChanged: async () => {}, _rapierNotesPending: {known: () => null},
		_rapierMutationStamp: () => ({}), _rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent', _rapierIsDirty: () => false,
		_rapierNotesHasStore: () => true, _rapierRequireFeature: () => true, _rapierNotesModel: () => Model,
		_rapierAttachmentsModel: () => Attachments,
		_rapierNotesUnlock: async () => true,
		_rapierAttachmentsDialog: () => { sheet.showModal(); return sheet; },
		_rapierNotesEl: (tag, cls = '', text = '') => { const el = new Element(tag); el.className = cls; if (text) el.textContent = text; return el; },
		_rapierAttachmentsButton: () => new Element('button'),
		_rapierAttachmentsOwner: () => 'Trip.md',
		_rapierAttachmentsEdit: async (_owner, transform) => {
			await waitIdle();
			await ctx._rapierNotesSave('Trip.md', transform('# Trip\n'));
		},
		_rapierNotesFlush: async () => ({}),
	});
	ctx.window.top = ctx.window;
	let inflight = 0;
	ctx.RapierNotesSyncSession = {...Api, createPlainCompanionSession: opts => {
		const inner = Api.createPlainCompanionSession(opts);
		return {...inner, handoffLocal: (...a) => { inflight++; return inner.handoffLocal(...a).finally(() => { inflight--; }); }};
	}};
	vm.runInContext(
		notesProgram + '\n' + attachmentsProgram + '\n' + sheetProgram +
		'\n_rapierNotesStore.createAttachment = ({' + createAttachmentMatch[0] + '}).createAttachment;\n;globalThis.__sync = _rapierNotesSyncUi;',
		ctx
	);
	const waitIdle = async () => { for (let idle = 0; idle < 6;) { await new Promise(r => setTimeout(r, 10)); idle = inflight ? 0 : idle + 1; } };

	const file = new Blob([PNG_A], {type: 'image/png'});
	Object.defineProperty(file, 'name', {value: 'sunset.png'});
	await ctx._rapierAttachmentsAdd([file], {});
	await waitIdle();

	for (const job of companion.jobs.values()) job.attempted = false;
	companion.drain();
	assert.ok(companion.readRemoteText('Trip.md')?.includes('attachments/sunset.png'), 'note with picture link uploaded in background after app close');
	assert.equal(companion.manifests.length, batchesBefore + 1, 'one combined batch committed for picture + note');

});

test('item 4c: uninstalling Rapier Sync (status -> absent) still permits local Lock and Stop syncing, while impostor refuses', async t => {
	const row = owned('companion-absent'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call});
	await row.folder.create('Offline draft\n', 'Draft.md');
	await open().connect(DESTINATION);

	companion.setCompanionState('impostor');
	await assert.rejects(open().lock());

	companion.setCompanionState('absent');
	await open().lock();
	await open().forget();
	assert.equal((await readSyncState(row.folder)).plain, undefined, 'Stop syncing succeeds locally when companion was uninstalled');
});
