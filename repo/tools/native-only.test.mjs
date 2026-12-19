// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {stripperFor} from './strip-comments.mjs';
import {NATIVE_ONLY_FILES, NATIVE_ONLY_MARKERS, NATIVE_ONLY_SWITCH, applyNativeOnly, isNativeAppsEnabled, nativeOnlyShell} from './native-only.mjs';
import {checkNativeOnlyApp, checkNativeOnlyPublic, checkNativeOnlyWeb} from './check-native-only.mjs';
import {createGroupPacker} from './packed-group.mjs';
import * as WaterData from '../draw/water-data.mjs';
import * as WaterOrder from '../draw/watercolor-order.mjs';

const squeeze = text => String(text).replace(/\s+/g, '');
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function moduleExportsOf(code, rel) {
	const ast = acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
	const names = new Set();
	for (const node of ast.body) {
		if (node.type === 'ExportNamedDeclaration') {
			if (node.declaration) {
				if (node.declaration.id) names.add(node.declaration.id.name);
				if (node.declaration.declarations) {
					for (const d of node.declaration.declarations) names.add(d.id.name);
				}
			}
			for (const spec of node.specifiers || []) names.add(spec.exported.name);
		} else if (node.type === 'ExportDefaultDeclaration') {
			names.add('default');
		}
	}
	assert.ok(names.size > 0, 'expected exports in ' + rel);
	return [...names].sort();
}

test('native-only list covers every Pro Watercolor source file and verifies markers in real files', () => {
	assert.equal(NATIVE_ONLY_SWITCH, 'RAPIER_NATIVE_APPS');
	assert.equal(NATIVE_ONLY_FILES.length, 10);
	assert.equal(isNativeAppsEnabled({}), false);
	assert.equal(isNativeAppsEnabled({RAPIER_NATIVE_APPS: '1'}), true);
	for (const row of NATIVE_ONLY_MARKERS) {
		assert.ok(NATIVE_ONLY_FILES.includes(row.file));
		const raw = readFileSync(join(repoRoot, row.file), 'utf8');
		assert.ok(squeeze(raw).includes(squeeze(row.marker)), 'real file must contain marker: ' + row.file);
	}
});

test('every native-only shell keeps exact exports, valid syntax, zero native-only markers, and post-strip idempotence', () => {
	for (const rel of NATIVE_ONLY_FILES) {
		const raw = readFileSync(join(repoRoot, rel), 'utf8');
		const shell = nativeOnlyShell(rel, raw);
		assert.notEqual(shell, raw, 'shell must strip native-only code: ' + rel);
		for (const row of NATIVE_ONLY_MARKERS) {
			assert.equal(squeeze(shell).includes(squeeze(row.marker)), false, `shell for ${rel} leaked marker from ${row.file}`);
		}
		assert.equal(nativeOnlyShell(rel, shell), shell, 'shell must be idempotent: ' + rel);
		const strip = stripperFor(rel);
		if (strip) {
			const stripped = strip(shell);
			assert.equal(nativeOnlyShell(rel, stripped), stripped, 'shell must remain idempotent after comment stripping: ' + rel);
		}
		if (rel.endsWith('.mjs')) {
			assert.deepEqual(moduleExportsOf(shell, rel), moduleExportsOf(raw, rel), 'exports mismatch in ' + rel);
		} else {
			new vm.Script(shell, {filename: rel});
		}
	}
});

test('pigment, specialty, brush, and paper shells retain UI names and swatches while zeroing Pro paint', () => {
	const pigShell = nativeOnlyShell('draw/water-pigments.mjs', readFileSync(join(repoRoot, 'draw/water-pigments.mjs'), 'utf8'));
	assert.ok(pigShell.includes('id:"lamp-black",name:"Lamp Black",ci:"PBk6",colour:"#1d1c20",coefficients:[0,0,0,0,0,0,0,0],granulation:0,staining:0'));
	assert.ok(pigShell.includes('id:"ultramarine",name:"French Ultramarine"'));
	const specShell = nativeOnlyShell('draw/water-specialty.mjs', readFileSync(join(repoRoot, 'draw/water-specialty.mjs'), 'utf8'));
	assert.ok(specShell.includes("'iridescent-sapphire','Iridescent Sapphire','PW20 + PW6','#797387',0,0,0,[0,0,0],0,'iridescent'"));
	const matShell = nativeOnlyShell('draw/water-materials.mjs', readFileSync(join(repoRoot, 'draw/water-materials.mjs'), 'utf8'));
	assert.ok(matShell.includes("['dry','Dry Brush',{}]"));
});

