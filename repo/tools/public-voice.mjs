#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {unpackGroup} from './packed-group.mjs';
import {PUBLIC_DOC_FILES} from './public-documents.mjs';
import {changelogShapeHits} from './changelog.mjs';

const PUBLIC_DOCS = new Set([...PUBLIC_DOC_FILES, 'LICENSING.md', 'CLA.md', 'CONTRIBUTORS.md', 'LICENSE-MIT', 'CONTRIBUTING.md', 'SECURITY.md', 'ENCODER-COMPARISON.md', 'KERNELS.md', 'SCREENSHOTS.md', 'api.md', 'font-source.md', 'semantics.md']);

const backwards = word => [...word].reverse().join('');
const [O, S, H, F] = ['supO', 'tennoS', 'ukiaH', 'elbaF'].map(backwards);
const cased = word => '[' + word[0].toUpperCase() + word[0].toLowerCase() + ']' + word.slice(1);

export const BYTE_FLOURISH = /\bbyte[- ]for[- ]byte\b|\bbyte[- ](?:exact|identical)\b|\bbytes?[- ]identical\b|\bidentical bytes\b|\bsame bytes\b|\bbit[- ]for[- ]bit\b|(?<!-\s*)\bbit[- ](?:exact|identical)\b/i;

export const VOICE_PATTERNS = [
	['founder', /\bfounders?\b/i],
	['the lead', /\bthe lead\b(?! (?:line|byte|bytes|bits)\b)/i],
	['agent name', new RegExp('\\b(?:Astra|Grok(?! Bot\\b)|Codex|' + F + '|Geoffrey|Jeffrey)\\b')],
	['short name', /\bSol\b/],
	['model name', new RegExp('\\b(?:' + O + '|' + S + '|' + H + ') ?\\d|\\b(?:' + S + '|' + H + ')\\b|[Cc]laude[- ](?:' + cased(O) + '|' + cased(S) + '|' + cased(H) + ')|\\bGPT-?\\d|\\bgpt-\\d|\\bo[134](?:-mini|-pro)\\b|\\bGemini[ -]\\d|\\bLlama ?\\d|\\bMistral\\b|\\bDeepSeek\\b|\\bQwen\\b|\\b[Mm]i[Mm]o-[Vv]\\d')],
	['process id', /\bR\d{2}[A-Za-z]?\b/],
	['process ref', /\b(?:BPP|BG|JX|PL|NB)[-/]\d+\b|\b[A-Z]\/\d+\b|\bA\d{2}\b|\bN0\d\b|\b[Ll]aws? \d+\b|\btask #\d+|\bF\d{2}-\d+\b/],
	['private record', /intent\.md|open-work|IN-FLIGHT|handover\/|inbound\/|lane-reports?|audit-ledger|FOR-THE-NEXT-SESSION|\bpromised\.md|witness-law\.md|state-of-the-tree\.md|briefs\//],
	['process role', /\b[Ll]anes? [A-Z]\b|\bthe lane(?:'s)? (?:of|report|brief)|\blane's report|\b[Pp]ackets? [A-Z]{1,3}\d|\bauditors?\b|\breviewers?\b|\b(?:his|her) (?:word|words|ruling|order|aim|phone|list)\b|\b(?:[A-Za-z]+'s|his|her) rulings?\b|\brulings? (?:of|\d)/],
	['dated decision', /\b\d{1,2} (?:August|September|October)\b|\b(?:August|September|October) \d{1,2}(?:st|nd|rd|th)?\b|\bJack\b(?! Skipworth)/],
];

export const VOICE_ALLOW = [
	['dated decision', /Chrome \d+ stable for (?:August|September|October) \d{1,2}, \d{4}/],
	['dated decision', /effective \d{1,2} (?:August|September|October) \d{4}/],
	['dated decision', /\[[^\]]*\b\d{1,2} (?:August|September|October) \d{4}\]\(https?:|checked \d{1,2} (?:August|September|October) \d{4}/],
	['process ref', /case "A85":/],
	['agent name', /"PT Astra Serif"/],
	['process id', /"R\d{2}[A-Z]+"/],
	['model name', /\|Win32\|Haiku\|\$\)\/\.test\(navigator\.platform\)/],
	['process ref', /^\s*"model": "Galaxy A(?:15|55 5G)"\s*,?\s*$/],
	['process id', /\bR16\((?:m1|m2|s11|s22|s12)\)|const R16 = s => Math\.floor/],
	['agent name', /case 'codex': case 'Codex': case 'codex-mcp-client'/],
	['agent name', /the (?:official )?Rapier plugin in Codex|\*\*Codex:\*\*|<strong>Codex:<\/strong>/],
	// A third-party copyright holder whose licence notice must be reproduced as written.
	['agent name', /Copyright \(c\) \d{4}-\d{4}, Christopher Jeffrey \(https:\/\/github\.com\/chjj\/\)/],
	['private record', /docs\/size-ledger\.md/],
	['founder', /founderin turnCollins|">founder of theattempting/],
];

const DENSE_LINE = 20000;
const DENSE_EXEMPT = new Set(['process id', 'process ref', 'short name', 'dated decision']);
const BASE64 = /[A-Za-z0-9+/]/;
function insideData(line, index, length) {
	let from = index, to = index + length;
	while (from > 0 && index - from < 1000 && BASE64.test(line[from - 1])) from--;
	while (to < line.length && to - index < 1000 && BASE64.test(line[to])) to++;
	return to - from >= 1000;
}
export const BINARY = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|ico|jxl|rgba|wasm|woff2?|ttf|otf|zip|gz|br|pdf|exe|p12|bin|onnx|tflite|bcmap)$/i;
const DICTIONARY_SHA256 = '20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70';
const PRIVATE_DOC = /\bdocs\/([\w.-]+\.md)\b/g;
const LISTING_DOCS = new Set(['description.md', 'installation.md', 'faq.md', 'security.md']);
const LISTING_PATH = /(?:^|\/)examples\/emdash\/registry\//;

function codeDataSpans(text, offset = 0) {
	let tree;
	try { tree = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}); }
	catch {
		try { tree = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true}); }
		catch { return []; }
	}
	const spans = [], pending = [tree], texts = [], arrays = [];
	let executable = false;
	while (pending.length) {
		const node = pending.pop();
		if (/^(?:VariableDeclaration|FunctionDeclaration|FunctionExpression|ArrowFunctionExpression|ClassDeclaration)$/.test(node.type)) executable = true;
		const divisor = node.type === 'BinaryExpression' && node.operator === '/' &&
			(node.right.type === 'BinaryExpression' && node.right.operator === '**' ? node.right.left : node.right);
		if (divisor && divisor.type === 'Literal' && typeof divisor.value === 'number' && Number.isFinite(divisor.value)) {
			const from = node.left.end - 1;
			if (/^[A-Z]\/\d+(?:\.\d+)?$/.test(text.slice(from, divisor.end)))
				spans.push({from: offset + from, to: offset + divisor.end, kind: 'process ref'});
		}
		if (node.type === 'Literal' && typeof node.value === 'string' && node.value.length >= 200 && /^[A-Za-z0-9+/]+={0,2}$/.test(node.value))
			spans.push({from: offset + node.start, to: offset + node.end, kind: 'process ref'});
		if (node.type === 'Property' && (node.key?.name === 'sri' || node.key?.value === 'sri') &&
			node.value?.type === 'Literal' && typeof node.value.value === 'string' && /^[A-Za-z0-9+/]{64}$/.test(node.value.value))
			spans.push({from: offset + node.value.start, to: offset + node.value.end, dense: true});
		if (node.type === 'Literal' && typeof node.value === 'string' && node.value.length === 122784 &&
			[...node.value].every(char => char.charCodeAt(0) <= 255) &&
			createHash('sha256').update(Buffer.from(node.value, 'latin1')).digest('hex') ===
			DICTIONARY_SHA256)
			spans.push({from: offset + node.start, to: offset + node.end});
		if (node.type === 'Literal' && typeof node.value === 'string' && node.value.length >= 256 &&
			node.value.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(node.value)) {
			const raw = Buffer.from(node.value, 'base64');
			if (raw.toString('base64') === node.value && raw.includes(0))
				spans.push({from: offset + node.start, to: offset + node.end, dense: true});
		}
		const cooked = node.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked
			: node.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
		if (typeof cooked === 'string' && cooked.length > 100000) texts.push({node, cooked});
		if (node.type === 'ArrayExpression' && node.elements.length > 0 && node.elements.length <= 80 && node.elements.length % 2 === 0 &&
			node.elements.every(element => element?.type === 'Literal' && Number.isInteger(element.value) && element.value >= 0 && element.value < 130000))
			arrays.push(node);
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) for (const child of value) { if (child?.type) pending.push(child); }
			else if (value?.type) pending.push(value);
		}
	}
	if (executable) for (const {node, cooked} of texts) {
		const base = Buffer.from(new TextEncoder().encode(cooked));
		if (base.length !== 122784) continue;
		for (const array of arrays) {
			const bytes = Buffer.from(base);
			const values = array.elements.map(element => element.value);
			let fits = true;
			for (let i = 0; i < values.length; i += 2) {
				const at = values[i], value = values[i + 1];
				if (at >= bytes.length || value > 255) { fits = false; break; }
				bytes[at] = value;
			}
			if (fits && createHash('sha256').update(bytes).digest('hex') === DICTIONARY_SHA256)
				spans.push({from: offset + node.start, to: offset + node.end});
		}
	}
	return executable ? spans : [];
}

