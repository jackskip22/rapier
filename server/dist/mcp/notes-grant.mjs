// SPDX-License-Identifier: AGPL-3.0-only
import {base64url, fromBase64url} from '../agent/door-identity.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {editorSecretUsable, editorSecretKeyMaterial} from './editor-keys.mjs';
import {DOOR_LIMITS, getKnownDoorRows} from './limits.mjs';
const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const NOTES_CODE = /^[A-HJ-NP-Z]{8}$/;
const shownCode = code => code.slice(0, 4) + '-' + code.slice(4);
import {consistentGrants, browserOwner, oauthOrigin} from './oauth.mjs';
import {plainStore, plainPlace} from '../notes/plain-stores.mjs';
import {createWorkspacePlainStore} from '../notes/plain-workspace.mjs';
import {createOAuthClient} from '../notes/cloudflare-oauth.mjs';
import {providerOAuth} from '../notes/sync-providers.mjs';
import {createWorkspaceOAuth} from '../notes/workspace-oauth.mjs';

export const GRANT_PROVIDERS = Object.freeze(['cloudflare', 'workspace', 'github', 's3', 'webdav']);
export const DEVICE_FOLDER_PROVIDERS = Object.freeze(['folder', 'companion', 'local']);
export const DEVICE_FOLDER_LINE = 'A folder on a device stays out of reach of the Door.';
export const UNSUPPORTED_PROVIDER_LINE = 'Agent access supports Cloudflare, GitHub, S3, and WebDAV.';

const GRANT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const GRANT_ID = /^ng_[A-Za-z0-9_-]{43}$/;
const MARKER_HEX = /^[0-9a-f]{32}$/;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true});

const randomToken = prefix => prefix + base64url(crypto.getRandomValues(new Uint8Array(32)));
const randomCode = () => {
	let code = '';
	while (code.length < 8) {
		for (const b of crypto.getRandomValues(new Uint8Array(8))) {
			if (b < 240 && code.length < 8) code += PAIR_ALPHABET[b % 24];
		}
	}
	return code;
};

function constantTimeSameHex(a, b) {
	if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

async function grantAesKey(secret, grantId, usages) {
	const raw = editorSecretKeyMaterial(secret, 'rapier-notes-grant-v1\0' + grantId);
	const keyBytes = await crypto.subtle.digest('SHA-256', raw);
	return crypto.subtle.importKey('raw', keyBytes, {name: 'AES-GCM'}, false, usages);
}

async function sealGrantPayload(secret, grantId, provider, payload) {
	const key = await grantAesKey(secret, grantId, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const aad = encoder.encode(grantId + '\0' + provider);
	const plain = encoder.encode(JSON.stringify(payload));
	let cipher;
	try { cipher = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: aad}, key, plain)); }
	finally { plain.fill(0); }
	const out = new Uint8Array(iv.length + cipher.length);
	out.set(iv, 0); out.set(cipher, iv.length);
	return base64url(out);
}

async function unsealGrantPayload(secret, grantId, provider, sealed) {
	const raw = fromBase64url(sealed);
	if (!raw || raw.length < 29) throw new Error('grant_unreadable');
	const key = await grantAesKey(secret, grantId, ['decrypt']);
	const aad = encoder.encode(grantId + '\0' + provider);
	const plain = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: aad}, key, raw.subarray(12)));
	try { return JSON.parse(decoder.decode(plain)); }
	finally { plain.fill(0); }
}

const NOTE_REF_KEYS = new Map();
export async function noteRefForFile(secret, grantId, file) {
	const cacheId = sha256(String(secret)) + ':' + grantId;
	let keyPromise = NOTE_REF_KEYS.get(cacheId);
	if (!keyPromise) {
		const raw = editorSecretKeyMaterial(secret, 'rapier-notes-ref-v1\0' + grantId);
		keyPromise = crypto.subtle.importKey('raw', raw, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
		if (NOTE_REF_KEYS.size >= 32) NOTE_REF_KEYS.delete(NOTE_REF_KEYS.keys().next().value);
		NOTE_REF_KEYS.set(cacheId, keyPromise);
	}
	const key = await keyPromise;
	const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(file)));
	return 'note_' + Array.from(sig.subarray(0, 12), b => b.toString(16).padStart(2, '0')).join('');
}

