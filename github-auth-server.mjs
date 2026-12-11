// SPDX-License-Identifier: AGPL-3.0-only
// Two stateless operations beside the site's Pro handlers. No persistence, logs, retries,
// caller-selected upstream, cookies or bearer proxy. The secret is a Worker secret binding.
import {createHTTP, jsonBody} from './notes/provider-http.mjs';
import {CALLBACK_URI, checkedGitHubToken} from './notes/github-oauth.mjs';

const ORIGIN = 'https://rapier.website', UPSTREAM = 'https://github.com/login/oauth/access_token';
const OAUTH_PREFIX = '/api/github/oauth';
const HEADERS = Object.freeze({'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
	'Pragma': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'});
const inFlight = new Set(), MAX_IN_FLIGHT = 64;
const enc = new TextEncoder();
const answer = (body, status = 200) => new Response(JSON.stringify(body), {status, headers: HEADERS});
const INPUT_ERROR = Symbol('github-input');
const reject = (status, error) => { throw {status, error, [INPUT_ERROR]: true}; };
async function input(request) {
	if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') reject(415, 'json_required');
	const declared = request.headers.get('content-length');
	if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > 8192)) reject(413, 'request_too_large');
	const reader = request.body?.getReader();
	if (!reader) reject(400, 'invalid_request');
	const chunks = []; let count = 0;
	try {
		for (;;) {
			const {value, done} = await reader.read();
			if (done) break;
			count += value.byteLength;
			if (count > 8192) { await reader.cancel(); reject(413, 'request_too_large'); }
			chunks.push(value.slice());
		}
	} finally { reader.releaseLock(); }
	if (declared !== null && Number(declared) !== count) reject(400, 'invalid_request');
	const bytes = new Uint8Array(count); let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
	let body; try { body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); } catch { reject(400, 'invalid_request'); }
	if (!body || typeof body !== 'object' || Array.isArray(body)) reject(400, 'invalid_request');
	return body;
}
export async function receiveGitHubAuth(request, env, {fetch: fetchFn = globalThis.fetch} = {}) {
	const url = new URL(request.url);
	if (url.pathname !== OAUTH_PREFIX && !url.pathname.startsWith(OAUTH_PREFIX + '/')) return null;
	const token = url.pathname === '/api/github/oauth/token', refresh = url.pathname === '/api/github/oauth/refresh';
	if (!token && !refresh) return answer({error: 'not_found'}, 404);
	if (url.origin !== ORIGIN || url.search || url.hash) return answer({error: 'invalid_request'}, 400);
	if (request.method !== 'POST') return answer({error: 'method_not_allowed'}, 405);
	// Native HTTPS carries no browser Origin or Fetch Metadata. This is a public code/refresh
	// exchange, not native app attestation. PKCE and the rotating grant authorize its inputs.
	const origin = request.headers.get('origin'), referer = request.headers.get('referer');
	let badReferer = false;
	if (referer !== null) { try { badReferer = new URL(referer).origin !== ORIGIN; } catch { badReferer = true; } }
	if (request.headers.has('cookie') || request.headers.has('authorization') || badReferer ||
		(origin === null ? [...request.headers.keys()].some(key => key.startsWith('sec-fetch-')) :
		origin !== ORIGIN || request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) return answer({error: 'origin_refused'}, 403);
	const clientId = env?.GITHUB_CLIENT_ID, secret = env?.GITHUB_CLIENT_SECRET;
	if (typeof clientId !== 'string' || !/^[A-Za-z0-9_.-]{1,200}$/.test(clientId) || typeof secret !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(secret)) return answer({error: 'unavailable'}, 503);
	let grantDigest = null;
	try {
		const body = await input(request), allowed = token ? ['clientId', 'redirectUri', 'code', 'verifier'] : ['clientId', 'refreshToken'];
		if (Object.keys(body).some(key => !allowed.includes(key)) || body.clientId !== clientId) reject(400, 'invalid_request');
		let fields, rawGrant;
		if (token) {
			if (body.redirectUri !== CALLBACK_URI || typeof body.code !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(body.code) ||
				typeof body.verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(body.verifier)) reject(400, 'invalid_request');
			fields = {code: body.code, code_verifier: body.verifier, redirect_uri: CALLBACK_URI};
			rawGrant = 'code:' + clientId + ':' + body.code;
		} else {
			if (typeof body.refreshToken !== 'string' || !/^ghr_[A-Za-z0-9_]{1,4092}$/.test(body.refreshToken)) reject(400, 'invalid_request');
			fields = {grant_type: 'refresh_token', refresh_token: body.refreshToken};
			rawGrant = 'refresh:' + clientId + ':' + body.refreshToken;
		}
		const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(rawGrant)));
		const key = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
		if (inFlight.has(key)) return answer({error: 'replay_refused'}, 409);
		if (inFlight.size >= MAX_IN_FLIGHT) return answer({error: 'limited'}, 429);
		inFlight.add(key);
		grantDigest = key;
		const http = createHTTP({fetch: fetchFn, signal: request.signal, timeoutMs: 15000});
		const response = await http.request(UPSTREAM, {origin: 'https://github.com', exactTarget: true, method: 'POST',
			headers: {'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json'},
			body: new URLSearchParams({client_id: clientId, client_secret: secret, ...fields}).toString(), maxBytes: 16 * 1024});
		if (response.status === 429) return answer({error: 'limited'}, 429);
		if (response.status !== 200) return answer({error: 'authorization_failed'}, response.status >= 500 ? 502 : 401);
		const grant = jsonBody(response);
		if (grant?.error) return answer({error: 'authorization_failed'}, 401);
		return answer(checkedGitHubToken(grant));
	} catch (error) {
		// Never echo upstream bodies, Error messages or a request field. They can contain credentials.
		return error?.[INPUT_ERROR] ? answer({error: error.error}, error.status) : answer({error: 'authorization_unconfirmed'}, 502);
	} finally {
		if (grantDigest !== null) inFlight.delete(grantDigest);
	}
}
