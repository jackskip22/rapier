// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const kt = readFileSync(new URL('../android/app/src/main/java/app/rapier/MainActivity.kt', import.meta.url), 'utf8');

test('a WebView below Chrome 140 is sent to the update screen on first start and on resume', () => {
	assert.match(kt, /const val WEBVIEW_FLOOR_MAJOR = 140/);
	const transport = kt.slice(kt.indexOf('private fun installHostTransport('));
	assert.match(transport.slice(0, 400), /!webViewMeetsFloor\(currentWebViewPackage\(\)\?\.versionName\)\) return false/);
	const ready = kt.slice(kt.indexOf('internal var webViewFeaturesReady'), kt.indexOf('internal var hostTransportInstaller'));
	assert.match(ready, /webViewMeetsFloor\(currentWebViewPackage\(\)\?\.versionName\)/);
});

test('an unreadable WebView version is not refused', () => {
	const fn = kt.slice(kt.indexOf('internal fun webViewMeetsFloor'));
	assert.match(fn.slice(0, 300), /toIntOrNull\(\) \?: return true/);
});
