// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const te = new TextEncoder();
const td = new TextDecoder();
const b = text => te.encode(text);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const error = code => Object.assign(new Error(code), {code});
const copyValue = value => value instanceof Uint8Array ? value.slice() : value === undefined ? undefined : structuredClone(value);

const PHOTO_BYTES = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJFoAAAAASUVORK5CYII=',
	'base64',
));

export const BUDGETS = Object.freeze({
	quietWarm: Object.freeze({polls: 1, gets: 0, puts: 0, removes: 0, bytesOut: 0, bytesIn: 0, diskPuts: 0, diskGets: 4}),
	quietCold: Object.freeze({polls: 1, gets: 0, puts: 0, removes: 0, bytesOut: 0, bytesIn: 0, diskPuts: 0, diskGets: 8}),
	editOne: Object.freeze({polls: 1, gets: 1, puts: 1, removes: 0}),
	addPicture: Object.freeze({polls: 1, gets: 2, puts: 2, removes: 0}),
	renameOne: Object.freeze({polls: 1, gets: 1, puts: 1, removes: 1}),
	deleteOne: Object.freeze({polls: 1, gets: 0, puts: 0, removes: 1, bytesOut: 0, bytesIn: 0}),
	remoteEditOne: Object.freeze({polls: 1, gets: 1, puts: 0, removes: 0, bytesOut: 0}),
});

export function createCountedDisk() {
	const state = new Map();
	let stats = {gets: 0, puts: 0, deletes: 0, keys: 0, bytesRead: 0, bytesWritten: 0};
	const sizeOf = v => v instanceof Uint8Array ? v.byteLength : v === undefined ? 0 : JSON.stringify(v).length;
	return {
		disk: {
			async get(key) {
				stats.gets++;
				const v = copyValue(state.get(key));
				stats.bytesRead += sizeOf(v);
				return v;
			},
			async put(key, value) {
				stats.puts++;
				const v = copyValue(value);
				stats.bytesWritten += sizeOf(v);
				state.set(key, v);
			},
			async delete(key) {
				stats.deletes++;
				return state.delete(key);
			},
			async keys() {
				stats.keys++;
				return [...state.keys()];
			},
		},
		reset() {
			stats = {gets: 0, puts: 0, deletes: 0, keys: 0, bytesRead: 0, bytesWritten: 0};
		},
		snapshot() {
			return {...stats};
		},
	};
}

export function createCountedStore(place = 'fixture://account/rapier-notes') {
	const rows = new Map();
	const committed = [];
	const violations = [];
	let version = 0;
	let heldPoll = 0;
	let polledInPass = false;
	let stats = {
		polls: 0,
		areaLists: {notes: 0, attachments: 0, audio: 0},
		gets: 0,
		puts: 0,
		removes: 0,
		bytesOut: 0,
		bytesIn: 0,
	};
	const stamp = () => 'rev-' + (++version);
	const keyOf = (area, file) => area ? area + '/' + file : file;
	const seed = (path, bytes) => {
		const rev = stamp();
		rows.set(path, {rev, bytes: bytes.slice()});
		return rev;
	};
	function makeArea(area = '') {
		const bucket = area || 'notes';
		return {
			place,
			async beginPoll() {
				if (heldPoll === 0) stats.polls++;
				heldPoll++;
			},
			endPoll() {
				if (heldPoll > 0) heldPoll--;
			},
			async list() {
				stats.areaLists[bucket] = (stats.areaLists[bucket] || 0) + 1;
				if (heldPoll === 0 && !polledInPass) {
					stats.polls++;
					polledInPass = true;
				}
				const out = [];
				const prefix = area ? area + '/' : '';
				for (const [path, {rev, bytes}] of rows) {
					if (!area) {
						if (!path.includes('/')) out.push({name: path, rev, size: bytes.length});
					} else if (path.startsWith(prefix)) {
						const rest = path.slice(prefix.length);
						if (rest && !rest.includes('/')) out.push({name: rest, rev, size: bytes.length});
					}
				}
				return out;
			},
			async get(file) {
				stats.gets++;
				const row = rows.get(keyOf(area, file));
				if (!row) return null;
				stats.bytesIn += row.bytes.byteLength;
				return {bytes: row.bytes.slice(), rev: row.rev};
			},
			async put(file, bytes, condition = {}) {
				const path = keyOf(area, file);
				assert.ok(bytes instanceof Uint8Array, 'store.put requires exact Uint8Array bytes');
				const create = condition.ifAbsent === true;
				const update = typeof condition.ifRev === 'string';
				if (create === update) {
					violations.push('put:' + path);
					throw error('conditional');
				}
				const prior = rows.get(path);
				if (create ? prior : prior?.rev !== condition.ifRev) throw error('conflict');
				stats.puts++;
				stats.bytesOut += bytes.byteLength;
				const rev = seed(path, bytes);
				committed.push({op: 'put', path, rev, size: bytes.byteLength});
				return {rev};
			},
			async remove(file, condition = {}) {
				const path = keyOf(area, file);
				if (typeof condition.ifRev !== 'string') {
					violations.push('remove:' + path);
					throw error('conditional');
				}
				stats.removes++;
				const prior = rows.get(path);
				if (!prior) return false;
				if (prior.rev !== condition.ifRev) throw error('conflict');
				rows.delete(path);
				committed.push({op: 'remove', path});
				return true;
			},
			area: area ? undefined : name => makeArea(name),
		};
	}
	return {
		store: makeArea(''),
		seed,
		getRaw: path => rows.get(path) ?? null,
		committed,
		violations,
		reset() {
			polledInPass = false;
			committed.length = 0;
			stats = {
				polls: 0,
				areaLists: {notes: 0, attachments: 0, audio: 0},
				gets: 0,
				puts: 0,
				removes: 0,
				bytesOut: 0,
				bytesIn: 0,
			};
		},
		snapshot() {
			return {...stats, areaLists: {...stats.areaLists}};
		},
	};
}

