// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import * as DrawCore from '../draw/core.mjs';
import * as DrawCoreEdit from '../draw/core-edit.mjs';
import * as DrawEdit from '../draw/edit.mjs';
import {ornamentPath} from '../draw/ornaments.mjs';

globalThis.RapierDrawCore = DrawCore;
globalThis.RapierDrawCoreEdit = DrawCoreEdit;
globalThis.RapierDrawEdit = DrawEdit;

test('Path points and curves: move anchor, drag smooth/corner Bezier handles, add point, delete point, switch corner and smooth', () => {
	const base = DrawCore._rapierDrawAdmitRecipe({
		version: DrawCore.RAPIER_DRAW_VERSION,
		canvas: {w: 400, h: 300},
		strokes: [],
		shapes: [
			{id: 's1', recognized: 'rect', style: 'solid', ink: '#2996d1', border: '#121212', nib: 11, geom: {cx: 180, cy: 140, w: 120, h: 80, rot: 0}},
			{id: 's2', recognized: 'line', style: 'plain', ink: '#df3340', nib: 12, dash: 'dashed', geom: {x1: 40, y1: 240, x2: 260, y2: 240}},
		],
	});
	assert.ok(base);

	let sub = DrawCoreEdit._rapierDrawShapeToEditablePath(base.shapes[0], base);
	assert.equal(sub.length, 1);
	assert.equal(sub[0].closed, true);
	assert.equal(sub[0].nodes.length, 4);
	assert.equal(sub[0].nodes[0].smooth, false);

	const added = DrawCoreEdit._rapierDrawAddPathNode(sub, 0, 0, 0.5);
	sub = added.subpaths;
	assert.equal(sub[0].nodes.length, 5);
	assert.equal(added.ni, 1);
	assert.ok(Math.abs(sub[0].nodes[1].x - 180) < 1e-3 && Math.abs(sub[0].nodes[1].y - 100) < 1e-3);

	sub = DrawCoreEdit._rapierDrawMovePathNode(sub, 0, 1, 180, 55);
	assert.equal(sub[0].nodes[1].y, 55);

	sub = DrawCoreEdit._rapierDrawSetPathNodeMode(sub, 0, 1, 'smooth');
	assert.equal(sub[0].nodes[1].smooth, true);
	assert.ok(sub[0].nodes[1].in && sub[0].nodes[1].out, 'smooth mode creates opposite cubic tangent handles');

	sub = DrawCoreEdit._rapierDrawMovePathControl(sub, 0, 1, 'out', 225, 65, false);
	const peak = sub[0].nodes[1];
	const dxOut = peak.out[0] - peak.x, dyOut = peak.out[1] - peak.y;
	const dxIn = peak.in[0] - peak.x, dyIn = peak.in[1] - peak.y;
	const cos = (dxOut * dxIn + dyOut * dyIn) / (Math.hypot(dxOut, dyOut) * Math.hypot(dxIn, dyIn));
	assert.ok(cos < -0.999, 'dragging smooth handle keeps opposite handle collinear');

	sub = DrawCoreEdit._rapierDrawSetPathNodeMode(sub, 0, 2, 'smooth');
	assert.equal(sub[0].nodes[2].smooth, true);
	sub = DrawCoreEdit._rapierDrawSetPathNodeMode(sub, 0, 2, 'corner');
	assert.equal(sub[0].nodes[2].smooth, false);
	assert.equal(sub[0].nodes[2].in, null);
	assert.equal(sub[0].nodes[2].out, null);

	const del = DrawCoreEdit._rapierDrawDeletePathNode(sub, 0, 3);
	assert.equal(del.changed, true);
	assert.equal(del.subpaths[0].nodes.length, 4);

	const shapeCopy = structuredClone(base.shapes[0]);
	assert.equal(DrawCoreEdit._rapierDrawApplyEditablePath(shapeCopy, del.subpaths), true);
	assert.equal(shapeCopy.recognized, 'ornament');
	assert.equal(shapeCopy.border, '#121212');
	assert.equal(ornamentPath(shapeCopy.ornament.d, 1000000), true);

	let lineSub = DrawCoreEdit._rapierDrawShapeToEditablePath(base.shapes[1], base);
	lineSub = DrawCoreEdit._rapierDrawAddPathNode(lineSub, 0, 0, 0.5).subpaths;
	lineSub = DrawCoreEdit._rapierDrawMovePathNode(lineSub, 0, 1, 150, 205);
	lineSub = DrawCoreEdit._rapierDrawSetPathNodeMode(lineSub, 0, 1, 'smooth');
	const lineCopy = structuredClone(base.shapes[1]);
	assert.equal(DrawCoreEdit._rapierDrawApplyEditablePath(lineCopy, lineSub), true);
	assert.equal(lineCopy.ornament.open, true);
	assert.equal(lineCopy.style, 'outline');
	assert.equal(ornamentPath(lineCopy.ornament.d, 1000000, false), false, 'strict closed ornamentPath still rejects open path');
	assert.equal(ornamentPath(lineCopy.ornament.d, 1000000, true), true, 'allowOpen admits open path');

	const admitted = DrawCore._rapierDrawAdmitRecipe({
		version: DrawCore.RAPIER_DRAW_VERSION,
		canvas: {w: 400, h: 300},
		strokes: [],
		shapes: [shapeCopy, lineCopy],
	});
	assert.ok(admitted, 'edited closed and open paths pass core admission');
	const markup = DrawCore._rapierDrawSceneMarkup(admitted);
	assert.match(markup, /stroke="#121212"/);
	assert.match(markup, /stroke-dasharray=/);
});

