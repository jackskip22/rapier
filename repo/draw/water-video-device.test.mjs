import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {existsSync, realpathSync, readFileSync} from 'node:fs';
import {resolve, dirname, extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import acorn from '../agent/vendor/acorn.mjs';
import {chromePath} from '../tools/witness.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.png': 'image/png',
	'.svg': 'image/svg+xml',
};

function extractDeclarations(relPath, wanted) {
	const text = readFileSync(resolve(repoRoot, relPath), 'utf8');
	const keep = new Set(wanted);
	const chunks = [];
	for (const node of acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'script'}).body) {
		const names = node.type === 'VariableDeclaration'
			? node.declarations.map(d => d.id.name)
			: node.id ? [node.id.name] : [];
		if (names.some(name => keep.has(name))) chunks.push(text.slice(node.start, node.end));
	}
	return chunks.join('\n');
}

const pageScript = [
	extractDeclarations('draw/draw.js', [
		'_rapierDrawMeasuredView',
		'_rapierDrawReplayTravel',
		'_rapierDrawStartFrame',
		'_rapierDrawRasterPort',
		'_rapierDrawPaintWorkers',
		'_rapierDrawWorkerSources',
		'_rapierDrawPaintClient',
		'_rapierDrawPaintRelease',
	]),
	extractDeclarations('draw/water-pro.js', ['_rapierWaterProScene']),
	'globalThis.__testPaintClient = _rapierDrawPaintClient;',
	'globalThis.__testPaintRelease = _rapierDrawPaintRelease;',
	'globalThis.__testWaterProScene = _rapierWaterProScene;',
].join('\n');

const harnessHtml = `<!doctype html>
<meta charset="utf-8">
<title>water-video-device</title>
<body></body>
<script>
globalThis.__pageRequestDevices = 0;
if (typeof GPUAdapter === 'function') {
	const orig = GPUAdapter.prototype.requestDevice;
	GPUAdapter.prototype.requestDevice = function (...args) {
		globalThis.__pageRequestDevices++;
		return orig.apply(this, args);
	};
}
</script>
<script type="module">
import * as workerExec from '/shell/worker-execution.mjs';
import * as core from '/draw/core.mjs';
import * as paint from '/draw/paint.mjs';
import * as brushes from '/draw/brushes.mjs';
import * as paintRemote from '/draw/paint-remote.mjs';
import * as agentPaint from '/draw/agent-paint.mjs';
import * as water from '/draw/water.mjs';
import * as waterOrder from '/draw/watercolor-order.mjs';
import * as waterVideo from '/draw/water-video.mjs';
import * as waterWorker from '/draw/water-worker.mjs';
import {createPaintPNGCodec} from '/draw/paint-png.mjs';

Object.assign(globalThis, core);
globalThis.RapierWorkerExecution = workerExec;
globalThis.RapierDrawCore = core;
globalThis.RapierDrawPaint = paint;
globalThis.RapierDrawBrushes = brushes;
globalThis.RapierDrawPaintRemote = paintRemote;
globalThis.RapierDrawAgentPaint = agentPaint;
globalThis.RapierDrawWater = water;
globalThis.RapierWatercolorOrder = waterOrder;
globalThis.RapierDrawWaterVideo = waterVideo;
globalThis._rapierDrawState = {recipe: null};
globalThis._rapierPaintShowable = html => html;
globalThis._rapierWaterFixSwitch = () => '';
globalThis.__workerRequestDevices = 0;

const workerBootstrap = \`
let __workerDevices = 0;
if (typeof GPUAdapter === 'function') {
	const orig = GPUAdapter.prototype.requestDevice;
	GPUAdapter.prototype.requestDevice = function (...args) {
		__workerDevices++;
		self.postMessage({__workerDeviceCount: __workerDevices});
		return orig.apply(this, args);
	};
}
const __queued = [];
self.onmessage = event => __queued.push(event);
import('\${location.origin}/draw/water-worker.mjs').then(mod => {
	mod.installWaterWorker(self);
	for (const event of __queued.splice(0)) self.onmessage(event);
});
\`;

const RawWorker = globalThis.Worker;
globalThis.Worker = function (...args) {
	const w = new RawWorker(...args);
	w.addEventListener('message', event => {
		if (Number.isSafeInteger(event.data?.__workerDeviceCount)) {
			globalThis.__workerRequestDevices = event.data.__workerDeviceCount;
		}
	});
	return w;
};
globalThis.Worker.prototype = RawWorker.prototype;

globalThis.RapierDrawWaterWorker = {
	...waterWorker,
	createWorkerClient: waterWorker.createWaterWorkerClient,
	workerSource: () => workerBootstrap,
};
globalThis.RapierCreatePaintPNGCodec = createPaintPNGCodec;
globalThis.__modulesReady = true;
</script>`;

