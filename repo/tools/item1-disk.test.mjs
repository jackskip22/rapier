// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {diskOwner, countedProvider, recordPull} from './item1-disk-fixture.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';

test('item 1: a newly connected second device adopts remote card choices instead of overwriting them', async t => {
	const a = diskOwner(t, 'review-cards-a'), b = diskOwner(t, 'review-cards-b'), cloud = countedProvider(t);
	t.after(async () => { await a.folder.close(); await b.folder.close(); });

	await a.folder.create('# First\n\nPinned words.\n', 'First.md');
	const beforeA = (await a.folder.read()).index, nextA = structuredClone(beforeA);
	nextA.sections = [{name: 'Work', collapsed: false}];
	Object.assign(nextA.notes['First.md'], {pinned: true, colour: 'yellow', category: 'Work', order: 'z9'});
	await a.folder.metadata(beforeA, nextA);

	let clockA = 1000, clockB = 2000;
	const sessionA = createPlainSession({folder: a.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'desk', now: () => ++clockA});
	await sessionA.connect();
	await sessionA.syncNow();

	const sessionB = createPlainSession({folder: b.folder, store: cloud.store, provider: 'webdav', place: 'Notes', device: 'phone', now: () => ++clockB});
	await sessionB.connect();
	await sessionB.syncNow();
	await recordPull(t, b, sessionB, cloud, 'first');
	await sessionB.syncNow();
	await recordPull(t, b, sessionB, cloud, 'second');

	const indexB = (await b.folder.read()).index;
	assert.equal(indexB.notes['First.md'].pinned, true);
	assert.equal(indexB.notes['First.md'].colour, 'yellow');
	assert.equal(indexB.notes['First.md'].category, 'Work');
	assert.equal(indexB.notes['First.md'].order, 'z9');
	assert.deepEqual(indexB.sections, [{name: 'Work', collapsed: false}]);

	await sessionA.syncNow();
	const indexA = (await a.folder.read()).index;
	assert.equal(indexA.notes['First.md'].pinned, true);
	assert.equal(indexA.notes['First.md'].colour, 'yellow');
	assert.equal(indexA.notes['First.md'].category, 'Work');
});

