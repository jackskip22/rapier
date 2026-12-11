// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {WATERCOLOR_CONTROLS, DRAW_TOOLS} from '../agent/controls.mjs';

test('Watercolor iOS control registry and bridge expose angle/follow dial, Tea/Milk/Cream/Butter presets, wash sliders, native confirmations, Watercolor-led tool menu with vector Pen and Select, pinch zoom, and layers', () => {
	const wc = WATERCOLOR_CONTROLS;
	assert.equal(wc.app, 'watercolor');

	const angle = wc.controls.find(c => c.id === 'angle');
	const follow = wc.controls.find(c => c.id === 'follow');
	assert.equal(angle?.kind, 'range');
	assert.equal(angle?.min, 0);
	assert.equal(angle?.max, 179);
	assert.equal(follow?.kind, 'toggle');

	assert.deepEqual(wc.options.strengths.map(s => s.label), ['Tea', 'Milk', 'Cream', 'Butter']);
	for (const adv of ['flow', 'bleed', 'edge', 'granulation', 'dry']) {
		assert.equal(wc.controls.find(c => c.id === adv)?.kind, 'range', adv);
	}

	const drawToolCtrl = wc.controls.find(c => c.id === 'drawTool');
	assert.equal(drawToolCtrl?.default, 'water');
	assert.equal(DRAW_TOOLS[0].id, 'water');
	assert.equal(DRAW_TOOLS[0].label, 'Watercolor');
	for (const required of ['water', 'paint', 'oil', 'acrylic', 'brush', 'shape', 'text', 'select', 'erase', 'image', 'effects']) {
		assert.ok(DRAW_TOOLS.some(t => t.id === required), required);
	}

	const bridge = readFileSync(new URL('./controls.js', import.meta.url), 'utf8');
	assert.match(bridge, /confirm\.resolve/);
	assert.match(bridge, /__rapierNativeCamera/);
	assert.match(bridge, /layersJson/);
	assert.match(bridge, /selection\.duplicate/);
});
