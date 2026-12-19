import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PaintSurface, PaintBrush, parseBrush, paintStroke, PAINT_SETTINGS} from './paint.mjs';
import {RAPIER_PAINT_BRUSHES} from './brushes.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

test('smudge carries paint 200 px onto bare paper and preserves smudge_transparency on pure smudgers', async () => {
	const W = 360, H = 150;
	const surface = new PaintSurface(W, H);
	surface.scale = 1;
	const bg = new Uint8ClampedArray(W * H * 4);
	for (let y = 16; y < 134; y++) {
		for (let x = 20; x < 90; x++) {
			const q = (y * W + x) * 4;
			bg[q] = 198; bg[q + 1] = 28; bg[q + 2] = 44; bg[q + 3] = 255;
		}
	}
	surface.fromRGBA8(bg, W, H);
	const linePts = y => Array.from({length: 44}, (_, k) => [50 + k * 6, y, 0.78, 0.014]);

	const smudgeBrush = new PaintBrush(parseBrush(RAPIER_PAINT_BRUSHES.find(b => b.id === 'rapier/smudge').myb));
	smudgeBrush.setHead(null, false);
	paintStroke(surface, smudgeBrush, linePts(48), {color: [0.1, 0.7, 0.2], seed: 11});

	const toolText = await readFile(join(HERE, 'paint-tool.js'), 'utf8');
	const fitSlice = toolText.slice(toolText.indexOf('const RAPIER_PAINT_FINGER_DABS'), toolText.indexOf('function _rapierPaintFitsFinger'));
	const settingAt = Object.fromEntries(PAINT_SETTINGS.map((r, i) => [r[0], i]));
	const fitFinger = new Function('RAPIER_PAINT_SETTING_AT', fitSlice + '; return _rapierPaintFitFinger;')(settingAt);

	const importedMyb = structuredClone(RAPIER_PAINT_BRUSHES.find(b => b.id === 'dieterle/blender').myb);
	importedMyb.settings.radius_logarithmic = {base_value: Math.log(14), inputs: {}};
	importedMyb.settings.dabs_per_actual_radius = {base_value: 2.5, inputs: {}};
	importedMyb.settings.offset_by_random = {base_value: 0, inputs: {}};
	importedMyb.settings.offset_angle = {base_value: 0, inputs: {}};
	importedMyb.settings.smudge_bucket = {base_value: 0, inputs: {}};
	importedMyb.settings.smudge = {base_value: 1, inputs: {}};
	importedMyb.settings.smudge_length = {base_value: 0.96, inputs: {}};
	importedMyb.settings.smudge_length_log = {base_value: 0, inputs: {}};
	importedMyb.settings.smudge_transparency = {base_value: 0.35, inputs: {}};
	const importedDef = parseBrush(importedMyb);
	fitFinger(importedDef, null);
	assert.equal(importedDef.settings[settingAt.smudge_transparency].base, 0.35);

	const bare = new PaintSurface(220, 80);
	bare.scale = 1;
	const bareBrush = new PaintBrush(importedDef);
	paintStroke(bare, bareBrush, Array.from({length: 20}, (_, k) => [20 + k * 6, 40, 0.78, 0.014]), {color: [0.9, 0.1, 0.1], seed: 5});
	assert.equal(bare.bounds(), null);

	const importedBrush = new PaintBrush(importedDef);
	importedBrush.setHead(null, false);
	paintStroke(surface, importedBrush, linePts(104), {color: [0.1, 0.7, 0.2], seed: 17});

	const meanAlphaAt200 = yc => {
		let sum = 0, n = 0;
		for (let y = yc - 9; y <= yc + 9; y++) {
			for (let x = 288; x <= 292; x++) {
				sum += surface.data[(y * W + x) * 4 + 3];
				n++;
			}
		}
		return sum / n;
	};

	const ribbon200 = meanAlphaAt200(48);
	const imported200 = meanAlphaAt200(104);
	assert.ok(ribbon200 > 0.2, 'rapier/smudge starved before 200 px: ' + ribbon200);
	assert.ok(imported200 > 0.2, 'smudge_transparency brush starved before 200 px: ' + imported200);
});

