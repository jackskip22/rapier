// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});

function makeLocal(id, clock) {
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
	return {data, store, folder: createFolder({store, shared: false, namespace: () => id, clock}), text: f => data.has(f) ? td.decode(data.get(f)) : null};
}

function makeMemoryStore() {
	const areas = new Map([['', new Map()], ['attachments', new Map()], ['audio', new Map()], ['.rapier/history', new Map()], ['.rapier/removed', new Map()]]);
	let revSeq = 0;
	const areaOf = area => ({
		place: 'webdav:https://example.test/dav:RestoreTrash:m1',
		area: sub => areaOf(area ? `${area}/${sub}` : sub),
		async list() { return [...(areas.get(area) || new Map()).entries()].map(([name, r]) => ({name, rev: r.rev, size: r.bytes.byteLength})); },
		async get(name) { const r = (areas.get(area) || new Map()).get(name); return r ? {bytes: r.bytes.slice(), rev: r.rev} : null; },
		async put(name, bytes, cond = {}) {
			let m = areas.get(area); if (!m) areas.set(area, m = new Map());
			const cur = m.get(name);
			if (cond.ifAbsent && cur) { const e = new Error('exists'); e.code = 'conflict'; throw e; }
			if (cond.ifRev && (!cur || cur.rev !== cond.ifRev)) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			const rev = `"r${++revSeq}"`; m.set(name, {bytes: Uint8Array.from(bytes), rev}); return {rev};
		},
		async remove(name, cond = {}) {
			const m = areas.get(area), cur = m?.get(name);
			if (!cur) return false;
			if (cond.ifRev && cur.rev !== cond.ifRev) { const e = new Error('stale'); e.code = 'conflict'; throw e; }
			m.delete(name); return true;
		},
	});
	return areaOf('');
}

test('restoring a synced removed note preserves an unrelated local trashed note at the same filename', async t => {
	let clockMs = Date.UTC(2026, 11, 8, 10, 0, 0);
	const remote = makeMemoryStore();
	const devA = makeLocal('trash-a', () => clockMs);
	const devB = makeLocal('trash-b', () => clockMs);
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const sessA = createPlainSession({folder: devA.folder, store: remote, provider: 'webdav', place: remote.place, device: 'phoneA', now: () => clockMs});
	await sessA.connect();
	const remoteText = '# Remote Idea\n\nDeleted on Device A and kept in 30-day removed notes.\n';
	await devA.folder.create(remoteText, 'Draft.md');
	assert.equal((await sessA.syncNow()).state, 'synced');

	clockMs += 60_000;
	await devA.folder.mark(['Draft.md']);
	assert.equal((await sessA.syncNow()).state, 'synced');
	await sessA.syncHistory({deviceLabel: 'iPhone'});

	const sessB = createPlainSession({folder: devB.folder, store: remote, provider: 'webdav', place: remote.place, device: 'laptopB', now: () => clockMs});
	await sessB.connect();
	assert.equal((await sessB.syncNow()).state, 'synced');

	const localTrashedText = '# Local Private Draft\n\nWords sitting in Device B Trash that must survive.\n';
	await devB.folder.create(localTrashedText, 'Draft.md');
	await devB.folder.mark(['Draft.md']);

	const removed = await sessB.removedNotes();
	const row = removed.find(r => r.file === 'Draft.md');
	assert.ok(row, 'lists Draft.md in removedNotes()');
	const restored = await sessB.restoreRemovedNote(row);
	assert.equal(restored.file, 'Draft.md');
	assert.equal(devB.text('Draft.md'), remoteText);

	const notesB = (await devB.folder.read()).index.notes;
	assert.equal(notesB['Draft.md'].trashed, false);
	const trashedKept = Object.entries(notesB).find(([, entry]) => entry.trashed === true);
	assert.ok(trashedKept, 'pre-existing local trashed note must remain in Trash');
	assert.equal(devB.text(trashedKept[0]), localTrashedText, 'trashed note keeps its exact original words');

	clockMs += 60_000;
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal(devA.text('Draft.md'), remoteText);
});
