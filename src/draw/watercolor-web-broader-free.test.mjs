// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {WATER_PIGMENTS, WATER_BRUSHES} from './water-data.mjs';
import * as Order from './watercolor-order.mjs';
import {familyProduct} from '../family/products.mjs';

const waterPro = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');

function countUnlockedOn(platformId) {
	const orderedPigments = Order.watercolorOrdered(WATER_PIGMENTS);
	const orderedBrushes = Order.watercolorBrushesOrdered(WATER_BRUSHES);
	const ctx = vm.createContext({
		RapierWatercolorOrder: Order,
		RapierPlatform: {
			environment: {id: platformId, app: 'rapier'},
			water: {available: false, authorize: async () => ({authorized: false})},
		},
		_rapierWaterEngine: () => ({WATER_PIGMENTS, WATER_BRUSHES}),
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(waterPro + '\nglobalThis.isFree = _rapierWaterProFree;', ctx);
	return {
		colors: orderedPigments.filter(p => ctx.isFree('pigment', p.id)).length,
		brushes: orderedBrushes.filter(b => ctx.isFree('brush', b.id)).length,
		totalColors: orderedPigments.length,
		totalBrushes: orderedBrushes.length,
	};
}

test('rapier.website free watercolor gives a broader range (12 colors, 6 brushes) than the Store apps (5, 5) while keeping the full 18-pigment + 14-brush Pro range Pro', () => {
	assert.ok(Order.WATERCOLOR_FREE.web.colors > Order.WATERCOLOR_FREE.rapier.colors);
	assert.equal(Order.WATERCOLOR_FREE.web.colors, 12);
	assert.equal(Order.WATERCOLOR_FREE.web.brushes, 6);
	assert.equal(Order.WATERCOLOR_FREE.rapier.colors, 5);
	assert.equal(Order.WATERCOLOR_FREE.rapier.brushes, 5);
	assert.equal(Order.WATERCOLOR_FREE.watercolor.colors, 5);
	assert.equal(Order.WATERCOLOR_FREE.watercolor.brushes, 5);
	assert.equal(familyProduct('web-rapier').free.watercolor, Order.WATERCOLOR_FREE.web);
	assert.equal(familyProduct('web-watercolor').free.watercolor, Order.WATERCOLOR_FREE.web);

	const web = countUnlockedOn('web');
	const android = countUnlockedOn('android');
	assert.equal(web.colors, 12);
	assert.ok(web.colors < web.totalColors, 'remaining standard pigments stay Pro on the website');
	assert.equal(web.brushes, 6);
	assert.ok(web.brushes < web.totalBrushes, 'remaining brushes stay Pro on the website');
	assert.equal(android.colors, 5);
	assert.equal(android.brushes, 5);
});
