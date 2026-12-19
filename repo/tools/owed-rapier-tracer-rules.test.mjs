// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const REPO = process.env.RAPIER_TEST_REPO_ROOT
	? path.resolve(process.env.RAPIER_TEST_REPO_ROOT)
	: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const tracerPkgMod = await import(pathToFileURL(path.join(REPO, 'packages/rapier-tracer/index.mjs')).href);
const svgTraceMod = await import(pathToFileURL(path.join(REPO, 'images/svg-trace.mjs')).href);
const {PARTS} = await import(pathToFileURL(path.join(REPO, 'tools/parts.mjs')).href);

function readRepoFile(rel) {
	return fs.readFileSync(path.join(REPO, rel), 'utf8');
}

function makeTexturedPhotoFixture(w = 160, h = 160) {
	const rgba = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			const dx = x - w / 2, dy = y - h / 2;
			const inCircle = dx * dx + dy * dy <= 42 * 42;
			if (inCircle) {
				rgba[i] = 28;
				rgba[i + 1] = 88;
				rgba[i + 2] = 196;
			} else {
				const tx = Math.floor(x / 4), ty = Math.floor(y / 5);
				const v = ((tx * 37 + ty * 73) % 7) * 6;
				rgba[i] = 224 + v;
				rgba[i + 1] = 220 + ((tx + ty) % 5) * 5;
				rgba[i + 2] = 212 + ((tx * 3 + ty) % 6) * 5;
			}
			rgba[i + 3] = 255;
		}
	}
	return {rgba, width: w, height: h};
}

function makeShadedSketchFixture(w = 96, h = 96) {
	const rgba = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			let lum = 246;
			if (Math.abs(x - y) <= 2 && x >= 16 && x <= 80) lum = 22;
			else if (x >= 24 && x <= 72 && y >= 48 && y <= 76) lum = 148;
			rgba[i] = lum;
			rgba[i + 1] = lum;
			rgba[i + 2] = lum;
			rgba[i + 3] = 255;
		}
	}
	return {rgba, width: w, height: h};
}

