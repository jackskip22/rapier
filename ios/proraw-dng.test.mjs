// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import * as nodeBuffer from 'node:buffer';
import * as nodeCrypto from 'node:crypto';
import * as nodeFs from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, cpSync } from 'node:fs';
import { createServer } from 'node:http';
import * as nodeOs from 'node:os';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import * as nodeUrl from 'node:url';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeWorker from 'node:worker_threads';
import { deflateSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

import {
	DNG_LIMITS,
	DNG_TAGS,
	MAX_IFD_COUNT,
	MAX_IFD_ENTRY_COUNT,
	buildSyntheticProRAWDNG,
	canConvertAsProRAWDNG,
	convertProRAWDNGToJXL,
	decodeLosslessJPEG,
	decodeProRAWDNG,
	encodeLosslessJPEG,
	inspectDNG,
	isAppleProRAWDNG,
	parseDNG,
	serializeDNG,
	verifyLosslessArchiveMetadata,
} from './dng-proraw.mjs';
import { stageJpegxlApp } from './stage-jxl.mjs';
import { stagePlace } from './stage-place.mjs';
import { cleanDng, loadPlace } from './JPEGXL/EngineWeb/encoder.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
const vendorJxlDir = resolve(here, '..', 'images', 'vendor', 'rapier-jxl');
const hasCompleteVendorJxl =
	existsSync(join(vendorJxlDir, 'PIN.json')) &&
	['max', 'jpeg', 'decode', 'verify', 'metadata', 'animation', 'hdr'].every((m) =>
		existsSync(join(vendorJxlDir, `${m}.mjs`)),
	);
const pkgTgz =
	(process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ)) ||
	[
		join(packetRoot, 'context', 'jxl9', 'jpegxl-9.0.0-candidate.tgz'),
		join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
		join(packetRoot, 'context', 'package', 'jpegxl-9.0.0.tgz'),
	].find((p) => existsSync(p)) ||
	null;
const hasJxlPackage = hasCompleteVendorJxl || Boolean(pkgTgz && existsSync(pkgTgz)) || Boolean(process.env.JXL_PACKAGE);
const fixturesDir = process.env.JXL_FIXTURES ? resolve(process.env.JXL_FIXTURES) : join(packetRoot, 'context', 'fixtures');

if (typeof process.getBuiltinModule !== 'function') {
	const builtins = {
		fs: nodeFs, 'node:fs': nodeFs,
		path: nodePath, 'node:path': nodePath,
		url: nodeUrl, 'node:url': nodeUrl,
		buffer: nodeBuffer, 'node:buffer': nodeBuffer,
		worker_threads: nodeWorker, 'node:worker_threads': nodeWorker,
		os: nodeOs, 'node:os': nodeOs,
		crypto: nodeCrypto, 'node:crypto': nodeCrypto,
	};
	process.getBuiltinModule = (id) => builtins[id];
}
if (!globalThis.Deno) {
	globalThis.Deno = { version: { deno: '2.0.0' } };
}

let sharedStageDir = null;
let sharedBridge = null;
let maxMod = null;
let decodeMod = null;

async function ensureWorkerBridge() {
	if (sharedBridge) return sharedBridge;

	sharedStageDir = mkdtempSync(join(tmpdir(), 'ios-jpegxl-proraw-test-'));
	const fakeRepo = join(sharedStageDir, 'repo');
	const fakeIos = join(fakeRepo, 'ios-jpegxl');
	cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });

	await stageJpegxlApp({
		repoDir: fakeRepo,
		iosDir: fakeIos,
		packageTgz: process.env.JXL_PACKAGE_TGZ ? pkgTgz : pkgTgz,
		fixturesDir: existsSync(fixturesDir) ? fixturesDir : null,
		skipNodeVectors: true,
	});

	const engineWebDir = join(fakeIos, 'JPEGXL', 'EngineWeb');
	maxMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'max.mjs')).href);
	decodeMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'decode.mjs')).href);
	const jpegMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'jpeg.mjs')).href);
	jpegModRef = jpegMod;
	maxMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);

	const inputs = new Map();
	const outputs = new Map();
	const pending = new Map();

	const origFetch = globalThis.fetch;
	globalThis.fetch = async (urlStr, init = {}) => {
		const u = String(urlStr);
		if (u.startsWith('./in/')) {
			const key = u.slice(5);
			const buf = inputs.get(key);
			if (!buf) return { ok: false, status: 404 };
			return {
				ok: true,
				status: 200,
				async arrayBuffer() {
					return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
				},
			};
		}
		if (u.startsWith('./out/')) {
			const key = u.slice(6);
			const body = init.body;
			const copy = new Uint8Array(body.byteLength);
			copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
			outputs.set(key, copy);
			return { ok: true, status: 204 };
		}
		return origFetch(urlStr, init);
	};

	globalThis.postMessage = (msg) => {
		if (!msg || !msg.id) return;
		const waiter = pending.get(msg.id);
		if (!waiter) return;
		if (msg.type === 'done') {
			pending.delete(msg.id);
			waiter.resolve(msg.meta || {});
		} else if (msg.type === 'error') {
			pending.delete(msg.id);
			waiter.reject(Object.assign(new Error(msg.message || 'Worker error'), { code: msg.code }));
		}
	};

	await import(pathToFileURL(join(engineWebDir, 'encoder.mjs')).href);

	let jobSeq = 0;
	sharedBridge = {
		engineWebDir,
		async encodeRawTile(packedSamples, pixelSpec, options = {}) {
			const id = `tile-enc-${++jobSeq}`;
			inputs.set(id, packedSamples);
			try {
				const meta = await new Promise((resolveJob, rejectJob) => {
					pending.set(id, { resolve: resolveJob, reject: rejectJob });
					globalThis.onmessage({
						data: {
							id,
							op: 'encodeRawTile',
							mime: 'application/x-dng-raw-samples',
							pixelSpec,
							options: { ...options, webgpu: false },
						},
					});
				});
				const bytes = outputs.get(`${id}/result`);
				outputs.delete(`${id}/result`);
				return { bytes, meta };
			} finally {
				inputs.delete(id);
			}
		},
		async decodeRawTile(jxlBytes, options = {}) {
			const id = `tile-dec-${++jobSeq}`;
			inputs.set(id, jxlBytes);
			try {
				await new Promise((resolveJob, rejectJob) => {
					pending.set(id, { resolve: resolveJob, reject: rejectJob });
					globalThis.onmessage({
						data: {
							id,
							op: 'decodeRawTile',
							mime: 'image/jxl',
							options,
						},
					});
				});
				const bytes = outputs.get(`${id}/result`);
				outputs.delete(`${id}/result`);
				return bytes;
			} finally {
				inputs.delete(id);
			}
		},
	};
	return sharedBridge;
}

