async function rapierOpenWelcomeDocument() {
	await _rapierAwaitPaste({ cancelPrecommit: true });
	const opened = await rapierOpenPlatformPayload({
		text: rapierWelcomeMarkdown(),
		name: 'welcome.md',
		transient: true,
	}, { virtualDocumentKind: 'welcome' });
	if (opened === false) return false;

	if (_rapierIsBuiltInWelcomeDocument()) await _rapierMarkWelcomeDocumentSaved(true);
	return true;
}
function _rapierUiSetPickerRoving(kind, target = null) {
	const buttons = _rapierUiPickerButtons(kind);
	const chosen = buttons.includes(target) ? target
		: (buttons.find(button => button.hasAttribute('data-active')) ||
			 buttons.find(button => button.getAttribute('aria-checked') === 'true') || buttons[0]);
	buttons.forEach(button => { button.tabIndex = button === chosen ? 0 : -1; });
	return chosen;
}
function _rapierUiOpenPicker(kind, event, pointerOwned = false) {
	_rapierUi.picker = kind;
	renderPickers();
	if (pointerOwned) {

		_rapierUiSetPickerRoving(kind);
		rapierRepositionFormatToolbar();
		return;
	}
	const target = _rapierUiSetPickerRoving(kind);
	if ((!event || event.detail === 0) && target) target.focus({ preventScroll: true });
	rapierRepositionFormatToolbar();
}
function _rapierUiOpenProSheet(detail = {}) {
	if (globalThis._rapierNeedEditorRest && (typeof _rapierUiPro === 'undefined' || typeof _rapierUi === 'undefined' || !_rapierUi?.refs)) { void globalThis._rapierNeedEditorRest().catch(() => globalThis._rapierEditorRestReady).then(() => _rapierUiOpenProSheet(detail)); return true; }
	const feature = String(detail.feature || '');
	const waterOffer = !!(feature && globalThis.RapierProducts?.painting?.includes(feature) &&
		typeof window.RapierPlatform?.water?.authorize === 'function' && window.RapierPlatform?.water?.available !== true);
	if (!waterOffer && (!_rapierUiPlatformFacts().pro || _rapierUiPro.unlocked)) return false;
	if (feature && !waterOffer) {
		try { if (!_rapierFeatureAllowed(feature) === false) return false; }
		catch (_) { return false; }
	}
	if (_rapierSheetsPart) return _rapierSheetsPart.openPro(detail);
	void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.openPro(detail); });
	return true;
}
function renderConfirm(request) {
	const refs = _rapierUi.refs;
	if (!refs) return;
	refs.confirmTitle.textContent = String(request.title || 'confirm').slice(0, 120);
	refs.confirmTitle.parentElement.hidden = !!request.bare;
	refs.confirmMessage.textContent = String(request.message || '');
	refs.confirmMessage.style.whiteSpace = 'pre-line';
	const note = document.getElementById('confirm-note');
	note.textContent = String(request.note || '');
	note.hidden = !request.note;
	refs.confirmAccept.textContent = String(request.confirmLabel || 'continue').slice(0, 60);
	const secondary = request.secondaryLabel ? String(request.secondaryLabel).slice(0, 60) : '';
	refs.confirmSecondary.hidden = !secondary;
	refs.confirmSecondary.textContent = secondary || 'discard';
	const third = document.getElementById('confirm-third'), thirdLabel = request.thirdLabel ? String(request.thirdLabel).slice(0, 60) : '';
	third.hidden = !thirdLabel;
	third.textContent = thirdLabel || 'third';
	third.onclick = thirdLabel ? () => _rapierUiResolveConfirm('third') : null;

	refs.confirmAccept.dataset.pop = request.destructive && !secondary ? 'destructive' : 'affirm';
	refs.confirmSecondary.dataset.pop = request.destructive ? 'destructive' : 'affirm';
	refs.confirmAccept.parentElement.toggleAttribute('data-pop-plain', !!request.plain && !request.destructive);
	_rapierPopArrange(refs.confirmAccept.parentElement);
}
function _rapierUiOpenConfirm(request) {
	const refs = _rapierUi.refs;
	const requestId = String(request.requestId || '');
	if (!requestId) return;
	if (_rapierUi.confirmId) rapierResolveConfirm(_rapierUi.confirmId, false);
	_rapierUi.confirmReturnSettings = _rapierUiDialogIsOpen(refs.settingsOverlay);
	closeDialog(refs.settingsOverlay);
	_rapierUi.confirmId = requestId;
	renderConfirm(request);
	openDialog(refs.confirmOverlay, { panel: '.settings-panel', onEscape: () => _rapierUiResolveConfirm(false) });
}
let _rapierCommercialBootReady = null;
if (typeof window !== 'undefined' && globalThis.RAPIER_APPS_HOST !== true && globalThis.RapierBenchSession?.active !== true &&
	typeof _rapierPartAvailable === 'function' && _rapierPartAvailable('sheets')) {
	try {
		if (/^https?:$/.test(location.protocol) && /^\/commercial\/?$/.test(String(location.pathname || ''))) {
			document.documentElement.classList.add('rapier-commercial-start');
			_rapierCommercialBootReady = _rapierPartReady('sheets');
			_rapierCommercialBootReady.then(ready => {
				if (!ready) try { document.documentElement.classList.remove('rapier-commercial-start'); } catch (_) {}
			}, () => {
				try { document.documentElement.classList.remove('rapier-commercial-start'); } catch (_) {}
			});
		}
	} catch (_) {}
}
function _rapierUiOpenPrivacy(door) {
	const name = door === 'commercial' ? 'commercial' : 'privacy';
	const clearCommercialStart = () => { try { document.documentElement.classList.remove('rapier-commercial-start'); } catch (_) {} };
	closeDialog(_rapierUi.refs.settingsOverlay);
	if (name === 'commercial' && !document.getElementById('commercial-overlay')) {
		if (globalThis.RAPIER_APPS_HOST === true) { clearCommercialStart(); return; }
		const mountAndOpen = () => {
			if (_rapierSheetsPart?.ensureCommercial() && document.getElementById('commercial-overlay')) _rapierUiOpenPrivacy('commercial');
			else clearCommercialStart();
		};
		if (_rapierSheetsPart) mountAndOpen();
		else {
			const pending = _rapierCommercialBootReady || _rapierPartReady('sheets');
			_rapierCommercialBootReady = null;
			void pending.then(ready => { if (ready) mountAndOpen(); else clearCommercialStart(); }, clearCommercialStart);
		}
		return;
	}
	if (name === 'commercial') clearCommercialStart();
	openDialog(document.getElementById(name + '-overlay'), { panel: '.' + name + '-panel' });
	try { _rapierDoorPathMark(name, true); } catch (_) {}
	_rapierRenderDocumentHead();
}
function _rapierUiOpenLicenses() {
	closeDialog(_rapierUi.refs.settingsOverlay);
	_rapierUiUnfold(_rapierUi.refs.licensesOverlay);
	renderLicenses();
	openDialog(_rapierUi.refs.licensesOverlay, { panel: '.licenses-panel' });
}

