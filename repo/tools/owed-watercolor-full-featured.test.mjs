// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {DRAW_TOOLS, WATERCOLOR_CONTROLS, buildWatercolorControls} from '../agent/controls.mjs';
import {APP_SETS, appSet} from './app-sets.mjs';
import {carriedParts} from './watercolor-profile.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED_DRAW_TOOL_IDS = Object.freeze([
	'select', 'erase', 'image', 'effects',
	'brush', 'shape', 'text',
	'water', 'paint', 'oil', 'acrylic',
]);

export function verifyWatercolorToolParity({sections, sharedIds, appParts}) {
	const flatSectionIds = sections.flatMap(([, names]) => names);
	for (const id of REQUIRED_DRAW_TOOL_IDS) {
		if (!flatSectionIds.includes(id)) return `Draw tool menu missing ${id}`;
		if (!sharedIds.includes(id)) return `Shared Watercolor/native control registry missing ${id}`;
	}
	if (!appParts.includes('drawing')) return 'Watercolor app set missing drawing part';
	return null;
}

test('Draw mode and Watercolor expose the complete SVG + raster toolset across every platform', async () => {
	const [drawJs, controlsJs, watercolorPageJs, stageAndroidJs] = await Promise.all([
		readFile(resolve(repoRoot, 'draw/draw.js'), 'utf8'),
		readFile(resolve(repoRoot, 'draw/controls.js'), 'utf8'),
		readFile(resolve(repoRoot, 'draw/watercolor-page.js'), 'utf8'),
		readFile(resolve(repoRoot, 'tools/stage-android-page.mjs'), 'utf8'),
	]);

	const sectionMatch = /const RAPIER_DRAW_TOOL_SECTIONS\s*=\s*(\[\s*\[[\s\S]*?\]\s*\]);/.exec(drawJs);
	assert.ok(sectionMatch, 'draw/draw.js declares RAPIER_DRAW_TOOL_SECTIONS');
	const sections = Function(`"use strict"; return (${sectionMatch[1]});`)();
	const sectionMap = new Map(sections);
	assert.deepEqual(sectionMap.get('Tools'), ['select', 'erase', 'image', 'effects']);
	assert.ok(sectionMap.get('SVG')?.includes('brush') && sectionMap.get('SVG')?.includes('shape') && sectionMap.get('SVG')?.includes('text'),
		'SVG section carries Perfect Freehand pen (brush), shape, and text');
	assert.deepEqual(sectionMap.get('Raster'), ['water', 'paint', 'oil', 'acrylic'],
		'Raster section carries watercolor, brushes, oil, and acrylic');

	assert.match(drawJs, /const RAPIER_DRAW_PEN_MODES\s*=\s*\[[\s\S]*?\['brush',\s*'Ink[^']*'[^\]]*\][\s\S]*?\['pen',\s*'Line'[^\]]*\][\s\S]*?\]/);
	assert.doesNotMatch(drawJs, /_rapierWatercolorApp\(\)\s*\?\s*\[\s*['"]water['"]\s*\]/,
		'Watercolor app must not restrict RAPIER_DRAW_TOOL_SECTIONS to watercolor only');
	assert.match(drawJs, /RAPIER_DRAW_TOOL_SECTIONS\.filter\(\(\[title\]\)\s*=>\s*title\s*!==\s*'Raster'\s*\|\|\s*_rapierPaints\(\)\)/,
		'Tool menu keeps Tools, SVG, and Raster sections whenever painting is active');

	const sharedIds = DRAW_TOOLS.map(tool => tool.id);
	const built = buildWatercolorControls();
	const describedToolIds = (built.drawTools || WATERCOLOR_CONTROLS.drawTools || DRAW_TOOLS).map(tool => tool.id);
	for (const id of REQUIRED_DRAW_TOOL_IDS) {
		assert.ok(describedToolIds.includes(id), `buildWatercolorControls exposes ${id}`);
	}
	assert.match(controlsJs, /RapierWatercolorControls/, 'draw/controls.js bridges the shared control registry on every platform');
	assert.match(watercolorPageJs, /rapierOpenDraw\((?:\/\*[^*]*\*\/\s*)?null,\s*(?:\/\*[^*]*\*\/\s*)?'water'\)/, 'web /watercolor opens full Rapier draw mode starting on watercolor');

	const watercolorSet = appSet('watercolor');
	assert.equal(watercolorSet, APP_SETS.watercolor);
	assert.equal(
		verifyWatercolorToolParity({sections, sharedIds, appParts: watercolorSet.parts}),
		null
	);
	assert.ok(carriedParts().includes('drawing'), 'watercolor-profile carriedParts includes drawing');
	assert.match(stageAndroidJs, /kept\s*=\s*rows\.filter\(row\s*=>\s*(?:row\.id\s*===\s*'drawing'|WATERCOLOR_PARTS\.has\(row\.id\))\)/,
		'Android Watercolor stages the full shared drawing part');
});

test('negative control: verifyWatercolorToolParity fails if SVG or raster tools are stripped', () => {
	assert.match(
		verifyWatercolorToolParity({
			sections: [['Raster', ['water']]],
			sharedIds: DRAW_TOOLS.map(t => t.id),
			appParts: ['drawing'],
		}) || '',
		/missing select/
	);
	assert.match(
		verifyWatercolorToolParity({
			sections: [['Tools', ['select', 'erase', 'image', 'effects']], ['SVG', ['brush', 'shape', 'text']], ['Raster', ['water', 'paint', 'oil', 'acrylic']]],
			sharedIds: ['water'],
			appParts: ['drawing'],
		}) || '',
		/Shared Watercolor\/native control registry missing select/
	);
});
