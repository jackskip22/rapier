// SPDX-License-Identifier: AGPL-3.0-only
import {AXES, fail, selectionIds, union, unitsFor} from "./edit.mjs";
const SNAP_CACHE = new WeakMap();
function snapMove(recipe, ids, dx, dy, tolerance, solo = false) {
	if (![dx, dy, tolerance].every(Number.isFinite) || tolerance < 0) fail();
	const key = (solo ? 1 : 0) + ':' + (ids.length > 64 ? ids.length + ':' + ids[0] + ':' + ids.at(-1) : ids.join());
	let map = SNAP_CACHE.get(recipe), hit = map?.get(key);
	if (!hit) {
		const expanded = selectionIds(recipe, ids, false, solo), selected = new Set(expanded), box = union(unitsFor(recipe, expanded, true, solo).map(u => u.box));
		hit = { box, units: box ? unitsFor(recipe, recipe.shapes.filter(s => !s.hidden && !selected.has(s.id) && !Object.values(s.bind || {}).some(a => selected.has(a.to))).map(s => s.id), true, solo) : [] };
		if (!map) SNAP_CACHE.set(recipe, map = new Map()); else if (map.size > 8) map.clear();
		map.set(key, hit);
	}
	const { box, units } = hit, chosen = [];
	if (!box) return { dx, dy, guides: [] };
	for (const axis of ['x', 'y']) {
		const [lo, hi] = AXES[axis], [clo, chi] = AXES[axis === 'x' ? 'y' : 'x'], offset = axis === 'x' ? dx : dy;
		let best;
		for (const unit of units) for (const t of [.5, 0, 1]) for (const u of [.5, 0, 1]) {
			const at = unit.box[lo] + (unit.box[hi] - unit.box[lo]) * t, delta = at - (box[lo] + (box[hi] - box[lo]) * u + offset);
			if (Math.abs(delta) <= tolerance && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { axis, kind: 'point', at, delta, box: unit.box };
		}
		const row = units.filter(unit => unit.box[clo] < box[chi] && box[clo] < unit.box[chi]);
		if (row.length > 40) { const mid = unit => Math.abs(unit.box[lo] + unit.box[hi] - box[lo] - box[hi]); row.sort((p, q) => mid(p) - mid(q)).length = 40; }
		for (const L of row) for (const R of row) {
			if (L === R) continue;
			const span = R.box[lo] - L.box[hi];
			if (span <= 0) continue;
			const size = box[hi] - box[lo], boxLoNow = box[lo] + offset, boxHiNow = box[hi] + offset;
			if (span < size || boxHiNow <= L.box[hi] || boxLoNow >= R.box[lo]) continue;
			const wantLo = L.box[hi] + (span - size) / 2, delta = wantLo - boxLoNow;
			if (Math.abs(delta) <= tolerance && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { axis, kind: 'gap', delta, L: L.box, R: R.box };
		}
		const size = box[hi] - box[lo], boxLoNow = box[lo] + offset;
		for (const A of row) for (const B of row) {
			if (A === B) continue;
			const gap = B.box[lo] - A.box[hi];
			if (gap <= 0) continue;
			const after = B.box[hi] + gap, before = A.box[lo] - gap - size;
			const dup = Math.abs(after - boxLoNow) <= Math.abs(before - boxLoNow)
				? { side: 'after', want: after, A: A.box, B: B.box }
				: { side: 'before', want: before, A: A.box, B: B.box };
			const delta = dup.want - boxLoNow;
			if (Math.abs(delta) <= tolerance && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { axis, kind: 'gap-dup', delta, side: dup.side, A: dup.A, B: dup.B };
		}
		if (best) { chosen.push(best); if (axis === 'x') dx += best.delta; else dy += best.delta; }
	}
	const guides = chosen.map(guide => {
		const [lo, hi] = AXES[guide.axis], [clo, chi] = AXES[guide.axis === 'x' ? 'y' : 'x'];
		const axisOffset = guide.axis === 'x' ? dx : dy, cross = (box[clo] + box[chi]) / 2 + (guide.axis === 'x' ? dy : dx);
		if (guide.kind === 'gap' || guide.kind === 'gap-dup') {
			const boxLoNow = box[lo] + axisOffset, size = box[hi] - box[lo];
			const marks = guide.kind === 'gap-dup'
				? [ (guide.A[hi] + guide.B[lo]) / 2, guide.side === 'after' ? (guide.B[hi] + boxLoNow) / 2 : (boxLoNow + size + guide.A[lo]) / 2 ]
				: [ (guide.L[hi] + boxLoNow) / 2, (boxLoNow + size + guide.R[lo]) / 2 ];
			return { kind: 'gap', axis: guide.axis, marks: guide.axis === 'x' ? marks.map(m => [m, cross]) : marks.map(m => [cross, m]) };
		}
		return { kind: 'point', axis: guide.axis, at: guide.at, from: Math.min(box[lo] + axisOffset, guide.box[lo]), to: Math.max(box[hi] + axisOffset, guide.box[hi]), mark: guide.axis === 'x' ? [guide.at, cross] : [cross, guide.at] };
	});
	return { dx, dy, guides };
}
function snapResize(recipe, ids, from, next, tolerance, solo = false) {
	if (![tolerance].every(Number.isFinite) || tolerance < 0) fail();
	if (![from, next].every(b => b && [b.minX, b.maxX, b.minY, b.maxY].every(Number.isFinite))) fail();
	const expanded = selectionIds(recipe, ids, false, solo), selected = new Set(expanded);
	if (!from || from.maxX - from.minX < .05 || from.maxY - from.minY < .05) return { next: { ...next }, guides: [] };
	const targets = recipe.shapes.filter(shape => !shape.hidden && !selected.has(shape.id) && !Object.values(shape.bind || {}).some(anchor => selected.has(anchor.to))).map(shape => shape.id);
	const units = unitsFor(recipe, targets, true, solo), out = { minX: next.minX, maxX: next.maxX, minY: next.minY, maxY: next.maxY }, chosen = [];
	for (const axis of ['x', 'y']) {
		const [lo, hi] = AXES[axis];
		const edges = [];
		if (Math.abs(next[lo] - from[lo]) > 1e-8) edges.push(lo);
		if (Math.abs(next[hi] - from[hi]) > 1e-8) edges.push(hi);
		let best;
		for (const edge of edges) for (const unit of units) for (const t of [.5, 0, 1]) {
			const at = unit.box[lo] + (unit.box[hi] - unit.box[lo]) * t, delta = at - next[edge];
			if (Math.abs(delta) <= tolerance && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { axis, edge, at, delta, box: unit.box };
		}
		if (best) {
			const trial = { ...out, [best.edge]: out[best.edge] + best.delta };
			if (trial.maxX - trial.minX >= .05 && trial.maxY - trial.minY >= .05) { out[best.edge] += best.delta; chosen.push(best); }
		}
	}
	const guides = chosen.map(guide => {
		const [lo, hi] = AXES[guide.axis], [clo, chi] = AXES[guide.axis === 'x' ? 'y' : 'x'];
		const cross = (out[clo] + out[chi]) / 2;
		return { kind: 'point', axis: guide.axis, at: guide.at, from: Math.min(out[lo], guide.box[lo]), to: Math.max(out[hi], guide.box[hi]), mark: guide.axis === 'x' ? [guide.at, cross] : [cross, guide.at] };
	});
	return { next: out, guides };
}
export {snapMove, snapResize};
