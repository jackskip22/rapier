// SPDX-License-Identifier: AGPL-3.0-only
const _rapierWillRuntime = Object.seal({
	bodyBuilds: 0,
	presentationContexts: 0,
	spanBuilds: 0,
});

const _RAPIER_WILL_INTENT_LIMIT = 512;

const _rapierWillHasMarkers = globalThis.RapierAgentWill.hasWillMarkers;

const _rapierWillRegionsIn = globalThis.RapierAgentWill.willRegionsIn;

const _rapierWillTouchesMarker = globalThis.RapierAgentWill.willTouchesMarker;

const _rapierWillGovern = globalThis.RapierAgentWill.willGovern;

const _rapierWillStripOneTerminator = globalThis.RapierAgentWill.stripOneTerminator;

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



function _rapierWillAppends(will, span, replacement, region) {
	if (span.start < region.start || span.end > region.end) return false;
	const before = _rapierWillStripOneTerminator(will.text.slice(region.start, region.end));
	const after = will.text.slice(region.start, span.start) +
		String(replacement == null ? '' : replacement) + will.text.slice(span.end, region.end);
	return _rapierWillStripOneTerminator(after).startsWith(before);
}

function _rapierWillRefuses(will, resolved, replacement) {
	const span = _rapierWillSpan(will, resolved.kind, resolved.start, resolved.end,
		resolved.startBlock ? resolved.startBlock.id : null,
		resolved.endBlock ? resolved.endBlock.id : null);

	if (will.faults.length) return { rule: 'before_faulted', law: 'keep' };
	if (!span) return { law: 'keep' };
	const marker = _rapierWillTouchesMarker(will, span.start, span.end);
	if (marker) {
		return Number.isSafeInteger(marker.index)
			? { rule: 'marker_span_touched', law: marker.law, region: marker.index }
			: { rule: 'marker_span_touched', law: 'keep' };
	}

	for (const region of _rapierWillRegionsIn(will, span.start, span.end)) {
		if (region.law === 'keep') return { rule: 'law_violated', law: 'keep', region: region.index };
		if (region.law === 'append' && !_rapierWillAppends(will, span, replacement, region)) {
			return { rule: 'law_violated', law: 'append', region: region.index };
		}
	}
	return null;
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

function _rapierProtectionSectionExtent(blockId) {
	if (rapier.document.docKind !== 'markdown' || _rapierOutlineRealm() === 'source') return null;
	const blocks = rapier.document.blocks || [];
	const index = blocks.findIndex(entry => entry.id === Number(blockId));
	if (index < 0) return null;
	const entries = _rapierOutlineFromBlocks();
	const headingAt = entries.findIndex(entry => entry.blockIndex === index);
	const heading = entries[headingAt];
	if (!heading) return null;
	let last = blocks.length - 1;
	for (let cursor = headingAt + 1; cursor < entries.length; cursor++) {
		if (entries[cursor].level <= heading.level) {
			last = entries[cursor].blockIndex - 1;
			break;
		}
	}

	if (last === blocks.length - 1 && globalThis.RapierImageAssets?.isAssetBlock(blocks[last]?.raw || '')) {
		const body = _rapierMarkdownBodyFromBlocks(blocks);
		const appendixStart = globalThis.RapierImageAssets.parseAssets(body).appendixStart;
		const spans = _rapierCurrentBodyBlockSpans();
		while (last > index && spans[last].start >= appendixStart) last -= 1;
	}
	while (last > index && blocks[last] && _rapierWillMarkerOf(String(blocks[last].raw || ''))) {
		last -= 1;
	}
	return { firstIndex: index, lastIndex: last };
}

function _rapierProtectionOwnedPair(will, extent) {
	if (!will || !will.present || will.fault || will.space !== 'body' || !extent) return null;
	const spans = _rapierCurrentBodyBlockSpans();
	const openerSpan = extent.firstIndex > 0 ? spans[extent.firstIndex - 1] : null;
	const closerSpan = extent.lastIndex + 1 < spans.length ? spans[extent.lastIndex + 1] : null;
	if (!openerSpan || !closerSpan) return null;
	for (const region of will.regions) {
		if (region.openerStart === openerSpan.start && region.openerContentEnd === openerSpan.end &&
				region.end === closerSpan.start) {
			return { region, openerIndex: extent.firstIndex - 1, closerIndex: extent.lastIndex + 1 };
		}
	}
	return null;
}

function _rapierProtectionState(blockId) {
	const will = _rapierDocumentWill();
	if (will.present && (will.fault || will.space !== 'body')) return null;
	const extent = _rapierProtectionSectionExtent(blockId);
	if (!extent) return null;
	const spans = _rapierCurrentBodyBlockSpans();
	const law = will.present
		? _rapierWillGovern(will, spans[extent.firstIndex].start, spans[extent.lastIndex].end)
		: 'edit';
	return { law, extent, owned: _rapierProtectionOwnedPair(will, extent) };
}

function _rapierProtectionIntentWords(value) {
	const words = String(value == null ? '' : value);
	if (!words.trim()) return '';
	if (/[\r\n]/.test(words)) throw new Error('Keep it to one line.');
	if ([...words].length > _RAPIER_WILL_INTENT_LIMIT) {
		throw new Error('Keep it under ' + (_RAPIER_WILL_INTENT_LIMIT + 1) + ' characters.');
	}
	if (words.includes('--')) throw new Error('Two hyphens in a row aren’t allowed.');
	return words;
}

async function _rapierProtectionApply(law, blockId, intentWords = null) {
	if (!_RAPIER_WILL_LAW_GLYPH[law] || _rapierUserMutationBlocked()) return false;
	const typed = intentWords;
	if (intentWords !== null) {
		try { intentWords = _rapierProtectionIntentWords(intentWords); }
		catch (error) { showToast(error.message, 'error'); return false; }
	}
	if (!_rapierSettlePendingDocumentChange()) return false;
	const state = _rapierProtectionState(blockId);
	if (!state) { showToast('Can’t read the Will in this document.', 'error'); return false; }
	const source = _rapierSourceText(), spans = _rapierCurrentBodyBlockSpans();
	const first = spans[state.extent.firstIndex], last = spans[state.extent.lastIndex];
	const owned = state.owned;
	const words = intentWords === null || (owned && typed === owned.region.intent)
		? (owned?.region.intent || '') : intentWords;
	const marker = '<!-- will/1 ' + law + (words ? ': ' + words : '') + ' -->';
	const splices = [];
	const splice = (start, end, inserted) => {
		const pos = _rapierCanonicalOffsetOfBody(start), finish = _rapierCanonicalOffsetOfBody(end);
		splices.push({pos, removed: source.slice(pos, finish), inserted});
	};
	if (owned) {
		const opener = spans[owned.openerIndex], closer = spans[owned.closerIndex];
		if (law === 'edit' && !words) {
			splice(last.end, closer.end, '');
			splice(opener.start, first.start, '');
		} else {
			if (source.slice(_rapierCanonicalOffsetOfBody(opener.start),
					_rapierCanonicalOffsetOfBody(opener.end)) === marker) return true;
			splice(opener.start, opener.end, marker);
		}
	} else {
		const will = _rapierDocumentWill();
		if (state.law !== 'edit' || will.regions.some(region =>
				region.openerStart < last.end && first.start < region.closerEnd)) {
			showToast('This overlaps a Will. Use its icon.', 'info');
			return false;
		}
		if (law === 'edit' && !words) return true;

		const lineEnd = source.includes('\r\n') ? '\r\n' : '\n';
		splice(last.end, last.end, lineEnd + lineEnd + '<!-- /will -->');
		splice(first.start, first.start, marker + lineEnd + lineEnd);
	}
	let candidate = source;
	for (const row of splices) candidate = candidate.slice(0, row.pos) + row.inserted +
		candidate.slice(row.pos + row.removed.length);
	if (_rapierWillParse(candidate.slice(String(rapier.document.frontmatter || '').length)).fault) {
		showToast('Can’t place a Will here.', 'error');
		return false;
	}
	return _rapierCommitSourceProjection(splices, 'document.will');
}

function _rapierOpenSectionWill(blockId) {
	if (_rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown' || rapier.view.mode === 'source') return false;
	return _rapierWillPopoverOpen(Number(blockId));
}

function _rapierWillMenuForCaret() {
	if (_rapierUserMutationBlocked()) return false;
	_rapierRestoreToolbarSelection();
	_rapierCheckpointPendingTyping();
	const heading = _rapierProtectionCaretSection();
	if (!heading) {
		showToast(rapier.document.docKind !== 'markdown'
			? 'Wills work only in Markdown.'
			: 'Place the cursor under a heading first.', 'info');
		return false;
	}
	return _rapierOpenSectionWill(heading);
}

function _rapierWillHeadingCanOpen(heading) {
	if (!heading) return false;
	if (!_rapierBlockWrapperById(heading)) return false;
	const state = _rapierProtectionState(heading);
	if (!state) return false;
	if (state.owned) return true;
	if (state.law !== 'edit') return false;
	const spans = _rapierCurrentBodyBlockSpans();
	const first = spans[state.extent.firstIndex], last = spans[state.extent.lastIndex];
	if (!first || !last) return false;
	return !_rapierDocumentWill().regions.some(region => region.openerStart < last.end && first.start < region.closerEnd);
}

function _rapierProtectionCaretSection() {
	if (rapier.document.docKind !== 'markdown' || rapier.view.mode === 'source') return 0;
	const blocks = rapier.document.blocks || [];
	const selection = window.getSelection && window.getSelection();
	const held = _rapierCommandRuntime.palette && _rapierCommandRuntime.palette.capture;
	const saved = held && held.fallback;
	const wrapper = [
		selection && selection.rangeCount ? selection.anchorNode : null,
		_rapierToolbarRuntime.range?.startContainer,
		_rapierToolbarRuntime.editDiv,
		Number.isFinite(rapier.view.activeBlockId) ? _rapierBlockWrapperById(rapier.view.activeBlockId) : null,
		saved && saved.ranges && saved.ranges.length ? saved.ranges[0].startContainer : null,
		saved ? saved.active : null,
		held ? held.origin : null,
	].reduce((found, candidate) => {
		if (found || !candidate || !candidate.isConnected) return found;
		const element = candidate.nodeType === 1 ? candidate : candidate.parentElement;
		return (element && element.closest && element.closest('.block-wrapper')) || found;
	}, null);
	let index = wrapper ? blocks.findIndex(block => block.id === Number(wrapper.dataset.blockId)) : -1;
	if (index < 0) {
		const target = _rapierCurrentSelectionTarget();
		if (target?.kind === 'block-range') index = blocks.findIndex(block => block.id === target.startBlockId);
		else if (target?.kind === 'markdown-range') index = _rapierMarkdownRangeBlockIndices(target.start, target.start)?.first ?? -1;
	}
	if (index < 0) {
		const first = _rapierOutlineFromBlocks()[0];
		if (first) index = first.blockIndex;
	}
	if (index < 0) return 0;
	let heading = 0;
	for (const entry of _rapierOutlineFromBlocks()) {
		if (entry.blockIndex > index) break;
		heading = Number(blocks[entry.blockIndex].id);
	}
	if (_rapierWillHeadingCanOpen(heading)) return heading;
	for (const entry of _rapierOutlineFromBlocks()) {
		const id = Number(blocks[entry.blockIndex].id);
		if (_rapierWillHeadingCanOpen(id)) return id;
	}
	return 0;
}

const _rapierWillDrafts = { stamp: null, sections: new Map() };
let _rapierWillPopover = null;


function _rapierWillDraftBase(state) {
	return state?.owned ? state.owned.region.law + '\n' + (state.owned.region.intent || '') : '';
}

function _rapierWillDraftFor(heading, state) {
	if (!_rapierMutationStampSharesDocument(_rapierWillDrafts.stamp)) {
		_rapierWillDrafts.sections.clear();
		_rapierWillDrafts.stamp = _rapierMutationStamp();
	}
	const base = _rapierWillDraftBase(state);
	let draft = _rapierWillDrafts.sections.get(heading);
	if (!draft || draft.base !== base) {
		draft = { base, intent: state.owned?.region.intent || '' };
		_rapierWillDrafts.sections.set(heading, draft);
	}
	return draft;
}

function _rapierWillPopoverClose(restoreTarget = true) {
	if (_rapierWillPopover && !_rapierModalCancellable(_rapierWillPopover.dialog)) return false;
	_rapierWillPopover?.dialog.cancel(restoreTarget);
	return true;
}

function _rapierWillPopoverOpen(target) {
	const plate = typeof target === 'number' ? null : target;
	const heading = plate ? _rapierWillPlateHeading(plate) : target;
	const already = _rapierWillPopover && (plate ? _rapierWillPopover.plate === plate : _rapierWillPopover.heading === heading);
	if (!_rapierWillPopoverClose() || already) return false;
	if (!_rapierSettlePendingDocumentChange()) return false;
	const state = heading != null ? _rapierProtectionState(heading) : null;
	if (!state && !plate) { showToast('Can’t read this section’s Will.', 'error'); return false; }
	if (state && !state.owned) {
		const spans = _rapierCurrentBodyBlockSpans();
		const first = spans[state.extent.firstIndex].start, last = spans[state.extent.lastIndex].end;
		const regions = _rapierDocumentWill().regions;
		const owner = regions.find(region => region.start <= first && last <= region.end);
		if (owner) {
			const opener = spans.findIndex(span => span.start === owner.openerStart);
			const ownerHeading = rapier.document.blocks[opener + 1]?.id;
			if (ownerHeading !== heading && _rapierProtectionState(ownerHeading)?.owned?.region === owner) {
				return _rapierWillPopoverOpen(ownerHeading);
			}
		}
		if (state.law !== 'edit' || regions.some(region => region.openerStart < last && first < region.closerEnd)) {
			showToast('Use this section’s own Will icon.', 'info');
			return false;
		}
	}
	const editable = !!state && !rapier.access.readOnly && rapier.view.mode !== 'source';
	const marker = plate ? _rapierWillMarkerOf(_rapierBoundBlock(plate.closest('.block-wrapper'))?.raw || '') : null;
	const law = state?.owned?.region.law || state?.law || marker?.law || 'edit';
	const draft = editable ? _rapierWillDraftFor(heading, state) : { intent: state?.owned?.region.intent || marker?.intent || '' };
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-will-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute('role', 'dialog');
	overlay.setAttribute('aria-labelledby', 'rapier-will-title');
	overlay.innerHTML = '<form class="link-dialog will-controls" novalidate>' +
		'<button type="button" class="settings-info-btn" data-action="information" data-value="will" aria-label="about Will" aria-haspopup="dialog"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg></button>' +
		'<div class="link-dialog__title" id="rapier-will-title">will</div>' +
		'<div class="will-controls__choices" role="group" aria-label="Will type">' +
		_RAPIER_PROTECTION_CHOICES.map(choice => '<label class="will-controls__choice"><input type="radio" name="rapier-will-law" value="' +
			choice.law + '"' + (choice.law === law ? ' checked' : '') + (editable ? '' : ' disabled') + '>' +
			_RAPIER_WILL_LAW_GLYPH[choice.law] + '<span>' + choice.word + '</span></label>').join('') + '</div>' +
		'<label class="will-controls__words"><span class="link-dialog__label">your intent</span>' +
		'<input class="link-dialog__input" type="text" autocomplete="off" enterkeyhint="done" placeholder="what should stay true here?"' +
		(editable ? '' : ' readonly') + '></label>' +
		'<p class="link-dialog__status" role="status" hidden></p><div class="link-dialog__actions">' +
		(editable && state.owned ? '<button type="button" class="link-dialog__btn" data-act="remove">remove</button>' : '') +
		'<span class="link-dialog__spacer"></span><button type="button" class="link-dialog__btn" data-act="cancel">' +
		(editable ? 'cancel' : 'close') + '</button>' +
		(editable ? '<button type="submit" class="link-dialog__btn link-dialog__btn--primary">save</button>' : '') + '</div></form>';
	const input = overlay.querySelector('.will-controls__words input');
	input.value = draft.intent;
	const session = { plate, heading, draft, law, input, overlay, busy: false, dialog: null };
	const retire = () => {
		plate?.setAttribute('aria-expanded', 'false');
		if (_rapierWillPopover === session) {
			_rapierWillPopover = null;
		}
	};
	session.dialog = _rapierBeginEngineDialog(overlay, retire);
	session.dialog.blocking = () => session.busy;
	_rapierWillPopover = session;
	plate?.setAttribute('aria-expanded', 'true');
	hideFormatToolbar();
	input.addEventListener('input', () => { draft.intent = input.value; });
	input.addEventListener('keydown', event => {
		if ((event.ctrlKey || event.metaKey) && /^(?:z|y)$/i.test(event.key)) event.stopPropagation();
	});
	overlay.addEventListener('change', event => {
		if (event.target.name !== 'rapier-will-law' || !editable) return;
		session.law = event.target.value;
		overlay.querySelector('.link-dialog__status').hidden = true;
	});
	overlay.addEventListener('click', event => {
		if (!_rapierModalCancellable(session.dialog)) return;
		const action = event.target.closest?.('[data-act]')?.dataset.act;
		if (action === 'remove') _rapierWillPopoverCommit(session, true);
		else if (action === 'cancel' || event.target === overlay) session.dialog.cancel(true);
	});
	overlay.querySelector('form').addEventListener('submit', event => {
		event.preventDefault();
		if (editable) _rapierWillPopoverCommit(session);
	});
	requestAnimationFrame(() => {
		if (_rapierWillPopover === session) overlay.querySelector(editable ? 'input:checked' : '[data-act="cancel"]')?.focus({preventScroll: true});
	});
	return true;
}

async function _rapierWillPopoverCommit(session, remove = false) {
	if (_rapierWillPopover !== session || session.busy || !_rapierEngineDialogSubmitAdmission(session.dialog)) return false;
	const { input, draft, heading, overlay, dialog } = session;
	const law = remove ? 'edit' : session.law;
	const status = overlay.querySelector('.link-dialog__status');
	const fail = message => { status.textContent = message; status.hidden = false; status.toggleAttribute('data-error', true); };
	let words = '';
	try {
		if (!remove) {
			if (!_rapierProtectionIntentWords(input.value) && law === 'edit') throw new Error('write your intent, or choose another option');
			words = input.value;
		}
	} catch (error) { fail(error.message); input.focus({preventScroll: true}); return false; }
	draft.intent = input.value;
	const stamp = _rapierMutationStamp(), source = _rapierSourceText();
	status.hidden = true;
	session.busy = true;
	const controls = overlay.querySelectorAll('button, input');
	controls.forEach(control => { control.disabled = true; });
	overlay.querySelector('form').setAttribute('aria-busy', 'true');
	let applied = false;
	try { applied = await _rapierProtectionApply(law, heading, words); }
	catch (error) { fail(error?.message || 'the will could not be saved'); }
	session.busy = false;
	if (applied) {
		if (_rapierMutationStampSharesDocument(stamp)) draft.base = _rapierWillDraftBase(_rapierProtectionState(heading));
		if (_rapierWillPopover === session) {
			dialog.cancel(true);
			srAnnounce(remove ? 'Will removed from this section.' : 'Will saved for this section.');
		}
		return true;
	}
	if (_rapierWillPopover !== session) return false;
	controls.forEach(control => { control.disabled = false; });
	overlay.querySelector('form').removeAttribute('aria-busy');
	if (_rapierMutationStampSharesDocument(stamp) && source === _rapierSourceText()) dialog.documentGuard = Object.freeze(_rapierMutationStamp());
	if (status.hidden) fail('the will was not saved; your draft is still here');
	return false;
}
