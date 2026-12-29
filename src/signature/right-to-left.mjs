// SPDX-License-Identifier: AGPL-3.0-only
export const ARABIC = /[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufefe]/u, HEBREW = /[\u0590-\u05ff\ufb1d-\ufb4f]/u;
const RIGHT = /[\u0590-\u05ff\u0600-\u065f\u066a-\u06ef\u06fa-\u08ff\ufb1d-\ufdff\ufe70-\ufefe]/u, MARK = /^\p{M}$/u;

const FORMS = new Map(), PLAIN = new Map();
for (const [from, to] of [[0xfb50, 0xfbb1], [0xfbd3, 0xfbe7], [0xfbfc, 0xfbff], [0xfe80, 0xfefc]]) for (let code = from; code <= to; code++) {
	const form = String.fromCharCode(code), letter = form.normalize('NFKC');
	if (letter === form) continue;
	PLAIN.set(form, letter); if (!FORMS.has(letter)) FORMS.set(letter, []); FORMS.get(letter).push(form);
}
export const plainLetter = text => text.replace(/[\ufb50-\ufdff\ufe70-\ufefe]/gu, form => PLAIN.get(form) ?? form);
export function joinLetters(text) {
	if (!/[\u0620-\u06ff\u0750-\u077f]/u.test(text)) return text;
	const chars = [...text], forward = char => char === '\u0640' || char === '\u200d' || (FORMS.get(char)?.length || 0) > 3, back = char => char === '\u200d' || char === '\u0640' || (FORMS.get(char)?.length || 0) > 1;
	const near = (at, step) => { do at += step; while (chars[at] && MARK.test(chars[at])); return at; };
	for (let at = 0; at < chars.length; at++) {
		const next = near(at, 1);
		if (chars[at] !== '\u0644' || !/^[\u0622\u0623\u0625\u0627]$/.test(chars[next] || '')) continue;
		chars[at] += chars[next]; chars.splice(next, 1);
	}
	return chars.map((char, at) => {
		const forms = FORMS.get(char); if (!forms) return char;
		const before = chars[near(at, -1)], after = chars[near(at, 1)], left = char.length === 1 && forms.length > 3 && after !== undefined && back(after), right = before !== undefined && back(char) && forward(before);
		return forms[right ? left ? 3 : 1 : left ? 2 : 0] ?? forms[0];
	}).join('');
}

const strong = cluster => RIGHT.test(cluster[0]) ? 'R' : /^\p{L}/u.test(cluster) ? 'L' : /^\p{Nd}/u.test(cluster) ? 'N' : '';
export const isRightToLeft = text => { for (const char of text) { const way = strong(char); if (way === 'L' || way === 'R') return way === 'R'; } return false; };
const MIRROR = Object.fromEntries(['()', '[]', '{}', '<>', '«»', '‹›'].flatMap(([a, b]) => [[a, b], [b, a]]));
export function visualOrder(clusters, rightToLeft) {
	const ways = clusters.map(strong), base = rightToLeft ? 'R' : 'L';
	for (let at = 0, arabic = false; at < ways.length; at++) {
		if (ways[at] === 'L' || ways[at] === 'R') arabic = ARABIC.test(clusters[at]);
		if (ways[at]) continue;
		const cluster = clusters[at], before = ways[at - 1] === 'N', after = ways[at + 1] === 'N';
		if (before && after && (/^[.,:/\u066b\u066c]$/.test(cluster) || !arabic && /^[+-]$/.test(cluster)) || !arabic && (before || after) && /^[%‰°€£$¥₪]$/.test(cluster)) ways[at] = 'N';
	}
	let last = base; const levels = [];
	for (let at = 0; at < ways.length; at++) {
		if (ways[at] === 'L' || ways[at] === 'R') last = ways[at];
		if (ways[at] === 'N' && last === 'L') ways[at] = 'L';
	}
	const open = [], side = way => way === 'N' ? 'R' : way;
	for (let at = 0; at < ways.length; at++) {
		if (/^[([{«‹]$/.test(clusters[at])) open.push(at);
		else if (MIRROR[clusters[at]]) {
			const from = open.findLastIndex(start => MIRROR[clusters[start]] === clusters[at]); if (from < 0) continue;
			const [start] = open.splice(from), within = ways.slice(start + 1, at).map(side), before = ways.slice(0, start).findLast(Boolean);
			ways[start] = ways[at] = !within.some(Boolean) ? '' : within.includes(base) ? base : (side(before) || base);
		}
	}
	for (let at = 0; at < ways.length; at++) {
		if (!ways[at]) {
			let end = at; while (end < ways.length && !ways[end]) end++;
			const one = side(ways[at - 1]) || base, two = side(ways[end]) || base;
			ways.fill(one === two ? one : base, at, end);
		}
		levels.push(ways[at] === 'R' ? 1 : ways[at] === 'N' || rightToLeft ? 2 : 0);
	}
	const order = clusters.map((cluster, at) => ({at, cluster: levels[at] === 1 ? MIRROR[cluster] ?? cluster : cluster}));
	for (let level = 2; level > 0; level--) for (let at = 0; at < order.length; at++) if (levels[at] >= level) {
		let end = at; while (end < order.length && levels[end] >= level) end++;
		const part = order.slice(at, end).reverse(); order.splice(at, end - at, ...part);
		const deep = levels.slice(at, end).reverse(); levels.splice(at, end - at, ...deep); at = end;
	}
	return order;
}
