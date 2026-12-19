// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {isNoteFile, isAttachmentName} from '../notes/model.mjs';
import {owned, edit, metadata} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, 'sync-vectors');
const target = process.env.RAPIER_SYNC_REPLICA
	? pathToFileURL(path.resolve(process.env.RAPIER_SYNC_REPLICA)).href
	: new URL('../notes/sync-replica.mjs', import.meta.url).href;
const {replica} = await import(target);

const te = new TextEncoder(), td = new TextDecoder();
const isSyncPath = name => {
	const parts = name.split('/');
	return name === '.rapier-cards.json' || parts.length === 1 && isNoteFile(name) ||
		parts.length === 2 && /^(attachments|audio)$/.test(parts[0]) && isAttachmentName(parts[1]);
};
const isConflictCopy = name => / \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)(?:\.[^/]+)?$/.test(name);
const sortAttention = list => [...list].sort((a, b) => a.name.localeCompare(b.name) || a.reason.localeCompare(b.reason));

function readFolder(dir) {
	const out = {};
	if (!fs.existsSync(dir)) return out;
	const walk = (cur, prefix) => {
		for (const entry of fs.readdirSync(cur, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
			const rel = prefix ? prefix + '/' + entry.name : entry.name;
			const full = path.join(cur, entry.name);
			if (entry.isDirectory()) walk(full, rel);
			else out[rel] = new Uint8Array(fs.readFileSync(full));
		}
	};
	walk(dir, '');
	return out;
}

function memoryDisk() {
	const data = new Map();
	return {
		async get(key) { return data.get(key)?.slice(); },
		async put(key, value) { data.set(key, value.slice()); },
		async delete(key) { return data.delete(key); },
		async keys(prefix = '') { return [...data.keys()].filter(key => key.startsWith(prefix)); },
	};
}

function memoryStore(place = 'vector:store') {
	const rows = new Map(), hooks = new Map(), afterList = [];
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
				const slash = full.indexOf('/');
				const rowArea = slash < 0 ? '' : full.slice(0, slash);
				const leaf = slash < 0 ? full : full.slice(slash + 1);
				if (rowArea === area && !leaf.includes('/')) out.push({name: leaf, rev: row.rev, size: row.bytes.length});
			}
			if (!area && afterList.length) { for (const fn of afterList.splice(0)) fn(); }
			return out;
		},
		async get(leaf) {
			const full = area ? area + '/' + leaf : leaf, row = rows.get(full);
			return row ? {rev: row.rev, bytes: row.bytes.slice()} : null;
		},
		async put(leaf, bytes, cond = {}) {
			const full = area ? area + '/' + leaf : leaf;
			if (hooks.has(full)) { const run = hooks.get(full); hooks.delete(full); run(); }
			const prior = rows.get(full);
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
	return {
		store: view(''),
		rows,
		writeRaw,
		deleteRaw: full => rows.delete(full),
		onFirstPut: (full, fn) => hooks.set(full, fn),
		onAfterRootList: fn => afterList.push(fn),
		snapshotBytes: () => Object.fromEntries([...rows].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v.bytes.slice()])),
	};
}

function assertByteMap(actual, expected, label) {
	assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), label + ' file names');
	for (const key of Object.keys(expected).sort()) {
		assert.deepEqual(actual[key], expected[key], label + ' exact bytes for ' + key);
	}
}

