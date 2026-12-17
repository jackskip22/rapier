import {createHTTP, publicOptions, fail, refuse, isProviderRefusal, jsonBody} from './provider-http.mjs';
import {createVerifier as publicVerifier, challengeFor as publicChallenge, postForm} from './provider-oauth.mjs';
export const AUTHORIZE_ENDPOINT = 'https://dash.cloudflare.com/oauth2/auth';
export const TOKEN_ENDPOINT = 'https://dash.cloudflare.com/oauth2/token';
export const REVOKE_ENDPOINT = 'https://dash.cloudflare.com/oauth2/revoke';
export const ISSUER = 'https://dash.cloudflare.com';
export const CODE_CHALLENGE_METHOD = 'S256';
export const SEAMS = Object.freeze({
	clientSecret: 'never; a secret shipped in an HTML file is a published secret',
	implicitGrant: 'never; it returns the token in the URL, where history and referrers keep it',
	clientCredentials: 'never; it authenticates an application, and this authenticates a person',
	deviceCode: 'not implemented; the person is already at a browser',
	plainChallenge: 'refused; S256 only, even though Cloudflare would accept plain',
	s3SigV4: 'not implemented here -- a bearer is not an access key',
});

export const isOAuthRefusal = isProviderRefusal;

export function createVerifier(random) {
	if (typeof random !== 'function') refuse('random', 'an injected random source is required');
	return publicVerifier(random);
}
export async function challengeFor(verifier, digest) {
	if (typeof digest !== 'function') refuse('digest', 'an injected SHA-256 is required');
	return publicChallenge(verifier, digest);
}

function exactRedirect(redirectUri) {
	let url = null; try { url = new URL(redirectUri); } catch {}
	if (typeof redirectUri !== 'string' || !url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
		/[?#]/.test(redirectUri) || url.href !== redirectUri) refuse('redirect', 'the redirect must be an exact https URI registered with the client');
}
const LONGEST_LIFETIME = 30 * 86400;

export function authorizeUrl(options = {}) {
	publicOptions(options);
	const {clientId, redirectUri, scopes, state, challenge} = options;
	if (typeof clientId !== 'string' || !/^[A-Za-z0-9._-]{1,512}$/.test(clientId)) refuse('client', 'a client id is required');
	exactRedirect(redirectUri);
	if (!Array.isArray(scopes) || !scopes.length || scopes.some(scope => typeof scope !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(scope))) refuse('scopes', 'registered Cloudflare scope names are required; colon-delimited scopes are not accepted');
	if (typeof state !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) refuse('state', 'a state of at least 16 characters is required');
	if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) refuse('challenge', 'a PKCE challenge is required');
	const url = new URL(AUTHORIZE_ENDPOINT);
	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', clientId);
	url.searchParams.set('redirect_uri', redirectUri);
	url.searchParams.set('scope', scopes.join(' '));
	url.searchParams.set('state', state);
	url.searchParams.set('code_challenge', challenge);
	url.searchParams.set('code_challenge_method', CODE_CHALLENGE_METHOD);
	return url.toString();
}

export function readRedirect(search, expectedState) {
	const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
	for (const name of ['code', 'state', 'error', 'error_description']) if (params.getAll(name).length > 1) refuse('response', 'the redirect repeated an authorization field');
	const code = params.get('code'), state = params.get('state'), error = params.get('error');
	if (!state || !expectedState || state !== expectedState) refuse('state', 'the redirect did not carry this sign-in\'s own state');
	if (code && error) refuse('response', 'the redirect carried both a code and an error');
	if (['access_token', 'refresh_token', 'id_token'].some(name => params.has(name))) refuse('response', 'the redirect carried a token it was not asked for');
	if (error) refuse('denied', 'cloudflare sign-in was not completed. try signing in again.');
	if (!code || /[\x00-\x1f\x7f]/.test(code)) refuse('code', 'the redirect carried no authorization code');
	return code;
}

function readToken(body, onToken) {
	if (!body || typeof body !== 'object') refuse('response', 'the token endpoint returned no object');
	const access = body.access_token, type = String(body.token_type || '').toLowerCase();
	const usable = value => typeof value === 'string' && !!value && !/[\x00-\x20\x7f]/.test(value);
	const seconds = typeof body.expires_in === 'number' || typeof body.expires_in === 'string' && /^\d+$/.test(body.expires_in) ? Number(body.expires_in) : NaN;
	const token = Object.freeze({
		accessToken: usable(access) && type === 'bearer' ? access : null,
		refreshToken: usable(body.refresh_token) ? body.refresh_token : null,
		expiresIn: Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.floor(seconds), LONGEST_LIFETIME) : null,
		scope: typeof body.scope === 'string' ? body.scope : '',
	});
	if (token.accessToken || token.refreshToken) onToken?.(token);
	if (!usable(access)) refuse('response', 'the token endpoint returned no access token');
	if (type !== 'bearer') refuse('response', 'the token endpoint did not return a bearer token');
	if (body.refresh_token !== undefined && !usable(body.refresh_token)) refuse('response', 'the token endpoint returned an unusable refresh token');
	if (body.scope !== undefined && typeof body.scope !== 'string') refuse('response', 'the token endpoint returned invalid scopes');
	return token;
}

