// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {SYNC_RETURN_PATHS} from './app-links.mjs';
import {readICloudRedirect} from '../notes/icloud-auth.mjs';
import {DEFAULT_ZONE_NAME, RECORD_TYPE, CLOUDKIT_ASSET_MAX_BYTES, CHUNK_BYTES, recordNameForPath} from '../notes/plain-icloud.mjs';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = rel => readFileSync(join(repoRoot, rel), 'utf8');

test('Android NativeICloud matches website CloudKit schema, token decoding, and Sync rulings', async () => {
	const kt = read('android-sync/src/main/java/app/rapier/sync/NativeICloud.kt');
	assert.ok(kt.includes(`const val DEFAULT_ZONE = "${DEFAULT_ZONE_NAME}"`));
	assert.ok(kt.includes(`const val RECORD_TYPE = "${RECORD_TYPE}"`));
	assert.ok(kt.includes('const val CLOUDKIT_ASSET_MAX_BYTES = 50L * 1024 * 1024'));
	assert.equal(CLOUDKIT_ASSET_MAX_BYTES, 50 * 1024 * 1024);

	assert.ok(kt.includes(`const val CHUNK_BYTES = ${CHUNK_BYTES / 1024} * 1024`), 'the phone splits files where the website does');
	assert.doesNotMatch(kt, /assets\/upload|"ASSET"|"ASSETID"/, 'the phone writes file bytes as BYTES records, never an Asset');

	assert.doesNotMatch(kt, /URLDecoder\.decode/, 'URLDecoder.decode corrupts raw + characters in CloudKit tokens');
	const sampleQuery = '?ckSession=abc+def%2Bghi%3D%3D&ckWebAuthToken=fallback+tok%2F1&extra=ignored';
	assert.deepEqual(readICloudRedirect(sampleQuery), ['abc+def+ghi==', 'fallback+tok/1']);
	assert.match(kt, /listOfNotNull\(found\["ckSession"\],\s*found\["ckWebAuthToken"\]\)/, 'ckSession must be tried before ckWebAuthToken');

	assert.equal(await recordNameForPath('Rapier Notes/Welcome.md'), 'rf_bd0e2f3b46e76a4edebc6bafdcfd5bf5fe6a12e95ae18d0054c82907a967bcaa');
	assert.match(kt, /"rf_"\s*\+\s*SyncPolicy\.digest\(fullPath\.toByteArray\(Charsets\.UTF_8\)\)/);

	for (const junk of ['.DS_Store', 'Thumbs.db', 'desktop.ini', '._']) {
		assert.ok(kt.includes(`"${junk}"`), `NativeICloud listing must ignore ${junk}`);
	}
	assert.ok(kt.includes('"ZONE_NOT_FOUND"'), 'ZONE_NOT_FOUND must hold Sync rather than recreating an empty zone');
	assert.ok(kt.includes('"NOT_FOUND"'), 'CloudKit Web Services NOT_FOUND must be handled alongside RECORD_NOT_FOUND');
	assert.ok(kt.includes('"EXISTS"'), 'zones/modify EXISTS must mark the zone ready');
});

