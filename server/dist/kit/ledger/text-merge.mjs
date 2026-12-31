// SPDX-License-Identifier: MIT
import {parseWill, stripOneTerminator} from '../../agent/will.mjs';
import {diff} from '../../packages/rapier-diff/index.mjs';
import {transposeRecord} from './transport.mjs';
import {mergeEditedCommentMessage} from './transport-core.mjs';
import {parseComments, commentThreads, mergeCommentThreads, finalizeMergedComments, commentSplices} from '../../spec/md-comments.mjs';
import {frontMatterFrame, frontMatterLine} from '../../spec/frontmatter.mjs';
import {WORD_BLANK, WORD_PACKED_OPEN, WORD_SIDECAR_OPEN, wordRecordAt} from '../../spec/word-sidecar.mjs';
import {recordText} from '../../spec/word-packed.mjs';

export function willMergeConflict(base, ours, theirs) {
	const snapshot = text => {
		const will = parseWill(text);
		return {fault: will.fault, regions: will.regions.filter(region => region.law !== 'edit').map(region => ({
			law: region.law, intent: region.intent, text: text.slice(region.start, region.end),
		}))};
	};
	const a = snapshot(ours), b = snapshot(theirs);
	if (a.fault || b.fault) return ours !== theirs;
	const kept = value => JSON.stringify(value.regions.map(({law, intent, text}) => ({law, intent, ...(law === 'keep' ? {text} : {})})));
	if (kept(a) !== kept(b)) return true;
	if (base === null) return false;
	const prior = snapshot(base);
	if (prior.fault) return base !== ours || base !== theirs;
	const appended = value => {
		const before = prior.regions.filter(region => region.law === 'append'), after = value.regions.filter(region => region.law === 'append');
		return before.length === after.length && before.every((region, index) =>
			stripOneTerminator(after[index].text).startsWith(stripOneTerminator(region.text)));
	};
	return !appended(a) || !appended(b);
}

function textFault(code, message) { return Object.assign(new Error(message), {code}); }
export function canonicalNote(text) {
	if (typeof text !== 'string') throw textFault('note_text', 'A note must be text');
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 0xd800 && c <= 0xdbff) {
			const next = text.charCodeAt(++i);
			if (!(next >= 0xdc00 && next <= 0xdfff)) throw textFault('note_unicode', 'An unpaired surrogate has no exact UTF-8 bytes');
		} else if (c >= 0xdc00 && c <= 0xdfff) throw textFault('note_unicode', 'An unpaired surrogate has no exact UTF-8 bytes');
	}
	return text;
}

const TEXT_CONFLICT = '<!-- note-conflict:v1 ';
const textLine = line => line.replace(/(?:\r\n|\r|\n)$/, '');
const textBlank = line => /^[ \t]*$/.test(textLine(line));
const textSpace = unit => /^[ \t\r\n]*$/.test(unit);
const textList = line => /^( {0,3})(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(line);
const textFence = line => /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
const textRule = line => /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
const textHeading = line => /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
const textDefinition = line => /^ {0,3}\[(?:\\.|[^\]\\\r\n])+\]:/.test(line);
const textTableRow = line => /^ {0,3}\|.*\|[ \t]*$/.test(line);
const textTableDelim = line => /^ {0,3}\|[ \t:|-]+\|[ \t]*$/.test(line) && line.includes('-');
const textStart = line => textHeading(line) || textRule(line) || textFence(line) || /^ {0,3}(?:[-+*]|1[.)])[ \t]+/.test(line) || /^ {0,3}(?:>|<!--|<(?:script|style|pre|textarea)(?:\s|>))/i.test(line);