test('Combine shapes: union, subtract, and intersect on overlapping vector shapes', () => {
	const recipe = DrawCore._rapierDrawAdmitRecipe({
		version: DrawCore.RAPIER_DRAW_VERSION,
		canvas: {w: 320, h: 240},
		strokes: [],
		shapes: [
			{id: 'a', recognized: 'rect', style: 'solid', ink: '#28a36d', geom: {cx: 120, cy: 120, w: 120, h: 100, rot: 0}},
			{id: 'b', recognized: 'circle', style: 'solid', ink: '#df3340', geom: {cx: 180, cy: 120, r: 52}},
		],
	});
	assert.ok(recipe);

	const united = DrawEdit.editDrawing(recipe, ['a', 'b'], {type: 'combine', mode: 'union'});
	assert.equal(united.recipe.shapes.length, 1);
	const uShape = united.recipe.shapes[0];
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(uShape, [80, 120]), true);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(uShape, [150, 120]), true);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(uShape, [220, 120]), true);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(uShape, [220, 40]), false);

	const subtracted = DrawEdit.editDrawing(recipe, ['a', 'b'], {type: 'combine', mode: 'subtract'});
	assert.equal(subtracted.recipe.shapes.length, 1);
	const sShape = subtracted.recipe.shapes[0];
	assert.equal(sShape.ink, '#28a36d', 'subtract keeps base shape color');
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(sShape, [80, 120]), true);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(sShape, [150, 120]), false);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(sShape, [220, 120]), false);

	const intersected = DrawEdit.editDrawing(recipe, ['a', 'b'], {type: 'combine', mode: 'intersect'});
	assert.equal(intersected.recipe.shapes.length, 1);
	const iShape = intersected.recipe.shapes[0];
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(iShape, [150, 120]), true);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(iShape, [80, 120]), false);
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(iShape, [220, 120]), false);
});

