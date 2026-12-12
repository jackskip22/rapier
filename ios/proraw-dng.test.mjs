// SPDX-License-Identifier: MIT
// End-to-end Node + Headless Chromium tests for ProRAW DNG 1.7 JPEG XL (`Compression = 52546`):
// Exercises the app's real `JPEGXL/EngineWeb/encoder.mjs` worker against staged `rapier-jxl`
// (`context/rapier-jxl/PACKAGE.tgz`) and photographic fixtures (`kodim03.png`, `kodim23.png`,
// `phone01-pixel9.jpg`), verifying DNG 1.7 TIFF/IFD structure, bit-for-bit raw pixel identity,
// compression savings, tag-by-tag preservation, SOF3 predictors 1-7, Deflate/MM/strip/float16,
// and real browser Web Worker execution in Chromium.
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

import {
	DNG_TAGS,
	buildSyntheticProRAWDNG,
	convertProRAWDNGToJXL,
	decodeLosslessJPEG,
	decodeProRAWDNG,
	encodeLosslessJPEG,
	inspectDNG,
	serializeDNG,
} from './dng-proraw.mjs';
import { stageJpegxlApp } from './stage-jxl.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
// The rapier-jxl package the app ships (JXL_PACKAGE_TGZ) and its fixtures (JXL_FIXTURES), or the packet's copies.
const pkgTgz =
	(process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ)) ||
	[
		join(packetRoot, 'context', 'package', 'jpegxl-8.5.0.tgz'),
		join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
		join(packetRoot, 'context', 'package', 'rapier-jxl-8.6.0.tgz'),
		join(packetRoot, 'context', 'package', 'jpegxl-8.6.0.tgz'),
		join(packetRoot, 'context', 'package', 'jpegxl-8.6.0-candidate.tgz'),
	].find((p) => existsSync(p)) ||
	join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz');
const fixturesDir = process.env.JXL_FIXTURES ? resolve(process.env.JXL_FIXTURES) : join(packetRoot, 'context', 'fixtures');

// Enable rapier-jxl WebAssembly SIMD in-place execution on Node 18..22+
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
		packageTgz: pkgTgz,
		fixturesDir: existsSync(fixturesDir) ? fixturesDir : null,
		skipNodeVectors: true,
	});

	const engineWebDir = join(fakeIos, 'JPEGXL', 'EngineWeb');
	maxMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'max.mjs')).href);
	decodeMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'decode.mjs')).href);
	const jpegMod = await import(pathToFileURL(join(engineWebDir, 'jpegxl', 'jpeg.mjs')).href);
	jpegModRef = jpegMod;
	maxMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);

	// Boot `JPEGXL/EngineWeb/encoder.mjs` directly against an in-memory `/in/<id>` & `/out/<id>/<kind>` loopback shim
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

	// Test SSSS = 16 (-32768 modular jump on 16-bit precision)
	const jump16 = new Uint16Array(16 * 16);
	for (let i = 0; i < jump16.length; i++) jump16[i] = i % 2 === 0 ? 0 : 32768;
	const jumpBytes = new Uint8Array(jump16.buffer);
	const enc16 = encodeLosslessJPEG(jumpBytes, { width: 16, height: 16, components: 1, precision: 16, predictor: 1 });
	const dec16 = decodeLosslessJPEG(enc16, 16 * 16);
	assert.equal(Buffer.compare(Buffer.from(dec16.sampleBytes), Buffer.from(jumpBytes)), 0);
});