async function runSessionCheck(dir, spec) {
	const cfg = spec.session;
	const clock = () => Date.parse(spec.now);
	const row = owned('vec-' + path.basename(dir), {clock});
	try {
		const remote = memoryStore('vector:session');
		for (const [name, bytes] of Object.entries(readFolder(path.join(dir, 'base')))) remote.writeRaw(name, bytes);
		for (const [name, bytes] of Object.entries(readFolder(path.join(dir, 'remote')))) remote.writeRaw(name, bytes);
		for (const item of cfg.localNotes || []) await row.folder.create(item.text, item.file);
		for (const item of cfg.localAttachments || []) {
			const bytes = readFolder(path.join(dir, item.from || 'local'))[item.path];
			await row.folder.createAttachment(item.file, bytes, {exact: true});
		}
		const open = () => createPlainSession({
			folder: row.folder,
			store: remote.store,
			provider: 'webdav',
			place: 'Notes',
			device: spec.device,
			now: clock,
		});
		const session = open();
		await session.connect();
		const settleSession = async () => {
			for (let pass = 0; pass < 3; pass++) {
				await session.syncNow();
				if (session.status().state !== 'waiting') break;
			}
		};
		if (cfg.settleBase) {
			await settleSession();
			assert.equal(session.status().state, 'synced');
		}
		for (const step of cfg.steps || []) {
			if (step.op === 'sync') await settleSession();
			else if (step.op === 'edit') await edit(row, step.text, step.file);
			else if (step.op === 'metadata') await metadata(row, step.fields, step.file);
			else if (step.op === 'remotePut') {
				const bytes = step.text !== undefined ? te.encode(step.text) : readFolder(path.join(dir, 'edits/remote'))[step.path];
				remote.writeRaw(step.path, bytes);
			}
		}
		const revsBefore = new Map([...remote.rows].map(([k, v]) => [k, v.rev]));
		await settleSession();
		assert.equal(session.status().state, cfg.expectedState);
		assert.deepEqual(sortAttention(session.status().attention), sortAttention(cfg.expectedAttention || []));
		for (const [file, text] of Object.entries(cfg.expectedNotes || {})) assert.equal(row.text(file), text);
		for (const absent of cfg.absentLocalNotes || []) {
			assert.equal((await row.folder.read()).index.notes[absent], undefined, 'session did not adopt local note: ' + absent);
			assert.equal(await row.folder.store.read(absent), null, 'session did not write local bytes: ' + absent);
		}
		for (const absent of cfg.absentRemote || []) {
			assert.equal(remote.rows.has(absent), false, 'session did not publish remote path: ' + absent);
		}
		if (cfg.expectedConflictCount !== undefined) {
			assert.equal((await session.conflicts()).length, cfg.expectedConflictCount, 'session conflict count');
		}
		if (cfg.expectedCards) {
			assert.deepEqual(JSON.parse(td.decode(remote.rows.get('.rapier-cards.json').bytes)), cfg.expectedCards);
		}
		for (const untouched of cfg.untouchedRemote || []) {
			assert.equal(remote.rows.get(untouched)?.rev, revsBefore.get(untouched), 'session left remote untouched: ' + untouched);
		}
	} finally {
		await row.folder.close();
	}
}

const vectors = fs.readdirSync(root, {withFileTypes: true})
	.filter(entry => entry.isDirectory())
	.map(entry => entry.name)
	.sort();

