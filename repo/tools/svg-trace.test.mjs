// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as TraceMod from '../images/svg-trace.mjs';
import {ornamentPath} from '../draw/ornaments.mjs';
import * as DrawCore from '../draw/core.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {decodeJpegPixels} from '../images/jxl/jpeg-scaled-decode.mjs';
import {ASSET_PIXELS} from '../images/limits.mjs';
import {ssimulacra2, linearFromRGBA} from '../images/jxl/ssimulacra2.mjs';
import {chromePath} from './witness.mjs';

const {traceRgbaToSvg, svgTraceWorkerSource} = TraceMod;
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = text => createHash('sha256').update(text).digest('hex');

function makePencilSketchFixture(w = 320, h = 240) {
	const rgba = new Uint8Array(w * h * 4);
	let seed = 424242;
	const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
	const paper = new Float32Array(w * h);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const vx = (x - w * 0.48) / (w * 0.7), vy = (y - h * 0.46) / (h * 0.7);
			const vig = 1 - 0.07 * (vx * vx + vy * vy);
			const grain = (rnd() - 0.5) * 0.010 + 0.005 * Math.sin(x * 0.37) * Math.cos(y * 0.29);
			paper[y * w + x] = Math.max(0.78, Math.min(0.98, 0.94 * vig + grain));
		}
	}
	const graphite = new Float32Array(w * h);
	const addStroke = (x0, y0, x1, y1, rad, strength) => {
		const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
		for (let i = 0; i <= steps; i++) {
			const t = i / (steps || 1);
			const cx = x0 + (x1 - x0) * t + 0.35 * Math.sin(t * 17), cy = y0 + (y1 - y0) * t + 0.35 * Math.cos(t * 13);
			const rCeil = Math.ceil(rad + 1.5);
			for (let dy = -rCeil; dy <= rCeil; dy++) {
				const py = Math.round(cy) + dy; if (py < 0 || py >= h) continue;
				for (let dx = -rCeil; dx <= rCeil; dx++) {
					const px = Math.round(cx) + dx; if (px < 0 || px >= w) continue;
					const d = Math.hypot(px - cx, py - cy);
					if (d < rad + 1) {
						const fall = Math.max(0, 1 - (d / (rad + 0.8)) ** 1.7);
						const g = strength * fall * (0.92 + 0.14 * rnd());
						const idx = py * w + px;
						graphite[idx] = 1 - (1 - graphite[idx]) * (1 - Math.min(0.95, g));
					}
				}
			}
		}
	};
	const cx = w * 0.47, cy = h * 0.54, R = Math.min(w, h) * 0.25;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
			if (d < R) {
				const nx = dx / R, ny = dy / R, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
				const light = Math.max(0, -0.55 * nx - 0.60 * ny + 0.58 * nz);
				graphite[y * w + x] = Math.max(graphite[y * w + x], 0.52 * (1 - light) ** 1.6 * (0.94 + 0.12 * rnd()));
			}
			const sd = Math.hypot((x - (cx + R * 0.85)) / (R * 1.1), (y - (cy + R * 0.9)) / (R * 0.26));
			if (sd < 1 && d >= R * 0.92) {
				graphite[y * w + x] = Math.max(graphite[y * w + x], 0.38 * (1 - sd * sd) * (0.94 + 0.12 * rnd()));
			}
		}
	}
	for (let i = 0; i < 64; i++) {
		const a0 = (i / 64) * Math.PI * 2, a1 = ((i + 1) / 64) * Math.PI * 2;
		addStroke(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R, cx + Math.cos(a1) * R, cy + Math.sin(a1) * R, 1.25, 0.8);
	}
	for (let k = -8; k <= 9; k++) {
		const xA = cx + 6 + k * 4.2, yA = cy - R * 0.5 + k * 1.6;
		const xB = cx + R * 0.7 + k * 2.4, yB = cy + R * 0.72 + k * 1.1;
		if (Math.hypot((xA + xB) * 0.5 - cx, (yA + yB) * 0.5 - cy) < R * 0.95) addStroke(xA, yA, xB, yB, 0.85, 0.36);
	}
	addStroke(cx - 3, cy - R + 4, cx + 6, cy - R - 22, 1.5, 0.85);
	addStroke(cx + 3, cy - R - 12, cx + 42, cy - R - 28, 1.1, 0.76);
	addStroke(cx + 42, cy - R - 28, cx + 22, cy - R - 3, 1.1, 0.74);
	addStroke(cx + 22, cy - R - 3, cx + 3, cy - R - 12, 1.0, 0.72);
	for (let i = 0; i < w * h; i++) {
		const val = Math.max(0.04, paper[i] * (1 - 0.90 * graphite[i]));
		rgba[i * 4] = Math.min(255, Math.round(val * 255 + 3));
		rgba[i * 4 + 1] = Math.min(255, Math.round(val * 254 + 1));
		rgba[i * 4 + 2] = Math.max(0, Math.round(val * 250 - 3));
		rgba[i * 4 + 3] = 255;
	}
	return {width: w, height: h, data: rgba};
}

