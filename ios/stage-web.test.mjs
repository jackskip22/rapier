// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

import {checkAppIconPng, extractPageVersion, stageWatercolorWeb, stripExternalPurchaseMarkup} from './stage-web.mjs';
import {collectExportedAttachments, prepareSigningFiles, selectSimulators, signingKeyPem} from './ci-helpers.mjs';
import {PREFERENCE_ACCENTS, PREFERENCE_DEFINITIONS} from '../shell/preferences.mjs';
import {saveFileBytes} from '../shell/file-bytes.mjs';
import {pageProductsSource} from '../family/products.mjs';
import * as RapierLedgerActual from '../kit/rapier-ledger.mjs';
import {proStateSource} from '../family/pro-state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

async function loadNativeTransport() {
	const kitPath = join(repoRoot, 'kit', 'json-depth.mjs');
	if (existsSync(kitPath)) {
		return await import(pathToFileURL(join(repoRoot, 'shell', 'native-transport.mjs')).href);
	}
	const raw = readFileSync(join(repoRoot, 'shell', 'native-transport.mjs'), 'utf8')
		.replace(/^import\s+[^\n]+\n/gm, '')
		.replace(/^export\s+/gm, '');
	const sandbox = {
		JsonDepthGuard: class { write() {} },
		MAX_TEXT_BYTES: 64 * 1024 * 1024,
		TextEncoder,
		TextDecoder,
		URL,
		Uint8Array,
		ArrayBuffer,
		SharedArrayBuffer: globalThis.SharedArrayBuffer,
		DataView,
		Object,
		Number,
		Boolean,
		Map,
		TypeError,
		RangeError,
		JSON,
		atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
		btoa: bin => Buffer.from(bin, 'binary').toString('base64'),
	};
	return vm.runInNewContext(
		raw + '\n;({encodeFrame, decodeFrame, createNativeTransport, NATIVE_BYTE_OPS});',
		sandbox,
		{filename: 'shell/native-transport.mjs'},
	);
}

function extractSwiftBootstrapUserScript() {
	const swift = readFileSync(join(repoRoot, 'ios', 'Watercolor', 'RapierBridge.swift'), 'utf8');
	const match = /let source = """\n([\s\S]*?)\n        """/.exec(swift);
	assert.ok(match, 'Could not extract makeBootstrapUserScript() from RapierBridge.swift');
	return match[1]
		.replace(/\\\(windowSlot\)/g, '1')
		.replace(/\\\(partsLiteral\)/g, "'drawing'")
		.replace(/\\\(chromeLine\)/g, '')
		.replace(/\\\(initialSuppressTouch \? "true" : "false"\)/g, 'false')
		.replace(/\\\(Self\.hostHandlerName\)/g, 'rapierHost')
		.replace(/\\\(Self\.intakeHandlerName\)/g, 'rapierIntake');
}

test('empty Watercolor paper omits page instructions only in the iOS app', () => {
	const draw = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');
	const words = /const RAPIER_DRAW_HINT_WORDS = \{[\s\S]*?\n\};/.exec(draw)?.[0];
	const setter = /function _rapierDrawSetHint\(\) \{[\s\S]*?\n\}/.exec(draw)?.[0];
	assert.ok(words && setter, 'The empty-paper hint owner could not be loaded');
	const environments = [
		{id: 'ios', app: 'watercolor'},
		{id: 'ios', app: 'rapier'},
		{id: 'web', app: 'watercolor'},
		{id: 'android', app: 'watercolor'},
		{id: 'windows', app: 'watercolor'},
		null,
	];
	for (const environment of environments) {
		for (const tool of ['water', 'brush', 'unknown']) {
			const state = {tool, hintEl: {textContent: 'stale hint'}};
			const context = {_rapierDrawState: state};
			if (environment) context.RapierPlatform = {environment};
			const pageHint = vm.runInNewContext(words + '\n' + setter +
				'\n_rapierDrawSetHint(); RAPIER_DRAW_HINT_WORDS[_rapierDrawState.tool] || RAPIER_DRAW_HINT_WORDS.brush;', context);
			const nativeWatercolor = environment?.id === 'ios' && environment?.app === 'watercolor';
			assert.equal(state.hintEl.textContent, nativeWatercolor ? '' : pageHint,
				`${environment?.id || 'no host'}/${environment?.app || 'no app'}/${tool}`);
			assert.ok(pageHint.length > 0, 'Other platforms retain a useful tool hint');
		}
	}
});

function drawRotationFixture(width, height, classes = ['rapier-draw-surface--ios', 'rapier-draw-surface--native-chrome']) {
	const draw = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');
	const functions = ['_rapierDrawViewBaseReset', '_rapierDrawViewFollowStage', '_rapierDrawFollowStage'].map(name => {
		const source = new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}').exec(draw)?.[0];
		assert.ok(source, name + ' could not be loaded');
		return source;
	}).join('\n');
	let stage = {width, height};
	const state = {
		now: () => Date.now(), open: true, canvasFollowsStage: true, recipe: {canvas: {w: width, h: height}, strokes: [], shapes: []},
		view: {x: 0, y: 0, k: 1}, viewInset: 0, openWindow: {w: width, h: height, bars: ',,,'},
		undoStack: [], redoStack: [], svgRoot: {getBoundingClientRect: () => stage},
		surface: {classList: {contains: name => classes.includes(name)}},
	};
	RapierLedgerActual.initDrawingLedgerState(state, state.recipe);
	const context = vm.createContext({
		RapierLedger: RapierLedgerActual,
		_rapierDrawState: state, innerWidth: width, innerHeight: height,
		document: {documentElement: {style: {getPropertyValue: () => ''}}},
		_rapierDrawView: () => state.view,
		_rapierDrawPaperView: recipe => ({x: 0, y: 0, w: recipe.canvas.w, h: recipe.canvas.h}),
		_rapierDrawBarsRoom: () => 0,
		_rapierDrawHasContent: recipe => recipe.shapes.length > 0,
		_rapierDrawHistoryRecipe: () => JSON.stringify(state.recipe),
		_rapierDrawRenderAll() {}, _rapierDrawApplyView() {}, _rapierPaintCloseLayer() {},
	});
	vm.runInContext(functions + '\n_rapierDrawViewBaseReset();', context);
	return {
		state,
		resize(windowWidth, windowHeight, stageWidth = windowWidth, stageHeight = windowHeight) {
			context.innerWidth = windowWidth; context.innerHeight = windowHeight;
			stage = {width: stageWidth, height: stageHeight};
			vm.runInContext('_rapierDrawViewFollowStage(); _rapierDrawFollowStage();', context);
		},
		paperFrame() {
			const v = state.view, scale = stage.width / (state.viewBase.w / v.k);
			return [-v.x * scale, -v.y * scale, state.recipe.canvas.w * scale, state.recipe.canvas.h * scale];
		},
	};
}

test('empty native iOS paper waits for both stage dimensions after phased rotation', () => {
	for (const [portraitWidth, portraitHeight] of [[1032, 1376], [390, 844]]) {
		for (const [width, height] of [[portraitWidth, portraitHeight], [portraitHeight, portraitWidth]]) {
			for (const first of ['width', 'height']) {
				const fixture = drawRotationFixture(width, height), state = fixture.state;
				const label = `${width}x${height}, ${first} first`;
				fixture.resize(height, width, first === 'width' ? height : width, first === 'height' ? width : height);
				assert.deepEqual([state.recipe.canvas.w, state.recipe.canvas.h], [width, height], label + ': intermediate stage changed paper');
				assert.deepEqual([state.openWindow.w, state.openWindow.h], [width, height], label + ': rotation was consumed before the stage finished');
				fixture.resize(height, width);
				assert.deepEqual([state.recipe.canvas.w, state.recipe.canvas.h], [height, width], label + ': paper missed the completed stage');
				const expected = [0, 0, height, width];
				fixture.paperFrame().forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-6, label + ': visible paper does not fill the viewport'));
				assert.equal(state.recipe.shapes.length, 0);
				assert.equal(state.recipe.strokes.length, 0);
				assert.equal(state.undoStack.length, 0);
				assert.equal(state.redoStack.length, 0);
			}
		}
	}
});

