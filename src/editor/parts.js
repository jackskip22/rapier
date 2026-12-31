// SPDX-License-Identifier: AGPL-3.0-only
const _rapierAgentBar = { running: 0, symbol: null };
var _rapierSheetsPart = null, _rapierLargePhotoPart = null, _rapierJxlCropPart = null, _rapierDrawPart = null, _rapierPastePart = null, _rapierFontsPart = null, _rapierJxlPart = null, _rapierJxlMakerPart = null, _rapierJxlCompletePart = null, _rapierJxlMaxPart = null, _rapierJxlScenePart = null, _rapierJxlGlitchPart = null, _rapierDiffPart = null, _rapierDiagramsPart = null, _rapierConvertPart = null, _rapierMathPart = null, _rapierNotesPart = null, _rapierDocumentPart = null, _rapierComposerPart = null, _rapierPresetPart = null, _rapierComparePart = null, _rapierEmbedPart = null, _rapierNavigatorPart = null, _rapierSignaturePart = null;
async function _rapierOpenPresets() {
	if (!_rapierSettlePendingDocumentChange()) return;
	const capture = _rapierCaptureEngineDialogTarget(), stamp = Object.freeze(_rapierMutationStamp());
	if (await _rapierPartReady('presets') && _rapierMutationStampIsCurrent(stamp)) _rapierPresetPart.open(capture);
}
async function _rapierOpenBlankPage() {
	if (!_rapierSettlePendingDocumentChange()) return;
	const stamp = Object.freeze(_rapierMutationStamp());
	if (await _rapierPartReady('presets') && _rapierMutationStampIsCurrent(stamp)) await _rapierPresetPart.blankPage(stamp);
}
async function _rapierOpenSpacing() {
	if (await _rapierPartReady('document')) return _rapierDocumentPart.spacing();
}
async function _rapierOpenBlockSpacing(wrapper) {
	if (await _rapierPartReady('document')) return _rapierDocumentPart.blockSpacing(wrapper);
}
function _rapierConverterAlone() { return typeof RapierParts !== 'undefined' && !RapierParts.has('notes') && !RapierParts.has('signature'); }
function _rapierPartAvailable(id) { return typeof RapierParts !== 'undefined' && RapierParts.has(id); }
async function _rapierPictureChecks() {
	if (!globalThis.RapierDamagedPicture) await RapierParts.need('archive');
	return globalThis.RapierDamagedPicture;
}
function _rapierClipboardReady() {
	const placed = globalThis.RapierPicturePlace || !_rapierPartAvailable('partshared') ||
		rapier.view.mode !== 'source' && rapier.document.source.length <= 1048576 && !document.querySelector('#editor-blocks img');
	if (!placed) RapierParts.need('partshared').catch(() => {});
	if (_rapierPastePart?.readRange) return !!placed;
	if (_rapierPartAvailable('paste')) RapierParts.need('paste').catch(() => {});
	return false;
}
function _rapierClipboardHeld(selection) {
	return !!(selection?.rangeCount && !selection.isCollapsed && _rangeIntersectsEditor(selection.getRangeAt(0))) || !!document.querySelector('#editor-blocks img[data-rapier-image-selected]');
}
let _rapierCutRetry = false;
for (const name of ['copy', 'cut']) window.addEventListener(name, event => {
	if (_rapierCutRetry || !event.clipboardData || event.defaultPrevented || !_rapierPartAvailable('paste') || _rapierClipboardReady() || _rapierClipboardOutsideDocument(event) ||
		!_rapierClipboardHeld(window.getSelection())) return;
	event.stopImmediatePropagation();
	if (name !== 'cut') return;
	event.preventDefault();
	const held = String(window.getSelection());
	RapierParts.need('paste').then(() => {
		let done = false;
		if (held && String(window.getSelection()) === held) { _rapierCutRetry = true; try { done = document.execCommand('cut'); } finally { _rapierCutRetry = false; } }
		if (done) return;
		showToast('Cut is ready. Press it again.', 'info');
	}, () => showToast('Cut could not load. Try again.', 'error'));
}, true);
setTimeout(() => { if (_rapierPartAvailable('paste') && !document.documentElement.classList.contains('rapier-draw-start')) { if (globalThis._rapierEditorRestReady) void globalThis._rapierEditorRestReady.then(() => setTimeout(_rapierClipboardReady, 1500), () => {}); else _rapierClipboardReady(); } }, 0);
document.addEventListener('selectionchange', () => {
	if (_rapierPartAvailable('paste') && !(_rapierPastePart?.readRange && globalThis.RapierPicturePlace) && (rapier.view.mode === 'source' || _rapierClipboardHeld(window.getSelection()))) _rapierClipboardReady();
});
function _rapierDrawOffered() { return !!_rapierDrawPart || _rapierPartAvailable('drawing'); }
function _rapierPartWait(id, said = '') {
	const pin = RapierParts.pin(id);
	const booting = typeof document === 'object' && !!document.documentElement?.classList?.contains('rapier-script') &&
		!document.body?.classList?.contains('rapier-first-ready');
	const noun = said || pin?.label || id, popup = booting ? null : _rapierProgressOpen({still: !said, label: (said ? 'Downloading ' : 'Loading ') + noun, after: 500});
	const follow = ({detail: {id: part, status, progress, play}}) => {
		if (part !== id || !popup) return;
		if (play) popup.now();
		if (play?.phase === 'waiting') popup.set(null, 'Waiting for Google Play to send ' + noun);
		else if (play?.phase === 'confirming') popup.set(null, 'Google Play asks you to confirm the ' + noun + ' download');
		else if (play?.phase === 'installing') popup.set(null, 'Installing ' + noun);
		else if (status === 'downloading') popup.set(progress > 0 ? progress : null, 'Downloading ' + noun, play?.total > 0 ? [play.downloaded, play.total, 'bytes'] : progress > 0 && pin?.bytes ? [progress * pin.bytes, pin.bytes, 'bytes'] : null);
		else if (status === 'installing') popup.set(null, said ? 'Downloading ' + noun : 'Starting ' + noun);
	};
	addEventListener('rapier:part', follow);
	const load = async () => {
		await RapierParts.check(id).catch(() => {});
		return id === 'convert' && _rapierPartAvailable('paste')
			? Promise.all([RapierParts.need(id), RapierParts.need('paste')]).then(([value]) => value)
			: RapierParts.need(id);
	};
	const needed = load();
	return needed.finally(() => { removeEventListener('rapier:part', follow); popup?.end(); });
}
async function _rapierTakeNewRelease() {
	const registration = await navigator.serviceWorker.getRegistration().catch(() => null);
	const changed = new Promise(done => navigator.serviceWorker.addEventListener('controllerchange', done, {once: true}));
	await registration?.update().catch(() => {});
	if (registration?.installing || registration?.waiting) await Promise.race([changed, new Promise(done => setTimeout(done, 30000))]);
}
async function _rapierPartRetry(id, error, said = '') {
	const noun = said || (id === 'drawing' ? 'Draw' : RapierParts.pin(id)?.label || id);
	if (globalThis._rapierNeedEditorRest) await globalThis._rapierNeedEditorRest().catch(() => {});
	if ((typeof _rapierUi === 'undefined' || !_rapierUi?.refs) && typeof _rapierBootFactsPublished !== 'undefined') await _rapierBootFactsPublished.catch(() => {});
	if (error?.cause?.code === 'part_not_carried') { void _rapierFullEditorOnly(noun); return false; }
	if (error?.code === 'part_unavailable' && !error.started) {
		const line = (/^Google Play /.test(String(error?.message)) ? error.message : 'Couldn’t download ' + noun + '.').replace(/;+/g, '.');
		if (await rapierConfirm({title: 'Couldn’t download ' + noun, message: line, confirmLabel: 'Try again', plain: true, bare: true}) === true) {
			if (error.cause?.gone && navigator.serviceWorker?.controller) { await _rapierTakeNewRelease(); location.reload(); return false; }
			return _rapierPartReady(id, said);
		}
		return false;
	}
	showToast(_rapierErrorWords(error, 'Couldn’t load that part of Rapier.'), 'error');
	return false;
}
async function _rapierPartReady(id, said = '') {
	try {
		await _rapierPartWait(id, said); return true;
	}
	catch (error) {
		return _rapierPartRetry(id, error, said);
	}
}
setTimeout(() => { if (globalThis.RapierPlatform?.host?.keepSigningLinks) void _rapierPartReady('signature'); }, 20000);
async function _rapierFullEditorOnly(feature) {
	const answer = await rapierConfirm({title: feature, plain: true, confirmLabel: 'Open rapier.website',
		message: 'This file has no ' + feature + '. Open it at rapier.website.'});
	if (answer === true) _rapierOpenExternalLink('https://rapier.website/', '', true);
}
function _rapierSealedMark() {
	if (typeof RapierParts === 'undefined' || !RapierParts.sealed()) return;
	const root = document.documentElement;
	root.dataset.rapierSealed = '';
	const name = () => { root.dataset.rapierCarries = [...document.querySelectorAll('script[id^="rapier-part-"], script[id^="rapier-plugin-"]')].map(element => element.id.replace(/^rapier-(?:part|plugin)-/, '')).join(' '); };
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', name, {once: true}); else name();
}
_rapierSealedMark();
function _rapierOpenDrawPart() {
	if (_rapierDrawOffered()) void _rapierPartReady('drawing').then(ready => { if (ready) _rapierDrawPart.open(); });
}
function _rapierPartRowPaint(id, name, prefix) {
	const row = document.getElementById(prefix + '-plugin-row'), action = document.getElementById(prefix + '-plugin-action'), installed = document.getElementById(prefix + '-plugin-installed');
	if (!row || !action || !installed) return;
	row.hidden = !_rapierPartAvailable(id);
	if (row.hidden) return;
	const state = RapierParts.status(id), status = state?.status, held = ['ready', 'carried', 'stored'].includes(status);
	action.hidden = held; installed.hidden = !held;
	action.disabled = status === 'downloading' || status === 'installing';
	action.textContent = status === 'downloading' ? 'DOWNLOADING ' + name + '…' : status === 'installing' ? 'INSTALLING ' + name + '…'
		: status === 'error' ? 'INSTALL ' + name + ' (RETRY)' : 'INSTALL ' + name;
}
async function _rapierPartRowTap(id, paint) {
	await _rapierPartReady(id);
	paint();
}
function _rapierDrawingRowPaint() { _rapierPartRowPaint('drawing', 'DRAWING', 'drawing'); }
function _rapierNotesPartRowPaint() { _rapierPartRowPaint('notes', 'NOTES', 'notes'); }
for (const [id, paint, act] of [['drawing', _rapierDrawingRowPaint, 'drawing-install'], ['notes', _rapierNotesPartRowPaint, 'notes-part-install']]) {
	if (!_rapierPartAvailable(id)) continue;
	addEventListener('rapier:part', event => { if (event.detail?.id === id) paint(); });
	document.addEventListener('click', event => { if (event.target.closest?.('[data-action="' + act + '"]')) void _rapierPartRowTap(id, paint); });
	_rapierBootFactsPublished.then(() => RapierParts.check(id)).then(paint, () => {});
}
const RAPIER_GALLERY_ROWS = Object.freeze([
	{id: 'borders', name: 'PAGE BORDERS', noun: 'Page borders', stores: ['templates']},
	{id: 'elements', name: 'ELEMENTS', noun: 'Elements', stores: ['elements-ac', 'elements-dn', 'elements-oz']},
	{id: 'letters', name: 'LETTER SETS', noun: 'Letter sets', stores: ['lettersets']},
]);
const _rapierGalleryRows = new Map(RAPIER_GALLERY_ROWS.map(row => [row.id, {held: false, live: null}]));
async function _rapierGalleryHeld(row) {
	if (!['ready', 'carried', 'stored'].includes(RapierParts.status('presets')?.status)) return false;
	try {
		const mark = await RapierBundleIO.store('gallery').get(row.id);
		if (!mark || mark.sri !== RapierParts.pin('presets')?.sri) return false;
		if (typeof window.RapierPlatform?.resources?.ensure === 'function') return true;
		const sets = Array.isArray(mark.sets) ? mark.sets : [];
		if (sets.length !== row.stores.length) return false;
		for (const set of sets) {
			if (!await RapierBundleIO.store(set.slot).has(set.version)) return false;
		}
		return true;
	} catch (_) { return false; }
}
function _rapierGalleryRowsPaint() {
	for (const row of RAPIER_GALLERY_ROWS) {
		const node = document.getElementById(row.id + '-plugin-row'), action = document.getElementById(row.id + '-plugin-action'), installed = document.getElementById(row.id + '-plugin-installed');
		if (!node || !action || !installed) continue;
		node.hidden = !_rapierPartAvailable('presets');
		if (node.hidden) continue;
		const state = _rapierGalleryRows.get(row.id), status = state.live || (state.held ? 'ready' : 'absent');
		const held = status === 'ready';
		action.hidden = held; installed.hidden = !held;
		action.disabled = status === 'downloading';
		action.textContent = status === 'downloading' ? 'DOWNLOADING ' + row.name + '…'
			: status === 'error' ? 'INSTALL ' + row.name + ' (RETRY)' : 'INSTALL ' + row.name;
	}
}
async function _rapierGalleryRowsCheck() {
	if (!_rapierPartAvailable('presets')) return;
	for (const row of RAPIER_GALLERY_ROWS) _rapierGalleryRows.get(row.id).held = await _rapierGalleryHeld(row);
	_rapierGalleryRowsPaint();
}
async function _rapierGalleryInstall(id) {
	if (!await _rapierPartReady('presets', RAPIER_GALLERY_ROWS.find(row => row.id === id)?.noun)) return;
	try { await _rapierComposerPart.gallery.install(id); }
	catch (error) { if (!error?.canceled && error?.code !== 'rapier_update_required') showToast(_rapierErrorWords(error, 'Couldn’t download.'), 'error'); }
	await _rapierGalleryRowsCheck();
}
function _rapierGalleryRowsBuild() {
	const model = document.getElementById('notes-plugin-row');
	if (!model || document.getElementById('borders-plugin-row')) return;
	let after = model;
	for (const row of RAPIER_GALLERY_ROWS) {
		const node = model.cloneNode(true), action = node.querySelector('#notes-plugin-action'), installed = node.querySelector('#notes-plugin-installed');
		node.id = row.id + '-plugin-row'; action.id = row.id + '-plugin-action'; installed.id = row.id + '-plugin-installed';
		action.dataset.action = 'gallery-install'; action.dataset.gallery = row.id; installed.dataset.plugin = row.id; installed.querySelector('span').textContent = row.name + ' INSTALLED';
		action.textContent = 'INSTALL ' + row.name; node.hidden = true;
		after.after(node); after = node;
	}
	addEventListener('rapier:gallery', event => {
		const {id, status} = event.detail || {}, state = _rapierGalleryRows.get(id);
		if (!state) return;
		state.live = status === 'downloading' || status === 'error' ? status : null;
		if (status === 'ready') state.held = true; else if (status === 'absent') state.held = false;
		_rapierGalleryRowsPaint();
	});
	addEventListener('rapier:part', event => { if (event.detail?.id === 'presets') _rapierGalleryRowsPaint(); });
	document.addEventListener('click', event => { const control = event.target.closest?.('[data-action="gallery-install"]'); if (control) void _rapierGalleryInstall(control.dataset.gallery); });
	_rapierBootFactsPublished.then(() => RapierParts.check('presets')).then(_rapierGalleryRowsCheck, () => {});
}
if (_rapierPartAvailable('presets')) _rapierGalleryRowsBuild();
function _rapierJxlCompleteRowPaint() { _rapierPartRowPaint('jxlcomplete', 'JPEG XL COMPLETE', 'jxl-complete'); }
if (_rapierPartAvailable('jxlcomplete')) {
	const model = document.getElementById('notes-plugin-row');
	if (model && !document.getElementById('jxl-complete-plugin-row')) {
		const node = model.cloneNode(true), action = node.querySelector('#notes-plugin-action'), installed = node.querySelector('#notes-plugin-installed');
		node.id = 'jxl-complete-plugin-row'; action.id = 'jxl-complete-plugin-action'; installed.id = 'jxl-complete-plugin-installed';
		action.dataset.action = 'jxl-complete-install'; installed.dataset.plugin = 'jxl-complete'; installed.querySelector('span').textContent = 'JPEG XL COMPLETE INSTALLED';
		action.textContent = 'INSTALL JPEG XL COMPLETE'; node.hidden = true;
		(document.getElementById('letters-plugin-row') || model).after(node);
	}
	addEventListener('rapier:part', event => { if (event.detail?.id === 'jxlcomplete') _rapierJxlCompleteRowPaint(); });
	document.addEventListener('click', event => { if (event.target.closest?.('[data-action="jxl-complete-install"]')) void _rapierPartRowTap('jxlcomplete', _rapierJxlCompleteRowPaint); });
	_rapierBootFactsPublished.then(() => RapierParts.check('jxlcomplete')).then(_rapierJxlCompleteRowPaint, () => {});
}
let _rapierPalettePending = null;
function _rapierClosePalettePending() {
	const pending = _rapierPalettePending;
	if (!pending) return;
	_rapierPalettePending = null;
	pending.unbind();
}
function _rapierOpenPalettePart(initialQuery = '', plus = false) {
	if (_rapierNavigatorPart) return _rapierNavigatorPart.openPalette(initialQuery, null, plus);
	if (!_rapierPartAvailable('navigator')) return false;
	if (_rapierMutationBarrierActive() || rapier.composition.block || rapier.composition.source) {
		srAnnounce('Finish the current document edit before opening commands.');
		return false;
	}
	if (document.querySelector?.('.settings-overlay.open, .link-dialog__overlay, #rapier-check-dialog')) return false;
	if (_rapierPalettePending) {
		if (initialQuery) _rapierPalettePending.query = String(initialQuery);
		return _rapierPalettePending.promise;
	}
	const pending = {
		query: String(initialQuery || ''),
		canceled: false,
		capture: _rapierCaptureCommandPaletteTarget(),
		handledKey: false,
		promise: null,
		unbind() {},
	};
	const onKeyDown = event => {
		if (_rapierPalettePending !== pending || event.isComposing || event.keyCode === 229) return;
		const chord = typeof _rapierChordOf === 'function' ? _rapierChordOf(event) : '';
		if ((event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) || chord === 'Mod+K' || chord === 'Mod+Shift+P') {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.canceled = true;
			_rapierClosePalettePending();
			_rapierRestoreCommandPaletteTarget(pending.capture);
			return;
		}
		if (event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.query = Array.from(pending.query).slice(0, -1).join('');
			pending.handledKey = true;
			queueMicrotask(() => { pending.handledKey = false; });
			return;
		}
		if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.getModifierState?.('AltGraph') &&
				typeof event.key === 'string' && Array.from(event.key).length === 1 && event.key.codePointAt(0) >= 32) {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.query += event.key;
			pending.handledKey = true;
			queueMicrotask(() => { pending.handledKey = false; });
		}
	};
	const onBeforeInput = event => {
		if (_rapierPalettePending !== pending || pending.handledKey) return;
		const type = String(event.inputType || '');
		if (type === 'insertText' && typeof event.data === 'string') {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.query += event.data;
		} else if (type === 'deleteContentBackward') {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.query = Array.from(pending.query).slice(0, -1).join('');
		}
	};
	const onPaste = event => {
		if (_rapierPalettePending !== pending) return;
		const pasted = event.clipboardData?.getData('text/plain');
		if (typeof pasted === 'string' && pasted) {
			event.preventDefault();
			event.stopImmediatePropagation?.();
			event.stopPropagation?.();
			pending.query += pasted.replace(/[\r\n]+/g, ' ');
		}
	};
	window.addEventListener('keydown', onKeyDown, true);
	window.addEventListener('beforeinput', onBeforeInput, true);
	window.addEventListener('paste', onPaste, true);
	pending.unbind = () => {
		window.removeEventListener('keydown', onKeyDown, true);
		window.removeEventListener('beforeinput', onBeforeInput, true);
		window.removeEventListener('paste', onPaste, true);
	};
	_rapierPalettePending = pending;
	pending.promise = _rapierPartReady('navigator', 'Commands').then(ready => {
		const active = _rapierPalettePending === pending && !pending.canceled;
		_rapierClosePalettePending();
		if (!ready || !active || !_rapierNavigatorPart) {
			if (active) _rapierRestoreCommandPaletteTarget(pending.capture);
			return false;
		}
		return _rapierNavigatorPart.openPalette(pending.query, pending.capture, plus);
	});
	return pending.promise;
}
function _rapierOpenNavigatorPart(kind, inheritedTravelTicket = null) {
	if (_rapierNavigatorPart) return _rapierNavigatorPart.openNavigator(kind, inheritedTravelTicket);
	if (!_rapierPartAvailable('navigator')) return false;
	const capturedFocus = document.activeElement && document.activeElement.isConnected ? document.activeElement : null;
	const ticket = _rapierTravelTicketCurrent(inheritedTravelTicket)
		? inheritedTravelTicket : _rapierTravelBegin(kind === 'outline' ? 'document outline' : 'go to line');
	return _rapierPartReady('navigator', 'Navigation').then(ready => ready && _rapierNavigatorPart ? _rapierNavigatorPart.openNavigator(kind, ticket, capturedFocus) : false);
}
let _rapierFindPending = null;
function _rapierCloseFindPending() {
	const pending = _rapierFindPending;
	if (!pending) return;
	_rapierFindPending = null;
	pending.unbind();
}
function _rapierOpenFindPart(mode = 'find', initialStep = 0) {
	if (!_rapierEmbedFeatureAllowed('find')) return;
	if (globalThis.RapierFindPart) {
		if (mode === 'replace') globalThis.RapierFindPart.openReplace();
		else globalThis.RapierFindPart.setOpen(true);
		if (initialStep && rapier.find.ranges.length) globalThis.RapierFindPart.step(initialStep);
		return;
	}
	if (!_rapierPartAvailable('find')) return;
	if (_rapierFindPending) {
		if (mode === 'replace') {
			if (_rapierFindPending.mode === 'replace') _rapierFindPending.focusReplace = true;
			_rapierFindPending.mode = 'replace';
		}
		if (initialStep) _rapierFindPending.steps.push(initialStep);
		return;
	}
	if (typeof _rapierSettleInput === 'function') _rapierSettleInput();
	const pending = {
		mode: mode === 'replace' ? 'replace' : 'find',
		focusReplace: false,
		canceled: false,
		text: '',
		replaceText: '',
		steps: initialStep ? [initialStep] : [],
		handledKey: false,
		unbind() {},
	};
	const targetKey = () => pending.focusReplace ? 'replaceText' : 'text';
	const onKeyDown = event => {
		if (_rapierFindPending !== pending || event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending.canceled = true;
			_rapierCloseFindPending();
			return;
		}
		if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey && pending.mode === 'replace') {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending.focusReplace = !event.shiftKey;
			return;
		}
		const chord = typeof _rapierChordOf === 'function' ? _rapierChordOf(event) : '';
		if ((chord === 'Enter' || chord === 'Shift+Enter') && !pending.focusReplace) {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending.steps.push(event.shiftKey ? -1 : 1);
			return;
		}
		if (event.key === 'Delete' || event.key === 'Tab' || event.key === 'Enter' || event.key === 'Backspace' && (event.ctrlKey || event.metaKey || event.altKey)) {
			event.preventDefault();
			event.stopImmediatePropagation();
			return;
		}
		if (event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey) {
			event.preventDefault();
			event.stopImmediatePropagation();
			const key = targetKey();
			pending[key] = Array.from(pending[key]).slice(0, -1).join('');
			pending.handledKey = true;
			queueMicrotask(() => { pending.handledKey = false; });
			return;
		}
		if (!event.ctrlKey && !event.metaKey && !event.altKey && !event.getModifierState?.('AltGraph') &&
				typeof event.key === 'string' && Array.from(event.key).length === 1 && event.key.codePointAt(0) >= 32) {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending[targetKey()] += event.key;
			pending.handledKey = true;
			queueMicrotask(() => { pending.handledKey = false; });
		}
	};
	const onBeforeInput = event => {
		if (_rapierFindPending !== pending || pending.handledKey) return;
		const type = String(event.inputType || ''), key = targetKey();
		if (type === 'insertText' && typeof event.data === 'string') {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending[key] += event.data;
		} else {
			event.preventDefault();
			event.stopImmediatePropagation();
			if (type === 'deleteContentBackward') pending[key] = Array.from(pending[key]).slice(0, -1).join('');
		}
	};
	const onPaste = event => {
		if (_rapierFindPending !== pending) return;
		const pasted = event.clipboardData?.getData('text/plain');
		if (typeof pasted === 'string' && pasted) {
			event.preventDefault();
			event.stopImmediatePropagation();
			pending[targetKey()] += pasted.replace(/[\r\n]+/g, ' ');
		}
	};
	window.addEventListener('keydown', onKeyDown, true);
	window.addEventListener('beforeinput', onBeforeInput, true);
	window.addEventListener('paste', onPaste, true);
	pending.unbind = () => {
		window.removeEventListener('keydown', onKeyDown, true);
		window.removeEventListener('beforeinput', onBeforeInput, true);
		window.removeEventListener('paste', onPaste, true);
	};
	_rapierFindPending = pending;
	void _rapierPartReady('find').then(async ready => {
		const active = _rapierFindPending === pending && !pending.canceled;
		_rapierCloseFindPending();
		if (!ready || !active || !globalThis.RapierFindPart) return;
		if (pending.mode === 'replace') {
			globalThis.RapierFindPart.openReplace();
			if (pending.focusReplace) _rapierUi.refs.replaceInput?.focus();
		} else {
			globalThis.RapierFindPart.setOpen(true);
		}
		if (pending.replaceText) {
			const replaceInput = document.getElementById('replace-input');
			if (replaceInput) {
				replaceInput.value = pending.replaceText;
				try { replaceInput.setSelectionRange(replaceInput.value.length, replaceInput.value.length); } catch (_) {}
			}
		}
		if (pending.text) {
			const input = document.getElementById('find-input');
			if (input) {
				input.value = pending.text;
				try { input.setSelectionRange(input.value.length, input.value.length); } catch (_) {}
				const ran = await globalThis.RapierFindPart.run();
				if (ran !== false && rapier.find.ranges.length) {
					for (const dir of pending.steps) globalThis.RapierFindPart.step(dir);
				}
			}
		}
	});
}
function _rapierToggleFindPart() {
	if (globalThis.RapierFindPart) { globalThis.RapierFindPart.setOpen(!rapier.find.open); return; }
	if (_rapierFindPending) { _rapierFindPending.canceled = true; _rapierCloseFindPending(); return; }
	_rapierOpenFindPart('find');
}
function _rapierRestoreFindPart(record) {
	const query = String(record && record.query || '');
	if (!query) return false;
	if (globalThis.RapierFindPart) return globalThis.RapierFindPart.restore(record);
	if (!_rapierPartAvailable('find')) return false;
	const stamp = Object.freeze(_rapierMutationStamp());
	void RapierParts.need('find').then(() => {
		if (_rapierMutationStampIsCurrent(stamp)) globalThis.RapierFindPart?.restore(record);
	}, () => {});
	return true;
}
addEventListener('pointerdown', event => {
	const control = event.target instanceof Element ? event.target.closest('[data-action="find"]') : null;
	if (control && _rapierPartAvailable('find') && !RapierParts.ready('find')) RapierParts.need('find').catch(() => {});
}, true);
async function _rapierOpenFontLibrary() { if (await _rapierPartReady('fonts')) await _rapierFontsPart.open(); }
if (_rapierPartAvailable('fonts')) {
	const model = document.getElementById('notes-plugin-row');
	if (model && !document.getElementById('font-library-plugin-row')) {
		const node = model.cloneNode(true), action = node.querySelector('#notes-plugin-action');
		node.querySelector('#notes-plugin-installed').remove();
		node.id = 'font-library-plugin-row'; action.id = 'font-library-plugin-action'; action.dataset.action = 'font-library';
		action.textContent = 'FONT LIBRARY'; node.hidden = false;
		(document.getElementById('letters-plugin-row') || model).after(node);
	}
	document.addEventListener('click', event => { if (event.target.closest?.('[data-action="font-library"]')) void _rapierOpenFontLibrary(); });
}
document.addEventListener('click', event => {
	if (!event.target.closest?.('[data-action="document-history"]')) return;
	_rapierUiSetSettingsOpen(false);
	void _rapierPartReady('notes').then(ready => { if (ready) void _rapierNotesPart.documentHistory(); });
});
if (_rapierPartAvailable('drawing')) _rapierBootFactsPublished.then(() => setTimeout(() => {
	const link = navigator.connection;
	if (link?.saveData || /^(?:slow-)?2g$/.test(link?.effectiveType || '') || navigator.onLine === false || !_rapierIsBuiltInWelcomeDocument()) return;
	RapierParts.warm('drawing');
}, 1500), () => {});
addEventListener('pointerdown', event => {
	const control = event.target instanceof Element ? event.target.closest('[data-command="insert.draw"], [data-notes-add="drawing"], [data-action="open-draw"], .rapier-image-tools__draw, [data-action="notes-open"], [data-action="open-jxl"], [data-action="open-sign"]') : null;
	const id = !control ? null : control.matches('[data-action="notes-open"]') ? 'notes' : control.matches('[data-action="open-jxl"]') ? 'jxl' : control.matches('[data-action="open-sign"]') ? 'signature' : 'drawing';
	if (id && _rapierPartAvailable(id) && !RapierParts.ready(id)) RapierParts.need(id).catch(() => {});
}, true);

