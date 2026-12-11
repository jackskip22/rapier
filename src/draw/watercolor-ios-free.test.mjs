// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {WATER_PIGMENTS, WATER_BRUSHES, WATER_SPECIALTY_PIGMENTS} from './water-data.mjs';
import * as Order from './watercolor-order.mjs';
import {familyProduct} from '../family/products.mjs';
import * as ControlsRegistry from '../agent/controls.mjs';
import {carriedSource} from '../tools/carried-palette.mjs';

const waterProSrc = readFileSync(new URL('./water-pro.js', import.meta.url), 'utf8');
const controlsJsSrc = readFileSync(new URL('./controls.js', import.meta.url), 'utf8');
const drawJsSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

function extractFn(source, name) {
	const at = source.indexOf('function ' + name + '(');
	assert.ok(at >= 0, 'expected function ' + name);
	let depth = 0;
	let i = source.indexOf('{', at);
	for (; i < source.length; i++) {
		if (source[i] === '{') depth++;
		else if (source[i] === '}' && --depth === 0) break;
	}
	return source.slice(at, i + 1);
}

const watercolorFreeFnSrc = extractFn(drawJsSrc, '_rapierWatercolorFree');

function runWaterProHost({id, app, demo = false, waterAvailable = false, waterOffered = true, chrome = 'web'} = {}) {
	const toasts = [];
	const selected = {pigment: 'ultramarine', brush: 'water/round', paper: 'cold-press'};
	const ctx = vm.createContext({
		structuredClone,
		RapierWatercolorOrder: Order,
		RapierWatercolorControls: ControlsRegistry,
		RapierPlatform: {
			environment: {id, app, native: id !== 'web', store: demo, chrome},
			water: waterOffered
				? {available: waterAvailable, authorize: async () => ({authorized: waterAvailable})}
				: {available: false, authorize: null},
		},
		_rapierDrawState: {open: true, session: 1, finishing: false, waterSettings: selected, waterBrushes: [], undoStack: [], redoStack: []},
		_rapierWaterEngine: () => ({
			WATER_PIGMENTS,
			WATER_SPECIALTY_PIGMENTS,
			WATER_BRUSHES,
			WATER_PAPERS: [{id: 'cold-press', name: 'Cold press'}],
			WATER_PRO_PAPERS: [],
			WATER_STRENGTHS: [{id: 'cream', name: 'Cream', load: 0.5, water: 0.6}],
			WATER_TOOLS: [{id: 'brush', name: 'Brush'}],
			WATER_CONTROLS: {
				size: {min: 0, max: 100, default: 50},
				water: {min: 0, max: 1, default: 0.6},
				load: {min: 0, max: 1, default: 0.5},
				flow: {min: 0, max: 1, default: 0.45},
				bleed: {min: 0, max: 1, default: 0.5},
				edge: {min: 0, max: 1, default: 0.5},
				granulation: {min: 0, max: 1, default: 0.45},
				dry: {min: 0, max: 1, default: 0.4},
				angle: {min: 0, max: 179, default: 45},
				firm: {default: true},
				follow: {default: false},
			},
			isWaterSpecialtyPigment: pid => WATER_SPECIALTY_PIGMENTS.some(r => r.id === pid),
			waterPaperById: () => null,
			waterPigmentById: pid => WATER_PIGMENTS.find(r => r.id === pid) || WATER_SPECIALTY_PIGMENTS.find(r => r.id === pid) || null,
			waterBrushById: bid => WATER_BRUSHES.find(r => r.id === bid) || null,
			waterPigmentColour: pid => (WATER_PIGMENTS.find(r => r.id === pid) || WATER_SPECIALTY_PIGMENTS.find(r => r.id === pid))?.colour || '#1f4e8c',
			waterStrengthOf: () => ({id: 'cream', name: 'Cream'}),
			waterHandUi: v => v,
		}),
		_rapierWaterState: () => selected,
		_rapierWaterOwn: () => [],
		_rapierWaterSet: (key, val) => { selected[key] = val; },
		_rapierWatercolorApp: () => app === 'watercolor',
		_rapierWatercolorDemo: () => demo,
		_rapierDrawEscapeAttr: s => String(s),
		_rapierRequireFeature: () => false,
		showToast: (msg, kind) => toasts.push({msg, kind}),
		RAPIER_DRAW_ICONS: new Proxy({}, {get: (_, k) => `<svg data-icon="${String(k)}"></svg>`}),
		addEventListener: () => {},
		setTimeout,
		clearTimeout,
	});
	ctx.globalThis = ctx;
	ctx.window = ctx;
	vm.runInContext(watercolorFreeFnSrc + '\n' + waterProSrc + '\n' + controlsJsSrc, ctx);
	return {ctx, toasts, selected};
}

