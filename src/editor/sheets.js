// SPDX-License-Identifier: AGPL-3.0-only
(() => {
const _RAPIER_COMMERCIAL_CONFIG = JSON.parse('RAPIER_COMMERCIAL_CHECKOUT_CONFIG');
function _sheetsDom(tag, className, text) {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}
function _sheetsCrossSvg(iconClass) {
	const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg');
	if (iconClass) svg.setAttribute('class', iconClass);
	else {
		svg.setAttribute('xmlns', ns); svg.setAttribute('width', '22'); svg.setAttribute('height', '22');
		svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
		svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
	}
	svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
	for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
		const line = document.createElementNS(ns, 'line');
		line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
		svg.append(line);
	}
	return svg;
}
function _sheetsEnsureProOverlay() {
	let dlg = document.getElementById('pro-sheet-overlay');
	if (dlg || typeof document.createElement !== 'function') return dlg;
	dlg = _sheetsDom('dialog', 'settings-overlay pro-sheet-overlay');
	dlg.id = 'pro-sheet-overlay'; dlg.inert = true; dlg.setAttribute('aria-hidden', 'true');
	dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-labelledby', 'pro-sheet-title');
	const sheet = _sheetsDom('div', 'pro-sheet'), body = _sheetsDom('div', 'pro-sheet__body');
	const title = _sheetsDom('p', 'pro-sheet__feature', 'Rapier Pro'); title.id = 'pro-sheet-title';
	const copy = _sheetsDom('p', 'pro-sheet__copy', ''); copy.id = 'pro-sheet-copy';
	const list = _sheetsDom('ul', 'pro-sheet__list'); list.id = 'pro-sheet-list';
	const buy = _sheetsDom('button', 'pro-sheet__buy', 'get Rapier Pro'); buy.type = 'button'; buy.id = 'pro-sheet-buy'; buy.setAttribute('data-action', 'pro-buy');
	const apps = _sheetsDom('div', 'pro-sheet__apps'); apps.id = 'pro-sheet-watercolor'; apps.hidden = true;
	const restoreRow = _sheetsDom('div', 'pro-sheet__restore'); restoreRow.id = 'pro-sheet-restore-row'; restoreRow.hidden = true;
	const input = _sheetsDom('input', 'navigator-outline-filter'); input.id = 'pro-sheet-input'; input.type = 'text';
	input.setAttribute('maxlength', '512'); input.setAttribute('autocomplete', 'email'); input.setAttribute('autocapitalize', 'off');
	input.setAttribute('spellcheck', 'false'); input.setAttribute('aria-label', 'email or license key'); input.setAttribute('placeholder', 'email or license key');
	const receipt = _sheetsDom('input', 'navigator-outline-filter'); receipt.id = 'pro-sheet-receipt'; receipt.type = 'text';
	receipt.setAttribute('maxlength', '40'); receipt.setAttribute('autocomplete', 'off'); receipt.setAttribute('autocapitalize', 'characters');
	receipt.setAttribute('spellcheck', 'false'); receipt.setAttribute('aria-label', 'receipt number'); receipt.setAttribute('placeholder', 'receipt number');
	for (const field of [input, receipt]) field.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void _rapierUiPro.restore(); }
	});
	restoreRow.append(input, receipt);
	const restore = _sheetsDom('button', 'pro-sheet__secondary', 'restore purchase'); restore.type = 'button'; restore.id = 'pro-sheet-restore'; restore.setAttribute('data-action', 'pro-restore');
	const close = _sheetsDom('button', 'pro-sheet__secondary', 'not now'); close.type = 'button'; close.setAttribute('data-action', 'pro-close');
	const status = _sheetsDom('p', 'pro-sheet__status', ''); status.id = 'pro-sheet-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
	body.append(title, copy, list, buy, apps, restoreRow, restore, close, status);
	sheet.append(body); dlg.append(sheet);
	dlg.addEventListener('click', event => { if (event.target === dlg) _rapierUiCloseProSheet(); });
	document.body.append(dlg);
	const refs = _rapierUi?.refs;
	if (refs) {
		refs.proOverlay = dlg; refs.proCopy = copy; refs.proList = list; refs.proBuy = buy;
		refs.proRestore = restore; refs.proRestoreBtn = restore; refs.proStatus = status;
	}
	return dlg;
}
function _sheetsEnsureCommercialOverlay() {
	if (globalThis.RAPIER_APPS_HOST === true || typeof document.createElement !== 'function') return null;
	let dlg = document.getElementById('commercial-overlay');
	if (dlg) return dlg;
	dlg = _sheetsDom('dialog', 'settings-overlay restore-modal-overlay');
	dlg.id = 'commercial-overlay'; dlg.inert = true; dlg.setAttribute('aria-hidden', 'true');
	dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-labelledby', 'commercial-title');
	const panel = _sheetsDom('div', 'settings-panel licenses-panel commercial-panel'), body = _sheetsDom('div', 'settings-panel__body');
	const head = _sheetsDom('div', 'navigator-title-row'), h2 = _sheetsDom('h2', 'sr-only', 'commercial licenses'); h2.id = 'commercial-title';
	const close = _sheetsDom('button', 'navigator-close'); close.type = 'button'; close.setAttribute('data-action', 'commercial-close'); close.setAttribute('aria-label', 'close commercial');
	const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
	svg.setAttribute('xmlns', ns); svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
	use.setAttribute('href', '#i-close'); svg.append(use); close.append(svg);
	head.append(h2, close);
	const words = _sheetsDom('div', 'licenses-app commercial-words');
	const cfg = _RAPIER_COMMERCIAL_CONFIG && typeof _RAPIER_COMMERCIAL_CONFIG === 'object' ? _RAPIER_COMMERCIAL_CONFIG : null;
	const extLink = (href, label) => { const a = _sheetsDom('a', 'licenses-link', label); a.setAttribute('href', href); a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener noreferrer'); return a; };
	const sub1 = _sheetsDom('p', 'licenses-subtitle'), was = _sheetsDom('s', 'licenses-was', 'US$1,000');
	sub1.append(was, ' US$200 once');
	words.append(
		_sheetsDom('p', '', 'Rapier is free under AGPL-3.0. These lifetime licenses offer alternative terms for organizations that need them.'),
		_sheetsDom('h3', 'licenses-given', 'Commercial'),
		_sheetsDom('p', 'licenses-offer', '2026 early adopter special'),
		sub1,
		_sheetsDom('p', '', 'Ship Rapier in your product without sharing your source. Show “Editor by Rapier”, linked to rapier.website, on the screen where people use it.'),
		...(cfg?.commercial ? [extLink(cfg.commercial, 'Buy commercial license')] : []),
		_sheetsDom('h3', 'licenses-given', 'White-label'),
		_sheetsDom('p', 'licenses-subtitle', 'US$5,000 once'),
		_sheetsDom('p', '', 'The same, with no credit.'),
		...(cfg?.whiteLabel ? [extLink(cfg.whiteLabel, 'Buy white-label license')] : []),
		_sheetsDom('h3', 'licenses-given', 'Non-profits and schools'),
		_sheetsDom('p', 'licenses-subtitle', 'Free'),
		_sheetsDom('p', '', 'The Commercial license at no cost for verified non-profits, charities and schools, with the same credit. Email hello@rapier.website from your organization\'s domain with its legal name, website and registration or accreditation.'),
		_sheetsDom('p', '', 'Each license covers one organization and all its products. No royalties, seats or renewals. Future releases are included. Support is not.'),
	);
	if (cfg?.agreement) { const row = _sheetsDom('div', 'licenses-links'); row.append(extLink(cfg.agreement, 'Read the full agreement')); words.append(row); }
	const mailRow = _sheetsDom('div', 'licenses-links'), mail = _sheetsDom('a', 'licenses-link', 'hello@rapier.website');
	mail.setAttribute('href', 'mailto:hello@rapier.website'); mailRow.append(mail); words.append(mailRow);
	body.append(head, words); panel.append(body); dlg.append(panel);
	document.body.append(dlg);
	return dlg;
}
function _sheetsEnsureActionSheet(overlayId, overlayLabel, titleId, titleText, closeAttr, closeLabel) {
	let dlg = document.getElementById(overlayId);
	if (dlg || typeof document.createElement !== 'function') return dlg;
	dlg = _sheetsDom('dialog', 'settings-overlay info-action-overlay');
	dlg.id = overlayId; dlg.inert = true; dlg.setAttribute('aria-hidden', 'true'); dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-label', overlayLabel);
	const sheet = _sheetsDom('div', 'info-action-sheet');
	sheet.setAttribute('tabindex', '-1');
	const header = _sheetsDom('header', 'track-action-head'), copy = _sheetsDom('div', 'track-action-copy');
	const title = _sheetsDom('div', 'track-action-title', titleText); title.id = titleId; copy.append(title);
	const close = _sheetsDom('button', 'icon-button close-button'); close.type = 'button'; close.setAttribute(closeAttr, ''); close.setAttribute('aria-label', closeLabel);
	close.append(_sheetsCrossSvg('icon'));
	header.append(copy, close);
	const body = _sheetsDom('div', 'info-action-body');
	sheet.append(header, body); dlg.append(sheet);
	dlg.addEventListener('click', event => { if (event.target === dlg || event.target.closest?.('[' + closeAttr + ']')) closeDialog(dlg); });
	document.body.append(dlg);
	return dlg;
}
function _sheetsEnsureInfoOverlay() {
	const dlg = _sheetsEnsureActionSheet('info-overlay', 'Information', 'info-sheet-title', '', 'data-info-close', 'Close information');
	if (dlg && _rapierUi?.refs) _rapierUi.refs.infoOverlay = dlg;
	return dlg;
}
function _sheetsShowInfo(title, linesOrList) {
	const overlay = _sheetsEnsureInfoOverlay();
	let list = linesOrList && !Array.isArray(linesOrList) ? linesOrList : null;
	if (!list) {
		list = document.createElement('ul');
		list.append(...(linesOrList || []).map(text => { const item = document.createElement('li'); item.textContent = text; return item; }));
	}
	if (!overlay) return list;
	const sheet = overlay.querySelector('.info-action-sheet');
	overlay.querySelector('#info-sheet-title').textContent = title;
	overlay.querySelector('.info-action-body').replaceChildren(list);
	sheet.scrollTop = 0;
	openDialog(overlay, {panel: '.info-action-sheet', noautofocus: true});
	sheet.focus({preventScroll: true});
	return list;
}
function _sheetsEnsureIconColourOverlay() {
	let dlg = document.getElementById('icon-colour-overlay');
	if (dlg) return dlg;
	dlg = _sheetsEnsureActionSheet('icon-colour-overlay', 'App icon color', 'icon-colour-title', 'app icon color', 'data-icon-colour-close', 'Close app icon color');
	if (!dlg) return null;
	const swatches = _sheetsDom('div', 'swatches'); swatches.id = 'icon-swatches';
	swatches.setAttribute('role', 'group'); swatches.setAttribute('aria-label', 'app icon color');
	swatches.replaceChildren(...(typeof RAPIER_ACCENT_PRESETS !== 'undefined' ? RAPIER_ACCENT_PRESETS : []).map(preset => {
		const btn = _sheetsDom('button', 'swatch-wrap'); btn.type = 'button';
		btn.setAttribute('data-action', 'icon-select'); btn.setAttribute('data-value', preset.name.toLowerCase());
		btn.setAttribute('aria-label', preset.name + ' app icon'); btn.setAttribute('data-tip', preset.name.toLowerCase()); btn.title = preset.name.toLowerCase();
		const sw = _sheetsDom('span', 'accent-swatch'); sw.style.background = preset.accent; sw.setAttribute('aria-hidden', 'true');
		btn.append(sw); return btn;
	}));
	dlg.querySelector('.info-action-body').append(swatches);
	if (_rapierUi?.refs) { _rapierUi.refs.iconOverlay = dlg; _rapierUi.refs.iconSwatches = swatches; }
	return dlg;
}
function _sheetsEnsurePopPrompt(spec) {
	let dlg = document.getElementById(spec.id);
	if (dlg || typeof document.createElement !== 'function') return dlg;
	dlg = _sheetsDom('dialog', 'settings-overlay restore-modal-overlay');
	dlg.id = spec.id; dlg.inert = true; dlg.setAttribute('aria-hidden', 'true');
	dlg.setAttribute('role', 'alertdialog'); dlg.setAttribute('aria-labelledby', spec.titleId);
	const panel = _sheetsDom('div', 'settings-panel rapier-pop'), body = _sheetsDom('div', 'settings-panel__body');
	panel.setAttribute('style', 'max-width:440px; margin:auto;');
	const title = _sheetsDom('div', 'settings-section__title', spec.titleText || '');
	title.id = spec.titleId; title.setAttribute('style', 'font-size:16px; margin-bottom:var(--space-3)');
	const copy = _sheetsDom('p', '', ''); copy.id = spec.bodyId; copy.setAttribute('style', 'margin:0 0 var(--space-3); line-height:1.5;');
	let progress = null;
	if (spec.progressId) {
		progress = _sheetsDom('p', '', ''); progress.id = spec.progressId; progress.hidden = true;
		progress.setAttribute('aria-live', 'polite'); progress.setAttribute('style', 'margin:0 0 var(--space-4); line-height:1.5; font-size:13px;');
	}
	const error = _sheetsDom('p', '', ''); error.id = spec.errorId; error.hidden = true;
	error.setAttribute('aria-live', 'polite'); error.setAttribute('style', 'margin:0 0 var(--space-4); color:var(--color-error); font-size:13px; line-height:1.5;');
	const row = _sheetsDom('div', 'settings-action-row'); row.setAttribute('data-pop-row', '');
	const affirm = _sheetsDom('button', 'settings-action-btn', spec.affirmLabel); affirm.type = 'button';
	if (spec.affirmId) affirm.id = spec.affirmId;
	affirm.setAttribute('data-pop', spec.affirmPop || 'affirm'); affirm.setAttribute('data-action', spec.affirmAction);
	const cancel = _sheetsDom('button', 'settings-action-btn', spec.cancelLabel); cancel.type = 'button';
	cancel.setAttribute('data-pop', 'cancel'); cancel.setAttribute('data-action', spec.cancelAction);
	row.append(affirm, cancel);
	body.append(title, copy, ...(progress ? [progress] : []), error, row);
	panel.append(body); dlg.append(panel);
	if (spec.onBackdrop) dlg.addEventListener('click', event => { if (event.target === dlg) spec.onBackdrop(); });
	document.body.append(dlg);
	return dlg;
}
function _sheetsEnsurePluginOverlay(key) {
	const math = key === 'math';
	const prefix = math ? 'math' : 'mermaid';
	const dlg = _sheetsEnsurePopPrompt({
		id: prefix + '-plugin-overlay', titleId: prefix + '-plugin-title',
		titleText: math ? 'Install math plug-in?' : 'Install diagram plug-in?',
		bodyId: prefix + '-plugin-body', progressId: prefix + '-plugin-progress', errorId: prefix + '-plugin-error',
		affirmId: prefix + '-plugin-install', affirmLabel: 'install now', affirmAction: prefix + '-install',
		cancelLabel: 'not now', cancelAction: prefix + '-dismiss',
	});
	const refs = _rapierUi?.refs;
	if (dlg && refs) {
		refs[prefix + 'Overlay'] = dlg;
		refs[prefix + 'Title'] = document.getElementById(prefix + '-plugin-title');
		refs[prefix + 'Body'] = document.getElementById(prefix + '-plugin-body');
		refs[prefix + 'Progress'] = document.getElementById(prefix + '-plugin-progress');
		refs[prefix + 'Error'] = document.getElementById(prefix + '-plugin-error');
		refs[prefix + 'Install'] = document.getElementById(prefix + '-plugin-install');
	}
	return dlg;
}
function _sheetsEnsurePluginDeleteOverlay() {
	return _sheetsEnsurePopPrompt({
		id: 'plugin-delete-overlay', titleId: 'plugin-delete-title', titleText: '',
		bodyId: 'plugin-delete-body', progressId: '', errorId: 'plugin-delete-error',
		affirmId: 'plugin-delete-now', affirmLabel: 'delete', affirmPop: 'destructive', affirmAction: 'plugin-delete-now',
		cancelLabel: 'keep', cancelAction: 'plugin-delete-keep', onBackdrop: _rapierPluginDeleteKeep,
	});
}
function _sheetsEnsureLettersOverlay() {
	return _sheetsEnsurePopPrompt({
		id: 'letters-plugin-overlay', titleId: 'letters-plugin-title', titleText: '',
		bodyId: 'letters-plugin-body', progressId: 'letters-plugin-progress', errorId: 'letters-plugin-error',
		affirmId: 'letters-plugin-install', affirmLabel: 'download', affirmAction: 'letters-install',
		cancelLabel: 'not now', cancelAction: 'letters-dismiss',
	});
}

const _sheetsComments = (() => {
  const host = () => globalThis.RapierAgentBrowser;
  let openSheet = null, keepActiveDraft = () => true, draftStore = null;
  const tab = crypto.randomUUID();
  let draftStorage = null;
  try { draftStorage = localStorage; } catch (_) {}
  const getDrafts = () => (draftStore ||= globalThis.RapierCommentDrafts.createCommentDraftStore(draftStorage));
  const node = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value != null) element.textContent = value;
    if (className) element.className = className;
    return element;
  };
  const button = (label, action) => {
    const element = node('button', label, 'settings-action-btn');
    element.type = 'button'; element.addEventListener('click', action); return element;
  };
  const message = value => host() ? host().notify(value, 'info') : showToast(value, 'info');

  function localSnapshot() {
    return {docKind: rapier.document.docKind, documentId: String(rapier.identity.authority || ''), filename: rapier.document.filename, text: _rapierSourceText()};
  }

  async function writeLocal(args, heldRange) {
    if (_rapierReadOnlyBlocked()) return {outcome: 'refused', reason: 'read_only'};
    if (!await _rapierAwaitExternalDocumentBytes({quiet: true})) return {outcome: 'conflict', reason: 'mutation_in_progress'};
    const comments = globalThis.RapierComments, source = _rapierSourceText(), parsed = comments.parseComments(source);
    if (parsed.reason) return {outcome: 'conflict', reason: parsed.reason};
    const threads = comments.commentThreads(source, parsed);
    const person = _rapierLive.author() || (typeof _rapierLocalAuthor === 'function' ? _rapierLocalAuthor() : {id: 'local'});
    const author = {kind: 'human', name: person.name || 'Person'};
    const now = Date.now(), date = new Date(now).toISOString();
    const mint = prefix => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    if (args.action === 'create') {
      const body = String(args.text || '').trim();
      if (!body) return {outcome: 'invalid', reason: 'comment_empty'};
      let anchor;
      try {
        anchor = args.anchor === 'text' && heldRange ? comments.commentAnchor('text', heldRange.start, heldRange.end, source, parsed)
          : comments.commentAnchor('document', 0, 0, source, parsed);
      } catch (_) { return {outcome: 'conflict', reason: 'target_changed'}; }
      threads.push({id: mint('thr_'), anchor, resolved: false, messages: [{id: mint('msg_'), text: body,
        ...(args.recipient ? {recipient: args.recipient} : {}), author, createdAt: now, date}]});
    } else if (args.action === 'reply') {
      const body = String(args.text || '').trim();
      if (!body) return {outcome: 'invalid', reason: 'comment_empty'};
      const thread = threads.find(item => item.id === args.thread_id);
      if (!thread) return {outcome: 'conflict', reason: 'thread_not_found'};
      thread.messages.push({id: mint('msg_'), text: body, ...(args.recipient ? {recipient: args.recipient} : {}), author, createdAt: now, date});
    } else if (args.action === 'resolve' || args.action === 'reopen') {
      const thread = threads.find(item => item.id === args.thread_id);
      if (!thread) return {outcome: 'conflict', reason: 'thread_not_found'};
      thread.resolved = args.action === 'resolve';
    } else return {outcome: 'invalid', reason: 'operation_unknown'};
    const splice = comments.writeComments(source, threads, parsed);
    const committed = await _rapierApplyCanonicalSplices([splice], {
      operation: 'document.comment', derive: false, keepSourceMode: rapier.view.mode === 'source', changeSet: {label: 'Comment'},
    });
    return committed?.transaction ? {outcome: 'applied'} : {outcome: 'conflict', reason: 'document_changed'};
  }

  async function call(name, args, event, heldRange = null) {
    if (event?.isTrusted !== true) return {outcome: 'refused', reason: 'human_action_required'};
    if (globalThis.RAPIER_APPS_HOST === true) {
      const result = await globalThis.RapierMcpApp?.invokeComment(name, args, event);
      return result?.structuredContent || result || {outcome: 'refused', reason: 'host_not_connected'};
    }
    if (host()) return host().invoke(name, args, {actor: 'human', principal: 'local', transport: 'platform', requestId: crypto.randomUUID()});
    if (name === 'comments.write') return writeLocal(args, heldRange);
    return {outcome: 'refused', reason: 'host_not_connected'};
  }

  async function open(event) {
    if (event?.isTrusted !== true || openSheet) return false;
    if (!globalThis.RapierComments && !await _rapierPartReady('review', 'Comments')) return false;
    if (globalThis.RAPIER_APPS_HOST === true && !host() && !await _rapierPartReady('agent', 'Comments')) return false;
    const comments = globalThis.RapierComments, drafts = getDrafts(), useHost = Boolean(host());
    const snapshot = useHost ? await host().snapshot() : localSnapshot();
    const pointer = useHost ? await host().humanContext() : {context: null};
    if (snapshot.docKind !== 'markdown') { message('Comments belong to Markdown documents.'); return false; }
    const documentId = snapshot.documentId;
    const draftId = tab + ':' + documentId, previousDraft = drafts.read(draftId);
    const pointing = pointer.context || snapshot;
    let range = globalThis.RapierHtmlSelection?.() || (pointing.selection?.end > pointing.selection?.start ? pointing.selection : pointing.focus);
    let held = null, heldRange = null, selectedKind = 'text', shapes = [];
    if (range?.end > range?.start) {
      const selected = snapshot.text.slice(range.start, range.end), trimmed = selected.trim();
      if (trimmed.startsWith('![')) {
        const leading = selected.length - selected.trimStart().length;
        range = {start: range.start + leading, end: range.start + leading + trimmed.length};
        selectedKind = 'image';
      }
      if (useHost) {
        let read = await call('document.read', {target: {kind: selectedKind === 'image' ? 'drawing' : 'source', start: range.start, end: range.end}}, event);
        if (read.reason === 'read_kind_mismatch') read = await call('document.read', {target: {kind: 'source', start: range.start, end: range.end}}, event);
        let recipe = read.text || '';
        while (read.outcome === 'ok' && !read.complete && read.next_cursor) {
          read = await call('document.read', {cursor: read.next_cursor}, event); recipe += read.text || '';
        }
        if (read.outcome === 'ok' && (read.complete_handle || read.handle || read.comment_handle)) {
          if (selectedKind === 'image') {
            try {
              const value = JSON.parse(recipe);
              if (Array.isArray(value.shapes) && value.canvas) { selectedKind = 'drawing'; shapes = value.shapes; }
            } catch (_) {}
          }
          held = read.comment_handle || read.complete_handle || (selectedKind === 'drawing' || read.start === range.start && read.end === range.end ? read.handle : null);
        }
      } else if (selectedKind === 'text') {
        held = 'local'; heldRange = {start: range.start, end: range.end};
      }
    }
    rapierCloseDocumentNavigator(false);
    const sheet = node('dialog');
    sheet.style.cssText = 'font:inherit;color:var(--color-text);background:var(--color-surface);border:1px solid var(--color-border);margin:auto;padding:24px;box-sizing:border-box;width:min(560px,calc(100vw - 32px));max-height:85dvh;overflow:auto';
    const title = node('h2', 'Comments'), list = node('div'), status = node('p');
    title.id = 'rapier-comments-title'; sheet.setAttribute('aria-labelledby', title.id);
    status.setAttribute('aria-live', 'polite');
    const field = node('textarea'); field.rows = 3; field.maxLength = 4096;
    field.placeholder = 'Add a comment'; field.setAttribute('aria-label', 'Comment');
    field.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;resize:vertical';
    const recipient = node('input'); recipient.type = 'text'; recipient.maxLength = 64;
    recipient.placeholder = 'Recipient (optional)'; recipient.setAttribute('aria-label', 'Comment recipient');
    const target = node('select'); target.setAttribute('aria-label', 'Comment location');
    if (held) {
      const choice = node('option', selectedKind === 'text' ? 'Selected passage' : selectedKind === 'image' ? 'Selected image' : 'Selected drawing');
      choice.value = selectedKind; target.append(choice);
      for (const shape of shapes) {
        const choice = node('option', String(shape.label || shape.id));
        choice.value = 'object:' + shape.id; target.append(choice);
      }
    }
    const whole = node('option', 'Whole document'); whole.value = 'document'; target.append(whole);
    let replyId = previousDraft?.replyId || null, busy = false, subscription = null;
    if (previousDraft) {
      field.value = previousDraft.text; recipient.value = previousDraft.recipient;
      if (!replyId && previousDraft.target !== 'document') {
        const pending = node('option', 'Choose a location for the saved draft'); pending.value = 'unavailable'; target.prepend(pending); target.value = 'unavailable';
      } else target.value = 'document';
      target.disabled = !!replyId;
    }
    const current = () => String(rapier.identity.authority) === documentId;
    const draft = () => ({documentId, filename: snapshot.filename, text: field.value, recipient: recipient.value,
      replyId, target: target.value});
    const keepDraft = () => {
      const value = draft();
      if (!value.text && !value.recipient) {
        const prior = drafts.read(draftId); return !prior || drafts.remove(draftId, prior);
      }
      const kept = drafts.write(draftId, value);
      if (!kept) status.textContent = 'This draft could not be saved on this device. Keep comments open or copy your text before leaving.';
      return kept;
    };
    keepActiveDraft = keepDraft;
    field.addEventListener('input', keepDraft); recipient.addEventListener('input', keepDraft); target.addEventListener('change', keepDraft);
    const render = async () => {
      if (!sheet.open || busy) return;
      if (!current()) { status.textContent = 'The document changed. Close comments and open them again.'; submit.disabled = true; return; }
      const saved = useHost ? await host().snapshot() : localSnapshot();
      if (!current()) return;
      const parsed = comments.parseComments(saved.text), threads = comments.commentThreads(saved.text, parsed);
      list.replaceChildren();
      if (parsed.reason) { status.textContent = 'This file contains a comment record that cannot be read. Its source is kept.'; return; }
      for (const thread of threads) {
        const article = node('article'), heading = node('p', thread.resolved ? 'Resolved' : 'Open');
        article.append(heading);
        if (thread.anchor.kind !== 'document') article.append(node('blockquote', thread.anchor.quote));
        if (thread.anchor.status === 'stale') article.append(node('p', 'The original location changed; this thread is kept without a live anchor.'));
        for (const item of thread.messages) {
          const by = item.author.kind === 'human' ? item.author.name || 'Person' : item.author.name;
          article.append(node('p', by + (item.recipient ? ' → ' + item.recipient : '') + (item.date ? ' · ' + item.date : '')), node('p', item.text));
        }
        const actions = node('div', null, 'settings-action-row');
        actions.append(button('Reply', e => {
          if (!e.isTrusted) return;
          replyId = thread.id; target.disabled = true; field.placeholder = 'Reply to this thread'; keepDraft(); field.focus();
        }), button(thread.resolved ? 'Reopen' : 'Resolve', e => void mutate({action: thread.resolved ? 'reopen' : 'resolve', thread_id: thread.id}, e)));
        if (globalThis.RapierMcpApp?.askAboutSelection) actions.append(button('Ask agent', e => {
          if (!e.isTrusted || !current()) return;
          const context = {threadId: thread.id, anchor: {...thread.anchor, ...comments.commentSourceRange(thread.anchor, parsed)}, messages: thread.messages};
          void globalThis.RapierMcpApp.askAboutSelection(JSON.stringify(context));
        }));
        article.append(actions); list.append(article);
      }
    };
    const mutate = async (args, e) => {
      if (!e.isTrusted || busy || !current()) return;
      const submitted = draft();
      keepDraft();
      busy = true; submit.disabled = true;
      try {
        const result = await call('comments.write', args, e, heldRange);
        if (['applied', 'rebased', 'unchanged'].includes(result?.outcome)) {
          if ((args.action === 'create' || args.action === 'reply') && JSON.stringify(draft()) === JSON.stringify(submitted)) {
            drafts.remove(draftId, submitted);
            field.value = ''; recipient.value = ''; replyId = null; target.disabled = false; field.placeholder = 'Add a comment';
          }
          status.textContent = '';
        } else status.textContent = result?.reason === 'context_expired' || result?.reason === 'target_changed'
          ? 'The selected location changed. Your comment is kept here; choose the whole document or reopen comments to select a fresh location.'
          : 'The comment was not applied. Your text is kept here. ' + String(result?.reason || 'Try again.');
      } catch (_) { status.textContent = 'The comment was not confirmed. Your text is kept here; try again.'; }
      finally { busy = false; submit.disabled = !current(); void render(); }
    };
    const submit = button('Add comment', e => {
      if (!replyId && target.value === 'unavailable') { status.textContent = 'Choose where this saved draft belongs before adding it.'; return; }
      const kind = target.value.startsWith('object:') ? 'drawing' : target.value;
      const args = {action: replyId ? 'reply' : 'create', text: field.value,
        ...(recipient.value.trim() ? {recipient: recipient.value.trim()} : {}),
        ...(replyId ? {thread_id: replyId} : {anchor: kind, ...(kind === 'document' ? {} : {context_handle: held}),
          ...(target.value.startsWith('object:') ? {object_id: target.value.slice(7)} : {})})};
      void mutate(args, e);
    });
    const actions = node('div', null, 'settings-action-row');
    actions.append(submit, button('New thread', e => {
      if (!e.isTrusted) return;
      replyId = null; target.disabled = false; field.placeholder = 'Add a comment'; keepDraft(); field.focus();
    }), button('Close', e => { if (e.isTrusted && !busy && keepDraft()) sheet.close(); }));
    const recovery = node('details'), recoveryTitle = node('summary', 'Saved comment drafts');
    recovery.append(recoveryTitle);
    for (const saved of drafts.list()) if (saved.id !== draftId && (saved.text || saved.recipient)) {
      const recovered = node('article');
      recovered.append(node('p', saved.filename), node('p', saved.text), node('p', saved.recipient), button('Use draft in this document', e => {
        if (!e.isTrusted || busy || !current()) return;
        if (field.value || recipient.value) { status.textContent = 'Finish or clear the current draft before recovering another.'; return; }
        field.value = saved.text; recipient.value = saved.recipient;
        replyId = saved.documentId === documentId ? saved.replyId : null;
        target.disabled = !!replyId;
        if (!replyId && saved.target !== 'document') {
          if (![...target.options].some(option => option.value === 'unavailable')) {
            const pending = node('option', 'Choose a location for the saved draft'); pending.value = 'unavailable'; target.prepend(pending);
          }
          target.value = 'unavailable';
        } else target.value = 'document';
        keepDraft(); field.focus();
      }), button('Discard saved draft', e => {
        if (!e.isTrusted || busy) return;
        const {id, ...value} = saved;
        if (drafts.remove(id, value)) recovered.remove();
      }));
      recovery.append(recovered);
    }
    recovery.hidden = recovery.children.length === 1;
    sheet.append(title, recovery, list, target, recipient, field, actions, status);
    sheet.addEventListener('cancel', e => { if (busy || !keepDraft()) e.preventDefault(); });
    const departing = event => { if ((field.value || recipient.value) && !keepDraft()) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', departing);
    sheet.addEventListener('close', () => { keepDraft(); keepActiveDraft = () => true; window.removeEventListener('beforeunload', departing); subscription?.(); openSheet = null; sheet.remove(); });
    document.body.append(sheet); openSheet = sheet; sheet.showModal();
    subscription = useHost ? host().subscribe(() => void render()) : null;
    await render(); field.focus(); return true;
  }

  return Object.freeze({open, keepDraft: () => keepActiveDraft()});
})();


