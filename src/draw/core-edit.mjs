// SPDX-License-Identifier: AGPL-3.0-only
import {
	RAPIER_DRAW_VERSION,
	_rapierDrawAdmitRecipe,
	_rapierDrawArrowHitPolyline,
	_rapierDrawBuildSVG,
	_rapierDrawClamp,
	_rapierDrawClosestOnSeg,
	_rapierDrawDist,
	_rapierDrawIsClosedStroke,
	_rapierDrawNibLevel,
	_rapierDrawPointInPolygon,
	_rapierDrawRDPClosed,
	_rapierDrawReadRecipeFromSVGText,
	_rapierDrawRectPolygon,
	_rapierDrawShapeBBoxIn,
	_rapierDrawShapeInk,
	_rapierDrawShapePolygon,
	_rapierDrawShapePolyline,
	_rapierDrawTextLayout,
	_rapierDrawValidRaster,
	_rapierDrawWorkCount,
} from "./core.mjs";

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


const _ornamentLocalCache = new WeakMap();

function _parseOrnamentCommands(ornament) {
	if (!ornament || typeof ornament.d !== 'string') return null;
	const cached = _ornamentLocalCache.get(ornament);
	if (cached && cached.d === ornament.d && cached.w === ornament.w && cached.h === ornament.h) return cached;
	const ow = ornament.w || 1, oh = ornament.h || 1, d = ornament.d;
	const tokens = d.match(/[Mlcz]|-?\d+(?:\.\d+)?/g);
	if (!tokens) return null;
	const subpaths = [];
	let cur = null, x = 0, y = 0, sx = 0, sy = 0, i = 0, cmd = '';
	while (i < tokens.length) {
		const tok = tokens[i];
		if (tok === 'M' || tok === 'l' || tok === 'c' || tok === 'z') {
			cmd = tok; i++;
			if (cmd === 'z') {
				if (cur && cur.pts.length >= 2) {
					cur.closed = true;
					const last = cur.pts[cur.pts.length - 1];
					if (Math.hypot(last[0] - cur.pts[0][0], last[1] - cur.pts[0][1]) > 1e-6) cur.pts.push([cur.pts[0][0], cur.pts[0][1]]);
				}
				x = sx; y = sy; cmd = '';
			}
			continue;
		}
		if (cmd === 'M') {
			if (i + 1 >= tokens.length) break;
			x = Number(tokens[i++]); y = Number(tokens[i++]);
			sx = x; sy = y;
			cur = {pts: [[x / ow, y / oh]], segs: [], start: [x / ow, y / oh], closed: false};
			subpaths.push(cur);
			cmd = 'l';
		} else if (cmd === 'l' && cur) {
			if (i + 1 >= tokens.length) break;
			x += Number(tokens[i++]); y += Number(tokens[i++]);
			const p = [x / ow, y / oh];
			cur.pts.push(p);
			cur.segs.push({kind: 'l', to: p});
		} else if (cmd === 'c' && cur) {
			if (i + 5 >= tokens.length) break;
			const x0 = x, y0 = y;
			const x1 = x0 + Number(tokens[i++]), y1 = y0 + Number(tokens[i++]);
			const x2 = x0 + Number(tokens[i++]), y2 = y0 + Number(tokens[i++]);
			const x3 = x0 + Number(tokens[i++]), y3 = y0 + Number(tokens[i++]);
			const steps = 10;
			for (let s = 1; s <= steps; s++) {
				const t = s / steps, mt = 1 - t;
				const px = mt * mt * mt * x0 + 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t * x3;
				const py = mt * mt * mt * y0 + 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t * y3;
				cur.pts.push([px / ow, py / oh]);
			}
			cur.segs.push({kind: 'c', c1: [x1 / ow, y1 / oh], c2: [x2 / ow, y2 / oh], to: [x3 / ow, y3 / oh]});
			x = x3; y = y3;
		} else break;
	}
	const entry = {d, w: ow, h: oh, subpaths: subpaths.filter(sp => sp.pts.length >= 2)};
	_ornamentLocalCache.set(ornament, entry);
	return entry;
}

function _shapeFrameMapper(shape) {
	const g = shape.geom, frame = g.p || _rapierDrawRectPolygon(g.cx, g.cy, g.w, g.h, g.rot || 0);
	const p0 = frame[0], ux = frame[1][0] - p0[0], uy = frame[1][1] - p0[1], vx = frame[3][0] - p0[0], vy = frame[3][1] - p0[1];
	return ([u, v]) => [p0[0] + ux * u + vx * v, p0[1] + uy * u + vy * v];
}

function _rapierDrawOrnamentSubpaths(shape) {
	if (!shape || shape.recognized !== 'ornament' || !shape.geom || !shape.ornament) return null;
	const parsed = _parseOrnamentCommands(shape.ornament);
	if (!parsed || !parsed.subpaths.length) return null;
	const mapPt = _shapeFrameMapper(shape);
	const contours = [], closed = [];
	for (const sp of parsed.subpaths) {
		const pts = sp.pts.map(mapPt);
		contours.push(pts);
		if (sp.closed && pts.length >= 3) closed.push(pts);
	}
	return {contours, closed};
}

function _rapierDrawPointInOrnament(shape, pt, allowOutline = false) {
	if (!shape || shape.recognized !== 'ornament' || (!allowOutline && shape.style === 'outline') || shape.ornament?.open) return false;
	const box = _rapierDrawShapeBBoxIn(shape);
	if (!box || pt[0] < box.minX || pt[0] > box.maxX || pt[1] < box.minY || pt[1] > box.maxY) return false;
	const geo = _rapierDrawOrnamentSubpaths(shape);
	if (!geo || !geo.closed.length) return false;
	let inside = false;
	for (const poly of geo.closed) {
		if (_rapierDrawPointInPolygon(pt, poly)) inside = !inside;
	}
	return inside;
}


const KAPPA = 0.5522847498307936;

function _isCollinearOpposite(ax, ay, pIn, pOut) {
	if (!pIn || !pOut) return false;
	const vx1 = pIn[0] - ax, vy1 = pIn[1] - ay, l1 = Math.hypot(vx1, vy1);
	const vx2 = pOut[0] - ax, vy2 = pOut[1] - ay, l2 = Math.hypot(vx2, vy2);
	if (l1 < 0.25 || l2 < 0.25) return false;
	const dot = (vx1 * vx2 + vy1 * vy2) / (l1 * l2);
	return dot < -0.992;
}

function _rapierDrawCanEditPath(shape) {
	return !!(shape && !shape.locked && shape.recognized !== 'paint' && shape.recognized !== 'text' && (shape.geom || shape.stroke != null));
}

function _rapierDrawCloneEditablePath(subpaths) {
	return (subpaths || []).map(sp => ({
		closed: !!sp.closed,
		nodes: sp.nodes.map(n => ({
			x: n.x,
			y: n.y,
			in: n.in ? [n.in[0], n.in[1]] : null,
			out: n.out ? [n.out[0], n.out[1]] : null,
			smooth: !!n.smooth,
		})),
	}));
}

function _rapierDrawShapeToEditablePath(shape, recipe) {
	if (!_rapierDrawCanEditPath(shape)) return null;
	const kind = shape.recognized, g = shape.geom;
	if (kind === 'ornament' && shape.ornament) {
		const parsed = _parseOrnamentCommands(shape.ornament);
		if (!parsed || !parsed.subpaths.length) return null;
		const mapPt = _shapeFrameMapper(shape);
		const out = [];
		for (const sp of parsed.subpaths) {
			const nodes = [{x: 0, y: 0, in: null, out: null, smooth: false}];
			const p0 = mapPt(sp.start);
			nodes[0].x = p0[0]; nodes[0].y = p0[1];
			for (const seg of sp.segs) {
				const prev = nodes[nodes.length - 1], to = mapPt(seg.to);
				if (seg.kind === 'l') {
					nodes.push({x: to[0], y: to[1], in: null, out: null, smooth: false});
				} else {
					prev.out = mapPt(seg.c1);
					nodes.push({x: to[0], y: to[1], in: mapPt(seg.c2), out: null, smooth: false});
				}
			}
			if (sp.closed && nodes.length > 1) {
				const first = nodes[0], last = nodes[nodes.length - 1];
				if (Math.hypot(first.x - last.x, first.y - last.y) < 0.75) {
					first.in = last.in;
					nodes.pop();
				}
			}
			for (const node of nodes) {
				if (node.in && Math.hypot(node.in[0] - node.x, node.in[1] - node.y) < 0.15) node.in = null;
				if (node.out && Math.hypot(node.out[0] - node.x, node.out[1] - node.y) < 0.15) node.out = null;
				node.smooth = _isCollinearOpposite(node.x, node.y, node.in, node.out);
			}
			if (nodes.length >= (sp.closed ? 3 : 2)) out.push({closed: !!sp.closed, nodes});
		}
		return out.length ? out : null;
	}
	if ((kind === 'circle' || kind === 'ellipse') && g) {
		const rx = kind === 'circle' ? g.r : g.rx, ry = kind === 'circle' ? g.r : g.ry, rot = kind === 'circle' ? 0 : (g.rot || 0);
		const cs = Math.cos(rot), sn = Math.sin(rot);
		const toW = (lx, ly) => [g.cx + lx * cs - ly * sn, g.cy + lx * sn + ly * cs];
		const kx = rx * KAPPA, ky = ry * KAPPA;
		const specs = [
			{p: [rx, 0], in: [rx, -ky], out: [rx, ky]},
			{p: [0, ry], in: [kx, ry], out: [-kx, ry]},
			{p: [-rx, 0], in: [-rx, ky], out: [-rx, -ky]},
			{p: [0, -ry], in: [-kx, -ry], out: [kx, -ry]},
		];
		return [{
			closed: true,
			nodes: specs.map(s => {
				const p = toW(s.p[0], s.p[1]);
				return {x: p[0], y: p[1], in: toW(s.in[0], s.in[1]), out: toW(s.out[0], s.out[1]), smooth: true};
			}),
		}];
	}
	if ((kind === 'line' || kind === 'arrow') && g && !shape.asDrawn) {
		return [{
			closed: false,
			nodes: [
				{x: g.x1, y: g.y1, in: null, out: null, smooth: false},
				{x: g.x2, y: g.y2, in: null, out: null, smooth: false},
			],
		}];
	}
	if (kind === 'parabola' && g?.p?.length === 3) {
		const [p0, pc, p2] = g.p;
		const c1 = [p0[0] + (2 / 3) * (pc[0] - p0[0]), p0[1] + (2 / 3) * (pc[1] - p0[1])];
		const c2 = [p2[0] + (2 / 3) * (pc[0] - p2[0]), p2[1] + (2 / 3) * (pc[1] - p2[1])];
		return [{
			closed: false,
			nodes: [
				{x: p0[0], y: p0[1], in: null, out: c1, smooth: false},
				{x: p2[0], y: p2[1], in: c2, out: null, smooth: false},
			],
		}];
	}
	const poly = _rapierDrawShapePolygon(shape, recipe);
	if (poly && poly.length >= 3) {
		return [{
			closed: true,
			nodes: poly.map(p => ({x: p[0], y: p[1], in: null, out: null, smooth: false})),
		}];
	}
	const polyline = _rapierDrawShapePolyline(shape, recipe);
	if (polyline && polyline.length >= 2) {
		const closed = _rapierDrawIsClosedStroke(polyline);
		const raw = closed && Math.hypot(polyline[0][0] - polyline[polyline.length - 1][0], polyline[0][1] - polyline[polyline.length - 1][1]) < 1
			? polyline.slice(0, -1) : polyline;
		const simp = raw.length > 24 ? _rapierDrawRDPWeighted(raw, 2.2) : raw;
		if (simp.length >= (closed ? 3 : 2)) {
			return [{
				closed,
				nodes: simp.map(p => ({x: p[0], y: p[1], in: null, out: null, smooth: false})),
			}];
		}
	}
	return null;
}

