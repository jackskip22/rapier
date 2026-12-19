// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {familyProduct} from '../family/products.mjs';
import {DOORS} from '../door-worker.js';

test('every Watercolor app is named plain "Watercolor", never "Real Watercolor" or "Realistic Watercolor", while realistic/real appear in search/description text', () => {
	for (const id of ['android-watercolor', 'windows-watercolor', 'ios-watercolor', 'web-watercolor']) {
		assert.equal(familyProduct(id).name, 'Watercolor', id);
	}
	assert.equal(familyProduct('windows-watercolor').identity.displayName, 'Watercolor');
	assert.equal(DOORS['/watercolor'].name, 'Watercolor');
	assert.match(DOORS['/watercolor'].title, /realistic watercolor/i);
	assert.match(DOORS['/watercolor'].description, /real watercolor/i);
});
