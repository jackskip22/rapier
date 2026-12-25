// SPDX-License-Identifier: AGPL-3.0-only
import {RAPIER_DRAW_PENS, RAPIER_DRAW_LABEL_MAX, RAPIER_DRAW_HEADS, RAPIER_DRAW_NIB_MIN, RAPIER_DRAW_NIB_MAX, _rapierDrawApplyShapesPatch, _rapierDrawFigureFault, _rapierDrawRouteChanges, _rapierDrawSetLineGeometry, _rapierDrawStrokeSamples, _rapierDrawDefaultStyle, _rapierDrawInkView, _rapierDrawSpatial as spatial, _rapierDrawAdmitRecipe, _rapierDrawAnchorFrame, _rapierDrawBrushesFor, _rapierDrawStylesFor, _rapierDrawValidInk, RAPIER_DRAW_DIAGRAM, _rapierDrawArrowRoutePoints, _rapierDrawClamp, _rapierDrawDashActive, _rapierDrawBorderActive, _rapierDrawRectPolygon, _rapierDrawRerouteBoundArrows, _rapierDrawResolveBindAnchor, _rapierDrawRouteBBoxFromPoints, _rapierDrawShapeBBoxIn, _rapierDrawShapePaintedBBoxIn, _rapierDrawShapePaintsInk, _rapierDrawShapeStroke, _rapierDrawTextFrame, _rapierDrawTextLayout, _rapierDrawKeepPoints, _rapierDrawKeptPoints, _rapierDrawKeptShape, _rapierDrawWritableShape, _rapierDrawWriteShape, _rapierDrawRenumberShape} from "./core.mjs";
import {admitText} from "./text.mjs";
import {fillEffect, admitEffect, remapRefractionSources, remapRefractionRecipeSources} from "./effects.mjs";
import {FRAMES, AXES, clone, frozenPoints, fail, pointOK, geomOK, _rapierDrawRotatePt, _rapierDrawBindAnchorFor, anchorsFor, replaceAnchors, multiply, inverse, transformShape, rotationMatrix, _rapierDrawRotateShape, contentBox, contentTiltBox, _rapierDrawLocalShapeBBox, _rapierDrawLocalSelectionBox, union} from "./edit-core.mjs";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const jsonCopy = value => !value || typeof value !== 'object' || _rapierDrawKeptPoints(value) || _rapierDrawKeptShape(value) ? value : Array.isArray(value) ? value.map(jsonCopy)
	: Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, jsonCopy(v)]));
function jsonEqual(a, b) {
	if (a === b) return true;
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return JSON.stringify(a) === JSON.stringify(b);
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => jsonEqual(v === undefined ? null : v, b[i] === undefined ? null : b[i]));
	const keys = Object.keys(a).filter(key => a[key] !== undefined), other = Object.keys(b).filter(key => b[key] !== undefined);
	return keys.length === other.length && keys.every((key, i) => key === other[i] && jsonEqual(a[key], b[key]));
}
const signature = recipe => ({ ...recipe, fonts: recipe.fonts?.map(font => font.id) });
const SHAPES = Symbol('shapes'), STROKES = Symbol('strokes');
function editSnapshot(recipe) {
	const sig = signature(recipe), list = Array.isArray(sig.shapes) && Array.isArray(sig.strokes);
	if (!list) return {whole: jsonCopy(sig)};
	const head = jsonCopy({...sig, shapes: 'shapes', strokes: 'strokes'});
	const bare = stroke => stroke && typeof stroke === 'object' && !Array.isArray(stroke) && _rapierDrawKeptPoints(stroke.pts) && Object.keys(stroke).every(key => key === 'pts' || stroke[key] === undefined);
	return {head, [SHAPES]: sig.shapes.map(jsonCopy), [STROKES]: sig.strokes.map(stroke => bare(stroke) ? {pts: stroke.pts} : jsonCopy(stroke))};
}
function editSame(before, after) {
	if (before.whole !== undefined) return jsonEqual(before.whole, after);
	if (!Array.isArray(after.shapes) || !Array.isArray(after.strokes) || !jsonEqual(before.head, {...after, shapes: 'shapes', strokes: 'strokes'})) return false;
	const shapes = before[SHAPES], strokes = before[STROKES], same = (a, b) => jsonEqual(a === undefined ? null : a, b === undefined ? null : b);
	return shapes.length === after.shapes.length && shapes.every((shape, i) => shape === after.shapes[i] || same(shape, after.shapes[i])) &&
		strokes.length === after.strokes.length && strokes.every((stroke, i) => {
			const next = after.strokes[i];
			if (next && typeof next === 'object' && !Array.isArray(next) && stroke.pts !== undefined && next.pts === stroke.pts && Object.keys(stroke).length === 1 && Object.hasOwn(stroke, 'pts') && Object.keys(next).every(key => key === 'pts' || next[key] === undefined)) return true;
			return same(stroke, next);
		});
}
function _rapierDrawReleaseAuthorPaint(shape, change) {
	const own = shape.authorStyle;
	if (!own) return;
	if (change.style != null && change.style !== 'solid' && own.fill) { shape.ink = own.fill; delete own.fill; }
	if (change.ink !== undefined) delete own[(change.style || shape.style) === 'solid' ? 'fill' : 'stroke'];
	if (change.border !== undefined) delete own.stroke;
	if (!Object.keys(own).length) delete shape.authorStyle;
}
function _rapierDrawTranslateGeom(kind, geom, dx, dy) {
	if (geom.p) return geomOK({ ...geom, p: geom.p.map(p => [p[0] + dx, p[1] + dy]) });
	if (kind === 'line' || kind === 'arrow') return geomOK({ ...geom, x1: geom.x1 + dx, y1: geom.y1 + dy, x2: geom.x2 + dx, y2: geom.y2 + dy });
	return geomOK({ ...geom, cx: geom.cx + dx, cy: geom.cy + dy });
}
function _rapierDrawTranslateShape(shape, recipe, dx, dy) {
	const geom = shape.geom && _rapierDrawTranslateGeom(shape.recognized, shape.geom, dx, dy), stroke = _rapierDrawShapeStroke(shape, recipe);
	const points = stroke?.pts.map(p => pointOK([p[0] + dx, p[1] + dy]).concat(p.slice(2))), grow = shape.labelGrow?.slice();
	if (grow) { grow[4] += dx - grow[0] * dx - grow[2] * dy; grow[5] += dy - grow[1] * dx - grow[3] * dy; inverse(grow); }
	if (geom) shape.geom = geom;
	if (points) stroke.pts = frozenPoints(points);
	if (grow) shape.labelGrow = grow;
	return shape;
}
const RAPIER_DRAW_FACE_GAP = 16;
const FACES = [[[.5, 1], [.5, 0], (a, b) => b.minY - a.maxY], [[.5, 0], [.5, 1], (a, b) => a.minY - b.maxY],
	[[1, .5], [0, .5], (a, b) => b.minX - a.maxX], [[0, .5], [1, .5], (a, b) => a.minX - b.maxX]];