const BAD_ENVELOPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const hasBadEnvelopeKeys = v => v && typeof v === 'object' && (Array.isArray(v) ? v.some(hasBadEnvelopeKeys) : Object.keys(v).some(k => BAD_ENVELOPE_KEYS.has(k) || hasBadEnvelopeKeys(v[k])));
function textEnvelopeAt(text, start = 0, written = false) {
	if (!text.startsWith(TEXT_CONFLICT, start)) return null;
	const headerEnd = text.indexOf(' -->\n\n', start), variants = [];
	if (headerEnd < 0) return null;
	const rawHeader = text.slice(start + TEXT_CONFLICT.length, headerEnd);
	let header;
	try { header = JSON.parse(rawHeader); } catch { return null; }
	if (!header || Array.isArray(header) || typeof header !== 'object' || hasBadEnvelopeKeys(header) ||
		typeof header.id !== 'string' || !Array.isArray(header.variants) || header.variants.length < 2 || JSON.stringify(header) !== rawHeader) return null;
	let at = headerEnd + 6, usedFence = null;
	for (const [index, item] of header.variants.entries()) {
		if (!item || Array.isArray(item) || typeof item !== 'object' ||
			typeof item.device !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.device) || !Number.isSafeInteger(item.length) || item.length < 0) return null;
		const label = '**Version from ' + item.device + '**\n\n';
		if (!text.startsWith(label, at)) return null;
		at += label.length;
		const fence = /^(`{3,})markdown\n/.exec(text.slice(at));
		if (!fence || usedFence && fence[1] !== usedFence) return null;
		usedFence = fence[1];
		at += fence[0].length;
		let value = text.slice(at, at + item.length);
		if (written) {
			const next = header.variants[index + 1], close = text.indexOf('\n' + fence[1] + '\n\n' + (next ? '**Version from ' + next.device + '**\n\n' : '<!-- /note-conflict:v1 -->\n'), at - 1);
			if (close < 0) return null;
			const whole = text.slice(at, close + 1);
			value = whole === value + '\n' ? value : whole;
		}
		at += value.length;
		const tail = (value.endsWith('\n') ? '' : '\n') + fence[1] + '\n\n';
		if (!text.startsWith(tail, at)) return null;
		const extra = Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'device' && k !== 'length'));
		const keys = Object.keys(item), customOrder = keys[0] !== 'device' || keys[1] !== 'length';
		at += tail.length;
		variants.push({device: item.device, text: value, ...(Object.keys(extra).length ? {extra} : {}), ...(customOrder ? {keys} : {})});
	}
	const tail = '<!-- /note-conflict:v1 -->\n';
	if (!text.startsWith(tail, at)) return null;
	const end = at + tail.length, block = text.slice(start, end);
	const extra = Object.fromEntries(Object.entries(header).filter(([k]) => k !== 'id' && k !== 'variants'));
	const keys = Object.keys(header), customOrder = keys[0] !== 'id' || keys[1] !== 'variants';
	if (written) return {kind: 'text', id: header.id, start, end, block, variants, ...(Object.keys(extra).length ? {extra} : {}), ...(customOrder ? {keys} : {})};
	if (textEnvelope(header.id, variants, Object.keys(extra).length ? extra : null, customOrder ? keys : null) !== block) return null;
	return {kind: 'text', id: header.id, start, end, block, variants, ...(Object.keys(extra).length ? {extra} : {}), ...(customOrder ? {keys} : {})};
}

export function writtenTextConflicts(text) {
	if (!text.includes(TEXT_CONFLICT)) return [];
	const out = []; let at = 0, offset = 0;
	for (const unit of textUnits(text)) {
		const found = offset >= at && unit.startsWith(TEXT_CONFLICT) ? textEnvelopeAt(text, offset, true) : null;
		if (found) { out.push(found); at = found.end; }
		offset += unit.length;
	}
	return out;
}
function settleWritten(text) {
	let out = '', at = 0;
	for (const {id, start, end, variants, extra, keys} of writtenTextConflicts(text)) {
		out += text.slice(at, start) + textEnvelope(id, variants.map(v => ({...v, text: settleWritten(v.text)})), extra || null, keys || null); at = end;
	}
	return out + text.slice(at);
}

export function inspectTextConflicts(text, {nested = false} = {}) {
	canonicalNote(text);
	const out = []; let at = 0;
	for (const unit of textUnits(text)) {
		const found = textEnvelopeAt(unit);
		if (found && found.end === unit.length) {
			out.push({...found, start: at, end: at + unit.length});
			if (nested) for (const variant of found.variants) out.push(...inspectTextConflicts(variant.text, {nested}));
		}
		at += unit.length;
	}
	return out;
}

export function mapTextConflictVariants(text, mapper) {
	const conflicts = inspectTextConflicts(text); let out = '', at = 0;
	for (const block of conflicts) {
		out += text.slice(at, block.start) + textEnvelope(block.id, block.variants.map(variant => ({
			...variant, text: canonicalNote(mapper(mapTextConflictVariants(variant.text, mapper), variant.device)),
		})), block.extra || null, block.keys || null);
		at = block.end;
	}
	return out + text.slice(at);
}

function textUnits(text) {
	const lines = text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [], out = [], offsets = [0];
	for (const line of lines) offsets.push(offsets.at(-1) + line.length);
	let fmEnd = -1;
	if (lines.length >= 2 && /^---[ \t]*$/.test(textLine(lines[0]).replace(/^\ufeff/, ''))) {
		for (let k = 1; k < lines.length; k++) {
			if (textBlank(lines[k])) break;
			if (/^(?:---|\.\.\.)[ \t]*$/.test(textLine(lines[k]))) { fmEnd = k; break; }
		}
	}
	for (let i = 0; i < lines.length;) {
		if (fmEnd > 0 && i <= fmEnd) {
			if (i === 0 || i === fmEnd) { out.push(lines[i++]); continue; }
			const start = i++;
			while (i < fmEnd && /^[ \t]+\S/.test(lines[i])) i++;
			out.push(lines.slice(start, i).join('')); continue;
		}
		const start = i, first = textLine(lines[i]).replace(/^\ufeff/, ''), list = textList(first), fence = textFence(first);
		const envelope = first.startsWith(TEXT_CONFLICT) ? textEnvelopeAt(text, offsets[i]) : null;
		if (envelope) {
			while (i < lines.length && offsets[i] < envelope.end) i++;
			out.push(lines.slice(start, i).join('')); continue;
		}
		if (textBlank(lines[i])) { while (++i < lines.length && textBlank(lines[i])) {} }
		else if (fence) {
			const mark = fence[1][0], count = fence[1].length;
			i++;
			while (i < lines.length) {
				const close = new RegExp('^ {0,3}' + (mark === '`' ? '`' : '~') + '{' + count + ',}[ \\t]*$').test(textLine(lines[i++]));
				if (close) break;
			}
		} else if (list) {
			const indent = list[1].length;
			i++;
			while (i < lines.length) {
				const line = textLine(lines[i]), next = textList(line);
				if (next && next[1].length <= indent) break;
				if (textBlank(lines[i])) {
					let j = i; while (j < lines.length && textBlank(lines[j])) j++;
					if (j === lines.length || !new RegExp('^(?: {' + (indent + 1) + ',}|\\t)').test(lines[j])) break;
					i = j; continue;
				}
				if (!/^[ \t]/.test(line) && textStart(line)) break;
				i++;
			}
		} else if (/^ {0,3}>/.test(first)) {
			i++;
			while (i < lines.length) {
				if (textBlank(lines[i])) {
					let j = i; while (j < lines.length && textBlank(lines[j])) j++;
					if (j === lines.length || !/^ {0,3}>/.test(lines[j])) break;
					i = j; continue;
				}
				if (!/^ {0,3}>/.test(lines[i]) && textStart(textLine(lines[i]))) break;
				i++;
			}
		} else if (/^ {0,3}<!--/.test(first)) {
			i++;
			if (!first.includes('-->')) while (i < lines.length && !lines[i++].includes('-->')) {}
		} else if (/^ {0,3}<(script|style|pre|textarea)(?:\s|>)/i.test(first)) {
			const tag = /^ {0,3}<([a-z]+)/i.exec(first)[1]; i++;
			if (!new RegExp('</' + tag + '\\s*>', 'i').test(first)) while (i < lines.length && !new RegExp('</' + tag + '\\s*>', 'i').test(lines[i++])) {}
		} else if (textHeading(first) || textRule(first)) i++;
		else if (textTableRow(first) && i + 1 < lines.length && textTableDelim(textLine(lines[i + 1]))) {
			out.push(lines[i++], lines[i++]);
			while (i < lines.length && textTableRow(textLine(lines[i]))) out.push(lines[i++]);
			continue;
		} else {
			i++;
			while (i < lines.length && !textBlank(lines[i])) {
				if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(textLine(lines[i]))) { i++; break; }
				if (textStart(textLine(lines[i]))) break;
				if (textTableRow(textLine(lines[i])) && i + 1 < lines.length && textTableDelim(textLine(lines[i + 1]))) break;
				i++;
			}
			if (textDefinition(first) || /^(?: {4}|\t)/.test(first)) {
				while (i < lines.length) {
					let j = i; while (j < lines.length && textBlank(lines[j])) j++;
					if (j === lines.length || !/^(?: {4}|\t)/.test(lines[j])) break;
					i = j + 1; while (i < lines.length && !textBlank(lines[i]) && /^(?: {4}|\t)/.test(lines[i])) i++;
				}
			}
		}
		out.push(lines.slice(start, i).join(''));
	}
	return out;
}

const TEXT_WINDOW_CELLS = 1000000, TEXT_CELLS = 4000000;
function textWindowMatches(base, side, b0, b1, s0, s1, out, budget) {
	const n = b1 - b0, m = s1 - s0, cells = (n + 1) * (m + 1);
	if (cells > TEXT_WINDOW_CELLS || (budget.cells -= cells) < 0) return false;
	const width = m + 1, score = new Uint32Array(cells), content = i => !textSpace(base[b0 + i]), same = (i, j) => base[b0 + i] === side[s0 + j];
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
		const p = i * width + j;
		score[p] = content(i) && same(i, j) ? score[p + width + 1] + 1 : Math.max(score[p + width], score[p + 1]);
	}
	const meaningful = [];
	for (let i = 0, j = 0; i < n && j < m;) {
		const p = i * width + j; if (!score[p]) break;
		if (content(i) && same(i, j) && score[p] === score[p + width + 1] + 1) meaningful.push([i++, j++]);
		else if (score[p + width] >= score[p + 1]) i++; else j++;
	}
	const seen = new Uint32Array(cells); seen.fill(0xffffffff); seen[0] = 0;
	for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
		const p = i * width + j, at = seen[p]; if (at === 0xffffffff) continue;
		const visit = (next, count) => { if (seen[next] !== 0xffffffff && seen[next] !== count) return false; seen[next] = count; return true; };
		if (i < n && score[p + width] === score[p] && !visit(p + width, at)) return false;
		if (j < m && score[p + 1] === score[p] && !visit(p + 1, at)) return false;
		if (i < n && j < m && content(i) && same(i, j) && score[p] === score[p + width + 1] + 1) {
			if (meaningful[at]?.[0] !== i || meaningful[at]?.[1] !== j) return false;
			if (!visit(p + width + 1, at + 1)) return false;
		}
	}
	if (seen[n * width + m] !== meaningful.length) return false;
	for (const [i, j] of meaningful) out.push([b0 + i, s0 + j]);
	return true;
}

function textMatches(base, side, b0, b1, s0, s1, out, budget, anchored = false) {
	const small = (b1 - b0 + 1) * (s1 - s0 + 1) <= TEXT_WINDOW_CELLS;
	if (small) {
		if (textWindowMatches(base, side, b0, b1, s0, s1, out, budget)) return true;
		if (budget.cells < 0) return false;
	}
	const once = (units, from, to) => {
		const found = new Map();
		for (let k = from; k < to; k++) if (!textSpace(units[k])) found.set(units[k], found.has(units[k]) ? -1 : k);
		return found;
	};
	const inBase = once(base, b0, b1), pairs = [];
	for (const [unit, j] of once(side, s0, s1)) { const i = inBase.get(unit); if (j >= 0 && i >= 0) pairs.push([i, j]); }
	let chain;
	if (small) {
		chain = pairs.filter(([bi, sj]) => !pairs.some(([x, y]) => (x < bi) !== (y < sj))).sort((a, b) => a[0] - b[0]);
		if (!chain.length) return anchored;
	} else {
		const tails = [], prev = new Int32Array(pairs.length);
		for (let k = 0; k < pairs.length; k++) {
			let lo = 0, hi = tails.length;
			while (lo < hi) { const mid = (lo + hi) >>> 1; if (pairs[tails[mid]][0] < pairs[k][0]) lo = mid + 1; else hi = mid; }
			prev[k] = lo ? tails[lo - 1] : -1; tails[lo] = k;
		}
		if (!tails.length) return false;
		chain = [];
		for (let k = tails.at(-1); k >= 0; k = prev[k]) chain.push(pairs[k]);
		chain.reverse();
	}
	let i = b0, j = s0;
	for (const [bi, sj] of chain) {
		if (!textMatches(base, side, i, bi, j, sj, out, budget, true)) return false;
		out.push([bi, sj]); i = bi + 1; j = sj + 1;
	}
	return textMatches(base, side, i, b1, j, s1, out, budget, true);
}

function textEdits(base, side, held = false) {
	const n = base.length, m = side.length, meaningful = [];
	if (!textMatches(base, side, 0, n, 0, m, meaningful, {cells: TEXT_CELLS})) return null;
	const pairs = [];
	let i = 0, j = 0;
	for (let k = 0; k < meaningful.length; k++) {
		const [bi, sj] = meaningful[k], [ni, nj] = meaningful[k + 1] || [n, m];
		if (bi > i && sj > j && textSpace(base[bi - 1]) && base[bi - 1] === side[sj - 1]) pairs.push([bi - 1, sj - 1]);
		pairs.push([bi, sj]); i = bi + 1; j = sj + 1;
		if (i < ni && j < nj && textSpace(base[i]) && base[i] === side[j]) pairs.push([i++, j++]);
	}
	const edits = []; i = 0; j = 0;
	const add = (start, end, from, to) => {
		if (start !== end || from !== to) edits.push({start, end, text: side.slice(from, to).join('')});
	};
	for (const [bi, sj] of [...pairs, [n, m]]) {
		const anchor = held && i < bi && j < sj && envelopeAnchor(base, side, i, bi, j, sj);
		if (anchor) {
			const [start, end, at] = anchor;
			let left = start, from = at, right = end, to = at + 1;
			while (left > i && from > j && base[left - 1] === side[from - 1]) { left--; from--; }
			while (right < bi && to < sj && base[right] === side[to]) { right++; to++; }
			add(i, left, j, from);
			add(start, end, at, at + 1);
			add(right, bi, to, sj);
		} else add(i, bi, j, sj);
		i = bi + 1; j = sj + 1;
	}
	return edits;
}

function textTick(base, a, b) {
	const box = value => {
		const m = /^( {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+\[)([ xX])(\])/.exec(value);
		return m && {at: m[1].length, tick: m[2], body: value.slice(0, m[1].length) + ' ' + value.slice(m[1].length + 1)};
	};
	const c = box(base); if (!c) return null;
	const au = textUnits(a), bu = textUnits(b);
	if (au.length !== 1 || bu.length !== 1) {
		const [one, many] = au.length === 1 ? [a, bu] : bu.length === 1 ? [b, au] : [null, null];
		const x = one === null ? null : box(one);
		if (!x || x.body !== c.body || x.tick === c.tick) return null;
		const at = many.map((unit, i) => unit === base ? i : -1).filter(i => i >= 0);
		if (at.length !== 1) return null;
		return many.map((unit, i) => i === at[0] ? one : unit).join('');
	}
	const x = box(a), y = box(b); if (!x || !y || x.body !== y.body) return null;
	const body = x.body;
	if (body === null) return null;
	const marked = x.tick !== ' ' && y.tick !== ' ' ? [x.tick, y.tick].sort()[0] : x.tick === c.tick ? y.tick : y.tick === c.tick ? x.tick : null;
	const at = box(body).at;
	return marked === null ? null : body.slice(0, at) + marked + body.slice(at + 1);
}

function textDeviceOptions(options) {
	const {oursId, theirsId} = options || {};
	if (![oursId, theirsId].every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) || oursId === theirsId) {
		throw textFault('merge_devices', 'A conflict needs two distinct stable device identifiers');
	}
	return [oursId, theirsId];
}

function orderedEnvelopeObject(base, extra, keys) {
	if (!extra) return base;
	if (!keys) return {...base, ...extra};
	const out = {};
	for (const k of keys) if (Object.hasOwn(base, k)) out[k] = base[k]; else if (Object.hasOwn(extra, k)) out[k] = extra[k];
	for (const [k, v] of Object.entries(base)) if (!Object.hasOwn(out, k)) out[k] = v;
	for (const [k, v] of Object.entries(extra)) if (!Object.hasOwn(out, k)) out[k] = v;
	return out;
}

function textEnvelope(id, variants, extra = null, headerKeys = null) {
	let longest = 2;
	for (const v of variants) for (const run of v.text.match(/`+/g) || []) longest = Math.max(longest, run.length);
	const fence = '`'.repeat(longest + 1);
	const rows = variants.map(v => orderedEnvelopeObject({device: v.device, length: v.text.length}, v.extra, v.keys));
	let out = TEXT_CONFLICT + JSON.stringify(orderedEnvelopeObject({id, variants: rows}, extra, headerKeys)) + ' -->\n\n';
	for (const v of variants) {
		out += '**Version from ' + v.device + '**\n\n' + fence + 'markdown\n' + v.text + (v.text.endsWith('\n') ? '' : '\n') + fence + '\n\n';
	}
	return out + '<!-- /note-conflict:v1 -->\n';
}

