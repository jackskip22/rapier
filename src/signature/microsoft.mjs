// SPDX-License-Identifier: AGPL-3.0-only

import {DEFAULT_SIGNATURE_WIDTH, DEFAULT_SIGNATURE_HEIGHT} from './box.mjs';
import {
	sha256Hex,
	decryptSignaturePayload,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	makePathwayTwoMicrosoftLinks,
	generateLinkCredentials,
} from './links.mjs';
import {createAppleRateLimiter, submitAppleClientSignature} from './apple.mjs';
import {
	isSignatureKind,
	classifySignatureFormat,
	defaultFilenameForKind,
	buildSignedDocument,
} from './formats.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

export const MICROSOFT_GRAPH_ORIGIN = 'https://graph.microsoft.com';
export const MICROSOFT_SHARES_ORIGIN = 'https://api.onedrive.com';
export const MICROSOFT_SIGNING_FOLDER = 'Rapier Signatures';
export const MAX_MICROSOFT_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_MICROSOFT_OPEN_LINKS_PER_SENDER = 20;
export const MAX_MICROSOFT_TTL_SECONDS = 7 * 24 * 60 * 60;
export const ALLOWED_MICROSOFT_TTL_SECONDS = Object.freeze([86400, 604800]);

export const MICROSOFT_SIGNING_WORDS = Object.freeze({
	tooLarge: 'File is larger than 4 MB. Use a smaller file.',
	senderOpenLimit: 'You already have 20 open signing links. Delete an old link or wait for one to be signed.',
	rateLimited: 'Too many signing links right now. Wait a moment and try again.',
	quota: 'Your OneDrive is full. Free some space and try again.',
	authRequired: 'Sign in with Microsoft to continue.',
	expired: 'Signing link expired.',
	tampered: 'Document data failed its integrity check.',
	wrongKey: 'Could not unlock document with this link key.',
	savedToOneDrive: 'Saved to your OneDrive.',
	shareNeeded: 'To make a link the signer can open, Microsoft needs your OK to share this one file.',
	shareRefused: 'Microsoft did not allow a link for this file. Nothing was sent. You can try again.',
});

const GRAPH_DRIVE = MICROSOFT_GRAPH_ORIGIN + '/v1.0/me/drive';
const SHARE_RE = /^u![A-Za-z0-9_-]{8,2048}$/;
const defaultRateLimiter = createAppleRateLimiter();
const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fail(code, message, extra = {}) {
	return Object.assign(new Error(message), {code, ...extra});
}

function sanitizeFilename(name, fallback = 'document.pdf') {
	const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '').trim().slice(0, 120);
	return cleaned || fallback;
}

function normalizeDoorBase(doorOrigin) {
	return String(doorOrigin || '').replace(/\/+$/, '');
}

function targetToken(target) {
	const token = typeof target?.accessToken === 'string' ? target.accessToken : '';
	if (!token) throw fail('auth', MICROSOFT_SIGNING_WORDS.authRequired);
	return token;
}

const pathOf = (id, name) => `${GRAPH_DRIVE}/special/approot:/${encodeURIComponent(MICROSOFT_SIGNING_FOLDER)}/${encodeURIComponent(id)}/${encodeURIComponent(name)}`;
const indexUrl = () => `${GRAPH_DRIVE}/special/approot:/${encodeURIComponent(MICROSOFT_SIGNING_FOLDER)}/index.json`;

async function graph({target, url, init = {}, fetchFn, wait, retries = 2, token = targetToken(target)}) {
	for (let attempt = 0; ; attempt++) {
		const response = await fetchFn(url, {...init, headers: {Authorization: 'Bearer ' + token, ...(init.headers || {})}});
		if (response.status === 401) throw fail('auth', MICROSOFT_SIGNING_WORDS.authRequired, {status: 401});
		if (response.status === 507) throw fail('quota', MICROSOFT_SIGNING_WORDS.quota, {status: 507});
		if ((response.status === 429 || response.status === 503) && attempt < retries) {
			const seconds = Math.min(30, Math.max(1, Number(response.headers?.get?.('retry-after')) || 2));
			await wait(seconds * 1000);
			continue;
		}
		return response;
	}
}