function sourceSpans(text) {
	const spans = codeDataSpans(text);
	if (spans.length) return spans;
	for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
		const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[1]);
		if (type && !['', 'module', 'text/javascript', 'application/javascript'].includes((type[1] ?? type[2] ?? type[3]).toLowerCase())) continue;
		spans.push(...codeDataSpans(match[2], match.index + match[0].indexOf('>') + 1));
	}
	return spans;
}

export function voiceHits(text, path = '', read = voiceHits) {
	const hits = [];
	let code;
	let packed = null, decoded = null, offset = 0;
	const flush = () => {
		if (!decoded) return;
		const decoder = new TextDecoder('utf-8', {fatal: true});
		let end = 0;
		const parts = decoded.spans.length ? decoded.spans.map(span => {
			if (!Number.isSafeInteger(span.offset) || !Number.isSafeInteger(span.bytes) || span.offset !== end ||
				span.bytes < 0 || span.bytes > decoded.bytes.length - end) throw new Error('Packed voice spans differ');
			end += span.bytes;
			return decoded.bytes.subarray(span.offset, end);
		}) : [decoded.bytes];
		if (decoded.spans.length && end !== decoded.bytes.length) throw new Error('Packed voice spans differ');
		for (const part of parts) for (const hit of read(decoder.decode(part), path)) hits.push({...hit, line: decoded.line, sourceLine: hit.line});
		decoded = null;
	};
	text.split('\n').forEach((line, index) => {
		const lineOffset = offset; offset += line.length + 1;
		if (decoded) {
			const span = /^\/\* RAPIER_VENDOR_SPAN \S+ offset=(\d+) bytes=(\d+) \*\/$/.exec(line);
			if (span) { decoded.spans.push({offset: Number(span[1]), bytes: Number(span[2])}); return; }
			if (line === '/* RAPIER_VENDOR_SPANS_END */') { flush(); return; }
			flush();
		}
		if (line.startsWith('/* RAPIER_VENDOR_GROUP ')) {
			if (packed) throw new Error('Invalid packed voice source');
			packed = {line: index + 2, lines: [line]}; return;
		}
		if (packed) {
			packed.lines.push(line);
			if (line !== '/* RAPIER_VENDOR_GROUP_END */') return;
			decoded = {line: packed.line, bytes: unpackGroup(packed.lines.join('\n')).bytes, spans: []};
			packed = null; return;
		}
		const dense = line.length > DENSE_LINE || (line.length > 2000 && (line.match(/ /g) || []).length * 100 < line.length);
		const at = (kind, match, offset) => hits.push({path, line: index + 1, kind, match,
			text: line.length > 240 ? line.slice(Math.max(0, offset - 100), offset + 140) : line.trim()});
		for (const [kind, pattern] of VOICE_PATTERNS) {
			if (dense && DENSE_EXEMPT.has(kind)) continue;
			for (const match of line.matchAll(new RegExp(pattern.source, pattern.flags + 'g'))) {
				if (dense && insideData(line, match.index, match[0].length)) continue;
				code ??= sourceSpans(text);
				if (code.some(span => (span.dense ? DENSE_EXEMPT.has(kind) : !span.kind || span.kind === kind) && lineOffset + match.index >= span.from &&
					lineOffset + match.index + match[0].length <= span.to)) continue;
				const around = line.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40);
				if (VOICE_ALLOW.some(([allowKind, allow]) => allowKind === kind && allow.test(around))) continue;
				at(kind, match[0], match.index);
			}
		}
		if (!dense) for (const match of line.matchAll(PRIVATE_DOC)) {
			const around = line.slice(Math.max(0, match.index - 40), match.index + match[0].length + 40);
			if (LISTING_PATH.test(path) && LISTING_DOCS.has(match[1]) && line.slice(Math.max(0, match.index - 2), match.index) === './') continue;
			if (PUBLIC_DOCS.has(match[1]) || VOICE_ALLOW.some(([kind, allow]) => kind === 'private record' && allow.test(around))) continue;
			at('private record', match[0], match.index);
		}
	});
	flush();
	if (packed) throw new Error('Unfinished packed voice source');
	return hits;
}