function _cubicExtremaBounds(p0, p1, p2, p3, mark) {
	mark(p0[0], p0[1]); mark(p3[0], p3[1]);
	for (let axis = 0; axis < 2; axis++) {
		const x0 = p0[axis], x1 = p1[axis], x2 = p2[axis], x3 = p3[axis];
		const a = -x0 + 3 * x1 - 3 * x2 + x3;
		const b = 2 * (x0 - 2 * x1 + x2);
		const c = x1 - x0;
		const roots = [];
		if (Math.abs(a) < 1e-9) {
			if (Math.abs(b) > 1e-9) roots.push(-c / b);
		} else {
			const disc = b * b - 4 * a * c;
			if (disc >= 0) {
				const sq = Math.sqrt(disc);
				roots.push((-b + sq) / (2 * a), (-b - sq) / (2 * a));
			}
		}
		for (const t of roots) {
			if (t > 0 && t < 1) {
				const mt = 1 - t;
				const vx = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
				const vy = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
				mark(vx, vy);
			}
		}
	}
}

function _rapierDrawEditablePathToOrnament(subpaths) {
	if (!Array.isArray(subpaths) || !subpaths.length) return null;
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	const mark = (x, y) => {
		if (!Number.isFinite(x) || !Number.isFinite(y)) return;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	};
	let hasOpen = false;
	for (const sp of subpaths) {
		const n = sp.nodes?.length || 0;
		if (n < (sp.closed ? 3 : 2)) continue;
		if (!sp.closed) hasOpen = true;
		const segCount = sp.closed ? n : n - 1;
		for (let i = 0; i < segCount; i++) {
			const a = sp.nodes[i], b = sp.nodes[(i + 1) % n];
			if (a.out || b.in) {
				_cubicExtremaBounds([a.x, a.y], a.out || [a.x, a.y], b.in || [b.x, b.y], [b.x, b.y], mark);
			} else {
				mark(a.x, a.y); mark(b.x, b.y);
			}
		}
	}
	if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
	if (maxX - minX < 1) { const mid = (minX + maxX) * 0.5; minX = mid - 0.5; maxX = mid + 0.5; }
	if (maxY - minY < 1) { const mid = (minY + maxY) * 0.5; minY = mid - 0.5; maxY = mid + 0.5; }
	const bw = maxX - minX, bh = maxY - minY;
	const scale = Math.max(1, Math.min(64, Math.floor(262144 / Math.max(bw, bh, 1))));
	const ow = Math.max(1, Math.round(bw * scale)), oh = Math.max(1, Math.round(bh * scale));
	const toInt = (wx, wy) => [
		Math.round(((wx - minX) / bw) * ow),
		Math.round(((wy - minY) / bh) * oh),
	];
	const join = list => list.map((v, idx) => (idx && v >= 0 ? ' ' : '') + v).join('');
	let out = '';
	for (const sp of subpaths) {
		const n = sp.nodes?.length || 0;
		if (n < (sp.closed ? 3 : 2)) continue;
		const [sx, sy] = toInt(sp.nodes[0].x, sp.nodes[0].y);
		let px = sx, py = sy, body = '', last = '', count = 0;
		const segCount = sp.closed ? n : n - 1;
		for (let i = 0; i < segCount; i++) {
			const a = sp.nodes[i], b = sp.nodes[(i + 1) % n];
			const [ex, ey] = toInt(b.x, b.y);
			if (a.out || b.in) {
				const [x1, y1] = a.out ? toInt(a.out[0], a.out[1]) : [px, py];
				const [x2, y2] = b.in ? toInt(b.in[0], b.in[1]) : [ex, ey];
				if (x1 === px && y1 === py && x2 === px && y2 === py && ex === px && ey === py) continue;
				const nums = [x1 - px, y1 - py, x2 - px, y2 - py, ex - px, ey - py];
				body += (last === 'c' ? (nums[0] < 0 ? '' : ' ') : 'c') + join(nums);
				last = 'c'; px = ex; py = ey; count++;
			} else {
				if (ex === px && ey === py) continue;
				const nums = [ex - px, ey - py];
				body += (last === 'l' ? (nums[0] < 0 ? '' : ' ') : 'l') + join(nums);
				last = 'l'; px = ex; py = ey; count++;
			}
		}
		if (!count && sp.closed) continue;
		if (!count) { body = 'l1 0'; }
		out += 'M' + join([sx, sy]) + body + (sp.closed ? 'z' : '');
	}
	if (!out || out.length > 980000) return null;
	return {
		geom: {cx: minX + bw / 2, cy: minY + bh / 2, w: bw, h: bh, rot: 0},
		ornament: {w: ow, h: oh, d: out, ...(hasOpen ? {open: true} : {})},
	};
}

function _rapierDrawApplyEditablePath(shape, subpaths) {
	const encoded = _rapierDrawEditablePathToOrnament(subpaths);
	if (!encoded) return false;
	const wasOutline = shape.style === 'outline' || ['line', 'arrow', 'arc', 'parabola', 'ink'].includes(shape.recognized) || encoded.ornament.open === true;
	for (const key of ['corner', 'flat', 'headStart', 'headEnd', 'trimStart', 'trimEnd', 'cutWidth', 'cutStart', 'cutEnd', 'cut', 'route', 'bend', 'curveT', 'elbow', 'bind', 'angle', 'len', 'label', 'labelIn', 'labelWidth', 'labelAlign', 'labelVAlign', 'labelPos', 'labelBeside', 'labelGrow', 'step', 'smooth', 'authorStyle']) {
		delete shape[key];
	}
	shape.recognized = 'ornament';
	shape.stroke = null;
	shape.asDrawn = false;
	shape.brush = 'ink';
	shape.geom = encoded.geom;
	shape.ornament = encoded.ornament;
	if (wasOutline) {
		shape.style = 'outline';
		delete shape.border;
	} else {
		shape.style = shape.border ? 'solid' : (shape.style === 'solid' ? 'solid' : null);
	}
	return true;
}

function _rapierDrawMovePathNode(subpaths, si, ni, x, y) {
	const next = _rapierDrawCloneEditablePath(subpaths);
	const node = next[si]?.nodes?.[ni];
	if (!node) return next;
	const dx = x - node.x, dy = y - node.y;
	node.x = x; node.y = y;
	if (node.in) { node.in[0] += dx; node.in[1] += dy; }
	if (node.out) { node.out[0] += dx; node.out[1] += dy; }
	return next;
}

function _rapierDrawMovePathControl(subpaths, si, ni, which, x, y, breakSmooth = false) {
	const next = _rapierDrawCloneEditablePath(subpaths);
	const node = next[si]?.nodes?.[ni];
	if (!node || (which !== 'in' && which !== 'out')) return next;
	node[which] = [x, y];
	if (breakSmooth) {
		node.smooth = false;
		return next;
	}
	const other = which === 'out' ? 'in' : 'out';
	if (node.smooth) {
		const dx = x - node.x, dy = y - node.y, len = Math.hypot(dx, dy);
		if (len > 1e-4) {
			const otherLen = node[other] ? Math.hypot(node[other][0] - node.x, node[other][1] - node.y) : len;
			node[other] = [node.x - (dx / len) * otherLen, node.y - (dy / len) * otherLen];
		}
	}
	return next;
}

function _evalSegmentMid(a, b, t = 0.5) {
	if (!a.out && !b.in) return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
	const p0 = [a.x, a.y], p1 = a.out || p0, p2 = b.in || [b.x, b.y], p3 = [b.x, b.y];
	const mt = 1 - t;
	return [
		mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0],
		mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1],
	];
}

function _rapierDrawPathSegmentMidpoints(subpaths) {
	const mids = [];
	for (let si = 0; si < (subpaths?.length || 0); si++) {
		const sp = subpaths[si], n = sp.nodes.length;
		const segCount = sp.closed ? n : n - 1;
		for (let ni = 0; ni < segCount; ni++) {
			const a = sp.nodes[ni], b = sp.nodes[(ni + 1) % n];
			mids.push({si, ni, point: _evalSegmentMid(a, b, 0.5)});
		}
	}
	return mids;
}

function _rapierDrawAddPathNode(subpaths, si = 0, ni = 0, t = 0.5) {
	const next = _rapierDrawCloneEditablePath(subpaths);
	const sp = next[si];
	if (!sp || sp.nodes.length < 2) return {subpaths: next, si, ni};
	const n = sp.nodes.length;
	const idx = !sp.closed && ni >= n - 1 ? n - 2 : ((ni % n) + n) % n;
	const a = sp.nodes[idx], b = sp.nodes[(idx + 1) % n];
	const lerp = (p, q, u) => [p[0] + (q[0] - p[0]) * u, p[1] + (q[1] - p[1]) * u];
	let inserted;
	if (!a.out && !b.in) {
		const mid = lerp([a.x, a.y], [b.x, b.y], t);
		inserted = {x: mid[0], y: mid[1], in: null, out: null, smooth: false};
	} else {
		const p0 = [a.x, a.y], p1 = a.out || p0, p2 = b.in || [b.x, b.y], p3 = [b.x, b.y];
		const q0 = lerp(p0, p1, t), q1 = lerp(p1, p2, t), q2 = lerp(p2, p3, t);
		const r0 = lerp(q0, q1, t), r1 = lerp(q1, q2, t);
		const m = lerp(r0, r1, t);
		a.out = q0;
		b.in = q2;
		inserted = {x: m[0], y: m[1], in: r0, out: r1, smooth: true};
	}
	sp.nodes.splice(idx + 1, 0, inserted);
	return {subpaths: next, si, ni: idx + 1};
}

function _rapierDrawCanDeletePathNode(subpaths, si = 0) {
	const sp = subpaths?.[si];
	if (!sp) return false;
	return sp.nodes.length > (sp.closed ? 3 : 2) || subpaths.length > 1;
}

function _rapierDrawDeletePathNode(subpaths, si = 0, ni = 0) {
	if (!_rapierDrawCanDeletePathNode(subpaths, si)) return {subpaths: _rapierDrawCloneEditablePath(subpaths), si, ni, changed: false};
	const next = _rapierDrawCloneEditablePath(subpaths);
	const sp = next[si], minCount = sp.closed ? 3 : 2;
	if (sp.nodes.length <= minCount) {
		next.splice(si, 1);
		const nsi = Math.max(0, Math.min(si, next.length - 1));
		return {subpaths: next, si: nsi, ni: 0, changed: true};
	}
	const idx = ((ni % sp.nodes.length) + sp.nodes.length) % sp.nodes.length;
	sp.nodes.splice(idx, 1);
	return {subpaths: next, si, ni: Math.min(idx, sp.nodes.length - 1), changed: true};
}

