// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {encodeRgb, encodeHex, waterMixes, WHITE} from './water-color.mjs';
import {WATER_PIGMENTS, WATER_SPECIALTY_PIGMENTS, admitWaterPigment, mixWaterPigments, waterPigmentById} from './water-data.mjs';
import {waterPigmentColour, waterPigmentFromRGB} from './water.mjs';
import * as Order from './watercolor-order.mjs';

test('encoding pure white and sampling white raster paint produce pickable white gouache coefficients', () => {
	assert.deepEqual(Array.from(encodeRgb([1, 1, 1])), Array.from(WHITE));
	assert.deepEqual(Array.from(encodeHex('#ffffff')), Array.from(WHITE));
	const sampled = waterPigmentFromRGB(1, 1, 1);
	assert.equal(sampled.coefficients.some(value => value !== 0), true);
	assert.equal(sampled.coefficients[7], 1);
	assert.ok(admitWaterPigment(sampled));
	assert.match(waterPigmentColour(sampled), /^#[0-9a-f]{6}$/);
});

test('waterMixes and Find mix include White Gouache for white targets without disturbing non-white mixes', async () => {
	const ordered = Order.watercolorOrdered(WATER_PIGMENTS);
	const whiteMixes = waterMixes([1, 1, 1], ordered);
	assert.deepEqual(whiteMixes[0].paints.map(row => row.id), ['white-gouache']);
	assert.ok(whiteMixes[0].coefficients[7] > 0);
	assert.equal(waterMixes([0x2e / 255, 0x6f / 255, 0x4e / 255], ordered)[0].paints[0].id, 'phthalo-green');

	let dropperPick = null;
	let dialogSpec = null;
	const state = {open: true, session: 1, tool: 'water', waterPalettePanel: false, waterPalettes: null, waterPaletteId: ''};
	const ctx = vm.createContext({
		console, structuredClone, AbortController, URL, Blob, DOMException, Set, Map, Promise, Math, Number, String, Array, Object, JSON, parseInt,
		_rapierDrawState: state,
		_rapierWaterEngine: () => ({WATER_PIGMENTS, WATER_SPECIALTY_PIGMENTS, waterPigmentById, waterMixes, mixWaterPigments, waterPigmentColour, admitWaterPigment}),
		_rapierWaterPigmentsOrdered: rows => Order.watercolorOrdered(rows),
		_rapierDrawOpenDropper: async (_mode, onPick) => { dropperPick = onPick; },
		_openFieldDialog: spec => { dialogSpec = spec; return {overlay: {querySelectorAll: () => []}, signal: new AbortController().signal}; },
		showToast: () => {},
		RapierWatercolorOrder: Order,
		RapierPlatform: {environment: {id: 'android', app: 'rapier'}, water: {available: true, authorize: async () => ({authorized: true})}},
		document: {createElement: () => ({className: '', style: {}, before: () => {}})},
	});
	ctx.globalThis = ctx;
	vm.runInContext(readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8'), ctx);
	await ctx._rapierWaterProFind();
	dropperPick('#ffffff');
	assert.equal(dialogSpec.fields[0].options[0].label, 'White Gouache');
	assert.equal(await dialogSpec.prepare(['0']), 'white-gouache');
});