async function decodePngBytes(bytes) {
	const codec = createPaintPNGCodec();
	const quick = await codec.decode('data:image/png;base64,' + Buffer.from(bytes).toString('base64')).catch(() => null);
	if (quick) return quick;
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const width = v.getUint32(16), height = v.getUint32(20), colorType = bytes[25];
	const channels = {0: 1, 2: 3, 4: 2, 6: 4}[colorType];
	const idats = [];
	for (let at = 8; at + 12 <= bytes.length;) {
		const len = v.getUint32(at), tag = v.getUint32(at + 4);
		if (tag === 0x49444154) idats.push(bytes.subarray(at + 8, at + 8 + len));
		else if (tag === 0x49454e44) break;
		at += len + 12;
	}
	const raw = new Uint8Array(await new Response(new Blob(idats).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
	const stride = width * channels, recon = new Uint8Array(stride * height);
	const paeth = (a, b, c) => {
		const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
		return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
	};
	for (let y = 0; y < height; y++) {
		const f = raw[y * (stride + 1)], srcOff = y * (stride + 1) + 1, dstOff = y * stride, prevOff = (y - 1) * stride;
		for (let x = 0; x < stride; x++) {
			const val = raw[srcOff + x];
			const a = x >= channels ? recon[dstOff + x - channels] : 0;
			const b = y > 0 ? recon[prevOff + x] : 0;
			const c = y > 0 && x >= channels ? recon[prevOff + x - channels] : 0;
			recon[dstOff + x] = (val + (f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : paeth(a, b, c))) & 255;
		}
	}
	if (colorType === 6) return {width, height, data: recon};
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0; i < width * height; i++) {
		const q = i * 4;
		if (colorType === 2) {
			rgba[q] = recon[i * 3]; rgba[q + 1] = recon[i * 3 + 1]; rgba[q + 2] = recon[i * 3 + 2]; rgba[q + 3] = 255;
		} else {
			rgba[q] = rgba[q + 1] = rgba[q + 2] = recon[i]; rgba[q + 3] = 255;
		}
	}
	return {width, height, data: rgba};
}

async function withCdpRenderer(fn) {
	const profile = mkdtempSync(join(tmpdir(), 'rapier-trace-test-'));
	const proc = spawn(chromePath(), [
		'--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
		'--hide-scrollbars', '--disable-field-trial-config', '--remote-debugging-port=0',
		'--user-data-dir=' + profile, 'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe']});
	let pageWs = null;
	try {
		const wsUrl = await new Promise((ok, no) => {
			let err = '';
			const t = setTimeout(() => no(new Error('Chromium DevTools timeout')), 20000);
			proc.stderr.on('data', d => {
				err += d;
				const m = err.match(/DevTools listening on (ws:\S+)/);
				if (m) { clearTimeout(t); ok(m[1]); }
			});
			proc.on('exit', code => { clearTimeout(t); no(new Error('Chromium exited ' + code)); });
		});
		const httpUrl = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
		const targets = await (await fetch(httpUrl + '/json/list')).json();
		pageWs = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
		await new Promise((ok, no) => { pageWs.onopen = ok; pageWs.onerror = no; });
		let seq = 0;
		const pending = new Map();
		pageWs.onmessage = e => {
			const m = JSON.parse(e.data);
			if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); }
		};
		const send = (method, params = {}) => new Promise((ok, no) => {
			const id = ++seq;
			pending.set(id, m => m.error ? no(new Error(m.error.message)) : ok(m.result));
			pageWs.send(JSON.stringify({id, method, params}));
		});
		await send('Page.enable');
		await send('Runtime.enable');
		const {frameTree} = await send('Page.getFrameTree');
		const frameId = frameTree.frame.id;
		const renderSvg = async (svg, width, height, background = '#ffffff') => {
			await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: false});
			const html = `<!doctype html><html><style>html,body{margin:0;padding:0;background:${background}}svg{display:block;width:${width}px;height:${height}px}</style><body>${svg}</body></html>`;
			await send('Page.setDocumentContent', {frameId, html});
			await send('Runtime.evaluate', {expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true});
			const shot = await send('Page.captureScreenshot', {format: 'png', clip: {x: 0, y: 0, width, height, scale: 1}});
			return decodePngBytes(new Uint8Array(Buffer.from(shot.data, 'base64')));
		};
		return await fn(renderSvg);
	} finally {
		try { pageWs?.close(); } catch (_) {}
		if (proc.exitCode === null) {
			await new Promise(resolve => {
				proc.once('exit', resolve);
				try { proc.kill('SIGKILL'); } catch (_) { resolve(); }
			});
		}
		try { rmSync(profile, {recursive: true, force: true, maxRetries: 30, retryDelay: 200}); } catch (_) {}
	}
}