function _rapierComposerAct(name) { void _rapierPartReady('presets', name === 'borders' ? 'Page borders' : 'Elements').then(ready => { if (ready) _rapierComposerPart[name](); }); }
function _rapierComposerOffered() { return !!_rapierComposerPart || _rapierPartAvailable('presets'); }
function _rapierElementImage(image) {
	const url = (image && _rapierDrawImageDataUrl(image)) || '';
	return RapierImageAssets.svgDataPrefix(url).includes('id="rapier-element"');
}
function _rapierSyncStartersButton() {
	const host = document.getElementById('editor-blocks');
	if (!host) return;
	let box = host.querySelector(':scope > .rapier-empty-starters');
	const empty = _rapierPartAvailable('presets') && !document.body.classList.contains('rapier-notes-mode') && rapier.document.docKind === 'markdown' && rapier.view.mode !== 'source' && !rapier.access.readOnly &&
		typeof globalThis.RAPIER_PAIRED_DOCUMENT !== 'string' && !_rapierEmbed.active && rapier.document.source.length === 0;
	if (!empty) { box?.remove(); return; }
	if (!box) {
		box = document.createElement('div'); box.className = 'rapier-empty-starters'; box.contentEditable = 'false';
		for (const [action, text] of [['page-mode', 'Page mode'], ['starters', 'Gallery']]) {
			const button = document.createElement('button'); button.type = 'button'; button.className = 'settings-action-btn rapier-empty-starters__btn'; button.textContent = text;
			button.dataset.action = action;
			box.append(button);
		}
	}
	const line = host.querySelector(':scope > .block-wrapper');
	if (line ? line.nextElementSibling !== box : box.parentNode !== host) (line ? line.after(box) : host.append(box));
}
function _rapierComposerCommands() {
	return !_rapierComposerOffered() ? [] : [
		{ id: 'insert.elements', label: 'Elements', group: 'insert', icon: 'ornament', glyph: '❦',
			keywords: ['ornament', 'border', 'frame', 'divider', 'flourish', 'corner', 'fleuron', 'decoration', 'svg'], mutates: true, run: () => _rapierComposerAct('elements') },
	];
}
function _rapierViewsUp() {
	return [_rapierSignaturePart, _rapierJxlPart, _rapierDiffPart, _rapierMathPart].filter(part => part?.state?.open);
}
function _rapierViewAside(view, door, on) {
	if (on) view.within = view.root.contains(document.activeElement) ? document.activeElement : null;
	view.aside = view.root.hidden = on;
	_rapierHoldBehind(view.inert, !on);
	if (view.notices) (on ? view.notices.home : view.root).append(view.notices.root);
	_rapierDoorPathMark(door, !on); _rapierBackHold(); _rapierRenderModeSelector(); _rapierRenderDocumentHead(); renderRestore();
	if (!on) (view.within || view.root.querySelector('button')).focus({preventScroll: true});
}
async function _rapierOpenArrived(payload, opts) {
	while (_rapierViewsUp().length && document.querySelector('dialog[open], .rapier-jxl-crop, #confirm-overlay.open')) await new Promise(done => setTimeout(done, 100));
	const signing = payload?.blob && _rapierImportKind(payload.name, payload.blob.type) === 'pdf' && _rapierSignatureShouldTakePdf(payload.name);
	const views = _rapierViewsUp().filter(part => part !== _rapierSignaturePart || !signing);
	for (const part of views) part.aside(true);
	const epoch = rapier.identity.userLoadEpoch;
	let opened = false;
	try { return opened = await rapierOpenPlatformPayload(payload, opts); }
	finally { if (opened === false && rapier.identity.userLoadEpoch <= epoch + 1) for (const part of views) part.aside(false); }
}
function _rapierOpenJxlPart() { if (_rapierPartAvailable('jxl')) void _rapierPartReady('jxl').then(ready => { if (ready) _rapierJxlPart.open(); }); }
function _rapierJxlShareId(id) { return /^jxl-[^:]+:/.test(String(id || '')); }
const _rapierJxlHanded = new Map(), _rapierJxlRefused = new Set();
let _rapierJxlShares = Promise.resolve(true);
globalThis.rapierJxlReceiveShares = function rapierJxlReceiveShares() {
	return _rapierJxlShares = _rapierJxlShares.catch(() => {}).then(async () => {
		const host = globalThis.RapierPlatform?.host;
		if (!host?.shareInbox || !host.readShared) return false;
		let items;
		try {
			const inbox = await host.shareInbox('list', {});
			items = (Array.isArray(inbox?.items) ? inbox.items : []).filter(entry => _rapierJxlShareId(entry?.id) && !_rapierJxlRefused.has(entry.id + '|' + entry.digest));
		} catch (error) { showToast('Couldn’t open the shared pictures. Share them again.', 'error', null, error); return false; }
		if (!items.length) return true;
		if (!_rapierPartAvailable('jxl') || !await _rapierPartReady('jxl')) return false;
		const view = _rapierJxlPart;
		view.open();
		if (!view.state.open) return false;
		const key = entry => entry.id + '|' + entry.digest, unread = [], fresh = [];
		for (const entry of items) {
			const held = _rapierJxlHanded.get(key(entry));
			if (held && view.has(held)) continue;
			try { fresh.push([entry, new File([await host.readShared(entry)], String(entry.name || 'picture'), {type: String(entry.mime || '')})]); }
			catch (error) { unread.push(String(entry.name || 'picture')); _rapierJxlRefused.add(key(entry)); console.warn('[rapier] shared picture', error); }
		}
		if (view.state.open && fresh.length) view.add(fresh.map(([, file]) => file));
		for (const [entry, file] of fresh) if (view.has(file)) _rapierJxlHanded.set(key(entry), file);
		let kept = true;
		for (const entry of items) {
			const held = _rapierJxlHanded.get(key(entry));
			if (!held || !view.has(held)) { if (!_rapierJxlRefused.has(key(entry))) kept = false; continue; }
			try {
				const ack = await host.shareInbox('ack', {id: entry.id, digest: entry.digest});
				if (ack?.acknowledged !== true) throw new Error('The shared picture was not acknowledged.');
				_rapierJxlHanded.delete(key(entry));
			} catch (error) { kept = false; console.warn('[rapier] shared picture receipt', error); }
		}
		if (unread.length) showToast('Couldn’t read ' + unread.join(', ') + '. Share ' + (unread.length > 1 ? 'them' : 'it') + ' again.', 'error');
		return kept && !unread.length;
	});
};
function _rapierPartCommands() {
	return [
	{ id: 'insert.draw', label: 'Draw', group: 'insert', icon: 'pen-tool', glyph: '✎',
		keywords: ['sketch', 'shape', 'svg', 'picture', 'pen', 'finger', 'circle', 'triangle', 'arrow'], mutates: true, run: () => { _rapierOpenDrawPart(); } },
	{ id: 'insert.starters', label: 'Gallery', group: 'insert', icon: 'book-open', glyph: '▤',
		keywords: ['starter', 'template', 'border', 'title page', 'frame', 'art', 'classical', 'page'], run: () => _rapierOpenPresets() },
	];
}
function _rapierCommandSet(list) {
	return Object.freeze(list.flatMap(command => command.id === 'insert.starters' ? [command, ..._rapierComposerCommands()] : [command]).filter(command => command.id !== 'insert.draw' || _rapierDrawOffered())
		.map(command => Object.freeze({ ...command, keywords: Object.freeze(command.keywords.slice()) })));
}
document.addEventListener('click', event => {
	if (event.target.closest?.('[data-action="page-mode"]')) return void _rapierOpenBlankPage();
	if (!event.target.closest?.('[data-action="starters"]')) return;
	void _rapierOpenPresets();
});

