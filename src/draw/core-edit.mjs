// SPDX-License-Identifier: AGPL-3.0-only
import {_rapierDrawArrowHitPolyline, _rapierDrawClamp, _rapierDrawClosestOnSeg, _rapierDrawDist, _rapierDrawTextLayout, _rapierDrawWorkCount} from "./core.mjs";
function _rapierDrawRDPWeighted(points, eps, channels) {
	if (points.length < 3) return points.slice();
	const keep = new Uint8Array(points.length), stack = [0, points.length - 1];
	let work = 0;
	keep[0] = keep[points.length - 1] = 1;
	while (stack.length) {
		const end = stack.pop(), start = stack.pop();
		if (end - start < 2) continue;
		work = _rapierDrawWorkCount(work + end - start - 1, 4194304);
		const p1 = points[start], p2 = points[end];
		const dx = p2[0] - p1[0], dy = p2[1] - p1[1], len = Math.hypot(dx, dy) || 1e-6;
		let maxD = -1, index = start;
		for (let i = start + 1; i < end; i++) {
			const p = points[i], t = (i - start) / (end - start);
			let d = Math.abs(dy * p[0] - dx * p[1] + p2[0] * p1[1] - p2[1] * p1[0]) / len;
			for (const [idx, weight] of channels || []) {
				const v = p[idx], v1 = p1[idx], v2 = p2[idx];
				if (typeof v !== 'number' || typeof v1 !== 'number' || typeof v2 !== 'number') continue;
				const chanD = Math.abs(v - (v1 + (v2 - v1) * t)) * weight;
				if (chanD > d) d = chanD;
			}
			if (d > maxD) { maxD = d; index = i; }
		}
		if (maxD > eps) { keep[index] = 1; stack.push(start, index, index, end); }
	}
	return points.filter((point, index) => keep[index]);
}
function _rapierDrawLabelFraction(shape, recipe, point) {
	const path = _rapierDrawArrowHitPolyline(shape, recipe);
	if (!path || path.length < 2) return .5;
	let total = 0, best = Infinity, distance = 0;
	for (let i = 1; i < path.length; i++) {
		const a = path[i - 1], b = path[i], q = _rapierDrawClosestOnSeg(point, a, b), error = _rapierDrawDist(point, q), length = _rapierDrawDist(a, b);
		if (error < best) { best = error; distance = total + _rapierDrawDist(a, q); }
		total += length;
	}
	const range = _rapierDrawTextLayout(shape, recipe).labelRange;
	return _rapierDrawClamp(total ? distance / total : .5, range[0], range[1]);
}
export {_rapierDrawRDPWeighted, _rapierDrawLabelFraction};