test('traceRgbaToSvg recognizes solid primitives, keeps alpha transparency, and emits valid Draw shapes', () => {
	const w = 96, h = 96, rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			const d = Math.hypot(x + 0.5 - 48, y + 0.5 - 48);
			if (d <= 12) {
				rgba[o] = 255; rgba[o + 1] = 183; rgba[o + 2] = 3; rgba[o + 3] = 255;
			} else if (d <= 28) {
				rgba[o] = 18; rgba[o + 1] = 165; rgba[o + 2] = 148; rgba[o + 3] = 255;
			}
		}
	}
	const res = traceRgbaToSvg(rgba, w, h, {colors: 'auto', detail: 'high'});
	assert.ok(res.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
	assert.ok(res.svg.includes('data-rapier-traced="1"'));
	assert.ok(res.svg.includes('<circle '), 'concentric disks trace as native <circle> primitives');
	assert.ok(!res.svg.includes('width="96" height="96" fill='), 'transparent exterior is left unpainted');
	assert.ok(res.shapes.length >= 2);

	const recipe = {
		version: 1,
		canvas: {w, h},
		strokes: [],
		shapes: res.shapes.map((s, idx) => ({id: 's' + (idx + 1), ...s})),
	};
	for (const shape of recipe.shapes) {
		if (shape.recognized === 'ornament') {
			assert.equal(ornamentPath(shape.ornament.d, 1000000), true, 'ornament path conforms to draw/ornaments.mjs grammar');
		}
	}
	const builtSvg = DrawCore._rapierDrawBuildSVG(recipe);
	const restored = DrawCore._rapierDrawReadRecipeFromSVGText(builtSvg);
	assert.ok(restored, 'Draw core admits and round-trips every traced shape');
	assert.equal(restored.shapes.length, recipe.shapes.length);
});

test('traceRgbaToSvg reconstructs smooth linear gradients without banding and handles monochrome ink', () => {
	const w = 80, h = 60, gradRgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		const t = y / (h - 1);
		const r = Math.round(29 * (1 - t) + 248 * t);
		const g = Math.round(43 * (1 - t) + 177 * t);
		const b = Math.round(100 * (1 - t) + 149 * t);
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			gradRgba[o] = r; gradRgba[o + 1] = g; gradRgba[o + 2] = b; gradRgba[o + 3] = 255;
		}
	}
	const gradRes = traceRgbaToSvg(gradRgba, w, h, {colors: 'auto', detail: 'high'});
	assert.ok(gradRes.svg.includes('<linearGradient '), 'smooth sky ramp reconstructs as <linearGradient>');
	assert.equal(gradRes.stats.gradients >= 1, true);

	const inkRgba = new Uint8Array(w * h * 4).fill(255);
	for (let y = 8; y < h - 8; y++) {
		for (let x = 8; x < w - 8; x++) {
			if (Math.abs((x - 10) - (y - 8)) <= 2.2) {
				const o = (y * w + x) * 4;
				inkRgba[o] = 20; inkRgba[o + 1] = 20; inkRgba[o + 2] = 20;
			}
		}
	}
	const inkRes = traceRgbaToSvg(inkRgba, w, h, {colors: 2, detail: 'medium'});
	assert.equal(inkRes.stats.mode, 'ink');
	assert.ok(inkRes.svg.includes('<path '));
});

