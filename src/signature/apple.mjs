// SPDX-License-Identifier: AGPL-3.0-only

import {
	DEFAULT_SIGNATURE_WIDTH,
	DEFAULT_SIGNATURE_HEIGHT,
} from './box.mjs';
import {
	sha256Hex,
	encryptSignaturePayload,
	decryptSignaturePayload,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	makePathwayTwoAppleLinks,
} from './links.mjs';
import {createICloudFileStore, recordNameForPath, CHUNK_BYTES, chunkCount, chunkName, toBase64, fromBase64} from '../notes/plain-icloud.mjs';
import {CALLBACK_URI, ICLOUD_SESSION_SECONDS, beginSignIn, readICloudRedirect, createOAuthClient} from '../notes/icloud-auth.mjs';
import {
	isSignatureKind,
	classifySignatureFormat,
	defaultFilenameForKind,
	buildSignedDocument,
} from './formats.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

export const APPLE_CLOUDKIT_ORIGIN = 'https://api.apple-cloudkit.com';
export const APPLE_PUBLIC_CONFIG = Object.freeze({
	containerId: 'iCloud.website.rapier',
	apiToken: '6ebb60dcaadb3fd08e56889af0381a0e8f4ef46fbfdf96d1a908978c3fcb1ed5',
	environment: 'production',
});

export const APPLE_PRIVATE_ZONE_NAME = 'RapierNotes';
export const APPLE_PRIVATE_RECORD_TYPE = 'RapierFile';
export const APPLE_PRIVATE_FOLDER = 'Rapier Signatures';
export const APPLE_PUBLIC_RECORD_TYPE = 'RapierSignature';

export const MAX_APPLE_DOCUMENT_BYTES = 10 * 1024 * 1024;
export const MAX_APPLE_OPEN_LINKS_PER_SENDER = 20;
export const MAX_APPLE_TTL_SECONDS = 7 * 24 * 60 * 60;
export const ALLOWED_APPLE_TTL_SECONDS = Object.freeze([86400, 604800]);
export const MAX_APPLE_LINKS_PER_SENDER_HOUR = 10;
export const MIN_APPLE_SENDER_INTERVAL_MS = 2000;

export const APPLE_CLOUDKIT_FREE_ALLOWANCE = Object.freeze({
	assetStorageBytes: 10 * 1024 * 1024 * 1024,
	databaseStorageBytes: 100 * 1024 * 1024,
	dailyTransferBytes: 2 * 1024 * 1024 * 1024,
	requestsPerSecond: 40,
});

export const ESTIMATED_PUBLIC_RECORD_DB_BYTES = 2048;

export const APPLE_CLOUDKIT_GUARD_LIMITS = Object.freeze({
	maxAssetBytes: Math.floor(APPLE_CLOUDKIT_FREE_ALLOWANCE.assetStorageBytes * 0.8),
	maxDatabaseBytes: Math.floor(APPLE_CLOUDKIT_FREE_ALLOWANCE.databaseStorageBytes * 0.8),
	maxDailyTransferBytes: Math.floor(APPLE_CLOUDKIT_FREE_ALLOWANCE.dailyTransferBytes * 0.8),
});

export const APPLE_SIGNING_WORDS = Object.freeze({
	tooLarge: 'File is larger than 10 MB. Use a smaller file or Cloudflare.',
	senderOpenLimit: 'You already have 20 open Apple signing links. Delete an old link or wait for one to be signed.',
	rateLimited: 'Too many signing links right now. Wait a moment and try again.',
	throttled: 'iCloud is busy right now. Try again in a moment.',
	quotaGuard: 'Free Apple signing storage is nearly full. Try again later or use Cloudflare.',
	quotaExceeded: 'Free Apple signing limit reached. Try again later or use Cloudflare.',
	authRequired: 'Sign in with Apple to continue.',
	expired: 'Signing link expired.',
	tampered: 'Document data failed its integrity check.',
	wrongKey: 'Could not unlock document with this link key.',
	savedToICloud: 'Saved to your iCloud.',
});

const CONTAINER_RE = /^iCloud\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const API_TOKEN_RE = /^[A-Za-z0-9._-]{8,512}$/;
const WEB_TOKEN_RE = /^[^\x00-\x20\x7f]{8,4096}$/;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const SUBPATH_RE = /^[a-z]+(?:\/[a-z]+)+$/;
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_PUBLIC_RECORDS_PER_LINK = 20;
const PUBLIC_CHUNK_WRITE_BYTES = 3 * CHUNK_BYTES;
const PUBLIC_CHUNK_READ_RECORDS = 3;
const MAX_QUERY_PAGES = 50;
const DELETE_BATCH_SIZE = 100;
const DEFAULT_QUOTA_COOLDOWN_SECONDS = 900;
const MAX_RETRY_WAIT_SECONDS = 15;

function fail(code, message, extra = {}) {
	return Object.assign(new Error(message), {code, ...extra});
}

export function publicRecordNameForId(id) {
	if (typeof id !== 'string' || !ID_RE.test(id)) throw fail('invalid_id', 'Invalid signing link.');
	return 'rs_' + id;
}

export async function privateRecordNameForPath(fullPath) {
	if (typeof fullPath !== 'string' || !fullPath) throw fail('invalid_path', 'A file path is required.');
	return recordNameForPath(fullPath);
}

export async function ownerTagForSender(containerId, userRecordName) {
	if (typeof userRecordName !== 'string' || !userRecordName) throw fail('auth', APPLE_SIGNING_WORDS.authRequired);
	return sha256Hex('rapier-apple-owner:' + containerId + ':' + userRecordName);
}

