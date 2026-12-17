// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {convert} from './convert.mjs';

test('convert draws a watermark on an OpenEXR / .jxr HDR capture without createImageBitmap', async () => {
	const prevBitmap = globalThis.createImageBitmap;
	const prevImages = globalThis.RapierEmbeddedImages;
	globalThis.createImageBitmap = async () => { throw new Error('DOMException: The source image could not be decoded.'); };
	globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => false};
	try {
		const exrBytes = new Uint8Array([0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]);
		const file = new File([exrBytes], 'gamebar-hdr.jxr', {type: 'image/x-exr'});
		const floatRgba = new Float32Array(4 * 4 * 4);
		for (let i = 0; i < 16; i++) {
			floatRgba[i * 4] = i === 0 ? 0.78 : 0.25;
			floatRgba[i * 4 + 1] = i === 1 ? -0.05 : 0.3;
			floatRgba[i * 4 + 2] = 0.5;
			floatRgba[i * 4 + 3] = 1.0;
		}
		let markedPicture = null;
		let encodedInput = null;
		const codec = async (op, input) => {
			if (op === 'read-hdr') return {width: 4, height: 4, data: floatRgba, intensityTarget: 1280, transferFunction: 'linear'};
			if (op === 'encode') { encodedInput = input; return new Uint8Array([0xff, 0x0a, 9, 9]); }
			throw new Error('unexpected op ' + op);
		};
		const res = await convert(file, {
			quality: 90,
			effort: 3,
			complete: async () => {},
			codec,
			mark: async picture => {
				markedPicture = {width: picture.width, height: picture.height, ctor: picture.data.constructor.name, sample0: picture.data[0]};
				picture.data[0] = 250;
			},
		});
		assert.ok(markedPicture, 'watermark callback ran');
		assert.equal(markedPicture.ctor, 'Uint8Array', '8-bit sRGB buffer passed to watermark');
		assert.equal(markedPicture.width, 4);
		assert.equal(markedPicture.height, 4);
		assert.ok(markedPicture.sample0 > 200, 'bright HDR sun mapped near sRGB white');
		assert.equal(encodedInput.data[0], 250, 'watermarked pixel encoded');
		assert.equal(res.size, 4);
	} finally {
		globalThis.createImageBitmap = prevBitmap;
		globalThis.RapierEmbeddedImages = prevImages;
	}
});
