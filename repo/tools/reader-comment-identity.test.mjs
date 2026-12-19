// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');

test('the reader reads its sheets and its markup through stripOwn', () => {
  assert.equal((read('./reader-css.mjs').match(/stripOwn\(path, readFileSync/g) || []).length, 2);
  assert.match(read('./reader-build.mjs'), /stripOwn\('editor\/ui\.html', await read\('editor\/ui\.html'\)\)/);
});