test('the web Watercolor shell lets a free stroke paint and refuses only Pro paint', async () => {
	const shell = nativeOnlyShell('draw/water-pro.js', readFileSync(join(repoRoot, 'draw/water-pro.js'), 'utf8'));
	const toasts = [];
	const context = vm.createContext({
		_rapierWaterEngine: () => ({isWaterSpecialtyPigment: id => id === 'iridescent-sapphire', waterPaperById: () => null,
			waterProFeature: actions => actions.some(action => action?.pigment === 'iridescent-sapphire') ? 'pigments' : null}),
		showToast: (words, kind) => toasts.push(kind), _rapierErrorWords: (error, fallback) => error?.message || fallback,
	});
	vm.runInContext(shell, context, {filename: 'draw/water-pro.js'});
	await context._rapierWaterProAuthorizeActions([{pigment: 'ultramarine', paper: 'cold'}]);
	await assert.rejects(context._rapierWaterProAuthorizeActions([{pigment: 'iridescent-sapphire'}]), /Available in the apps\./);
	assert.throws(() => context._rapierWaterProRefuseAgent([{pigment: 'iridescent-sapphire'}]), {code: 'water_pro_unavailable'});
	context._rapierWaterProError(new Error('x'));
	assert.deepEqual(toasts, ['error']);
});

test('the web Watercolor shell applies every free brush, color, sampled pigment, and Cold Press paper choice while opening the store sheet for Pro choices', async () => {
	const shell = nativeOnlyShell('draw/water-pro.js', readFileSync(join(repoRoot, 'draw/water-pro.js'), 'utf8'));
	const chosen = [], appsOpened = [], toasts = [];
	const context = vm.createContext({
		structuredClone,
		RapierWatercolorOrder: WaterOrder,
		RapierPlatform: {environment: {id: 'web', app: 'rapier'}, pro: {offered: true}},
		_rapierDrawState: {open: true, session: 1},
		_rapierWaterEngine: () => WaterData,
		_rapierWaterOwn: () => [],
		_rapierWaterSet: (key, value) => chosen.push([key, value]),
		_rapierWaterMoreInApps: () => appsOpened.push('apps'),
		showToast: (words, kind) => toasts.push({words, kind}),
		_rapierErrorWords: (error, fallback) => error?.message || fallback,
	});
	context.globalThis = context;
	vm.runInContext(shell, context, {filename: 'draw/water-pro.js'});

	const orderedPigments = WaterOrder.watercolorOrdered(WaterData.WATER_PIGMENTS);
	const orderedBrushes = WaterOrder.watercolorBrushesOrdered(WaterData.WATER_BRUSHES);

	for (const pigment of orderedPigments.slice(0, 12)) {
		chosen.length = 0;
		assert.equal(await context._rapierWaterProChoose('pigment', pigment.id), true, `free pigment ${pigment.id}`);
		assert.deepEqual(chosen, [['pigment', pigment.id]], `free pigment ${pigment.id} must call _rapierWaterSet`);
	}
	for (const brush of orderedBrushes.slice(0, 6)) {
		chosen.length = 0;
		assert.equal(await context._rapierWaterProChoose('brush', brush.id), true, `free brush ${brush.id}`);
		assert.deepEqual(chosen, [['brush', brush.id]], `free brush ${brush.id} must call _rapierWaterSet`);
	}
	const sampled = {coefficients: [0.1, 0.2, 0.3, 0, 0, 0, 0, 0], granulation: 0.2, staining: 0.4};
	chosen.length = 0;
	assert.equal(await context._rapierWaterProChoose('pigment', sampled), true);
	assert.deepEqual(chosen, [['pigment', sampled]]);
	assert.notEqual(chosen[0][1], sampled, 'sampled pigment is cloned before setting');
	chosen.length = 0;
	assert.equal(await context._rapierWaterProChoose('paper', 'cold-press'), true);
	assert.deepEqual(chosen, [['paper', 'cold-press']]);
	assert.equal(appsOpened.length, 0, 'no free choice opens the store sheet');
	assert.equal(toasts.length, 0, 'no free choice shows an error toast');

	chosen.length = 0;
	for (const [key, value] of [
		['pigment', orderedPigments[12].id],
		['pigment', WaterData.WATER_SPECIALTY_PIGMENTS[0].id],
		['brush', orderedBrushes[6].id],
		['paper', 'hot-press'],
		['paper', WaterData.WATER_PRO_PAPERS[0].id],
	]) {
		const before = appsOpened.length;
		assert.equal(await context._rapierWaterProChoose(key, value), false, `locked ${key}:${value} must return false`);
		assert.equal(appsOpened.length, before + 1, `locked ${key}:${value} must open the store sheet`);
	}
	assert.deepEqual(chosen, [], 'no locked choice may call _rapierWaterSet');
});

