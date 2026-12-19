// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {encodePNG} from './paint.mjs';
import {createPaintPNGCodec} from './paint-png.mjs';
import {
	RAPIER_DRAW_VERSION,
	_rapierDrawAdmitRecipe,
	_rapierDrawBuildSVG,
	_rapierDrawReadRecipeFromSVGText,
	_rapierDrawUnionView,
} from './core.mjs';
import {_rapierDrawTranslateShape} from './edit.mjs';
import {harness, load, read} from '../tools/witnesses/_draw-b03-lib.mjs';

const viewBoxOf = svg => /viewBox="([^"]+)"/.exec(svg)[1].split(/\s+/).map(Number);

function makeCropEnv() {
	const h = harness();
	const {ctx, state, observed} = h;
	const mem = new Map([['smooth', 25], ['nib', 9], ['shapeKind', 'rect'], ['crop', true], ['penMode', 'brush']]);
	ctx._rapierDrawRemember = (k, v) => mem.set(k, v);
	ctx._rapierDrawRemembered = k => mem.get(k);
	ctx._rapierWaterProOffered = () => false;
	ctx._rapierDrawTranslateShape = _rapierDrawTranslateShape;
	ctx.document.body.classList.contains = name => name === 'light' || (name === 'rapier-draw-open' && state.open);

	const makeBtn = text => {
		const attrs = new Map([['aria-checked', 'true']]);
		const span = {textContent: text};
		return {
			disabled: false,
			hidden: false,
			firstElementChild: span,
			get textContent() { return span.textContent; },
			setAttribute: (k, v) => attrs.set(k, String(v)),
			getAttribute: k => attrs.get(k) ?? null,
		};
	};
	const items = {
		canvasSwap: makeBtn('Canvas'),
		canvasAdaptive: makeBtn('Adaptive: on'),
		canvasCrop: makeBtn('Crop: on'),
		timelapse: makeBtn('Time-lapse'),
	};
	const menu = {
		querySelector: sel => {
			const m = /data-draw-act="([^"]+)"/.exec(sel);
			return m ? items[m[1]] || null : null;
		},
	};
	state.surface.querySelector = sel => sel === '.rapier-draw-canvas-menu' ? menu : null;

	vm.runInContext(read('draw/draw-document.js'), ctx);
	ctx._rapierDrawNextAssetName = () => 'draw-1';
	ctx._rapierPlainLayout = () => true;
	ctx._rapierDrawLand = (_l, _f, done) => done?.(true);
	load(ctx, 'draw/draw.js', [
		'RAPIER_DRAW_PAPER_MARGIN',
		'_rapierDrawCommand',
		'_rapierDrawContentBox',
		'_rapierDrawTrimCanvasToContent',
		'_rapierDrawSetCrop',
		'_rapierDrawSetAdaptive',
		'_rapierDrawSyncCanvasMenu',
		'_rapierDrawDarkPaper',
		'_rapierDrawView',
		'_rapierDrawPaperView',
		'_rapierDrawStartFrame',
		'_rapierDrawRecordShift',
	]);

	const insertedSvgAt = (idx = -1) => {
		const row = idx < 0 ? observed.insert.at(idx) : observed.insert[idx];
		return Buffer.from(row.normalized.dataUrl.split(',')[1], 'base64').toString('utf8');
	};
	return {h, ctx, state, observed, items, insertedSvgAt};
}