import {moveTo} from '../notes/model.mjs';
import {createFolder} from '../notes/folder.mjs';
const CARDS = '.rapier-cards.json';
const noteText = name => '# ' + name + '\n\nExact words.\n';
const session = (folder, cloud, device, now) => createPlainSession({folder, store: cloud.store, provider: 'webdav', place: 'Notes', device, now});
const cardRows = index => Object.fromEntries(Object.entries(index.notes).map(([name, row]) => [name, {order: row.order, pinned: row.pinned, colour: row.colour, category: row.category || '', archived: row.archived}]));
async function setup(a, cloud) {
	await a.folder.create(noteText('Second'), 'Second.md');
	await a.folder.create(noteText('First'), 'First.md');
	const before = (await a.folder.read()).index, next = structuredClone(before);
	next.sections = [{name: 'Work', collapsed: false}];
	Object.assign(next.notes['First.md'], {pinned: true, colour: 'yellow', category: 'Work', order: 'z9'});
	await a.folder.metadata(before, next);
	let clock = 1000;
	const one = session(a.folder, cloud, 'desk', () => ++clock);
	await one.connect(); await one.syncNow(); await one.syncNow();
	return one;
}
async function moveFirst(folder, position) {
	const before = (await folder.read()).index, next = structuredClone(before);
	assert.notEqual(moveTo(next, 'First.md', position), null);
	await folder.metadata(before, next);
	const after = (await folder.read()).index;
	assert.notEqual(after.notes['First.md'].order, before.notes['First.md'].order);
	assert.deepEqual({...cardRows(after)['First.md'], order: before.notes['First.md'].order}, cardRows(before)['First.md']);
	return after;
}
const storedOrder = (cloud, name) => JSON.parse(new TextDecoder().decode(cloud.files.get(CARDS).bytes)).notes[name]?.order;
const remoteSnapshot = cloud => [...cloud.files].map(([name, row]) => [name, row.rev, [...row.bytes]]).sort((a,b)=>a[0].localeCompare(b[0]));
test('item 1: a local order-only move before first agreement is the newer move, so it wins on both devices and the other card choices arrive', async t => {
	const a = diskOwner(t, 'review-order-a'), b = diskOwner(t, 'review-order-b'), cloud = countedProvider(t);
	t.after(async () => { await a.folder.close(); await b.folder.close(); });
	const one = await setup(a, cloud);
	await b.folder.create(noteText('Second'), 'Second.md'); await b.folder.create(noteText('First'), 'First.md');
	const moved = await moveFirst(b.folder, 0);
	let clock = 2000;
	const two = session(b.folder, cloud, 'phone', () => ++clock);
	await two.connect(); await two.syncNow();
	await recordPull(t, b, two, cloud, 'first');
	await two.syncNow();
	await recordPull(t, b, two, cloud, 'second');
	const rank = moved.notes['First.md'].order, here = (await b.folder.read()).index;
	assert.equal(two.status().state, 'synced');
	assert.equal(here.notes['First.md'].order, rank, 'the newer move keeps its place');
	assert.equal(here.notes['First.md'].pinned, true, 'the pin from the other device arrives');
	assert.equal(here.notes['First.md'].colour, 'yellow');
	assert.equal(storedOrder(cloud, 'First.md'), rank);
	await one.syncNow();
	assert.equal(one.status().state, 'synced');
	assert.equal((await a.folder.read()).index.notes['First.md'].order, rank, 'the older order gives way on the other device');
	assert.equal(a.text('First.md'), noteText('First')); assert.equal(b.text('First.md'), noteText('First'));
});
test('item 1: a real move after the note-owner arrival receipt and before cards arrives is the newer move and wins once the cards arrive', async t => {
	const a = diskOwner(t, 'review-arrival-a'), b = diskOwner(t, 'review-arrival-b'), cloud = countedProvider(t);
	t.after(async () => { await a.folder.close(); await b.folder.close(); });
	const one = await setup(a, cloud);
	await b.folder.create(noteText('Second'), 'Second.md');
	let clock = 2000;
	const edit = b.onArrival('First.md', async () => {
		const arriving = (await b.folder.read()).index.notes['First.md'];
		assert.equal(arriving.pinned, false, 'the card choice must not have arrived before the local edit');
		const result = await moveFirst(b.folder, 0);
		assert.equal(result.notes['First.md'].pinned, false, 'the local move commits before the remote pin');
		t.diagnostic(JSON.stringify({arrivalMove: result.notes['First.md'].order}));
		return result;
	});
	const two = session(b.folder, cloud, 'phone', () => ++clock);
	await two.connect(); await two.syncNow();
	const moved = await edit;
	await recordPull(t, b, two, cloud, 'first');
	await two.syncNow();
	await recordPull(t, b, two, cloud, 'second');
	assert.ok(moved);
	const rank = moved.notes['First.md'].order, here = (await b.folder.read()).index;
	assert.equal(two.status().state, 'synced');
	assert.equal(here.notes['First.md'].order, rank, 'the newer move keeps its place');
	assert.equal(here.notes['First.md'].pinned, true, 'the pin from the other device arrives');
	assert.equal(storedOrder(cloud, 'First.md'), rank);
	await one.syncNow();
	assert.equal((await a.folder.read()).index.notes['First.md'].order, rank, 'the older order gives way on the other device');
	assert.equal(a.text('First.md'), noteText('First')); assert.equal(b.text('First.md'), noteText('First'));
});
test('item 1: settled fresh receiver restarts idle with exact cards, sections and note bytes', async t => {
	const a = diskOwner(t, 'review-restart-a'), b = diskOwner(t, 'review-restart-b'), cloud = countedProvider(t);
	let reopened;
	t.after(async () => { await a.folder.close(); if (reopened) await reopened.close(); else await b.folder.close(); });
	const one = await setup(a, cloud);
	let clock = 2000;
	const two = session(b.folder, cloud, 'phone', () => ++clock);
	await two.connect(); await two.syncNow(); await two.syncNow();
	await one.syncNow();
	const ia = (await a.folder.read()).index, ib = (await b.folder.read()).index;
	assert.deepEqual(cardRows(ib), cardRows(ia)); assert.deepEqual(ib.sections, ia.sections);
	assert.equal(two.status().state, 'synced');
	assert.equal(b.text('First.md'), noteText('First')); assert.equal(b.text('Second.md'), noteText('Second'));
	assert.equal(a.text('First.md'), noteText('First')); assert.equal(a.text('Second.md'), noteText('Second'));
	assert.ok(!ib.notes['First.md'].syncCardArrival);
	const kept = remoteSnapshot(cloud), backing = b.folder.store;
	await b.folder.close();
	reopened = createFolder({store: backing, shared: false, namespace: () => 'review-restart-b', clock: () => 1700000000000});
	const three = session(reopened, cloud, 'phone', () => ++clock);
	await three.connect(); await three.syncNow(); await three.syncNow();
	const after = (await reopened.read()).index;
	assert.equal(three.status().state, 'synced');
	assert.deepEqual(cardRows(after), cardRows(ib)); assert.deepEqual(after.sections, ib.sections);
	assert.deepEqual(remoteSnapshot(cloud), kept);
	assert.equal(b.text('First.md'), noteText('First')); assert.equal(b.text('Second.md'), noteText('Second'));
});

