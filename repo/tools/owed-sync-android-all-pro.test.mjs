// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {ANDROID_SYNC_IDENTITY, FAMILY_PRODUCTS, FREE_SYNC, familyProduct, pageProducts} from '../family/products.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('On Android no Sync choice is free and Sync has no price of its own: it is unlocked by Rapier Pro inside the Rapier Android app', () => {
	const androidRapier = familyProduct('android-rapier');
	const webRapier = familyProduct('web-rapier');

	assert.equal(androidRapier.free.sync, undefined, 'Android Rapier has no free Sync choices');
	assert.equal(androidRapier.unlocks.includes('sync'), true, 'Rapier Pro unlocks Sync on Android');
	assert.deepEqual(webRapier.free.sync, FREE_SYNC, 'Website keeps FREE_SYNC');

	assert.match(read(ANDROID_SYNC_IDENTITY.gradle), new RegExp(`applicationId = "${ANDROID_SYNC_IDENTITY.id.replaceAll('.', '\\.')}"`));
	assert.equal(ANDROID_SYNC_IDENTITY.includedWith, 'android-rapier');
	assert.equal(Object.hasOwn(ANDROID_SYNC_IDENTITY, 'purchase'), false);
	assert.equal(FAMILY_PRODUCTS.some(p => p.identity?.id === ANDROID_SYNC_IDENTITY.id), false, 'Rapier Sync is never a separately priced product');

	const syncGradle = read('android-sync/build.gradle.kts');
	assert.equal(/com\.android\.billingclient/i.test(syncGradle), false, 'Rapier Sync APK carries no Play Billing purchase of its own');

	const screenKt = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	const serviceKt = read('android-sync/src/main/java/app/rapier/sync/SyncService.kt');
	const outboxKt = read('android-sync/src/main/java/app/rapier/sync/PlainOutbox.kt');
	const workKt = read('android-sync/src/main/java/app/rapier/sync/OutboxWork.kt');
	assert.ok(/PRO_REQUIRED/.test(screenKt) && /BackgroundEntitlement/.test(screenKt));
	assert.ok(/PRO_REQUIRED/.test(serviceKt) && /hasProEntitlement/.test(serviceKt));
	assert.ok(/PRO_REQUIRED/.test(outboxKt) || /entitled/.test(outboxKt));
	assert.ok(/BackgroundEntitlement/.test(workKt) || /entitled/.test(workKt));
});

test('sync-ui.js proLocked gates every Sync choice on Android until Rapier Pro is unlocked', () => {
	const syncUiSrc = read('notes/sync-ui.js');
	const start = syncUiSrc.indexOf('const api = () => globalThis.RapierNotesSyncSession;');
	const end = syncUiSrc.indexOf('function admitProvider', start);
	assert.ok(start > 0 && end > start);

	const checkLocked = unlocked => {
		const ctx = vm.createContext({
			globalThis: {
				RapierNotesSyncSession: {WEB_SYNC_PRO: false},
				RapierProducts: pageProducts(),
				RapierPlatform: {environment: {id: 'android'}, pro: {supported: true}},
			},
			_rapierFeatureAllowed: feature => feature === 'sync' ? unlocked : false,
			RapierPro,
		});
		vm.runInContext(syncUiSrc.slice(start, end) + '\nglobalThis.proLocked = proLocked;', ctx);
		return ['cloudflare', 'github', 'folder', 'webdav', 's3', 'icloud', 'onedrive', 'companion', 'drive', 'dropbox', 'workspace']
			.map(p => [p, ctx.globalThis.proLocked(p)]);
	};

	for (const [provider, locked] of checkLocked(false)) {
		assert.equal(locked, true, provider + ' must require Rapier Pro on Android');
	}
	for (const [provider, locked] of checkLocked(true)) {
		assert.equal(locked, false, provider + ' must unlock once Rapier Pro is unlocked on Android');
	}
});
