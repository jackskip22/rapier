// SPDX-License-Identifier: AGPL-3.0-only

const ORIGIN = 'https://rapier.website';
const PRODUCT_ID = 'rapier-web-pro';
const LICENSE_PREFIX = 'RPRO1';
const DEVICE_LICENSE_PREFIX = 'RPRO2';
const EXPECTED_CURRENCY = 'usd';
const WEBHOOK_TOLERANCE_SEC = 300;

export const PRO_PRODUCTS = Object.freeze({
	'rapier-web-pro': Object.freeze({
		name: 'Rapier Pro', where: 'on rapier.website', platform: 'web', cents: 500, minCents: 500,
		free: 'Rapier is free on rapier.website.',
		holds: 'The lifetime Pro purchase is paid once and helps to support development of Rapier. It adds a default document font, personal starters, passages and styles, full Compare, sentence focus, reading time and typewriter scrolling.',
		close: 'Everything stays on your device.',
	}),
	'watercolor-windows-pro': Object.freeze({
		app: 'Watercolor', scheme: 'rapier-pro-watercolor', name: 'Watercolor Pro', where: 'for Windows', platform: 'windows', cents: 500, minCents: 500,
		free: 'Watercolor is free in the Microsoft Store, with seven colors, five brushes, undo and redo, and JPEG XL saving.',
		holds: 'The lifetime Pro purchase is paid once and helps to support development of the app. It adds every color, brush, tool and save format, plus saved palettes and time-lapse video.',
		close: 'Painting happens on your computer.',
	}),
	'jpegxl-converter-windows': Object.freeze({
		app: 'JPEG XL Converter', scheme: 'rapier-pro-jpegxl', name: 'JPEG XL Converter Archive', where: 'for Windows', platform: 'windows', cents: 100, minCents: 100,
		free: 'JPEG XL Converter is free, and every single-file conversion and effort level is free.',
		holds: 'The lifetime Pro purchase is paid once and helps to support development of the app. It converts whole folders of pictures, moves each original to the Recycle Bin only after its JPEG XL has been read back and checked, and adds copy review, smaller JPEGs and HDR share copies.',
		close: 'Conversion happens locally.',
	}),
	'opus-converter-windows': Object.freeze({
		app: 'Opus Converter', scheme: 'rapier-pro-opus', name: 'Opus Converter Pro', where: 'for Windows', platform: 'windows', cents: 100, minCents: 100,
		free: 'Opus and Opus to MP3 are free.',
		holds: 'The lifetime Pro purchase is paid once and helps to support development of the app. It adds saving as AAC, FLAC or WAV, and MP3 from formats other than Opus, plus metadata editing and trimming without converting.',
		close: 'Conversion happens locally. Saved or shared media goes only to the destination you choose.',
	}),
	'video-shrinker-windows': Object.freeze({
		app: 'Video Shrinker', scheme: 'rapier-pro-video', name: 'Video Shrinker Pro', where: 'for Windows', platform: 'windows', cents: 100, minCents: 100,
		free: 'Video Shrinker is free for compressing and converting video to MP4, MOV, WebM, MKV, TS and animated JPEG XL.',
		holds: 'The lifetime Pro purchase is paid once and helps to support development of the app. It adds trimming, metadata editing, audio formats and custom audio.',
		close: 'Everything happens on your computer.',
	}),
});
export const PRO_PRODUCT_IDS = Object.freeze(Object.keys(PRO_PRODUCTS));
const isProduct = id => typeof id === 'string' && Object.hasOwn(PRO_PRODUCTS, id);
export const isDeviceProduct = id => isProduct(id) && PRO_PRODUCTS[id].platform === 'windows';
export const isDevice = value => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
const DEVICE_LIMIT = 2;
export const deviceTermsWords = product => 'This one-time purchase is intended to be as simple and reliable as possible. Your code works offline and unlocks '
	+ PRO_PRODUCTS[product].app + ' for one Windows device ID. If you reinstall Windows or get a new computer, you can press "Restore Purchase" to request one additional unlock code. '
	+ 'After that, no more codes can be generated from that purchase. If you experience any issues with the app itself, please email hello@rapier.website and it will be fixed.';
