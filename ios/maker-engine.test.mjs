// SPDX-License-Identifier: MIT
// Contract and integration tests for `EngineWeb/encoder.mjs` `encodeAnimation`:
// verifies packed RGBA frame unpacking, isolated zero-offset frame buffers, loop/duration clamping,
// refusal codes on invalid geometry or mismatched buffers, and live `rapier-jxl` `animation.mjs`
// round-trip when `JXL_PACKAGE_TGZ` is staged.
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
const pkgTgz =
	(process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ)) ||
	[
		join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
		join(packetRoot, 'context', 'package', 'rapier-jxl-8.6.0.tgz'),
		join(packetRoot, 'context', 'package', 'jpegxl-8.6.0.tgz'),
		join(packetRoot, 'context', 'package', 'jpegxl-8.6.0-candidate.tgz'),
	].find((p) => existsSync(p)) ||
	join(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz');

test('encoder.mjs encodeAnimation unpacks contiguous RGBA frames into isolated buffers and forwards options', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'jxl-maker-worker-test-'));
	try {
		const webDir = join(scratch, 'EngineWeb');
		const jxlDir = join(webDir, 'jpegxl');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), webDir, { recursive: true });
		mkdirSync(jxlDir, { recursive: true });

		// Write lightweight stub rapier-jxl ES modules capturing the exact animation call
		writeFileSync(
			join(jxlDir, 'max.mjs'),
			`export let configured = false;
export function configureDecoder() { configured = true; }
export async function supported() { return true; }
export async function encode() { throw new Error('unexpected max.encode'); }
`,
		);
		writeFileSync(join(jxlDir, 'jpeg.mjs'), `export async function restore() {} export async function recompress() {}\n`);
		writeFileSync(join(jxlDir, 'decode.mjs'), `export async function decode() {}\n`);
		writeFileSync(join(jxlDir, 'verify.mjs'), `export function configureDecoder() {}\n`);
		writeFileSync(join(jxlDir, 'metadata.mjs'), `export function header() { return {}; }\n`);
		writeFileSync(join(jxlDir, 'hdr.mjs'), `export function read() {}\n`);
		writeFileSync(
			join(jxlDir, 'animation.mjs'),
			`export let lastCall = null;
export async function encode(input, options) {
  lastCall = {
    width: input.width,
    height: input.height,
    loops: input.loops,
    frameCount: input.frames.length,
    durations: input.frames.map((f) => f.duration),
    zeroOffsets: input.frames.every((f) => f.data.byteOffset === 0 && f.data.buffer.byteLength === f.data.byteLength),
    firstPixels: input.frames.map((f) => Array.from(f.data.slice(0, 4))),
    effort: options.effort,
    fidelity: options.fidelity,
  };
  options.onProgress?.(0.5);
  options.onProgress?.(1.0);
  return { bytes: Uint8Array.of(0xff, 0x0a, 0x11, 0x22), width: input.width, height: input.height };
}
`,
		);

		const inputs = new Map();
		const outputs = new Map();
		const events = [];
		let waiter = null;

		const origFetch = globalThis.fetch;
		const origPostMessage = globalThis.postMessage;
		const origOnMessage = globalThis.onmessage;

		globalThis.fetch = async (urlStr, init = {}) => {
			const u = String(urlStr);
			if (u.startsWith('./in/')) {
				const buf = inputs.get(u.slice(5));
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
				const body = init.body;
				const copy = new Uint8Array(body.byteLength);
				copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
				outputs.set(u.slice(6), copy);
				return { ok: true, status: 204 };
			}
			return origFetch(urlStr, init);
		};

		globalThis.postMessage = (msg) => {
			events.push(msg);
			if (waiter && msg?.id === waiter.id && (msg.type === 'done' || msg.type === 'error')) {
				const cur = waiter;
				waiter = null;
				if (msg.type === 'done') cur.resolve(msg.meta);
				else cur.reject(Object.assign(new Error(msg.message), { code: msg.code }));
			}
		};

		try {
			await import(pathToFileURL(join(webDir, 'encoder.mjs')).href);
			const animMod = await import(pathToFileURL(join(jxlDir, 'animation.mjs')).href);

			const w = 4;
			const h = 3;
			const frameBytes = w * h * 4;
			const packed = new Uint8Array(frameBytes * 3);
			for (let f = 0; f < 3; f++) {
				for (let i = 0; i < frameBytes; i += 4) {
					packed[f * frameBytes + i] = f * 50 + 10;
					packed[f * frameBytes + i + 1] = 20;
					packed[f * frameBytes + i + 2] = 30;
					packed[f * frameBytes + i + 3] = 255;
				}
			}

			inputs.set('anim-1', packed);
			const meta = await new Promise((resolveJob, rejectJob) => {
				waiter = { id: 'anim-1', resolve: resolveJob, reject: rejectJob };
				globalThis.onmessage({
					data: {
						id: 'anim-1',
						op: 'encodeAnimation',
						animationSpec: { width: w, height: h, loops: 2, durations: [80, 120, 200] },
						options: { fidelity: 'exact', effort: 7, webgpu: false },
					},
				});
			});

			assert.equal(meta.width, 4);
			assert.equal(meta.height, 3);
			assert.equal(meta.frameCount, 3);
			assert.equal(meta.loops, 2);
			assert.deepEqual(Array.from(outputs.get('anim-1/result')), [0xff, 0x0a, 0x11, 0x22]);
			assert.equal(animMod.lastCall.zeroOffsets, true);
			assert.deepEqual(animMod.lastCall.durations, [80, 120, 200]);
			assert.deepEqual(animMod.lastCall.firstPixels, [
				[10, 20, 30, 255],
				[60, 20, 30, 255],
				[110, 20, 30, 255],
			]);
			assert.equal(animMod.lastCall.fidelity, 'exact');
			assert.equal(animMod.lastCall.effort, 7);
			assert.ok(events.some((e) => e.id === 'anim-1' && e.type === 'progress'));

			// Mismatched packed byte length must refuse with JXL_INPUT
			inputs.set('anim-bad', new Uint8Array(12));
			await assert.rejects(
				new Promise((resolveJob, rejectJob) => {
					waiter = { id: 'anim-bad', resolve: resolveJob, reject: rejectJob };
					globalThis.onmessage({
						data: {
							id: 'anim-bad',
							op: 'encodeAnimation',
							animationSpec: { width: 4, height: 3, loops: 0, durations: [100, 100] },
							options: { quality: 90, effort: 5 },
						},
					});
				}),
				(err) => err.code === 'JXL_INPUT',
			);
		} finally {
			globalThis.fetch = origFetch;
			globalThis.postMessage = origPostMessage;
			globalThis.onmessage = origOnMessage;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('staged rapier-jxl animation.mjs encodes multi-frame RGBA animation when package is present', async (t) => {
	if (!existsSync(pkgTgz)) return t.skip('no rapier-jxl package: set JXL_PACKAGE_TGZ');
	const { stageJpegxlApp } = await import('./stage-jxl.mjs');
	const scratch = mkdtempSync(join(tmpdir(), 'jxl-maker-live-'));
	try {
		const fakeRepo = join(scratch, 'repo');
		const fakeIos = join(fakeRepo, 'ios-jpegxl');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), join(fakeIos, 'JPEGXL', 'EngineWeb'), { recursive: true });
		await stageJpegxlApp({ repoDir: fakeRepo, iosDir: fakeIos, packageTgz: pkgTgz, skipNodeVectors: true });
		const animMod = await import(pathToFileURL(join(fakeIos, 'JPEGXL', 'EngineWeb', 'jpegxl', 'animation.mjs')).href);
		const decodeMod = await import(pathToFileURL(join(fakeIos, 'JPEGXL', 'EngineWeb', 'jpegxl', 'decode.mjs')).href);
		const metadataMod = await import(pathToFileURL(join(fakeIos, 'JPEGXL', 'EngineWeb', 'jpegxl', 'metadata.mjs')).href);
		const encodeFn = animMod.encode ?? animMod.encodeAnimation;
		assert.equal(typeof encodeFn, 'function');
		const f0 = new Uint8Array(8 * 6 * 4).fill(40);
		const f1 = new Uint8Array(8 * 6 * 4).fill(200);
		const encoded = await encodeFn(
			{ width: 8, height: 6, loops: 3, frames: [{ data: f0, duration: 90 }, { data: f1, duration: 150 }] },
			{ effort: 3, fidelity: { quality: 90 }, webgpu: false },
		);
		assert.ok(encoded.bytes.byteLength > 2);
		const hdr = metadataMod.header(encoded.bytes);
		assert.equal(hdr.width, 8);
		assert.equal(hdr.height, 6);
		assert.equal(hdr.animation?.loops, 3);
		const decoded = await decodeMod.decode(encoded.bytes, { format: 'uint8' });
		assert.equal(decoded.frames.length, 2);
		assert.equal(Math.round(decoded.frames[0].durationSeconds * 1000), 90);
		assert.equal(Math.round(decoded.frames[1].durationSeconds * 1000), 150);
		await Promise.allSettled([animMod.close?.(), decodeMod.close?.()]);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});

