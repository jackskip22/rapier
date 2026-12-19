// SPDX-License-Identifier: AGPL-3.0-only
import {DurableObject} from 'cloudflare:workers';

const SYNC_WORKER_VERSION = '2';
const SYNC_LIMITS = Object.freeze({
	fileBytes: 16 * 1024 * 1024,
	sourceBytes: 2 * 1024 * 1024,
	totalBytes: 512 * 1024 * 1024,
	files: 4096,
	requestsPerDay: 24000,
	writesPerDay: 8000,
});
const SYNC_REMOVED_LIMITS = Object.freeze({
	days: 30,
	copies: 256,
	bytes: 64 * 1024 * 1024,
});

const SYNC_ORIGIN = 'https://rapier.website';
const SYNC_ALLOWED_HEADERS = new Set(['authorization', 'content-type', 'if-match', 'if-none-match']);
const SYNC_CORS_HEADERS = Object.freeze({
	'Access-Control-Allow-Origin': SYNC_ORIGIN,
	'Access-Control-Allow-Methods': 'GET, HEAD, PUT, DELETE',
	'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, If-None-Match',
	'Access-Control-Expose-Headers': 'ETag, Content-Length',
	'Vary': 'Origin',
});
const AUTH_LEASE_MS = 30_000;
const DAY_MS = 86_400_000;
const REMOVED_PREFIX = '.rapier/removed/';
const removalBytes = id => utf8Encode.encode(`<!-- rapier:removed ${id} -->\n`);
async function removed(object) {
	const id = object?.customMetadata?.rapierRemovalId, checksum = object?.checksums?.sha256;
	if (object?.customMetadata?.rapierRemoved !== '1' || !/^[a-f0-9-]{36}$/.test(id || '') || !checksum) return false;
	const bytes = removalBytes(id);
	return object.size === bytes.byteLength &&
		Array.from(new Uint8Array(checksum), b => b.toString(16).padStart(2, '0')).join('') === await sha256Hex(bytes);
}
const ETAG_HEADER = /^"[^"\r\n\x00-\x1f]{1,200}"$/;
const utf8Fatal = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const utf8Encode = new TextEncoder();

const fail = (code, status = 409) => Object.assign(new Error(code), {code, status});
const json = (value, status = 200, headers = {}) =>
	Response.json(value, {status, headers: {'Cache-Control': 'no-store', ...headers}});

async function sha256Hex(bytes) {
	const digest = await crypto.subtle.digest('SHA-256', bytes instanceof Uint8Array ? bytes : utf8Encode.encode(String(bytes)));
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function withCors(response, cors) {
	if (!cors) return response;
	const headers = new Headers(response.headers);
	for (const [k, v] of Object.entries(SYNC_CORS_HEADERS)) headers.set(k, v);
	return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}

function preflight(request) {
	const url = new URL(request.url);
	if (request.method !== 'OPTIONS' || url.pathname !== '/workspace/files') return null;
	if (request.headers.get('Origin') !== SYNC_ORIGIN) return new Response(null, {status: 403, headers: {Vary: 'Origin'}});
	const method = request.headers.get('Access-Control-Request-Method') || '';
	const requested = (request.headers.get('Access-Control-Request-Headers') || '')
		.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
	if (!['GET', 'HEAD', 'PUT', 'DELETE'].includes(method) || requested.some(h => !SYNC_ALLOWED_HEADERS.has(h))) {
		return new Response(null, {status: 403, headers: {Vary: 'Origin'}});
	}
	return new Response(null, {status: 204, headers: {...SYNC_CORS_HEADERS, 'Access-Control-Max-Age': '600'}});
}

function validSegment(part) {
	return !!part && part !== '.' && part !== '..' && [...part].length <= 255 && !/[\\\x00-\x1f\x7f]/.test(part);
}

function syncPrefix(prefix) {
	if (typeof prefix !== 'string' || !prefix.endsWith('/') || prefix.length > 1024) throw fail('invalid_path', 400);
	const parts = prefix.slice(0, -1).split('/');
	if (!parts.length || parts[0] === '.rapier' || parts.some(part => !validSegment(part))) throw fail('invalid_path', 400);
	return prefix;
}

function syncPath(path) {
	if (typeof path !== 'string' || path.length > 1024 || path.startsWith('/') || path.endsWith('/')) throw fail('invalid_path', 400);
	const parts = path.split('/');
	if (parts.length < 2 || parts[0] === '.rapier' || parts.some(part => !validSegment(part))) throw fail('invalid_path', 400);
	const file = parts.at(-1);
	if (file.startsWith('.') && file !== '.rapier-cards.json' && file !== '.rapier-settings.json') throw fail('invalid_path', 400);
	return {path, file, textFile: /\.(?:md|markdown|json)$/i.test(file), isMediaSubdir: ['attachments', 'audio'].includes(parts.at(-2)) && parts.length >= 3};
}

async function boundedBody(request, limit) {
	const advertised = request.headers.get('Content-Length');
	if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised) > limit)) throw fail('upload_too_large', 413);
	if (!request.body) return new Uint8Array();
	const reader = request.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			if (!(value instanceof Uint8Array) || total + value.byteLength > limit) throw fail('upload_too_large', 413);
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
	return out;
}

