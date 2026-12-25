// SPDX-License-Identifier: AGPL-3.0-only
const _rapierWillRuntime = Object.seal({
	bodyBuilds: 0,
	presentationContexts: 0,
	spanBuilds: 0,
});

const _rapierWillHasMarkers = globalThis.RapierAgentWill.hasWillMarkers;

const _rapierWillGovern = globalThis.RapierAgentWill.willGovern;

function _rapierWillSurface(exact) {

	if (rapier.document.docKind !== 'markdown') return { space: 'none', text: '' };
	if (_rapierOutlineRealm() !== 'source') {
		const blocks = rapier.document.blocks || [];
		const frontmatter = String(rapier.document.frontmatter || '');
		if (_rapierWillHasMarkers(frontmatter)) {
			return { space: 'source', text: frontmatter + _rapierMarkdownBodyFromBlocks(blocks) };
		}
		let carries = !!exact || _rapierWillHasMarkers(rapier.document.markdownPrefix) ||
			_rapierWillHasMarkers(rapier.document.markdownTail);
		for (let index = 0; index < blocks.length && !carries; index++) {
			carries = _rapierWillHasMarkers(blocks[index].raw);
		}
		if (!carries) return { space: 'body', text: '' };
		_rapierWillRuntime.bodyBuilds += 1;
		return { space: 'body', text: _rapierMarkdownBodyFromBlocks(blocks) };
	}
	const source = _rapierSourceText();
	return {
		space: 'source',
		text: exact || _rapierWillHasMarkers(source) ? source : '',
	};
}

const _rapierWillCache = Object.seal({ space: '', text: null, will: null });

function _rapierDocumentWill() {
	const surface = _rapierWillSurface();
	if (_rapierWillCache.will && _rapierWillCache.space === surface.space &&
			_rapierWillCache.text === surface.text) {
		return _rapierWillCache.will;
	}
	const will = _rapierWillParse(surface.text);
	will.space = surface.space;
	will.text = surface.text;
	_rapierWillCache.space = surface.space;
	_rapierWillCache.text = surface.text;
	_rapierWillCache.will = will;
	return will;
}

function _rapierWillBodySpan(will, start, end) {
	if (will.space === 'body') return { start, end };
	if (will.space === 'source' && _rapierOutlineRealm() !== 'source') {
		return { start: _rapierCanonicalOffsetOfBody(start), end: _rapierCanonicalOffsetOfBody(end) };
	}
	return null;
}

function _rapierWillSpan(will, kind, start, end, startBlockId, endBlockId) {
	if (kind === 'document-range') {
		return will.space === 'source' ? { start: Number(start), end: Number(end) } : null;
	}
	if (kind === 'markdown-range') {
		return _rapierWillBodySpan(will, Number(start), Number(end));
	}
	const spans = _rapierCurrentBodyBlockSpans();
	const first = spans.findIndex(span => span.id === startBlockId);
	const last = spans.findIndex(span => span.id === endBlockId);
	if (first < 0 || last < 0 || last < first) return null;
	return _rapierWillBodySpan(will, spans[first].start, spans[last].end);
}

function _rapierWillLawOf(kind, start, end, startBlockId, endBlockId, will) {
	const resolved = will || _rapierDocumentWill();
	if (!resolved.present) return '';
	const span = _rapierWillSpan(resolved, kind, start, end, startBlockId, endBlockId);
	return span ? _rapierWillGovern(resolved, span.start, span.end) : 'keep';
}

function _rapierWillRefuses(will, resolved, replacement) {
	const span = _rapierWillSpan(will, resolved.kind, resolved.start, resolved.end,
		resolved.startBlock ? resolved.startBlock.id : null,
		resolved.endBlock ? resolved.endBlock.id : null);
	if (!span && !will.faults.length) return { law: 'keep' };
	return globalThis.RapierAgentWill.willSpliceRefusal(will, span?.start, span?.end, String(replacement == null ? '' : replacement));
}