function _rapierDrawSetPathNodeMode(subpaths, si = 0, ni = 0, mode = 'smooth') {
	const next = _rapierDrawCloneEditablePath(subpaths);
	const sp = next[si], n = sp?.nodes?.length || 0;
	const node = sp?.nodes?.[ni];
	if (!node || n < 2) return next;
	if (mode === 'corner') {
		node.smooth = false;
		node.in = null;
		node.out = null;
		return next;
	}
	node.smooth = true;
	const hasPrev = sp.closed || ni > 0, hasNext = sp.closed || ni < n - 1;
	const prev = hasPrev ? sp.nodes[(ni - 1 + n) % n] : null;
	const after = hasNext ? sp.nodes[(ni + 1) % n] : null;
	let tx = 0, ty = 0;
	if (prev && after) { tx = after.x - prev.x; ty = after.y - prev.y; }
	else if (after) { tx = after.x - node.x; ty = after.y - node.y; }
	else if (prev) { tx = node.x - prev.x; ty = node.y - prev.y; }
	const tl = Math.hypot(tx, ty) || 1;
	tx /= tl; ty /= tl;
	if (prev) {
		const d = Math.max(2, Math.hypot(node.x - prev.x, node.y - prev.y) / 3);
		node.in = [node.x - tx * d, node.y - ty * d];
	} else node.in = null;
	if (after) {
		const d = Math.max(2, Math.hypot(after.x - node.x, after.y - node.y) / 3);
		node.out = [node.x + tx * d, node.y + ty * d];
	} else node.out = null;
	return next;
}


function _rapierDrawCanCombineShapes(shapes) {
	return Array.isArray(shapes) && shapes.length >= 2 && shapes.every(shape =>
		shape && !shape.locked && !shape.hidden &&
		!['paint', 'text', 'line', 'arrow', 'arc', 'parabola', 'ink'].includes(shape.recognized) &&
		!shape.ornament?.open
	);
}

function _flattenCubicToRing(p0, p1, p2, p3, out, tol = 0.2, depth = 0) {
	const dx = p3[0] - p0[0], dy = p3[1] - p0[1], len = Math.hypot(dx, dy) || 1e-6;
	const d1 = Math.abs((p1[0] - p0[0]) * dy - (p1[1] - p0[1]) * dx) / len;
	const d2 = Math.abs((p2[0] - p0[0]) * dy - (p2[1] - p0[1]) * dx) / len;
	if ((d1 + d2 <= tol || depth >= 8) && (len <= 18 || depth >= 6 || d1 + d2 <= tol * 0.25)) {
		out.push([p3[0], p3[1]]);
		return;
	}
	const lerp = (a, b) => [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
	const q0 = lerp(p0, p1), q1 = lerp(p1, p2), q2 = lerp(p2, p3);
	const r0 = lerp(q0, q1), r1 = lerp(q1, q2), m = lerp(r0, r1);
	_flattenCubicToRing(p0, q0, r0, m, out, tol, depth + 1);
	_flattenCubicToRing(m, r1, q2, p3, out, tol, depth + 1);
}

function _shapeToRings(shape, recipe) {
	const editable = _rapierDrawShapeToEditablePath(shape, recipe);
	if (!editable) return [];
	const rings = [];
	for (const sp of editable) {
		if (!sp.closed || sp.nodes.length < 3) continue;
		const pts = [[sp.nodes[0].x, sp.nodes[0].y]];
		const n = sp.nodes.length;
		for (let i = 0; i < n; i++) {
			const a = sp.nodes[i], b = sp.nodes[(i + 1) % n];
			if (a.out || b.in) {
				_flattenCubicToRing([a.x, a.y], a.out || [a.x, a.y], b.in || [b.x, b.y], [b.x, b.y], pts, 0.2);
			} else {
				pts.push([b.x, b.y]);
			}
		}
		if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-4) pts.pop();
		const cleaned = [];
		for (const p of pts) {
			if (!cleaned.length || Math.hypot(p[0] - cleaned[cleaned.length - 1][0], p[1] - cleaned[cleaned.length - 1][1]) > 1e-4) cleaned.push(p);
		}
		if (cleaned.length >= 3) rings.push(cleaned);
	}
	return rings;
}

function _pointInRings(pt, rings) {
	let inside = false;
	for (const ring of rings) {
		if (_rapierDrawPointInPolygon(pt, ring)) inside = !inside;
	}
	return inside;
}

function _segIntersectParams(a0, a1, b0, b1) {
	const rX = a1[0] - a0[0], rY = a1[1] - a0[1];
	const sX = b1[0] - b0[0], sY = b1[1] - b0[1];
	const denom = rX * sY - rY * sX;
	if (Math.abs(denom) < 1e-10) return null;
	const qpX = b0[0] - a0[0], qpY = b0[1] - a0[1];
	const t = (qpX * sY - qpY * sX) / denom;
	const u = (qpX * rY - qpY * rX) / denom;
	if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
		return [Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))];
	}
	return null;
}

function _ringSignedArea(ring) {
	let s = 0;
	for (let i = 0, n = ring.length; i < n; i++) {
		const a = ring[i], b = ring[(i + 1) % n];
		s += a[0] * b[1] - b[0] * a[1];
	}
	return s * 0.5;
}

function _booleanCombineTwo(ringsA, ringsB, mode) {
	const nudgedB = ringsB.map(ring => ring.map(([x, y]) => [x + 1.37e-4, y + 1.91e-4]));
	const edgesA = [], edgesB = [];
	for (const ring of ringsA) {
		for (let i = 0; i < ring.length; i++) {
			const p = ring[i], q = ring[(i + 1) % ring.length];
			edgesA.push({p, q, cuts: [0, 1], minX: Math.min(p[0], q[0]), maxX: Math.max(p[0], q[0]), minY: Math.min(p[1], q[1]), maxY: Math.max(p[1], q[1])});
		}
	}
	for (const ring of nudgedB) {
		for (let i = 0; i < ring.length; i++) {
			const p = ring[i], q = ring[(i + 1) % ring.length];
			edgesB.push({p, q, cuts: [0, 1], minX: Math.min(p[0], q[0]), maxX: Math.max(p[0], q[0]), minY: Math.min(p[1], q[1]), maxY: Math.max(p[1], q[1])});
		}
	}
	for (let i = 0; i < edgesA.length; i++) {
		const ea = edgesA[i];
		for (let j = 0; j < edgesB.length; j++) {
			const eb = edgesB[j];
			if (ea.maxX < eb.minX - 1e-6 || ea.minX > eb.maxX + 1e-6 || ea.maxY < eb.minY - 1e-6 || ea.minY > eb.maxY + 1e-6) continue;
			const hit = _segIntersectParams(ea.p, ea.q, eb.p, eb.q);
			if (hit) { ea.cuts.push(hit[0]); eb.cuts.push(hit[1]); }
		}
	}

	const directed = [];
	const collect = (edges, ownRings, otherRings, isB) => {
		for (const e of edges) {
			e.cuts.sort((a, b) => a - b);
			for (let k = 1; k < e.cuts.length; k++) {
				const t0 = e.cuts[k - 1], t1 = e.cuts[k];
				if (t1 - t0 < 1e-6) continue;
				const p0 = [e.p[0] + (e.q[0] - e.p[0]) * t0, e.p[1] + (e.q[1] - e.p[1]) * t0];
				const p1 = [e.p[0] + (e.q[0] - e.p[0]) * t1, e.p[1] + (e.q[1] - e.p[1]) * t1];
				const dx = p1[0] - p0[0], dy = p1[1] - p0[1], len = Math.hypot(dx, dy);
				if (len < 1e-5) continue;
				const mx = (p0[0] + p1[0]) * 0.5, my = (p0[1] + p1[1]) * 0.5;
				const eps = Math.min(1e-3, len * 0.15);
				const nx = -dy / len, ny = dx / len;
				const sideInOwn = _pointInRings([mx + nx * eps, my + ny * eps], ownRings);
				const u = sideInOwn ? p0 : p1, v = sideInOwn ? p1 : p0;
				const inOther = _pointInRings([mx, my], otherRings);
				if (mode === 'union') {
					if (!inOther) directed.push([u, v]);
				} else if (mode === 'intersect') {
					if (inOther) directed.push([u, v]);
				} else if (mode === 'subtract') {
					if (!isB) { if (!inOther) directed.push([u, v]); }
					else { if (inOther) directed.push([v, u]); }
				}
			}
		}
	};
	collect(edgesA, ringsA, nudgedB, false);
	collect(edgesB, nudgedB, ringsA, true);

	if (!directed.length) return [];

	const SNAP = 1e4;
	const keyOf = p => Math.round(p[0] * SNAP) + ',' + Math.round(p[1] * SNAP);
	const adj = new Map();
	const halfEdges = directed.map(([u, v], idx) => {
		const ku = keyOf(u), kv = keyOf(v);
		const he = {idx, u, v, ku, kv, used: false, ang: Math.atan2(v[1] - u[1], v[0] - u[0])};
		if (ku !== kv) {
			let list = adj.get(ku);
			if (!list) { list = []; adj.set(ku, list); }
			list.push(he);
		} else he.used = true;
		return he;
	});

	const loops = [];
	for (const start of halfEdges) {
		if (start.used) continue;
		const pts = [start.u];
		let cur = start, guard = 0;
		start.used = true;
		while (guard++ <= halfEdges.length + 2) {
			if (cur.kv === start.ku) break;
			pts.push(cur.v);
			const candidates = (adj.get(cur.kv) || []).filter(h => !h.used);
			if (!candidates.length) break;
			let chosen = candidates[0];
			if (candidates.length > 1) {
				const backAng = cur.ang + Math.PI;
				let bestTurn = Infinity;
				for (const cand of candidates) {
					let turn = cand.ang - backAng;
					while (turn <= 0) turn += Math.PI * 2;
					while (turn > Math.PI * 2) turn -= Math.PI * 2;
					if (turn < bestTurn) { bestTurn = turn; chosen = cand; }
				}
			}
			chosen.used = true;
			cur = chosen;
		}
		if (pts.length >= 3 && Math.abs(_ringSignedArea(pts)) >= 0.5) loops.push(pts);
	}
	return loops;
}

