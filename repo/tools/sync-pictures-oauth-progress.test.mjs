// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('_rapierNotesOpen updates modal isolation baseline when releasing rapierEarlyHeld under an open OAuth Sync sheet', () => {
	const src = readFileSync(resolve(repo, 'notes/notes.js'), 'utf8');
	assert.match(src, /if \(surface\.dataset\.rapierEarlyHeld !== undefined\) \{[\s\S]{0,220}_rapierIsolationFence\(\[surface\], false\)/);
	assert.match(src, /if \(!surface\.inert\) surface\.focus\(\{ preventScroll: true \}\);/);
});