let jpegModRef = null;
async function decodeFixtureRGB8(filePath, mime, region = undefined) {
	const raw = new Uint8Array(readFileSync(filePath));
	let jxlBytes;
	if (mime === 'image/jpeg') {
		const rec = await jpegModRef.recompress(raw, { effort: 1, gainMap: false });
		jxlBytes = rec.bytes;
	} else {
		const jxl = await maxMod.encode(new Blob([raw], { type: mime }), { fidelity: 'exact', effort: 1, webgpu: false });
		jxlBytes = jxl.bytes;
	}
	const dec = await decodeMod.decode(jxlBytes, { format: 'uint8', ...(region ? { region } : {}) });
	const pixels = dec.width * dec.height;
	const comp = dec.data.length / pixels;
	const rgb = new Uint8Array(pixels * 3);
	for (let i = 0; i < pixels; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = dec.data[i * comp + (comp < 3 ? 0 : c)];
	return { data: rgb, width: dec.width, height: dec.height, raw };
}

test.after(() => {
	if (sharedStageDir) {
		rmSync(sharedStageDir, { recursive: true, force: true });
	}
});

test('ITU-T T.81 SOF3 Lossless JPEG unpacks predictors 1..7, restart intervals, and SSSS=16 bit-for-bit', () => {
	const w = 48;
	const h = 32;
	const src16 = new Uint16Array(w * h * 3);
	for (let i = 0; i < src16.length; i++) {
		src16[i] = ((i * 97) ^ (i >>> 3)) & 0x0fff;
	}
	const srcBytes = new Uint8Array(src16.buffer);

	for (let predictor = 1; predictor <= 7; predictor++) {
		const restartInterval = predictor % 2 === 0 ? 24 : 0;
		const sof3 = encodeLosslessJPEG(srcBytes, {
			width: w,
			height: h,
			components: 3,
			precision: 12,
			predictor,
			restartInterval,
		});
		const dec = decodeLosslessJPEG(sof3, w * h * 3);
		assert.equal(dec.width, w);
		assert.equal(dec.height, h);
		assert.equal(dec.components, 3);
		assert.equal(dec.precision, 12);
		assert.equal(dec.predictor, predictor);
		assert.equal(Buffer.compare(Buffer.from(dec.sampleBytes), Buffer.from(srcBytes)), 0);
	}

	const jump16 = new Uint16Array(16 * 16);
	for (let i = 0; i < jump16.length; i++) jump16[i] = i % 2 === 0 ? 0 : 32768;
	const jumpBytes = new Uint8Array(jump16.buffer);
	const enc16 = encodeLosslessJPEG(jumpBytes, { width: 16, height: 16, components: 1, precision: 16, predictor: 1 });
	const dec16 = decodeLosslessJPEG(enc16, 16 * 16);
	assert.equal(Buffer.compare(Buffer.from(dec16.sampleBytes), Buffer.from(jumpBytes)), 0);
});

test('Remove location takes the place out of a ProRAW, its previews too, and nothing else', async () => {
	stagePlace();
	await loadPlace();
	const width = 96, height = 64;
	const rgb8 = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 7) & 255);
	const photo = readFileSync(join(here, 'JPEGXL', 'DemoLibrary', 'IMG_4623.JPG'));
	const places = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:source="By me" exif:GPSLatitude="31,57.05S"/></rdf:RDF></x:xmpmeta>';
	const segment = Buffer.from(`\xff\xe1\0\0http://ns.adobe.com/xap/1.0/\0${places}`, 'latin1');
	segment.writeUInt16BE(segment.length - 2, 2);
	const parsed = parseDNG(buildSyntheticProRAWDNG({ rgb8, width, height, tileWidth: 48, tileHeight: 32, previewJPEG: new Uint8Array(Buffer.concat([photo.subarray(0, 2), segment, photo.subarray(2)])) }).dngBytes);
	const xmp = new TextEncoder().encode(places);
	parsed.topIFDs[0].setTag({ code: DNG_TAGS.XMP, type: 1, count: xmp.length, valueBytes: xmp });
	const placed = serializeDNG(parsed);
	const cleaned = placed.slice();
	assert.equal(cleanDng(cleaned), true);
	assert.equal(cleaned.length, placed.length);
	const text = Buffer.from(cleaned).toString('latin1');
	assert.doesNotMatch(text, /GPSLatitude/);
	assert.equal(text.match(/dc:source="By me"/g).length, 2, 'the tag and the preview keep the rest of their XMP');

	const [before, after] = [placed, cleaned].map(parseDNG);
	assert.ok(before.topIFDs[0].gpsIFD);
	assert.equal(after.topIFDs[0].gpsIFD, null);
	assert.equal(inspectDNG(cleaned).hasGPS, false);
	assert.deepEqual(after.rawIFD.imageChunks, before.rawIFD.imageChunks, 'every raw value');
	const others = (dng) => {
		const [ifd0] = dng.topIFDs;
		return [ifd0, ifd0.exifIFD, ...ifd0.subIFDChains.flat()].map((node) => node.tags.filter(({ code }) => code !== DNG_TAGS.XMP && code !== DNG_TAGS.GPSInfo));
	};
	assert.deepEqual(others(after), others(before));
	assert.equal(cleanDng(cleaned), false, 'nothing is left to take out');
	const written = parseDNG(serializeDNG(after));
	assert.equal(written.topIFDs[0].getTag(DNG_TAGS.GPSInfo), null);
});

