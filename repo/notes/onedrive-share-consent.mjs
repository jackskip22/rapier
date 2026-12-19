// SPDX-License-Identifier: AGPL-3.0-only
import {createVerifier, challengeFor, readRedirect, authorizeParams, readToken} from './provider-oauth.mjs';
import {AUTHORIZE_ENDPOINT, TOKEN_ENDPOINT} from './onedrive-oauth.mjs';
export const SHARE_SCOPE = 'https://graph.microsoft.com/Files.ReadWrite';
export const SHARE_PENDING_KEY = 'rapier:onedrive-share:pending';
export const SHARE_CHANNEL = 'rapier-onedrive-share';
const PENDING_SECONDS = 600;

export async function beginShareConsent({clientId, redirectUri, storage, random, digest, now = Date.now}) {
	const verifier = createVerifier(random), state = createVerifier(random);
	const params = authorizeParams({clientId, redirectUri, state, challenge: await challengeFor(verifier, digest)}, SHARE_SCOPE);
	params.set('response_mode', 'query');
	storage.setItem(SHARE_PENDING_KEY, JSON.stringify({state, verifier, at: now()}));
	return {url: AUTHORIZE_ENDPOINT + '?' + params};
}

function pending(storage, now) {
	try {
		const kept = JSON.parse(storage.getItem(SHARE_PENDING_KEY));
		if (kept && typeof kept.state === 'string' && typeof kept.verifier === 'string' && now() - kept.at < PENDING_SECONDS * 1000) return kept;
	} catch (_) {}
	return null;
}

export function isShareReturn(search, storage, now = Date.now) {
	const kept = pending(storage, now);
	return Boolean(kept && new URLSearchParams(String(search).replace(/^\?/, '')).get('state') === kept.state);
}

export async function finishShareConsent({search, storage, fetchFn = fetch, clientId, redirectUri, now = Date.now}) {
	const kept = pending(storage, now);
	if (!kept) return {denied: true};
	storage.removeItem(SHARE_PENDING_KEY);
	let code;
	try { code = readRedirect(search, kept.state); } catch (_) { return {denied: true}; }
	try {
		const res = await fetchFn(TOKEN_ENDPOINT, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'}, redirect: 'error',
			body: new URLSearchParams({grant_type: 'authorization_code', code, code_verifier: kept.verifier, client_id: clientId, redirect_uri: redirectUri, scope: SHARE_SCOPE}).toString()});
		if (!res.ok) return {denied: true};
		const token = readToken(await res.json(), 'onedrive', SHARE_SCOPE);
		return {accessToken: token.accessToken, expiresAt: now() + token.expiresIn * 1000};
	} catch (_) { return {denied: true}; }
}
