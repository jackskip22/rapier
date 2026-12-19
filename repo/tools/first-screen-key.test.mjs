// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {GUIDES} from '../door-worker.js';

const docs = new URL('../../docs/', import.meta.url);
const ANONYMOUS_DOOR = 'https://mcp.rapier.website/door/mcp';

test('the release stages the guides differently from the source, so the key cannot read them', () => {
	for (const guide of Object.values(GUIDES)) {
		const source = readFileSync(new URL(guide.file, docs), 'utf8');
		const staged = currentDiscoveryText(source, guide.file, {endpoint: ANONYMOUS_DOOR}).replace(/\]\(\.\.\/repo\//g, '](../site/');
		assert.notEqual(staged, source, guide.file + ' reads the same staged as in the source');
	}
});

test('build.mjs keys the early first screens on nothing the public stage rewrites', () => {
	const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
	const call = /const firstScreenKey = firstScreenKeyOf\(\[([\s\S]*?)\]\);/.exec(build)?.[1];
	assert.ok(call, 'build.mjs no longer computes firstScreenKey from a list');
	assert.doesNotMatch(call, /Guides|docs/, 'the first-screen key reads the guides');
});
