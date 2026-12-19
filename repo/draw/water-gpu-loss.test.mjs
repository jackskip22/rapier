import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {launch, openPage} from '../tools/witness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const shotsDir = process.env.RAPIER_GPU_LOSS_SHOTS || '';
const shotStage = process.env.RAPIER_GPU_LOSS_STAGE || 'run';
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.webmanifest': 'application/manifest+json'};

const HOOK_SOURCE = `(() => {
	globalThis.__rapierWaterSoftwareTest = true;
	globalThis.__rapierPaintSoftwareTest = true;
	const channel = new BroadcastChannel('rapier-gpu-loss');
	const realmId = (typeof document !== 'undefined' ? 'main-' : 'worker-') + Math.random().toString(36).slice(2);
	const devices = new Set(), glContexts = new Set(), stats = {devices: 0, writeTexture: 0, texImage: 0, mapRead: 0};
	if (typeof GPUAdapter !== 'undefined' && GPUAdapter.prototype?.requestDevice) {
		const rawRequest = GPUAdapter.prototype.requestDevice;
		GPUAdapter.prototype.requestDevice = async function (...args) {
			const device = await rawRequest.apply(this, args);
			devices.add(device); stats.devices++;
			device.lost?.then(() => { devices.delete(device); });
			if (device.queue?.writeTexture) {
				const rawWrite = device.queue.writeTexture.bind(device.queue);
				device.queue.writeTexture = (...wArgs) => { stats.writeTexture++; return rawWrite(...wArgs); };
			}
			if (device.createBuffer) {
				const rawBuf = device.createBuffer.bind(device);
				device.createBuffer = (...bArgs) => {
					const buf = rawBuf(...bArgs);
					if (buf?.mapAsync) {
						const rawMap = buf.mapAsync.bind(buf);
						buf.mapAsync = (...mArgs) => { stats.mapRead++; return rawMap(...mArgs); };
					}
					return buf;
				};
			}
			return device;
		};
	}
	if (typeof HTMLCanvasElement !== 'undefined') {
		const rawGetContext = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
			const ctx = rawGetContext.call(this, type, ...rest);
			if (ctx && type === 'webgl2' && !ctx.__gpuLossWrapped) {
				ctx.__gpuLossWrapped = true; glContexts.add(ctx);
				const rawTex2D = ctx.texImage2D.bind(ctx), rawSub2D = ctx.texSubImage2D.bind(ctx);
				ctx.texImage2D = (...tArgs) => { stats.texImage++; return rawTex2D(...tArgs); };
				ctx.texSubImage2D = (...tArgs) => { stats.texImage++; return rawSub2D(...tArgs); };
			}
			return ctx;
		};
	}
	const destroyLocal = () => {
		let destroyedGpu = 0, destroyedGl = 0;
		for (const device of [...devices]) { devices.delete(device); try { device.destroy(); destroyedGpu++; } catch (_) {} }
		for (const gl of [...glContexts]) { glContexts.delete(gl); try { if (!gl.isContextLost()) { gl.getExtension('WEBGL_lose_context')?.loseContext(); destroyedGl++; } } catch (_) {} }
		return {destroyedGpu, destroyedGl};
	};
	channel.onmessage = event => {
		const msg = event.data;
		if (!msg || typeof msg !== 'object' || typeof document !== 'undefined') return;
		if (msg.cmd === 'destroy') channel.postMessage({reply: msg.id, realmId, ...destroyLocal()});
		else if (msg.cmd === 'stats') channel.postMessage({reply: msg.id, realmId, stats: {...stats}});
	};
	if (typeof document === 'undefined') return;
	const blobs = new Map(), rawCreateURL = URL.createObjectURL.bind(URL), rawRevokeURL = URL.revokeObjectURL.bind(URL);
	URL.createObjectURL = obj => { const url = rawCreateURL(obj); if (obj instanceof Blob) blobs.set(url, obj); return url; };
	URL.revokeObjectURL = url => { blobs.delete(url); return rawRevokeURL(url); };
	const RawWorker = globalThis.Worker;
	globalThis.Worker = function (scriptURL, options) {
		const blob = blobs.get(String(scriptURL));
		if (blob && options?.type !== 'module') {
			const wrappedUrl = rawCreateURL(new Blob([window.__gpuLossHookSource, String.fromCharCode(10), blob], {type: 'text/javascript'}));
			const worker = new RawWorker(wrappedUrl, options), rawTerminate = worker.terminate.bind(worker);
			setTimeout(() => rawRevokeURL(wrappedUrl), 15000);
			worker.terminate = () => { rawRevokeURL(wrappedUrl); return rawTerminate(); };
			return worker;
		}
		return new RawWorker(scriptURL, options);
	};
	globalThis.Worker.prototype = RawWorker.prototype;
	const askWorkers = (cmd, waitMs = 180) => new Promise(resolve => {
		const id = Math.random().toString(36).slice(2), replies = [];
		const onMsg = event => { if (event.data?.reply === id) replies.push(event.data); };
		channel.addEventListener('message', onMsg); channel.postMessage({cmd, id});
		setTimeout(() => { channel.removeEventListener('message', onMsg); resolve(replies); }, waitMs);
	});
	let hiddenState = false;
	Object.defineProperty(document, 'hidden', {configurable: true, get: () => hiddenState});
	Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => hiddenState ? 'hidden' : 'visible'});
	globalThis.__gpuLoss = {
		async destroyAll() {
			const local = destroyLocal(), remote = await askWorkers('destroy');
			return {destroyedGpu: local.destroyedGpu + remote.reduce((n, r) => n + (r.destroyedGpu || 0), 0), destroyedGl: local.destroyedGl + remote.reduce((n, r) => n + (r.destroyedGl || 0), 0)};
		},
		async stats() {
			const remote = await askWorkers('stats');
			return {devices: stats.devices + remote.reduce((n, r) => n + (r.stats?.devices || 0), 0), writeTexture: stats.writeTexture + remote.reduce((n, r) => n + (r.stats?.writeTexture || 0), 0), texImage: stats.texImage + remote.reduce((n, r) => n + (r.stats?.texImage || 0), 0), mapRead: stats.mapRead + remote.reduce((n, r) => n + (r.stats?.mapRead || 0), 0)};
		},
		setHidden(next) { hiddenState = !!next; document.dispatchEvent(new Event('visibilitychange')); return hiddenState; },
	};
})();`;

