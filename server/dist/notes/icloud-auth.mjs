// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, publicOptions, jsonBody, fail, refuse} from './provider-http.mjs';
import {createVerifier} from './provider-oauth.mjs';

export const CLOUDKIT_API_ORIGIN = 'https://api.apple-cloudkit.com';
export const DEFAULT_CONTAINER_ID = 'iCloud.website.rapier';
export const CALLBACK_URI = 'https://rapier.website/notes';
export const ICLOUD_SESSION_SECONDS = 14 * 24 * 60 * 60;
export const appleUnfinishedLine = services => 'Apple didn’t finish signing you in. Advanced Data Protection blocks this on websites. Keep it on' +
	(services.length ? ', and choose ' + (services.length > 2 ? services.slice(0, -1).join(', ') + ', or ' + services.at(-1) : services.join(' or ')) + ' here instead.' : '.');
export const SCOPES = '';
export const REVOKE_ENDPOINT = null;
const AUTH_RESPONSE_BYTES = 32 * 1024;
const CONTAINER_PATTERN = /^iCloud\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const validApiToken = value => typeof value === 'string' && /^[A-Za-z0-9._-]{8,512}$/.test(value) && !/^PENDING/i.test(value);
const WEB_TOKEN_PATTERN = /^[^\x00-\x20\x7f]{8,4096}$/;
const USER_RECORD_PATTERN = /^_[A-Za-z0-9_=-]{1,254}$/;

export const REVOCATION = Object.freeze({
	revoked: false,
	actionRequired: true,
	url: 'https://account.apple.com',
	message: 'this device signed out. manage your apple account at account.apple.com to finish ending access.',
});

export function isICloudContentOrigin(origin) {
	return typeof origin === 'string' && /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.icloud-content\.com$/i.test(origin);
}

export function isAppleSignInUrl(value) {
	const url = URL.parse(String(value || ''));
	if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash) return false;
	const host = url.hostname.toLowerCase();
	return host === 'idmsa.apple.com' || host.endsWith('.apple.com') || host === 'icloud.com' || host.endsWith('.icloud.com');
}

export function resolveICloudRegistration(options = {}) {
	publicOptions(options);
	const containerId = options.containerId ?? DEFAULT_CONTAINER_ID;
	const apiToken = options.apiToken !== undefined ? options.apiToken : (options.clientId ?? '');
	const environment = options.environment ?? 'production';
	const redirectUri = options.redirectUri;
	if (typeof containerId !== 'string' || containerId.length > 255 || !CONTAINER_PATTERN.test(containerId)) {
		refuse('client', 'the registered iCloud container ID is required');
	}
	if (!validApiToken(apiToken)) {
		refuse('client', 'the registered CloudKit web API token is required');
	}
	if (environment !== 'production' && environment !== 'development') {
		refuse('config', 'CloudKit environment must be production or development');
	}
	if (redirectUri !== CALLBACK_URI) {
		refuse('redirect', 'use the registered iCloud sign-in callback');
	}
	if (options.scope !== undefined || options.scopes !== undefined) {
		refuse('scopes', 'CloudKit web sign-in takes no OAuth scopes');
	}
	return Object.freeze({containerId, apiToken, environment, redirectUri});
}

export function assertICloudRegistration(options = {}) {
	resolveICloudRegistration(options);
}

export function cloudKitDatabaseUrl({containerId, environment = 'production', database = 'private', subpath, apiToken, webAuthToken} = {}) {
	if (typeof containerId !== 'string' || !CONTAINER_PATTERN.test(containerId)) refuse('client', 'an iCloud container ID is required');
	if (environment !== 'production' && environment !== 'development') refuse('config', 'CloudKit environment must be production or development');
	if (!['private', 'public'].includes(database)) refuse('config', 'CloudKit database must be private or public');
	if (typeof subpath !== 'string' || !/^[a-z]+(?:\/[a-z]+)+$/.test(subpath)) refuse('config', 'invalid CloudKit operation path');
	const query = [];
	if (apiToken !== undefined && apiToken !== null) {
		if (!validApiToken(apiToken)) refuse('client', 'the CloudKit web API token is required');
		query.push('ckAPIToken=' + encodeURIComponent(apiToken));
	}
	if (webAuthToken !== undefined && webAuthToken !== null) {
		if (typeof webAuthToken !== 'string' || !WEB_TOKEN_PATTERN.test(webAuthToken)) refuse('auth', 'a CloudKit web auth token is required');
		query.push('ckWebAuthToken=' + encodeURIComponent(webAuthToken));
	}
	return `${CLOUDKIT_API_ORIGIN}/database/1/${encodeURIComponent(containerId)}/${environment}/${database}/${subpath}` +
		(query.length ? '?' + query.join('&') : '');
}

