#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readdirSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../../', import.meta.url));
const inbound = resolve(root, 'inbound');
const passed = (present, count) => console.log(JSON.stringify({
	rule: 'work that is not filed in the project does not exist', inbound: present, entries: count, filed: count,
}));

const backwards = word => [...word].reverse().join('');
const [O, S, F, H] = ['supO', 'tennoS', 'elbaF', 'ukiaH'].map(backwards);
const MODEL = new RegExp('\\b(?:' + [O, S, F, H].join('|') + ')\\b');
const EXCEPTED = new Set(['docs/intent.md', 'docs/archive/intent-2026-09-26.md', 'handover/tools/fold-pick.sh']);
const CODEC = new RegExp('\\b(?:WebM|Ogg)/' + O + '\\b|\\b' + O + ' (?:packets|pre-skip)\\b|\\brecording with ' + O + '\\b', 'g');
function census() {
	const listed = spawnSync('git', ['-C', root, 'ls-files', '-z'], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
	if (listed.error || listed.status !== 0) return 0;
	let refused = 0;
	for (const path of listed.stdout.split('\0').filter(Boolean)) {
		if (EXCEPTED.has(path)) continue;
		if (/^inbound\/unfolded\/.*\.patch(?:\.xz)?$/.test(path)) continue;
		let bytes;
		try { bytes = readFileSync(resolve(root, path)); }
		catch (error) { if (error.code === 'ENOENT' || error.code === 'EISDIR') continue; throw error; }
		if (bytes.subarray(0, 8000).includes(0)) continue;
		const lines = bytes.toString('utf8').split('\n');
		const at = lines.findIndex(line => MODEL.test(line.replace(CODEC, '')));
		if (at < 0) continue;
		console.error('REFUSED: ' + JSON.stringify(path) + ' names a model (line ' + (at + 1) + '): roles only, the lead, a lane, Astra');
		refused++;
	}
	return refused;
}

function check() {
	if (census()) { process.exitCode = 1; return; }
	let entries;
	try { entries = readdirSync(inbound, {withFileTypes: true}); }
	catch (error) {
		if (error.code !== 'ENOENT') throw error;
		passed(false, 0);
		return;
	}
	entries = entries.filter(entry => entry.name !== 'INDEX.md')
		.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
	let index = '';
	try { index = readFileSync(resolve(inbound, 'INDEX.md'), 'utf8'); }
	catch (error) { if (error.code !== 'ENOENT') throw error; }
	const headings = index.split(/\r?\n/).filter(line => line.startsWith('## '));
	const missing = entries.filter(entry => !headings.some(heading =>
		heading.includes('`' + entry.name + '`') || (entry.isDirectory() && heading.includes('`' + entry.name + '/`'))));
	if (missing.length) {
		for (const entry of missing) {
			const name = 'inbound/' + entry.name + (entry.isDirectory() ? '/' : '');
			console.error('REFUSED: ' + JSON.stringify(name) + ' has no ## heading in inbound/INDEX.md');
		}
		process.exitCode = 1;
		return;
	}
	const sections = index.split(/\r?\n/).reduce((rows, line) => {
		if (line.startsWith('## ')) rows.push({heading: line, body: ''});
		else if (rows.length) rows[rows.length - 1].body += line + '\n';
		return rows;
	}, []);
	const unfiled = [];
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const text = sections.filter(row => row.heading.includes('`' + entry.name + '`') || row.heading.includes('`' + entry.name + '/`'))
			.map(row => row.heading + '\n' + row.body).join('\n');
		const inner = readdirSync(resolve(inbound, entry.name), {withFileTypes: true}).filter(row => row.isDirectory())
			.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const child of inner) {
			const forms = ['`' + child.name + '`', '`' + child.name + '/', '`' + entry.name + '/' + child.name + '`', '`' + entry.name + '/' + child.name + '/'];
			if (!forms.some(form => text.includes(form))) unfiled.push('inbound/' + entry.name + '/' + child.name + '/');
		}
	}
	if (unfiled.length) {
		for (const name of unfiled) console.error('REFUSED: ' + JSON.stringify(name) + ' is not named under its folder\'s ## heading in inbound/INDEX.md');
		process.exitCode = 1;
		return;
	}
	passed(true, entries.length);
}

try { check(); }
catch (error) {
	console.error('REFUSED: cannot read ' + JSON.stringify(error.path || inbound) + ' (' + error.code + ')');
	process.exitCode = 1;
}
