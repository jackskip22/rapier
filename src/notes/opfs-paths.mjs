// SPDX-License-Identifier: AGPL-3.0-only
const fail = (code, message) => Object.assign(new Error(message), {code});
const HISTORY_SUBS = ['manifests', 'texts', 'blobs'];
export const FOLDERS = new Set(['', 'files', 'audio', 'attachments', 'thumbs', 'imports', ...HISTORY_SUBS.map(sub => 'history/' + sub)]);
const RESERVED_ROOTS = new Set(['audio', 'attachments', 'thumbs', 'imports', 'history']);
export const isNestedRootNote = name => {
	if (typeof name !== 'string' || !name.includes('/') || name.includes('\\') || name.includes('\0')) return false;
	const value = name.split('/');
	return value.length >= 2 && value.length <= 16 && !RESERVED_ROOTS.has(value[0].toLowerCase()) &&
		value.slice(0, -1).every(p => p && p !== '.' && p !== '..' && !p.startsWith('.')) &&
		!!value.at(-1) && !value.at(-1).startsWith('.') && /\.md$/i.test(value.at(-1));
};
const PRIVATE_ROOTS = new Set(['thumbs', 'imports', 'history']);
export const isNestedFile = name => {
	if (typeof name !== 'string' || !name.includes('/') || /[\\\0]/.test(name) || /\.md$/i.test(name) && !/^(?:attachments|audio)\//i.test(name)) return false;
	const value = name.split('/');
	return value.length <= 16 && !PRIVATE_ROOTS.has(value[0].toLowerCase()) && value.every((p, at) => p && p !== '.' && p !== '..' && (at === value.length - 1 || !p.startsWith('.')));
};
export const listedAs = (name, prefix = '') => prefix === 'files' ? isNestedFile(name) ? name : null
	: prefix ? name.startsWith(prefix + '/') ? name.slice(prefix.length + 1) : null
		: !name.includes('/') || isNestedRootNote(name) ? name : null;
export const parts = name => {
	if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0')) throw fail('name', 'This file does not belong to the notes folder.');
	const value = name.split('/');
	const admitted = value.length === 1
		|| value.length === 2 && ['audio', 'attachments', 'thumbs', 'imports'].includes(value[0])
		|| value.length === 3 && value[0] === 'history' && HISTORY_SUBS.includes(value[1])
		|| isNestedRootNote(name) || isNestedFile(name);
	if (!admitted || value.some(p => !p || p === '.' || p === '..')) throw fail('name', 'This file does not belong to the notes folder.');
	return value;
};