test('Crop on Done: crop on + Undo restores full canvas, crop off, empty drawing, painting layer, fixed frame, and reopen then Done changing nothing', async () => {
	const authoredDraw = read('draw/draw.js');
	const adaptiveIdx = authoredDraw.indexOf('data-draw-act="canvasAdaptive"');
	const cropIdx = authoredDraw.indexOf('data-draw-act="canvasCrop"');
	assert.ok(adaptiveIdx > 0 && cropIdx > adaptiveIdx && cropIdx - adaptiveIdx < 260, 'canvasCrop row sits directly beside canvasAdaptive');
	assert.ok(authoredDraw.includes('<span>Crop: on</span>'), 'Crop row opens on by default');

	const full800 = _rapierDrawAdmitRecipe({
		version: RAPIER_DRAW_VERSION,
		canvas: {w: 800, h: 600},
		strokes: [],
		shapes: [{id: 's1', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid', geom: {cx: 350, cy: 230, w: 100, h: 60}, seed: 1}],
	});

	{
		const {h, ctx, state, observed, items, insertedSvgAt} = makeCropEnv();
		ctx._rapierDrawOpenSurface({});
		state.recipe = _rapierDrawAdmitRecipe(full800, true, true);
		ctx._rapierDrawSyncCanvasMenu();
		assert.equal(items.canvasAdaptive.getAttribute('aria-checked'), 'true');
		assert.equal(items.canvasCrop.getAttribute('aria-checked'), 'true');
		assert.equal(items.canvasCrop.textContent, 'Crop: on');

		const unionBefore = _rapierDrawUnionView(state.recipe);
		const expectedW = Math.ceil(unionBefore.maxX + 24) - Math.floor(unionBefore.minX - 24);
		const expectedH = Math.ceil(unionBefore.maxY + 24) - Math.floor(unionBefore.minY - 24);

		const trimInfo = ctx._rapierDrawTrimCanvasToContent();
		assert.ok(trimInfo, 'trim applied when Adaptive and Crop are on');
		assert.deepEqual({...state.recipe.canvas}, {w: expectedW, h: expectedH});
		const unionTrimmed = _rapierDrawUnionView(state.recipe);
		assert.ok(Math.abs(unionTrimmed.minX - 24) < 1 && Math.abs(unionTrimmed.minY - 24) < 1, 'content shifted to 24px margin');

		await ctx._rapierDrawUndo();
		assert.deepEqual({...state.recipe.canvas}, {w: 800, h: 600}, 'in-Draw Undo restored full 800x600 canvas');
		assert.deepEqual({...state.recipe.shapes[0].geom}, {cx: 350, cy: 230, w: 100, h: 60}, 'in-Draw Undo restored original shape coordinates');

		await ctx._rapierDrawFinish();
		await h.settle();
		assert.equal(observed.insert.length, 1, 'Done wrote one drawing asset');
		const savedCropped = _rapierDrawReadRecipeFromSVGText(insertedSvgAt());
		assert.deepEqual(savedCropped.canvas, {w: expectedW, h: expectedH}, 'saved SVG carries trimmed canvas');
		assert.equal(savedCropped.crop, undefined, 'default crop:on omits crop field in metadata');
	}

	{
		const uncroppedFullSvg = _rapierDrawBuildSVG(full800);

		const envUntouched = makeCropEnv();
		envUntouched.ctx._rapierDrawOpenSurface({
			recipe: _rapierDrawReadRecipeFromSVGText(uncroppedFullSvg),
			editing: {blockId: 1, imageIndex: 0, title: 'Box', asset: 'image-original'},
		});
		await envUntouched.ctx._rapierDrawFinish();
		await envUntouched.h.settle();
		assert.equal(envUntouched.observed.insert.length, 0, 'reopen then Done with no edits wrote nothing');
		assert.equal(envUntouched.state.open, false, 'reopen then Done closed Draw cleanly');

		const croppedSvg = _rapierDrawBuildSVG({
			version: RAPIER_DRAW_VERSION,
			canvas: {w: 151, h: 111},
			strokes: [],
			shapes: [{id: 's1', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid', geom: {cx: 75, cy: 55, w: 100, h: 60}, seed: 1}],
		});
		const envCroppedReopen = makeCropEnv();
		envCroppedReopen.ctx._rapierDrawOpenSurface({
			recipe: _rapierDrawReadRecipeFromSVGText(croppedSvg),
			editing: {blockId: 1, imageIndex: 0, title: 'Box', asset: 'image-original'},
		});
		await envCroppedReopen.ctx._rapierDrawFinish();
		await envCroppedReopen.h.settle();
		assert.equal(envCroppedReopen.observed.insert.length, 0, 'reopen cropped drawing then Done changed nothing');

		const envEdit = makeCropEnv();
		let docAssetSvg = uncroppedFullSvg;
		const docUndoStack = [];
		const baseInsert = envEdit.ctx.RapierEmbeddedImages.insert;
		envEdit.ctx.RapierEmbeddedImages.insert = async (normalized, raw, target, stamp, options) => {
			docUndoStack.push(docAssetSvg);
			docAssetSvg = Buffer.from(normalized.dataUrl.split(',')[1], 'base64').toString('utf8');
			return baseInsert(normalized, raw, target, stamp, options);
		};
		envEdit.ctx._rapierDrawOpenSurface({
			recipe: _rapierDrawReadRecipeFromSVGText(uncroppedFullSvg),
			editing: {blockId: 1, imageIndex: 0, title: 'Box', asset: 'image-original'},
		});
		envEdit.ctx._rapierDrawCommand(() => {
			envEdit.state.recipe.shapes.push({id: 's2', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'outline', geom: {cx: 370, cy: 240, w: 40, h: 30}, seed: 2});
		});
		await envEdit.ctx._rapierDrawFinish();
		await envEdit.h.settle();
		assert.equal(envEdit.observed.insert.length, 1, 'Done wrote exactly one document transaction');
		assert.ok(_rapierDrawReadRecipeFromSVGText(docAssetSvg).canvas.w < 300, 'Done trimmed edited drawing');
		docAssetSvg = docUndoStack.pop();
		assert.deepEqual(_rapierDrawReadRecipeFromSVGText(docAssetSvg).canvas, {w: 800, h: 600}, 'one Document Undo restored the full 800x600 canvas');
	}

	{
		const {h, ctx, state, observed, items, insertedSvgAt} = makeCropEnv();
		ctx._rapierDrawOpenSurface({});
		state.recipe = _rapierDrawAdmitRecipe(full800, true, true);
		await ctx._rapierDrawSetCrop(false);
		assert.equal(items.canvasCrop.getAttribute('aria-checked'), 'false');
		assert.equal(items.canvasCrop.textContent, 'Crop: off');

		await ctx._rapierDrawFinish();
		await h.settle();
		assert.equal(observed.insert.length, 1);
		const savedSvg = insertedSvgAt();
		const saved = _rapierDrawReadRecipeFromSVGText(savedSvg);
		assert.deepEqual(saved.canvas, {w: 800, h: 600}, 'Crop: off kept full 800x600 canvas');
		assert.equal(saved.crop, false, 'Crop: off persisted in recipe');
		assert.deepEqual(saved.shapes[0].geom, {cx: 350, cy: 230, w: 100, h: 60}, 'Crop: off kept original coordinates');
		assert.deepEqual(viewBoxOf(savedSvg), [0, 0, 800, 600], 'Crop: off kept full canvas viewBox');
	}

	{
		const {h, ctx, state, observed} = makeCropEnv();
		ctx._rapierDrawOpenSurface({});
		assert.equal(ctx._rapierDrawTrimCanvasToContent(), null, 'empty drawing is not cropped');
		await ctx._rapierDrawFinish();
		await h.settle();
		assert.equal(observed.insert.length, 0, 'brand-new empty drawing writes no asset on Done');
		assert.equal(state.open, false);
	}

	{
		const pw = 40, ph = 30;
		const rgba = new Uint8Array(pw * ph * 4);
		for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 32; rgba[i + 1] = 110; rgba[i + 2] = 200; rgba[i + 3] = 255; }
		const raster = 'data:image/png;base64,' + Buffer.from(encodePNG(rgba, pw, ph)).toString('base64');

		const {h, ctx, state, observed, insertedSvgAt} = makeCropEnv();
		ctx._rapierDrawOpenSurface({});
		state.recipe = _rapierDrawAdmitRecipe({
			version: RAPIER_DRAW_VERSION,
			canvas: {w: 900, h: 700},
			strokes: [],
			shapes: [{
				id: 'p1', stroke: null, recognized: 'paint', asDrawn: false, brush: 'ink', style: null,
				geom: {cx: 420, cy: 315, w: 40, h: 30},
				raster,
				paint: {px: [pw, ph], scale: 1, brush: 'water/round'},
			}],
		}, true, true);

		await ctx._rapierDrawFinish();
		await h.settle();
		assert.equal(observed.insert.length, 1);
		const savedPaint = _rapierDrawReadRecipeFromSVGText(insertedSvgAt());
		assert.deepEqual(savedPaint.canvas, {w: 92, h: 82}, 'painting layer canvas trimmed to painted union box (44x34) + 24px margin (92x82)');
		assert.deepEqual(savedPaint.shapes[0].geom, {cx: 46, cy: 41, w: 40, h: 30}, 'painting layer shifted to 24px union margin');
		const paintBox = _rapierDrawUnionView(savedPaint);
		assert.equal(Math.floor(paintBox.minX - 24), 0);
		assert.equal(Math.floor(paintBox.minY - 24), 0);
		assert.equal(Math.ceil(paintBox.maxX + 24), 92);
		assert.equal(Math.ceil(paintBox.maxY + 24), 82);
		assert.equal(savedPaint.shapes[0].raster, raster, 'painting layer raster bytes preserved identically');
	}

	{
		const frame = {x: 50, y: 40, w: 300, h: 200};
		const {h, ctx, state, observed, items, insertedSvgAt} = makeCropEnv();
		ctx._rapierDrawOpenSurface({});
		state.recipe = _rapierDrawAdmitRecipe({
			version: RAPIER_DRAW_VERSION,
			canvas: {w: 800, h: 600},
			frame,
			strokes: [],
			shapes: [
				{id: 'in', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid', geom: {cx: 150, cy: 120, w: 80, h: 50}, seed: 1},
				{id: 'out', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid', geom: {cx: 650, cy: 480, w: 80, h: 50}, seed: 2},
			],
		}, true, true);
		ctx._rapierDrawSyncCanvasMenu();
		assert.equal(items.canvasAdaptive.getAttribute('aria-checked'), 'false');
		assert.equal(items.canvasCrop.disabled, true, 'Crop row disabled while Adaptive is off');
		assert.equal(items.canvasCrop.getAttribute('aria-checked'), 'false');

		assert.equal(ctx._rapierDrawTrimCanvasToContent(), null, 'nothing cropped when Adaptive is off');
		await ctx._rapierDrawFinish();
		await h.settle();
		assert.equal(observed.insert.length, 1);
		const framedSvg = insertedSvgAt();
		const savedFramed = _rapierDrawReadRecipeFromSVGText(framedSvg);
		assert.deepEqual(savedFramed.canvas, {w: 800, h: 600}, 'fixed-frame drawing keeps full 800x600 canvas');
		assert.deepEqual(savedFramed.frame, frame, 'fixed frame preserved');
		assert.deepEqual(viewBoxOf(framedSvg), [50, 40, 300, 200], 'saved viewBox is the fixed frame');
		assert.deepEqual(savedFramed.shapes.map(s => [s.id, s.geom.cx, s.geom.cy]), [['in', 150, 120], ['out', 650, 480]], 'outer ink coordinates untouched');
	}
});

test('Watercolor Save trim keeps live wet Water layer aligned so Share, Close and New leave nothing to undo', async () => {
	const pw = 40, ph = 30;
	const makeRaster = r => {
		const rgba = new Uint8Array(pw * ph * 4);
		for (let i = 0; i < rgba.length; i += 4) { rgba[i] = r; rgba[i + 1] = 110; rgba[i + 2] = 200; rgba[i + 3] = 255; }
		return {
			rgba,
			url: 'data:image/png;base64,' + Buffer.from(encodePNG(rgba, pw, ph)).toString('base64'),
		};
	};
	const first = makeRaster(32), second = makeRaster(180);

	function makeWaterSaveEnv({cx = 211, cy = 463, canvasW = 412, canvasH = 915} = {}) {
		const {ctx, state} = makeCropEnv();
		ctx._rapierWatercolorApp = () => true;
		ctx._rapierWatercolorDemo = () => false;
		ctx._rapierPaints = () => true;
		ctx._rapierPaintStartPainter = async () => ({});
		ctx._rapierDrawReplayEnd = () => {};
		ctx._rapierDrawFinishText = () => true;
		ctx._rapierDrawLoadFonts = async () => {};
		ctx._rapierBgPaperSnapshot = async () => null;
		ctx._rapierDrawEffectStills = async recipe => recipe;
		ctx._rapierDrawEffectsFlush = () => null;
		ctx._rapierPainterSVG = async recipe => _rapierDrawBuildSVG(recipe);
		ctx._rapierPainterLayers = async () => ({W: pw, H: ph, merged: new Uint8Array(pw * ph * 4)});
		ctx._rapierPainterPNG = async () => encodePNG(first.rgba, pw, ph);
		ctx._rapierPngSoftware = bytes => bytes;
		ctx._rapierPaintKeepAsJXL = async () => [];
		ctx.RapierEmbeddedImages = {codec: async () => new Uint8Array([0xff, 0x0a])};
		ctx._rapierWaterAdoptPaper = () => {};
		ctx._rapierWaterSession = () => 'ws-test';
		ctx._rapierWaterReset = () => { state.waterAction = null; };
		ctx._rapierWatercolorDemoSync = () => {};
		ctx._rapierDrawBackupOfferSet = () => {};
		ctx._rapierDrawBackupClear = async () => {};
		ctx._rapierDrawBackupPublished = () => {};
		ctx._rapierDrawBackupRelease = async () => {};
		ctx._rapierDrawBackupHere = () => false;
		ctx._rapierDrawCancelGesture = () => {};
		ctx._rapierDrawCloseLabelInput = () => {};
		ctx._rapierDrawFontFacesClear = () => {};
		ctx._rapierDrawLiquidStop = () => {};
		ctx._rapierDrawCopierStop = () => {};
		ctx._rapierDrawLiquidResume = async () => {};
		ctx._rapierDrawToastHome = () => {};
		ctx._rapierDrawUpdateHandles = () => {};
		ctx._rapierDrawUpdateMenu = () => {};
		ctx._rapierDrawSettingsInset = () => 0;
		ctx._rapierDrawRenderHistory = () => { ctx.RapierControls?.notify?.(); };
		ctx._rapierDrawTextDefaults = () => ({});
		ctx._rapierDrawSetSelection = () => {};
		ctx._rapierDrawSelection = () => [];
		ctx._rapierPaintSyncPaper = () => {};
		ctx._rapierPaintShowLive = () => {};
		ctx._rapierPaintUpdateStrip = () => {};
		ctx._rapierPaintPNG = createPaintPNGCodec();
		ctx._rapierPaintRasterBudget = () => 8 * 1024 * 1024;
		ctx._rapierDrawGrowCanvas = (minX, minY, maxX, maxY) => {
			const recipe = state.recipe;
			const dx = Math.max(0, Math.ceil(-minX)), dy = Math.max(0, Math.ceil(-minY));
			const w = Math.max(recipe.canvas.w + dx, Math.ceil(maxX + dx)), h = Math.max(recipe.canvas.h + dy, Math.ceil(maxY + dy));
			if (!dx && !dy && w === recipe.canvas.w && h === recipe.canvas.h) return null;
			if (dx || dy) for (let i = 0; i < recipe.shapes.length; i++) _rapierDrawTranslateShape(recipe.shapes[i], recipe, dx, dy);
			recipe.canvas = {w, h};
			return {dx, dy, recorded: false};
		};
		ctx._classifyDocKind = name => /\.svg$/i.test(name) ? 'svg' : 'markdown';
		ctx.Blob = Blob;
		ctx.Uint8Array = Uint8Array;
		ctx.Uint8ClampedArray = Uint8ClampedArray;
		ctx.Promise = Promise;
		ctx.Worker = undefined;
		ctx.setTimeout = setTimeout;
		ctx.clearTimeout = clearTimeout;
		ctx.requestAnimationFrame = fn => setTimeout(fn, 0);
		ctx.cancelAnimationFrame = id => clearTimeout(id);

		let docSource = '', docName = 'untitled.md', docKind = 'markdown';
		const sharedBlobs = [];
		const toasts = [];
		ctx.showToast = (msg, _t, _a, err) => toasts.push(String(msg) + (err ? ': ' + String(err.stack || err) : ''));
		ctx.window = ctx;
		ctx.RapierPlatform = {
			environment: {id: 'ios', app: 'watercolor', chrome: 'native', native: true, store: false},
			host: {share: async (blob, filename, mime) => { sharedBlobs.push({filename, mime, size: blob.size}); return true; }},
			files: {},
		};
		ctx.RapierDocumentPort = Object.assign(Object.create(ctx.RapierDocumentPort), {
			filename: () => docName,
			docKind: () => docKind,
			metadata: () => ({filename: docName, docKind}),
			sourceText: () => docSource,
			rootId: () => 'r1',
			mutationBlocked: () => false,
			imageInsertionTarget: () => null,
			commitSplices(splices, options = {}) {
				docSource = String(splices?.[0]?.inserted ?? '');
				if (options.metadata?.filename?.after !== undefined) docName = String(options.metadata.filename.after);
				if (options.metadata?.docKind?.after !== undefined) docKind = options.metadata.docKind.after;
				return true;
			},
			save: async () => ({saved: true}),
			newDocument: async name => { docSource = ''; docName = name; docKind = 'markdown'; return true; },
		});
		ctx.rapierOpenDraw = (_notes, tool) => {
			ctx._rapierDrawOpenSurface({tool});
			state.recipe.canvas = {w: canvasW, h: canvasH};
		};

		load(ctx, 'draw/draw.js', [
			'RAPIER_WATERCOLOR_JXL_QUALITIES',
			'_rapierWatercolorJxlEncodeOptions',
			'_rapierDrawShapeById',
			'_rapierWatercolorUnsaved',
			'_rapierWatercolorKeepsUnsaved',
			'_rapierWatercolorSave',
			'_rapierWatercolorShare',
			'_rapierWatercolorNew',
		]);
		load(ctx, 'draw/paint-tool.js', [
			'_rapierPaintFlushRevision',
			'_rapierPaintPendingStroke',
			'_rapierPaintPendingStrokeOwed',
			'_rapierPaintFlushWet',
			'_rapierPaintSettleOverflow',
			'_rapierPaintCommit',
			'_rapierPaintCloseLayer',
			'_rapierPaintEncodeRevision',
			'_rapierPaintDrainRevisions',
			'_rapierPaintGeomOf',
			'_rapierPaintWaterReplay',
		]);
		ctx._rapierDrawClose = async () => {
			const settled = ctx._rapierPaintSettleOverflow();
			if (settled) await settled;
			const closed = ctx._rapierPaintCloseLayer();
			if (closed) await closed;
			state.open = false;
			state.session = (state.session || 0) + 1;
			state.openSnapshot = null;
		};
		vm.runInContext(read('draw/controls.js'), ctx);

		ctx._rapierDrawOpenSurface({tool: 'water'});
		state.recipe.canvas = {w: canvasW, h: canvasH};
		state.openSnapshot = ctx._rapierDrawHistoryRecipe();

		const origin = [-56, -56];
		const box = {
			x0: Math.round(cx - pw / 2 - origin[0]),
			y0: Math.round(cy - ph / 2 - origin[1]),
			x1: Math.round(cx + pw / 2 - origin[0]) - 1,
			y1: Math.round(cy + ph / 2 - origin[1]) - 1,
		};
		let livePixels = first.rgba;
		const surface = {
			id: 'surf-1',
			width: canvasW + 112,
			height: canvasH + 112,
			settled: true,
			failure: null,
			wetState: {tick: 4},
			_wetWork: false,
			revision: 1,
			bounds: () => ({...box}),
			sync: async () => {},
			finishWetWork: () => {},
			waterSheet: () => ({id: 'sh-1', width: canvasW + 112, height: canvasH + 112, offset: [0, 0], scale: 1, toothOX: 0, toothOY: 0, options: {mode: 'water', paper: 'cold-press'}}),
			readBounds: async () => ({
				box: {...box},
				meta: {revision: surface.revision, width: surface.width, height: surface.height, toothOX: 0, toothOY: 0},
				pixels: {width: pw, height: ph, data: new Uint8Array(livePixels)},
				waterReplay: null,
				waterSheet: surface.waterSheet(),
			}),
		};
		const shape = {
			id: 's1', stroke: null, recognized: 'paint', asDrawn: false, brush: 'ink', style: null,
			geom: {cx, cy, w: pw, h: ph},
			raster: first.url,
			paint: {px: [pw, ph], scale: 1, brush: 'water/round', mode: 'water', paper: 'cold-press'},
		};
		const step1 = ctx._rapierDrawSnapshot();
		state.recipe.shapes.push(shape);
		ctx._rapierDrawSealHistory();
		const layer = {
			mode: 'water',
			session: state.session,
			surface,
			scale: 1,
			origin: origin.slice(),
			frame: null,
			id: 's1',
			raster: first.url,
			geom: JSON.stringify(shape.geom),
			brushId: 'water/round',
			waterPaper: 'cold-press',
			published: {revision: 1, raster: first.url},
			checkpoint: {revision: 1, raster: first.url},
			flipStroke: {entry: step1},
			dryRaf: 0,
			dryFinishing: true,
		};
		state.paintLayer = layer;
		return {ctx, state, layer, surface, sharedBlobs, toasts, setPixels: rgba => { livePixels = rgba; }};
	}

	{
		const {ctx, state, layer, sharedBlobs, toasts} = makeWaterSaveEnv();
		assert.equal(ctx.RapierControls.state().canUndo, true);

		const saved = await ctx._rapierWatercolorSave();
		assert.equal(saved, true, 'Save succeeds: ' + toasts.join(' | '));
		const trimmedCanvas = {...state.recipe.canvas};
		const trimmedGeom = {...state.recipe.shapes[0].geom};
		assert.ok(trimmedCanvas.w < 412 && trimmedCanvas.h < 915, 'Save trimmed canvas to content');
		assert.equal(layer.geom, JSON.stringify(trimmedGeom), 'live paintLayer geom tracks trimmed shape');
		assert.equal(state.undoStack.length, 2, 'stroke + trim in history');
		assert.equal(ctx._rapierWatercolorUnsaved(), false, 'clean immediately after Save');

		const shared = await ctx._rapierWatercolorShare('png');
		assert.equal(shared, true, 'Share succeeds');
		assert.equal(sharedBlobs.length, 1);
		assert.deepEqual({...state.recipe.canvas}, trimmedCanvas, 'Share does not re-grow trimmed canvas');
		assert.deepEqual({...state.recipe.shapes[0].geom}, trimmedGeom, 'Share does not shift painting back to pre-trim coords');
		assert.equal(state.undoStack.length, 2, 'Share adds no bogus Undo step');
		assert.equal(ctx._rapierWatercolorUnsaved(), false, 'painting stays saved after Share');

		const created = await ctx.RapierControls.invoke('new');
		assert.deepEqual({...created}, {ok: true, value: true}, 'New succeeds instead of refusing as unsaved: ' + toasts.join(' | '));
		assert.equal(ctx.RapierControls.state().canUndo, false, 'New painting has nothing to undo');
		assert.equal(state.undoStack.length, 0);
		assert.equal(state.paintLayer, null);
	}

	{
		const {ctx, state} = makeWaterSaveEnv({cx: 44, cy: 39, canvasW: 412, canvasH: 915});
		assert.equal(await ctx._rapierWatercolorSave(), true);
		assert.equal(state.undoStack.length, 2);
		assert.equal(ctx._rapierWatercolorUnsaved(), false);

		await ctx._rapierPaintCloseLayer();
		assert.equal(state.paintLayer, null);
		assert.equal(state.undoStack.length, 2, 'closing an already-published wet Water layer adds no Undo step');
		assert.equal(ctx._rapierWatercolorUnsaved(), false, 'closing leaves painting clean');

		const created = await ctx.RapierControls.invoke('new');
		assert.deepEqual({...created}, {ok: true, value: true});
		assert.equal(ctx.RapierControls.state().canUndo, false);
	}

	{
		const {ctx, state, surface, setPixels} = makeWaterSaveEnv();
		assert.equal(await ctx._rapierWatercolorSave(), true);
		const trimmedCanvas = {...state.recipe.canvas};
		const trimmedGeom = {...state.recipe.shapes[0].geom};

		surface.revision = 2;
		setPixels(second.rgba);
		await ctx._rapierPaintFlushWet(false);
		assert.equal(state.recipe.shapes[0].raster, second.url, 'new Water revision publishes updated pixels');
		assert.deepEqual({...state.recipe.canvas}, trimmedCanvas, 'post-trim publication does not re-grow canvas');
		assert.deepEqual({...state.recipe.shapes[0].geom}, trimmedGeom, 'post-trim publication stays at shifted coordinates');
	}
});

test('Watercolor New keeps the canvas up across newDocument, refuses a blank/editor gap, and reopens straight to water paper', async () => {
	const h = harness();
	const {ctx, state} = h;
	let openDuringNew = null;
	const newArgs = [];
	let newResult = true;
	let blocked = false;
	const detached = [];
	let notified = 0;

	ctx.window = ctx;
	ctx.RapierControls = {notify: () => { notified++; }};
	ctx.RapierPlatform = {
		environment: {app: 'watercolor', id: 'ios', chrome: 'native'},
		files: {detach: async auth => { detached.push(auth); }},
	};
	ctx.RapierDocumentPort = Object.assign(Object.create(ctx.RapierDocumentPort), {
		authority: () => 'watercolor:auth-1',
		filename: () => 'Painting.svg',
		docKind: () => 'svg',
		sourceText: () => '',
		metadata: () => ({filename: 'Painting.svg', docKind: 'svg'}),
		mutationBlocked: () => blocked,
		imageInsertionTarget: () => null,
		newDocument: async name => {
			newArgs.push(name);
			openDuringNew = state.open;
			await Promise.resolve();
			return newResult;
		},
		save: async () => true,
		commitSplices: () => true,
		backHold: () => {},
	});
	ctx._rapierDrawBackupOfferSet = () => {};
	ctx._rapierDrawFinishText = () => true;
	ctx._rapierWatercolorDemo = () => false;
	ctx._rapierWatercolorApp = () => true;
	ctx._rapierWatercolorUnsaved = () => false;
	ctx._rapierWatercolorKeepsUnsaved = () => false;
	ctx._rapierDrawOpenSurface = opts => {
		state.open = true;
		state.session = (state.session || 0) + 1;
		state.tool = opts?.tool || 'water';
		state.painter = state.painterNext === true;
		state.painterNext = false;
		state.undoStack = [];
		state.redoStack = [];
	};
	ctx._rapierDrawClose = async () => { state.open = false; };

	load(ctx, 'draw/draw.js', [
		'_rapierWatercolorSaveAs',
		'_rapierWatercolorNew',
		'_rapierDrawHasPlace',
		'rapierOpenDraw',
	]);

	const openSrc = read('draw/draw.js');
	const openStart = openSrc.indexOf('function _rapierDrawOpenSurface(');
	const openEnd = openSrc.indexOf('\n// The fade a canvas', openStart);
	assert.match(openSrc.slice(openStart, openEnd), /RapierControls\?\.notify\?\.\(\)/,
		'_rapierDrawOpenSurface notifies RapierControls after rendering the canvas');

	ctx._rapierDrawOpenSurface({tool: 'water'});
	assert.equal(state.open, true);

	newResult = false;
	const failedSession = state.session;
	const refused = await ctx._rapierWatercolorNew();
	assert.equal(refused, false);
	assert.equal(openDuringNew, true, 'Draw stays open while newDocument runs');
	assert.equal(state.open, true, 'Draw stays open when newDocument returns false');
	assert.equal(state.session, failedSession, 'existing painting session is untouched when newDocument fails');
	assert.doesNotMatch(String(newArgs.at(-1) || ''), /\.md$/i, 'Watercolor New never asks for a Markdown file');

	newResult = true;
	blocked = true;
	const ok = await ctx._rapierWatercolorNew();
	assert.equal(ok, true, 'New returns true when canvas reopens');
	assert.equal(openDuringNew, true, 'Draw stays open during newDocument before replacing the surface');
	assert.equal(state.open, true, 'Draw reopens even if mutationBlocked() is true');
	assert.equal(state.tool, 'water');
	assert.equal(state.painter, true, 'reopened Watercolor canvas keeps painter mode');
	assert.equal(state.undoStack.length, 0);

	ctx._rapierWatercolorSave = async () => true;
	await ctx._rapierWatercolorSaveAs();
	assert.deepEqual(detached, ['watercolor:auth-1']);
});

test('Watercolor Save via export formats (Layers .ora, PNG, JPEG, JPEG XL) marks painting saved so Share and New leave nothing to undo', async () => {
	const pw = 40, ph = 30;
	const rgba = new Uint8Array(pw * ph * 4);
	for (let i = 0; i < rgba.length; i += 4) { rgba[i] = 32; rgba[i + 1] = 110; rgba[i + 2] = 200; rgba[i + 3] = 255; }
	const rasterUrl = 'data:image/png;base64,' + Buffer.from(encodePNG(rgba, pw, ph)).toString('base64');

	function makeExportEnv({downloadOutcome = true, nativeChrome = true, canvasW = 375, canvasH = 667} = {}) {
		const {ctx, state} = makeCropEnv();
		let backupClears = 0;
		let backHolds = 0;
		const publishedDirty = [];
		const exported = [];
		const sharedBlobs = [];
		const toasts = [];
		let docName = '';

		ctx._rapierWatercolorApp = () => true;
		ctx._rapierWatercolorDemo = () => false;
		ctx._rapierPaints = () => true;
		ctx._rapierPaintStartPainter = async () => ({});
		ctx._rapierDrawReplayEnd = () => {};
		ctx._rapierDrawFinishText = () => true;
		ctx._rapierDrawLoadFonts = async () => {};
		ctx._rapierBgPaperSnapshot = async () => null;
		ctx._rapierDrawEffectStills = async recipe => recipe;
		ctx._rapierDrawEffectsFlush = () => null;
		ctx._rapierPainterSVG = async recipe => _rapierDrawBuildSVG(recipe);
		ctx._rapierPainterLayers = async () => ({W: pw, H: ph, layers: [], merged: new Uint8Array(pw * ph * 4)});
		ctx._rapierPainterPNG = async () => encodePNG(rgba, pw, ph);
		ctx._rapierPainterORA = async () => new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
		ctx._rapierPainterJPEG = async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
		ctx._rapierPngSoftware = bytes => bytes;
		ctx._rapierPaintKeepAsJXL = async () => [];
		ctx._rapierDrawRemember = () => {};
		ctx._rapierDrawRemembered = key => key === 'jxlQuality' ? 'lossless' : true;
		ctx.RapierEmbeddedImages = {codec: async () => new Uint8Array([0xff, 0x0a])};
		ctx._rapierWaterAdoptPaper = () => {};
		ctx._rapierWaterSession = () => 'ws-export';
		ctx._rapierWaterReset = () => { state.waterAction = null; };
		ctx._rapierWatercolorDemoSync = () => {};
		ctx._rapierDrawBackupOfferSet = () => {};
		ctx._rapierDrawBackupClear = async () => { backupClears++; return true; };
		ctx._rapierDrawBackupPublished = () => {};
		ctx._rapierDrawBackupRelease = async () => {};
		ctx._rapierDrawBackupHere = () => false;
		ctx._rapierDrawCancelGesture = () => {};
		ctx._rapierDrawCloseLabelInput = () => {};
		ctx._rapierDrawFontFacesClear = () => {};
		ctx._rapierDrawLiquidStop = () => {};
		ctx._rapierDrawCopierStop = () => {};
		ctx._rapierDrawLiquidResume = async () => {};
		ctx._rapierDrawToastHome = () => {};
		ctx._rapierDrawUpdateHandles = () => {};
		ctx._rapierDrawUpdateMenu = () => {};
		ctx._rapierDrawSettingsInset = () => 0;
		ctx._rapierDrawRenderHistory = () => { ctx.RapierControls?.notify?.(); };
		ctx._rapierDrawTextDefaults = () => ({});
		ctx._rapierDrawSetSelection = () => {};
		ctx._rapierDrawSelection = () => [];
		ctx._rapierPaintSyncPaper = () => {};
		ctx._rapierPaintShowLive = () => {};
		ctx._rapierPaintUpdateStrip = () => {};
		ctx._rapierPaintPNG = createPaintPNGCodec();
		ctx._rapierPaintRasterBudget = () => 8 * 1024 * 1024;
		ctx._rapierExportOutcome = res => res === true || res?.confirmed === true ? true : res === false ? false : null;
		ctx._download = async (blob, name) => {
			exported.push({name, type: blob.type, size: blob.size});
			return typeof downloadOutcome === 'function' ? await downloadOutcome(blob, name) : downloadOutcome;
		};
		ctx.Blob = Blob;
		ctx.Uint8Array = Uint8Array;
		ctx.Uint8ClampedArray = Uint8ClampedArray;
		ctx.Promise = Promise;
		ctx.Worker = undefined;
		ctx.setTimeout = setTimeout;
		ctx.clearTimeout = clearTimeout;
		ctx.requestAnimationFrame = fn => setTimeout(fn, 0);
		ctx.cancelAnimationFrame = id => clearTimeout(id);
		ctx.showToast = msg => toasts.push(String(msg));
		ctx.window = ctx;
		ctx.RapierPlatform = {
			environment: {id: 'ios', app: 'watercolor', chrome: nativeChrome ? 'native' : 'page', native: true, store: false},
			host: {
				share: async (blob, filename, mime) => { sharedBlobs.push({filename, mime, size: blob.size}); return true; },
				publishDirty: dirty => { publishedDirty.push(!!dirty); },
			},
			files: {},
		};
		ctx.RapierDocumentPort = Object.assign(Object.create(ctx.RapierDocumentPort), {
			filename: () => docName,
			docKind: () => 'ora',
			metadata: () => ({filename: docName, docKind: 'ora'}),
			sourceText: () => '',
			rootId: () => 'r1',
			mutationBlocked: () => false,
			imageInsertionTarget: () => null,
			backHold: () => { backHolds++; },
			newDocument: async name => { docName = name; return true; },
		});

		load(ctx, 'draw/draw.js', [
			'RAPIER_WATERCOLOR_JXL_QUALITIES',
			'_rapierWatercolorJxlEncodeOptions',
			'_rapierDrawShapeById',
			'_rapierWatercolorUnsaved',
			'_rapierWatercolorKeepsUnsaved',
			'_rapierWatercolorShare',
			'_rapierWatercolorExport',
			'_rapierWatercolorNew',
		]);
		load(ctx, 'draw/paint-tool.js', [
			'_rapierPaintFlushRevision',
			'_rapierPaintPendingStroke',
			'_rapierPaintPendingStrokeOwed',
			'_rapierPaintFlushWet',
			'_rapierPaintSettleOverflow',
			'_rapierPaintCommit',
			'_rapierPaintCloseLayer',
			'_rapierPaintEncodeRevision',
			'_rapierPaintDrainRevisions',
			'_rapierPaintGeomOf',
			'_rapierPaintWaterReplay',
		]);
		ctx._rapierDrawClose = async () => {
			const settled = ctx._rapierPaintSettleOverflow();
			if (settled) await settled;
			const closed = ctx._rapierPaintCloseLayer();
			if (closed) await closed;
			state.open = false;
			state.session = (state.session || 0) + 1;
			state.openSnapshot = null;
		};
		vm.runInContext(read('draw/controls.js'), ctx);

		ctx._rapierDrawOpenSurface({tool: 'water'});
		state.recipe.canvas = {w: canvasW, h: canvasH};
		state.openSnapshot = ctx._rapierDrawHistoryRecipe();

		const origin = [-56, -56];
		const cx = 188, cy = 334;
		const box = {
			x0: Math.round(cx - pw / 2 - origin[0]),
			y0: Math.round(cy - ph / 2 - origin[1]),
			x1: Math.round(cx + pw / 2 - origin[0]) - 1,
			y1: Math.round(cy + ph / 2 - origin[1]) - 1,
		};
		const surface = {
			id: 'surf-exp',
			width: canvasW + 112,
			height: canvasH + 112,
			settled: true,
			failure: null,
			wetState: {tick: 2},
			_wetWork: false,
			revision: 1,
			bounds: () => ({...box}),
			sync: async () => {},
			finishWetWork: () => {},
			waterSheet: () => ({id: 'sh-exp', width: canvasW + 112, height: canvasH + 112, offset: [0, 0], scale: 1, toothOX: 0, toothOY: 0, options: {mode: 'water', paper: 'cold-press'}}),
			readBounds: async () => ({
				box: {...box},
				meta: {revision: surface.revision, width: surface.width, height: surface.height, toothOX: 0, toothOY: 0},
				pixels: {width: pw, height: ph, data: new Uint8Array(rgba)},
				waterReplay: null,
				waterSheet: surface.waterSheet(),
			}),
		};
		const shape = {
			id: 's1', stroke: null, recognized: 'paint', asDrawn: false, brush: 'ink', style: null,
			geom: {cx, cy, w: pw, h: ph},
			raster: rasterUrl,
			paint: {px: [pw, ph], scale: 1, brush: 'water/round', mode: 'water', paper: 'cold-press'},
		};
		const step1 = ctx._rapierDrawSnapshot();
		state.recipe.shapes.push(shape);
		ctx._rapierDrawSealHistory();
		state.paintLayer = {
			mode: 'water',
			session: state.session,
			surface,
			scale: 1,
			origin: origin.slice(),
			frame: null,
			id: 's1',
			raster: rasterUrl,
			geom: JSON.stringify(shape.geom),
			brushId: 'water/round',
			waterPaper: 'cold-press',
			published: {revision: 1, raster: rasterUrl},
			checkpoint: {revision: 1, raster: rasterUrl},
			flipStroke: {entry: step1},
			dryRaf: 0,
			dryFinishing: true,
		};

		return {
			ctx,
			state,
			exported,
			sharedBlobs,
			toasts,
			publishedDirty,
			get backupClears() { return backupClears; },
			get backHolds() { return backHolds; },
		};
	}

	for (const [format, expectedName] of [
		['ora', 'Painting.ora'],
		['png', 'Painting.png'],
		['jpeg', 'Painting.jpg'],
		['jxl:lossless', 'Painting.jxl'],
	]) {
		const env = makeExportEnv();
		const before = env.ctx.RapierControls.state();
		assert.equal(before.canUndo, true);
		assert.equal(before.dirty, true);
		assert.equal(before.values.layerCount, 2);

		const saved = await env.ctx.RapierControls.invoke('export', format);
		assert.deepEqual({...saved}, {ok: true, value: format});
		assert.equal(env.exported.at(-1)?.name, expectedName);
		assert.equal(env.ctx._rapierWatercolorUnsaved(), false);
		assert.equal(env.ctx.RapierControls.state().dirty, false);
		assert.equal(env.backupClears, 1);
		assert.ok(env.backHolds >= 1);
		assert.equal(env.publishedDirty.at(-1), false);

		const shared = await env.ctx.RapierControls.invoke('share', 'png');
		assert.deepEqual({...shared}, {ok: true, value: true});
		assert.equal(env.sharedBlobs.length, 1);
		assert.equal(env.ctx._rapierWatercolorUnsaved(), false);

		const created = await env.ctx.RapierControls.invoke('new');
		assert.deepEqual({...created}, {ok: true, value: true});
		const after = env.ctx.RapierControls.state();
		assert.equal(after.canUndo, false);
		assert.equal(after.dirty, false);
		assert.equal(after.values.layerCount, 0);
		assert.deepEqual(JSON.parse(after.values.layersJson), []);
		assert.equal(env.state.undoStack.length, 0);
		assert.equal(env.state.paintLayer, null);
		assert.equal(env.state.recipe.shapes.length, 0);
	}

	{
		const env = makeExportEnv({downloadOutcome: false});
		const saved = await env.ctx.RapierControls.invoke('export', 'ora');
		assert.deepEqual({...saved}, {ok: false, reason: 'cancelled'});
		assert.equal(env.ctx._rapierWatercolorUnsaved(), true);
		assert.equal(env.ctx.RapierControls.state().dirty, true);
		assert.equal(env.backupClears, 0);

		const created = await env.ctx.RapierControls.invoke('new');
		assert.deepEqual({...created}, {ok: false, reason: 'unsaved'});
		assert.equal(env.ctx.RapierControls.state().canUndo, true);
		assert.equal(env.ctx.RapierControls.state().values.layerCount, 2);
	}

	{
		const env = makeExportEnv();
		const saved = await env.ctx.RapierControls.invoke('export', 'ora');
		assert.deepEqual({...saved}, {ok: true, value: 'ora'});
		assert.equal(env.ctx._rapierWatercolorUnsaved(), false);

		env.ctx._rapierDrawSnapshot();
		env.state.recipe.shapes.push({
			id: 's2', stroke: null, recognized: 'rect', asDrawn: false, brush: 'ink', style: 'solid',
			geom: {cx: 80, cy: 80, w: 30, h: 20}, seed: 2,
		});
		env.ctx._rapierDrawSealHistory();
		assert.equal(env.ctx._rapierWatercolorUnsaved(), true);

		const created = await env.ctx.RapierControls.invoke('new');
		assert.deepEqual({...created}, {ok: false, reason: 'unsaved'});
		assert.equal(env.ctx.RapierControls.state().canUndo, true);
	}
});
