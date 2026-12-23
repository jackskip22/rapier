// SPDX-License-Identifier: AGPL-3.0-only
import {createProviderMetadata} from './sync-provider-metadata.mjs';
import {createICloudPlainStore, ICLOUD_EMPTY_LINE} from './plain-icloud.mjs';
import {isNoteFile, isMarkdownNote} from './model.mjs';
import {isFilePath, inFixedFolder, isRecordingFile, filePaths} from './note-files.mjs';
import {markTrashed} from './trash.mjs';

const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const KEY = 'read';
const fail = (code, message) => Object.assign(new Error(message), {code});
const hex = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');

export const ICLOUD_READ_FROM = 'icloud';

async function readState(disk) {
	const bytes = await disk.get(KEY);
	if (!bytes) return {notes: {}, attachments: {}};
	try {
		const value = JSON.parse(td.decode(bytes));
		return {notes: value?.notes && typeof value.notes === 'object' ? value.notes : {}, attachments: value?.attachments && typeof value.attachments === 'object' ? value.attachments : {}};
	} catch { return {notes: {}, attachments: {}}; }
}

export function icloudReadStore({target, fetch, folder = 'Rapier Notes'}) {
	if (!target || typeof fetch !== 'function') throw fail('config', 'reading iCloud needs the sign-in.');
	const store = createICloudPlainStore({containerId: target.containerId, apiToken: target.apiToken, environment: target.environment,
		token: target.webAuthToken, folder, fetch, readOnly: true, onWebAuthToken: next => { void target.rotateWebAuthToken?.(next); }});
	const empty = () => Object.assign(new Error(ICLOUD_EMPTY_LINE), {code: 'icloud_empty'});
	const listed = async source => {
		try { await store.beginPoll(); } catch (error) { throw error?.code === 'connection' ? empty() : error; }
		try { return await source.list(); } finally { store.endPoll(); }
	};
	return Object.freeze({
		list: () => listed(store),
		get: name => store.get(name),
		area: name => { const area = store.area(name); return Object.freeze({list: () => listed(area), get: leaf => area.get(leaf)}); },
	});
}

export async function readICloudNotes({folder, store, guard = () => {}}) {
	if (!folder?.owner || !store || typeof store.list !== 'function' || typeof store.get !== 'function') throw fail('config', 'reading iCloud needs the folder and its store.');
	const disk = createProviderMetadata({folder, provider: 'icloud'}).disk;
	const state = await readState(disk);
	const result = {created: 0, updated: 0, trashed: 0, kept: 0, attachments: 0, recordings: 0};
	await guard();
	let listed;
	try { listed = await store.list(); }
	catch (error) { if (error?.code === 'icloud_empty') return {...result, empty: true}; throw error; }
	const remote = new Map(listed.filter(row => isNoteFile(row.name)).map(row => [row.name, row]));
	await guard();
	let index = (await folder.read()).index;
	const byId = id => Object.entries(index.notes).find(([, entry]) => entry.id === id) || null;
	const unchangedSince = (entry, hash) => entry.revision === 'sha256:' + hash;

	for (const [name, row] of remote) {
		await guard();
		const was = state.notes[name];
		if (was && was.rev === row.rev) continue;
		const local = was ? byId(was.id) : null;
		if (was && (!local || local[1].trashed)) continue;
		const got = await store.get(name);
		if (!got) continue;
		let text;
		try { text = td.decode(got.bytes); } catch { continue; }
		const hash = await hex(got.bytes);
		if (local) {
			const [file, entry] = local;
			if (!unchangedSince(entry, was.hash)) { result.kept++; continue; }
			if (hash !== was.hash) { await folder.save({file, id: entry.id, expectedDigest: was.hash, text}, {admissionGuard: guard}); result.updated++; }
			state.notes[name] = {id: entry.id, rev: got.rev, hash};
		} else {
			const made = await folder.create(text, name, {readOnlyFrom: ICLOUD_READ_FROM}, undefined, {guard});
			state.notes[name] = {id: made.id, rev: got.rev, hash};
			result.created++;
		}
		index = (await folder.read()).index;
	}

	for (const [name, was] of Object.entries(state.notes)) {
		if (remote.has(name)) continue;
		await guard();
		const local = byId(was.id);
		if (local && !local[1].trashed) {
			if (unchangedSince(local[1], was.hash) && await moveToTrash(folder, local[0], was.hash, guard)) result.trashed++;
			else result.kept++;
		}
		delete state.notes[name];
		index = (await folder.read()).index;
	}

	if (typeof store.area === 'function') {
		const there = store.area('files'), rows = new Map((await there.list()).map(row => [row.name, row])), has = path => rows.has(path), linked = new Set();
		for (const [note, entry] of Object.entries(index.notes)) if (!entry.trashed && isMarkdownNote(note)) {
			const body = await folder.store.read(note); if (body) for (const path of filePaths(td.decode(body), note, has)) linked.add(path);
		}
		for (const [path, row] of rows) {
			await guard();
			if (!isFilePath(path) || !linked.has(path) && !inFixedFolder(path) || state.attachments[path] === row.rev) continue;
			if (await folder.store.stat?.(path) || await folder.store.read(path)) { state.attachments[path] = row.rev; continue; }
			const got = await there.get(path);
			if (!got) continue;
			await folder.createFiles([{path, bytes: got.bytes}], {guard});
			state.attachments[path] = got.rev;
			result[isRecordingFile(path) ? 'recordings' : 'attachments']++;
		}
	}

	await disk.put(KEY, te.encode(JSON.stringify(state)));
	return {...result, empty: remote.size === 0};
}

async function moveToTrash(folder, file, hash, guard) {
	const lease = await folder.owner.acquire(folder.scope);
	try {
		await lease.transact(async ({index, bodies}) => {
			await guard();
			if (!bodies.has(file) || await hex(bodies.get(file)) !== hash) throw fail('changed', 'the note changed.');
			return {kind: 'metadata', index: markTrashed(index, file, {digest: hash, now: Date.now()})};
		}, {bodies: [file]});
		return true;
	} catch (error) { if (error?.code === 'changed') return false; throw error; }
	finally { await lease.release(); }
}
