// SPDX-License-Identifier: AGPL-3.0-only
import {isAttachmentName, isMarkdownNote, isNoteFile, attachmentFileName, noteNameKey} from './model.mjs';
import {isNestedFile} from './opfs-paths.mjs';
import {scanLinks, resolveAssetPath, escapeLinkAttribute} from './links.mjs';

const RESERVED = new Set(['attachments', 'audio', 'thumbs', 'imports', 'history']);
const PATH_BYTES = 240;
const te = new TextEncoder();
const encode = text => encodeURIComponent(text).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const parent = path => path.slice(0, path.lastIndexOf('/') + 1);
const stem = note => note.replace(/\.md$/i, '');

export const isStoredFile = path => isNestedFile(path) && path.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(path);
export const isFilePath = path => isStoredFile(path) && !path.slice(path.lastIndexOf('/') + 1).startsWith('.');

const wiki = row => row.kind === 'wikilink' || row.kind === 'embed';
const fixed = path => /^(?:attachments|audio)\//i.test(path);
const guess = path => path.startsWith('attachments/') && /\.[a-z0-9]{1,24}$/i.test(path) && !isNoteFile(path.slice(12));
export function linkedFile(link, note, has = guess) {
	if (link.unresolvedDecode || !link.dest || /^(?:[a-z][a-z0-9+.-]*:|\/|\?|#)/i.test(link.dest) || link.dest.includes('?')) return null;
	const here = resolveAssetPath(note, link.dest), at = here.outside ? null : here.path;
	if (wiki(link) && !/^\.{1,2}(?:[\\/]|$)/.test(link.dest)) {
		const top = resolveAssetPath('', link.dest).path || '';
		for (const path of [at, top, ...(top.includes('/') ? [] : ['attachments/' + top, 'audio/' + top])]) if (isFilePath(path) && (has(path) || path === top && fixed(path))) return path;
	}
	return isFilePath(at) ? at : null;
}
export function filesOf(text, note, {links = null, has} = {}) {
	return (links || scanLinks(String(text ?? ''))).flatMap(link => { const path = linkedFile(link, note, has); return path ? [{...link, path}] : []; });
}
export function fileFromHref(href, note = '', has) {
	if (typeof href !== 'string') return null;
	const isWiki = href.startsWith('?rapier-wiki=');
	let dest = isWiki ? href.slice(13) : href;
	try { if (isWiki) dest = decodeURIComponent(dest).trim(); else if (dest.includes('?')) return null; dest = decodeURIComponent(dest.split('#')[0]); } catch (_) { return null; }
	const path = linkedFile({kind: isWiki ? 'wikilink' : 'inline', dest}, note, has);
	return path && (expectsFile(note, path) || (has || guess)(path)) ? path : null;
}
export function namedFiles(text, note = '', {links, has} = {}) {
	return filesOf(text, note, {links, has}).filter(row => expectsFile(note, row.path) || (has || guess)(row.path));
}
const ownFolder = (note, path) => {
	const own = noteNameKey(noteFolder(note)), folder = noteNameKey(path.slice(0, path.lastIndexOf('/')));
	return folder === own || folder.startsWith(own + ' files') && /^ files(?: \d+)?$/.test(folder.slice(own.length));
};
export const expectsFile = (note, path) => fixed(path) || isMarkdownNote(note) && ownFolder(note, path);
export const isRecordingFile = path => /^audio\//i.test(path) || /\.\d+\.(?:webm|m4a|mp4|ogg|oga|opus|aac|3gpp?|3g2|amr|bin)$/i.test(path);
export const inFixedFolder = fixed;
export function linkSeconds(text) {
	const match = /(?:^|\s)(?:(\d+):)?(\d+):([0-5]\d)$/.exec(text || ''), value = match ? Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
	return Number.isSafeInteger(value) ? value : null;
}
export function travels(path, linked, folders) {
	if (fixed(path) || linked.has(path) || [...folders].some(folder => path.startsWith(folder + '/'))) return true;
	const original = path.replace(/ \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)(?=(?:\.[^./]*)?$)/, '');
	return original !== path && linked.has(original);
}
export const filePaths = (text, note, has) => [...new Set(filesOf(text, note, {has}).map(row => row.path))];

export function noteFolder(note, folders = [], {ascii = false} = {}) {
	const taken = new Set([...folders].map(noteNameKey)), at = parent(note);
	let leaf = stem(note).slice(at.length).normalize('NFC');
	if (!isAttachmentName(leaf) || ascii && /[^\x20-\x7e]/.test(leaf)) leaf = attachmentFileName(leaf, [], {ascii});
	const free = name => !taken.has(noteNameKey(at + name)) && !(at === '' && RESERVED.has(name.toLowerCase()));
	if (free(leaf)) return at + leaf;
	for (let n = 1; ; n++) { const name = leaf + ' files' + (n > 1 ? ' ' + n : ''); if (free(name)) return at + name; }
}

export function noteFilePath(folder, wanted, existing = [], options = {}) {
	const names = existing.filter(path => path.startsWith(folder + '/')).map(path => path.slice(folder.length + 1));
	const room = PATH_BYTES - 6 - te.encode(folder + '/').length;
	const clean = attachmentFileName(wanted, [], options), dot = clean.lastIndexOf('.');
	const ext = dot > 0 && clean.length - dot <= 24 ? clean.slice(dot) : '', words = [...clean.slice(0, clean.length - ext.length)];
	while (words.length && te.encode(words.join('') + ext).length > room) words.pop();
	if (!words.length) throw Object.assign(new Error('Give this note a shorter name.'), {code: 'name'});
	const name = attachmentFileName(words.join('') + ext, names, options);
	return folder + '/' + name;
}

export function fileHref(note, path) {
	const from = parent(note).split('/').slice(0, -1), to = path.split('/');
	while (from.length && to.length > 1 && from[0] === to[0]) { from.shift(); to.shift(); }
	return '../'.repeat(from.length) + to.map(encode).join('/');
}

function rewrite(text, rows, destination) {
	let out = text; const seen = new Set();
	for (const row of rows.slice().sort((a, b) => b.destStart - a.destStart)) {
		if (seen.has(row.destStart)) continue;
		seen.add(row.destStart);
		const to = destination(row);
		if (to !== null) out = out.slice(0, row.destStart) + to + out.slice(row.destEnd);
	}
	return out;
}

export function relinkFiles(text, note, moves, to = note, has) {
	return rewrite(text, filesOf(text, note, {has}), row => {
		const path = moves.get(row.path) ?? row.path;
		if (path === row.path && (wiki(row) || parent(note) === parent(to))) return null;
		const href = wiki(row) ? row.dest.includes('/') || parent(path) !== parent(row.path) ? path : path.slice(parent(path).length) : fileHref(to, path);
		return row.kind === 'html' ? escapeLinkAttribute(href) : href;
	});
}

export function planFileMove({text, note, to, folder, folders = [], shared = new Set(), ascii = false, has}) {
	if (!folder || noteNameKey(note) === noteNameKey(to)) return {folder: folder || null, moves: new Map(), text: relinkFiles(text, note, new Map(), to, has)};
	const paths = [...new Set(filesOf(text, note, {has}).map(row => row.path))].filter(path => path.startsWith(folder + '/') && !shared.has(path));
	const next = noteFolder(to, folders, {ascii}), moves = new Map(), placed = [];
	for (const path of paths) {
		const target = noteFilePath(next, path.slice(folder.length + 1).replaceAll('/', ' '), placed, {ascii});
		placed.push(target); moves.set(path, target);
	}
	return {folder: paths.length ? next : folder, moves, text: relinkFiles(text, note, moves, to, has)};
}

export function renamedForm(text, note) {
	if (!isMarkdownNote(note)) return text;
	return rewrite(text, filesOf(text, note).filter(row => ownFolder(note, row.path)),
		row => '\0' + row.dest.slice(row.dest.lastIndexOf('/')));
}

export function placeImported(result, {present = [], folders = [], ascii = false} = {}) {
	const found = new Map([...(result.attachments || []).map(row => ['attachments/' + row.name, row]), ...(result.audio || []).map(row => ['audio/' + row.name, row])]);
	const moves = new Map(), taken = [...folders], own = (result.notes || []).filter(note => !note.exactBackup && isMarkdownNote(note.file));
	for (const note of own) {
		const mine = filePaths(note.text, note.file, path => found.has(path)).filter(path => found.has(path) && !moves.has(path) && !/\.md$/i.test(path)); if (!mine.length) continue;
		const folder = noteFolder(note.file, taken, {ascii}), placed = []; taken.push(folder);
		for (const path of mine) { const to = noteFilePath(folder, path.slice(path.indexOf('/') + 1), placed, {ascii}); placed.push(to); moves.set(path, to); }
		note.entry = {...note.entry, files: folder};
	}
	const kept = [...present], rows = [];
	for (const [path, row] of found) {
		let to = moves.get(path);
		if (!to) { to = noteFilePath(path.slice(0, path.indexOf('/')), row.name, kept, {ascii}); kept.push(to); moves.set(path, to); }
		rows.push({path: to, bytes: row.bytes});
	}
	for (const note of own) {
		const text = relinkFiles(note.text, note.file, moves, note.file, path => found.has(path));
		if (text !== note.text) { note.text = text; if (note.bytes) note.bytes = te.encode(text); }
	}
	return rows;
}