function sanitizeFilename(name, fallback = 'document.pdf') {
	const cleaned = String(name || fallback)
		.replace(/[/\\<>:"|?*\x00-\x1f\x7f-\x9f]+/g, '-')
		.replace(/^[. ]+|[. ]+$/g, '')
		.slice(0, 120);
	if (!cleaned) return fallback;
	return /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(cleaned) ? 'doc-' + cleaned : cleaned;
}

function resolvePublicConfig(config = null) {
	const containerId = config?.containerId || APPLE_PUBLIC_CONFIG.containerId;
	const apiToken = config?.apiToken || APPLE_PUBLIC_CONFIG.apiToken;
	const environment = config?.environment || APPLE_PUBLIC_CONFIG.environment;
	if (!CONTAINER_RE.test(containerId)) throw fail('config', 'Invalid iCloud container ID.');
	if (!API_TOKEN_RE.test(apiToken)) throw fail('config', 'Invalid CloudKit web API token.');
	if (environment !== 'production' && environment !== 'development') {
		throw fail('config', 'Invalid CloudKit environment.');
	}
	return {containerId, apiToken, environment};
}

function cloudKitUrl({containerId, environment, database, subpath, apiToken, webAuthToken = null}) {
	if (!['public', 'private'].includes(database)) throw fail('config', 'Invalid CloudKit database.');
	if (!SUBPATH_RE.test(subpath)) throw fail('config', 'Invalid CloudKit subpath.');
	const query = ['ckAPIToken=' + encodeURIComponent(apiToken)];
	if (webAuthToken != null) {
		if (typeof webAuthToken !== 'string' || !WEB_TOKEN_RE.test(webAuthToken)) {
			throw fail('auth', APPLE_SIGNING_WORDS.authRequired);
		}
		query.push('ckWebAuthToken=' + encodeURIComponent(webAuthToken));
	}
	return `${APPLE_CLOUDKIT_ORIGIN}/database/1/${encodeURIComponent(containerId)}/${environment}/${database}/${subpath}?${query.join('&')}`;
}

function parseRetryAfterSeconds(response, body, fallbackSeconds = 1) {
	const bodyVal = Number(body?.retryAfter ?? body?.records?.find?.(r => Number.isFinite(Number(r?.retryAfter)))?.retryAfter);
	if (Number.isFinite(bodyVal) && bodyVal > 0) return Math.ceil(bodyVal);
	const header = response?.headers?.get?.('retry-after');
	if (header) {
		const num = Number(header);
		if (Number.isFinite(num) && num > 0) return Math.ceil(num);
		const dateMs = Date.parse(header);
		if (Number.isFinite(dateMs)) {
			const diff = Math.ceil((dateMs - Date.now()) / 1000);
			if (diff > 0) return diff;
		}
	}
	return fallbackSeconds;
}

export function createAppleRateLimiter({
	maxPerHour = MAX_APPLE_LINKS_PER_SENDER_HOUR,
	minIntervalMs = MIN_APPLE_SENDER_INTERVAL_MS,
	now = Date.now,
} = {}) {
	const senderHistory = new Map();
	let throttledUntil = 0;
	let quotaBlockedUntil = 0;

	function pruneSender(senderKey, nowMs) {
		const list = senderHistory.get(senderKey);
		if (!list) return [];
		const cutoff = nowMs - 3600 * 1000;
		const fresh = list.filter(ts => ts > cutoff);
		if (fresh.length) senderHistory.set(senderKey, fresh);
		else senderHistory.delete(senderKey);
		return fresh;
	}

	return Object.freeze({
		checkContainer() {
			const nowMs = now();
			if (quotaBlockedUntil > nowMs) {
				const retryAfter = Math.max(1, Math.ceil((quotaBlockedUntil - nowMs) / 1000));
				throw fail('quota_exceeded', APPLE_SIGNING_WORDS.quotaExceeded, {retryAfter});
			}
			if (throttledUntil > nowMs) {
				const retryAfter = Math.max(1, Math.ceil((throttledUntil - nowMs) / 1000));
				throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {retryAfter});
			}
		},
		checkSender(senderKey) {
			this.checkContainer();
			const nowMs = now();
			const fresh = pruneSender(senderKey, nowMs);
			if (fresh.length >= maxPerHour) {
				const retryAfter = Math.max(1, Math.ceil((fresh[0] + 3600 * 1000 - nowMs) / 1000));
				throw fail('rate_limited', APPLE_SIGNING_WORDS.rateLimited, {retryAfter});
			}
			const last = fresh.at(-1);
			if (last !== undefined && nowMs - last < minIntervalMs) {
				const retryAfter = Math.max(1, Math.ceil((minIntervalMs - (nowMs - last)) / 1000));
				throw fail('rate_limited', APPLE_SIGNING_WORDS.rateLimited, {retryAfter});
			}
		},
		recordSender(senderKey) {
			const nowMs = now();
			const fresh = pruneSender(senderKey, nowMs);
			fresh.push(nowMs);
			senderHistory.set(senderKey, fresh);
		},
		noteThrottled(retryAfterSeconds = 5) {
			const sec = Math.max(1, Math.ceil(Number(retryAfterSeconds) || 5));
			throttledUntil = Math.max(throttledUntil, now() + sec * 1000);
		},
		noteQuotaExceeded(retryAfterSeconds = DEFAULT_QUOTA_COOLDOWN_SECONDS) {
			const sec = Math.max(1, Math.ceil(Number(retryAfterSeconds) || DEFAULT_QUOTA_COOLDOWN_SECONDS));
			quotaBlockedUntil = Math.max(quotaBlockedUntil, now() + sec * 1000);
		},
		state() {
			return {throttledUntil, quotaBlockedUntil, senders: senderHistory.size};
		},
		reset() {
			senderHistory.clear();
			throttledUntil = 0;
			quotaBlockedUntil = 0;
		},
	});
}

const defaultRateLimiter = createAppleRateLimiter();
const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function readBoundedBytes(response, maxBytes) {
	const declared = response.headers?.get?.('content-length');
	if (declared !== null && /^\d+$/.test(String(declared).trim()) && Number(declared) > maxBytes) {
		throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge);
	}
	if (!response.body || typeof response.body.getReader !== 'function') {
		const buf = new Uint8Array(await response.arrayBuffer());
		if (buf.byteLength > maxBytes) throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge);
		return buf;
	}
	const reader = response.body.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
			total += u8.byteLength;
			if (total > maxBytes) {
				try { await reader.cancel('response exceeds ceiling'); } catch (_) {}
				throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge);
			}
			chunks.push(u8);
		}
	} finally {
		try { reader.releaseLock(); } catch (_) {}
	}
	const out = new Uint8Array(total);
	let off = 0;
	for (const c of chunks) { out.set(c, off); off += c.byteLength; }
	return out;
}

function makeAuthState(target) {
	if (!target || typeof target !== 'object') throw fail('auth', APPLE_SIGNING_WORDS.authRequired);
	if (target.__isAuthState === true) return target;
	const cfg = resolvePublicConfig(target);
	let webAuthToken = target.webAuthToken || target.accessToken || '';
	if (typeof webAuthToken !== 'string' || !WEB_TOKEN_RE.test(webAuthToken)) {
		throw fail('auth', APPLE_SIGNING_WORDS.authRequired);
	}
	return {
		__isAuthState: true,
		...cfg,
		userRecordName: String(target.userRecordName || ''),
		get webAuthToken() { return webAuthToken; },
		async rotateToken(next) {
			const trimmed = typeof next === 'string' ? next.trim() : '';
			if (trimmed && WEB_TOKEN_RE.test(trimmed) && trimmed !== webAuthToken) {
				webAuthToken = trimmed;
				if (typeof target.rotateWebAuthToken === 'function') {
					await target.rotateWebAuthToken(trimmed);
				} else if (typeof target.onWebAuthToken === 'function') {
					await target.onWebAuthToken(trimmed);
				}
			}
		},
		async rotate(response) {
			await this.rotateToken(response?.headers?.get?.('x-apple-cloudkit-web-auth-token'));
		},
	};
}

