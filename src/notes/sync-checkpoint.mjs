// SPDX-License-Identifier: AGPL-3.0-only
import {isNoteFile} from './model.mjs';
import {cardPart} from './sync-card-parts.mjs';
import {isFilePath} from './note-files.mjs';
import {plainIgnoredName} from './plain-store.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const ROOT = '.rapier-sync-core/', CARDS = '.rapier-cards.json', SETTINGS = '.rapier-settings.json';
const fail = (code, name = '') => Object.assign(new Error(code), {code, file: name});
const hash = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(v => v.toString(16).padStart(2, '0')).join('');
const operationHashes = op => op.merge ? [op.hash, op.merge.from, op.merge.peer] : [op.hash];
const media = isFilePath;
const settingsAsset = name => /^\.rapier-settings\/[a-f0-9]{64}$/.test(name);

export function replicaPath(name) {
	if (typeof name !== 'string') throw fail('name');
	const parts = name.split('/');
	if (name === CARDS || cardPart(name) || name === SETTINGS || settingsAsset(name) || isNoteFile(name) || parts.length === 1 && plainIgnoredName(name) && /\.(?:md|ini)$/i.test(name) || media(name)) return name;
	throw fail('name', name);
}
export function readReplicaJournal(bytes) {
	const value = JSON.parse(td.decode(bytes));
	if (value.version !== 1 || !value.files || !value.base || !value.pending || !value.outcomes) throw fail('journal');
	return value;
}
export async function readReplicaCheckpoint(checkpoint) {
	const match = /^\.rapier-sync-core\/journal\/([0-9]{16})-([0-9a-f]{64})$/.exec(checkpoint.key), bytes = te.encode(checkpoint.text);
	if (!match || typeof checkpoint.text !== 'string' || await hash(bytes) !== match[2]) throw fail('journal');
	const next = readReplicaJournal(bytes);
	if (next.seq !== Number(match[1])) throw fail('journal');
	return next;
}
export async function replicaMediaCopies(checkpoint, names) {
	if (!checkpoint) return [];
	const state = await readReplicaCheckpoint(checkpoint), selected = new Set(names.filter(media)), copies = [];
	for (let more = true; more;) {
		more = false;
		for (const [key, name] of Object.entries(state.copies)) {
			const source = key.slice(0, -65), digest = key.slice(-64);
			if (!selected.has(source) || selected.has(name) || !media(name) || state.files[name] !== digest) continue;
			replicaPath(name); selected.add(name); copies.push({source, name, hash: digest}); more = true;
		}
	}
	return copies;
}
export async function withoutProofs(checkpoint) {
	if (!checkpoint) return null;
	const next = await readReplicaCheckpoint(checkpoint);
	if (!next.publication?.receipts && !next.refusal?.operations) return null;
	delete next.publication?.receipts; delete next.refusal?.operations; next.seq++;
	const text = JSON.stringify(next);
	return {key: ROOT + 'journal/' + String(next.seq).padStart(16, '0') + '-' + await hash(te.encode(text)), text};
}
export async function lockReplicaCheckpoint(checkpoint, names) {
	const noteNames = [...names].filter(name => name !== SETTINGS && !settingsAsset(name));
	if (!checkpoint) return {checkpoint: null, hashes: [], names: noteNames};
	const next = await readReplicaCheckpoint(checkpoint), parts = [...new Set(['files', 'base', 'pending'].flatMap(map => Object.keys(next[map])))].filter(cardPart),
		selected = new Set([...noteNames.map(replicaPath), CARDS, ...parts]), hashes = new Set(), hadCards = Boolean(Object.keys(next.base).some(cardPart) || next.cardsRemote);
	const keep = id => { if (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id)) throw fail('journal'); hashes.add(id); };
	for (const move of next.moves) if (selected.has(move.to) && !next.files[move.from]) selected.add(move.from);
	if (next.moves.some(move => move.native && [move.from, move.to, move.native.from, move.native.to].some(name => selected.has(name)))) throw fail('retire');
	if (next.batch?.operations.some(row => selected.has(row.name) || row.operation.dependencies?.some(dep => selected.has((dep.area === 'files' ? dep.name : dep.area + '/' + dep.name))))) {
		if (next.batch.operations.some(row => !next.outcomes[row.operation.id]?.acknowledged)) throw fail('retire');
		for (const {name, operation} of next.batch.operations) if (selected.has(name)) operationHashes(operation).forEach(keep);
		delete next.batch;
	}
	for (const name of selected) {
		if (next.files[name]) keep(next.files[name]);
		for (const map of ['base', 'merges']) if (next[map][name]) keep(next[map][name].hash);
		if (next.pending[name]) operationHashes(next.pending[name]).forEach(keep);
		for (const map of ['files', 'base', 'pending', 'merges', 'holds', 'excluded']) delete next[map][name];
		if (next.twins) { delete next.twins[name]; if (!Object.keys(next.twins).length) delete next.twins; }
	}
	for (const [id, row] of Object.entries(next.outcomes)) if (selected.has(row.name)) { operationHashes(row.operation).forEach(keep); delete next.outcomes[id]; }
	for (const [id, row] of Object.entries(next.outcomes)) if (row.acknowledged && operationHashes(row.operation).some(hash => hashes.has(hash))) delete next.outcomes[id];
	for (const [proof, rows] of [[next.publication, 'receipts'], [next.refusal, 'operations']]) if (proof?.[rows]?.some(row => hashes.has(row.sha256))) delete proof[rows];
	for (const [key, destination] of Object.entries(next.copies)) {
		const split = key.length - 65;
		if (selected.has(key.slice(0, split)) || selected.has(destination)) { keep(key.slice(split + 1)); delete next.copies[key]; }
	}
	if (hadCards) next.cardsRemote = true;
	next.moves = next.moves.filter(row => !selected.has(row.from) && !selected.has(row.to));
	next.last = 'waiting'; next.seq++;
	const text = JSON.stringify(next), key = ROOT + 'journal/' + String(next.seq).padStart(16, '0') + '-' + await hash(te.encode(text));
	return {checkpoint: {key, text}, hashes: [...hashes], names: [...selected].filter(name => name !== CARDS && !cardPart(name))};
}
