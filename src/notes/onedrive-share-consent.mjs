// SPDX-License-Identifier: AGPL-3.0-only
import {createVerifier, challengeFor, readRedirect, authorizeParams, readToken} from './provider-oauth.mjs';
import {AUTHORIZE_ENDPOINT, TOKEN_ENDPOINT} from './onedrive-oauth.mjs';
import {AUTHORIZE_ENDPOINT as DROPBOX_AUTHORIZE, TOKEN_ENDPOINT as DROPBOX_TOKEN, SCOPES as DROPBOX_SCOPES} from './dropbox-oauth.mjs';
export const SHARE_SCOPE = 'https://graph.microsoft.com/Files.ReadWrite';
export const DROPBOX_SHARE_SCOPE = DROPBOX_SCOPES + ' sharing.write';
export const SHARE_PENDING_KEY = 'rapier:onedrive-share:pending';
export const SHARE_CHANNEL = 'rapier-onedrive-share';
const PENDING_SECONDS = 600;
const SERVICES = Object.freeze({
	onedrive: Object.freeze({key: SHARE_PENDING_KEY, scope: SHARE_SCOPE, authorize: AUTHORIZE_ENDPOINT, token: TOKEN_ENDPOINT, query: {response_mode: 'query'}, field: {scope: SHARE_SCOPE}}),
	dropbox: Object.freeze({key: 'rapier:dropbox-share:pending', scope: DROPBOX_SHARE_SCOPE, authorize: DROPBOX_AUTHORIZE, token: DROPBOX_TOKEN, query: {}, field: {}}),
});

export async function beginShareConsent({clientId, redirectUri, storage, random, digest, now = Date.now, provider = 'onedrive'}) {
	const service = SERVICES[provider], verifier = createVerifier(random), state = createVerifier(random);
	const params = authorizeParams({clientId, redirectUri, state, challenge: await challengeFor(verifier, digest)}, service.scope);
	for (const [name, value] of Object.entries(service.query)) params.set(name, value);
	storage.setItem(service.key, JSON.stringify({state, verifier, at: now()}));
	return {url: service.authorize + '?' + params};
}

function pending(storage, now, provider) {
	try {
		const kept = JSON.parse(storage.getItem(SERVICES[provider].key));
		if (kept && typeof kept.state === 'string' && typeof kept.verifier === 'string' && now() - kept.at < PENDING_SECONDS * 1000) return kept;
	} catch (_) {}
	return null;
}

export function shareReturnProvider(search, storage, now = Date.now) {
	const state = new URLSearchParams(String(search).replace(/^\?/, '')).get('state');
	return Object.keys(SERVICES).find(provider => pending(storage, now, provider)?.state === state) || '';
}
export const isShareReturn = (search, storage, now) => Boolean(shareReturnProvider(search, storage, now));

export async function finishShareConsent({search, storage, fetchFn = fetch, clientId, redirectUri, now = Date.now, provider = 'onedrive'}) {
	const service = SERVICES[provider], kept = pending(storage, now, provider);
	if (!kept) return {denied: true};
	storage.removeItem(service.key);
	let code;
	try { code = readRedirect(search, kept.state); } catch (_) { return {denied: true}; }
	try {
		const res = await fetchFn(service.token, {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'}, redirect: 'error',
			body: new URLSearchParams({grant_type: 'authorization_code', code, code_verifier: kept.verifier, client_id: clientId, redirect_uri: redirectUri, ...service.field}).toString()});
		if (!res.ok) return {denied: true};
		const token = readToken(await res.json(), provider, service.scope);
		return {accessToken: token.accessToken, expiresAt: now() + token.expiresIn * 1000};
	} catch (_) { return {denied: true}; }
}

export function shareConsentAnswer(popup, {channel = new BroadcastChannel(SHARE_CHANNEL), every = 800} = {}) {
	return new Promise(resolve => {
		let gone = false;
		const done = value => { clearInterval(watch); channel.close(); resolve(value); };
		const watch = setInterval(() => { if (gone) done({denied: true}); gone = popup.closed; }, every);
		channel.onmessage = event => done(event.data || {denied: true});
	});
}
