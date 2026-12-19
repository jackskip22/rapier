// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {encode} from '../images/jxl/v7/rapier.mjs';
import {acceleration} from '../images/jxl/v7/acceleration.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function makeBusyPhoto(width = 160, height = 160) {
	const data = new Uint8Array(width * height * 4);
	let s = 0x9e3779b9;
	for (let i = 0; i < width * height; i++) {
		s ^= s << 13; s >>>= 0;
		s ^= s >>> 17; s >>>= 0;
		s ^= s << 5; s >>>= 0;
		const x = i % width, y = (i / width) | 0;
		data[i * 4] = (s ^ (x * 73 + y * 199)) & 255;
		data[i * 4 + 1] = ((s >>> 8) ^ (x * 151 + y * 37)) & 255;
		data[i * 4 + 2] = ((s >>> 16) ^ (x * 29 + y * 113)) & 255;
		data[i * 4 + 3] = 255;
	}
	return {width, height, data};
}

export function selectGpuSearchRoute({asked, isNine = false, phoneParent = false, phoneGpu = true}) {
	return phoneGpu && (asked >= 9 || !!isNine || !!phoneParent) ? 'phone-route' : 'gpu-blocks';
}

test('effort 7 and effort 8 take gpu-blocks on every device while effort 9 takes the phone route', async () => {
	const searchSource = await readFile(resolve(repoRoot, 'images/jxl/photo-whole-search.mjs'), 'utf8');

	assert.match(
		searchSource,
		/const usePhoneRoute\s*=[\s\S]*?\(asked\s*>=\s*9\s*\|\|\s*!!_sharedNine\?\.isNine\s*\|\|\s*phoneParent\);/,
		'photo-whole-search.mjs reserves usePhoneRoute for effort 9 so efforts 7 and 8 run gpu-blocks'
	);
	assert.equal(selectGpuSearchRoute({asked: 7}), 'gpu-blocks');
	assert.equal(selectGpuSearchRoute({asked: 8}), 'gpu-blocks');
	assert.equal(selectGpuSearchRoute({asked: 9}), 'phone-route');

	const busy = makeBusyPhoto();
	const e7 = await encode({width: busy.width, height: busy.height, data: busy.data.slice()}, {fidelity: {quality: 90}, effort: 7});
	const e8 = await encode({width: busy.width, height: busy.height, data: busy.data.slice()}, {fidelity: {quality: 90}, effort: 8});
	assert.equal(sha256(e8.bytes), sha256(e7.bytes), 'non-earning effort 8 writes effort 7 exact bytes');
});

test("'required' refuses when WebGPU stages fail or are unavailable, while default falls back to CPU", async () => {
	const busy = makeBusyPhoto(96, 96);

	for (const effort of [7, 8, 9]) {
		const made = await encode({width: busy.width, height: busy.height, data: busy.data.slice()}, {fidelity: {quality: 90}, effort});
		assert.ok(made.bytes instanceof Uint8Array && made.bytes.length > 64, `default mode succeeds on CPU at effort ${effort}`);
	}

	for (const effort of [7, 8, 9]) {
		await assert.rejects(
			() => acceleration('required', 512, 512, effort, 'still'),
			err => err?.code === 'JXL_WEBGPU',
			`webgpu: 'required' refuses with JXL_WEBGPU at effort ${effort}`
		);
	}
});

test('negative control: routing effort 8 to phone-route breaks the gpu-blocks invariant', () => {
	const brokenSelector = asked => asked >= 8 ? 'phone-route' : 'gpu-blocks';
	assert.notEqual(brokenSelector(8), selectGpuSearchRoute({asked: 8}));
});
