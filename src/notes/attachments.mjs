import {attachmentFileName, isAttachmentName, NOTES_ATTACHMENT_DIR} from './model.mjs';
import {linkRemovalEnd} from './links.mjs';
import {addSiblingLinkLine, siblingHref} from './sibling-links.mjs';
import {fileHref, isRecordingFile, namedFiles} from './note-files.mjs';
import {escapeImageAlt} from '../spec/md-assets.mjs';
import {ZIP_ENTRY_MEMORY_BYTES} from './zip.mjs';
import {attachmentSizeWords} from './size-words.mjs';
import {notesHostWords} from './host-words.mjs';

export const ATTACHMENT_MAX_BYTES = 300_000_000;
const ATTACHMENT_BATCH_BYTES = ATTACHMENT_MAX_BYTES;
const ATTACHMENT_MEMORY_BYTES = ZIP_ENTRY_MEMORY_BYTES;
const ATTACHMENT_LARGE_BYTES = 1024 * 1024;
export function attachmentHref(name) {
	if (!isAttachmentName(name)) throw new Error('This attachment name is not a portable sibling file.');
	return siblingHref(NOTES_ATTACHMENT_DIR, name);
}
export function attachmentsOf(text, note = '', {links = null, has} = {}) {
	const source = String(text ?? '');
	return namedFiles(source, note, {links, has}).flatMap(link => {
		if (!['inline', 'reference', 'wikilink', 'embed', 'html'].includes(link.kind)) return [];
		if (isRecordingFile(link.path) && !link.image && ['inline', 'reference', 'html'].includes(link.kind)) return [];
		const name = link.path.slice(link.path.lastIndexOf('/') + 1);
		const end = linkRemovalEnd(source, link) ?? link.end;
		return [{...link, end, name, label: link.text || name, href: fileHref(note, link.path), raw: source.slice(link.start, end)}];
	});
}
export function attachmentLine({path, label = path.slice(path.lastIndexOf('/') + 1)}, note = '') {
	const word = escapeImageAlt(String(label).toWellFormed().replace(/[\r\n\u0000-\u001f\u007f]/g, ' '));
	return '[' + word + '](' + fileHref(note, path) + ')';
}
export function addAttachmentLine(text, entry, note = '') { return addSiblingLinkLine(text, attachmentLine(entry, note)); }
export function removeAttachmentLink(text, entry, note = '', options) {
	const s = String(text ?? ''), row = attachmentsOf(s, note, options).find(r => r.path === entry.path && r.start === entry.start && r.raw === entry.raw);
	if (!row) throw new Error('Link changed. Nothing removed.');
	const end = linkRemovalEnd(s, row);
	if (end === null) throw new Error('Broken link. Fix it in Source.');
	return s.slice(0, row.start) + s.slice(end);
}
const KINDS = {pdf: 'PDF', xls: 'Spreadsheet', xlsx: 'Spreadsheet', ods: 'Spreadsheet', csv: 'Spreadsheet', tsv: 'Spreadsheet',
	doc: 'Document', docx: 'Document', odt: 'Document', rtf: 'Document', ppt: 'Presentation', pptx: 'Presentation', odp: 'Presentation',
	zip: 'Archive', gz: 'Archive', '7z': 'Archive', rar: 'Archive', tar: 'Archive',
	mp3: 'Audio', m4a: 'Audio', ogg: 'Audio', opus: 'Audio', wav: 'Audio', flac: 'Audio', aac: 'Audio',
	mp4: 'Video', webm: 'Video', mov: 'Video', mkv: 'Video',
	png: 'Image', jpg: 'Image', jpeg: 'Image', jxl: 'Image', svg: 'Image', gif: 'Image', webp: 'Image',
	txt: 'Text', md: 'Markdown', json: 'JSON', html: 'HTML', htm: 'HTML'};
const MIMES = {pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	xls: 'application/vnd.ms-excel', ods: 'application/vnd.oasis.opendocument.spreadsheet', csv: 'text/csv', tsv: 'text/tab-separated-values',
	docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', odt: 'application/vnd.oasis.opendocument.text',
	pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', zip: 'application/zip',
	mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac',
	mp4: 'video/mp4', webm: 'video/webm', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml',
	gif: 'image/gif', jxl: 'image/jxl', webp: 'image/webp', txt: 'text/plain', md: 'text/markdown', json: 'application/json'};
