// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {encode as rapierEncode} from '../images/jxl/v7/rapier.mjs';
import {encode as maxEncode} from '../images/jxl/v7/max.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makePhoto(width = 16, height = 16) {
	const data = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		data[i * 4] = (i * 19) & 255;
		data[i * 4 + 1] = (100 + i * 7) & 255;
		data[i * 4 + 2] = (220 - i * 11) & 255;
		data[i * 4 + 3] = 255;
	}
	return {width, height, data};
}

export async function probeRapierEffortWindow(encodeFn, pic, efforts = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
	const lossyAccepted = [], lossyRefused = [];
	for (const effort of efforts) {
		try {
			const res = await encodeFn({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: {quality: 88}, effort});
			if (res?.bytes?.length > 0) lossyAccepted.push(effort);
		} catch {
			lossyRefused.push(effort);
		}
	}
	return {lossyAccepted, lossyRefused};
}

test('permanent shape: rapier carries efforts 6-9 lossy (and 2-9 exact, leaving effort 1 out), while max carries every still feature efforts 1-10', async () => {
	const [rapierSrc, maxSrc] = await Promise.all([
		readFile(resolve(repoRoot, 'images/jxl/v7/rapier.mjs'), 'utf8'),
		readFile(resolve(repoRoot, 'images/jxl/v7/max.mjs'), 'utf8'),
	]);
	assert.match(rapierSrc, /const NAME\s*=\s*'rapier-jxl\/rapier'/);
	assert.match(maxSrc, /fullEntry\('rapier-jxl\/max'/);

	const pic = makePhoto();
	const rapierWindow = await probeRapierEffortWindow(rapierEncode, pic);
	assert.deepEqual(rapierWindow.lossyAccepted, [6, 7, 8, 9], 'rapier module accepts lossy efforts 6, 7, 8, and 9');
	assert.deepEqual(rapierWindow.lossyRefused, [1, 2, 3, 4, 5, 10], 'rapier module leaves out effort 1, lossy 2-5, and effort 10');

	await assert.rejects(
		() => rapierEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: 'exact', effort: 1}),
		err => /^JXL_(?:UNSUPPORTED|OPTIONS)$/.test(err?.code || '') && /jpegxl\/max/.test(err.message)
	);
	const exact2 = await rapierEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: 'exact', effort: 2});
	assert.ok(exact2.bytes.length > 0);

	const maxE1 = await maxEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: {quality: 88}, effort: 1});
	const maxProg = await maxEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: {quality: 88}, effort: 7, progressive: true});
	const maxE10 = await maxEncode({width: 8, height: 8, data: pic.data.slice(0, 8 * 8 * 4)}, {fidelity: 'exact', effort: 10});
	assert.ok(maxE1.bytes.length > 0 && maxProg.bytes.length > 0 && maxE10.bytes.length > 0);

	await assert.rejects(
		() => rapierEncode({width: pic.width, height: pic.height, data: pic.data.slice()}, {fidelity: {quality: 88}, effort: 7, progressive: true}),
		err => err?.code === 'JXL_UNSUPPORTED' && /jpegxl\/max/.test(err.message)
	);
});

test('negative control: probeRapierEffortWindow detects un-trimmed lossy efforts 1-5', async () => {
	const pic = makePhoto(12, 12);
	const untrimmed = await probeRapierEffortWindow(maxEncode, pic, [1, 3, 5, 6, 7]);
	assert.notDeepEqual(untrimmed.lossyAccepted, [6, 7]);
});
