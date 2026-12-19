// SPDX-License-Identifier: AGPL-3.0-only
import {getStroke} from './freehand.mjs';

const PEN_SIZE = 9;
const PEN_OPTIONS = Object.freeze({ thinning: 0.6, smoothing: 0.5, streamline: 0.5, last: true });
const PEN_TAPER = 2;
export const SIGNING_PEN_SIZE = 6;
export const SIGNING_PEN_OPTIONS = Object.freeze({ thinning: 0.35, smoothing: 0.5, streamline: 0.42, last: true });
export const FINE_PEN_OPTIONS = Object.freeze({ thinning: 0.15, smoothing: 0.5, streamline: 0.42, last: true });
export const DRAW_PENS = Object.freeze({
	ink: Object.freeze({ size: PEN_SIZE, taper: PEN_TAPER, options: PEN_OPTIONS }),
	writing: Object.freeze({ size: 3, taper: 0, options: SIGNING_PEN_OPTIONS }),
	fine: Object.freeze({ size: 2, taper: 0, options: FINE_PEN_OPTIONS }),
});
const PRESSURE_VARIANCE = 0.05;
const fmt = n => (Math.round(n * 100) / 100).toString();

function outlinePath(points) {
	const len = points && points.length;
	if (!len || len < 4) return '';
	const mid = (a, b) => fmt((a + b) / 2);
	let a = points[0], b = points[1];
	const c = points[2];
	let d = 'M' + fmt(a[0]) + ',' + fmt(a[1]) +
		' Q' + fmt(b[0]) + ',' + fmt(b[1]) + ' ' + mid(b[0], c[0]) + ',' + mid(b[1], c[1]) + ' T';
	for (let i = 2, max = len - 1; i < max; i++) {
		a = points[i]; b = points[i + 1];
		d += mid(a[0], b[0]) + ',' + mid(a[1], b[1]) + ' ';
	}
	return d + 'Z';
}

export function strokeHasPressure(pts, pointerType = '') {
	if (!pts || pts.length < 3) return false;
	let min = Infinity, max = -Infinity, real = false;
	for (const p of pts) {
		const v = p.length > 3 ? p[3] : null;
		if (typeof v !== 'number' || !(v >= 0)) return false;
		if (v < min) min = v;
		if (v > max) max = v;
		if (v > 0 && Math.abs(v - 0.5) > 1e-4 && (pointerType === 'pen' || (!pointerType && v < 1))) real = true;
	}
	return max - min > PRESSURE_VARIANCE || (real && (!pointerType || pointerType === 'pen'));
}

function spreadClock(pts) {
	const t = pts.map(p => p[2]);
	for (let a = 1; a < t.length;) {
		let b = a;
		while (b + 1 < t.length && t[b + 1] === t[a]) b++;
		if (b > a) {
			const step = i => Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
			let total = 0, run = 0;
			for (let i = a; i <= b; i++) total += step(i);
			for (let i = a; i < b; i++) { run += step(i); t[i] = t[a - 1] + (t[b] - t[a - 1]) * (total ? run / total : (i - a + 1) / (b - a + 1)); }
		}
		a = b + 1;
	}
	return t;
}

export function penPath(pts, {size, pen, signing = false, last = true, fixedPressure = null, streamline, cutStart = false, cutEnd = false, pointerType = ''} = {}) {
	if (!pts || pts.length < 2) return '';
	const preset = !signing && pen && Object.hasOwn(DRAW_PENS, pen) ? DRAW_PENS[pen] : DRAW_PENS.ink;
	const options = signing ? SIGNING_PEN_OPTIONS : preset.options;
	const fixed = typeof fixedPressure === 'number';
	const pressured = !fixed && strokeHasPressure(pts, pointerType);
	const nib = size || (signing ? SIGNING_PEN_SIZE : preset.size);
	let length = 0;
	for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
	const taper = signing || !preset.taper || length < nib ? 0 : nib * preset.taper;
	const clocked = !fixed && pts.at(-1)[2] > pts[0][2] && pts.every((p, i) => Number.isFinite(p[2]) && (!i || p[2] >= pts[i - 1][2]));
	let pressure = .5;
	const clock = clocked && !pressured && length >= nib ? spreadClock(pts) : null;
	const input = pts.map((p, i) => {
		if (fixed) return [p[0], p[1], fixedPressure];
		if (pressured) return [p[0], p[1], p[3]];
		if (!clocked || length < nib) return [p[0], p[1]];
		if (i) {
			const previous = pts[i - 1], dt = clock[i] - clock[i - 1];
			if (dt > 0) {
				const speed = Math.hypot(p[0] - previous[0], p[1] - previous[1]) / dt;
				const target = 1 - Math.min(1, speed * (1000 / 60) / nib);
				pressure += (target - pressure) * -Math.expm1(-dt / 45);
			}
		}
		return [p[0], p[1], pressure];
	});
	let outline;
	try {
		outline = getStroke(input, { ...options, size: nib, streamline: streamline ?? options.streamline,
			simulatePressure: !fixed && !pressured && !clocked && length >= nib, last: !!last,
			start: { taper: cutStart ? 0 : taper, cap: !cutStart }, end: { taper: cutEnd ? 0 : taper, cap: !cutEnd } });
	} catch (_) { return ''; }
	return outlinePath(outline);
}

export function signingPenPath(pts, options = {}) {
	return penPath(pts, { ...options, signing: true });
}
