// SPDX-License-Identifier: AGPL-3.0-only
import {parseIndex, serializeIndex, isNoteFile, inheritJSON} from './model.mjs';
import {manifestName} from './history.mjs';

const CHOICES = ['pinned', 'skill', 'archived', 'colour', 'category'];

export function joinIndex(ours, theirs, {files, manifests = [], moved = {}} = {}) {
	const out = inheritJSON({...ours, notes: inheritJSON({...ours.notes}, ours.notes), sections: ours.sections.slice()}, ours);
	const names = new Map(out.sections.map(section => [section.name.toLowerCase(), section.name])), here = new Set(files), past = new Set(manifests);
	const ids = new Set([...Object.values(ours.notes).map(entry => entry.id), ...Object.keys(ours.tombstones || {})]);
	let changed = false;
	for (const section of theirs.sections) if (!names.has(section.name.toLowerCase())) { out.sections.push(section); names.set(section.name.toLowerCase(), section.name); changed = true; }
	for (const [name, entry] of Object.entries(theirs.notes)) {
		const file = Object.hasOwn(moved, name) ? moved[name] : name, mine = out.notes[file];
		if (!here.has(file)) continue;
		const category = entry.category ? names.get(entry.category.toLowerCase()) || entry.category : '';
		if (mine) {
			if (mine.trashed || entry.trashed) continue;
			const next = inheritJSON({...mine}, mine); let filled = false;
			for (const key of CHOICES) if (entry[key] && !mine[key]) { next[key] = key === 'category' ? category : entry[key]; filled = true; }
			if (entry.remind && !mine.remind && !mine.remindDoneFor) { next.remind = entry.remind; filled = true; }
			if (filled) { out.notes[file] = next; changed = true; }
			continue;
		}
		if (!entry.id || ids.has(entry.id) || !past.has(manifestName(entry.id).slice('manifests/'.length))) {
			const kept = {order: entry.order, trashed: false};
			for (const key of [...CHOICES, 'remind']) if (entry[key] !== undefined) kept[key] = key === 'category' ? category : entry[key];
			out.notes[file] = kept;
		} else { ids.add(entry.id); out.notes[file] = category && category !== entry.category ? inheritJSON({...entry, category}, entry) : entry; }
		changed = true;
	}
	return changed ? out : null;
}

export async function joinOthers({store, locks, call}) {
	const {others = [], iCloudOff = false} = await call('notes.store.index.others', {});
	if (others.length) await locks.request('rapier-notes:notes', {mode: 'exclusive'}, async () => {
		const listed = await store.list();
		if (listed.includes('.rapier-owner.json')) return;
		const bytes = await store.read('notes.json'), decode = text => new TextDecoder('utf-8', {fatal: true}).decode(text);
		let index = parseIndex(bytes && decode(bytes)), joined = false;
		const files = listed.filter(isNoteFile), manifests = await store.list('history/manifests'), done = [];
		for (const {key, text, moved} of others) {
			let theirs; try { theirs = parseIndex(text); } catch (error) { console.warn('[rapier] notes: the other index could not be read and stays where it is', error); continue; }
			const next = joinIndex(index, theirs, {files, manifests, moved});
			if (next) { index = next; joined = true; }
			done.push(key);
		}
		if (joined) await store.write('notes.json', new TextEncoder().encode(serializeIndex(index)));
		for (const key of done) await call('notes.store.index.joined', {key});
	});
	return {iCloudOff};
}
