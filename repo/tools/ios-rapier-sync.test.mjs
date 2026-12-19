// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {applyNativeOnly} from './native-only.mjs';
import {beginSignIn as beginGitHubSignIn, createOAuthClient as createGitHubOAuth} from '../notes/github-oauth.mjs';
import {receiveGitHubAuth} from '../github-auth-server.mjs';
import {PROVIDERS} from '../notes/sync-providers.mjs';
import {CLOUDFLARE_SYNC} from '../notes/sync-config.mjs';
import {plainKeySettings} from '../notes/sync-plain-keys.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iosDir = join(repoRoot, 'ios-rapier', 'Rapier');

function sha256Hex(bytes) {
	return createHash('sha256').update(bytes).digest('hex');
}

async function loadIosSyncWindows() {
	const src = applyNativeOnly(
		'notes/sync-windows.mjs',
		readFileSync(join(repoRoot, 'notes', 'sync-windows.mjs'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);
	const modUrl = 'data:text/javascript;base64,' + Buffer.from(
		src.replace(
			"import {fail, refuse, asBytes} from './provider-http.mjs';",
			`import {fail, refuse, asBytes} from '${pathToFileURL(resolve(repoRoot, 'notes', 'provider-http.mjs')).href}';`
		)
	).toString('base64');
	return import(modUrl);
}

function makeNativeSyncHost(responder) {
	const transfers = new Map();
	const cancelled = [];
	let seq = 0;
	const call = async (op, args = {}) => {
		if (op === 'sync.http.begin') {
			const id = (++seq).toString(16).padStart(32, '0');
			transfers.set(id, {
				url: args.url,
				method: args.method,
				headers: args.headers || {},
				expectedSize: args.size,
				expectedSha256: args.sha256,
				chunks: [],
				responseBody: Buffer.alloc(0),
			});
			return {transfer: id};
		}
		if (op === 'sync.http.write') {
			const entry = transfers.get(args.transfer);
			assert.ok(entry, 'unknown transfer');
			const buf = Buffer.from(args.bytes, 'base64');
			const current = Buffer.concat(entry.chunks).length;
			assert.equal(args.offset, current);
			entry.chunks.push(buf);
			return {offset: current + buf.length};
		}
		if (op === 'sync.http.send') {
			const entry = transfers.get(args.transfer);
			assert.ok(entry, 'unknown transfer');
			const body = Buffer.concat(entry.chunks);
			assert.equal(body.length, entry.expectedSize);
			assert.equal(sha256Hex(body), entry.expectedSha256);
			const res = await responder({url: entry.url, method: entry.method, headers: entry.headers, body});
			const resBytes = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body || '');
			entry.responseBody = resBytes;
			return {
				url: entry.url,
				redirected: false,
				status: res.status,
				headers: res.headers || {},
				size: resBytes.length,
				sha256: sha256Hex(resBytes),
			};
		}
		if (op === 'sync.http.read') {
			const entry = transfers.get(args.transfer);
			const slice = entry.responseBody.subdata
				? entry.responseBody.subdata(args.offset, args.offset + args.size)
				: entry.responseBody.subarray(args.offset, args.offset + args.size);
			return {offset: args.offset, bytes: slice.toString('base64')};
		}
		if (op === 'sync.http.cancel') {
			cancelled.push(args.transfer);
			transfers.delete(args.transfer);
			return {closed: true};
		}
		if (op === 'sync.http.close') {
			transfers.delete(args.transfer);
			return {closed: true};
		}
		throw new Error('unexpected sync op: ' + op);
	};
	return {call, cancelled};
}

test('createNativeSyncFetch supports GitHub OAuth Origin, Drive/OneDrive 308 resumable, 304 ETag, WebDAV, S3, and blocks SSRF/redirects', async () => {
	const {createNativeSyncFetch} = await loadIosSyncWindows();
	const seen = [];
	const host = makeNativeSyncHost(async req => {
		seen.push(req);
		if (req.url === 'https://rapier.website/api/github/oauth/token') {
			return {status: 200, headers: {'content-type': 'application/json'}, body: JSON.stringify({ok: true})};
		}
		if (req.url === 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable') {
			return {status: 308, headers: {range: 'bytes=0-1023'}, body: ''};
		}
		if (req.url === 'https://api.example.com/etag-note') {
			return {status: 304, headers: {etag: '"abc"'}, body: ''};
		}
		if (req.url === 'https://dav.example.com/notes/' && req.method === 'PROPFIND') {
			return {status: 207, headers: {'content-type': 'application/xml'}, body: '<multistatus/>'};
		}
		if (req.url === 'https://redirect.example.com/file') {
			return {status: 302, headers: {location: 'https://evil.example.com/steal'}, body: ''};
		}
		if (req.url === 'https://redirect308.example.com/file') {
			return {status: 308, headers: {location: 'https://evil.example.com/steal'}, body: ''};
		}
		return {status: 200, headers: {'content-type': 'text/plain'}, body: 'ok'};
	});
	const syncFetch = createNativeSyncFetch({call: host.call});

	const ghRes = await syncFetch('https://rapier.website/api/github/oauth/token', {
		method: 'POST',
		headers: {'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://rapier.website'},
		body: '{}',
	});
	assert.equal(ghRes.status, 200);
	assert.equal(seen[0].headers.origin, 'https://rapier.website');

	await assert.rejects(
		syncFetch('https://api.example.com/other', {method: 'POST', headers: {Origin: 'https://rapier.website'}, body: '{}'}),
		err => err.code === 'authority'
	);

	const resumeRes = await syncFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable', {
		method: 'PUT',
		headers: {'Content-Range': 'bytes 0-1023/2048'},
		body: new Uint8Array(16),
	});
	assert.equal(resumeRes.status, 308);
	assert.equal(resumeRes.headers.get('range'), 'bytes=0-1023');

	await assert.rejects(
		syncFetch('https://redirect308.example.com/file', {method: 'GET'}),
		err => err.code === 'redirect'
	);

	await assert.rejects(
		syncFetch('https://redirect.example.com/file', {method: 'GET'}),
		err => err.code === 'redirect'
	);

	const notMod = await syncFetch('https://api.example.com/etag-note', {
		method: 'GET',
		headers: {'If-None-Match': '"abc"'},
	});
	assert.equal(notMod.status, 304);

	const dav = await syncFetch('https://dav.example.com/notes/', {
		method: 'PROPFIND',
		headers: {Depth: '1', Authorization: 'Basic dXNlcjpwYXNz'},
	});
	assert.equal(dav.status, 207);

	const s3Cfg = plainKeySettings('s3', {
		endpoint: 'https://account123.r2.cloudflarestorage.com',
		bucket: 'rapier-notes',
		region: 'auto',
		accessKeyId: 'AKIAEXAMPLE',
		secretAccessKey: 'SECRETEXAMPLE',
	});
	assert.equal(s3Cfg.bucket, 'rapier-notes');
	const s3Res = await syncFetch('https://account123.r2.cloudflarestorage.com/rapier-notes/hello.md', {
		method: 'PUT',
		headers: {
			Authorization: 'AWS4-HMAC-SHA256 Credential=test',
			'x-amz-content-sha256': sha256Hex(Buffer.from('# Hi')),
			'x-amz-date': '20261215T000000Z',
			'if-none-match': '*',
		},
		body: '# Hi',
	});
	assert.equal(s3Res.status, 200);

	for (const bad of [
		'http://example.com/note.md',
		'https://localhost/note.md',
		'https://127.0.0.1/note.md',
		'https://169.254.169.254/latest/meta-data/',
		'https://[::1]/note.md',
		'https://example.com:8443/note.md',
		'https://user:pass@example.com/note.md',
	]) {
		await assert.rejects(syncFetch(bad, {method: 'GET'}), err => err.code === 'authority', `must refuse ${bad}`);
	}
});

