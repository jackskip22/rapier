// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerMjs = readFileSync(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
const workerSha = createHash('sha256').update(workerMjs, 'utf8').digest('hex');

const setupKt = readFileSync(join(repoRoot, 'android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt'), 'utf8');
const nativeKt = readFileSync(join(repoRoot, 'android-sync/src/main/java/app/rapier/sync/NativeCloudflare.kt'), 'utf8');
const screenKt = readFileSync(join(repoRoot, 'android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt'), 'utf8');
const witnessKt = readFileSync(join(repoRoot, 'android-sync/tests/NativeOAuthWitness.kt'), 'utf8');
const unitTestKt = readFileSync(join(repoRoot, 'android-sync/src/test/java/app/rapier/sync/CloudflareDeviceKeysTest.kt'), 'utf8');

function decodeKotlinStringLiteral(literal) {
	let out = '';
	for (let i = 0; i < literal.length; i++) {
		const ch = literal[i];
		if (ch !== '\\') { out += ch; continue; }
		const next = literal[++i];
		if (next === 'n') out += '\n';
		else if (next === 'r') out += '\r';
		else if (next === 't') out += '\t';
		else if (next === '\\') out += '\\';
		else if (next === '"') out += '"';
		else if (next === '$') out += '$';
		else if (next === 'u') { out += String.fromCharCode(parseInt(literal.slice(i + 1, i + 5), 16)); i += 4; }
		else throw new Error('unexpected escape \\' + next);
	}
	return out;
}

test('Android CloudflareSetup pins WORKER_VERSION 5 and exact v5 sync-sqlite-worker.mjs source', () => {
	assert.match(setupKt, /const val WORKER_VERSION = "5"/);
	const m = /val WORKER_SOURCE: String = "((?:\\.|[^"\\])*)"/.exec(setupKt);
	assert.ok(m, 'WORKER_SOURCE literal must exist');
	const decoded = decodeKotlinStringLiteral(m[1]);
	const decodedSha = createHash('sha256').update(decoded, 'utf8').digest('hex');
	assert.equal(decodedSha, workerSha, 'Android WORKER_SOURCE SHA-256 must match workspace/sync-sqlite-worker.mjs');
	assert.equal(decoded, workerMjs);
	assert.ok(witnessKt.includes(`"${workerSha}"`), 'NativeOAuthWitness AS604_CLOUDFLARE_SOURCE_DRIFT must pin exact v5 SHA-256');
});

test('Android CloudflareSetup, NativeCloudflare, and PlainSetupScreen implement device-key mint, OAuth drop, upgrade, and device list without prohibited copy', () => {
	for (const symbol of ['data class DeviceRow', 'fun isDeviceKey(', 'fun mintDeviceKey(', 'fun listDevices(', 'fun removeDevice(']) {
		assert.ok(setupKt.includes(symbol), 'CloudflareSetup.kt missing ' + symbol);
	}
	for (const symbol of ['cloudflare-device-key-', 'mintAndDropOAuth', 'fun listDevices(', 'fun removeDevice(']) {
		assert.ok(nativeKt.includes(symbol), 'NativeCloudflare.kt missing ' + symbol);
	}
	assert.ok(screenKt.includes('"Cloudflare devices"'), 'PlainSetupScreen.kt must offer Cloudflare devices');
	assert.ok(screenKt.includes('openCloudflareDevices'), 'PlainSetupScreen.kt must implement openCloudflareDevices');

	const deviceBlock = screenKt.slice(screenKt.indexOf('openCloudflareDevices'));
	assert.ok(deviceBlock.length > 100);
	for (const match of deviceBlock.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"/g)) {
		const str = match[1];
		assert.equal(str.includes(';'), false, 'no semicolons in Android device UI string: ' + str);
		assert.equal(/on this device/i.test(str), false, 'no "on this device" in Android device UI string: ' + str);
	}
	assert.ok(unitTestKt.includes('setupMintsWorkerDeviceKeyRevokesOAuthAndSyncsWithZeroCloudflareApiCalls'));
});