function _rapierWillProofBefore(resolvedEdits, restores) {
	const quick = _rapierDocumentWill();
	let watch = quick.present;
	const carries = _rapierWillHasMarkers;
	if (!watch && carries(String(quick.text || ''))) watch = true;
	for (let index = 0; index < resolvedEdits.length && !watch; index++) {
		if (carries(String(resolvedEdits[index].text == null ? '' : resolvedEdits[index].text))) {
			watch = true;
		}
	}
	if (!watch) return null;
	const surface = _rapierWillSurface(true);
	const pre = _rapierWillParse(surface.text);
	return {
		pre, space: surface.space, text: surface.text,
		...(Array.isArray(restores) ? { restores } : {}),
	};
}

function _rapierWillProofFails(before) {
	if (!before) return undefined;

	const refuse = (rule, region) => ({
		editIndex: null, law: 'keep',
		...(rule ? { rule } : {}), ...(Number.isInteger(region) ? { region } : {}),
	});
	const surface = _rapierWillSurface(true);
	if (surface.space !== before.space) return refuse();
	const post = _rapierWillParse(surface.text);
	if (post.faults.length) return refuse('result_faulted');
	const pre = before.pre;
	if (pre.faults.length) return refuse('before_faulted');
	if (post.markers.length !== pre.markers.length) return refuse('marker_sequence_mismatch');
	for (let index = 0; index < pre.markers.length; index++) {
		if (pre.markers[index].kind !== post.markers[index].kind ||
				pre.markers[index].content !== post.markers[index].content) {
			return refuse('marker_sequence_mismatch');
		}
	}

	for (let index = 0; index < pre.regions.length; index++) {
		const region = pre.regions[index];
		if (region.law !== 'keep') continue;
		const was = before.text.slice(region.start, region.end);
		const now = surface.text.slice(post.regions[index].start, post.regions[index].end);
		if (was !== now) return refuse('law_violated', index);
	}
	return globalThis.RapierKernel.enforceWillReferences(before.text, surface.text, {
		before: pre, after: post,
		bodyOnly: before.space === 'body',
	}) || undefined;
}

function _rapierWillLawOfTarget(target, will) {
	const value = target && typeof target === 'object' ? target : {};
	return _rapierWillLawOf(String(value.kind || ''), Number(value.start || 0), Number(value.end || 0),
		value.startBlockId == null ? null : value.startBlockId,
		value.endBlockId == null ? null : value.endBlockId, will);
}

function _rapierProtectionSyncContext() {
	_rapierWillRuntime.presentationContexts += 1;
	if (rapier.document.docKind !== 'markdown' || _rapierOutlineRealm() === 'source') {
		return Object.freeze({ will: null, spans: null });
	}
	const will = _rapierDocumentWill();
	let spans = null;
	if (will.present && !will.fault && will.space === 'body') {
		_rapierWillRuntime.spanBuilds += 1;
		spans = new Map();
		_rapierCurrentBodyBlockSpans().forEach(span => spans.set(span.id, span));
	}
	return Object.freeze({ will, spans });
}


function _rapierWillMarksOff(text, region, lineEnd) {
	const inner = text.slice(region.openerContentEnd, region.closerStart), words = inner.trimEnd();
	const lead = /^(?:[ \t]*(?:\r\n|\r|\n))*/.exec(inner)[0].length;
	const tail = Math.max(lead, words.length + inner.slice(words.length).search(/[\r\n]|$/));
	return {
		open: [region.openerStart, region.openerContentEnd + lead, /[^\r\n](?:\r\n|\r|\n)$/.test(text.slice(0, region.openerStart).slice(-3)) ? lineEnd : ''],
		close: [region.openerContentEnd + tail, region.closerStart + '<!-- /will -->'.length,
			/^(?:\r\n|\r|\n)[ \t]*[^ \t\r\n]/.test(text.slice(region.closerStart + '<!-- /will -->'.length)) ? lineEnd : ''],
	};
}

async function _rapierWillCommit(will, edits) {
	const source = _rapierSourceText();
	const at = offset => will.space === 'body' ? _rapierCanonicalOffsetOfBody(offset) : offset;
	const splices = edits.sort((a, b) => b[0] - a[0]).map(([start, end, inserted]) => ({ pos: at(start), removed: source.slice(at(start), at(end)), inserted }));
	if (will.fault) { showToast('Can’t lock this here.', 'info'); return false; }
	return _rapierCommitSourceProjection(splices, 'document.will');
}

