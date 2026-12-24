// SPDX-License-Identifier: AGPL-3.0-only
(() => {
function _navDom(tag, className, text) {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

function _navCrossSvg() {
	const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
	svg.setAttribute('xmlns', ns);
	svg.setAttribute('width', '22');
	svg.setAttribute('height', '22');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
		svg.appendChild(line);
	}
	return svg;
}

function _navigatorEnsureOverlay() {
	const refs = _rapierUi.refs;
	if (!refs) return null;
	let overlay = document.getElementById('navigator-overlay');
	if (!overlay) {
		overlay = _navDom('dialog', 'settings-overlay restore-modal-overlay');
		overlay.id = 'navigator-overlay';
		overlay.inert = true;
		overlay.setAttribute('aria-hidden', 'true');
		overlay.setAttribute('role', 'dialog');
		overlay.setAttribute('aria-labelledby', 'navigator-title');

		const panel = _navDom('div', 'settings-panel navigator-panel');
		const body = _navDom('div', 'settings-panel__body');

		const titleRow = _navDom('div', 'navigator-title-row');
		const title = _navDom('div', 'settings-section__title', 'headings');
		title.id = 'navigator-title';
		title.setAttribute('tabindex', '-1');
		const closeBtn = _navDom('button', 'navigator-close');
		closeBtn.type = 'button';
		closeBtn.id = 'navigator-close';
		closeBtn.dataset.action = 'navigator-close';
		closeBtn.setAttribute('data-action', 'navigator-close');
		closeBtn.setAttribute('aria-label', 'close navigation');
		closeBtn.appendChild(_navCrossSvg());
		titleRow.append(title, closeBtn);

		const agentAccess = _navDom('div', 'agent-access');
		agentAccess.id = 'agent-access';
		agentAccess.hidden = true;
		const agentDisconnect = _navDom('button', 'settings-action-btn', 'DISCONNECT AGENTS');
		agentDisconnect.type = 'button';
		agentDisconnect.id = 'agent-access-disconnect';
		const agentShare = _navDom('button', 'settings-action-btn', 'SHARE WITH AN AGENT');
		agentShare.type = 'button';
		agentShare.id = 'agent-access-share';
		agentShare.hidden = true;
		agentAccess.append(agentDisconnect, agentShare);

		const actions = _navDom('div', 'navigator-actions');
		actions.id = 'navigator-actions';
		const foldBtn = _navDom('button', 'settings-action-btn navigator-outline-action', 'COLLAPSE');
		foldBtn.type = 'button';
		foldBtn.setAttribute('data-outline-fold-tools', '');
		foldBtn.id = 'navigator-fold';
		foldBtn.dataset.action = 'navigator-fold';
		foldBtn.setAttribute('data-action', 'navigator-fold');
		foldBtn.setAttribute('aria-label', 'collapse all sections');
		foldBtn.setAttribute('aria-pressed', 'false');
		const reorderBtn = _navDom('button', 'settings-action-btn navigator-outline-action', 'REORDER');
		reorderBtn.type = 'button';
		reorderBtn.id = 'navigator-reorder';
		reorderBtn.setAttribute('aria-label', 'reorder sections');
		reorderBtn.setAttribute('aria-controls', 'navigator-outline');
		reorderBtn.setAttribute('aria-pressed', 'false');
		reorderBtn.hidden = true;
		actions.append(foldBtn, reorderBtn);

		const agentRow = _navDom('div', 'agent-row');
		agentRow.id = 'agent-row';
		agentRow.hidden = true;
		const agentLine = _navDom('div', 'agent-row__line');
		const agentWho = _navDom('button', 'agent-row__who');
		agentWho.type = 'button';
		agentWho.id = 'agent-row-who';
		agentWho.setAttribute('aria-expanded', 'false');
		agentWho.setAttribute('aria-controls', 'agent-self');
		agentWho.setAttribute('aria-label', 'name your agent and choose its mark');
		const agentState = _navDom('span', 'agent-row__state');
		agentState.id = 'agent-row-state';
		agentState.setAttribute('role', 'status');
		agentState.setAttribute('aria-live', 'polite');
		agentState.setAttribute('aria-atomic', 'true');
		const agentUnder = _navDom('span', 'agent-row__under');
		agentUnder.id = 'agent-row-under';
		const agentQueued = _navDom('span', 'agent-row__queued');
		agentQueued.id = 'agent-row-queued';
		agentQueued.hidden = true;
		const agentJump = _navDom('button', 'agent-row__verb', 'GO TO CHANGE');
		agentJump.type = 'button';
		agentJump.id = 'agent-row-jump';
		agentJump.hidden = true;
		agentJump.setAttribute('aria-label', 'go to the change');
		agentLine.append(agentWho, agentState, agentUnder, agentQueued, agentJump);

		const agentSelf = _navDom('div', 'agent-self');
		agentSelf.id = 'agent-self';
		agentSelf.hidden = true;
		const agentLede = _navDom('p', 'agent-self__lede', 'Give your agent a name and a mark. It wears them at the circle while it works.');
		const agentSelfName = _navDom('input', 'navigator-outline-filter agent-self__name');
		agentSelfName.id = 'agent-self-name';
		agentSelfName.type = 'text';
		agentSelfName.setAttribute('maxlength', '16');
		agentSelfName.setAttribute('autocomplete', 'off');
		agentSelfName.setAttribute('autocapitalize', 'words');
		agentSelfName.setAttribute('enterkeyhint', 'done');
		agentSelfName.setAttribute('aria-label', "your agent's name");
		const agentMarks = _navDom('div', 'agent-self__marks');
		agentMarks.setAttribute('role', 'radiogroup');
		agentMarks.setAttribute('aria-label', 'mark');
		const ns = 'http://www.w3.org/2000/svg';
		for (const [mark, label] of [['', 'no mark'], ['feather', 'feather'], ['star', 'star'], ['moon', 'moon'], ['sun', 'sun'], ['zap', 'zap'], ['anchor', 'anchor'], ['compass', 'compass'], ['coffee', 'coffee']]) {
			const mBtn = document.createElement('button');
			mBtn.type = 'button';
			mBtn.setAttribute('role', 'radio');
			mBtn.dataset.mark = mark;
			mBtn.setAttribute('data-mark', mark);
			mBtn.setAttribute('aria-label', label);
			mBtn.setAttribute('aria-checked', 'false');
			const mSvg = document.createElementNS(ns, 'svg');
			mSvg.setAttribute('class', 'agent-mark');
			mSvg.setAttribute('viewBox', '0 0 24 24');
			mSvg.setAttribute('aria-hidden', 'true');
			if (mark) {
				const use = document.createElementNS(ns, 'use');
				use.setAttribute('href', '#i-mark-' + mark);
				mSvg.appendChild(use);
			}
			mBtn.appendChild(mSvg);
			agentMarks.appendChild(mBtn);
		}
		agentSelf.append(agentLede, agentSelfName, agentMarks);

		const agentSaid = _navDom('p', 'agent-row__said');
		agentSaid.id = 'agent-row-said';
		agentSaid.hidden = true;
		const agentFollow = _navDom('button', 'settings-action-btn agent-row__follow', 'follow agent');
		agentFollow.type = 'button';
		agentFollow.id = 'agent-row-follow';
		agentFollow.setAttribute('aria-pressed', 'false');
		const agentNoteForm = _navDom('form', 'agent-row__note');
		agentNoteForm.id = 'agent-row-note';
		const agentNoteInput = _navDom('input', 'navigator-outline-filter agent-row__note-input');
		agentNoteInput.id = 'agent-row-note-input';
		agentNoteInput.type = 'text';
		agentNoteInput.setAttribute('autocomplete', 'off');
		agentNoteInput.setAttribute('autocapitalize', 'sentences');
		agentNoteInput.setAttribute('enterkeyhint', 'send');
		agentNoteInput.setAttribute('placeholder', 'message');
		agentNoteInput.setAttribute('aria-label', 'note to your agent');
		const agentSend = _navDom('button', 'settings-action-btn agent-row__send', 'send');
		agentSend.type = 'submit';
		agentSend.id = 'agent-row-send';
		agentSend.disabled = true;
		agentNoteForm.append(agentNoteInput, agentSend);
		agentRow.append(agentLine, agentSelf, agentSaid, agentFollow, agentNoteForm);

		const tools = _navDom('div', 'navigator-outline-tools');
		tools.id = 'navigator-outline-tools';
		const filter = _navDom('input', 'navigator-outline-filter');
		filter.id = 'navigator-outline-filter';
		filter.type = 'search';
		filter.setAttribute('autocomplete', 'off');
		filter.setAttribute('spellcheck', 'false');
		filter.setAttribute('placeholder', 'filter headings');
		filter.setAttribute('aria-label', 'filter headings');
		filter.setAttribute('aria-controls', 'navigator-outline');
		filter.setAttribute('aria-describedby', 'navigator-status');
		tools.appendChild(filter);

		const status = _navDom('div', 'sr-only');
		status.id = 'navigator-status';
		status.setAttribute('role', 'status');
		status.setAttribute('aria-live', 'polite');
		status.setAttribute('aria-atomic', 'true');

		const outline = _navDom('div', 'navigator-outline');
		outline.id = 'navigator-outline';
		outline.setAttribute('aria-busy', 'false');

		const gotoForm = _navDom('form', 'goto-line-form');
		gotoForm.id = 'goto-line-form';
		gotoForm.dataset.composite = 'false';
		gotoForm.setAttribute('data-composite', 'false');
		gotoForm.hidden = true;
		const gotoInput = _navDom('input', 'goto-line-input');
		gotoInput.id = 'goto-line-input';
		gotoInput.type = 'number';
		gotoInput.setAttribute('min', '1');
		gotoInput.setAttribute('max', '1');
		gotoInput.setAttribute('inputmode', 'numeric');
		gotoInput.setAttribute('aria-label', 'line number');
		gotoInput.setAttribute('placeholder', 'line');
		const gotoSubmit = _navDom('button', 'goto-line-submit', 'go');
		gotoSubmit.type = 'submit';
		const expandBtn = _navDom('button', 'goto-line-submit navigator-expand-submit', 'expand');
		expandBtn.type = 'button';
		expandBtn.id = 'navigator-expand';
		expandBtn.hidden = true;
		expandBtn.dataset.action = 'navigator-expand';
		expandBtn.setAttribute('data-action', 'navigator-expand');
		expandBtn.setAttribute('aria-label', 'expand selection to enclosing syntax');
		gotoForm.append(gotoInput, gotoSubmit, expandBtn);

		const gotoRange = _navDom('p', 'goto-line-range');
		gotoRange.id = 'goto-line-range';
		gotoRange.hidden = true;

		body.append(titleRow, agentAccess, actions, agentRow, tools, status, outline, gotoForm, gotoRange);
		panel.appendChild(body);
		overlay.appendChild(panel);

		const restoreModal = refs.restoreModalOverlay || document.getElementById('restore-modal-overlay');
		if (restoreModal && typeof restoreModal.after === 'function') restoreModal.after(overlay);
		else document.body.append(overlay);
		if (typeof _rapierScrollRuntime !== 'undefined') _rapierScrollRuntime.observeEdge?.(overlay);
	}

	if (!overlay._rapierNavigatorBound) {
		overlay._rapierNavigatorBound = true;
		refs.navigatorOverlay = overlay;
		refs.navigatorTitle = document.getElementById('navigator-title');
		refs.navigatorClose = document.getElementById('navigator-close');
		refs.navigatorTools = document.getElementById('navigator-outline-tools');
		refs.navigatorFilter = document.getElementById('navigator-outline-filter');
		refs.navigatorFold = document.getElementById('navigator-fold');
		refs.navigatorStatus = document.getElementById('navigator-status');
		refs.navigatorOutline = document.getElementById('navigator-outline');
		refs.gotoForm = document.getElementById('goto-line-form');
		refs.gotoInput = document.getElementById('goto-line-input');
		refs.navigatorExpand = document.getElementById('navigator-expand');
		refs.gotoRange = document.getElementById('goto-line-range');

		overlay.addEventListener('click', event => { if (event.target === overlay) _sheetsCloseDocumentNavigator(true); });
		document.getElementById('agent-access')?.addEventListener('click', _rapierAgentAccessClicked);
		document.getElementById('agent-row-jump')?.addEventListener('mousedown', event => event.preventDefault());

		refs.navigatorFilter.addEventListener('input', event => _sheetsRenderOutlineFilter(event.target.value));
		refs.navigatorFilter.addEventListener('pointerdown', () => { refs.navigatorFilter._rapierPressed = true; }, true);
		refs.navigatorFilter.addEventListener('keydown', () => { refs.navigatorFilter._rapierPressed = true; }, true);
		refs.navigatorFilter.addEventListener('blur', () => { refs.navigatorFilter._rapierPressed = false; });
		refs.navigatorFilter.addEventListener('focus', () => {
			const filter = refs.navigatorFilter;
			if (filter._rapierPressed || !filter._rapierOpenedAt || _rapierNow() - filter._rapierOpenedAt > 1000) return;
			filter._rapierOpenedAt = 0;
			filter.blur();
			refs.navigatorClose.focus({ preventScroll: true });
		});
		refs.gotoForm.addEventListener('submit', event => {
			event.preventDefault();
			_sheetsGoToLine(refs.gotoInput.value);
		});

		globalThis.RapierCommentsUI?.mountNavigator?.();
		if (typeof _rapierAgentBindNavigator === 'function') _rapierAgentBindNavigator();
		if (typeof _rapierAgentBarRender === 'function') _rapierAgentBarRender();
	}
	return overlay;
}

function _rapierUiOpenNavigator(detail) {
	_navigatorEnsureOverlay();
	const refs = _rapierUi.refs;
	if (rapier.find?.open) {
		const back = _rapierNavigatorRuntime.returnFocus;
		globalThis.RapierFindPart?.setOpen(false);
		if (back && (refs.findBar?.contains(back) || refs.replaceBar?.contains(back)))
			_rapierNavigatorRuntime.returnFocus = refs.find?.isConnected ? refs.find : null;
	}
	const state = _rapierUiNavigator;
	state.kind = detail.kind;
	state.structural = detail.structural === true;
	state.sense = detail.sense || 'headings';
	state.collapsed = false;
	state.totalLines = detail.totalLines || 0;

	state.clearLine = true;
	_sheetsRenderNavigator();
	openDialog(refs.navigatorOverlay, { panel: '.navigator-panel', noreturn: true, noautofocus: true });
	_rapierUiCircleGrowth(refs.navigatorOverlay.querySelector('.navigator-panel'), true);
	if (document.body.classList.contains('rapier-draw-open')) refs.navigatorClose.focus({ preventScroll: true });
	else if (state.kind === 'line') refs.gotoInput.focus({ preventScroll: true });
	else if (state.structural) refs.navigatorTitle.focus({ preventScroll: true });
	else refs.navigatorClose.focus({ preventScroll: true });
}

function _sheetsCloseDocumentNavigator(restoreFocus = true) {
	const returnFocus = _rapierNavigatorRuntime.returnFocus;
	_rapierNavigatorRuntime.returnFocus = null;
	_rapierNavigatorRuntime.travelTicket = null;
	_rapierNavigatorRuntime.open = false;
	_rapierNavigatorRuntime.serial++;
	_rapierNavigatorRuntime.generation++;
	_rapierSetOutlineReorder(false);
	const panel = _rapierUi.refs?.navigatorOverlay?.querySelector('.navigator-panel');

	if (panel && !panel.style.transform) _rapierUiCircleGrowth(panel, false);
	closeDialog(_rapierUi.refs?.navigatorOverlay);
	if (restoreFocus && returnFocus && returnFocus.isConnected && typeof returnFocus.focus === 'function') {
		_rapierFocusAfterNavigatorClose(returnFocus);
	}
	return true;
}

function _rapierRenderNavigatorChecks() {
	document.getElementById('rapier-navigator-checks')?.remove();
	if (rapier.semantic.checkState !== 'current' || !rapier.semantic.issues.length) return;
	const body = document.querySelector('.navigator-panel .settings-panel__body');
	const titleRow = body && body.querySelector('.navigator-title-row');
	if (!body || !titleRow) return;
	const section = document.createElement('section');
	section.id = 'rapier-navigator-checks';
	section.className = 'navigator-checks';
	const title = document.createElement('div');
	title.className = 'navigator-checks__title';
	title.textContent = 'checks';
	section.appendChild(title);
	for (const issue of rapier.semantic.issues) {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'navigator-checks__item';
		const message = document.createElement('span');
		message.className = 'navigator-checks__message';
		message.textContent = issue.message;
		const location = document.createElement('span');
		location.className = 'navigator-checks__location';
		location.textContent = issue.location;
		button.append(message, location);
		button.addEventListener('click', () => {
			try { button.blur(); } catch (_) {}
			_sheetsCloseDocumentNavigator(false);
			void _navigatorRevealCheckIssue(issue.id);
		});
		section.appendChild(button);
	}
	titleRow.insertAdjacentElement('afterend', section);
}

function _rapierNavigatorJumpToOffset(button, textarea, offset, navigatorGuard) {
	if (!_rapierMutationStampIsCurrent(navigatorGuard)) {
		_sheetsCloseDocumentNavigator(false);
		return;
	}
	const travel = _rapierNavigatorRuntime.travelTicket;
	try { button.blur(); } catch (_) {}
	_sheetsCloseDocumentNavigator(false);
	_rapierAfterNavigatorClose(() => {
		if (!_rapierMutationStampIsCurrent(navigatorGuard) ||
				!textarea || !textarea.isConnected ||
				textarea !== document.getElementById('source-textarea')) return;
		const at = _rapierTaPos(offset);
		const window = _rapierHeavyRuntime.window;
		const outside = !!window && (offset < window.startChar || offset > window.endChar);
		if (outside || at < 0 || at > textarea.value.length) {
			if (!window) return;
			textarea.focus({ preventScroll: true });
			_rapierFlatSelectAndReveal(offset, offset, true);
			_rapierSyncSourceLayers();
			_rapierTravelCommit(travel, _rapierTravelDestination('source', offset));
			return;
		}
		textarea.focus({ preventScroll: true });
		textarea.setSelectionRange(at, at);
		const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
		textarea.scrollTop = Math.max(0,
			_rapierLineFromPos(String(textarea.value || ''), at) * lineHeight
				- textarea.clientHeight * .35);
		_rapierSyncSourceLayers();
		_rapierTravelCommit(travel, _rapierTravelDestination('source', offset));
	});
}

function _rapierOutlineDragStart(event) {
	if (!_rapierOutlineReordering() || event.button > 0) return;
	event.preventDefault();
	event.stopPropagation();
	const grip = event.currentTarget, row = grip.closest('.navigator-outline__item'), list = _rapierUi.refs?.navigatorOutline;
	const blockId = Number(row?.dataset.blockId);
	if (!row || !list || !Number.isSafeInteger(blockId)) return;
	try { grip.setPointerCapture(event.pointerId); } catch (_) {}
	const drag = { y: event.clientY, startY: event.clientY, plan: null, target: null, mark: null, origin: null, frame: 0, rows: [], end: false };
	const place = () => {
		let best = null;
		const consider = (index, y) => { if (!best || Math.abs(y - drag.y) < Math.abs(best.y - drag.y)) best = { index, y }; };
		const shown = drag.rows.filter(entry => !entry.row.hidden);
		for (const entry of shown) if (drag.plan.targets.includes(entry.index)) consider(entry.index, entry.row.getBoundingClientRect().top);
		if (drag.end && shown.length) consider(drag.plan.targets.at(-1), shown.at(-1).row.getBoundingClientRect().bottom);
		if (!best) return;
		drag.target = best.index;
		const box = list.getBoundingClientRect(), origin = drag.origin;
		Object.assign(drag.mark.style, { top: (best.y - 2 - origin.top) + 'px', left: (box.left - origin.left) + 'px', width: box.width + 'px' });
	};
	const tick = now => {
		drag.frame = 0;
		const push = _rapierDragEdgeScroll(list, drag, now);
		if (list._rapierOutlineRows) { _rapierOutlineDrawRows(list); drag.collect(); }
		place();
		if (push) drag.frame = requestAnimationFrame(tick);
	};
	const begin = () => {
		drag.plan = _rapierSectionMovePlan(blockId);
		if (!drag.plan) return false;
		const index = id => rapier.document.blocks.findIndex(block => block.id === id);
		const headings = _rapierOutlineFromBlocks(), last = headings.at(-1);
		drag.collect = () => {
			drag.rows = Array.from(list.querySelectorAll('.navigator-outline__item[data-block-id]')).map(entry => ({ row: entry, index: index(Number(entry.dataset.blockId)) }));
			drag.end = !!last && drag.rows.length > 0 && drag.rows.at(-1).index === last.blockIndex &&
				!(list._rapierOutlineRows && list._rapierOutlineRows.to < list._rapierOutlineRows.shown.length - 1);
			drag.rows.forEach(entry => { if (entry.index >= drag.plan.start && entry.index < drag.plan.end) entry.row.setAttribute('data-section-moving', ''); });
		};
		drag.collect();
		drag.mark = document.createElement('div');
		drag.mark.className = 'section-move-mark';
		list.parentElement.appendChild(drag.mark);
		Object.assign(drag.mark.style, { top: '0px', left: '0px', width: '0px' });
		drag.origin = drag.mark.getBoundingClientRect();
		document.documentElement.setAttribute('data-section-dragging', '');
		return true;
	};
	const finish = commit => {
		grip.removeEventListener('pointermove', move);
		grip.removeEventListener('pointerup', up);
		grip.removeEventListener('pointercancel', cancel);
		document.removeEventListener('keydown', escape, true);
		if (drag.frame) cancelAnimationFrame(drag.frame);
		drag.rows.forEach(entry => entry.row.removeAttribute('data-section-moving'));
		drag.mark?.remove();
		document.documentElement.removeAttribute('data-section-dragging');
		if (commit && _rapierOutlineReordering() && drag.plan && drag.target != null && _rapierMoveSection(blockId, drag.target)) _rapierRefreshHeadingOutline(blockId, false);
	};
	const move = e => {
		drag.y = e.clientY;
		if (!drag.plan && (Math.abs(drag.y - drag.startY) < 4 || !begin())) return;
		if (!drag.frame) drag.frame = requestAnimationFrame(tick);
	};
	const up = () => finish(true);
	const cancel = () => finish(false);
	const escape = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } };
	grip.addEventListener('pointermove', move);
	grip.addEventListener('pointerup', up);
	grip.addEventListener('pointercancel', cancel);
	document.addEventListener('keydown', escape, true);
}

