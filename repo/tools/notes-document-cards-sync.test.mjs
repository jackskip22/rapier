// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned, te, td, contentHash} from './witnesses/_notes-rig.mjs';
import {syncPlainCards, CARDS_FILE} from '../notes/sync-plain-cards.mjs';
import {replica} from '../notes/sync-replica.mjs';

function memoryCardStore() {
	const files = new Map();
	let revCounter = 0;
	return {
		files,
		place: 'memory://cards',
		async list() {
			return [...files.entries()].map(([name, row]) => ({name, rev: row.rev, size: row.bytes.byteLength}));
		},
		async get(name) {
			const row = files.get(name);
			return row ? {bytes: row.bytes.slice(), rev: row.rev} : null;
		},
		async put(name, bytes, cond = {}) {
			const cur = files.get(name);
			if (cond.ifAbsent && cur) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			if (cond.ifRev && (!cur || cur.rev !== cond.ifRev)) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			const rev = 'r' + (++revCounter);
			files.set(name, {bytes: bytes.slice(), rev});
			return {rev};
		},
		async remove(name, cond = {}) {
			const cur = files.get(name);
			if (cond.ifRev && (!cur || cur.rev !== cond.ifRev)) throw Object.assign(new Error('conflict'), {code: 'conflict'});
			files.delete(name);
			return {removed: true};
		},
	};
}

function memoryDisk() {
	const map = new Map();
	return {
		async get(k) { return map.get(k)?.slice() ?? null; },
		async put(k, v) { map.set(k, v.slice()); },
		async delete(k) { map.delete(k); },
		async keys(prefix = '') { return [...map.keys()].filter(k => k.startsWith(prefix)); },
	};
}

function memoryBase() {
	let value = null;
	return {
		async read() { return structuredClone(value); },
		async write(next) { value = structuredClone(next); },
	};
}

test('plain-cards sync carries kind=document across devices and omits kind for ordinary notes', async () => {
	const a = owned('dev-a'), b = owned('dev-b');
	const remote = memoryCardStore(), baseA = memoryBase(), baseB = memoryBase();
	await a.folder.create('# Shopping\n\nMilk\n', 'Shopping.md', {});
	await a.folder.create('---\ntemplate: page\npapersize: a5\n---\n\n# Essay\n\nBody.\n', 'Essay.md', {kind: 'document'});
	for (const [name, bytes] of a.data) if (name.endsWith('.md')) await remote.put(name, bytes);
	await syncPlainCards({folder: a.folder, store: remote, base: baseA, listing: await remote.list(), now: () => 1700000001000});
	const rawCards = JSON.parse(td.decode((await remote.get(CARDS_FILE)).bytes));
	assert.equal(rawCards.notes['Essay.md']?.kind, 'document');
	assert.equal(Object.hasOwn(rawCards.notes['Shopping.md'], 'kind'), false);

	await b.folder.create('# Shopping\n\nMilk\n', 'Shopping.md', {});
	await b.folder.create('---\ntemplate: page\npapersize: a5\n---\n\n# Essay\n\nBody.\n', 'Essay.md', {});
	await syncPlainCards({folder: b.folder, store: remote, base: baseB, listing: await remote.list(), now: () => 1700000002000});
	const indexB = (await b.folder.read()).index;
	assert.equal(indexB.notes['Essay.md']?.kind, 'document');
	assert.equal(indexB.notes['Shopping.md']?.kind, undefined);
});

test('replica card validation and 3-way merge preserve sparse kind=document without touching ordinary notes', async () => {
	const remote = memoryCardStore();
	const rA = await replica({disk: memoryDisk(), store: remote, now: () => 1700000010000});
	const rB = await replica({disk: memoryDisk(), store: remote, now: () => 1700000020000});
	await rA.save(CARDS_FILE, te.encode(JSON.stringify({
		version: 1,
		notes: {
			'Charter.md': {at: 100, pinned: false, colour: '', category: '', archived: false, order: 'a0', kind: 'document'},
			'Quick note.md': {at: 100, pinned: false, colour: '', category: '', archived: false, order: 'a1'},
		},
		sections: {at: 100, list: []},
	})));
	await rA.sync();
	await rB.save(CARDS_FILE, te.encode(JSON.stringify({
		version: 1,
		notes: {
			'Charter.md': {at: 50, pinned: true, colour: '', category: '', archived: false, order: 'a0'},
			'Quick note.md': {at: 120, pinned: true, colour: '', category: '', archived: false, order: 'a1'},
		},
		sections: {at: 100, list: []},
	})));
	await rB.sync();
	const merged = JSON.parse(td.decode((await remote.get(CARDS_FILE)).bytes));
	assert.equal(merged.notes['Charter.md']?.kind, 'document');
	assert.equal(Object.hasOwn(merged.notes['Quick note.md'], 'kind'), false);
	assert.equal(merged.notes['Quick note.md']?.pinned, true);
});

test('guarded save on an externally edited document note keeps both versions as kind=document', async () => {
	const a = owned('conflict-doc');
	const v1 = '# Spec\n\nInitial.\n';
	const externalV2 = '# Spec\n\nEdited elsewhere.\n';
	const editorV2 = '# Spec\n\nEdited in note-document state.\n';
	const created = await a.folder.create(v1, 'Spec.md', {kind: 'document'});
	const id = created.index.notes['Spec.md'].id;
	const d1 = await contentHash(v1);
	await a.folder.save({file: 'Spec.md', id, expectedDigest: d1, text: externalV2});
	const saved = await a.folder.save({file: 'Spec.md', id, expectedDigest: [d1], text: editorV2});
	assert.equal(saved.copied, true);
	assert.equal(saved.file, 'Spec kept.md');
	assert.equal(a.text('Spec.md'), externalV2);
	assert.equal(a.text('Spec kept.md'), editorV2);
	const after = (await a.folder.read()).index;
	assert.equal(after.notes['Spec.md']?.kind, 'document');
	assert.equal(after.notes['Spec kept.md']?.kind, 'document');
});
