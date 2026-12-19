// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const FILES = ['notes/sync-ui.js', ...readdirSync(new URL('notes/', root)).filter(name =>
	/^(sync-|plain-|provider-|cloud-providers|cloudflare-setup|door-grant-client|drive-picker|icloud-auth|[a-z]+-oauth)[\w-]*\.m?js$/.test(name) && !/\.test\.m?js$/.test(name)).map(name => 'notes/' + name)];

const isMime = value => /^(?:text|application)\/[a-z0-9.+-]+;\s*charset=/i.test(value.trim());
const shown = value => /\s/.test(value.trim()) && /[a-z]/i.test(value) && !isMime(value) && !value.includes('S256 only') && !/[{}<>=]/.test(value) && !/^(https?:|\/|\.|#|--)/.test(value);
function strings(source, file) {
	let ast;
	try { ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'}); }
	catch { ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}); }
	const found = [];
	const walk = node => {
		if (!node || typeof node.type !== 'string') return;
		if (node.type === 'Literal' && typeof node.value === 'string') found.push(node.value);
		if (node.type === 'TemplateElement') found.push(node.value.cooked ?? '');
		for (const key in node) {
			const value = node[key];
			if (Array.isArray(value)) value.forEach(walk);
			else if (value && typeof value === 'object' && value.type) walk(value);
		}
	};
	walk(ast);
	return found.filter(shown).map(value => [file, value]);
}
function slice(file, from, to) { const text = read(file), start = text.indexOf(from), end = text.indexOf(to, start + from.length); assert.ok(start >= 0 && end > start, file + ' still holds ' + from); return text.slice(start, end); }
function syncInfo() { return strings('(' + slice('editor/info.js', "'sync': ['sync',", "'notes-folder':").replace(/,\s*$/, '').replace(/^'sync':\s*/, '') + ')', 'editor/info.js sync'); }
function syncBox() { return strings(slice('notes/notes.js', 'function _rapierNotesSyncFacts()', '\n// Both boxes and the storage warning enter here.'), 'notes/notes.js sync box'); }

function stripKotlinInterpolations(raw) {
	let out = '';
	for (let i = 0; i < raw.length; ) {
		if (raw[i] === '$' && raw[i + 1] === '{') {
			let depth = 1;
			i += 2;
			while (i < raw.length && depth > 0) {
				if (raw[i] === '{') depth++;
				else if (raw[i] === '}') depth--;
				i++;
			}
			out += '_';
		} else {
			out += raw[i++];
		}
	}
	return out;
}

function kotlinUserStrings(source, file) {
	const cleaned = source.replace(/val WORKER_SOURCE:\s*String\s*=\s*"(?:\\.|[^"\\])*"/, 'val WORKER_SOURCE: String = ""');
	const found = [];
	for (let i = 0, n = cleaned.length; i < n; ) {
		if (cleaned.startsWith('//', i)) {
			const nl = cleaned.indexOf('\n', i);
			i = nl < 0 ? n : nl + 1;
		} else if (cleaned.startsWith('/*', i)) {
			const end = cleaned.indexOf('*/', i + 2);
			i = end < 0 ? n : end + 2;
		} else if (cleaned.startsWith('"""', i)) {
			const end = cleaned.indexOf('"""', i + 3);
			found.push(stripKotlinInterpolations(cleaned.slice(i + 3, end < 0 ? n : end)));
			i = end < 0 ? n : end + 3;
		} else if (cleaned[i] === '"') {
			let j = i + 1, buf = '';
			while (j < n && cleaned[j] !== '"') {
				if (cleaned[j] === '\\' && j + 1 < n) { buf += cleaned.slice(j, j + 2); j += 2; }
				else buf += cleaned[j++];
			}
			found.push(stripKotlinInterpolations(buf));
			i = j + 1;
		} else {
			i++;
		}
	}
	return found
		.filter(s => !s.includes('rapier-plain-destination') && !s.includes('not-private acknowledged') && !s.includes('appProperties has'))
		.filter(s => /\s/.test(s.trim()) && /[a-z]/i.test(s) && !isMime(s) && !/^(https?:|\/|\.|#)/.test(s))
		.map(s => [file, s]);
}

function walkDir(dir) {
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkDir(full));
		else if (entry.isFile()) out.push(full);
	}
	return out;
}