function textDeclarations(units) {
	const kept = units.filter(unit => !textEnvelopeAt(unit)).map(unit =>
		textFence(unit.split(/\r\n|\r|\n/, 1)[0].replace(/^\ufeff/, '')) ? '\n' : unit), text = kept.join('');
	const definitions = text.match(/^\ufeff? {0,3}\[(?:\\.|[^\]\\])+\]:[^\r\n]*(?:(?:\r\n|\r|\n)(?![ 	]*(?:\r\n|\r|\n|$))[^\r\n]*)*/gm) || [];
	const continuations = (kept.length === units.length ? kept : textUnits(text)).filter(unit => /^\ufeff? {0,3}\[\^/.test(unit));
	return [...definitions, ...continuations, ...(text.match(/<!--[\s\S]*?(?:-->|$)/g) || [])].join('\0');
}

function textShared(p, q) {
	const [held, rows] = [p, q].map(text => textLines(text).map(textLine).filter(line => !textBlank(line)));
	return held.some(line => rows.some(row => row === line || textGrown(line, row) !== null));
}
function* textGroups(units, a, b, adjacent = false) {
	const changes = [...a.map(e => ({...e, side: 0})), ...b.map(e => ({...e, side: 1}))].sort((x, y) => x.start - y.start || x.end - y.end || x.side - y.side);
	for (let i = 0; i < changes.length;) {
		const group = [changes[i++]], start = group[0].start; let end = group[0].end;
		while (i < changes.length && (changes[i].start < end || group.some(e => {
			const next = changes[i];
			if (adjacent && e.start === e.end && next.start <= e.start && e.start <= next.end) return true;
			if (adjacent && next.start === next.end && e.start <= next.start && next.start <= e.end) return true;
			if (!adjacent && e.side !== next.side && next.start >= e.end && units.slice(e.end, next.start).every(textSpace) && textShared(e.text, next.text)) return true;
			return next.start >= e.end && units.slice(e.start, e.end).every(textSpace) &&
				units.slice(e.end, next.start).every(textSpace) && units.slice(next.start, next.end).every(textSpace);
		}))) {
			group.push(changes[i]); end = Math.max(end, changes[i++].end);
		}
		const before = units.slice(start, end).join('');
		const version = side => {
			let value = '', at = start;
			for (const e of group.filter(e => e.side === side)) { value += units.slice(at, e.start).join('') + e.text; at = e.end; }
			return value + units.slice(at, end).join('');
		};
		yield {start, end, before, av: version(0), bv: version(1), edits: group, units};
	}
}

function textMoves(groups) {
	const blank = value => !value.trim();
	const side = (g, which) => which === 0 ? g.av : g.bv;
	for (const g of groups) {
		if (g.resolved !== undefined || blank(g.before)) continue;
		for (const gone of [0, 1]) {
			const removed = side(g, gone), other = side(g, 1 - gone);
			if (!blank(removed) || blank(other) || other === g.before) continue;
			const otherEdits = (g.edits || []).filter(e => e.side === 1 - gone);
			if (otherEdits.length && otherEdits.every(e => g.units.slice(e.start, e.end).every(textSpace))) {
				let kept = '', at = g.start;
				for (const e of otherEdits) {
					for (let k = at; k < e.start; k++) if (textSpace(g.units[k])) kept += g.units[k];
					kept += e.text; at = e.end;
				}
				for (let k = at; k < g.end; k++) if (textSpace(g.units[k])) kept += g.units[k];
				if (g.end === g.units.length && !removed) kept = kept.replace(/(?:[ \t]*(?:\r\n|\r|\n))+$/, m => m.match(/\r\n|\r|\n/)[0]);
				g.resolved = kept; break;
			}
			const homes = groups.filter(h => h !== g && h.resolved === undefined && blank(h.before) && blank(side(h, 1 - gone)) && side(h, gone).trim() === g.before.trim());
			if (homes.length === 1) {
				const trailing = side(homes[0], gone).match(/\s*$/)[0], edited = other.trim();
				g.resolved = ''; homes[0].resolved = side(homes[0], gone).match(/^\s*/)[0] + edited + trailing; break;
			}
		}
	}
	return groups;
}

function unfoldVersion(version) {
	const blocks = inspectTextConflicts(version.text);
	if (!blocks.length || version.extra || version.keys || blocks.some(b => b.extra || b.keys || b.variants.some(v => v.extra || v.keys))) return [version];
	const seen = new Set(), out = [];
	for (const {device} of blocks.flatMap(b => b.variants)) for (let nth = seen.has(device) ? Infinity : 0; blocks.some(b => b.variants.filter(v => v.device === device)[nth]); nth++) {
		seen.add(device); let text = '', at = 0;
		for (const b of blocks) {
			const own = b.variants.filter(v => v.device === device);
			text += version.text.slice(at, b.start) + (own[nth] || own.at(-1) || b.variants[0]).text; at = b.end;
		}
		out.push(...unfoldVersion({device, text: text + version.text.slice(at)}));
	}
	return out;
}
const textLines = text => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) || [];
const hasEnvelope = text => text.includes(TEXT_CONFLICT) && inspectTextConflicts(text).length > 0;
const envelopeLines = text => textUnits(text).flatMap(unit =>
	textStart(unit.split(/[\r\n]/, 1)[0]) || /^(?: {4}|\t)/.test(unit) ? [unit] : textLines(unit));
function envelopeAnchor(base, side, first, last, from, to) {
	let match = null;
	for (let at = from; at < to; at++) {
		const block = textEnvelopeAt(side[at]);
		for (const variant of block?.variants || []) {
			if (!variant.text.trim()) continue;
			const lines = envelopeLines(variant.text);
			for (let i = base.indexOf(lines[0], first); i >= 0 && i + lines.length <= last; i = base.indexOf(lines[0], i + 1)) {
				if (!lines.every((line, k) => base[i + k] === line)) continue;
				if (match) return null;
				match = [i, i + lines.length, at];
			}
		}
	}
	return match;
}
const textWords = text => text.match(/\s+|\S+/g) || [];
const TEXT_ITEM = /^( {0,3})(?:[-+*]|\d{1,9}[.)])[ \t]+\S/;
const TEXT_ROW = /^ {0,3}\|.*\|[ \t]*(?:\r\n|\r|\n|$)/;
const TEXT_FM_KEY = /^([A-Za-z0-9_.-]+):[ \t]*\S[^\r\n]*(?:\r\n|\r|\n|$)/;
const TEXT_TAGS = /^(tags|aliases):[ \t]*\[([^\[\]\r\n]*)\][ \t]*(\r\n|\r|\n|$)/;
function textCounts(text) {
	const counts = new Map();
	for (const word of text.match(/[\p{L}\p{M}\p{N}_]+/gu) || []) counts.set(word, (counts.get(word) || 0) + 1);
	return counts;
}
function textConserved(before, av, bv, merged) {
	const [b, a, t, m] = [before, av, bv, merged].map(textCounts);
	for (const word of new Set([...b.keys(), ...a.keys(), ...t.keys(), ...m.keys()])) {
		const base = b.get(word) || 0, da = (a.get(word) || 0) - base, dt = (t.get(word) || 0) - base, got = (m.get(word) || 0) - base;
		const both = [da + dt, da, dt];
		if (da * dt > 0 ? got < Math.min(...both) || got > Math.max(...both) : got !== da + dt) return false;
	}
	return true;
}
function textMovedOutside(units, start, end, before, av, bv) {
	const local = new Set(textLines(before).map(textLine).filter(Boolean));
	const changed = new Set([...textLines(av), ...textLines(bv)].map(textLine).filter(Boolean));
	for (let k = 0; k < units.length; k++) {
		if (k >= start && k < end || textSpace(units[k])) continue;
		for (const l of textLines(units[k]).map(textLine)) if (l && !local.has(l) && changed.has(l)) return true;
	}
	return false;
}
function textRefine(before, av, bv, options, level = 'line') {
	if (level === 'line' && (!av.trim() || !bv.trim()) && textUnits(before).length === 1 && textUnits(av.trim() ? av : bv).length === 1) return null;
	const merged = textRefineLevel(before, av, bv, options, level);
	return merged !== null && textConserved(before, av, bv, merged) ? merged : null;
}
function textRefineLevel(before, av, bv, options, level) {
	const split = level === 'line' ? textLines : textWords;
	const units = split(before), oursUnits = split(av), theirsUnits = split(bv);
	const reordered = textPermuted(units, oursUnits, theirsUnits);
	if (reordered !== null) return reordered;
	const a = textEdits(units, oursUnits), b = textEdits(units, theirsUnits);
	if (!a || !b) return null;
	let out = '', pos = 0;
	if (level === 'word') {
		const hasWord = s => /[\p{L}\p{M}\p{N}_]/u.test(s);
		if (units.some(hasWord)) {
			const keptWord = edits => units.some((u, idx) => hasWord(u) && !edits.some(e => e.start <= idx && idx < e.end));
			if (!keptWord(a) || !keptWord(b)) return null;
		}
	}
	for (const g of textGroups(units, a, b, level === 'word')) {
		out += units.slice(pos, g.start).join('');
		if (g.av === g.bv) out += g.av;
		else if (g.av === g.before) out += g.bv;
		else if (g.bv === g.before) out += g.av;
		else {
			const fine = level === 'line' && !textMovedOutside(units, g.start, g.end, g.before, g.av, g.bv) ? textRefineGroup(g, options) : null;
			if (fine === null) return null;
			out += fine;
		}
		pos = g.end;
	}
	return out + units.slice(pos).join('');
}
function textPermuted(units, ours, theirs) {
	const solid = list => list.filter(unit => !textSpace(unit));
	const baseSolid = solid(units), known = new Map(baseSolid.map((unit, k) => [unit, k]));
	if (known.size !== baseSolid.length) return null;
	const reorders = side => { const x = solid(side); return x.length === baseSolid.length && x.every(unit => known.has(unit)) && new Set(x).size === x.length && side.join('') !== units.join(''); };
	const [first, second] = [reorders(ours), reorders(theirs)];
	if (first === second) return null;
	const [moved, changed] = first ? [ours, theirs] : [theirs, ours];
	const edits = textEdits(units, changed);
	if (!edits) return null;
	const replace = new Map(), after = new Map();
	for (const e of edits) {
		const inner = []; for (let i = e.start; i < e.end; i++) if (!textSpace(units[i])) inner.push(i);
		if (!inner.length) {
			if (!e.text.trim()) continue;
			let k = -1; for (let i = e.start - 1; i >= 0; i--) if (!textSpace(units[i])) { k = known.get(units[i]); break; }
			const gap = e.start > 0 && textSpace(units[e.start - 1]);
			after.set(k, [...(after.get(k) || []), {text: e.text, gap, sep: gap ? units[e.start - 1] : ''}]);
		} else if (inner.length === 1) {
			if (!e.text.trim()) replace.set(known.get(units[inner[0]]), units.slice(e.start, e.end).some(textSpace) ? ' ' : '');
			else if (units.slice(e.start, e.end).some(textSpace)) return null;
			else replace.set(known.get(units[inner[0]]), e.text);
		} else return null;
	}
	const out = [], place = (k, from) => {
		const rows = after.get(k) || [];
		return rows.filter(row => row.gap === from);
	};
	out.push(...place(-1, false).map(row => row.text));
	for (let i = 0; i < moved.length; i++) {
		const unit = moved[i];
		if (textSpace(unit)) { out.push(unit); continue; }
		const k = known.get(unit);
		if (replace.get(k) === '' || replace.get(k) === ' ') {
			if (replace.get(k) === ' ') { if (i + 1 < moved.length && textSpace(moved[i + 1])) i++; else if (out.length && textSpace(out.at(-1))) out.pop(); }
		} else out.push(replace.has(k) ? replace.get(k) : unit);
		out.push(...place(k, false).map(row => row.text));
		const gapped = place(k, true);
		if (gapped.length) {
			if (i + 1 < moved.length && textSpace(moved[i + 1])) {
				out.push(moved[++i], ...gapped.map(row => row.text));
			} else {
				for (const row of gapped) out.push(row.sep && row.text.endsWith(row.sep) ? row.sep + row.text.slice(0, -row.sep.length) : row.text);
			}
		}
	}
	return out.join('');
}

