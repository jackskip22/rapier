// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('_rapierNotesConflictPaint uses flat square-corner boxes without hairline borders and spaces stacked versions', () => {
	const src = readFileSync(resolve(repo, 'notes/notes.js'), 'utf8');
	const start = src.indexOf('function _rapierNotesConflictPaint(');
	assert.ok(start > 0);
	const fn = src.slice(start, start + 2600);
	assert.doesNotMatch(fn, /borderRadius\s*:/);
	assert.doesNotMatch(fn, /border\s*:\s*['"]1px\s+solid/);
	assert.match(fn, /display:\s*'grid'/);
});