async function readBounded(response, maxBytes) {
	const length = Number(response.headers?.get?.('content-length'));
	if (Number.isFinite(length) && length > maxBytes) throw fail('too_large', MICROSOFT_SIGNING_WORDS.tooLarge);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > maxBytes) throw fail('too_large', MICROSOFT_SIGNING_WORDS.tooLarge);
	return bytes;
}

async function putFile({target, id, name, bytes, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name) + ':/content?@microsoft.graph.conflictBehavior=replace', init: {method: 'PUT', headers: {'Content-Type': 'application/octet-stream'}, body: bytes}, fetchFn, wait});
	if (res.status !== 200 && res.status !== 201) throw fail('provider', 'Could not save to your OneDrive.', {status: res.status});
	const body = await res.json().catch(() => ({}));
	return {itemId: String(body.id || ''), size: Number(body.size ?? bytes.byteLength)};
}

async function getFile({target, id, name, maxBytes, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name) + ':/content', fetchFn, wait});
	if (res.status === 404) return null;
	if (!res.ok) throw fail('provider', 'Could not read your OneDrive.', {status: res.status});
	const bytes = await readBounded(res, maxBytes);
	return {bytes, hash: await sha256Hex(bytes)};
}

async function deleteFile({target, id, name, fetchFn, wait}) {
	const res = await graph({target, url: pathOf(id, name), init: {method: 'DELETE'}, fetchFn, wait});
	return res.status === 204 || res.status === 200 || res.status === 404;
}

async function anonymousViewLink({shareToken, itemId, fetchFn, wait}) {
	let res;
	try {
		res = await graph({target: null, token: shareToken, url: `${GRAPH_DRIVE}/items/${encodeURIComponent(itemId)}/createLink`, init: {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({type: 'view', scope: 'anonymous'})}, fetchFn, wait});
	} catch (err) {
		if (err?.code === 'auth') throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: 401});
		throw err;
	}
	const body = await res.json().catch(() => ({}));
	const webUrl = body?.link?.webUrl;
	if (res.status === 403 || res.status === 400 || res.status === 404 || !res.ok) throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: res.status});
	if (typeof webUrl !== 'string' || !webUrl.startsWith('https://')) throw fail('share_refused', MICROSOFT_SIGNING_WORDS.shareRefused, {status: res.status});
	return 'u!' + btoa(webUrl).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function readIndex({target, fetchFn, wait}) {
	const res = await graph({target, url: indexUrl() + ':/content', fetchFn, wait});
	if (res.status === 404) return {v: 1, links: []};
	if (!res.ok) throw fail('provider', 'Could not read your OneDrive.', {status: res.status});
	try {
		const parsed = JSON.parse(decoder.decode(await readBounded(res, 256 * 1024)));
		return {v: 1, links: Array.isArray(parsed?.links) ? parsed.links.filter(l => l && typeof l.id === 'string') : []};
	} catch (_) {
		return {v: 1, links: []};
	}
}

async function writeIndex({target, index, fetchFn, wait}) {
	const res = await graph({target, url: indexUrl() + ':/content?@microsoft.graph.conflictBehavior=replace', init: {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: encoder.encode(JSON.stringify(index))}, fetchFn, wait});
	if (res.status !== 200 && res.status !== 201) throw fail('provider', 'Could not save to your OneDrive.', {status: res.status});
}

async function pruneExpired({target, index, nowMs, fetchFn, wait}) {
	let changed = false;
	for (const link of index.links) {
		if (link.status === 'open' && Number(link.expiresAt) <= nowMs) {
			await deleteFile({target, id: link.id, name: 'locked.bin', fetchFn, wait}).catch(() => {});
			link.status = 'expired';
			changed = true;
		}
	}
	if (changed) await writeIndex({target, index, fetchFn, wait});
	return changed;
}

export async function ownerTagForMicrosoftSender({target, fetchFn, wait}) {
	const res = await graph({target, url: GRAPH_DRIVE + '?$select=id', fetchFn, wait});
	if (!res.ok) throw fail('provider', 'Could not read your OneDrive.', {status: res.status});
	const body = await res.json().catch(() => ({}));
	return (await sha256Hex(encoder.encode('onedrive:' + String(body.id || '')))).slice(0, 32);
}