const _rapierPluginDelete = {asking: null, busy: false, bound: false};
const RAPIER_PLUGIN_DELETE = Object.freeze({
	math: {name: 'math', what: 'the math renderer', after: 'Math shows as its TeX source until you install it again.',
		held: () => _rapierProviders.math?.status === 'ready' && _rapierProviders.math.deletable,
		async forget() { await _rapierProviders.math.forget(); _rapierUiMath.dismissed = true; if (typeof rerenderMathBlocks === 'function') rerenderMathBlocks(); }},
	mermaid: {name: 'diagram', what: 'the diagram renderer', after: 'Diagrams that need this plug-in show their source until you install it again.',
		held: () => _rapierProviders.mermaid?.status === 'ready' && _rapierProviders.mermaid.deletable,
		async forget() { await _rapierProviders.mermaid.forget(); await _rapierProviders['mermaid-zenuml']?.forget(); _rapierUiDiagram.dismissed = true; if (typeof rerenderDiagramBlocks === 'function') rerenderDiagramBlocks(); }},
	pdf: {name: 'PDF import', what: 'the PDF reader', after: 'Importing a PDF asks to download it again.',
		held: () => { const state = globalThis.RapierPdfPlugin?.state(); return !!state?.installed && state.deletable; },
		async forget() { await globalThis.RapierPdfPlugin.forget(); if (typeof _rapierPdfSettingsRefresh === 'function') _rapierPdfSettingsRefresh(); }},
	drawing: {name: 'Drawing', what: 'the Drawing part kept on this device', after: 'Draw, Paint and watercolor download it again when you next open them. Your drawings stay in your documents.',
		held: () => RapierParts.status('drawing')?.status === 'stored' || RapierParts.status('drawing')?.status === 'ready' && RapierParts.deletable('drawing'),
		async forget() { await RapierParts.forget('drawing'); _rapierDrawingRowPaint(); }},
	notes: {name: 'Notes', what: 'the Notes part kept on this device', after: 'Notes downloads it again when you next open it. Your notes stay where they are.',
		held: () => RapierParts.status('notes')?.status === 'stored' || RapierParts.status('notes')?.status === 'ready' && RapierParts.deletable('notes'),
		async forget() { await RapierParts.forget('notes'); _rapierNotesPartRowPaint(); }},
	'jxl-complete': {name: 'JPEG XL complete', what: 'JPEG XL complete kept on this device', after: 'Converting a video or an animation downloads it again. Pictures convert as before.',
		held: () => RapierParts.status('jxlcomplete')?.status === 'stored' || RapierParts.status('jxlcomplete')?.status === 'ready' && RapierParts.deletable('jxlcomplete'),
		async forget() { await RapierParts.forget('jxlcomplete'); _rapierJxlCompleteRowPaint(); }},
	borders: {host: 'templates', name: 'Page borders', what: 'the page borders kept on this device', after: 'They download again when you next open them.',
		held: () => _rapierGalleryRows.get('borders').held,
		async forget() {
			if (!_rapierComposerPart) await RapierParts.need('presets');
			await _rapierComposerPart.gallery.forget('borders');
			_rapierGalleryRows.get('borders').held = false; _rapierGalleryRowsPaint();
		}},
	elements: {host: 'elements', name: 'Elements', what: 'every Element kept on this device', after: 'They download again when you next open them.',
		held: () => _rapierGalleryRows.get('elements').held,
		async forget() {
			if (!_rapierComposerPart) await RapierParts.need('presets');
			await _rapierComposerPart.gallery.forget('elements');
			_rapierGalleryRows.get('elements').held = false; _rapierGalleryRowsPaint();
		}},
	letters: {host: 'lettersets', name: 'Letter sets', what: 'the letter sets kept on this device', after: 'They download again when you next open them.',
		held: () => _rapierGalleryRows.get('letters').held,
		async forget() {
			if (!_rapierComposerPart) await RapierParts.need('presets');
			await _rapierComposerPart.gallery.forget('letters');
			_rapierGalleryRows.get('letters').held = false; _rapierGalleryRowsPaint();
		}},
	ocr: {name: 'text in pictures', what: 'the text reader and every word it read in your pictures', after: 'Search stops finding the words in pictures.',
		held: () => _rapierProviders.ocr?.status === 'ready' && _rapierProviders.ocr.deletable,
		async forget() { await _rapierOcrForgetPlugin(); }},
});