test('GitHub App 2-step OAuth (install -> authorize -> token exchange -> refresh) works end-to-end over iOS createNativeSyncFetch', async () => {
	const {createNativeSyncFetch} = await loadIosSyncWindows();
	const clientId = 'Iv23liOJVS6E01tCaN5Y';
	const redirectUri = 'https://rapier.website/sync/github';
	const fakeEnv = {GITHUB_CLIENT_ID: clientId, GITHUB_CLIENT_SECRET: 'test_secret_12345'};

	const host = makeNativeSyncHost(async req => {
		const request = new Request(req.url, {method: req.method, headers: req.headers, body: req.body});
		const workerRes = await receiveGitHubAuth(request, fakeEnv, {
			fetch: async (upstreamUrl) => {
				assert.equal(upstreamUrl, 'https://github.com/login/oauth/access_token');
				return new Response(JSON.stringify({
					access_token: 'ghu_ios_test_access_token_123456',
					token_type: 'bearer',
					expires_in: 28800,
					refresh_token: 'ghr_ios_test_refresh_token_123456',
					refresh_token_expires_in: 15897600,
					scope: '',
				}), {status: 200, headers: {'Content-Type': 'application/json'}});
			},
		});
		const headers = {};
		workerRes.headers.forEach((v, k) => { headers[k] = v; });
		return {status: workerRes.status, headers, body: Buffer.from(await workerRes.arrayBuffer())};
	});

	const syncFetch = createNativeSyncFetch({call: host.call});
	const oauth = createGitHubOAuth({fetch: syncFetch, clientId, redirectUri, appSlug: 'rapier-sync'});

	const step1 = await beginGitHubSignIn({clientId, redirectUri, appSlug: 'rapier-sync'});
	assert.equal(step1.phase, 'install');
	assert.ok(step1.url.startsWith('https://github.com/apps/rapier-sync/installations/new?'));
	const pending1 = await oauth.begin();
	assert.equal(pending1.phase, 'install');

	const pending2 = await pending1.finish(`https://rapier.website/sync/github?installation_id=4242&setup_action=install&state=${pending1.state}`);
	assert.equal(pending2.phase, 'authorize');
	assert.equal(pending2.installationId, 4242);
	assert.ok(pending2.url.includes('redirect_uri=https%3A%2F%2Frapier.website%2Fsync%2Fgithub'));

	const token = await pending2.finish(`https://rapier.website/sync/github?code=gh_code_abc123&state=${pending2.state}`);
	assert.equal(token.accessToken, 'ghu_ios_test_access_token_123456');
	assert.equal(token.refreshToken, 'ghr_ios_test_refresh_token_123456');

	const refreshed = await oauth.refresh({refreshToken: token.refreshToken});
	assert.equal(refreshed.accessToken, 'ghu_ios_test_access_token_123456');
});

