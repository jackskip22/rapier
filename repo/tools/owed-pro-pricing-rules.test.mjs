// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);

const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');
const importRepo = rel => import(pathToFileURL(join(repoRoot, rel)).href + '?t=' + Date.now() + Math.random());
const {declarations} = await import(pathToFileURL(join(defaultRepoRoot, 'tools/check-satellite-support.mjs')).href);

test('P01: Launch payment off keeps website Pro locked and unbuyable, /pro says nothing about opening soon, and Watercolor web shells show only More in the apps without buy or open-soon text', async () => {
	const checkout = JSON.parse(readRepo('pro-checkout.json'));
	assert.deepEqual(checkout, {pro: null, publicKey: null}, 'pro-checkout.json stays null while payment is off');

	const products = await importRepo('family/products.mjs');
	const RapierPro = await importRepo('family/pro-state.mjs');
	const RapierPreferenceDefinitions = await importRepo('shell/preferences.mjs');

	const webRapier = products.FAMILY_PRODUCTS.find(row => row.id === 'web-rapier');
	assert.ok(webRapier, 'web-rapier product entry exists');
	assert.equal(webRapier.purchase.providerId, null, 'web-rapier providerId stays null until store setup');
	assert.equal(webRapier.status, 'planned purchase');
	for (const proId of webRapier.unlocks) {
		assert.equal(webRapier.free.items.includes(proId), false, `Pro feature ${proId} must never be listed as free on web-rapier`);
	}

	const platformSrc = readRepo('shell/platform.js');
	const engineSrc = readRepo('editor/engine.js');
	const sheetsSrc = readRepo('editor/sheets.js');

	const platCtx = vm.createContext({
		console, URL, URLSearchParams, Object, Map, Set, Promise, Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder,
		RAPIER_PRO_CHECKOUT: checkout,
		RapierPreferenceDefinitions,
		RapierProducts: products.pageProducts(),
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
	const sheetsFn = declarations(sheetsSrc, ['_sheetsDom', '_sheetsWindowsProTerms', '_sheetsRenderProSheet']);

	const makeEl = () => ({
		textContent: '', hidden: false, disabled: false, children: [],
		replaceChildren(...nodes) { this.children = nodes; },
		setAttribute() {}, append(...nodes) { this.children.push(...nodes); },
	});
	const refs = {
		proOverlay: makeEl(), proCopy: makeEl(), proList: makeEl(),
		proBuy: makeEl(), proRestore: makeEl(), proStatus: makeEl(),
	};
	const ctx = vm.createContext({
		console, RapierProducts: products.pageProducts(), RapierPro,
		RapierPlatform: platCtx.RapierPlatform,
		_rapierUi: {refs},
		_rapierProFeaturesHere: () => products.pageProducts().PRO_FEATURES,
		_rapierUiProRestoreFields: () => [],
		_rapierUiOpenProSheet: () => {},
		document: {
			createElement: () => makeEl(),
			getElementById: () => makeEl(),
		},
	});
	ctx.window = ctx; ctx.globalThis = ctx;
	vm.runInContext(proFns + '\n' + engineSrc.slice(uiProStart, uiProEnd) + '\n' + sheetsFn + '\nglobalThis._uiPro = _rapierUiPro;', ctx);

	for (const feat of products.pageProducts().PRO_FEATURES) {
		assert.equal(ctx._rapierFeatureAllowed(feat.id), false, `Pro feature stays locked on rapier.website: ${feat.id}`);
	}
	ctx._uiPro.feature = 'focus';
	ctx._sheetsRenderProSheet();
	assert.equal(refs.proBuy.disabled, true, 'Pro sheet Buy button stays disabled when checkout is off');
	assert.equal(refs.proRestore.disabled, true, 'Pro sheet Restore button stays disabled when checkout is off');
	assert.equal(refs.proStatus.hidden, true, 'Pro sheet status line stays hidden with checkout off');
	assert.equal(refs.proStatus.textContent, '', 'Pro sheet status carries no buy/open-soon text');

	const proServerSrc = readRepo('pro-server.js');
	assert.equal(/opens soon/i.test(proServerSrc), false, '/pro never says buying opens soon (his 13 Dec 00:04)');
	assert.ok(/!held\?\.url\s*\?\s*''/.test(proServerSrc), '/pro product cards carry no buy line when the payment link is unset');

	const webWatercolor = products.FAMILY_PRODUCTS.find(row => row.id === 'web-watercolor');
	assert.ok(webWatercolor, 'web-watercolor product entry exists');
	assert.equal(webWatercolor.purchase, null, 'web-watercolor has no web purchase');
	assert.deepEqual(webWatercolor.unlocks, [], 'web-watercolor unlocks nothing on the website');

	const waterToolSrc = readRepo('draw/water-tool.js');
	assert.ok(/if\s*\(_rapierWaterWebSite\(\)\)\s*\{\s*_rapierWaterLockHide\(\);\s*_rapierWaterMoreInApps\(\);\s*return;\s*\}/.test(waterToolSrc),
		'Watercolor web shell routes locked choices to _rapierWaterMoreInApps');
	const fnStart = waterToolSrc.indexOf('function _rapierWaterMoreInApps(');
	assert.ok(fnStart >= 0, '_rapierWaterMoreInApps exists in draw/water-tool.js');
	const fnBody = waterToolSrc.slice(fnStart, fnStart + 2400);
	assert.ok(fnBody.includes('More in the apps'), 'Watercolor web shell shows More in the apps');
	assert.equal(/opens?\s+soon|buy\s+for|\$\d/i.test(fnBody), false,
		'Watercolor web shell never says buy, price, or opening soon');
});

test('P02: Pro feature set stays pinned in family/products.mjs unless explicitly changed', async () => {
	const products = await importRepo('family/products.mjs');
	const actualIds = products.PRO_FEATURES.map(row => row.id);
	const expectedIds = [
		'widget',
		'icon',
		'lockedNotes',
		'defaultDocumentFont',
		'presets',
		'video',
		'palettes',
		'trace',
		'watercolorColors',
		'watercolorBrushes',
		'mixing',
		'values',
		'sync',
		'compare.full',
		'focus',
		'readingTime',
		'typewriter',
	];
	assert.deepEqual(actualIds, expectedIds, 'PRO_FEATURES ids remain pinned in exact order without drift');

	const androidRapier = products.FAMILY_PRODUCTS.find(row => row.id === 'android-rapier');
	const windowsRapier = products.FAMILY_PRODUCTS.find(row => row.id === 'windows-rapier');
	const webRapier = products.FAMILY_PRODUCTS.find(row => row.id === 'web-rapier');
	for (const id of expectedIds) {
		assert.ok(androidRapier.unlocks.includes(id), `android-rapier unlocks ${id}`);
	}
	for (const id of ['lockedNotes', 'defaultDocumentFont', 'presets', 'sync', 'compare.full', 'focus', 'readingTime', 'typewriter']) {
		assert.ok(windowsRapier.unlocks.includes(id), `windows-rapier keeps Pro feature ${id}`);
		assert.ok(webRapier.unlocks.includes(id), `web-rapier keeps Pro feature ${id}`);
		assert.equal(windowsRapier.free.items.includes(id), false, `windows-rapier never moves Pro feature ${id} to free`);
		assert.equal(webRapier.free.items.includes(id), false, `web-rapier never moves Pro feature ${id} to free`);
	}
});

test('P03: One product table holds each app name, package ID, and purchase ID, and Rapier Play purchase stays its canonical lifetime SKU', async () => {
	const products = await importRepo('family/products.mjs');
	const checkMod = await importRepo('tools/check-products.mjs');

	assert.ok(Array.isArray(products.FAMILY_PRODUCTS) && products.FAMILY_PRODUCTS.length >= 11,
		'FAMILY_PRODUCTS single product table holds every app row');

	const androidRapier = products.FAMILY_PRODUCTS.find(row => row.id === 'android-rapier');
	assert.ok(androidRapier, 'android-rapier row exists in FAMILY_PRODUCTS');
	assert.equal(androidRapier.identity.id, ['app', 'rapier'].join('.'), 'Rapier Android package ID stays canonical');
	assert.equal(androidRapier.purchase.id, ['rapier', 'pro', 'lifetime'].join('_'), 'Rapier Play purchase ID stays permanent');
	assert.equal(androidRapier.purchase.kind, 'lifetime');
	assert.equal(androidRapier.purchase.consumable, false);

	for (const row of products.FAMILY_PRODUCTS) {
		assert.ok(typeof row.name === 'string' && row.name.length > 0, `${row.id} carries canonical app name`);
		assert.ok(typeof row.identity?.id === 'string' && row.identity.id.length > 0, `${row.id} carries canonical package/origin identity`);
		if (row.id !== 'web-watercolor') {
			assert.ok(typeof row.purchase?.id === 'string' && row.purchase.id.length > 0, `${row.id} carries canonical purchase ID`);
		}
	}

	const failures = checkMod.checkProducts({repo: repoRoot, absent: 'skip'});
	assert.deepEqual(failures, [], `checkProducts must detect zero product-table drift across repo: ${failures.join('; ')}`);
});