test('Layer order, group/ungroup, align/distribute, and lock/hide operations work cleanly', () => {
	let recipe = DrawCore._rapierDrawAdmitRecipe({
		version: DrawCore.RAPIER_DRAW_VERSION,
		canvas: {w: 500, h: 300},
		strokes: [],
		shapes: [
			{id: 's1', recognized: 'rect', style: 'solid', ink: '#df3340', geom: {cx: 60, cy: 70, w: 40, h: 40, rot: 0}},
			{id: 's2', recognized: 'rect', style: 'solid', ink: '#28a36d', geom: {cx: 150, cy: 130, w: 40, h: 40, rot: 0}},
			{id: 's3', recognized: 'rect', style: 'solid', ink: '#2996d1', geom: {cx: 380, cy: 190, w: 40, h: 40, rot: 0}},
		],
	});

	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'forward'}).recipe;
	assert.deepEqual(recipe.shapes.map(s => s.id), ['s2', 's1', 's3']);
	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'front'}).recipe;
	assert.deepEqual(recipe.shapes.map(s => s.id), ['s2', 's3', 's1']);
	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'backward'}).recipe;
	assert.deepEqual(recipe.shapes.map(s => s.id), ['s2', 's1', 's3']);
	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'back'}).recipe;
	assert.deepEqual(recipe.shapes.map(s => s.id), ['s1', 's2', 's3']);

	recipe = DrawEdit.editDrawing(recipe, ['s1', 's2', 's3'], {type: 'align', alignment: 'middle'}).recipe;
	assert.equal(recipe.shapes[0].geom.cy, recipe.shapes[1].geom.cy);
	assert.equal(recipe.shapes[1].geom.cy, recipe.shapes[2].geom.cy);

	recipe = DrawEdit.editDrawing(recipe, ['s1', 's2', 's3'], {type: 'distribute', axis: 'x'}).recipe;
	const gap1 = (recipe.shapes[1].geom.cx - 20) - (recipe.shapes[0].geom.cx + 20);
	const gap2 = (recipe.shapes[2].geom.cx - 20) - (recipe.shapes[1].geom.cx + 20);
	assert.ok(Math.abs(gap1 - gap2) < 1e-6, 'distribute equalizes horizontal gaps');

	recipe = DrawEdit.editDrawing(recipe, ['s1', 's2'], {type: 'group'}).recipe;
	assert.ok(recipe.shapes[0].group && recipe.shapes[0].group === recipe.shapes[1].group);
	assert.equal(recipe.shapes[2].group, undefined);
	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'ungroup'}).recipe;
	assert.equal(recipe.shapes.every(s => !s.group), true);

	recipe = DrawEdit.editDrawing(recipe, ['s1'], {type: 'lock'}).recipe;
	assert.equal(recipe.shapes[0].locked, true);
	assert.throws(() => DrawEdit.editDrawing(recipe, ['s1'], {type: 'move', dx: 10, dy: 0}), {code: 'drawing_locked'});
	recipe = DrawEdit.editDrawing(recipe, [], {type: 'unlockAll'}).recipe;
	assert.equal(recipe.shapes.some(s => s.locked), false);

	const hideRes = DrawEdit.editDrawing(recipe, ['s2'], {type: 'hide'});
	recipe = hideRes.recipe;
	assert.deepEqual(hideRes.ids, [], 'hiding clears selection');
	assert.equal(recipe.shapes.find(s => s.id === 's2').hidden, true);
	assert.equal(DrawCore._rapierDrawSceneMarkup(recipe).includes('data-shape-id="s2"'), false, 'hidden shape omitted from scene SVG');

	recipe = DrawEdit.editDrawing(recipe, [], {type: 'showAll'}).recipe;
	assert.equal(recipe.shapes.some(s => s.hidden), false);
	assert.equal(DrawCore._rapierDrawSceneMarkup(recipe).includes('data-shape-id="s2"'), true, 'showAll restores hidden shape');
});

