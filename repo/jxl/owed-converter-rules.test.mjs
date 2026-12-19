// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createTestDom} from '../windows/converter/test-dom.mjs';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);
const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');
const importRepo = rel => import(pathToFileURL(join(repoRoot, rel)).href + '?t=' + Date.now() + Math.random());

async function bootConverterView({desktopPointer = true, androidBrowser = false, alone = false, jxlVersion = '9.0.0'} = {}) {
	const choices = await importRepo('jxl/choices.mjs');
	const largePhotoMod = await importRepo('jxl/large-photo.mjs');
	const convertMod = await importRepo('jxl/convert.mjs');
	const makerMod = await importRepo('jxl/maker.mjs');

	const env = createTestDom({url: 'https://rapier.website/jxl'});
	const {window, document} = env;
	const origCreateElement = document.createElement.bind(document);
	document.createElement = tag => {
		const el = origCreateElement(tag);
		if (String(tag).toLowerCase() === 'canvas') {
			el.getContext = kind => kind === '2d' ? ({
				setTransform() {}, resetTransform() {}, clearRect() {}, save() {}, restore() {}, stroke() {}, fill() {}, moveTo() {}, lineTo() {}, closePath() {}, strokeRect() {}, arc() {}, translate() {}, rotate() {}, scale() {}, drawImage() {}, fillRect() {},
				beginPath() {}, rect() {}, clip() {},
				getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4)}),
			}) : null;
			el.toBlob = cb => cb(new Blob([new Uint8Array([137, 80, 78, 71])], {type: 'image/png'}));
		}
		return el;
	};
	for (const id of ['toast-root', 'sr-live']) {
		const d = document.createElement('div');
		d.id = id;
		document.body.append(d);
	}
	const mediaListeners = new Set();
	let canHoverFine = desktopPointer;
	window.matchMedia = query => ({
		get matches() { return query.includes('hover: hover') ? canHoverFine : false; },
		addEventListener: (_t, fn) => mediaListeners.add(fn),
		removeEventListener: (_t, fn) => mediaListeners.delete(fn),
	});
	window.setPointerMode = next => {
		canHoverFine = next;
		for (const fn of mediaListeners) fn({matches: next});
	};
	window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
	window.ResizeObserver = class { observe() {} disconnect() {} };
	window.showToast = () => {};
	window.featherIcon = name => {
		const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		s.setAttribute('data-feather', name);
		return s;
	};
	window._rapierSwitchSlide = () => {};
	window._rapierProgressOpen = () => ({set() {}, now() {}, end() {}});
	window._rapierJxlEncoderPresent = () => true;
	window._rapierConverterAlone = () => alone;
	window._rapierAndroidBrowser = () => androidBrowser;
	window._rapierPartAvailable = () => true;
	window._rapierPartReady = async () => true;
	window._rapierToolAlso = () => document.createElement('div');
	window._rapierToolFooter = () => document.createElement('div');
	window._rapierInfoSheetShow = () => document.createElement('ul');
	window._rapierJxlDoor = {born: false};
	window.RapierParts = {status: () => ({status: 'ready'}), check: async () => {}, need: async () => {}};
	window.RapierLargePhoto = largePhotoMod;
	window.RapierJxlMaker = makerMod;
	window.RapierEmbeddedImages = {
		codec: async () => new Uint8Array([0xff, 0x0a]),
		whenJxlDisplayKnown: async () => false,
	};
	window.RapierJxlConvert = {
		...choices,
		...convertMod,
		pickWords: () => window.matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Choose/drop files' : 'Choose files',
		pickLabel: span => {
			span.textContent = window.RapierJxlConvert.pickWords();
			window.matchMedia('(hover: hover) and (pointer: fine)').addEventListener('change', () => {
				if (span.isConnected) span.textContent = window.RapierJxlConvert.pickWords();
			});
			return span;
		},
		createPicture: () => ({source: async () => {}, finish: async () => {}, stop() {}, close() {}}),
		convert: async file => ({
			blob: new Blob([new Uint8Array([0xff, 0x0a, 1, 2])], {type: 'image/jxl'}),
			crc: 0,
			size: 4,
			before: file.size || 10,
			exact: false,
			mode: 'high',
			ext: '.jxl',
			width: 64,
			height: 64,
		}),
	};

	env.run(readRepo('jxl/large-photo.js'), 'large-photo.js');
	env.run(readRepo('jxl/crop.js'), 'crop.js');
	env.run(readRepo('jxl/maker.js'), 'maker.js');
	let viewSrc = readRepo('jxl/view.js');
	if (jxlVersion) viewSrc = viewSrc.replace("'RAPIER_JXL_VERSION'", JSON.stringify(JSON.stringify(jxlVersion)));
	env.run(viewSrc, 'view.js');
	window._rapierJxlPart.open();
	await new Promise(r => setTimeout(r, 15));
	return env;
}

