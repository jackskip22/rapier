
function _rapierPopArrange(row) {
	if (!row || typeof row.querySelectorAll !== 'function') return null;
	const boxes = Array.from(row.querySelectorAll(':scope > [data-pop]'));
	const shown = boxes.filter(box => !box.hidden);
	const destructive = shown.some(box => box.dataset.pop === 'destructive');
	const rank = box => box.dataset.pop === 'destructive' ? 2 : box.dataset.pop === 'cancel' ? (destructive ? 1 : 3) : 0;
	const ordered = boxes.map((box, at) => [box, at]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(pair => pair[0]);
	for (const box of boxes) { box.removeAttribute('data-pop-bottom'); box.removeAttribute('data-pop-top'); }
	if (ordered.some((box, at) => box !== boxes[at])) row.append(...ordered);
	row.classList.add('rapier-pop__actions');
	if (row.hasAttribute('data-pop-plain')) return null;
	const last = shown.length ? ordered.filter(box => !box.hidden).at(-1) : null;
	if (last && rank(last) >= 2) last.setAttribute('data-pop-bottom', '');
	const top = last?.hasAttribute('data-pop-bottom') ? ordered.find(box => !box.hidden && box.dataset.pop === 'affirm') : null;
	if (top && top !== last) top.setAttribute('data-pop-top', '');
	row.classList.add('rapier-pop__actions');
	return last && last.hasAttribute('data-pop-bottom') ? last : null;
}

function _rapierPopArrangeAll(root) {
	for (const row of (root || document).querySelectorAll('[data-pop-row]')) _rapierPopArrange(row);
}

const _RAPIER_POP_PROMPTS = Object.freeze({
	math: Object.freeze({id: 'math-plugin-overlay', titleId: 'math-plugin-title', title: 'Install math plug-in?', bodyId: 'math-plugin-body', progressId: 'math-plugin-progress', errorId: 'math-plugin-error', affirmId: 'math-plugin-install', affirm: 'install now', affirmAction: 'math-install', cancel: 'not now', cancelAction: 'math-dismiss'}),
	mermaid: Object.freeze({id: 'mermaid-plugin-overlay', titleId: 'mermaid-plugin-title', title: 'Install diagram plug-in?', bodyId: 'mermaid-plugin-body', progressId: 'mermaid-plugin-progress', errorId: 'mermaid-plugin-error', affirmId: 'mermaid-plugin-install', affirm: 'install now', affirmAction: 'mermaid-install', cancel: 'not now', cancelAction: 'mermaid-dismiss'}),
	ocr: Object.freeze({id: 'ocr-plugin-overlay', titleId: 'ocr-plugin-title', title: 'Install text in pictures plug-in?', bodyId: 'ocr-plugin-body', progressId: 'ocr-plugin-progress', errorId: 'ocr-plugin-error', affirmId: 'ocr-plugin-install', affirm: 'install now', affirmAction: 'ocr-install-now', cancel: 'not now', cancelAction: 'ocr-dismiss'}),
	letters: Object.freeze({id: 'letters-plugin-overlay', titleId: 'letters-plugin-title', title: '', bodyId: 'letters-plugin-body', progressId: 'letters-plugin-progress', errorId: 'letters-plugin-error', affirmId: 'letters-plugin-install', affirm: 'download', affirmAction: 'letters-install', cancel: 'not now', cancelAction: 'letters-dismiss'}),
	delete: Object.freeze({id: 'plugin-delete-overlay', titleId: 'plugin-delete-title', title: '', bodyId: 'plugin-delete-body', progressId: '', errorId: 'plugin-delete-error', affirmId: 'plugin-delete-now', affirm: 'delete', affirmPop: 'destructive', affirmAction: 'plugin-delete-now', cancel: 'keep', cancelAction: 'plugin-delete-keep'}),
	docx: Object.freeze({id: 'docx-plugin-overlay', titleId: 'docx-plugin-title', title: 'DOCX export portability', bodyId: 'docx-plugin-description', describedBy: true, progressId: '', errorId: 'docx-plugin-error', alertError: true, rowId: 'docx-warning-row', rowHidden: true, affirmId: '', affirm: 'continue', affirmAction: 'docx-warning-continue', cancel: 'cancel', cancelAction: 'docx-warning-cancel'}),
	pdf: Object.freeze({id: 'pdf-plugin-overlay', titleId: 'pdf-plugin-title', title: 'Install PDF reader?', bodyId: 'pdf-plugin-body', progressId: 'pdf-plugin-progress', errorId: 'pdf-plugin-error', affirmId: 'pdf-plugin-install', affirm: 'install now', affirmAction: 'pdf-install', cancel: 'not now', cancelAction: 'pdf-dismiss'}),
});

function _rapierPopPrompt(key, onBackdrop) {
	const spec = typeof key === 'string' ? _RAPIER_POP_PROMPTS[key] : key;
	if (!spec) return null;
	let dlg = document.getElementById(spec.id);
	if (dlg || typeof document.createElement !== 'function') return dlg;
	const make = (tag, cls, text) => {
		const el = document.createElement(tag);
		if (cls) el.className = cls;
		if (text !== undefined) el.textContent = text;
		return el;
	};
	dlg = make('dialog', 'settings-overlay restore-modal-overlay');
	dlg.id = spec.id;
	dlg.inert = true;
	dlg.setAttribute('aria-hidden', 'true');
	dlg.setAttribute('role', 'alertdialog');
	dlg.setAttribute('aria-labelledby', spec.titleId);
	if (spec.describedBy) dlg.setAttribute('aria-describedby', spec.bodyId);
	const panel = make('div', 'settings-panel rapier-pop rapier-pop--prompt');
	const body = make('div', 'settings-panel__body');
	const title = make('div', 'settings-section__title rapier-pop__title', spec.title ?? spec.titleText ?? '');
	title.id = spec.titleId;
	const copy = make('p', 'rapier-pop__copy', '');
	copy.id = spec.bodyId;
	let progress = null;
	if (spec.progressId) {
		progress = make('p', 'rapier-pop__status', '');
		progress.id = spec.progressId;
		progress.hidden = true;
		progress.setAttribute('aria-live', 'polite');
	}
	const error = make('p', 'rapier-pop__error', '');
	error.id = spec.errorId;
	error.hidden = true;
	if (spec.alertError) error.setAttribute('role', 'alert');
	error.setAttribute('aria-live', spec.alertError ? 'assertive' : 'polite');
	const row = make('div', 'settings-action-row');
	if (spec.rowId) row.id = spec.rowId;
	if (spec.rowHidden) row.hidden = true;
	row.setAttribute('data-pop-row', '');
	const affirm = make('button', 'settings-action-btn', spec.affirm ?? spec.affirmLabel);
	affirm.type = 'button';
	if (spec.affirmId) affirm.id = spec.affirmId;
	affirm.setAttribute('data-pop', spec.affirmPop || 'affirm');
	affirm.setAttribute('data-action', spec.affirmAction);
	const cancel = make('button', 'settings-action-btn', spec.cancel ?? spec.cancelLabel);
	cancel.type = 'button';
	cancel.setAttribute('data-pop', 'cancel');
	cancel.setAttribute('data-action', spec.cancelAction);
	row.append(affirm, cancel);
	body.append(title, copy, ...(progress ? [progress] : []), error, row);
	panel.append(body);
	dlg.append(panel);
	const backdrop = onBackdrop || spec.onBackdrop;
	if (backdrop) dlg.addEventListener('click', event => { if (event.target === dlg) backdrop(); });
	document.body.append(dlg);
	return dlg;
}

_rapierPopArrangeAll(document);

const _rapierProgressOpen = (() => {
	const rows = new Set(), following = new Set(), carrying = new Set();
	const HOLD = 300;
	let lingerTimer = 0;
	let element = null, returnFocus = null;
	const restoreFocus = () => _rapierModalReturnFocus(returnFocus);
	function linger() {
		clearTimeout(lingerTimer);
		const button = element?.querySelector('.rapier-progress__cancel');
		if (button) { const owned = button === document.activeElement; button.remove(); if (owned) restoreFocus(); }
		lingerTimer = setTimeout(() => { lingerTimer = 0; if (!rows.size && !carrying.size) paint(); }, HOLD);
	}
	function paint() {
		const row = [...rows].at(-1);
		if (globalThis.RapierPlatform?.environment?.chrome === 'native' && typeof globalThis.RapierControls?.setNativeProgress === 'function') {
			if (element) { element.remove(); element = null; }
			if (!row) globalThis.RapierControls.setNativeProgress(null);
			else globalThis.RapierControls.setNativeProgress({
				label: row.label,
				fraction: typeof row.fraction === 'number' ? row.fraction : null,
				cancel: row.cancel ? () => { try { row.cancel(); } finally { row.end(); } } : null,
			});
			return;
		}
		if (!row) {
			const ownedFocus = element?.contains(document.activeElement), root = element?.parentElement;
			element?.remove(); element = null;
			if (root?.id === 'toast-root' && globalThis.RapierPlatform?.environment?.android !== true &&
					!root.querySelector(':scope > .toast[data-notice-kind="read-only-file"]:not([hidden])')) {
				root.removeAttribute('data-rapier-centered');
			}
			if (ownedFocus) restoreFocus();
			return;
		}
		if (element && !element.isConnected) element = null;
		if (!element && document.documentElement.classList.contains('rapier-draft-start') && !document.body.classList.contains('rapier-first-ready')) return;
		if (!element) {
			element = document.createElement('div');
			element.className = 'rapier-progress';
			element.addEventListener('focusin', event => {
				if (event.relatedTarget && !element.contains(event.relatedTarget)) returnFocus = event.relatedTarget;
			});
			const line = document.createElement('div'), words = document.createElement('span'), bar = document.createElement('div');
			line.className = 'rapier-progress__row'; words.className = 'rapier-progress__label';
			words.id = 'rapier-progress-label'; words.setAttribute('role', 'status'); words.setAttribute('aria-atomic', 'true');
			bar.setAttribute('aria-labelledby', words.id);
			bar.className = 'rapier-progress__bar'; bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
			line.append(words); element.append(line, bar);
			const root = document.getElementById('toast-root');
			(root || document.body).append(element);
			if (root) {
				if (!document.querySelector('dialog[open][role="alertdialog"]:modal')) root.setAttribute('data-rapier-centered', '');
				delete root.dataset.rapierTransientState;
				root.inert = false;
			}
		}
		const label = element.querySelector('.rapier-progress__label'), bar = element.querySelector('.rapier-progress__bar');
		if (label.textContent !== row.label) label.textContent = row.label;
		const button = element.querySelector('.rapier-progress__cancel');
		if (!row.cancel) {
			const ownedFocus = button === document.activeElement;
			button?.remove();
			if (ownedFocus) restoreFocus();
		}
		else if (!button || button.__rapierRow !== row) {
			const ownedFocus = button === document.activeElement;
			button?.remove();
			const next = document.createElement('button');
			next.type = 'button'; next.className = 'rapier-progress__cancel'; next.textContent = 'Cancel'; next.__rapierRow = row;
			next.addEventListener('click', () => { try { row.cancel(); } finally { row.end(); } });
			element.querySelector('.rapier-progress__row').append(next);
			if (ownedFocus) next.focus({preventScroll: true});
		}
		const known = typeof row.fraction === 'number' && row.fraction > 0;
		if (bar.__rapierKnown !== known) { bar.__rapierKnown = known; bar.toggleAttribute('data-running', !known); }
		if (known) {
			const nowValue = String(Math.round(row.fraction * 100)), cssValue = String(row.fraction);
			if (bar.__rapierNow !== nowValue) { bar.__rapierNow = nowValue; bar.setAttribute('aria-valuenow', nowValue); }
			if (bar.__rapierCss !== cssValue) { bar.__rapierCss = cssValue; bar.style.setProperty('--rapier-progress', cssValue); }
		} else if (bar.__rapierNow != null || bar.__rapierCss != null) {
			bar.__rapierNow = bar.__rapierCss = null;
			bar.removeAttribute('aria-valuenow'); bar.style.removeProperty('--rapier-progress');
		}
	}
	function open({label = '', after = 0, cancel = null, leaves = false} = {}) {
		const row = {label: String(label), cancel: typeof cancel === 'function' ? cancel : null, fraction: null, timer: 0};
		const show = () => { row.timer = 0; if (document.documentElement.classList.contains('rapier-draft-start') && !document.body.classList.contains('rapier-first-ready')) return; carrying.delete(row); if (lingerTimer) { clearTimeout(lingerTimer); lingerTimer = 0; } rows.add(row); paint(); };
		const follows = lingerTimer !== 0 || carrying.size > 0;
		if (follows) { clearTimeout(lingerTimer); lingerTimer = 0; carrying.add(row); }
		row.timer = setTimeout(show, follows ? HOLD : Math.max(Number(after) || 0, 1000));
		if (leaves && row.cancel) following.add(row);
		row.end = () => {
			clearTimeout(row.timer); row.timer = 0; following.delete(row);
			if (rows.delete(row)) { if (rows.size) paint(); else linger(); }
			else if (carrying.delete(row) && !carrying.size && !rows.size) linger();
		};
		row.now = () => { if (!row.timer) return false; clearTimeout(row.timer); show(); return true; };
		row.set = (fraction = null, words) => {
			row.fraction = typeof fraction === 'number' && Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : null;
			if (words != null) row.label = String(words);
			if (rows.has(row)) paint();
		};
		return row;
	}
	open.moveOn = () => {
		for (const row of [...following]) { try { row.cancel(); } finally { row.end(); } }
		if (lingerTimer && !rows.size) { clearTimeout(lingerTimer); lingerTimer = 0; paint(); }
	};
	return open;
})();

function _rapierMoveOn(view = null) {
	_rapierProgressOpen.moveOn();
	for (const toast of document.querySelectorAll('#toast-root .toast--error')) {
		if (toast.dataset.noticeKind === 'save-failed' || view !== null && toast.dataset.noticeAt === view) continue;
		if (typeof toast._rapierDismiss === 'function') toast._rapierDismiss({immediate: true}); else toast.remove();
	}
}
function _rapierNoticeView() {
	const body = document.body;
	return [document.documentElement.dataset.compare || '', body?.classList.contains('rapier-draw-open') ? 'draw' : '',
		body?.classList.contains('rapier-notes-open') ? 'notes' : ''].join('|');
}
function _rapierWatchViews() {
	let view = _rapierNoticeView();
	const changed = () => { const next = _rapierNoticeView(); if (next === view) return; view = next; _rapierMoveOn(next); };
	const watch = new MutationObserver(changed);
	watch.observe(document.documentElement, {attributes: true, attributeFilter: ['data-compare']});
	if (document.body) watch.observe(document.body, {attributes: true, attributeFilter: ['class']});
}
_rapierWatchViews();

function _rapierProgressOver(overlay, untilClose = false) {
	let home = null, count = 0;
	const place = here => {
		const root = home?.root || document.getElementById('toast-root');
		if (!root) return;
		if (here && root.parentElement !== overlay) { home = {root, parent: root.parentElement, next: root.nextSibling}; overlay.append(root); }
		else if (!here && home) {
			const {parent, next} = home, into = parent?.isConnected ? parent : document.body;
			home = null;
			into.insertBefore(root, next?.parentNode === into ? next : null);
		}
		_rapierApplyModalIsolation();
		_rapierScheduleToastLift();
	};
	return {
		open(options) {
			if (!count++) place(true);
			const row = _rapierProgressOpen(options);
			let live = true;
			return {set: row.set, end() { if (!live) return; live = false; row.end(); if (!--count && !untilClose) place(false); }};
		},
		notice() { place(true); },
		release() { count = 0; place(false); },
	};
}

const RAPIER_PROGRESS_AHEAD = 524288;
async function _rapierProgressAhead(size, options) {
	if (!(size > RAPIER_PROGRESS_AHEAD)) return _rapierProgressOpen({after: 500, ...options});
	const row = _rapierProgressOpen({...options, after: 0});
	row.now();
	await _rapierProgressPainted();
	return row;
}
function _rapierProgressPainted() { return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0)))); }