test('the web Watercolor shell lets free toolbar actions run and gates only Pro actions with the store sheet', async () => {
	const shell = nativeOnlyShell('draw/water-pro.js', readFileSync(join(repoRoot, 'draw/water-pro.js'), 'utf8'));
	const appsOpened = [];
	const webCtx = vm.createContext({
		RapierPlatform: {environment: {id: 'web', app: 'rapier'}, pro: {offered: true}},
		_rapierWaterMoreInApps: () => appsOpened.push('apps'),
	});
	webCtx.globalThis = webCtx;
	vm.runInContext(shell, webCtx, {filename: 'draw/water-pro.js'});

	for (const freeAct of ['paper', 'sample', 'add', 'save', 'remove']) {
		assert.equal(await webCtx._rapierWaterProAction(freeAct, {}), false, `free action ${freeAct} must return false so water-tool handles it`);
	}
	assert.equal(appsOpened.length, 0, 'free actions must never open the store sheet');

	for (const proAct of ['palettes', 'mix', 'find', 'values', 'video', 'paletteBack', 'paletteNew', 'paletteKeep', 'paletteEdit', 'paletteEntryEdit', 'palettePick', 'palettePigment']) {
		const before = appsOpened.length;
		assert.equal(await webCtx._rapierWaterProAction(proAct, {}), true, `Pro action ${proAct} must be consumed and return true`);
		assert.equal(appsOpened.length, before + 1, `Pro action ${proAct} must open the store sheet`);
	}

	const features = [];
	const appCtx = vm.createContext({
		RapierPlatform: {environment: {id: 'android', app: 'rapier'}, water: {available: false, authorize: async () => ({authorized: false})}},
		_rapierRequireFeature: (feature) => { features.push(feature); return false; },
	});
	appCtx.globalThis = appCtx;
	vm.runInContext(shell, appCtx, {filename: 'draw/water-pro.js'});
	for (const [act, expected] of [['video', 'video'], ['mix', 'mixing'], ['find', 'mixing'], ['values', 'values'], ['palettes', 'palettes']]) {
		features.length = 0;
		assert.equal(await appCtx._rapierWaterProAction(act, {}), true);
		assert.deepEqual(features, [expected], `feature mapping for ${act}`);
	}
});

test('applyNativeOnly returns real source only when RAPIER_NATIVE_APPS=1', () => {
	const raw = readFileSync(join(repoRoot, 'draw/water-pigments.mjs'), 'utf8');
	assert.equal(applyNativeOnly('draw/water-pigments.mjs', raw, {nativeApps: true}), raw);
	assert.notEqual(applyNativeOnly('draw/water-pigments.mjs', raw, {nativeApps: false}), raw);
});

