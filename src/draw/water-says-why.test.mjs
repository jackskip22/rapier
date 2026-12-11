// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const body = (name) => { const at = source.indexOf('function ' + name + '('); assert.ok(at > 0, name + ' exists'); return source.slice(at, source.indexOf('\n}\n', at)); };

test('Watercolor that cannot run says why on the empty canvas, not "tap Set"', () => {
	assert.match(source, /const RAPIER_DRAW_WATER_UNAVAILABLE_HINT = 'Watercolor needs WebGPU\.'/, 'the toast\'s own words, nothing new on the screen');
	const unavailable = body('_rapierDrawWaterUnavailable');
	assert.match(unavailable, /_rapierDrawState\.waterUnavailable = true/, 'the refusal is remembered');
	assert.match(unavailable, /_rapierDrawSetHint\(\)/, 'and the hint is redrawn at once');
	const hint = body('_rapierDrawSetHint');
	const words = hint.indexOf('RAPIER_DRAW_WATER_UNAVAILABLE_HINT'), standard = hint.indexOf('RAPIER_DRAW_HINT_WORDS[_rapierDrawState.tool]');
	assert.ok(words > 0 && standard > 0 && words < standard, 'the reason comes before the standard hint');
	assert.match(hint.slice(Math.max(0, words - 160), words), /waterUnavailable === true && _rapierDrawState\.tool === 'water'/, 'only for the Water tool, only once refused');
});
