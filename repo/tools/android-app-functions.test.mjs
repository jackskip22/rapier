// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

test('the committed AppFunctions index agrees with the catalog', () => {
	const run = spawnSync(process.execPath, [new URL('./android-app-functions.mjs', import.meta.url).pathname, '--check'], {encoding: 'utf8'});
	assert.equal(run.status, 0, run.stderr || run.stdout);
});

test('the index offers no setting the app no longer has (startIn: the home mode went on 10 Dec, "Rapier opens where you left it")', () => {
	const preferences = readFileSync(new URL('../shell/preferences.mjs', import.meta.url), 'utf8');
	assert.doesNotMatch(preferences, /\bstartIn\b/, 'startIn is back in the preferences: the home mode returned, so this test and the catalog change together');
	const index = readFileSync(new URL('../android/app/src/rapier/assets/app_functions_v2.xml', import.meta.url), 'utf8');
	assert.doesNotMatch(index, /<enumValues>startIn<\/enumValues>/);
});
