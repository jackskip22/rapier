// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {DRAW_TOOLS} from '../agent/controls.mjs';

const drawJs = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

test('Watercolor draw mode menu with Pro lists Tools: Select, Eraser, Image, Effects (Beta); SVG: Pen, Shape, Text; Raster: Watercolor, Brushes, Oil (Beta), Acrylic (Beta)', () => {
	const secStart = drawJs.indexOf('const RAPIER_DRAW_TOOL_SECTIONS =');
	const wordFn = drawJs.indexOf('function _rapierDrawToolWord(');
	const wordEnd = drawJs.indexOf('\n}', wordFn) + 2;
	const galStart = drawJs.indexOf('function _rapierDrawGalleryOffered()');
	const galEnd = drawJs.indexOf('\n', galStart) + 1;

	const ctx = vm.createContext({
		RAPIER_DRAW_ICONS: {},
		_rapierPartAvailable: part => part !== 'presets',
		_rapierPresetPart: null,
		RapierPlatform: {environment: {id: 'windows', app: 'watercolor', store: true}},
	});
	ctx.globalThis = ctx;
	vm.runInContext(
		drawJs.slice(secStart, wordEnd) + '\n' + drawJs.slice(galStart, galEnd) +
		'\nglobalThis.menu = Object.fromEntries(RAPIER_DRAW_TOOL_SECTIONS.map(([title, names]) => [title, names.filter(n => n !== "gallery" || _rapierDrawGalleryOffered()).map(n => _rapierDrawToolWord(n, false))]));',
		ctx,
	);

	assert.deepEqual(JSON.parse(JSON.stringify(ctx.menu)), {
		Tools: ['Select', 'Eraser', 'Image', 'Effects (Beta)'],
		SVG: ['Pen', 'Shape', 'Text'],
		Raster: ['Watercolor', 'Brushes', 'Oil (Beta)', 'Acrylic (Beta)'],
	});
	assert.equal(DRAW_TOOLS.find(t => t.id === 'effects')?.label, 'Effects (Beta)');
});
