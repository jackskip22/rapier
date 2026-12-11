// SPDX-License-Identifier: AGPL-3.0-only
// GitHub chooses the repository during installation. Its setup return starts the documented
// authorization flow with S256 PKCE. The site's stateless exchange holds the app secret.
import {createHTTP, publicOptions, jsonBody, fail, refuse, retryAfter, tokenFor} from './provider-http.mjs';
import {createVerifier, challengeFor, readRedirect, readToken} from './provider-oauth.mjs';

export const CALLBACK_URI = 'https://rapier.website/sync/github';
export const AUTHORIZE_ENDPOINT = 'https://github.com/login/oauth/authorize';
export const TOKEN_ENDPOINT = 'https://rapier.website/api/github/oauth/token';
export const REFRESH_ENDPOINT = 'https://rapier.website/api/github/oauth/refresh';
export const SCOPES = '';
export const REVOKE_ENDPOINT = null;
const GITHUB_AUTH_RESPONSE_BYTES = 16 * 1024;
export const REVOCATION = Object.freeze({revoked: false, actionRequired: true,
	url: 'https://github.com/settings/apps/authorizations',
	message: 'this device signed out. remove rapier sync in github’s authorized apps settings to finish revoking access.'});

export function assertGitHubRegistration(options) {
	publicOptions(options);
	if (typeof options.clientId !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(options.clientId)) refuse('client', 'the registered GitHub App client ID is required');
	if (typeof options.appSlug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(options.appSlug)) refuse('client', 'the registered GitHub App name is required');
	if (options.redirectUri !== CALLBACK_URI) refuse('redirect', 'use the registered GitHub App callback');
	if (options.scope !== undefined || options.scopes !== undefined) refuse('scopes', 'GitHub App permissions are fixed in its registration');
}
export function authorizeUrl(options = {}) {
	assertGitHubRegistration(options);
	if (!/^[A-Za-z0-9_-]{32,128}$/.test(options.state || '')) refuse('state', 'use a fresh random state for this sign-in');
	if (typeof options.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(options.challenge)) refuse('challenge', 'a SHA-256 PKCE challenge is required');
	return AUTHORIZE_ENDPOINT + '?' + new URLSearchParams({client_id: options.clientId, redirect_uri: options.redirectUri,
		state: options.state, scope: 'offline_access', code_challenge: options.challenge, code_challenge_method: 'S256'});
}
export async function beginSignIn(options = {}) {
	assertGitHubRegistration(options);
	const state = createVerifier(options.random);
	if (options.reauthorize !== true) return Object.freeze({phase: 'install', state, verifier: null,
		url: 'https://github.com/apps/' + options.appSlug + '/installations/new?' + new URLSearchParams({state})});
	const verifier = createVerifier(options.random);
	return Object.freeze({phase: 'authorize', state, verifier, url: authorizeUrl({...options, state, challenge: await challengeFor(verifier)})});
}
export function readInstallationReturn(search, expectedState) {
	const params = new URLSearchParams(String(search).replace(/^\?/, ''));
	if (!/^[A-Za-z0-9_-]{32,128}$/.test(expectedState || '') || params.getAll('state').length !== 1 || params.get('state') !== expectedState)
		refuse('state', 'the return did not carry this sign-in’s own state');
	if (params.has('error')) { readRedirect(search, expectedState); }
	if ([...params.keys()].some(key => !['state', 'installation_id', 'setup_action'].includes(key)) ||
		params.getAll('installation_id').length !== 1 || !/^[1-9][0-9]{0,15}$/.test(params.get('installation_id') || '') ||
		!Number.isSafeInteger(Number(params.get('installation_id'))) || params.getAll('setup_action').length !== 1 ||
		!['install', 'update'].includes(params.get('setup_action'))) refuse('installation', 'GitHub did not finish the selected installation');
	return Number(params.get('installation_id'));
}

