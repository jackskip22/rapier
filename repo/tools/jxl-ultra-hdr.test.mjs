// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {hdrShareCopies} from '../jxl/ultra-hdr.mjs';
import {encode} from '../images/jxl/v7/still.mjs';
import {decode} from '../images/jxl/v7/decode.mjs';

const W = 64, H = 32, SUN_X = 56, SKY_X = 8;
const pillow = spawnSync('python3', ['-I', '-c', 'import PIL']).status === 0;
async function hdrJxl() {
	const data = new Float32Array(W * H * 4);
	for (let i = 0; i < W * H; i++) {
		const x = i % W;
		data.set(x >= 48 ? [12.5 / 16, 12 / 16, 10.6 / 16, 1] : x >= 24 && x < 40 ? [3.75 / 16, 3.4 / 16, 2.6 / 16, 1] : [0.18 / 16, 0.32 / 16, 0.85 / 16, 1], i * 4);
	}
	return (await encode({data, width: W, height: H, transferFunction: 'linear', intensityTarget: 1280}, {fidelity: 'exact', effort: 7})).bytes;
}
const run = (code, input) => { const r = spawnSync('python3', ['-I', '-c', code], {input, maxBuffer: 1 << 26}); assert.equal(r.status, 0, String(r.stderr)); return new Uint8Array(r.stdout); };
const jpeg = async (rgba, width, height, quality) => run(`import sys, io
from PIL import Image
im = Image.frombytes('RGBA', (${width}, ${height}), sys.stdin.buffer.read()).convert('RGB'); out = io.BytesIO(); im.save(out, 'JPEG', quality=${Math.round(quality * 100)}); sys.stdout.buffer.write(out.getvalue())`, Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
const pixels = bytes => run(`import sys, io
from PIL import Image
sys.stdout.buffer.write(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB').tobytes())`, Buffer.from(bytes));
const codec = (operation, input, options) => operation === 'decode' ? decode(input, options) : Promise.reject(new Error(operation));
const linear = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

function segments(jpegBytes) {
	const out = [];
	for (let at = 2; at < jpegBytes.length && jpegBytes[at] === 0xff && jpegBytes[at + 1] !== 0xda;) {
		const size = jpegBytes[at + 2] << 8 | jpegBytes[at + 3];
		out.push({marker: jpegBytes[at + 1], body: jpegBytes.subarray(at + 4, at + 2 + size), at}); at += 2 + size;
	}
	return out;
}
const text = bytes => new TextDecoder().decode(bytes);

test('an HDR JPEG XL gives an SDR JPEG and an Ultra HDR JPEG a viewer rebuilds the HDR from', {skip: !pillow && 'requires Pillow'}, async () => {
	const {sdr, ultra, peakNits} = await hdrShareCopies(await hdrJxl(), {codec, jpeg});
	assert.ok(Math.abs(peakNits - 960) < 10, 'the peak luminance is the sun\u2019s 960 nits: ' + peakNits);
	assert.deepEqual([...sdr.subarray(0, 2)], [0xff, 0xd8]);
	const base = pixels(sdr), at = (rgb, x, c) => rgb[(16 * W + x) * 3 + c];
	const skyBlue = linear(at(base, SKY_X, 2)) * 203;
	assert.ok(Math.abs(skyBlue - 0.85 * 80) < 0.08 * 68, `the sky's blue stays at 68 nits: ${skyBlue}`);
	assert.ok(at(base, SUN_X, 0) > 225 && at(base, SUN_X, 0) < 255 && at(base, SUN_X, 2) < 250, `the sun is bright without clipping: ${[0, 1, 2].map(c => at(base, SUN_X, c))}`);
	const primary = segments(ultra), xmp = primary.find(s => s.marker === 0xe1 && text(s.body.subarray(0, 29)) === 'http://ns.adobe.com/xap/1.0/\0');
	assert.ok(xmp, 'primary XMP');
	const length = +/Item:Semantic="GainMap"[^>]*Item:Length="(\d+)"/.exec(text(xmp.body))?.[1];
	assert.match(text(xmp.body), /hdrgm:Version="1\.0"/);
	const mpf = primary.find(s => s.marker === 0xe2 && text(s.body.subarray(0, 4)) === 'MPF\0');
	assert.ok(mpf, 'MPF');
	const tiff = new DataView(mpf.body.buffer, mpf.body.byteOffset + 4), entries = tiff.getUint32(4) + 2 + 3 * 12 + 4;
	assert.equal(tiff.getUint16(entries - 2 - 3 * 12 - 4 + 0), 3, 'three MP index entries');
	const firstSize = tiff.getUint32(entries + 4), secondSize = tiff.getUint32(entries + 16 + 4), secondOffset = tiff.getUint32(entries + 16 + 8);
	const tiffStart = mpf.at + 4 + 4, gainAt = tiffStart + secondOffset;
	assert.equal(firstSize, gainAt, 'the primary image ends where the gain map starts');
	assert.equal(secondSize, length); assert.equal(gainAt + length, ultra.length);
	const gain = ultra.subarray(gainAt);
	assert.deepEqual([...gain.subarray(0, 2)], [0xff, 0xd8]);
	const meta = text(segments(gain).find(s => s.marker === 0xe1).body), number = name => +new RegExp(`hdrgm:${name}="([^"]+)"`).exec(meta)[1];
	assert.match(meta, /hdrgm:BaseRenditionIsHDR="False"/);
	assert.ok(Math.abs(number('HDRCapacityMax') - Math.log2(960 / 203)) < 0.05, 'capacity is the peak over SDR white');
	const g = pixels(gain), min = number('GainMapMin'), max = number('GainMapMax'), gamma = number('Gamma'), offSdr = number('OffsetSDR'), offHdr = number('OffsetHDR');
	assert.equal(pixels(ultra.subarray(0, firstSize)).length, W * H * 3);
	const hdr = (x, c) => ((linear(at(pixels(ultra.subarray(0, firstSize)), x, c)) + offSdr) * 2 ** (min + (at(g, x, c) / 255) ** (1 / gamma) * (max - min)) - offHdr) * 203;
	const sun = Math.max(...[0, 1, 2].map(c => hdr(SUN_X, c))), sky = hdr(SKY_X, 2), lamp = hdr(32, 0);
	assert.ok(Math.abs(sun - 1000) < 120, `the sun comes back near 1,000 nits: ${sun}`);
	assert.ok(Math.abs(lamp - 300) < 45, `the lamp near 300 nits: ${lamp}`);
	assert.ok(Math.abs(sky - 68) < 10, `the sky stays: ${sky}`);
});

test('an SDR JPEG XL has no HDR share copies', async () => {
	const bytes = (await encode({data: new Uint8Array(W * H * 4).fill(180), width: W, height: H}, {fidelity: {quality: 90}, effort: 7})).bytes;
	assert.equal(await hdrShareCopies(bytes, {codec, jpeg: () => assert.fail('no JPEG for an SDR file')}), null);
});