const INIT_SCRIPT = `globalThis.__gpuLossHookSource = ${JSON.stringify(HOOK_SOURCE)};\n${HOOK_SOURCE}`;

async function startHarness() {
	process.env.RAPIER_CHROME ||= '/usr/lib/chromium/chromium';
	process.env.RAPIER_WITNESS_WEBGPU = '1';
	process.env.RAPIER_WITNESS_ANY_BROWSER = '1';
	if (!process.env.DISPLAY && fs.existsSync('/tmp/.X11-unix/X1')) process.env.DISPLAY = ':1';
	if (process.env.DISPLAY) {
		process.env.RAPIER_WITNESS_HEADFUL ||= '1';
		process.env.RAPIER_WITNESS_GPU_FLAGS ||= '--enable-unsafe-webgpu --enable-unsafe-swiftshader --use-angle=swiftshader --use-webgpu-adapter=swiftshader';
		if (fs.existsSync('/usr/lib/chromium/vk_swiftshader_icd.json')) process.env.VK_ICD_FILENAMES ||= '/usr/lib/chromium/vk_swiftshader_icd.json';
	}
	const pagePath = process.env.RAPIER_GPU_LOSS_PAGE || '/rapier.html';
	const host = '127.0.0.2';
	const server = http.createServer((req, res) => {
		let pathname = decodeURIComponent(new URL(req.url, 'http://' + host).pathname);
		if (pathname === '/') pathname = pagePath;
		const file = path.resolve(repoRoot, '.' + path.normalize(pathname));
		if (!file.startsWith(repoRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
		res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'});
		res.end(fs.readFileSync(file));
	});
	await new Promise(resolve => server.listen(0, host, resolve));
	const url = `http://${host}:${server.address().port}${pagePath}`;
	const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'water-gpu-loss-'));
	const browser = await launch(profileDir);
	const newDrawPage = async () => {
		const page = await openPage(browser, '', null);
		const rawClose = page.close.bind(page);
		page.close = async () => {
			try { await browser.send('Target.closeTarget', {targetId: page.targetId}); } catch (_) {}
			await rawClose();
			if (page.browserContextId) try { await browser.send('Target.disposeBrowserContext', {browserContextId: page.browserContextId}); } catch (_) {}
		};
		await page.send('Emulation.setDeviceMetricsOverride', {width: 480, height: 320, deviceScaleFactor: 1, mobile: false});
		await page.send('Page.addScriptToEvaluateOnNewDocument', {source: INIT_SCRIPT});
		await page.goto(url);
		await page.waitFor('typeof RapierParts !== "undefined"', {timeout: 30000, label: 'RapierParts'});
		await page.eval('RapierParts.need("drawing")');
		return page;
	};
	const close = async () => {
		try { browser.ws?.close?.(); } catch (_) {}
		try { browser.proc.kill('SIGKILL'); } catch (_) {}
		server.closeAllConnections?.();
		server.close();
		await new Promise(r => setTimeout(r, 200));
		try { fs.rmSync(profileDir, {recursive: true, force: true}); } catch (_) {}
	};
	return {browser, url, newDrawPage, close};
}

