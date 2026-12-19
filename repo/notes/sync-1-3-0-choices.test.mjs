// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {OTHER_SYNC} from './sync-config.mjs';
import {listProviders} from './cloud-providers.mjs';
import {PROVIDERS, OTHER_PROVIDERS, providerAvailability} from './sync-providers.mjs';

test('1.3.0 provider list carries GitHub, iCloud, Google Drive, OneDrive and Dropbox with active registrations ready', () => {
	assert.deepEqual(Object.keys(PROVIDERS), ['github', 'icloud', 'drive', 'onedrive', 'dropbox']);
	assert.deepEqual([...OTHER_PROVIDERS], ['github', 'icloud', 'drive', 'onedrive', 'dropbox']);
	const listed = listProviders(OTHER_SYNC);
	const env = {url: 'https://rapier.website/notes', native: false, framed: false};
	for (const id of ['github', 'icloud', 'onedrive']) {
		const gate = providerAvailability(id, {environment: env, registration: OTHER_SYNC[id], listed});
		assert.deepEqual(gate, {ready: true, soon: false, reason: ''}, id);
	}
	for (const id of ['drive', 'dropbox']) {
		const gate = providerAvailability(id, {environment: env, registration: OTHER_SYNC[id], listed});
		assert.equal(gate.ready, false, id);
		assert.equal(gate.soon, true, id);
	}
});
