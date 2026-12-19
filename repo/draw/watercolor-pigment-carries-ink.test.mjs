// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {WATER_PIGMENTS, WATER_BRUSHES, WATER_PAPERS, WATER_STRENGTHS, WATER_TOOLS, admitWaterPigment, isWaterSpecialtyPigment, waterBrushById, waterHandSize, waterPaperById, waterPigmentById, waterStrengthOf} from './water-data.mjs';
import {waterPigmentColour} from './water.mjs';
import * as Order from './watercolor-order.mjs';

test('choosing a Water pigment carries its display color into _rapierDrawState.ink across Pen and Paint switches', () => {
	const state = {open: true, session: 1, tool: 'water', ink: null, inkChosen: false, waterSettings: null, waterPanel: null, waterBrushes: [], recipe: {shapes: []}};
	let updatedInkBtn = 0;
	let clearedHead = 0;
	const ctx = vm.createContext({
		console, structuredClone, localStorage: {getItem: () => null, setItem: () => {}}, document: {activeElement: null}, CSS: {escape: s => s},
		RAPIER_DRAW_ICON_WRAP: svg => '<svg>' + svg + '</svg>',
		RAPIER_DRAW_ICONS: {brush: '', erase: '', pen: '', type: '', canvas: '', upload: '', download: '', trash: '', dropper: '', tool: '', lock: '', image: ''},
		RAPIER_PAINT_ICON_WATER: '', RAPIER_PAINT_ICON_GAUGE_FIRM: '', RAPIER_PAINT_ICON_GAUGE_LIGHT: '',
		_rapierDrawState: state, _rapierDrawTool: () => state.tool,
		_rapierPaintHeadClear: () => { clearedHead++; },
		_rapierDrawUpdateInkBtn: () => { updatedInkBtn++; },
		_rapierPaintSyncSet: () => {},
		_rapierWaterProAvailable: () => true, _rapierWaterProFree: () => true, _rapierWaterCarried: () => true, _rapierWaterChoiceLocked: () => false,
		_rapierWatercolorApp: () => false, _rapierWatercolorDemo: () => false, RapierWatercolorOrder: Order,
		RapierDrawWater: {WATER_PIGMENTS, WATER_BRUSHES, WATER_PAPERS, WATER_PRO_PAPERS: [], WATER_STRENGTHS, WATER_TOOLS, WATER_PAPER_UNITS: 400, WATER_PAPER_SEED: 1, admitWaterPigment, isWaterSpecialtyPigment, waterBrushById, waterHandSize, waterPaperById, waterPigmentById, waterPigmentColour, waterStrengthOf},
	});
	ctx.globalThis = ctx;
	vm.runInContext(readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8'), ctx);
	ctx._rapierWaterSet('pigment', 'pyrrol-scarlet');
	const expected = waterPigmentColour('pyrrol-scarlet');
	assert.equal(state.ink, expected);
	assert.equal(state.inkChosen, true);
	assert.equal(clearedHead, 1);
	assert.equal(updatedInkBtn, 1);
});
