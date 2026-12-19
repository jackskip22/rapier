// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SIGNING_CHECK_APPS, NATIVE_PLATFORMS, pageProducts} from '../family/products.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function filesUnder(dir) {
	if (!existsSync(dir)) return [];
	return readdirSync(dir).flatMap(name => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : filesUnder(path)) : [path];
	});
}

const holds = (dir, extensions, text) => filesUnder(join(root, dir)).some(path => extensions.some(ext => path.endsWith(ext)) && readFileSync(path, 'utf8').includes(text));

const MARKERS = Object.freeze({
	android: () => holds('android-sync/src/main', ['.kt'], 'class SigningCheckWorker'),
	windows: () => holds('windows/msix', ['.xml', '.appxmanifest'], 'rapier-signing-check'),
	ios: () => holds('ios-rapier', ['.plist', '.yml'], 'rapier.signing-check'),
});

test('the sender link names an app only when that app really does the check, and every app that does is named', () => {
	assert.deepEqual(Object.keys(MARKERS).sort(), [...NATIVE_PLATFORMS].sort());
	for (const app of SIGNING_CHECK_APPS) assert.ok(Object.hasOwn(MARKERS, app), app + ' is not an app');
	for (const [app, present] of Object.entries(MARKERS)) {
		assert.equal(SIGNING_CHECK_APPS.includes(app), present(), app + (present() ? ' does the check but is not named' : ' is named without a check'));
	}
	assert.deepEqual(pageProducts().SIGNING_CHECK_APPS, SIGNING_CHECK_APPS);
});
