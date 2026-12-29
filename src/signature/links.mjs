// SPDX-License-Identifier: AGPL-3.0-only

import {
	DEFAULT_SIGNATURE_WIDTH,
	DEFAULT_SIGNATURE_HEIGHT,
	normalizeSignatureStrokes,
	findMarkdownSignatureBoxes,
	removeMarkdownSignatureBox,
} from './box.mjs';
import {detectMarkdownSignatures, applyDetectedMarkdownBoxes} from './detect.mjs';
import {cleanSignerLanguage} from './signed-by.mjs';
import {sourceForOthers} from '../spec/source-for-others.mjs';
import {
	isSignatureKind,
	classifySignatureFormat,
	defaultFilenameForKind,
} from './formats.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});

export const MAX_SIGNING_LINK_LENGTH = 2000;

export const SIGNATURE_LINK_TOO_LONG_WORDS = 'Too long for a link. Shorten the document or use your own file.';
export const SIGNATURE_DAILY_LIMIT_WORDS = 'Daily free signing limit reached. Try again tomorrow.';
export const SIGNATURE_OFFLINE_WORDS = 'Offline. Sends when back online.';
export const SIGNATURE_RETRY_WORDS = 'Trying again.';
export const SIGNATURE_EXPIRED_WORDS = 'This link has expired. Ask for a new one.';
export const SIGNATURE_PRIVACY_WORDS = 'The signature waits locked on rapier.website for the chosen time and nobody, Rapier included, can read it.';
export const SIGNATURE_APPLE_PRIVACY_WORDS = 'Your file stays in your iCloud. A locked copy waits up to 7 days until signed, and nobody, Rapier included, can read it.';
export const SIGNATURE_MICROSOFT_PRIVACY_WORDS = 'Your file stays in your OneDrive. The signature is stored encrypted for up to 7 days and is not readable by Rapier or OneDrive.';
export const SIGNATURE_IPHONE_HOMESCREEN_WORDS = 'Add Rapier to your Home Screen first.';

export const SIGNATURE_LEGAL = Object.freeze({
	sections: Object.freeze([
		Object.freeze({heading: 'EU', lines: Object.freeze([
			'Rapier signatures are simple electronic signatures under eIDAS, valid for most contracts.',
			'Some documents need a qualified signature under national law.',
		])}),
		Object.freeze({heading: 'US', lines: Object.freeze([
			'Rapier signatures meet the ESIGN Act and UETA.',
			'A signature counts when the signer means to sign and everyone can keep a copy.',
			'Wills, family law matters and court filings are excluded.',
		])}),
		Object.freeze({heading: 'Australia', lines: Object.freeze([
			'Rapier signatures meet the Electronic Transactions Acts, and companies can sign contracts and deeds electronically.',
			'Wills, some powers of attorney and some land documents still need paper or a witness.',
		])}),
	]),
	closing: Object.freeze([
		'Every signed copy records the signer\u2019s name, the time and a fingerprint of the document.',
		'Rules differ by country and document, so check the rules where you are before signing something important.',
	]),
});
export const MAX_SIGNER_NAME_LENGTH = 120;
export function cleanSignerName(value) {
	return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SIGNER_NAME_LENGTH).trim();
}

export const SIGNATURE_EXPIRY_SECONDS = Object.freeze({
	day: 86400,
	week: 604800,
	month: 2592000,
});

const ID_BYTES = 16;
const KEY_BYTES = 32;
const TOKEN_BYTES = 24;
const IV_BYTES = 12;
const V1_MAGIC = 1;
const V2_MAGIC = 2;

const ID_B64_RE = /^[A-Za-z0-9_-]{22}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;

