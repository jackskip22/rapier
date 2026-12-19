// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {ANDROID_WATER_PRO_FEATURES, PRO_FEATURES} from '../family/products.mjs';

test('Pro sheet Sync line names the Sync choices that ship and never Google', () => {
	const syncLine = PRO_FEATURES.find(f => f.id === 'sync');
	assert.ok(syncLine, 'PRO_FEATURES includes sync feature row');
	assert.equal(syncLine.name, 'Sync with Cloudflare, Apple, Microsoft, GitHub or your own storage');
	for (const expected of ['Cloudflare', 'Apple', 'Microsoft', 'GitHub', 'your own storage']) {
		assert.ok(syncLine.name.includes(expected), `Sync line must name ${expected}`);
	}
	for (const row of [...PRO_FEATURES, ...ANDROID_WATER_PRO_FEATURES]) {
		assert.equal(/google|drive/i.test(row.name), false, `Pro feature row "${row.name}" must never mention Google or Google Drive`);
	}
});