function textRefineGroup({before, av, bv}, options) {
	const [first, second] = textDeviceOptions(options), ids = first < second ? [0, 1] : [1, 0];
	const eol = (before + av + bv).includes('\r\n') ? '\r\n' : '\n';
	const added = (side, base) => {
		if (!side.startsWith(base)) return null;
		const rest = side.slice(base.length);
		if (!base || /[\r\n]$/.test(base)) return rest || null;
		const m = /^(?:\r\n|\r|\n)/.exec(rest);
		return m && rest.slice(m[0].length) ? rest.slice(m[0].length) : null;
	};
	const oursAdded = added(av, before), theirsAdded = added(bv, before);
	if (oursAdded !== null && theirsAdded !== null) {
		const ol = textLines(oursAdded), tl = textLines(theirsAdded);
		const bothItems = ol.some(l => TEXT_ITEM.test(l)) && tl.some(l => TEXT_ITEM.test(l)) &&
			ol.every(l => TEXT_ITEM.test(l) || textBlank(l)) && tl.every(l => TEXT_ITEM.test(l) || textBlank(l));
		const isDataRow = l => TEXT_ROW.test(l) && !textTableDelim(textLine(l));
		const bothRows = ol.length > 0 && tl.length > 0 && ol.every(isDataRow) && tl.every(isDataRow);
		const fmKeys = ls => ls.every(l => TEXT_FM_KEY.test(l)) ? ls.map(l => TEXT_FM_KEY.exec(l)[1]) : null;
		const ok = fmKeys(ol), tk = fmKeys(tl);
		const bothFm = ok && tk && new Set([...ok, ...tk]).size === ok.length + tk.length;
		if (bothItems || bothRows || bothFm) {
			const tail = value => value && !/[\r\n]$/.test(value) ? value + eol : value;
			const parts = [tail(oursAdded), tail(theirsAdded)];
			const last = !before || /[\r\n]$/.test(before) ? '' : eol;
			return before + last + parts[ids[0]] + parts[ids[1]];
		}
	}
	const lines = textLines(before);
	if (lines.length === 1) {
		const tags = TEXT_TAGS.exec(before), x = TEXT_TAGS.exec(av), y = TEXT_TAGS.exec(bv);
		if (tags && x && y && x[1] === tags[1] && y[1] === tags[1]) {
			const list = row => row[2].split(',').map(item => item.trim()).filter(Boolean);
			const base = list(tags), ours = list(x), theirs = list(y);
			const kept = base.filter(item => ours.includes(item) && theirs.includes(item));
			const added = [ours, theirs].map(list => list.filter(item => !base.includes(item)));
			const joined = [...new Set([...kept, ...added[ids[0]], ...added[ids[1]]])];
			return tags[1] + ': [' + joined.join(', ') + ']' + tags[3];
		}
	}
	const singleLine = [before, av, bv].every(s => s.trim() && textLines(s).length === 1);
	const baseOrder = textLines(before).map(textLine);
	const keepsLineOrder = s => {
		const shared = textLines(s).map(textLine).filter(l => l && baseOrder.indexOf(l) === baseOrder.lastIndexOf(l) && baseOrder.includes(l));
		return shared.every((l, k) => k === 0 || baseOrder.indexOf(l) > baseOrder.indexOf(shared[k - 1]));
	};
	const singleProse = !singleLine && keepsLineOrder(av) && keepsLineOrder(bv) && [before, av, bv].every(s => {
		if (!s.trim()) return false;
		const ls = textLines(s);
		return ls.every(l => !textBlank(l) && !textStart(textLine(l)) && !/^ {0,3}\|/.test(l));
	});
	return singleLine || singleProse ? textRefineLevel(before, av, bv, options, 'word') : null;
}
function textGrown(x, y) {
	const [short, long] = x.length < y.length ? [x, y] : [y, x], start = short.trimEnd(), rest = long.slice(start.length);
	if (!start || !long.startsWith(start) || textLines(start).length !== 1 || textLines(long.trimEnd()).length !== 1 || /^[\p{L}\p{M}\p{N}_]/u.test(rest) && /[a-z\p{M}\p{N}_]$/iu.test(start) || /\p{N}$/u.test(start) && /^[\p{P}\p{S}]\p{N}/u.test(rest)) return null;
	const item = /^ {0,3}(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|\|)/.exec(start), words = item ? start.slice(item[0].length) : null;
	return !item || (words.match(/[\p{L}\p{M}\p{N}_]+/gu) || []).length > 2 || (words.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) || []).length > 5 ? long : null;
}
function textOneLine(base, ours, theirs, text) {
	const units = textUnits(text), [b, o, t] = [base, ours, theirs].map(side => new Set(textUnits(side))), at = unit => units.indexOf(unit) === units.lastIndexOf(unit);
	const [mine, other] = [[o, t], [t, o]].map(([own, not]) => units.filter(unit => !textSpace(unit) && own.has(unit) && !not.has(unit) && !b.has(unit) && at(unit)));
	for (const one of mine) for (const two of other) {
		const long = textGrown(one, two); if (long === null) continue;
		const k = units.indexOf(long === one ? two : one); if (k < 0 || !units.includes(long)) continue;
		if (textSpace(units[k + 1] ?? 'x')) units.splice(k, 2); else if (k + 1 === units.length && textSpace(units[k - 1] ?? 'x')) units.splice(k - 1, 2); else units.splice(k, 1);
	}
	const joined = units.join('');
	return joined !== text && textConserved(base, ours, theirs, joined) ? joined : text;
}
function textAgreed(before, av, bv, split, held = true) {
	const units = split(before), a = split(av), b = split(bv), edits = textEdits(a, b);
	if (!edits) return null;
	const [places, inA, inB] = [units, a, b].map(list => { const at = new Map(); list.forEach((unit, k) => { if (!textSpace(unit)) at.has(unit) ? at.get(unit).push(k) : at.set(unit, [k]); }); return at; });
	for (const [unit, at] of places) if (at.length > 1 && (inA.get(unit)?.length !== at.length || inB.get(unit)?.length !== at.length)) return null;
	const rowsOf = run => textLines(run.join(split === textWords ? '\n' : '')).map(textLine).filter(line => !textBlank(line));
	const solid = run => run.some(unit => !textSpace(unit)), rows = [];
	let out = '', i = 0, j = 0, low = 0, alike = !held;
	const settle = high => {
		const gap = units.slice(low, high), stood = high > low && new Set(rowsOf(gap)); let at = 0, seen = 0, fresh = 0, added = false;
		const kept = run => {
			if (!solid(run)) return -1;
			for (let k = at; k + run.length <= gap.length; k++) if (run.every((unit, n) => gap[k + n] === unit)) return k;
			return -1;
		};
		const inLine = (line, p, q) => {
			const whole = split !== textWords && [line, p, q].every(text => textLines(text).length === 1) ? textAgreed(line, p, q, textWords, false) : null;
			return whole !== null && (whole === p || whole === q) ? whole : null;
		};
		const beside = (x, y) => {
			const [p, q] = [x, y].map(run => run.filter(unit => !textSpace(unit)).length), [many, few] = p < q ? [y, x] : [x, y], pairs = [];
			const near = gap.slice(at).filter(line => !textSpace(line));
			let from = 0, blank = [];
			const add = (one, two) => { if (one.length || two.length) pairs.push(p < q ? [two, one] : [one, two]); };
			for (const unit of few) {
				if (textSpace(unit)) { blank.push(unit); continue; }
				const next = many.findIndex((other, k) => k >= from && !textSpace(other));
				const first = belongs => many.findIndex((other, k) => k >= from && !textSpace(other) && (p !== q || k === next) && belongs(other));
				let k = first(other => split !== textWords && textGrown(other, unit) !== null || near.some(line => line !== other && line !== unit && inLine(line, other, unit) !== null));
				if (k < 0) k = first(other => near.includes(other) || near.includes(unit));
				if (k < 0) return null;
				add(many.slice(from, k), blank); add([many[k]], [unit]); from = k + 1; blank = [];
			}
			add(many.slice(from), blank);
			return pairs.length > 1 ? pairs : null;
		};
		for (let n = 0; n < rows.length; n++) {
			const [x, y] = rows[n];
			if (x === y) { if (!textSpace(x)) { fresh++; alike = true; } out += x; continue; }
			const px = kept(x), py = kept(y), [take, other, from] = py >= 0 ? [x, y, py] : px >= 0 ? [y, x, px] : solid(x) ? [x, y, -1] : solid(y) ? [y, x, -1] : [x, y, -1];
			if (px >= 0 && py >= 0) return false;
			if (from < 0 && solid(x) && solid(y)) {
				const p = x.join(''), q = y.join(''), next = gap.findIndex((unit, k) => k >= at && !textSpace(unit));
				const whole = next < 0 ? null : inLine(gap[next], p, q);
				if (whole !== null) { out += whole; at = next + 1; seen++; alike = true; continue; }
				const longer = split === textWords ? null : textGrown(p, q);
				if (longer === null) { const pairs = x.length + y.length > 2 ? beside(x, y) : null; if (!pairs) return false; rows.splice(n + 1, 0, ...pairs); continue; }
				added = alike = true; out += longer; continue;
			}
			if (stood && rowsOf(take).some(line => stood.has(line) && !rowsOf(other).includes(line))) return false;
			if (from >= 0) { at = from + other.length; seen += other.filter(unit => !textSpace(unit)).length; } else if (solid(take)) added = true;
			out += from < 0 && !solid(take) ? [x.join(''), y.join('')].sort((p, q) => q.length - p.length || (p < q ? 1 : -1))[0] : take.join('');
		}
		rows.length = 0;
		return !added || gap.filter(unit => !textSpace(unit)).length - seen <= fresh;
	};
	for (const e of [...edits, {start: a.length, end: a.length, text: ''}]) {
		for (; i < e.start; i++, j++) {
			const stands = places.get(a[i]), at = stands?.find(k => k >= low);
			if (at === undefined) { if (stands) return null; rows.push([a[i], a[i]]); continue; }
			if (!settle(at)) return null;
			out += a[i]; low = at + 1;
		}
		const x = a.slice(e.start, e.end), y = []; let size = 0;
		while (size < e.text.length) { size += b[j].length; y.push(b[j++]); }
		i = e.end;
		if (x.length === y.length && x.every((unit, k) => textSpace(unit) ? unit === y[k] : !textSpace(y[k]))) x.forEach((unit, k) => rows.push(unit === y[k] ? [unit, unit] : [[unit], [y[k]]]));
		else if (x.length || y.length) rows.push([x, y]);
	}
	return settle(units.length) && alike ? out : null;
}
function charDiffSplices(before, after) {
  for (const unit of ['char', 'word', 'line']) {
    const edits = diff(before, after, {_unit: unit}).edits;
    if (edits.some(row => row.coarse)) continue;
    let delta = 0;
    const rows = [];
    for (const row of edits) {
      const removed = before.slice(...row.before), inserted = after.slice(...row.after);
      rows.push({pos: row.before[0] + delta, removed, inserted});
      delta += inserted.length - removed.length;
    }
    return rows;
  }
  return null;
}

