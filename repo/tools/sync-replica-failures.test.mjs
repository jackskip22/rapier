// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const b = text => new TextEncoder().encode(text);
const t = bytes => new TextDecoder().decode(bytes);
const error = code => Object.assign(new Error(code), {code});
const clone = value => structuredClone(value);
const name = 'Field note.md';
const photo = 'fern.png';
const photoPath = 'attachments/' + photo;
const image = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJFoAAAAASUVORK5CYII=', 'base64'));

function diskFixture() {
	const state = new Map();
	const f = {nextPut: null, writes: 0, seen: 0, crashAt: null, crashed: false};
	const live = () => { if (f.crashed) throw error('interrupted'); };
	const disk = {
		async get(key) { live(); return clone(state.get(key)); },
		async put(key, value) {
			live();
			const crash = ++f.seen === f.crashAt?.at ? f.crashAt.phase : null;
			const cut = f.nextPut;
			f.nextPut = null;
			if (crash === 'before') { f.crashed = true; throw error('interrupted'); }
			if (cut === 'before') throw error('storage');
			state.set(key, clone(value));
			f.writes++;
			if (crash === 'after') { f.crashed = true; throw error('interrupted'); }
			if (cut === 'after') throw error('interrupted');
		},
		async delete(key) { live(); return state.delete(key); },
		async keys(prefix = '') { live(); return [...state.keys()].filter(key => String(key).startsWith(prefix)); },
	};
	return {disk, f};
}

function remoteFixture(place = 'test:account-a:folder-one') {
	const rows = new Map(), committed = [], reads = [], violations = [];
	let version = 0, blocked = null, cut = null;
	const stamp = () => 'revision-' + (++version);
	const key = (area, file) => area ? area + '/' + file : file;
	const access = () => { if (blocked) throw error(blocked); };
	const seed = (path, bytes) => rows.set(path, {rev: stamp(), bytes: clone(bytes)});
	const get = path => clone(rows.get(path) ?? null);
	function driver(area = '') {
		return {
			place,
			async list() {
				access();
				return [...rows].filter(([path]) => path.includes('/') ? path.split('/')[0] === area : !area)
					.map(([path, {rev, bytes}]) => ({name: area ? path.slice(area.length + 1) : path, rev, size: bytes.length}));
			},
			async get(file) {
				access();
				const path = key(area, file), row = get(path);
				reads.push({path, rev: row?.rev, bytes: row?.bytes});
				return row;
			},
			async put(file, bytes, condition = {}) {
				access();
				const path = key(area, file), prior = rows.get(path);
				assert.ok(bytes instanceof Uint8Array, 'store gets exact bytes, not a text coercion');
				const create = condition.ifAbsent === true, update = typeof condition.ifRev === 'string';
				if (create === update) { violations.push('put:' + path); throw error('conditional'); }
				if (create ? prior : prior?.rev !== condition.ifRev) throw error('conflict');
				if (cut?.path === path && cut.phase === 'before') {
					cut = null;
					throw error('interrupted');
				}
				seed(path, bytes);
				committed.push({op: 'put', path, bytes: clone(bytes), condition: clone(condition)});
				if (cut?.path === path && (cut.phase === 'after' || cut.phase === 'after-delete')) {
					if (cut.phase === 'after-delete') rows.delete(path);
					cut = null;
					throw error('interrupted');
				}
				return {rev: rows.get(path).rev};
			},
			async remove(file, condition = {}) {
				access();
				const path = key(area, file), prior = rows.get(path);
				if (typeof condition.ifRev !== 'string') { violations.push('remove:' + path); throw error('conditional'); }
				if (!prior) return false;
				if (prior.rev !== condition.ifRev) throw error('conflict');
				rows.delete(path);
				committed.push({op: 'remove', path});
				return true;
			},
			area: area ? undefined : driver,
		};
	}
	return {
		store: driver(), get, seed, committed, reads, violations,
		erase: path => rows.delete(path),
		block: code => { blocked = code; },
		cut: (path, phase) => { cut = {path, phase}; },
		cutFired: () => cut === null,
	};
}

const onlyFault = new Set(['offline', 'permission_revoked', 'storage', 'interrupted']);
async function interrupted(fn) {
	try { await fn(); }
	catch (e) { if (!onlyFault.has(e?.code)) throw e; }
}
const notSynced = replica => assert.notEqual(replica.status().state, 'synced', 'unproved work must not show Synced');
const bytesAt = async (r, file) => {
	const files = await r.files();
	assert.ok(Object.hasOwn(files, file), 'local file exists: ' + file);
	return files[file];
};
const local = async (r, file, bytes) => assert.deepEqual(await bytesAt(r, file), bytes);
const remote = (f, path, bytes) => assert.deepEqual(f.get(path)?.bytes, bytes, 'remote exact bytes: ' + path);

