// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeProduct, pageProducts} from '../family/products.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('on-android-no-sync-choice-is-free-every-one-cloudflare-github-fo', () => {
	const androidRapier = nativeProduct('android', 'rapier');
	assert.ok(androidRapier.product, 'Rapier Pro product is defined on Rapier Android');
	const productsSrc = readFileSync(resolve(repo, 'family/products.mjs'), 'utf8');
	assert.doesNotMatch(productsSrc, /sync_pro|rapier_sync_price/i, 'Sync has no separate price or SKU of its own');

	const notesJs = readFileSync(resolve(repo, 'notes/notes.js'), 'utf8');
	assert.doesNotMatch(notesJs, /_rapierRequireFeature\('sync'/, 'A tap on an Android Sync button opens no Pro popup');
	assert.match(notesJs, /_rapierSyncGrey\?\.\(/, 'Both Sync boxes are greyed on Android');

	for (const ktRel of [
		'android-sync/src/main/java/app/rapier/sync/SyncService.kt',
		'android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt',
		'android-sync/src/main/java/app/rapier/sync/OutboxWork.kt',
		'android-sync/src/main/java/app/rapier/sync/PlainOutbox.kt',
	]) {
		const kt = readFileSync(resolve(repo, ktRel), 'utf8');
		assert.match(kt, /requirePro|hasProEntitlement|BackgroundEntitlement|entitled\(\)|proAllowed\(\)/, ktRel + ' gates syncing on Rapier Pro entitlement from main Rapier Android app');
	}
	assert.ok(pageProducts(), 'pageProducts catalog remains valid');
});
