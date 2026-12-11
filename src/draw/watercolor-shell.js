// SPDX-License-Identifier: AGPL-3.0-only

const _rapierDialogRuntime = {active: null, isolation: [], serial: 0};
const _rapierConfirmRuntime = {pending: new Map(), sequence: 0};

function showToast(message, type = 'success', action = null) {
	const text = String(message || '');
	if (!text) return;
	let root = document.getElementById('toast-root');
	if (!root) { root = document.createElement('div'); root.id = 'toast-root'; document.body.append(root); }
	root.style.cssText = 'position:fixed;left:0;right:0;bottom:max(16px,env(safe-area-inset-bottom));display:flex;justify-content:center;pointer-events:none;z-index:2147483000';
	for (const old of [...root.querySelectorAll('.toast')]) old.remove();
	const toast = document.createElement('div');
	toast.className = 'toast toast--' + type;
	toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
	toast.style.cssText = 'pointer-events:auto;display:flex;gap:16px;align-items:center;max-width:min(92vw,520px);padding:12px 16px;background:var(--color-surface,#fff);color:var(--color-text,#111);' +
		'border:1px solid var(--color-border,#999);font:inherit';
	const words = document.createElement('span');
	words.className = 'toast__msg'; words.textContent = text; words.style.whiteSpace = 'pre-line';
	toast.append(words);
	let timer = 0;
	const dismiss = () => { clearTimeout(timer); toast.remove(); };
	if (action && typeof action.fn === 'function') {
		const button = document.createElement('button');
		button.type = 'button'; button.className = 'toast__action'; button.textContent = String(action.label || 'ok');
		button.addEventListener('click', () => { dismiss(); try { action.fn(); } catch (_) {} });
		toast.append(button);
	}
	root.append(toast);
	if (!action) timer = setTimeout(dismiss, type === 'error' ? 8000 : 4000);
}
function _rapierScheduleToastLift() {}

function openDialog(overlay, options = {}) {
	if (!overlay) return;
	if (typeof overlay.showModal === 'function') { try { if (!overlay.open) overlay.showModal(); } catch (_) { overlay.setAttribute('open', ''); } }
	else overlay.hidden = false;
	if (typeof options.onEscape === 'function') overlay.addEventListener('cancel', event => { event.preventDefault(); options.onEscape(); }, {once: true});
}
function closeDialog(overlay) {
	if (!overlay) return;
	try { overlay.close?.(); } catch (_) {}
	overlay.removeAttribute?.('open');
	if (overlay.tagName !== 'DIALOG') overlay.hidden = true;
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
		try { overlay.close?.(); } catch (_) {}
		overlay.remove();
		return true;
	}
	function cancel() {
		if (!close()) return false;
		try { if (typeof onCancel === 'function') onCancel(); } catch (_) {}
		return true;
	}
	overlay.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
	openDialog(overlay);
	_rapierDialogRuntime.active = state;
	return state;
}
function _rapierEngineDialogSubmitAdmission(state) { return !!state && _rapierDialogRuntime.active === state; }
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
		const dialog = document.createElement('dialog');
		dialog.className = 'link-dialog__overlay'; dialog.setAttribute('role', 'alertdialog'); dialog.setAttribute('aria-label', payload.title);
		const panel = document.createElement('div'); panel.className = 'link-dialog';
		const heading = document.createElement('h2'); heading.textContent = payload.title; panel.append(heading);
		if (payload.message) { const words = document.createElement('p'); words.textContent = payload.message; words.style.whiteSpace = 'pre-line'; panel.append(words); }
		const row = document.createElement('div'); row.className = 'rapier-pop__actions';
		const add = (label, answer, primary) => {
			const button = document.createElement('button');
			button.type = 'button'; button.textContent = label; if (primary) button.dataset.primary = '';
			button.addEventListener('click', () => { dialog.close(); dialog.remove(); rapierResolveConfirm(requestId, answer); });
			row.append(button);
		};
		add(payload.confirmLabel, true, true);
		if (payload.secondaryLabel) add(payload.secondaryLabel, 'secondary');
		if (payload.thirdLabel) add(payload.thirdLabel, 'third');
		add('Cancel', false);
		panel.append(row); dialog.append(panel);
		dialog.addEventListener('cancel', event => { event.preventDefault(); dialog.close(); dialog.remove(); rapierResolveConfirm(requestId, false); });
		document.body.append(dialog);
		openDialog(dialog);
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

function _rapierRequireFeature() { return false; }
function _rapierUiOpenProSheet() {}
