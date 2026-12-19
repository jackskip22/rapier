// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {owned, edit, metadata, contentHash, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {markTrashed} from '../notes/trash.mjs';
import {siblingHref} from '../notes/sibling-links.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const gitBlob = bytes => createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + bytes.length + '\0'), Buffer.from(bytes)])).digest('hex');
const refused = (code, message = 'Rapier Sync (' + code + ')') => Object.assign(new Error(message), {refused: code});
const DESTINATION = '6'.repeat(32), MARKER = '8'.repeat(32);
const GH_DESTINATION = '1'.repeat(32), GH_MARKER = '2'.repeat(32);
const GH_PLACE = JSON.stringify(['companion', GH_DESTINATION, GH_MARKER, ['github', '42', 'main', 'notes', GH_MARKER], 'notes']);
const PNG_A = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4);
const PNG_B = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7, 6);
const WEBM_CHUNK = Uint8Array.of(26, 69, 223, 163, 1, 2, 3, 4);

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sheetSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
const CLOUDFLARE_CONFIG = Object.freeze({
	clientId: 'cf-client-review',
	redirectUri: 'https://rapier.website/notes',
	scopes: Object.freeze(['workers-scripts.write', 'account-settings.read', 'offline_access']),
	browserRoundTripVerified: true,
});

function androidCompanion({destination = DESTINATION, marker = MARKER, service = 'webdav'} = {}) {
	let armed = false, paused = false, serial = 0, revSeq = 0;
	const jobs = new Map(), bodies = new Map(), manifests = [], retirements = new Map();
	const remote = new Map(), transfers = new Map();
	const keyOf = (area, name) => area + '/' + name;
	const nextRev = () => '"etag-' + (++revSeq) + '"';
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
		if (method === 'status') return {state: 'ready', listing: false, ready: true};
		if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: destination, service, marker}]};
		if (method === 'pause') { paused = true; return {}; }
		if (method === 'cancel') { transfers.delete(args.transfer); return {}; }
		if (method === 'resume') { armed = true; paused = false; return {verifiedObjects: 0, keptObjects: 0}; }
		if (method === 'plain.put.begin' || method === 'plain.remove') throw refused('CAPABILITY');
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
			for (const r of retirements.values()) {
				if (r.operations.some(m => m.id === args.operationId)) {
					r.acknowledged.add(args.operationId);
					if (jobs.has(args.operationId)) { jobs.get(args.operationId).state = 'acknowledged'; jobs.get(args.operationId).acknowledgedAs = 'kept'; }
					return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
				}
			}
			const row = jobs.get(args.operationId);
			row.state = 'acknowledged'; row.acknowledgedAs = args.disposition; delete row.code;
			return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
		}
		throw new Error('Unexpected companion method: ' + method);
	}
	function drain() {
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
			const k = keyOf(next.area, next.name), current = remote.get(k);
			if (next.op === 'put' && current && current.sha256 === next.sha256 && current.bytes.length === next.size) {
				next.rev = current.rev; next.state = 'verified'; continue;
			}
			if (next.op === 'remove' && !current) { next.rev = null; next.state = 'verified'; continue; }
			if (next.attempted) { next.state = 'held'; next.code = 'UNCONFIRMED'; return; }
			if (next.op === 'put' ? (next.ifAbsent ? !!current : !current || current.rev !== next.ifRev) : (!current || current.rev !== next.ifRev)) {
				next.state = 'held'; next.code = 'CONFLICT'; return;
			}
			next.attempted = true;
			if (next.op === 'put') {
				const put = writeRemote(next.area, next.name, bodies.get(next.operationId));
				next.rev = put.rev; next.state = 'verified';
			} else {
				remote.delete(k); next.rev = null; next.state = 'verified';
			}
		}
	}
	return {call, jobs, manifests, remote, writeRemote, readRemoteText, drain};
}