export const proPriceWords = (product, configured) => {
	if (typeof configured === 'string' && /^\$\d{1,3}(?:\.\d\d)?$/.test(configured)) return configured;
	const cents = PRO_PRODUCTS[product]?.cents;
	if (!Number.isSafeInteger(cents)) return '';
	return cents % 100 === 0 ? '$' + cents / 100 : '$' + (cents / 100).toFixed(2);
};
const RESTORE_WINDOW_SEC = 3600;
const RESTORE_LIMIT_IP = 10;
const RESTORE_LIMIT_EMAIL = 5;
const PKCS8_ED25519_PREFIX = new Uint8Array([
	0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
	0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

export const PRO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pro_purchases (
  session_id TEXT PRIMARY KEY,
  payment_intent_id TEXT,
  email_hash TEXT,
  receipt_norm TEXT,
  amount_total INTEGER,
  currency TEXT,
  status TEXT NOT NULL CHECK (status IN ('paid', 'reconcile', 'refunded')),
  product TEXT NOT NULL DEFAULT 'rapier-web-pro',
  note TEXT,
  paid_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  thanks_shown_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_pro_purchases_email ON pro_purchases(email_hash, status, paid_at DESC);
CREATE INDEX IF NOT EXISTS idx_pro_purchases_pi ON pro_purchases(payment_intent_id);
CREATE TABLE IF NOT EXISTS pro_activations (
  session_id TEXT NOT NULL,
  device TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(session_id, device)
);
CREATE TABLE IF NOT EXISTS pro_restore_rate (
  bucket INTEGER NOT NULL,
  identity TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (bucket, identity)
);
`.trim();

const PRO_SCHEMA_STATEMENTS = PRO_SCHEMA_SQL.split(';\n').map(s => s.trim()).filter(Boolean);
const PRO_PRODUCT_COLUMN_SQL = "ALTER TABLE pro_purchases ADD COLUMN product TEXT NOT NULL DEFAULT 'rapier-web-pro'";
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

export const emailHash = email => sha256Hex('rapier-pro-email|' + email);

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
	const hasProduct = await db.prepare("SELECT 1 AS found FROM pragma_table_info('pro_purchases') WHERE name = ?").bind('product').first();
	if (!hasProduct) await db.prepare(PRO_PRODUCT_COLUMN_SQL).bind().run();
	initializedDbs.add(db);
}

function parseSigningKeyBytes(secret) {
	if (typeof secret !== 'string' || !secret.trim()) return null;
	const clean = secret.trim();
	if (clean.includes('BEGIN PRIVATE KEY')) {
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

export async function signProLicense(sessionId, paidAtSec, signingSecret, product = PRODUCT_ID, device = '') {
	if (typeof sessionId !== 'string' || !sessionId) throw new Error('missing session id');
	if (!isProduct(product)) throw new Error('unknown product');
	const bound = isDeviceProduct(product);
	if (bound && !isDevice(device)) throw new Error('missing device');
	const iat = Number.isSafeInteger(paidAtSec) && paidAtSec > 0 ? paidAtSec : Math.floor(Date.now() / 1000);
	const sessionTag = (await sha256Hex(sessionId)).slice(0, 32);
	const payload = bound ? {v: 2, p: product, s: sessionTag, d: device, iat} : {v: 1, p: product, s: sessionTag, iat};
	const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
	const message = (bound ? DEVICE_LICENSE_PREFIX : LICENSE_PREFIX) + '.' + payloadB64;
	const key = await importSigningKey(signingSecret);
	const sigBuffer = await crypto.subtle.sign({name: 'Ed25519'}, key, encoder.encode(message));
	return message + '.' + toBase64Url(new Uint8Array(sigBuffer));
}

export async function verifyProLicense(token, publicKeyB64Url, product, device) {
	try {
		if (typeof token !== 'string' || typeof publicKeyB64Url !== 'string') return null;
		const clean = token.trim();
		if (!clean || clean.length > 512) return null;
		const parts = clean.split('.');
		if (parts.length !== 3 || (parts[0] !== LICENSE_PREFIX && parts[0] !== DEVICE_LICENSE_PREFIX)) return null;
		const payloadBytes = fromBase64Url(parts[1]);
		const sigBytes = fromBase64Url(parts[2]);
		const pubBytes = fromBase64Url(publicKeyB64Url.trim());
		if (!payloadBytes || !sigBytes || sigBytes.length !== 64 || !pubBytes || pubBytes.length !== 32) return null;
		const key = await crypto.subtle.importKey('raw', pubBytes, {name: 'Ed25519'}, false, ['verify']);
		const valid = await crypto.subtle.verify({name: 'Ed25519'}, key, sigBytes, encoder.encode(parts[0] + '.' + parts[1]));
		if (!valid) return null;
		const data = JSON.parse(decoder.decode(payloadBytes));
		if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
		if (!isProduct(data.p) || (product !== undefined && data.p !== product)) return null;
		if (isDeviceProduct(data.p)) {
			if (parts[0] !== DEVICE_LICENSE_PREFIX || data.v !== 2 || !isDevice(data.d) || Object.keys(data).join() !== 'v,p,s,d,iat') return null;
			if (device !== undefined && data.d !== device) return null;
		} else if (parts[0] !== LICENSE_PREFIX || data.v !== 1 || Object.hasOwn(data, 'd')) return null;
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

const linkConfigCache = new Map();
const plinkIds = text => String(text || '').split(',').map(id => id.trim()).filter(id => /^plink_[A-Za-z0-9]{6,200}$/.test(id));
function buyUrlOf(text) {
	try {
		const url = new URL(String(text || ''));
		return url.protocol === 'https:' && url.hostname === 'buy.stripe.com' && !url.username && !url.password && !url.port ? url.href : '';
	} catch (_) { return ''; }
}
export function proLinkConfig(env) {
	const raw = String(env?.PRO_PAYMENT_LINKS || ''), legacy = String(env?.PRO_PAYMENT_LINK || '');
	const cacheKey = raw + '\n' + legacy;
	const cached = linkConfigCache.get(cacheKey);
	if (cached) return cached;
	const out = {};
	const add = (product, ids, url, price) => {
		if (!isProduct(product) || !ids.length) return;
		const held = out[product] || (out[product] = {ids: [], url: '', price: ''});
		for (const id of ids) if (!held.ids.includes(id)) held.ids.push(id);
		if (url && !held.url) held.url = url;
		if (price && !held.price) held.price = price;
	};
	if (raw.trim()) {
		let map = null;
		try { map = JSON.parse(raw); } catch (_) { map = null; }
		if (map && typeof map === 'object' && !Array.isArray(map)) {
			for (const [product, value] of Object.entries(map)) {
				if (typeof value === 'string') add(product, plinkIds(value), '', '');
				else if (value && typeof value === 'object') add(product, plinkIds(value.link ?? value.links), buyUrlOf(value.url), proPriceWords('', value.price));
			}
		}
	}
	add(PRODUCT_ID, plinkIds(legacy), '', '');
	if (linkConfigCache.size >= 8) linkConfigCache.clear();
	linkConfigCache.set(cacheKey, out);
	return out;
}
const anyProLink = env => Object.keys(proLinkConfig(env)).length > 0;
function productOfSession(session, env) {
	if (typeof session?.payment_link !== 'string') return null;
	for (const [product, held] of Object.entries(proLinkConfig(env))) if (held.ids.includes(session.payment_link)) return product;
	return null;
}

async function classifyPaidSession(session, env, product) {
	const reasons = [];
	const mustLive = expectedLivemode(env);
	if (mustLive !== null && typeof session.livemode === 'boolean' && session.livemode !== mustLive) reasons.push('livemode_mismatch');
	if (session.mode && session.mode !== 'payment') reasons.push('unexpected_mode:' + String(session.mode));
	const priced = session.currency_conversion && typeof session.currency_conversion.source_currency === 'string'
		? {currency: session.currency_conversion.source_currency, amount_total: session.currency_conversion.amount_total} : session;
	const currency = typeof priced.currency === 'string' ? priced.currency.toLowerCase() : '';
	if (currency !== EXPECTED_CURRENCY) reasons.push('unexpected_currency:' + currency);
	const amount = Number(priced.amount_total);
	if (!Number.isSafeInteger(amount) || amount < PRO_PRODUCTS[product].minCents) reasons.push('unexpected_amount:' + String(session.amount_total));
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

async function recordPaidSession(db, session, env, nowSec, product) {
	const sessionId = String(session.id || '');
	const createdSec = Number.isSafeInteger(session.created) && session.created > 0 ? session.created : nowSec;
	const facts = await classifyPaidSession(session, env, product);
	const upsertSql = `INSERT INTO pro_purchases (
		session_id, payment_intent_id, email_hash, amount_total, currency,
		status, note, paid_at, updated_at, product
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
	const lookupSql = `SELECT session_id, payment_intent_id, receipt_norm, status, note, paid_at, thanks_shown_at, product
		FROM pro_purchases WHERE session_id = ?`;
	const device = isDeviceProduct(product) && isDevice(session.client_reference_id) ? session.client_reference_id : '';
	const statements = [db.prepare(upsertSql).bind(sessionId, facts.paymentIntentId, facts.emailHash, facts.amountTotal, facts.currency,
		facts.status, facts.note, createdSec, nowSec, product)];
	if (device) statements.push(db.prepare(FIRST_ACTIVATION_SQL).bind(sessionId, device, nowSec, sessionId));
	statements.push(db.prepare(lookupSql).bind(sessionId));
	const results = await db.batch(statements);
	const write = results[0], read = results[results.length - 1];
	if (!write?.success || !read?.success || !read.results?.[0]) throw new Error('failed to persist pro purchase');
	return read.results[0];
}

const FIRST_ACTIVATION_SQL = `INSERT OR IGNORE INTO pro_activations (session_id, device, created_at)
	SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM pro_activations WHERE session_id = ?)`;
const NEXT_ACTIVATION_SQL = `INSERT OR IGNORE INTO pro_activations (session_id, device, created_at)
	SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM pro_activations WHERE session_id = ?) < ${DEVICE_LIMIT}`;
const DEVICES_SQL = 'SELECT device FROM pro_activations WHERE session_id = ? ORDER BY created_at, rowid';
const devicesOf = async (db, sessionId) => ((await db.prepare(DEVICES_SQL).bind(sessionId).all())?.results || []).map(row => row.device);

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
	if (env?.STRIPE_SECRET_KEY) {
		const list = await fetchStripeJson('/v1/checkout/sessions?payment_intent=' + encodeURIComponent(paymentIntentId) + '&limit=1', env);
		const session = list.data?.data?.[0];
		const product = session?.id ? productOfSession(session, env) : null;
		if (product) {
			const email = normalizeEmail(session.customer_details?.email || session.customer_email || '');
			const createdSec = Number.isSafeInteger(session.created) && session.created > 0 ? session.created : nowSec;
			const res = await db.prepare(`INSERT INTO pro_purchases (
				session_id, payment_intent_id, email_hash, amount_total, currency,
				status, note, paid_at, updated_at, product
			) VALUES (?, ?, ?, ?, ?, 'refunded', 'refunded', ?, ?, ?)
			ON CONFLICT(session_id) DO UPDATE SET status = 'refunded', note = 'refunded', updated_at = excluded.updated_at`).bind(
				session.id, paymentIntentId, email ? await emailHash(email) : null,
				Number.isSafeInteger(session.amount_total) ? session.amount_total : null,
				typeof session.currency === 'string' ? session.currency.toLowerCase() : null,
				createdSec, nowSec, product
			).run();
			if (!res?.success) throw new Error('failed to insert refunded session');
			return {updated: true, sessionId: session.id};
		}
	}
	return {updated: false};
}

export async function handleProWebhook(request, env, ctx) {
	if (request.method !== 'POST') return jsonAnswer({error: 'method not allowed'}, 405);
	if (!env?.FEEDBACK_DB || !env?.STRIPE_WEBHOOK_SECRET || !anyProLink(env)) return jsonAnswer({error: 'webhook unavailable'}, 503);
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
			const product = productOfSession(session, env);
			if (!product) return jsonAnswer({received: true, ignored: true});
			if (session.payment_status !== 'paid') return jsonAnswer({received: true, pending: true});
			await ensureProSchema(env.FEEDBACK_DB);
			const stored = await recordPaidSession(env.FEEDBACK_DB, session, env, nowSec, product);
			if (stored.status === 'paid' && !stored.receipt_norm && stored.payment_intent_id)
				await afterAnswer(ctx, () => storeReceiptNumber(env.FEEDBACK_DB, stored.session_id, stored.payment_intent_id, env, nowSec));
			return jsonAnswer({received: true, status: stored.status});
		}
		if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
			const charge = event.data?.object;
			const refunded = charge && (event.type === 'charge.dispute.created' || charge.refunded === true || Number(charge.amount_refunded) > 0);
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

const PAGE_CSS = `
:root { color-scheme: light dark; --ink: #000; --page: #fff; --row: color-mix(in srgb, var(--ink) 10%, var(--page)); --soft: color-mix(in srgb, var(--ink) 62%, var(--page)); }
@media (prefers-color-scheme: dark) { :root { --ink: #fff; --page: #000; } }
html, body { margin: 0; background: var(--page); color: var(--ink); font: 16px/1.4 system-ui, sans-serif; }
[hidden] { display: none !important; }
main { max-width: 36rem; margin: 0 auto; padding: 32px 16px; }
h1 { margin: 0 0 16px; font: 600 28px/1.15 system-ui, sans-serif; }
h2 { margin: 0 0 4px; font: 600 20px/1.2 system-ui, sans-serif; }
p { margin: 0 0 16px; }
.where, .price, label { margin: 0 0 12px; color: var(--soft); font: 12px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: .08em; }
label { display: block; margin: 12px 0 6px; }
section { margin: 0 0 32px; padding: 16px; background: var(--row); }
section:target { outline: 3px solid var(--ink); outline-offset: -3px; }
pre { margin: 0 0 6px; padding: 16px; background: var(--row); font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; white-space: pre-wrap; word-break: break-all; user-select: all; }
section pre { background: var(--page); }
input { display: block; width: 100%; box-sizing: border-box; min-height: 52px; margin: 0 0 6px; padding: 0 16px; border: 0; background: var(--page); color: var(--ink); font: 16px/1 ui-monospace, SFMono-Regular, Menlo, monospace; }
a, button { display: flex; align-items: center; width: 100%; box-sizing: border-box; min-height: 52px; margin: 0 0 6px; padding: 0 16px; border: 0; background: var(--row); color: var(--ink); text-decoration: none; cursor: pointer;
  font: 14px/1 ui-monospace, SFMono-Regular, Menlo, monospace; text-transform: uppercase; letter-spacing: .08em; }
section a, section button { background: var(--page); }
a:hover, button:hover { background: color-mix(in srgb, var(--ink) 18%, var(--page)); }
a:focus-visible, button:focus-visible, input:focus-visible { outline: none; text-decoration: underline; text-decoration-thickness: 3px; text-underline-offset: .2em; }
p a { display: inline; width: auto; min-height: 0; margin: 0; padding: 0; background: none; text-transform: none; letter-spacing: 0; font: inherit; text-decoration: underline; }
`;

function pageShell({title, description = '', nonce, body, script = '', index = false, canonical = '', formAction = "'none'", referrer = ''}) {
	const meta = (description ? `<meta name="description" content="${htmlEscape(description)}">` : '')
		+ (canonical ? `<link rel="canonical" href="${htmlEscape(canonical)}">` : '')
		+ (index ? '' : '<meta name="robots" content="noindex">');
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${meta}
<title>${htmlEscape(title)}</title>
<style nonce="${nonce}">${PAGE_CSS}</style>
</head>
<body>
<main>${body}</main>
${script}
</body>
</html>`;
	const headers = {
		'content-type': 'text/html; charset=utf-8',
		'x-content-type-options': 'nosniff',
		'referrer-policy': referrer || (index ? 'strict-origin-when-cross-origin' : 'no-referrer'),
		'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action ${formAction}; frame-ancestors 'none'`,
	};
	return {html, headers};
}

const newNonce = () => {
	const bytes = new Uint8Array(16);
	crypto.getRandomValues(bytes);
	return toBase64Url(bytes);
};

function renderProPage({lines = [], license = '', product = PRODUCT_ID, links = [{href: '/', label: 'open rapier'}], status = 200, path = '/pro/thanks'}) {
	const nonce = newNonce();
	const windows = PRO_PRODUCTS[product]?.platform === 'windows';
	const body = lines.map(line => '<p>' + htmlEscape(line) + '</p>').join('')
		+ (license && windows ? '<a id="unlock" href="' + PRO_PRODUCTS[product].scheme + ':' + htmlEscape(license) + '">unlock in the app</a>' : '')
		+ (license ? '<pre id="key">' + htmlEscape(license) + '</pre><button type="button" id="copy" hidden>copy</button>' : '')
		+ links.map(link => '<a href="' + htmlEscape(link.href) + '">' + htmlEscape(link.label) + '</a>').join('');
	const script = license ? `<script nonce="${nonce}">
(() => {
  const license = ${scriptJson(license)}, copy = document.getElementById('copy'), web = ${windows ? 'false' : 'true'};
  if (web) {
    try { localStorage.setItem('rapier:pro:license', license); } catch (_) {}
    try { const channel = new BroadcastChannel('rapier:pro'); channel.postMessage({type: 'rapier:pro-license', license}); channel.close(); } catch (_) {}
  }
  try { history.replaceState(null, '', ${scriptJson(path)}); } catch (_) {}
  copy.hidden = false;
  copy.addEventListener('click', () => navigator.clipboard.writeText(license).then(() => { copy.textContent = 'copied'; }, () => {
    const range = document.createRange(); range.selectNodeContents(document.getElementById('key'));
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }));
})();
</script>` : '';
	const {html, headers} = pageShell({title: PRO_PRODUCTS[product]?.name || 'Rapier Pro', nonce, body, script});
	return new Response(html, {status, headers: {...headers, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow, noarchive'}});
}

const productName = product => (PRO_PRODUCTS[product] || PRO_PRODUCTS[PRODUCT_ID]).name;
const WORDS = Object.freeze({
	missing: ['Open Rapier and choose Restore purchase.'],
	waiting: ['The payment is still confirming. Reload this page in a moment.'],
	notFound: ['No payment matches this page. Open Rapier and choose Restore purchase.'],
	refunded: ['This purchase was refunded.'],
	reconcile: product => ['Your payment arrived. Email hello@rapier.website with your receipt to unlock ' + productName(product) + '.'],
	noDevice: product => ['Your payment arrived.', 'To unlock ' + PRO_PRODUCTS[product].app + ', open it on your computer, press Restore Purchase, and enter the email you paid with and the receipt number from Stripe’s receipt.'],
	shown: product => PRO_PRODUCTS[product]?.platform === 'windows'
		? ['The code for ' + productName(product) + ' was shown once, on this page.', 'To get it again, press Restore Purchase in ' + PRO_PRODUCTS[product].app + ' and enter your email and the receipt number from Stripe.']
		: ['Rapier Pro is unlocked where this page first opened. To unlock another browser, choose Restore purchase in Rapier.'],
	unlocked: product => PRO_PRODUCTS[product]?.platform === 'windows'
		? [productName(product) + ' is yours.', 'Press Unlock in the app, or copy the code and paste it into the app on this computer.', 'Keep a copy. If it is lost, press Restore Purchase in ' + PRO_PRODUCTS[product].app + ' and enter your email and the receipt number from Stripe.']
		: [productName(product) + ' is unlocked.', 'The same code works on every computer you own. Paste it into Restore purchase in Rapier.'],
});
const shownLinks = product => PRO_PRODUCTS[product]?.platform === 'windows' ? [{href: '/pro', label: 'see the other apps'}] : undefined;

export async function handleProThanks(request, env, ctx) {
	const method = request.method.toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return jsonAnswer({error: 'method not allowed'}, 405);
	if (method === 'HEAD' || isPrefetchRequest(request)) return new Response(null, {status: 204, headers: {'cache-control': 'no-store'}});

	const sessionId = (new URL(request.url).searchParams.get('session_id') || '').trim();
	if (!/^cs_(?:live|test)_[A-Za-z0-9]{10,200}$/.test(sessionId)) return renderProPage({lines: WORDS.missing, status: 400});
	if (!env?.FEEDBACK_DB || !env?.PRO_LICENSE_SIGNING_KEY || !anyProLink(env)) return renderProPage({lines: WORDS.waiting, status: 503});

	const nowSec = nowSecFor(env);
	try {
		await ensureProSchema(env.FEEDBACK_DB);
		let row = await env.FEEDBACK_DB.prepare('SELECT session_id, payment_intent_id, receipt_norm, status, paid_at, thanks_shown_at, product FROM pro_purchases WHERE session_id = ?')
			.bind(sessionId).first();
		if (!row) {
			if (!env.STRIPE_SECRET_KEY) return renderProPage({lines: WORDS.waiting, status: 503});
			const stripeRes = await fetchStripeJson('/v1/checkout/sessions/' + encodeURIComponent(sessionId), env);
			const bought = stripeRes.data ? productOfSession(stripeRes.data, env) : null;
			if (stripeRes.notFound || !stripeRes.data || !bought) return renderProPage({lines: WORDS.notFound, status: 400});
			if (stripeRes.data.payment_status !== 'paid') return renderProPage({lines: WORDS.waiting, status: 202});
			row = await recordPaidSession(env.FEEDBACK_DB, stripeRes.data, env, nowSec, bought);
		}
		const product = isProduct(row.product) ? row.product : PRODUCT_ID;
		if (row.status === 'refunded') return renderProPage({lines: WORDS.refunded, status: 403});
		if (row.status !== 'paid') return renderProPage({lines: WORDS.reconcile(product), status: 202});

		if (row.thanks_shown_at != null) return renderProPage({lines: WORDS.shown(product), product, links: shownLinks(product)});
		const device = isDeviceProduct(product) ? (await devicesOf(env.FEEDBACK_DB, row.session_id))[0] || '' : '';
		if (isDeviceProduct(product) && !device) return renderProPage({lines: WORDS.noDevice(product), product, links: []});
		const license = await signProLicense(row.session_id, row.paid_at, env.PRO_LICENSE_SIGNING_KEY, product, device);
		const shownPage = renderProPage({lines: WORDS.unlocked(product), license, product,
			links: PRO_PRODUCTS[product].platform === 'windows' ? [{href: '/pro', label: 'see the other apps'}] : undefined});
		const claimed = await env.FEEDBACK_DB.prepare(
			"UPDATE pro_purchases SET thanks_shown_at = ?, updated_at = ? WHERE session_id = ? AND paid_at = ? AND status = 'paid' AND thanks_shown_at IS NULL RETURNING session_id, paid_at"
		).bind(nowSec, nowSec, row.session_id, row.paid_at).first();
		if (!claimed || claimed.session_id !== row.session_id || claimed.paid_at !== row.paid_at) {
			const now = await env.FEEDBACK_DB.prepare('SELECT status, thanks_shown_at FROM pro_purchases WHERE session_id = ?').bind(sessionId).first();
			if (now?.status === 'refunded') return renderProPage({lines: WORDS.refunded, status: 403});
			if (now && now.status !== 'paid') return renderProPage({lines: WORDS.reconcile(product), status: 202});
			if (now?.thanks_shown_at != null) return renderProPage({lines: WORDS.shown(product), product, links: shownLinks(product)});
			throw new Error('thanks claim not confirmed');
		}
		if (!row.receipt_norm && row.payment_intent_id)
			await afterAnswer(ctx, () => storeReceiptNumber(env.FEEDBACK_DB, row.session_id, row.payment_intent_id, env, nowSec));
		return shownPage;
	} catch (_) {
		return renderProPage({lines: WORDS.waiting, status: 503});
	}
}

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

export async function pruneRestoreRates(env, nowMs) {
	await env?.FEEDBACK_DB?.prepare('DELETE FROM pro_restore_rate WHERE bucket < ?').bind(Math.floor(nowMs / 1000 / RESTORE_WINDOW_SEC)).run().catch(() => {});
}

const RESTORE_MAX_LICENSES = 20;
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
			"SELECT session_id, payment_intent_id, receipt_norm, paid_at, product FROM pro_purchases WHERE email_hash = ? AND status = 'paid' ORDER BY paid_at DESC, session_id LIMIT " + RESTORE_MAX_LICENSES
		).bind(await emailHash(email)).all())?.results || [];
		let match = rows.find(row => sameText(row.receipt_norm, receipt));
		for (const row of rows) {
			if (match) break;
			if (row.receipt_norm || !row.payment_intent_id) continue;
			if (sameText(await storeReceiptNumber(env.FEEDBACK_DB, row.session_id, row.payment_intent_id, env, nowSec), receipt)) match = row;
		}
		if (!match) return jsonAnswer({error: 'no match'}, 404);
		const still = (await env.FEEDBACK_DB.prepare("SELECT session_id, paid_at FROM pro_purchases WHERE email_hash = ? AND status = 'paid'")
			.bind(await emailHash(email)).all())?.results || [];
		const live = new Map(still.map(row => [row.session_id, row.paid_at]));
		if (live.get(match.session_id) !== match.paid_at) return jsonAnswer({error: 'no match'}, 404);
		const licenses = [];
		for (const row of rows) {
			if (live.get(row.session_id) !== row.paid_at) continue;
			const product = isProduct(row.product) ? row.product : PRODUCT_ID;
			if (!isDeviceProduct(product)) {
				licenses.push({product, license: await signProLicense(row.session_id, row.paid_at, env.PRO_LICENSE_SIGNING_KEY, product)});
				continue;
			}
			for (const device of await devicesOf(env.FEEDBACK_DB, row.session_id))
				licenses.push({product, device, license: await signProLicense(row.session_id, row.paid_at, env.PRO_LICENSE_SIGNING_KEY, product, device)});
		}
		if (!licenses.length) return jsonAnswer({error: 'no match'}, 404);
		const lead = licenses.find(row => row.product === PRODUCT_ID) || licenses[0];
		return jsonAnswer({license: lead.license, licenses});
	} catch (_) {
		return jsonAnswer({error: 'unavailable'}, 503);
	}
}