export async function carefulReplica({disk, store, now = Date.now}) {
	const JOURNAL_KEY = 'sync:journal';
	const fileKey = path => 'file:' + path;
	let journal = null;

	const loadJournal = async () => {
		if (!journal) {
			journal = (await disk.get(JOURNAL_KEY)) || {place: null, entries: {}, attention: []};
		}
		return journal;
	};
	const saveJournal = async () => {
		await disk.put(JOURNAL_KEY, journal);
	};
	const computeStatus = () => {
		if (!journal) return {state: 'saved', attention: []};
		if (journal.attention.length > 0) return {state: 'attention', attention: [...journal.attention]};
		const vals = Object.values(journal.entries);
		if (vals.some(e => e.dirty || e.deleted || e.renamedFrom || !e.verified)) {
			return {state: journal.place ? 'waiting' : 'saved', attention: []};
		}
		return {state: journal.place ? 'synced' : 'saved', attention: []};
	};

	await loadJournal();

	return {
		async save(name, bytes) {
			const j = await loadJournal();
			const copy = bytes.slice();
			await disk.put(fileKey(name), copy);
			const prev = j.entries[name];
			j.entries[name] = {
				baseRev: prev?.baseRev ?? null,
				baseHash: prev?.baseHash ?? null,
				localHash: sha256(copy),
				size: copy.byteLength,
				dirty: true,
				deleted: false,
				renamedFrom: prev?.renamedFrom ?? null,
				verified: false,
			};
			await saveJournal();
		},
		async attach(note, file, bytes) {
			const j = await loadJournal();
			const attPath = 'attachments/' + file;
			const attCopy = bytes.slice();
			await disk.put(fileKey(attPath), attCopy);
			const prevAtt = j.entries[attPath];
			j.entries[attPath] = {
				baseRev: prevAtt?.baseRev ?? null,
				baseHash: prevAtt?.baseHash ?? null,
				localHash: sha256(attCopy),
				size: attCopy.byteLength,
				dirty: true,
				deleted: false,
				renamedFrom: null,
				verified: false,
			};
			const noteBytes = (await disk.get(fileKey(note))) || new Uint8Array();
			const text = td.decode(noteBytes);
			const link = `![${file}](attachments/${encodeURIComponent(file)})`;
			const updated = b((text.endsWith('\n') || !text ? text : text + '\n') + link + '\n');
			await disk.put(fileKey(note), updated);
			const prevNote = j.entries[note];
			j.entries[note] = {
				baseRev: prevNote?.baseRev ?? null,
				baseHash: prevNote?.baseHash ?? null,
				localHash: sha256(updated),
				size: updated.byteLength,
				dirty: true,
				deleted: false,
				renamedFrom: prevNote?.renamedFrom ?? null,
				verified: false,
			};
			await saveJournal();
		},
		async rename(from, to) {
			const j = await loadJournal();
			const bytes = await disk.get(fileKey(from));
			if (!bytes) return;
			await disk.put(fileKey(to), bytes);
			await disk.delete(fileKey(from));
			const old = j.entries[from];
			delete j.entries[from];
			j.entries[to] = {
				baseRev: null,
				baseHash: old?.baseHash ?? null,
				localHash: old?.localHash ?? sha256(bytes),
				size: bytes.byteLength,
				dirty: true,
				deleted: false,
				renamedFrom: old?.baseRev ? {path: from, rev: old.baseRev} : null,
				verified: false,
			};
			await saveJournal();
		},
		async remove(name) {
			const j = await loadJournal();
			await disk.delete(fileKey(name));
			const old = j.entries[name];
			if (!old?.baseRev) {
				delete j.entries[name];
			} else {
				j.entries[name] = {...old, dirty: false, deleted: true, verified: false};
			}
			await saveJournal();
		},
		async sync() {
			const j = await loadJournal();
			if (store.place) {
				if (j.place && j.place !== store.place) {
					j.attention = [{name: '', reason: 'destination_changed'}];
					await saveJournal();
					return;
				}
			}
			let journalChanged = false;
			if (store.place && !j.place) {
				j.place = store.place;
				journalChanged = true;
			}
			await store.beginPoll?.();
			let rootRows, attRows, audRows;
			try {
				rootRows = await store.list();
				attRows = store.area ? await store.area('attachments').list() : [];
				audRows = store.area ? await store.area('audio').list() : [];
			} finally {
				store.endPoll?.();
			}
			const remoteMap = new Map();
			for (const r of rootRows) remoteMap.set(r.name, {area: '', file: r.name, rev: r.rev, size: r.size});
			for (const r of attRows) remoteMap.set('attachments/' + r.name, {area: 'attachments', file: r.name, rev: r.rev, size: r.size});
			for (const r of audRows) remoteMap.set('audio/' + r.name, {area: 'audio', file: r.name, rev: r.rev, size: r.size});
			const driverFor = area => area ? store.area(area) : store;
			const splitPath = path => {
				const idx = path.indexOf('/');
				return idx < 0 ? {area: '', file: path} : {area: path.slice(0, idx), file: path.slice(idx + 1)};
			};

			const pendingMoveSources = new Set(
				Object.values(j.entries).map(e => e.renamedFrom?.path).filter(Boolean),
			);

			for (const [path, rem] of remoteMap) {
				if (pendingMoveSources.has(path)) continue;
				const entry = j.entries[path];
				if (entry && entry.baseRev === rem.rev) continue;
				if (!entry) {
					const got = await driverFor(rem.area).get(rem.file);
					if (!got) continue;
					await disk.put(fileKey(path), got.bytes);
					const h = sha256(got.bytes);
					j.entries[path] = {
						baseRev: got.rev,
						baseHash: h,
						localHash: h,
						size: got.bytes.byteLength,
						dirty: false,
						deleted: false,
						renamedFrom: null,
						verified: true,
					};
					journalChanged = true;
				} else if (!entry.dirty && !entry.deleted && !entry.renamedFrom && entry.baseRev !== rem.rev) {
					const got = await driverFor(rem.area).get(rem.file);
					if (!got) continue;
					await disk.put(fileKey(path), got.bytes);
					const h = sha256(got.bytes);
					j.entries[path] = {
						...entry,
						baseRev: got.rev,
						baseHash: h,
						localHash: h,
						size: got.bytes.byteLength,
						verified: true,
					};
					journalChanged = true;
				}
			}

			const orderedPaths = Object.keys(j.entries).sort((a, b) => {
				const aMedia = a.includes('/') ? 0 : 1;
				const bMedia = b.includes('/') ? 0 : 1;
				return aMedia - bMedia || (a < b ? -1 : a > b ? 1 : 0);
			});

			for (const path of orderedPaths) {
				const entry = j.entries[path];
				if (!entry) continue;
				const {area, file} = splitPath(path);
				const drv = driverFor(area);
				const rem = remoteMap.get(path);

				if (entry.deleted) {
					if (!rem) {
						delete j.entries[path];
						journalChanged = true;
						continue;
					}
					if (rem.rev !== entry.baseRev) {
						j.attention.push({name: path, reason: 'conflict'});
						journalChanged = true;
						continue;
					}
					await drv.remove(file, {ifRev: entry.baseRev});
					delete j.entries[path];
					journalChanged = true;
					continue;
				}

				if (entry.renamedFrom) {
					const src = entry.renamedFrom;
					const srcRemote = remoteMap.get(src.path);
					if ((srcRemote && srcRemote.rev !== src.rev) || rem) {
						j.attention.push({name: path, reason: 'conflict'});
						journalChanged = true;
						continue;
					}
					const bytes = await disk.get(fileKey(path));
					const putRes = await drv.put(file, bytes, {ifAbsent: true});
					const back = await drv.get(file);
					if (!back || back.rev !== putRes.rev || sha256(back.bytes) !== entry.localHash) {
						j.attention.push({name: path, reason: 'unverified'});
						journalChanged = true;
						continue;
					}
					if (srcRemote) {
						const srcSplit = splitPath(src.path);
						await driverFor(srcSplit.area).remove(srcSplit.file, {ifRev: src.rev});
					}
					j.entries[path] = {
						baseRev: back.rev,
						baseHash: entry.localHash,
						localHash: entry.localHash,
						size: bytes.byteLength,
						dirty: false,
						deleted: false,
						renamedFrom: null,
						verified: true,
					};
					journalChanged = true;
					continue;
				}

				if (entry.dirty) {
					const bytes = await disk.get(fileKey(path));
					const condition = entry.baseRev ? {ifRev: entry.baseRev} : {ifAbsent: true};
					if (entry.baseRev && rem && rem.rev !== entry.baseRev) {
						j.attention.push({name: path, reason: 'conflict'});
						journalChanged = true;
						continue;
					}
					const putRes = await drv.put(file, bytes, condition);
					const back = await drv.get(file);
					if (!back || back.rev !== putRes.rev || sha256(back.bytes) !== entry.localHash) {
						j.attention.push({name: path, reason: 'unverified'});
						journalChanged = true;
						continue;
					}
					j.entries[path] = {
						baseRev: back.rev,
						baseHash: entry.localHash,
						localHash: entry.localHash,
						size: bytes.byteLength,
						dirty: false,
						deleted: false,
						renamedFrom: null,
						verified: true,
					};
					journalChanged = true;
				}
			}

			if (journalChanged) await saveJournal();
			void now;
		},
		status() {
			return computeStatus();
		},
		async files() {
			const j = await loadJournal();
			const out = {};
			for (const [path, entry] of Object.entries(j.entries)) {
				if (entry.deleted) continue;
				const bytes = await disk.get(fileKey(path));
				if (bytes) out[path] = bytes;
			}
			return out;
		},
		async restart() {
			journal = null;
			await loadJournal();
		},
	};
}