test('editable output filename, three thumbnail icons (crop, pencil, X), and wordless crop popup with straighten ruler', async () => {
	const env = await bootConverterView();
	try {
		env.window.Image = class { constructor() { this.naturalWidth = 400; this.naturalHeight = 300; } set src(_v) { queueMicrotask(() => this.onload?.()); } };
		env.window.URL.createObjectURL = () => 'blob:jxl-thumb';
		env.window.URL.revokeObjectURL = () => {};
		const sample = new env.window.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2])], 'meadow.png', {type: 'image/png'});
		env.window._rapierJxlPart.add([sample]);
		await new Promise(r => setTimeout(r, 25));

		const row = env.document.querySelector('.rapier-jxl-view__row');
		assert.ok(row, 'queued file renders a row');
		const bar = row.querySelector('.rapier-jxl-view__thumb-bar');
		assert.equal(bar.children.length, 3);
		const cropBtn = bar.children[0].querySelector('.rapier-jxl-view__crop');
		const editBtn = bar.children[1];
		const removeBtn = bar.children[2];
		assert.ok(cropBtn && !cropBtn.hidden, 'top-left icon is crop');
		assert.ok(editBtn.classList.contains('rapier-jxl-view__edit'), 'top-middle icon is pencil edit');
		assert.ok(removeBtn.classList.contains('navigator-close'), 'top-right icon is X remove');

		editBtn.click();
		const dlg = env.document.querySelector('dialog.link-dialog__overlay');
		const input = dlg.querySelector('#rapier-jxl-row-name-input');
		assert.equal(input.value, 'meadow.jxl');
		input.value = 'wildflowers';
		[...dlg.querySelectorAll('button')].find(b => b.textContent === 'Save').click();
		assert.equal(row.querySelector('.rapier-jxl-view__row-name').textContent, 'wildflowers.jxl');

		const cropOpen = env.window._rapierJxlCropPart.open(sample, null, env.document.body);
		await new Promise(r => setTimeout(r, 15));
		const modal = env.document.querySelector('.rapier-jxl-crop');
		assert.ok(modal);
		assert.equal(modal.querySelectorAll('.rapier-jxl-crop__corner').length, 4);
		const ruler = modal.querySelector('.rapier-jxl-crop__ruler[role="slider"]');
		assert.ok(ruler);
		assert.equal(ruler.getAttribute('aria-valuemin'), '-45');
		assert.equal(ruler.getAttribute('aria-valuemax'), '45');
		assert.equal(ruler.querySelector('.rapier-jxl-crop__angle')?.textContent, '0');
		const barBtns = [...modal.querySelectorAll('.rapier-jxl-crop__bar > button')];
		assert.equal(barBtns.length, 2);
		assert.equal(barBtns[0].getAttribute('aria-label'), 'Cancel');
		assert.equal(barBtns[1].getAttribute('aria-label'), 'Apply');
		assert.equal(modal.textContent.trim(), '0');
		assert.equal(modal.querySelectorAll('button').length, 2);
		barBtns[0].click();
		await cropOpen;

		removeBtn.click();
		assert.equal(env.document.querySelectorAll('.rapier-jxl-view__row').length, 0);
	} finally {
		env.close();
	}
});