test('encoder.mjs decodeAnimation and decodeHDR return packed multi-frame RGBA and float16 EDR buffers', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'jxl-viewer-worker-test-'));
	try {
		const webDir = join(scratch, 'EngineWeb');
		const jxlDir = join(webDir, 'jpegxl');
		cpSync(join(here, 'JPEGXL', 'EngineWeb'), webDir, { recursive: true });
		mkdirSync(jxlDir, { recursive: true });

		writeFileSync(join(jxlDir, 'max.mjs'), `export function configureDecoder() {} export async function supported() { return true; } export async function encode() {}\n`);
		writeFileSync(join(jxlDir, 'jpeg.mjs'), `export async function restore() {} export async function recompress() {}\n`);
		writeFileSync(join(jxlDir, 'verify.mjs'), `export function configureDecoder() {}\n`);
		writeFileSync(join(jxlDir, 'hdr.mjs'), `export function read() {}\n`);
		writeFileSync(join(jxlDir, 'animation.mjs'), `export async function encode() {}\n`);
		writeFileSync(
			join(jxlDir, 'metadata.mjs'),
			`export function header(bytes) {
  if (bytes[2] === 0xaa) return { width: 2, height: 1, animation: { loops: 3, tpsNumerator: 1000, tpsDenominator: 1 } };
  return { width: 2, height: 1, bitDepth: { bits: 16, float: true }, colorEncoding: { primaries: 'p3', transferFunction: 'linear' } };
}
`,
		);
		writeFileSync(
			join(jxlDir, 'decode.mjs'),
			`export async function decode(bytes, opts) {
  if (opts.format === 'float32') {
    return {
      width: 2,
      height: 1,
      colorSpace: 'display-p3',
      transferFunction: 'linear',
      data: new Float32Array([2.5, 1.0, 0.5, 1.0, 0.25, 0.25, 0.25, 1.0]),
    };
  }
  return {
    width: 2,
    height: 1,
    data: Uint8Array.of(10, 20, 30, 255, 40, 50, 60, 255),
    frames: [
      { data: Uint8Array.of(10, 20, 30, 255, 40, 50, 60, 255), duration: 75 },
      { data: Uint8Array.of(70, 80, 90, 255, 100, 110, 120, 255), duration: 150 },
    ],
  };
}
`,
		);

		const inputs = new Map();
		const outputs = new Map();
		let waiter = null;

		const origFetch = globalThis.fetch;
		const origPost = globalThis.postMessage;
		const origOnMsg = globalThis.onmessage;

		globalThis.fetch = async (urlStr, init = {}) => {
			const u = String(urlStr);
			if (u.startsWith('./in/')) {
				const buf = inputs.get(u.slice(5));
				if (!buf) return { ok: false, status: 404 };
				return { ok: true, status: 200, async arrayBuffer() { return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); } };
			}
			if (u.startsWith('./out/')) {
				const body = init.body;
				const copy = new Uint8Array(body.byteLength);
				copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
				outputs.set(u.slice(6), copy);
				return { ok: true, status: 204 };
			}
			return origFetch(urlStr, init);
		};
		globalThis.postMessage = (msg) => {
			if (waiter && msg?.id === waiter.id && (msg.type === 'done' || msg.type === 'error')) {
				const cur = waiter;
				waiter = null;
				if (msg.type === 'done') cur.resolve(msg.meta);
				else cur.reject(Object.assign(new Error(msg.message), { code: msg.code }));
			}
		};

		try {
			await import(`${pathToFileURL(join(webDir, 'encoder.mjs')).href}?v=${Date.now()}`);

			inputs.set('dec-anim', Uint8Array.of(0xff, 0x0a, 0xaa));
			const animMeta = await new Promise((res, rej) => {
				waiter = { id: 'dec-anim', resolve: res, reject: rej };
				globalThis.onmessage({ data: { id: 'dec-anim', op: 'decodeAnimation' } });
			});
			assert.equal(animMeta.width, 2);
			assert.equal(animMeta.height, 1);
			assert.equal(animMeta.loops, 3);
			assert.equal(animMeta.frameCount, 2);
			assert.deepEqual(animMeta.durations, [75, 150]);
			assert.equal(outputs.get('dec-anim/result').byteLength, 2 * 1 * 4 * 2);

			inputs.set('dec-hdr', Uint8Array.of(0xff, 0x0a, 0xbb));
			const hdrMeta = await new Promise((res, rej) => {
				waiter = { id: 'dec-hdr', resolve: res, reject: rej };
				globalThis.onmessage({ data: { id: 'dec-hdr', op: 'decodeHDR' } });
			});
			assert.equal(hdrMeta.width, 2);
			assert.equal(hdrMeta.height, 1);
			assert.equal(hdrMeta.colorSpace, 'display-p3');
			assert.ok(hdrMeta.peakLuminanceRatio > 2.0);
			const f16Bytes = outputs.get('dec-hdr/result');
			assert.equal(f16Bytes.byteLength, 2 * 1 * 8);
			// 2.5 in IEEE 754 binary16 is 0x4100 (sign 0, exp 16 -> 0x4000 | 0x0100)
			const u16 = new Uint16Array(f16Bytes.buffer, f16Bytes.byteOffset, f16Bytes.byteLength / 2);
			assert.equal(u16[0], 0x4100);
		} finally {
			globalThis.fetch = origFetch;
			globalThis.postMessage = origPost;
			globalThis.onmessage = origOnMsg;
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
});