test('native iOS rotation preserves saved, authored, and pending painting dimensions', () => {
	const cases = [
		state => { state.canvasFollowsStage = false; },
		state => { state.recipe.shapes.push({id: 'ink', x: 20, y: 30, w: 40, h: 50}); },
		state => { state.recipe.strokes.push({points: [[20, 30], [40, 50]]}); },
		state => { RapierLedgerActual.drawingPushSnapshot(state, {recipe: structuredClone(state.recipe)}); },
		state => {
			const snap = RapierLedgerActual.drawingPushSnapshot(state, {recipe: structuredClone(state.recipe)});
			RapierLedgerActual.drawingSealSnapshot(state, snap, {delta: {shapes: {s1: {before: null, after: {id: 's1', recognized: 'line', stroke: 0, geom: {x1: 0, y1: 0, x2: 10, y2: 10}}}}}}, state.recipe);
			RapierLedgerActual.drawingNavigate(state, false);
		},
		state => { state.waterStrokes = [{finished: false}]; },
		state => { state.paintLayer = {surface: {bounds: () => ({x: 20, y: 30, w: 40, h: 50})}}; },
	];
	for (const prepare of cases) {
		const fixture = drawRotationFixture(1376, 1032), state = fixture.state;
		prepare(state);
		const before = JSON.stringify({recipe: state.recipe, undo: state.undoStack, redo: state.redoStack});
		fixture.resize(1032, 1376, 1376, 1376);
		fixture.resize(1032, 1376);
		assert.equal(JSON.stringify({recipe: state.recipe, undo: state.undoStack, redo: state.redoStack}), before);
		assert.equal(state.canvasFollowsStage, false);
	}
});

test('other hosts still size empty paper to a rotated stage with page chrome', () => {
	for (const classes of [[], ['rapier-draw-surface--ios'], ['rapier-draw-surface--native-chrome']]) {
		const fixture = drawRotationFixture(390, 844, classes), state = fixture.state;
		fixture.resize(844, 390, 844, 340);
		assert.deepEqual([state.recipe.canvas.w, state.recipe.canvas.h], [844, 340]);
		assert.deepEqual([state.openWindow.w, state.openWindow.h], [844, 390]);
	}
});

for (const kind of ['Action', 'Response']) test('WKNavigationDelegate ' + kind + ' policy keeps the SDK completion contract', () => {
	const swift = readFileSync(join(repoRoot, 'ios', 'Watercolor', 'WatercolorViewController.swift'), 'utf8');
	const signature = new RegExp('decidePolicyFor\\s+\\w+:\\s*WKNavigation' + kind + ',\\s*' +
		'decisionHandler:\\s*((?:@\\w+\\s+)*)\\(WKNavigation' + kind + 'Policy\\)\\s*->\\s*Void').exec(swift);
	assert.ok(signature, 'Missing WebKit ' + kind.toLowerCase() + ' policy callback');
	const attributes = new Set(signature[1].match(/@\w+/g));
	for (const attribute of ['@escaping', '@MainActor', '@Sendable']) {
		assert.ok(attributes.has(attribute), 'WebKit ' + kind.toLowerCase() + ' decisionHandler needs ' + attribute +
			' to match the optional WKNavigationDelegate method');
	}
});

test('extractPageVersion reads x.y.z version from rapier.html meta tag', () => {
	assert.equal(
		extractPageVersion('<!doctype html><meta charset="utf-8"><meta name="rapier-version" content="1.2.81">'),
		'1.2.81',
	);
	assert.throws(() => extractPageVersion('<html></html>'), /rapier-version/);
});

test('checkAppIconPng admits only a 1024x1024 8-bit RGB PNG', () => {
	const chunk = (type, payload = Buffer.alloc(0)) => {
		const head = Buffer.alloc(8);
		head.writeUInt32BE(payload.length, 0);
		head.write(type, 4, 'ascii');
		return Buffer.concat([head, payload, Buffer.alloc(4)]);
	};
	const png = (width, height, colorType) => {
		const ihdr = Buffer.alloc(13);
		ihdr.writeUInt32BE(width, 0);
		ihdr.writeUInt32BE(height, 4);
		ihdr[8] = 8;
		ihdr[9] = colorType;
		return Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk('IHDR', ihdr),
			chunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])),
			chunk('IEND'),
		]);
	};
	checkAppIconPng(png(1024, 1024, 2));
	assert.throws(() => checkAppIconPng(png(1024, 1024, 6)), /no alpha/);
	assert.throws(() => checkAppIconPng(png(512, 512, 2)), /1024x1024/);
	assert.throws(() => checkAppIconPng(Buffer.from('not a png at all, just some text bytes')), /not a PNG/);
});

function writeProfile(scratch, html, parts, profile = 'watercolor-strict') {
	const page = join(scratch, 'dist', 'watercolor-strict');
	mkdirSync(join(page, 'parts'), {recursive: true});
	writeFileSync(join(page, 'rapier.html'), html);
	const pins = parts.map(([id, text]) => {
		const bytes = Buffer.from(text), file = `rapier-${id}-${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.txt`;
		writeFileSync(join(page, 'parts', file), bytes);
		return {id, file, bytes: bytes.length, sri: createHash('sha384').update(bytes).digest('base64')};
	});
	writeFileSync(join(page, 'BUILD.json'), JSON.stringify({profile, page: {parts: pins}}));
	return {page, pins};
}

test('stageWatercolorWeb stages the Watercolor profile\'s page and the parts its receipt pins, and writes manifest + xcconfig', async () => {
	const scratch = mkdtempSync(join(tmpdir(), 'watercolor-ios-stage-'));
	try {
		mkdirSync(join(scratch, 'ios'), {recursive: true});
		writeFileSync(join(scratch, 'LICENSE'), 'AGPL-3.0-only\n');
		writeFileSync(join(scratch, 'LICENSE-MIT'), 'MIT\n');
		const {page, pins} = writeProfile(scratch, '<!doctype html><html><head><meta name="rapier-version" content="1.2.81"></head><body></body></html>\n',
			[['drawing', 'drawing-part-runtime-payload'], ['partshared', 'shared-part-payload']]);
		const drawingFile = pins[0].file;

		const result = await stageWatercolorWeb({
			repoDir: scratch,
			iosDir: join(scratch, 'ios'),
			buildNumber: '42',
		});

		assert.equal(result.version, '1.2.81');
		assert.equal(result.buildNumber, 42);
		assert.equal(Object.hasOwn(result, 'productId'), false);
		assert.deepEqual(result.carriedParts, ['drawing', 'partshared']);
		assert.equal(result.parts.length, 2);
		assert.equal(result.parts[0].file, drawingFile);
		assert.ok(existsSync(join(result.outDir, 'rapier.html')));
		assert.ok(existsSync(join(result.outDir, 'parts', drawingFile)));
		assert.equal(result.iconStaged, false);
		assert.ok(!existsSync(join(scratch, 'ios', 'Watercolor', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-1024.png')));
		const slot = JSON.parse(readFileSync(join(scratch, 'ios', 'Watercolor', 'Assets.xcassets', 'AppIcon.appiconset', 'Contents.json'), 'utf8'));
		assert.equal(slot.images[0].filename, undefined);
		await assert.rejects(stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '42', release: true}), /app icon/);

		const notes = Buffer.from('notes-part-runtime-payload');
		const notesFile = `rapier-notes-${createHash('sha256').update(notes).digest('hex').slice(0, 16)}.txt`;
		writeFileSync(join(page, 'parts', notesFile), notes);
		await assert.rejects(stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '42'}), /does not name/);
		rmSync(join(page, 'parts', notesFile));
		const receipt = JSON.parse(readFileSync(join(page, 'BUILD.json'), 'utf8'));
		receipt.page.parts[1].bytes += 1;
		writeFileSync(join(page, 'BUILD.json'), JSON.stringify(receipt));
		await assert.rejects(stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '42'}), /disagrees with the Watercolor receipt/);
		writeFileSync(join(page, 'BUILD.json'), JSON.stringify({profile: 'watercolor', page: {parts: pins}}));
		await assert.rejects(stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '42'}), /not a Watercolor strict profile receipt/);
		writeFileSync(join(page, 'BUILD.json'), JSON.stringify({profile: 'full', page: {parts: pins}}));
		await assert.rejects(stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '42'}), /not a Watercolor strict profile receipt/);

		const xcconfig = readFileSync(result.xcconfigPath, 'utf8');
		assert.match(xcconfig, /RAPIER_MARKETING_VERSION = 1\.2\.81/);
		assert.match(xcconfig, /RAPIER_BUILD_NUMBER = 42/);
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}
});

