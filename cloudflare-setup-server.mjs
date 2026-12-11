// SPDX-License-Identifier: AGPL-3.0-only
// Stateless setup for the person's own SQLite-backed Cloudflare Sync Worker.
// The caller supplies one OAuth bearer. Only the fixed Cloudflare API operations below can run.
import {createHTTP, jsonBody, providerError, retryAfter, refuse, tokenFor} from './notes/provider-http.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from './workspace/sync-sqlite-source.mjs';

export const CLOUDFLARE_API_ORIGIN = 'https://api.cloudflare.com';
export const RAPIER_SYNC_SCRIPT = 'rapier-sync';
export const RAPIER_SYNC_WORKER_VERSION = '5';
export const cloudflareR2BucketName = accountId => `rapier-sync-${accountId.slice(0, 16)}`;

function r2ErrorCode(response) {
	try {
		const code = jsonBody(response)?.errors?.[0]?.code;
		return Number.isInteger(code) ? code : null;
	} catch { return null; }
}

const te = new TextEncoder();
const MAX_SETUP_RESPONSE_BYTES = 1024 * 1024;
const ACCOUNT_ID = /^[a-f0-9]{32}$/i;
const SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function multipartScript(metadata, moduleName, moduleSource) {
	const boundary = '----RapierSyncWorker' + crypto.randomUUID().replace(/-/g, '');
	const metaPart = `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n`;
	const codePart = `--${boundary}\r\nContent-Disposition: form-data; name="${moduleName}"; filename="${moduleName}"\r\nContent-Type: application/javascript+module\r\n\r\n${moduleSource}\r\n--${boundary}--\r\n`;
	const a = te.encode(metaPart), b = te.encode(codePart);
	const body = new Uint8Array(a.byteLength + b.byteLength);
	body.set(a, 0);
	body.set(b, a.byteLength);
	return {boundary, body};
}

function createCloudflareAPI(options = {}) {
	const http = createHTTP({fetch: options.fetch, signal: options.signal, wait: options.wait, timeoutMs: options.timeoutMs ?? 30000});
	const authorization = tokenFor(options.token, 'cloudflare');
	if (Object.hasOwn(options, 'apiOrigin') || Object.hasOwn(options, 'authorizedFetch')) refuse('authority', 'Cloudflare setup authority is fixed.');
	const origin = CLOUDFLARE_API_ORIGIN;
	const classify = response => response.status === 429 || response.status >= 500
		? {error: providerError('Cloudflare', response, response.status === 429 ? 'rate' : 'server'), delay: retryAfter(response)} : null;
	async function request(method, path, {headers = {}, body, safe = method === 'GET'} = {}) {
		const response = await http.retry(() => http.request(origin + path, {
			origin,
			method,
			maxBytes: 4 * 1024 * 1024,
			headers: {Authorization: authorization, Accept: 'application/json', ...headers},
			body,
		}), classify, safe);
		if (response.status === 401) throw providerError('Cloudflare', response, 'auth');
		return response;
	}
	return {http, request};
}

function readEnvelope(response, context) {
	const body = jsonBody(response);
	if (!body || body.success !== true) refuse('provider', `Cloudflare refused ${context} (HTTP ${response.status})`);
	return body.result;
}