test('ProRAW DNG 1.7 writer compresses kodim03 & kodim23 & phone01-pixel9 ProRAW fixtures smaller and decodes bit-for-bit', async (t) => {
	if (!hasJxlPackage || !existsSync(fixturesDir)) return t.skip('no rapier-jxl package or fixtures: set JXL_PACKAGE_TGZ and JXL_FIXTURES');
	const bridge = await ensureWorkerBridge();

	const cases = [];
	if (existsSync(join(fixturesDir, 'kodim03.png'))) {
		const k03 = await decodeFixtureRGB8(join(fixturesDir, 'kodim03.png'), 'image/png');
		cases.push({ name: 'kodim03-proraw.DNG', source: 'kodim03.png', rgb8: k03.data, width: k03.width, height: k03.height, tileW: 384, tileH: 256, exactEffort: 4 });
	}
	if (existsSync(join(fixturesDir, 'kodim23.png'))) {
		const k23 = await decodeFixtureRGB8(join(fixturesDir, 'kodim23.png'), 'image/png');
		cases.push({ name: 'kodim23-proraw.DNG', source: 'kodim23.png', rgb8: k23.data, width: k23.width, height: k23.height, tileW: 384, tileH: 256, exactEffort: 4 });
	}
	const cropW = 768;
	const cropH = 512;
	if (existsSync(join(fixturesDir, 'phone01-pixel9.jpg'))) {
		const phoneCrop = await decodeFixtureRGB8(join(fixturesDir, 'phone01-pixel9.jpg'), 'image/jpeg', {
			x: 1152,
			y: 1784,
			width: cropW,
			height: cropH,
		});
		cases.push({ name: 'IMG_4632.DNG', source: 'phone01-pixel9.jpg', rgb8: phoneCrop.data, width: cropW, height: cropH, tileW: 256, tileH: 256, exactEffort: 4 });
	} else if (existsSync(join(fixturesDir, 'camera-iphone16.jpg'))) {
		const iphoneCrop = await decodeFixtureRGB8(join(fixturesDir, 'camera-iphone16.jpg'), 'image/jpeg', {
			x: 1128,
			y: 1760,
			width: cropW,
			height: cropH,
		});
		cases.push({ name: 'IMG_4632.DNG', source: 'camera-iphone16.jpg', rgb8: iphoneCrop.data, width: cropW, height: cropH, tileW: 256, tileH: 256, exactEffort: 4 });
	}
	if (cases.length === 0) {
		return t.skip('no ProRAW photographic fixtures found in JXL_FIXTURES');
	}
	t.diagnostic(`${cases.length} ProRAW fixture cases ran: ${cases.map((c) => `${c.name} (${c.source})`).join(', ')}`);

	for (const tc of cases) {
		const { dngBytes: origDNG, activeBytes: expectedRaw } = buildSyntheticProRAWDNG({
			rgb8: tc.rgb8,
			width: tc.width,
			height: tc.height,
			tileWidth: tc.tileW,
			tileHeight: tc.tileH,
			predictor: 7,
		});

		const beforeInfo = inspectDNG(origDNG);
		assert.deepEqual(beforeInfo.dngVersion, [1, 6, 0, 0]);
		assert.equal(beforeInfo.compression, 7);
		assert.equal(beforeInfo.photometricInterpretation, 34892);
		assert.equal(beforeInfo.bitsPerSample, 12);
		assert.equal(beforeInfo.samplesPerPixel, 3);

		const beforeDecoded = await decodeProRAWDNG(origDNG, bridge);
		assert.equal(Buffer.compare(Buffer.from(beforeDecoded.sampleBytes), Buffer.from(expectedRaw)), 0);

		const lossless = await convertProRAWDNGToJXL(origDNG, { fidelity: 'exact', effort: tc.exactEffort }, bridge);
		assert.ok(
			lossless.bytes.byteLength < origDNG.byteLength,
			`${tc.name}: lossless DNG 1.7 (${lossless.bytes.byteLength}) must be smaller than SOF3 ProRAW (${origDNG.byteLength})`,
		);

		const afterInfo = lossless.inspection;
		assert.deepEqual(afterInfo.dngVersion, [1, 7, 0, 0]);
		assert.deepEqual(afterInfo.dngBackwardVersion, [1, 7, 0, 0]);
		assert.equal(afterInfo.compression, 52546);
		assert.equal(afterInfo.jxlDistance, 0);
		assert.equal(afterInfo.jxlEffort, tc.exactEffort);
		assert.equal(afterInfo.ifds.length, beforeInfo.ifds.length);

		const afterDecoded = await decodeProRAWDNG(lossless.bytes, bridge);
		assert.equal(
			Buffer.compare(Buffer.from(afterDecoded.sampleBytes), Buffer.from(beforeDecoded.sampleBytes)),
			0,
			`${tc.name}: decoded DNG 1.7 raw pixels must match original ProRAW bit-for-bit`,
		);
		assert.equal(
			Buffer.compare(Buffer.from(afterDecoded.computedNewRawImageDigest), Buffer.from(beforeDecoded.computedNewRawImageDigest)),
			0,
		);
		assert.equal(
			Buffer.compare(Buffer.from(afterDecoded.computedRawImageDigest), Buffer.from(beforeDecoded.computedRawImageDigest)),
			0,
		);

		const allowedIFD0 = new Set([
			DNG_TAGS.StripOffsets,
			DNG_TAGS.SubIFDs,
			DNG_TAGS.ExifOffset,
			DNG_TAGS.GPSInfo,
			DNG_TAGS.DNGVersion,
			DNG_TAGS.DNGBackwardVersion,
		]);
		const allowedRaw = new Set([
			DNG_TAGS.Compression,
			DNG_TAGS.TileOffsets,
			DNG_TAGS.TileByteCounts,
			DNG_TAGS.JXLDistance,
			DNG_TAGS.JXLEffort,
		]);
		const allowedMask = new Set([DNG_TAGS.StripOffsets]);

		for (let i = 0; i < beforeInfo.ifds.length; i++) {
			const origIFD = beforeInfo.ifds[i];
			const newIFD = afterInfo.ifds[i];
			assert.equal(newIFD.path, origIFD.path);

			for (let k = 1; k < newIFD.tags.length; k++) {
				assert.ok(newIFD.tags[k - 1].code < newIFD.tags[k].code, `${newIFD.path} tags must be strictly ascending`);
			}

			const allowed = origIFD.path === 'IFD0'
				? allowedIFD0
				: (origIFD.path === beforeInfo.rawIFDPath ? allowedRaw : allowedMask);

			for (const origTag of origIFD.tags) {
				if (allowed.has(origTag.code)) continue;
				const match = newIFD.tags.find((t) => t.code === origTag.code);
				assert.ok(match, `Missing tag ${origTag.code} (${origTag.name}) in ${newIFD.path}`);
				assert.equal(match.type, origTag.type);
				assert.equal(match.count, origTag.count);
				assert.equal(
					Buffer.compare(Buffer.from(match.valueBytes), Buffer.from(origTag.valueBytes)),
					0,
					`Tag ${origTag.code} (${origTag.name}) value bytes changed in ${newIFD.path}`,
				);
			}
		}

		const asked90 = await convertProRAWDNGToJXL(origDNG, { quality: 90, effort: tc.exactEffort }, bridge);
		assert.equal(asked90.inspection.jxlDistance, 0);
		assert.equal(Buffer.compare(Buffer.from(asked90.bytes), Buffer.from(lossless.bytes)), 0);
		if (process.env.DUMP_PRORAW_METRICS === '1') {
			console.error('PRORAW_METRIC', JSON.stringify({
				name: tc.name,
				width: tc.width,
				height: tc.height,
				tileW: tc.tileW,
				tileH: tc.tileH,
				tiles: afterInfo.tileCount,
				origBytes: origDNG.byteLength,
				losslessBytes: lossless.bytes.byteLength,
				losslessEffort: tc.exactEffort,
				newRawImageDigestHex: Buffer.from(afterDecoded.computedNewRawImageDigest).toString('hex'),
				rawImageDigestHex: Buffer.from(afterDecoded.computedRawImageDigest).toString('hex'),
			}));
			if (tc.name === 'IMG_4632.DNG') {
				const fmtVal = (ifd, tag) => {
					const dv = new DataView(tag.valueBytes.buffer, tag.valueBytes.byteOffset, tag.valueBytes.byteLength);
					if (tag.type === 2) return JSON.stringify(new TextDecoder().decode(tag.valueBytes).replace(/\0+$/, ''));
					if (tag.code === DNG_TAGS.DNGVersion || tag.code === DNG_TAGS.DNGBackwardVersion || tag.code === 0) {
						return Array.from(tag.valueBytes).join('.');
					}
					if (tag.code === DNG_TAGS.RawImageDigest || tag.code === DNG_TAGS.NewRawImageDigest) {
						return Buffer.from(tag.valueBytes).toString('hex');
					}
					if (tag.valueBytes.byteLength > 32) return `<${tag.valueBytes.byteLength} bytes sha256=${nodeCrypto.createHash('sha256').update(tag.valueBytes).digest('hex').slice(0, 12)}>`;
					if (tag.type === 3) {
						const arr = [];
						for (let i = 0; i < tag.count; i++) arr.push(dv.getUint16(i * 2, true));
						return arr.join(', ');
					}
					if (tag.type === 4 || tag.type === 13) {
						const arr = [];
						for (let i = 0; i < tag.count; i++) arr.push(dv.getUint32(i * 4, true));
						return arr.join(', ');
					}
					if (tag.type === 11) return dv.getFloat32(0, true).toFixed(4);
					if (tag.type === 5) {
						const arr = [];
						for (let i = 0; i < tag.count; i++) arr.push(`${dv.getUint32(i * 8, true)}/${dv.getUint32(i * 8 + 4, true)}`);
						return arr.join(', ');
					}
					if (tag.type === 10) {
						const arr = [];
						for (let i = 0; i < tag.count; i++) arr.push(`${dv.getInt32(i * 8, true)}/${dv.getInt32(i * 8 + 4, true)}`);
						return arr.join(', ');
					}
					return `0x${Buffer.from(tag.valueBytes).toString('hex')}`;
				};
				const rows = [];
				for (let i = 0; i < beforeInfo.ifds.length; i++) {
					const bIFD = beforeInfo.ifds[i];
					const aIFD = afterInfo.ifds[i];
					const allCodes = Array.from(new Set([...bIFD.tags.map((t) => t.code), ...aIFD.tags.map((t) => t.code)])).sort((a, b) => a - b);
					for (const code of allCodes) {
						const bt = bIFD.tags.find((t) => t.code === code);
						const at = aIFD.tags.find((t) => t.code === code);
						rows.push({
							ifd: bIFD.path,
							code,
							name: (bt || at).name,
							type: (bt || at).type,
							count: (at || bt).count,
							before: bt ? fmtVal(bIFD, bt) : '—',
							after: at ? fmtVal(aIFD, at) : '—',
							identical: Boolean(bt && at && bt.type === at.type && bt.count === at.count && Buffer.compare(Buffer.from(bt.valueBytes), Buffer.from(at.valueBytes)) === 0),
						});
					}
				}
				console.error('TAG_TABLE_JSON', JSON.stringify(rows));
			}
		}
	}
});

