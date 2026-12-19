// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {owned, metadata} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {replica} from '../notes/sync-replica.mjs';
import {addSection, setCollapsed} from '../notes/model.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const error = code => Object.assign(new Error(code), {code});

function remote(place = 'cards:store') {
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

test('kind, skill and agent attribution sync sparsely in .rapier-cards.json v1 and clear cleanly', async t => {
	let clock = 1796216400000;
	const now = () => (clock += 1000);
	const cloud = remote();
	const one = owned('cards-meta-one'), two = owned('cards-meta-two');
	t.after(async () => { await one.folder.close(); await two.folder.close(); });

	await one.folder.create('# Draft Spec\n\nKept document.\n', 'Spec.md', {kind: 'document'});
	await one.folder.create('# Review Checklist\n\nSkill instructions.\n', 'Reviewer.md', {skill: true, agent: {by: 'claude-code', at: 1796200000000}});
	await one.folder.create('# Plain Note\n\nOrdinary.\n', 'Plain.md');

	const s1 = createPlainSession({folder: one.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'desk', enabled: true, now});
	const s2 = createPlainSession({folder: two.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'phone', enabled: true, now});
	await s1.connect();
	await s2.connect();

	await settle(s1);
	const cards1 = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	assert.equal(cards1.version, 1);
	assert.equal(cards1.notes['Spec.md'].kind, 'document');
	assert.equal(Object.hasOwn(cards1.notes['Spec.md'], 'skill'), false);
	assert.equal(cards1.notes['Reviewer.md'].skill, true);
	assert.deepEqual(cards1.notes['Reviewer.md'].agent, {by: 'claude-code', at: 1796200000000});
	assert.equal(Object.hasOwn(cards1.notes['Plain.md'], 'kind'), false);
	assert.equal(Object.hasOwn(cards1.notes['Plain.md'], 'skill'), false);
	assert.equal(Object.hasOwn(cards1.notes['Plain.md'], 'agent'), false);

	await settle(s2);
	const idx2 = (await two.folder.read()).index;
	assert.equal(idx2.notes['Spec.md'].kind, 'document');
	assert.equal(idx2.notes['Reviewer.md'].skill, true);
	assert.deepEqual(idx2.notes['Reviewer.md'].agent, {by: 'claude-code', at: 1796200000000});
	assert.equal(idx2.notes['Plain.md'].skill, false);
	assert.equal(idx2.notes['Plain.md'].kind, undefined);

	await metadata(two, {skill: false}, 'Reviewer.md');
	await settle(s2);
	const cards2 = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	assert.equal(Object.hasOwn(cards2.notes['Reviewer.md'], 'skill'), false);
	await settle(s1);
	assert.equal((await one.folder.read()).index.notes['Reviewer.md'].skill, false);
});

test('custom section collapse and built-in collapse sync without clobbering fresh skills auto-collapse or unknown keys', async t => {
	let clock = 1796220000000;
	const now = () => (clock += 1000);
	const cloud = remote();
	const one = owned('cards-collapse-one'), two = owned('cards-collapse-two'), three = owned('cards-collapse-three');
	t.after(async () => { await one.folder.close(); await two.folder.close(); await three.folder.close(); });

	await one.folder.create('# One\n', 'One.md');
	let before = (await one.folder.read()).index;
	let next = addSection(addSection(before, 'Work'), 'Home');
	next = setCollapsed(next, 'Work', true);
	await one.folder.metadata(before, next);

	const s1 = createPlainSession({folder: one.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'desk', enabled: true, now});
	const s2 = createPlainSession({folder: two.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'phone', enabled: true, now});
	const s3 = createPlainSession({folder: three.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'tablet', enabled: true, now});
	await s1.connect();
	await s2.connect();
	await s3.connect();

	await settle(s1);
	const firstCards = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	assert.deepEqual(firstCards.sections.collapsed, {Work: true});
	assert.equal(Object.hasOwn(firstCards, 'collapsed'), false);

	await settle(s2);
	let idx2 = (await two.folder.read()).index;
	assert.deepEqual(idx2.sections, [{name: 'Work', collapsed: true}, {name: 'Home', collapsed: false}]);
	assert.equal(idx2.collapsed.skills, true);

	before = idx2;
	next = setCollapsed(setCollapsed(before, 'skills', false), 'Home', true);
	await two.folder.metadata(before, next);
	await settle(s2);

	const before1 = (await one.folder.read()).index;
	const next1 = setCollapsed(setCollapsed(before1, 'Work', false), 'pinned', true);
	await one.folder.metadata(before1, next1);
	await settle(s1);
	await settle(s2);

	const merged1 = (await one.folder.read()).index, merged2 = (await two.folder.read()).index;
	assert.deepEqual(merged1.sections, [{name: 'Work', collapsed: false}, {name: 'Home', collapsed: true}]);
	assert.deepEqual(merged2.sections, [{name: 'Work', collapsed: false}, {name: 'Home', collapsed: true}]);
	assert.equal(merged1.collapsed.skills, false);
	assert.equal(merged1.collapsed.pinned, true);
	assert.equal(merged2.collapsed.skills, false);
	assert.equal(merged2.collapsed.pinned, true);

	const raw = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	raw.futureRoot = {flag: 1};
	raw.notes['One.md'].icon = 'star';
	cloud.replace('.rapier-cards.json', te.encode(JSON.stringify(raw)));

	await settle(s3);
	const idx3 = (await three.folder.read()).index;
	assert.equal(idx3.collapsed.skills, false);
	assert.equal(idx3.collapsed.pinned, true);
	assert.deepEqual(idx3.sections, [{name: 'Work', collapsed: false}, {name: 'Home', collapsed: true}]);

	const b3 = idx3, n3 = setCollapsed(b3, 'skills', true);
	await three.folder.metadata(b3, n3);
	await settle(s3);
	await settle(s1);
	assert.equal((await one.folder.read()).index.collapsed.skills, true);
	const afterCards = JSON.parse(td.decode(cloud.data.get('.rapier-cards.json').bytes));
	assert.deepEqual(afterCards.futureRoot, {flag: 1});
	assert.equal(afterCards.notes['One.md'].icon, 'star');
});

test('malformed kind, skill, agent or collapse fields in .rapier-cards.json hold only cards with unreadable', async () => {
	for (const bad of [
		{version: 1, notes: {'A.md': {at: 1, skill: 'yes'}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, kind: 42}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, agent: {by: '', at: 1}}}, sections: {at: 1, list: []}},
		{version: 1, notes: {'A.md': {at: 1, agent: {by: 'bot', at: 1, extra: true}}}, sections: {at: 1, list: []}},
		{version: 1, notes: {}, sections: {at: 1, list: ['Work'], collapsed: {Work: 'yes'}}},
		{version: 1, notes: {}, sections: {at: 1, list: []}, collapsed: {at: 1, skills: 'no'}},
	]) {
		const cloud = remote();
		cloud.replace('.rapier-cards.json', te.encode(JSON.stringify(bad)));
		cloud.replace('Good.md', te.encode('# Good\n'));
		const r = await replica({disk: memoryDisk(), store: cloud.store, device: 'desk'});
		await r.sync();
		assert.deepEqual(r.status().attention, [{name: '.rapier-cards.json', reason: 'unreadable'}]);
		assert.equal(td.decode((await r.files())['Good.md']), '# Good\n');
	}
});