function findCloudKitErrorCode(body) {
	if (typeof body?.serverErrorCode === 'string') return body.serverErrorCode;
	if (Array.isArray(body?.records)) {
		const hit = body.records.find(r => r?.serverErrorCode === 'THROTTLED' || r?.serverErrorCode === 'QUOTA_EXCEEDED');
		if (hit) return hit.serverErrorCode;
	}
	return null;
}

async function ckPost({
	config,
	auth = null,
	database,
	subpath,
	payload,
	fetchFn = globalThis.fetch,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxRetries = 2,
	maxBytes = MAX_JSON_BYTES,
}) {
	rateLimiter.checkContainer();
	const cfg = auth || resolvePublicConfig(config);
	const bodyBytes = encoder.encode(JSON.stringify(payload));

	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		const url = cloudKitUrl({
			containerId: cfg.containerId,
			environment: cfg.environment,
			database,
			subpath,
			apiToken: cfg.apiToken,
			webAuthToken: auth ? auth.webAuthToken : null,
		});
		const res = await fetchFn(url, {
			method: 'POST',
			headers: {'Content-Type': 'application/json', Accept: 'application/json'},
			body: bodyBytes,
		});
		if (auth) await auth.rotate(res);
		const rawBytes = await readBoundedBytes(res, maxBytes);
		let parsed = null;
		if (rawBytes.byteLength) {
			try { parsed = JSON.parse(decoder.decode(rawBytes)); } catch (_) {}
		}
		const errCode = findCloudKitErrorCode(parsed);

		if (errCode === 'QUOTA_EXCEEDED' || res.status === 413 || res.status === 507) {
			const retryAfter = parseRetryAfterSeconds(res, parsed, DEFAULT_QUOTA_COOLDOWN_SECONDS);
			rateLimiter.noteQuotaExceeded(retryAfter);
			throw fail('quota_exceeded', APPLE_SIGNING_WORDS.quotaExceeded, {status: res.status, retryAfter});
		}

		if (errCode === 'THROTTLED' || errCode === 'ZONE_BUSY' || errCode === 'SERVICE_UNAVAILABLE' || res.status === 429 || res.status === 503) {
			const retryAfter = parseRetryAfterSeconds(res, parsed, Math.pow(2, attempt));
			if (attempt < maxRetries && retryAfter <= MAX_RETRY_WAIT_SECONDS) {
				await wait(retryAfter * 1000);
				continue;
			}
			rateLimiter.noteThrottled(retryAfter);
			throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {status: res.status, retryAfter});
		}

		if (errCode === 'AUTHENTICATION_REQUIRED' || errCode === 'AUTHENTICATION_FAILED' || res.status === 401 || res.status === 421) {
			throw fail('auth', APPLE_SIGNING_WORDS.authRequired, {status: res.status});
		}
		if (errCode === 'ACCESS_DENIED' || res.status === 403) {
			throw fail('permission', 'iCloud refused access to this container.', {status: res.status});
		}
		return {status: res.status, body: parsed, serverErrorCode: typeof parsed?.serverErrorCode === 'string' ? parsed.serverErrorCode : null};
	}
	throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {retryAfter: 5});
}

function splitPrivatePath(fullPath) {
	const text = String(fullPath || '');
	const at = text.lastIndexOf('/');
	if (at <= 0 || at >= text.length - 1) throw fail('invalid_path', 'A file path is required.');
	return {folder: text.slice(0, at), leaf: text.slice(at + 1)};
}

function mapPrivateStoreError(err, rateLimiter, fallbackMessage) {
	if (err?.code === 'quota') {
		rateLimiter.noteQuotaExceeded();
		throw fail('quota_exceeded', APPLE_SIGNING_WORDS.quotaExceeded, {status: err.status});
	}
	if (err?.code === 'rate') {
		rateLimiter.noteThrottled();
		throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {status: err.status});
	}
	if (err?.code === 'auth') {
		throw fail('auth', APPLE_SIGNING_WORDS.authRequired, {status: err.status});
	}
	if (err?.code === 'permission') {
		throw fail('permission', 'iCloud refused access to this container.', {status: err.status});
	}
	throw fail('provider', fallbackMessage, {status: err?.status});
}

function makePrivateFileStore({auth, folder, nowMs, fetchFn, wait, rateLimiter}) {
	rateLimiter.checkContainer();
	return createICloudFileStore({
		containerId: auth.containerId,
		environment: auth.environment,
		zoneName: APPLE_PRIVATE_ZONE_NAME,
		folder,
		apiToken: auth.apiToken,
		token: auth.webAuthToken,
		fetch: fetchFn,
		now: () => nowMs,
		wait,
		onWebAuthToken: next => { void auth.rotateToken(next); },
	});
}

async function savePrivateFile({auth, fullPath, bytes, nowMs, fetchFn, wait, rateLimiter}) {
	const {folder, leaf} = splitPrivatePath(fullPath);
	const store = makePrivateFileStore({auth, folder, nowMs, fetchFn, wait, rateLimiter});
	try {
		const existing = await store.stat(leaf);
		const saved = await store.put(leaf, bytes, existing ? {ifRev: existing.rev} : {ifAbsent: true});
		const [recordName, fileHash] = await Promise.all([privateRecordNameForPath(fullPath), sha256Hex(bytes)]);
		return {recordName, path: fullPath, hash: fileHash, rev: saved.rev};
	} catch (err) {
		mapPrivateStoreError(err, rateLimiter, 'Could not save file to your iCloud.');
	}
}

const APPLE_PENDING_PATH = `${APPLE_PRIVATE_FOLDER}/pending.json`;

async function readApplePendingList({auth, fetchFn, wait, rateLimiter}) {
	const file = await readPrivateFile({auth, fullPath: APPLE_PENDING_PATH, maxBytes: 256 * 1024, fetchFn, wait, rateLimiter});
	if (!file) return [];
	try {
		const parsed = JSON.parse(decoder.decode(file.bytes));
		return Array.isArray(parsed?.links) ? parsed.links.filter(link => link && typeof link.id === 'string' && link.senderToken && link.key) : [];
	} catch (_) {
		return [];
	}
}

async function writeApplePendingList({auth, links, nowMs, fetchFn, wait, rateLimiter}) {
	await savePrivateFile({auth, fullPath: APPLE_PENDING_PATH, bytes: encoder.encode(JSON.stringify({v: 1, links})), nowMs, fetchFn, wait, rateLimiter});
}