const PRORAW_SHA256 = 'e91e77a4533ed7cce551d83330676ea5c47dd5e55fb38adda7819366afdbdfc2';
function adobeReader(read16) {
	return {
		async decodeRawTile(chunk, { expectedChannels }) {
			const { data, width, height, comps } = await read16(chunk);
			const out = new Uint16Array(width * height * expectedChannels);
			for (let i = 0; i < width * height; i++) for (let c = 0; c < expectedChannels; c++) out[i * expectedChannels + c] = data[i * comps + c];
			return new Uint8Array(out.buffer);
		},
	};
}
const packageReader = adobeReader(async (chunk) => {
	const d = await decodeMod.decode(chunk, { format: 'uint16', colorSpace: 'original', applyOrientation: false });
	return { data: d.data, width: d.width, height: d.height, comps: d.data.length / (d.width * d.height) };
});
const djxlReader = adobeReader(async (chunk) => {
	const dir = mkdtempSync(join(tmpdir(), 'ios-jpegxl-djxl-'));
	try {
		nodeFs.writeFileSync(join(dir, 't.jxl'), chunk);
		execFileSync(process.env.JXL_DJXL, [join(dir, 't.jxl'), join(dir, 't.pnm'), '--bits_per_sample=16'], { stdio: 'ignore' });
		const pnm = readFileSync(join(dir, 't.pnm'));
		const head = pnm.toString('latin1', 0, 64).match(/^P([56])\s+(\d+)\s+(\d+)\s+(\d+)\s/);
		assert.ok(head && head[4] === '65535', 'djxl wrote a 16-bit PNM');
		const comps = head[1] === '6' ? 3 : 1;
		const width = Number(head[2]), height = Number(head[3]);
		const body = pnm.subarray(head[0].length);
		const data = new Uint16Array(width * height * comps);
		for (let i = 0; i < data.length; i++) data[i] = body.readUInt16BE(i * 2);
		return { data, width, height, comps };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('every JPEG XL tile reads back as Adobe DNG SDK reads it: the raw values, not 16 times them', async (t) => {
	if (!hasJxlPackage) return t.skip('no rapier-jxl package: vendor 9.0.0 or set JXL_PACKAGE_TGZ');
	const bridge = await ensureWorkerBridge();
	const width = 512, height = 256;
	const rgb8 = new Uint8Array(width * height * 3);
	for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
		const o = (y * width + x) * 3;
		rgb8[o] = x >> 1; rgb8[o + 1] = y; rgb8[o + 2] = (x + y) & 255;
	}
	const sources = [{ name: 'synthetic 12-bit ProRAW', dng: buildSyntheticProRAWDNG({ rgb8, width, height, tileWidth: 256, tileHeight: 256, predictor: 7 }).dngBytes }];
	if (process.env.DNG_PRORAW) {
		const real = new Uint8Array(readFileSync(process.env.DNG_PRORAW));
		assert.equal(nodeCrypto.createHash('sha256').update(real).digest('hex'), PRORAW_SHA256, 'DNG_PRORAW is not the pinned iPhone 12 Pro ProRAW');
		sources.push({ name: 'iPhone 12 Pro ProRAW IMG_1361.DNG', dng: real });
	}
	const readers = [['libjxl (rapier-jxl decode)', packageReader]];
	if (process.env.JXL_DJXL) readers.push(['djxl', djxlReader]);
	for (const { name, dng } of sources) {
		const raw = (await decodeProRAWDNG(dng, bridge)).sampleBytes;
		const made = await convertProRAWDNGToJXL(dng, { fidelity: 'exact', effort: 3 }, bridge);
		for (const [readerName, reader] of readers) {
			const read = (await decodeProRAWDNG(made.bytes, reader)).sampleBytes;
			const a = new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
			const b = new Uint16Array(read.buffer, read.byteOffset, read.byteLength / 2);
			const firstDiff = a.findIndex((v, i) => v !== b[i]);
			assert.equal(firstDiff, -1, `${name}, read by ${readerName}: sample ${firstDiff} is ${b[firstDiff]}, the raw value is ${a[firstDiff]}`);
			t.diagnostic(`${name}: ${a.length} samples read by ${readerName} equal the raw values`);
		}
		const back = (await decodeProRAWDNG(made.bytes, bridge)).sampleBytes;
		assert.equal(Buffer.compare(Buffer.from(back), Buffer.from(raw)), 0, `${name}: the app reads its own file back exactly`);
	}
});

test('supports big-endian MM, strip layout, Deflate Predictor=2, 16-bit uint, float16, and non-multiple edge tiles', async (t) => {
	if (!hasJxlPackage) return t.skip('no rapier-jxl package: vendor 9.0.0 or set JXL_PACKAGE_TGZ');
	const bridge = await ensureWorkerBridge();

	const w = 100;
	const h = 70;
	const px16 = new Uint16Array(w * h * 3);
	for (let i = 0; i < px16.length; i++) px16[i] = (i * 257 + 13) & 0xffff;
	const activeLE = new Uint8Array(px16.buffer);

	const deltaBE = new Uint8Array(px16.byteLength);
	const rowSamples = w * 3;
	for (let y = 0; y < h; y++) {
		for (let s = 0; s < rowSamples; s++) {
			const idx = y * rowSamples + s;
			const prev = s >= 3 ? px16[idx - 3] : 0;
			const d = (px16[idx] - prev) & 0xffff;
			deltaBE[idx * 2] = (d >>> 8) & 0xff;
			deltaBE[idx * 2 + 1] = d & 0xff;
		}
	}
	const deflatedStrip = new Uint8Array(deflateSync(deltaBE));

	const makeShortBE = (code, vals) => {
		const b = new Uint8Array(vals.length * 2);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint16(i * 2, v, false));
		return { code, type: 3, count: vals.length, valueBytes: b };
	};
	const makeLongBE = (code, vals) => {
		const b = new Uint8Array(vals.length * 4);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint32(i * 4, v, false));
		return { code, type: 4, count: vals.length, valueBytes: b };
	};

	const mmNode = {
		path: 'IFD0',
		tags: [
			makeLongBE(DNG_TAGS.NewSubfileType, [0]),
			makeLongBE(DNG_TAGS.ImageWidth, [w]),
			makeLongBE(DNG_TAGS.ImageLength, [h]),
			makeShortBE(DNG_TAGS.BitsPerSample, [16, 16, 16]),
			makeShortBE(DNG_TAGS.Compression, [8]),
			makeShortBE(DNG_TAGS.PhotometricInterpretation, [34892]),
			makeShortBE(DNG_TAGS.SamplesPerPixel, [3]),
			makeLongBE(DNG_TAGS.RowsPerStrip, [h]),
			makeShortBE(DNG_TAGS.PlanarConfiguration, [1]),
			makeShortBE(DNG_TAGS.Predictor, [2]),
			makeShortBE(DNG_TAGS.SampleFormat, [1, 1, 1]),
			{ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) },
			{ code: DNG_TAGS.DNGBackwardVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 4, 0, 0) },
		],
		subIFDChains: [],
		exifIFD: null,
		gpsIFD: null,
		interopIFD: null,
		chunkKind: 'strips',
		imageChunks: [deflatedStrip],
		jpegInterchangeChunk: null,
		getTag(c) { return this.tags.find((t) => t.code === c) || null; },
		setTag(rec) {
			const ix = this.tags.findIndex((t) => t.code === rec.code);
			if (ix >= 0) this.tags[ix] = rec;
			else this.tags.push(rec);
			this.tags.sort((a, b) => a.code - b.code);
		},
		removeTag(c) { this.tags = this.tags.filter((t) => t.code !== c); },
	};
	const mmDNG = serializeDNG({ isLittleEndian: false, topIFDs: [mmNode], rawIFD: mmNode });
	const mmConverted = await convertProRAWDNGToJXL(mmDNG, { fidelity: 'exact', effort: 7 }, bridge);
	assert.equal(mmConverted.inspection.isLittleEndian, false);
	assert.equal(mmConverted.inspection.isTiled, false);
	assert.equal(mmConverted.inspection.compression, 52546);
	assert.equal(mmConverted.inspection.ifds[0].tags.find((t) => t.code === DNG_TAGS.Predictor), undefined);
	const mmDecoded = await decodeProRAWDNG(mmConverted.bytes, bridge);
	assert.equal(Buffer.compare(Buffer.from(mmDecoded.sampleBytes), Buffer.from(activeLE)), 0);

	const fw = 90;
	const fh = 70;
	const tw = 64;
	const th = 64;
	const f16Active = new Uint16Array(fw * fh * 3);
	for (let i = 0; i < f16Active.length; i++) {
		const exp = 10 + (i % 6);
		const mant = (i * 23) & 0x03ff;
		f16Active[i] = (exp << 10) | mant;
	}
	const f16Tiles = [];
	for (let ty = 0; ty < 2; ty++) {
		for (let tx = 0; tx < 2; tx++) {
			const tBuf = new Uint16Array(tw * th * 3);
			for (let r = 0; r < th; r++) {
				const sy = Math.min(fh - 1, ty * th + r);
				for (let c = 0; c < tw; c++) {
					const sx = Math.min(fw - 1, tx * tw + c);
					for (let k = 0; k < 3; k++) tBuf[(r * tw + c) * 3 + k] = f16Active[(sy * fw + sx) * 3 + k];
				}
			}
			f16Tiles.push(new Uint8Array(tBuf.buffer));
		}
	}
	const makeShortLE = (code, vals) => {
		const b = new Uint8Array(vals.length * 2);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint16(i * 2, v, true));
		return { code, type: 3, count: vals.length, valueBytes: b };
	};
	const makeLongLE = (code, vals) => {
		const b = new Uint8Array(vals.length * 4);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint32(i * 4, v, true));
		return { code, type: 4, count: vals.length, valueBytes: b };
	};
	const f16Node = {
		path: 'IFD0',
		tags: [
			makeLongLE(DNG_TAGS.NewSubfileType, [0]),
			makeLongLE(DNG_TAGS.ImageWidth, [fw]),
			makeLongLE(DNG_TAGS.ImageLength, [fh]),
			makeShortLE(DNG_TAGS.BitsPerSample, [16, 16, 16]),
			makeShortLE(DNG_TAGS.Compression, [1]),
			makeShortLE(DNG_TAGS.PhotometricInterpretation, [34892]),
			makeShortLE(DNG_TAGS.SamplesPerPixel, [3]),
			makeShortLE(DNG_TAGS.PlanarConfiguration, [1]),
			makeLongLE(DNG_TAGS.TileWidth, [tw]),
			makeLongLE(DNG_TAGS.TileLength, [th]),
			makeShortLE(DNG_TAGS.SampleFormat, [3, 3, 3]),
			{ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) },
			{ code: DNG_TAGS.DNGBackwardVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 4, 0, 0) },
		],
		subIFDChains: [],
		exifIFD: null,
		gpsIFD: null,
		interopIFD: null,
		chunkKind: 'tiles',
		imageChunks: f16Tiles,
		jpegInterchangeChunk: null,
		getTag(c) { return this.tags.find((t) => t.code === c) || null; },
		setTag(rec) {
			const ix = this.tags.findIndex((t) => t.code === rec.code);
			if (ix >= 0) this.tags[ix] = rec;
			else this.tags.push(rec);
			this.tags.sort((a, b) => a.code - b.code);
		},
		removeTag(c) { this.tags = this.tags.filter((t) => t.code !== c); },
	};
	const f16DNG = serializeDNG({ isLittleEndian: true, topIFDs: [f16Node], rawIFD: f16Node });
	const f16Converted = await convertProRAWDNGToJXL(f16DNG, { fidelity: 'exact', effort: 5 }, bridge);
	const f16Decoded = await decodeProRAWDNG(f16Converted.bytes, bridge);
	assert.equal(Buffer.compare(Buffer.from(f16Decoded.sampleBytes), Buffer.from(new Uint8Array(f16Active.buffer))), 0);
});

