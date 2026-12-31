// SPDX-License-Identifier: AGPL-3.0-only

const _rapierDialogRuntime = {active: null, open: new Map(), stack: [], isolation: [], serial: 0};
const _rapierConfirmRuntime = {pending: new Map(), sequence: 0};

function showToast(message, type = 'success', action = null, cause = undefined) {
	if (cause !== undefined) try { console.error(cause); } catch (_) {}
	const text = String(message || '');
	if (!text) return;
	if (globalThis.RapierPlatform?.environment?.chrome === 'native' && (!action || !action.label) &&
		typeof _rapierDrawNativeNoticeShow === 'function' && _rapierDrawNativeNoticeShow(text)) return;
	let root = document.getElementById('toast-root');
	if (!root) {
		root = document.createElement('div');
		root.id = 'toast-root';
		root.className = 'toast-container';
		document.body.append(root);
		if (typeof _rapierDrawToastHome === 'function' && _rapierDrawState.open) _rapierDrawToastHome(true);
	}
	for (const old of [...root.querySelectorAll('.toast')]) old.remove();
	const toast = document.createElement('div');
	toast.className = 'toast toast--' + type;
	toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
	const words = document.createElement('span');
	words.className = 'toast__msg';
	words.textContent = text;
	words.style.whiteSpace = 'pre-line';
	toast.append(words);
	let timer = 0;
	const dismiss = () => { clearTimeout(timer); toast.remove(); };
	if (action && typeof action.fn === 'function') {
		const button = document.createElement('button');
		button.type = 'button';
		button.className = 'toast__action';
		button.textContent = String(action.label || 'ok');
		button.addEventListener('click', () => { dismiss(); try { action.fn(); } catch (_) {} });
		toast.append(button);
	}
	const close = document.createElement('button');
	close.type = 'button';
	close.className = 'toast__close';
	close.setAttribute('aria-label', 'dismiss');
	close.textContent = '\u00d7';
	close.addEventListener('click', dismiss);
	toast.append(close);
	root.append(toast);
	if (!action) timer = setTimeout(dismiss, type === 'error' ? 8000 : 4000);
}

function _rapierProgressFollowModal() {}