export async function carelessReplica({disk, store, now = Date.now}) {
	const inner = await carefulReplica({disk, store, now});
	return {
		...inner,
		async sync() {
			for (const key of await disk.keys()) {
				if (key.startsWith('file:') && key.endsWith('.md')) {
					const name = key.slice(5);
					await disk.get(key);
					await store.get(name);
				}
			}
			return inner.sync();
		},
	};
}

async function seedSyncedFolder(replicaImpl, noteCount) {
	const d = createCountedDisk();
	const f = createCountedStore();
	const picCount = Math.floor(noteCount * 0.1);
	for (let i = 1; i <= picCount; i++) {
		f.seed(`attachments/pic-${String(i).padStart(4, '0')}.png`, PHOTO_BYTES);
	}
	for (let i = 1; i <= noteCount; i++) {
		const name = `Note-${String(i).padStart(4, '0')}.md`;
		const pic = i <= picCount ? `\n\n![pic](attachments/pic-${String(i).padStart(4, '0')}.png)` : '';
		f.seed(name, b(`# Note ${i}\n\nWords ${i}.${pic}\n`));
	}
	let clock = Date.UTC(2026, 11, 2, 14, 0, 0);
	const r = await replicaImpl({disk: d.disk, store: f.store, now: () => (clock += 1000)});
	await r.sync();
	assert.equal(r.status().state, 'synced');
	assert.deepEqual(f.violations, [], 'no unconditional mutations during initial sync');
	return {r, d, f};
}

