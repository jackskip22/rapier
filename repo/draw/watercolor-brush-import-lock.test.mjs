// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as WaterData from './water-data.mjs';
import * as Order from './watercolor-order.mjs';
import * as ControlsRegistry from '../agent/controls.mjs';

const waterProSrc = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');
const waterToolSrc = readFileSync(new URL('./water-tool.js', import.meta.url), 'utf8');
const drawJsSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

function extractSimpleFn(source, name) {
	const at = source.indexOf('function ' + name + '(');
	assert.ok(at >= 0, 'expected function ' + name);
	let depth = 0, i = source.indexOf('{', at);
	for (; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}' && --depth === 0) return source.slice(at, i + 1);
	}
	throw new Error('Unclosed function ' + name);
}

const drawFns = ['_rapierWatercolorApp', '_rapierWatercolorFree', '_rapierWatercolorDemo']
	.map(n => extractSimpleFn(drawJsSrc, n)).join('\n');

function createBrushHost({id = 'web', app = 'rapier', demo = false, waterAvailable = false, waterOffered = true} = {}) {
	const toasts = [];
	const proSheets = [];
	const appSheets = [];
	let demoOffers = 0;
	const store = new Map();
	const localStorage = {
		getItem: k => (store.has(k) ? store.get(k) : null),
		setItem: (k, v) => store.set(k, String(v)),
		removeItem: k => store.delete(k),
	};
	const ctx = vm.createContext({
		structuredClone,
		JSON,
		Math,
		Number,
		Array,
		Object,
		String,
		Error,
		Promise,
		Map,
		Set,
		localStorage,
		document: {activeElement: null},
		RAPIER_DRAW_ICON_WRAP: s => `<svg>${s}</svg>`,
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		RapierWatercolorOrder: Order,
		RapierWatercolorControls: ControlsRegistry,
		RapierDrawWater: WaterData,
		_rapierDrawClamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
		_rapierPaintDigest: s => 'd' + Buffer.from(s).toString('hex').slice(0, 12),
		_rapierDrawTool: () => 'water',
		_rapierDrawCloseSettingPanels: () => {},
		_rapierDrawEscapeAttr: s => String(s),
		_rapierRequireFeature: () => true,
		_rapierUiOpenProSheet: detail => proSheets.push(detail),
		_rapierWatercolorProOffer: () => { demoOffers++; },
		showToast: (msg, kind, _action, err) => toasts.push({msg, kind, err: err ? String(err.message || err) : ''}),
		RapierPlatform: {
			environment: {id, app, native: id !== 'web', store: demo, chrome: 'web'},
			water: waterOffered
				? {available: waterAvailable, authorize: async () => ({authorized: waterAvailable})}
				: {available: false, authorize: null},
			pro: {state: () => ({state: waterAvailable ? 'unlocked' : 'locked'})},
		},
		RapierPro: {proStateUnlocked: s => s?.state === 'unlocked'},
		_rapierDrawState: {open: true, session: 1, finishing: false, surface: null, recipe: {shapes: []}},
		addEventListener: () => {},
		setTimeout,
		clearTimeout,
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(drawFns + '\n' + waterProSrc + '\n' + waterToolSrc, ctx);
	ctx._rapierWaterMoreInApps = () => { appSheets.push('apps'); };
	return {ctx, toasts, proSheets, appSheets, getDemoOffers: () => demoOffers, store};
}

function makeBrushFile(name, definition) {
	const json = JSON.stringify({name, definition});
	return {name: name + '.water.json', text: async () => json};
}

const orderedPigments = Order.watercolorOrdered(WaterData.WATER_PIGMENTS);
const orderedBrushes = Order.watercolorBrushesOrdered(WaterData.WATER_BRUSHES);
const freeBrush = orderedBrushes[0].id;
const lockedWebBrush = orderedBrushes[6].id;
const freePigment = orderedPigments[0].id;
const lockedWebPigment = orderedPigments[12].id;
const specialtyId = WaterData.WATER_SPECIALTY_PIGMENTS[0].id;
const proPaperId = WaterData.WATER_PRO_PAPERS[0].id;

test('website free tier admits imported .water.json with free brush and pigment, and gates locked brush, locked pigment, specialty pigment, and Pro paper with the More in the apps sheet', async () => {
	const host = createBrushHost({id: 'web', app: 'rapier', waterAvailable: false, waterOffered: true});
	const settings = host.ctx._rapierWaterState();

	const freeDef = WaterData.waterBrushDefinition(orderedBrushes[2].id, {pigment: orderedPigments[3].id, size: 64});
	await host.ctx._rapierWaterAddBrush(makeBrushFile('MyFilbert', freeDef));
	assert.equal(settings.brush, orderedBrushes[2].id);
	assert.equal(settings.pigment, orderedPigments[3].id);
	assert.equal(settings.size, 64);
	assert.equal(host.proSheets.length, 0);
	assert.equal(host.toasts.length, 0);

	const lockedBrushDef = WaterData.waterBrushDefinition(lockedWebBrush, {pigment: freePigment, size: 77});
	await host.ctx._rapierWaterAddBrush(makeBrushFile('LockedHake', lockedBrushDef));
	assert.equal(host.appSheets.length, 1);
	assert.equal(host.proSheets.length, 0, 'the website opens no Pro sheet');
	assert.equal(settings.brush, orderedBrushes[2].id, 'locked brush import must not select locked brush');
	assert.equal(settings.size, 64);
	assert.equal(host.toasts.length, 0);

	host.appSheets.length = 0;
	const lockedPigDef = WaterData.waterBrushDefinition(freeBrush, {pigment: lockedWebPigment, size: 55});
	await host.ctx._rapierWaterAddBrush(makeBrushFile('LockedPigmentBrush', lockedPigDef));
	assert.equal(host.appSheets.length, 1);
	assert.equal(host.proSheets.length, 0);
	assert.equal(settings.pigment, orderedPigments[3].id, 'locked pigment import must not select locked pigment');
	assert.equal(host.toasts.length, 0);

	host.appSheets.length = 0;
	const specDef = WaterData.waterBrushDefinition(freeBrush, {pigment: specialtyId});
	await host.ctx._rapierWaterAddBrush(makeBrushFile('LunarBrush', specDef));
	assert.equal(host.appSheets.length, 1);
	assert.equal(host.proSheets.length, 0);
	assert.equal(settings.pigment, orderedPigments[3].id);
	assert.equal(host.toasts.length, 0);

	host.appSheets.length = 0;
	const mixedSpec = WaterData.mixWaterPigments(freePigment, specialtyId, 0.5);
	const choseSpec = await host.ctx._rapierWaterProChoose('pigment', mixedSpec);
	assert.equal(choseSpec, false);
	assert.equal(host.appSheets.length, 1);
	assert.equal(host.proSheets.length, 0);
	assert.equal(host.toasts.length, 0);

	host.appSheets.length = 0;
	const paperDef = WaterData.waterBrushDefinition(freeBrush, {pigment: freePigment, paper: proPaperId});
	await host.ctx._rapierWaterAddBrush(makeBrushFile('ProPaperBrush', paperDef));
	assert.equal(host.appSheets.length, 1);
	assert.equal(host.proSheets.length, 0);
	assert.equal(settings.paper, 'cold-press');
	assert.equal(host.toasts.length, 0);

	assert.equal(host.ctx._rapierWaterProBrushAvailable({id: 'water/own-abc', name: 'SavedLocked', water: {pigment: lockedWebPigment, paper: 'cold-press'}}), false);
});

test('iOS Watercolor refuses uncarried brush, uncarried pigment, specialty pigment, and Pro paper imports with Rapier exclusive', async () => {
	const host = createBrushHost({id: 'ios', app: 'watercolor', waterAvailable: false, waterOffered: false});
	const settings = host.ctx._rapierWaterState();

	for (const [label, def] of [
		['uncarried brush', WaterData.waterBrushDefinition(lockedWebBrush, {pigment: freePigment})],
		['uncarried pigment', WaterData.waterBrushDefinition(freeBrush, {pigment: lockedWebPigment})],
		['specialty pigment', WaterData.waterBrushDefinition(freeBrush, {pigment: specialtyId})],
		['pro paper', WaterData.waterBrushDefinition(freeBrush, {pigment: freePigment, paper: proPaperId})],
	]) {
		host.toasts.length = 0;
		await host.ctx._rapierWaterAddBrush(makeBrushFile('Test', def));
		assert.deepEqual(host.toasts.map(t => t.msg), ['Rapier exclusive'], label);
		assert.equal(settings.brush, 'water/round', label);
		assert.equal(settings.pigment, 'ultramarine', label);
		assert.equal(settings.paper, 'cold-press', label);
	}

	const mixedSpec = WaterData.mixWaterPigments(freePigment, specialtyId, 0.5);
	host.toasts.length = 0;
	assert.equal(await host.ctx._rapierWaterProChoose('pigment', mixedSpec), false);
	assert.deepEqual(host.toasts.map(t => t.msg), ['Rapier exclusive']);
});