test('exporting a Water video creates no GPU device on the page and matches the painting replay', async () => {
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, 'http://127.0.0.2');
		if (url.pathname === '/__test.html') {
			res.writeHead(200, {'content-type': MIME['.html'], 'cache-control': 'no-store', 'connection': 'close'});
			res.end(harnessHtml);
			return;
		}
		if (url.pathname === '/__page-draw.js') {
			res.writeHead(200, {'content-type': MIME['.js'], 'cache-control': 'no-store', 'connection': 'close'});
			res.end(pageScript);
			return;
		}
		const target = resolve(repoRoot, '.' + decodeURIComponent(url.pathname));
		if (!target.startsWith(repoRoot)) {
			res.writeHead(403, {'connection': 'close'});
			res.end();
			return;
		}
		try {
			const body = await readFile(target);
			res.writeHead(200, {'content-type': MIME[extname(target)] || 'application/octet-stream', 'cache-control': 'no-store', 'connection': 'close'});
			res.end(body);
		} catch {
			res.writeHead(404, {'connection': 'close'});
			res.end();
		}
	});
	await new Promise(ok => server.listen(0, '127.0.0.2', ok));
	const origin = 'http://127.0.0.2:' + server.address().port;
	const profile = await mkdtemp('/tmp/water-video-device-test-');
	const executable = chromePath();
	const env = {...process.env, LC_ALL: 'C.UTF-8'};
	delete env.HTTP_PROXY; delete env.http_proxy; delete env.HTTPS_PROXY; delete env.https_proxy;
	const icd = join(dirname(realpathSync(executable)), 'vk_swiftshader_icd.json');
	if (existsSync(icd)) env.VK_ICD_FILENAMES = icd;
	else if (existsSync('/usr/lib/chromium/vk_swiftshader_icd.json')) env.VK_ICD_FILENAMES = '/usr/lib/chromium/vk_swiftshader_icd.json';

	const proc = spawn(executable, [
		'--headless=new', '--no-sandbox', '--no-proxy-server',
		'--unsafely-treat-insecure-origin-as-secure=' + origin,
		'--enable-unsafe-webgpu', '--use-angle=vulkan', '--use-vulkan=swiftshader',
		'--disable-vulkan-surface', '--use-webgpu-adapter=swiftshader',
		'--disable-dev-shm-usage', '--disable-field-trial-config',
		'--enable-features=Vulkan,DefaultANGLEVulkan,VulkanFromANGLE',
		'--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
	], {stdio: ['ignore', 'pipe', 'pipe'], detached: true, env});

	let ws = null, sendCdp = null;
	try {
		const wsUrl = await new Promise((ok, no) => {
			let err = '';
			const timer = setTimeout(() => no(new Error('DevTools timeout: ' + err.slice(-1000))), 30_000);
			proc.stderr.on('data', d => {
				err += d;
				const m = err.match(/DevTools listening on (ws:\S+)/);
				if (m) { clearTimeout(timer); ok(m[1]); }
			});
			proc.on('exit', code => { clearTimeout(timer); no(new Error('Chromium exited ' + code + ': ' + err.slice(-1000))); });
		});
		const http = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
		const targets = await (await fetch(http + '/json/list')).json();
		ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
		await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
		let seq = 0;
		const send = (method, params = {}) => new Promise((ok, no) => {
			const id = ++seq;
			const listener = event => {
				const msg = JSON.parse(event.data);
				if (msg.id !== id) return;
				ws.removeEventListener('message', listener);
				if (msg.error) no(new Error(method + ': ' + msg.error.message));
				else ok(msg.result);
			};
			ws.addEventListener('message', listener);
			ws.send(JSON.stringify({id, method, params}));
		});
		sendCdp = send;
		await send('Page.enable');
		const loaded = new Promise(ok => {
			const listener = event => {
				const msg = JSON.parse(event.data);
				if (msg.method === 'Page.loadEventFired') {
					ws.removeEventListener('message', listener);
					ok();
				}
			};
			ws.addEventListener('message', listener);
		});
		const nav = await send('Page.navigate', {url: origin + '/__test.html'});
		assert.equal(nav.errorText, undefined);
		await loaded;

		const evaluated = await send('Runtime.evaluate', {
			awaitPromise: true,
			returnByValue: true,
			expression: `(async () => {
				while (!globalThis.__modulesReady) await new Promise(r => setTimeout(r, 10));
				await new Promise((ok, no) => {
					const s = document.createElement('script');
					s.src = '/__page-draw.js';
					s.onload = ok;
					s.onerror = () => no(new Error('Failed loading page-draw.js'));
					document.head.append(s);
				});

				const client = await globalThis.__testPaintClient('human', 'water');
				const remote = RapierDrawPaintRemote.createPaintRemote(client, {frame: fn => setTimeout(fn, 0)});
				const width = 64, height = 64, scale = 1, session = 'video-device-session';
				const surface = remote.surface(width, height, {mode: 'water', pixelScale: scale, paper: 'cold-press', waterSession: session});
				const strokeAction = (pigment, y0, y1, seed) => ({
					kind: 'stroke',
					seed,
					brush: 'water/round',
					pigment,
					controls: {size: 26, water: 0.5, load: 0.9},
					paths: [[[12, y0, 0.85, 0], [32, y1, 0.85, 1], [52, y0, 0.8, 2]]],
					frames: [[1 / 60, 2, false], [1 / 60, 1, true]],
				});
				const actions = [
					strokeAction('ultramarine', 18, 22, 17),
					strokeAction('burnt-sienna', 46, 50, 29),
				];
				await surface.applyWater(actions[0]);
				const stroke1Full = await remote.read(surface);
				await surface.applyWater(actions[1]);
				const read = await remote.read(surface, {bounds: true});
				const stroke2Full = await remote.read(surface);
				const sheet = surface.waterSheet();
				const replay = RapierDrawAgentPaint.waterReplayAt(null, read.waterReplay, read.box, {px: [read.pixels.width, read.pixels.height], scale, sheet});
				const png = RapierCreatePaintPNGCodec();
				const shape = {
					id: 'water-1',
					stroke: null,
					recognized: 'paint',
					asDrawn: false,
					brush: 'ink',
					style: null,
					geom: {
						cx: read.box.x0 + read.pixels.width / 2,
						cy: read.box.y0 + read.pixels.height / 2,
						w: read.pixels.width,
						h: read.pixels.height,
					},
					raster: png.encode(read.pixels),
					paint: {mode: 'water', brush: 'water/round', paper: 'cold-press', px: [read.pixels.width, read.pixels.height], scale, replay},
				};
				const recipe = _rapierDrawAdmitRecipe({
					version: RAPIER_DRAW_VERSION,
					canvas: {w: width, h: height},
					frame: {x: 0, y: 0, w: width, h: height},
					tool: 'water',
					strokes: [],
					shapes: [shape],
				});
				globalThis._rapierDrawState.recipe = recipe;

				surface.drop();
				await remote.flush();

				const pageDevicesBeforeExport = globalThis.__pageRequestDevices;
				const workerDevicesBeforeExport = globalThis.__workerRequestDevices;

				const videoFrame = await RapierDrawWaterVideo.waterVideoFrame('square');
				const cancelCtrl = new AbortController();
				const cancelScene = globalThis.__testWaterProScene(recipe, videoFrame);
				let cancelledName = '';
				try {
					await RapierDrawWaterVideo.exportDrawingVideo({
						...cancelScene,
						framing: 'square',
						duration: 3,
						signal: cancelCtrl.signal,
						onProgress(ev) {
							if (ev.completed >= 20) cancelCtrl.abort();
						},
					});
				} catch (err) {
					cancelledName = err?.name || '';
				}

				const scene = globalThis.__testWaterProScene(recipe, videoFrame);
				const exported = await RapierDrawWaterVideo.exportDrawingVideo({
					...scene,
					framing: 'square',
					duration: 3,
				});

				const afterSurface = remote.surface(32, 32, {mode: 'water', pixelScale: scale, paper: 'cold-press'});
				await afterSurface.applyWater(strokeAction('ultramarine', 10, 14, 7));
				const afterRead = await remote.read(afterSurface, {bounds: true});
				afterSurface.drop();
				await remote.flush();

				const pageDevicesAfterExport = globalThis.__pageRequestDevices;
				const workerDevicesAfterExport = globalThis.__workerRequestDevices;

				const mp4 = new Uint8Array(await exported.blob.arrayBuffer());
				const dv = new DataView(mp4.buffer, mp4.byteOffset, mp4.byteLength);
				const boxes = (start, end) => {
					const map = new Map();
					let at = start;
					while (at < end) {
						const size = dv.getUint32(at);
						const type = String.fromCharCode(mp4[at + 4], mp4[at + 5], mp4[at + 6], mp4[at + 7]);
						map.set(type, {start: at + 8, end: at + size});
						at += size;
					}
					return map;
				};
				const root = boxes(0, mp4.length);
				const moov = root.get('moov');
				const trak = boxes(moov.start, moov.end).get('trak');
				const mdia = boxes(trak.start, trak.end).get('mdia');
				const minf = boxes(mdia.start, mdia.end).get('minf');
				const stbl = boxes(minf.start, minf.end).get('stbl');
				const stblMap = boxes(stbl.start, stbl.end);
				const stsd = stblMap.get('stsd');
				const avc1 = boxes(stsd.start + 8, stsd.end).get('avc1');
				const avcC = boxes(avc1.start + 78, avc1.end).get('avcC');
				const description = mp4.slice(avcC.start, avcC.end);
				const codecHex = [...description.slice(1, 4)].map(b => b.toString(16).padStart(2, '0')).join('');
				const stsz = stblMap.get('stsz');
				const sampleCount = dv.getUint32(stsz.start + 8);
				const stco = stblMap.get('stco');
				let offset = dv.getUint32(stco.start + 8);
				const stss = stblMap.get('stss');
				const keyCount = dv.getUint32(stss.start + 4);
				const keySet = new Set(Array.from({length: keyCount}, (_, i) => dv.getUint32(stss.start + 8 + i * 4) - 1));

				const sampleIndices = [2, 30, 58, 88];
				const captured = new Map();
				const probeW = 64, probeH = 64;
				const probeCanvas = new OffscreenCanvas(probeW, probeH);
				const probeCtx = probeCanvas.getContext('2d', {willReadFrequently: true});
				let decodedIndex = 0;
				const decoder = new VideoDecoder({
					output(vf) {
						const idx = decodedIndex++;
						if (sampleIndices.includes(idx)) {
							probeCtx.clearRect(0, 0, probeW, probeH);
							probeCtx.drawImage(vf, 0, 0, probeW, probeH);
							captured.set(idx, new Uint8Array(probeCtx.getImageData(0, 0, probeW, probeH).data));
						}
						vf.close();
					},
					error(err) { throw err; },
				});
				decoder.configure({codec: 'avc1.' + codecHex, codedWidth: exported.width, codedHeight: exported.height, description});
				for (let i = 0; i < sampleCount; i++) {
					const sz = dv.getUint32(stsz.start + 12 + i * 4);
					decoder.decode(new EncodedVideoChunk({
						type: keySet.has(i) ? 'key' : 'delta',
						timestamp: Math.round(i * 1000000 / 30),
						data: mp4.subarray(offset, offset + sz),
					}));
					offset += sz;
				}
				await decoder.flush();
				decoder.close();

				const refBoard = new OffscreenCanvas(exported.width, exported.height);
				const refCtx = refBoard.getContext('2d', {alpha: false});
				const groundImg = await scene.ground();
				const step = scene.steps[0];
				const stepImg = await step.image();
				const finalImg = await scene.final();
				const renderRef = fullPixels => {
					refCtx.globalAlpha = 1;
					refCtx.drawImage(groundImg, 0, 0);
					if (fullPixels) {
						const tmp = new OffscreenCanvas(read.pixels.width, read.pixels.height);
						const sub = new Uint8ClampedArray(read.pixels.width * read.pixels.height * 4);
						for (let y = 0; y < read.pixels.height; y++) {
							const srcStart = ((read.box.y0 + y) * width + read.box.x0) * 4;
							sub.set(fullPixels.data.subarray(srcStart, srcStart + read.pixels.width * 4), y * read.pixels.width * 4);
						}
						tmp.getContext('2d').putImageData(new ImageData(sub, read.pixels.width, read.pixels.height), 0, 0);
						refCtx.setTransform(...step.matrix);
						refCtx.imageSmoothingEnabled = true;
						refCtx.imageSmoothingQuality = 'high';
						refCtx.drawImage(tmp, 0, 0);
						refCtx.resetTransform();
					}
					probeCtx.clearRect(0, 0, probeW, probeH);
					probeCtx.drawImage(refBoard, 0, 0, probeW, probeH);
					return new Uint8Array(probeCtx.getImageData(0, 0, probeW, probeH).data);
				};
				const refIntro = renderRef(null);
				const refStroke1 = renderRef(stroke1Full.pixels);
				const refStroke2 = renderRef(stroke2Full.pixels);
				refCtx.globalAlpha = 1;
				refCtx.drawImage(groundImg, 0, 0);
				refCtx.drawImage(stepImg, 0, 0);
				refCtx.drawImage(finalImg, 0, 0);
				probeCtx.clearRect(0, 0, probeW, probeH);
				probeCtx.drawImage(refBoard, 0, 0, probeW, probeH);
				const refOutro = new Uint8Array(probeCtx.getImageData(0, 0, probeW, probeH).data);

				const mae = (a, b) => {
					let sum = 0, n = 0;
					for (let i = 0; i < a.length; i += 4) {
						sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
						n += 3;
					}
					return sum / n;
				};

				return {
					pageDevicesBeforeExport,
					pageRequestDevices: pageDevicesAfterExport,
					workerDevicesBeforeExport,
					workerRequestDevices: workerDevicesAfterExport,
					cancelledName,
					paintedAfterExport: !!afterRead.box,
					frames: exported.frames,
					decodedFrames: decodedIndex,
					mp4Bytes: mp4.byteLength,
					maeIntro: mae(captured.get(2), refIntro),
					maeStroke1: mae(captured.get(30), refStroke1),
					maeStroke2: mae(captured.get(58), refStroke2),
					maeOutro: mae(captured.get(88), refOutro),
					stroke1DiffersFromIntro: mae(captured.get(30), refIntro),
					stroke2DiffersFromStroke1: mae(captured.get(58), refStroke1),
				};
			})()`,
		});
		if (evaluated.exceptionDetails) {
			throw new Error(evaluated.exceptionDetails.exception?.description || evaluated.exceptionDetails.text);
		}
		const out = evaluated.result.value;
		assert.equal(out.cancelledName, 'AbortError');
		assert.equal(out.paintedAfterExport, true);
		assert.equal(out.frames, 90);
		assert.equal(out.decodedFrames, 90);
		assert.ok(out.maeIntro < 3.5, 'intro frame matches blank paper ground: ' + out.maeIntro);
		assert.ok(out.maeStroke1 < 4.5, 'mid-video frame matches replay after first stroke: ' + out.maeStroke1);
		assert.ok(out.maeStroke2 < 4.5, 'late-video frame matches replay after second stroke: ' + out.maeStroke2);
		assert.ok(out.maeOutro < 3.5, 'outro frame matches final painting: ' + out.maeOutro);
		assert.ok(out.stroke1DiffersFromIntro > 5, 'first stroke visibly paints on the video');
		assert.ok(out.stroke2DiffersFromStroke1 > 5, 'second stroke visibly paints on the video');
		assert.equal(out.workerRequestDevices, 1, 'shared paint worker opens one GPU device');
		assert.equal(out.pageRequestDevices, 0, 'exporting a Water video creates no GPU device on the page');
	} finally {
		const exited = new Promise(r => proc.once('exit', r));
		if (sendCdp && ws?.readyState === 1) {
			await Promise.race([sendCdp('Browser.close').catch(() => {}), new Promise(r => setTimeout(r, 500))]);
		}
		try { ws?.close(); } catch {}
		if (proc.pid) {
			try { process.kill(-proc.pid, 'SIGKILL'); } catch {}
		}
		try { proc.kill('SIGKILL'); } catch {}
		proc.stdout?.destroy();
		proc.stderr?.destroy();
		await Promise.race([exited, new Promise(r => setTimeout(r, 1000))]);
		server.closeAllConnections?.();
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});
