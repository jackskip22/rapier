// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {formatColorRun} from '../spec/md-marks.mjs';
import {unpackGroup} from './packed-group.mjs';
import {matchedWords, fileFinder, markupPlaces, namesAt, readWords, scriptPlaces, syntax, wordTable} from './words.mjs';
import {koreanScript, koreanWords} from './korean.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORD_LANGUAGES = Object.freeze({ko: 'korean', ja: 'japanese'});
const QUIET = /worker|-styles\.json$|^dompurify|^turndown|^gpu-lexer|codecs|markdown-binding|^rapier-part-agent-shared|^rapier-part-(?:jxl\w*|acorn|mediabunny|fonts|ocr)(?:-shared)?\.js$/;
const SEEN = {'rapier-part-agent.js': ['editor/will.js', 'editor/agent-bar.js', 'agent/presence.js']};
const COUNTED = new Set(['paragraph', 'heading', 'list item', 'task item', 'table row', 'code block', 'code change', 'code fence', 'spacing', 'section', 'table', 'quote', 'rule', 'picture', 'image', 'footnote', 'declaration', 'function', 'variable', 'comment', 'list', 'block', 'cell', 'html', 'math']);
export const WRITTEN_OUTSIDE = ['Signed text put back', 'Signature waits'];
const hash = (value, algorithm = 'sha256', form = 'hex') => createHash(algorithm).update(value).digest(form);

