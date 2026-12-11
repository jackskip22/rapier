// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {WATERCOLOR_FREE, watercolorFreeColors, watercolorFreeBrushes} from './watercolor-order.mjs';
import {familyProduct} from '../family/products.mjs';

test('Store apps that sell Pro keep the 5-color and 5-brush free table while iOS Watercolor unlocks all carried colors and brushes', () => {
	assert.deepEqual(WATERCOLOR_FREE.rapier, {colors: 5, brushes: 5});
	assert.deepEqual(WATERCOLOR_FREE.watercolor, {colors: 5, brushes: 5});
	assert.deepEqual(WATERCOLOR_FREE.ios, {colors: 12, brushes: 6});
	for (const id of ['android-rapier', 'android-watercolor', 'windows-watercolor', 'meta-watercolor']) {
		assert.deepEqual(familyProduct(id).free.watercolor, {colors: 5, brushes: 5}, id);
	}
	assert.equal(familyProduct('ios-watercolor').free.watercolor, WATERCOLOR_FREE.ios);
	const sampleColors = Array.from({length: 18}, (_, i) => ({id: 'c' + i}));
	const sampleBrushes = Array.from({length: 14}, (_, i) => ({id: 'b' + i}));
	assert.equal(watercolorFreeColors(sampleColors, 'rapier').size, 5);
	assert.equal(watercolorFreeColors(sampleColors, 'watercolor').size, 5);
	assert.equal(watercolorFreeColors(sampleColors, 'ios').size, 12);
	assert.equal(watercolorFreeBrushes(sampleBrushes, 'rapier').size, 5);
	assert.equal(watercolorFreeBrushes(sampleBrushes, 'watercolor').size, 5);
	assert.equal(watercolorFreeBrushes(sampleBrushes, 'ios').size, 6);
});
