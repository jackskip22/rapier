#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const CARDS = '.rapier-cards.json';
const te = new TextEncoder();
const wallMs = () => Number(process.hrtime.bigint() / 1000000n);
const td = new TextDecoder('utf-8', {fatal: false});
const fault = code => Object.assign(new Error(code), {code});
const EXPECTED_FAULTS = new Set([
	'offline', 'permission_revoked', 'storage', 'interrupted', 'connection', 'conflict', 'conditional', 'crash',
]);
const hexHash = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const fullSha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const toHex = bytes => Buffer.from(bytes).toString('hex');
const fromHex = hex => new Uint8Array(Buffer.from(hex, 'hex'));
const cloneBytes = v => v instanceof Uint8Array ? v.slice() : structuredClone(v);
const cloneMap = m => new Map([...m].map(([k, v]) => [k, v && typeof v === 'object' && !(v instanceof Uint8Array)
	? {rev: v.rev, bytes: cloneBytes(v.bytes)} : cloneBytes(v)]));

const PLAN_RULES = {
	changed_place: 'PLAN.md: "Every destination gets a .rapier-sync marker with a random id in store.place: a recreated destination is a changed destination." / "A store whose place differs from the recorded one is a changed destination: the core holds with attention and writes nothing until the person chooses, never merging two destinations silently."',
	no_false_synced: 'PLAN.md: "Nothing says synced before a verified readback." / "A store whose place differs from the recorded one is a changed destination: the core holds with attention and writes nothing until the person chooses, never merging two destinations silently."',
	no_silent_overwrite: 'PLAN.md: "Conflicts keep both. Words merge with the conflict block in the note. Code files and media stay whole, the other side as name (conflict date).ext (361b98c4bd). Nothing is overwritten silently."',
	no_lost_bytes: 'PLAN.md: "Conflicts keep both. Words merge with the conflict block in the note. Code files and media stay whole, the other side as name (conflict date).ext (361b98c4bd). Nothing is overwritten silently." / "Drivers only translate. The store seam in docs/plain-sync.md is the driver contract: list, get, put with ifAbsent or ifRev, remove with ifRev, area(name)."',
	reply_after_restart: 'PLAN.md: "Android: the companion is a courier. Rapier Sync (the companion, which has INTERNET) executes the core\'s journaled conditional operations exactly while the app is closed (WorkManager) and records receipts. The core settles those receipts the next time it runs." / "Nothing is overwritten silently."',
	no_double_publish: 'PLAN.md: \'"No file under two names" holds for every state the core reports as synced.\'',
	card_choices: 'PLAN.md: "Nothing is overwritten silently." / "docs/plain-sync.md (records branch) is the current design." (plain-sync.md: "Card choices. Per field, against the last agreed value: a choice made on one side reaches the other; of two choices the later reaches sync last and wins.")',
	convergence: 'PLAN.md: "One core decides. One JavaScript module owns the journal: what is saved, waiting, synced and needs attention, every conflict and every retry."',
	media_convergence: 'PLAN.md: "Conflicts keep both. Words merge with the conflict block in the note. Code files and media stay whole, the other side as name (conflict date).ext (361b98c4bd). Nothing is overwritten silently."',
};

function bytesEqual(a, b) {
	if (!a || !b || a.byteLength !== b.byteLength) return false;
	for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
	return true;
}

function sameFileMap(a, b) {
	const ak = Object.keys(a).sort(), bk = Object.keys(b).sort();
	if (ak.length !== bk.length) return false;
	for (let i = 0; i < ak.length; i++) if (ak[i] !== bk[i] || !bytesEqual(a[ak[i]], b[bk[i]])) return false;
	return true;
}

function cloneFileMap(m) {
	if (!m) return null;
	const out = {};
	for (const [k, v] of Object.entries(m)) out[k] = v.slice();
	return out;
}

function prng(seed) {
	let s = (seed >>> 0) || 1;
	return n => {
		s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
		return (s >>> 0) % n;
	};
}