function githubAndroidCompanion() {
	let headSeq = 1, serial = 0;
	const makeSha = n => n.toString(16).padStart(40, '0');
	let currentHead = makeSha(headSeq);
	const remote = new Map(), jobs = new Map(), bodies = new Map(), manifests = [], publications = [], refusals = [], acked = new Set(), transfers = new Map();
	const writeRemote = (area, name, content) => {
		const bytes = Uint8Array.from(typeof content === 'string' ? te.encode(content) : content);
		remote.set(area + '/' + name, {bytes, rev: gitBlob(bytes), sha256: sha(bytes)});
		currentHead = makeSha(++headSeq);
	};
	const readRemoteText = (name, area = 'notes') => remote.has(area + '/' + name) ? td.decode(remote.get(area + '/' + name).bytes) : null;
	async function call(method, args = {}) {
		if (method === 'status') return {state: 'ready', listing: false, ready: true};
		if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: GH_DESTINATION, service: 'github', marker: GH_MARKER}]};
		if (method === 'resume') return {verifiedObjects: 0, keptObjects: 0};
		if (method === 'pause') return {};
		if (method === 'plain.github.census') {
			const areas = {notes: [], attachments: [], audio: []};
			for (const [k, v] of remote.entries()) {
				const slash = k.indexOf('/'), area = k.slice(0, slash), name = k.slice(slash + 1);
				areas[area].push({name, rev: v.rev, size: v.bytes.length});
			}
			return {place: GH_PLACE, expectedHead: currentHead, areas};
		}
		if (method === 'plain.get.begin') {
			const v = remote.get(args.area + '/' + args.name);
			if (!v) return {missing: true};
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, v.bytes);
			return {transfer, rev: v.rev, size: v.bytes.length, sha256: v.sha256};
		}
		if (method === 'plain.get.chunk') {
			const b = transfers.get(args.transfer);
			return {offset: args.offset, bytes: b.slice(args.offset, args.offset + args.size)};
		}
		if (method === 'plain.get.end') { transfers.delete(args.transfer); return {}; }
		if (method === 'plain.outbox.list') {
			const pubs = publications.filter(p => p.receipts.some(r => !acked.has(r.id)));
			const refs = refusals.filter(p => p.operations.some(r => !acked.has(r.id)));
			return {
				jobs: [...jobs.values()].filter(j => !acked.has(j.operationId)).map(j => ({
					operationId: j.operationId, op: j.op, area: j.area, name: j.name, size: j.size, sha256: j.sha256,
					state: j.state, queued: j.state === 'queued', batchId: j.batchId, batchIndex: j.batchIndex, batchSize: j.batchSize,
					ifAbsent: j.ifAbsent === true, ...(j.ifRev ? {ifRev: j.ifRev} : {}), dependencies: j.dependencies || [],
					...(j.rev !== undefined ? {rev: j.rev} : {}), ...(j.code ? {code: j.code} : {}),
				})),
				retirements: [],
				...(pubs.length ? {publications: pubs} : {}),
				...(refs.length ? {refusals: refs} : {}),
			};
		}
		if (method === 'plain.enqueue.begin') {
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {binding: structuredClone(args), chunks: [], len: 0});
			return {transfer};
		}
		if (method === 'plain.put.chunk') {
			const t = transfers.get(args.transfer);
			t.chunks.push(Uint8Array.from(args.bytes)); t.len += args.bytes.length;
			return {offset: t.len};
		}
		if (method === 'plain.enqueue.end') {
			const t = transfers.get(args.transfer), bytes = new Uint8Array(Buffer.concat(t.chunks)), b = t.binding;
			bodies.set(b.operationId, bytes); jobs.set(b.operationId, {...b, state: 'staged'});
			transfers.delete(args.transfer);
			return {operationId: b.operationId, op: b.op, size: b.size, sha256: b.sha256, state: 'staged', queued: false, batchId: b.batchId, batchIndex: b.batchIndex, batchSize: b.batchSize};
		}
		if (method === 'plain.github.batch.commit') {
			args.operationIds.forEach(id => { jobs.get(id).state = 'queued'; });
			manifests.push(structuredClone(args));
			return {committed: true, batchId: args.batchId, count: args.operationIds.length};
		}
		if (method === 'plain.batch.retire') return {retired: false, batchId: args.batchId, count: args.operationIds.length};
		if (method === 'plain.outbox.retire') {
			if (jobs.has(args.operationId)) { jobs.get(args.operationId).state = 'retired'; delete jobs.get(args.operationId).code; }
			return {retired: true, operationId: args.operationId, sha256: args.sha256};
		}
		if (method === 'plain.outbox.ack') {
			acked.add(args.operationId);
			if (jobs.has(args.operationId)) jobs.get(args.operationId).state = 'acknowledged';
			return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
		}
		throw new Error('Unexpected GitHub companion method: ' + method);
	}
	function drainGitHub({holdName = null, holdCode = 'TOO_LARGE'} = {}) {
		for (const m of manifests) {
			if (m.drained) continue;
			m.drained = true;
			if (holdName) {
				const target = m.operationIds.map(id => jobs.get(id)).find(j => j.name === holdName);
				if (target) { target.state = 'held'; target.code = holdCode; continue; }
			}
			if (m.expectedHead !== currentHead) {
				const ops = m.operationIds.map(id => {
					const j = jobs.get(id);
					j.state = 'held'; j.code = 'CONFLICT';
					return {id: j.operationId, sha256: j.sha256};
				});
				refusals.push({id: m.batchId, place: m.place, expectedHead: m.expectedHead, reason: 'head_changed', evidence: 'preflight', operations: ops});
				continue;
			}
			const newCommit = makeSha(++headSeq), newTree = makeSha(++headSeq);
			const receipts = m.operationIds.map(id => {
				const j = jobs.get(id), b = bodies.get(id);
				if (j.op === 'put') {
					const rev = gitBlob(b);
					remote.set(j.area + '/' + j.name, {bytes: b, rev, sha256: j.sha256});
					j.state = 'verified'; j.rev = rev;
					return {id, rev, sha256: j.sha256};
				}
				remote.delete(j.area + '/' + j.name);
				j.state = 'verified'; j.rev = null;
				return {id, rev: null, sha256: null};
			});
			currentHead = newCommit;
			publications.push({id: m.batchId, place: m.place, expectedHead: m.expectedHead, commit: newCommit, tree: newTree, receipts});
		}
	}
	return {call, drainGitHub, writeRemote, readRemoteText, remote};
}

