// SPDX-License-Identifier: AGPL-3.0-only
import {decryptPathwayTwoSignedCopy} from './links.mjs';
import {classifySignatureFormat, signedFilenameFor} from './formats.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

export const CLOUDFLARE_SIGNING_INDEX_PATH = 'signatures/.rapier-signatures.json';
export const CLOUDFLARE_SIGNING_STORAGE_KEY = 'rapier-signature-cloudflare-links-v1';

export const CLOUDFLARE_SIGNING_WORDS = Object.freeze({
	savedToCloudflare: 'Saved to your Cloudflare.',
	authRequired: 'Sign in with Cloudflare to continue.',
});

const workspaceCache = new Map();
const STATUS_RANK = Object.freeze({open: 1, signed: 2, expired: 3, deleted: 4});

function fail(code, message, extra = {}) {
	return Object.assign(new Error(message), {code, ...extra});
}

function targetInfo(target) {
	const token = typeof target?.accessToken === 'string' ? target.accessToken.trim() : '';
	const rawEndpoint = typeof target?.endpoint === 'string' ? target.endpoint.trim() : '';
	if (!token || !rawEndpoint) throw fail('auth', CLOUDFLARE_SIGNING_WORDS.authRequired);
	return {origin: new URL(rawEndpoint).origin, token};
}

function sanitizeSignedName(filename, kind = '') {
	return signedFilenameFor(filename, kind);
}

async function resolveWorkspaceId(info, fetchFn, refresh = false) {
	const cacheKey = info.origin + '|' + info.token;
	if (!refresh && workspaceCache.has(cacheKey)) return workspaceCache.get(cacheKey);
	const res = await fetchFn(`${info.origin}/health`, {
		headers: {Authorization: 'Bearer ' + info.token},
	});
	if (res.status === 401) throw fail('auth', CLOUDFLARE_SIGNING_WORDS.authRequired, {status: 401});
	if (!res.ok) throw fail('provider', 'Could not reach your Cloudflare Worker.', {status: res.status});
	const headerId = res.headers?.get?.('X-Rapier-Workspace') || '';
	const body = await res.json().catch(() => ({}));
	const workspaceId = String(body?.workspaceId || headerId || '').trim();
	if (!workspaceId) throw fail('provider', 'Could not read your Cloudflare workspace.');
	workspaceCache.set(cacheKey, workspaceId);
	return workspaceId;
}

async function workspaceRequest({info, path, method = 'GET', headers = {}, body, fetchFn}) {
	const url = `${info.origin}/workspace/files?path=${encodeURIComponent(path)}`;
	for (let attempt = 0; attempt < 2; attempt++) {
		const workspaceId = await resolveWorkspaceId(info, fetchFn, attempt > 0);
		const res = await fetchFn(url, {
			method,
			headers: {
				Authorization: 'Bearer ' + info.token,
				'X-Rapier-Workspace': workspaceId,
				...headers,
			},
			...(body !== undefined ? {body} : {}),
		});
		if (res.status === 409 && attempt === 0) continue;
		if (res.status === 401) throw fail('auth', CLOUDFLARE_SIGNING_WORDS.authRequired, {status: 401});
		return res;
	}
	throw fail('provider', 'Could not reach your Cloudflare Worker.');
}

async function putWorkspaceFile({info, path, bytes, contentType, etag = null, fetchFn}) {
	let currentEtag = typeof etag === 'string' && etag.startsWith('"') ? etag : null;
	for (let attempt = 0; attempt < 2; attempt++) {
		const cond = currentEtag ? {'If-Match': currentEtag} : {'If-None-Match': '*'};
		const res = await workspaceRequest({
			info,
			path,
			method: 'PUT',
			headers: {'Content-Type': contentType, ...cond},
			body: bytes,
			fetchFn,
		});
		if (res.ok) return {etag: res.headers?.get?.('ETag') || null};
		if (res.status === 412 && attempt === 0) {
			const head = await workspaceRequest({info, path, method: 'HEAD', fetchFn});
			currentEtag = head.status === 200 ? (head.headers?.get?.('ETag') || null) : null;
			continue;
		}
		throw fail('provider', 'Could not save to your Cloudflare.', {status: res.status});
	}
	throw fail('provider', 'Could not save to your Cloudflare.');
}