function stripTrailingFooterEnvelope(doc, parsed, referenceBase) {
  if (!parsed.record) return doc;
  const tail = doc.slice(parsed.record.end);
  if (tail !== '\n' && tail !== '\r\n' && tail !== '\r') return null;
  const before = doc.slice(0, parsed.record.start);
  let refCount = 0, at = referenceBase.length;
  while (at >= tail.length && referenceBase.slice(at - tail.length, at) === tail) { refCount++; at -= tail.length; }
  const want = Math.min(2, refCount);
  for (const count of [want, 1, 0, 2]) {
    const maxStrip = Math.max(0, 2 - count);
    let candidate = before, stripped = 0;
    while (stripped < maxStrip && candidate.endsWith(tail)) {
      candidate = candidate.slice(0, -tail.length); stripped++;
    }
    const prefix = !candidate || /(?:\r\n|\n|\r){2}$/.test(candidate) ? '' : /[\r\n]$/.test(candidate) ? tail : tail + tail;
    let candCount = 0, cAt = candidate.length;
    while (cAt >= tail.length && candidate.slice(cAt - tail.length, cAt) === tail) { candCount++; cAt -= tail.length; }
    if (candidate + prefix === before && (count === 2 ? candCount >= 2 : candCount === count)) return candidate;
  }
  return null;
}

function mergeDerivedComments(base, ours, theirs, options) {
  if (!base.includes('<!-- md-comments:') && !ours.includes('<!-- md-comments:') && !theirs.includes('<!-- md-comments:'))
    return null;
  try {
    const [bParsed, oParsed, tParsed] = [base, ours, theirs].map(parseComments);
    for (const p of [bParsed, oParsed, tParsed]) {
      if (p.reason || p.record && !p.current) return null;
    }
    if (!bParsed.record && !oParsed.record && !tParsed.record) return null;
    let mergedCleanBody, mergedRecordPos = null, fullMergedBody;
    let oBodyForDiff, tBodyForDiff, targetForDiff;
    if (bParsed.record && oParsed.record && tParsed.record) {
      const bBefore = base.slice(0, bParsed.record.start), bAfter = base.slice(bParsed.record.end);
      const oBefore = ours.slice(0, oParsed.record.start), oAfter = ours.slice(oParsed.record.end);
      const tBefore = theirs.slice(0, tParsed.record.start), tAfter = theirs.slice(tParsed.record.end);
      const beforeRes = oBefore === bBefore && tBefore === bBefore
        ? {text: bBefore, clean: true}
        : mergeText(bBefore, oBefore, tBefore, options);
      if (!beforeRes.clean) return null;
      const afterRes = oAfter === bAfter && tAfter === bAfter
        ? {text: bAfter, clean: true}
        : mergeText(bAfter, oAfter, tAfter, options);
      if (!afterRes.clean) return null;
      mergedRecordPos = beforeRes.text.length;
      mergedCleanBody = beforeRes.text + afterRes.text;
      fullMergedBody = mergedCleanBody;
      oBodyForDiff = oParsed.body;
      tBodyForDiff = tParsed.body;
      targetForDiff = fullMergedBody;
    } else if (bParsed.record) {
      const refClean = !oParsed.record ? ours : theirs;
      const bClean = stripTrailingFooterEnvelope(base, bParsed, refClean);
      const oClean = oParsed.record ? stripTrailingFooterEnvelope(ours, oParsed, bClean ?? refClean) : ours;
      const tClean = tParsed.record ? stripTrailingFooterEnvelope(theirs, tParsed, bClean ?? refClean) : theirs;
      if (bClean === null || oClean === null || tClean === null) return null;
      const bodyRes = oClean === bClean && tClean === bClean
        ? {text: bClean, clean: true}
        : mergeText(bClean, oClean, tClean, options);
      if (!bodyRes.clean) return null;
      mergedCleanBody = bodyRes.text;
      const eol = /\r\n|\n|\r/.exec(mergedCleanBody)?.[0] || '\n';
      const prefix = !mergedCleanBody || /(?:\r\n|\n|\r){2}$/.test(mergedCleanBody) ? '' : /[\r\n]$/.test(mergedCleanBody) ? eol : eol + eol;
      fullMergedBody = mergedCleanBody + prefix + eol;
      oBodyForDiff = oClean;
      tBodyForDiff = tClean;
      targetForDiff = mergedCleanBody;
    } else {
      const oClean = stripTrailingFooterEnvelope(ours, oParsed, base);
      const tClean = stripTrailingFooterEnvelope(theirs, tParsed, base);
      if (oClean === null || tClean === null) return null;
      const bodyRes = oClean === base && tClean === base
        ? {text: base, clean: true}
        : mergeText(base, oClean, tClean, options);
      if (!bodyRes.clean) return null;
      mergedCleanBody = bodyRes.text;
      const eol = /\r\n|\n|\r/.exec(mergedCleanBody)?.[0] || '\n';
      const prefix = !mergedCleanBody || /(?:\r\n|\n|\r){2}$/.test(mergedCleanBody) ? '' : /[\r\n]$/.test(mergedCleanBody) ? eol : eol + eol;
      fullMergedBody = mergedCleanBody + prefix + eol;
      oBodyForDiff = oClean;
      tBodyForDiff = tClean;
      targetForDiff = mergedCleanBody;
    }
    const leftSplices = oBodyForDiff === targetForDiff ? [] : charDiffSplices(oBodyForDiff, targetForDiff);
    const rightSplices = tBodyForDiff === targetForDiff ? [] : charDiffSplices(tBodyForDiff, targetForDiff);
    if (!leftSplices || !rightSplices) return null;
    const baseThreads = bParsed.record ? commentThreads(base, bParsed) : [];
    const oursThreads = oParsed.record ? commentThreads(ours, oParsed) : [];
    const theirsThreads = tParsed.record ? commentThreads(theirs, tParsed) : [];
    const mergedThreads = mergeCommentThreads(baseThreads, oursThreads, theirsThreads, {
      leftSplices,
      rightSplices,
      mergedBody: fullMergedBody,
      mergeMessage: mergeEditedCommentMessage,
    });
    if (!mergedThreads) return null;
    const finalized = finalizeMergedComments(mergedCleanBody, mergedRecordPos, mergedThreads);
    if (!finalized) return null;
    return {text: finalized.text, clean: true, conflicts: []};
  } catch (_) { return null; }
}

