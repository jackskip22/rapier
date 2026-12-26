// SPDX-License-Identifier: AGPL-3.0-only
import {parseLayout} from '../spec/md-layout.mjs';

const TITLE = '(?:[ \\t]+(?:"[^"]*"|\'[^\']*\'|\\([^()]*\\)))?[ \\t]*$';
const FILE = new RegExp('^ {0,3}\\[[^\\]]+\\]:[ \\t]*<?data:(?:(?:image|font)/[\\w.+-]+(?:;[\\w.=+-]+)*;base64,[A-Za-z0-9+/]+={0,2}|image/svg\\+xml(?:;[\\w.=+-]+)*,(?:%3C|<)[^\\s<>"]*)>?' + TITLE, 'i');
export const isFileLine = line => FILE.test(line);
export const definedAddress = line => new RegExp('^ {0,3}\\[[^\\]]+\\]:[ \\t]*<?([^\\s<>]+)>?' + TITLE).exec(line)?.[1] || '';

export function codeFence(lines, at) {
	const [, lead, fence, info] = FENCE.exec(lines[at] ?? '') || [];
	if (!fence || fence[0] === '`' && info.includes('`')) return null;
	const item = /[-*+.)]/.test(lead), inset = item ? wide(lead) : wide(lead) ? itemInset(lines, at, wide(lead)) : 0;
	if (wide(lead) - inset > 3) return null;
	const closes = new RegExp('^\\s*' + fence[0] + '{' + fence.length + ',}[ \\t]*$');
	let last = at;
	for (let end = at + 1; end < lines.length; end++) {
		if (!lines[end].trim()) continue;
		const from = wide(/^\s*/.exec(lines[end])[0]);
		if (from < inset) return {info: info.trim(), end: last, closed: false};
		if (from - inset < 4 && closes.test(lines[end])) return {info: info.trim(), end, closed: true};
		last = end;
	}
	return {info: info.trim(), end: inset ? last : lines.length - 1, closed: false};
}
const FENCE = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}|~{3,})(.*)$/, wide = text => text.replaceAll('\t', '    ').length;
function itemInset(lines, at, from) {
	for (let least = from, up = at - 1; up >= 0 && least > 0; up--) {
		if (!lines[up].trim()) continue;
		const words = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)+/.exec(lines[up]);
		if (words && wide(words[0]) <= least) return wide(words[0]);
		least = Math.min(least, wide(/^\s*/.exec(lines[up])[0]));
	}
	return 0;
}

const DATE = /^(?:\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?)?$/, number = value => typeof value === 'number';
const FIELDS = {
	id: value => /^[\w-]+$/.test(value), label: value => typeof value === 'string', signed: value => typeof value === 'boolean' || DATE.test(value), clear: value => typeof value === 'boolean', unconfirmed: value => typeof value === 'boolean', date: value => DATE.test(value), width: number, height: number,
	signer: (value, body) => value === '' || typeof value === 'string' && body.signed === true,
	strokes: value => number(value) || Array.isArray(value) && value.flat(Infinity).every(number), paths: value => Array.isArray(value) && value.every(path => /^[MLHVCSQTAZ\d\s.,+-]*$/i.test(path)),
};
export function signatureFence(lines, at) {
	const fence = /^ {0,3}[`~]/.test(lines[at] ?? '') && codeFence(lines, at), attrs = {};
	if (!fence?.closed || !/^rapier-signature(?=\s|$)/.test(fence.info)) return null;
	const tail = fence.info.slice(16).replace(/\s+([a-z]+)=("(?:[^"\\]|\\.)*"|[^\s"]+)/g, (whole, name, value) => { if (name in attrs) return whole; attrs[name] = value.startsWith('"') ? value.slice(1, -1) : value; return ''; });
	if (tail.trim() || !Object.entries(attrs).every(([name, value]) => name === 'alt' ? !('label' in attrs) : ['id', 'label'].includes(name) ? FIELDS[name](value) : ['width', 'height'].includes(name) ? /^\d+$/.test(value) : name === 'signed' && (value === 'false' || DATE.test(value)))) return null;
	const text = lines.slice(at + 1, fence.end).join('\n');
	let body = {};
	if (text.trim()) try { body = JSON.parse(text); } catch (_) { return null; }
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
	const fields = Object.entries(body);
	if ((text.match(/"(?:[^"\\]|\\.)*"\s*:/g) || []).length !== fields.length || !fields.every(([name, value]) => Object.hasOwn(FIELDS, name) && FIELDS[name](value, body)) || 'label' in body && ('label' in attrs || 'alt' in attrs)) return null;
	return {id: attrs.id || body.id || '', end: fence.end};
}

export function pictureLine(line) {
	const [, alt, label, note] = /^!\[((?:\\.|[^\]\\])*)\]\[([^\]]+)\](?:[ \t]*(<!--.*-->))?$/.exec(line.trim()) || [];
	return label === undefined || note && !parseLayout(note) ? null : {alt, label: label.trim().toUpperCase()};
}
export function signatureMark(lines, at) {
	const id = /^<!-- rapier-block:([\w-]+) rapier-signature -->$/.exec(lines[at].trim())?.[1];
	let end = at + 1;
	while (id && end < lines.length && !lines[end].trim()) end++;
	const picture = id && end < lines.length ? pictureLine(lines[end]) : null;
	return picture && {...picture, id, end};
}