test('RapierBridge.swift WKUserScript + shell/platform.js + shell/parts.js run free capabilities, SaveAs, and Intake without buying', async () => {
	const transport = await loadNativeTransport();
	let activeTransfer = null;
	let intakeOpened = false;
	const hostOperations = [];

	const deliverToPage = (channel, obj) => {
		const b64 = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
		context.__rapierDeliver(channel, b64);
	};

	const makeStorage = () => {
		const m = new Map();
		return {getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear()};
	};
	const context = {
		localStorage: makeStorage(),
		sessionStorage: makeStorage(),
		console,
		URL,
		Blob,
		Uint8Array,
		ArrayBuffer,
		DataView,
		TextEncoder,
		TextDecoder,
		Promise,
		Map,
		Set,
		WeakMap,
		Object,
		Number,
		Boolean,
		Math,
		Date,
		RegExp,
		Error,
		TypeError,
		RangeError,
		DOMException,
		JSON,
		atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
		btoa: bin => Buffer.from(bin, 'binary').toString('base64'),
		isSecureContext: true,
		crypto: webcrypto,
		RapierLedger: {...RapierLedgerActual, sha256State() { const h = createHash('sha256'); return {update(b) { h.update(b); }, finish() { return h.digest('hex'); }}; }},
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		RapierPreferenceDefinitions: Object.freeze({PREFERENCE_ACCENTS, PREFERENCE_DEFINITIONS}),
		RapierFileBytes: Object.freeze({saveFileBytes}),
		RapierNativeTransport: transport,
		location: {
			origin: 'http://127.0.0.1:47190',
			href: 'http://127.0.0.1:47190/rapier.html',
			protocol: 'http:',
			host: '127.0.0.1:47190',
			hostname: '127.0.0.1',
			pathname: '/rapier.html',
			search: '',
			hash: '',
		},
		navigator: {userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15'},
		document: {
			readyState: 'complete',
			visibilityState: 'visible',
			documentElement: {
				classes: new Set(),
				classList: {
					add(c) { context.document.documentElement.classes.add(c); },
					remove(c) { context.document.documentElement.classes.delete(c); },
					contains(c) { return context.document.documentElement.classes.has(c); },
					toggle(c, on) { if (on) context.document.documentElement.classes.add(c); else context.document.documentElement.classes.delete(c); },
				},
				style: {setProperty() {}},
			},
			head: {appendChild() {}},
			createElement: tag => ({tagName: tag.toUpperCase(), textContent: ''}),
			body: {classList: {contains: () => false}},
			getElementById: () => null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
			removeEventListener() {},
		},
		CustomEvent: class CustomEvent {
			constructor(type, init = {}) {
				this.type = type;
				this.detail = init.detail;
			}
		},
		webkit: {
			messageHandlers: {
				rapierHost: {
					postMessage(raw) {
						const msg = JSON.parse(raw);
						if (msg.operation) hostOperations.push(msg.operation);
						if (msg.v === 1 && msg.op === 'transfer.chunk') {
							const chunkBytes = Buffer.from(msg.bytes, 'base64');
							activeTransfer.chunks.push(chunkBytes);
							activeTransfer.received += chunkBytes.length;
							queueMicrotask(() => {
								deliverToPage('host', {
									v: 1,
									op: 'transfer.chunk',
									requestId: msg.requestId,
									generation: msg.generation,
									meta: {ok: true, result: {sequence: msg.meta.sequence, received: activeTransfer.received}},
								});
							});
							return;
						}

						if (msg.operation === 'platform.state') {
							queueMicrotask(() => {
								deliverToPage('host', {
									type: 'response',
									id: msg.id,
									ok: true,
									result: {
										platformId: 'ios',
										capabilities: {
											documentPicker: true,
											saveAs: true,
											artifactExport: true,
											openedFileBinding: true,
											saveInPlace: true,
											share: true,
											windowTheme: true,
											binaryTransport: false,
											carriedFeaturesAvailable: true,
										},
										recents: [],
										pendingIntake: false,
										currentFileBound: false,
									},
								});
							});
						} else if (msg.operation === 'transfer.begin') {
							activeTransfer = {...msg.arguments, chunks: [], received: 0, generation: 'gen-ios-1'};
							queueMicrotask(() => {
								deliverToPage('host', {
									type: 'response',
									id: msg.id,
									ok: true,
									result: {accepted: true, chunkBytes: 131072, generation: 'gen-ios-1'},
								});
							});
						} else if (msg.operation === 'transfer.end') {
							const full = Buffer.concat(activeTransfer.chunks);
							const sha = createHash('sha256').update(full).digest('hex');
							assert.equal(sha, activeTransfer.payloadDigest);
							if (activeTransfer.purpose === 'share') {
								queueMicrotask(() => {
									deliverToPage('host', {type: 'response', id: msg.id, ok: true, result: {shared: true}});
								});
								return;
							}
							queueMicrotask(() => {
								deliverToPage('host', {
									type: 'response',
									id: msg.id,
									ok: true,
									result: {accepted: true, picker: true},
								});
								deliverToPage('host', {
									type: 'event',
									event: 'document.saveResult',
									detail: {
										requestId: activeTransfer.requestId,
										purpose: activeTransfer.purpose,
										documentAuthority: activeTransfer.documentAuthority,
										documentGeneration: activeTransfer.documentGeneration,
										documentRevision: activeTransfer.documentRevision,
										payloadDigest: activeTransfer.payloadDigest,
										payloadLength: activeTransfer.payloadLength,
										status: 'confirmed',
										ok: true,
										verified: true,
										bindingPublished: true,
										destinationName: activeTransfer.name,
										destinationSelected: true,
										fileGeneration: `sha256:${sha}:${full.length}`,
									},
								});
							});
						} else if (msg.operation === 'document.ackSaveResult') {
							queueMicrotask(() => {
								deliverToPage('host', {type: 'response', id: msg.id, ok: true, result: {acknowledged: true}});
							});
						} else if (msg.operation === 'file.open') {
							intakeOpened = true;
							const sampleSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>');
							const sha = createHash('sha256').update(sampleSvg).digest('hex');
							queueMicrotask(() => {
								deliverToPage('host', {type: 'response', id: msg.id, ok: true, result: {started: true, cancelled: false}});
								deliverToPage('intake', {
									type: 'begin',
									id: 1,
									deliveryGeneration: 1,
									generation: 'intake-gen-1',
									name: 'Opened.svg',
									path: '/Documents/Opened.svg',
									documentAuthority: 'ios-file:opened',
									fileGeneration: `sha256:${sha}:${sampleSvg.length}`,
									purpose: 'open',
									binary: false,
									contentType: 'image/svg+xml',
								});
								deliverToPage('intake', {
									v: 1,
									op: 'intake.chunk',
									requestId: '1',
									generation: 'intake-gen-1',
									meta: {sequence: 0},
									bytes: sampleSvg.toString('base64'),
								});
							});
						}
					},
				},
				rapierIntake: {
					postMessage(raw) {
						const msg = JSON.parse(raw);
						if (msg.v === 1 && msg.op === 'intake.chunk' && msg.meta?.ok === true) {
							queueMicrotask(() => {
								deliverToPage('intake', {
									type: 'end',
									id: 1,
									deliveryGeneration: 1,
									fileGeneration: 'sha256:done:64',
								});
							});
						}
					},
				},
			},
		},
	};
	const listeners = new Map();
	context.addEventListener = (type, fn) => {
		if (!listeners.has(type)) listeners.set(type, []);
		listeners.get(type).push(fn);
	};
	context.removeEventListener = () => {};
	context.dispatchEvent = ev => {
		for (const fn of listeners.get(ev.type) || []) fn(ev);
	};
	context.window = context;
	context.globalThis = context;
	context.self = context;
	context.top = context;

	vm.createContext(context);
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), context, {filename: 'rapier-products.js'});
	vm.runInContext(extractSwiftBootstrapUserScript(), context, {filename: 'RapierBridge.swift:WKUserScript'});

	const platformCode = readFileSync(join(repoRoot, 'shell', 'platform.js'), 'utf8');
	vm.runInContext(platformCode, context, {filename: 'shell/platform.js'});

	assert.equal(context.RapierPlatform.environment.carriedFeaturesAvailable, false, 'capabilities wait for the host handshake');
	await context.RapierPlatform.environment.ready();

	assert.equal(context.RapierPlatform.environment.id, 'ios');
	assert.equal(context.RapierPlatform.environment.app, 'watercolor');
	assert.equal(context.RapierPlatform.environment.store, false);
	assert.equal(context.RapierPlatform.environment.native, true);
	assert.ok(context.document.documentElement.classes.has('rapier-watercolor-app'));

	assert.equal(context.RapierPlatform.environment.carriedFeaturesAvailable, true);
	assert.equal(context.RapierPlatform.pro.supported, false);
	for (const action of ['purchase', 'restore', 'refresh', 'review']) {
		assert.equal(context.RapierPlatform.pro[action], null, 'iOS exposes no ' + action + ' action');
	}
	assert.deepEqual(hostOperations, ['platform.state']);

	const svgPayload = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="80"/>');
	const saveOutcome = await context.RapierPlatform.files.saveAs(
		new Blob([svgPayload], {type: 'image/svg+xml'}),
		'Wash.svg',
		{documentGeneration: 1, documentRevision: 1},
	);
	assert.equal(saveOutcome.status, 'confirmed');
	assert.equal(saveOutcome.confirmed, true);
	await saveOutcome.acknowledge(true);
	assert.equal(saveOutcome.verified, true);

	const opened = await context.RapierPlatform.files.open();
	assert.ok(intakeOpened);
	assert.equal(opened.name, 'Opened.svg');
	assert.match(opened.text, /^<svg /);

	const shared = await context.RapierPlatform.host.share(new Blob([svgPayload], {type: 'image/svg+xml'}), 'Watercolor-Share.svg', 'image/svg+xml');
	assert.equal(shared, true);

	const fetchedUrls = [];
	const partBytes = new TextEncoder().encode('drawing-part-test');
	const partSri = createHash('sha384').update(partBytes).digest('base64');
	context.RapierBundleIO = {
		store: () => { throw new Error('local() host must not open IndexedDB parts cache'); },
		verifySha384: async bytes => bytes,
		hostedUrl: () => null,
		pluginUrl: () => null,
		sameOriginUrl: file => new URL(file, context.location.href).href,
		fetchBytes: async url => { fetchedUrls.push(url); return partBytes; },
		shortUrl: url => url,
	};
	context._rapierInflateVendor = async () => [
		{name: 'rapier-part-drawing-shared.js', source: ''},
		{name: 'rapier-part-drawing-styles.json', source: '[]'},
		{name: 'rapier-part-drawing.js', source: ''},
	];
	context.RapierBundledPlugins = {need: async () => {}};
	context._rapierExecuteBootSource = async () => {};
	context._rapierStyleElements = () => [];

	const partsSource = readFileSync(join(repoRoot, 'shell', 'parts.js'), 'utf8').replace(
		'/* RAPIER_PARTS */ null',
		JSON.stringify([
			{id: 'drawing', label: 'Drawing', file: 'rapier-drawing-0123456789abcdef.txt', bytes: partBytes.length, sri: partSri, release: '1.2.81'},
			{id: 'notes', label: 'Notes', file: 'rapier-notes-fedcba9876543210.txt', bytes: 12, sri: partSri, release: '1.2.81'},
		]),
	);
	const partsCheck = vm.runInContext(partsSource + '\n;RapierParts;', context, {filename: 'shell/parts.js'});
	assert.equal(partsCheck.has('drawing'), true);
	assert.equal(partsCheck.has('notes'), false, '__RAPIER_CARRIED_PARTS must prune uncarried notes part');
	await partsCheck.need('drawing');
	assert.deepEqual(fetchedUrls, ['http://127.0.0.1:47190/parts/rapier-drawing-0123456789abcdef.txt']);
	assert.equal(hostOperations.some(op => op.startsWith('pro.')), false, 'file and part operations never ask to buy');
});

