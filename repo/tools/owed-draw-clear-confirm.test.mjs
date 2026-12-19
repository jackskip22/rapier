// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {declarations} from './check-satellite-support.mjs';

const DRAW_SOURCE = readFileSync(new URL('../draw/draw.js', import.meta.url), 'utf8');

function createDrawClearHarness({confirmReply = true, skipPromptMutation = false} = {}) {
	let extracted = declarations(DRAW_SOURCE, [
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
	if (skipPromptMutation) {
		extracted = extracted.replace(
			'if (!_rapierDrawClearExits() && !_rapierDrawCanvasBlank()) {',
			'if (false) {',
		);
	}
	const clearButton = {isConnected: true, textContent: 'Clear'};
	const surface = {
		contains: node => node === clearButton,
		querySelector: sel => sel === '[data-draw-act="clear"]' ? clearButton : null,
	};
	const initialRecipe = {
		shapes: [
			{id: 'paint-1', recognized: 'paint', paint: {mode: 'water'}, raster: 'data:image/png;base64,AAAA'},
			{id: 'stroke-1', recognized: 'ink', ink: '#121212'},
		],
	};
	const state = {
		now: () => Date.now(),
		open: true,
		session: 1,
		finishing: false,
		tool: 'water',
		surface,
		clearButton,
		recipe: structuredClone(initialRecipe),
		undoStack: [],
		redoStack: [],
	};
	const prompts = [];
	RapierLedger.initDrawingLedgerState(state, state.recipe);
	const context = vm.createContext({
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
		_rapierDrawRenderAll() { context._rapierDrawSetClearWord(); },
		_rapierDrawSealHistory() {},
		_rapierDrawLoadFonts: () => Promise.resolve(),
		_rapierDrawHumanChanged() {},
		_rapierDrawBackupTouch() {},
		showToast() {},
		rapierConfirm: async opts => {
			prompts.push(opts);
			return typeof confirmReply === 'function' ? confirmReply(opts) : confirmReply;
		},
	});
	vm.runInContext(extracted, context);
	return {state, prompts, clearButton, context};
}

function assertClearAsksAndUndoRestores(harnessFactory) {
	return (async () => {
		const cancelled = harnessFactory({confirmReply: false});
		await cancelled.context._rapierDrawRequestClear();
		assert.equal(cancelled.prompts.length, 1, 'Clear must ask before clearing a painting');
		assert.equal(cancelled.prompts[0].title, 'Clear the painting?');
		assert.equal(cancelled.prompts[0].message, 'Undo brings it back.');
		assert.equal(cancelled.prompts[0].confirmLabel, 'Clear');
		assert.equal(cancelled.prompts[0].destructive, true);
		assert.equal(cancelled.state.recipe.shapes.length, 2, 'Cancel keeps every shape on the canvas');
		assert.equal(cancelled.state.undoStack.length, 0);

		const confirmed = harnessFactory({confirmReply: true});
		await confirmed.context._rapierDrawRequestClear();
		assert.equal(confirmed.prompts.length, 1, 'Clear asks once before clearing');
		assert.equal(confirmed.state.recipe.shapes.length, 0, 'Confirming Clear empties the painting');
		assert.equal(confirmed.state.undoStack.length, 1, 'Clearing records one Undo snapshot');
		assert.equal(confirmed.clearButton.textContent, 'Clear', 'Emptied session keeps Clear so Undo stays reachable');

		await confirmed.context._rapierDrawUndo(false);
		assert.equal(confirmed.state.recipe.shapes.length, 2, 'Undo restores all cleared painting layers and strokes');
		assert.deepEqual(confirmed.state.recipe.shapes.map(s => s.id), ['paint-1', 'stroke-1']);
	})();
}

test('Clear in Rapier draw asks before clearing a painting and Undo brings it back', async () => {
	await assertClearAsksAndUndoRestores(opts => createDrawClearHarness(opts));
});

test('negative control: breaking the confirmation guard fails the Clear check', async () => {
	await assert.rejects(
		assertClearAsksAndUndoRestores(opts => createDrawClearHarness({...opts, skipPromptMutation: true})),
		/Clear must ask before clearing a painting/,
	);
});