function _rapierShellUnfold(overlay) {
	for (const later of overlay?.querySelectorAll?.('template[data-rapier-later]') || []) later.replaceWith(later.content);
}
function _rapierShellBackSync() {
	try { globalThis.RapierDocumentPort?.backHold?.(); } catch (_) {}
}
function openDialog(overlay, options = {}) {
	if (!overlay) return false;
	_rapierShellUnfold(overlay);
	const hadSettings = overlay.classList?.contains('settings-overlay');
	if (hadSettings) {
		overlay.classList.add('open');
		overlay.inert = false;
		overlay.removeAttribute?.('inert');
		overlay.setAttribute?.('aria-hidden', 'false');
	}
	if (typeof overlay.showModal === 'function') {
		try {
			if (overlay.open && !overlay.matches?.(':modal')) overlay.close?.();
			if (!overlay.open) overlay.showModal();
		} catch (_) { overlay.setAttribute?.('open', ''); }
	} else {
		overlay.hidden = false;
	}
	const prev = _rapierDialogRuntime.open.get(overlay);
	if (prev?.onCancel) overlay.removeEventListener?.('cancel', prev.onCancel);
	const dismiss = typeof options.onEscape === 'function' ? options.onEscape : () => closeDialog(overlay);
	const onCancel = event => { event.preventDefault(); dismiss(); };
	overlay.addEventListener?.('cancel', onCancel);
	_rapierDialogRuntime.open.set(overlay, {overlay, dismiss, onCancel});
	const idx = _rapierDialogRuntime.stack.indexOf(overlay);
	if (idx >= 0) _rapierDialogRuntime.stack.splice(idx, 1);
	_rapierDialogRuntime.stack.push(overlay);
	_rapierShellBackSync();
	return true;
}
function closeDialog(overlay) {
	if (!overlay) return false;
	const rec = _rapierDialogRuntime.open.get(overlay);
	if (rec) {
		overlay.removeEventListener?.('cancel', rec.onCancel);
		_rapierDialogRuntime.open.delete(overlay);
	}
	const idx = _rapierDialogRuntime.stack.indexOf(overlay);
	if (idx >= 0) _rapierDialogRuntime.stack.splice(idx, 1);
	const hadSettings = overlay.classList?.contains('settings-overlay');
	if (hadSettings) overlay.classList.remove('open');
	if (overlay.contains?.(document.activeElement)) try { document.activeElement.blur(); } catch (_) {}
	try { overlay.close?.(); } catch (_) {}
	overlay.removeAttribute?.('open');
	if (hadSettings) {
		overlay.inert = true;
		overlay.setAttribute?.('aria-hidden', 'true');
	} else if (overlay.tagName !== 'DIALOG') {
		overlay.hidden = true;
	}
	_rapierShellBackSync();
	return !!rec;
}
function _rapierBeginEngineDialog(overlay, onCancel) {
	_rapierDialogRuntime.active?.cancel(false);
	document.body.appendChild(overlay);
	let closed = false;
	const state = {overlay, close, cancel};
	function close() {
		if (closed) return false;
		closed = true;
		if (_rapierDialogRuntime.active === state) _rapierDialogRuntime.active = null;
		closeDialog(overlay);
		overlay.remove();
		return true;
	}
	function cancel() {
		if (!close()) return false;
		try { if (typeof onCancel === 'function') onCancel(); } catch (_) {}
		return true;
	}
	openDialog(overlay, {onEscape: () => cancel()});
	_rapierDialogRuntime.active = state;
	return state;
}
function _rapierEngineDialogSubmitAdmission(state) { return !!state && _rapierDialogRuntime.active === state; }
function _rapierShellHasOpenDialog() {
	return !!_rapierDialogRuntime.active || _rapierDialogRuntime.stack.length > 0;
}
function _rapierShellHandleBack() {
	if (_rapierDialogRuntime.active) { _rapierDialogRuntime.active.cancel(false); return true; }
	const top = _rapierDialogRuntime.stack.at(-1);
	if (!top) return false;
	const rec = _rapierDialogRuntime.open.get(top);
	if (rec && typeof rec.dismiss === 'function') rec.dismiss();
	else closeDialog(top);
	return true;
}
function _rapierInstallModalIsolation(surface) {
	const held = [];
	for (const node of [...document.body.children]) {
		if (node === surface || node.contains(surface) || surface.contains(node) || node.id === 'toast-root' || node.tagName === 'SCRIPT') continue;
		held.push([node, node.hasAttribute('inert'), node.getAttribute('aria-hidden')]);
		node.setAttribute('inert', ''); node.setAttribute('aria-hidden', 'true');
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		for (const [node, inert, hidden] of held) {
			if (!inert) node.removeAttribute('inert');
			if (hidden === null) node.removeAttribute('aria-hidden'); else node.setAttribute('aria-hidden', hidden);
		}
	};
}
function _rapierProgressOver(overlay) {
	let row = null;
	return {
		open({label = 'Working', cancel = null} = {}) {
			row?.end();
			const box = document.createElement('div');
			box.setAttribute('role', 'status'); box.className = 'rapier-draw-progress';
			const line = document.createElement('p'), bar = document.createElement('progress');
			line.textContent = label; bar.max = 1; box.append(line, bar);
			if (typeof cancel === 'function') {
				const stop = document.createElement('button'); stop.type = 'button'; stop.textContent = 'Cancel';
				stop.addEventListener('click', () => { try { cancel(); } catch (_) {} }); box.append(stop);
			}
			(overlay.querySelector('.rapier-draw-save') || overlay).append(box);
			const handle = row = {
				cancel,
				set(fraction, words) { if (Number.isFinite(fraction)) bar.value = fraction; else bar.removeAttribute('value'); if (words) line.textContent = words; },
				end() { if (row === handle) row = null; box.remove(); },
			};
			return handle;
		},
		notice() {},
		release() { row?.end(); },
	};
}