export async function sendMicrosoftSigningLink({
	target,
	shareToken = '',
	kind,
	filename,
	bytes = null,
	pdfBytes = null,
	markdown = '',
	boxes = [],
	ttlSeconds = MAX_MICROSOFT_TTL_SECONDS,
	baseUrl = 'https://rapier.website/signature',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_MICROSOFT_DOCUMENT_BYTES,
	maxOpenLinksPerSender = MAX_MICROSOFT_OPEN_LINKS_PER_SENDER,
	signerName = '',
} = {}) {
	const resolvedKind = isSignatureKind(kind) ? kind : classifySignatureFormat(filename);
	if (!isSignatureKind(resolvedKind)) throw fail('invalid_kind', 'Unsupported document format.');
	targetToken(target);
	if (typeof shareToken !== 'string' || !shareToken) throw fail('share_needed', MICROSOFT_SIGNING_WORDS.shareNeeded);
	const cleanTtl = Math.min(MAX_MICROSOFT_TTL_SECONDS, Math.max(86400, Number(ttlSeconds) || MAX_MICROSOFT_TTL_SECONDS));
	const effectiveTtl = ALLOWED_MICROSOFT_TTL_SECONDS.includes(cleanTtl) ? cleanTtl : MAX_MICROSOFT_TTL_SECONDS;
	const cleanName = sanitizeFilename(filename, defaultFilenameForKind(resolvedKind));
	const rawBytes = bytes != null
		? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
		: resolvedKind === 'pdf'
			? (pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0))
			: resolvedKind === 'markdown'
				? encoder.encode(String(markdown || ''))
				: new Uint8Array(0);
	if (!rawBytes.byteLength) throw fail('empty_document', 'Choose a file first.');
	if (rawBytes.byteLength > maxDocumentBytes) throw fail('too_large', MICROSOFT_SIGNING_WORDS.tooLarge, {size: rawBytes.byteLength, limit: maxDocumentBytes});

	const senderTag = await ownerTagForMicrosoftSender({target, fetchFn, wait});
	rateLimiter.checkSender(senderTag);
	const nowMs = now();
	const index = await readIndex({target, fetchFn, wait});
	await pruneExpired({target, index, nowMs, fetchFn, wait});
	if (index.links.filter(l => l.status === 'open').length >= maxOpenLinksPerSender) {
		throw fail('sender_open_limit', MICROSOFT_SIGNING_WORDS.senderOpenLimit, {limit: maxOpenLinksPerSender});
	}

	const documentSha256 = await sha256Hex(rawBytes);
	const creds = await generateLinkCredentials();
	const encryptedBytes = await encryptPathwayTwoDocument({
		key: creds.key,
		id: creds.id,
		kind: resolvedKind,
		filename: cleanName,
		bytes: rawBytes,
		boxes,
		documentSha256,
	});
	if (encryptedBytes.byteLength > maxDocumentBytes) throw fail('too_large', MICROSOFT_SIGNING_WORDS.tooLarge, {size: encryptedBytes.byteLength, limit: maxDocumentBytes});
	const expiresAt = nowMs + effectiveTtl * 1000;
	const id = creds.id;
	const privateMeta = {
		v: 2, id, kind: resolvedKind, filename: cleanName, originalName: 'original', documentSha256, createdAt: nowMs, expiresAt,
		boxes: (boxes || []).map(b => ({
			id: b.id, label: b.label || '', pageIndex: b.pageIndex ?? 0, x: b.x ?? b.xPt ?? 72, y: b.y ?? b.yPt ?? 540,
			width: b.width ?? b.wPt ?? 180, height: b.height ?? b.hPt ?? 46, viewW: b.viewW || DEFAULT_SIGNATURE_WIDTH, viewH: b.viewH || DEFAULT_SIGNATURE_HEIGHT,
			widthPct: b.widthPct ?? 60, offsetPct: b.offsetPct ?? 0,
		})),
	};
	const undo = async () => { for (const name of ['locked.bin', 'meta.json', 'original']) await deleteFile({target, id, name, fetchFn, wait}).catch(() => {}); };
	let share;
	try {
		await putFile({target, id, name: 'original', bytes: rawBytes, fetchFn, wait});
		await putFile({target, id, name: 'meta.json', bytes: encoder.encode(JSON.stringify(privateMeta)), fetchFn, wait});
		const locked = await putFile({target, id, name: 'locked.bin', bytes: encryptedBytes, fetchFn, wait});
		share = await anonymousViewLink({shareToken, itemId: locked.itemId, fetchFn, wait});
	} catch (err) {
		await undo();
		throw err;
	}
	const links = await makePathwayTwoMicrosoftLinks({baseUrl, filename: cleanName, creds, share, expiresAt, signerName});

	const slotRes = await fetchFn(`${normalizeDoorBase(doorOrigin)}/signature/s/${id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: links.senderHash, ttlSeconds: effectiveTtl}),
	});
	if (!slotRes.ok) {
		await undo();
		const errJson = await slotRes.json().catch(() => ({}));
		if (slotRes.status === 429) throw fail('rate_limited', errJson?.message || MICROSOFT_SIGNING_WORDS.rateLimited, {status: 429});
		throw fail('provider', errJson?.message || 'Could not make signing link.', {status: slotRes.status});
	}
	index.links.push({id, kind: resolvedKind, provider: 'onedrive', key: links.key, senderToken: links.senderToken, filename: cleanName, createdAt: nowMs, expiresAt, status: 'open'});
	await writeIndex({target, index, fetchFn, wait});
	rateLimiter.recordSender(senderTag);
	return {...links, kind: resolvedKind, filename: cleanName, expiresAt, encryptedBytes: encryptedBytes.byteLength, openCount: index.links.filter(l => l.status === 'open').length};
}

export async function readMicrosoftClientDocument({
	id,
	key,
	share,
	expiresAt = 0,
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	maxDocumentBytes = MAX_MICROSOFT_DOCUMENT_BYTES,
} = {}) {
	if (typeof share !== 'string' || !SHARE_RE.test(share)) throw fail('tampered', MICROSOFT_SIGNING_WORDS.tampered);
	if (Number(expiresAt) > 0 && Number(expiresAt) <= now()) throw fail('expired', MICROSOFT_SIGNING_WORDS.expired);
	const res = await fetchFn(`${MICROSOFT_SHARES_ORIGIN}/v1.0/shares/${share}/root/content`);
	if (res.status === 404 || res.status === 403 || res.status === 410) throw fail('not_found', 'Signing link expired or was deleted.');
	if (!res.ok) throw fail('provider', 'Could not load the document.', {status: res.status});
	const encryptedBytes = await readBounded(res, maxDocumentBytes);
	try {
		const doc = await decryptPathwayTwoDocument({key, id, encryptedBytes});
		return {...doc, expiresAt: Number(expiresAt) || 0};
	} catch (err) {
		if (err?.code === 'decrypt_failed' || err?.code === 'invalid_key') throw fail('decrypt_failed', MICROSOFT_SIGNING_WORDS.wrongKey);
		throw fail('tampered', MICROSOFT_SIGNING_WORDS.tampered);
	}
}

export const submitMicrosoftClientSignature = submitAppleClientSignature;

export async function checkAndPickupMicrosoftSignature({
	target,
	id,
	key,
	senderToken,
	filename = 'document.pdf',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	maxDocumentBytes = MAX_MICROSOFT_DOCUMENT_BYTES,
} = {}) {
	targetToken(target);
	const doorBase = normalizeDoorBase(doorOrigin);
	const index = await readIndex({target, fetchFn, wait});
	await pruneExpired({target, index, nowMs: now(), fetchFn, wait}).catch(() => {});
	const statusRes = await fetchFn(`${doorBase}/signature/s/${id}`, {headers: {'X-Rapier-Sender': senderToken}});
	if (statusRes.status === 403) throw fail('forbidden', 'Invalid status token.', {status: 403});
	if (statusRes.status === 404) {
		const receiptFile = await getFile({target, id, name: 'signed-receipt.json', maxBytes: 64 * 1024, fetchFn, wait});
		if (receiptFile) {
			const receipt = JSON.parse(decoder.decode(receiptFile.bytes));
			const signedFile = await getFile({target, id, name: receipt.signedName, maxBytes: maxDocumentBytes * 4, fetchFn, wait});
			if (signedFile) {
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
					alreadyInOneDrive: true,
				};
			}
		}
		return {status: 'Expired'};
	}
	if (!statusRes.ok) throw fail('provider', 'Could not check status.', {status: statusRes.status});
	const data = await statusRes.json();
	if (data.status !== 'Signed') return {status: 'Waiting', expiresAt: data.expiresAt};

	const sig = await decryptSignaturePayload({key, id, ciphertext: data.ciphertext});
	const metaFile = await getFile({target, id, name: 'meta.json', maxBytes: 512 * 1024, fetchFn, wait});
	const origFile = await getFile({target, id, name: 'original', maxBytes: maxDocumentBytes, fetchFn, wait});
	if (!metaFile || !origFile) throw fail('not_found', 'The original document is not in your OneDrive anymore.');
	const meta = JSON.parse(decoder.decode(metaFile.bytes));
	if (origFile.hash !== sig.documentSha256) throw fail('tampered', MICROSOFT_SIGNING_WORDS.tampered);

	const docKind = isSignatureKind(meta.kind) ? meta.kind : (classifySignatureFormat(meta.filename || filename) || 'pdf');
	const built = await buildSignedDocument({
		kind: docKind,
		filename: meta.filename || filename,
		originalBytes: origFile.bytes,
		metaBoxes: Array.isArray(meta.boxes) ? meta.boxes : [],
		sigBoxes: sig.boxes,
		signedAt: sig.signedAt,
		documentSha256: sig.documentSha256,
		signerName: sig.signerName,
	});
	const outName = built.filename;
	const signedBytes = built.bytes;

	await putFile({target, id, name: outName, bytes: signedBytes, fetchFn, wait});
	await putFile({
		target,
		id,
		name: 'signed-receipt.json',
		bytes: encoder.encode(JSON.stringify({
			v: 2,
			id,
			kind: built.kind,
			filename: outName,
			signedName: outName,
			signedAt: sig.signedAt,
			documentSha256: sig.documentSha256,
			...(sig.signerName ? {signerName: sig.signerName} : {}),
		})),
		fetchFn,
		wait,
	});
	await deleteFile({target, id, name: 'locked.bin', fetchFn, wait}).catch(() => {});
	const entry = index.links.find(l => l.id === id);
	if (entry) { entry.status = 'signed'; entry.signedAt = sig.signedAt; await writeIndex({target, index, fetchFn, wait}).catch(() => {}); }
	try { await fetchFn(`${doorBase}/signature/s/${id}`, {method: 'DELETE', headers: {'X-Rapier-Sender': senderToken}}); } catch (_) {}
	return {
		status: 'Signed',
		kind: built.kind,
		signedAt: sig.signedAt,
		filename: outName,
		signedBytes,
		signedPdfBytes: signedBytes,
		alreadyInOneDrive: false,
	};
}

export async function listMicrosoftPendingLinks({target, fetch: fetchFn = globalThis.fetch, wait = defaultWait, now = Date.now} = {}) {
	targetToken(target);
	const index = await readIndex({target, fetchFn, wait});
	return index.links.filter(link => link.status === 'open' && link.senderToken && link.key && Number(link.expiresAt) > now());
}

export async function deleteMicrosoftSigningLink({
	target,
	id,
	senderToken,
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	wait = defaultWait,
} = {}) {
	targetToken(target);
	const lockedGone = await deleteFile({target, id, name: 'locked.bin', fetchFn, wait});
	const index = await readIndex({target, fetchFn, wait});
	const entry = index.links.find(l => l.id === id);
	if (entry && entry.status === 'open') { entry.status = 'deleted'; await writeIndex({target, index, fetchFn, wait}).catch(() => {}); }
	const res = await fetchFn(`${normalizeDoorBase(doorOrigin)}/signature/s/${id}`, {method: 'DELETE', headers: {'X-Rapier-Sender': senderToken}});
	return {deleted: res.ok || res.status === 404 || lockedGone, lockedDeleted: lockedGone};
}
