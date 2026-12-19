// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {penPath, signingPenPath, SIGNING_PEN_SIZE, SIGNING_PEN_OPTIONS} from '../draw/pen-path.mjs';

function parseOutlineCoords(d) {
	const coords = [];
	for (const match of d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)) {
		coords.push([Number(match[1]), Number(match[2])]);
	}
	return coords;
}

function thicknessAtX(coords, xTarget) {
	const ys = [];
	for (let i = 0; i < coords.length; i++) {
		const [x0, y0] = coords[i];
		const [x1, y1] = coords[(i + 1) % coords.length];
		if ((x0 <= xTarget && x1 >= xTarget) || (x1 <= xTarget && x0 >= xTarget)) {
			const dx = x1 - x0;
			const t = Math.abs(dx) < 1e-6 ? 0.5 : (xTarget - x0) / dx;
			ys.push(y0 + t * (y1 - y0));
		}
	}
	if (ys.length < 2) return 0;
	return Math.max(...ys) - Math.min(...ys);
}

test('signing pen parameters keep moderate width variation and rounded marker ends', () => {
	assert.equal(SIGNING_PEN_SIZE, 6);
	assert.ok(SIGNING_PEN_OPTIONS.thinning > 0 && SIGNING_PEN_OPTIONS.thinning < 0.6, 'thinning turned down from 0.6 but not off');
	assert.equal(SIGNING_PEN_OPTIONS.thinning, 0.35);
	assert.equal(SIGNING_PEN_OPTIONS.streamline, 0.42);
	assert.equal(SIGNING_PEN_OPTIONS.smoothing, 0.5);

	const stroke = [];
	let t = 0;
	for (let x = 10; x <= 175; x += 3) {
		const speed = x < 45 ? 0.14 : 1.45;
		stroke.push([x, 50, Math.round(t * 10) / 10]);
		t += 3 / speed;
	}

	const regular = penPath(stroke, {size: 8});
	const signing = signingPenPath(stroke, {size: 8});
	assert.equal(signing, penPath(stroke, {size: 8, signing: true}));
	assert.ok(regular.startsWith('M') && regular.endsWith('Z'));
	assert.ok(signing.startsWith('M') && signing.endsWith('Z'));
	assert.notEqual(signing, regular);

	const regPts = parseOutlineCoords(regular);
	const sigPts = parseOutlineCoords(signing);

	const regTipWidth = thicknessAtX(regPts, 173);
	const sigTipWidth = thicknessAtX(sigPts, 173);
	assert.ok(sigTipWidth > regTipWidth * 2.2, `signing tip (${sigTipWidth}) should be rounded and wider than tapered pen tip (${regTipWidth})`);
	assert.ok(sigTipWidth > 3.5, `signing marker end (${sigTipWidth}) has substantial rounded diameter`);

	const sigSlowWidth = thicknessAtX(sigPts, 28);
	const sigFastWidth = thicknessAtX(sigPts, 130);
	const regFastWidth = thicknessAtX(regPts, 130);
	assert.ok(sigSlowWidth > sigFastWidth + 0.4, `signing pen preserves natural width variation (${sigSlowWidth} > ${sigFastWidth})`);
	assert.ok(sigFastWidth > regFastWidth + 0.4, `signing pen avoids excessive thinning on fast flourishes (${sigFastWidth} > ${regFastWidth})`);
});

test('short signature dabs (periods and i-dots) and pressure-sensitive stylus strokes render cleanly', () => {
	const dot = [[40, 40, 100], [41.1, 40.6, 114]];
	const dotD = signingPenPath(dot);
	assert.ok(dotD.startsWith('M') && dotD.endsWith('Z'), 'short dot produces closed filled path');

	const stylus = [
		[20, 60, 0, 0.3],
		[45, 35, 16, 0.75],
		[75, 55, 32, 0.45],
		[110, 48, 48, 0.25],
	];
	const stylusD = signingPenPath(stylus);
	assert.ok(stylusD.startsWith('M') && stylusD.endsWith('Z'));
	assert.equal(signingPenPath([]), '');
	assert.equal(signingPenPath([[10, 10]]), '');
});
