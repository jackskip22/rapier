import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, statSync} from 'node:fs';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

import '../agent/markdown-server.mjs';
import {launch, openPage} from './witness.mjs';
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {createOneDriveSigningFake} from './witnesses/_onedrive-signing-fake.mjs';
import {WriterDOMParser} from './witnesses/_writer-dom.mjs';
import vm from 'node:vm';

function installWorkerStreamShims() {
	if (!ReadableStream.prototype.__byobWitnessPatched) {
		const origGetReader = ReadableStream.prototype.getReader;
		ReadableStream.prototype.getReader = function getReader(options) {
			if (options?.mode === 'byob') {
				const base = origGetReader.call(this);
				let stash = new Uint8Array(0);
				return {
					async readAtLeast(minBytes, view) {
						const limit = view.byteLength, acc = new Uint8Array(limit);
						let offset = 0;
						if (stash.byteLength) {
							const take = Math.min(stash.byteLength, limit);
							acc.set(stash.subarray(0, take), 0);
							offset += take;
							stash = stash.subarray(take);
						}
						while (offset < minBytes) {
							const {done, value} = await base.read();
							if (value?.byteLength) {
								const room = limit - offset, take = Math.min(value.byteLength, room);
								acc.set(value.subarray(0, take), offset);
								offset += take;
								if (value.byteLength > take) stash = value.subarray(take);
							}
							if (done) return {done: true, value: offset ? acc.subarray(0, offset) : undefined};
						}
						return {done: false, value: acc.subarray(0, offset)};
					},
					cancel: reason => base.cancel(reason),
					releaseLock: () => base.releaseLock(),
				};
			}
			return origGetReader.call(this, options);
		};
		ReadableStream.prototype.__byobWitnessPatched = true;
	}
	return class FixedLengthStream extends TransformStream {
		constructor(expected) {
			let seen = 0;
			super({
				transform(chunk, controller) {
					seen += chunk.byteLength;
					if (seen > expected) controller.error(new TypeError('FixedLengthStream exceeded expected byte length'));
					else controller.enqueue(chunk);
				},
				flush(controller) {
					if (seen !== expected) controller.error(new TypeError('FixedLengthStream truncated'));
				},
			});
		}
	};
}

async function createSyncSqliteWorkerHarness({
	accountId = 'a'.repeat(32),
	signaturePage = 'https://rapier.website/signature',
	allowedOrigin = 'https://rapier.website',
} = {}) {
	const FixedLengthStream = installWorkerStreamShims();
	const source = await readFile(join(ROOT, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const transformed = source
		.replace("import {DurableObject} from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
		.replace(/export class /g, 'class ')
		.replace('export default {', 'globalThis.__syncWorkerDefault = {') +
		'\nglobalThis.__CloudflareSyncFiles = CloudflareSyncFiles; globalThis.__CloudflareSyncShard = CloudflareSyncShard;\n';

	const pending = [];
	function makeSqlStorage() {
		const db = new DatabaseSync(':memory:');
		const sql = {
			get databaseSize() {
				const pc = db.prepare('PRAGMA page_count').get().page_count || 0;
				const ps = db.prepare('PRAGMA page_size').get().page_size || 4096;
				return Number(pc) * Number(ps);
			},
			exec(query, ...params) {
				if (!params.length && query.includes(';') && query.trim().indexOf(';') < query.trim().length - 1) {
					db.exec(query);
					return {toArray: () => [], one: () => ({})};
				}
				const stmt = db.prepare(query);
				const normParams = params.map(p => p instanceof Uint8Array ? Buffer.from(p) : p);
				if (/^\s*(?:SELECT|PRAGMA)\b/i.test(query)) {
					const rows = stmt.all(...normParams).map(r => {
						const copy = {...r};
						for (const [k, v] of Object.entries(copy)) {
							if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
								copy[k] = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
							}
						}
						return copy;
					});
					return {
						toArray: () => rows,
						one: () => {
							if (!rows.length) throw new Error('Expected one row');
							return rows[0];
						},
					};
				}
				stmt.run(...normParams);
				return {toArray: () => [], one: () => ({})};
			},
		};
		return {
			db,
			sql,
			transactionSync(fn) {
				db.exec('SAVEPOINT do_tx');
				try {
					const out = fn();
					db.exec('RELEASE SAVEPOINT do_tx');
					return out;
				} catch (err) {
					db.exec('ROLLBACK TO SAVEPOINT do_tx');
					db.exec('RELEASE SAVEPOINT do_tx');
					throw err;
				}
			},
			async sync() {},
		};
	}

	const ctxObj = vm.createContext({
		console, Object, Array, Map, Set, Promise, String, Number, Boolean, Math, Date, JSON, RegExp, Error, TypeError, RangeError,
		Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Request, Response,
		ReadableStream, WritableStream, TransformStream, FixedLengthStream,
		AbortController, AbortSignal, crypto, atob, btoa, setTimeout, clearTimeout,
		fetch: async url => {
			const u = new URL(String(url));
			if (u.pathname.endsWith('/settings')) {
				return Response.json({
					success: true,
					result: {
						bindings: [
							{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
							{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
							{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
							{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'},
						],
					},
				});
			}
			if (u.pathname.endsWith('/subdomain')) {
				return Response.json({success: true, result: {enabled: true}});
			}
			return Response.json({success: false}, {status: 404});
		},
	});
	ctxObj.globalThis = ctxObj;
	vm.runInContext(transformed, ctxObj, {filename: 'sync-sqlite-worker.mjs'});

	const shardInstances = new Map();
	let filesInstance = null;
	const env = {
		RAPIER_ACCOUNT_ID: accountId,
		RAPIER_SYNC_WORKER_VERSION: '5',
		RAPIER_SIGNATURE_PAGE: signaturePage,
		RAPIER_ALLOWED_ORIGIN: allowedOrigin,
		SHARDS: {
			getByName(name) {
				if (!shardInstances.has(name)) {
					const storage = makeSqlStorage();
					shardInstances.set(name, {
						storage,
						obj: new ctxObj.__CloudflareSyncShard({storage, waitUntil: p => pending.push(Promise.resolve(p))}, null),
					});
				}
				return shardInstances.get(name).obj;
			},
		},
		FILES: {
			idFromName: name => ({toString: () => 'id:' + name}),
			getByName() {
				if (!filesInstance) {
					const storage = makeSqlStorage();
					filesInstance = {
						storage,
						obj: new ctxObj.__CloudflareSyncFiles({storage, waitUntil: p => pending.push(Promise.resolve(p))}, env),
					};
				}
				return filesInstance.obj;
			},
		},
	};
	return {
		async drain() { while (pending.length) await Promise.all(pending.splice(0)); },
		async dispatch(url, init = {}) {
			return await ctxObj.__syncWorkerDefault.fetch(new Request(url, init), env);
		},
	};
}
import {receiveSignatureLinks} from '../signature-links-server.mjs';
import {openArchive, openTextBundle, readOpenRaster} from '../images/archive.mjs';
import {zipStored} from '../notes/zip-records.mjs';
import {readDocx, writeDocx} from '../interchange/docx.mjs';
import {
	SIGNATURE_KINDS,
	classifySignatureFormat,
	encodePngRgba,
	decodePngRgba,
	inspectSignatureDocument,
	buildSignedDocument,
	findMarkdownSignatureBoxes,
	readSignatureSVG,
	readPdfInfoFields,
	buildSignedMarkdownPdf,
	sha256Hex,
	toBase64Url,
	makePathwayTwoLinks,
	parseSignatureLinkFragment,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	encryptPathwayTwoSignedCopy,
	APPLE_PUBLIC_CONFIG,
	APPLE_PRIVATE_FOLDER,
	MAX_APPLE_TTL_SECONDS,
	createAppleRateLimiter,
	sendAppleSigningLink,
	readAppleClientDocument,
	submitAppleClientSignature,
	checkAndPickupAppleSignature,
	MICROSOFT_SIGNING_FOLDER,
	MAX_MICROSOFT_TTL_SECONDS,
	sendMicrosoftSigningLink,
	readMicrosoftClientDocument,
	submitMicrosoftClientSignature,
	checkAndPickupMicrosoftSignature,
	SIGNATURE_EXPIRY_SECONDS,
	recordCloudflareSentLink,
	syncCloudflareSignedCopies,
	readCloudflareSignedCopy,
} from '../signature/runtime.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8');
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript',
	'.mjs': 'text/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.svg': 'image/svg+xml',
	'.wasm': 'application/wasm',
};

const STROKES = [
	[[18, 68, 0], [54, 26, 22], [96, 74, 48], [146, 34, 76], [202, 64, 108]],
	[[26, 82, 130], [188, 78, 168]],
];

function createFakeD1() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		sqlite,
		prepare(sql) {
			return {
				_params: [],
				bind(...params) { this._params = params; return this; },
				async first() {
					const row = sqlite.prepare(sql).get(...this._params);
					return row === undefined ? null : row;
				},
				async run() {
					const info = sqlite.prepare(sql).run(...this._params);
					return {success: true, meta: {changes: Number(info.changes || 0)}};
				},
			};
		},
	};
}

function createMemoryStorage() {
	const map = new Map();
	return {
		getItem: k => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, String(v)); },
		removeItem: k => { map.delete(k); },
	};
}

