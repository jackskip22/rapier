// SPDX-License-Identifier: AGPL-3.0-only
import {parseAuto} from './parse-cache.mjs';
import {readdirSync, readFileSync, writeFileSync, statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

export const LICENSE = /SPDX-License-Identifier|@licen[cs]e\b|\b(?:MPL|L?GPL|AGPL|Apache|BSD|OFL)-\d|\bcopyright\b|\(c\)\s*\d{4}|©|\blicen[cs]ed under\b|\ball rights reserved\b/i;
const MARKER = new RegExp('^(?:' + [
	'#![^\\n]*', '//[ \\t]*swift-tools-version:[^\\n]*', '/\\*\\s*[#@]__(?:PURE|NO_SIDE_EFFECTS|INLINE|NOINLINE|KEY)__\\s*\\*/', '/\\*\\s*@vite-ignore\\s*\\*/',
	'/\\*\\s*webpack[A-Za-z]+:\\s*[^*\\n]{1,80}\\*/', '//[#@] source(?:Mapping)?URL=\\S+', '///\\s*<reference [^>\\n]*/>',
	'//\\s*@ts-(?:ignore|expect-error|nocheck)', '/[/*]\\s*eslint-(?:disable|enable)(?:-next-line|-line)?(?:\\s+[@\\w/,-]+)*\\s*(?:\\*/)?',
	'/\\* RAPIER_[A-Z0-9_]+(?: [^*\\n]*)? \\*/', '<!-- [A-Z][A-Z0-9_-]*[A-Z0-9] -->', '/\\* [A-Z][A-Z0-9_]*[A-Z0-9] \\*/', '//[ \\t]*(?:begin |end )?RAPIER_[A-Z0-9_<>]+(?: (?:begin|end|start|stop))?', '<!--\\[if [^\\]]*\\]>[\\s\\S]*<!\\[endif\\]-->',
	'<!--\\s*md-layout:v\\d+\\b[\\s\\S]*?-->', '<!--\\s*\\/?(?:will(?:\\/\\S+)?|md-comments:v\\d+|note-conflict:v\\d+|rapier:[a-z-]+)(?:\\s[\\s\\S]*?)?-->', '<!--\\s*This page is a Rapier document:[\\s\\S]*?-->',
].join('|') + ')$');
export const THIRD_PARTY = /(^|\/)(vendor-notices|node_modules)(\/|$)|(^|\/)(LICENSE|NOTICE|COPYING|THIRD_PARTY_NOTICES)[^/]*$|\.min\.(m?js|cjs|css)$|(^|\/)pdfjs-dist-[\d.]+\/(?!rapier-)|(^|\/)plugins\/ocr\/|(^|\/)vendor\/(?!rapier-math-|rapier-jxl|font-subset\/rapier-font-subset)/;
const KIND = [[/\.(mjs|cjs|js)$/, 'js'], [/\.(ts|mts|cts|tsx|jsx)$/, 'ts'], [/\.(kt|kts|swift)$/, 'nest'], [/\.(c|cc|cpp|h|hpp|java|wgsl|gradle|jsonc)$/, 'c'],
	[/\.rs$/, 'rust'], [/\.go$/, 'go'], [/(^|\/)go\.mod$/, 'gomod'], [/\.dart$/, 'dart'], [/\.php$/, 'php'], [/\.(md|mdc)$/, 'md'],
	[/\.css$/, 'css'], [/\.(html?|svg|xml)$/, 'html'], [/\.py$/, 'py'],
	[/(^|\/)(\.gitignore|\.vscodeignore|\.assetsignore|_headers|_redirects|Cargo\.lock)$/, 'hashline'],
	[/\.(sh|bash|zsh|ya?ml|toml|properties|podspec|desktop|conf)$|(^|\/)linux\/rapier$/, 'hash'], [/\.wat$/, 'wat']];
export const kindOf = rel => THIRD_PARTY.test(rel) ? null : KIND.find(([pattern]) => pattern.test(rel))?.[1] || null;

function cLike(text, {nest = false, js = false} = {}) {
	const out = [], n = text.length, stack = [], templates = [];
	let prev = '', word = '';
	const opens = '(,=:[!&|?{};+*%<>~^-', words = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'yield', 'await']);
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if (c === '/' && d === '/') { let e = text.indexOf('\n', i); if (e < 0) e = n; out.push([i, e]); i = e - 1; continue; }
		if (c === '/' && d === '*') {
			let depth = 1, j = i + 2;
			for (; j < n && depth; j++) {
				if (text[j] === '*' && text[j + 1] === '/') { depth--; j++; }
				else if (nest && text[j] === '/' && text[j + 1] === '*') { depth++; j++; }
			}
			if (depth) throw new Error('unterminated comment');
			out.push([i, j]); i = j - 1; continue;
		}
		if (c === '"' || c === "'") {
			const triple = text.startsWith(c + c + c, i);
			let j = i + (triple ? 3 : 1);
			for (; j < n; j++) {
				if (text[j] === '\\') j++;
				else if (triple ? text.startsWith(c + c + c, j) : text[j] === c || text[j] === '\n') break;
			}
			i = triple ? j + 2 : j; prev = c; word = ''; continue;
		}
		if (c === '`' || (c === '}' && stack.length && stack[stack.length - 1] === 0)) {
			if (c === '}') stack.pop(); else if (js) templates.push([]);
			let j = i + 1;
			for (; j < n; j++) {
				if (text[j] === '\\') j++;
				else if (text[j] === '`') break;
				else if (text[j] === '$' && text[j + 1] === '{') { stack.push(0); j++; break; }
			}
			if (js && templates.length) {
				const quasis = templates[templates.length - 1], end = text[j] === '{' ? j - 1 : j;
				quasis.push({start: i + 1, end});
				if (text[j] === '`') out.push(...templateRanges(templates.pop(), text));
			}
			i = j; prev = text[j] === '{' ? '{' : '`'; word = ''; continue;
		}
		if (stack.length) { if (c === '{') stack[stack.length - 1]++; else if (c === '}') stack[stack.length - 1]--; }
		if (js && c === '/' && (prev === '' || opens.includes(prev) || words.has(word))) {
			let j = i + 1, cls = false;
			for (; j < n && text[j] !== '\n'; j++) {
				if (text[j] === '\\') j++;
				else if (text[j] === '[') cls = true;
				else if (text[j] === ']') cls = false;
				else if (text[j] === '/' && !cls) break;
			}
			i = j; prev = '/'; word = ''; continue;
		}
		if (/\s/.test(c)) continue;
		word = /[\w$]/.test(c) ? (/[\w$]/.test(prev) ? word + c : c) : '';
		prev = c;
	}
	return out;
}
function parseJs(text, preferred = 'module', cache = true) {
	try {
		const {tree: ast, comments} = parseAuto(text, preferred, {relaxed: true, cache});
		return {ast, comments: comments.map(c => [c.start, c.end])};
	} catch { return null; }
}
function jsRanges(text, rel = '') {
	const parsed = parseJs(text, rel.endsWith('.mjs') ? 'module' : 'script', true);
	if (!parsed) return cLike(text, {js: true});
	return [...parsed.comments, ...astTemplateRanges(parsed.ast, text)];
}
function cssRanges(text) {
	const out = [];
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"' || c === "'") { for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++; }
		else if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) throw new Error('unterminated comment'); out.push([i, e + 2]); i = e + 1; }
	}
	return out;
}
function hashlineRanges(text) {
	const out = [];
	for (let at = 0; at < text.length;) {
		let e = text.indexOf('\n', at); if (e < 0) e = text.length;
		const m = /^[ \t]*#/.exec(text.slice(at, e));
		if (m) out.push([at + m[0].length - 1, e]);
		at = e + 1;
	}
	return out;
}
function hashRanges(text) {
	const out = [];
	for (let at = 0; at < text.length;) {
		let e = text.indexOf('\n', at); if (e < 0) e = text.length;
		const line = text.slice(at, e);
		const lead = /^[ \t]*#/.exec(line);
		if (lead) { out.push([at + lead[0].length - 1, e]); at = e + 1; continue; }
		let q = '';
		for (let i = 0; i < line.length; i++) {
			const c = line[i];
			if (q) {
				if (c === '\\' && q === '"') { i++; continue; }
				if (c === "'" && q === "'" && line[i + 1] === "'") { i++; continue; }
				if (c === q) q = '';
				continue;
			}
			if (c === '"' || c === "'") {
				if (i === 0 || /[\s=:,(\[{-]/.test(line[i - 1])) q = c;
				continue;
			}
			if (c === '#' && i > 0 && (line[i - 1] === ' ' || line[i - 1] === '\t')) {
				out.push([at + i, e]);
				break;
			}
		}
		at = e + 1;
	}
	return out;
}
function pyRanges(text) {
	const out = [];
	let q = '';
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (q) {
			if (c === '\\') { i++; continue; }
			if (q.length === 3 ? text.startsWith(q, i) : (c === q || c === '\n')) { if (q.length === 3) i += 2; q = ''; }
			continue;
		}
		if (c === '"' || c === "'") {
			if (text.startsWith(c + c + c, i)) { q = c + c + c; i += 2; } else q = c;
			continue;
		}
		if (c === '#') {
			let e = text.indexOf('\n', i); if (e < 0) e = text.length;
			out.push([i, e]); i = e - 1;
		}
	}
	return out;
}
function rustRanges(text) {
	const out = [], n = text.length;
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if (c === '/' && d === '/') { let e = text.indexOf('\n', i); if (e < 0) e = n; out.push([i, e]); i = e - 1; continue; }
		if (c === '/' && d === '*') {
			let depth = 1, j = i + 2;
			for (; j < n && depth; j++) {
				if (text[j] === '*' && text[j + 1] === '/') { depth--; j++; }
				else if (text[j] === '/' && text[j + 1] === '*') { depth++; j++; }
			}
			if (depth) throw new Error('unterminated comment');
			out.push([i, j]); i = j - 1; continue;
		}
		if ((c === 'r' || ((c === 'b' || c === 'c') && d === 'r')) && (i === 0 || !/[\w]/.test(text[i - 1]))) {
			let k = i + (c === 'r' ? 1 : 2), hashes = 0;
			while (text[k] === '#') { hashes++; k++; }
			if (text[k] === '"') {
				const close = '"' + '#'.repeat(hashes);
				const end = text.indexOf(close, k + 1);
				i = end < 0 ? n - 1 : end + close.length - 1;
				continue;
			}
		}
		if (c === '"') {
			for (i++; i < n && text[i] !== '"'; i++) if (text[i] === '\\') i++;
			continue;
		}
		if (c === "'") {
			const m = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'/.exec(text.slice(i));
			if (m) i += m[0].length - 1;
		}
	}
	return out;
}
function goRanges(text, {block = true} = {}) {
	const out = [], n = text.length;
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if (c === '/' && d === '/') { let e = text.indexOf('\n', i); if (e < 0) e = n; out.push([i, e]); i = e - 1; continue; }
		if (block && c === '/' && d === '*') {
			const e = text.indexOf('*/', i + 2);
			if (e < 0) throw new Error('unterminated comment');
			out.push([i, e + 2]); i = e + 1; continue;
		}
		if (c === '`') { const e = text.indexOf('`', i + 1); i = e < 0 ? n - 1 : e; continue; }
		if (c === '"' || (block && c === "'")) {
			for (i++; i < n && text[i] !== c && text[i] !== '\n'; i++) if (text[i] === '\\') i++;
		}
	}
	return out;
}
function dartRanges(text) {
	const out = [], n = text.length;
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if (c === '/' && d === '/') { let e = text.indexOf('\n', i); if (e < 0) e = n; out.push([i, e]); i = e - 1; continue; }
		if (c === '/' && d === '*') {
			const e = text.indexOf('*/', i + 2);
			if (e < 0) throw new Error('unterminated comment');
			out.push([i, e + 2]); i = e + 1; continue;
		}
		const raw = c === 'r' && (d === '"' || d === "'") && (i === 0 || !/[\w$]/.test(text[i - 1]));
		if (raw || c === '"' || c === "'") {
			const q = raw ? d : c, start = raw ? i + 1 : i, triple = text.startsWith(q + q + q, start);
			let j = start + (triple ? 3 : 1);
			for (; j < n; j++) {
				if (!raw && text[j] === '\\') j++;
				else if (triple ? text.startsWith(q + q + q, j) : (text[j] === q || text[j] === '\n')) break;
			}
			i = triple ? j + 2 : j;
		}
	}
	return out;
}
function phpRanges(text) {
	const out = [], n = text.length;
	for (let i = 0; i < n; i++) {
		const c = text[i], d = text[i + 1];
		if ((c === '/' && d === '/') || (c === '#' && d !== '[')) {
			let e = text.indexOf('\n', i), close = text.indexOf('?>', i);
			if (e < 0) e = n;
			if (close >= 0 && close < e) e = close;
			out.push([i, e]); i = e - 1; continue;
		}
		if (c === '/' && d === '*') {
			const e = text.indexOf('*/', i + 2);
			if (e < 0) throw new Error('unterminated comment');
			out.push([i, e + 2]); i = e + 1; continue;
		}
		if (c === '"' || c === "'") {
			for (i++; i < n && text[i] !== c; i++) if (text[i] === '\\') i++;
		}
	}
	return out;
}
function mdRanges(text) {
	const out = [], lines = text.split('\n');
	let inFence = false, fenceChar = '', fenceLen = 0;
	const mask = [];
	for (const line of lines) {
		if (!inFence) {
			const m = /^\s*(`{3,}|~{3,})/.exec(line);
			if (m) { inFence = true; fenceChar = m[1][0]; fenceLen = m[1].length; mask.push(' '.repeat(line.length)); }
			else mask.push(line.replace(/`+[^`]*`+/g, s => ' '.repeat(s.length)));
		} else {
			const trimmed = line.trim();
			if (trimmed.length >= fenceLen && [...trimmed].every(ch => ch === fenceChar)) inFence = false;
			mask.push(' '.repeat(line.length));
		}
	}
	const masked = mask.join('\n');
	for (const m of masked.matchAll(/<!--[\s\S]*?-->/g)) out.push([m.index, m.index + m[0].length]);
	return out;
}
const WAT_NOTICE = /;;[^\n]*\bCopyright\b[^\n]*\n(?:[ \t]*;;[^\n]*\n)*?[ \t]*;;[^\n]*SUCH DAMAGE\.[^\n]*/y;
function watRanges(text) {
	const out = [];
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '"') { for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++; }
		else if (c === ';' && text[i + 1] === ';') {
			WAT_NOTICE.lastIndex = i;
			let e = WAT_NOTICE.test(text) ? WAT_NOTICE.lastIndex : text.indexOf('\n', i); if (e < 0) e = text.length; out.push([i, e]); i = e - 1;
		}
		else if (c === '(' && text[i + 1] === ';') {
			let depth = 1, j = i + 2;
			for (; j < text.length && depth; j++) { if (text[j] === ';' && text[j + 1] === ')') { depth--; j++; } else if (text[j] === '(' && text[j + 1] === ';') { depth++; j++; } }
			out.push([i, j]); i = j - 1;
		}
	}
	return out;
}
function parses(text) { return parseJs(text, 'module', false) !== null; }
const JS_CODE_NODE = new Set(['VariableDeclaration', 'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ClassDeclaration',
	'ImportDeclaration', 'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration', 'ForStatement', 'ForOfStatement',
	'ForInStatement', 'WhileStatement', 'DoWhileStatement', 'IfStatement', 'TryStatement', 'SwitchStatement', 'ReturnStatement',
	'ThrowStatement', 'AssignmentExpression', 'NewExpression']);
