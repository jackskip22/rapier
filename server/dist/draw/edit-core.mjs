// SPDX-License-Identifier: AGPL-3.0-only
import {_rapierDrawInkView, _rapierDrawSpatial as spatial, _rapierDrawAnchorFrame, _rapierDrawBrushesFor, _rapierDrawArrowRoutePoints, _rapierDrawClamp, _rapierDrawRectPolygon, _rapierDrawResolveBindAnchor, _rapierDrawRouteBBoxFromPoints, _rapierDrawShapeBBoxIn, _rapierDrawShapePaintedBBoxIn, _rapierDrawShapePaintsInk, _rapierDrawShapeStroke, _rapierDrawKeepPoints} from "./core.mjs";
const FRAMES = new Set(['rect', 'paint', 'ornament', 'diamond', 'star', 'hexagon', 'pentagon', 'octagon', 'cylinder', 'subroutine', 'asymmetric']);
const AXES = { x: ['minX', 'maxX'], y: ['minY', 'maxY'] };
const clone = value => structuredClone(value);
const frozenPoints = _rapierDrawKeepPoints;
function fail(code = 'drawing_operation_invalid', field) { throw Object.assign(new RangeError((field ? field + ': ' : '') + (code === 'drawing_locked' ? 'Unlock the selected drawing first' : code === 'drawing_geometry_limit' ? 'Drawing exceeds its coordinate range' : code === 'drawing_work_limit' ? 'Drawing operation exceeds its work limit' : code === 'drawing_border_inactive' ? 'A border needs a solid shape in the Ink look, not an as-drawn stroke' : code === 'drawing_border_invalid' ? 'Choose a border color from the palette or use #RRGGBB' : 'Invalid drawing operation')), { code, ...(field ? { field } : {}) }); }
function pointOK(p) { if (!spatial(p[0]) || !spatial(p[1])) fail('drawing_geometry_limit'); return p; }
function geomOK(g) {
	if (!g) return g;
	for (const [key, value] of Object.entries(g)) {
		if (key === 'p') value.forEach(pointOK);
		else if (typeof value === 'number' && (!Number.isFinite(value) || !['rot', 'a0', 'a1'].includes(key) && !spatial(value) || ['r', 'rx', 'ry'].includes(key) && value <= 0)) fail('drawing_geometry_limit');
	}
	return g;
}
function _rapierDrawRotatePt(cx, cy, x, y, angle) {
	const cs = Math.cos(angle), sn = Math.sin(angle), dx = x - cx, dy = y - cy;
	return [cx + dx * cs - dy * sn, cy + dx * sn + dy * cs];
}
function _rapierDrawBindAnchorFor(shape, point, recipe) {
	const f = _rapierDrawAnchorFrame(shape, recipe);
	if (!f) return null;
	const x = point[0] - f.x, y = point[1] - f.y, det = f.ux * f.vy - f.uy * f.vx;
	if (Math.abs(det) < 1e-9) return null;
	return { to: shape.id, ax: _rapierDrawClamp((x * f.vy - y * f.vx) / det, 0, 1), ay: _rapierDrawClamp((y * f.ux - x * f.uy) / det, 0, 1) };
}
function anchorsFor(shape, recipe, point) {
	const anchors = [];
	for (const arrow of recipe.shapes) for (const end of ['start', 'end']) if (arrow.bind?.[end]?.to === shape.id) {
		const p = _rapierDrawResolveBindAnchor(arrow.bind[end], recipe);
		if (p) anchors.push([arrow, end, pointOK(point(p))]);
	}
	return anchors;
}
function replaceAnchors(shape, recipe, anchors) {
	for (const [arrow, end, point] of anchors) {
		const next = _rapierDrawBindAnchorFor(shape, point, recipe);
		if (next) arrow.bind[end] = next; else delete arrow.bind[end];
	}
}
function multiply(a, b) {
	return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}