function _rapierOutlineMoveKey(event) {
	if (!_rapierOutlineReordering() || event.isComposing || !_rapierIsMoveKey(event)) return;
	const blockId = Number(event.currentTarget.dataset.blockId);
	if (!Number.isSafeInteger(blockId)) return;
	event.preventDefault();
	event.stopPropagation();
	if (_rapierMoveSectionStep(blockId, event.key === 'ArrowDown')) _rapierRefreshHeadingOutline(blockId, true);
}

function _rapierRefreshHeadingOutline(blockId, focus) {
	const host = document.getElementById('editor-blocks'), list = _rapierUi.refs?.navigatorOutline;
	if (!host || !list || !_rapierNavigatorRuntime.open) return;
	const scroll = list.scrollTop;
	renderOutlineList({ clear: true });
	_rapierListHeadingOutline(host);
	_sheetsRenderOutlineFilter(_rapierUiNavigator.filter);
	list.scrollTop = scroll;
	const long = list._rapierOutlineRows, at = long ? long.shown.findIndex(index => long.rows[index].item.blockId === blockId) : -1;
	if (at >= 0 && (at < long.from || at > long.to)) _rapierOutlineDrawRows(list, at - 24, at + 24);
	const row = list.querySelector('.navigator-outline__item[data-block-id="' + blockId + '"]');
	if (!row) return;
	row.scrollIntoView({ block: 'nearest' });
	if (focus) row.focus({ preventScroll: true });
}