function assertAreaListsOnce(areaLists, label) {
	for (const [area, count] of Object.entries(areaLists)) {
		assert.ok(count <= 1, `${label}: ${area}.list() called ${count} times (budget <= 1)`);
	}
}

export async function runQuietPassBudget(replicaImpl, noteCount = 5000) {
	const {r, d, f} = await seedSyncedFolder(replicaImpl, noteCount);

	f.reset();
	d.reset();
	await r.sync();
	const warmRemote = f.snapshot();
	const warmDisk = d.snapshot();
	assert.ok(warmRemote.polls <= BUDGETS.quietWarm.polls, `warm quiet polls ${warmRemote.polls} > ${BUDGETS.quietWarm.polls}`);
	assertAreaListsOnce(warmRemote.areaLists, 'warm quiet pass');
	assert.equal(warmRemote.gets, BUDGETS.quietWarm.gets, 'quiet pass must read zero remote note/media bodies');
	assert.equal(warmRemote.puts, BUDGETS.quietWarm.puts, 'quiet pass must write nothing remotely');
	assert.equal(warmRemote.removes, BUDGETS.quietWarm.removes, 'quiet pass must remove nothing remotely');
	assert.equal(warmRemote.bytesOut, BUDGETS.quietWarm.bytesOut, 'quiet pass must send zero payload bytes');
	assert.equal(warmRemote.bytesIn, BUDGETS.quietWarm.bytesIn, 'quiet pass must download zero body bytes');
	assert.equal(warmDisk.puts, BUDGETS.quietWarm.diskPuts, 'quiet pass must write nothing to local disk');
	assert.ok(warmDisk.gets <= BUDGETS.quietWarm.diskGets, `warm quiet disk gets ${warmDisk.gets} > ${BUDGETS.quietWarm.diskGets} (must not scan note bodies)`);

	f.reset();
	d.reset();
	await r.restart();
	await r.sync();
	const coldRemote = f.snapshot();
	const coldDisk = d.snapshot();
	assert.ok(coldRemote.polls <= BUDGETS.quietCold.polls, `cold quiet polls ${coldRemote.polls} > ${BUDGETS.quietCold.polls}`);
	assertAreaListsOnce(coldRemote.areaLists, 'cold quiet pass');
	assert.equal(coldRemote.gets, BUDGETS.quietCold.gets, 'cold quiet pass must read zero remote bodies');
	assert.equal(coldRemote.puts, BUDGETS.quietCold.puts, 'cold quiet pass must write nothing remotely');
	assert.equal(coldRemote.removes, BUDGETS.quietCold.removes, 'cold quiet pass must remove nothing remotely');
	assert.equal(coldDisk.puts, BUDGETS.quietCold.diskPuts, 'cold quiet pass must write nothing to local disk');
	assert.ok(coldDisk.gets <= BUDGETS.quietCold.diskGets, `cold quiet disk gets ${coldDisk.gets} > ${BUDGETS.quietCold.diskGets} (must not hash all local notes on reopen)`);
	assert.deepEqual(f.violations, []);
}

