import {cloneJSON, parseJSON, stringifyJSON, inheritJSON} from './json-custody.mjs';
// SPDX-License-Identifier: AGPL-3.0-only
import {emptyIndex, parseIndex, isNoteFile, isMarkdownNote, noteFileName, orderAfter, serializeIndex} from './model.mjs';
import {exactBytes, sha256} from './integrity.mjs';
import {OWNER_JOURNAL_FILE} from './owner.mjs';
import {ZIP_READ_MAX_BYTES, ZIP_WRITE_METADATA_BYTES} from './zip.mjs';
import {recordingStem} from './recording-files.mjs';
import {scanLinks, resolveAssetPath} from './links.mjs';
import {isFilePath, noteFolder} from './note-files.mjs';
import {manifestName, parseManifest, rekeyManifest, rewriteHistoryReferences, serializeManifest, readCanonical} from './history.mjs';
import {attachmentSizeWords} from './size-words.mjs';
import {SYNC_STATE_FILE} from './sync-state.mjs';
import {importReceiptMembers, readImportReceiptFile} from './import-storage.mjs';

import {BACKUP_MANIFEST_FILE, backupHeader, backupManifestBytes} from './backup-format.mjs';

export {BACKUP_MANIFEST_FILE};
export const BACKUP_INDEX_MAX_BYTES = 8 * 1024 * 1024;
const tooLarge = (what, bound) => new Error(what + ' is over ' + attachmentSizeWords(bound) + ', more than Rapier reads from one backup file');
const decode = bytes => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
const copy = cloneJSON;
const fold = name => name.normalize('NFC').toLowerCase();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function backupPath(name) {
	if (name === OWNER_JOURNAL_FILE) throw new Error('a folder transaction is pending; its journal is not a backup file');
	if (typeof name !== 'string' || !name || /[\\\0]/.test(name) || name.startsWith('/') || /^[a-z]:/i.test(name)
		|| name.split('/').some(part => part === '.' || part === '..' || !part)) throw new Error(`backup path is not a file relative to the folder: ${name}`);
}
function inventory(entries) {
	if (!Array.isArray(entries) || entries.length > 65534) throw new Error('a backup needs at most 65534 entries');
	const seen = new Set(); let total = 0;
	return entries.map(entry => {
		const name = entry?.name;
		backupPath(name);
		if (seen.has(name)) throw new Error(`duplicate backup file: ${name}`);
		seen.add(name);
		const bytes = exactBytes(entry.bytes ?? entry.text);
		total += bytes.length;
		if (total > ZIP_READ_MAX_BYTES) throw tooLarge('this backup', ZIP_READ_MAX_BYTES);
		return {name, bytes, ...(entry.modified === undefined ? {} : {modified: entry.modified})};
	});
}
function indexFrom(files) {
	const sidecar = files.find(file => file.name === 'notes.json');
	if (!sidecar) throw new Error('a Rapier backup needs notes.json');
	if (sidecar.bytes.length > BACKUP_INDEX_MAX_BYTES) throw tooLarge('this backup\'s notes.json', BACKUP_INDEX_MAX_BYTES);
	let text;
	try { text = decode(sidecar.bytes).replace(/^\uFEFF/, ''); }
	catch (_) { throw new Error('notes.json is not valid UTF-8'); }
	if (!text.trim()) throw new Error('notes.json is empty; this is not a complete snapshot');
	const index = parseIndex(text);
	return {index, sidecar, raw: parseJSON(text)};
}
const BACKUP_WRAPPED = Symbol('backup wrapped');
const recordBytes = file => file.bytes !== undefined || file.text !== undefined ? (file.bytes ?? file.text ?? '').length : file.size;
const finderDirectory = (name, prefix) => name.endsWith('/') && (name.startsWith(prefix) || prefix.startsWith(name));
const finderCopy = (name, prefix) => finderDirectory(name, '__MACOSX/' + prefix) ||
	name.startsWith('__MACOSX/' + prefix) && !name.endsWith('/') && name.slice(name.lastIndexOf('/') + 1).startsWith('._');
