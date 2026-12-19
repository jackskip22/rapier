// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('phone Notes header wraps sync-mark onto second row and preserves 44px wordmark room', () => {
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-notes.css'), 'utf8');
	assert.match(css, /@media\s*\(max-width:599px\)[\s\S]*?\.rapier-notes-sync-mark\{[^}]*flex:0 0 100%/);
	assert.match(css, /\.rapier-notes-surface:has\(\.rapier-notes-sync-mark:not\(\[hidden\]\)\)\{--notes-head-h:calc\(88px \+ var\(--notes-safe-top\)\)\}/);
});
