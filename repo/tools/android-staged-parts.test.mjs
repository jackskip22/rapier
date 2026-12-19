// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {PARTS} from './parts.mjs';

test('the Android build stages every part the page pins, Mediabunny included', async () => {
	const gradle = await readFile(new URL('../android/app/build.gradle.kts', import.meta.url), 'utf8');
	const staged = new Set([...gradle.matchAll(/"rapier-([a-z]+)-\*\.txt"/g)].map(match => match[1]));
	assert.deepEqual(PARTS.map(part => part.id).filter(id => !staged.has(id)), []);
});