function ephemeralDisk(seed = {}) {
	const map = new Map();
	for (const [k, v] of Object.entries(seed || {})) {
		if (typeof v === 'string') map.set(k, fromBase64url(v));
	}
	return {
		map,
		async get(key) { const v = map.get(key); return v ? v.slice() : null; },
		async put(key, bytes) { map.set(key, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
		async delete(key) { map.delete(key); },
	};
}

function exportCapabilitySeed(disk) {
	const out = {};
	for (const [key, bytes] of disk.map.entries()) {
		if (key.startsWith('github/admission/')) { out[key] = base64url(bytes); continue; }
		if (key.startsWith('sync-cursor:')) {
			try {
				const parsed = JSON.parse(decoder.decode(bytes));
				const proof = parsed?.snapshot?.proof;
				if (proof) out.cursorProof = {place: parsed.place, proof};
			} catch {}
		}
	}
	return out;
}

async function seedDisk(seed = {}) {
	const disk = ephemeralDisk();
	for (const [key, value] of Object.entries(seed || {})) {
		if (key.startsWith('github/admission/') && typeof value === 'string') disk.map.set(key, fromBase64url(value));
	}
	if (seed?.cursorProof?.place && seed.cursorProof.proof) {
		const snapshot = seed.cursorProof.proof === true ? {proof: true} : {proof: seed.cursorProof.proof, rows: [], token: null, reports: true, fallback: []};
		const body = JSON.stringify({place: seed.cursorProof.place, snapshot});
		const hash = sha256(body);
		disk.map.set('sync-cursor:' + seed.cursorProof.place, encoder.encode('{"hash":"' + hash + '",' + body.slice(1)));
	}
	return disk;
}

function storeFetchOf(env) {
	return typeof env?.NOTES_FETCH === 'function' ? env.NOTES_FETCH : globalThis.fetch.bind(globalThis);
}

function authorizeEndpoint(target) {
	const parsed = target instanceof URL ? target : URL.parse(String(target?.url || target || ''));
	if (!parsed) return false;
	return parsed.protocol === 'https:' && target?.network !== 'lan';
}

async function refreshGrantToken(payload, fetchFn) {
	const {provider, token} = payload;
	if (!token?.refreshToken) return null;
	if (provider === 'cloudflare') {
		const client = createOAuthClient({fetch: fetchFn, clientId: token.clientId, redirectUri: token.redirectUri});
		try {
			const next = await client.refresh({refreshToken: token.refreshToken});
			return {...token, accessToken: next.accessToken, refreshToken: next.refreshToken || token.refreshToken,
				expiresAt: Number.isFinite(next.expiresIn) ? Date.now() + next.expiresIn * 1000 : token.expiresAt};
		} finally { client.pause?.(); }
	}
	if (provider === 'github') {
		const client = providerOAuth('github', {fetch: fetchFn, clientId: token.clientId, redirectUri: token.redirectUri, appSlug: token.appSlug});
		try {
			const next = await client.refresh({refreshToken: token.refreshToken});
			return {...token, accessToken: next.accessToken, refreshToken: next.refreshToken || token.refreshToken,
				expiresAt: Number.isFinite(next.expiresIn) ? Date.now() + next.expiresIn * 1000 : token.expiresAt};
		} finally { client.pause?.(); }
	}
	if (provider === 'workspace' && token.context) {
		const client = createWorkspaceOAuth({fetch: fetchFn});
		try {
			const next = await client.refresh(token.context, token.refreshToken);
			return {...token, accessToken: next.accessToken, refreshToken: next.refreshToken ?? token.refreshToken, expiresAt: next.expiresAt};
		} finally { client.pause?.(); }
	}
	return null;
}

async function buildAndVerifyStore(payload, fetchFn, {initial = false, signal} = {}) {
	const {provider, place, marker, storePlace, settings = {}, token, diskSeed} = payload;
	if (provider === 'workspace') {
		const store = createWorkspacePlainStore({
			fetch: fetchFn, signal, token: token?.accessToken || token,
			endpoint: settings.endpoint || place,
			...(settings.folder ? {folder: settings.folder} : {}),
			...(settings.workspaceId ? {workspaceId: settings.workspaceId} : {}),
			allowAreaRemove: true,
		});
		const identity = await store.destinationIdentity();
		return {store, cards: false, diskSeed: {}, storePlace: store.place, marker: null, identity};
	}
	if (!MARKER_HEX.test(marker || '')) throw Object.assign(new Error('Destination marker is missing or invalid.'), {code: 'connection'});
	const where = plainPlace(provider, place);
	const disk = await seedDisk(diskSeed);
	if (provider === 'github' && settings.admissionProof && settings.binding?.admission) {
		disk.map.set('github/admission/' + settings.binding.admission, fromBase64url(settings.admissionProof));
	}
	const store = plainStore(provider, {
		place: where,
		token: token ? {accessToken: token.accessToken} : undefined,
		settings: {...settings, place: storePlace, disk},
		fetch: (input, init) => fetchFn(input, signal ? {...init, signal} : init),
		authorizeEndpoint,
	});
	const identity = await store.destinationIdentity({create: false});
	if (identity.marker !== marker) throw Object.assign(new Error('Destination marker did not match.'), {code: 'connection'});
	if (provider === 'github') {
		const hasProof = settings.binding?.admission && disk.map.has('github/admission/' + settings.binding.admission);
		await store.connect(hasProof ? {reconnect: true} : undefined);
	} else {
		await store.connect();
	}
	const resolvedPlace = store.place;
	if (storePlace && resolvedPlace !== storePlace) throw Object.assign(new Error('Destination binding did not match.'), {code: 'connection'});
	const nextSeed = initial ? exportCapabilitySeed(disk) : (diskSeed || exportCapabilitySeed(disk));
	const nextBinding = provider === 'github' ? {...settings.binding, ...store.binding} : settings.binding;
	return {store, cards: true, diskSeed: nextSeed, storePlace: resolvedPlace, marker, settings: {...settings, ...(nextBinding ? {binding: nextBinding} : {})}};
}

function kvOf(env) {
	return consistentGrants(env)?.OAUTH_KV || null;
}

async function deleteGrantById(kv, grantId) {
	if (!kv || !GRANT_ID.test(grantId || '')) return false;
	const record = await kv.get('notes-grant:' + grantId, 'json');
	if (!record) return false;
	await kv.delete('notes-grant:' + grantId);
	if (record.code) await kv.delete('notes-code:' + record.code);
	if (record.ownerKey) {
		const owner = await kv.get('notes-owner:' + record.ownerKey, 'json');
		if (owner?.grantId === grantId) await kv.delete('notes-owner:' + record.ownerKey);
	}
	return true;
}

export async function ownerNotesGrant(env, ownerKey) {
	const kv = kvOf(env);
	if (!kv || typeof ownerKey !== 'string' || !ownerKey) return null;
	const pointer = await kv.get('notes-owner:' + ownerKey, 'json');
	if (!pointer?.grantId) return null;
	const record = await kv.get('notes-grant:' + pointer.grantId, 'json');
	if (!record || record.expiresAt <= Date.now()) {
		await kv.delete('notes-owner:' + ownerKey);
		return null;
	}
	return record.id;
}

export async function bindOwnerNotesGrant(env, ownerKey, grantId) {
	const kv = kvOf(env);
	if (!kv || typeof ownerKey !== 'string' || !ownerKey || !GRANT_ID.test(grantId || '')) return false;
	const previous = await kv.get('notes-owner:' + ownerKey, 'json');
	if (previous?.grantId && previous.grantId !== grantId) await deleteGrantById(kv, previous.grantId);
	const record = await kv.get('notes-grant:' + grantId, 'json');
	const exp = Math.ceil(((record?.expiresAt || (Date.now() + GRANT_TTL_MS))) / 1000);
	await kv.put('notes-owner:' + ownerKey, JSON.stringify({grantId}), {expiration: exp});
	if (record) await kv.put('notes-grant:' + grantId, JSON.stringify({...record, ownerKey, paired: true}), {expiration: exp});
	return true;
}

export async function consumeNotesGrantCode(env, rawCode) {
	const kv = kvOf(env);
	const code = String(rawCode || '').replace(/[\s-]/g, '').toUpperCase();
	if (!kv || !NOTES_CODE.test(code)) return null;
	const entry = await kv.get('notes-code:' + code, 'json');
	if (!entry) return null;
	await kv.delete('notes-code:' + code);
	if (!GRANT_ID.test(entry.grantId || '') || !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= Date.now()) return null;
	const record = await kv.get('notes-grant:' + entry.grantId, 'json');
	if (!record || record.expiresAt <= Date.now()) return null;
	await kv.put('notes-grant:' + entry.grantId, JSON.stringify({...record, code: null, paired: true}), {expiration: Math.ceil(record.expiresAt / 1000)});
	return record.id;
}

export async function openGrantedStore(env, grantId, {signal} = {}) {
	if (!editorSecretUsable(env?.EDITOR_KEY_SECRET)) return {available: false, reason: 'notes_unavailable', hint: 'Notes storage is unavailable on this deployment.'};
	const kv = kvOf(env);
	if (!kv || !GRANT_ID.test(grantId || '')) return {available: false, revoked: true};
	const record = await kv.get('notes-grant:' + grantId, 'json');
	if (!record || record.expiresAt <= Date.now()) return {available: false, revoked: true};
	let payload;
	try { payload = await unsealGrantPayload(env.EDITOR_KEY_SECRET, record.id, record.provider, record.sealed); }
	catch { return {available: false, revoked: true}; }
	const fetchFn = storeFetchOf(env);
	let updatedToken = null;
	if (payload.token?.expiresAt && payload.token.expiresAt <= Date.now() + 30000 && payload.token.refreshToken) {
		try {
			updatedToken = await refreshGrantToken(payload, fetchFn);
			if (updatedToken) payload = {...payload, token: updatedToken};
		} catch {
			return {available: false, reason: 'notes_sync_sign_in_required', hint: 'The storage sign-in expired. Open Notes, open Sync, and sign in again.'};
		}
	}
	let opened;
	try {
		opened = await buildAndVerifyStore(payload, fetchFn, {initial: false, signal});
	} catch (error) {
		if (error?.code === 'auth' && payload.token?.refreshToken && !updatedToken) {
			try {
				updatedToken = await refreshGrantToken(payload, fetchFn);
				if (updatedToken) {
					payload = {...payload, token: updatedToken};
					opened = await buildAndVerifyStore(payload, fetchFn, {initial: false, signal});
				}
			} catch (retryError) { error = retryError; }
		}
		if (!opened) {
			const reason = error?.code === 'auth' || error?.code === 'permission' ? 'notes_sync_sign_in_required'
				: error?.code === 'connection' || error?.code === 'authority' ? 'notes_destination_changed'
				: 'notes_store_unreachable';
			const hint = reason === 'notes_sync_sign_in_required'
				? 'Your storage refused access. Check Sync in Notes and grant the library again.'
				: reason === 'notes_destination_changed'
				? 'The synced folder marker changed. Open Sync in Notes to check the folder.'
				: 'The synced storage could not be reached right now. Try again shortly.';
			return {available: false, reason, hint};
		}
	}
	if (updatedToken) {
		const sealed = await sealGrantPayload(env.EDITOR_KEY_SECRET, record.id, record.provider, payload);
		const fresh = await kv.get('notes-grant:' + record.id, 'json');
		if (fresh) await kv.put('notes-grant:' + record.id, JSON.stringify({...fresh, sealed}), {expiration: Math.ceil(fresh.expiresAt / 1000)});
	}
	return {available: true, grantId: record.id, provider: record.provider, place: payload.place, cards: opened.cards, store: opened.store};
}

function allowedGrantOrigin(request, env) {
	const origin = request.headers.get('Origin');
	if (!origin) return '';
	let door = '';
	try { door = oauthOrigin(env); } catch {}
	const configured = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
	const allowed = new Set(['https://rapier.website', door, ...configured].filter(Boolean));
	if (allowed.has(origin)) return origin;
	let parsed; try { parsed = new URL(origin); } catch { return ''; }
	const doorUrl = door ? URL.parse(door) : null;
	if ((env.ALLOW_UNMETERED_CREATE === 'true' || doorUrl && ['127.0.0.1', 'localhost', '[::1]'].includes(doorUrl.hostname)) &&
		parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) return origin;
	return '';
}

function grantJson(status, body, origin = '') {
	const headers = {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'};
	if (origin) {
		headers['Access-Control-Allow-Origin'] = origin;
		headers['Access-Control-Allow-Credentials'] = 'true';
		headers['Vary'] = 'Origin';
	}
	return new Response(JSON.stringify(body), {status, headers});
}

async function readBoundedJson(request, maxBytes = 32768) {
	if (!request.body) return null;
	const reader = request.body.getReader(), parts = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) { await reader.cancel().catch(() => {}); return null; }
			parts.push(value);
		}
	} finally { reader.releaseLock(); }
	const bytes = new Uint8Array(total);
	let at = 0;
	for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
	try { return JSON.parse(decoder.decode(bytes)); } catch { return null; }
}