function _rapierPluginDeleteAsk(key) {
	const plugin = RAPIER_PLUGIN_DELETE[key];
	if (!plugin || !plugin.held() || _rapierPluginDelete.busy) return;
	const overlay = _sheetsEnsurePluginDeleteOverlay();
	if (!plugin || !overlay || !plugin.held() || _rapierPluginDelete.busy) return;
	_rapierPluginDelete.asking = key;
	document.getElementById('plugin-delete-title').textContent = 'Delete the ' + plugin.name + ' plugin?';
	const hostWords = window.RapierPlatform?.resources.installMessage?.(plugin.host || key, 'delete') || '';
	document.getElementById('plugin-delete-body').textContent = hostWords ? hostWords + '\n• ' + plugin.after
		: '• Removes ' + plugin.what + '.\n• ' + plugin.after;
	document.getElementById('plugin-delete-body').style.whiteSpace = 'pre-line';
	document.getElementById('plugin-delete-error').hidden = true;
	_rapierPluginDeletePaint();
	openDialog(overlay, {panel: '.settings-panel', onEscape: _rapierPluginDeleteKeep});
}
function _rapierPluginDeletePaint() {
	const busy = _rapierPluginDelete.busy, now = document.getElementById('plugin-delete-now');
	if (!now) return;
	now.disabled = busy;
	now.textContent = busy ? 'deleting…' : 'delete';
}
function _rapierPluginDeleteKeep() {
	if (_rapierPluginDelete.busy) return;
	_rapierPluginDelete.asking = null;
	closeDialog(document.getElementById('plugin-delete-overlay'));
}
async function _rapierPluginDeleteNow() {
	const state = _rapierPluginDelete, key = state.asking, plugin = RAPIER_PLUGIN_DELETE[key];
	if (!plugin || state.busy) return;
	state.busy = true; _rapierPluginDeletePaint();
	try {
		if (typeof _rapierPersonal !== 'undefined') _rapierPersonal.declinePlugin(key);
		await plugin.forget();
		state.asking = null;
		closeDialog(document.getElementById('plugin-delete-overlay'));
	} catch (error) {
		const said = document.getElementById('plugin-delete-error');
		said.textContent = 'Not deleted: ' + String(error?.message || error);
		said.hidden = false;
	} finally {
		state.busy = false; _rapierPluginDeletePaint();
		if (typeof renderSettings === 'function') { try { renderSettings(); } catch (_) {} }
	}
}

