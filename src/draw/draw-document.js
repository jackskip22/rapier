// SPDX-License-Identifier: AGPL-3.0-only

function _rapierDrawContext() {
	const state = _rapierDrawState;
	let recipe = _rapierDrawSettledRecipe(), recipeUnavailable;
	if (!recipe) return null;
	const settled = recipe;
	for (const ticket of state.agentQueue || []) {
		const next = _rapierDrawMergeAgentRecipe(recipe, ticket.options.recipeBefore, ticket.options.recipeAfter || ticket.options.sourceRecipeAfter);
		if (!next) { recipeUnavailable = 'drawing_conflict'; recipe = settled; break; }
		recipe = next;
	}
	if (!state.agentContextSnapshot || !_rapierDrawSameRecipe(state.agentContextSnapshot, recipe)) {
		state.agentSurfaceGeneration = (state.agentSurfaceGeneration || 0) + 1;
		state.agentContextSnapshot = _rapierDrawHistoryRecipe(recipe);
	}
	if (state.humanChangePending && !_rapierDrawBusy().human) {
		state.humanChangePending = false;
		state.drawingEventSequence = (state.drawingEventSequence || 0) + 1;
		state.drawingEvent = {sequence: state.drawingEventSequence, kind: 'human', session: state.agentSession, surfaceGeneration: state.agentSurfaceGeneration};
	}
	const editing = state.editing, record = editing && globalThis.RapierDocumentPort.imageRecord(editing.blockId, editing.imageIndex);
	const position = editing?.position;
	const bound = record && Number.isSafeInteger(position) && state.heldRoot === globalThis.RapierDocumentPort.rootId();
	const occurrence = bound ? { start: position, end: position + (record.image.tokenEnd ?? record.image.end) - record.image.start,
		position, asset: String(editing.asset || ''), reference: String(editing.asset || ''), blockId: String(editing.blockId), imageIndex: editing.imageIndex } : null;
	const selectedObjects = (state.selection || []).filter(id => recipe.shapes.some(shape => shape.id === id));
	const layer = recipe.shapes.find(shape => shape.id === state.paintChosenId && shape.recognized === 'paint' && !shape.locked) ||
		recipe.shapes.slice().reverse().find(shape => shape.recognized === 'paint' && !shape.locked && shape.raster);
	const frame = layer && typeof _rapierPaintTargetFrame === 'function' ? _rapierPaintTargetFrame(layer) : null;
	const v = state.view || { x: 0, y: 0, k: 1 }, base = state.viewBase || recipe.canvas;
	const visible = { x: v.x, y: v.y, width: base.w / v.k, height: base.h / v.k };
	let selection = null;
	if (selectedObjects.length && typeof _rapierDrawSelectionBox === 'function') {
		const box = _rapierDrawSelectionBox(recipe, selectedObjects);
		if (box) selection = { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY };
	}
	const registry = (globalThis.RapierDrawBrushes?.RAPIER_PAINT_BRUSHES || []).filter(entry => entry.selectable !== false);
	const own = typeof _rapierPaintOwnBrushes === 'function' ? _rapierPaintOwnBrushes() : [];
	const vectorTargets = recipe.shapes.filter(shape => selectedObjects.includes(shape.id));
	const vectorSets = vectorTargets.map(shape => shape.locked || ['paint', 'text', 'ornament'].includes(shape.recognized) ? [] :
		_rapierDrawBrushesFor(_rapierDrawShapePaintsInk(shape, recipe) ? 'ink' : shape.recognized, shape.stroke != null));
	const vector = vectorSets.length ? vectorSets[0].filter(id => vectorSets.every(rows => rows.includes(id))) : _rapierDrawBrushesFor(state.tool === 'shape' ? state.shapeKind : 'ink');
	const matrix = state.svgRoot?.getScreenCTM?.();
	return { open: true, session: state.agentSession, occurrence,
		assetGeneration: bound && record.image.destination ? _rapierDrawAssetGeneration(record.image.destination) : null,
		surfaceGeneration: state.agentSurfaceGeneration, ...(recipeUnavailable ? {recipeUnavailable} : {recipe}), selectedObjects,
		paintTarget: layer ? { id: layer.id, mode: layer.paint?.mode || 'paint', paper: layer.paint?.paper || null, pixels: layer.paint?.px?.slice() || null, transform: frame, locked: !!layer.locked } : null,
		bounds: { canvas: {x: 0, y: 0, width: recipe.canvas.w, height: recipe.canvas.h}, visible, selection },
		transform: { pan: {x: v.x, y: v.y}, zoom: v.k,
			canvasToScreen: matrix ? {a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f} : null },
		busy: _rapierDrawBusy(), tool: state.tool,
		brushes: { vector,
			paint: registry.concat(own).map(row => ({id: row.id, name: row.name})),
			water: globalThis.RapierWatercolorOrder.watercolorBrushesOrdered(globalThis.RapierDrawWater.WATER_BRUSHES).map(row => ({id:row.id,name:row.name})),
			current: { ...(state.tool === 'water' ? {water:structuredClone(Object.fromEntries(['brush','tool','pigment','paper','size','water','load','strength','angle','follow'].map(key => [key,_rapierWaterState()[key]])))} : {}), paint: state.paintBrush || null, width: state.nib, size: state.paintSize, strength: state.paintStrength, angle: state.paintHead?.angle, follow: state.paintHead?.follow } },
		limits: { shapes: 8192, strokes: 8192, patchOperations: 128, pointsPerStroke: 16384, points: 524288,
			canvasEdge: 65536, rasterBytes: RAPIER_DRAW_RASTER_MAX, labelUnits: RAPIER_DRAW_LABEL_MAX },
		event: state.drawingEvent?.session === state.agentSession ? {...state.drawingEvent} : null,
		receipts: (state.agentReceipts || []).map(row => ({ ...row })) };
}
function _rapierDrawCanQueuePatch(envelope) {
	const asset = _rapierDrawEditingAsset({ allowBusy: true });
	if (!asset || !envelope?.asset || asset.toLowerCase() !== String(envelope.asset).toLowerCase()) return false;
	const context = _rapierDrawContext(), occurrence = envelope.occurrence;
	if (!context?.occurrence || !occurrence || occurrence.start !== context.occurrence.start || occurrence.end !== context.occurrence.end) return false;
	if (envelope.session != null && String(envelope.session) !== context.session) return false;
	if (envelope.surfaceGeneration != null && (!Number.isSafeInteger(envelope.surfaceGeneration) || envelope.surfaceGeneration > context.surfaceGeneration)) return false;
	if (envelope.assetGeneration != null && envelope.assetGeneration !== context.assetGeneration) return false;
	const prepared = _rapierDrawAdmitAgentPatch(envelope.patch, envelope);
	if (!prepared) return false;
	try {
		const assets = globalThis.RapierImageAssets, saved = assets.documentAssets(globalThis.RapierDocumentPort.sourceText()).assets.get(assets.normalizeLabel(asset));
		const recipe = saved && _rapierDrawReadRecipeFromSVGText(new TextDecoder().decode(assets.decodeDataImage(saved.url)));
		return !!recipe && _rapierDrawHistoryEqual(recipe, prepared.sourceRecipeBefore);
	} catch (_) { return false; }
}
function _rapierDrawHeldRanges() {
	const state = _rapierDrawState;
	if (!state.open) return [];
	if (state.finishing || state.heldRoot !== globalThis.RapierDocumentPort.rootId()) return null;
	if (state.notes?.fresh) return [];
	const spans = globalThis.RapierDocumentPort.blockSpans();
	const block = id => { const span = spans.get(id); return span ? [{ start: span.start, end: span.end }] : null; };
	if (state.editing) return block(state.editing.blockId);
	const target = state.insertTarget || {}, at = target.sourceSplit || target.sourceSelection;
	if (at) return [{ start: at.start, end: at.end }];
	return target.afterId != null ? block(target.afterId) : [];
}
function _rapierDrawMoveRanges(ranges, splices) {
	const moved = ranges.map(range => ({ ...range }));
	for (const row of splices) {
		const from = row.pos, to = row.pos + row.removed.length, delta = row.inserted.length - row.removed.length;
		for (const range of moved) {
			if (from <= range.end && to >= range.start) return null;
			if (to < range.start) { range.start += delta; range.end += delta; }
		}
	}
	return moved;
}
function _rapierDrawFollow(splices) {
	const state = _rapierDrawState, target = state.insertTarget;
	if (!state.open) return;
	if (state.editing) {
		const editing = state.editing;
		let position = editing.position;
		if (!Number.isSafeInteger(position)) return;
		for (const row of splices) {
			if (position < row.pos) continue;
			if (position >= row.pos + row.removed.length) position += row.inserted.length - row.removed.length;
			else if (position !== row.pos || !row.inserted.startsWith('![')) {
				state.editing = { ...editing, blockId: null, imageIndex: null, position: null };
				return;
			}
		}
		const spans = globalThis.RapierDocumentPort.blockSpans();
		const block = globalThis.RapierDocumentPort.blocks().find(row => { const span = spans.get(row.id); return span && span.start <= position && position < span.end; });
		const image = block && _rapierRenderModule('render')._rapierScanMarkdownImages(block.raw).find(row => spans.get(block.id).start + row.start === position);
		if (!image || globalThis.RapierDocumentPort.sourceText().slice(position, position + image.end - image.start) !== block.raw.slice(image.start, image.end)) {
			state.editing = { ...editing, blockId: null, imageIndex: null, position: null }; return;
		}
		const assets = globalThis.RapierImageAssets, renamed = assets.normalizeLabel(image.reference || '') !== assets.normalizeLabel(editing.asset || '');
		state.editing = { ...editing, blockId: block.id, imageIndex: image.renderIndex, position,
			title: _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(image.altSource).alt),
			...(renamed ? { sourceUrl: assets.documentAssets(globalThis.RapierDocumentPort.sourceText()).assets.get(assets.normalizeLabel(image.reference || ''))?.url, sourceHash: undefined } : {}) };
	}
	const form = !state.editing && target ? (target.sourceSplit ? 'sourceSplit' : target.sourceSelection ? 'sourceSelection' : '') : '';
	if (form) {
		const range = _rapierDrawMoveRanges([target[form]], splices)?.[0];
		if (!range) return;
		state.insertTarget = { ...target, [form]: Object.freeze({ ...target[form], start: range.start, end: range.end }) };
	}
	state.heldRoot = globalThis.RapierDocumentPort.rootId();
}
async function _rapierDrawPresentCommitted(intent, {current, onReceipt, signal} = {}) {
	const state = _rapierDrawState, options = {...intent, onReceipt};
	const refuse = reason => _rapierDrawAgentReceipt(options, 'unavailable', reason);
	const stamp = String(intent?.remoteTransactionId || intent?.transactionId || '');
	if (!stamp) return refuse('drawing_transaction_missing');
	const prior = state.agentReceipts?.find(row => row.transactionId === stamp && row.documentId === String(intent.documentId || globalThis.RapierDocumentPort.authority()));
	if (prior && (prior.status !== 'unavailable' && prior.status !== 'presentation_deferred' ||
		prior.status === 'unavailable' && prior.reason !== 'drawing_not_open' ||
		state.agentQueue?.some(row => String(row.options.remoteTransactionId || row.options.transactionId || '') === stamp))) {
		if (typeof onReceipt === 'function') {
			if (['replaying', 'deferred'].includes(prior.presentation?.status)) (state.agentReceiptObservers ||= new Map()).set(stamp, onReceipt);
			try { onReceipt(structuredClone(prior)); } catch (_) {}
		}
		return structuredClone(prior);
	}
	if (typeof current !== 'function' || !current() || signal?.aborted) {
		_rapierDrawInviteFor(intent);
		return refuse('drawing_navigation_changed');
	}
	const position = intent.occurrence?.start, end = intent.occurrence?.end, assets = globalThis.RapierImageAssets;
	if (!Number.isSafeInteger(position) || !Number.isSafeInteger(end) || end <= position || !intent.reference) return refuse('drawing_occurrence_changed');
	const source = globalThis.RapierDocumentPort.sourceText(), root = globalThis.RapierDocumentPort.rootId(), spans = globalThis.RapierDocumentPort.blockSpans();
	const block = globalThis.RapierDocumentPort.blocks().find(row => {const span = spans.get(row.id); return span && span.start <= position && position < span.end;});
	const image = block && _rapierRenderModule('render')._rapierScanMarkdownImages(block.raw).find(row => spans.get(block.id).start + row.start === position &&
		spans.get(block.id).start + (row.tokenEnd ?? row.end) === end);
	if (!image || assets.normalizeLabel(image.reference || '') !== assets.normalizeLabel(intent.reference) ||
		source.slice(position, end) !== block.raw.slice(image.start, image.tokenEnd ?? image.end)) return refuse('drawing_occurrence_changed');
	const asset = assets.documentAssets(source).assets.get(assets.normalizeLabel(intent.reference));
	if (!asset || intent.assetGeneration && intent.assetGeneration !== _rapierDrawAssetGeneration(asset.url)) return refuse('drawing_material_changed');
	let recipe;
	try { recipe = _rapierDrawReadRecipeFromSVGText(new TextDecoder().decode(assets.decodeDataImage(asset.url))); } catch (_) {}
	if (!recipe) return refuse('drawing_recipe_invalid');
	let prepared = null;
	if (intent.drawingPatch) {
		prepared = _rapierDrawAdmitAgentPatch(intent.drawingPatch.patch, intent.drawingPatch);
		const same = value => ({...value, nib: value.nib ?? RAPIER_DRAW_NIB_DEFAULT, smooth: value.smooth ?? RAPIER_DRAW_SMOOTH_DEFAULT});
		if (!prepared || !_rapierDrawHistoryEqual(same(prepared.sourceRecipeAfter), same(recipe))) return refuse('drawing_material_changed');
	}
	if (state.open) {
		if (prepared) return _rapierDrawAgentPatch(intent.drawingPatch.patch, {...options, ...intent.drawingPatch,
			transactionId: intent.transactionId, documentId: intent.documentId, committedReference: intent.reference,
			committedPosition: position, onReceipt});
		if (state.editing?.position !== position || assets.normalizeLabel(state.editing?.asset || '') !== assets.normalizeLabel(intent.reference)) return refuse('another_drawing_open');
		if (_rapierDrawBusy().human || state.replay) return _rapierDrawAgentReceipt(options, 'presentation_deferred', 'drawing_busy');
		return _rapierDrawAgentReceipt(options, 'incorporated');
	}
	const painting = recipe.shapes.some(shape => shape.recognized === 'paint');
	if (intent.presentation?.open !== true || painting) _rapierDrawInviteFor(intent);
	if (intent.presentation?.open !== true) return refuse('drawing_not_open');
	if (painting) return _rapierDrawAgentReceipt({...options, presentationSession: 'document'}, 'incorporated', undefined, 'skipped');
	const editing = {blockId: block.id, imageIndex: image.renderIndex,
		title: _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(image.altSource).alt), asset: intent.reference, sourceUrl: asset.url};
	if (!_rapierAgentFollowing()) {
		void _rapierAgentInvite('drawing', {go: () => {
			if (state.open || globalThis.RapierDocumentPort.sourceText() !== source) { _rapierAgentInviteToBlockNow(block.id); return; }
			_rapierDrawOpenSurface({recipe, editing, notes: _rapierDrawInANote()});
		}});
		return _rapierDrawAgentReceipt({...options, presentationSession: 'document'}, 'incorporated', 'person_invited', 'skipped');
	}
	const opened = await new Promise(resolve => {
		const abort = () => resolve(false);
		signal?.addEventListener('abort', abort, {once: true});
		const done = value => {signal?.removeEventListener('abort', abort); resolve(value);};
		_rapierDrawOpenSurface({recipe, editing, notes: _rapierDrawInANote(), onReady: done});
	});
	if (!opened || !current() || signal?.aborted || root !== globalThis.RapierDocumentPort.rootId() || globalThis.RapierDocumentPort.sourceText() !== source) return refuse('drawing_navigation_changed');
	if (_rapierDrawBusy().human) return _rapierDrawAgentReceipt(options, 'presentation_deferred', 'drawing_busy');
	if (intent.presentation?.replay !== true) return _rapierDrawAgentReceipt(options, 'incorporated');
	const finalRecipe = state.recipe, empty = prepared?.recipeBefore || {...finalRecipe, strokes: [], shapes: []};
	state.recipe = empty;
	let playing;
	try { playing = _rapierDrawReplayPatch(intent.drawingPatch?.patch || {add: finalRecipe.shapes}, {...intent, presentationOnly: true, recipeBefore: empty, recipeAfter: finalRecipe}); }
	catch (_) { state.recipe = finalRecipe; _rapierDrawRenderAll(); return refuse('drawing_presentation_failed'); }
	if (!playing) { state.recipe = finalRecipe; _rapierDrawRenderAll(); }
	return _rapierDrawAgentReceipt(options, 'incorporated', undefined, playing ? 'replaying' : 'completed');
}
function _rapierDrawInviteFor(intent) {
	try {
		const position = intent.occurrence?.start, spans = globalThis.RapierDocumentPort.blockSpans(), assets = globalThis.RapierImageAssets;
		const block = Number.isSafeInteger(position) && globalThis.RapierDocumentPort.blocks().find(row => {const span = spans.get(row.id); return span && span.start <= position && position < span.end;});
		if (!block) return;
		const asset = assets.documentAssets(globalThis.RapierDocumentPort.sourceText()).assets.get(assets.normalizeLabel(intent.reference || ''));
		const recipe = asset && _rapierDrawReadRecipeFromSVGText(new TextDecoder().decode(assets.decodeDataImage(asset.url)));
		_rapierAgentInviteToBlock(recipe?.shapes?.some(shape => shape.recognized === 'paint') ? 'painting' : 'drawing', block.id);
	} catch (_) {}
}
function _rapierDrawAgentPatch(patch, options = {}) {
	const state = _rapierDrawState, stamp = String(options.remoteTransactionId || options.transactionId || '');
	const prior = stamp && state.agentReceipts?.find(row => row.transactionId === stamp);
	if (prior) {
		if (typeof options.onReceipt === 'function') {
			if (['replaying', 'deferred'].includes(prior.presentation?.status)) (state.agentReceiptObservers ||= new Map()).set(stamp, options.onReceipt);
			try { options.onReceipt(structuredClone(prior)); } catch (_) {}
		}
		return structuredClone(prior);
	}
	const asset = String(options.asset || ''), open = _rapierDrawEditingAsset({allowBusy: true});
	const unavailable = reason => _rapierDrawAgentReceipt(options, 'unavailable', reason);
	if (options.session != null && options.session !== state.agentSession) return unavailable('draw_session_changed');
	if (!asset || !open || asset.toLowerCase() !== open.toLowerCase()) return unavailable('drawing_not_open');
	const record = globalThis.RapierDocumentPort.imageRecord(state.editing.blockId, state.editing.imageIndex), assets = globalThis.RapierImageAssets;
	if (!record || !options.reference || assets.normalizeLabel(record.image.reference || '') !== assets.normalizeLabel(options.committedReference || options.reference) ||
		(options.committedPosition != null && state.editing.position !== options.committedPosition)) return unavailable('drawing_occurrence_changed');
	const prepared = _rapierDrawAdmitAgentPatch(patch, {...options, sourceRecipeBefore: options.sourceRecipeBefore || _rapierDrawRestoreRecipe(state.openSnapshot)});
	if (!prepared) return unavailable('drawing_recipe_invalid');
	const {sourceRecipeBefore, recipeBefore, sourceRecipeAfter, recipeAfter} = prepared;
	const baseline = recipe => ({...recipe, smooth: recipe.smooth ?? RAPIER_DRAW_SMOOTH_DEFAULT, nib: recipe.nib ?? RAPIER_DRAW_NIB_DEFAULT});
	const savedBefore = _rapierDrawHistoryRecipe(baseline(sourceRecipeBefore)), savedAfter = _rapierDrawHistoryRecipe(baseline(sourceRecipeAfter));
	const ticket = { session: state.session, patch: _rapierDrawHistoryCopy(patch), options: { ...options,
		sourceRecipeBefore, recipeBefore, sourceRecipeAfter, recipeAfter, savedBefore, savedAfter } };
	const queue = state.agentQueue || (state.agentQueue = []), last = queue.at(-1), same = _rapierDrawHistoryEqual;
	const reversed = options.undo === true && last && same(last.options.recipeBefore, recipeAfter) &&
		same(last.options.recipeAfter, recipeBefore) && same(last.options.sourceRecipeBefore, sourceRecipeAfter) && same(last.options.sourceRecipeAfter, sourceRecipeBefore);
	if (reversed) { queue.pop(); _rapierDrawAgentReceipt(last.options, 'incorporated', 'reversed_before_presentation'); }
	else queue.push(ticket);
	state.editing = { ...state.editing, asset: String(options.reference) };
	state.openSnapshot = savedAfter;
	_rapierDrawAgentReceipt(options, reversed ? 'incorporated' : 'presentation_deferred', reversed ? 'reversed_before_presentation' : 'drawing_busy');
	_rapierDrawBackupTouch();
	_rapierDrawDrainAgentPatches();
	_rapierDrawScheduleAgentPatches();
	return { ...state.agentReceipts.find(row => row.transactionId === stamp) };
}
function _rapierDrawLand(label, frames = 180, settled) {
	if (!label) return settled?.(false);
	(document.hidden ? cb => setTimeout(cb, 50) : requestAnimationFrame)(() => {
		const img = [...document.querySelectorAll('#editor-blocks img[data-rapier-asset]')].find(el => String(el.getAttribute('data-rapier-asset')).toLowerCase() === String(label).toLowerCase());
		if (img?.dataset.rapierAssetState !== 'ready') { if (frames > 1) _rapierDrawLand(label, frames - 1, settled); else settled?.(false); return; }
		settled?.(true);
		let box = img.getBoundingClientRect();
		if (box.bottom <= 0 || box.top >= innerHeight) { img.scrollIntoView({ block: 'center', behavior: 'instant' }); box = img.getBoundingClientRect(); }
		if (!_rapierDrawStill() && box.bottom > 0 && box.top < innerHeight && box.width) _rapierDrawPlay(img, 'land');
	});
}
function _rapierDrawNextName() { return _rapierDrawNextAssetName(globalThis.RapierImageAssets.documentAssets(globalThis.RapierDocumentPort.sourceText()).assets.values()); }
function _rapierDrawShowCloseOnFailure() { _rapierDrawSetCloseVisible(true); }
function _rapierDrawPlacement(recipe, editing, svgText, stageWidth = recipe?.canvas?.w) {
	if (editing) return '';
	if (globalThis.RapierDocumentPort.plainLayout()) return '';
	const canvasWidth = stageWidth ?? recipe?.canvas?.w, drawn = /\swidth="([0-9.]+)"/.exec(svgText || '');
	if (!(canvasWidth > 0) || !drawn) return '';
	const inkWidth = Number(drawn[1]);
	if (!(inkWidth <= canvasWidth * RAPIER_DRAW_INLINE_SHARE)) return '';
	const width = Math.round(_rapierDrawClamp(inkWidth / (canvasWidth * RAPIER_DRAW_COLUMN_SHARE) * 100, RAPIER_DRAW_WIDTH_MIN, RAPIER_DRAW_WIDTH_MAX));
	return ' <!--md-layout:v1 width=' + width + '%-->';
}
async function _rapierDrawRemoveEditedEmpty(editing) {
	const record = globalThis.RapierDocumentPort.imageRecord(editing.blockId, editing.imageIndex);
	const span = record && globalThis.RapierDocumentPort.blockSpans().get(record.block.id);
	if (!span) throw new Error('Drawing not found.');
	const source = globalThis.RapierDocumentPort.sourceText(), start = span.start + record.image.start, end = span.start + record.image.end;
	if (!(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end >= start && end <= source.length)) {
		throw new Error('Drawing not found.');
	}
	const splices = [{ pos: start, removed: source.slice(start, end), inserted: '' }];
	if (!await globalThis.RapierDocumentPort.commitSourceProjection(splices, 'document.remove-image')) throw new Error('Document changed. Try again.');
}
const _rapierDrawHeldHistory = new Map(), _rapierDrawHistoryKey = text => text.replace(/ href="data:[^"]*"/g, '');
function _rapierDrawHoldHistory(text, ledger) {
	const key = _rapierDrawHistoryKey(text);
	_rapierDrawHeldHistory.delete(key);
	if (ledger?.format !== 'rapier-ledger/2' || !ledger.records.length) return;
	_rapierDrawHeldHistory.set(key, {ledger, rasters: globalThis.RapierLedger.drawingLedgerRasters(ledger)});
	if (_rapierDrawHeldHistory.size > 8) _rapierDrawHeldHistory.delete(_rapierDrawHeldHistory.keys().next().value);
}
function _rapierDrawFinishIdle(asset, sources) {
	const embedded = globalThis.RapierEmbeddedImages;
	if (!sources?.size || !embedded?.canFinishLater?.() || typeof globalThis.RapierDrawAgentPaint?.createPaintRecompressor !== 'function') return Promise.resolve('kept');
	return embedded.finishLater({
		asset, title: asset.title, optional: true,
		busy: () => _rapierDrawState.open || !!_rapierDrawState.paintSetting || !!_rapierDrawState.finishing,
		persist: async stamp => {
			if (!globalThis.RapierDocumentPort.stampIsCurrent(stamp)) return false;
			if (globalThis.RapierDocumentPort.notesOwnTheDocument()) {
				const receipt = await _rapierNotesFlush();
				return globalThis.RapierDocumentPort.stampIsCurrent(receipt) && globalThis.RapierDocumentPort.stampIsCurrent(stamp);
			}
			return (globalThis.RAPIER_APPS_HOST === true ? await globalThis.RapierMcpApp?.flush()
				: await globalThis.RapierDocumentPort.flush({snapshot: true, durable: true})) === true && globalThis.RapierDocumentPort.stampIsCurrent(stamp);
		},
		final: async (_, work) => {
			const pause = async () => { await new Promise(resolve => setTimeout(resolve, 0)); work.signal.throwIfAborted(); };
			await pause();
			const text = new TextDecoder().decode(asset.bytes);
			let next = text, verifier;
			try {
				for (const [raster, source] of sources) {
					await pause();
					if (!next.includes('href="' + raster + '"')) continue;
					verifier ||= globalThis.RapierDrawAgentPaint.createPaintRecompressor({signal: work.signal, encode: (pixels, options, work) => embedded.codec('encode', pixels, options, work)});
					if (!verifier) return null;
					const fresh = await verifier.recompress(raster, source);
					await pause();
					if (fresh) next = next.replaceAll('href="' + raster + '"', 'href="' + fresh + '"');
				}
				return next === text ? null : next;
			} finally { verifier?.close(); }
		},
	});
}
async function _rapierDrawFinishWith(row) {
	const state = _rapierDrawState;
	_rapierDrawReplayEnd();
	const waitingSession = state.session, pending = _rapierPaintPendingStroke();
	if (pending) { await pending; if (!state.open || state.session !== waitingSession || state.finishing) return; }
	try { const settled = _rapierPaintSettleOverflow(); if (settled) await settled; }
	catch (error) { _rapierDrawShowCloseOnFailure(); showToast('Couldn’t save the painting. It’s still open.', 'error', null, error); return; }
	if (!state.open || state.session !== waitingSession || state.finishing) return;
	const effects = state.effectsPendingChange && _rapierDrawEffectsFlush();
	if (effects) { await effects; if (!state.open || state.session !== waitingSession || state.finishing) return; }
	if (state.agentQueue?.length) { _rapierDrawDrainAgentPatches(true); _rapierDrawReplayEnd(); }
	if (!state.finishHandoff && state.editing && !_rapierDrawChangedSinceOpen()) { void _rapierDrawBackupClear(); _rapierDrawClose(); return; }
	const empty = !_rapierDrawHasContent(state.recipe);
	if (empty && !state.editing && !state.finishHandoff) { void _rapierDrawBackupClear(); _rapierDrawClose(); return; }
	const session = state.session, sameSession = () => state.session === session, notes = state.notes;
	let editing = state.editing;
	let insertTarget = state.insertTarget, loadToken = globalThis.RapierDocumentPort.loadToken();
	state.finishing = true; state.surface.setAttribute('aria-busy', 'true');
	if (state.surface.contains(document.activeElement)) state.svgRoot.focus({preventScroll: true});
	srAnnounce('Saving drawing');
	for (const control of state.surface.querySelectorAll(':is(button:not(.rapier-dial),input,textarea,select):not(#toast-root *)')) control.disabled = true;
	_rapierDrawRenderHistory();
	let completed = false;
	const controller = new AbortController();
	const keeping = (work, cancel = true) => { if (row) { row.cancel = cancel ? () => controller.abort() : null; row.set(null); } return _rapierDrawWhileKeeping(work, controller, row); };
	const given = () => { if (controller.signal.aborted) throw Object.assign(new Error('Saving canceled'), { code: 'DRAW_KEEP_GIVEN_UP' }); };
	const refreshHandoff = handoff => {
		const editing = state.editing, source = globalThis.RapierDocumentPort.sourceText();
		if (!handoff.bound || !globalThis.RapierDocumentPort.stampSharesDocument(handoff.documentStamp) || !editing ||
			!Number.isSafeInteger(editing.position) || state.heldRoot !== globalThis.RapierDocumentPort.rootId()) return false;
		const record = globalThis.RapierDocumentPort.imageRecord(editing.blockId, editing.imageIndex), span = record && globalThis.RapierDocumentPort.blockSpans().get(record.block.id);
		if (!span || span.start + record.image.start !== editing.position ||
			source.slice(editing.position, editing.position + record.image.end - record.image.start) !== record.block.raw.slice(record.image.start, record.image.end)) return false;
		const assets = globalThis.RapierImageAssets, reference = record.image.reference || '';
		const url = assets.documentAssets(source).assets.get(assets.normalizeLabel(reference))?.url || record.image.destination || null;
		if (!handoff.sourceUrl || url !== handoff.sourceUrl) return false;
		handoff.stamp = Object.freeze(globalThis.RapierDocumentPort.stamp()); handoff.reference = reference;
		return true;
	};
	const keep = async handoff => {
		const belongs = () => sameSession() && state.open && globalThis.RapierDocumentPort.stampSharesDocument(handoff.documentStamp);
		if (!belongs() || !handoff.stamp || (!globalThis.RapierDocumentPort.stampIsCurrent(handoff.stamp) && !refreshHandoff(handoff))) throw new Error('Document changed. Try Done again.');
		let kept;
		if (globalThis.RapierDocumentPort.notesOwnTheDocument()) {
			const noteId = (notes => notes?.index?.notes[notes.current]?.id)(typeof _rapierNotes === 'object' ? _rapierNotes : null);
			const currentNote = () => typeof _rapierNotes === 'object' && !!noteId && _rapierNotes.index?.notes[_rapierNotes.current]?.id === noteId &&
				!_rapierNotes.returnRefused && _rapierNotesDocumentBound();
			if (!currentNote()) throw new Error('The note is not ready to keep the drawing');
			const receipt = await _rapierNotesFlush();
			kept = currentNote() && globalThis.RapierDocumentPort.stampIsCurrent(receipt);
			if (kept) handoff.stamp = receipt;
		} else {
			kept = (globalThis.RAPIER_APPS_HOST === true
				? await globalThis.RapierMcpApp?.flush()
				: await globalThis.RapierDocumentPort.flush({snapshot: true, durable: true})) === true &&
				(globalThis.RapierDocumentPort.stampIsCurrent(handoff.stamp) || refreshHandoff(handoff));
		}
		const verb = globalThis.RapierPlatform?.environment.native === true ? 'save' : 'download';
		if (!belongs()) throw new Error('Document changed. Try Done again.');
		if (!kept && typeof _rapierPersistenceRuntime === 'object' && _rapierPersistenceRuntime.recoveryHeld)
			throw new Error('Saving is paused for the saved draft. Recover it, then try Done again, or ' + verb + ' the drawing.');
		const same = _rapierDrawSameRecipe(handoff.recipe);
		if (same) handoff.recovery = _rapierDrawBackupTicket() || handoff.recovery;
		if (kept) void _rapierDrawBackupClear(handoff.recovery);
		if (!same) return;
		state.finishHandoff = null;
		await _rapierDrawClose({ landed: true });
		if (!kept && !state.open) {
			showToast('Drawing added. Not saved yet.', 'info');
			const landedHere = () => globalThis.RapierDocumentPort.stampSharesDocument(handoff.documentStamp) &&
				(handoff.sourceUrl ? globalThis.RapierDocumentPort.sourceText().includes(handoff.sourceUrl) : !handoff.reference);
			if (landedHere()) {
				const captured = Object.freeze(globalThis.RapierDocumentPort.stamp());
				const save = async () => globalThis.RAPIER_APPS_HOST === true ? await globalThis.RapierMcpApp?.flush() === true
					: globalThis.RapierDocumentPort.notesOwnTheDocument() ? globalThis.RapierDocumentPort.stampIsCurrent(await _rapierNotesFlush())
					: await globalThis.RapierDocumentPort.flush({snapshot: true, durable: true}) === true;
				setTimeout(() => void save().then(ok => { if (ok && globalThis.RapierDocumentPort.stampIsCurrent(captured) && landedHere()) void _rapierDrawBackupClear(handoff.recovery); }, () => {}), 2000);
			}
		}
		if (state.open || state.session !== session + 1 || !globalThis.RapierDocumentPort.stampSharesDocument(handoff.documentStamp)) return;
		completed = true;
		srAnnounce(handoff.reference ? 'Drawing saved' : 'Drawing removed');
		if (handoff.reference && row) { row.handed = true; row.set(null); }
		if (handoff.reference) _rapierDrawLand(handoff.reference, 180, ready => { if (ready) row?.set(1); row?.end(); });
		else row?.set(1);
		if (handoff.notes && handoff.newDrawing) _rapierDrawReadyForWords(handoff.reference);
		if (handoff.asset) void _rapierDrawFinishIdle(handoff.asset, handoff.idleSources);
	};
	try {
		if (state.finishHandoff && _rapierDrawSameRecipe(state.finishHandoff.recipe)) { await keep(state.finishHandoff); return; }
		if (state.finishHandoff && !refreshHandoff(state.finishHandoff)) throw new Error('Its place in the document is gone. ' + (globalThis.RapierPlatform?.environment.native === true ? 'Save' : 'Download') + ' it.');
		if (notes?.fresh && notes.ready) {
			notes.write?.();
			const ok = await notes.ready;
			if (!sameSession() || !state.open) return;
			if (!ok) {
				const choice = await rapierConfirm({ title: 'couldn’t save the note', message: (globalThis.RapierPlatform?.environment.native === true ? 'Save' : 'Download') + ' the drawing as a file?', confirmLabel: globalThis.RapierPlatform?.environment.native === true ? 'Save' : 'Download' });
				if (!sameSession() || !state.open) return;
				if (choice === true) await _rapierDrawDownload(session);
				return;
			}
			insertTarget = _rapierDrawLineTarget(); loadToken = globalThis.RapierDocumentPort.loadToken();
		}
		const deadline = Date.now() + 650;
		while (globalThis.RapierDocumentPort.mutationBlocked(false) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 40));
		if (globalThis.RapierDocumentPort.mutationBlocked(false)) throw new Error('Still working. Try Done again.');
		editing = state.editing;
		if (!notes?.fresh) {
			insertTarget = state.insertTarget;
			if (!editing && state.heldRoot !== globalThis.RapierDocumentPort.rootId()) insertTarget = _rapierDrawLineTarget();
		}
		if (empty) {
			const recovery = _rapierDrawBackupTicket(), drawn = _rapierDrawHistoryRecipe(), documentStamp = Object.freeze(globalThis.RapierDocumentPort.stamp());
			await _rapierDrawRemoveEditedEmpty(editing);
			if (!sameSession() || !state.open) return;
			const handoff = state.finishHandoff = { recovery, recipe: drawn, documentStamp, notes, bound: false,
				stamp: globalThis.RapierDocumentPort.stampSharesDocument(documentStamp) ? Object.freeze(globalThis.RapierDocumentPort.stamp()) : null };
			await keep(handoff);
			return;
		}
		await _rapierDrawLoadFonts(state.recipe, session);
		if (!state.open || !sameSession()) return;
		const placementWidth = state.recipe?.canvas?.w;
		if (typeof _rapierDrawTrimCanvasToContent === 'function') _rapierDrawTrimCanvasToContent();
		const drawn = _rapierDrawHistoryRecipe(), recovery = _rapierDrawBackupTicket();
		let recipe = _rapierDrawRestoreRecipe(drawn);
		const stamp = Object.freeze(globalThis.RapierDocumentPort.stamp());
		recipe.tool = state.tool;
		const paperImage = await _rapierBgPaperSnapshot(recipe);
		if (!state.open || !sameSession()) return;
		const idleSources = new Map(state.paintFastSources || []);
		if (typeof _rapierPaintKeepAsJXL === 'function') {
			try {
				await keeping(work => _rapierPaintKeepAsJXL(recipe, false, null, {...work, sources: idleSources, fast: true}));
			} catch (error) {
				if (error?.code === 'DRAW_KEEP_GIVEN_UP') throw error;
				console.warn('[rapier] paint keep', error);
			}
		}
		if (!_rapierDrawAdmitRecipe(recipe)) {
			await _rapierDrawTooLarge(session);
			return;
		}
		recipe = await _rapierDrawEffectStills(recipe, keeping);
		if (!state.open || !sameSession()) return;
		if (row) { row.cancel = null; row.set(null); }
		given();
		let svgText = await _rapierPainterSVG(recipe, undefined, {paperImage});
		given();
		if (!svgText) throw new Error('Couldn’t prepare the drawing.');
		let svgBytes = new TextEncoder().encode(svgText);
		if (svgBytes.length > _rapierDrawAssetBudget() && (typeof _rapierDefaultImageProfile !== 'function' || _rapierDefaultImageProfile() === 'jxl')) {
			const before = svgBytes.length;
			row?.set(null);
			if (!await _rapierPaintReencodeQuality95(recipe)) {
				await _rapierDrawTooLarge(session);
				return;
			}
			await _rapierDrawLiquidStills(recipe);
			if (globalThis.RapierDrawRefraction.hasRefraction(recipe)) recipe = await keeping(work => globalThis.RapierDrawRefraction.prepare(recipe, {...work, displayRaster: url => _rapierPaintShownAs.get(url)}), false);
			const smallerText = await _rapierPainterSVG(recipe, undefined, {paperImage}), smallerBytes = new TextEncoder().encode(smallerText);
			given();
			if (smallerBytes.length > _rapierDrawAssetBudget()) {
				await _rapierDrawTooLarge(session);
				return;
			}
			if (!await _rapierPaintOfferQuality95(before, smallerBytes.length)) {
				await _rapierDrawTooLarge(session);
				return;
			}
			svgText = smallerText; svgBytes = smallerBytes;
		}
		if (svgBytes.length > _rapierDrawAssetBudget()) {
			await _rapierDrawTooLarge(session);
			return;
		}
		const assetTitle = editing?.title || _rapierDrawNextName();
		given();
		let alt;
		const inserted = await globalThis.RapierEmbeddedImages.insertDrawing(svgText, {title: assetTitle}, label => {
			if (loadToken !== globalThis.RapierDocumentPort.loadToken() || !sameSession()) throw new Error('Document changed. Try again.');
			const previousAlt = editing?.title || '', before = state.openSnapshot?.recipe;
			const generated = [before, {shapes: before?.shapes?.map(({hidden, ...shape}) => shape)}].map(made => _rapierEscapeImageAlt(_rapierDrawTextAlternative(made)));
			alt = editing && previousAlt && !generated.includes(_rapierEscapeImageAlt(previousAlt)) ? previousAlt : _rapierDrawTextAlternative(recipe, notes?.alt || 'Drawing');
			const raw = '![' + _rapierEscapeImageAlt(alt) + '][' + label + ']' + (notes ? '' : _rapierDrawPlacement(recipe, editing, svgText, placementWidth));
			const target = editing ? { replaceImage: { blockId: editing.blockId, imageIndex: editing.imageIndex } } : insertTarget || {};
			given();
			return {raw, target, stamp};
		});
		if (!inserted?.committed) throw new Error('Document changed. Try again.');
		const asset = inserted.asset;
		_rapierDrawHoldHistory(new TextDecoder().decode(asset.bytes), state.ledger);
		if (!sameSession() || !state.open) return;
		const occurrence = inserted.occurrence;
		const handoff = state.finishHandoff = { recovery, recipe: drawn, documentStamp: inserted.documentStamp, stamp: inserted.stamp,
			notes, bound: !!occurrence, reference: occurrence?.reference, sourceUrl: occurrence?.sourceUrl, newDrawing: !editing, asset, idleSources };
		if (occurrence && sameSession() && globalThis.RapierDocumentPort.stampSharesDocument(inserted.documentStamp)) {
			state.editing = { ...occurrence, asset: occurrence.reference, title: alt };
			state.openSnapshot = drawn; state.heldRoot = globalThis.RapierDocumentPort.rootId();
		}
		await keep(handoff);
	} catch (error) {
		if (error?.code === 'DRAW_KEEP_GIVEN_UP') { if (sameSession()) showToast('Saving canceled', 'info'); }
		else if (sameSession()) { _rapierDrawShowCloseOnFailure(); showToast(state.finishHandoff ? 'Couldn’t save the drawing.' : 'Couldn’t place the drawing.', 'error', null, error); }
	} finally {
		state.finishing = false; state.surface.removeAttribute('aria-busy');
		for (const control of state.surface.querySelectorAll(':is(button:not(.rapier-dial),input,textarea,select):not(#toast-root *)')) control.disabled = false;
		_rapierDrawRenderHistory();
		if (completed) globalThis.RapierPlatform?.host?.reviewFinished?.('drawing-done');
	}
}
function _rapierDrawReadyForWords(label) {
	if (globalThis.RapierDocumentPort.readOnly() || globalThis.RapierDocumentPort.viewMode() === 'source' || globalThis.RapierDocumentPort.mutationBlocked()) return;
	const blocks = globalThis.RapierDocumentPort.blocks(), at = blocks.findIndex(row => String(row.raw || '').includes('][' + label + ']'));
	if (at < 0) return;
	if (globalThis.RapierDocumentPort.viewMode() !== 'edit' && globalThis.RapierDocumentPort?.setMode) globalThis.RapierDocumentPort.setMode('edit', { announce: false });
	const next = blocks[at + 1], id = next && !String(next.raw || '').trim() ? next.id : globalThis.RapierDocumentPort.insertBlockAfter(blocks[at].id, '', { noEdit: true });
	const line = id != null && globalThis.RapierDocumentPort.blocks().find(row => row.id === id);
	if (line && typeof _rapierNotesHeadClaim === 'function') _rapierNotesHeadClaim(id);
	const wrapper = line && document.querySelector('#editor-blocks > .block-wrapper[data-block-id="' + id + '"]');
	if (wrapper) globalThis.RapierDocumentPort.enterBlockEdit(line, wrapper, { charOffset: 0, preserveScroll: true });
}
async function _rapierDrawTooLarge(session) {
	await _rapierDrawDownload(session, true);
}
async function _rapierDrawDownload(session, fromFinish = false) {
	const state = _rapierDrawState, live = () => state.open && state.session === session;
	const check = () => { if (!live()) throw Object.assign(new Error('The drawing changed before its file was written.'), {name: 'AbortError'}); };
	if (!live()) return;
	try {
		const docBase = String(globalThis.RapierDocumentPort.filename() || 'document').replace(/\.[a-z0-9]+$/i, '') || 'document';
		const name = (state.editing?.asset || (docBase + '-drawing')) + '.svg';
		const reserve = window.RapierPlatform?.files?.prepareExportArtifact;
		const offerFreshTap = async () => {
			_rapierDrawBackupTouch();
			const kept = await _rapierDrawBackupFlush();
			if (!live()) return;
			if (!kept) { _rapierDrawShowCloseOnFailure(); showToast('Couldn’t save the file. Try Done again.', 'error'); return; }
			showToast('Too large for the document. Saving as a file.', 'info', { label: 'Download', fn: () => _rapierDrawDownload(session) });
		};
		let reserved;
		if (typeof reserve === 'function') {
			if (fromFinish && globalThis.navigator?.userActivation?.isActive === false) { await offerFreshTap(); return; }
			try { reserved = await reserve(name); }
			catch (error) {
				if (fromFinish && (error?.name === 'NotAllowedError' || error?.name === 'SecurityError')) { await offerFreshTap(); return; }
				throw error;
			}
		}
		if (reserved === null || !state.open || state.session !== session) return;
		if (fromFinish) showToast('Too large for the document. Saving as a file.', 'info');
		await _rapierDrawLoadFonts(state.recipe, session);
		if (!state.open || state.session !== session) return;
		const flushing = _rapierPaintFlushRevision(undefined, true);
		if (flushing) { await flushing; if (!state.open || state.session !== session) return; }
		let recipe = _rapierDrawRestoreRecipe(_rapierDrawHistoryRecipe());
		const recovery = _rapierDrawBackupTicket();
		const paperImage = await _rapierBgPaperSnapshot(recipe);
		if (!state.open || state.session !== session) return;
		if (typeof _rapierPaintKeepAsJXL === 'function') {
			try {
				await _rapierPaintKeepAsJXL(recipe);
			} catch (error) { console.warn('[rapier] paint keep', error); }
		}
		if (!state.open || state.session !== session) return;
		recipe = await _rapierDrawEffectStills(recipe);
		if (!state.open || state.session !== session) return;
		const svgText = await _rapierPainterSVG(recipe, undefined, {paperImage});
		check();
		if (!svgText) throw new Error('Couldn’t prepare the drawing.');
		const svgBytes = new TextEncoder().encode(svgText);
		const blob = new Blob([svgBytes], { type: 'image/svg+xml' });
		let receipt, saved;
		if (reserved) {
			receipt = await reserved(blob, {check}); saved = _rapierExportOutcome(receipt);
		} else {
			const files = window.RapierPlatform?.files;
			const exportFile = typeof files?.exportArtifact === 'function' ? files.exportArtifact : typeof files?.saveAs === 'function' ? files.saveAs : null;
			if (exportFile) {
				try { receipt = await exportFile(blob, name, {check}); saved = _rapierExportOutcome(receipt); }
				catch (error) { console.warn('[rapier] platform export failed; inline fallback was not attempted', error); saved = null; }
			} else saved = await _download(blob, name);
		}
		if (!live()) return;
		if (saved === true) {
			if (receipt?.status === 'confirmed' && receipt.confirmed === true) await _rapierDrawBackupClear(recovery);
			else {
				if (!live()) return;
				_rapierDrawBackupTouch();
				const kept = await _rapierDrawBackupFlush();
				if (!live()) return;
				if (!kept) { _rapierDrawShowCloseOnFailure(); return; }
			}
			if (state.open && state.session === session) _rapierDrawClose();
		}
		else if (saved !== false && state.open && state.session === session) { _rapierDrawShowCloseOnFailure(); showToast('Couldn’t save the file. Try Done again.', 'error'); }
	} catch (error) {
		if (state.open && state.session === session) { _rapierDrawShowCloseOnFailure(); showToast('Couldn’t save the file. Try Done again.', 'error', null, error); }
	}
}
function _rapierDrawLineTarget() {
	const target = globalThis.RapierDocumentPort.imageInsertionTarget(), spans = globalThis.RapierDocumentPort.blockSpans();
	const edge = at => ({ sourceSelection: { start: at, end: at } });
	if (target.sourceSelection) {
		const caret = target.sourceSelection.start;
		for (const span of spans.values()) if (caret >= span.start && caret <= span.end) return edge(caret === span.start ? span.start : span.end);
		return target;
	}
	const wrapper = document.querySelector('.block-wrapper--editing');
	const block = wrapper ? globalThis.RapierDocumentPort.boundBlock(wrapper) : globalThis.RapierDocumentPort.blocks().find(row => row.id === globalThis.RapierDocumentPort.lastActiveBlockId());
	const span = block && spans.get(block.id);
	if (!span) return { afterId: null };
	const split = wrapper && target.sourceSplit?.start === span.start ? target.sourceSplit : null;
	const atStart = split ? !split.before : !String(block.raw || '').trim();
	return edge(atStart ? span.start : span.end);
}
function _rapierDrawInANote() {
	if (typeof _rapierNotes === 'undefined' && !_rapierNotesPart) return null; return typeof _rapierNotesDrawFor === 'function' ? _rapierNotesDrawFor(false) : null; }
