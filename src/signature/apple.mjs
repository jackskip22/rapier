// SPDX-License-Identifier: AGPL-3.0-only

import {
	DEFAULT_SIGNATURE_WIDTH,
	DEFAULT_SIGNATURE_HEIGHT,
	normalizeSignatureStrokes,
} from './box.mjs';
import {
	sha256Hex,
	encryptSignaturePayload,
	decryptSignaturePayload,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	makePathwayTwoAppleLinks,
} from './links.mjs';
import {writeSignedPdf, buildSignedMarkdownPdf} from './pdf-writer.mjs';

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
const MAX_JSON_BYTES = 4 * 1024 * 1024;
const MAX_QUERY_PAGES = 50;
const DELETE_BATCH_SIZE = 100;
const DEFAULT_QUOTA_COOLDOWN_SECONDS = 900;
const MAX_RETRY_WAIT_SECONDS = 15;

function fail(code, message, extra = {}) {
	return Object.assign(new Error(message), {code, ...extra});
}

export function isICloudContentOrigin(origin) {
	return typeof origin === 'string' && /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.icloud-content\.com$/i.test(origin);
}

export function publicRecordNameForId(id) {
	if (typeof id !== 'string' || !ID_RE.test(id)) throw fail('invalid_id', 'Invalid signing link.');
	return 'rs_' + id;
}

export async function privateRecordNameForPath(fullPath) {
	if (typeof fullPath !== 'string' || !fullPath) throw fail('invalid_path', 'A file path is required.');
	return 'rf_' + await sha256Hex(fullPath);
}

export async function ownerTagForSender(containerId, userRecordName) {
	if (typeof userRecordName !== 'string' || !userRecordName) throw fail('auth', APPLE_SIGNING_WORDS.authRequired);
	return sha256Hex('rapier-apple-owner:' + containerId + ':' + userRecordName);
}

function sanitizeFilename(name, fallback = 'document.pdf') {
	const cleaned = String(name || fallback)
		.replace(/[/\\\x00-\x1f\x7f]+/g, '-')
		.replace(/^\.+/, '')
		.trim()
		.slice(0, 120);
	return cleaned || fallback;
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

function checkedAssetUrl(rawUrl, leafName = null) {
	if (typeof rawUrl !== 'string' || !rawUrl || rawUrl.length > 8192) {
		throw fail('authority', 'CloudKit returned an invalid asset URL.');
	}
	const expanded = leafName === null ? rawUrl : rawUrl.replaceAll('${f}', encodeURIComponent(leafName));
	let url;
	try { url = new URL(expanded); } catch (_) { throw fail('authority', 'CloudKit returned an invalid asset URL.'); }
	if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || !isICloudContentOrigin(url.origin)) {
		throw fail('authority', 'Asset URL is outside Apple iCloud content hosts.');
	}
	return url;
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
		async rotate(response) {
			const next = response?.headers?.get?.('x-apple-cloudkit-web-auth-token')?.trim() || '';
			if (next && WEB_TOKEN_RE.test(next) && next !== webAuthToken) {
				webAuthToken = next;
				if (typeof target.rotateWebAuthToken === 'function') {
					await target.rotateWebAuthToken(next);
				} else if (typeof target.onWebAuthToken === 'function') {
					await target.onWebAuthToken(next);
				}
			}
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

async function uploadCloudKitAsset({auth, database, zoneID = null, recordName, recordType, fieldName, bytes, fetchFn, wait, rateLimiter}) {
	const reqPayload = {
		...(zoneID ? {zoneID} : {}),
		tokens: [{recordName, recordType, fieldName}],
	};
	const uploadReq = await ckPost({auth, database, subpath: 'assets/upload', payload: reqPayload, fetchFn, wait, rateLimiter});
	const tokenRow = uploadReq.body?.tokens?.[0];
	if (uploadReq.status !== 200 || !tokenRow?.url) {
		throw fail('provider', 'iCloud did not issue an upload address.', {status: uploadReq.status});
	}
	const uploadUrl = checkedAssetUrl(tokenRow.url);
	const uploaded = await fetchFn(uploadUrl.href, {
		method: 'POST',
		headers: {'Content-Type': 'application/octet-stream', Accept: 'application/json'},
		body: bytes,
	});
	if (uploaded.status === 413 || uploaded.status === 507) {
		rateLimiter.noteQuotaExceeded(DEFAULT_QUOTA_COOLDOWN_SECONDS);
		throw fail('quota_exceeded', APPLE_SIGNING_WORDS.quotaExceeded, {status: uploaded.status});
	}
	if (uploaded.status === 429 || uploaded.status === 503) {
		const retryAfter = parseRetryAfterSeconds(uploaded, null, 5);
		rateLimiter.noteThrottled(retryAfter);
		throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {status: uploaded.status, retryAfter});
	}
	if (uploaded.status !== 200 && uploaded.status !== 201) {
		throw fail('provider', 'iCloud did not confirm the upload.', {status: uploaded.status});
	}
	const receiptBody = JSON.parse(decoder.decode(await readBoundedBytes(uploaded, 256 * 1024)));
	if (!receiptBody?.singleFile || typeof receiptBody.singleFile !== 'object') {
		throw fail('response', 'iCloud did not return an upload receipt.');
	}
	return receiptBody.singleFile;
}

async function downloadCloudKitAsset({downloadURL, leafName, maxBytes, fetchFn, wait, rateLimiter, maxRetries = 2}) {
	const url = checkedAssetUrl(downloadURL, leafName);
	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		const res = await fetchFn(url.href, {method: 'GET'});
		if (res.status === 429 || res.status === 503) {
			const retryAfter = parseRetryAfterSeconds(res, null, Math.pow(2, attempt));
			if (attempt < maxRetries && retryAfter <= MAX_RETRY_WAIT_SECONDS) {
				await wait(retryAfter * 1000);
				continue;
			}
			rateLimiter.noteThrottled(retryAfter);
			throw fail('throttled', APPLE_SIGNING_WORDS.throttled, {status: res.status, retryAfter});
		}
		if (res.status === 404 || res.status === 410) return null;
		if (res.status !== 200) throw fail('provider', 'Could not download file from iCloud.', {status: res.status});
		return await readBoundedBytes(res, maxBytes);
	}
	return null;
}


