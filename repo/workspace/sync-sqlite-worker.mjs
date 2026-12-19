// SPDX-License-Identifier: AGPL-3.0-only
import {DurableObject} from 'cloudflare:workers';

const LIMITS = Object.freeze({sourceBytes: 2 * 1024 * 1024, fileBytes: 16 * 1024 * 1024,
	totalBytes: 4 * 1024 * 1024 * 1024, files: 10000});
const REMOVED = Object.freeze({days: 30, copies: 256, bytes: 64 * 1024 * 1024});
const CHUNK_BYTES = 256 * 1024;
const ACCOUNT_BYTES = 5_000_000_000, OVERHEAD = 1.03;
const R2_FREE = Object.freeze({bytes: 10_000_000_000, classA: 1_000_000, classB: 10_000_000});
const R2_GUARD = Object.freeze({bytes: 9_500_000_000, classA: 900_000, classB: 9_000_000});
const r2BucketName = accountId => `rapier-sync-${accountId.slice(0, 16)}`;
const utcMonth = (now = Date.now()) => new Date(now).toISOString().slice(0, 7);
const SHARDS = 32, MAX_CHUNKS = Math.ceil(LIMITS.fileBytes / CHUNK_BYTES);
const CHANGE_ROWS = 16384;
const TRANSFERS = 8, TRANSFER_MS = 60_000, DATABASE_BYTES = 768 * 1024 * 1024;
const REMOVED_PREFIX = '.rapier/removed/';
const RECOVERY_DAYS = 30, COMPOSITE = 'r1.';
const ORIGIN = 'https://rapier.website';
const METHODS = ['GET', 'HEAD', 'PUT', 'DELETE'], DEVICE_METHODS = ['GET', 'POST', 'DELETE'], RECOVERY_METHODS = ['GET', 'POST'];
const ALLOWED_HEADERS = new Set(['authorization', 'content-type', 'if-match', 'if-none-match', 'x-rapier-workspace']);
const CORS = {'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Methods': [...new Set([...METHODS, ...DEVICE_METHODS])].join(', '),
	'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match, If-None-Match, X-Rapier-Workspace',
	'Access-Control-Expose-Headers': 'ETag, Content-Length, X-Rapier-Workspace, X-Rapier-Sequence, Retry-After', Vary: 'Origin'};
const ETAG = /^"[^"\r\n\x00-\x1f]{1,200}"$/;
const encode = new TextEncoder(), decode = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const fail = (code, status = 503, retryAfter = 0) => Object.assign(new Error(code), {code, status, ...(retryAfter ? {retryAfter} : {})});
const json = (value, status = 200, headers = {}) => Response.json(value,
	{status, headers: {'Cache-Control': 'no-store', ...headers}});
const nextUtcDaySeconds = (now = Date.now()) => String(Math.max(1, Math.ceil((Date.UTC(new Date(now).getUTCFullYear(),
	new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1) - now) / 1000)));
const dailyLimit = error => error?.code === 'daily_limit' ||
	/(?:daily|free[\s-]*tier)[\s\S]*limit|limit[\s\S]*(?:daily|free[\s-]*tier)/i.test(String(error?.message || ''));
const failure = error => String(error?.message || '').includes('SQLITE_FULL')
	? json({error: 'workspace_allowance_reached'}, 507)
	: dailyLimit(error) ? json({error: 'daily_allowance_reached'}, 429, {'Retry-After': nextUtcDaySeconds()})
	: json({error: error?.code || 'workspace_unavailable'}, error?.status || 503,
		error?.retryAfter ? {'Retry-After': String(error.retryAfter)} : ['workspace_busy', 'workspace_timeout'].includes(error?.code) ? {'Retry-After': '1'} : {});
const quote = etag => `"${etag}"`;
function shardOf(etag, ordinal) {
	let hash = 2166136261;
	for (const char of `${etag}:${ordinal}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
	return hash % SHARDS;
}
const shardObject = (env, index) => env.SHARDS.getByName('shard-' + index);

function pathParts(value, limit = 1024) {
	if (typeof value !== 'string' || !value.isWellFormed() || encode.encode(value).length > limit ||
		value.split('/').some(part => !part || part === '.' || part === '..' || encode.encode(part).length > 255 || /[. ]$/.test(part) ||
			/[<>:"|?*\\\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(part))) {
		throw fail('invalid_path', 400);
	}
	return value.split('/');
}
function filePath(path) {
	const retained = typeof path === 'string' && path.startsWith(REMOVED_PREFIX), parts = pathParts(path, retained ? 1152 : 1024);
	const hidden = !retained && parts.length >= 4 && parts.at(-3) === '.rapier' && ['history', 'removed'].includes(parts.at(-2));
	const settingsAsset = !hidden && parts.length >= (retained ? 6 : 3) && parts.at(-2) === '.rapier-settings' && /^[a-f0-9]{64}$/.test(parts.at(-1));
	const checkDots = hidden ? parts.slice(0, -3) : parts.slice(retained ? 1 : 0, settingsAsset ? -2 : -1);
	if (parts.length < 2 || (parts[0] === '.rapier' && (!retained || parts.length < 5)) ||
		checkDots.some(part => part.startsWith('.')) ||
		(parts.at(-1).startsWith('.') && (hidden || settingsAsset || (!['.rapier-cards.json', '.rapier-sync'].includes(parts.at(-1)) &&
			!(parts.length === 2 && /^\.rapier-[a-z0-9-]+\.json$/.test(parts.at(-1))))))) throw fail('invalid_path', 400);
	const mediaLeaf = hidden && parts.at(-1).startsWith('media--');
	return {path, retained, hidden, text: !mediaLeaf && !settingsAsset && /\.(?:md|markdown|json)$/i.test(path) && !['attachments', 'audio', '.rapier-settings'].includes(parts.at(-2))};
}
function listPrefix(prefix) {
	if (typeof prefix !== 'string' || !prefix.endsWith('/')) throw fail('invalid_path', 400);
	const parts = pathParts(prefix.slice(0, -1));
	const hidden = parts.length >= 2 && parts.at(-1) === '.rapier' ? parts.slice(0, -1)
		: parts.length >= 3 && parts.at(-2) === '.rapier' && ['history', 'removed'].includes(parts.at(-1)) ? parts.slice(0, -2) : null;
	const settingsDir = !hidden && parts.length >= 2 && parts.at(-1) === '.rapier-settings' ? parts.slice(0, -1) : null;
	if ((parts[0] === '.rapier' && prefix !== REMOVED_PREFIX) || (hidden || settingsDir || parts.slice(prefix === REMOVED_PREFIX ? 1 : 0)).some(part => part.startsWith('.'))) throw fail('invalid_path', 400);
	return prefix;
}
async function boundedBody(input, limit) {
	const length = input.headers.get('Content-Length');
	if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw fail('body_too_large', 413);
	const reader = input.body?.getReader(), chunks = [];
	let total = 0;
	try {
		if (reader) for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			if (!(value instanceof Uint8Array) || total + value.length > limit) throw fail('body_too_large', 413);
			chunks.push(value); total += value.length;
		}
		if (length !== null && total !== Number(length)) throw fail('incomplete_body', 400);
	} catch (error) {
		await reader?.cancel().catch(() => {});
		throw error;
	} finally { reader?.releaseLock(); }
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
	return bytes;
}

const workerVersion = env => typeof env?.RAPIER_SYNC_WORKER_VERSION === 'string' &&
	/^[1-9]\d*$/.test(env.RAPIER_SYNC_WORKER_VERSION) && Number(env.RAPIER_SYNC_WORKER_VERSION) >= 3
	? env.RAPIER_SYNC_WORKER_VERSION : null;

function ownedSettings(settings, accountId, expectedVersion, expectR2 = false, expectEmail = false) {
	const wantedCount = 4 + (expectR2 ? 1 : 0) + (expectEmail ? 1 : 0);
	if (!Array.isArray(settings?.bindings) || settings.bindings.length !== wantedCount) return false;
	if (settings.logpush === true || (Array.isArray(settings.tail_consumers) && settings.tail_consumers.length > 0) ||
		settings.observability?.enabled === true || settings.observability?.logs?.enabled === true) return false;
	const bindings = new Map();
	for (const binding of settings.bindings) {
		if (typeof binding?.name !== 'string' || bindings.has(binding.name)) return false;
		bindings.set(binding.name, binding);
	}
	const files = bindings.get('FILES'), shards = bindings.get('SHARDS'), account = bindings.get('RAPIER_ACCOUNT_ID'), version = bindings.get('RAPIER_SYNC_WORKER_VERSION');
	if (expectR2) {
		const r2 = bindings.get('R2');
		if (!(r2?.type === 'r2_bucket' && r2.bucket_name === r2BucketName(accountId) &&
			(r2.jurisdiction == null || r2.jurisdiction === '' || r2.jurisdiction === 'default'))) return false;
	}
	if (expectEmail) {
		const email = bindings.get('EMAIL');
		if (email?.type !== 'send_email') return false;
	}
	const own = (binding, name) => binding?.type === 'durable_object_namespace' && binding.class_name === name &&
		(binding.script_name == null || binding.script_name === '' || binding.script_name === 'rapier-sync') &&
		(binding.environment == null || binding.environment === '') && (binding.dispatch_namespace == null || binding.dispatch_namespace === '');
	return own(files, 'CloudflareSyncFiles') && own(shards, 'CloudflareSyncShard') &&
		account?.type === 'plain_text' && account.text === accountId && version?.type === 'plain_text' && version.text === expectedVersion;
}

const verified = new Map(), inflight = new Map(), MAX_AUTH_CHECKS = 16;
let limitedUntil = 0, limitStep = 0;
async function authorize(request, env) {
	const account = env.RAPIER_ACCOUNT_ID, version = workerVersion(env), hasR2 = Boolean(env.R2), hasEmail = Boolean(env.EMAIL);
	if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account) || !version) throw fail('worker_misconfigured');
	const token = /^Bearer ([!-~]{1,16384})$/i.exec(request.headers.get('Authorization') || '')?.[1];
	if (!token || request.headers.has('Cookie')) throw fail('sign_in_required', 401);
	const authority = [account, 'rapier-sync', 'rapier-cloudflare-sync', version, hasR2 ? 'owned-enabled-write-r2-v1' : 'owned-enabled-write-v1', env.FILES.idFromName('sync').toString(), token];
	const digest = await crypto.subtle.digest('SHA-256', encode.encode(JSON.stringify(authority)));
	const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
	const now = Date.now();
	for (const [hash, expiry] of verified) if (expiry <= now) verified.delete(hash);
	if (verified.has(key)) return;
	if (limitedUntil > now) throw fail('auth_check_unavailable', 503, Math.ceil((limitedUntil - now) / 1000));
	if (inflight.has(key)) return await inflight.get(key);
	if (inflight.size >= MAX_AUTH_CHECKS) throw fail('workspace_busy', 503);
	const check = (async () => {
		const abort = new AbortController(), timeout = setTimeout(() => abort.abort(), 8000);
		try {
			const api = async (method, suffix) => {
				const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/rapier-sync/${suffix}`, {
					method, headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
					...(method === 'POST' ? {body: '{"enabled":true}'} : {}), redirect: 'manual', signal: abort.signal,
				});
				if (response.status === 429) {
					const named = Number(response.headers.get('Retry-After'));
					limitStep = Math.min(limitStep ? limitStep * 2 : 60, 600);
					const seconds = Number.isFinite(named) && named > 0 ? Math.min(Math.ceil(named), 3600) : limitStep;
					limitedUntil = Date.now() + seconds * 1000;
					await response.body?.cancel();
					throw fail('auth_check_unavailable', 503, seconds);
				}
				if (response.status !== 200) {
					await response.body?.cancel();
					throw fail(response.status === 401 ? 'sign_in_required' : [403, 404].includes(response.status)
						? 'account_forbidden' : 'auth_check_unavailable', response.status === 401 ? 401 : [403, 404].includes(response.status) ? 403 : 503);
				}
				const answer = JSON.parse(decode.decode(await boundedBody(response, 64 * 1024)));
				if (answer?.success !== true) throw fail('auth_check_unavailable');
				return answer.result;
			};
			if (!ownedSettings(await api('GET', 'settings'), account, version, hasR2, hasEmail)) throw fail('worker_not_owned', 403);
			if ((await api('GET', 'subdomain'))?.enabled !== true) throw fail('sync_route_disabled', 403);
			if ((await api('POST', 'subdomain'))?.enabled !== true) throw fail('auth_check_unavailable');
		} catch (error) {
			throw error.status === 401 || error.status === 403 || error.retryAfter ? error : fail('auth_check_unavailable');
		} finally { clearTimeout(timeout); }
		limitStep = 0;
		const doneAt = Date.now();
		while (verified.size >= 64) verified.delete(verified.keys().next().value);
		verified.set(key, doneAt + 30_000);
	})();
	inflight.set(key, check);
	try { await check; } finally { inflight.delete(key); }
}