async function deleteWorkspaceFile({info, path, fetchFn}) {
	const head = await workspaceRequest({info, path, method: 'HEAD', fetchFn});
	if (head.status === 404) return true;
	const etag = head.headers?.get?.('ETag') || '';
	if (!head.ok || !etag) return false;
	const del = await workspaceRequest({
		info,
		path,
		method: 'DELETE',
		headers: {'If-Match': etag},
		fetchFn,
	});
	return del.status === 204 || del.status === 200 || del.status === 404;
}

function cleanEntry(raw, fallbackOrigin = '') {
	if (!raw || typeof raw.id !== 'string' || !raw.id) return null;
	const status = STATUS_RANK[raw.status] ? raw.status : 'open';
	return {
		id: raw.id,
		key: typeof raw.key === 'string' ? raw.key : '',
		senderToken: typeof raw.senderToken === 'string' ? raw.senderToken : '',
		workerOrigin: typeof raw.workerOrigin === 'string' && raw.workerOrigin ? raw.workerOrigin : fallbackOrigin,
		kind: typeof raw.kind === 'string' ? raw.kind : '',
		filename: typeof raw.filename === 'string' && raw.filename ? raw.filename : 'document.pdf',
		signedFilename: typeof raw.signedFilename === 'string' ? raw.signedFilename : '',
		signedPath: typeof raw.signedPath === 'string' ? raw.signedPath : '',
		createdAt: Number(raw.createdAt) || 0,
		expiresAt: Number(raw.expiresAt) || 0,
		status,
		signedAt: typeof raw.signedAt === 'string' ? raw.signedAt : '',
		documentSha256: typeof raw.documentSha256 === 'string' ? raw.documentSha256 : '',
		seenAt: Number(raw.seenAt) > 0 ? Number(raw.seenAt) : 0,
		...(Array.isArray(raw.openBoxes) && raw.openBoxes.length ? {openBoxes: raw.openBoxes.slice(0, 64)} : {}),
	};
}