async function _rapierDrawOnPicture() {
	const blockId = _rapierImageRuntime.blockId, imageIndex = _rapierImageRuntime.imageIndex;
	const record = globalThis.RapierDocumentPort.imageRecord(blockId, imageIndex);
	const imageEl = _rapierImageRuntime.image;
	if (!record || !imageEl) { showToast('Picture not found.', 'info'); return; }
	const stamp = Object.freeze(globalThis.RapierDocumentPort.stamp());
	const sourceUrl = _rapierDrawImageDataUrl(imageEl) || imageEl.currentSrc || imageEl.getAttribute('src');
	let recipe;
	const controller = new AbortController();
	const popup = _rapierProgressOpen({still: true, label: 'Opening picture', after: 500, cancel: () => controller.abort()});
	const work = {signal: controller.signal, progress: fraction => popup.set(fraction)};
	try {
		recipe = await _rapierDrawPictureRecipe(imageEl, work);
		controller.signal.throwIfAborted();
	} catch (error) { if (error?.name !== 'AbortError') showToast(String(error?.message || error), 'error'); return; }
	finally { popup.end(); }
	if (!globalThis.RapierDocumentPort.stampIsCurrent(stamp) ||
		(_rapierDrawImageDataUrl(imageEl) || imageEl.currentSrc || imageEl.getAttribute('src')) !== sourceUrl ||
		_rapierImageRuntime.image !== imageEl || _rapierImageRuntime.blockId !== blockId || _rapierImageRuntime.imageIndex !== imageIndex) {
		showToast('Picture changed. Try again.', 'info'); return;
	}
	const currentAlt = _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).alt);
	const asset = imageEl.getAttribute('data-rapier-asset') || record.image.reference || '';
	_rapierDrawOpenSurface({recipe, keepRasters: true, editing: {blockId: record.block.id, imageIndex: record.imageIndex, title: currentAlt, asset, sourceUrl}, notes: _rapierDrawInANote()});
	globalThis.RapierDocumentPort.closeImageTools();
}
async function _rapierEditDrawing() {
	const record = globalThis.RapierDocumentPort.imageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
	const imageEl = _rapierImageRuntime.image;
	if (!record || !imageEl) { showToast('Drawing not found.', 'info'); return; }
	const drawing = _rapierDrawImageRecipe(imageEl), stamp = globalThis.RapierDocumentPort.stamp();
	if (drawing?.pending && !drawing.ready) await drawing.pending;
	if (!globalThis.RapierDocumentPort.stampIsCurrent(stamp) || _rapierImageRuntime.image !== imageEl ||
		_rapierImageRuntime.blockId !== record.block.id || _rapierImageRuntime.imageIndex !== record.imageIndex ||
		_rapierDrawImageDataUrl(imageEl) !== drawing?.url) return;
	const recipe = drawing?.recipe;
	if (drawing?.error) { showToast(drawing.error.message, 'error'); return; }
	if (!recipe) { await _rapierDrawOnPicture(); return; }

	const currentAlt = _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).alt);
	const asset = imageEl.getAttribute('data-rapier-asset') || record.image.reference || '';
	let persisted = drawing?.ledger || globalThis.RapierDrawCore?._rapierDrawRecipeLedger?.(recipe) || null;
	if (!persisted && typeof drawing?.url === 'string' && /^data:image\/svg\+xml/i.test(drawing.url)) {
		try {
			const svgSource = new TextDecoder().decode(globalThis.RapierImageAssets.decodeDataImage(drawing.url));
			persisted = _rapierDrawHeldHistory.get(_rapierDrawHistoryKey(svgSource)) || globalThis.RapierDrawCore?._rapierDrawReadLedgerFromSVGText?.(svgSource, recipe) || null;
		} catch (_) { persisted = null; }
	}
	_rapierDrawOpenSurface({ recipe, ledger: persisted?.ledger || null, rasters: persisted?.rasters || null, editing: { blockId: record.block.id, imageIndex: record.imageIndex, title: currentAlt, asset, sourceUrl: drawing.url }, notes: _rapierDrawInANote() });
	globalThis.RapierDocumentPort.closeImageTools();
}