export function readICloudRedirect(search) {
	const found = new Map();
	for (const part of String(search ?? '').replace(/^[?#]/, '').split(/[&#]/)) {
		const at = part.indexOf('='), name = at < 0 ? part : part.slice(0, at);
		if (!found.has(name)) {
			try { found.set(name, at < 0 ? '' : decodeURIComponent(part.slice(at + 1))); } catch { refuse('code', 'the iCloud sign-in token is invalid'); }
		}
	}
	if (found.has('ckError') || found.has('error')) {
		const code = found.get('ckError') || found.get('error') || '';
		if (/cancel|denied/i.test(code)) refuse('denied', 'iCloud sign-in was canceled');
		if (/cookie|storage|persist/i.test(code)) refuse('cookies_blocked', 'your browser blocked cookies or site storage for iCloud sign-in');
		refuse('auth', 'iCloud sign-in was not completed');
	}
	const tokens = [...new Set([found.get('ckSession'), found.get('ckWebAuthToken')].filter(Boolean))];
	if (!tokens.length) refuse('code', 'the iCloud sign-in token was not returned');
	if (!tokens.every(token => WEB_TOKEN_PATTERN.test(token))) refuse('code', 'the iCloud sign-in token is invalid');
	return tokens;
}

export function readICloudPostMessage(data, origin) {
	if (!isAppleSignInUrl(String(origin || '') + '/')) refuse('authority', 'the sign-in message did not come from Apple');
	let payload = data;
	if (typeof payload === 'string') {
		if (payload.length > AUTH_RESPONSE_BYTES) refuse('response', 'the sign-in message is too large');
		try { payload = JSON.parse(payload); } catch { refuse('response', 'the sign-in message is not readable'); }
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) refuse('response', 'the sign-in message is not readable');
	if (payload.ckError || payload.error) {
		const reason = String(payload.ckError || payload.error);
		if (/cancel|denied/i.test(reason)) refuse('denied', 'iCloud sign-in was canceled');
		if (/cookie|storage|persist/i.test(reason)) refuse('cookies_blocked', 'your browser blocked cookies or site storage for iCloud sign-in');
		refuse('auth', 'iCloud sign-in was not completed');
	}
	const token = typeof payload.ckSession === 'string' ? payload.ckSession : payload.ckWebAuthToken;
	if (typeof token !== 'string' || !token) refuse('code', 'the iCloud sign-in token was not returned');
	if (!WEB_TOKEN_PATTERN.test(token)) refuse('code', 'the iCloud sign-in token is invalid');
	return token;
}

function callerRecordName(body) {
	const name = Array.isArray(body?.users) && body.users.length === 1 ? body.users[0]?.userRecordName : body?.userRecordName;
	if (typeof name !== 'string' || !USER_RECORD_PATTERN.test(name)) {
		refuse('response', 'icloud did not confirm your apple account. sign in again');
	}
	return name;
}

export async function beginSignIn(options = {}) {
	const {fetch: fetchFn, signal, wait, timeoutMs, detectBlock, random = n => crypto.getRandomValues(new Uint8Array(n)), ...regOptions} = options;
	const reg = resolveICloudRegistration(regOptions);
	const http = createHTTP({fetch: fetchFn, signal, wait, timeoutMs, detectBlock});
	const url = cloudKitDatabaseUrl({...reg, database: 'public', subpath: 'users/caller', apiToken: reg.apiToken});
	const response = await http.request(url, {
		origin: CLOUDKIT_API_ORIGIN,
		method: 'GET',
		headers: {Accept: 'application/json'},
		maxBytes: AUTH_RESPONSE_BYTES,
	});
	if (response.status === 429 || response.status >= 500) {
		throw fail(response.status === 429 ? 'rate' : 'server', 'iCloud sign-in is busy right now. try again shortly.', {status: response.status});
	}
	if (response.status !== 421) {
		throw fail('provider', 'icloud did not start sign-in. try again.', {status: response.status});
	}
	const body = jsonBody(response);
	if (body?.serverErrorCode !== 'AUTHENTICATION_REQUIRED' || typeof body.redirectURL !== 'string' || !isAppleSignInUrl(body.redirectURL)) {
		refuse('redirect', 'iCloud returned an invalid sign-in redirect address');
	}
	return Object.freeze({verifier: null, state: createVerifier(random), url: body.redirectURL});
}

export function createOAuthClient(options = {}) {
	const {fetch: fetchFn, signal, wait, timeoutMs, detectBlock, onToken, ...regOptions} = options;
	const reg = resolveICloudRegistration(regOptions);
	const http = createHTTP({fetch: fetchFn, signal, wait, timeoutMs, detectBlock});
	let attempt = 0;
	const pause = () => { attempt++; http.pause(); };
	async function exchange({code, webAuthToken} = {}) {
		const candidates = [].concat(webAuthToken ?? code);
		if (!candidates.length || !candidates.every(value => typeof value === 'string' && WEB_TOKEN_PATTERN.test(value))) {
			refuse('code', 'the iCloud sign-in token is required');
		}
		for (let index = 0; ; index++) {
			try { return await exchangeOne(candidates[index]); }
			catch (error) { if (index + 1 >= candidates.length || error?.code !== 'auth' || ![401, 421].includes(error.status)) throw error; }
		}
	}
	async function exchangeOne(candidate) {
		http.check();
		const ticket = ++attempt;
		const url = cloudKitDatabaseUrl({
			...reg,
			database: 'public',
			subpath: 'users/caller',
			apiToken: reg.apiToken,
			webAuthToken: candidate,
		});
		const response = await http.request(url, {
			origin: CLOUDKIT_API_ORIGIN,
			method: 'GET',
			headers: {Accept: 'application/json'},
			maxBytes: AUTH_RESPONSE_BYTES,
		});
		if (ticket !== attempt) throw fail('cancelled', 'this sign-in was replaced or paused');
		if (response.status === 401 || response.status === 421) {
			throw fail('auth', 'iCloud sign-in expired. sign in again.', {status: response.status});
		}
		if (response.status === 403) {
			throw fail('permission', 'iCloud did not allow access to this container.', {status: response.status});
		}
		if (response.status === 429 || response.status >= 500) {
			throw fail(response.status === 429 ? 'rate' : 'server', 'iCloud could not confirm sign-in right now. try again.', {status: response.status});
		}
		if (response.status !== 200) {
			throw fail('provider', 'icloud sign-in was not completed. sign in again.', {status: response.status});
		}
		const userRecordName = callerRecordName(jsonBody(response));
		const rotated = response.headers.get('x-apple-cloudkit-web-auth-token')?.trim() || '';
		if (rotated && !WEB_TOKEN_PATTERN.test(rotated)) refuse('response', 'icloud sent an unreadable sign-in update. sign in again');
		const accessToken = rotated || candidate;
		const token = Object.freeze({
			provider: 'icloud',
			accessToken,
			refreshToken: null,
			tokenType: 'Bearer',
			expiresIn: ICLOUD_SESSION_SECONDS,
			scope: '',
			userRecordName,
		});
		onToken?.(token);
		return token;
	}
	return Object.freeze({
		pause,
		exchange,
		async begin() {
			http.check();
			return beginSignIn({fetch: fetchFn, signal, wait, timeoutMs, detectBlock, ...reg});
		},
		async refresh() {
			refuse('auth', 'your iCloud sign-in lapsed. sign in again.');
		},
		async revoke() {
			pause();
			throw fail('revoke_required', REVOCATION.message, {revoked: false, action: REVOCATION});
		},
	});
}