function _rapierDrawRefaceArrows(moved, recipe) {
	const byId = new Map(recipe.shapes.map(shape => [shape.id, shape]));
	for (const arrow of recipe.shapes) {
		if (arrow.route !== 'auto') continue;
		const start = arrow.bind?.start, end = arrow.bind?.end;
		if (!start || !end || (!moved.has(start.to) && !moved.has(end.to)) || start.to === end.to) continue;
		const from = byId.get(start.to), to = byId.get(end.to);
		if (!from?.geom || !to?.geom || from.geom.rot || to.geom.rot) continue;
		const face = FACES.findIndex(([s, e]) => s[1] === .5 ? start.ax === s[0] && end.ax === e[0] && start.ay > 0 && start.ay < 1 && end.ay > 0 && end.ay < 1
			: start.ay === s[1] && end.ay === e[1] && start.ax > 0 && start.ax < 1 && end.ax > 0 && end.ax < 1);
		if (face < 0) continue;
		const a = _rapierDrawShapeBBoxIn(from, recipe), b = _rapierDrawShapeBBoxIn(to, recipe);
		if (!a || !b || FACES[face][2](a, b) >= RAPIER_DRAW_FACE_GAP) continue;
		let best = face, room = FACES[face][2](a, b);
		FACES.forEach(([, , gap], i) => { const g = gap(a, b); if (g > room) { room = g; best = i; } });
		if (best === face || room < RAPIER_DRAW_FACE_GAP) continue;
		const [s, e] = FACES[best];
		const fraction = bind => FACES[face][0][1] === .5 ? bind.ay : bind.ax;
		arrow.bind.start = {...start, ax: s[1] === .5 ? s[0] : fraction(start), ay: s[1] === .5 ? fraction(start) : s[1]};
		arrow.bind.end = {...end, ax: e[1] === .5 ? e[0] : fraction(end), ay: e[1] === .5 ? fraction(end) : e[1]};
	}
}
function _rapierDrawResizeShape(shape, recipe, box, nextBox, manual = true) {
	const width = box.maxX - box.minX, height = box.maxY - box.minY;
	const sx = width ? (nextBox.maxX - nextBox.minX) / width : 1, sy = height ? (nextBox.maxY - nextBox.minY) / height : 1;
	const resized = manual && (Math.abs(Math.abs(sx) - 1) > 1e-10 || Math.abs(Math.abs(sy) - 1) > 1e-10);
	transformShape(shape, recipe, [sx, 0, 0, sy, nextBox.minX - box.minX * sx, nextBox.minY - box.minY * sy], !resized);
	if (resized) delete shape.labelGrow;
	return shape;
}
function rotateDrawing(recipe, angle) {
	const box = contentBox(recipe);
	if (!angle || !box) return recipe;
	const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
	const next = { ...recipe, strokes: recipe.strokes.map(stroke => stroke ? { pts: stroke.pts.map(p => p.slice()) } : stroke), shapes: recipe.shapes.map(clone) };
	for (const shape of next.shapes) _rapierDrawRotateShape(shape, next, cx, cy, angle);
	_rapierDrawRerouteBoundArrows(next);
	next.angle = (((next.angle || 0) + angle * 180 / Math.PI) % 360 + 360) % 360;
	return _rapierDrawAdmitRecipe(next) || next;
}
function _rapierDrawResizeShapeLocal(shape, recipe, theta, pivot, box, nextBox, manual = true) {
	if (!theta) return _rapierDrawResizeShape(shape, recipe, box, nextBox, manual);
	const width = box.maxX - box.minX, height = box.maxY - box.minY;
	const sx = width ? (nextBox.maxX - nextBox.minX) / width : 1, sy = height ? (nextBox.maxY - nextBox.minY) / height : 1;
	const resized = manual && (Math.abs(Math.abs(sx) - 1) > 1e-10 || Math.abs(Math.abs(sy) - 1) > 1e-10);
	const scaleMatrix = [sx, 0, 0, sy, nextBox.minX - box.minX * sx, nextBox.minY - box.minY * sy];
	const matrix = multiply(rotationMatrix(pivot[0], pivot[1], theta), multiply(scaleMatrix, rotationMatrix(pivot[0], pivot[1], -theta)));
	transformShape(shape, recipe, matrix, !resized);
	if (resized) delete shape.labelGrow;
	return shape;
}
function memberAngle(shape, recipe) {
	if (shape.geom && typeof shape.geom.rot === 'number') return shape.geom.rot;
	const f = _rapierDrawAnchorFrame(shape, recipe);
	return f ? Math.atan2(f.uy, f.ux) : null;
}
function selectionFrame(recipe, ids) {
	const wanted = new Set(ids), shapes = recipe.shapes.filter(shape => wanted.has(shape.id));
	if (!shapes.length) return null;
	const pageBox = union(shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe)));
	const norm = a => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
	const axis = a => ((a % Math.PI) + Math.PI) % Math.PI;
	const tiltable = shapes.filter(shape => shape.recognized !== 'circle');
	const raw = tiltable.map(shape => memberAngle(shape, recipe));
	const eligible = raw.every(a => a != null);
	const axes = eligible ? raw.map(axis) : [];
	const axisDiff = (a, b) => { const d = Math.abs(a - b); return Math.min(d, Math.PI - d); };
	const shared = eligible && axes.every(a => axisDiff(a, axes[0]) < 1e-3);
	const theta = shared && axes.length && axisDiff(axes[0], 0) > 1e-3 ? norm(raw[0]) : 0;
	if (!theta) return { theta: 0, pivot: null, box: pageBox };
	const pivot = [(pageBox.minX + pageBox.maxX) / 2, (pageBox.minY + pageBox.maxY) / 2];
	return { theta, pivot, box: _rapierDrawLocalSelectionBox(recipe, ids, theta, pivot) };
}
function anchorResizeLocal(recipe, ids, theta, pivot, next, anchor) {
	if (!theta) return anchorResize(recipe, ids, next, anchor);
	if (![anchor.x, anchor.y].every(n => n === 0 || n === .5 || n === 1)) fail();
	_rapierDrawRerouteBoundArrows(recipe);
	const box = _rapierDrawLocalSelectionBox(recipe, ids, theta, pivot);
	if (!box) return;
	const x = next.minX + (next.maxX - next.minX) * anchor.x, y = next.minY + (next.maxY - next.minY) * anchor.y;
	const dx0 = x - box.minX - (box.maxX - box.minX) * (next.maxX >= next.minX ? anchor.x : 1 - anchor.x);
	const dy0 = y - box.minY - (box.maxY - box.minY) * (next.maxY >= next.minY ? anchor.y : 1 - anchor.y);
	if (Math.abs(dx0) <= 1e-8 && Math.abs(dy0) <= 1e-8) return;
	const cs = Math.cos(theta), sn = Math.sin(theta), dx = dx0 * cs - dy0 * sn, dy = dx0 * sn + dy0 * cs;
	const wanted = new Set(ids);
	for (const shape of recipe.shapes) if (wanted.has(shape.id)) _rapierDrawTranslateShape(shape, recipe, dx, dy);
}
function identity(m) { return m.every((n, i) => Math.abs(n - (i === 0 || i === 3 ? 1 : 0)) <= (i < 4 ? 1e-10 : 1e-8)); }
function _rapierDrawScaleLabels(shapes, box, next) {
	const w = box.maxX - box.minX, h = box.maxY - box.minY, scale = w ? Math.abs(next.maxX - next.minX) / w : h ? Math.abs(next.maxY - next.minY) / h : 1;
	if (shapes.length < 2 || !(scale > 0) || Math.abs(scale - 1) < 1e-12) return;
	for (const shape of shapes) if (shape.label) {
		if (shape.recognized !== 'text') shape.textSize = _rapierDrawClamp((shape.textSize ?? 14) * scale, 6, 512);
		if (shape.labelWidth) shape.labelWidth = _rapierDrawClamp(shape.labelWidth * scale, 6, 65536);
	}
}
function _rapierDrawLabelFloorBox(shapes, box, next, anchor) {
	const w = box.maxX - box.minX, h = box.maxY - box.minY, nw = next.maxX - next.minX, nh = next.maxY - next.minY;
	const scale = w ? Math.abs(nw) / w : h ? Math.abs(nh) / h : 1;
	if (shapes.length < 2 || !(scale > 0) || scale >= 1) return next;
	let least = Infinity;
	for (const shape of shapes) if (shape.label && shape.recognized !== 'text') least = Math.min(least, shape.textSize ?? 14);
	const floor = Math.min(1, 6 / least);
	if (!(scale < floor)) return next;
	const k = floor / scale, x = next.minX + nw * anchor.x, y = next.minY + nh * anchor.y;
	return {minX: x - (x - next.minX) * k, maxX: x + (next.maxX - x) * k, minY: y - (y - next.minY) * k, maxY: y + (next.maxY - y) * k};
}
function _rapierDrawFitText(shape, recipe) {
	if (!shape.labelGrow && (!shape.label || !shape.labelIn)) return shape;
	if (!_rapierDrawTextFrame(shape, recipe)) return shape;
	const old = shape.labelGrow || [1, 0, 0, 1, 0, 0], undo = inverse(old), draft = clone(shape), scene = { ...recipe, shapes: [], strokes: [] };
	draft.id = ''; draft.stroke = null; draft.asDrawn = false; delete draft.labelGrow;
	if (!identity(old)) transformShape(draft, scene, undo);
	let grow = [1, 0, 0, 1, 0, 0], settled = !shape.label || !shape.labelIn;
	for (let i = 0; !settled && i < 8; i++) {
		const layout = _rapierDrawTextLayout(draft, scene), frame = layout.shapeFrame;
		if (!frame || !(frame.w * layout.fitScaleX > 0) || !(frame.h * layout.fitScaleY > 0)) fail('drawing_geometry_limit');
		let sx = Math.max(1, layout.requiredWidth / (frame.w * layout.fitScaleX)), sy = Math.max(1, layout.requiredHeight / (frame.h * layout.fitScaleY));
		if (draft.recognized === 'circle') sx = sy = Math.max(sx, sy);
		if (Math.max(sx, sy) <= 1 + 1e-8) { settled = true; break; }
		const { ux, uy, vx, vy } = frame, x = frame.cx - vx * frame.h / 2, y = frame.cy - vy * frame.h / 2;
		const a = sx * ux * ux + sy * vx * vx, b = sx * ux * uy + sy * vx * vy, c = sx * uy * ux + sy * vy * vx, d = sx * uy * uy + sy * vy * vy;
		const matrix = [a, b, c, d, x - a * x - c * y, y - b * x - d * y];
		grow = multiply(matrix, grow); inverse(grow);
		transformShape(draft, scene, matrix);
	}
	if (!settled) {
		const layout = _rapierDrawTextLayout(draft, scene), frame = layout.shapeFrame;
		settled = !!frame && layout.requiredWidth <= frame.w * layout.fitScaleX * (1 + 1e-8) && layout.requiredHeight <= frame.h * layout.fitScaleY * (1 + 1e-8);
	}
	if (!settled) fail('drawing_geometry_limit');
	const delta = multiply(grow, undo);
	if (!identity(delta)) transformShape(shape, recipe, delta, false);
	if (identity(grow)) delete shape.labelGrow; else if (!identity(delta) || !shape.labelGrow) shape.labelGrow = grow;
	return shape;
}
function _rapierDrawReleaseBindings(shape, ids) {
	if (!shape.bind) return;
	for (const end of ['start', 'end']) if (shape.bind[end] && !ids.includes(shape.bind[end].to)) delete shape.bind[end];
	if (!shape.bind.start && !shape.bind.end) delete shape.bind;
}
function _rapierDrawPruneUnusedStrokes(recipe) {
	const remap = new Map(), strokes = [];
	for (const shape of recipe.shapes) if (shape.stroke != null && recipe.strokes[shape.stroke] && !remap.has(shape.stroke)) { remap.set(shape.stroke, strokes.length); strokes.push(recipe.strokes[shape.stroke]); }
	return { ...recipe, strokes, shapes: recipe.shapes.map(shape => {
		const stroke = remap.has(shape.stroke) ? remap.get(shape.stroke) : null;
		return _rapierDrawKeptShape(shape) ? stroke === shape.stroke ? shape : _rapierDrawRenumberShape(shape, stroke) : { ...shape, stroke };
	}) };
}
const unitName = (shape, solo = false) => !solo && shape.group || shape.recognized === 'paint' && shape.paint?.group || null;
const onePainting = shapes => shapes.length > 1 && shapes.every(shape => shape.recognized === 'paint' && shape.paint?.group && shape.paint.group === shapes[0].paint?.group);
function selectionIds(recipe, ids, includeLocked = false, solo = false) {
	const wanted = new Set(ids), units = new Set(), locked = new Set();
	for (const shape of recipe.shapes) {
		const unit = unitName(shape, solo);
		if (unit && wanted.has(shape.id)) units.add(unit);
		if (unit && shape.locked) locked.add(unit);
	}
	return recipe.shapes.filter(shape => { const unit = unitName(shape, solo); return (wanted.has(shape.id) || units.has(unit)) && (includeLocked || !shape.locked && !locked.has(unit)); }).map(shape => shape.id);
}
function unitsFor(recipe, ids, bounds = true, solo = false) {
	const wanted = new Set(ids), groups = new Map(), units = [];
	for (const shape of recipe.shapes) if (wanted.has(shape.id)) {
		const name = unitName(shape, solo);
		let unit = name && groups.get(name);
		if (!unit) { unit = { shapes: [] }; units.push(unit); if (name) groups.set(name, unit); }
		unit.shapes.push(shape);
	}
	if (bounds) for (const unit of units) unit.box = union(unit.shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe)));
	return units;
}
function anchorResize(recipe, ids, next, anchor) {
	if (![anchor.x, anchor.y].every(n => n === 0 || n === .5 || n === 1)) fail();
	_rapierDrawRerouteBoundArrows(recipe);
	const wanted = new Set(ids), shapes = recipe.shapes.filter(shape => wanted.has(shape.id)), box = union(shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe)));
	if (!box) return;
	const x = next.minX + (next.maxX - next.minX) * anchor.x, y = next.minY + (next.maxY - next.minY) * anchor.y;
	const dx = x - box.minX - (box.maxX - box.minX) * (next.maxX >= next.minX ? anchor.x : 1 - anchor.x), dy = y - box.minY - (box.maxY - box.minY) * (next.maxY >= next.minY ? anchor.y : 1 - anchor.y);
	if (Math.abs(dx) <= 1e-8 && Math.abs(dy) <= 1e-8) return;
	for (const shape of shapes) _rapierDrawTranslateShape(shape, recipe, dx, dy);
}
function nextId(prefix, used) { let i = 1; while (used.has(prefix + i)) i++; const id = prefix + i; used.add(id); return id; }
function shiftUnits(recipe, units, delta, ids) {
	for (const unit of units) {
		const [dx, dy] = delta(unit);
		if (!dx && !dy) continue;
		for (const shape of unit.shapes) { _rapierDrawTranslateShape(shape, recipe, dx, dy); _rapierDrawReleaseBindings(shape, ids); }
	}
}
function moveLayer(recipe, ids, front) {
	const wanted = new Set(ids), chosen = recipe.shapes.filter(shape => wanted.has(shape.id)), rest = recipe.shapes.filter(shape => !wanted.has(shape.id));
	recipe.shapes = front ? rest.concat(chosen) : chosen.concat(rest);
}
function stepLayer(recipe, ids, forward, solo = false) {
	const wanted = new Set(ids), units = unitsFor(recipe, ids, false, solo);
	if (forward) units.reverse();
	for (const unit of units) {
		const members = new Set(unit.shapes.map(shape => shape.id)), positions = recipe.shapes.map((shape, i) => members.has(shape.id) ? i : -1).filter(i => i >= 0);
		let at = forward ? Math.max(...positions) + 1 : Math.min(...positions) - 1, target;
		for (; at >= 0 && at < recipe.shapes.length; at += forward ? 1 : -1) if (!wanted.has(recipe.shapes[at].id)) { target = recipe.shapes[at]; break; }
		if (!target) continue;
		const chosen = recipe.shapes.filter(shape => members.has(shape.id)), rest = recipe.shapes.filter(shape => !members.has(shape.id));
		const targets = rest.map((shape, i) => shape.id === target.id || unitName(target, solo) && unitName(shape, solo) === unitName(target, solo) ? i : -1).filter(i => i >= 0);
		rest.splice(forward ? Math.max(...targets) + 1 : Math.min(...targets), 0, ...chosen);
		recipe.shapes = rest;
	}
}
function distribute(recipe, units, axis, ids) {
	const [lo, hi] = AXES[axis];
	let active = units.slice();
	while (active.length >= 3) {
		const first = active.reduce((a, b) => a.box[lo] <= b.box[lo] ? a : b), last = active.reduce((a, b) => a.box[hi] >= b.box[hi] ? a : b);
		if (first === last) { active = active.filter(unit => unit !== first); continue; }
		const middle = active.filter(unit => unit !== first && unit !== last).sort((a, b) => a.box[lo] - b.box[lo]);
		const gap = (last.box[lo] - first.box[hi] - middle.reduce((sum, unit) => sum + unit.box[hi] - unit.box[lo], 0)) / (middle.length + 1);
		let position = first.box[hi] + gap;
		shiftUnits(recipe, middle, unit => { const offset = position - unit.box[lo]; position += unit.box[hi] - unit.box[lo] + gap; return axis === 'x' ? [offset, 0] : [0, offset]; }, ids);
		break;
	}
}
const TEXT_PROPERTIES = new Set(['textFont', 'textSize', 'textBold', 'textItalic', 'textUnderline', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textCase', 'textKern', 'textFigures', 'textWrap', 'labelWidth', 'labelIn', 'labelAlign', 'labelVAlign', 'labelPos', 'step', 'textEffect', 'textEffectSeed', 'effectFlower', 'effectStem']);
const LOOK_PROPERTIES = new Set(['brush', 'pen', 'style', 'ink', 'border', 'dash', 'nib', 'smooth', 'opacity', 'effect', ...TEXT_PROPERTIES]);
const SHAPE_PROPERTIES = new Set([...LOOK_PROPERTIES, 'label', 'headStart', 'headEnd', 'route', 'bend', 'curveT', 'elbow', 'angle', 'len', 'inner', 'corner', 'flat', 'geom']);
const OPERATION_FIELDS = {
	create: ['figures', 'direction'], move: ['dx', 'dy'], resize: ['width', 'height', 'anchor', 'local'], rotate: ['angle', 'pivot'], connect: ['start', 'end'],
	set_look: [...LOOK_PROPERTIES], properties: ['properties'], set_label: ['label'], set_step: ['step'], group: ['group'],
	duplicate: ['dx', 'dy', 'newIds'], align: ['alignment'], distribute: ['axis'], flip: ['axis'],
	ungroup: [], lock: [], unlock: [], unlockAll: [], hide: [], unhide: [], showAll: [], combine: ['mode'], delete: [], front: [], back: [], forward: [], backward: [], clean: [], unclean: [],
};
function setLabel(shape, recipe, label) {
	if (typeof label !== 'string' || label.length > RAPIER_DRAW_LABEL_MAX || /[\ud800-\udfff\ufffe\uffff]/u.test(label) || ['ink', 'paint', 'ornament', 'arc', 'parabola'].includes(shape.recognized) || shape.recognized === 'text' && !label) fail('drawing_label_invalid', 'label');
	if (!shape.label && !['text', 'line', 'arrow'].includes(shape.recognized)) shape.labelIn = true;
	if (label) shape.label = label; else { delete shape.label; delete shape.step; }
}
function geometryProperties(shape, patch) {
	if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !shape.geom) fail('drawing_geometry_limit', 'geom');
	const kind = shape.recognized, g = {...shape.geom}, framed = FRAMES.has(kind), line = kind === 'line' || kind === 'arrow';
	const fields = new Set(g.p ? ['p'] : line ? ['x1', 'y1', 'x2', 'y2'] : kind === 'arc' ? ['cx', 'cy', 'r', 'a0', 'a1'] : ['cx', 'cy', 'rot', ...(framed ? ['w', 'h'] : kind === 'circle' ? ['r'] : kind === 'ellipse' ? ['rx', 'ry'] : kind === 'text' ? ['w'] : [])]);
	if (kind === 'star') { fields.add('inner'); fields.add('points'); }
	for (const [key, value] of Object.entries(patch)) {
		if (!fields.has(key)) fail('drawing_geometry_limit', 'geom.' + key);
		if (value === null) { delete g[key]; continue; }
		if (key === 'p') {
			if (!Array.isArray(value) || value.length !== g.p.length || !value.every(p => Array.isArray(p) && p.length === 2 && p.every(spatial))) fail('drawing_geometry_limit', 'geom.p');
			g.p = value.map(p => p.slice()); continue;
		}
		if (typeof value !== 'number' || !Number.isFinite(value) || !['rot', 'a0', 'a1'].includes(key) && !spatial(value) || ['r', 'rx', 'ry', 'w', 'h'].includes(key) && value <= 0 || key === 'inner' && (value < .15 || value > .75) || key === 'points' && ![5, 6].includes(value)) fail('drawing_geometry_limit', 'geom.' + key);
		g[key] = value;
	}
	const required = shape.geom.p ? ['p'] : line ? ['x1', 'y1', 'x2', 'y2'] : kind === 'arc' ? ['cx', 'cy', 'r', 'a0', 'a1'] : ['cx', 'cy', ...(framed ? ['w', 'h'] : kind === 'circle' ? ['r'] : kind === 'ellipse' ? ['rx', 'ry'] : [])];
	for (const key of required) if (g[key] === undefined) fail('drawing_geometry_limit', 'geom.' + key);
	return g;
}
function setProperties(shape, recipe, properties) {
	if (!properties || typeof properties !== 'object' || Array.isArray(properties)) fail('drawing_operation_invalid', 'properties');
	for (const key of Object.keys(properties)) if (!SHAPE_PROPERTIES.has(key)) fail('drawing_operation_invalid', key);
	const keys = Object.keys(properties), colour = keys.length === 1 && ['ink', 'border'].includes(keys[0]) ? keys[0] : null;
	if (keys.length === 1 && ['nib', 'smooth'].includes(keys[0]) && properties[keys[0]] === (shape[keys[0]] ?? recipe[keys[0]])) return;
	if (colour) {
		const value = properties[colour], held = (colour === 'border' ? shape.authorStyle?.stroke : shape.style === 'solid' ? shape.authorStyle?.fill : shape.authorStyle?.stroke) || shape[colour] || '';
		if (held === (value ?? '') && (value === null || _rapierDrawValidInk(value))) {
			if (colour === 'ink' && shape.ink === RAPIER_DRAW_DIAGRAM.accent[0] && shape.authorInk !== true && !shape.authorStyle?.fill && _rapierDrawValidInk(value) === RAPIER_DRAW_DIAGRAM.accent[0]) shape.authorInk = true;
			return;
		}
	}
	const next = {...shape};
	for (const [key, value] of Object.entries(properties)) if (!['geom', 'inner'].includes(key)) { if (value === null) delete next[key]; else next[key] = value; }
	if ('route' in properties && next.route !== 'auto') delete next.labelBeside;
	if ('effect' in properties && properties.effect !== null) {
		const effect = admitEffect(fillEffect(properties.effect));
		if (!effect) fail('drawing_operation_invalid', 'effect');
		next.effect = effect;
	}
	if ('label' in properties) { setLabel(next, recipe, properties.label ?? ''); }
	if ('labelIn' in properties && properties.labelIn != null && (typeof properties.labelIn !== 'boolean' || properties.labelIn && ['text', 'line', 'arrow', 'arc', 'parabola', 'ink', 'paint', 'ornament'].includes(shape.recognized))) fail('drawing_label_invalid', 'labelIn');
	for (const key of TEXT_PROPERTIES) if (key in properties) {
		const value = properties[key];
		if (value !== null && !admitText({label: next.label, labelIn: next.labelIn, route: next.route, [key]: value}, shape.recognized)) fail('drawing_label_invalid', key);
		if (key === 'textFont' && typeof value === 'string' && /^f[\da-f]{24}$/.test(value) && !recipe.fonts?.some(font => font.id === value)) fail('drawing_label_invalid', key);
		if (key === 'step' && value != null && (!next.label || !next.labelIn || ['text', 'line', 'arrow', 'ink', 'paint', 'ornament', 'arc', 'parabola'].includes(shape.recognized))) fail('drawing_label_invalid', key);
	}
	if (!admitText(next, shape.recognized)) fail('drawing_label_invalid', 'labelIn' in properties ? 'labelIn' : 'label');
	for (const [key, max, min] of [['nib', RAPIER_DRAW_NIB_MAX, RAPIER_DRAW_NIB_MIN], ['smooth', 100, 0]]) if (key in properties && properties[key] != null) {
		const blocked = key === 'smooth' ? ['text', 'paint', 'ornament'] : ['text', 'paint'];
		if (!Number.isInteger(properties[key]) || properties[key] < min || properties[key] > max || blocked.includes(shape.recognized)) fail('drawing_look_invalid', key);
	}
	if ('brush' in properties && properties.brush != null && !_rapierDrawBrushesFor(shape.recognized, shape.stroke != null).includes(properties.brush)) fail('drawing_look_invalid', 'brush');
	if ('pen' in properties && properties.pen != null && (!Object.hasOwn(RAPIER_DRAW_PENS, properties.pen) || shape.stroke == null && next.brush !== 'brush')) fail('drawing_look_invalid', 'pen');
	if ('style' in properties && properties.style != null && !_rapierDrawStylesFor(shape.recognized).includes(properties.style)) fail('drawing_look_invalid', 'style');
	if (properties.brush === null) next.brush = 'ink';
	if (properties.style === null) next.style = _rapierDrawDefaultStyle(shape.recognized);
	_rapierDrawReleaseAuthorPaint(next, properties.style === null ? {...properties, style: next.style} : properties);
	if ('style' in properties) {
		if (shape.recognized === 'ornament' && shape.ornament?.open && properties.style !== 'outline') fail('drawing_look_invalid', 'style');
		for (const key of ['headStart', 'headEnd', 'trimStart', 'trimEnd', 'cutWidth']) if (!(key in properties)) delete next[key];
		if (properties.style !== 'solid' && !(shape.recognized === 'ornament' && !properties.style)) delete next.border;
	}
	for (const key of ['ink', 'border']) if (key in properties && properties[key] != null) {
		const valid = _rapierDrawValidInk(properties[key]); if (!valid) fail(key === 'border' ? 'drawing_border_invalid' : 'drawing_look_invalid', key); next[key] = valid;
	}
	if ('ink' in properties) { if (next.ink === RAPIER_DRAW_DIAGRAM.accent[0]) next.authorInk = true; else delete next.authorInk; }
	if ((next.border || next.style === 'solid' && next.authorStyle?.stroke) && !_rapierDrawBorderActive(next)) fail('drawing_border_inactive', 'border' in properties ? 'border' : 'brush' in properties ? 'brush' : 'style');
	if ('dash' in properties) { if (properties.dash === '') delete next.dash; else if (properties.dash != null && !['dashed', 'dotted'].includes(properties.dash)) fail('drawing_look_invalid', 'dash'); }
	if (('brush' in properties || 'dash' in properties) && next.dash && !_rapierDrawDashActive(next)) fail('drawing_look_invalid', 'dash');
	if ('opacity' in properties && properties.opacity != null && (typeof properties.opacity !== 'number' || !Number.isFinite(properties.opacity) || properties.opacity < .05 || properties.opacity > 1)) fail('drawing_look_invalid', 'opacity');
	for (const key of ['headStart', 'headEnd', 'route', 'bend', 'curveT', 'elbow', 'angle', 'len']) if (key in properties && properties[key] != null) {
		const value = properties[key], line = ['line', 'arrow'].includes(shape.recognized);
		if (key === 'angle' || key === 'len') { if (typeof value !== 'boolean' || !line && !(key === 'angle' && shape.recognized === 'triangle')) fail('drawing_operation_invalid', key); }
		else if (!line) fail('drawing_operation_invalid', key);
		else if (key === 'headStart' || key === 'headEnd') { if (!RAPIER_DRAW_HEADS.includes(value)) fail('drawing_operation_invalid', key); delete next['trim' + key.slice(4)]; delete next.cutWidth; }
		else if (key === 'route') {
			if (!['straight', 'curved', 'elbow', 'auto'].includes(value)) fail('drawing_operation_invalid', key);
			if (next.recognized === 'line' && value !== 'straight') { next.recognized = 'arrow'; if (next.brush && !_rapierDrawBrushesFor('arrow').includes(next.brush)) next.brush = 'ink'; }
			if (value === 'curved' && !next.bend) next.bend = _rapierDrawClamp(Math.hypot(next.geom.x2 - next.geom.x1, next.geom.y2 - next.geom.y1) * .2, 12, 60);
			if (value === 'elbow' && typeof next.elbow !== 'number') next.elbow = .5;
		} else if (!spatial(value) || key === 'elbow' && (value < 0 || value > 1)) fail('drawing_geometry_limit', key);
	}
	if ('corner' in properties && properties.corner != null && (shape.recognized !== 'rect' || typeof properties.corner !== 'number' || !Number.isFinite(properties.corner) || properties.corner <= 0 || properties.corner > .5)) fail('drawing_geometry_limit', 'corner');
	if ('flat' in properties && properties.flat != null && (shape.recognized !== 'hexagon' || typeof properties.flat !== 'boolean')) fail('drawing_operation_invalid', 'flat');
	if ('geom' in properties) {
		const geom = geometryProperties(shape, properties.geom);
		if (['line', 'arrow'].includes(shape.recognized)) {
			next.geom = {...shape.geom};
			if (!_rapierDrawSetLineGeometry(next, geom, recipe)) fail('drawing_geometry_limit', 'geom');
		} else next.geom = geom;
	}
	if ('inner' in properties) {
		if (shape.recognized !== 'star') fail('drawing_geometry_limit', 'inner');
		try { next.geom = geometryProperties(next, {inner: properties.inner}); } catch (error) { error.field = 'inner'; throw error; }
	}
	for (const key of Object.keys(shape)) if (!(key in next)) delete shape[key];
	Object.assign(shape, next); _rapierDrawFitText(shape, recipe);
	if (properties.brush === 'light') {
		if (shape.geom && ['line', 'arrow'].includes(shape.recognized)) recipe.light = Math.atan2(shape.geom.y2 - shape.geom.y1, shape.geom.x2 - shape.geom.x1);
		else { const points = _rapierDrawShapeStroke(shape, recipe)?.pts, samples = points?.length >= 2 && _rapierDrawStrokeSamples(points, 3); if (samples?.length) recipe.light = samples[0].ang; }
	}
}
function _rapierDrawSetBinding(shape, end, binding, recipe, point = null) {
	if (!['start', 'end'].includes(end) || !['line', 'arrow'].includes(shape.recognized) || !shape.geom) fail('drawing_operation_invalid', end);
	if (binding !== null) {
		if (!binding || typeof binding !== 'object' || Array.isArray(binding)) fail('drawing_operation_invalid', end);
		for (const key of Object.keys(binding)) if (!['to', 'ax', 'ay'].includes(key)) fail('drawing_operation_invalid', end + '.' + key);
		if (typeof binding.to !== 'string' || !recipe.shapes.some(target => target.id === binding.to && target.id !== shape.id && _rapierDrawAnchorFrame(target, recipe))) fail('drawing_operation_invalid', end + '.to');
		for (const key of ['ax', 'ay']) if (typeof binding[key] !== 'number' || !Number.isFinite(binding[key]) || binding[key] < 0 || binding[key] > 1) fail('drawing_operation_invalid', end + '.' + key);
		point = _rapierDrawResolveBindAnchor(binding, recipe);
		if (!point) fail('drawing_geometry_limit', end);
	}
	if (point) {
		if (!Array.isArray(point) || point.length !== 2 || !point.every(spatial)) fail('drawing_geometry_limit', end);
		const next = {...shape.geom, [end === 'start' ? 'x1' : 'x2']: point[0], [end === 'start' ? 'y1' : 'y2']: point[1]};
		if (!_rapierDrawSetLineGeometry(shape, next, recipe)) fail('drawing_geometry_limit', end);
	}
	if (binding) (shape.bind || (shape.bind = {}))[end] = {...binding};
	else if (shape.bind) { delete shape.bind[end]; if (!shape.bind.start && !shape.bind.end) delete shape.bind; }
}
function applyOperations(input, operations) {
	if (!Array.isArray(operations) || operations.length > 64) fail('drawing_operation_invalid', 'operations');
	let recipe = _rapierDrawAdmitRecipe(input);
	if (!recipe) fail('drawing_geometry_limit');
	const before = editSnapshot(recipe);
	for (let i = 0; i < recipe.shapes.length; i++) if (recipe.shapes[i].labelGrow || recipe.shapes[i].label && recipe.shapes[i].labelIn) _rapierDrawWriteShape(recipe, i, shape => _rapierDrawFitText(shape, recipe));
	_rapierDrawRerouteBoundArrows(recipe);
	let ids = [], work = 0;
	for (const [index, operation] of operations.entries()) {
		try {
		if (!operation || typeof operation !== 'object' || Array.isArray(operation)) fail();
		const type = operation.type, all = new Set(recipe.shapes.map(shape => shape.id));
		if (!Object.hasOwn(OPERATION_FIELDS, type)) fail('drawing_operation_invalid', 'type');
		for (const key of Object.keys(operation)) if (!['type', 'ids', 'solo'].includes(key) && !OPERATION_FIELDS[type].includes(key)) fail('drawing_operation_invalid', key);
		if ('solo' in operation && typeof operation.solo !== 'boolean') fail('drawing_operation_invalid', 'solo');
		const solo = operation.solo === true && type !== 'ungroup';
		if (type === 'create') {
			if (operation.ids != null && (!Array.isArray(operation.ids) || operation.ids.length)) fail('drawing_operation_invalid', 'ids');
			if (!Array.isArray(operation.figures) || !operation.figures.length || operation.figures.length > 128) fail('drawing_operation_invalid', 'figures');
			if (operation.direction != null && !['down', 'across', 'up', 'back'].includes(operation.direction)) fail('drawing_operation_invalid', 'direction');
			const patched = _rapierDrawApplyShapesPatch(recipe, {add: operation.figures}, operation.direction);
			if (!patched) {
				const fault = _rapierDrawFigureFault(operation.figures, recipe.shapes, operation.direction);
				fail('drawing_operation_invalid', fault?.field ? fault.figure >= 0 ? 'figures[' + fault.figure + '].' + fault.field : fault.field : 'figures');
			}
			recipe = patched; ids = recipe.shapes.filter(shape => !all.has(shape.id)).map(shape => shape.id);
			for (const shape of recipe.shapes) if (ids.includes(shape.id)) _rapierDrawFitText(shape, recipe);
			_rapierDrawRerouteBoundArrows(recipe); continue;
		}
		if (type === 'unlockAll') { recipe.shapes.forEach((shape, i) => { if (shape.locked) delete _rapierDrawWritableShape(recipe, i).locked; }); ids = []; continue; }
		if (type === 'showAll') { recipe.shapes.forEach((shape, i) => { if (shape.hidden) delete _rapierDrawWritableShape(recipe, i).hidden; }); ids = []; continue; }
		if (!Array.isArray(operation.ids) || operation.ids.length > 8192 || !operation.ids.every(id => typeof id === 'string' && all.has(id))) fail('drawing_operation_invalid', 'ids');
		ids = selectionIds(recipe, operation.ids, true, solo);
		const selected = new Set(ids);
		if (type !== 'delete' && type !== 'duplicate') recipe.shapes.forEach((shape, i) => { if (selected.has(shape.id)) _rapierDrawWritableShape(recipe, i); });
		const shapes = recipe.shapes.filter(shape => selected.has(shape.id));
		if (!['lock', 'unlock'].includes(type) && shapes.some(shape => shape.locked)) fail('drawing_locked', 'ids');
		work += recipe.shapes.length + shapes.reduce((sum, shape) => sum + (_rapierDrawShapeStroke(shape, recipe)?.pts.length || 0), 0);
		if (work > 4194304) fail('drawing_work_limit');
		if (type === 'group') {
			if (operation.group != null && (typeof operation.group !== 'string' || !ID.test(operation.group))) fail('drawing_operation_invalid', 'group');
			if (shapes.length < 2 || shapes[0].group && shapes.every(shape => shape.group === shapes[0].group) && (!operation.group || operation.group === shapes[0].group)) continue;
			const used = new Set(recipe.shapes.flatMap(shape => [shape.id, shape.group].filter(Boolean)));
			if (operation.group && used.has(operation.group)) fail('drawing_operation_invalid', 'group');
			const group = operation.group || nextId('g', used), last = recipe.shapes.reduce((n, shape, i) => selected.has(shape.id) ? i : n, -1);
			const position = recipe.shapes.slice(0, last + 1).filter(shape => !selected.has(shape.id)).length;
			for (const shape of shapes) shape.group = group;
			recipe.shapes = recipe.shapes.filter(shape => !selected.has(shape.id)); recipe.shapes.splice(position, 0, ...shapes);
		} else if (type === 'ungroup') for (const shape of shapes) delete shape.group;
		else if (type === 'lock') for (const shape of shapes) shape.locked = true;
		else if (type === 'unlock') for (const shape of shapes) delete shape.locked;
		else if (type === 'hide') { for (const shape of shapes) shape.hidden = true; ids = []; }
		else if (type === 'unhide') for (const shape of shapes) delete shape.hidden;
		else if (type === 'combine') {
			if (!['union', 'subtract', 'intersect'].includes(operation.mode)) fail('drawing_operation_invalid', 'mode');
			const combiner = globalThis.RapierDrawCoreEdit?._rapierDrawCombineShapes;
			if (typeof combiner !== 'function') fail('drawing_operation_invalid', 'type');
			const combined = combiner(shapes, recipe, operation.mode);
			const lastAt = recipe.shapes.reduce((n, shape, i) => selected.has(shape.id) ? i : n, -1);
			const insertAt = recipe.shapes.slice(0, lastAt + 1).filter(shape => !selected.has(shape.id)).length;
			recipe.shapes = recipe.shapes.filter(shape => !selected.has(shape.id));
			recipe.shapes.splice(insertAt, 0, combined);
			remapRefractionRecipeSources(recipe, new Map([...selected].map(id => [id, id === combined.id ? combined.id : null])));
			recipe = _rapierDrawPruneUnusedStrokes(recipe);
			ids = [combined.id];
		}
		else if (type === 'delete') {
			recipe.shapes = recipe.shapes.filter(shape => !selected.has(shape.id));
			remapRefractionRecipeSources(recipe, new Map([...selected].map(id => [id, null])));
			recipe = _rapierDrawPruneUnusedStrokes(recipe); ids = [];
		}
		else if (type === 'duplicate') {
			const dx = operation.dx ?? 24, dy = operation.dy ?? 24;
			if (!spatial(dx)) fail('drawing_geometry_limit', 'dx');
			if (!spatial(dy)) fail('drawing_geometry_limit', 'dy');
			if (recipe.shapes.length + shapes.length > 8192 || recipe.strokes.reduce((sum, stroke) => sum + stroke.pts.length, 0) + shapes.reduce((sum, shape) => sum + (_rapierDrawShapeStroke(shape, recipe)?.pts.length || 0), 0) > 524288) fail('drawing_geometry_limit');
			const assigned = operation.newIds;
			for (const shape of recipe.shapes) for (const group of [shape.group, shape.paint?.group]) if (group) all.add(group);
			if (assigned != null && (!Array.isArray(assigned) || assigned.length !== shapes.length || !assigned.every(id => typeof id === 'string' && ID.test(id) && !all.has(id)) || new Set(assigned).size !== assigned.length)) fail('drawing_operation_invalid', 'newIds');
			const mapped = new Map(shapes.map((shape, i) => [shape.id, assigned?.[i] || nextId('s', all)])), groups = new Map(), paintGroups = new Map();
			let used = null;
			const usedNames = () => used ||= new Set(recipe.shapes.flatMap(shape => [shape.id, shape.group, shape.paint?.group].filter(Boolean)).concat([...mapped.values()]));
			const copies = shapes.map(shape => {
				const copy = clone(shape), stroke = _rapierDrawShapeStroke(shape, recipe); copy.id = mapped.get(shape.id);
				if (stroke) { copy.stroke = recipe.strokes.length; recipe.strokes.push({ pts: frozenPoints(stroke.pts.map(p => p.slice())) }); }
				if (shape.group && !solo) { if (!groups.has(shape.group)) groups.set(shape.group, nextId('g', usedNames())); copy.group = groups.get(shape.group); }
				if (shape.paint?.group) {
					if (!paintGroups.has(shape.paint.group)) paintGroups.set(shape.paint.group, copy.id);
					copy.paint.group = paintGroups.get(shape.paint.group);
				}
				if (copy.bind) for (const end of ['start', 'end']) if (copy.bind[end]) { const to = mapped.get(copy.bind[end].to); if (to) copy.bind[end].to = to; else delete copy.bind[end]; }
				if (copy.effect) copy.effect = remapRefractionSources(copy.effect, mapped);
				_rapierDrawTranslateShape(copy, recipe, dx, dy);
				return copy;
			});
			recipe.shapes.push(...copies); ids = copies.map(shape => shape.id);
		} else if (type === 'clean' || type === 'unclean') {
			for (const shape of shapes) {
				if (type === 'unclean' && _rapierDrawShapeStroke(shape, recipe) === null) fail('drawing_not_sketched');
				if (type === 'unclean' && shape.border) fail('drawing_border_inactive');
				shape.asDrawn = type === 'unclean';
			}
		} else if (type === 'set_look' || type === 'properties') {
			const {type: _type, ids: _ids, solo: _solo, ...look} = operation, properties = type === 'set_look' ? look : operation.properties;
			if (!properties || typeof properties !== 'object' || Array.isArray(properties)) fail('drawing_operation_invalid', 'properties');
			try { for (const shape of shapes) setProperties(shape, recipe, properties); }
			catch (error) { if (type === 'properties') error.field = 'properties' + (error.field ? '.' + error.field : ''); throw error; }
		} else if (type === 'set_label') {
			if (!('label' in operation)) fail('drawing_label_invalid', 'label');
			for (const shape of shapes) setProperties(shape, recipe, {label: operation.label});
		} else if (type === 'set_step') {
			if (!('step' in operation)) fail('drawing_label_invalid', 'step');
			for (const shape of shapes) setProperties(shape, recipe, {step: operation.step});
		} else if (type === 'front' || type === 'back') moveLayer(recipe, ids, type === 'front');
		else if (type === 'forward' || type === 'backward') stepLayer(recipe, ids, type === 'forward', solo);
		else if (type === 'move') {
			if (!spatial(operation.dx)) fail('drawing_geometry_limit', 'dx');
			if (!spatial(operation.dy)) fail('drawing_geometry_limit', 'dy');
			if (!operation.dx && !operation.dy) continue;
			for (const shape of shapes) { _rapierDrawTranslateShape(shape, recipe, operation.dx, operation.dy); _rapierDrawReleaseBindings(shape, ids); }
			const moved = new Set(shapes.map(shape => shape.id));
			_rapierDrawRefaceArrows(moved, recipe);
		} else if (type === 'resize') {
			for (const key of ['width', 'height']) if (key in operation && (!spatial(operation[key]) || operation[key] <= 0)) fail('drawing_geometry_limit', key);
			if (!('width' in operation) && !('height' in operation)) fail('drawing_operation_invalid', 'width');
			if ('local' in operation && typeof operation.local !== 'boolean') fail('drawing_operation_invalid', 'local');
			const anchor = operation.anchor || {x: .5, y: .5};
			if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) fail('drawing_operation_invalid', 'anchor');
			for (const key of Object.keys(anchor)) if (!['x', 'y'].includes(key)) fail('drawing_operation_invalid', 'anchor.' + key);
			for (const key of ['x', 'y']) if (![0, .5, 1].includes(anchor[key])) fail('drawing_operation_invalid', 'anchor.' + key);
			if (!shapes.length) continue;
			const frame = operation.local === false ? {theta: 0, pivot: null, box: union(shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe)))} : selectionFrame(recipe, ids);
			const {box, theta, pivot} = frame, w = box.maxX - box.minX, h = box.maxY - box.minY;
			if (!w && operation.width != null) fail('drawing_geometry_limit', 'width');
			if (!h && operation.height != null) fail('drawing_geometry_limit', 'height');
			let width = operation.width ?? w, height = operation.height ?? h;
			if (shapes.length > 1 && !onePainting(shapes) || shapes.some(shape => ['circle', 'arc', 'text'].includes(shape.recognized))) {
				const sx = w ? width / w : 1, sy = h ? height / h : 1;
				const scale = operation.width == null ? sy : operation.height == null ? sx : Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
				width = w * scale; height = h * scale;
			}
			const x = box.minX + w * anchor.x, y = box.minY + h * anchor.y;
			const next = _rapierDrawLabelFloorBox(shapes, box, {minX: x - width * anchor.x, maxX: x + width * (1 - anchor.x), minY: y - height * anchor.y, maxY: y + height * (1 - anchor.y)}, anchor);
			_rapierDrawScaleLabels(shapes, box, next);
			for (const shape of shapes) { _rapierDrawResizeShapeLocal(shape, recipe, theta, pivot, box, next); _rapierDrawFitText(shape, recipe); _rapierDrawReleaseBindings(shape, ids); }
			anchorResizeLocal(recipe, ids, theta, pivot, next, anchor);
		} else if (type === 'rotate') {
			if (typeof operation.angle !== 'number' || !Number.isFinite(operation.angle)) fail('drawing_geometry_limit', 'angle');
			if (operation.pivot != null && (!Array.isArray(operation.pivot) || operation.pivot.length !== 2 || !operation.pivot.every(spatial))) fail('drawing_geometry_limit', 'pivot');
			if (!shapes.length || !operation.angle) continue;
			const box = union(shapes.map(shape => _rapierDrawShapeBBoxIn(shape, recipe))), pivot = operation.pivot || [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2];
			for (const shape of shapes) { _rapierDrawRotateShape(shape, recipe, pivot[0], pivot[1], operation.angle); _rapierDrawReleaseBindings(shape, ids); }
		} else if (type === 'connect') {
			if (!('start' in operation) && !('end' in operation)) fail('drawing_operation_invalid', 'start');
			for (const shape of shapes) for (const end of ['start', 'end']) if (end in operation) _rapierDrawSetBinding(shape, end, operation[end], recipe);
		} else if (type === 'align') {
			const rule = { left: ['x', 0], center: ['x', .5], right: ['x', 1], top: ['y', 0], middle: ['y', .5], bottom: ['y', 1] }[operation.alignment];
			if (!rule) fail('drawing_operation_invalid', 'alignment');
			const units = unitsFor(recipe, ids, true, solo), box = union(units.map(unit => unit.box));
			if (units.length < 2) continue;
			const [axis, t] = rule, [lo, hi] = AXES[axis], target = box[lo] + (box[hi] - box[lo]) * t;
			shiftUnits(recipe, units, unit => { const delta = target - unit.box[lo] - (unit.box[hi] - unit.box[lo]) * t; return axis === 'x' ? [delta, 0] : [0, delta]; }, ids);
		} else if (type === 'distribute' || type === 'flip') {
			if (!Object.hasOwn(AXES, operation.axis)) fail('drawing_operation_invalid', 'axis');
			const units = unitsFor(recipe, ids, true, solo);
			if (type === 'distribute') distribute(recipe, units, operation.axis, ids);
			else if (shapes.length) {
				const box = union(units.map(unit => unit.box)), next = { ...box }, [lo, hi] = AXES[operation.axis];
				[next[lo], next[hi]] = [next[hi], next[lo]];
				for (const shape of shapes) { _rapierDrawResizeShape(shape, recipe, box, next, false); _rapierDrawReleaseBindings(shape, ids); }
			}
		} else fail();
		_rapierDrawRerouteBoundArrows(recipe);
		} catch (error) {
			error.field = 'operations[' + index + ']' + (error.field ? '.' + error.field : ''); throw error;
		}
	}
	try { _rapierDrawRouteChanges(recipe, recipe.shapes.map(shape => shape.id)); }
	catch (error) { error.field = operations.length ? 'operations[' + (operations.length - 1) + ']' : 'recipe'; throw error; }
	const admitted = _rapierDrawAdmitRecipe(recipe);
	if (!admitted) fail('drawing_geometry_limit', operations.length ? 'operations[' + (operations.length - 1) + ']' : 'recipe');
	const changed = !editSame(before, signature(admitted));
	return { recipe: admitted, ids, changed };
}
function editDrawing(recipe, ids, action) { return applyOperations(recipe, [{ ...action, ids }]); }
export {_rapierDrawRefaceArrows, applyOperations, editDrawing, setProperties, _rapierDrawSetBinding, selectionIds, onePainting, anchorResize, anchorResizeLocal, selectionFrame, rotateDrawing, contentTiltBox, _rapierDrawReleaseAuthorPaint, _rapierDrawTranslateGeom, _rapierDrawTranslateShape, _rapierDrawRotatePt, _rapierDrawBindAnchorFor, _rapierDrawResizeShape, _rapierDrawResizeShapeLocal, _rapierDrawRotateShape, _rapierDrawFitText, _rapierDrawScaleLabels, _rapierDrawLabelFloorBox, _rapierDrawReleaseBindings, _rapierDrawPruneUnusedStrokes};
export {fail, unitsFor, union, AXES};
