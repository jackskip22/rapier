import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch, openPage} from '../tools/witness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

function startStaticServer() {
	const mimes = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json'};
	const server = http.createServer((req, res) => {
		const u = new URL(req.url, 'http://127.0.0.2');
		if (u.pathname === '/water-trim-test.html') {
			res.writeHead(200, {'Content-Type': 'text/html'});
			res.end('<!doctype html><meta charset="utf-8">');
			return;
		}
		const fp = path.join(repoRoot, u.pathname);
		if (!fp.startsWith(repoRoot) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
			res.writeHead(404);
			res.end();
			return;
		}
		res.writeHead(200, {'Content-Type': mimes[path.extname(fp)] || 'application/octet-stream'});
		res.end(fs.readFileSync(fp));
	});
	return new Promise(resolve => server.listen(0, '127.0.0.2', () => resolve(server)));
}

test('A small stroke beside a large dried area trims only the changed region', async () => {
	if (!process.env.RAPIER_CHROME && fs.existsSync('/usr/lib/chromium/chromium')) {
		process.env.RAPIER_CHROME = '/usr/lib/chromium/chromium';
		process.env.RAPIER_WITNESS_ANY_BROWSER = '1';
	}
	process.env.RAPIER_WITNESS_WEBGPU = '1';

	const server = await startStaticServer();
	const port = server.address().port;
	const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'water-trim-'));
	const browser = await launch(profile);
	let page;
	try {
		page = await openPage(browser, `http://127.0.0.2:${port}/water-trim-test.html`, null);
		const metrics = await page.eval(`(async () => {
			const W = await import('/repo/draw/water.mjs');
			const bpp = {r16float: 2, rg16float: 4, rg32float: 8, rgba16float: 8, rgba8unorm: 4, r8unorm: 1};
			const surface = new W.WaterSurface(960, 640, {pixelScale: 1, paper: 'cold-press'});
			await surface.ready;
			const gpu = surface.gpu;
			gpu.params.dry = 1;

			try {
				const driedW = 680, driedH = 580;
				const driedRgba = new Uint8ClampedArray(driedW * driedH * 4);
				for (let i = 0; i < driedRgba.length; i += 4) {
					driedRgba[i] = 28;
					driedRgba[i + 1] = 88;
					driedRgba[i + 2] = 178;
					driedRgba[i + 3] = 220;
				}
				await surface.fromRGBA8(driedRgba, driedW, driedH, 20, 30);

				const formatByTexture = new Map();
				for (const t of gpu.targets) formatByTexture.set(t.texture, t.format);

				let inTrim = '';
				let maskBufferBytes = 0;
				let maskCpuBytes = 0;
				let maskCalls = 0;
				let trimTextureBytes = 0;
				let sleepTextureBytes = 0;

				const origCreateEncoder = gpu.device.createCommandEncoder.bind(gpu.device);
				gpu.device.createCommandEncoder = function(...args) {
					const enc = origCreateEncoder(...args);
					const origTexToBuf = enc.copyTextureToBuffer.bind(enc);
					enc.copyTextureToBuffer = function(src, dst, size) {
						if (inTrim === 'start' && src.texture === gpu.mask.texture) {
							const w = Array.isArray(size) ? size[0] : (size.width ?? 1);
							const h = Array.isArray(size) ? size[1] : (size.height ?? 1);
							maskBufferBytes += (dst.bytesPerRow ?? 0) * h;
							maskCpuBytes += w * 4 * h;
							maskCalls++;
						}
						return origTexToBuf(src, dst, size);
					};
					const origTexToTex = enc.copyTextureToTexture.bind(enc);
					enc.copyTextureToTexture = function(src, dst, size) {
						if (inTrim === 'trim' || inTrim === 'sleep') {
							const w = Array.isArray(size) ? size[0] : size.width;
							const h = Array.isArray(size) ? size[1] : size.height;
							const fmt = formatByTexture.get(src.texture) || src.texture.format;
							const bytes = w * h * (bpp[fmt] || 4);
							if (inTrim === 'trim') trimTextureBytes += bytes;
							else sleepTextureBytes += bytes;
						}
						return origTexToTex(src, dst, size);
					};
					return enc;
				};

				const origTrimStart = gpu._trimStart.bind(gpu);
				gpu._trimStart = function(...args) {
					const prev = inTrim;
					inTrim = 'start';
					try { return origTrimStart(...args); }
					finally { inTrim = prev; }
				};
				let exactChangedPixels = 0;
				const area = r => r ? (r[2] - r[0]) * (r[3] - r[1]) : 0;
				const origTrim = gpu._trim.bind(gpu);
				gpu._trim = function(...args) {
					const prev = inTrim, before = gpu.active ? gpu.active.slice() : null;
					inTrim = 'trim';
					try {
						const out = origTrim(...args);
						if (before && gpu.active && !gpu.active.every((v, i) => v === before[i])) {
							exactChangedPixels += area(before) - area(gpu.active);
						}
						return out;
					} finally { inTrim = prev; }
				};
				const origSleep = gpu.sleep.bind(gpu);
				gpu.sleep = function(...args) {
					const prev = inTrim, before = gpu.active ? gpu.active.slice() : null;
					inTrim = 'sleep';
					try {
						if (before) exactChangedPixels += area(before);
						return origSleep(...args);
					} finally { inTrim = prev; }
				};

				const t0 = performance.now();
				const scarlet = W.waterPigmentById('pyrrol-scarlet').coefficients;
				gpu.stamp({x: 0.82, y: 0.5, r: 0.085, brush: 'water/round', coefficients: scarlet.map(v => v * 0.2), water: 0.0046, circular: true, hardness: 2});
				gpu.stamp({x: 0.85, y: 0.5, r: 0.05, brush: 'water/round', coefficients: scarlet.map(v => v * 0.4), water: 0.0068, circular: true, hardness: 2});
				gpu.stamp({x: 0.87, y: 0.5, r: 0.025, brush: 'water/round', coefficients: scarlet.map(v => v * 0.7), water: 0.0102, circular: true, hardness: 2});
				await gpu.step(1 / 30);

				let peakActive = gpu.active.slice();
				let steps = 1;
				while (gpu.active && steps < 120) {
					await gpu.step(1 / 30);
					steps++;
					if (gpu.active) {
						peakActive = [
							Math.min(peakActive[0], gpu.active[0]),
							Math.min(peakActive[1], gpu.active[1]),
							Math.max(peakActive[2], gpu.active[2]),
							Math.max(peakActive[3], gpu.active[3]),
						];
					}
				}
				const elapsedMs = performance.now() - t0;

				const [r0, w0, r1, w1, rw, ww] = await Promise.all([
					gpu._readTexture(gpu.ink.read[0], peakActive),
					gpu._readTexture(gpu.ink.write[0], peakActive),
					gpu._readTexture(gpu.ink.read[1], peakActive),
					gpu._readTexture(gpu.ink.write[1], peakActive),
					gpu._readTexture(gpu.wet.read[0], peakActive),
					gpu._readTexture(gpu.wet.write[0], peakActive),
				]);
				const eq = (a, b) => a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
				const pairsSynced = eq(r0, w0) && eq(r1, w1) && eq(rw, ww);

				const fullMaskPitch = Math.ceil((gpu.mask.w * 4) / 256) * 256;
				const fullMaskBytesPerCall = fullMaskPitch * gpu.mask.h;
				const exactChangedTextureBytes = exactChangedPixels * 18;

				return {
					settled: !gpu.active,
					steps,
					maskCalls,
					maskBufferBytes,
					maskCpuBytes,
					fullMaskTotalIfUnclipped: maskCalls * fullMaskBytesPerCall,
					trimTextureBytes,
					sleepTextureBytes,
					totalSyncTextureBytes: trimTextureBytes + sleepTextureBytes,
					totalTrimCopiedBytes: maskBufferBytes + trimTextureBytes + sleepTextureBytes,
					exactChangedTextureBytes,
					peakActive,
					pairsSynced,
					elapsedMs: Math.round(elapsedMs),
				};
			} finally {
				surface.dispose();
			}
		})()`);

		console.log('WATER_TRIM_METRICS', JSON.stringify(metrics));
		assert.equal(metrics.settled, true, 'wash must settle cleanly to sleep');
		assert.equal(metrics.pairsSynced, true, 'ping-pong read and write planes must match after trim and sleep');
		assert.ok(metrics.maskCalls >= 2, `expected multiple mask readbacks during drying, got ${metrics.maskCalls}`);
		assert.ok(
			metrics.maskBufferBytes <= metrics.fullMaskTotalIfUnclipped * 0.4,
			`mask readback copied ${metrics.maskBufferBytes} bytes across ${metrics.maskCalls} trims (unclipped full mask=${metrics.fullMaskTotalIfUnclipped})`
		);
		assert.equal(
			metrics.totalSyncTextureBytes,
			metrics.exactChangedTextureBytes,
			`trim + sleep copied ${metrics.totalSyncTextureBytes} texture bytes across drying, expected exact changed region bytes ${metrics.exactChangedTextureBytes}`
		);
	} finally {
		try { page?.ws?.close(); } catch {}
		try { browser.proc.kill('SIGKILL'); } catch {}
		await new Promise(r => setTimeout(r, 150));
		server.closeAllConnections?.();
		server.close();
		fs.rmSync(profile, {recursive: true, force: true});
	}
});