function _rapierWillRead() {
	const { space, text } = _rapierWillSurface(true);
	return { ..._rapierWillParse(text), space, lineEnd: text.includes('\r\n') ? '\r\n' : '\n' };
}

function _rapierLockBlocks() {
	const target = _rapierCurrentSelectionTarget(), blocks = rapier.document.blocks;
	const at = id => blocks.findIndex(block => block.id === id);
	const first = at(target?.startBlockId ?? rapier.view.activeBlockId);
	let last = target ? at(target.endBlockId) : first;
	if (last > first && target.end === 0) last -= 1;
	while (last > first && globalThis.RapierImageAssets?.isAssetBlock(blocks[last].raw)) last -= 1;
	return first < 0 || last < first ? null : [first, last];
}

function _rapierLock() {
	if (_rapierUserMutationBlocked()) return false;
	_rapierRestoreToolbarSelection();
	if (!_rapierSettlePendingDocumentChange()) return false;
	const chosen = _rapierLockBlocks();
	if (!chosen) { showToast('Place the cursor in text first.', 'info'); return false; }
	const will = _rapierWillRead(), spans = _rapierCurrentBodyBlockSpans(), { lineEnd } = will;
	const { start, end } = _rapierWillBodySpan(will, spans[chosen[0]].start, spans[chosen[1]].end);
	const met = will.regions.filter(region => region.openerStart < end && start < region.closerEnd);
	const opens = met[0]?.openerStart <= start, closes = met.at(-1)?.closerEnd >= end;
	if (met.length === 1 && met[0].law === 'keep' && opens && closes) return true;
	const edits = met.flatMap(region => {
		const { open, close } = _rapierWillMarksOff(will.text, region, lineEnd);
		return [opens && region === met[0] ? [region.openerStart, region.openerContentEnd, '<!-- will/1 keep -->'] : open,
			...(closes && region === met.at(-1) ? [] : [close])];
	});
	if (!closes) edits.push([end, end, lineEnd + lineEnd + '<!-- /will -->']);
	if (!opens) edits.push([start, start, '<!-- will/1 keep -->' + lineEnd + lineEnd]);
	return _rapierWillCommit(will, edits);
}

function _rapierWillPart(will, plate) {
	const id = Number(plate.closest('.block-wrapper')?.dataset.blockId), span = _rapierCurrentBodyBlockSpans().find(row => row.id === id);
	const start = span && _rapierWillBodySpan(will, span.start, span.end).start;
	return will.regions.find(row => row.openerStart === start);
}

function _rapierWillShow(plate) {
	const region = _rapierWillPart(_rapierDocumentWill(), plate);
	if (region) _rapierAgentWillKept(region.index);
}

async function _rapierWillStep(plate) {
	if (_rapierUserMutationBlocked() || !_rapierSettlePendingDocumentChange()) return false;
	const focused = plate === document.activeElement, will = _rapierWillRead(), region = _rapierWillPart(will, plate);
	if (!region) return false;
	const { open, close } = _rapierWillMarksOff(will.text, region, will.lineEnd), adds = region.law === 'keep';
	const word = region.openerStart + '<!-- will/1 '.length;
	if (!await _rapierWillCommit(will, adds ? [[word, word + 'keep'.length, 'append']] : [open, close])) return false;
	srAnnounce(adds ? 'add-only' : 'Unlocked');
	if (!adds) {
		document.querySelectorAll('#editor-blocks .rapier-will-kept').forEach(node => node.classList.remove('rapier-will-kept'));
		return true;
	}
	_rapierAgentWillKept(region.index);
	if (focused) Array.from(document.querySelectorAll('#editor-blocks .will-plate[data-will-plate="open"]'))
		.find(each => _rapierWillPart(_rapierDocumentWill(), each)?.index === region.index)?.focus({ preventScroll: true });
	return true;
}
