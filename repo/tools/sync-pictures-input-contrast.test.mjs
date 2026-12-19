// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Sync sheet text and password inputs paint distinct --color-bg field fill inside .export-choice rows', () => {
	const css = readFileSync(resolve(repo, 'editor/styles/rapier-source.css'), 'utf8');
	assert.match(css, /\.notes-sync-body\s+\.navigator-outline-filter,\s*\.notes-sync-body\s+\.navigator-outline-filter:focus\s*\{[^}]*background:\s*var\(--color-bg\)/);
});