function sanitizeGrantInput(body) {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return {error: 'Invalid grant request.'};
	const provider = String(body.provider || '').trim().toLowerCase();
	if (DEVICE_FOLDER_PROVIDERS.includes(provider)) return {error: DEVICE_FOLDER_LINE, code: 'notes_device_folder_unreachable'};
	if (!GRANT_PROVIDERS.includes(provider)) return {error: UNSUPPORTED_PROVIDER_LINE, code: 'notes_provider_unsupported'};
	const place = typeof body.place === 'string' ? body.place.trim() : '';
	if (!place || place.length > 512) return {error: 'Choose a synced folder in Notes first.', code: 'notes_place_invalid'};
	const marker = body.marker == null ? null : String(body.marker).trim();
	if (provider !== 'workspace' && !MARKER_HEX.test(marker || '')) return {error: 'Connect plain files in Notes before turning on Agent access.', code: 'notes_marker_invalid'};
	const storePlace = typeof body.storePlace === 'string' && body.storePlace.length <= 2048 ? body.storePlace : undefined;
	const rawSettings = body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings) ? body.settings : {};
	const settings = {};
	for (const key of ['accountId', 'scriptName', 'endpoint', 'workspaceId', 'folder', 'repository', 'branch', 'repositoryId', 'repositoryNodeId', 'installationId', 'region', 'bucket', 'addressingStyle', 'accessKeyId', 'secretAccessKey', 'username', 'password', 'admissionProof']) {
		if (rawSettings[key] !== undefined && (typeof rawSettings[key] === 'string' || typeof rawSettings[key] === 'number')) settings[key] = rawSettings[key];
	}
	if (rawSettings.binding && typeof rawSettings.binding === 'object' && !Array.isArray(rawSettings.binding)) settings.binding = rawSettings.binding;
	let token = undefined;
	if (body.token && typeof body.token === 'object' && !Array.isArray(body.token) && typeof body.token.accessToken === 'string' && body.token.accessToken) {
		token = {
			accessToken: body.token.accessToken,
			...(typeof body.token.refreshToken === 'string' && body.token.refreshToken ? {refreshToken: body.token.refreshToken} : {}),
			...(Number.isFinite(body.token.expiresAt) ? {expiresAt: body.token.expiresAt} : {}),
			...(typeof body.token.clientId === 'string' ? {clientId: body.token.clientId} : {}),
			...(typeof body.token.redirectUri === 'string' ? {redirectUri: body.token.redirectUri} : {}),
			...(typeof body.token.appSlug === 'string' ? {appSlug: body.token.appSlug} : {}),
			...(body.token.context && typeof body.token.context === 'object' ? {context: body.token.context} : {}),
		};
	}
	return {payload: {provider, place, marker, storePlace, settings, ...(token ? {token} : {})}};
}

