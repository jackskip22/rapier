// SPDX-License-Identifier: AGPL-3.0-only
function _rapierCompareReversed(diff) {
	return {edits: diff.edits.map(edit => ({...edit, before: edit.after, after: edit.before})), changes: diff.changes};
}

const _RAPIER_COMPARE_TIMEOUT_MS = 15000;

function _rapierCompareLineCount(text) {
	const value = String(text == null ? '' : text);
	if (!value) return 0;
	let lines = value.endsWith('\n') ? 0 : 1;
	for (let at = value.indexOf('\n'); at >= 0; at = value.indexOf('\n', at + 1)) lines++;
	return lines;
}

function _rapierCompareAdmission(currentText, incomingText) {
	const current = String(currentText == null ? '' : currentText);
	const incoming = String(incomingText == null ? '' : incomingText);
	return { same: current === incoming, oldCount: _rapierCompareLineCount(current), newCount: _rapierCompareLineCount(incoming) };
}

function _rapierCompareWorkerMain() {
	function lineOffsets(text) {
		const offsets = [0];
		for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) offsets.push(at + 1);
		return offsets;
	}
	function lineAt(offsets, at) {
		let lo = 0, hi = offsets.length;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >>> 1;
			if (offsets[mid] <= at) lo = mid; else hi = mid;
		}
		return lo + 1;
	}
	function lineCount(text) {
		return text ? lineOffsets(text).length - (text.endsWith('\n') ? 1 : 0) : 0;
	}
	function partsOf(region, side) {
		const range = region[side];
		if (!range) return [];
		const direct = side === 'before' ? region.oldParts : region.newParts;
		if (direct && direct.map(part => part.text).join('') === range.text) return direct;
		if (!region.children?.length) return [{ text: range.text,
			changed: !['equal', 'format', 'move'].includes(region.change), format: region.change === 'format' }];
		const out = [], children = region.children.filter(child => child[side]).sort((a, b) => a[side].from - b[side].from);
		let at = range.from;
		for (const child of children) {
			const span = child[side];
			if (span.from < at || span.to > range.to) continue;
			if (span.from > at) out.push({ text: range.text.slice(at - range.from, span.from - range.from), changed: false });
			out.push(...partsOf(child, side));
			at = span.to;
		}
		if (at < range.to) out.push({ text: range.text.slice(at - range.from), changed: false });
		return out;
	}
	function sliceParts(parts, from, to) {
		const out = [];
		let at = 0;
		for (const part of parts) {
			const end = at + part.text.length;
			if (end > from && at < to) out.push({ ...part, text: part.text.slice(Math.max(0, from - at), Math.min(part.text.length, to - at)) });
			at = end;
			if (at >= to) break;
		}
		return out;
	}
	function compareJob(d) {
		const before = String(d.currentText || ''), after = String(d.incomingText || '');
		const oldOffsets = lineOffsets(before), newOffsets = lineOffsets(after);
		const oldCount = lineCount(before), newCount = lineCount(after);
		if (before === after) return { status: 'same', oldCount, newCount, additions: 0, deletions: 0,
			diff: {edits: [], changes: []}, hunks: [], items: [] };
		const options = { docKind: d.docKind || 'markdown', language: d.language || '',
			from: d.from, maxWork: d.coarse ? 0 : 2000000 };
		if (!d.coarse && typeof RapierDiffStructure !== 'undefined') {
			options.structure = source => RapierDiffStructure.diffStructure(source, options);
		}
		const compared = RapierDiff.compare(before, after, options);
		if (d.regions) return { status: 'ok', diff: {edits: compared.edits, changes: compared.changes},
			regions: compared.regions.filter(region => region.changeIds?.length) };
		const hunks = [], items = [];
		let additions = 0, deletions = 0;
		const changeOf = new Map(compared.changes.map(change => [change.id, change]));
		const named = ids => {
			const owned = (ids || []).map(id => changeOf.get(id)).filter(Boolean);
			const columns = [...new Set(owned.filter(change => change.unit === 'cell' && change.name).map(change => change.name))];
			const rename = owned.length && owned.every(change => change.kind === 'rename') && compared.edits[owned[0].edits[0]];
			return { ...(columns.length ? { columns } : {}),
				...(rename ? { renamed: { from: before.slice(...rename.before), to: after.slice(...rename.after) } } : {}) };
		};
		const codeKinds = new Set(['code', 'fence', 'declaration', 'line', 'code-line', 'fence-mark']);
		function collect(region) {
			const code = d.docKind === 'code' || codeKinds.has(region.kind);
			const old = region.before, next = region.after;
			const oldStart = lineAt(oldOffsets, old ? old.from : region.beforeAnchor ?? 0);
			const newStart = lineAt(newOffsets, next ? next.from : region.afterAnchor ?? 0);
			if (region.change === 'equal') {
				if (old?.text) {
					const previous = items.at(-1);
					if (previous?.type === 'equal' && previous.code === code &&
							previous.beforeRange.to === old.from && previous.afterRange.to === next.from) {
						previous.beforeRange.to = old.to; previous.afterRange.to = next.to;
						previous.count = lineAt(oldOffsets, old.to - 1) - previous.oldStart + 1;
					} else items.push({ type: 'equal', oldStart, newStart, count: lineCount(old.text), code,
						beforeRange: {from: old.from, to: old.to}, afterRange: {from: next.from, to: next.to} });
				}
				return;
			}
			if (region.moved && region.before) {
				items.push({ type: 'moved', id: region.id, down: region.moved.down,
					oldLine: lineAt(oldOffsets, region.moved.before[0]), newLine: lineAt(newOffsets, region.moved.after[0]) });
				return;
			}
			const rows = [], moved = region.change === 'move', quiet = region.change === 'format';
			function sideRows(side, type, both = false, piece = region, pieceCode = code) {
				const range = piece[side];
				if (!range) return;
				const parts = partsOf(piece, side);
				const text = range.text, offsets = side === 'before' ? oldOffsets : newOffsets;
				const chunked = pieceCode && text.length < 65536;
				let at = 0;
				do {
					const newline = chunked ? text.indexOf('\n', at) : -1;
					const end = newline < 0 ? text.length : newline + 1;
					const visibleEnd = text.charCodeAt(end - 1) === 10 ? end - 1 : end;
					const number = lineAt(offsets, range.from + at);
					rows.push({ type, code: pieceCode, moved, formatting: quiet, showControls: d.exact === true || quiet || type.startsWith('format-'),
						oldLine: side === 'before' || both ? (both ? lineAt(oldOffsets, piece.before.from) + number - lineAt(newOffsets, piece.after.from) : number) : null,
						newLine: side === 'after' || both ? number : null,
						sourceFrom: range.from + at, sourceTo: range.from + end, side: both ? 'both' : side,
						beforeFrom: side === 'before' || both ? (both ? piece.before.from : range.from) + at : null,
						afterFrom: side === 'after' || both ? range.from + at : null,
						text: text.slice(at, visibleEnd), lineBreak: text.slice(visibleEnd, end),
						wordParts: sliceParts(parts, at, visibleEnd) });
					at = end;
				} while (at < text.length);
			}
			function show(piece, pieceCode = code) {
				pieceCode = pieceCode || codeKinds.has(piece.kind);
				if (piece.before && piece.after && piece.before.text === piece.after.text) {
					sideRows('after', moved ? 'move' : 'context', true, piece, pieceCode);
				} else {
					const format = quiet || piece.change === 'format';
					sideRows('before', format ? 'format-before' : 'remove', false, piece, pieceCode);
					sideRows('after', format ? 'format-after' : 'add', false, piece, pieceCode);
				}
			}
			if (region.pieces) for (const piece of region.pieces) {
				if (code || !piece.parts.some(part => part.changed)) { show(piece); continue; }
				const text = piece.parts.map(part => part.text).join(''), visibleEnd = text.length - text.endsWith('\n');
				rows.push({ type: 'move', code: false, moved, formatting: false, showControls: d.exact === true,
					oldLine: lineAt(oldOffsets, piece.before.from), newLine: lineAt(newOffsets, piece.after.from),
					sourceFrom: piece.after.from, sourceTo: piece.after.to, side: 'both', beforeFrom: piece.before.from, afterFrom: piece.after.from,
					text: text.slice(0, visibleEnd), lineBreak: text.slice(visibleEnd), wordParts: sliceParts(piece.parts, 0, visibleEnd) });
			}
			else show(region);
			if (code) {
				for (let at = 0; at < rows.length;) {
					if (rows[at].type !== 'context') { at++; continue; }
					let end = at + 1;
					while (end < rows.length && rows[end].type === 'context') end++;
					if (end - at > 8) {
						const hiddenRows = rows.slice(at + 3, end - 3);
						rows.splice(at + 3, hiddenRows.length, { type: 'omitted', text: hiddenRows.length + ' unchanged lines', hiddenRows });
						at += 7;
					} else at = end;
				}
			}
			if (!moved && !quiet) { additions += next ? lineCount(next.text) : 0; deletions += old ? lineCount(old.text) : 0; }
			const body = region.moved && { before: before.slice(...region.moved.before), after: after.slice(...region.moved.after) };
			const hunk = { kind: region.kind, name: region.name, change: region.change, ...named(region.changeIds),
				changeIds: region.changeIds, moved, granularity: region.granularity,
				oldStart: body ? lineAt(oldOffsets, region.moved.before[0]) : oldStart, newStart: body ? lineAt(newOffsets, region.moved.after[0]) : newStart,
				oldLines: body ? lineCount(body.before) : old ? lineCount(old.text) : 0, newLines: body ? lineCount(body.after) : next ? lineCount(next.text) : 0,
				beforeRange: old ? { from: old.from, to: old.to } : Number.isSafeInteger(region.beforeAnchor) ? { from: region.beforeAnchor, to: region.beforeAnchor } : null,
				afterRange: next ? { from: next.from, to: next.to } : Number.isSafeInteger(region.afterAnchor) ? { from: region.afterAnchor, to: region.afterAnchor } : null, rows };
			items.push({ type: 'hunk', index: hunks.length });
			hunks.push(hunk);
		}
		for (const region of compared.regions) collect(region);
		for (const item of items) if (item.type === 'moved') item.index = hunks.findIndex(hunk => hunk.moved && hunk.changeIds[0] === item.id);
		const review = (d.docKind || 'markdown') === 'markdown' ? RapierDiff.review(before, after, compared).items : null;
		return { status: 'ok', oldCount, newCount, additions, deletions, review,
			diff: {edits: compared.edits, changes: compared.changes},
			bounded: compared.bounded === true, stats: compared.stats, hunks, items };
	}
	if (arguments[0]) {
		if (!arguments[1]) return compareJob({ ...arguments[0], coarse: true });
		try { return compareJob(arguments[0]); }
		catch (error) {
			try { console.error('[rapier] comparison detail unavailable', error); } catch (_) {}
			return compareJob({ ...arguments[0], from: undefined, coarse: true });
		}
	}
	let marksHeld = null;
	self.onmessage = function (event) {
		let d = event.data || {};
		if (d.type !== 'compare') return;
		if (d.marks) {
			const full = 'currentText' in d && 'incomingText' in d;
			if (!full && (!marksHeld || d.marks.base !== marksHeld.token)) {
				self.postMessage({ type: 'compare-result', jobId: d.jobId, status: 'stale' });
				return;
			}
			const change = d.marks.change, held = marksHeld;
			const before = 'currentText' in d ? String(d.currentText || '') : held.before;
			const after = 'incomingText' in d ? String(d.incomingText || '') : change
				? held.after.slice(0, change.start) + change.inserted + held.after.slice(change.start + change.removed) : held.after;
			marksHeld = { token: d.marks.token, before, after };
			d = { ...d, currentText: before, incomingText: after };
		}
		let result;
		try { result = compareJob(d); }
		catch (error) {
			if (d.regions) { self.postMessage({ type: 'compare-result', jobId: d.jobId, status: 'error' }); return; }
			try { console.error('[rapier] comparison detail unavailable', error); } catch (_) {}
			result = compareJob({ ...d, from: undefined, coarse: true });
		}
		self.postMessage({ type: 'compare-result', jobId: d.jobId, ...result });
	};
}