function _rapierDrawDocumentToastHome() {
	if (typeof _rapierNotesToastHome !== 'function') return false;
	_rapierNotesToastHome(_rapierNotes.open === true);
	return true;
}
function _rapierDrawDocumentAgentNoteHome(surface) { if (typeof _rapierAgentNoteHome === 'function') _rapierAgentNoteHome(surface); }
async function _rapierDrawDocumentOpenNotes() {
	if (globalThis._rapierNeedEditorRest) await globalThis._rapierNeedEditorRest();
	await RapierParts.need('notes');
	return !!_rapierNotesPart && (await _rapierNotesPart.open(false, {unseen: true}), _rapierNotesPart.state.open);
}
globalThis.RapierDrawDocument = Object.freeze({
	toastHome: _rapierDrawDocumentToastHome, agentNoteHome: _rapierDrawDocumentAgentNoteHome, openNotes: _rapierDrawDocumentOpenNotes,
	notesNewDrawing: (...args) => _rapierNotesNewDrawing(...args),
	follow: _rapierDrawFollow, context: _rapierDrawContext, canQueuePatch: _rapierDrawCanQueuePatch, finishWith: _rapierDrawFinishWith,
	inANote: _rapierDrawInANote, lineTarget: _rapierDrawLineTarget, edit: _rapierEditDrawing, onPicture: _rapierDrawOnPicture,
});