async function ensurePrivateZone({auth, fetchFn, wait, rateLimiter}) {
	const res = await ckPost({
		auth,
		database: 'private',
		subpath: 'zones/modify',
		payload: {operations: [{operationType: 'create', zone: {zoneID: {zoneName: APPLE_PRIVATE_ZONE_NAME}}}]},
		fetchFn,
		wait,
		rateLimiter,
	});
	if (res.serverErrorCode === 'EXISTS') return;
	const item = res.body?.zones?.[0];
	if (res.status !== 200 || !item || (item.serverErrorCode && item.serverErrorCode !== 'EXISTS')) {
		throw fail('provider', 'Could not prepare your iCloud storage.');
	}
}

async function savePrivateFile({auth, fullPath, bytes, nowMs, fetchFn, wait, rateLimiter}) {
	await ensurePrivateZone({auth, fetchFn, wait, rateLimiter});
	const zoneID = {zoneName: APPLE_PRIVATE_ZONE_NAME};
	const recordName = await privateRecordNameForPath(fullPath);
	const fileHash = await sha256Hex(bytes);

	let existingTag = null;
	const lookup = await ckPost({
		auth,
		database: 'private',
		subpath: 'records/lookup',
		payload: {zoneID, records: [{recordName}], desiredKeys: ['path']},
		fetchFn,
		wait,
		rateLimiter,
	});
	const found = lookup.body?.records?.[0];
	if (found && !found.serverErrorCode && found.recordChangeTag) {
		existingTag = found.recordChangeTag;
	}

	const singleFile = await uploadCloudKitAsset({
		auth,
		database: 'private',
		zoneID,
		recordName,
		recordType: APPLE_PRIVATE_RECORD_TYPE,
		fieldName: 'asset',
		bytes,
		fetchFn,
		wait,
		rateLimiter,
	});

	const modified = await ckPost({
		auth,
		database: 'private',
		subpath: 'records/modify',
		payload: {
			zoneID,
			operations: [{
				operationType: existingTag ? 'replace' : 'create',
				record: {
					recordName,
					recordType: APPLE_PRIVATE_RECORD_TYPE,
					...(existingTag ? {recordChangeTag: existingTag} : {}),
					fields: {
						path: {value: fullPath, type: 'STRING'},
						hash: {value: fileHash, type: 'STRING'},
						size: {value: bytes.byteLength, type: 'INT64'},
						mtime: {value: nowMs, type: 'TIMESTAMP'},
						asset: {value: singleFile, type: 'ASSET'},
					},
				},
			}],
		},
		fetchFn,
		wait,
		rateLimiter,
	});
	const saved = modified.body?.records?.[0];
	if (modified.status !== 200 || !saved || saved.serverErrorCode) {
		throw fail('provider', 'Could not save file to your iCloud.');
	}
	return {recordName, path: fullPath, hash: fileHash, rev: saved.recordChangeTag};
}

