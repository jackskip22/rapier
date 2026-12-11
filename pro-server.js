// SPDX-License-Identifier: AGPL-3.0-only
// Rapier Pro on rapier.website: the Stripe webhook, the thanks page that shows the license once, and restore from the
// buyer's Stripe receipt. Web standards only, no packages. Free to run: Workers Free and D1's free tier, no email sent.
//
// Secrets are Worker secrets, never in this file, the page or a log: PRO_LICENSE_SIGNING_KEY (Ed25519, PKCS#8 or 32-byte seed,
// base64url), STRIPE_WEBHOOK_SECRET (whsec_...) and STRIPE_SECRET_KEY (a restricted rk_ key that reads Checkout Sessions and
// Charges). PRO_PAYMENT_LINK (plink_..., kept as a secret too so a deploy never clears it) names the Payment Link: only purchases through that Payment Link are Rapier Pro, so
// anything else sold on the same Stripe account never unlocks it.

const ORIGIN = 'https://rapier.website';
const PRODUCT_ID = 'rapier-web-pro';
const LICENSE_PREFIX = 'RPRO1';
const EXPECTED_CURRENCY = 'usd';
const EXPECTED_MIN_AMOUNT = 499;
const WEBHOOK_TOLERANCE_SEC = 300;
// Restore attempts per hour: a receipt number has about 10^8 values, so five tries an hour for one email never finds one.
const RESTORE_WINDOW_SEC = 3600;
const RESTORE_LIMIT_IP = 10;
const RESTORE_LIMIT_EMAIL = 5;
const PKCS8_ED25519_PREFIX = new Uint8Array([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
	0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

// Two small tables in the site's D1 database. A buyer's email is kept only as a digest, enough to match a restore.
export const PRO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pro_purchases (
  session_id TEXT PRIMARY KEY,
  payment_intent_id TEXT,
  email_hash TEXT,
  receipt_norm TEXT,
  amount_total INTEGER,
  currency TEXT,
  status TEXT NOT NULL CHECK (status IN ('paid', 'reconcile', 'refunded')),
  note TEXT,
  paid_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  thanks_shown_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pro_purchases_email ON pro_purchases(email_hash, status, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_pro_purchases_pi ON pro_purchases(payment_intent_id);
CREATE TABLE IF NOT EXISTS pro_restore_rate (
  bucket INTEGER NOT NULL,
  identity TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, identity)
);
`.trim();

const PRO_SCHEMA_STATEMENTS = PRO_SCHEMA_SQL.split(';\n').map(s => s.trim()).filter(Boolean);
const initializedDbs = new WeakSet();
const signingKeyCache = new Map();

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const JSON_HEADERS = Object.freeze({
	'content-type': 'application/json; charset=utf-8',
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'no-referrer',
	'x-robots-tag': 'noindex, nofollow, noarchive',
});

function jsonAnswer(body, status = 200) {
	return new Response(JSON.stringify(body), {status, headers: JSON_HEADERS});
}

function htmlEscape(value) {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

function scriptJson(value) {
	return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function toBase64Url(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let out = '';
	let i = 0;
	for (; i + 2 < u8.length; i += 3) {
		const n = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
		out += B64U[(n >> 18) & 63] + B64U[(n >> 12) & 63] + B64U[(n >> 6) & 63] + B64U[n & 63];
	}
	const rem = u8.length - i;
	if (rem === 1) {
		const n = u8[i] << 16;
		out += B64U[(n >> 18) & 63] + B64U[(n >> 12) & 63];
	} else if (rem === 2) {
		const n = (u8[i] << 16) | (u8[i + 1] << 8);
		out += B64U[(n >> 18) & 63] + B64U[(n >> 12) & 63] + B64U[(n >> 6) & 63];
	}
	return out;
}

export function fromBase64Url(input) {
	if (typeof input !== 'string' || !input || input.length % 4 === 1 || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
	const std = input.replace(/-/g, '+').replace(/_/g, '/');
	const padded = std + '==='.slice((std.length + 3) % 4);
	let bin;
	try { bin = atob(padded); } catch (_) { return null; }
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	if (toBase64Url(out) !== input) return null;
	return out;
}

function hexEncode(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let out = '';
	for (let i = 0; i < u8.length; i++) out += u8[i].toString(16).padStart(2, '0');
	return out;
}

function hexDecode(hex) {
	if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
	const out = new Uint8Array(hex.length / 2);
	for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

function timingSafeEqualBytes(a, b) {
	if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && timingSafeEqualBytes(encoder.encode(a), encoder.encode(b));

async function sha256Hex(text) {
	const digest = await crypto.subtle.digest('SHA-256', encoder.encode(String(text)));
	return hexEncode(new Uint8Array(digest));
}

export function normalizeEmail(raw) {
	if (typeof raw !== 'string') return '';
	const trimmed = raw.trim().toLowerCase();
	if (trimmed.length < 3 || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return '';
	return trimmed;
}

// The digest a purchase and a restore both reach from the same email: never the address itself.
export const emailHash = email => sha256Hex('rapier-pro-email|' + email);

// A receipt number as the buyer may type it ("#1234-5678", "1234 5678"): letters and digits only, upper case.
export function normalizeReceipt(raw) {
	if (typeof raw !== 'string') return '';
	const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
	return clean.length >= 6 && clean.length <= 32 ? clean : '';
}

const nowSecFor = env => Number.isSafeInteger(env?.__NOW_SEC) ? env.__NOW_SEC : Math.floor(Date.now() / 1000);

async function readBoundedBytes(request, maxBytes) {
	const declared = Number(request.headers.get('content-length') || 0);
	if (declared > maxBytes) return {tooLarge: true, bytes: null};
	const reader = request.body?.getReader();
	if (!reader) return {tooLarge: false, bytes: new Uint8Array(0)};
	const chunks = [];
	let length = 0;
	while (true) {
		const {value, done} = await reader.read();
		if (done) break;
		length += value.byteLength;
		if (length > maxBytes) {
			try { await reader.cancel(); } catch (_) {}
			return {tooLarge: true, bytes: null};
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.byteLength;
	}
	return {tooLarge: false, bytes};
}

async function ensureProSchema(db) {
	if (!db) throw new Error('missing database');
	if (initializedDbs.has(db)) return;
	const results = await db.batch(PRO_SCHEMA_STATEMENTS.map(sql => db.prepare(sql)));
	if (!Array.isArray(results) || results.some(row => !row?.success)) throw new Error('schema initialization failed');
	initializedDbs.add(db);
}

function parseSigningKeyBytes(secret) {
	if (typeof secret !== 'string' || !secret.trim()) return null;
	const clean = secret.trim();
	if (clean.includes('BEGIN PRIVATE KEY')) {
		// One armor pattern for both lines: the public stage refuses the literal key header in any file.
		const body = clean.replace(/-----(?:BEGIN|END) PRIVATE KEY-----/g, '')
			.replace(/\s+/g, '');
		try {
			const bin = atob(body);
			const out = new Uint8Array(bin.length);
			for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
			return out;
		} catch (_) { return null; }
	}
	const normalized = clean.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
	const bytes = fromBase64Url(normalized);
	if (!bytes) return null;
	if (bytes.length === 48) return bytes;
	if (bytes.length === 32) {
		const wrapped = new Uint8Array(48);
		wrapped.set(PKCS8_ED25519_PREFIX, 0);
		wrapped.set(bytes, 16);
		return wrapped;
	}
	return null;
}

async function importSigningKey(secret) {
	const cached = signingKeyCache.get(secret);
	if (cached) return cached;
	const pkcs8 = parseSigningKeyBytes(secret);
	if (!pkcs8) throw new Error('invalid Ed25519 signing key');
	const key = await crypto.subtle.importKey('pkcs8', pkcs8, {name: 'Ed25519'}, false, ['sign']);
	if (signingKeyCache.size >= 8) signingKeyCache.clear();
	signingKeyCache.set(secret, key);
	return key;
}

// The license carries no personal data: a digest of the Checkout Session and the payment time. Ed25519 signatures are
// deterministic, so the same purchase always signs to the same license.
export async function signProLicense(sessionId, paidAtSec, signingSecret) {
	if (typeof sessionId !== 'string' || !sessionId) throw new Error('missing session id');
	const iat = Number.isSafeInteger(paidAtSec) && paidAtSec > 0 ? paidAtSec : Math.floor(Date.now() / 1000);
	const sessionTag = (await sha256Hex(sessionId)).slice(0, 32);
	const payload = {v: 1, p: PRODUCT_ID, s: sessionTag, iat};
	const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const message = LICENSE_PREFIX + '.' + payloadB64;
	const key = await importSigningKey(signingSecret);
	const sigBuffer = await crypto.subtle.sign({name: 'Ed25519'}, key, encoder.encode(message));
	return message + '.' + toBase64Url(new Uint8Array(sigBuffer));
}

export async function verifyProLicense(token, publicKeyB64Url) {
	try {
		if (typeof token !== 'string' || typeof publicKeyB64Url !== 'string') return null;
		const clean = token.trim();
		if (!clean || clean.length > 512) return null;
		const parts = clean.split('.');
		if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return null;
		const payloadBytes = fromBase64Url(parts[1]);
		const sigBytes = fromBase64Url(parts[2]);
		const pubBytes = fromBase64Url(publicKeyB64Url.trim());
		if (!payloadBytes || !sigBytes || sigBytes.length !== 64 || !pubBytes || pubBytes.length !== 32) return null;
		const key = await crypto.subtle.importKey('raw', pubBytes, {name: 'Ed25519'}, false, ['verify']);
		const valid = await crypto.subtle.verify({name: 'Ed25519'}, key, sigBytes, encoder.encode(LICENSE_PREFIX + '.' + parts[1]));
		if (!valid) return null;
		const data = JSON.parse(decoder.decode(payloadBytes));
		if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
		if (data.v !== 1 || data.p !== PRODUCT_ID) return null;
		if (typeof data.s !== 'string' || !/^[0-9a-f]{32}$/.test(data.s)) return null;
		if (!Number.isSafeInteger(data.iat) || data.iat < 1700000000) return null;
		return {payload: data, license: clean};
	} catch (_) {
		return null;
	}
}

export async function verifyStripeWebhookSignature(rawBytes, signatureHeader, webhookSecret, nowSec = Math.floor(Date.now() / 1000)) {
	if (typeof signatureHeader !== 'string' || !signatureHeader || typeof webhookSecret !== 'string' || !webhookSecret) return false;
	let timestamp = 0;
	const signatures = [];
	for (const item of signatureHeader.split(',')) {
		const eq = item.indexOf('=');
		if (eq <= 0) continue;
		const k = item.slice(0, eq).trim();
		const v = item.slice(eq + 1).trim();
		if (k === 't' && /^[0-9]{9,12}$/.test(v)) timestamp = Number(v);
		else if (k === 'v1') {
			const decoded = hexDecode(v);
			if (decoded && decoded.length === 32) signatures.push(decoded);
		}
	}
	if (!timestamp || !signatures.length) return false;
	if (Math.abs(nowSec - timestamp) > WEBHOOK_TOLERANCE_SEC) return false;
	const prefix = encoder.encode(String(timestamp) + '.');
	const signedPayload = new Uint8Array(prefix.length + rawBytes.length);
	signedPayload.set(prefix, 0);
	signedPayload.set(rawBytes, prefix.length);
	const hmacKey = await crypto.subtle.importKey('raw', encoder.encode(webhookSecret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
	const expected = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, signedPayload));
	let matched = false;
	for (const candidate of signatures) {
		if (timingSafeEqualBytes(expected, candidate)) matched = true;
	}
	return matched;
}

function expectedLivemode(env) {
	const key = String(env?.STRIPE_SECRET_KEY || '');
	if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) return true;
	if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return false;
	return null;
}

const paymentIntentOf = object => typeof object?.payment_intent === 'string'
	? object.payment_intent
	: (typeof object?.payment_intent?.id === 'string' ? object.payment_intent.id : null);

// A Checkout Session is Rapier Pro only when it came through one of Rapier Pro's own Payment Links (PRO_PAYMENT_LINK, one
// plink_ id or several joined by commas, so a new link can replace an old one without stranding its buyers).
const proPaymentLinks = env => String(env?.PRO_PAYMENT_LINK || '').split(',').map(id => id.trim()).filter(id => /^plink_[A-Za-z0-9]{6,200}$/.test(id));
const isProSession = (session, env) => typeof session?.payment_link === 'string' && proPaymentLinks(env).includes(session.payment_link);

// Stripe has proved the payment: the paid fact is always kept. Anything unexpected about it is kept too, as a row to settle
// by hand ('reconcile'), never a 500 that leaves the money only in Stripe.
async function classifyPaidSession(session, env) {
	const reasons = [];
	const mustLive = expectedLivemode(env);
	if (mustLive !== null && typeof session.livemode === 'boolean' && session.livemode !== mustLive) reasons.push('livemode_mismatch');
	if (session.mode && session.mode !== 'payment') reasons.push('unexpected_mode:' + String(session.mode));
	// Adaptive Pricing: the top-level currency and amount are the link's own price (presentment_details holds what the buyer saw).
	// Before API version 2025-03-31 the link's price was in currency_conversion, read here when present.
	const priced = session.currency_conversion && typeof session.currency_conversion.source_currency === 'string'
		? {currency: session.currency_conversion.source_currency, amount_total: session.currency_conversion.amount_total} : session;
	const currency = typeof priced.currency === 'string' ? priced.currency.toLowerCase() : '';
	if (currency !== EXPECTED_CURRENCY) reasons.push('unexpected_currency:' + currency);
	const amount = Number(priced.amount_total);
	if (!Number.isSafeInteger(amount) || amount < EXPECTED_MIN_AMOUNT) reasons.push('unexpected_amount:' + String(session.amount_total));
	const email = normalizeEmail(session.customer_details?.email || session.customer_email || '');
	if (!email) reasons.push('missing_buyer_email');
	return {
		status: reasons.length === 0 ? 'paid' : 'reconcile',
		note: reasons.length === 0 ? null : reasons.join(',').slice(0, 240),
		emailHash: email ? await emailHash(email) : null,
		amountTotal: Number.isSafeInteger(amount) ? amount : null,
		currency: currency || null,
		paymentIntentId: paymentIntentOf(session),
	};
}

async function recordPaidSession(db, session, env, nowSec) {
	const sessionId = String(session.id || '');
	const createdSec = Number.isSafeInteger(session.created) && session.created > 0 ? session.created : nowSec;
	const facts = await classifyPaidSession(session, env);
	const upsertSql = `INSERT INTO pro_purchases (
		session_id, payment_intent_id, email_hash, amount_total, currency,
		status, note, paid_at, updated_at
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	ON CONFLICT(session_id) DO UPDATE SET
		payment_intent_id = COALESCE(excluded.payment_intent_id, pro_purchases.payment_intent_id),
		email_hash = COALESCE(excluded.email_hash, pro_purchases.email_hash),
		amount_total = COALESCE(excluded.amount_total, pro_purchases.amount_total),
		currency = COALESCE(excluded.currency, pro_purchases.currency),
		status = CASE
			WHEN pro_purchases.status = 'refunded' THEN 'refunded'
			WHEN pro_purchases.status = 'paid' THEN 'paid'
			ELSE excluded.status
		END,
		note = CASE
			WHEN pro_purchases.status = 'paid' AND excluded.status = 'paid' THEN NULL
			ELSE COALESCE(pro_purchases.note, excluded.note)
		END,
		updated_at = excluded.updated_at`;
	const lookupSql = `SELECT session_id, payment_intent_id, receipt_norm, status, note, paid_at, thanks_shown_at
		FROM pro_purchases WHERE session_id = ?`;
	const [write, read] = await db.batch([
		db.prepare(upsertSql).bind(sessionId, facts.paymentIntentId, facts.emailHash, facts.amountTotal, facts.currency,
			facts.status, facts.note, createdSec, nowSec),
		db.prepare(lookupSql).bind(sessionId),
	]);
	if (!write?.success || !read?.success || !read.results?.[0]) throw new Error('failed to persist pro purchase');
	return read.results[0];
}

async function fetchStripeJson(path, env) {
	const fetchImpl = env?.STRIPE_FETCH || fetch;
	const base = (env?.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/+$/, '');
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 8000);
	try {
		const response = await fetchImpl(base + path, {
			method: 'GET',
			headers: {authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, accept: 'application/json'},
			signal: controller.signal,
		});
		if (response.status === 404 || response.status === 400) return {notFound: true, status: response.status, data: null};
		if (!response.ok) {
			const err = new Error('stripe error ' + response.status);
			err.retryable = true;
			throw err;
		}
		return {notFound: false, status: response.status, data: await response.json()};
	} catch (error) {
		if (error?.retryable) throw error;
		const wrapped = new Error('stripe unreachable');
		wrapped.retryable = true;
		throw wrapped;
	} finally {
		clearTimeout(timer);
	}
}

// The number on the buyer's Stripe receipt. Stripe fills it once the receipt is sent, so it is read when the purchase is
// recorded and, if it was not there yet, again at the first restore that needs it.
async function fetchReceiptNumber(paymentIntentId, env) {
	if (!env?.STRIPE_SECRET_KEY || typeof paymentIntentId !== 'string' || !/^pi_[A-Za-z0-9_]{6,200}$/.test(paymentIntentId)) return '';
	const list = await fetchStripeJson('/v1/charges?payment_intent=' + encodeURIComponent(paymentIntentId) + '&limit=3', env);
	for (const charge of list.data?.data || []) {
		const receipt = normalizeReceipt(charge?.receipt_number || '');
		if (receipt && charge.paid === true) return receipt;
	}
	return '';
}

async function storeReceiptNumber(db, sessionId, paymentIntentId, env, nowSec) {
	const receipt = await fetchReceiptNumber(paymentIntentId, env);
	if (!receipt) return '';
	await db.prepare('UPDATE pro_purchases SET receipt_norm = ?, updated_at = ? WHERE session_id = ? AND receipt_norm IS NULL')
		.bind(receipt, nowSec, sessionId).run();
	return receipt;
}

// Work after the answer: in a Worker it runs under waitUntil; without one (the tests) it runs before the answer. Its failure
// never changes the answer.
async function afterAnswer(ctx, work) {
	const quiet = Promise.resolve().then(work).catch(() => {});
	if (typeof ctx?.waitUntil === 'function') { ctx.waitUntil(quiet); return; }
	await quiet;
}

async function recordRefundByPaymentIntent(db, paymentIntentId, env, nowSec) {
	if (typeof paymentIntentId !== 'string' || !paymentIntentId) return {updated: false};
	const updateSql = `UPDATE pro_purchases SET status = 'refunded', note = 'refunded', updated_at = ? WHERE payment_intent_id = ?`;
	const lookupSql = `SELECT session_id, status FROM pro_purchases WHERE payment_intent_id = ? LIMIT 1`;
	const [upd, found] = await db.batch([
		db.prepare(updateSql).bind(nowSec, paymentIntentId),
		db.prepare(lookupSql).bind(paymentIntentId),
	]);
	if (!upd?.success || !found?.success) throw new Error('failed to record refund');
	if (found.results?.[0]) return {updated: true, sessionId: found.results[0].session_id};
	// A refund that arrives before its purchase: kept as refunded, so the later purchase event cannot make it paid.
	if (env?.STRIPE_SECRET_KEY) {
		const list = await fetchStripeJson('/v1/checkout/sessions?payment_intent=' + encodeURIComponent(paymentIntentId) + '&limit=1', env);
		const session = list.data?.data?.[0];
		if (session?.id && isProSession(session, env)) {
			const email = normalizeEmail(session.customer_details?.email || session.customer_email || '');
			const createdSec = Number.isSafeInteger(session.created) && session.created > 0 ? session.created : nowSec;
			const res = await db.prepare(`INSERT INTO pro_purchases (
				session_id, payment_intent_id, email_hash, amount_total, currency,
				status, note, paid_at, updated_at
			) VALUES (?, ?, ?, ?, ?, 'refunded', 'refunded', ?, ?)
			ON CONFLICT(session_id) DO UPDATE SET status = 'refunded', note = 'refunded', updated_at = excluded.updated_at`).bind(
				session.id, paymentIntentId, email ? await emailHash(email) : null,
				Number.isSafeInteger(session.amount_total) ? session.amount_total : null,
				typeof session.currency === 'string' ? session.currency.toLowerCase() : null,
				createdSec, nowSec
			).run();
			if (!res?.success) throw new Error('failed to insert refunded session');
			return {updated: true, sessionId: session.id};
		}
	}
	return {updated: false};
}

export async function handleProWebhook(request, env, ctx) {
	if (request.method !== 'POST') return jsonAnswer({error: 'method not allowed'}, 405);
	// Without its configuration the endpoint answers 503, so Stripe keeps the event and retries it for three days.
	if (!env?.FEEDBACK_DB || !env?.STRIPE_WEBHOOK_SECRET || !proPaymentLinks(env).length) return jsonAnswer({error: 'webhook unavailable'}, 503);
	const bodyRead = await readBoundedBytes(request, 65536);
	if (bodyRead.tooLarge) return jsonAnswer({error: 'payload too large'}, 413);
	const nowSec = nowSecFor(env);
	const verified = await verifyStripeWebhookSignature(bodyRead.bytes, request.headers.get('stripe-signature') || '', env.STRIPE_WEBHOOK_SECRET, nowSec);
	if (!verified) return jsonAnswer({error: 'invalid signature'}, 400);

	let event;
	try {
		event = JSON.parse(decoder.decode(bodyRead.bytes));
	} catch (_) {
		return jsonAnswer({error: 'invalid JSON'}, 400);
	}
	if (!event || typeof event !== 'object' || typeof event.type !== 'string') return jsonAnswer({error: 'invalid event'}, 400);
	const mustLive = expectedLivemode(env);
	if (mustLive !== null && typeof event.livemode === 'boolean' && event.livemode !== mustLive) return jsonAnswer({error: 'livemode mismatch'}, 400);

	try {
		if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
			const session = event.data?.object;
			if (!session || typeof session.id !== 'string' || !session.id.startsWith('cs_')) return jsonAnswer({error: 'invalid session'}, 400);
			if (!isProSession(session, env)) return jsonAnswer({received: true, ignored: true});
			if (session.payment_status !== 'paid') return jsonAnswer({received: true, pending: true});
			await ensureProSchema(env.FEEDBACK_DB);
			const stored = await recordPaidSession(env.FEEDBACK_DB, session, env, nowSec);
			if (stored.status === 'paid' && !stored.receipt_norm && stored.payment_intent_id)
				await afterAnswer(ctx, () => storeReceiptNumber(env.FEEDBACK_DB, stored.session_id, stored.payment_intent_id, env, nowSec));
			return jsonAnswer({received: true, status: stored.status});
		}
		if (event.type === 'charge.refunded') {
			const charge = event.data?.object;
			const refunded = charge && (charge.refunded === true || Number(charge.amount_refunded) > 0);
			const pi = paymentIntentOf(charge);
			if (refunded && pi) {
				await ensureProSchema(env.FEEDBACK_DB);
				await recordRefundByPaymentIntent(env.FEEDBACK_DB, pi, env, nowSec);
			}
			return jsonAnswer({received: true});
		}
		return jsonAnswer({received: true, ignored: true});
	} catch (_) {
		return jsonAnswer({error: 'webhook temporary failure'}, 503);
	}
}

function isPrefetchRequest(request) {
	const purpose = (request.headers.get('purpose') || request.headers.get('sec-purpose') || request.headers.get('x-moz') || '').toLowerCase();
	return purpose.includes('prefetch') || purpose.includes('preview') || purpose.includes('prerender');
}

// The thanks page, built from the site's own standalone page (sync-return.html): its ground, its plain text, the license in a
// row box, and its choice boxes with mono upper-case labels. Its script and style carry a fresh
// nonce, so nothing else runs on it.
function renderProPage({lines = [], license = '', status = 200}) {
	const nonceBytes = new Uint8Array(16);
	crypto.getRandomValues(nonceBytes);
	const nonce = toBase64Url(nonceBytes);
	const body = lines.map(line => '<p>' + htmlEscape(line) + '</p>').join('');
	const key = license ? '<pre id="key">' + htmlEscape(license) + '</pre><button type="button" id="copy">copy license key</button>' : '';
	const script = license ? `<script nonce="${nonce}">
(() => {
  const license = ${scriptJson(license)}, copy = document.getElementById('copy');
  try { localStorage.setItem('rapier:pro:license', license); } catch (_) {}
  try { const channel = new BroadcastChannel('rapier:pro'); channel.postMessage({type: 'rapier:pro-license', license}); channel.close(); } catch (_) {}
  try { history.replaceState(null, '', '/pro/thanks'); } catch (_) {}
  copy.addEventListener('click', () => navigator.clipboard.writeText(license).then(() => { copy.textContent = 'copied'; }, () => {
    const range = document.createRange(); range.selectNodeContents(document.getElementById('key'));
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }));
})();
</script>` : '';
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Rapier Pro</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; --ink: #000; --page: #fff; --row: color-mix(in srgb, var(--ink) 10%, var(--page)); }
@media (prefers-color-scheme: dark) { :root { --ink: #fff; --page: #000; } }
html, body { margin: 0; background: var(--page); color: var(--ink); font: 16px/1.4 system-ui, sans-serif; }
main { max-width: 36rem; margin: 0 auto; padding: 32px 16px; }
p { margin: 0 0 16px; }
pre { margin: 0 0 6px; padding: 16px; background: var(--row); font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-all; user-select: all; }
a, button { display: flex; align-items: center; width: 100%; box-sizing: border-box; min-height: 52px; margin: 0 0 6px; padding: 0 16px; border: 0; background: var(--row); color: var(--ink); text-decoration: none; cursor: pointer;
  font: 14px/1 ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: .08em; }
a:hover, button:hover { background: color-mix(in srgb, var(--ink) 18%, var(--page)); }
a:focus-visible, button:focus-visible { outline: none; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: .2em; }
</style>
</head>
<body>
<main>${body}${key}<a href="/">open rapier</a></main>
${script}
</body>
</html>`;
	const headers = {
		'content-type': 'text/html; charset=utf-8',
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
		'referrer-policy': 'no-referrer',
		'x-robots-tag': 'noindex, nofollow, noarchive',
		'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
	};
	return new Response(html, {status, headers});
}

const WORDS = Object.freeze({
	missing: ['Open Rapier and choose Restore purchase.'],
	waiting: ['The payment is still confirming. Reload this page in a moment.'],
	notFound: ['No payment matches this page. Open Rapier and choose Restore purchase.'],
	refunded: ['This purchase was refunded.'],
	reconcile: ['Your payment arrived. Email hello@rapier.website with your receipt to unlock Rapier Pro.'],
	shown: ['Rapier Pro is unlocked where this page first opened. To unlock another browser, choose Restore purchase in Rapier.'],
	unlocked: ['Rapier Pro is unlocked.'],
});

export async function handleProThanks(request, env, ctx) {
	const method = request.method.toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return jsonAnswer({error: 'method not allowed'}, 405);
	// A HEAD or a link preview never spends the one showing of the license.
	if (method === 'HEAD' || isPrefetchRequest(request)) return new Response(null, {status: 204, headers: {'cache-control': 'no-store'}});

	const sessionId = (new URL(request.url).searchParams.get('session_id') || '').trim();
	if (!/^cs_(?:live|test)_[A-Za-z0-9]{10,200}$/.test(sessionId)) return renderProPage({lines: WORDS.missing, status: 400});
	if (!env?.FEEDBACK_DB || !env?.PRO_LICENSE_SIGNING_KEY || !proPaymentLinks(env).length) return renderProPage({lines: WORDS.waiting, status: 503});

	const nowSec = nowSecFor(env);
	try {
		await ensureProSchema(env.FEEDBACK_DB);
		let row = await env.FEEDBACK_DB.prepare('SELECT session_id, payment_intent_id, receipt_norm, status, paid_at, thanks_shown_at FROM pro_purchases WHERE session_id = ?')
			.bind(sessionId).first();
		if (!row) {
			// The buyer is here before the webhook: Stripe itself says whether this session is paid.
			if (!env.STRIPE_SECRET_KEY) return renderProPage({lines: WORDS.waiting, status: 503});
			const stripeRes = await fetchStripeJson('/v1/checkout/sessions/' + encodeURIComponent(sessionId), env);
			if (stripeRes.notFound || !stripeRes.data || !isProSession(stripeRes.data, env)) return renderProPage({lines: WORDS.notFound, status: 400});
			if (stripeRes.data.payment_status !== 'paid') return renderProPage({lines: WORDS.waiting, status: 202});
			row = await recordPaidSession(env.FEEDBACK_DB, stripeRes.data, env, nowSec);
		}
		if (row.status === 'refunded') return renderProPage({lines: WORDS.refunded, status: 403});
		if (row.status !== 'paid') return renderProPage({lines: WORDS.reconcile, status: 202});

		if (row.thanks_shown_at != null) return renderProPage({lines: WORDS.shown});
		// The license and its page are made before the one showing is spent, so a signing failure spends nothing and the
		// buyer's reload shows it.
		const license = await signProLicense(row.session_id, row.paid_at, env.PRO_LICENSE_SIGNING_KEY);
		const shownPage = renderProPage({lines: WORDS.unlocked, license});
		// The claim is the showing's one linearization point: exactly one request's UPDATE changes the row, for the same
		// purchase, still paid and still unshown, and RETURNING says whose it was. No random stamp decides ownership.
		const claimed = await env.FEEDBACK_DB.prepare(
			"UPDATE pro_purchases SET thanks_shown_at = ?, updated_at = ? WHERE session_id = ? AND paid_at = ? AND status = 'paid' AND thanks_shown_at IS NULL RETURNING session_id, paid_at"
		).bind(nowSec, nowSec, row.session_id, row.paid_at).first();
		if (!claimed || claimed.session_id !== row.session_id || claimed.paid_at !== row.paid_at) {
			// Someone else's claim, or a refund or settlement that landed after the read above: say which.
			const now = await env.FEEDBACK_DB.prepare('SELECT status, thanks_shown_at FROM pro_purchases WHERE session_id = ?').bind(sessionId).first();
			if (now?.status === 'refunded') return renderProPage({lines: WORDS.refunded, status: 403});
			if (now && now.status !== 'paid') return renderProPage({lines: WORDS.reconcile, status: 202});
			if (now?.thanks_shown_at != null) return renderProPage({lines: WORDS.shown});
			throw new Error('thanks claim not confirmed');
		}
		// The key goes back now: the one showing is spent, so nothing optional may hold its response. The receipt number is
		// fetched after the answer, under the Worker's lifetime (afterAnswer), and its failure never touches the page.
		if (!row.receipt_norm && row.payment_intent_id)
			await afterAnswer(ctx, () => storeReceiptNumber(env.FEEDBACK_DB, row.session_id, row.payment_intent_id, env, nowSec));
		return shownPage;
	} catch (_) {
		return renderProPage({lines: WORDS.waiting, status: 503});
	}
}

// One attempt counted for the caller's network and one for the email, in an hour's bucket, before anything is looked up.
// Both identities are digests: no address and no email is stored.
async function admitRestore(db, request, email, nowSec, ctx) {
	const bucket = Math.floor(nowSec / RESTORE_WINDOW_SEC);
	const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
	const ipId = await sha256Hex(bucket + '|pro-restore-ip|' + ip);
	const emailId = await sha256Hex(bucket + '|pro-restore-email|' + email);
	const bump = 'INSERT INTO pro_restore_rate(bucket, identity, count) VALUES (?, ?, 1) ON CONFLICT(bucket, identity) DO UPDATE SET count = count + 1';
	const read = 'SELECT identity, count FROM pro_restore_rate WHERE bucket = ? AND identity IN (?, ?)';
	const [a, b, counts] = await db.batch([
		db.prepare(bump).bind(bucket, ipId),
		db.prepare(bump).bind(bucket, emailId),
		db.prepare(read).bind(bucket, ipId, emailId),
	]);
	if (!a?.success || !b?.success || !counts?.success) throw new Error('restore admission not confirmed');
	const count = id => Number(counts.results?.find(row => row.identity === id)?.count || 0);
	await afterAnswer(ctx, () => db.prepare('DELETE FROM pro_restore_rate WHERE bucket < ?').bind(bucket - 1).run());
	return count(ipId) <= RESTORE_LIMIT_IP && count(emailId) <= RESTORE_LIMIT_EMAIL;
}

// Restore from what the buyer already has: the email and the receipt number on Stripe's receipt. A match answers the same
// signed license the thanks page showed.
export async function handleProRestore(request, env, ctx) {
	if (request.method !== 'POST') return jsonAnswer({error: 'method not allowed'}, 405);
	if (request.headers.get('origin') !== ORIGIN) return jsonAnswer({error: 'origin denied'}, 403);
	if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return jsonAnswer({error: 'expected JSON'}, 415);
	const bodyRead = await readBoundedBytes(request, 2048);
	if (bodyRead.tooLarge) return jsonAnswer({error: 'request too large'}, 413);
	let payload;
	try { payload = JSON.parse(decoder.decode(bodyRead.bytes)); } catch (_) { payload = null; }
	const email = normalizeEmail(payload?.email), receipt = normalizeReceipt(payload?.receipt);
	if (!email || !receipt) return jsonAnswer({error: 'missing'}, 400);
	if (!env?.FEEDBACK_DB || !env?.PRO_LICENSE_SIGNING_KEY) return jsonAnswer({error: 'unavailable'}, 503);

	const nowSec = nowSecFor(env);
	try {
		await ensureProSchema(env.FEEDBACK_DB);
		if (!await admitRestore(env.FEEDBACK_DB, request, email, nowSec, ctx)) return jsonAnswer({error: 'limited'}, 429);
		const rows = (await env.FEEDBACK_DB.prepare(
			"SELECT session_id, payment_intent_id, receipt_norm, paid_at FROM pro_purchases WHERE email_hash = ? AND status = 'paid' ORDER BY paid_at DESC LIMIT 5"
		).bind(await emailHash(email)).all())?.results || [];
		let match = rows.find(row => sameText(row.receipt_norm, receipt));
		// A purchase recorded before Stripe sent its receipt: the number is read now, once, and kept.
		for (const row of rows) {
			if (match) break;
			if (row.receipt_norm || !row.payment_intent_id) continue;
			if (sameText(await storeReceiptNumber(env.FEEDBACK_DB, row.session_id, row.payment_intent_id, env, nowSec), receipt)) match = row;
		}
		if (!match) return jsonAnswer({error: 'no match'}, 404);
		const license = await signProLicense(match.session_id, match.paid_at, env.PRO_LICENSE_SIGNING_KEY);
		// Issuance's linearization point: the matched purchase is read again just before the answer, still paid and the same
		// purchase. A refund committed before this read issues nothing (the receipt read above may have waited on Stripe); one
		// committed after it is a license issued before the refund, as a browser already unlocked keeps working offline.
		const still = await env.FEEDBACK_DB.prepare("SELECT paid_at FROM pro_purchases WHERE session_id = ? AND status = 'paid'").bind(match.session_id).first();
		if (!still || still.paid_at !== match.paid_at) return jsonAnswer({error: 'no match'}, 404);
		return jsonAnswer({license});
	} catch (_) {
		return jsonAnswer({error: 'unavailable'}, 503);
	}
}

export async function receivePro(request, env, ctx) {
	const url = new URL(request.url);
	const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
	try {
		if (path === '/api/pro/webhook') return await handleProWebhook(request, env, ctx);
		if (path === '/api/pro/restore') return await handleProRestore(request, env, ctx);
		if (path === '/pro/thanks') return await handleProThanks(request, env, ctx);
	} catch (_) {
		return jsonAnswer({error: 'unavailable'}, 503);
	}
	return null;
}