function _rapierCompareCaptureView() {
	const source = document.getElementById('source-textarea');
	const sourceSelection = source ? _rapierHeavyRuntime.selection(source) : null;
	const blocks = document.getElementById('editor-blocks');
	const editingWrapper = document.querySelector('.block-wrapper--editing');
	const editDiv = editingWrapper && editingWrapper.querySelector('.block-edit');
	const selection = window.getSelection && window.getSelection();
	let editSelectionStart = null;
	let editSelectionEnd = null;
	if (editDiv && selection && selection.rangeCount) {
		const range = selection.getRangeAt(0);
		if (_rangePointInside(editDiv, range.startContainer)
				&& _rangePointInside(editDiv, range.endContainer)) {
			editSelectionStart = _charOffsetForRangePoint(editDiv, range.startContainer, range.startOffset);
			editSelectionEnd = _charOffsetForRangePoint(editDiv, range.endContainer, range.endOffset);
		}
	}
	return {
		documentGuard: Object.freeze(_rapierMutationStamp()),
		mode: String(rapier.view.mode || ''),
		blocksScrollTop: blocks ? blocks.scrollTop : 0,
		sourceScrollTop: source ? source.scrollTop : 0,
		sourceSelectionStart: sourceSelection?.start || 0,
		sourceSelectionEnd: sourceSelection?.end || 0,
		sourceSelectionDirection: sourceSelection?.direction || 'none',
		editingBlockId: editingWrapper ? parseInt(editingWrapper.dataset.blockId, 10) : null,
		editSelectionStart,
		editSelectionEnd,
	};
}

function _rapierCompareRestoreEditSelection(editDiv, start, end) {
	if (!editDiv || start == null) return;
	const startPoint = _rapierPointForTextOffset(editDiv, Math.max(0, start));
	const endPoint = _rapierPointForTextOffset(editDiv, Math.max(start, end == null ? start : end));
	try {
		const range = document.createRange();
		range.setStart(startPoint.node, startPoint.offset);
		range.setEnd(endPoint.node, endPoint.offset);
		const selection = window.getSelection();
		selection.removeAllRanges();
		selection.addRange(range);
	} catch (_) {}
}

function _rapierCompareRestoreView(snapshot) {
	if (!snapshot || !snapshot.documentGuard ||
			!_rapierMutationStampIsCurrent(snapshot.documentGuard) ||
			snapshot.mode !== String(rapier.view.mode || '')) return Promise.resolve(false);
	const restoreToken = ++rapier.view.restoreToken;
	const obligation = ++_rapierCompareRestore.token;
	const restore = new Promise(resolve => {
		const discharge = restored => {
			if (obligation === _rapierCompareRestore.token) _rapierCompareRestore.pending = null;
			resolve(restored);
		};
		const attempt = () => {
			const host = document.getElementById(
				snapshot.mode === 'source' ? 'source-textarea' : 'editor-blocks');
			if (host) void host.offsetHeight;
			if (restoreToken !== rapier.view.restoreToken ||
					!_rapierMutationStampIsCurrent(snapshot.documentGuard) ||
					snapshot.mode !== String(rapier.view.mode || '')) { discharge(false); return; }
			let restored = false;
			try {
				const blocks = document.getElementById('editor-blocks');
				const source = document.getElementById('source-textarea');
				const active = document.activeElement;
				const focusUnclaimed = !active || active === document.body || !active.isConnected;
				let restoredEdit = false;
				if (snapshot.mode === 'edit' && Number.isFinite(snapshot.editingBlockId)) {
					const wrapper = _rapierWysiwygWake(
						document.querySelector('[data-block-id="' + snapshot.editingBlockId + '"]'));
					const block = rapier.document.blocks.find(item => item.id === snapshot.editingBlockId);
					const readDiv = wrapper && wrapper.querySelector('.block-read');
					const currentEdit = wrapper && wrapper.querySelector('.block-edit');
					const focusStillOwned = focusUnclaimed || active === currentEdit || currentEdit?.contains(active);
					if (wrapper && block && readDiv && _rapierBoundBlock(wrapper) === block && focusStillOwned) {
						const editDiv = enterBlockEdit(block, wrapper);
						_rapierCompareRestoreEditSelection(
							editDiv,
							snapshot.editSelectionStart,
							snapshot.editSelectionEnd,
						);
						restoredEdit = true;
					}
				}
				if (blocks && snapshot.mode !== 'source') blocks.scrollTop = snapshot.blocksScrollTop || 0;
				if (source && snapshot.mode === 'source') {
					source.scrollTop = snapshot.sourceScrollTop || 0;
					if (focusUnclaimed || active === source) {
						try {
							_rapierFlatSelectAndReveal(snapshot.sourceSelectionStart || 0, snapshot.sourceSelectionEnd || 0, false);
							source.setSelectionRange(
								_rapierTaPos(snapshot.sourceSelectionStart || 0),
								_rapierTaPos(snapshot.sourceSelectionEnd || 0),
								snapshot.sourceSelectionDirection || 'none',
							);
						} catch (_) {}
					}
				}
				if (!restoredEdit && focusUnclaimed) {
					const home = _editorHostEl() || document.getElementById('btn-overflow');
					if (home) home.focus({ preventScroll: true });
				}
				restored = true;
			} catch (_) {
				restored = false;
			}
			discharge(restored);
		};
		setTimeout(attempt, 0);
	});
	_rapierCompareRestore.pending = restore;

	restore.cancel = () => {
		if (restoreToken === rapier.view.restoreToken) _rapierCancelViewRestore();
	};
	return restore;
}


function _rapierCompareLines(text) {
	if (!text) return [];
	const lines = String(text).split('\n');
	if (lines.length && lines.at(-1) === '') lines.pop();
	return lines;
}

async function _rapierCompareMakeWorker() {
	if ((!globalThis.RapierDiff || !globalThis.RapierDiffStructure) && typeof RapierParts !== 'undefined' && RapierParts.has('diff')) await RapierParts.need('diff');
	if (typeof globalThis._rapierAcornSource !== 'string') await RapierParts.need('acorn');
	const source = globalThis._rapierAcornSource
		+ '\n'
		+ globalThis.RapierDiffStructure.workerSource() + '\n' + globalThis.RapierDiff.workerSource()
		+ '\n;(' + _rapierCompareWorkerMain.toString() + ')();';
	const worker = globalThis.RapierWorkerExecution.createWorkerExecution({source, name: 'rapier-compare'});
	await worker.ready;
	return worker;
}

function _rapierCompareTakeWorkerLoaded() {
	const idle = _rapierCompareRuntime.idle;
	_rapierCompareRuntime.idle = null;
	return idle ? Promise.resolve(idle) : _rapierCompareMakeWorker();
}

function _rapierCompareGiveWorker(worker) {
	if (!worker) return;
	worker.onmessage = worker.onerror = null;
	if (_rapierCompareRuntime.idle) worker.terminate();
	else _rapierCompareRuntime.idle = worker;
}

function _rapierCompareOnPage(current, request, finish) {
	const chars = String(request.currentText || '').length + String(request.incomingText || '').length;
	setTimeout(() => { if (current()) finish(_rapierCompareWorkerMain(request, chars <= 262144)); }, 0);
}

function _rapierCompareCancelWorker() {
	const c = rapier.compare;
	if (_rapierCompareRuntime.timer) clearTimeout(_rapierCompareRuntime.timer);
	_rapierCompareRuntime.timer = null;
	if (_rapierCompareRuntime.worker) _rapierCompareRuntime.worker.terminate();
	_rapierCompareRuntime.worker = null;
	_rapierCompareRuntime.progress?.end();
	_rapierCompareRuntime.progress = null;
	c.running = false;
}

