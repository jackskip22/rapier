// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {applyNativeOnly} from './native-only.mjs';
import {searchCacheVersion} from './search-cache-version.mjs';
import {stripperFor} from './strip-comments.mjs';

const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');

test('the search cache key reads tools/build.mjs as it stands, not through read()', () => {
	const call = /const key = searchCacheVersion\(\[([\s\S]*?)\]\);/.exec(build)?.[1];
	assert.ok(call, 'build.mjs no longer computes the search cache key from a list');
	assert.match(call, /path === 'tools\/build\.mjs' \? readFile\(/, 'tools/build.mjs is keyed through read(), which restores comment-held originals');
});

test('the key text of tools/build.mjs is the same in the private tree and its comment-stripped public copy', () => {
	const stripped = stripperFor('tools/build.mjs')(build);
	assert.notEqual(applyNativeOnly('tools/build.mjs', build), applyNativeOnly('tools/build.mjs', stripped), 'read() no longer restores from comments');
	assert.equal(searchCacheVersion([['tools/build.mjs', build]]), searchCacheVersion([['tools/build.mjs', stripped]]));
});