const REDEEM_WORDS = Object.freeze({
	open: product => ['Enter the email you paid with and the receipt number from Stripe’s receipt.'],
	noApp: ['Open the app and press Restore Purchase there.'],
	noDevice: product => ['Press Restore Purchase in ' + PRO_PRODUCTS[product].app + ' on the computer it is for.'],
	missing: ['Enter the email you paid with and the receipt number from Stripe’s receipt.'],
	limited: ['Too many tries. Wait an hour and try again.'],
	noMatch: product => ['No purchase of ' + PRO_PRODUCTS[product].app + ' matches that email and receipt number.'],
	unavailable: ['Restore Purchase is not available right now. Try again in a moment.'],
	issued: product => [PRO_PRODUCTS[product].app + ' is yours on this computer.', 'Press Unlock in the app, or copy the code and paste it into the app.', 'Keep a copy.'],
	refused: product => [PRO_PRODUCTS[product].app + ' is already unlocked on two computers with this purchase.', deviceTermsWords(product)],
});

function renderRedeemForm(product, device, lines = REDEEM_WORDS.open(product), status = 200) {
	const nonce = newNonce();
	const body = `<h1>Restore Purchase</h1><p class="where">${htmlEscape(PRO_PRODUCTS[product].name)}</p>`
		+ `<p class="terms">${htmlEscape(deviceTermsWords(product))}</p>`
		+ lines.map(line => '<p>' + htmlEscape(line) + '</p>').join('')
		+ '<form id="redeem-form" method="post" action="/pro/redeem">'
		+ `<input type="hidden" name="product" value="${htmlEscape(product)}"><input type="hidden" name="device" value="${htmlEscape(device)}">`
		+ '<label for="redeem-email">Email</label><input id="redeem-email" name="email" type="email" autocomplete="email" required>'
		+ '<label for="redeem-receipt">Receipt number</label><input id="redeem-receipt" name="receipt" type="text" autocomplete="off" required>'
		+ '<button type="submit">restore purchase</button></form>';
	const {html, headers} = pageShell({title: 'Restore Purchase | ' + PRO_PRODUCTS[product].name, nonce, body, formAction: "'self'", referrer: 'same-origin'});
	return new Response(html, {status, headers: {...headers, 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow, noarchive'}});
}

export async function handleProRedeem(request, env, ctx) {
	const method = request.method.toUpperCase();
	if (method === 'GET' || method === 'HEAD') {
		const query = new URL(request.url).searchParams, product = query.get('product'), device = query.get('device');
		if (!isDeviceProduct(product)) return renderProPage({lines: REDEEM_WORDS.noApp, links: [{href: '/pro', label: 'see the apps'}], status: 400});
		if (!isDevice(device)) return renderProPage({lines: REDEEM_WORDS.noDevice(product), product, links: [], status: 400});
		return renderRedeemForm(product, device);
	}
	if (method !== 'POST') return jsonAnswer({error: 'method not allowed'}, 405);
	if (request.headers.get('origin') !== ORIGIN) return jsonAnswer({error: 'origin denied'}, 403);
	if (!/^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return jsonAnswer({error: 'expected a form'}, 415);
	const bodyRead = await readBoundedBytes(request, 2048);
	if (bodyRead.tooLarge) return jsonAnswer({error: 'request too large'}, 413);
	let form;
	try { form = new URLSearchParams(decoder.decode(bodyRead.bytes)); } catch (_) { form = new URLSearchParams(); }
	const product = form.get('product'), device = form.get('device');
	if (!isDeviceProduct(product)) return renderProPage({lines: REDEEM_WORDS.noApp, links: [{href: '/pro', label: 'see the apps'}], status: 400});
	if (!isDevice(device)) return renderProPage({lines: REDEEM_WORDS.noDevice(product), product, links: [], status: 400});
	const email = normalizeEmail(form.get('email')), receipt = normalizeReceipt(form.get('receipt'));
	if (!email || !receipt) return renderRedeemForm(product, device, REDEEM_WORDS.missing, 400);
	if (!env?.FEEDBACK_DB || !env?.PRO_LICENSE_SIGNING_KEY) return renderRedeemForm(product, device, REDEEM_WORDS.unavailable, 503);

	const nowSec = nowSecFor(env), db = env.FEEDBACK_DB;
	try {
		await ensureProSchema(db);
		if (!await admitRestore(db, request, email, nowSec, ctx)) return renderRedeemForm(product, device, REDEEM_WORDS.limited, 429);
		const hash = await emailHash(email);
		const rows = (await db.prepare(
			"SELECT session_id, payment_intent_id, receipt_norm, paid_at FROM pro_purchases WHERE email_hash = ? AND product = ? AND status = 'paid' ORDER BY paid_at DESC, session_id LIMIT " + RESTORE_MAX_LICENSES
		).bind(hash, product).all())?.results || [];
		let match = rows.find(row => sameText(row.receipt_norm, receipt));
		for (const row of rows) {
			if (match) break;
			if (row.receipt_norm || !row.payment_intent_id) continue;
			if (sameText(await storeReceiptNumber(db, row.session_id, row.payment_intent_id, env, nowSec), receipt)) match = row;
		}
		if (!match) return renderRedeemForm(product, device, REDEEM_WORDS.noMatch(product), 404);
		const [still, , listed] = await db.batch([
			db.prepare("SELECT paid_at FROM pro_purchases WHERE session_id = ? AND status = 'paid'").bind(match.session_id),
			db.prepare(NEXT_ACTIVATION_SQL + " AND EXISTS (SELECT 1 FROM pro_purchases WHERE session_id = ? AND status = 'paid')")
				.bind(match.session_id, device, nowSec, match.session_id, match.session_id),
			db.prepare(DEVICES_SQL).bind(match.session_id),
		]);
		if (!still?.success || !listed?.success) throw new Error('redeem not confirmed');
		if (still.results?.[0]?.paid_at !== match.paid_at) return renderRedeemForm(product, device, REDEEM_WORDS.noMatch(product), 404);
		if (!(listed.results || []).some(row => row.device === device))
			return renderProPage({lines: REDEEM_WORDS.refused(product), product, links: [], status: 403, path: '/pro/redeem'});
		const license = await signProLicense(match.session_id, match.paid_at, env.PRO_LICENSE_SIGNING_KEY, product, device);
		return renderProPage({lines: REDEEM_WORDS.issued(product), license, product, links: [], path: '/pro/redeem'});
	} catch (_) {
		return renderRedeemForm(product, device, REDEEM_WORDS.unavailable, 503);
	}
}


const ARRIVE_WORDS = 'Each lifetime Pro purchase is paid once and helps to support development. There are no accounts and no subscriptions, and your code works offline.';
const PLATFORM_WORDS = Object.freeze({
	web: 'After you pay, this page opens Rapier already unlocked.',
	windows: 'After you pay, one button opens the app unlocked.',
});

function deviceBuyUrl(url, device) {
	const out = new URL(url);
	out.searchParams.set('client_reference_id', device);
	return out.href;
}

function productCard(product, held, device = '') {
	const p = PRO_PRODUCTS[product];
	const price = proPriceWords(product, held?.price);
	const bound = isDeviceProduct(product);
	const label = `buy${price ? ' for ' + htmlEscape(price) : ''}`;
	const buy = !held?.url ? ''
		: !bound ? `<a class="buy" href="${htmlEscape(held.url)}">${label}</a>`
		: device ? `<a class="buy" href="${htmlEscape(deviceBuyUrl(held.url, device))}">${label}</a>`
		: `<p class="soon">${htmlEscape('To buy, press Buy in ' + p.app + ' on the computer it is for.')}</p>`;
	return `<section class="card" id="${product}" data-product="${product}">`
		+ `<h2>${htmlEscape(p.name)}</h2><p class="where">${htmlEscape(p.where)}${price ? ' · ' + htmlEscape(price) : ''}</p>`
		+ `<p>${htmlEscape(p.free)}</p><p>${htmlEscape(p.holds)}</p><p>${htmlEscape(p.close)}</p><p>${htmlEscape(PLATFORM_WORDS[p.platform])}</p>`
		+ (bound ? `<p class="terms">${htmlEscape(deviceTermsWords(product))}</p>` : '') + `${buy}</section>`;
}

const PRO_PAGE_SCRIPT = nonce => `<script nonce="${nonce}">
(() => {
  const products = ${scriptJson(Object.fromEntries(PRO_PRODUCT_IDS.map(id => [id, {name: PRO_PRODUCTS[id].name, windows: PRO_PRODUCTS[id].platform === 'windows', scheme: PRO_PRODUCTS[id].scheme}])))};
  const list = document.getElementById('products');
  const first = () => {
    let id = '';
    try { id = decodeURIComponent(location.hash.slice(1)); } catch (_) {}
    const card = id && Object.prototype.hasOwnProperty.call(products, id) ? document.getElementById(id) : null;
    if (card && card.parentNode === list) { list.prepend(card); window.scrollTo(0, 0); }
  };
  first();
  window.addEventListener('hashchange', first);

  const form = document.getElementById('restore-form'), status = document.getElementById('restore-status'), found = document.getElementById('restored');
  form.hidden = false;
  const node = (tag, text, attrs) => { const el = document.createElement(tag); if (text) el.textContent = text; for (const k in attrs || {}) el.setAttribute(k, attrs[k]); return el; };
  const show = rows => {
    found.replaceChildren(...rows.filter(row => Object.prototype.hasOwnProperty.call(products, row.product)).map(row => {
      const info = products[row.product], box = node('div');
      const pre = node('pre', row.license), copy = node('button', 'copy', {type: 'button'});
      copy.addEventListener('click', () => navigator.clipboard.writeText(row.license).then(() => { copy.textContent = 'copied'; }, () => {
        const range = document.createRange(); range.selectNodeContents(pre);
        const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      }));
      box.append(node('p', info.name), pre, copy);
      if (info.windows) box.append(node('a', 'unlock in the app', {href: info.scheme + ':' + row.license}));
      return box;
    }));
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    found.replaceChildren();
    status.textContent = 'Looking for your purchases.';
    try {
      const response = await fetch('/api/pro/restore', {method: 'POST', headers: {'content-type': 'application/json'},
        body: JSON.stringify({email: form.elements.email.value, receipt: form.elements.receipt.value})});
      if (response.ok) {
        const data = await response.json();
        show(Array.isArray(data.licenses) ? data.licenses : []);
        status.textContent = found.childNodes.length ? 'Here they are.' : 'No codes came back.';
      } else if (response.status === 404) status.textContent = 'No purchase matches that email and receipt number.';
      else if (response.status === 429) status.textContent = 'Too many tries. Wait an hour and try again.';
      else status.textContent = 'Restore is not available right now. Try again in a moment.';
    } catch (_) { status.textContent = 'Restore is not available right now. Try again in a moment.'; }
  });
})();
</script>`;

export function handleProPage(request, env) {
	const method = request.method.toUpperCase();
	if (method !== 'GET' && method !== 'HEAD') return jsonAnswer({error: 'method not allowed'}, 405);
	const nonce = newNonce();
	const links = proLinkConfig(env);
	const query = new URL(request.url).searchParams;
	const named = isDeviceProduct(query.get('product')) ? query.get('product') : '';
	const device = named && isDevice(query.get('device')) ? query.get('device') : '';
	const order = named ? [named, ...PRO_PRODUCT_IDS.filter(id => id !== named)] : PRO_PRODUCT_IDS;
	const nav = PRO_PRODUCT_IDS.map(id => `<a href="#${id}">${htmlEscape(PRO_PRODUCTS[id].name)}</a>`).join('');
	const body = '<h1>Pro</h1>'
		+ `<p>${htmlEscape(ARRIVE_WORDS)}</p>`
		+ `<nav>${nav}</nav>`
		+ `<div id="products">${order.map(id => productCard(id, links[id], id === named ? device : '')).join('')}</div>`
		+ '<section id="restore"><h2>Lost your code?</h2>'
		+ '<p>Enter the email you paid with and the receipt number from Stripe’s receipt. Every code that email bought comes back.</p>'
		+ '<noscript><p>Restoring needs JavaScript.</p></noscript>'
		+ '<form id="restore-form" hidden><label for="restore-email">Email</label><input id="restore-email" name="email" type="email" autocomplete="email" required>'
		+ '<label for="restore-receipt">Receipt number</label><input id="restore-receipt" name="receipt" type="text" autocomplete="off" required>'
		+ '<button type="submit">restore</button></form><p id="restore-status" role="status"></p><div id="restored"></div></section>'
		+ '<p>If you like these apps, you can also <a href="https://buymeacoffee.com/rapier" rel="noopener noreferrer">Buy Me A Coffee</a>.</p>'
		+ '<a href="/">open rapier</a>';
	const {html, headers} = pageShell({title: 'Pro for Rapier and the Windows apps | Rapier', nonce, body, script: PRO_PAGE_SCRIPT(nonce), index: true,
		description: 'Lifetime Pro purchases for Rapier on the web and Watercolor, JPEG XL Converter, Opus Converter and Video Shrinker on Windows. Paid once, no account, works offline.',
		canonical: ORIGIN + '/pro'});
	return new Response(method === 'HEAD' ? null : html, {status: 200, headers: {...headers, 'cache-control': device ? 'no-store' : 'public, max-age=60'}});
}

export async function receivePro(request, env, ctx) {
	const url = new URL(request.url);
	const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
	try {
		if (path === '/api/pro/webhook') return await handleProWebhook(request, env, ctx);
		if (path === '/api/pro/restore') return await handleProRestore(request, env, ctx);
		if (path === '/pro/thanks') return await handleProThanks(request, env, ctx);
		if (path === '/pro') return handleProPage(request, env);
		if (path === '/pro/redeem') return await handleProRedeem(request, env, ctx);
	} catch (_) {
		return jsonAnswer({error: 'unavailable'}, 503);
	}
	return null;
}
