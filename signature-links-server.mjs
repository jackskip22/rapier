// SPDX-License-Identifier: AGPL-3.0-only

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

export const MAX_SIGNATURE_BODY_BYTES = 16384;
export const SIGNATURE_DAILY_LIMIT_MESSAGE = 'Daily free signing limit reached. Try again tomorrow.';
export const SIGNATURE_RATE_LIMIT_MESSAGE = 'Too many requests. Try again shortly.';
export const ALLOWED_TTL_SECONDS = Object.freeze([86400, 604800, 2592000]);
export const DEFAULT_TTL_SECONDS = 604800;
export const SIGNED_FACT_MS = 604800 * 1000;
export const SIGNATURE_IP_RATE_LIMITS = Object.freeze({
	create: Object.freeze({max: 20, windowMs: 3600 * 1000}),
	sign: Object.freeze({max: 30, windowMs: 3600 * 1000}),
	read: Object.freeze({max: 60, windowMs: 60 * 1000}),
});

const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const CIPHERTEXT_RE = /^[A-Za-z0-9_-]{36,22000}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22,128}$/;

const JSON_HEADERS = Object.freeze({
	'Content-Type': 'application/json; charset=utf-8',
	'Cache-Control': 'no-store',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
});

function jsonReply(body, status = 200, extraHeaders = {}) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {...JSON_HEADERS, ...extraHeaders},
	});
}