export function toBase64Url(bytes) {
	const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let bin = '';
	const chunk = 0x8000;
	for (let i = 0; i < u8.length; i += chunk) {
		bin += String.fromCharCode(...u8.subarray(i, Math.min(u8.length, i + chunk)));
	}
	return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value) {
	const str = String(value || '').trim();
	if (!str || !/^[A-Za-z0-9_-]+$/.test(str)) {
		throw Object.assign(new Error('Unreadable link data.'), {code: 'invalid_base64url'});
	}
	const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
	const bin = atob(padded);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export async function sha256Hex(input) {
	const bytes = typeof input === 'string'
		? encoder.encode(input)
		: input instanceof Uint8Array ? input : new Uint8Array(input);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export async function deflateRaw(input) {
	const bytes = typeof input === 'string'
		? encoder.encode(input)
		: input instanceof Uint8Array ? input : new Uint8Array(input);
	const cs = new CompressionStream('deflate-raw');
	const writer = cs.writable.getWriter();
	const writePromise = writer.write(bytes).then(() => writer.close());
	const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());
	await writePromise;
	return compressed;
}

export async function inflateRaw(compressedBytes, maxBytes = 16 * 1024 * 1024) {
	const u8 = compressedBytes instanceof Uint8Array ? compressedBytes : new Uint8Array(compressedBytes);
	const ds = new DecompressionStream('deflate-raw');
	const writer = ds.writable.getWriter();
	const writePromise = writer.write(u8).then(() => writer.close()).catch(() => {});
	const reader = ds.readable.getReader();
	const chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {done, value} = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				try { await reader.cancel('decompressed payload exceeds ceiling'); } catch (_) {}
				throw Object.assign(new Error('Link data exceeds the size limit.'), {code: 'too_large'});
			}
			chunks.push(value);
		}
	} finally {
		try { reader.releaseLock(); } catch (_) {}
		await writePromise;
	}
	const out = new Uint8Array(total);
	let pos = 0;
	for (const c of chunks) { out.set(c, pos); pos += c.byteLength; }
	return out;
}

function formatCompactSignatureFence(entry, override = null) {
	const id = String(override?.id || entry.id || 'sig-1').replace(/[^A-Za-z0-9_-]/g, '');
	const label = String(override?.label ?? entry.box?.label ?? '').replace(/[\r\n"`]+/g, ' ').trim();
	const width = Number(override?.viewW || override?.width || entry.box?.width || DEFAULT_SIGNATURE_WIDTH);
	const height = Number(override?.viewH || override?.height || entry.box?.height || DEFAULT_SIGNATURE_HEIGHT);
	const widthPct = Number(override?.widthPct ?? entry.layoutProps?.width ?? 60);
	const offsetPct = Number(override?.offsetPct ?? entry.layoutProps?.x ?? 0);
	const attrs = [`id=${id}`];
	if (label) attrs.push(`label="${label}"`);
	if (width !== DEFAULT_SIGNATURE_WIDTH) attrs.push(`width=${Math.round(width)}`);
	if (height !== DEFAULT_SIGNATURE_HEIGHT) attrs.push(`height=${Math.round(height)}`);
	let layout = '';
	if (widthPct !== 60 || offsetPct !== 0) {
		const parts = [`width=${Math.round(widthPct)}`];
		if (offsetPct) parts.push(`x=${Math.round(offsetPct)}`);
		layout = `\n<!--md-layout:v1 ${parts.join(' ')}-->`;
	}
	return '```rapier-signature ' + attrs.join(' ') + '\n```' + layout;
}

export function markdownBytesForLink(bytes) {
	const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes), clean = sourceForOthers(text);
	return clean === text ? bytes : encoder.encode(clean);
}

export async function compactMarkdownForLink(rawMarkdown, boxOverrides = null) {
	let text = sourceForOthers(String(rawMarkdown || '').replace(/\r\n?/g, '\n')).trim();
	if (!text) {
		throw Object.assign(new Error('Write or paste a document first.'), {code: 'empty_document'});
	}
	let entries = findMarkdownSignatureBoxes(text);
	if (!entries.length) {
		const detected = detectMarkdownSignatures(text);
		if (detected.length) {
			text = await applyDetectedMarkdownBoxes(text, detected);
			entries = findMarkdownSignatureBoxes(text);
		}
	}
	if (!entries.length) {
		text = text + '\n\n```rapier-signature id=sig-1 label="Signature"\n```';
		entries = findMarkdownSignatureBoxes(text);
	}

	const overrideById = new Map((boxOverrides || []).map(b => [b.id, b]));
	const assetIdsToClean = [];
	const sortedDesc = [...entries].sort((a, b) => b.start - a.start);
	for (const entry of sortedDesc) {
		const hadTrailingNewline = /\n$/.test(text.slice(entry.start, entry.end));
		const leadSep = entry.start > 0 && text[entry.start - 1] !== '\n' ? '\n\n'
			: (entry.start > 1 && text[entry.start - 2] !== '\n' ? '\n' : '');
		const trailAfter = (hadTrailingNewline ? '\n' : '') + (entry.end < text.length && text[entry.end] !== '\n' ? '\n' : '');
		const fence = leadSep + formatCompactSignatureFence(entry, overrideById.get(entry.id)) + trailAfter;
		text = text.slice(0, entry.start) + fence + text.slice(entry.end);
		if (entry.kind === 'asset') assetIdsToClean.push(entry);
	}
	if (assetIdsToClean.length) {
		const usedAssetLabels = new Set(assetIdsToClean.map(e => String(e.assetLabel || '').toLowerCase()).filter(Boolean));
		text = text
			.split('\n')
			.filter(line => {
				const m = /^\[([^\]]+)\]:\s*data:image\/svg\+xml/i.exec(line.trim());
				if (!m) return true;
				return !usedAssetLabels.has(m[1].trim().toLowerCase());
			})
			.join('\n');
	}
	void removeMarkdownSignatureBox;
	return text.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export async function generateLinkCredentials() {
	const idBytes = crypto.getRandomValues(new Uint8Array(ID_BYTES));
	const keyBytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
	const senderTokenBytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
	const id = toBase64Url(idBytes);
	const key = toBase64Url(keyBytes);
	const senderToken = toBase64Url(senderTokenBytes);
	const senderHash = await sha256Hex(senderToken);
	return {idBytes, keyBytes, senderTokenBytes, id, key, senderToken, senderHash};
}

async function importAesGcmKey(keyB64OrBytes, usages) {
	const raw = keyB64OrBytes instanceof Uint8Array ? keyB64OrBytes : fromBase64Url(keyB64OrBytes);
	if (raw.byteLength !== KEY_BYTES) {
		throw Object.assign(new Error('Invalid link encryption key.'), {code: 'invalid_key'});
	}
	return crypto.subtle.importKey('raw', raw, {name: 'AES-GCM', length: 256}, false, usages);
}

export async function encryptWithLinkKey({key, id, plaintextBytes}) {
	if (typeof id !== 'string' || !ID_B64_RE.test(id)) {
		throw Object.assign(new Error('Invalid signing link identifier.'), {code: 'invalid_id'});
	}
	const cryptoKey = await importAesGcmKey(key, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const plain = plaintextBytes instanceof Uint8Array ? plaintextBytes : new Uint8Array(plaintextBytes);
	const aad = encoder.encode(id);
	const cipherBuf = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: aad}, cryptoKey, plain);
	const cipher = new Uint8Array(cipherBuf);
	const out = new Uint8Array(IV_BYTES + cipher.byteLength);
	out.set(iv, 0);
	out.set(cipher, IV_BYTES);
	return out;
}

