// SPDX-License-Identifier: AGPL-3.0-only
import {refuse} from './provider-http.mjs';

export const PLAIN_MAX_BYTES = 150000000;
const te = new TextEncoder();
const UNSAFE_SEGMENT = /[/\\<>:"|?*\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2024\u2025\u2028-\u202e\u2044\u2066-\u2069\u2215\u29f8\u29f9\ufe52\ufe68\ufeff\uff0e\uff0f\uff3c]/u;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\.|$)/i;
const ONEDRIVE_RESERVED = /^(?:\.lock|desktop\.ini)$|^~\$|_vti_/i;
const TRANSPORT_NAMES = new Set(['.rapier-sync', '.rapier-cards.json', '.rapier-settings.json', '.rapier-settings']);
const OWNED_PROBE = /^\.rapier-plain-check-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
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
export function plainName(value, {area} = {}) {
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
export function plainFolder(value, what = 'choose the folder that keeps the plain files') {
	const parts = typeof value === 'string' ? value.replace(/^\/+|\/+$/g, '').split('/') : [];
	if (!parts.length || parts.some(part => !portableSegment(part) || /^[\u309b\u1027]/u.test(part))) refuse('config', what);
	return parts;
}
export function sameBytes(a, b) { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; }