test('bristle fan orients each bristle along its own turn arc without backward reversal', () => {
	const W = 300, H = 260;
	const surface = new PaintSurface(W, H);
	surface.scale = 1;

	const pts = [];
	for (let i = 0; i <= 24; i++) pts.push([32 + i * 6, 62, 0.8, 0.012]);
	for (let i = 1; i <= 12; i++) {
		const th = -Math.PI / 2 + (Math.PI / 2) * (i / 12);
		pts.push([176 + 16 * Math.cos(th), 78 + 16 * Math.sin(th), 0.8, 0.012]);
	}
	for (let i = 1; i <= 24; i++) pts.push([192, 78 + i * 6, 0.8, 0.012]);

	const brush = new PaintBrush(parseBrush(RAPIER_PAINT_BRUSHES.find(b => b.id === 'rapier/bristle').myb));
	brush.setHead(null, false);
	const captured = [];
	const origDrawDab = surface.drawDab.bind(surface);
	surface.drawDab = (x, y, radius, r, g, b, opaque, hardness, softness, alpha, aspect, angle, ...rest) => {
		captured.push({x, y, angle});
		return origDrawDab(x, y, radius, r, g, b, opaque, hardness, softness, alpha, aspect, angle, ...rest);
	};

	paintStroke(surface, brush, pts, {color: [0x18 / 255, 0x38 / 255, 0xa8 / 255], seed: 23, radiusOffset: Math.log(1.25)});

	const n = brush.bristles.length;
	const frames = [];
	for (let i = 0; i + n <= captured.length; i += n) {
		const hairs = captured.slice(i, i + n);
		frames.push({
			hairs,
			mx: hairs.reduce((s, h) => s + h.x, 0) / n,
			my: hairs.reduce((s, h) => s + h.y, 0) / n
		});
	}

	const wrap90 = d => { let a = ((d % 180) + 180) % 180; if (a > 90) a -= 180; return a; };
	const wrap180 = d => { let a = ((d % 360) + 360) % 360; if (a > 180) a -= 360; return a; };

	let baseOff = 0, cal = 0;
	for (let f = 4; f < 14; f++) {
		if (Math.abs(frames[f].my - frames[f - 1].my) < 0.05) {
			baseOff += wrap90(frames[f].hairs[0].angle);
			cal++;
		}
	}
	baseOff = cal ? baseOff / cal : 0;

	let maxSpread = 0, sumErr = 0, errCount = 0, backward = 0;
	for (let f = 1; f < frames.length; f++) {
		const cur = frames[f], prev = frames[f - 1];
		const sx = cur.mx - prev.mx, sy = cur.my - prev.my;
		if (Math.hypot(sx, sy) < 0.2) continue;
		const strokeDeg = Math.atan2(sy, sx) * 180 / Math.PI;
		const inTurn = cur.mx > 156 && cur.my > 62.2 && cur.my < 118;
		if (!inTurn) continue;
		const rel = cur.hairs.map(h => wrap90((h.angle - baseOff) - strokeDeg));
		const spread = Math.max(...rel) - Math.min(...rel);
		if (spread > maxSpread) maxSpread = spread;
		for (let h = 0; h < n; h++) {
			const hx = cur.hairs[h].x - prev.hairs[h].x, hy = cur.hairs[h].y - prev.hairs[h].y;
			if (Math.hypot(hx, hy) < 0.2) continue;
			const hairDeg = Math.atan2(hy, hx) * 180 / Math.PI;
			if (Math.abs(wrap180(hairDeg - strokeDeg)) > 95) backward++;
			sumErr += Math.abs(wrap90((cur.hairs[h].angle - baseOff) - hairDeg));
			errCount++;
		}
	}

	assert.ok(maxSpread > 12, 'bristle fan stayed rigid through 90-degree turn: spread ' + maxSpread);
	assert.equal(backward, 0, 'inner bristles stepped backward in turn: ' + backward);
	assert.ok(errCount > 0 && sumErr / errCount < 10, 'bristle dab angle diverged from hair trajectory: ' + (sumErr / Math.max(1, errCount)));
});