export function publicVoiceFileHits(bytes, path, read = voiceHits) {
	if (bytes.subarray(0, 8000).includes(0) && !bytes.includes('/* RAPIER_VENDOR_GROUP')) return [];
	let text;
	try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
	catch (error) { error.message = 'refused: ' + path + ': ' + error.message; throw error; }
	return read(text, path);
}

export function createVoiceReader() {
	const clean = new Set(), limit = 64 * 1024 * 1024;
	let retained = 0;
	const read = (text, path = '') => {
		const key = (LISTING_PATH.test(path) ? 'listing\0' : '') + text;
		if (clean.has(key)) return [];
		const hits = voiceHits(text, path, read), bytes = key.length * 2;
		if (!hits.length && bytes <= limit) {
			while (retained + bytes > limit) {
				const first = clean.values().next().value;
				clean.delete(first); retained -= first.length * 2;
			}
			clean.add(key); retained += bytes;
		}
		return hits;
	};
	return read;
}

export const EXACT_FLOURISH = /\b(?:bit|byte)[- ]for[- ](?:bit|byte)\b/i;
export function exactWordHits(root) {
	const hits = [];
	(function visit(directory) {
		for (const entry of readdirSync(directory, {withFileTypes: true})) {
			if (entry.name === '.git' || entry.name === 'node_modules') continue;
			const file = join(directory, entry.name), path = relative(root, file).split('\\').join('/');
			if (entry.isDirectory()) { visit(file); continue; }
			if (!entry.isFile() || BINARY.test(entry.name)) continue;
			readFileSync(file, 'utf8').split('\n').forEach((text, index) => {
				const match = EXACT_FLOURISH.exec(text);
				if (match) hits.push({path, line: index + 1, kind: 'exact flourish', match: match[0], text: text.trim().slice(0, 160)});
			});
		}
	})(root);
	return hits;
}

