// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readRepo(rel) {
	return readFileSync(resolve(repoRoot, rel), 'utf8');
}

test('Rapier Sync ProviderSetupActivity and PlainSetupScreen handle predictive and legacy Back, dismiss dialogs, and restore non-secret setup state', () => {
	const manifest = readRepo('android-sync/src/main/AndroidManifest.xml');
	const setupActivity = readRepo('android-sync/src/main/java/app/rapier/sync/ProviderSetupActivity.kt');
	const setupScreen = readRepo('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	const syncActivity = readRepo('android-sync/src/main/java/app/rapier/sync/SyncActivity.kt');

	assert.match(manifest, /android:enableOnBackInvokedCallback="true"/);
	assert.match(setupActivity, /onBackInvokedDispatcher\.registerOnBackInvokedCallback/);
	assert.match(setupActivity, /override fun onBackPressed\(\)/);
	assert.match(setupScreen, /internal fun consumesBack\(\):\s*Boolean/);
	assert.match(setupScreen, /internal fun handleBack\(\):\s*Boolean/);

	assert.match(syncActivity, /private fun presentDialog\(/);
	assert.match(syncActivity, /activeDialog\?\.dismiss\(\)/);
	assert.match(setupScreen, /private fun presentDialog\(/);
	assert.doesNotMatch(setupScreen.slice(setupScreen.indexOf('private fun showJoinQr(')), /\.show\(\)\s*\n/);

	const saveBody = setupScreen.slice(setupScreen.indexOf('fun save(out: Bundle)'), setupScreen.indexOf('fun close()'));
	assert.match(saveBody, /cloudflareAccountCustody/);
	assert.match(saveBody, /replacingDestinationId/);
	assert.match(saveBody, /folderValue/);
	assert.doesNotMatch(saveBody, /password|secretAccessKey|accessKeyId/);
});

test('WidgetConfigurationActivity preserves sub-screen across recreation and handles predictive and legacy Back', () => {
	const widgetKt = readRepo('android/app/src/main/java/app/rapier/WidgetConfigurationActivity.kt');
	assert.match(widgetKt, /state\?\.getString\("choosing"\)/);
	assert.match(widgetKt, /outState\.putString\("choosing",\s*it\.name\)/);
	assert.match(widgetKt, /onBackInvokedDispatcher\.registerOnBackInvokedCallback/);
	assert.match(widgetKt, /override fun onBackPressed\(\)/);
	assert.match(widgetKt, /!isFinishing\s*&&\s*!isDestroyed\s*&&\s*choosing\s*!=\s*null/);
});

test('RapierShareIntake, RapierDocuments, and MainActivity enforce ProviderIO timeouts and private FD checks while keeping ShareInboxWitness JVM-clean', () => {
	const shareKt = readRepo('android/app/src/main/java/app/rapier/RapierShareIntake.kt');
	const docsKt = readRepo('android/app/src/main/java/app/rapier/RapierDocuments.kt');
	const mainKt = readRepo('android/app/src/main/java/app/rapier/MainActivity.kt');

	const strippedShare = shareKt.replace(/^package .*\n|^import .*\n/gm, '');
	assert.doesNotMatch(strippedShare, /\b(?:ProviderIO|ParcelFileDescriptor|Os)\b/);
	assert.match(shareKt, /openStream:\s*\(Uri\)\s*->\s*java\.io\.InputStream\?/);

	assert.match(mainKt, /documents\.sharedInputsFromIntent\(intent\)/);
	assert.match(mainKt, /documents\.viewedJpegXlFromUri\(data,\s*type\)/);
	assert.match(docsKt, /internal fun externalProviderInput\(uri:\s*Uri,\s*io:\s*ProviderIO\s*=\s*ProviderIO\.shared\)/);
	assert.match(docsKt, /ParcelFileDescriptor\.dup\(stream\.fd\)\.use\s*\{\s*dup\s*->\s*Os\.readlink\("\/proc\/self\/fd\/\$\{dup\.fd\}"\)\s*\}/);

	const providerInputMatch = /^    private fun providerInput\(uri: Uri\): InputStream\? = ProviderIO\.shared\.input \{ activity\.contentResolver\.openInputStream\(uri\) \}$/m;
	assert.match(docsKt, providerInputMatch);
});

test('VoiceCaptureService, RapierPlaybackService, and AndroidSpeechEngine harden foreground promotion, onlyAlertOnce, and Looper timeout cleanup', () => {
	const voiceKt = readRepo('android/app/src/main/java/app/rapier/VoiceCaptureService.kt');
	const playbackKt = readRepo('android/app/src/main/java/app/rapier/RapierPlaybackService.kt');
	const speechKt = readRepo('android/app/src/main/java/app/rapier/AndroidSpeechEngine.kt');

	assert.match(voiceKt, /\.setOnlyAlertOnce\(true\)/);
	assert.match(voiceKt, /override fun onTimeout\(/);
	assert.match(voiceKt, /manager\.notify\(ID,\s*notification\)/);
	assert.match(voiceKt, /catch\s*\(_:\s*RuntimeException\)/);

	assert.match(playbackKt, /override fun onTimeout\(/);
	const playBody = playbackKt.slice(playbackKt.indexOf('private fun play()'), playbackKt.indexOf('private fun pause('));
	assert.match(playBody, /catch\s*\(_:\s*RuntimeException\)/);

	const checkBody = speechKt.slice(speechKt.indexOf('override fun check('), speechKt.indexOf('override fun start('));
	assert.match(checkBody, /removeCallbacks/);
});
