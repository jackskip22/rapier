// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {OTHER_SYNC} from './sync-config.mjs';
import {CALLBACK_URI, beginSignIn} from './github-oauth.mjs';
import {providerRegistered, providerAvailability} from './sync-providers.mjs';
import {listProviders} from './cloud-providers.mjs';

test('GitHub sign-in for Sync is enabled on both the website and Android Rapier Sync with the finished GitHub App registration', async () => {
	assert.deepEqual(OTHER_SYNC.github, {
		clientId: 'Iv23liOJVS6E01tCaN5Y',
		appSlug: 'rapier-sync',
		redirectUri: 'https://rapier.website/sync/github',
		on: true,
	});
	assert.equal(CALLBACK_URI, 'https://rapier.website/sync/github');
	assert.equal(providerRegistered('github', OTHER_SYNC.github), true);
	assert.deepEqual(providerAvailability('github', {
		environment: {url: 'https://rapier.website/notes'},
		registration: OTHER_SYNC.github,
		listed: listProviders(),
	}), {ready: true, soon: false, reason: ''});
	const started = await beginSignIn({...OTHER_SYNC.github, random: n => new Uint8Array(n).fill(7)});
	assert.match(started.url, /^https:\/\/github\.com\/apps\/rapier-sync\/installations\/new\?state=/);
	const gradle = readFileSync(new URL('../android-sync/build.gradle.kts', import.meta.url), 'utf8');
	assert.match(gradle, /RAPIER_GITHUB_CLIENT_ID"\)\s*\?:\s*"Iv23liOJVS6E01tCaN5Y"/);
	assert.match(gradle, /RAPIER_GITHUB_APP_SLUG"\)\s*\?:\s*"rapier-sync"/);
	assert.match(gradle, /RAPIER_GITHUB_APP_ID"\)\s*\?:\s*"6056969"/);
});
