import {cloneJSON, parseJSON, stringifyJSON} from './json-custody.mjs';
// SPDX-License-Identifier: AGPL-3.0-only
import {emptyIndex, serializeIndex, isCodeFile} from './model.mjs';
import {exactBytes, sha256} from './integrity.mjs';
import {mapImportBatch} from './import-concurrency.mjs';
import {manifestName, createHistoryPreparation, canonicalSources} from './history.mjs';
import {filePaths} from './note-files.mjs';
import {readSyncStateBytes} from './sync-state.mjs';
import {lockReplicaCheckpoint, replicaMediaCopies} from './sync-checkpoint.mjs';
import {setAsideParts, setAsidePieces} from './trash.mjs';
import {recordingStem} from './recording-files.mjs';

export function dropConflicts(index, gone) {
	const rows = index.conflicts || [], dropped = rows.filter(row => row?.path?.[0] === 'notes' && gone(row.path[1]));
	if (dropped.length === rows.length) delete index.conflicts; else index.conflicts = rows.filter(row => !dropped.includes(row));
	return dropped;
}

export async function prepareLockedNote({store, index, file, id, digest, blobs = []}) {
	for (const leaf of await store.list('imports')) {
		const bytes = await store.read('imports/' + leaf);
		if (bytes == null) continue;
		let record;
		try { record = stringifyJSON(parseJSON(new TextDecoder('utf-8', {fatal: true}).decode(bytes))); }
		catch { throw new Error('Rapier could not check where this note came from.'); }
		if (record.includes(JSON.stringify(id)) || record.includes(JSON.stringify(file)))
			throw new Error('It came from an import you can still undo.');
	}
	for (const name of await store.list()) if (recordingStem(name) && name.endsWith('.json')) {
		let marker = null; try { marker = JSON.parse(new TextDecoder().decode(await store.read(name))); } catch {   }
		if (marker?.noteId === id) throw new Error('Keep or discard the recording first.');
	}
	const source = await store.read(file), entry = index.notes[file];
	if (!entry || entry.id !== id || source == null || await sha256(source) !== digest)
		throw new Error('This note changed. Open it again before locking it.');
	const files = new Map([[file, exactBytes(source)]]), media = new Set(), there = new Set(await store.list('files')), has = path => there.has(path);
	const text = bytes => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
	const references = words => {
		if (isCodeFile(file)) return;
		for (const path of filePaths(words, file, has)) media.add(path);
	};
	const texts = [text(source)]; references(texts[0]);
	const path = 'history/' + manifestName(id), raw = await store.read(path);
	if (raw != null) {
		const past = createHistoryPreparation(), history = past.parseManifest(raw, {noteId: id, now: Date.now()});
		if (entry.canonicalHistory && past.readCanonical(history, text(source)).ledger.sha256 !== entry.canonicalHistory)
			throw new Error('The note’s history could not be verified.');
		files.set(path, exactBytes(raw));
		const names = [...new Set(Object.entries(history.objects).flatMap(([hash, object]) => ['history/texts/' + hash, ...(object.blobs || []).map(blob => 'history/blobs/' + blob.hash)]))];
		const held = await mapImportBatch(names, name => store.read(name));
		if (held.some(bytes => bytes == null)) throw new Error('The note’s history is incomplete.');
		names.forEach((name, at) => files.set(name, exactBytes(held[at])));
		for (const version of history.versions) { texts.push((await past.materialize(history, version.id, name => files.get('history/' + name))).text); references(texts.at(-1)); }
		for (const version of canonicalSources(history)) references(version.text);
	} else if (entry.canonicalHistory) throw new Error('The note’s history is missing.');
	for (const name of media) {
		const bytes = await store.read(name);
		if (bytes == null) throw new Error('A file in this note is missing.');
		files.set(name, exactBytes(bytes));
	}
	const {state} = await readSyncStateBytes(store);
	for (const copy of await replicaMediaCopies(state.plain?.replica, [...media])) {
		if (!media.has(copy.source)) continue;
		const bytes = await store.read(copy.name);
		if (bytes == null || await sha256(bytes) !== copy.hash) continue;
		media.add(copy.name); files.set(copy.name, exactBytes(bytes));
	}
	const custody = await lockReplicaCheckpoint(state.plain?.replica, [file, ...media]);
	for (const hash of new Set([...custody.hashes, ...blobs])) {
		const name = 'history/blobs/' + hash, bytes = await store.read(name);
		if (bytes == null || await sha256(bytes) !== hash) throw new Error('The retained sync original could not be verified.');
		files.set(name, exactBytes(bytes));
	}
	const conflicts = dropConflicts({...index}, note => note === id);
	const privateIndex = {...emptyIndex(), folderDeviceId: index.folderDeviceId, noteCounters: index.noteCounters,
		notes: {[file]: cloneJSON(entry)}, sections: (index.sections || []).filter(section => section.name === entry.category),
		...(conflicts.length ? {conflicts: cloneJSON(conflicts)} : {})};
	const pieces = []; for (const {name, bytes} of await setAsideParts(store, id, index)) if (bytes) { pieces.push(name); files.set(name, bytes); }
	for (const name of await setAsidePieces(store, texts)) { pieces.push(name); files.set(name, exactBytes(await store.read(name))); }
	files.set('notes.json', exactBytes(serializeIndex(privateIndex)));
	return {file, id, files, media, pieces, ledger: entry.canonicalHistory};
}

export function createPrivateDrafts({initial, token, native}) {
	const prefix = '.rapier-private-draft-', values = new Map(Object.entries(initial).map(([key, value]) => [key.slice(prefix.length), value]));
	const check = message => { if (message) throw new Error(message); };
	return {
		get length() { return values.size; }, key: at => [...values.keys()][at] ?? null,
		getItem: key => values.get(key) ?? null,
		setItem(key, value) { value = String(value); check(native.write(token, prefix + key, value)); values.set(key, value); },
		removeItem(key) { check(native.remove(token, prefix + key)); values.delete(key); },
		checkpoint: () => Object.fromEntries([...values].map(([key, value]) => [prefix + key, value])),
	};
}
