import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const gradle = readFileSync(new URL('../android/app/build.gradle.kts', import.meta.url), 'utf8');
const pins = JSON.parse(readFileSync(new URL('./toolchain.json', import.meta.url), 'utf8'));

test('the Android app installs only from Android 10, where a WebView that meets its Chrome 140 floor exists', () => {
	const minSdk = Number(/defaultConfig\s*\{[\s\S]*?minSdk\s*=\s*(\d+)/.exec(gradle)?.[1]);
	assert.equal(minSdk, 29, 'Android 8 and 9 stop at WebView 138, so the app would only ever show its update screen there');
	assert.equal(pins.android.minSdk, 29);
});