function _rapierTemplatePage() { return globalThis.RapierMarkdownSpec.isTemplatePage(String(rapier.document.frontmatter || '')); }
function _rapierWordPage() { const layout = RapierPreferences.read('layout'); return layout === 'docx' || layout === 'rapier' && _rapierTemplatePage(); }
function _rapierKeepPageBorder() {
	if (!_rapierTemplatePage() || rapier.view.mode === 'source' || rapier.document.docKind !== 'markdown') return;
	const host = _editorHostEl(), selection = window.getSelection();
	if (!host || !selection?.rangeCount) return;
	const blocks = rapier.document.blocks, block = blocks.find(row => _rapierPageBorderBlock(row)), border = block && _rapierBlockWrapperById(block.id, host);
	if (!border) return;
	const range = selection.getRangeAt(0), focus = document.activeElement;
	if (!(focus === host || host.contains(focus)) || !_nodeInside(host, range.startContainer) && range.startContainer !== host && !range.intersectsNode(border)) return;
	const after = document.createRange(); after.setStartAfter(border); after.collapse(true);
	const reaches = (node, offset) => after.comparePoint(node, offset) < 0;
	if (!reaches(range.startContainer, range.startOffset)) return;
	if (range.collapsed || reaches(range.endContainer, range.endOffset)) {
		if (!range.collapsed && range.startContainer === host && range.endContainer === host && range.endOffset - range.startOffset === 1 &&
			host.childNodes[range.startOffset] === border) return;
		_rapierPageBorderWords(block);
		return;
	}
	const following = blocks[blocks.indexOf(block) + 1], next = following && _rapierBlockWrapperById(following.id, host), live = next && _liveBlockEl(next);
	const trimmed = range.cloneRange();
	if (live) trimmed.setStart(..._rapierBlockStartPoint(live)); else trimmed.setStartAfter(border);
	selection.removeAllRanges(); selection.addRange(trimmed);
}
(() => {
	const keep = () => { try { _rapierKeepPageBorder(); } catch (_) {} };
	for (const type of ['keydown', 'beforeinput', 'paste', 'cut', 'drop', 'compositionstart']) window.addEventListener(type, keep, true);
	document.addEventListener('selectionchange', keep);
})();

