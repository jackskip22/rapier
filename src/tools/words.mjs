// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {parseAuto} from './parse-cache.mjs';
import {applyWordFlowMatched, wordFlowBase} from './word-flow.mjs';

const HOLE = /\{([a-z]\w*)\}/g, GAP = '\u0000',
	FORMS = /\{([a-z]\w*):([^{}]*\|[^{}]*)\}/g, LABELS = new Set(['aria-label', 'aria-description', 'aria-valuetext', 'title', 'placeholder', 'alt', 'data-tip', 'data-switch-label']);
const DOCUMENT = /^\s*<svg[^>]*\sxmlns=|<!doctype|<html\b|<details>\n|\n\n/i;
const MARKUP = /<\/?[a-z]|\b(?:aria-label|aria-description|aria-valuetext|title|placeholder|alt|data-tip)="/;
const LOOKS = /^(includes|startsWith|endsWith|indexOf|lastIndexOf|has|get|set|delete|test|split|querySelector|querySelectorAll|closest|matches|match|matchAll|search|replace|replaceAll|addEventListener|removeEventListener|getItem|setItem|removeItem|createElement|createElementNS|getAttribute|removeAttribute|hasAttribute|getElementById|dispatchEvent|toLocaleString|toLocaleDateString|toLocaleTimeString|localeCompare|import|need|btoa|encodeURIComponent|mark|warn|error|log|info|debug)$/;
const NAMES = /^(DELETE|REPORT|GET|PUT|POST|HEAD|PATCH|COPY|MOVE|LOCK|UNLOCK|OPTIONS|GRAY|FONT|KEPT|SVG ?|Home|End|Enter|Escape|Tab|Shift|Control|Space|Backspace|info|success|error)$/;
const APPS = /^notes\/import(-receipt)?\.mjs$/, LISTS = new Set(['notes/model.mjs', 'notes/sync-device.mjs', 'notes/import.mjs', 'images/browser.js']);
const QUIET = /^(method|author|styleId|nodeName|key|description|instructions|id|kind|type|key|code|className|dataset|value|mode|family|mime|filename|event|action|command|slug|tag|role|font|href|url|src)$/;
const SHOWN = /^(textContent|innerText|innerHTML|ariaLabel|title|placeholder|label|labels|text|heading|message|hint|caption|note|tip|alt|ariaDescription|subtitle|copy|words|say|detail|body|button|buttons|more|on|off|empty|undo|confirm|cancel|headline|summary|aria|tooltip|verb|noun|\w*word)$/i;
const SHOWS = /label|button|btn|toast|say|said|notice|item|row|menu|title|head|text|status|tell|show|field|choice|tip|chip|announce|option|section|switch|caption|word|name|toggle|heading|link|sheet|confirm|ask|dialog|line|part|card|cell|entry|tool|control|make|el$|node|create/i;

const STRONG = /button|label|btn|chip|toast|announce|heading|caption|^(group|shell)$/i;

export function readWords(language) { return JSON.parse(readFileSync(new URL('../words/' + language + '.json', import.meta.url), 'utf8')); }

export function wordTable(words) {
	const table = new Map();
	for (const [english, said] of Object.entries(words)) {
		const holes = [...english.matchAll(HOLE)].map(match => match[1]), key = english.replace(HOLE, GAP);
		if (!table.has(key)) table.set(key, {english, holes, said});
	}
	const loose = new Map();
	for (const [key, row] of table) { const low = key.toLowerCase(); loose.set(low, loose.has(low) && JSON.stringify(loose.get(low)?.said) !== JSON.stringify(row.said) ? null : row); }
	table.find = key => table.get(key) || (key.length > 1 && loose.get(key.toLowerCase())) || null;
	return table;
}

const plain = text => text.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&nbsp;/g, '\u00a0').replace(/\s+/g, ' ');
const safe = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
export function syntax(source, sourceType = 'script') {
	return parseAuto(source, sourceType, {relaxed: true}).tree;
}
const children = node => {
	const list = [];
	for (const key in node) if (key !== 'type' && key !== 'start' && key !== 'end' && key !== 'loc') {
		const value = node[key];
		if (Array.isArray(value)) { for (const item of value) if (item?.type) list.push(item); } else if (value?.type) list.push(value);
	}
	return list;
};

