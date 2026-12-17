// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {APP_SETS} from '../tools/app-sets.mjs';
import {PARTS} from '../tools/parts.mjs';
import {DRAW_TOOLS} from '../agent/controls.mjs';
import {carriedParts} from '../tools/watercolor-profile.mjs';

test('Watercolor carries the full SVG + raster drawing and painting system across platforms', () => {
	for (const part of ['drawing', 'partshared', 'archive', 'jxlcomplete']) {
		assert.ok(APP_SETS.watercolor.parts.includes(part), part);
	}
	assert.ok(!APP_SETS.watercolor.parts.includes('sheets'), 'Watercolor carries no editor Sheets part');
	assert.ok(!APP_SETS.watercolor.parts.includes('notes'), 'Watercolor carries no Notes');
	assert.deepEqual([...APP_SETS.watercolor.parts], carriedParts(), 'every Watercolor app carries the same parts');
	const drawingPart = PARTS.find(p => p.id === 'drawing');
	assert.ok(drawingPart && drawingPart.scripts.some(s => s.startsWith('draw/')));
	assert.equal(drawingPart.globals.RapierDrawWaterVideo, 'draw/water-video.mjs');
	const images = readFileSync(new URL('../images/browser.js', import.meta.url), 'utf8');
	assert.match(images, /'rapier-jxl\/decode': \{[^}]*part: 'jxlcomplete'\}/);
	const drawJs = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
	assert.match(drawJs, /RAPIER_DRAW_PEN_MODES\s*=\s*\[[\s\S]*?\['brush',\s*'Ink pen'[\s\S]*?\['writing',\s*'Writing pen'[\s\S]*?\['fine',\s*'Fine pen'[\s\S]*?\['pen',\s*'Line'/);
	assert.match(drawJs, /RAPIER_DRAW_TOOL_SECTIONS\s*=\s*\[\['Tools',\s*\['select',\s*'erase',\s*'image',\s*'effects'\]\],\s*\['SVG',\s*\['brush',\s*'shape',\s*'text',\s*'gallery'\]\],\s*\['Raster',\s*\['water',\s*'paint',\s*'oil',\s*'acrylic'\]\]\]/);
	for (const tool of ['water', 'paint', 'oil', 'acrylic', 'brush', 'shape', 'text', 'select', 'erase', 'image', 'effects']) {
		assert.ok(DRAW_TOOLS.some(t => t.id === tool), tool);
	}
});
