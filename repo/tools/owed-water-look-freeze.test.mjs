// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {ACCEPTED, LOOK_TOLERANCE, decodePng, lookDifference, lookPasses} from './water-look.mjs';
import {LOOK_ALL_STROKES} from './water-look-strokes.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Water freeze guards rendered pixel look across all 27 accepted strokes rather than source-code hashes', () => {
	assert.equal(LOOK_ALL_STROKES.length, 27);
	assert.deepEqual(LOOK_TOLERANCE, {channel: 6, share: 0.005, mean: 0.6});

	const cropsPath = join(ACCEPTED, 'crops.json');
	assert.equal(existsSync(cropsPath), true, 'accepted crops.json exists');
	const crops = JSON.parse(readFileSync(cropsPath, 'utf8')).crops;

	for (const stroke of LOOK_ALL_STROKES) {
		const pngPath = join(ACCEPTED, stroke.id + '.png');
		assert.equal(existsSync(pngPath), true, `accepted baseline ${stroke.id}.png exists`);
		assert.ok(Array.isArray(crops[stroke.id]) && crops[stroke.id].length === 4, `crop box for ${stroke.id} exists`);
		const head = readFileSync(pngPath);
		assert.equal(head[0], 0x89);
		assert.equal(head.toString('ascii', 1, 4), 'PNG');
	}

	const sample = decodePng(readFileSync(join(ACCEPTED, 'filbert-50-slow.png')));
	assert.equal(lookPasses(lookDifference(sample, sample)), true);

	const refactoredRender = {width: sample.width, height: sample.height, data: new Uint8Array(sample.data)};
	for (let i = 0; i < refactoredRender.data.length; i += 40) {
		refactoredRender.data[i] = Math.min(255, refactoredRender.data[i] + 1);
	}
	assert.equal(lookPasses(lookDifference(sample, refactoredRender)), true, 'code refactor painting within tolerance passes');

	const alteredLook = {width: sample.width, height: sample.height, data: new Uint8Array(sample.data)};
	const totalPixels = sample.width * sample.height;
	const changedPixels = Math.ceil(totalPixels * 0.03);
	for (let p = 0; p < changedPixels; p++) {
		alteredLook.data[p * 4] = (alteredLook.data[p * 4] + 40) % 256;
	}
	assert.equal(lookPasses(lookDifference(sample, alteredLook)), false, 'visible change to painted output fails lookPasses');

	const waterLookSrc = readFileSync(resolve(repoRoot, 'tools/water-look.mjs'), 'utf8');
	assert.doesNotMatch(waterLookSrc, /createHash\(['"]sha256['"]\)/, 'water-look compares rendered pixels, never source hashes');
	assert.equal(existsSync(resolve(repoRoot, 'ios/Watercolor/Native/WatercolorStudio.swift')), true);
});
