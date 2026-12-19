// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import worker from '../icloud-test/worker.mjs';
import {TEST_ZONE, POLICY} from '../icloud-test/page.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(join(ROOT, rel), 'utf8');
const {chromium} = createRequire(import.meta.url)('playwright');
const UPLOAD = 'https://p01-contentws.icloud.com:443/1234/upload/abc';

async function journey({bytes = 'ok', upload = 'ok', start = 'ok', popupClosed = false} = {}) {
	const browser = await chromium.launch();
	const context = await browser.newContext({serviceWorkers: 'block'});
	const page = await context.newPage();
	const seen = {zones: [], records: [], uploads: 0, signIns: 0, notesLoads: 0};
	const json = (route, status, body, headers = {}) => route.fulfill({status, contentType: 'application/json', headers: {'access-control-allow-origin': '*', 'access-control-expose-headers': 'X-Apple-CloudKit-Web-Auth-Token', ...headers}, body: JSON.stringify(body)});
	await context.route('https://**/*', async route => {
		const request = route.request(), url = new URL(request.url());
		if (url.origin === 'https://rapier.website') {
			if (url.pathname.startsWith('/icloud-test')) {
				const res = await worker.fetch(new Request(url.href, {method: request.method()}));
				return route.fulfill({status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer())});
			}
			if (url.pathname === '/notes') {
				seen.notesLoads++;
				return route.fulfill({status: 200, contentType: 'text/html', body: '<!doctype html><script>' + read('shell/platform.js') + '</script><p>notes</p>'});
			}
			return route.fulfill({status: 404, body: ''});
		}
		if (url.origin === 'https://idmsa.apple.com') {
			seen.signIns++;
			if (popupClosed) return route.fulfill({status: 200, contentType: 'text/html', body: '<script>window.close()</script>'});
			return route.fulfill({status: 200, contentType: 'text/html', body: '<script>location.replace("https://rapier.website/notes?ckWebAuthToken=web%2Btoken%2F1")</script>'});
		}
		if (url.origin === 'https://api.apple-cloudkit.com') {
			if (request.method() === 'OPTIONS') return route.fulfill({status: 204, headers: {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST'}});
			const sub = url.pathname.split('/production/')[1];
			const auth = url.searchParams.get('ckWebAuthToken');
			if (sub === 'public/users/caller' && !auth) {
				if (start === 'refused') return json(route, 200, {serverErrorCode: 'AUTHENTICATION_FAILED', reason: 'check the API token'});
				return json(route, 421, {serverErrorCode: 'AUTHENTICATION_REQUIRED', redirectURL: 'https://idmsa.apple.com/IDMSWebAuth/auth?oauth_token=t'});
			}
			assert.equal(auth?.startsWith('web+token/'), true, 'the sign-in token reaches CloudKit with its + and / as Apple sent them: ' + auth);
			const body = JSON.parse(request.postData() || '{}');
			if (sub === 'private/users/caller') return json(route, 200, {userRecordName: '_tester'}, {'x-apple-cloudkit-web-auth-token': 'web+token/2'});
			if (sub === 'private/zones/modify') { seen.zones.push(body.operations[0].operationType + ':' + body.operations[0].zone.zoneID.zoneName); return json(route, 200, {zones: [{zoneID: body.operations[0].zone.zoneID}]}); }
			if (sub === 'private/assets/upload') return json(route, 200, {tokens: [{recordName: 'rt_asset', fieldName: 'asset', url: UPLOAD}]});
			if (sub === 'private/records/modify') {
				const record = body.operations[0].record;
				seen.records.push({zone: body.zoneID.zoneName, name: record.recordName, fields: Object.keys(record.fields).sort()});
				if (bytes === 'schema' && record.fields.data) return json(route, 200, {records: [{recordName: record.recordName, serverErrorCode: 'BAD_REQUEST', reason: 'Cannot create new field in production schema'}]});
				return json(route, 200, {records: [{recordName: record.recordName, recordChangeTag: 'a'}]});
			}
			return json(route, 404, {serverErrorCode: 'NOT_FOUND'});
		}
		if (url.hostname === 'p01-contentws.icloud.com') {
			seen.uploads++;
			if (upload === 'blocked') return route.abort('failed');
			return route.fulfill({status: 200, contentType: 'application/json', headers: {'access-control-allow-origin': 'https://rapier.website'}, body: JSON.stringify({singleFile: {fileChecksum: 'c', receipt: 'r', size: 11}})});
		}
		return route.abort();
	});
	try {
		await page.goto('https://rapier.website/icloud-test');
		const popup = start === 'refused' ? null : context.waitForEvent('page', {timeout: 15000});
		await page.click('#go');
		if (popup) await popup;
		await page.waitForFunction(() => /Done\.|FAILED/.test(document.body.innerText), null, {timeout: 20000});
		if (start !== 'refused' && !popupClosed) await page.waitForFunction(() => /Done\./.test(document.getElementById('intro').textContent), null, {timeout: 20000});
		const lines = await page.$$eval('#out li', items => items.map(li => li.textContent));
		return {lines, seen, url: page.url(), pages: context.pages().length};
	} finally { await browser.close(); }
}

test('the Worker serves only the test page, under its own policy, and the website ships none of it', async () => {
	const {OTHER_SYNC} = await import('../notes/sync-config.mjs');
	const res = await worker.fetch(new Request('https://rapier.website/icloud-test'));
	assert.equal(res.status, 200);
	assert.equal(res.headers.get('content-security-policy'), POLICY);
	assert.match(POLICY, /connect-src https:\/\/api\.apple-cloudkit\.com https:\/\/\*\.icloud-content\.com https:\/\/\*\.icloud\.com;/);
	assert.equal(res.headers.get('x-robots-tag'), 'noindex');
	assert.equal(res.headers.get('cross-origin-opener-policy'), null, 'no opener policy: the page must reach its sign-in pop-up');
	assert.ok((await res.text()).includes(OTHER_SYNC.icloud.containerId), 'Rapier\'s own container and token, from notes/sync-config.mjs');
	for (const other of ['/icloud-test.html', '/icloud-test/x', '/notes']) assert.equal((await worker.fetch(new Request('https://rapier.website' + other))).status, 404, other);
	assert.equal((await worker.fetch(new Request('https://rapier.website/icloud-test', {method: 'POST'}))).status, 405);
	const config = read('icloud-test/wrangler.jsonc');
	assert.match(config, /"routes": \[\{"pattern": "rapier\.website\/icloud-test\*", "zone_name": "rapier\.website"\}\]/);
	assert.match(config, /"name": "rapier-icloud-test"/, 'its own Worker, not the website\'s');
	assert.doesNotMatch(read('.assetsignore'), /icloud-test/, 'the website\'s deploy carries none of it');
	for (const rel of ['_headers', '_redirects', 'shell/platform.js', 'editor/ui.html', 'notes/notes.js', 'notes/door.js', 'editor/engine.js']) {
		assert.equal(read(rel).includes('icloud-test'), false, rel + ' knows nothing of the test');
	}
	assert.match(read('shell/platform.js'), /globalThis\.RapierReturnAtBirth = \(\(\) => \{\n\tconst search = String\(location\.search/, 'the website\'s first code keeps the address it arrived with');
});

test('all steps pass: sign in through the pop-up, a plain record, BYTES, an Asset through the upload host, and the zone is deleted', {timeout: 60000}, async () => {
	const {lines, seen, url, pages} = await journey();
	assert.equal(url, 'https://rapier.website/icloud-test');
	assert.equal(seen.signIns, 1);
	assert.equal(seen.notesLoads, 1, 'Apple returned the pop-up to /notes');
	assert.equal(pages, 1, 'the page closed the pop-up');
	assert.deepEqual(lines.slice(0, 5), [
		'OK: signed in with Apple',
		'OK: a plain record was written',
		'OK: a BYTES record was written (the way PR 445 syncs)',
		'OK: an Asset record was written, through p01-contentws.icloud.com',
		'OK: the test records were deleted',
	]);
	assert.deepEqual(seen.zones, ['create:' + TEST_ZONE, 'delete:' + TEST_ZONE], 'its own zone, made and deleted');
	assert.ok(seen.records.every(r => r.zone === TEST_ZONE), 'no record lands outside the test zone (never RapierNotes)');
	assert.deepEqual(seen.records.map(r => r.name), ['rt_plain', 'rt_bytes', 'rt_asset']);
	assert.deepEqual(seen.records.map(r => r.fields), [['hash', 'mtime', 'path', 'size'], ['data', 'hash', 'mtime', 'path', 'size'], ['asset', 'hash', 'mtime', 'path', 'size']]);
});

test('a blocked upload host and a schema refusal each print their step, host and status, and the zone is still deleted', {timeout: 60000}, async () => {
	const {lines, seen} = await journey({bytes: 'schema', upload: 'blocked'});
	assert.equal(seen.uploads, 1, 'the upload was tried');
	assert.deepEqual(lines.slice(0, 5), [
		'OK: signed in with Apple',
		'OK: a plain record was written',
		'FAILED: writing a BYTES record, api.apple-cloudkit.com, HTTP 200 BAD_REQUEST (Cannot create new field in production schema)',
		'FAILED: uploading the asset, p01-contentws.icloud.com, blocked by the browser, no answer it could read',
		'OK: the test records were deleted',
	]);
	assert.deepEqual(seen.zones, ['create:' + TEST_ZONE, 'delete:' + TEST_ZONE]);
});

test('a refused token says so at the first step and never leaves for Apple', {timeout: 60000}, async () => {
	const {lines, seen} = await journey({start: 'refused'});
	assert.equal(seen.signIns, 0);
	assert.match(lines[0], /^FAILED: starting sign in, api\.apple-cloudkit\.com, HTTP 200 AUTHENTICATION_FAILED$/);
});

test('a sign-in window closed before Apple came back says so and writes nothing', {timeout: 60000}, async () => {
	const {lines, seen} = await journey({popupClosed: true});
	assert.equal(seen.zones.length + seen.records.length, 0);
	assert.match(lines[0], /^FAILED: signing in, idmsa\.apple\.com, the sign-in window closed before Apple came back to rapier\.website$/);
});
