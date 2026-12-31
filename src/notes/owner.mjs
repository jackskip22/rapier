import {parseJSON, stringifyJSON, cloneJSON, equalJSON, equalJSONFields, inheritJSON, inheritJSONField, markImmutableJSON, isImmutableJSON, registerSingleKeySplice, registerAppendSplice} from './json-custody.mjs';
import {createDeleteIntent, deleteIdleScratch, isDeletePrivateName, deleteFrameName, DELETE_RESERVE_FILE} from './delete-intent.mjs';
import {recoverPressureTrash, admitPressureTrash, deletionFailure, eraseNoteHistory} from './trash.mjs';
import {isImportReceiptFile, readImportReceiptFile, assertImportReferences} from './import-storage.mjs';
import {mapImportBatch} from './import-concurrency.mjs';
import {NOTES_INDEX_FILE, emptyIndex, isNoteFile, isCodeFile, codeFileName, keptFileName, validNoteId, noteFileName, attachmentFileName, cleanEntry, parseIndex, reconcile, serializeIndex, stampNoteControls, NOTE_CONTROL_GROUPS, admitIdentities} from './model.mjs';
import {isNestedFile, isNestedRootNote} from './opfs-paths.mjs';
import {exactBytes, sameBytes as equal, sha256, sha256State, sha256Yielding, storedFileDigest} from './integrity.mjs';
import {manifestName, createHistoryPreparation, resolveHistoryPreparation} from './history.mjs';
import {notesHostWords} from './host-words.mjs';

const decode = value => new TextDecoder('utf-8', {fatal: true, ignoreBOM: false}).decode(value);
const copy = cloneJSON;
export const OWNER_JOURNAL_FILE = '.rapier-owner.json';
export const isStagingFile = path => typeof path === 'string' && /^\..+\.tmp$/.test(path.slice(path.lastIndexOf('/') + 1));
const indexSingleNoteSteps = new WeakMap();
export function getIndexSingleNoteStep(index) { return indexSingleNoteSteps.get(index) || null; }
const sideBySide = ({kind, writes = []}) => kind === 'import' || kind === 'canonical-create' && writes.every(row => !isNoteFile(row.file) || row.createOnly || row.before === null);
const syncStateFile = file => file === '.rapier-sync.json';
const own = (object, key) => Object.hasOwn(object, key);
const fail = (code, message) => Object.assign(new Error(message), {code});
const WORD_KINDS = ['save', 'canonical-save', 'create', 'canonical-create', 'keep-both', 'canonical-recovery'], hasWords = journal => WORD_KINDS.includes(journal.kind) || journal.kind === 'import';
const heldElsewhere = () => Object.assign(fail('busy', 'Another Rapier is writing these notes. Try again when it has finished or closed.'), {elsewhere: true});
const digestOf = async bytes => bytes == null ? null : sha256Yielding(bytes);
const SAVE_STAGE_BYTES = 256 * 1024;
const saveStageName = digest => '.rapier-save-stage-' + digest + '.tmp';
const ownedDigest = bytes => {
	if (bytes == null) return null;
	if (bytes.length >= SAVE_STAGE_BYTES) return sha256Yielding(bytes);
	const hash = sha256State(); hash.update(bytes); return hash.finish();
};
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function pack(bytes) {
	if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
	if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
	let out = '';
	for (let i = 0; i < bytes.length; i += 3) {
		const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
		out += alphabet[n >>> 18] + alphabet[(n >>> 12) & 63] + (i + 1 < bytes.length ? alphabet[(n >>> 6) & 63] : '=') + (i + 2 < bytes.length ? alphabet[n & 63] : '=');
	}
	return out;
}
function unpack(text) {
	if (typeof text !== 'string' || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw fail('corrupt', 'The pending note bytes are not readable.');
	const out = new Uint8Array(text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0));
	let at = 0;
	for (let i = 0; i < text.length; i += 4) {
		const n = (alphabet.indexOf(text[i]) << 18) | (alphabet.indexOf(text[i + 1]) << 12) | (Math.max(0, alphabet.indexOf(text[i + 2])) << 6) | Math.max(0, alphabet.indexOf(text[i + 3]));
		for (const shift of [16, 8, 0]) if (at < out.length) out[at++] = (n >>> shift) & 255;
	}
	if (pack(out) !== text) throw fail('corrupt', 'The pending note bytes are not canonical base64.');
	return out;
}
function fileName(file, snapshot = false) {
	const path = typeof file === 'string' ? file.split('/') : [];
	const supported = snapshot && path.length && !/[\\\0]/.test(file) && path.every(part => part && part !== '.' && part !== '..') && file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE
		&& (path.length === 1 || path.length === 2 && ['thumbs', 'imports'].includes(path[0]) || isNestedFile(file) || isNestedRootNote(file) || path.length === 3 && path[0] === 'history' && ['manifests', 'texts', 'blobs'].includes(path[1]));
	const history = typeof file === 'string' && /^history\/(?:manifests\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}![1-9][0-9]*\.json|(?:texts|blobs)\/[a-f0-9]{64})$/.test(file);
	if (snapshot ? !supported : !syncStateFile(file) && !isImportReceiptFile(file) && !history && !isNoteFile(file) && !(typeof file === 'string' && (isNestedFile(file) || /^thumbs\/[^/\\\0]+$/.test(file) && !['.', '..'].includes(file.split('/')[1])))) throw fail('name', 'A transaction cannot write this folder path: ' + file + '.');
	return file;
}
const jsonObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const jsonSame = equalJSON;
const canonicalJSON = value => stringifyJSON(value, 0, true);
const setOwn = (object, key, value) => Object.defineProperty(object, key, {value, enumerable: true, configurable: true, writable: true});
function indexDelta(before, after) {
	const notes = [], root = [];
	if (before.notes !== after.notes) {
		const bKeys = Object.keys(before.notes), aKeys = Object.keys(after.notes);
		for (let i = 0; i < bKeys.length; i++) {
			const file = bKeys[i], old = before.notes[file];
			if (!own(after.notes, file)) notes.push({file, id: old?.id ?? null, beforeId: old?.id ?? null, entry: null});
			else {
				const next = after.notes[file];
				if (old !== next && !jsonSame(old, next)) notes.push({file, id: (next || old)?.id ?? null, beforeId: old?.id ?? null, entry: next ?? null});
			}
		}
		for (let i = 0; i < aKeys.length; i++) {
			const file = aKeys[i];
			if (!own(before.notes, file)) {
				const next = after.notes[file];
				notes.push({file, id: next?.id ?? null, beforeId: null, entry: next ?? null});
			}
		}
	}
	const walk = (old, next, path, oldParent, nextParent, key) => {
		if (equalJSONFields(oldParent, key, nextParent, key)) return;
		if (jsonObject(old) && jsonObject(next)) {
			for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) walk(own(old, key) ? old[key] : undefined, own(next, key) ? next[key] : undefined, [...path, key], old, next, key);
		} else root.push(next === undefined ? {path, remove: true} : inheritJSONField({path, value: next}, 'value', nextParent, key));
	};
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (!['notes', 'folderGeneration', 'ownerNotice'].includes(key))
		walk(own(before, key) ? before[key] : undefined, own(after, key) ? after[key] : undefined, [key], before, after, key);
	return {notes, root};
}
function applyIndexDelta(base, journal) {
	const delta = journal.delta;
	if (!jsonObject(delta) || !Array.isArray(delta.notes) || !Array.isArray(delta.root)) throw fail('corrupt', 'The pending index change is unreadable.');
	const after = inheritJSON({...base, notes: inheritJSON({...base.notes}, base.notes)}, base), names = new Set(), paths = [];
	delete after.ownerNotice;
	for (const row of delta.notes) {
		if (journal.kind === 'rename' && jsonObject(row) && jsonObject(row.entry) && row.entry.id === undefined && row.beforeId === null && validNoteId(row.id)) row.entry = inheritJSON({...row.entry, id: row.id}, row.entry);
		if (!jsonObject(row) || !isNoteFile(row.file) || names.has(row.file) || row.beforeId !== (base.notes[row.file]?.id ?? null) ||
			!(row.id === null || validNoteId(row.id)) || !(row.entry === null || jsonObject(row.entry)) ||
			row.id !== (row.entry?.id ?? base.notes[row.file]?.id ?? null) || row.entry?.revision !== undefined && (typeof row.entry.revision !== 'string' || !row.entry.revision)) throw fail('corrupt', 'The pending note entry has no exact identity.');
		names.add(row.file);
		if (row.entry === null) delete after.notes[row.file]; else setOwn(after.notes, row.file, row.entry);
	}
	if (!journal._idsPrechecked) {
		const ids = new Set();
		for (const entry of Object.values(after.notes)) if (entry.id !== undefined) {
			if (!validNoteId(entry.id) || ids.has(entry.id)) throw fail('corrupt', 'The pending sidecar contains a missing or duplicate note identity.');
			ids.add(entry.id);
		}
	}
	for (const row of delta.root) {
		if (!jsonObject(row) || !Array.isArray(row.path) || !row.path.length || row.path.some(key => typeof key !== 'string') ||
			['notes', 'folderGeneration', 'ownerNotice'].includes(row.path[0]) ||
			(row.remove === true) === own(row, 'value') || row.remove !== undefined && row.remove !== true ||
			paths.some(path => path.every((key, i) => row.path[i] === key) || row.path.every((key, i) => path[i] === key))) throw fail('corrupt', 'The pending metadata path is unreadable.');
		paths.push(row.path);
		let target = after;
		for (const key of row.path.slice(0, -1)) {
			if (!own(target, key) || !jsonObject(target[key])) throw fail('corrupt', 'The pending metadata path has no base.');
			const next = inheritJSON({...target[key]}, target[key]); setOwn(target, key, next); target = next;
		}
		const key = row.path.at(-1);
		if (row.remove) delete target[key]; else { setOwn(target, key, row.value); inheritJSONField(target, key, row, 'value'); }
	}
	after.folderGeneration = journal.generation;
	return after;
}
function canonicalRecoveryKept(journal, index) {
	if (journal?.kind !== 'canonical-recovery' || !Array.isArray(journal.delta?.notes) || !Array.isArray(journal.canonical)) return [];
	const kept = new Map();
	for (const row of journal.delta.notes) {
		const entry = row?.entry, source = entry?.keptFrom?.file, current = index.notes?.[row?.file];
		if (row?.beforeId !== null || !isNoteFile(row.file) || !isNoteFile(source) || source === row.file || !validNoteId(entry?.id) ||
			current?.id !== entry.id || current?.canonicalHistory !== entry.canonicalHistory ||
			!journal.canonical.some(proof => proof?.file === row.file && proof.id === entry.id && proof.ledger === entry.canonicalHistory)) continue;
		kept.set(JSON.stringify([source, row.file]), {file: source, name: row.file});
	}
	return [...kept.values()];
}
function requestedBodies({bodies = []} = {}) {
	if (!Array.isArray(bodies)) throw fail('plan', 'A notes read needs a list of body filenames.');
	const files = [...new Set(bodies)];
	if (files.some(file => !isNoteFile(file))) throw fail('name', 'A body read may name only notes in this folder.');
	return files;
}
function listByGivenNames(store) {
	const given = new Map(), proven = new Set(), list = store.list;
	const place = name => { const cut = name.lastIndexOf('/'); return cut < 0 ? '' : name.slice(0, cut).normalize('NFC').toLowerCase() + name.slice(cut); };
	store.list = async function(...asked) {
		const names = await list.apply(this, asked); if (asked[0]) return names;
		let out = names, here = null;
		for (let i = 0; i < names.length; i++) {
			const name = names[i], want = name.includes('/') ? given.get(place(name)) : undefined; if (!want || want === name || (here ||= new Set(names)).has(want)) continue;
			if (!proven.has(want)) { if (await store.read(want) == null) continue; proven.add(want); }
			if (out === names) out = names.slice(); out[i] = want;
		}
		return out;
	};
	return notes => { for (const name of Object.keys(notes)) if (name.includes('/') && isNoteFile(name)) given.set(place(name), name); };
}
function repairListing(index, files, clock) {
	const fixed = reconcile(index, files), missing = inheritJSON({...index.missingFiles}, index.missingFiles);
	for (const file of fixed.dropped) missing[file] = {entry: index.notes[file], noticedAt: clock()};
	for (const file of fixed.added) delete missing[file];
	if (Object.keys(missing).length) fixed.index.missingFiles = missing; else delete fixed.index.missingFiles;
	return fixed;
}
export function folderGeneration(index) {
	const value = index.folderGeneration ?? 0;
	if (!Number.isSafeInteger(value) || value < 0) throw fail('corrupt', 'The notes folder generation is not readable.');
	return value;
}