function _rapierListHeadingOutline(host) {
	const navigatorGuard = Object.freeze(_rapierMutationStamp());
	const movable = rapier.view.mode !== 'source' && !rapier.access.readOnly && !_rapierNotesPart?.currentFile();
	const blocks = rapier.document.blocks || [];
	const entries = _rapierOutlineFromBlocks();
	let currentIndex = 0;
	for (let index = 0; index < entries.length; index++) {
		const block = blocks[entries[index].blockIndex];
		const wrapper = block && _rapierWysiwygLedger.entries.get(String(block.id))?.wrapper;
		if (!wrapper?.isConnected || wrapper.hidden) continue;
		if (_rapierBlockOffsetTop(wrapper) > host.scrollTop + 72) break;
		currentIndex = index;
	}

	if (!entries.length) {
		const empty = renderOutlineNote('no headings in this document', { terminal: true });
		renderNavigatorStatus(empty ? empty.textContent : '');
	} else {
		renderOutlineRows(entries.map((entry, index) => ({ item: {
				level: entry.level,
				label: entry.label || 'untitled heading',
				blockId: movable && blocks[entry.blockIndex] ? blocks[entry.blockIndex].id : null,
			}, current: index === currentIndex, onActivate: button => {
			if (!_rapierMutationStampIsCurrent(navigatorGuard)) {
				_sheetsCloseDocumentNavigator(false);
				return;
			}
			const targetBlock = blocks[entry.blockIndex];
			const targetBlockId = targetBlock ? targetBlock.id : null;
			const targetWrapper = targetBlockId != null
				? document.querySelector('[data-block-id="' + targetBlockId + '"]') : null;
			const travel = _rapierNavigatorRuntime.travelTicket;
			_rapierRevealSectionForWrapper(targetWrapper);

			try { button.blur(); } catch (_) {}
			_sheetsCloseDocumentNavigator(false);
			_rapierJumpToRenderedHeading('', targetBlockId, travel);
		} })));
	}
}

function _rapierOutlineReordering() {
	return _rapierNavigatorRuntime.open && _rapierUi.refs?.navigatorOutline?.dataset.reorder === 'true';
}