function saveShot(name, base64) { if (!shotsDir) return; fs.mkdirSync(shotsDir, {recursive: true}); fs.writeFileSync(path.join(shotsDir, `${shotStage}-${name}.png`), Buffer.from(base64, 'base64')); }

async function captureCanvas(page, shotName = '') {
	if (await page.eval('!document.hidden')) await page.evalFn(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
	const box = await page.evalFn(() => {
		const r = _rapierDrawPart.state.svgRoot.getBoundingClientRect();
		const bar = document.querySelector('.rapier-draw-settings')?.getBoundingClientRect();
		const top = bar && bar.height > 0 && bar.bottom > r.top ? Math.round(bar.bottom) + 2 : Math.round(r.top) + 4;
		return {x: Math.round(r.left) + 4, y: top, width: Math.round(r.width) - 8, height: Math.max(20, Math.round(r.bottom) - top - 4)};
	});
	const shot = await page.send('Page.captureScreenshot', {format: 'png', clip: {...box, scale: 1}});
	if (shotName) saveShot(shotName, shot.data);
	return shot.data;
}

async function comparePngs(page, pngA, pngB) {
	return page.evalFn(async (a64, b64) => {
		const decode = async b64 => { const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], {type: 'image/png'})); const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d'); g.drawImage(bmp, 0, 0); bmp.close(); return {width: c.width, height: c.height, data: g.getImageData(0, 0, c.width, c.height).data}; };
		const a = await decode(a64), b = await decode(b64);
		if (a.width !== b.width || a.height !== b.height) return {sameSize: false, diffPixels: Infinity, maxChannelDiff: 255};
		let diffPixels = 0, maxChannelDiff = 0;
		for (let i = 0; i < a.data.length; i += 4) { const m = Math.max(Math.abs(a.data[i] - b.data[i]), Math.abs(a.data[i + 1] - b.data[i + 1]), Math.abs(a.data[i + 2] - b.data[i + 2]), Math.abs(a.data[i + 3] - b.data[i + 3])); if (m > 0) { diffPixels++; if (m > maxChannelDiff) maxChannelDiff = m; } }
		return {sameSize: true, width: a.width, height: a.height, diffPixels, maxChannelDiff};
	}, pngA, pngB);
}

async function countColouredInBand(page, png64, yFrac0, yFrac1, xFrac0 = 0.1, xFrac1 = 0.9) {
	return page.evalFn(async (b64, yf0, yf1, xf0, xf1) => {
		const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], {type: 'image/png'}));
		const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext('2d'); g.drawImage(bmp, 0, 0); bmp.close();
		const {width, height} = c, d = g.getImageData(0, 0, width, height).data;
		let coloured = 0;
		for (let y = Math.floor(height * yf0); y < Math.ceil(height * yf1); y++) for (let x = Math.floor(width * xf0); x < Math.ceil(width * xf1); x++) { const at = (y * width + x) * 4; if (Math.max(d[at], d[at + 1], d[at + 2]) - Math.min(d[at], d[at + 1], d[at + 2]) > 24) coloured++; }
		return coloured;
	}, png64, yFrac0, yFrac1, xFrac0, xFrac1);
}