function enableStreamingRecording(row) {
	const partials = new Map();
	row.folder.store.prepare = async () => true;
	row.folder.store.durable = true;
	const baseRead = row.folder.store.read.bind(row.folder.store);
	const baseRemove = row.folder.store.remove.bind(row.folder.store);
	const baseList = row.folder.store.list.bind(row.folder.store);
	row.folder.store.read = async key => partials.has(key) ? partials.get(key).slice() : baseRead(key);
	row.folder.store.remove = async key => { partials.delete(key); return baseRemove(key); };
	row.folder.store.list = async (prefix = '') => {
		const base = await baseList(prefix);
		if (prefix) return base;
		return [...new Set([...base, ...partials.keys()])];
	};
	row.folder.store.stat = async key => {
		const bytes = await row.folder.store.read(key);
		return bytes ? {size: bytes.length} : null;
	};
	row.folder.store.recording = {
		begin: async key => { partials.set(key, new Uint8Array(0)); },
		append: async (key, offset, bytes) => {
			const cur = partials.get(key);
			const next = new Uint8Array(offset + bytes.length);
			next.set(cur.subarray(0, offset)); next.set(bytes, offset);
			partials.set(key, next);
			return next.length;
		},
		read: async key => partials.get(key)?.slice() ?? null,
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

class SheetEl {
	constructor(tag = 'div') {
		Object.assign(this, {tagName: tag.toUpperCase(), children: [], listeners: {}, attributes: {}, dataset: {}, style: {}, className: '', value: '', own: '', disabled: false, type: ''});
	}
	set textContent(v) { this.own = String(v); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) { const next = force === undefined ? !(k in this.attributes) : !!force; if (next) this.attributes[k] = ''; else delete this.attributes[k]; return next; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	querySelectorAll(selector) {
		const out = [];
		const match = el => selector.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			return m && (!m[1] || el.tagName === m[1].toUpperCase()) && (!m[2] || el.className.split(/\s+/).includes(m[2])) && (!m[3] || el.type === m[3]);
		});
		const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

test('lock a synced note on Android, edit another note, then tap Sync now: the locked note name is removed from .rapier-cards.json and the edited note uploads', async t => {
	const row = owned('folds-lock-edit'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Private draft\n', 'Secret.md');
	await row.folder.create('Public note\n', 'Public.md');
	await open().connect(DESTINATION); companion.drain();
	await syncUntilSettled(open, companion);
	assert.equal(companion.readRemoteText('.rapier-cards.json').includes('Secret.md'), true);

	await open().lock();
	const current = await row.folder.readCanonical({file: 'Secret.md', id: (await row.folder.read()).index.notes['Secret.md'].id});
	await row.folder.lockNote({file: 'Secret.md', id: current.id, digest: current.digest}, async () => {});

	await edit(row, 'Public note updated\n', 'Public.md');
	await open().handoffLocal().catch(() => {});

	await open().syncNow();
	companion.drain();
	assert.equal(companion.readRemoteText('.rapier-cards.json').includes('Secret.md'), false, 'first Sync now + drain must redact locked note name from .rapier-cards.json');
	assert.equal(companion.readRemoteText('Public.md'), 'Public note updated\n', 'edited unlocked note must upload in the same drain');
});

test('lock the only note in a folder with a section on Android, then tap Sync now: the locked note name is removed from .rapier-cards.json and Sync settles', async t => {
	const row = owned('folds-lock-only-section'); t.after(() => row.folder.close());
	row.folder.store.removeThumbnails = async () => {};
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('Private draft\n', 'Secret.md');
	const beforeIdx = (await row.folder.read()).index;
	await row.folder.metadata(beforeIdx, {
		...beforeIdx,
		sections: [{name: 'Personal', collapsed: false}],
		notes: {...beforeIdx.notes, 'Secret.md': {...beforeIdx.notes['Secret.md'], category: 'Personal'}},
	});
	await open().connect(DESTINATION); companion.drain();
	await syncUntilSettled(open, companion);
	assert.equal(companion.readRemoteText('.rapier-cards.json').includes('Secret.md'), true);

	await open().lock();
	const current = await row.folder.readCanonical({file: 'Secret.md', id: (await row.folder.read()).index.notes['Secret.md'].id});
	await row.folder.lockNote({file: 'Secret.md', id: current.id, digest: current.digest}, async () => {});

	await open().syncNow();
	companion.drain();
	assert.equal(companion.readRemoteText('.rapier-cards.json').includes('Secret.md'), false, 'first Sync now + drain must redact locked note name even when no unlocked notes remain');
	const settled = await open().syncNow();
	assert.equal(settled.state, 'synced');
});

test('record voice on an edited note, review it while the note flushes, and tap Discard: the discarded recording is never uploaded to storage', async t => {
	const row = owned('folds-recording-discard'); t.after(() => row.folder.close());
	enableStreamingRecording(row);
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('# Interview\n', 'Interview.md');
	await open().connect(DESTINATION); companion.drain();
	await syncUntilSettled(open, companion);

	const rec = await row.folder.beginRecording('Interview.md', 'audio/webm');
	await rec.append(WEBM_CHUNK);
	const entry = await rec.finish(1200, {stopped: true});

	await edit(row, '# Interview\n\nOpening question.\n', 'Interview.md');
	await open().handoffLocal();
	companion.drain();

	const opened = await row.folder.openRecording(entry);
	await opened.abandon();

	const uploadedAudio = [...companion.remote.keys()].filter(k => k.startsWith('audio/'));
	assert.deepEqual(uploadedAudio, [], 'unkept recording discarded during review must never be uploaded to remote storage');
});

test('record voice on an edited note, let the note flush start uploading during review, and tap Keep: the note link queues without batch_pending', async t => {
	const row = owned('folds-recording-keep'); t.after(() => row.folder.close());
	enableStreamingRecording(row);
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await row.folder.create('# Interview\n', 'Interview.md');
	await open().connect(DESTINATION); companion.drain();
	await syncUntilSettled(open, companion);

	const rec = await row.folder.beginRecording('Interview.md', 'audio/webm');
	await rec.append(WEBM_CHUNK);
	const entry = await rec.finish(1200, {stopped: true});

	await edit(row, '# Interview\n\nOpening question.\n', 'Interview.md');
	await open().handoffLocal();
	for (const job of companion.jobs.values()) if (job.area === 'audio') job.attempted = true;

	await edit(row, `# Interview\n\nOpening question.\n\n[Recording](audio/${entry.name})\n`, 'Interview.md');
	await row.folder.acknowledgeRecording(entry, null);
	await open().handoffLocal();
	for (const job of companion.jobs.values()) job.attempted = false;
	companion.drain();

	assert.equal(companion.remote.has('audio/' + entry.name), true, 'kept recording uploaded with note');
	assert.ok(companion.readRemoteText('Interview.md')?.includes('audio/' + entry.name), 'note link uploaded without batch_pending');
});

test('write a note on an Android phone synced to GitHub while another device pushes a note, then tap Sync now: Sync pulls the peer note and queues the merged batch instead of failing with batch_pending', async t => {
	const row = owned('folds-gh-pull-and-push'); t.after(() => row.folder.close());
	const gh = githubAndroidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: gh.call, now: () => 1796216400000});
	await row.folder.create('# First\n\nInitial.\n', 'First.md');
	await open().connect(GH_DESTINATION); gh.drainGitHub(); await open().syncNow();

	await row.folder.create('# Phone\n\nWritten on phone.\n', 'Phone.md');
	await open().handoffLocal();
	gh.writeRemote('notes', 'Web.md', '# Web\n\nWritten on laptop.\n');
	gh.drainGitHub();

	await open().syncNow();
	gh.drainGitHub();
	const settled = await open().syncNow();

	assert.equal(settled.state, 'synced');
	assert.equal(row.text('Web.md'), '# Web\n\nWritten on laptop.\n');
	assert.equal(gh.readRemoteText('Phone.md'), '# Phone\n\nWritten on phone.\n');
	const remoteCards = JSON.parse(gh.readRemoteText('.rapier-cards.json'));
	assert.ok(remoteCards.notes['Web.md'] && remoteCards.notes['Phone.md'], 'merged cards include both notes');
});

test('hit a picture conflict on Android when another plain note also arrived in storage, then tap Sync now: Sync separates the pictures and pulls the note instead of failing with batch_pending', async t => {
	const row = owned('folds-courier-pull-cards'); t.after(() => row.folder.close());
	const companion = androidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: companion.call, now: () => 1796216400000});
	await open().connect(DESTINATION); companion.drain();
	await syncUntilSettled(open, companion);

	companion.writeRemote('attachments', 'photo.png', PNG_B);
	companion.writeRemote('notes', 'FromPeer.md', '# Peer\n\nDropped into folder.\n');

	await row.folder.createAttachment('photo.png', PNG_A, {exact: true});
	await row.folder.create('# Trip\n\n![Photo](attachments/photo.png)\n', 'Field.md');
	await open().handoffLocal();
	companion.drain();

	const settled = await syncUntilSettled(open, companion, 5);
	assert.equal(settled.state, 'synced');
	assert.equal(row.text('FromPeer.md'), '# Peer\n\nDropped into folder.\n');
	const conflictCopy = [...companion.remote.keys()].find(k => k.startsWith('attachments/photo (conflict '));
	assert.ok(conflictCopy, 'phone picture kept beside under conflict name');
	assert.ok(companion.readRemoteText('Field.md')?.includes(siblingHref('attachments', conflictCopy.slice('attachments/'.length))));
});

