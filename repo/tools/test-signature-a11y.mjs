// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(join(REPO, rel), 'utf8');

test('Signing mode supports keyboard pad signing, modal focus trap, Escape close, live announcements, and reduced motion', () => {
	const sig = read('signature/view.js');
	assert.match(sig, /padSheet\.setAttribute\('role', 'dialog'\)/);
	assert.match(sig, /padSheet\.setAttribute\('aria-modal', 'true'\)/);
	assert.match(sig, /tabindex:\s*'0',\s*role:\s*'application'/);
	assert.match(sig, /view\.head\.inert = true;\s*view\.stage\.inert = true;\s*view\.doneWrap\.inert = true;/);
	assert.match(sig, /view\.head\.inert = false;\s*view\.stage\.inert = false;\s*view\.doneWrap\.inert = false;/);
	assert.match(sig, /event\.key === 'Tab' && state\.pad/);
	assert.match(sig, /event\.key === 'Escape' && state\.pad\)\s*\{\s*event\.preventDefault\(\);\s*closePad\(\);/);
	assert.match(sig, /event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight' \|\| event\.key === 'ArrowUp' \|\| event\.key === 'ArrowDown'/);
	assert.match(sig, /announce\('Signature placed'\)/);
	assert.match(sig, /announce\('Document signed'\)/);
	assert.match(sig, /prefers-reduced-motion: reduce/);
	assert.match(read('editor/styles/rapier-signature.css'), /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.rapier-signature-sheet\s*\{\s*animation:\s*none;/);
});
