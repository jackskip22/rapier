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
	return {data, store, folder: createFolder({store, shared: false, namespace: () => id, clock})};
}

function makeRemoteStore() {
	const areas = new Map([['', new Map()], ['attachments', new Map()], ['audio', new Map()]]);
	let revSeq = 0;
	let cutAfterGets = Infinity, gets = 0;
	const makeArea = area => ({
		place: 'memory://first-pull-reload',
		area: sub => makeArea(area ? `${area}/${sub}` : sub),
		async list() {
			const m = areas.get(area) || new Map();
			return [...m.entries()].map(([name, row]) => ({name, rev: row.rev, size: row.bytes.byteLength}));
		},
		async get(name) {
			const n = ++gets;
			await Promise.resolve();
			if (n > cutAfterGets) {
				await new Promise(r => setTimeout(r, 25));
				const err = new Error('network dropped mid-first-sync');
				err.code = 'network';
				throw err;
			}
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
	return {
		...makeArea(''),
		areas,
		cutGets(limit) { gets = 0; cutAfterGets = limit; },
		heal() { cutAfterGets = Infinity; },
	};
}

test('reload mid-first-sync preserves remote card order and offline pin without clobbering .rapier-cards.json', async t => {
	let clockMs = 1_700_000_000_000;
	const remote = makeRemoteStore();
	const devA = makeLocal('dev-a', () => clockMs);
	const devB = makeLocal('dev-b', () => clockMs);
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const names = Array.from({length: 8}, (_, i) => `Note ${i + 1}.md`);
	for (const name of names) {
		await devA.folder.create(`# ${name}\n\nBody of ${name}\n`, name);
	}
	const snapA = await devA.folder.read();
	const customA = structuredClone(snapA.index);
	names.forEach((name, idx) => {
		customA.notes[name].order = `z${9 - idx}`;
	});
	customA.notes['Note 8.md'].colour = 'yellow';
	await devA.folder.metadata(snapA.index, customA);

	const sessionA = createPlainSession({
		folder: devA.folder,
		store: remote,
		provider: 's3',
		place: remote.place,
		device: 'device-a',
		now: () => clockMs,
	});
	await sessionA.connect();
	await sessionA.syncNow();
	assert.equal(sessionA.status().state, 'synced');

	const remoteCardsBefore = JSON.parse(td.decode(remote.areas.get('').get('.rapier-cards.json').bytes));
	assert.equal(remoteCardsBefore.notes['Note 1.md'].order, 'z9');
	assert.equal(remoteCardsBefore.notes['Note 8.md'].order, 'z2');

	clockMs += 60_000;
	const sessionB1 = createPlainSession({
		folder: devB.folder,
		store: remote,
		provider: 's3',
		place: remote.place,
		device: 'device-b',
		now: () => clockMs,
	});
	await sessionB1.connect();
	remote.cutGets(7);
	await sessionB1.syncNow();
	assert.equal((await devB.folder.store.list()).filter(f => f.endsWith('.md')).length, 6);

	const midB = await devB.folder.read();
	const pinnedB = structuredClone(midB.index);
	pinnedB.notes['Note 2.md'].pinned = true;
	await devB.folder.metadata(midB.index, pinnedB);

	remote.heal();
	clockMs += 30_000;
	const sessionB2 = createPlainSession({
		folder: devB.folder,
		store: remote,
		provider: 's3',
		place: remote.place,
		device: 'device-b',
		now: () => clockMs,
	});
	await sessionB2.syncNow();
	assert.equal(sessionB2.status().state, 'synced');

	const finalB = (await devB.folder.read()).index;
	for (let i = 0; i < names.length; i++) {
		assert.equal(finalB.notes[names[i]].order, `z${9 - i}`, `${names[i]} keeps remote curated order z${9 - i}`);
	}
	assert.equal(finalB.notes['Note 2.md'].pinned, true, 'offline pin on Note 2.md is preserved');
	assert.equal(finalB.notes['Note 8.md'].colour, 'yellow', 'remote colour on Note 8.md is preserved');

	const remoteCardsAfter = JSON.parse(td.decode(remote.areas.get('').get('.rapier-cards.json').bytes));
	for (let i = 0; i < names.length; i++) {
		assert.equal(remoteCardsAfter.notes[names[i]].order, `z${9 - i}`, `remote .rapier-cards.json keeps z${9 - i} for ${names[i]}`);
	}
	assert.equal(remoteCardsAfter.notes['Note 2.md'].pinned, true);
});

test('cold reload mid-first-sync with zero local edits completes pull without cardsApply conflict or overwriting remote order', async t => {
	let clockMs = 1_700_000_000_000;
	const remote = makeRemoteStore();
	const devA = makeLocal('dev-a2', () => clockMs);
	const devB = makeLocal('dev-b2', () => clockMs);
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const names = Array.from({length: 8}, (_, i) => `Card ${i + 1}.md`);
	for (const name of names) {
		await devA.folder.create(`# ${name}\n`, name);
	}
	const snapA = await devA.folder.read();
	const customA = structuredClone(snapA.index);
	names.forEach((name, idx) => { customA.notes[name].order = `z${9 - idx}`; });
	await devA.folder.metadata(snapA.index, customA);

	const sessionA = createPlainSession({folder: devA.folder, store: remote, provider: 's3', place: remote.place, device: 'device-a', now: () => clockMs});
	await sessionA.connect();
	await sessionA.syncNow();

	clockMs += 60_000;
	const sessionB1 = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'device-b', now: () => clockMs});
	await sessionB1.connect();
	remote.cutGets(7);
	await sessionB1.syncNow();
	assert.equal((await devB.folder.store.list()).filter(f => f.endsWith('.md')).length, 6);

	remote.heal();
	clockMs += 30_000;
	const sessionB2 = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'device-b', now: () => clockMs});
	await sessionB2.syncNow();
	assert.equal(sessionB2.status().state, 'synced');

	const finalB = (await devB.folder.read()).index;
	for (let i = 0; i < names.length; i++) {
		assert.equal(finalB.notes[names[i]].order, `z${9 - i}`, `${names[i]} keeps remote order z${9 - i}`);
	}
	const remoteCardsAfter = JSON.parse(td.decode(remote.areas.get('').get('.rapier-cards.json').bytes));
	for (let i = 0; i < names.length; i++) {
		assert.equal(remoteCardsAfter.notes[names[i]].order, `z${9 - i}`, `remote .rapier-cards.json keeps z${9 - i}`);
	}
});
