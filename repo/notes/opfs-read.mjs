// SPDX-License-Identifier: AGPL-3.0-only
import {FOLDERS, isNestedRootNote} from './opfs-paths.mjs';
import {stampFor} from './search-store.mjs';

const SKIP_DIRS = new Set(['audio', 'attachments', 'thumbs', 'imports', 'history']);

async function collectRootEntries(dir, relPrefix, out, depth) {
	for await (const [name, handle] of dir) {
		const full = relPrefix ? relPrefix + '/' + name : name;
		if (handle.kind === 'file') {
			if (!relPrefix || isNestedRootNote(full)) out.push([full, handle]);
		} else if (handle.kind === 'directory' && depth < 15 && !name.startsWith('.') && !(depth === 0 && SKIP_DIRS.has(name.toLowerCase()))) {
			await collectRootEntries(handle, full, out, depth + 1);
		}
	}
}

export async function directoryEntries(directory, prefix = '') {
	if (!FOLDERS.has(prefix)) throw Object.assign(new Error('This folder is not part of Notes.'), {code: 'name'});
	if (!prefix) {
		const entries = [];
		await collectRootEntries(directory, '', entries, 0);
		return entries;
	}
	let dir = directory;
	for (const part of prefix.split('/')) dir = await dir.getDirectoryHandle(part);
	const entries = [];
	for await (const [name, handle] of dir) if (handle.kind === 'file') entries.push([name, handle]);
	return entries;
}

export async function directoryStamps(directory, prefix = '', names) {
	if (!FOLDERS.has(prefix)) throw Object.assign(new Error('This folder is not part of Notes.'), {code: 'name'});
	const wanted = names ? new Set(names) : null, active = new Set(), stats = [];
	let failure;
	try {
		const entries = await directoryEntries(directory, prefix);
		for (const [name, handle] of entries) {
			if (failure) throw failure;
			if (wanted && !wanted.has(name)) continue;
			const at = stats.length; stats.push(null);
			const work = Promise.resolve().then(() => handle.getFile()).then(
				file => { stats[at] = [name, stampFor(file)]; }
			).catch(error => { failure ||= error; }).finally(() => active.delete(work));
			active.add(work);
			if (active.size === 64) await Promise.race(active);
		}
	} catch (error) { failure ||= error; }
	await Promise.all(active);
	if (failure) { if (prefix && failure.name === 'NotFoundError') return new Map(); throw failure; }
	return new Map(stats);
}