const literalCache = new WeakMap();
export function scriptLiterals(source, sourceType = 'script') {
	const tree = syntax(source, sourceType);
	let cached = literalCache.get(tree);
	if (cached) return cached;
	const list = [], walk = node => {
		if (node.type === 'Literal' && typeof node.value === 'string') list.push([node.start, node.value]);
		else if (node.type === 'TemplateElement') list.push([node.start, node.value.cooked]);
		children(node).forEach(walk);
	};
	walk(tree);
	cached = list.sort((a, b) => a[0] - b[0]).filter(row => row[1]?.trim());
	literalCache.set(tree, cached);
	return cached;
}
export function fileFinder(files) {
	const where = new Map();
	for (const [file, source] of Object.entries(files)) {
		const list = scriptLiterals(source, file.endsWith('.mjs') ? 'module' : 'script').map(row => row[1]);
		for (let at = 0; at < list.length; at++) for (const near of [list.slice(at, at + 3), list.slice(Math.max(0, at - 2), at + 1), list.slice(Math.max(0, at - 1), at + 2)])
			if (near.length === 3) { const key = near.join('\u0001'), known = where.get(key); where.set(key, known && known !== file ? '?' : file); }
	}
	return source => {
		const list = scriptLiterals(source), at = new Map(list.map((row, index) => [row[0], index]));
		return start => {
			let index = at.get(start);
			if (index === undefined) index = list.findIndex(row => row[0] >= start);
			for (let far = 0; far < 12; far++) for (const side of far ? [index - far, index + far] : [index]) {
				if (side < 0 || side >= list.length) continue;
				for (const from of [side, side - 2, side - 1]) {
					const file = from < 0 ? null : where.get(list.slice(from, from + 3).map(row => row[1]).join('\u0001'));
					if (file && file !== '?') return file;
				}
			}
			return null;
		};
	};
}

const namesCache = new WeakMap();
export function namesAt(map) {
	let names = namesCache.get(map);
	if (names) return names;
	names = new Map();
	for (let index = 0, at = 0; index < map.offsets.length; index += 3) names.set(at += map.offsets[index], map.names[map.offsets[index + 2]]);
	namesCache.set(map, names);
	return names;
}

const matchedCache = new WeakMap();
export function matchedWords(source) {
	const tree = syntax(source);
	let found = matchedCache.get(tree);
	if (found) return found;
	found = new Set();
	const text = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
	const asked = node => node?.type === 'ChainExpression' ? asked(node.expression) : node?.type === 'MemberExpression' && !node.computed ? node.property.name : null;
	const add = (node, words) => { const name = asked(node); if (name) for (const word of words) if (word) found.add(name + '\0' + word); };
	const walk = node => {
		if (node.type === 'BinaryExpression' && /^[=!]==?$/.test(node.operator)) { add(node.left, [text(node.right)]); add(node.right, [text(node.left)]); }
		if (node.type === 'SwitchStatement') add(node.discriminant, node.cases.map(item => text(item.test)));
		if (node.type === 'CallExpression' && asked(node.callee) === 'includes' && node.callee.object?.type === 'ArrayExpression') add(node.arguments[0], node.callee.object.elements.map(text));
		children(node).forEach(walk);
	};
	walk(tree);
	matchedCache.set(tree, found);
	return found;
}