// Used at both sides of the exchange boundary. Only a rotating GitHub App grant is accepted.
export function checkedGitHubToken(body) {
	if (!body || typeof body !== 'object' || Array.isArray(body) || body.error ||
		typeof body.access_token !== 'string' || typeof body.refresh_token !== 'string' ||
		!/^ghu_[A-Za-z0-9_]{1,4092}$/.test(body.access_token || '') ||
		!/^ghr_[A-Za-z0-9_]{1,4092}$/.test(body.refresh_token || '') ||
		typeof body.token_type !== 'string' || body.token_type.toLowerCase() !== 'bearer' || body.scope !== '' ||
		!Number.isSafeInteger(body.expires_in) || body.expires_in <= 0 || body.expires_in > 28800 ||
		!Number.isSafeInteger(body.refresh_token_expires_in) || body.refresh_token_expires_in <= 0 || body.refresh_token_expires_in > 15897600)
		refuse('response', 'GitHub did not return an expiring app authorization');
	return {access_token: body.access_token, token_type: 'bearer', expires_in: body.expires_in,
		refresh_token: body.refresh_token, refresh_token_expires_in: body.refresh_token_expires_in, scope: ''};
}
export function createOAuthClient(options = {}) {
	assertGitHubRegistration(options); options = Object.freeze({...options});
	const http = createHTTP(options);
	let attempt = 0;
	const pause = () => { attempt++; http.pause(); };
	const unconfirmed = () => fail('authorization_unconfirmed', 'GitHub may have authorized the app, but its reply was not confirmed. ' + REVOCATION.message,
		{unconfirmed: true, revoked: false, action: REVOCATION});
	async function exchangeAt(endpoint, fields) {
		http.check();
		let response, body;
		try {
			response = await http.request(endpoint, {origin: 'https://rapier.website', exactTarget: true, method: 'POST',
				headers: {'Content-Type': 'application/json', Accept: 'application/json', Origin: 'https://rapier.website'},
				body: JSON.stringify({clientId: options.clientId, ...fields}), maxBytes: GITHUB_AUTH_RESPONSE_BYTES});
		} catch (error) {
			if (error.code === 'cancelled') throw Object.assign(error, {unconfirmed: true, revoked: false, action: REVOCATION});
			throw unconfirmed();
		}
		if (response.status >= 500) throw unconfirmed();
		if (response.status === 429) {
			let detail = null; try { detail = jsonBody(response); } catch {}
			if (detail?.error === 'setup_limit' && typeof detail.message === 'string' && detail.message.length <= 256)
				throw fail(endpoint === REFRESH_ENDPOINT ? 'rate' : 'setup_limit', detail.message, {status: 429, setupLimit: true});
		}
		if (response.status !== 200) throw fail(response.status === 401 ? 'auth' : response.status === 429 ? 'rate' : 'provider', 'GitHub sign-in was not completed. Sign in again.', {status: response.status});
		try { body = checkedGitHubToken(jsonBody(response)); } catch { throw unconfirmed(); }
		const token = Object.freeze({...readToken(body, 'github', '', null), refreshExpiresIn: body.refresh_token_expires_in});
		// Cleanup custody only. A pending finish may still refuse this grant after a newer attempt.
		// Adopt the token only from the operation's successful return, never from this callback.
		options.onToken?.(token);
		return token;
	}
	const exchange = async ({code, verifier} = {}) => {
		if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(code)) refuse('code', 'the authorization code is required');
		if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) refuse('verifier', 'the original PKCE verifier is required');
		return exchangeAt(TOKEN_ENDPOINT, {code, verifier, redirectUri: options.redirectUri});
	};
	function pendingReturn(pending, ticket) {
		let consumed = false;
		return Object.freeze({...pending, async finish(callbackURL) {
			if (ticket !== attempt) refuse('cancelled', 'this sign-in was replaced or paused');
			if (consumed) refuse('replay', 'this sign-in return has already been consumed');
			let callback; try { callback = new URL(callbackURL); } catch { refuse('redirect', 'the full callback URL is required'); }
			if (callback.origin + callback.pathname !== options.redirectUri || callback.username || callback.password || callback.hash) refuse('redirect', 'the callback is not this sign-in’s registered redirect');
			if (pending.phase === 'install') {
				const installationId = readInstallationReturn(callback.search, pending.state);
				consumed = true;
				return pendingReturn({...await beginSignIn({...options, reauthorize: true}), installationId}, ticket);
			}
			let code;
			try { code = readRedirect(callback.search, pending.state); }
			catch (error) { if (error.code === 'denied') { consumed = true; refuse('denied', 'GitHub sign-in was canceled'); } throw error; }
			consumed = true;
			const token = await exchange({code, verifier: pending.verifier});
			if (ticket !== attempt) throw Object.assign(fail('cancelled', 'this sign-in was replaced or paused'), {revoked: false, action: REVOCATION});
			return token;
		}});
	}
	return Object.freeze({pause, exchange,
		async refresh({refreshToken} = {}) {
			if (typeof refreshToken !== 'string' || !/^ghr_[A-Za-z0-9_]{1,4092}$/.test(refreshToken)) refuse('refresh', 'an expiring GitHub App refresh token is required');
			return exchangeAt(REFRESH_ENDPOINT, {refreshToken});
		},
		async begin(settings = {}) {
			http.check(); const ticket = ++attempt;
			return pendingReturn(await beginSignIn({...options, reauthorize: settings.reauthorize === true}), ticket);
		},
		async revoke() { pause(); throw fail('revoke_required', REVOCATION.message, {revoked: false, action: REVOCATION}); },
	});
}