async function sha256Hex(text) {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqualAscii(a, b) {
	const s1 = String(a || ''), s2 = String(b || '');
	if (s1.length !== s2.length) return false;
	let diff = 0;
	for (let i = 0; i < s1.length; i++) diff |= s1.charCodeAt(i) ^ s2.charCodeAt(i);
	return diff === 0;
}

function nextUtcDaySeconds(nowMs = Date.now()) {
	const d = new Date(nowMs);
	const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
	return String(Math.max(1, Math.ceil((nextMidnight - nowMs) / 1000)));
}

function isD1DailyWriteLimit(error) {
	if (!error) return false;
	if (error.code === 'daily_write_limit' || error.code === 'D1_WRITE_LIMIT') return true;
	const msg = String(error.message || '');
	return /(?:daily|free[\s-]*plan|free[\s-]*tier)[\s\S]*(?:write|row|quota|limit)|(?:write|rows?\s+written)[\s\S]*(?:limit|quota|exceeded)/i.test(msg);
}

const schemaReady = new WeakSet();
async function ensureSignatureTable(db) {
	if (!db || typeof db.prepare !== 'function') return false;
	if (schemaReady.has(db)) return true;
	await db.prepare(
		'CREATE TABLE IF NOT EXISTS signature_links (' +
		'id TEXT NOT NULL PRIMARY KEY, ' +
		'sender_hash TEXT NOT NULL, ' +
		'expires_at INTEGER NOT NULL, ' +
		'created_at INTEGER NOT NULL, ' +
		'signed_at INTEGER, ' +
		'signature_blob TEXT)'
	).run();
	await db.prepare(
		'CREATE INDEX IF NOT EXISTS signature_links_expires ON signature_links(expires_at)'
	).run();
	await db.prepare(
		'CREATE TABLE IF NOT EXISTS signature_rate_limits (' +
		'bucket TEXT NOT NULL PRIMARY KEY, ' +
		'count INTEGER NOT NULL, ' +
		'reset_at INTEGER NOT NULL)'
	).run();
	schemaReady.add(db);
	return true;
}

function clientIpFromRequest(request) {
	const cf = (request.headers.get('cf-connecting-ip') || '').trim();
	if (cf) return cf.slice(0, 128);
	const xff = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
	return xff ? xff.slice(0, 128) : '';
}

async function checkIpRateLimit(db, request, action, nowMs, env) {
	const ip = clientIpFromRequest(request);
	if (!ip) return null;
	const limits = env?.__rateLimits || SIGNATURE_IP_RATE_LIMITS;
	const rule = limits[action];
	if (!rule || !Number.isFinite(rule.max) || rule.max <= 0) return null;
	const ipHash = await sha256Hex('sig-ip:' + ip);
	const bucket = action + ':' + ipHash;
	const row = await db.prepare('SELECT count, reset_at FROM signature_rate_limits WHERE bucket = ?').bind(bucket).first();
	if (!row || Number(row.reset_at) <= nowMs) {
		const resetAt = nowMs + rule.windowMs;
		await db.prepare(
			'INSERT OR REPLACE INTO signature_rate_limits (bucket, count, reset_at) VALUES (?, 1, ?)'
		).bind(bucket, resetAt).run();
		return null;
	}
	const count = Number(row.count || 0);
	if (count >= rule.max) {
		const retryAfter = String(Math.max(1, Math.ceil((Number(row.reset_at) - nowMs) / 1000)));
		return jsonReply(
			{error: 'rate_limited', message: SIGNATURE_RATE_LIMIT_MESSAGE},
			429,
			{'Retry-After': retryAfter},
		);
	}
	await db.prepare('UPDATE signature_rate_limits SET count = count + 1 WHERE bucket = ?').bind(bucket).run();
	return null;
}

function resolveDb(env) {
	return env?.SIGNATURE_DB || env?.FEEDBACK_DB || null;
}

function getNow(env) {
	return typeof env?.__now === 'function' ? env.__now() : Date.now();
}

export async function pruneExpiredSignatureLinks(env, nowMs = getNow(env)) {
	const db = resolveDb(env);
	if (!db) return 0;
	await ensureSignatureTable(db);
	const res = await db.prepare('DELETE FROM signature_links WHERE expires_at <= ?').bind(nowMs).run();
	await db.prepare('DELETE FROM signature_rate_limits WHERE reset_at <= ?').bind(nowMs).run().catch(() => {});
	return Number(res?.meta?.changes || 0);
}

async function readBoundedJson(request, maxBytes = MAX_SIGNATURE_BODY_BYTES) {
	const declared = request.headers.get('content-length');
	if (declared !== null) {
		if (!/^\d+$/.test(declared.trim())) {
			return {error: jsonReply({error: 'invalid_length', message: 'Invalid Content-Length.'}, 400)};
		}
		if (Number(declared) > maxBytes) {
			return {error: jsonReply({error: 'too_large', message: 'Signature exceeds 16 KB.'}, 413)};
		}
	}
	if (!request.body) {
		return {error: jsonReply({error: 'empty_body', message: 'Missing request body.'}, 400)};
	}
	const reader = request.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
			total += u8.byteLength;
			if (total > maxBytes) {
				try { await reader.cancel('body exceeds 16 KB'); } catch (_) {}
				return {error: jsonReply({error: 'too_large', message: 'Signature exceeds 16 KB.'}, 413)};
			}
			chunks.push(u8);
		}
	} finally {
		try { reader.releaseLock(); } catch (_) {}
	}
	if (!total) return {error: jsonReply({error: 'empty_body', message: 'Missing request body.'}, 400)};
	const merged = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) { merged.set(c, off); off += c.byteLength; }
	let parsed;
	try { parsed = JSON.parse(decoder.decode(merged)); }
	catch (_) { return {error: jsonReply({error: 'invalid_json', message: 'Invalid JSON payload.'}, 400)}; }
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return {error: jsonReply({error: 'invalid_json', message: 'Expected JSON object.'}, 400)};
	}
	return {body: parsed, byteLength: total};
}


const APP_ORIGIN = 'https://rapier.local';

export async function receiveSignatureLinks(request, env, ctx) {
	if (!new URL(request.url).pathname.startsWith('/signature/s/')) return null;
	const app = request.headers.get('origin') === APP_ORIGIN;
	const answer = app && request.method === 'OPTIONS'
		? new Response(null, {status: 204, headers: {'Access-Control-Allow-Methods': 'GET, PUT, DELETE', 'Access-Control-Allow-Headers': 'Content-Type, X-Rapier-Sender', 'Access-Control-Max-Age': '86400'}})
		: await answerSignatureLinks(request, env, ctx);
	if (app) {
		answer.headers.set('Access-Control-Allow-Origin', APP_ORIGIN);
		answer.headers.append('Vary', 'Origin');
	}
	return answer;
}