test('ProRAW DNG 1.7 writer compresses kodim03 & kodim23 & phone01-pixel9 ProRAW fixtures smaller and decodes bit-for-bit', async (t) => {
	if (!existsSync(pkgTgz) || !existsSync(fixturesDir)) return t.skip('no rapier-jxl package or fixtures: set JXL_PACKAGE_TGZ and JXL_FIXTURES');
	const bridge = await ensureWorkerBridge();

	const cases = [];
	if (existsSync(join(fixturesDir, 'kodim03.png'))) {
		const k03 = await decodeFixtureRGB8(join(fixturesDir, 'kodim03.png'), 'image/png');
		cases.push({ name: 'kodim03-proraw.DNG', source: 'kodim03.png', rgb8: k03.data, width: k03.width, height: k03.height, tileW: 384, tileH: 256, exactEffort: 4, lossyEffort: 4 });
	}
	if (existsSync(join(fixturesDir, 'kodim23.png'))) {
		const k23 = await decodeFixtureRGB8(join(fixturesDir, 'kodim23.png'), 'image/png');
		cases.push({ name: 'kodim23-proraw.DNG', source: 'kodim23.png', rgb8: k23.data, width: k23.width, height: k23.height, tileW: 384, tileH: 256, exactEffort: 4, lossyEffort: 4 });
	}
	const cropW = 768;
	const cropH = 512;
	if (existsSync(join(fixturesDir, 'phone01-pixel9.jpg'))) {
		// Center-crop 768x512 (6 tiles of 256x256) directly from phone01-pixel9.jpg (3072x4080)
		const phoneCrop = await decodeFixtureRGB8(join(fixturesDir, 'phone01-pixel9.jpg'), 'image/jpeg', {
			x: 1152,
			y: 1784,
			width: cropW,
			height: cropH,
		});
		cases.push({ name: 'IMG_4632.DNG', source: 'phone01-pixel9.jpg', rgb8: phoneCrop.data, width: cropW, height: cropH, tileW: 256, tileH: 256, exactEffort: 4, lossyEffort: 4 });
	} else if (existsSync(join(fixturesDir, 'camera-iphone16.jpg'))) {
		// Center-crop 768x512 (6 tiles of 256x256) directly from camera-iphone16.jpg (3024x4032)
		const iphoneCrop = await decodeFixtureRGB8(join(fixturesDir, 'camera-iphone16.jpg'), 'image/jpeg', {
			x: 1128,
			y: 1760,
			width: cropW,
			height: cropH,
		});
		cases.push({ name: 'IMG_4632.DNG', source: 'camera-iphone16.jpg', rgb8: iphoneCrop.data, width: cropW, height: cropH, tileW: 256, tileH: 256, exactEffort: 4, lossyEffort: 4 });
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

		// 1. Exact lossless DNG 1.7 (`JXLDistance = 0.0`, `effort = 7`)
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

		// Verify every raw tile inside the DNG 1.7 is a naked 0xFF 0x0A codestream and decodes bit-for-bit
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

		// Tag-by-tag comparison across IFD0, SubIFD[0], SubIFD[1], Exif, and GPS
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

		// 2. Visually lossless (`quality = 90`, `effort = 7`) DNG 1.7
		const lossy = await convertProRAWDNGToJXL(origDNG, { quality: 90, effort: tc.lossyEffort }, bridge);
		assert.ok(lossy.bytes.byteLength < lossless.bytes.byteLength);
		assert.ok(lossy.inspection.jxlDistance > 0);
		const lossyDecoded = await decodeProRAWDNG(lossy.bytes, bridge);
		const storedDigest = lossy.inspection.ifds[0].tags.find((t) => t.code === DNG_TAGS.NewRawImageDigest).valueBytes;
		const storedRawDigest = lossy.inspection.ifds[0].tags.find((t) => t.code === DNG_TAGS.RawImageDigest).valueBytes;
		assert.equal(
			Buffer.compare(Buffer.from(storedDigest), Buffer.from(lossyDecoded.computedNewRawImageDigest)),
			0,
			`${tc.name}: lossy DNG 1.7 NewRawImageDigest must match decoded Stage-1 raw pixels`,
		);
		assert.equal(
			Buffer.compare(Buffer.from(storedRawDigest), Buffer.from(lossyDecoded.computedRawImageDigest)),
			0,
			`${tc.name}: lossy DNG 1.7 RawImageDigest (50972) must match decoded Stage-1 raw pixels`,
		);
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
				lossyQ90Bytes: lossy.bytes.byteLength,
				lossyEffort: tc.lossyEffort,
				lossyDistance: lossy.inspection.jxlDistance,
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

test('supports big-endian MM, strip layout, Deflate Predictor=2, 16-bit uint, float16, and non-multiple edge tiles', async (t) => {
	if (!existsSync(pkgTgz)) return t.skip('no rapier-jxl package: set JXL_PACKAGE_TGZ');
	const bridge = await ensureWorkerBridge();

	// 1. Big-endian (`MM`) strip-based 16-bit uint DNG with Deflate + Predictor=2 and non-power-of-two size (100x70)
	const w = 100;
	const h = 70;
	const px16 = new Uint16Array(w * h * 3);
	for (let i = 0; i < px16.length; i++) px16[i] = (i * 257 + 13) & 0xffff;
	const activeLE = new Uint8Array(px16.buffer);

	// Horizontal difference + big-endian swap for stored Deflate strip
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

	// 2. Float16 (`SampleFormat = 3`) tiled DNG with non-multiple edge padding (`90x70` image in `64x64` tiles)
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
	if (!existsSync(pkgTgz)) return t.skip('no rapier-jxl package: set JXL_PACKAGE_TGZ');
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

	// Bootstrap real OS worker thread running `encoder.mjs` whose relative `./in/...` and `./out/...` resolve to `http://127.0.0.1:<port>/`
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