export class CloudflareSyncShard extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL,
			PRIMARY KEY(etag, ordinal)) WITHOUT ROWID`);
	}
	put(etag, ordinal, body) {
		if (typeof etag !== 'string' || !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= MAX_CHUNKS ||
			!(body instanceof Uint8Array) || body.byteLength > CHUNK_BYTES) throw fail('invalid_chunk', 400);
		if (this.sql.databaseSize + body.byteLength > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);
		this.sql.exec('INSERT OR REPLACE INTO chunks VALUES(?,?,?)', etag, ordinal, body);
	}
	get(etag, ordinal) {
		const row = this.sql.exec('SELECT body FROM chunks WHERE etag=? AND ordinal=?', etag, ordinal).toArray()[0];
		return row ? row.body : null;
	}
	drop(etag) { this.sql.exec('DELETE FROM chunks WHERE etag=?', etag); }
	bookmarkAt(at) {
		const storage = this.ctx.storage;
		if (typeof storage?.getBookmarkForTime !== 'function' || typeof storage?.getCurrentBookmark !== 'function') throw fail('recovery_unavailable', 501);
		return at === null ? storage.getCurrentBookmark() : storage.getBookmarkForTime(at);
	}
	restoreTo(target) {
		if (typeof target !== 'string' || !/^[!-~]{1,256}$/.test(target) || typeof this.ctx.storage?.onNextSessionRestoreBookmark !== 'function') throw fail('recovery_unavailable', 501);
		return this.ctx.storage.onNextSessionRestoreBookmark(target);
	}
	restartSoon() {
		if (typeof this.ctx.abort !== 'function') return;
		this.ctx.waitUntil(new Promise(resolve => setTimeout(() => { try { this.ctx.abort(); } finally { resolve(); } }, 0)));
	}
}

const DEVICE_KEY = /^rpk_[A-Za-z0-9_-]{43}$/, DEVICE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/, MAX_DEVICES = 128;
const INTERNAL_AUTH_MODE = 'X-Rapier-Auth-Mode', INTERNAL_DEVICE_AUTH = 'X-Rapier-Device-Auth';
const isDeviceToken = token => typeof token === 'string' && DEVICE_KEY.test(token);
function bearerToken(request) {
	const token = /^Bearer ([!-~]{1,16384})$/i.exec(request.headers.get('Authorization') || '')?.[1];
	if (!token || request.headers.has('Cookie')) throw fail('sign_in_required', 401);
	return token;
}
async function sha256Hex(text) {
	const digest = await crypto.subtle.digest('SHA-256', encode.encode(text));
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
function base64Url(bytes) {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function cleanDeviceName(raw) {
	if (raw === undefined || raw === null) return 'device';
	if (typeof raw !== 'string' || !raw.isWellFormed()) throw fail('invalid_device', 400);
	const cleaned = raw.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 64);
	return cleaned || 'device';
}
async function authenticateRequest(request, env) {
	const token = bearerToken(request);
	if (isDeviceToken(token)) {
		const account = env.RAPIER_ACCOUNT_ID, version = workerVersion(env);
		if (typeof account !== 'string' || !/^[a-f0-9]{32}$/.test(account) || !version) throw fail('worker_misconfigured');
		return {kind: 'device', token};
	}
	await authorize(request, env);
	return {kind: 'oauth'};
}
function forwardAuthorized(request, env, auth) {
	const headers = new Headers(request.headers);
	headers.delete('Authorization');
	headers.delete(INTERNAL_AUTH_MODE);
	headers.delete(INTERNAL_DEVICE_AUTH);
	headers.set(INTERNAL_AUTH_MODE, auth.kind);
	if (auth.kind === 'device') headers.set(INTERNAL_DEVICE_AUTH, auth.token);
	return env.FILES.getByName('sync').fetch(new Request(request, {headers}));
}

export class CloudflareSyncFiles extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.transfers = 0;
		this.uploads = new Set();
		this.pins = new Map();
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS files(path TEXT PRIMARY KEY, etag TEXT UNIQUE NOT NULL,
				bytes INTEGER NOT NULL, type TEXT NOT NULL, removed_at INTEGER, sharded INTEGER NOT NULL DEFAULT 0);
			CREATE INDEX IF NOT EXISTS files_removed ON files(removed_at,path);
			CREATE TABLE IF NOT EXISTS chunks(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, body BLOB NOT NULL,
				PRIMARY KEY(etag, ordinal)) WITHOUT ROWID;
			CREATE TABLE IF NOT EXISTS uploads(etag TEXT PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS parts(etag TEXT NOT NULL, ordinal INTEGER NOT NULL, location TEXT NOT NULL, bytes INTEGER NOT NULL,
				PRIMARY KEY(etag, ordinal)) WITHOUT ROWID;
			CREATE TABLE IF NOT EXISTS drops(etag TEXT PRIMARY KEY);
			CREATE TABLE IF NOT EXISTS r2_holds(etag TEXT PRIMARY KEY, after INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS r2_state(id INTEGER PRIMARY KEY CHECK(id=1), month TEXT NOT NULL, class_a INTEGER NOT NULL,
				class_b INTEGER NOT NULL, stored INTEGER NOT NULL, live INTEGER NOT NULL, trash INTEGER NOT NULL);
			INSERT OR IGNORE INTO r2_state(id,month,class_a,class_b,stored,live,trash) VALUES(1,'',0,0,0,0,0);
			CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY, path TEXT NOT NULL, bytes INTEGER, etag TEXT);
			CREATE TABLE IF NOT EXISTS totals(id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL,
				files INTEGER NOT NULL, trash_bytes INTEGER NOT NULL, trash_files INTEGER NOT NULL, revision INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS workspace_identity(id INTEGER PRIMARY KEY CHECK(id=1), uuid TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, key_hash TEXT UNIQUE NOT NULL,
				name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
			CREATE TABLE IF NOT EXISTS signature_links(id TEXT PRIMARY KEY, sender_hash TEXT NOT NULL,
				doc_etag TEXT NOT NULL, doc_bytes INTEGER NOT NULL, sig_etag TEXT, sig_bytes INTEGER,
				expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, signed_at INTEGER,
				notify_email TEXT, email_from TEXT, email_status TEXT);
			INSERT OR IGNORE INTO totals VALUES(1,0,0,0,0,0);
		`);
		try { this.sql.exec('ALTER TABLE r2_state ADD COLUMN guard_on INTEGER NOT NULL DEFAULT 1'); }
		catch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; }
		try { this.sql.exec('ALTER TABLE files ADD COLUMN sharded INTEGER NOT NULL DEFAULT 0'); }
		catch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; }
		this.sql.exec('INSERT OR IGNORE INTO workspace_identity VALUES(1,?)', crypto.randomUUID());
		this.sweepUploads();
		this.ctx.waitUntil(this.settleDrops());
	}
	workspaceId() { return this.sql.exec('SELECT uuid FROM workspace_identity WHERE id=1').one().uuid; }
	state() { return this.sql.exec('SELECT bytes,files,trash_bytes,trash_files,revision FROM totals WHERE id=1').one(); }
	lookup(path) { return this.sql.exec('SELECT * FROM files WHERE path=?', path).toArray()[0]; }
	admit() {
		if (this.transfers >= TRANSFERS) throw fail('workspace_busy');
		this.transfers++;
		const abort = new AbortController(), timer = setTimeout(() => abort.abort(fail('workspace_timeout')), TRANSFER_MS);
		let released = false;
		return {signal: abort.signal, release: () => {
			if (!released) { released = true; clearTimeout(timer); this.transfers--; }
		}};
	}
	unpinned(etag) { if (this.pins.has(etag)) throw fail('workspace_busy'); }
	dropUpload(etag) {
		this.sql.exec('DELETE FROM chunks WHERE etag=?', etag);
		this.sql.exec('DELETE FROM uploads WHERE etag=?', etag);
		this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', etag);
	}
	retire(file) {
		if (file.sharded) {
			this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', file.etag);
			if (this.env.R2 && this.r2Bytes(file.etag) > 0) this.sql.exec('INSERT OR IGNORE INTO r2_holds VALUES(?,?)', file.etag, Date.now() + RECOVERY_DAYS * 86_400_000);
		} else this.sql.exec('DELETE FROM chunks WHERE etag=?', file.etag);
	}
	place(location) {
		const match = /^shard:(\d+)$/.exec(location);
		if (!match || Number(match[1]) >= SHARDS) throw fail('workspace_unavailable', 503);
		return shardObject(this.env, Number(match[1]));
	}
	r2Month(now = Date.now()) {
		const month = utcMonth(now), row = this.sql.exec('SELECT month,class_a,class_b,stored,live,trash,guard_on FROM r2_state WHERE id=1').one();
		if (row.month === month) return row;
		this.sql.exec('UPDATE r2_state SET month=?,class_a=0,class_b=0 WHERE id=1', month);
		return {...row, month, class_a: 0, class_b: 0};
	}
	r2Key(etag, ordinal) { return `chunks/${etag}/${ordinal}`; }
	r2Bytes(etag) { return this.sql.exec("SELECT coalesce(sum(bytes),0) AS n FROM parts WHERE etag=? AND location='r2'", etag).one().n; }
	settleDrops() {
		if (this.settling) return this.settling;
		const run = (async () => {
			try {
				for (const {etag} of this.sql.exec('SELECT etag FROM drops LIMIT 16').toArray()) {
					if (this.pins.has(etag)) continue;
					const rows = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=?', etag).toArray();
					const where = new Set(rows.map(row => row.location).filter(location => location !== 'r2'));
					await Promise.all([...where].map(location => this.place(location).drop(etag)));
					if (this.pins.has(etag)) continue;
					const held = this.sql.exec('SELECT 1 AS held FROM r2_holds WHERE etag=?', etag).toArray().length > 0;
					this.ctx.storage.transactionSync(() => {
						this.sql.exec("DELETE FROM parts WHERE etag=? AND location != 'r2'", etag);
						if (!held) return;
						this.sql.exec('DELETE FROM drops WHERE etag=?', etag);
					});
					if (!held) await this.dropR2Objects(etag);
				}
				await this.settleHolds();
			} catch {   }
		})();
		this.settling = run.finally(() => { this.settling = null; });
		return this.settling;
	}
	async dropR2Objects(etag) {
		const objects = this.sql.exec("SELECT ordinal,bytes FROM parts WHERE etag=? AND location='r2'", etag).toArray();
		if (objects.length) {
			if (!this.env.R2) throw fail('workspace_unavailable', 503);
			await this.env.R2.delete(objects.map(row => this.r2Key(etag, row.ordinal)));
		}
		this.ctx.storage.transactionSync(() => {
			this.sql.exec('DELETE FROM parts WHERE etag=?', etag);
			this.sql.exec('DELETE FROM drops WHERE etag=?', etag);
			this.sql.exec('DELETE FROM r2_holds WHERE etag=?', etag);
			const freed = objects.reduce((sum, row) => sum + row.bytes, 0);
			if (freed) this.sql.exec('UPDATE r2_state SET stored=max(0,stored-?) WHERE id=1', freed);
		});
	}
	async settleHolds() {
		for (const {etag} of this.sql.exec('SELECT etag FROM r2_holds WHERE after<=? LIMIT 16', Date.now()).toArray()) await this.dropR2Objects(etag);
	}
	async stage(etag, ordinal, value, doRoom = true) {
		if (!doRoom) {
			if (!this.env.R2) throw fail('workspace_allowance_reached', 507);
			this.ctx.storage.transactionSync(() => {
				const guard = this.r2Month();
				if (guard.guard_on && (guard.stored + value.byteLength > R2_GUARD.bytes || guard.class_a + 1 > R2_GUARD.classA)) throw fail('r2_free_limit_reached', 507);
				this.sql.exec('UPDATE r2_state SET class_a=class_a+1,stored=stored+? WHERE id=1', value.byteLength);
				this.sql.exec("INSERT INTO parts VALUES(?,?,'r2',?)", etag, ordinal, value.byteLength);
			});
			await this.ctx.storage.sync();
			try { await this.env.R2.put(this.r2Key(etag, ordinal), value); } catch { throw fail('workspace_unavailable', 503); }
			return 'r2';
		}
		const location = 'shard:' + shardOf(etag, ordinal);
		this.sql.exec('INSERT INTO parts VALUES(?,?,?,?)', etag, ordinal, location, value.byteLength);
		try { await this.place(location).put(etag, ordinal, value); }
		catch (error) {
			throw /workspace_allowance_reached/.test(String(error?.message)) ? fail('workspace_allowance_reached', 507) : fail('workspace_unavailable', 503);
		}
		return 'shard';
	}
	async fetchChunk(location, etag, ordinal) {
		let body;
		try {
			if (location === 'r2') body = await (await this.env.R2.get(this.r2Key(etag, ordinal)))?.arrayBuffer();
			else body = await this.place(location).get(etag, ordinal);
		} catch { throw fail('workspace_unavailable', 503); }
		if (!(body instanceof ArrayBuffer)) throw fail('incomplete_file');
		return body;
	}
	async configureStorage(request) {
		let body;
		try { body = JSON.parse(decode.decode(await boundedBody(request, 1024))); }
		catch (error) { throw error?.status === 413 ? error : fail('invalid_body', 400); }
		if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.guardOn !== 'boolean') throw fail('invalid_body', 400);
		this.ctx.storage.transactionSync(() => { this.r2Month(); this.sql.exec('UPDATE r2_state SET guard_on=? WHERE id=1', body.guardOn ? 1 : 0); });
		await this.ctx.storage.sync();
		return json(this.storageStatus());
	}
	storageStatus() {
		const state = this.state(), guard = this.ctx.storage.transactionSync(() => this.r2Month());
		return {doUsedBytes: Math.max(0, state.bytes + state.trash_bytes - guard.live - guard.trash), doLimitBytes: LIMITS.totalBytes, files: state.files,
			r2Enabled: Boolean(this.env.R2), r2GuardOn: guard.guard_on === 1, r2FreeBytes: R2_FREE.bytes, r2GuardBytes: R2_GUARD.bytes, r2UsedBytes: guard.stored,
			r2Month: guard.month, r2ClassA: guard.class_a, r2GuardClassA: R2_GUARD.classA, r2FreeClassA: R2_FREE.classA,
			r2ClassB: guard.class_b, r2GuardClassB: R2_GUARD.classB, r2FreeClassB: R2_FREE.classB};
	}
	sweepUploads() {
		this.ctx.storage.transactionSync(() => {
			for (const {etag} of this.sql.exec('SELECT etag FROM uploads').toArray()) {
				if (!this.uploads.has(etag)) this.dropUpload(etag);
			}
		});
	}
	change(path, bytes, etag, seq) {
		this.sql.exec('INSERT INTO changes VALUES(?,?,?,?)', seq, path, bytes, etag);
		this.sql.exec('DELETE FROM changes WHERE seq<=?', seq - CHANGE_ROWS);
	}
	changes(url, prefix, state) {
		const value = url.searchParams.get('since'), since = Number(value);
		if (prefix === REMOVED_PREFIX || !/^(0|[1-9]\d*)$/.test(value || '') ||
			!Number.isSafeInteger(since) || since > state.revision) throw fail('invalid_sequence', 400);
		let after = since;
		if (url.searchParams.has('cursor')) {
			let cursor;
			try { cursor = JSON.parse(url.searchParams.get('cursor')); } catch { throw fail('invalid_cursor', 400); }
			if (!Array.isArray(cursor) || cursor.length !== 5 || cursor[0] !== 'changes' || cursor[1] !== prefix ||
				cursor[2] !== since || !Number.isSafeInteger(cursor[3]) || cursor[3] <= since ||
				!Number.isSafeInteger(cursor[4]) || cursor[3] > cursor[4]) throw fail('invalid_cursor', 400);
			if (cursor[4] !== state.revision) throw fail('workspace_changed', 409);
			after = cursor[3];
		}
		const headers = {'Cache-Control': 'no-store', 'X-Rapier-Sequence': String(state.revision)};
		if (since === state.revision) return new Response(null, {status: 204, headers});
		const oldest = this.sql.exec('SELECT seq FROM changes ORDER BY seq LIMIT 1').toArray()[0];
		if (since < (oldest ? oldest.seq - 1 : state.revision)) throw fail('sequence_expired', 410);
		const rows = this.sql.exec('SELECT seq,path,bytes,etag FROM changes WHERE seq>? AND path>=? AND path<? ORDER BY seq LIMIT 1001',
			after, prefix, prefix.slice(0, -1) + '0').toArray();
		if (!rows.length) return new Response(null, {status: 204, headers});
		const complete = rows.length <= 1000;
		if (!complete) rows.pop();
		const files = rows.map(({path, bytes, etag}) => etag === null ? {path, deleted: true} : {path, bytes, etag});
		return json({files, complete, seq: state.revision,
			...(!complete ? {cursor: JSON.stringify(['changes', prefix, since, rows.at(-1).seq, state.revision])} : {})}, 200, headers);
	}
	list(url) {
		this.ctx.waitUntil(this.settleDrops());
		const prefix = listPrefix(url.searchParams.get('prefix') || 'notes/'), state = this.state();
		if (url.searchParams.has('since')) return this.changes(url, prefix, state);
		let after = '';
		if (url.searchParams.has('cursor')) {
			let cursor;
			try { cursor = JSON.parse(url.searchParams.get('cursor')); } catch { throw fail('invalid_cursor', 400); }
			if (!Array.isArray(cursor) || cursor.length !== 3 || cursor[0] !== prefix ||
				typeof cursor[1] !== 'string' || !cursor[1].startsWith(prefix) || !Number.isSafeInteger(cursor[2])) throw fail('invalid_cursor', 400);
			filePath(cursor[1]);
			if (cursor[2] !== state.revision) throw fail('workspace_changed', 409);
			after = cursor[1];
		}
		const files = this.sql.exec('SELECT path,bytes,etag FROM files WHERE path>=? AND path<? AND path>? ORDER BY path LIMIT 1001',
			prefix, prefix.slice(0, -1) + '0', after).toArray();
		const complete = files.length <= 1000;
		if (!complete) files.pop();
		return json({files, complete, seq: state.revision, ...(!complete ? {cursor: JSON.stringify([prefix, files.at(-1).path, state.revision])} : {}),
			allowance: LIMITS, used: {bytes: state.bytes, files: state.files}, removed: REMOVED}, 200, {'X-Rapier-Sequence': String(state.revision)});
	}
	read(request, info) {
		const row = this.lookup(info.path);
		if (!row) return json({error: 'missing'}, 404);
		if (request.headers.has('If-Match') && request.headers.get('If-Match') !== quote(row.etag)) throw fail('file_changed', 412);
		const headers = {'ETag': quote(row.etag), 'Content-Length': String(row.bytes), 'Content-Type': row.type,
			'Cache-Control': 'no-store', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff'};
		if (request.method === 'HEAD') return new Response(null, {headers});
		const transfer = this.admit();
		this.pins.set(row.etag, (this.pins.get(row.etag) || 0) + 1);
		let released = false, ordinal = 0, size = 0;
		const release = () => {
			if (released) return;
			released = true;
			const count = this.pins.get(row.etag) - 1;
			if (count) this.pins.set(row.etag, count); else { this.pins.delete(row.etag); this.ctx.waitUntil(this.settleDrops()); }
			transfer.release();
		};
		try {
			let parts = null;
			if (row.sharded) {
				parts = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=? ORDER BY ordinal', row.etag).toArray();
				const count = Math.ceil(row.bytes / CHUNK_BYTES);
				if (parts.length !== count || parts.some((part, index) => part.ordinal !== index || part.bytes > CHUNK_BYTES) ||
					parts.reduce((sum, part) => sum + part.bytes, 0) !== row.bytes) throw fail('incomplete_file');
				const reads = parts.filter(part => part.location === 'r2').length;
				if (reads) {
					if (!this.env.R2) throw fail('workspace_unavailable', 503);
					this.ctx.storage.transactionSync(() => {
						const guard = this.r2Month();
						if (guard.guard_on && guard.class_b + reads > R2_GUARD.classB) throw fail('r2_free_limit_reached', 507);
						this.sql.exec('UPDATE r2_state SET class_b=class_b+? WHERE id=1', reads);
					});
				}
			} else {
				const shape = this.sql.exec('SELECT count(*) AS n,coalesce(sum(length(body)),0) AS bytes,coalesce(max(length(body)),0) AS largest,min(ordinal) AS first,max(ordinal) AS last FROM chunks WHERE etag=?', row.etag).one();
				const count = Math.ceil(row.bytes / CHUNK_BYTES);
				if (shape.n !== count || shape.bytes !== row.bytes || shape.largest > CHUNK_BYTES || (count && (shape.first !== 0 || shape.last !== count - 1))) throw fail('incomplete_file');
			}
			const fixed = new FixedLengthStream(row.bytes), writer = fixed.writable.getWriter();
			writer.closed.catch(() => {});
			const stop = () => {
				writer.abort(transfer.signal.reason).catch(() => {});
				release();
			};
			transfer.signal.addEventListener('abort', stop, {once: true});
			this.ctx.waitUntil((async () => {
				try {
					while (size < row.bytes) {
						transfer.signal.throwIfAborted();
						const chunk = row.sharded ? await this.fetchChunk(parts[ordinal].location, row.etag, ordinal++)
							: this.sql.exec('SELECT body FROM chunks WHERE etag=? AND ordinal=?', row.etag, ordinal++).one().body;
						if (!(chunk instanceof ArrayBuffer) || chunk.byteLength !== Math.min(CHUNK_BYTES, row.bytes - size)) throw fail('incomplete_file');
						size += chunk.byteLength;
						await writer.write(new Uint8Array(chunk));
					}
					transfer.signal.throwIfAborted();
					await writer.close();
				} catch (error) { writer.abort(error).catch(() => {}); }
				finally { transfer.signal.removeEventListener('abort', stop); writer.releaseLock(); release(); }
			})());
			return new Response(fixed.readable, {headers});
		} catch (error) { release(); throw error; }
	}
	async put(request, info) {
		const create = request.headers.get('If-None-Match') === '*', match = request.headers.get('If-Match');
		if ((create && match !== null) || (!create && (!ETAG.test(match || '') || request.headers.has('If-None-Match')))) throw fail('precondition_required', 428);
		const limit = info.text ? LIMITS.sourceBytes : LIMITS.fileBytes, length = request.headers.get('Content-Length');
		if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) throw fail('body_too_large', 413);
		const initial = this.lookup(info.path);
		if (create ? !!initial : !initial || quote(initial.etag) !== match) throw fail('file_changed', 412);
		if (initial && !initial.sharded) this.unpinned(initial.etag);
		const priorState = this.state(), maxRoom = LIMITS.totalBytes - priorState.bytes + (initial?.bytes || 0);
		if ((!initial && priorState.files >= LIMITS.files) || (length !== null && Number(length) > maxRoom)) throw fail('workspace_allowance_reached', 507);
		const transfer = this.admit();
		const etag = crypto.randomUUID(), type = info.text && /\.(md|markdown)$/i.test(info.path) ? 'text/markdown; charset=utf-8'
			: info.text && /\.json$/i.test(info.path) ? 'application/json; charset=utf-8' : 'application/octet-stream';
		let reader, total = 0, ordinal = 0, published = false, r2Staged = 0;
		const text = info.text ? new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}) : null;
		try {
			this.sweepUploads();
			this.uploads.add(etag);
			this.sql.exec('INSERT INTO uploads VALUES(?)', etag);
			reader = request.body?.getReader({mode: 'byob'});
			transfer.signal.addEventListener('abort', () => { reader?.cancel().catch(() => {}); }, {once: true});
			if (reader) for (;;) {
				const {done, value} = await reader.readAtLeast(CHUNK_BYTES, new Uint8Array(CHUNK_BYTES));
				transfer.signal.throwIfAborted();
				if (value?.byteLength) {
					if (total + value.byteLength > limit) throw fail('body_too_large', 413);
					if (text) try { text.decode(value, {stream: true}); } catch { throw fail('invalid_utf8', 400); }
					const live = this.state(), r2 = this.r2Month();
					if (!initial && live.files >= LIMITS.files) throw fail('workspace_allowance_reached', 507);
					const here = live.bytes - r2.live - (initial ? initial.bytes - this.r2Bytes(initial.etag) : 0) + (total - r2Staged) + value.byteLength;
					const doRoom = here <= LIMITS.totalBytes &&
						this.sql.databaseSize + Math.ceil((live.bytes + live.trash_bytes - r2.live - r2.trash + (total - r2Staged) + value.byteLength) * OVERHEAD) <= ACCOUNT_BYTES;
					if ((await this.stage(etag, ordinal++, value, doRoom)) === 'r2') r2Staged += value.byteLength;
					total += value.byteLength;
					await this.ctx.storage.sync();
				}
				if (done) break;
			}
			transfer.signal.throwIfAborted();
			if (length !== null && total !== Number(length)) throw fail('incomplete_body', 400);
			if (text) try { text.decode(); } catch { throw fail('invalid_utf8', 400); }
			this.ctx.storage.transactionSync(() => {
				const current = this.lookup(info.path), state = this.state();
				if (create ? !!current : !current || quote(current.etag) !== match) throw fail('file_changed', 412);
				if (current && !current.sharded) this.unpinned(current.etag);
				const nextBytes = state.bytes - (current?.bytes || 0) + total, nextFiles = state.files + (current ? 0 : 1);
				const guard = this.r2Month(), freed = current?.sharded ? this.r2Bytes(current.etag) : 0, nextR2Live = guard.live - freed + r2Staged;
				if (nextBytes - nextR2Live > LIMITS.totalBytes || nextFiles > LIMITS.files) throw fail('workspace_allowance_reached', 507);
				this.sql.exec('UPDATE r2_state SET live=? WHERE id=1', nextR2Live);
				if (current) this.retire(current);
				this.sql.exec('INSERT INTO files(path,etag,bytes,type,sharded) VALUES(?,?,?,?,1) ON CONFLICT(path) DO UPDATE SET etag=excluded.etag,bytes=excluded.bytes,type=excluded.type,sharded=1',
					info.path, etag, total, type);
				this.sql.exec('UPDATE totals SET bytes=?,files=?,revision=revision+1 WHERE id=1', nextBytes, nextFiles);
				this.change(info.path, total, etag, state.revision + 1);
				this.sql.exec('DELETE FROM uploads WHERE etag=?', etag);
				if (this.sql.databaseSize > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);
			});
			published = true;
			await this.ctx.storage.sync();
			this.ctx.waitUntil(this.settleDrops());
			return json({path: info.path, bytes: total, etag}, 200, {ETag: quote(etag)});
		} catch (error) {
			throw !published && transfer.signal.aborted ? transfer.signal.reason : error;
		} finally {
			if (!published) {
				await reader?.cancel().catch(() => {});
				try {
					this.ctx.storage.transactionSync(() => this.dropUpload(etag));
					await this.ctx.storage.sync();
					this.ctx.waitUntil(this.settleDrops());
				} catch {   }
			}
			reader?.releaseLock();
			this.uploads.delete(etag);
			transfer.release();
		}
	}
	async remove(request, info) {
		const match = request.headers.get('If-Match');
		if (!ETAG.test(match || '') || request.headers.has('If-None-Match')) throw fail('precondition_required', 428);
		const now = Date.now(), retainedPath = info.hidden ? null : `${REMOVED_PREFIX}${new Date(now).toISOString().replace(/[:.]/g, '-')}-${crypto.randomUUID()}/${info.path}`;
		const removed = this.ctx.storage.transactionSync(() => {
			const current = this.lookup(info.path);
			if (!current) return false;
			if (quote(current.etag) !== match) throw fail('file_changed', 412);
			if (!current.sharded) this.unpinned(current.etag);
			if (info.hidden) {
				const state = this.state(), r2 = current.sharded ? this.r2Bytes(current.etag) : 0;
				this.retire(current);
				this.sql.exec('DELETE FROM files WHERE path=?', info.path);
				this.sql.exec('UPDATE totals SET bytes=bytes-?,files=files-1,revision=revision+1 WHERE id=1', current.bytes);
				if (r2) this.sql.exec('UPDATE r2_state SET live=max(0,live-?) WHERE id=1', r2);
				this.change(info.path, null, null, state.revision + 1);
				return true;
			}
			this.sql.exec('UPDATE files SET path=?,removed_at=? WHERE path=?', retainedPath, now, info.path);
			const state = this.state(), moved = current.sharded ? this.r2Bytes(current.etag) : 0;
			let r2Live = this.r2Month().live - moved, r2Trash = this.r2Month().trash + moved;
			let trashBytes = state.trash_bytes + current.bytes, trashFiles = state.trash_files + 1;
			for (const old of this.sql.exec('SELECT path,etag,bytes,removed_at,sharded FROM files WHERE removed_at IS NOT NULL ORDER BY removed_at,path').toArray()) {
				if (old.removed_at >= now - REMOVED.days * 86_400_000 && trashBytes <= REMOVED.bytes && trashFiles <= REMOVED.copies) break;
				if (!old.sharded) this.unpinned(old.etag);
				if (old.sharded) r2Trash -= this.r2Bytes(old.etag);
				this.retire(old);
				this.sql.exec('DELETE FROM files WHERE path=?', old.path);
				trashBytes -= old.bytes; trashFiles--;
			}
			this.sql.exec('UPDATE totals SET bytes=bytes-?,files=files-1,trash_bytes=?,trash_files=?,revision=revision+1 WHERE id=1',
				current.bytes, trashBytes, trashFiles);
			this.sql.exec('UPDATE r2_state SET live=?,trash=? WHERE id=1', Math.max(0, r2Live), Math.max(0, r2Trash));
			this.change(info.path, null, null, state.revision + 1);
			return true;
		});
		await this.ctx.storage.sync();
		this.ctx.waitUntil(this.settleDrops());
		return removed ? new Response(null, {status: 204}) : json({error: 'missing'}, 404);
	}
	async verifyDevice(request) {
		if (request.headers.get(INTERNAL_AUTH_MODE) !== 'device') return null;
		const token = request.headers.get(INTERNAL_DEVICE_AUTH) || '';
		if (!isDeviceToken(token)) throw fail('sign_in_required', 401);
		const hash = await sha256Hex(token);
		const row = this.sql.exec('SELECT id,name,last_seen FROM devices WHERE key_hash=?', hash).toArray()[0];
		if (!row) throw fail('sign_in_required', 401);
		const now = Date.now();
		if (now - row.last_seen >= 1000) {
			this.sql.exec('UPDATE devices SET last_seen=? WHERE id=?', now, row.id);
			await this.ctx.storage.sync();
		}
		return {id: row.id, name: row.name};
	}
	async mintDevice(request) {
		if (request.headers.get(INTERNAL_AUTH_MODE) !== 'oauth') throw fail('device_key_forbidden', 403);
		const raw = await boundedBody(request, 1024);
		let payload = {};
		if (raw.byteLength) {
			try { payload = JSON.parse(decode.decode(raw)); } catch { throw fail('invalid_device', 400); }
			if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
				Object.keys(payload).some(k => k !== 'name')) throw fail('invalid_device', 400);
		}
		const name = cleanDeviceName(payload.name), deviceKey = 'rpk_' + base64Url(crypto.getRandomValues(new Uint8Array(32)));
		const keyHash = await sha256Hex(deviceKey), id = crypto.randomUUID(), now = Date.now();
		this.ctx.storage.transactionSync(() => {
			const count = this.sql.exec('SELECT count(*) AS n FROM devices').one().n;
			if (count >= MAX_DEVICES) throw fail('device_limit_reached', 409);
			if (this.sql.databaseSize + 512 > DATABASE_BYTES) throw fail('workspace_allowance_reached', 507);
			this.sql.exec('INSERT INTO devices(id,key_hash,name,created_at,last_seen) VALUES(?,?,?,?,?)', id, keyHash, name, now, now);
		});
		await this.ctx.storage.sync();
		return json({device: {id, name, createdAt: now, lastSeen: now}, deviceKey});
	}
	listDevices(currentDevice) {
		const rows = this.sql.exec('SELECT id,name,created_at,last_seen FROM devices ORDER BY last_seen DESC,created_at DESC,id ASC').toArray();
		return json({devices: rows.map(row => ({id: row.id, name: row.name, createdAt: row.created_at,
			lastSeen: row.last_seen, current: currentDevice?.id === row.id}))});
	}
	async removeDevice(url) {
		if ([...url.searchParams.keys()].some(k => k !== 'id') || url.searchParams.getAll('id').length !== 1) throw fail('invalid_query', 400);
		const id = url.searchParams.get('id') || '';
		if (!DEVICE_ID.test(id)) throw fail('invalid_device', 400);
		const existed = this.ctx.storage.transactionSync(() => {
			const found = this.sql.exec('SELECT id FROM devices WHERE id=?', id).toArray()[0];
			if (!found) return false;
			this.sql.exec('DELETE FROM devices WHERE id=?', id);
			return true;
		});
		if (existed) await this.ctx.storage.sync();
		return existed ? json({removed: true, id}) : json({error: 'missing'}, 404);
	}
	async devicesRoute(request, url, currentDevice) {
		if (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);
		if (request.method === 'POST') {
			if (url.search) throw fail('invalid_query', 400);
			return await this.mintDevice(request);
		}
		if (request.method === 'GET') {
			if (url.search) throw fail('invalid_query', 400);
			return this.listDevices(currentDevice);
		}
		if (request.method === 'DELETE') return await this.removeDevice(url);
		return json({error: 'method'}, 405);
	}
	async recovery(request, url) {
		const storage = this.ctx.storage;
		if (typeof storage?.getCurrentBookmark !== 'function' || typeof storage?.getBookmarkForTime !== 'function' ||
			typeof storage?.onNextSessionRestoreBookmark !== 'function') throw fail('recovery_unavailable', 501);
		const parseAt = raw => {
			const ms = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : typeof raw === 'string' ? Date.parse(raw) : NaN;
			const now = Date.now();
			if (!Number.isFinite(ms) || ms < now - RECOVERY_DAYS * 86_400_000 || ms > now + 1000) throw fail('invalid_recovery_time', 400);
			return Math.min(Math.trunc(ms), now);
		};
		const shards = [...Array(SHARDS).keys()].map(index => shardObject(this.env, index));
		const encodeSet = set => COMPOSITE + btoa(JSON.stringify(set)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
		const decodeSet = text => {
			try {
				if (typeof text !== 'string' || !text.startsWith(COMPOSITE) || text.length > 16384) throw 0;
				const set = JSON.parse(atob(text.slice(COMPOSITE.length).replace(/-/g, '+').replace(/_/g, '/')));
				const ok = value => typeof value === 'string' && /^[!-~]{1,256}$/.test(value);
				if (!ok(set?.s) || !Array.isArray(set.h) || set.h.length !== SHARDS || !set.h.every(ok)) throw 0;
				return set;
			} catch { throw fail('invalid_bookmark', 400); }
		};
		const bookmarksAt = async at => ({s: at === null ? await storage.getCurrentBookmark() : await storage.getBookmarkForTime(at),
			h: await Promise.all(shards.map(shard => shard.bookmarkAt(at)))});
		if (request.method === 'GET') {
			if ([...url.searchParams.keys()].some(k => k !== 'at') || url.searchParams.getAll('at').length > 1) throw fail('invalid_query', 400);
			const base = {ok: true, workspaceId: this.workspaceId(), windowDays: RECOVERY_DAYS, objects: SHARDS + 1, currentBookmark: encodeSet(await bookmarksAt(null))};
			if (!url.searchParams.has('at')) return json(base);
			const at = parseAt(url.searchParams.get('at'));
			return json({...base, at, bookmark: encodeSet(await bookmarksAt(at))});
		}
		if (request.method !== 'POST') return json({error: 'method'}, 405, {Allow: RECOVERY_METHODS.join(', ')});
		if (url.search) throw fail('invalid_query', 400);
		if (this.transfers > 0 || this.uploads.size > 0 || this.pins.size > 0 || this.settling) throw fail('workspace_busy', 503);
		let body;
		try { body = JSON.parse(decode.decode(await boundedBody(request, 16384))); } catch { throw fail('invalid_recovery', 400); }
		if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || (body.bookmark === undefined) === (body.at === undefined)) throw fail('invalid_recovery', 400);
		const target = body.bookmark !== undefined ? decodeSet(body.bookmark) : await bookmarksAt(parseAt(body.at));
		const undone = {s: null, h: Array(SHARDS).fill(null)}, asked = [];
		try {
			await Promise.all(shards.map(async (shard, index) => { undone.h[index] = await shard.restoreTo(target.h[index]); asked.push(index); }));
			undone.s = await storage.onNextSessionRestoreBookmark(target.s);
		} catch (error) {
			await Promise.allSettled(asked.map(index => shards[index].restoreTo(undone.h[index])));
			throw error?.status ? error : fail('recovery_failed', 503);
		}
		await storage.sync?.();
		for (const shard of shards) shard.restartSoon();
		if (typeof this.ctx.abort === 'function') {
			this.ctx.waitUntil(new Promise(resolve => setTimeout(() => { try { this.ctx.abort(); } finally { resolve(); } }, 50)));
		}
		return json({ok: true, workspaceId: this.workspaceId(), restoredObjects: SHARDS + 1, restoredBookmark: encodeSet(target), undoBookmark: encodeSet(undone)});
	}
	pruneExpiredSignatures(now = Date.now()) {
		const expired = this.sql.exec('SELECT id,doc_etag,sig_etag FROM signature_links WHERE expires_at<=? LIMIT 32', now).toArray();
		if (!expired.length) return;
		this.ctx.storage.transactionSync(() => {
			for (const row of expired) {
				if (row.doc_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.doc_etag);
				if (row.sig_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.sig_etag);
				this.sql.exec('DELETE FROM signature_links WHERE id=?', row.id);
			}
		});
		this.ctx.waitUntil(this.settleDrops());
	}
	async storeSignatureBytes(bytes) {
		if (!bytes.byteLength || bytes.byteLength > LIMITS.fileBytes) throw fail('body_too_large', bytes.byteLength ? 413 : 400);
		const etag = crypto.randomUUID();
		this.uploads.add(etag);
		this.sql.exec('INSERT INTO uploads VALUES(?)', etag);
		let published = false;
		try {
			for (let offset = 0, ordinal = 0; offset < bytes.byteLength; offset += CHUNK_BYTES, ordinal++) {
				const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + CHUNK_BYTES));
				const doRoom = this.sql.databaseSize + slice.byteLength <= DATABASE_BYTES;
				await this.stage(etag, ordinal, slice, doRoom);
			}
			this.sql.exec('DELETE FROM uploads WHERE etag=?', etag);
			published = true;
			await this.ctx.storage.sync();
			return etag;
		} finally {
			this.uploads.delete(etag);
			if (!published) {
				try { this.ctx.storage.transactionSync(() => this.dropUpload(etag)); await this.ctx.storage.sync(); } catch {}
			}
		}
	}
	async loadSignatureBytes(etag, expectedBytes) {
		const parts = this.sql.exec('SELECT ordinal,location,bytes FROM parts WHERE etag=? ORDER BY ordinal', etag).toArray();
		const out = new Uint8Array(expectedBytes);
		let offset = 0;
		for (let i = 0; i < parts.length; i++) {
			const buf = await this.fetchChunk(parts[i].location, etag, parts[i].ordinal);
			const chunk = new Uint8Array(buf);
			out.set(chunk, offset);
			offset += chunk.byteLength;
		}
		if (offset !== expectedBytes) throw fail('incomplete_file', 503);
		return out;
	}
	emailBindingStep() {
		return 'In Cloudflare, onboard a domain in Email Service, verify your destination address, and bind EMAIL on rapier-sync.';
	}
	async signatureRoute(request, url) {
		if (url.search) throw fail('invalid_query', 400);
		const now = Date.now();
		this.pruneExpiredSignatures(now);
		const authMode = request.headers.get(INTERNAL_AUTH_MODE) || '';
		if (url.pathname === '/signature/s/email-status') {
			if (!authMode) throw fail('sign_in_required', 401);
			if (request.method !== 'GET') return json({error: 'method'}, 405, {Allow: 'GET'});
			const bound = typeof this.env.EMAIL?.send === 'function';
			return json({emailBound: bound, step: bound ? '' : this.emailBindingStep()});
		}
		const match = /^\/signature\/s\/([A-Za-z0-9_-]{22})$/.exec(url.pathname);
		if (!match) return json({error: 'invalid_id'}, 400);
		const id = match[1];
		const checkSender = async row => {
			const tok = (request.headers.get('X-Rapier-Sender') || '').trim();
			if (!/^[A-Za-z0-9_-]{22,128}$/.test(tok)) throw fail('forbidden', 403);
			const digest = await sha256Hex(tok);
			if (digest.length !== row.sender_hash.length) throw fail('forbidden', 403);
			let diff = 0;
			for (let i = 0; i < digest.length; i++) diff |= digest.charCodeAt(i) ^ row.sender_hash.charCodeAt(i);
			if (diff !== 0) throw fail('forbidden', 403);
		};
		if (request.method === 'PUT' && authMode) {
			const rawMeta = (request.headers.get('X-Rapier-Meta') || '').trim();
			if (!rawMeta || rawMeta.length > 2048) throw fail('invalid_meta', 400);
			let meta;
			try {
				const padded = rawMeta.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((rawMeta.length + 3) % 4);
				const bin = atob(padded), u8 = new Uint8Array(bin.length);
				for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
				meta = JSON.parse(decode.decode(u8));
			} catch { throw fail('invalid_meta', 400); }
			const senderHash = typeof meta?.senderHash === 'string' ? meta.senderHash.toLowerCase() : '';
			const ttl = meta?.ttlSeconds === undefined ? 604800 : Number(meta.ttlSeconds);
			if (!/^[0-9a-f]{64}$/.test(senderHash) || ![86400, 604800, 2592000].includes(ttl)) throw fail('invalid_meta', 400);
			const notifyEmail = typeof meta.notifyEmail === 'string' && meta.notifyEmail.trim() ? meta.notifyEmail.trim().slice(0, 254) : null;
			if (notifyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(notifyEmail)) throw fail('invalid_email', 400);
			const emailFrom = typeof meta.emailFrom === 'string' && meta.emailFrom.trim() ? meta.emailFrom.trim().slice(0, 254) : null;
			if (this.sql.exec('SELECT 1 FROM signature_links WHERE id=?', id).toArray().length) return json({error: 'already_exists'}, 409);
			const docBytes = await boundedBody(request, LIMITS.fileBytes);
			const docEtag = await this.storeSignatureBytes(docBytes);
			const expiresAt = now + ttl * 1000;
			const emailBound = typeof this.env.EMAIL?.send === 'function';
			const initialEmailStatus = !notifyEmail ? null : emailBound ? 'armed' : 'binding_missing';
			this.sql.exec('INSERT INTO signature_links(id,sender_hash,doc_etag,doc_bytes,sig_etag,sig_bytes,expires_at,created_at,signed_at,notify_email,email_from,email_status) VALUES(?,?,?,?,NULL,NULL,?,?,NULL,?,?,?)',
				id, senderHash, docEtag, docBytes.byteLength, expiresAt, now, notifyEmail, emailFrom, initialEmailStatus);
			await this.ctx.storage.sync();
			return json({ok: true, id, expiresAt, emailBound, emailStep: notifyEmail && !emailBound ? this.emailBindingStep() : ''}, 201);
		}
		const row = this.sql.exec('SELECT * FROM signature_links WHERE id=?', id).toArray()[0];
		if (!row || row.expires_at <= now) {
			if (row) this.pruneExpiredSignatures(row.expires_at);
			return json({error: 'expired'}, 404);
		}
		if (request.method === 'PUT') {
			if (row.sig_etag !== null) return json({error: 'already_signed'}, 409);
			const sigBytes = await boundedBody(request, LIMITS.fileBytes);
			const sigEtag = await this.storeSignatureBytes(sigBytes);
			const won = this.ctx.storage.transactionSync(() => {
				const cur = this.sql.exec('SELECT sig_etag FROM signature_links WHERE id=? AND expires_at>?', id, now).toArray()[0];
				if (!cur || cur.sig_etag !== null) return false;
				this.sql.exec('UPDATE signature_links SET sig_etag=?,sig_bytes=?,signed_at=? WHERE id=?', sigEtag, sigBytes.byteLength, now, id);
				return true;
			});
			if (!won) {
				this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', sigEtag);
				this.ctx.waitUntil(this.settleDrops());
				return json({error: 'already_signed'}, 409);
			}
			let emailStatus = row.email_status;
			if (row.notify_email) {
				if (typeof this.env.EMAIL?.send === 'function') {
					const domain = row.notify_email.split('@')[1] || 'example.com';
					const senderAddr = row.email_from || ('noreply@' + domain);
					try {
						await this.env.EMAIL.send({
							to: row.notify_email,
							from: senderAddr,
							subject: 'Document signed',
							text: 'A document you sent for signature in Rapier has been signed.\nID: ' + id,
						});
						emailStatus = 'sent';
					} catch (err) {
						const code = String(err?.code || err?.message || '');
						emailStatus = /RECIPIENT/i.test(code)
							? 'Click the verification link Cloudflare emailed to your destination address.'
							: this.emailBindingStep();
					}
				} else {
					emailStatus = this.emailBindingStep();
				}
				this.sql.exec('UPDATE signature_links SET email_status=? WHERE id=?', emailStatus, id);
			}
			await this.ctx.storage.sync();
			return json({ok: true, status: 'Signed', signedAt: new Date(now).toISOString(), emailStatus});
		}
		if (request.method === 'DELETE') {
			await checkSender(row);
			this.ctx.storage.transactionSync(() => {
				if (row.doc_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.doc_etag);
				if (row.sig_etag) this.sql.exec('INSERT OR IGNORE INTO drops VALUES(?)', row.sig_etag);
				this.sql.exec('DELETE FROM signature_links WHERE id=?', id);
			});
			await this.ctx.storage.sync();
			this.ctx.waitUntil(this.settleDrops());
			return json({deleted: true, id});
		}
		if (request.method === 'GET' || request.method === 'HEAD') {
			if (request.headers.has('X-Rapier-Sender')) {
				await checkSender(row);
				const signed = row.sig_etag !== null;
				if ((request.headers.get('Accept') || '').includes('application/octet-stream')) {
					if (!signed) return json({error: 'waiting'}, 409);
					const bytes = request.method === 'HEAD' ? null : await this.loadSignatureBytes(row.sig_etag, row.sig_bytes);
					return new Response(bytes, {status: 200, headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(row.sig_bytes), 'Cache-Control': 'no-store'}});
				}
				return json({status: signed ? 'Signed' : 'Waiting', signedAt: signed ? new Date(row.signed_at).toISOString() : null, expiresAt: row.expires_at, emailStatus: row.email_status || null});
			}
			if (row.sig_etag !== null) return json({error: 'already_signed'}, 409);
			const bytes = request.method === 'HEAD' ? null : await this.loadSignatureBytes(row.doc_etag, row.doc_bytes);
			return new Response(bytes, {status: 200, headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(row.doc_bytes), 'Cache-Control': 'no-store'}});
		}
		return json({error: 'method'}, 405, {Allow: 'GET, HEAD, PUT, DELETE'});
	}
	async handle(request) {
		try {
			const currentDevice = await this.verifyDevice(request);
			const url = new URL(request.url);
			if (url.pathname.startsWith('/signature/s/')) return await this.signatureRoute(request, url);
			if (url.pathname === '/health' && request.method === 'GET') {
				if (url.search) throw fail('invalid_query', 400);
				const version = workerVersion(this.env);
				if (!version) throw fail('worker_misconfigured');
				return json({ok: true, service: 'rapier-cloudflare-sync', version, storage: 'sqlite', r2: Boolean(this.env.R2), workspaceId: this.workspaceId()});
			}
			if (url.pathname === '/workspace/storage') {
				if (url.search) throw fail('invalid_query', 400);
				if (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);
				if (request.method === 'GET') return json(this.storageStatus());
				return request.method === 'PUT' ? await this.configureStorage(request) : json({error: 'method'}, 405);
			}
			if (url.pathname === '/workspace/devices') return await this.devicesRoute(request, url, currentDevice);
			if (url.pathname !== '/workspace/files' && url.pathname !== '/workspace/recovery') return json({error: 'missing'}, 404);
			if (request.headers.get('X-Rapier-Workspace') !== this.workspaceId()) throw fail('workspace_changed', 409);
			if (url.pathname === '/workspace/recovery') return await this.recovery(request, url);
			if (!url.searchParams.has('path')) {
				if (request.method !== 'GET') return json({error: 'method'}, 405);
				if ([...url.searchParams.keys()].some(k => !['prefix', 'since', 'cursor'].includes(k)) ||
					['prefix', 'since', 'cursor'].some(k => url.searchParams.getAll(k).length > 1)) throw fail('invalid_query', 400);
				return this.list(url);
			}
			if ([...url.searchParams.keys()].some(k => k !== 'path') || url.searchParams.getAll('path').length !== 1) throw fail('invalid_path', 400);
			const info = filePath(url.searchParams.get('path'));
			if (request.method === 'GET' || request.method === 'HEAD') return this.read(request, info);
			if (info.retained) throw fail('recovery_read_only', 403);
			if (request.method === 'PUT') return await this.put(request, info);
			if (request.method === 'DELETE') return await this.remove(request, info);
			return json({error: 'method'}, 405);
		} catch (error) { return failure(error); }
	}
	async fetch(request) {
		const response = await this.handle(request), headers = new Headers(response.headers);
		if (response.status !== 401 && response.status !== 403) {
			try { headers.set('X-Rapier-Workspace', this.workspaceId()); }
			catch (error) { if (response.status !== 429 && response.status < 500) return failure(error); }
		}
		return new Response(response.body, {status: response.status, headers});
	}
}

