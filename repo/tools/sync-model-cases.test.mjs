// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const te = new TextEncoder();
const td = new TextDecoder();
const b = text => te.encode(text);
const t = bytes => td.decode(bytes);
const fault = code => Object.assign(new Error(code), {code});
const EXPECTED = new Set(['offline', 'permission_revoked', 'storage', 'interrupted', 'connection', 'conflict']);

function bytesEqual(x, y) {
	if (!x || !y || x.byteLength !== y.byteLength) return false;
	for (let i = 0; i < x.byteLength; i++) if (x[i] !== y[i]) return false;
	return true;
}

function sameFiles(a, bMap) {
	const ak = Object.keys(a).sort(), bk = Object.keys(bMap).sort();
	if (ak.length !== bk.length) return false;
	for (let i = 0; i < ak.length; i++) if (ak[i] !== bk[i] || !bytesEqual(a[ak[i]], bMap[bk[i]])) return false;
	return true;
}

function diskFixture() {
	const state = new Map();
	return {
		async get(key) { const v = state.get(key); return v === undefined ? undefined : v.slice(); },
		async put(key, value) { state.set(key, new Uint8Array(value).slice()); },
		async delete(key) { return state.delete(key); },
		async keys() { return [...state.keys()]; },
	};
}

function worldFixture() {
	const places = new Map([
		['place-main', new Map()],
		['place-other', new Map([['Foreign.md', {rev: 'f1', bytes: b('Foreign note\n')}]] )],
	]);
	const violations = [];
	const writesByPlace = new Map();
	let revSeq = 0;
	const nextRev = () => 'rev-' + (++revSeq);
	const rowsOf = place => {
		if (!places.has(place)) places.set(place, new Map());
		return places.get(place);
	};

	function makeView(initialPlace = 'place-main') {
		let currentPlace = initialPlace;
		let cutAfter = false;
		function areaView(area = '') {
			const pathOf = file => area ? area + '/' + file : file;
			return {
				get place() { return currentPlace; },
				set place(v) { currentPlace = v; },
				async list() {
					const rows = rowsOf(currentPlace);
					return [...rows]
						.filter(([p]) => area ? p.startsWith(area + '/') && !p.slice(area.length + 1).includes('/') : !p.includes('/'))
						.map(([p, r]) => ({name: area ? p.slice(area.length + 1) : p, rev: r.rev, size: r.bytes.byteLength}));
				},
				async get(file) {
					const r = rowsOf(currentPlace).get(pathOf(file));
					return r ? {rev: r.rev, bytes: r.bytes.slice()} : null;
				},
				async put(file, bytes, condition = {}) {
					const p = pathOf(file), rows = rowsOf(currentPlace), prior = rows.get(p);
					assert.ok(bytes instanceof Uint8Array, 'store requires Uint8Array bytes');
					const create = condition.ifAbsent === true, update = typeof condition.ifRev === 'string';
					if (create === update) { violations.push('put:' + p); throw fault('conditional'); }
					if (create ? prior : prior?.rev !== condition.ifRev) throw fault('conflict');
					const rev = nextRev();
					rows.set(p, {rev, bytes: bytes.slice()});
					writesByPlace.set(currentPlace, (writesByPlace.get(currentPlace) || 0) + 1);
					if (cutAfter) {
						cutAfter = false;
						throw fault('interrupted');
					}
					return {rev};
				},
				async remove(file, condition = {}) {
					const p = pathOf(file), rows = rowsOf(currentPlace), prior = rows.get(p);
					if (typeof condition.ifRev !== 'string') { violations.push('remove:' + p); throw fault('conditional'); }
					if (!prior) return false;
					if (prior.rev !== condition.ifRev) throw fault('conflict');
					rows.delete(p);
					writesByPlace.set(currentPlace, (writesByPlace.get(currentPlace) || 0) + 1);
					if (cutAfter) {
						cutAfter = false;
						throw fault('interrupted');
					}
					return true;
				},
				area: area ? undefined : sub => areaView(sub),
			};
		}
		return {
			store: areaView(''),
			cutNextWriteAfter() { cutAfter = true; },
		};
	}

	return {
		makeView,
		violations,
		writesIn: place => writesByPlace.get(place) || 0,
		get: (place, path) => {
			const r = rowsOf(place).get(path);
			return r ? {rev: r.rev, bytes: r.bytes.slice()} : null;
		},
		filesIn(place) {
			const out = {};
			for (const [p, r] of rowsOf(place)) out[p] = r.bytes.slice();
			return out;
		},
	};
}

async function allowFault(fn) {
	try { await fn(); }
	catch (e) { if (!EXPECTED.has(e?.code)) throw e; }
}

function assertNoDuplicateBytes(fileMap, label) {
	const entries = Object.entries(fileMap);
	for (let i = 0; i < entries.length; i++) {
		for (let j = i + 1; j < entries.length; j++) {
			assert.equal(
				bytesEqual(entries[i][1], entries[j][1]),
				false,
				`${label}: duplicate bytes under "${entries[i][0]}" and "${entries[j][0]}"`,
			);
		}
	}
}

const url = process.env.RAPIER_SYNC_REPLICA
	? pathToFileURL(resolve(process.env.RAPIER_SYNC_REPLICA))
	: new URL('../notes/sync-replica.mjs', import.meta.url);