function snapshotRoot(files) {
	const same = {files, wrapped: false};
	if (files.some(file => file?.name === 'notes.json')) return same;
	const roots = files.filter(file => typeof file?.name === 'string' && file.name.endsWith('/notes.json'));
	if (!roots.length) return same;
	const root = roots.reduce((a, b) => a.name.length <= b.name.length ? a : b);
	const prefix = root.name.slice(0, -'notes.json'.length);
	const members = [];
	for (const file of files) {
		const name = file?.name;
		if (typeof name !== 'string' || name.endsWith('/') && recordBytes(file) !== 0) return same;
		if (finderDirectory(name, prefix) || finderCopy(name, prefix)) continue;
		if (!name.startsWith(prefix)) return same;
		members.push(file);
	}
	return {wrapped: true, files: members.map(file => {
		const name = file.name.slice(prefix.length);
		backupPath(name);
		return {...file, name};
	})};
}
function coherence(files, index) {
	const present = new Set(files.filter(file => isNoteFile(file.name)).map(file => file.name));
	const missing = Object.keys(index.notes).filter(name => !present.has(name));
	const unindexed = [...present].filter(name => !Object.hasOwn(index.notes, name));
	return {missing, unindexed};
}

export function backupManifestHeader(files, {appVersion, stamp} = {}) {
	if (typeof appVersion !== 'string' || !appVersion || !Number.isFinite(stamp)) throw new Error('a backup manifest needs the app version and snapshot stamp');
	const {index} = indexFrom(files), {missing, unindexed} = coherence(files, index);
	if (index.transaction || Object.keys(index.deletions || {}).length) throw new Error('a folder transaction is pending; recover it before making a backup');
	if (missing.length || unindexed.length) throw new Error('the notes folder changed or needs reconciliation before backup: ' + [...missing, ...unindexed].join(', '));
	return backupHeader(index, {appVersion, stamp});
}

export async function withBackupManifest(entries, {appVersion, stamp, subtle} = {}) {
	const files = inventory(entries);
	if (files.length >= 65534) throw new Error('a backup needs room for its manifest below the ZIP64 sentinel count');
	if (files.some(file => file.name === BACKUP_MANIFEST_FILE)) throw new Error('the backup manifest is generated, not a folder file');
	const manifest = backupManifestHeader(files, {appVersion, stamp});
	await importReceiptMembers(indexFrom(files).index, row => readImportReceiptFile(row, name => files.find(file => file.name === name)?.bytes ?? null));
	for (const file of files.slice().sort((a, b) => compare(a.name, b.name))) manifest.files.push({name: file.name, bytes: file.bytes.length, sha256: await sha256(file.bytes, {subtle})});
	return {manifest, entries: [...files, {name: BACKUP_MANIFEST_FILE, bytes: backupManifestBytes(manifest), modified: stamp}]};
}

