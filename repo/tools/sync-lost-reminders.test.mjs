// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import {owned, metadata} from './witnesses/_notes-rig.mjs';
import {declarations} from './check-satellite-support.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {replica} from '../notes/sync-replica.mjs';
import * as Model from '../notes/model.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const error = code => Object.assign(new Error(code), {code});

function remote(place = 'remind:store') {
	const data = new Map();
	let serial = 0;
	const replace = (path, value) => { const rev = String(++serial); data.set(path, {bytes: value.slice(), rev}); return {rev}; };
	const view = prefix => ({
		place,
		area: name => view(prefix + name + '/'),
		list: async () => [...data].filter(([name]) => name.startsWith(prefix) && !name.slice(prefix.length).includes('/')).map(([name, row]) => ({name: name.slice(prefix.length), rev: row.rev, size: row.bytes.length})),
		get: async name => { const row = data.get(prefix + name); return row ? {...row, bytes: row.bytes.slice()} : null; },
		put: async (name, value, condition = {}) => {
			const old = data.get(prefix + name);
			if (condition.ifAbsent ? old : !old || old.rev !== condition.ifRev) throw error('conflict');
			return replace(prefix + name, value);
		},
		remove: async (name, condition = {}) => {
			const old = data.get(prefix + name);
			if (old && old.rev !== condition.ifRev) throw error('conflict');
			return data.delete(prefix + name);
		},
	});
	return {store: view(''), data, replace};
}

function memoryDisk() {
	const data = new Map();
	return {
		async get(k) { return data.get(k)?.slice(); },
		async put(k, v) { data.set(k, v.slice()); },
		async delete(k) { return data.delete(k); },
		async keys(p = '') { return [...data.keys()].filter(k => k.startsWith(p)); },
	};
}

async function settle(session) {
	let result;
	for (let pass = 0; pass < 3; pass++) {
		result = await session.syncNow();
		if (session.status().state === 'synced') return result;
	}
	assert.equal(session.status().state, 'synced', JSON.stringify(result));
}

test('one-off, snooze, custom repeat and cross-device dismissal sync and silence the other device', async t => {
	let clock = 1796300000000;
	const now = () => (clock += 1000);
	const cloud = remote();
	const phone = owned('rem-phone'), tablet = owned('rem-tablet');
	t.after(async () => { await phone.folder.close(); await tablet.folder.close(); });

	const dueAt = 1796304000000;
	await phone.folder.create('# Call Mum\n', 'Call.md');
	await phone.folder.create('# Vitamins\n', 'Vitamins.md');

	let idx = (await phone.folder.read()).index;
	let next = Model.setRemind(idx, 'Call.md', {at: dueAt, snoozeMinutes: 15});
	next = Model.setRemind(next, 'Vitamins.md', {at: dueAt, repeat: 'custom', every: 3, unit: 'weeks', snoozeMinutes: 20});
	await phone.folder.metadata(idx, next);

	const sPhone = createPlainSession({folder: phone.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'phone', enabled: true, now});
	const sTablet = createPlainSession({folder: tablet.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'tablet', enabled: true, now});
	await sPhone.connect();
	await sTablet.connect();

	await settle(sPhone);
	await settle(sTablet);

	let tIdx = (await tablet.folder.read()).index;
	assert.deepEqual(tIdx.notes['Call.md'].remind, {at: dueAt, snoozeMinutes: 15});
	assert.deepEqual(tIdx.notes['Vitamins.md'].remind, {at: dueAt, every: 3, repeat: 'custom', snoozeMinutes: 20, unit: 'weeks'});
	assert.equal(Model.nextReminderAt(tIdx.notes['Call.md'], dueAt), dueAt);

	idx = (await phone.folder.read()).index;
	const callId = idx.notes['Call.md'].id;
	next = Model.changeReminders(idx, [{id: callId, remind: JSON.stringify(Model.cleanRemind(idx.notes['Call.md'].remind))}], {kind: 'snooze'}, dueAt);
	await phone.folder.metadata(idx, next);
	await settle(sPhone);
	await settle(sTablet);

	tIdx = (await tablet.folder.read()).index;
	assert.equal(tIdx.notes['Call.md'].remindSnoozedUntil, dueAt + 15 * 60000);
	assert.equal(Model.nextReminderAt(tIdx.notes['Call.md'], dueAt + 60000), dueAt + 15 * 60000);

	const tCallId = tIdx.notes['Call.md'].id;
	const tDone = Model.changeReminders(tIdx, [{id: tCallId, remind: JSON.stringify(Model.cleanRemind(tIdx.notes['Call.md'].remind))}], {kind: 'done'}, dueAt + 2 * 60000);
	await tablet.folder.metadata(tIdx, tDone);
	await settle(sTablet);
	await settle(sPhone);

	const pIdx = (await phone.folder.read()).index;
	assert.equal(Model.nextReminderAt(pIdx.notes['Call.md'], dueAt + 2 * 60000), null);
	assert.equal(Model.nativeReminderRows(pIdx).find(r => r.file === 'Call.md').snoozedUntil, 0);
	assert.equal(Model.nativeReminderRows(pIdx).find(r => r.file === 'Call.md').done >= dueAt, true);
});