function _rapierPluginDeleteBind() {
	const state = _rapierPluginDelete;
	if (state.bound) return;
	state.bound = true;
	document.addEventListener('click', event => {
		const control = event.target instanceof Element ? event.target.closest('[data-action]') : null;
		const act = control?.dataset.action;
		if (act === 'plugin-delete') _rapierPluginDeleteAsk(control.dataset.plugin);
		else if (act === 'plugin-delete-now') void _rapierPluginDeleteNow();
		else if (act === 'plugin-delete-keep') _rapierPluginDeleteKeep();
	});
}
_rapierPluginDeleteBind();



function _sheetsOpenProSheet(detail = {}) {
	const refs = _rapierUi.refs;
	const feature = String(detail.feature || '');
	const waterOffer = !!(feature && globalThis.RapierProducts?.painting?.includes(feature) &&
		typeof window.RapierPlatform?.water?.authorize === 'function' && window.RapierPlatform?.water?.available !== true);
	if (!waterOffer && (!_rapierUiPlatformFacts().pro || _rapierUiPro.unlocked)) return false;
	_sheetsEnsureProOverlay();
	if (_rapierUiDialogIsOpen(refs.proOverlay)) { _rapierUiPro.feature = feature; renderProSheet(); return true; }
	if (feature && !waterOffer) {
		try { if (!_rapierFeatureAllowed(feature) === false) return false; }
		catch (_) { return false; }
	}
	_rapierUiPro.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

	if (_rapierUiPro.returnFocus &&
			_rapierUiPro.returnFocus.matches('input, textarea, [contenteditable="true"]')) {
		try { _rapierUiPro.returnFocus.blur(); } catch (_) {}
	}
	const syncOverlay = document.getElementById('notes-sync-overlay');
	_rapierUiPro.returnSurface =
			_rapierUiDialogIsOpen(syncOverlay) ? 'sync'
		: _rapierUiDialogIsOpen(refs.settingsOverlay) ? 'settings'
		: _rapierUiDialogIsOpen(refs.exportOverlay) ? 'export'
		: _rapierUiDialogIsOpen(refs.shareOverlay) ? 'share'
		: rapier.compare.active ? 'compare' : '';
	_rapierUiPro.feature = feature;
	closeDialog(refs.settingsOverlay);
	closeDialog(refs.exportOverlay);
	closeDialog(refs.shareOverlay);
	if (_rapierUiPro.returnSurface === 'sync') closeDialog(syncOverlay);
	renderProSheet();
	openDialog(refs.proOverlay, { panel: '.pro-sheet', noreturn: true });
	return true;
}