export async function measureIncrementalSuite(replicaImpl, noteCount) {
	const {r, d, f} = await seedSyncedFolder(replicaImpl, noteCount);
	const out = {};

	f.reset();
	d.reset();
	await r.sync();
	out.quiet = f.snapshot();
	assert.ok(out.quiet.polls <= BUDGETS.quietWarm.polls);
	assertAreaListsOnce(out.quiet.areaLists, `quiet (${noteCount})`);
	assert.equal(out.quiet.gets, 0);
	assert.equal(out.quiet.puts, 0);
	assert.equal(out.quiet.removes, 0);
	assert.equal(out.quiet.bytesOut, 0);
	assert.equal(out.quiet.bytesIn, 0);

	const editedBytes = b('# Note 1\n\nEdited words without touching any other file.\n');
	await r.save('Note-0001.md', editedBytes);
	f.reset();
	d.reset();
	await r.sync();
	out.edit = f.snapshot();
	assert.ok(out.edit.polls <= BUDGETS.editOne.polls);
	assertAreaListsOnce(out.edit.areaLists, `edit (${noteCount})`);
	assert.equal(out.edit.puts, BUDGETS.editOne.puts, 'one edited note must perform exactly 1 conditional put');
	assert.ok(out.edit.gets <= BUDGETS.editOne.gets, 'one edited note allows at most 1 verified readback get');
	assert.equal(out.edit.removes, BUDGETS.editOne.removes);
	assert.equal(out.edit.bytesOut, editedBytes.byteLength, 'bytesOut must equal the single edited note');
	assert.ok(out.edit.bytesIn <= editedBytes.byteLength, 'bytesIn must be at most 1 readback of the edited note');
	assert.equal(r.status().state, 'synced');

	await r.attach('Note-0001.md', 'fresh-fern.png', PHOTO_BYTES);
	const localFilesAfterAttach = await r.files();
	const noteWithPicBytes = localFilesAfterAttach['Note-0001.md'];
	f.reset();
	d.reset();
	await r.sync();
	out.picture = f.snapshot();
	assert.ok(out.picture.polls <= BUDGETS.addPicture.polls);
	assertAreaListsOnce(out.picture.areaLists, `picture (${noteCount})`);
	assert.equal(out.picture.puts, BUDGETS.addPicture.puts, 'adding one picture must put only the picture and linking note');
	assert.ok(out.picture.gets <= BUDGETS.addPicture.gets, 'adding one picture allows at most 2 readback gets');
	assert.equal(out.picture.removes, BUDGETS.addPicture.removes);
	assert.equal(out.picture.bytesOut, PHOTO_BYTES.byteLength + noteWithPicBytes.byteLength);
	const picIdx = f.committed.findIndex(x => x.path === 'attachments/fresh-fern.png' && x.op === 'put');
	const noteIdx = f.committed.findIndex(x => x.path === 'Note-0001.md' && x.op === 'put');
	assert.ok(picIdx >= 0 && noteIdx > picIdx, 'attachment must be uploaded before the note linking it');

	const note2Before = (await r.files())['Note-0002.md'];
	await r.rename('Note-0002.md', 'Moved-0002.md');
	f.reset();
	d.reset();
	await r.sync();
	out.rename = f.snapshot();
	assert.ok(out.rename.polls <= BUDGETS.renameOne.polls);
	assertAreaListsOnce(out.rename.areaLists, `rename (${noteCount})`);
	assert.equal(out.rename.puts, BUDGETS.renameOne.puts, 'renaming one note must put only the new path');
	assert.equal(out.rename.removes, BUDGETS.renameOne.removes, 'renaming one note must remove only the old path');
	assert.ok(out.rename.gets <= BUDGETS.renameOne.gets, 'renaming an unchanged remote note needs at most 1 destination readback');
	assert.equal(out.rename.bytesOut, note2Before.byteLength, 'rename must not upload an O(N) sidecar');
	assert.equal(f.getRaw('Note-0002.md'), null);
	assert.deepEqual(f.getRaw('Moved-0002.md')?.bytes, note2Before);

	await r.remove('Moved-0002.md');
	f.reset();
	d.reset();
	await r.sync();
	out.remove = f.snapshot();
	assert.ok(out.remove.polls <= BUDGETS.deleteOne.polls);
	assertAreaListsOnce(out.remove.areaLists, `delete (${noteCount})`);
	assert.equal(out.remove.puts, BUDGETS.deleteOne.puts, 'deleting one note must upload nothing');
	assert.equal(out.remove.gets, BUDGETS.deleteOne.gets, 'deleting one note must download nothing');
	assert.equal(out.remove.removes, BUDGETS.deleteOne.removes, 'deleting one note must issue 1 conditional remove');
	assert.equal(out.remove.bytesOut, BUDGETS.deleteOne.bytesOut);
	assert.equal(out.remove.bytesIn, BUDGETS.deleteOne.bytesIn);
	assert.equal(f.getRaw('Moved-0002.md'), null);

	const remoteUpdate = b('# Note 3\n\nChanged on another device.\n');
	f.seed('Note-0003.md', remoteUpdate);
	f.reset();
	d.reset();
	await r.sync();
	out.remoteEdit = f.snapshot();
	assert.ok(out.remoteEdit.polls <= BUDGETS.remoteEditOne.polls);
	assertAreaListsOnce(out.remoteEdit.areaLists, `remoteEdit (${noteCount})`);
	assert.equal(out.remoteEdit.gets, BUDGETS.remoteEditOne.gets, 'pulling 1 remote edit must download only that 1 note');
	assert.equal(out.remoteEdit.puts, BUDGETS.remoteEditOne.puts, 'fast-forward remote pull must upload nothing');
	assert.equal(out.remoteEdit.removes, BUDGETS.remoteEditOne.removes);
	assert.equal(out.remoteEdit.bytesIn, remoteUpdate.byteLength);

	assert.deepEqual(f.violations, [], 'all remote mutations must carry strict preconditions');
	return out;
}

