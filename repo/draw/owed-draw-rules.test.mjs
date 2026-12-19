// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';

const REPO = process.env.RAPIER_TEST_REPO_ROOT
	? path.resolve(process.env.RAPIER_TEST_REPO_ROOT)
	: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const RapierLedger = await import(pathToFileURL(path.join(REPO, 'kit/rapier-ledger.mjs')).href);
const {declarations} = await import(pathToFileURL(path.join(REPO, 'tools/check-satellite-support.mjs')).href);

function readRepoFile(rel) {
	return fs.readFileSync(path.join(REPO, rel), 'utf8');
}

test('Clear in Rapier draw asks before clearing a painting and Undo brings it back', async () => {
	const drawSrc = readRepoFile('draw/draw.js');
	assert.match(
		drawSrc,
		/else if \(act === 'clear'\)\s+void\s*\(_rapierDrawClearExits\(\)\s*\?[^;]*:\s*_rapierDrawRequestClear\(\)\)/,
		'Toolbar Clear action must route non-empty drawings through _rapierDrawRequestClear'
	);

	const extracted = declarations(drawSrc, [
		'_rapierDrawCanvasBlank',
		'_rapierDrawClearExits',
		'_rapierDrawSetClearWord',
		'_rapierDrawNextFrame',
		'_rapierDrawClearAll',
		'_rapierDrawRequestClear',
		'_rapierDrawEditSelection',
		'_rapierDrawUndo',
		'_rapierDrawUndoWalk',
		'_rapierDrawUndoStep',
	]);

	const runScenario = async (confirmReply) => {
		const clearButton = {isConnected: true, textContent: 'Clear'};
		const surface = {
			contains: node => node === clearButton,
			querySelector: sel => sel === '[data-draw-act="clear"]' ? clearButton : null,
		};
		const state = {
			now: () => Date.now(),
			open: true,
			session: 1,
			finishing: false,
			tool: 'water',
			surface,
			clearButton,
			recipe: {
				shapes: [
					{id: 'paint-1', recognized: 'paint', paint: {mode: 'water'}, raster: 'png-layer-1'},
					{id: 'stroke-1', recognized: 'ink', ink: '#121212'},
				],
			},
			undoStack: [],
			redoStack: [],
		};
		const prompts = [];
		RapierLedger.initDrawingLedgerState(state, state.recipe);
		const ctx = vm.createContext({
			RapierLedger,
			structuredClone,
			setTimeout,
			clearTimeout,
			requestAnimationFrame: fn => setTimeout(fn, 0),
			Promise,
			Set,
			Object,
			String,
			_rapierDrawState: state,
			_rapierWatercolorDemo: () => false,
			_rapierDrawFinishText: () => true,
			_rapierDrawReplayEnd() {},
			_rapierPaintWaterPending: () => null,
			_rapierPaintAfter: (p, fn) => p ? Promise.resolve(p).then(fn) : fn(),
			_rapierPaintFlushRevision: () => null,
			_rapierPaintPendingStroke: () => null,
			_rapierPaintSettleOverflow: () => null,
			_rapierPaintCloseLayer: () => null,
			_rapierDrawCancelGesture() {},
			_rapierDrawGroupSelection: (_recipe, ids) => ids.slice(),
			_rapierDrawEdit(recipe, ids, action) {
				if (action?.type !== 'delete') return {changed: false, ids: [], recipe};
				const drop = new Set(ids);
				return {
					changed: ids.length > 0,
					ids: [],
					recipe: {...recipe, shapes: recipe.shapes.filter(s => !drop.has(s.id))},
				};
			},
			_rapierDrawSnapshot() { return RapierLedger.drawingPushSnapshot(state, structuredClone(state.recipe)); },
			_rapierDrawHistoryRecipe: () => structuredClone(state.recipe),
			_rapierDrawRestoreRecipe: snap => structuredClone(snap),
			_rapierDrawSetSelection() {},
			_rapierDrawPaintGuides() {},
			_rapierDrawRenderAll() { ctx._rapierDrawSetClearWord(); },
			_rapierDrawSealHistory() {},
			_rapierDrawLoadFonts: () => Promise.resolve(),
			_rapierDrawHumanChanged() {},
			_rapierDrawBackupTouch() {},
			showToast() {},
			rapierConfirm: async opts => {
				prompts.push(opts);
				return confirmReply;
			},
		});
		vm.runInContext(extracted, ctx);
		return {state, prompts, clearButton, ctx};
	};

	const cancelled = await runScenario(false);
	await cancelled.ctx._rapierDrawRequestClear();
	assert.equal(cancelled.prompts.length, 1, 'Clear must ask before clearing a painting');
	assert.equal(cancelled.prompts[0].title, 'Clear the painting?');
	assert.equal(cancelled.prompts[0].message, 'Undo brings it back.');
	assert.equal(cancelled.prompts[0].confirmLabel, 'Clear');
	assert.equal(cancelled.prompts[0].destructive, true);
	assert.equal(cancelled.state.recipe.shapes.length, 2, 'Declining leaves the painting intact');

	const confirmed = await runScenario(true);
	await confirmed.ctx._rapierDrawRequestClear();
	assert.equal(confirmed.prompts.length, 1, 'Clear prompts once');
	assert.equal(confirmed.state.recipe.shapes.length, 0, 'Confirming Clear removes all shapes');
	assert.equal(confirmed.clearButton.textContent, 'Clear', 'Emptied session keeps Clear label');
	await confirmed.ctx._rapierDrawUndo(false);
	assert.deepEqual(
		confirmed.state.recipe.shapes.map(s => s.id),
		['paint-1', 'stroke-1'],
		'Undo restores the cleared painting'
	);
});