export async function decryptWithLinkKey({key, id, ciphertextBytes}) {
	if (typeof id !== 'string' || !ID_B64_RE.test(id)) {
		throw Object.assign(new Error('Invalid signing link identifier.'), {code: 'invalid_id'});
	}
	const packed = ciphertextBytes instanceof Uint8Array ? ciphertextBytes : new Uint8Array(ciphertextBytes);
	if (packed.byteLength < IV_BYTES + 17) {
		throw Object.assign(new Error('Encrypted payload is truncated.'), {code: 'decrypt_failed'});
	}
	const cryptoKey = await importAesGcmKey(key, ['decrypt']);
	const iv = packed.subarray(0, IV_BYTES);
	const body = packed.subarray(IV_BYTES);
	const aad = encoder.encode(id);
	try {
		const plainBuf = await crypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: aad}, cryptoKey, body);
		return new Uint8Array(plainBuf);
	} catch (_) {
		throw Object.assign(new Error('Could not unlock signature with this link key.'), {code: 'decrypt_failed'});
	}
}

export async function encryptSignaturePayload({key, id, boxes, signedAt, documentSha256, signerName = '', signerLanguage = ''}) {
	if (!HEX64_RE.test(String(documentSha256 || ''))) {
		throw Object.assign(new Error('Missing document SHA-256 digest.'), {code: 'invalid_digest'});
	}
	const iso = typeof signedAt === 'number' ? new Date(signedAt).toISOString() : String(signedAt || new Date().toISOString());
	const cleanBoxes = (boxes || []).map((b, idx) => ({
		id: String(b.id || ('sig-' + (idx + 1))),
		...(b.label ? {label: String(b.label).slice(0, 160)} : {}),
		...(Number.isFinite(b.viewW) ? {viewW: Math.round(b.viewW)} : {}),
		...(Number.isFinite(b.viewH) ? {viewH: Math.round(b.viewH)} : {}),
		...(Number.isFinite(b.widthPct) ? {widthPct: Math.round(b.widthPct)} : {}),
		...(Number.isFinite(b.offsetPct) ? {offsetPct: Math.round(b.offsetPct)} : {}),
		...(Number.isFinite(b.pageIndex) ? {pageIndex: b.pageIndex} : {}),
		...(Number.isFinite(b.x) ? {x: Math.round(b.x * 100) / 100} : {}),
		...(Number.isFinite(b.y) ? {y: Math.round(b.y * 100) / 100} : {}),
		...(Number.isFinite(b.width) ? {width: Math.round(b.width * 100) / 100} : {}),
		...(Number.isFinite(b.height) ? {height: Math.round(b.height * 100) / 100} : {}),
		strokes: normalizeSignatureStrokes(b.strokes),
	})).filter(b => b.strokes.length > 0);
	if (!cleanBoxes.length) {
		throw Object.assign(new Error('Sign at least one box before finishing.'), {code: 'unsigned'});
	}
	const record = {
		v: 1,
		signedAt: iso,
		documentSha256: String(documentSha256).toLowerCase(),
		...(cleanSignerName(signerName) ? {signerName: cleanSignerName(signerName)} : {}),
		...(cleanSignerLanguage(signerLanguage) ? {signerLanguage: cleanSignerLanguage(signerLanguage)} : {}),
		boxes: cleanBoxes,
	};
	const compressed = await deflateRaw(JSON.stringify(record));
	const encrypted = await encryptWithLinkKey({key, id, plaintextBytes: compressed});
	return toBase64Url(encrypted);
}