async function dropApplePending({auth, id, nowMs, fetchFn, wait, rateLimiter}) {
	try {
		const links = await readApplePendingList({auth, fetchFn, wait, rateLimiter});
		if (links.some(link => link.id === id)) await writeApplePendingList({auth, links: links.filter(link => link.id !== id), nowMs, fetchFn, wait, rateLimiter});
	} catch (_) {}
}

export async function listApplePendingLinks({target, fetch: fetchFn = globalThis.fetch, wait = defaultWait, rateLimiter = defaultRateLimiter, now = Date.now} = {}) {
	const links = await readApplePendingList({auth: makeAuthState(target), fetchFn, wait, rateLimiter});
	return links.filter(link => link.status === 'open' && Number(link.expiresAt) > now());
}

async function readPrivateFile({auth, fullPath, maxBytes, fetchFn, wait, rateLimiter}) {
	const {folder, leaf} = splitPrivatePath(fullPath);
	const store = makePrivateFileStore({auth, folder, nowMs: Date.now(), fetchFn, wait, rateLimiter});
	let info;
	try {
		info = await store.stat(leaf);
	} catch (err) {
		mapPrivateStoreError(err, rateLimiter, 'Could not read file from your iCloud.');
	}
	if (!info) return null;
	if (!HEX64_RE.test(info.hash || '') || info.size < 0 || info.size > maxBytes) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	let got;
	try {
		got = await store.get(leaf);
	} catch (err) {
		if (err?.code === 'response' || err?.code === 'too_large') {
			throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
		}
		mapPrivateStoreError(err, rateLimiter, 'Could not read file from your iCloud.');
	}
	if (!got) return null;
	return {bytes: got.bytes, hash: info.hash, rev: got.rev};
}


function publicChunkNames(recordName, docHash, docSize) {
	return Array.from({length: Math.max(0, chunkCount(docSize) - 1)}, (_, i) => chunkName(recordName, docHash, i + 1));
}

async function deletePublicRecordsList({auth, records, fetchFn, wait, rateLimiter}) {
	const valid = (records || []).filter(r => r?.recordName && r?.recordChangeTag);
	let deletedCount = 0;
	for (let i = 0; i < valid.length; i += DELETE_BATCH_SIZE) {
		const batch = valid.slice(i, i + DELETE_BATCH_SIZE);
		const del = await ckPost({
			auth,
			database: 'public',
			subpath: 'records/modify',
			payload: {
				operations: batch.map(rec => ({
					operationType: 'delete',
					record: {
						recordName: rec.recordName,
						recordType: APPLE_PUBLIC_RECORD_TYPE,
						recordChangeTag: rec.recordChangeTag,
					},
				})),
			},
			fetchFn,
			wait,
			rateLimiter,
		});
		if (Array.isArray(del.body?.records)) {
			for (const row of del.body.records) {
				if (row?.deleted === true) deletedCount++;
			}
		}
	}
	return deletedCount;
}

export async function inspectPublicDatabaseUsage({
	target,
	ownerTag = null,
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	pruneExpired = true,
} = {}) {
	const auth = makeAuthState(target);
	const nowMs = now();
	const active = [];
	const expired = [];
	const chunksByName = new Map();
	let continuationMarker = null;

	for (let page = 0; page < MAX_QUERY_PAGES; page++) {
		const res = await ckPost({
			auth,
			database: 'public',
			subpath: 'records/query',
			payload: {
				query: {recordType: APPLE_PUBLIC_RECORD_TYPE},
				desiredKeys: ['docSize', 'docHash', 'expiresAt', 'createdAt', 'ownerTag'],
				resultsLimit: 200,
				...(continuationMarker ? {continuationMarker} : {}),
			},
			fetchFn,
			wait,
			rateLimiter,
		});
		if (res.status !== 200 || !Array.isArray(res.body?.records)) {
			throw fail('provider', 'Could not inspect Apple signing storage.');
		}
		for (const rec of res.body.records) {
			if (!rec?.recordName) continue;
			if (rec.recordName.startsWith('rc_')) {
				chunksByName.set(rec.recordName, rec);
				continue;
			}
			const expiresAt = Number(rec.fields?.expiresAt?.value ?? 0);
			if (expiresAt <= nowMs) expired.push(rec);
			else active.push(rec);
		}
		if (!res.body.continuationMarker || res.body.continuationMarker === continuationMarker) break;
		continuationMarker = res.body.continuationMarker;
	}

	let prunedCount = 0;
	if (pruneExpired && expired.length) {
		const toDelete = [];
		const missingChunkNames = [];
		for (const head of expired) {
			if (head.recordChangeTag) toDelete.push({recordName: head.recordName, recordChangeTag: head.recordChangeTag});
			const docSize = Math.max(0, Number(head.fields?.docSize?.value || 0));
			const docHash = String(head.fields?.docHash?.value || '');
			if (docSize > CHUNK_BYTES && HEX64_RE.test(docHash)) {
				for (const cName of publicChunkNames(head.recordName, docHash, docSize)) {
					const found = chunksByName.get(cName);
					if (found?.recordChangeTag) {
						toDelete.push({recordName: cName, recordChangeTag: found.recordChangeTag});
						chunksByName.delete(cName);
					} else {
						missingChunkNames.push(cName);
					}
				}
			}
		}
		try {
			for (let i = 0; i < missingChunkNames.length; i += DELETE_BATCH_SIZE) {
				const batch = missingChunkNames.slice(i, i + DELETE_BATCH_SIZE);
				const looked = await ckPost({
					auth,
					database: 'public',
					subpath: 'records/lookup',
					payload: {records: batch.map(recordName => ({recordName})), desiredKeys: []},
					fetchFn,
					wait,
					rateLimiter,
				});
				for (const row of looked.body?.records || []) {
					if (row && !row.serverErrorCode && row.recordChangeTag) {
						toDelete.push({recordName: row.recordName, recordChangeTag: row.recordChangeTag});
					}
				}
			}
			if (toDelete.length) {
				prunedCount = await deletePublicRecordsList({auth, records: toDelete, fetchFn, wait, rateLimiter});
			}
		} catch (err) {
			if (err?.code !== 'permission') throw err;
		}
	}

	let totalAssetBytes = 0;
	let rolling24hTransferBytes = 0;
	let senderOpenCount = 0;
	let activeRecordCount = 0;
	const activeChunkNames = new Set();
	const dayAgo = nowMs - 86400 * 1000;

	for (const rec of active) {
		const docSize = Math.max(0, Number(rec.fields?.docSize?.value || 0));
		const docHash = String(rec.fields?.docHash?.value || '');
		const createdAt = Number(rec.fields?.createdAt?.value || 0);
		totalAssetBytes += docSize;
		activeRecordCount += docSize > 0 ? chunkCount(docSize) : 1;
		if (docSize > CHUNK_BYTES && HEX64_RE.test(docHash)) {
			for (const cName of publicChunkNames(rec.recordName, docHash, docSize)) activeChunkNames.add(cName);
		}
		if (createdAt >= dayAgo) rolling24hTransferBytes += docSize * 2;
		if (ownerTag && rec.fields?.ownerTag?.value === ownerTag) senderOpenCount++;
	}
	for (const cName of chunksByName.keys()) {
		if (!activeChunkNames.has(cName)) activeRecordCount += 1;
	}

	return {
		prunedCount,
		activeCount: active.length,
		activeRecordCount,
		totalAssetBytes,
		totalDatabaseBytes: activeRecordCount * ESTIMATED_PUBLIC_RECORD_DB_BYTES,
		rolling24hTransferBytes,
		senderOpenCount,
	};
}