for (const id of vectors) {
	const dir = path.join(root, id);
	const spec = JSON.parse(fs.readFileSync(path.join(dir, 'vector.json'), 'utf8'));
	test(`${id}: ${spec.title}`, async () => {
		const clock = () => Date.parse(spec.now);
		const disk = memoryDisk(), remote = memoryStore('vector:' + id);
		const r = await replica({
			disk,
			store: remote.store,
			now: clock,
			device: spec.device,
			canRepublish: () => Boolean(spec.options?.canRepublish),
			canRestore: () => Boolean(spec.options?.canRestore),
		});

		const baseFiles = readFolder(path.join(dir, 'base'));
		if (Object.keys(baseFiles).length) {
			for (const [name, bytes] of Object.entries(baseFiles)) {
				remote.writeRaw(name, bytes);
				if (isSyncPath(name)) await r.save(name, bytes);
			}
			await r.sync();
			assert.equal(r.status().state, 'synced', 'base folder must settle before edits');
		}

		for (const [name, bytes] of Object.entries(readFolder(path.join(dir, 'local')))) await r.save(name, bytes);
		for (const [name, bytes] of Object.entries(readFolder(path.join(dir, 'remote')))) remote.writeRaw(name, bytes);

		const editsLocal = readFolder(path.join(dir, 'edits/local'));
		for (const step of spec.localEdits || []) {
			if (step.op === 'save') await r.save(step.path, step.text !== undefined ? te.encode(step.text) : editsLocal[step.path]);
			else if (step.op === 'rename') await r.rename(step.from, step.to);
			else if (step.op === 'remove') await r.remove(step.path);
			else if (step.op === 'attach') await r.attach(step.note, step.file, editsLocal['attachments/' + step.file]);
			else throw new Error('unknown local edit op: ' + step.op);
		}

		const editsRemote = readFolder(path.join(dir, 'edits/remote'));
		let usedHook = false;
		for (const step of spec.remoteEdits || []) {
			if (step.op === 'put') remote.writeRaw(step.path, step.text !== undefined ? te.encode(step.text) : editsRemote[step.path]);
			else if (step.op === 'remove') remote.deleteRaw(step.path);
			else if (step.op === 'rebornOnPut') {
				usedHook = true;
				const bytes = step.text !== undefined ? te.encode(step.text) : editsRemote[step.path];
				remote.onFirstPut(step.path, () => remote.writeRaw(step.path, bytes));
			} else if (step.op === 'rebornAfterList') {
				usedHook = true;
				const bytes = step.text !== undefined ? te.encode(step.text) : editsRemote[step.path];
				remote.onAfterRootList(() => remote.writeRaw(step.path, bytes));
			} else throw new Error('unknown remote edit op: ' + step.op);
		}

		const revsBefore = new Map([...remote.rows].map(([k, v]) => [k, v.rev]));
		await r.sync();

		const expectedLocal = readFolder(path.join(dir, 'expected/local'));
		const expectedRemote = readFolder(path.join(dir, 'expected/remote'));
		for (const [extraPath, extraText] of Object.entries(spec.expected.remoteExtra || {})) {
			expectedRemote[extraPath] = te.encode(extraText);
		}

		assert.equal(r.status().state, spec.expected.state, 'sync state');
		assert.deepEqual(sortAttention(r.status().attention), sortAttention(spec.expected.attention), 'held items');
		assertByteMap(await r.files(), expectedLocal, 'local');
		assertByteMap(remote.snapshotBytes(), expectedRemote, 'remote');

		for (const untouched of spec.expected.untouchedRemote || []) {
			assert.equal(remote.rows.get(untouched)?.rev, revsBefore.get(untouched), 'remote revision stayed untouched for ' + untouched);
		}

		const actualCopies = [...new Set([
			...Object.keys(await r.files()).filter(isConflictCopy),
			...[...remote.rows.keys()].filter(isConflictCopy),
		])].sort();
		assert.deepEqual(actualCopies, [...(spec.expected.conflictCopies || [])].sort(), 'conflict copies');

		await r.restart();
		assert.equal(r.status().state, spec.expected.state, 'state after restart');
		assert.deepEqual(sortAttention(r.status().attention), sortAttention(spec.expected.attention), 'held items after restart');
		assertByteMap(await r.files(), expectedLocal, 'local after restart');

		if (!usedHook) {
			const revsAfterFirst = new Map([...remote.rows].map(([k, v]) => [k, v.rev]));
			await r.sync();
			assert.equal(r.status().state, spec.expected.state, 'state on second sync');
			assert.deepEqual(sortAttention(r.status().attention), sortAttention(spec.expected.attention), 'held items on second sync');
			assertByteMap(await r.files(), expectedLocal, 'local on second sync');
			assertByteMap(remote.snapshotBytes(), expectedRemote, 'remote on second sync');
			for (const [k, rev] of revsAfterFirst) {
				assert.equal(remote.rows.get(k)?.rev, rev, 'second sync must not rewrite settled or untouched file ' + k);
			}
		}

		if (spec.session) await runSessionCheck(dir, spec);
	});
}
