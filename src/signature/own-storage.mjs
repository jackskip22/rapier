// SPDX-License-Identifier: AGPL-3.0-only
import {DEFAULT_SIGNATURE_WIDTH, DEFAULT_SIGNATURE_HEIGHT} from './box.mjs';
import {sha256Hex, decryptSignaturePayload, encryptPathwayTwoDocument, decryptPathwayTwoDocument, generateLinkCredentials} from './links.mjs';
import {createAppleRateLimiter} from './apple.mjs';
import {isSignatureKind, classifySignatureFormat, defaultFilenameForKind, buildSignedDocument} from './formats.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_OPEN_LINKS_PER_SENDER = 20;
export const MAX_TTL_SECONDS = 7 * 24 * 60 * 60;
export const ALLOWED_TTL_SECONDS = Object.freeze([86400, 604800]);
const defaultRateLimiter = createAppleRateLimiter();
export const defaultWait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function fail(code, message, extra = {}) {
	return Object.assign(new Error(message), {code, ...extra});
}

export async function readBounded(response, maxBytes, tooLarge) {
	const length = Number(response.headers?.get?.('content-length'));
	if (Number.isFinite(length) && length > maxBytes) throw fail('too_large', tooLarge);
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength > maxBytes) throw fail('too_large', tooLarge);
	return bytes;
}

function sanitizeFilename(name, fallback = 'document.pdf') {
	const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '').trim().slice(0, 120);
	return cleaned || fallback;
}

const normalizeDoorBase = doorOrigin => String(doorOrigin || '').replace(/\/+$/, '');