function manifestFrom(bytes) {
	let manifest;
	try { manifest = parseJSON(decode(bytes).replace(/^\uFEFF/, '')); }
	catch (_) { throw new Error('rapier-backup.json is not readable JSON'); }
	if (!manifest || manifest.format !== 'rapier-notes-backup' || manifest.version !== 1 || !Array.isArray(manifest.files)
		|| typeof manifest.appVersion !== 'string' || !manifest.appVersion || !Number.isFinite(manifest.stamp)) throw new Error('rapier-backup.json has an unsupported shape');
	return manifest;
}
function manifestDeclarations(manifest, files, index, sizeOf, partOnly = false, lose = (name, error) => { throw error; }, lost = new Set()) {
	const digests = new Map();
	if (!manifest) return digests;
	if (index.transaction || Object.keys(index.deletions || {}).length) throw new Error('a folder transaction is pending in the backup');
	if (manifest.folderGeneration !== index.folderGeneration) throw new Error('the backup manifest folder generation does not match notes.json');
	if (JSON.stringify(manifest.revision) !== JSON.stringify(index.revision ?? null)) throw new Error('the backup manifest sidecar revision does not match notes.json');
	const byName = new Map(files.map(file => [file.name, file]));
	for (const entry of manifest.files) {
		backupPath(entry?.name);
		if (entry.name === BACKUP_MANIFEST_FILE) throw new Error('a manifest cannot list itself');
		const file = byName.get(entry.name), invalid = () => new Error('the backup manifest has a missing, duplicate or invalid file: ' + String(entry.name));
		if (digests.has(entry.name) || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw invalid();
		digests.set(entry.name, entry.sha256); byName.delete(entry.name);
		if (!file) lose(entry.name, invalid());
		else if (sizeOf(file) !== entry.bytes) lose(entry.name, new Error(`backup length mismatch: ${entry.name}`));
	}
	if (byName.size) throw new Error('the backup manifest file set does not match the archive');
	if (!partOnly) {
		const omitted = manifest.omitted || [], names = new Set(files.map(row => row.name));
		if (!Array.isArray(omitted)) throw new Error('the backup omission list is invalid');
		for (const row of omitted) {
			backupPath(row?.name);
			if (names.has(row.name) || row.name === 'notes.json' || row.name === BACKUP_MANIFEST_FILE || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || typeof row.reason !== 'string' || !row.reason) throw new Error('the backup omission list is invalid');
			names.add(row.name);
		}
		const {missing, unindexed} = coherence([...files, ...omitted, ...[...lost].map(name => ({name}))], index);
		if (missing.length || unindexed.length) throw new Error('the verified backup sidecar and note set disagree: ' + [...missing, ...unindexed].join(', '));
	}
	return digests;
}
function verificationOf(manifest) {
	return manifest
		? {status: 'verified', message: 'The backup file set, byte lengths and SHA-256 digests were verified.'}
		: {status: 'unverified', message: 'Restored an archive without a manifest (a folder zipped by hand, not a Rapier backup); its snapshot could not be verified.'};
}
function snapshotParts(entries) {
	if (!Array.isArray(entries) || !entries.length) throw new Error('no backup was supplied');
	if (entries.every(Array.isArray)) return entries;
	if (entries.every(row => Array.isArray(row?.entries))) return entries.map(row => row.entries);
	return rootsOf(entries).map(root => root.entries);
}
const canonical = value => stringifyJSON(value, 0, true);
const sameSet = manifest => canonical(inheritJSON({...manifest, set: inheritJSON({...manifest.set, part: 0}, manifest.set)}, manifest));

export function backupSetId(entries) {
	const file = entries.find(row => row.name === BACKUP_MANIFEST_FILE);
	if (!file) return null;
	try { const value = manifestFrom(exactBytes(file.bytes ?? file.text)); return /^[0-9a-f]{64}$/.test(value.set?.id) ? value.set.id : null; }
	catch (_) { return null; }
}
function setDeclarations(manifest, index) {
	const set = manifest.set;
	if (!set || !/^[0-9a-f]{64}$/.test(set.id) || !Number.isSafeInteger(set.count) || set.count < 2 || set.count > 65533
		|| !Number.isSafeInteger(set.part) || set.part < 1 || set.part > set.count || !Array.isArray(set.parts) || set.parts.length !== set.count)
		throw new Error('the backup set has an invalid part table');
	const global = new Map(manifest.files.map(row => [row?.name, row]));
	manifestDeclarations(manifest, manifest.files.map(row => ({name: row?.name, size: row?.bytes})), index, row => row.size);
	const assigned = new Set();
	for (let i = 0; i < set.count; i++) {
		const part = set.parts[i], seen = new Set();
		if (part?.number !== i + 1 || !Array.isArray(part.files) || !part.files.length || part.files.length > 65533) throw new Error('the backup set has an invalid part file list');
		for (const row of part.files) {
			const declared = global.get(row?.name);
			if (!declared || row.bytes !== declared.bytes || row.sha256 !== declared.sha256 || seen.has(row.name)
				|| row.name !== 'notes.json' && assigned.has(row.name)) throw new Error('the backup set file lists disagree: ' + String(row?.name));
			seen.add(row.name); assigned.add(row.name);
		}
		if (!seen.has('notes.json')) throw new Error('each backup part needs the original notes.json');
	}
	if (assigned.size !== global.size) throw new Error('the backup set leaves files out of its part table');
	return set;
}
export async function verifyBackup(entries, options = {}) {
	const unwrapped = snapshotParts(entries).map(snapshotRoot), parts = unwrapped.map(part => inventory(part.files));
	const checked = await verifyBackupStream({parts: parts.map((files, i) => ({[BACKUP_WRAPPED]: unwrapped[i].wrapped,
		entries: files.map(file => ({name: file.name, size: file.bytes.length, read: async () => file.bytes}))}))}, options);
	const originals = new Map();
	for (const part of parts) for (const file of part) if (!originals.has(file.name)) originals.set(file.name, file);
	if (checked.verification.lost) originals.set('notes.json', {name: 'notes.json', bytes: checked.indexBytes});
	return {...checked, files: checked.files.map(file => originals.get(file.name))};
}

export async function verifyBackupStream(archive, {subtle, signal, notes = false, partial = false, salvage = false} = {}) {
	const input = archive?.parts || [archive];
	if (!Array.isArray(input) || !input.length || input.length > 65533) throw new TypeError('a streamed backup needs its ZIP parts');
	const check = () => { if (signal?.aborted) throw signal.reason || new Error('backup verification was canceled'); };
	const lost = new Set(), lose = (name, error) => { check(); if (!salvage || name === 'notes.json') throw error; lost.add(name); };
	const read = async file => {
		check(); const bytes = exactBytes(await file.read()); check();
		if (bytes.length !== file.size) throw new Error('backup length mismatch: ' + file.name);
		return bytes;
	};
	const parts = [];
	for (const part of input) {
		if (!Array.isArray(part?.entries) || part.entries.length > 65534) throw new TypeError('a streamed backup needs a bounded ZIP directory');
		const seen = new Set();
		const unwrapped = snapshotRoot(part.entries), wrapped = unwrapped.wrapped || part[BACKUP_WRAPPED] === true;
		const all = unwrapped.files.map(entry => {
			const {name, size, read} = entry || {};
			backupPath(name);
			if (seen.has(name)) throw new Error('duplicate backup file: ' + name);
			seen.add(name);
			if (!Number.isSafeInteger(size) || size < 0 || typeof read !== 'function') throw new Error('invalid backup entry: ' + name);
			if (size > ZIP_READ_MAX_BYTES) throw tooLarge('backup file ' + name, ZIP_READ_MAX_BYTES);
			return {name, size, read: () => entry.read()};
		});
		const sidecar = all.find(file => file.name === 'notes.json');
		if (!sidecar) throw new Error('a Rapier backup needs notes.json');
		if (sidecar.size > BACKUP_INDEX_MAX_BYTES) throw tooLarge('this backup\'s notes.json', BACKUP_INDEX_MAX_BYTES);
		const indexBytes = await read(sidecar), {index, raw} = indexFrom([{name: 'notes.json', bytes: indexBytes}]);
		const manifestFile = all.find(file => file.name === BACKUP_MANIFEST_FILE);
		if (manifestFile?.size > ZIP_WRITE_METADATA_BYTES) throw tooLarge('this backup\'s ' + BACKUP_MANIFEST_FILE, ZIP_WRITE_METADATA_BYTES);
		const manifest = manifestFile ? manifestFrom(await read(manifestFile)) : null;
		const declared = wrapped && Array.isArray(manifest?.files) ? new Set(manifest.files.map(row => row?.name)) : null;
		const files = all.filter(file => file !== manifestFile && !(declared && /(?:^|\/)\.DS_Store$/.test(file.name) && !declared.has(file.name)));
		parts.push({files, sidecar, indexBytes, index, raw, manifest});
	}
	const first = parts[0], manifest = first.manifest, set = manifest?.set ? setDeclarations(manifest, first.index) : null;
	const numbers = new Set();
	if (set) {
		const key = sameSet(manifest);
		for (const part of parts) {
			if (!part.manifest?.set || sameSet(part.manifest) !== key) throw new Error('the backup parts are not from the same set');
			const number = part.manifest.set.part;
			if (!Number.isSafeInteger(number) || number < 1 || number > set.count) throw new Error('the backup set has an invalid part number');
			if (numbers.has(number)) throw new Error('duplicate backup part ' + number);
			numbers.add(number);
		}
	} else if (parts.length !== 1) throw new Error('Choose one backup or every part of the same set. Nothing was restored.');
	const missing = set ? set.parts.map(part => part.number).filter(number => !numbers.has(number)) : [];
	if (!partial && missing.length) throw new Error('Missing backup ' + (missing.length === 1 ? 'part ' : 'parts ') + missing.join(', ') + '. Choose every part of this set. Nothing was restored.');
	if (!partial && manifest?.omitted?.length) throw new Error('This backup omitted ' + manifest.omitted.map(row => row.name).join(', ') + '. Use Add backup to recover the files it contains. Nothing was restored.');
	const files = new Map(), digests = new Map();
	for (const part of parts) {
		const local = set ? inheritJSON({...part.manifest, files: set.parts[part.manifest.set.part - 1].files}, part.manifest) : part.manifest;
		const declared = manifestDeclarations(local, part.files, part.index, file => file.size, !!set, lose, lost);
		for (const file of part.files) {
			if (lost.has(file.name)) continue;
			let digest;
			try {
				const bytes = file === part.sidecar ? part.indexBytes : await read(file); digest = await sha256(bytes, {subtle}); check();
				if (local && digest !== declared.get(file.name)) throw new Error(`backup SHA-256 mismatch: ${file.name}`);
				if ((notes || salvage) && isNoteFile(file.name)) {
					try { decode(bytes); } catch (_) { throw new Error(`the backup note is not valid UTF-8: ${file.name}`); }
				}
			} catch (error) { lose(file.name, error); continue; }
			if (!files.has(file.name)) { files.set(file.name, file); digests.set(file.name, digest); }
		}
	}
	const receipt = row => readImportReceiptFile(row, async name => {
		const file = files.get(name); if (!file) return null;
		const bytes = await read(file);
		if (await sha256(bytes, {subtle}) !== digests.get(name)) throw new Error('the backup source changed: ' + name);
		return bytes;
	});
	const index = salvage ? copy(first.index) : first.index;
	for (const name of lost) delete index.notes[name];
	if (!partial || !missing.length && !manifest?.omitted?.length) {
		if (!salvage || !lost.size) await importReceiptMembers(index, receipt);
		else if (index.imports) {
			const kept = [];
			for (const row of index.imports) try { await importReceiptMembers({...index, imports: [row]}, receipt); kept.push(row); } catch (_) { check(); }
			index.imports = kept;
		}
	}
	for (const [file, entry] of Object.entries(index.notes)) if (entry.canonicalHistory !== undefined && files.has(file)) try {
		const bodyFile = files.get(file), historyFile = files.get('history/' + manifestName(entry.id));
		if (!historyFile) throw new Error('The backup is missing canonical history for ' + file);
		const body = await read(bodyFile), historyBytes = await read(historyFile);
		if (await sha256(body, {subtle}) !== digests.get(file) || await sha256(historyBytes, {subtle}) !== digests.get(historyFile.name)) throw new Error('The backup source changed during canonical history verification');
		const past = parseManifest(historyBytes, {noteId: entry.id, now: 0}), proved = readCanonical(past, decode(body));
		if (proved.ledger.sha256 !== entry.canonicalHistory) throw new Error('The backup note identity does not prove its canonical history: ' + file);
	} catch (error) {
		const past = 'history/' + manifestName(entry.id); lose(past, error);
		files.delete(past); delete entry.canonicalHistory;
	}
	let {raw, indexBytes} = first;
	if (lost.size) {
		const text = serializeIndex(index); raw = parseJSON(text); indexBytes = exactBytes(text);
		files.set('notes.json', {name: 'notes.json', size: indexBytes.length, read: () => indexBytes}); digests.set('notes.json', await sha256(indexBytes, {subtle}));
	}
	const verification = verificationOf(manifest);
	if (lost.size) verification.lost = [...lost];
	if (set || manifest?.omitted?.length) Object.assign(verification, {parts: parts.length, partCount: set?.count || 1, missingParts: missing,
		omitted: manifest.omitted || [], complete: !missing.length && !manifest.omitted?.length,
		message: 'Verified ' + parts.length + ' of ' + (set?.count || 1) + ' backup parts.' + (missing.length ? ' Missing parts: ' + missing.join(', ') + '.' : '')
			+ (manifest.omitted?.length ? ' Not included: ' + manifest.omitted.map(row => row.name).join(', ') + '.' : '')});
	return {index, rawIndex: raw, indexBytes, manifest, verification, files: [...files.values()].map(file => Object.freeze({
		name: file.name, size: file.size, sha256: digests.get(file.name), async read() {
			const bytes = await read(file);
			if (await sha256(bytes, {subtle}) !== digests.get(file.name)) throw new Error('the backup source changed: ' + file.name);
			check(); return bytes;
		},
	}))};
}

function notePlan(file, index, rootId) {
	let source;
	try { source = decode(file.bytes); } catch (_) { throw new Error(`the backup note is not valid UTF-8: ${file.name}`); }
	return {file: file.name, sourcePath: file.name, rootId, source, bytes: file.bytes.slice(), entry: copy(index.notes[file.name] || {}), warnings: []};
}

export async function restoreSnapshot(entries, options = {}) {
	if ((options.existing?.length || 0) || Object.keys(options.index?.notes || {}).length) throw new Error('exact restore requires an empty folder; use addBackup');
	const checked = await verifyBackup(entries, {...options, partial: false}), rootId = options.rootId || 'backup';
	const notes = checked.files.filter(file => isNoteFile(file.name)).map(file => notePlan(file, checked.index, rootId));
	return {...checked, mode: 'restore', notes, skipped: [], sections: copy(checked.index.sections), pictures: [], rootId,
		fileMap: checked.files.map(file => ({rootId, sourcePath: file.name, file: file.name}))};
}
export async function restoreSnapshotStream(archive, options = {}) {
	if ((options.existing?.length || 0) || Object.keys(options.index?.notes || {}).length) throw new Error('exact restore requires an empty folder; use addBackup');
	const checked = await verifyBackupStream(archive, {...options, notes: true, partial: false}), rootId = options.rootId || 'backup';
	return {...checked, mode: 'restore', rootId, sections: copy(checked.index.sections), skipped: [], pictures: [],
		fileMap: checked.files.map(file => ({rootId, sourcePath: file.name, file: file.name})),
		async *notes() { for (const file of checked.files) if (isNoteFile(file.name)) yield notePlan({name: file.name, bytes: await file.read()}, checked.index, rootId); },
		async *entries() { for (const file of checked.files) yield {name: file.name, bytes: await file.read()}; }};
}

function rootsOf(entries, rootId) {
	if (!Array.isArray(entries)) throw new Error('backup entries must be an array');
	if (entries.every(Array.isArray) && entries.length) return entries.map((files, i) => ({rootId: String(i), entries: files}));
	if (entries.every(entry => Array.isArray(entry?.entries)) && entries.length) return entries.map((root, i) => ({rootId: String(root.id ?? root.rootId ?? i), entries: root.entries}));
	const groups = new Map();
	for (const entry of entries) {
		const id = String(entry?.rootId ?? rootId ?? 'backup');
		if (!groups.has(id)) groups.set(id, []);
		groups.get(id).push(entry);
	}
	return [...groups].map(([id, files]) => ({rootId: id, entries: files}));
}
function allocateFile(name, taken) {
	if (!taken.has(fold(name))) { taken.add(fold(name)); return name; }
	let result;
	const place = isMarkdownNote(name) ? name.slice(0, name.lastIndexOf('/') + 1) : '';
	const beside = () => place ? [...taken].filter(path => path.startsWith(fold(place))).map(path => path.slice(fold(place).length)) : [...taken];
	if (isMarkdownNote(name)) result = place + noteFileName(name.slice(place.length, -3).normalize('NFC'), beside());
	else {
		const slash = name.lastIndexOf('/'), dot = name.lastIndexOf('.'), split = dot > slash ? dot : name.length;
		let n = 2;
		do { result = name.slice(0, split) + ' ' + n++ + name.slice(split); } while (taken.has(fold(result)));
	}
	while (taken.has(fold(result))) result = place + noteFileName(result.slice(place.length, -3).normalize('NFC'), beside());
	taken.add(fold(result)); return result;
}

const HISTORY_OBJECT = /^history\/(?:texts|blobs)\/[0-9a-f]{64}$/;
const HISTORY_MANIFEST = /^history\/manifests\/([^/]+)\.json$/;
const encodePath = path => path.split('/').map(part => encodeURIComponent(part).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())).join('/');