function readLocalLinks(storage, origin) {
	if (!storage || typeof storage.getItem !== 'function') return [];
	try {
		const raw = storage.getItem(CLOUDFLARE_SIGNING_STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.map(item => cleanEntry(item, origin))
			.filter(item => item && item.workerOrigin === origin);
	} catch (_) {
		return [];
	}
}

function writeLocalLinks(storage, origin, links) {
	if (!storage || typeof storage.setItem !== 'function') return;
	try {
		let others = [];
		const raw = typeof storage.getItem === 'function' ? storage.getItem(CLOUDFLARE_SIGNING_STORAGE_KEY) : null;
		if (raw) {
			const parsed = JSON.parse(raw);
			if (Array.isArray(parsed)) {
				others = parsed.filter(item => item && typeof item.workerOrigin === 'string' && item.workerOrigin !== origin);
			}
		}
		const combined = [...others, ...links];
		if (!combined.length && typeof storage.removeItem === 'function') {
			storage.removeItem(CLOUDFLARE_SIGNING_STORAGE_KEY);
		} else {
			storage.setItem(CLOUDFLARE_SIGNING_STORAGE_KEY, JSON.stringify(combined));
		}
	} catch (_) {}
}

function mergeEntries(remoteLinks, localLinks, origin) {
	const byId = new Map();
	let needsRemoteSave = false;
	for (const item of remoteLinks) {
		const clean = cleanEntry(item, origin);
		if (clean) byId.set(clean.id, clean);
	}
	for (const item of localLinks) {
		const clean = cleanEntry(item, origin);
		if (!clean) continue;
		const prev = byId.get(clean.id);
		if (!prev) {
			byId.set(clean.id, clean);
			needsRemoteSave = true;
			continue;
		}
		const pickLocalStatus = STATUS_RANK[clean.status] > STATUS_RANK[prev.status];
		const seenAt = Math.max(prev.seenAt || 0, clean.seenAt || 0);
		if (pickLocalStatus || seenAt > (prev.seenAt || 0)) needsRemoteSave = true;
		byId.set(clean.id, {
			...prev,
			key: prev.key || clean.key,
			senderToken: prev.senderToken || clean.senderToken,
			kind: prev.kind || clean.kind,
			filename: prev.filename || clean.filename,
			signedFilename: prev.signedFilename || clean.signedFilename,
			signedPath: prev.signedPath || clean.signedPath,
			createdAt: prev.createdAt || clean.createdAt,
			expiresAt: prev.expiresAt || clean.expiresAt,
			status: pickLocalStatus ? clean.status : prev.status,
			signedAt: prev.signedAt || clean.signedAt,
			documentSha256: prev.documentSha256 || clean.documentSha256,
			seenAt,
		});
	}
	return {links: [...byId.values()], needsRemoteSave};
}

async function loadState({info, fetchFn, storage}) {
	const localLinks = readLocalLinks(storage, info.origin);
	const res = await workspaceRequest({info, path: CLOUDFLARE_SIGNING_INDEX_PATH, method: 'GET', fetchFn});
	let etag = null;
	let remoteLinks = [];
	if (res.status === 200) {
		etag = res.headers?.get?.('ETag') || null;
		try {
			const parsed = JSON.parse(decoder.decode(new Uint8Array(await res.arrayBuffer())));
			if (Array.isArray(parsed?.links)) remoteLinks = parsed.links;
		} catch (_) {}
	} else if (res.status !== 404) {
		throw fail('provider', 'Could not read your Cloudflare.', {status: res.status});
	}
	const merged = mergeEntries(remoteLinks, localLinks, info.origin);
	return {etag, links: merged.links, dirty: merged.needsRemoteSave};
}

async function saveState({info, links, etag, fetchFn, storage}) {
	writeLocalLinks(storage, info.origin, links);
	const bytes = encoder.encode(JSON.stringify({v: 1, links}));
	const saved = await putWorkspaceFile({
		info,
		path: CLOUDFLARE_SIGNING_INDEX_PATH,
		bytes,
		contentType: 'application/json',
		etag,
		fetchFn,
	});
	return saved.etag;
}

function summarize(links) {
	const waiting = links
		.filter(l => l.status === 'signed')
		.sort((a, b) => String(b.signedAt || '').localeCompare(String(a.signedAt || '')) || (Number(b.createdAt) - Number(a.createdAt)));
	return {
		waiting,
		waitingCount: waiting.length,
		unseenCount: waiting.filter(l => !l.seenAt).length,
	};
}

export async function recordCloudflareSentLink({
	target,
	id,
	key,
	senderToken,
	workerOrigin = '',
	kind = '',
	filename = 'document.pdf',
	expiresAt = 0,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
	now = Date.now,
} = {}) {
	const info = targetInfo(target);
	const state = await loadState({info, fetchFn, storage});
	const nowMs = now();
	const entry = cleanEntry({
		id,
		key,
		senderToken,
		workerOrigin: workerOrigin ? new URL(workerOrigin).origin : info.origin,
		kind: kind || classifySignatureFormat(filename) || 'pdf',
		filename,
		createdAt: nowMs,
		expiresAt: Number(expiresAt) || (nowMs + 604800 * 1000),
		status: 'open',
	}, info.origin);
	if (!entry) throw fail('invalid_id', 'Invalid signing link identifier.');
	const idx = state.links.findIndex(l => l.id === entry.id);
	if (idx >= 0) state.links[idx] = {...state.links[idx], ...entry};
	else state.links.push(entry);
	await saveState({info, links: state.links, etag: state.etag, fetchFn, storage});
	return summarize(state.links);
}

export async function listCloudflarePendingLinks({
	target,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
	now = Date.now,
} = {}) {
	const state = await loadState({info: targetInfo(target), fetchFn, storage});
	return state.links.filter(link => link.status === 'open' && link.senderToken && link.key && Number(link.expiresAt) > now());
}

export async function syncCloudflareSignedCopies({
	target,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
	now = Date.now,
} = {}) {
	const info = targetInfo(target);
	const state = await loadState({info, fetchFn, storage});
	let {etag, dirty} = state;
	const {links} = state;
	const nowMs = now();

	for (const link of links) {
		if (link.status !== 'open' || !link.senderToken || !link.key) continue;
		const statusRes = await fetchFn(`${info.origin}/signature/s/${link.id}`, {
			headers: {'X-Rapier-Sender': link.senderToken},
		});
		if (statusRes.status === 404) {
			link.status = 'expired';
			dirty = true;
			continue;
		}
		if (!statusRes.ok) continue;
		const statusData = await statusRes.json().catch(() => null);
		if (!statusData) continue;
		if (statusData.status !== 'Signed') {
			if (link.expiresAt > 0 && link.expiresAt <= nowMs) {
				link.status = 'expired';
				dirty = true;
			}
			continue;
		}
		const dlRes = await fetchFn(`${info.origin}/signature/s/${link.id}`, {
			headers: {
				'X-Rapier-Sender': link.senderToken,
				Accept: 'application/octet-stream',
			},
		});
		if (!dlRes.ok) continue;
		const encBytes = new Uint8Array(await dlRes.arrayBuffer());
		const decrypted = await decryptPathwayTwoSignedCopy({
			key: link.key,
			id: link.id,
			encryptedBytes: encBytes,
		});
		const resolvedKind = decrypted.kind || link.kind || classifySignatureFormat(decrypted.filename || link.filename) || 'pdf';
		const signedFilename = sanitizeSignedName(decrypted.filename || link.filename, resolvedKind);
		const signedPath = `signatures/${link.id}/${signedFilename}`;
		const payloadBytes = decrypted.signedBytes || decrypted.signedPdfBytes;
		await putWorkspaceFile({
			info,
			path: signedPath,
			bytes: payloadBytes,
			contentType: 'application/octet-stream',
			fetchFn,
		});
		link.kind = resolvedKind;
		link.status = 'signed';
		link.signedAt = decrypted.signedAt || statusData.signedAt || new Date(nowMs).toISOString();
		link.signedFilename = signedFilename;
		link.signedPath = signedPath;
		link.documentSha256 = decrypted.documentSha256 || '';
		if (decrypted.openBoxes?.length) link.openBoxes = decrypted.openBoxes;
		etag = await saveState({info, links, etag, fetchFn, storage});
		dirty = false;
		await fetchFn(`${info.origin}/signature/s/${link.id}`, {
			method: 'DELETE',
			headers: {'X-Rapier-Sender': link.senderToken},
		}).catch(() => {});
	}

	if (dirty) {
		await saveState({info, links, etag, fetchFn, storage});
	} else {
		writeLocalLinks(storage, info.origin, links);
	}
	return summarize(links);
}

export async function markCloudflareSignedCopySeen({
	target,
	id,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
	now = Date.now,
} = {}) {
	const info = targetInfo(target);
	const state = await loadState({info, fetchFn, storage});
	const entry = state.links.find(l => l.id === id && l.status === 'signed');
	if (entry && !entry.seenAt) {
		entry.seenAt = now();
		await saveState({info, links: state.links, etag: state.etag, fetchFn, storage});
	} else if (state.dirty) {
		await saveState({info, links: state.links, etag: state.etag, fetchFn, storage});
	}
	return summarize(state.links);
}

export async function readCloudflareSignedCopy({
	target,
	id,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
} = {}) {
	const info = targetInfo(target);
	const state = await loadState({info, fetchFn, storage});
	const entry = state.links.find(l => l.id === id && l.status === 'signed' && l.signedPath);
	if (!entry) return null;
	const res = await workspaceRequest({info, path: entry.signedPath, method: 'GET', fetchFn});
	if (res.status === 404) return null;
	if (!res.ok) throw fail('provider', 'Could not read your Cloudflare.', {status: res.status});
	const bytes = new Uint8Array(await res.arrayBuffer());
	const outName = entry.signedFilename || sanitizeSignedName(entry.filename, entry.kind);
	return {
		id: entry.id,
		kind: entry.kind || classifySignatureFormat(outName) || 'pdf',
		filename: outName,
		signedAt: entry.signedAt,
		documentSha256: entry.documentSha256,
		signedBytes: bytes,
		signedPdfBytes: bytes,
		openBoxes: entry.openBoxes || [],
	};
}

export async function deleteCloudflareSignedCopy({
	target,
	id,
	fetch: fetchFn = globalThis.fetch,
	storage = globalThis.localStorage,
} = {}) {
	const info = targetInfo(target);
	const state = await loadState({info, fetchFn, storage});
	const entry = state.links.find(l => l.id === id);
	if (!entry) return {deleted: false, ...summarize(state.links)};
	let fileGone = true;
	if (entry.signedPath) {
		fileGone = await deleteWorkspaceFile({info, path: entry.signedPath, fetchFn}).catch(() => false);
	}
	if (entry.senderToken) {
		await fetchFn(`${info.origin}/signature/s/${entry.id}`, {
			method: 'DELETE',
			headers: {'X-Rapier-Sender': entry.senderToken},
		}).catch(() => {});
	}
	entry.status = 'deleted';
	await saveState({info, links: state.links, etag: state.etag, fetchFn, storage});
	return {deleted: fileGone, ...summarize(state.links)};
}
