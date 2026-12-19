// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../../handover/tools/checks/q1-faults.mjs', import.meta.url), 'utf8');

test('q1-faults serves the Play plug-in pack through the Android stand-in pluginRoot option', () => {
	assert.match(source, /openApp\(browser, root, DEVICES\.find\(d => d\.id === device\), process\.env\.Q1_PLUGINS \? \{pluginRoot: resolve\(process\.env\.Q1_PLUGINS\)\} : \{\}\)/);
});

test('q1-faults no longer intercepts /plugins/ by hand', () => {
	assert.doesNotMatch(source, /context\.route/);
	assert.doesNotMatch(source, /\/plugins\\\//);
});