test('svgTraceWorkerSource seals network globals and traces asynchronously via message passing', () => {
	const messages = [];
	const selfObj = {
		fetch: () => { throw new Error('network must not remain callable'); },
		XMLHttpRequest: function XMLHttpRequest() {},
		WebSocket: function WebSocket() {},
		EventSource: function EventSource() {},
		postMessage(msg) { messages.push(msg); },
	};
	selfObj.self = selfObj;
	const ctx = vm.createContext(selfObj);
	vm.runInContext(svgTraceWorkerSource(), ctx);

	assert.equal(selfObj.fetch, undefined);
	assert.equal(selfObj.XMLHttpRequest, undefined);
	assert.equal(selfObj.WebSocket, undefined);
	assert.equal(selfObj.EventSource, undefined);

	const rgba = new Uint8Array(24 * 24 * 4).fill(255);
	for (let y = 6; y < 18; y++) {
		for (let x = 6; x < 18; x++) {
			const o = (y * 24 + x) * 4;
			rgba[o] = 220; rgba[o + 1] = 40; rgba[o + 2] = 50;
		}
	}
	selfObj.onmessage({data: {id: 7, rgba, width: 24, height: 24, options: {colors: 4, detail: 'high'}}});
	const done = messages.find(m => m.ok === true);
	assert.ok(done, 'worker posted completed SVG trace');
	assert.equal(done.id, 7);
	assert.ok(done.svg.includes('<svg '));
	assert.ok(messages.some(m => typeof m.progress === 'number'), 'worker reported progress');
});

test('trace modes: auto reads the picture, small is smaller than full, and no mode keeps detail alone', () => {
	const w = 128, h = 128, make = paint => { const rgba = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = paint(x, y), o = (y * w + x) * 4; rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = 255; } return rgba; };
	let seed = 7; const noise = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
	const logo = make((x, y) => Math.hypot(x - 64, y - 64) < 40 ? [200, 40, 60] : x < 64 ? [250, 240, 200] : [30, 90, 160]);
	const lines = make((x, y) => (x % 8 === 0 || y % 8 === 0) ? [10, 10, 10] : [255, 255, 255]);
	const photo = make((x, y) => { const n = (noise() - 0.5) * 36, base = 90 + x * 0.6 + y * 0.4; return [base + n, base * 0.8 + n, 120 - x * 0.3 + n]; });
	const kind = rgba => traceRgbaToSvg(rgba, w, h, {mode: 'auto'}).stats.kind;
	assert.equal(kind(logo), 'logo');
	assert.equal(kind(lines), 'text');
	assert.equal(kind(photo), 'photo');
	for (const rgba of [logo, photo]) {
		const full = traceRgbaToSvg(rgba, w, h, {mode: 'auto'}), small = traceRgbaToSvg(rgba, w, h, {mode: 'auto', size: 'small'});
		assert.equal(small.stats.size, 'small');
		assert.ok(small.svg.length < full.svg.length, 'small makes fewer bytes than full');
	}
	assert.equal(traceRgbaToSvg(logo, w, h, {mode: 'logo'}).stats.kind, 'logo');
	const legacy = traceRgbaToSvg(logo, w, h, {colors: 'auto', detail: 'high'});
	assert.equal(legacy.stats.kind, undefined, 'without a mode the tracer writes what it always wrote');
	assert.equal(traceRgbaToSvg(logo, w, h, {detail: 'high'}).svg, legacy.svg);
});