test('self-check: budget cases pass on a careful replica double (5,000 notes + 500 pictures)', async () => {
	await runQuietPassBudget(carefulReplica, 5000);
	const c100 = await measureIncrementalSuite(carefulReplica, 100);
	const c5000 = await measureIncrementalSuite(carefulReplica, 5000);
	for (const key of ['quiet', 'edit', 'picture', 'rename', 'remove', 'remoteEdit']) {
		assert.equal(c5000[key].polls, c100[key].polls, `${key}: polls grew with folder size`);
		assert.equal(c5000[key].gets, c100[key].gets, `${key}: gets grew with folder size`);
		assert.equal(c5000[key].puts, c100[key].puts, `${key}: puts grew with folder size`);
		assert.equal(c5000[key].removes, c100[key].removes, `${key}: removes grew with folder size`);
		assert.equal(c5000[key].bytesOut, c100[key].bytesOut, `${key}: bytesOut grew with folder size`);
		assert.equal(c5000[key].bytesIn, c100[key].bytesIn, `${key}: bytesIn grew with folder size`);
	}
});

test('self-check: budget cases fail on a deliberately careless replica double that reads every note on a quiet pass', async () => {
	await assert.rejects(
		() => runQuietPassBudget(carelessReplica, 200),
		/quiet pass must read zero remote note\/media bodies/,
		'careless replica reading every note on a quiet pass must fail the budget gate',
	);
});