async function buildDotxFromDocx(docxBytes) {
	const archive = await openArchive(new Blob([docxBytes]));
	try {
		const entries = [];
		for (const meta of archive.entries) {
			if (meta.directory) continue;
			let bytes = await archive.read(meta.name);
			if (meta.name === '[Content_Types].xml') {
				const xml = td.decode(bytes).replace(
					'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
					'application/vnd.openxmlformats-officedocument.wordprocessingml.template.main+xml',
				);
				bytes = te.encode(xml);
			}
			entries.push({name: meta.name, bytes, modified: 1700000000000});
		}
		await archive.verify();
		return zipStored(entries, {utf8Flag: false});
	} finally {
		archive.close();
	}
}

async function buildAllFormatFixtures() {
	const pdfBytes = await buildSignedMarkdownPdf({
		markdown: '# Equipment Lease\n\nMonthly rental: $480.\n\n```rapier-signature id=sig-1 label="Lessee"\n```\n',
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});

	const mdBytes = te.encode('\uFEFF# Service Retainer\n\nRetainer fee: $1,950.\n\nClient Signature: ______________________\n');
	const markdownAltBytes = te.encode('# Editorial Charter\n\nScope of publication.\n');
	const txtBytes = te.encode('WORK ORDER 2026-12\r\nSite: Fremantle Harbour\r\nTotal: $820.00\r\n\r\nAuthorized Signatory: ____________________\r\n');
	const htmlBytes = te.encode('<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Design Proposal</title></head><body><h1>Design Proposal</h1><p>Deliverables include <strong>brand identity</strong> and print templates.</p><table><tr><th>Phase</th><th>Fee</th></tr><tr><td>Discovery</td><td>$1,200</td></tr></table><p>Client Signature: __________________</p></body></html>\n');
	const htmBytes = te.encode('<html><body><h2>Short Memo</h2><p>Approved for Q1 release.</p></body></html>');
	const xhtmlBytes = te.encode('<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>XHTML Deed</title></head><body><h1>Deed of Release</h1><p>Executed by both parties.</p></body></html>');

	const docxBytes = await writeDocx({
		blocks: [
			{type: 'heading', level: 1, runs: [{type: 'text', text: 'Consulting Agreement'}], layout: null},
			{type: 'paragraph', runs: [{type: 'text', text: 'Fixed fee: '}, {type: 'text', text: '$4,500', bold: true}, {type: 'text', text: ' for architecture review.'}], layout: null},
			{type: 'paragraph', runs: [{type: 'text', text: 'Client Signature: ____________________'}], layout: null},
		],
		refs: new Map(),
		notes: new Map(),
	});
	const dotxBytes = await buildDotxFromDocx(docxBytes);

	const badgeSvg = te.encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 24"><rect width="80" height="24" fill="#e5e7eb"/></svg>');
	const textpackBytes = zipStored([
		{name: 'contract.textbundle/info.json', bytes: te.encode(JSON.stringify({version: 2, type: 'net.daringfireball.markdown', transient: false})), modified: 1700000000000},
		{name: 'contract.textbundle/text.md', bytes: te.encode('# Field Inspection\n\n![Badge](assets/badge.svg)\n\nAll safety checks passed.\n\nInspector Signature: _________________\n'), modified: 1700000000000},
		{name: 'contract.textbundle/assets/badge.svg', bytes: badgeSvg, modified: 1700000000000},
	]);

	const w = 240, h = 160;
	const rgba = new Uint8Array(w * h * 4);
	for (let i = 0; i < w * h; i++) {
		rgba[i * 4] = 248;
		rgba[i * 4 + 1] = 246;
		rgba[i * 4 + 2] = 240;
		rgba[i * 4 + 3] = 255;
	}
	const basePng = await encodePngRgba(w, h, rgba);
	const stackXml = te.encode('<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="240" h="160"><stack><layer name="Background" src="data/layer0.png" x="0" y="0" opacity="1" visibility="visible" composite-op="svg:src-over"/></stack></image>\n');
	const oraBytes = zipStored([
		{name: 'mimetype', bytes: te.encode('image/openraster'), modified: 1700000000000},
		{name: 'stack.xml', bytes: stackXml, modified: 1700000000000},
		{name: 'data/layer0.png', bytes: basePng, modified: 1700000000000},
		{name: 'mergedimage.png', bytes: basePng, modified: 1700000000000},
	]);

	return [
		{ext: 'pdf', kind: 'pdf', filename: 'equipment-lease.pdf', expectedSigned: 'equipment-lease-signed.pdf', bytes: pdfBytes},
		{ext: 'md', kind: 'markdown', filename: 'retainer.md', expectedSigned: 'retainer-signed.md', bytes: mdBytes},
		{ext: 'markdown', kind: 'markdown', filename: 'charter.markdown', expectedSigned: 'charter-signed.markdown', bytes: markdownAltBytes},
		{ext: 'txt', kind: 'text', filename: 'work-order.txt', expectedSigned: 'work-order-signed.txt', bytes: txtBytes},
		{ext: 'html', kind: 'html', filename: 'proposal.html', expectedSigned: 'proposal-signed.html', bytes: htmlBytes},
		{ext: 'htm', kind: 'html', filename: 'memo.htm', expectedSigned: 'memo-signed.htm', bytes: htmBytes},
		{ext: 'xhtml', kind: 'html', filename: 'deed.xhtml', expectedSigned: 'deed-signed.xhtml', bytes: xhtmlBytes},
		{ext: 'docx', kind: 'docx', filename: 'agreement.docx', expectedSigned: 'agreement-signed.docx', bytes: docxBytes},
		{ext: 'dotx', kind: 'dotx', filename: 'house-template.dotx', expectedSigned: 'house-template-signed.dotx', bytes: dotxBytes},
		{ext: 'textpack', kind: 'textpack', filename: 'inspection.textpack', expectedSigned: 'inspection-signed.textpack', bytes: textpackBytes},
		{ext: 'ora', kind: 'ora', filename: 'artwork.ora', expectedSigned: 'artwork-signed.ora', bytes: oraBytes},
	];
}