export async function handleNotesGrant(request, env) {
	const path = new URL(request.url).pathname;
	if (!['/notes/grant', '/notes/revoke', '/notes/status'].includes(path)) return null;
	const origin = allowedGrantOrigin(request, env);
	if (request.headers.has('Origin') && !origin) return grantJson(403, {error: 'origin_not_allowed', message: 'Origin is not allowed.'});
	if (request.method === 'OPTIONS') {
		return new Response(null, {status: 204, headers: {
			'Cache-Control': 'no-store',
			'Access-Control-Allow-Methods': 'POST, OPTIONS',
			'Access-Control-Allow-Headers': 'Content-Type',
			...(origin ? {'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin'} : {}),
		}});
	}
	if (request.method !== 'POST') return grantJson(405, {error: 'method_not_allowed'}, origin);
	if (!editorSecretUsable(env?.EDITOR_KEY_SECRET) || !kvOf(env)) return grantJson(503, {error: 'notes_grant_unavailable', message: 'Agent access is unavailable right now.'}, origin);
	const clientIpHash = sha256(request.headers.get('CF-Connecting-IP') || 'anonymous');
	if (typeof env?.EDITOR_CALLS?.limit === 'function') {
		const {success} = await env.EDITOR_CALLS.limit({key: 'notes-http:' + clientIpHash});
		if (success !== true) return grantJson(429, {error: 'rate_limited', message: 'Too many Notes grant requests. Try again in a minute.'}, origin);
	}
	if (path === '/notes/grant') {
		const today = new Date(Date.now()).toISOString().slice(0, 10);
		const known = getKnownDoorRows(env, today);
		if (known && known.rows >= (Number(env?.DOOR_ROWS_PER_DAY) || DOOR_LIMITS.doorRowsPerDay))
			return grantJson(429, {error: 'door_write_budget', message: 'Rapier\'s free server has reached today\'s save limit. Try again after 00:00 UTC.'}, origin);
		if (env?.BUDGET?.get && env?.BUDGET?.idFromName) {
			const res = await env.BUDGET.get(env.BUDGET.idFromName('notes-grant-hour:' + clientIpHash)).fetch(new Request('https://rapier.internal/take', {
				method: 'POST', headers: {'Content-Type': 'application/json'},
				body: JSON.stringify({limit: DOOR_LIMITS.consentsPerAddressPerHour, windowMs: DOOR_LIMITS.hourMs}),
			}));
			const taken = res.ok ? await res.json().catch(() => null) : null;
			if (taken && taken.allowed === false)
				return grantJson(429, {error: 'rate_limited', message: 'Too many Notes grant attempts this hour. Try again later.'}, origin);
		}
	}
	const kv = kvOf(env);
	const body = await readBoundedJson(request);
	if (!body) return grantJson(400, {error: 'invalid_request', message: 'Invalid grant request.'}, origin);

	if (path === '/notes/revoke') {
		const grantId = String(body.grantId || '');
		const revokeToken = String(body.revokeToken || '');
		if (!GRANT_ID.test(grantId) || !revokeToken) return grantJson(400, {error: 'invalid_request'}, origin);
		const record = await kv.get('notes-grant:' + grantId, 'json');
		if (!record) return grantJson(200, {revoked: true, granted: false}, origin);
		if (!constantTimeSameHex(sha256(revokeToken), record.revokeHash)) return grantJson(403, {error: 'forbidden'}, origin);
		await deleteGrantById(kv, grantId);
		return grantJson(200, {revoked: true, granted: false}, origin);
	}

	if (path === '/notes/status') {
		const grantId = String(body.grantId || '');
		const revokeToken = String(body.revokeToken || '');
		if (!GRANT_ID.test(grantId) || !revokeToken) return grantJson(400, {error: 'invalid_request'}, origin);
		const record = await kv.get('notes-grant:' + grantId, 'json');
		if (!record || record.expiresAt <= Date.now()) return grantJson(200, {granted: false}, origin);
		if (!constantTimeSameHex(sha256(revokeToken), record.revokeHash)) return grantJson(403, {error: 'forbidden'}, origin);
		let code = null;
		if (NOTES_CODE.test(record.code || '') && !record.paired) {
			const codeRow = await kv.get('notes-code:' + record.code, 'json');
			if (codeRow && codeRow.expiresAt > Date.now()) code = shownCode(record.code);
		}
		return grantJson(200, {granted: true, paired: !!record.paired, ownerBound: !!record.ownerKey, code}, origin);
	}

	const checked = sanitizeGrantInput(body);
	if (checked.error) return grantJson(400, {error: checked.code || 'invalid_grant', message: checked.error}, origin);
	const fetchFn = storeFetchOf(env);
	let verified;
	try {
		verified = await buildAndVerifyStore(checked.payload, fetchFn, {initial: true, signal: request.signal});
	} catch (error) {
		const message = error?.code === 'auth' || error?.code === 'permission'
			? 'Storage refused access. Check your Sync sign-in or key in Notes.'
			: 'The Door could not verify this synced folder. Sync once in Notes first.';
		return grantJson(400, {error: error?.code || 'notes_verify_failed', message}, origin);
	} finally {
		verified?.store?.pause?.();
	}

	const now = Date.now();
	const grantId = randomToken('ng_');
	const revokeToken = randomToken('nr_');
	const ownerId = await browserOwner(request, env);
	const ownerKey = ownerId ? sha256(ownerId) : null;
	if (ownerKey) {
		const prior = await kv.get('notes-owner:' + ownerKey, 'json');
		if (prior?.grantId) await deleteGrantById(kv, prior.grantId);
	}
	let code = null;
	for (let attempt = 0; !ownerKey && attempt < 16; attempt++) {
		const candidate = randomCode();
		const existing = await kv.get('notes-code:' + candidate, 'json');
		if (!existing || existing.expiresAt <= now) { code = candidate; break; }
	}
	if (!code && !ownerKey) return grantJson(503, {error: 'pairing_busy', message: 'Try turning Agent access on again in a moment.'}, origin);

	const toSeal = {
		provider: checked.payload.provider,
		place: checked.payload.place,
		marker: verified.marker,
		storePlace: verified.storePlace,
		settings: verified.settings || checked.payload.settings,
		diskSeed: verified.diskSeed,
		...(checked.payload.token ? {token: checked.payload.token} : {}),
	};
	const sealed = await sealGrantPayload(env.EDITOR_KEY_SECRET, grantId, checked.payload.provider, toSeal);
	const record = {
		id: grantId,
		provider: checked.payload.provider,
		createdAt: now,
		expiresAt: now + GRANT_TTL_MS,
		revokeHash: sha256(revokeToken),
		ownerKey,
		paired: !!ownerKey,
		code,
		sealed,
	};
	const grantExp = Math.ceil(record.expiresAt / 1000);
	await kv.put('notes-grant:' + grantId, JSON.stringify(record), {expiration: grantExp});
	await kv.put('notes-code:' + code, JSON.stringify({grantId, expiresAt: now + CODE_TTL_MS}), {expiration: Math.ceil((now + CODE_TTL_MS) / 1000)});
	if (ownerKey) await kv.put('notes-owner:' + ownerKey, JSON.stringify({grantId}), {expiration: grantExp});

	return grantJson(200, {granted: true, grantId, revokeToken, code: code && shownCode(code), ownerBound: !!ownerKey, paired: !!ownerKey}, origin);
}