const flowBaseEntries = new Map();
const FLOW_BASE_MAX = 8;
export function scriptFlow(source, {names = null, matched = matchedWords(source)} = {}) {
	const tree = syntax(source);
	let byNames = flowBaseEntries.get(tree);
	if (byNames) {
		flowBaseEntries.delete(tree);
		flowBaseEntries.set(tree, byNames);
	} else {
		if (flowBaseEntries.size >= FLOW_BASE_MAX) flowBaseEntries.delete(flowBaseEntries.keys().next().value);
		flowBaseEntries.set(tree, byNames = new Map());
	}
	const key = names || null;
	let base = byNames.get(key);
	if (!base) {
		const nameOf = node => !node ? '' : node.type === 'Identifier' ? names?.get(node.start) ?? node.name : node.type === 'MemberExpression' && !node.computed ? node.property.name : '';
		const reads = node => /textContent|innerText|["']aria-label["']|\.label\b/.test(source.slice(node.start, node.end));
		base = wordFlowBase(tree, {nameOf, children, labels: LABELS, looks: LOOKS, reads});
		byNames.set(key, base);
	}
	return {tree, ...applyWordFlowMatched(base, matched, {children})};
}

export function scriptPlaces(source, table, {fileAt = null, names = null, report = null, thrown = null, keys = null, matched = matchedWords(source), flow = null} = {}) {
	const places = [], resolvedFlow = flow ?? scriptFlow(source, {names, matched}), tree = resolvedFlow.tree;
	const nameOf = node => !node ? '' : node.type === 'Identifier' ? names?.get(node.start) ?? node.name : node.type === 'MemberExpression' && !node.computed ? node.property.name : '';
	const sayFor = (row, start) => {
		if (typeof row.said === 'string') return row.said;
		const file = fileAt?.(start);
		return (file && row.said[file]) ?? row.said[''] ?? null;
	};
	const quote = text => JSON.stringify(text).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
	const either = node => !!node && node.type === 'ConditionalExpression' && [node.consequent, node.alternate].every(side => side.type === 'Literal' && typeof side.value === 'string');
	const worded = part => 'text' in part || either(part.node);
	const flat = node => {
		if (node.type === 'Literal' && typeof node.value === 'string') return [{text: node.value, start: node.start, end: node.end}];
		if (node.type === 'TemplateLiteral') return node.quasis.flatMap((quasi, index) => [
			...(quasi.value.cooked ? [{text: quasi.value.cooked, start: quasi.start, end: quasi.end, quasi: true}] : []),
			...(node.expressions[index] ? flat(node.expressions[index]).map(part => ({...part, inside: true})) : [])]);
		if (node.type === 'BinaryExpression' && node.operator === '+') {
			const left = flat(node.left), right = flat(node.right);
			if ([...left, ...right].some(worded)) return [...left, ...right];
		}
		return [{node}];
	};
	const fill = (row, said, numbers) => said.replace(HOLE, (hole, name) => { const at = row.holes.indexOf(name); return at < 0 ? hole : GAP + numbers[at] + GAP; })
		.replace(FORMS, (hole, name, forms) => { const at = row.holes.indexOf(name); return at < 0 ? hole : GAP + numbers[at] + ':' + forms + GAP; });
	const join = (text, nodes, seen = null) => text.split(GAP).map((piece, index) => {
		if (!(index % 2)) return quote(piece);
		const [, at, forms] = /^(\d+)(?::([\s\S]*))?$/.exec(piece), code = '(' + inner(nodes[+at], seen && !seen.has(+at) ? null : 2) + ')';
		return forms ? 'RapierWords.many(' + code + ',' + quote(forms) + ')' : code;
	}).filter((piece, index) => index === 0 || piece !== '""').join('+');
	const markup = parts => {
		const nodes = [], found = [], seen = new Set();
		let text = '';
		for (const part of parts) if ('text' in part) text += part.text; else { text += GAP + nodes.length + GAP; nodes.push(part.node); }
		const swap = value => {
			const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(value), numbers = [];
			for (const [, number] of value.matchAll(/\u0000(\d+)\u0000/g)) seen.add(+number);
			const row = table.find(plain(middle.replace(/\u0000(\d+)\u0000/g, (_, number) => { numbers.push(+number); return GAP; }))), said = row && sayFor(row, parts[0].start ?? parts[0].node.start);
			if (!row || said === null) { if (/[A-Za-z]{3}/.test(middle) && !/^[\w.-]+$/.test(middle)) report?.({markup: true, english: middle.replace(/\u0000\d+\u0000/g, '{}'), start: parts[0].start}); return value; }
			found.push(row.english);
			return before + fill(row, safe(said), numbers) + after;
		};
		const out = text.replace(/(^|>)([^<>]+)(?=<|$)|(\b(?:aria-label|aria-description|aria-valuetext|title|placeholder|alt|data-tip)=")([^"]+)(?=")/g, (all, open, words, name, value) =>
			value !== undefined ? name + swap(value) : /="|"[ >]/.test(words) ? all.replace(/(\b(?:aria-label|aria-description|aria-valuetext|title|placeholder|alt|data-tip)=")([^"]+)(?=")/g, (_, name, value) => name + swap(value)) : open + swap(words));
		if (!found.length) { nodes.forEach((node, index) => visit(node, seen.has(index) ? 2 : null)); return null; }
		return {code: join(out, nodes, seen), english: found.join(' | ')};
	};
	const whole = parts => {
		const testOf = part => source.slice(part.node.test.start, part.node.test.end);
		const tests = [...new Set(parts.filter(part => part.node && either(part.node)).map(testOf))];
		if (tests.length > 3) return null;
		const build = taken => {
			let key = '';
			const nodes = [];
			for (const part of parts) {
				if ('text' in part) key += part.text;
				else if (either(part.node)) key += (taken[tests.indexOf(testOf(part))] ? part.node.consequent : part.node.alternate).value;
				else { key += GAP; nodes.push(part.node); }
			}
			const [, before, middle, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(key), row = table.find(middle);
			if (!row) return null;
			const said = sayFor(row, parts.find(part => 'text' in part)?.start ?? parts[0].node.start);
			if (said === null) return null;
			return {code: join(before + fill(row, said, nodes.map((_, index) => index)) + after, nodes), english: row.english, text: middle};
		};
		const ways = taken => {
			if (taken.length === tests.length) return build(taken);
			const one = ways([...taken, true]), two = one && ways([...taken, false]);
			return one && two ? {code: '((' + tests[taken.length] + ')?' + one.code + ':' + two.code + ')', english: one.english + ' | ' + two.english, text: one.text + ' ' + two.text} : null;
		};
		return ways([]);
	};
	const inner = (node, shown = null) => {
		const own = [], keep = places.splice(0);
		visit(node, shown);
		own.push(...places.splice(0)); places.push(...keep);
		return splice(source.slice(node.start, node.end), own.map(([start, end, code, english]) => [start - node.start, end - node.start, code, english]));
	};
	const said = (text, shown) => shown !== 'key' && !/^\S+$/.test(text) || shown === 2 || (shown === 1 || shown === null) && /^[A-Z][a-z]|^[A-Z]{3,}$|[…:.?!]$/.test(text);
	const put = (node, shown) => {
		if (node.type === 'Literal' && shown !== 2 && NAMES.test(node.value)) return;
		const parts = flat(node), wordy = parts.some(part => 'text' in part ? /[A-Za-z]/.test(part.text) : part.node !== node && either(part.node) && /[A-Za-z]/.test(part.node.consequent.value));
		if (!wordy) { parts.forEach(part => { if (part.node === node) children(node).forEach(item => visit(item)); else if (part.node) visit(part.node, shown); }); return; }
		if (parts.some(part => 'text' in part && DOCUMENT.test(part.text))) return;
		if (parts.some(part => 'text' in part && MARKUP.test(part.text))) {
			const made = markup(parts);
			if (made) places.push([node.start, node.end, '(' + made.code + ')', made.english]);
			return;
		}
		const found = whole(parts);
		if (found) {
			if (said(found.text, shown)) { places.push([node.start, node.end, '(' + found.code + ')', found.english]); return; }
			report?.({english: found.english, start: node.start, around: source.slice(Math.max(0, node.start - 70), node.end + 40)});
			return;
		}
		if (parts.length === 1) { if (shown === 2 || /^[A-Z][^{}<>=;]* [^{}<>=;]*[.?!]$/.test(parts[0].text)) report?.({unknown: true, english: parts[0].text}); return; }
		const taken = new Array(parts.length).fill(null), runs = [];
		for (let from = 0; from < parts.length; from++) for (let to = from + 1; to <= parts.length; to++) {
			const run = parts.slice(from, to), letters = run.reduce((sum, part) => sum + ('text' in part ? part.text.length : either(part.node) ? part.node.consequent.value.length : 0), 0);
			if (letters) runs.push({from, to, run, letters});
		}
		for (const {from, to, run} of runs.sort((a, b) => b.letters - a.letters || a.run.length - b.run.length)) {
			if (taken.slice(from, to).some(Boolean)) continue;
			const made = whole(run);
			if (made && said(made.text, shown)) taken.fill({...made, from}, from, to);
		}
		const lineOf = () => parts.map(item => 'text' in item ? item.text : either(item.node) ? '{' + item.node.consequent.value + '|' + item.node.alternate.value + '}' : '{}').join('');
		const words = part => 'text' in part ? part.text : either(part.node) ? part.node.consequent.value + ' ' + part.node.alternate.value : '';
		if (taken.some(Boolean) && parts.some((part, index) => !taken[index] && /[A-Za-z’]{2,}/.test(words(part)))) {
			report?.({half: true, english: lineOf(), start: node.start});
			for (const part of parts) if (part.node && !either(part.node)) visit(part.node, shown);
			return;
		}
		if (taken.some(Boolean)) {
			const out = [];
			parts.forEach((part, index) => {
				if (taken[index]) { if (taken[index].from === index) out.push('(' + taken[index].code + ')'); }
				else out.push('text' in part ? quote(part.text) : '(' + inner(part.node) + ')');
			});
			places.push([node.start, node.end, '(""+' + out.join('+') + ')', [...new Set(taken.filter(Boolean).map(row => row.english))].join(' | ')]);
		} else for (const part of parts) if (part.node) visit(part.node, shown);
		parts.forEach((part, index) => { if (!taken[index] && 'text' in part && /[A-Za-z]{3}[^A-Za-z]+[a-z]/.test(part.text)) report?.({piece: true, whole: lineOf(), english: part.text, start: node.start, around: source.slice(Math.max(0, node.start - 10), Math.min(node.end, node.start + 220))}); });
	};
	const texts = node => {
		if (node.type === 'ConditionalExpression') return [...texts(node.consequent), ...texts(node.alternate)];
		if (node.type === 'LogicalExpression') return [...texts(node.left), ...texts(node.right)];
		return [flat(node).map(part => 'text' in part ? part.text : GAP).join('').trim()];
	};
	const acts = node => { if (node.type === 'Literal') { if (typeof node.value === 'string') thrown?.([node.value]); } else children(node).forEach(acts); };
	const reads = node => /textContent|innerText|["']aria-label["']|\.label\b/.test(source.slice(node.start, node.end));
	const compared = node => {
		if (node.type === 'ArrayExpression') { node.elements.forEach(item => item && compared(item)); return true; }
		if (node.type === 'Literal' && typeof node.value === 'string' && table.has(node.value.trim())) { put(node, 2); return true; }
		return node.type === 'Literal';
	};
	const {fate, keys: labelKeys} = resolvedFlow;
	for (const [node, end] of fate) if (end !== 'shown') keys?.push([node.start, node.end]);
	for (const key of labelKeys) {
		const word = String(key.name ?? key.value ?? ''), row = table.find(word), own = row && !row.holes.length ? sayFor(row, key.start) : null;
		if (own) places.push(source[key.start - 1] === '.' ? [key.start - 1, key.end, '[' + quote(own) + ']', row.english] : [key.start, key.end, quote(own), row.english]);
	}
	const kinds = node => { if (node.type === 'ConditionalExpression') { visit(node.test); kinds(node.consequent); kinds(node.alternate); } else if (!/^(Literal|TemplateLiteral)$/.test(node.type)) visit(node); };
	const madeName = node => node?.type === 'Literal' && /^(Drawing|Painting(\.ora)?)$/.test(node.value) && !/^editor\//.test(fileAt?.(node.start) ?? '');
	const visit = (node, shown = false, parent = null, within = false) => {
		const end = fate.get(node);
		if (end === 'both') keys?.push([node.start, node.end, shown]);
		if (end === 'key') shown = 'key'; else if (end === 'both' && shown !== 2) shown = false; else if (end === 'shown') shown = 2;
		switch (node.type) {
			case 'ImportDeclaration': case 'ExportAllDeclaration': return;
			case 'Literal': case 'TemplateLiteral': put(node, shown); return;
			case 'BinaryExpression':
				if (node.operator === '+') { put(node, shown); return; }
				if (/^([=!]==?|in|instanceof|<|>|<=|>=)$/.test(node.operator)) { for (const [side, other] of [[node.left, node.right], [node.right, node.left]]) { if (/^[=!]==?$/.test(node.operator) && side.type === 'Literal' && reads(other)) compared(side); else if (!/^(Literal|TemplateLiteral)$/.test(side.type)) visit(side); } return; }
				break;
			case 'SwitchCase': node.consequent.forEach(item => visit(item)); return;
			case 'NewExpression':
				if (/^(Weak)?Map$/.test(node.callee.name || '')) { for (const row of node.arguments[0]?.type === 'ArrayExpression' ? node.arguments[0].elements : node.arguments) if (row?.type === 'ArrayExpression') { if (row.elements[1]) visit(row.elements[1], null); } else if (row) visit(row); return; }
				if (/Error$/.test(node.callee.name || '') && node.arguments[0]) thrown?.(texts(node.arguments[0]));
				if (/Error$|^(Set|RegExp|URL|Worker|Blob|File|Event|CustomEvent)$/.test(node.callee.name || '')) { node.arguments.forEach(item => { if (!/^(Literal|TemplateLiteral|BinaryExpression|ConditionalExpression|ArrayExpression)$/.test(item.type)) visit(item); }); return; }
				node.arguments.forEach(item => visit(item, false)); return;
			case 'MemberExpression': visit(node.object); if (node.computed && node.property.type !== 'Literal') visit(node.property); return;
			case 'Property': {
				if (node.computed && node.key.type !== 'Literal') visit(node.key);
				const name = String(node.key.name ?? node.key.value ?? '');
				if (name === 'okLabel' || name === 'description' && parent?.properties.some(item => item.key?.name === 'okLabel')) { visit(node.value, 2); return; }
				if (node.value.type === 'Literal' && node.value.value === name && APPS.test(fileAt?.(node.start))) { visit(node.value, 2); return; }
				if (/^(alt|name)$/.test(name) && madeName(node.value)) return;
				if (name === 'changeSet' && node.value.type === 'ObjectExpression') { node.value.properties.forEach(item => { if (item.key?.name === 'label') acts(item.value); }); return; }
				if (name === 'label' && parent?.properties.some(item => item.key?.name === 'mutates')) {
					visit(node.value, 2); acts(node.value);
					const last = places.at(-1); if (last?.[1] === node.value.end) last[2] += ',act:' + source.slice(node.value.start, node.value.end);
					return;
				}
				if (QUIET.test(name) && /^(Literal|TemplateLiteral)$/.test(node.value.type) || /^(description|instructions)$/.test(name)) return;
				visit(node.value, LABELS.has(name) || SHOWN.test(name) ? node.value.type === 'ArrayExpression' ? null : 2 : QUIET.test(name) ? false : null); return;
			}
			case 'AssignmentExpression': case 'AssignmentPattern': {
				const name = nameOf(node.left);
				if (name === 'actName') { acts(node.right); return; }
				if (node.type === 'AssignmentPattern' && madeName(node.right)) return;
				if (node.left.type === 'MemberExpression') { visit(node.left); if (node.left.computed && /^(Literal|TemplateLiteral)$/.test(node.right.type)) return; }
				visit(node.right, SHOWN.test(name) ? 2 : null); return;
			}
			case 'VariableDeclarator': if (node.id.type !== 'Identifier') visit(node.id); if (node.init) visit(node.init, SHOWN.test(nameOf(node.id)) ? 2 : null); return;
			case 'CallExpression': {
				const name = nameOf(node.callee), first = node.arguments[0];
				if (/^(includes|startsWith|endsWith)$/.test(name) && first && node.callee.type === 'MemberExpression') {
					const held = node.callee.object;
					if (held.type === 'ArrayExpression' && reads(first)) { compared(held); visit(first); return; }
					if (first.type === 'Literal' && (reads(held) || / .*[.?!]$/.test(first.value))) { visit(held); compared(first); return; }
				}
				if (name === 'join' && node.callee.object?.type === 'ArrayExpression' && /^\n/.test(first?.value ?? '')) return;
				if (/^(noteFileName|codeFileName|attachmentIntake)$/.test(name)) return;
				visit(node.callee);
				if (name === 'setAttribute' || name === 'attr') { if (LABELS.has(node.arguments[0]?.value) && node.arguments[1]) visit(node.arguments[1], 2); return; }
				const quiet = LOOKS.test(name) || node.callee.object?.name === 'console' || nameOf(node.callee.object) === 'classList';
				const made = /^(div|span|button|p|h[1-6]|label|a|li|td|th|summary|legend|option|small|strong|b|em|dt|dd|caption|figcaption)$/.test(first?.value ?? '') && node.arguments.length > 2;
				for (const [index, item] of node.arguments.entries()) if (!(quiet && /^(Literal|TemplateLiteral|BinaryExpression)$/.test(item.type))) index && /toast|announce/i.test(name) && item.type !== 'ObjectExpression' ? kinds(item) : node.arguments[index - 1]?.type === 'Literal' && /^(document|notes|watercolor)\.[a-z-]+$/.test(node.arguments[index - 1].value) && item.type === 'Literal' ? acts(item) : visit(item, quiet ? false : made && index === 2 || STRONG.test(name) && !/part/i.test(name) ? 2 : SHOWS.test(name) ? 1 : false);
				return;
			}
			case 'ConditionalExpression': visit(node.test); visit(node.consequent, shown); visit(node.alternate, shown); return;
			case 'LogicalExpression': visit(node.left, shown); if (!madeName(node.right)) visit(node.right, shown); return;
			case 'ArrayExpression': {
				const row = node.elements.length > 1 && node.elements[0]?.type === 'Literal' && typeof node.elements[0].value === 'string';
				const plain = node.elements.length > 2 && !within && node.elements.every(item => item?.type === 'Literal' && typeof item.value === 'string');
				if (plain && shown !== 2) { node.elements.forEach((item, index) => { if (fate.get(item) === 'shown' || (/^[A-Z]/.test(item.value) || index && item.value.includes(' ') || index === 1 && node.elements.length === 3 && APPS.test(fileAt?.(node.start))) && LISTS.has(fileAt?.(node.start))) visit(item, 2); else if (item.value.trim().split(/\s+/).length > 2) visit(item, index ? null : shown); }); return; }
				node.elements.forEach((item, index) => item && visit(item, shown === 2 ? 2 : shown || row && index ? null : false, null, true)); return;
			}
			case 'ObjectExpression': node.properties.forEach(item => visit(item, shown, node)); return;
			case 'SequenceExpression': case 'SpreadElement': children(node).forEach(item => visit(item, shown)); return;
			case 'ArrowFunctionExpression': node.params.forEach(item => visit(item)); visit(node.body, node.body.type !== 'BlockStatement' && shown); return;
			case 'ReturnStatement': if (node.argument) visit(node.argument, null); return;
		}
		children(node).forEach(item => visit(item));
	};
	visit(tree);
	return places.sort((a, b) => a[0] - b[0]);
}

export function markupPlaces(source, table, {file = 'editor/ui.html', report = null} = {}) {
	const places = [], hidden = [...source.matchAll(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g)].map(match => [match.index, match.index + match[0].length]);
	for (const match of source.matchAll(/>([^<>]+)<|\b(aria-label|aria-description|title|placeholder|alt|data-tip|data-switch-label)="([^"]+)"/g)) {
		if (hidden.some(([from, to]) => match.index >= from && match.index < to)) continue;
		const text = match[1] ?? match[3], trimmed = text.trim();
		if (!/[A-Za-z]/.test(trimmed)) continue;
		const row = table.find(plain(trimmed)), said = row && !row.holes.length ? typeof row.said === 'string' ? row.said : row.said[file] ?? row.said[''] : null;
		if (!said) { report?.({english: plain(trimmed), start: match.index}); continue; }
		const at = match.index + match[0].indexOf(text) + text.indexOf(trimmed);
		places.push([at, at + trimmed.length, safe(said), row.english]);
	}
	return places;
}

export function splice(source, places) {
	const out = [];
	let at = 0;
	for (const [start, end, text] of places) { if (start < at) throw new Error('Two texts in one place'); out.push(source.slice(at, start), text); at = end; }
	out.push(source.slice(at));
	return out.join('');
}