const {replica} = await import(url);

test('changed store place holds with attention and writes nothing here or there', async () => {
	const world = worldFixture();
	const view = world.makeView('place-main');
	const disk = diskFixture();
	let clock = Date.UTC(2026, 11, 2, 13, 0, 0);
	const r0 = await replica({disk, store: view.store, now: () => ++clock});

	const cfg = b('{"setting":"[v2]"}\n');
	const draft = b('Local unsynced words\n');
	await r0.save('cfg.json', cfg);
	await r0.sync();
	await r0.save('Draft.md', draft);

	view.store.place = 'place-other';
	await allowFault(() => r0.sync());

	assert.equal(world.writesIn('place-other'), 0, 'changed place must receive no remote writes');
	assert.equal(world.get('place-other', 'cfg.json'), null, 'local files must not leak to changed place');
	assert.equal(world.get('place-other', 'Draft.md'), null, 'unsynced local files must not leak to changed place');
	assert.equal(t(world.get('place-other', 'Foreign.md').bytes), 'Foreign note\n');

	const afterSync = await r0.files();
	assert.ok(bytesEqual(afterSync['cfg.json'], cfg), 'synced local file must not be trashed by changed place');
	assert.ok(bytesEqual(afterSync['Draft.md'], draft), 'unsynced local file must remain intact');
	assert.equal(Object.hasOwn(afterSync, 'Foreign.md'), false, 'foreign destination files must not merge into local folder');
	assert.equal(r0.status().state, 'attention', 'changed place must hold with attention');

	await r0.restart();
	const afterRestart = await r0.files();
	assert.ok(bytesEqual(afterRestart['cfg.json'], cfg));
	assert.ok(bytesEqual(afterRestart['Draft.md'], draft));
	assert.notEqual(r0.status().state, 'synced');
	assert.deepEqual(world.violations, []);
});

test('lost reply on put followed by local remove and retry never resurrects or double publishes', async () => {
	const world = worldFixture();
	const view = world.makeView('place-main');
	const disk = diskFixture();
	let clock = Date.UTC(2026, 11, 2, 13, 10, 0);
	const r0 = await replica({disk, store: view.store, now: () => ++clock});

	const cfg = b('{"setting":"[v2]"}\n');
	await r0.save('cfg.json', cfg);
	view.cutNextWriteAfter();
	await allowFault(() => r0.sync());
	assert.ok(bytesEqual(world.get('place-main', 'cfg.json')?.bytes, cfg), 'initial put committed before lost reply');

	await r0.remove('cfg.json');
	view.cutNextWriteAfter();
	await allowFault(() => r0.sync());
	assertNoDuplicateBytes(world.filesIn('place-main'), 'store after interrupted retry');

	await r0.restart();
	await r0.sync();
	await r0.sync();

	assertNoDuplicateBytes(world.filesIn('place-main'), 'store after recovery');
	assert.deepEqual(await r0.files(), {}, 'removed file must not resurrect locally under a new name');
	assert.deepEqual(world.filesIn('place-main'), {}, 'removed file must be cleaned from the store');
	assert.deepEqual(world.violations, []);
});

test('concurrent offline attachments with the same name keep both versions and converge', async () => {
	const world = worldFixture();
	const view0 = world.makeView('place-main');
	const view1 = world.makeView('place-main');
	let clock = Date.UTC(2026, 11, 2, 13, 20, 0);
	const now = () => ++clock;
	const r0 = await replica({disk: diskFixture(), store: view0.store, now});
	const r1 = await replica({disk: diskFixture(), store: view1.store, now});

	const pic0 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x21, 0x00]);
	const pic1 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xa3, 0x00]);
	await r0.save('A.md', b('Line one [v1]\r\n'));
	await r1.save('A.md', b('# Heading [v6]\n\nParagraph base\n'));
	await r0.attach('A.md', 'pic.png', pic0);
	await r1.attach('A.md', 'pic.png', pic1);

	for (let pass = 0; pass < 2; pass++) {
		await r0.sync();
		await r1.sync();
	}
	await r0.restart();
	await r1.restart();

	const files0 = await r0.files();
	const files1 = await r1.files();
	const storeFiles = world.filesIn('place-main');

	const hasBytes = (fileMap, target) => Object.values(fileMap).some(v => bytesEqual(v, target));
	assert.ok(hasBytes(storeFiles, pic0), 'first attachment bytes must survive whole');
	assert.ok(hasBytes(storeFiles, pic1), 'second attachment bytes must survive whole');

	const allNoteText = Object.entries(storeFiles)
		.filter(([k]) => !k.startsWith('attachments/'))
		.map(([, v]) => t(v))
		.join('\n');
	assert.ok(allNoteText.includes('[v1]') && allNoteText.includes('[v6]'), 'both note edits must survive');

	assert.ok(sameFiles(files0, files1), 'two quiet passes must converge r0 and r1 to identical files');
	assert.ok(sameFiles(files0, storeFiles), 'two quiet passes must converge replicas with store');
	if (r0.status().state === 'synced') assert.ok(sameFiles(files0, storeFiles));
	if (r1.status().state === 'synced') assert.ok(sameFiles(files1, storeFiles));
	assert.deepEqual(world.violations, []);
});