function _rapierSetOutlineReorder(on) {
	const list = _rapierUi.refs?.navigatorOutline;
	if (list) list.dataset.reorder = on ? 'true' : 'false';
	document.getElementById('navigator-reorder')?.setAttribute('aria-pressed', on ? 'true' : 'false');
	for (const row of list?.querySelectorAll('.navigator-outline__item[data-block-id]') ?? []) {
		if (on) row.setAttribute('aria-keyshortcuts', 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown');
		else row.removeAttribute('aria-keyshortcuts');
	}
}

function _sheetsOpenDocumentNavigator(kind, inheritedTravelTicket = null, capturedFocus = null) {
	_navigatorEnsureOverlay();
	_rapierSetOutlineReorder(false);
	const structureKind = kind === 'outline' ? _rapierStructureDocKind() : '';
	const structurePlan = structureKind ? _rapierStructurePlan('outline', null) : null;

	if (kind === 'outline' && structureKind && !structurePlan.structural) kind = 'line';
	const structural = !!(structurePlan && structurePlan.structural);
	renderNavigatorStatus('');
	if (_rapierUi.refs?.navigatorFilter) _rapierUi.refs.navigatorFilter._rapierOpenedAt = _rapierNow();
	_rapierNavigatorRuntime.generation++;
	const active = capturedFocus || (document.activeElement && document.activeElement.isConnected ? document.activeElement : null);
	_rapierNavigatorRuntime.returnFocus = active;
	_rapierNavigatorRuntime.travelTicket = _rapierTravelTicketCurrent(inheritedTravelTicket)
		? inheritedTravelTicket : _rapierTravelBegin(kind === 'outline' ? 'document outline' : 'go to line');
	const navigatorGuard = Object.freeze(_rapierMutationStamp());
	_rapierAgentConnectionsRender();
	_rapierRenderNavigatorChecks();
	if (kind === 'outline' && (rapier.document.docKind === 'markdown' || structural)) {
		const host = document.getElementById('editor-blocks');
		if (!host) return;
		renderOutlineReset({
			noun: structural ? 'declarations' : 'headings',
			busy: structural,
			hideFolds: rapier.view.mode === 'source' || structural,
		});
		renderNavigatorStatus(structural ? 'reading structure' : '');

		if (structural) {
			const textarea = document.getElementById('source-textarea');
			renderOutlineNote('reading structure…');
			const generation = _rapierNavigatorRuntime.generation;
			const plan = structurePlan;
			const job = _rapierStructureJob(plan.request, new AbortController().signal);
			job.then(analysis => {
				const now = _rapierStructurePlan('outline', null);
				if (_rapierNavigatorRuntime.generation !== generation ||
						!_rapierNavigatorRuntime.open ||
						!_rapierMutationStampIsCurrent(navigatorGuard) ||
						!textarea || !textarea.isConnected) return;
				if (!now.structural || now.identityKey !== plan.identityKey ||
						now.capture.source !== plan.capture.source) {
					renderOutlineList({ clear: true, busy: false });
					const unavailable = renderOutlineNote('structure is unavailable for this file',
						{ terminal: true });
					renderNavigatorStatus(unavailable ? unavailable.textContent : '');
					return;
				}
				const entries = (analysis && analysis.ok !== false && analysis.entries) || [];
				const items = entries.map(entry => ({
					level: Math.max(1, Math.min(6, Number(entry.level || 0) + 1)),
					label: String(entry.label || ''),
					offset: Number(entry.start || 0),
				}));
				renderOutlineList({ clear: true, busy: false });
				if (!items.length) {
					const empty = renderOutlineNote(analysis && analysis.status === 'syntax_error'
						? 'syntax could not be read in this file'
						: analysis && analysis.unavailable === 'result_too_large'
							? 'structure is too large to outline for this file'
						: analysis && analysis.ok === false
							? 'structure is unavailable for this file'
						: 'no declarations in this file', { terminal: true });
					renderNavigatorStatus(empty ? empty.textContent : '');
					_sheetsRenderOutlineFilter(_rapierUiNavigator.filter);
					return;
				}
				const caretAt = _rapierAbsPos(Number(textarea.selectionStart || 0));
				let current = 0;
				items.forEach((item, index) => { if (item.offset <= caretAt) current = index; });
				if (analysis.complete !== true) {
					const omitted = (analysis.omissions || []).filter(row => row && row.domain === 'entries')
						.reduce((total, row) => total + Math.max(0, Number(row.omitted || 0)), 0);
					renderOutlineNote(omitted
						? String(omitted) + ' declarations omitted by the structure budget'
						: 'structure is bounded for this file');
				}
				renderOutlineRows(items.map((item, index) => ({ item, current: index === current,
					onActivate: button => _rapierNavigatorJumpToOffset(button, textarea, item.offset, navigatorGuard) })));

				_sheetsRenderOutlineFilter(_rapierUiNavigator.filter);
				requestAnimationFrame(() => {
					if (_rapierNavigatorRuntime.generation !== generation) return;
					const here = _rapierUi.refs.navigatorOutline.querySelector('[data-current="true"]');
					if (here) here.scrollIntoView({ block: 'center' });
				});
			});
		} else {
			_rapierListHeadingOutline(host);
		}

		if (!structural) _sheetsRenderOutlineFilter(_rapierUiNavigator.filter);
		_rapierNavigatorRuntime.open = true;
		_rapierNavigatorRuntime.serial++;
		_rapierUiOpenNavigator({
			kind: 'outline',
			sense: structural ? 'declarations' : 'headings',
			structural,
			totalLines: structural ? _rapierLineCount(structurePlan.capture.source) : 0,
		});
		requestAnimationFrame(() => requestAnimationFrame(() => {
			if (!_rapierMutationStampIsCurrent(navigatorGuard)) return;
			const current = _rapierUi.refs.navigatorOutline.querySelector('[data-current="true"]');
			if (current) current.scrollIntoView({ block: 'center' });
		}));
		return;
	}

	const ta = document.getElementById('source-textarea');
	if (!ta) return;
	const full = rapier.document.docKind === 'markdown' ? ta.value : _rapierSourceText();
	_rapierNavigatorRuntime.open = true;
	_rapierNavigatorRuntime.serial++;
	_rapierUiOpenNavigator({
		kind: 'line',
		totalLines: _rapierLineCount(full),
	});
}

function _sheetsGoToLine(value) {
	const ta = document.getElementById('source-textarea');
	if (!ta) return false;
	const windowed = !!_rapierHeavyRuntime.window;
	const full = rapier.document.docKind === 'markdown' && !windowed ? ta.value : _rapierSourceText();
	const starts = _rapierGetLineStarts(full);
	const requested = parseInt(value, 10);
	if (!Number.isFinite(requested)) return false;
	const line = Math.max(1, Math.min(requested, starts.length));
	const pos = starts[line - 1] == null ? full.length : starts[line - 1];

	const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 20;
	const navigationGuard = Object.freeze(_rapierMutationStamp());
	const navigationDocKind = rapier.document.docKind;
	const navigationMode = rapier.view.mode;
	const travel = _rapierNavigatorRuntime.travelTicket;
	_sheetsCloseDocumentNavigator(false);
	_rapierAfterNavigatorClose(() => {
		if (!_rapierMutationStampIsCurrent(navigationGuard) || !ta.isConnected ||
				ta !== document.getElementById('source-textarea') ||
				rapier.document.docKind !== navigationDocKind ||
				rapier.view.mode !== navigationMode) return;
		ta.focus({ preventScroll: true });
		if (rapier.document.docKind !== 'markdown' || windowed) {
			_rapierFlatSelectAndReveal(pos, pos, true);
		} else {
			try { ta.setSelectionRange(pos, pos); } catch (_) {}
			const localLine = _rapierLineFromPos(ta.value, pos);
			ta.scrollTop = Math.max(0, localLine * lineHeight - ta.clientHeight / 2);
		}
		if (document.documentElement.dataset.linenumbers === 'on') _rapierScheduleGutterLabel();
		_rapierTravelCommit(travel, _rapierTravelDestination('source', pos));
	});
	return true;
}

function _navigatorExpandSelection() {
	const guard = Object.freeze(_rapierMutationStamp());
	const travel = _rapierNavigatorRuntime.travelTicket;
	const restoreSourceFocus = message => {
		const textarea = document.getElementById('source-textarea');
		if (!textarea || !textarea.isConnected) return;
		textarea.focus({ preventScroll: true });
		if (message) srAnnounce(message);
	};
	_sheetsCloseDocumentNavigator(false);
	_rapierAfterNavigatorClose(async () => {
		if (!_rapierMutationStampIsCurrent(guard)) {
			restoreSourceFocus('The document changed before syntax selection could expand.');
			return;
		}
		try {
			const expanded = await _rapierExpandSyntaxSelection();
			if (!_rapierMutationStampIsCurrent(guard)) {
				restoreSourceFocus('The document changed before syntax selection could expand.');
				return;
			}
			if (expanded) {
				const textarea = document.getElementById('source-textarea');
				const offset = _rapierAbsPos(Number(textarea && textarea.selectionStart || 0));
				_rapierTravelCommit(travel, _rapierTravelDestination('source', offset));
			} else restoreSourceFocus('No larger syntax selection is available here.');
		} catch (_) {
			restoreSourceFocus('Syntax selection is unavailable here.');
		}
	});
	return true;
}

function _rapierFuzzySubsequenceScore(needleValue, haystackValue) {
	const needle = String(needleValue || '').toLocaleLowerCase();
	const haystack = String(haystackValue || '').toLocaleLowerCase();
	if (!needle) return 0;
	let cursor = 0;
	let first = -1;
	let last = -1;
	for (let index = 0; index < haystack.length && cursor < needle.length; index++) {
		if (haystack.charAt(index) !== needle.charAt(cursor)) continue;
		if (first < 0) first = index;
		last = index;
		cursor++;
	}
	if (cursor !== needle.length || first !== 0) return -1;
	const spread = Math.max(0, last - first + 1 - needle.length);
	return Math.max(1, 38 - first - spread * 2);
}

function _rapierCommandTokenScore(tokenValue, command) {
	const token = String(tokenValue || '').toLocaleLowerCase();
	const family = command.family && RAPIER_COMMAND_FAMILIES[command.family];
	const fields = [command.label, command.group, family ? family.label : ''].concat(command.keywords || [])
		.map(value => String(value || '').toLocaleLowerCase());
	let best = -1;
	fields.forEach((field, fieldIndex) => {
		const words = field.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
		if (field === token) best = Math.max(best, 130 - fieldIndex);
		if (field.startsWith(token)) best = Math.max(best, 106 - fieldIndex);
		const substring = field.indexOf(token);
		if (substring >= 0) best = Math.max(best, 82 - substring - fieldIndex);
		words.forEach(word => {
			if (word === token) best = Math.max(best, 122 - fieldIndex);
			else if (word.startsWith(token)) best = Math.max(best, 98 - fieldIndex);
			best = Math.max(best, _rapierFuzzySubsequenceScore(token, word) - fieldIndex);
		});
		best = Math.max(best, _rapierFuzzySubsequenceScore(token, field.replace(/\s+/g, '')) - fieldIndex);
	});
	return best;
}

function _rapierCommandFuzzyScore(command, queryValue) {
	const query = String(queryValue || '').trim().toLocaleLowerCase();
	if (!query) return 0;
	const tokens = query.split(/\s+/).filter(Boolean);
	let score = 0;
	for (const token of tokens) {
		const tokenScore = _rapierCommandTokenScore(token, command);
		if (tokenScore < 0) return -1;
		score += tokenScore;
	}
	const label = command.label.toLocaleLowerCase();
	if (label === query) score += 180;
	else if (label.startsWith(query)) score += 90;
	return score;
}

function _rapierPlusTakes(command) {
	return command.id === 'document.protection' || command.askChat === true || command.id !== 'document.spacing' && !/^(?:document|navigate)$/.test(command.group);
}
function _rapierFilteredCommands(queryValue) {
	const query = String(queryValue || '').trim();
	const items = [];
	_rapierCommandList().forEach((command, index) => {
		if (command.hidden || _rapierCommandRuntime.palette?.plus && !_rapierPlusTakes(command) || command.keyboard && !matchMedia('(pointer: fine)').matches) return;
		items.push({ kind: 'leaf', command, index, score: _rapierCommandFuzzyScore(command, query), available: _rapierCommandAvailable(command) });
	});

	if (query) {
		return items.filter(item => item.score >= 0)
			.sort((left, right) => right.score - left.score || left.index - right.index);
	}
	const rows = [];
	const families = new Map();
	for (const item of items) {
		const familyId = item.command.family;
		const family = familyId && RAPIER_COMMAND_FAMILIES[familyId];
		if (!family) {
			if (item.available) rows.push(item);
			continue;
		}
		let row = families.get(familyId);
		if (!row) {
			row = { kind: 'family', familyId, family, index: item.index, members: [], available: false };
			families.set(familyId, row);
			rows.push(row);
		}
		row.members.push(item);
		if (item.available) row.available = true;
	}
	return rows.filter(row => row.available);
}

function _rapierCommandRowKey(row) {
	if (!row) return '';
	if (row.kind === 'family') return 'family:' + row.familyId;
	if (row.kind === 'jump') return 'jump:' + row.jump.kind + ':' + row.jump.id;
	return row.command.id;
}

function _rapierCommandRowLabel(row) {
	if (row.kind === 'family') return row.family.label;
	const family = row.command.family && RAPIER_COMMAND_FAMILIES[row.command.family];
	return family ? family.label + ' · ' + row.command.label : row.command.label;
}

function _sheetsCommandGlyph(source, className) {
	const glyph = document.createElement('span');
	glyph.className = className;
	glyph.setAttribute('aria-hidden', 'true');
	const bar = document.querySelector('#format-toolbar ' + (source.bar || `[data-command="${source.id}"]`) + ' svg');
	if (bar) glyph.appendChild(bar.cloneNode(true));
	else if (source.swatch) {
		const swatch = document.createElement('span');
		swatch.className = 'highlight-swatch highlight-swatch--' + source.swatch;
		glyph.appendChild(swatch);
	} else if (source.colorSwatch) {
		const swatch = document.createElement('span');
		swatch.className = 'color-swatch color-swatch--' + source.colorSwatch;
		glyph.appendChild(swatch);
	} else if (_rapierCommandIconMarkup(source.icon)) {
		glyph.innerHTML = _rapierCommandIconMarkup(source.icon);
	} else {
		glyph.classList.add(className + '--text');
		glyph.textContent = String(source.glyph || '');
	}
	return glyph;
}

function _sheetsCommandPaletteSetStatus(message) {
	const state = _rapierCommandRuntime.palette;
	if (!state) return;
	state.status.textContent = String(message || '');
	state.status.classList.remove('sr-only');
}

function _rapierCommandPaletteMove(direction) {
	const state = _rapierCommandRuntime.palette;
	if (!state || !state.results.length) return;
	state.inputMethod = 'keyboard';
	const enabled = state.results
		.map((row, index) => row.available ? index : -1)
		.filter(index => index >= 0);
	const candidates = enabled.length ? enabled : state.results.map((_row, index) => index);
	let position = candidates.indexOf(state.activeIndex);
	if (direction === 'first') position = 0;
	else if (direction === 'last') position = candidates.length - 1;
	else if (direction > 0) position = position < 0 ? 0 : (position + 1) % candidates.length;
	else position = position < 0 ? candidates.length - 1 : (position - 1 + candidates.length) % candidates.length;
	state.activeIndex = candidates[position];
	_sheetsRenderCommandPalette();
	state.list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

function _rapierCommandPaletteExpand(index) {
	const state = _rapierCommandRuntime.palette;
	const row = state?.results[index];
	if (!row || row.kind !== 'family') return false;
	state.activeIndex = index;
	state.expanded = row.familyId;
	const first = row.members.findIndex(item => item.available);
	state.variantIndex = first < 0 ? 0 : first;
	_sheetsRenderCommandPalette();
	return true;
}

function _rapierCommandPaletteMoveVariant(direction) {
	const state = _rapierCommandRuntime.palette;
	const row = state?.results[state.activeIndex];
	if (!row || row.kind !== 'family' || state.expanded !== row.familyId) return false;
	const count = row.members.length;
	state.inputMethod = 'keyboard';
	state.variantIndex = ((state.variantIndex + direction) % count + count) % count;
	_sheetsRenderCommandPalette();
	return true;
}

function _rapierCommandVariantStrip(state, row, index) {
	const strip = document.createElement('div');
	strip.className = 'command-palette__variants';
	strip.id = 'command-palette-option-' + index;
	strip.setAttribute('role', 'group');
	strip.setAttribute('aria-label', row.family.label);
	row.members.forEach((item, position) => {
		const button = document.createElement('button');
		button.type = 'button';
		button.tabIndex = -1;
		button.id = strip.id + '-' + position;
		button.className = 'command-palette__variant';
		button.setAttribute('role', 'option');
		button.setAttribute('aria-selected', index === state.activeIndex && position === state.variantIndex ? 'true' : 'false');
		button.setAttribute('aria-disabled', item.available ? 'false' : 'true');
		button.setAttribute('aria-label', row.family.label + ', ' + item.command.label);
		button.appendChild(_sheetsCommandGlyph(item.command, 'command-palette__variant-glyph'));
		const label = document.createElement('span');
		label.className = 'command-palette__variant-label';
		label.textContent = item.command.label;
		button.appendChild(label);
		const chord = _rapierChordText(item.command.id);
		if (chord) {
			const hint = document.createElement('span');
			hint.className = 'command-palette__meta';
			hint.textContent = chord;
			button.appendChild(hint);
		}
		button.addEventListener('pointerdown', event => { if (event.pointerType === 'mouse') event.preventDefault(); });
		button.addEventListener('click', event => {
			event.preventDefault();
			event.stopPropagation();
			rapierRunCommand(item.command.id);
		});
		strip.appendChild(button);
	});
	return strip;
}

function _rapierSwitcherBound(text) {
	const s = String(text || '');
	let end = Math.min(80, s.length);
	if (end > 0 && end < s.length) {
		const lead = s.charCodeAt(end - 1);
		if (lead >= 0xD800 && lead <= 0xDBFF) end--;
	}
	return s.slice(0, end);
}

function _rapierSwitcherDocuments() {
	const out = [];
	let recents = [];
	try {
		const read = window.RapierPlatform && window.RapierPlatform.files && window.RapierPlatform.files.recents;
		if (typeof read === 'function') {
			const listed = read();
			if (Array.isArray(listed)) recents = listed;
		}
	} catch (_) {}
	let maxTs = 0;
	for (const recent of recents) {
		const ts = recent && Number(recent.ts);
		if (Number.isFinite(ts) && ts > maxTs) maxTs = ts;
	}
	const authority = String(rapier.identity && rapier.identity.authority || '');
	if (!_rapierNotesOwnTheDocument()) {
		const title = String(rapier.document && rapier.document.filename || 'untitled.md');
		out.push({
			kind: 'document',
			id: 'document:' + (authority || title),
			title,
			first: _rapierSwitcherBound(typeof _rapierSourceText === 'function' ? _rapierSourceText() : ''),
			modified: maxTs + 1,
			current: true,
		});
	}
	const seen = new Set(out.map(row => row.id));
	for (const recent of recents) {
		if (!recent || typeof recent !== 'object') continue;
		const recentAuthority = String(recent.documentAuthority || '');
		if (recentAuthority.startsWith('notes:')) continue;
		if (recentAuthority && recentAuthority === authority) continue;
		const id = recentAuthority || ('recent:' + String(recent.path || recent.key || recent.name || ''));
		if (!id || id === 'recent:' || seen.has(id)) continue;
		seen.add(id);
		out.push({
			kind: 'document',
			id,
			title: String(recent.name || recent.path || 'document'),
			first: '',
			modified: Number.isFinite(Number(recent.ts)) ? Number(recent.ts) : 0,
			recent,
		});
	}
	return out;
}

function _rapierSwitcherCatalogue() {
	const search = _rapierNotesPart?.search;
	if (!search || typeof search.switcherCatalogue !== 'function') return null;
	let index = null;
	try { index = _rapierNotesPart.searchIndex(); } catch (_) { index = null; }
	const state = _rapierCommandRuntime.palette;
	let kept = state && state.switcher;
	if (!kept || kept.index !== index) {
		const rows = search.switcherCatalogue(index);
		kept = {index, rows, notes: rows.length};
		if (state) state.switcher = kept;
	}
	return kept;
}

function _rapierSwitcherJumps(queryValue) {
	if (!String(queryValue || '').trim()) return [];
	const search = _rapierNotesPart?.search;
	if (!search || typeof search.switcherCatalogue !== 'function' || typeof search.rankSwitcher !== 'function') return [];
	let ranked;
	try {
		const kept = _rapierSwitcherCatalogue();
		if (!kept) return [];
		kept.rows.length = kept.notes;
		for (const row of search.switcherCatalogue(null, _rapierSwitcherDocuments())) kept.rows.push(row);
		ranked = search.rankSwitcher(kept.rows, queryValue);
	} catch (_) { return []; }
	if (!Array.isArray(ranked)) return [];
	const jumps = [];
	for (const hit of ranked) {
		if (!hit || (hit.kind !== 'note' && hit.kind !== 'document') || typeof hit.id !== 'string') continue;
		jumps.push({kind: 'jump', jump: hit, available: true});
		if (jumps.length === 8) break;
	}
	return jumps;
}

function _rapierPaletteResults(queryValue) {
	return _rapierCommandRuntime.palette?.plus ? _rapierFilteredCommands(queryValue) : _rapierFilteredCommands(queryValue).concat(_rapierSwitcherJumps(queryValue));
}

function _rapierSwitcherChoose(row) {
	const jump = row && row.jump;
	if (!jump || (jump.kind !== 'note' && jump.kind !== 'document')) return;
	_sheetsCloseCommandPalette(true);
	if (jump.kind === 'note') {
		const openNote = () => _rapierNotesPart?.openNote(jump.id);
		const folder = _rapierNotesPart?.state.index;
		if (!folder && _rapierNotesPart) Promise.resolve(_rapierNotesPart.open()).then(openNote, () => {});
		else Promise.resolve(openNote()).catch(() => {});
		return;
	}
	if (jump.current) return;
	try {
		const openRecent = window.RapierPlatform && window.RapierPlatform.files && window.RapierPlatform.files.openRecent;
		if (typeof openRecent === 'function' && jump.recent) Promise.resolve(openRecent(jump.recent)).catch(() => {});
	} catch (_) {}
}

function _rapierCommandJumpOption(state, row, index) {
	const jump = row.jump;
	const kind = jump.kind === 'note' ? 'note' : 'document';
	const title = String(jump.title || '');
	const option = document.createElement('button');
	option.type = 'button';
	option.tabIndex = -1;
	option.id = 'command-palette-option-' + index;
	option.className = 'command-palette__option command-palette__option--jump';
	option.setAttribute('role', 'option');
	option.setAttribute('aria-selected', index === state.activeIndex ? 'true' : 'false');
	option.setAttribute('aria-disabled', 'false');
	option.setAttribute('aria-label', title + ', ' + kind);
	const glyph = document.createElement('span');
	glyph.className = 'command-palette__glyph command-palette__glyph--text';
	glyph.setAttribute('aria-hidden', 'true');
	glyph.textContent = kind === 'note' ? 'N' : 'D';
	const copy = document.createElement('span');
	copy.className = 'command-palette__copy';
	const label = document.createElement('span');
	label.className = 'command-palette__label';
	label.textContent = title;
	const meta = document.createElement('span');
	meta.className = 'command-palette__meta';
	meta.textContent = kind;
	copy.append(label, meta);
	option.append(glyph, copy);
	option.addEventListener('pointermove', event => {
		if (_rapierCommandRuntime.palette !== state || event.pointerType === 'touch') return;
		state.inputMethod = 'pointer';
		if (state.activeIndex === index) return;
		state.activeIndex = index;
		state.list.querySelectorAll('.command-palette__option').forEach(candidate => {
			candidate.setAttribute('aria-selected', candidate === option ? 'true' : 'false');
		});
		state.input.setAttribute('aria-activedescendant', option.id);
	});
	option.addEventListener('pointerdown', event => { if (event.pointerType === 'mouse') event.preventDefault(); });
	option.addEventListener('click', event => {
		event.preventDefault();
		event.stopPropagation();
		_rapierSwitcherChoose(row);
	});
	return option;
}

function _sheetsRenderCommandPalette() {
	const state = _rapierCommandRuntime.palette;
	if (!state) return;
	const previousKey = _rapierCommandRowKey(state.results[state.activeIndex]);
	state.results = _rapierPaletteResults(state.input.value);
	if (state.expanded && !state.results.some(row => row.kind === 'family' && row.familyId === state.expanded)) state.expanded = '';
	let activeIndex = state.results.findIndex(row => _rapierCommandRowKey(row) === previousKey);
	if (activeIndex < 0 || !state.results[activeIndex]?.available) {
		activeIndex = state.results.findIndex(row => row.available);
	}
	if (activeIndex < 0 && state.results.length) activeIndex = 0;
	state.activeIndex = activeIndex;
	state.list.textContent = '';

	if (!state.results.length) {
		const empty = document.createElement('div');
		empty.className = 'command-palette__empty';
		empty.setAttribute('role', 'status');
		empty.textContent = 'nothing matches';
		state.list.appendChild(empty);
		state.input.removeAttribute('aria-activedescendant');
	} else {
		state.results.forEach((row, index) => {
			const family = row.kind === 'family';
			if (family && state.expanded === row.familyId) {
				state.list.appendChild(_rapierCommandVariantStrip(state, row, index));
				return;
			}
			if (row.kind === 'jump') {
				state.list.appendChild(_rapierCommandJumpOption(state, row, index));
				return;
			}
			const option = document.createElement('button');
			option.type = 'button';
			option.tabIndex = -1;
			option.id = 'command-palette-option-' + index;
			option.className = 'command-palette__option' + (family ? ' command-palette__option--family' : '');
			option.setAttribute('role', 'option');
			option.setAttribute('aria-selected', index === state.activeIndex ? 'true' : 'false');
			option.setAttribute('aria-disabled', row.available ? 'false' : 'true');
			const text = _rapierCommandRowLabel(row);
			option.setAttribute('aria-label', family ? text + ', choices' : text);
			if (family) {
				option.setAttribute('aria-haspopup', 'true');
				option.setAttribute('aria-expanded', 'false');
			}

			const copy = document.createElement('span');
			copy.className = 'command-palette__copy';
			const label = document.createElement('span');
			label.className = 'command-palette__label';
			label.textContent = text;
			const meta = document.createElement('span');
			meta.className = 'command-palette__meta';
			meta.textContent = family ? '' : row.available ? _rapierChordText(row.command.id) : _rapierCommandUnavailableMessage(row.command);
			copy.append(label, meta);
			option.append(_sheetsCommandGlyph(family ? row.family : row.command, 'command-palette__glyph'), copy);
			if (family) {
				const chevron = document.createElement('span');
				chevron.className = 'command-palette__chevron';
				chevron.setAttribute('aria-hidden', 'true');
				chevron.innerHTML = _rapierCommandIconMarkup('chevron-down');
				option.appendChild(chevron);
			}
			option.addEventListener('pointermove', event => {
				if (_rapierCommandRuntime.palette !== state || event.pointerType === 'touch') return;
				state.inputMethod = 'pointer';
				if (state.activeIndex === index) return;
				state.activeIndex = index;
				state.list.querySelectorAll('.command-palette__option').forEach(candidate => {
					candidate.setAttribute('aria-selected', candidate === option ? 'true' : 'false');
				});
				state.input.setAttribute('aria-activedescendant', option.id);
			});
			option.addEventListener('pointerdown', event => { if (event.pointerType === 'mouse') event.preventDefault(); });
			option.addEventListener('click', event => {
				event.preventDefault();
				event.stopPropagation();
				if (family) _rapierCommandPaletteExpand(index);
				else rapierRunCommand(row.command.id);
			});
			state.list.appendChild(option);
		});
		const active = state.results[state.activeIndex];
		const activeId = 'command-palette-option-' + state.activeIndex +
			(active && active.kind === 'family' && state.expanded === active.familyId ? '-' + state.variantIndex : '');
		state.input.setAttribute('aria-activedescendant', activeId);
	}
	state.status.classList.add('sr-only');
	state.status.textContent = state.results.length + (state.results.length === 1 ? ' option' : ' options');
	requestAnimationFrame(() => {
		if (_rapierCommandRuntime.palette === state) {
			state.list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
		}
	});
}

function _sheetsCloseCommandPalette(restoreTarget = true) {
	const state = _rapierCommandRuntime.palette;
	if (!state) return false;
	state.switcher = null;
	_rapierCommandRuntime.palette = null;
	delete document.documentElement.dataset.commandPalette;
	if (state.overlay.parentNode) state.overlay.remove();
	_rapierModalClose(state.record);
	if (restoreTarget && _rapierRestoreCommandPaletteTarget(state.capture)) return true;
	if (restoreTarget) {
		try { state.capture?.origin?.focus?.({ preventScroll: true }); } catch (_) {}
	}
	return !restoreTarget;
}

function _sheetsOpenCommandPalette(initialQuery = '', preCaptured = null, plus = false) {
	if (_rapierMutationBarrierActive() || rapier.composition.block || rapier.composition.source) {
		srAnnounce('Finish the current document edit before opening commands.');
		return false;
	}
	if (!_rapierCommandRuntime.palette && document.querySelector(
			'.settings-overlay.open, .link-dialog__overlay, #rapier-check-dialog')) {
		return false;
	}
	if (_rapierCommandRuntime.palette) {
		const input = _rapierCommandRuntime.palette.input;
		if (initialQuery) input.value = String(initialQuery);
		_sheetsRenderCommandPalette();
		input.focus({ preventScroll: true });
		if (!initialQuery) input.select();
		return true;
	}

	const capture = preCaptured || _rapierCaptureCommandPaletteTarget();
	hideFormatToolbar();
	try { window.getSelection?.()?.removeAllRanges(); } catch (_) {}
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-command-palette';
	overlay.className = 'command-palette__overlay';
	overlay.setAttribute('role', 'dialog');
	overlay.setAttribute('aria-labelledby', 'command-palette-title');
	overlay.innerHTML =
		'<section class="command-palette">' +
			'<div class="command-palette__header">' +
				'<label class="command-palette__search-wrap">' +
					'<svg class="command-palette__search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>' +
					'<span id="command-palette-title" class="sr-only">commands, notes and documents</span>' +
					'<input class="command-palette__input" type="search" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls="command-palette-list" aria-label="' + (plus ? 'search' : 'search commands, notes and documents') + '" placeholder="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">' +
				'</label>' +
				'<button type="button" class="command-palette__close" aria-label="close"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg></button>' +
			'</div>' +
			'<div class="command-palette__list" id="command-palette-list" role="listbox" aria-label="commands, notes and documents"></div>' +
			'<span class="command-palette__status sr-only" role="status" aria-live="polite"></span>' +
		'</section>';
	document.body.appendChild(overlay);
	const record = _rapierModalOpen(overlay, { contain: true, dismiss: () => _sheetsCloseCommandPalette(true) });
	const panel = overlay.querySelector('.command-palette');
	const input = overlay.querySelector('.command-palette__input');
	const list = overlay.querySelector('.command-palette__list');
	const close = overlay.querySelector('.command-palette__close');
	const status = overlay.querySelector('.command-palette__status');
	input.value = String(initialQuery || '');
	_rapierCommandRuntime.palette = {
		overlay, panel, input, list, close, status, capture, record, plus,
		documentGuard: Object.freeze(_rapierMutationStamp()),
		results: [], activeIndex: -1, inputMethod: 'keyboard', expanded: '', variantIndex: 0,
	};
	try { _rapierSwitcherCatalogue(); } catch (_) {}
	document.documentElement.dataset.commandPalette = 'open';
	_sheetsRenderCommandPalette();

	input.addEventListener('input', _sheetsRenderCommandPalette);
	close.addEventListener('click', () => _sheetsCloseCommandPalette(true));
	overlay.addEventListener('click', event => {
		if (event.target !== overlay) return;
		event.stopPropagation();
		_sheetsCloseCommandPalette(true);
	});
	panel.addEventListener('keydown', event => {
		const key = String(event.key || '');
		const chord = _rapierChordOf(event), mod = chord.startsWith('Mod+');
		event.stopPropagation();
		if (event.isComposing || event.keyCode === 229) return;
		if (mod && /^(?:b|f|i|k|n|o|p|s|u|w|y|z|,)$/.test(key.toLocaleLowerCase())) {
			event.preventDefault();
		}
		if (key === 'Escape' || chord === 'Mod+K' || chord === 'Mod+Shift+P') {
			event.preventDefault();
			const state = _rapierCommandRuntime.palette;
			if (key === 'Escape' && state?.expanded) {
				state.expanded = '';
				_sheetsRenderCommandPalette();
				return;
			}
			_sheetsCloseCommandPalette(true);
			return;
		}
		if (key === 'Tab') {
			event.preventDefault();
			const target = document.activeElement === input ? close : input;
			target.focus({ preventScroll: true });
			return;
		}
		if (event.target !== input) return;
		if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
			event.preventDefault();
			_rapierCommandPaletteMove(key === 'Home' ? 'first' : key === 'End' ? 'last' : key === 'ArrowDown' ? 1 : -1);
			return;
		}
		if ((key === 'ArrowRight' || key === 'ArrowLeft') && _rapierCommandPaletteMoveVariant(key === 'ArrowRight' ? 1 : -1)) {
			event.preventDefault();
			return;
		}
		if (key === 'Enter') {
			event.preventDefault();
			const state = _rapierCommandRuntime.palette;
			const row = state?.results[state.activeIndex];
			if (!row) return;
			if (row.kind === 'family') {
				if (state.expanded === row.familyId) {
					const item = row.members[state.variantIndex];
					if (item) rapierRunCommand(item.command.id);
				} else {
					_rapierCommandPaletteExpand(state.activeIndex);
				}
				return;
			}
			if (row.kind === 'jump') {
				_rapierSwitcherChoose(row);
				return;
			}
			rapierRunCommand(row.command.id);
		}
	});
	overlay.addEventListener('focusout', () => queueMicrotask(() => {
		if (_rapierCommandRuntime.palette?.overlay === overlay && !overlay.contains(document.activeElement)) {
			input.focus({ preventScroll: true });
		}
	}));
	requestAnimationFrame(() => {
		if (_rapierCommandRuntime.palette?.overlay !== overlay) return;
		input.focus({ preventScroll: true });
		if (initialQuery) {
			try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
		} else {
			input.select();
		}
	});
	return true;
}

function _rapierToggleOutlineReorder() {
	if (!_rapierNavigatorRuntime.open || document.getElementById('navigator-reorder')?.hidden) return;
	_rapierSetOutlineReorder(!_rapierOutlineReordering());
	_sheetsRenderNavigator();
}

function renderNavigatorStatus(message) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorStatus) return;
	_rapierUiNavigator.status = String(message || '');
	refs.navigatorStatus.textContent = _rapierUiNavigator.status;
}

