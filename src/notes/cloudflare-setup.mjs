// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, publicOptions, refuse, fail, tokenFor} from './provider-http.mjs';

export const CLOUDFLARE_SETUP_ORIGIN = 'https://rapier.website';
export const RAPIER_SYNC_SCRIPT = 'rapier-sync';
export const RAPIER_SYNC_WORKER_VERSION = '7';
export const CLOUDFLARE_R2_SCOPE = 'workers-r2.write';
const WORKSPACE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DEVICE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DEVICE_KEY = /^rpk_[A-Za-z0-9_-]{43}$/;
const ACCOUNT_ID = /^[a-f0-9]{32}$/;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const isCloudflareDeviceKey = value => typeof value === 'string' && DEVICE_KEY.test(value);

export function cloudflareSyncTarget(value, folder) {
	const keys = ['accountId', 'scriptName', 'subdomain', 'endpoint', 'storage', 'workspaceId', 'folder'];
	if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).length !== keys.length ||
		Object.keys(value).some(key => !keys.includes(key)) || typeof value.accountId !== 'string' || !ACCOUNT_ID.test(value.accountId) ||
		value.scriptName !== RAPIER_SYNC_SCRIPT || value.storage !== 'sqlite' || typeof value.subdomain !== 'string' || !SUBDOMAIN.test(value.subdomain) ||
		value.endpoint !== 'https://' + RAPIER_SYNC_SCRIPT + '.' + value.subdomain + '.workers.dev' ||
		typeof value.workspaceId !== 'string' || !WORKSPACE_ID.test(value.workspaceId) || typeof value.folder !== 'string' || value.folder !== folder)
		refuse('connection', 'the saved Cloudflare destination is not readable. your notes were not sent.');
	return Object.freeze(Object.fromEntries(keys.map(key => [key, value[key]])));
}

function accountRows(rows) {
	if (!Array.isArray(rows) || rows.length > 50000) refuse('response', 'Cloudflare returned an unreadable account list.');
	const seen = new Set();
	return Object.freeze(rows.map(row => {
		if (typeof row?.id !== 'string' || !ACCOUNT_ID.test(row.id) || typeof row.name !== 'string' || !row.name || seen.has(row.id))
			refuse('response', 'Cloudflare returned an unreadable account list.');
		seen.add(row.id);
		return Object.freeze({id: row.id, name: row.name});
	}));
}

async function relay(options, path, payload) {
	publicOptions(options);
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = options.authorizedFetch === true ? null : tokenFor(options.token, 'cloudflare');
	const response = await http.request(CLOUDFLARE_SETUP_ORIGIN + '/api/sync/cloudflare/' + path, {
		origin: CLOUDFLARE_SETUP_ORIGIN, exactTarget: true, method: payload === undefined ? 'GET' : 'POST',
		headers: {...(authorization ? {Authorization: authorization} : {}), Accept: 'application/json',
			...(payload === undefined ? {} : {'Content-Type': 'application/json'})},
		...(payload === undefined ? {} : {body: JSON.stringify(payload)}),
	});
	const value = jsonBody(response);
	if (response.status !== 200) {
		const detail = value?.error;
		const code = typeof detail?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(detail.code) ? detail.code
			: response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : 'provider';
		const message = typeof detail?.message === 'string' && detail.message.length <= 512
			? detail.message : 'Cloudflare did not confirm setup. Your notes were not sent.';
		throw fail(code, message, {...(code === 'account_choice_required' ? {accounts: accountRows(detail.accounts)} : {}), status: response.status});
	}
	return value;
}

export async function listCloudflareAccounts(options = {}) {
	return accountRows((await relay(options, 'accounts'))?.accounts);
}

