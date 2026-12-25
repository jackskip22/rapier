export const WEB_SYNC_PRO = false;
export const CLOUDFLARE_SYNC = Object.freeze({
	clientId: '1c9d9b770636d30d318788fa86b90596',
	redirectUri: 'https://rapier.website/notes',
	scopes: Object.freeze(['workers-scripts.admin', 'account-settings.read', 'offline_access']),
	browserRoundTripVerified: false,
});
export const OTHER_SYNC = Object.freeze({
	github: Object.freeze({clientId: 'Iv23liOJVS6E01tCaN5Y', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github', on: true}),
	icloud: Object.freeze({containerId: 'iCloud.website.rapier', apiToken: '6ebb60dcaadb3fd08e56889af0381a0e8f4ef46fbfdf96d1a908978c3fcb1ed5', environment: 'production', redirectUri: 'https://rapier.website/notes'}),
	drive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes', pickerKey: '', appId: ''}),
	onedrive: Object.freeze({clientId: 'b0277fb9-9b88-40af-ae4a-ce1a8891f6d2', redirectUri: 'https://rapier.website/notes'}),
	dropbox: Object.freeze({clientId: '4tc2e05elmwfkz3', redirectUri: 'https://rapier.website/notes', verified: false}),
});
export const LINUX_SYNC = Object.freeze({github: OTHER_SYNC.github, onedrive: Object.freeze({...OTHER_SYNC.onedrive, redirectUri: 'https://rapier.website/sync/onedrive'})});
export const clientRegistered = registration => typeof registration?.clientId === 'string' && /^[A-Za-z0-9._-]{1,512}$/.test(registration.clientId) && !/^PENDING/i.test(registration.clientId);
export const SYNC_UNAVAILABLE = 'sign in with cloudflare will be available soon.';
export const SIGN_IN_ON = Object.freeze({chatgpt: false, dropbox: 'soon', google: false});
export function dropboxButton(config = OTHER_SYNC.dropbox) { return !clientRegistered(config) ? '' : config.verified === true ? 'on' : 'verify'; }
export function registrationReady(config = CLOUDFLARE_SYNC) {
	return clientRegistered(config) &&
		Array.isArray(config.scopes) && config.scopes.some(scope => scope !== 'openid' && scope !== 'offline_access') &&
		config.scopes.every(scope => typeof scope === 'string' && /^[A-Za-z0-9_.-]+$/.test(scope));
}
export function syncVerified(config = CLOUDFLARE_SYNC) { return config.browserRoundTripVerified === true; }
const VERIFY_DOOR = '#sync-verify';
const SITE_PAGE = /^\/(?:rapier\.html|notes\/?|draw\/?|signature\/?)?$/;
export function syncAvailability({url, native = false, framed = false, verification = false} = {}, config = CLOUDFLARE_SYNC) {
	if (native) return {ready: false, reason: 'On Android, use Rapier Sync. On a computer, use rapier.website.'};
	if (!registrationReady(config)) return {ready: false, reason: SYNC_UNAVAILABLE};
	try {
		const here = new URL(url), redirect = new URL(config.redirectUri);
		if (!syncVerified(config) && here.hash !== VERIFY_DOOR && verification !== true) return {ready: false, reason: SYNC_UNAVAILABLE};
		if (framed || here.protocol !== 'https:' || redirect.protocol !== 'https:' || here.origin !== redirect.origin || !SITE_PAGE.test(here.pathname) || !SITE_PAGE.test(redirect.pathname) || here.username || here.password || redirect.search || redirect.hash || redirect.username || redirect.password) throw new Error();
	} catch { return {ready: false, reason: 'Sign in at rapier.website.'}; }
	return {ready: true, reason: ''};
}