test('fixture: cuts preserve only the writes that actually landed, and stale writes are refused', async () => {
	const d = diskFixture(), f = remoteFixture(), old = b('old'), fresh = b('new');
	await d.disk.put('one', old);
	d.f.nextPut = 'before';
	await assert.rejects(d.disk.put('one', fresh), {code: 'storage'});
	assert.deepEqual(await d.disk.get('one'), old);
	d.f.nextPut = 'after';
	await assert.rejects(d.disk.put('one', fresh), {code: 'interrupted'});
	assert.deepEqual(await d.disk.get('one'), fresh);
	d.f.crashAt = {at: d.f.seen + 1, phase: 'after'};
	await assert.rejects(d.disk.put('one', old), {code: 'interrupted'});
	await assert.rejects(d.disk.get('one'), {code: 'interrupted'});
	d.f.crashed = false;
	assert.deepEqual(await d.disk.get('one'), old);
	assert.notEqual(remoteFixture('a').store.place, remoteFixture('b').store.place);
	f.cut(name, 'before');
	await assert.rejects(f.store.put(name, old, {ifAbsent: true}), {code: 'interrupted'});
	assert.equal(f.get(name), null);
	f.cut(name, 'after');
	await assert.rejects(f.store.put(name, old, {ifAbsent: true}), {code: 'interrupted'});
	remote(f, name, old);
	await assert.rejects(f.store.put(name, fresh, {ifAbsent: true}), {code: 'conflict'});
	await assert.rejects(f.store.put(name, fresh, {ifRev: 'stale'}), {code: 'conflict'});
	await assert.rejects(f.store.remove(name, {ifRev: 'stale'}), {code: 'conflict'});
	assert.equal(f.committed.length, 1);
	const vanish = remoteFixture();
	vanish.cut(name, 'after-delete');
	await assert.rejects(vanish.store.put(name, old, {ifAbsent: true}), {code: 'interrupted'});
	assert.equal(vanish.committed.length, 1);
	assert.equal(vanish.get(name), null);
});

