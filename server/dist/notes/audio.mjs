import {noteFileName} from './model.mjs';
import {scanLinks, linkRemovalEnd} from './links.mjs';
import {addSiblingLinkLine, siblingHref} from './sibling-links.mjs';
import {fileHref, isRecordingFile, linkSeconds, namedFiles} from './note-files.mjs';

export const RECORDING_TYPES = Object.freeze(['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/mp4']);
import {streamingRecordingType, inspectRecording} from './recording-container.mjs';
export {streamingRecordingType, inspectRecording};
const TYPES = {'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/ogg': 'ogg', 'application/ogg': 'ogg', 'audio/opus': 'opus', 'audio/aac': 'aac', 'audio/3gpp': '3gp', 'video/3gpp': '3gp', 'audio/3gpp2': '3g2', 'audio/amr': 'amr', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/flac': 'flac', 'audio/x-flac': 'flac'};
const EXT_TYPES = {webm: 'audio/webm', m4a: 'audio/mp4', mp4: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac', '3gp': 'audio/3gpp', '3gpp': 'audio/3gpp', '3g2': 'audio/3gpp2', amr: 'audio/amr', mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac'};
export function audioMime(mime, name = '') {
	const type = String(mime || '').split(';')[0].trim().toLowerCase();
	if (TYPES[type]) return type;
	if (type && !type.startsWith('audio/') && type !== 'application/octet-stream') return '';
	return EXT_TYPES[String(name).split('.').pop().toLowerCase()] || (type.startsWith('audio/') ? type : '');
}
export function validRecordingName(name) {
	return typeof name === 'string' && !!name && name !== '.' && name !== '..' && !/[\/\\\u0000-\u001f\u007f]/.test(name) && !name.startsWith('.');
}
function recordingNames(existing) {
	const taken = new Set([...existing].map(n => String(n).toLowerCase())), suffixes = new Map();
	return (noteFile, mime) => {
		const type = audioMime(mime), ext = TYPES[type] || (type.startsWith('audio/') ? 'bin' : '');
		if (!ext) throw new Error('This recording container is not supported');
		const base = noteFileName(String(noteFile || '').replace(/\.md$/i, '')).slice(0, -3), key = base.toLowerCase() + '\0' + ext;
		let n = suffixes.get(key) || 1, name;
		do { name = base + '.' + n++ + '.' + ext; } while (taken.has(name.toLowerCase()));
		taken.add(name.toLowerCase()); suffixes.set(key, n);
		return name;
	};
}
export function recordingName(noteFile, existing = [], mime) { return recordingNames(existing)(noteFile, mime); }
export function recordingHref(name) {
	if (!validRecordingName(name)) throw new Error('This recording name is not a sibling file');
	return siblingHref('audio', name);
}
let _durationFmt;
export function durationWords(duration) {
	if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0) return '--:--';
	const total = Math.floor(duration), hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), seconds = total % 60;
	return (_durationFmt ||= new Intl.DurationFormat(undefined, {style: 'digital', hoursDisplay: 'auto'})).format({hours, minutes, seconds});
}
export function recordingLine(entry, note = '') {
	if (entry.duration != null && (typeof entry.duration !== 'number' || !Number.isFinite(entry.duration) || entry.duration < 0)) throw new Error('Recording duration is not known');
	const duration = entry.duration == null ? '' : ' ' + durationWords(entry.duration);
	return '[Recording' + duration + '](' + (entry.path ? fileHref(note, entry.path) : recordingHref(entry.name)) + ')';
}
export function recordingsOf(text, note = '', {links = null, has} = {}) {
	const s = String(text ?? ''), out = [];
	let offset = 0, line = 0;
	for (const link of namedFiles(s, note, {links, has})) {
		if (!['inline', 'reference', 'html'].includes(link.kind) || link.image || link.anchor || !isRecordingFile(link.path)) continue;
		while (offset < link.start) { if (s[offset++] === '\n') line++; }
		const name = link.path.slice(link.path.lastIndexOf('/') + 1), end = linkRemovalEnd(s, link) ?? link.end;
		out.push({...link, end, line, name, duration: linkSeconds(link.text), label: link.text || name, href: fileHref(note, link.path), raw: s.slice(link.start, end)});
	}
	return out;
}
export function addRecordingLine(text, entry, note = '') { return addSiblingLinkLine(text, recordingLine(entry, note)); }
export function bindRecordingStamps(text, stamp, path, note = '') {
	let out = String(text ?? ''); const prefix = stamp + '-t=', href = fileHref(note, path), seen = new Set();
	for (const row of scanLinks(out).sort((a, b) => b.destStart - a.destStart)) {
		if (row.image || row.unresolvedDecode || row.dest || !['inline', 'reference', 'html'].includes(row.kind)
			|| !row.anchor.startsWith(prefix) || seen.has(row.destStart)) continue;
		const seconds = row.anchor.slice(prefix.length), raw = '#' + prefix + seconds;
		if (!/^\d+$/.test(seconds) || !out.startsWith(raw, row.destStart)) continue;
		seen.add(row.destStart);
		out = out.slice(0, row.destStart) + href + '#t=' + seconds + out.slice(row.destStart + raw.length);
	}
	return out;
}
export function removeRecordingLine(text, entry, note = '', options) {
	const s = String(text ?? '');
	const row = recordingsOf(s, note, options).find(r => r.path === entry.path && (entry.start == null || r.start === entry.start) && (entry.line == null || r.line === entry.line) && (entry.raw == null || r.raw === entry.raw));
	if (!row) return s;
	if (linkRemovalEnd(s, row) === null) throw new Error('This recording link is incomplete. Edit it in Source; its audio file was kept.');
	const a = Math.max(s.startsWith('\uFEFF') ? 1 : 0, s.lastIndexOf('\n', row.start - 1) + 1, s.lastIndexOf('\r', row.start - 1) + 1);
	const eol = /\r\n|\r|\n/g; eol.lastIndex = row.end; const end = eol.exec(s), b = end ? end.index + end[0].length : s.length;
	return !s.slice(a, row.start).trim() && !s.slice(row.end, b).trim() ? s.slice(0, a) + s.slice(b) : s.slice(0, row.start) + s.slice(row.end);
}
export function recordingBytes(list) {
	let total = 0;
	for (const item of list || []) {
		const size = typeof item?.size === 'number' ? item.size : typeof item?.bytes === 'number' ? item.bytes : item?.bytes?.byteLength;
		if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(total + size)) throw new Error('Recording size is not known');
		total += size;
	}
	return total;
}
export function createRecordingAppender(existing = []) {
	const allocate = recordingNames(existing);
	return (text, noteFile, source) => {
		const mime = audioMime(source.mime, source.name), name = allocate(noteFile, mime);
		const audio = {name, bytes: source.bytes, mime, duration: source.duration ?? null, note: noteFile};
		return {text: addRecordingLine(text, audio), audio};
	};
}
export function indexAudioAttachments(entries) {
	const clean = s => String(s).replace(/\\/g, '/').replace(/^\.\//, '');
	const scopes = new Map();
	for (const entry of entries) if (entry.bytes) {
		const archive = entry.from || '', name = clean(entry.name);
		if (!scopes.has(archive)) scopes.set(archive, {paths: new Map(), basenames: new Map()});
		const scope = scopes.get(archive);
		for (const [map, key] of [[scope.paths, name], [scope.basenames, name.split('/').pop()]]) {
			if (!map.has(key)) map.set(key, []);
			map.get(key).push(entry);
		}
	}
	return (note, path) => {
		const wanted = clean(path), parent = clean(note.name).replace(/[^/]*$/, ''), scope = scopes.get(note.from || '');
		if (!scope) return null;
		for (const name of [parent + wanted, wanted]) {
			const found = scope.paths.get(name);
			if (found) return found.length === 1 ? found[0] : null;
		}
		const found = scope.basenames.get(wanted.split('/').pop());
		return found?.length === 1 ? found[0] : null;
	};
}