async function readObjectBytes(object, maxBytes) {
	if (!object?.body) return new Uint8Array();
	const reader = object.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			if (!(value instanceof Uint8Array) || total + value.byteLength > maxBytes) throw fail('upload_too_large', 413);
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.releaseLock();
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
	return out;
}

const authCache = new Map();

async function verifyAccountBearer(request, env) {
	const accountId = env.RAPIER_ACCOUNT_ID;
	if (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId)) throw fail('worker_misconfigured', 503);
	if (request.headers.has('Cookie')) throw fail('sign_in_required', 401);
	const raw = request.headers.get('Authorization') || '';
	const match = /^Bearer\s+([!-~]{1,16384})$/i.exec(raw.trim());
	if (!match) throw fail('sign_in_required', 401);
	const token = match[1];
	const now = typeof env.__now === 'function' ? env.__now() : Date.now();
	const key = accountId.toLowerCase() + ':' + await sha256Hex(token);
	const cached = authCache.get(key);
	if (cached && cached.expiresAt > now) return;
	for (const [k, v] of authCache) if (v.expiresAt <= now) authCache.delete(k);
	const apiOrigin = env.CLOUDFLARE_API_ORIGIN || 'https://api.cloudflare.com';
	const verifyFetch = env.__verifyFetch || fetch;
	if (!env.BUCKET) throw fail('worker_misconfigured', 503);
	const proofKey = '.rapier/auth/' + crypto.randomUUID();
	const proof = crypto.getRandomValues(new Uint8Array(32));
	let response;
	try {
		response = await verifyFetch(`${apiOrigin}/client/v4/accounts/${encodeURIComponent(accountId)}/r2/buckets/rapier-notes/objects/${proofKey}`, {
			method: 'PUT',
			headers: {'Authorization': `Bearer ${token}`, 'Accept': 'application/json', 'Content-Type': 'application/octet-stream'},
			body: proof,
			redirect: 'manual',
		});
		if (response.status === 401) throw fail('sign_in_required', 401);
		if (response.status === 403 || response.status === 404) throw fail('account_forbidden', 403);
		if (response.status !== 200) throw fail('auth_check_unavailable', 503);
		const body = await response.json();
		if (body?.success !== true) throw fail('auth_check_unavailable', 503);
		const object = await env.BUCKET.get(proofKey);
		if (!object || object.size !== proof.byteLength) {
			await object?.body?.cancel?.();
			throw fail('auth_check_unavailable', 503);
		}
		const received = await readObjectBytes(object, proof.byteLength);
		if (received.length !== proof.length || received.some((byte, i) => byte !== proof[i])) {
			throw fail('auth_check_unavailable', 503);
		}
	} catch (error) {
		throw error.status ? error : fail('auth_check_unavailable', 503);
	} finally {
		try { await env.BUCKET.delete(proofKey); } catch { throw fail('auth_check_unavailable', 503); }
	}
	authCache.set(key, {expiresAt: now + AUTH_LEASE_MS});
}