async function verifySignedBytesAgainstOriginal(fixture, signedBytes, expectedSha256, signedAt) {
	const orig = fixture.bytes;
	assert.ok(signedBytes instanceof Uint8Array && signedBytes.byteLength > orig.byteLength, `${fixture.filename}: signed bytes grew with signature`);

	if (fixture.kind === 'pdf') {
		assert.equal(Buffer.compare(Buffer.from(signedBytes.subarray(0, orig.byteLength)), Buffer.from(orig)), 0, 'PDF preserves original bytes verbatim as prefix');
		const info = await readPdfInfoFields(signedBytes);
		assert.equal(info.DocumentSHA256, expectedSha256);
		assert.equal(info.SigningDate, signedAt);
		return;
	}

	if (fixture.kind === 'markdown') {
		const hadBom = orig[0] === 0xef && orig[1] === 0xbb && orig[2] === 0xbf;
		if (hadBom) {
			assert.equal(signedBytes[0], 0xef);
			assert.equal(signedBytes[1], 0xbb);
			assert.equal(signedBytes[2], 0xbf);
		}
		const text = td.decode(hadBom ? signedBytes.subarray(3) : signedBytes);
		const boxes = findMarkdownSignatureBoxes(text);
		assert.ok(boxes.length >= 1 && boxes.some(b => b.box.signed && b.box.strokes.length === STROKES.length), 'Markdown carries signed Rapier SVG signature box');
		const origHead = td.decode(hadBom ? orig.subarray(3) : orig).split('\n')[0];
		assert.ok(text.includes(origHead), 'Markdown preserves original document heading');
		return;
	}

	if (fixture.kind === 'text') {
		assert.equal(Buffer.compare(Buffer.from(signedBytes.subarray(0, orig.byteLength)), Buffer.from(orig)), 0, 'Plain text preserves exact original bytes verbatim as prefix');
		const suffix = td.decode(signedBytes.subarray(orig.byteLength));
		const boxes = findMarkdownSignatureBoxes(suffix);
		assert.equal(boxes.length, 1, 'Plain text appends one rapier-signature block under the one rule');
		assert.equal(boxes[0].box.signed, true);
		assert.equal(boxes[0].box.strokes.length, STROKES.length);
		assert.ok(suffix.includes(expectedSha256));
		return;
	}

	if (fixture.kind === 'html') {
		const origStr = td.decode(orig);
		const signedStr = td.decode(signedBytes);
		const closeTag = /<\/body>/i.exec(origStr) || /<\/html>/i.exec(origStr);
		const splitAt = closeTag ? closeTag.index : origStr.length;
		const origPrefix = te.encode(origStr.slice(0, splitAt));
		const origSuffix = te.encode(origStr.slice(splitAt));
		assert.equal(Buffer.compare(Buffer.from(signedBytes.subarray(0, origPrefix.byteLength)), Buffer.from(origPrefix)), 0, 'HTML preserves original prefix bytes verbatim');
		assert.equal(Buffer.compare(Buffer.from(signedBytes.subarray(signedBytes.byteLength - origSuffix.byteLength)), Buffer.from(origSuffix)), 0, 'HTML preserves original closing suffix bytes verbatim');
		const svgMatch = /<svg\b[\s\S]*?<\/svg>/i.exec(signedStr);
		assert.ok(svgMatch, 'HTML embeds signed SVG figure');
		const parsedSvg = readSignatureSVG(svgMatch[0]);
		assert.ok(parsedSvg && parsedSvg.signed && parsedSvg.strokes.length === STROKES.length);
		return;
	}

	if (fixture.kind === 'docx' || fixture.kind === 'dotx') {
		const origArch = await openArchive(new Blob([orig]));
		const signedArch = await openArchive(new Blob([signedBytes]));
		try {
			for (const entry of origArch.entries) {
				if (entry.directory) continue;
				assert.equal(signedArch.has(entry.name), true, `Word preserves member ${entry.name}`);
				if (entry.name !== 'word/document.xml' && entry.name !== 'word/_rels/document.xml.rels' && entry.name !== '[Content_Types].xml') {
					const a = await origArch.read(entry.name);
					const b = await signedArch.read(entry.name);
					assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0, `Word member ${entry.name} is byte-identical`);
				}
			}
			const ctXml = td.decode(await signedArch.read('[Content_Types].xml'));
			if (fixture.kind === 'dotx') {
				assert.ok(ctXml.includes('wordprocessingml.template.main+xml'), '.dotx keeps template main content type');
			} else {
				assert.ok(ctXml.includes('wordprocessingml.document.main+xml'), '.docx keeps document main content type');
			}
			assert.equal(signedArch.has('word/media/rapier-signature-1.svg'), true);
			assert.equal(signedArch.has('word/media/rapier-signature-1.png'), true);
			const svg = readSignatureSVG(td.decode(await signedArch.read('word/media/rapier-signature-1.svg')));
			assert.ok(svg && svg.signed && svg.strokes.length === STROKES.length);
			await signedArch.verify();
		} finally {
			origArch.close();
			signedArch.close();
		}
		const reinspected = await inspectSignatureDocument({kind: fixture.kind, filename: fixture.expectedSigned, bytes: signedBytes});
		assert.ok(reinspected.boxes.some(b => Boolean(b.signedAt) && b.strokes.length === STROKES.length), 'inspectSignatureDocument recovers signed box from Word OOXML');
		const priorDomParser = globalThis.DOMParser;
		globalThis.DOMParser = WriterDOMParser;
		try {
			const embeddedImages = [];
			const reimported = await readDocx(new Blob([signedBytes]), {
				name: fixture.expectedSigned,
				embedImage: async img => {
					embeddedImages.push(img);
					return {reference: 'sig-' + embeddedImages.length, url: 'data:' + img.type + ';base64,' + Buffer.from(img.bytes).toString('base64')};
				},
			});
			assert.ok(reimported.html.includes('Consulting Agreement'), 'Rapier readDocx preserves original Word text');
			assert.ok(embeddedImages.some(img => img.type === 'image/svg+xml' && readSignatureSVG(td.decode(img.bytes))?.signed), 'Rapier readDocx imports embedded SVG signature');
		} finally {
			if (priorDomParser === undefined) delete globalThis.DOMParser;
			else globalThis.DOMParser = priorDomParser;
		}
		return;
	}

	if (fixture.kind === 'textpack') {
		const origBundle = await openTextBundle(new Blob([orig]));
		const signedBundle = await openTextBundle(new Blob([signedBytes]));
		try {
			for (const [relPath] of origBundle.assets.entries()) {
				const a = await origBundle.readAsset(relPath);
				const b = await signedBundle.readAsset(relPath);
				assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0, `TextPack original asset ${relPath} is byte-identical`);
			}
			const boxes = findMarkdownSignatureBoxes(signedBundle.markdown);
			assert.ok(boxes.length >= 1 && boxes.some(b => b.box.signed && b.box.strokes.length === STROKES.length));
			const hasSigAsset = [...signedBundle.assets.keys()].some(k => k.startsWith('assets/rapier-signature-') && k.endsWith('.svg'));
			assert.equal(hasSigAsset, true, 'TextPack carries assets/rapier-signature-*.svg');
			await signedBundle.verify();
		} finally {
			origBundle.close();
			signedBundle.close();
		}
		return;
	}

	if (fixture.kind === 'ora') {
		assert.equal(td.decode(signedBytes.subarray(38, 54)), 'image/openraster', 'ORA keeps uncompressed mimetype first');
		const origArch = await openArchive(new Blob([orig]));
		const signedArch = await openArchive(new Blob([signedBytes]));
		try {
			const origLayer = await origArch.read('data/layer0.png');
			const signedLayer = await signedArch.read('data/layer0.png');
			assert.equal(Buffer.compare(Buffer.from(origLayer), Buffer.from(signedLayer)), 0, 'ORA preserves original layer PNG byte-for-byte');
			assert.equal(signedArch.has('data/rapier-signature-1.png'), true);
			assert.equal(signedArch.has('data/rapier-signature-1.svg'), true);
			const svg = readSignatureSVG(td.decode(await signedArch.read('data/rapier-signature-1.svg')));
			assert.ok(svg && svg.signed && svg.strokes.length === STROKES.length);
			const origMerged = await decodePngRgba(await origArch.read('mergedimage.png'));
			const signedMerged = await decodePngRgba(await signedArch.read('mergedimage.png'));
			let changedPixels = 0;
			for (let i = 0; i < origMerged.rgba.length; i += 4) {
				if (origMerged.rgba[i] !== signedMerged.rgba[i] || origMerged.rgba[i + 1] !== signedMerged.rgba[i + 1] || origMerged.rgba[i + 2] !== signedMerged.rgba[i + 2]) {
					changedPixels++;
				}
			}
			assert.ok(changedPixels > 20, 'ORA mergedimage.png composites signature ink');
			await signedArch.verify();
		} finally {
			origArch.close();
			signedArch.close();
		}
		const picture = await readOpenRaster(new Blob([signedBytes]));
		assert.ok(picture && picture.bytes.byteLength > 0, 'Rapier readOpenRaster opens signed .ora cleanly');
	}
}

