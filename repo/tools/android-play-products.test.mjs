// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {familyProduct} from '../family/products.mjs';

test('Android Play bundle targets (Watercolor, Opus Converter, Video Shrinker) are registered with Play package ids and lifetime SKUs while Play licensing keys stay outside Git', () => {
	for (const app of ['watercolor', 'opusconverter', 'videoshrinker']) {
		const row = familyProduct('android-' + app);
		assert.equal(row.platform, 'android');
		assert.equal(row.identity.id, ['app', app].join('.'));
		assert.equal(row.purchase.id, app + 'pro');
		assert.equal(row.purchase.kind, 'lifetime');
	}
	for (const rel of ['../family/products.mjs', '../android-sync/build.gradle.kts']) {
		assert.doesNotMatch(readFileSync(new URL(rel, import.meta.url), 'utf8'), /MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A/);
	}
});