test('Draw mode opens on SVG Pen (Ink) for a first-time user in editor and Notes, then opens on the last used tool', () => {
	const drawSrc = readRepoFile('draw/draw.js');
	const extracted = declarations(drawSrc, [
		'RAPIER_DRAW_START_TOOLS',
		'RAPIER_DRAW_MEMORY',
		'_rapierDrawRemembered',
		'_rapierDrawRemember',
	]);

	const storage = new Map();
	const ctx = vm.createContext({
		Number,
		String,
		Math,
		RAPIER_DRAW_SMOOTH_DEFAULT: 50,
		RAPIER_DRAW_FRESH_NIB: 12,
		RAPIER_DRAW_NOTES_NIB: 5,
		RAPIER_DRAW_SHAPE_KINDS: [['rect', 'Box']],
		_rapierDrawClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
		_rapierDrawSmoothLevel: v => Number(v) || 50,
		_rapierDrawNibLevel: v => Number(v) || 5,
		_rapierPersonal: {rememberDrawing() {}},
		localStorage: {
			getItem: k => storage.has(k) ? storage.get(k) : null,
			setItem: (k, v) => { storage.set(k, String(v)); },
		},
	});
	vm.runInContext(extracted, ctx);

	assert.equal(ctx._rapierDrawRemembered('tool'), 'brush', 'First-time editor Draw user starts on SVG Pen (brush)');
	assert.equal(ctx._rapierDrawRemembered('notesTool'), 'brush', 'First-time Notes Draw user starts on SVG Pen (brush)');
	assert.equal(ctx._rapierDrawRemembered('penMode'), 'brush', 'First-time pen mode starts on Ink (brush)');

	storage.set('rapier:draw.tool', 'invalid-tool');
	storage.set('rapier:notes.draw.tool', 'invalid-tool');
	assert.equal(ctx._rapierDrawRemembered('tool'), 'brush', 'Invalid stored editor tool falls back to SVG Pen');
	assert.equal(ctx._rapierDrawRemembered('notesTool'), 'brush', 'Invalid stored Notes tool falls back to SVG Pen');

	ctx._rapierDrawRemember('tool', 'water');
	ctx._rapierDrawRemember('notesTool', 'paint');
	assert.equal(ctx._rapierDrawRemembered('tool'), 'water', 'Editor Draw remembers Watercolor after user selects it');
	assert.equal(ctx._rapierDrawRemembered('notesTool'), 'paint', 'Notes Draw remembers Paint after user selects it');

	assert.ok(
		drawSrc.includes("_rapierDrawRemembered(/*@notes*/state.notes ? 'notesTool' : /*@end*/'tool')"),
		'Fresh Draw session reads remembered tool for both editor and Notes'
	);
	assert.ok(
		drawSrc.includes("_rapierDrawRemember(/*@notes*/state.notes ? 'notesTool' : /*@end*/'tool', name)"),
		'_rapierDrawSetTool persists last used tool for both editor and Notes'
	);
});

