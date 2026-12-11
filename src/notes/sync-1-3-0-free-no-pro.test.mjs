// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {FREE_SYNC, familyProduct, pageProducts} from '../family/products.mjs';
import {CLOUDFLARE_SYNC, WEB_SYNC_PRO, OTHER_SYNC} from './sync-config.mjs';
import {proPage} from '../tools/pro-page.mjs';

test('Rapier 1.3.0 Sync free website options include Cloudflare, GitHub, iCloud, OneDrive, folder, WebDAV and S3; Android has no free Sync; Drive and Dropbox stay unregistered and no website Pro payment is wired', () => {
	assert.deepEqual([...FREE_SYNC], ['cloudflare', 'github', 'icloud', 'onedrive', 'companion', 'webdav', 's3', 'workspace']);
	assert.equal(familyProduct('web-rapier').free.sync, FREE_SYNC);
	assert.equal(familyProduct('android-rapier').free.sync, undefined);
	const page = pageProducts();
	assert.equal(page.APP_FREE_SYNC, undefined);
	for (const free of ['cloudflare', 'github', 'icloud', 'onedrive', 'companion', 'webdav', 's3']) {
		assert.ok(page.WEB_FREE_SYNC.includes(free), free);
	}
	for (const soon of ['drive', 'dropbox']) {
		assert.ok(!FREE_SYNC.includes(soon));
		assert.equal(OTHER_SYNC[soon].clientId, '');
	}
	assert.equal(CLOUDFLARE_SYNC.clientId, '');
	assert.equal(CLOUDFLARE_SYNC.browserRoundTripVerified, false);
	assert.match(OTHER_SYNC.icloud.apiToken, /^[0-9a-f]{64}$/);
	assert.ok(OTHER_SYNC.onedrive.clientId.length > 0);
	assert.equal(OTHER_SYNC.github.on, true);
	assert.equal(WEB_SYNC_PRO, false);
	const checkout = JSON.parse(readFileSync(new URL('../pro-checkout.json', import.meta.url), 'utf8'));
	assert.deepEqual(checkout, {pro: null, publicKey: null});
	assert.equal(proPage('<div><!-- PRO_CHECKOUT --></div>', checkout), '<div></div>');
});