function rapierConfirm(options) {
	const opts = options || {};
	const requestId = 'confirm-' + Date.now().toString(36) + '-' + (++_rapierConfirmRuntime.sequence).toString(36);
	return new Promise(resolve => {
		_rapierConfirmRuntime.pending.set(requestId, resolve);
		const payload = {requestId, title: String(opts.title || 'confirm'), message: String(opts.message || ''), confirmLabel: String(opts.confirmLabel || 'continue'),
			secondaryLabel: opts.secondaryLabel ? String(opts.secondaryLabel) : '', thirdLabel: opts.thirdLabel ? String(opts.thirdLabel) : '',
			destructive: !!opts.destructive, plain: !!opts.plain, bare: !!opts.bare, note: String(opts.note || '')};
		if (globalThis.RapierPlatform?.environment?.chrome === 'native' && typeof globalThis.RapierControls?.openNativeConfirm === 'function' &&
			globalThis.RapierControls.openNativeConfirm(payload)) return;
		if (typeof globalThis._rapierWatercolorConfirm === 'function' && globalThis._rapierWatercolorConfirm(payload)) return;
		const dialog = document.createElement('dialog');
		dialog.className = 'link-dialog__overlay'; dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-label', payload.title);
		const panel = document.createElement('div'); panel.className = 'link-dialog';
		if (!payload.bare) { const heading = document.createElement('h2'); heading.textContent = payload.title; panel.append(heading); }
		if (payload.message) { const words = document.createElement('p'); words.textContent = payload.message; words.style.whiteSpace = 'pre-line'; panel.append(words); }
		const row = document.createElement('div'); row.className = 'rapier-pop__actions';
		if (payload.plain && !payload.destructive) row.setAttribute('data-pop-plain', '');
		const finish = answer => { closeDialog(dialog); dialog.remove(); rapierResolveConfirm(requestId, answer); };
		const add = (label, answer, primary) => {
			const button = document.createElement('button');
			button.type = 'button'; button.textContent = label; if (primary && !payload.plain) button.dataset.primary = '';
			button.addEventListener('click', () => finish(answer));
			row.append(button);
		};
		add(payload.confirmLabel, true, true);
		if (payload.secondaryLabel) add(payload.secondaryLabel, 'secondary');
		if (payload.thirdLabel) add(payload.thirdLabel, 'third');
		add('Cancel', false);
		panel.append(row);
		if (payload.note) { const note = document.createElement('p'); note.className = 'licenses-note'; note.textContent = payload.note; panel.append(note); }
		dialog.append(panel);
		document.body.append(dialog);
		openDialog(dialog, {onEscape: () => finish(false)});
	});
}
function rapierResolveConfirm(requestId, accepted) {
	const resolve = _rapierConfirmRuntime.pending.get(String(requestId || ''));
	if (!resolve) return false;
	_rapierConfirmRuntime.pending.delete(String(requestId));
	resolve(accepted === 'secondary' || accepted === 'third' ? accepted : !!accepted);
	return true;
}

async function _rapierPartReady(id) {
	try { await RapierParts.need(id); return true; }
	catch (_) { return false; }
}

const _rapierPersonal = {
	rememberDrawing(key, value) { try { localStorage.setItem('rapier:personal.drawing.' + key, String(value)); } catch (_) {} },
	values(prefix) {
		const out = {};
		try {
			const head = 'rapier:personal.' + String(prefix || '');
			for (let at = 0; at < localStorage.length; at++) { const name = localStorage.key(at); if (name.startsWith(head)) out[name.slice(head.length)] = localStorage.getItem(name); }
		} catch (_) {}
		return out;
	},
	async brushes() {},
	pluginWished() { return false; },
};
const _rapierDocumentFonts = (() => {
	const added = new Map();
	return {
		fonts: () => [...added.values()],
		async add(files) {
			const result = await globalThis.RapierDrawFonts.importFonts(files);
			for (const font of result.fonts) added.set(font.id, font);
			return {fonts: result.fonts, refused: result.refused};
		},
	};
})();

function _rapierRequireFeature(feature, detail) {
	return typeof globalThis._rapierWatercolorRequireFeature === 'function'
		? globalThis._rapierWatercolorRequireFeature(feature, detail)
		: false;
}
function _rapierUiOpenProSheet(detail) {
	if (typeof globalThis._rapierWatercolorOpenProSheet === 'function') globalThis._rapierWatercolorOpenProSheet(detail);
}