test('full modes and detail:high remain byte-identical to base across every fixture, and each mode stays in its byte range', async () => {
	assert.ok(Array.isArray(TraceMod.TRACE_MODES), 'TRACE_MODES is exported');
	for (const expected of ['high', 'medium', 'low', 'auto', 'auto:small', 'photo', 'photo:small', 'logo', 'logo:small', 'text', 'text:small', 'ink', 'ink:small', 'sketch', 'sketch:small']) {
		assert.ok(TraceMod.TRACE_MODES.includes(expected), `TRACE_MODES includes ${expected}`);
	}

	const flower = await decodeJpegPixels(new Uint8Array(readFileSync(join(REPO, 'tools/witnesses/fixtures/w7-flower.jpg'))), {maxPixels: ASSET_PIXELS, scale: 8});
	const photo = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/refracted-light/corpus/photograph.png'))));
	const vector = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/refracted-light/corpus/vector.png'))));
	const scan = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/jxl-screenshots/corpus/scan-paper-noise.png'))));

	const PINS = {
		flower: {
			fixture: flower,
			high: [1334256, 'a6edcd556e5803573976874c7dced7ba82b5d068c9bb716018da489b662e153a'],
			photo: [461761, '1dfeb17e7b7022efa78247203166f1d3a4120a4fe899e17d20df1bb2121c83a7'],
			logo: [534857, '818b7741daa9bd35c2ee1a644260d6127007b0165f4fabd829f939e5710b29c7'],
			text: [534857, '818b7741daa9bd35c2ee1a644260d6127007b0165f4fabd829f939e5710b29c7'],
		},
		photo: {
			fixture: photo,
			high: [423165, 'b8ccc0c63a81e6826601b31e94090e05587caa06b0744bbb1ae34360b262a447'],
			photo: [157300, '0cfe57b0e5c822209d65ecb54a500e8b0fa244e3cbbbe09a6139d1d2d66b8f18'],
			logo: [204796, 'd7a9c582a20b58d9d9e41ee7c138c5ddf82c3564fc7f773bcf84936562a9cea5'],
			text: [204796, 'd7a9c582a20b58d9d9e41ee7c138c5ddf82c3564fc7f773bcf84936562a9cea5'],
		},
		vector: {
			fixture: vector,
			high: [28479, '259798a33c7f8e03cd1d50edc23cd57f7fb200ea9dd4bd711f8e2babc26f8fa0'],
			photo: [15856, '534e2127aabcc9978817665b5f6e2820e61353496391430c4570f461bda35dab'],
			logo: [27891, '020442727a6683d7a48842bc2f59cc7070f19b9553fd7fcce44645800c0f3574'],
			text: [27891, '020442727a6683d7a48842bc2f59cc7070f19b9553fd7fcce44645800c0f3574'],
		},
		scan: {
			fixture: scan,
			high: [486345, 'a165e5a940c4bfe2bbe65d17c8173a23da0936f36976b598b2054558f5258232'],
			photo: [224873, '55934b455e1561d62722a96a81772f1faaa91658d26dd589fb89acfe809aa938'],
			logo: [486345, 'a165e5a940c4bfe2bbe65d17c8173a23da0936f36976b598b2054558f5258232'],
			text: [486345, 'a165e5a940c4bfe2bbe65d17c8173a23da0936f36976b598b2054558f5258232'],
		},
	};

	for (const [name, row] of Object.entries(PINS)) {
		const f = row.fixture;
		for (const [modeName, entry] of Object.entries(row)) {
			if (modeName === 'fixture') continue;
			const [expectedBytes, expectedSha] = entry;
			const opts = modeName === 'high' ? {colors: 'auto', detail: 'high'} : {colors: 'auto', mode: modeName, size: 'full'};
			const {svg} = traceRgbaToSvg(f.data, f.width, f.height, opts);
			assert.equal(Buffer.byteLength(svg), expectedBytes, `${name} ${modeName} full byte count is unchanged`);
			assert.equal(sha256(svg), expectedSha, `${name} ${modeName} full SVG is byte-identical to base`);
		}
	}

	const flowerSmall = Buffer.byteLength(traceRgbaToSvg(flower.data, flower.width, flower.height, {colors: 'auto', mode: 'photo', size: 'small'}).svg);
	assert.ok(flowerSmall >= 60000 && flowerSmall <= Math.floor(PINS.flower.photo[0] * 0.5),
		`flower photo:small (${flowerSmall} B) is at least 50% smaller than photo:full (${PINS.flower.photo[0]} B)`);

	const photoSmall = Buffer.byteLength(traceRgbaToSvg(photo.data, photo.width, photo.height, {colors: 'auto', mode: 'photo', size: 'small'}).svg);
	assert.ok(photoSmall >= 15000 && photoSmall <= Math.floor(PINS.photo.photo[0] * 0.5),
		`photograph photo:small (${photoSmall} B) is at least 50% smaller than photo:full (${PINS.photo.photo[0]} B)`);

	const vecLogoSmall = Buffer.byteLength(traceRgbaToSvg(vector.data, vector.width, vector.height, {colors: 'auto', mode: 'logo', size: 'small'}).svg);
	assert.ok(vecLogoSmall >= 2500 && vecLogoSmall <= 16000, `vector logo:small (${vecLogoSmall} B) within stated range`);

	const vecTextSmall = Buffer.byteLength(traceRgbaToSvg(vector.data, vector.width, vector.height, {colors: 'auto', mode: 'text', size: 'small'}).svg);
	assert.ok(vecTextSmall >= 3000 && vecTextSmall <= 21000, `vector text:small (${vecTextSmall} B) within stated range`);
});

