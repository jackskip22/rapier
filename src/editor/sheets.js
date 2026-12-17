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
const _sheetsWindowsProTerms = app => `This one-time purchase is intended to be as simple and reliable as possible. Your code works offline and unlocks ${app} for one Windows device ID. If you reinstall Windows or get a new computer, you can press "Restore Purchase" to request one additional unlock code. After that, no more codes can be generated from that purchase. If you experience any issues with the app itself, please email hello@rapier.website and it will be fixed.`;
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
	const terms = _sheetsDom('p', 'pro-sheet__copy', _sheetsWindowsProTerms(window.RapierPlatform?.environment?.app === 'watercolor' ? 'Watercolor' : 'Rapier')); terms.id = 'pro-sheet-terms'; terms.hidden = true;
	const redeem = _sheetsDom('button', 'pro-sheet__secondary', 'Restore Purchase'); redeem.type = 'button'; redeem.id = 'pro-sheet-redeem'; redeem.hidden = true; redeem.setAttribute('data-action', 'pro-redeem');
	const status = _sheetsDom('p', 'pro-sheet__status', ''); status.id = 'pro-sheet-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
	body.append(title, copy, list, terms, buy, apps, restoreRow, restore, redeem, close, status);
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
		_sheetsDom('p', '', 'Rapier is free under AGPL-3.0. These one-time lifetime licenses offer alternative terms for organizations that need them and help to support development of Rapier.'),
		_sheetsDom('h3', 'licenses-given', 'Commercial'),
		_sheetsDom('p', 'licenses-offer', '2026 price'),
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
function _sheetsEnsureLettersOverlay() {
	return _sheetsEnsurePopPrompt({
		id: 'letters-plugin-overlay', titleId: 'letters-plugin-title', titleText: '',
		bodyId: 'letters-plugin-body', progressId: 'letters-plugin-progress', errorId: 'letters-plugin-error',
		affirmId: 'letters-plugin-install', affirmLabel: 'download', affirmAction: 'letters-install',
		cancelLabel: 'not now', cancelAction: 'letters-dismiss',
	});
}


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


function _sheetsRenderProSheet() {
	const refs = _rapierUi.refs;
	if (!refs?.proOverlay) return;
	const platform = window.RapierPlatform, web = platform?.environment?.id === 'web';
	const entry = platform?.pro?.entry === true;
	const supported = platform?.pro?.supported !== false;
	const painting = globalThis.RapierProducts?.painting;
	const watercolor = !!(web && Array.isArray(painting) && painting.includes(_rapierUiPro.feature));
	const copy = _rapierUiPro.featureCopy(), status = (!supported && web) ? '' : _rapierUiPro.statusText();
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
		apps.hidden = true;
		if (false) {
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
	if (restoreRow) restoreRow.hidden = !((web || entry) && supported && _rapierUiPro.restoreOpen);
	const codeField = document.getElementById('pro-sheet-input'), receiptField = document.getElementById('pro-sheet-receipt');
	if (codeField) { const words = entry ? 'I have a code' : 'email or license key'; codeField.setAttribute('placeholder', words); codeField.setAttribute('aria-label', words); }
	if (receiptField) receiptField.hidden = entry;
	if (entry) refs.proRestore.textContent = _rapierUiPro.restoreOpen ? 'unlock' : 'I have a code';
	const terms = document.getElementById('pro-sheet-terms'), redeem = document.getElementById('pro-sheet-redeem');
	if (terms) { terms.textContent = _sheetsWindowsProTerms(platform?.environment?.app === 'watercolor' ? 'Watercolor' : 'Rapier'); terms.hidden = !entry; }
	if (redeem) { redeem.hidden = !entry; redeem.disabled = !supported || _rapierUiPro.busy; }
	for (const field of _rapierUiProRestoreFields()) if (field) field.disabled = !supported || _rapierUiPro.busy;
	refs.proStatus.textContent = status;
	refs.proStatus.hidden = !status;
}

globalThis.RapierSheetsShared = Object.freeze({popPrompt: _sheetsEnsurePopPrompt});
_rapierSheetsPart = Object.freeze({
  openPro: _sheetsOpenProSheet,
  renderPro: _sheetsRenderProSheet,
  imagePreview: () => globalThis.RapierSheetsDocument?.imagePreview(),
  editImage: () => globalThis.RapierSheetsDocument?.editImage(),
  openInfo: kind => _rapierOpenInfoSheet(kind),
  showInfo: (title, linesOrList) => _sheetsShowInfo(title, linesOrList),
  ensureCommercial: () => _sheetsEnsureCommercialOverlay(),
  ensureIconColour: () => _sheetsEnsureIconColourOverlay(),
  ensurePluginOverlay: key => globalThis.RapierSheetsPlugins?.overlay(key),
  ensurePluginDelete: () => globalThis.RapierSheetsPlugins?.deleteOverlay(),
  ensureLettersOverlay: () => _sheetsEnsureLettersOverlay(),
  pluginDelete: key => globalThis.RapierSheetsPlugins?.ask(key),
  commentsOpen: event => globalThis.RapierSheetsDocument?.commentsOpen(event),
  commentsKeepDraft: () => globalThis.RapierSheetsDocument?.commentsKeepDraft(),
});
_sheetsRenderProSheet();
})();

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
