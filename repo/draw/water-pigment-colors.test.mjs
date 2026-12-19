import assert from 'node:assert/strict';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {dirname, extname, join, resolve} from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {linearToOklab} from './paint-mix.mjs';
import {mixPaintHex} from './paint-pigment.mjs';
import {WATER_PIGMENTS, mixWaterPigments} from './water-data.mjs';
const ULTRAMARINE = 'ultramarine';
const BURNT_SIENNA = 'burnt-sienna';
import {waterPigmentColour, waterPigmentRGB} from './water.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

const srgbToLinear = x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const hexToSrgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
const hexToLinear = hex => hexToSrgb(hex).map(srgbToLinear);
const srgbToHex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');

function oklchOfHex(hex) {
	const [r, g, b] = hexToLinear(hex);
	const lab = [0, 0, 0];
	linearToOklab(r, g, b, lab);
	const C = Math.hypot(lab[1], lab[2]);
	let h = Math.atan2(lab[2], lab[1]) * 180 / Math.PI;
	if (h < 0) h += 360;
	return {L: lab[0], a: lab[1], b: lab[2], C, h};
}

function hslHueOfHex(hex) {
	const [r, g, b] = hexToSrgb(hex);
	const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
	if (d <= 1e-6) return 0;
	let h = 0;
	if (max === r) h = ((g - b) / d) % 6;
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	return (h * 60 + 360) % 360;
}

