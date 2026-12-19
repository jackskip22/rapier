// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {
	WATERCOLOR_CONTROLS,
	buildWatercolorControls,
	watercolorControls,
	waterBrushPreview,
	controlRegistryHash,
	WATER_PIGMENT_SOURCE,
	RAPIER_WATERCOLOR_LOCKED_ACTS,
} from '../agent/controls.mjs';
import * as catalog from '../agent/catalog.mjs';
import * as watercolorOrder from '../draw/watercolor-order.mjs';
const {WATERCOLOR_FREE, watercolorFreeColors, watercolorFreeBrushes} = watercolorOrder;
import {WATER_PIGMENT_DATA} from '../draw/water-pigments.mjs';
import * as waterData from '../draw/water-data.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {verifyNativeControls} from './check-native-controls.mjs';
import {generateWatercolorIntentsSwift} from './ios-intents.mjs';
import {nativeProduct, pageProductsSource} from '../family/products.mjs';
import {proStateSource} from '../family/pro-state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const proScope = vm.createContext({});
vm.runInContext(proStateSource(), proScope);
const RapierPro = proScope.RapierPro;
const storeReceipt = (platform, revision, unlocked, pending = false) => {
	const product = nativeProduct(platform, 'watercolor');
	return {app: product.app, product: product.product, revision,
		state: unlocked ? 'unlocked' : pending ? 'pending' : 'locked', ownership: unlocked ? 'owned' : 'absent', message: ''};
};
const iosReceipt = (revision, unlocked, pending = false) => storeReceipt('ios', revision, unlocked, pending);