function _sheetsOpenImagePreview() {
	if (typeof _rapierEnsureImageUi !== 'function') {
		if (_rapierPartAvailable('imagetools')) void _rapierPartReady('imagetools').then(ready => { if (ready) _sheetsOpenImagePreview(); });
		return;
	}
	_rapierEnsureImageUi();
	const source = _rapierImageRuntime.image?.getAttribute('src') || '';
	if (!source) return;
	const preview = _rapierImageRuntime.lightbox;
	const image = preview.querySelector('img');
	image.src = source;
	image.alt = _rapierImageRuntime.image?.getAttribute('alt') || '';

	openDialog(preview);
}

function _rapierPictureFormatNote() {
    return _rapierJxlEncoderPresent() ?
        'Pictures are saved as JPEG XL: small files at full quality. ' +
        'GitHub and Obsidian don’t show JPEG XL yet; choose PNG or JPEG for files you post there.' :
        'Pictures are saved as PNG, or JPEG for photos.';
}

async function _rapierConvertImageFormat(blockId, imageIndex, format, alt) {
    if (_rapierUserMutationBlocked()) return false;
    const record = _rapierImageRecord(blockId, imageIndex);
    if (!record) { showToast('Picture not found.', 'info'); return false; }
    const assets = globalThis.RapierImageAssets, embedded = globalThis.RapierEmbeddedImages;
    const image = _rapierImageRuntime.image;
    const id = image?.getAttribute('data-rapier-asset') || image?.getAttribute('data-rapier-image-url') || record.image.reference || record.image.destination;
    const stamp = _rapierMutationStamp(), occurrence = record.image.source, loadToken = rapier.identity.loadToken;
    const fresh = () => {
        const now = _rapierImageRecord(blockId, imageIndex);
        return _rapierMutationStampIsCurrent(stamp) && loadToken === rapier.identity.loadToken && !!now && now.image.source === occurrence;
    };
    let file;
    const controller = new AbortController();
    const popup = _rapierProgressOpen({label: 'Saving picture', after: 500, cancel: () => controller.abort()});
    try {
        const row = await embedded.portable(_rapierSourceText(), id, {png: format === 'png'});
        controller.signal.throwIfAborted();
        let bytes = assets.decodeDataImage(row.url), type = row.type;
        if (format === 'jpeg' && type !== 'image/jpeg') {
            const decoded = await _rapierDecodeRaster(new Blob([bytes], {type}));
            const canvas = document.createElement('canvas');
            canvas.width = row.width; canvas.height = row.height;
            try {
                const context = canvas.getContext('2d', {alpha: false});
                if (!context) throw new Error('Image conversion is unavailable.');
                context.fillStyle = '#fff'; context.fillRect(0, 0, row.width, row.height);
                context.drawImage(decoded, 0, 0, row.width, row.height);
                const blob = await _rapierCanvasBlob(canvas, 'image/jpeg', 0.92);
                if (!blob || blob.type !== 'image/jpeg') throw new Error(_rapierUiHere() + ' cannot make a JPEG.');
                bytes = new Uint8Array(await blob.arrayBuffer()); type = 'image/jpeg';
            } finally {
                canvas.width = 0; canvas.height = 0;
                if (decoded?.close) decoded.close(); else if (decoded?.nodeName === 'IMG') decoded.removeAttribute('src');
            }
        }
        const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : type === 'image/jxl' ? 'jxl' : 'png';
        file = new File([bytes], 'picture.' + ext, {type});
        controller.signal.throwIfAborted();
    } catch (error) {
        popup.end();
        if (error?.name !== 'AbortError') showToast('Couldn’t change the picture format.', 'error', null, error);
        return false;
    }
    if (!fresh()) { popup.end(); showToast('Picture changed. Open it again.', 'info'); return false; }
    return _rapierPasteRasterImage(file, {replaceImage: {blockId, imageIndex}, defaultAlt: alt,
        direct: {profile: format === 'jxl' ? 'jxl' : 'original', fresh, signal: controller.signal, progress: fraction => popup.set(fraction)}}).finally(popup.end);
}