test('an agreed card follows an ordinary peer reorder', async t => {
	const a = diskOwner(t, 'agreed-rank-a'), b = diskOwner(t, 'agreed-rank-b'), cloud = countedProvider(t);
	t.after(async () => { await a.folder.close(); await b.folder.close(); });
	for (const name of ['Second', 'First']) await a.folder.create(noteText(name), name + '.md');
	let clock = 1000;
	const one = session(a.folder, cloud, 'desk', () => ++clock), two = session(b.folder, cloud, 'phone', () => ++clock);
	await one.connect(); await one.syncNow(); await two.connect(); await two.syncNow();
	const moved = await moveFirst(a.folder, 0);
	await one.syncNow(); const kept = remoteSnapshot(cloud);
	assert.equal((await two.syncNow()).state, 'synced');
	assert.equal((await b.folder.read()).index.notes['First.md'].order, moved.notes['First.md'].order);
	assert.deepEqual(remoteSnapshot(cloud), kept);
	for (const owner of [a, b]) for (const name of ['First', 'Second']) assert.equal(owner.text(name + '.md'), noteText(name));
});

test('an established connection keeps the newer move of a new card on both devices and across a restart', async t => {
	const a = diskOwner(t, 'new-rank-a'), b = diskOwner(t, 'new-rank-b'), cloud = countedProvider(t);
	let reopened, clock = 1000;
	t.after(async () => { await a.folder.close(); await (reopened || b.folder).close(); });
	const one = session(a.folder, cloud, 'desk', () => ++clock), two = session(b.folder, cloud, 'phone', () => ++clock);
	await a.folder.create(noteText('Seed'), 'Seed.md');
	await one.connect(); await one.syncNow(); await two.connect(); await two.syncNow();
	for (const owner of [a, b]) {
		for (const name of ['Second', 'First']) await owner.folder.create(noteText(name), name + '.md');
	}
	const before = (await a.folder.read()).index, chosen = structuredClone(before);
	Object.assign(chosen.notes['First.md'], {order: 'z9', pinned: true});
	await a.folder.metadata(before, chosen);
	const moved = await moveFirst(b.folder, 0), rank = moved.notes['First.md'].order;
	await one.syncNow(); await one.syncNow();
	const check = async (owner, sync) => {
		const status = await sync.syncNow(), index = (await owner.read()).index;
		assert.equal(status.state, 'synced');
		assert.equal(index.notes['First.md'].order, rank, 'the newer move keeps its place');
		assert.equal(index.notes['First.md'].pinned, true, 'the pin from the other device arrives');
		assert.equal(storedOrder(cloud, 'First.md'), rank);
		for (const box of [a, b]) for (const name of ['Seed', 'First', 'Second']) assert.equal(box.text(name + '.md'), noteText(name));
	};
	await check(b.folder, two); await check(b.folder, two);
	await one.syncNow();
	assert.equal((await a.folder.read()).index.notes['First.md'].order, rank, 'the older order gives way on the other device');
	const store = b.folder.store;
	await b.folder.close(); reopened = createFolder({store, shared: false, namespace: () => 'new-rank-b', clock: () => 1700000000000});
	const again = session(reopened, cloud, 'phone', () => ++clock);
	await again.connect(); await check(reopened, again);
});
