// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';

import {encode as rapierEncode, fit as rapierFit, variants as rapierVariants} from '../images/jxl/v7/rapier.mjs';
import {encode as maxEncode, fit as maxFit, variants as maxVariants} from '../images/jxl/v7/max.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeFixturePicture(width = 32, height = 24) {
	const data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			data[i] = (x * 8 + y * 4) & 255;
			data[i + 1] = (180 - y * 5 + x) & 255;
			data[i + 2] = (60 + ((x ^ y) * 7)) & 255;
			data[i + 3] = 255;
		}
	}
	return {width, height, data};
}

export function assertIdenticalOutput(rapierBytes, maxBytes) {
	if (!(rapierBytes instanceof Uint8Array) || !(maxBytes instanceof Uint8Array)) {
		throw new Error('Expected Uint8Array outputs from both rapier and max tiers');
	}
	if (sha256(rapierBytes) !== sha256(maxBytes)) {
		throw new Error('rapier tier output diverged from max tier at identical settings');
	}
}

test('rapier-jxl Rapier tier writes identical bytes to Max at rapier.html settings while Max carries full features and effort 10', async () => {
	const pic = makeFixturePicture();

	for (const options of [
		{fidelity: {quality: 90}, effort: 7},
		{fidelity: 'exact', effort: 7},
		{fidelity: 'exact', effort: 2},
	]) {
		const [rOut, mOut] = await Promise.all([
			rapierEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, options),
			maxEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, options),
		]);
		assertIdenticalOutput(rOut.bytes, mOut.bytes);
	}

	await assert.rejects(() => rapierFit({width: pic.width, height: pic.height, data: pic.data.slice()}, {maxBytes: 50000}),
		err => err?.code === 'JXL_UNSUPPORTED' && /jpegxl\/max/.test(err.message));
	await assert.rejects(() => rapierVariants({width: pic.width, height: pic.height, data: pic.data.slice()}, {outputs: [{width: 16}]}),
		err => err?.code === 'JXL_UNSUPPORTED' && /jpegxl\/max/.test(err.message));
	await assert.rejects(() => rapierEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: 'exact', effort: 10}),
		err => /^JXL_(?:UNSUPPORTED|OPTIONS)$/.test(err?.code || '') && /jpegxl\/max/.test(err.message));

	const small = makeFixturePicture(12, 12);
	const e10 = await maxEncode({width: small.width, height: small.height, data: small.data.slice()}, {fidelity: 'exact', effort: 10});
	assert.ok(e10.bytes instanceof Uint8Array && e10.bytes.length > 0);
	const fitted = await maxFit({width: small.width, height: small.height, data: small.data.slice()}, {maxBytes: 10000, fidelity: {quality: 90}, effort: 6});
	assert.ok(fitted.bytes instanceof Uint8Array && fitted.bytes.length <= 10000);
	const resized = await maxVariants({width: small.width, height: small.height, data: small.data.slice()}, {outputs: [{width: 6, fidelity: 'exact'}], effort: 6});
	assert.equal(resized.length, 1);
	assert.equal(resized[0].width, 6);
});

test('negative control: assertIdenticalOutput rejects diverging tier bytes', () => {
	assert.throws(() => assertIdenticalOutput(Uint8Array.of(0xff, 0x0a, 1), Uint8Array.of(0xff, 0x0a, 2)), /diverged/);
});