function makeLiveHarness({proUnlocked = false, specialtyOffered = false, platform = 'windows'} = {}) {
	let unlocked = proUnlocked;
	let pending = false;
	const rafQueue = [];
	const hostMessages = [];
	const stateObj = {
		open: true,
		finishing: false,
		resize: null,
		session: 1,
		undoStack: [],
		redoStack: [],
		waterSettings: {
			brush: 'water/round',
			tool: 'brush',
			pigment: 'ultramarine',
			paper: 'cold-press',
			size: 50,
			water: 0.6,
			load: 0.5,
			flow: 0.45,
			bleed: 0.5,
			edge: 0.5,
			granulation: 0.45,
			dry: 0.4,
			strength: 'firm',
			angle: 45,
			follow: false,
			sampling: false,
		},
		waterBrushes: [],
	};
	let dirty = false;
	let docName = '';
	let proSheetOpenedCount = 0;

	const listeners = new Map();
	const sandbox = {
		console,
		setTimeout,
		clearTimeout,
		structuredClone,
		requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
		addEventListener: (name, fn) => {
			if (!listeners.has(name)) listeners.set(name, new Set());
			listeners.get(name).add(fn);
		},
		dispatchEvent: event => {
			for (const fn of listeners.get(event.type) || []) fn(event);
		},
		CustomEvent: class CustomEvent {
			constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
		},
		RapierWatercolorControls: {
			WATERCOLOR_CONTROLS,
			buildWatercolorControls,
			watercolorControls,
			waterBrushPreview,
			controlRegistryHash,
			WATER_PIGMENT_SOURCE,
			RAPIER_WATERCOLOR_LOCKED_ACTS,
		},
		RapierWatercolorOrder: {...watercolorOrder},
		RapierDrawWater: waterData,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		rapier: {document: {get filename() { return docName; }}},
		RapierPro,
		RapierPlatform: {
			environment: {id: platform, app: 'watercolor', store: platform !== 'ios', native: true, chrome: 'native'},
			pro: {
				supported: platform !== 'ios',
				state: () => storeReceipt(platform, 1, unlocked, pending),
			},
			water: specialtyOffered ? {
				get available() { return unlocked; },
				authorize: async () => ({authorized: unlocked}),
				shareVideo: async () => true,
			} : {},
			host: {
				publishControlsDescribe: desc => hostMessages.push({op: 'controls.describe', payload: desc}),
				publishControlsState: st => hostMessages.push({op: 'controls.state', payload: st}),
			},
		},
		_rapierDrawState: stateObj,
		_rapierWaterEngine: () => waterData,
		_rapierWaterState: () => stateObj.waterSettings,
		_rapierWaterOwn: () => stateObj.waterBrushes,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => platform !== 'ios' && !unlocked,
		_rapierWatercolorUnsaved: () => dirty,
		_rapierWatercolorKeepsUnsaved: () => dirty,
		_rapierDrawTool: () => 'water',
		_rapierDrawCanvasBlank: () => stateObj.undoStack.length === 0,
		_rapierWatercolorProOffer: () => { proSheetOpenedCount += 1; },
		_rapierWaterSet: (key, val) => {
			if (key === 'size') val = waterData.waterHandSize(val);
			stateObj.waterSettings[key] = val;
			if (key === 'brush') {
				const preset = waterData.waterBrushById(val);
				if (preset) {
					stateObj.waterSettings.size = preset.size;
					stateObj.waterSettings.angle = preset.angle;
					stateObj.waterSettings.follow = preset.follow;
				}
				stateObj.waterSettings.tool = 'brush';
				stateObj.waterSettings.sampling = false;
			}
		},
		_rapierWaterProChoose: async (key, val) => {
			sandbox._rapierWaterSet(key, val);
			return true;
		},
		_rapierWaterStrength: id => {
			const stop = waterData.WATER_STRENGTHS.find(row => row.id === id);
			if (stop) {
				stateObj.waterSettings.load = stop.load;
				stateObj.waterSettings.water = stop.water;
			}
		},
		_rapierDrawSetSetting: (which, val) => {
			if (which === 'nib') sandbox._rapierWaterSet('size', waterData.waterHandFromUi(val));
		},
		_rapierWaterUpdate: () => {},
		_rapierDrawCloseSettingPanels: () => {},
		_rapierPaintRequestSetLayer: async () => true,
		_rapierDrawUndo: async redo => {
			const from = redo ? stateObj.redoStack : stateObj.undoStack;
			const to = redo ? stateObj.undoStack : stateObj.redoStack;
			if (!from.length) return false;
			to.push(from.pop());
			return null;
		},
		_rapierDrawRequestClear: async () => {
			stateObj.undoStack.push({cleared: true});
			stateObj.redoStack.length = 0;
		},
		_rapierWatercolorNew: async () => {
			stateObj.undoStack.length = 0;
			stateObj.redoStack.length = 0;
			docName = '';
			dirty = false;
			return true;
		},
		_rapierWatercolorOpen: async () => {
			docName = 'Opened.svg';
			dirty = false;
			return true;
		},
		_rapierWatercolorSave: async () => {
			docName = docName || 'Painting.svg';
			dirty = false;
			return true;
		},
		_rapierWatercolorExport: async fmt => {
			docName = 'Painting.' + fmt;
			dirty = false;
			return true;
		},
		_rapierWatercolorShare: async () => true,
		_rapierWaterProVideo: async () => true,
		_rapierWatercolorBuy: async () => {
			unlocked = true;
			pending = false;
			sandbox.dispatchEvent(new sandbox.CustomEvent('rapier:pro-changed'));
			return true;
		},
	};
	sandbox.globalThis = sandbox;
	sandbox.window = sandbox;

	const controlsJs = readFileSync(join(repoRoot, 'draw', 'controls.js'), 'utf8');
	vm.runInNewContext(controlsJs, sandbox, {filename: 'draw/controls.js'});

	return {
		sandbox,
		RapierControls: sandbox.RapierControls,
		stateObj,
		hostMessages,
		get proSheetOpenedCount() { return proSheetOpenedCount; },
		setDirty(val) { dirty = val; },
		setUnlocked(val) {
			unlocked = val;
			sandbox.dispatchEvent(new sandbox.CustomEvent('rapier:pro-changed'));
		},
		flushAnimationFrames() {
			const batch = rafQueue.splice(0);
			for (const fn of batch) fn();
		},
	};
}