test('Watercolor for iOS carries 12 colors and 6 brushes, website keeps 12 and 6, and Store apps stay 5 and 5 in the single source and product table', () => {
	assert.equal(Order.WATERCOLOR_FREE.ios, Order.WATERCOLOR_CARRIED.ios);
	assert.deepEqual(Order.WATERCOLOR_FREE.ios, {colors: 12, brushes: 6});
	assert.deepEqual(Order.WATERCOLOR_FREE.web, {colors: 12, brushes: 6});
	assert.deepEqual(Order.WATERCOLOR_FREE.rapier, {colors: 5, brushes: 5});
	assert.deepEqual(Order.WATERCOLOR_FREE.watercolor, {colors: 5, brushes: 5});
	assert.deepEqual(
		[...Order.watercolorFreeColors(WATER_PIGMENTS, 'ios')],
		[...Order.watercolorCarriedColors(WATER_PIGMENTS, 'ios')],
	);
	assert.deepEqual(
		[...Order.watercolorFreeBrushes(WATER_BRUSHES, 'ios')],
		[...Order.watercolorCarriedBrushes(WATER_BRUSHES, 'ios')],
	);

	assert.equal(familyProduct('ios-watercolor').free.watercolor, Order.WATERCOLOR_FREE.ios);
	assert.equal(familyProduct('web-rapier').free.watercolor, Order.WATERCOLOR_FREE.web);
	assert.equal(familyProduct('web-watercolor').free.watercolor, Order.WATERCOLOR_FREE.web);
	assert.equal(familyProduct('android-rapier').free.watercolor, Order.WATERCOLOR_FREE.rapier);
	assert.equal(familyProduct('android-watercolor').free.watercolor, Order.WATERCOLOR_FREE.watercolor);
	assert.equal(familyProduct('windows-watercolor').free.watercolor, Order.WATERCOLOR_FREE.watercolor);
	assert.equal(familyProduct('meta-watercolor').free.watercolor, Order.WATERCOLOR_FREE.watercolor);
});