function _rapierCompareCloseLoaded(options = {}) {
	const c = rapier.compare;
	if (!c.active && !c.running) return;

	const snapshot = c.snapshot;
	clearTimeout(_rapierCompareRuntime.historyTimer);
	_rapierCompareRuntime.historyTimer = 0;
	_rapierCompareRuntime.references = null;
	_rapierCompareRuntime.indices = null;
	_rapierCompareRuntime.readId++;
	_rapierCompareRuntime.jobId++;
	_rapierCompareCancelWorker();
	if (_rapierCompareRuntime.resizeObserver) _rapierCompareRuntime.resizeObserver.disconnect();
	_rapierCompareRuntime.resizeObserver = null;
	if (_rapierCompareRuntime.previewCleanup) _rapierCompareRuntime.previewCleanup();
	_rapierCompareRuntime.previewCleanup = null;
	_rapierCompareRuntime.renderThrough = null;
	_rapierCompareRuntime.exact = false;
	c.active = false;
	c.running = false;
	c.lens = 'file';
	c.changeId = null;
	c.currentName = '';
	c.incomingName = '';
	c.currentText = '';
	c.incomingText = '';
	c.result = null;
	c.currentHunk = 0;
	c.snapshot = null;
	c.history = null;
	const state = document.getElementById('compare-state');
	const content = document.getElementById('compare-content');
	const names = document.getElementById('compare-summary-names');
	const counts = document.getElementById('compare-summary-counts');
	if (state) { state.dataset.visible = 'false'; state.replaceChildren(); }
	if (content) content.replaceChildren();
	if (names) names.textContent = '';
	if (counts) counts.textContent = '';
	_rapierCompareNotify();
	const restored = options.skipRestore
		? Promise.resolve(false)
		: _rapierCompareRestoreView(snapshot);
	srAnnounce('Comparison closed');
	return restored;
}

function _rapierEnsureCompareModeDom() {
	if (typeof document === 'undefined' || !document.body || document.getElementById('compare-mode')) return;
	const el = (tag, cls, id) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (id) node.id = id;
		return node;
	};
	const mode = el('section', 'compare-mode', 'compare-mode');
	mode.setAttribute('aria-label', 'file comparison');
	const summary = el('div', 'compare-summary', 'compare-summary');
	const names = el('div', 'compare-summary__names', 'compare-summary-names');
	const counts = el('div', 'compare-summary__counts', 'compare-summary-counts');
	const controls = el('div', '', 'compare-controls');
	const history = el('div', 'compare-history', 'compare-history');
	history.hidden = true;
	const seek = el('span', 'ink-seek', '');
	const track = el('span', 'ink-seek__track', '');
	track.setAttribute('aria-hidden', 'true');
	const head = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	head.setAttribute('class', 'ink-seek__head');
	head.setAttribute('viewBox', '0 0 24 24');
	head.setAttribute('aria-hidden', 'true');
	const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
	circle.setAttribute('cx', '12');
	circle.setAttribute('cy', '12');
	circle.setAttribute('r', '10');
	head.appendChild(circle);
	const input = el('input', '', 'compare-history-input');
	input.type = 'range';
	input.setAttribute('aria-label', 'version');
	input.setAttribute('min', '0');
	input.setAttribute('max', '1');
	input.setAttribute('step', '1');
	input.setAttribute('value', '0');
	input.setAttribute('aria-describedby', 'compare-history-who');
	seek.append(track, head, input);
	const hRow = el('div', 'compare-history__row', '');
	const who = el('span', 'compare-history__who', 'compare-history-who');
	const btnRestore = el('button', 'compare-state__action', 'compare-history-restore');
	btnRestore.type = 'button';
	btnRestore.dataset.action = 'compare-history-restore';
	btnRestore.textContent = 'restore';
	const btnFile = el('button', 'compare-state__action', '');
	btnFile.type = 'button';
	btnFile.dataset.action = 'compare-history-file';
	btnFile.textContent = 'choose a file';
	hRow.append(who, btnRestore, btnFile);
	history.append(seek, hRow);
	summary.append(names, counts, controls, history);
	const state = el('div', 'compare-state', 'compare-state');
	state.dataset.visible = 'false';
	const content = el('div', 'compare-content', 'compare-content');
	mode.append(summary, state, content);
	mode.addEventListener('scroll', () => {
		if (typeof _rapierScrollRuntime === 'object' && _rapierScrollRuntime.compareScroll) _rapierScrollRuntime.compareScroll();
	}, { passive: true });
	const fab = document.getElementById('scroll-fab');
	if (fab && fab.before) fab.before(mode);
	else document.body.appendChild(mode);
}

function renderCompare() {
	const refs = _rapierUi.refs;
	if (!refs) return;
	const compare = rapier.compare;
	const indices = compare.result?.status === 'ok' ? _rapierCompareRuntime.indices || (_rapierComparePart ? _rapierComparePart.units(compare.result) : []).map((_, i) => i) : [];
	const count = indices.length, current = indices.indexOf(compare.currentHunk) + 1;
	refs.compareCount.textContent = count ? current + ' / ' + count : '';
	refs.comparePrev.disabled = compare.running || !count;
	refs.compareNext.disabled = compare.running || !count;
	const mode = document.getElementById('compare-mode');
	if (mode) {
		if (compare.active) mode.setAttribute('role', 'main');
		else mode.removeAttribute('role');
	}
	renderVisibleSurfaces();
	globalThis.RapierFindPart?.renderBar();
	_rapierWebMcpSync();
	if (compare.active) dismissTransientSurfaces(false);
}

_rapierEnsureCompareModeDom();

