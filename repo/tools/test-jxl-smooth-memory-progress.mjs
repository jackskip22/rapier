// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as C from '../jxl/convert.mjs';
import * as LP from '../jxl/large-photo.mjs';
import * as Assets from '../images/assets.mjs';

const enc = s => new TextEncoder().encode(s);
const u32be = n => Uint8Array.of(n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const cat = (...parts) => {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let at = 0;
	for (const p of parts) { out.set(p, at); at += p.length; }
	return out;
};
const box = (type, ...parts) => { const b = cat(...parts); return cat(u32be(8 + b.length), enc(type), b); };
const fullBox = (type, v, f, ...parts) => box(type, Uint8Array.of(v, f >>> 16 & 255, f >>> 8 & 255, f & 255), ...parts);

test('inspectLarge detects 12 MP (4000x3000) HEIC/AVIF > 512 KB whose mdat extends past the 512 KB header slice and >16 MiB PNGs', async () => {
	const lpSource = readFileSync(new URL('../jxl/large-photo.js', import.meta.url), 'utf8');
	const ctx = vm.createContext({
		Object, Number, String, Math, Array, Set, Map, Promise, Uint8Array, DataView, Blob, File,
		globalThis: {RapierImageAssets: Assets, RapierLargePhoto: LP},
		RapierLargePhoto: LP,
		RapierImageAssets: Assets,
		_rapierLargePhotoPart: null,
		document: {createElement: () => ({})},
	});
	vm.runInContext(lpSource, ctx);
	const part = ctx._rapierLargePhotoPart;
	assert.equal(typeof part?.inspectLarge, 'function');

	const ftyp = box('ftyp', enc('heic'), u32be(0), enc('mif1heic'));
	const pitm = fullBox('pitm', 0, 0, Uint8Array.of(0, 1));
	const ispe = fullBox('ispe', 0, 0, u32be(4000), u32be(3000));
	const ipco = box('ipco', ispe);
	const ipma = fullBox('ipma', 0, 0, u32be(1), Uint8Array.of(0, 1, 1, 1));
	const meta = fullBox('meta', 0, 0, pitm, box('iprp', ipco, ipma));
	const heic12mp = new File([cat(ftyp, meta, box('mdat', new Uint8Array(2_400_000)))], 'IMG_12MP.HEIC', {type: 'image/heic'});

	const info = await part.inspectLarge(heic12mp);
	assert.ok(info, '12 MP HEIC > 512 KB detected as large photo');
	assert.equal(info.width, 4000);
	assert.equal(info.height, 3000);

	const pngHead = cat(
		Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
		u32be(13), enc('IHDR'), u32be(4000), u32be(3000), Uint8Array.of(8, 6, 0, 0, 0), u32be(0),
		u32be(22_000_000), enc('IDAT'), new Uint8Array(1024),
	);
	const bigPng = {
		name: 'huge12mp.png', type: 'image/png', size: 22_000_100,
		slice: (a, b) => new Blob([pngHead.subarray(a, Math.min(b, pngHead.length))]),
	};
	const pngInfo = await part.inspectLarge(bigPng);
	assert.ok(pngInfo, '>16 MiB 12 MP PNG detected as large photo without reading 22 MB');
	assert.equal(pngInfo.width, 4000);
	assert.equal(pngInfo.height, 3000);
});

test('lossy JPEG conversion reports monotonic progress without 1->0 jump, avoids duplicate RGBA slice, and cleans WebGL handles', async t => {
	const saved = {
		images: globalThis.RapierEmbeddedImages,
		assets: globalThis.RapierImageAssets,
		bitmap: globalThis.createImageBitmap,
		doc: globalThis.document,
	};
	let deletedTex = 0, deletedFb = 0, dataSlices = 0;
	globalThis.RapierImageAssets = {
		imageDimensions: () => ({width: 4, height: 4}),
		inspectJPEGXL: () => ({width: 4, height: 4}),
	};
	globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => true};
	globalThis.createImageBitmap = async () => ({width: 4, height: 4, close() {}});
	globalThis.document = {
		createElement(tag) {
			assert.equal(tag, 'canvas');
			return {
				width: 4, height: 4,
				getContext(kind) {
					if (kind === 'webgl') {
						return {
							TEXTURE_2D: 1, FRAMEBUFFER: 2, RGBA: 3, UNSIGNED_BYTE: 4, COLOR_ATTACHMENT0: 5,
							FRAMEBUFFER_COMPLETE: 6, MAX_TEXTURE_SIZE: 7,
							UNPACK_PREMULTIPLY_ALPHA_WEBGL: 8, UNPACK_COLORSPACE_CONVERSION_WEBGL: 9, NONE: 0,
							getParameter: () => 16384,
							createTexture: () => ({id: 't'}),
							createFramebuffer: () => ({id: 'fb'}),
							bindTexture() {},
							pixelStorei() {},
							texImage2D() {},
							bindFramebuffer() {},
							framebufferTexture2D() {},
							checkFramebufferStatus: () => 6,
							readPixels(_x, _y, _w, _h, _f, _t, out) {
								const origSlice = out.slice;
								out.slice = function (...args) { dataSlices++; return origSlice.apply(this, args); };
							},
							deleteTexture() { deletedTex++; },
							deleteFramebuffer() { deletedFb++; },
							getExtension: () => ({loseContext() {}}),
						};
					}
					return null;
				},
			};
		},
	};
	t.after(() => {
		globalThis.RapierEmbeddedImages = saved.images;
		globalThis.RapierImageAssets = saved.assets;
		globalThis.createImageBitmap = saved.bitmap;
		globalThis.document = saved.doc;
	});

	const jpegBytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9);
	const reports = [];
	const ops = [];
	await C.convert(new File([jpegBytes], 'photo.jpg', {type: 'image/jpeg'}), {
		mode: 'high',
		effort: 7,
		progress: v => reports.push(v),
		codec: async (op, _in, _opts, work) => {
			for (const k of Object.keys(work || {})) assert.ok(k === 'signal' || k === 'progress', 'work key contract: ' + k);
			ops.push(op);
			if (op === 'recompress') {
				work.progress?.(0.5);
				work.progress?.(1);
				return new Uint8Array(20);
			}
			if (op === 'restore') return jpegBytes;
			if (op === 'encode') {
				work.progress?.(0.25);
				work.progress?.(0.75);
				work.progress?.(1);
				return new Uint8Array(12);
			}
			throw new Error('unexpected ' + op);
		},
	});
	assert.deepEqual(ops, ['recompress', 'restore', 'encode']);
	assert.equal(dataSlices, 0, 'happy-path lossy encode must not allocate duplicate RGBA buffer via picture.data.slice()');
	assert.equal(deletedTex, 1, 'WebGL texture explicitly deleted');
	assert.equal(deletedFb, 1, 'WebGL framebuffer explicitly deleted');
	for (let i = 1; i < reports.length; i++) {
		assert.ok(reports[i] >= reports[i - 1], `progress must be monotonic, jumped backwards at ${i}: ${reports[i - 1]} -> ${reports[i]}`);
	}
});