test('executes EngineWeb/page.mjs + encoder.mjs in a dedicated Worker thread over 127.0.0.1 HTTP loopback', async (t) => {
	if (!hasJxlPackage) return t.skip('no rapier-jxl package: vendor 9.0.0 or set JXL_PACKAGE_TGZ');
	const bridge = await ensureWorkerBridge();

	const tileW = 64;
	const tileH = 48;
	const src16 = new Uint16Array(tileW * tileH * 3);
	for (let i = 0; i < src16.length; i++) src16[i] = (i * 37 + 11) & 0x0fff;
	const rawIn = Buffer.from(src16.buffer);

	let encodedTile = null;
	let decodedTile = null;

	const server = createServer((req, res) => {
		const url = req.url || '/';
		if (req.method === 'POST' && url === '/out/loop-enc/result') {
			const chunks = [];
			req.on('data', (c) => chunks.push(c));
			req.on('end', () => { encodedTile = Buffer.concat(chunks); res.writeHead(204); res.end(); });
			return;
		}
		if (req.method === 'POST' && url === '/out/loop-dec/result') {
			const chunks = [];
			req.on('data', (c) => chunks.push(c));
			req.on('end', () => { decodedTile = Buffer.concat(chunks); res.writeHead(204); res.end(); });
			return;
		}
		if (url === '/in/loop-enc') {
			res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
			res.end(rawIn);
			return;
		}
		if (url === '/in/loop-dec') {
			res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
			res.end(encodedTile);
			return;
		}
		res.writeHead(404);
		res.end();
	});

	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const port = server.address().port;
	const baseHttp = `http://127.0.0.1:${port}/`;
	const encoderFileUrl = pathToFileURL(join(bridge.engineWebDir, 'encoder.mjs')).href;
	const pageFileUrl = pathToFileURL(join(bridge.engineWebDir, 'page.mjs')).href;

	const workerBootSrc = `
const { parentPort } = require('node:worker_threads');
if (typeof process.getBuiltinModule !== 'function') {
  const b = {
    fs: require('node:fs'), 'node:fs': require('node:fs'),
    path: require('node:path'), 'node:path': require('node:path'),
    url: require('node:url'), 'node:url': require('node:url'),
    buffer: require('node:buffer'), 'node:buffer': require('node:buffer'),
    worker_threads: require('node:worker_threads'), 'node:worker_threads': require('node:worker_threads'),
    os: require('node:os'), 'node:os': require('node:os'),
    crypto: require('node:crypto'), 'node:crypto': require('node:crypto'),
  };
  process.getBuiltinModule = (id) => b[id];
}
if (!globalThis.Deno) globalThis.Deno = { version: { deno: '2.0.0' } };
const origFetch = globalThis.fetch;
globalThis.fetch = (u, init) => origFetch(new URL(String(u), ${JSON.stringify(baseHttp)}), init);
globalThis.postMessage = (msg) => parentPort.postMessage(msg);
const readyMod = import(${JSON.stringify(encoderFileUrl)});
parentPort.on('message', async (data) => { await readyMod; globalThis.onmessage?.({ data }); });
`;

	const savedWorker = globalThis.Worker;
	const savedLocation = globalThis.location;
	const savedWebkit = globalThis.webkit;
	const savedRapier = globalThis.rapierJXL;

	const msgs = [];
	let notify = null;
	const waitMsg = (pred) => new Promise((res, rej) => {
		const hit = msgs.find(pred);
		if (hit) return res(hit);
		notify = (m) => {
			if (m.type === 'error') rej(new Error(`${m.code}: ${m.message}`));
			else if (pred(m)) res(m);
		};
	});

	let activeNodeWorker = null;
	class WebWorkerShim {
		constructor() {
			this._nw = new nodeWorker.Worker(workerBootSrc, { eval: true });
			activeNodeWorker = this._nw;
			this._nw.on('message', (data) => this.onmessage?.({ data }));
			this._nw.on('error', (err) => this.onerror?.({ message: err.message, preventDefault() {} }));
		}
		postMessage(msg) { this._nw.postMessage(msg); }
		terminate() { return this._nw.terminate(); }
	}

	try {
		globalThis.location = { href: `${baseHttp}encoder.html` };
		globalThis.Worker = WebWorkerShim;
		globalThis.webkit = {
			messageHandlers: {
				rapierJXL: {
					postMessage(jsonStr) {
						const parsed = JSON.parse(jsonStr);
						msgs.push(parsed);
						notify?.(parsed);
					},
				},
			},
		};

		await import(`${pageFileUrl}?t=${Date.now()}`);
		await waitMsg((m) => m.type === 'ready');

		globalThis.rapierJXL.run({
			id: 'loop-enc',
			op: 'encodeRawTile',
			pixelSpec: { width: tileW, height: tileH, channels: 3, bitDepth: 12, sampleFormat: 'uint' },
			options: { fidelity: 'exact', effort: 5, webgpu: false },
		});
		const encDone = await waitMsg((m) => m.id === 'loop-enc' && m.type === 'done');
		assert.equal(encDone.meta.distance, 0);

		globalThis.rapierJXL.run({
			id: 'loop-dec',
			op: 'decodeRawTile',
			options: { expectedWidth: tileW, expectedHeight: tileH, expectedChannels: 3, bitDepth: 12, sampleFormat: 'uint' },
		});
		await waitMsg((m) => m.id === 'loop-dec' && m.type === 'done');

		assert.ok(encodedTile && encodedTile.length > 2);
		assert.equal(encodedTile[0], 0xff);
		assert.equal(encodedTile[1], 0x0a);
		assert.ok(decodedTile);
		assert.equal(Buffer.compare(decodedTile, rawIn), 0, 'Worker loopback round-trip must match raw 12-bit samples bit-for-bit');
	} finally {
		if (activeNodeWorker) await activeNodeWorker.terminate();
		globalThis.Worker = savedWorker;
		globalThis.location = savedLocation;
		globalThis.webkit = savedWebkit;
		globalThis.rapierJXL = savedRapier;
		server.close();
	}
});