export async function ensureCloudflareSyncWorker(options = {}) {
	const create = options.create ?? true;
	if (typeof create !== 'boolean') refuse('config', 'Choose a valid Cloudflare setup.');
	let accountId = options.accountId;
	if (accountId != null) {
		if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId.toLowerCase())) refuse('config', 'Choose a valid Cloudflare account.');
		accountId = accountId.toLowerCase();
	}
	const result = await relay(options, 'connect', {...(accountId ? {accountId} : {}), create});
	if (!result || typeof result.accountId !== 'string' || !ACCOUNT_ID.test(result.accountId) || accountId && result.accountId !== accountId ||
		result.scriptName !== RAPIER_SYNC_SCRIPT || result.storage !== 'sqlite' || typeof result.subdomain !== 'string' || !SUBDOMAIN.test(result.subdomain) ||
		result.endpoint !== 'https://' + RAPIER_SYNC_SCRIPT + '.' + result.subdomain + '.workers.dev')
		refuse('connection', 'this sign-in names another Cloudflare account. your notes were not sent.');
	return Object.freeze({accountId: result.accountId, scriptName: result.scriptName, subdomain: result.subdomain,
		endpoint: result.endpoint, storage: result.storage});
}

export async function enableCloudflareSyncR2(options = {}) {
	let accountId = options.accountId;
	if (accountId != null) {
		if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId.toLowerCase())) refuse('config', 'Choose a valid Cloudflare account.');
		accountId = accountId.toLowerCase();
	}
	const result = await relay(options, 'r2', {...(accountId ? {accountId} : {})});
	const expectedBucket = 'rapier-sync-' + (result?.accountId || '').slice(0, 16);
	if (!result || typeof result.accountId !== 'string' || !ACCOUNT_ID.test(result.accountId) || accountId && result.accountId !== accountId ||
		result.scriptName !== RAPIER_SYNC_SCRIPT || result.storage !== 'sqlite' || result.r2 !== true || result.bucketName !== expectedBucket ||
		typeof result.subdomain !== 'string' || !SUBDOMAIN.test(result.subdomain) ||
		result.endpoint !== 'https://' + RAPIER_SYNC_SCRIPT + '.' + result.subdomain + '.workers.dev')
		refuse('connection', 'this sign-in names another Cloudflare account. your notes were not sent.');
	return Object.freeze({accountId: result.accountId, scriptName: result.scriptName, subdomain: result.subdomain,
		endpoint: result.endpoint, storage: result.storage, r2: true, bucketName: result.bucketName});
}

function parseStorageStatus(value) {
	const int = n => Number.isSafeInteger(n) && n >= 0;
	const fields = ['doUsedBytes', 'doLimitBytes', 'files', 'r2FreeBytes', 'r2GuardBytes', 'r2UsedBytes', 'r2ClassA', 'r2GuardClassA', 'r2FreeClassA',
		'r2ClassB', 'r2GuardClassB', 'r2FreeClassB'];
	if (!value || typeof value !== 'object' || typeof value.r2Enabled !== 'boolean' || typeof value.r2GuardOn !== 'boolean' || typeof value.r2Month !== 'string' || fields.some(key => !int(value[key])))
		refuse('response', 'Cloudflare returned an unreadable storage status.');
	return Object.freeze({r2Enabled: value.r2Enabled, r2GuardOn: value.r2GuardOn, r2Month: value.r2Month, ...Object.fromEntries(fields.map(key => [key, value[key]]))});
}