test('Witness matrix: every format Rapier opens travels as itself and returns signed in the same format across Apple, OneDrive, and Cloudflare (7-day TTL)', async () => {
	const fixtures = await buildAllFormatFixtures();
	assert.equal(fixtures.length, 11);
	for (const k of SIGNATURE_KINDS) {
		assert.ok(fixtures.some(f => f.kind === k), `fixture covers kind ${k}`);
	}

	let nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);
	const signedAt = '2026-12-18T12:30:00.000Z';

	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const appleDoorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const appleFetch = async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, 'https://rapier.website') : new URL(raw);
		if (url.origin === 'https://api.apple-cloudkit.com' || url.origin === 'https://cvws.icloud-content.com' || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
			return cloudkit.fetch(url.href, init);
		}
		if (url.origin === 'https://rapier.website' && url.pathname.startsWith('/signature/s/')) {
			return receiveSignatureLinks(new Request(url.href, init), appleDoorEnv, null);
		}
		throw new Error('Unexpected Apple fetch: ' + url.href);
	};
	const appleTarget = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_witness_apple'), userRecordName: '_witness_apple'};
	const appleLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 500});

	const onedrive = createOneDriveSigningFake();
	const msDoorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const msFetch = async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, 'https://rapier.website') : new URL(raw);
		if (url.origin === 'https://graph.microsoft.com' || url.origin === 'https://api.onedrive.com') {
			return onedrive.fetch(url.href, init);
		}
		if (url.origin === 'https://rapier.website' && url.pathname.startsWith('/signature/s/')) {
			return receiveSignatureLinks(new Request(url.href, init), msDoorEnv, null);
		}
		throw new Error('Unexpected Microsoft fetch: ' + url.href);
	};
	const msToken = onedrive.signIn('witness-ms');
	const msShare = onedrive.widen(msToken);
	const msLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 500});

	const cfOrigin = 'https://rapier-sync.witness.workers.dev';
	const cfHarness = await createSyncSqliteWorkerHarness({origin: cfOrigin});
	const cfFetch = (input, init = {}) => {
		const url = new URL(String(input), cfOrigin);
		const headers = new Headers(init.headers);
		if (!headers.has('Origin')) headers.set('Origin', 'https://rapier.website');
		return cfHarness.dispatch(url.href, {...init, headers});
	};
	const cfTarget = {endpoint: cfOrigin, accessToken: 'cf-oauth-token-123456'};
	const cfStorage = createMemoryStorage();

	for (const fixture of fixtures) {
		assert.equal(classifySignatureFormat(fixture.filename), fixture.kind);
		const expectedSha = await sha256Hex(fixture.bytes);
		const inspected = await inspectSignatureDocument({kind: fixture.kind, filename: fixture.filename, bytes: fixture.bytes});
		const boxId = inspected.boxes?.[0]?.id || 'sig-1';
		const sendBoxes = fixture.kind === 'pdf' || fixture.kind === 'ora'
			? [{id: boxId, label: 'Signer', pageIndex: 0, x: 36, y: 80, width: 150, height: 44}]
			: [{id: boxId, label: 'Signer', widthPct: 60, offsetPct: 0}];
		const sigBoxes = [{...sendBoxes[0], strokes: STROKES}];

		const appleSent = await sendAppleSigningLink({
			target: appleTarget,
			kind: fixture.kind,
			filename: fixture.filename,
			bytes: fixture.bytes,
			boxes: sendBoxes,
			doorOrigin: 'https://rapier.website',
			fetch: appleFetch,
			now: () => nowMs,
			rateLimiter: appleLimiter,
		});
		assert.equal(appleSent.expiresAt - nowMs, MAX_APPLE_TTL_SECONDS * 1000, 'Apple link lasts 7 days (604800s)');
		const appleFrag = await parseSignatureLinkFragment(appleSent.clientFragment);
		const appleDoc = await readAppleClientDocument({id: appleFrag.id, key: appleFrag.key, fetch: appleFetch, now: () => nowMs, rateLimiter: appleLimiter});
		assert.equal(appleDoc.kind, fixture.kind);
		assert.equal(appleDoc.filename, fixture.filename);
		assert.equal(appleDoc.documentSha256, expectedSha);
		assert.equal(Buffer.compare(Buffer.from(appleDoc.bytes), Buffer.from(fixture.bytes)), 0, `Apple payload is byte-identical original ${fixture.filename}`);
		await submitAppleClientSignature({id: appleFrag.id, key: appleFrag.key, boxes: sigBoxes, signedAt, documentSha256: appleDoc.documentSha256, doorOrigin: 'https://rapier.website', fetch: appleFetch});
		const appleStatus = await parseSignatureLinkFragment(appleSent.statusFragment);
		const applePicked = await checkAndPickupAppleSignature({
			target: appleTarget,
			id: appleStatus.id,
			key: appleStatus.key,
			senderToken: appleStatus.senderToken,
			filename: appleStatus.filename,
			doorOrigin: 'https://rapier.website',
			fetch: appleFetch,
			now: () => nowMs,
			rateLimiter: appleLimiter,
		});
		assert.equal(applePicked.status, 'Signed');
		assert.equal(applePicked.kind, fixture.kind);
		assert.equal(applePicked.filename, fixture.expectedSigned);
		await verifySignedBytesAgainstOriginal(fixture, applePicked.signedBytes, expectedSha, signedAt);
		assert.ok([...cloudkit.storeView('_witness_apple').values()].some(r => r.path === `${APPLE_PRIVATE_FOLDER}/${appleSent.id}/${fixture.expectedSigned}`));

		const msSent = await sendMicrosoftSigningLink({
			target: {accessToken: msToken},
			shareToken: msShare,
			kind: fixture.kind,
			filename: fixture.filename,
			bytes: fixture.bytes,
			boxes: sendBoxes,
			doorOrigin: 'https://rapier.website',
			fetch: msFetch,
			now: () => nowMs,
			wait: async () => {},
			rateLimiter: msLimiter,
		});
		assert.equal(msSent.expiresAt - nowMs, MAX_MICROSOFT_TTL_SECONDS * 1000, 'OneDrive link lasts 7 days (604800s)');
		const msFrag = await parseSignatureLinkFragment(msSent.clientFragment);
		const msDoc = await readMicrosoftClientDocument({id: msFrag.id, key: msFrag.key, share: msFrag.share, expiresAt: msFrag.expiresAt, fetch: msFetch, now: () => nowMs});
		assert.equal(msDoc.kind, fixture.kind);
		assert.equal(msDoc.filename, fixture.filename);
		assert.equal(msDoc.documentSha256, expectedSha);
		assert.equal(Buffer.compare(Buffer.from(msDoc.bytes), Buffer.from(fixture.bytes)), 0, `OneDrive payload is byte-identical original ${fixture.filename}`);
		await submitMicrosoftClientSignature({id: msFrag.id, key: msFrag.key, boxes: sigBoxes, signedAt, documentSha256: msDoc.documentSha256, doorOrigin: 'https://rapier.website', fetch: msFetch});
		const msStatus = await parseSignatureLinkFragment(msSent.statusFragment);
		const msPicked = await checkAndPickupMicrosoftSignature({
			target: {accessToken: msToken},
			id: msStatus.id,
			key: msStatus.key,
			senderToken: msStatus.senderToken,
			filename: msStatus.filename,
			doorOrigin: 'https://rapier.website',
			fetch: msFetch,
			now: () => nowMs,
			wait: async () => {},
		});
		assert.equal(msPicked.status, 'Signed');
		assert.equal(msPicked.kind, fixture.kind);
		assert.equal(msPicked.filename, fixture.expectedSigned);
		await verifySignedBytesAgainstOriginal(fixture, msPicked.signedBytes, expectedSha, signedAt);
		assert.ok(onedrive.files(msToken).includes(`${MICROSOFT_SIGNING_FOLDER}/${msSent.id}/${fixture.expectedSigned}`));

		const cfLinks = await makePathwayTwoLinks({workerOrigin: cfOrigin, filename: fixture.filename});
		const cfEnc = await encryptPathwayTwoDocument({
			key: cfLinks.key,
			id: cfLinks.id,
			kind: fixture.kind,
			filename: fixture.filename,
			bytes: fixture.bytes,
			boxes: sendBoxes,
			documentSha256: expectedSha,
		});
		const cfMeta = toBase64Url(te.encode(JSON.stringify({senderHash: cfLinks.senderHash, ttlSeconds: SIGNATURE_EXPIRY_SECONDS.week})));
		const cfPutRes = await cfFetch(`${cfOrigin}/signature/s/${cfLinks.id}`, {
			method: 'PUT',
			headers: {Authorization: 'Bearer cf-oauth-token-123456', 'Content-Type': 'application/octet-stream', 'X-Rapier-Meta': cfMeta},
			body: cfEnc,
		});
		assert.equal(cfPutRes.status, 201);
		const cfPutJson = await cfPutRes.json();
		assert.ok(Math.abs((cfPutJson.expiresAt - Date.now()) - 604800 * 1000) < 30000, 'Cloudflare link lasts 7 days (604800s)');
		await recordCloudflareSentLink({
			target: cfTarget,
			id: cfLinks.id,
			key: cfLinks.key,
			senderToken: cfLinks.senderToken,
			workerOrigin: cfOrigin,
			kind: fixture.kind,
			filename: fixture.filename,
			expiresAt: cfPutJson.expiresAt,
			fetch: cfFetch,
			storage: cfStorage,
		});
		const cfClientFrag = await parseSignatureLinkFragment(cfLinks.clientFragment);
		const cfGetRes = await cfFetch(`${cfOrigin}/signature/s/${cfClientFrag.id}`);
		assert.equal(cfGetRes.status, 200);
		const cfDoc = await decryptPathwayTwoDocument({
			key: cfClientFrag.key,
			id: cfClientFrag.id,
			encryptedBytes: new Uint8Array(await cfGetRes.arrayBuffer()),
		});
		assert.equal(cfDoc.kind, fixture.kind);
		assert.equal(cfDoc.filename, fixture.filename);
		assert.equal(cfDoc.documentSha256, expectedSha);
		assert.equal(Buffer.compare(Buffer.from(cfDoc.bytes), Buffer.from(fixture.bytes)), 0, `Cloudflare payload is byte-identical original ${fixture.filename}`);
		const cfBuilt = await buildSignedDocument({
			kind: cfDoc.kind,
			filename: cfDoc.filename,
			originalBytes: cfDoc.bytes,
			metaBoxes: cfDoc.boxes,
			sigBoxes,
			signedAt,
			documentSha256: cfDoc.documentSha256,
		});
		const cfSignedEnc = await encryptPathwayTwoSignedCopy({
			key: cfClientFrag.key,
			id: cfClientFrag.id,
			kind: cfBuilt.kind,
			filename: cfBuilt.filename,
			signedAt,
			documentSha256: cfDoc.documentSha256,
			boxes: sigBoxes,
			signedBytes: cfBuilt.bytes,
		});
		const cfSignRes = await cfFetch(`${cfOrigin}/signature/s/${cfClientFrag.id}`, {
			method: 'PUT',
			headers: {'Content-Type': 'application/octet-stream'},
			body: cfSignedEnc,
		});
		assert.equal(cfSignRes.status, 200);
		await syncCloudflareSignedCopies({target: cfTarget, fetch: cfFetch, storage: cfStorage});
		const cfSaved = await readCloudflareSignedCopy({target: cfTarget, id: cfLinks.id, fetch: cfFetch, storage: cfStorage});
		assert.ok(cfSaved);
		assert.equal(cfSaved.kind, fixture.kind);
		assert.equal(cfSaved.filename, fixture.expectedSigned);
		await verifySignedBytesAgainstOriginal(fixture, cfSaved.signedBytes, expectedSha, signedAt);
	}
});