function _rapierPluginProgress(key, noun) {
	const popup = _rapierProgressOpen({label: 'Downloading ' + noun, after: 500});
	const follow = event => {
		const {status, progress} = event.detail || {};
		if (status === 'downloading') popup.set(progress > 0 ? progress / 100 : null, 'Downloading ' + noun);
		else if (status === 'installing') popup.set(null, 'Installing ' + noun);
		else if (status !== 'checking') end();
	};
	const end = () => { window.removeEventListener('rapier:' + key + 'plugin', follow); popup.end(); };
	window.addEventListener('rapier:' + key + 'plugin', follow);
	return end;
}

function _rapierProgressTask({label = '', current = null, after = 500, size = 0, signal: callerSignal = null, leaves = false} = {}) {
	const controller = new AbortController();
	const signal = controller.signal;
	const cancel = () => controller.abort();
	const ahead = size > RAPIER_PROGRESS_AHEAD, opened = performance.now(), delay = ahead ? 0 : Math.max(Number(after) || 0, 1000);
	const progress = _rapierProgressOpen({label, after: delay, cancel, leaves});
	if (ahead) progress.now();
	if (callerSignal?.aborted) cancel();
	else callerSignal?.addEventListener('abort', cancel, {once: true});
	let ended = false, reported = null, needsPaint = ahead, painted = ahead;
	const check = () => {
		if (!signal.aborted && current && !current()) cancel();
		if (signal.aborted) throw new DOMException('Canceled', 'AbortError');
	};
	const set = (fraction, words) => {
		if (ended) return;
		if (typeof fraction === 'number' && Number.isFinite(fraction)) reported = Math.max(reported ?? 0, fraction);
		else if (fraction === null) reported = null;
		progress.set(reported, words);
	};
	const end = () => { if (ended) return; ended = true; callerSignal?.removeEventListener('abort', cancel); progress.end(); };
	const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null};
	if (!clock.pending && (!clock.began || opened - clock.began > 50)) clock.began = opened;
	const yieldWork = async (fraction, words) => {
		check();
		if (fraction !== undefined || words !== undefined) set(fraction, words);
		if (performance.now() - opened >= delay) { progress.now(); if (!painted) { painted = true; needsPaint = true; } }
		if (needsPaint) { needsPaint = false; await _rapierProgressPainted(); clock.began = performance.now(); }
		else if (clock.pending || !clock.began || performance.now() - clock.began >= 12) {
			if (typeof requestAnimationFrame === 'function' && !document.hidden) {
				await (clock.pending ||= new Promise(resolve => {
					let done = false, timer = 0, handle = 0;
					const settle = () => {
						if (done) return;
						done = true;
						if (timer) clearTimeout(timer);
						if (handle && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
						clock.pending = null;
						clock.began = performance.now();
						resolve();
					};
					handle = requestAnimationFrame(settle);
					timer = setTimeout(settle, 250);
				}));
			} else {
				await _rapierYieldUserVisibleWork();
				clock.began = performance.now();
			}
		}
		check();
	};
	return Object.freeze({signal, cancel, check, set, onProgress: set, yield: yieldWork, end});
}