test('hold an oversize file in an Android GitHub batch and tap Sync now: Sync retires the blocked note and keeps syncing instead of failing with batch_pending', async t => {
	const row = owned('folds-gh-held-batch'); t.after(() => row.folder.close());
	const gh = githubAndroidCompanion();
	const open = () => createPlainCompanionSession({folder: row.folder, call: gh.call, now: () => 1796216400000});
	await row.folder.create('# Seed\n\nInitial.\n', 'Seed.md');
	await open().connect(GH_DESTINATION); gh.drainGitHub(); await open().syncNow();

	await row.folder.create('# Oversize\n\nHeld by outbox.\n', 'Big.md');
	await row.folder.create('# Good\n\nKeep syncing.\n', 'Good.md');
	await open().handoffLocal();
	gh.drainGitHub({holdName: 'Big.md', holdCode: 'TOO_LARGE'});
	gh.writeRemote('notes', 'Peer.md', '# Peer\n\nFrom GitHub.\n');

	const afterHold = await open().syncNow();
	gh.drainGitHub();
	assert.equal(row.text('Peer.md'), '# Peer\n\nFrom GitHub.\n');
	assert.ok(afterHold.attention.some(a => a.name === 'Big.md' && a.reason === 'too_large'));
});

test('trash a colored note offline on phone while laptop restores and recolors it, then sync phone: phone revives the note with the new color and settles synced on the first run', async t => {
	const {store} = memoryPlainStore();
	const laptop = owned('folds-trash-laptop'), phone = owned('folds-trash-phone');
	t.after(async () => { await laptop.folder.close(); await phone.folder.close(); });

	const words = '# Packing\n\nPassport and charger.\n';
	await laptop.folder.create(words, 'Packing.md');
	await metadata(laptop, {pinned: true, colour: 'yellow'}, 'Packing.md');
	const laptopSync = createPlainSession({folder: laptop.folder, store, provider: 'cloudflare', place: 'cf', device: 'laptop'});
	const phoneSync = createPlainSession({folder: phone.folder, store, provider: 'cloudflare', place: 'cf', device: 'phone'});
	await laptopSync.connect(); await phoneSync.connect();
	await laptopSync.syncNow(); await phoneSync.syncNow();

	const phoneIdx = (await phone.folder.read()).index;
	await phone.folder.metadata(phoneIdx, markTrashed(phoneIdx, 'Packing.md', {digest: await contentHash(words), now: 1700000100000}));

	const laptopIdx = (await laptop.folder.read()).index;
	await laptop.folder.metadata(laptopIdx, markTrashed(laptopIdx, 'Packing.md', {digest: await contentHash(words), now: 1700000100000}));
	await laptopSync.syncNow();
	const entry = (await laptop.folder.read()).index.notes['Packing.md'];
	await laptop.folder.save({file: 'Packing.md', id: entry.id, expectedDigest: await contentHash(words), text: words});
	await metadata(laptop, {colour: 'green'}, 'Packing.md');
	await laptopSync.syncNow();

	const firstPhoneRun = await phoneSync.syncNow();
	assert.equal(firstPhoneRun.state, 'synced', 'first Sync now on phone must not fail with .rapier-cards.json changed');
	assert.deepEqual(firstPhoneRun.attention, []);
	const revived = (await phone.folder.read()).index.notes['Packing.md'];
	assert.equal(revived?.trashed, false);
	assert.equal(revived?.pinned, true);
	assert.equal(revived?.colour, 'green');
});

