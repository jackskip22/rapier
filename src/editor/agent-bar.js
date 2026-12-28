function _rapierMountAgentNote() {
	if (document.getElementById('agent-note') || typeof document.body?.append !== 'function') return;
	const holder = document.createElement('template');
	holder.innerHTML = '<div class="agent-note" id="agent-note" hidden role="status" aria-live="polite" aria-atomic="true"><button type="button" class="agent-note__open" id="agent-note-open"><span class="agent-note__who"></span><span class="agent-note__said"></span></button><button type="button" class="agent-note__undo" id="agent-note-paint" hidden>paint</button><button type="button" class="agent-note__undo" id="agent-note-undo" hidden>undo</button><button type="button" class="agent-note__undo" id="agent-note-go" hidden>see it</button></div>';
	(document.querySelector('.rapier-draw-toolbar') || document.body).append(holder.content);
}
_rapierMountAgentNote();
function _rapierTravelDestinationForResolved(resolved) {
	if (!resolved) return null;
	if (resolved.kind === 'travel-block') {
		const index = rapier.document.blocks.findIndex(block => block.id === resolved.block?.id);
		return index < 0 ? null : _rapierTravelDestination(
			'markdown', _rapierBlockSourceStart(index) + resolved.start);
	}
	if (resolved.kind === 'document-range') {
		return _rapierTravelDestination('source', resolved.start);
	}
	if (resolved.kind === 'markdown-range') {
		return _rapierTravelDestination('markdown', resolved.start);
	}
	const index = rapier.document.blocks.findIndex(block => block.id === resolved.startBlock?.id);
	if (index < 0) return null;
	const text = String(resolved.startText || '');
	const ratio = text.length ? _rapierClamp(Number(resolved.start) / text.length, 0, 1) : 0;
	return _rapierTravelDestination('markdown',
		_rapierBlockSourceStart(index) + Math.round(rapier.document.blocks[index].raw.length * ratio));
}
const _RAPIER_OUTLINE_LABEL_LIMIT = 64;
function _rapierOutlineDisplayLabel(label) {
	const text = String(label || '');
	return text.length > _RAPIER_OUTLINE_LABEL_LIMIT
		? text.slice(0, _RAPIER_OUTLINE_LABEL_LIMIT - 1) + '…'
		: text;
}
const _RAPIER_REVEAL_ALIGN_FRAMES = 6;
function _rapierScrollResolvedIntoView(resolved) {
	const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
	if (resolved.kind === 'document-range') {
		const textarea = document.getElementById('source-textarea');
		if (!textarea) return { reason: 'surface_missing' };

		const local = _rapierTaPos(resolved.start);
		if (local < 0 || local > textarea.value.length) return { reason: 'target_outside_source_window' };
		const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
		const top = Math.max(0, _rapierLineFromPos(textarea.value, local) * lineHeight - textarea.clientHeight / 2);
		const scrolled = Math.abs(textarea.scrollTop - top) > 1;
		if (scrolled) textarea.scrollTo({ top, behavior });
		return { reason: '', element: textarea, scroller: textarea, scrolled };
	}

	const region = resolved.kind === 'markdown-range'
		? _rapierMarkdownRangeBlockIndices(resolved.start, resolved.end)
		: null;
	if (resolved.kind === 'markdown-range' && !region) return { reason: 'surface_missing' };
	const blockId = region ? rapier.document.blocks[region.first].id : resolved.startBlock.id;
	const wrapper = document.querySelector('[data-block-id="' + blockId + '"]');
	const host = document.getElementById('editor-blocks');
	if (!wrapper || !host) return { reason: 'surface_missing' };

	_rapierRevealSectionForWrapper(wrapper);
	const rect = wrapper.getBoundingClientRect();
	const view = host.getBoundingClientRect();
	const scrolled = rect.top < view.top || rect.bottom > view.bottom;
	if (scrolled) wrapper.scrollIntoView({ block: 'center', behavior });
	return { reason: '', element: wrapper, scroller: host, scrolled };
}
function _rapierAwaitScrollRest(scroller, signal) {
	return new Promise(resolve => {
		let done = false;
		const settle = value => {
			if (done) return;
			done = true;
			scroller.removeEventListener('scrollend', settle);
			if (signal && abort) {
				try { signal.removeEventListener('abort', abort); } catch (_) {}
			}
			requestAnimationFrame(() => resolve(value !== false));
		};
		const abort = () => settle(false);
		scroller.addEventListener('scrollend', settle, { once: true });
		if (signal && typeof signal.addEventListener === 'function') {
			signal.addEventListener('abort', abort, { once: true });
			if (signal.aborted === true) abort();
		}
	});
}
async function _rapierSettleRevealScroll(scroll, signal, restoreToken) {
	const owns = () => (!signal || signal.aborted !== true) &&
		(restoreToken === null || restoreToken === rapier.view.restoreToken);
	if (!scroll.scrolled) return owns();
	if (!await _rapierAwaitScrollRest(scroll.scroller, signal) || !owns()) return false;

	if (scroll.element === scroll.scroller) return true;
	for (let attempt = 0; attempt < _RAPIER_REVEAL_ALIGN_FRAMES; attempt++) {
		if (!owns() || !scroll.element.isConnected) return false;
		const view = scroll.scroller.getBoundingClientRect();
		const rect = scroll.element.getBoundingClientRect();
		const delta = rect.top - (view.top + Math.max(0, (view.height - rect.height) / 2));
		if (Math.abs(delta) <= 1) return true;
		const previous = scroll.scroller.scrollTop;
		scroll.scroller.scrollTop = Math.max(0, previous + delta);
		if (scroll.scroller.scrollTop === previous) return true;
		await new Promise(resolve => requestAnimationFrame(resolve));
	}
	return owns();
}
Object.assign(_rapierAgentBar, {
	invocations: new Set(), renderFrame: 0,
	work: null, workAuthority: '', workEpoch: 0, workTimer: 0,
	connectedUntil: 0, connectedAuthority: '', connectedEpoch: 0, connectedTimer: 0,
	acornUntil: 0, acornLast: '', acornTimer: 0, acornAuthority: '', acornEpoch: 0, painting: false,
});
Object.seal(_rapierAgentBar);
const _RAPIER_ACORN_LINGER_MS = 4000;
const _RAPIER_AGENT_CONNECTED_MS = 1800000;
function _rapierAgentBarMarkAcorn(invocation) {
	if (!invocation || !invocation.structural) return;
	const bar = _rapierAgentBar;
	bar.acornUntil = _rapierNow() + _RAPIER_ACORN_LINGER_MS;
	bar.acornAuthority = String(invocation.documentAuthority || '');
	bar.acornEpoch = Number(invocation.documentEpoch || 0);
	bar.acornLast = String(invocation.operation || '');
	clearTimeout(bar.acornTimer);
	bar.acornTimer = setTimeout(() => { bar.acornTimer = 0; _rapierAgentBarRender(); }, _RAPIER_ACORN_LINGER_MS + 60);
}
function _rapierAgentBarDisconnected() {
	const bar = _rapierAgentBar;
	bar.invocations.clear();
	bar.connectedUntil = 0; bar.connectedAuthority = ''; bar.connectedEpoch = 0;
	clearTimeout(bar.connectedTimer); bar.connectedTimer = 0;
	bar.acornUntil = 0; bar.acornAuthority = ''; bar.acornEpoch = 0; bar.acornLast = '';
	clearTimeout(bar.acornTimer); bar.acornTimer = 0;
	_rapierAgentBarRender();
}
function _rapierAgentBarMarkConnected(invocation) {
	const bar = _rapierAgentBar;
	bar.connectedAuthority = String(invocation.documentAuthority || '');
	bar.connectedEpoch = Number(invocation.documentEpoch || 0);
	bar.connectedUntil = _rapierNow() + _RAPIER_AGENT_CONNECTED_MS;
	clearTimeout(bar.connectedTimer);

	bar.connectedTimer = setTimeout(() => {
		bar.connectedTimer = 0;
		_rapierAgentBarRender();
	}, _RAPIER_AGENT_CONNECTED_MS + 60);
}
function _rapierAgentConnected() {
	if (globalThis.RapierPlatform?.host?.canMessageAgent === true) return true;
	const bar = _rapierAgentBar;
	if (!bar.connectedUntil) return false;
	return bar.connectedAuthority === String(rapier.identity.authority || '') &&
		bar.connectedEpoch === Number(rapier.identity.epoch || 0) &&
		_rapierNow() < bar.connectedUntil;
}
const _rapierAgentNote = Object.seal({ text: '', identity: null });
function _rapierAgentNoteText() {
	const parked = _rapierWaitPendingHere() || _rapierHostedAskHere();
	if (parked && parked.event === 'message' && parked.prompt) return String(parked.prompt);
	return _rapierAgentNote.identity && _rapierIdentityIsCurrent(_rapierAgentNote.identity)
		? _rapierAgentNote.text : '';
}
function _rapierAgentNoteRetire() {
	if (_rapierAgentSpell.kind === 'invite' && _rapierAgentInviteEnd('declined')) return;
	_rapierAgentNote.text = '';
	_rapierAgentNote.identity = null;
	_rapierAgentSpell.kind = '';
	_rapierAgentSpell.pending = false;
	_rapierAgentInviteBack();
}
function _rapierAgentNoteSet(text, kind = 'said') {
	if (kind !== 'invite' && _rapierAgentInvitation.current) {
		if (kind === 'arrived' || kind === 'finished') return;
		_rapierAgentInviteAside();
	}
	_rapierAgentNote.text = String(text || '');
	_rapierAgentNote.identity = _rapierAgentNote.text ? _rapierDocumentIdentity() : null;
	_rapierAgentSpell.kind = _rapierAgentNote.text ? kind : '';
}
function _rapierAgentNoteShow(lifetime = 0) {
	_rapierAgentSpell.pending = true;
	clearTimeout(_rapierAgentSpell.noteTimer);
	if (lifetime) _rapierAgentSpell.noteTimer = setTimeout(_rapierAgentNoteQuiet, lifetime);
	_rapierAgentBarRender();
}
function _rapierStructuralIdentityMoving() {
	return !!(_rapierMutationBarrierActive() || _rapierEditingRuntime.pasteJob ||
		rapier.composition.block || rapier.composition.source || rapier.sourceTransition.busy ||
		rapier.undo.flatBurstOpen || !_rapierHistoryIsComplete());
}
function _rapierStructuralIdentityCurrent(identity) {
	if (!identity || typeof identity !== 'object') return false;
	if (_rapierStructuralIdentityMoving()) return false;
	if (String(identity.authority || '') !== String(rapier.identity.authority || '') ||
			Number(identity.epoch || 0) !== Number(rapier.identity.epoch || 0) ||
			String(identity.filename || '') !== String(rapier.document.filename || '') ||
			Number(identity.revision || 0) !== Number(rapier.revision.settled || 0) ||
			Number(identity.generation || 0) !== Number(rapier.revision.generation || 0)) return false;

	const actual = rapier.document.source.integrity();
	return Number(identity.chars || 0) === actual.chars &&
		String(identity.fnv || '') === actual.fnv && String(identity.adler || '') === actual.adler;
}
function _rapierAgentBarSymbol() {
	const held = _rapierAgentBar.symbol;
	if (!held || !_rapierStructureDocKind()) return '';

	const identity = held.identity || {};
	const metadataCurrent = String(identity.authority || '') === String(rapier.identity.authority || '') &&
		Number(identity.epoch || 0) === Number(rapier.identity.epoch || 0) &&
		String(identity.filename || '') === String(rapier.document.filename || '') &&
		Number(identity.revision || 0) === Number(rapier.revision.settled || 0) &&
		Number(identity.generation || 0) === Number(rapier.revision.generation || 0);
	const moving = _rapierStructuralIdentityMoving();
	return metadataCurrent && !moving ? held.label : '';
}
function _rapierAgentBarTarget() {
	let at = 0;
	let target = null;
	const authority = String(rapier.identity.authority || '');
	const epoch = Number(rapier.identity.epoch || 0);
	for (const record of _rapierLiveContexts.values()) {

		if (record.delivered !== true || record.observedBy?.kind !== 'agent' ||
				record.createdAt <= at ||
				record.documentAuthority !== authority || record.documentEpoch !== epoch) continue;
		at = record.createdAt;
		target = record.target;
	}
	let blockId = null;
	if (target && target.kind === 'block-range') blockId = target.startBlockId;
	else if (target && target.kind === 'markdown-range') {
		const region = _rapierMarkdownRangeBlockIndices(target.start, target.end);
		blockId = region ? rapier.document.blocks[region.first].id : null;
	}
	for (const transaction of _rapierRecentTransactions()) {

		if (transaction.actor?.kind !== 'agent' || transaction.documentAuthority !== authority ||
				Number(transaction.createdAt) < at) continue;
		const affected = transaction.affectedBlockIds;
		if (!affected || !affected.length) continue;
		at = Number(transaction.createdAt);
		blockId = affected[0];
	}
	const block = blockId == null
		? null : (rapier.document.blocks || []).find(item => item.id === blockId);

	return block && document.querySelector('[data-block-id="' + block.id + '"]')
		? { kind: 'block-range', startBlock: block, endBlock: block, startText: '', start: 0, end: 0 }
		: null;
}
function _rapierAgentBarHeadingOfBlock(blockId) {
	const index = (rapier.document.blocks || []).findIndex(block => block.id === blockId);
	if (index < 0) return '';
	let label = '';
	for (const entry of _rapierOutlineFromBlocks()) {
		if (entry.blockIndex > index) break;
		label = entry.label;
	}
	return _rapierOutlineDisplayLabel(label);
}
function _rapierAgentBarHeading(target) {
	return _rapierAgentBarHeadingOfBlock(target.startBlock.id);
}
function _rapierAgentBarHandleBlock(handleId) {
	const record = _rapierLiveContexts.get(String(handleId || ''));
	const target = record && record.target;
	if (!target) return null;
	if (target.kind === 'block-range') return target.startBlockId;
	if (target.kind === 'markdown-range') {
		const region = _rapierMarkdownRangeBlockIndices(target.start, target.end);
		return region ? rapier.document.blocks[region.first].id : null;
	}
	return null;
}
function _rapierAgentBarInvocationStructural(operation, input) {
	if (rapier.document.docKind === 'markdown') return operation === 'document.outline' ||
		(operation === 'document.find' && !!(input && typeof input.kind === 'string'));
	if (!_rapierStructureDocKind()) return false;
	if (operation === 'document.find') return !!(input && typeof input.kind === 'string');
	return operation === 'document.outline' || operation === 'document.read' ||
		operation === 'document.edit';
}
function _rapierAgentBarInvocationPaints(operation, input) {
	if (!['edit', 'document.edit', 'agent'].includes(operation) || !input || typeof input !== 'object') return false;
	const paint = /rapier-(?:water|paint)\b|"(?:kind|recognized)"\s*:\s*"paint"/, seen = new Set();
	const look = value => typeof value === 'string' ? paint.test(value) : !!value && typeof value === 'object' && !seen.has(value) &&
		(seen.add(value), Object.values(value).some(look));
	return look(input);
}
function _rapierAgentPaintedId(input) {
	let id = '';
	const look = value => { if (typeof value === 'string') { for (const match of value.matchAll(/```rapier-(?:water|paint|draw)\b[^\n]*?\bid=([A-Za-z0-9_-]+)/g)) id = match[1]; }
		else if (value && typeof value === 'object') Object.values(value).forEach(look); };
	look(input);
	return id;
}
function _rapierAgentPaintedPicture(id) {
	if (!id) return null;
	const blocks = rapier.document.blocks, marker = '<!-- rapier-block:' + id + ' ';
	const at = blocks.findIndex(block => typeof block.raw === 'string' && block.raw.includes(marker));
	for (let index = Math.max(at, 0); at >= 0 && index < Math.min(blocks.length, at + 3); index++) {
		const image = _rapierBlockWrapperById(blocks[index].id)?.querySelector('[data-rapier-markdown-image]');
		if (image) return { block: blocks[index], image };
	}
	return null;
}
function _rapierAgentBarInvocationBlocks(operation, input) {
	const request = input && typeof input === 'object' ? input : {};
	const words = [request.text, ...(Array.isArray(request.changes) ? request.changes.flatMap(change => [change?.old, change?.after, change?.before]) : [])]
		.filter(text => typeof text === 'string' && text);
	if (['edit', 'show'].includes(operation) && rapier.document.docKind === 'markdown') {
		const source = _rapierSourceText();
		return words.map(text => {
			const at = source.indexOf(text), offset = at < 0 ? null : _rapierBodyOffsetOfCanonical(at);
			const region = Number.isSafeInteger(offset) && _rapierMarkdownRangeBlockIndices(offset, offset + text.length);
			return region ? rapier.document.blocks[region.first].id : null;
		});
	}
	if (operation === 'editor.reveal' ||
			(operation === 'document.wait_for_user' && request.context_handle)) {
		return [_rapierAgentBarHandleBlock(request.context_handle)];
	}
	if (operation === 'document.edit') {
		return (Array.isArray(request.edits) ? request.edits : [])
			.map(edit => _rapierAgentBarHandleBlock(edit && edit.context_handle));
	}
	if (operation === 'document.read') {
		const ref = String(request.target?.ref || '');
		const outline = _rapierParseOutlineRef(ref);
		if (outline) {
			const ticket = _rapierOutlineTickets.get(outline.ticketId);
			const index = ticket && ticket.byToken.get(outline.token);
			const witness = index == null ? null : ticket.witnesses[index];
			return [witness && witness.blockId != null ? witness.blockId : null];
		}
		const focus = /^rfoc_([0-9a-f]{16})$/.exec(ref);
		if (focus) {
			const ticket = _rapierFocusTickets.get(focus[1]);
			const blockId = ticket && ticket.witness ? ticket.witness.blockId : null;
			return [blockId != null ? blockId : null];
		}
		return [null];
	}
	return null;
}
const _RAPIER_AGENT_DOING = Object.freeze({
	'document.observe': 'Looking', 'document.outline': 'Mapping', 'document.find': 'Searching',
	'document.read': 'Reading', 'document.edit': 'Editing',
	'document.undo': 'Undoing a change', 'comparison.present': 'Comparing', 'editor.reveal': 'Pointing',
	'document.save': 'Saving', 'document.replace': 'Opening a file', 'document.wait_for_user': 'Waiting',
});
function _rapierAgentBarActiveHeading(invocations) {
	let heading = '';
	for (const invocation of invocations) {
		if (!invocation.blocks || !invocation.blocks.length) return '';
		for (const blockId of invocation.blocks) {
			const label = blockId == null ? '' : _rapierAgentBarHeadingOfBlock(blockId);
			if (!label) return '';
			if (!heading) heading = label;
			else if (heading !== label) return '';
		}
	}
	return heading;
}
function _rapierStructureActiveHere(invocations) {
	const active = _rapierStructureRuntime.active;
	if (!active || !active.request || !(active.invocationIds instanceof Set)) return false;
	const identity = active.request.identity || active.request.after?.identity || active.request.before?.identity;
	if (!_rapierStructuralIdentityCurrent(identity)) return false;
	for (const invocation of invocations || []) {
		if (invocation && invocation.id && active.invocationIds.has(String(invocation.id))) return true;
	}
	return false;
}
async function _rapierAgentBarJump() {
	const target = _rapierAgentBarTarget();
	if (!target) return false;
	const travel = _rapierTravelBegin('jump to agent');
	const restoreToken = rapier.view.restoreToken;
	const scroll = _rapierScrollResolvedIntoView(target);
	if (scroll.reason) return false;
	const settled = await _rapierSettleRevealScroll(scroll, null, restoreToken);
	if (scroll.scrolled) _rapierTravelCommit(travel, _rapierTravelDestinationForResolved(target));
	return settled;
}
function _rapierAgentPresence(target, word, acorn, location, active, reading = false) {
	globalThis.RapierChanges?.presence({active, target});
	const state = word === 'WORKING' ? 'working' : word || _rapierAgentSpell.kind === 'invite' ? 'settled' : '';
	const witnessed = word ? String(word) + (location ? ' ' + location : '') : '';

	if (renderScrollFabPresence(state, witnessed, acorn, reading)) _rapierRefreshScrollFabs();
	_rapierAgentPresenceLine(word);
}
function _rapierAgentPresenceLine(word) {
	const line = document.getElementById('agent-note');
	if (!line) return;
	const painting = !!_rapierAgentBar.painting;
	const said = painting ? 'Painting' : word || _rapierAgentSpell.kind === 'invite' ? _rapierAgentNoteText() : '';
	if (!said) _rapierAgentNoteRetire();
	const saidNode = line.querySelector('.agent-note__said');
	if (saidNode.textContent !== said) saidNode.textContent = said;
	_rapierAgentWho(line.querySelector('.agent-note__who'));
	const undo = document.getElementById('agent-note-undo'), undoHidden = painting || !(_rapierAgentSpell.kind === 'finished' && _rapierAgentSpell.undo.length);
	if (undo.hidden !== undoHidden) undo.hidden = undoHidden;
	const paint = document.getElementById('agent-note-paint'), paintHidden = undoHidden || !_rapierAgentPaintedPicture(_rapierAgentSpell.painted);
	if (paint && paint.hidden !== paintHidden) paint.hidden = paintHidden;
	const go = document.getElementById('agent-note-go'), goHidden = painting || _rapierAgentSpell.kind !== 'invite';
	if (go.hidden !== goHidden) go.hidden = goHidden;
	if (line.hidden !== !said) line.hidden = !said;
	_rapierAgentNotePlace(line);
}
function _rapierAgentBarRenderSoon() {
	if (_rapierAgentBar.renderFrame) return;
	const later = typeof requestAnimationFrame === 'function' && !document.hidden
		? requestAnimationFrame : (fn => setTimeout(fn, 16));
	_rapierAgentBar.renderFrame = later(() => {
		_rapierAgentBar.renderFrame = 0;
		_rapierAgentBarRender();
	});
}
function _rapierAgentBarRender(presence = null) {
	const bar = _rapierAgentBar;
	if (presence && typeof presence === 'object') {
		bar.work = presence;
		bar.workAuthority = String(rapier.identity.authority || '');
		bar.workEpoch = Number(rapier.identity.epoch || 0);
		clearTimeout(bar.workTimer);
		bar.workTimer = 0;
		const ends = (presence.pointers || []).filter(pointer => pointer.status === 'shown' && pointer.expiresAt > Date.now())
			.map(pointer => pointer.expiresAt);
		if (ends.length) bar.workTimer = setTimeout(() => { bar.workTimer = 0; _rapierAgentBarRender(); }, Math.max(0, Math.min(...ends) - Date.now()));
	}
	const row = document.getElementById('agent-row');
	if (row) _rapierAgentFollowRender();
	const note = document.getElementById('agent-row-note-input');
	const send = document.getElementById('agent-row-send');

	const target = _rapierAgentBarTarget();
	const symbol = _rapierAgentBarSymbol();
	const authority = String(rapier.identity.authority || '');
	const epoch = Number(rapier.identity.epoch || 0);
	const parked = _rapierWaitPendingHere() || _rapierHostedAskHere() || ([..._rapierAgentBar.invocations].some(invocation =>
		invocation.ask && invocation.documentAuthority === authority) ? { event: 'message', prompt: '', watch: null } : null);

	const executing = [..._rapierAgentBar.invocations].filter(invocation =>
		!invocation.ask && !(parked && invocation.operation === 'document.wait_for_user') &&
		invocation.documentAuthority === authority && invocation.documentEpoch === epoch);
	_rapierAgentBar.painting = executing.some(invocation => invocation.painting);
	const connected = _rapierAgentConnected();
	const work = bar.workAuthority === authority && bar.workEpoch === epoch ? bar.work : null;
	const pointing = !!work?.pointers?.some(pointer => pointer.status === 'shown' && pointer.expiresAt > Date.now());
	const asking = parked ? 1 : 0;
	const working = executing.length > 0 || Number(work?.inFlight || 0) - asking > 0;
	const active = working || pointing;
	if (!row) {
		const present = active || parked !== null || target !== null || symbol !== '' || connected;
		const word = !present ? '' : working ? 'WORKING' : parked ? 'WAITING' : (pointing || target !== null || symbol !== '') ? 'AGENT' : 'CONNECTED';
		_rapierAgentPresence(target, word, false, '', active);
		return;
	}

	const holding = !!note && !note.disabled && (note.value !== '' || document.activeElement === note);
	const hidden = !(active || parked !== null || target !== null || symbol !== '' || connected || holding);
	if (row.hidden !== hidden) row.hidden = hidden;

	const parkedNow = !!(parked && parked.event === 'message' && parked.reply);
	const app = _rapierHostedTalk();
	const spoken = row.hidden ? [] : app ? Array.from({ length: app.status.messagesQueued || 0 }) : _rapierMessageQueueHere();
	const hosted = (globalThis.RAPIER_APPS_HOST === true || (globalThis.RapierPlatform?.environment?.id === 'speedracer' && !parkedNow)) && !app;
	const box = document.getElementById('agent-row-note');
	if (box && box.hidden !== hosted) box.hidden = hosted;
	if (note) {
		if (note.disabled !== (row.hidden || hosted)) note.disabled = row.hidden || hosted;
		const placeholder = parkedNow ? 'reply to ' + _rapierAgentName()
			: spoken.length ? 'message queued' : 'message ' + _rapierAgentName();
		if (note.placeholder !== placeholder) note.placeholder = placeholder;
	}
	if (send && send.disabled !== (row.hidden || hosted)) send.disabled = row.hidden || hosted;

	const queuedLine = document.getElementById('agent-row-queued');
	if (queuedLine) {
		if (queuedLine.hidden !== (spoken.length === 0)) queuedLine.hidden = spoken.length === 0;
		const queuedText = spoken.length === 1 ? '1 MESSAGE QUEUED' : spoken.length + ' MESSAGES QUEUED';
		if (queuedLine.textContent !== queuedText) queuedLine.textContent = queuedText;
	}
	if (row.hidden) {

		const state = document.getElementById('agent-row-state');
		if (state?.textContent) state.textContent = '';
		const under = document.getElementById('agent-row-under');
		if (under?.textContent) under.textContent = '';
		const gone = document.getElementById('agent-row-said');
		if (gone) { if (gone.textContent) gone.textContent = ''; if (!gone.hidden) gone.hidden = true; }
		const jump = document.getElementById('agent-row-jump');
		if (!jump.hidden) jump.hidden = true;
		_rapierAgentHereRender([]);
		_rapierAgentPresence(target, '', false);
		return;
	}
	_rapierAgentWho(document.getElementById('agent-row-who'));
	_rapierAgentHereRender([_rapierAgentWroteBlock(), ...(working ? executing.flatMap(invocation => invocation.blocks || []) : [])]);
	const parkedMessage = parkedNow;
	const settledHeading = target ? _rapierAgentBarHeading(target) : '';
	let word;
	let heading;
	if (working) {
		word = 'WORKING';
		heading = _rapierAgentBarActiveHeading(executing);
	} else if (parked) {
		word = 'WAITING';
		const anchor = parked.watch && parked.watch.markerAnchor;
		heading = anchor && anchor.kind === 'block-range'
			? _rapierAgentBarHeadingOfBlock(anchor.startBlock.id) : '';
	} else if (pointing || target !== null || symbol !== '') {

		word = 'AGENT';
		heading = settledHeading;
	} else {

		word = 'CONNECTED';
		heading = '';
	}
	if (row.dataset.presence !== word.toLowerCase()) row.dataset.presence = word.toLowerCase();

	const state = document.getElementById('agent-row-state');
	const stateText = word === 'WAITING' ? 'WAITING FOR YOU' : word;
	if (state.textContent !== stateText) state.textContent = stateText;

	const usingAcorn = executing.some(invocation => invocation.structural) || _rapierStructureActiveHere(executing);
	if (usingAcorn) {
		bar.acornUntil = _rapierNow() + _RAPIER_ACORN_LINGER_MS;
		bar.acornAuthority = authority;
		bar.acornEpoch = epoch;
		bar.acornLast = (executing.find(invocation => invocation.structural) || {}).operation || bar.acornLast;
		clearTimeout(bar.acornTimer);

		bar.acornTimer = setTimeout(() => { bar.acornTimer = 0; _rapierAgentBarRender(); }, _RAPIER_ACORN_LINGER_MS + 60);
	}

	const lingering = !usingAcorn && _rapierNow() < bar.acornUntil &&
		bar.acornAuthority === authority && bar.acornEpoch === epoch;
	const acorn = usingAcorn || lingering && (!!_rapierStructureDocKind() || rapier.document.docKind === 'markdown');
	const done = {
		'document.outline': 'mapped the structure', 'document.find': 'searched the syntax',
		'document.read': 'read a declaration', 'document.edit': 'edited and re-parsed',
	};

	const doing = executing.length === 1 ? (executing[0].painting ? 'Painting' : _RAPIER_AGENT_DOING[executing[0].operation] || _RAPIER_AGENT_DOING['document.' + executing[0].operation] || 'Working') : (working ? 'Working' : pointing ? 'Pointing' : '');

	const where = parkedMessage ? ''
		: doing ? (usingAcorn ? 'Using Acorn · ' : '') + doing + (heading ? ' under ' + heading : (symbol ? ' in ' + symbol : ''))
		: lingering ? 'Acorn ' + ((_rapierStructureDocKind() && done[bar.acornLast]) || 'read the structure')
		: (heading ? 'Under ' + heading : (symbol ? 'in ' + symbol : ''));
	const underLine = document.getElementById('agent-row-under');
	if (underLine.textContent !== where) underLine.textContent = where;

	const said = document.getElementById('agent-row-said');
	const saidText = _rapierAgentNoteText();
	if (said) {
		if (said.textContent !== saidText) said.textContent = saidText;
		if (said.hidden !== !saidText) said.hidden = !saidText;
	}
	const jump = document.getElementById('agent-row-jump');
	if (jump.hidden !== !target) jump.hidden = !target;

	const toWait = !!(parked && parked.watch && parked.watch.markerAnchor);
	const jumpText = toWait ? 'GO TO AGENT' : 'GO TO CHANGE';
	if (jump.textContent !== jumpText) jump.textContent = jumpText;
	const jumpLabel = toWait ? 'go to where your agent is waiting'
		: (settledHeading ? 'go to the change under ' + settledHeading : 'go to the change');
	if (jump.getAttribute('aria-label') !== jumpLabel) jump.setAttribute('aria-label', jumpLabel);
	_rapierAgentPresence(target, word, acorn, where, active, usingAcorn);
}
function _rapierAgentNoteQuiet() {
	const line = document.getElementById('agent-note');
	if (line) line.classList.remove('visible');
}
function _rapierAgentNoteTouched(event) {
	const target = event.target, type = event.type;
	if (target && typeof target.closest === 'function' && target.closest('#agent-note')) return;
	if (type === 'keydown' && /^(Tab|Shift|Control|Alt|Meta)$/.test(event.key)) return;
	if (type === 'keydown') _rapierAgentInvitation.keyAt = _rapierNow();
	if (_rapierAgentInvitation.current) { if (type === 'keydown' && !_rapierAgentInvitation.current.stays) _rapierAgentInviteEnd('declined'); return; }
	_rapierAgentNoteQuiet();
	if (_rapierAgentInvitation.waiting && _rapierAgentSpell.kind !== 'ask') _rapierAgentNoteRetire();
}
let _rapierAgentNoteComposing = false;
function _rapierBindAgentNoteInput(input) {
	if (!input) return;
	function applyLimit(event) {
		if (_rapierAgentNoteComposing || event.isComposing) return;
		const {text, truncated} = globalThis.RapierAgentCatalog.clipHumanMessage(input.value);
		if (truncated) input.value = text;
	}
	input.addEventListener('compositionstart', () => { _rapierAgentNoteComposing = true; });
	input.addEventListener('compositionend', event => {
		_rapierAgentNoteComposing = false;
		applyLimit(event);
	});
	input.addEventListener('input', applyLimit);
}
function _rapierHostedAskHere() {
	const ask = _rapierHostedTalk()?.status.ask;
	return ask ? { event: 'message', prompt: ask.question || '', watch: null, reply: () => {} } : null;
}
function renderScrollFabPresence(state, witnessed, acorn, active) {
	const fab = document.getElementById('scroll-fab');
	if (!fab) return false;

	const resting = String(fab.getAttribute('aria-label') || '').split(' — ')[0];
	const nextLabel = witnessed ? resting + ' — ' + witnessed : resting;
	const glyph = document.getElementById('scroll-fab-acorn');
	const mark = state && !acorn ? _rapierAgentSelf().mark : '';
	const worn = document.getElementById('scroll-fab-mark');
	if (worn && (worn.dataset.mark || '') !== mark) {
		worn.dataset.mark = mark;
		worn.replaceChildren(...(mark ? [_rapierAgentMarkNode(mark)] : []));
	}

	if ((fab.dataset.presence || '') === state && fab.getAttribute('aria-label') === nextLabel &&
			(!glyph || (glyph.hidden === !acorn && (glyph.dataset.active === 'true') === !!active))) return false;
	if (state) fab.dataset.presence = state; else delete fab.dataset.presence;
	if (state) fab.dataset.tip = 'Agent connected. Tap for status, messages and changes.';
	else delete fab.dataset.tip;
	fab.setAttribute('aria-label', nextLabel);
	if (glyph) {
		glyph.hidden = !acorn;
		if (active) glyph.dataset.active = 'true'; else delete glyph.dataset.active;
	}
	return true;
}

function _rapierAgentMarker(resolved, label) {
	let style = document.getElementById('rapier-agent-presence-style');
	if (!style) {
		style = document.createElement('style');
		style.id = 'rapier-agent-presence-style';
		style.textContent = '.rapier-agent-presence{position:fixed;z-index:2147482000;pointer-events:none;display:flex;align-items:center;gap:5px;padding:3px 5px;background:var(--color-text);color:var(--color-bg,#fff);font:560 9px/1.2 Rapier Sans,system-ui;letter-spacing:var(--track-caps)}.rapier-agent-presence::before{content:"";width:2px;height:18px;background:var(--color-accent,#12a594)}';
		document.head.append(style);
	}
	const region = resolved.kind === 'markdown-range'
		? _rapierMarkdownRangeBlockIndices(resolved.start, resolved.end)
		: null;
	const blockId = resolved.kind === 'markdown-range'
		? (region ? rapier.document.blocks[region.first].id : null)
		: resolved.kind === 'block-range' ? resolved.startBlock.id : null;
	const element = blockId == null
		? document.getElementById('source-textarea')
		: document.querySelector('[data-block-id="' + blockId + '"]');

	if (!element) return () => {};
	const marker = document.createElement('div');
	marker.className = 'rapier-agent-presence';
	const text = String(label || 'AGENT').slice(0, 16).toUpperCase();
	marker.dataset.markerLabel = text;
	marker.textContent = text;

	if (blockId != null) element.classList.add('block-wrapper--selection-live');
	document.body.append(marker);
	const position = () => {
		if (!marker.isConnected) return;
		if (!element.isConnected) { marker.remove(); return; }

		const visible = element.getClientRects().length > 0;
		marker.style.display = visible ? '' : 'none';
		if (!visible) return;
		const rect = element.getBoundingClientRect();
		const width = marker.offsetWidth;
		const height = marker.offsetHeight;

		const frame = _rapierViewportFrame();
		const anchorLeft = rect.left - frame.originX;

		let left = anchorLeft - width - 6;
		let top = rect.top;
		if (left < 6) {
			left = anchorLeft;
			top = rect.top - height - 4;
			if (top < 6) top = rect.top + 4;
		}
		marker.style.left = Math.max(6, Math.min(frame.width - width - 6, left)) + 'px';
		marker.style.top = Math.max(6, Math.min(frame.height - height - 6, top)) + 'px';
	};
	position(); requestAnimationFrame(position);
	return () => { element.classList.remove('block-wrapper--selection-live'); marker.remove(); };
}

const _RAPIER_WAIT_TICK_MS = 100;

const _RAPIER_WAIT_SELECTION_QUIET_MS = 400;
const _RAPIER_WAIT_EDIT_QUIET_MS = 900;
const _RAPIER_WAIT_TEXT_LIMIT = 1500;
const _RAPIER_MESSAGE_QUEUE_LIMIT = 5;
const _rapierMessageQueue = Object.seal({ authority: '', epoch: 0, minted: 0, dropped: 0, messages: [] });

function _rapierMessageQueueHere() {
	const queue = _rapierMessageQueue;
	if (queue.authority === String(rapier.identity.authority || '') &&
			queue.epoch === Number(rapier.identity.epoch || 0)) return queue.messages;
	queue.authority = String(rapier.identity.authority || '');
	queue.epoch = Number(rapier.identity.epoch || 0);
	queue.dropped = 0;
	queue.messages = [];
	return queue.messages;
}

function _rapierMessageReferentFreeze() {
	const revision = Number(rapier.revision.settled || 0);
	const draw = typeof _rapierDrawContext === 'function' ? _rapierDrawContext() : null;
	if (draw && draw.open) {
		const blockId = draw.occurrence?.blockId;
		const figureIds = Array.isArray(draw.selectedObjects)
			? draw.selectedObjects.map(id => String(id)).slice(0, 64) : [];
		const target = { kind: 'drawing' };
		if (blockId != null && blockId !== '') {
			const n = Number(blockId);
			target.blockId = Number.isSafeInteger(n) ? n : String(blockId);
		}
		if (figureIds.length) target.figureIds = figureIds;
		return { target, revision };
	}
	const sel = typeof _rapierCurrentSelectionTarget === 'function' ? _rapierCurrentSelectionTarget() : null;
	if (!sel) return { target: null, revision };
	if (sel.kind === 'block-range') {
		const target = {
			kind: 'selection',
			blockId: sel.startBlockId,
			start: Number(sel.start),
			end: Number(sel.end),
			hold: String(sel.text || '').slice(0, 80),
		};
		if (sel.endBlockId !== sel.startBlockId) target.endBlockId = sel.endBlockId;
		return { target, revision };
	}
	if (sel.kind === 'document-range') {
		return {
			target: {
				kind: 'selection',
				start: Number(sel.start),
				end: Number(sel.end),
				hold: String(sel.text || '').slice(0, 80),
			},
			revision,
		};
	}
	return { target: null, revision };
}

function _rapierMessageReferentHolds(target) {
	if (!target || typeof target !== 'object') return false;
	if (target.kind === 'drawing') {
		const draw = typeof _rapierDrawContext === 'function' ? _rapierDrawContext() : null;
		if (!draw || !draw.open) return false;
		if (target.blockId != null) {
			const live = draw.occurrence?.blockId;
			if (live == null || String(live) !== String(target.blockId)) return false;
		}
		if (Array.isArray(target.figureIds) && target.figureIds.length) {
			const shapes = new Set((draw.recipe?.shapes || []).map(shape => String(shape.id)));
			if (target.figureIds.some(id => !shapes.has(String(id)))) return false;
		}
		return true;
	}
	if (target.kind !== 'selection') return false;
	if (target.blockId != null) {
		const startText = _rapierBlockLiveText(target.blockId);
		if (startText == null) return false;
		const endId = target.endBlockId ?? target.blockId;
		const endText = endId === target.blockId ? startText : _rapierBlockLiveText(endId);
		if (endText == null) return false;
		const start = Number(target.start), end = Number(target.end);
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) return false;
		if (start > startText.length || end > endText.length) return false;
		if (Object.hasOwn(target, 'hold') && target.blockId === endId) {
			if (startText.slice(start, end).slice(0, 80) !== String(target.hold || '')) return false;
		}
		return true;
	}
	const start = Number(target.start), end = Number(target.end);
	const source = rapier.document.source;
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end > source.length) return false;
	if (Object.hasOwn(target, 'hold') && source.readSlice(start, Math.min(end, start + 80)) !== String(target.hold || '')) return false;
	return true;
}

function _rapierMessageReferentResolve(referent) {
	if (!referent || typeof referent !== 'object') return null;
	const target = referent.target && typeof referent.target === 'object' ? { ...referent.target } : null;
	const revision = Number(referent.revision);
	const out = { target, revision: Number.isSafeInteger(revision) ? revision : 0 };
	const current = Number(rapier.revision.settled || 0);
	if (Number.isSafeInteger(revision) && revision !== current && !_rapierMessageReferentHolds(target)) out.stale = true;
	return out;
}

function _rapierMessageDelivery(spoken) {
	if (!spoken) return null;
	const dropped = Number(spoken.dropped || 0);
	const referent = _rapierMessageReferentResolve(spoken.referent);
	return {
		outcome: 'message', reason: '',
		text: String(spoken.text || ''),
		truncated: spoken.truncated === true,
		...(dropped > 0 ? { dropped } : {}),
		...(referent ? { referent } : {}),
	};
}

function _rapierMessageQueueAdd(text, referent) {
	const messages = _rapierMessageQueueHere();
	const {text: line, truncated} = globalThis.RapierAgentCatalog.clipHumanMessage(text);
	if (!line) return false;
	_rapierMessageQueue.minted++;
	messages.push({
		id: 'msg_' + _rapierMessageQueue.minted,
		text: line,
		createdAt: Date.now(),
		truncated,
		referent: referent && typeof referent === 'object' ? referent : _rapierMessageReferentFreeze(),
	});
	if (messages.length <= _RAPIER_MESSAGE_QUEUE_LIMIT) return false;
	messages.shift();
	_rapierMessageQueue.dropped++;
	return true;
}

function _rapierMessageQueueTake() {
	const messages = _rapierMessageQueueHere();
	if (!messages.length) return null;
	const spoken = messages.shift();
	const dropped = _rapierMessageQueue.dropped;
	_rapierMessageQueue.dropped = 0;
	return dropped > 0 ? { ...spoken, dropped } : spoken;
}

function _rapierWaitPendingHere() {
	const state = _rapierWaitRuntime.pending;
	return state && _rapierIdentityIsCurrent(state.identity) ? state : null;
}

function _rapierWaitNoticeDocumentReplaced() {
	const state = _rapierWaitRuntime.pending;
	if (!state || typeof state.settleReplaced !== 'function') return;
	if (_rapierIdentityIsCurrent(state.identity)) return;
	state.settleReplaced();
}

function _rapierWaitAbortPending() {
	const state = _rapierWaitRuntime.pending;
	if (state && typeof state.abort === 'function') state.abort();
}

function _rapierWaitTargetProjection(record) {
	const target = record.target;
	return {
		kind: String(target.kind || ''), surface: String(target.surface || ''),
		documentAuthority: String(target.documentAuthority || ''),
		revision: Number(target.revision || 0),
		start: Number(target.start || 0), end: Number(target.end || 0),
		startBlockId: Number.isSafeInteger(target.startBlockId) ? target.startBlockId : null,
		endBlockId: Number.isSafeInteger(target.endBlockId) ? target.endBlockId : null,
		selectedLength: Number(target.selectedLength || 0),
		law: _rapierWillLawOfTarget(target),
		context_handle: record.id,
	};
}

function _rapierWaitSourceTarget(start, end) {
	const source = rapier.document.source;
	if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
			start < 0 || end < start || end > source.length) return null;
	const selected = source.readSlice(start, end);
	return {
		kind: 'document-range', surface: 'source', id: start + ':' + end,
		documentAuthority: String(rapier.identity.authority || ''),
		revision: Number(rapier.revision.settled || 0), start, end,
		label: String(rapier.document.filename || 'document'),
		text: selected.slice(0, 2000), selectedLength: selected.length,
		selectedIntegrity: _rapierTextIntegrity(selected),
	};
}

function _rapierWaitBlockSpanEvidence(startBlockId, endBlockId) {
	const blocks = rapier.document.blocks;
	const startIndex = blocks.findIndex(block => block.id === startBlockId);
	const endIndex = blocks.findIndex(block => block.id === endBlockId);
	if (startIndex < 0 || endIndex < startIndex) return null;
	const endText = _rapierBlockLiveText(blocks[endIndex].id);
	if (endText == null) return null;
	const end = endText.length;
	const evidence = _rapierCrossBlockSelectionEvidence(startBlockId, 0, endBlockId, end);
	return evidence ? { evidence, startIndex, endIndex, end } : null;
}

function _rapierWaitBlockSpanTarget(span, startBlockId, endBlockId) {
	const blocks = rapier.document.blocks;
	const startBlock = blocks[span.startIndex];
	const endBlock = blocks[span.endIndex];
	const base = {
		kind: 'block-range', surface: 'wysiwyg',
		id: [startBlockId, 0, endBlockId, span.end].join(':'),
		documentAuthority: String(rapier.identity.authority || ''),
		revision: Number(rapier.revision.settled || 0),
		startBlockId, endBlockId, start: 0, end: span.end,
		startFingerprint: _fnv1a32(String(startBlock.raw || '')),
		endFingerprint: _fnv1a32(String(endBlock.raw || '')),
		selectedBlockCount: span.endIndex - span.startIndex + 1,
		label: _rapierBlockLiveLabel(startBlock.id),
	};

	if (startBlockId === endBlockId) {
		const selected = String(_rapierBlockLiveText(startBlockId) || '').slice(0, span.end);
		return {
			...base, blockSequenceDigest: _fnv1a32(String(startBlockId)),
			text: selected.slice(0, 2000), selectedLength: selected.length,
			selectedIntegrity: _rapierTextIntegrity(selected),
			selectedPrefix: selected.slice(0, _RAPIER_SELECTION_EVIDENCE_LIMIT),
			selectedSuffix: selected.slice(Math.max(0, selected.length - _RAPIER_SELECTION_EVIDENCE_LIMIT)),
		};
	}
	const evidence = span.evidence;
	return {
		...base, blockSequenceDigest: evidence.blockSequenceDigest,
		text: evidence.preview, selectedLength: evidence.integrity.chars,
		selectedIntegrity: evidence.integrity,
		selectedPrefix: evidence.prefix, selectedSuffix: evidence.suffix,
	};
}

function _rapierWaitEditResolution(target, before, after, reason) {
	const record = target ? _rapierMintContextHandleFromTarget(target) : null;
	const half = Math.floor(_RAPIER_WAIT_TEXT_LIMIT / 2);
	const beforeText = before == null ? null : String(before);
	const afterText = after == null ? null : String(after);
	return {
		outcome: 'edit',
		reason: reason || (record ? '' : 'context_unavailable'),
		context_handle: record ? record.id : null,
		target: record ? _rapierWaitTargetProjection(record) : null,
		before: beforeText == null ? null : beforeText.slice(0, half),
		after: afterText == null ? null : afterText.slice(0, half),
		truncated: (beforeText != null && beforeText.length > half) ||
			(afterText != null && afterText.length > half),
	};
}

function _rapierWaitSelectionResult(state) {

	if (!state.selectionMoved) return null;
	const target = _rapierCurrentSelectionTarget();
	if (!target || !(Number(target.selectedLength) > 0)) return null;
	const record = _rapierMintContextHandleFromTarget(target);
	if (!record) return null;
	const text = String(target.text || '');
	return {
		outcome: 'selection', reason: '',
		context_handle: record.id, target: _rapierWaitTargetProjection(record),
		text: text.slice(0, _RAPIER_WAIT_TEXT_LIMIT),
		truncated: Number(target.selectedLength) > _RAPIER_WAIT_TEXT_LIMIT,
	};
}

function _rapierWaitEditReady(state) {
	const revision = Number(rapier.revision.settled || 0);
	if (revision === state.evaluatedRevision) return false;
	state.evaluatedRevision = revision;
	return _rapierRecentTransactions().some(transaction =>
		Number(transaction.revision || 0) > state.baseRevision &&
		transaction.actor && transaction.actor.kind === 'human');
}

function _rapierWaitWatchedEditResult(state) {
	if (_rapierFlatSurface() !== state.flatSurface) {
		return { outcome: 'target_gone', reason: 'surface_changed' };
	}
	if (!_rapierWaitEditReady(state)) return null;
	const watch = state.watch;
	if (watch.surface === 'wysiwyg') {
		const span = _rapierWaitBlockSpanEvidence(watch.startBlockId, watch.endBlockId);
		if (!span) return { outcome: 'target_gone', reason: 'block_removed' };
		if (_rapierIntegrityMatches(watch.integrity, span.evidence.integrity)) return null;
		return _rapierWaitEditResolution(
			_rapierWaitBlockSpanTarget(span, watch.startBlockId, watch.endBlockId),
			watch.before, span.evidence.preview, '');
	}
	const source = _rapierSourceText();
	const diff = _rapierPrefixSuffixDiff(state.baselineFlat, source);
	if (!diff.removed.length && !diff.inserted.length) return null;
	const changedEnd = diff.pos + diff.removed.length;

	if (diff.pos > watch.end || changedEnd < watch.start) return null;
	const baseStart = Math.min(watch.start, diff.pos);
	const baseEnd = Math.max(watch.end, changedEnd);
	const end = baseEnd + diff.inserted.length - diff.removed.length;
	return _rapierWaitEditResolution(
		_rapierWaitSourceTarget(baseStart, end),
		state.baselineFlat.slice(baseStart, baseEnd), source.slice(baseStart, end), '');
}

function _rapierWaitOpenEditResult(state) {
	if (_rapierFlatSurface() !== state.flatSurface) {
		return { outcome: 'target_gone', reason: 'surface_changed' };
	}
	if (!_rapierWaitEditReady(state)) return null;
	if (state.flatSurface) {
		const source = _rapierSourceText();
		const diff = _rapierPrefixSuffixDiff(state.baselineFlat, source);
		if (!diff.removed.length && !diff.inserted.length) return null;
		return _rapierWaitEditResolution(
			_rapierWaitSourceTarget(diff.pos, diff.pos + diff.inserted.length),
			diff.removed, diff.inserted, '');
	}
	const blocks = rapier.document.blocks;
	let firstIndex = -1;
	let lastIndex = -1;
	let structural = blocks.length !== state.baselineBlocks.size;
	for (let index = 0; index < blocks.length; index++) {
		const block = blocks[index];
		if (!state.baselineBlocks.has(block.id)) { structural = true; continue; }
		const before = state.baselineBlocks.get(block.id);
		const after = _rapierBlockLiveText(block.id);
		if (before == null || after == null || before === after) continue;
		if (firstIndex < 0) firstIndex = index;
		lastIndex = index;
	}
	if (firstIndex < 0) {
		return structural
			? _rapierWaitEditResolution(null, null, null, 'region_not_localized')
			: null;
	}
	const startBlockId = blocks[firstIndex].id;
	const endBlockId = blocks[lastIndex].id;
	const span = _rapierWaitBlockSpanEvidence(startBlockId, endBlockId);
	if (!span) return _rapierWaitEditResolution(null, null, null, 'region_not_localized');
	const before = blocks.slice(firstIndex, lastIndex + 1)
		.filter(block => state.baselineBlocks.get(block.id) != null)
		.map(block => state.baselineBlocks.get(block.id)).join('\n\n');
	return _rapierWaitEditResolution(
		_rapierWaitBlockSpanTarget(span, startBlockId, endBlockId),
		before, span.evidence.preview, '');
}

function _rapierWaitCaptureBaseline(state, handleId) {
	state.baseRevision = Number(rapier.revision.settled || 0);
	state.evaluatedRevision = state.baseRevision;
	state.identity = _rapierDocumentIdentity();
	state.flatSurface = _rapierFlatSurface();
	if (state.event === 'selection') {
		state.evaluate = () => _rapierWaitSelectionResult(state);
		return null;
	}
	if (!handleId) {
		if (state.flatSurface) state.baselineFlat = _rapierSourceText();
		else {
			state.baselineBlocks = new Map(rapier.document.blocks.map(
				block => [block.id, _rapierBlockLiveText(block.id)]));
		}
		state.evaluate = () => _rapierWaitOpenEditResult(state);
		return null;
	}
	const resolved = _rapierResolveContext(_rapierLiveContexts.get(handleId));
	if (resolved.outcome !== 'applied' && resolved.outcome !== 'rebased') {
		return { outcome: resolved.outcome === 'conflict' ? 'conflict' : 'target_gone', reason: resolved.reason };
	}
	if (resolved.kind === 'document-range') {
		state.baselineFlat = String(resolved.source || '');
		state.watch = {
			surface: 'source', start: resolved.start, end: resolved.end,
			markerAnchor: { kind: 'document-range' },
		};
	} else if (resolved.kind === 'markdown-range') {

		const region = _rapierMarkdownRangeBlockIndices(resolved.start, resolved.end);
		const startBlock = region && rapier.document.blocks[region.first];
		const endBlock = region && rapier.document.blocks[region.last];
		if (!startBlock || !endBlock) return { outcome: 'target_gone', reason: 'surface_missing' };
		const span = _rapierWaitBlockSpanEvidence(startBlock.id, endBlock.id);
		if (!span) return { outcome: 'target_gone', reason: 'surface_missing' };
		state.watch = {
			surface: 'wysiwyg', startBlockId: startBlock.id, endBlockId: endBlock.id,
			integrity: span.evidence.integrity, before: span.evidence.preview,
			markerAnchor: { kind: 'block-range', startBlock: { id: startBlock.id } },
		};
	} else {
		const startBlockId = resolved.startBlock.id;
		const endBlockId = resolved.endBlock.id;
		const span = _rapierWaitBlockSpanEvidence(startBlockId, endBlockId);
		if (!span) return { outcome: 'target_gone', reason: 'surface_missing' };
		state.watch = {
			surface: 'wysiwyg', startBlockId, endBlockId,
			integrity: span.evidence.integrity, before: span.evidence.preview,
			markerAnchor: { kind: 'block-range', startBlock: { id: startBlockId } },
		};
	}
	state.evaluate = () => _rapierWaitWatchedEditResult(state);
	return null;
}

function _rapierWaitDispose(state) {
	if (state.timer) { clearInterval(state.timer); state.timer = 0; }
	if (state.frame) { cancelAnimationFrame(state.frame); state.frame = 0; }
	state.listeners.forEach(entry => {
		try { entry.node.removeEventListener(entry.type, entry.handler, entry.options); } catch (_) {}
	});
	state.listeners.length = 0;
	if (state.marker) {
		try { state.marker(); } catch (_) {}
		state.marker = null;
	}

	state.baselineFlat = null;
	state.baselineBlocks = null;
	state.watch = null;
	state.reply = null;
	state.settleReplaced = null;
	state.abort = null;
	if (_rapierWaitRuntime.pending === state) {
		_rapierWaitRuntime.pending = null;
		_rapierAgentBarRender();
	}
}

async function _rapierWaitForUser(input, ctx) {
	ctx.signal.throwIfAborted();
	const request = input && typeof input === 'object' ? input : {};
	const owns = key => Object.hasOwn(request, key);
	const event = request.event;
	if (typeof event !== 'string' ||
			(event !== 'selection' && event !== 'edit' && event !== 'message' && event !== 'delivery')) {
		return { outcome: 'invalid', reason: 'invalid_event', message: 'event must be "selection", "edit", "message", or "delivery"; call wait_for_user again with one of those.' };
	}
	if (owns('context_handle') && (typeof request.context_handle !== 'string' ||
			!request.context_handle.length || request.context_handle.length > _RAPIER_WAIT_HANDLE_LIMIT)) {
		return { outcome: 'invalid', reason: 'invalid_context', event };
	}
	const handleId = request.context_handle || '';
	if (event !== 'edit' && handleId) {
		return { outcome: 'invalid', reason: 'context_handle_not_applicable', message: 'context_handle only applies to event "edit"; call wait_for_user again without it, or change the event.', event };
	}
	if (owns('prompt') && typeof request.prompt !== 'string') {
		return { outcome: 'invalid', reason: 'invalid_prompt', message: 'prompt must be a string of at most 240 characters, written for the person; call wait_for_user again with a shorter one.', event };
	}
	const timeoutMs = request.timeout_ms;

	if (_rapierWaitRuntime.pending) {
		return { outcome: 'refused', reason: 'wait_already_pending', message: 'A wait is already open for this caller; do not call again — act on what you have or wait for a different event.', event, timeoutMs };
	}

	if (event === 'edit' && rapier.access.readOnly) {
		return { outcome: 'refused', reason: 'read_only', event, timeoutMs };
	}

	const deliveryScope = event === 'delivery' ? _rapierCallerScopeLenient(ctx) : null;
	if (event === 'delivery' && !deliveryScope) {
		return { outcome: 'refused', reason: 'caller_unnamed', message: 'Your calling channel could not be identified for this wait; call wait_for_user again from an ordinary call.', event, timeoutMs };
	}

	if (event === 'delivery' && _rapierSeenUndelivered(deliveryScope) === 0) {
		return { outcome: 'delivery', reason: '', event, timeoutMs, waitedMs: 0 };
	}

	if (event === 'message') {
		const spoken = _rapierMessageQueueTake();
		if (spoken) {
			_rapierAgentBarRender();
			return { ..._rapierMessageDelivery(spoken), event, timeoutMs, waitedMs: 0 };
		}
	}
	const startedAt = _rapierNow();

	const waited = () => Math.round(_rapierNow() - startedAt);
	const state = {
		event, timeoutMs, startedAt, deadline: startedAt + timeoutMs,
		quietMs: event === 'selection' ? _RAPIER_WAIT_SELECTION_QUIET_MS : _RAPIER_WAIT_EDIT_QUIET_MS,
		deliveryScope,
		lastActivityAt: startedAt, pointerActive: false, selectionMoved: false,
		baseRevision: 0, evaluatedRevision: 0, identity: _rapierDocumentIdentity(),
		flatSurface: _rapierFlatSurface(), baselineFlat: null, baselineBlocks: null,
		prompt: event === 'message' ? (request.prompt || '') : '',
		reply: null, settleReplaced: null, abort: null,
		watch: null, evaluate: () => null, timer: 0, frame: 0, marker: null, listeners: [],
	};

	_rapierWaitRuntime.pending = state;

	if (event !== 'message' && event !== 'delivery') {
		const read = await _rapierWithSettledExternalDocument(
			() => _rapierWaitCaptureBaseline(state, handleId), { quiet: true }).catch(error => {
				_rapierWaitDispose(state);
				throw error;
			});
		if (!read.settled) {
			_rapierWaitDispose(state);
			return { outcome: 'refused', reason: 'document_not_settled', event, timeoutMs };
		}
		if (read.value) {
			_rapierWaitDispose(state);
			return { ...read.value, event, timeoutMs, waitedMs: waited() };
		}
	}
	if (ctx.signal.aborted) {
		_rapierWaitDispose(state);
		ctx.signal.throwIfAborted();
	}
	return new Promise((resolve, reject) => {
		const finish = value => {
			_rapierWaitDispose(state);
			resolve({ ...value, event, timeoutMs, waitedMs: waited() });
		};

		state.settleReplaced = () => finish({ outcome: 'document_replaced', reason: 'document_replaced' });
		state.abort = () => {
			_rapierWaitDispose(state);
			reject(new DOMException('The wait was canceled: the person is leaving.', 'AbortError'));
		};
		const listen = (node, type, handler, options) => {
			node.addEventListener(type, handler, options);
			state.listeners.push({ node, type, handler, options });
		};
		const activity = () => { state.lastActivityAt = _rapierNow(); };
		const selectionActivity = () => { state.selectionMoved = true; activity(); };
		const pointerDown = () => { state.pointerActive = true; activity(); };
		const pointerRelease = () => { state.pointerActive = false; activity(); };
		const tick = () => {

			if (!_rapierIdentityIsCurrent(state.identity)) {
				finish({ outcome: 'document_replaced', reason: 'document_replaced' });
				return;
			}

			if (rapier.compare.active) {
				finish({ outcome: 'document_replaced', reason: 'comparison_opened' });
				return;
			}

			if (state.event === 'delivery') {
				if (_rapierSeenUndelivered(state.deliveryScope) === 0) {
					finish({ outcome: 'delivery', reason: '' });
					return;
				}
			} else if (state.pointerActive || !_rapierGuestQuiescent()) activity();
			else if (_rapierNow() - state.lastActivityAt >= state.quietMs) {
				const value = state.evaluate();
				if (value) { finish(value); return; }
			}

			if (_rapierNow() >= state.deadline) finish({ outcome: 'timeout', reason: 'no_user_action' });
		};
		if (event === 'message') {

			state.reply = text => {
				finish({
					..._rapierMessageDelivery({
						...globalThis.RapierAgentCatalog.clipHumanMessage(text),
						referent: _rapierMessageReferentFreeze(),
					}),
				});
			};
		} else if (event === 'selection') listen(document, 'selectionchange', selectionActivity, false);
		else if (event === 'edit') listen(document, 'input', activity, true);
		if (event !== 'message' && event !== 'delivery') {
			listen(window, 'pointerdown', pointerDown, { capture: true, passive: true });
			listen(window, 'pointerup', pointerRelease, { capture: true, passive: true });
			listen(window, 'pointercancel', pointerRelease, { capture: true, passive: true });
		}
		listen(ctx.signal, 'abort', () => {
			_rapierWaitDispose(state);
			reject(ctx.signal.reason);
		}, false);
		if (state.watch) {

			const anchor = () => {
				if (state.marker) { try { state.marker(); } catch (_) {} }
				state.marker = _rapierAgentMarker(state.watch.markerAnchor, 'WATCHING');
			};
			const reanchor = () => {
				if (state.frame) return;
				state.frame = requestAnimationFrame(() => {
					state.frame = 0;
					if (_rapierWaitRuntime.pending === state) anchor();
				});
			};

			listen(window, 'scroll', reanchor, { capture: true, passive: true });
			listen(window, 'resize', reanchor, { passive: true });
			anchor();
		}
		state.timer = setInterval(tick, _RAPIER_WAIT_TICK_MS);

		if (event === 'message' && state.prompt) _rapierAgentNoteRetire();
		_rapierAgentNoteShow();
	});
}

const _RAPIER_REVEAL_MARKER_MS = 8000;
const _RAPIER_REVEAL_DISMISS_EVENTS = Object.freeze([
	'pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll',
]);

const _rapierRevealRuntime = Object.seal({ dismiss: null });

function _rapierAdmitAgentText(name, content) {
	if (!_rapierDocumentNameIsAdmissible(name)) return 'filename_invalid';
	if (typeof content !== 'string') return 'content_invalid';

	if (content.length > RapierTextCodec.maxDocumentBytes) return 'content_too_large';

	try { RapierTextCodec.normalizeProtocol(content); }
	catch (error) {
		if (String(error && error.message || '').startsWith('document is too large')) {
			return 'content_too_large';
		}
		return RapierTextCodec.isDocumentFragment(content)
			? 'content_control_characters' : 'content_not_utf8_text';
	}
	return '';
}




function _rapierRetireRevealMarker() {
	const dismiss = _rapierRevealRuntime.dismiss;
	if (!dismiss) return;
	_rapierRevealRuntime.dismiss = null;
	dismiss();
}

function _rapierRevealMarker(resolved, element) {
	_rapierRetireRevealMarker();
	if (!element || !element.isConnected) return;
	const remove = _rapierAgentMarker(resolved, 'AGENT');
	const dismiss = () => {
		clearTimeout(timer);
		_RAPIER_REVEAL_DISMISS_EVENTS.forEach(name => window.removeEventListener(name, retire, true));
		remove();
	};
	const retire = () => { if (_rapierRevealRuntime.dismiss === dismiss) _rapierRetireRevealMarker(); };
	const timer = setTimeout(retire, _RAPIER_REVEAL_MARKER_MS);
	_RAPIER_REVEAL_DISMISS_EVENTS.forEach(name => {
		window.addEventListener(name, retire, { capture: true, passive: true, once: true });
	});
	_rapierRevealRuntime.dismiss = dismiss;
}

['pointerdown', 'wheel', 'keydown', 'touchstart'].forEach(type => window.addEventListener(type, _rapierAgentNoteTouched, { capture: true, passive: true }));

document.getElementById('agent-row-jump')?.addEventListener('click', () => {
	if (!_rapierNavigatorRuntime.open) { _rapierAgentBarJump(); return; }
	rapierCloseDocumentNavigator(false);
	_rapierAfterNavigatorClose(() => { _rapierAgentBarJump(); });
});
if (document.getElementById('agent-row-jump')) document.getElementById('agent-row-jump')._rapierAgentBound = true;

function _rapierAgentBindNavigator() {
	const jump = document.getElementById('agent-row-jump');
	if (jump && !jump._rapierAgentBound) {
		jump._rapierAgentBound = true;
		jump.addEventListener('click', () => {
			if (!_rapierNavigatorRuntime.open) { _rapierAgentBarJump(); return; }
			rapierCloseDocumentNavigator(false);
			_rapierAfterNavigatorClose(() => { _rapierAgentBarJump(); });
		});
	}
	const noteInput = document.getElementById('agent-row-note-input');
	if (noteInput && !noteInput._rapierAgentBound) {
		noteInput._rapierAgentBound = true;
		_rapierBindAgentNoteInput(noteInput);
	}
	const noteForm = document.getElementById('agent-row-note');
	if (noteForm && !noteForm._rapierAgentBound) {
		noteForm._rapierAgentBound = true;
		noteForm.addEventListener('keydown', event => {
			if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229 || _rapierAgentNoteComposing)) event.preventDefault();
		});
		noteForm.addEventListener('submit', event => {
			event.preventDefault();
			if (_rapierAgentNoteComposing) return;
			const input = document.getElementById('agent-row-note-input');
			const text = input ? input.value.trim() : '';
			if (!text) return;
			const pending = _rapierWaitPendingHere();
			input.value = '';
			const referent = _rapierMessageReferentFreeze();
			if (pending && pending.event === 'message' && typeof pending.reply === 'function') {
				pending.reply(text);
				return;
			}
			if (_rapierHostedSend(text, referent)) return;
			if (window.Rapier?.live?.ask?.(text, null)) return;

			if (_rapierMessageQueueAdd(text, referent)) showToast('Oldest message replaced', 'warning');

			_rapierAgentBarMarkConnected({
				documentAuthority: String(rapier.identity.authority || ''),
				documentEpoch: Number(rapier.identity.epoch || 0),
			});
			_rapierAgentBarRender();
		});
	}
	if (typeof _rapierAgentPresenceBindNavigator === 'function') _rapierAgentPresenceBindNavigator();
}
_rapierAgentBindNavigator();

function _rapierHostedTalk() {
	if (globalThis.RAPIER_APPS_HOST === true) {
		const app = window.RapierMcpApp;
		return app && typeof app.sendMessage === 'function' && app.status?.documentId && !app.status.agentsDisconnected ? app : null;
	}
	if (globalThis.RapierPlatform?.host?.canMessageAgent === true && typeof globalThis.RapierPlatform.host.sendAgentMessage === 'function') {
		return {
			status: { documentId: String(rapier.identity.authority || 'speedracer'), messagesQueued: 0, ask: null },
			sendMessage: text => globalThis.RapierPlatform.host.sendAgentMessage(text),
		};
	}
	return null;
}
function _rapierAcceptHostMessage(detail) {
	const text = typeof detail?.text === 'string' ? globalThis.RapierAgentCatalog.clipHumanMessage(detail.text).text : '';
	if (!text) return;
	if (detail?.agent) _rapierAgentNamed(detail.agent);
	_rapierAgentBarMarkConnected({
		documentAuthority: String(rapier.identity.authority || ''),
		documentEpoch: Number(rapier.identity.epoch || 0),
	});
	_rapierAgentNoteSet(text, 'said');
	_rapierAgentNoteShow();
}
if (typeof addEventListener === 'function') {
	addEventListener('rapier:host-message', event => _rapierAcceptHostMessage(event?.detail));
}
if (typeof globalThis.RapierPlatform?.host?.takeAgentMessage === 'function') {
	_rapierAcceptHostMessage(globalThis.RapierPlatform.host.takeAgentMessage());
}
function _rapierHostedSend(text, referent) {
	const app = _rapierHostedTalk();
	if (!app) return false;
	void app.sendMessage(text, referent).then(value => {
		if (value?.outcome !== 'ok') showToast('Message not sent', 'warning');
	}, () => showToast('Message not sent', 'warning')).finally(() => _rapierAgentBarRender());
	_rapierAgentBarRender();
	return true;
}

async function _rapierAgentInvocationTracked(operation, input, run, invocationId, agentName = '') {
	const invocation = {
		id: String(invocationId || crypto.randomUUID()),
		operation,
		blocks: _rapierAgentBarInvocationBlocks(operation, input),
		structural: _rapierAgentBarInvocationStructural(operation, input),
		painting: _rapierAgentBarInvocationPaints(operation, input),
		painted: _rapierAgentBarInvocationPaints(operation, input) ? _rapierAgentPaintedId(input) : '',
		ask: operation === 'show' && input?.target === 'ask',
		documentAuthority: String(rapier.identity.authority || ''),
		documentEpoch: Number(rapier.identity.epoch || 0),
	};
	_rapierAgentBar.invocations.add(invocation);
	_rapierAgentBar.running++;
	_rapierAgentNamed(agentName);
	_rapierAgentSpellBegin(invocation.documentAuthority);
	_rapierAgentBarMarkAcorn(invocation);
	_rapierAgentBarRender();
	try {
		return await run();
	} finally {
		const owned = _rapierAgentBar.invocations.delete(invocation);
		_rapierAgentBar.running--;
		if (owned) {
			_rapierAgentBarMarkConnected(invocation);
			_rapierAgentBarMarkAcorn(invocation);
		}
		if (invocation.ask) _rapierAgentAsked();
		if (owned && invocation.painted) _rapierAgentSpell.painted = invocation.painted;
		if (!_rapierAgentBar.running) _rapierAgentSpellQuiet();
		_rapierAgentBarRender();
	}
}

function _rapierResolveContext(record) {
	if (!record) return { outcome: 'target_gone', reason: 'context_missing' };
	if (record.used) return { outcome: 'refused', reason: 'context_replayed', message: 'This handle already spent its one edit; call document.read or document.find again for a fresh one.' };
	if (_rapierNameLapsed('context', record)) return { outcome: 'target_gone', reason: 'context_expired', message: 'This handle\'s clock ran out; call document.read or document.find again for a fresh one.' };
	if (record.delivered !== true && record[_RAPIER_INTERNAL_AUTHORITY] !== true) {
		return { outcome: 'refused', reason: 'context_undelivered', message: 'This handle was never disclosed to you; call document.read or document.find to get one that was.' };
	}
	return _rapierResolveStableTargetRecord(record);
}

function _rapierCompareFocusChange(index) {
	if (_rapierComparePart) return _rapierComparePart.focusChange(index);
	return { target: null, scroller: document.getElementById('compare-mode'), scrolled: false };
}

function _rapierTransformWysiwygBlock(blockId, blockIndex, resolvedEdits) {
	let id = blockId;
	for (const item of resolvedEdits || []) {
		if (!item || !item.resolved || item.resolved.kind !== 'markdown-range') continue;
		const region = item.resolved.replacedRegion;
		if (!region || !Number.isSafeInteger(blockIndex) || blockIndex < 0) return null;
		if (blockIndex >= region.first && blockIndex <= region.last) return null;
		const block = rapier.document.blocks[blockIndex < region.first ? blockIndex : blockIndex + region.delta];
		if (!block) return null;
		id = block.id;
	}
	return id;
}

function _rapierTransformWysiwygPoint(point, resolvedEdits) {
	if (!point || !Number.isSafeInteger(point.blockId) || !Number.isSafeInteger(point.offset)) return null;
	let blockId = _rapierTransformWysiwygBlock(point.blockId, point.blockIndex, resolvedEdits);
	if (blockId == null) return null;
	let offset = point.offset;
	for (const item of resolvedEdits || []) {
		const resolved = item && item.resolved;
		if (!resolved || resolved.kind !== 'block-range') continue;
		if (resolved.startBlock.id !== resolved.endBlock.id) {
			const startIndex = rapier.document.blocks.findIndex(block => block.id === resolved.startBlock.id);
			const endIndex = rapier.document.blocks.findIndex(block => block.id === resolved.endBlock.id);
			const pointIndex = rapier.document.blocks.findIndex(block => block.id === blockId);
			if (pointIndex >= startIndex && pointIndex <= endIndex) return null;
			continue;
		}
		if (blockId !== resolved.startBlock.id) continue;
		if (offset >= resolved.end) offset += String(item.text == null ? '' : item.text).length - (resolved.end - resolved.start);
		else if (offset > resolved.start) return null;
	}
	return { blockId, offset };
}

function _rapierDoorOf(ctx) {
	return ctx && ctx[_RAPIER_DOOR] === 'webmcp' ? 'webmcp' : 'platform';
}

function _rapierCallerScopeLenient(ctx) {
	const source = ctx && ctx.actor && typeof ctx.actor === 'object' ? ctx.actor : null;
	if (!source || !source.kind || !source.id) return null;
	const kind = String(source.kind), id = String(source.id);
	if (!kind || !id) return null;
	return { kind, id, transport: _rapierDoorOf(ctx) };
}