test('impasto ridge shading preserves pigment saturation and medium gloss for Oil, Acrylic and Bristle', () => {
	const W = 240, H = 220;
	const surface = new PaintSurface(W, H);
	surface.scale = 1;
	surface.oil = new Uint16Array(W * H);
	surface.volume = new Uint8Array(W * H);

	const srgb = [0x18 / 255, 0x38 / 255, 0xa8 / 255];
	const lin = srgb.map(c => c ** 2.2);

	const fillImpastoBand = (y0, y1, meanV, acrylic) => {
		for (let y = y0; y <= y1; y++) {
			const cy = y - (y0 + y1) / 2;
			for (let x = 24; x <= 216; x++) {
				const i = y * W + x;
				surface.data[i * 4] = lin[0];
				surface.data[i * 4 + 1] = lin[1];
				surface.data[i * 4 + 2] = lin[2];
				surface.data[i * 4 + 3] = 1;
				const ridgeWave = Math.sin(cy * 0.65 + Math.sin(x * 0.08) * 1.4);
				const fineWave = Math.max(0, Math.sin(cy * 1.9 + 0.4));
				const v = Math.max(0.08, meanV * (1 + 0.38 * ridgeWave));
				const vUnits = Math.min(2047, Math.round(v * 256));
				const gUnits = Math.min(31, Math.round(fineWave * 14));
				surface.oil[i] = (vUnits << 5) | gUnits;
				const relByte = Math.max(0, Math.min(127, Math.round(((0.55 * ridgeWave + 0.5) / 2.1) * 127)));
				surface.volume[i] = (acrylic ? 128 : 0) | relByte;
			}
		}
	};

	fillImpastoBand(14, 68, 0.95, false);
	fillImpastoBand(82, 136, 0.36, true);

	const bristle = new PaintBrush(parseBrush(RAPIER_PAINT_BRUSHES.find(b => b.id === 'rapier/bristle').myb));
	bristle.setHead(null, false);
	const cp = surface.beginStroke();
	paintStroke(surface, bristle, Array.from({length: 22}, (_, k) => [28 + k * 8.5, 178 + Math.sin(k * 0.35) * 6, 0.88, 0.014]), {color: srgb, seed: 31, radiusOffset: Math.log(1.2)});
	surface.endStroke(cp, false);

	const rgba = surface.toRGBA8().data;
	const baseSat = (0xa8 - 0x18) / 0xa8;
	const measure = (y0, y1) => {
		const lumas = [], px = [];
		for (let y = y0; y <= y1; y++) {
			for (let x = 38; x <= 202; x++) {
				const q = (y * W + x) * 4;
				if (rgba[q + 3] < 245) continue;
				const r = rgba[q], g = rgba[q + 1], b = rgba[q + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
				const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b, sat = mx > 0 ? (mx - mn) / mx : 0;
				lumas.push(luma);
				px.push({luma, sat});
			}
		}
		lumas.sort((a, b) => a - b);
		const p50 = lumas[Math.floor(lumas.length * 0.5)];
		const p85 = lumas[Math.floor(lumas.length * 0.85)];
		const p98 = lumas[Math.floor(lumas.length * 0.98)];
		const p995 = lumas[Math.floor(lumas.length * 0.995)];
		const flank = px.filter(p => p.luma >= p85 && p.luma <= p98);
		const body = px.filter(p => p.luma >= lumas[Math.floor(lumas.length * 0.35)] && p.luma <= lumas[Math.floor(lumas.length * 0.65)]);
		return {
			medianLuma: p50,
			lift: p995 - p50,
			bodySat: body.reduce((s, p) => s + p.sat, 0) / body.length,
			litFlankSat: flank.reduce((s, p) => s + p.sat, 0) / flank.length,
			chalkyShare: px.filter(p => p.sat < baseSat * 0.72).length / px.length
		};
	};

	const oil = measure(22, 60);
	const acrylic = measure(90, 128);
	const classic = measure(150, 206);

	assert.ok(oil.litFlankSat > 0.7, 'Oil lit ridge flank is chalky: ' + oil.litFlankSat);
	assert.ok(acrylic.litFlankSat > 0.75, 'Acrylic lit ridge flank is chalky: ' + acrylic.litFlankSat);
	assert.ok(classic.litFlankSat > 0.72, 'Bristle lit ridge flank is chalky: ' + classic.litFlankSat);
	assert.ok(acrylic.medianLuma < 72 && acrylic.bodySat > 0.78, 'Acrylic body is bleached: luma ' + acrylic.medianLuma + ', sat ' + acrylic.bodySat);
	assert.ok(oil.chalkyShare < 0.05 && acrylic.chalkyShare < 0.05 && classic.chalkyShare < 0.05, 'Chalky pixel share too high');
	assert.ok(oil.lift > 28 && oil.lift > acrylic.lift * 2, 'Oil wet ridge highlight should exceed satin Acrylic: ' + oil.lift + ' vs ' + acrylic.lift);
});
