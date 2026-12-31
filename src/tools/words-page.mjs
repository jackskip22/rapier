// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {formatColorRun} from '../spec/md-marks.mjs';
import {unpackGroup} from './packed-group.mjs';
import {matchedWords, markupPlaces, namesAt, readWords, scriptFlow, scriptLiterals, scriptPlaces, syntax, wordTable} from './words.mjs';
import {koreanScript, koreanWords} from './korean.mjs';
import {atomicWriteFileSync, cachedCodeIdentity, cachedCodeIdentitySync, cachedStep, cachedStepSync, keepStep, keepStepSync, runtimeIdentity, runtimeIdentitySync, sha256, stepKey} from './build-cache.mjs';
import {runWorkerPool} from './build-worker.mjs';
import {webWelcome} from './native-only.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const WORD_LANGUAGES = Object.freeze({ko: 'korean', ja: 'japanese', zh: 'chinese', ru: 'russian'});
const QUIET = /worker|-styles\.json$|^dompurify|^turndown|^gpu-lexer|codecs|markdown-binding|^rapier-part-agent-shared|^rapier-part-(?:jxl\w*|acorn|mediabunny|fonts|ocr)(?:-shared)?\.js$/;
export const SEEN = {'rapier-part-agent.js': ['editor/will.js', 'editor/agent-bar.js', 'agent/presence.js']};
const COUNTED = new Set(['paragraph', 'heading', 'list item', 'task item', 'table row', 'code block', 'code change', 'code fence', 'spacing', 'section', 'table', 'quote', 'rule', 'picture', 'image', 'footnote', 'declaration', 'function', 'variable', 'comment', 'list', 'block', 'cell', 'html', 'math']);
const NOTE_COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'brown'];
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
	return webWelcome(readFileSync(file, 'utf8'))
		.replace(/\{color:(#\w+)\|([^}]*)\}/g, (_, color, text) => formatColorRun(color, text)).replace(/\n$/, '');
}
export function welcomeOpening(blocks, language) {
	const inline = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, words, link) => '<a href="' + encodeURI(link) + '">' + words + '</a>').replace(/\*\*([^*]+)\*\*/g, '<strong data-rapier-strong="**">$1</strong>');
	const lines = welcomeWords(language).split('\n').filter(line => line.trim() && !/^!\[|^> \[!|^&nbsp;/.test(line)), next = () => lines.shift().replace(/^(#+|-|>) /, '').replace(/^<span [^>]*>|<\/span>$/g, '');
	const pictures = welcomeWords(language).match(/^!\[[^\]]*\]\[[^\]]*\]/gm);
	return blocks.map((block, index) => {
		if (!index) { next(); return null; }
		if (/<img [^>]*data-rapier-html=/.test(block.html || '')) return null;
		if (/<img /.test(block.html || '')) return pictures.shift();
		return block.html.replace(/<(h[1-6]|li|p)( [^>]*)?>([\s\S]*?)<\/\1>/g, (_, tag, attributes = '', held) => {
			const before = /^<span class="callout__label">[\s\S]*?<\/span><span [^>]*>[\s\S]*?<\/span>|^<span data-md-color[^>]*>/.exec(held)?.[0] || '';
			return '<' + tag + attributes + '>' + before + inline(next()) + (before.startsWith('<span data-md-color') ? '</span>' : '') + '</' + tag + '>';
		});
	});
}
const FOLDERS = ['editor', 'agent', 'draw', 'notes', 'layout', 'interchange', 'images', 'shell', 'signature', 'presets', 'diagrams', 'workspace', 'kit', 'spec', 'math', 'mcp', 'family', 'jxl'];
export const SHARED = {family: ['products', 'pro-state', 'video-trim'], workspace: ['sync-sqlite-source'],
	mcp: ['paired', 'editor-keys', 'page-door', 'live-session', 'live-admission', 'json-record', 'custody-wire', 'custody-recovery']};
function rawSourceFiles() {
	const rows = [];
	for (const folder of FOLDERS) for (const name of SHARED[folder]?.map(name => name + '.mjs') ?? readdirSync(resolve(ROOT, folder)).sort()) if (/\.m?js$/.test(name) && !/\.test\./.test(name)) {
		const source = readFileSync(resolve(ROOT, folder, name), 'utf8');
		rows.push({file: folder + '/' + name, module: name.endsWith('.mjs'), source, hash: sha256(source)});
	}
	return rows;
}
function buildWhereIndex(sourceRows, tool, runtime) {
	const where = new Map();
	for (const {file, module, source, hash: srcHash} of sourceRows) {
		const key = stepKey('word-src-literals', {tool, runtime, module, source: srcHash});
		let entry = cachedStepSync(key, value => value && typeof value.ok === 'boolean');
		if (!entry) {
			try {
				syntax(source, module ? 'module' : 'script');
				entry = {ok: true, list: scriptLiterals(source, module ? 'module' : 'script').map(row => row[1])};
			} catch (_) {
				entry = {ok: false, list: []};
			}
			keepStepSync(key, entry);
		}
		if (!entry.ok) continue;
		const list = entry.list;
		for (let at = 0; at < list.length; at++) for (const near of [list.slice(at, at + 3), list.slice(Math.max(0, at - 2), at + 1), list.slice(Math.max(0, at - 1), at + 2)])
			if (near.length === 3) { const k = near.join('\u0001'), known = where.get(k); where.set(k, known && known !== file ? '?' : file); }
	}
	return where;
}
function spanFileLookup(source, srcHash, where, tool, runtime) {
	const key = stepKey('word-span-literals', {tool, runtime, source: srcHash});
	let list = cachedStepSync(key, Array.isArray);
	if (!list) {
		list = scriptLiterals(source);
		keepStepSync(key, list);
	}
	const at = new Map(list.map((row, index) => [row[0], index]));
	const triCount = Math.max(0, list.length - 2);
	const triFiles = new Array(triCount);
	for (let from = 0; from < triCount; from++) {
		const file = where.get(list[from][1] + '\u0001' + list[from + 1][1] + '\u0001' + list[from + 2][1]);
		triFiles[from] = file && file !== '?' ? file : '';
	}
	const fileAt = start => {
		let index = at.get(start);
		if (index === undefined) index = list.findIndex(row => row[0] >= start);
		for (let far = 0; far < 12; far++) for (const side of far ? [index - far, index + far] : [index]) {
			if (side < 0 || side >= list.length) continue;
			for (const from of [side, side - 2, side - 1]) {
				const file = from >= 0 && from < triCount ? triFiles[from] : '';
				if (file) return file;
			}
		}
		return null;
	};
	return {fileAt, fileMapHash: sha256(JSON.stringify(triFiles))};
}
export const PAGE_WORDS = 'dist/page-words.json';
let asks = null;
const keepAsks = () => { mkdirSync(resolve(ROOT, 'dist'), {recursive: true}); atomicWriteFileSync(resolve(ROOT, PAGE_WORDS), JSON.stringify(asks)); };
const askedOf = (table, list) => {
	const asked = new Set(), {find} = table, get = table.get.bind(table), note = row => { if (row) asked.add(row.english); return row; };
	table.get = key => note(get(key)); table.find = key => note(find(key));
	const merge = items => { for (const item of items) asked.add(item); };
	const collect = said => { const low = new Set([...asked, ...said].map(text => text.toLowerCase())); return Object.keys(list).filter(text => low.has(text.toLowerCase())); };
	collect.merge = merge;
	return collect;
};
const trackedTable = table => {
	const spanAsked = new Set();
	const note = row => { if (row) spanAsked.add(row.english); return row; };
	const proxy = new Proxy(table, {
		get(target, prop) {
			if (prop === 'get') return key => note(target.get(key));
			if (prop === 'find') return key => note(target.find(key));
			const val = Reflect.get(target, prop);
			return typeof val === 'function' ? val.bind(target) : val;
		},
	});
	return {proxy, spanAsked};
};

export function spanPlaces(name, source, table, {fileAt = null, names = null, flow = null, matched, read, report = null}) {
	const loose = new Set(), begun = new Set(), thrown = new Set(), unread = new Set();
	const tell = item => {
		if (!item.unknown && !item.piece && !item.markup && !item.half) loose.add(item.english);
		if (item.piece && item.whole.startsWith(item.english) && item.english.trim().includes(' ')) begun.add(item.english.trim());
		report?.(item);
	};
	const found = (name.endsWith('.html') ? markupPlaces(source, table, {report: tell}) : flow
		? scriptPlaces(source, table, {fileAt, names, matched, flow, thrown: items => items.forEach(text => thrown.add(text)), report: tell}) : []).filter(([start, , , english]) => {
			if (!name.endsWith('.js')) return true;
			const file = fileAt(start);
			if (isKept(file, english) && !isShort(english)) english.split(' | ').forEach(key => loose.add(key));
			if (SEEN[name] && !SEEN[name].includes(file) || isKept(file, english)) return false;
			if (!isShort(english)) return true;
			const entry = (file || name) + ' | ' + english;
			if (REVIEW) read.add(entry); else if (!read.has(entry)) { unread.add(entry); return false; }
			return true;
		});
	return {found, loose: [...loose], begun: [...begun], thrown: [...thrown], unread: [...unread]};
}

export function wordFiles(html, parts, symbols, report = null, {opening = null, more = false} = {}) {
	const spans = pageSpans(html, parts), before = more && asks; asks = {};
	const sourceRows = rawSourceFiles();
	const reviewedText = existsSync(REVIEWED) ? readFileSync(REVIEWED, 'utf8') : '';
	const reviewedHash = sha256(reviewedText);
	const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
	const spanEntries = [...spans].map(([name, source]) => {
		const srcHash = hash(source);
		const map = name.endsWith('.js') && symbols[name]?.sha256 === srcHash ? symbols[name] : null;
		return {name, source, srcHash, map, symHash: map ? sha256(JSON.stringify(map)) : null};
	});
	const langStatic = Object.entries(WORD_LANGUAGES).map(([language, folder]) => {
		const wordsText = readFileSync(new URL('../words/' + language + '.json', import.meta.url), 'utf8');
		const list = JSON.parse(wordsText);
		const font = file => 'data:font/woff2;base64,' + readFileSync(resolve(ROOT, 'words', file)).toString('base64');
		const css = readFileSync(resolve(ROOT, 'words/' + folder + '.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n+/g, '\n').replace(/url\(([\w-]+\.woff2)\)/g, (_, file) => 'url(' + font(file) + ')').trim();
		const welcome = welcomeWords(language);
		const viewScript = koreanScript([], ['all', 'web'], koreanWords(language), language);
		const first = opening && Buffer.from(JSON.stringify(welcomeOpening(opening, language)));
		return {language, folder, list, wordsHash: sha256(wordsText), css, welcome, viewScript, first};
	});
	const useCache = !report && !REVIEW;
	const wholeKey = useCache ? stepKey('words-page', {
		tool, runtime,
		spans: spanEntries.map(row => [row.name, row.srcHash, row.symHash]),
		sources: sourceRows.map(row => [row.file, row.hash]),
		reviewed: reviewedHash,
		langs: langStatic.map(row => [row.language, row.wordsHash]),
	}) : null;
	const buildOutput = (row, {places, texts, said, count}) => {
		const body = Buffer.from(JSON.stringify({language: row.language, css: row.css, places, texts, said, welcome: row.welcome, view: {part: 'rapier-part-jxl.js', script: row.viewScript}}));
		return {language: row.language, ...(row.first ? {opening: {name: 'words/' + row.language + '-opening-' + hash(row.first).slice(0, 16) + '.json', bytes: row.first, integrity: 'sha384-' + hash(row.first, 'sha384', 'base64')}} : {}), name: 'words/' + row.language + '-' + hash(body).slice(0, 16) + '.json', bytes: body, integrity: 'sha384-' + hash(body, 'sha384', 'base64'), count, places: Object.values(places).reduce((sum, r) => sum + (r.length - 1) / 3, 0), thrown: Object.keys(said).length};
	};
	const wholeHit = wholeKey ? cachedStepSync(wholeKey, value => value && value.byLang && value.asks && Array.isArray(value.unread)) : null;
	if (wholeHit) {
		const made = langStatic.map(row => {
			asks[row.language] = [...new Set([...(before?.[row.language] || []), ...wholeHit.asks[row.language]])];
			return buildOutput(row, wholeHit.byLang[row.language]);
		});
		keepAsks();
		if (wholeHit.unread.length) console.warn('[build] ' + wholeHit.unread.length + ' single words stay English until they are read (words/single-words.txt; RAPIER_WORDS_REVIEW=1 writes them in):\n  ' + wholeHit.unread.join('\n  '));
		return made;
	}

	const where = buildWhereIndex(sourceRows, tool, runtime);
	const matched = new Set();
	for (const {name, source, srcHash} of spanEntries) {
		if (!name.endsWith('.js')) continue;
		const mKey = stepKey('word-matched', {tool, runtime, source: srcHash});
		let words = cachedStepSync(mKey, Array.isArray);
		if (!words) {
			words = [...matchedWords(source)].sort();
			keepStepSync(mKey, words);
		}
		for (const word of words) matched.add(word);
	}
	const matchedHash = sha256(JSON.stringify([...matched].sort()));
	const read = new Set(reviewedText.split('\n').filter(Boolean)), unread = new Set();
	const spanMeta = new Map();
	for (const {name, source, srcHash, map, symHash} of spanEntries) if (name.endsWith('.js')) {
		const {fileAt, fileMapHash} = spanFileLookup(source, srcHash, where, tool, runtime);
		spanMeta.set(name, {names: null, map, fileAt, fileMapHash, flow: null, srcHash, symHash});
	}
	const ensureFlow = (name, source) => {
		const meta = spanMeta.get(name);
		if (!meta.flow) {
			meta.names = meta.map ? namesAt(meta.map) : null;
			meta.flow = scriptFlow(source, {names: meta.names, matched});
		}
		return meta;
	};
	const cachedByLang = {}, cachedAsks = {};
	const made = langStatic.map(row => {
		const {language, list, wordsHash} = row;
		const table = wordTable(list), asked = askedOf(table, list), texts = [], known = new Map(), places = {}, thrown = new Set(), loose = new Set(), begun = new Set(), used = new Set();
		for (const {name, source, srcHash, symHash} of spanEntries) {
			const meta = spanMeta.get(name);
			let found = null;
			const spanCacheKey = useCache ? stepKey('word-span', {
				tool, runtime, language, name, source: srcHash, sym: symHash,
				matched: meta ? matchedHash : null,
				fileMap: meta ? meta.fileMapHash : null,
				words: wordsHash,
				reviewed: reviewedHash,
			}) : null;
			const spanHit = spanCacheKey ? cachedStepSync(spanCacheKey, value => value && Array.isArray(value.found) && Array.isArray(value.asked)) : null;
			if (spanHit) {
				found = spanHit.found;
				for (const item of spanHit.loose) loose.add(item);
				for (const item of spanHit.begun) begun.add(item);
				for (const item of spanHit.thrown) thrown.add(item);
				for (const item of spanHit.unread) unread.add(item);
				asked.merge(spanHit.asked);
			} else {
				const {proxy: spanTable, spanAsked} = trackedTable(table), activeMeta = meta ? ensureFlow(name, source) : null;
				const span = spanPlaces(name, source, spanTable, {fileAt: activeMeta?.fileAt, names: activeMeta?.names, flow: activeMeta?.flow, matched, read, report: report && (item => report({language, name, ...item}))});
				found = span.found;
				for (const item of span.loose) loose.add(item);
				for (const item of span.begun) begun.add(item);
				for (const item of span.thrown) thrown.add(item);
				for (const item of span.unread) unread.add(item);
				asked.merge(spanAsked);
				if (spanCacheKey) keepStepSync(spanCacheKey, {...span, asked: [...spanAsked]});
			}
			if (!found.length) continue;
			const entry = [source.length];
			let at = 0;
			for (const [start, end, text, english] of found) {
				if (!known.has(text)) { known.set(text, texts.length); texts.push(text); }
				entry.push(start - at, end - start, known.get(text)); at = end;
				english.split(' | ').forEach(key => used.add(key));
			}
			places[name] = entry;
		}
		const said = {};
		for (const [key, item] of table) if (typeof item.said === 'string' && (/^\u0000 [a-z][a-z ]*$/.test(key) || COUNTED.has(key.replace(/s$/, '')))) said[item.english] = item.said;
		for (const english of ['Signature', ...NOTE_COLOURS, 'now', ...WRITTEN_OUTSIDE]) if (typeof table.get(english)?.said === 'string') said[english] = table.get(english).said;
		const counted = noun => { for (const key of [noun, noun.replace(/s$/, '')].flatMap(word => [word, word[0].toUpperCase() + word.slice(1)])) if (list[key]) return typeof list[key] === 'string' ? list[key] : list[key]['editor/compare-block.js'] ?? list[key]['']; };
		for (const noun of COUNTED) for (const word of [noun, noun + 's']) { const words = counted(word); if (words) said[word] = words; }
		for (const {english, said: words} of table.values()) if (typeof words === 'string' && (loose.has(english) || [...begun].some(text => english.startsWith(text)) || thrown.has(english.replace(/\{[a-z]\w*\}/g, '\u0000')))) said[english] = words;
		const ownAsks = asked([...Object.keys(said), ...COUNTED, ...[...COUNTED].map(noun => noun + 's')]);
		cachedAsks[language] = ownAsks;
		asks[language] = [...new Set([...(before?.[language] || []), ...ownAsks])];
		cachedByLang[language] = {places, texts, said, count: used.size};
		return buildOutput(row, cachedByLang[language]);
	});
	keepAsks();
	if (REVIEW) atomicWriteFileSync(REVIEWED, [...read].sort().join('\n') + '\n');
	const sortedUnread = [...unread].sort();
	if (wholeKey) keepStepSync(wholeKey, {byLang: cachedByLang, asks: cachedAsks, unread: sortedUnread});
	if (sortedUnread.length) console.warn('[build] ' + sortedUnread.length + ' single words stay English until they are read (words/single-words.txt; RAPIER_WORDS_REVIEW=1 writes them in):\n  ' + sortedUnread.join('\n  '));
	return made;
}

export async function wordFilesAsync(html, parts, symbols, report = null, {opening = null, more = false} = {}) {
	if (report || REVIEW) return wordFiles(html, parts, symbols, report, {opening, more});
	const spans = pageSpans(html, parts), before = more && asks; asks = {};
	const dirLists = await Promise.all(FOLDERS.map(async folder => {
		const names = SHARED[folder]?.map(name => name + '.mjs') ?? (await readdir(resolve(ROOT, folder))).sort();
		return names.filter(name => /\.m?js$/.test(name) && !/\.test\./.test(name)).map(name => ({folder, name}));
	}));
	const fileSpecs = dirLists.flat();
	const sourceRows = new Array(fileSpecs.length);
	for (let i = 0; i < fileSpecs.length; i += 32) {
		await Promise.all(fileSpecs.slice(i, i + 32).map(async ({folder, name}, offset) => {
			const source = await readFile(resolve(ROOT, folder, name), 'utf8');
			sourceRows[i + offset] = {file: folder + '/' + name, module: name.endsWith('.mjs'), source, hash: sha256(source)};
		}));
	}
	const reviewedText = existsSync(REVIEWED) ? await readFile(REVIEWED, 'utf8') : '';
	const reviewedHash = sha256(reviewedText);
	const [tool, runtime] = await Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
	const spanEntries = [...spans].map(([name, source]) => {
		const srcHash = hash(source);
		const map = name.endsWith('.js') && symbols[name]?.sha256 === srcHash ? symbols[name] : null;
		return {name, source, srcHash, map, symHash: map ? sha256(JSON.stringify(map)) : null};
	});
	const langStatic = await Promise.all(Object.entries(WORD_LANGUAGES).map(async ([language, folder]) => {
		const wordsText = await readFile(new URL('../words/' + language + '.json', import.meta.url), 'utf8');
		const list = JSON.parse(wordsText);
		const font = file => 'data:font/woff2;base64,' + readFileSync(resolve(ROOT, 'words', file)).toString('base64');
		const css = (await readFile(resolve(ROOT, 'words/' + folder + '.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n+/g, '\n').replace(/url\(([\w-]+\.woff2)\)/g, (_, file) => 'url(' + font(file) + ')').trim();
		const welcome = welcomeWords(language);
		const viewScript = koreanScript([], ['all', 'web'], koreanWords(language), language);
		const first = opening && Buffer.from(JSON.stringify(welcomeOpening(opening, language)));
		return {language, folder, list, wordsText, wordsHash: sha256(wordsText), css, welcome, viewScript, first};
	}));
	const wholeKey = stepKey('words-page', {
		tool, runtime,
		spans: spanEntries.map(row => [row.name, row.srcHash, row.symHash]),
		sources: sourceRows.map(row => [row.file, row.hash]),
		reviewed: reviewedHash,
		langs: langStatic.map(row => [row.language, row.wordsHash]),
	});
	const buildOutput = (row, {places, texts, said, count}) => {
		const body = Buffer.from(JSON.stringify({language: row.language, css: row.css, places, texts, said, welcome: row.welcome, view: {part: 'rapier-part-jxl.js', script: row.viewScript}}));
		return {language: row.language, ...(row.first ? {opening: {name: 'words/' + row.language + '-opening-' + hash(row.first).slice(0, 16) + '.json', bytes: row.first, integrity: 'sha384-' + hash(row.first, 'sha384', 'base64')}} : {}), name: 'words/' + row.language + '-' + hash(body).slice(0, 16) + '.json', bytes: body, integrity: 'sha384-' + hash(body, 'sha384', 'base64'), count, places: Object.values(places).reduce((sum, r) => sum + (r.length - 1) / 3, 0), thrown: Object.keys(said).length};
	};
	const wholeHit = await cachedStep(wholeKey, value => value && value.byLang && value.asks && Array.isArray(value.unread));
	if (wholeHit) {
		const made = langStatic.map(row => {
			asks[row.language] = [...new Set([...(before?.[row.language] || []), ...wholeHit.asks[row.language]])];
			return buildOutput(row, wholeHit.byLang[row.language]);
		});
		keepAsks();
		if (wholeHit.unread.length) console.warn('[build] ' + wholeHit.unread.length + ' single words stay English until they are read (words/single-words.txt; RAPIER_WORDS_REVIEW=1 writes them in):\n  ' + wholeHit.unread.join('\n  '));
		return made;
	}

	const srcLookups = await Promise.all(sourceRows.map(async row => {
		const key = stepKey('word-src-literals', {tool, runtime, module: row.module, source: row.hash});
		const entry = await cachedStep(key, v => v && typeof v.ok === 'boolean');
		return {...row, key, entry};
	}));
	const jsSpans = spanEntries.filter(row => row.name.endsWith('.js'));
	const [spanLitLookups, matchedLookups] = await Promise.all([
		Promise.all(jsSpans.map(async row => {
			const key = stepKey('word-span-literals', {tool, runtime, source: row.srcHash});
			const list = await cachedStep(key, Array.isArray);
			return {row, key, list};
		})),
		Promise.all(jsSpans.map(async row => {
			const key = stepKey('word-matched', {tool, runtime, source: row.srcHash});
			const words = await cachedStep(key, Array.isArray);
			return {row, key, words};
		})),
	]);
	const srcMisses = srcLookups.filter(r => !r.entry);
	const spanLitMisses = spanLitLookups.filter(r => !r.list);
	const matchedMisses = matchedLookups.filter(r => !r.words);
	await Promise.all([
		(async () => {
			if (!srcMisses.length) return;
			const out = srcMisses.length >= 2
				? await runWorkerPool('word-src-literals', srcMisses.map(r => ({source: r.source, module: r.module})))
				: srcMisses.map(r => { try { syntax(r.source, r.module ? 'module' : 'script'); return {ok: true, list: scriptLiterals(r.source, r.module ? 'module' : 'script').map(x => x[1])}; } catch (_) { return {ok: false, list: []}; } });
			await Promise.all(srcMisses.map(async (r, i) => { r.entry = out[i]; await keepStep(r.key, r.entry); }));
		})(),
		(async () => {
			if (!spanLitMisses.length) return;
			const out = spanLitMisses.length >= 2 || spanLitMisses.some(r => r.row.source.length >= 65536)
				? await runWorkerPool('word-span-literals', spanLitMisses.map(r => ({source: r.row.source})))
				: spanLitMisses.map(r => scriptLiterals(r.row.source));
			await Promise.all(spanLitMisses.map(async (r, i) => { r.list = out[i]; await keepStep(r.key, r.list); }));
		})(),
		(async () => {
			if (!matchedMisses.length) return;
			const out = matchedMisses.length >= 2 || matchedMisses.some(r => r.row.source.length >= 65536)
				? await runWorkerPool('word-matched', matchedMisses.map(r => ({source: r.row.source})))
				: matchedMisses.map(r => [...matchedWords(r.row.source)].sort());
			await Promise.all(matchedMisses.map(async (r, i) => { r.words = out[i]; await keepStep(r.key, r.words); }));
		})(),
	]);

	const where = new Map();
	for (const {file, entry} of srcLookups) {
		if (!entry.ok) continue;
		const list = entry.list;
		for (let at = 0; at < list.length; at++) for (const near of [list.slice(at, at + 3), list.slice(Math.max(0, at - 2), at + 1), list.slice(Math.max(0, at - 1), at + 2)])
			if (near.length === 3) { const k = near.join('\u0001'), known = where.get(k); where.set(k, known && known !== file ? '?' : file); }
	}
	const matched = new Set();
	for (const {words} of matchedLookups) for (const word of words) matched.add(word);
	const matchedList = [...matched].sort(), matchedHash = sha256(JSON.stringify(matchedList));
	const reviewedList = reviewedText.split('\n').filter(Boolean);
	const spanMeta = new Map();
	for (const {row, list} of spanLitLookups) {
		const triCount = Math.max(0, list.length - 2), triFiles = new Array(triCount);
		for (let from = 0; from < triCount; from++) {
			const file = where.get(list[from][1] + '\u0001' + list[from + 1][1] + '\u0001' + list[from + 2][1]);
			triFiles[from] = file && file !== '?' ? file : '';
		}
		spanMeta.set(row.name, {listOffsets: list.map(x => x[0]), triFiles, fileMapHash: sha256(JSON.stringify(triFiles))});
	}

	const spanResults = new Map();
	const pendingBySpan = [];
	await Promise.all(spanEntries.map(async entry => {
		const meta = spanMeta.get(entry.name) || null;
		const missingLangs = [];
		await Promise.all(langStatic.map(async lang => {
			const key = stepKey('word-span', {
				tool, runtime, language: lang.language, name: entry.name, source: entry.srcHash, sym: entry.symHash,
				matched: meta ? matchedHash : null,
				fileMap: meta ? meta.fileMapHash : null,
				words: lang.wordsHash,
				reviewed: reviewedHash,
			});
			const hit = await cachedStep(key, v => v && Array.isArray(v.found) && Array.isArray(v.asked));
			if (hit) spanResults.set(lang.language + '\0' + entry.name, hit);
			else missingLangs.push({lang, key});
		}));
		if (missingLangs.length) pendingBySpan.push({entry, meta, missingLangs});
	}));

	if (pendingBySpan.length) {
		await runWorkerPool(
			'word-span',
			pendingBySpan,
			({entry, meta, missingLangs}) => ({
				name: entry.name, source: entry.source, map: entry.map,
				matchedList: meta ? matchedList : null,
				listOffsets: meta ? meta.listOffsets : null,
				triFiles: meta ? meta.triFiles : null,
				reviewedList,
				langs: missingLangs.map(({lang}) => ({language: lang.language, wordsHash: lang.wordsHash, wordsText: lang.wordsText})),
			}),
			async (byLang, {entry, missingLangs}) => {
				await Promise.all(missingLangs.map(async ({lang, key}) => {
					const rec = byLang[lang.language];
					spanResults.set(lang.language + '\0' + entry.name, rec);
					await keepStep(key, rec);
				}));
			},
		);
	}

	const unread = new Set(), cachedByLang = {}, cachedAsks = {};
	const made = langStatic.map(row => {
		const {language, list} = row;
		const table = wordTable(list), asked = askedOf(table, list), texts = [], known = new Map(), places = {}, thrown = new Set(), loose = new Set(), begun = new Set(), used = new Set();
		for (const {name, source} of spanEntries) {
			const spanHit = spanResults.get(language + '\0' + name);
			const found = spanHit.found;
			for (const item of spanHit.loose) loose.add(item);
			for (const item of spanHit.begun) begun.add(item);
			for (const item of spanHit.thrown) thrown.add(item);
			for (const item of spanHit.unread) unread.add(item);
			asked.merge(spanHit.asked);
			if (!found.length) continue;
			const entry = [source.length];
			let at = 0;
			for (const [start, end, text, english] of found) {
				if (!known.has(text)) { known.set(text, texts.length); texts.push(text); }
				entry.push(start - at, end - start, known.get(text)); at = end;
				english.split(' | ').forEach(key => used.add(key));
			}
			places[name] = entry;
		}
		const said = {};
		for (const [key, item] of table) if (typeof item.said === 'string' && (/^\u0000 [a-z][a-z ]*$/.test(key) || COUNTED.has(key.replace(/s$/, '')))) said[item.english] = item.said;
		for (const english of ['Signature', ...NOTE_COLOURS, 'now', ...WRITTEN_OUTSIDE]) if (typeof table.get(english)?.said === 'string') said[english] = table.get(english).said;
		const counted = noun => { for (const key of [noun, noun.replace(/s$/, '')].flatMap(word => [word, word[0].toUpperCase() + word.slice(1)])) if (list[key]) return typeof list[key] === 'string' ? list[key] : list[key]['editor/compare-block.js'] ?? list[key]['']; };
		for (const noun of COUNTED) for (const word of [noun, noun + 's']) { const words = counted(word); if (words) said[word] = words; }
		for (const {english, said: words} of table.values()) if (typeof words === 'string' && (loose.has(english) || [...begun].some(text => english.startsWith(text)) || thrown.has(english.replace(/\{[a-z]\w*\}/g, '\u0000')))) said[english] = words;
		const ownAsks = asked([...Object.keys(said), ...COUNTED, ...[...COUNTED].map(noun => noun + 's')]);
		cachedAsks[language] = ownAsks;
		asks[language] = [...new Set([...(before?.[language] || []), ...ownAsks])];
		cachedByLang[language] = {places, texts, said, count: used.size};
		return buildOutput(row, cachedByLang[language]);
	});
	keepAsks();
	const sortedUnread = [...unread].sort();
	await keepStep(wholeKey, {byLang: cachedByLang, asks: cachedAsks, unread: sortedUnread});
	if (sortedUnread.length) console.warn('[build] ' + sortedUnread.length + ' single words stay English until they are read (words/single-words.txt; RAPIER_WORDS_REVIEW=1 writes them in):\n  ' + sortedUnread.join('\n  '));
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