function _rapierSyncDocumentMode() {
	if (_rapierDocumentPart) _rapierDocumentPart.sync();
	else if (_rapierWordPage() && !(RapierParts.sealed?.() && !document.getElementById('rapier-part-document'))) void _rapierPartReady('document').then(ready => { if (ready) _rapierDocumentPart.sync(); });
}

const _RAPIER_WEBMCP_TOOLS = /* RAPIER_WEBMCP_TOOLS */ null, _rapierWebMcpStubs = new Map();
let _rapierWebMcpStubOwner = null, _rapierWebMcpStubExposure = '', _rapierWebMcpStubTask = Promise.resolve(), _rapierWebMcpStubsClaimed = false;
const _rapierWebMcpStubBlocked = () => globalThis.RapierPlatform?.host?.lockedNotes === true ||
	(typeof _rapierBootstrapRuntime !== 'undefined' && (_rapierBootstrapRuntime.failed || !_rapierBootstrapRuntime.complete)) ||
	(typeof _rapierEmbed !== 'undefined' && ((_rapierEmbed.active && !_rapierEmbed.capabilities?.includes('agent')) ||
		(_rapierEmbed.framed && !_rapierEmbed.local && !(_rapierEmbed.active && _rapierEmbed.connected && _rapierEmbed.loaded))));
