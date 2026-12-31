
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

function _rapierPopPrompt(key) {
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
	document.body.append(dlg);
	return dlg;
}

_rapierPopArrangeAll(document);

function _rapierTypedCells(line) {
	const box = line.getBoundingClientRect(), range = document.createRange(), cells = [], walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
	for (let node; node = walk.nextNode();) for (let at = 0; at < node.data.length;) {
		const letter = String.fromCodePoint(node.data.codePointAt(at));
		range.setStart(node, at); range.setEnd(node, at += letter.length);
		const rect = [...range.getClientRects()].at(-1);
		if (rect?.width) cells.push({letter, left: rect.left - box.left, right: rect.right - box.left, top: rect.top - box.top, height: rect.height});
	}
	return cells;
}
function _rapierTypedShown(line) {
	if (typeof line.animate !== 'function') return [];
	const typed = line._rapierTyped, cells = _rapierTypedCells(line);
	return typed ? cells.slice(0, typed.from + typed.keys.filter(key => key <= performance.now() - typed.begun).length) : cells;
}
function _rapierTypedStop(line) {
	line._rapierTyped = null;
	line.querySelector('.rapier-typed__keys')?.remove();
	for (const one of line._rapierBlock || []) one.cancel();
	line._rapierBlock = null;
	line.style.setProperty('--rapier-typed', '0ms');
}
function _rapierTypedKeys(cells, from, begin) {
	const between = (low, high) => low + (high - low) * Math.random(), waits = [];
	let pace = 1, since = 0;
	for (let i = from; i < cells.length; i++) {
		const letter = cells[i].letter, before = cells[i - 1]?.letter || '', space = /\s/;
		since++;
		if (space.test(before)) { pace = between(.88, 1.14); waits.push(/[,.;:!?。、，]/.test(cells[i - 2]?.letter || '') ? between(300, 400) : between(170, 240)); }
		else if (since > 5 && Math.random() < 1 / 9 && !space.test(letter)) { since = 0; waits.push(between(150, 200)); }
		else waits.push(pace * (letter === before || /^(?:in|ng|er|th|he|an|re|on|es|en|at|ing)$/i.test(before + letter) ? between(42, 62) : between(54, 92)));
	}
	const all = waits.reduce((sum, wait) => sum + wait, 0), scale = waits.length > 8 ? Math.min(1.15, Math.max(.85, 88 * waits.length / all)) : 1;
	let time = begin;
	return waits.map((wait, i) => time += i ? wait * scale : 0);
}
function _rapierTypedLine(line, {from = 0, old = [], then = null} = {}) {
	_rapierTypedStop(line);
	if (typeof line.animate !== 'function' || matchMedia('(prefers-reduced-motion:reduce)').matches) return 0;
	const cells = _rapierTypedCells(line), last = cells.at(-1), LIGHT = 24;
	if (!last || from >= cells.length) return 0;
	const layer = document.createElement('span'); layer.className = 'rapier-typed__keys'; layer.setAttribute('aria-hidden', 'true');
	const put = (kind, {left, top, height}, width, letters = '') => {
		const one = document.createElement('i');
		one.className = 'rapier-typed__' + kind; if (letters) one.dataset.key = letters;
		one.style.cssText = 'left:' + left + 'px;top:' + top + 'px;width:' + width + 'px;height:' + height + 'px;line-height:' + height + 'px';
		layer.append(one); return one;
	};
	const rows = list => list.reduce((all, cell) => { const row = all.at(-1); if (row && Math.abs(row[0].top - cell.top) < cell.height / 2) row.push(cell); else all.push([cell]); return all; }, []);
	const moves = [], block = [], step = (at, cell, side = 'left') => block.push({at, transform: 'translate(' + (cell[side] - last.right) + 'px,' + (cell.top - last.top) + 'px)'});
	let time = 0;
	if (old.length) {
		step(0, old.at(-1), 'right');
		const gone = new Map();
		for (const cell of [...old].reverse()) { gone.set(cell, time += 25 + 5 * Math.random()); step(time, cell); }
		for (const row of rows(old)) {
			const width = row.at(-1).right - row[0].left, words = put('old', row[0], width, row.map(cell => cell.letter).join('')), cover = put('cover', row[0], width + 1);
			moves.push([cover, [{at: 0, transform: 'translateX(' + (width + 1) + 'px)'}, ...[...row].reverse().map(cell => ({at: gone.get(cell), transform: 'translateX(' + (cell.left - row[0].left) + 'px)'}))]]);
			for (const one of [words, cover]) moves.push([one, [{at: 0, opacity: 1}, {at: time, opacity: 0}]]);
		}
		time += 260; step(time, cells[from]);
	} else { step(0, cells[from]); time = from ? 120 : 500; }
	const sits = !from && !old.length ? [{at: 0, opacity: 1}, {at: 250, opacity: 0}, {at: 480, opacity: 1}] : null;
	const keys = _rapierTypedKeys(cells, from, time), at = new Map(cells.slice(from).map((cell, i) => [cell, keys[i]]));
	const under = layer.children.length;
	for (const row of rows(cells.slice(from))) moves.push([put('cover', row[0], row.at(-1).right - row[0].left + 1),
		[{at: 0, transform: 'none'}, ...row.map(cell => ({at: at.get(cell) + LIGHT, transform: 'translateX(' + (cell.right - row[0].left + (cell === row.at(-1) ? 1 : 0)) + 'px)'}))]]);
	layer.prepend(...[...layer.children].slice(under));
	cells.slice(from).forEach((cell, i, rest) => {
		if (/\S/.test(cell.letter)) moves.push([put('key', cell, cell.right - cell.left, cell.letter), [{at: 0, opacity: 0}, {at: keys[i], opacity: 1}, {at: keys[i] + LIGHT, opacity: 0}]]);
		if (rest[i + 1]) step(keys[i] + LIGHT, rest[i + 1]); else step(keys[i] + LIGHT, cell, 'right');
	});
	const all = keys.at(-1) + LIGHT + 1, hard = steps => { const frames = steps.map(({at, ...value}) => ({...value, offset: at / all, easing: 'steps(1)'})); return [...frames, {...frames.at(-1), offset: 1}]; };
	line.append(layer);
	for (const [one, steps] of moves) one.animate(hard(steps), {duration: all, fill: 'both'});
	line._rapierBlock = [block, sits].filter(Boolean).map(steps => line.animate(hard(steps), {duration: all, pseudoElement: '::after'}));
	line._rapierTyped = {from, keys, begun: performance.now()};
	line._rapierBlock[0].finished.then(() => { if (line.contains(layer)) { layer.remove(); line._rapierTyped = null; then?.(); } }, () => {});
	line.style.setProperty('--rapier-typed', all + 'ms');
	return all;
}
function _rapierProgressFigures(fraction, count) {
	if (!count) return typeof fraction === 'number' && fraction > 0 ? Math.floor(fraction * 100) + '%' : '';
	const [done, all, kind] = count, [unit, by] = kind !== 'bytes' ? ['', 1] : all >= 1e9 ? [' GB', 1e9] : all >= 1e6 ? [' MB', 1e6] : [' KB', 1e3], digits = by > 1 && all < by * 10 ? 1 : 0;
	const say = value => (value / by).toLocaleString(undefined, {minimumFractionDigits: digits, maximumFractionDigits: digits}), words = say(Math.min(done, all)) + ' of ' + say(all) + unit;
	return (globalThis.RapierWords?.say(words) ?? words).replaceAll(' ', '\u00a0');
}
const _rapierProgressOpen = (() => {
	const rows = new Set(), following = new Set(), carrying = new Set();
	const HOLD = 300;
	let lingerTimer = 0;
	let element = null, returnFocus = null, told = null;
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
				figures: _rapierProgressFigures(row.fraction, row.count),
				cancel: row.cancel ? () => { try { row.cancel(); } finally { row.end(); } } : null,
			});
			return;
		}
		if (!row) {
			const ownedFocus = element?.contains(document.activeElement);
			element?.remove(); element = null;
			_rapierProgressFollowModal();
			if (ownedFocus) restoreFocus();
			return;
		}
		if (element && !element.isConnected) element = null;
		if (!element && document.documentElement.classList.contains('rapier-draft-start') && !document.body.classList.contains('rapier-first-ready')) return;
		if (!element) {
			told = null;
			element = document.createElement('div');
			element.className = 'rapier-progress';
			element.addEventListener('focusin', event => {
				if (event.relatedTarget && !element.contains(event.relatedTarget)) returnFocus = event.relatedTarget;
			});
			const row = document.createElement('div'), line = document.createElement('div'), words = document.createElement('span'), how = document.createElement('span');
			row.className = 'rapier-progress__row'; line.className = 'rapier-progress__line rapier-typed'; words.className = 'rapier-progress__label';
			words.id = 'rapier-progress-label'; words.setAttribute('role', 'status'); words.setAttribute('aria-atomic', 'true');
			how.setAttribute('aria-labelledby', words.id);
			how.className = 'rapier-progress__how'; how.setAttribute('role', 'progressbar'); how.setAttribute('aria-valuemin', '0'); how.setAttribute('aria-valuemax', '100');
			line.append(words, '', how); row.append(line); element.append(row);
			(document.getElementById('toast-root') || document.body).append(element);
			_rapierProgressFollowModal();
		}
		const label = element.querySelector('.rapier-progress__label'), how = element.querySelector('.rapier-progress__how');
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
		const figures = _rapierProgressFigures(row.fraction, row.count), known = figures !== '', line = label.parentElement, still = words => words.replace(/\d+/g, '0'),
			other = label.textContent !== row.label, counts = other && still(label.textContent) === still(row.label), fresh = other && !counts, first = known && !how.textContent, turned = how.textContent !== figures;
		const quarter = Math.floor((row.fraction ?? 0) * 4), now = performance.now();
		if (fresh || !told) told = {quarter, at: now};
		else if (known && quarter > told.quarter && quarter < 4 && now - told.at >= 3000) { told = {quarter, at: now}; srAnnounce(figures); }
		if (line._rapierTyped && (known || counts) && !fresh && !first) return;
		const before = (fresh && label.textContent || first && line._rapierTyped) && !row.still ? _rapierTypedShown(line) : [];
		if (known) how.setAttribute('aria-valuenow', String(Math.round((row.fraction ?? 0) * 100))); else how.removeAttribute('aria-valuenow');
		element.toggleAttribute('data-running', !known); element.toggleAttribute('data-still', row.still);
		if (other) { label.setAttribute('aria-live', counts ? 'off' : 'polite'); label.textContent = row.label; }
		if (turned) { label.nextSibling.data = known ? ' ' : ''; how.textContent = figures; }
		if (row.still) _rapierTypedStop(line);
		else if (fresh) _rapierTypedLine(line, {old: before, then: paint});
		else if (first) _rapierTypedLine(line, {from: before.length || [...row.label].length, then: paint});
		else if (turned || counts) _rapierTypedStop(line);
	}
	function open({label = '', after = 0, cancel = null, leaves = false, still = false} = {}) {
		const row = {label: String(label), still, cancel: typeof cancel === 'function' ? cancel : null, fraction: null, count: null, timer: 0};
		const show = () => { row.timer = 0; if (document.documentElement.classList.contains('rapier-draft-start') && !document.body.classList.contains('rapier-first-ready')) return; carrying.delete(row); if (lingerTimer) { clearTimeout(lingerTimer); lingerTimer = 0; } rows.add(row); paint(); };
		const follows = lingerTimer !== 0 || carrying.size > 0;
		if (follows) { clearTimeout(lingerTimer); lingerTimer = 0; carrying.add(row); }
		row.timer = setTimeout(show, follows ? HOLD : Math.max(Number(after) || 0, 500));
		if (leaves && row.cancel) following.add(row);
		row.end = () => {
			clearTimeout(row.timer); row.timer = 0; following.delete(row);
			if (rows.delete(row)) { if (rows.size) paint(); else linger(); }
			else if (carrying.delete(row) && !carrying.size && !rows.size) linger();
		};
		row.now = () => { if (!row.timer) return false; clearTimeout(row.timer); show(); return true; };
		row.set = (fraction = null, words, count = null) => {
			row.count = count;
			row.fraction = typeof fraction === 'number' && Number.isFinite(fraction) ? Math.min(1, Math.max(0, fraction)) : null;
			if (words != null) row.label = String(words);
			if (rows.has(row)) paint();
		};
		return row;
	}
	open.result = message => {
		const line = element?.querySelector('.rapier-progress__line');
		if (!line?.isConnected || element.hasAttribute('data-still') || message.textContent.length > 48) return 0;
		const old = _rapierTypedShown(line);
		element.remove(); element = null;
		message.classList.add('rapier-typed'); message.parentElement.style.animation = 'none';
		setTimeout(() => { if (rows.size && !element) paint(); }, 400);
		return _rapierTypedLine(message, {old});
	};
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

