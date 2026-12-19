// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {
	TWIN_TABLES,
	twinCandidate,
	twinField,
	twinReference,
} from '../images/jxl/meter-cell-twin.mjs';
import {
	exactExp2,
	exactLog2,
	planPyramid25,
	prepareMeter,
	unifiedMeterBands,
} from '../images/jxl/unified-meter.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeDetailedPhoto(width = 96, height = 64) {
	const ref = new Uint8Array(width * height * 4);
	const candA = new Uint8Array(width * height * 4);
	const candB = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			const fine = ((x ^ y) & 1) ? 28 : -28;
			const r = Math.max(0, Math.min(255, ((x * 2 + fine) | 0)));
			const g = Math.max(0, Math.min(255, ((y * 3 - fine) | 0)));
			const b = Math.max(0, Math.min(255, (((x + y) + fine) | 0)));
			ref[i] = r; ref[i + 1] = g; ref[i + 2] = b; ref[i + 3] = 255;
			candA[i] = Math.max(0, r - 2); candA[i + 1] = g; candA[i + 2] = b; candA[i + 3] = 255;
			candB[i] = Math.max(0, Math.min(255, x * 2));
			candB[i + 1] = Math.max(0, Math.min(255, y * 3));
			candB[i + 2] = Math.max(0, Math.min(255, x + y));
			candB[i + 3] = 255;
		}
	}
	return {width, height, ref, candA, candB};
}

export function verifyFullResolutionPyramid(plan, width, height) {
	return Array.isArray(plan?.shapes) && plan.shapes[0]?.[0] === height && plan.shapes[0]?.[1] === width;
}

test('unified meter runs at full resolution (no half-res), supports fewer-reading reuse (keepMasks, views:2, coarse), and uses integer table transducer + Q28 64-bit sums', async () => {
	await prepareMeter();
	const {width, height, ref, candA, candB} = makeDetailedPhoto();

	const plan = planPyramid25(width, height);
	assert.equal(verifyFullResolutionPyramid(plan, width, height), true, 'level 0 of planPyramid25 is full resolution [height, width]');

	const singleA = unifiedMeterBands(width, height, {keepMasks: true, bandRows: height});
	let jodA, jodARewound;
	try {
		singleA.push(0, height, ref, candA);
		jodA = singleA.finish().jod;
		singleA.rewind();
		singleA.push(0, height, ref, candB);
		jodARewound = singleA.finish().jod;
	} finally {
		singleA.release();
	}

	const singleB = unifiedMeterBands(width, height, {bandRows: height});
	let jodB;
	try {
		singleB.push(0, height, ref, candB);
		jodB = singleB.finish().jod;
	} finally {
		singleB.release();
	}
	assert.equal(jodARewound, jodB, 'keepMasks rewound reading matches fresh full reading bit-for-bit');
	assert.ok(jodA > jodB, 'full-resolution meter distinguishes 1px fine-detail preservation from smoothed detail');

	const pair = unifiedMeterBands(width, height, {views: 2, bandRows: height});
	try {
		pair.push(0, height, ref, candA, candB);
		assert.equal(pair.finish(false, 0).jod, jodA, 'two-view reading view 0 matches standalone bit-for-bit');
		assert.equal(pair.finish(false, 1).jod, jodB, 'two-view reading view 1 matches standalone bit-for-bit');
	} finally {
		pair.release();
	}

	const coarse = unifiedMeterBands(width, height, {coarse: true, bandRows: height});
	try {
		coarse.push(0, height, ref, candB);
		const coarseBound = coarse.finish().jod;
		assert.ok(coarseBound >= jodB, 'coarse probe forms an upper JOD bound >= full reading');
	} finally {
		coarse.release();
	}

	const [unifiedSrc, twinSrc] = await Promise.all([
		readFile(resolve(repoRoot, 'images/jxl/unified-meter.mjs'), 'utf8'),
		readFile(resolve(repoRoot, 'images/jxl/meter-cell-twin.mjs'), 'utf8'),
	]);
	assert.doesNotMatch(unifiedSrc.replace(/\/\/.*$/gm, ''), /\bMath\.(?:pow|exp|log|log10|log1p)\b/,
		'unified-meter.mjs avoids host Math.pow/exp/log transcendental drift');
	assert.ok(TWIN_TABLES.logm instanceof Int32Array && TWIN_TABLES.logm.length === 256);
	assert.ok(TWIN_TABLES.expf instanceof Int32Array && TWIN_TABLES.expf.length === 256);
	assert.ok(TWIN_TABLES.soft instanceof Int32Array && TWIN_TABLES.soft.length === 4097);
	assert.ok(TWIN_TABLES.asym instanceof Int32Array && TWIN_TABLES.asym.length === 1025);
	assert.match(twinSrc, /Q28/, 'meter-cell-twin documents Q28 cell energy sums');

	for (const v of [0.125, 0.5, 1, 2.5, 19.75, 128]) {
		assert.ok(Math.abs(exactExp2(exactLog2(v)) - v) / v < 1e-13);
	}
	const twinRef = twinReference(ref, width, height);
	const cellsA = twinCandidate(twinRef, candA);
	const cellsB = twinCandidate(twinRef, candB);
	const fieldA = twinField(twinRef, cellsA);
	const fieldB = twinField(twinRef, cellsB);
	const sumField = arr => arr.reduce((acc, v) => acc + v, 0);
	assert.ok(sumField(fieldB) > sumField(fieldA) && sumField(fieldA) > 0, 'integer transducer twin ranks distorted candidate higher loss');
});

test('negative control: verifyFullResolutionPyramid rejects half-resolution level 0', () => {
	assert.equal(verifyFullResolutionPyramid({shapes: [[32, 48], [16, 24]]}, 96, 64), false);
});
