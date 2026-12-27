import {FOLDERS, isNestedFile, isNestedRootNote} from './opfs-paths.mjs';
import {stampFor} from './search-store.mjs';

const PRIVATE_DIRS = new Set(['thumbs', 'imports', 'history']), SKIP_DIRS = new Set(['audio', 'attachments', ...PRIVATE_DIRS]);

const swap = name => /^\..*\.crswap$/.test(name);
async function* streamNested(dir, admits, skip, relPrefix = '', depth = 0) {
	for await (const [name, handle] of dir) {
		const full = relPrefix ? relPrefix + '/' + name : name;
		if (handle.kind === 'file') {
			if (!swap(name) && admits(full)) yield [full, handle];
		} else if (handle.kind === 'directory' && depth < 15 && !name.startsWith('.') && !(depth === 0 && skip.has(name.toLowerCase()))) {
			yield* streamNested(handle, admits, skip, full, depth + 1);
		}
	}
}

async function* streamEntries(directory, prefix = '') {
	if (!FOLDERS.has(prefix)) throw Object.assign(new Error('This folder is not part of Notes.'), {code: 'name'});
	if (!prefix) { yield* streamNested(directory, full => !full.includes('/') || isNestedRootNote(full), SKIP_DIRS); return; }
	if (prefix === 'files') { yield* streamNested(directory, isNestedFile, PRIVATE_DIRS); return; }
	let dir = directory;
	for (const part of prefix.split('/')) dir = await dir.getDirectoryHandle(part);
	for await (const [name, handle] of dir) if (handle.kind === 'file' && !swap(name)) yield [name, handle];
}

export async function directoryEntries(directory, prefix = '') {
	const entries = [];
	for await (const row of streamEntries(directory, prefix)) entries.push(row);
	return entries;
}

export async function directoryStamps(directory, prefix = '', names) {
	if (!FOLDERS.has(prefix)) throw Object.assign(new Error('This folder is not part of Notes.'), {code: 'name'});
	const wanted = names ? new Set(names) : null, active = new Set(), stats = [];
	let failure;
	try {
		for await (const [name, handle] of streamEntries(directory, prefix)) {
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