async function answerSignatureLinks(request, env, ctx) {
	const url = new URL(request.url);
	const method = request.method.toUpperCase();
	const match = /^\/signature\/s\/([^/]+)$/.exec(url.pathname);
	if (!match || !ID_RE.test(match[1])) {
		return jsonReply({error: 'invalid_id', message: 'Invalid signing link.'}, 400);
	}
	if (url.search) {
		return jsonReply({error: 'invalid_query', message: 'Query parameters are not allowed.'}, 400);
	}
	const id = match[1];
	const db = resolveDb(env);
	if (!db) {
		return jsonReply({error: 'unavailable', message: 'Signature storage is unavailable.'}, 503);
	}

	const nowMs = getNow(env);

	try {
		await ensureSignatureTable(db);

		if (method === 'PUT') {
			const parsed = await readBoundedJson(request, MAX_SIGNATURE_BODY_BYTES);
			if (parsed.error) return parsed.error;
			const body = parsed.body;
			const keys = Object.keys(body);

			if (Object.hasOwn(body, 'senderHash')) {
				const limited = await checkIpRateLimit(db, request, 'create', nowMs, env);
				if (limited) return limited;
				if (keys.some(k => k !== 'senderHash' && k !== 'ttlSeconds')) {
					return jsonReply({error: 'invalid_fields', message: 'Unexpected fields on link creation.'}, 400);
				}
				const senderHash = typeof body.senderHash === 'string' ? body.senderHash.trim().toLowerCase() : '';
				if (!HEX64_RE.test(senderHash)) {
					return jsonReply({error: 'invalid_sender_hash', message: 'Invalid sender token hash.'}, 400);
				}
				const ttl = body.ttlSeconds === undefined ? DEFAULT_TTL_SECONDS : Number(body.ttlSeconds);
				if (!ALLOWED_TTL_SECONDS.includes(ttl)) {
					return jsonReply({error: 'invalid_ttl', message: 'Invalid expiry duration.'}, 400);
				}
				const expiresAt = nowMs + ttl * 1000;
				const existing = await db.prepare('SELECT expires_at FROM signature_links WHERE id = ?').bind(id).first();
				if (existing) {
					if (Number(existing.expires_at) <= nowMs) {
						await db.prepare('DELETE FROM signature_links WHERE id = ?').bind(id).run();
					} else {
						return jsonReply({error: 'already_exists', message: 'Link already exists.'}, 409);
					}
				}
				await db.prepare(
					'INSERT INTO signature_links (id, sender_hash, expires_at, created_at, signed_at, signature_blob) ' +
					'VALUES (?, ?, ?, ?, NULL, NULL)'
				).bind(id, senderHash, expiresAt, nowMs).run();

				const pruneTask = db.prepare('DELETE FROM signature_links WHERE expires_at <= ?').bind(nowMs).run().catch(() => {});
				if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(pruneTask);
				else await pruneTask;

				return jsonReply({ok: true, id, expiresAt}, 201);
			}

			if (Object.hasOwn(body, 'ciphertext')) {
				const limited = await checkIpRateLimit(db, request, 'sign', nowMs, env);
				if (limited) return limited;
				if (keys.length !== 1 || typeof body.ciphertext !== 'string' || !CIPHERTEXT_RE.test(body.ciphertext)) {
					return jsonReply({error: 'invalid_ciphertext', message: 'Invalid encrypted signature.'}, 400);
				}
				const row = await db.prepare(
					'SELECT expires_at, signed_at, signature_blob FROM signature_links WHERE id = ?'
				).bind(id).first();
				if (!row) {
					return jsonReply({error: 'not_found', message: 'Signing link expired or was deleted.'}, 404);
				}
				if (Number(row.expires_at) <= nowMs) {
					await db.prepare('DELETE FROM signature_links WHERE id = ?').bind(id).run();
					return jsonReply({error: 'expired', message: 'Signing link expired.'}, 410);
				}
				if (row.signature_blob !== null && row.signature_blob !== undefined) {
					if (row.signature_blob === body.ciphertext) return jsonReply({ok: true, status: 'Signed', signedAt: new Date(Number(row.signed_at)).toISOString()}, 200);
					return jsonReply({error: 'already_signed', message: 'This document has already been signed.'}, 409);
				}
				const updated = await db.prepare(
					'UPDATE signature_links SET signature_blob = ?, signed_at = ? ' +
					'WHERE id = ? AND signature_blob IS NULL AND expires_at > ?'
				).bind(body.ciphertext, nowMs, id, nowMs).run();
				if (Number(updated?.meta?.changes || 0) !== 1) {
					return jsonReply({error: 'already_signed', message: 'This document has already been signed.'}, 409);
				}

				return jsonReply({ok: true, status: 'Signed', signedAt: new Date(nowMs).toISOString()}, 200);
			}

			return jsonReply({error: 'invalid_body', message: 'Expected senderHash or ciphertext.'}, 400);
		}

		if (method === 'GET' || method === 'HEAD' || method === 'DELETE') {
			const limited = await checkIpRateLimit(db, request, 'read', nowMs, env);
			if (limited) return limited;
			const row = await db.prepare(
				'SELECT sender_hash, expires_at, signed_at, signature_blob FROM signature_links WHERE id = ?'
			).bind(id).first();
			if (!row) {
				return jsonReply({error: 'not_found', message: 'Link expired or deleted.'}, 404);
			}
			if (method !== 'DELETE' && !request.headers.has('x-rapier-sender') && Number(row.expires_at) > nowMs &&
				row.signature_blob !== null && row.signature_blob !== undefined) {
				return jsonReply({error: 'already_signed', message: 'This document has already been signed.'}, 409);
			}
			if (row.signature_blob === '') {
				return jsonReply({error: 'not_found', message: 'Link expired or deleted.'}, 404);
			}
			const presentedToken = (request.headers.get('x-rapier-sender') || '').trim();
			if (!TOKEN_RE.test(presentedToken)) {
				return jsonReply({error: 'forbidden', message: 'Invalid status token.'}, 403);
			}
			const computedHash = await sha256Hex(presentedToken);
			if (!timingSafeEqualAscii(computedHash, String(row.sender_hash || '').toLowerCase())) {
				return jsonReply({error: 'forbidden', message: 'Invalid status token.'}, 403);
			}
			if (Number(row.expires_at) <= nowMs) {
				await db.prepare('DELETE FROM signature_links WHERE id = ?').bind(id).run();
				return jsonReply({error: 'expired', message: 'Link expired.'}, 404);
			}
			if (method === 'DELETE') {
				await db.prepare('DELETE FROM signature_links WHERE id = ? AND signature_blob IS NULL').bind(id).run();
				await db.prepare(
					"UPDATE signature_links SET signature_blob = '', sender_hash = '', signed_at = NULL, created_at = 0, expires_at = MIN(expires_at, ?) WHERE id = ?"
				).bind(nowMs + SIGNED_FACT_MS, id).run();
				return jsonReply({deleted: true, id}, 200);
			}
			const signed = row.signature_blob !== null && row.signature_blob !== undefined;
			const payload = {
				status: signed ? 'Signed' : 'Waiting',
				signedAt: signed && row.signed_at ? new Date(Number(row.signed_at)).toISOString() : null,
				expiresAt: Number(row.expires_at),
				ciphertext: signed ? row.signature_blob : null,
			};
			if (method === 'HEAD') return new Response(null, {status: 200, headers: JSON_HEADERS});
			return jsonReply(payload, 200);
		}

		return jsonReply({error: 'method_not_allowed'}, 405, {Allow: 'GET, HEAD, PUT, DELETE'});
	} catch (error) {
		if (isD1DailyWriteLimit(error)) {
			return jsonReply(
				{error: 'daily_write_limit', message: SIGNATURE_DAILY_LIMIT_MESSAGE},
				429,
				{'Retry-After': nextUtcDaySeconds(nowMs)},
			);
		}
		return jsonReply({error: 'unavailable', message: 'Signature storage is temporarily unavailable.'}, 503);
	}
}