function referenceRewriter(mapping) {
	const spellings = new Map();
	for (const path of mapping.keys()) {
		const key = fold(path);
		if (!spellings.has(key)) spellings.set(key, []);
		spellings.get(key).push(path);
	}
	return text => {
		const edits = new Map();
		for (const link of scanLinks(text)) {
			if (link.kind === 'autolink' || !link.dest || /^[a-z][a-z0-9+.-]*:|^\//i.test(link.dest) || link.dest.includes('?')) continue;
			if (link.unresolvedDecode) throw new Error('Cannot identify a backup reference without the Markdown entity reader: ' + link.dest);
			let decoded;
			try { decoded = decodeURIComponent(link.dest); }
			catch (_) { throw new Error('Cannot identify a backup reference with invalid URL escaping: ' + link.dest); }
			const resolved = resolveAssetPath('', link.dest);
			if (resolved.outside) continue;
			let path = resolved.path;
			const wiki = link.kind === 'wikilink' || link.kind === 'embed';
			if (wiki && !mapping.has(path) && !/\.md$/i.test(path) && mapping.has(path + '.md')) path += '.md';
			const candidates = spellings.get(fold(path)) || [];
			if (candidates.length > 1 || !mapping.has(path) && candidates.some(p => mapping.get(p) !== p))
				throw new Error('The backup reference is ambiguous; cannot identify its original file: ' + link.dest);
			const target = mapping.get(path);
			if (!target || target === path) continue;
			let dest = encodePath(target);
			if (wiki) {
				dest = target.replace(/[%#|[\]<>?]/g, c => encodeURIComponent(c));
				if (!/\.md$/i.test(decoded)) dest = dest.replace(/\.md$/i, '');
			}
			edits.set(link.destStart, {end: link.destEnd, dest});
		}
		let out = text;
		for (const [start, edit] of [...edits].sort((a, b) => b[0] - a[0])) out = out.slice(0, start) + edit.dest + out.slice(edit.end);
		return out;
	};
}

export async function addBackup(entries, options = {}) {
	const roots = rootsOf(entries, options.rootId), seenRoots = new Set(), grouped = new Map(), checked = [];
	for (const root of roots) {
		if (seenRoots.has(root.rootId)) throw new Error('duplicate backup root: ' + root.rootId);
		seenRoots.add(root.rootId);
		const id = backupSetId(root.entries), key = id ? 'set:' + id : 'root:' + root.rootId;
		if (!grouped.has(key)) grouped.set(key, {rootId: root.rootId, parts: []});
		grouped.get(key).parts.push(root.entries);
	}
	for (const root of grouped.values()) checked.push({...await verifyBackup(root.parts, {...options, partial: true, salvage: true}), rootId: root.rootId});
	if (!checked.length) throw new Error('no backup was supplied');
	if (checked.some(root => root.files.some(file => recordingStem(file.name)))) throw new Error('This backup holds an unfinished recording: restore it into an empty Notes folder, then keep or discard the recording. Nothing was added.');
	const index = options.index ? parseIndex(serializeIndex(options.index)) : emptyIndex();
	if (!options.index && Array.isArray(options.sections)) index.sections = options.sections.map(section => typeof section === 'string' ? {name: section, collapsed: false} : copy(section));
	const existing = [...(options.existing || []), ...Object.keys(index.notes)], taken = new Set(existing.map(fold));
	const folders = new Set(existing.filter(path => path.includes('/')).map(path => fold(path.slice(0, path.lastIndexOf('/')))));
	for (const entry of Object.values(index.notes)) if (entry.files) folders.add(fold(entry.files));
	const usedIDs = new Set([...Object.values(index.notes).map(entry => entry.id), ...Object.keys(index.tombstones || {}), ...Object.values(index.tombstones || {}).flat().map(record => record.opId)].filter(Boolean));
	const sectionsAdded = [], sections = new Map(index.sections.map(section => [section.name.toLowerCase(), section]));
	const notes = [], files = [], fileMap = [], backups = [];
	let lastOrder = [options.lastOrder || '', ...Object.values(index.notes).map(entry => entry.order || '')].sort().at(-1) || '';
	for (const root of checked) {
		root.mapping = new Map(); root.fileMap = new Map();
		const places = root.places = new Map(), placed = file => {
			const from = [...places.keys()].find(folder => file.startsWith(folder + '/')), place = from && places.get(from);
			return place ? place + file.slice(from.length) : file;
		};
		const members = root.files.slice().sort((a, b) => Number(isNoteFile(b.name)) - Number(isNoteFile(a.name)));
		for (const file of members) if (file.name !== 'notes.json' && file.name !== SYNC_STATE_FILE) {
			const final = HISTORY_OBJECT.test(file.name) || HISTORY_MANIFEST.test(file.name) ? file.name : allocateFile(isNoteFile(file.name) ? file.name : placed(file.name), taken);
			const folder = isNoteFile(file.name) && root.index.notes[file.name]?.files;
			if (folder && isFilePath(folder + '/x')) { const place = noteFolder(final, folders, {ascii: options.ascii === true}), kept = folders.has(fold(folder)) ? place : folder; places.set(folder, kept); folders.add(fold(kept)); }
			root.mapping.set(file.name, final);
			const row = {rootId: root.rootId, sourcePath: file.name, file: final};
			fileMap.push(row); root.fileMap.set(file.name, row);
		}
	}
	for (const root of checked) {
		for (const section of root.index.sections) {
			const key = section.name.toLowerCase();
			if (!sections.has(key)) { const added = copy(section); index.sections.push(added); sections.set(key, added); sectionsAdded.push(added); }
		}
		const identityMap = [], rootNotes = [], snapshotID = (await sha256(root.files.find(file => file.name === 'notes.json').bytes, options)).slice(0, 16);
		let counter = 0;
		const orderedNotes = root.files.filter(file => isNoteFile(file.name)).sort((a, b) => compare(root.index.notes[a.name]?.order || '', root.index.notes[b.name]?.order || '') || compare(a.name, b.name));
		for (const file of orderedNotes) {
			const note = notePlan(file, root.index, root.rootId), final = root.mapping.get(file.name);
			note.file = final;
			if (note.entry.files && root.places.has(note.entry.files)) note.entry.files = root.places.get(note.entry.files);
			lastOrder = orderAfter(lastOrder); note.entry.order = lastOrder;
			if (note.entry.category && sections.has(note.entry.category.toLowerCase())) note.entry.category = sections.get(note.entry.category.toLowerCase()).name;
			if (note.entry.id && usedIDs.has(note.entry.id)) {
				const sourceID = note.entry.id;
				do { note.entry.id = 'backup-' + snapshotID + ':' + (++counter); } while (usedIDs.has(note.entry.id));
				identityMap.push({sourceID, id: note.entry.id, file: final});
			}
			if (note.entry.id) usedIDs.add(note.entry.id);
			index.notes[final] = copy(note.entry); notes.push(note); rootNotes.push(note);
		}
		const identities = new Map(identityMap.map(row => [row.sourceID, row.id]));
		for (const [from, to] of identities) {
			const path = 'history/' + manifestName(from);
			if (root.mapping.has(path)) {
				const target = 'history/' + manifestName(to);
				root.mapping.set(path, target);
				root.fileMap.get(path).file = target;
			}
		}
		root.renamed = [...root.mapping].some(([before, after]) => before !== after);
		const rewrite = root.renamed ? referenceRewriter(root.mapping) : null;
		const incoming = new Map(root.files.map(file => [file.name, file.bytes]));
		const materialized = new Map(root.files.filter(file => file.name !== 'notes.json' && file.name !== SYNC_STATE_FILE).map(file => [file.name,
			{...file, name: root.mapping.get(file.name), bytes: file.bytes.slice(), rootId: root.rootId, sourcePath: file.name}]));
		if (rewrite) {
			for (const note of rootNotes) {
				if (!isMarkdownNote(note.sourcePath)) continue;
				const source = rewrite(note.source);
				if (source !== note.source) { note.source = source; note.bytes = exactBytes(source); materialized.get(note.sourcePath).bytes = note.bytes.slice(); }
				note.warnings.push({code: 'backup-paths-renamed', message: 'Some backup paths were renamed to keep existing files. Notes and retained history use the new names for recognized, exact Markdown paths inside this backup. Other references are unchanged; review this backup’s file map.'});
			}
			for (const file of root.files) {
				const match = HISTORY_MANIFEST.exec(file.name);
				if (!match) continue;
				const from = match[1].replace('!', ':'), to = identities.get(from) || from;
				try {
					const original = parseManifest(file.bytes, {noteId: from, now: 0});
					const moved = from === to ? original : rekeyManifest(file.bytes, {from, to, now: 0}).manifest;
					const relocate = isMarkdownNote(moved.file) ? rewrite : source => source;
					const next = await rewriteHistoryReferences(moved, relocate, name => incoming.get('history/' + name));
					if (next.changed || from !== to) materialized.get(file.name).bytes = exactBytes(serializeManifest(next.manifest));
					const note = rootNotes.find(row => row.entry.id === to);
					if (note && next.manifest.canonical) {
						const proved = readCanonical(next.manifest, note.source);
						note.entry.canonicalHistory = proved.ledger.sha256; index.notes[note.file].canonicalHistory = proved.ledger.sha256;
					}
					for (const write of next.writes) if (write.immutable) {
						const name = 'history/' + write.name, held = materialized.get(name);
						if (held) {
							if (held.bytes.length !== write.bytes.length || held.bytes.some((b, i) => b !== write.bytes[i])) throw new Error('Conflicting immutable history object: ' + name);
						} else materialized.set(name, {name, bytes: write.bytes, rootId: root.rootId, sourcePath: null});
					}
				} catch (error) { throw new Error('Cannot relocate history ' + file.name + ' in backup ' + root.rootId + ': ' + error.message); }
			}
		}
		files.push(...materialized.values());
		backups.push({rootId: root.rootId, verification: root.verification, fileMap: fileMap.filter(item => item.rootId === root.rootId), identityMap,
			sourceIndex: copy(root.rawIndex)});
	}
	return {mode: 'add', index, indexComplete: !!options.index || existing.length === 0, notes, files, sections: sectionsAdded.map(section => section.name), sectionsAdded, fileMap, backups, lastOrder,
		skipped: checked.flatMap(root => { const here = new Set(entries.flatMap(row => row.name ?? (row.entries || row).map(file => file.name))); return (root.verification.lost || []).filter(name => here.has(name)).map(name => ({name, why: 'it could not be read in this backup'})); }), pictures: [], verification: {status: checked.every(root => root.verification.status === 'verified') ? 'verified' : 'unverified', message: 'Each source backup was checked independently; its verification is recorded in backups.'}};
}