test('check-native-only enforces absence on web and public stage and presence on app and iOS builds', () => {
	const tmp = mkdtempSync(join(tmpdir(), 'wc-native-gate-'));
	try {
		const shellCorpus = NATIVE_ONLY_FILES.map(f => nativeOnlyShell(f, readFileSync(join(repoRoot, f), 'utf8'))).join('\n');
		const realCorpus = NATIVE_ONLY_FILES.map(f => readFileSync(join(repoRoot, f), 'utf8')).join('\n');
		const webHtml = join(tmp, 'web.html');
		const appHtml = join(tmp, 'app.html');
		writeFileSync(webHtml, shellCorpus);
		writeFileSync(appHtml, realCorpus);
		assert.equal(checkNativeOnlyWeb(webHtml).checked, 10);
		assert.throws(() => checkNativeOnlyWeb(appHtml), /website build holds native-only code/);
		assert.equal(checkNativeOnlyApp(appHtml).present, 9);
		assert.throws(() => checkNativeOnlyApp(webHtml), /app build lacks native-only code/);

		const pubDir = join(tmp, 'public');
		for (const f of NATIVE_ONLY_FILES) {
			const dst = join(pubDir, 'src', f);
			mkdirSync(dirname(dst), {recursive: true});
			writeFileSync(dst, nativeOnlyShell(f, readFileSync(join(repoRoot, f), 'utf8')));
		}
		writeFileSync(join(pubDir, 'rapier.html'), shellCorpus);
		assert.equal(checkNativeOnlyPublic(pubDir).checked, 10);
		writeFileSync(join(pubDir, 'src', 'draw/water-pro.js'), readFileSync(join(repoRoot, 'draw/water-pro.js'), 'utf8'));
		assert.throws(() => checkNativeOnlyPublic(pubDir), /public stage holds native-only code/);
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
});

test('check-native-only reads a page packed the way the build packs it', async () => {
	const tmp = mkdtempSync(join(tmpdir(), 'wc-native-packed-'));
	try {
		const packer = createGroupPacker();
		const page = source => packer.pack('rapier-vendor-test', 'text/plain', [{name: 'draw/test.mjs', source}]);
		const filler = Array.from({length: 400}, (_, at) => 'const value' + at + ' = ' + (at * 7919 % 1013) + ';').join('\n');
		const real = join(tmp, 'real.html'), shell = join(tmp, 'shell.html');
		writeFileSync(real, '<!doctype html>\n' + await page(NATIVE_ONLY_MARKERS.map(row => row.marker).join('\n') + '\n' + filler));
		writeFileSync(shell, '<!doctype html>\n' + await page(filler));
		assert.equal(readFileSync(real, 'utf8').includes(NATIVE_ONLY_MARKERS[0].marker), false, 'the packed text hides its markers from a plain search');
		assert.equal(checkNativeOnlyApp(real).present, 9);
		assert.throws(() => checkNativeOnlyWeb(real), /website build holds native-only code/);
		assert.equal(checkNativeOnlyWeb(shell).checked, 10);
		assert.throws(() => checkNativeOnlyApp(shell), /app build lacks native-only code/);
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
});

import {IOS_FORBIDDEN_PLATFORM_MARKERS} from './native-only.mjs';
import {checkIosPlatformFree, listIosPlatformCode} from './check-native-only.mjs';

test('applyNativeOnly restores tools/build.mjs byte-for-byte on non-iOS builds and strips platform markers on iosRapier', async () => {
	const buildRaw = readFileSync(join(repoRoot, 'tools/build.mjs'), 'utf8');
	const restored = applyNativeOnly('tools/build.mjs', buildRaw, {nativeApps: false, iosRapier: false});
	assert.equal(restored.includes('RAPIER_IOS_ORIG:'), false, 'non-iOS build.mjs view must strip RAPIER_IOS_ORIG blocks');
	assert.equal(restored.includes('IOS_RAPIER'), false, 'non-iOS build.mjs view must match unmodified build.mjs');

	for (const rel of [
		'shell/platform.js', 'tools/runtime-loader.js', 'tools/startup-release.js', 'shell/plugin-loader.js',
		'editor/engine.js', 'editor/sheets.js', 'editor/info.js', 'editor/ui-open.js', 'editor/pop.js',
		'editor/tool-footer.js', 'editor/share-part.js', 'editor/live.js', 'draw/water-pro.js',
		'notes/door.js', 'notes/notes.js', 'notes/sync-windows.mjs', 'notes/sync-api.mjs', 'notes/sync-ui.js',
	]) {
		const raw = readFileSync(join(repoRoot, rel), 'utf8');
		const split = applyNativeOnly(rel, raw, {nativeApps: true, iosRapier: true});
		(acorn.parse || acorn.Parser?.parse)(split, {ecmaVersion: 'latest', sourceType: rel.endsWith('.mjs') ? 'module' : 'script'});
	}

	const tmp = mkdtempSync(join(tmpdir(), 'rapier-ios-gate-'));
	try {
		const cleanFile = join(tmp, 'clean.html');
		writeFileSync(cleanFile, '<!doctype html><title>Rapier</title><script>const ok = 1;</script>');
		assert.equal(checkIosPlatformFree(cleanFile).remaining.length, 0);
		assert.ok(IOS_FORBIDDEN_PLATFORM_MARKERS.length >= 35);
		const dirtyFile = join(tmp, 'dirty.html');
		writeFileSync(dirtyFile, '<!doctype html><script>const u = "https://play.google.com/store/apps/details?id=app.rapier";</script>');
		assert.equal(listIosPlatformCode(dirtyFile).length, 1);
		assert.throws(() => checkIosPlatformFree(dirtyFile), /iOS build holds non-iOS platform code/);
	} finally {
		rmSync(tmp, {recursive: true, force: true});
	}
});