async function waitWaterLiveSheet(page, timeoutMs = 90000) {
	const end = Date.now() + timeoutMs;
	let idle = 0;
	while (Date.now() < end) {
		const state = await page.evalFn(() => {
			const st = _rapierDrawPart.state, l = st.paintLayer, f = document.getElementById('rapier-draw-surface')?.rapierPaintFacts;
			const active = !!(st.toolChange || st.paintRehydrate || st.paintRehydrateTask || f?.loading || f?.committing || f?.setting || f?.encoding || l);
			const ready = !!(l && l.mode === 'water' && l.displayReady && l.canvas?.style.visibility !== 'hidden' && !l.pendingCommit && !l.pendingLift && !st.toolChange && !st.paintRehydrate && !st.paintRehydrateTask && !(f && (f.loading || f.committing || f.setting || f.encoding)));
			return {active, ready};
		});
		if (state.ready) { await page.evalFn(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); return true; }
		if (!state.active && ++idle >= 10) return false;
		if (state.active) idle = 0;
		await new Promise(r => setTimeout(r, 80));
	}
	return false;
}

async function waitStrokeCommit(page, beforeUndo, expectCommit = true, timeoutMs = 90000) {
	const end = Date.now() + timeoutMs;
	let idle = 0;
	while (Date.now() < end) {
		const state = await page.evalFn(() => {
			const st = _rapierDrawPart.state, f = document.getElementById('rapier-draw-surface')?.rapierPaintFacts, l = st.paintLayer;
			return {undo: st.undoStack.length, busy: !!(f?.committing || f?.loading || l?.pendingLift || l?.pendingCommit || st.paintRehydrateTask || st.paintRehydrate || st.gesture || st.activeWaterGesture || st.waterStrokes?.length)};
		});
		if (state.undo >= beforeUndo + 1 && !state.busy) return true;
		if (!expectCommit && !state.busy && ++idle >= 12) return false;
		if (state.busy) idle = 0;
		await new Promise(r => setTimeout(r, 80));
	}
	if (expectCommit) assert.fail('Water stroke did not commit');
	return false;
}

async function paintWaterStroke(page, x0f, y0f, x1f, y1f, expectCommit = true) {
	const beforeUndo = await page.eval('_rapierDrawPart.state.undoStack.length');
	const pts = await page.evalFn((ax, ay, bx, by) => {
		const r = _rapierDrawPart.state.svgRoot.getBoundingClientRect();
		const bar = document.querySelector('.rapier-draw-settings')?.getBoundingClientRect();
		const top = bar && bar.height > 0 && bar.bottom > r.top ? bar.bottom + 2 : r.top + 4;
		const h = Math.max(20, r.bottom - top - 4);
		return Array.from({length: 5}, (_, i) => { const t = i / 4; return {x: r.left + r.width * (ax + (bx - ax) * t), y: top + h * (ay + (by - ay) * t), force: 0.6}; });
	}, x0f, y0f, x1f, y1f);
	await page.drag(pts, {steps: 2, pause: 16});
	return waitStrokeCommit(page, beforeUndo, expectCommit, 90000);
}

async function dryWaterCanvas(page) {
	const res = await page.evalFn(() => RapierControls.invoke('dryWash'));
	assert.equal(res?.ok, true, 'dryWash succeeded');
	await page.waitFor('!document.getElementById("rapier-draw-surface")?.rapierPaintFacts?.wet && !document.getElementById("rapier-draw-surface")?.rapierPaintFacts?.committing && !_rapierDrawPart.state.paintLayer?.pendingLift', {timeout: 25000, label: 'dryWash settled'});
	await waitWaterLiveSheet(page, 90000);
	await page.evalFn(() => { for (const t of document.querySelectorAll('#toast-root .toast')) if (!t.textContent?.includes('GPU')) t.remove(); });
}

