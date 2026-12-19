// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const RED_PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'));
const BLUE_PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64'));

function makeLocal(id) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async k => data.get(k)?.slice() ?? null,
		list: async (p = '') => [...data.keys()]
			.filter(n => p ? n.startsWith(p + '/') && !n.slice(p.length + 1).includes('/') : !n.includes('/'))
			.map(n => p ? n.slice(p.length + 1) : n),
		write: async (k, v) => { data.set(k, Uint8Array.from(v)); },
		remove: async k => { data.delete(k); },
		stat: async k => data.has(k) ? {size: data.get(k).byteLength} : null,
		removeThumbnails: async () => {},
	};
	const folder = createFolder({store, shared: false, namespace: () => id});
	return {
		data,
		store,
		folder,
		text: f => data.has(f) ? td.decode(data.get(f)) : null,
	};
}

function makeMemoryPlainStore(place = 'webdav:https://example.test/dav:WikiVault:m1') {
	const areas = new Map([['', new Map()], ['attachments', new Map()], ['audio', new Map()]]);
	let revSeq = 0;
	const areaOf = area => ({
		place,
		area: sub => areaOf(area ? `${area}/${sub}` : sub),
		async list() {
			const m = areas.get(area) || new Map();
			return [...m.entries()].map(([name, row]) => ({name, rev: row.rev, size: row.bytes.byteLength}));
		},
		async get(name) {
			const row = (areas.get(area) || new Map()).get(name);
			return row ? {bytes: row.bytes.slice(), rev: row.rev} : null;
		},
		async put(name, bytes, cond = {}) {
			let m = areas.get(area);
			if (!m) areas.set(area, m = new Map());
			const cur = m.get(name);
			if (cond.ifAbsent && cur) { const e = new Error('exists'); e.code = 'conflict'; throw e; }
			if (cond.ifRev && (!cur || cur.rev !== cond.ifRev)) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			const rev = `"r${++revSeq}"`;
			m.set(name, {bytes: Uint8Array.from(bytes), rev});
			return {rev};
		},
		async remove(name, cond = {}) {
			const m = areas.get(area);
			const cur = m?.get(name);
			if (!cur) return false;
			if (cond.ifRev && cur.rev !== cond.ifRev) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			m.delete(name);
			return true;
		},
	});
	return {...areaOf(''), areas};
}

test('4A: bare wikilink ![[diagram.png]] to attachments/diagram.png preserves link custody after first pull so remote attachment deletion never destroys still-embedded media', async t => {
	const remote = makeMemoryPlainStore('webdav:https://example.test/dav:Wiki4A:m1');
	await remote.put('Architecture.md', te.encode('# Architecture\n\n![[diagram.png]]\n'), {ifAbsent: true});
	await remote.area('attachments').put('diagram.png', RED_PNG, {ifAbsent: true});

	const devB = makeLocal('wiki-4a');
	t.after(() => devB.folder.close());
	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 'webdav', place: 'Wiki4A', device: 'laptop'});
	await sessB.connect();
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.deepEqual(await devB.folder.store.read('attachments/diagram.png'), RED_PNG);

	remote.areas.get('attachments').delete('diagram.png');
	await sessB.syncNow();

	assert.equal(sessB.status().state, 'synced');
	assert.deepEqual(
		(await remote.area('attachments').get('diagram.png'))?.bytes,
		RED_PNG,
		'still-embedded attachments/diagram.png must be republished to remote storage'
	);
});

test('4B: offline attachment name collision rewrites bare wikilink ![[chart.png]] instead of silently displaying the other device picture', async t => {
	const remote = makeMemoryPlainStore('webdav:https://example.test/dav:Wiki4B:m1');
	const devA = makeLocal('wiki-4b-a');
	const devB = makeLocal('wiki-4b-b');
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const sessA = createPlainSession({folder: devA.folder, store: remote, provider: 'webdav', place: 'Wiki4B', device: 'phoneA'});
	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 'webdav', place: 'Wiki4B', device: 'laptopB'});
	await sessA.connect();
	await sessB.connect();

	await devA.folder.createAttachment('chart.png', RED_PNG, {exact: true});
	await devA.folder.create('# From A\n\n![](attachments/chart.png)\n', 'NoteA.md');
	assert.equal((await sessA.syncNow()).state, 'synced');

	await devB.folder.createAttachment('chart.png', BLUE_PNG, {exact: true});
	await devB.folder.create('# From B\n\n![[chart.png]]\n', 'NoteB.md');
	assert.equal((await sessB.syncNow()).state, 'synced');

	const noteBText = devB.text('NoteB.md');
	assert.notEqual(noteBText, '# From B\n\n![[chart.png]]\n', 'NoteB.md bare wikilink must be rewritten to relocated picture');
	const match = /!\[\[([^\]]+)\]\]/.exec(noteBText);
	assert.ok(match, `expected rewritten wikilink in NoteB.md, got: ${noteBText}`);
	assert.deepEqual(await devB.folder.store.read('attachments/' + match[1]), BLUE_PNG, 'NoteB.md points to Device B BLUE_PNG');
	assert.deepEqual(await devB.folder.store.read('attachments/chart.png'), RED_PNG, 'attachments/chart.png holds Device A RED_PNG');
});

test('4C: moving a root Obsidian picture into attachments/ outside Rapier syncs cleanly without inventing a phantom alias', async t => {
	const remote = makeMemoryPlainStore('webdav:https://example.test/dav:Wiki4C:m1');
	await remote.put('Sketch.md', te.encode('# Sketch\n\n![[sketch.png]]\n'), {ifAbsent: true});
	await remote.put('sketch.png', RED_PNG, {ifAbsent: true});

	const dev = makeLocal('wiki-4c');
	t.after(() => dev.folder.close());
	const sess = createPlainSession({folder: dev.folder, store: remote, provider: 'webdav', place: 'Wiki4C', device: 'phone'});
	await sess.connect();
	assert.equal((await sess.syncNow()).state, 'synced');
	assert.deepEqual(await dev.folder.store.read('attachments/sketch.png'), RED_PNG);

	remote.areas.get('').delete('sketch.png');
	await remote.area('attachments').put('sketch.png', RED_PNG, {ifAbsent: true});
	const curNote = remote.areas.get('').get('Sketch.md');
	await remote.put('Sketch.md', te.encode('# Sketch\n\n![[sketch.png]]\n\nMoved tidy!\n'), {ifRev: curNote.rev});

	const res = await sess.syncNow();
	assert.equal(res.state, 'synced', `expected synced after moving root picture to attachments/, got ${JSON.stringify(res)}`);
	assert.ok(!dev.text('Sketch.md').includes('sketch%202.png') && !dev.text('Sketch.md').includes('sketch 2.png'), 'no phantom sketch 2.png alias invented');
	assert.deepEqual(await dev.folder.store.read('attachments/sketch.png'), RED_PNG);
});