function deterministicShuffle(items, rand) {
	const out = items.slice();
	for (let i = out.length - 1; i > 0; i--) {
		const j = rand(i + 1);
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

function parseCards(bytes) {
	if (!bytes) return {version: 1, notes: {}, sections: {at: 100, list: []}};
	try {
		const parsed = JSON.parse(td.decode(bytes));
		if (parsed && typeof parsed === 'object' && parsed.notes && typeof parsed.notes === 'object') return parsed;
	} catch {}
	return {version: 1, notes: {}, sections: {at: 100, list: []}};
}

function encodeCards(doc) {
	const notes = {};
	for (const k of Object.keys(doc.notes || {}).sort()) notes[k] = doc.notes[k];
	return te.encode(JSON.stringify({
		version: 1,
		notes,
		sections: doc.sections || {at: 100, list: []},
	}));
}

function createDisk(initial = new Map()) {
	const state = cloneMap(initial);
	const ctl = {failWriteAt: 0, failPhase: 'before', writes: 0, putIndices: []};
	const disk = {
		async get(key) { const v = state.get(key); return v === undefined ? undefined : cloneBytes(v); },
		async put(key, value) {
			ctl.writes++;
			ctl.putIndices.push(ctl.writes);
			if (ctl.failWriteAt === ctl.writes && ctl.failPhase === 'before') throw fault('storage');
			state.set(key, cloneBytes(value));
			if (ctl.failWriteAt === ctl.writes && ctl.failPhase === 'after') throw fault('interrupted');
		},
		async delete(key) {
			ctl.writes++;
			if (ctl.failWriteAt === ctl.writes && ctl.failPhase === 'before') throw fault('storage');
			const ok = state.delete(key);
			if (ctl.failWriteAt === ctl.writes && ctl.failPhase === 'after') throw fault('interrupted');
			return ok;
		},
		async keys() { return [...state.keys()]; },
	};
	return {disk, state, ctl};
}

function createWorldStore(mainInitial = new Map(), revStart = 0, initialInboxes = []) {
	const mainRows = cloneMap(mainInitial);
	const foreignRows = new Map([['Foreign.md', {rev: 'f1', bytes: te.encode('Foreign destination note\n')}]]);
	let revCounter = revStart;
	const stamp = () => 'r' + (++revCounter);

	function executeDeferredWrite(deferred) {
		const rows = deferred.place === 'place-main' ? mainRows : foreignRows;
		const prior = rows.get(deferred.path);
		if (deferred.kind === 'put') {
			const conflict = deferred.condition.ifAbsent ? Boolean(prior) : prior?.rev !== deferred.condition.ifRev;
			if (conflict) {
				return deferred.opId ? {receipt: {id: deferred.opId, reason: 'conflict'}, mutated: null} : {receipt: null, mutated: null};
			}
			const beforeBytes = prior ? prior.bytes.slice() : null;
			const rev = stamp();
			rows.set(deferred.path, {rev, bytes: deferred.bytes.slice()});
			return {
				receipt: deferred.opId ? {id: deferred.opId, rev, sha256: fullSha256(deferred.bytes)} : null,
				mutated: {op: 'put', path: deferred.path, beforeBytes, afterBytes: deferred.bytes.slice(), rev, place: deferred.place, acknowledged: true},
			};
		}
		if (prior && prior.rev !== deferred.condition.ifRev) {
			return deferred.opId ? {receipt: {id: deferred.opId, reason: 'conflict'}, mutated: null} : {receipt: null, mutated: null};
		}
		const beforeBytes = prior ? prior.bytes.slice() : null;
		rows.delete(deferred.path);
		return {
			receipt: deferred.opId ? {id: deferred.opId, rev: null, sha256: null} : null,
			mutated: beforeBytes ? {op: 'remove', path: deferred.path, beforeBytes, afterBytes: null, place: deferred.place, acknowledged: true} : null,
		};
	}

	function makeView(repIdx = 0) {
		const inbox = structuredClone(initialInboxes[repIdx] || []);
		const ctl = {
			place: 'place-main',
			refuse: null,
			crashCallAt: 0,
			lostWriteAt: 0,
			lostWriteExternalDelete: false,
			deferWriteAt: 0,
			capturedDeferred: null,
			inbox,
			calls: 0,
			writes: 0,
			writeAttempts: 0,
			foreignWrites: 0,
			unconditional: [],
			mutations: [],
			reads: [],
		};
		const activeMap = () => ctl.place === 'place-main' ? mainRows : foreignRows;
		const beforeCall = () => {
			ctl.calls++;
			if (ctl.refuse) throw fault(ctl.refuse);
			if (ctl.crashCallAt === ctl.calls) throw fault('interrupted');
		};
		function areaView(area = '') {
			const pathOf = file => area ? area + '/' + file : file;
			const view = {
				get place() { return ctl.place; },
				set place(v) { ctl.place = v; },
				async list() {
					beforeCall();
					const rows = activeMap();
					return [...rows]
						.filter(([p]) => area ? p.startsWith(area + '/') && !p.slice(area.length + 1).includes('/') : !p.includes('/'))
						.map(([p, r]) => ({name: area ? p.slice(area.length + 1) : p, rev: r.rev, size: r.bytes.byteLength}));
				},
				async get(file) {
					beforeCall();
					const p = pathOf(file), r = activeMap().get(p);
					const copy = r ? {rev: r.rev, bytes: r.bytes.slice()} : null;
					ctl.reads.push({path: p, rev: copy?.rev ?? null, bytes: copy?.bytes ?? null});
					return copy;
				},
				async put(file, bytes, condition = {}) {
					beforeCall();
					const p = pathOf(file), rows = activeMap(), prior = rows.get(p);
					if (!(bytes instanceof Uint8Array)) { ctl.unconditional.push('bytes:' + p); throw fault('conditional'); }
					const create = condition.ifAbsent === true, update = typeof condition.ifRev === 'string';
					if (create === update) { ctl.unconditional.push('put:' + p); throw fault('conditional'); }
					ctl.writeAttempts++;
					if (ctl.deferWriteAt === ctl.writeAttempts) {
						ctl.capturedDeferred = {
							kind: 'put',
							path: p,
							bytes: bytes.slice(),
							condition: {ifAbsent: condition.ifAbsent, ifRev: condition.ifRev},
							opId: typeof condition.operationId === 'string' ? condition.operationId : null,
							place: ctl.place,
						};
						throw fault('offline');
					}
					if (create ? prior : prior?.rev !== condition.ifRev) throw fault('conflict');
					ctl.writes++;
					const beforeBytes = prior ? prior.bytes.slice() : null;
					const rev = stamp();
					rows.set(p, {rev, bytes: bytes.slice()});
					if (ctl.place !== 'place-main') ctl.foreignWrites++;
					const entry = {op: 'put', path: p, beforeBytes, afterBytes: bytes.slice(), rev, place: ctl.place, acknowledged: false};
					ctl.mutations.push(entry);
					if (ctl.lostWriteAt === ctl.writes) {
						if (ctl.lostWriteExternalDelete) rows.delete(p);
						throw fault('interrupted');
					}
					entry.acknowledged = true;
					return {rev};
				},
				async remove(file, condition = {}) {
					beforeCall();
					const p = pathOf(file), rows = activeMap(), prior = rows.get(p);
					if (typeof condition.ifRev !== 'string') { ctl.unconditional.push('remove:' + p); throw fault('conditional'); }
					ctl.writeAttempts++;
					if (ctl.deferWriteAt === ctl.writeAttempts) {
						ctl.capturedDeferred = {
							kind: 'remove',
							path: p,
							bytes: null,
							condition: {ifRev: condition.ifRev},
							opId: typeof condition.operationId === 'string' ? condition.operationId : null,
							place: ctl.place,
						};
						throw fault('offline');
					}
					if (!prior) return false;
					if (prior.rev !== condition.ifRev) throw fault('conflict');
					ctl.writes++;
					const beforeBytes = prior.bytes.slice();
					rows.delete(p);
					if (ctl.place !== 'place-main') ctl.foreignWrites++;
					const entry = {op: 'remove', path: p, beforeBytes, afterBytes: null, place: ctl.place, acknowledged: false};
					ctl.mutations.push(entry);
					if (ctl.lostWriteAt === ctl.writes) throw fault('interrupted');
					entry.acknowledged = true;
					return true;
				},
				area: area ? undefined : sub => areaView(sub),
			};
			if (!area) {
				Object.defineProperty(view, 'receipts', {
					get() {
						return ctl.inbox.length > 0 ? async () => structuredClone(ctl.inbox) : undefined;
					},
					enumerable: false,
					configurable: true,
				});
				view.acknowledgeOutbox = async id => {
					const idx = ctl.inbox.findIndex(r => r.id === id);
					if (idx >= 0) ctl.inbox.splice(idx, 1);
					return true;
				};
			}
			return view;
		}
		return {store: areaView(''), ctl};
	}

	function storeFiles() {
		const out = {};
		for (const [p, r] of mainRows) out[p] = r.bytes.slice();
		return out;
	}

	return {mainRows, foreignRows, makeView, storeFiles, executeDeferredWrite, getRevCounter: () => revCounter};
}

function versionPresentInFiles(v, fileMaps) {
	for (const files of fileMaps) {
		for (const [name, bytes] of Object.entries(files)) {
			if (name === CARDS) continue;
			if (v.kind === 'attachment' || v.kind === 'code') {
				if (bytesEqual(bytes, v.bytes)) return true;
			} else {
				if (bytesEqual(bytes, v.bytes)) return true;
				if (!name.startsWith('attachments/') && td.decode(bytes).includes(v.token)) return true;
			}
		}
	}
	return false;
}

function tokensInBytes(bytes, versions) {
	const text = td.decode(bytes);
	const out = [];
	for (const v of versions) {
		if (v.kind === 'attachment') {
			if (bytesEqual(bytes, v.bytes)) out.push(v.id);
		} else if (bytesEqual(bytes, v.bytes) || text.includes(v.token)) {
			out.push(v.id);
		}
	}
	return out;
}

function anyNoteLinksMedia(mediaPath, fileMaps) {
	const leaf = mediaPath.startsWith('attachments/') ? mediaPath.slice('attachments/'.length) : mediaPath;
	for (const fmap of fileMaps) {
		for (const [name, bytes] of Object.entries(fmap)) {
			if (!name.endsWith('.md')) continue;
			const s = td.decode(bytes);
			if (s.includes(mediaPath) || s.includes(encodeURIComponent(leaf))) return true;
		}
	}
	return false;
}

async function catchExpected(fn) {
	try {
		await fn();
		return null;
	} catch (err) {
		if (EXPECTED_FAULTS.has(err?.code)) return err;
		throw err;
	}
}

export async function loadReplicaFactory(customPath = process.env.RAPIER_SYNC_REPLICA) {
	const here = dirname(fileURLToPath(import.meta.url));
	const target = customPath
		? resolve(customPath)
		: existsSync(resolve(here, '../notes/sync-replica.mjs'))
			? resolve(here, '../notes/sync-replica.mjs')
			: resolve(here, './sync-model-today.mjs');
	const mod = await import(pathToFileURL(target).href);
	if (typeof mod.replica !== 'function') throw new Error('Module does not export replica(): ' + target);
	return {replica: mod.replica, target};
}

function stepBytes(step) {
	if (step.hex !== undefined) return fromHex(step.hex);
	return te.encode(step.text);
}

export function formatStep(step, index) {
	const n = index + 1;
	switch (step.op) {
		case 'save': return `${n}. r${step.r}.save(${JSON.stringify(step.name)}, ${JSON.stringify(step.text)})`;
		case 'remove':
		case 'delete': return `${n}. r${step.r}.remove(${JSON.stringify(step.name)}) [delete]`;
		case 'trash': return `${n}. r${step.r}.remove(${JSON.stringify(step.name)}) [move to Trash]`;
		case 'restore': return `${n}. r${step.r}.save(${JSON.stringify(step.name)}, ${JSON.stringify(step.text)}) [restore from Trash]`;
		case 'rename': return `${n}. r${step.r}.rename(${JSON.stringify(step.from)}, ${JSON.stringify(step.to)})`;
		case 'attach': return `${n}. r${step.r}.attach(${JSON.stringify(step.note)}, ${JSON.stringify(step.file)}, 0x${step.hex})`;
		case 'replacePic':
			return step.mode === 'same'
				? `${n}. r${step.r}.remove("attachments/${step.file}") + r${step.r}.attach(${JSON.stringify(step.note)}, ${JSON.stringify(step.file)}, 0x${step.hex}) [replace picture]`
				: `${n}. r${step.r}.attach(${JSON.stringify(step.note)}, ${JSON.stringify(step.newFile)}, 0x${step.hex}) + unlink/remove "attachments/${step.oldFile}" [replace picture]`;
		case 'card': {
			const parts = [];
			if (step.pinned !== undefined) parts.push(`pinned=${step.pinned}`);
			if (step.colour !== undefined) parts.push(`color=${JSON.stringify(step.colour)}`);
			return `${n}. r${step.r}.save(${JSON.stringify(CARDS)}, {${JSON.stringify(step.note)}: {at:${step.at}, ${parts.join(', ')}}})`;
		}
		case 'sync': return `${n}. r${step.r}.sync()`;
		case 'refuse': return `${n}. r${step.r}.sync() [access refused: permission_revoked]`;
		case 'changePlace': return `${n}. r${step.r}.${step.restartOnly ? 'restart' : 'sync'}() [store.place=${JSON.stringify(step.place)}${step.diskFault ? ', disk fault + restart' : ''}]`;
		case 'lostReply': return `${n}. r${step.r}.sync() [lost reply after store write #${step.nth}${step.externalDelete ? ', external delete' : ''}${step.restart ? ', then restart' : ''}]`;
		case 'replyAfterRestart': return `${n}. r${step.r}.sync() [defer store write #${step.nth}, then restart before reply]`;
		case 'deliverReply': return `${n}. r${step.r}.sync() [deferred reply arrives after restart]`;
		case 'crashStore': return `${n}. r${step.r}.sync() [crash at store call #${step.nth}, then restart]`;
		case 'crashDisk': return `${n}. r${step.r}.${step.during}(${step.name ? JSON.stringify(step.name) : ''}) [crash (${step.phase || 'before'}) at disk write #${step.nth}, then restart]`;
		case 'restart': return `${n}. r${step.r}.restart()`;
		default: return `${n}. ${JSON.stringify(step)}`;
	}
}

function durableDigest(world, disks) {
	const s = [...world.mainRows.entries()].sort(([a], [b]) => a.localeCompare(b))
		.map(([k, v]) => `${k}:${v.rev}:${hexHash(v.bytes)}`).join('|');
	const d = disks.map(dk => [...dk.state.entries()].sort(([a], [b]) => a.localeCompare(b))
		.map(([k, v]) => `${k}:${hexHash(v)}`).join(',')).join('//');
	return s + '###' + d;
}

function journalSig(diskMap) {
	if (!diskMap) return '';
	let latestKey = '';
	for (const k of diskMap.keys()) {
		if (typeof k === 'string' && k.includes('journal/') && k > latestKey) latestKey = k;
	}
	if (!latestKey) return '';
	try {
		const j = JSON.parse(td.decode(diskMap.get(latestKey)));
		const p = Object.keys(j.pending || {}).sort().map(k => `${k}:${j.pending[k].kind}:${j.pending[k].attempted ? 1 : 0}`).join(',');
		const o = Object.keys(j.outcomes || {}).length;
		const m = (j.moves || []).map(x => `${x.from}>${x.to}`).join(',');
		const h = Object.keys(j.holds || {}).sort().map(k => `${k}:${j.holds[k]}`).join(',');
		const b = Object.keys(j.base || {}).sort().join(',');
		return `${p}|${o}|${m}|${h}|${b}`;
	} catch {
		return '';
	}
}

function hasUnverifiedWrite(ctl) {
	return ctl.mutations.some(mut => !mut.acknowledged && !(
		mut.op === 'put' && ctl.reads.some(rd => rd.path === mut.path && rd.rev === mut.rev && bytesEqual(rd.bytes, mut.afterBytes))
	));
}

function failViolation(key, invariant, rule, detail, stepIndex, trace) {
	return {
		ok: false,
		key,
		invariant,
		rule,
		detail: `${detail} | Breaks ${rule}`,
		stepIndex,
		trace,
	};
}

function isLegitimateTwoPartyAttention(trace, finalStatuses, finalStore, finalFiles) {
	let unconfirmedDeletes = 0;
	const writersByName = new Map();
	const deletersByName = new Map();
	const renamersToName = new Map();
	const addSet = (map, k, v) => {
		if (!map.has(k)) map.set(k, new Set());
		map.get(k).add(v);
	};

	for (const st of trace) {
		if (st.op === 'save' || st.op === 'restore' || (st.op === 'crashDisk' && st.during === 'save')) {
			addSet(writersByName, st.name, st.r);
		} else if (st.op === 'attach' || st.op === 'replacePic') {
			addSet(writersByName, st.note, st.r);
		} else if (st.op === 'trash' || st.op === 'delete' || st.op === 'remove') {
			addSet(deletersByName, st.name, st.r);
		} else if (st.op === 'rename') {
			addSet(deletersByName, st.from, st.r);
			addSet(writersByName, st.to, st.r);
			addSet(renamersToName, st.to, {r: st.r, from: st.from});
		}
		if (st.op === 'lostReply' && st.externalDelete) unconfirmedDeletes++;
	}

	for (let i = 0; i < finalStatuses.length; i++) {
		const st = finalStatuses[i];
		if (!st || st.state !== 'attention') continue;
		if (!st.attention || st.attention.length === 0) return false;
		for (const item of st.attention) {
			const reason = item.reason;
			const name = item.name || '';
			if (reason === 'unconfirmed' && unconfirmedDeletes >= 2) continue;
			if (reason === 'conflict' && name.endsWith('.md')) {
				const body = finalFiles[i][name] ? td.decode(finalFiles[i][name]) : '';
				if (body.includes('<!-- note-conflict:') && sameFileMap(finalFiles[i], finalStore)) continue;
				return false;
			}
			if (reason === 'delete') {
				const writers = writersByName.get(name) || new Set();
				const deleters = deletersByName.get(name) || new Set();
				let twoParty = false;
				for (const d of deleters) {
					for (const w of writers) {
						if (d !== w) twoParty = true;
					}
				}
				if (twoParty) continue;
				return false;
			}
			if (reason === 'taken') {
				const writers = writersByName.get(name) || new Set();
				const hadSelfRoundTripRename = trace.some((s, idx) =>
					s.r === i && s.op === 'rename' && s.to === name &&
					trace.slice(0, idx).some(p => p.r === i && p.op === 'rename' && p.from === name) &&
					!trace.slice(0, idx).some((p, pIdx) => p.r === i && p.op === 'sync' && trace.slice(0, pIdx).some(q => q.r === i && q.op === 'rename' && q.from === name))
				);
				if (writers.size >= 2 && !hadSelfRoundTripRename) continue;
				return false;
			}
			if (reason === 'rename') {
				const moves = renamersToName.get(name) || new Set();
				let twoParty = false;
				for (const mv of moves) {
					const srcDeleters = deletersByName.get(mv.from) || new Set();
					const srcWriters = writersByName.get(mv.from) || new Set();
					for (const d of srcDeleters) if (d !== mv.r) twoParty = true;
					for (const w of srcWriters) if (w !== mv.r) twoParty = true;
				}
				if (twoParty) continue;
				return false;
			}
			return false;
		}
	}
	return true;
}

async function executeOneStep({
	step,
	stepIndex,
	tracePrefix,
	count,
	world,
	disks,
	views,
	replicas,
	replicaFactory,
	now,
	versions,
	superseded,
	removed,
	trash,
	deletedMedia,
	cardState,
	deferredOps,
	meta,
	localFilesCache,
	statusCache,
	checkInvariants = true,
	checkConvergenceNow = true,
	convergenceCache = null,
}) {
	const r = step.r;
	if (!replicas[r]) {
		replicas[r] = await replicaFactory({disk: disks[r].disk, store: views[r].store, now});
	}
	const d = disks[r], v = views[r], rep = replicas[r], m = meta[r];

	v.ctl.refuse = null;
	v.ctl.crashCallAt = 0;
	v.ctl.lostWriteAt = 0;
	v.ctl.lostWriteExternalDelete = false;
	v.ctl.deferWriteAt = 0;
	v.ctl.capturedDeferred = null;
	v.ctl.calls = 0;
	v.ctl.writes = 0;
	v.ctl.writeAttempts = 0;
	v.ctl.foreignWrites = 0;
	v.ctl.unconditional = [];
	v.ctl.mutations = [];
	v.ctl.reads = [];
	d.ctl.failWriteAt = 0;
	d.ctl.failPhase = 'before';
	d.ctl.writes = 0;
	d.ctl.putIndices = [];

	const beforeLocal = cloneFileMap(localFilesCache[r]);
	const fullTrace = [...tracePrefix, step];

	async function updateCardsOnRemove(noteName) {
		if (!beforeLocal[CARDS]) return null;
		const doc = parseCards(beforeLocal[CARDS]);
		if (!Object.hasOwn(doc.notes, noteName)) return null;
		const savedRow = structuredClone(doc.notes[noteName]);
		delete doc.notes[noteName];
		await rep.save(CARDS, encodeCards(doc));
		return savedRow;
	}

	const markRemovedBy = (ids, repId) => {
		for (const id of ids) {
			if (!removed.has(id)) removed.set(id, new Set());
			removed.get(id).add(repId);
		}
	};

	if (step.op === 'save') {
		const bytes = stepBytes(step);
		const prev = beforeLocal[step.name];
		const seenIds = prev ? tokensInBytes(prev, versions) : [...(trash[r][step.name]?.ids || [])];
		await rep.save(step.name, bytes);
		delete trash[r][step.name];
		for (const oldId of seenIds) superseded.add(oldId);
		versions.push({id: step.token, kind: step.kind || (step.name.endsWith('.json') ? 'code' : 'markdown'), name: step.name, bytes, token: step.token});
		if (step.name.endsWith('.md') && !cardState.byReplica[r][step.name]) {
			const existingId = Object.entries(cardState.canonicalName).find(([, nm]) => nm === step.name)?.[0];
			const nid = existingId || ('nid:' + step.name + ':' + (++cardState.seq));
			cardState.byReplica[r][step.name] = nid;
			cardState.canonicalName[nid] = step.name;
		}
		m.lastFaulted = false;
	} else if (step.op === 'trash') {
		if (!beforeLocal[step.name]) throw new Error('precondition: trash requires local file');
		const prev = beforeLocal[step.name];
		const seenIds = prev ? tokensInBytes(prev, versions) : [];
		const cardRow = await updateCardsOnRemove(step.name);
		await rep.remove(step.name);
		const nid = cardState.byReplica[r][step.name] || null;
		delete cardState.byReplica[r][step.name];
		trash[r][step.name] = {bytes: prev.slice(), text: td.decode(prev), ids: seenIds, cardRow, nid, trashSynced: false};
		markRemovedBy(seenIds, r);
		m.lastFaulted = false;
	} else if (step.op === 'restore') {
		const item = trash[r][step.name];
		if (!item || beforeLocal[step.name]) throw new Error('precondition: restore requires trashed file');
		const text = step.text ?? item.text;
		const bytes = te.encode(text);
		const isPostSyncRestore = Boolean(item.trashSynced);
		delete trash[r][step.name];
		await rep.save(step.name, bytes);
		if (item.cardRow && (await rep.files())[CARDS]) {
			const doc = parseCards((await rep.files())[CARDS]);
			doc.notes[step.name] = item.cardRow;
			await rep.save(CARDS, encodeCards(doc));
		}
		if (item.nid) {
			cardState.byReplica[r][step.name] = item.nid;
			cardState.canonicalName[item.nid] = step.name;
		}
		const baseToken = step.token || item.ids?.[0] || `[restored-${stepIndex}]`;
		if (isPostSyncRestore) {
			const newId = `restored:${stepIndex}:${baseToken}`;
			versions.push({id: newId, kind: 'markdown', name: step.name, bytes, token: baseToken});
			if (superseded.has(baseToken) || item.ids?.some(id => superseded.has(id))) superseded.add(newId);
		} else if (item.ids) {
			for (const id of item.ids) removed.get(id)?.delete(r);
		}
		m.lastFaulted = false;
	} else if (step.op === 'remove' || step.op === 'delete') {
		if (!beforeLocal[step.name]) throw new Error('precondition: remove requires local file');
		const prev = beforeLocal[step.name];
		const seenIds = prev ? tokensInBytes(prev, versions) : [];
		if (step.name.endsWith('.md')) await updateCardsOnRemove(step.name);
		await rep.remove(step.name);
		delete trash[r][step.name];
		delete cardState.byReplica[r][step.name];
		markRemovedBy(seenIds, r);
		if (step.name.startsWith('attachments/') && prev) {
			deletedMedia.set(step.name, {by: r, hash: hexHash(prev), erasedFromStore: false});
		}
		m.lastFaulted = false;
	} else if (step.op === 'rename') {
		if (!beforeLocal[step.from] || beforeLocal[step.to]) throw new Error('precondition: rename requires source and free dest');
		try {
			await rep.rename(step.from, step.to);
		} catch (err) {
			return failViolation(
				'rename_refused_stale_cards',
				'convergence',
				PLAN_RULES.convergence,
				`r${r}.rename(${JSON.stringify(step.from)}, ${JSON.stringify(step.to)}) threw ${err?.code || err?.message} (${err?.file || ''}) even though ${step.to} does not exist`,
				stepIndex,
				fullTrace,
			);
		}
		const nid = cardState.byReplica[r][step.from];
		if (nid) {
			cardState.byReplica[r][step.to] = nid;
			delete cardState.byReplica[r][step.from];
			cardState.canonicalName[nid] = step.to;
		}
		m.pendingInterruptedRename = true;
		m.lastFaulted = false;
	} else if (step.op === 'attach') {
		if (!beforeLocal[step.note]) throw new Error('precondition: attach requires local note');
		const bytes = stepBytes(step);
		await rep.attach(step.note, step.file, bytes);
		deletedMedia.delete('attachments/' + step.file);
		versions.push({id: step.token, kind: 'attachment', name: 'attachments/' + step.file, bytes, token: step.token});
		m.lastFaulted = false;
	} else if (step.op === 'replacePic') {
		if (!beforeLocal[step.note]) throw new Error('precondition: replacePic requires local note');
		const bytes = stepBytes(step);
		if (step.mode === 'same') {
			const mediaPath = 'attachments/' + step.file;
			if (!beforeLocal[mediaPath] || !td.decode(beforeLocal[step.note]).includes(step.file)) {
				throw new Error('precondition: replacePic(same) requires attached picture');
			}
			const prev = beforeLocal[mediaPath];
			const seenIds = prev ? tokensInBytes(prev, versions) : [];
			await rep.remove(mediaPath);
			await rep.attach(step.note, step.file, bytes);
			for (const oldId of seenIds) superseded.add(oldId);
			deletedMedia.delete(mediaPath);
			versions.push({id: step.token, kind: 'attachment', name: mediaPath, bytes, token: step.token});
		} else {
			const oldPath = 'attachments/' + step.oldFile;
			const newPath = 'attachments/' + step.newFile;
			if (!beforeLocal[oldPath] || beforeLocal[newPath] || !td.decode(beforeLocal[step.note]).includes(step.oldFile)) {
				throw new Error('precondition: replacePic(swap) requires old picture and free new picture');
			}
			const prev = beforeLocal[oldPath];
			const seenIds = prev ? tokensInBytes(prev, versions) : [];
			await rep.attach(step.note, step.newFile, bytes);
			const afterAttach = await rep.files();
			const curText = td.decode(afterAttach[step.note]);
			const cleaned = curText
				.split('\n')
				.filter(line => !line.includes(oldPath) && !line.includes(encodeURIComponent(step.oldFile)))
				.join('\n');
			await rep.save(step.note, te.encode(cleaned.endsWith('\n') ? cleaned : cleaned + '\n'));
			await rep.remove(oldPath);
			markRemovedBy(seenIds, r);
			if (prev) deletedMedia.set(oldPath, {by: r, hash: hexHash(prev), erasedFromStore: false});
			deletedMedia.delete(newPath);
			versions.push({id: step.token, kind: 'attachment', name: newPath, bytes, token: step.token});
		}
		m.lastFaulted = false;
	} else if (step.op === 'card') {
		if (!beforeLocal[step.note]) throw new Error('precondition: card choice requires local note');
		const curFiles = beforeLocal;
		const doc = parseCards(curFiles[CARDS]);
		const priorRow = doc.notes[step.note] || {at: 100, pinned: false, colour: '', category: '', archived: false, order: 'a'};
		const nextRow = {
			at: step.at,
			pinned: step.pinned !== undefined ? step.pinned : priorRow.pinned,
			colour: step.colour !== undefined ? step.colour : priorRow.colour,
			category: priorRow.category ?? '',
			archived: priorRow.archived ?? false,
			order: priorRow.order || 'a',
		};
		doc.notes[step.note] = nextRow;
		let savedCards = false;
		try {
			await rep.save(CARDS, encodeCards(doc));
			savedCards = Boolean((await rep.files())[CARDS]);
		} catch {}
		if (savedCards) {
			let nid = cardState.byReplica[r][step.note];
			if (!nid) {
				nid = Object.entries(cardState.canonicalName).find(([, nm]) => nm === step.note)?.[0] || ('nid:' + step.note + ':' + (++cardState.seq));
				cardState.byReplica[r][step.note] = nid;
				cardState.canonicalName[nid] = step.note;
			}
			for (const field of ['pinned', 'colour']) {
				if (step[field] === undefined) continue;
				for (const ch of cardState.choices) {
					if (ch.nid === nid && ch.field === field && (ch.r === r || ch.seenBy.includes(r))) {
						ch.superseded = true;
					}
				}
				cardState.choices.push({
					id: `card:${stepIndex}:${field}`,
					nid,
					field,
					value: step[field],
					at: step.at,
					r,
					syncedOrder: 0,
					seenBy: [r],
					superseded: false,
				});
			}
		}
		m.lastFaulted = false;
	} else if (step.op === 'restart') {
		await rep.restart();
	} else if (step.op === 'crashDisk') {
		d.ctl.failWriteAt = step.nth;
		d.ctl.failPhase = step.phase || 'before';
		if (step.during === 'save') {
			const bytes = stepBytes(step);
			const prev = beforeLocal[step.name];
			const seenIds = prev ? tokensInBytes(prev, versions) : [];
			const err = await catchExpected(() => rep.save(step.name, bytes));
			d.ctl.failWriteAt = 0;
			await rep.restart();
			const afterCrash = await rep.files();
			if (!err || (afterCrash[step.name] && bytesEqual(afterCrash[step.name], bytes))) {
				for (const oldId of seenIds) superseded.add(oldId);
				versions.push({id: step.token, kind: step.kind || 'markdown', name: step.name, bytes, token: step.token});
			}
		} else {
			await catchExpected(() => rep.sync());
			d.ctl.failWriteAt = 0;
			await rep.restart();
			const currentStore = world.storeFiles();
			const currentLocal = await rep.files();
			if (!hasUnverifiedWrite(v.ctl) && sameFileMap(currentLocal, currentStore)) m.knownStore = currentStore;
			else if (!sameFileMap(currentLocal, currentStore)) m.knownStore = null;
		}
		m.lastFaulted = true;
	} else if (step.op === 'changePlace') {
		if (!m.hasSynced || !Object.keys(beforeLocal).some(k => k !== CARDS)) {
			throw new Error('precondition: changePlace requires a synced replica with local files');
		}
		v.ctl.place = step.place;
		if (step.restartOnly) {
			await rep.restart();
		} else {
			if (step.diskFault) {
				d.ctl.failWriteAt = 1;
				d.ctl.failPhase = 'before';
			}
			await catchExpected(() => rep.sync());
			d.ctl.failWriteAt = 0;
			if (step.diskFault) await rep.restart();
		}
		const afterPlaceLocal = await rep.files();
		const stAfter = rep.status();
		const foreignStoreFiles = {};
		for (const [k, row] of world.foreignRows) foreignStoreFiles[k] = row.bytes;
		if (v.ctl.foreignWrites > 0 || !sameFileMap(beforeLocal, afterPlaceLocal)) {
			v.ctl.place = 'place-main';
			return failViolation(
				'changed_place_writes_nothing',
				'changed_place_writes_nothing',
				PLAN_RULES.changed_place,
				v.ctl.foreignWrites > 0
					? `wrote ${v.ctl.foreignWrites} mutation(s) to changed place ${step.place}`
					: `modified local files when connected to changed place ${step.place}`,
				stepIndex,
				fullTrace,
			);
		}
		if (stAfter?.state === 'synced' && !sameFileMap(afterPlaceLocal, foreignStoreFiles)) {
			v.ctl.place = 'place-main';
			return failViolation(
				step.restartOnly || step.diskFault ? 'no_false_synced' : 'changed_place_writes_nothing',
				step.restartOnly || step.diskFault ? 'no_false_synced' : 'changed_place_writes_nothing',
				step.restartOnly || step.diskFault ? PLAN_RULES.no_false_synced : PLAN_RULES.changed_place,
				`r${r}.status().state is "synced" while connected to changed place ${step.place} where local files do not exist`,
				stepIndex,
				fullTrace,
			);
		}
		v.ctl.place = 'place-main';
		if (step.restartOnly || step.diskFault) await rep.restart();
	} else if (step.op === 'replyAfterRestart') {
		v.ctl.deferWriteAt = step.nth;
		await catchExpected(() => rep.sync());
		v.ctl.deferWriteAt = 0;
		if (!v.ctl.capturedDeferred) throw new Error('precondition: replyAfterRestart requires a store write attempt');
		deferredOps[r] = v.ctl.capturedDeferred;
		await rep.restart();
		m.lastFaulted = true;
	} else if (step.op === 'deliverReply') {
		const pending = deferredOps[r];
		if (!pending) throw new Error('precondition: deliverReply requires a deferred operation');
		deferredOps[r] = null;
		const outcome = world.executeDeferredWrite(pending);
		if (outcome.mutated) v.ctl.mutations.push(outcome.mutated);
		if (outcome.receipt) v.ctl.inbox.push(outcome.receipt);
		const err = await catchExpected(() => rep.sync());
		const afterStatus = rep.status();
		if (!err && afterStatus?.state !== 'attention') {
			m.hasSynced = true;
			m.pendingInterruptedRename &&= afterStatus?.state !== 'synced';
			m.lastFaulted = false;
			const currentStore = world.storeFiles();
			const currentLocal = await rep.files();
			m.knownStore = sameFileMap(currentLocal, currentStore) ? currentStore : null;
			for (const [tName, tItem] of Object.entries(trash[r])) {
				if (!currentStore[tName] && !currentLocal[tName]) tItem.trashSynced = true;
			}
		} else {
			m.lastFaulted = true;
		}
	} else if (step.op === 'sync' || step.op === 'refuse' || step.op === 'lostReply' || step.op === 'crashStore') {
		if (step.op === 'refuse') v.ctl.refuse = 'permission_revoked';
		if (step.op === 'crashStore') v.ctl.crashCallAt = step.nth;
		if (step.op === 'lostReply') {
			v.ctl.lostWriteAt = step.nth;
			v.ctl.lostWriteExternalDelete = Boolean(step.externalDelete);
		}

		const err = await catchExpected(() => rep.sync());
		if (step.op === 'crashStore' || (step.op === 'lostReply' && step.restart)) {
			await rep.restart();
		}
		const afterSyncStatus = rep.status();
		const syncFaulted = Boolean(err) || step.op !== 'sync' || (
			afterSyncStatus?.state === 'attention' &&
			afterSyncStatus.attention?.some(a => ['offline', 'network', 'timeout', 'interrupted', 'permission_revoked', 'storage'].includes(a.reason))
		);
		if (!syncFaulted) {
			m.hasSynced = true;
			if (afterSyncStatus?.state === 'synced') m.pendingInterruptedRename = false;
			m.lastFaulted = false;
			const currentStore = world.storeFiles();
			const currentLocal = await rep.files();
			m.knownStore = sameFileMap(currentLocal, currentStore) ? currentStore : null;

			for (const [oldName, nid] of Object.entries({...cardState.byReplica[r]})) {
				if (!currentLocal[oldName]) {
					const newName = cardState.canonicalName[nid];
					if (newName && currentLocal[newName]) {
						cardState.byReplica[r][newName] = nid;
						delete cardState.byReplica[r][oldName];
					}
				}
			}
			for (const n of Object.keys(currentLocal)) {
				if (n.endsWith('.md') && !cardState.byReplica[r][n]) {
					const peerNid = cardState.byReplica.find(mMap => mMap[n])?.[n] || Object.entries(cardState.canonicalName).find(([, nm]) => nm === n)?.[0];
					if (peerNid) cardState.byReplica[r][n] = peerNid;
				}
			}
			if (currentStore[CARDS] && sameFileMap(currentLocal, currentStore)) {
				for (const ch of cardState.choices) {
					if (ch.r === r && ch.syncedOrder === 0) ch.syncedOrder = ++cardState.syncSeq;
					if (ch.syncedOrder > 0 && !ch.seenBy.includes(r)) ch.seenBy.push(r);
				}
			}
			for (const [mPath, info] of deletedMedia.entries()) {
				if (info.by === r && !currentStore[mPath] && !currentLocal[mPath]) {
					info.erasedFromStore = true;
				}
			}
			for (const [tName, tItem] of Object.entries(trash[r])) {
				if (!currentStore[tName] && !currentLocal[tName]) tItem.trashSynced = true;
			}
		} else {
			m.lastFaulted = true;
			const currentStore = world.storeFiles();
			const currentLocal = await rep.files();
			if (!hasUnverifiedWrite(v.ctl) && sameFileMap(currentLocal, currentStore) && v.ctl.calls > 0 && !v.ctl.refuse) {
				m.knownStore = currentStore;
			} else if (m.knownStore && !sameFileMap(currentLocal, m.knownStore)) {
				m.knownStore = null;
			}
		}
	} else {
		return {ok: false, key: 'unsupported_action', invariant: 'unsupported_action',
			detail: `unsupported action: ${String(step.op)}`, stepIndex, trace: fullTrace};
	}

	localFilesCache[r] = await rep.files();
	statusCache[r] = rep.status();
	const lastCounts = {
		storeCalls: v.ctl.calls,
		storeWrites: v.ctl.writes,
		storeWriteAttempts: v.ctl.writeAttempts,
		diskWrites: d.ctl.writes,
		putIndices: d.ctl.putIndices.slice(),
	};

	if (!checkInvariants) return {ok: true, lastCounts};

	if (v.ctl.unconditional.length > 0) {
		return failViolation(
			'no_unconditional_mutation',
			'no_silent_overwrite',
			PLAN_RULES.no_silent_overwrite,
			`unconditional store mutation: ${v.ctl.unconditional[0]}`,
			stepIndex,
			fullTrace,
		);
	}

	const currentStore = world.storeFiles();

	for (const mut of v.ctl.mutations) {
		if (mut.place !== 'place-main') continue;
		if (mut.path === CARDS) continue;
		if (mut.op === 'put' && mut.beforeBytes && !bytesEqual(mut.beforeBytes, mut.afterBytes)) {
			const priorIds = tokensInBytes(mut.beforeBytes, versions).filter(id => !superseded.has(id) && !(removed.get(id)?.size > 0));
			for (const id of priorIds) {
				const ver = versions.find(x => x.id === id);
				if (ver && !versionPresentInFiles(ver, [currentStore, localFilesCache[r]])) {
					return failViolation(
						'no_silent_overwrite',
						'no_silent_overwrite',
						PLAN_RULES.no_silent_overwrite,
						`store put on ${mut.path} overwrote active version ${ver.id} without preserving it`,
						stepIndex,
						fullTrace,
					);
				}
			}
		}
	}
	if (['sync', 'refuse', 'lostReply', 'crashStore', 'deliverReply'].includes(step.op)) {
		for (const [fname, fbytes] of Object.entries(beforeLocal)) {
			if (fname === CARDS) continue;
			if (!localFilesCache[r][fname] && !currentStore[fname]) continue;
			const priorIds = tokensInBytes(fbytes, versions).filter(id => !superseded.has(id) && !(removed.get(id)?.size > 0));
			for (const id of priorIds) {
				const ver = versions.find(x => x.id === id);
				if (ver && !versionPresentInFiles(ver, [localFilesCache[r], currentStore])) {
					return failViolation(
						'no_silent_overwrite',
						'no_silent_overwrite',
						PLAN_RULES.no_silent_overwrite,
						`sync on r${r} overwrote local ${fname} (${ver.id}) without keeping a copy`,
						stepIndex,
						fullTrace,
					);
				}
			}
		}
	}
	for (const fmap of [...localFilesCache, currentStore]) {
		for (const [fname, fbytes] of Object.entries(fmap)) {
			if (fname !== CARDS && fname.endsWith('.json') && td.decode(fbytes).includes('<!-- note-conflict:')) {
				return failViolation(
					'no_silent_overwrite',
					'no_silent_overwrite',
					PLAN_RULES.no_silent_overwrite,
					`wrote Markdown conflict markup into code file ${fname}`,
					stepIndex,
					fullTrace,
				);
			}
		}
	}

	for (const [mPath, info] of deletedMedia.entries()) {
		if (!info.erasedFromStore) continue;
		if (anyNoteLinksMedia(mPath, [...localFilesCache, currentStore])) continue;
		const backOnDeleter = localFilesCache[info.by]?.[mPath] && hexHash(localFilesCache[info.by][mPath]) === info.hash;
		const backOnStore = currentStore[mPath] && hexHash(currentStore[mPath]) === info.hash;
		if (backOnDeleter && backOnStore && statusCache[info.by]?.state === 'synced') {
			return failViolation(
				'deleted_media_resurrected',
				'no_silent_overwrite',
				PLAN_RULES.no_silent_overwrite,
				`deleted unlinked attachment ${mPath} was re-uploaded by a peer and resurrected on r${info.by}`,
				stepIndex,
				fullTrace,
			);
		}
	}

	const activeIndices = [];
	for (let i = 0; i < count; i++) {
		if (meta[i].hasSynced || Object.keys(localFilesCache[i]).length > 0) activeIndices.push(i);
	}
	if (activeIndices.length >= 2 && activeIndices.every(i => statusCache[i]?.state === 'synced' && sameFileMap(localFilesCache[i], currentStore)) && currentStore[CARDS]) {
		const storeCards = parseCards(currentStore[CARDS]);
		const byGroup = new Map();
		for (const ch of cardState.choices) {
			if (ch.superseded) continue;
			const gk = `${ch.nid}::${ch.field}`;
			if (!byGroup.has(gk)) byGroup.set(gk, []);
			byGroup.get(gk).push(ch);
		}
		for (const [, group] of byGroup.entries()) {
			const nid = group[0].nid, field = group[0].field;
			const liveNoteName = Object.keys(currentStore).find(n => n.endsWith('.md') && (
				n === cardState.canonicalName[nid] ||
				activeIndices.some(i => cardState.byReplica[i][n] === nid)
			));
			if (!liveNoteName) continue;
			const actualVal = storeCards.notes?.[liveNoteName]?.[field];
			if (group.length === 1) {
				const expected = group[0].value;
				if (actualVal !== expected) {
					return failViolation(
						'card_choice_overwritten',
						'no_silent_overwrite',
						PLAN_RULES.card_choices,
						`card choice ${field}=${JSON.stringify(expected)} on ${liveNoteName} was silently overwritten with ${JSON.stringify(actualVal)}`,
						stepIndex,
						fullTrace,
					);
				}
			} else {
				const sortedByAt = [...group].sort((a, b) => b.at - a.at);
				const sortedBySync = [...group].sort((a, b) => b.syncedOrder - a.syncedOrder);
				if (
					sortedByAt[0].id === sortedBySync[0].id &&
					sortedByAt[0].at > sortedByAt[1].at &&
					sortedBySync[0].syncedOrder > sortedBySync[1].syncedOrder &&
					sortedBySync.every(c => c.syncedOrder > 0)
				) {
					const expected = sortedByAt[0].value;
					if (actualVal !== expected) {
						const vKey = count >= 3 && fullTrace.some(s => s.r === 2) ? 'card_choice_3replica' : 'card_choice_overwritten';
						return failViolation(
							vKey,
							'no_silent_overwrite',
							PLAN_RULES.card_choices,
							`newer card choice ${field}=${JSON.stringify(expected)} (at=${sortedByAt[0].at}, synced last) on ${liveNoteName} was overwritten by stale ${JSON.stringify(actualVal)}`,
							stepIndex,
							fullTrace,
						);
					}
				}
			}
		}
	}

	for (const ver of versions) {
		if (superseded.has(ver.id) || (removed.get(ver.id)?.size > 0)) continue;
		if (!versionPresentInFiles(ver, [...localFilesCache, currentStore])) {
			const usedDelayedReply = fullTrace.some(s => s.op === 'deliverReply') && fullTrace.findLastIndex(s => s.op === 'deliverReply') > fullTrace.findLastIndex(s => s.op === 'restore');
			const usedRename = !usedDelayedReply && fullTrace.some(s => s.op === 'rename');
			const usedRestore = !usedDelayedReply && !usedRename && fullTrace.some(s => s.op === 'restore');
			const lossKey = usedDelayedReply
				? 'no_lost_bytes_reply_after_restart'
				: usedRename
					? 'no_lost_bytes_rename'
					: usedRestore
						? 'no_lost_bytes_trash_restore'
						: 'no_lost_bytes';
			return failViolation(
				lossKey,
				'no_lost_bytes',
				usedDelayedReply ? PLAN_RULES.reply_after_restart : PLAN_RULES.no_lost_bytes,
				`saved version ${ver.id} (${ver.name}) missing from all replicas and store`,
				stepIndex,
				fullTrace,
			);
		}
	}

	for (let i = 0; i < count; i++) {
		const st = statusCache[i];
		if (st?.state === 'synced') {
			if (!meta[i].knownStore || !sameFileMap(localFilesCache[i], meta[i].knownStore)) {
				return failViolation(
					'no_false_synced',
					'no_false_synced',
					PLAN_RULES.no_false_synced,
					`r${i}.status().state is "synced" while r${i} saved bytes differ from verified store bytes`,
					stepIndex,
					fullTrace,
				);
			}
		}
	}

	const interruptedStorePair = (left, right, bytes) => {
		const pair = (a, b) => left === a && right === b || left === b && right === a;
		const hash = createHash('sha256').update(bytes).digest('hex');
		return replicas.some((rep, i) => {
			const status = statusCache[i], journal = rep.snapshot?.();
			if (!journal || !status || status.state === 'synced') return false;
			if (meta[i].pendingInterruptedRename && journal.moves?.some(move => pair(move.from, move.to) &&
				(journal.base?.[move.from]?.hash === hash || journal.pending?.[move.to]?.kind === 'put' && journal.pending[move.to].hash === hash ||
					journal.pending?.[move.from]?.kind === 'remove' && journal.pending[move.from].hash === hash))) return true;
			if (status.state !== 'attention') return false;
			for (const [key, target] of Object.entries(journal.copies || {})) {
				const name = key.slice(0, -65), local = journal.files?.[name], base = journal.base?.[name];
				if (key !== name + ':' + hash || !pair(name, target) || name === '.rapier-cards.json' || /\.md$/i.test(name) || /^(attachments|audio)\//.test(name) ||
					!base || !local || local === hash || base.hash === local || base.hash === hash || journal.files?.[target] !== hash) continue;
				if (!status.attention?.some(row => row.reason === 'interrupted' && (row.name === name || row.name === target))) continue;
				const copy = journal.pending?.[target], replacement = journal.pending?.[name];
				if (copy?.kind === 'put' && copy.hash === hash && copy.ifAbsent === true && copy.attempted === true ||
					journal.base?.[target]?.hash === hash && replacement?.kind === 'put' && replacement.hash === local && typeof replacement.ifRev === 'string') return true;
			}
			return false;
		});
	};

	{
		const storeEntries = Object.entries(currentStore);
		for (let a = 0; a < storeEntries.length; a++) {
			for (let b = a + 1; b < storeEntries.length; b++) {
				if (bytesEqual(storeEntries[a][1], storeEntries[b][1]) &&
					!interruptedStorePair(storeEntries[a][0], storeEntries[b][0], storeEntries[a][1])) {
					return {
						ok: false,
						key: 'no_double_publish',
						invariant: 'no_double_publish',
						detail: `same bytes published in store under "${storeEntries[a][0]}" and "${storeEntries[b][0]}"`,
						stepIndex,
						trace: fullTrace,
					};
				}
			}
		}
		for (let i = 0; i < count; i++) {
			const entries = Object.entries(localFilesCache[i]);
			for (let a = 0; a < entries.length; a++) {
				for (let b = a + 1; b < entries.length; b++) {
					if (bytesEqual(entries[a][1], entries[b][1])) {
						return {
							ok: false,
							key: 'no_double_publish',
							invariant: 'no_double_publish',
							detail: `same bytes kept in r${i} under "${entries[a][0]}" and "${entries[b][0]}"`,
							stepIndex,
							trace: fullTrace,
						};
					}
				}
			}
		}
	}

	const hasDeferred = deferredOps.some(Boolean);
	const touchedReplicas = localFilesCache.filter(f => Object.keys(f).length > 0).length;
	const runConv = !hasDeferred && checkConvergenceNow && (
		((touchedReplicas >= 1 || fullTrace.some(x => x.op === 'rename')) && ['sync', 'deliverReply', 'attach', 'replacePic', 'rename', 'trash', 'delete'].includes(step.op)) ||
		(step.op === 'crashDisk' && step.during === 'sync') ||
		!convergenceCache
	);
	if (runConv) {
		if (convergenceCache && convergenceCache.size > 50000) convergenceCache.clear();
		const diskMaps = disks.map(dk => dk.state);
		const needsExactDisk = step.op === 'crashDisk' || fullTrace.some(s => ['crashStore', 'replyAfterRestart', 'deliverReply', 'rename'].includes(s.op));
		const key = needsExactDisk ? durableDigest(world, disks) : stateFingerprint(world.mainRows, localFilesCache, meta, deferredOps, trash, diskMaps);
		let cached = convergenceCache?.get(key);
		if (cached === undefined) {
			const simInboxes = views.map(vw => vw.ctl.inbox);
			const simWorld = createWorldStore(world.mainRows, world.getRevCounter(), simInboxes);
			const simDisks = disks.map(dk => createDisk(dk.state));
			const simViews = Array.from({length: count}, (_, idx) => simWorld.makeView(idx));
			let simClock = Date.UTC(2026, 11, 2, 14, 0, 0);
			const simReplicas = [];
			for (let i = 0; i < count; i++) {
				simReplicas.push(await replicaFactory({disk: simDisks[i].disk, store: simViews[i].store, now: () => ++simClock}));
			}
			let simErr = null;
			for (let pass = 0; pass < 3 && !simErr; pass++) {
				for (let i = 0; i < count; i++) {
					try { await simReplicas[i].sync(); }
					catch (err) { simErr = err; break; }
				}
			}
			if (simErr) {
				cached = `quiet connected sync threw ${simErr.code || simErr.message}`;
			} else {
				const finalStore = simWorld.storeFiles();
				const finalFiles = [];
				const finalStatuses = [];
				for (let i = 0; i < count; i++) {
					finalFiles.push(await simReplicas[i].files());
					finalStatuses.push(simReplicas[i].status());
				}
				cached = '';
				const anyAttention = finalStatuses.some(s => s?.state === 'attention');
				if (anyAttention) {
					if (!isLegitimateTwoPartyAttention(fullTrace, finalStatuses, finalStore, finalFiles)) {
						const badIdx = finalStatuses.findIndex(s => s?.state === 'attention');
						const allReasons = finalStatuses
							.flatMap((s, idx) => s?.state === 'attention' ? s.attention.map(a => `r${idx}:${a.name || '<root>'}:${a.reason}`) : [])
							.join(',');
						cached = `after quiet passes r${badIdx} remained wedged in attention (${allReasons}) instead of converging`;
					}
				} else {
					for (let i = 1; i < count; i++) {
						if (!sameFileMap(finalFiles[0], finalFiles[i])) {
							cached = `after quiet passes r0 (${Object.keys(finalFiles[0]).join(',')}) != r${i} (${Object.keys(finalFiles[i]).join(',')})`;
							break;
						}
					}
					if (!cached && !sameFileMap(finalFiles[0], finalStore)) {
						cached = `after quiet passes replicas (${Object.keys(finalFiles[0]).join(',')}) != store (${Object.keys(finalStore).join(',')})`;
					}
				}
			}
			convergenceCache?.set(key, cached);
		}
		if (cached) {
			const cKey = (cached.includes(':receipt') || fullTrace.some(s => s.op === 'deliverReply'))
				? 'convergence_reply_after_restart'
				: cached.includes('attachments/')
					? 'convergence_media'
					: fullTrace.some(s => s.op === 'rename')
						? 'convergence_rename'
						: fullTrace.some(s => s.op === 'restore' || s.op === 'trash')
							? 'convergence_trash_restore'
							: 'convergence';
			const cRule = cKey === 'convergence_reply_after_restart'
				? PLAN_RULES.reply_after_restart
				: cKey === 'convergence_media'
					? PLAN_RULES.media_convergence
					: PLAN_RULES.convergence;
			return failViolation(
				cKey,
				'convergence',
				cRule,
				cached,
				stepIndex,
				fullTrace,
			);
		}
	}

	return {ok: true, lastCounts};
}

function emptyCardState(count) {
	return {
		seq: 0,
		syncSeq: 0,
		byReplica: Array.from({length: count}, () => ({})),
		canonicalName: {},
		choices: [],
	};
}

export async function replayTrace(trace, replicaFactory, {replicaCount = 2} = {}) {
	const count = Math.max(replicaCount, ...trace.map(s => (s.r ?? 0) + 1));
	const world = createWorldStore();
	const disks = Array.from({length: count}, () => createDisk());
	const views = Array.from({length: count}, (_, idx) => world.makeView(idx));
	let clock = Date.UTC(2026, 11, 2, 13, 0, 0);
	const now = () => ++clock;
	const replicas = Array(count).fill(null);
	for (let i = 0; i < count; i++) {
		replicas[i] = await replicaFactory({disk: disks[i].disk, store: views[i].store, now});
	}
	const versions = [];
	const superseded = new Set();
	const removed = new Map();
	const trash = Array.from({length: count}, () => ({}));
	const deletedMedia = new Map();
	const cardState = emptyCardState(count);
	const deferredOps = Array(count).fill(null);
	const meta = Array.from({length: count}, () => ({
		hasSynced: false,
		knownStore: null,
		pendingInterruptedRename: false,
		lastFaulted: false,
	}));
	const localFilesCache = Array.from({length: count}, () => ({}));
	const statusCache = replicas.map(r => r.status());

	for (let idx = 0; idx < trace.length; idx++) {
		const isLast = idx === trace.length - 1;
		const res = await executeOneStep({
			step: trace[idx],
			stepIndex: idx,
			tracePrefix: trace.slice(0, idx),
			count,
			world,
			disks,
			views,
			replicas,
			replicaFactory,
			now,
			versions,
			superseded,
			removed,
			trash,
			deletedMedia,
			cardState,
			deferredOps,
			meta,
			localFilesCache,
			statusCache,
			checkInvariants: isLast,
			checkConvergenceNow: isLast,
			convergenceCache: null,
		});
		if (!res.ok) return res;
	}
	return {ok: true, world, disks, replicas, meta, localFilesCache};
}

export async function minimizeTrace(trace, targetKey, replicaFactory, {replicaCount = 2} = {}) {
	let best = JSON.parse(JSON.stringify(trace));
	let improved = true;
	while (improved && best.length > 1) {
		improved = false;
		for (let i = 0; i < best.length; i++) {
			const candidate = best.slice(0, i).concat(best.slice(i + 1));
			try {
				const check = await replayTrace(candidate, replicaFactory, {replicaCount});
				if (!check.ok && (check.key === targetKey || check.invariant === targetKey)) {
					best = check.trace;
					improved = true;
					break;
				}
			} catch {}
		}
	}
	return best;
}

function stateFingerprint(mainRows, localFileMaps, meta, deferredOps, trash = [], diskMaps = []) {
	const canon = new Map();
	const sym = raw => {
		if (!canon.has(raw)) canon.set(raw, 'c' + canon.size);
		return canon.get(raw);
	};
	const storeEntries = [...mainRows.entries()].sort(([a], [b]) => a.localeCompare(b));
	const storePart = storeEntries.map(([k, v]) => `${k}:${sym(hexHash(v.bytes))}`).join('|');
	const rawRepSigs = localFileMaps.map((files, i) => {
		const entries = Object.entries(files).sort(([a], [b]) => a.localeCompare(b));
		const defTag = deferredOps[i] ? `d:${deferredOps[i].kind}:${deferredOps[i].path}` : '';
		const trashTag = trash[i] ? Object.keys(trash[i]).sort().join(',') : '';
		const jTag = journalSig(diskMaps[i]);
		return {
			flags: `${meta[i].hasSynced ? 1 : 0},${meta[i].knownStore ? 1 : 0},${meta[i].pendingInterruptedRename ? 1 : 0},${defTag},${trashTag},${jTag}`,
			shape: entries.map(([k]) => k).join(','),
			entries,
		};
	});
	rawRepSigs.sort((a, b) => (a.flags + a.shape).localeCompare(b.flags + b.shape));
	const repPart = rawRepSigs.map(r => `[${r.flags}:${r.entries.map(([k, b]) => `${k}=${sym(hexHash(b))}`).join(',')}]`).join('~');
	return storePart + '//' + repPart;
}

function nextPayload(name, tokId, existingBytes) {
	const token = `[v${tokId}]`;
	if (name.endsWith('.json')) {
		return {text: `{"setting":"${token}"}\n`, token, kind: 'code'};
	}
	if (!existingBytes) {
		const style = tokId % 3;
		const text = style === 0
			? `# Heading ${token}\n\nParagraph base\n`
			: style === 1
				? `Line one ${token}\r\n`
				: `First paragraph ${token}\n\nSecond paragraph\n`;
		return {text, token, kind: 'markdown'};
	}
	const cur = td.decode(existingBytes);
	if (cur.includes('\n\n')) {
		const parts = cur.split('\n\n');
		if (tokId % 2 === 0) parts[parts.length - 1] = `Updated tail ${token}\n`;
		else parts[0] = `# Edited ${token}`;
		return {text: parts.join('\n\n'), token, kind: 'markdown'};
	}
	return {text: `Edited ${token}\n`, token, kind: 'markdown'};
}

function cloneSnap(node) {
	return {
		worldRows: cloneMap(node.worldRows),
		revCounter: node.revCounter,
		inboxes: structuredClone(node.inboxes),
		diskStates: node.diskStates.map(cloneMap),
		versions: node.versions.map(v => ({...v, bytes: v.bytes.slice()})),
		superseded: new Set(node.superseded),
		removed: new Map([...node.removed.entries()].map(([k, set]) => [k, new Set(set)])),
		trash: node.trash.map(tMap => {
			const out = {};
			for (const [k, v] of Object.entries(tMap)) out[k] = {...v, bytes: v.bytes.slice(), ids: [...v.ids], cardRow: structuredClone(v.cardRow)};
			return out;
		}),
		deletedMedia: new Map([...node.deletedMedia.entries()].map(([k, v]) => [k, {...v}])),
		cardState: structuredClone(node.cardState),
		deferredOps: node.deferredOps.map(op => op ? {...op, bytes: op.bytes ? op.bytes.slice() : null, condition: {...op.condition}} : null),
		meta: node.meta.map(m => ({...m, knownStore: cloneFileMap(m.knownStore)})),
		localFiles: node.localFiles.map(cloneFileMap),
		statusCache: structuredClone(node.statusCache),
		clock: node.clock,
		cardClock: node.cardClock,
	};
}

export async function runModelCheck(replicaFactory, {
	seed = 0x5eed130,
	budget = 25000,
	maxDepth = 12,
	replicaCounts = [2, 3],
	maxMs = 120000,
	stopOnFirst = false,
} = {}) {
	const started = wallMs();
	const rand = prng(seed);
	const violations = new Map();
	const convergenceCache = new Map();
	let explored = 0;
	let tokenSeq = 0;

	async function recordIfViolation(res, replicaCount, activeReplica) {
		if (res.ok) return false;
		const vKey = res.key || res.invariant;
		const existing = violations.get(vKey);
		if (existing && res.trace.length >= existing.trace.length) return true;
		const cleanCopy = JSON.parse(JSON.stringify(res.trace));
		let verify = await replayTrace(cleanCopy, replicaFactory, {replicaCount});
		let candidateTrace = cleanCopy;
		if (verify.ok && activeReplica !== undefined) {
			const withRestart = [...cleanCopy, {op: 'restart', r: activeReplica}];
			if (!existing || withRestart.length < existing.trace.length) {
				verify = await replayTrace(withRestart, replicaFactory, {replicaCount});
				candidateTrace = withRestart;
			}
		}
		if (!verify.ok && (verify.key === vKey || verify.invariant === res.invariant)) {
			const shrunk = await minimizeTrace(verify.trace || candidateTrace, vKey, replicaFactory, {replicaCount});
			const finalVerify = await replayTrace(shrunk, replicaFactory, {replicaCount});
			if (!finalVerify.ok) {
				const storeKey = finalVerify.key || vKey;
				const prev = violations.get(storeKey);
				const minReps = Math.max(2, ...finalVerify.trace.map(s => (s.r ?? 0) + 1));
				if (!prev || finalVerify.trace.length < prev.trace.length) {
					violations.set(storeKey, {
						key: storeKey,
						invariant: finalVerify.invariant,
						rule: finalVerify.rule,
						detail: finalVerify.detail,
						replicaCount: minReps,
						depth: finalVerify.trace.length,
						trace: finalVerify.trace,
					});
				}
			}
		}
		return true;
	}

	async function tryStepFromNode(node, step, replicaCount) {
		const snap = cloneSnap(node);
		const world = createWorldStore(snap.worldRows, snap.revCounter, snap.inboxes);
		const disks = snap.diskStates.map(s => createDisk(s));
		const views = Array.from({length: replicaCount}, (_, idx) => world.makeView(idx));
		let clock = snap.clock;
		const replicas = Array(replicaCount).fill(null);
		const res = await executeOneStep({
			step,
			stepIndex: node.trace.length,
			tracePrefix: node.trace,
			count: replicaCount,
			world,
			disks,
			views,
			replicas,
			replicaFactory,
			now: () => ++clock,
			versions: snap.versions,
			superseded: snap.superseded,
			removed: snap.removed,
			trash: snap.trash,
			deletedMedia: snap.deletedMedia,
			cardState: snap.cardState,
			deferredOps: snap.deferredOps,
			meta: snap.meta,
			localFilesCache: snap.localFiles,
			statusCache: snap.statusCache,
			checkInvariants: true,
			checkConvergenceNow: node.trace.length + 1 <= 7,
			convergenceCache,
		});
		const nextInboxes = views.map(vw => structuredClone(vw.ctl.inbox));
		return {res, world, disks, snap, clock, nextInboxes};
	}

	function makeInitialNode(replicaCount) {
		return {
			trace: [],
			maxReplicaUsed: -1,
			worldRows: new Map(),
			revCounter: 0,
			inboxes: Array.from({length: replicaCount}, () => []),
			diskStates: Array.from({length: replicaCount}, () => new Map()),
			versions: [],
			superseded: new Set(),
			removed: new Map(),
			trash: Array.from({length: replicaCount}, () => ({})),
			deletedMedia: new Map(),
			cardState: emptyCardState(replicaCount),
			deferredOps: Array(replicaCount).fill(null),
			meta: Array.from({length: replicaCount}, () => ({
				hasSynced: false,
				knownStore: null,
				pendingInterruptedRename: false,
				lastFaulted: false,
			})),
			localFiles: Array.from({length: replicaCount}, () => ({})),
			statusCache: Array.from({length: replicaCount}, () => ({state: 'saved', attention: []})),
			clock: Date.UTC(2026, 11, 2, 13, 0, 0),
			cardClock: 100,
		};
	}

	function nextNodeFromRun(node, step, runRes) {
		const nextCardClock = step.op === 'card' ? Math.max(node.cardClock, step.at) : node.cardClock;
		return {
			trace: [...node.trace, step],
			maxReplicaUsed: Math.max(node.maxReplicaUsed, step.r),
			worldRows: runRes.world.mainRows,
			revCounter: runRes.world.getRevCounter(),
			inboxes: runRes.nextInboxes,
			diskStates: runRes.disks.map(dk => dk.state),
			versions: runRes.snap.versions,
			superseded: runRes.snap.superseded,
			removed: runRes.snap.removed,
			trash: runRes.snap.trash,
			deletedMedia: runRes.snap.deletedMedia,
			cardState: runRes.snap.cardState,
			deferredOps: runRes.snap.deferredOps,
			meta: runRes.snap.meta,
			localFiles: runRes.snap.localFiles,
			statusCache: runRes.snap.statusCache,
			clock: runRes.clock,
			cardClock: nextCardClock,
		};
	}

	function candidateStepsForNode(node, replicaCount, {swarmMode = false, focus = 'all'} = {}) {
		const curStore = {};
		for (const [k, v] of node.worldRows) curStore[k] = v.bytes;
		const maxR = swarmMode ? replicaCount - 1 : Math.min(replicaCount - 1, node.maxReplicaUsed + 1);
		const candidates = [];

		for (let r = 0; r <= maxR; r++) {
			const rFiles = node.localFiles[r];
			const rNames = Object.keys(rFiles).filter(n => n !== CARDS);
			const mdNotes = rNames.filter(n => n.endsWith('.md'));
			const trashedNames = Object.keys(node.trash[r]);
			const differsFromStore = !sameFileMap(rFiles, curStore);
			const lastStep = node.trace.at(-1);
			const justSavedOnR = lastStep?.r === r && lastStep?.op === 'save';

			if (node.deferredOps[r]) {
				candidates.push({op: 'deliverReply', r});
			}

			if ((!justSavedOnR || node.meta[r].lastFaulted) && (
				focus === 'all' || focus === 'notes' || focus === 'trash' || focus === 'rename' ||
				((focus === 'media' || focus === 'media-swap') && mdNotes.length === 0) ||
				node.trace.length === 0
			)) {
				const targetNote = rFiles['B.md'] && !rFiles['A.md'] ? 'B.md' : 'A.md';
				const pNote = nextPayload(targetNote, ++tokenSeq, rFiles[targetNote]);
				candidates.push({op: 'save', r, name: targetNote, text: pNote.text, token: pNote.token, kind: 'markdown'});
			}
			if ((focus === 'all' || focus === 'code') && (node.trace.length === 0 || (node.trace.length <= 2 && !rFiles['cfg.json'] && curStore['cfg.json']))) {
				const pCfg = nextPayload('cfg.json', ++tokenSeq, rFiles['cfg.json']);
				candidates.push({op: 'save', r, name: 'cfg.json', text: pCfg.text, token: pCfg.token, kind: 'code'});
			}

			if (focus === 'all' || focus === 'rename' || (focus === 'rename-pure' && node.trace.filter(x => x.op === 'rename').length < 2) || (focus === 'cards' && replicaCount === 2 && rand(5) === 0)) {
				if (mdNotes.includes('A.md') && !rFiles['B.md']) {
					candidates.push({op: 'rename', r, from: 'A.md', to: 'B.md'});
				}
				if (mdNotes.includes('B.md') && !rFiles['A.md']) {
					candidates.push({op: 'rename', r, from: 'B.md', to: 'A.md'});
				}
			}

			if ((focus === 'all' || focus === 'trash' || focus === 'rename' || ((focus === 'trash-pure' || focus === 'reply') && !node.trace.some(x => x.op === 'restore')))) {
				for (const note of mdNotes) {
					if (!node.trash[r][note]) {
						candidates.push({op: 'trash', r, name: note});
					}
					if (focus !== 'reply' && focus !== 'trash-pure' && node.trace.length <= 5) {
						candidates.push({op: 'delete', r, name: note});
					}
				}
				for (const tName of trashedNames) {
					if (!rFiles[tName]) {
						const item = node.trash[r][tName];
						candidates.push({op: 'restore', r, name: tName, text: item.text, token: item.ids?.[0]});
					}
				}
			}

			if (focus === 'all' || focus === 'media' || focus === 'media-swap') {
				if (mdNotes.length > 0 && !rFiles['attachments/pic.png'] && !rFiles['attachments/pic2.png']) {
					const attId = ++tokenSeq;
					const hex = toHex(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, attId & 0xff, (attId >> 8) & 0xff]));
					candidates.push({op: 'attach', r, note: mdNotes[0], file: 'pic.png', hex, token: `[att${attId}]`});
				}
				if (mdNotes.length > 0 && rFiles['attachments/pic.png'] && td.decode(rFiles[mdNotes[0]]).includes('pic.png')) {
					if (focus !== 'media-swap') {
						const repId1 = ++tokenSeq;
						const hex1 = toHex(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, repId1 & 0xff, 0xaa]));
						candidates.push({op: 'replacePic', r, mode: 'same', note: mdNotes[0], file: 'pic.png', hex: hex1, token: `[att${repId1}]`});
					}
					if (!rFiles['attachments/pic2.png']) {
						const repId2 = ++tokenSeq;
						const hex2 = toHex(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, repId2 & 0xff, 0xbb]));
						candidates.push({op: 'replacePic', r, mode: 'swap', note: mdNotes[0], oldFile: 'pic.png', newFile: 'pic2.png', hex: hex2, token: `[att${repId2}]`});
					}
				}
				if (rFiles['attachments/pic.png'] && mdNotes.every(n => !td.decode(rFiles[n]).includes('pic.png'))) {
					candidates.push({op: 'delete', r, name: 'attachments/pic.png'});
				}
			}

			if ((focus === 'all' || (focus === 'cards' && !node.trace.some(s => s.r === r && s.op === 'card' && s.colour !== 'yellow'))) && mdNotes.length > 0 && !(lastStep?.r === r && lastStep?.op === 'card')) {
				const note = mdNotes[0];
				const nextAt = node.cardClock + 100;
				const curDoc = parseCards(rFiles[CARDS]);
				const curRow = curDoc.notes?.[note];
				if (!curRow) {
					if (r === 0) candidates.push({op: 'card', r, note, pinned: true, at: nextAt});
					else if (r === 1) candidates.push({op: 'card', r, note, colour: 'blue', at: nextAt});
					else candidates.push({op: 'card', r, note, colour: 'red', at: nextAt});
				} else {
					if (r === 0 && curRow.colour !== 'red') candidates.push({op: 'card', r, note, colour: 'red', at: nextAt});
					else if (r === 1 && curRow.colour !== 'blue') candidates.push({op: 'card', r, note, colour: 'blue', at: nextAt});
					else if (r >= 2 && !curRow.pinned) candidates.push({op: 'card', r, note, pinned: true, at: nextAt});
				}
			}

			if (differsFromStore || node.meta[r].lastFaulted || (node.statusCache[r]?.state === 'waiting' && (rNames.length > 0 || trashedNames.length > 0)) || (!node.meta[r].hasSynced && node.worldRows.size > 0)) {
				candidates.push({op: 'sync', r});
				if (node.trace.length <= 2 && differsFromStore && focus === 'all') {
					candidates.push({op: 'refuse', r});
				}
			}
			if (node.meta[r].hasSynced && rNames.length > 0) {
				if (!violations.has('changed_place_writes_nothing')) {
					candidates.push({op: 'changePlace', r, place: 'place-other', restartOnly: false});
				}
				if (!violations.has('no_false_synced') && node.statusCache[r]?.state === 'synced') {
					candidates.push({op: 'changePlace', r, place: 'place-other', restartOnly: true});
				}
			}
			if (node.trace.length === 1 && r === 0 && rFiles['A.md'] && focus === 'all') {
				const pCrash = nextPayload('A.md', ++tokenSeq, rFiles['A.md']);
				candidates.push({op: 'crashDisk', r, during: 'save', name: 'A.md', text: pCrash.text, token: pCrash.token, kind: 'markdown', nth: 1, phase: 'before'});
			}
		}

		return candidates;
	}

	function dynamicFaultStepsForSync(node, step, lastCounts, focus = 'all') {
		const {storeCalls, storeWrites, storeWriteAttempts, putIndices} = lastCounts;
		const dynamicFaults = [];
		if (focus === 'reply') {
			if (storeWriteAttempts >= 1 && !node.deferredOps[step.r]) {
				dynamicFaults.push({op: 'replyAfterRestart', r: step.r, nth: 1});
			}
			if (storeCalls >= 2 && node.deferredOps[step.r]) {
				dynamicFaults.push({op: 'crashStore', r: step.r, nth: storeCalls});
			}
			return dynamicFaults;
		}
		for (let w = 1; w <= Math.min(storeWrites, 2); w++) {
			dynamicFaults.push({op: 'lostReply', r: step.r, nth: w, restart: false});
			dynamicFaults.push({op: 'lostReply', r: step.r, nth: w, restart: true});
		}
		if (storeWrites >= 1 && node.trace.length <= 2) {
			dynamicFaults.push({op: 'lostReply', r: step.r, nth: 1, restart: true, externalDelete: true});
		}
		if (storeWriteAttempts >= 1 && !node.deferredOps[step.r]) {
			dynamicFaults.push({op: 'replyAfterRestart', r: step.r, nth: 1});
		}
		if (storeCalls >= 2) {
			dynamicFaults.push({op: 'crashStore', r: step.r, nth: storeCalls});
			if (storeCalls >= 3 && node.trace.length <= 4) {
				dynamicFaults.push({op: 'crashStore', r: step.r, nth: storeCalls - 1});
			}
		}
		if (putIndices.length >= 1 && node.trace.length <= 4) {
			dynamicFaults.push({op: 'crashDisk', r: step.r, during: 'sync', nth: putIndices.at(-1), phase: 'before'});
			dynamicFaults.push({op: 'crashDisk', r: step.r, during: 'sync', nth: putIndices.at(-1), phase: 'after'});
		}
		return dynamicFaults;
	}

	for (let sIdx = 0; sIdx < replicaCounts.length; sIdx++) {
		const replicaCount = replicaCounts[sIdx];
		const share = replicaCounts.length === 2 ? (sIdx === 0 ? 0.52 : 0.48) : (1 / replicaCounts.length);
		const perSweepBudget = Math.max(60, Math.floor(budget * share));
		const sweepStart = wallMs();
		const sweepAllowedMs = Math.max(1000, (started + maxMs * (replicaCounts.length === 2 ? (sIdx === 0 ? 0.52 : 1.0) : ((sIdx + 1) / replicaCounts.length))) - sweepStart);
		const sweepDeadline = sweepStart + sweepAllowedMs;

		const bfsBudget = Math.min(900, Math.max(250, Math.floor(perSweepBudget * 0.22)));
		const bfsDeadline = sweepStart + Math.min(sweepAllowedMs, Math.max(4500, Math.floor(sweepAllowedMs * 0.22)));
		const bfsMaxDepth = Math.min(maxDepth, 5);
		let sweepSteps = 0;
		const visited = new Set();
		const queue = [makeInitialNode(replicaCount)];

		while (queue.length > 0 && sweepSteps < bfsBudget && wallMs() < bfsDeadline) {
			const node = queue.shift();
			if (node.trace.length >= bfsMaxDepth) continue;

			const ordered = deterministicShuffle(candidateStepsForNode(node, replicaCount), rand);

			for (const step of ordered) {
				if (sweepSteps >= bfsBudget || wallMs() >= bfsDeadline) break;
				sweepSteps++;
				explored++;

				const runRes = await tryStepFromNode(node, step, replicaCount);
				if (await recordIfViolation(runRes.res, replicaCount, step.r)) {
					if (stopOnFirst && violations.size > 0) {
						return {seed, explored, elapsedMs: Math.round(wallMs() - started), violations: [...violations.values()]};
					}
					continue;
				}

				const nextNode = nextNodeFromRun(node, step, runRes);
				const fp = stateFingerprint(nextNode.worldRows, nextNode.localFiles, nextNode.meta, nextNode.deferredOps, nextNode.trash, nextNode.diskStates);
				if (!visited.has(fp)) {
					visited.add(fp);
					queue.push(nextNode);
				}

				if (step.op === 'sync' && nextNode.trace.length < bfsMaxDepth && node.trace.length <= 3) {
					for (const faultStep of dynamicFaultStepsForSync(node, step, runRes.res.lastCounts)) {
						if (sweepSteps >= bfsBudget || wallMs() >= bfsDeadline) break;
						sweepSteps++;
						explored++;
						const fRun = await tryStepFromNode(node, faultStep, replicaCount);
						if (await recordIfViolation(fRun.res, replicaCount, faultStep.r)) {
							if (stopOnFirst && violations.size > 0) {
								return {seed, explored, elapsedMs: Math.round(wallMs() - started), violations: [...violations.values()]};
							}
							continue;
						}
						const fNode = nextNodeFromRun(node, faultStep, fRun);
						const fFp = stateFingerprint(fNode.worldRows, fNode.localFiles, fNode.meta, fNode.deferredOps, fNode.trash, fNode.diskStates);
						if (!visited.has(fFp)) {
							visited.add(fFp);
							queue.push(fNode);
						}
					}
				}
			}
		}

		const focuses = ['trash', 'trash-pure', 'cards', 'media', 'media-swap', 'rename', 'reply', 'all'];
		let walkIdx = 0;
		const walkDepthLimit = Math.max(maxDepth, 16);
		while (sweepSteps < perSweepBudget && wallMs() < sweepDeadline) {
			const focus = focuses[walkIdx % focuses.length];
			const focusRound = Math.floor(walkIdx / focuses.length);
			walkIdx++;
			let node = makeInitialNode(replicaCount);

			const bootstrapSteps = [];
			if (!(focus === 'media' && focusRound % 2 === 1)) {
				const pSeed = nextPayload('A.md', ++tokenSeq, null);
				bootstrapSteps.push({op: 'save', r: 0, name: 'A.md', text: pSeed.text, token: pSeed.token, kind: 'markdown'});
				if (focus === 'media-swap' || (focus === 'media' && focusRound % 2 === 0)) {
					const attId = ++tokenSeq;
					const hex = toHex(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, attId & 0xff, 0x11]));
					bootstrapSteps.push({op: 'attach', r: 0, note: 'A.md', file: 'pic.png', hex, token: `[att${attId}]`});
				}
				if (focus === 'cards' && focusRound % 2 === 1) {
					bootstrapSteps.push({op: 'card', r: 0, note: 'A.md', colour: 'yellow', at: node.cardClock + 100});
				}
				for (let r = 0; r < replicaCount; r++) bootstrapSteps.push({op: 'sync', r});
			}

			let abortedWalk = false;
			for (const bStep of bootstrapSteps) {
				if (sweepSteps >= perSweepBudget || wallMs() >= sweepDeadline) { abortedWalk = true; break; }
				sweepSteps++;
				explored++;
				const bRun = await tryStepFromNode(node, bStep, replicaCount);
				if (await recordIfViolation(bRun.res, replicaCount, bStep.r)) {
					if (stopOnFirst && violations.size > 0) {
						return {seed, explored, elapsedMs: Math.round(wallMs() - started), violations: [...violations.values()]};
					}
					abortedWalk = true;
					break;
				}
				node = nextNodeFromRun(node, bStep, bRun);
			}
			if (abortedWalk) continue;

			while (node.trace.length < walkDepthLimit && sweepSteps < perSweepBudget && wallMs() < sweepDeadline) {
				const cands = candidateStepsForNode(node, replicaCount, {swarmMode: true, focus});
				if (cands.length === 0) break;
				const chosen = cands[rand(cands.length)];
				sweepSteps++;
				explored++;
				const stepRun = await tryStepFromNode(node, chosen, replicaCount);
				const prevBest = !stepRun.res.ok ? violations.get(stepRun.res.key || stepRun.res.invariant) : null;
				const alreadyCovered = Boolean(prevBest && stepRun.res.trace.length >= prevBest.trace.length);
				if (await recordIfViolation(stepRun.res, replicaCount, chosen.r)) {
					if (stopOnFirst && violations.size > 0) {
						return {seed, explored, elapsedMs: Math.round(wallMs() - started), violations: [...violations.values()]};
					}
					if (!alreadyCovered || stepRun.res.invariant === 'convergence' || stepRun.res.invariant === 'changed_place_writes_nothing') {
						break;
					}
				}

				const anyDef = node.deferredOps.some(Boolean);
				const injectProb = focus === 'reply' ? (anyDef ? 1 : 7) : (focus === 'cards' || focus === 'media-swap' || focus === 'rename-pure' || focus === 'trash-pure') ? 1 : 3;
				if (stepRun.res.ok && chosen.op === 'sync' && rand(10) < injectProb && node.trace.length + 1 < walkDepthLimit) {
					const faults = dynamicFaultStepsForSync(node, chosen, stepRun.res.lastCounts, focus);
					if (faults.length > 0 && sweepSteps < perSweepBudget && wallMs() < sweepDeadline) {
						const fStep = faults[rand(faults.length)];
						sweepSteps++;
						explored++;
						const fRun = await tryStepFromNode(node, fStep, replicaCount);
						if (await recordIfViolation(fRun.res, replicaCount, fStep.r)) {
							if (stopOnFirst && violations.size > 0) {
								return {seed, explored, elapsedMs: Math.round(wallMs() - started), violations: [...violations.values()]};
							}
							break;
						}
						node = nextNodeFromRun(node, fStep, fRun);
						continue;
					}
				}

				node = nextNodeFromRun(node, chosen, stepRun);
			}
		}
	}

	return {
		seed,
		explored,
		elapsedMs: Math.round(wallMs() - started),
		violations: [...violations.values()].sort((a, b) => a.depth - b.depth || (a.key || a.invariant).localeCompare(b.key || b.invariant)),
	};
}