export function journalTexts(bytes, file, id) {
	try {
		const {writes, delta} = JSON.parse(new TextDecoder().decode(bytes)), then = (delta?.notes || []).filter(row => row.id === id || row.beforeId === id).map(row => row.file).filter(Boolean), files = then.length ? then : [file];
		return writes.flatMap(row => { try { return files.includes(row.file) && typeof row.data === 'string' ? [new TextDecoder('utf-8', {fatal: true}).decode(unpack(row.data))] : []; } catch { return []; } });
	} catch { return []; }
}
export function createOwner({store, locks, channel, shared = true, timeoutMs = 1500, clock = Date.now, onInvalidate = () => {}, onPending, admissionGuard, recover: repair, deleteKeep = null, timers = {setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id)}} = {}) {
	const giveNames = listByGivenNames(store); let contentGeneration = 0;
	const bumpContent = kind => { if (kind !== "sync-core-bytes" && kind !== "sync-state") contentGeneration++; };
	let asideCounter = 0;
	const setAsideBytes = async (stem, ext, bytes) => {
		if (bytes == null) return null;
		let target;
		do { target = `${stem}.${clock()}-${++asideCounter}${ext}`; }
		while (await readBytes(target) != null);
		admissionGuard?.();
		await store.write(target, bytes);
		if (!equal(bytes, await readBytes(target))) throw fail('verify', 'The notes folder did not keep the bytes written to ' + target + '.');
		return target;
	};
	const deletion = createDeleteIntent(store, {admissionGuard, setAside: (_name, bytes) => setAsideBytes('.rapier-delete.damaged', '.bin', bytes)}); let armedGeneration = null, armedReceipt = null, armedOwnerKey = null, armedCapacity = 0, lastPublishedGen = -1, lastPublishedSize = -1;
	const tryArmDeletion = async (index, force = false, knownSize = -1) => {
		if (!deletion || !index.deleteOwner) return false;
		const gen = folderGeneration(index), ownerKey = incarnation + ':' + index.deleteOwner, genKey = ownerKey + ':' + gen;
		if (!force && armedGeneration === genKey && indexReceipt && armedReceipt && equal(indexReceipt, armedReceipt)) return true;
		const size = knownSize >= 0 ? knownSize : !index.ownerNotice && gen === lastPublishedGen && lastPublishedSize >= 0 ? lastPublishedSize : exactBytes(serializeIndex(index)).length;
		const needed = Math.max(4096, size * 2 + 8192);
		if (!force && armedOwnerKey === ownerKey && armedCapacity >= needed) {
			armedGeneration = genKey; armedReceipt = indexReceipt?.slice() ?? null;
			return true;
		}
		const key = genKey + ':' + size;
		if (!force && armedGeneration === key) { armedGeneration = genKey; armedReceipt = indexReceipt?.slice() ?? null; return true; }
		try {
			const cap = await deletion.arm(index, size);
			if (cap) {
				armedGeneration = genKey; armedReceipt = indexReceipt?.slice() ?? null;
				armedOwnerKey = ownerKey; armedCapacity = typeof cap === 'number' ? cap : needed;
				return true;
			}
		} catch (_) {}
		return false;
	};

	if (!store || !['read', 'write', 'remove', 'list'].every(name => typeof store[name] === 'function')) throw fail('store', 'The notes owner needs a complete file store.');
	if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw fail('timeout', 'The owner wait must be bounded.');
	const isShared = () => typeof shared === 'function' ? !!shared() : !!shared;
	let localTail = Promise.resolve(), closed = false, incarnation = crypto.randomUUID(), syncStateStamp = 1;
	const openingNotes = new Map(), deletionSteps = new Map();
	const keepDeletion = file => !!deleteKeep?.(file) || (openingNotes.get(file) || 0) > 0;
	const admitOpen = async file => {
		while (deletionSteps.has(file)) await deletionSteps.get(file);
		if (closed) throw fail('closed', 'The notes owner is closed.');
		openingNotes.set(file, (openingNotes.get(file) || 0) + 1);
		let released = false;
		return () => {
			if (released) return; released = true;
			const left = openingNotes.get(file) - 1;
			if (left) openingNotes.set(file, left); else openingNotes.delete(file);
		};
	};
	const deletionAdmission = async (file, run, deferred) => {
		if (keepDeletion(file)) {
			if (deferred) return deferred();
			throw fail('delete-pending', 'This note is open or opening. Its deletion is still pending.');
		}
		if (deletionSteps.has(file)) throw fail('delete-pending', 'This note already has a deletion in progress.');
		const {promise: stepPromise, resolve: finish} = Promise.withResolvers();
		deletionSteps.set(file, stepPromise);
		try { return await run(); }
		finally { deletionSteps.delete(file); finish(); }
	};
	const receive = event => {
		const value = event?.data;
		if (value?.type !== 'rapier-notes-commit' || typeof value.scope !== 'string' || !Number.isSafeInteger(value.generation) || value.generation < 0) return;
		if (value.kind === 'restore') incarnation = crypto.randomUUID();
		onInvalidate({scope: value.scope, generation: value.generation, changed: Array.isArray(value.changed) ? value.changed.filter(isNoteFile) : []});
	};
	channel?.addEventListener?.('message', receive);
	const readBytes = async file => { const value = await store.read(file); return value == null ? null : exactBytes(value); };
	const receiptFrom = async (index, id) => {
		const rows = assertImportReferences(index).filter(row => row.id === id);
		if (typeof id !== 'string' || rows.length !== 1) throw fail('import-undo', 'This import record is absent or duplicated: ' + String(id) + '. Nothing was undone.');
		return readImportReceiptFile(rows[0], readBytes);
	};
	const removalDigest = file => isNestedFile(file) ? storedFileDigest(store, file) : readBytes(file).then(digestOf);
	const listAllFiles = async () => {
		const files = [];
		for (const prefix of ['', 'files', 'thumbs', 'imports', 'history/manifests', 'history/texts', 'history/blobs'])
			for (const name of await store.list(prefix)) files.push(prefix && prefix !== 'files' ? prefix + '/' + name : name);
		return files;
	};
	const snapshotFiles = async () => (await listAllFiles()).filter(file => !isStagingFile(file));
	const historyPath = path => {
		const clean = String(path || '').replace(/^history\//, '');
		if (!/^(?:manifests|texts|blobs)\/[A-Za-z0-9][A-Za-z0-9._!-]{0,127}$/.test(clean)) throw fail('history', 'this is not a path inside the note history');
		return 'history/' + clean;
	};
	const assertRestore = ({replace = false} = {}) => {
		if (replace === true && store.exactRestoreReplace === false)
			throw fail('delete-unavailable', 'Exact restore needs an empty Notes folder. Existing files were kept; use Add backup.');
	};
	const emptyDestination = async () => {
		if ((await snapshotFiles()).some(file => file !== NOTES_INDEX_FILE)) throw fail('occupied', 'Exact restore needs an empty Notes folder. Existing files were kept; use Add backup.');
		const bytes = await readBytes(NOTES_INDEX_FILE);
		if (bytes != null) {
			const raw = parseJSON(decode(bytes)), clean = copy(raw);
			if (clean.deleteOwner === clean.folderDeviceId) delete clean.deleteOwner;
			delete clean.folderDeviceId; delete clean.folderGeneration;
			if (clean.ownerNotice?.kind === 'identity' && clean.ownerNotice.generation === folderGeneration(raw) && Array.isArray(clean.ownerNotice.changed) && clean.ownerNotice.changed.length === 0) delete clean.ownerNotice;
			if (clean.noteCounters && Object.keys(clean.noteCounters).length === 0) delete clean.noteCounters;
			const baseline = emptyIndex();
			if (Object.keys(clean).some(key => !own(baseline, key)) || Object.keys(baseline).some(key => JSON.stringify(clean[key] ?? baseline[key]) !== JSON.stringify(baseline[key])))
				throw fail('occupied', 'This Notes folder already has saved metadata. It was kept; use Add backup.');
		}
	};
	let indexReceipt = null, indexReading = null, indexParses = 0, indexCopies = 0;
	const verifiedIdSet = new WeakSet(), trashFreeSet = new WeakSet(), cleanOrderSet = new WeakSet();
	const hasValidCleanOrder = index => {
		if (cleanOrderSet.has(index)) return true;
		const ns = index.folderDeviceId;
		if (typeof ns !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(ns)) return false;
		const next = index.noteCounters?.[ns] ?? 1;
		if (!Number.isSafeInteger(next) || next < 1) return false;
		const entries = Object.values(index.notes);
		for (let i = 0; i < entries.length; i++) if (!entries[i]?.order) return false;
		if (isImmutableJSON(index)) cleanOrderSet.add(index);
		return true;
	};
	const freezeReading = root => markImmutableJSON(root);
	const frozen0Tombstones = index => index.tombstones && typeof index.tombstones === 'object' ? index.tombstones : {};
	const hasUniqueValidIds = index => {
		if (verifiedIdSet.has(index)) return true;
		const entries = Object.values(index.notes), seen = new Set();
		for (let i = 0; i < entries.length; i++) {
			const id = entries[i]?.id;
			if (!validNoteId(id) || seen.has(id)) return false;
			seen.add(id);
		}
		if (isImmutableJSON(index)) verifiedIdSet.add(index);
		return true;
	};
	const isTrashFree = index => {
		if (trashFreeSet.has(index)) return true;
		if (index.tombstones && Object.keys(index.tombstones).length) return false;
		const entries = Object.values(index.notes);
		for (let i = 0; i < entries.length; i++) if (entries[i]?.trashed) return false;
		if (isImmutableJSON(index)) trashFreeSet.add(index);
		return true;
	};
	const sameNoteListing = (notesMap, listing) => {
		let noteCount = 0;
		for (let i = 0; i < listing.length; i++) {
			const name = listing[i];
			if (!isNoteFile(name)) continue;
			if (!own(notesMap, name)) return false;
			noteCount++;
		}
		return noteCount === Object.keys(notesMap).length;
	};
	const shallowIndex = (src, mutableFile = null) => {
		let notes;
		if (mutableFile === false) notes = src.notes;
		else {
			notes = inheritJSON({...src.notes, ...(mutableFile && own(src.notes, mutableFile) ? {[mutableFile]: copy(src.notes[mutableFile])} : {})}, src.notes);
			if (typeof mutableFile === 'string' && own(src.notes, mutableFile)) registerSingleKeySplice(notes, src.notes, mutableFile);
		}
		return inheritJSON({...src, sections: copy(src.sections), collapsed: copy(src.collapsed), notes}, src);
	};
	const parseCachedIndex = bytes => {
		if (indexReading && equal(bytes, indexReading.bytes)) return indexReading.index;
		indexParses++;
		let text = null;
		if (bytes != null) { try { text = decode(bytes); } catch (_) { throw fail('corrupt', 'The notes index is not UTF-8 text.'); } }
		const index = freezeReading(parseIndex(text));
		if (!index.ownerNotice && bytes) { lastPublishedGen = folderGeneration(index); lastPublishedSize = bytes.length; }
		indexReading = {bytes: bytes?.slice() ?? null, index, digest: null, canonical: false, sortedFiles: Object.freeze(Object.keys(index.notes).sort())}; giveNames(index.notes);
		return index;
	};
	const readIndex = async (immutable = false) => {
		const bytes = await readBytes(NOTES_INDEX_FILE); indexReceipt = bytes;
		if (bytes == null && (await store.list()).includes(NOTES_INDEX_FILE)) throw fail('changed', 'The listed notes index could not be read. The folder changed or its handle is stale; nothing was rebuilt.');
		const frozen = parseCachedIndex(bytes);
		if (!immutable) indexCopies++;
		return immutable ? frozen : copy(frozen);
	};
	const readBodies = async (files, requested) => {
		const present = new Set(files), bodies = new Map();
		for (const file of requested) {
			if (!present.has(file)) throw fail('changed', 'The requested note is no longer in the folder: ' + file + '.');
			const bytes = await readBytes(file);
			if (bytes == null) throw fail('changed', 'The notes folder changed while being read.');
			bodies.set(file, bytes);
		}
		return bodies;
	};
	const writeVerified = async (file, bytes, knownDigest = null) => {
		if (syncStateFile(file) || file === OWNER_JOURNAL_FILE) syncStateStamp++;
		const digest = file === NOTES_INDEX_FILE ? knownDigest || await sha256(bytes) : null;
		if (file !== NOTES_INDEX_FILE && !file.startsWith(".") && !file.startsWith("history/")) contentGeneration++;
		await store.write(file, bytes);
		const actual = await readBytes(file);
		if (digest ? !equal(actual, bytes) && await digestOf(actual) !== digest : !equal(actual, bytes)) throw fail('verify', 'The notes folder did not keep the bytes written to ' + file + '.');
		if (file === NOTES_INDEX_FILE) indexReceipt = actual;
	};
	const readJournal = async () => {
		const bytes = await readBytes(OWNER_JOURNAL_FILE);
		if (bytes == null) return null;
		let journal;
		try { journal = parseJSON(decode(bytes)); } catch (_) { throw fail('corrupt', 'The pending notes journal is unreadable; its files were kept.'); }
		if (!jsonObject(journal) || journal.version !== 2 || own(journal, 'after')) throw fail('corrupt', 'The pending notes journal has an unreadable version; its files were kept.');
		return journal;
	};
	const DELTA_TOKEN = '"\\u0000__RAPIER_DELTA__\\u0000"';
	const journalBytes = journal => {
		if (journal._baseJson && journal.publicationDigest !== undefined && journal._baseStaging === journal.staging && !journal.exactIndex) {
			return exactBytes(journal._baseJson.slice(0, -1) + ',"publicationDigest":' + JSON.stringify(journal.publicationDigest) + '}');
		}
		const saved = {...journal};
		delete saved.after; delete saved._idsPrechecked; delete saved._advanceReading; delete saved._baseJson; delete saved._baseStaging;
		let json;
		if (saved.delta !== undefined && !saved.exactIndex) {
			const deltaJson = stringifyJSON(saved.delta);
			const shell = JSON.stringify({...saved, delta: '\u0000__RAPIER_DELTA__\u0000'});
			const at = shell.indexOf(DELTA_TOKEN);
			json = at >= 0 ? shell.slice(0, at) + deltaJson + shell.slice(at + DELTA_TOKEN.length) : stringifyJSON(saved);
		} else {
			json = stringifyJSON(saved);
		}
		if (saved.publicationDigest === undefined && !saved.exactIndex) {
			journal._baseJson = json;
			journal._baseStaging = saved.staging;
		}
		return exactBytes(json);
	};
	const writeJournal = journal => { bumpContent(journal?.kind); return writeVerified(OWNER_JOURNAL_FILE, journalBytes(journal)); };
	const clearJournal = async () => {
		syncStateStamp++;
		await store.remove(OWNER_JOURNAL_FILE);
		if (await readBytes(OWNER_JOURNAL_FILE) != null) throw fail('verify', 'The completed notes journal could not be retired.');
	};
	const notice = (scope, index, changed, kind) => {
		if (kind === 'restore') incarnation = crypto.randomUUID();
		const message = {type: 'rapier-notes-commit', scope, generation: folderGeneration(index), changed: [...new Set(changed)].sort(), kind};
		try { channel?.postMessage(message); return {sent: !!channel}; }
		catch (error) { return {sent: false, error: String(error?.message || error)}; }
	};
	const pending = new Set();
	const pendingChanged = () => { try { onPending?.(pending.size); } catch (_) {} };
	const settle = async () => {
		let failed;
		while (pending.size) for (const result of await Promise.allSettled([...pending]))
			if (result.status === 'rejected') failed ||= result.reason;
		if (failed) throw failed;
	};
	async function acquire(scope, options) {
		const {promise: completion, resolve, reject} = Promise.withResolvers();
		completion.catch(() => {});
		pending.add(completion); pendingChanged();
		const done = (error, failed = false) => {
			pending.delete(completion);
			if (failed) reject(error); else resolve();
			pendingChanged();
		};
		try {
			const lease = await acquireLease(scope, options);
			let released;
			return {...lease, release: () => released || (released = (async () => {
				try { const result = await lease.release(); done(); return result; }
				catch (error) { done(error, true); throw error; }
			})())};
		} catch (error) { done(error, true); throw error; }
	}
	async function acquireLease(scope, {deletePressure = false} = {}) {
		if (closed) throw fail('closed', 'The notes owner is closed.');
		if (typeof scope !== 'string' || !scope) throw fail('scope', 'A notes folder needs a stable lock scope.');
		if (store.writable === false && !store.reclaimable && !deletion) throw fail('read-only', store.reason || 'These notes are read-only here.');
		if (isShared() && !channel?.postMessage) throw fail('read-only', 'Shared notes need their commit notification channel before this writer can open them.');
		if (isShared() && !locks?.request) throw fail('read-only', notesHostWords().native ? 'This device cannot coordinate writes to shared notes. Reading and backup remain available.' : 'This browser cannot coordinate writes to shared notes. Open them in a browser with Web Locks; reading and backup remain available.');
		let settled, granted = false, releaseStarted = false, released = false;
		const {promise: held, resolve: unlock} = Promise.withResolvers();
		if (isShared() && locks?.request) {
			const previous = localTail;
			localTail = previous.catch(() => {}).then(() => held);
			await previous.catch(() => {});
			const abort = new AbortController();
			const {promise: admission, resolve: ready, reject: refuse} = Promise.withResolvers();
			const name = 'rapier-notes:' + scope; let timer, turns = 0, over = false;
			const look = async () => {
				const held = locks.query && ++turns < 20 ? (await locks.query().catch(() => null))?.held : null;
				if (granted || over) return;
				if (held && !held.some(lock => lock.name === name)) timer = timers.setTimeout(look, timeoutMs); else abort.abort();
			};
			timer = timers.setTimeout(look, timeoutMs);
			settled = Promise.resolve().then(() => locks.request(name, {mode: 'exclusive', signal: abort.signal}, async lock => {
				if (!lock) throw heldElsewhere();
				granted = true; timers.clearTimeout(timer); ready(); await held;
			})).catch(error => {
				if (!granted) refuse(error?.name === 'AbortError' ? heldElsewhere() : error);
				else throw error;
			}).finally(() => { over = true; timers.clearTimeout(timer); });
			try { await admission; } catch (error) { unlock(); throw error; }
		} else {
			const previous = localTail;
			localTail = previous.catch(() => {}).then(() => held);
			await previous.catch(() => {}); granted = true; settled = localTail;
		}
		let pressureOnly = !!(deletePressure && deletion);
		try {
			if (deletion) {
				let state = null;
				try { state = await deletion.read(await readIndex(true)); } catch (error) { if (!['corrupt', 'delete-corrupt', 'delete-custody', 'delete-owner'].includes(error?.code)) throw error; }
				if (state?.record && state.record.phase !== 'idle') pressureOnly = true;
			}
			if (!pressureOnly) {
				try { await store.recoverIntakes?.(); if (store.prepare && !await store.prepare()) throw fail('read-only', store.reason || 'These notes are read-only here.'); }
				catch (error) { if (deletion && (error?.name === 'QuotaExceededError' || error?.code === 'storage-full')) pressureOnly = true; else throw error; }
			}
		}
		catch (error) { unlock(); await settled; throw error; }
		const active = () => { if (!granted || released) throw fail('released', 'This notes transaction no longer owns the folder.'); };
		let dirty = null, lastDropped = [], lastKept = [];
		const canonicalRows = journal => {
			if (journal.canonical === undefined) return [];
			if (!Array.isArray(journal.canonical) || !journal.canonical.length) throw fail('corrupt', 'The canonical publication is unreadable.');
			const seen = new Set();
			for (const row of journal.canonical) {
				if (!row || !isNoteFile(row.file) || !validNoteId(row.id) || seen.has(row.id) ||
					row.history !== 'history/' + manifestName(row.id) || !/^[a-f0-9]{64}$/.test(row.ledger)) throw fail('corrupt', 'The canonical publication has no exact identity.');
				seen.add(row.id);
			}
			return journal.canonical;
		};
		const verifyCanonical = async (journal, index, preparation) => {
			const verify = async row => {
				if (index.notes[row.file]?.id !== row.id || index.notes[row.file]?.canonicalHistory !== row.ledger) throw fail('changed', 'The note identity changed during canonical publication. Its pending save was kept.');
				const body = await readBytes(row.file), history = await readBytes(row.history);
				if (!body || !history) throw fail('changed', 'The note and its history have not both landed. The pending save was kept.');
				const proved = preparation.parseCanonical(history, {noteId: row.id, now: clock(), text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(body)});
				if (proved.ledger.sha256 !== row.ledger) throw fail('changed', 'The canonical history changed during publication. Its pending save was kept.');
			};
			const rows = canonicalRows(journal);
			if (sideBySide(journal)) await mapImportBatch(rows, verify);
			else for (const row of rows) await verify(row);
		};
		const saveStages = journal => {
			if (journal.staging === undefined) return [];
			const stages = new Map();
			for (const row of journal.writes) {
				if (!jsonObject(row)) throw fail('corrupt', 'The pending save file record is unreadable.');
				if (row.stage === undefined) continue;
				fileName(row.file);
				if (!(isNoteFile(row.file) || row.file.startsWith('history/') || isNestedFile(row.file)) || !/^[a-f0-9]{64}$/.test(row.digest) || (row.stage !== saveStageName(row.digest) && !(journal.kind === 'canonical-recovery' && row.stage === '.rapier-rename-stage-' + row.digest + '.tmp')) ||
					row.data !== undefined || !Number.isSafeInteger(row.size) || row.size < 0 || stages.has(row.stage) && stages.get(row.stage).size !== row.size)
					throw fail('corrupt', 'The pending save stage has no exact byte identity.');
				stages.set(row.stage, row);
			}
			if (!stages.size) throw fail('corrupt', 'The pending save has no staged bytes.');
			return [...stages.values()];
		};
		const deletedSince = async (journal, row) => {
			const proof = row.before != null && row.caseSource === undefined && (Array.isArray(journal.canonical) ? journal.canonical : []).find(one => one?.file === row.file);
			return !!proof && validNoteId(proof.id) && await readBytes('history/' + manifestName(proof.id)) == null;
		};
		const placeWords = async (journal, index) => {
			for (const row of journal.writes) {
				if (typeof row?.file !== 'string' || !isNoteFile(row.file)) continue;
				let bytes = null;
				try { bytes = row.stage ? await readBytes(row.stage) : unpack(row.data); } catch (_) {}
				if (bytes == null || await digestOf(bytes) !== row.digest) continue;
				const proof = (Array.isArray(journal.canonical) ? journal.canonical : []).find(one => one?.file === row.file), history = proof && journal.writes.find(one => one.file === proof.history);
				const past = history && await digestOf(await readBytes(history.file));
				if (history && past !== (history.before ?? null) && past !== history.digest) continue;
				const file = proof && Object.keys(index.notes).find(name => index.notes[name].id === proof.id) || row.file, held = await digestOf(await readBytes(file));
				if (held === row.digest || held == null && await deletedSince(journal, row)) continue;
				if (held == null || held === row.before) { await writeVerified(file, bytes, row.digest); continue; }
				const name = keptFileName(file, [...new Set([...(await store.list()).filter(isNoteFile), ...Object.keys(index.notes)])], {ascii: store.ascii});
				await writeVerified(name, bytes, row.digest); lastKept.push({file, name});
			}
		};
		const wholeRows = bytes => {
			const text = new TextDecoder().decode(bytes);
			return {kind: /"kind":"([a-z-]+)"/.exec(text)?.[1], writes: (text.match(/\{"file":"(?:[^"\\]|\\.)*"[^{}]*\}/g) || []).flatMap(row => { try { return [parseJSON(row)]; } catch (_) { return []; } })};
		};
		const retireSaveStages = async journal => {
			for (const row of saveStages(journal)) {
				const bytes = await readBytes(row.stage);
				if (bytes == null) continue;
				if (bytes.length !== row.size || await digestOf(bytes) !== row.digest) throw fail('changed', 'A staged save changed. Its bytes and the pending journal were kept.');
				await store.remove(row.stage);
				if (await readBytes(row.stage) != null) throw fail('verify', 'The saved note stage could not be retired.');
			}
		};
		const flushNotice = async (index, returnImmutable = false) => {
			const pending = index.ownerNotice;
			if (!pending) return {index, notice: null};
			if (pending.generation !== folderGeneration(index) || !Array.isArray(pending.changed)) throw fail('corrupt', 'The notes commit notice is not readable.');
			const sent = notice(scope, index, pending.changed, pending.kind);
			if (sent.sent || !isShared()) {
				const prevReading = indexReading;
				const acknowledged = shallowIndex(index, false); delete acknowledged.ownerNotice;
				try {
					const ackBytes = exactBytes(serializeIndex(acknowledged));
					await writeVerified(NOTES_INDEX_FILE, ackBytes);
					lastPublishedGen = folderGeneration(acknowledged); lastPublishedSize = ackBytes.length;
					if (prevReading && prevReading.index.folderGeneration === acknowledged.folderGeneration) {
						const nextFrozen = inheritJSON({...prevReading.index}, prevReading.index);
						delete nextFrozen.ownerNotice;
						freezeReading(nextFrozen);
						if (verifiedIdSet.has(prevReading.index)) verifiedIdSet.add(nextFrozen);
						if (trashFreeSet.has(prevReading.index)) trashFreeSet.add(nextFrozen);
						if (cleanOrderSet.has(prevReading.index)) cleanOrderSet.add(nextFrozen);
						indexReading = {bytes: ackBytes.slice(), index: nextFrozen, digest: null, canonical: true, sortedFiles: prevReading.sortedFiles};
					}
					const latest = indexReading?.index && indexReading.index.folderGeneration === acknowledged.folderGeneration ? indexReading.index : acknowledged;
					index = returnImmutable ? latest : copy(latest);
				}
				catch (error) {
					index = await readIndex();
					return {index, notice: {...sent, acknowledged: false, error: String(error?.message || error)}};
				}
			}
			return {index, notice: sent};
		};
		const publish = async (index, changed, kind, ours = false, journal = null, preparation = null, admissionGuard = null) => {
			if (deletion && index.folderDeviceId && !index.deleteOwner) index.deleteOwner = index.folderDeviceId;
			const publishBytes = async () => {
				const prevReading = indexReading;
				let pureAppendCount = -1;
				if (journal?._advanceReading && !journal.exactIndex && journal.delta.notes.length > 0 && prevReading?.index?.notes && journal.delta.notes.every(r => r.beforeId === null && r.entry !== null)) {
					const prevNotes = prevReading.index.notes, prevKeys = Object.keys(prevNotes), curKeys = Object.keys(index.notes);
					if (curKeys.length === prevKeys.length + journal.delta.notes.length) {
						let prefixMatches = true;
						for (let i = 0; i < prevKeys.length; i++) {
							const k = prevKeys[i];
							if (curKeys[i] !== k || index.notes[k] !== prevNotes[k]) { prefixMatches = false; break; }
						}
						if (prefixMatches) {
							pureAppendCount = prevKeys.length;
							for (let i = pureAppendCount; i < curKeys.length; i++) {
								const f = curKeys[i];
								index.notes[f] = freezeReading(cleanEntry(copy(index.notes[f])));
							}
							freezeReading(index.notes);
							registerAppendSplice(index.notes, prevNotes, pureAppendCount);
						}
					}
				}
				const bytes = exactBytes(serializeIndex(index));
				if (journal) {
					journal.publicationDigest = await sha256(bytes); await writeJournal(journal);
					const currentSidecar = await readBytes(NOTES_INDEX_FILE);
					if ((prevReading?.digest === journal.baseDigest && equal(currentSidecar, prevReading.bytes) ? prevReading.digest : await digestOf(currentSidecar)) !== journal.baseDigest)
						throw fail('changed', 'The folder metadata changed before publication. Its bytes and the pending save were kept.');
				}
				if (journal) await verifyCanonical(journal, index, preparation);
				const publicationDigest = journal?.publicationDigest || (admissionGuard ? await sha256(bytes) : null);
				admissionGuard?.();
				await writeVerified(NOTES_INDEX_FILE, bytes, publicationDigest);
				bumpContent(kind);
				if (!index.ownerNotice) { lastPublishedGen = folderGeneration(index); lastPublishedSize = bytes.length; }
				if (journal?._advanceReading && !journal.exactIndex && !index.ownerNotice && !index.missingFiles && prevReading?.bytes && prevReading.digest === journal.baseDigest) {
					let nextNotes, noteKeys = null;
					if (!journal.delta.notes.length) {
						nextNotes = prevReading.index.notes;
					} else if (journal.delta.notes.length === 1 && journal.delta.notes[0].entry !== null && journal.delta.notes[0].beforeId !== null && own(prevReading.index.notes, journal.delta.notes[0].file)) {
						const f = journal.delta.notes[0].file;
						const frozenEntry = freezeReading(cleanEntry(copy(index.notes[f])));
						nextNotes = inheritJSON({...prevReading.index.notes, [f]: frozenEntry}, prevReading.index.notes);
						registerSingleKeySplice(nextNotes, prevReading.index.notes, f);
					} else if (pureAppendCount >= 0) {
						nextNotes = index.notes;
						noteKeys = Object.keys(index.notes);
					} else {
						const changedFrozen = new Map();
						for (const row of journal.delta.notes) {
							if (row.entry !== null && own(index.notes, row.file)) changedFrozen.set(row.file, freezeReading(cleanEntry(copy(index.notes[row.file]))));
						}
						nextNotes = {}; noteKeys = Object.keys(index.notes);
						for (let i = 0; i < noteKeys.length; i++) {
							const f = noteKeys[i];
							nextNotes[f] = changedFrozen.get(f) ?? prevReading.index.notes[f];
						}
					}
					let nextFrozen;
					if (!journal.delta.root.length) {
						nextFrozen = inheritJSON({...prevReading.index, notes: nextNotes, folderGeneration: index.folderGeneration, ...(index.deleteOwner ? {deleteOwner: index.deleteOwner} : {})}, prevReading.index);
						delete nextFrozen.ownerNotice;
					} else {
						nextFrozen = {};
						for (const k of Object.keys(index)) {
							if (k === 'ownerNotice' || index[k] === undefined) continue;
							if (k === 'notes') nextFrozen.notes = nextNotes;
							else if (k === 'sections') nextFrozen.sections = copy(index.sections);
							else if (k === 'collapsed') nextFrozen.collapsed = copy(index.collapsed);
							else { nextFrozen[k] = copy(index[k]); inheritJSONField(nextFrozen, k, index); }
						}
					}
					freezeReading(nextFrozen);
					if (!journal.delta.root.length && journal.delta.notes.length <= 1) {
						indexSingleNoteSteps.set(nextFrozen, {base: prevReading.index, file: journal.delta.notes[0]?.file ?? null});
					}
					if (verifiedIdSet.has(prevReading.index) && journal.delta.notes.every(r => r.entry !== null && r.beforeId === r.id)) verifiedIdSet.add(nextFrozen);
					if (trashFreeSet.has(prevReading.index) && journal.delta.notes.every(r => !r.entry?.trashed)) trashFreeSet.add(nextFrozen);
					const sameNames = journal.delta.notes.every(r => r.entry !== null && r.beforeId !== null);
					let nextSortedFiles;
					if (sameNames && prevReading.sortedFiles) nextSortedFiles = prevReading.sortedFiles;
					else if (pureAppendCount >= 0 && prevReading.sortedFiles) {
						const prevS = prevReading.sortedFiles, addedS = noteKeys.slice(pureAppendCount).sort();
						const merged = new Array(prevS.length + addedS.length);
						let pi = 0, ai = 0, mi = 0;
						while (pi < prevS.length && ai < addedS.length) merged[mi++] = prevS[pi] < addedS[ai] ? prevS[pi++] : addedS[ai++];
						while (pi < prevS.length) merged[mi++] = prevS[pi++];
						while (ai < addedS.length) merged[mi++] = addedS[ai++];
						nextSortedFiles = Object.freeze(merged);
					} else nextSortedFiles = Object.freeze((noteKeys || Object.keys(index.notes)).toSorted());
					if (pureAppendCount >= 0 && prevReading.byId) {
						const nextById = new Map(prevReading.byId);
						for (let i = pureAppendCount; i < noteKeys.length; i++) {
							const f = noteKeys[i], e = nextNotes[f];
							nextById.set(e.id, {file: f, entry: e});
						}
						indexReading = {bytes: indexReceipt.slice(), index: nextFrozen, digest: publicationDigest, canonical: true, sortedFiles: nextSortedFiles, byId: nextById};
					} else {
						indexReading = {bytes: indexReceipt.slice(), index: nextFrozen, digest: publicationDigest, canonical: true, sortedFiles: nextSortedFiles};
					}
				}
				if (journal) {
					await verifyCanonical(journal, index, preparation);
					await retireSaveStages(journal);
					await clearJournal();
				}
			};
			const pending = {generation: folderGeneration(index), changed: [...new Set(changed)].sort(), kind};
			if (!ours) {
				index.ownerNotice = pending;
				await publishBytes();
				return flushNotice(index);
			}
			const sent = notice(scope, index, changed, kind);
			if (sent.sent || !isShared()) delete index.ownerNotice; else index.ownerNotice = pending;
			await publishBytes();
			return {index, notice: sent};
		};
		const commitIndex = async (next, {changed = [], kind = 'metadata', reconcileFiles = false, admissionGuard = null} = {}) => {
			active();
			if (pressureOnly) {
				const state = await deletion.read(await readIndex());
				if (state.record && state.record.phase !== 'idle') throw fail('delete-pending', 'Only the pending deletion can write until its checkpoint is complete.');
				if (store.prepare && !await store.prepare()) throw fail('read-only', store.reason || 'These notes are read-only here.');
				pressureOnly = false;
			}
			const before = await readIndex();
			if (await readJournal()) throw fail('pending', 'Repair the pending notes transaction before writing metadata.');
			if (folderGeneration(next) !== folderGeneration(before)) throw fail('stale', 'The notes folder changed; reload it before saving.');
			let index = copy(next);
			const present = (await store.list()).filter(isNoteFile);
			if (reconcileFiles) {
				const fixed = repairListing(index, present, clock);
				index = fixed.index; changed = [...changed, ...fixed.added, ...fixed.dropped];
			}
			if (!index.notes || Object.keys(index.notes).length !== present.length || present.some(file => !own(index.notes, file))) throw fail('plan', 'A metadata commit must describe every file currently in the folder.');
			index.folderGeneration = folderGeneration(before) + 1;
			if (!Number.isSafeInteger(index.folderGeneration)) throw fail('generation', 'The notes folder generation is exhausted.');
			return publish(index, changed, kind, false, null, null, admissionGuard);
		};
		const commitPressure = async (next, {file, baseDigest, kind}) => {
			active();
			if (await readJournal()) throw fail('pending', 'A pending save keeps custody of this folder. Finish it before deleting.');
			const before = await readIndex(true), prevReading = indexReading;
			if (await digestOf(indexReceipt) !== baseDigest) throw fail('delete-pending', 'The index changed before the deletion checkpoint. Its bytes were kept.');
			const present = (await store.list()).filter(isNoteFile);
			const listingUnchanged = sameNoteListing(next.notes, present);
			let index = listingUnchanged ? shallowIndex(next) : repairListing(shallowIndex(next), present, clock).index;
			if (listingUnchanged) delete index.missingFiles;
			admitIdentities(index, index.folderDeviceId);
			index.folderGeneration = folderGeneration(before) + 1;
			if (!Number.isSafeInteger(index.folderGeneration)) throw fail('generation', 'The folder generation is exhausted.');
			index.ownerNotice = {generation: index.folderGeneration, changed: [file], kind};
			let nextFrozenNotes = null;
			if (prevReading && listingUnchanged && !index.missingFiles) {
				if (own(index.notes, file) && index.notes[file] !== prevReading.index.notes[file]) {
					index.notes[file] = freezeReading(cleanEntry(parseJSON(stringifyJSON(index.notes[file]))));
				}
				registerSingleKeySplice(index.notes, prevReading.index.notes, file);
				nextFrozenNotes = freezeReading(index.notes);
			}
			const bytes = exactBytes(serializeIndex(index));
			if (!await deletion.api.checkpoint(bytes, baseDigest)) throw fail('delete-pending', 'The deletion checkpoint changed before publication.');
			if (!equal(bytes, await readBytes(NOTES_INDEX_FILE))) throw fail('delete-pending', 'The deletion checkpoint could not be verified.');
			bumpContent(kind);
			indexReceipt = bytes; dirty = notice(scope, index, [file], kind);
			if (prevReading && nextFrozenNotes) {
				const nextFrozen = freezeReading(inheritJSON({
					...prevReading.index,
					notes: nextFrozenNotes,
					folderGeneration: index.folderGeneration,
					ownerNotice: copy(index.ownerNotice),
					...(index.noteCounters ? {noteCounters: copy(index.noteCounters)} : {}),
					...(index.tombstones ? {tombstones: copy(index.tombstones)} : {}),
					...(index.deleteCheckpoint ? {deleteCheckpoint: copy(index.deleteCheckpoint)} : {}),
				}, prevReading.index));
				if (verifiedIdSet.has(prevReading.index)) verifiedIdSet.add(nextFrozen);
				if (cleanOrderSet.has(prevReading.index)) cleanOrderSet.add(nextFrozen);
				const sortedFiles = own(nextFrozenNotes, file) ? prevReading.sortedFiles : Object.freeze(prevReading.sortedFiles.filter(f => f !== file));
				indexReading = {bytes: bytes.slice(), index: nextFrozen, digest: null, canonical: true, sortedFiles};
			}
			return {index, notice: dirty};
		};
		const pressureDelete = deletion ? async args => {
			active();
			if (await readJournal()) throw fail('pending', 'Finish the pending save before deleting.');
			if (!args.index.deleteOwner) {
				const armed = await commitIndex(inheritJSON({...args.index, deleteOwner: args.index.folderDeviceId}, args.index), {kind: 'delete-arm'});
				args = {...args, index: armed.index}; await tryArmDeletion(armed.index);
			}
			const baseReceipt = indexReceipt?.slice();
			const verifiedBaseIndex = Boolean(baseReceipt && indexReading?.canonical && args.index === indexReading.index && equal(baseReceipt, indexReading.bytes));
			const admit = () => admitPressureTrash({...args, store, intent: deletion, commit: commitPressure, keep: keepDeletion, baseReceipt, verifiedBaseIndex, admission: deletionAdmission});
			let result;
			try { result = await admit(); }
			catch (error) {
				if (!['delete-unarmed', 'delete-capacity'].includes(error.code)) throw error;
				const current = await readIndex(), state = await deletion.read(current);
				if (state.record && state.record.phase !== 'idle') throw error;
				let armed = false;
				try { if (!store.prepare || await store.prepare()) armed = await tryArmDeletion(current, true); } catch (_) {}
				if (!armed) throw error;
				result = await admit();
			}
			try { if (!store.prepare || await store.prepare()) { pressureOnly = false; await tryArmDeletion(result.index, false, indexReceipt ? indexReceipt.length : -1); } } catch (_) {}
			return result;
		} : null;
		const rescueCanonical = async (index, journal, current, preparation) => {
			const published = !!journal.publicationDigest && journal.publicationDigest === current;
			if (journal.exactIndex || journal.staging === 'preparing' || !published && (!WORD_KINDS.includes(journal.kind) || journal.removes.length)) return null;
			const conflicts = (await mapImportBatch(canonicalRows(journal), async proof => {
				let row = journal.writes.find(row => row.file === proof.file);
				if (!row) {
					if (!published) return;
					const proved = preparation.parseCanonical(await readBytes(proof.history), {noteId: proof.id, now: clock()});
					if (proved.ledger.sha256 !== proof.ledger) throw fail('changed', 'The published canonical history changed. Its files were kept.');
					const intended = exactBytes(proved.text);
					row = {file: proof.file, before: null, digest: await digestOf(intended), data: pack(intended)};
				}
				const bytes = await readBytes(row.file), digest = await digestOf(bytes);
				if (digest !== row.digest && (published || digest !== row.before)) return {proof, row, bytes, digest};
			})).filter(Boolean);
			if (!conflicts.length) return null;
			if (!published && (journal.baseGeneration !== folderGeneration(index) || current !== journal.baseDigest)) return null;
			if (published && folderGeneration(index) !== journal.generation) throw fail('corrupt', 'The published save names a different generation.');
			const payloads = new Map();
			const payload = async row => {
				if (!row) throw fail('corrupt', 'The pending canonical save has no history bytes.');
				if (payloads.has(row.file)) return payloads.get(row.file);
				let bytes = row.stage ? await readBytes(row.stage) : unpack(row.data);
				if (row.stage && (bytes === null || bytes.length !== row.size || await digestOf(bytes) !== row.digest)) bytes = await readBytes(row.file);
				if (bytes === null || row.stage && bytes.length !== row.size || await digestOf(bytes) !== row.digest) throw fail('corrupt', 'The pending recovery bytes failed verification: ' + row.file + '.');
				payloads.set(row.file, bytes); return bytes;
			};
			for (const conflict of conflicts) {
				const {proof, row} = conflict, history = journal.writes.find(write => write.file === proof.history);
				const bytes = history ? await payload(history) : await readBytes(proof.history);
				if (published && history && await digestOf(await readBytes(proof.history)) !== history.digest) throw fail('changed', 'The published canonical history changed. Its files were kept.');
				const proved = preparation.parseCanonical(bytes, {noteId: proof.id, now: clock()});
				const intended = exactBytes(proved.text);
				if (proved.ledger.sha256 !== proof.ledger || await digestOf(intended) !== row.digest) throw fail('corrupt', 'The saved words do not match their canonical history.');
				if (row.stage && await readBytes(row.stage) === null) payloads.set(row.file, intended);
				else await payload(row);
			}
			for (const row of journal.writes) { fileName(row.file); await payload(row); }
			const after = published ? copy(index) : applyIndexDelta(index, journal), names = new Set([...(await store.list()).filter(isNoteFile), ...Object.keys(after.notes)]), now = clock();
			for (const conflict of conflicts) {
				const {proof, row, digest} = conflict, entry = after.notes[proof.file];
				if (entry?.id !== proof.id || entry.canonicalHistory !== proof.ledger) throw fail('corrupt', 'The saved note identity does not match its pending history.');
				conflict.name = keptFileName(proof.file, names, {ascii: store.ascii}); names.add(conflict.name);
				after.notes[conflict.name] = inheritJSON({...entry, keptFrom: {file: proof.file, ...(row.before === null ? {} : {digest: row.before})}}, entry);
				try { conflict.text = conflict.bytes === null ? null : new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(conflict.bytes); }
				catch (_) { conflict.text = null; }
				if (conflict.text === null) delete after.notes[proof.file];
				else after.notes[proof.file] = {created: now, modified: now, revision: 'sha256:' + digest};
			}
			admitIdentities(after, after.folderDeviceId);
			const next = {...journal, kind: 'canonical-recovery', baseGeneration: folderGeneration(index), generation: folderGeneration(index) + 1, baseDigest: current,
				writes: journal.writes.map(row => {
					const next = {...row};
					if (published) { next.before = next.digest; delete next.requires; }
					delete next.caseSource;
					return next;
				}), removes: published ? [] : journal.removes, canonical: canonicalRows(journal).map(row => ({...row}))};
			delete next.publicationDigest; delete next.after;
			if (journal.writes.some(row => row.caseSource !== undefined)) next.staging = 'ready';
			for (const {proof, row, bytes, digest, name, text} of conflicts) {
				let saved = next.writes.find(write => write.file === proof.file);
				if (!saved) { saved = {...row}; next.writes.push(saved); }
				Object.assign(saved, {file: name, before: null});
				if (saved.stage && await readBytes(saved.stage) === null) { delete saved.stage; delete saved.size; saved.data = pack(payloads.get(row.file)); }
				next.canonical.find(item => item.id === proof.id).file = name;
				if (text === null) continue;
				const entry = after.notes[proof.file], id = entry.id;
				const manifest = preparation.freshCanonical(preparation.parseManifest(null, {noteId: id, now}), {filename: proof.file.slice(proof.file.lastIndexOf('/') + 1), docKind: isCodeFile(proof.file) ? 'code' : 'markdown'});
				const appended = await preparation.appendCanonical(manifest, {text, author: {kind: 'system', id: 'notes-recovery'}, operation: 'notes.admit', now});
				entry.canonicalHistory = appended.ledger.sha256;
				const recorded = await preparation.recordVersion(appended.manifest, {file: proof.file, text, entry, reason: 'save', now});
				next.writes.push({file: proof.file, before: digest, digest, data: pack(bytes)});
				for (const write of recorded.writes) {
					const file = 'history/' + write.name, held = await readBytes(file), digest = await digestOf(write.bytes), existing = next.writes.find(row => row.file === file);
					if (existing) { if (existing.digest !== digest) throw fail('corrupt', 'Recovered history objects disagree.'); continue; }
					if (held !== null) { if (!write.immutable || !equal(held, write.bytes)) throw fail('changed', 'The recovery history destination is occupied.'); continue; }
					next.writes.push({file, before: null, digest, data: pack(write.bytes)});
				}
				await preparation.materialize(recorded.manifest, recorded.version.id, name => {
					const row = next.writes.find(row => row.file === 'history/' + name);
					return row ? payloads.get(row.file) || unpack(row.data) : readBytes('history/' + name);
				});
				next.canonical.push({file: proof.file, id, history: 'history/' + manifestName(id), ledger: appended.ledger.sha256});
			}
			if (next.staging && !next.writes.some(row => row.stage)) delete next.staging;
			after.folderGeneration = next.generation; next.delta = indexDelta(index, after);
			if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== current) throw fail('changed', 'The folder metadata changed before recovery publication.');
			for (const {proof, digest, name} of conflicts) if (await digestOf(await readBytes(proof.file)) !== digest || await readBytes(name) !== null) throw fail('changed', 'The recovery destination changed. Both bodies remain in their original custody.');
			await writeJournal(next);
			return next;
		};
		const recover = async (ours = null, continuation = null) => {
			active();
			const preparation = resolveHistoryPreparation(ours?.historyPreparation) || createHistoryPreparation();
			let index = ours ? ours.index : await readIndex(), journal = ours ? ours.journal : await readJournal();
			if (!ours && deletion) {
				const state = await deletion.read(index);
				if (state.record && state.record.phase !== 'idle') {
					if (journal && indexReceipt != null && indexReceipt.length > 0) throw fail('delete-pending', 'Deletion and save custody both need attention. Every remaining byte was kept.');
					try { index = (await recoverPressureTrash({store, index, intent: deletion, commit: commitPressure, keep: keepDeletion, admission: deletionAdmission})).index; }
					catch (error) {
						if (indexReceipt == null || indexReceipt.length === 0) {
							const held = deletion.heldName(state.record), heldBytes = await deletion.api.read(held);
							if (state.record.phase === 'detached' || heldBytes != null) {
								if (heldBytes != null) try { await deletion.api.removeOwned(held, state.record.digest); } catch (_) {}
								try { await eraseNoteHistory({store, index: {notes: {}}, noteId: state.record.id}); } catch (_) {}
							}
							await deletion.retire(index, state);
							try { await deletion.releaseReserve(state.record); } catch (_) {}
						} else {
							return {index: await readIndex(), pressurePending: {record: (await deletion.read(await readIndex())).record, error: String(error?.message || error), failure: deletionFailure(error)}};
						}
					}
				}
			}
			if (!ours && pressureOnly) {
				if (journal || Object.keys(index.deletions || {}).length) throw fail('pending', 'Finish the previous save or Trash operation before low-space deletion.');
				return {index, pressureReadOnly: true};
			}
			if (journal?.kind === 'restore') incarnation = crypto.randomUUID();
			if (journal) {
				if (journal.version !== 2 || !Number.isSafeInteger(journal.baseGeneration) || journal.baseGeneration < 0 || journal.generation !== journal.baseGeneration + 1 || !Number.isSafeInteger(journal.generation) ||
					!(journal.baseDigest === null || /^[0-9a-f]{64}$/.test(journal.baseDigest)) || !Array.isArray(journal.writes) || !Array.isArray(journal.removes) ||
					journal.publicationDigest !== undefined && !/^[0-9a-f]{64}$/.test(journal.publicationDigest) ||
					journal.staging !== undefined && (!['save', 'canonical-save', 'canonical-recovery', 'sync-core-bytes', 'recording', 'attachment', 'pulled-media'].includes(journal.kind) || !['preparing', 'ready'].includes(journal.staging) || journal.removes.length || journal.staging === 'preparing' && journal.publicationDigest !== undefined)) throw fail('corrupt', 'The pending notes transaction is not readable; its files have been kept.');
				canonicalRows(journal);
				saveStages(journal);
				const current = ours ? journal.baseDigest : await digestOf(indexReceipt);
				const listGone = !ours && (indexReceipt == null ? journal.baseDigest !== null : !indexReceipt.length);
				const journalOlder = !ours && !!indexReceipt?.length && folderGeneration(index) >= journal.generation && current !== journal.publicationDigest && current !== journal.baseDigest;
				const rescued = listGone || journalOlder ? null : await rescueCanonical(index, journal, current, preparation);
				if (rescued) { journal = rescued; ours = null; }
				if (journal.publicationDigest && current === journal.publicationDigest) {
					if (journal.exactIndex ? current !== journal.exactIndex.digest : folderGeneration(index) !== journal.generation) throw fail('corrupt', 'The completed notes journal names a different generation.');
					await verifyCanonical(journal, index, preparation);
					await retireSaveStages(journal);
					if (journal.kind === 'restore') {
						dirty = notice(scope, index, journal.writes.map(row => row.file), 'restore');
						if (isShared() && !dirty.sent) throw fail('notify', 'The restored folder must notify its other owners before another edit.');
					}
					await clearJournal(); lastKept.push(...canonicalRecoveryKept(journal, index)); journal = null;
				} else if (journal.baseGeneration !== folderGeneration(index) || current !== journal.baseDigest) {
					const rawBase = indexReceipt;
					const baseMissingOrEmpty = !ours && (rawBase == null || rawBase.length === 0);
					const baseOlder = !ours && !baseMissingOrEmpty && folderGeneration(index) < journal.baseGeneration;
					if (journalOlder || !ours && !baseMissingOrEmpty && !baseOlder && journal.kind !== 'restore') {
						const rawJournal = await readBytes(OWNER_JOURNAL_FILE);
						if (rawJournal != null) await setAsideBytes('.rapier-owner.damaged', '.json', rawJournal);
						if (hasWords(journal)) await placeWords(journal, index);
						try { await retireSaveStages(journal); } catch (_) {}
						await clearJournal();
						journal = null;
					} else if (baseMissingOrEmpty || baseOlder) {
						if (journal.staging === 'preparing' || journal.exactIndex?.phase === 'preparing') {
							const rawJournal = await readBytes(OWNER_JOURNAL_FILE);
							if (rawJournal != null) await setAsideBytes('.rapier-owner.damaged', '.json', rawJournal);
							if (hasWords(journal)) await placeWords(journal, index);
							for (const row of journal.writes) if (row.stage) {
								const sb = await readBytes(row.stage);
								if (sb != null) {
									if (sb.length !== row.size || await digestOf(sb) !== row.digest) await setAsideBytes('.rapier-stage.damaged', '.bin', sb);
									try { await store.remove(row.stage); } catch (_) {}
								}
							}
							await clearJournal();
							journal = null;
						} else {
							const landedDigests = new Map();
							for (const row of journal.writes) {
								let payloadBytes = null;
								if (row.data !== undefined) {
									try { const b = unpack(row.data); if (await digestOf(b) === row.digest) payloadBytes = b; } catch (_) {}
								} else if (row.stage) {
									const sb = await readBytes(row.stage);
									if (sb != null && (row.size === undefined || sb.length === row.size) && await digestOf(sb) === row.digest) payloadBytes = sb;
									else if (sb != null) { await setAsideBytes('.rapier-stage.damaged', '.bin', sb); try { await store.remove(row.stage); } catch (_) {} }
								}
								const cur = await readBytes(row.file), curDigest = await digestOf(cur);
								if (cur == null && await deletedSince(journal, row)) continue;
								if (curDigest === row.digest) {
									landedDigests.set(row.file, row.digest);
								} else if (payloadBytes != null) {
									if (cur == null || curDigest === row.before) {
										if (row.caseSource && cur == null) {
											const srcCur = await readBytes(row.caseSource);
											if (srcCur != null && await digestOf(srcCur) === row.sourceDigest) await store.remove(row.caseSource);
										}
										await writeVerified(row.file, payloadBytes, row.digest);
										landedDigests.set(row.file, row.digest);
									} else if (isNoteFile(row.file)) {
										const names = [...new Set([...(await store.list()).filter(isNoteFile), ...Object.keys(index.notes || {})])];
										const keptName = keptFileName(row.file, names, {ascii: store.ascii});
										await writeVerified(keptName, payloadBytes, row.digest); lastKept.push({file: row.file, name: keptName});
									}
								}
								if (row.stage) try { await store.remove(row.stage); } catch (_) {}
							}
							for (const rem of journal.removes) {
								if (rem.requires !== undefined && !landedDigests.has(rem.requires)) continue;
								const curDigest = await removalDigest(rem.file);
								if (curDigest != null && curDigest === rem.digest) await store.remove(rem.file);
							}
							if (journal.exactIndex?.data) {
								try {
									const exactParsed = parseIndex(decode(unpack(journal.exactIndex.data)));
									index = {...exactParsed, ...(index.deleteOwner ? {deleteOwner: index.deleteOwner} : {})};
								} catch (_) {}
							} else if (journal.delta) {
								for (const r of journal.delta.root || []) {
									if (Array.isArray(r.path) && r.path.length === 1 && !['__proto__', 'constructor', 'prototype'].includes(r.path[0])) {
										if (r.value === undefined) delete index[r.path[0]];
										else index[r.path[0]] = copy(r.value);
									}
								}
								for (const n of journal.delta.notes || []) {
									if (n.entry === null) delete index.notes[n.file];
									else if (n.entry && typeof n.file === 'string') index.notes[n.file] = copy(n.entry);
								}
							}
							index.folderGeneration = Math.max(folderGeneration(index), journal.generation);
							const presentNotes = (await store.list()).filter(isNoteFile).sort();
							index = repairListing(index, presentNotes, clock).index;
							if (index.folderDeviceId) admitIdentities(index, index.folderDeviceId);
							const outBytes = exactBytes(serializeIndex(index));
							await writeVerified(NOTES_INDEX_FILE, outBytes);
							await clearJournal();
							journal = null;
						}
					} else {
						throw fail('changed', 'The folder metadata changed during its pending transaction. Both copies were kept.');
					}
				}
			}
			if (index.ownerNotice && !journal) { const flushed = await flushNotice(index); index = flushed.index; dirty = flushed.notice; }
			if (journal) {
				const dropped = [];
				journal.after = applyIndexDelta(index, journal);
				const exact = journal.kind === 'restore' && journal.exactIndex;
				let exactBytesAfter = null, exactIndexAfter = null;
				if (exact) {
					exactBytesAfter = unpack(exact.data);
					if (await sha256(exactBytesAfter) !== exact.digest || !exact.original && journal.removes.length) throw fail('corrupt', 'The pending exact restore failed verification; its files were kept.');
					exactIndexAfter = parseIndex(decode(exactBytesAfter));
					folderGeneration(exactIndexAfter);
					if (exactIndexAfter.ownerNotice || Object.keys(exactIndexAfter.deletions || {}).length) throw fail('corrupt', 'The exact snapshot has an unfinished operation.');
					const check = copy(exactIndexAfter); check.folderGeneration = journal.generation;
					if (canonicalJSON(check) !== canonicalJSON(journal.after)) throw fail('corrupt', 'The pending restore sidecar does not match its exact bytes.');
					const baseBytes = exact.base == null ? null : unpack(exact.base);
					if (await digestOf(baseBytes) !== journal.baseDigest) throw fail('corrupt', 'The restore base bytes do not match their admitted digest. Its files were kept.');
					const base = parseIndex(baseBytes == null ? null : decode(baseBytes));
					if (folderGeneration(base) !== journal.baseGeneration || await digestOf(await readBytes(NOTES_INDEX_FILE)) !== journal.baseDigest)
						throw fail('changed', 'The folder metadata changed during exact restore. It was kept; keep the source backup.');
				}
				const original = new Map();
				if (exact?.original !== undefined) {
					if (!Array.isArray(exact.original)) throw fail('corrupt', 'The restore base inventory is unreadable.');
					for (const row of exact.original) {
						fileName(row.file, true);
						if (original.has(row.file) || !/^[0-9a-f]{64}$/.test(row.digest)) throw fail('corrupt', 'The restore base inventory is unreadable.');
						original.set(row.file, row.digest);
					}
				}
				const seen = new Set(), stages = new Set(), writes = [];
				const stagedBytes = async row => {
					const owned = ours?.payloads?.get(row.file);
					if (owned && syncStateFile(row.file)) return owned;
					const matches = async bytes => bytes != null && bytes.length === row.size && (owned ? equal(bytes, owned) : await digestOf(bytes) === row.digest);
					const staged = await readBytes(row.stage);
					if (await matches(staged)) return owned || staged;
					const landed = await readBytes(row.file);
					if (await matches(landed)) {
						if (staged != null) try { await store.remove(row.stage); } catch (_) {}
						return owned || landed;
					}
					throw fail('corrupt', 'The staged transaction file failed verification: ' + row.file + '. Its files were kept.');
				};
				if (exact && !['preparing', 'ready'].includes(exact.phase)) throw fail('corrupt', 'The pending restore phase is not readable.');
				if (exact && (exact.source !== undefined && !/^[0-9a-f]{64}$/.test(exact.source) ||
					exact.cursor !== undefined && (!Number.isSafeInteger(exact.cursor) || exact.cursor < 0 || exact.cursor > journal.writes.length) ||
					exact.retired !== undefined && (!Number.isSafeInteger(exact.retired) || exact.retired < 0 || exact.retired > journal.removes.length)))
					throw fail('corrupt', 'The restore progress is unreadable. Its files were kept.');
				for (const row of journal.writes) {
					fileName(row.file, !!exact); if (seen.has(row.file)) throw fail('corrupt', 'A pending transaction names one file twice.'); seen.add(row.file);
					if (exact) {
						if (!/^\.rapier-restore-[0-9a-f]{32}-[0-9]+$/.test(row.stage) || stages.has(row.stage) || !Number.isSafeInteger(row.size) || row.size < 0 || !/^[0-9a-f]{64}$/.test(row.digest) || row.data !== undefined) throw fail('corrupt', 'The pending restore file record is not readable.');
						stages.add(row.stage);
						writes.push(row);
					} else if (row.caseSource !== undefined) {
						fileName(row.caseSource);
						if (journal.kind !== 'rename' || !isNoteFile(row.file) || row.caseSource === row.file || row.caseSource.normalize('NFC').toLowerCase() !== row.file.normalize('NFC').toLowerCase() ||
							!/^[a-f0-9]{64}$/.test(row.digest) || row.stage !== '.rapier-rename-stage-' + row.digest + '.tmp' || row.before !== null || row.data !== undefined || !Number.isSafeInteger(row.size) || row.size < 0 || !/^[a-f0-9]{64}$/.test(row.sourceDigest))
							throw fail('corrupt', 'The staged case-only rename is unreadable; its bytes were kept.');
						writes.push({...row, bytes: await stagedBytes(row)});
					} else if (isImportReceiptFile(row.file)) {
						if (!/^[a-f0-9]{64}$/.test(row.digest) || row.stage !== '.rapier-import-stage-' + row.digest + '.tmp' || row.data !== undefined || !Number.isSafeInteger(row.size) || row.size < 0) throw fail('corrupt', 'The staged import receipt is unreadable: ' + row.file + '.');
						writes.push({...row, bytes: await stagedBytes(row)});
					} else if (syncStateFile(row.file)) {
						if (!/^\.rapier-sync-stage-[a-f0-9]{64}\.tmp$/.test(row.stage) || row.data !== undefined || !Number.isSafeInteger(row.size) || row.size < 0)
							throw fail('corrupt', 'The staged sync checkpoint is unreadable; no local work was replaced.');
						if (row.before != null && (!/^\.rapier-sync-stage-[a-f0-9]{64}\.tmp$/.test(row.priorStage) || row.priorStage !== '.rapier-sync-stage-' + row.before + '.tmp')) throw fail('corrupt', 'The previous sync checkpoint is unreadable.');
						writes.push({...row, bytes: await stagedBytes(row)});
					} else if (journal.staging && row.stage !== undefined) {
						writes.push(journal.staging === 'ready' ? {...row, bytes: await stagedBytes(row)} : row);
					} else {
						const owned = ours?.payloads?.get(row.file), bytes = owned || unpack(row.data);
						if (!owned && await digestOf(bytes) !== row.digest) throw fail('corrupt', 'Pending note bytes failed verification.');
						writes.push({...row, bytes});
					}
					if (isNoteFile(row.file) && !own(journal.after.notes, row.file)) throw fail('corrupt', 'Pending note bytes failed verification.');
				}
				if (exact && (writes.some(row => row.before !== (original.get(row.file) ?? null) || row.requires !== undefined || seen.has(row.stage) || original.has(row.stage)) || (await snapshotFiles()).some(file => file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE && !seen.has(file) && !stages.has(file) && !original.has(file))))
					throw fail('changed', 'The folder changed during exact restore. Every existing file was kept; keep the source backup.');
				if (exact) {
					const removed = new Map(journal.removes.map(row => [row.file, row.digest]));
					if (removed.size !== journal.removes.length || [...original].some(([file, digest]) => !seen.has(file) && removed.get(file) !== digest) || [...removed].some(([file, digest]) => seen.has(file) || original.get(file) !== digest)) throw fail('corrupt', 'The restore removals do not match its original library.');
				}
				if (exact?.phase === 'preparing' && !exact.source) {
					for (const [file, digest] of original) if (await storedFileDigest(store, file) !== digest) throw fail('changed', 'The library changed during restore preparation. Its bytes were kept.');
					for (const row of writes) {
						if (await digestOf(await readBytes(row.file)) !== row.before) throw fail('changed', 'The folder changed while preparing restore. Its files were kept; keep the source backup.');
						const bytes = await readBytes(row.stage);
						if (bytes != null && (bytes.length !== row.size || await sha256(bytes) !== row.digest)) throw fail('changed', 'A staged restore file changed. It was kept; keep the source backup.');
					}
					for (const row of writes) {
						const bytes = await readBytes(row.stage);
						if (bytes != null) {
							if (bytes.length !== row.size || await sha256(bytes) !== row.digest) throw fail('changed', 'A staged restore file changed. It was kept.');
							await store.remove(row.stage);
							if (await readBytes(row.stage) != null) throw fail('verify', 'The restore preparation could not be removed.');
						}
					}
					if ((await snapshotFiles()).some(file => file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE && !original.has(file))) throw fail('changed', 'The folder changed while removing restore preparation. Its files were kept.');
					const base = parseIndex(exact.base == null ? null : decode(unpack(exact.base)));
					if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== journal.baseDigest) throw fail('changed', 'The folder sidecar changed during restore preparation. It was kept.');
					await clearJournal();
					return {index: base};
				}
				if (exact) {
					const resume = async () => {
						const plan = continuation?.plan, sources = new Map(plan?.writes?.map(row => [row.file, row]) || []);
						if (plan && (plan.restoreSource !== exact.source || await digestOf(exactBytes(plan.exactIndex)) !== exact.digest ||
							sources.size !== writes.length || plan.writes.length !== writes.length || writes.some(row => {
								const source = sources.get(row.file);
								return !source || source.size !== row.size || source.digest !== row.digest || typeof source.read !== 'function';
							}))) throw fail('changed', 'Select the same verified backup to continue this restore. Its files were kept.');
						const baseCurrent = async () => {
							active(); await continuation?.guard?.();
							if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== journal.baseDigest)
								throw fail('changed', 'The folder sidecar changed during restore. Its files were kept.');
						};
						const stageBytes = async row => {
							const bytes = await readBytes(row.stage);
							if (bytes != null && (bytes.length !== row.size || await digestOf(bytes) !== row.digest))
								throw fail('changed', 'A staged restore file changed. It was kept; keep the source backup.');
							return bytes;
						};
						const checkpoint = async () => { await baseCurrent(); await writeJournal(journal); };
						if (exact.phase === 'preparing') {
							if (!plan) throw fail('restore-source', 'Select the same backup to continue preparing this restore. Keep the backup.');
							while ((exact.cursor || 0) < writes.length) {
								await baseCurrent();
								const end = Math.min(writes.length, (exact.cursor || 0) + 64);
								for (let at = exact.cursor || 0; at < end; at++) {
									const row = writes[at];
									active(); await continuation?.guard?.();
									if (await digestOf(await readBytes(row.file)) !== row.before) throw fail('changed', 'The library changed during restore preparation. Its files were kept.');
									if (await stageBytes(row) == null) {
										const bytes = exactBytes(await sources.get(row.file).read());
										if (bytes.length !== row.size || await digestOf(bytes) !== row.digest) throw fail('changed', 'The source backup changed during restore. Its files were kept.');
										await writeVerified(row.stage, bytes);
									}
								}
								exact.cursor = end; await checkpoint();
							}
							for (const [file, digest] of original) if (await storedFileDigest(store, file) !== digest) throw fail('changed', 'The library changed during restore preparation. Its files were kept.');
							for (const row of writes) {
								if (await digestOf(await readBytes(row.file)) !== row.before || await stageBytes(row) == null)
									throw fail('changed', 'Restore preparation no longer has its complete byte custody. Its files were kept.');
							}
							const inventory = await snapshotFiles();
							if (inventory.some(file => file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE && !original.has(file) && !stages.has(file)))
								throw fail('changed', 'The library changed while preparing restore. Its files were kept.');
							exact.phase = 'ready'; exact.cursor = 0; await checkpoint();
						}
						while ((exact.cursor || 0) < writes.length) {
							await baseCurrent();
							const end = Math.min(writes.length, (exact.cursor || 0) + 64);
							for (let at = exact.cursor || 0; at < end; at++) {
								const row = writes[at], staged = await stageBytes(row);
								const current = await readBytes(row.file), digest = await digestOf(current);
								if (digest !== row.digest) {
									if (digest !== row.before) throw fail('changed', 'A restore destination changed. Its bytes were kept; keep the source backup.');
									if (staged == null) throw fail('corrupt', 'A restore member has no verified byte custody. Keep the source backup.');
									await writeVerified(row.file, staged);
								}
								const landed = await readBytes(row.file);
								if (landed == null || landed.length !== row.size || await digestOf(landed) !== row.digest)
									throw fail('changed', 'A restored member could not be verified. Its stage was kept.');
								if (staged != null) {
									await store.remove(row.stage);
									if (await readBytes(row.stage) != null) throw fail('verify', 'The restore stage could not be retired.');
								}
							}
							exact.cursor = end; await checkpoint();
						}
						while ((exact.retired || 0) < journal.removes.length) {
							const end = Math.min(journal.removes.length, (exact.retired || 0) + 64);
							for (let at = exact.retired || 0; at < end; at++) {
								const row = journal.removes[at], digest = await digestOf(await readBytes(row.file));
								if (digest != null && digest !== row.digest) throw fail('changed', 'An old library file changed during restore. Its bytes were kept.');
								if (digest != null) { await store.remove(row.file); if (await readBytes(row.file) != null) throw fail('verify', 'An old library file could not be retired.'); }
							}
							exact.retired = end; await checkpoint();
						}
						for (const row of writes) {
							const bytes = await readBytes(row.file);
							if (bytes == null || bytes.length !== row.size || await digestOf(bytes) !== row.digest)
								throw fail('changed', 'A restored file changed before publication. Keep the source backup.');
						}
						for (const file of (await listAllFiles()).filter(name => isStagingFile(name) && !seen.has(name))) {
							try { await store.remove(file); }
							catch (error) { if (error?.code !== 'delete-unavailable') throw error; }
						}
						const inventory = (await listAllFiles()).filter(file => file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE && (!isStagingFile(file) || seen.has(file)));
						if (inventory.length !== writes.length || inventory.some(file => !seen.has(file)))
							throw fail('changed', 'The restored inventory differs from the backup. Its files were kept.');
						await verifyCanonical(journal, exactIndexAfter, preparation);
						await baseCurrent();
						journal.publicationDigest = exact.digest; await writeJournal(journal);
						await writeVerified(NOTES_INDEX_FILE, exactBytesAfter, exact.digest);
						dirty = notice(scope, exactIndexAfter, writes.map(row => row.file), 'restore');
						if (isShared() && !dirty.sent) throw fail('notify', 'The restored folder must notify its other owners before another edit.');
						await clearJournal();
						return {index: exactIndexAfter};
					};
					try { return await (store.restoreReads ? store.restoreReads(resume) : resume()); }
					catch (error) {
						if (['workspace-limit', 'workspace_allowance_reached'].includes(error?.code)) {
							throw Object.assign(fail('restore-paused', 'Restore paused at the workspace allowance. Keep the backup and continue when allowance is available.'),
								{progress: {phase: exact.phase, cursor: exact.cursor || 0, total: writes.length}, cause: error});
						}
						throw error;
					}
				}
				for (const row of journal.removes) { fileName(row.file); if (seen.has(row.file) || isNoteFile(row.file) && own(journal.after.notes, row.file) || !/^[0-9a-f]{64}$/.test(row.digest)) throw fail('corrupt', 'The pending removal is not readable.'); seen.add(row.file); }
				const byFile = new Map(writes.map(row => [row.file, row]));
				const caseMoves = writes.filter(row => row.caseSource !== undefined);
				for (const row of caseMoves) if (!journal.removes.some(remove => remove.file === row.caseSource && remove.digest === row.sourceDigest && remove.requires === row.file) ||
					index.notes[row.caseSource]?.id !== journal.after.notes[row.file]?.id || typeof index.notes[row.caseSource]?.id !== 'string')
					throw fail('corrupt', 'The staged rename does not prove the original note identity.');
				for (const row of [...writes, ...journal.removes]) if (row.requires !== undefined &&
					(!byFile.has(row.requires) || byFile.get(row.requires).requires !== undefined || row.requires === row.file)) throw fail('corrupt', 'A pending file operation has no independent prerequisite write.');
				const planned = new Map(writes.map(row => [row.file, journal.after.notes[row.file]])), kept = [];
				if (!ours?.fastDirect) {
					const plannedFiles = new Set(Object.keys(index.notes));
					for (const row of writes) if (isNoteFile(row.file)) plannedFiles.add(row.file);
					for (const row of journal.removes) if (isNoteFile(row.file)) plannedFiles.delete(row.file);
					if (journal.kind === 'canonical-recovery') for (const row of journal.delta.notes) if (row.entry === null &&
						journal.canonical?.some(proof => proof.id === row.beforeId && journal.after.notes[proof.file]?.keptFrom?.file === row.file)) plannedFiles.delete(row.file);
					if (!journal.after.notes || Object.keys(journal.after.notes).length !== plannedFiles.size || [...plannedFiles].some(file => !own(journal.after.notes, file))) throw fail('corrupt', 'The pending sidecar does not account for its file operations.');
				}
				if (journal.staging === 'preparing') {
					for (const row of writes) if (await digestOf(await readBytes(row.file)) !== row.before) throw fail('changed', 'A note changed during save preparation. Its bytes and the unfinished save were kept.');
					for (const row of saveStages(journal)) {
						const bytes = await readBytes(row.stage);
						if (bytes != null && (bytes.length !== row.size || await digestOf(bytes) !== row.digest)) throw fail('changed', 'A staged save changed. Its bytes and the unfinished save were kept.');
					}
					await retireSaveStages(journal);
					if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== journal.baseDigest) throw fail('changed', 'The folder sidecar changed during save preparation. Its bytes were kept.');
					await clearJournal();
					return {index};
				}
				const drop = (file, digest) => {
					if (journal.canonical?.some(row => row.file === file && journal.kind !== 'rename' || row.history === file)) throw fail('changed', 'The note changed during canonical publication. Both originals and the pending save were kept.');
					if (isImportReceiptFile(file)) throw fail('changed', 'Import receipt ' + file + ' changed during publication. Its bytes and the pending transaction were kept.');
					if (file.startsWith('history/')) throw fail('changed', 'The note history changed before replacement. Its words and pending history were kept.');
					if (!dropped.includes(file)) dropped.push(file);
					if (!isNoteFile(file)) return;
					if (digest == null) delete journal.after.notes[file];
					else journal.after.notes[file] = inheritJSON({...index.notes?.[file], revision: 'sha256:' + digest}, index.notes?.[file]);
				};
				const standing = async row => {
					const bytes = await readBytes(row.file);
					return journal.kind === 'rename' && row.before == null && bytes?.length === 0 ? null : digestOf(bytes);
				};
				const unnamed = entry => { const next = inheritJSON({...entry}, entry); delete next.id; delete next.canonicalHistory; return next; };
				const ready = async row => {
					if (row.requires === undefined) return true;
					const prerequisite = byFile.get(row.requires), actual = await digestOf(await readBytes(row.requires));
					if (actual === prerequisite.digest && !dropped.includes(row.requires)) return true;
					drop(row.requires, actual);
					drop(row.file, await digestOf(await readBytes(row.file)));
					return false;
				};
				const importing = sideBySide(journal) && writes.every(row => row.requires === undefined && row.caseSource === undefined && !syncStateFile(row.file));
				const checked = importing ? await mapImportBatch(writes, async row => await digestOf(await readBytes(row.file))) : null;
				for (let at = 0; at < writes.length; at++) {
					const row = writes[at];
					if (row.caseSource !== undefined) continue;
					let digest;
					if (checked) digest = checked[at];
					else if (ours?.previousBytes && syncStateFile(row.file)) {
						const cur = await readBytes(row.file), prev = ours.previousBytes.get(row.file) ?? null;
						digest = equal(cur, prev) ? row.before : await digestOf(cur);
					} else digest = await standing(row);
					if (digest !== row.before && digest !== row.digest) drop(row.file, digest);
				}
				for (const row of journal.removes) { if (caseMoves.some(move => move.caseSource === row.file)) continue; const digest = await removalDigest(row.file); if (digest != null && digest !== row.digest) drop(row.file, digest); }
				giveNames(Object.fromEntries(caseMoves.filter(row => row.file.slice(row.file.lastIndexOf('/')) !== row.caseSource.slice(row.caseSource.lastIndexOf('/'))).map(row => [row.file, true])));
				for (const row of caseMoves) {
					const aliases = (await store.list()).filter(name => name.normalize('NFC').toLowerCase() === row.file.normalize('NFC').toLowerCase());
					if (aliases.length > 1 || aliases.length === 1 && ![row.caseSource, row.file].includes(aliases[0])) throw fail('changed', 'The rename destination changed. Its bytes and the staged note were kept.');
					if (aliases[0] === row.file) {
						if (await digestOf(await readBytes(row.file)) !== row.digest) throw fail('changed', 'The rename destination changed. Its bytes and the staged note were kept.');
						continue;
					}
					const stage = await readBytes(row.stage);
					if (await digestOf(stage) !== row.digest) throw fail('corrupt', 'The staged note could not be verified. The original note was kept.');
					if (aliases[0] === row.caseSource) {
						if (await digestOf(await readBytes(row.caseSource)) !== row.sourceDigest) throw fail('changed', 'The rename source changed. Its bytes and the staged note were kept.');
						await store.remove(row.caseSource);
						if ((await store.list()).some(name => name.normalize('NFC').toLowerCase() === row.file.normalize('NFC').toLowerCase())) throw fail('changed', 'The rename source could not be removed. The staged note was kept.');
					}
					if (await readBytes(row.file) !== null) throw fail('changed', 'The rename destination arrived during its move. Both copies were kept.');
					await writeVerified(row.file, stage, row.digest);
				}
				const publishWrite = async row => {
					if (syncStateFile(row.file) || row.caseSource !== undefined) return;
					if (dropped.includes(row.file) || !await ready(row)) return;
					const digest = await standing(row);
					if (digest !== row.digest) {
						if (digest !== row.before) { drop(row.file, digest); return; }
						await writeVerified(row.file, row.bytes);
					}
				};
				if (importing) {
					const phase = file => isImportReceiptFile(file) ? 4 : file.startsWith('history/manifests/') ? 3 : file.startsWith('history/') ? 2 : isNoteFile(file) ? 1 : 0;
					for (let step = 0; step < 5; step++) await mapImportBatch(writes.filter(row => phase(row.file) === step), publishWrite);
				} else for (const row of writes) await publishWrite(row);
				for (const row of journal.removes) {
					if (caseMoves.some(move => move.caseSource === row.file)) continue;
					if (dropped.includes(row.file) || !await ready(row)) continue;
					const digest = await removalDigest(row.file);
					if (digest != null && digest !== row.digest) { drop(row.file, digest); continue; }
					if (digest != null) await store.remove(row.file);
					if (await removalDigest(row.file) != null) throw fail('verify', 'The notes folder did not remove ' + row.file + '.');
				}
				for (const row of writes.filter(row => syncStateFile(row.file))) {
					const cur = await readBytes(row.file);
					const actual = ours?.previousBytes && equal(cur, ours.previousBytes.get(row.file) ?? null) ? row.before : await digestOf(cur);
					if (dropped.length) {
						if (actual === row.digest) {
							if (row.before == null) { syncStateStamp++; await store.remove(row.file); }
							else { const prior = await readBytes(row.priorStage); if (await digestOf(prior) !== row.before) throw fail('corrupt', 'The prior sync checkpoint was kept but cannot be verified.'); await writeVerified(row.file, prior); }
						}
						drop(row.file, actual); continue;
					}
					if (actual !== row.digest) {
						if (actual !== row.before) { drop(row.file, actual); continue; }
						await writeVerified(row.file, row.bytes);
					}
				}
				if (journal.kind === 'rename') for (const row of journal.removes) {
					const source = journal.after.notes[row.file], target = journal.after.notes[row.requires];
					if (dropped.includes(row.file) && source?.id && target?.id === source.id) journal.after.notes[row.requires] = unnamed(target);
				}
				if (journal.kind === 'rename' && journal.canonical) {
					const met = async proof => {
						const from = journal.removes.find(row => row.requires === proof.file)?.file;
						if (!dropped.includes(proof.file) && !dropped.includes(from)) return true;
						const file = from && await readBytes(from) != null ? from : proof.file, bytes = await readBytes(file), entry = file === from ? index.notes[from] : planned.get(file);
						if (file === from) { const copy = journal.after.notes[proof.file]; if (copy) journal.after.notes[proof.file] = unnamed(copy); }
						if (bytes == null) delete journal.after.notes[file];
						else journal.after.notes[file] = inheritJSON({...entry, canonicalHistory: proof.ledger}, entry);
						return false;
					};
					const proofs = []; for (const proof of journal.canonical) if (await met(proof)) proofs.push(proof);
					if (proofs.length) journal.canonical = proofs; else delete journal.canonical;
				}
				const words = journal.kind === 'save' || journal.kind === 'keep-both' || journal.kind === 'create';
				for (const row of writes) {
					if (!words || !dropped.includes(row.file) || !isNoteFile(row.file)) continue;
					if (await digestOf(await readBytes(row.file)) === row.digest) continue;
					const names = [...new Set([...(await store.list()).filter(isNoteFile), ...Object.keys(journal.after.notes)])];
					const name = keptFileName(row.file, names, {ascii: store.ascii});
					await writeVerified(name, row.bytes);
					const sourceEntry = planned.get(row.file) || {}, entry = inheritJSON({...sourceEntry, revision: 'sha256:' + row.digest, modified: clock(), keptFrom: {file: row.file, ...(row.before == null ? {} : {digest: row.before})}}, sourceEntry);
					delete entry.id;
					journal.after.notes[name] = entry;
					kept.push({file: row.file, name});
				}
				if (['attachment', 'recording'].includes(journal.kind)) for (const row of writes) {
					if (!dropped.includes(row.file) || !isNestedFile(row.file)) continue;
					const prefix = row.file.slice(0, row.file.lastIndexOf('/') + 1);
					if (await digestOf(await readBytes(row.file)) === row.digest) continue;
					const name = prefix + attachmentFileName(row.file.slice(prefix.length), (await store.list('files')).filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length)), {ascii: store.ascii});
					if (await readBytes(name) != null) throw fail('changed', 'A saved file changed during collision recovery. Both originals remain in the folder or its pending journal.');
					await writeVerified(name, row.bytes);
					kept.push({file: row.file, name});
				}
				giveNames(journal.after.notes); const postListing = await store.list();
				const fastClean = !!ours && !dropped.length && !kept.length && !journal.after.missingFiles && sameNoteListing(journal.after.notes, postListing);
				const fixed = fastClean ? {index: journal.after, added: [], dropped: []} : repairListing(journal.after, postListing.filter(isNoteFile), clock);
				if (fastClean) journal._advanceReading = true;
				index = fixed.index;
				const published = await publish(index, [...[...journal.writes, ...journal.removes].map(row => row.file), ...kept.map(row => row.name), ...fixed.added, ...fixed.dropped], journal.kind || 'recovery', !!ours, journal, preparation);
				index = published.index; dirty = published.notice; lastDropped = dropped; lastKept = [...kept, ...canonicalRecoveryKept(journal, index)];
				for (const row of writes.filter(row => isImportReceiptFile(row.file))) try { const bytes = await readBytes(row.stage); if (bytes != null && await digestOf(bytes) === row.digest) await store.remove(row.stage); } catch (_) {}
				for (const row of caseMoves) try { const bytes = await readBytes(row.stage); if (bytes && await digestOf(bytes) === row.digest) await store.remove(row.stage); } catch (_) {}
				for (const row of writes.filter(row => syncStateFile(row.file))) for (const stage of new Set([row.stage, row.priorStage].filter(Boolean))) {
					if (ours) { try { await store.remove(stage); } catch (_) {} continue; }
					try { const bytes = await readBytes(stage); if (bytes && await digestOf(bytes) === stage.slice('.rapier-sync-stage-'.length, -4)) await store.remove(stage); } catch (_) {}
				}
				if (fastClean && ours?.fastDirect && (!repair || indexReading?.index && verifiedIdSet.has(indexReading.index) && trashFreeSet.has(indexReading.index) && index.folderDeviceId)) {
					return {index, listing: postListing};
				}
			}
			if (repair) {
				const result = await repair({store, index, commitIndex});
				if (result?.index) index = result.index;
				return {index, listing: result?.listing};
			}
			return {index};
		};
		const read = async options => {
			const requested = requestedBodies(options);
			if (!requested.length && !pressureOnly && !lastDropped.length && !lastKept.length && !store.externalVault) {
				const [base, pending] = await Promise.all([readBytes(NOTES_INDEX_FILE), readBytes(OWNER_JOURNAL_FILE)]);
				if (base != null && base.length > 0 && pending == null) {
					let frozen = parseCachedIndex(base);
					const listing = await store.list();
					if (!Object.keys(frozen.deletions || {}).length && !Object.keys(frozen.missingFiles || {}).length &&
							hasValidCleanOrder(frozen) && hasUniqueValidIds(frozen) && sameNoteListing(frozen.notes, listing)) {
						const delState = deletion ? await deletion.read(frozen) : null;
						if (!delState?.record?.phase || delState.record.phase === 'idle') {
							indexReceipt = base;
							if (frozen.ownerNotice) {
								const flushed = await flushNotice(frozen, true);
								dirty = flushed.notice;
								frozen = indexReading && equal(indexReceipt, indexReading.bytes) ? indexReading.index : parseCachedIndex(indexReceipt);
							}
							if (!frozen.ownerNotice) {
								await tryArmDeletion(frozen);
								const outIndex = options?.readonly === true ? frozen : copy(frozen);
								return {index: outIndex, files: indexReading.sortedFiles.slice(), listing, bodies: new Map(), generation: folderGeneration(frozen), readOnly: false, notice: dirty, dropped: [], kept: []};
							}
						}
					}
				}
			}
			let recovered;
			try { recovered = await recover(); }
			catch (error) { if (error?.code !== 'restore-source') throw error; recovered = {index: await readIndex(), restorePending: true}; }
			const listing = recovered.listing || await store.list();
			let index = recovered.index;
			let files = listing.filter(isNoteFile).sort();
			if (recovered.pressurePending || recovered.pressureReadOnly || recovered.restorePending) {
				const row = recovered.pressurePending?.record;
				if (row && row.phase === 'detached') {
					for (const [file, entry] of Object.entries(index.notes)) if (entry.id === row.id && await sha256(exactBytes(file)) === row.fileDigest) files = files.filter(name => name !== file);
				}
				const bodies = await readBodies(files, requested);
				return {index: reconcile(index, files).index, files, listing, bodies, generation: folderGeneration(index), readOnly: true, notice: dirty, pressurePending: recovered.pressurePending || null, restorePending: recovered.restorePending === true};
			}
			const fixed = repairListing(index, files, clock);
			if (fixed.added.length || fixed.dropped.length || indexReceipt != null && indexReceipt.length === 0) {
				const committed = await commitIndex(fixed.index, {changed: [...fixed.added, ...fixed.dropped], kind: 'reconcile'});
				index = committed.index; dirty = committed.notice;
			}
			const bodies = await readBodies(files, requested);
			const reported = lastDropped, keptReported = lastKept; lastDropped = []; lastKept = [];
			await tryArmDeletion(index);
			return {index, files, listing, bodies, generation: folderGeneration(index), readOnly: false, notice: dirty, dropped: reported, kept: keptReported};
		};
		const readNote = async file => {
			if (pressureOnly) return null;
			const index = await readIndex(true);
			if (await readJournal() || Object.keys(index.deletions || {}).length) return null;
			if (deletion) { const state = await deletion.read(index); if (state.record && state.record.phase !== 'idle') return null; }
			if (!index.notes[file]?.id) return null;
			const bytes = await readBytes(file);
			if (bytes == null) return null;
			return {index, indexBytes: indexReceipt, bodies: new Map([[file, bytes]]), generation: folderGeneration(index), readOnly: false, notice: dirty};
		};
		const rebuildIndex = async backup => {
			active();
			let damaged = null;
			const retireUnreadableSidecar = async () => {
				try { await readIndex(); }
				catch (error) {
					if (error.code !== 'corrupt') throw error;
					if (typeof backup !== 'string' || !/^notes\.damaged-[^/\\\0]+\.json$/.test(backup)) throw fail('name', 'An unreadable index needs its own backup filename.');
					const bytes = await readBytes(NOTES_INDEX_FILE);
					if (bytes == null) throw fail('changed', 'The unreadable index disappeared before it could be kept.');
					const occupied = await readBytes(backup);
					if (occupied != null && !equal(occupied, bytes)) throw fail('collision', 'The unreadable index backup name is occupied. Nothing was removed.');
					if (occupied == null) {
						admissionGuard?.();
						await writeVerified(backup, bytes);
					}
					await store.remove(NOTES_INDEX_FILE);
					if (await readBytes(NOTES_INDEX_FILE) != null) throw fail('verify', 'The unreadable index could not be removed after its backup.');
					damaged = backup;
				}
			};
			await retireUnreadableSidecar();
			try {
				return {...await read(), damaged};
			} catch (error) {
				if (!['corrupt', 'delete-corrupt', 'delete-custody', 'delete-owner', 'delete-pending'].includes(error?.code)) throw error;
				await retireUnreadableSidecar();
				const rawJournal = await readBytes(OWNER_JOURNAL_FILE);
				if (rawJournal != null) {
					let parsedJournal = null;
					try { parsedJournal = await readJournal(); } catch (_) {}
					const cut = parsedJournal ? null : wholeRows(rawJournal);
					if (cut && hasWords(cut)) await placeWords(cut, await readIndex());
					else if (parsedJournal && parsedJournal.exactIndex?.phase !== 'preparing' && Array.isArray(parsedJournal.writes)) await placeWords(parsedJournal, await readIndex());
					await setAsideBytes('.rapier-owner.damaged', '.json', rawJournal);
					await store.remove(OWNER_JOURNAL_FILE);
				}
				for (const name of (await store.list()).filter(isStagingFile)) {
					const sb = await readBytes(name);
					if (sb != null && sb.length > 0) await setAsideBytes('.rapier-stage.damaged', '.bin', sb);
					await store.remove(name);
				}
				if (deletion && ['delete-corrupt', 'delete-custody', 'delete-owner', 'delete-pending'].includes(error?.code)) {
					const idx = await readIndex();
					await deletion.resetDamaged(idx);
					if (idx.deleteOwner || idx.folderDeviceId) {
						const present = (await store.list()).filter(isNoteFile).sort();
						const healed = repairListing(idx, present, clock).index;
						if (healed.folderDeviceId) admitIdentities(healed, healed.folderDeviceId);
						await writeVerified(NOTES_INDEX_FILE, exactBytes(serializeIndex(healed)));
					}
				}
				return {...await read(), damaged};
			}
		};
		const transactSync = async (planner, options) => {
			const base = await readBytes(NOTES_INDEX_FILE);
			if (base == null || await readBytes(OWNER_JOURNAL_FILE) != null) return null;
			const frozen = parseCachedIndex(base);
			if (frozen.ownerNotice || !frozen.folderDeviceId || Object.keys(frozen.deletions || {}).length) return null;
			const index = shallowIndex(frozen, false), generation = folderGeneration(frozen);
			const result = {index, files: indexReading.sortedFiles.slice(), bodies: new Map(), generation, readOnly: false, notice: null, dropped: [], kept: []};
			const plan = await planner({index, files: result.files, bodies: new Map(), generation, readOnly: false});
			if (!plan?.index || plan.index !== index) return null;
			const rows = plan.writes || [], state = rows.filter(row => syncStateFile(row.file)), objects = rows.filter(row => !syncStateFile(row.file));
			if (!rows.length) return plan.removes?.length ? null : result;
			if (!['sync-state', 'sync-core-bytes'].includes(plan.kind) || plan.removes?.length || plan.canonical || plan.controlTouches?.length || state.length > 1 ||
				rows.some(row => row.requires !== undefined || row.caseSource !== undefined) || objects.some(row => row.createOnly !== true || !/^history\/blobs\/[0-9a-f]{64}$/.test(row.file))) return null;
			const fresh = [];
			await mapImportBatch(objects, async row => {
				const held = await readBytes(row.file);
				if (held != null && !equal(held, row.bytes)) throw fail('collision', 'history');
				if (held == null) fresh.push({file: row.file, bytes: exactBytes(row.bytes)});
			});
			for (const row of state) {
				const held = await readBytes(row.file);
				if (row.previousBytes ? !equal(held, row.previousBytes) : await digestOf(held) !== (row.expectedDigest ?? null)) throw fail('changed', 'checkpoint');
			}
			await options?.admissionGuard?.();
			active(); options?.admit?.(); admissionGuard?.();
			await mapImportBatch(fresh, row => writeVerified(row.file, row.bytes));
			for (const row of state) await writeVerified(row.file, exactBytes(row.bytes));
			if (state.length && isShared()) result.notice = notice(scope, index, [], plan.kind);
			return result;
		};
		const transact = async (planner, options) => {
			if (pressureOnly) throw fail('delete-pending', 'Finish deletion recovery before saving or syncing.');
			const restoring = options?.exactRestore === true, replacing = restoring && options?.replace === true;
			if (restoring) assertRestore(options);
			if (restoring) incarnation = crypto.randomUUID();
			if (restoring && (await readJournal())?.exactIndex?.source) {
				if (typeof planner !== 'object' || planner?.kind !== 'restore') throw fail('plan', 'A restore continuation needs its verified source plan.');
				const {index} = await recover(null, {plan: planner, guard: options?.restoreGuard});
				return {index, files: Object.keys(index.notes).sort(), bodies: new Map(), generation: folderGeneration(index), readOnly: false, notice: dirty, dropped: [], kept: []};
			}
			if (restoring && !replacing) await emptyDestination();
			const ordinary = options?.ordinarySave, syncOnly = options?.syncOnly === true;
			let direct = null;
			if (!restoring && typeof planner === 'function' && isNoteFile(ordinary?.file) && validNoteId(ordinary?.id) && Array.isArray(ordinary?.expectedDigest)) {
				const compare = typeof store.compareWrite === 'function';
				const [base, body, pending] = await Promise.all([readBytes(NOTES_INDEX_FILE), readBytes(ordinary.file), readBytes(OWNER_JOURNAL_FILE)]);
				if (base != null && body != null && pending == null) {
					const frozen = parseCachedIndex(base);
					let bodyDigest;
					if (!frozen.ownerNotice && !Object.keys(frozen.deletions || {}).length && frozen.folderDeviceId &&
							frozen.notes[ordinary.file]?.id === ordinary.id && !frozen.notes[ordinary.file].trashed &&
							hasUniqueValidIds(frozen) && (compare || isTrashFree(frozen) && sameNoteListing(frozen.notes, await store.list())) &&
							(!deletion || !((await deletion.read(frozen)).record?.phase && (await deletion.read(frozen)).record.phase !== 'idle')) &&
							ordinary.expectedDigest.includes(bodyDigest = await ownedDigest(body))) {
						direct = {mode: 'save', compare, file: ordinary.file, base, body, bodyDigest, frozen, index: shallowIndex(frozen, ordinary.file), sortedFiles: indexReading.sortedFiles,
							expected: compare ? new Map([[NOTES_INDEX_FILE, base], [ordinary.file, body], [OWNER_JOURNAL_FILE, null]]) : null};
					}
				}
			} else if (!restoring && typeof planner === 'function' && options?.ordinaryCreate === true) {
				const [base, pending] = await Promise.all([readBytes(NOTES_INDEX_FILE), readBytes(OWNER_JOURNAL_FILE)]);
				if (base != null && pending == null) {
					const frozen = parseCachedIndex(base);
					if (!frozen.ownerNotice && !Object.keys(frozen.deletions || {}).length && frozen.folderDeviceId &&
							hasUniqueValidIds(frozen) && sameNoteListing(frozen.notes, await store.list()) &&
							(!deletion || !((await deletion.read(frozen)).record?.phase && (await deletion.read(frozen)).record.phase !== 'idle'))) {
						direct = {mode: 'create', compare: false, file: null, created: null, base, body: null, bodyDigest: null, frozen, index: shallowIndex(frozen, null), sortedFiles: indexReading.sortedFiles, expected: null};
					}
				}
			} else if (!restoring && typeof planner === 'function' && syncOnly) {
				const settled = await transactSync(planner, options);
				if (settled) return settled;
			}
			const shallowNotes = options?.shallowNotes === true && !restoring && !direct;
			let before = null;
			if (shallowNotes && options?.preRead && indexReading && options.preRead.index === indexReading.index && indexReceipt && equal(indexReceipt, indexReading.bytes)) {
				const [curBase, curPending] = await Promise.all([readBytes(NOTES_INDEX_FILE), readBytes(OWNER_JOURNAL_FILE)]);
				if (curPending == null && equal(curBase, indexReceipt)) before = options.preRead;
			}
			if (!before) {
				before = direct ? {index: direct.index, files: direct.sortedFiles.slice(), bodies: new Map(), generation: folderGeneration(direct.index), readOnly: false}
					: await read(shallowNotes ? {...options, readonly: true} : options);
			}
			const baseBytes = direct ? direct.base : indexReceipt, digestBytes = direct ? ownedDigest : digestOf;
			let baseDigest = indexReading?.bytes && indexReading.digest && equal(baseBytes, indexReading.bytes) ? indexReading.digest : null;
			if (!baseDigest) {
				baseDigest = await digestBytes(baseBytes);
				if (indexReading?.bytes && equal(baseBytes, indexReading.bytes)) indexReading.digest = baseDigest;
			}
			const observed = new Map(before.bodies);
			if (direct?.file) observed.set(direct.file, direct.body);
			const ordinaryAgain = () => transact(planner, {...options, ordinarySave: null, syncOnly: false, ordinaryCreate: false});
			const admit = () => { active(); options?.admit?.(); };
			const admitNew = () => { admit(); admissionGuard?.(); };
			const original = [];
			if (replacing) for (const file of await snapshotFiles()) if (file !== NOTES_INDEX_FILE) {
				fileName(file, true);
				const digest = await storedFileDigest(store, file);
				if (!digest) throw fail('changed', 'The restore destination changed before preparation.');
				original.push({file, digest});
			}
			const plan = typeof planner === 'function' ? await planner({index: direct ? shallowIndex(direct.frozen, direct.file) : shallowNotes ? shallowIndex(before.index) : (indexCopies++, copy(before.index)), files: direct ? before.files : before.files.slice(), bodies: before.bodies.size ? new Map([...before.bodies].map(([file, bytes]) => [file, bytes.slice()])) : new Map(),
				readImportReceipt: id => receiptFrom(before.index, id), digestBytes,
				readBodies: async names => {
					const requested = requestedBodies({bodies: names});
					if (direct && (!direct.file || requested.some(file => file !== direct.file))) throw fail('plan', 'An ordinary save may prepare only its admitted note.');
					const bodies = direct ? new Map(requested.map(file => [file, direct.body.slice()])) : await readBodies(before.files, requested);
					for (const [file, bytes] of bodies) observed.set(file, bytes.slice());
					return bodies;
				}}) : planner;
			if (!plan?.index) throw fail('plan', 'A notes transaction needs its complete resulting sidecar.');
			if (!restoring && folderGeneration(plan.index) !== before.generation) throw fail('stale', 'The notes folder changed; reload it before saving.');
			if (restoring && (plan.kind !== 'restore' || !plan.exactIndex || plan.removes?.length)) throw fail('plan', 'Exact restore needs the complete original sidecar and only new files.');
			let directDelta = null;
			if (direct) {
				const pNotes = plan.index.notes, fNotes = direct.frozen.notes;
				let otherChanged = false;
				if (direct.mode === 'create') {
					const pKeys = Object.keys(pNotes), arrivals = [];
					otherChanged = pKeys.length !== direct.sortedFiles.length + 1;
					if (!otherChanged) for (let i = 0; i < pKeys.length; i++) {
						const k = pKeys[i];
						if (!own(fNotes, k)) { arrivals.push(k); continue; }
						if (pNotes[k] !== fNotes[k]) { otherChanged = true; break; }
					}
					const created = arrivals.length === 1 ? arrivals[0] : null, entry = created && pNotes[created];
					if (!created || !isNoteFile(created) || !entry || !validNoteId(entry.id) || own(frozen0Tombstones(direct.frozen), entry.id) ||
						Object.values(fNotes).some(other => other.id === entry.id)) otherChanged = true;
					else direct.created = created;
				} else if (pNotes !== fNotes) {
					const pKeys = Object.keys(pNotes);
					otherChanged = pKeys.length !== direct.sortedFiles.length;
					if (!otherChanged) for (let i = 0; i < pKeys.length; i++) {
						const k = pKeys[i];
						if (k !== direct.file && pNotes[k] !== fNotes[k]) { otherChanged = true; break; }
					}
				}
				if (otherChanged) return ordinaryAgain();
				const rootOnly = indexDelta({...before.index, notes: fNotes}, {...plan.index, notes: fNotes}).root;
				const noteRows = [];
				if (direct.created) noteRows.push({file: direct.created, id: pNotes[direct.created].id, beforeId: null, entry: copy(pNotes[direct.created])});
				if (direct.file) {
					const oldE = fNotes[direct.file], nextE = pNotes[direct.file];
					if (oldE !== nextE && !jsonSame(oldE, nextE)) noteRows.push({file: direct.file, id: (nextE || oldE)?.id ?? null, beforeId: oldE?.id ?? null, entry: nextE ? copy(nextE) : null});
				}
				directDelta = {notes: noteRows, root: rootOnly};
			}
			const directUnchanged = direct && !plan.writes?.length && !plan.removes?.length && !directDelta.root.length && !directDelta.notes.length;
			const historyRow = row => typeof row.file === 'string' && row.file.startsWith('history/');
			if (direct?.mode === 'save' && !directUnchanged && (!['save', 'canonical-save'].includes(plan.kind) || plan.writes?.[0]?.file !== direct.file || plan.removes?.length || directDelta.root.length ||
					directDelta.notes.some(row => row.file !== direct.file || row.id !== ordinary.id || row.beforeId !== ordinary.id) ||
					(plan.writes || []).some(row => row.createOnly || row.requires !== undefined || row.caseSource !== undefined || row.file !== direct.file && !historyRow(row)) ||
					(plan.kind === 'save') !== (plan.writes.length === 1))) return ordinaryAgain();
			if (direct?.mode === 'create' && (plan.kind !== 'canonical-create' || plan.removes?.length || plan.controlTouches?.length ||
					directDelta.root.some(row => row.path.length !== 2 || row.path[0] !== 'noteCounters' || row.remove === true) ||
					plan.writes?.[0]?.file !== direct.created || plan.writes[0].createOnly !== true ||
					(plan.writes || []).some((row, at) => row.requires !== undefined || row.caseSource !== undefined || at > 0 && !historyRow(row)))) return ordinaryAgain();
			let after;
			if (direct) after = shallowIndex(plan.index, direct.file);
			else if (shallowNotes) {
				after = shallowIndex(plan.index);
				const afterKeys = Object.keys(after.notes);
				for (let i = 0; i < afterKeys.length; i++) {
					const f = afterKeys[i];
					if (!isImmutableJSON(after.notes[f])) after.notes[f] = copy(after.notes[f]);
				}
			} else { indexCopies++; after = copy(plan.index); }
			const writes = [], removes = [], seen = new Set(), sources = new Map(), payloads = new Map(), present = direct ? null : new Set(before.files);
			const inputs = new Map(), digests = new Map(), previousBytes = new Map();
			const plannedWrites = (plan.writes || []).map(row => {
				if (restoring) return {...row};
				const input = row.bytes ?? row.text;
				if (!inputs.has(input)) inputs.set(input, exactBytes(input));
				return {...row, bytes: inputs.get(input)};
			});
			if (store.assertRemovable) {
				for (const row of plan.removes || []) { const file = typeof row === 'string' ? row : row?.file; fileName(file); await store.assertRemovable(file); }
				if (replacing) for (const row of original) if (!plannedWrites.some(write => write.file === row.file)) await store.assertRemovable(row.file);
			}
			const mediaRow = row => isNestedFile(row.file);
			const stageSave = !restoring && ['save', 'canonical-save', 'sync-core-bytes', 'recording', 'attachment', 'pulled-media'].includes(plan.kind) && !plan.removes?.length && plannedWrites.every(row => isNoteFile(row.file) || historyRow(row) || mediaRow(row));
			let importPrevious = null;
			if (sideBySide(plan)) {
				const named = new Set();
				for (const row of plannedWrites) { fileName(row.file); if (named.has(row.file)) throw fail('plan', 'A transaction names one file twice.'); named.add(row.file); }
				importPrevious = await mapImportBatch(plannedWrites, row => readBytes(row.file));
			}
			for (let at = 0; at < plannedWrites.length; at++) {
				const row = plannedWrites[at];
				fileName(row.file, restoring); if (seen.has(row.file)) throw fail('plan', 'A transaction names one file twice.'); seen.add(row.file);
				if (restoring && store.ascii && /[^\x00-\x7f]/.test(row.file)) throw fail('name', 'This folder cannot keep the exact backup filename: ' + row.file + '. Nothing was restored.');
				const createOnly = restoring ? !replacing : row.createOnly || plan.kind === 'import' && row.replace !== true;
				const caseSource = row.caseSource, caseMove = caseSource !== undefined;
				const hasPresent = name => present ? present.has(name) : own(direct.frozen.notes, name);
				if (caseMove && (plan.kind !== 'rename' || !isNoteFile(row.file) || !isNoteFile(caseSource) || caseSource === row.file ||
					caseSource.normalize('NFC').toLowerCase() !== row.file.normalize('NFC').toLowerCase() || !hasPresent(caseSource) || hasPresent(row.file)))
					throw fail('plan', 'A case-only rename needs the exact original spelling and a free destination.');
				if (createOnly && hasPresent(row.file)) throw fail('collision', 'The import name ' + row.file + ' is occupied. Allocate a new name while holding the folder owner.');
				const bytes = restoring ? null : row.bytes, previous = importPrevious ? importPrevious[at] : direct && row.file === direct.file ? direct.body : await readBytes(row.file);
				if (bytes) payloads.set(row.file, bytes);
				if (syncStateFile(row.file)) previousBytes.set(row.file, previous);
				if (createOnly && previous != null && !caseMove) throw fail('collision', 'The import name ' + row.file + ' is occupied. Allocate a new name while holding the folder owner.');
				const previousDigest = direct && row.file === direct.file ? direct.bodyDigest : (syncStateFile(row.file) && row.previousBytes && row.expectedDigest && equal(previous, row.previousBytes) ? row.expectedDigest : await digestBytes(previous));
				if (row.expectedDigest !== undefined && row.expectedDigest !== previousDigest) throw fail('changed', 'The note changed since this edit was prepared.');
				if (restoring) {
					if (!Number.isSafeInteger(row.size) || row.size < 0 || !/^[0-9a-f]{64}$/.test(row.digest) || typeof row.read !== 'function' || row.requires !== undefined) throw fail('plan', 'Exact restore needs a verified source for each whole file.');
					writes.push({file: row.file, size: row.size, digest: row.digest, before: previousDigest});
					sources.set(row.file, row.read);
				} else if (caseMove) {
					const sourceDigest = await digestOf(await readBytes(caseSource)), removal = (plan.removes || []).find(remove => remove.file === caseSource);
					if (sourceDigest === null || previousDigest !== null && previousDigest !== sourceDigest || removal?.expectedDigest !== sourceDigest || removal.requires !== row.file || before.index.notes[caseSource]?.id !== after.notes[row.file]?.id)
						throw fail('changed', 'The case-only rename no longer proves its source. Both copies were kept.');
					const digest = await sha256(bytes), stage = '.rapier-rename-stage-' + digest + '.tmp';
					await writeVerified(stage, bytes, digest);
					writes.push({file: row.file, caseSource, sourceDigest, stage, size: bytes.length, digest, before: null});
				} else if (isImportReceiptFile(row.file)) {
					const digest = await sha256(bytes), stage = '.rapier-import-stage-' + digest + '.tmp';
					const held = await readBytes(stage);
					if (held != null && await sha256(held) !== digest) throw fail('changed', 'The import receipt stage changed. Its bytes were kept.');
					if (held == null) await writeVerified(stage, bytes);
					writes.push({file: row.file, stage, size: bytes.length, digest, before: previousDigest});
				} else if (syncStateFile(row.file)) {
					const digest = row.knownDigest || await sha256(bytes), stage = '.rapier-sync-stage-' + digest + '.tmp';
					await writeVerified(stage, bytes);
					const priorStage = previous == null ? null : '.rapier-sync-stage-' + previousDigest + '.tmp';
					if (priorStage) await writeVerified(priorStage, previous);
					writes.push({file: row.file, stage, size: bytes.length, digest, before: previousDigest, priorStage});
				} else {
					if (!digests.has(bytes)) digests.set(bytes, digestBytes(bytes));
					const digest = await digests.get(bytes), staged = stageSave && bytes.length >= SAVE_STAGE_BYTES && (isNoteFile(row.file) || historyRow(row) || mediaRow(row));
					writes.push({file: row.file, ...(staged ? {stage: saveStageName(digest), size: bytes.length} : {data: pack(bytes)}), digest,
						before: previousDigest, ...(row.requires === undefined ? {} : {requires: row.requires})});
				}
				if (present && isNoteFile(row.file)) present.add(row.file);
			}
			if (replacing) for (const row of original) if (!seen.has(row.file)) {
				removes.push({...row}); seen.add(row.file); if (present && isNoteFile(row.file)) present.delete(row.file);
			}
			for (const row of plan.removes || []) {
				const bare = typeof row === 'string', file = bare ? row : row?.file, expectedDigest = bare ? undefined : row?.expectedDigest;
				fileName(file); const digest = await removalDigest(file); if (seen.has(file) || digest == null) throw fail('plan', 'A transaction cannot remove an absent or duplicate file.'); seen.add(file);
				if (!bare && expectedDigest !== digest) throw fail('changed', 'The note changed since this removal was prepared.');
				removes.push({file, digest: bare ? digest : expectedDigest, ...(row.requires === undefined ? {} : {requires: row.requires})}); if (present && isNoteFile(file)) present.delete(file);
			}
			const byFile = new Map(writes.map(row => [row.file, row]));
			for (const row of [...writes, ...removes]) if (row.requires !== undefined &&
				(!byFile.has(row.requires) || byFile.get(row.requires).requires !== undefined || row.requires === row.file ||
				 writes.includes(row) && writes.indexOf(byFile.get(row.requires)) >= writes.indexOf(row))) throw fail('plan', 'A file operation must follow its independent prerequisite write.');
			let existingById = null;
			if (!restoring && direct) {
				if (plan.canonical !== undefined && (!Array.isArray(plan.canonical) || !plan.canonical.length)) throw fail('plan', 'Canonical publication needs exact note proofs.');
				const proofs = new Map();
				for (const proof of plan.canonical || []) {
					if (!proof || !isNoteFile(proof.file) || !validNoteId(proof.id) || proofs.has(proof.id) || proof.history !== 'history/' + manifestName(proof.id) ||
						!/^[a-f0-9]{64}$/.test(proof.ledger) || after.notes[proof.file]?.id !== proof.id || after.notes[proof.file]?.canonicalHistory !== proof.ledger)
						throw fail('plan', 'The canonical publication does not describe its exact note.');
					proofs.set(proof.id, proof);
				}
				if (direct.created) {
					const entry = after.notes[direct.created];
					if (entry.canonicalHistory && !proofs.has(entry.id)) throw fail('notes_history_unavailable', 'A note body and its canonical history must be published together.');
					stampNoteControls(undefined, entry, before.generation + 1, undefined);
					directDelta.notes[0].entry = copy(entry);
				}
				if (direct.file) {
					const prevEntry = direct.frozen.notes[direct.file], entry = after.notes[direct.file], written = byFile.get(direct.file);
					if (prevEntry?.canonicalHistory && !entry.canonicalHistory) throw fail('notes_history_unavailable', 'A transaction cannot detach canonical note history.');
					if (entry.canonicalHistory && (written || prevEntry?.canonicalHistory !== entry.canonicalHistory) && !proofs.has(entry.id))
						throw fail('notes_history_unavailable', 'A note body and its canonical history must be published together.');
					const touches = [];
					for (const row of plan.controlTouches || []) {
						if (!row || row.id !== entry.id || !Array.isArray(row.groups) || row.groups.some(group => !Object.hasOwn(NOTE_CONTROL_GROUPS, group))) return ordinaryAgain();
						touches.push(...row.groups);
					}
					stampNoteControls(prevEntry, entry, before.generation + 1, touches.length ? touches : undefined);
					const refreshed = directDelta.notes[0];
					if (refreshed) refreshed.entry = copy(entry);
					else if (!jsonSame(prevEntry, entry)) directDelta.notes.push({file: direct.file, id: entry.id, beforeId: prevEntry.id, entry: copy(entry)});
				}
			} else if (!restoring) {
				if (plan.canonical !== undefined && (!Array.isArray(plan.canonical) || !plan.canonical.length)) throw fail('plan', 'Canonical publication needs exact note proofs.');
				let byId;
				if (shallowNotes && indexReading && before.index === indexReading.index) {
					if (!indexReading.byId) {
						const built = new Map(), bKeys = Object.keys(before.index.notes);
						for (let i = 0; i < bKeys.length; i++) { const f = bKeys[i], e = before.index.notes[f]; built.set(e.id, {file: f, entry: e}); }
						indexReading.byId = built;
					}
					byId = existingById = indexReading.byId;
				} else {
					byId = existingById = new Map();
					const beforeKeys = Object.keys(before.index.notes);
					for (let i = 0; i < beforeKeys.length; i++) {
						const f = beforeKeys[i], e = before.index.notes[f];
						byId.set(e.id, {file: f, entry: e});
					}
				}
				const proofs = new Map();
				for (const proof of plan.canonical || []) {
					if (!proof || !isNoteFile(proof.file) || !validNoteId(proof.id) || proofs.has(proof.id) || proof.history !== 'history/' + manifestName(proof.id) ||
						!/^[a-f0-9]{64}$/.test(proof.ledger) || after.notes[proof.file]?.id !== proof.id || after.notes[proof.file]?.canonicalHistory !== proof.ledger)
						throw fail('plan', 'The canonical publication does not describe its exact note.');
					proofs.set(proof.id, proof);
				}
				const afterKeys = Object.keys(after.notes);
				for (let i = 0; i < afterKeys.length; i++) {
					const file = afterKeys[i], entry = after.notes[file];
					if (shallowNotes && before.index.notes[file] === entry && !byFile.has(file)) continue;
					const previous = byId.get(entry.id), written = byFile.get(file);
					if (previous?.entry.canonicalHistory && !entry.canonicalHistory) throw fail('notes_history_unavailable', 'A transaction cannot detach canonical note history.');
					if (entry.canonicalHistory && (written || previous?.file !== file || previous?.entry.canonicalHistory !== entry.canonicalHistory) && !proofs.has(entry.id))
						throw fail('notes_history_unavailable', 'A note body and its canonical history must be published together.');
				}
				let allPresentAccounted = afterKeys.length === present.size;
				if (allPresentAccounted) {
					for (const file of present) if (!own(after.notes, file)) { allPresentAccounted = false; break; }
				}
				if (!allPresentAccounted) throw fail('plan', 'The resulting sidecar must describe every resulting note exactly once.');
				const touches = new Map();
				for (const row of plan.controlTouches || []) {
					if (!row || !byId.has(row.id) || !Array.isArray(row.groups) || row.groups.some(group => !Object.hasOwn(NOTE_CONTROL_GROUPS, group))) throw fail('plan', 'Invalid control intent.');
					touches.set(row.id, [...(touches.get(row.id) || []), ...row.groups]);
				}
				for (let i = 0; i < afterKeys.length; i++) {
					const entry = after.notes[afterKeys[i]], prev = byId.get(entry.id)?.entry;
					if (prev === entry && !touches.has(entry.id)) continue;
					stampNoteControls(prev, entry, before.generation + 1, touches.get(entry.id));
				}
			} else if (Object.keys(after.notes).length !== present.size || [...present].some(file => !own(after.notes, file))) {
				throw fail('plan', 'The resulting sidecar must describe every resulting note exactly once.');
			}
			if (!restoring && !writes.length && !removes.length && (direct ? !directDelta.notes.length && !directDelta.root.length : jsonSame(before.index, after))) {
				{ const pending = await readJournal(); if (pending) throw fail('pending', pending.exactIndex ? 'A restore is unfinished. Choose the same backup in Import to finish it.' : 'A pending notes journal must finish before another starts.'); }
				for (const [file, bytes] of observed) if (!equal(bytes, await readBytes(file))) throw fail('changed', 'The note changed before the transaction was admitted.');
				if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== baseDigest) throw fail('changed', 'The folder sidecar changed before the transaction was admitted.');
				await options?.admissionGuard?.();
				return {...before, bodies: new Map()};
			}
			delete after.ownerNotice;
			after.folderGeneration = before.generation + 1;
			if (!Number.isSafeInteger(after.folderGeneration)) throw fail('generation', 'The notes folder generation is exhausted.');
			const computedDelta = direct ? directDelta : indexDelta(before.index, after);
			let precheckedIds = Boolean(direct);
			if (!precheckedIds && shallowNotes && verifiedIdSet.has(before.index)) {
				const addedIds = new Set();
				precheckedIds = true;
				for (let i = 0; i < computedDelta.notes.length; i++) {
					const r = computedDelta.notes[i];
					if (r.entry !== null) {
						const id = r.entry.id;
						if (id !== undefined && (!validNoteId(id) || addedIds.has(id) || r.beforeId !== id && existingById?.has(id))) { precheckedIds = false; break; }
						if (id !== undefined) addedIds.add(id);
					}
				}
			}
			const journal = {version: 2, kind: plan.kind || 'write', baseGeneration: before.generation, generation: after.folderGeneration, baseDigest, delta: computedDelta, writes, removes, ...(plan.canonical ? {canonical: copy(plan.canonical)} : {}), ...(precheckedIds ? {_idsPrechecked: true} : {})};
			if (stageSave && writes.some(row => row.stage !== undefined)) journal.staging = 'preparing';
			if (restoring) {
				const aliases = new Set();
				for (const file of [...writes.map(row => row.file), NOTES_INDEX_FILE]) {
					const folded = file.normalize('NFC').toLowerCase();
					if (aliases.has(folded)) throw fail('name', 'Backup filenames differ only by case or Unicode spelling. This folder cannot safely restore both: ' + file + '.');
					aliases.add(folded);
				}
				for (const file of [...writes.map(row => row.file), NOTES_INDEX_FILE]) {
					const parts = file.normalize('NFC').toLowerCase().split('/'), name = parts.pop();
					for (let i = 1; i <= parts.length; i++) if (aliases.has(parts.slice(0, i).join('/'))) throw fail('name', 'A backup filename is also needed as a folder: ' + file + '. Nothing was restored.');
					parts.push('.' + name + '.tmp');
					if (aliases.has(parts.join('/'))) throw fail('name', 'A backup filename conflicts with atomic file staging: ' + parts.join('/') + '. Nothing was restored.');
				}
				const bytes = exactBytes(plan.exactIndex), raw = parseIndex(decode(bytes));
				folderGeneration(raw);
				if (raw.ownerNotice || Object.keys(raw.deletions || {}).length) throw fail('plan', 'The backup has an unfinished operation. Nothing was restored.');
				raw.folderGeneration = after.folderGeneration;
				if (serializeIndex(raw) !== serializeIndex(after)) throw fail('plan', 'Exact restore must use the original complete sidecar.');
				journal.exactIndex = {data: pack(bytes), digest: await sha256(bytes), base: baseBytes == null ? null : pack(baseBytes), phase: 'preparing', ...(replacing ? {original} : {})};
				if (plan.restoreSource !== undefined) {
					if (!/^[0-9a-f]{64}$/.test(plan.restoreSource)) throw fail('plan', 'The restore source identity is unreadable.');
					journal.exactIndex.source = plan.restoreSource; journal.exactIndex.cursor = 0;
				}
				const canonical = Object.entries(raw.notes).filter(([, entry]) => entry.canonicalHistory).map(([file, entry]) =>
					({file, id: entry.id, history: 'history/' + manifestName(entry.id), ledger: entry.canonicalHistory}));
				if (canonical.length) journal.canonical = canonical;
				for (const old of original) for (const next of writes) {
					const a = old.file.normalize('NFC').toLowerCase(), b = next.file.normalize('NFC').toLowerCase();
					if (a === b && old.file !== next.file || a.startsWith(b + '/') || b.startsWith(a + '/')) throw fail('name', 'The restore paths conflict with existing files. Existing files were kept.');
				}
				let prefix;
				do { prefix = '.rapier-restore-' + globalThis.crypto.randomUUID().replace(/-/g, '') + '-'; }
				while ([...aliases, ...original.map(row => row.file.normalize('NFC').toLowerCase())].some(name => name.startsWith(prefix) || name.startsWith('.' + prefix)));
				writes.forEach((row, number) => { row.stage = prefix + number; });
				if (!replacing) await emptyDestination();
			}
			const admissionBytes = journalBytes(journal);
			if (direct?.compare) {
				admitNew();
				await options?.admissionGuard?.();
				if (!await store.compareWrite(direct.expected, new Map([[OWNER_JOURNAL_FILE, admissionBytes]]), {guard: admitNew})) return ordinaryAgain();
				if (!equal(await readBytes(OWNER_JOURNAL_FILE), admissionBytes)) throw fail('verify', 'The notes folder did not keep its admitted journal.');
				indexReceipt = baseBytes;
			} else {
				{ const pending = await readJournal(); if (pending) throw fail('pending', pending.exactIndex ? 'A restore is unfinished. Choose the same backup in Import to finish it.' : 'A pending notes journal must finish before another starts.'); }
				if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== baseDigest) throw fail('changed', 'The folder sidecar changed before the transaction was admitted.');
				await options?.admissionGuard?.();
				admitNew(); await writeVerified(OWNER_JOURNAL_FILE, admissionBytes);
			}
			if (journal.staging === 'preparing') {
				for (const row of saveStages(journal)) {
					const bytes = payloads.get(row.file), held = await readBytes(row.stage);
					if (held != null && !equal(held, bytes)) throw fail('changed', 'The save stage changed. Its bytes and the pending journal were kept.');
					if (held == null) await writeVerified(row.stage, bytes);
				}
				for (const row of writes) if (await digestOf(await readBytes(row.file)) !== row.before) throw fail('changed', 'A note changed during save preparation. Its bytes and the unfinished save were kept.');
				if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== baseDigest || !equal(await readBytes(OWNER_JOURNAL_FILE), admissionBytes)) throw fail('changed', 'The folder changed during save preparation. Its bytes and the unfinished save were kept.');
				await options?.admissionGuard?.();
				admit();
				journal.staging = 'ready';
				await writeJournal(journal);
			}
			if (restoring && !journal.exactIndex.source) {
				for (const row of writes) {
					const bytes = exactBytes(await sources.get(row.file)());
					if (bytes.length !== row.size || await sha256(bytes) !== row.digest) throw fail('changed', 'The source backup changed during restore: ' + row.file + '. Nothing was published; keep the source backup.');
					if (await readBytes(row.stage) != null || await digestOf(await readBytes(row.file)) !== row.before || await digestOf(await readBytes(NOTES_INDEX_FILE)) !== baseDigest) throw fail('changed', 'The folder changed during restore preparation. Its files were kept.');
					await writeVerified(row.stage, bytes);
				}
				if (await digestOf(await readBytes(NOTES_INDEX_FILE)) !== baseDigest) throw fail('changed', 'The folder sidecar changed during restore preparation. It was kept.');
				if (replacing) {
					const staging = new Set(writes.map(row => row.stage)), prior = new Set(original.map(row => row.file));
					const held = (await snapshotFiles()).filter(file => file !== NOTES_INDEX_FILE && file !== OWNER_JOURNAL_FILE && !staging.has(file));
					if (held.length !== original.length || held.some(file => !prior.has(file))) throw fail('changed', 'The library changed while preparing restore.');
					for (const row of original) if (await storedFileDigest(store, row.file) !== row.digest) throw fail('changed', 'The library changed while preparing restore.');
				}
				journal.exactIndex.phase = 'ready';
				await writeJournal(journal);
			}
			const {index: recovered} = await recover({index: before.index, journal, payloads, previousBytes, historyPreparation: plan.historyPreparation, fastDirect: Boolean(direct || precheckedIds)},
				restoring && journal.exactIndex.source ? {plan, guard: options?.restoreGuard} : null);
			const dropped = lastDropped, kept = lastKept; lastDropped = []; lastKept = [];
			await tryArmDeletion(recovered);
			const outFiles = indexReading?.sortedFiles && indexReading.index.folderGeneration === recovered.folderGeneration ? indexReading.sortedFiles.slice() : Object.keys(recovered.notes).sort();
			return {index: recovered, files: outFiles, bodies: new Map(), generation: folderGeneration(recovered), readOnly: false, notice: dirty, dropped, kept};
		};
		let jobs = Promise.resolve(), releasePromise;
		const serial = fn => (...args) => {
			if (releaseStarted) return Promise.reject(fail('released', 'This notes transaction no longer accepts work.'));
			const result = jobs.catch(() => {}).then(() => fn(...args));
			jobs = result; return result;
		};
		const restoreWriter = async source => {
			active();
			const journal = await readJournal();
			if (!journal) return null;
			const exact = journal.kind === 'restore' && journal.exactIndex;
			if (!exact?.source || exact.source !== source) throw fail('changed', 'Select the same verified backup to continue this restore. Its files were kept.');
			const bytes = unpack(exact.data), index = parseIndex(decode(bytes));
			if (await digestOf(bytes) !== exact.digest || !/^[0-9a-f]{32}$/.test(index.folderDeviceId || ''))
				throw fail('corrupt', 'The pending restore writer is unreadable. Its files were kept.');
			return index.folderDeviceId;
		};
		const writeHistoryOwned = serial(async (file, bytes, immutable) => {
			active();
			if (pressureOnly) throw fail('pending', 'This lease is reserved for low-space Trash deletion.');
			if (await readJournal()) await recover();
			const held = immutable ? await readBytes(file) : null;
			if (held != null) {
				if (!equal(held, bytes)) throw fail('verify', 'The retained history object has different bytes; this version is not verified');
				return false;
			}
			admissionGuard?.();
			active();
			await writeVerified(file, bytes);
			return true;
		});
		const writeHistory = (path, value, {immutable = false} = {}) => {
			const bytes = exactBytes(value), file = historyPath(path);
			return writeHistoryOwned(file, bytes, immutable);
		};
		return {writeHistory, restoreWriter: serial(restoreWriter), pressureDelete: pressureDelete && serial(pressureDelete), read: serial(read), readNote: serial(readNote), readImportReceipt: serial(async id => receiptFrom((await read()).index, id)), rebuildIndex: serial(rebuildIndex), recover: serial(async () => (await recover()).index), commitIndex: serial(commitIndex), transact: serial(transact), release: () => {
			if (releasePromise) return releasePromise;
			releaseStarted = true;
			releasePromise = (async () => { await jobs.catch(() => {}); released = true; unlock(); await settled; })();
			return releasePromise;
		}};
	}
	async function read(scope, options) {
		const requested = requestedBodies(options);
		let pressureRecovery = false;
		if (store.writable === false && deletion && (!isShared() || locks?.request && channel?.postMessage)) { const state = await deletion.read(await readIndex()); pressureRecovery = !!state.record && state.record.phase !== 'idle'; }
		if (store.writable === false && !pressureRecovery || isShared() && (!locks?.request || !channel?.postMessage)) {
			const pending = await readBytes(OWNER_JOURNAL_FILE), first = await readBytes(NOTES_INDEX_FILE), index = parseIndex(first == null ? null : decode(first));
			if (pending != null || index.deletions && Object.keys(index.deletions).length) throw fail('read-only', 'This notes folder needs ' + (notesHostWords().native ? 'Web Locks' : 'a browser with Web Locks') + ' to finish a pending operation.');
			const pressure = deletion ? await deletion.read(index) : null, row = pressure?.record;
			const listing = await store.list(); let files = listing.filter(isNoteFile).sort();
			if (row && row.phase !== 'idle' && (row.phase === 'detached' || await deletion.api.read(deletion.heldName(row)) != null)) {
				for (const [file, entry] of Object.entries(index.notes)) if (entry.id === row.id && await sha256(exactBytes(file)) === row.fileDigest) files = files.filter(name => name !== file);
			}
			const bodies = await readBodies(files, requested), after = deletion ? await deletion.read(index) : null;
			if (!equal(first, await readBytes(NOTES_INDEX_FILE)) || !equal(pending, await readBytes(OWNER_JOURNAL_FILE)) || pressure && pressure.slots.some((bytes, slot) => !equal(bytes, after.slots[slot]))) throw fail('busy', 'The notes folder is changing. Try opening it again.');
			return {index: reconcile(index, files).index, files, listing, bodies, generation: folderGeneration(index), readOnly: true, notice: null, ...(row && row.phase !== 'idle' ? {pressurePending: {record: row, error: 'A writable folder lease is needed to finish this deletion.'}} : {})};
		}
		let lease;
		try { lease = await acquire(scope); } catch (error) { if (error?.code === 'read-only' && store.writable === false) return read(scope, {bodies: requested}); throw error; }
		try { return await lease.read({...options, bodies: requested}); } finally { await lease.release(); }
	}
	async function readImportReceipt(scope, id) {
		if (store.writable === false || isShared() && (!locks?.request || !channel?.postMessage)) {
			const first = await readBytes(NOTES_INDEX_FILE), pending = await readBytes(OWNER_JOURNAL_FILE);
			const snapshot = await read(scope), held = await receiptFrom(snapshot.index, id);
			if (!equal(first, await readBytes(NOTES_INDEX_FILE)) || !equal(pending, await readBytes(OWNER_JOURNAL_FILE)))
				throw fail('busy', 'The folder changed while its import receipt was read. Try again.');
			return held;
		}
		let lease;
		try { lease = await acquire(scope); } catch (error) { if (error?.code === 'read-only' && store.writable === false) return readImportReceipt(scope, id); throw error; }
		try { return await lease.readImportReceipt(id); } finally { await lease.release(); }
	}
	const validateDeletionScratch = async () => {
		if (!deletion) return;
		const index = await readIndex(), state = await deletion.read(index), names = deletion.api.list && store.deletePressure ? await deletion.api.list() : (await store.list()).filter(isDeletePrivateName);
		for (const slot of [0, 1]) if (state.slots[slot] != null && !names.includes(deleteFrameName(slot))) names.push(deleteFrameName(slot));
		if (store.deletePressure && await deletion.api.read(DELETE_RESERVE_FILE) != null && !names.includes(DELETE_RESERVE_FILE)) names.push(DELETE_RESERVE_FILE);
		await deleteIdleScratch(index, names, name => deletion.api.read(name));
	};
	const pendingDeletion = async () => { if (!deletion) return null; const state = await deletion.read(await readIndex()); return state.record?.phase !== 'idle' ? state.record : null; };
	const captureDeletion = async scope => {
		if (!deletion) return null;
		let lease;
		try {
			if (!isShared() || locks?.request && channel?.postMessage) lease = await acquire(scope, {deletePressure: true});
			const first = await readBytes(NOTES_INDEX_FILE), index = parseIndex(first == null ? null : decode(first)), state = await deletion.read(index);
			if (!state.record || state.record.phase === 'idle') return null;
			const entries = await deletion.capture(); if (first != null) entries.set(NOTES_INDEX_FILE, first);
			const held = deletion.heldName(state.record), heldBytes = await deletion.api.read(held); if (heldBytes != null) entries.set(held, heldBytes);
			const sources = new Map();
			if (await digestOf(first) === state.record.baseDigest) for (const [file, entry] of Object.entries(index.notes)) {
				if (entry.id !== state.record.id || await sha256(exactBytes(file)) !== state.record.fileDigest) continue;
				const bytes = await readBytes(file); sources.set(file, bytes); if (bytes != null) entries.set(file, bytes);
			}
			const after = await deletion.read(index);
			if (!equal(first, await readBytes(NOTES_INDEX_FILE)) || state.slots.some((bytes, slot) => !equal(bytes, after.slots[slot])) || !equal(heldBytes, await deletion.api.read(held))) throw fail('busy', 'Deletion recovery changed during capture. Try again.');
			for (const [file, bytes] of sources) if (!equal(bytes, await readBytes(file))) throw fail('busy', 'The selected note changed during recovery capture. Try again.');
			return {certified: false, kind: 'deletion-recovery', entries: [...entries].map(([name, bytes]) => ({name, bytes}))};
		} finally { await lease?.release(); }
	};
	return {admitOpen, keepDeletion, validateDeletionScratch, pendingDeletion, captureDeletion, assertRestore, isShared, get syncStateStamp() { return syncStateStamp; }, get incarnation() { return incarnation; }, get contentGeneration() { return contentGeneration; }, get indexParses() { return indexParses; }, get indexCopies() { return indexCopies; }, get pending() { return pending.size; }, settle, acquire, read, readImportReceipt, writeHistory: async (scope, path, value, options) => { const bytes = exactBytes(value), file = historyPath(path), lease = await acquire(scope); try { return await lease.writeHistory(file, bytes, options); } finally { await lease.release(); } }, transact: async (scope, plan, options) => { if (options?.exactRestore === true) assertRestore(options); const lease = await acquire(scope); try { return await lease.transact(plan, options); } finally { await lease.release(); } }, close: () => { closed = true; channel?.removeEventListener?.('message', receive); }};
}