test('static registry exports through catalog.mjs, freezes deeply, and decodes brush PNG previews', async () => {
	assert.equal(catalog.WATERCOLOR_CONTROLS, WATERCOLOR_CONTROLS);
	assert.equal(typeof catalog.buildWatercolorControls, 'function');
	assert.equal(typeof catalog.watercolorControls, 'function');

	const summary = await verifyNativeControls();
	assert.equal(summary.controls, 30);

	const png = createPaintPNGCodec();
	for (const brush of WATERCOLOR_CONTROLS.options.brushes) {
		assert.match(brush.preview, /^data:image\/png;base64,/);
		const decoded = await png.decode(brush.preview);
		assert.ok(decoded && decoded.width === 28 && decoded.height === 28, 'invalid preview for ' + brush.id);
	}
});

test('adding a pigment to WATER_PIGMENT_DATA appears in describe() and App Intents with no other change', () => {
	const harness = makeLiveHarness({proUnlocked: true});
	const before = harness.RapierControls.describe();
	assert.equal(before.options.pigments.some(p => p.id === 'cobalt-violet-test'), false);

	WATER_PIGMENT_DATA.push({
		id: 'cobalt-violet-test',
		name: 'Cobalt Violet Test',
		ci: 'PV14',
		colour: '#8c3d7a',
		coefficients: [21, 5, 11, -9, 3, 7, 1, 0],
		granulation: 0.7,
		staining: 0.1,
	});
	try {
		const after = harness.RapierControls.describe();
		const added = after.options.pigments.find(p => p.id === 'cobalt-violet-test');
		assert.ok(added, 'added pigment must appear in RapierControls.describe()');
		assert.equal(added.label, 'Cobalt Violet Test');
		assert.equal(added.swatch.srgb, '#8c3d7a');
		assert.equal(added.locked, false);
		assert.notEqual(after.hash, before.hash);

		const generatedSwift = generateWatercolorIntentsSwift(buildWatercolorControls());
		assert.ok(generatedSwift.includes('case cobaltVioletTest = "cobalt-violet-test"'));
		assert.ok(generatedSwift.includes('.cobaltVioletTest: DisplayRepresentation(title: "Cobalt Violet Test")'));
	} finally {
		WATER_PIGMENT_DATA.pop();
	}
});

test('the iOS app carries the first 12 colors and 6 brushes whatever Pro says, and shows no purchase controls', async () => {
	for (const proUnlocked of [false, true]) {
		const {RapierControls} = makeLiveHarness({proUnlocked, platform: 'ios'});
		const desc = RapierControls.describe();
		assert.deepEqual(desc.freeCounts, {colors: 12, brushes: 6});
		const colors = desc.options.pigments.filter(p => !p.specialty);
		const specialty = desc.options.pigments.filter(p => p.specialty);
		assert.equal(colors.length, WATER_PIGMENT_DATA.length, 'all 18 standard pigments listed on iOS');
		assert.equal(specialty.length, waterData.WATER_SPECIALTY_PIGMENTS.length, 'all specialty pigments listed on iOS');
		assert.equal(specialty.every(p => p.locked && !p.free), true, 'every specialty pigment is locked on iOS');
		assert.equal(colors.filter(p => p.free).length, 12, 'twelve free colors on iOS');
		assert.equal(colors.filter(p => !p.locked).length, 12, 'twelve colors whatever Pro says');
		assert.ok(colors.some(p => p.locked));
		assert.equal(desc.options.brushes.length, waterData.WATER_BRUSHES.length, 'all 14 brushes listed on iOS');
		assert.equal(desc.options.brushes.filter(b => b.free).length, 6, 'six free brushes on iOS');
		assert.equal(desc.options.brushes.filter(b => !b.locked).length, 6, 'six brushes whatever Pro says');
		assert.equal(desc.controls.some(c => c.group === 'pro'), false, 'no purchase control on iOS');
		assert.deepEqual({...(await RapierControls.invoke('pro.buy'))}, {ok: false, reason: 'unknown_control'});
		const outside = colors.find(p => p.locked);
		assert.deepEqual({...(await RapierControls.invoke('pigment', outside.id))}, {ok: false, reason: 'locked'});
	}
});

