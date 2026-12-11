// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('every-sync-sign-in-button-cloudflare-microsoft-apple-other-sync', () => {
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');
	assert.match(css, /\.rapier-notes-sync\{[^}]*align-items:center;justify-content:center[^}]*text-align:center\}/, 'Cloudflare Sync button centers its text');
	assert.match(
		css,
		/\.settings-action-btn\.rapier-apple,\.settings-action-btn\.rapier-microsoft,\.settings-action-btn\.rapier-notes-sync-other\{position:relative;justify-content:center;text-align:center\}/,
		'Apple, Microsoft, and other sync options center text across the full box'
	);
	assert.match(
		css,
		/\.rapier-apple__logo,\.rapier-microsoft__logo\{position:absolute;left:var\(--space-4\);top:50%;transform:translateY\(-50%\)\}/,
		'Apple and Microsoft logos stay anchored at the left padding'
	);
});
