import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {checkPictureLimits} from './check-picture-limits.mjs';
import * as RapierDrawCore from '../draw/core.mjs';
import * as RapierDrawCoreEdit from '../draw/core-edit.mjs';
import * as RapierDrawEdit from '../draw/edit.mjs';
import * as svgTraceMod from '../images/svg-trace.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

function makeSvgDomParser() {
	function parseAttrs(raw) {
		const map = new Map();
		for (const m of raw.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)="([^"]*)"/g)) map.set(m[1], m[2]);
		return map;
	}
	function makeEl(tag, attrs, children = []) {
		return {
			tagName: tag,
			children,
			getAttribute: k => attrs.get(k) ?? null,
			querySelectorAll(sel) {
				const targets = new Set(sel.split(',').map(s => s.trim().toLowerCase()));
				const found = [];
				const walk = node => {
					for (const ch of node.children || []) {
						if (targets.has(ch.tagName.toLowerCase())) found.push(ch);
						walk(ch);
					}
				};
				walk(this);
				return found;
			},
			querySelector(sel) {
				return this.querySelectorAll(sel)[0] || null;
			},
		};
	}
	return class MiniDOMParser {
		parseFromString(xml) {
			const svgMatch = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(xml);
			if (!svgMatch) return {querySelector: () => null};
			const svgAttrs = parseAttrs(svgMatch[1]);
			const inner = svgMatch[2];
			const children = [];
			const tokenRe = /<(linearGradient|radialGradient)\b([^>]*)>([\s\S]*?)<\/\1>|<(rect|circle|ellipse|path)\b([^>]*?)\/?\s*>/gi;
			let m;
			while ((m = tokenRe.exec(inner)) !== null) {
				if (m[1]) {
					const gAttrs = parseAttrs(m[2]);
					const stops = [];
					for (const sm of m[3].matchAll(/<stop\b([^>]*?)\/?\s*>/gi)) stops.push(makeEl('stop', parseAttrs(sm[1])));
					children.push(makeEl('defs', new Map(), [makeEl(m[1], gAttrs, stops)]));
				} else {
					children.push(makeEl(m[4], parseAttrs(m[5])));
				}
			}
			const root = makeEl('svg', svgAttrs, children);
			return {querySelector: sel => sel === 'svg' ? root : root.querySelector(sel)};
		}
	};
}

test('Document picture toolbar and image dialog wire Trace to SVG with Mode, one Detail slider, and Place', () => {
	const imagetools = readFileSync(join(REPO, 'editor/imagetools.js'), 'utf8');
	const sheets = readFileSync(join(REPO, 'editor/sheets.js'), 'utf8') + readFileSync(join(REPO, 'editor/sheets-document.js'), 'utf8') + readFileSync(join(REPO, 'editor/field-dialog.js'), 'utf8');
	assert.match(imagetools, /data-image-act="trace"/);
	assert.match(imagetools, /function _rapierTraceSelectedImage\(\)/);
	assert.match(imagetools, /title: 'Trace to SVG'/);
	assert.match(imagetools, /label: 'Mode'/);
	for (const [val, word] of [
		['color', 'Color'],
		['line-art', 'Line art'],
		['bw', 'Black & white'],
		['coloring', 'Coloring page'],
		['poster', 'Poster'],
		['silhouette', 'Silhouette'],
	]) {
		assert.ok(imagetools.includes(`{value: '${val}', label: '${word}'}`), `missing mode ${val}`);
	}
	assert.match(imagetools, /type: 'range', label: 'Detail', min: 1, max: 5, step: 1, value: 5/);
	assert.doesNotMatch(imagetools, /label: 'Colors'/);
	assert.match(imagetools, /label: 'Place'/);
	assert.match(imagetools, /value: 'replace', label: 'Replace picture'/);
	assert.match(imagetools, /value: 'beside', label: 'Beside picture'/);
	assert.match(sheets, /field\.type === 'range'/);
	assert.match(sheets, /class="ink-seek"/);
	assert.match(sheets, /label: 'trace to svg'/);
});