function parseYamlFields(text) {
	const {opening, closing} = frontMatterFrame(text);
	if (!closing || opening.start !== 0) return null;
	const lines = [];
	for (let at = opening.next; at < closing.start;) {
		const line = frontMatterLine(text, at); lines.push(line); at = line.next;
	}
	const fields = new Map(), order = [];
	let prefix = '', multiline = false;
	for (let i = 0; i < lines.length;) {
		if (/^ *(?:#.*)?$/.test(lines[i].text) && !order.length) { prefix += text.slice(lines[i].start, lines[i].next); i++; continue; }
		const m = /^(?:"((?:\\.|[^"\\])*)"|'((?:''|[^'])*)'|([^ \t#:\[\]{}&*!|>%@`'"?,\r\n][^:\r\n\t]*)):(?:[ \t]|$)/.exec(lines[i].text);
		if (!m) return null;
		const key = m[1] ?? m[2]?.replace(/''/g, "'") ?? m[3].trimEnd();
		if (!key || fields.has(key)) return null;
		let end = i + 1;
		while (end < lines.length && (/^ *(?:#.*)?$/.test(lines[end].text) || /^[ \t]/.test(lines[end].text) || /^ *-(?:[ \t]|$)/.test(lines[end].text))) end++;
		if (end > i + 1) multiline = true;
		let raw = text.slice(lines[i].start, lines[end - 1].next);
		if (!raw.endsWith('\n')) raw += '\n';
		fields.set(key, raw); order.push(key); i = end;
	}
	if (!order.length) return null;
	return {open: text.slice(0, opening.next), close: text.slice(closing.start, closing.next), raw: text.slice(0, closing.next), prefix, fields, order, multiline, body: text.slice(closing.next)};
}
function mergeYamlFrontMatter(base, ours, theirs, options) {
	const bf = parseYamlFields(base), of = parseYamlFields(ours), tf = parseYamlFields(theirs);
	if (!bf && Boolean(of) !== Boolean(tf)) {
		const added = of || tf, plain = of ? theirs : ours;
		if (plain.trimStart().startsWith('---')) return null;
		const pad = !base.startsWith('\n') ? (/^\n+/.exec(added.body)?.[0] || '') : '';
		const bodyRes = mergeCore(base, of ? added.body.slice(pad.length) : ours, tf ? added.body.slice(pad.length) : theirs, options);
		let fmText = (added.raw.endsWith('\n') ? added.raw : added.raw + '\n') + pad;
		if (!bodyRes.clean && bodyRes.text.startsWith(TEXT_CONFLICT) && !fmText.endsWith('---\n') && !fmText.endsWith('\n\n')) fmText += '\n';
		const conflicts = bodyRes.conflicts.map(c => c.advisory ? c : {...c, start: c.start + fmText.length, end: c.end + fmText.length});
		return {text: fmText + bodyRes.text, clean: bodyRes.clean, conflicts};
	}
	if (!bf || !of || !tf) return null;
	const isReordered = side => {
		const s = side.order.filter(k => bf.fields.has(k)), b = bf.order.filter(k => side.fields.has(k));
		return s.some((k, i) => k !== b[i]);
	};
	const oReord = isReordered(of), tReord = isReordered(tf);
	if (!oReord && !tReord && !bf.multiline && !of.multiline && !tf.multiline) return null;
	const [oursId, theirsId] = textDeviceOptions(options);
	const [first, second] = oReord && !tReord ? [of, tf] : tReord && !oReord ? [tf, of] : oursId < theirsId ? [of, tf] : [tf, of];
	const order = [...first.order, ...second.order.filter(k => !first.fields.has(k))];
	const rows = []; let fmConflict = of.prefix !== bf.prefix && tf.prefix !== bf.prefix && of.prefix !== tf.prefix;
	for (const k of order) {
		const bVal = bf.fields.get(k), oVal = of.fields.get(k), tVal = tf.fields.get(k);
		if (oVal === tVal) { if (oVal !== undefined) rows.push(oVal); }
		else if (oVal === bVal) { if (tVal !== undefined) rows.push(tVal); }
		else if (tVal === bVal) { if (oVal !== undefined) rows.push(oVal); }
		else {
			const fine = bVal !== undefined ? textRefine(bVal, oVal ?? '', tVal ?? '', options) : null;
			if (fine !== null) rows.push(fine.endsWith('\n') ? fine : fine + '\n');
			else { fmConflict = true; break; }
		}
	}
	const bodyRes = mergeCore(bf.body, of.body, tf.body, options);
	if (!fmConflict) {
		const close = of.close !== bf.close ? of.close : tf.close;
		let fmText = bf.open + (of.prefix !== bf.prefix ? of.prefix : tf.prefix) + rows.join('') + (close.endsWith('\n') || !bodyRes.text ? close : close + '\n');
		if (!bodyRes.clean && bodyRes.text.startsWith(TEXT_CONFLICT) && !fmText.endsWith('---\n')) fmText += '\n';
		const conflicts = bodyRes.conflicts.map(c => c.advisory ? c : {...c, start: c.start + fmText.length, end: c.end + fmText.length});
		return {text: fmText + bodyRes.text, clean: bodyRes.clean, conflicts};
	}
	const fmRes = mergeCore(null, of.raw, tf.raw, options);
	const headConflicts = fmRes.conflicts.map(c => c.advisory ? c : {...c, kind: 'text', base: bf.raw});
	const tailText = bodyRes.text.startsWith('\n') || !bodyRes.text ? bodyRes.text : '\n' + bodyRes.text;
	const shift = fmRes.text.length + (tailText.length - bodyRes.text.length);
	const tailConflicts = bodyRes.conflicts.map(c => c.advisory ? c : {...c, start: c.start + shift, end: c.end + shift});
	return {text: fmRes.text + tailText, clean: false, conflicts: [...headConflicts, ...tailConflicts]};
}
function detectEol(text) {
	const crlf = /\r\n/.test(text), lf = /(?<!\r)\n/.test(text), cr = /\r(?!\n)/.test(text);
	return Number(crlf) + Number(lf) + Number(cr) === 1 ? (crlf ? '\r\n' : lf ? '\n' : '\r') : null;
}
function applyFormatting(res, wantBom, targetEol) {
	let text = res.text;
	if (targetEol && targetEol !== '\n') {
		const blocks = text.includes(TEXT_CONFLICT) ? inspectTextConflicts(text) : [];
		if (!blocks.length) text = text.replace(/\n/g, targetEol);
		else {
			let out = '', at = 0;
			for (const block of blocks) {
				out += text.slice(at, block.start).replace(/\n/g, targetEol);
				out += mapTextConflictVariants(block.block, v => v.replace(/\n/g, targetEol));
				at = block.end;
			}
			text = out + text.slice(at).replace(/\n/g, targetEol);
		}
	}
	if (wantBom && !text.startsWith(TEXT_CONFLICT)) text = '\ufeff' + text;
	const blocks = res.conflicts.some(c => !c.advisory) ? inspectTextConflicts(text) : [];
	let idx = 0;
	const conflicts = res.conflicts.map(c => {
		if (c.advisory) return c;
		const b = blocks[idx++];
		return b ? {...c, variants: b.variants, start: b.start, end: b.end, block: b.block, ...(b.extra ? {extra: b.extra} : {}), ...(b.keys ? {keys: b.keys} : {})} : c;
	});
	return {text, clean: conflicts.length === 0 && !text.includes(TEXT_CONFLICT), conflicts};
}
const PICTURE_LINE = /^\[(image-[0-9a-f]{64}(?:-[0-9a-f]{12})?)\]: data:[^\r\n]*$/;
function textPictures(text) {
	const units = textUnits(text), rows = []; let at = units.length;
	while (at) {
		const lines = textLines(units[at - 1]).map(textLine);
		if (lines.some(line => !textBlank(line) && !PICTURE_LINE.test(line))) break;
		at--; rows.unshift(...lines.filter(line => !textBlank(line)));
	}
	return {words: units.slice(0, at).join('').replace(/[\r\n]+$/, ''), pictures: new Map(rows.map(line => [PICTURE_LINE.exec(line)[1], line])), rows};
}
function mergePictures(base, ours, theirs, options) {
	if (![base, ours, theirs].some(text => /^\[image-/m.test(text)) || [base, ours, theirs].some(text => text.includes(TEXT_CONFLICT))) return null;
	const [b, o, t] = [base, ours, theirs].map(textPictures), lines = new Map();
	if ([b, o, t].some(side => /^\[image-[0-9a-f]{64}(?:-[0-9a-f]{12})?\]:/m.test(side.words))) return null;
	if (b.rows.join('\n') === o.rows.join('\n') && b.rows.join('\n') === t.rows.join('\n')) return null;
	for (const side of [b, o, t]) {
		if (side.pictures.size !== side.rows.length) return null;
		for (const [label, line] of side.pictures) if (lines.has(label) && lines.get(label) !== line) return null; else lines.set(label, line);
	}
	const eol = base.includes('\r\n') || ours.includes('\r\n') ? '\r\n' : '\n', words = side => side.words && side.words + eol;
	const res = words(o) === words(t) ? {text: words(o), clean: true, conflicts: []} : mergeCore(words(b), words(o), words(t), options);
	const kept = label => o.pictures.has(label) && t.pictures.has(label) || !b.pictures.has(label) || res.text.includes('[' + label + ']');
	const added = [...lines.keys()].filter(label => !b.pictures.has(label)).sort(), tail = [...b.pictures.keys(), ...added].filter(kept).map(label => lines.get(label));
	if (!tail.length) return res;
	return {...res, text: [...(res.text ? [res.text.replace(/[\r\n]+$/, '')] : []), ...tail].join(eol + eol) + eol};
}
function joinedWordRecords(sides) {
	const at = sides.map(text => wordRecordAt(text, '\n')); if (at.some(place => place < 0)) return null;
	if (new Set(sides.map((text, i) => text.slice(at[i]))).size < 3) return null;
	let b, o, t;
	try {
		[b, o, t] = sides.map((text, i) => {
			const tail = text.slice(at[i]), from = 1 + WORD_PACKED_OPEN.length, end = tail.indexOf('\n', from);
			return tail.startsWith('\n' + WORD_PACKED_OPEN) ? '\n' + WORD_SIDECAR_OPEN + recordText(tail.slice(from, end)) + tail.slice(end) : tail;
		});
	} catch { return null; }
	if ( b.length !== o.length || b.length !== t.length) return null;
	let joined = '', from = 0;
	for (let i = 0; i < b.length; i++) if (b[i] !== o[i] || b[i] !== t[i]) {
		if (o[i] !== t[i] && o[i] !== b[i] && t[i] !== b[i] || ![b[i], o[i], t[i]].includes(WORD_BLANK)) return null;
		joined += b.slice(from, i) + (o[i] === b[i] ? t[i] : o[i]); from = i + 1;
	}
	joined += b.slice(from);
	return sides.map((text, i) => {
		const row = {pos: at[i], removed: text.slice(at[i]), inserted: joined}, moved = row.removed === joined ? [] : commentSplices(text, [row]);
		return moved.reduce((now, one) => now.slice(0, one.pos) + one.inserted + now.slice(one.pos + one.removed.length), text.slice(0, at[i]) + joined);
	});
}
export function mergeText(base, ours, theirs, options = {}) {
	canonicalNote(ours); canonicalNote(theirs); if (base !== null) canonicalNote(base);
	if (ours === theirs) return mergeCore(base, ours, theirs, options);
	if (willMergeConflict(base, ours, theirs) || base === ours || base === theirs) return mergeCore(base, ours, theirs, options);
	const recorded = base === null ? null : joinedWordRecords([base, ours, theirs]);
	if (recorded) return mergeText(...recorded, options);
	if (base !== null) {
		const commented = mergeDerivedComments(base, ours, theirs, options);
		if (commented) return commented;
	}
	const settled = [base, ours, theirs].map(s => s === null ? null : settleWritten(s));
	if (settled.some((s, i) => s !== [base, ours, theirs][i])) {
		const res = mergeText(...settled, options), devices = c => c.variants.map(v => v.device).join(' ');
		const before = new Set(settled[0] === null ? [] : inspectTextConflicts(settled[0]).map(devices)), shown = res.conflicts.filter(c => !c.advisory);
		const again = inspectTextConflicts(res.text).filter(c => before.has(devices(c)) && !shown.some(s => s.block === c.block) && ![base, ours, theirs].some(s => s?.includes(c.block)));
		return again.length ? {...res, conflicts: [...shown, ...again.map(c => ({...c, base: null}))].sort((x, y) => x.start - y.start)} : res;
	}
	const bom = s => s.startsWith('\ufeff'), unbom = s => bom(s) ? s.slice(1) : s;
	const bBom = base !== null && bom(base), oBom = bom(ours), tBom = bom(theirs);
	const wantBom = oBom === tBom ? oBom : base === null ? true : !bBom;
	let b0 = base === null ? null : unbom(base), o0 = unbom(ours), t0 = unbom(theirs), targetEol = null;
	const hasCr = o0.includes('\r') || t0.includes('\r') || Boolean(b0?.includes('\r'));
	const bEol = b0 !== null ? detectEol(b0) : null, oEol = detectEol(o0), tEol = detectEol(t0);
	const uniformSame = hasCr && (b0 !== null ? bEol && oEol === bEol && tEol === bEol : oEol && oEol === tEol);
	if (hasCr && !uniformSame) {
		targetEol = oEol && tEol && oEol !== tEol
			? (b0 !== null && bEol ? (oEol !== bEol ? oEol : tEol !== bEol ? tEol : '\n') : '\n')
			: (oEol || tEol || bEol || '\n');
		const toLf = s => {
			const blocks = s.includes(TEXT_CONFLICT) ? inspectTextConflicts(s) : [];
			if (!blocks.length) return s.replace(/\r\n|\r/g, '\n');
			let out = '', at = 0;
			for (const b of blocks) { out += s.slice(at, b.start).replace(/\r\n|\r/g, '\n') + b.block; at = b.end; }
			return out + s.slice(at).replace(/\r\n|\r/g, '\n');
		};
		b0 = b0 === null ? null : toLf(b0); o0 = toLf(o0); t0 = toLf(t0);
	}
	const nl = uniformSame ? oEol : '\n';
	const endsNl = s => s.endsWith(nl), singleNl = s => endsNl(s) && !s.endsWith(nl + nl) && !s.endsWith('<!-- /note-conflict:v1 -->\n');
	let stripTrailing = false;
	if (b0 !== null && o0 !== t0 && o0 !== b0 && t0 !== b0 && b0.length && o0.length && t0.length) {
		const bEnd = endsNl(b0), oEnd = endsNl(o0), tEnd = endsNl(t0);
		if (oEnd !== tEnd) {
			if (!bEnd && (oEnd ? singleNl(o0) : singleNl(t0))) {
				b0 += nl; if (!oEnd) o0 += nl; if (!tEnd) t0 += nl;
			} else if (singleNl(b0) && (oEnd ? singleNl(o0) : singleNl(t0))) {
				if (!oEnd) o0 += nl; if (!tEnd) t0 += nl; stripTrailing = true;
			}
		}
	}
	let res = b0 !== null && mergePictures(b0, o0, t0, options) || mergeCore(b0, o0, t0, options);
	if (stripTrailing && res.clean && res.text.endsWith(nl) && !res.text.endsWith(nl + nl)) res = {...res, text: res.text.slice(0, -nl.length)};
	if ((targetEol && targetEol !== '\n') || wantBom) res = applyFormatting(res, wantBom, targetEol);
	if (hasCr && !uniformSame && res.text.includes(TEXT_CONFLICT)) res = refreshConflicts(res, restoreWholeCopies(res.text, options, unbom(ours), unbom(theirs)));
	return res;
}
function refreshConflicts(res, text) {
	const blocks = res.conflicts.some(c => !c.advisory) ? inspectTextConflicts(text) : [];
	let idx = 0;
	const conflicts = res.conflicts.map(c => {
		if (c.advisory) return c;
		const b = blocks[idx++];
		return b ? {...c, variants: b.variants, start: b.start, end: b.end, block: b.block, ...(b.extra ? {extra: b.extra} : {}), ...(b.keys ? {keys: b.keys} : {})} : c;
	});
	return {text, clean: conflicts.length === 0 && !text.includes(TEXT_CONFLICT), conflicts};
}
function restoreWholeCopies(text, options, oursText, theirsText) {
	let ids; try { ids = textDeviceOptions(options); } catch { return text; }
	const lf = value => value.replace(/\r\n|\r/g, '\n'), side = new Map([[ids[0], oursText], [ids[1], theirsText]]);
	let out = '', at = 0;
	for (const block of inspectTextConflicts(text)) {
		out += text.slice(at, block.start) + mapTextConflictVariants(block.block, (value, device) => {
			const copy = side.get(device);
			return copy !== undefined && lf(value) === lf(copy) ? copy : value;
		});
		at = block.end;
	}
	return out + text.slice(at);
}
function mergeCore(base, ours, theirs, options = {}) {
	const unchanged = value => ({text: value, clean: !value.includes(TEXT_CONFLICT), conflicts: value.includes(TEXT_CONFLICT) ? [{kind: 'existing-conflict', advisory: true}] : []});
	if (ours === theirs) return unchanged(ours);
	const willConflict = willMergeConflict(base, ours, theirs);
	if (!willConflict && base === ours) return unchanged(theirs);
	if (!willConflict && base === theirs) return unchanged(ours);
	if (!willConflict && base !== null) {
		const commented = mergeDerivedComments(base, ours, theirs, options);
		if (commented) return commented;
	}
	if (!willConflict && base !== null) {
		const yaml = mergeYamlFrontMatter(base, ours, theirs, options);
		if (yaml) return yaml;
	}
	const conflicts = []; let text = '', a, b, askedBefore;
	const origin = block => {
		const meta = v => JSON.stringify([v.device, v.extra || null, v.keys || null]);
		const from = (askedBefore ??= base === null ? [] : inspectTextConflicts(base)).filter(old => old.variants.length === block.variants.length &&
			old.variants.every((v, i) => meta(v) === meta(block.variants[i])) && old.variants.some((v, i) => v.text === block.variants[i].text));
		return from.length === 1 ? from[0] : null;
	};
	const conflict = (before, a, b, kind) => {
		const ab = inspectTextConflicts(a), bb = inspectTextConflicts(b);
		const au = textUnits(a), bu = textUnits(b); let first = 0, last = 0;
		while (first < Math.min(au.length, bu.length) && au[first] === bu[first]) first++;
		while (last < Math.min(au.length, bu.length) - first && au[au.length - 1 - last] === bu[bu.length - 1 - last]) last++;
		if ((ab.length || bb.length) && (first || last)) {
			const prefix = au.slice(0, first).join(''), suffix = last ? au.slice(-last).join('') : '';
			text += prefix;
			const inner = before && before.length >= prefix.length + suffix.length && before.startsWith(prefix) && before.endsWith(suffix) ? before.slice(prefix.length, before.length - suffix.length) : null;
			conflict(inner, au.slice(first, last ? -last : undefined).join(''), bu.slice(first, last ? -last : undefined).join(''), kind);
			text += suffix; return;
		}
		const origins = new Map([...ab, ...bb].map(x => [x, origin(x)]));
		const overlaps = (x, y) => origins.get(x) && origins.get(x) === origins.get(y) || x.variants.some(v => y.variants.some(w => v.device === w.device && v.text === w.text));
		const anchor = ab.map(x => ({x, matches: bb.filter(y => overlaps(x, y))})).find(({x, matches}) =>
			matches.length === 1 && ab.filter(y => overlaps(y, matches[0])).length === 1 &&
			(x.start || matches[0].start || x.end < a.length || matches[0].end < b.length));
		if (anchor) {
			const {x, matches: [y]} = anchor, old = origins.get(x) === origins.get(y) && origins.get(x) || null;
			const at = old && before ? before.indexOf(old.block) : -1, was = at < 0 ? [null, old?.block ?? null, null] : [before.slice(0, at), old.block, before.slice(at + old.block.length)];
			for (const [i, [av, bv]] of [[a.slice(0, x.start), b.slice(0, y.start)], [x.block, y.block], [a.slice(x.end), b.slice(y.end)]].entries()) {
				if (av === bv || bv === was[i]) text += av; else if (av === was[i]) text += bv; else conflict(was[i], av, bv, kind);
			}
			return;
		}
		const ids = textDeviceOptions(options), candidates = [{device: ids[0], text: a}, {device: ids[1], text: b}];
		const envelopes = candidates.map(v => {
			const block = textEnvelopeAt(v.text);
			return block && block.end === v.text.length ? block : null;
		});
		const sameMeta = (x, y) => JSON.stringify([x?.extra || null, x?.keys || null]) === JSON.stringify([y?.extra || null, y?.keys || null]);
		const beforeBlock = before ? textEnvelopeAt(before) : null, priorBlock = beforeBlock && beforeBlock.end === before.length ? beforeBlock : null;
		const present = envelopes.filter(Boolean);
		let blockMeta = null;
		if (present.length === 1) blockMeta = present[0];
		else if (present.length === 2) {
			if (sameMeta(present[0], present[1])) blockMeta = present[0];
			else if (!present[0].extra && !priorBlock?.extra) blockMeta = present[1];
			else if (!present[1].extra && !priorBlock?.extra) blockMeta = present[0];
			else throw textFault('conflict', 'Competing unknown conflict metadata');
		}
		const same = present.length === 2 && origin(present[0]) === origin(present[1]) ? origin(present[0]) : null;
		const held = same ? same.variants.flatMap((v, i) => {
			const [o, t] = present.map(block => block.variants[i]);
			if (o.text === t.text || t.text === v.text) return [o];
			if (o.text === v.text) return [t];
			const joined = mergeText(v.text, o.text, t.text, options);
			return joined.clean ? [{...v, text: joined.text}] : [o, t];
		}) : envelopes.flatMap(block => block?.variants || []);
		for (const v of held) {
			if (held.some(w => w !== v && w.text === v.text && !sameMeta(v, w))) {
				throw textFault('conflict', 'Competing unknown conflict variant metadata');
			}
		}
		const flat = held.flatMap(unfoldVersion), raw = candidates.filter((v, i) => !envelopes[i]).flatMap(unfoldVersion);
		const variants = [...[...flat, ...raw.filter(v => !flat.some(w => w.text === v.text))].reduce((kept, v) => {
			if (!kept.has(v.text) || kept.get(v.text).device < v.device) kept.set(v.text, v);
			return kept;
		}, new Map()).values()].sort((x, y) => x.device < y.device ? -1 : x.device > y.device ? 1 : x.text < y.text ? -1 : x.text > y.text ? 1 : 0);
		if (variants.length === 1) {
			if (blockMeta?.extra || variants[0].extra) throw textFault('conflict', 'Unknown conflict metadata cannot collapse');
			text += variants[0].text; return;
		}
		if (text && !/[\r\n]$/.test(text)) text += '\n\n';
		const keptId = new Set(envelopes.filter(Boolean).map(block => block.id));
		const start = text.length, block = textEnvelope(keptId.size === 1 ? [...keptId][0] : String(conflicts.length), variants, blockMeta?.extra || null, blockMeta?.keys || null);
		conflicts.push({kind, base: before, variants, start, end: start + block.length, block, ...(blockMeta?.extra ? {extra: blockMeta.extra} : {}), ...(blockMeta?.keys ? {keys: blockMeta.keys} : {})});
		text += block;
	};
	const [rawUnits, rawOursUnits, rawTheirsUnits] = base === null ? [] : [base, ours, theirs].map(textUnits);
	const declared = base !== null && textDeclarations(rawUnits);
	if (base === null) conflict(null, ours, theirs, 'no-ancestor');
	else if (willConflict) conflict(base, ours, theirs, 'will');
	else if (textDeclarations(rawOursUnits) !== declared || textDeclarations(rawTheirsUnits) !== declared) conflict(base, ours, theirs, 'document-bindings');
	else {
		const eol = (base + ours + theirs).includes('\r\n') ? '\r\n' : '\n';
		const padEof = base.length > 0 && ours.length > 0 && theirs.length > 0 &&
			![base, ours, theirs].some(s => s.includes(TEXT_CONFLICT)) &&
			![base, ours, theirs].every(s => /[\r\n]$/.test(s));
		const pb = padEof && !/[\r\n]$/.test(base), po = padEof && !/[\r\n]$/.test(ours), pt = padEof && !/[\r\n]$/.test(theirs);
		const wantEofEol = !padEof || (po === pt ? !po : po === pb ? !pt : !po);
		const [bText, oText, tText] = [pb ? base + eol : base, po ? ours + eol : ours, pt ? theirs + eol : theirs];
		const [units, oursUnits, theirsUnits] = padEof ? [bText, oText, tText].map(textUnits) : [rawUnits, rawOursUnits, rawTheirsUnits];
		const stripPad = (val, padded) => padded && val.endsWith(eol) ? val.slice(0, -eol.length) : val;
		const reordered = textPermuted(units, oursUnits, theirsUnits);
		const agreed = [base, ours, theirs].some(hasEnvelope) ? null : textAgreed(bText, oText, tText, textUnits) ?? textAgreed(bText, oText, tText, textLines);
		const whole = agreed ?? (reordered !== null && textConserved(bText, oText, tText, reordered) ? reordered : null);
		if (whole !== null) {
			text += wantEofEol ? whole : whole.replace(/(?:\r\n|\r|\n)$/, '');
		} else if (!(a = textEdits(units, oursUnits)) || !(b = textEdits(units, theirsUnits))) conflict(base, ours, theirs, 'ambiguous-alignment-or-budget');
		else {
			let pos = 0, eofConflict = false;

			for (const {start, end, before, av, bv, resolved} of textMoves([...textGroups(units, a, b)])) {
				text += units.slice(pos, start).join('');
				if (resolved !== undefined) text += resolved;
				else if (av === bv) text += av;
				else if (av === before) text += bv;
				else if (bv === before) text += av;
				else {
					const held = [before, av, bv].some(hasEnvelope);
					const tick = end === start + 1 ? textTick(before, av, bv) : null;
					const fine = !held && tick === null && !textMovedOutside(units, start, end, before, av, bv)
						? textAgreed(before, av, bv, textUnits) ?? textAgreed(before, av, bv, textLines) ?? textRefine(before, av, bv, options)
							?? textAgreed(before, av, bv, textUnits, false) ?? textAgreed(before, av, bv, textLines, false) : null;
					if (tick !== null) text += tick;
					else if (fine !== null) text += fine;
					else {
						const split = held ? envelopeLines : textLines;
						const [uL, aL, bL] = [before, av, bv].map(split);
						const ea = uL.length ? textEdits(uL, aL, held) : null, eb = ea ? textEdits(uL, bL, held) : null;
						const rawSub = ea && eb ? textMoves([...textGroups(uL, ea, eb, held)]) : null;
						const opaqueSpans = lines => {
							const spans = []; let i = 0;
							for (const u of textUnits(lines.join(''))) {
								const len = textLines(u).length, first = textLine(lines[i] || '').replace(/^\ufeff/, '');
								if (textFence(first) || /^ {0,3}(?:<!--|<(?:script|style|pre|textarea)(?:\s|>))/i.test(first)) spans.push([i, i + len]);
								i += len;
							}
							return spans;
						};
						const settleSub = lg => {
							if (lg.resolved !== undefined) return lg.resolved;
							if (lg.av === lg.bv) return lg.av;
							if (lg.av === lg.before) return lg.bv;
							if (lg.bv === lg.before) return lg.av;
							if (held && [lg.before, lg.av, lg.bv].some(hasEnvelope)) return null;
							const ltick = lg.end === lg.start + 1 ? textTick(lg.before, lg.av, lg.bv) : null;
							if (ltick !== null) return ltick;
							if (textMovedOutside(units, start, end, lg.before, lg.av, lg.bv) || textMovedOutside(uL, lg.start, lg.end, lg.before, lg.av, lg.bv)) return null;
							const agreedSub = textAgreed(lg.before, lg.av, lg.bv, textLines);
							if (agreedSub !== null) return agreedSub;
							const rawFine = textRefineGroup(lg, options);
							return rawFine !== null && textConserved(lg.before, lg.av, lg.bv, rawFine) ? rawFine : textAgreed(lg.before, lg.av, lg.bv, textLines, false);
						};
						let canSplit = rawSub && !((!av.trim() || !bv.trim()) && textUnits(before).length === 1 && textUnits(av.trim() ? av : bv).length === 1) && (rawSub.length > 1 || rawSub[0]?.start > 0 || rawSub[0]?.end < uL.length);
						let sub = rawSub;
						if (canSplit && held) sub = rawSub.map(lg => ({...lg, cleanVal: settleSub(lg)}));
						else if (canSplit) {
							const uSpans = opaqueSpans(uL);
							const mergedSub = [];
							for (let si = 0; si < sub.length; si++) {
								const lg = sub[si], cleanVal = settleSub(lg);
								if (cleanVal !== null) { mergedSub.push({...lg, cleanVal}); continue; }
								const hit = uSpans.find(([s0, s1]) => lg.start < s1 && lg.end > s0 || lg.start === lg.end && s0 < lg.start && lg.start < s1);
								if (!hit) {
									if (opaqueSpans(textLines(lg.av)).length || opaqueSpans(textLines(lg.bv)).length) {
										const closed = txt => inspectTextConflicts(textEnvelope('0', [{device: 'a', text: txt}, {device: 'b', text: ''}]) + 'x\n').length === 1;
										if (!closed(lg.av) || !closed(lg.bv)) { canSplit = false; break; }
									}
									mergedSub.push({...lg, cleanVal: null}); continue;
								}
								const inside = [lg]; let s0 = lg.start, s1 = lg.end, size;
								do {
									size = s1 - s0;
									for (const [u0, u1] of uSpans) if (u0 < s1 && u1 > s0) { s0 = Math.min(s0, u0); s1 = Math.max(s1, u1); }
									while (mergedSub.length && mergedSub[mergedSub.length - 1].end > s0) { inside.unshift(mergedSub.pop()); s0 = Math.min(s0, inside[0].start); }
									while (si + 1 < sub.length && sub[si + 1].start < s1) { inside.push(sub[++si]); s1 = Math.max(s1, sub[si].end); }
								} while (s1 - s0 > size);
								if (s0 === 0 && s1 === uL.length) { canSplit = false; break; }
								const [av, bv] = ['av', 'bv'].map(side => { let at = s0; return inside.map(part => { const kept = uL.slice(at, part.start).join(''); at = part.end; return kept + part[side]; }).join('') + uL.slice(at, s1).join(''); });
								mergedSub.push({start: s0, end: s1, before: uL.slice(s0, s1).join(''), av, bv, cleanVal: null});
							}
							sub = mergedSub;
						}
						if (canSplit) {
							let lpos = 0;
							for (const lg of sub) {
								text += uL.slice(lpos, lg.start).join('');
								if (lg.cleanVal !== null) text += lg.cleanVal;
								else if (end === units.length && lg.end === uL.length) {
									eofConflict = true;
									conflict(stripPad(lg.before, pb), stripPad(lg.av, po), stripPad(lg.bv, pt), 'text');
								} else conflict(lg.before, lg.av, lg.bv, 'text');
								lpos = lg.end;
							}
							text += uL.slice(lpos).join('');
						} else if (end === units.length) {
							eofConflict = true;
							conflict(stripPad(before, pb), stripPad(av, po), stripPad(bv, pt), 'text');
						} else conflict(before, av, bv, 'text');
					}
				}
				pos = end;
			}
			text += units.slice(pos).join('');
			if (!eofConflict && !wantEofEol && !text.endsWith('<!-- /note-conflict:v1 -->\n')) {
				text = text.replace(/(?:\r\n|\r|\n)$/, '');
			}
			const hidden = () => { const shown = new Set(inspectTextConflicts(text).map(c => c.start)); return conflicts.some(c => !shown.has(c.start)); };
			if (conflicts.length && hidden()) {
				const all = [rawUnits, rawOursUnits, rawTheirsUnits], least = Math.min(...all.map(u => u.length)); let first = 0, last = 0;
				while (first < least && all.every(u => u[first] === rawUnits[first])) first++;
				while (last < least - first && all.every(u => u.at(-1 - last) === rawUnits.at(-1 - last))) last++;
				for (const [from, to] of [[first, last], [0, 0]]) {
					conflicts.length = 0; text = rawUnits.slice(0, from).join('');
					conflict(...all.map(u => u.slice(from, u.length - to).join('')), 'text');
					text += to ? rawUnits.slice(-to).join('') : '';
					if (!hidden()) break;
				}
			}
		}
	}
	if (base !== null && !conflicts.length && !text.includes(TEXT_CONFLICT)) text = textOneLine(base, ours, theirs, text);
	return {text, clean: conflicts.length === 0 && !text.includes(TEXT_CONFLICT), conflicts};
}

export function resolveTextConflict(text, conflict, device) {
	canonicalNote(text);
	if (!conflict || !Number.isInteger(conflict.start) || !Number.isInteger(conflict.end) || conflict.start < 0 || conflict.end < conflict.start || text.slice(conflict.start, conflict.end) !== conflict.block) {
		throw textFault('merge_stale', 'The inspected conflict changed');
	}
	const matches = Number.isInteger(device) ? [conflict.variants?.[device]].filter(Boolean) : conflict.variants?.filter(v => v.device === device) || [];
	const version = matches.length === 1 ? matches[0] : null;
	if (!version) throw textFault('merge_choice', 'Choose one inspected version');
	canonicalNote(version.text);
	return text.slice(0, conflict.start) + version.text + text.slice(conflict.end);
}