test('XcodeGen keeps the Watercolor app identity without a purchase configuration', () => {
	const projectYml = readFileSync(join(repoRoot, 'ios', 'project.yml'), 'utf8');
	assert.match(projectYml, /PRODUCT_BUNDLE_IDENTIFIER:\s*app\.watercolor/);
	assert.match(projectYml, /TARGETED_DEVICE_FAMILY:\s*"1,2"/);
	assert.match(projectYml, /UIRequiresFullScreen:\s*false/);
	assert.match(projectYml, /NSAllowsLocalNetworking:\s*true/);
	assert.doesNotMatch(projectYml, /StoreKit|storeKitConfiguration|\.storekit/);
});

test('ci-helpers selects SDK-matching iPad and iPhone simulators, exports attachments, and renders signing files', () => {
	const chosen = selectSimulators({
		devices: {
			'com.apple.CoreSimulator.SimRuntime.iOS-26-2': [
				{name: 'iPad Air 11-inch (M3)', udid: 'OLD-IPAD', isAvailable: true},
				{name: 'iPhone 16', udid: 'OLD-IPHONE', isAvailable: true},
			],
			'com.apple.CoreSimulator.SimRuntime.iOS-26-6': [
				{name: 'iPad Pro 13-inch (M4)', udid: 'MATCH-IPAD', isAvailable: true},
				{name: 'iPhone 17 Pro', udid: 'MATCH-IPHONE', isAvailable: true},
			],
		},
	}, '26.6');
	assert.equal(chosen.runtime, 'com.apple.CoreSimulator.SimRuntime.iOS-26-6');
	assert.equal(chosen.ipadUdid, 'MATCH-IPAD');
	assert.equal(chosen.iphoneUdid, 'MATCH-IPHONE');

	const scratch = mkdtempSync(join(tmpdir(), 'watercolor-ci-helpers-'));
	try {
		const rawDir = join(scratch, 'raw');
		const outDir = join(scratch, 'out');
		mkdirSync(rawDir, {recursive: true});
		writeFileSync(join(rawDir, 'abc-123.png'), Buffer.from([1, 2, 3]));
		writeFileSync(join(rawDir, 'manifest.json'), JSON.stringify([
			{attachments: [{exportedFileName: 'abc-123.png', suggestedHumanReadableName: 'ipad-01-open-free_0_UUID.png'}]},
		]));
		const copied = collectExportedAttachments(rawDir, outDir, 'ipad');
		assert.equal(copied.length, 1);
		assert.match(copied[0], /^ipad-01-open-free.*\.png$/);

		const keyOut = join(scratch, 'AuthKey_TESTKEY123.p8');
		const plistOut = join(scratch, 'ExportOptions.plist');
		const pemSample = '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg\n-----END PRIVATE KEY-----';
		prepareSigningFiles({
			rawPrivateKey: Buffer.from(pemSample, 'utf8').toString('base64'),
			teamId: 'A1B2C3D4E5',
			keyOutPath: keyOut,
			exportTemplatePath: join(repoRoot, 'ios', 'ExportOptions.plist'),
			exportOutPath: plistOut,
		});
		assert.match(readFileSync(keyOut, 'utf8'), /BEGIN PRIVATE KEY/);
		assert.match(readFileSync(plistOut, 'utf8'), /<string>A1B2C3D4E5<\/string>/);
		assert.doesNotMatch(readFileSync(plistOut, 'utf8'), /__APPLE_TEAM_ID__/);
		assert.equal(signingKeyPem(pemSample.replace(/\n/g, '\\n')), pemSample + '\n');
		assert.equal(signingKeyPem('not a key'), null);
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}
});

