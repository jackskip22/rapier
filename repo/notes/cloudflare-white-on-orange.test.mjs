// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('sign-in-with-cloudflares-text-is-white-on-its-orange-box-everywh', () => {
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');
	assert.match(
		css,
		/\.settings-action-btn\.rapier-cloudflare,\.export-choice\.rapier-cloudflare\{background:#f38020;color:#fff\}/,
		'Cloudflare button and export-choice have #fff white text on #f38020 orange box'
	);
	assert.match(
		css,
		/\.rapier-cloudflare \.export-choice__description\{color:inherit\}/,
		'Cloudflare export-choice description inherits white text'
	);
	assert.doesNotMatch(css, /body\.light[^{]*rapier-cloudflare\{[^}]*color:#000/i, 'Light mode never flips Cloudflare button text back to black');

	assert.match(readFileSync(resolve(repo, 'editor/ui.html'), 'utf8'), /class="settings-action-btn rapier-notes-sync rapier-cloudflare" id="notes-sync-btn"/);
	assert.match(readFileSync(resolve(repo, 'notes/notes.js'), 'utf8'), /b\.classList\.add\('rapier-cloudflare'\)/);
	assert.match(readFileSync(resolve(repo, 'notes/sync-ui.js'), 'utf8'), /'export-choice' \+ \(cloudflare \? ' rapier-cloudflare' : ''\)/);
	assert.match(readFileSync(resolve(repo, 'signature/view.js'), 'utf8'), /settings-action-btn rapier-signature-choice rapier-cloudflare/);
});