export async function pruneExpiredPublicRecords({
	target,
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
} = {}) {
	const usage = await inspectPublicDatabaseUsage({target, fetch: fetchFn, now, wait, rateLimiter, pruneExpired: true});
	return usage.prunedCount;
}

export function assertWithinAppleCapsAndGuard({
	rawBytes,
	encryptedBytes,
	usage,
	maxDocumentBytes = MAX_APPLE_DOCUMENT_BYTES,
	maxOpenLinksPerSender = MAX_APPLE_OPEN_LINKS_PER_SENDER,
	guardLimits = APPLE_CLOUDKIT_GUARD_LIMITS,
}) {
	const neededRecords = encryptedBytes > 0 ? chunkCount(encryptedBytes) : 1;
	if (rawBytes > maxDocumentBytes || encryptedBytes > maxDocumentBytes || neededRecords > MAX_PUBLIC_RECORDS_PER_LINK) {
		throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge, {size: Math.max(rawBytes, encryptedBytes), limit: maxDocumentBytes});
	}
	if (usage.senderOpenCount >= maxOpenLinksPerSender) {
		throw fail('sender_open_limit', APPLE_SIGNING_WORDS.senderOpenLimit, {
			openLinks: usage.senderOpenCount,
			limit: maxOpenLinksPerSender,
		});
	}
	if (usage.totalAssetBytes + encryptedBytes > guardLimits.maxAssetBytes) {
		throw fail('quota_guard', APPLE_SIGNING_WORDS.quotaGuard, {
			metric: 'assetStorage',
			current: usage.totalAssetBytes,
			needed: encryptedBytes,
			limit: guardLimits.maxAssetBytes,
		});
	}
	const neededDatabaseBytes = neededRecords * ESTIMATED_PUBLIC_RECORD_DB_BYTES;
	if (usage.totalDatabaseBytes + neededDatabaseBytes > guardLimits.maxDatabaseBytes) {
		throw fail('quota_guard', APPLE_SIGNING_WORDS.quotaGuard, {
			metric: 'databaseStorage',
			current: usage.totalDatabaseBytes,
			needed: neededDatabaseBytes,
			limit: guardLimits.maxDatabaseBytes,
		});
	}
	if (usage.rolling24hTransferBytes + encryptedBytes * 2 > guardLimits.maxDailyTransferBytes) {
		throw fail('quota_guard', APPLE_SIGNING_WORDS.quotaGuard, {
			metric: 'dailyTransfer',
			current: usage.rolling24hTransferBytes,
			needed: encryptedBytes * 2,
			limit: guardLimits.maxDailyTransferBytes,
		});
	}
}

async function deletePublicRecordById({auth, id, fetchFn, wait, rateLimiter}) {
	const recordName = publicRecordNameForId(id);
	const lookup = await ckPost({
		auth,
		database: 'public',
		subpath: 'records/lookup',
		payload: {records: [{recordName}], desiredKeys: ['docSize', 'docHash', 'expiresAt']},
		fetchFn,
		wait,
		rateLimiter,
	});
	const rec = lookup.body?.records?.[0];
	if (!rec || rec.serverErrorCode === 'NOT_FOUND') return false;
	if (rec.serverErrorCode || !rec.recordChangeTag) return false;
	const docSize = Math.max(0, Number(rec.fields?.docSize?.value || 0));
	const docHash = String(rec.fields?.docHash?.value || '');
	const names = (docSize > CHUNK_BYTES && HEX64_RE.test(docHash)) ? publicChunkNames(recordName, docHash, docSize) : [];
	const toDelete = [{recordName, recordChangeTag: rec.recordChangeTag}];
	if (names.length) {
		const chunkLookup = await ckPost({
			auth,
			database: 'public',
			subpath: 'records/lookup',
			payload: {records: names.map(name => ({recordName: name})), desiredKeys: []},
			fetchFn,
			wait,
			rateLimiter,
		});
		for (const row of chunkLookup.body?.records || []) {
			if (row && !row.serverErrorCode && row.recordChangeTag) {
				toDelete.push({recordName: row.recordName, recordChangeTag: row.recordChangeTag});
			}
		}
	}
	const deletedCount = await deletePublicRecordsList({auth, records: toDelete, fetchFn, wait, rateLimiter});
	return deletedCount > 0;
}

function normalizeDoorBase(doorOrigin) {
	return String(doorOrigin || '').replace(/\/+$/, '');
}