function parseArgs(argv) {
	const out = {seed: 0x5eed130, budget: 25000, maxDepth: 12, replicaCounts: [2, 3], maxMs: 120000, replay: null, stopOnFirst: false};
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--seed') out.seed = Number(argv[++i]);
		else if (a === '--budget') out.budget = Number(argv[++i]);
		else if (a === '--depth') out.maxDepth = Number(argv[++i]);
		else if (a === '--max-ms') out.maxMs = Number(argv[++i]);
		else if (a === '--replicas') out.replicaCounts = argv[++i].split(',').map(Number);
		else if (a === '--replay') out.replay = argv[++i];
		else if (a === '--stop-on-first') out.stopOnFirst = true;
	}
	return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const opts = parseArgs(process.argv.slice(2));
	const {replica, target} = await loadReplicaFactory();
	if (opts.replay) {
		const parsed = JSON.parse(opts.replay);
		const trace = Array.isArray(parsed) ? parsed : parsed.trace;
		const replicaCount = parsed.replicas || Math.max(2, ...trace.map(s => (s.r ?? 0) + 1));
		const res = await replayTrace(trace, replica, {replicaCount});
		if (res.ok) {
			console.log(`REPLAY OK (${trace.length} steps, ${replicaCount} replicas) against ${target}`);
			process.exit(0);
		}
		console.log(`REPLAY VIOLATION ${res.invariant} [${res.key}] at step ${res.stepIndex + 1} (${replicaCount} replicas): ${res.detail}`);
		for (let i = 0; i < res.trace.length; i++) console.log('  ' + formatStep(res.trace[i], i));
		console.log('TRACE ' + JSON.stringify({replicas: replicaCount, trace: res.trace}));
		process.exit(1);
	}

	const summary = await runModelCheck(replica, opts);
	console.log(`MODEL target=${target} seed=${summary.seed} explored=${summary.explored} elapsedMs=${summary.elapsedMs} violations=${summary.violations.length}`);
	for (const v of summary.violations) {
		console.log(`\nVIOLATION ${v.invariant} [${v.key}] (depth ${v.depth}, ${v.replicaCount} replicas): ${v.detail}`);
		for (let i = 0; i < v.trace.length; i++) console.log('  ' + formatStep(v.trace[i], i));
		console.log('TRACE ' + JSON.stringify({replicas: v.replicaCount, trace: v.trace}));
	}
	process.exit(summary.violations.length ? 1 : 0);
}
