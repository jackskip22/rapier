// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('the-sign-in-with-cloudflare-button-stays-words-only-no-cloudflar', () => {
	const uiHtml = readFileSync(resolve(repo, 'editor/ui.html'), 'utf8');
	const cfBtnMatch = /<button[^>]*id="notes-sync-btn"[^>]*>([\s\S]*?)<\/button>/.exec(uiHtml);
	assert.ok(cfBtnMatch, 'found #notes-sync-btn in editor/ui.html');
	assert.doesNotMatch(cfBtnMatch[1], /<svg|<img/i, 'Settings SIGN IN WITH CLOUDFLARE button has no logo');
	assert.equal(cfBtnMatch[1].trim(), 'SIGN IN WITH CLOUDFLARE');

	const notesJs = readFileSync(resolve(repo, 'notes/notes.js'), 'utf8');
	assert.doesNotMatch(notesJs, /rapier-cloudflare__logo|cloudflareLogo/i, 'Notes Settings Cloudflare button injects no logo');
	const sigView = readFileSync(resolve(repo, 'signature/view.js'), 'utf8');
	assert.doesNotMatch(sigView, /rapier-cloudflare__logo/i, '/signature Cloudflare button injects no logo');
});