function inverse(m) {
	const d = m[0] * m[3] - m[1] * m[2];
	if (!d || !Number.isFinite(d)) fail('drawing_geometry_limit');
	const out = [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
	if (!m.concat(out).every(n => Number.isFinite(n) && Math.abs(n) <= 1e12)) fail('drawing_geometry_limit');
	return out;
}
function transformShape(shape, recipe, matrix, preserveGrow = true) {
	const im = inverse(matrix), [a, b, c, d, e, f] = matrix, det = a * d - b * c;
	const grow = preserveGrow && shape.labelGrow && multiply(multiply(matrix, shape.labelGrow), im);
	if (grow) inverse(grow);
	const point = p => [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f];
	const anchors = anchorsFor(shape, recipe, point), stroke = _rapierDrawShapeStroke(shape, recipe);
	const points = stroke?.pts.map(p => pointOK(point(p)).concat(p.slice(2))), g = shape.geom, kind = shape.recognized;
	let geom = g, recognized = kind, bend, curveT, textSize;
	if (g) {
		if (g.p || FRAMES.has(kind)) {
			const frame = g.p || _rapierDrawRectPolygon(g.cx, g.cy, g.w, g.h, g.rot || 0);
			geom = { p: frame.map(point) };
			if (!g.p && det > 0) {
				const cs = Math.cos(g.rot || 0), sn = Math.sin(g.rot || 0), ux = a * cs + c * sn, uy = b * cs + d * sn, vx = c * cs - a * sn, vy = d * cs - b * sn, lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
				if (Math.abs(ux * vx + uy * vy) <= lu * lv * 1e-10) { const center = point([g.cx, g.cy]); const tidy = n => Math.round(n * 1e6) / 1e6; geom = { cx: tidy(center[0]), cy: tidy(center[1]), w: tidy(g.w * lu), h: tidy(g.h * lv), rot: Math.atan2(uy, ux) }; }
			}
			if (g.inner != null) geom.inner = g.inner;
			if (g.points != null) geom.points = g.points;
		} else if (kind === 'line' || kind === 'arrow') {
			const old = shape.route === 'curved' ? _rapierDrawArrowRoutePoints(shape, recipe) : null, a = point([g.x1, g.y1]), b = point([g.x2, g.y2]);
			geom = { x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
			if (shape.route === 'curved' && old && old.length === 3) {
				const c = point(old[1]), dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
				bend = length ? ((c[1] - a[1]) * dx - (c[0] - a[0]) * dy) / (2 * length) : 0;
				curveT = length ? ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / (length * length) : .5;
				if (!spatial(bend) || !spatial(curveT)) fail('drawing_geometry_limit');
			}
		} else {
			const center = point([g.cx, g.cy]);
			if (kind === 'text') {
				const cs = Math.cos(g.rot || 0), sn = Math.sin(g.rot || 0), ux = a * cs + c * sn, uy = b * cs + d * sn;
				let rot = Math.atan2(uy, ux);
				if (det < 0) rot = ((rot + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2;
				geom = { ...g, cx: center[0], cy: center[1], rot };
				if (g.w) geom.w = g.w * Math.hypot(ux, uy);
				const xx = a * a + c * c, yy = b * b + d * d, xy = a * b + c * d, scale = Math.abs(det) / Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2);
				if (Math.abs(scale - 1) > 1e-12) textSize = _rapierDrawClamp((shape.textSize || 24) * scale, 6, 512);
			} else if (kind === 'arc') {
				const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
				if (Math.abs(sx - sy) > Math.max(sx, sy) * 1e-10 || Math.abs(a * c + b * d) > sx * sy * 1e-10) fail();
				const cs = Math.cos(g.a0), sn = Math.sin(g.a0), a0 = Math.atan2(b * cs + d * sn, a * cs + c * sn);
				geom = { cx: center[0], cy: center[1], r: g.r * sx, a0, a1: a0 + (g.a1 - g.a0) * Math.sign(det) };
			} else {
				const rx = g.r ?? g.rx, ry = g.r ?? g.ry, cs = Math.cos(g.rot || 0), sn = Math.sin(g.rot || 0);
				const ux = rx * (a * cs + c * sn), uy = rx * (b * cs + d * sn), vx = ry * (c * cs - a * sn), vy = ry * (d * cs - b * sn), lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
				let major = lu, minor = lv, rot = Math.atan2(uy, ux);
				if (Math.abs(ux * vx + uy * vy) > lu * lv * 1e-10) {
					const xx = ux * ux + vx * vx, yy = uy * uy + vy * vy, xy = ux * uy + vx * vy;
					major = Math.sqrt((xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2); minor = Math.abs(ux * vy - uy * vx) / major; rot = Math.atan2(2 * xy, xx - yy) / 2;
				} else if (det < 0) rot = ((rot + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2;
				if (kind === 'circle' && Math.abs(major - minor) <= major * 1e-12) geom = { cx: center[0], cy: center[1], r: major, rot };
				else { recognized = 'ellipse'; geom = { cx: center[0], cy: center[1], rx: major, ry: minor, rot }; }
			}
		}
	}
	geomOK(geom);
	if (shape.recognized !== recognized && shape.brush && !_rapierDrawBrushesFor(recognized, shape.stroke != null).includes(shape.brush)) shape.brush = 'ink';
	shape.geom = geom; shape.recognized = recognized;
	if (points) stroke.pts = frozenPoints(points);
	if (bend != null) { shape.bend = bend; shape.curveT = curveT; }
	if (textSize != null) shape.textSize = textSize;
	if (grow) shape.labelGrow = grow;
	replaceAnchors(shape, recipe, anchors);
	return shape;
}
function rotationMatrix(cx, cy, angle) {
	const cs = Math.cos(angle), sn = Math.sin(angle);
	return [cs, sn, -sn, cs, cx - cs * cx + sn * cy, cy - sn * cx - cs * cy];
}
function _rapierDrawRotateShape(shape, recipe, cx, cy, angle) {
	return transformShape(shape, recipe, rotationMatrix(cx, cy, angle));
}
function contentBox(recipe) { return union(recipe.shapes.map(shape => _rapierDrawShapePaintedBBoxIn(shape, recipe))); }
function contentTiltBox(recipe) {
	if (recipe.frame) { const { x, y, w, h } = recipe.frame; return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; }
	if (recipe.effect?.strength || recipe.shapes.some(shape => shape.effect?.strength)) {
		const view = _rapierDrawInkView(recipe);
		if (!view) return null;
		const { x, y, w, h } = view;
		return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
	}
	const box = contentBox(recipe);
	if (!box) return null;
	const theta = ((recipe.angle || 0) % 360) * Math.PI / 180;
	const pivot = [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
	const local = theta ? _rapierDrawLocalSelectionBox(recipe, recipe.shapes.map(shape => shape.id), theta, pivot) : box;
	if (!local) return null;
	const corners = [[local.minX, local.minY], [local.maxX, local.minY], [local.maxX, local.maxY], [local.minX, local.maxY]];
	if (!theta) return corners;
	const cs = Math.cos(theta), sn = Math.sin(theta), [px, py] = pivot;
	return corners.map(([x, y]) => [px + (x - px) * cs - (y - py) * sn, py + (x - px) * sn + (y - py) * cs]);
}
function _rapierDrawLocalShapeBBox(shape, recipe, theta, pivot) {
	if (shape.geom && !_rapierDrawShapePaintsInk(shape, recipe) && (shape.recognized === 'line' || shape.recognized === 'arrow')) {
		const pts = _rapierDrawArrowRoutePoints(shape, recipe);
		if (pts) return _rapierDrawRouteBBoxFromPoints(pts.map(p => _rapierDrawRotatePt(pivot[0], pivot[1], p[0], p[1], -theta)), shape.route === 'curved');
	}
	const scene = { ...recipe, shapes: [], strokes: recipe.strokes.map(stroke => stroke ? { pts: stroke.pts.map(p => p.slice()) } : stroke) };
	const copy = clone(shape); _rapierDrawRotateShape(copy, scene, pivot[0], pivot[1], -theta); return _rapierDrawShapeBBoxIn(copy, scene);
}
function _rapierDrawLocalSelectionBox(recipe, ids, theta, pivot) {
	const wanted = new Set(ids), shapes = recipe.shapes.filter(shape => wanted.has(shape.id));
	if (!theta) return union(shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe)));
	return union(shapes.map(shape => _rapierDrawLocalShapeBBox(shape, recipe, theta, pivot)));
}
function union(boxes) {
	if (!boxes.length) return null;
	return { minX: Math.min(...boxes.map(b => b.minX)), maxX: Math.max(...boxes.map(b => b.maxX)), minY: Math.min(...boxes.map(b => b.minY)), maxY: Math.max(...boxes.map(b => b.maxY)) };
}
export {FRAMES, AXES, clone, frozenPoints, fail, pointOK, geomOK, _rapierDrawRotatePt, _rapierDrawBindAnchorFor, anchorsFor, replaceAnchors, multiply, inverse, transformShape, rotationMatrix, _rapierDrawRotateShape, contentBox, contentTiltBox, _rapierDrawLocalShapeBBox, _rapierDrawLocalSelectionBox, union};