test('Opening an Inkscape SVG produces editable Draw shapes (rects, circles, ellipses, lines, paths, groups, and text), not one raster picture', () => {
	const inkscapeSvg = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<svg
   width="210mm"
   height="148mm"
   viewBox="0 0 210 148"
   version="1.1"
   id="svg1"
   inkscape:version="1.3.2 (091e20e, 2023-11-25)"
   sodipodi:docname="diagram.svg"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns:xlink="http://www.w3.org/1999/xlink"
   xmlns="http://www.w3.org/2000/svg">
  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" bordercolor="#000000" inkscape:zoom="1.0" />
  <defs id="defs1">
    <linearGradient id="baseGrad">
      <stop style="stop-color:#1d3557;stop-opacity:1;" offset="0" id="stop1" />
      <stop style="stop-color:#457b9d;stop-opacity:1;" offset="1" id="stop2" />
    </linearGradient>
    <linearGradient xlink:href="#baseGrad" id="linkedGrad" x1="0" y1="0" x2="100" y2="0" />
  </defs>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1">
    <rect
       style="fill:url(#linkedGrad);stroke:#121212;stroke-width:1.5;stroke-opacity:1"
       id="rect1"
       width="64"
       height="42"
       x="14"
       y="16"
       rx="4" />
    <circle
       style="fill:#e63946;fill-opacity:1;stroke:none"
       id="path2"
       cx="120"
       cy="38"
       r="20" />
    <ellipse
       style="fill:none;stroke:#2a9d8f;stroke-width:2;stroke-dasharray:6, 3"
       id="ellipse1"
       cx="175"
       cy="40"
       rx="22"
       ry="14"
       transform="rotate(15,175,40)" />
    <line
       style="stroke:#264653;stroke-width:1.8"
       x1="16" y1="76" x2="192" y2="76" id="line1" />
    <path
       style="fill:#f4a261;stroke:#e76f51;stroke-width:1.2"
       d="M 20,95 L 55,90 C 70,88 78,105 68,118 Q 52,134 30,126 A 14,14 0 0 1 20,95 Z"
       id="path_closed" />
    <path
       style="fill:none;stroke:#6d597a;stroke-width:2.2"
       d="M 92,118 C 108,88 132,138 148,102"
       id="path_open" />
    <g id="badge_group" transform="translate(160,94)">
      <rect x="0" y="0" width="34" height="24" style="fill:#e9c46a;stroke:none" />
      <polygon points="17,4 29,20 5,20" style="fill:#264653;stroke:none" />
    </g>
    <text
       xml:space="preserve"
       style="font-size:9px;font-family:sans-serif;font-weight:bold;fill:#1d3557"
       x="18"
       y="142"
       id="text1"><tspan sodipodi:role="line" id="tspan1" x="18" y="142">Inkscape Vector</tspan></text>
  </g>
</svg>`;

	const recipe = DrawCoreEdit._rapierDrawParseSVG(inkscapeSvg);
	assert.ok(recipe, 'Inkscape SVG parses into an admitted Draw recipe');
	assert.equal(recipe.shapes.some(s => s.recognized === 'paint'), false, 'zero rasterized paint bitmaps');
	assert.ok(recipe.shapes.length >= 8, 'all vector primitives, paths, grouped badge shapes, and text become distinct shapes');

	const kinds = new Set(recipe.shapes.map(s => s.recognized));
	for (const expected of ['rect', 'circle', 'ellipse', 'line', 'ornament', 'triangle', 'text']) {
		assert.equal(kinds.has(expected), true, `Inkscape import recognizes ${expected}`);
	}

	const topRect = recipe.shapes[0];
	assert.equal(topRect.group, undefined, 'Inkscape layer wrapper is not locked into a single mega-group');
	assert.equal(topRect.border, '#121212', 'rect preserves stroke border');
	const groupedShapes = recipe.shapes.filter(s => s.group);
	assert.equal(groupedShapes.length, 2, 'explicit inner <g id="badge_group"> preserves its 2-shape Draw group');

	const openWave = recipe.shapes.find(s => s.recognized === 'ornament' && s.ornament?.open === true);
	assert.ok(openWave, 'open Inkscape Bezier curve imports as open stroked path');
	assert.equal(openWave.style, 'outline');

	const textShape = recipe.shapes.find(s => s.recognized === 'text');
	assert.equal(textShape.label, 'Inkscape Vector');
	assert.equal(textShape.textBold, true);

	const moved = DrawEdit.editDrawing(recipe, [recipe.shapes[1].id], {type: 'move', dx: 15, dy: -10});
	assert.equal(moved.changed, true);
});

test('Commit 3: _rapierDrawExportSVG writes clean schema-valid SVG 1.1 that preserves shapes, colors, strokes, and z-order', async () => {
	const { execFileSync } = await import('node:child_process');
	const { _rapierDrawBuildSVG } = await import('../draw/core.mjs');
	const { _rapierDrawParseSVG, _rapierDrawExportSVG, _rapierDrawCleanSVG } = await import('../draw/core-edit.mjs');
	const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
	const recipe = {
		version: 1,
		canvas: { w: 400, h: 300 },
		background: { kind: 'linear', x1: 0, y1: 0, x2: 1, y2: 1, stops: [{ at: 0, color: '#fff4e6' }, { at: 1, color: '#e7f5ff' }] },
		strokes: [],
		shapes: [
			{ id: 'back-rect', recognized: 'rect', style: 'solid', ink: '#e03131', border: '#121212', geom: { cx: 110, cy: 120, w: 120, h: 80, rot: 0 } },
			{ id: 'mid-circle', recognized: 'circle', style: 'solid', ink: '#2f9e44', opacity: 0.8, geom: { cx: 170, cy: 140, r: 45 } },
			{ id: 'open-curve', recognized: 'ornament', style: 'outline', ink: '#1971c2', nib: 14, geom: { cx: 200, cy: 40, w: 180, h: 60, rot: 0 }, ornament: { w: 1000, h: 1000, open: true, d: 'M0 900c300-800 700-800 1000 0' } },
			{ id: 'hidden-box', recognized: 'rect', style: 'solid', ink: '#f08c00', hidden: true, geom: { cx: 300, cy: 200, w: 60, h: 60, rot: 0 } },
			{ id: 'top-text', recognized: 'text', ink: '#121212', label: 'Clean SVG', textSize: 22, geom: { cx: 220, cy: 230 } },
			{ id: 'paint-pic', recognized: 'paint', geom: { cx: 330, cy: 90, w: 40, h: 40, rot: 0 }, raster: png1x1, paint: { px: [1, 1], scale: 1 } },
		],
	};
	const internalSvg = _rapierDrawBuildSVG(recipe, undefined, true);
	assert.match(internalSvg, /<metadata id="rapier-draw">/);
	assert.match(internalSvg, /prefers-color-scheme:dark/);

	const exported = _rapierDrawExportSVG(recipe);
	assert.ok(exported.startsWith('<svg '), 'starts with <svg>');
	assert.doesNotMatch(exported, /rapier-draw|data-shape-id|data-brush|data-rapier|role=|prefers-color-scheme/);
	assert.match(exported, /xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/);
	assert.match(exported, /xlink:href="data:image\/png;base64,/);

	const vb = /viewBox="([^"]+)"/.exec(exported)[1].split(' ').map(Number);
	assert.ok(vb[1] <= 10, 'viewBox top includes open path stroke width without clipping: ' + vb.join(' '));

	const pyCheck = execFileSync('python3', ['-c', [
		'import sys, lxml.etree as ET',
		'SVG="http://www.w3.org/2000/svg"; XLINK="http://www.w3.org/1999/xlink"; XML="http://www.w3.org/XML/1998/namespace"',
		'root = ET.fromstring(sys.stdin.buffer.read(), ET.XMLParser(recover=False, resolve_entities=False, no_network=True))',
		'assert root.tag == f"{{{SVG}}}svg"',
		'for el in root.iter():',
		'  if not isinstance(el.tag, str): continue',
		'  assert el.tag.startswith(f"{{{SVG}}}"), el.tag',
		'  for k in el.attrib:',
		'    assert not k.startswith("data-") and k != "role", (el.tag, k)',
		'print("OK")'
	].join('\n')], { input: exported, encoding: 'utf8' });
	assert.equal(pyCheck.trim(), 'OK');

	const cleaned = _rapierDrawCleanSVG(internalSvg);
	assert.doesNotMatch(cleaned, /rapier-draw|data-|role=|prefers-color-scheme/);

	const reopened = _rapierDrawParseSVG(exported);
	assert.ok(reopened, 'exported standalone SVG reopens as editable shapes');
	assert.equal(reopened.shapes.some(s => s.ink === '#f08c00'), false, 'hidden shape omitted from exported SVG');
	const redIdx = reopened.shapes.findIndex(s => s.ink === '#e03131');
	const greenIdx = reopened.shapes.findIndex(s => s.ink === '#2f9e44');
	const blueIdx = reopened.shapes.findIndex(s => s.ink === '#1971c2');
	const textIdx = reopened.shapes.findIndex(s => s.recognized === 'text' && s.label === 'Clean SVG');
	const paintIdx = reopened.shapes.findIndex(s => s.recognized === 'paint');
	assert.ok(redIdx >= 0 && redIdx < greenIdx && greenIdx < blueIdx && blueIdx < textIdx && textIdx < paintIdx,
		'shapes preserve exact z-order and colors on round-trip: ' + [redIdx, greenIdx, blueIdx, textIdx, paintIdx].join(' < '));
});

test('External SVG import handles compact arc flags, <symbol>/<use>, dot lines, and mm-scaled <text> coordinates', () => {
	const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
  <defs>
    <symbol id="badge" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#e03131" stroke="none"/></symbol>
  </defs>
  <path d="M12 2a10 10 0 0110 10 10 10 0 01-10 10A10 10 0 012 12 10 10 0 0112 2z"/>
  <path d="M8 14s1.5 2 4 2 4-2 4-2"/>
  <line x1="9" y1="9" x2="9.01" y2="9"/>
  <circle cx="15" cy="9" r="1" fill="currentColor"/>
  <use href="#badge" x="14" y="2" width="8" height="8"/>
</svg>`;
	const iconRecipe = DrawCoreEdit._rapierDrawParseSVG(iconSvg);
	assert.ok(iconRecipe, 'icon-set SVG parses');
	const ringBox = DrawCore._rapierDrawShapeBBoxIn(iconRecipe.shapes[0], iconRecipe);
	assert.ok(ringBox.minX >= 0 && ringBox.minY >= 0 && ringBox.maxX <= 512 && ringBox.maxY <= 512,
		'compact arc flags stay inside 512x512 canvas: ' + JSON.stringify(ringBox));
	const badge = iconRecipe.shapes.find(s => s.ink === '#e03131');
	assert.ok(badge, '<use href="#badge"> resolves <symbol> with viewBox scaling');
	const badgeBox = DrawCore._rapierDrawShapeBBoxIn(badge, iconRecipe);
	assert.ok(badgeBox.minX > 250 && badgeBox.maxX < 500 && badgeBox.minY > 30 && badgeBox.maxY < 240,
		'<symbol> circle positioned inside <use x=14 y=2 w=8 h=8>: ' + JSON.stringify(badgeBox));
	assert.ok(iconRecipe.shapes.some(s => s.recognized === 'line'), 'short icon dot-line preserved');

	const mmTextSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="210mm" height="148mm" viewBox="0 0 210 148">
  <text style="font-size:9px;font-family:sans-serif;fill:#1d3557" x="18" y="142">Inkscape Vector</text>
</svg>`;
	const textRecipe = DrawCoreEdit._rapierDrawParseSVG(mmTextSvg);
	assert.ok(textRecipe && textRecipe.shapes.length === 1);
	const tBox = DrawCore._rapierDrawShapeBBoxIn(textRecipe.shapes[0], textRecipe);
	assert.ok(tBox.minX >= 40 && tBox.minX <= 120 && textRecipe.shapes[0].geom.cx < 320,
		'mm-scaled text stays near x=18mm (~68px), not double-scaled right: ' + JSON.stringify({cx: textRecipe.shapes[0].geom.cx, tBox}));
});

test('Hidden shapes are omitted from live shape markup, union viewBox, and exported SVG bounds', () => {
	const recipe = DrawCore._rapierDrawAdmitRecipe({
		version: DrawCore.RAPIER_DRAW_VERSION,
		canvas: {w: 400, h: 300},
		strokes: [],
		shapes: [
			{id: 'vis', recognized: 'rect', style: 'solid', ink: '#2996d1', geom: {cx: 100, cy: 100, w: 80, h: 60, rot: 0}},
			{id: 'hid', recognized: 'rect', style: 'solid', ink: '#e03131', hidden: true, geom: {cx: 2200, cy: 1800, w: 100, h: 100, rot: 0}},
		],
	});
	assert.equal(DrawCore._rapierDrawShapeMarkup(recipe.shapes[1], recipe), '', 'hidden shape emits empty markup');
	const unionBox = DrawCore._rapierDrawUnionView(recipe);
	assert.ok(unionBox.maxX < 300 && unionBox.maxY < 300, 'union view excludes hidden shape: ' + JSON.stringify(unionBox));
	const exported = DrawCoreEdit._rapierDrawExportSVG(recipe);
	const vb = /viewBox="([^"]+)"/.exec(exported)[1].split(' ').map(Number);
	assert.ok(vb[2] < 300 && vb[3] < 300, 'exported SVG viewBox excludes hidden shape: ' + vb.join(' '));
});

test('Clean SVG export lives in Drawing part (core-edit.mjs), not core (core.mjs), and Draw UI guards path-edit/popover/showAll/Done-SVG', async () => {
	const {readFileSync} = await import('node:fs');
	assert.equal('_rapierDrawCleanSVG' in DrawCore, false, '_rapierDrawCleanSVG stays out of core.mjs (rapier.html)');
	assert.equal('_rapierDrawExportSVG' in DrawCore, false, '_rapierDrawExportSVG stays out of core.mjs (rapier.html)');
	assert.equal(typeof DrawCoreEdit._rapierDrawCleanSVG, 'function');
	assert.equal(typeof DrawCoreEdit._rapierDrawExportSVG, 'function');

	const drawSrc = readFileSync(new URL('../draw/draw.js', import.meta.url), 'utf8');
	assert.match(drawSrc, /tool === 'select' \? new Set\(\[[^\]]*'showAll'/, 'Select options allow showAll button');
	assert.doesNotMatch(drawSrc, /class="rapier-draw-tool-menu[^"]*"\s+popover="auto"/, 'Draw menus use manual popover so pointerup tap does not light-dismiss');
	assert.match(drawSrc, /else if \(moving && gesture\?\.kind === 'handle'/, 'path edit handle render guards null gesture');
	assert.match(drawSrc, /download\('svg',\s*'SVG'\)/, 'Done dialog offers clean SVG download');
	assert.match(drawSrc, /entry\.selection = \(before\.selection \|\| \[\]\)\.slice\(\);\s*entry\.solo = !!before\.solo;/, 'history seal preserves solo flag across Undo');
	assert.match(drawSrc, /selection: previous\.selection,\s*solo: !!previous\.solo,/, 'history amend preserves solo flag');
	assert.match(drawSrc, /!item\.locked && !item\.hidden && !lockedGroups\.has\(item\.group\)/, 'Same color recolor skips hidden shapes');
	assert.match(drawSrc, /getData\('image\/svg\+xml'\)/, 'paste accepts image/svg+xml clipboard payloads');
	assert.doesNotMatch(drawSrc, /_rapierDrawSet(?:Tool|Canvas)Menu\(false\);[\s\S]{0,120}stopImmediatePropagation\(\)/, 'outside-tap menu dismiss uses stopPropagation so 2-finger pinch tracker on surface still receives finger 1');
	assert.match(drawSrc, /if \(chord === 'Escape'\) \{[\s\S]{0,120}if \(state\.toolMenuOpen\) _rapierDrawSetToolMenu\(false\);[\s\S]{0,120}else if \(state\.canvasMenuOpen\) _rapierDrawSetCanvasMenu\(false\);/, 'Escape closes open tool or canvas menu');
	const cleanedPaint = DrawCoreEdit._rapierDrawCleanSVG('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><filter id="rapier-paint-ink"><feColorMatrix/></filter></defs><rect width="10" height="10"/></svg>');
	assert.ok(!cleanedPaint.includes('rapier-paint-ink'), 'clean SVG export strips unreferenced rapier-paint-ink dark-mode filter');
	const drawCss = readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');
	assert.match(drawCss, /\.rapier-draw-save \.settings-action-pair:has\(> :nth-child\(4\)\)/, 'Done dialog wraps 4 download buttons into a clean 2x2 grid so phone labels never break mid-word');
	assert.match(drawSrc, /_rapierDrawState\.pathEdit\s*=\s*null;\s*_rapierDrawPaintGuides\(\);/, 'clearing pathEdit on selection change repaints guides');
	assert.match(drawSrc, /function _rapierDrawFreshSession\(\)\s*\{[\s\S]{0,400}pathEdit:\s*null/, 'fresh Draw session resets pathEdit to null');
	assert.match(drawSrc, /aria-label="Point type"[\s\S]{0,300}point-mode',\s*'Corner'[\s\S]{0,200}point-mode',\s*'Smooth'/, 'Corner and Smooth stay grouped together');
	assert.match(drawSrc, /aria-label="Layer order"[\s\S]{0,300}'front'[\s\S]{0,120}'back'/, 'Layer order icons stay grouped together without breaking To back onto row 2');
	assert.match(drawSrc, /if \(open && \(ornIn \? !shape\.ornament\?\.open && ornIn\(shape, pt, true\)/, 'closed outline ornaments support hollow interior fallback hit-testing');
	const outlineOrn = {
		id: 'o1', recognized: 'ornament', style: 'outline', ink: '#121212',
		geom: { cx: 100, cy: 100, w: 100, h: 100, rot: 0 },
		ornament: { d: 'M0 0l100 0l0 100l-100 0z', w: 100, h: 100 },
	};
	const openOrn = { ...outlineOrn, id: 'o2', ornament: { d: 'M0 0l100 0l0 100', w: 100, h: 100, open: true } };
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(outlineOrn, [100, 100]), false, 'outline ornament is not filled by default');
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(outlineOrn, [100, 100], true), true, 'closed outline ornament answers hollow interior query when allowOutline=true');
	assert.equal(DrawCoreEdit._rapierDrawPointInOrnament(openOrn, [100, 100], true), false, 'open path ornament never answers interior query');
});

test('Draw recovery witness harness opens surface and runs Undo cleanly with path-edit guide cleanup', async () => {
	const {harness} = await import('./witnesses/_draw-b03-lib.mjs');
	const {ctx, state} = harness();
	ctx._rapierDrawOpenSurface({});
	assert.equal(state.open, true);
	await ctx._rapierDrawUndo();
	assert.equal(state.open, true);
});