test('small modes leave zero cracks (no background pixel showing through between shapes) on flower.jpg and photo fixture at 1x and 3x', {timeout: 180000}, async () => {
	const flower = await decodeJpegPixels(new Uint8Array(readFileSync(join(REPO, 'tools/witnesses/fixtures/w7-flower.jpg'))), {maxPixels: ASSET_PIXELS, scale: 8});
	const photo = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/refracted-light/corpus/photograph.png'))));

	await withCdpRenderer(async renderSvg => {
		for (const [label, pic] of [['flower.jpg', flower], ['photograph.png', photo]]) {
			const res = traceRgbaToSvg(pic.data, pic.width, pic.height, {colors: 'auto', mode: 'auto', size: 'small'});
			assert.equal(res.stats.kind, 'photo', `${label} auto picks photo`);
			assert.equal(/\bstroke=/.test(res.svg), false, `${label} small SVG uses no stroke trick`);

			const strippedSvg = res.svg.replace(new RegExp(`<rect x="0" y="0" width="${pic.width}" height="${pic.height}"[^>]*/>`), '');

			for (const scale of [1, 3]) {
				const rw = pic.width * scale, rh = pic.height * scale;
				for (const [variant, svgText] of [['traced', res.svg], ['shapes-only', strippedSvg]]) {
					const onWhite = await renderSvg(svgText, rw, rh, '#ffffff');
					const onMagenta = await renderSvg(svgText, rw, rh, '#ff00ff');
					let bleedPixels = 0, maxDiff = 0;
					for (let i = 0, n = rw * rh * 4; i < n; i += 4) {
						const d = Math.max(
							Math.abs(onWhite.data[i] - onMagenta.data[i]),
							Math.abs(onWhite.data[i + 1] - onMagenta.data[i + 1]),
							Math.abs(onWhite.data[i + 2] - onMagenta.data[i + 2]),
						);
						if (d > maxDiff) maxDiff = d;
						if (d > (variant === 'traced' ? 0 : 12)) bleedPixels++;
					}
					assert.equal(bleedPixels, 0, `${label} (${variant}) at ${scale}x has 0 crack/background-bleed pixels (got ${bleedPixels}, maxDiff=${maxDiff})`);
				}
			}
		}
	});
});

