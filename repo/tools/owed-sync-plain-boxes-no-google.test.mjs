// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {FREE_SYNC, PRO_FEATURES} from '../family/products.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

function walkFiles(dir, extRe) {
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...walkFiles(full, extRe));
		else if (entry.isFile() && extRe.test(entry.name)) out.push(full);
	}
	return out;
}

test('Sync keeps plain files in the person\'s own storage with no vault, phrase or scrypt', () => {
	const notesDir = resolve(repoRoot, 'notes');
	const syncFiles = readdirSync(notesDir)
		.filter(name => /^(?:sync-|plain-)[\w-]*\.m?js$/.test(name) && !/\.test\.m?js$/.test(name))
		.map(name => join(notesDir, name));
	const androidFiles = walkFiles(resolve(repoRoot, 'android-sync/src/main/java'), /\.kt$/);
	assert.ok(syncFiles.length >= 15 && androidFiles.length >= 15);

	for (const full of [...syncFiles, ...androidFiles]) {
		const code = readFileSync(full, 'utf8')
			.replace(/\/\/[^\n]*/g, '')
			.replace(/\/\*[\s\S]*?\*\//g, '');
		assert.doesNotMatch(code, /\bscrypt\b|recoveryPhrase|vaultPhrase|\.rapier-vault/i, full);
	}
});

test('Website Settings Sync boxes are SIGN IN WITH CLOUDFLARE (orange, Cloudflare route only), Apple, Microsoft and gray OTHER SYNC OPTIONS, with Google left out', () => {
	const uiHtml = read('editor/ui.html');
	const start = uiHtml.indexOf('<div id="settings-notes-section">');
	const end = uiHtml.indexOf('</div>', start);
	assert.ok(start > 0 && end > start);
	const section = uiHtml.slice(start, end);

	const buttons = [...section.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)].map(m => ({
		attrs: m[1],
		text: m[2].replace(/<svg[\s\S]*?<\/svg>/g, '').trim(),
	}));
	assert.deepEqual(
		buttons.map(b => b.text),
		['SIGN IN WITH APPLE', 'SIGN IN WITH MICROSOFT', 'SIGN IN WITH CLOUDFLARE', 'other sync options'],
	);
	assert.match(buttons[0].attrs, /\brapier-apple\b/);
	assert.match(buttons[1].attrs, /\brapier-microsoft\b/);
	assert.match(buttons[2].attrs, /\brapier-notes-sync\b.*\brapier-cloudflare\b/);
	assert.match(buttons[3].attrs, /\brapier-notes-sync-other\b/);
	assert.doesNotMatch(section, /google|drive/i);

	const css = read('editor/styles/rapier-source.css');
	assert.match(css, /\.settings-action-btn\.rapier-cloudflare[^{]*\{[^}]*background:\s*#f38020/i);
	assert.match(css, /\.settings-action-btn\.rapier-notes-sync-other\s*\{[^}]*background:\s*#3a3a3a/i);
	assert.match(css, /body\.light\s+\.settings-action-btn\.rapier-notes-sync-other\s*\{[^}]*background:\s*#d4d4d4/i);

	const door = read('notes/door.js');
	assert.ok(/notes-sync"/.test(door) && /notes-sync-other"/.test(door), 'door.js routes notes-sync and notes-sync-other separately');
	assert.ok(/others:\s*true/.test(door), 'notes-sync-other opens other sync options while notes-sync stays on Cloudflare');

	const notesJs = read('notes/notes.js');
	const wrapStart = notesJs.indexOf("const syncWrap = _rapierNotesEl('div', 'rapier-notes-settings-sync')");
	const wrapEnd = notesJs.indexOf('body.appendChild(syncWrap)', wrapStart);
	assert.ok(wrapStart > 0 && wrapEnd > wrapStart);
	assert.doesNotMatch(notesJs.slice(wrapStart, wrapEnd), /google|drive/i);

	assert.equal(FREE_SYNC.includes('drive'), false);
	assert.equal(FREE_SYNC.includes('google'), false);
	const proSync = PRO_FEATURES.find(row => row.id === 'sync');
	assert.ok(proSync && !/google/i.test(proSync.name));
	assert.equal(OTHER_SYNC.drive.clientId, '');
});
