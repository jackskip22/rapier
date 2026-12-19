// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierPreferenceDefinitions from '../shell/preferences.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('at-the-1-3-0-launch-with-payment-off-until-his-online-store-is-s', () => {
	const checkout = JSON.parse(readFileSync(resolve(repo, 'pro-checkout.json'), 'utf8'));
	assert.deepEqual(checkout, {pro: null, publicKey: null}, 'payment is off at 1.3.0 launch');

	const platformSrc = readFileSync(resolve(repo, 'shell/platform.js'), 'utf8');
	const engineSrc = readFileSync(resolve(repo, 'editor/engine.js'), 'utf8');
	const sheetsSrc = readFileSync(resolve(repo, 'editor/sheets.js'), 'utf8');

	const platCtx = vm.createContext({
		console, URL, URLSearchParams, Object, Map, Set, Promise, Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder,
		RAPIER_PRO_CHECKOUT: {pro: null, publicKey: null},
		RapierPreferenceDefinitions,
		RapierProducts: pageProducts(),
		RapierPro,
		RapierStorage: {scope: '', keptBindings: 'rapier:kept', nativeSaveIntents: 'rapier:intents'},
		location: {href: 'https://rapier.website/', origin: 'https://rapier.website', protocol: 'https:', hostname: 'rapier.website', pathname: '/', search: '', hash: ''},
		navigator: {userAgent: 'Mozilla/5.0'},
		document: {documentElement: {hasAttribute: () => false, getAttribute: () => null, classList: {add() {}, remove() {}}}, head: {appendChild() {}}, createElement: () => ({setAttribute() {}, style: {}}), querySelector: () => null, getElementById: () => null, addEventListener() {}, removeEventListener() {}},
		localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		addEventListener() {}, removeEventListener() {},
	});
	platCtx.window = platCtx; platCtx.self = platCtx; platCtx.top = platCtx; platCtx.globalThis = platCtx;
	vm.runInContext(platformSrc, platCtx);
	assert.equal(platCtx.RapierPlatform.pro.supported, false, 'pro.supported stays false while payment is off');
	assert.equal(platCtx.RapierPlatform.pro.offered, true, 'pro.offered is true on https://rapier.website');

	const proFns = declarations(engineSrc, [
		'_rapierProFeatures', '_rapierProUnlocked', '_rapierFeatureAllowedForPlatform', '_rapierFeatureAllowed', '_rapierRequireFeature', '_rapierUiAndroid', '_rapierUiPlatformFacts',
	]);
	const uiProStart = engineSrc.indexOf('const _rapierUiPro = {');
	const uiProEnd = engineSrc.indexOf("\n// The website's restore fields", uiProStart);
	const sheetsFn = declarations(sheetsSrc, ['_sheetsDom', '_sheetsRenderProSheet']);

	const makeEl = () => ({
		textContent: '', hidden: false, disabled: false, children: [],
		replaceChildren(...nodes) { this.children = nodes; },
		setAttribute() {}, append(...nodes) { this.children.push(...nodes); },
	});
	const refs = {
		proOverlay: makeEl(), proCopy: makeEl(), proList: makeEl(),
		proBuy: makeEl(), proRestore: makeEl(), proStatus: makeEl(),
	};
	const restoreRow = makeEl(), waterApps = makeEl();
	const openedSheets = [];
	const ctx = vm.createContext({
		console, RapierProducts: pageProducts(), RapierPro,
		RapierPlatform: platCtx.RapierPlatform,
		_rapierUi: {refs},
		_rapierProFeaturesHere: () => pageProducts().PRO_FEATURES,
		_rapierUiProRestoreFields: () => [],
		_rapierUiOpenProSheet: detail => { openedSheets.push(detail); },
		document: {
			createElement: () => makeEl(),
			getElementById: id => id === 'pro-sheet-restore-row' ? restoreRow : id === 'pro-sheet-watercolor' ? waterApps : null,
		},
	});
	ctx.window = ctx; ctx.globalThis = ctx;
	vm.runInContext(proFns + '\n' + engineSrc.slice(uiProStart, uiProEnd) + '\n' + sheetsFn + '\nglobalThis._uiPro = _rapierUiPro;', ctx);

	for (const feat of pageProducts().PRO_FEATURES) {
		assert.equal(ctx._rapierFeatureAllowed(feat.id), false, 'Pro feature stays locked on rapier.website at launch: ' + feat.id);
	}
	assert.equal(ctx._uiPro.unlocked, false, '_rapierUiPro.unlocked is false on rapier.website with payment off');
	assert.equal(ctx._rapierUiPlatformFacts().pro, true, '_rapierUiPlatformFacts().pro is true on rapier.website');
	assert.equal(ctx._rapierUiPlatformFacts().androidPro, true, '_rapierUiPlatformFacts().androidPro is true on rapier.website');
	assert.equal(ctx._rapierRequireFeature('focus', {source: 'settings'}), false);
	assert.equal(openedSheets.length, 1, 'tapping a Pro feature opens the Pro offer sheet');

	ctx._uiPro.feature = 'focus';
	ctx._sheetsRenderProSheet();
	assert.equal(refs.proBuy.disabled, true, 'nothing can be bought yet (buy button disabled)');
	assert.equal(refs.proRestore.disabled, true, 'restore button disabled while payment is off');
	assert.equal(refs.proStatus.hidden, true, 'Buying opens soon status line is removed');
	assert.equal(refs.proStatus.textContent, '', 'no Buying opens soon text');

	const offlinePlatform = {environment: {id: 'web'}, pro: {supported: false, offered: false}};
	assert.equal(ctx._rapierFeatureAllowedForPlatform('focus', offlinePlatform), true, 'offline/embed copies without Pro offer stay free');
});