function _rapierRetireWebMcpStub(name, claim) {
	if (claim) _rapierWebMcpStubsClaimed = true;
	if (name) { const c = _rapierWebMcpStubs.get(name); if (c) { _rapierWebMcpStubs.delete(name); c.abort(); } }
	else if (!claim) {
		const retired = [..._rapierWebMcpStubs.values()];
		_rapierWebMcpStubs.clear(); _rapierWebMcpStubOwner = null; _rapierWebMcpStubExposure = '';
		for (const c of retired) c.abort();
	}
	return _rapierWebMcpStubTask;
}
function _rapierSyncWebMcpStubs() {
	return _rapierWebMcpStubTask = _rapierWebMcpStubTask.then(async () => {
		if (_rapierWebMcpStubsClaimed || globalThis.RapierAgentBrowser) { _rapierRetireWebMcpStub(); return; }
		let owner = null;
		try { owner = document.modelContext; } catch (_) {}
		if (_rapierWebMcpStubBlocked() || location.protocol === 'file:' || typeof owner?.registerTool !== 'function') { _rapierRetireWebMcpStub(); return; }
		const hostOrigin = typeof _rapierEmbed !== 'undefined' && _rapierEmbed.active ? _rapierEmbed.hostOrigin : '';
		const exposure = hostOrigin && hostOrigin !== location.origin ? String(hostOrigin) : '';
		if (_rapierWebMcpStubOwner !== owner || _rapierWebMcpStubExposure !== exposure) _rapierRetireWebMcpStub();
		_rapierWebMcpStubOwner = owner; _rapierWebMcpStubExposure = exposure;
		for (const [name, title, description, inputSchema, annotations] of _RAPIER_WEBMCP_TOOLS || []) {
			if (_rapierWebMcpStubsClaimed || globalThis.RapierAgentBrowser) { _rapierRetireWebMcpStub(); return; }
			if (_rapierWebMcpStubs.has(name)) continue;
			const controller = new AbortController();
			_rapierWebMcpStubs.set(name, controller);
			try {
				await owner.registerTool({name, title, description, inputSchema, annotations,
					execute: async (args, options = {}) => {
						if (!_rapierWebMcpStubsClaimed && (controller.signal.aborted || owner !== _rapierWebMcpStubOwner || _rapierWebMcpStubBlocked()))
							return {outcome: 'refused', reason: 'host_not_connected'};
						options?.signal?.throwIfAborted?.();
						try { await RapierParts.need('agent'); }
						catch (_) { options?.signal?.throwIfAborted?.(); return {outcome: 'refused', reason: 'part_unavailable'}; }
						const browser = globalThis.RapierAgentBrowser;
						return browser ? (await browser.refresh(), browser.executeWebMcp(name, args, options)) : {outcome: 'refused', reason: 'host_not_connected'};
					}}, {signal: controller.signal, ...(exposure ? {exposedTo: [exposure]} : {})});
				if (_rapierWebMcpStubsClaimed || globalThis.RapierAgentBrowser || controller.signal.aborted ||
						_rapierWebMcpStubBlocked() || _rapierWebMcpStubOwner !== owner || _rapierWebMcpStubExposure !== exposure) {
					controller.abort();
					if (_rapierWebMcpStubs.get(name) === controller) _rapierWebMcpStubs.delete(name);
					if (_rapierWebMcpStubsClaimed || globalThis.RapierAgentBrowser) _rapierRetireWebMcpStub();
					return;
				}
			} catch (_) {
				controller.abort();
				if (_rapierWebMcpStubs.get(name) === controller) _rapierWebMcpStubs.delete(name);
			}
		}
	}, () => {});
}
addEventListener('pagehide', () => { if (!globalThis.RapierAgentBrowser) _rapierRetireWebMcpStub(); });
addEventListener('pageshow', () => { if (!globalThis.RapierAgentBrowser) _rapierSyncAgentWebMcp(); });
function _rapierSyncAgentWebMcp(recovery) {
	if (globalThis.RapierAgentBrowser) { void globalThis.RapierAgentBrowser.refresh(recovery); return; }
	let webmcp = false;
	try { webmcp = location.protocol !== 'file:' && typeof document.modelContext?.registerTool === 'function'; } catch (_) {}
	if (webmcp && document.readyState === 'loading' && RapierParts.sealed()) {
		document.addEventListener('DOMContentLoaded', () => _rapierSyncAgentWebMcp(recovery), {once: true});
		return;
	}
	if (recovery || navigator.webdriver === true || globalThis.RAPIER_APPS_HOST === true || typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string' ||
			(webmcp && (Boolean(document.getElementById('rapier-part-agent')) || RapierParts.status('agent')?.status === 'carried'))) {
		void RapierParts.need('agent').then(() => globalThis.RapierAgentBrowser?.refresh(recovery), () => {});
		return;
	}
	if (webmcp && !RapierParts.sealed()) void _rapierSyncWebMcpStubs();
	else _rapierRetireWebMcpStub();
}
function _rapierEnsureAgentDoorName(name) {
	if (globalThis.RapierAgentBrowser) { globalThis.RapierAgentBrowser.nameAtDoor(name, 'platform'); return; }
	void RapierParts.need('agent').then(() => globalThis.RapierAgentBrowser?.nameAtDoor(name, 'platform'), () => {});
}

