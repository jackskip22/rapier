import {createOAuthClient as createDriveOAuthClient, authorizeUrl as driveAuthorizeUrl, readReturn as readDriveReturn} from './drive-oauth.mjs';
import {createOAuthClient as createOneDriveOAuthClient, authorizeUrl as oneDriveAuthorizeUrl, REVOCATION as ONEDRIVE_REVOCATION} from './onedrive-oauth.mjs';
import {createOAuthClient as createDropboxOAuthClient, authorizeUrl as dropboxAuthorizeUrl} from './dropbox-oauth.mjs';
import {createOAuthClient as createGitHubOAuthClient, beginSignIn as beginGitHubSignIn, assertGitHubRegistration, REVOCATION as GITHUB_REVOCATION} from './github-oauth.mjs';
import {createOAuthClient as createICloudOAuthClient, beginSignIn as beginICloudSignIn, assertICloudRegistration, REVOCATION as ICLOUD_REVOCATION} from './icloud-auth.mjs';
import {createVerifier, challengeFor, readRedirect} from './provider-oauth.mjs';
import {fail} from './provider-http.mjs';
import {OTHER_SYNC, LINUX_SYNC, clientRegistered} from './sync-config.mjs';

export const PROVIDERS = Object.freeze({
	github: Object.freeze({id: 'github', label: 'GitHub', oauth: true, soon: 'Sign in with GitHub is coming soon.'}),
	icloud: Object.freeze({id: 'icloud', label: 'iCloud', oauth: true, soon: 'Sign in with iCloud is coming soon.'}),
	drive: Object.freeze({id: 'drive', label: 'Google Drive', oauth: true, soon: 'Sign in with Google Drive is coming soon.'}),
	onedrive: Object.freeze({id: 'onedrive', label: 'OneDrive', oauth: true, soon: 'Sign in with OneDrive is coming soon.'}),
	dropbox: Object.freeze({id: 'dropbox', label: 'Dropbox', oauth: true, soon: 'Sign in with Dropbox is coming soon.'}),
});
export const OTHER_PROVIDERS = Object.freeze(Object.keys(PROVIDERS).filter(id => OTHER_SYNC[id]?.on !== false));
export const isOtherProvider = id => typeof id === 'string' && Object.hasOwn(PROVIDERS, id);
export const providerUsesSignIn = id => isOtherProvider(id) && PROVIDERS[id].oauth;
export const providerSoon = id => isOtherProvider(id) ? PROVIDERS[id].soon : 'This is coming soon.';
function registered(id, config) {
	if (!config || typeof config !== 'object') return false;
	if (id === 'icloud') {
		try { assertICloudRegistration(config); return true; } catch { return false; }
	}
	if (!clientRegistered(config)) return false;
	if (id !== 'github') return config.redirectUri === 'https://rapier.website/notes';
	if (config?.on !== true) return false;
	try { assertGitHubRegistration(config); return true; } catch { return false; }
}

export {registered as providerRegistered};