export async function requestCloudflareSyncStorage(target, options = {}, changes = undefined) {
	if (changes !== undefined && (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length !== 1 || typeof changes.guardOn !== 'boolean'))
		refuse('config', 'only the free-tier limit can be changed.');
	checkSetupTarget(target);
	if (typeof target?.workspaceId !== 'string' || !WORKSPACE_ID.test(target.workspaceId)) refuse('connection', 'this cloudflare sync setup does not match. stop syncing, then connect again.');
	const {endpoint: _e, origin: _o, ...httpOpts} = options;
	void _e; void _o;
	const http = createHTTP({fetch: httpOpts.fetch, signal: httpOpts.signal, timeoutMs: httpOpts.timeoutMs ?? 30000});
	const authorization = httpOpts.authorizedFetch === true ? null : tokenFor(httpOpts.token, 'cloudflare');
	const response = await http.request(target.endpoint + '/workspace/storage', {
		origin: target.endpoint, exactTarget: true, maxBytes: 8192, method: changes === undefined ? 'GET' : 'PUT',
		headers: {...(authorization ? {Authorization: authorization} : {}), 'X-Rapier-Workspace': target.workspaceId, Accept: 'application/json',
			...(changes === undefined ? {} : {'Content-Type': 'application/json'})},
		...(changes === undefined ? {} : {body: JSON.stringify(changes)})});
	if (response.status === 401) refuse('auth', 'sign in to your workspace again');
	if (response.status === 403) refuse('permission', 'your workspace refused this sign-in');
	if (response.headers.get('X-Rapier-Workspace') !== target.workspaceId) refuse('connection', 'the workspace was replaced. your notes were not sent.');
	if (response.status !== 200) refuse('provider', 'Cloudflare did not confirm the storage status.');
	return parseStorageStatus(jsonBody(response));
}

function checkSetupTarget(setup) {
	if (setup?.scriptName !== RAPIER_SYNC_SCRIPT || setup?.storage !== 'sqlite' || typeof setup?.subdomain !== 'string' ||
		!SUBDOMAIN.test(setup.subdomain) || setup.endpoint !== 'https://' + RAPIER_SYNC_SCRIPT + '.' + setup.subdomain + '.workers.dev')
		refuse('connection', 'this cloudflare sync setup does not match. stop syncing, then connect again.');
}

export async function readCloudflareSyncHealth(setup, options = {}) {
	checkSetupTarget(setup);
	const minVersion = options.minVersion ?? RAPIER_SYNC_WORKER_VERSION;
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = options.authorizedFetch === true ? null : tokenFor(options.token, 'cloudflare');
	const response = await http.request(setup.endpoint + '/health', {origin: setup.endpoint, exactTarget: true, maxBytes: 8192,
		headers: authorization ? {Authorization: authorization} : {}});
	if (response.status !== 200) refuse(response.status === 401 ? 'auth' : response.status === 403 ? 'permission' : 'provider',
		'Cloudflare did not confirm the workspace. Your notes were not sent.');
	const value = jsonBody(response);
	if (value?.ok !== true || value.service !== 'rapier-cloudflare-sync' || typeof value.version !== 'string' || !/^[1-9]\d*$/.test(value.version) ||
		Number(value.version) < Number(minVersion) || value.storage !== 'sqlite' || typeof value.workspaceId !== 'string' ||
		!WORKSPACE_ID.test(value.workspaceId) || response.headers.get('X-Rapier-Workspace') !== value.workspaceId)
		refuse('connection', 'the workspace identity is not readable. your notes were not sent.');
	return Object.freeze({workspaceId: value.workspaceId, version: value.version});
}

export async function readCloudflareSyncIdentity(setup, options = {}) {
	return (await readCloudflareSyncHealth(setup, options)).workspaceId;
}

export async function awaitCloudflareSyncIdentity(setup, options = {}, {now = Date.now, wait = ms => new Promise(done => setTimeout(done, ms)), limitMs = 180000} = {}) {
	for (const until = now() + limitMs;;) {
		try { return await readCloudflareSyncIdentity(setup, options); }
		catch (error) {
			if (!['network', 'timeout', 'provider'].includes(error?.code) || globalThis.navigator?.onLine === false || now() >= until) throw error;
			await wait(3000);
		}
	}
}

function checkWorkspaceHeader(response, workspaceId) {
	if (typeof workspaceId !== 'string' || !WORKSPACE_ID.test(workspaceId))
		refuse('connection', 'the workspace identity is not readable. your notes were not sent.');
	if (response.status === 401) refuse('auth', 'sign in to your workspace again');
	if (response.status === 403) refuse('permission', 'your workspace refused this sign-in');
	if (response.headers.get('X-Rapier-Workspace') !== workspaceId)
		refuse('connection', 'the workspace was replaced. your notes were not sent.');
}