function _ringsToEditableSubpaths(rings) {
	const subpaths = [];
	for (const raw of rings) {
		const n = raw.length;
		if (n < 3) continue;
		const simplified = _rapierDrawRDPClosed(raw, 0.35);
		const pts = simplified.length > 1 && Math.hypot(simplified[0][0] - simplified[simplified.length - 1][0], simplified[0][1] - simplified[simplified.length - 1][1]) < 1e-4 ? simplified.slice(0, -1) : simplified;
		if (pts.length < 3) continue;
		const m = pts.length;
		const isCorner = new Uint8Array(m);
		for (let i = 0; i < m; i++) {
			const prev = pts[(i - 1 + m) % m], cur = pts[i], next = pts[(i + 1) % m];
			const v1x = cur[0] - prev[0], v1y = cur[1] - prev[1], l1 = Math.hypot(v1x, v1y) || 1;
			const v2x = next[0] - cur[0], v2y = next[1] - cur[1], l2 = Math.hypot(v2x, v2y) || 1;
			const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
			if (cos < Math.cos(26 * Math.PI / 180) || l1 > 14 || l2 > 14) isCorner[i] = 1;
		}
		const kept = [];
		for (let i = 0; i < m; i++) {
			if (isCorner[i] || !kept.length || Math.hypot(pts[i][0] - kept[kept.length - 1].p[0], pts[i][1] - kept[kept.length - 1].p[1]) >= 4.5) {
				kept.push({p: pts[i], corner: !!isCorner[i]});
			}
		}
		if (kept.length < 3) {
			subpaths.push({closed: true, nodes: pts.map(p => ({x: p[0], y: p[1], in: null, out: null, smooth: false}))});
			continue;
		}
		const kLen = kept.length;
		const nodes = kept.map((item, i) => {
			if (item.corner) return {x: item.p[0], y: item.p[1], in: null, out: null, smooth: false};
			const prev = kept[(i - 1 + kLen) % kLen].p, next = kept[(i + 1) % kLen].p;
			const tx = next[0] - prev[0], ty = next[1] - prev[1], tl = Math.hypot(tx, ty) || 1;
			const ux = tx / tl, uy = ty / tl;
			const dIn = Math.hypot(item.p[0] - prev[0], item.p[1] - prev[1]) / 3;
			const dOut = Math.hypot(next[0] - item.p[0], next[1] - item.p[1]) / 3;
			return {
				x: item.p[0],
				y: item.p[1],
				in: [item.p[0] - ux * dIn, item.p[1] - uy * dIn],
				out: [item.p[0] + ux * dOut, item.p[1] + uy * dOut],
				smooth: true,
			};
		});
		subpaths.push({closed: true, nodes});
	}
	return subpaths;
}

function _rapierDrawCombineShapes(shapes, recipe, mode) {
	if (!_rapierDrawCanCombineShapes(shapes)) {
		throw Object.assign(new Error('Select at least two closed shapes to combine.'), {code: 'drawing_operation_invalid'});
	}
	let acc = _shapeToRings(shapes[0], recipe);
	for (let i = 1; i < shapes.length; i++) {
		const nextRings = _shapeToRings(shapes[i], recipe);
		acc = _booleanCombineTwo(acc, nextRings, mode);
		if (!acc.length) break;
	}
	if (!acc.length) {
		throw Object.assign(new Error(mode === 'intersect' ? 'Shapes do not overlap.' : 'Nothing left after combine.'), {code: 'drawing_geometry_limit'});
	}
	const subpaths = _ringsToEditableSubpaths(acc);
	const encoded = _rapierDrawEditablePathToOrnament(subpaths);
	if (!encoded) throw Object.assign(new Error('Combined shape is too complex.'), {code: 'drawing_geometry_limit'});
	const styleSource = mode === 'subtract' ? shapes[0] : shapes[shapes.length - 1];
	const base = {
		id: shapes[0].id,
		recognized: 'ornament',
		stroke: null,
		asDrawn: false,
		brush: 'ink',
		style: styleSource.style === 'outline' ? 'outline' : (styleSource.border ? 'solid' : null),
		ink: _rapierDrawShapeInk(styleSource),
		geom: encoded.geom,
		ornament: encoded.ornament,
	};
	if (base.style !== 'outline' && styleSource.border) base.border = styleSource.border;
	if (styleSource.nib != null) base.nib = styleSource.nib;
	if (styleSource.opacity != null && styleSource.opacity < 1) base.opacity = styleSource.opacity;
	if (shapes.every(s => s.group && s.group === shapes[0].group)) base.group = shapes[0].group;
	return base;
}


const SVG_NAMED_COLORS = Object.freeze({
	black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff',
	yellow: '#ffff00', cyan: '#00ffff', aqua: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
	gray: '#808080', grey: '#808080', silver: '#c0c0c0', maroon: '#800000', olive: '#808000',
	lime: '#00ff00', purple: '#800080', teal: '#008080', navy: '#000080', orange: '#ffa500',
	gold: '#ffd700', coral: '#ff7f50', tomato: '#ff6347', salmon: '#fa8072', crimson: '#dc143c',
	pink: '#ffc0cb', hotpink: '#ff69b4', deeppink: '#ff1493', indigo: '#4b0082', violet: '#ee82ee',
	plum: '#dda0dd', orchid: '#da70d6', brown: '#a52a2a', sienna: '#a0522d', chocolate: '#d2691e',
	peru: '#cd853f', tan: '#d2b48c', wheat: '#f5deb3', beige: '#f5f5dc', ivory: '#fffff0',
	khaki: '#f0e68c', turquoise: '#40e0d0', skyblue: '#87ceeb', deepskyblue: '#00bfff',
	dodgerblue: '#1e90ff', cornflowerblue: '#6495ed', royalblue: '#4169e1', steelblue: '#4682b4',
	slateblue: '#6a5acd', darkslateblue: '#483d8b', midnightblue: '#191970', darkblue: '#00008b',
	darkgreen: '#006400', forestgreen: '#228b22', seagreen: '#2e8b57', mediumseagreen: '#3cb371',
	limegreen: '#32cd32', springgreen: '#00ff7f', yellowgreen: '#9acd32', darkred: '#8b0000',
	firebrick: '#b22222', darkorange: '#ff8c00', orangered: '#ff4500', darkgoldenrod: '#b8860b',
	goldenrod: '#daa520', darkgray: '#a9a9a9', darkgrey: '#a9a9a9', lightgray: '#d3d3d3',
	lightgrey: '#d3d3d3', dimgray: '#696969', dimgrey: '#696969', slategray: '#708090',
	slategrey: '#708090', darkslategray: '#2f4f4f', darkslategrey: '#2f4f4f', whitesmoke: '#f5f5f5',
	aliceblue: '#f0f8ff', snow: '#fffafa', linen: '#faf0e6',
});

function _decodeXmlEntities(str) {
	return String(str || '').replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, code) => {
		if (code === 'amp') return '&';
		if (code === 'lt') return '<';
		if (code === 'gt') return '>';
		if (code === 'quot') return '"';
		if (code === 'apos') return "'";
		if (code.startsWith('#x') || code.startsWith('#X')) return String.fromCodePoint(parseInt(code.slice(2), 16) || 32);
		if (code.startsWith('#')) return String.fromCodePoint(parseInt(code.slice(1), 10) || 32);
		return '';
	});
}

function _parseXmlTree(xml) {
	const cleaned = xml
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<\?[\s\S]*?\?>/g, '')
		.replace(/<!DOCTYPE[\s\S]*?(?:\[[\s\S]*?\])?\s*>/gi, '');
	const root = {tag: '#document', attrs: {}, children: [], text: ''};
	const stack = [root];
	const tagRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z_][\w.:-]*)\s*>|<([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_:][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
	const attrRe = /([A-Za-z_:][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
	let m;
	while ((m = tagRe.exec(cleaned)) !== null) {
		const top = stack[stack.length - 1];
		if (m[1] !== undefined) {
			top.children.push({tag: '#text', text: m[1]});
		} else if (m[2] !== undefined) {
			if (stack.length > 1) stack.pop();
		} else if (m[3] !== undefined) {
			const rawTag = m[3], localTag = rawTag.includes(':') ? rawTag.split(':').pop().toLowerCase() : rawTag.toLowerCase();
			const attrs = {};
			let am;
			attrRe.lastIndex = 0;
			while ((am = attrRe.exec(m[4] || '')) !== null) {
				const k = am[1], val = _decodeXmlEntities(am[2] ?? am[3] ?? '');
				attrs[k] = val;
				const lk = k.includes(':') ? k.split(':').pop() : k;
				if (!(lk in attrs)) attrs[lk] = val;
			}
			const node = {tag: localTag, rawTag: rawTag.toLowerCase(), attrs, children: []};
			top.children.push(node);
			if (!m[5]) stack.push(node);
		} else if (m[6] !== undefined) {
			const txt = _decodeXmlEntities(m[6]);
			if (txt) top.children.push({tag: '#text', text: txt});
		}
	}
	const findSvg = node => {
		if (node.tag === 'svg') return node;
		for (const ch of node.children || []) {
			if (ch.tag !== '#text') { const found = findSvg(ch); if (found) return found; }
		}
		return null;
	};
	return findSvg(root);
}

function _parseLengthPx(val, fallback = 0, refSpan = 0) {
	if (val == null || val === '') return fallback;
	const m = /^\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in|%)?\s*$/i.exec(String(val));
	if (!m) return fallback;
	const num = Number(m[1]), unit = (m[2] || 'px').toLowerCase();
	if (!Number.isFinite(num)) return fallback;
	if (unit === '%') return refSpan > 0 ? (num / 100) * refSpan : fallback;
	if (unit === 'pt') return num * (96 / 72);
	if (unit === 'pc') return num * 16;
	if (unit === 'in') return num * 96;
	if (unit === 'cm') return num * (96 / 2.54);
	if (unit === 'mm') return num * (96 / 25.4);
	return num;
}

function _hslToHex(h, s, l) {
	h = (((h % 360) + 360) % 360) / 360;
	s = Math.max(0, Math.min(1, s));
	l = Math.max(0, Math.min(1, l));
	const hue2rgb = (p, q, t) => {
		if (t < 0) t += 1;
		if (t > 1) t -= 1;
		if (t < 1 / 6) return p + (q - p) * 6 * t;
		if (t < 1 / 2) return q;
		if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
		return p;
	};
	let r, g, b;
	if (s === 0) r = g = b = l;
	else {
		const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
		r = hue2rgb(p, q, h + 1 / 3); g = hue2rgb(p, q, h); b = hue2rgb(p, q, h - 1 / 3);
	}
	const hex2 = v => Math.round(v * 255).toString(16).padStart(2, '0');
	return '#' + hex2(r) + hex2(g) + hex2(b);
}

function _parseCssColor(raw, gradMap, currentColor = '#121212') {
	if (raw == null) return null;
	const s = String(raw).trim();
	if (!s) return null;
	const low = s.toLowerCase();
	if (low === 'none' || low === 'transparent') return {none: true};
	if (low === 'currentcolor') return {hex: currentColor, alpha: 1};
	const urlMatch = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)/i.exec(s);
	if (urlMatch) {
		const gHex = gradMap?.get(urlMatch[1]);
		return gHex ? {hex: gHex, alpha: 1} : {hex: '#121212', alpha: 1};
	}
	if (SVG_NAMED_COLORS[low]) return {hex: SVG_NAMED_COLORS[low], alpha: 1};
	const hexMatch = /^#([0-9a-f]{3,8})$/i.exec(s);
	if (hexMatch) {
		const h = hexMatch[1].toLowerCase();
		if (h.length === 3) return {hex: '#' + h[0] + h[0] + h[1] + h[1] + h[2] + h[2], alpha: 1};
		if (h.length === 4) {
			const a = parseInt(h[3] + h[3], 16) / 255;
			return a <= 0.01 ? {none: true} : {hex: '#' + h[0] + h[0] + h[1] + h[1] + h[2] + h[2], alpha: a};
		}
		if (h.length === 6) return {hex: '#' + h, alpha: 1};
		if (h.length === 8) {
			const a = parseInt(h.slice(6, 8), 16) / 255;
			return a <= 0.01 ? {none: true} : {hex: '#' + h.slice(0, 6), alpha: a};
		}
	}
	const rgbMatch = /^rgba?\(\s*([^)]+)\)$/i.exec(s);
	if (rgbMatch) {
		const parts = rgbMatch[1].trim().split(/[\s,/]+/).filter(Boolean);
		if (parts.length >= 3) {
			const ch = v => v.endsWith('%') ? Math.round(Math.max(0, Math.min(100, parseFloat(v))) * 2.55) : Math.round(Math.max(0, Math.min(255, parseFloat(v))));
			const r = ch(parts[0]), g = ch(parts[1]), b = ch(parts[2]);
			const a = parts[3] != null ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
			if (a <= 0.01) return {none: true};
			return {hex: '#' + [r, g, b].map(n => (Number.isFinite(n) ? n : 0).toString(16).padStart(2, '0')).join(''), alpha: Number.isFinite(a) ? a : 1};
		}
	}
	const hslMatch = /^hsla?\(\s*([^)]+)\)$/i.exec(s);
	if (hslMatch) {
		const parts = hslMatch[1].trim().split(/[\s,/]+/).filter(Boolean);
		if (parts.length >= 3) {
			const h = parseFloat(parts[0]) || 0;
			const sat = (parseFloat(parts[1]) || 0) / 100;
			const lig = (parseFloat(parts[2]) || 0) / 100;
			const a = parts[3] != null ? (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
			if (a <= 0.01) return {none: true};
			return {hex: _hslToHex(h, sat, lig), alpha: Number.isFinite(a) ? a : 1};
		}
	}
	return null;
}