async function openWaterCanvas(page) {
	await page.evalFn(async () => { await _rapierDrawPart.surface({tool: 'water', recipe: {version: 1, canvas: {w: 220, h: 140}, strokes: [], shapes: []}}); });
	await page.waitFor('_rapierDrawPart.state.open === true && _rapierDrawPart.state.tool === "water"', {timeout: 20000, label: 'Draw Water open'});
	await page.waitFor('decodeURIComponent(document.querySelector(".rapier-draw-background image")?.getAttribute("href") || "").includes("data:image/png;base64,")', {timeout: 45000, label: 'paper ground ready'});
	await page.evalFn(async () => {
		const href = document.querySelector('.rapier-draw-background image')?.getAttribute('href');
		if (href) { const im = new Image(); im.src = href; await im.decode().catch(() => {}); }
		await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
		for (const t of document.querySelectorAll('#toast-root .toast')) t.remove();
	});
}

let harness;
test.before(async () => { harness = await startHarness(); });
test.after(async () => { await harness?.close(); });

test('after a loss, the canvas shows the painting again, pixel for pixel against a capture before the loss, with no stroke lost', async () => {
	const page = await harness.newDrawPage();
	try {
		await openWaterCanvas(page);
		await paintWaterStroke(page, 0.20, 0.22, 0.78, 0.22);
		await paintWaterStroke(page, 0.20, 0.50, 0.78, 0.50);
		await paintWaterStroke(page, 0.20, 0.78, 0.78, 0.78);
		await dryWaterCanvas(page);
		const historyBefore = await page.eval('_rapierDrawPart.state.undoStack.length');
		assert.ok(historyBefore >= 3);
		const beforePng = await captureCanvas(page, 'water-before-loss');
		for (const [y0, y1] of [[0.08, 0.34], [0.38, 0.62], [0.66, 0.92]]) assert.ok(await countColouredInBand(page, beforePng, y0, y1) > 80);
		assert.ok((await page.eval('__gpuLoss.destroyAll()')).destroyedGpu >= 1);
		await new Promise(r => setTimeout(r, 150));
		await captureCanvas(page, 'water-during-loss');
		await page.eval('__gpuLoss.setHidden(true)');
		await new Promise(r => setTimeout(r, 80));
		await page.eval('__gpuLoss.setHidden(false)');
		await waitWaterLiveSheet(page, 90000);
		const afterPng = await captureCanvas(page, 'water-after-loss');
		const stateAfter = await page.evalFn(() => ({waterLost: !!_rapierDrawPart.state.waterLost, layerMode: _rapierDrawPart.state.paintLayer?.mode || null, displayReady: !!_rapierDrawPart.state.paintLayer?.displayReady, visible: _rapierDrawPart.state.paintLayer?.canvas?.style.visibility === '', history: _rapierDrawPart.state.undoStack.length, toast: (document.getElementById('toast-root')?.textContent || '').includes('The GPU stopped')}));
		const cmp = await comparePngs(page, beforePng, afterPng);
		assert.equal(stateAfter.history, historyBefore);
		assert.equal(stateAfter.toast, false);
		assert.equal(stateAfter.waterLost, false);
		assert.equal(stateAfter.layerMode, 'water');
		assert.equal(stateAfter.displayReady, true);
		assert.equal(stateAfter.visible, true);
		assert.equal(cmp.diffPixels, 0, `expected 0 differing pixels after GPU loss recovery, got ${cmp.diffPixels} (maxChannelDiff=${cmp.maxChannelDiff})`);
	} finally { await page.close(); }
});

