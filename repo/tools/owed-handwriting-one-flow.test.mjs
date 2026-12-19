// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';

const REPO = process.env.RAPIER_TEST_REPO_ROOT
	? path.resolve(process.env.RAPIER_TEST_REPO_ROOT)
	: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const {declarations} = await import(pathToFileURL(path.join(REPO, 'tools/check-satellite-support.mjs')).href);
const {applyNativeOnly} = await import(pathToFileURL(path.join(REPO, 'tools/native-only.mjs')).href);
const RapierPreferenceDefinitions = await import(pathToFileURL(path.join(REPO, 'shell/preferences.mjs')).href);
const RapierNativeOps = await import(pathToFileURL(path.join(REPO, 'shell/native-ops.mjs')).href);
const RapierNativeTransport = await import(pathToFileURL(path.join(REPO, 'shell/native-transport.mjs')).href);

function readRepoFile(rel) {
	return fs.readFileSync(path.join(REPO, rel), 'utf8');
}

test('Formatting toolbar brush opens Draw on the Pen in editor and Notes, supports writing strokes, and Done puts the drawing in the note', () => {
	const uiHtml = readRepoFile('editor/ui.html');
	const engineSrc = readRepoFile('editor/engine.js');
	const notesSrc = readRepoFile('notes/notes.js');
	const drawSrc = readRepoFile('draw/draw.js');

	assert.match(uiHtml, /id="format-toolbar"[\s\S]*?data-command="insert\.draw"/, 'Formatting toolbar carries the insert.draw brush button');
	assert.match(engineSrc, /['"]insert\.draw['"]/, 'Editor command table wires insert.draw');
	assert.match(notesSrc, /_rapierDrawPart\.open\(target\)/, 'Notes opens the same shared Draw surface targeting the note');

	const extracted = declarations(drawSrc, [
		'RAPIER_DRAW_START_TOOLS',
		'RAPIER_DRAW_MEMORY',
		'_rapierDrawRemembered',
	]);
	const ctx = vm.createContext({
		Number,
		String,
		Math,
		RAPIER_DRAW_SMOOTH_DEFAULT: 50,
		RAPIER_DRAW_FRESH_NIB: 12,
		RAPIER_DRAW_NOTES_NIB: 5,
		RAPIER_DRAW_SHAPE_KINDS: [['rect', 'Box']],
		_rapierDrawClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
		_rapierDrawSmoothLevel: v => Number(v) || 50,
		_rapierDrawNibLevel: v => Number(v) || 5,
		localStorage: {getItem: () => null, setItem() {}},
	});
	vm.runInContext(extracted, ctx);
	assert.equal(ctx._rapierDrawRemembered('tool'), 'brush', 'Editor brush opens Draw on SVG Pen');
	assert.equal(ctx._rapierDrawRemembered('notesTool'), 'brush', 'Notes brush opens Draw on SVG Pen');
	assert.equal(ctx._rapierDrawRemembered('penMode'), 'brush', 'Pen opens ready to write');

	assert.match(drawSrc, /else if \(act === 'done'\)\s+void\s+_rapierDrawSavePainting\(\)/, 'Done button commits the drawing into the note via _rapierDrawSavePainting');
});

test('A pen on the page annotates at once through shared draw/door.js and editor/ink-pen.js without needing a toolbar tap first', async () => {
	const hostListeners = new Map();
	const winListeners = new Map();
	const addTo = (map, type, fn) => { const list = map.get(type) || []; list.push(fn); map.set(type, list); };
	const removeFrom = (map, type, fn) => { const list = map.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
	const fire = (map, type, ev) => { for (const fn of [...(map.get(type) || [])]) fn(ev); };

	const host = {
		style: {touchAction: ''},
		attrs: new Map(),
		contains: () => false,
		setAttribute(k, v) { this.attrs.set(k, String(v)); },
		removeAttribute(k) { this.attrs.delete(k); },
		setPointerCapture() {},
		releasePointerCapture() {},
		addEventListener(type, fn) { addTo(hostListeners, type, fn); },
		removeEventListener(type, fn) { removeFrom(hostListeners, type, fn); },
	};
	const paragraph = {isConnected: true, closest: () => null};
	let penPartLoads = 0;
	let resolvePenPart;
	const penPartPromise = new Promise(r => { resolvePenPart = r; });
	const committedStrokes = [];

	const ctx = vm.createContext({
		Element: class {},
		setTimeout: () => 1,
		clearTimeout() {},
		addEventListener: (type, fn) => addTo(winListeners, type, fn),
		removeEventListener: (type, fn) => removeFrom(winListeners, type, fn),
		document: {
			activeElement: null,
			getElementById: () => null,
			querySelectorAll: () => [],
			elementFromPoint: () => paragraph,
			addEventListener() {},
			removeEventListener() {},
		},
		RapierPreferences: {read: () => 'on', write() {}},
		RapierParts: {ready: () => false, need: () => { penPartLoads++; return penPartPromise; }},
		_rapierDrawShown: () => false,
		_rapierInkHost: () => host,
		_rapierPartAvailable: id => id === 'pen',
		_rapierUserMutationBlocked: () => false,
		_rapierPartWait: () => { penPartLoads++; return penPartPromise; },
		_rapierPartReady: () => { penPartLoads++; return penPartPromise.then(() => true); },
		_RAPIER_INK_STRIP_ID: 'ink-strip',
		_rapierInkPenState: h => (h._rapierInkPen ||= {down: false, tool: 'pen', colours: false, widthRow: false, stroke: null, swallowClick: false, doors: {}}),
		_rapierInkPenSet: (h, down) => { h._rapierInkPen.down = down; },
		_rapierInkPenMode() {},
		_rapierInkPenPaintStrip() {},
		_rapierInkPenDown: ev => { host._rapierInkPen.stroke = {id: ev.pointerId, pts: [[ev.clientX, ev.clientY]]}; },
		_rapierInkPenMove: ev => { host._rapierInkPen.stroke?.pts.push([ev.clientX, ev.clientY]); },
		_rapierInkPenUp: async ev => {
			if (host._rapierInkPen.stroke) {
				host._rapierInkPen.stroke.pts.push([ev.clientX, ev.clientY]);
				committedStrokes.push(host._rapierInkPen.stroke.pts);
				host._rapierInkPen.stroke = null;
			}
		},
	});

	const doorSrc = readRepoFile('draw/door.js');
	vm.runInContext(doorSrc.slice(doorSrc.indexOf('function _rapierInkPenDoorInstall()')), ctx);
	const penSrc = readRepoFile('editor/ink-pen.js');
	vm.runInContext(penSrc.slice(penSrc.indexOf('async function _rapierInkPenAdoptDoor('), penSrc.indexOf('function _rapierInkPenBoot()')), ctx);

	ctx._rapierInkPenDoorInstall();

	let prevented = false;
	fire(hostListeners, 'pointerdown', {
		pointerId: 7, pointerType: 'pen', isPrimary: true, button: 0, buttons: 1,
		clientX: 80, clientY: 140, target: paragraph,
		preventDefault() { prevented = true; }, stopPropagation() {},
	});
	assert.equal(prevented, true, 'Pen touch on page must be captured immediately for annotation');
	assert.equal(penPartLoads, 1, 'Pen touch loads pen part on first contact');

	fire(hostListeners, 'pointermove', {
		pointerId: 7, pointerType: 'pen', isPrimary: true, button: -1, buttons: 1,
		clientX: 150, clientY: 142, target: paragraph,
		preventDefault() {}, stopPropagation() {},
	});
	fire(hostListeners, 'pointerup', {
		pointerId: 7, pointerType: 'pen', isPrimary: true, button: 0, buttons: 0,
		clientX: 180, clientY: 142, target: paragraph,
		preventDefault() {}, stopPropagation() {},
	});

	resolvePenPart();
	await ctx._rapierInkPenAdoptDoor(host, host._rapierInkPenDoor);
	assert.equal(committedStrokes.length, 1, 'First pen stroke on page commits directly to page annotation');
	assert.deepEqual(committedStrokes[0], [[80, 140], [150, 142], [180, 142]]);
});

test('iOS shell suppresses Scribble on the page, patches Pencil telemetry, and routes Pencil tap/squeeze through shared platform, Draw, and page-annotation code', async () => {
	const vcSwift = readRepoFile('ios-rapier/Rapier/RapierViewController.swift');
	const bridgeSwift = readRepoFile('ios-rapier/Rapier/RapierBridge.swift');
	const pencilSwift = readRepoFile('ios-rapier/Rapier/RapierPencil.swift');
	const drawSrc = readRepoFile('draw/draw.js');

	const scribbleFnMatch = /func scribbleInteraction\([^{]*\{([\s\S]*?)\n    \}/.exec(vcSwift);
	assert.ok(scribbleFnMatch, 'RapierViewController must implement scribbleInteraction(_:shouldBeginAt:)');
	assert.equal(scribbleFnMatch[1].includes('!drawingCanvasActive'), false, 'scribbleInteraction must not allow iPadOS Scribble to hijack pen strokes on the page');
	assert.match(scribbleFnMatch[1], /\bfalse\b/, 'scribbleInteraction must return false so shared pen flow receives strokes immediately');
	assert.ok(vcSwift.includes('stripScribbleInteractions(in:'), 'RapierViewController must strip internal WKWebView subview UIScribbleInteractions');

	const tapMatch = /func pencilInteraction\([^{]*didReceiveTap[^{]*\{([\s\S]*?)\n    \}/.exec(vcSwift);
	const squeezeMatch = /func pencilInteraction\([^{]*didReceiveSqueeze[^{]*\{([\s\S]*?)\n    \}/.exec(vcSwift);
	assert.ok(tapMatch && !tapMatch[1].includes('drawingCanvasActive'), 'pencil.tap must forward on both page and Draw');
	assert.ok(squeezeMatch && !squeezeMatch[1].includes('drawingCanvasActive'), 'pencil.squeeze must forward on both page and Draw');
	const emitMatch = /func emitEvent\([^{]*\{([\s\S]*?)\n    \}/.exec(bridgeSwift);
	assert.ok(emitMatch && emitMatch[1].includes('"event": name'), 'RapierBridge.emitEvent must send "event": name matching shell/platform.js');

	const patchMatch = /static let pencilPatchScript = """\n([\s\S]*?)\n\s*"""/.exec(pencilSwift);
	const bootMatch = /let source = """\n([\s\S]*?)\n\s*"""/.exec(bridgeSwift);
	const fontMatch = /static let systemFontScript = """\n([\s\S]*?)\n\s*"""/.exec(bridgeSwift);
	assert.ok(patchMatch && bootMatch);
	const bootstrap = bootMatch[1]
		.replaceAll('\\(Self.hostHandlerName)', 'rapierHost')
		.replaceAll('\\(Self.intakeHandlerName)', 'rapierIntake')
		.replaceAll('\\(RapierPencilObserver.pencilPatchScript)', patchMatch[1])
		.replaceAll('\\(Self.systemFontScript)', fontMatch ? fontMatch[1] : '');

	const platformSplit = applyNativeOnly('shell/platform.js', readRepoFile('shell/platform.js'), {nativeApps: true, iosRapier: true});
	const winListeners = new Map();
	const docListeners = new Map();
	const pencilActions = [];
	const localOrigin = ['http:', '', '127.0.0.1:47195'].join('/');

	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Promise,
		TextEncoder,
		TextDecoder,
		URL,
		URLSearchParams,
		Blob,
		Object,
		Number,
		String,
		Math,
		crypto: globalThis.crypto,
		btoa: s => Buffer.from(s, 'binary').toString('base64'),
		atob: s => Buffer.from(s, 'base64').toString('binary'),
		innerWidth: 1024,
		requestAnimationFrame: fn => setTimeout(fn, 0),
		ResizeObserver: class ResizeObserver { observe() {} disconnect() {} },
		MutationObserver: class MutationObserver { observe() {} disconnect() {} },
		CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
		Event: class Event { constructor(type) { this.type = type; } },
		EventTarget,
		location: {href: localOrigin + '/rapier.html', origin: localOrigin, protocol: 'http:', pathname: '/rapier.html', search: '', hash: ''},
		navigator: {userAgent: 'Mozilla/5.0 (iPad; CPU OS 26_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5, onLine: true},
		document: {
			documentElement: {style: {setProperty() {}, removeProperty() {}}, classList: {add() {}, remove() {}, toggle() {}}, appendChild() {}},
			body: {classList: {contains: () => false}},
			head: {appendChild() {}},
			querySelector: () => null,
			getElementById: () => null,
			createElement: () => ({style: {}}),
			addEventListener(type, fn) {
				const arr = docListeners.get(type) || [];
				arr.push(fn);
				docListeners.set(type, arr);
			},
		},
		addEventListener(type, fn) {
			const arr = winListeners.get(type) || [];
			arr.push(fn);
			winListeners.set(type, arr);
		},
		removeEventListener(type, fn) {
			const arr = winListeners.get(type);
			if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); }
		},
		dispatchEvent(ev) {
			if (ev.type === 'rapier:pencil-action') pencilActions.push(ev.detail);
			for (const fn of [...(winListeners.get(ev.type) || [])]) fn(ev);
			return true;
		},
		webkit: {
			messageHandlers: {
				rapierHost: {
					postMessage(payload) {
						const msg = typeof payload === 'string' ? JSON.parse(payload) : payload;
						if (!msg?.id) return;
						const result = msg.operation === 'platform.state'
							? {
								platform: 'ios', native: true, app: 'rapier', network: true, windowSlot: 1, binaryTransport: false,
								capabilities: {notesStore: true, gestureExclusion: true},
								document: {bound: false, name: null, authority: null, fileGeneration: null},
								recents: [],
								windowInsets: {top: 24, bottom: 20, left: 0, right: 0, imeBottom: 0, imeVisible: false, windowHeight: 1024},
							}
							: {};
						queueMicrotask(() => sandbox.window.__rapierDeliver(JSON.stringify({type: 'response', id: msg.id, ok: true, result})));
					},
				},
				rapierIntake: {postMessage() {}},
			},
		},
	};
	sandbox.window = sandbox;
	sandbox.globalThis = sandbox;
	sandbox.self = sandbox;
	vm.createContext(sandbox);
	vm.runInContext(bootstrap, sandbox);
	sandbox.RapierPreferenceDefinitions = RapierPreferenceDefinitions;
	sandbox.RapierNativeOps = RapierNativeOps;
	sandbox.RapierNativeTransport = RapierNativeTransport;
	vm.runInContext(platformSplit, sandbox);
	await sandbox.RapierPlatform.environment.ready();

	sandbox.__rapierIosPencil = {p: 0.82, alt: 0.9, az: 1.2, tx: 18, ty: -12, tw: 45};
	const penEvent = {pointerType: 'pen', pressure: 0.5};
	for (const fn of [...(winListeners.get('pointerdown') || []), ...(docListeners.get('pointerdown') || [])]) fn(penEvent);
	assert.equal(penEvent.pressure, 0.82, 'Bootstrap patches Apple Pencil pressure onto shared PointerEvent');

	sandbox.__rapierDeliver(JSON.stringify({type: 'event', event: 'pencil.tap', detail: {action: 'switchEraser'}}));
	assert.equal(pencilActions.length, 1, 'shell/platform.js forwards pencil.tap as shared rapier:pencil-action');
	assert.equal(pencilActions[0].gesture, 'tap');
	assert.equal(pencilActions[0].action, 'switchEraser');

	const drawPencilCode = declarations(drawSrc, ['_rapierDrawHandlePencilAction']);
	const setCalls = [];
	const drawState = {open: true, finishing: false, tool: 'brush', pencilPrevTool: null, colourOpen: false, surface: null};
	const drawCtx = vm.createContext({
		_rapierDrawState: drawState,
		_rapierDrawTool: () => drawState.tool,
		_rapierDrawPenMode: () => 'writing',
		_rapierDrawSetTool: next => {
			drawState.pencilPrevTool = drawState.tool === 'brush' ? 'writing' : drawState.tool;
			drawState.tool = next === 'writing' ? 'brush' : next;
			setCalls.push(next);
		},
		_rapierWaterOpen() {},
		_rapierDrawCloseSettingPanels() {},
		_rapierDrawUpdateInkBtn() {},
		_rapierDrawToggleNibRow() {},
	});
	vm.runInContext(drawPencilCode, drawCtx);
	drawCtx._rapierDrawHandlePencilAction('switchEraser');
	assert.equal(drawState.tool, 'erase', 'Pencil tap switches open Draw from writing pen to eraser');
	drawCtx._rapierDrawHandlePencilAction('switchEraser');
	assert.equal(setCalls.at(-1), 'writing', 'Second Pencil tap restores the active writing pen mode');

	const doorSrc = readRepoFile('draw/door.js');
	const inkPenSrc = readRepoFile('editor/ink-pen.js');
	assert.ok(doorSrc.includes('rapier:pencil-action'), 'Cold pen door handles rapier:pencil-action on the page');
	assert.ok(inkPenSrc.includes('rapier:pencil-action'), 'Loaded ink-pen part handles rapier:pencil-action on the page');
});