function tiffWithIFDChain(count) {
	const size = 8 + count * 18;
	const out = new Uint8Array(size);
	const dv = new DataView(out.buffer);
	out.set([0x49, 0x49, 0x2a, 0x00]);
	dv.setUint32(4, 8, true);
	for (let i = 0; i < count; i++) {
		const at = 8 + i * 18;
		dv.setUint16(at, 1, true);
		dv.setUint16(at + 2, 254, true);
		dv.setUint16(at + 4, 4, true);
		dv.setUint32(at + 6, 1, true);
		dv.setUint32(at + 10, 0, true);
		dv.setUint32(at + 14, i + 1 < count ? 8 + (i + 1) * 18 : 0, true);
	}
	return out;
}

function tiffWithTileCount(tiles) {
	const table = 8 + 2 + 2 * 12 + 4;
	const out = new Uint8Array(table + tiles * 4);
	const dv = new DataView(out.buffer);
	out.set([0x49, 0x49, 0x2a, 0x00]);
	dv.setUint32(4, 8, true);
	dv.setUint16(8, 2, true);
	[324, 325].forEach((code, i) => {
		const at = 10 + i * 12;
		dv.setUint16(at, code, true);
		dv.setUint16(at + 2, 4, true);
		dv.setUint32(at + 4, tiles, true);
		dv.setUint32(at + 8, table, true);
	});
	return out;
}