test('rule-bound merge keeps Math.max on recurring dismissals, lets concurrent Done silence Snooze, and drops stale dismissals when schedule changes', async t => {
	let clock = 1796400000000;
	const now = () => (clock += 1000);
	const cloud = remote();
	const phone = owned('rem-rule-phone'), tablet = owned('rem-rule-tablet');
	t.after(async () => { await phone.folder.close(); await tablet.folder.close(); });

	const day1 = 1796410000000, day2 = day1 + 86400000;
	await phone.folder.create('# Standup\n', 'Standup.md');
	await phone.folder.create('# Flight\n', 'Flight.md');

	let idx = (await phone.folder.read()).index;
	let next = Model.setRemind(idx, 'Standup.md', {at: day1, repeat: 'daily'});
	next = Model.setRemind(next, 'Flight.md', {at: day1});
	await phone.folder.metadata(idx, next);

	const sPhone = createPlainSession({folder: phone.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'phone', enabled: true, now});
	const sTablet = createPlainSession({folder: tablet.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'tablet', enabled: true, now});
	await sPhone.connect();
	await sTablet.connect();
	await settle(sPhone);
	await settle(sTablet);

	idx = (await phone.folder.read()).index;
	next = Model.changeReminders(idx, [{id: idx.notes['Standup.md'].id, remind: JSON.stringify(Model.cleanRemind(idx.notes['Standup.md'].remind))}], {kind: 'snooze'}, day1);
	await phone.folder.metadata(idx, next);

	let tIdx = (await tablet.folder.read()).index;
	let tNext = Model.changeReminders(tIdx, [{id: tIdx.notes['Standup.md'].id, remind: JSON.stringify(Model.cleanRemind(tIdx.notes['Standup.md'].remind))}], {kind: 'done'}, day1);
	await tablet.folder.metadata(tIdx, tNext);

	await settle(sPhone);
	await settle(sTablet);
	await settle(sPhone);

	assert.equal(Model.nativeReminderRows((await phone.folder.read()).index).find(r => r.file === 'Standup.md').snoozedUntil, 0);
	assert.equal(Model.nativeReminderRows((await phone.folder.read()).index).find(r => r.file === 'Standup.md').done, day1);

	tIdx = (await tablet.folder.read()).index;
	tNext = Model.acknowledgeRemind(tIdx, 'Standup.md', day2);
	await tablet.folder.metadata(tIdx, tNext);
	await settle(sTablet);

	await metadata(phone, {pinned: true}, 'Standup.md');
	await settle(sPhone);
	await settle(sTablet);

	assert.equal((await tablet.folder.read()).index.notes['Standup.md'].pinned, true);
	assert.equal(Model.nativeReminderRows((await phone.folder.read()).index).find(r => r.file === 'Standup.md').done, day2);

	tIdx = (await tablet.folder.read()).index;
	tNext = Model.acknowledgeRemind(tIdx, 'Flight.md', day1);
	await tablet.folder.metadata(tIdx, tNext);
	await settle(sTablet);

	idx = (await phone.folder.read()).index;
	next = Model.setRemind(idx, 'Flight.md', {at: day2});
	await phone.folder.metadata(idx, next);
	await settle(sPhone);
	await settle(sTablet);

	assert.equal(Model.nextReminderAt((await phone.folder.read()).index.notes['Flight.md'], day1 + 1000), day2);
	assert.equal(Model.nextReminderAt((await tablet.folder.read()).index.notes['Flight.md'], day1 + 1000), day2);
});

test('_rapierNotesFolderChanged reschedules native alarms even while Notes cards view is closed', async () => {
	const src = await readFile(new URL('../notes/notes.js', import.meta.url), 'utf8');
	let renders = 0, remindSyncs = 0;
	const state = {
		open: false,
		reloading: null,
		reloadAgain: false,
		currentProof: null,
		savedReceipt: null,
		index: {notes: {}},
	};
	const ctx = vm.createContext({
		_rapierNotes: state,
		_rapierNotesLoad: async () => {},
		_rapierNotesRender: () => { renders++; },
		_rapierNotesRemindSync: () => { remindSyncs++; },
		_rapierNotesConflictPaint: () => {},
		_rapierNotesIndexingBegin: () => {},
		console,
	});
	vm.runInContext(declarations(src, ['_rapierNotesFolderChanged']), ctx);
	await ctx._rapierNotesFolderChanged();
	assert.equal(renders, 0);
	assert.equal(remindSyncs, 1);
});

test('malformed reminder fields in .rapier-cards.json hold cards with unreadable while neighbor notes settle', async () => {
	for (const bad of [
		{version: 1, notes: {'A.md': {at: 1, remind: 'tomorrow'}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, remind: {at: -5}}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, remind: {at: 1000, extra: true}}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, remindDone: 1000}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, remind: {at: 1000}, remindSnoozedUntil: 'later'}}, sections: {at: 1, list: []}},
	]) {
		const cloud = remote();
		cloud.replace('.rapier-cards.json', te.encode(JSON.stringify(bad)));
		cloud.replace('Good.md', te.encode('# Good\n'));
		const r = await replica({disk: memoryDisk(), store: cloud.store, device: 'phone'});
		await r.sync();
		assert.deepEqual(r.status().attention, [{name: '.rapier-cards.json', reason: 'unreadable'}]);
		assert.equal(td.decode((await r.files())['Good.md']), '# Good\n');
	}
});