const CLIENTS = {
	github: createGitHubOAuthClient,
	icloud: createICloudOAuthClient,
	drive: createDriveOAuthClient,
	onedrive: createOneDriveOAuthClient,
	dropbox: createDropboxOAuthClient,
};
const AUTHORIZE = {drive: driveAuthorizeUrl, onedrive: oneDriveAuthorizeUrl, dropbox: dropboxAuthorizeUrl};
export function providerOAuth(provider, {
	fetch, clientId, redirectUri,
	appSlug = OTHER_SYNC[provider]?.appSlug,
	containerId = OTHER_SYNC[provider]?.containerId,
	apiToken,
	environment = OTHER_SYNC[provider]?.environment,
	signal, onToken, detectBlock,
}) {
	if (!providerUsesSignIn(provider)) throw fail('config', 'this service has no sign-in.');
	if (provider === 'icloud') {
		return createICloudOAuthClient({
			fetch, containerId,
			apiToken: apiToken !== undefined ? apiToken : clientId,
			environment, redirectUri,
			...(signal ? {signal} : {}),
			...(onToken ? {onToken} : {}),
			...(detectBlock ? {detectBlock} : {}),
		});
	}
	return CLIENTS[provider]({fetch, clientId, redirectUri, ...(provider === 'github' ? {appSlug} : {}), ...(signal ? {signal} : {}), ...(onToken ? {onToken} : {}), ...(detectBlock ? {detectBlock} : {})});
}
export const providerReturnsToken = id => id === 'drive';
export function readProviderTokenReturn(provider, fragment, state, onToken) {
	if (!providerReturnsToken(provider)) throw fail('config', 'this service returns a code, not a token.');
	return readDriveReturn(fragment, state, onToken);
}
export async function beginProviderSignIn(provider, {
	fetch, clientId, redirectUri,
	appSlug = OTHER_SYNC[provider]?.appSlug,
	containerId = OTHER_SYNC[provider]?.containerId,
	apiToken,
	environment = OTHER_SYNC[provider]?.environment,
	reauthorize = false, signal, detectBlock,
	random = n => crypto.getRandomValues(new Uint8Array(n)),
}) {
	if (!providerUsesSignIn(provider)) throw fail('config', 'this service has no sign-in.');
	if (provider === 'github') return beginGitHubSignIn({clientId, redirectUri, appSlug, reauthorize, random});
	if (provider === 'icloud') {
		return beginICloudSignIn({
			fetch, containerId,
			apiToken: apiToken !== undefined ? apiToken : clientId,
			environment, redirectUri,
			...(signal ? {signal} : {}),
			...(detectBlock ? {detectBlock} : {}),
			random,
		});
	}
	if (providerReturnsToken(provider)) { const state = createVerifier(random); return {verifier: null, state, url: driveAuthorizeUrl({clientId, redirectUri, state})}; }
	const verifier = createVerifier(random), state = createVerifier(random);
	const challenge = await challengeFor(verifier);
	return {verifier, state, url: AUTHORIZE[provider]({clientId, redirectUri, state, challenge})};
}
export const readProviderRedirect = readRedirect;
export async function revokeProviderGrant(provider, {fetch, clientId, redirectUri, grant, signal}) {
	if (provider === 'github') return GITHUB_REVOCATION;
	if (provider === 'icloud') return ICLOUD_REVOCATION;
	const client = providerOAuth(provider, {fetch, clientId, redirectUri, signal});
	if (provider === 'onedrive') { client.pause(); return {revoked: false, message: ONEDRIVE_REVOCATION.message}; }
	if (provider === 'drive') await client.revoke({token: grant.refreshToken || grant.accessToken});
	else await client.revoke({accessToken: grant.accessToken, refreshToken: grant.refreshToken});
	return {revoked: true, message: ''};
}

export const PROVIDER_ORIGINS = Object.freeze({
	github: Object.freeze(['https://api.github.com']),
	icloud: Object.freeze(['https://api.apple-cloudkit.com', 'https://*.icloud-content.com']),
	drive: Object.freeze(['https://oauth2.googleapis.com', 'https://www.googleapis.com']),
	onedrive: Object.freeze(['https://login.microsoftonline.com', 'https://graph.microsoft.com', 'https://*.files.1drv.com', 'https://*.up.1drv.com', 'https://*.sharepoint.com', 'https://*.microsoftpersonalcontent.com', 'https://api.onedrive.com']),
	dropbox: Object.freeze(['https://api.dropboxapi.com', 'https://content.dropboxapi.com', 'https://notify.dropboxapi.com', 'https://dl.dropboxusercontent.com']),
});
export function providerConnectOrigins({registrations = OTHER_SYNC, listed = []} = {}) {
	const origins = [];
	for (const id of Object.keys(PROVIDERS)) {
		if (registrations[id]?.on === false) continue;
		if (!listed.some(row => row.id === id && row.ready === true)) continue;
		if (!registered(id, registrations[id])) continue;
		for (const origin of PROVIDER_ORIGINS[id]) if (!origins.includes(origin)) origins.push(origin);
	}
	return origins;
}

export function providerAvailability(provider, {environment = {}, registration = OTHER_SYNC[provider], listed = []} = {}) {
	if (!isOtherProvider(provider)) return {ready: false, soon: false, reason: 'Choose a storage service.'};
	if (environment.linux) return Object.hasOwn(LINUX_SYNC, provider) ? {ready: true, soon: false, reason: ''} : {ready: false, soon: true, reason: PROVIDERS[provider].soon};
	const row = listed.find(entry => entry.id === provider), signs = PROVIDERS[provider].oauth;
	if (registration?.on === false || !row || row.ready !== true || !registered(provider, registration)) return {ready: false, soon: true, reason: PROVIDERS[provider].soon};
	if (registration.verified === false && !environment.verification && globalThis._rapierDropboxShown?.() !== true) return {ready: false, soon: true, reason: PROVIDERS[provider].soon};
	if (environment.native) return {ready: false, soon: false, reason: 'On Android, use Rapier Sync. On a computer, use rapier.website.'};
	try {
		const here = new URL(environment.url), site = new URL(signs ? registration.redirectUri : 'https://rapier.website/');
		if (environment.framed || here.protocol !== 'https:' || here.origin !== site.origin || here.username || here.password) throw new Error();
	} catch { return {ready: false, soon: false, reason: 'Sign in at rapier.website.'}; }
	return {ready: true, soon: false, reason: ''};
}