test('ink and sketch modes trace scans and pencil sketches cleanly when chosen by name', {timeout: 120000}, async () => {
	const sketch = makePencilSketchFixture(320, 240);
	const scan = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/jxl-screenshots/corpus/scan-paper-noise.png'))));
	const flower = await decodeJpegPixels(new Uint8Array(readFileSync(join(REPO, 'tools/witnesses/fixtures/w7-flower.jpg'))), {maxPixels: ASSET_PIXELS, scale: 8});

	const sketchAuto = traceRgbaToSvg(sketch.data, sketch.width, sketch.height, {colors: 'auto', mode: 'sketch'});
	assert.equal(sketchAuto.stats.kind, 'sketch');
	assert.equal(sketchAuto.stats.mode, 'sketch', 'sketch runs multi-tone line-art pipeline');
	assert.ok(sketchAuto.stats.colors >= 4 && sketchAuto.stats.shapes >= 4, 'sketch emits paper + multi-tone stroke/shading layers');
	const sketchBytes = Buffer.byteLength(sketchAuto.svg);
	assert.ok(sketchBytes >= 3000 && sketchBytes <= 85000, `sketch bytes (${sketchBytes} B) within range`);

	const sketchSmall = traceRgbaToSvg(sketch.data, sketch.width, sketch.height, {colors: 'auto', mode: 'sketch', size: 'small'});
	assert.equal(sketchSmall.stats.kind, 'sketch');
	assert.equal(sketchSmall.stats.size, 'small');
	assert.ok(Buffer.byteLength(sketchSmall.svg) < sketchBytes, 'sketch:small makes fewer bytes than sketch:full');

	const scanAuto = traceRgbaToSvg(scan.data, scan.width, scan.height, {colors: 'auto', mode: 'ink'});
	assert.equal(scanAuto.stats.kind, 'ink');
	assert.equal(scanAuto.stats.mode, 'ink', 'ink runs 2-color automatic B&W pipeline');
	assert.equal(scanAuto.stats.colors, 2, 'ink emits paper + single dark ink tone');
	const scanInkBytes = Buffer.byteLength(scanAuto.svg);
	assert.ok(scanInkBytes >= 15000 && scanInkBytes <= 175000, `scan ink bytes (${scanInkBytes} B) strip scanner paper noise`);
	const scanInkSmall = traceRgbaToSvg(scan.data, scan.width, scan.height, {colors: 'auto', mode: 'ink', size: 'small'});
	assert.ok(Buffer.byteLength(scanInkSmall.svg) < scanInkBytes, 'ink:small makes fewer bytes than ink:full');

	const flowerInk = traceRgbaToSvg(flower.data, flower.width, flower.height, {colors: 'auto', mode: 'ink'});
	assert.equal(flowerInk.stats.kind, 'ink');
	assert.equal(flowerInk.stats.mode, 'ink');
	assert.equal(flowerInk.stats.colors, 2);
	const flowerSketch = traceRgbaToSvg(flower.data, flower.width, flower.height, {colors: 'auto', mode: 'sketch'});
	assert.equal(flowerSketch.stats.kind, 'sketch');
	assert.equal(flowerSketch.stats.mode, 'sketch');
	assert.ok(flowerSketch.stats.colors >= 3);

	await withCdpRenderer(async renderSvg => {
		const rendered = await renderSvg(sketchAuto.svg, sketch.width, sketch.height, '#ffffff');
		const s2 = ssimulacra2(
			linearFromRGBA(sketch.data, sketch.width * sketch.height),
			linearFromRGBA(rendered.data, rendered.width * rendered.height),
			sketch.width, sketch.height, {arithmetic: 'libjxl'},
		).score;
		assert.ok(s2 >= 20, `traced pencil sketch preserves shading and strokes (SSIMULACRA 2 = ${s2.toFixed(2)} >= 20)`);
	});
});

test('auto never traces a reference line drawing worse than text mode does (TRACER-MODES review, 11 Dec)', {timeout: 120000}, async () => {
	const drawing = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/fixtures/tracer/line-drawing.png'))));
	const auto = traceRgbaToSvg(drawing.data, drawing.width, drawing.height, {colors: 'auto', mode: 'auto'});
	const text = traceRgbaToSvg(drawing.data, drawing.width, drawing.height, {colors: 'auto', mode: 'text'});
	await withCdpRenderer(async renderSvg => {
		const score = async svg => {
			const rendered = await renderSvg(svg, drawing.width, drawing.height, '#ffffff');
			return ssimulacra2(linearFromRGBA(drawing.data, drawing.width * drawing.height),
				linearFromRGBA(rendered.data, rendered.width * rendered.height), drawing.width, drawing.height, {arithmetic: 'libjxl'}).score;
		};
		const [autoScore, textScore] = [await score(auto.svg), await score(text.svg)];
		assert.ok(autoScore >= textScore - 1, `auto (${auto.stats.kind}) scores ${autoScore.toFixed(2)}, text mode ${textScore.toFixed(2)}`);
	});
});

test('a small mode keeps the shaded paper its full mode draws (TRACER-MODES review, 11 Dec)', () => {
	const sketch = makePencilSketchFixture(320, 240);
	const full = traceRgbaToSvg(sketch.data, sketch.width, sketch.height, {colors: 'auto', mode: 'text'});
	const small = traceRgbaToSvg(sketch.data, sketch.width, sketch.height, {colors: 'auto', mode: 'text', size: 'small'});
	assert.ok(full.svg.includes('<radialGradient'), 'text mode draws the shaded paper');
	assert.ok(small.svg.includes('<radialGradient'), 'text:small draws the shaded paper too');
});