test('Draw trace conversion admits editable vector shapes and centerline ink strokes across modes with Mode and Detail slider UI', () => {
	const w = 96, h = 96;
	const rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const idx = (y * w + x) * 4;
			const inCircle = (x - 30) ** 2 + (y - 48) ** 2 <= 18 ** 2;
			const onStroke = Math.abs(y - (20 + Math.round(0.6 * x))) <= 2 && x >= 52 && x <= 86;
			rgba[idx] = inCircle ? 210 : onStroke ? 20 : 250;
			rgba[idx + 1] = inCircle ? 45 : onStroke ? 24 : 250;
			rgba[idx + 2] = inCircle ? 55 : onStroke ? 30 : 248;
			rgba[idx + 3] = 255;
		}
	}

	const sandbox = {
		globalThis: null,
		DOMParser: makeSvgDomParser(),
		URL,
		Blob,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		setTimeout,
		clearTimeout,
		RapierSvgTrace: svgTraceMod,
	};
	sandbox.globalThis = sandbox;
	vm.runInNewContext(readFileSync(join(REPO, 'images/svg-trace.js'), 'utf8'), sandbox);
	for (const mode of ['color', 'line-art', 'bw', 'coloring', 'poster', 'silhouette']) {
		const traced = svgTraceMod.traceRgbaToSvg(rgba, w, h, {mode, detail: 4});
		assert.ok(traced.svg.includes('data-rapier-traced="1"'), `traced marker for ${mode}`);
		const parsed = sandbox.RapierSvgTracePart.svgToDrawShapes(traced.svg);
		assert.ok(parsed && parsed.shapes.length >= 1, `svgToDrawShapes extracts vector items for ${mode}`);
		const strokes = parsed.strokes || [];
		const shapes = parsed.shapes.map((s, idx) => ({
			id: 's' + (idx + 1),
			...s,
			...(parsed.shapes.length > 1 ? {group: 'g1'} : {}),
		}));
		const admitted = RapierDrawCore._rapierDrawAdmitRecipe({
			version: RapierDrawCore.RAPIER_DRAW_VERSION,
			canvas: {w: parsed.width, h: parsed.height},
			strokes,
			shapes,
		}, true);
		assert.ok(admitted && admitted.shapes.length === shapes.length, `admitted recipe for ${mode}`);
		if (mode === 'line-art') assert.ok(strokes.length >= 1, 'line-art admits centerline ink strokes');
	}

	const drawSrc = readFileSync(join(REPO, 'draw/draw.js'), 'utf8');
	assert.match(drawSrc, /Trace to SVG/);
	assert.match(drawSrc, /trace-mode/);
	assert.match(drawSrc, /_rapierDrawSeekControl\('traceDetail', 'Detail', 1, 5, 1,/);
	assert.doesNotMatch(drawSrc, /trace-colors/);
	assert.match(drawSrc, /trace-run/);
	assert.match(drawSrc, /function _rapierDrawTraceSelection/);
	assert.match(drawSrc, /Same color/);
	assert.match(drawSrc, /colour-scope/);
});

test('Line-art trace emits each disconnected line and ring-with-hole as its own grouped Draw shape, with exact contour hit-test and solo region edit/ungroup', () => {
	const w = 120, h = 80;
	const rgba = new Uint8Array(w * h * 4).fill(255);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			const line1 = x >= 10 && x <= 16 && y >= 12 && y <= 68;
			const line2 = x >= 32 && x <= 38 && y >= 12 && y <= 68;
			const dist = Math.hypot(x - 84, y - 40);
			const donut = dist >= 10 && dist <= 22;
			if (line1 || line2 || donut) {
				rgba[o] = 18; rgba[o + 1] = 18; rgba[o + 2] = 18;
			}
		}
	}
	const res = svgTraceMod.traceRgbaToSvg(rgba, w, h, {colors: 2, detail: 'high'});
	assert.equal(res.stats.mode, 'ink');
	assert.equal(res.shapes.length, 4, 'paper background plus two lines and one hollow ring become 4 separate Draw shapes');
	assert.equal(res.shapes.filter(s => s.ink !== '#ffffff').length, 3, 'all 3 ink marks are separate shapes');

	const shapes = res.shapes.map((s, idx) => ({id: 's' + (idx + 1), group: 'g1', ...s}));
	const recipe = RapierDrawCore._rapierDrawAdmitRecipe({version: 1, canvas: {w, h}, strokes: [], shapes}, true);
	assert.ok(recipe);
	assert.equal(recipe.shapes.length, 4);

	const ringShape = recipe.shapes.find(s => s.recognized === 'ornament' && Math.abs(s.geom.cx - 84.5) < 4);
	assert.ok(ringShape, 'hollow ring traced as compound ornament');
	assert.equal(RapierDrawCoreEdit._rapierDrawPointInOrnament(ringShape, [84.5, 40.5]), false, 'center hole of traced ring is hollow');
	assert.equal(RapierDrawCoreEdit._rapierDrawPointInOrnament(ringShape, [84.5 + 16, 40.5]), true, 'inked band of traced ring hits true');

	const targetId = ringShape.id;
	const sibling = recipe.shapes.find(s => s.id !== targetId && s.ink !== '#ffffff');
	const beforeSibling = JSON.stringify(sibling.geom);
	const moved = RapierDrawEdit.editDrawing(recipe, [targetId], {type: 'move', dx: 12, dy: -6, solo: true});
	assert.equal(moved.changed, true);
	assert.equal(JSON.stringify(moved.recipe.shapes.find(s => s.id === sibling.id).geom), beforeSibling, 'solo move leaves sibling region in group untouched');

	const deleted = RapierDrawEdit.editDrawing(moved.recipe, [targetId], {type: 'delete', solo: true});
	assert.equal(deleted.recipe.shapes.length, 3, 'solo delete removes only the tapped region');
	assert.equal(deleted.recipe.shapes.every(s => s.group === 'g1'), true, 'remaining 3 regions stay grouped');

	const ungrouped = RapierDrawEdit.editDrawing(deleted.recipe, [deleted.recipe.shapes[0].id], {type: 'ungroup'});
	assert.equal(ungrouped.recipe.shapes.every(s => !s.group), true, 'ungroup ungroups the whole traced drawing');
});

test('images/svg-trace.js vector stroke point count cap passes checkPictureLimits', async () => {
	const res = await checkPictureLimits({root: REPO});
	assert.equal(res.ok, true, res.failures.join('\n'));
});