test('iOS split wires all web Sync services cleanly with zero window.fetch, zero location.assign, wake() enabled, and Swift callback/SSRF parity', () => {
	const syncUiSplit = applyNativeOnly(
		'notes/sync-ui.js',
		readFileSync(join(repoRoot, 'notes', 'sync-ui.js'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);
	assert.equal(syncUiSplit.includes('window.fetch'), false, 'iOS sync-ui.js must route all network calls (including workspace) through native plainFetch');
	assert.equal(syncUiSplit.includes('location.assign('), false, 'iOS sync-ui.js must route all OAuth redirects through await _iosAuthorizeSignIn');
	assert.ok(syncUiSplit.includes('await _iosAuthorizeSignIn(url)'), 'OAuth sign-in must await _iosAuthorizeSignIn');
	assert.ok(syncUiSplit.includes('await _iosAuthorizeSignIn(next)'), 'GitHub step-2 redirect must await _iosAuthorizeSignIn');
	assert.ok(syncUiSplit.includes('void booted.then(() => wake()).catch(() => {});'), 'saved Sync connection must wake on launch on iOS');
	assert.equal(syncUiSplit.includes("if (platformId() !== 'web' || typeof api()?.createRememberedDevice"), false, 'signedInElsewhere must run on iOS');
	assert.ok(syncUiSplit.includes('const proLocked = () => false;'), 'all Sync services are free on iOS');
	assert.ok(syncUiSplit.includes('Object.keys(api().PROVIDERS)'), 'every web provider is listed on iOS');

	assert.ok(CLOUDFLARE_SYNC && syncUiSplit.includes("provider === 'cloudflare'"), 'Cloudflare Sync must be wired');
	for (const provider of ['icloud', 'onedrive', 'drive', 'github', 'dropbox']) {
		assert.ok(Object.hasOwn(PROVIDERS, provider), `web provider ${provider} must be registered`);
	}
	for (const modeMarker of ["'folder'", "'workspace'", "'webdav'", "'s3'"]) {
		assert.ok(syncUiSplit.includes(modeMarker), `Sync mode ${modeMarker} must remain wired on iOS`);
	}

	const notesSplit = applyNativeOnly(
		'notes/notes.js',
		readFileSync(join(repoRoot, 'notes', 'notes.js'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);
	assert.equal(notesSplit.includes('syncAvailability?.({url: location.href'), false, 'notes.js must check syncAvailability with https://rapier.website/notes on iOS');
	assert.ok(notesSplit.includes('!globalThis.RapierPlatform?.host?.originalFolder'), 'offline Folder Sync must check host.originalFolder on iOS');

	const wsSplit = applyNativeOnly(
		'notes/workspace-credential-session.mjs',
		readFileSync(join(repoRoot, 'notes', 'workspace-credential-session.mjs'), 'utf8'),
		{nativeApps: true, iosRapier: true}
	);
	assert.ok(wsSplit.includes("url: 'https://rapier.website/notes', native: false, framed: false"), 'workspace sign-in uses rapier.website redirect on iOS');

	const syncSwift = readFileSync(join(iosDir, 'RapierSyncSession.swift'), 'utf8');
	assert.ok(syncSwift.includes('authURL.host?.lowercased() == "github.com"') && syncSwift.includes('"/sync/github"'), 'Swift callbackMatcher handles GitHub App install URLs without redirect_uri');
	assert.ok(syncSwift.includes('inet_pton(AF_INET') && syncSwift.includes('inet_pton(AF_INET6'), 'Swift SSRF guard blocks IPv4 and IPv6 literals');
	assert.ok(syncSwift.includes('inFlightTasks[id] = networkTask') && syncSwift.includes('task.cancel()'), 'Swift sync.http.cancel cancels active network tasks');
	assert.ok(syncSwift.includes('destination.path.hasPrefix("/api/github/oauth/")'), 'Swift allows Origin only for GitHub OAuth exchange endpoint');
});