test('iOS Watercolor shows all 18 colors, 6 specialty pigments, and 14 brushes: 12 and 6 paint, the rest stay locked and say only Rapier exclusive', async () => {
	const orderedPigments = Order.watercolorOrdered(WATER_PIGMENTS);
	const orderedBrushes = Order.watercolorBrushesOrdered(WATER_BRUSHES);
	const carriedColors = Order.watercolorCarriedColors(WATER_PIGMENTS, 'ios');
	const carriedBrushes = Order.watercolorCarriedBrushes(WATER_BRUSHES, 'ios');

	for (const {demo, waterOffered} of [{demo: false, waterOffered: false}, {demo: false, waterOffered: true}, {demo: true, waterOffered: true}]) {
		const {ctx, toasts, selected} = runWaterProHost({id: 'ios', app: 'watercolor', demo, waterAvailable: false, waterOffered});

		for (const p of orderedPigments) {
			const shouldCarry = carriedColors.has(p.id);
			assert.equal(ctx._rapierWaterChoiceLocked('pigment', p.id), !shouldCarry, `demo=${demo} offered=${waterOffered} pigment ${p.id}`);
			toasts.length = 0;
			const ok = await ctx._rapierWaterProChoose('pigment', p.id);
			assert.equal(ok, shouldCarry, `choose pigment ${p.id}`);
			if (shouldCarry) {
				assert.equal(selected.pigment, p.id);
				assert.equal(toasts.length, 0);
			} else {
				assert.deepEqual(toasts.map(t => t.msg), ['Rapier exclusive']);
			}
		}

		const proHtml = ctx._rapierWaterProPigmentsHTML();
		for (const sp of WATER_SPECIALTY_PIGMENTS) {
			assert.match(proHtml, new RegExp(`rapier-draw-swatch--locked" data-water-pigment="${sp.id}"`), `specialty ${sp.id} listed greyed`);
			assert.equal(ctx._rapierWaterChoiceLocked('pigment', sp.id), true, `specialty ${sp.id} locked`);
			toasts.length = 0;
			assert.equal(await ctx._rapierWaterProChoose('pigment', sp.id), false);
			assert.deepEqual(toasts.map(t => t.msg), ['Rapier exclusive']);
		}

		for (const b of orderedBrushes) {
			const shouldCarry = carriedBrushes.has(b.id);
			assert.equal(ctx._rapierWaterChoiceLocked('brush', b.id), !shouldCarry, `demo=${demo} offered=${waterOffered} brush ${b.id}`);
			toasts.length = 0;
			const ok = await ctx._rapierWaterProChoose('brush', b.id);
			assert.equal(ok, shouldCarry, `choose brush ${b.id}`);
			if (shouldCarry) {
				assert.equal(selected.brush, b.id);
				assert.equal(toasts.length, 0);
			} else {
				assert.deepEqual(toasts.map(t => t.msg), ['Rapier exclusive']);
			}
		}

		const desc = ctx.RapierControls.describe();
		assert.deepEqual(desc.freeCounts, {colors: 12, brushes: 6});
		const stdPigments = desc.options.pigments.filter(p => !p.specialty);
		const specPigments = desc.options.pigments.filter(p => p.specialty);
		assert.equal(stdPigments.length, 18);
		assert.equal(specPigments.length, WATER_SPECIALTY_PIGMENTS.length);
		assert.equal(desc.options.pigments.filter(p => p.free).length, 12);
		assert.equal(desc.options.pigments.filter(p => !p.locked).length, 12);
		assert.equal(stdPigments.filter(p => p.locked).length, 6);
		assert.equal(specPigments.every(p => p.locked && !p.free), true);
		assert.equal(desc.options.brushes.length, 14);
		assert.equal(desc.options.brushes.filter(b => b.free).length, 6);
		assert.equal(desc.options.brushes.filter(b => !b.locked).length, 6);
		assert.equal(desc.options.brushes.filter(b => b.locked).length, 8);

		const twelfthColor = orderedPigments[11].id;
		const thirteenthColor = orderedPigments[12].id;
		const sixthBrush = orderedBrushes[5].id;
		const seventhBrush = orderedBrushes[6].id;
		assert.equal((await ctx.RapierControls.invoke('pigment', twelfthColor)).ok, true);
		assert.equal((await ctx.RapierControls.invoke('pigment', thirteenthColor)).reason, 'locked');
		assert.equal((await ctx.RapierControls.invoke('pigment', WATER_SPECIALTY_PIGMENTS[0].id)).reason, 'locked');
		assert.equal((await ctx.RapierControls.invoke('brush', sixthBrush)).ok, true);
		assert.equal((await ctx.RapierControls.invoke('brush', seventhBrush)).reason, 'locked');
	}
});

test('iOS carried build keeps names and swatches for locked colors, specialty pigments, and brushes but strips all their paint data', () => {
	const carriedColors = Order.watercolorCarriedColors(WATER_PIGMENTS, 'ios');
	const carriedBrushes = Order.watercolorCarriedBrushes(WATER_BRUSHES, 'ios');

	const rawPigments = readFileSync(new URL('./water-pigments.mjs', import.meta.url), 'utf8');
	const iosPigments = carriedSource('draw/water-pigments.mjs', rawPigments, 'ios');
	const pigCtx = vm.createContext({});
	vm.runInContext(iosPigments.replace('export const ', 'const ') + '\nthis.DATA = WATER_PIGMENT_DATA;', pigCtx);
	assert.equal(pigCtx.DATA.length, WATER_PIGMENTS.length, 'all 18 pigment rows stay listed for swatches');
	for (const row of pigCtx.DATA) {
		const orig = WATER_PIGMENTS.find(p => p.id === row.id);
		assert.equal(row.name, orig.name);
		assert.equal(row.colour, orig.colour);
		if (carriedColors.has(row.id)) {
			assert.deepEqual(Array.from(row.coefficients), orig.coefficients, `carried pigment ${row.id} keeps exact coefficients`);
			assert.equal(row.granulation, orig.granulation);
			assert.equal(row.staining, orig.staining);
		} else {
			assert.deepEqual(Array.from(row.coefficients), [0, 0, 0, 0, 0, 0, 0, 0], `locked pigment ${row.id} carries no absorbance or opacity`);
			assert.equal(row.granulation, 0, `locked pigment ${row.id} carries no granulation`);
			assert.equal(row.staining, 0, `locked pigment ${row.id} carries no staining`);
		}
	}

	const rawSpecialty = readFileSync(new URL('./water-specialty.mjs', import.meta.url), 'utf8');
	const iosSpecialty = carriedSource('draw/water-specialty.mjs', rawSpecialty, 'ios');
	for (const sp of WATER_SPECIALTY_PIGMENTS) {
		assert.ok(iosSpecialty.includes(`'${sp.id}'`), `specialty ${sp.id} name/id kept`);
		assert.ok(iosSpecialty.includes(`'${sp.colour}'`), `specialty ${sp.id} swatch kept`);
		const line = iosSpecialty.split('\n').find(l => l.includes(`'${sp.id}'`));
		assert.match(line, /,0,0,0,\[0,0,0\],0,'[a-z]+'\]/, `specialty ${sp.id} strips mineral paint data`);
	}

	for (const file of ['water-materials.mjs', 'water-materials-k.mjs']) {
		const rawMat = readFileSync(new URL('./' + file, import.meta.url), 'utf8');
		const iosMat = carriedSource('draw/' + file, rawMat, 'ios');
		const rawLines = rawMat.split('\n');
		const iosLines = iosMat.split('\n');
		for (const brush of WATER_BRUSHES) {
			const shortId = brush.id.replace(/^water\//, '');
			const origLine = rawLines.find(l => l.startsWith(` ['${shortId}','`));
			const iosLine = iosLines.find(l => l.startsWith(` ['${shortId}','`));
			assert.ok(iosLine, `${file} keeps thin shell row for ${brush.id}`);
			if (carriedBrushes.has(brush.id)) {
				assert.equal(iosLine, origLine, `${file} keeps exact brush profile for carried ${brush.id}`);
			} else {
				assert.match(iosLine, new RegExp(`^ \\['${shortId}','[^']*',\\{\\}\\],?$`), `${file} strips brush profile for locked ${brush.id}`);
			}
		}
	}
});