const _rapierAdultGateRuntime = {passedAt: 0, asking: null};
const RAPIER_NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
async function _rapierAdultGateAsk() {
	const pick = (low, high) => low + Math.floor(Math.random() * (high - low + 1));
	const a = pick(2, 6), b = pick(2, 6), right = a + b;
	const near = [right - 2, right - 1, right + 1, right + 2].filter(n => n > 0);
	const wrong = near.sort(() => Math.random() - .5).slice(0, 2);
	const answers = [right, ...wrong].sort(() => Math.random() - .5);
	const at = answers.indexOf(right);
	const answer = await rapierConfirm({
		plain: true,
		title: 'for grown-ups',
		message: 'What is ' + RAPIER_NUMBER_WORDS[a] + ' plus ' + RAPIER_NUMBER_WORDS[b] + '?',
		confirmLabel: String(answers[0]),
		secondaryLabel: String(answers[1]),
		thirdLabel: String(answers[2]),
		note: 'Kids use ' + (globalThis.RapierPlatform?.environment?.app === 'watercolor' ? 'Watercolor' : 'Rapier') + ', so a grown-up answers before links and purchases.',
	});
	const chosen = answer === true ? 0 : answer === 'secondary' ? 1 : answer === 'third' ? 2 : -1;
	if (chosen !== at) return false;
	_rapierAdultGateRuntime.passedAt = _rapierNow();
	return true;
}
function _rapierAdultGate() {
	const runtime = _rapierAdultGateRuntime;
	if (runtime.passedAt && _rapierNow() - runtime.passedAt < 5 * 60 * 1000) return Promise.resolve(true);
	return runtime.asking ||= _rapierAdultGateAsk().finally(() => { runtime.asking = null; });
}
globalThis.RapierAdultGate = Object.freeze({check: _rapierAdultGate});