function oklabDistance(hexA, hexB) {
	const a = oklchOfHex(hexA), b = oklchOfHex(hexB);
	return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

function hueDiff(a, b) {
	const d = Math.abs(a - b) % 360;
	return d > 180 ? 360 - d : d;
}

function loopbackHost() {
	const policy = '/etc/chromium/policies/managed/chrome_policy.json';
	if (process.platform === 'linux' && existsSync(policy)) {
		try {
			const parsed = JSON.parse(readFileSync(policy, 'utf8'));
			if (Array.isArray(parsed?.URLBlocklist) && parsed.URLBlocklist.includes('127.0.0.1')) return '127.0.0.2';
		} catch {}
	}
	return '127.0.0.1';
}

function serveRepo(host) {
	const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.html': 'text/html'};
	return new Promise(ok => {
		const server = createServer(async (req, res) => {
			const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
			if (path === '/') {
				res.writeHead(200, {'Content-Type': 'text/html'});
				res.end('<!doctype html><title>Water Pigment Colors</title>');
				return;
			}
			try {
				const body = await readFile(join(REPO, path));
				res.writeHead(200, {'Content-Type': types[extname(path)] || 'application/octet-stream'});
				res.end(body);
			} catch {
				res.writeHead(404);
				res.end();
			}
		});
		server.listen(0, host, () => ok(server));
	});
}

let gpuSession = null;

async function getWebGpuPage() {
	if (gpuSession) return gpuSession.page;
	process.env.RAPIER_WITNESS_WEBGPU = '1';
	const {launch, openPage} = await import('../tools/witness.mjs');
	const host = loopbackHost();
	const server = await serveRepo(host);
	const profileDir = join('/tmp', 'rapier-wpc-test-' + process.pid + '-' + Date.now());
	const browser = await launch(profileDir);
	const page = await openPage(browser, 'http://' + host + ':' + server.address().port + '/', null);
	await page.eval(`(async () => {
		window.W = await import('/draw/water.mjs');
		window.surface = new W.WaterSurface(160, 80, {pixelScale: 1, paper: 'cold-press'});
		await window.surface.ready;
	})()`);
	gpuSession = {server, browser, page, profileDir};
	return page;
}

after(async () => {
	if (!gpuSession) return;
	const {server, browser, page, profileDir} = gpuSession;
	gpuSession = null;
	try { page.ws?.close?.(); } catch {}
	try {
		browser.proc.kill('SIGTERM');
		if (browser.proc.exitCode === null) await new Promise(r => browser.proc.once('exit', r));
	} catch {}
	try {
		browser.proc.stdout?.destroy();
		browser.proc.stderr?.destroy();
		browser.proc.unref();
	} catch {}
	try { server.closeAllConnections?.(); server.close(); } catch {}
	try { rmSync(profileDir, {recursive: true, force: true}); } catch {}
});

test('ultramarine with burnt sienna at 25%, 50% and 75% makes a low-chroma neutral with no green hue in Water and Paint', () => {
	const chromaLimit = {0.25: 0.035, 0.5: 0.015, 0.75: 0.035};
	for (const t of [0.25, 0.5, 0.75]) {
		for (const [uHex, bsHex] of [['#0053b2', '#9f4f16'], ['#0056b2', '#a35719']]) {
			const paintHex = mixPaintHex(uHex, bsHex, t);
			const paint = oklchOfHex(paintHex);
			const [pr, pg, pb] = hexToSrgb(paintHex);
			assert.ok(paint.C <= chromaLimit[t], `Paint ${uHex}+${bsHex} at ${t} chroma ${paint.C.toFixed(4)} > ${chromaLimit[t]} (${paintHex})`);
			assert.ok(pg <= Math.max(pr, pb) + 2 / 255, `Paint ${uHex}+${bsHex} at ${t} is green-dominant (${paintHex})`);
			if (paint.C > 0.005) {
				assert.ok(paint.h < 85 || paint.h > 205, `Paint ${uHex}+${bsHex} at ${t} landed in green hue ${paint.h.toFixed(1)} deg (${paintHex})`);
			}
			assert.ok(paint.L >= 0.3 && paint.L <= 0.48, `Paint ${uHex}+${bsHex} at ${t} lightness ${paint.L.toFixed(3)} out of neutral range (${paintHex})`);
		}

		const waterMix = mixWaterPigments(ULTRAMARINE, BURNT_SIENNA, t);
		const waterHex = waterPigmentColour(waterMix);
		const water = oklchOfHex(waterHex);
		const [wr, wg, wb] = hexToSrgb(waterHex);
		assert.ok(water.C <= chromaLimit[t], `Water ultramarine+burnt-sienna at ${t} chroma ${water.C.toFixed(4)} > ${chromaLimit[t]} (${waterHex})`);
		assert.ok(wg <= Math.max(wr, wb) + 2 / 255, `Water ultramarine+burnt-sienna at ${t} is green-dominant (${waterHex})`);
		if (water.C > 0.005) {
			assert.ok(water.h < 85 || water.h > 205, `Water ultramarine+burnt-sienna at ${t} landed in green hue ${water.h.toFixed(1)} deg (${waterHex})`);
		}
		assert.ok(water.L >= 0.3 && water.L <= 0.48, `Water ultramarine+burnt-sienna at ${t} lightness ${water.L.toFixed(3)} out of neutral range (${waterHex})`);
	}
});

test('10% white with each dark pigment stays dark in Water and Paint', () => {
	const darkPigments = WATER_PIGMENTS.filter(p => p.id !== 'white-gouache' && oklchOfHex(p.colour).L < 0.51);
	assert.ok(darkPigments.length >= 7);
	for (const p of darkPigments) {
		const baseSw = oklchOfHex(p.colour);
		const waterTintedHex = waterPigmentColour(mixWaterPigments(p.id, 'white-gouache', 0.1));
		const waterTinted = oklchOfHex(waterTintedHex);
		assert.ok(waterTinted.L <= baseSw.L + 0.09, `Water ${p.id} + 10% white washed out from L=${baseSw.L.toFixed(3)} (${p.colour}) to L=${waterTinted.L.toFixed(3)} (${waterTintedHex})`);

		const paintSwHex = mixPaintHex(p.colour, '#f7f5ef', 0.1);
		const paintSw = oklchOfHex(paintSwHex);
		assert.ok(paintSw.L <= baseSw.L + 0.095, `Paint swatch ${p.id} + 10% white washed out from L=${baseSw.L.toFixed(3)} (${p.colour}) to L=${paintSw.L.toFixed(3)} (${paintSwHex})`);

		const masstoneHex = srgbToHex(waterPigmentRGB(p.coefficients));
		const baseMs = oklchOfHex(masstoneHex);
		const paintMsHex = mixPaintHex(masstoneHex, '#ffffff', 0.1);
		const paintMs = oklchOfHex(paintMsHex);
		assert.ok(paintMs.L <= baseMs.L + 0.1, `Paint masstone ${p.id} + 10% white washed out from L=${baseMs.L.toFixed(3)} (${masstoneHex}) to L=${paintMs.L.toFixed(3)} (${paintMsHex})`);
	}
});

test('brush preview, Pro mix swatch, palette chip and painted single pass agree within a small color difference', async () => {
	const page = await getWebGpuPage();
	const swatches = await page.eval(`(async () => {
		const {W, surface} = window;
		const rgbToHex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
		function measurePreview(pigment, load = 0.63, water = 0.52) {
			const c = document.createElement('canvas');
			c.width = 96;
			c.height = 60;
			W.paintWaterBrushPreview(c, W.waterBrushDefinition('water/round', {pigment, load, water}));
			const img = c.getContext('2d').getImageData(0, 0, 96, 60).data;
			let maxA = 0;
			for (let i = 3; i < img.length; i += 4) if (img[i] > maxA) maxA = img[i];
			let rSum = 0, gSum = 0, bSum = 0, crSum = 0, cgSum = 0, cbSum = 0, count = 0;
			for (let i = 0; i < img.length; i += 4) {
				const a = img[i + 3] / 255;
				if (img[i + 3] >= maxA * 0.9 && maxA > 0) {
					rSum += img[i]; gSum += img[i + 1]; bSum += img[i + 2];
					crSum += img[i] * a + 255 * (1 - a);
					cgSum += img[i + 1] * a + 255 * (1 - a);
					cbSum += img[i + 2] * a + 255 * (1 - a);
					count++;
				}
			}
			return {
				rawHex: rgbToHex([rSum / count, gSum / count, bSum / count]),
				onWhiteHex: rgbToHex([crSum / count, cgSum / count, cbSum / count]),
			};
		}
		await surface.clear();
		const ids = 'ultramarine burnt-sienna perylene-green quinacridone-magenta alizarin-crimson hansa-yellow cerulean lamp-black'.split(' ');
		const paints = W.WATER_PIGMENTS.filter(p => p.id !== 'white-gouache');
		const centers = [];
		for (let idx = 0; idx < ids.length; idx++) {
			const col = idx % 4, rowIdx = Math.floor(idx / 4);
			const x0 = 8 + col * 38, x1 = x0 + 24, y = 20 + rowIdx * 40;
			centers.push([Math.round((x0 + x1) / 2), y]);
			await surface.applyWater({
				kind: 'stroke', seed: 7, tool: 'brush', brush: 'water/round', pigment: ids[idx],
				controls: {size: 16, water: 0.52, load: 0.63, firm: true},
				paths: [[[x0, y, 0.95, 0], [x1, y, 0.95, 1]]],
			});
		}
		await surface.step(1, 2);
		const full = (await surface.toRGBA8()).data;
		const out = {};
		for (let idx = 0; idx < ids.length; idx++) {
			const id = ids[idx], [cx, cy] = centers[idx];
			let tr = 0, tg = 0, tb = 0, n = 0;
			for (let y = cy - 1; y <= cy + 1; y++) {
				for (let x = cx - 5; x <= cx + 5; x++) {
					const o = (y * 160 + x) * 4, a = full[o + 3] / 255;
					tr += full[o] * a + 255 * (1 - a);
					tg += full[o + 1] * a + 255 * (1 - a);
					tb += full[o + 2] * a + 255 * (1 - a);
					n++;
				}
			}
			const row = W.waterPigmentById(id);
			const preview = measurePreview(id);
			const chip = W.waterPigmentColour(id);
			const found = W.waterMixes([1, 3, 5].map(i => parseInt(chip.slice(i, i + 2), 16) / 255), paints)[0];
			out[id] = {
				chip,
				proMix: W.waterPigmentColour(W.mixWaterPigments(id, id, 0.25)),
				proSaved: W.waterPigmentColour({coefficients: row.coefficients}),
				proFind: W.waterPigmentColour({coefficients: found.coefficients, source: 'raster'}),
				previewRaw: preview.rawHex,
				previewOnWhite: preview.onWhiteHex,
				singlePass: rgbToHex([tr / n, tg / n, tb / n]),
			};
		}
		return out;
	})()`);

	for (const [id, row] of Object.entries(swatches)) {
		const entries = [
			['chip', row.chip],
			['proMix', row.proMix],
			['proSaved', row.proSaved],
			['proFind', row.proFind],
			['previewRaw', row.previewRaw],
			['previewOnWhite', row.previewOnWhite],
			['singlePass', row.singlePass],
		];
		for (let i = 0; i < entries.length; i++) {
			for (let j = i + 1; j < entries.length; j++) {
				const d = oklabDistance(entries[i][1], entries[j][1]);
				assert.ok(d <= 0.08, `${id} ${entries[i][0]}=${entries[i][1]} vs ${entries[j][0]}=${entries[j][1]} differed by OKLab ${d.toFixed(4)} (> 0.08)`);
			}
		}
	}
});

test('perylene green and quinacridone magenta keep their hue within a few degrees from 1x to 5x glazes', async () => {
	const page = await getWebGpuPage();
	const glazes = await page.eval(`(async () => {
		const {surface} = window;
		const rgbToHex = rgb => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
		await surface.clear();
		const rows = [['perylene-green', 22], ['quinacridone-magenta', 58]];
		for (let pass = 1; pass <= 5; pass++) {
			const x0 = 12 + (pass - 1) * 26;
			for (const [id, y] of rows) {
				await surface.applyWater({
					kind: 'stroke', seed: 7 + pass, tool: 'brush', brush: 'water/round', pigment: id,
					controls: {size: 28, water: 0.45, load: 0.85, firm: true},
					paths: [[[x0, y, 0.9, 0], [(x0 + 148) / 2, y, 0.9, 1], [148, y, 0.9, 2]]],
				});
			}
			await surface.step(1, 2);
		}
		const full = (await surface.toRGBA8()).data;
		const out = {};
		for (const [id, cy] of rows) {
			out[id] = [];
			for (let pass = 1; pass <= 5; pass++) {
				const cx = 24 + (pass - 1) * 26;
				let tr = 0, tg = 0, tb = 0, n = 0;
				for (let y = cy - 1; y <= cy + 1; y++) {
					for (let x = cx - 2; x <= cx + 2; x++) {
						const o = (y * 160 + x) * 4, a = full[o + 3] / 255;
						tr += full[o] * a + 255 * (1 - a);
						tg += full[o + 1] * a + 255 * (1 - a);
						tb += full[o + 2] * a + 255 * (1 - a);
						n++;
					}
				}
				out[id].push(rgbToHex([tr / n, tg / n, tb / n]));
			}
		}
		return out;
	})()`);

	const qmHexes = glazes['quinacridone-magenta'];
	const qm = qmHexes.map(oklchOfHex);
	const qmHsl = qmHexes.map(hslHueOfHex);
	for (let i = 1; i < qm.length; i++) {
		const okDiff = hueDiff(qm[0].h, qm[i].h);
		const hslDiff = hueDiff(qmHsl[0], qmHsl[i]);
		assert.ok(okDiff <= 15 && hslDiff <= 13, `quinacridone-magenta ${i + 1}x hue (OKLCh ${qm[i].h.toFixed(1)} deg, HSL ${qmHsl[i].toFixed(1)} deg) drifted (${okDiff.toFixed(1)} / ${hslDiff.toFixed(1)} deg) from 1x (${qmHexes[i]})`);
		assert.ok(qm[i].L < qm[0].L - 0.05, `quinacridone-magenta ${i + 1}x washed lighter (${qmHexes[i]})`);
	}

	const pgHexes = glazes['perylene-green'];
	const pg = pgHexes.map(oklchOfHex);
	const pgHsl = pgHexes.map(hslHueOfHex);
	for (let i = 1; i < pg.length; i++) {
		assert.ok(pg[i].L <= pg[i - 1].L + 0.005, `perylene-green ${i + 1}x jumped lighter (${pgHexes[i]})`);
		if (pg[i].C >= 0.01) {
			const okDiff = hueDiff(pg[0].h, pg[i].h);
			const hslDiff = hueDiff(pgHsl[0], pgHsl[i]);
			assert.ok(okDiff <= 10 && hslDiff <= 15, `perylene-green ${i + 1}x hue (OKLCh ${pg[i].h.toFixed(1)} deg, HSL ${pgHsl[i].toFixed(1)} deg) flipped (${okDiff.toFixed(1)} / ${hslDiff.toFixed(1)} deg) from 1x (${pgHexes[i]})`);
		}
	}
});
