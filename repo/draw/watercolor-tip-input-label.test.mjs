// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {WATER_STRENGTHS} from './water-data.mjs';

test('hidden Water brush-tip file input carries an accessible aria-label', () => {
	const ctx = vm.createContext({RAPIER_DRAW_ICON_WRAP: svg => '<svg>' + svg + '</svg>', RAPIER_DRAW_ICONS: {lock: '<svg></svg>'}, RapierDrawWater: {WATER_STRENGTHS}});
	ctx.globalThis = ctx;
	vm.runInContext(readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8'), ctx);
	const html = ctx._rapierWaterPanelsHTML();
	const inputMatch = html.match(/<input\b[^>]*\bdata-water-tip-input\b[^>]*>/);
	assert.ok(inputMatch);
	const labelMatch = inputMatch[0].match(/\baria-label="([^"]+)"/);
	assert.equal(labelMatch?.[1], 'Import watercolor brush');
});