function renderOutlineReset(model) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOutline) return;
	const root = refs.navigatorOutline;
	_rapierOutlineForgetRows(root);
	root.textContent = '';
	root.dataset.outlineNoun = model.noun;
	root.setAttribute('aria-busy', model.busy ? 'true' : 'false');
	_rapierUiNavigator.busy = !!model.busy;
	_rapierUiNavigator.filter = '';
	refs.navigatorFilter.value = '';

	for (const button of document.querySelectorAll('[data-outline-fold-tools]')) {
		button.hidden = !!model.hideFolds;
	}
}

function renderOutlineNote(text, options) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOutline) return null;
	const note = document.createElement('p');
	note.className = 'navigator-empty';
	if (options && options.terminal) note.dataset.outlineTerminal = 'true';
	note.textContent = String(text || '');
	refs.navigatorOutline.appendChild(note);
	return note;
}

function _rapierOutlineForgetRows(root) {
	const list = root._rapierOutlineRows;
	if (!list) return;
	if (list.frame) cancelAnimationFrame(list.frame);
	root.removeEventListener('scroll', _rapierOutlineScheduleRows);
	root._rapierOutlineRows = null;
}

function renderOutlineList(model) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOutline) return;
	if (model.clear) { _rapierOutlineForgetRows(refs.navigatorOutline); refs.navigatorOutline.textContent = ''; }
	if (model.busy != null) {
		refs.navigatorOutline.setAttribute('aria-busy', model.busy ? 'true' : 'false');
		_rapierUiNavigator.busy = !!model.busy;
	}
}