const SIG_ALLOWED_HEADERS = new Set(['authorization', 'content-type', 'accept', 'x-rapier-sender', 'x-rapier-meta']);

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if ((request.method === 'GET' || request.method === 'HEAD') && !url.search && /^\/s\/[A-Za-z0-9_-]{22}$/.test(url.pathname)) {
			const target = (typeof env?.RAPIER_SIGNATURE_PAGE === 'string' && env.RAPIER_SIGNATURE_PAGE) || (ORIGIN + '/signature');
			return new Response(null, {status: 302, headers: {Location: target, 'Cache-Control': 'no-store'}});
		}
		const allowedOrigin = (typeof env?.RAPIER_ALLOWED_ORIGIN === 'string' && env.RAPIER_ALLOWED_ORIGIN) || ORIGIN;
		const isSig = url.pathname.startsWith('/signature/s/');
		const origin = request.headers.get('Origin'), cors = origin === ORIGIN || (isSig && origin === allowedOrigin);
		const referer = request.headers.get('Referer'), mode = request.headers.get('Sec-Fetch-Mode');
		let badReferer = false;
		if (referer !== null) { try { const ro = new URL(referer).origin; badReferer = ro !== ORIGIN && !(isSig && ro === allowedOrigin); } catch { badReferer = true; } }
		if (badReferer || mode === 'navigate' || (origin === null ? [...request.headers.keys()].some(h => h.startsWith('sec-fetch-')) : !cors)) {
			return new Response(null, {status: 403, headers: {Vary: 'Origin'}});
		}
		const route = isSig ? METHODS : url.pathname === '/workspace/files' ? METHODS : url.pathname === '/workspace/devices' ? DEVICE_METHODS : url.pathname === '/workspace/storage' ? ['GET', 'PUT'] : url.pathname === '/workspace/recovery' ? RECOVERY_METHODS : url.pathname === '/health' ? ['GET'] : [];
		const sigCors = isSig ? {...CORS, 'Access-Control-Allow-Origin': origin || allowedOrigin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, X-Rapier-Sender, X-Rapier-Meta'} : CORS;
		if (request.method === 'OPTIONS') {
			const headers = (request.headers.get('Access-Control-Request-Headers') || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
			const allowedSet = isSig ? SIG_ALLOWED_HEADERS : ALLOWED_HEADERS;
			return new Response(null, {status: cors && route.includes(request.headers.get('Access-Control-Request-Method')) && headers.every(h => allowedSet.has(h)) ? 204 : 403,
				headers: cors ? {...sigCors, 'Access-Control-Max-Age': '600'} : {Vary: 'Origin'}});
		}
		let response;
		try {
			if (!route.length) response = json({error: 'missing'}, 404);
			else if (!route.includes(request.method)) response = json({error: 'method'}, 405, {Allow: route.join(', ')});
			else if (isSig && !request.headers.has('Authorization') && url.pathname !== '/signature/s/email-status') {
				const cleanHeaders = new Headers(request.headers);
				cleanHeaders.delete(INTERNAL_AUTH_MODE);
				cleanHeaders.delete(INTERNAL_DEVICE_AUTH);
				response = await env.FILES.getByName('sync').fetch(new Request(request, {headers: cleanHeaders}));
			} else {
				const auth = await authenticateRequest(request, env);
				response = await forwardAuthorized(request, env, auth);
			}
		} catch (error) { response = failure(error); }
		if (!cors) return response;
		const headers = new Headers(response.headers);
		for (const [name, value] of Object.entries(sigCors)) headers.set(name, value);
		return new Response(response.body, {status: response.status, headers});
	},
};