export async function decryptSignaturePayload({key, id, ciphertext}) {
	const encrypted = ciphertext instanceof Uint8Array ? ciphertext : fromBase64Url(ciphertext);
	const compressed = await decryptWithLinkKey({key, id, ciphertextBytes: encrypted});
	const jsonBytes = await inflateRaw(compressed, 512 * 1024);
	let parsed;
	try { parsed = JSON.parse(decoder.decode(jsonBytes)); }
	catch (_) { throw Object.assign(new Error('Signature record is unreadable.'), {code: 'invalid_payload'}); }
	if (!parsed || parsed.v !== 1 || typeof parsed.signedAt !== 'string' ||
		!HEX64_RE.test(String(parsed.documentSha256 || '')) || !Array.isArray(parsed.boxes) || !parsed.boxes.length) {
		throw Object.assign(new Error('Signature record is incomplete.'), {code: 'invalid_payload'});
	}
	return {
		v: 1,
		signedAt: parsed.signedAt,
		documentSha256: parsed.documentSha256,
		signerName: cleanSignerName(parsed.signerName),
		signerLanguage: cleanSignerLanguage(parsed.signerLanguage),
		boxes: parsed.boxes.map((b, idx) => ({
			...b,
			id: String(b.id || ('sig-' + (idx + 1))),
			strokes: normalizeSignatureStrokes(b.strokes),
		})),
	};
}

async function packEncryptedBinaryEnvelope({key, id, meta, binaryBytes = new Uint8Array(0)}) {
	const metaBytes = encoder.encode(JSON.stringify(meta));
	const rawBytes = binaryBytes instanceof Uint8Array ? binaryBytes : new Uint8Array(binaryBytes);
	const framed = new Uint8Array(4 + metaBytes.byteLength + rawBytes.byteLength);
	const dv = new DataView(framed.buffer);
	dv.setUint32(0, metaBytes.byteLength, false);
	framed.set(metaBytes, 4);
	framed.set(rawBytes, 4 + metaBytes.byteLength);
	const compressed = await deflateRaw(framed);
	return encryptWithLinkKey({key, id, plaintextBytes: compressed});
}