function _mulMat(m1, m2) {
	return [
		m1[0] * m2[0] + m1[2] * m2[1],
		m1[1] * m2[0] + m1[3] * m2[1],
		m1[0] * m2[2] + m1[2] * m2[3],
		m1[1] * m2[2] + m1[3] * m2[3],
		m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
		m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
	];
}

function _applyMat(m, x, y) {
	return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function _parseTransform(str) {
	if (!str) return [1, 0, 0, 1, 0, 0];
	let cur = [1, 0, 0, 1, 0, 0];
	const re = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
	let m;
	while ((m = re.exec(str)) !== null) {
		const fn = m[1].toLowerCase();
		const nums = (m[2].match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) || []).map(Number);
		let next = null;
		if (fn === 'matrix' && nums.length >= 6) next = nums.slice(0, 6);
		else if (fn === 'translate' && nums.length >= 1) next = [1, 0, 0, 1, nums[0], nums[1] || 0];
		else if (fn === 'scale' && nums.length >= 1) next = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
		else if (fn === 'rotate' && nums.length >= 1) {
			const a = nums[0] * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
			if (nums.length >= 3) {
				const cx = nums[1], cy = nums[2];
				next = _mulMat(_mulMat([1, 0, 0, 1, cx, cy], [cs, sn, -sn, cs, 0, 0]), [1, 0, 0, 1, -cx, -cy]);
			} else next = [cs, sn, -sn, cs, 0, 0];
		} else if (fn === 'skewx' && nums.length >= 1) next = [1, 0, Math.tan(nums[0] * Math.PI / 180), 1, 0, 0];
		else if (fn === 'skewy' && nums.length >= 1) next = [1, Math.tan(nums[0] * Math.PI / 180), 0, 1, 0, 0];
		if (next) cur = _mulMat(cur, next);
	}
	return cur;
}

function _parseStyleDecls(raw) {
	const map = {};
	if (!raw) return map;
	for (const part of String(raw).split(';')) {
		const idx = part.indexOf(':');
		if (idx <= 0) continue;
		const k = part.slice(0, idx).trim().toLowerCase();
		const v = part.slice(idx + 1).replace(/!important/gi, '').trim();
		if (k && v) map[k] = v;
	}
	return map;
}

function _arcToCubicBeziers(x1, y1, rxIn, ryIn, phiDeg, largeArcFlag, sweepFlag, x2, y2) {
	if (Math.hypot(x2 - x1, y2 - y1) < 1e-7) return [];
	let rx = Math.abs(rxIn), ry = Math.abs(ryIn);
	if (rx < 1e-7 || ry < 1e-7) return [{c1: [x1, y1], c2: [x2, y2], to: [x2, y2], line: true}];
	const phi = (phiDeg % 360) * Math.PI / 180, cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
	const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
	const x1p = cosPhi * dx2 + sinPhi * dy2, y1p = -sinPhi * dx2 + cosPhi * dy2;
	const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
	if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
	const rx2 = rx * rx, ry2 = ry * ry, x1p2 = x1p * x1p, y1p2 = y1p * y1p;
	let num = rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2;
	const den = rx2 * y1p2 + ry2 * x1p2;
	const factor = (largeArcFlag === sweepFlag ? -1 : 1) * Math.sqrt(Math.max(0, den > 0 ? num / den : 0));
	const cxp = factor * ((rx * y1p) / ry), cyp = factor * (-(ry * x1p) / rx);
	const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
	const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;
	const vecAngle = (ux, uy, vx, vy) => {
		const dot = ux * vx + uy * vy, det = ux * vy - uy * vx;
		return Math.atan2(det, dot);
	};
	const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry;
	const vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
	const theta1 = vecAngle(1, 0, ux, uy);
	let dTheta = vecAngle(ux, uy, vx, vy);
	if (!sweepFlag && dTheta > 0) dTheta -= Math.PI * 2;
	else if (sweepFlag && dTheta < 0) dTheta += Math.PI * 2;
	const segs = Math.max(1, Math.ceil(Math.abs(dTheta) / (Math.PI / 2)));
	const delta = dTheta / segs;
	const alpha = (4 / 3) * Math.tan(delta / 4);
	const ptOn = ang => {
		const ca = Math.cos(ang), sa = Math.sin(ang);
		return {
			x: cx + cosPhi * rx * ca - sinPhi * ry * sa,
			y: cy + sinPhi * rx * ca + cosPhi * ry * sa,
			dx: -cosPhi * rx * sa - sinPhi * ry * ca,
			dy: -sinPhi * rx * sa + cosPhi * ry * ca,
		};
	};
	const out = [];
	let pA = ptOn(theta1);
	for (let i = 1; i <= segs; i++) {
		const pB = ptOn(theta1 + i * delta);
		out.push({
			c1: [pA.x + alpha * pA.dx, pA.y + alpha * pA.dy],
			c2: [pB.x - alpha * pB.dx, pB.y - alpha * pB.dy],
			to: [pB.x, pB.y],
			line: false,
		});
		pA = pB;
	}
	return out;
}

function _parseSvgPathData(dAttr, ctm) {
	if (!dAttr || typeof dAttr !== 'string') return [];
	const subpaths = [];
	let cur = null, x = 0, y = 0, sx = 0, sy = 0, lastCubicCtrl = null, lastQuadCtrl = null;
	let pos = 0, cmd = '';
	const len = dAttr.length;
	const numRe = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
	const skipSep = () => { while (pos < len && /[\s,]/.test(dAttr[pos])) pos++; };
	const peekCmd = () => { skipSep(); return pos < len && /[MmLlHhVvCcSsQqTtAaZz]/.test(dAttr[pos]) ? dAttr[pos] : ''; };
	const readNum = () => {
		skipSep();
		const m = numRe.exec(dAttr.slice(pos));
		if (!m) return NaN;
		pos += m[0].length;
		return Number(m[0]);
	};
	const readFlag = () => {
		skipSep();
		if (pos < len && (dAttr[pos] === '0' || dAttr[pos] === '1')) return Number(dAttr[pos++]);
		return NaN;
	};
	while (pos < len) {
		const nextCmd = peekCmd();
		if (nextCmd) { cmd = nextCmd; pos++; }
		else if (!cmd) break;
		const rel = cmd === cmd.toLowerCase();
		const upper = cmd.toUpperCase();
		if (upper === 'Z') {
			if (cur && cur.nodes.length >= 2) {
				cur.closed = true;
				const first = cur.nodes[0], last = cur.nodes[cur.nodes.length - 1];
				if (Math.hypot(first.x - last.x, first.y - last.y) < 0.5 && cur.nodes.length > 2) {
					first.in = last.in;
					cur.nodes.pop();
				}
			}
			x = sx; y = sy; lastCubicCtrl = null; lastQuadCtrl = null; cmd = '';
			continue;
		}
		if (upper === 'M') {
			const nx = readNum(), ny = readNum();
			if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;
			x = rel ? x + nx : nx; y = rel ? y + ny : ny;
			sx = x; sy = y;
			const wp = _applyMat(ctm, x, y);
			cur = {closed: false, nodes: [{x: wp[0], y: wp[1], in: null, out: null, smooth: false}]};
			subpaths.push(cur);
			lastCubicCtrl = null; lastQuadCtrl = null;
			cmd = rel ? 'l' : 'L';
		} else if (upper === 'L' && cur) {
			const nx = readNum(), ny = readNum();
			if (!Number.isFinite(nx) || !Number.isFinite(ny)) break;
			x = rel ? x + nx : nx; y = rel ? y + ny : ny;
			const wp = _applyMat(ctm, x, y);
			cur.nodes.push({x: wp[0], y: wp[1], in: null, out: null, smooth: false});
			lastCubicCtrl = null; lastQuadCtrl = null;
		} else if (upper === 'H' && cur) {
			const nx = readNum();
			if (!Number.isFinite(nx)) break;
			x = rel ? x + nx : nx;
			const wp = _applyMat(ctm, x, y);
			cur.nodes.push({x: wp[0], y: wp[1], in: null, out: null, smooth: false});
			lastCubicCtrl = null; lastQuadCtrl = null;
		} else if (upper === 'V' && cur) {
			const ny = readNum();
			if (!Number.isFinite(ny)) break;
			y = rel ? y + ny : ny;
			const wp = _applyMat(ctm, x, y);
			cur.nodes.push({x: wp[0], y: wp[1], in: null, out: null, smooth: false});
			lastCubicCtrl = null; lastQuadCtrl = null;
		} else if (upper === 'C' && cur) {
			const r1 = readNum(), r2 = readNum(), r3 = readNum(), r4 = readNum(), r5 = readNum(), r6 = readNum();
			if (![r1, r2, r3, r4, r5, r6].every(Number.isFinite)) break;
			const x1 = (rel ? x : 0) + r1, y1 = (rel ? y : 0) + r2;
			const x2 = (rel ? x : 0) + r3, y2 = (rel ? y : 0) + r4;
			const ex = (rel ? x : 0) + r5, ey = (rel ? y : 0) + r6;
			const prev = cur.nodes[cur.nodes.length - 1];
			prev.out = _applyMat(ctm, x1, y1);
			const wp = _applyMat(ctm, ex, ey);
			cur.nodes.push({x: wp[0], y: wp[1], in: _applyMat(ctm, x2, y2), out: null, smooth: false});
			lastCubicCtrl = [x2, y2]; lastQuadCtrl = null;
			x = ex; y = ey;
		} else if (upper === 'S' && cur) {
			const r1 = readNum(), r2 = readNum(), r3 = readNum(), r4 = readNum();
			if (![r1, r2, r3, r4].every(Number.isFinite)) break;
			const x1 = lastCubicCtrl ? 2 * x - lastCubicCtrl[0] : x;
			const y1 = lastCubicCtrl ? 2 * y - lastCubicCtrl[1] : y;
			const x2 = (rel ? x : 0) + r1, y2 = (rel ? y : 0) + r2;
			const ex = (rel ? x : 0) + r3, ey = (rel ? y : 0) + r4;
			const prev = cur.nodes[cur.nodes.length - 1];
			prev.out = _applyMat(ctm, x1, y1);
			const wp = _applyMat(ctm, ex, ey);
			cur.nodes.push({x: wp[0], y: wp[1], in: _applyMat(ctm, x2, y2), out: null, smooth: false});
			lastCubicCtrl = [x2, y2]; lastQuadCtrl = null;
			x = ex; y = ey;
		} else if ((upper === 'Q' || upper === 'T') && cur) {
			let qx, qy;
			if (upper === 'Q') {
				const r1 = readNum(), r2 = readNum();
				if (!Number.isFinite(r1) || !Number.isFinite(r2)) break;
				qx = (rel ? x : 0) + r1; qy = (rel ? y : 0) + r2;
			} else {
				qx = lastQuadCtrl ? 2 * x - lastQuadCtrl[0] : x;
				qy = lastQuadCtrl ? 2 * y - lastQuadCtrl[1] : y;
			}
			const r3 = readNum(), r4 = readNum();
			if (!Number.isFinite(r3) || !Number.isFinite(r4)) break;
			const ex = (rel ? x : 0) + r3, ey = (rel ? y : 0) + r4;
			const c1x = x + (2 / 3) * (qx - x), c1y = y + (2 / 3) * (qy - y);
			const c2x = ex + (2 / 3) * (qx - ex), c2y = ey + (2 / 3) * (qy - ey);
			const prev = cur.nodes[cur.nodes.length - 1];
			prev.out = _applyMat(ctm, c1x, c1y);
			const wp = _applyMat(ctm, ex, ey);
			cur.nodes.push({x: wp[0], y: wp[1], in: _applyMat(ctm, c2x, c2y), out: null, smooth: false});
			lastQuadCtrl = [qx, qy]; lastCubicCtrl = null;
			x = ex; y = ey;
		} else if (upper === 'A' && cur) {
			const arx = readNum(), ary = readNum(), rot = readNum(), laf = readFlag(), sf = readFlag(), rx2 = readNum(), ry2 = readNum();
			if (![arx, ary, rot, laf, sf, rx2, ry2].every(Number.isFinite)) break;
			const ex = (rel ? x : 0) + rx2, ey = (rel ? y : 0) + ry2;
			const cubics = _arcToCubicBeziers(x, y, arx, ary, rot, laf, sf, ex, ey);
			for (const seg of cubics) {
				const prev = cur.nodes[cur.nodes.length - 1];
				const wp = _applyMat(ctm, seg.to[0], seg.to[1]);
				if (seg.line) {
					cur.nodes.push({x: wp[0], y: wp[1], in: null, out: null, smooth: false});
				} else {
					prev.out = _applyMat(ctm, seg.c1[0], seg.c1[1]);
					cur.nodes.push({x: wp[0], y: wp[1], in: _applyMat(ctm, seg.c2[0], seg.c2[1]), out: null, smooth: false});
				}
			}
			lastCubicCtrl = null; lastQuadCtrl = null;
			x = ex; y = ey;
		} else break;
	}
	for (const sp of subpaths) {
		for (const node of sp.nodes) {
			node.smooth = _isCollinearOpposite(node.x, node.y, node.in, node.out);
		}
	}
	return subpaths.filter(sp => sp.nodes.length >= (sp.closed ? 3 : 2));
}

