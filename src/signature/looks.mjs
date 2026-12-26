// SPDX-License-Identifier: AGPL-3.0-only
import {createMathMatcher} from '../math/delimiters.mjs';
import {codeFence, isFileLine} from './lines.mjs';

export const LOOKS = ['strike', 'bold', 'italic'], FIRST_MARK = 0xe012;
export const TAGS = {s: 0, del: 0, strike: 0, b: 1, strong: 1, i: 2, em: 2};
export const lookMark = (look, end) => String.fromCharCode(FIRST_MARK + look * 2 + (end ? 1 : 0));
const PIECE = /\\[!-/:-@[-`{-~]|\$+|<!--[^]*?-->|(?<!`)(`+)(?!`)[^]*?[^`]\1(?!`)|(!)\[(?:\\.|[^\]\\])*\](?:\[[^\]]*\]|\([^)]*\))|\[|\]\([^)\n]*\)|\]|<(?:https?|mailto):[^<>\s]+>|<(\/?)(s|del|strike|b|strong|i|em)((?:\s(?:"[^"]*"|'[^']*'|[^<>"'])*)?)>|<\/?[a-z](?:"[^"]*"|'[^']*'|[^<>"'])*>|~+|\*+|_+/gi;
const PLAIN_LOOK = /^(?:\s+(?:style|class|dir|lang|color)\s*=\s*(?:"[^"]*"|'[^']*'))*\s*$/i;
const HTML = /^ {0,3}<\/?(?:address|article|aside|blockquote|center|details|div|dl|fieldset|figure|footer|form|h[1-6]|header|li|main|nav|ol|p|section|summary|ul)(?=[\s/>]|$)/i;
const PREFIX = /^\s*(?:(?:>|[-*+](?=\s)|\d{1,9}[.)](?=\s)|#{1,6}(?=\s))\s*)*/;
const RULE = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|={3,}\s*)$/;
const space = char => !char || /\s/.test(char), mark = char => /[\p{P}\p{S}]/u.test(char);
const plainly = text => text.replace(/[*_~`[\]]/g, '\\$&');

export function endTags(open, name) {
	const at = open.lastIndexOf(name), ends = (one, index) => at >= 0 && (index === at || index > at && one === 'del' && name !== 'del');
	return {ended: open.filter(ends), open: open.filter((one, index) => !ends(one, index))};
}

function piecesOf(text) {
	const maths = createMathMatcher(text, {singleDollar: true, brackets: false}), pieces = [], brackets = [];
	PIECE.lastIndex = 0;
	for (let found; found = PIECE.exec(text);) {
		const [raw, ticks, picture, end, tag, attrs] = found, at = found.index, piece = {at, raw, picture};
		if (raw[0] === '$') {
			const span = maths(at, text.length);
			if (!span) continue;
			PIECE.lastIndex = span.end; piece.raw = text.slice(at, span.end); piece.said = plainly(piece.raw);
		} else if (ticks) {
			if (raw.includes('\n')) piece.said = raw.slice(ticks.length, -ticks.length).split('\n').map(line => line.trim() && ticks + ' ' + line + ' ' + ticks).join('\n');
		} else if (raw === '[') brackets.push(piece);
		else if (raw[0] === ']') {
			const from = brackets.pop();
			if (from && raw[1]) from.link = piece.linked = true;
			else { piece.raw = ']'; PIECE.lastIndex = at + 1; }
		}
		else if (tag) Object.assign(piece, {turns: [{tag: tag.toLowerCase(), end: !!end}], said: end || PLAIN_LOOK.test(attrs) ? '' : raw});
		else if (/[~*_]/.test(raw[0])) {
			const before = text[at - 1], after = text[at + raw.length], left = !space(after) && (!mark(after) || space(before) || mark(before)), right = !space(before) && (!mark(before) || space(after) || mark(after)), word = raw[0] === '_';
			Object.assign(piece, {row: raw[0], left: raw.length, turns: [], opens: left && (!word || !right || mark(before)), closes: right && (!word || !left || mark(after))});
			if (raw[0] === '~' && raw.length > 2) piece.opens = piece.closes = false;
		}
		pieces.push(piece);
	}
	return pieces;
}

function pairRows(pieces) {
	const floors = [], none = new Map();
	let open = [];
	const drop = to => { open.length = to; for (const [kind, from] of none) if (from > to) none.set(kind, to); };
	for (const piece of pieces) {
		if (piece.link) floors.push(open.length);
		else if (piece.linked) drop(floors.pop());
		if (!piece.row) continue;
		const {row} = piece, size = piece.raw.length, kind = row + (row === '~' ? size : piece.opens + ' ' + size % 3);
		while (piece.closes && piece.left) {
			const floor = Math.max(floors.at(-1) || 0, none.get(kind) || 0);
			let at = open.length - 1;
			for (; at >= floor; at--) {
				const other = open[at], sum = other.raw.length + size;
				if (other.row === row && (row === '~' ? other.raw.length === size : !((other.closes || piece.opens) && sum % 3 === 0 && (size % 3 || other.raw.length % 3)))) break;
			}
			if (at < floor) { none.set(kind, open.length); break; }
			const other = open[at], used = row === '~' ? size : Math.min(2, other.left, piece.left), tag = row === '~' ? 'del' : used > 1 ? 'strong' : 'em';
			other.left -= used; piece.left -= used;
			other.turns.unshift({tag, end: false}); piece.turns.push({tag, end: true});
			drop(other.left ? at + 1 : at);
		}
		if (piece.opens && piece.left) open.push(piece);
	}
}

function look(lines, before, html) {
	let open = [...before];
	const text = lines.map(line => line.words).join('\n'), pieces = piecesOf(text);
	if (!html) pairRows(pieces);
	const standing = LOOKS.map((_, look) => open.filter(tag => TAGS[tag] === look).length);
	let out = '', at = 0, now = [false, false, false];
	const say = (words, plain) => {
		const want = standing.map(count => !plain && count > 0);
		for (const part of words.split(/(\n)/)) {
			if (part === '\n') now = [false, false, false];
			else if (part) want.forEach((on, look) => { if (on !== now[look]) { out += lookMark(look, !on); now[look] = on; } });
			out += part;
		}
	};
	for (const piece of pieces) {
		say(text.slice(at, piece.at));
		at = piece.at + piece.raw.length;
		const turn = turns => { for (const {tag, end} of turns) {
			if (!end) { open.push(tag); standing[TAGS[tag]]++; continue; }
			const left = endTags(open, tag);
			for (const one of left.ended) standing[TAGS[one]]--;
			open = left.open;
		} };
		if (piece.raw === '[' && out.endsWith('!') && text[piece.at - 1] !== '!') out = out.slice(0, -1) + '\\!';
		if (!piece.row) { say(piece.said ?? piece.raw, !!piece.picture); turn(piece.turns || []); continue; }
		const rest = piece.row.repeat(piece.left), said = piece.row !== '~' && piece.left > 3 ? rest : plainly(rest);
		turn(piece.turns.filter(({end}) => end)); say(said); turn(piece.turns.filter(({end}) => !end));
	}
	say(text.slice(at));
	return {lines: out.split('\n').map((words, index) => lines[index].lead + words), open};
}

export function lookLines(source) {
	const lines = source.map(line => line.replace(/[\ue012-\ue017]/g, '\ufffd')), out = lines.slice();
	const tables = lines.map(line => (line.match(/<table\b/gi) || []).length - (line.match(/<\/table>/gi) || []).length);
	let from = -1, open = [], within = false, inset = 0, html = false;
	const flush = to => {
		if (from < 0) return;
		const said = look(lines.slice(from, to).map(line => { const lead = PREFIX.exec(line)[0]; return {lead, words: line.slice(lead.length)}; }), open, html);
		out.splice(from, to - from, ...said.lines);
		open = said.open.filter(tag => tag !== 'del');
		from = -1;
	};
	let i = lines[0]?.trim() === '---' ? lines.findIndex((line, at) => at && /^(?:---|\.\.\.)\s*$/.test(line)) + 1 : 0;
	for (; i < lines.length; i++) {
		const line = lines[i], words = line.trim();
		if (!words || /^>[>\s]*$/.test(words)) { flush(i); html = false; if (!words && within === 'quote') within = false; continue; }
		const fence = codeFence(lines, i);
		if (fence) { flush(i); i = fence.end; continue; }
		const item = /^\s*(?:[-*+]|(\d{1,9})[.)])\s/.exec(line), quote = /^ {0,3}>/.test(line), heading = /^ {0,3}#{1,6}\s/.test(line);
		if (from < 0) {
			if (!(within === 'list' && (item || /^\s*/.exec(line.replaceAll('\t', '    '))[0].length >= inset) || within === 'quote' && quote)) { open = []; within = item ? 'list' : quote ? 'quote' : false; inset = item?.[0].length; }
			if (/^ {0,3}<!--/.test(line)) { while (i < lines.length && !lines[i].includes('-->')) i++; continue; }
			if (isFileLine(line) || !within && /^(?: {4}|\t)/.test(line)) continue;
			html = HTML.test(line) || /^ {0,3}<\/?[a-z][^<>]*>\s*$/i.test(line);
		} else if (!html && (heading || quote && !/^ {0,3}>/.test(lines[i - 1]) && within !== 'quote' || item && (within === 'list' || !item[1] || item[1] === '1') || RULE.test(line))) {
			flush(i);
			if (!(item && within === 'list')) { open = []; within = item ? 'list' : quote ? 'quote' : false; inset = item?.[0].length; }
		}
		if (from < 0 && RULE.test(line)) continue;
		if (/^\s*<table\b/i.test(line)) {
			let end = i, depth = 0;
			do depth += tables[end]; while (depth > 0 && ++end < lines.length);
			if (end < lines.length) { flush(i); i = end; continue; }
		}
		if (words.includes('|') && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? '')) {
			flush(i);
			for (let row = i; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) if (i !== row + 1)
				out[i] = lines[i].split(/(?<!\\)(\|)/).map(cell => cell === '|' ? cell : look([{lead: '', words: cell}], [], false).lines[0]).join('');
			i--;
			continue;
		}
		if (from < 0) from = i;
		if (heading) flush(i + 1);
	}
	flush(lines.length);
	return out;
}