function _sheetsEditSelectedImage() {
    if (_rapierUserMutationBlocked()) return;
    if (typeof _rapierSelectedImageCodec !== 'function') {
        if (_rapierPartAvailable('imagetools')) void _rapierPartReady('imagetools').then(ready => { if (ready) _sheetsEditSelectedImage(); });
        return;
    }
    const record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
    if (!record) { showToast('Picture not found.', 'info'); return; }
    const alt = _rapierImageRuntime.image?.getAttribute('alt') ??
        _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).alt);
    const codec = _rapierSelectedImageCodec(record);
    const convertible = !!codec && codec !== 'image/svg+xml';
    const current = codec === 'image/jxl' ? 'jxl' : codec === 'image/jpeg' ? 'jpeg' : codec === 'image/webp' ? 'webp' : 'png';
    const formats = [
        ...(_rapierJxlEncoderPresent() ? [{value: 'jxl', label: 'Compact', detail: 'JPEG XL · smallest file, full quality'}] : []),
        {value: 'png', label: 'PNG', detail: 'Opens everywhere · exact pixels, larger file'},
        {value: 'jpeg', label: 'JPEG', detail: 'Opens everywhere · for photos'},
    ];
    if (current === 'webp') formats.push({value: 'webp', label: 'WebP', detail: 'As embedded now'});
    _openFieldDialog({
        title: 'image description',
        fields: [{label: 'description (alt text)', placeholder: 'what the picture shows', value: alt}].concat(convertible ? [
            {label: 'Picture format', type: 'choice', advanced: true, value: current, options: formats, description: _rapierPictureFormatNote()},
        ] : []),
        secondaryActions: [{label: 'replace image', onSelect(values) {
            _rapierChooseRasterFile({replaceImage: {blockId: record.block.id, imageIndex: record.imageIndex}}, values[0]);
        }}].concat(convertible && _rapierPartAvailable('trace') && typeof _rapierTraceSelectedImage === 'function' ? [{
            label: 'trace to svg', onSelect() { _rapierTraceSelectedImage(); },
        }] : []),
        okLabel: 'save',
        onOk(values) {
            if (convertible && values[1] && values[1] !== current) void _rapierConvertImageFormat(record.block.id, record.imageIndex, values[1], values[0]);
            else _rapierSetImageAlt(record.block.id, record.imageIndex, values[0]);
        },
    });
}

function _sheetsShowShortcuts() {
	const commands = _rapierCommandList(), seen = new Set(), lines = [];
	for (const [chord, id] of Object.entries(_rapierChordCommands())) {
		const command = commands.find(row => row.id === id);
		if (!command || seen.has(id)) continue;
		seen.add(id);
		const family = command.family && RAPIER_COMMAND_FAMILIES[command.family];
		lines.push(_rapierChordWords(chord) + ' — ' + (family ? family.label + ': ' : '') + command.label);
	}
	const table = _rapierPartAvailable('tables') ? _rapierChordWords(_rapierTableKeys().move + 'Arrow — Move a table row or column; ' + _rapierTableKeys().width + 'Left or Right — Its width; ' +
		_rapierTableKeys().pick + 'Space, ' + _rapierTableKeys().pick + 'Shift+Space — Pick its column, its row') : '';
	lines.push(_rapierChordWords('Mod+K, Mod+Shift+P or F1 — Commands'), 'F2 — Rename the file', 'F3, Shift+F3 — Next or previous match',
		_rapierChordWords('Mod+P — Export PDF'), _rapierChordWords('Mod+Z — Undo; Mod+Shift+Z or Mod+Y — Redo'),
		_rapierChordWords((_rapierMac() ? '' : 'Alt+Up or Down, or ') + 'Alt+Shift+Up or Down — Move the block, list item or section the cursor is in (on an outline row, its section)'),
		_rapierChordWords('Mod+Shift+A — Select the block; again, its section. Then Up or Down — The next block; Alt+Shift+Up or Down — Move it; ' +
			'Mod+C, Mod+X, Delete — Copy, cut, delete; Enter — Edit; Escape — Let go'),
		'Tab, Shift+Tab — Indent a list or move between table cells; Escape, then Tab, leaves the page', ...(table ? [table] : []),
		'Enter on a picture — Picture tools; Shift+F10 on a section’s arrow — Will',
		...(_rapierPartAvailable('notes') ? ['In Notes: J, K or arrows — Next or previous note; Enter — Open; C — New note; / — Search; F — Pin; E — Archive; # — Trash; X — Select'] : []));
	return _rapierInfoSheetShow('keyboard', lines);
}

function _sheetsRenderProSheet() {
	const refs = _rapierUi.refs;
	if (!refs?.proOverlay) return;
	const platform = window.RapierPlatform, web = platform?.environment?.id === 'web';
	const supported = platform?.pro?.supported !== false;
	const painting = globalThis.RapierProducts?.painting;
	const watercolor = !!(web && Array.isArray(painting) && painting.includes(_rapierUiPro.feature));
	const copy = _rapierUiPro.featureCopy(), status = (!supported && web) ? 'Buying opens soon.' : _rapierUiPro.statusText();
	refs.proCopy.textContent = copy;
	refs.proCopy.hidden = !copy;
	const features = _rapierProFeaturesHere();
	refs.proList.replaceChildren(...(watercolor ? features.filter(feature => painting.includes(feature.id)) : features).map(feature => {
		const item = document.createElement('li');
		item.textContent = feature.name;
		return item;
	}));
	refs.proBuy.disabled = !supported || _rapierUiPro.busy;
	const apps = document.getElementById('pro-sheet-watercolor');
	if (apps) {
		apps.hidden = !watercolor;
		if (watercolor) {
			const heading = _sheetsDom('p', 'pro-sheet__feature pro-sheet__apps-title', 'Watercolor for Android and Windows');
			const row = _sheetsDom('div', 'pro-sheet__apps-row');
			const catalog = typeof RAPIER_WATERCOLOR_APPS !== 'undefined' && Array.isArray(RAPIER_WATERCOLOR_APPS) ? RAPIER_WATERCOLOR_APPS : [];
			for (const label of ['Android', 'Windows']) {
				const href = catalog.find(item => item.label === label)?.href || '';
				if (href) {
					const link = _sheetsDom('a', 'pro-sheet__buy', label);
					link.setAttribute('href', href);
					link.setAttribute('target', '_blank');
					link.setAttribute('rel', 'noopener');
					row.append(link);
				} else {
					const btn = _sheetsDom('button', 'pro-sheet__buy', label);
					btn.type = 'button';
					btn.disabled = true;
					row.append(btn);
				}
			}
			apps.replaceChildren(heading, row);
		} else {
			apps.replaceChildren();
		}
	}
	refs.proRestore.disabled = !supported || _rapierUiPro.busy;
	const restoreRow = document.getElementById('pro-sheet-restore-row');
	if (restoreRow) restoreRow.hidden = !(web && supported && _rapierUiPro.restoreOpen);
	for (const field of _rapierUiProRestoreFields()) if (field) field.disabled = !supported || _rapierUiPro.busy;
	refs.proStatus.textContent = status;
	refs.proStatus.hidden = !status;
}