test('shell/platform.js _nativeControlsInvoke echoes pageEpoch on controls.result so reloads drop stale replies', async () => {
	const transport = await loadNativeTransport();
	const controlResults = [];
	let pendingResolve = null;

	const makeStorage = () => {
		const m = new Map();
		return {getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear()};
	};
	const context = {
		localStorage: makeStorage(),
		sessionStorage: makeStorage(),
		console,
		URL,
		Blob,
		Uint8Array,
		ArrayBuffer,
		DataView,
		TextEncoder,
		TextDecoder,
		Promise,
		Map,
		Set,
		WeakMap,
		Object,
		Number,
		Boolean,
		Math,
		Date,
		RegExp,
		Error,
		TypeError,
		RangeError,
		DOMException,
		JSON,
		atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
		btoa: bin => Buffer.from(bin, 'binary').toString('base64'),
		isSecureContext: true,
		crypto: webcrypto,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		RapierPreferenceDefinitions: Object.freeze({PREFERENCE_ACCENTS, PREFERENCE_DEFINITIONS}),
		RapierFileBytes: Object.freeze({saveFileBytes}),
		RapierNativeTransport: transport,
		RapierControls: {
			invoke(id, value) {
				if (id === 'slow-pigment') {
					return new Promise(resolve => { pendingResolve = () => resolve({ok: true, value}); });
				}
				return Promise.resolve({ok: true, value});
			},
		},
		location: {
			origin: 'http://127.0.0.1:47190',
			href: 'http://127.0.0.1:47190/rapier.html',
			protocol: 'http:',
			host: '127.0.0.1:47190',
			hostname: '127.0.0.1',
			pathname: '/rapier.html',
			search: '',
			hash: '',
		},
		navigator: {userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X) AppleWebKit/605.1.15'},
		document: {
			readyState: 'complete',
			visibilityState: 'visible',
			documentElement: {classList: {add() {}, remove() {}, contains: () => false, toggle() {}}, style: {setProperty() {}}},
			head: {appendChild() {}},
			createElement: tag => ({tagName: tag.toUpperCase(), textContent: ''}),
			body: {classList: {contains: () => false}},
			getElementById: () => null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
			removeEventListener() {},
		},
		CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() {},
		webkit: {
			messageHandlers: {
				rapierHost: {
					postMessage(raw) {
						const msg = JSON.parse(raw);
						if (msg.operation === 'platform.state') {
							const statePayload = {
								type: 'response',
								id: msg.id,
								ok: true,
								result: {
									platformId: 'ios',
									capabilities: {documentPicker: true, saveAs: true, artifactExport: true, openedFileBinding: true, saveInPlace: true, share: true, windowTheme: true, binaryTransport: false, carriedFeaturesAvailable: true},
									recents: [],
									pendingIntake: false,
									currentFileBound: false,
								},
							};
							queueMicrotask(() => context.__rapierDeliver('host', Buffer.from(JSON.stringify(statePayload), 'utf8').toString('base64')));
						} else if (msg.operation === 'controls.result') {
							controlResults.push(msg.arguments);
							queueMicrotask(() => context.__rapierDeliver('host', Buffer.from(JSON.stringify({type: 'response', id: msg.id, ok: true, result: {}}), 'utf8').toString('base64')));
						}
					},
				},
				rapierIntake: { postMessage() {} },
			},
		},
	};
	context.window = context;
	context.globalThis = context;
	context.self = context;
	context.top = context;
	vm.createContext(context);
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), context);
	vm.runInContext(extractSwiftBootstrapUserScript().replace("var chromeLine = '';", ''), context);
	vm.runInContext(readFileSync(join(repoRoot, 'shell', 'platform.js'), 'utf8'), context);
	await context.RapierPlatform.environment.ready();

	const deliverInvoke = detail => {
		const evt = {type: 'event', event: 'controls.invoke', detail};
		context.__rapierDeliver('host', Buffer.from(JSON.stringify(evt), 'utf8').toString('base64'));
	};

	deliverInvoke({id: 'slow-pigment', value: 'sap-green', requestId: 'req-epoch-1', pageEpoch: 1});
	await Promise.resolve();
	assert.equal(typeof pendingResolve, 'function');

	deliverInvoke({id: 'pigment', value: 'ultramarine', requestId: 'req-epoch-2', pageEpoch: 2});
	pendingResolve();
	await new Promise(r => setTimeout(r, 10));

	const byId = new Map(controlResults.map(r => [r.requestId, r]));
	assert.equal(byId.get('req-epoch-1')?.pageEpoch, 1);
	assert.equal(byId.get('req-epoch-2')?.pageEpoch, 2);
	assert.equal(byId.get('req-epoch-2')?.value, 'ultramarine');
});
test('grey (disabled) presses in the shipping iOS interface say only the full Rapier line, never a development word', async () => {
	const watercolorControls = await import('../agent/controls.mjs');
	const watercolorOrder = await import('../draw/watercolor-order.mjs');
	const waterPigmentsMod = await import('../draw/water-pigments.mjs');
	const waterDataMod = await import('../draw/water-data.mjs');
	const waterSpecialtyMod = await import('../draw/water-specialty.mjs');

	const carriedColorIds = watercolorOrder.watercolorCarriedColors(waterPigmentsMod.WATER_PIGMENT_DATA, 'ios');
	const carriedBrushIds = watercolorOrder.watercolorCarriedBrushes(waterDataMod.WATER_BRUSHES, 'ios');
	assert.equal(waterPigmentsMod.WATER_PIGMENT_DATA.length, 18);
	assert.equal(waterDataMod.WATER_BRUSHES.length, 14);
	assert.equal(carriedColorIds.size, 12);
	assert.equal(carriedBrushIds.size, 6);

	const trimmedPigments = waterPigmentsMod.WATER_PIGMENT_DATA.filter(row => carriedColorIds.has(row.id));
	const trimmedBrushes = waterDataMod.WATER_BRUSHES.filter(row => carriedBrushIds.has(row.id));

	const engine = {
		WATER_PIGMENTS: trimmedPigments,
		WATER_PIGMENT_DATA: trimmedPigments,
		WATER_BRUSHES: trimmedBrushes,
		WATER_PAPERS: waterDataMod.WATER_PAPERS,
		WATER_PRO_PAPERS: waterDataMod.WATER_PRO_PAPERS,
		WATER_STRENGTHS: waterDataMod.WATER_STRENGTHS,
		WATER_TOOLS: waterDataMod.WATER_TOOLS,
		WATER_CONTROLS: waterDataMod.WATER_CONTROLS,
		WATER_SPECIALTY_PIGMENTS: waterSpecialtyMod.WATER_SPECIALTY_PIGMENTS,
		waterPigmentById: id => trimmedPigments.find(r => r.id === id) || null,
		waterBrushById: id => trimmedBrushes.find(r => r.id === id) || null,
		waterPaperById: id => [...waterDataMod.WATER_PAPERS, ...waterDataMod.WATER_PRO_PAPERS].find(r => r.id === id) || null,
		admitWaterPigment: p => (typeof p === 'string' && trimmedPigments.some(r => r.id === p)) ? p : null,
		admitWaterBrush: () => null,
		isWaterSpecialtyPigment: id => waterSpecialtyMod.WATER_SPECIALTY_PIGMENTS.some(r => r.id === id),
		waterHandSize: v => Number(v) || 24,
		waterHandUi: v => Number(v) || 50,
		waterPigmentColour: id => trimmedPigments.find(r => r.id === id)?.colour || '#1f4e8c',
		waterStrengthOf: waterDataMod.waterStrengthOf,
		waterBrushDefinition: id => {
			const found = trimmedBrushes.find(r => r.id === id);
			if (!found) throw new Error('The Water brush settings are not valid');
			return {water: {brush: id}, settings: [{base: 0}, {base: 0}, {base: 0}, {base: 1}]};
		},
	};

	const toasts = [];
	const storage = new Map([
		['rapier:draw.water', JSON.stringify({brush: 'water/flat', pigment: 'quinacridone-rose'})],
	]);
	const panels = {
		waterBrushes: {hidden: false, scrollLeft: 0, innerHTML: '', dataset: {drawPanel: 'waterBrushes'}, querySelector: () => null},
		waterPigments: {hidden: false, scrollLeft: 0, innerHTML: '', dataset: {drawPanel: 'waterPigments'}, querySelector: () => null},
		waterTools: {hidden: true, scrollLeft: 0, innerHTML: '', dataset: {drawPanel: 'waterTools'}, querySelector: () => null},
		waterPaper: {hidden: true, scrollLeft: 0, innerHTML: '', dataset: {drawPanel: 'waterPaper'}, querySelector: () => null},
		waterLoad: {hidden: true, scrollLeft: 0, innerHTML: '', dataset: {drawPanel: 'waterLoad'}, querySelector: () => null},
	};
	const lockStrip = {
		hidden: true,
		style: {},
		querySelector: sel => sel === '[data-water-lock-name]' ? {textContent: ''} : {textContent: ''},
	};
	const tapHandlers = new Map();
	const surface = {
		classList: {toggle: () => {}},
		querySelector: sel => {
			if (sel === '.rapier-draw-water-brushes' || sel === '[data-draw-panel="waterBrushes"]') return panels.waterBrushes;
			if (sel === '.rapier-draw-water-pigments' || sel === '[data-draw-panel="waterPigments"]') return panels.waterPigments;
			if (sel === '.rapier-draw-water-tools' || sel === '[data-draw-panel="waterTools"]') return panels.waterTools;
			if (sel === '.rapier-draw-water-paper' || sel === '[data-draw-panel="waterPaper"]') return panels.waterPaper;
			if (sel === '[data-draw-panel="waterLoad"]') return panels.waterLoad;
			if (sel === '[data-water-lock]') return lockStrip;
			if (sel === '[data-water-tip-input]') return {addEventListener: () => {}, click: () => {}, value: ''};
			return null;
		},
		querySelectorAll: sel => {
			if (sel.startsWith('.rapier-draw-water-brushes')) {
				return [panels.waterBrushes, panels.waterTools, panels.waterPaper, panels.waterPigments, panels.waterLoad];
			}
			return [];
		},
	};

	const drawState = {open: true, session: 1, finishing: false, surface, waterPanel: 'waterBrushes', recipe: {shapes: []}};
	const context = vm.createContext({
		console,
		structuredClone,
		CSS: {escape: s => String(s)},
		setTimeout,
		clearTimeout,
		localStorage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v))},
		document: {activeElement: null},
		RapierWatercolorControls: watercolorControls,
		RapierWatercolorOrder: watercolorOrder,
		RapierDrawWater: engine,
		RapierPro: {proStateUnlocked: () => true, proStateWaits: () => false},
		RapierPlatform: {
			environment: {id: 'ios', app: 'watercolor', native: true, store: false, chrome: 'web', carriedFeaturesAvailable: true},
			pro: {supported: false, state: () => null, purchase: null, restore: null, refresh: null},
		},
		_rapierDrawState: drawState,
		_rapierDialogRuntime: {active: null},
		_rapierDrawTool: () => 'water',
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => false,
		_rapierDrawClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
		_rapierDrawEscapeAttr: s => String(s),
		_rapierErrorWords: (err, fallback) => String(err?.message || fallback),
		_rapierPaintSyncSet: () => {},
		_rapierPaintHeadChipHTML: () => '',
		_rapierDrawChoiceAvailable: () => true,
		_rapierDrawCloseSettingPanels: () => {},
		_rapierDrawPaintClient: async () => ({request: async () => ({pixels: {width: 1, height: 1, data: new Uint8ClampedArray(4)}})}),
		_rapierDrawBindTap: (row, fn) => { if (row?.dataset?.drawPanel) tapHandlers.set(row.dataset.drawPanel, fn); },
		RAPIER_DRAW_ICONS: new Proxy({}, {get: () => '<svg></svg>'}),
		RAPIER_DRAW_ICON_WRAP: body => `<svg>${body}</svg>`,
		RAPIER_PAINT_ICON_WATER: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_FIRM: '<svg></svg>',
		RAPIER_PAINT_ICON_GAUGE_LIGHT: '<svg></svg>',
		showToast: (msg, kind) => toasts.push({msg: String(msg), kind}),
		addEventListener: () => {},
	});
	context.window = context;
	context.globalThis = context;

	vm.runInContext(readFileSync(join(repoRoot, 'draw/water-pro.js'), 'utf8'), context);
	vm.runInContext(readFileSync(join(repoRoot, 'draw/water-tool.js'), 'utf8'), context);
	vm.runInContext(readFileSync(join(repoRoot, 'draw/controls.js'), 'utf8'), context);
	context._rapierWaterBind(surface);

	const initial = context._rapierWaterState();
	assert.equal(initial.brush, 'water/round');
	assert.equal(initial.pigment, 'ultramarine');

	drawState.waterPanel = 'waterBrushes';
	context._rapierWaterUpdate();
	const lockedBrushMatches = [...panels.waterBrushes.innerHTML.matchAll(/class="[^"]*rapier-draw-chip--locked[^"]*"[^>]*data-water-brush="([^"]+)"/g)].map(m => m[1]);
	assert.equal(lockedBrushMatches.length, waterDataMod.WATER_BRUSHES.length - 6);

	drawState.waterPanel = 'waterPigments';
	context._rapierWaterUpdate();
	const lockedPigmentMatches = [...panels.waterPigments.innerHTML.matchAll(/class="[^"]*rapier-draw-swatch--locked[^"]*"[^>]*data-water-pigment="([^"]+)"/g)].map(m => m[1]);
	assert.equal(lockedPigmentMatches.length, (waterPigmentsMod.WATER_PIGMENT_DATA.length - 12) + waterSpecialtyMod.WATER_SPECIALTY_PIGMENTS.length);

	const expectedLine = 'Rapier exclusive';

	drawState.waterPanel = 'waterBrushes';
	for (const brushId of lockedBrushMatches) {
		toasts.length = 0;
		const btn = {dataset: {waterBrush: brushId}, hasAttribute: () => false, closest(sel) { return sel === 'button' ? this : null; }};
		await tapHandlers.get('waterBrushes')({target: btn});
		assert.deepEqual(toasts.map(t => t.msg), [expectedLine], `Greyed brush ${brushId} must say only the full Rapier line`);
		assert.equal(lockStrip.hidden, true, 'Lock strip must stay hidden on uncarried greyed brush press');
		assert.equal(context._rapierWaterState().brush, 'water/round');
	}

	drawState.waterPanel = 'waterPigments';
	for (const pigmentId of lockedPigmentMatches) {
		toasts.length = 0;
		const btn = {dataset: {waterPigment: pigmentId}, hasAttribute: () => false, closest(sel) { return sel === 'button' ? this : null; }};
		await tapHandlers.get('waterPigments')({target: btn});
		assert.deepEqual(toasts.map(t => t.msg), [expectedLine], `Greyed pigment ${pigmentId} must say only the full Rapier line`);
		assert.equal(lockStrip.hidden, true, 'Lock strip must stay hidden on uncarried greyed pigment press');
		assert.equal(context._rapierWaterState().pigment, 'ultramarine');
	}

	const desc = context.RapierControls.describe();
	assert.equal(desc.groups.some(row => row.id === 'pro'), false);
	assert.equal(desc.controls.some(row => row.group === 'pro'), false);
	assert.equal(Object.hasOwn(context.RapierControls.state(), 'pro'), false);
	for (const action of ['pro.buy', 'pro.restore']) {
		const result = await context.RapierControls.invoke(action);
		assert.equal(result.ok, false);
		assert.equal(result.reason, 'unknown_control');
	}
	assert.equal(desc.options.pigments.filter(p => !p.specialty).length, waterPigmentsMod.WATER_PIGMENT_DATA.length);
	assert.equal(desc.options.brushes.length, waterDataMod.WATER_BRUSHES.length);
	for (const brushId of lockedBrushMatches) {
		toasts.length = 0;
		const res = await context.RapierControls.invoke('brush', brushId);
		assert.equal(res.ok, false);
		assert.equal(res.reason, 'locked');
		assert.deepEqual(toasts.map(t => t.msg), [expectedLine]);
	}
	for (const pigmentId of lockedPigmentMatches) {
		toasts.length = 0;
		const res = await context.RapierControls.invoke('pigment', pigmentId);
		assert.equal(res.ok, false);
		assert.equal(res.reason, 'locked');
		assert.deepEqual(toasts.map(t => t.msg), [expectedLine]);
	}
});
test('PrivacyInfo.xcprivacy declares exact required-reason APIs and is wired into project.yml resources', () => {
	const privacyXml = readFileSync(join(here, 'Watercolor', 'PrivacyInfo.xcprivacy'), 'utf8');
	assert.match(privacyXml, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
	assert.match(privacyXml, /<key>NSPrivacyTrackingDomains<\/key>\s*<array\/>/);
	assert.match(privacyXml, /<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
	for (const [category, reason] of [
		['NSPrivacyAccessedAPICategoryUserDefaults', 'CA92.1'],
		['NSPrivacyAccessedAPICategoryFileTimestamp', 'C617.1'],
		['NSPrivacyAccessedAPICategorySystemBootTime', '35F9.1'],
		['NSPrivacyAccessedAPICategoryDiskSpace', 'E174.1'],
	]) {
		const pattern = new RegExp(
			`<key>NSPrivacyAccessedAPIType<\\/key>\\s*<string>${category}<\\/string>\\s*` +
			`<key>NSPrivacyAccessedAPITypeReasons<\\/key>\\s*<array>\\s*<string>${reason.replace('.', '\\.')}<\\/string>\\s*<\\/array>`,
		);
		assert.match(privacyXml, pattern, `Missing ${category} -> ${reason}`);
	}

	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.match(projectYml, /- path: Watercolor\/PrivacyInfo\.xcprivacy\s+buildPhase: resources/);
});
test('project.yml Info.plist and Watercolor.entitlements satisfy App Review usage strings, iPad multitasking, and encryption rules', () => {
	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	for (const key of [
		'NSPhotoLibraryAddUsageDescription',
		'NSDocumentsFolderUsageDescription',
	]) {
		const match = new RegExp(`^\\s*${key}:\\s*"([^"]+)"`, 'm').exec(projectYml);
		assert.ok(match && match[1].trim().length > 10, `${key} must be a non-empty plain English sentence`);
		assert.equal(match[1].includes(';'), false, `${key} must contain no semicolons`);
	}
	for (const unusedKey of [
		'NSPhotoLibraryUsageDescription',
		'NSCameraUsageDescription',
		'NSMicrophoneUsageDescription',
	]) {
		assert.doesNotMatch(projectYml, new RegExp(`\\b${unusedKey}\\b`), `Unused ${unusedKey} must not be declared`);
	}
	assert.match(projectYml, /^\s*ITSAppUsesNonExemptEncryption:\s*false\b/m);
	assert.match(projectYml, /^\s*UIRequiresFullScreen:\s*false\b/m);
	assert.match(projectYml, /^\s*UILaunchScreen:\s*\{\}/m);
	assert.doesNotMatch(projectYml, /UIColorName:\s*""/);
	assert.doesNotMatch(projectYml, /UIImageName:\s*""/);
	assert.doesNotMatch(projectYml, /UIBackgroundModes/);

	const ipadBlock = /UISupportedInterfaceOrientations~ipad:([\s\S]*?)ITSAppUsesNonExemptEncryption:/.exec(projectYml);
	assert.ok(ipadBlock, 'Missing UISupportedInterfaceOrientations~ipad');
	for (const orientation of [
		'UIInterfaceOrientationPortrait',
		'UIInterfaceOrientationPortraitUpsideDown',
		'UIInterfaceOrientationLandscapeLeft',
		'UIInterfaceOrientationLandscapeRight',
	]) {
		assert.match(ipadBlock[1], new RegExp(`-\\s*${orientation}\\b`), `Missing iPad orientation ${orientation}`);
	}

	const docTypesBlock = /CFBundleDocumentTypes:([\s\S]*?)UTImportedTypeDeclarations:/.exec(projectYml);
	assert.ok(docTypesBlock, 'Missing CFBundleDocumentTypes in repo/ios/project.yml');
	assert.equal((docTypesBlock[1].match(/CFBundleTypeName:/g) || []).length, 5);
	assert.equal((docTypesBlock[1].match(/CFBundleTypeRole:\s*Editor\b/g) || []).length, 5);

	const entitlementsXml = readFileSync(join(here, 'Watercolor', 'Watercolor.entitlements'), 'utf8');
	const entKeys = [...entitlementsXml.matchAll(/<key>([^<]+)<\/key>/g)].map(m => m[1]);
	assert.deepEqual(entKeys, ['com.apple.developer.kernel.increased-memory-limit']);
});

test('stageWatercolorWeb strips external commercial checkout markup and updates manifest SHA-256 (Guideline 3.1.1)', async () => {
	const uiHtml = readFileSync(join(repoRoot, 'editor', 'ui.html'), 'utf8');
	assert.match(uiHtml, /<!--\s*RAPIER_COMMERCIAL_BEGIN\s*-->/);
	assert.match(uiHtml, /rapier\.website\/commercial/);

	const strippedUi = stripExternalPurchaseMarkup(uiHtml);
	assert.doesNotMatch(strippedUi, /id="commercial-overlay"/);
	assert.doesNotMatch(strippedUi, /COMMERCIAL_CHECKOUT|WHITELABEL_CHECKOUT/);
	assert.doesNotMatch(strippedUi, /href="https:\/\/rapier\.website\/commercial"/);
	assert.doesNotMatch(strippedUi, /Google Play handles purchases/i);
	assert.doesNotMatch(strippedUi, /Google Play Billing|Google Play SDK terms/i);
	assert.match(strippedUi, /<div class="license-row" id="licenses-android-billing" hidden><\/div>/);
	assert.match(strippedUi, /<a id="licenses-commercial" class="licenses-link" hidden><\/a>/);
	assert.match(strippedUi, /https:\/\/www\.gnu\.org\/licenses\/agpl-3\.0\.html/);

	const scratch = mkdtempSync(join(tmpdir(), 'watercolor-ios-311-'));
	try {
		mkdirSync(join(scratch, 'ios'), {recursive: true});
		writeProfile(scratch, '<!doctype html><html><head><meta name="rapier-version" content="1.2.81"></head><body>\n' + uiHtml + '\n</body></html>\n', [['drawing', 'drawing-part']]);

		const staged = await stageWatercolorWeb({
			repoDir: scratch,
			iosDir: join(scratch, 'ios'),
			buildNumber: '7',
		});
		const stagedHtmlBytes = readFileSync(join(staged.outDir, 'rapier.html'));
		const stagedHtml = stagedHtmlBytes.toString('utf8');
		assert.doesNotMatch(stagedHtml, /href="https:\/\/rapier\.website\/commercial"/);
		assert.doesNotMatch(stagedHtml, /id="commercial-overlay"/);
		assert.equal(staged.html.bytes, stagedHtmlBytes.length);
		assert.equal(staged.html.sha256, createHash('sha256').update(stagedHtmlBytes).digest('hex'));
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}
});

test('Store builds keep "(Beta)" on drawing tool labels as web does, and iOS enforces strict concurrency and external link rules', () => {
	const drawJs = readFileSync(join(repoRoot, 'draw', 'draw.js'), 'utf8');
	const fnMatch = /const RAPIER_DRAW_TOOL_WORDS = [^\n]+\n(?:\/\/[^\n]*\n)*const _rapierDrawToolIcon = [^\n]+\nconst RAPIER_DRAW_TOOL_SHORT = [^\n]+\n(?:\/\/[^\n]*\n)*function _rapierDrawToolWord\([\s\S]*?\n\}/.exec(drawJs);
	assert.ok(fnMatch, 'Expected _rapierDrawToolWord in draw/draw.js');

	const makeCtx = store => ({
		RAPIER_DRAW_ICONS: {},
		RapierPlatform: {environment: {store}},
	});
	const storeCtx = makeCtx(true);
	storeCtx.globalThis = storeCtx;
	vm.runInNewContext(fnMatch[0] + '; globalThis._word = _rapierDrawToolWord;', storeCtx);
	assert.equal(storeCtx._word('oil', false), 'Oil (Beta)');
	assert.equal(storeCtx._word('acrylic', true), 'Acrylic (Beta)');
	assert.equal(storeCtx._word('effects', false), 'Effects (Beta)');
	assert.equal(storeCtx._word('water', false), 'Watercolor');

	const webCtx = makeCtx(false);
	webCtx.globalThis = webCtx;
	vm.runInNewContext(fnMatch[0] + '; globalThis._word = _rapierDrawToolWord;', webCtx);
	assert.equal(webCtx._word('oil', false), 'Oil (Beta)');
	assert.equal(webCtx._word('acrylic', true), 'Acrylic (Beta)');
	assert.equal(webCtx._word('effects', false), 'Effects (Beta)');

	const projectYml = readFileSync(join(here, 'project.yml'), 'utf8');
	assert.match(projectYml, /^\s*SWIFT_STRICT_CONCURRENCY:\s*complete\b/m);

	const studioSwift = readFileSync(join(here, 'Watercolor', 'Native', 'WatercolorStudio.swift'), 'utf8');
	assert.doesNotMatch(studioSwift, /rapier\.website\/watercolor/);
	assert.doesNotMatch(studioSwift, /Button\("Website"/);

	const vcSwift = readFileSync(join(here, 'Watercolor', 'WatercolorViewController.swift'), 'utf8');
	assert.match(vcSwift, /enum WatercolorExternalLinkPolicy/);
	assert.match(vcSwift, /WatercolorExternalLinkPolicy\.isAllowed/);
	assert.doesNotMatch(vcSwift, /var webView: WKWebView!/);

	const componentsSwift = readFileSync(join(here, 'Watercolor', 'Native', 'NativeComponents.swift'), 'utf8');
	assert.doesNotMatch(componentsSwift, /<<|>>/);
	assert.doesNotMatch(componentsSwift, /control\.unit!/);
});

test('ios/REVIEW-NOTES.md explains first launch, account-free testing, and on-device execution in plain English without semicolons', () => {
	const notes = readFileSync(join(here, 'REVIEW-NOTES.md'), 'utf8');
	assert.equal(notes.includes(';'), false, 'REVIEW-NOTES.md must contain no semicolons');
	assert.doesNotMatch(notes, /\b(we|our|us|ourselves)\b/i, 'REVIEW-NOTES.md must not use first-person plural');
	assert.match(notes, /first launch/i);
	assert.match(notes, /no accounts?|without an account/i);
	assert.match(notes, /locally on (the device|your iPhone or iPad)/i);
	assert.doesNotMatch(notes, /\bdesktop\b/i, 'REVIEW-NOTES.md must not mention other platforms');
	assert.match(notes, /127\.0\.0\.1/);
	assert.match(notes, /Rapier exclusive/);
	assert.match(notes, /img-src 'self' data: blob: https:/);
	assert.doesNotMatch(notes, /taking a reference photo/i);
	assert.doesNotMatch(notes, /importing a picture from Photos/i);
	assert.doesNotMatch(notes, /zero automatic external network requests/i);
	assert.doesNotMatch(notes, /\bDry Brush\b/);
});

test('Watercolor for iOS omits Oil and Acrylic from carried build, App Intents, and Swift chrome while keeping them on Web and Android', async () => {
	const {carriedSource} = await import(pathToFileURL(join(repoRoot, 'tools', 'carried-palette.mjs')).href);
	const {DRAW_TOOLS, buildWatercolorControls} = await import(pathToFileURL(join(repoRoot, 'agent', 'controls.mjs')).href);

	assert.ok(DRAW_TOOLS.some(row => row.id === 'oil'), 'Web/Android DRAW_TOOLS must keep oil');
	assert.ok(DRAW_TOOLS.some(row => row.id === 'acrylic'), 'Web/Android DRAW_TOOLS must keep acrylic');
	const fullReg = buildWatercolorControls();
	assert.ok(fullReg.options.drawTools.some(row => row.id === 'oil'));
	assert.ok(fullReg.options.drawTools.some(row => row.id === 'acrylic'));

	const controlsSrc = readFileSync(join(repoRoot, 'agent', 'controls.mjs'), 'utf8');
	const iosCarriedSrc = carriedSource('agent/controls.mjs', controlsSrc, 'ios');
	assert.doesNotMatch(iosCarriedSrc, /\{id:\s*'oil'/);
	assert.doesNotMatch(iosCarriedSrc, /\{id:\s*'acrylic'/);
	assert.match(iosCarriedSrc, /\{id:\s*'water'/);
	assert.match(iosCarriedSrc, /\{id:\s*'paint'/);

	const intentsSwift = readFileSync(join(here, 'Watercolor', 'Generated', 'WatercolorIntents.swift'), 'utf8');
	assert.doesNotMatch(intentsSwift, /case oil\b/);
	assert.doesNotMatch(intentsSwift, /case acrylic\b/);
	assert.match(intentsSwift, /case water = "water"/);
	assert.match(intentsSwift, /case paint = "paint"/);

	for (const rel of [
		join('Watercolor', 'Native', 'WatercolorDrawChrome.swift'),
		join('Watercolor', 'Native', 'WatercolorLayersAndTools.swift'),
		join('Watercolor', 'Native', 'WatercolorStudio.swift'),
	]) {
		const swift = readFileSync(join(here, rel), 'utf8');
		assert.doesNotMatch(swift, /"oil"|"acrylic"/, rel + ' must not carry Oil or Acrylic cases on iOS');
	}
});

test('Apple Review compliance: Release builds lock hidden feature switches, strip Android/commercial UI before packing, and stage drawing notices', async () => {
	const support = readFileSync(join(here, 'Watercolor', 'WatercolorStudioSupport.swift'), 'utf8');
	assert.match(support, /#if DEBUG[\s\S]*?hoverBrushRingKey[\s\S]*?#else[\s\S]*?self\.hoverBrushRing = false[\s\S]*?self\.nativeInterface = studioAvailable[\s\S]*?#endif/);

	const bridge = readFileSync(join(here, 'Watercolor', 'RapierBridge.swift'), 'utf8');
	assert.match(bridge, /#if DEBUG\s+let isUITest = ProcessInfo\.processInfo\.arguments\.contains\("-UITestMode"\)\s+#else\s+let isUITest = false\s+#endif/);

	const buildMjs = readFileSync(join(repoRoot, 'tools', 'build.mjs'), 'utf8');
	assert.match(buildMjs, /const isIosWatercolor = WATERCOLOR && RAPIER_CARRIED === 'ios';/);
	assert.match(buildMjs, /stripIosWatercolorUi/);

	const uiHtml = readFileSync(join(repoRoot, 'editor', 'ui.html'), 'utf8');
	const strippedUi = stripExternalPurchaseMarkup(uiHtml);
	assert.match(strippedUi, /<div class="license-row" id="licenses-android-ui" hidden><\/div>/);
	assert.doesNotMatch(strippedUi, /AndroidX Activity/);

	const scratch = mkdtempSync(join(tmpdir(), 'watercolor-ios-notices-'));
	try {
		mkdirSync(join(scratch, 'ios'), {recursive: true});
		mkdirSync(join(scratch, 'draw', 'vendor-notices'), {recursive: true});
		writeFileSync(join(scratch, 'LICENSE'), 'AGPL-3.0-only\n');
		writeFileSync(join(scratch, 'draw', 'vendor-notices', 'libmypaint-COPYING.txt'), 'ISC libmypaint\n');
		writeFileSync(join(scratch, 'draw', 'vendor-notices', 'spectral-js-MIT.txt'), 'MIT spectral\n');
		writeProfile(scratch, '<!doctype html><html><head><meta name="rapier-version" content="1.2.81"></head><body></body></html>\n', [['drawing', 'drawing-part']]);
		const staged = await stageWatercolorWeb({repoDir: scratch, iosDir: join(scratch, 'ios'), buildNumber: '8'});
		assert.ok(staged.notices.some(n => n.file === 'THIRD_PARTY_NOTICES.txt'));
		const combined = readFileSync(join(staged.outDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
		assert.match(combined, /ISC libmypaint/);
		assert.match(combined, /MIT spectral/);
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}

	const notes = readFileSync(join(here, 'REVIEW-NOTES.md'), 'utf8');
	assert.match(notes, /Licenses/);
});