async function readCloudflareAccounts(api) {
	const accounts = [], seen = new Set();
	let bytes = 256;
	for (let page = 1; page <= 1000; page++) {
		const response = await api.request('GET', `/client/v4/accounts?per_page=50${page === 1 ? '' : '&page=' + page}`);
		if (response.status === 403) refuse('permission', 'Cloudflare did not grant account read access.');
		if (response.status !== 200) throw providerError('Cloudflare', response);
		const body = jsonBody(response), rows = body?.result, info = body?.result_info;
		if (body?.success !== true) refuse('provider', `Cloudflare refused account discovery (HTTP ${response.status})`);
		const size = info?.per_page ?? 50, count = info?.total_count;
		const last = info?.total_pages ?? (count === undefined ? null : Math.ceil(count / size));
		if (!Array.isArray(rows) || !Number.isSafeInteger(size) || size < 1 || size > 50 || rows.length > size ||
			info?.page !== undefined && info.page !== page ||
			count !== undefined && (!Number.isSafeInteger(count) || count < accounts.length + rows.length) ||
			last !== null && (!Number.isSafeInteger(last) || last < 0 || page > Math.max(1, last)))
			refuse('response', 'Cloudflare returned an unreadable account page.');
		for (const row of rows) {
			if (typeof row?.id !== 'string' || !ACCOUNT_ID.test(row.id) || seen.has(row.id.toLowerCase()))
				refuse('response', 'Cloudflare returned an unreadable account list.');
			const id = row.id.toLowerCase(); seen.add(id);
			const account = Object.freeze({id, name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id});
			bytes += te.encode(JSON.stringify(account)).byteLength + 1;
			if (bytes > MAX_SETUP_RESPONSE_BYTES) refuse('too_large', 'Cloudflare returned too much account data.');
			accounts.push(account);
		}
		if (last === null ? rows.length < size : page >= last) {
			if (count !== undefined && accounts.length !== count) refuse('response', 'Cloudflare returned an incomplete account list.');
			return Object.freeze(accounts);
		}
		if (!rows.length) refuse('response', 'Cloudflare returned an incomplete account list.');
	}
	refuse('too_large', 'Cloudflare returned too many account pages.');
}

export async function listCloudflareAccounts(options = {}) {
	return readCloudflareAccounts(createCloudflareAPI(options));
}

function chooseAccount(accounts, requestedId) {
	if (!accounts.length) refuse('permission', 'Cloudflare returned no account for this sign-in.');
	if (requestedId !== null && requestedId !== undefined) {
		if (typeof requestedId !== 'string' || !ACCOUNT_ID.test(requestedId)) refuse('config', 'Choose a valid Cloudflare account.');
		const wanted = requestedId.toLowerCase();
		const match = accounts.find(row => row.id === wanted);
		if (!match) refuse('connection', 'this sign-in names another Cloudflare account. your notes were not sent.');
		return match.id;
	}
	if (accounts.length === 1) return accounts[0].id;
	throw Object.assign(new Error('Choose which Cloudflare account keeps your notes.'), {
		code: 'account_choice_required',
		accounts,
	});
}

const MIN_SQLITE_WORKER_VERSION = 3;
// From this version file bytes live in shard objects (CloudflareSyncShard); an older Worker keeps them in the one 'sync' object.
const SHARDED_WORKER_VERSION = 5;

function ownedWorkerInfo(result, accountId) {
	if (!result || !Array.isArray(result.bindings) || ![3, 4, 5].includes(result.bindings.length)) return null;
	if (result.logpush === true || Array.isArray(result.tail_consumers) && result.tail_consumers.length > 0 ||
		result.observability?.enabled === true || result.observability?.logs?.enabled === true) return null;
	const byName = new Map();
	for (const binding of result.bindings) {
		if (typeof binding?.name !== 'string' || !binding.name || byName.has(binding.name)) return null;
		byName.set(binding.name, binding);
	}
	const files = byName.get('FILES'), account = byName.get('RAPIER_ACCOUNT_ID'), version = byName.get('RAPIER_SYNC_WORKER_VERSION');
	if (!(files?.type === 'durable_object_namespace' && files.class_name === 'CloudflareSyncFiles' &&
		(files.script_name == null || files.script_name === '' || files.script_name === RAPIER_SYNC_SCRIPT) &&
		(files.environment == null || files.environment === '') &&
		(files.dispatch_namespace == null || files.dispatch_namespace === '') &&
		account?.type === 'plain_text' && account.text === accountId &&
		version?.type === 'plain_text' && typeof version.text === 'string' && /^[1-9]\d*$/.test(version.text))) return null;
	const found = Number(version.text);
	const shards = byName.get('SHARDS');
	// A Worker with the person's own R2 bucket bound carries one more binding.
	const r2 = byName.get('R2');
	if (result.bindings.length === 5 && !(r2?.type === 'r2_bucket' && r2.bucket_name === cloudflareR2BucketName(accountId) &&
		(r2.jurisdiction == null || r2.jurisdiction === '' || r2.jurisdiction === 'default'))) return null;
	if (found >= SHARDED_WORKER_VERSION ? result.bindings.length !== (r2 ? 5 : 4) || !(shards?.type === 'durable_object_namespace' &&
		shards.class_name === 'CloudflareSyncShard' && (shards.script_name == null || shards.script_name === '' || shards.script_name === RAPIER_SYNC_SCRIPT) &&
		(shards.environment == null || shards.environment === '') && (shards.dispatch_namespace == null || shards.dispatch_namespace === ''))
		: result.bindings.length !== 3) return null;
	// A Worker another device upgraded is newer than this page: it is current, never refused, downgraded or redeployed.
	return found >= MIN_SQLITE_WORKER_VERSION ? {version: version.text, r2: result.bindings.length === 5} : null;
}