_rapierSheetsPart = Object.freeze({
  shortcuts: _sheetsShowShortcuts,
  openPro: _sheetsOpenProSheet,
  renderPro: _sheetsRenderProSheet,
  imagePreview: _sheetsOpenImagePreview,
  editImage: _sheetsEditSelectedImage,
  openInfo: kind => _rapierOpenInfoSheet(kind),
  showInfo: (title, linesOrList) => _sheetsShowInfo(title, linesOrList),
  ensureCommercial: () => _sheetsEnsureCommercialOverlay(),
  ensureIconColour: () => _sheetsEnsureIconColourOverlay(),
  ensurePluginOverlay: key => _sheetsEnsurePluginOverlay(key),
  ensurePluginDelete: () => _sheetsEnsurePluginDeleteOverlay(),
  ensureLettersOverlay: () => _sheetsEnsureLettersOverlay(),
  pluginDelete: key => _rapierPluginDeleteAsk(key),
  commentsOpen: event => _sheetsComments.open(event),
  commentsKeepDraft: () => _sheetsComments.keepDraft(),
});
_sheetsRenderProSheet();
})();

function _openFieldDialog(opts) {
	var title = opts.title, fields = opts.fields, okLabel = opts.okLabel,
			onOk = opts.onOk, onCancel = opts.onCancel,
			secondaryActions = Array.isArray(opts.secondaryActions) ? opts.secondaryActions : [];
	document.getElementById('rapier-field-dialog')?.remove();
	const serial = ++_rapierDialogRuntime.serial;
	const titleId = 'rapier-field-dialog-title-' + serial;
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-field-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute?.('role', 'dialog');
	overlay.setAttribute?.(title ? 'aria-labelledby' : 'aria-label', title ? titleId : (opts.ariaLabel || 'edit'));

	const fieldsHtml = fields.map(function (field, index) {
		const fieldId = 'rapier-field-dialog-' + serial + '-field-' + index;

        if (field.type === 'toggle') {
            return '<label class="link-dialog__toggle" for="' + fieldId + '">' +
                '<input id="' + fieldId + '" type="checkbox" role="switch" data-field="' + index + '"' +
                (field.description ? ' aria-describedby="' + fieldId + '-description"' : '') +
                (field.value ? ' checked' : '') + '><span>' + _escHtml(field.label) + '</span></label>' +
                (field.description ? '<p id="' + fieldId + '-description" class="link-dialog__description">' + _escHtml(field.description) + '</p>' : '');
        }
		if (field.type === 'choice') {
			return '<fieldset class="link-dialog__choices" data-field="' + index + '"><legend class="link-dialog__label">' + _escHtml(field.label) + '</legend>' +
				field.options.map(option => '<label class="link-dialog__choice"><input type="radio" name="' + fieldId + '" value="' + _escAttr(option.value) + '"' +
					(option.value === field.value ? ' checked' : '') + '><span>' + _escHtml(option.label) +
					'<small data-choice-detail>' + _escHtml(option.detail || '') + '</small></span></label>').join('') +
				(field.description ? '<p class="link-dialog__description">' + _escHtml(field.description) + '</p>' : '') + '</fieldset>';
		}
		if (field.type === 'select') {
			const options = field.options.map(function (option) {
				return '<option value="' + _escAttr(option.value) + '"' + (option.value === field.value ? ' selected' : '') + '>' + _escHtml(option.label) + '</option>';
			}).join('');
			return '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' +
						 '<select id="' + fieldId + '" class="link-dialog__input" data-field="' + index + '">' + options + '</select>';
		}
		if (field.type === 'multiline') {
			return (field.label ? '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' : '') +
				'<textarea id="' + fieldId + '" class="link-dialog__input link-dialog__input--multiline" data-field="' + index + '" spellcheck="false" ' +
				(field.label ? '' : 'aria-label="' + _escAttr(opts.title || '') + '" ') +
				'autocapitalize="off" autocorrect="off" rows="8" placeholder="' + _escAttr(field.placeholder || '') + '">' + _escHtml(field.value || '') + '</textarea>';
		}
		return '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' +
					 '<input id="' + fieldId + '" type="text" class="link-dialog__input" data-field="' + index + '" spellcheck="false" ' +
					 'autocapitalize="off" autocorrect="off" placeholder="' + _escAttr(field.placeholder || '') + '" value="' + _escAttr(field.value || '') + '" />';
	});
	const advancedId = 'rapier-field-dialog-advanced-' + serial;
	const advancedHtml = fieldsHtml.filter((_, index) => fields[index].advanced).join('');

	overlay.innerHTML =
		'<div class="link-dialog">' +
			(title ? '<div class="link-dialog__title" id="' + titleId + '">' + _escHtml(title) + '</div>' : '') +
			(opts.description ? '<p class="link-dialog__description">' + _escHtml(opts.description) + '</p>' : '') +
			fieldsHtml.filter((_, index) => !fields[index].advanced).join('') +
			(advancedHtml ? '<div class="settings-disclosure-shell"><button type="button" class="settings-disclosure-title link-dialog__advanced-toggle" aria-expanded="false" aria-controls="' + advancedId + '">' +
				'<span>Advanced</span><span class="settings-disclosure-title__glyph" aria-hidden="true"></span></button>' +
				'<div id="' + advancedId + '" class="settings-disclosure" data-open="false" aria-hidden="true" inert><div class="settings-disclosure__inner"><div class="link-dialog__advanced-content">' +
				advancedHtml + '</div></div></div></div>' : '') +
			'<p class="link-dialog__status" role="status" hidden></p>' +
			'<div class="link-dialog__actions">' +
				secondaryActions.map(function (action, index) {
					return '<button type="button" class="link-dialog__btn" data-secondary="' + index + '">' +
						_escHtml(action.label || 'choose') + '</button>';
				}).join('') +
				'<span class="link-dialog__spacer"></span>' +
				'<button type="button" class="link-dialog__btn" data-act="cancel">cancel</button>' +
				'<button type="button" class="link-dialog__btn link-dialog__btn--primary" data-act="ok">' + _escHtml(okLabel || 'ok') + '</button>' +
			'</div>' +
		'</div>';

	let preparation = null;
	const progress = _rapierProgressOver(overlay);
	const lifetime = new AbortController();
	const state = _rapierBeginEngineDialog(overlay, () => {
		progress.release();
		preparation?.abort();
		lifetime.abort();
		if (typeof onCancel === 'function') onCancel();
	});

	const openedAt = Date.now();
	const inputs = fields.map((_, index) => overlay.querySelector('[data-field="' + index + '"]'));
	const ok = overlay.querySelector('[data-act="ok"]');
	const status = overlay.querySelector('.link-dialog__status');
	const advanced = overlay.querySelector('.link-dialog__advanced-toggle');
	const controls = [...inputs, ok, ...overlay.querySelectorAll('[data-secondary],.link-dialog__advanced-toggle')];
	advanced?.addEventListener('click', () => {
		const body = document.getElementById(advancedId), open = advanced.getAttribute('aria-expanded') !== 'true';
		advanced.setAttribute('aria-expanded', String(open));
		body.dataset.open = String(open); body.inert = !open; body.setAttribute('aria-hidden', String(!open));
	});
	const setStatus = (message, error = false) => {
		status.textContent = message; status.hidden = !message;
		status.toggleAttribute('data-error', error);
	};
	requestAnimationFrame(function () {
		if (_rapierDialogRuntime.active !== state) return;
		if (opts.initialFocus === 'submit' && !matchMedia('(pointer: fine)').matches) ok.focus();
		else {
			const first = inputs[0]?.tagName === 'FIELDSET' ? inputs[0].querySelector(':checked') || inputs[0].querySelector('input') : inputs[0];
			(first || ok).focus();
			if (first && typeof first.select === 'function') first.select();
		}
	});

	function values() { return inputs.map(input => input.tagName === 'FIELDSET' ? input.querySelector(':checked')?.value ?? '' : input.type === 'checkbox' ? input.checked : input.value); }
	async function submit() {
		if (preparation) return;
		const submitted = values();
		if (!_rapierEngineDialogSubmitAdmission(state)) return;
		let prepared;
		if (typeof opts.prepare === 'function') {
			const returnTo = document.activeElement;
			let failed = false;
			const controller = new AbortController(); preparation = controller;
			controls.forEach(control => { control.disabled = true; });
			overlay.querySelector('[data-act="cancel"]').focus({preventScroll: true});
			(overlay.querySelector('[role="dialog"]') || overlay).setAttribute?.('aria-busy', 'true');
			setStatus('');
			const popup = progress.open({label: opts.progress || 'Working', after: 500});
			try {
				prepared = await opts.prepare(submitted, {signal: controller.signal, progress: fraction => {
					if (_rapierDialogRuntime.active === state && !controller.signal.aborted) popup.set(fraction);
				}});
				if (controller.signal.aborted || _rapierDialogRuntime.active !== state) return;
			} catch (error) {
				if (!controller.signal.aborted && _rapierDialogRuntime.active === state) {
					failed = true;
					setStatus(String(error.message || error), true);
				}
				return;
			} finally {
				popup.end();
				preparation = null;
				controls.forEach(control => { control.disabled = false; });
				(overlay.querySelector('[role="dialog"]') || overlay).removeAttribute?.('aria-busy');
				if (failed) (overlay.contains(returnTo) ? returnTo : ok).focus({preventScroll: true});
			}
			if (!_rapierEngineDialogSubmitAdmission(state)) return;
		}
		if (!state.close(opts.restoreFocus !== false)) return;
		progress.release();
		lifetime.abort();
		if (typeof onOk === 'function') {
			try { await onOk(submitted, prepared); }
			catch (error) { showToast('That didn’t work. Try again.', 'error', null, error); }
		}
	}
	overlay.addEventListener('keydown', function (event) {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && event.target.tagName === 'TEXTAREA' && !(event.ctrlKey || event.metaKey)) return;
		if (event.key === 'Enter' && !['SELECT', 'BUTTON'].includes(event.target.tagName) && !['checkbox', 'radio'].includes(event.target.type)) { event.preventDefault(); submit(); }
	});
	overlay.addEventListener('click', function (event) {
		if (event.target === overlay) { if (Date.now() - openedAt < 350) return; state.cancel(true); return; }
		const secondary = event.target.closest?.('[data-secondary]');
		if (secondary) {
			if (preparation) return;
			const index = Number(secondary.dataset.secondary);
			const action = secondaryActions[index];
			const submitted = values();
			if (!action || !_rapierEngineDialogSubmitAdmission(state) || !state.close(true)) return;
			progress.release();
			lifetime.abort();
			if (typeof action.onSelect === 'function') action.onSelect(submitted);
			return;
		}
		const act = event.target.closest?.('[data-act]')?.dataset.act;
		if (act === 'ok') submit();
		else if (act) state.cancel(true);
	});
	return {overlay, inputs, advanced, signal: lifetime.signal, progress: options => progress.open(options)};
}
function _rapierLinkAddress(value) {
	const text = String(value || '').trim(), host = /^(?:www\.)?([a-z0-9-]+\.)+([a-z]{2,})(?::\d+)?(?:[/?#]\S*)?$/i.exec(text);
	if (!host || /^[a-z][a-z0-9+.-]*:/i.test(text)) return value;
	const web = /^(?:com|org|net|io|dev|app|co|ai|edu|gov|info|me|uk|au|nz|ca|us|de|fr|nl|es|it|eu|jp|in|website|site|blog|news|xyz|tv)$/i;
	return /^www\./i.test(text) || web.test(host[2]) ? 'https://' + text : value;
}

function _openLinkDialog({ url, canClear, onOk, onClear, onCancel, title = 'link', okLabel = 'ok', notes = null }) {
	document.getElementById('rapier-link-dialog')?.remove();
	const serial = ++_rapierDialogRuntime.serial;
	const titleId = 'rapier-link-dialog-title-' + serial;
	const inputId = 'rapier-link-dialog-url-' + serial;
	const noteId = 'rapier-link-dialog-note-' + serial;
	const noteSource = typeof notes === 'function' ? notes : null;
	let noteRows = null;
	if (noteSource) try { noteRows = noteSource(''); } catch (_) { noteRows = null; }
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-link-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute?.('role', 'dialog');
	overlay.setAttribute?.('aria-labelledby', titleId);
	overlay.innerHTML =
		'<div class="link-dialog">' +
			'<div class="link-dialog__title" id="' + titleId + '">' + _escHtml(title) + '</div>' +
			'<label class="link-dialog__label" for="' + inputId + '">url</label>' +
			'<input id="' + inputId + '" type="url" class="link-dialog__input" spellcheck="false" autocapitalize="off" autocorrect="off" />' +
			(noteRows ?
				'<label class="link-dialog__label" for="' + noteId + '">note</label>' +
				'<input id="' + noteId + '" type="text" class="link-dialog__input" placeholder="find a note" ' +
					'spellcheck="false" autocapitalize="off" autocorrect="off" enterkeyhint="go" ' +
					'role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="true" aria-controls="' + noteId + '-rows" />' +
				'<div id="' + noteId + '-rows" class="link-dialog__notes" role="listbox" aria-label="notes to link"></div>'
			: '') +
			'<div class="link-dialog__actions">' +
				(canClear ? '<button type="button" class="link-dialog__btn link-dialog__btn--danger" data-act="clear">clear</button>' : '') +
				'<span class="link-dialog__spacer"></span>' +
				'<button type="button" class="link-dialog__btn" data-act="cancel">cancel</button>' +
				'<button type="button" class="link-dialog__btn link-dialog__btn--primary" data-act="ok">' + _escHtml(okLabel) + '</button>' +
			'</div>' +
		'</div>';
	const state = _rapierBeginEngineDialog(overlay, onCancel);
	const input = overlay.querySelector('.link-dialog__input');
	input.value = url || '';
	requestAnimationFrame(() => {
		if (_rapierDialogRuntime.active !== state) return;
		input.focus(); input.select();
	});

	const noteInput = noteRows ? overlay.querySelector('#' + noteId) : null;
	const noteList = noteRows ? overlay.querySelector('.link-dialog__notes') : null;
	let offered = noteRows || [], chosen = 0;
	function choose(at) {
		chosen = at;
		for (const row of noteList.querySelectorAll('[data-link-note]')) row.setAttribute('aria-selected', String(Number(row.dataset.linkNote) === at));
		const row = noteList.querySelector('[aria-selected="true"]');
		row?.scrollIntoView({ block: 'nearest' });
		if (row) noteInput.setAttribute('aria-activedescendant', row.id); else noteInput.removeAttribute('aria-activedescendant');
	}
	function paintNotes() {
		try { offered = noteSource(noteInput.value) || []; } catch (_) { offered = []; }
		noteList.replaceChildren();
		noteInput.removeAttribute('aria-activedescendant');
		if (!offered.length) {
			const empty = document.createElement('div');
			empty.className = 'rapier-notes-picker-empty';
			empty.setAttribute('role', 'option');
			empty.setAttribute('aria-disabled', 'true');
			empty.textContent = noteInput.value ? 'No note by that name' : 'No other note to link yet';
			noteList.appendChild(empty);
			srAnnounce(empty.textContent);
			return;
		}
		offered.forEach((row, i) => {
			const button = document.createElement('button');
			button.type = 'button';
			button.className = 'rapier-notes-btn';
			button.tabIndex = -1;
			button.onmousedown = event => event.preventDefault();
			button.setAttribute('role', 'option');
			button.id = noteId + '-row-' + i;
			button.dataset.linkNote = String(i);
			const span = document.createElement('span');
			span.textContent = row.title;
			button.appendChild(span);
			noteList.appendChild(button);
		});
		choose(0);
	}
	if (noteInput) {
		paintNotes();
		noteInput.addEventListener('input', paintNotes);
		noteList.addEventListener('focusin', event => { const row = event.target.closest('[data-link-note]'); if (row) choose(Number(row.dataset.linkNote)); });
		noteList.addEventListener('click', event => {
			const row = event.target.closest('[data-link-note]');
			if (row) submit(offered[Number(row.dataset.linkNote)] || null);
		});
	}

	function submit(note = null) {
		const value = _rapierLinkAddress(input.value);
		if (!_rapierEngineDialogSubmitAdmission(state)) return;
		if (!state.close(true)) return;
		if (typeof onOk === 'function') onOk(value, note);
	}
	overlay.addEventListener('keydown', event => {
		if (event.isComposing || event.keyCode === 229) return;
		if (noteInput && document.activeElement === noteInput && offered.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			choose((chosen + (event.key === 'ArrowDown' ? 1 : -1) + offered.length) % offered.length);
			return;
		}
		if (event.key !== 'Enter') return;
		if (noteInput && document.activeElement === noteInput) {
			event.preventDefault();
			if (offered.length) submit(offered[chosen] || offered[0]);
			return;
		}
		if (document.activeElement === input) { event.preventDefault(); submit(); }
	});
	overlay.addEventListener('click', event => {
		if (event.target === overlay) { state.cancel(true); return; }
		const act = event.target.closest?.('[data-act]')?.dataset.act;
		if (!act) return;
		if (act === 'ok') submit();
		else if (act === 'clear') {
			if (!_rapierEngineDialogSubmitAdmission(state)) return;
			if (!state.close(true)) return;
			if (typeof onClear === 'function') onClear();
		} else state.cancel(true);
	});
}