test('the next stroke paints', async () => {
	const page = await harness.newDrawPage();
	try {
		await openWaterCanvas(page);
		await paintWaterStroke(page, 0.18, 0.28, 0.56, 0.28);
		await paintWaterStroke(page, 0.18, 0.68, 0.56, 0.68);
		await dryWaterCanvas(page);
		const historyBefore = await page.eval('_rapierDrawPart.state.undoStack.length');
		await page.evalFn(async () => {
			const svg = _rapierDrawPart.state.svgRoot, r = svg.getBoundingClientRect();
			const bar = document.querySelector('.rapier-draw-settings')?.getBoundingClientRect();
			const top = bar && bar.height > 0 && bar.bottom > r.top ? bar.bottom + 2 : r.top + 4;
			const h = Math.max(20, r.bottom - top - 4), x = r.left + r.width * 0.78;
			const mk = (type, yf, buttons) => new PointerEvent(type, {bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'pen', isPrimary: true, button: 0, buttons, pressure: buttons ? 0.6 : 0, clientX: x, clientY: top + h * yf});
			const bc = new BroadcastChannel('rapier-gpu-loss'); bc.postMessage({cmd: 'destroy', id: 'now'}); bc.close();
			svg.dispatchEvent(mk('pointerdown', 0.18, 1));
			for (let i = 1; i <= 6; i++) { await new Promise(res => setTimeout(res, 16)); svg.dispatchEvent(mk('pointermove', 0.18 + (0.64 * i) / 6, 1)); }
			await new Promise(res => setTimeout(res, 16));
			svg.dispatchEvent(mk('pointerup', 0.82, 0));
		});
		const committed = await waitStrokeCommit(page, historyBefore, false, 90000);
		if (committed) await waitWaterLiveSheet(page, 90000);
		const afterNextPng = await captureCanvas(page, 'water-next-stroke');
		assert.equal(committed, true, 'next stroke after GPU loss committed');
		assert.equal(await page.eval('_rapierDrawPart.state.undoStack.length'), historyBefore + 1);
		assert.ok(await countColouredInBand(page, afterNextPng, 0.15, 0.85, 0.70, 0.88) > 80);
		assert.ok(await countColouredInBand(page, afterNextPng, 0.16, 0.40, 0.15, 0.58) > 80);
		assert.ok(await countColouredInBand(page, afterNextPng, 0.56, 0.80, 0.15, 0.58) > 80);
	} finally { await page.close(); }
});