test('text:small traces the reference line drawing as well as before the return (TRACER-MODES review, 11 Dec)', {timeout: 120000}, async () => {
	const drawing = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/fixtures/tracer/line-drawing.png'))));
	const small = traceRgbaToSvg(drawing.data, drawing.width, drawing.height, {colors: 'auto', mode: 'text', size: 'small'});
	const bytes = Buffer.byteLength(small.svg);
	await withCdpRenderer(async renderSvg => {
		const rendered = await renderSvg(small.svg, drawing.width, drawing.height, '#ffffff');
		const score = ssimulacra2(linearFromRGBA(drawing.data, drawing.width * drawing.height),
			linearFromRGBA(rendered.data, rendered.width * rendered.height), drawing.width, drawing.height, {arithmetic: 'libjxl'}).score;
		assert.ok(score >= 56 && bytes <= 14500, `text:small reads ${bytes} B at ${score.toFixed(2)} (before the return: 14,180 B at 56.51)`);
	});
});

test('logo:small traces the reference flat gradients better per byte than before the return (TRACER-MODES review, 11 Dec)', {timeout: 120000}, async () => {
	const art = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/fixtures/tracer/flat-gradients.png'))));
	const small = traceRgbaToSvg(art.data, art.width, art.height, {colors: 'auto', mode: 'logo', size: 'small'});
	const bytes = Buffer.byteLength(small.svg), line = 43.04 + (45.19 - 43.04) / (19309 - 9741) * (bytes - 9741);
	await withCdpRenderer(async renderSvg => {
		const rendered = await renderSvg(small.svg, art.width, art.height, '#ffffff');
		const score = ssimulacra2(linearFromRGBA(art.data, art.width * art.height),
			linearFromRGBA(rendered.data, rendered.width * rendered.height), art.width, art.height, {arithmetic: 'libjxl'}).score;
		assert.ok(bytes <= 9741 && score >= line, `logo:small reads ${bytes} B at ${score.toFixed(2)}, the line there is ${line.toFixed(2)}`);
	});
});

test('auto takes sketch only where it beats text mode, and never ink (TRACER-MODES review, 11 Dec)', async () => {
	const sketch = makePencilSketchFixture(320, 240);
	const scan = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/probes/jxl-screenshots/corpus/scan-paper-noise.png'))));
	const drawing = await decodePngBytes(new Uint8Array(readFileSync(join(REPO, 'tools/fixtures/tracer/line-drawing.png'))));
	const kind = (pic, size) => traceRgbaToSvg(pic.data, pic.width, pic.height, {colors: 'auto', mode: 'auto', size}).stats.kind;
	assert.equal(kind(sketch, 'small'), 'sketch');
	assert.equal(kind(sketch), 'sketch');
	assert.equal(kind(scan), 'text');
	assert.equal(kind(scan, 'small'), 'text');
	assert.equal(kind(drawing, 'small'), 'text');
});

test('line-art mode emits centerline strokes that admit cleanly into Draw core as cut ink shapes', () => {
	const w = 96, h = 96, rgba = new Uint8Array(w * h * 4).fill(250);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const o = (y * w + x) * 4;
			rgba[o + 3] = 255;
			const ringDist = Math.abs(Math.hypot(x - 48, y - 48) - 26);
			if (ringDist <= 1.8) {
				rgba[o] = 24; rgba[o + 1] = 24; rgba[o + 2] = 24;
			}
		}
	}
	const res = traceRgbaToSvg(rgba, w, h, {mode: 'line-art', detail: 'high'});
	assert.equal(res.stats.mode, 'line-art');
	assert.ok(res.shapes.length >= 1);
	const strokes = [];
	const shapes = res.shapes.map((s, idx) => {
		const strokeIdx = strokes.length;
		strokes.push({pts: s.pts});
		return {id: 's' + (idx + 1), recognized: 'ink', stroke: strokeIdx, ink: s.ink, cut: true, cutWidth: s.cutWidth};
	});
	const admitted = DrawCore._rapierDrawAdmitRecipe({version: DrawCore.RAPIER_DRAW_VERSION, canvas: {w, h}, strokes, shapes}, true);
	assert.ok(admitted && admitted.shapes.length === shapes.length, 'Draw core admits traced centerline ink strokes');
});