function _rapierOutlineRow(item, current, onActivate) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'navigator-outline__item';
	button.style.setProperty('--outline-level', String(item.level || 1));
	button.textContent = item.label || 'untitled heading';
	button.dataset.outlineText = button.textContent;
	button.dataset.current = current ? 'true' : 'false';
	if (current) button.setAttribute('aria-current', 'location');
	button.addEventListener('click', () => onActivate(button));
	if (item.blockId != null) {
		button.dataset.blockId = String(item.blockId);
		if (_rapierOutlineReordering()) button.setAttribute('aria-keyshortcuts', 'Alt+Shift+ArrowUp Alt+Shift+ArrowDown');
		const grip = document.createElement('span');
		grip.className = 'navigator-outline__grip';
		grip.setAttribute('aria-hidden', 'true');
		grip.appendChild(_rapierGripIcon());
		grip.addEventListener('pointerdown', _rapierOutlineDragStart);
		grip.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
		button.appendChild(grip);
		button.addEventListener('keydown', _rapierOutlineMoveKey);
	}
	return button;
}

function renderOutlineRows(rows) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOutline) return;
	const root = refs.navigatorOutline;
	if (rows.length <= 1024) {
		const fragment = document.createDocumentFragment();
		for (const row of rows) fragment.appendChild(_rapierOutlineRow(row.item, row.current, row.onActivate));
		root.appendChild(fragment);
		return;
	}
	const spacer = () => { const part = document.createElement('div'); part.setAttribute('aria-hidden', 'true'); return part; };
	const list = { rows, shown: rows.map((_, index) => index), drawn: new Map(), before: spacer(), after: spacer(), height: 48, frame: 0, from: 0, to: -1 };
	root.append(list.before, list.after);
	root._rapierOutlineRows = list;
	root.addEventListener('scroll', _rapierOutlineScheduleRows, { passive: true });
	const current = Math.max(0, rows.findIndex(row => row.current));
	_rapierOutlineDrawRows(root, current - 24, current + 24);
}