export async function sendAppleSigningLink({
	target,
	kind,
	filename,
	bytes = null,
	pdfBytes = null,
	markdown = '',
	boxes = [],
	ttlSeconds = MAX_APPLE_TTL_SECONDS,
	baseUrl = 'https://rapier.website/signature',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_APPLE_DOCUMENT_BYTES,
	maxOpenLinksPerSender = MAX_APPLE_OPEN_LINKS_PER_SENDER,
	guardLimits = APPLE_CLOUDKIT_GUARD_LIMITS,
	signerName = '',
} = {}) {
	const resolvedKind = isSignatureKind(kind) ? kind : classifySignatureFormat(filename);
	if (!isSignatureKind(resolvedKind)) throw fail('invalid_kind', 'Unsupported document format.');
	const auth = makeAuthState(target);
	const cleanTtl = Math.min(MAX_APPLE_TTL_SECONDS, Math.max(86400, Number(ttlSeconds) || MAX_APPLE_TTL_SECONDS));
	const effectiveTtl = ALLOWED_APPLE_TTL_SECONDS.includes(cleanTtl) ? cleanTtl : MAX_APPLE_TTL_SECONDS;
	const cleanName = sanitizeFilename(filename, defaultFilenameForKind(resolvedKind));
	const rawBytes = bytes != null
		? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
		: resolvedKind === 'pdf'
			? (pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0))
			: resolvedKind === 'markdown'
				? encoder.encode(String(markdown || ''))
				: new Uint8Array(0);

	if (!rawBytes.byteLength) throw fail('empty_document', 'Choose a file first.');
	if (rawBytes.byteLength > maxDocumentBytes) {
		throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge, {size: rawBytes.byteLength, limit: maxDocumentBytes});
	}

	const senderTag = await ownerTagForSender(auth.containerId, auth.userRecordName || auth.webAuthToken);
	rateLimiter.checkSender(senderTag);

	const documentSha256 = await sha256Hex(rawBytes);
	const links = await makePathwayTwoAppleLinks({baseUrl, filename: cleanName, signerName});
	const encryptedBytes = await encryptPathwayTwoDocument({
		key: links.key,
		id: links.id,
		kind: resolvedKind,
		filename: cleanName,
		bytes: rawBytes,
		boxes,
		documentSha256,
	});
	const totalParts = chunkCount(encryptedBytes.byteLength);
	if (encryptedBytes.byteLength > maxDocumentBytes || totalParts > MAX_PUBLIC_RECORDS_PER_LINK) {
		throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge, {size: encryptedBytes.byteLength, limit: maxDocumentBytes});
	}

	const usage = await inspectPublicDatabaseUsage({
		target: auth,
		ownerTag: senderTag,
		fetch: fetchFn,
		now,
		wait,
		rateLimiter,
		pruneExpired: true,
	});
	assertWithinAppleCapsAndGuard({
		rawBytes: rawBytes.byteLength,
		encryptedBytes: encryptedBytes.byteLength,
		usage,
		maxDocumentBytes,
		maxOpenLinksPerSender,
		guardLimits,
	});

	const nowMs = now();
	const expiresAt = nowMs + effectiveTtl * 1000;

	const originalPath = `${APPLE_PRIVATE_FOLDER}/${links.id}/${cleanName}`;
	const metaPath = `${APPLE_PRIVATE_FOLDER}/${links.id}/meta.json`;
	const privateMeta = {
		v: 2,
		id: links.id,
		kind: resolvedKind,
		filename: cleanName,
		originalPath,
		documentSha256,
		createdAt: nowMs,
		expiresAt,
		boxes: (boxes || []).map(b => ({
			id: b.id,
			label: b.label || '',
			pageIndex: b.pageIndex ?? 0,
			x: b.x ?? b.xPt ?? 72,
			y: b.y ?? b.yPt ?? 540,
			width: b.width ?? b.wPt ?? 180,
			height: b.height ?? b.hPt ?? 46,
			viewW: b.viewW || DEFAULT_SIGNATURE_WIDTH,
			viewH: b.viewH || DEFAULT_SIGNATURE_HEIGHT,
			widthPct: b.widthPct ?? 60,
			offsetPct: b.offsetPct ?? 0,
			...(Array.isArray(b.namePlaces) ? {namePlaces: b.namePlaces} : {}),
		})),
	};
	await savePrivateFile({auth, fullPath: originalPath, bytes: rawBytes, nowMs, fetchFn, wait, rateLimiter});
	await savePrivateFile({auth, fullPath: metaPath, bytes: encoder.encode(JSON.stringify(privateMeta)), nowMs, fetchFn, wait, rateLimiter});

	const recordName = publicRecordNameForId(links.id);
	const docHash = await sha256Hex(encryptedBytes);
	const parts = Array.from({length: totalParts}, (_, i) => encryptedBytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
	const names = publicChunkNames(recordName, docHash, encryptedBytes.byteLength);
	const writtenChunks = [];
	try {
		for (let at = 0; at < names.length;) {
			const operations = [];
			for (let sent = 0; at < names.length && (sent === 0 || sent + parts[at + 1].byteLength <= PUBLIC_CHUNK_WRITE_BYTES); at++) {
				sent += parts[at + 1].byteLength;
				operations.push({
					operationType: 'create',
					record: {
						recordName: names[at],
						recordType: APPLE_PUBLIC_RECORD_TYPE,
						fields: {
							data: {value: toBase64(parts[at + 1]), type: 'BYTES'},
						},
					},
				});
			}
			const staged = await ckPost({
				auth,
				database: 'public',
				subpath: 'records/modify',
				payload: {operations},
				fetchFn,
				wait,
				rateLimiter,
			});
			const rows = staged.body?.records;
			if (staged.status !== 200 || !Array.isArray(rows) || rows.length !== operations.length) {
				throw fail('provider', 'Could not publish locked signing copy to iCloud.');
			}
			for (const row of rows) {
				if (!row || row.serverErrorCode || !row.recordChangeTag) {
					throw fail('provider', 'Could not publish locked signing copy to iCloud.');
				}
				writtenChunks.push({recordName: row.recordName, recordChangeTag: row.recordChangeTag});
			}
		}

		const pubSaved = await ckPost({
			auth,
			database: 'public',
			subpath: 'records/modify',
			payload: {
				operations: [{
					operationType: 'create',
					record: {
						recordName,
						recordType: APPLE_PUBLIC_RECORD_TYPE,
						fields: {
							data: {value: toBase64(parts[0]), type: 'BYTES'},
							docSize: {value: encryptedBytes.byteLength, type: 'INT64'},
							docHash: {value: docHash, type: 'STRING'},
							expiresAt: {value: expiresAt, type: 'TIMESTAMP'},
							createdAt: {value: nowMs, type: 'TIMESTAMP'},
							ownerTag: {value: senderTag, type: 'STRING'},
							senderHash: {value: links.senderHash, type: 'STRING'},
						},
					},
				}],
			},
			fetchFn,
			wait,
			rateLimiter,
		});
		const pubRec = pubSaved.body?.records?.[0];
		if (pubSaved.status !== 200 || !pubRec || pubRec.serverErrorCode) {
			throw fail('provider', 'Could not publish locked signing copy to iCloud.');
		}
	} catch (err) {
		if (writtenChunks.length) {
			try { await deletePublicRecordsList({auth, records: writtenChunks, fetchFn, wait, rateLimiter}); } catch (_) {}
		}
		throw err;
	}

	const doorBase = normalizeDoorBase(doorOrigin);
	const slotRes = await fetchFn(`${doorBase}/signature/s/${links.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({
			senderHash: links.senderHash,
			ttlSeconds: effectiveTtl,
		}),
	});
	if (!slotRes.ok) {
		try { await deletePublicRecordById({auth, id: links.id, fetchFn, wait, rateLimiter}); } catch (_) {}
		const errJson = await slotRes.json().catch(() => ({}));
		if (slotRes.status === 429) {
			throw fail('rate_limited', errJson?.message || APPLE_SIGNING_WORDS.rateLimited, {status: 429});
		}
		throw fail('provider', errJson?.message || 'Could not make signing link.', {status: slotRes.status});
	}
	try {
		const pending = (await readApplePendingList({auth, fetchFn, wait, rateLimiter})).filter(link => link.id !== links.id && Number(link.expiresAt) > nowMs);
		pending.push({id: links.id, provider: 'icloud', key: links.key, senderToken: links.senderToken, filename: cleanName, createdAt: nowMs, expiresAt, status: 'open'});
		await writeApplePendingList({auth, links: pending, nowMs, fetchFn, wait, rateLimiter});
	} catch (_) {}
	rateLimiter.recordSender(senderTag);

	return {
		...links,
		kind: resolvedKind,
		filename: cleanName,
		expiresAt,
		originalPath,
		publicRecordName: recordName,
		encryptedBytes: encryptedBytes.byteLength,
		usage: {
			...usage,
			activeCount: usage.activeCount + 1,
			activeRecordCount: (usage.activeRecordCount ?? usage.activeCount) + totalParts,
			totalAssetBytes: usage.totalAssetBytes + encryptedBytes.byteLength,
			totalDatabaseBytes: usage.totalDatabaseBytes + totalParts * ESTIMATED_PUBLIC_RECORD_DB_BYTES,
			senderOpenCount: usage.senderOpenCount + 1,
		},
	};
}

export async function readAppleClientDocument({
	id,
	key,
	config = APPLE_PUBLIC_CONFIG,
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_APPLE_DOCUMENT_BYTES,
} = {}) {
	const cfg = resolvePublicConfig(config);
	const recordName = publicRecordNameForId(id);
	const lookup = await ckPost({
		config: cfg,
		auth: null,
		database: 'public',
		subpath: 'records/lookup',
		payload: {
			records: [{recordName}],
			desiredKeys: ['data', 'docSize', 'docHash', 'expiresAt'],
		},
		fetchFn,
		wait,
		rateLimiter,
	});
	const rec = lookup.body?.records?.[0];
	if (!rec || rec.serverErrorCode === 'NOT_FOUND') {
		throw fail('not_found', 'Signing link expired or was deleted.');
	}
	if (rec.serverErrorCode) {
		throw fail('provider', 'Could not load document from iCloud.');
	}
	const expiresAt = Number(rec.fields?.expiresAt?.value ?? 0);
	if (!Number.isFinite(expiresAt) || expiresAt <= now()) {
		throw fail('expired', APPLE_SIGNING_WORDS.expired);
	}
	const docSize = Number(rec.fields?.docSize?.value ?? -1);
	const docHash = String(rec.fields?.docHash?.value || '');
	const headB64 = rec.fields?.data?.value;
	if (typeof headB64 !== 'string' || !HEX64_RE.test(docHash) || !Number.isSafeInteger(docSize) || docSize <= 0 || docSize > maxDocumentBytes) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	let firstPart;
	try {
		firstPart = fromBase64(headB64);
	} catch (_) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	const names = publicChunkNames(recordName, docHash, docSize);
	const parts = [firstPart];
	for (let at = 0; at < names.length; at += PUBLIC_CHUNK_READ_RECORDS) {
		const batch = names.slice(at, at + PUBLIC_CHUNK_READ_RECORDS);
		const chunkLookup = await ckPost({
			config: cfg,
			auth: null,
			database: 'public',
			subpath: 'records/lookup',
			payload: {
				records: batch.map(name => ({recordName: name})),
				desiredKeys: ['data'],
			},
			fetchFn,
			wait,
			rateLimiter,
		});
		const rows = chunkLookup.body?.records;
		if (chunkLookup.status !== 200 || !Array.isArray(rows) || rows.length !== batch.length) {
			throw fail('provider', 'Could not load document from iCloud.');
		}
		for (let i = 0; i < batch.length; i++) {
			const row = rows[i];
			if (!row || row.serverErrorCode === 'NOT_FOUND') {
				throw fail('not_found', 'Signing link expired or was deleted.');
			}
			if (row.recordName !== batch[i] || row.serverErrorCode) {
				throw fail('provider', 'Could not load document from iCloud.');
			}
			try {
				parts.push(fromBase64(row.fields?.data?.value));
			} catch (_) {
				throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
			}
		}
	}
	const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
	const encryptedBytes = new Uint8Array(totalLen);
	let offset = 0;
	for (const part of parts) {
		encryptedBytes.set(part, offset);
		offset += part.byteLength;
	}
	if (encryptedBytes.byteLength !== docSize || await sha256Hex(encryptedBytes) !== docHash) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	let doc;
	try {
		doc = await decryptPathwayTwoDocument({key, id, encryptedBytes});
	} catch (err) {
		if (err?.code === 'decrypt_failed' || err?.code === 'invalid_key') {
			throw fail('decrypt_failed', APPLE_SIGNING_WORDS.wrongKey);
		}
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	return {
		...doc,
		expiresAt,
	};
}

export async function submitAppleClientSignature({
	id,
	key,
	boxes,
	signedAt = new Date().toISOString(),
	documentSha256,
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
} = {}) {
	const ciphertext = await encryptSignaturePayload({key, id, boxes, signedAt, documentSha256});
	const doorBase = normalizeDoorBase(doorOrigin);
	const res = await fetchFn(`${doorBase}/signature/s/${id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({ciphertext}),
	});
	const out = await res.json().catch(() => ({}));
	if (res.status === 409) throw fail('already_signed', out?.message || 'This document has already been signed.', {status: 409});
	if (res.status === 410 || res.status === 404) throw fail('expired', out?.message || APPLE_SIGNING_WORDS.expired, {status: res.status});
	if (res.status === 429) throw fail('rate_limited', out?.message || APPLE_SIGNING_WORDS.rateLimited, {status: 429});
	if (!res.ok) throw fail('provider', out?.message || 'Could not send signature.', {status: res.status});
	return {ok: true, status: 'Signed', signedAt: out?.signedAt || signedAt, ciphertext};
}