async function unpackEncryptedBinaryEnvelope({key, id, encryptedBytes, maxBytes = 32 * 1024 * 1024}) {
	const compressed = await decryptWithLinkKey({key, id, ciphertextBytes: encryptedBytes});
	const framed = await inflateRaw(compressed, maxBytes);
	if (framed.byteLength < 6) throw Object.assign(new Error('Encrypted file envelope is truncated.'), {code: 'invalid_payload'});
	const metaLen = new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(0, false);
	if (metaLen <= 0 || 4 + metaLen > framed.byteLength) {
		throw Object.assign(new Error('Encrypted file header is invalid.'), {code: 'invalid_payload'});
	}
	const meta = JSON.parse(decoder.decode(framed.subarray(4, 4 + metaLen)));
	const binaryBytes = framed.subarray(4 + metaLen);
	return {meta, binaryBytes};
}

export async function encryptPathwayTwoDocument({
	key,
	id,
	kind,
	filename,
	bytes = null,
	markdown = '',
	pdfBytes = null,
	boxes = [],
	documentSha256,
}) {
	const resolvedKind = isSignatureKind(kind) ? kind : classifySignatureFormat(filename);
	if (!isSignatureKind(resolvedKind)) throw new TypeError('Unsupported Pathway 2 document kind');
	const rawBytes = bytes != null
		? (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
		: resolvedKind === 'pdf'
			? (pdfBytes instanceof Uint8Array ? pdfBytes : new Uint8Array(pdfBytes || 0))
			: resolvedKind === 'markdown'
				? encoder.encode(String(markdown || ''))
				: new Uint8Array(0);
	const digest = documentSha256 ? String(documentSha256).toLowerCase() : await sha256Hex(rawBytes);
	const meta = {
		v: 2,
		role: 'document',
		kind: resolvedKind,
		filename: String(filename || defaultFilenameForKind(resolvedKind)).slice(0, 180),
		documentSha256: digest,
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
	return packEncryptedBinaryEnvelope({
		key,
		id,
		meta,
		binaryBytes: rawBytes,
	});
}

export async function decryptPathwayTwoDocument({key, id, encryptedBytes}) {
	const {meta, binaryBytes} = await unpackEncryptedBinaryEnvelope({key, id, encryptedBytes});
	if (!meta || meta.v !== 2 || meta.role !== 'document' || !isSignatureKind(meta.kind)) {
		throw Object.assign(new Error('Encrypted document is invalid.'), {code: 'invalid_payload'});
	}
	const mdText = meta.kind === 'markdown'
		? (binaryBytes.byteLength ? decoder.decode(binaryBytes) : String(meta.markdown || ''))
		: '';
	const payloadBytes = binaryBytes.byteLength || meta.kind !== 'markdown'
		? binaryBytes
		: encoder.encode(mdText);
	const documentSha256 = await sha256Hex(payloadBytes);
	if (documentSha256 !== meta.documentSha256) throw Object.assign(new Error('Encrypted document is invalid.'), {code: 'invalid_payload'});
	return {
		kind: meta.kind,
		filename: meta.filename,
		documentSha256,
		boxes: Array.isArray(meta.boxes) ? meta.boxes : [],
		bytes: payloadBytes,
		markdown: mdText,
		pdfBytes: meta.kind === 'pdf' ? payloadBytes : null,
	};
}

export async function encryptPathwayTwoSignedCopy({
	key,
	id,
	kind = '',
	filename,
	signedAt,
	documentSha256,
	boxes,
	signedBytes = null,
	signedPdfBytes = null,
	signerName = '',
	open = [],
}) {
	const payload = signedBytes ?? signedPdfBytes;
	const resolvedKind = isSignatureKind(kind) ? kind : (classifySignatureFormat(filename) || 'pdf');
	const iso = typeof signedAt === 'number' ? new Date(signedAt).toISOString() : String(signedAt || new Date().toISOString());
	const meta = {
		v: 2,
		role: 'signed',
		kind: resolvedKind,
		filename: String(filename || defaultFilenameForKind(resolvedKind)).slice(0, 180),
		signedAt: iso,
		...(cleanSignerName(signerName) ? {signerName: cleanSignerName(signerName)} : {}),
		documentSha256: String(documentSha256 || '').toLowerCase(),
		boxes: (boxes || []).map(b => ({
			id: b.id,
			label: b.label || '',
			strokes: normalizeSignatureStrokes(b.strokes),
		})),
		...(open.length ? {open} : {}),
	};
	return packEncryptedBinaryEnvelope({key, id, meta, binaryBytes: payload});
}

export async function decryptPathwayTwoSignedCopy({key, id, encryptedBytes}) {
	const {meta, binaryBytes} = await unpackEncryptedBinaryEnvelope({key, id, encryptedBytes});
	if (!meta || meta.v !== 2 || meta.role !== 'signed' || !binaryBytes.byteLength) {
		throw Object.assign(new Error('Encrypted signed PDF is invalid.'), {code: 'invalid_payload'});
	}
	const kind = isSignatureKind(meta.kind) ? meta.kind : (classifySignatureFormat(meta.filename) || 'pdf');
	return {
		kind,
		filename: meta.filename,
		signedAt: meta.signedAt,
		documentSha256: meta.documentSha256,
		signerName: cleanSignerName(meta.signerName),
		boxes: meta.boxes || [],
		openBoxes: Array.isArray(meta.open) ? meta.open : [],
		signedBytes: binaryBytes,
		signedPdfBytes: binaryBytes,
	};
}

function normalizeSignaturePageBase(baseUrl) {
	const u = new URL(String(baseUrl || 'https://rapier.website/signature'));
	u.search = '';
	u.hash = '';
	if (!u.pathname || u.pathname === '/') u.pathname = '/signature';
	return u.href.replace(/\/+$/, '');
}

export async function makePathwayOneLinks({baseUrl = 'https://rapier.website/signature', markdown, boxes = null, maxLength = MAX_SIGNING_LINK_LENGTH, signerName = ''} = {}) {
	const compactMd = await compactMarkdownForLink(markdown, boxes);
	const documentSha256 = await sha256Hex(compactMd);
	const deflatedDoc = await deflateRaw(compactMd);
	const creds = await generateLinkCredentials();

	const nameBytes = encoder.encode(cleanSignerName(signerName));
	const head = nameBytes.byteLength ? 1 + nameBytes.byteLength : 0;
	const magic = nameBytes.byteLength ? V2_MAGIC : V1_MAGIC;
	const putName = (buf, at) => { if (head) { buf[at] = nameBytes.byteLength; buf.set(nameBytes, at + 1); } };

	const clientBuf = new Uint8Array(1 + ID_BYTES + KEY_BYTES + head + deflatedDoc.byteLength);
	clientBuf[0] = magic;
	clientBuf.set(creds.idBytes, 1);
	clientBuf.set(creds.keyBytes, 1 + ID_BYTES);
	putName(clientBuf, 1 + ID_BYTES + KEY_BYTES);
	clientBuf.set(deflatedDoc, 1 + ID_BYTES + KEY_BYTES + head);

	const statusBuf = new Uint8Array(1 + ID_BYTES + KEY_BYTES + TOKEN_BYTES + head + deflatedDoc.byteLength);
	statusBuf[0] = magic;
	statusBuf.set(creds.idBytes, 1);
	statusBuf.set(creds.keyBytes, 1 + ID_BYTES);
	statusBuf.set(creds.senderTokenBytes, 1 + ID_BYTES + KEY_BYTES);
	putName(statusBuf, 1 + ID_BYTES + KEY_BYTES + TOKEN_BYTES);
	statusBuf.set(deflatedDoc, 1 + ID_BYTES + KEY_BYTES + TOKEN_BYTES + head);

	const base = normalizeSignaturePageBase(baseUrl);
	const clientLink = base + '#s=' + toBase64Url(clientBuf);
	const statusLink = base + '#st=' + toBase64Url(statusBuf);

	if (clientLink.length > maxLength) {
		throw Object.assign(new Error(SIGNATURE_LINK_TOO_LONG_WORDS), {
			code: 'link_too_long',
			length: clientLink.length,
			limit: maxLength,
		});
	}

	return {
		id: creds.id,
		key: creds.key,
		senderToken: creds.senderToken,
		senderHash: creds.senderHash,
		markdown: compactMd,
		documentSha256,
		signerName: cleanSignerName(signerName),
		clientLink,
		statusLink,
		clientLinkLength: clientLink.length,
		statusLinkLength: statusLink.length,
	};
}

const givenName = value => cleanSignerName(value) ? {g: cleanSignerName(value)} : {};

export async function makePathwayTwoLinks({workerOrigin, filename = 'document.pdf', creds = null, signerName = ''} = {}) {
	const c = creds || await generateLinkCredentials();
	const cleanWorker = new URL(String(workerOrigin)).origin;
	const clientPayload = toBase64Url(await deflateRaw(JSON.stringify({
		v: 2,
		id: c.id,
		k: c.key,
		w: cleanWorker,
		...givenName(signerName),
	})));
	const statusPayload = toBase64Url(await deflateRaw(JSON.stringify({
		v: 2,
		id: c.id,
		k: c.key,
		t: c.senderToken,
		w: cleanWorker,
		n: String(filename || 'document.pdf').slice(0, 120),
	})));
	const clientLink = `${cleanWorker}/s/${c.id}#p2=${clientPayload}`;
	const statusLink = `${cleanWorker}/s/${c.id}#st2=${statusPayload}`;
	return {
		id: c.id,
		key: c.key,
		senderToken: c.senderToken,
		senderHash: c.senderHash,
		workerOrigin: cleanWorker,
		clientFragment: '#p2=' + clientPayload,
		statusFragment: '#st2=' + statusPayload,
		clientLink,
		statusLink,
	};
}

export async function makePathwayTwoAppleLinks({baseUrl = 'https://rapier.website/signature', filename = 'document.pdf', creds = null, signerName = ''} = {}) {
	const c = creds || await generateLinkCredentials();
	const base = normalizeSignaturePageBase(baseUrl);
	const cleanName = String(filename || 'document.pdf').slice(0, 120);
	const clientPayload = toBase64Url(await deflateRaw(JSON.stringify({
		v: 2,
		p: 'icloud',
		id: c.id,
		k: c.key,
		...givenName(signerName),
	})));
	const statusPayload = toBase64Url(await deflateRaw(JSON.stringify({
		v: 2,
		p: 'icloud',
		id: c.id,
		k: c.key,
		t: c.senderToken,
		n: cleanName,
	})));
	const clientLink = `${base}#p2=${clientPayload}`;
	const statusLink = `${base}#st2=${statusPayload}`;
	return {
		id: c.id,
		key: c.key,
		senderToken: c.senderToken,
		senderHash: c.senderHash,
		provider: 'icloud',
		clientFragment: '#p2=' + clientPayload,
		statusFragment: '#st2=' + statusPayload,
		clientLink,
		statusLink,
	};
}

export async function makePathwayTwoMicrosoftLinks({baseUrl = 'https://rapier.website/signature', filename = 'document.pdf', creds = null, share, expiresAt = 0, signerName = ''} = {}) {
	const c = creds || await generateLinkCredentials();
	const base = normalizeSignaturePageBase(baseUrl);
	const cleanName = String(filename || 'document.pdf').slice(0, 120);
	const clientPayload = toBase64Url(await deflateRaw(JSON.stringify({v: 2, p: 'onedrive', id: c.id, k: c.key, s: share, x: Number(expiresAt) || 0, ...givenName(signerName)})));
	const statusPayload = toBase64Url(await deflateRaw(JSON.stringify({v: 2, p: 'onedrive', id: c.id, k: c.key, t: c.senderToken, n: cleanName})));
	return {
		id: c.id,
		key: c.key,
		senderToken: c.senderToken,
		senderHash: c.senderHash,
		provider: 'onedrive',
		clientFragment: '#p2=' + clientPayload,
		statusFragment: '#st2=' + statusPayload,
		clientLink: `${base}#p2=${clientPayload}`,
		statusLink: `${base}#st2=${statusPayload}`,
	};
}

export async function makePathwayTwoDropboxLinks({baseUrl = 'https://rapier.website/signature', filename = 'document.pdf', creds = null, share, expiresAt = 0, signerName = ''} = {}) {
	const c = creds || await generateLinkCredentials();
	const base = normalizeSignaturePageBase(baseUrl);
	const cleanName = String(filename || 'document.pdf').slice(0, 120);
	const clientPayload = toBase64Url(await deflateRaw(JSON.stringify({v: 2, p: 'dropbox', id: c.id, k: c.key, s: share, x: Number(expiresAt) || 0, ...givenName(signerName)})));
	const statusPayload = toBase64Url(await deflateRaw(JSON.stringify({v: 2, p: 'dropbox', id: c.id, k: c.key, t: c.senderToken, n: cleanName})));
	return {
		id: c.id,
		key: c.key,
		senderToken: c.senderToken,
		senderHash: c.senderHash,
		provider: 'dropbox',
		clientFragment: '#p2=' + clientPayload,
		statusFragment: '#st2=' + statusPayload,
		clientLink: `${base}#p2=${clientPayload}`,
		statusLink: `${base}#st2=${statusPayload}`,
	};
}

export async function parseSignatureLinkFragment(rawHash) {
	const hash = String(rawHash || '').replace(/^#/, '');
	if (!hash) return null;
	const eq = hash.indexOf('=');
	if (eq <= 0) return null;
	const prefix = hash.slice(0, eq);
	const payload = hash.slice(eq + 1);
	if (!['s', 'st', 'p2', 'st2'].includes(prefix) || !payload) return null;

	if (prefix === 's' || prefix === 'st') {
		const isStatus = prefix === 'st';
		const minLen = 1 + ID_BYTES + KEY_BYTES + (isStatus ? TOKEN_BYTES : 0) + 2;
		const buf = fromBase64Url(payload);
		if (buf.byteLength < minLen || (buf[0] !== V1_MAGIC && buf[0] !== V2_MAGIC)) {
			throw Object.assign(new Error('Unrecognized signing link version.'), {code: 'invalid_fragment'});
		}
		let off = 1;
		const id = toBase64Url(buf.subarray(off, off + ID_BYTES)); off += ID_BYTES;
		const key = toBase64Url(buf.subarray(off, off + KEY_BYTES)); off += KEY_BYTES;
		const senderToken = isStatus ? toBase64Url(buf.subarray(off, off + TOKEN_BYTES)) : null;
		if (isStatus) off += TOKEN_BYTES;
		let signerName = '';
		if (buf[0] === V2_MAGIC) {
			const nameLength = buf[off]; off += 1;
			signerName = cleanSignerName(decoder.decode(buf.subarray(off, off + nameLength))); off += nameLength;
		}
		const mdBytes = await inflateRaw(buf.subarray(off), 512 * 1024);
		const markdown = decoder.decode(mdBytes);
		const documentSha256 = await sha256Hex(markdown);
		return {
			pathway: 1,
			role: isStatus ? 'status' : 'sign',
			id,
			key,
			senderToken,
			markdown,
			documentSha256,
			signerName,
		};
	}

	const rawJson = decoder.decode(await inflateRaw(fromBase64Url(payload), 32 * 1024));
	const data = JSON.parse(rawJson);
	if (!data || data.v !== 2 || typeof data.id !== 'string' || !ID_B64_RE.test(data.id) ||
		typeof data.k !== 'string') {
		throw Object.assign(new Error('Invalid Pathway 2 signing link.'), {code: 'invalid_fragment'});
	}
	const isStatus = prefix === 'st2';
	if (isStatus && (typeof data.t !== 'string' || data.t.length < 16)) {
		throw Object.assign(new Error('Status link is missing its sender token.'), {code: 'invalid_fragment'});
	}
	if (data.p === 'onedrive' || data.p === 'dropbox') {
		return {
			pathway: 2,
			provider: data.p,
			role: isStatus ? 'status' : 'sign',
			id: data.id,
			key: data.k,
			share: !isStatus && typeof data.s === 'string' ? data.s : null,
			expiresAt: !isStatus ? Number(data.x) || 0 : 0,
			senderToken: isStatus ? data.t : null,
			workerOrigin: null,
			filename: typeof data.n === 'string' ? data.n : 'document.pdf',
			signerName: cleanSignerName(data.g),
		};
	}
	if (data.p === 'icloud') {
		return {
			pathway: 2,
			provider: 'icloud',
			role: isStatus ? 'status' : 'sign',
			id: data.id,
			key: data.k,
			senderToken: isStatus ? data.t : null,
			workerOrigin: null,
			filename: typeof data.n === 'string' ? data.n : 'document.pdf',
			signerName: cleanSignerName(data.g),
		};
	}
	if (typeof data.w !== 'string') {
		throw Object.assign(new Error('Invalid Pathway 2 signing link.'), {code: 'invalid_fragment'});
	}
	const workerOrigin = new URL(data.w).origin;
	return {
		pathway: 2,
		provider: 'cloudflare',
		role: isStatus ? 'status' : 'sign',
		id: data.id,
		key: data.k,
		senderToken: isStatus ? data.t : null,
		workerOrigin,
		filename: typeof data.n === 'string' ? data.n : 'document.pdf',
		signerName: cleanSignerName(data.g),
	};
}