test('Android Sync companion manifest, ManifestPolicy, setup screen, and JVM witness wire iCloud cleanly', () => {
	const syncManifest = read('android-sync/src/main/AndroidManifest.xml');
	assert.match(syncManifest, /android:name="app\.rapier\.sync\.ICloudCallbackActivity"/);
	const mainPerms = [...read('android/app/src/main/AndroidManifest.xml').replace(/<!--[\s\S]*?-->/g, '').matchAll(/<uses-permission[^>]+>/g)].map(m => m[0]);
	const syncPerms = [...syncManifest.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<uses-permission[^>]+>/g)].map(m => m[0]);
	assert.equal(syncPerms.filter(p => p.includes('android.permission.INTERNET')).length, 1);
	assert.ok(mainPerms.every(p => !p.includes('INTERNET') || p.includes('tools:node="remove"')));

	const policy = read('android/buildSrc/src/main/kotlin/ManifestPolicy.kt');
	assert.equal((policy.match(/app\.rapier\.sync\.ICloudCallbackActivity/g) || []).length, 2, 'ManifestPolicy must allow ICloudCallbackActivity as a verified web callback');

	const screen = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.match(screen, /if \(id == NativeICloud\.SERVICE\) \{ signInICloud\(name\); return \}/);
	assert.match(screen, /NativeICloud\.completePlain\(/);
	assert.doesNotMatch(screen, /NOT_PRIVATE/, 'removed NOT_PRIVATE label must not return');

	const protocol = read('android/sync-contract/kotlin/app/rapier/sync/SyncProtocol.kt');
	assert.match(protocol, /PLAIN_DESTINATION = Regex\("\(\[a-f0-9\]\{32\}\)\/\([^)]*\bicloud\b/);

	const companionJs = read('notes/sync-plain-companion.mjs');
	assert.match(companionJs, /SERVICES = \[[^\]]*'icloud'/);

	const transportKt = read('android-sync/tests/jvm/Transport.kt');
	for (const field of ['ICLOUD_CONTAINER_ID', 'ICLOUD_ENVIRONMENT', 'ICLOUD_API_TOKEN', 'ICLOUD_REDIRECT']) {
		assert.ok(transportKt.includes(field), `JVM Transport.kt BuildConfig must define ${field}`);
	}
	const companionWitness = read('tools/witnesses/android-sync-companion.mjs');
	assert.ok(companionWitness.includes("'NativeICloud'"), 'compileCompanion must include NativeICloud.kt');
});

test('App Links, _redirects, and sync-return.html route /sync/icloud query and fragment callbacks to app.rapier.sync', () => {
	assert.ok(SYNC_RETURN_PATHS.includes('/sync/icloud'));
	assert.match(read('_redirects'), /^\/sync\/icloud \/sync-return\.html 200$/m);

	const html = read('sync-return.html');
	const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
	for (const [search, hash, expectedQuery] of [
		['?ckSession=tok+1%2B2', '', '?ckSession=tok+1%2B2'],
		['', '#ckWebAuthToken=frag+tok%3D', '?ckWebAuthToken=frag+tok%3D'],
	]) {
		const replaced = [];
		const nodes = {said: {textContent: ''}, open: {hidden: true, href: ''}};
		vm.runInNewContext(script, {
			location: {origin: 'https://rapier.website', host: 'rapier.website', pathname: '/sync/icloud', search, hash, replace: v => replaced.push(v)},
			history: {replaceState: (_a, _b, v) => replaced.push(v)},
			sessionStorage: {length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {}},
			URLSearchParams,
			Date,
			navigator: {userAgent: 'Mozilla/5.0 (Linux; Android 15)'},
			document: {getElementById: id => nodes[id]},
		});
		assert.deepEqual(replaced, ['/sync/icloud']);
		assert.equal(nodes.open.hidden, false);
		assert.equal(nodes.open.href, `intent://rapier.website/sync/icloud${expectedQuery}#Intent;scheme=https;package=app.rapier.sync;end`);
	}
});

test('Android iCloud reads the website\'s registration, says Origin https://rapier.website, and starts at /sync/icloud-start', () => {
	const gradle = read('android-sync/build.gradle.kts');
	assert.match(gradle, /rootProject\.file\("\.\.\/notes\/sync-config\.mjs"\)/, 'the build reads notes/sync-config.mjs like the website');
	const config = read('notes/sync-config.mjs');
	const pattern = new RegExp(/Regex\("(.+)"\)\.find\(webConfig\)/.exec(gradle)[1].replace(/\\\\/g, '\\'));
	const found = pattern.exec(config);
	assert.ok(found, 'the build\'s pattern finds the website\'s iCloud registration');
	assert.equal(found[1], 'iCloud.website.rapier');
	assert.match(found[2], /^[0-9a-f]{64}$/);
	assert.match(gradle, /prop\("RAPIER_ICLOUD_REDIRECT"\) \?: "https:\/\/rapier\.website\/sync\/icloud"/, 'the app\'s return is /sync/icloud');
	const kt = read('android-sync/src/main/java/app/rapier/sync/NativeICloud.kt');
	assert.equal((kt.match(/ORIGIN_HEADER\)/g) || []).length, 3, 'all three CloudKit calls say Origin');
	assert.match(kt, /const val ALLOWED_ORIGIN = "https:\/\/rapier\.website"/);
	assert.match(kt, /const val START_PAGE = "https:\/\/rapier\.website\/sync\/icloud-start"/);
	assert.ok(read('tools/witnesses/android-sync-companion.mjs').includes("['ICloudSignInWitness', [join(work, 'icloud-signin')]]"), 'the JVM witness runs');
	assert.match(read('_redirects'), /^\/sync\/icloud-start \/sync-return\.html 200$/m);
	assert.equal(SYNC_RETURN_PATHS.includes('/sync/icloud-start'), false, 'the start page is no app link: it must open in the browser');
	const script = /<script>([\s\S]*?)<\/script>/.exec(read('sync-return.html'))[1];
	const apple = 'https://idmsa.apple.com/IDMSWebAuth/auth?oauth_token=t+1/2';
	for (const [hash, goes] of [['#to=' + encodeURIComponent(apple), apple], ['#to=' + encodeURIComponent('https://evil.example/x'), null], ['', null]]) {
		const replaced = [], stored = new Map();
		const nodes = {said: {textContent: ''}, open: {hidden: true, href: ''}};
		vm.runInNewContext(script, {
			location: {origin: 'https://rapier.website', host: 'rapier.website', pathname: '/sync/icloud-start', search: '', hash, replace: v => replaced.push(v)},
			history: {replaceState() {}},
			sessionStorage: {length: 0, key: () => null, getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v), removeItem: k => stored.delete(k)},
			URLSearchParams, Date, decodeURIComponent,
			navigator: {userAgent: 'Mozilla/5.0 (Linux; Android 15)'},
			document: {getElementById: id => nodes[id]},
		});
		if (goes) {
			assert.deepEqual(replaced, [goes], 'the start page goes to Apple\'s address exactly');
			assert.ok(Number(stored.get('rapier:icloud-android')) > 0, 'after marking the tab for the return');
		} else {
			assert.deepEqual(replaced, [], 'anything but Apple\'s sign-in goes nowhere: ' + hash);
			assert.equal(stored.size, 0);
			assert.match(nodes.said.textContent, /Start the sign-in again in Rapier Sync/);
		}
	}
});