test('Draw undo and redo are circular dials with turning animation everywhere', () => {
	const uiHtml = readRepoFile('editor/ui.html');
	const engineSrc = readRepoFile('editor/engine.js');
	const drawSrc = readRepoFile('draw/draw.js');
	const drawDocSrc = readRepoFile('draw/draw-document.js');
	const waterBuildSrc = readRepoFile('tools/watercolor-build.mjs') + '\n' + readRepoFile('tools/watercolor-profile.mjs');

	assert.match(uiHtml, /class="[^"]*\brapier-dial\b[^"]*"[^>]*id="btn-undo"/, '#btn-undo is a circular .rapier-dial');
	assert.match(uiHtml, /class="[^"]*\brapier-dial\b[^"]*"[^>]*id="btn-redo"/, '#btn-redo is a circular .rapier-dial');

	const extracted = [
		declarations(engineSrc, ['_rapierDialTurn']),
		declarations(drawSrc, ['_rapierDrawDialButton']),
	].join('\n');

	const animations = [];
	const makeProtoDial = (id) => ({
		id,
		className: 'icon-btn rapier-dial',
		attrs: new Map([['id', id], ['data-action', id.slice(4)], ['aria-disabled', 'false']]),
		dataset: {},
		svg: {
			isConnected: true,
			animate(frames, opts) {
				const anim = {frames, opts, cancelled: false, cancel() { this.cancelled = true; }};
				animations.push(anim);
				return anim;
			},
		},
		cloneNode() {
			return makeProtoDial(id);
		},
		removeAttribute(k) { this.attrs.delete(k); },
		getAttribute(k) { return this.attrs.get(k) ?? null; },
		setAttribute(k, v) { this.attrs.set(k, String(v)); },
		querySelector(sel) { return sel === 'svg' ? this.svg : null; },
	});

	const ctx = vm.createContext({
		Promise,
		setTimeout,
		clearTimeout,
		queueMicrotask,
		performance,
		requestAnimationFrame: fn => { fn(); return 1; },
		cancelAnimationFrame() {},
		document: {
			getElementById: id => (id === 'btn-undo' || id === 'btn-redo') ? makeProtoDial(id) : null,
		},
		matchMedia: () => ({matches: false}),
	});
	vm.runInContext(extracted, ctx);

	const undoDial = ctx._rapierDrawDialButton('undo');
	const redoDial = ctx._rapierDrawDialButton('redo');
	assert.ok(undoDial.className.includes('rapier-dial'));
	assert.ok(redoDial.className.includes('rapier-dial'));
	assert.equal(undoDial.dataset.drawAct, 'undo');
	assert.equal(redoDial.dataset.drawAct, 'redo');
	assert.equal(undoDial.attrs.has('id'), false);

	ctx._rapierDialTurn(undoDial, false, () => true);
	assert.equal(animations.at(-1).opts.duration, 420);
	assert.ok(animations.at(-1).frames.some(f => f.transform === 'rotate(-70deg)'), 'Undo dial turns counter-clockwise');

	ctx._rapierDialTurn(redoDial, true, () => true);
	assert.equal(animations.at(-1).opts.duration, 420);
	assert.ok(animations.at(-1).frames.some(f => f.transform === 'rotate(70deg)'), 'Redo dial turns clockwise');

	undoDial.setAttribute('aria-disabled', 'true');
	ctx._rapierDialTurn(undoDial, false, () => false);
	assert.equal(animations.at(-1).opts.duration, 180);
	assert.ok(animations.at(-1).frames.some(f => f.transform === 'scale(.85)'), 'Empty dial presses inward without disabled attribute');

	assert.ok(drawSrc.includes("dials.append(_rapierDrawDialButton('undo'), _rapierDrawDialButton('redo'))"), 'Draw toolbar mounts cloned circular dials');
	assert.match(drawSrc, /_rapierDialTurn\(/, 'Draw toolbar turns dials via _rapierDialTurn');
	assert.match(drawDocSrc, /:not\(\.rapier-dial\)/, 'Draw document save flow keeps .rapier-dial buttons enabled for tap animation');
	assert.ok(waterBuildSrc.includes('id="btn-undo"') && waterBuildSrc.includes('id="btn-redo"'), 'Standalone Watercolor profile copies #btn-undo and #btn-redo circular dials');
});

test('Wand mode places vertical hollow-circle wand icon right of Canvas, fills circles when active, and shows zoom bar without moving other controls', () => {
	const drawSrc = readRepoFile('draw/draw.js');
	const drawCss = readRepoFile('editor/styles/rapier-draw.css');

	assert.match(
		drawSrc,
		/wand:\s*RAPIER_DRAW_ICON_WRAP\('<circle cx="12" cy="5" r="2\.5"\/><line x1="12" y1="7\.5" x2="12" y2="16\.5"\/><circle cx="12" cy="19" r="2\.5"\/>'\)/,
		'Wand icon has vertical hollow circles top and bottom joined by a line'
	);
	assert.match(
		drawCss,
		/\.rapier-draw-wand-toggle\[aria-pressed="true"\]\s+circle\s*\{[^}]*fill:\s*currentColor/,
		'Active wand mode fills the hollow circles'
	);

	const buildSlice = drawSrc.slice(drawSrc.indexOf('function _rapierDrawBuildSurface'));
	const canvasPos = buildSlice.indexOf('data-draw-act="canvas"');
	const wandPos = buildSlice.indexOf('data-draw-act="wand"');
	const clearPos = buildSlice.indexOf('data-draw-act="clear"');
	assert.ok(canvasPos > 0 && wandPos > canvasPos && wandPos < clearPos, 'Wand button sits right after Canvas button before Clear');
	assert.doesNotMatch(drawCss, /\.rapier-draw-head-dials[^{]*wand/, 'Undo and redo dials never move in wand mode');
});

test('Wand mode phone-friendly zoom and Move control reaches the bottom 56 px of the canvas without pinch-to-zoom', () => {
	const drawSrc = readRepoFile('draw/draw.js');
	assert.match(drawSrc, /data-draw-wand-zoom[^>]*>[\s\S]*?data-draw-act="wandZoomOut"[\s\S]*?data-draw-act="wandZoomReset"[\s\S]*?data-draw-act="wandZoomIn"[\s\S]*?data-draw-act="wandMove"/, 'Wand zoom bar exposes phone-friendly -, 100%, +, and Move controls');
	assert.match(drawSrc, /state\.wand\s*&&\s*state\.wandMove/, 'Pointerdown pans camera with one finger when wandMove is active');

	const extracted = declarations(drawSrc, [
		'_rapierDrawViewTransform',
		'_rapierDrawMapPoint',
		'_rapierDrawPointerGeometry',
		'RAPIER_DRAW_WAND_OFFSET_PX',
		'_rapierDrawSurfacePoint',
		'_rapierDrawSyncWandUi',
		'_rapierDrawHandleWandAct',
	]);

	const wandBtn = {attrs: new Map([['aria-pressed', 'false']]), setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k); }};
	const moveBtn = {attrs: new Map([['aria-pressed', 'false']]), setAttribute(k, v) { this.attrs.set(k, String(v)); }, getAttribute(k) { return this.attrs.get(k); }};
	const zoomBar = {hidden: true};
	const readout = {textContent: '100%'};
	const surface = {
		querySelector(sel) {
			if (sel === '.rapier-draw-wand-toggle') return wandBtn;
			if (sel === '[data-draw-wand-zoom]') return zoomBar;
			if (sel === '[data-draw-act="wandMove"]') return moveBtn;
			if (sel === '.rapier-draw-wand-zoom-readout') return readout;
			return null;
		},
	};
	const rect = {left: 0, top: 0, width: 360, height: 600};
	const vb = {x: 0, y: 0, width: 360, height: 600};
	const view = {k: 1, x: 0, y: 0};
	const state = {
		wand: false,
		wandMove: false,
		strokeStartT: 0,
		surface,
		svgRoot: {
			getBoundingClientRect: () => rect,
			viewBox: {baseVal: vb},
		},
	};

	const ctx = vm.createContext({
		Math,
		Number,
		String,
		_rapierDrawState: state,
		_rapierDrawView: () => view,
		_rapierDrawStageRect: () => rect,
		_rapierDrawCameraMove() {},
		_rapierDrawUpdateHandles() {},
		_rapierDrawZoomAt(_cx, _cy, factor) {
			view.k *= factor;
			vb.width = 360 / view.k;
			vb.height = 600 / view.k;
			ctx._rapierDrawSyncWandUi();
		},
	});
	vm.runInContext(extracted, ctx);

	ctx._rapierDrawHandleWandAct('wand');
	assert.equal(state.wand, true);
	assert.equal(wandBtn.getAttribute('aria-pressed'), 'true');
	assert.equal(zoomBar.hidden, false);

	const unpannedBottom = ctx._rapierDrawSurfacePoint({clientX: 180, clientY: 600, pointerType: 'touch', timeStamp: 10});
	assert.equal(unpannedBottom[1], 544);

	ctx._rapierDrawHandleWandAct('wandZoomIn');
	assert.equal(readout.textContent, '125%');
	ctx._rapierDrawHandleWandAct('wandMove');
	assert.equal(state.wandMove, true);
	assert.equal(moveBtn.getAttribute('aria-pressed'), 'true');

	vb.y = 120;
	ctx._rapierDrawHandleWandAct('wandMove');
	assert.equal(state.wandMove, false);
	const pannedBottom = ctx._rapierDrawSurfacePoint({clientX: 180, clientY: 590, pointerType: 'touch', timeStamp: 20});
	assert.ok(pannedBottom[1] > 544 && pannedBottom[1] <= 600, `Expected panned touch to reach bottom 56 px (545..600), got ${pannedBottom[1]}`);

	ctx._rapierDrawHandleWandAct('wandMove');
	assert.equal(state.wandMove, true);
	ctx._rapierDrawHandleWandAct('wand');
	assert.equal(state.wand, false);
	assert.equal(state.wandMove, false);
	assert.equal(zoomBar.hidden, true);
});