test('locked options and actions return {ok: false, reason: "locked"} without opening web Pro UI, then unlock cleanly', async () => {
	const harness = makeLiveHarness({proUnlocked: false});
	const {RapierControls} = harness;

	const descFree = RapierControls.describe();
	const freeColors = descFree.options.pigments.filter(p => !p.locked);
	const lockedColors = descFree.options.pigments.filter(p => p.locked);
	assert.equal(freeColors.length, WATERCOLOR_FREE.watercolor.colors);
	assert.ok(lockedColors.length > 0);

	const okFree = await RapierControls.invoke('pigment', freeColors[1].id);
	assert.deepEqual({...okFree}, {ok: true, value: freeColors[1].id});
	assert.equal(RapierControls.state().values.pigment, freeColors[1].id);

	const lockedPigmentRes = await RapierControls.invoke('pigment', lockedColors[0].id);
	assert.deepEqual({...lockedPigmentRes}, {ok: false, reason: 'locked'});
	assert.equal(RapierControls.state().values.pigment, freeColors[1].id);

	const lockedBrush = descFree.options.brushes.find(b => b.locked);
	assert.deepEqual({...(await RapierControls.invoke('brush', lockedBrush.id))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('paper', 'rough'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('tool', 'lift'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('new'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('open'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('export', 'png'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('export', 'ora'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('share'))}, {ok: false, reason: 'locked'});
	assert.deepEqual({...(await RapierControls.invoke('timelapse'))}, {ok: false, reason: 'locked'});
	harness.stateObj.undoStack.push({step: 1});
	assert.deepEqual({...(await RapierControls.invoke('undo'))}, {ok: true, value: true});
	assert.deepEqual({...(await RapierControls.invoke('redo'))}, {ok: true, value: true});
	harness.stateObj.undoStack.length = 0;
	harness.stateObj.redoStack.length = 0;
	assert.deepEqual({...(await RapierControls.invoke('save'))}, {ok: true, value: true});
	assert.deepEqual({...(await RapierControls.invoke('export', 'jxl'))}, {ok: true, value: 'jxl'});
	assert.equal(harness.proSheetOpenedCount, 0, 'native invoke must never open the web Pro dialog');

	const events = [];
	const unsub = RapierControls.subscribe((st, nextDesc) => events.push({st, nextDesc}));

	await RapierControls.invoke('size', 35);
	await RapierControls.invoke('size', 62);
	await RapierControls.invoke('strength', 'butter');
	assert.equal(events.length, 0, 'notifications must wait for the animation frame');
	harness.flushAnimationFrames();
	assert.equal(events.length, 1, 'multiple changes in one frame must coalesce to one callback');
	assert.equal(events[0].st.values.size, 62);
	assert.equal(events[0].st.values.strength, 'butter');
	assert.equal(events[0].nextDesc, null, 'hash did not change during ordinary value updates');

	const buyRes = await RapierControls.invoke('pro.buy');
	assert.deepEqual({...buyRes}, {ok: true, value: true});
	harness.flushAnimationFrames();
	assert.equal(events.length, 2);
	assert.equal(events[1].st.pro.unlocked, true);
	assert.ok(events[1].nextDesc && events[1].nextDesc.hash !== descFree.hash);

	const unlockedPigmentRes = await RapierControls.invoke('pigment', lockedColors[0].id);
	assert.deepEqual({...unlockedPigmentRes}, {ok: true, value: lockedColors[0].id});

	const prevHash = RapierControls.describe().hash;
	harness.stateObj.waterBrushes.push({
		id: 'water/own-test1',
		name: 'Bristle Fan',
		water: {
			brush: 'water/own-test1',
			tip: {width: 4, height: 4, mask: new Array(16).fill(200)},
		},
	});
	RapierControls.notify();
	harness.flushAnimationFrames();
	const customDesc = events.at(-1).nextDesc;
	assert.ok(customDesc && customDesc.hash !== prevHash);
	const ownEntry = customDesc.options.brushes.find(b => b.id === 'water/own-test1');
	assert.ok(ownEntry && ownEntry.custom === true && ownEntry.preview.startsWith('data:image/png;base64,'));

	unsub();
});

test('shell/platform.js routes chrome=native and controls.describe/state/invoke/result over RapierHost', async () => {
	const postedToNative = [];
	let hostOnMessage = null;

	const platformCode = readFileSync(join(repoRoot, 'shell', 'platform.js'), 'utf8');
	const controlsCode = readFileSync(join(repoRoot, 'draw', 'controls.js'), 'utf8');

	const domListeners = new Map();
	const env = {
		console,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		structuredClone,
		TextEncoder,
		TextDecoder,
		Uint8Array,
		ArrayBuffer,
		DataView,
		Blob,
		URL,
		URLSearchParams,
		crypto: globalThis.crypto,
		btoa: str => Buffer.from(str, 'binary').toString('base64'),
		atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
		requestAnimationFrame: fn => setTimeout(fn, 5),
		cancelAnimationFrame: id => clearTimeout(id),
		location: {protocol: 'http:', hostname: '127.0.0.1', port: '47190', origin: 'http://127.0.0.1:47190', pathname: '/rapier.html', search: '', hash: '', href: 'http://127.0.0.1:47190/rapier.html'},
		history: {state: null, length: 1, replaceState() {}, pushState() {}, go() {}},
		navigator: {userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)'},
		document: {
			documentElement: {classList: {add() {}, remove() {}, contains: () => true}, style: {setProperty() {}}, dataset: {}},
			head: {appendChild() {}},
			body: {classList: {contains: () => false}},
			getElementById: () => null,
			querySelector: () => null,
			querySelectorAll: () => [],
			createElement: () => ({setAttribute() {}, style: {}, remove() {}}),
			addEventListener() {},
			removeEventListener() {},
		},
		addEventListener: (type, fn) => {
			if (!domListeners.has(type)) domListeners.set(type, new Set());
			domListeners.get(type).add(fn);
		},
		removeEventListener: (type, fn) => domListeners.get(type)?.delete(fn),
		dispatchEvent: evt => { for (const fn of domListeners.get(evt.type) || []) fn(evt); return true; },
		CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
		Event: class Event { constructor(type) { this.type = type; } },
		__RAPIER_NATIVE_PLATFORM_ID: 'ios',
		__RAPIER_NATIVE_APP: 'watercolor',
		__RAPIER_NATIVE_CHROME: 'native',
		RapierPreferenceDefinitions: {PREFERENCE_DEFINITIONS: {}},
		RapierWatercolorControls: {
			WATERCOLOR_CONTROLS,
			buildWatercolorControls,
			watercolorControls,
			waterBrushPreview,
			controlRegistryHash,
			WATER_PIGMENT_SOURCE,
			RAPIER_WATERCOLOR_LOCKED_ACTS,
		},
		RapierWatercolorOrder: {...watercolorOrder},
		RapierDrawWater: waterData,
		_rapierDocumentNameIsAdmissible: name => typeof name === 'string' && name.length > 0,
		_rapierBootstrapRuntime: {pendingIntake: null, complete: true},
		_rapierDrawState: {
			open: true,
			finishing: false,
			session: 1,
			undoStack: [],
			redoStack: [],
			waterSettings: {brush: 'water/round', tool: 'brush', pigment: 'ultramarine', paper: 'cold-press', size: 50, water: 0.6, load: 0.5, flow: 0.45, bleed: 0.5, edge: 0.5, granulation: 0.45, dry: 0.4, strength: 'firm', angle: 45, follow: false, sampling: false},
			waterBrushes: [],
		},
		_rapierWaterEngine: () => waterData,
		_rapierWaterState: () => env._rapierDrawState.waterSettings,
		_rapierWaterSet: (k, v) => { env._rapierDrawState.waterSettings[k] = v; },
		RapierHost: {
			postMessage(raw) {
				const parsed = JSON.parse(raw);
				postedToNative.push(parsed);
				if (parsed.operation === 'platform.state' && hostOnMessage) {
					queueMicrotask(() => hostOnMessage({
						data: JSON.stringify({
							type: 'response',
							id: parsed.id,
							ok: true,
							result: {
								platformId: 'ios',
								capabilities: {share: true, saveAs: true, saveInPlace: true},
								pro: iosReceipt(0, false),
								recents: [],
								pendingIntake: false,
							},
						}),
					}));
				} else if (hostOnMessage) {
					queueMicrotask(() => hostOnMessage({
						data: JSON.stringify({type: 'response', id: parsed.id, ok: true, result: {}}),
					}));
				}
			},
			get onmessage() { return hostOnMessage; },
			set onmessage(fn) { hostOnMessage = fn; },
		},
	};
	env.window = env;
	env.self = env;
	env.top = env;
	env.globalThis = env;

	vm.createContext(env);
	vm.runInContext(pageProductsSource() + '\n' + proStateSource(), env, {filename: 'rapier-products.js'});
	vm.runInContext(platformCode, env, {filename: 'shell/platform.js'});
	vm.runInContext(controlsCode, env, {filename: 'draw/controls.js'});

	await env.RapierPlatform.environment.ready();
	assert.equal(env.RapierPlatform.environment.id, 'ios');
	assert.equal(env.RapierPlatform.environment.app, 'watercolor');
	assert.equal(env.RapierPlatform.environment.chrome, 'native');
	assert.equal(env.RapierPlatform.environment.store, false);
	assert.equal(env.RapierPlatform.pro.supported, false);
	assert.equal(env.RapierPro.proStateUnlocked(env.RapierPlatform.pro.state()), false);

	assert.equal(env.RapierControls.connectHost(), true);
	assert.ok(postedToNative.some(m => m.operation === 'controls.describe' && m.arguments.app === 'watercolor'));
	assert.ok(postedToNative.some(m => m.operation === 'controls.state' && m.arguments.revision >= 1));

	hostOnMessage({
		data: JSON.stringify({
			type: 'event',
			event: 'controls.invoke',
			detail: {requestId: 'swift-req-1', id: 'size', value: 77},
		}),
	});
	await new Promise(resolve => setTimeout(resolve, 25));
	const resultMsg = postedToNative.find(m => m.operation === 'controls.result' && m.arguments.requestId === 'swift-req-1');
	assert.ok(resultMsg, 'expected controls.result message');
	assert.equal(resultMsg.arguments.ok, true);
	assert.equal(resultMsg.arguments.value, 77);

	hostOnMessage({
		data: JSON.stringify({
			type: 'event',
			event: 'controls.invoke',
			detail: {requestId: 'swift-req-2', id: 'pigment', value: 'lamp-black'},
		}),
	});
	await new Promise(resolve => setTimeout(resolve, 25));
	const lockedMsg = postedToNative.find(m => m.operation === 'controls.result' && m.arguments.requestId === 'swift-req-2');
	assert.ok(lockedMsg);
	assert.equal(lockedMsg.arguments.ok, false);
	assert.equal(lockedMsg.arguments.reason, 'locked');
});

test('hand-written Swift files never name any pigment, brush or Water tool', () => {
	const nativeDir = resolve(repoRoot, '..', '..', 'ios-shell', 'repo', 'ios', 'Watercolor', 'Native');
	if (!existsSync(nativeDir)) return;

	const forbiddenNames = [
		...WATER_PIGMENT_DATA.map(p => p.id),
		...WATER_PIGMENT_DATA.map(p => p.name),
		...waterData.WATER_SPECIALTY_PIGMENTS.map(p => p.id),
		...waterData.WATER_BRUSHES.map(b => b.id),
		...waterData.WATER_BRUSHES.filter(b => b.id !== 'water/round' && b.id !== 'water/detail').map(b => b.name),
		'ultramarine', 'sap-green', 'dioxazine-violet', 'pyrrol-scarlet', 'phthalo-turquoise',
		'rigger', 'filbert', 'spatter', 'stipple', 'hake',
	];

	const files = readdirSync(nativeDir).filter(f => f.endsWith('.swift')).map(f => join(nativeDir, f));
	const nativeTestFile = resolve(repoRoot, '..', '..', 'ios-shell', 'repo', 'ios', 'WatercolorTests', 'WatercolorNativeTests.swift');
	if (existsSync(nativeTestFile)) files.push(nativeTestFile);

	for (const file of files) {
		const content = readFileSync(file, 'utf8');
		for (const forbidden of forbiddenNames) {
			assert.equal(
				content.toLowerCase().includes('"' + forbidden.toLowerCase() + '"'),
				false,
				`${file} must not hardcode "${forbidden}"`
			);
		}
	}
});