export async function mintCloudflareDeviceKey(setup, workspaceId, options = {}) {
	checkSetupTarget(setup);
	const rawName = typeof options.name === 'string' ? options.name.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 64) : '';
	const name = rawName || 'web browser';
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = options.authorizedFetch === true ? null : tokenFor(options.token, 'cloudflare');
	const response = await http.request(setup.endpoint + '/workspace/devices', {
		origin: setup.endpoint, exactTarget: true, method: 'POST', maxBytes: 8192,
		headers: {...(authorization ? {Authorization: authorization} : {}), 'X-Rapier-Workspace': workspaceId,
			Accept: 'application/json', 'Content-Type': 'application/json'},
		body: JSON.stringify({name}),
	});
	checkWorkspaceHeader(response, workspaceId);
	if (response.status !== 200) refuse('provider', 'Cloudflare did not issue a device key. Your notes were not sent.');
	const value = jsonBody(response), device = value?.device;
	if (!isCloudflareDeviceKey(value?.deviceKey) || !device || typeof device.id !== 'string' || !DEVICE_ID.test(device.id) ||
		typeof device.name !== 'string' || !device.name || !Number.isSafeInteger(device.createdAt) || !Number.isSafeInteger(device.lastSeen))
		refuse('response', 'Cloudflare returned an unreadable device key.');
	return Object.freeze({
		deviceKey: value.deviceKey,
		device: Object.freeze({id: device.id, name: device.name, createdAt: device.createdAt, lastSeen: device.lastSeen}),
	});
}

export async function listCloudflareDevices(setup, workspaceId, options = {}) {
	checkSetupTarget(setup);
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = options.authorizedFetch === true ? null : tokenFor(options.token, 'cloudflare');
	const response = await http.request(setup.endpoint + '/workspace/devices', {
		origin: setup.endpoint, exactTarget: true, method: 'GET', maxBytes: 8192 * 8,
		headers: {...(authorization ? {Authorization: authorization} : {}), 'X-Rapier-Workspace': workspaceId, Accept: 'application/json'},
	});
	checkWorkspaceHeader(response, workspaceId);
	if (response.status !== 200) refuse('provider', 'Cloudflare did not list devices.');
	const rows = jsonBody(response)?.devices;
	if (!Array.isArray(rows) || rows.length > 512) refuse('response', 'Cloudflare returned an unreadable device list.');
	const seen = new Set();
	return Object.freeze(rows.map(row => {
		if (!row || typeof row.id !== 'string' || !DEVICE_ID.test(row.id) || seen.has(row.id) ||
			typeof row.name !== 'string' || !row.name || row.name.length > 64 ||
			!Number.isSafeInteger(row.createdAt) || !Number.isSafeInteger(row.lastSeen) || typeof row.current !== 'boolean')
			refuse('response', 'Cloudflare returned an unreadable device list.');
		seen.add(row.id);
		return Object.freeze({id: row.id, name: row.name, createdAt: row.createdAt, lastSeen: row.lastSeen, current: row.current});
	}));
}

export async function removeCloudflareDevice(setup, workspaceId, deviceId, options = {}) {
	checkSetupTarget(setup);
	if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) refuse('config', 'Choose a valid device.');
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = options.authorizedFetch === true ? null : tokenFor(options.token, 'cloudflare');
	const response = await http.request(setup.endpoint + '/workspace/devices?' + new URLSearchParams({id: deviceId}), {
		origin: setup.endpoint, exactTarget: true, method: 'DELETE', maxBytes: 8192,
		headers: {...(authorization ? {Authorization: authorization} : {}), 'X-Rapier-Workspace': workspaceId, Accept: 'application/json'},
	});
	checkWorkspaceHeader(response, workspaceId);
	if (![200, 404].includes(response.status)) refuse('provider', 'Cloudflare did not remove the device.');
	return Object.freeze({removed: response.status === 200, id: deviceId});
}