export async function checkAndPickupAppleSignature({
	target,
	id,
	key,
	senderToken,
	filename = 'document.pdf',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_APPLE_DOCUMENT_BYTES,
} = {}) {
	const auth = makeAuthState(target);
	const doorBase = normalizeDoorBase(doorOrigin);

	let prunedCount = 0;
	try {
		prunedCount = await pruneExpiredPublicRecords({target: auth, fetch: fetchFn, now, wait, rateLimiter});
	} catch (_) {}

	const statusRes = await fetchFn(`${doorBase}/signature/s/${id}`, {
		headers: {'X-Rapier-Sender': senderToken},
	});
	if (statusRes.status === 403) {
		throw fail('forbidden', 'Invalid status token.', {status: 403});
	}
	if (statusRes.status === 404) {
		const receiptFile = await readPrivateFile({
			auth,
			fullPath: `${APPLE_PRIVATE_FOLDER}/${id}/signed-receipt.json`,
			maxBytes: 64 * 1024,
			fetchFn,
			wait,
			rateLimiter,
		});
		if (receiptFile) {
			const receipt = JSON.parse(decoder.decode(receiptFile.bytes));
			const signedFile = await readPrivateFile({
				auth,
				fullPath: receipt.signedPath,
				maxBytes: maxDocumentBytes * 2,
				fetchFn,
				wait,
				rateLimiter,
			});
			if (signedFile) {
				await dropApplePending({auth, id, nowMs: now(), fetchFn, wait, rateLimiter});
				const recKind = isSignatureKind(receipt.kind)
					? receipt.kind
					: (classifySignatureFormat(receipt.filename) || 'pdf');
				return {
					status: 'Signed',
					kind: recKind,
					signedAt: receipt.signedAt,
					filename: receipt.filename,
					signedBytes: signedFile.bytes,
					signedPdfBytes: signedFile.bytes,
					openBoxes: Array.isArray(receipt.open) ? receipt.open : [],
					privateSignedPath: receipt.signedPath,
					publicDeleted: true,
					alreadyInICloud: true,
					prunedCount,
				};
			}
		}
		return {status: 'Expired', prunedCount};
	}
	if (!statusRes.ok) {
		throw fail('provider', 'Could not check status.', {status: statusRes.status});
	}

	const data = await statusRes.json();
	if (data.status !== 'Signed') {
		return {status: 'Waiting', expiresAt: data.expiresAt, prunedCount};
	}

	const sig = await decryptSignaturePayload({key, id, ciphertext: data.ciphertext});

	const metaFile = await readPrivateFile({
		auth,
		fullPath: `${APPLE_PRIVATE_FOLDER}/${id}/meta.json`,
		maxBytes: 512 * 1024,
		fetchFn,
		wait,
		rateLimiter,
	});
	let doc = null;
	if (metaFile) {
		const meta = JSON.parse(decoder.decode(metaFile.bytes));
		const origFile = await readPrivateFile({
			auth,
			fullPath: meta.originalPath,
			maxBytes: maxDocumentBytes,
			fetchFn,
			wait,
			rateLimiter,
		});
		if (origFile) {
			if (origFile.hash !== sig.documentSha256) {
				throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
			}
			const docKind = isSignatureKind(meta.kind) ? meta.kind : (classifySignatureFormat(meta.filename || filename) || 'pdf');
			doc = {
				kind: docKind,
				filename: meta.filename || filename,
				documentSha256: origFile.hash,
				boxes: Array.isArray(meta.boxes) ? meta.boxes : [],
				bytes: origFile.bytes,
			};
		}
	}

	if (!doc) {
		doc = await readAppleClientDocument({
			id,
			key,
			config: auth,
			fetch: fetchFn,
			now,
			wait,
			rateLimiter,
			maxDocumentBytes,
		});
		if (doc.documentSha256 !== sig.documentSha256) {
			throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
		}
	}

	const built = await buildSignedDocument({
		kind: doc.kind,
		filename: doc.filename || filename,
		originalBytes: doc.bytes,
		metaBoxes: doc.boxes,
		sigBoxes: sig.boxes,
		signedAt: sig.signedAt,
		documentSha256: sig.documentSha256,
		signerName: sig.signerName,
		signerLanguage: sig.signerLanguage,
	});
	const outName = built.filename;
	const signedBytes = built.bytes;

	const nowMs = now();
	const signedPath = `${APPLE_PRIVATE_FOLDER}/${id}/${outName}`;
	const receiptPath = `${APPLE_PRIVATE_FOLDER}/${id}/signed-receipt.json`;
	await savePrivateFile({auth, fullPath: signedPath, bytes: signedBytes, nowMs, fetchFn, wait, rateLimiter});
	await savePrivateFile({
		auth,
		fullPath: receiptPath,
		bytes: encoder.encode(JSON.stringify({
			v: 2,
			id,
			kind: built.kind,
			filename: outName,
			signedPath,
			signedAt: sig.signedAt,
			documentSha256: sig.documentSha256,
			...(built.open.length ? {open: built.open} : {}),
		})),
		nowMs,
		fetchFn,
		wait,
		rateLimiter,
	});

	const publicDeleted = await deletePublicRecordById({auth, id, fetchFn, wait, rateLimiter});
	try {
		await fetchFn(`${doorBase}/signature/s/${id}`, {
			method: 'DELETE',
			headers: {'X-Rapier-Sender': senderToken},
		});
	} catch (_) {}

	await dropApplePending({auth, id, nowMs: now(), fetchFn, wait, rateLimiter});
	return {
		status: 'Signed',
		kind: built.kind,
		signedAt: sig.signedAt,
		filename: outName,
		signedBytes,
		signedPdfBytes: signedBytes,
		openBoxes: built.open,
		privateSignedPath: signedPath,
		publicDeleted,
		alreadyInICloud: false,
		prunedCount,
	};
}