test('a DNG with more IFDs, tiles, or SubIFDs than the bounds allow is refused before anything is copied', () => {
	assert.throws(() => parseDNG(tiffWithIFDChain(DNG_LIMITS.maxIFDCount + 1)), { code: 'JXL_INPUT', message: /maximum IFD count/ });
	assert.throws(() => parseDNG(tiffWithIFDChain(DNG_LIMITS.maxIFDCount)), { message: /Missing DNGVersion/ });
	assert.throws(() => parseDNG(tiffWithTileCount(DNG_LIMITS.maxChunksPerIFD + 1)), { code: 'JXL_INPUT', message: /exceeds maximum/ });
});

test('enforces IFD, entry, and chunk bounds and rejects truncated uncompressed and SOF3 chunks', async () => {
	const makeShortLE = (code, vals) => {
		const b = new Uint8Array(vals.length * 2);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint16(i * 2, v, true));
		return { code, type: 3, count: vals.length, valueBytes: b };
	};
	const makeLongLE = (code, vals) => {
		const b = new Uint8Array(vals.length * 4);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint32(i * 4, v, true));
		return { code, type: 4, count: vals.length, valueBytes: b };
	};
	const makeNode = (path, tags, chunk) => ({
		path,
		tags,
		subIFDChains: [],
		exifIFD: null,
		gpsIFD: null,
		interopIFD: null,
		chunkKind: 'strips',
		imageChunks: [chunk],
		jpegInterchangeChunk: null,
		getTag(c) { return this.tags.find((t) => t.code === c) || null; },
		setTag(rec) {
			const ix = this.tags.findIndex((t) => t.code === rec.code);
			if (ix >= 0) this.tags[ix] = rec;
			else this.tags.push(rec);
			this.tags.sort((a, b) => a.code - b.code);
		},
		removeTag(c) { this.tags = this.tags.filter((t) => t.code !== c); },
	});

	const topIFDs = [];
	const strip = new Uint8Array(24);
	for (let i = 0; i <= MAX_IFD_COUNT; i++) {
		const tags = [
			makeLongLE(DNG_TAGS.NewSubfileType, [i === 0 ? 0 : 1]),
			makeLongLE(DNG_TAGS.ImageWidth, [2]),
			makeLongLE(DNG_TAGS.ImageLength, [2]),
			makeShortLE(DNG_TAGS.BitsPerSample, [16, 16, 16]),
			makeShortLE(DNG_TAGS.Compression, [1]),
			makeShortLE(DNG_TAGS.PhotometricInterpretation, [34892]),
			makeShortLE(DNG_TAGS.SamplesPerPixel, [3]),
			makeLongLE(DNG_TAGS.RowsPerStrip, [2]),
		];
		if (i === 0) {
			tags.push({ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) });
		}
		topIFDs.push(makeNode(`IFD${i}`, tags, strip));
	}
	const oversizedChain = serializeDNG({ isLittleEndian: true, topIFDs, rawIFD: topIFDs[0] });
	assert.throws(() => inspectDNG(oversizedChain), (err) => err.code === 'JXL_INPUT');
	assert.equal(isAppleProRAWDNG(oversizedChain), false);

	const badEntryCount = MAX_IFD_ENTRY_COUNT + 1;
	const hugeDir = new Uint8Array(8 + 2 + badEntryCount * 12 + 4);
	hugeDir.set([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]);
	new DataView(hugeDir.buffer).setUint16(8, badEntryCount, true);
	assert.throws(() => inspectDNG(hugeDir), (err) => err.code === 'JXL_INPUT');

	const validOne = serializeDNG({
		isLittleEndian: true,
		topIFDs: [
			makeNode('IFD0', [
				makeLongLE(DNG_TAGS.NewSubfileType, [0]),
				makeLongLE(DNG_TAGS.ImageWidth, [2]),
				makeLongLE(DNG_TAGS.ImageLength, [2]),
				makeShortLE(DNG_TAGS.BitsPerSample, [16, 16, 16]),
				makeShortLE(DNG_TAGS.Compression, [1]),
				makeShortLE(DNG_TAGS.PhotometricInterpretation, [34892]),
				makeShortLE(DNG_TAGS.SamplesPerPixel, [3]),
				makeLongLE(DNG_TAGS.RowsPerStrip, [2]),
				{ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) },
			], strip),
		],
		rawIFD: null,
	});
	const cutExtent = validOne.subarray(0, validOne.byteLength - 6);
	assert.throws(() => inspectDNG(cutExtent), (err) => err.code === 'JXL_INPUT');

	const shortPayloadNode = makeNode('IFD0', [
		makeLongLE(DNG_TAGS.NewSubfileType, [0]),
		makeLongLE(DNG_TAGS.ImageWidth, [2]),
		makeLongLE(DNG_TAGS.ImageLength, [2]),
		makeShortLE(DNG_TAGS.BitsPerSample, [16, 16, 16]),
		makeShortLE(DNG_TAGS.Compression, [1]),
		makeShortLE(DNG_TAGS.PhotometricInterpretation, [34892]),
		makeShortLE(DNG_TAGS.SamplesPerPixel, [3]),
		makeLongLE(DNG_TAGS.RowsPerStrip, [2]),
		{ code: DNG_TAGS.DNGVersion, type: 1, count: 4, valueBytes: Uint8Array.of(1, 6, 0, 0) },
	], new Uint8Array(4));
	const shortPayloadDNG = serializeDNG({ isLittleEndian: true, topIFDs: [shortPayloadNode], rawIFD: shortPayloadNode });
	await assert.rejects(() => decodeProRAWDNG(shortPayloadDNG, { decodeRawTile: async () => new Uint8Array() }), (err) => err.code === 'JXL_INPUT');

	const raw16 = new Uint16Array(32 * 24 * 3);
	for (let i = 0; i < raw16.length; i++) raw16[i] = ((i * 73 + 19) ^ (i >>> 2)) & 0x0fff;
	const sof3 = encodeLosslessJPEG(new Uint8Array(raw16.buffer), { width: 32, height: 24, components: 3, precision: 12, predictor: 7 });
	const cutSOF3 = sof3.subarray(0, Math.max(48, sof3.byteLength >>> 1));
	assert.throws(() => decodeLosslessJPEG(cutSOF3, 32 * 24 * 3), (err) => err.code === 'JXL_DECODE');
});