async function _rapierUiOpenPlatformPayload(payload) {
	if (!payload || !await _rapierOpenBootWaitSteps(payload)) return false;
	return payload.text == null ? rapierOpenPlatformPayload(payload) : _rapierKeysForNext(() => rapierOpenPlatformPayload(payload));
}
async function _rapierUiOpenWelcome() {
	closeDialog(_rapierUi.refs.settingsOverlay);
	if (_rapierNotesPart?.settingsBorrowing()) {
		_rapierNotesPart.settingsOpen(false);
		if (await _rapierNotesPart.editor() !== true) return;
	}
	if (await rapierOpenWelcomeDocument() === false) return;
	_rapierUiApplyReadOnly();
}
function _rapierUiOpenIconColour() {
	if (!_rapierRequireFeature('icon', { source: 'icon' })) return;
	if (!_rapierUi.refs.iconOverlay) {
		if (!_rapierSheetsPart) { void _rapierPartReady('sheets').then(ready => { if (ready) _rapierUiOpenIconColour(); }); return; }
		_rapierSheetsPart.ensureIconColour();
	}
	const overlay = _rapierUi.refs.iconOverlay, sheet = overlay.querySelector('.info-action-sheet');
	openDialog(overlay, {panel: '.info-action-sheet', noautofocus: true, onEscape: () => closeDialog(overlay)});
	renderSwitch(_rapierUi.refs.iconSwatches, _rapierUiPro.launcherIcon);
	sheet.focus({preventScroll: true});
}
async function _rapierUiOpenInterchange(target, onEscape = null) {
	const refs = _rapierUi.refs;
	const named = typeof target === 'string' ? target : target === refs.shareOverlay ? 'share' : target === refs.exportOverlay ? 'export' : '';
	if (named === 'share' && !_rapierEmbedFeatureAllowed('share')) return false;
	if (named) {
		if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share')) {
			if (!await _rapierPartReady('share', 'Share')) { closeDialog(refs.settingsOverlay); return false; }
		}
		target = _rapierShareEnsureDialog(named);
	}
	const overlay = target;
	if (overlay === refs.exportOverlay) {
		_rapierShareCompatSet(refs.shareImageCompatToggle, false); _rapierQuoteOffer(); _rapierShareLedgerReset();
	}
	_rapierRenderPageReturn();
	closeDialog(refs.exportOverlay);
	closeDialog(refs.shareOverlay);
	openDialog(overlay, { panel: '.settings-panel', onEscape: onEscape || (() => closeDialog(overlay)) });
}