export async function deleteAppleSigningLink({
	target,
	id,
	senderToken,
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
} = {}) {
	const auth = makeAuthState(target);
	const doorBase = normalizeDoorBase(doorOrigin);
	const publicDeleted = await deletePublicRecordById({auth, id, fetchFn, wait, rateLimiter});
	await dropApplePending({auth, id, nowMs: now(), fetchFn, wait, rateLimiter});
	try { await pruneExpiredPublicRecords({target: auth, fetch: fetchFn, now, wait, rateLimiter}); } catch (_) {}
	const res = await fetchFn(`${doorBase}/signature/s/${id}`, {
		method: 'DELETE',
		headers: {'X-Rapier-Sender': senderToken},
	});
	return {deleted: res.ok || res.status === 404 || publicDeleted, publicDeleted};
}

export {readICloudRedirect};

export async function beginAppleSigningAuth({
	config = APPLE_PUBLIC_CONFIG,
	redirectUri = CALLBACK_URI,
	fetch: fetchFn = globalThis.fetch,
} = {}) {
	const cfg = resolvePublicConfig(config);
	return beginSignIn({...cfg, redirectUri, fetch: fetchFn});
}

export async function completeAppleSigningAuth(rawRedirect, {
	config = APPLE_PUBLIC_CONFIG,
	redirectUri = CALLBACK_URI,
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
} = {}) {
	const cfg = resolvePublicConfig(config);
	const tokens = readICloudRedirect(rawRedirect);
	const client = createOAuthClient({...cfg, redirectUri, fetch: fetchFn});
	const grant = await client.exchange({code: tokens});
	return {
		provider: 'icloud',
		...cfg,
		webAuthToken: grant.accessToken,
		userRecordName: grant.userRecordName,
		expiresAt: now() + ICLOUD_SESSION_SECONDS * 1000,
	};
}