document.getElementById('feedback-report-open')?.addEventListener('click', () => {
	if (typeof globalThis._rapierFeedbackOpen === 'function') return;
	void _rapierPartReady('sheets').then(ready => { if (ready) globalThis._rapierFeedbackOpen?.(); });
});

function _rapierInfoSheetShow(title, lines) {
  const list = document.createElement('ul');
  list.append(...lines.map(text => {
    const item = document.createElement('li'); item.textContent = /^\d/.test(text) && globalThis.RapierWords?.say(text) || text; return item;
  }));
  if (_rapierSheetsPart) return _rapierSheetsPart.showInfo(title, list);
  void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.showInfo(title, list); });
  return list;
}

document.addEventListener('pointerdown', event => {
	const t = event.target instanceof Element ? event.target.closest('#settings-share-btn, #settings-export-btn') : null;
	if (t && typeof RapierParts !== 'undefined' && RapierParts.has('share')) RapierParts.warm('share');
}, {passive: true});

const _RAPIER_HEAVY_TYPING_LINES = 4000;
function _rapierHeavyBuffer() {
	return (_rapierStatsCurrent().lines | 0) >= _RAPIER_HEAVY_TYPING_LINES;
}
const _RAPIER_HW_SIDE_CHARS = 4 * 1024;
const _RAPIER_HW_EDGE_GUARD_CHARS = 1024;
const _RAPIER_HW_WHOLE_CHARS = 262144;
const _RAPIER_HW_MOUNT_CHARS = _RAPIER_HW_SIDE_CHARS * 8;
const _rapierHeavyRuntime = {
	window: null,
	parkedSelection: null,
	draft: null,
	ticket(value) {
		return {...value, store: rapier.document.source, key: rapier.document.source.cacheKey,
			authority: rapier.identity.authority};
	},
	owns(value) {
		return !!value && value.store === rapier.document.source && value.key === rapier.document.source.cacheKey &&
			value.authority === rapier.identity.authority;
	},
	composing: false,
	slideTimer: 0,
	slideWhy: '',
	selection(ta) {
		if (_rapierSelectionOwnsDocument(ta)) return {start: 0, end: rapier.document.source.length,
			direction: ta.selectionDirection || 'forward'};
		const held = _rapierHeavyRuntime.parkedSelection;
		if (_rapierHeavyRuntime.owns(held))
			return {start: held.start, end: held.end, direction: held.direction || 'none'};
		return {start: _rapierAbsPos(ta.selectionStart || 0),
			end: _rapierAbsPos(ta.selectionEnd ?? ta.selectionStart ?? 0), direction: ta.selectionDirection || 'none'};
	},
	safeCut(source, offset, direction) {
		const at = Math.max(0, Math.min(source.length, offset));
		const pair = source.readSlice(Math.max(0, at - 1), at + 1);
		return at > 0 && at < source.length && (pair === '\r\n' ||
			(pair.charCodeAt(0) & 0xFC00) === 0xD800 && (pair.charCodeAt(1) & 0xFC00) === 0xDC00)
			? at + direction : at;
	},
	restoreSelection() {},
};
function _rapierHeavyWindowed() { return _rapierHeavyRuntime.window != null; }
function _rapierHeavyWindowTotalLines(ta) {
	if (!_rapierHeavyRuntime.window) return _rapierLineCount(ta ? ta.value : '');
	if (_rapierHeavyRuntime.window.suffixLines === null) return rapier.document.source.lineCount;
	return _rapierHeavyRuntime.window.startLine + _rapierLineCount(ta.value) + _rapierHeavyRuntime.window.suffixLines;
}
function _rapierHeavyWindowReset() {
	if (_rapierHeavyRuntime.slideTimer) clearTimeout(_rapierHeavyRuntime.slideTimer);
	_rapierHeavyRuntime.slideTimer = 0;
	_rapierHeavyRuntime.slideWhy = '';
	_rapierHeavyRuntime.composing = false;
	_rapierHeavyRuntime.draft = null;
	_rapierHeavyRuntime.window = null;
	_rapierHeavyRuntime.parkedSelection = null;
}
async function _rapierEnsureSourceView(quiet = false) {
	if (!_rapierPartAvailable('sourceview')) return false;
	if (RapierParts.ready('sourceview')) return true;
	return quiet ? RapierParts.need('sourceview').then(() => true, () => false) : _rapierPartReady('sourceview');
}

function _rapierLockDoor(plate = null, pointed = false) {
	const run = () => pointed ? _rapierWillShow(plate) : plate ? _rapierWillStep(plate) : _rapierLock();
	return typeof _rapierLock === 'function' ? run() : _rapierPartReady('agent', 'Lock').then(ready => ready && run());
}