test('connect Dropbox on the website, press stop syncing plain files, close the sheet, and press sign in with Cloudflare: the Cloudflare sign-in sheet opens instead of Dropbox', async t => {
	const world = otherWorld();
	const row = owned('folds-dropbox-to-cloudflare');
	t.after(() => row.folder.close());
	const devices = new Map();
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
	const listed = listProviders(REGISTRATIONS);
	const redirects = [];
	const overlay = new SheetEl('div'), body = new SheetEl('div'), closeBtn = new SheetEl('button'), heading = new SheetEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);
	const state = {current: null, index: {notes: {}, sections: []}, titles: new Map()};
	const refreshNotes = async () => { state.index = (await row.folder.read()).index; };
	const win = {fetch: world.fetch}; win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign: u => redirects.push(u)},
		history: {replaceState() {}}, navigator: {onLine: true}, sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, addEventListener() {}, createElement: tag => new SheetEl(tag), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay), clearTimeout: () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		RapierNotesSyncSession: {
			...Api, WEB_SYNC_PRO: true, OTHER_SYNC: REGISTRATIONS, OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
			syncAvailability: env => Api.syncAvailability(env, CLOUDFLARE_CONFIG),
			providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
			createDeviceStorage: ({scope}) => getDevice(scope), createPlainRelay: () => world.fetch,
			createProviderSession: opts => Api.createProviderSession({...opts, config: CLOUDFLARE_CONFIG, registrations: REGISTRATIONS, listed}),
		},
		RapierNotesIntegrity: Integrity, RapierStorage: {scope: '/web-folds-review'},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}, host: {}},
		_rapierFeatureAllowed: () => true, _rapierRequireFeature: () => true, _rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: state, _rapierNotesStore: {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()},
		_rapierNotesIsLocked: () => false, _rapierNotesReady: refreshNotes, _rapierNotesFolderChanged: refreshNotes, _rapierNotesAdoptStored: refreshNotes,
		_rapierNotesBytesWords: n => n + ' B', _rapierNotesSyncBoxWear() {}, _rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent', _rapierIsDirty: () => false,
		rapier: {document: {filename: ''}},
	});
	vm.runInContext(sheetSource + '\n;globalThis.__ui = _rapierNotesSyncUi;', context);
	const settle = async () => {
		for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
		while (context.__ui.status().busy) await new Promise(r => setImmediate(r));
		for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r));
	};
	const press = async key => {
		const b = body.querySelectorAll('button').find(el => el.dataset.syncKey === key || el.querySelector('.export-choice__label')?.textContent === key);
		assert.ok(b, 'missing control: ' + key);
		b.click(); await settle();
	};

	context.__ui.open({others: true}); await settle();
	await press('provider:dropbox');
	const cb = new URL(world.consent(redirects[0]));
	context.__ui.consume({hash: '', params: cb.searchParams}); await settle();
	await press('plain-connect');
	await press('plain-forget');
	closeBtn.click(); await settle();

	context.__ui.open(); await settle();
	assert.equal(heading.textContent, 'cloudflare beta', 'pressing SIGN IN WITH CLOUDFLARE after disconnecting Dropbox must open Cloudflare');
	assert.ok(body.querySelectorAll('button').some(b => b.dataset.syncKey === 'cloudflare'), 'Cloudflare sign-in choice must be shown');
});
