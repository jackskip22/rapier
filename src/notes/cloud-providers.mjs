import {registrationReady, syncVerified, clientRegistered, OTHER_SYNC} from './sync-config.mjs';
import {providerRegistered} from './sync-providers.mjs';
export const listProviders = (registrations = OTHER_SYNC) => Object.freeze([
	Object.freeze({id: 'cloudflare', label: 'Cloudflare', ready: registrationReady() && syncVerified(), notice: registrationReady() ? 'sign-in is registered; live verification is still pending.' : 'cloudflare sign-in awaits registration.'}),
	Object.freeze({id: 's3', label: 'S3-compatible storage', ready: false, notice: 'built in, not on yet: waits on a live test in the android app.'}),
	Object.freeze({id: 'webdav', label: 'WebDAV', ready: false, notice: 'built in, not on yet: waits on a live test in the android app.'}),
	Object.freeze({id: 'github', label: 'GitHub', ready: providerRegistered('github', registrations.github), notice: 'built in, not on yet: waits on rapier’s registration with github.'}),
	Object.freeze({id: 'icloud', label: 'iCloud', ready: providerRegistered('icloud', registrations.icloud), notice: 'built in, not on yet: waits on rapier’s web api token in cloudkit console.'}),
	Object.freeze({id: 'drive', label: 'Google Drive', ready: clientRegistered(registrations.drive), notice: 'built in, not on yet: waits on rapier’s registration with google.'}),
	Object.freeze({id: 'onedrive', label: 'OneDrive', ready: clientRegistered(registrations.onedrive), notice: 'built in, not on yet: waits on rapier’s registration with microsoft.'}),
	Object.freeze({id: 'dropbox', label: 'Dropbox', ready: clientRegistered(registrations.dropbox), notice: 'built in, not on yet: waits on rapier’s registration with dropbox.'}),
]);
export const availability = listProviders();