function _rapierOutlineScheduleRows(event) {
	const root = event.currentTarget, list = root._rapierOutlineRows;
	if (!list || list.frame) return;
	list.frame = requestAnimationFrame(() => { list.frame = 0; _rapierOutlineDrawRows(root); });
}

function _rapierOutlineDrawRows(root, from = null, to = null) {
	const list = root._rapierOutlineRows;
	if (!list || !list.before.isConnected) return;
	const sample = list.drawn.values().next().value;
	if (sample?.isConnected && sample.offsetHeight) list.height = sample.offsetHeight;
	if (from == null) {
		const origin = list.before.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
		const view = root.clientHeight || 800, top = root.scrollTop - origin;
		from = Math.floor((top - view) / list.height);
		to = Math.ceil((top + 2 * view) / list.height);
	}
	from = Math.max(0, from); to = Math.min(list.shown.length - 1, to);
	if (from === list.from && to === list.to) return;
	list.from = from; list.to = to;
	const wanted = new Set(list.shown.slice(from, to + 1));
	for (const [index, button] of list.drawn) if (!wanted.has(index)) { button.remove(); list.drawn.delete(index); }
	let cursor = list.before.nextSibling;
	for (let at = from; at <= to; at++) {
		const index = list.shown[at];
		let button = list.drawn.get(index);
		if (!button) { const row = list.rows[index]; button = _rapierOutlineRow(row.item, row.current, row.onActivate); list.drawn.set(index, button); }
		if (button === cursor) cursor = cursor.nextSibling;
		else root.insertBefore(button, cursor);
	}
	list.before.style.height = from * list.height + 'px';
	list.after.style.height = Math.max(0, list.shown.length - 1 - to) * list.height + 'px';
}

function _sheetsRenderOutlineFilter(value) {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOutline) return 0;
	const root = refs.navigatorOutline;
	_rapierUiNavigator.filter = String(value || '');
	const terms = String(value || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
	const long = root._rapierOutlineRows;
	const buttons = long ? long.rows : Array.from(root.querySelectorAll('.navigator-outline__item'));
	let visible = 0;
	if (long) {
		long.shown = [];
		long.rows.forEach((row, index) => {
			const haystack = String(row.item.label || 'untitled heading').toLocaleLowerCase();
			if (terms.every(term => haystack.includes(term))) long.shown.push(index);
		});
		visible = long.shown.length;
		long.from = 0; long.to = -1;
		_rapierOutlineDrawRows(root);
	} else buttons.forEach(button => {
		const haystack = String(button.dataset.outlineText || button.textContent || '').toLocaleLowerCase();
		const match = terms.every(term => haystack.includes(term));
		button.hidden = !match;
		if (match) visible++;
	});
	let empty = root.querySelector('[data-outline-filter-empty]');
	const terminal = root.querySelector('[data-outline-terminal]');
	const noun = String(root.dataset.outlineNoun || 'headings');
	if (root.getAttribute('aria-busy') === 'true') {
		empty?.remove();
		renderNavigatorStatus('reading structure');
		return visible;
	}
	if (!visible && terms.length && !terminal) {
		if (!empty) {
			empty = document.createElement('p');
			empty.className = 'navigator-empty';
			empty.dataset.outlineFilterEmpty = 'true';
			empty.textContent = 'no matching ' + noun;
			root.appendChild(empty);
		}
	} else empty?.remove();
	if (terminal) {
		renderNavigatorStatus(terminal.textContent || '');
	} else if (terms.length) {
		renderNavigatorStatus(visible
			? String(visible) + ' matching ' + (visible === 1
				? (noun === 'declarations' ? 'declaration' : 'heading') : noun)
			: 'no matching ' + noun);
	} else if (buttons.length) {
		renderNavigatorStatus(String(buttons.length) + ' ' + (buttons.length === 1
			? (noun === 'declarations' ? 'declaration' : 'heading') : noun));
	}
	return visible;
}

function _sheetsRenderNavigator() {
	const refs = _rapierUi.refs;
	if (!refs?.navigatorOverlay) return;
	const state = _rapierUiNavigator;
	const outline = state.kind === 'outline';
	refs.navigatorTitle.textContent = document.body.classList.contains('rapier-draw-open') ? 'comments and agent'
		: state.structural ? 'declarations' : (outline ? globalThis.RapierWords?.say(state.sense) ?? state.sense : 'go to line');
	refs.navigatorTools.hidden = !outline;
	refs.navigatorOutline.hidden = !outline;
	refs.navigatorFilter.setAttribute('placeholder', 'filter ' + (globalThis.RapierWords?.say(state.sense) ?? state.sense));
	refs.navigatorFilter.setAttribute('aria-label', 'filter ' + (globalThis.RapierWords?.say(state.sense) ?? state.sense));
	refs.navigatorFold.setAttribute('aria-label',
		state.collapsed ? 'expand all sections' : 'collapse all sections');
	refs.navigatorFold.setAttribute('aria-pressed', state.collapsed ? 'true' : 'false');
	refs.navigatorFold.textContent = state.collapsed ? 'EXPAND' : 'COLLAPSE';
	const hasOutline = outline && !state.structural && !document.body.classList.contains('rapier-draw-open');
	refs.navigatorFold.hidden = !hasOutline || rapier.view.mode === 'source';
	const canReorder = hasOutline && state.sense === 'headings' && rapier.view.mode !== 'source' &&
		!rapier.access.readOnly && !_rapierNotesPart?.currentFile();
	const reorder = document.getElementById('navigator-reorder'), actions = document.getElementById('navigator-actions');
	reorder.hidden = !canReorder;
	reorder.onclick = _rapierToggleOutlineReorder;
	_rapierSetOutlineReorder(canReorder && _rapierOutlineReordering());
	actions.hidden = refs.navigatorFold.hidden && reorder.hidden && !actions.querySelector('#document-comments');
	const lineForm = state.kind === 'line' || state.structural;
	refs.gotoForm.hidden = !lineForm;
	refs.gotoForm.dataset.composite = state.structural ? 'true' : 'false';
	refs.gotoInput.max = String(state.totalLines || 1);
	if (state.clearLine) { state.clearLine = false; refs.gotoInput.value = ''; }
	refs.navigatorExpand.hidden = !state.structural;
	refs.gotoRange.hidden = !lineForm;
	refs.gotoRange.textContent = '1 – ' + (state.totalLines || 1);
}

async function _navigatorRevealCheckIssue(issueId) {
	const current = _rapierCurrentDocumentIssue(issueId);
	if (!current) return false;
	const { issue } = current;
	const requestGuard = Object.freeze(_rapierMutationStamp());
	const start = Number(issue.targetStart);
	const end = Number(issue.targetEnd);
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return false;
	if (rapier.view.mode !== 'source') {
		if (!await _rapierUiRequestSourceView({guard: () => _rapierMutationStampIsCurrent(requestGuard)})) return false;
	}
	const textarea = document.getElementById('source-textarea');
	if (!textarea || !_rapierMutationStampIsCurrent(requestGuard) || end > rapier.document.source.length) return false;
	const revealGuard = Object.freeze(_rapierMutationStamp());
	const revealToken = rapier.view.restoreToken;
	_rapierClearCheckEmphasis();
	_rapierAfterNavigatorClose(() => {
		let attempts = 0;
		function revealWhenVisible() {
			if (!_rapierMutationStampIsCurrent(revealGuard) ||
					revealToken !== rapier.view.restoreToken || rapier.compare?.active ||
					rapier.view.mode !== 'source' ||
					rapier.document.source.readSlice(start, end) !== String(issue.expectedText || '')) {
				_rapierClearCheckEmphasis();
				return;
			}
			const sourceMode = document.getElementById('source-mode');
			const visible = !!sourceMode && getComputedStyle(sourceMode).display !== 'none' &&
				sourceMode.getClientRects().length > 0;
			if (!visible && attempts++ < 30) {
				requestAnimationFrame(revealWhenVisible);
				return;
			}
			if (!visible) {
				showToast('Couldn’t open the source.', 'error');
				return;
			}
			textarea.focus({ preventScroll: true });
			_rapierFlatSelectAndReveal(start, end, false);
			const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
			const line = _rapierLineFromPos(textarea.value, _rapierTaPos(start));
			textarea.scrollTop = Math.max(0, line * lineHeight - textarea.clientHeight * .38);
			textarea.classList.add('rapier-check-emphasis');
			_rapierSemanticRuntime.emphasis = {
				issueId: issue.id, start, end,
				timer: setTimeout(_rapierClearCheckEmphasis, 8000),
			};
			_rapierSyncSourceLayers();
		}
		revealWhenVisible();
	});
	return true;
}