export function createOAuthClient(options = {}) {
	publicOptions(options);
	const {fetch: fetchFn, clientId, redirectUri, timeoutMs = 30000} = options;
	if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) refuse('timeout', 'the credential request needs a bounded timeout');
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required; this module never reaches for an ambient one');
	if (!clientId || typeof clientId !== 'string') refuse('client', 'a client id is required');

	const http = createHTTP({fetch: fetchFn, signal: options.signal, timeoutMs, detectBlock: options.detectBlock});
	const post = async (endpoint, fields, empty = false) => {
		try {
			return await postForm(http, endpoint, {...fields, client_id: clientId}, {empty, exactTarget: true,
				headers: {'content-type': 'application/x-www-form-urlencoded', accept: 'application/json'},
				rejection: response => {
					let code = !empty && response.status === 401 ? 'auth' : !empty && response.status === 429 ? 'rate' : 'provider';
					if (!empty && response.status === 400) { try { if (jsonBody(response)?.error === 'invalid_grant') code = 'auth'; } catch {} }
					return fail(code, 'cloudflare refused the request (http ' + response.status + '). check your cloudflare access and try again.', {status: response.status});
				}});
		} catch (error) {
			if (['network', 'timeout', 'cancelled'].includes(error?.code)) refuse('network', 'cloudflare could not be reached; the request is not confirmed. check your connection and try again.');
			throw error;
		}
	};

	return Object.freeze({
		pause: http.pause,
		async exchange({code, verifier}) {
			if (!code || typeof code !== 'string') refuse('code', 'an authorization code is required');
			if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) refuse('verifier', 'the PKCE verifier from this sign-in is required');
			if (typeof redirectUri !== 'string' || !redirectUri) refuse('redirect', 'the same redirect URI is required for the exchange');
			exactRedirect(redirectUri);
			return readToken(await post(TOKEN_ENDPOINT, {
				grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier,
			}), options.onToken);
		},
		async refresh({refreshToken}) {
			if (!refreshToken || typeof refreshToken !== 'string') refuse('refresh', 'a refresh token is required');
			const token = readToken(await post(TOKEN_ENDPOINT, {grant_type: 'refresh_token', refresh_token: refreshToken}), options.onToken);
			return token.refreshToken ? token : Object.freeze({...token, refreshToken});
		},
		async revoke({token, hint}) {
			if (!token || typeof token !== 'string') refuse('token', 'a token is required to revoke');
			const fields = {token};
			if (hint === 'refresh_token' || hint === 'access_token') fields.token_type_hint = hint;
			await post(REVOKE_ENDPOINT, fields, true);
			return true;
		},
	});
}
