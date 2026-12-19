// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {owned, te} from './witnesses/_notes-rig.mjs';

function makeRemoteStore() {
	const areas = new Map([['', new Map()], ['attachments', new Map()], ['audio', new Map()]]);
	let revSeq = 0;
	let cutAfterGets = Infinity, gets = 0;
	const makeArea = area => ({
		place: 'memory://sections-first-pull',
		area: sub => makeArea(area ? `${area}/${sub}` : sub),
		async list() {
			const m = areas.get(area) || new Map();
			return [...m.entries()].map(([name, row]) => ({name, rev: row.rev, size: row.bytes.byteLength}));
		},
		async get(name) {
			const n = ++gets;
			await Promise.resolve();
			if (n > cutAfterGets) {
				await new Promise(r => setTimeout(r, 20));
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

test('first sync of a full multi-section workspace pulls all notes, code files, pictures, recordings, and section order in one pass', async t => {
	let clockMs = 1_700_000_000_000;
	const remote = makeRemoteStore();
	const devA = owned('dev-a', {clock: () => clockMs});
	const devB = owned('dev-b', {clock: () => clockMs});
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	const n1 = await devA.folder.create('# Launch Plan\n\nAlpha ready.\n', 'Work/Launch Plan.md');
	await devA.folder.controls({
		file: n1.file,
		id: n1.index.notes[n1.file].id,
		fields: {pinned: true, colour: 'teal', tags: ['launch', 'sync']},
	});
	await devA.folder.create('# Groceries\n\n- [x] Coffee\n', 'Personal/Groceries.md');
	await devA.folder.create('# Journal\n\nEntry.\n', 'Journal.md');
	await devA.folder.create('# Shared Policy\n\nPolicy.\n', 'Shared Policy.md');
	await devA.folder.create('# Retention Rules\n\n30 days.\n', 'Retention Rules.md');
	await devA.folder.create('export const add = (a, b) => a + b;\n', 'helper.js', {kind: 'code'});
	const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
	const pic = await devA.folder.createAttachment('diagram.png', pngBytes);
	await devA.folder.create(`# Architecture Diagram\n\n![Diagram](attachments/${encodeURIComponent(pic.name)})\n`, 'Architecture Diagram.md');
	const rec = await devA.folder.create('# Voice Memo\n\nSpoken.\n', 'Voice Memo.md');
	const webmBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
	const aud = await devA.folder.createAudio(rec.file, 'audio/webm', webmBytes);
	const recSnap = await devA.folder.read({bodies: [rec.file]});
	const recRaw = recSnap.bodies.get(rec.file);
	const recDig = [...new Uint8Array(await crypto.subtle.digest('SHA-256', recRaw))].map(x => x.toString(16).padStart(2, '0')).join('');
	await devA.folder.save({
		file: rec.file,
		id: rec.index.notes[rec.file].id,
		expectedDigest: recDig,
		text: `# Voice Memo\n\n[Recording 0:04](audio/${encodeURIComponent(aud.name)})\n\nSpoken.\n`,
	});

	const sessionA = createPlainSession({folder: devA.folder, store: remote, provider: 'webdav', place: remote.place, device: 'device-a', now: () => clockMs});
	await sessionA.connect();
	const runA = await sessionA.syncNow();
	assert.equal(runA.state, 'synced');

	clockMs += 60_000;
	const sessionB = createPlainSession({folder: devB.folder, store: remote, provider: 'webdav', place: remote.place, device: 'device-b', now: () => clockMs});
	await sessionB.connect();
	const runB = await sessionB.syncNow();
	assert.equal(runB.state, 'synced', `expected synced on Device B, got ${JSON.stringify(runB)}`);
	assert.deepEqual(runB.attention, []);

	const snapA = await devA.folder.read();
	const snapB = await devB.folder.read();
	const liveA = Object.keys(snapA.index.notes).filter(f => !snapA.index.notes[f].trashed).sort();
	const liveB = Object.keys(snapB.index.notes).filter(f => !snapB.index.notes[f].trashed).sort();
	assert.deepEqual(liveB, liveA, 'Device B must receive all 8 workspace notes and code files');
	assert.deepEqual(snapB.index.sections.map(s => s.name), ['Work', 'Personal'], 'Device B must preserve Device A section order');
	assert.equal(snapB.index.notes['Work/Launch Plan.md'].pinned, true);
	assert.equal(snapB.index.notes['Work/Launch Plan.md'].colour, 'teal');
	assert.deepEqual(await devB.folder.store.list('attachments'), ['diagram.png']);
	assert.deepEqual(await devB.folder.store.list('audio'), [aud.name]);

	await remote.put('External/Field Report.md', te.encode('# Field Report\n\nFrom external app.\n'));
	clockMs += 10_000;
	const runExt = await sessionB.syncNow();
	assert.equal(runExt.state, 'synced');
	const afterExtB = (await devB.folder.read()).index;
	assert.ok(afterExtB.notes['External/Field Report.md'], 'External subfolder note must sync in');
	assert.ok(afterExtB.sections.some(s => s.name === 'External'), 'External section must be preserved');
});

test('cold reload mid-first-sync of a multi-section workspace preserves remote section order and completes cleanly', async t => {
	let clockMs = 1_700_000_000_000;
	const remote = makeRemoteStore();
	const devA = owned('dev-a-reload', {clock: () => clockMs});
	const devB = owned('dev-b-reload', {clock: () => clockMs});
	t.after(() => { devA.folder.close(); devB.folder.close(); });

	await devA.folder.create('# Z1\n', 'Zebra/Note 1.md');
	await devA.folder.create('# W1\n', 'Work/Note 2.md');
	await devA.folder.create('# P1\n', 'Personal/Note 3.md');
	for (let i = 4; i <= 8; i++) {
		await devA.folder.create(`# P${i}\n`, `Personal/Note ${i}.md`);
	}
	const snapA = await devA.folder.read();
	const collapsedWork = structuredClone(snapA.index);
	collapsedWork.sections.find(s => s.name === 'Work').collapsed = true;
	await devA.folder.metadata(snapA.index, collapsedWork);

	const sessionA = createPlainSession({folder: devA.folder, store: remote, provider: 's3', place: remote.place, device: 'device-a', now: () => clockMs});
	await sessionA.connect();
	await sessionA.syncNow();

	clockMs += 60_000;
	const sessionB1 = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'device-b', now: () => clockMs});
	await sessionB1.connect();
	remote.cutGets(7);
	await sessionB1.syncNow();

	remote.heal();
	clockMs += 30_000;
	const sessionB2 = createPlainSession({folder: devB.folder, store: remote, provider: 's3', place: remote.place, device: 'device-b', now: () => clockMs});
	const runB2 = await sessionB2.syncNow();
	assert.equal(runB2.state, 'synced');

	const finalB = (await devB.folder.read()).index;
	assert.equal(Object.keys(finalB.notes).filter(f => !finalB.notes[f].trashed).length, 8);
	assert.deepEqual(finalB.sections.map(s => s.name), ['Zebra', 'Work', 'Personal']);
	assert.equal(finalB.sections.find(s => s.name === 'Work')?.collapsed, true);
});