test('/notes passes a return to /sync/icloud only when this tab started the Android sign-in in the last ten minutes', () => {
	const src = read('shell/platform.js');
	const run = ({stamp, search}) => {
		const replaced = [], stored = new Map(stamp ? [['rapier:icloud-android', String(stamp)]] : []);
		const ctx = {
			location: {search, hash: '', pathname: '/notes', replace: v => replaced.push(v)},
			history: {state: null, replaceState() {}},
			sessionStorage: {getItem: k => stored.get(k) ?? null, removeItem: k => stored.delete(k), setItem: (k, v) => stored.set(k, v)},
			Date, String, Number, JSON, Object,
		};
		ctx.globalThis = ctx;
		vm.runInNewContext(src.slice(0, src.indexOf('const _RAPIER_SHARE_MAX_AGE_MS')), ctx);
		return {replaced, kept: ctx.RapierReturnAtBirth.search, left: stored.size};
	};
	const now = Date.now();
	assert.deepEqual(run({stamp: now - 1000, search: '?ckWebAuthToken=a%2Bb'}), {replaced: ['/sync/icloud?ckWebAuthToken=a%2Bb'], kept: '', left: 0}, 'its own return goes on, and Notes reads nothing');
	assert.deepEqual(run({stamp: 0, search: '?ckWebAuthToken=a%2Bb'}).replaced, [], 'without the tab\'s mark, /notes is as before');
	assert.equal(run({stamp: 0, search: '?ckWebAuthToken=a%2Bb'}).kept, '?ckWebAuthToken=a%2Bb', 'and keeps the address it arrived with');
	assert.deepEqual(run({stamp: now - 700000, search: '?ckWebAuthToken=a%2Bb'}).replaced, [], 'a mark older than ten minutes is ignored');
	assert.deepEqual(run({stamp: now - 1000, search: '?q=1'}).replaced, [], 'and a load with no Apple return is left alone');
});
