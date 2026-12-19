// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import zlib from 'node:zlib';
import vm from 'node:vm';
import {readOpenRaster, unpackFiles, crc32} from '../images/archive.mjs';
import {_rapierDrawBuildSVG, _rapierDrawReadRecipeFromSVGText} from './core.mjs';
import {QUALITY} from '../jxl/choices.mjs';
import {encode as jxlEncode, close as closeJxlEncoder} from '../images/vendor/rapier-jxl/rapier.mjs';
import {decode as jxlDecode, close as closeJxlDecoder} from '../images/vendor/rapier-jxl/decode.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const drawSrc = fs.readFileSync(path.join(__dirname, 'draw.js'), 'utf8');
const portSrc = fs.readFileSync(path.join(__dirname, 'watercolor-port.js'), 'utf8');

function makePng(width, height, rgba) {
	const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
	const chunk = (type, data) => {
		const t = Buffer.from(type, 'ascii');
		const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
		const body = Buffer.concat([t, data]);
		const c = Buffer.alloc(4); c.writeUInt32BE(crc32(body) >>> 0, 0);
		return Buffer.concat([len, body, c]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; ihdr[9] = 6;
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (width * 4 + 1)] = 0;
		Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
	}
	return new Uint8Array(Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

function decodePngRgba(bytes) {
	const buf = Buffer.from(bytes);
	assert.deepEqual([...buf.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
	let at = 8, w = 0, h = 0;
	const idats = [];
	while (at < buf.length) {
		const len = buf.readUInt32BE(at);
		const type = buf.subarray(at + 4, at + 8).toString('ascii');
		const data = buf.subarray(at + 8, at + 8 + len);
		at += 12 + len;
		if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
		else if (type === 'IDAT') idats.push(data);
		else if (type === 'IEND') break;
	}
	const raw = zlib.inflateSync(Buffer.concat(idats));
	const stride = w * 4, out = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		assert.equal(raw[y * (stride + 1)], 0);
		raw.copy(out, y * stride, y * (stride + 1) + 1, (y + 1) * (stride + 1));
	}
	return {width: w, height: h, data: out};
}

function zipStored(entries) {
	const enc = new TextEncoder();
	const prepared = entries.map(item => {
		const name = enc.encode(item.name);
		const data = typeof item.bytes === 'string' ? enc.encode(item.bytes) : new Uint8Array(item.bytes);
		return {name, data, crc: crc32(data) >>> 0, offset: 0};
	});
	let localBytes = 0, centralBytes = 0;
	for (const p of prepared) { localBytes += 30 + p.name.length + p.data.length; centralBytes += 46 + p.name.length; }
	const total = new Uint8Array(localBytes + centralBytes + 22);
	const view = new DataView(total.buffer);
	let at = 0;
	for (const p of prepared) {
		p.offset = at;
		view.setUint32(at, 0x04034b50, true);
		view.setUint16(at + 4, 20, true);
		view.setUint16(at + 6, 0x0800, true);
		view.setUint16(at + 8, 0, true);
		view.setUint16(at + 10, 0, true);
		view.setUint16(at + 12, 0x21, true);
		view.setUint32(at + 14, p.crc, true);
		view.setUint32(at + 18, p.data.length, true);
		view.setUint32(at + 22, p.data.length, true);
		view.setUint16(at + 26, p.name.length, true);
		view.setUint16(at + 28, 0, true);
		total.set(p.name, at + 30);
		total.set(p.data, at + 30 + p.name.length);
		at += 30 + p.name.length + p.data.length;
	}
	const centralStart = at;
	for (const p of prepared) {
		view.setUint32(at, 0x02014b50, true);
		view.setUint16(at + 4, 20, true);
		view.setUint16(at + 6, 20, true);
		view.setUint16(at + 8, 0x0800, true);
		view.setUint16(at + 10, 0, true);
		view.setUint16(at + 12, 0, true);
		view.setUint16(at + 14, 0x21, true);
		view.setUint32(at + 16, p.crc, true);
		view.setUint32(at + 20, p.data.length, true);
		view.setUint32(at + 24, p.data.length, true);
		view.setUint16(at + 28, p.name.length, true);
		view.setUint32(at + 42, p.offset, true);
		total.set(p.name, at + 46);
		at += 46 + p.name.length;
	}
	view.setUint32(at, 0x06054b50, true);
	view.setUint16(at + 8, prepared.length, true);
	view.setUint16(at + 10, prepared.length, true);
	view.setUint32(at + 12, centralBytes, true);
	view.setUint32(at + 16, centralStart, true);
	return total;
}

function extractAsyncFn(source, name) {
	const start = source.indexOf(`async function ${name}(`);
	assert.ok(start >= 0, `found ${name}`);
	const open = source.indexOf('{', start);
	let depth = 0, inStr = null, esc = false, lc = false, bc = false;
	for (let i = open; i < source.length; i++) {
		const ch = source[i], nx = source[i + 1];
		if (lc) { if (ch === '\n') lc = false; continue; }
		if (bc) { if (ch === '*' && nx === '/') { bc = false; i++; } continue; }
		if (inStr) { if (esc) { esc = false; continue; } if (ch === '\\') { esc = true; continue; } if (ch === inStr) inStr = null; continue; }
		if (ch === '/' && nx === '/') { lc = true; i++; continue; }
		if (ch === '/' && nx === '*') { bc = true; i++; continue; }
		if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
		if (ch === '{') depth++;
		else if (ch === '}' && --depth === 0) return source.slice(start, i + 1);
	}
	throw new Error(`unterminated ${name}`);
}

test.after(async () => {
	await closeJxlEncoder();
	await closeJxlDecoder();
});

test('Save a copy JPEG XL quality words match repo/jxl/choices.mjs QUALITY (Lossless first and remembered across opens)', async () => {
	assert.deepEqual(QUALITY, {high: 90, veryhigh: 95, lossless: 100});
	assert.match(drawSrc, /jxlQuality:\s*\['rapier:draw\.jxlQuality',\s*'lossless'/);
	const qMatches = [...drawSrc.matchAll(/qualityChoice\('([^']+)',\s*'([^']+)'\)/g)].map(m => [m[1], m[2]]);
	assert.deepEqual(qMatches, [
		['lossless', 'Lossless'],
		['veryhigh', 'Very high'],
		['high', 'High'],
	]);

	let currentHtml = '';
	const listeners = {};
	const chips = [
		{hasAttribute: () => false, dataset: {jxlQuality: 'lossless'}, pressed: 'true', setAttribute(k, v) { if (k === 'aria-pressed') this.pressed = v; }},
		{hasAttribute: () => false, dataset: {jxlQuality: 'veryhigh'}, pressed: 'false', setAttribute(k, v) { if (k === 'aria-pressed') this.pressed = v; }},
		{hasAttribute: () => false, dataset: {jxlQuality: 'high'}, pressed: 'false', setAttribute(k, v) { if (k === 'aria-pressed') this.pressed = v; }},
	];
	const remembered = {jxlQuality: 'lossless'};
	const overlayObj = {
		set innerHTML(v) { currentHtml = String(v); },
		get innerHTML() { return currentHtml; },
		setAttribute() {},
		querySelector: () => null,
		querySelectorAll: sel => sel === '[data-jxl-quality]' ? chips : [],
		addEventListener: (ev, fn) => { listeners[ev] = fn; },
	};
	const ctx = vm.createContext({
		window: {RapierPlatform: {environment: {app: 'watercolor', native: false}}},
		globalThis: {},
		document: {createElement: () => overlayObj},
		requestAnimationFrame: () => {},
		AbortController, Blob, Uint8Array, console,
		RAPIER_WATER_CAPTURE: false,
		_download: async () => true,
		_rapierDrawState: {open: true, session: 1, finishing: false, editing: false, recipe: {shapes: [{}], strokes: []}, undoStack: [1], redoStack: []},
		_rapierDrawFinishText: () => true,
		_rapierWatercolorApp: () => true,
		_rapierWatercolorDemo: () => false,
		_rapierWatercolorUnsaved: () => true,
		_rapierPainterBig: () => false,
		_rapierProgressOpen: () => ({end() {}}),
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), notice() {}, release() {}}),
		_rapierBeginEngineDialog: () => ({cancel() {}, close() {}}),
		_rapierDrawReplayEnd: () => {},
		_rapierPaintPendingStroke: () => null,
		_rapierPaintSettleOverflow: () => null,
		_rapierPaintFlushRevision: () => null,
		_rapierDrawNativeChrome: () => false,
		_rapierDrawHasContent: () => true,
		_rapierJxlEncoderPresent: () => true,
		_rapierDrawRemembered: k => remembered[k],
		_rapierDrawRemember: (k, v) => { remembered[k] = v; },
		RAPIER_DRAW_ICON_WRAP: inner => `<svg>${inner}</svg>`,
		showToast: () => {},
	});
	vm.runInContext(extractAsyncFn(drawSrc, '_rapierDrawSavePainting'), ctx);
	await ctx._rapierDrawSavePainting(false);
	assert.match(currentHtml, /data-jxl-quality="lossless" aria-pressed="true">Lossless<\/button>/);
	await listeners.click({target: {closest: sel => sel === 'button' ? chips[1] : null}});
	assert.equal(remembered.jxlQuality, 'veryhigh', 'clicking Very high persists choice immediately');
	assert.equal(chips[1].pressed, 'true');
	assert.equal(chips[0].pressed, 'false');

	await ctx._rapierDrawSavePainting(false);
	assert.match(currentHtml, /data-jxl-quality="veryhigh" aria-pressed="true">Very high<\/button>/);
});

test('Every format round-trips (Lossless JPEG XL and PNG pixel-for-pixel exactly; Very high and High JXL; JPEG)', async () => {
	const w = 48, h = 36, rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			const i = (y * w + x) * 4;
			rgba[i] = (x * 7 + y * 5) & 255;
			rgba[i + 1] = (210 - x * 3 + y * 4) & 255;
			rgba[i + 2] = (75 + x * 5 - y * 2) & 255;
			rgba[i + 3] = x < 6 ? 160 : 255;
		}
	}

	const losslessOut = await jxlEncode({width: w, height: h, data: rgba}, {fidelity: 'exact', effort: 2});
	assert.ok(losslessOut.bytes instanceof Uint8Array && losslessOut.bytes.length > 0);
	const decLossless = await jxlDecode(losslessOut.bytes);
	assert.equal(decLossless.width, w);
	assert.equal(decLossless.height, h);
	assert.deepEqual(Buffer.from(decLossless.data), Buffer.from(rgba), 'Lossless JPEG XL round-trips every RGBA byte identically');

	const vhOut = await jxlEncode({width: w, height: h, data: rgba}, {fidelity: {quality: QUALITY.veryhigh}, effort: 7});
	const hiOut = await jxlEncode({width: w, height: h, data: rgba}, {fidelity: {quality: QUALITY.high}, effort: 7});
	assert.ok(vhOut.bytes.length > 0 && hiOut.bytes.length > 0);
	const decVH = await jxlDecode(vhOut.bytes);
	const decHi = await jxlDecode(hiOut.bytes);
	assert.equal(decVH.width, w); assert.equal(decVH.height, h);
	assert.equal(decHi.width, w); assert.equal(decHi.height, h);

	const pngBytes = makePng(w, h, rgba);
	const decPng = decodePngRgba(pngBytes);
	assert.deepEqual(Buffer.from(decPng.data), Buffer.from(rgba), 'PNG round-trips every RGBA byte identically');

	let putImg = null;
	const jpegCtx = vm.createContext({
		Uint8ClampedArray,
		Uint8Array,
		ImageData: class ImageData { constructor(d, iw, ih) { this.data = d; this.width = iw; this.height = ih; } },
		OffscreenCanvas: class OffscreenCanvas {
			constructor(cw, ch) { this.width = cw; this.height = ch; }
			getContext() { return {putImageData(img) { putImg = img; }}; }
			async convertToBlob(opts) {
				assert.equal(opts.type, 'image/jpeg');
				return new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])], {type: 'image/jpeg'});
			}
		},
	});
	vm.runInContext(extractAsyncFn(drawSrc, '_rapierPainterJPEG'), jpegCtx);
	const semi = new Uint8Array([200, 100, 50, 0]);
	const jpgBytes = await jpegCtx._rapierPainterJPEG(1, 1, semi);
	assert.equal(jpgBytes[0], 0xff); assert.equal(jpgBytes[1], 0xd8);
	assert.deepEqual([...putImg.data], [255, 255, 255, 255], 'transparent paper composites cleanly to white for JPEG');
});