export function createOwnStorageSigning(store) {
	const {words} = store;
	const targetToken = target => {
		const token = typeof target?.accessToken === 'string' ? target.accessToken : '';
		if (!token) throw fail('auth', words.authRequired);
		return token;
	};
	const putFile = options => store.put(options);
	const deleteFile = options => store.remove(options);
	async function getFile(options) {
		const bytes = await store.get(options);
		return bytes && {bytes, hash: await sha256Hex(bytes)};
	}
	async function readIndex({target, fetchFn, wait}) {
		const bytes = await store.get({target, id: null, name: 'index.json', maxBytes: 256 * 1024, fetchFn, wait}).catch(err => { if (err?.code === 'too_large') return null; throw err; });
		if (!bytes) return {v: 1, links: []};
		try {
			const parsed = JSON.parse(decoder.decode(bytes));
			return {v: 1, links: Array.isArray(parsed?.links) ? parsed.links.filter(l => l && typeof l.id === 'string') : []};
		} catch (_) {
			return {v: 1, links: []};
		}
	}
	const writeIndex = ({target, index, fetchFn, wait}) => putFile({target, id: null, name: 'index.json', bytes: encoder.encode(JSON.stringify(index)), fetchFn, wait});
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

async function send({
	target,
	shareToken = '',
	kind,
	filename,
	bytes = null,
	pdfBytes = null,
	markdown = '',
	boxes = [],
	ttlSeconds = MAX_TTL_SECONDS,
	baseUrl = 'https://rapier.website/signature',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	rateLimiter = defaultRateLimiter,
	maxDocumentBytes = MAX_DOCUMENT_BYTES,
	maxOpenLinksPerSender = MAX_OPEN_LINKS_PER_SENDER,
	signerName = '',
} = {}) {
	const resolvedKind = isSignatureKind(kind) ? kind : classifySignatureFormat(filename);
	if (!isSignatureKind(resolvedKind)) throw fail('invalid_kind', 'Unsupported document format.');
	targetToken(target);
	if (typeof shareToken !== 'string' || !shareToken) throw fail('share_needed', words.shareNeeded);
	const cleanTtl = Math.min(MAX_TTL_SECONDS, Math.max(86400, Number(ttlSeconds) || MAX_TTL_SECONDS));
	const effectiveTtl = ALLOWED_TTL_SECONDS.includes(cleanTtl) ? cleanTtl : MAX_TTL_SECONDS;
	const cleanName = sanitizeFilename(filename, defaultFilenameForKind(resolvedKind));
	const rawBytes = bytes != null
		? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
		: resolvedKind === 'pdf'
			? (pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0))
			: resolvedKind === 'markdown'
				? encoder.encode(String(markdown || ''))
				: new Uint8Array(0);
	if (!rawBytes.byteLength) throw fail('empty_document', 'Choose a file first.');
	if (rawBytes.byteLength > maxDocumentBytes) throw fail('too_large', words.tooLarge, {size: rawBytes.byteLength, limit: maxDocumentBytes});

	const senderTag = await store.ownerTag({target, fetchFn, wait});
	rateLimiter.checkSender(senderTag);
	const nowMs = now();
	const index = await readIndex({target, fetchFn, wait});
	await pruneExpired({target, index, nowMs, fetchFn, wait});
	if (index.links.filter(l => l.status === 'open').length >= maxOpenLinksPerSender) {
		throw fail('sender_open_limit', words.senderOpenLimit, {limit: maxOpenLinksPerSender});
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
	if (encryptedBytes.byteLength > maxDocumentBytes) throw fail('too_large', words.tooLarge, {size: encryptedBytes.byteLength, limit: maxDocumentBytes});
	const expiresAt = nowMs + effectiveTtl * 1000;
	const id = creds.id;
	const privateMeta = {
		v: 2, id, kind: resolvedKind, filename: cleanName, originalName: 'original', documentSha256, createdAt: nowMs, expiresAt,
		boxes: (boxes || []).map(b => ({
			id: b.id, label: b.label || '', pageIndex: b.pageIndex ?? 0, x: b.x ?? b.xPt ?? 72, y: b.y ?? b.yPt ?? 540,
			width: b.width ?? b.wPt ?? 180, height: b.height ?? b.hPt ?? 46, viewW: b.viewW || DEFAULT_SIGNATURE_WIDTH, viewH: b.viewH || DEFAULT_SIGNATURE_HEIGHT,
			widthPct: b.widthPct ?? 60, offsetPct: b.offsetPct ?? 0,
			...(Array.isArray(b.namePlaces) ? {namePlaces: b.namePlaces} : {}),
		})),
	};
	const undo = async () => { for (const name of ['locked.bin', 'meta.json', 'original']) await deleteFile({target, id, name, fetchFn, wait}).catch(() => {}); };
	let share;
	try {
		await putFile({target, id, name: 'original', bytes: rawBytes, fetchFn, wait});
		await putFile({target, id, name: 'meta.json', bytes: encoder.encode(JSON.stringify(privateMeta)), fetchFn, wait});
		const locked = await putFile({target, id, name: 'locked.bin', bytes: encryptedBytes, fetchFn, wait});
		share = await store.share({shareToken, itemId: locked.itemId, id, name: 'locked.bin', fetchFn, wait});
	} catch (err) {
		await undo();
		throw err;
	}
	const links = await store.makeLinks({baseUrl, filename: cleanName, creds, share, expiresAt, signerName});

	const slotRes = await fetchFn(`${normalizeDoorBase(doorOrigin)}/signature/s/${id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: links.senderHash, ttlSeconds: effectiveTtl}),
	});
	if (!slotRes.ok) {
		await undo();
		const errJson = await slotRes.json().catch(() => ({}));
		if (slotRes.status === 429) throw fail('rate_limited', errJson?.message || words.rateLimited, {status: 429});
		throw fail('provider', errJson?.message || 'Could not make signing link.', {status: slotRes.status});
	}
	index.links.push({id, kind: resolvedKind, provider: store.provider, key: links.key, senderToken: links.senderToken, filename: cleanName, createdAt: nowMs, expiresAt, status: 'open'});
	await writeIndex({target, index, fetchFn, wait});
	rateLimiter.recordSender(senderTag);
	return {...links, kind: resolvedKind, filename: cleanName, expiresAt, encryptedBytes: encryptedBytes.byteLength, openCount: index.links.filter(l => l.status === 'open').length};
}

async function checkAndPickup({
	target,
	id,
	key,
	senderToken,
	filename = 'document.pdf',
	doorOrigin = '',
	fetch: fetchFn = globalThis.fetch,
	now = Date.now,
	wait = defaultWait,
	maxDocumentBytes = MAX_DOCUMENT_BYTES,
} = {}) {
	targetToken(target);
	const doorBase = normalizeDoorBase(doorOrigin);
	const index = await readIndex({target, fetchFn, wait});
	await pruneExpired({target, index, nowMs: now(), fetchFn, wait}).catch(() => {});
	const statusRes = await fetchFn(`${doorBase}/signature/s/${id}`, {headers: {'X-Rapier-Sender': senderToken}});
	if (statusRes.status === 403) throw fail('forbidden', 'Invalid status token.', {status: 403});
	if (statusRes.status === 404) {
		const receiptFile = await getFile({target, id, name: 'signed-receipt.json', maxBytes: 512 * 1024, fetchFn, wait});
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
					openBoxes: Array.isArray(receipt.open) ? receipt.open : [],
					[store.signedFlag]: true,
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
	if (!metaFile || !origFile) throw fail('not_found', 'The original document is not in your ' + store.label + ' anymore.');
	const meta = JSON.parse(decoder.decode(metaFile.bytes));
	if (origFile.hash !== sig.documentSha256) throw fail('tampered', words.tampered);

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
		signerLanguage: sig.signerLanguage,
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
			...(built.open.length ? {open: built.open} : {}),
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
		openBoxes: built.open,
		[store.signedFlag]: false,
	};
}

async function remove({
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

async function read({id, key, share, expiresAt = 0, fetch: fetchFn = globalThis.fetch, now = Date.now, maxDocumentBytes = MAX_DOCUMENT_BYTES} = {}) {
	const url = typeof share === 'string' ? store.shareUrl(share) : null;
	if (!url) throw fail('tampered', words.tampered);
	if (Number(expiresAt) > 0 && Number(expiresAt) <= now()) throw fail('expired', words.expired);
	const res = await fetchFn(url);
	if (res.status === 404 || res.status === 403 || res.status === 410) throw fail('not_found', 'Signing link expired or was deleted.');
	if (!res.ok) throw fail('provider', 'Could not load the document.', {status: res.status});
	const encryptedBytes = await readBounded(res, maxDocumentBytes, words.tooLarge);
	try {
		const doc = await decryptPathwayTwoDocument({key, id, encryptedBytes});
		return {...doc, expiresAt: Number(expiresAt) || 0};
	} catch (err) {
		if (err?.code === 'decrypt_failed' || err?.code === 'invalid_key') throw fail('decrypt_failed', words.wrongKey);
		throw fail('tampered', words.tampered);
	}
}

async function list({target, fetch: fetchFn = globalThis.fetch, wait = defaultWait, now = Date.now} = {}) {
	targetToken(target);
	const index = await readIndex({target, fetchFn, wait});
	return index.links.filter(link => link.status === 'open' && link.senderToken && link.key && Number(link.expiresAt) > now());
}

return Object.freeze({send, checkAndPickup, remove, list, read});
}
