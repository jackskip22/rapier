// SPDX-License-Identifier: AGPL-3.0-only
import {refuse} from './provider-http.mjs';

export const PLAIN_MAX_BYTES = 150000000;
const te = new TextEncoder();
const UNSAFE_SEGMENT = /[/\\<>:"|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2024\u2025\u2028-\u202e\u2044\u2066-\u2069\u2215\u29f8\u29f9\ufe52\ufe68\ufeff\uff0e\uff0f\uff3c]/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const ONEDRIVE_RESERVED = /^(?:\.lock|desktop\.ini)$|^~\$|_vti_/i;
const TRANSPORT_NAMES = new Set(['.rapier-sync', '.rapier-cards', '.rapier-cards.json', '.rapier-settings.json', '.rapier-settings']);
const OWNED_PROBE = /^\.rapier-plain-check-(?:mp-)?[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const plainOwnProbe = value => OWNED_PROBE.test(value);
function portableSegment(value) {
	return typeof value === 'string' && !!value && value.isWellFormed() && value.length <= 255 && te.encode(value).length <= 255 &&
		value !== '.' && value !== '..' && !/^ |[ .]$/.test(value) && !UNSAFE_SEGMENT.test(value) && !WINDOWS_DEVICE.test(value) && !ONEDRIVE_RESERVED.test(value);
}
export const plainConflict = () => Object.assign(new Error('the file changed since it was read; nothing was replaced'), {code: 'conflict'});
function refuseName(value, area) {
	const rejected = typeof value === 'string' ? value : String(value);
	throw Object.assign(new Error('the filename ' + JSON.stringify(rejected) + ' cannot be shared safely across storage providers; rename it before syncing'),
		{code: 'authority', file: typeof area === 'string' && area ? area + '/' + rejected : rejected});
}
export function plainIgnoredName(value) {
	return typeof value === 'string' && !/[\\/]/.test(value) &&
		(value === '.DS_Store' || value.startsWith('._') || /^(?:thumbs\.db|desktop\.ini)$/i.test(value));
}
const FILE_ROOTS_KEPT = /^(?:thumbs|imports|history)\//i;
export function plainFilePath(value) {
	const parts = typeof value === 'string' ? value.split('/') : [];
	return parts.length > 1 && parts.length <= 16 && !parts.some((part, at) => !part || part.startsWith('.') && at < parts.length - 1) && !FILE_ROOTS_KEPT.test(value);
}
export function copySource(condition) {
	const copy = condition?.ifAbsent === true ? condition.copy : null;
	return copy && plainFilePath(copy.name) && typeof copy.rev === 'string' && copy.rev ? copy : null;
}
export const areaPrefix = area => area && area !== 'files' ? area + '/' : '';
export function areaName(path, area) {
	if (area === 'files') { const leaf = path.slice(path.lastIndexOf('/') + 1); return plainFilePath(path) && (!leaf.startsWith('.') || /^(?:attachments|audio)\//i.test(path)) && !plainIgnoredName(leaf) ? path : null; }
	const prefix = areaPrefix(area), name = path.startsWith(prefix) ? path.slice(prefix.length) : '';
	return name && !name.includes('/') && !plainIgnoredName(name) ? name : null;
}
export function plainFilesArea(root, {at, list, pick = store => store}) {
	const folders = new Map();
	const open = (path, operationId) => {
		const slash = path.lastIndexOf('/'), folder = path.slice(0, slash);
		plainName(operationId && path.slice(slash + 1) === '.rapier-case-' + operationId ? folder + '/x' : path, {area: 'files'});
		if (!folders.has(folder)) folders.set(folder, at(folder.split('/')));
		return [folders.get(folder), path.slice(slash + 1)];
	};
	const through = name => async (path, ...rest) => { const [store, leaf] = open(path), got = await store[name](leaf, ...rest); return got && got.name === leaf ? {...got, name: path} : got; };
	const out = {pause: root.pause, connect: root.connect, beginPoll: root.beginPoll, endPoll: root.endPoll, caseInsensitive: root.caseInsensitive, caseRenameTemp: root.caseRenameTemp,
		get place() { return JSON.stringify([...JSON.parse(root.place), 'files']); }, list, get: through('get'), put: through('put'), remove: through('remove')};
	if (typeof root.observeCreate === 'function') out.observeCreate = through('observeCreate');
	if (typeof root.locate === 'function') {
		out.locate = async (id, options) => {
			const path = (await list()).find(row => row.id === id)?.name || options?.from;
			if (!path) return root.locate(id, options);
			const [store, leaf] = open(path, options?.operationId), row = await store.locate(id, options);
			return row && {...row, name: path.slice(0, path.length - leaf.length) + row.name};
		};
		out.move = async (from, to, options) => {
			const slash = from.lastIndexOf('/') + 1;
			if (from.slice(0, slash) !== to.slice(0, to.lastIndexOf('/') + 1)) refuse('conditional', 'folder');
			const row = await open(from, options?.operationId)[0].move(from.slice(slash), to.slice(slash), options);
			return {...row, name: from.slice(0, slash) + row.name};
		};
	}
	return Object.freeze(out);
}
export function plainName(value, {area} = {}) {
	if (area === 'files') {
		if (!plainFilePath(value) || value.slice(value.lastIndexOf('/') + 1).startsWith('.')) refuseName(value);
		for (const part of value.split('/')) if (!portableSegment(part) || plainIgnoredName(part)) refuseName(value);
		return value;
	}
	if (!portableSegment(value) || plainIgnoredName(value)) refuseName(value, area);
	if (value.startsWith('.') && ((area && area !== 'notes') || !TRANSPORT_NAMES.has(value))) refuseName(value, area);
	return value;
}
export function plainProbeName(value, expected, options) {
	if (value === expected && typeof value === 'string' && OWNED_PROBE.test(value) && portableSegment(value)) return value;
	return plainName(value, options);
}
export function plainBytes(bytes, max = PLAIN_MAX_BYTES) {
	if (!(bytes instanceof Uint8Array) || bytes.length > max) refuse('too_large', 'the file exceeds this upload budget; the note is kept');
	return bytes;
}
export function plainFolder(value, what = 'choose the folder for your files') {
	const parts = typeof value === 'string' ? value.replace(/^\/+|\/+$/g, '').split('/') : [];
	if (!parts.length || parts.some(part => !portableSegment(part) || /^[\u309b\u1027]/u.test(part))) refuse('config', what);
	return parts;
}
export function sameBytes(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
