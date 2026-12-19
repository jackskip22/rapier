// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const {Miniflare} = await import(process.env.MINIFLARE_MODULE ? pathToFileURL(process.env.MINIFLARE_MODULE).href : 'miniflare');
const root = fileURLToPath(new URL('..', import.meta.url));
const worker = `import {receiveGitHubAuth} from './github-auth-server.mjs';
export default {fetch: (request, env) => receiveGitHubAuth(request, env)};`;

const GRANT = {access_token: 'ghu_' + 'a'.repeat(36), expires_in: 28800, refresh_token: 'ghr_' + 'b'.repeat(76),
	refresh_token_expires_in: 15724800, scope: '', token_type: 'bearer'};
async function exchange(upstream) {
	const seen = [];
	const mf = new Miniflare({modules: true, script: worker, scriptPath: root + 'github-auth-entry.mjs', modulesRoot: root, compatibilityDate: '2026-08-06', bindings: {GITHUB_CLIENT_ID: 'Iv23liFixture', GITHUB_CLIENT_SECRET: 'fixture-secret'},
		outboundService: request => { seen.push(request.url); return new Response(JSON.stringify(upstream), {headers: {'content-type': 'application/json; charset=utf-8'}}); }});
	try {
		const response = await mf.dispatchFetch('https://rapier.website/api/github/oauth/token', {method: 'POST',
			headers: {'content-type': 'application/json', origin: 'https://rapier.website'},
			body: JSON.stringify({clientId: 'Iv23liFixture', redirectUri: 'https://rapier.website/sync/github', code: 'fixturecode0123', verifier: 'v'.repeat(64)})});
		return {status: response.status, body: await response.json(), seen};
	} finally { await mf.dispose(); }
}

test('in workerd, GitHub\'s expiring user token comes back to the page', async () => {
	const {status, body, seen} = await exchange(GRANT);
	assert.deepEqual(seen, ['https://github.com/login/oauth/access_token']);
	assert.equal(status, 200); assert.equal(body.access_token, GRANT.access_token); assert.equal(body.refresh_token, GRANT.refresh_token);
});

test('in workerd, a code GitHub refuses is a failed sign-in (401), not an unconfirmed one (502)', async () => {
	const {status, body} = await exchange({error: 'bad_verification_code', error_description: 'The code passed is incorrect or expired.'});
	assert.equal(status, 401); assert.equal(body.error, 'authorization_failed');
});

test('in workerd, Cloudflare setup reads the documented account list', async () => {
	const seen = [];
	const worker = `import {receiveCloudflareSetup} from './cloudflare-setup-server.mjs';
export default {fetch: (request, env) => receiveCloudflareSetup(request, env)};`;
	const mf = new Miniflare({modules: true, script: worker, scriptPath: root + 'cloudflare-setup-entry.mjs', modulesRoot: root, compatibilityDate: '2026-08-06',
		outboundService: request => { seen.push(request.url); return Response.json({success: true, errors: [], messages: [],
			result: [{id: '0123456789abcdef0123456789abcdef', name: 'Fixture account', type: 'standard'}],
			result_info: {page: 1, per_page: 50, count: 1, total_count: 1, total_pages: 1}}); }});
	try {
		const response = await mf.dispatchFetch('https://rapier.website/api/sync/cloudflare/accounts', {headers: {authorization: 'Bearer fixture-access', origin: 'https://rapier.website'}});
		const body = await response.json();
		assert.equal(response.status, 200, JSON.stringify(body));
		assert.deepEqual(seen, ['https://api.cloudflare.com/client/v4/accounts?per_page=50']);
		assert.equal(body.accounts[0].id, '0123456789abcdef0123456789abcdef');
	} finally { await mf.dispose(); }
});