test('Rapier Tracer provides BPP-driven size and detail modes keeping highest-detail and >=65% smaller compact modes, fetched on first use outside rapier.html', () => {
	const {TRACE_MODES} = tracerPkgMod;
	assert.ok(Array.isArray(TRACE_MODES), 'TRACE_MODES must be exported');
	for (const expected of [
		'high', 'medium', 'low',
		'auto', 'auto:small',
		'photo', 'photo:small',
		'logo', 'logo:small',
		'text', 'text:small',
		'ink', 'ink:small',
		'sketch', 'sketch:small',
	]) {
		assert.ok(TRACE_MODES.includes(expected), `TRACE_MODES must include ${expected}`);
	}

	const {rgba, width, height} = makeTexturedPhotoFixture();
	for (const [label, fn] of [['packages/rapier-tracer', tracerPkgMod.traceRgbaToSvg], ['images/svg-trace.mjs', svgTraceMod.traceRgbaToSvg]]) {
		const fullPhoto = fn(rgba, width, height, {mode: 'photo'});
		const smallPhoto = fn(rgba, width, height, {mode: 'photo', size: 'small'});
		const highDetail = fn(rgba, width, height, {detail: 'high'});

		assert.match(fullPhoto.svg, /^<svg\b/);
		assert.match(smallPhoto.svg, /^<svg\b/);
		assert.match(highDetail.svg, /^<svg\b/);

		const fullBytes = Buffer.byteLength(fullPhoto.svg, 'utf8');
		const smallBytes = Buffer.byteLength(smallPhoto.svg, 'utf8');
		assert.ok(
			smallBytes <= fullBytes * 0.35,
			`${label}: Compact BPP mode must cut SVG size by >=65% on textured graphics (full=${fullBytes}B, small=${smallBytes}B)`
		);
	}

	const tracePart = PARTS.find(p => p.id === 'trace');
	assert.ok(tracePart, 'trace part must exist in PARTS');
	assert.ok(tracePart.scripts.includes('images/svg-trace.js'));
	assert.equal(tracePart.globals?.RapierSvgTrace, 'images/svg-trace.mjs');

	const htmlPath = path.join(REPO, 'rapier.html');
	if (fs.existsSync(htmlPath)) {
		const html = fs.readFileSync(htmlPath, 'utf8');
		assert.equal(/id="rapier-part-trace"/.test(html), false, 'rapier.html must never inline rapier-part-trace');
		assert.equal(/RapierSvgTracePart\s*=/.test(html), false, 'rapier.html must never carry RapierSvgTracePart inline');
	}
	for (const rel of ['editor/imagetools.js', 'draw/draw.js', 'jxl/convert.mjs']) {
		const src = readRepoFile(rel);
		assert.match(src, /(?:_rapierPartReady|RapierParts\.need)\(\s*['"]trace['"]/, `${rel} must fetch trace part on demand`);
	}
});

test('Rapier Tracer is a standalone MIT component alongside rapier-diff and math, supports line-art and auto B&W modes, and integrates traced layers into Draw shapes and SVG editing', async () => {
	const pkg = JSON.parse(readRepoFile('packages/rapier-tracer/package.json'));
	const diffPkg = JSON.parse(readRepoFile('packages/rapier-diff/package.json'));
	const embedPkg = JSON.parse(readRepoFile('packages/rapier-embed/package.json'));

	assert.equal(pkg.name, 'rapier-tracer');
	assert.equal(pkg.license, 'MIT');
	assert.equal(diffPkg.license, 'MIT');
	assert.equal(embedPkg.license, 'MIT');
	assert.ok(fs.existsSync(path.join(REPO, 'packages/rapier-tracer/LICENSE')), 'packages/rapier-tracer/LICENSE must exist');
	assert.match(readRepoFile('packages/rapier-tracer/LICENSE'), /MIT License/);
	assert.match(readRepoFile('packages/rapier-tracer/README.md'), /rapier[- ]tracer/i);
	assert.match(readRepoFile('images/svg-trace.mjs'), /SPDX-License-Identifier:\s*MIT/);
	assert.equal(typeof tracerPkgMod.traceRgbaToSvg, 'function');

	const sketch = makeShadedSketchFixture();
	const lineArtRes = tracerPkgMod.traceRgbaToSvg(sketch.rgba, sketch.width, sketch.height, {mode: 'sketch'});
	const autoBwRes = tracerPkgMod.traceRgbaToSvg(sketch.rgba, sketch.width, sketch.height, {mode: 'ink'});
	const explicitLineArt = tracerPkgMod.traceRgbaToSvg(sketch.rgba, sketch.width, sketch.height, {mode: 'line-art'});
	const explicitBw = tracerPkgMod.traceRgbaToSvg(sketch.rgba, sketch.width, sketch.height, {mode: 'bw'});

	for (const [label, out] of [['sketch', lineArtRes], ['ink', autoBwRes], ['line-art', explicitLineArt], ['bw', explicitBw]]) {
		assert.match(out.svg, /^<svg\b/, `${label} mode must emit valid SVG`);
		assert.match(out.svg, /<path\b/, `${label} mode must emit vector path layers`);
	}
	assert.notEqual(lineArtRes.svg, autoBwRes.svg, 'Line art (sketch) and auto B&W (ink) modes produce distinct vectorizations');

	assert.ok(Array.isArray(lineArtRes.shapes) && lineArtRes.shapes.length > 0, 'Tracer outputs structured editable shapes for Draw');

	const coreEditMod = await import(pathToFileURL(path.join(REPO, 'draw/core-edit.mjs')).href);
	const editFn = coreEditMod.editRecipe || coreEditMod.default?.editRecipe || Object.values(coreEditMod).find(v => typeof v === 'function' && v.length >= 3);
	assert.ok(typeof editFn === 'function', 'draw/core-edit.mjs exposes shape editing operations');

	const drawSrc = readRepoFile('draw/draw.js');
	const traceRuntimeSrc = readRepoFile('images/svg-trace.js');
	assert.ok(
		drawSrc.includes('recognized') && drawSrc.includes('pathEdit') && (drawSrc.includes('trace') || traceRuntimeSrc.includes('shapes')),
		'Draw integrates traced vector shapes and path editing'
	);
	assert.match(drawSrc, /type:\s*'recolor'|type:\s*'ink'|data-draw-act="ink"/, 'Draw exposes recolor controls on selected traced shapes');
});