test('Quality rises High (90), Very high (95), Lossless (100) with High default, collapsed Advanced under Quality and Effort, and agent slow effort warnings', async () => {
	const choices = await importRepo('jxl/choices.mjs');
	const catalog = await importRepo('agent/catalog.mjs');
	assert.deepEqual(Object.entries(choices.QUALITY), [['high', 90], ['veryhigh', 95], ['lossless', 100]]);
	assert.equal(choices.qualityOf(), 90);
	assert.equal(choices.STILL_EFFORT.long, 9);
	assert.equal(choices.STILL_EFFORT.slow, 10);

	const convertTool = catalog.TOOLS.find(t => t.name === 'convert');
	assert.ok(convertTool);
	assert.equal(convertTool.inputSchema.properties.effort.maximum, 10);
	assert.match(convertTool.inputSchema.properties.effort.description, /9-10 slow/);
	assert.deepEqual(convertTool.inputSchema.properties.max_bytes.enum, [...choices.ADVANCED.limits]);
	assert.deepEqual(convertTool.inputSchema.properties.longer_side.enum, choices.ADVANCED.sides.filter(Boolean));
	assert.equal(convertTool.inputSchema.properties.remove_location.type, 'boolean');

	const env = await bootConverterView();
	try {
		const group = env.document.querySelector('#rapier-jxl-panel-still [role="radiogroup"][aria-label="Quality"]');
		const radios = [...group.querySelectorAll('button[role="radio"]')];
		assert.deepEqual(radios.map(b => b.textContent), ['High', 'Very high', 'Lossless']);
		assert.deepEqual(radios.map(b => b.dataset.mode), ['high', 'veryhigh', 'lossless']);
		assert.equal(radios[0].getAttribute('aria-checked'), 'true');
		assert.equal(radios[2].getAttribute('aria-checked'), 'false');

		const mainSliders = [...env.document.querySelectorAll('#rapier-jxl-panel-still input[type="range"]')]
			.filter(el => !el.closest('#rapier-jxl-advanced'));
		assert.equal(mainSliders.length, 1, 'only Effort is a slider on the main converter panel');
		assert.doesNotMatch(mainSliders[0].getAttribute('aria-label') || '', /quality/i);

		const fold = [...env.document.querySelector('#rapier-jxl-panel-still .rapier-jxl-view__fold').children];
		const qIdx = fold.findIndex(el => el.textContent.startsWith('Quality:'));
		const eIdx = fold.findIndex(el => el.textContent.startsWith('Effort:'));
		const advIdx = fold.findIndex(el => el.classList.contains('rapier-jxl-view__advanced'));
		assert.ok(qIdx >= 0 && eIdx > qIdx && advIdx > eIdx);
		assert.equal(fold[advIdx].querySelector('.rapier-jxl-view__advanced-title').getAttribute('aria-expanded'), 'false');
		assert.equal(fold[advIdx].querySelector('#rapier-jxl-advanced').dataset.open, 'false');
	} finally {
		env.close();
	}
});