test('Browser UI witness: sender picks non-PDF/non-Markdown files (.docx, .dotx, .html, .txt, .textpack, .ora), signer views, places box, signs, and sender downloads same-format signed file', {timeout: 90_000}, async t => {
	const fixtures = await buildAllFormatFixtures();
	const uiFixtures = fixtures.filter(f => ['docx', 'dotx', 'html', 'txt', 'textpack', 'ora'].includes(f.ext));
	const db = createFakeD1();
	const doorEnv = {SIGNATURE_DB: db};
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const target = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_ui_sender'), userRecordName: '_ui_sender'};

	const pageHtml = (isSender, seq) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="rapier-document"${isSender ? ' data-view="signature"' : ''}></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
const origAnchorClick = HTMLAnchorElement.prototype.click;
HTMLAnchorElement.prototype.click = function() { if (this.hasAttribute('download')) return; return origAnchorClick.apply(this, arguments); };
const origFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
	const url = typeof input === 'string' ? input : (input && input.url) || String(input);
	if (url.startsWith('https://api.apple-cloudkit.com/') || url.startsWith('https://cvws.icloud-content.com/') || url.includes('-contentws.icloud.com/')) {
		let bodyB64 = '';
		if (init && init.body != null) {
			const bytes = typeof init.body === 'string'
				? new TextEncoder().encode(init.body)
				: (init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body.buffer || init.body));
			let bin = '';
			for (let i = 0; i < bytes.length; i += 16384) bin += String.fromCharCode(...bytes.subarray(i, i + 16384));
			bodyB64 = btoa(bin);
		}
		const headers = {};
		if (init && init.headers) {
			for (const [k, v] of new Headers(init.headers).entries()) headers[k] = v;
		}
		const proxyRes = await origFetch('/__ck-proxy', {
			method: 'POST',
			headers: {'content-type': 'application/json'},
			body: JSON.stringify({url, method: (init && init.method) || 'GET', headers, bodyB64}),
		});
		const out = await proxyRes.json();
		const raw = Uint8Array.from(atob(out.bodyB64 || ''), c => c.charCodeAt(0));
		return new Response(raw, {status: out.status, headers: out.headers || {}});
	}
	return origFetch(input, init);
};
${isSender ? 'globalThis.__rapierSignatureICloudTarget = ' + JSON.stringify(target) + ';' : ''}
var _rapierSignaturePart = null, _rapierNotesSyncUi = null;
function _rapierPartAvailable() { return true; }
function _rapierPartWait() { return Promise.resolve(true); }
function _rapierPartReady() { return Promise.resolve(true); }
function showToast() {}
function _rapierErrorWords(e, f) { return (e && e.message) || f || 'Error'; }
var rapier = {document: {filename: 'welcome.md', text: ''}};
function _rapierSourceText() { return rapier.document.text; }
</script>
<script type="module">
import '/agent/markdown-server.mjs';
import * as rt from '/signature/runtime.mjs';
globalThis.RapierSignatureRuntime = rt;
for (const src of ['/signature/door.js', '/signature/view.js']) {
	await new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
}
globalThis.__SEQ__ = ${Number(seq) || 0};
globalThis.__READY__ = true;
</script></body></html>`;

	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.1');
		if (u.pathname === '/signature') {
			res.writeHead(200, {'content-type': MIME['.html']});
			return res.end(pageHtml(u.searchParams.get('sender') === '1', u.searchParams.get('n') || '0'));
		}
		if (u.pathname.startsWith('/signature/s/')) {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const bodyBuf = Buffer.concat(chunks);
			const doorReq = new Request(`https://rapier.website${u.pathname}`, {
				method: req.method,
				headers: req.headers,
				...(bodyBuf.length ? {body: bodyBuf} : {}),
			});
			const doorRes = await receiveSignatureLinks(doorReq, doorEnv, null);
			const buf = Buffer.from(await doorRes.arrayBuffer());
			res.writeHead(doorRes.status, {'content-type': doorRes.headers.get('content-type') || 'application/json'});
			return res.end(buf);
		}
		if (u.pathname === '/__ck-proxy') {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			const body = payload.bodyB64 ? Uint8Array.from(Buffer.from(payload.bodyB64, 'base64')) : undefined;
			const ckRes = await cloudkit.fetch(payload.url, {method: payload.method, headers: payload.headers, body});
			const resBytes = Buffer.from(await ckRes.arrayBuffer());
			const headers = {};
			for (const [k, v] of ckRes.headers.entries()) headers[k] = v;
			res.writeHead(200, {'content-type': 'application/json'});
			return res.end(JSON.stringify({status: ckRes.status, headers, bodyB64: resBytes.toString('base64')}));
		}
		const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
		const full = join(ROOT, rel);
		if (!full.startsWith(ROOT) || !existsSync(full) || !statSync(full).isFile()) {
			res.writeHead(404);
			return res.end('Not found');
		}
		res.writeHead(200, {'content-type': MIME[extname(full)] || 'application/octet-stream'});
		res.end(await readFile(full));
	});

	await new Promise(r => server.listen(0, '127.0.0.1', r));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const profile = await mkdtemp(join(tmpdir(), 'rapier-sign-any-'));
	const browser = await launch(profile);
	const senderPage = await openPage(browser, null, null);
	const signerPage = await openPage(browser, null, null);
	let navSeq = 0;
	const navTo = async (pg, pathAndQuery, hash = '') => {
		const seq = ++navSeq;
		const sep = pathAndQuery.includes('?') ? '&' : '?';
		const url = `${origin}${pathAndQuery}${sep}n=${seq}${hash}`;
		await pg.send('Page.navigate', {url});
		await pg.waitFor(`globalThis.__READY__ === true && globalThis.__SEQ__ === ${seq}`, {timeout: 20_000});
	};
	try {
		for (const fx of uiFixtures) {
			const b64 = Buffer.from(fx.bytes).toString('base64');
			const expectedSha = await sha256Hex(fx.bytes);

			let clientHash = '', statusHash = '';
			await navTo(senderPage, '/signature?sender=1');
			try {
				await senderPage.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 15_000});
			} catch (err) {
				throw new Error(`sender ready failed (${fx.filename}): ${err.message}; console=${JSON.stringify(senderPage.console)}; exc=${JSON.stringify(senderPage.exceptions)}`);
			}

			await senderPage.evalFn(async ({b64Data, fname}) => {
				document.querySelector('[data-action="send-for-signing"]').click();
				await new Promise(r => setTimeout(r, 40));
				const bytes = Uint8Array.from(atob(b64Data), c => c.charCodeAt(0));
				const dt = new DataTransfer();
				dt.items.add(new File([bytes], fname));
				const inp = document.querySelector('[data-action="pathway-two"] input[type="file"]');
				inp.files = dt.files;
				inp.dispatchEvent(new Event('change', {bubbles: true}));
			}, {b64Data: b64, fname: fx.filename});

			await senderPage.waitFor('Boolean(document.querySelector(".rapier-signature-p2-dock")) && !document.querySelector(".rapier-signature-p2-dock").hidden && Boolean(document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls")) && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls").hidden', {timeout: 15_000});
			const stageMode = await senderPage.evalFn(() => ({mode: _rapierSignaturePart.mode(), docKind: _rapierSignaturePart.docKind(), boxes: _rapierSignaturePart.boxes().length}));
			assert.equal(stageMode.docKind, fx.kind);
			assert.equal(stageMode.mode, fx.kind === 'ora' ? 'ora' : 'document');
			assert.ok(stageMode.boxes >= 1);

			await senderPage.evalFn(() => document.querySelector('[data-action="make-pathway-two-link"]').click());
			await senderPage.waitFor("Boolean(document.querySelector('[data-role=signing-link-url]')?.textContent?.includes('#p2='))", {timeout: 15_000});
			const urls = await senderPage.evalFn(() => ({
				client: document.querySelector('[data-role=signing-link-url]').textContent.trim(),
				status: document.querySelector('[data-role=status-link-url]').textContent.trim(),
			}));
			clientHash = new URL(urls.client).hash;
			statusHash = new URL(urls.status).hash;

			await navTo(signerPage, '/signature', clientHash);
			await signerPage.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.flow() === "client-link" && _rapierSignaturePart?.boxes()?.length >= 1', {timeout: 15_000});

			const signerInspect = await signerPage.evalFn(async () => {
				const targetEl = document.querySelector('.rapier-signature-doc') || document.querySelector('.rapier-signature-page');
				const r = targetEl.getBoundingClientRect();
				targetEl.dispatchEvent(new MouseEvent('dblclick', {bubbles: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5}));
				await new Promise(res => setTimeout(res, 40));
				if (_rapierSignaturePart.isPadOpen()) _rapierSignaturePart.closePad();
				for (const b of _rapierSignaturePart.boxes()) {
					_rapierSignaturePart.openPad(b.id);
					await new Promise(res => setTimeout(res, 30));
					const pad = document.querySelector('.rapier-signature-sheet-pad');
					const pr = pad.getBoundingClientRect();
					const fire = (type, x, y) => pad.dispatchEvent(new PointerEvent(type, {
						bubbles: true, pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: type === 'pointerup' ? 0 : 1,
						clientX: pr.left + x, clientY: pr.top + y,
					}));
					fire('pointerdown', 36, 92);
					fire('pointermove', 94, 42);
					fire('pointermove', 148, 96);
					fire('pointermove', 214, 58);
					fire('pointerup', 214, 58);
					_rapierSignaturePart.placePad();
				}
				const boxCount = _rapierSignaturePart.boxes().length;
				await _rapierSignaturePart.done();
				return {boxCount, state: document.querySelector('.rapier-signature-status-state')?.textContent};
			});
			assert.ok(signerInspect.boxCount >= 2, `${fx.filename}: signer placed an extra box via dblclick and signed all boxes`);
			assert.equal(signerInspect.state, 'Signed');

			await navTo(senderPage, '/signature?sender=1', statusHash);
			await senderPage.waitFor('globalThis.__READY__ === true && !document.querySelector("[data-action=status-download]")?.hidden', {timeout: 15_000});

			const downloaded = await senderPage.evalFn(async () => {
				let got = null;
				window.addEventListener('rapier:signature-pdf-saved', e => {
					let bin = '';
					for (let i = 0; i < e.detail.bytes.length; i += 16384) bin += String.fromCharCode(...e.detail.bytes.subarray(i, i + 16384));
					got = {name: e.detail.name, b64: btoa(bin)};
				}, {once: true});
				document.querySelector('[data-action="status-download"]').click();
				const deadline = Date.now() + 5000;
				while (!got && Date.now() < deadline) await new Promise(r => setTimeout(r, 20));
				return got;
			});
			assert.ok(downloaded);
			assert.equal(downloaded.name, fx.expectedSigned);
			const signedBytes = new Uint8Array(Buffer.from(downloaded.b64, 'base64'));
			assert.ok(signedBytes.byteLength > fx.bytes.byteLength);
			if (fx.kind === 'text' || fx.kind === 'pdf') {
				assert.equal(Buffer.compare(Buffer.from(signedBytes.subarray(0, fx.bytes.byteLength)), Buffer.from(fx.bytes)), 0);
			}
			void expectedSha;
		}
	} finally {
		await senderPage.close().catch(() => {});
		await signerPage.close().catch(() => {});
		browser.proc.kill('SIGKILL');
		server.closeAllConnections?.();
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
