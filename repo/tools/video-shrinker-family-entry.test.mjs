// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';
import {FAMILY_PRODUCTS, familyProduct} from '../family/products.mjs';

test('Video Shrinker platform family entries match shipped platforms while icon assets live in apps/video-shrinker outside this source slice', () => {
	for (const id of ['android-videoshrinker', 'windows-videoshrinker']) {
		assert.equal(familyProduct(id).name, 'Video Shrinker');
	}
	assert.equal(FAMILY_PRODUCTS.some(p => p.platform === 'ios' && p.app === 'videoshrinker'), false);
	assert.equal(existsSync(new URL('../../apps/video-shrinker/vendor', import.meta.url)), true);
});