test('High is lossy for JPEGs while Lossless carries exact JPEG bytes, .jxl converts back invisibly, and web/Rapier parity holds', async () => {
	const convertMod = await importRepo('jxl/convert.mjs');
	const convertSrc = readRepo('jxl/convert.mjs');
	const dngSrc = readRepo('jxl/dng.mjs');
	const metaSrc = readRepo('jxl/meta.mjs');
	const pngSrc = readRepo('jxl/png.mjs');
	assert.match(convertSrc, /toJxlDng/);
	assert.match(convertSrc, /isHeic/);
	assert.match(convertSrc, /embeddedProfile/);
	assert.match(convertSrc, /mtime\s*>\s*0\s*\?\s*dosDateTime\(mtime\)/);
	assert.match(dngSrc, /52546|JPEG XL/i);
	assert.match(metaSrc, /Exif|XMP/i);
	assert.match(pngSrc, /16/);

	const origAssets = globalThis.RapierImageAssets;
	const origEmbed = globalThis.RapierEmbeddedImages;
	const origBitmap = globalThis.createImageBitmap;
	const origDoc = globalThis.document;
	try {
		const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, ...new Array(180).fill(0x44), 0xff, 0xd9]);
		const carriedJxl = new Uint8Array([0xff, 0x0a, ...new Array(110).fill(0x33)]);
		const lossyJxl = new Uint8Array([0xff, 0x0a, ...new Array(55).fill(0x22)]);
		globalThis.RapierImageAssets = {
			imageDimensions: () => ({width: 16, height: 16}),
			inspectJPEGXL: bytes => ({width: 16, height: 16, alpha: false, reconstruction: bytes[2] === 0x33}),
		};
		globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => false};
		globalThis.createImageBitmap = async () => ({width: 16, height: 16, close() {}});
		const env = createTestDom();
		globalThis.document = env.document;
		const origCreate = env.document.createElement.bind(env.document);
		env.document.createElement = tag => {
			const el = origCreate(tag);
			if (String(tag).toLowerCase() === 'canvas') {
				el.getContext = kind => kind === '2d' ? ({
					drawImage() {},
					getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4).fill(120)}),
				}) : null;
			}
			return el;
		};

		const calls = [];
		const codec = async (op, _in, opts) => {
			calls.push({op, opts});
			if (op === 'recompress') return carriedJxl;
			if (op === 'restore') return fakeJpeg;
			if (op === 'encode') return lossyJxl;
			if (op === 'decode') return {width: 2, height: 2, data: new Uint8Array(16).fill(180)};
			throw new Error('unexpected ' + op);
		};

		const jpg = new File([fakeJpeg], 'shot.jpg', {type: 'image/jpeg'});
		const highRes = await convertMod.convert(jpg, {mode: 'high', codec});
		assert.equal(highRes.exact, false);
		assert.equal(highRes.mode, 'high');
		assert.ok(calls.some(c => c.op === 'encode' && c.opts?.fidelity?.quality === 90));

		calls.length = 0;
		const losslessRes = await convertMod.convert(jpg, {mode: 'lossless', codec});
		assert.equal(losslessRes.exact, true);
		assert.equal(losslessRes.mode, 'lossless');
		assert.equal(calls.some(c => c.op === 'encode'), false);

		const backJpg = await convertMod.convert(new File([carriedJxl], 'shot.jxl', {type: 'image/jxl'}), {codec});
		assert.equal(backJpg.back, 'jpeg');
		assert.equal(backJpg.ext, '.jpg');

		const backPng = await convertMod.convert(new File([lossyJxl], 'art.jxl', {type: 'image/jxl'}), {codec});
		assert.equal(backPng.back, 'png');
		assert.equal(backPng.ext, '.png');
		env.close();
	} finally {
		globalThis.RapierImageAssets = origAssets;
		globalThis.RapierEmbeddedImages = origEmbed;
		globalThis.createImageBitmap = origBitmap;
		globalThis.document = origDoc;
	}
});

test('large-photo downsize popup, mobile vs desktop drop label, minimal /jxl copy with version and no preview, shared shrinker.video trim, and XR tab', async () => {
	const lp = await importRepo('jxl/large-photo.mjs');
	assert.equal(lp.LARGE_PIXELS, 5_000_000);
	assert.equal(lp.RECOMMENDED_SIDE, 2048);
	assert.equal(lp.isLargePhoto(3000, 2000), true);
	assert.equal(lp.recommendedSize(3000, 2000).width, 2048);

	const env = await bootConverterView({desktopPointer: true, jxlVersion: '9.4.2'});
	try {
		const pick = env.document.querySelector('#rapier-jxl-panel-still .rapier-jxl-view__pick span');
		assert.equal(pick.textContent, 'Choose/drop files');
		env.window.setPointerMode(false);
		assert.equal(pick.textContent, 'Choose files');

		const largeSrc = readRepo('jxl/large-photo.js');
		assert.match(largeSrc, /Downsize large images/);
		assert.match(largeSrc, /50 seconds|take a while/i);

		const text = env.document.body.textContent;
		assert.match(text, /Runs locally on your device/);
		assert.match(text, /9\.4\.2/);
		assert.match(text, /EmDash JPEG XL Image Optimizer plugin/);
		assert.equal(env.document.querySelector('.rapier-jxl-live-preview'), null);

		const tabs = [...env.document.querySelectorAll('.rapier-jxl-tabs [role="tab"]')].map(t => t.dataset.tab);
		assert.ok(tabs.includes('xr'));
	} finally {
		env.close();
	}

	assert.match(readRepo('jxl/maker.js'), /prefix:\s*'powered by ',\s*label:\s*'shrinker\.video'/);
	assert.equal(existsSync(join(repoRoot, 'family/video-trim.mjs')), true);
});
