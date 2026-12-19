// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {createPicture} from '../jxl/preview.mjs';
import {encode} from '../images/jxl/v7/still.mjs';
import {decode} from '../images/jxl/v7/decode.mjs';
import {inspectJPEGXL} from '../images/header.mjs';

const W = 64, H = 32;
function capture() {
	const data = new Float32Array(W * H * 4);
	for (let i = 0; i < W * H; i++) data.set(i % W >= 48 ? [12.5 / 16, 12 / 16, 10.6 / 16, 1] : [0.18 / 16, 0.32 / 16, 0.85 / 16, 1], i * 4);
	return data;
}
const pq = nits => { const y = (nits / 10000) ** 0.1593017578125; return ((0.8359375 + 18.8515625 * y) / (1 + 18.6875 * y)) ** 78.84375; };

function shownPicture(t) {
	const saved = {images: globalThis.RapierEmbeddedImages, assets: globalThis.RapierImageAssets, create: URL.createObjectURL, revoke: URL.revokeObjectURL};
	globalThis.RapierImageAssets = {inspectJPEGXL};
	const blobs = new Map(), shown = [], copies = [];
	let next = 0;
	URL.createObjectURL = blob => { const url = 'blob:picture-' + ++next; blobs.set(url, blob); return url; };
	URL.revokeObjectURL = () => {};
	globalThis.RapierEmbeddedImages = {
		whenJxlDisplayKnown: async () => false, nativeImage: async () => {},
		codec: (operation, input, options, work) => operation === 'decode' ? decode(input, {...options, signal: work?.signal}) : Promise.reject(new Error(operation)),
		previewBlob: async bytes => { copies.push(bytes); return new Blob([new Uint8Array([137, 80, 78, 71])], {type: 'image/png'}); },
	};
	t.after(() => { globalThis.RapierEmbeddedImages = saved.images; globalThis.RapierImageAssets = saved.assets; URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; });
	return {picture: createPicture(value => shown.push(value)), shown: async () => new Uint8Array(await blobs.get(shown.at(-1).url).arrayBuffer()), copies};
}

function chunks(png) {
	const out = [], view = new DataView(png.buffer, png.byteOffset);
	for (let at = 8; at < png.length;) { const size = view.getUint32(at); out.push([String.fromCharCode(...png.subarray(at + 4, at + 8)), png.subarray(at + 8, at + 8 + size)]); at += 12 + size; }
	return out;
}

test('an HDR JPEG XL is shown as a 16-bit BT.2100 PQ PNG at its own light', async t => {
	const bytes = (await encode({data: capture(), width: W, height: H, transferFunction: 'linear', intensityTarget: 1280}, {fidelity: {quality: 90}, effort: 7})).bytes;
	const {picture, shown, copies} = shownPicture(t);
	await picture.finish(new Blob([bytes], {type: 'image/jxl'}));
	assert.equal(copies.length, 0, 'not the SDR copy');
	const png = await shown(), list = chunks(png), names = list.map(([name]) => name);
	assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	assert.deepEqual(names, ['IHDR', 'cICP', 'IDAT', 'IEND']);
	const ihdr = new DataView(list[0][1].buffer, list[0][1].byteOffset);
	assert.deepEqual([ihdr.getUint32(0), ihdr.getUint32(4), list[0][1][8], list[0][1][9]], [W, H, 16, 6]);
	assert.deepEqual([...list[1][1]], [9, 16, 0, 1], 'BT.2020 primaries, PQ, RGB, full range');
	const raw = inflateSync(list[2][1]), row = W * 8 + 1, sample = (x, y, c) => (raw[y * row + 1 + x * 8 + c * 2] << 8 | raw[y * row + 2 + x * 8 + c * 2]) / 65535;
	assert.ok(raw.every((_, at) => at % row || raw[at] === 0), 'unfiltered rows');
	const sun = [0, 1, 2].map(c => sample(56, 16, c)), sky = [0, 1, 2].map(c => sample(8, 16, c));
	assert.ok(Math.max(...sun) > pq(800) && Math.max(...sun) < pq(1100), `the sun stays near 1,000 nits: ${sun}`);
	assert.ok(Math.max(...sky) > pq(40) && Math.max(...sky) < pq(100), `the sky stays under SDR white (its blue is 68 nits): ${sky}`);
	assert.equal(sample(0, 0, 3), 1, 'opaque');
});

test('an SDR JPEG XL keeps the page’s SDR copy', async t => {
	const data = new Uint8Array(W * H * 4).fill(200);
	const bytes = (await encode({data, width: W, height: H}, {fidelity: {quality: 90}, effort: 7})).bytes;
	const {picture, copies} = shownPicture(t);
	await picture.finish(new Blob([bytes], {type: 'image/jxl'}));
	assert.equal(copies.length, 1);
});