const URL_SCHEME = /^(?:https?|ftp|file|data|mailto|wss?|tel|blob|about|javascript)$/i;
const HTML_TAG = /<(?:!doctype\b|\?xml\b|\/[a-z][a-z0-9:-]*\s*>|(?:meta|link|img|input|br|hr|script|style|html|head|body|div|span|p|a|form|section|main|header|footer|nav|ul|ol|li|table|tr|td|th|h[1-6]|svg|path|g|rect|circle|iframe|button|label|pre|code)\b)/i;
const NON_CSS_LEAD = /^(?:struct|fn|function|class|if|for|while|switch|const|let|var|return|export|import|type|interface|enum)\b/;
const SHADER = /gl_|@fragment|@vertex|@compute|\bvec[234]<?f?\b|\bprecision\s+\w+p\s+float|texture2D|textureSample|\bfn\s+\w+\(/;
const isHtmlTemplate = cooked => {
	const lead = cooked.replace(/^[\s_]*(?:<!--[\s\S]*?-->[\s_]*)*/, '');
	return /^<!doctype\b|^<\?xml\b|^<[a-z][a-z0-9:-]*(?=[\s/>])/i.test(lead) && HTML_TAG.test(lead);
};
function cookTemplate(quasis, text, raw = false) {
	let cooked = '';
	const starts = [], ends = [];
	const push = (ch, a, b) => { for (let k = 0; k < ch.length; k++) { cooked += ch[k]; starts.push(a); ends.push(b); } };
	quasis.forEach((q, qi) => {
		const slice = text.slice(q.start, q.end);
		for (let i = 0; i < slice.length; i++) {
			const a = q.start + i, c = slice[i];
			if (c === '\r') { if (slice[i + 1] === '\n') i++; push('\n', a, q.start + i + 1); }
			else if (!raw && c === '\\' && i + 1 < slice.length) {
				const n = slice[++i];
				if (n === '\n') continue;
				if (n === '\r') { if (slice[i + 1] === '\n') i++; continue; }
				const esc = {n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', '0': '\0'}[n];
				if (esc !== undefined) push(esc, a, q.start + i + 1);
				else if (n === 'x' && /^[0-9a-fA-F]{2}/.test(slice.slice(i + 1, i + 3))) { push(String.fromCharCode(parseInt(slice.slice(i + 1, i + 3), 16)), a, q.start + i + 3); i += 2; }
				else if (n === 'u' && slice[i + 1] === '{') {
					const end = slice.indexOf('}', i + 2);
					if (end > i + 2) { push(String.fromCodePoint(parseInt(slice.slice(i + 2, end), 16)), a, q.start + end + 1); i = end; }
					else push(n, a, q.start + i + 1);
				} else if (n === 'u' && /^[0-9a-fA-F]{4}/.test(slice.slice(i + 1, i + 5))) { push(String.fromCharCode(parseInt(slice.slice(i + 1, i + 5), 16)), a, q.start + i + 5); i += 4; }
				else push(n, a, q.start + i + 1);
			} else push(c, a, a + 1);
		}
		if (qi < quasis.length - 1) push('_', -1, -1);
	});
	return {cooked, starts, ends};
}
function looksLikeJs(ast) {
	if (!ast.body.length) return false;
	let hasCode = false, hasUrl = false;
	const walk = node => {
		if (!node || typeof node.type !== 'string' || hasUrl) return;
		if (node.type === 'LabeledStatement' && URL_SCHEME.test(node.label.name)) { hasUrl = true; return; }
		if (JS_CODE_NODE.has(node.type) || (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression')) hasCode = true;
		for (const key in node) { const v = node[key]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v); }
	};
	walk(ast);
	return hasCode && !hasUrl;
}
function cssTemplateRanges(cooked) {
	if (!cooked.includes('/*') || SHADER.test(cooked)) return null;
	let ranges;
	try { ranges = cssRanges(cooked); } catch { return null; }
	if (!ranges.length) return null;
	let stripped = '', at = 0;
	for (const [a, b] of ranges) { stripped += cooked.slice(at, a); at = b; }
	const s = (stripped + cooked.slice(at)).trim();
	if (!s || NON_CSS_LEAD.test(s) || !/^(?:@[a-z-]+|[:.*#[a-z_-][^{;]*)\{/i.test(s) || !/[};]$/.test(s)) return null;
	let depth = 0, blocks = 0;
	for (let i = 0; i < s.length; i++) {
		const c = s[i];
		if (c === '"' || c === "'") { for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++; continue; }
		if (c === '{') { depth++; blocks++; } else if (c === '}' && --depth < 0) return null;
	}
	return depth === 0 && blocks && /\{[^{}]*(?:--|[a-z-]+)\s*:\s*[^;{}]+/i.test(s) ? ranges : null;
}
function templateRanges(quasis, text, raw = false) {
	if (!quasis.some(q => /\/\/|\/\*|<!--/.test(text.slice(q.start, q.end)))) return [];
	const {cooked, starts, ends} = cookTemplate(quasis, text, raw);
	let inner = [];
	if (isHtmlTemplate(cooked)) {
		try { inner = htmlRanges(cooked); } catch { return []; }
	} else {
		const parsed = parseJs(cooked, 'module', false);
		if (parsed && looksLikeJs(parsed.ast)) inner = [...parsed.comments, ...astTemplateRanges(parsed.ast, cooked)];
		else inner = cssTemplateRanges(cooked) || [];
	}
	const out = [];
	for (const [a, b] of inner) {
		if (a >= b) continue;
		let crosses = false;
		for (let k = a; k < b; k++) if (starts[k] < 0) { crosses = true; break; }
		if (!crosses) out.push([starts[a], ends[b - 1]]);
	}
	return out;
}
const templateRangeCache = new WeakMap();
export function astTemplateRanges(ast, text) {
	if (!text.includes('`')) return [];
	const cached = templateRangeCache.get(ast);
	if (cached) return cached;
	const out = [];
	const walk = node => {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'TaggedTemplateExpression') {
			out.push(...templateRanges(node.quasi.quasis, text, text.slice(node.tag.start, node.tag.end) === 'String.raw'));
			walk(node.tag); node.quasi.expressions.forEach(walk); return;
		}
		if (node.type === 'TemplateLiteral') {
			out.push(...templateRanges(node.quasis, text));
			node.expressions.forEach(walk); return;
		}
		for (const key in node) { if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue; const v = node[key]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v); }
	};
	walk(ast);
	templateRangeCache.set(ast, out);
	return out;
}
function htmlRanges(text) {
	const out = [], shift = (ranges, by) => ranges.map(([a, b]) => [a + by, b + by]);
	const tag = /<!--[\s\S]*?-->|<(script|style|textarea)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
	for (const m of text.matchAll(tag)) {
		if (!m[1]) { out.push([m.index, m.index + m[0].length]); continue; }
		const at = m.index + m[0].indexOf('>') + 1, name = m[1].toLowerCase();
		const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[2])?.[1].toLowerCase();
		if (name === 'style') out.push(...shift(cssRanges(m[3]), at));
		else if (name === 'script' && (!type || /^(module|text\/javascript|application\/javascript)$/.test(type))) out.push(...shift(jsRanges(m[3]), at));
		else if (name === 'script' && type === 'text/plain' && parses(m[3])) out.push(...shift(jsRanges(m[3]), at));
	}
	return out;
}
const RANGES = {js: jsRanges, ts: text => cLike(text, {js: true}), nest: text => cLike(text, {nest: true}), c: text => cLike(text),
	rust: rustRanges, go: text => goRanges(text), gomod: text => goRanges(text, {block: false}), dart: dartRanges, php: phpRanges,
	md: mdRanges, py: pyRanges, hashline: hashlineRanges, css: cssRanges, html: htmlRanges, hash: hashRanges, wat: watRanges};

const GRANT = new RegExp([
	'Permission is hereby granted', 'Redistribution and use in source and binary forms', 'Licensed under the Apache License',
	'is licensed under the', 'released under the GUST Font License', 'GUST Font License', 'SIL Open Font License', 'LaTeX Project Public License',
	'This program is free software', 'under the terms of the GNU (?:Affero |Lesser )?General Public License', 'This Source Code Form is subject to the terms of the Mozilla Public',
	'Mozilla Public License,? (?:Version|v\\.?) ?2\\.0', 'THE SOFTWARE IS PROVIDED .AS IS.',
].join('|'), 'i');
const NOTICES = /^(?:\/\*+!?|<!--)[ \t]*Third-party notices\b|Additional terms under GNU AGPLv3 section 7/;
function kept(comment) {
	if (/^\/\*\*[\s\S]*?^\s*\*\s*Plugin Name:/m.test(comment)) return comment;
	if (MARKER.test(comment.trim()) || GRANT.test(comment.replace(/["“][^"”\n]*["”]/g, '')) || ((NOTICES.test(comment) || comment.startsWith('/*!')) && (LICENSE.test(comment) || /\b(?:MIT|ISC|BSD|Apache|MPL|GPL|AGPL|OFL|CC0)\b/.test(comment)))) return comment;
	if (!LICENSE.test(comment)) return null;
	const lines = comment.split('\n');
	if (lines.length <= 3) return comment;
	const open = /^(\/\*+!?|<!--|\(;|#|\/\/|;;)/.exec(comment)?.[1] || '', close = /(\*\/|-->|;\))$/.exec(comment)?.[1] || '';
	const body = lines.filter(line => LICENSE.test(line)).map(line => line.replace(/^\s*(\/\*+!?|<!--|\(;|\*)?\s?/, '').replace(/\s*(\*\/|-->|;\))$/, ''));
	return open + ' ' + body.join(close ? ' ' : '\n' + open + ' ') + (close ? ' ' + close : '');
}

export function stripOwn(rel, text) {
	const kind = kindOf(rel);
	if (!kind) return text;
	let out = '', at = 0;
	for (const [start, end] of RANGES[kind](text, rel).sort((a, b) => a[0] - b[0])) {
		if (start < at) continue;
		const keep = kept(text.slice(start, end));
		if (keep !== null) { out += text.slice(at, start) + keep; at = end; continue; }
		const ls = text.lastIndexOf('\n', start - 1) + 1, le = text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end);
		const aloneBefore = ls >= at && !/\S/.test(text.slice(ls, start)), aloneAfter = !/\S/.test(text.slice(end, le));
		if (aloneBefore && aloneAfter) { out += text.slice(at, ls); at = Math.min(text.length, le + 1); }
		else if (aloneAfter) { out += text.slice(at, start).replace(/[ \t]+$/, ''); at = end; }
		else { out += text.slice(at, start) + (text.slice(start, end).includes('\n') ? '\n' : ' '); at = end; }
	}
	return out + text.slice(at);
}

function shaderComments(text) {
	if (!text.includes('`')) return [];
	const parsed = parseJs(text);
	if (!parsed) return [];
	const out = [];
	const walk = node => {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'TemplateLiteral') {
			const joined = node.quasis.map(quasi => quasi.value.raw).join('_');
			if (SHADER.test(joined) && !isHtmlTemplate(joined) && !parseJs(joined, 'module', false))
				for (const quasi of node.quasis) for (const m of text.slice(quasi.start, quasi.end).matchAll(/(?<![:\\])\/\/[^\n]*|\/\*[\s\S]*?\*\//g)) out.push([quasi.start + m.index, quasi.start + m.index + m[0].length]);
		}
		for (const key in node) { const value = node[key]; if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value.type === 'string') walk(value); }
	};
	walk(parsed.ast);
	return out;
}
export function ownCommentHits(rel, text) {
	const kind = kindOf(rel);
	if (!kind) return [];
	let ranges;
	try { ranges = RANGES[kind](text, rel); } catch (error) { return [{path: rel, line: 1, text: 'unreadable: ' + error.message}]; }
	const seen = new Set(ranges.map(([a]) => a));
	const shaders = kind === 'js' ? shaderComments(text).filter(([a]) => !seen.has(a)) : [];
	return [...ranges.filter(([a, b]) => kept(text.slice(a, b)) !== text.slice(a, b)), ...shaders]
		.sort((a, b) => a[0] - b[0])
		.map(([a, b]) => ({path: rel, line: text.slice(0, a).split('\n').length, text: text.slice(a, Math.min(b, a + 100)).split('\n')[0]}));
}

function files(root, dir = '') {
	const out = [];
	for (const entry of readdirSync(join(root, dir), {withFileTypes: true})) {
		const rel = dir ? dir + '/' + entry.name : entry.name;
		if (entry.name === '.git' || entry.name === 'node_modules') continue;
		if (entry.isDirectory()) out.push(...files(root, rel));
		else if (entry.isFile() && kindOf(rel)) out.push(rel);
	}
	return out;
}

const DIGEST = /(?:sha(?:256|384|512)-)?([A-Za-z0-9+/]{43}=?|[A-Za-z0-9+/]{64}|[0-9a-f]{64}|[0-9a-f]{96})(?![A-Za-z0-9+/])/g;
function everyFile(root, dir = '') {
	const out = [];
	for (const entry of readdirSync(join(root, dir), {withFileTypes: true})) {
		const rel = dir ? dir + '/' + entry.name : entry.name;
		if (entry.name === '.git' || entry.name === 'node_modules') continue;
		if (entry.isDirectory()) out.push(...everyFile(root, rel)); else if (entry.isFile()) out.push(rel);
	}
	return out;
}
export function pinDigests(...roots) {
	const pins = new Set();
	for (const root of roots) for (const rel of everyFile(root)) {
		if (!/\.(json|m?js|cjs|ts|html?|txt|tsv|toml|ya?ml|sha256|sri)$|(^|\/)(SHA256SUMS|PIN)[^/]*$/.test(rel) || statSync(join(root, rel)).size > 64 << 20) continue;
		for (const m of readFileSync(join(root, rel), 'latin1').matchAll(DIGEST)) pins.add(m[1].replace(/=$/, ''));
	}
	return pins;
}
const digestsOf = bytes => ['sha256', 'sha384'].flatMap(name => { const d = createHash(name).update(bytes).digest(); return [d.toString('base64').replace(/=$/, ''), d.toString('hex')]; });
export const isPinned = (bytes, pins) => digestsOf(bytes).some(digest => pins.has(digest));
export function stripOwnTree(root, {skip = () => false, pins = pinDigests(root)} = {}) {
	const report = {files: 0, changed: 0, pinned: 0};
	for (const rel of files(root)) {
		if (skip(rel)) continue;
		const path = join(root, rel), bytes = readFileSync(path);
		if (isPinned(bytes, pins)) { report.pinned++; continue; }
		const text = bytes.toString('utf8'), out = stripOwn(rel, text);
		report.files++;
		if (out !== text) { writeFileSync(path, out); report.changed++; }
	}
	return report;
}
const WHOLE_DIGEST = /^(?:sha384-)?([A-Za-z0-9+/]{64})$/;
export function pinDrift(root) {
	const all = everyFile(root), byPath = new Map();
	const record = (path, digest) => {
		const m = typeof path === 'string' && typeof digest === 'string' && WHOLE_DIGEST.exec(digest);
		if (!m || !/^[\w@.+-]+(\/[\w@.+-]+)*\.[\w]+$/.test(path.replace(/^\.?\//, ''))) return;
		const key = path.replace(/^\.?\//, '');
		(byPath.get(key) || byPath.set(key, new Set()).get(key)).add(m[1].replace(/=$/, ''));
	};
	const walk = value => {
		if (Array.isArray(value)) {
			if (value.length === 3 && typeof value[1] === 'number') record(value[0], value[2]);
			value.forEach(walk);
		} else if (value && typeof value === 'object') {
			const path = value.path ?? value.file ?? value.name, digest = value.sri ?? value.integrity;
			record(path, digest);
			Object.values(value).forEach(walk);
		}
	};
	for (const rel of all) if (rel.endsWith('.json')) { try { const record = JSON.parse(readFileSync(join(root, rel), 'utf8')); if (record?.schema !== 'rapier-linux/1') walk(record); } catch {   } }
	for (const rel of all) if (/\.(m?js|html?)$/.test(rel) && kindOf(rel))
		for (const m of readFileSync(join(root, rel), 'utf8').matchAll(/\bsri:\s*['"]([A-Za-z0-9+/]{64})['"][^{}]{0,300}?\burl:\s*['"][^'"]*\/([^'"/]+)['"]/g)) record(m[2], m[1]);
	const drift = [];
	for (const [path, digests] of byPath) {
		const found = all.filter(rel => rel === path || rel.endsWith('/' + path));
		if (found.length && !found.some(rel => digestsOf(readFileSync(join(root, rel))).some(digest => digests.has(digest))))
			drift.push({path: found[0], text: 'pinned bytes changed (' + found.length + ' file(s) at ' + path + ' match none of ' + digests.size + ' pinned digest(s))'});
	}
	return drift;
}
export function ownCommentFindings(root) {
	return files(root).flatMap(rel => ownCommentHits(rel, readFileSync(join(root, rel), 'utf8')));
}

export function noticeOwnComments(root, name) {
	const drift = pinDrift(root);
	if (drift.length) throw new Error(name + ': ' + drift.length + ' pinned files of the staged tree no longer match their pins; nothing is pushed:\n' + drift.map(hit => '  ' + hit.path + '\t' + hit.text).join('\n'));
	const hits = ownCommentFindings(root);
	if (!hits.length) return hits;
	const byFile = new Map();
	for (const hit of hits) byFile.set(hit.path, (byFile.get(hit.path) || 0) + 1);
	const list = [...byFile].sort((a, b) => b[1] - a[1]).map(([path, count]) => '  ' + count + '\t' + path + '\t' + hits.find(hit => hit.path === path).text);
	console.log('NOTICE ' + name + ': ' + hits.length + ' comments of ours in ' + byFile.size + ' files, check before it goes public:\n' + list.join('\n'));
	return hits;
}
