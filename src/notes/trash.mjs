import {cloneJSON, inheritJSON, registerSingleKeySplice} from './json-custody.mjs';
import {expiredTrash, trashEvidence, isNoteFile, serializeIndex, parseIndex} from './model.mjs';
import {exactBytes, sameBytes, sha256} from './integrity.mjs';
import {mapImportBatch} from './import-concurrency.mjs';
import {manifestName} from './history.mjs';
import {readSyncStateBytes} from './sync-state.mjs';

const clone = cloneJSON;
const shallowCloneIndex = index => inheritJSON({
	...index,
	notes: inheritJSON({...index.notes}, index.notes),
	sections: clone(index.sections),
	collapsed: clone(index.collapsed),
	...(index.noteCounters ? {noteCounters: clone(index.noteCounters)} : {}),
	...(index.tombstones ? {tombstones: clone(index.tombstones)} : {}),
	...(index.deletions ? {deletions: clone(index.deletions)} : {}),
	...(index.missingFiles ? {missingFiles: clone(index.missingFiles)} : {}),
}, index);
const fail = (code, message) => Object.assign(new Error(message), {code});
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validTime = value => Number.isSafeInteger(value) && value >= 0;
const blankResult = index => ({index, deleted: [], revived: [], missing: [], deferred: [], erased: []});
export function deletionFailure(error) {
	return {name: typeof error?.name === 'string' && error.name ? error.name : 'Error', message: String(error?.message || error),
		...(typeof error?.code === 'string' || typeof error?.code === 'number' && Number.isFinite(error.code) ? {code: error.code} : {})};
}
export function deletionRefusal(error, {pending = false} = {}) {
	const cause = deletionFailure(error), full = cause.name === 'QuotaExceededError' || cause.code === 'storage-full';
	if (!full && !pending) return error;
	const refused = fail(full ? 'storage-full' : 'delete-pending', full
		? 'Storage is full. Free some space, then try again.'
		: 'A previous deletion still needs recovery. No new deletion was started.');
	if (full) refused.name = 'QuotaExceededError';
	refused.cause = cause;
	for (const key of ['index', 'partial']) if (error?.[key] !== undefined) refused[key] = error[key];
	return refused;
}
function active(entry, digest) {
	const out = inheritJSON({...entry, trashed: false, archived: false}, entry);
	delete out.trashedAt; delete out.trashDigest; delete out.trashRevision;
	if (digest) out.revision = 'sha256:' + digest;
	return out;
}
function nextID(index, deviceId) {
	if (typeof deviceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deviceId)) throw fail('identity', 'A durable device namespace is needed before deleting a note.');
	const used = new Set([...Object.values(index.notes).map(entry => entry.id), ...Object.keys(index.tombstones || {}), ...Object.values(index.tombstones || {}).flat().map(row => row.opId)]);
	let n = index.noteCounters?.[deviceId] ?? 1;
	if (!Number.isSafeInteger(n) || n < 1) throw fail('corrupt', 'The note identity counter is not readable.');
	while (used.has(deviceId + ':' + n)) n++;
	if (!Number.isSafeInteger(n + 1)) throw fail('identity', 'The note identity counter is exhausted.');
	index.noteCounters = inheritJSON({...index.noteCounters, [deviceId]: n + 1}, index.noteCounters);
	return deviceId + ':' + n;
}
export function markTrashed(index, file, {digest, now} = {}) {
	if (!index.notes[file] || !hex(digest) || !validTime(now)) throw fail('trash', 'Trash needs the note and its verified content digest.');
	const revision = 'sha256:' + digest;
	return inheritJSON({...index, notes: inheritJSON({...index.notes, [file]: inheritJSON({...index.notes[file], trashed: true, archived: false, trashedAt: now, revision, trashRevision: revision, trashDigest: digest}, index.notes[file])}, index.notes)}, index);
}
export function reviveTrashed(index, file, digest) {
	if (!index.notes[file] || digest !== undefined && !hex(digest)) throw fail('trash', 'A revived note needs a valid digest.');
	return inheritJSON({...index, notes: inheritJSON({...index.notes, [file]: active(index.notes[file], digest)}, index.notes)}, index);
}