test('no Sync string a person sees says "plain" (13 Dec 00:31): it is just their files', () => {
	const all = [...FILES.flatMap(file => strings(read(file), file)), ...syncInfo(), ...syncBox()];
	assert.ok(all.length > 500, 'the Sync strings were read (' + all.length + ')');
	const plain = all.filter(([, value]) => /plain|not private/i.test(value)).map(([file, value]) => file + ': ' + JSON.stringify(value));
	assert.deepEqual(plain, []);
});

test('no string a person can see in repo/android-sync says "plain" or "not private" (11 and 13 Dec)', () => {
	const androidMain = fileURLToPath(new URL('android-sync/src/main', root));
	const all = [];
	for (const full of walkDir(androidMain)) {
		const rel = full.slice(fileURLToPath(root).length).replace(/\\/g, '/');
		if (full.endsWith('.kt')) all.push(...kotlinUserStrings(readFileSync(full, 'utf8'), rel));
		else if (full.endsWith('strings.xml')) {
			const xml = readFileSync(full, 'utf8');
			for (const m of xml.matchAll(/<string[^>]*>([^<]+)<\/string>/g)) all.push([rel, m[1]]);
		}
	}
	assert.ok(all.length > 150, 'android-sync user strings were read (' + all.length + ')');
	const offenders = all.filter(([, value]) => /plain|not private/i.test(value)).map(([file, value]) => file + ': ' + JSON.stringify(value));
	assert.deepEqual(offenders, []);

	const screen = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	const activity = read('android-sync/src/main/java/app/rapier/sync/SyncActivity.kt');
	assert.ok(screen.includes('label("Sync", 30f, head = true)'), 'PlainSetupScreen heading says Sync');
	assert.ok(screen.includes('Open Sync in Rapier and choose '), 'PlainSetupScreen names Sync and the chosen service');
	assert.ok(activity.includes('text = "Sync"'), 'SyncActivity choice says Sync');
});

test('the Sync (i) has one short line per service, and no line has a semicolon', () => {
	const lines = syncInfo().map(([, value]) => value);
	for (const service of ['APPLE', 'MICROSOFT', 'GITHUB', 'CLOUDFLARE', 'A FOLDER', 'OTHER OPTIONS']) assert.ok(lines.some(line => line.startsWith(service + ' — ')), service);
	for (const line of lines) {
		assert.equal(line.includes(';'), false, line);
		assert.ok(line.split(/\s+/).length <= 12, 'few words: ' + line);
	}
});

test('Sync keeps its one plain line and never shows a not-private or your-notes-become-files warning (11 Dec 17:04)', async () => {
	const {PLAIN_DETAIL} = await import('../notes/sync-plain.mjs');
	assert.equal(PLAIN_DETAIL, 'This will sync notes and settings in Rapier.');
	const infoLines = syncInfo().map(([, value]) => value);
	assert.ok(infoLines.includes('Syncs notes and settings in Rapier.'));
	const all = [...FILES.flatMap(file => strings(read(file), file)), ...syncInfo(), ...syncBox()];
	const androidMain = fileURLToPath(new URL('android-sync/src/main', root));
	for (const full of walkDir(androidMain)) {
		const rel = full.slice(fileURLToPath(root).length).replace(/\\/g, '/');
		if (full.endsWith('.kt')) all.push(...kotlinUserStrings(readFileSync(full, 'utf8'), rel));
	}
	const banned = all.filter(([, value]) => /not private|your notes become files|anyone with access to (?:this|the) folder/i.test(value))
		.map(([file, value]) => file + ': ' + JSON.stringify(value));
	assert.deepEqual(banned, []);
});