export async function ensureCloudflareSyncWorker(options = {}) {
	const {create = true, accountId: requestedAccountId = null} = options;
	if (typeof create !== 'boolean') refuse('config', 'Cloudflare setup needs a boolean create choice.');
	const api = createCloudflareAPI(options);
	const accounts = await readCloudflareAccounts(api);
	const accountId = chooseAccount(accounts, requestedAccountId);

	// Read ownership and the account subdomain before changing any account resource.
	const scriptBase = `/client/v4/accounts/${accountId}/workers/scripts/${RAPIER_SYNC_SCRIPT}`;
	const settingsResp = await api.request('GET', `${scriptBase}/settings`);
	if (settingsResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers script access.');
	if (![200, 404].includes(settingsResp.status)) throw providerError('Cloudflare Workers', settingsResp);
	const existing = settingsResp.status === 200 ? ownedWorkerInfo(readEnvelope(settingsResp, 'Worker settings'), accountId) : null;
	const existingVersion = existing?.version ?? null;
	if (settingsResp.status === 200 && !existing) refuse('connection', 'the existing rapier-sync Worker is not a recognized Rapier setup. no account resources were changed.');
	const current = existingVersion !== null && Number(existingVersion) >= Number(RAPIER_SYNC_WORKER_VERSION);
	if (!current && !create) refuse('missing_root', 'the connected Cloudflare sync Worker needs setup; reconnect before syncing.');

	const subdomainPath = `/client/v4/accounts/${accountId}/workers/subdomain`;
	let subResp = await api.request('GET', subdomainPath);
	if (subResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers setup access.');
	if (![200, 404].includes(subResp.status)) throw providerError('Cloudflare Workers', subResp);
	let subdomain = subResp.status === 200 ? readEnvelope(subResp, 'Workers subdomain')?.subdomain : null;
	if (subResp.status === 200 && (typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain))) refuse('response', 'Cloudflare returned an unreadable workers.dev subdomain.');
	if (subResp.status === 404 && !create) refuse('missing_root', 'the connected Cloudflare Workers subdomain is missing; reconnect before syncing.');

	// Ensure the account has an active workers.dev subdomain.
	if (subResp.status === 404) {
		for (const candidate of [`rapier-${accountId.slice(0, 12)}`, `rapier-${accountId.slice(0, 20)}`]) {
			subResp = await api.request('PUT', subdomainPath, {
				headers: {'Content-Type': 'application/json'},
				body: JSON.stringify({subdomain: candidate}),
				safe: false,
			});
			if ([200, 201].includes(subResp.status)) {
				subdomain = readEnvelope(subResp, 'Workers subdomain')?.subdomain;
				break;
			}
			if (subResp.status !== 409) break;
		}
	}
	if (subResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers setup access.');
	if (typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) refuse('provider', 'Cloudflare did not confirm a workers.dev subdomain.');
	subdomain = subdomain.toLowerCase();

	// Check or deploy the `rapier-sync` Worker + SQLite Durable Object.
	if (!current) {
		const metadata = {
			main_module: 'sync-sqlite-worker.mjs',
			compatibility_date: '2026-10-13',
			bindings: [
				{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
				{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
				{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
				{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
				// An upgrade keeps the person's R2 bucket bound.
				...(existing?.r2 ? [{type: 'r2_bucket', name: 'R2', bucket_name: cloudflareR2BucketName(accountId)}] : []),
			],
			// A new Worker declares both classes. An owned older Worker already has the first and gains the shards in place.
			// A Worker that already has the shard class (version 5 or later) migrates nothing.
			...(!existingVersion ? {migrations: {new_tag: 'v1', new_sqlite_classes: ['CloudflareSyncFiles', 'CloudflareSyncShard']}}
				: Number(existingVersion) < SHARDED_WORKER_VERSION ? {migrations: {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']}} : {}),
		};
		const {boundary, body} = multipartScript(metadata, 'sync-sqlite-worker.mjs', SYNC_SQLITE_WORKER_SOURCE);
		const deployResp = await api.request('PUT', scriptBase, {
			headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`},
			body,
			safe: false,
		});
		if (deployResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers deploy access.');
		if (deployResp.status !== 200) throw providerError('Cloudflare Workers', deployResp);
		readEnvelope(deployResp, 'Worker deploy');
	}

	// A reconnect only reads: the Worker's own workers.dev address must still be on before it is named (go-live audit 0009).
	if (!create && current) {
		const routeResp = await api.request('GET', `${scriptBase}/subdomain`);
		if (routeResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers script access.');
		if (routeResp.status === 404) refuse('missing_root', 'the connected Cloudflare sync Worker needs setup; reconnect before syncing.');
		if (routeResp.status !== 200) throw providerError('Cloudflare Workers', routeResp);
		if (readEnvelope(routeResp, 'Worker route')?.enabled !== true) refuse('missing_root', 'the connected Cloudflare sync Worker address is off; reconnect before syncing.');
	}
	// Ensure the Worker's workers.dev route is enabled when connecting or updating.
	if (create || !current) {
		const routeResp = await api.request('POST', `${scriptBase}/subdomain`, {
			headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({enabled: true}),
			safe: false,
		});
		if (routeResp.status === 403) refuse('permission', 'Cloudflare did not enable the sync Worker address.');
		if (routeResp.status !== 200) throw providerError('Cloudflare Workers', routeResp);
		if (readEnvelope(routeResp, 'Worker route')?.enabled !== true) refuse('response', 'Cloudflare did not confirm the sync Worker address.');
	}

	return Object.freeze({
		accountId,
		storage: 'sqlite',
		scriptName: RAPIER_SYNC_SCRIPT,
		subdomain,
		endpoint: `https://${RAPIER_SYNC_SCRIPT}.${subdomain}.workers.dev`,
	});
}

// Adds the person's own R2 bucket to their own Worker, in one deploy. Cloudflare's R2 calls need the R2 scope on the sign-in, and
// R2 has to be turned on in the dashboard first, which Cloudflare answers with its own code (10042).
export async function enableCloudflareSyncR2(options = {}) {
	const {accountId: requestedAccountId = null} = options;
	const api = createCloudflareAPI(options);
	const accounts = await readCloudflareAccounts(api);
	const accountId = chooseAccount(accounts, requestedAccountId);
	const scriptBase = `/client/v4/accounts/${accountId}/workers/scripts/${RAPIER_SYNC_SCRIPT}`;
	const settingsResp = await api.request('GET', `${scriptBase}/settings`);
	if (settingsResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers script access.');
	if (settingsResp.status === 404) refuse('missing_root', 'the connected Cloudflare sync Worker needs setup; reconnect before syncing.');
	if (settingsResp.status !== 200) throw providerError('Cloudflare Workers', settingsResp);
	const existing = ownedWorkerInfo(readEnvelope(settingsResp, 'Worker settings'), accountId);
	if (!existing) refuse('connection', 'the existing rapier-sync Worker is not a recognized Rapier setup. no account resources were changed.');
	const subResp = await api.request('GET', `/client/v4/accounts/${accountId}/workers/subdomain`);
	if (subResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers setup access.');
	if (subResp.status === 404) refuse('missing_root', 'the connected Cloudflare Workers subdomain is missing; reconnect before syncing.');
	if (subResp.status !== 200) throw providerError('Cloudflare Workers', subResp);
	let subdomain = readEnvelope(subResp, 'Workers subdomain')?.subdomain;
	if (typeof subdomain !== 'string' || !SUBDOMAIN.test(subdomain)) refuse('response', 'Cloudflare returned an unreadable workers.dev subdomain.');
	subdomain = subdomain.toLowerCase();

	const bucketName = cloudflareR2BucketName(accountId), bucketsBase = `/client/v4/accounts/${accountId}/r2/buckets`;
	const got = await api.request('GET', `${bucketsBase}/${bucketName}`), gotCode = r2ErrorCode(got);
	if (gotCode === 10042) refuse('r2_not_enabled', 'enable r2 in your cloudflare dashboard first.');
	if (got.status === 403) refuse('r2_scope_required', 'sign in with cloudflare to allow r2 setup.');
	if (got.status === 404 || gotCode === 10006) {
		const made = await api.request('POST', bucketsBase, {headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({name: bucketName, storageClass: 'Standard'}), safe: false});
		const madeCode = r2ErrorCode(made);
		if (madeCode === 10042) refuse('r2_not_enabled', 'enable r2 in your cloudflare dashboard first.');
		if (made.status === 403) refuse('r2_scope_required', 'sign in with cloudflare to allow r2 setup.');
		if (made.status !== 409 && madeCode !== 10004) {
			if (![200, 201].includes(made.status)) throw providerError('Cloudflare R2', made);
			readEnvelope(made, 'R2 bucket');
		}
	} else if (got.status !== 200) throw providerError('Cloudflare R2', got);
	else readEnvelope(got, 'R2 bucket');

	if (!existing.r2) {
		const found = Number(existing.version);
		const metadata = {
			main_module: 'sync-sqlite-worker.mjs',
			compatibility_date: '2026-10-13',
			bindings: [
				{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
				{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
				{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
				{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
				{type: 'r2_bucket', name: 'R2', bucket_name: bucketName},
			],
			...(found < SHARDED_WORKER_VERSION ? {migrations: {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']}} : {}),
		};
		const {boundary, body} = multipartScript(metadata, 'sync-sqlite-worker.mjs', SYNC_SQLITE_WORKER_SOURCE);
		const deployResp = await api.request('PUT', scriptBase, {headers: {'Content-Type': `multipart/form-data; boundary=${boundary}`}, body, safe: false});
		if (deployResp.status === 403) refuse('permission', 'Cloudflare did not grant Workers deploy access.');
		if (deployResp.status !== 200) throw providerError('Cloudflare Workers', deployResp);
		readEnvelope(deployResp, 'Worker deploy');
	}
	const routeResp = await api.request('POST', `${scriptBase}/subdomain`, {headers: {'Content-Type': 'application/json'}, body: JSON.stringify({enabled: true}), safe: false});
	if (routeResp.status === 403) refuse('permission', 'Cloudflare did not enable the sync Worker address.');
	if (routeResp.status !== 200) throw providerError('Cloudflare Workers', routeResp);
	if (readEnvelope(routeResp, 'Worker route')?.enabled !== true) refuse('response', 'Cloudflare did not confirm the sync Worker address.');
	return Object.freeze({accountId, storage: 'sqlite', r2: true, bucketName, scriptName: RAPIER_SYNC_SCRIPT, subdomain,
		endpoint: `https://${RAPIER_SYNC_SCRIPT}.${subdomain}.workers.dev`});
}

const SETUP_PATH = '/api/sync/cloudflare';
const MAX_SETUP_BYTES = 1024;
function reply(body, status = 200, headers = {}) {
	return Response.json(body, {status, headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers}});
}
function denied(code, message, status, headers) {
	return reply({error: {code, message}}, status, headers);
}
async function setupBody(request, {allowCreate = true} = {}) {
	if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) refuse('config', 'Cloudflare setup needs JSON.');
	const length = request.headers.get('content-length');
	if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_SETUP_BYTES)) refuse('too_large', 'Cloudflare setup accepts only an account and a create choice.');
	const reader = request.body?.getReader(), chunks = [];
	let size = 0;
	try {
		if (!reader) refuse('config', 'Cloudflare setup needs an object.');
		while (true) {
			const {done, value} = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > MAX_SETUP_BYTES) refuse('too_large', 'Cloudflare setup accepts only an account and a create choice.');
			chunks.push(value);
		}
	} finally {
		if (reader) { try { await reader.cancel(); } catch {} reader.releaseLock(); }
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
	let body;
	try { body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
	catch { refuse('config', 'Cloudflare setup needs readable JSON.'); }
	if (!body || typeof body !== 'object' || Array.isArray(body) ||
		Object.keys(body).some(key => key !== 'accountId' && (!allowCreate || key !== 'create')) ||
		Object.hasOwn(body, 'accountId') && (typeof body.accountId !== 'string' || !ACCOUNT_ID.test(body.accountId)) ||
		Object.hasOwn(body, 'create') && typeof body.create !== 'boolean') refuse('config', 'Cloudflare setup accepts only an account and a create choice.');
	return body;
}

// This endpoint is an operation relay, never a URL, script, cookie, or note relay.
// No bearer survives this request. No upstream error text is returned or logged.
export async function receiveCloudflareSetup(request, env = {}) {
	const url = new URL(request.url);
	if (url.pathname !== SETUP_PATH && !url.pathname.startsWith(SETUP_PATH + '/')) return null;
	const origin = request.headers.get('origin');
	if (origin !== null && origin !== 'https://rapier.website') return denied('origin', 'Cloudflare setup needs the Rapier website.', 403);
	// A browser that names the request's site must name this one, with or without an Origin (go-live audit 0009).
	const site = request.headers.get('sec-fetch-site');
	if (site !== null && site !== 'same-origin' && site !== 'none') return denied('origin', 'Cloudflare setup needs the Rapier website.', 403);
	if (request.headers.has('cookie')) return denied('credentials', 'Cloudflare setup uses a bearer without cookies.', 403);
	const accounts = url.pathname === SETUP_PATH + '/accounts', connect = url.pathname === SETUP_PATH + '/connect';
	const r2 = url.pathname === SETUP_PATH + '/r2';
	if (!accounts && !connect && !r2) return denied('route', 'Unknown Cloudflare setup operation.', 404);
	if (url.search) return denied('config', 'Cloudflare setup does not accept query parameters.', 400);
	const method = accounts ? 'GET' : 'POST';
	if (request.method !== method) return denied('method', 'This Cloudflare setup operation uses ' + method + '.', 405, {Allow: method});
	const bearer = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(request.headers.get('authorization') || '');
	if (!bearer || bearer[1].length > 8192) return denied('auth', 'Sign in with Cloudflare to continue.', 401);
	try {
		const options = {
			...(accounts ? {} : await setupBody(request, {allowCreate: connect})),
			token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: bearer[1]},
			// Workers expose redirects through manual mode. createHTTP rejects the response before reading it.
			fetch: env.__cloudflareFetch || ((input, init) => fetch(input, {...init, redirect: 'manual'})),
			signal: request.signal,
		};
		return reply(accounts ? {accounts: await listCloudflareAccounts(options)}
			: r2 ? await enableCloudflareSyncR2(options) : await ensureCloudflareSyncWorker(options));
	} catch (error) {
		if (error?.code === 'account_choice_required') return reply({error: {code: error.code,
			message: 'Choose which Cloudflare account keeps your notes.', accounts: error.accounts}}, 409);
		const failures = {
			auth: [401, 'Sign in with Cloudflare again.'],
			permission: [403, 'Cloudflare did not grant the access needed for setup.'],
			r2_scope_required: [403, 'sign in with cloudflare to allow r2 setup.'],
			r2_not_enabled: [409, 'enable r2 in your cloudflare dashboard first.'],
			connection: [409, 'The Cloudflare account or existing rapier-sync Worker does not match this setup. Nothing was replaced.'],
			missing_root: [409, 'The Cloudflare sync Worker needs setup before connecting.'],
			config: [400, 'Cloudflare setup accepts only an account and a boolean create choice.'],
			too_large: [413, 'Cloudflare setup exceeded its size limit.'],
			rate: [429, 'Cloudflare is busy. Try connecting again later.'],
			timeout: [504, 'Cloudflare setup timed out. Its outcome is unconfirmed.'],
			cancelled: [503, 'Cloudflare setup stopped. Its outcome is unconfirmed.'],
		};
		const code = Object.hasOwn(failures, error?.code) ? error.code : 'provider';
		const [status, message] = failures[code] || [502, 'Cloudflare did not complete setup. Its outcome is unconfirmed.'];
		return denied(code, message, status);
	}
}