async function readPrivateFile({auth, fullPath, maxBytes, fetchFn, wait, rateLimiter}) {
	const zoneID = {zoneName: APPLE_PRIVATE_ZONE_NAME};
	const recordName = await privateRecordNameForPath(fullPath);
	const lookup = await ckPost({
		auth,
		database: 'private',
		subpath: 'records/lookup',
		payload: {zoneID, records: [{recordName}], desiredKeys: ['path', 'hash', 'size', 'mtime', 'asset']},
		fetchFn,
		wait,
		rateLimiter,
	});
	if (lookup.serverErrorCode === 'ZONE_NOT_FOUND' || lookup.serverErrorCode === 'NOT_FOUND') return null;
	const item = lookup.body?.records?.[0];
	if (!item || item.serverErrorCode === 'NOT_FOUND' || item.serverErrorCode === 'ZONE_NOT_FOUND') return null;
	if (item.serverErrorCode) throw fail('provider', 'Could not read file from your iCloud.');
	const expectedHash = String(item.fields?.hash?.value || '');
	const expectedSize = Number(item.fields?.size?.value ?? -1);
	const downloadURL = item.fields?.asset?.value?.downloadURL;
	if (!downloadURL || !HEX64_RE.test(expectedHash) || expectedSize < 0 || expectedSize > maxBytes) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	const leaf = fullPath.slice(fullPath.lastIndexOf('/') + 1);
	const bytes = await downloadCloudKitAsset({downloadURL, leafName: leaf, maxBytes, fetchFn, wait, rateLimiter});
	if (!bytes) return null;
	if (bytes.byteLength !== expectedSize || await sha256Hex(bytes) !== expectedHash) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	return {bytes, hash: expectedHash, rev: item.recordChangeTag};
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
	let continuationMarker = null;

	for (let page = 0; page < MAX_QUERY_PAGES; page++) {
		const res = await ckPost({
			auth,
			database: 'public',
			subpath: 'records/query',
			payload: {
				query: {recordType: APPLE_PUBLIC_RECORD_TYPE},
				desiredKeys: ['docSize', 'expiresAt', 'createdAt', 'ownerTag'],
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
			const expiresAt = Number(rec.fields?.expiresAt?.value ?? 0);
			if (expiresAt <= nowMs) expired.push(rec);
			else active.push(rec);
		}
		if (!res.body.continuationMarker || res.body.continuationMarker === continuationMarker) break;
		continuationMarker = res.body.continuationMarker;
	}

	let prunedCount = 0;
	if (pruneExpired && expired.length) {
		for (let i = 0; i < expired.length; i += DELETE_BATCH_SIZE) {
			const batch = expired.slice(i, i + DELETE_BATCH_SIZE);
			try {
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
						if (row?.deleted === true) prunedCount++;
					}
				}
			} catch (err) {
				if (err?.code !== 'permission') throw err;
			}
		}
	}

	let totalAssetBytes = 0;
	let rolling24hTransferBytes = 0;
	let senderOpenCount = 0;
	const dayAgo = nowMs - 86400 * 1000;

	for (const rec of active) {
		const docSize = Math.max(0, Number(rec.fields?.docSize?.value || 0));
		const createdAt = Number(rec.fields?.createdAt?.value || 0);
		totalAssetBytes += docSize;
		if (createdAt >= dayAgo) rolling24hTransferBytes += docSize * 2;
		if (ownerTag && rec.fields?.ownerTag?.value === ownerTag) senderOpenCount++;
	}

	return {
		prunedCount,
		activeCount: active.length,
		totalAssetBytes,
		totalDatabaseBytes: active.length * ESTIMATED_PUBLIC_RECORD_DB_BYTES,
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
	if (rawBytes > maxDocumentBytes || encryptedBytes > maxDocumentBytes) {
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
	if (usage.totalDatabaseBytes + ESTIMATED_PUBLIC_RECORD_DB_BYTES > guardLimits.maxDatabaseBytes) {
		throw fail('quota_guard', APPLE_SIGNING_WORDS.quotaGuard, {
			metric: 'databaseStorage',
			current: usage.totalDatabaseBytes,
			needed: ESTIMATED_PUBLIC_RECORD_DB_BYTES,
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
		payload: {records: [{recordName}], desiredKeys: ['expiresAt']},
		fetchFn,
		wait,
		rateLimiter,
	});
	const rec = lookup.body?.records?.[0];
	if (!rec || rec.serverErrorCode === 'NOT_FOUND') return false;
	if (rec.serverErrorCode || !rec.recordChangeTag) return false;
	const del = await ckPost({
		auth,
		database: 'public',
		subpath: 'records/modify',
		payload: {
			operations: [{
				operationType: 'delete',
				record: {
					recordName,
					recordType: APPLE_PUBLIC_RECORD_TYPE,
					recordChangeTag: rec.recordChangeTag,
				},
			}],
		},
		fetchFn,
		wait,
		rateLimiter,
	});
	return del.body?.records?.[0]?.deleted === true;
}

function normalizeDoorBase(doorOrigin) {
	return String(doorOrigin || '').replace(/\/+$/, '');
}


export async function sendAppleSigningLink({
	target,
	kind,
	filename,
	pdfBytes = null,
	markdown = '',
	boxes = [],
	ttlSeconds = MAX_APPLE_TTL_SECONDS,
	pushSubscription = null,
	baseUrl = 'https://rapier.website/signature',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_APPLE_DOCUMENT_BYTES,
	maxOpenLinksPerSender = MAX_APPLE_OPEN_LINKS_PER_SENDER,
	guardLimits = APPLE_CLOUDKIT_GUARD_LIMITS,
} = {}) {
	if (kind !== 'pdf' && kind !== 'markdown') throw fail('invalid_kind', 'Unsupported document format.');
	const auth = makeAuthState(target);
	const cleanTtl = Math.min(MAX_APPLE_TTL_SECONDS, Math.max(86400, Number(ttlSeconds) || MAX_APPLE_TTL_SECONDS));
	const effectiveTtl = ALLOWED_APPLE_TTL_SECONDS.includes(cleanTtl) ? cleanTtl : MAX_APPLE_TTL_SECONDS;
	const cleanName = sanitizeFilename(filename, kind === 'pdf' ? 'document.pdf' : 'document.md');
	const rawBytes = kind === 'pdf'
		? (pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0))
		: encoder.encode(String(markdown || ''));

	if (!rawBytes.byteLength) throw fail('empty_document', 'Choose a file first.');
	if (rawBytes.byteLength > maxDocumentBytes) {
		throw fail('too_large', APPLE_SIGNING_WORDS.tooLarge, {size: rawBytes.byteLength, limit: maxDocumentBytes});
	}

	const senderTag = await ownerTagForSender(auth.containerId, auth.userRecordName || auth.webAuthToken);
	rateLimiter.checkSender(senderTag);

	const documentSha256 = await sha256Hex(rawBytes);
	const links = await makePathwayTwoAppleLinks({baseUrl, filename: cleanName});
	const encryptedBytes = await encryptPathwayTwoDocument({
		key: links.key,
		id: links.id,
		kind,
		filename: cleanName,
		markdown: kind === 'markdown' ? String(markdown || '') : '',
		pdfBytes: kind === 'pdf' ? rawBytes : null,
		boxes,
		documentSha256,
	});
	if (encryptedBytes.byteLength > maxDocumentBytes) {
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
		kind,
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
		})),
	};
	await savePrivateFile({auth, fullPath: originalPath, bytes: rawBytes, nowMs, fetchFn, wait, rateLimiter});
	await savePrivateFile({auth, fullPath: metaPath, bytes: encoder.encode(JSON.stringify(privateMeta)), nowMs, fetchFn, wait, rateLimiter});

	const recordName = publicRecordNameForId(links.id);
	const docHash = await sha256Hex(encryptedBytes);
	const singleFile = await uploadCloudKitAsset({
		auth,
		database: 'public',
		recordName,
		recordType: APPLE_PUBLIC_RECORD_TYPE,
		fieldName: 'docAsset',
		bytes: encryptedBytes,
		fetchFn,
		wait,
		rateLimiter,
	});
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
						docAsset: {value: singleFile, type: 'ASSET'},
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

	const doorBase = normalizeDoorBase(doorOrigin);
	const slotRes = await fetchFn(`${doorBase}/signature/s/${links.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({
			senderHash: links.senderHash,
			ttlSeconds: effectiveTtl,
			...(pushSubscription ? {pushSubscription} : {}),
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
	const slotJson = await slotRes.json().catch(() => ({}));
	rateLimiter.recordSender(senderTag);

	return {
		...links,
		expiresAt,
		originalPath,
		publicRecordName: recordName,
		encryptedBytes: encryptedBytes.byteLength,
		pushRegistered: Boolean(slotJson?.pushRegistered),
		usage: {
			...usage,
			activeCount: usage.activeCount + 1,
			totalAssetBytes: usage.totalAssetBytes + encryptedBytes.byteLength,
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
			desiredKeys: ['docAsset', 'docSize', 'docHash', 'expiresAt'],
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
	const downloadURL = rec.fields?.docAsset?.value?.downloadURL;
	if (!downloadURL || !HEX64_RE.test(docHash) || docSize <= 0 || docSize > maxDocumentBytes) {
		throw fail('tampered', APPLE_SIGNING_WORDS.tampered);
	}
	const encryptedBytes = await downloadCloudKitAsset({
		downloadURL,
		leafName: recordName + '.bin',
		maxBytes: maxDocumentBytes,
		fetchFn,
		wait,
		rateLimiter,
	});
	if (!encryptedBytes) {
		throw fail('not_found', 'Signing link expired or was deleted.');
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
				return {
					status: 'Signed',
					signedAt: receipt.signedAt,
					filename: receipt.filename,
					signedPdfBytes: signedFile.bytes,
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
			doc = {
				kind: meta.kind,
				filename: meta.filename || filename,
				documentSha256: origFile.hash,
				boxes: Array.isArray(meta.boxes) ? meta.boxes : [],
				pdfBytes: meta.kind === 'pdf' ? origFile.bytes : null,
				markdown: meta.kind === 'markdown' ? decoder.decode(origFile.bytes) : '',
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

	const stem = sanitizeFilename(doc.filename || filename, 'document').replace(/\.[^.]+$/, '') || 'document';
	const outName = stem.endsWith('-signed') ? stem + '.pdf' : stem + '-signed.pdf';
	let signedPdfBytes;
	if (doc.kind === 'pdf' && doc.pdfBytes) {
		const metaBoxMap = new Map((doc.boxes || []).map(b => [b.id, b]));
		const placements = sig.boxes.map(b => {
			const base = metaBoxMap.get(b.id) || {};
			return {
				pageIndex: b.pageIndex ?? base.pageIndex ?? 0,
				x: b.x ?? base.x ?? 72,
				y: b.y ?? base.y ?? 540,
				width: b.width ?? base.width ?? 180,
				height: b.height ?? base.height ?? 46,
				svgWidth: b.viewW || base.viewW || DEFAULT_SIGNATURE_WIDTH,
				svgHeight: b.viewH || base.viewH || DEFAULT_SIGNATURE_HEIGHT,
				strokes: normalizeSignatureStrokes(b.strokes),
			};
		});
		signedPdfBytes = await writeSignedPdf(doc.pdfBytes, placements, {
			signedAt: sig.signedAt,
			documentSha256: sig.documentSha256,
		});
	} else {
		signedPdfBytes = await buildSignedMarkdownPdf({
			markdown: doc.markdown,
			boxes: sig.boxes,
			signedAt: sig.signedAt,
			documentSha256: sig.documentSha256,
		});
	}

	const nowMs = now();
	const signedPath = `${APPLE_PRIVATE_FOLDER}/${id}/${outName}`;
	const receiptPath = `${APPLE_PRIVATE_FOLDER}/${id}/signed-receipt.json`;
	await savePrivateFile({auth, fullPath: signedPath, bytes: signedPdfBytes, nowMs, fetchFn, wait, rateLimiter});
	await savePrivateFile({
		auth,
		fullPath: receiptPath,
		bytes: encoder.encode(JSON.stringify({
			v: 2,
			id,
			filename: outName,
			signedPath,
			signedAt: sig.signedAt,
			documentSha256: sig.documentSha256,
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

	return {
		status: 'Signed',
		signedAt: sig.signedAt,
		filename: outName,
		signedPdfBytes,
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
	try { await pruneExpiredPublicRecords({target: auth, fetch: fetchFn, now, wait, rateLimiter}); } catch (_) {}
	const res = await fetchFn(`${doorBase}/signature/s/${id}`, {
		method: 'DELETE',
		headers: {'X-Rapier-Sender': senderToken},
	});
	return {deleted: res.ok || res.status === 404 || publicDeleted, publicDeleted};
}
