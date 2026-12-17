// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {APP_SETS} from '../tools/app-sets.mjs';
import {DRAW_TOOLS} from '../agent/controls.mjs';

test('Gallery (Elements 16 MB, borders/templates, letter sets) is excluded from every Watercolor app', () => {
	const wc = APP_SETS.watercolor;
	assert.ok(!wc.parts.includes('presets'));
	for (const heavy of ['elements', 'templates', 'lettersets']) assert.ok(!wc.plugins.includes(heavy));
	assert.ok(!DRAW_TOOLS.some(t => t.id === 'gallery'));
	assert.match(readFileSync(new URL('./draw.js', import.meta.url), 'utf8'), /function _rapierDrawGalleryOffered\(\)\s*\{[^}]*_rapierPartAvailable\('presets'\)/);
});