test('gates ProRAW scope on Apple LinearRaw DNGs and verifies lossless archive canonical metadata', async (t) => {
	const w = 64;
	const h = 48;
	const rgb8 = new Uint8Array(w * h * 3);
	for (let i = 0; i < rgb8.length; i++) rgb8[i] = (i * 29 + 7) & 0xff;
	const { dngBytes: appleDNG } = buildSyntheticProRAWDNG({ rgb8, width: w, height: h, tileWidth: 32, tileHeight: 24 });
	assert.equal(isAppleProRAWDNG(appleDNG), true);
	assert.equal(canConvertAsProRAWDNG(appleDNG, true), true);
	assert.equal(canConvertAsProRAWDNG(appleDNG, false), false);

	const nonAppleParsed = parseDNG(appleDNG);
	const ascii = (code, str) => {
		const b = new TextEncoder().encode(str + '\0');
		return { code, type: 2, count: b.length, valueBytes: b };
	};
	nonAppleParsed.topIFDs[0].setTag(ascii(DNG_TAGS.Make, 'Canon'));
	nonAppleParsed.topIFDs[0].setTag(ascii(DNG_TAGS.Model, 'Canon EOS R5'));
	nonAppleParsed.topIFDs[0].setTag(ascii(DNG_TAGS.UniqueCameraModel, 'Canon EOS R5'));
	const canonDNG = serializeDNG(nonAppleParsed);
	assert.equal(isAppleProRAWDNG(canonDNG), false);
	assert.equal(canConvertAsProRAWDNG(canonDNG, true), false);

	const bayerParsed = parseDNG(appleDNG);
	const makeShortLE = (code, vals) => {
		const b = new Uint8Array(vals.length * 2);
		const dv = new DataView(b.buffer);
		vals.forEach((v, i) => dv.setUint16(i * 2, v, true));
		return { code, type: 3, count: vals.length, valueBytes: b };
	};
	bayerParsed.rawIFD.setTag(makeShortLE(DNG_TAGS.PhotometricInterpretation, [32803]));
	bayerParsed.rawIFD.setTag(makeShortLE(DNG_TAGS.SamplesPerPixel, [1]));
	bayerParsed.rawIFD.setTag(makeShortLE(DNG_TAGS.BitsPerSample, [12]));
	bayerParsed.rawIFD.setTag(makeShortLE(DNG_TAGS.SampleFormat, [1]));
	const bayerDNG = serializeDNG(bayerParsed);
	assert.equal(isAppleProRAWDNG(bayerDNG), false);
	assert.equal(canConvertAsProRAWDNG(bayerDNG, true), false);

	if (!hasJxlPackage) return t.skip('no rapier-jxl package');
	const bridge = await ensureWorkerBridge();
	const lossless = await convertProRAWDNGToJXL(appleDNG, { fidelity: 'exact', effort: 4 }, bridge);
	assert.equal(verifyLosslessArchiveMetadata(appleDNG, lossless.bytes), true);

	const tamperedTagParsed = parseDNG(lossless.bytes);
	tamperedTagParsed.topIFDs[0].setTag(ascii(DNG_TAGS.Model, 'iPhone 15 Pro'));
	const tamperedTagDNG = serializeDNG(tamperedTagParsed);
	assert.throws(() => verifyLosslessArchiveMetadata(appleDNG, tamperedTagDNG), (err) => err.code === 'JXL_VERIFICATION');

	const droppedGPSParsed = parseDNG(lossless.bytes);
	droppedGPSParsed.topIFDs[0].gpsIFD = null;
	droppedGPSParsed.topIFDs[0].removeTag(DNG_TAGS.GPSInfo);
	const droppedGPSDNG = serializeDNG(droppedGPSParsed);
	assert.throws(() => verifyLosslessArchiveMetadata(appleDNG, droppedGPSDNG), (err) => err.code === 'JXL_VERIFICATION');

	const tamperedMaskParsed = parseDNG(lossless.bytes);
	const maskNode = tamperedMaskParsed.topIFDs[0].subIFDChains[1][0];
	maskNode.imageChunks[0] = Uint8Array.from(maskNode.imageChunks[0]);
	maskNode.imageChunks[0][maskNode.imageChunks[0].length - 1] ^= 0xff;
	const tamperedMaskDNG = serializeDNG(tamperedMaskParsed);
	assert.throws(() => verifyLosslessArchiveMetadata(appleDNG, tamperedMaskDNG), (err) => err.code === 'JXL_VERIFICATION');

	const asked90 = await convertProRAWDNGToJXL(appleDNG, { quality: 90, effort: 4 }, bridge);
	assert.equal(verifyLosslessArchiveMetadata(appleDNG, asked90.bytes), true);
});