if (!process.env.RAPIER_SYNC_FIXTURE_ONLY) {
	const url = process.env.RAPIER_SYNC_REPLICA
		? pathToFileURL(resolve(process.env.RAPIER_SYNC_REPLICA))
		: new URL('../notes/sync-replica.mjs', import.meta.url);
	const {replica} = await import(url);
	let millis = Date.UTC(2026, 11, 2, 13);
	const now = () => millis++;
	const fresh = async () => {
		const f = remoteFixture(), d = diskFixture();
		return {f, d, r: await replica({disk: d.disk, store: f.store, now})};
	};
	const seed = async (r, f, file, bytes) => {
		await r.save(file, bytes);
		await r.sync();
		remote(f, file, bytes);
	};

	test('offline local save persists across restart before first sync and publishes only once', async ctx => {
		const {r, f} = await fresh();
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		const bytes = b('Offline words\n');
		f.block('offline');
		await r.save(name, bytes);
		await local(r, name, bytes);
		await r.restart();
		await local(r, name, bytes);
		notSynced(r);
		await interrupted(() => r.sync());
		assert.equal(f.committed.length, 0);
		f.block(null);
		await r.sync();
		remote(f, name, bytes);
		await r.restart();
		await r.sync();
		assert.equal(f.committed.filter(x => x.path === name).length, 1);
		assert.equal(r.status().state, 'synced');
	});

	test('local storage refusal cannot overwrite a previously confirmed offline save', async ctx => {
		const {r, f, d} = await fresh(), good = b('Already saved\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		f.block('offline');
		await r.save(name, good);
		d.f.nextPut = 'before';
		await interrupted(() => r.save(name, b('Not durably saved\n')));
		assert.equal(d.f.nextPut, null, 'storage failure was injected');
		await r.restart();
		await local(r, name, good);
		notSynced(r);
		f.block(null);
		await r.sync();
		remote(f, name, good);
	});

	test('interrupted transfer before publication leaves exact local bytes for retry', async ctx => {
		const {r, f} = await fresh(), bytes = b('Pending exact bytes\r\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		await r.save(name, bytes);
		f.cut(name, 'before');
		await interrupted(() => r.sync());
		assert.ok(f.cutFired(), 'cut occurred on the intended write');
		assert.equal(f.committed.length, 0);
		notSynced(r);
		await r.restart();
		await local(r, name, bytes);
		await r.sync();
		remote(f, name, bytes);
		assert.equal(f.committed.length, 1);
	});

	test('interrupted reply after publication does not duplicate a remote write', async ctx => {
		const {r, f} = await fresh(), bytes = b('Save once\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		await r.save(name, bytes);
		f.cut(name, 'after');
		await interrupted(() => r.sync());
		assert.ok(f.cutFired(), 'the remote write landed but its reply was cut');
		remote(f, name, bytes);
		if (!f.reads.some(x => x.path === name && x.rev === f.get(name).rev && t(x.bytes) === t(bytes))) notSynced(r);
		await r.restart();
		await local(r, name, bytes);
		await r.sync();
		remote(f, name, bytes);
		assert.equal(f.committed.filter(x => x.path === name).length, 1, 'no second publication');
		assert.equal(r.status().state, 'synced');
	});

	test('unknown create found absent may retry once, conditionally and with readback', async ctx => {
		const {r, f} = await fresh(), bytes = b('Local original must stay\n');
		ctx.after(() => assert.deepEqual(f.violations, []));
		await r.save(name, bytes);
		f.cut(name, 'after-delete');
		await interrupted(() => r.sync());
		assert.ok(f.cutFired(), 'first create landed, reply lost, then another writer removed the file');
		if (r.status().state === 'synced') {
			const row = f.get(name);
			assert.ok(row && f.reads.some(x => x.path === name && x.rev === row.rev && t(x.bytes) === t(bytes)),
				'no Synced before an exact readback of the current revision');
		}
		await r.restart();
		await local(r, name, bytes);
		await r.sync();
		await local(r, name, bytes);
		remote(f, name, bytes);
		const writes = f.committed.filter(x => x.path === name && x.op === 'put');
		assert.equal(writes.length, 2, 'one lost success, then one conditional retry');
		assert.ok(writes.every(x => x.condition.ifAbsent === true && !x.condition.ifRev), 'a retry never overwrites a replacement');
		assert.ok(f.reads.some(x => x.path === name && x.rev === f.get(name).rev && t(x.bytes) === t(bytes)), 'verified actual retry bytes');
		assert.deepEqual((await f.store.list()).map(x => x.name), [name], 'one remote copy, not a recovery duplicate');
		assert.equal(r.status().state, 'synced');
	});

	test('revoked access preserves both the remote original and waiting local edit', async ctx => {
		const {r, f} = await fresh(), original = b('Known remote\n'), edit = b('Still here\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		await seed(r, f, name, original);
		f.block('permission_revoked');
		await r.save(name, edit);
		await interrupted(() => r.sync());
		notSynced(r);
		await r.restart();
		await local(r, name, edit);
		remote(f, name, original);
		f.block(null);
		await r.sync();
		remote(f, name, edit);
	});

	test('offline edit against remote deletion keeps authored bytes without recreating the removed path', async ctx => {
		const {r, f} = await fresh(), edit = b('Irreplaceable local words\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		await seed(r, f, name, b('Former version\n'));
		await r.save(name, edit);
		f.erase(name);
		await r.sync();
		await r.restart();
		const files = await r.files();
		assert.ok(Object.values(files).some(bytes => t(bytes) === t(edit)), 'an accessible local copy survives');
		assert.equal(f.get(name), null, 'an externally deleted path is not silently resurrected');
	});

	test('a remote rename does not lose an offline edit or resurrect the old path', async ctx => {
		const {r, f} = await fresh(), original = b('The original\n'), edit = b('Kept through rename\n');
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		const moved = 'Moved field note.md';
		await seed(r, f, name, original);
		await r.save(name, edit);
		f.erase(name);
		f.seed(moved, original);
		await r.sync();
		await r.restart();
		const files = await r.files();
		const onRemote = f.get(moved)?.bytes;
		assert.ok(t(onRemote ?? b('')) === t(edit) || Object.values(files).some(bytes => t(bytes) === t(edit)), 'offline edit survives');
		assert.equal(f.get(name), null, 'do not recreate the old remote name behind another writer');
		assert.ok(onRemote, 'do not erase the destination');
	});

	test('conflicting code saves keep both full byte versions', async ctx => {
		const {r, f} = await fresh(), file = 'prefs.json';
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		const first = b('{"setting":"seed"}\n'), left = b('{"setting":"local"}\n'), right = b('{"setting":"remote"}\n');
		await seed(r, f, file, first);
		await r.save(file, left);
		f.seed(file, right);
		await r.sync();
		await r.restart();
		const copies = [...Object.values(await r.files()), f.get(file)?.bytes].filter(Boolean).map(t);
		assert.ok(copies.includes(t(left)) && copies.includes(t(right)), 'both authored byte versions remain accessible');
		assert.ok(copies.every(s => { try { JSON.parse(s); return true; } catch { return false; } }), 'do not write conflict markup into code');
	});

	test('a different destination cannot receive a pending edit or replace the local copy', async ctx => {
		const {r, f, d} = await fresh();
		const wrong = remoteFixture('test:account-a:other-folder');
		ctx.after(() => assert.deepEqual([...f.violations, ...wrong.violations], []));
		const before = b('The first folder owns this\n'), waiting = b('Retain this local edit\n');
		const foreign = b('Different folder values\n');
		await seed(r, f, name, before);
		f.block('offline');
		await r.save(name, waiting);
		wrong.seed(name, foreign);
		const reopened = await replica({disk: d.disk, store: wrong.store, now});
		await reopened.sync();
		await local(reopened, name, waiting);
		remote(f, name, before);
		remote(wrong, name, foreign);
		assert.equal(wrong.committed.length, 0);
		assert.equal(reopened.status().state, 'attention');
	});

	test('every durable put cut in the offline save/journal path recovers an intact local revision', async () => {
		const initial = b('Original durable words\r\n'), edit = b('New exact words\r\n');
		const control = await fresh();
		await seed(control.r, control.f, name, initial);
		control.f.block('offline');
		const start = control.d.f.seen;
		await control.r.save(name, edit);
		const events = control.d.f.seen - start;
		assert.ok(events >= 1 && events <= 32, 'a bounded, observable save path');
		for (const phase of ['before', 'after']) {
			for (let i = 1; i <= events; i++) {
				const {r, f, d} = await fresh();
				await seed(r, f, name, initial);
				f.block('offline');
				d.f.crashAt = {at: d.f.seen + i, phase};
				await interrupted(() => r.save(name, edit));
				assert.ok(d.f.crashed, `observed disk cut ${phase} put ${i}`);
				d.f.crashAt = null;
				d.f.crashed = false;
				await r.restart();
				const recovered = await bytesAt(r, name);
				assert.ok(t(recovered) === t(initial) || t(recovered) === t(edit), 'no torn or missing revision');
				f.block(null);
				await r.sync();
				remote(f, name, recovered);
				await r.restart();
				await r.sync();
				const count = t(recovered) === t(edit) ? 2 : 1;
				assert.equal(f.committed.filter(x => x.path === name).length, count, 'replay must not duplicate publication');
				assert.deepEqual(f.violations, []);
			}
		}
	});

	test('a missing attachment path is held without publishing a dangling note', async ctx => {
		const {r, f} = await fresh(), unmapped = b('![Imported picture](attachments/external.png)\n');
		ctx.after(() => assert.deepEqual(f.violations, []));
		await r.save(name, unmapped);
		await r.restart();
		await r.sync();
		await local(r, name, unmapped);
		assert.equal(f.get(name), null, 'could not prove the linked picture exists');
		notSynced(r);
	});

	test('offline pictured note survives restart and syncs its exact attachment before claiming success', async ctx => {
		const {r, f} = await fresh();
		ctx.after(() => assert.deepEqual(f.violations, [], 'no unconditional remote mutations'));
		f.block('offline');
		await r.save(name, b('Field note\n'));
		await r.attach(name, photo, image);
		await r.restart();
		await local(r, photoPath, image);
		const noteBefore = await bytesAt(r, name);
		assert.ok(t(noteBefore).includes(photo), 'attachment still linked');
		notSynced(r);
		f.block(null);
		await r.sync();
		remote(f, photoPath, image);
		remote(f, name, noteBefore);
		const attachmentWrite = f.committed.findIndex(x => x.path === photoPath && x.op === 'put');
		const noteWrite = f.committed.findIndex(x => x.path === name && x.op === 'put');
		assert.ok(attachmentWrite >= 0 && noteWrite > attachmentWrite, 'do not publish a dangling reference');
		assert.equal(r.status().state, 'synced');
	});
}
