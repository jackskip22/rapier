// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const drawSrc = fs.readFileSync(new URL('./draw.js', import.meta.url), 'utf8');

function extractFunction(source, name) {
	const needle = `function ${name}(`;
	const asyncNeedle = `async function ${name}(`;
	let start = source.indexOf(asyncNeedle);
	if (start < 0) start = source.indexOf(needle);
	assert.ok(start >= 0, `found ${name}`);
	const open = source.indexOf('{', start);
	let depth = 0, inStr = null, esc = false, lineComment = false, blockComment = false;
	for (let i = open; i < source.length; i++) {
		const ch = source[i], next = source[i + 1];
		if (lineComment) { if (ch === '\n') lineComment = false; continue; }
		if (blockComment) { if (ch === '*' && next === '/') { blockComment = false; i++; } continue; }
		if (inStr) {
			if (esc) { esc = false; continue; }
			if (ch === '\\') { esc = true; continue; }
			if (ch === inStr) inStr = null;
			continue;
		}
		if (ch === '/' && next === '/') { lineComment = true; i++; continue; }
		if (ch === '/' && next === '*') { blockComment = true; i++; continue; }
		if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; continue; }
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error(`unterminated ${name}`);
}

function renderSheet({app = '', native = false, rememberedQuality = 'lossless', hasPlace = false} = {}) {
	let capturedHtml = '', finished = 0;
	const memory = {jxlQuality: rememberedQuality};
	const overlayObj = {
		className: '',
		attrs: {},
		set innerHTML(v) { capturedHtml = String(v); },
		get innerHTML() { return capturedHtml; },
		setAttribute(k, v) { this.attrs[k] = String(v); },
		querySelector() { return null; },
		querySelectorAll() { return []; },
		addEventListener() {},
	};
	const ctx = vm.createContext({
		window: {RapierPlatform: {environment: {app, native}}},
		globalThis: {},
		document: {createElement: () => overlayObj},
		requestAnimationFrame: () => {},
		AbortController,
		Blob,
		Uint8Array,
		console,
		_rapierDrawState: {open: true, session: 1, finishing: false, editing: false, recipe: {shapes: [{}], strokes: []}, undoStack: [1], redoStack: []},
		_rapierDrawFinishText: () => true,
		_rapierWatercolorApp: () => app === 'watercolor',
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
		_rapierDrawHasPlace: () => hasPlace,
		_rapierDrawFinish: async () => { finished++; },
		_rapierJxlEncoderPresent: () => true,
		_rapierDrawRemembered: key => memory[key],
		_rapierDrawRemember: (key, val) => { memory[key] = val; },
		RAPIER_DRAW_ICON_WRAP: inner => `<svg>${inner}</svg>`,
		showToast: () => {},
	});
	vm.runInContext(extractFunction(drawSrc, '_rapierDrawSavePainting'), ctx);
	return {run: () => ctx._rapierDrawSavePainting(false), getHtml: () => capturedHtml, finished: () => finished};
}

test('Done with a place to put the drawing finishes at once and shows no sheet', async () => {
	const placed = renderSheet({app: '', native: false, hasPlace: true});
	await placed.run();
	assert.equal(placed.finished(), 1);
	assert.equal(placed.getHtml(), '');
});

test('Rapier Draw keeps its Done sheet where the drawing has no place: Add to document, and JPEG XL, PNG and Layers downloads', async () => {
	const webDraw = renderSheet({app: '', native: false});
	await webDraw.run();
	const html = webDraw.getHtml();
	assert.match(html, /data-act="add">Add to document<\/button>/);
	assert.match(html, />Download:<\/div>/);
	const downloads = [...html.matchAll(/data-download="([^"]+)">([^<]+)<\/button>/g)].map(m => [m[1], m[2]]);
	assert.deepEqual(downloads, [['jxl', 'JPEG XL'], ['png', 'PNG'], ['svg', 'SVG'], ['ora', 'Layers']]);
	assert.doesNotMatch(html, /data-jxl-quality=/);
	assert.doesNotMatch(html, /data-act="wc-save"/);

	const androidDraw = renderSheet({app: '', native: true});
	await androidDraw.run();
	assert.match(androidDraw.getHtml(), />Save:<\/div>/);
	const nativeDownloads = [...androidDraw.getHtml().matchAll(/data-download="([^"]+)">([^<]+)<\/button>/g)].map(m => [m[1], m[2]]);
	assert.deepEqual(nativeDownloads, [['jxl', 'JPEG XL'], ['png', 'PNG'], ['svg', 'SVG'], ['ora', 'Layers']]);
});

test('Watercolor Done sheet shows Open, New, then one Save row: JPEG XL first, PNG, JPEG, Layers (.ora)', async () => {
	const wc = renderSheet({app: 'watercolor', rememberedQuality: 'lossless'});
	await wc.run();
	const html = wc.getHtml();
	assert.match(html, /data-act="wc-open">Open<\/button>/);
	assert.match(html, /data-act="wc-new">New<\/button>/);
	assert.doesNotMatch(html, />Save a copy:<\/div>|>Save<\/button>/);
	assert.match(html, />Save:<\/div>/);
	const row = [...html.matchAll(/data-(?:act="wc-save"|download="([^"]+)")>([^<]+)<\/button>/g)].map(m => [m[1] || 'jxl', m[2]]);
	assert.deepEqual(row, [['jxl', 'JPEG XL'], ['png', 'PNG'], ['jpeg', 'JPEG'], ['ora', 'Layers (.ora)']]);
	assert.ok(html.indexOf('data-act="wc-new"') < html.indexOf('data-act="wc-save"'), 'Open and New stay on top');
	assert.ok(html.indexOf('data-act="wc-save"') < html.indexOf('data-act="exit"'), 'Exit without saving stays last');
	const qualities = [...html.matchAll(/data-jxl-quality="([^"]+)" aria-pressed="([^"]+)">([^<]+)<\/button>/g)].map(m => [m[1], m[2], m[3]]);
	assert.deepEqual(qualities, [
		['lossless', 'true', 'Lossless'],
		['veryhigh', 'false', 'Very high'],
		['high', 'false', 'High'],
	]);
});
