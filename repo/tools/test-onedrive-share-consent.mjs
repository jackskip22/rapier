// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {beginShareConsent, isShareReturn, finishShareConsent, SHARE_SCOPE} from '../notes/onedrive-share-consent.mjs';
import {SCOPES} from '../notes/onedrive-oauth.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';

const reg = OTHER_SYNC.onedrive;
const store = () => { const m = new Map(); return {getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), size: () => m.size}; };
const ok = body => async (url, init) => new Response(JSON.stringify(body), {status: 200, headers: {'Content-Type': 'application/json'}});

test('Sync keeps AppFolder alone; the signing ask is Files.ReadWrite with the same client and redirect, no refresh token', async () => {
	assert.equal(SCOPES, 'https://graph.microsoft.com/Files.ReadWrite.AppFolder offline_access');
	const st = store();
	const {url} = await beginShareConsent({clientId: reg.clientId, redirectUri: reg.redirectUri, storage: st});
	const u = new URL(url);
	assert.equal(u.searchParams.get('scope'), 'https://graph.microsoft.com/Files.ReadWrite');
	assert.equal(u.searchParams.get('client_id'), reg.clientId);
	assert.equal(u.searchParams.get('redirect_uri'), 'https://rapier.website/notes');
	assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
	assert.ok(!/offline_access|AppFolder/.test(u.search));
});

test('a return is this ask\'s only by its state; Sync\'s returns are left alone', async () => {
	const st = store();
	const {url} = await beginShareConsent({clientId: reg.clientId, redirectUri: reg.redirectUri, storage: st});
	const state = new URL(url).searchParams.get('state');
	assert.equal(isShareReturn('?code=abc&state=' + state, st), true);
	assert.equal(isShareReturn('?code=abc&state=' + 'x'.repeat(43), st), false);
	assert.equal(isShareReturn('?code=abc', store()), false);
});

test('redeeming the code gives a short token in memory, once, with the pending record gone', async () => {
	const st = store();
	const {url} = await beginShareConsent({clientId: reg.clientId, redirectUri: reg.redirectUri, storage: st});
	const state = new URL(url).searchParams.get('state');
	let sent;
	const fetchFn = async (u, init) => { sent = new URLSearchParams(init.body); return ok({access_token: 'tok', token_type: 'Bearer', expires_in: 3600, scope: SHARE_SCOPE})(); };
	const got = await finishShareConsent({search: `?code=abc&state=${state}`, storage: st, fetchFn, clientId: reg.clientId, redirectUri: reg.redirectUri, now: () => 1000});
	assert.equal(got.accessToken, 'tok');
	assert.equal(got.expiresAt, 1000 + 3600 * 1000);
	assert.equal(sent.get('scope'), SHARE_SCOPE);
	assert.ok(sent.get('code_verifier'));
	assert.equal(st.size(), 0);
	assert.deepEqual(await finishShareConsent({search: `?code=abc&state=${state}`, storage: st, fetchFn, clientId: reg.clientId, redirectUri: reg.redirectUri}), {denied: true}, 'a replay is refused');
});

test('a denied ask, a refused token endpoint and a stale pending record are plain answers', async () => {
	for (const make of [
		state => ({search: `?error=access_denied&state=${state}`, fetchFn: ok({})}),
		state => ({search: `?code=abc&state=${state}`, fetchFn: async () => new Response('{}', {status: 400})}),
		state => ({search: `?code=abc&state=${state}`, fetchFn: ok({access_token: 'tok', token_type: 'Bearer', expires_in: 3600, scope: 'https://graph.microsoft.com/Files.ReadWrite.All'})}),
	]) {
		const st = store();
		const {url} = await beginShareConsent({clientId: reg.clientId, redirectUri: reg.redirectUri, storage: st});
		const args = make(new URL(url).searchParams.get('state'));
		assert.deepEqual(await finishShareConsent({...args, storage: st, clientId: reg.clientId, redirectUri: reg.redirectUri}), {denied: true});
	}
	const st = store();
	const {url} = await beginShareConsent({clientId: reg.clientId, redirectUri: reg.redirectUri, storage: st, now: () => 0});
	assert.equal(isShareReturn('?code=a&state=' + new URL(url).searchParams.get('state'), st, () => 11 * 60 * 1000), false, 'ten minutes and it is stale');
});