export function pageSpans(html, parts) {
	const spans = new Map(), read = text => {
		const {bytes} = unpackGroup(text);
		for (const [, name, offset, length] of text.matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g))
			if (!QUIET.test(name)) spans.set(name, Buffer.from(bytes).subarray(+offset, +offset + +length).toString('utf8'));
	};
	for (const match of html.matchAll(/<script type="application\/rapier-runtime" id="(?!rapier-codec-runtime|rapier-first-paint)[^"]+">\n([\s\S]*?)<\/script>/g)) read(match[1]);
	for (const part of parts) if (!/^(jxl|acorn|mediabunny|ocr)/.test(part.id)) read(String(part.body));
	return spans;
}
const WRITERS = /^((kit|spec|mcp|math)\/|interchange\/docx|notes\/backup-set\.|signature\/(pdf-writer|pdf-letters|signed-by|formats|box|detect|letter-slices)\.|draw\/font-format\.)/;
const KNOWN = /^(notes\/(sync-history|sync-provider-session|cloudflare-setup|import-enex)\.|draw\/water-gpu\.)/;
const KNOWN_NAMES = [[/./, /^(Rapier Notes|Android phone|Android tablet|Windows|Rapier|Google Play|App Store)$/], [/^family\//, /^(Watercolor|Archive)$/], [/^notes\/model\./, /^File\b/], [/^notes\/library\./, /^Note \{/], [/^signature\//, /^Signature$/]];
export const isShort = english => english.split(' | ').every(text => text.trim().split(/\s+/).length < 3 && !/[.!?…]$/.test(text.trim()));
export const isKept = (file, english) => !!file && (WRITERS.test(file) || isShort(english) && (KNOWN.test(file) || KNOWN_NAMES.some(([where, name]) => where.test(file) && name.test(english))));
const REVIEWED = resolve(ROOT, 'words/single-words.txt'), REVIEW = process.env.RAPIER_WORDS_REVIEW === '1';
export function welcomeWords(language) {
	const file = resolve(ROOT, 'words/welcome-' + language + '.md');
	return readFileSync(file, 'utf8').replace(/^\/\/ \[ios-split:ios\]\n[\s\S]*?^\/\/ \[\/ios-split:ios\]\n/gm, '').replace(/^\/\/ \[\/?ios-split:\w+\]\n/gm, '')
		.replace(/\{color:(#\w+)\|([^}]*)\}/g, (_, color, text) => formatColorRun(color, text)).replace(/\n$/, '');
}
export function welcomeOpening(blocks, language) {
	const inline = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, words, link) => '<a href="' + encodeURI(link) + '">' + words + '</a>').replace(/\*\*([^*]+)\*\*/g, '<strong data-rapier-strong="**">$1</strong>');
	const lines = welcomeWords(language).split('\n').filter(line => line.trim() && !/^!\[|^> \[!|^&nbsp;/.test(line)), next = () => lines.shift().replace(/^(#+|-|>) /, '').replace(/^<span [^>]*>|<\/span>$/g, '');
	return blocks.map((block, index) => {
		if (!index) { next(); return null; }
		if (/<img /.test(block.html || '')) return null;
		return block.html.replace(/<(h[1-6]|li|p)( [^>]*)?>([\s\S]*?)<\/\1>/g, (_, tag, attributes = '', held) => {
			const before = /^<span class="callout__label">[\s\S]*?<\/span><span [^>]*>[\s\S]*?<\/span>|^<span data-md-color[^>]*>/.exec(held)?.[0] || '';
			return '<' + tag + attributes + '>' + before + inline(next()) + (before.startsWith('<span data-md-color') ? '</span>' : '') + '</' + tag + '>';
		});
	});
}
const FOLDERS = ['editor', 'agent', 'draw', 'notes', 'layout', 'interchange', 'images', 'shell', 'signature', 'presets', 'diagrams', 'workspace', 'kit', 'spec', 'math', 'mcp', 'family', 'jxl'];
export const SHARED = {family: ['products', 'pro-state', 'video-trim'], workspace: ['sync-sqlite-source'],
	mcp: ['paired', 'editor-keys', 'page-door', 'live-session', 'live-admission', 'json-record', 'custody-wire', 'custody-recovery']};
function sourceFiles() {
	const held = {};
	for (const folder of FOLDERS) for (const name of SHARED[folder]?.map(name => name + '.mjs') ?? readdirSync(resolve(ROOT, folder)).sort()) if (/\.m?js$/.test(name) && !/\.test\./.test(name)) {
		const source = readFileSync(resolve(ROOT, folder, name), 'utf8');
		try { syntax(source); held[folder + '/' + name] = source; } catch (_) {}
	}
	return held;
}
export const PAGE_WORDS = 'dist/page-words.json';
let asks = null;
const keepAsks = () => { mkdirSync(resolve(ROOT, 'dist'), {recursive: true}); writeFileSync(resolve(ROOT, PAGE_WORDS), JSON.stringify(asks)); };
const askedOf = (table, list) => {
	const asked = new Set(), {find} = table, get = table.get.bind(table), note = row => { if (row) asked.add(row.english); return row; };
	table.get = key => note(get(key)); table.find = key => note(find(key));
	return said => { const low = new Set([...asked, ...said].map(text => text.toLowerCase())); return Object.keys(list).filter(text => low.has(text.toLowerCase())); };
};

export function wordFiles(html, parts, symbols, report = null, {opening = null, more = false} = {}) {
	const spans = pageSpans(html, parts), before = more && asks; asks = {};
	const finder = fileFinder(sourceFiles()), matched = new Set([...spans].filter(([name]) => name.endsWith('.js')).flatMap(([, source]) => [...matchedWords(source)]));
	const read = new Set(existsSync(REVIEWED) ? readFileSync(REVIEWED, 'utf8').split('\n').filter(Boolean) : []), unread = new Set();
	const made = Object.entries(WORD_LANGUAGES).map(([language, folder]) => {
		const list = readWords(language), table = wordTable(list), asked = askedOf(table, list), texts = [], known = new Map(), places = {}, thrown = new Set(), loose = new Set(), begun = new Set(), used = new Set();
		for (const [name, source] of spans) {
			const map = symbols[name], names = map?.sha256 === hash(source) ? namesAt(map) : null, tell = row => {
				if (!row.unknown && !row.piece && !row.markup && !row.half) loose.add(row.english);
				if (row.piece && row.whole.startsWith(row.english) && row.english.trim().includes(' ')) begun.add(row.english.trim());
				report?.({language, name, ...row});
			};
			const fileAt = name.endsWith('.js') ? finder(source) : null;
			const found = (name.endsWith('.html') ? markupPlaces(source, table, {report: tell}) : name.endsWith('.js')
				? scriptPlaces(source, table, {fileAt, names, matched, thrown: list => list.forEach(text => thrown.add(text)), report: tell}) : []).filter(([start, , , english]) => {
					if (!name.endsWith('.js')) return true;
					const file = fileAt(start);
					if (isKept(file, english) && !isShort(english)) english.split(' | ').forEach(key => loose.add(key));
					if (SEEN[name] && !SEEN[name].includes(file) || isKept(file, english)) return false;
					if (!isShort(english)) return true;
					const row = (file || name) + ' | ' + english;
					if (REVIEW) read.add(row); else if (!read.has(row)) { unread.add(row); return false; }
					return true;
				});
			if (!found.length) continue;
			const row = [source.length];
			let at = 0;
			for (const [start, end, text, english] of found) {
				if (!known.has(text)) { known.set(text, texts.length); texts.push(text); }
				row.push(start - at, end - start, known.get(text)); at = end;
				english.split(' | ').forEach(key => used.add(key));
			}
			places[name] = row;
		}
		const said = {};
		for (const [key, row] of table) if (typeof row.said === 'string' && (/^\u0000 [a-z][a-z ]*$/.test(key) || COUNTED.has(key.replace(/s$/, '')))) said[row.english] = row.said;
		for (const english of ['Signature', ...WRITTEN_OUTSIDE]) if (typeof table.get(english)?.said === 'string') said[english] = table.get(english).said;
		const counted = noun => { for (const key of [noun, noun.replace(/s$/, '')].flatMap(word => [word, word[0].toUpperCase() + word.slice(1)])) if (list[key]) return typeof list[key] === 'string' ? list[key] : list[key]['editor/compare-block.js'] ?? list[key]['']; };
		for (const noun of COUNTED) for (const word of [noun, noun + 's']) { const words = counted(word); if (words) said[word] = words; }
		for (const {english, said: words} of table.values()) if (typeof words === 'string' && (loose.has(english) || [...begun].some(text => english.startsWith(text)) || thrown.has(english.replace(/\{[a-z]\w*\}/g, '\u0000')))) said[english] = words;
		asks[language] = [...new Set([...(before?.[language] || []), ...asked([...Object.keys(said), ...COUNTED, ...[...COUNTED].map(noun => noun + 's')])])];
		const font = file => 'data:font/woff2;base64,' + readFileSync(resolve(ROOT, 'words', file)).toString('base64');
		const css = readFileSync(resolve(ROOT, 'words/' + folder + '.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n+/g, '\n').replace(/url\(([\w-]+\.woff2)\)/g, (_, file) => 'url(' + font(file) + ')').trim();
		const body = Buffer.from(JSON.stringify({language, css, places, texts, said, welcome: welcomeWords(language), view: {part: 'rapier-part-jxl.js', script: koreanScript([], ['all', 'web'], koreanWords(language), language)}}));
		const first = opening && Buffer.from(JSON.stringify(welcomeOpening(opening, language)));
		return {language, ...(first ? {opening: {name: 'words/' + language + '-opening-' + hash(first).slice(0, 16) + '.json', bytes: first, integrity: 'sha384-' + hash(first, 'sha384', 'base64')}} : {}), name: 'words/' + language + '-' + hash(body).slice(0, 16) + '.json', bytes: body, integrity: 'sha384-' + hash(body, 'sha384', 'base64'), count: used.size, places: Object.values(places).reduce((sum, row) => sum + (row.length - 1) / 3, 0), thrown: Object.keys(said).length};
	});
	keepAsks();
	if (REVIEW) writeFileSync(REVIEWED, [...read].sort().join('\n') + '\n');
	if (unread.size) console.warn('[build] ' + unread.size + ' single words stay English until they are read (words/single-words.txt; RAPIER_WORDS_REVIEW=1 writes them in):\n  ' + [...unread].sort().join('\n  '));
	return made;
}
export function earlyWords(language, texts, files = []) {
	const list = readWords(language), table = wordTable(list), asked = askedOf(table, list), own = Object.assign({}, ...['all', 'web'].map(group => koreanWords(language)[group])), said = {};
	for (const text of texts) {
		const row = table.find(text), words = own[text] ?? (row && !row.holes.length ? typeof row.said === 'string' ? row.said : row.said[files.find(file => row.said[file])] ?? row.said[''] : null);
		if (words && words !== text) said[text] = words;
	}
	const more = asks?.[language] && asked([]).filter(text => !asks[language].includes(text));
	if (more?.length) { asks[language].push(...more); keepAsks(); }
	return said;
}
export {wordsMeta} from './words-meta.mjs';