if (!process.env.RAPIER_SYNC_FIXTURE_ONLY) {
	const loadCandidate = async () => {
		const spec = process.env.RAPIER_SYNC_REPLICA;
		if (spec === 'careful') return carefulReplica;
		if (spec === 'careless') return carelessReplica;
		const url = spec
			? pathToFileURL(resolve(spec))
			: new URL('../notes/sync-replica.mjs', import.meta.url);
		const mod = await import(url);
		assert.equal(typeof mod.replica, 'function', 'candidate module must export replica()');
		return mod.replica;
	};

	test('candidate replica: quiet pass on 5,000 notes + 500 pictures reads no note body and writes nothing (warm and cold)', async () => {
		const replica = await loadCandidate();
		await runQuietPassBudget(replica, 5000);
	});

	test('candidate replica: edit, picture add, rename, delete and remote pull stay O(1) at 5,000 notes and match 100-note budgets', async () => {
		const replica = await loadCandidate();
		const small = await measureIncrementalSuite(replica, 100);
		const large = await measureIncrementalSuite(replica, 5000);
		for (const key of ['quiet', 'edit', 'picture', 'rename', 'remove', 'remoteEdit']) {
			assert.equal(large[key].polls, small[key].polls, `${key}: polls grew from 100 to 5,000 notes`);
			assert.equal(large[key].gets, small[key].gets, `${key}: gets grew from 100 to 5,000 notes`);
			assert.equal(large[key].puts, small[key].puts, `${key}: puts grew from 100 to 5,000 notes`);
			assert.equal(large[key].removes, small[key].removes, `${key}: removes grew from 100 to 5,000 notes`);
			assert.equal(large[key].bytesOut, small[key].bytesOut, `${key}: bytesOut grew from 100 to 5,000 notes`);
			assert.equal(large[key].bytesIn, small[key].bytesIn, `${key}: bytesIn grew from 100 to 5,000 notes`);
		}
	});
}
