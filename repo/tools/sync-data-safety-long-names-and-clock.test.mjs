// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {memoryPlainStore} from '../notes/sync-plain.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const te = new TextEncoder();

test('same-name 244-byte media separation, >16 MiB/NFD synced attachments, and extreme clocks converge cleanly', async t => {
	const a = owned('long-clock-a'), b = owned('long-clock-b');
	t.after(async () => { await a.folder.close(); await b.folder.close(); });

	const longLeaf = 'あ'.repeat(80) + '.png';
	assert.equal(te.encode(longLeaf).length, 244);
	const nfdLeaf = 'Cafe\u0301.png';
	const picA = Uint8Array.of(137, 80, 78, 71, 10, 20);
	const picB = Uint8Array.of(137, 80, 78, 71, 30, 40);
	const bigPdf = new Uint8Array(17 * 1024 * 1024);

	await a.folder.createAttachment(longLeaf, picA, {exact: true});
	await a.folder.createAttachment(nfdLeaf, picA, {exact: true});
	await a.folder.createAttachment('manual.pdf', bigPdf, {exact: true});
	await a.folder.create('# A\n\n![a](attachments/' + encodeURIComponent(longLeaf) + ')\n![nfd](attachments/' + encodeURIComponent(nfdLeaf) + ')\n[pdf](attachments/manual.pdf)\n', 'A.md');
	await b.folder.createAttachment(longLeaf, picB, {exact: true});
	await b.folder.create('# B\n\n![b](attachments/' + encodeURIComponent(longLeaf) + ')\n', 'B.md');

	const cloud = memoryPlainStore();
	cloud.store.place = 'long-clock:fixture:marker';
	const futureClock = () => Date.UTC(10000, 0, 2);
	const sA = createPlainSession({folder: a.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devA', now: futureClock});
	const sB = createPlainSession({folder: b.folder, store: cloud.store, provider: 'webdav', place: 'Fixture', device: 'devB', now: futureClock});
	await sA.connect(); await sB.connect();

	for (let pass = 0; pass < 2; pass++) { await sA.syncNow(); await sB.syncNow(); }
	const resA = await sA.syncNow(), resB = await sB.syncNow();
	assert.equal(resA.state, 'synced', JSON.stringify(resA));
	assert.equal(resB.state, 'synced', JSON.stringify(resB));

	const attB = await b.folder.store.list('attachments');
	assert.ok(attB.includes(nfdLeaf), 'NFD attachment pulled intact');
	assert.equal((await b.folder.store.read('attachments/manual.pdf'))?.length, bigPdf.length, '>16 MiB attachment pulled intact');
	for (const leaf of attB) {
		assert.ok(te.encode(leaf).length <= 255, 'leaf within 255 UTF-8 byte limit: ' + te.encode(leaf).length);
	}
	assert.equal(a.text('B.md'), b.text('B.md'));

	const cardsRaw = cloud.app.read('.rapier-cards.json');
	const parsed = JSON.parse(cardsRaw);
	parsed.notes['A.md'].at = Number.MAX_SAFE_INTEGER;
	parsed.sections.at = Number.MAX_SAFE_INTEGER;
	cloud.app.write('.rapier-cards.json', JSON.stringify(parsed));
	await sA.syncNow();
	const beforeIdx = (await a.folder.read()).index;
	await a.folder.metadata(beforeIdx, {...beforeIdx, notes: {...beforeIdx.notes, 'A.md': {...beforeIdx.notes['A.md'], pinned: true}}});
	const afterPin = await sA.syncNow();
	assert.equal(afterPin.state, 'synced', 'cards timestamp clamped to MAX_SAFE_INTEGER: ' + JSON.stringify(afterPin));
});