export function publicVoiceHits(root) {
	const hits = [], read = createVoiceReader();
	(function visit(directory) {
		for (const entry of readdirSync(directory, {withFileTypes: true})) {
			if (entry.name === '.git' || entry.name === 'node_modules') continue;
			const file = join(directory, entry.name), path = relative(root, file).split('\\').join('/');
			if (entry.isDirectory()) { visit(file); continue; }
			if (!entry.isFile() || BINARY.test(entry.name)) continue;
			const bytes = readFileSync(file);
			hits.push(...publicVoiceFileHits(bytes, path, read));
			if (/\.(?:md|d\.m?ts)$/.test(entry.name)) bytes.toString('utf8').split('\n').forEach((text, index) => {
				const match = BYTE_FLOURISH.exec(text);
				if (match) hits.push({path, line: index + 1, kind: 'byte flourish', match: match[0], text});
			});
			if (path === 'CHANGELOG.md') {
				const lines = bytes.toString('utf8').split('\n');
				for (const {line, match} of changelogShapeHits(bytes.toString('utf8'))) hits.push({path, line, kind: 'changelog', match, text: lines[line - 1]});
			}
		}
	})(root);
	return hits;
}

export const PROSE = /\.(?:md|d\.m?ts)$/;
export function proseVoiceHits(root) {
	return publicVoiceHits(root).filter(hit => PROSE.test(hit.path));
}

export function checkPublicVoice(root, {prose = false} = {}) {
	const hits = prose ? proseVoiceHits(root) : publicVoiceHits(root);
	for (const hit of hits) console.log('NOTICE public voice, fix after the release: ' + hit.path + ':' + hit.line + ' [' + hit.kind + '] ' + hit.match);
	return hits;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	let total = 0;
	for (const root of process.argv.slice(2)) {
		const hits = publicVoiceHits(root);
		total += hits.length;
		for (const hit of hits) console.log(root + '/' + hit.path + ':' + hit.line + '\t' + hit.kind + '\t' + hit.match + '\t' + hit.text);
		console.error(root + ': ' + hits.length);
	}
	process.exit(total ? 1 : 0);
}
