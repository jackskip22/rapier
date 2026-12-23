// SPDX-License-Identifier: AGPL-3.0-only
import {createDropboxPlainStore} from './plain-dropbox.mjs';
import {createDrivePlainStore} from './plain-drive.mjs';
import {createOneDrivePlainStore} from './plain-onedrive.mjs';
import {createWebDAVPlainStore} from './plain-webdav.mjs';
import {createS3PlainStore} from './plain-s3.mjs';
import {createCloudflarePlainStore} from './plain-cloudflare.mjs';
import {createGitHubPlainStore} from './plain-github.mjs';
import {createICloudPlainStore} from './plain-icloud.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});
export function plainPlace(provider, value) {
	const name = String(value ?? '').trim().replace(/^\/+|\/+$/g, '');
	if (!name || name.length > 255 || /[\\\x00-\x1f\x7f]/.test(name) || name.split('/').some(part => !part || part === '.' || part === '..')) throw fail('connection', 'type a folder name.');
	return provider === 'dropbox' ? '/' + name : name;
}
const bearerOf = (provider, token) => token && typeof token === 'object' && !Array.isArray(token) &&
	Object.keys(token).length === 1 && typeof token.accessToken === 'string'
	? {provider, tokenType: 'Bearer', accessToken: token.accessToken} : token;
export function plainStore(provider, {place, token, settings, fetch, authorizeEndpoint} = {}) {
	if (provider === 'github') return createGitHubPlainStore({...settings, fetch, token: bearerOf(provider, token), folder: place});
	if (provider === 'icloud') return createICloudPlainStore({...settings, fetch, token, folder: place, readOnly: settings?.readOnly !== false});
	if (provider === 'dropbox') return createDropboxPlainStore({...settings, fetch, token: bearerOf(provider, token), folder: place});
	if (provider === 'drive') return createDrivePlainStore({...settings, fetch, token: bearerOf(provider, token), folder: place});
	if (provider === 'onedrive') return createOneDrivePlainStore({...settings, fetch, token: bearerOf(provider, token), folder: place});
	if (provider === 'webdav') return createWebDAVPlainStore({fetch, authorizeEndpoint, ...settings, endpoint: String(settings?.endpoint || '').replace(/\/?$/, '/') + encodeURIComponent(place) + '/'});
	if (provider === 's3') return createS3PlainStore({fetch, ...settings, folder: place});
	if (provider === 'cloudflare') return createCloudflarePlainStore({fetch, token,
		accountId: settings?.accountId, scriptName: settings?.scriptName, endpoint: settings?.endpoint, workspaceId: settings?.workspaceId,
		folder: place, place: settings?.place, disk: settings?.disk, now: settings?.now, detectBlock: settings?.detectBlock, authorizedFetch: settings?.authorizedFetch === true});
	throw fail('config', 'files are not kept on this storage.');
}