test('website keeps 12 colors and 6 brushes while Rapier and non-iOS Watercolor apps keep 5 and 5 unchanged', () => {
	const orderedPigments = Order.watercolorOrdered(WATER_PIGMENTS);
	const orderedBrushes = Order.watercolorBrushesOrdered(WATER_BRUSHES);

	const web = runWaterProHost({id: 'web', app: 'rapier', demo: false, waterAvailable: false, waterOffered: true});
	assert.equal(orderedPigments.filter(p => !web.ctx._rapierWaterChoiceLocked('pigment', p.id)).length, 12);
	assert.equal(orderedBrushes.filter(b => !web.ctx._rapierWaterChoiceLocked('brush', b.id)).length, 6);

	const androidRapier = runWaterProHost({id: 'android', app: 'rapier', demo: false, waterAvailable: false, waterOffered: true});
	assert.equal(orderedPigments.filter(p => !androidRapier.ctx._rapierWaterChoiceLocked('pigment', p.id)).length, 5);
	assert.equal(orderedBrushes.filter(b => !androidRapier.ctx._rapierWaterChoiceLocked('brush', b.id)).length, 5);

	const windowsWc = runWaterProHost({id: 'windows', app: 'watercolor', demo: true, waterAvailable: false, waterOffered: false});
	const winDesc = windowsWc.ctx.RapierControls.describe();
	assert.deepEqual(winDesc.freeCounts, {colors: 5, brushes: 5});
	assert.equal(winDesc.options.pigments.filter(p => p.free && !p.locked).length, 5);
	assert.equal(winDesc.options.brushes.filter(b => b.free && !b.locked).length, 5);

	const androidWc = runWaterProHost({id: 'android', app: 'watercolor', demo: true, waterAvailable: false, waterOffered: false});
	const andDesc = androidWc.ctx.RapierControls.describe();
	assert.deepEqual(andDesc.freeCounts, {colors: 5, brushes: 5});
	assert.equal(andDesc.options.pigments.filter(p => p.free && !p.locked).length, 5);
	assert.equal(andDesc.options.brushes.filter(b => b.free && !b.locked).length, 5);

	const defaultReg = ControlsRegistry.buildWatercolorControls();
	assert.deepEqual(defaultReg.freeCounts, {colors: 5, brushes: 5});
	const iosReg = ControlsRegistry.buildWatercolorControls({freeTier: 'ios'});
	assert.deepEqual(iosReg.freeCounts, {colors: 12, brushes: 6});
	assert.equal(iosReg.options.pigments.filter(p => p.free).length, 12);
	assert.equal(iosReg.options.brushes.filter(b => b.free).length, 6);
});
