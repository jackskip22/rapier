// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('Watercolor Android manifest and ManifestPolicy strip unused foreground-service, network-state, wake-lock, and boot permissions and services', () => {
	const watercolorXml = read('android/app/src/watercolor/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '');
	for (const perm of [
		'android.permission.ACCESS_NETWORK_STATE',
		'android.permission.FOREGROUND_SERVICE',
		'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
		'android.permission.WAKE_LOCK',
		'android.permission.RECEIVE_BOOT_COMPLETED',
	]) {
		const escaped = perm.replace(/\./g, '\\.');
		assert.match(
			watercolorXml,
			new RegExp(`<uses-permission\\s+android:name="${escaped}"\\s+tools:node="remove"\\s*/>`),
			`Watercolor manifest must remove unused permission ${perm}`,
		);
	}

	for (const [tag, cls] of [
		['service', 'com.google.android.play.core.assetpacks.AssetPackExtractionService'],
		['service', 'com.google.android.play.core.assetpacks.ExtractionForegroundService'],
		['receiver', 'com.google.android.play.core.assetpacks.SessionStateBroadcastReceiver'],
		['service', 'androidx.work.impl.background.systemjob.SystemJobService'],
		['receiver', 'androidx.work.impl.background.systemalarm.RescheduleReceiver'],
		['receiver', 'androidx.work.impl.utils.ForceStopRunnable$BroadcastReceiver'],
	]) {
		const escaped = cls.replace(/[.$]/g, '\\$&');
		assert.match(
			watercolorXml,
			new RegExp(`<${tag}\\s+android:name="${escaped}"\\s+tools:node="remove"\\s*/>`),
			`Watercolor manifest must remove unused ${tag} ${cls}`,
		);
	}

	const policyKt = read('android/buildSrc/src/main/kotlin/ManifestPolicy.kt');
	assert.match(
		policyKt,
		/"watercolor"\s*->\s*setOf\("com\.android\.vending\.BILLING",\s*"\$applicationId\.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"\)\s*\n/,
		'ManifestPolicy must allow only BILLING and DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION for Watercolor',
	);
	assert.match(
		policyKt,
		/if\s*\(components\.any\s*\{\s*it\.tagName\s+in\s+setOf\("service",\s*"receiver"\)\s*\}\)/,
		'ManifestPolicy.verifyWatercolor must reject any service or receiver in Watercolor',
	);

	const witnessKt = read('android/buildSrc/tests/ManifestWitness.kt');
	const fixtureBlock = /private fun watercolorFixture[\s\S]*?\n\}/.exec(witnessKt)?.[0] || '';
	assert.ok(fixtureBlock, 'ManifestWitness.kt must define watercolorFixture');
	for (const forbidden of [
		'ACCESS_NETWORK_STATE',
		'FOREGROUND_SERVICE',
		'FOREGROUND_SERVICE_DATA_SYNC',
		'WAKE_LOCK',
		'RECEIVE_BOOT_COMPLETED',
		'AssetPackExtractionService',
		'SystemJobService',
	]) {
		assert.equal(fixtureBlock.includes(forbidden), false, `watercolorFixture must not include ${forbidden}`);
	}
});

test('Rapier and Watercolor WebView DownloadListener routes HTTP(S) downloads through Play Families grown-ups gate', () => {
	const mainKt = read('android/app/src/main/java/app/rapier/MainActivity.kt');
	const listenerBlock = /wv\.setDownloadListener\s*\{[\s\S]*?\n\s{8}\}/.exec(mainKt)?.[0] || '';
	assert.ok(listenerBlock, 'MainActivity.kt must configure wv.setDownloadListener');
	assert.equal(
		listenerBlock.includes('startActivity'),
		false,
		'setDownloadListener must never call startActivity directly and bypass the Play Families grown-ups gate',
	);
	assert.match(
		listenerBlock,
		/postHostEvent\("external\.requested",/,
		'setDownloadListener must emit external.requested like shouldOverrideUrlLoading',
	);
});

test('Rapier Sync provides an in-app Privacy policy row linking https://rapier.website/privacy in CompanionLook flat style', () => {
	const syncKt = read('android-sync/src/main/java/app/rapier/sync/SyncActivity.kt');
	assert.match(syncKt, /text\s*=\s*"Privacy policy"/, 'SyncActivity must render a Privacy policy choice row');
	assert.match(syncKt, /https:\/\/rapier\.website\/privacy/, 'SyncActivity must link https://rapier.website/privacy');
	assert.match(syncKt, /Intent\.ACTION_VIEW/, 'SyncActivity must open the privacy URL with ACTION_VIEW');
	assert.match(syncKt, /Intent\.CATEGORY_BROWSABLE/, 'SyncActivity must mark the browser intent CATEGORY_BROWSABLE');
	for (const literal of syncKt.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)) {
		assert.equal(literal[1].includes(';'), false, `Public/string literal in SyncActivity.kt must not contain semicolons: ${literal[0]}`);
	}
});
