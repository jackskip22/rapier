// SPDX-License-Identifier: AGPL-3.0-only
export const AGENT_PAINT_LIMITS = Object.freeze({strokes: 32, points: 1024, total: 4096, side: 2048});
export const PAINT_REPLAY_MAX_BYTES = 8 * 1024 * 1024;
export const WATER_GPU_MAX_BYTES = 384 * 1024 * 1024;

export function storedPaintPointCount(points) {
	const [first, next] = points;
	return points.length - Number(Array.isArray(first) && Array.isArray(next) && first.length === next.length &&
		first.every((value, index) => value === next[index]));
}

export function layerMap(target, side = AGENT_PAINT_LIMITS.side) {
	const geom = target?.geom, px = target?.paint?.px, scale = target?.paint?.scale;
	if (!geom || !Array.isArray(px) || px.length !== 2 || !px.every(n => Number.isInteger(n) && n > 0 && n <= side) || px[0] * px[1] > 12000000 || !(Number.isFinite(scale) && scale > 0 && scale <= 16)) return null;
	let corners = geom.p;
	if (!corners) {
		if (![geom.cx, geom.cy, geom.w, geom.h, geom.rot ?? 0].every(Number.isFinite) || geom.w <= 0 || geom.h <= 0) return null;
		const a = (geom.rot || 0) * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
		corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [geom.cx + x * geom.w / 2 * cs - y * geom.h / 2 * sn, geom.cy + x * geom.w / 2 * sn + y * geom.h / 2 * cs]);
	}
	if (!Array.isArray(corners) || corners.length !== 4 || !corners.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) return null;
	const [c0, c1, c2, c3] = corners, ux = (c1[0] - c0[0]) / px[0], uy = (c1[1] - c0[1]) / px[0], vx = (c3[0] - c0[0]) / px[1], vy = (c3[1] - c0[1]) / px[1], det = ux * vy - uy * vx;
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12 || Math.hypot(c2[0] - c1[0] - c3[0] + c0[0], c2[1] - c1[1] - c3[1] + c0[1]) > 1e-6) return null;
	return {px, scale, at: (x, y) => [c0[0] + x * ux + y * vx, c0[1] + x * uy + y * vy],
		local: ([x, y, ...rest]) => [((x - c0[0]) * vy - (y - c0[1]) * vx) / det / scale, ((y - c0[1]) * ux - (x - c0[0]) * uy) / det / scale, ...rest]};
}

export function paintReplayFits(history) {
	try {
		const json = JSON.stringify(history);
		if (typeof json === 'string' && json.length > PAINT_REPLAY_MAX_BYTES) return false;
		if (typeof json === 'string' && json.length * 3 <= PAINT_REPLAY_MAX_BYTES) return true;
		return new TextEncoder().encode(json).byteLength <= PAINT_REPLAY_MAX_BYTES;
	}
	catch (_) { return false; }
}