const extension = name => /\.([a-z0-9]{1,24})$/i.exec(String(name))?.[1].toLowerCase() || '';
export function attachmentKind(name) { const ext = extension(name); return KINDS[ext] || (ext ? ext.toUpperCase() + ' file' : 'File'); }
export function attachmentMime(name) { return MIMES[extension(name)] || 'application/octet-stream'; }
export {attachmentSizeWords};
export function attachmentIntake(files, {streaming = false, memoryBackupRemaining = null} = {}) {
	const picked = Array.from(files || []), limit = streaming ? ATTACHMENT_MAX_BYTES : ATTACHMENT_MEMORY_BYTES; let bytes = 0;
	const result = refusal => ({files: picked, bytes, refusal, large: !refusal && bytes >= ATTACHMENT_LARGE_BYTES});
	if (!picked.length) return result('No files were selected.');
	for (const file of picked) {
		if (typeof file?.name !== 'string' || !Number.isSafeInteger(file.size) || file.size < 0) return result('One selected file has no reliable name or size. Nothing was added.');
		bytes += file.size;
		if (file.size > limit) return result(file.name + ' is ' + attachmentSizeWords(file.size) + '; ' + (streaming ? 'one file can be at most ' + attachmentSizeWords(limit) + '.'
			: 'here one file can be at most ' + attachmentSizeWords(limit) + ', or ' + attachmentSizeWords(ATTACHMENT_MAX_BYTES) + ' through + → Add file.') + ' Nothing was added.');
	}
	if (!Number.isSafeInteger(bytes) || bytes > (streaming ? ATTACHMENT_BATCH_BYTES : ATTACHMENT_MEMORY_BYTES)) return result('These files total ' + attachmentSizeWords(bytes) + '; add at most ' + attachmentSizeWords(streaming ? ATTACHMENT_BATCH_BYTES : ATTACHMENT_MEMORY_BYTES) + ' at a time. Nothing was added.');
	if (memoryBackupRemaining !== null && (!Number.isSafeInteger(memoryBackupRemaining) || memoryBackupRemaining < bytes)) return result('These files would make the notes in this ' + notesHostWords().pane + ' too large to back up. Nothing was added.');
	return result('');
}
export function attachmentTransfer(transfer) {
	const files = Array.from(transfer?.files || []);
	if (!files.length) for (const item of Array.from(transfer?.items || [])) {
		if (item.kind !== 'file') continue;
		const file = item.getAsFile?.(); if (file) files.push(file);
	}
	return files.length && files.some(f => !/^image\//i.test(f.type || '') && !['Image'].includes(attachmentKind(f.name))) ? files : [];
}
export function planAttachment(name, bytes, existing = [], options = {}) {
	if (!(bytes instanceof Uint8Array)) throw new TypeError('An attachment needs its original bytes.');
	const decision = attachmentIntake([{name, size: bytes.byteLength}]);
	if (decision.refusal) throw new Error(decision.refusal);
	const file = attachmentFileName(name, existing, options);
	return {name: file, path: NOTES_ATTACHMENT_DIR + '/' + file, bytes: bytes.slice(), label: name, href: attachmentHref(file)};
}

export function attachmentDeletionQuestion(report) {
	if (!isAttachmentName(report?.name) || !Number.isSafeInteger(report.size) || report.size < 0 ||
		!['live', 'trash', 'history'].every(key => Array.isArray(report[key]))) throw new Error('The file deletion review is incomplete.');
	const {name, size, live, trash, history} = report;
	const names = rows => [...new Set(rows.map(row => row.file))].join(', ');
	const where = [live.length ? names(live) : '', trash.length ? 'the recycle bin’s ' + names(trash) : '',
		history.length ? history.length + (history.length === 1 ? ' earlier version of ' : ' earlier versions of ') + names(history) : ''].filter(Boolean);
	return {title: 'Delete ' + name + '?',
		message: attachmentSizeWords(size) + '.' + (where.length ? ' Links break in ' + where.join('; ') + '.' : '') + ' No undo.',
		cancelLabel: 'Keep file', confirmLabel: 'Delete forever', destructive: true};
}
export function attachmentReferenceWords(refs) {
	if (!refs) return 'References could not be checked — review required before deletion';
	const past = refs.history.length;
	return refs.live.length + ' live ' + (refs.live.length === 1 ? 'note' : 'notes') + ' · ' + refs.trash.length + ' in the recycle bin · ' + past + ' retained ' + (past === 1 ? 'version' : 'versions') + (past ? ' will lose this file if deleted' : '');
}