function _navigatorCloseCheckSheet(restoreFocus = true) {
	const overlay = document.getElementById('rapier-check-dialog');
	if (!overlay) return false;
	if (_rapierDialogRuntime.active?.overlay === overlay) {
		return _rapierDialogRuntime.active.close(restoreFocus !== false);
	}
	overlay.remove();
	return true;
}

function _navigatorCloseCheckSheetFromBackdrop(event) {
	if (event.target === event.currentTarget) _navigatorCloseCheckSheet(true);
}

function _navigatorCheckActionLabel(action) {
	if (action === 'add-note') return 'add note';
	if (action === 'add-destination') return 'add destination';
	if (action === 'choose-heading') return 'choose heading';
	if (action === 'close-fence') return 'close fence';
	return '';
}

function _navigatorOpenCheckSheet(issueId) {
	const current = _rapierCurrentDocumentIssue(issueId);
	if (!current) return false;
	const issue = current.issue;
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-check-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute('role', 'dialog');
	overlay.setAttribute('aria-labelledby', 'rapier-check-dialog-title');
	const dialog = document.createElement('div');
	dialog.className = 'link-dialog';
	const title = document.createElement('div');
	title.id = 'rapier-check-dialog-title';
	title.className = 'link-dialog__title';
	title.textContent = 'check';
	const message = document.createElement('p');
	message.className = 'check-dialog__message';
	message.textContent = issue.kind === 'unclosed-fence' && issue.evidence.closingMarker
		? issue.message + ' Insert a closing line: ' + issue.evidence.closingMarker
		: issue.message;
	const actions = document.createElement('div');
	actions.className = 'link-dialog__actions';
	const spacer = document.createElement('span');
	spacer.className = 'link-dialog__spacer';
	const close = document.createElement('button');
	close.type = 'button'; close.className = 'link-dialog__btn'; close.textContent = 'close';
	close.addEventListener('click', () => _navigatorCloseCheckSheet(true));
	actions.append(spacer, close);
	const label = _navigatorCheckActionLabel(issue.action);
	if (label) {
		const action = document.createElement('button');
		action.type = 'button'; action.className = 'link-dialog__btn link-dialog__btn--primary'; action.textContent = label;
		action.addEventListener('click', () => {
			if (issue.action !== 'choose-heading' && issue.action !== 'add-destination') {
				_navigatorCloseCheckSheet(false);
			}
			void _navigatorRunCheckAction(issue.id);
		});
		actions.appendChild(action);
	}
	dialog.append(title, message, actions);
	overlay.appendChild(dialog);
	overlay.addEventListener('click', _navigatorCloseCheckSheetFromBackdrop);
	_rapierBeginEngineDialog(overlay, null);
	requestAnimationFrame(() => close.focus());
	return true;
}

function _navigatorDefinitionInsertPlan(_issue, source, definition) {
	const parts = _rapierSplitOpeningFrontmatter(source);
	const newline = source.includes('\r\n') ? '\r\n' : '\n';
	const definitions = (rapier.semantic.facts || []).filter(fact =>
		fact && (fact.kind === 'link-definition' || fact.kind === 'footnote-definition' || fact.kind === 'abbreviation-definition') &&
		Number(fact.sourceEnd) >= parts.bodyOffset
	).sort((a, b) => Number(a.sourceEnd) - Number(b.sourceEnd));
	if (definitions.length) {
		const after = Number(definitions.at(-1).sourceEnd);
		return { absoluteStart: after, text: newline + definition, caretAbsolute: after + newline.length + definition.length };
	}
	const body = parts.body;
	const separator = !body ? '' : /(?:\r?\n){2}$/.test(body) ? '' : /\r?\n$/.test(body) ? newline : newline + newline;
	return { absoluteStart: source.length, text: separator + definition, caretAbsolute: source.length + separator.length + definition.length };
}

async function _navigatorApplyCheckSourceEdit(issueId, absoluteStart, absoluteEnd, inserted, caretAbsolute) {
	const current = _rapierCurrentDocumentIssue(issueId);
	if (!current || _rapierReadOnlyBlocked()) return false;
	const { source } = current;
	const start = Number(absoluteStart);
	const end = Number(absoluteEnd);
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > source.length) return false;
	const live = _rapierSourceText();
	if (live !== source) return false;
	const removed = live.slice(start, end);
	const text = String(inserted == null ? '' : inserted);
	const caret = Math.max(0, Number(caretAbsolute) || 0);
	try {
		await _rapierWithCompoundTransaction({ operation: 'document.check-action' }, async () => {
			const applied = await _rapierApplyCanonicalSplices([{ pos: start, removed, inserted: text }], {
				operation: 'document.check-action',
				selectionBefore: { start, end },
				selectionAfter: { start, caret, end: caret },
			});
			if (!applied) throw new Error('The document-check target changed before commit.');
		});
	} catch (error) {
		try { console.warn('[rapier] document-check repair was not applied', error); } catch (_) {}
		return false;
	}
	if (!rapierSetMode('source')) return true;
	const focusGuard = Object.freeze(_rapierMutationStamp());
	requestAnimationFrame(() => {
		if (!_rapierMutationStampIsCurrent(focusGuard) || rapier.view.mode !== 'source') return;
		const textarea = document.getElementById('source-textarea');
		if (!textarea) return;
		try { textarea.focus({ preventScroll: true }); textarea.setSelectionRange(caret, caret); } catch (_) {}
		const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 22;
		textarea.scrollTop = Math.max(0, _rapierLineFromPos(textarea.value, caret) * lineHeight - textarea.clientHeight * .38);
		_rapierSyncSourceLayers();
	});
	return true;
}

function _navigatorOpenCheckHeadingChooser(issueId) {
	const current = _rapierCurrentDocumentIssue(issueId);
	if (!current) return false;
	const headings = (rapier.semantic.facts || []).filter(fact => fact && fact.kind === 'heading' && fact.normalizedKey);
	if (!headings.length) return false;
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-check-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute('role', 'dialog');
	overlay.setAttribute('aria-labelledby', 'rapier-check-heading-title');
	const dialog = document.createElement('div');
	dialog.className = 'link-dialog';
	const title = document.createElement('div');
	title.id = 'rapier-check-heading-title';
	title.className = 'link-dialog__title';
	title.textContent = 'choose heading';
	const list = document.createElement('div'); list.className = 'check-heading-list';
	headings.forEach(heading => {
		const button = document.createElement('button');
		button.type = 'button'; button.className = 'navigator-outline__item';
		button.style.setProperty('--outline-level', String(Number(heading.evidence && heading.evidence.level) || 1));
		button.textContent = heading.label || heading.normalizedKey;
		button.addEventListener('click', async () => {
			const revalidated = _rapierCurrentDocumentIssue(issueId);
			if (!revalidated) { _navigatorCloseCheckSheet(); return; }
			const issue = revalidated.issue;
			_navigatorCloseCheckSheet(false);
			const replacement = '#' + String(heading.normalizedKey);
			await _navigatorApplyCheckSourceEdit(issue.id, issue.targetStart, issue.targetEnd, replacement, issue.targetStart + replacement.length);
		});
		list.appendChild(button);
	});
	dialog.append(title, list); overlay.appendChild(dialog);
	overlay.addEventListener('click', _navigatorCloseCheckSheetFromBackdrop);
	_rapierBeginEngineDialog(overlay, null);
	requestAnimationFrame(() => list.querySelector('button')?.focus());
	return true;
}

async function _navigatorRunCheckAction(issueId) {
	const current = _rapierCurrentDocumentIssue(issueId);
	if (!current) return false;
	const { issue, source } = current;
	if (issue.action === 'add-note') {
		const label = String(issue.normalizedKey || '');
		if (!label) return false;
		const definition = '[^' + label + ']: ';
		const plan = _navigatorDefinitionInsertPlan(issue, source, definition);
		return _navigatorApplyCheckSourceEdit(issue.id, plan.absoluteStart, plan.absoluteStart, plan.text, plan.caretAbsolute);
	}
	if (issue.action === 'add-destination') {
		const rawLabel = String(issue.evidence && issue.evidence.rawLabel || '');
		if (!rawLabel || _rapierNormalizeReferenceLabel(rawLabel) !== issue.normalizedKey) return false;
		if (typeof _openLinkDialog !== 'function' && (!await _rapierPartReady('sheets') || !_rapierCurrentDocumentIssue(issueId))) return false;
		_openLinkDialog({
			url: '', canClear: false, title: 'destination', okLabel: 'add',
			onOk: async value => {
				const latest = _rapierCurrentDocumentIssue(issue.id);
				const destination = String(value || '').trim();
				if (!latest || !destination) return;
				const definition = '[' + rawLabel + ']: ' + destination;
				const plan = _navigatorDefinitionInsertPlan(latest.issue, latest.source, definition);
				await _navigatorApplyCheckSourceEdit(latest.issue.id, plan.absoluteStart, plan.absoluteStart, plan.text, plan.caretAbsolute);
			},
		});
		return true;
	}
	if (issue.action === 'choose-heading') return _navigatorOpenCheckHeadingChooser(issue.id);
	if (issue.action === 'close-fence') {
		const marker = String(issue.evidence && issue.evidence.closingMarker || '');
		if (!marker) return false;
		const newline = source.includes('\r\n') ? '\r\n' : '\n';
		const end = Number(issue.sourceEnd);
		const before = source.slice(0, end);
		const insertion = (before.endsWith('\n') ? '' : newline) + marker;
		return _navigatorApplyCheckSourceEdit(issue.id, end, end, insertion, end + insertion.length);
	}
	return false;
}

_rapierNavigatorPart = Object.freeze({
	ensureOverlay: _navigatorEnsureOverlay,
	openPalette: _sheetsOpenCommandPalette,
	closePalette: _sheetsCloseCommandPalette,
	paletteStatus: _sheetsCommandPaletteSetStatus,
	openNavigator: _sheetsOpenDocumentNavigator,
	closeNavigator: _sheetsCloseDocumentNavigator,
	expandSelection: _navigatorExpandSelection,
	renderNavigator: _sheetsRenderNavigator,
	openCheckSheet: _navigatorOpenCheckSheet,
	closeCheckSheet: _navigatorCloseCheckSheet,
	runCheckAction: _navigatorRunCheckAction,
});
})();