test('Liquid and Copier each paint again after their own device is lost', async () => {
	const page = await harness.newDrawPage();
	try {
		const shapes = [{id: 'r1', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid', ink: '#1d4ed8', geom: {cx: 75, cy: 68, w: 68, h: 54}, seed: 1}, {id: 'c1', stroke: null, recognized: 'circle', asDrawn: false, brush: 'ink', style: 'solid', ink: '#dc2626', geom: {cx: 155, cy: 74, r: 32}, seed: 2}];
		await page.evalFn(async s => { await _rapierDrawPart.surface({tool: 'select', recipe: {version: 1, canvas: {w: 220, h: 140}, strokes: [], shapes: s, effect: RapierDrawCore.liquidPreset('oil-slick', 1337)}}); }, shapes);
		await page.waitFor('document.querySelector("[data-rapier-liquid-live]")?.style.display === "inline" && document.querySelector("[data-rapier-liquid-live] canvas")?.dataset.liquidRenderer === "webgpu"', {timeout: 20000, label: 'Liquid GPU live'});
		const liquidBefore = await captureCanvas(page, 'liquid-before-loss');
		assert.ok(await countColouredInBand(page, liquidBefore, 0.10, 0.90) > 200);
		assert.ok((await page.eval('__gpuLoss.destroyAll()')).destroyedGpu >= 1);
		await page.eval('__gpuLoss.setHidden(true)');
		await new Promise(r => setTimeout(r, 120));
		await page.eval('__gpuLoss.setHidden(false)');
		const liquidRecovered = await page.evalFn(async () => { const end = Date.now() + 3500; while (Date.now() < end) { const m = document.querySelector('[data-rapier-liquid-live]'), c = m?.querySelector('canvas'); if (m?.style.display === 'inline' && c?.dataset.liquidRenderer === 'webgpu' && c.width > 0) return true; await new Promise(r => setTimeout(r, 80)); } return false; });
		const liquidAfter = await captureCanvas(page, 'liquid-after-loss');

		await page.evalFn(() => { _rapierDrawPart.state.recipe.effect = RapierDrawCore.copierPreset('photocopy', 1337); _rapierDrawPart.renderAll(); });
		await page.waitFor('document.querySelector("[data-rapier-copier-live]")?.style.display === "inline"', {timeout: 20000, label: 'Copier GPU live'});
		const copierBefore = await captureCanvas(page, 'copier-before-loss');
		assert.ok((await page.eval('__gpuLoss.destroyAll()')).destroyedGl >= 1);
		await page.eval('__gpuLoss.setHidden(true)');
		await new Promise(r => setTimeout(r, 120));
		await page.eval('__gpuLoss.setHidden(false)');
		const copierRecovered = await page.evalFn(async () => { const end = Date.now() + 3500; while (Date.now() < end) { const m = document.querySelector('[data-rapier-copier-live]'), c = m?.querySelector('canvas'); if (m?.style.display === 'inline' && c?.width > 0 && !c.getContext('webgl2')?.isContextLost()) return true; await new Promise(r => setTimeout(r, 80)); } return false; });
		const copierAfter = await captureCanvas(page, 'copier-after-loss');

		assert.equal(liquidRecovered, true, 'Liquid WebGPU live view recovered');
		assert.equal(copierRecovered, true, 'Copier WebGL2 live view recovered');
		assert.equal((await comparePngs(page, copierBefore, copierAfter)).diffPixels, 0);

		await page.evalFn(() => { _rapierDrawPart.state.recipe.effect = RapierDrawCore.liquidPreset('opal-vortex', 4242); _rapierDrawPart.renderAll(); });
		await page.waitFor('document.querySelector("[data-rapier-liquid-live]")?.style.display === "inline"', {timeout: 15000, label: 'Liquid repainted'});
		assert.ok((await comparePngs(page, liquidAfter, await captureCanvas(page, 'liquid-repainted'))).diffPixels > 100);

		await page.evalFn(() => { _rapierDrawPart.state.recipe.effect = {...RapierDrawCore.copierPreset('photocopy', 2026), copies: 4, drift: 18}; _rapierDrawPart.renderAll(); });
		await page.waitFor('document.querySelector("[data-rapier-copier-live]")?.style.display === "inline"', {timeout: 15000, label: 'Copier repainted'});
		await new Promise(r => setTimeout(r, 200));
		assert.ok((await comparePngs(page, copierAfter, await captureCanvas(page, 'copier-repainted'))).diffPixels > 100);

		const refPage = await harness.newDrawPage();
		try {
			await refPage.evalFn(async s => { await _rapierDrawPart.surface({tool: 'effects', recipe: {version: 1, canvas: {w: 220, h: 140}, strokes: [], shapes: s.slice(0, 1), effect: RapierDrawCore.refractionPreset('prism')}}); }, shapes);
			await refPage.waitFor('document.querySelector("[data-rapier-refraction-preview]")?.dataset.refractionRenderer === "webgpu-f32"', {timeout: 25000, label: 'Refraction GPU preview'});
			assert.ok((await refPage.eval('__gpuLoss.destroyAll()')).destroyedGpu >= 1);
			await refPage.eval('__gpuLoss.setHidden(true)');
			await new Promise(r => setTimeout(r, 80));
			await refPage.eval('__gpuLoss.setHidden(false)');
			await refPage.evalFn(() => { _rapierDrawPart.state.recipe.effect = {..._rapierDrawPart.state.recipe.effect, strength: 0.65}; _rapierDrawPart.renderAll(); });
			await refPage.waitFor('document.querySelector("[data-rapier-refraction-preview]")?.dataset.refractionRenderer === "webgpu-f32" && !document.querySelector("[data-rapier-refraction-preview]")?.hasAttribute("data-refraction-pending")', {timeout: 25000, label: 'Refraction GPU preview recovered'});
		} finally { await refPage.close(); }
	} finally { await page.close(); }
});

test('picking Water again after a loss redraws, not only clears the flag', async () => {
	const page = await harness.newDrawPage();
	try {
		await openWaterCanvas(page);
		await paintWaterStroke(page, 0.22, 0.30, 0.78, 0.30);
		await paintWaterStroke(page, 0.22, 0.68, 0.78, 0.68);
		await dryWaterCanvas(page);
		const beforePng = await captureCanvas(page);
		assert.ok((await page.eval('__gpuLoss.destroyAll()')).destroyedGpu >= 1);
		await page.waitFor('!!_rapierDrawPart.state.waterLost', {timeout: 10000, label: 'waterLost set'});
		await page.evalFn(() => { document.querySelector('[data-draw-act="toolMenu"]')?.click(); });
		await new Promise(r => setTimeout(r, 120));
		await page.evalFn(() => { document.querySelector('[data-draw-tool="water"]')?.click(); });
		await page.waitFor('!_rapierDrawPart.state.toolChange', {timeout: 10000, label: 'toolChange finished'});
		await waitWaterLiveSheet(page, 90000);
		const stateAfterPick = await page.evalFn(() => ({waterLost: !!_rapierDrawPart.state.waterLost, layerMode: _rapierDrawPart.state.paintLayer?.mode || null, displayReady: !!_rapierDrawPart.state.paintLayer?.displayReady, visible: _rapierDrawPart.state.paintLayer?.canvas?.style.visibility === '', canvasWidth: _rapierDrawPart.state.paintLayer?.canvas?.width || 0}));
		const afterPickPng = await captureCanvas(page, 'water-pick-again');
		assert.equal(stateAfterPick.waterLost, false);
		assert.equal(stateAfterPick.layerMode, 'water');
		assert.equal(stateAfterPick.displayReady, true);
		assert.equal(stateAfterPick.visible, true);
		assert.ok(stateAfterPick.canvasWidth > 0);
		assert.equal((await comparePngs(page, beforePng, afterPickPng)).diffPixels, 0);
	} finally { await page.close(); }
});

test('a return from the background with no loss changes nothing and costs no reupload', async () => {
	const page = await harness.newDrawPage();
	try {
		await openWaterCanvas(page);
		await paintWaterStroke(page, 0.22, 0.30, 0.76, 0.30);
		await paintWaterStroke(page, 0.22, 0.68, 0.76, 0.68);
		await dryWaterCanvas(page);
		await page.evalFn(async () => {
			_rapierDrawPart.state.svgRoot.dispatchEvent(new PointerEvent('pointerleave', {pointerType: 'mouse'}));
			window.dispatchEvent(new Event('rapier:checkpoint-requested'));
			await new Promise(r => setTimeout(r, 150));
			if (_rapierDrawPart.state.backupIO) await _rapierDrawPart.state.backupIO;
			_rapierDrawPart.state.backupQueued = null;
			_rapierDrawPart.state.backupDirty = true;
			for (const t of document.querySelectorAll('#toast-root .toast')) if (!t.textContent?.includes('GPU')) t.remove();
			await new Promise(r => setTimeout(r, 150));
			await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
		});
		await captureCanvas(page);
		const beforePng = await captureCanvas(page);
		const beforeMeta = await page.evalFn(async () => ({stats: await __gpuLoss.stats(), surfaceId: _rapierDrawPart.state.paintLayer?.surface?.id ?? null, canvasGeneration: _rapierDrawPart.state.paintLayer?.canvasGeneration ?? null}));
		assert.ok(beforeMeta.surfaceId != null);
		await page.eval('__gpuLoss.setHidden(true)');
		await new Promise(r => setTimeout(r, 150));
		await page.eval('__gpuLoss.setHidden(false)');
		await new Promise(r => setTimeout(r, 250));
		const afterPng = await captureCanvas(page);
		const afterMeta = await page.evalFn(async () => ({stats: await __gpuLoss.stats(), surfaceId: _rapierDrawPart.state.paintLayer?.surface?.id ?? null, canvasGeneration: _rapierDrawPart.state.paintLayer?.canvasGeneration ?? null}));
		assert.equal(afterMeta.stats.devices, beforeMeta.stats.devices);
		assert.equal(afterMeta.stats.writeTexture, beforeMeta.stats.writeTexture);
		assert.equal(afterMeta.stats.texImage, beforeMeta.stats.texImage);
		assert.equal(afterMeta.stats.mapRead, beforeMeta.stats.mapRead);
		assert.equal(afterMeta.surfaceId, beforeMeta.surfaceId);
		assert.equal(afterMeta.canvasGeneration, beforeMeta.canvasGeneration);
		assert.equal((await comparePngs(page, beforePng, afterPng)).diffPixels, 0);
	} finally { await page.close(); }
});