let _rapierNoticePressed = -1e4, _rapierNoticeStrip = 0, _rapierNoticeOver = false, _rapierNoticeHeld = false;
function _rapierNoticeRoom(acted = false) {
	if (_rapierNoticeHeld) return;
	const root = document.getElementById('toast-root'), page = document.documentElement, style = page.style;
	const room = root ? [...root.children].reduce((sum, one) => sum + ('stays' in one.dataset ? Math.ceil(one.getBoundingClientRect().height) : 0), 0) : 0, was = parseFloat(style.getPropertyValue('--rapier-page-room')) || 0;
	const say = name => { if (room) style.setProperty(name, room + 'px'); else style.removeProperty(name); };
	const more = room - (parseFloat(style.getPropertyValue('--rapier-notice-room')) || 0), views = more ? [...document.querySelectorAll('[class*="-view__body"]')].filter(one => one.getClientRects().length).map(one => [one, one.scrollTop]) : [];
	say('--rapier-notice-room');
	for (const [one, at] of views) one.scrollTop = at + more;
	if (room === was) { _rapierNoticeOver = false; return; }
	const free = performance.now() - _rapierNoticePressed < 1000 || !document.body.classList.contains('rapier-first-ready') && !page.classList.contains('rapier-draft-start');
	const places = [...document.querySelectorAll('#source-textarea, #editor-blocks, .rapier-notes-scroll')].filter(one => one.getClientRects().length && (root.parentElement === document.body || root.parentElement.contains(one))).map(one => {
		const at = one.scrollTop - (one.id === 'editor-blocks' ? _rapierNoticeStrip : 0); return [one, free && at <= 0 ? 0 : at + room - was]; });
	const short = places.some(([one, at]) => at > one.scrollTop && (one.scrollHeight <= one.clientHeight || at > one.scrollHeight - one.clientHeight + room - was));
	if (!places.length || (_rapierNoticeOver = short && !free && !acted)) return;
	say('--rapier-page-room');
	for (const [one, at] of places) { if (one.id === 'editor-blocks') _rapierNoticeStripIs(one, Math.max(0, -at)); one.scrollTop = Math.max(0, at); }
}
function _rapierNoticeStripIs(host, height) {
	_rapierNoticeStrip = height;
	if (height) host.style.setProperty('--rapier-notice-strip', height + 'px'); else host.style.removeProperty('--rapier-notice-strip');
}
function _rapierWatchNoticeRoom() {
	const root = document.getElementById('toast-root'), host = document.getElementById('editor-blocks'); if (!root || !host) return;
	const look = acted => _rapierNoticeRoom(acted === true), inPage = event => !!event.target.closest?.('#editor-blocks, #source-mode, .rapier-notes-scroll, [class*="-view__body"]');
	for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'touchend', 'touchcancel']) addEventListener(type, event => {
		if (type === 'pointerdown') _rapierNoticeHeld = true;
		else if (_rapierNoticeHeld && !event.touches?.length && (type.startsWith('touch') || event.pointerType === 'mouse')) { _rapierNoticeHeld = false; if (root.contains(event.target)) _rapierNoticePressed = performance.now(); setTimeout(look, 60, inPage(event)); }
	}, {capture: true, passive: true});
	document.addEventListener('beforeinput', event => { if (_rapierNoticeOver && inPage(event)) look(true); }, true);
	host.addEventListener('scrollend', () => { if (_rapierNoticeStrip && host.scrollTop >= _rapierNoticeStrip) { const at = host.scrollTop - _rapierNoticeStrip; _rapierNoticeStripIs(host, 0); host.scrollTop = at; } });
	new MutationObserver(look).observe(root, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'data-early']});
	new ResizeObserver(look).observe(root); look();
}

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
	const row = _rapierProgressOpen({...options, after: 0, still: true});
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

function _rapierProgressTask({label = '', current = null, after = 500, size = 0, signal: callerSignal = null, leaves = false, still = false} = {}) {
	const controller = new AbortController();
	const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal;
	const cancel = () => controller.abort();
	const ahead = size > RAPIER_PROGRESS_AHEAD, opened = performance.now(), delay = ahead ? 0 : Math.max(Number(after) || 0, 500);
	const progress = _rapierProgressOpen({label, after: delay, cancel, leaves, still: still || ahead});
	if (ahead) progress.now();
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
	const end = () => { if (ended) return; ended = true; progress.end(); };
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