(() => {
	function _rapierCompareBlockView(result) {
		return _rapierCompareRuntime.view === 'blocks' && Array.isArray(result?.review);
	}
	function _rapierCompareBlockNoun(block, text) {
		if (block.kind !== 'text') return block.kind === 'frontmatter' ? 'block' : block.kind;
		const lines = text.slice(block.from, block.to).split('\n', 2);
		return lines.length === 2 && lines[0].includes('|') && /^[\s|:-]+$/.test(lines[1]) && lines[1].includes('-') ? 'table' : 'paragraph';
	}
	function _rapierCompareBlockItems(result) {
		if (result.blockItems) return result.blockItems;
		let index = 0;
		return result.blockItems = result.review.map(item => item.type === 'change' ? { type: 'hunk', index: index++ } : { type: item.type, item });
	}
	function _rapierCompareBlockReferences(side) {
		const runtime = _rapierCompareRuntime, text = side === 'before' ? rapier.compare.currentText : rapier.compare.incomingText;
		const held = runtime.references?.[side];
		if (held?.text === text) return held.references;
		let references = null;
		try { references = globalThis.RapierImageAssets.parseAssets(text).references; } catch (_) {}
		runtime.references = { ...runtime.references, [side]: { text, references } };
		return references;
	}
	function _rapierCompareHoldsSentinel(source) {
		if (/[\uFDD0\uFDD1]|%ef%b7%9[01]/i.test(source)) return true;
		for (const reference of String(source).matchAll(/&#(?:[xX]([0-9A-Fa-f]+)|([0-9]+));?/g)) {
			const code = reference[1] !== undefined ? parseInt(reference[1], 16) : parseInt(reference[2], 10);
			if (code === 0xFDD0 || code === 0xFDD1) return true;
		}
		return false;
	}
	function _rapierComparePlaceMarks(box, ground) {
		const sentinel = /[﷐﷑]|%EF%B7%9[01]/i;
		for (const node of box.querySelectorAll('*')) for (const attribute of node.attributes) if (sentinel.test(attribute.value)) return false;
		const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), replaced = [];
		let inside = false;
		while (walker.nextNode()) {
			const node = walker.currentNode;
			if (!inside && !/[﷐﷑]/.test(node.data)) continue;
			const fragment = document.createDocumentFragment();
			let run = '';
			const flush = () => {
				if (!run) return;
				if (inside && run.trim()) fragment.appendChild(_rapierTextElement('span', 'compare-mark compare-mark--' + ground, run));
				else fragment.appendChild(document.createTextNode(run));
				run = '';
			};
			for (const character of node.data) {
				if (character === '﷐') { if (inside) return false; flush(); inside = true; }
				else if (character === '﷑') { if (!inside) return false; flush(); inside = false; }
				else run += character;
			}
			flush();
			replaced.push([node, fragment]);
		}
		if (inside) return false;
		for (const [node, fragment] of replaced) node.replaceWith(fragment);
		return true;
	}
	function _rapierCompareBlockMarkup(html) {
		const box = _rapierFinishSanitizedBlock(html, null, true).root;
		for (const link of box.querySelectorAll('a[href]')) link.removeAttribute('href');
		return box;
	}
	function _rapierCompareFrontmatterAsCode(source) {
		let longest = 2, run = 0;
		for (let i = 0; i < source.length; i++) {
			if (source.charCodeAt(i) === 0x60) { if (++run > longest) longest = run; }
			else run = 0;
		}
		const fence = '`'.repeat(longest + 1);
		return fence + 'text\n' + source.replace(/\n$/, '') + '\n' + fence;
	}
	function _rapierCompareBlockBody(side, block, marks = []) {
		const text = side === 'before' ? rapier.compare.currentText : rapier.compare.incomingText;
		const references = _rapierCompareBlockReferences(side), source = text.slice(block.from, block.to);
		const literal = block.kind === 'frontmatter' ? _rapierCompareFrontmatterAsCode : value => value;
		const marked = marks.length && !_rapierCompareHoldsSentinel(source) ? _rapierMarkdownPreview(literal(RapierDiff.marked(text, block, marks)), references) : null;
		let box = marked == null ? null : _rapierCompareBlockMarkup(marked);
		if (!box || !_rapierComparePlaceMarks(box, side === 'before' ? 'remove' : 'add')) {
			const html = _rapierMarkdownPreview(literal(source), references);
			box = html == null ? _rapierTextElement('div', '', source) : _rapierCompareBlockMarkup(html);
		}
		box.className = 'md-render compare-block__body';
		return box;
	}
	function _rapierCompareBlockContext(block) {
		const node = _rapierCompareBlockBody('after', block.after);
		node.classList.add('compare-block__context');
		return node;
	}
	function _rapierCompareBlockFold(item) {
		const holder = document.createElement('div');
		const button = _rapierTextElement('button', 'compare-omitted', '⋯ ' + _rapierCountNoun(item.blocks.length, 'unchanged block'));
		button.type = 'button';
		let at = 0;
		button.addEventListener('click', () => {
			const stop = Math.min(item.blocks.length, at + 40), fragment = document.createDocumentFragment();
			for (; at < stop; at++) fragment.appendChild(_rapierCompareBlockContext(item.blocks[at]));
			holder.insertBefore(fragment, button);
			if (at === item.blocks.length) button.remove();
			else button.textContent = '⋯ ' + _rapierCountNoun(item.blocks.length - at, 'more unchanged block');
		});
		holder.appendChild(button);
		return holder;
	}
	function _rapierCompareBlockLines(line) {
		return line.before == null || line.before === line.after ? 'line ' + (line.after ?? line.before)
			: line.after == null ? 'line ' + line.before : 'line ' + line.before + ' → ' + line.after;
	}

	function _rapierCompareNoun(hunk) {
		return hunk.kind === 'declaration' ? hunk.declarationKind || 'declaration' : { item: 'list item', task: 'task item', row: 'table row', fence: 'code block', 'code-line': 'code', 'fence-mark': 'code fence', gap: 'spacing' }[hunk.kind] || hunk.kind || 'section';
	}

	function _rapierCompareDescribe(hunks) {
		const groups = new Map();
		for (const [index, hunk] of hunks.entries()) {
			const noun = _rapierCompareNoun(hunk), verb = hunk.renamed ? 'renamed' : { insert: 'added', delete: 'removed', move: 'moved', format: 'reformatted' }[hunk.change] || 'changed';
			const key = noun === 'code' ? 'code change' : noun + '\u0000' + verb;
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key).push(index);
		}
		return [...groups].map(([key, indices]) => {
			const [noun, verb] = key.split('\u0000'), count = indices.length;
			const many = noun + (count === 1 || noun === 'spacing' ? '' : 's'), name = globalThis.RapierWords?.say(many) ?? many;
			return { text: { added: `${count} ${name} added`, removed: `${count} ${name} removed`, moved: `${count} ${name} moved`, renamed: `${count} ${name} renamed`,
				reformatted: `${count} ${name} reformatted`, changed: `${count} ${name} changed` }[verb] ?? _rapierCountNoun(count, noun), indices };
		});
	}

	function _rapierCompareJumpPhrase(result, indices) {
		const next = indices.find(index => index > rapier.compare.currentHunk) ?? indices[0];
		if (next && !_rapierRequireFeature('compare.full', {source: 'compare-navigation'})) return;
		if (!_rapierCompareRuntime.indices?.includes(next)) _rapierCompareFilter(result, 'all');
		_rapierCompareFocusChange(next);
	}

	function _rapierCompareSetSummary(result) {
		const names = document.getElementById('compare-summary-names');
		const counts = document.getElementById('compare-summary-counts');
		if (names) names.textContent = rapier.compare.currentName + ' → ' + rapier.compare.incomingName;
		_rapierCompareHistoryRender();
		if (!counts) return;
		if (!result || rapier.compare.running) counts.textContent = '';
		else if (result.status === 'same') counts.textContent = 'no changes';
		else if (result.additions != null && result.deletions != null) {
			const units = _rapierCompareUnits(result), sections = units.length, phrases = sections ? _rapierCompareDescribe(units) : [];
			const parts = [_rapierCountNoun(sections, 'change'), phrases, result.additions || result.deletions ? '+' + result.additions + ' / −' + result.deletions + ' lines' : '', result.bounded ? 'section detail' : ''].filter(part => part.length);
			counts.replaceChildren();
			const comma = /^(ja|zh)$/.test(globalThis.RapierWords?.language) ? '、' : ', ';
			for (const [at, part] of parts.entries()) {
				if (at) counts.append(' · ');
				if (typeof part === 'string') { counts.append(part); continue; }
				for (const [index, phrase] of part.slice(0, 4).entries()) {
					if (index) counts.append(comma);
					const button = _rapierTextElement('button', 'compare-summary__phrase', phrase.text);
					button.type = 'button';
					button.addEventListener('click', () => _rapierCompareJumpPhrase(result, phrase.indices));
					counts.append(button);
				}
				if (part.length > 4) counts.append(comma + '…');
			}
		} else counts.textContent = '';
	}

	function _rapierCompareConcern(change) {
		return ['move', 'rename', 'format'].includes(change.kind) ? change.kind : 'word';
	}

	function _rapierCompareFilter(result, concern) {
		_rapierCompareRuntime.filter = concern;
		rapier.compare.currentHunk = -1;
		_rapierCompareRenderResult(result);
	}

	function _rapierCompareControls(result, indices) {
		const controls = document.getElementById('compare-controls');
		if (!controls) return;
		controls.replaceChildren();
		const filters = _rapierTextElement('div', 'compare-state__actions');
		filters.setAttribute('role', 'group'); filters.setAttribute('aria-label', 'Filter changes');
		const kinds = new Set(result.diff.changes.map(_rapierCompareConcern));
		for (const [kind, label] of [['all', 'all'], ['move', 'moves'], ['rename', 'renames'], ['word', 'words'], ['format', 'format']]) {
			if (kind !== 'all' && !kinds.has(kind)) continue;
			const button = _rapierCompareStateAction(label, () => {
				if (kind !== 'all' && !_rapierRequireFeature('compare.full', {source: 'compare-filter'})) return;
				_rapierCompareFilter(result, kind);
				controls.querySelector('[data-concern="' + kind + '"]')?.focus({preventScroll: true});
			});
			button.dataset.concern = kind;
			button.setAttribute('aria-pressed', String(kind === _rapierCompareRuntime.filter));
			filters.appendChild(button);
		}
		controls.appendChild(filters);
		const moves = _rapierTextElement('div', 'compare-state__actions');
		moves.setAttribute('role', 'group'); moves.setAttribute('aria-label', 'Moved blocks');
		for (const [index, hunk] of _rapierCompareUnits(result).entries()) if (hunk.moved) {
			const button = _rapierCompareStateAction('moved · line ' + hunk.newStart, () => {
				if (index && !_rapierRequireFeature('compare.full', {source: 'compare-navigation'})) return;
				if (!indices.includes(index)) _rapierCompareFilter(result, 'all');
				_rapierCompareFocusChange(index).target?.focus({preventScroll: true});
			});
			button.setAttribute('aria-label', 'Moved from line ' + hunk.oldStart + ' to line ' + hunk.newStart);
			moves.appendChild(button);
		}
		if (moves.childElementCount) controls.appendChild(moves);
		const keep = _rapierTextElement('div', 'compare-state__actions');
		if (Array.isArray(result.review)) {
			const source = _rapierCompareRuntime.view === 'source';
			const view = _rapierCompareStateAction('source', () => _rapierCompareSetView(result, source ? 'blocks' : 'source'));
			view.dataset.view = 'source';
			view.setAttribute('aria-pressed', String(source));
			keep.appendChild(view);
		}
		keep.appendChild(_rapierCompareStateAction('save page', () => {
			if (_rapierCompareUnits(result).length > 1 && !_rapierRequireFeature('compare.full', {source: 'compare-save'})) return;
			void _rapierCompareSavePage(result);
		}));
		controls.appendChild(keep);
	}

	function _rapierCompareSavePage(result) {
		const c = rapier.compare, escape = value => String(value).replace(/[&<>"']/g, character =>
			({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
		const title = c.currentName + ' → ' + c.incomingName;
		const summary = document.getElementById('compare-summary-counts')?.textContent || '';
		const html = _rapierCompareBlockView(result) ? _rapierCompareReviewPage(result, title, summary, escape) : '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
			'<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + escape(title) + '</title>\n<style>\n' +
			':root { color-scheme: light dark; --bg: #fff; --text: #000; --muted: #6f6f6f; --wash: color-mix(in srgb, #12A594 18%, transparent); }\n' +
			'@media (prefers-color-scheme: dark) { :root { --bg: #000; --text: #fff; --muted: #9a9a9a; --wash: color-mix(in srgb, #12A594 34%, transparent); } }\n' +
			'body { margin: 0; padding: 32px 16px 64px; background: var(--bg); color: var(--text); font: 15px/1.6 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }\n' +
			'main { max-width: 860px; margin: 0 auto; }\n' +
			'h1 { margin: 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }\n' +
			'p { margin: 8px 0 32px; color: var(--muted); font-size: 12px; }\n' +
			'pre { margin: 0; font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }\n' +
			'del { color: var(--muted); }\nins { text-decoration: none; background: var(--wash); }\n' +
			'del.move { text-decoration: none; }\nins.move { background: color-mix(in srgb, var(--wash) 45%, transparent); }\n' +
			'</style>\n</head>\n<body>\n<main>\n<h1>' + escape(title) + '</h1>\n<p>' + escape(summary) + '</p>\n<pre>' +
			globalThis.RapierDiffHtml.toHTML(c.currentText, c.incomingText, result.diff) + '</pre>\n</main>\n</body>\n</html>\n';
		const base = String(c.incomingName || 'comparison').replace(/\.[^.]+$/, '') || 'comparison';
		return _download(new Blob([html], {type: 'text/html'}), base + ' changes.html');
	}

	function _rapierCompareReviewPage(result, title, summary, escape) {
		const root = document.createElement('div'), units = _rapierCompareUnits(result);
		for (const item of _rapierCompareBlockItems(result)) {
			if (item.type === 'same') root.appendChild(_rapierCompareBlockContext(item.item.block));
			else if (item.type === 'fold') {
				const fold = _rapierTextElement('details', 'compare-fold');
				fold.appendChild(_rapierTextElement('summary', '', '⋯ ' + _rapierCountNoun(item.item.blocks.length, 'unchanged block')));
				for (const block of item.item.blocks) fold.appendChild(_rapierCompareBlockContext(block));
				root.appendChild(fold);
			} else {
				const change = _rapierCompareRenderBlockChange(units[item.index], item.index);
				change.removeAttribute('tabindex'); delete change.dataset.current;
				root.appendChild(change);
			}
		}
		const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
		return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
			'<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>' + escape(title) + '</title>\n<style>\n' +
			':root { color-scheme: light dark; --muted: light-dark(#606060, #878787); --ground: light-dark(#f1f0ee, #121212);' +
			' --remove: color-mix(in srgb, light-dark(#c00, #ec5156) 11%, transparent); --add: color-mix(in srgb, light-dark(#188844, #45d483) 11%, transparent); }\n' +
			'body { margin: 0; padding: 32px 16px 64px; background: light-dark(#fff, #000); color: light-dark(#000, #fff); font: 17px/1.6 system-ui, sans-serif; }\n' +
			'main { max-width: 680px; margin: 0 auto; }\n' +
			'h1.title { margin: 0; font: 600 13px/1.4 ' + mono + '; overflow-wrap: anywhere; }\n' +
			'p.summary { margin: 8px 0 32px; color: var(--muted); font: 12px/1.5 ' + mono + '; }\n' +
			'.compare-hunk__label, summary { display: flex; justify-content: space-between; gap: 16px; padding: 16px 0 8px; color: var(--muted);' +
			' font: 600 11px/1.4 ' + mono + '; text-transform: uppercase; }\n' +
			'summary { display: block; list-style: none; cursor: pointer; text-transform: none; }\n' +
			'.compare-panel { margin-bottom: 8px; padding: 16px 20px; overflow-x: auto; }\n' +
			'.compare-panel--remove { background: var(--remove); }\n.compare-panel--add { background: var(--add); }\n.compare-panel--move { background: var(--ground); }\n' +
			'.compare-mark--remove { background: light-dark(color-mix(in srgb, #c00 32%, transparent), color-mix(in srgb, #ec5156 40%, transparent)); }\n' +
			'.compare-mark--add { background: light-dark(color-mix(in srgb, #188844 32%, transparent), color-mix(in srgb, #45d483 40%, transparent)); }\n' +
			'.compare-block__context { padding: 8px 0; }\n.md-render > :first-child { margin-top: 0; }\n.md-render > :last-child { margin-bottom: 0; }\n' +
			'pre { overflow-x: auto; }\ncode, pre { font-family: ' + mono + '; font-size: .9em; }\n' +
			'table { border-collapse: collapse; }\nth, td { padding: 6px 12px; border: 1px solid; text-align: left; }\nimg { max-width: 100%; }\n' +
			'</style>\n</head>\n<body>\n<main>\n<h1 class="title">' + escape(title) + '</h1>\n<p class="summary">' + escape(summary) + '</p>\n' +
			root.innerHTML + '\n</main>\n</body>\n</html>\n';
	}

	function _rapierCompareStateAction(label, handler) {
		const button = _rapierTextElement('button', 'compare-state__action', label);
		button.type = 'button';
		button.addEventListener('click', handler);
		return button;
	}

	function _rapierCompareShowState(message, details, allowChoose = true) {
		const state = document.getElementById('compare-state');
		const content = document.getElementById('compare-content');
		if (content) content.replaceChildren();
		document.getElementById('compare-controls')?.replaceChildren();
		if (!state) return;
		state.replaceChildren();
		state.dataset.visible = 'true';
		state.appendChild(_rapierTextElement('p', 'compare-state__message', message));
		if (details) state.appendChild(_rapierTextElement('p', 'compare-state__details', details));
		if (allowChoose) {
			const actions = _rapierTextElement('div', 'compare-state__actions');
			actions.appendChild(_rapierCompareStateAction('choose another file', rapierCompareChooseFile));
			actions.appendChild(_rapierCompareStateAction('close', event => globalThis.RAPIER_APPS_HOST === true ? globalThis.RapierMcpApp?.closeComparison(event) : rapierCompareClose()));
			state.appendChild(actions);
		}
	}

	function _rapierCompareAppendText(target, value, controls = false) {
		const text = String(value || '');
		if (!controls && !_rapierCompareRuntime.exact) { target.appendChild(document.createTextNode(text)); return; }
		const marks = { '\r': ['CR', 'carriage return'], '\t': ['TAB', 'tab'], '\u00a0': ['NBSP', 'no-break space'] };
		let at = 0;
		for (let index = 0; index < text.length; index++) {
			const entry = marks[text[index]];
			if (!entry) continue;
			if (index > at) target.appendChild(document.createTextNode(text.slice(at, index)));
			const mark = _rapierTextElement('span', 'compare-row__control', entry[0]);
			mark.title = entry[1];
			mark.setAttribute('aria-label', entry[1]);
			target.appendChild(mark);
			at = index + 1;
		}
		if (at < text.length) target.appendChild(document.createTextNode(text.slice(at)));
	}

	function _rapierCompareAppendWordParts(target, parts, type, controls = false) {
		if (!parts || !parts.length) return false;
		for (const part of parts) {
			const span = document.createElement('span');
			if (part.format) span.className = 'compare-word--format';
			else if (part.changed) span.className = 'compare-word--' + (part.type || type);
			_rapierCompareAppendText(span, part.text, controls);
			target.appendChild(span);
		}
		return true;
	}

	function _rapierCompareRow(row) {
		if (row.type === 'omitted') {
			const holder = document.createElement('div');
			const more = _rapierTextElement('button', 'compare-omitted', '⋯ ' + row.text);
			more.type = 'button';
			let at = 0;
			more.addEventListener('click', () => {
				const stop = Math.min(row.hiddenRows.length, at + 120), fragment = document.createDocumentFragment();
				for (; at < stop; at++) fragment.appendChild(_rapierCompareRow(row.hiddenRows[at]));
				holder.insertBefore(fragment, more);
				if (at === row.hiddenRows.length) more.remove();
				else more.textContent = '⋯ ' + (row.hiddenRows.length - at) + ' more lines';
			});
			holder.appendChild(more);
			return holder;
		}
		const line = _rapierTextElement('div', 'compare-row compare-row--' + row.type);
		const quiet = row.type.startsWith('format-');
		if (row.type === 'add') line.setAttribute('aria-label', 'added line ' + row.newLine);
		else if (row.type === 'remove') line.setAttribute('aria-label', 'removed line ' + row.oldLine);
		else if (row.type === 'context') line.setAttribute('aria-label', 'unchanged line ' + row.oldLine);
		else if (row.type === 'move') line.setAttribute('aria-label', 'moved from line ' + row.oldLine + ' to line ' + row.newLine);
		else if (quiet) line.setAttribute('aria-label', 'formatting ' + (row.type === 'format-before' ? 'before' : 'after'));
		const oldNo = _rapierTextElement('span', 'compare-row__line', row.oldLine == null ? '' : row.oldLine);
		const newNo = _rapierTextElement('span', 'compare-row__line', row.newLine == null ? '' : row.newLine);
		const op = _rapierTextElement('span', 'compare-row__op', row.type === 'add' ? '+' : row.type === 'remove' ? '−' : row.type === 'move' ? '↪' : quiet ? '≈' : '');
		const text = _rapierTextElement('span', 'compare-row__text');
		text.dir = 'auto';
		const longLine = row.code && row.text && row.text.length > 500 && !row.text.includes('\n');
		if (longLine) text.classList.add('compare-row__text--long');
		if (row.code === false) text.classList.add('compare-row__text--prose');
		const value = String(row.text || '');
		const parts = row.wordParts?.length ? row.wordParts : [{ text: value, changed: false }];
		let at = 0, partIndex = 0, partOffset = 0;
		const more = _rapierTextElement('button', 'compare-omitted compare-row__more', 'show more');
		more.type = 'button';
		const append = () => {
			let end = Math.min(value.length, at + 8192);
			if (end < value.length) {
				const cluster = new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(value).containing(end);
				end = cluster.index > at ? cluster.index : cluster.index + cluster.segment.length;
			}
			const chunk = [];
			while (at < end && partIndex < parts.length) {
				const part = parts[partIndex], count = Math.min(end - at, part.text.length - partOffset);
				chunk.push({ ...part, text: part.text.slice(partOffset, partOffset + count) });
				at += count; partOffset += count;
				if (partOffset === part.text.length) { partIndex++; partOffset = 0; }
			}
			const span = document.createElement('span');
			_rapierCompareAppendWordParts(span, chunk, row.type, row.showControls);
			text.insertBefore(span, more.parentNode === text ? more : null);
			if (at < value.length) {
				more.textContent = 'show more · ' + (value.length - at).toLocaleString() + ' characters';
				if (!more.parentNode) text.appendChild(more);
			} else more.remove();
		};
		more.addEventListener('click', append);
		append();
		if (row.showControls && row.lineBreak) {
			const ending = _rapierTextElement('span', 'compare-row__control', 'LF');
			ending.setAttribute('aria-label', 'line feed');
			text.appendChild(ending);
		}
		line.append(oldNo, newNo, op, text);
		return line;
	}

	function _rapierCompareMovedRow(item) {
		const line = _rapierTextElement('button', 'compare-row compare-row--moved');
		line.type = 'button';
		line.append(_rapierTextElement('span', 'compare-row__line', item.oldLine), _rapierTextElement('span', 'compare-row__line', ''),
			_rapierTextElement('span', 'compare-row__op', item.down ? '↓' : '↑'),
			_rapierTextElement('span', 'compare-row__text compare-row__text--prose', 'moved ' + (item.down ? 'down' : 'up') + ' to line ' + item.newLine));
		line.addEventListener('click', () => {
			if (item.index < 0) return;
			if (_rapierCompareRuntime.renderThrough || item.index === 0) _rapierCompareFocusChange(item.index);
			else _rapierRequireFeature('compare.full', { source: 'compare-navigation' });
		});
		return line;
	}

	function _rapierCompareRenderRegionRows(target, item, from, count) {
		const value = rapier.compare.currentText.slice(item.beforeRange.from, item.beforeRange.to);
		const oldLines = _rapierCompareLines(value), fragment = document.createDocumentFragment();
		for (let i = from; i < from + count; i++) {
			fragment.appendChild(_rapierCompareRow({
				type: 'context', code: item.code,
				oldLine: item.oldStart + i, newLine: item.newStart + i,
				text: oldLines[i] || '',
				lineBreak: i < oldLines.length - 1 || value.endsWith('\n') ? '\n' : '',
				showControls: _rapierCompareRuntime.exact,
			}));
		}
		target.appendChild(fragment);
	}

	function _rapierCompareOmitted(item) {
		const holder = document.createElement('div');
		const button = _rapierTextElement('button', 'compare-omitted', '⋯ ' + _rapierCountNoun(item.count, 'unchanged line'));
		button.type = 'button';
		let at = 0;
		button.addEventListener('click', () => {
			const chunk = Math.min(120, item.count - at), fragment = document.createDocumentFragment();
			_rapierCompareRenderRegionRows(fragment, item, at, chunk);
			holder.insertBefore(fragment, button);
			at += chunk;
			if (at === item.count) button.remove();
			else button.textContent = '⋯ ' + _rapierCountNoun(item.count - at, 'more unchanged line');
		});
		holder.appendChild(button);
		return holder;
	}

	function _rapierCompareRenderHunk(hunk, index) {
		const section = document.createElement('section');
		section.className = 'compare-hunk';
		section.tabIndex = -1;
		section.dataset.hunkIndex = String(index);
		section.dataset.current = index === 0 ? 'true' : 'false';
		section.setAttribute('aria-label', 'change ' + (index + 1));
		const noun = _rapierCompareNoun(hunk), kind = (globalThis.RapierWords?.say(noun) ?? noun) + (hunk.renamed ? ' · ' + hunk.renamed.from + ' → ' + hunk.renamed.to
			: hunk.columns ? ' · ' + hunk.columns.join(', ') : hunk.name && hunk.kind === 'declaration' ? ' ' + hunk.name : '');
		const was = hunk.oldStart + '–' + Math.max(hunk.oldStart, hunk.oldStart + hunk.oldLines - 1), now = hunk.newStart + '–' + Math.max(hunk.newStart, hunk.newStart + hunk.newLines - 1);
		section.appendChild(_rapierTextElement('div', 'compare-hunk__label', hunk.change === 'format' ? `formatting · current ${was} · selected ${now}`
			: hunk.renamed ? `renamed ${kind} · current ${was} · selected ${now}`
			: hunk.change === 'insert' ? `added ${kind} · current ${was} · selected ${now}`
			: hunk.change === 'delete' ? `removed ${kind} · current ${was} · selected ${now}`
			: hunk.change === 'move' ? `moved ${kind} · current ${was} · selected ${now}`
			: hunk.change === 'replace' ? `replaced ${kind} · current ${was} · selected ${now}`
			: `${kind} · current ${was} · selected ${now}`));
		const more = _rapierTextElement('button', 'compare-omitted', 'show more lines');
		more.type = 'button';
		let at = 0;
		const append = () => {
			const fragment = document.createDocumentFragment(), stop = Math.min(hunk.rows.length, at + 120);
			for (; at < stop; at++) fragment.appendChild(_rapierCompareRow(hunk.rows[at]));
			section.insertBefore(fragment, more.parentNode === section ? more : null);
			if (at < hunk.rows.length) {
				more.textContent = 'show more · ' + (hunk.rows.length - at) + ' lines';
				if (!more.parentNode) section.appendChild(more);
			} else more.remove();
		};
		more.addEventListener('click', append);
		append();
		return section;
	}



	function _rapierCompareUnits(result) {
		if (!result || result.status !== 'ok') return [];
		if (!_rapierCompareBlockView(result)) return result.hunks;
		if (result.blockUnits) return result.blockUnits;
		const c = rapier.compare;
		return result.blockUnits = result.review.filter(item => item.type === 'change').map(item => {
			const rows = item.after.length ? item.after : item.before, text = item.after.length ? c.incomingText : c.currentText;
			return { item, kind: item.kind === 'spacing' ? 'gap' : rows.length === 1 ? _rapierCompareBlockNoun(rows[0], text) : 'block',
				change: item.kind === 'spacing' ? 'replace' : item.kind, changeIds: item.changes, moved: item.kind === 'move',
				oldStart: item.line.before, newStart: item.line.after };
		});
	}









	function _rapierCompareRenderBlockChange(unit, index) {
		const item = unit.item, section = document.createElement('section');
		section.className = 'compare-hunk compare-block';
		section.tabIndex = -1;
		section.dataset.hunkIndex = String(index);
		section.dataset.current = index === 0 ? 'true' : 'false';
		section.setAttribute('aria-label', 'change ' + (index + 1));
		const label = _rapierTextElement('div', 'compare-hunk__label compare-block__label');
		label.append(_rapierTextElement('span', '', item.kind === 'replace' ? 'changed' : item.kind === 'insert' ? 'added' : item.kind === 'delete' ? 'removed' : item.kind === 'move' ? 'moved' : item.kind === 'spacing' ? 'spacing' : undefined),
			_rapierTextElement('span', '', _rapierCompareBlockLines(item.line)));
		section.appendChild(label);
		for (const side of ['before', 'after']) for (const block of item[side]) {
			const ground = item.kind === 'move' ? 'move' : side === 'before' ? 'remove' : 'add';
			const panel = _rapierTextElement('div', 'compare-panel compare-panel--' + ground);
			panel.dataset.side = side;
			panel.setAttribute('aria-label', (side === 'before' ? 'current' : 'selected') + ', line ' + block.line);
			panel.appendChild(_rapierCompareBlockBody(side, block, block.marks));
			section.appendChild(panel);
		}
		return section;
	}

	function _rapierCompareSetView(result, view) {
		if (_rapierCompareRuntime.view === view) return;
		_rapierCompareRuntime.view = view;
		rapier.compare.currentHunk = -1;
		_rapierCompareRenderResult(result);
		document.querySelector('#compare-controls [data-view]')?.focus({preventScroll: true});
	}

	function _rapierComparePreviewGate() {
		const gate = document.createElement('div');
		gate.className = 'compare-pro-gate';
		gate.setAttribute('role', 'region');
		gate.setAttribute('aria-label', 'Rapier Pro full compare');
		const button = document.createElement('button');
		button.className = 'compare-pro-gate__button';
		button.type = 'button';
		button.appendChild(_rapierTextElement('span', 'compare-pro-gate__title', 'full compare'));
		button.appendChild(_rapierTextElement(
			'span', 'compare-pro-gate__copy',
			'Browse every change and jump between changed regions.'
		));
		button.appendChild(_rapierTextElement('span', 'compare-pro-gate__action', 'get Rapier Pro'));
		button.addEventListener('click', () => {
			_rapierRequireFeature('compare.full', { source: 'compare-preview' });
		});
		gate.appendChild(button);
		return gate;
	}

	function _rapierCompareInstallPreviewBoundary() {
		const mode = document.getElementById('compare-mode');
		const gate = document.querySelector('#compare-content .compare-pro-gate');
		if (!mode || !gate) return;
		let requested = false;
		let touchStartY = null;
		let touchArmed = false;
		const atBottom = () => mode.scrollTop + mode.clientHeight >= mode.scrollHeight - 2;
		const request = () => {
			if (requested || _rapierFeatureAllowed('compare.full')) return;
			requested = true;
			_rapierRequireFeature('compare.full', { source: 'compare-preview-boundary' });
		};
		const onWheel = event => {
			if (event.deltaY > 0 && atBottom()) request();
		};
		const onTouchStart = event => {
			const touch = event.touches && event.touches[0];
			touchStartY = touch && atBottom() ? touch.clientY : null;
			touchArmed = false;
		};
		const onTouchMove = event => {
			if (touchStartY == null || !atBottom()) return;
			const touch = event.touches && event.touches[0];
			if (touch && touchStartY - touch.clientY >= 28) touchArmed = true;
		};
		const onTouchEnd = () => {
			if (touchArmed) request();
			touchStartY = null;
			touchArmed = false;
		};
		const onKey = event => {
			if (/^(PageDown|End|ArrowDown| )$/.test(event.key) && atBottom()) request();
		};
		mode.addEventListener('wheel', onWheel, { passive: true });
		mode.addEventListener('touchstart', onTouchStart, { passive: true });
		mode.addEventListener('touchmove', onTouchMove, { passive: true });
		mode.addEventListener('touchend', onTouchEnd, { passive: true });
		mode.addEventListener('touchcancel', onTouchEnd, { passive: true });
		mode.addEventListener('keydown', onKey);
		_rapierCompareRuntime.previewCleanup = () => {
			mode.removeEventListener('wheel', onWheel);
			mode.removeEventListener('touchstart', onTouchStart);
			mode.removeEventListener('touchmove', onTouchMove);
			mode.removeEventListener('touchend', onTouchEnd);
			mode.removeEventListener('touchcancel', onTouchEnd);
			mode.removeEventListener('keydown', onKey);
		};
	}

	function _rapierCompareRenderResult(result) {
		const state = document.getElementById('compare-state');
		const content = document.getElementById('compare-content');
		if (_rapierCompareRuntime.previewCleanup) _rapierCompareRuntime.previewCleanup();
		_rapierCompareRuntime.previewCleanup = null;
		if (state) { state.dataset.visible = 'false'; state.replaceChildren(); }
		if (content) content.replaceChildren();
		_rapierCompareRuntime.previewing = false;
		_rapierCompareRuntime.renderThrough = null;
		_rapierCompareSetSummary(result);

		if (result.status === 'same') {
			_rapierCompareShowState('no changes', rapier.compare.lens === 'history' ? 'This version is the same as now.' : 'The two files contain the same text.');
			srAnnounce('No changes');
			return;
		}
		if (result.status !== 'ok') {
			_rapierCompareShowState('comparison failed', 'The selected file could not be compared.');
			srAnnounce('Comparison failed');
			return;
		}

		const kinds = new Map(result.diff.changes.map(change => [change.id, _rapierCompareConcern(change)]));
		const units = _rapierCompareUnits(result), blockView = _rapierCompareBlockView(result);
		const indices = units.flatMap((hunk, index) => _rapierCompareRuntime.filter === 'all' ||
			hunk.changeIds.some(id => kinds.get(id) === _rapierCompareRuntime.filter) ? [index] : []);
		const visible = new Set(indices);
		_rapierCompareRuntime.indices = indices;
		content?.classList.toggle('compare-content--blocks', blockView);
		_rapierCompareControls(result, indices);
		const previewOnly = units.length > 1 && !_rapierFeatureAllowed('compare.full');
		_rapierCompareRuntime.previewing = previewOnly;
		const more = _rapierTextElement('button', 'compare-omitted', 'show more changes');
		more.type = 'button';
		let cursor = 0, rendered = 0;
		const items = blockView ? _rapierCompareBlockItems(result) : result.items;
		const renderThrough = index => {
			if (!content) return;
			const fragment = document.createDocumentFragment();
			while (cursor < items.length) {
				const item = items[cursor];
				if (item.type === 'hunk' && visible.has(item.index) && item.index > index) break;
				cursor++;
				if (item.type === 'equal') {
					if (_rapierCompareRuntime.filter !== 'all') continue;
					if (item.count <= 3) _rapierCompareRenderRegionRows(fragment, item, 0, item.count);
					else fragment.appendChild(_rapierCompareOmitted(item));
				}
				else if (item.type === 'fold' || item.type === 'same') {
					if (_rapierCompareRuntime.filter !== 'all') continue;
					fragment.appendChild(item.type === 'fold' ? _rapierCompareBlockFold(item.item) : _rapierCompareBlockContext(item.item.block));
				}
				else if (item.type === 'moved') { if (visible.has(item.index)) fragment.appendChild(_rapierCompareMovedRow(item)); }
				else {
					if (!visible.has(item.index)) continue;
					fragment.appendChild(blockView ? _rapierCompareRenderBlockChange(units[item.index], item.index)
						: _rapierCompareRenderHunk(result.hunks[item.index], item.index));
					rendered = item.index + 1;
				}
			}
			content.insertBefore(fragment, more.parentNode === content ? more : null);
			if (cursor < items.length && !previewOnly) {
				more.textContent = 'show more · ' + indices.filter(index => index >= rendered).length + ' changes';
				if (!more.parentNode) content.appendChild(more);
			} else more.remove();
		};
		more.addEventListener('click', () => renderThrough(indices.filter(index => index >= rendered)[79] ?? indices.at(-1)));
		_rapierCompareRuntime.renderThrough = previewOnly ? null : renderThrough;
		renderThrough(previewOnly ? 0 : indices[79] ?? indices.at(-1) ?? -1);
		if (previewOnly && content) content.appendChild(_rapierComparePreviewGate());
		if (content && !previewOnly) {
			const hunks = content.querySelectorAll('.compare-hunk');
			const index = indices.includes(rapier.compare.currentHunk) ? rapier.compare.currentHunk : indices[0];
			rapier.compare.currentHunk = index ?? -1;
			hunks.forEach(node => {
				node.dataset.current = Number(node.dataset.hunkIndex) === index ? 'true' : 'false';
				if (Number(node.dataset.hunkIndex) === index) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current');
			});
		}
		_rapierBindHorizontalSwipe(content, direction => rapierCompareStep(direction));
		if (previewOnly) requestAnimationFrame(_rapierCompareInstallPreviewBoundary);
		_rapierCompareNotify();
		srAnnounce('Comparison ready. ' + _rapierCountNoun(result.additions, 'addition') + ', ' + _rapierCountNoun(result.deletions, 'deletion') + ', ' + _rapierCountNoun(units.length, 'change') + '.');
	}

	async function _rapierCompareStart(currentText, currentName, incomingText, incomingName, options = null) {
		_rapierCompareRuntime.filter = 'all';
		_rapierCompareRuntime.indices = null;
		_rapierCompareRuntime.view = 'blocks';
		_rapierCompareRuntime.references = null;
		const config = options || {};
		const c = rapier.compare;

		_rapierCancelViewRestore();
		if (typeof _rapierRetireRevealMarker === 'function') _rapierRetireRevealMarker();
		if (_rapierNavigatorRuntime.open) rapierCloseDocumentNavigator(false);

		_rapierCompareCancelWorker();
		c.active = true;
		c.running = true;
		c.currentName = currentName;
		c.incomingName = incomingName;
		c.currentText = currentText;
		c.incomingText = incomingText;
		c.result = null;
		c.currentHunk = 0;
		_rapierCompareRuntime.agentOpened = config._keepAgentOpened === true;
		_rapierCompareRuntime.exact = config.exact === true;
		if (Number.isInteger(config._reservedJobId)) _rapierCompareRuntime.jobId = config._reservedJobId;
		else _rapierCompareRuntime.jobId++;
		hideFormatToolbar();
		if (typeof rapierFindClear === 'function') rapierFindClear();
		if (rapier.speech.active && typeof rapierStopReading === 'function') rapierStopReading();
		_rapierCompareSetSummary(null);
		_rapierCompareShowState('', '', false);
		_rapierCompareNotify();

		const jobId = _rapierCompareRuntime.jobId;
		const request = { type: 'compare', jobId, currentName, incomingName, currentText, incomingText,
			from: globalThis.RapierJournalRecords.journalOperations(currentText, incomingText, rapier.undo.ledger),
			exact: _rapierCompareRuntime.exact, docKind: config.docKind || rapier.document.docKind, language: config.docKind ? config.language || '' : rapier.document.codeLang || '' };
		const finish = result => {
			if (!c.active || jobId !== _rapierCompareRuntime.jobId) return;
			_rapierCompareCancelWorker();
			c.result = result;
			_rapierCompareRenderResult(result);
			_rapierCompareNotify();
		};
		const coarse = () => { if (c.active && jobId === _rapierCompareRuntime.jobId) finish(_rapierCompareWorkerMain(request)); };
		const admission = _rapierCompareAdmission(currentText, incomingText);
		const onPage = () => _rapierCompareOnPage(() => c.active && jobId === _rapierCompareRuntime.jobId, request, finish);
		if (admission.same) {
			finish({ status: 'same', oldCount: admission.oldCount, newCount: admission.newCount, additions: 0, deletions: 0,
				diff: {edits: [], changes: []}, hunks: [], items: [] });
			return;
		}
		_rapierCompareRuntime.progress = _rapierProgressOpen({ still: true, label: 'Comparing', after: 500, cancel: () => rapierCompareClose() });
		_rapierCompareRuntime.timer = setTimeout(coarse, _RAPIER_COMPARE_TIMEOUT_MS);
		let worker;
		try { worker = await _rapierCompareTakeWorker(); }
		catch (_) { onPage(); return; }
		if (!c.active || jobId !== _rapierCompareRuntime.jobId || !c.running) { _rapierCompareGiveWorker(worker); return; }
		_rapierCompareRuntime.worker = worker;
		let answered = false;
		worker.onmessage = event => {
			answered = true;
			const result = event.data || {};
			if (result.jobId !== jobId) return;
			if (_rapierCompareRuntime.worker === worker) _rapierCompareRuntime.worker = null;
			_rapierCompareGiveWorker(worker);
			finish(result);
		};
		worker.onerror = () => {
			if (answered) { coarse(); return; }
			worker.terminate();
			if (_rapierCompareRuntime.worker === worker) _rapierCompareRuntime.worker = null;
			onPage();
		};
		worker.postMessage(request);
	}

	async function _rapierCompareReadPayload(payload) {
		if (!payload || payload.text == null) return false;
		let name = String(payload.name || 'comparison.md');
		let text, parts;
		try {
			const page = await _rapierReadSharedDocument(payload.text, name);
			parts = page || RapierLedgerCarried.readDocument(String(payload.text));
			if (page) name = page.filename;
			const inner = page ? page.source : parts.text;
			payload = {...payload, text: inner, admittedBytes: inner === String(payload.text) ? payload.admittedBytes : undefined};
		} catch (error) { showToast('Couldn’t open this file.', 'error', null, error); return false; }

		try { text = RapierTextCodec.normalizeDocument(payload.text, payload.admittedBytes); }
		catch (error) { showToast(_rapierDocumentReadError(error, 'Couldn’t read that file.'), 'error'); return false; }

		if (globalThis.RAPIER_APPS_HOST === true) {
			const result = await globalThis.RapierMcpApp?.invoke('comparison.present', {action: 'open', text,name});
			return !!result && result.isError !== true;
		}

		if (parts.ledger) {
			try { return await _rapierLedgerMergeCopy(parts.ledger, name); }
			catch (error) { showToast('Couldn’t merge this copy.', 'error', null, error); return false; }
		}
		const captured = await _rapierCaptureSettledExternalDocument();
		if (!captured || !_rapierMutationStampIsCurrent(captured.stamp)) return false;
		const c = rapier.compare;
		c.lens = 'text';
		c.changeId = null;
		if (!c.active) { c.snapshot = _rapierCompareCaptureView(); c.currentText = captured.canonical; c.currentName = captured.metadata.filename; }
		_rapierCompareStart(c.currentText, c.currentName, text, name);
		return true;
	}

	async function _rapierCompareReadFile(file) {
		if (!file) return;
		const c = rapier.compare;
		c.lens = 'file';
		c.changeId = null;
		const readId = ++_rapierCompareRuntime.readId;
		if (file.size > RapierTextCodec.maxDocumentBytes) {
			showToast('File too large (64 MiB max)', 'error');
			return;
		}
		const ext = _extOf(file.name);
		if ((file.type && file.type.toLowerCase() === 'application/pdf') || ext === 'pdf') {
			showToast('PDFs can’t be compared.', 'error');
			return;
		}
		let text;
		try {
			text = await RapierTextCodec.readDocumentBlob(file);
		} catch (error) {
			showToast(_rapierDocumentReadError(error, 'Couldn’t read ' + file.name, 'file'), 'error');
			return;
		}
		if (readId !== _rapierCompareRuntime.readId) return;

		return _rapierCompareReadPayload({text: String(text), name: file.name || 'selected file'});
	}

	async function rapierCompareChooseFile() {
		const platform = window.RapierPlatform;
		if (platform && typeof platform.files.chooseCompare === 'function') {
			try {
				const payload = await platform.files.chooseCompare();
				if (payload) await _rapierCompareReadPayload(payload);
			} catch (error) {
				console.warn('[rapier] comparison file open failed', error);
				showToast('Couldn’t compare that file.', 'error');
			}
			return;
		}
		renderCompareChooser();
	}

	function _rapierCompareHistoryCurrent(history) {
		return !!history && history.documentId === String(rapier.identity.authority || '') && history.revision === rapier.revision.settled &&
			history.generation === rapier.revision.generation && history.identityEpoch === rapier.identity.epoch;
	}

	async function _rapierCompareHistoryCapture() {
		if (globalThis.RAPIER_APPS_HOST === true) return null;
		const captured = await _rapierCaptureSettledExternalDocument();
		if (!captured || !_rapierMutationStampIsCurrent(captured.stamp)) return null;
		const projection = rapier.undo.acts();
		if (!projection.ok || !projection.acts.length) return null;
		return {acts: projection.acts, complete: projection.complete, at: projection.acts.length - 1, before: '',
			documentId: String(rapier.identity.authority || ''), revision: rapier.revision.settled, generation: rapier.revision.generation,
			identityEpoch: rapier.identity.epoch, metadata: _rapierDocumentMetadata(), after: captured.canonical};
	}

	function _rapierCompareHistoryName(history) {
		const count = history.acts.length;
		return history.at === count ? 'now' : history.at ? 'change ' + history.at + ' of ' + count
			: history.complete ? 'the start' : 'the earliest kept version';
	}

	function _rapierCompareHistoryWho(act) {
		const actor = act.actor, name = actor.name || (actor.kind === 'agent' ? 'Agent' : actor.kind === 'system' ? 'Rapier' : 'Person');
		if (act.createdAt == null) return name;
		const at = new Date(act.createdAt), today = at.toDateString() === new Date().toDateString();
		return name + ' · ' + at.toLocaleString([], today ? {hour: 'numeric', minute: '2-digit'} : {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
	}

	function _rapierCompareHistoryRender() {
		const row = document.getElementById('compare-history');
		if (!row) return;
		const c = rapier.compare, history = c.active && c.lens === 'history' ? c.history : null;
		row.hidden = !history;
		if (!history) return;
		const input = document.getElementById('compare-history-input'), count = history.acts.length;
		input.max = String(count);
		input.value = String(history.at);
		input.parentElement.style.setProperty('--seek-frac', String(history.at / count));
		input.setAttribute('aria-valuetext', _rapierCompareHistoryName(history));
		document.getElementById('compare-history-who').textContent = history.at ? _rapierCompareHistoryWho(history.acts[history.at - 1]) : '';
		document.getElementById('compare-history-restore').disabled = c.running || !!_rapierCompareRuntime.historyTimer || c.result?.status !== 'ok';
	}

	async function rapierCompareHistory(at = null) {
		const c = rapier.compare;
		let history = c.active && c.lens === 'history' ? c.history : null;
		if (!_rapierCompareHistoryCurrent(history)) {
			const fresh = await _rapierCompareHistoryCapture();
			if (!fresh) return false;
			if (history) fresh.at = Math.min(history.at, fresh.acts.length);
			history = fresh;
		}
		history.at = Math.max(0, Math.min(history.acts.length, at ?? history.at));
		const version = history.at === history.acts.length ? {ok: true, source: history.after}
			: RapierLedger.sourceBefore({source: history.after, metadata: history.metadata, records: rapier.undo.ledger,
				revision: history.revision, earliestRevision: rapier.undo.earliestRevision}, history.acts[history.at].id);
		if (!version.ok) return false;
		history.before = version.source;
		if (!c.active) c.snapshot = _rapierCompareCaptureView();
		c.lens = 'history';
		c.changeId = null;
		c.history = history;
		_rapierCompareStart(history.after, history.metadata.filename, history.before, _rapierCompareHistoryName(history));
		return true;
	}

	async function rapierCompareOpen() {
		if (!await rapierCompareHistory()) await rapierCompareChooseFile();
	}



	async function rapierCompareHistoryRestore() {
		const c = rapier.compare, history = c.history, result = c.result;
		if (c.lens !== 'history' || c.running || _rapierCompareRuntime.historyTimer || result?.status !== 'ok') return;
		const restored = await rapier.undo.restoreChanges({...history, result: _rapierCompareReversed(result.diff)},
			result.diff.changes.map(change => change.id));
		if (restored.outcome !== 'applied') {
			showToast(restored.reason === 'read_only' ? 'This document is read-only.' : 'Couldn’t restore this version.', 'info');
			return;
		}
		await rapierCompareClose();
		srAnnounce('Version restored');
	}

	document.getElementById('compare-history-input')?.addEventListener('input', event => {
		const history = rapier.compare.history;
		if (!history) return;
		history.at = Number(event.target.value);
		clearTimeout(_rapierCompareRuntime.historyTimer);
		_rapierCompareRuntime.historyTimer = setTimeout(() => {
			_rapierCompareRuntime.historyTimer = 0;
			void rapierCompareHistory(history.at);
		}, 120);
		_rapierCompareHistoryRender();
	});

	function _rapierCompareFocusChange(index) {
		const c = rapier.compare;
		c.currentHunk = index;
		_rapierCompareRuntime.renderThrough?.(index);
		const hunks = document.querySelectorAll('#compare-content .compare-hunk');
		hunks.forEach((node, position) => {
			const current = Number(node.dataset.hunkIndex) === index;
			node.dataset.current = current ? 'true' : 'false';
			if (current) node.setAttribute('aria-current', 'true');
			else node.removeAttribute('aria-current');
		});
		const target = [...hunks].find(node => Number(node.dataset.hunkIndex) === index) || null;
		const scroller = document.getElementById('compare-mode');
		let scrolled = false;
		if (target) {
			const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			scrolled = !!scroller &&
				Math.abs(target.getBoundingClientRect().top - scroller.getBoundingClientRect().top) > 1;
			target.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
		}
		_rapierCompareNotify();
		return { target, scroller, scrolled };
	}

	function rapierCompareStep(direction) {
		const c = rapier.compare;
		const units = _rapierCompareUnits(c.result);
		if (!c.active || !units.length) return;
		if (units.length > 1 &&
				!_rapierRequireFeature('compare.full', { source: 'compare-navigation' })) return;
		const indices = _rapierCompareRuntime.indices || units.map((_, i) => i);
		if (indices.length) _rapierCompareFocusChange(indices[(indices.indexOf(c.currentHunk) + direction + indices.length) % indices.length]);
	}

	function _rapierCompareFastScrollLabelState(scrollEl, stamp) {
		const result = rapier.compare.result;
		if (rapier.document.docKind !== 'markdown' || !result) {
			const total = Math.max(1, Number((result && (result.newCount || result.oldCount)) || 1));
			return { kind: 'line', total, stamp };
		}
		const lines = _rapierCompareLines(rapier.compare.incomingText);
		const max = Math.max(1, scrollEl.scrollHeight - scrollEl.clientHeight);
		const checkpoints = [];
		let lastLabel = null;
		scrollEl.querySelectorAll('.compare-row').forEach(row => {
			const nums = row.querySelectorAll('.compare-row__line');
			const lineNo = Number((nums[1] && nums[1].textContent) || (nums[0] && nums[0].textContent) || 0);
			if (!lineNo) return;
			const heading = _rapierCompareHeadingAbove(lines, lineNo);
			if (!heading || heading === lastLabel) return;
			lastLabel = heading;
			checkpoints.push({ progress: _rapierClamp(row.offsetTop / max, 0, 1), label: heading });
		});
		return { kind: 'heading', checkpoints, stamp, ledgerVersion: _rapierWysiwygLedger.version };
	}

	function _rapierCompareHeadingAbove(lines, line) {
		const _RAPIER_COMPARE_HEADING_CHARS = 64;
		const _RAPIER_COMPARE_HEADING_SCAN = 400;
		const from = Math.min(lines.length, Math.max(1, Number(line) || 1)) - 1;
		const floor = Math.max(0, from - _RAPIER_COMPARE_HEADING_SCAN);
		for (let index = from; index >= floor; index--) {
			const heading = /^ {0,3}#{1,6}[ \t]+(.*)$/.exec(lines[index] || '');
			if (heading) return heading[1].trim().slice(0, _RAPIER_COMPARE_HEADING_CHARS);
		}
		return '';
	}

	function renderCompareChooser() {
		const input = _rapierUi.refs && _rapierUi.refs.compareFileInput;
		if (!input) return;
		input.value = '';
		input.click();
	}

	function _rapierCompareFollowEntitlement() {
		const c = rapier.compare;
		if (!c.active || c.running || !c.result || c.result.status !== 'ok') return;
		const preview = _rapierCompareUnits(c.result).length > 1 && !_rapierFeatureAllowed('compare.full');
		if (preview !== _rapierCompareRuntime.previewing) _rapierCompareRenderResult(c.result);
	}
	window.addEventListener('rapier:pro-changed', _rapierCompareFollowEntitlement);
	window.addEventListener('rapier:platform-state', _rapierCompareFollowEntitlement);

	_rapierComparePart = Object.freeze({
		render: renderCompare,
		close: _rapierCompareCloseLoaded,
		takeWorker: _rapierCompareTakeWorkerLoaded,
		open: rapierCompareOpen,
		start: _rapierCompareStart,
		readPayload: _rapierCompareReadPayload,
		readFile: _rapierCompareReadFile,
		chooseFile: rapierCompareChooseFile,
		history: rapierCompareHistory,
		historyRestore: rapierCompareHistoryRestore,
		step: rapierCompareStep,
		focusChange: _rapierCompareFocusChange,
		fastScrollLabelState: _rapierCompareFastScrollLabelState,
		units: _rapierCompareUnits,
	});
})();

function _rapierBindHorizontalSwipe(el, onSwipe) {
	if (!el || el._rapierSwipe) return;
	el._rapierSwipe = true;
	let start = null;
	el.addEventListener('pointerdown', event => { if (event.isPrimary) start = { x: event.clientX, y: event.clientY, id: event.pointerId }; }, { passive: true });
	el.addEventListener('pointerup', event => {
		if (!start || event.pointerId !== start.id) return;
		const dx = event.clientX - start.x, dy = event.clientY - start.y; start = null;
		if (Math.abs(dx) >= 64 && Math.abs(dx) > Math.abs(dy) * 2 && event.isTrusted) onSwipe(dx < 0 ? 1 : -1);
	}, { passive: true });
	el.addEventListener('pointercancel', () => { start = null; }, { passive: true });
}