test('An .ora painting and an old SVG painting reopen with every layer intact, and pictures open as paper', async () => {
	const w = 24, h = 18;
	const layer0 = new Uint8Array(w * h * 4).fill(245);
	const layer1 = new Uint8Array(w * h * 4);
	for (let i = 0; i < layer1.length; i += 4) { layer1[i] = 25; layer1[i + 1] = 110; layer1[i + 2] = 205; layer1[i + 3] = 180; }
	const jxl0 = (await jxlEncode({width: w, height: h, data: layer0}, {fidelity: 'exact', effort: 2})).bytes;
	const jxl1 = (await jxlEncode({width: w, height: h, data: layer1}, {fidelity: 'exact', effort: 2})).bytes;
	const png0 = makePng(w, h, layer0);
	const png1 = makePng(w, h, layer1);

	const recipe = {
		version: 1,
		canvas: {w, h},
		tool: 'water',
		strokes: [],
		shapes: [
			{id: 'l-paper', recognized: 'paint', opacity: 1, geom: {cx: w / 2, cy: h / 2, w, h, rot: 0}, raster: 'data:image/jxl;base64,' + Buffer.from(jxl0).toString('base64'), paint: {px: [w, h], scale: 1}},
			{id: 'l-indigo', recognized: 'paint', opacity: 0.75, geom: {cx: w / 2, cy: h / 2, w, h, rot: 0}, raster: 'data:image/jxl;base64,' + Buffer.from(jxl1).toString('base64'), paint: {px: [w, h], scale: 1}},
		],
	};
	const oldSvg = _rapierDrawBuildSVG(recipe);

	const reopenedOldSvg = _rapierDrawReadRecipeFromSVGText(oldSvg);
	assert.ok(reopenedOldSvg);
	assert.equal(reopenedOldSvg.shapes.length, 2);
	assert.equal(reopenedOldSvg.shapes[0].id, 'l-paper');
	assert.equal(reopenedOldSvg.shapes[1].id, 'l-indigo');
	assert.equal(reopenedOldSvg.shapes[1].opacity, 0.75);
	assert.deepEqual(reopenedOldSvg.shapes[1].paint.px, [w, h]);
	const decL0 = await jxlDecode(Uint8Array.from(Buffer.from(reopenedOldSvg.shapes[0].raster.split(',')[1], 'base64')));
	const decL1 = await jxlDecode(Uint8Array.from(Buffer.from(reopenedOldSvg.shapes[1].raster.split(',')[1], 'base64')));
	assert.deepEqual(Buffer.from(decL0.data), Buffer.from(layer0));
	assert.deepEqual(Buffer.from(decL1.data), Buffer.from(layer1));

	const oraBytes = zipStored([
		{name: 'mimetype', bytes: 'image/openraster'},
		{name: 'data/layer0.png', bytes: png0},
		{name: 'data/layer1.png', bytes: png1},
		{name: 'stack.xml', bytes: `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="${w}" h="${h}"><stack><layer name="Watercolor 2" src="data/layer1.png" x="0" y="0" opacity="0.75" visibility="visible" composite-op="svg:multiply"/><layer name="Watercolor 1" src="data/layer0.png" x="0" y="0" opacity="1" visibility="visible" composite-op="svg:src-over"/></stack></image>\n`},
		{name: 'mergedimage.png', bytes: png0},
		{name: 'Thumbnails/thumbnail.png', bytes: png0},
		{name: 'drawing.svg', bytes: oldSvg},
	]);
	const oraBlob = new Blob([oraBytes], {type: 'image/openraster'});
	const unpacked = await unpackFiles(oraBlob);
	assert.ok(unpacked.has('mimetype') && unpacked.has('stack.xml') && unpacked.has('mergedimage.png') && unpacked.has('data/layer0.png') && unpacked.has('data/layer1.png') && unpacked.has('drawing.svg'));

	const oraRead = await readOpenRaster(oraBlob);
	assert.equal(oraRead.editable, true);
	const reopenedOra = _rapierDrawReadRecipeFromSVGText(new TextDecoder().decode(oraRead.bytes));
	assert.equal(reopenedOra.shapes.length, 2);
	assert.equal(reopenedOra.shapes[0].id, 'l-paper');
	assert.equal(reopenedOra.shapes[1].id, 'l-indigo');
	assert.equal(reopenedOra.shapes[1].opacity, 0.75);

	const openedPictures = [];
	let nextPick = null, savedBlob = null, savedName = '';
	const portCtx = vm.createContext({
		Blob,
		CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
		TextDecoder,
		DOMException,
		window: {dispatchEvent() {}, addEventListener() {}},
		RapierParts: {need: async () => {}},
		RapierImageArchive: {readOpenRaster},
		_rapierWatercolorPictureCandidate: (name, mime) => /\.(?:jxl|jpe?g|png|webp|heic|heif)$/i.test(name) || /^image\/(?!svg|openraster)/i.test(mime),
		_rapierWatercolorOpenPicture: async (blob, name) => { openedPictures.push(name); return true; },
		RapierPlatform: {
			files: {
				open: async () => nextPick,
				hasWritable: () => true,
				saveInPlace: async (blob, name) => { savedBlob = blob; savedName = name; return {confirmed: true, verified: true, destinationName: name}; },
				detach: () => {},
			},
		},
	});
	portCtx.globalThis = portCtx;
	vm.runInContext(portSrc, portCtx);

	nextPick = {blob: oraBlob, name: 'Seascape.ora'};
	assert.equal(await portCtx.RapierDocumentPort.openDocument(), true);
	assert.equal(portCtx.RapierDocumentPort.filename(), 'Seascape.ora');
	assert.equal(_rapierDrawReadRecipeFromSVGText(portCtx.RapierDocumentPort.sourceText()).shapes.length, 2);

	const receipt = await portCtx.RapierDocumentPort.save({returnReceipt: true, blob: oraBlob, suggestedName: 'Seascape.ora'});
	assert.equal(receipt.saved, true);
	assert.equal(savedName, 'Seascape.ora');
	assert.equal(savedBlob.type, 'image/openraster');

	nextPick = {text: oldSvg, contentType: 'image/svg+xml', name: 'OldSeascape.svg'};
	assert.equal(await portCtx.RapierDocumentPort.openDocument(), true);
	assert.equal(portCtx.RapierDocumentPort.filename(), 'OldSeascape.svg');

	const foreignOra = new Blob([zipStored([
		{name: 'mimetype', bytes: 'image/openraster'},
		{name: 'stack.xml', bytes: '<?xml version="1.0" encoding="UTF-8"?><image version="0.0.3" w="24" h="18"><stack/></image>'},
		{name: 'mergedimage.png', bytes: png0},
	])], {type: 'image/openraster'});
	nextPick = {blob: foreignOra, name: 'KritaPainting.ora'};
	assert.equal(await portCtx.RapierDocumentPort.openDocument(), true);

	for (const [fname, mime] of [
		['photo.jxl', 'image/jxl'],
		['photo.jpg', 'image/jpeg'],
		['photo.png', 'image/png'],
		['photo.webp', 'image/webp'],
		['photo.heic', 'image/heic'],
	]) {
		nextPick = {blob: new Blob([png0], {type: mime}), name: fname};
		assert.equal(await portCtx.RapierDocumentPort.openDocument(), true);
	}
	assert.deepEqual(openedPictures, ['KritaPainting.ora', 'photo.jxl', 'photo.jpg', 'photo.png', 'photo.webp', 'photo.heic']);
});