// The install callback's installation_id is not authority. Resolve the selected repository
// through this user's App grant. Page numbers are constructed locally, never followed URLs.
export async function discoverSelectedRepository({fetch, token, appSlug, signal, installationId, wait} = {}) {
	if (typeof appSlug !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/.test(appSlug)) refuse('client', 'the registered GitHub App name is required');
	const id = value => Number.isSafeInteger(value) && value > 0;
	if (installationId !== undefined && !id(installationId)) refuse('installation', 'the selected installation is invalid');
	const http = createHTTP({fetch, signal, wait}), authorization = tokenFor(token, 'github');
	async function get(path) {
		const response = await http.retry(() => http.request('https://api.github.com' + path, {origin: 'https://api.github.com', exactTarget: true,
			headers: {Authorization: authorization, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10'}, maxBytes: 4 * 1024 * 1024}), res => {
			const rate = res.status === 429 || res.status === 403 && (res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0');
			return rate || res.status >= 500 ? {error: fail(rate ? 'rate' : 'server', 'GitHub did not confirm the app’s selected repository', {status: res.status}), delay: retryAfter(res)} : null;
		}, true);
		if (response.status !== 200) throw fail(response.status === 401 ? 'auth' : 'permission', 'GitHub did not confirm the app’s selected repository', {status: response.status});
		return jsonBody(response);
	}
	const seen = new Set(), matches = []; let total = null;
	for (let page = 1; ; page++) {
		if (page > 100) refuse('listing', 'the installation list exceeds the setup limit');
		const body = await get('/user/installations?per_page=100&page=' + page);
		if (!Number.isSafeInteger(body.total_count) || body.total_count < 0 || !Array.isArray(body.installations) || body.installations.length > 100 || total !== null && total !== body.total_count) refuse('listing', 'GitHub did not return a stable complete installation list');
		total = body.total_count;
		for (const row of body.installations) {
			if (!id(row?.id) || seen.has(row.id)) refuse('listing', 'GitHub returned an invalid or repeated installation');
			seen.add(row.id);
			if (row.app_slug === appSlug && (installationId === undefined || row.id === installationId)) matches.push(row);
		}
		if (seen.size === total) break;
		if (!body.installations.length || seen.size > total) refuse('listing', 'GitHub did not finish its installation list');
	}
	if (matches.length !== 1) refuse('installation', 'install Rapier Sync on one chosen repository before connecting');
	const installation = matches[0], permissions = installation.permissions;
	if (installation.repository_selection !== 'selected' || installation.suspended_at !== null || !id(installation.account?.id) ||
		permissions?.contents !== 'write' || permissions?.metadata !== 'read' || Object.keys(permissions).some(key => !['contents', 'metadata'].includes(key))) refuse('permission', 'the app installation must allow only Contents read and write on one selected repository');
	const body = await get('/user/installations/' + installation.id + '/repositories?per_page=100&page=1');
	if (body.total_count !== 1 || !Array.isArray(body.repositories) || body.repositories.length !== 1) refuse('installation', 'choose exactly one repository in the GitHub App installation');
	const repository = body.repositories[0];
	if (!id(repository?.id) || typeof repository.node_id !== 'string' || !/^[A-Za-z0-9_=-]{1,256}$/.test(repository.node_id) ||
		typeof repository.full_name !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.full_name) ||
		repository.owner?.id !== installation.account.id || repository.archived !== false || repository.disabled !== false || repository.permissions?.push !== true ||
		typeof repository.default_branch !== 'string' || !repository.default_branch || /[\x00-\x20\x7f]/.test(repository.default_branch)) refuse('repository', 'GitHub did not confirm one writable initialized repository');
	return Object.freeze({repository: repository.full_name, repositoryId: repository.id, repositoryNodeId: repository.node_id,
		branch: repository.default_branch, installationId: installation.id, accountId: installation.account.id});
}