function _strokeWidthToNib(worldWidth) {
	if (!(worldWidth > 0)) return undefined;
	const scale = worldWidth / 2.6;
	const approx = Math.round(1 + Math.pow(Math.max(0, (scale - 0.3) / 5.7), 0.72) * 24);
	return _rapierDrawNibLevel(_rapierDrawClamp(approx, 1, 25));
}

function _rapierDrawParseSVG(svgText, options = {}) {
	if (typeof svgText !== 'string' || !svgText.includes('<svg')) return null;
	try {
		const nativeRecipe = _rapierDrawReadRecipeFromSVGText(svgText);
		if (nativeRecipe) return nativeRecipe;
	} catch (_) {}

	const root = _parseXmlTree(svgText);
	if (!root) return null;

	const vbNums = (root.attrs.viewBox || root.attrs.viewbox || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
	const hasVb = vbNums.length === 4 && vbNums.every(Number.isFinite) && vbNums[2] > 0 && vbNums[3] > 0;
	const rawW = _parseLengthPx(root.attrs.width, 0), rawH = _parseLengthPx(root.attrs.height, 0);
	const vbX = hasVb ? vbNums[0] : 0, vbY = hasVb ? vbNums[1] : 0;
	const vbW = hasVb ? vbNums[2] : (rawW > 0 ? rawW : 512);
	const vbH = hasVb ? vbNums[3] : (rawH > 0 ? rawH : 512);

	let canvasW = rawW > 0 ? rawW : vbW;
	let canvasH = rawH > 0 ? rawH : vbH;
	const maxSide = Math.max(canvasW, canvasH);
	if (maxSide < 120) {
		const boost = 512 / Math.max(1, maxSide);
		canvasW *= boost; canvasH *= boost;
	} else if (maxSide > 4096) {
		const shrink = 2048 / maxSide;
		canvasW *= shrink; canvasH *= shrink;
	}
	canvasW = Math.max(32, Math.round(canvasW));
	canvasH = Math.max(32, Math.round(canvasH));
	let sxRoot = canvasW / vbW, syRoot = canvasH / vbH;
	if (Math.abs(sxRoot - syRoot) / Math.max(sxRoot, syRoot, 1e-6) < 0.01) syRoot = sxRoot;
	const rootCtm = [sxRoot, 0, 0, syRoot, -vbX * sxRoot, -vbY * syRoot];

	const cssRules = [];
	const idMap = new Map();
	const rawGrads = new Map();
	const walkDefs = (node, insideDefs = false) => {
		if (!node || node.tag === '#text') return;
		if (node.attrs?.id) idMap.set(node.attrs.id, node);
		if (node.tag === 'style') {
			const cssText = (node.children || []).map(c => c.text || '').join('');
			const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
			let rm;
			while ((rm = ruleRe.exec(cssText)) !== null) {
				const decls = _parseStyleDecls(rm[2]);
				for (const sel of rm[1].split(',').map(s => s.trim()).filter(Boolean)) {
					cssRules.push({sel, decls});
				}
			}
		}
		if (node.tag === 'lineargradient' || node.tag === 'radialgradient') {
			const gid = node.attrs?.id;
			if (gid) {
				const stops = [];
				for (const ch of node.children || []) {
					if (ch.tag === 'stop') {
						const st = {...ch.attrs, ..._parseStyleDecls(ch.attrs?.style)};
						if (st['stop-color']) stops.push(st['stop-color']);
					}
				}
				const ref = (node.attrs?.href || '').replace(/^#/, '');
				rawGrads.set(gid, {stops, ref});
			}
		}
		const nextInDefs = insideDefs || ['defs', 'clippath', 'mask', 'pattern', 'marker', 'symbol'].includes(node.tag);
		for (const ch of node.children || []) walkDefs(ch, nextInDefs);
	};
	walkDefs(root, false);

	const gradColors = new Map();
	for (const [gid] of rawGrads) {
		let cur = rawGrads.get(gid), guard = 0, stops = [];
		while (cur && guard++ < 8) {
			if (cur.stops.length) { stops = cur.stops; break; }
			cur = cur.ref ? rawGrads.get(cur.ref) : null;
		}
		if (stops.length) {
			const mid = _parseCssColor(stops[stops.length >> 1], null) || _parseCssColor(stops[0], null);
			if (mid?.hex) gradColors.set(gid, mid.hex);
		}
	}

	const PRESENTATION_KEYS = [
		'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
		'stroke-dasharray', 'opacity', 'color', 'display', 'visibility',
		'font-size', 'font-family', 'font-weight', 'font-style', 'text-anchor',
	];

	function resolveStyle(node, inherited) {
		const matched = {};
		const classes = new Set((node.attrs?.class || '').trim().split(/\s+/).filter(Boolean));
		for (const rule of cssRules) {
			if (rule.sel === node.tag || (rule.sel.startsWith('.') && classes.has(rule.sel.slice(1))) || (rule.sel.startsWith('#') && node.attrs?.id === rule.sel.slice(1))) {
				Object.assign(matched, rule.decls);
			}
		}
		const attrDecls = {};
		for (const k of PRESENTATION_KEYS) if (node.attrs?.[k] != null) attrDecls[k] = node.attrs[k];
		const inlineDecls = _parseStyleDecls(node.attrs?.style);
		const own = {...matched, ...attrDecls, ...inlineDecls};
		const merged = {...inherited};
		for (const [k, v] of Object.entries(own)) {
			if (v === 'inherit') continue;
			if (k === 'opacity') {
				const op = Number(v);
				if (Number.isFinite(op)) merged.opacity = (inherited.opacity ?? 1) * _rapierDrawClamp(op, 0, 1);
			} else {
				merged[k] = v;
			}
		}
		return merged;
	}

	const shapes = [];
	let shapeSeq = 0, groupSeq = 0;
	const nextId = () => 's' + (++shapeSeq);
	const nextGroup = () => 'g' + (++groupSeq);

	function applyPaintFields(style, ctm) {
		const curColor = _parseCssColor(style.color, gradColors)?.hex || '#121212';
		const fillParsed = style.fill != null ? _parseCssColor(style.fill, gradColors, curColor) : {hex: '#121212', alpha: 1};
		const strokeParsed = style.stroke != null ? _parseCssColor(style.stroke, gradColors, curColor) : {none: true};
		const fillOp = style['fill-opacity'] != null && Number.isFinite(Number(style['fill-opacity'])) ? _rapierDrawClamp(Number(style['fill-opacity']), 0, 1) : 1;
		const strokeOp = style['stroke-opacity'] != null && Number.isFinite(Number(style['stroke-opacity'])) ? _rapierDrawClamp(Number(style['stroke-opacity']), 0, 1) : 1;
		const ctmScale = Math.sqrt((Math.hypot(ctm[0], ctm[1]) ** 2 + Math.hypot(ctm[2], ctm[3]) ** 2) * 0.5) || 1;
		const swLocal = style['stroke-width'] != null ? _parseLengthPx(style['stroke-width'], 1, vbW) : 1;
		const swWorld = swLocal * ctmScale;
		const hasFill = !!(fillParsed && !fillParsed.none && fillParsed.alpha * fillOp > 0.02);
		const hasStroke = !!(strokeParsed && !strokeParsed.none && strokeParsed.alpha * strokeOp > 0.02 && swWorld > 0.05);
		if (!hasFill && !hasStroke) return null;

		const baseOp = (style.opacity ?? 1) * (hasFill ? fillParsed.alpha * fillOp : strokeParsed.alpha * strokeOp);
		const opacity = baseOp < 0.995 ? _rapierDrawClamp(Math.round(baseOp * 100) / 100, 0.05, 1) : undefined;
		const dashRaw = (style['stroke-dasharray'] || '').trim().toLowerCase();
		let dash;
		if (hasStroke && dashRaw && dashRaw !== 'none') {
			const nums = dashRaw.split(/[\s,]+/).map(n => parseFloat(n)).filter(Number.isFinite);
			if (nums.length && nums.some(n => n > 0)) dash = nums[0] <= swLocal * 1.4 ? 'dotted' : 'dashed';
		}
		const nib = hasStroke ? _strokeWidthToNib(swWorld) : undefined;
		return {
			hasFill,
			hasStroke,
			fillHex: hasFill ? fillParsed.hex : null,
			strokeHex: hasStroke ? strokeParsed.hex : null,
			nib,
			dash,
			opacity,
		};
	}

	function collectText(node, lines, state) {
		let cur = '';
		for (const ch of node.children || []) {
			if (ch.tag === '#text') {
				cur += ch.text.replace(/\s+/g, ' ');
			} else if (ch.tag === 'tspan') {
				const newLine = ch.attrs?.role === 'line' || ch.attrs?.dy != null && parseFloat(ch.attrs.dy) > 0 || (ch.attrs?.y != null && (cur.trim() || lines.length));
				if (cur.trim()) { lines.push(cur.trim()); cur = ''; }
				else if (newLine && lines.length) {   }
				const sub = [];
				collectText(ch, sub, state);
				if (sub.length) lines.push(...sub);
			}
		}
		if (cur.trim()) lines.push(cur.trim());
	}

	const SKIP_TAGS = new Set(['defs', 'style', 'metadata', 'title', 'desc', 'namedview', 'clippath', 'mask', 'pattern', 'marker', 'symbol', 'filter', 'lineargradient', 'radialgradient', 'script', 'foreignobject']);

	function walk(node, parentCtm, inheritedStyle, activeGroup, depth = 0, useCtx = null) {
		if (!node || node.tag === '#text' || (SKIP_TAGS.has(node.tag) && !(useCtx && node.tag === 'symbol')) || shapes.length >= 2000) return;
		const style = resolveStyle(node, inheritedStyle);
		if ((style.display || '').toLowerCase() === 'none' || (style.visibility || '').toLowerCase() === 'hidden') return;
		const ownMat = _parseTransform(node.attrs?.transform);
		let ctm = _mulMat(parentCtm, ownMat);
		const tag = node.tag;

		if (tag === 'svg' || tag === 'g' || tag === 'a' || tag === 'symbol') {
			if (tag === 'symbol' && useCtx) {
				const symVb = (node.attrs?.viewBox || node.attrs?.viewbox || '').trim().split(/[\s,]+/).filter(Boolean).map(Number);
				if (symVb.length === 4 && symVb.every(Number.isFinite) && symVb[2] > 0 && symVb[3] > 0) {
					const uw = _parseLengthPx(useCtx.width, symVb[2], vbW), uh = _parseLengthPx(useCtx.height, symVb[3], vbH);
					const usx = uw > 0 ? uw / symVb[2] : 1, usy = uh > 0 ? uh / symVb[3] : 1;
					ctm = _mulMat(ctm, [usx, 0, 0, usy, -symVb[0] * usx, -symVb[1] * usy]);
				}
			}
			let nextGroup = activeGroup;
			if (tag === 'g' && !activeGroup) {
				const isLayer = (node.attrs?.groupmode || '').toLowerCase() === 'layer';
				const elementChildren = (node.children || []).filter(c => c.tag !== '#text' && !SKIP_TAGS.has(c.tag));
				const isSingleRootWrapper = depth === 1 && (root.children || []).filter(c => c.tag !== '#text' && !SKIP_TAGS.has(c.tag)).length === 1;
				if (!isLayer && !isSingleRootWrapper && elementChildren.length >= 2) {
					nextGroup = nextGroup || nextGroupId();
				}
			}
			for (const ch of node.children || []) walk(ch, ctm, style, nextGroup, depth + 1);
			return;
		}

		if (tag === 'use' && depth < 12) {
			const refId = (node.attrs?.href || '').replace(/^#/, '');
			const target = refId ? idMap.get(refId) : null;
			if (target && target !== node) {
				const tx = _parseLengthPx(node.attrs?.x, 0, vbW), ty = _parseLengthPx(node.attrs?.y, 0, vbH);
				const useCtm = tx || ty ? _mulMat(ctm, [1, 0, 0, 1, tx, ty]) : ctm;
				walk(target, useCtm, style, activeGroup, depth + 1, {width: node.attrs?.width, height: node.attrs?.height});
			}
			return;
		}

		if (tag === 'image') {
			const href = node.attrs?.href || '';
			if (_rapierDrawValidRaster(href, Infinity)) {
				const x = _parseLengthPx(node.attrs?.x, 0, vbW), y = _parseLengthPx(node.attrs?.y, 0, vbH);
				const iw = _parseLengthPx(node.attrs?.width, vbW, vbW), ih = _parseLengthPx(node.attrs?.height, vbH, vbH);
				if (iw > 0 && ih > 0) {
					const c = _applyMat(ctm, x + iw / 2, y + ih / 2);
					const sx = Math.hypot(ctm[0], ctm[1]), sy = Math.hypot(ctm[2], ctm[3]);
					const rot = Math.atan2(ctm[1], ctm[0]);
					shapes.push({
						id: nextId(),
						recognized: 'paint',
						geom: {cx: c[0], cy: c[1], w: Math.max(1, iw * sx), h: Math.max(1, ih * sy), rot},
						raster: href,
						...(activeGroup ? {group: activeGroup} : {}),
					});
				}
			}
			return;
		}

		if (tag === 'text') {
			const lines = [];
			collectText(node, lines, {});
			const label = lines.join('\n').trim();
			if (!label) return;
			const paint = applyPaintFields(style, ctm);
			const ink = paint?.fillHex || paint?.strokeHex || '#121212';
			const firstTspan = (node.children || []).find(c => c.tag === 'tspan');
			const x = _parseLengthPx(node.attrs?.x ?? firstTspan?.attrs?.x, 0, vbW);
			const y = _parseLengthPx(node.attrs?.y ?? firstTspan?.attrs?.y, 0, vbH);
			const fontSizeLocal = _parseLengthPx(style['font-size'], 16, vbH);
			const ctmScale = Math.hypot(ctm[2], ctm[3]) || Math.hypot(ctm[0], ctm[1]) || 1;
			const textSize = _rapierDrawClamp(Math.round(fontSizeLocal * ctmScale), 6, 512);
			const rot = Math.atan2(ctm[1], ctm[0]);
			const anchorRaw = (style['text-anchor'] || 'start').toLowerCase();
			const labelAlign = anchorRaw === 'middle' ? 'middle' : anchorRaw === 'end' ? 'end' : 'start';
			const approxW = Math.max(...lines.map(l => l.length)) * fontSizeLocal * 0.56;
			const localCx = x + (labelAlign === 'start' ? approxW * 0.5 : labelAlign === 'end' ? -approxW * 0.5 : 0);
			const localCy = y - fontSizeLocal * 0.35 + ((lines.length - 1) * fontSizeLocal * 1.2) * 0.5;
			const wc = _applyMat(ctm, localCx, localCy);
			const fam = (style['font-family'] || '').toLowerCase();
			const textFont = /mono|courier|consolas|code/.test(fam) ? 'mono' : /serif|times|georgia|garamond/.test(fam) && !/sans/.test(fam) ? 'serif' : 'sans';
			const textBold = /bold|[6-9]00/.test(String(style['font-weight'] || ''));
			const textItalic = /italic|oblique/.test(String(style['font-style'] || ''));
			shapes.push({
				id: nextId(),
				recognized: 'text',
				label: label.slice(0, 2000),
				ink,
				textSize,
				textFont,
				labelAlign,
				...(textBold ? {textBold: true} : {}),
				...(textItalic ? {textItalic: true} : {}),
				...(paint?.opacity != null ? {opacity: paint.opacity} : {}),
				...(activeGroup ? {group: activeGroup} : {}),
				geom: {cx: wc[0], cy: wc[1], rot},
			});
			return;
		}

		const paint = applyPaintFields(style, ctm);
		if (!paint) return;
		const common = {
			id: nextId(),
			...(paint.opacity != null ? {opacity: paint.opacity} : {}),
			...(activeGroup ? {group: activeGroup} : {}),
		};

		const noShear = Math.abs(ctm[0] * ctm[2] + ctm[1] * ctm[3]) < 1e-4 && (ctm[0] * ctm[3] - ctm[1] * ctm[2]) > 0;
		const sx = Math.hypot(ctm[0], ctm[1]), sy = Math.hypot(ctm[2], ctm[3]), rot = Math.atan2(ctm[1], ctm[0]);

		if (tag === 'rect') {
			const x = _parseLengthPx(node.attrs?.x, 0, vbW), y = _parseLengthPx(node.attrs?.y, 0, vbH);
			const rw = _parseLengthPx(node.attrs?.width, 0, vbW), rh = _parseLengthPx(node.attrs?.height, 0, vbH);
			if (!(rw > 0 && rh > 0)) return;
			const rx = _parseLengthPx(node.attrs?.rx ?? node.attrs?.ry, 0, rw);
			if (noShear && sx > 1e-4 && sy > 1e-4) {
				const wc = _applyMat(ctm, x + rw / 2, y + rh / 2);
				const ww = Math.max(1, rw * sx), wh = Math.max(1, rh * sy);
				const corner = rx > 0 ? _rapierDrawClamp((rx * Math.min(sx, sy)) / Math.min(ww, wh), 0.01, 0.5) : undefined;
				shapes.push({
					...common,
					recognized: 'rect',
					style: paint.hasFill ? 'solid' : 'outline',
					ink: paint.hasFill ? paint.fillHex : paint.strokeHex,
					...(paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
					...(paint.nib != null ? {nib: paint.nib} : {}),
					...(!paint.hasFill && paint.dash ? {dash: paint.dash} : {}),
					...(corner ? {corner} : {}),
					geom: {cx: wc[0], cy: wc[1], w: ww, h: wh, rot},
				});
				return;
			}
			const corners = [[x, y], [x + rw, y], [x + rw, y + rh], [x, y + rh]].map(p => _applyMat(ctm, p[0], p[1]));
			const sub = [{closed: true, nodes: corners.map(p => ({x: p[0], y: p[1], in: null, out: null, smooth: false}))}];
			const enc = _rapierDrawEditablePathToOrnament(sub);
			if (enc) {
				shapes.push({
					...common,
					recognized: 'ornament',
					style: paint.hasFill ? (paint.hasStroke ? 'solid' : null) : 'outline',
					ink: paint.hasFill ? paint.fillHex : paint.strokeHex,
					...(paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
					...(paint.nib != null ? {nib: paint.nib} : {}),
					geom: enc.geom,
					ornament: enc.ornament,
				});
			}
			return;
		}

		if (tag === 'circle' || tag === 'ellipse') {
			const cx = _parseLengthPx(node.attrs?.cx, 0, vbW), cy = _parseLengthPx(node.attrs?.cy, 0, vbH);
			const rx = tag === 'circle' ? _parseLengthPx(node.attrs?.r, 0, vbW) : _parseLengthPx(node.attrs?.rx, 0, vbW);
			const ry = tag === 'circle' ? rx : _parseLengthPx(node.attrs?.ry, 0, vbH);
			if (!(rx > 0 && ry > 0)) return;
			if (noShear && sx > 1e-4 && sy > 1e-4) {
				const wc = _applyMat(ctm, cx, cy);
				const wrx = Math.max(1, rx * sx), wry = Math.max(1, ry * sy);
				const isCircle = Math.abs(wrx - wry) <= 1e-2;
				shapes.push({
					...common,
					recognized: isCircle ? 'circle' : 'ellipse',
					style: paint.hasFill ? 'solid' : 'outline',
					ink: paint.hasFill ? paint.fillHex : paint.strokeHex,
					...(paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
					...(paint.nib != null ? {nib: paint.nib} : {}),
					...(!paint.hasFill && paint.dash ? {dash: paint.dash} : {}),
					geom: isCircle ? {cx: wc[0], cy: wc[1], r: wrx} : {cx: wc[0], cy: wc[1], rx: wrx, ry: wry, rot},
				});
				return;
			}
		}

		if (tag === 'line') {
			const x1 = _parseLengthPx(node.attrs?.x1, 0, vbW), y1 = _parseLengthPx(node.attrs?.y1, 0, vbH);
			const x2 = _parseLengthPx(node.attrs?.x2, 0, vbW), y2 = _parseLengthPx(node.attrs?.y2, 0, vbH);
			const p1 = _applyMat(ctm, x1, y1), p2 = _applyMat(ctm, x2, y2);
			const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
			if (dist < 1e-4) return;
			const endPt = dist < 0.5 ? [p1[0] + 0.5, p1[1]] : p2;
			shapes.push({
				...common,
				recognized: 'line',
				style: 'plain',
				ink: paint.strokeHex || paint.fillHex || '#121212',
				...(paint.nib != null ? {nib: paint.nib} : {}),
				...(paint.dash ? {dash: paint.dash} : {}),
				geom: {x1: p1[0], y1: p1[1], x2: endPt[0], y2: endPt[1]},
			});
			return;
		}

		if (tag === 'polygon' || tag === 'polyline') {
			const nums = (node.attrs?.points || '').match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) || [];
			const pts = [];
			for (let k = 0; k + 1 < nums.length; k += 2) pts.push(_applyMat(ctm, nums[k], nums[k + 1]));
			if (pts.length < 2) return;
			const closed = tag === 'polygon';
			if (!closed && pts.length === 2 && !paint.hasFill) {
				if (Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]) >= 0.5) {
					shapes.push({
						...common,
						recognized: 'line',
						style: 'plain',
						ink: paint.strokeHex || paint.fillHex || '#121212',
						...(paint.nib != null ? {nib: paint.nib} : {}),
						...(paint.dash ? {dash: paint.dash} : {}),
						geom: {x1: pts[0][0], y1: pts[0][1], x2: pts[1][0], y2: pts[1][1]},
					});
				}
				return;
			}
			if (closed && pts.length === 3) {
				const area2 = Math.abs((pts[1][0] - pts[0][0]) * (pts[2][1] - pts[0][1]) - (pts[1][1] - pts[0][1]) * (pts[2][0] - pts[0][0]));
				if (area2 > 1) {
					shapes.push({
						...common,
						recognized: 'triangle',
						style: paint.hasFill ? 'solid' : 'outline',
						ink: paint.hasFill ? paint.fillHex : paint.strokeHex,
						...(paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
						...(paint.nib != null ? {nib: paint.nib} : {}),
						...(!paint.hasFill && paint.dash ? {dash: paint.dash} : {}),
						geom: {p: pts},
					});
					return;
				}
			}
			const sub = [{closed: closed || paint.hasFill, nodes: pts.map(p => ({x: p[0], y: p[1], in: null, out: null, smooth: false}))}];
			const enc = _rapierDrawEditablePathToOrnament(sub);
			if (enc) {
				const isOpen = enc.ornament.open === true;
				shapes.push({
					...common,
					recognized: 'ornament',
					style: isOpen || !paint.hasFill ? 'outline' : (paint.hasStroke ? 'solid' : null),
					ink: !isOpen && paint.hasFill ? paint.fillHex : (paint.strokeHex || paint.fillHex),
					...(!isOpen && paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
					...(paint.nib != null ? {nib: paint.nib} : {}),
					...((isOpen || !paint.hasFill) && paint.dash ? {dash: paint.dash} : {}),
					geom: enc.geom,
					ornament: enc.ornament,
				});
			}
			return;
		}

		if (tag === 'path' || tag === 'circle' || tag === 'ellipse') {
			let dAttr = node.attrs?.d || '';
			if (!dAttr && (tag === 'circle' || tag === 'ellipse')) {
				const cx = _parseLengthPx(node.attrs?.cx, 0, vbW), cy = _parseLengthPx(node.attrs?.cy, 0, vbH);
				const rx = tag === 'circle' ? _parseLengthPx(node.attrs?.r, 0, vbW) : _parseLengthPx(node.attrs?.rx, 0, vbW);
				const ry = tag === 'circle' ? rx : _parseLengthPx(node.attrs?.ry, 0, vbH);
				dAttr = `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`;
			}
			const subpaths = _parseSvgPathData(dAttr, ctm);
			if (!subpaths.length) return;
			if (paint.hasFill && !paint.hasStroke) {
				for (const sp of subpaths) if (sp.nodes.length >= 3) sp.closed = true;
			}
			const enc = _rapierDrawEditablePathToOrnament(subpaths);
			if (!enc) return;
			const isOpen = enc.ornament.open === true;
			if (isOpen && paint.hasFill && paint.hasStroke) {
				const closedCopy = _rapierDrawCloneEditablePath(subpaths).map(sp => ({...sp, closed: sp.nodes.length >= 3}));
				const encFill = _rapierDrawEditablePathToOrnament(closedCopy);
				if (encFill && !encFill.ornament.open) {
					shapes.push({
						...common,
						recognized: 'ornament',
						style: null,
						ink: paint.fillHex,
						geom: encFill.geom,
						ornament: encFill.ornament,
					});
				}
				shapes.push({
					...common,
					id: nextId(),
					recognized: 'ornament',
					style: 'outline',
					ink: paint.strokeHex,
					...(paint.nib != null ? {nib: paint.nib} : {}),
					...(paint.dash ? {dash: paint.dash} : {}),
					geom: enc.geom,
					ornament: enc.ornament,
				});
				return;
			}
			shapes.push({
				...common,
				recognized: 'ornament',
				style: isOpen || !paint.hasFill ? 'outline' : (paint.hasStroke ? 'solid' : null),
				ink: !isOpen && paint.hasFill ? paint.fillHex : (paint.strokeHex || paint.fillHex),
				...(!isOpen && paint.hasFill && paint.hasStroke ? {border: paint.strokeHex} : {}),
				...(paint.nib != null ? {nib: paint.nib} : {}),
				...((isOpen || !paint.hasFill) && paint.dash ? {dash: paint.dash} : {}),
				geom: enc.geom,
				ornament: enc.ornament,
			});
		}
	}

	function nextGroupId() { return nextGroup(); }
	walk(root, rootCtm, {opacity: 1}, options.groupAll ? nextGroupId() : null, 0);
	if (!shapes.length) return null;

	const validShapes = [];
	for (const candidate of shapes) {
		const single = _rapierDrawAdmitRecipe({version: RAPIER_DRAW_VERSION, canvas: {w: canvasW, h: canvasH}, strokes: [], shapes: [candidate]}, true);
		if (single?.shapes?.length) validShapes.push(candidate);
	}
	if (!validShapes.length) return null;
	return _rapierDrawAdmitRecipe({
		version: RAPIER_DRAW_VERSION,
		canvas: {w: canvasW, h: canvasH},
		strokes: [],
		shapes: validShapes,
	}, true);
}


function _findBalancedGroupEnd(xml, openAt) {
	const re = /<g(?:\s[^>]*)?>|<\/g>/g;
	re.lastIndex = openAt;
	let depth = 0, m;
	while ((m = re.exec(xml)) !== null) {
		if (m[0][1] === '/') {
			depth--;
			if (depth === 0) return m.index + m[0].length;
		} else if (!m[0].endsWith('/>')) {
			depth++;
		}
	}
	return -1;
}

function _rapierDrawCleanSVG(svg) {
	if (typeof svg !== 'string' || !svg) return '';
	let out = svg.replace(/<metadata\b[^>]*id=["']rapier-(?:draw|ledger)["'][^>]*>[\s\S]*?<\/metadata>/g, '').replace(/<defs\b[^>]*data-rapier-ledger-rasters=[^>]*>[\s\S]*?<\/defs>/g, '');
	const bgStyleRe = /<style>\.(rapier-bg-[A-Za-z0-9_-]+)-d\{display:none\}@media\s*\(prefers-color-scheme:dark\)\{[^<]*\}<\/style>/g;
	let bm;
	while ((bm = bgStyleRe.exec(out)) !== null) {
		const id = bm[1], lightOpen = '<g class="' + id + '-l">', darkOpen = '<g class="' + id + '-d">';
		const lightStart = bm.index + bm[0].length;
		if (!out.startsWith(lightOpen, lightStart)) continue;
		const lightEnd = _findBalancedGroupEnd(out, lightStart);
		if (lightEnd < 0 || !out.startsWith(darkOpen, lightEnd)) continue;
		const darkEnd = _findBalancedGroupEnd(out, lightEnd);
		if (darkEnd < 0) continue;
		const lightInner = out.slice(lightStart + lightOpen.length, lightEnd - 4);
		out = out.slice(0, bm.index) + '<g>' + lightInner + '</g>' + out.slice(darkEnd);
		bgStyleRe.lastIndex = bm.index;
	}
	out = out
		.replace(/<style>@media\s*\(prefers-color-scheme:dark\)\{[\s\S]*?<\/style>/g, '')
		.replace(/\s+(?:data-[a-z0-9-]+|role)=(?:"[^"]*"|'[^']*')/gi, '');
	if (!out.includes('#rapier-paint-ink')) {
		out = out.replace(/<defs><filter\b[^>]*id=["']rapier-paint-ink["'][^>]*>[\s\S]*?<\/filter><\/defs>/g, '');
	}
	if (/<image\b/i.test(out)) {
		if (!/\sxmlns:xlink=/.test(out)) out = out.replace('<svg ', '<svg xmlns:xlink="http://www.w3.org/1999/xlink" ');
		out = out.replace(/(<image\b[^>]*?)\shref=("[^"]*"|'[^']*')/g, (m, lead, val) => /\sxlink:href=/.test(lead) ? m : lead + ' xlink:href=' + val);
	}
	return out;
}

function _rapierDrawExportSVG(input, measure, renderOptions) {
	return _rapierDrawCleanSVG(_rapierDrawBuildSVG(input, measure, true, renderOptions));
}

export {
	_rapierDrawRDPWeighted,
	_rapierDrawLabelFraction,
	_rapierDrawOrnamentSubpaths,
	_rapierDrawPointInOrnament,
	_rapierDrawCanEditPath,
	_rapierDrawCloneEditablePath,
	_rapierDrawShapeToEditablePath,
	_rapierDrawEditablePathToOrnament,
	_rapierDrawApplyEditablePath,
	_rapierDrawMovePathNode,
	_rapierDrawMovePathControl,
	_rapierDrawPathSegmentMidpoints,
	_rapierDrawAddPathNode,
	_rapierDrawCanDeletePathNode,
	_rapierDrawDeletePathNode,
	_rapierDrawSetPathNodeMode,
	_rapierDrawCanCombineShapes,
	_rapierDrawCombineShapes,
	_rapierDrawParseSVG,
	_rapierDrawExportSVG,
	_rapierDrawCleanSVG,
};
