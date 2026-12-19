import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import * as WaterData from './water-data.mjs';
import {toLinear, waterMixes} from './water-color.mjs';
import * as watercolorOrder from './watercolor-order.mjs';
import {launch, openPage} from '../tools/witness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

function oklabFromSrgb(rgb) {
	const lin = rgb.map(x => x < 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
	const [l, m, s] = [
		[0.4122214708, 0.5363325363, 0.0514459929],
		[0.2119034982, 0.6806995451, 0.1073969566],
		[0.0883024619, 0.2817188376, 0.6299787005],
	].map(row => Math.cbrt(row.reduce((sum, w, i) => sum + w * Math.max(0, lin[i]), 0)));
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

function oklabDistance(rgbA, rgbB) {
	const a = oklabFromSrgb(rgbA);
	const b = oklabFromSrgb(rgbB);
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function hexToSrgb(hex) {
	return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function realWaterPigmentColour(value) {
	const pigment = WaterData.admitWaterPigment(value);
	if (!pigment) return null;
	if (typeof pigment === 'string') return WaterData.waterPigmentById(pigment).colour;
	const c = pigment.coefficients;
	const scale = pigment.source === 'pigment' ? 0.55 : 1;
	const linear = toLinear(c.map((v, i) => i < 7 ? v * scale : v));
	const white = 1 - Math.exp(-2.2 * Math.max(0, c[7] ?? 0));
	const enc = v => {
		const x = Math.max(0, Math.min(1, v));
		return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
	};
	return '#' + linear.map((v, i) => Math.round(enc(v * (1 - white) + [0.96, 0.955, 0.94][i] * white) * 255).toString(16).padStart(2, '0')).join('');
}

function makeWaterUiSandbox() {
	const storage = new Map();
	let pendingDropper = null;
	let lastDialog = null;
	const engine = {
		...WaterData,
		waterMixes,
		waterPigmentColour: realWaterPigmentColour,
	};
	const context = {
		console,
		structuredClone,
		JSON,
		Math,
		Number,
		String,
		Boolean,
		Array,
		Object,
		Set,
		Map,
		Promise,
		Error,
		TypeError,
		RangeError,
		Uint8Array,
		TextEncoder,
		TextDecoder,
		setTimeout,
		clearTimeout,
		AbortController,
		crypto: {randomUUID: () => '00000000-0000-4000-8000-000000000001'},
		localStorage: {
			getItem: k => storage.has(k) ? storage.get(k) : null,
			setItem: (k, v) => storage.set(k, String(v)),
		},
		document: {
			activeElement: null,
			createElement: () => ({style: {}, className: '', click() {}, append() {}, appendChild() {}, setAttribute() {}}),
		},
		RAPIER_DRAW_ICON_WRAP: svg => `<svg>${svg}</svg>`,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RAPIER_PAINT_ICON_WATER: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_FIRM: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_LIGHT: '<svg></svg>',
		RAPIER_PAINT_GRAIN: 1,
		RapierWatercolorOrder: watercolorOrder,
		RapierDrawWater: engine,
		RapierPlatform: {
			environment: {id: 'android', app: 'rapier'},
			pro: {
				offered: true,
				available: true,
				owns: () => true,
				authorize: async () => ({authorized: true}),
			},
			water: {
				offered: true,
				available: true,
				authorize: async () => ({authorized: true}),
			},
			waterPro: {
				offered: true,
				available: true,
				authorize: async () => ({authorized: true}),
			},
		},
		_rapierDrawClamp: (v, a, b) => Math.max(a, Math.min(b, v)),
		_rapierDrawEscapeAttr: s => String(s),
		_rapierDrawNativeChrome: () => false,
		_rapierWatercolorApp: () => false,
		_rapierWatercolorDemo: () => false,
		_rapierDrawTool: () => 'water',
		_rapierDrawSetTool: async () => {},
		_rapierDrawSelection: () => [],
		_rapierDrawEditSelection: () => {},
		_rapierDrawCommand: async fn => fn(),
		_rapierBgCommit: () => {},
		_rapierPaintSyncSet: () => {},
		_rapierPaintHeadChipHTML: () => '',
		_rapierDrawCloseSettingPanels: () => {},
		_rapierDrawChoiceAvailable: () => true,
		_rapierWaterAllPigments: () => WaterData.WATER_PIGMENTS,
		_rapierWaterAllBrushes: () => WaterData.WATER_BRUSHES,
		_rapierDrawOpenDropper: async (_mode, onPick) => { pendingDropper = onPick; },
		_openFieldDialog: config => {
			const spans = (config.fields?.[0]?.options || []).map(() => {
				const node = {
					insertedChip: null,
					before(chip) { this.insertedChip = chip; },
				};
				return node;
			});
			lastDialog = {
				config,
				spans,
				close() {},
				signal: new AbortController().signal,
				overlay: {
					querySelectorAll: sel => sel === '.link-dialog__choice > span' ? spans : [],
				},
			};
			return lastDialog;
		},
		showToast: () => {},
		_rapierDrawState: {
			open: true,
			session: 1,
			tool: 'water',
			recipe: {canvas: {w: 360, h: 240}, shapes: [], strokes: []},
			undoStack: [],
			redoStack: [],
		},
	};
	context.globalThis = context;
	context.window = context;
	vm.createContext(context);
	for (const rel of ['water-pro.js', 'water-tool.js', 'controls.js']) {
		const code = fs.readFileSync(path.join(here, rel), 'utf8');
		vm.runInContext(code, context, {filename: rel});
	}
	context._rapierWaterOwner = () => ({
		offered: true,
		available: true,
		authorize: async () => ({authorized: true}),
	});
	context._rapierWaterProAuthorize = async () => true;
	context._rapierWaterProAuthorizeActions = async () => true;
	context._rapierWaterProLocked = () => false;
	context._rapierWaterProOffered = () => true;
	context._rapierWaterProAvailable = () => true;
	context._rapierWaterProFree = () => true;
	context._rapierWaterCarried = () => true;
	return {
		context,
		async pickViaWaterProFind(hex, choiceIndex = 0) {
			pendingDropper = null;
			lastDialog = null;
			await context._rapierWaterProFind();
			assert.equal(typeof pendingDropper, 'function');
			pendingDropper(hex);
			assert.ok(lastDialog);
			const bg = String(lastDialog.spans[choiceIndex]?.insertedChip?.style?.background || '');
			const match = bg.match(/50%,\s*(#[0-9a-fA-F]{6})\s+50%/);
			assert.ok(match, `expected split chip gradient in "${bg}"`);
			const chipHex = match[1].toLowerCase();
			const prepared = await lastDialog.config.prepare([String(choiceIndex)]);
			await lastDialog.config.onOk([String(choiceIndex)], prepared);
			const st = context._rapierWaterState();
			return {
				chipHex,
				pigment: structuredClone(st.pigment),
				load: st.load,
				water: st.water,
				dotHex: context._rapierWaterPigmentColour(),
			};
		},
		async pickViaControls(hex, choiceIndex = 0) {
			const findRes = await context.RapierControls.invoke('findMix.hex', hex);
			assert.equal(findRes.ok, true);
			const options = JSON.parse(context.RapierControls.state().values.findMixOptions);
			const chipHex = options[choiceIndex].hex.toLowerCase();
			const useRes = await context.RapierControls.invoke('findMix.use', choiceIndex);
			assert.equal(useRes.ok, true);
			const st = context._rapierWaterState();
			return {
				chipHex,
				pigment: structuredClone(st.pigment),
				load: st.load,
				water: st.water,
				dotHex: context.RapierControls.state().values.pigmentHex.toLowerCase(),
			};
		},
	};
}

function startStaticServer() {
	const mimes = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json'};
	const server = http.createServer((req, res) => {
		const u = new URL(req.url, 'http://127.0.0.2');
		if (u.pathname === '/water-test.html') {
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

test('Use mix keeps its solved water dilution and paints the color the chip beside it shows', async () => {
	if (!process.env.RAPIER_CHROME && fs.existsSync('/usr/lib/chromium/chromium')) {
		process.env.RAPIER_CHROME = '/usr/lib/chromium/chromium';
		process.env.RAPIER_WITNESS_ANY_BROWSER = '1';
	}
	process.env.RAPIER_WITNESS_WEBGPU = '1';

	const ui = makeWaterUiSandbox();
	const cases = [];

	cases.push({name: '1-paint pale wash (#a8c8e8)', ...(await ui.pickViaWaterProFind('#a8c8e8', 0))});
	cases.push({name: '2-paint pale wash (#e8c4d8)', ...(await ui.pickViaWaterProFind('#e8c4d8', 0))});
	cases.push({name: '2-paint light wash (#7fc4a8)', ...(await ui.pickViaWaterProFind('#7fc4a8', 0))});

	ui.context._rapierDrawState.waterMixing = true;
	ui.context._rapierWaterStrength('tea');
	ui.context._rapierWaterSet('pigment', 'pyrrol-scarlet');
	cases.push({name: 'controls findMix.use with Mix and Tea prior state (#2e6f4e)', ...(await ui.pickViaControls('#2e6f4e', 0))});

	const server = await startStaticServer();
	const port = server.address().port;
	const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'water-use-mix-'));
	const browser = await launch(profile);
	let page;
	try {
		page = await openPage(browser, `http://127.0.0.2:${port}/water-test.html`, null);
		const painted = await page.eval(`(async (items) => {
			const W = await import('/repo/draw/water.mjs');
			const surface = new W.WaterSurface(96, 48, {pixelScale: 1, paper: 'hot-press'});
			await surface.ready;
			const out = [];
			try {
				for (const item of items) {
					await surface.clear();
					await surface.applyWater({
						kind: 'stroke',
						seed: 11,
						brush: 'water/round',
						tool: 'brush',
						pigment: item.pigment,
						paper: 'hot-press',
						controls: {size: 15, water: item.water, load: item.load, firm: true, light: 1},
						paths: [[[12, 24, 0.7, 0], [36, 24, 0.7, 1], [60, 24, 0.7, 2], [84, 24, 0.7, 3]]]
					});
					const patch = await surface.toRGBA8({x0: 44, y0: 22, x1: 52, y1: 26});
					let r = 0, g = 0, b = 0, n = 0;
					for (let i = 0; i < patch.data.length; i += 4) {
						const a = patch.data[i + 3] / 255;
						r += (patch.data[i] / 255) * a + (1 - a);
						g += (patch.data[i + 1] / 255) * a + (1 - a);
						b += (patch.data[i + 2] / 255) * a + (1 - a);
						n++;
					}
					out.push([r / n, g / n, b / n]);
				}
			} finally {
				surface.dispose();
			}
			return out;
		})(${JSON.stringify(cases)})`);

		for (let i = 0; i < cases.length; i++) {
			const c = cases[i];
			const chipRgb = hexToSrgb(c.chipHex);
			const paintedRgb = painted[i];
			const strokeDist = oklabDistance(paintedRgb, chipRgb);
			const dotDist = oklabDistance(hexToSrgb(c.dotHex), chipRgb);
			console.log('USE_MIX_CASE', JSON.stringify({
				name: c.name,
				chipHex: c.chipHex,
				dotHex: c.dotHex,
				paintedHex: '#' + paintedRgb.map(v => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0')).join(''),
				strokeOklab: +strokeDist.toFixed(4),
				dotOklab: +dotDist.toFixed(4),
			}));
			assert.ok(
				strokeDist < 0.1,
				`${c.name}: painted stroke OKLab distance ${strokeDist.toFixed(4)} >= 0.1 from chip ${c.chipHex}`
			);
			assert.ok(
				dotDist < 0.1,
				`${c.name}: pigment dot ${c.dotHex} OKLab distance ${dotDist.toFixed(4)} >= 0.1 from chip ${c.chipHex}`
			);
		}
	} finally {
		try { page?.ws?.close(); } catch {}
		try { browser.proc.kill('SIGKILL'); } catch {}
		await new Promise(r => setTimeout(r, 150));
		server.closeAllConnections?.();
		server.close();
		fs.rmSync(profile, {recursive: true, force: true});
	}
});