function committer(commitIndex) {
	if (typeof commitIndex !== 'function') throw fail('owner', 'Trash removal needs the notes folder owner.');
	return async (index, options) => {
		const result = await commitIndex(index, {...options, reconcileFiles: true});
		if (!result?.index) throw fail('owner', 'The notes owner did not return the committed sidecar.');
		return result.index;
	};
}
function verifyPending(index, opId, row) {
	if (!row || !isNoteFile(row.file) || !hex(row.digest) || typeof row.id !== 'string' || typeof row.revision !== 'string' || !row.entry || row.entry.id !== row.id || row.history !== undefined && row.history !== 'erase' || row.sync !== undefined && row.sync !== true) throw fail('corrupt', 'A pending trash operation is unreadable; its files have been kept.');
	const proof = index.tombstones?.[row.id]?.find(record => record.opId === opId);
	if (!proof || proof.file !== row.file || proof.revision !== row.revision || proof.digest !== row.digest || proof.pending !== true) throw fail('corrupt', 'The pending trash operation has no matching tombstone; its files have been kept.');
}
function alterProof(index, id, opId, change) {
	index.tombstones[id] = index.tombstones[id].map(row => row.opId === opId ? change(inheritJSON({...row}, row)) : row).filter(Boolean);
	if (!index.tombstones[id].length) delete index.tombstones[id];
}
const settle = (row, change) => proof => row.sync ? null : change(proof);
const SCAN_BYTES = 16 * 1024, SCAN_HASHES = 256;
const scanBytes = value => value instanceof Uint8Array ? value : value instanceof ArrayBuffer ? new Uint8Array(value) : exactBytes(value);
export function createHistoryReferenceScanner() {
	let wanted = new Set(), tailLen = 0;
	const tailBuf = new Uint8Array(64);
	return {
		clear() { wanted = new Set(); tailLen = 0; },
		add(hashes) {
			if (!Array.isArray(hashes) || hashes.length > SCAN_HASHES || hashes.some(hash => !hex(hash))) throw new Error('Invalid history reference candidates');
			for (const hash of hashes) wanted.add(hash);
		},
		reset() { tailLen = 0; },
		bytes(bytes) {
			if (!(bytes instanceof Uint8Array) || bytes.length > SCAN_BYTES) throw new Error('Invalid history reference batch');
			const found = new Set();
			for (let i = 0; i < bytes.length; i++) {
				const byte = bytes[i];
				if (byte >= 48 && byte <= 57 || byte >= 97 && byte <= 102) {
					tailBuf[tailLen++] = byte;
					if (tailLen === 64) {
						const candidate = String.fromCharCode(...tailBuf);
						if (wanted.has(candidate)) found.add(candidate);
						tailLen = 0;
					}
				} else tailLen = 0;
			}
			return [...found];
		},
	};
}
const IDLE_SHARE_MS = 1000, IDLE_AFRESH_MS = 5000;
let idleSpent = 0, idleLast = -Infinity;
async function historyScanIdle() {
	if (typeof document === 'undefined' || document.hidden) return;
	const began = performance.now();
	if (began - idleLast > IDLE_AFRESH_MS) idleSpent = 0;
	idleLast = began;
	if (idleSpent >= IDLE_SHARE_MS) return;
	await new Promise(resolve => {
		const run = () => {
			if (performance.now() - began < IDLE_SHARE_MS - idleSpent && globalThis.navigator?.scheduling?.isInputPending?.({includeContinuous: true})) { arm(); return; }
			resolve();
		};
		const arm = () => typeof requestIdleCallback === 'function' ? requestIdleCallback(run, {timeout: 100}) : setTimeout(run, 16);
		arm();
	});
	idleLast = performance.now(); idleSpent += idleLast - began;
}
function historyScanWorker() {
	const source = globalThis.RapierNotesBackupWorker?.workerSource, execution = globalThis.RapierWorkerExecution;
	if (typeof Worker !== 'function' || typeof source !== 'function' || !execution?.createWorkerExecution) return null;
	return execution.createWorkerExecution({source, name: 'rapier-notes-history-scan'});
}
export function createHistoryReferenceClient({createWorker = historyScanWorker, idle = historyScanIdle} = {}) {
	let worker = null, scanner = null, sequence = 0, pending = null, closed = false, fault = null;
	const failScan = error => {
		fault = error instanceof Error ? error : new Error(String(error));
		if (pending) { const job = pending; pending = null; job.reject(fault); }
		worker?.terminate();
	};
	const ask = async (action, value = {}) => {
		await idle();
		if (closed || fault) throw fault || new Error('History reference scan is closed');
		if (!worker && !scanner) {
			worker = createWorker();
			if (!worker) scanner = createHistoryReferenceScanner();
			else {
				worker.onmessage = ({data}) => {
					if (!pending || data?.operation !== 'history-scan-result' || data.id !== pending.id) return;
					const job = pending; pending = null;
					if (data.error) { failScan(new Error(String(data.error))); job.reject(fault); }
					else if (!Array.isArray(data.found) || data.found.length > SCAN_BYTES / 64 || data.found.some(hash => !hex(hash))) {
						failScan(new Error('Invalid history reference result')); job.reject(fault);
					} else job.resolve(data.found);
				};
				worker.onerror = event => { event.preventDefault?.(); failScan(event.error || new Error(event.message || 'History reference worker stopped')); };
				worker.onmessageerror = () => failScan(new Error('History reference worker reply was unreadable'));
			}
		}
		if (scanner) { const result = scanner[action](action === 'add' ? value.hashes : value.bytes); return result || []; }
		if (pending) throw new Error('History reference scan is busy');
		return new Promise((resolve, reject) => {
			const id = ++sequence; pending = {id, resolve, reject};
			try { worker.postMessage({operation: 'history-scan', id, action, ...value}, value.bytes ? [value.bytes.buffer] : []); }
			catch (error) { failScan(error); }
		});
	};
	return {
		async candidates(hashes) {
			await ask('clear'); let batch = [];
			for (const hash of hashes) { batch.push(hash); if (batch.length === SCAN_HASHES) { await ask('add', {hashes: batch}); batch = []; } }
			if (batch.length) await ask('add', {hashes: batch});
		},
		async scan(bytes) {
			await ask('reset'); const found = new Set();
			for (let at = 0; at < bytes.length; at += SCAN_BYTES) {
				for (const hash of await ask('bytes', {bytes: bytes.slice(at, at + SCAN_BYTES)})) found.add(hash);
			}
			return found;
		},
		close() { closed = true; if (pending) failScan(new Error('History reference scan was closed')); worker?.terminate(); },
	};
}
async function listed(store, folder) {
	try { return (await store.list(folder)).filter(name => !/^\..*\.tmp$/.test(name)); }
	catch (error) { if (error?.code === 'name') return []; throw error; }
}
export async function syncHistoryReferences(store, hashes) {
	const {state, bytes} = await readSyncStateBytes(store);
	if (bytes == null) return new Set();
	const kept = state.plain?.replica;
	if (kept != null) {
		try {
			const key = /^\.rapier-sync-core\/journal\/[0-9]{16}-([0-9a-f]{64})$/.exec(kept.key);
			if (!key || typeof kept.text !== 'string' || await sha256(exactBytes(kept.text)) !== key[1]) throw new Error();
			const journal = JSON.parse(kept.text);
			if (!journal || typeof journal !== 'object' || Array.isArray(journal)) throw new Error();
		} catch (_) { throw fail('history_cleanup_refused', 'The sync checkpoint is unreadable; its history objects were kept.'); }
	}
	const scan = createHistoryReferenceClient();
	try { await scan.candidates(hashes); return await scan.scan(bytes); }
	finally { scan.close(); }
}
function createHistoryErasurePass(candidateIds = []) {
	const candidatePaths = new Set();
	for (const id of candidateIds) {
		if (typeof id !== 'string') continue;
		try { candidatePaths.add('history/' + manifestName(id)); } catch (_) {}
	}
	let scan = null, scannerMode = '', objects = null, initialized = false, asides = null;
	const rawByPath = new Map(), namedByPath = new Map(), holders = new Map(), externalShared = new Set(), settledPaths = new Set();
	const ensureScanner = () => scan ||= createHistoryReferenceClient();
	const ensureObjects = async store => {
		if (objects) return objects;
		const found = new Map();
		let visited = 0;
		for (const folder of ['history/texts', 'history/blobs']) for (const leaf of await listed(store, folder)) {
			if (++visited % 256 === 0) await historyScanIdle();
			if (!hex(leaf)) continue;
			const paths = found.get(leaf) || []; paths.push(folder + '/' + leaf); found.set(leaf, paths);
		}
		objects = found;
		return objects;
	};
	const ownNamed = async (store, path, raw) => {
		if (namedByPath.has(path)) return namedByPath.get(path);
		const allObjects = await ensureObjects(store);
		if (!allObjects.size) { const empty = new Set(); namedByPath.set(path, empty); return empty; }
		const client = ensureScanner();
		if (scannerMode !== 'objects') { await client.candidates(allObjects.keys()); scannerMode = 'objects'; }
		const found = await client.scan(scanBytes(raw));
		const kept = new Set();
		for (const hash of found) if (allObjects.has(hash)) kept.add(hash);
		namedByPath.set(path, kept);
		return kept;
	};
	const initializeReferences = async (store, firstPath, firstRaw) => {
		if (initialized) return;
		rawByPath.set(firstPath, firstRaw);
		const firstNamed = await ownNamed(store, firstPath, firstRaw);
		for (const hash of firstNamed) {
			let set = holders.get(hash); if (!set) { set = new Set(); holders.set(hash, set); }
			set.add(firstPath);
		}
		for (const path of candidatePaths) {
			if (path === firstPath || settledPaths.has(path) || rawByPath.has(path)) continue;
			const bytes = await store.read(path);
			rawByPath.set(path, bytes);
			if (bytes == null) continue;
			const named = await ownNamed(store, path, bytes);
			for (const hash of named) {
				let set = holders.get(hash); if (!set) { set = new Set(); holders.set(hash, set); }
				set.add(path);
			}
		}
		const wanted = [...holders.keys()];
		if (wanted.length) {
			const client = ensureScanner();
			await client.candidates(wanted);
			scannerMode = 'wanted';
			const chunk = new Uint8Array(SCAN_BYTES);
			let chunkLen = 0;
			const flushChunk = async () => {
				if (!chunkLen) return;
				for (const hash of await client.scan(chunk.subarray(0, chunkLen))) externalShared.add(hash);
				chunkLen = 0;
			};
			const manifestPaths = [];
			for (const leaf of await listed(store, 'history/manifests')) {
				const path = 'history/manifests/' + leaf;
				if (!rawByPath.has(path) && !settledPaths.has(path)) manifestPaths.push(path);
			}
			for (let at = 0; at < manifestPaths.length && externalShared.size < wanted.length; at += 64) {
				const batch = await Promise.all(manifestPaths.slice(at, at + 64).map(path => store.read(path)));
				for (const other of batch) {
					if (other == null) continue;
					const bytes = scanBytes(other);
					if (bytes.length >= SCAN_BYTES) {
						await flushChunk();
						for (const hash of await client.scan(bytes)) externalShared.add(hash);
					} else {
						if (chunkLen && chunkLen + 1 + bytes.length > SCAN_BYTES) await flushChunk();
						if (chunkLen) chunk[chunkLen++] = 10;
						chunk.set(bytes, chunkLen);
						chunkLen += bytes.length;
					}
					if (externalShared.size === wanted.length) { chunkLen = 0; break; }
				}
			}
			await flushChunk();
			for (const hash of await syncHistoryReferences(store, wanted)) externalShared.add(hash);
		}
		initialized = true;
	};
	return {
		async erase({store, index, noteId} = {}) {
			await historyScanIdle();
			let own;
			try { own = 'history/' + manifestName(noteId); } catch (_) { return {erased: true, removed: []}; }
			if (Object.values(index?.notes || {}).some(entry => entry?.id === noteId)) return {erased: false, kept: 'identity', removed: []};
			asides ||= await setAside(store);
			const alone = (await setAsideParts(store, noteId, index, asides)).filter(part => part.alone), sealed = alone.length ? (await readSyncStateBytes(store)).state.lockedHere?.[noteId] : null;
			if (!sealed?.[1]) for (const {name} of alone) await (store.removeAside || store.remove)(name);
			if (initialized && !candidatePaths.has(own)) return eraseNoteHistory({store, index, noteId});
			candidatePaths.add(own);
			const raw = rawByPath.has(own) ? rawByPath.get(own) : await store.read(own);
			if (raw == null) { settledPaths.add(own); return {erased: true, removed: []}; }
			const allObjects = await ensureObjects(store);
			let toRemove = [];
			if (allObjects.size) {
				const named = await ownNamed(store, own, raw);
				if (named.size) {
					await initializeReferences(store, own, raw);
					for (const hash of named) holders.get(hash)?.delete(own);
					toRemove = [...named].filter(hash => !externalShared.has(hash) && !(holders.get(hash)?.size > 0)).sort();
				}
			}
			const removed = toRemove.flatMap(hash => allObjects.get(hash) || []);
			await mapImportBatch(removed, async path => {
				await store.remove(path);
				if (await store.read(path) != null) throw fail('verify', 'The notes folder did not remove a history object of the deleted note. The rest of its history was kept for the next try.');
			});
			await store.remove(own);
			if (await store.read(own) != null) throw fail('verify', 'The notes folder did not remove the deleted note\'s history. It is removed on the next try.');
			settledPaths.add(own);
			rawByPath.delete(own);
			removed.push(own);
			return {erased: true, removed};
		},
		close() {
			scan?.close();
			scan = null;
		},
	};
}
const setAside = async (store, kinds = /^\.rapier-(?:history|owner|delete)\.damaged/) => (await listed(store, '')).filter(name => kinds.test(name));
export async function setAsidePieces(store, texts) {
	const own = [];
	for (const name of await setAside(store, /^\.rapier-stage\.damaged/)) { const words = new TextDecoder().decode(scanBytes(await store.read(name) ?? new Uint8Array())).replace(/^\uFFFD+|\uFFFD+$/g, '').trim(); if (words && texts.some(text => text.includes(words))) own.push(name); }
	return own;
}
function splitJournal(text, noteId) {
	try {
		const journal = JSON.parse(text), rows = journal.delta.notes, its = row => [row.id, row.beforeId].includes(noteId), mine = rows.filter(its), theirs = rows.filter(row => !its(row));
		if (journal.version !== 2 || !Array.isArray(journal.writes)) return null;
		const every = row => row.file === 'notes.json' || row.file?.startsWith('.rapier-');
		if (!theirs.length) return [exactBytes(journal.exactIndex || journal.writes.some(every) || journal.delta.root?.length ? JSON.stringify({...journal, exactIndex: undefined, delta: {...journal.delta, root: []}, writes: journal.writes.filter(row => !every(row))}) : text), null];
		if (!mine.length || journal.exactIndex) return null;
		const place = id => 'history/' + manifestName(id), names = side => new Set(side.flatMap(row => [row.file, ...[row.id, row.beforeId].filter(Boolean).map(place)])), own = names(mine), rest = names(theirs);
		const held = side => journal.writes.filter(row => row.file.startsWith('history/manifests/') && side.has(row.file)).map(row => atob(row.data)).join('\n'), ownHashes = held(own), restHashes = held(rest);
		const side = file => {
			const hash = /^history\/(?:texts|blobs)\/([0-9a-f]{64})$/.exec(file)?.[1], here = own.has(file) || !!hash && ownHashes.includes(hash), there = rest.has(file) || !!hash && restHashes.includes(hash);
			if (here === there) throw new Error('Nobody can say whose this is.'); return here;
		};
		const part = (keep, notes, root) => JSON.stringify({...journal, delta: {...journal.delta, notes, root}, ...Object.fromEntries(['writes', 'removes', 'canonical'].filter(key => journal[key]).map(key => [key, journal[key].filter(row => !every(row) && side(row.file) === keep)]))});
		const [a, b] = [part(true, mine, []), part(false, theirs, journal.delta.root || [])], tells = (text, side) => [...side].some(name => text.includes(JSON.stringify(name))), ids = side => side.flatMap(row => [row.id, row.beforeId]).filter(Boolean);
		return tells(a, new Set([...rest, ...ids(theirs)])) || tells(b, new Set([...own, noteId])) ? null : [exactBytes(a), exactBytes(b)];
	} catch { return null; }
}
function journalIds(text) {
	try { return JSON.parse(text).delta.notes.flatMap(row => [row.id, row.beforeId]).filter(Boolean); }
	catch { return [...text.matchAll(/"(?:id|beforeId)":("(?:[^"\\]|\\.)*")/g)].map(([, id]) => JSON.parse(id)); }
}
export async function setAsideParts(store, noteId, index, names = null) {
	const parts = []; names ||= await setAside(store); if (!names.length) return parts;
	const locked = (await readSyncStateBytes(store)).state.lockedHere || {}, own = locked[noteId]?.[1], others = [...Object.values(index.notes).map(entry => entry?.id), ...Object.keys(locked).filter(id => !own || locked[id][1] !== own)].filter(id => id && id !== noteId).map(id => JSON.stringify(id));
	for (const name of names) {
		const bytes = await store.read(name), text = bytes == null ? '' : new TextDecoder().decode(scanBytes(bytes));
		const left = text => others.some(id => text.includes(id)) || name.startsWith('.rapier-owner') && journalIds(text).some(id => id !== noteId && !Object.hasOwn(index.tombstones || {}, id));
		if (!text.includes(JSON.stringify(noteId))) continue;
		const split = splitJournal(text, noteId);
		if (split?.[1]) parts.push({name, bytes: split[0], rest: left(new TextDecoder().decode(split[1])) ? split[1] : null, alone: !left(text)});
		else if (!left(text)) parts.push({name, bytes: split?.[0] || (name.startsWith('.rapier-owner') && /"(?:notes\.json|\.rapier-[^"]*|exactIndex)"|"root":\[[^\]]/.test(text) ? null : exactBytes(bytes)), rest: null, alone: true});
	}
	return parts;
}
export async function eraseNoteHistory({store, index, noteId, historyPass = null} = {}) {
	if (historyPass) return historyPass.erase({store, index, noteId});
	const pass = createHistoryErasurePass([noteId]);
	try { return await pass.erase({store, index, noteId}); }
	finally { pass.close(); }
}
function discardPending(index, opId) { delete index.deletions[opId]; if (!Object.keys(index.deletions).length) delete index.deletions; }
function appendOutcome(target, source) { for (const key of ['deleted', 'revived', 'missing', 'deferred', 'erased']) target[key].push(...source[key]); target.index = source.index; return target; }

export async function recoverTrash({store, index, commitIndex, clock = Date.now, keep = null, historyPass = null} = {}) {
	const commit = committer(commitIndex), result = blankResult(index);
	if (!index.deletions || !Object.keys(index.deletions).length) return result;
	const pass = historyPass || createHistoryErasurePass(Object.values(index.deletions || {}).filter(row => row?.history === 'erase').map(row => row.id));
	try {
		for (const [opId, pending] of Object.entries(index.deletions || {})) {
			verifyPending(result.index, opId, pending);
			if (keep && keep(pending.file)) continue;
			const row = clone(pending), value = await store.read(row.file), bytes = value == null ? null : exactBytes(value);
			let next = clone(result.index);
			const current = next.notes[row.file];
			const sameEntry = current && current.id === row.id && current.revision === row.revision && current.trashed === row.entry.trashed && current.trashedAt === row.entry.trashedAt;
			const digest = bytes == null ? null : await sha256(bytes);
			if (keep && keep(row.file)) continue;
			if (bytes != null && (!sameEntry || digest !== row.digest)) {
				const entry = next.notes[row.file] || row.entry;
				next.notes[row.file] = active(entry, digest);
				alterProof(next, row.id, opId, settle(row, proof => { delete proof.pending; proof.revivedAt = clock(); return proof; }));
				discardPending(next, opId);
				result.index = await commit(next, {changed: [row.file], kind: 'trash-revive'});
				result.revived.push(row.file); continue;
			}
			if (bytes != null) await store.remove(row.file);
			if (await store.read(row.file) != null) throw fail('verify', 'The notes folder did not remove ' + row.file + '.');
			if (row.history === 'erase') {
				const erased = await eraseNoteHistory({store, index: (() => { const notes = {...next.notes}; delete notes[row.file]; return {notes, tombstones: next.tombstones}; })(), noteId: row.id, historyPass: pass});
				if (erased.erased) result.erased.push(row.file);
			}
			const completedAt = clock();
			if (!validTime(completedAt)) throw fail('time', 'The deletion completion time is not readable.');
			if (current && current.id !== row.id) { next.missingFiles = inheritJSON({...next.missingFiles, [row.file]: {entry: current, noticedAt: completedAt}}, next.missingFiles); result.missing.push(row.file); }
			delete next.notes[row.file];
			alterProof(next, row.id, opId, settle(row, proof => { delete proof.pending; proof.deletedAt = completedAt; return proof; }));
			discardPending(next, opId);
			result.index = await commit(next, {changed: [row.file], kind: 'trash-delete'});
			result.deleted.push(row.file);
		}
		return result;
	} catch (error) { error.index = result.index; error.partial = result; throw error; }
	finally { if (!historyPass) pass.close(); }
}

export async function runTrash({store, index, files, now, deviceId, mode = 'expiry', commitIndex, clock = Date.now, keep = null, expected = null, checkpoint = null, sync = false, pressureDelete = null, admissionGuard = null} = {}) {
	if (now === undefined) now = clock();
	if (!validTime(now) || !['expiry', 'confirmed'].includes(mode)) throw fail('trash', 'Trash needs a valid time and removal choice.');
	if (mode === 'confirmed' && !Array.isArray(files)) throw fail('trash', 'Confirmed deletion must name the chosen files.');
	if (pressureDelete) {
		if (Object.keys(index.deletions || {}).length) throw fail('pending', 'Finish the previous Trash operation before low-space deletion.');
		const result = blankResult(index);
		const chosen = [...new Set(files || Object.keys(index.notes).filter(name => index.notes[name].trashed))];
		const eligibleIds = chosen.filter(file => {
			const entry = index.notes[file];
			if (!entry) return false;
			if (mode !== 'expiry') return true;
			return entry.trashed && validTime(entry.trashedAt) && !!trashEvidence(entry) && expiredTrash({notes: {[file]: entry}}, now).includes(file);
		}).map(file => index.notes[file]?.id).filter(Boolean);
		const historyPass = createHistoryErasurePass(eligibleIds);
		try { for (const file of chosen) {
			let completed = null;
			const part = await runTrash({store, index: result.index, files: [file], now, deviceId, mode, clock, keep, expected, checkpoint, sync, admissionGuard, commitIndex: async (next, options) => {
				const pending = Object.entries(next.deletions || {});
				if (options.kind === 'trash-prepare' && pending.length === 1) { completed = await pressureDelete({index: result.index, prepared: next, opId: pending[0][0], row: pending[0][1], historyPass}); return {index: completed.index}; }
				return commitIndex(next, options);
			}});
			appendOutcome(result, part); if (completed) appendOutcome(result, completed);
		}
		return result; } catch (error) { error.index = result.index; error.partial = result; throw error; }
		finally { historyPass.close(); }
	}
	const commit = committer(commitIndex), result = blankResult(index);
	try {
		appendOutcome(result, await recoverTrash({store, index, commitIndex, clock, keep}));
		let next = result.index, dirty = false;
		const ensureNext = () => {
			if (!dirty) { next = shallowCloneIndex(result.index); dirty = true; }
			return next;
		};
		const candidates = [...new Set(files || Object.keys(next.notes).filter(file => next.notes[file].trashed))];
		for (const file of candidates) {
			if (!isNoteFile(file)) throw fail('name', 'Trash may remove only a note in this folder.');
			let entry = next.notes[file];
			if (!entry || mode === 'expiry' && !entry.trashed) continue;
			if (keep && keep(file)) continue;
			const value = await store.read(file), bytes = value == null ? null : exactBytes(value);
			if (keep && keep(file)) continue;
			if (bytes == null) {
				const edit = ensureNext();
				edit.missingFiles = inheritJSON({...edit.missingFiles, [file]: {entry, noticedAt: now}}, edit.missingFiles); delete edit.notes[file]; result.missing.push(file); continue;
			}
			const digest = await sha256(bytes), evidence = trashEvidence(entry);
			const proof = expected?.get(file);
			if (expected && (!proof || entry.id !== proof.id || digest !== proof.content)) {
				next = reviveTrashed(ensureNext(), file, digest); result.revived.push(file); continue;
			}
			if (mode === 'expiry' && (!evidence || !validTime(entry.trashedAt))) {
				next = markTrashed(ensureNext(), file, {digest, now}); result.deferred.push({file, reason: 'A previous Trash action kept no content proof; seven days now starts from verified bytes.'}); continue;
			}
			if (mode === 'expiry' && (digest !== evidence.digest || entry.revision !== evidence.revision)) {
				next = reviveTrashed(ensureNext(), file, digest); result.revived.push(file); continue;
			}
			if (mode === 'expiry' && !expiredTrash({notes: {[file]: entry}}, now).includes(file)) continue;
			if (store.assertRemovable) await store.assertRemovable(file);
			const edit = ensureNext();
			entry = inheritJSON({...entry, id: entry.id || nextID(edit, deviceId), revision: 'sha256:' + digest}, entry);
			edit.notes[file] = entry;
			const opId = nextID(edit, deviceId);
			const row = {opId, file, revision: entry.revision, digest, device: deviceId, at: now, ...(checkpoint ? {checkpoint} : {}), pending: true};
			edit.tombstones = inheritJSON({...edit.tombstones, [entry.id]: [...(edit.tombstones?.[entry.id] || []), row]}, edit.tombstones);
			edit.deletions = inheritJSON({...edit.deletions, [opId]: {id: entry.id, file, revision: entry.revision, digest, entry: clone(entry), startedAt: now, history: 'erase', ...(sync ? {sync: true} : {})}}, edit.deletions);
		}
		if (dirty && (next.deletions !== result.index.deletions || next.missingFiles !== result.index.missingFiles || serializeIndex(next) !== serializeIndex(result.index))) result.index = await commit(next, {changed: candidates, kind: 'trash-prepare', admissionGuard});
		appendOutcome(result, await recoverTrash({store, index: result.index, commitIndex, clock, keep}));
		return result;
	} catch (error) {
		if (error.partial && error.partial !== result) appendOutcome(result, error.partial);
		error.index = result.index; error.partial = result; throw error;
	}
}


export async function recoverPressureTrash({store, index, intent, commit, keep = null, live = null, admission = null, historyPass = null} = {}) {
 const result = blankResult(index); let state = await intent.read(index);
 if (!state.record || state.record.phase === 'idle') return result;
 let row = state.record;
 if (index.deleteCheckpoint?.opId === row.opId && index.deleteCheckpoint?.baseDigest === row.baseDigest && index.deleteCheckpoint?.token === row.token) {
  await intent.retire(index, state); return result;
 }
 const base = await store.read('notes.json');
 if (base == null || await sha256(exactBytes(base)) !== row.baseDigest) throw fail('delete-pending', 'The deletion’s base metadata changed. Its record and remaining bytes were kept.');
 const matches = [];
 for (const [file, entry] of Object.entries(index.notes)) if (entry.id === row.id && await sha256(exactBytes(file)) === row.fileDigest) matches.push(file);
 if (matches.length !== 1) throw fail('delete-pending', 'The deletion identity cannot be resolved from its exact metadata.');
 const file = matches[0], held = intent.heldName(row);
 const finish = async () => {
 const checkKeep = () => { if (keep && keep(file)) throw fail('delete-pending', 'This note is open or opening. Its deletion is still pending.'); };
 checkKeep();
 let heldBytes = await intent.api.read(held);
 if (heldBytes != null && await sha256(heldBytes) !== row.digest) throw fail('delete-custody', 'The quarantined note changed. Every remaining byte was kept.');
 if (row.phase === 'admitted') {
  await intent.releaseReserve(row);
  checkKeep();
  if (heldBytes == null && live?.token === row.token) {
   const outcome = await intent.api.detach(file, {held, digest: row.digest, identity: live.identity});
   if (outcome === 'detached') heldBytes = await intent.api.read(held);
   if (heldBytes != null && await sha256(heldBytes) !== row.digest) throw fail('delete-custody', 'The detached note did not keep its admitted bytes.');
  }
  state = await intent.transition(index, state, {...row, phase: heldBytes == null ? 'cancelled' : 'detached'}); row = state.record;
 }
 let next = shallowCloneIndex(index);
 next.noteCounters = inheritJSON({...next.noteCounters, [row.device]: Math.max(next.noteCounters?.[row.device] || 1, row.counter)}, next.noteCounters);
 if (row.phase === 'detached') {
  checkKeep();
  if (heldBytes != null && !await intent.api.removeOwned(held, row.digest)) throw fail('delete-pending', 'The quarantined note could not be removed.');
  if (await intent.api.read(held) != null) throw fail('delete-pending', 'The quarantined note remains pending.');
  delete next.notes[file];
  const guardedHistory = {...store, removeAside: store.remove, remove: async path => {
   const bytes = await store.read(path); if (bytes == null) return;
   const digest = await sha256(exactBytes(bytes)); checkKeep();
   if (!await intent.api.removeOwned(path, digest)) throw fail('delete-pending', 'A history object changed. It was kept.');
  }};
  checkKeep();
  const erased = await eraseNoteHistory({store: guardedHistory, index: next, noteId: row.id, historyPass});
  if (erased.erased) result.erased.push(file);
  if (!row.sync) next.tombstones = inheritJSON({...next.tombstones, [row.id]: [...(next.tombstones?.[row.id] || []), {opId: row.opId, file, revision: 'sha256:' + row.digest, digest: row.digest, device: row.device, at: row.at, deletedAt: row.at, ...(row.checkpoint ? {checkpoint: row.checkpoint} : {})}]}, next.tombstones);
  result.deleted.push(file);
 } else {
  next.notes[file] = active(next.notes[file]);
  result.revived.push(file);
  result.deferred.push({file, reason: 'The interrupted selection was kept. Review it before deleting again.'});
 }
 next.deleteCheckpoint = {opId: row.opId, baseDigest: row.baseDigest, token: row.token};
 const committed = await commit(next, {file, baseDigest: row.baseDigest, kind: row.phase === 'detached' ? 'trash-delete' : 'trash-defer'});
 result.index = committed.index;
 await intent.retire(result.index, state);
 return result;
 };
 return admission ? admission(file, finish) : finish();
}

export async function admitPressureTrash({store, index, prepared, opId, row, intent, commit, keep = null, baseReceipt = null, verifiedBaseIndex = false, admission = null, historyPass = null} = {}) {
 if (admission) return admission(row.file, () => admitPressureTrash({store, index, prepared, opId, row, intent, commit, keep, baseReceipt, verifiedBaseIndex, historyPass}), () => blankResult(index));
 if (keep && keep(row.file)) return blankResult(index);
 const bytes = await store.read('notes.json');
 if (bytes == null || baseReceipt == null) throw fail('delete-unarmed', 'Low-space deletion needs the existing durable index receipt.');
 const diskBytes = exactBytes(bytes), receiptBytes = exactBytes(baseReceipt);
 const baseDigest = await sha256(diskBytes);
 if (!sameBytes(diskBytes, receiptBytes) && baseDigest !== await sha256(receiptBytes)) throw fail('changed', 'The folder metadata changed after the deletion was selected. Nothing was removed.');
 let indexSerialized = null;
 if (!verifiedBaseIndex) {
  indexSerialized = serializeIndex(index);
  if (!sameBytes(exactBytes(indexSerialized), receiptBytes) && serializeIndex(parseIndex(new TextDecoder('utf-8', {fatal: true}).decode(receiptBytes))) !== indexSerialized) throw fail('changed', 'The folder metadata changed after the deletion was selected. Nothing was removed.');
 }
 const observation = await intent.api.observe(row.file);
 if (keep && keep(row.file)) return blankResult(index);
 if (!observation || observation.digest !== row.digest) throw fail('changed', 'The selected note changed. Its bytes were kept.');
 const token = (await sha256(exactBytes(baseDigest + '\n' + opId))).slice(0, 32);
 if (await intent.api.read('.rapier-delete-' + token + '.held') != null) throw fail('delete-custody', 'The deletion quarantine name is already occupied. Its bytes were kept.');
 const proof = prepared.tombstones[row.id].find(value => value.opId === opId);
 const record = {baseDigest, digest: row.digest, fileDigest: await sha256(exactBytes(row.file)), id: row.id, opId, token, device: proof.device, counter: prepared.noteCounters[proof.device], at: proof.at, ...(proof.checkpoint ? {checkpoint: proof.checkpoint} : {}), ...(row.sync ? {sync: true} : {})};
 const preview = shallowCloneIndex(index);
 preview.noteCounters = inheritJSON({...preview.noteCounters, [record.device]: record.counter}, preview.noteCounters);
 preview.folderGeneration = (index.folderGeneration || 0) + 1;
 preview.deleteCheckpoint = {opId, baseDigest, token};
 preview.ownerNotice = {generation: preview.folderGeneration, changed: [row.file], kind: 'trash-defer'};
 const oldEntry = index.notes[row.file], activeEntry = active(oldEntry);
 let required;
 if (oldEntry && Object.hasOwn(index.notes, row.file) && !Object.hasOwn(index.notes, '_') && Object.keys(index.notes).length > 1) {
  const baseTotalBytes = verifiedBaseIndex ? receiptBytes.length : exactBytes(indexSerialized).length;
  const notesPayloadBytes = baseTotalBytes - exactBytes(serializeIndex(inheritJSON({...index, notes: {}}, index))).length;
  const stubBytes = exactBytes(serializeIndex({notes: {_: {}}})).length;
  const oldContribution = exactBytes(serializeIndex({notes: {[row.file]: oldEntry, _: {}}})).length - stubBytes;
  const activeContribution = exactBytes(serializeIndex({notes: {[row.file]: activeEntry, _: {}}})).length - stubBytes;
  const cancelledBytes = exactBytes(serializeIndex(inheritJSON({...preview, notes: {}}, preview))).length + notesPayloadBytes - oldContribution + activeContribution;
  preview.ownerNotice = {...preview.ownerNotice, kind: 'trash-delete'};
  if (!row.sync) { const completed = inheritJSON({...proof, deletedAt: record.at}, proof); delete completed.pending; preview.tombstones = inheritJSON({...preview.tombstones, [row.id]: [...(preview.tombstones?.[row.id] || []), completed]}, preview.tombstones); }
  const deletedBytes = exactBytes(serializeIndex(inheritJSON({...preview, notes: {}}, preview))).length + notesPayloadBytes - oldContribution;
  required = Math.max(cancelledBytes, deletedBytes);
 } else {
  preview.notes[row.file] = activeEntry;
  const cancelledBytes = exactBytes(serializeIndex(preview)).length;
  delete preview.notes[row.file]; preview.ownerNotice.kind = 'trash-delete';
  if (!row.sync) { const completed = inheritJSON({...proof, deletedAt: record.at}, proof); delete completed.pending; preview.tombstones = inheritJSON({...preview.tombstones, [row.id]: [...(preview.tombstones?.[row.id] || []), completed]}, preview.tombstones); }
  required = Math.max(cancelledBytes, exactBytes(serializeIndex(preview)).length);
 }
 const latestBytes = exactBytes(await store.read('notes.json'));
 if (!sameBytes(latestBytes, diskBytes) && await sha256(latestBytes) !== baseDigest) throw fail('changed', 'The folder metadata changed before deletion admission. Nothing was removed.');
 if (keep && keep(row.file)) return blankResult(index);
 await intent.admit(index, record, required);
 return recoverPressureTrash({store, index, intent, commit, keep, live: {token, identity: observation.identity}, historyPass});
}
