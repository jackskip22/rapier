// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {familyProduct} from '../family/products.mjs';

test('Watercolor for iOS locked color/brush notice says only "Rapier exclusive" with no link, lock, or payment', () => {
	assert.match(familyProduct('ios-watercolor').status, /free until GST/i);
	const waterPro = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');
	const match = /const RAPIER_WATER_MORE_IN_RAPIER\s*=\s*'([^']+)'/.exec(waterPro);
	assert.equal(match?.[1], 'Rapier exclusive');
	assert.doesNotMatch(match[1], /https?:|rapier\.website|\$|buy|pro|unlock|lock/i);
	assert.match(waterPro, /showToast\(RAPIER_WATER_MORE_IN_RAPIER,\s*'info'\)/);
	assert.match(readFileSync(new URL('./controls.js', import.meta.url), 'utf8'), /reason:\s*'locked'/);
});