class CloudflareSyncFilesOwner {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
		this.pending = Promise.resolve();
	}
	get kv() { return this.ctx.storage.kv; }
	get bucket() {
		if (!this.env.BUCKET) throw fail('workspace_storage_configuration', 503);
		return this.env.BUCKET;
	}
	now() { return typeof this.env.__now === 'function' ? this.env.__now() : Date.now(); }
	exclusive(fn) {
		const work = this.pending.then(fn);
		this.pending = work.catch(() => {});
		return work;
	}
	charge({requests = 1, writes = 0} = {}) {
		const day = Math.floor(this.now() / DAY_MS);
		const prev = this.kv.get('usage');
		const usage = prev?.day === day ? {...prev} : {day, requests: 0, writes: 0};
		if (usage.requests + requests > SYNC_LIMITS.requestsPerDay || usage.writes + writes > SYNC_LIMITS.writesPerDay) {
			throw fail('workspace_allowance_reached', 429);
		}
		usage.requests += requests;
		usage.writes += writes;
		this.ctx.storage.transactionSync(() => this.kv.put('usage', usage));
	}
	async initialize() {
		this.bucket;
		if (this.kv.get('initialized')) return;
		let cursor, bytes = 0, files = 0;
		do {
			this.charge({requests: 0, writes: 1});
			const page = await this.bucket.list({limit: 1000, include: ['customMetadata'], ...(cursor ? {cursor} : {})});
			for (const object of page.objects || []) {
				if (object.key.startsWith('.rapier/') || await removed(object)) continue;
				bytes += object.size;
				files += 1;
				if (bytes > SYNC_LIMITS.totalBytes || files > SYNC_LIMITS.files) throw fail('bucket_allowance_reached', 507);
			}
			cursor = page.truncated ? page.cursor : undefined;
		} while (cursor);
		this.ctx.storage.transactionSync(() => {
			this.kv.put('totals', {bytes, files});
			this.kv.put('initialized', true);
		});
	}
	totals() { return this.kv.get('totals') || {bytes: 0, files: 0}; }
	async pruneRemoved(added) {
		const now = this.now();
		const cutoff = now - SYNC_REMOVED_LIMITS.days * DAY_MS;
		const log = [...(this.kv.get('removed') || []), added];
		const expired = [];
		const kept = [];
		for (const item of log) {
			if (item.at < cutoff) expired.push(item);
			else kept.push(item);
		}
		let totalBytes = kept.reduce((sum, item) => sum + item.bytes, 0);
		while (kept.length > SYNC_REMOVED_LIMITS.copies || (kept.length > 1 && totalBytes > SYNC_REMOVED_LIMITS.bytes)) {
			const oldest = kept.shift();
			totalBytes -= oldest.bytes;
			expired.push(oldest);
		}
		for (const old of expired) {
			await this.bucket.delete(old.key).catch(() => {});
		}
		this.ctx.storage.transactionSync(() => this.kv.put('removed', kept));
	}
	fetch(request) {
		return this.exclusive(async () => {
			try {
				const url = new URL(request.url);
				if (url.pathname === '/health' && request.method === 'GET') {
					return json({ok: true, version: SYNC_WORKER_VERSION});
				}
				if (url.pathname !== '/workspace/files') return json({error: 'missing'}, 404);
				this.charge({requests: 1});
				await this.initialize();
				const pathParam = url.searchParams.get('path');
				if (!pathParam) {
					if (request.method !== 'GET') return json({error: 'method'}, 405, {Allow: 'GET'});
					const prefix = syncPrefix(url.searchParams.get('prefix') || 'notes/');
					const cursor = url.searchParams.get('cursor');
					if (cursor && cursor.length > 4096) throw fail('invalid_cursor', 400);
					this.charge({requests: 0, writes: 1});
					const listed = await this.bucket.list({prefix, limit: 1000, include: ['customMetadata'], ...(cursor ? {cursor} : {})});
					const files = [];
					for (const object of listed.objects || []) {
						if (object.key.startsWith(prefix) && !object.key.startsWith('.rapier/') && !await removed(object)) {
							files.push({path: object.key, bytes: object.size, etag: object.etag});
						}
					}
					return json({
						files,
						complete: !listed.truncated,
						...(listed.truncated ? {cursor: listed.cursor} : {}),
						allowance: SYNC_LIMITS,
						used: this.totals(),
					});
				}
				const info = syncPath(pathParam);
				if (request.method === 'GET' || request.method === 'HEAD') {
					const object = await this.bucket[request.method === 'HEAD' ? 'head' : 'get'](info.path);
					if (!object || await removed(object)) {
						await object?.body?.cancel?.();
						return json({error: 'missing'}, 404);
					}
					try {
						const httpEtag = object.httpEtag || `"${object.etag}"`;
						if (request.headers.has('If-Match') && request.headers.get('If-Match') !== httpEtag) {
							throw fail('file_changed', 412);
						}
						const headers = new Headers({
							'ETag': httpEtag,
							'Content-Length': String(object.size),
							'Cache-Control': 'no-store',
							'X-Content-Type-Options': 'nosniff',
							'Content-Disposition': 'attachment',
						});
						object.writeHttpMetadata?.(headers);
						if (!headers.has('Content-Type')) {
							headers.set('Content-Type', info.path.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'application/octet-stream');
						}
						return new Response(request.method === 'HEAD' ? null : object.body, {status: 200, headers});
					} catch (error) {
						await object.body?.cancel?.().catch(() => {});
						throw error;
					}
				}
				if (request.method === 'PUT') {
					const maxBytes = info.textFile && !info.isMediaSubdir ? SYNC_LIMITS.sourceBytes : SYNC_LIMITS.fileBytes;
					const bytes = await boundedBody(request, maxBytes);
					if (info.textFile && !info.isMediaSubdir) {
						try { utf8Fatal.decode(bytes); } catch { throw fail('invalid_utf8', 400); }
					}
					const create = request.headers.get('If-None-Match') === '*';
					const matchHeader = request.headers.get('If-Match');
					if (!create && !ETAG_HEADER.test(matchHeader || '')) return json({error: 'precondition_required'}, 428);
					const current = await this.bucket.head(info.path);
					const active = current && !await removed(current);
					if (create && active) throw fail('file_changed', 412);
					if (!create && (!active || (current.httpEtag || `"${current.etag}"`) !== matchHeader)) {
						throw fail('file_changed', 412);
					}
					const totals = this.totals();
					const nextBytes = totals.bytes - (active ? current.size : 0) + bytes.byteLength;
					const nextFiles = totals.files + (active ? 0 : 1);
					if (nextBytes > SYNC_LIMITS.totalBytes || nextFiles > SYNC_LIMITS.files) {
						throw fail('bucket_allowance_reached', 507);
					}
					this.charge({requests: 0, writes: 1});
					const contentType = info.path.endsWith('.md') ? 'text/markdown; charset=utf-8'
						: info.path.endsWith('.json') ? 'application/json; charset=utf-8'
						: request.headers.get('Content-Type') || 'application/octet-stream';
					const onlyIf = create && !current ? {etagDoesNotMatch: '*'}
						: {etagMatches: create ? current.etag : matchHeader.slice(1, -1)};
					const written = await this.bucket.put(info.path, bytes, {
						onlyIf,
						httpMetadata: {contentType},
					});
					if (!written) throw fail('file_changed', 412);
					this.ctx.storage.transactionSync(() => this.kv.put('totals', {bytes: nextBytes, files: nextFiles}));
					const etag = written.etag;
					return json({path: info.path, bytes: bytes.byteLength, etag}, 200, {ETag: `"${etag}"`});
				}
				if (request.method === 'DELETE') {
					const matchHeader = request.headers.get('If-Match');
					if (!ETAG_HEADER.test(matchHeader || '')) return json({error: 'precondition_required'}, 428);
					const source = await this.bucket.get(info.path);
					if (!source || await removed(source)) {
						await source?.body?.cancel?.();
						return json({error: 'missing'}, 404);
					}
					const currentHttpEtag = source.httpEtag || `"${source.etag}"`;
					if (currentHttpEtag !== matchHeader) {
						await source.body?.cancel?.().catch(() => {});
						throw fail('file_changed', 412);
					}
					const sourceBytes = await readObjectBytes(source, SYNC_LIMITS.fileBytes);
					const sourceHash = await sha256Hex(sourceBytes);
					this.charge({requests: 0, writes: 2});
					const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
					const removalId = crypto.randomUUID();
					const holdKey = `${REMOVED_PREFIX}${stamp}-${removalId}/${info.path}`;
					await this.bucket.put(holdKey, sourceBytes, {
						httpMetadata: {contentType: source.httpMetadata?.contentType || 'application/octet-stream'},
						customMetadata: {rapierOriginalPath: info.path, rapierOriginalSha256: sourceHash},
					});
					const heldObject = await this.bucket.get(holdKey);
					if (!heldObject) {
						await this.bucket.delete(holdKey).catch(() => {});
						throw fail('hold_failed', 503);
					}
					const heldBytes = await readObjectBytes(heldObject, SYNC_LIMITS.fileBytes);
					if (heldBytes.byteLength !== sourceBytes.byteLength || await sha256Hex(heldBytes) !== sourceHash) {
						await this.bucket.delete(holdKey).catch(() => {});
						throw fail('hold_failed', 503);
					}
					await this.pruneRemoved({key: holdKey, path: info.path, bytes: sourceBytes.byteLength, at: this.now()});
					const recheck = await this.bucket.head(info.path);
					if (!recheck || (recheck.httpEtag || `"${recheck.etag}"`) !== currentHttpEtag) {
						throw fail('file_changed', 412);
					}
					const markerBytes = removalBytes(removalId);
					const marker = await this.bucket.put(info.path, markerBytes, {
						onlyIf: {etagMatches: source.etag},
						sha256: await sha256Hex(markerBytes),
						httpMetadata: {contentType: source.httpMetadata?.contentType || 'application/octet-stream'},
						customMetadata: {rapierRemoved: '1', rapierRemovalId: removalId, rapierRemovedCopy: holdKey},
					});
					if (!marker) throw fail('file_changed', 412);
					const totals = this.totals();
					this.ctx.storage.transactionSync(() => this.kv.put('totals', {
						bytes: Math.max(0, totals.bytes - sourceBytes.byteLength),
						files: Math.max(0, totals.files - 1),
					}));
					return new Response(null, {status: 204});
				}
				return json({error: 'method'}, 405, {Allow: 'GET, HEAD, PUT, DELETE'});
			} catch (error) {
				return json({error: error.code || 'workspace_unavailable'}, error.status || 503);
			}
		});
	}
}

export class CloudflareSyncFiles extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.owner = new CloudflareSyncFilesOwner(ctx, env);
	}
	fetch(request) { return this.owner.fetch(request); }
}

export default {
	async fetch(request, env) {
		const pre = preflight(request);
		if (pre) return pre;
		const origin = request.headers.get('Origin');
		const cors = origin === SYNC_ORIGIN;
		if (origin !== null && !cors) return new Response(null, {status: 403, headers: {Vary: 'Origin'}});
		try {
			await verifyAccountBearer(request, env);
		} catch (error) {
			return withCors(json({error: error.code || 'sign_in_required'}, error.status || 401), cors);
		}
		const stub = env.FILES.get(env.FILES.idFromName('sync'));
		const response = await stub.fetch(request);
		return withCors(response, cors);
	},
};
