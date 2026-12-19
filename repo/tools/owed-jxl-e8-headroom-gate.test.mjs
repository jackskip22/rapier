// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {encode} from '../images/jxl/v7/rapier.mjs';
import {deviceAgain} from '../images/jxl/v7/acceleration.mjs';

const SEARCH_SOURCE = readFileSync(new URL('../images/jxl/photo-whole-search.mjs', import.meta.url), 'utf8');
const bytesOf = r => r instanceof Uint8Array ? r : r.bytes;
const sha256 = r => createHash('sha256').update(bytesOf(r)).digest('hex');

function assertE8Contract({source, busy7, busy8, headroom7, headroom8, defaultOut, faultCpuOut, requiredCode}) {
	assert.match(source, /const E8_HEADROOM_MIN = 0\.20,\s*E8_EARN_NUM = 99,\s*E8_EARN_DEN = 100;/);
	assert.match(source, /const (?:smoothShare = blockSmoothShare\(data,\s*width,\s*height\);\s*const headroom = smoothShare|headroom = blockSmoothShare\(data,\s*width,\s*height\)) - large7;/);
	assert.match(source, /(?:const tryE8Search = |if \()e7Passed && headroom >= E8_HEADROOM_MIN/);
	assert.match(source, /const e7Now = e7Passed && (?:!tryE8Search|headroom < E8_HEADROOM_MIN) && prepared\.quantFamily === undefined;/);

	assert.equal(sha256(busy8), sha256(busy7), 'busy photo at effort 8 must write effort 7 exact file');
	assert.ok(bytesOf(headroom8).length <= bytesOf(headroom7).length, 'headroom photo at effort 8 must never exceed effort 7 size');
	assert.equal(sha256(defaultOut), sha256(headroom8), 'default mode without GPU writes exact CPU file');
	assert.equal(faultCpuOut, 'cpu-exact-bytes', 'default mode device fault falls back to CPU');
	assert.equal(requiredCode, 'JXL_WEBGPU', "webgpu: 'required' refuses on device fault or missing GPU");
}

test('Effort 8 runs headroom gate first, writes effort 7 exact file on busy photos, and honors CPU fallback vs required refusal', async () => {
	const W = 264, H = 264;
	const busy = new Uint8Array(W * H * 4);
	let seed = 0x12345678;
	for (let i = 0; i < W * H; i++) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		busy[i * 4] = seed & 255;
		busy[i * 4 + 1] = (seed >>> 8) & 255;
		busy[i * 4 + 2] = (seed >>> 16) & 255;
		busy[i * 4 + 3] = 255;
	}

	const smooth = new Uint8Array(W * H * 4);
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) {
			const o = (y * W + x) * 4;
			if (y < Math.floor(H * 0.75)) {
				smooth[o] = Math.round(36 + 110 * (y / H));
				smooth[o + 1] = Math.round(88 + 105 * (x / W));
				smooth[o + 2] = 212;
			} else {
				const v = ((x * 37 ^ y * 91) & 127) + 60;
				smooth[o] = v;
				smooth[o + 1] = (v * 3) & 255;
				smooth[o + 2] = 92;
			}
			smooth[o + 3] = 255;
		}
	}

	const busy7 = await encode({data: busy, width: W, height: H}, {effort: 7, fidelity: {quality: 90}, webgpu: false});
	const busy8 = await encode({data: busy, width: W, height: H}, {effort: 8, fidelity: {quality: 90}, webgpu: false});
	const headroom7 = await encode({data: smooth, width: W, height: H}, {effort: 7, fidelity: {quality: 90}, webgpu: false});
	const headroom8 = await encode({data: smooth, width: W, height: H}, {effort: 8, fidelity: {quality: 90}, webgpu: false});
	const defaultOut = await encode({data: smooth, width: W, height: H}, {effort: 8, fidelity: {quality: 90}});

	const faultStep = async mode => {
		if (mode !== false) throw Object.assign(new Error('simulated device stage fault'), {again: true});
		return 'cpu-exact-bytes';
	};
	const faultCpuOut = await deviceAgain(undefined, faultStep);

	let requiredCode = null;
	try {
		await deviceAgain('required', faultStep);
	} catch (err) {
		requiredCode = err?.code ?? null;
	}
	let missingGpuCode = null;
	try {
		await encode({data: smooth, width: W, height: H}, {effort: 8, fidelity: {quality: 90}, webgpu: 'required'});
	} catch (err) {
		missingGpuCode = err?.code ?? null;
	}
	assert.equal(missingGpuCode, 'JXL_WEBGPU');

	assertE8Contract({
		source: SEARCH_SOURCE,
		busy7,
		busy8,
		headroom7,
		headroom8,
		defaultOut,
		faultCpuOut,
		requiredCode,
	});
});

test('negative control: diverging busy-photo bytes or non-refusing required mode fails', () => {
	assert.throws(
		() => assertE8Contract({
			source: SEARCH_SOURCE,
			busy7: new Uint8Array([1, 2, 3]),
			busy8: new Uint8Array([1, 2, 4]),
			headroom7: new Uint8Array([1, 2, 3]),
			headroom8: new Uint8Array([1, 2]),
			defaultOut: new Uint8Array([1, 2]),
			faultCpuOut: 'cpu-exact-bytes',
			requiredCode: 'JXL_WEBGPU',
		}),
		/busy photo at effort 8 must write effort 7 exact file/,
	);
	assert.throws(
		() => assertE8Contract({
			source: SEARCH_SOURCE,
			busy7: new Uint8Array([1, 2, 3]),
			busy8: new Uint8Array([1, 2, 3]),
			headroom7: new Uint8Array([1, 2, 3]),
			headroom8: new Uint8Array([1, 2]),
			defaultOut: new Uint8Array([1, 2]),
			faultCpuOut: 'cpu-exact-bytes',
			requiredCode: 'OK',
		}),
		/webgpu: 'required' refuses/,
	);
});
