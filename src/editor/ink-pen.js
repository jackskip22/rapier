// SPDX-License-Identifier: AGPL-3.0-only

const _RAPIER_INK_PEN_SELECTOR = '[data-action="ink-pen"]';
const _RAPIER_INK_STRIP_ID = 'ink-strip';

function _rapierInkPenState(host) {
	return host._rapierInkPen || (host._rapierInkPen = { installed: false, down: false, tool: 'pen', hex: '#b32034', width: 9, widthRow: false, stroke: null, live: null, pending: false, scroll: null, swallowClick: false, refused: null, doors: null, frame: 0, cursor: null, colours: false });
}

function _rapierInkPenInstall(doors) {
	const host = _rapierInkHost();
	if (!host || !doors || !doors.spec || !doors.ink || !doors.draw || typeof doors.apply !== 'function') return;
	const state = _rapierInkPenState(host);
	state.doors = doors;
	_rapierInkPenReadPreferences();
	if (state.installed) return;
	state.installed = true;
	host.addEventListener('pointerdown', _rapierInkPenDown, { capture: true });
	host.addEventListener('pointermove', _rapierInkPenMove, { capture: true });
	host.addEventListener('pointerup', _rapierInkPenUp, { capture: true });
	host.addEventListener('pointercancel', _rapierInkPenCancel, { capture: true });
	host.addEventListener('lostpointercapture', _rapierInkPenCancel);
	host.addEventListener('touchstart', _rapierInkPenTouchStart, { capture: true, passive: false });
	host.addEventListener('contextmenu', event => { if (state.down && state.tool !== 'scroll') event.preventDefault(); }, { capture: true });
	host.addEventListener('pointerleave', () => { if (!state.stroke) _rapierInkPenClear(host); });
	host.addEventListener('scroll', () => { if (state.stroke) _rapierInkPenClear(host); }, { passive: true });
	window.addEventListener('blur', () => { _rapierInkPenClear(host); state.scroll = null; });
	window.addEventListener('resize', () => { if (!state.stroke) _rapierInkPenClear(host); });
	window.addEventListener?.('rapier:pencil-action', event => {
		if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) return;
		if (state.doors?.allowed && !state.doors.allowed()) return;
		const act = String(event?.detail?.action || '');
		if (!act) return;
		if (!state.down) _rapierInkPenSet(host, true);
		if (act === 'switchEraser' || act === 'switchPrevious') state.tool = state.tool === 'eraser' ? 'pen' : 'eraser';
		else if (act === 'showColorPalette' || act === 'showContextualPalette') { state.colours = !state.colours; if (state.colours) state.widthRow = false; }
		else if (act === 'showInkAttributes') { state.widthRow = !state.widthRow; if (state.widthRow) state.colours = false; }
		else return;
		_rapierInkPenMode(host);
		_rapierInkPenPaintStrip(document.getElementById(_RAPIER_INK_STRIP_ID), state);
	});
	host.addEventListener('click', _rapierInkPenClick, { capture: true });
	host.addEventListener('touchmove', _rapierInkPenTouch, { capture: true, passive: false });
	document.addEventListener('keydown', _rapierInkPenKey, { capture: true });
	for (const button of document.querySelectorAll(_RAPIER_INK_PEN_SELECTOR)) button.addEventListener('click', _rapierInkPenToggle);
	const strip = document.getElementById(_RAPIER_INK_STRIP_ID);
	for (const field of ['inkColour', 'inkWidth']) RapierPreferences.subscribe(field, () => _rapierInkPenReadPreferences());
	if (strip) {
		strip.addEventListener('mousedown', event => { if (event.target.closest('button')) event.preventDefault(); });
		strip.addEventListener('click', _rapierInkPenStrip);
		strip.addEventListener('input', event => {
			if (event.target.matches('[data-ink-width-input]')) {
				state.width = Math.max(2, Math.min(24, Math.round(Number(event.target.value)) || 9));
				state.doors.setWidth?.(state.width);
				_rapierInkPenPaintStrip(strip, state);
				return;
			}
			if (!event.target.matches('[data-ink-colour-input]')) return;
			state.hex = event.target.value; state.tool = 'pen';
			state.doors.setColour?.(state.hex);
			_rapierInkPenPaintStrip(strip, state);
			_rapierInkPenMode(host);
		});
	}
}

function _rapierInkPenReadPreferences() {
	const state = _rapierInkHost()?._rapierInkPen;
	if (!state?.doors) return;
	const remembered = state.doors.colour?.();
	if (/^#[0-9a-f]{6}$/i.test(remembered || '')) state.hex = remembered.toLowerCase();
	const rememberedWidth = Number(state.doors.width?.());
	if (Number.isInteger(rememberedWidth) && rememberedWidth >= 2 && rememberedWidth <= 24) state.width = rememberedWidth;
	_rapierInkPenPaintStrip(document.getElementById(_RAPIER_INK_STRIP_ID), state);
}

function _rapierInkPenToggle() {
	const host = _rapierInkHost();
	if (host) _rapierInkPenSet(host, !_rapierInkPenState(host).down);
}

function _rapierInkPenMode(host) {
	const state = host._rapierInkPen;
	host.style.touchAction = state.down && state.tool !== 'scroll' ? 'none' : '';
	if (state.down) host.setAttribute('data-rapier-pen', state.tool); else host.removeAttribute('data-rapier-pen');
}

function _rapierInkPenSet(host, down) {
	const state = _rapierInkPenState(host);
	_rapierInkPenClear(host);
	_rapierInkPenDropRefused(host);
	state.scroll = null;
	state.swallowClick = false;
	state.down = !!down;
	if (state.down && host.contains(document.activeElement)) document.activeElement.blur();
	if (!state.down) { state.tool = 'pen'; state.colours = false; state.widthRow = false; }
	_rapierInkPenMode(host);
	for (const button of document.querySelectorAll(_RAPIER_INK_PEN_SELECTOR)) button.setAttribute('aria-pressed', String(state.down));
	const strip = document.getElementById(_RAPIER_INK_STRIP_ID);
	if (strip) {
		strip.classList.toggle('visible', state.down);
		strip.setAttribute('aria-hidden', String(!state.down));
		strip.inert = !state.down;
		_rapierInkPenPaintStrip(strip, state);
	}
}

function _rapierInkPenPaintStrip(strip, state) {
	if (!strip) return;
	for (const button of strip.querySelectorAll('[data-action="ink-colour"]')) button.setAttribute('aria-pressed', String(button.getAttribute('data-value') === state.hex));
	for (const [action, tool] of [['ink-draw', 'pen'], ['ink-eraser', 'eraser'], ['ink-scroll', 'scroll']]) {
		for (const button of strip.querySelectorAll('[data-action="' + action + '"]')) button.setAttribute('aria-pressed', String(state.tool === tool));
	}
	for (const button of strip.querySelectorAll('[data-action="ink-stylus"]')) button.setAttribute('aria-pressed', String(_rapierInkPenStylusOn(state)));
	const colours = strip.querySelector('.ink-strip__colours'), toggle = strip.querySelector('[data-action="ink-palette"]');
	const widthRow = strip.querySelector('.ink-strip__width'), widthToggle = strip.querySelector('[data-action="ink-width"]');
	if (widthRow) {
		widthRow.hidden = !state.widthRow;
		const input = widthRow.querySelector('input'), word = widthRow.querySelector('output');
		if (input) {
			input.value = String(state.width);
			const min = Number(input.min) || 2, max = Number(input.max) || 24;
			input.parentElement.style.setProperty('--seek-frac', String(Math.max(0, Math.min(1, (state.width - min) / (max - min)))));
		}
		if (word) word.textContent = String(state.width);
	}
	if (widthToggle) widthToggle.setAttribute('aria-expanded', String(state.widthRow));
	if (colours) colours.hidden = !state.colours;
	if (toggle) { toggle.setAttribute('aria-expanded', String(state.colours)); toggle.style.setProperty('--ink-colour', state.hex); }
	const custom = strip.querySelector('[data-ink-colour-input]');
	if (custom) custom.value = state.hex;
}

function _rapierInkPenStylusOn(state) {
	const doors = state && state.doors;
	return doors && typeof doors.stylus === 'function' ? doors.stylus() !== false : true;
}

function _rapierInkPenStrip(event) {
	const host = _rapierInkHost();
	const button = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
	if (!host || !button) return;
	const state = _rapierInkPenState(host), action = button.getAttribute('data-action');
	_rapierInkPenClear(host);
	if (action === 'ink-colour') {
		const value = String(button.getAttribute('data-value') || '').toLowerCase();
		if (/^#[0-9a-f]{6}$/.test(value)) { state.hex = value; state.doors.setColour?.(value); }
		state.tool = 'pen';
	} else if (action === 'ink-draw') {
		state.tool = 'pen';
	} else if (action === 'ink-scroll') {
		state.tool = 'scroll';
	} else if (action === 'ink-palette') {
		state.colours = !state.colours;
		if (state.colours) state.widthRow = false;
	} else if (action === 'ink-width') {
		state.widthRow = !state.widthRow;
		if (state.widthRow) state.colours = false;
	} else if (action === 'ink-eraser') {
		state.tool = state.tool === 'eraser' ? 'pen' : 'eraser';
	} else if (action === 'ink-stylus') {
		if (state.doors && typeof state.doors.setStylus === 'function') state.doors.setStylus(!_rapierInkPenStylusOn(state));
	} else if (action === 'ink-done') {
		_rapierInkPenSet(host, false);
		return;
	} else return;
	event.preventDefault();
	_rapierInkPenMode(host);
	_rapierInkPenPaintStrip(button.closest('#' + _RAPIER_INK_STRIP_ID) || document.getElementById(_RAPIER_INK_STRIP_ID), state);
}

function _rapierInkPenKey(event) {
	if (event.key !== 'Escape') return;
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state || !state.down) return;
	event.preventDefault();
	event.stopPropagation();
	_rapierInkPenSet(host, false);
}

function _rapierInkPenInks(state, event) {
	if (state.down) return state.tool !== 'scroll';
	if (event.pointerType !== 'pen') return false;
	return _rapierInkPenStylusOn(state);
}

function _rapierInkPenDown(event) {
	const host = _rapierInkHost();
	if (!host || !host._rapierInkPen || !host._rapierInkPen.doors) return;
	const state = host._rapierInkPen;
	if (event.isPrimary && (state.scroll || (state.stroke && state.stroke.id !== event.pointerId))) { _rapierInkPenClear(host); state.scroll = null; }
	if (state.stroke && state.stroke.type === 'touch' && !event.isPrimary && event.pointerType === 'touch') {
		const first = state.stroke.id, last = state.stroke.points.at(-1);
		_rapierInkPenClear(host);
		state.scroll = { ys: new Map([[first, last.y], [event.pointerId, event.clientY]]) };
		state.swallowClick = true;
		try { host.setPointerCapture(first); host.setPointerCapture(event.pointerId); } catch (_) {}
		event.preventDefault();
		event.stopPropagation();
		return;
	}
	if (state.scroll) { if (event.pointerType === 'touch') state.scroll.ys.set(event.pointerId, event.clientY); return; }
	if (state.down && state.tool === 'scroll' && event.pointerType !== 'touch' && event.button === 0) {
		state.scroll = { ys: new Map([[event.pointerId, event.clientY]]) };
		state.swallowClick = true;
		try { host.setPointerCapture(event.pointerId); } catch (_) {}
		event.preventDefault(); event.stopPropagation(); return;
	}
	if (!_rapierInkPenInks(state, event) || !event.isPrimary || (event.button !== 0 && !(event.pointerType === 'pen' && event.button === 5)) || state.stroke) return;
	const target = event.target;
	const refused = state.down ? '.rapier-ink-layer' : 'button, input, textarea, select, a[href], .rapier-image-tools, .rapier-ink-layer';
	if (target && target.closest && target.closest(refused)) return;
	_rapierInkPenClear(host);
	_rapierInkPenDropRefused(host);
	state.stroke = { id: event.pointerId, type: event.pointerType, points: [{ x: event.clientX, y: event.clientY }], target, moved: false, erase: _rapierInkPenErases(state, event) };
	state.pending = true;
	try { host.setPointerCapture(event.pointerId); } catch (_) {}
	event.preventDefault();
	event.stopPropagation();
	if (state.stroke.erase) { state.cursor = { x: event.clientX, y: event.clientY }; _rapierInkPenTrace(host); return; }
	_rapierInkPenTrace(host);
}

function _rapierInkPenErases(state, event) {
	return state.tool === 'eraser' || (event.pointerType === 'pen' && ((event.buttons & 34) !== 0 || event.button === 5));
}

function _rapierInkPenLive(host) {
	const state = host._rapierInkPen, layer = _rapierInkLayerOf(host);
	if (!layer) return null;
	if (!state.live) {
		state.live = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		state.live.setAttribute('data-ink-live', '1');
		state.live.setAttribute('class', 'rapier-ink-piece');
		layer.appendChild(state.live);
	}
	if (state.live.parentNode !== layer) layer.appendChild(state.live);
	const rect = host.getBoundingClientRect(), origin = layer.getBoundingClientRect();
	state.live.style.left = (rect.left - origin.left) + 'px';
	state.live.style.top = (rect.top - origin.top) + 'px';
	state.live.style.width = Math.max(1, host.clientWidth) + 'px';
	state.live.style.height = Math.max(1, host.clientHeight) + 'px';
	state.live.style.setProperty('--md-ink', state.hex);
	state.live.style.setProperty('--md-ink-dark', state.doors.dark ? state.doors.dark(state.hex) : state.hex);
	return { svg: state.live, rect };
}

function _rapierInkPenTouchStart(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state || !state.down || state.tool === 'scroll' || !event.cancelable) return;
	event.preventDefault();
}

function _rapierInkPenTouch(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (state && (state.pending || state.scroll) && event.cancelable) event.preventDefault();
}

function _rapierInkPenMove(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state) return;
	if (state.scroll) {
		if (!state.scroll.ys.has(event.pointerId)) return;
		const before = _rapierInkPenMean(state.scroll.ys);
		state.scroll.ys.set(event.pointerId, event.clientY);
		host.scrollTop -= _rapierInkPenMean(state.scroll.ys) - before;
		event.preventDefault();
		event.stopPropagation();
		return;
	}
	if (!state.stroke || event.pointerId !== state.stroke.id) {
		const hovering = event.pointerType === 'pen' && !state.stroke && (event.buttons & 1) === 0 && _rapierInkPenInks(state, event);
		if (hovering || (state.down && state.tool === 'eraser' && event.pointerType !== 'touch')) {
			state.cursor = { x: event.clientX, y: event.clientY, erase: _rapierInkPenErases(state, event), target: event.target }; _rapierInkPenTrace(host);
		}
		return;
	}
	const events = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
	for (const e of events.length ? events : [event]) state.stroke.points.push({ x: e.clientX, y: e.clientY });
	state.cursor = { x: event.clientX, y: event.clientY };
	const em = state.stroke.em || (state.stroke.em = _rapierInkPenEm(state.stroke.target));
	if (!state.stroke.moved && state.doors.ink.strokeLength(state.stroke.points) >= state.doors.ink.INK_EM.dot * em) state.stroke.moved = true;
	event.preventDefault();
	event.stopPropagation();
	_rapierInkPenTrace(host);
}

function _rapierInkPenMean(ys) {
	let sum = 0, n = 0;
	for (const y of ys.values()) { sum += y; n++; }
	return n ? sum / n : 0;
}

function _rapierInkPenEm(target) {
	const element = target && target.nodeType === 1 ? target : (target && target.parentElement);
	const wrapper = element && element.closest ? element.closest('.block-wrapper') : null;
	let text = null;
	if (wrapper) {
		const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			if (node.nodeValue.trim() && node.parentElement && !node.parentElement.closest('.rapier-ink-layer, button, script, style')) { text = node; break; }
		}
	}
	const source = text ? text.parentElement : element;
	return (source && parseFloat(getComputedStyle(source).fontSize)) || 16;
}

function _rapierInkPenTrace(host) {
	const state = host._rapierInkPen;
	if (state.frame) return;
	state.frame = requestAnimationFrame(() => {
		state.frame = 0;
		if (!state.stroke && !state.cursor) return;
		const live = _rapierInkPenLive(host);
		if (!live) return;
		const { svg, rect } = live, ns = 'http://www.w3.org/2000/svg';
		svg.replaceChildren();
		if (state.stroke ? state.stroke.erase : state.cursor.erase) {
			const point = state.cursor || state.stroke.points.at(-1), radius = 8;
			const ranges = _rapierInkPenEraseRanges(host, state.stroke?.points || [point], state.doors, radius);
			for (const piece of _rapierInkLayerOf(host).children) {
				if (piece._rapierInkSpan) piece.toggleAttribute('data-ink-erasing', ranges.marks.includes(piece._rapierInkSpan) || ranges.marks.includes(piece._rapierInkEndSpan));
			}
			for (const range of ranges) for (const box of range.getClientRects()) {
				const preview = document.createElementNS(ns, 'rect');
				preview.setAttribute('x', box.left - rect.left); preview.setAttribute('y', box.top - rect.top);
				preview.setAttribute('width', box.width); preview.setAttribute('height', box.height);
				preview.setAttribute('class', 'ink-erase-preview'); svg.appendChild(preview);
			}
			const cursor = document.createElementNS(ns, 'circle');
			cursor.setAttribute('cx', point.x - rect.left); cursor.setAttribute('cy', point.y - rect.top);
			cursor.setAttribute('r', radius); cursor.setAttribute('class', 'ink-erase-cursor'); svg.appendChild(cursor);
		} else if (!state.stroke) {
			const nib = document.createElementNS(ns, 'circle');
			nib.setAttribute('cx', state.cursor.x - rect.left); nib.setAttribute('cy', state.cursor.y - rect.top);
			nib.setAttribute('r', Math.max(1.5, .055 * _rapierInkPenEm(state.cursor.target))); nib.setAttribute('class', 'ink-hover-nib'); svg.appendChild(nib);
		} else {
			const path = document.createElementNS(ns, 'path');
			path.setAttribute('d', state.doors.draw.inkPath(state.stroke.points.map(p => ({ x: p.x - rect.left, y: p.y - rect.top })), .11 * (state.stroke.em || _rapierInkPenEm(state.stroke.target)) * state.width / 9, false));
			svg.appendChild(path);
		}
	});
}

function _rapierInkPenCancel(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state) return;
	if (state.scroll) { state.scroll.ys.delete(event.pointerId); if (!state.scroll.ys.size) state.scroll = null; return; }
	if (!state.stroke || event.pointerId !== state.stroke.id) return;
	_rapierInkPenClear(host);
}

function _rapierInkPenClear(host) {
	const state = host._rapierInkPen;
	if (state.frame) cancelAnimationFrame(state.frame);
	state.frame = 0; state.cursor = null;
	const id = state.stroke?.id;
	for (const piece of _rapierInkLayerOf(host)?.querySelectorAll('[data-ink-erasing]') || []) piece.removeAttribute('data-ink-erasing');
	if (state.live && state.live.parentNode) state.live.parentNode.removeChild(state.live);
	state.live = null; state.stroke = null; state.pending = false;
	if (id != null) { try { host.releasePointerCapture(id); } catch (_) {} }
	_rapierInkPenMode(host);
}

function _rapierInkPenClick(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state || !state.swallowClick) return;
	state.swallowClick = false;
	event.preventDefault();
	event.stopPropagation();
}

function _rapierInkPenCarries(wrapper) {
	return typeof _rapierWrappersCanTakeMark !== 'function' || _rapierWrappersCanTakeMark([wrapper]);
}

function _rapierInkPenWords(live) {
	const lines = [], words = [];
	const merge = (list, r) => {
		const middle = r.top + r.height / 2;
		const line = list.find(l => middle > l.y && middle < l.y + l.height);
		if (!line) { list.push({ x: r.left, y: r.top, width: r.width, height: r.height }); return; }
		const right = Math.max(line.x + line.width, r.right), bottom = Math.max(line.y + line.height, r.bottom);
		line.x = Math.min(line.x, r.left); line.y = Math.min(line.y, r.top); line.width = right - line.x; line.height = bottom - line.y;
	};
	const walker = document.createTreeWalker(live, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const parent = node.parentElement;
		if (!parent || parent.closest('.rapier-ink-layer, script, style, pre, code, button, summary, .callout__label, .footnote-ref, .footnote-backref, .section-fold-btn')) continue;
		const group = parent.closest('td, th');
		const text = node.nodeValue;
		const pattern = /\S+/g;
		let match;
		while ((match = pattern.exec(text))) {
			const range = document.createRange();
			range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
			const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
			if (!rects.length) continue;
			for (const r of rects) merge(lines, r);
			const r = rects[0];
			const box = rects.length === 1 ? { x: r.left, y: r.top, width: r.width, height: r.height }
				: { x: Math.min(...rects.map(q => q.left)), y: Math.min(...rects.map(q => q.top)), width: Math.max(...rects.map(q => q.right)) - Math.min(...rects.map(q => q.left)), height: Math.max(...rects.map(q => q.bottom)) - Math.min(...rects.map(q => q.top)) };
			words.push({ box, start: words.length, end: words.length + 1, node, offset: match.index, length: match[0].length, group });
		}
	}
	return { lines: lines.sort((a, b) => a.y - b.y || a.x - b.x), words };
}

function _rapierInkPenSelect(range) {
	const selection = window.getSelection();
	selection.removeAllRanges();
	selection.addRange(range);
	return selection;
}

function _rapierInkPenArrow(host, points, doors, em, hex, width) {
	if (typeof doors.applyArrow !== 'function') return null;
	const stroke = doors.ink.bounds(points), words = [];
	const apart = box => box.right < stroke.x || box.left > stroke.x + stroke.width || box.bottom < stroke.y || box.top > stroke.y + stroke.height;
	for (const wrapper of host.querySelectorAll('.block-wrapper')) {
		if (apart(wrapper.getBoundingClientRect())) continue;
		const live = doors.liveOf ? doors.liveOf(wrapper) : wrapper;
		if (!live || !_rapierInkPenCarries(wrapper) || apart(live.getBoundingClientRect())) continue;
		words.push(..._rapierInkPenWords(live).words);
	}
	const arrow = doors.ink.arrowStroke(points, words, em);
	if (!arrow) return null;
	const rangeOf = word => {
		const range = document.createRange();
		range.setStart(word.node, word.offset); range.setEnd(word.node, word.offset + word.length);
		return range;
	};
	const frame = doors.ink.bounds(arrow.points), encoded = doors.ink.encodeStroke(arrow.points, arrow.points[0], frame, em);
	return { tail: rangeOf(arrow.tail), head: rangeOf(arrow.head), mark: { hex, width, ...encoded } };
}

function _rapierInkSourceRanges(ranges) {
	if (!Array.isArray(ranges) || !ranges.length) return null;
	const locations = [], wrappers = new Set();
	for (const range of ranges) {
		if (!range || range.collapsed) return null;
		const wrapper = _blockWrapperOf(range.startContainer), live = wrapper && _liveBlockEl(wrapper);
		if (!live || !_nodeInside(live, range.startContainer) || !_nodeInside(live, range.endContainer)) return null;
		locations.push({ wrapper, start: _charOffsetForRangePoint(live, range.startContainer, range.startOffset),
			end: _charOffsetForRangePoint(live, range.endContainer, range.endOffset),
			first: { node: range.startContainer, offset: range.startOffset }, last: { node: range.endContainer, offset: range.endOffset } });
		wrappers.add(wrapper);
	}
	for (const wrapper of wrappers) {
		const live = _liveBlockEl(wrapper);
		if (wrapper.classList.contains('block-wrapper--editing') && live && live._rapierCheckpointFresh === false) _rapierCheckpointEdit(live);
	}
	if (!_rapierSettlePendingDocumentChange()) return null;
	const source = _rapierSourceText(), spans = _rapierExcerptCanonicalBlockSpans(), resolved = [];
	for (const location of locations) {
		const { wrapper } = location, block = _rapierBoundBlock(wrapper), live = _liveBlockEl(wrapper);
		const span = block && spans.get(Number(block.id));
		if (!span || !live || source.slice(span.start, span.end) !== String(block.raw || '') || _rapierLiveRawForWrapper(wrapper) !== block.raw) return null;
		const point = (held, offset, next) => held.node.nodeType === Node.TEXT_NODE && _nodeInside(live, held.node)
			? held : _rapierPointForTextOffset(live, offset, next);
		const first = point(location.first, location.start, true), last = point(location.last, location.end, false);
		if (!first || !last) return null;
		const exact = block.dirty ? Object.assign({}, block, { dirty: false }) : block;
		const start = _rapierRenderedBoundaryToCanonical(wrapper, exact, first.node, first.offset, span, true);
		const end = _rapierRenderedBoundaryToCanonical(wrapper, exact, last.node, last.offset, span, true);
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) return null;
		resolved.push({ start, end, block, wrapper, span });
	}
	return { source, ranges: resolved, spans };
}

function _rapierInkPenEraseWords(span) {
	const nodes = [], words = [], walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
	let text = '';
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.parentElement?.closest('.rapier-ink-layer, script, style')) continue;
		nodes.push({ node, start: text.length, end: text.length + node.nodeValue.length });
		text += node.nodeValue.replace(/\u2060/g, '\n');
	}
	let first = 0, last = 0;
	for (const match of text.matchAll(/\S+/g)) {
		const end = match.index + match[0].length;
		while (first < nodes.length && nodes[first].end <= match.index) first++;
		last = Math.max(last, first);
		while (last + 1 < nodes.length && nodes[last].end < end) last++;
		if (!nodes[first] || !nodes[last]) continue;
		const range = document.createRange();
		range.setStart(nodes[first].node, match.index - nodes[first].start);
		range.setEnd(nodes[last].node, end - nodes[last].start);
		const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 && r.height > 0);
		if (rects.length) words.push({ range, rects });
	}
	return words;
}

function _rapierInkPenPathHitsRect(points, rect, slack) {
	const low = [rect.left - slack, rect.top - slack], high = [rect.right + slack, rect.bottom + slack];
	for (let i = 0; i < points.length; i++) {
		const a = points[Math.max(0, i - 1)], b = points[i];
		const from = [a.x, a.y], to = [b.x, b.y];
		let enter = 0, leave = 1;
		for (let axis = 0; axis < 2 && enter <= leave; axis++) {
			const delta = to[axis] - from[axis];
			if (!delta) { if (from[axis] < low[axis] || from[axis] > high[axis]) enter = 2; continue; }
			const p = (low[axis] - from[axis]) / delta, q = (high[axis] - from[axis]) / delta;
			enter = Math.max(enter, Math.min(p, q)); leave = Math.min(leave, Math.max(p, q));
		}
		if (enter <= leave) return true;
	}
	return false;
}

function _rapierInkPenHitsPiece(points, piece, slack) {
	const rect = piece.getBoundingClientRect();
	if (!_rapierInkPenPathHitsRect(points, rect, slack)) return false;
	const line = piece._rapierInkPoints, origin = piece._rapierInkOrigin;
	if (!line?.length || !origin) return false;
	const dx = rect.left - origin.x, dy = rect.top - origin.y, reach = slack + (piece._rapierInkWidth || 0) / 2;
	const distance = (p, a, b) => {
		const vx = b.x - a.x, vy = b.y - a.y, length = vx * vx + vy * vy;
		const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / length)) : 0;
		return Math.hypot(p.x - a.x - t * vx, p.y - a.y - t * vy);
	};
	const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
	for (let i = 0; i < points.length; i++) {
		const a = points[Math.max(0, i - 1)], b = points[i];
		for (let j = 0; j < line.length; j++) {
			const c = { x: line[Math.max(0, j - 1)].x + dx, y: line[Math.max(0, j - 1)].y + dy };
			const d = { x: line[j].x + dx, y: line[j].y + dy };
			if (Math.max(a.x, b.x) + reach < Math.min(c.x, d.x) || Math.min(a.x, b.x) - reach > Math.max(c.x, d.x) ||
				Math.max(a.y, b.y) + reach < Math.min(c.y, d.y) || Math.min(a.y, b.y) - reach > Math.max(c.y, d.y)) continue;
			if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0 ||
				Math.min(distance(a, c, d), distance(b, c, d), distance(c, a, b), distance(d, a, b)) <= reach) return true;
		}
	}
	return false;
}

function _rapierInkPenEraseRanges(host, points, doors, slack) {
	const ranges = [], pieces = Array.from(_rapierInkLayerOf(host)?.children || []);
	ranges.marks = [];
	for (const span of host.querySelectorAll(doors.draw.SPAN_SELECTOR)) {
		const wrapper = span.closest('.block-wrapper'), live = wrapper && (doors.liveOf ? doors.liveOf(wrapper) : wrapper);
		if (!live || !live.contains(span)) continue;
		const mark = doors.spec.parseInkBody(span.getAttribute('data-rapier-ink'));
		if (!mark) continue;
		const words = _rapierInkPenEraseWords(span);
		if (!words.length) continue;
		const hits = words.filter(word => word.rects.some(rect => _rapierInkPenPathHitsRect(points, rect, slack)));
		const pieceHit = () => pieces.some(piece => piece._rapierInkSpan === span && _rapierInkPenHitsPiece(points, piece, slack));
		if (mark.kind === 'free' || mark.kind === 'arrow' || mark.kind === 'end') {
			if (mark.kind === 'free' ? !pieceHit() : !hits.length && !pieceHit()) continue;
			ranges.marks.push(span);
			const range = words[0].range.cloneRange(), end = words.at(-1).range;
			range.setEnd(end.endContainer, end.endOffset); ranges.push(range);
		} else if (hits.length) {
			ranges.marks.push(span);
			for (const word of hits) ranges.push(word.range);
		} else if (pieceHit()) {
			let nearest = null, distance = Infinity;
			for (const word of words) for (const rect of word.rects) for (const point of points) {
				const dx = Math.max(rect.left - point.x, 0, point.x - rect.right), dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
				if (dx * dx + dy * dy < distance) { nearest = word; distance = dx * dx + dy * dy; }
			}
			if (nearest) { ranges.push(nearest.range); ranges.marks.push(span); }
		}
	}
	for (const span of ranges.marks.slice()) {
		const mark = doors.spec.parseInkBody(span.getAttribute('data-rapier-ink'));
		if (mark?.id == null) continue;
		for (const other of host.querySelectorAll(doors.draw.SPAN_SELECTOR)) {
			if (ranges.marks.includes(other)) continue;
			if (doors.spec.parseInkBody(other.getAttribute('data-rapier-ink'))?.id !== mark.id) continue;
			const range = document.createRange(); range.selectNodeContents(other);
			ranges.push(range); ranges.marks.push(other);
		}
	}
	return ranges;
}

function _rapierInkPenLand(host, state, stroke, doors, set, kind, tailOnly, em) {
	const { spec, ink } = doors, points = stroke.points, b = ink.bounds(points), { words } = set;
	let anchor = ink.anchorStroke(tailOnly ? [points[0]] : points, kind, words, em);
	if (!anchor && kind !== 'free') { kind = 'free'; anchor = ink.anchorStroke(points, kind, words, em); }
	if (!anchor) return false;
	const unit = em / 100;
	const attempt = (from, to, quiet) => {
		const chosen = words.slice(from, to);
		if (!chosen.length || chosen.some(w => w.group !== chosen[0].group)) return false;
		const frame = from === anchor.start && to === anchor.end ? anchor.frame : ink.unionBox(chosen.map(w => w.box));
		const at = kind === 'bracket' || kind === 'free' ? [Math.round((b.x - frame.x) * 100 / em), Math.round((b.y - frame.y) * 100 / em)] : null;
		let origin, size;
		if (kind === 'free') { origin = { x: frame.x + at[0] * unit, y: frame.y + at[1] * unit }; size = { width: b.width, height: b.height }; }
		else if (kind === 'bracket') { origin = { x: frame.x + at[0] * unit, y: frame.y + at[1] * unit }; size = frame; }
		else { origin = { x: frame.x, y: frame.y }; size = frame; }
		const encoded = ink.encodeStroke(points, origin, size, em);
		let opener;
		try { opener = spec.formatInkOpen({ kind, hex: state.hex, width: state.width, box: encoded.box, at, path: encoded.path }); }
		catch (_) { return false; }
		const range = document.createRange();
		range.setStart(words[from].node, words[from].offset);
		range.setEnd(words[to - 1].node, words[to - 1].offset + words[to - 1].length);
		const selection = _rapierInkPenSelect(range);
		let applied = false;
		try { applied = doors.apply(opener, quiet); } catch (_) { applied = false; }
		try { selection.removeAllRanges(); } catch (_) {}
		return applied;
	};
	let applied = attempt(anchor.start, anchor.end, true);
	for (let k = 1; !applied && k < anchor.end - anchor.start && k <= 20; k++) {
		applied = attempt(anchor.start, anchor.end - k, true) || attempt(anchor.start + k, anchor.end, true);
	}
	return applied || attempt(anchor.start, anchor.end, false);
}

function _rapierInkPenRefuse(host, state, stroke, doors) {
	const live = _rapierInkPenLive(host);
	if (live) {
		const em = stroke.em || _rapierInkPenEm(stroke.target);
		const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		path.setAttribute('d', doors.draw.inkPath(stroke.points.map(p => ({ x: p.x - live.rect.left, y: p.y - live.rect.top })), .11 * em * state.width / 9, true));
		live.svg.replaceChildren(path);
		live.svg.setAttribute('data-ink-refused', '1');
		state.refused = live.svg; state.live = null;
	}
	if (typeof doors.say === 'function') doors.say('this stroke could not be saved, so it only stays on the screen');
	return false;
}

function _rapierInkPenDropRefused(host) {
	const state = host._rapierInkPen;
	if (state.refused && state.refused.parentNode) state.refused.parentNode.removeChild(state.refused);
	state.refused = null;
}

function _rapierInkPenUp(event) {
	const host = _rapierInkHost();
	const state = host && host._rapierInkPen;
	if (!state) return;
	if (state.scroll) { state.scroll.ys.delete(event.pointerId); if (!state.scroll.ys.size) state.scroll = null; event.preventDefault(); event.stopPropagation(); return; }
	if (!state.stroke || event.pointerId !== state.stroke.id) return;
	const stroke = state.stroke, doors = state.doors;
	_rapierInkPenClear(host);
	try { host.releasePointerCapture(event.pointerId); } catch (_) {}
	const { spec, ink, draw } = doors;
	const points = stroke.points;
	if (event.clientX !== points.at(-1).x || event.clientY !== points.at(-1).y) points.push({ x: event.clientX, y: event.clientY });
	const b = ink.bounds(points);
	if (stroke.erase) {
		event.preventDefault();
		event.stopPropagation();
		state.swallowClick = true;
		if (typeof doors.erase !== 'function') return false;
		const visited = points.concat({ x: event.clientX, y: event.clientY });
		const ranges = _rapierInkPenEraseRanges(host, visited, doors, 8);
		if (!ranges.length) return false;
		try { return Promise.resolve(doors.erase(ranges, ranges.marks)).catch(() => false); } catch (_) { return false; }
	}
	if (!stroke.moved && !state.down) {
		try {
			const p = points.at(-1);
			const caret = document.caretPositionFromPoint?.(p.x, p.y);
			if (caret?.offsetNode) {
				const range = document.createRange();
				range.setStart(caret.offsetNode, caret.offset);
				range.collapse(true);
				_rapierInkPenSelect(range);
			}
		} catch (_) {}
		return;
	}
	event.preventDefault();
	event.stopPropagation();
	state.swallowClick = true;
	setTimeout(() => { state.swallowClick = false; }, 700);
	const commit = async () => {
		const candidates = [];
		const at = stroke.target && stroke.target.closest ? stroke.target.closest('.block-wrapper') : null;
		if (at) candidates.push(at);
		const middle = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
		const under = middle && middle.closest ? middle.closest('.block-wrapper') : null;
		if (under && !candidates.includes(under)) candidates.push(under);
		const near = [];
		for (const block of host.querySelectorAll('.block-wrapper')) {
			if (candidates.includes(block)) continue;
			const box = block.getBoundingClientRect();
			if (!box.height) continue;
			near.push({ block, d: Math.hypot(Math.max(box.left - b.x, 0, b.x - box.right), Math.max(box.top - b.y, 0, b.y - box.bottom)) });
		}
		near.sort((x, y) => x.d - y.d);
		for (const item of near) candidates.push(item.block);
		const sets = [];
		for (const candidate of candidates) {
			if (sets.length >= 6) break;
			const holder = doors.liveOf ? doors.liveOf(candidate) : candidate;
			if (!holder || !_rapierInkPenCarries(candidate)) continue;
			const found = _rapierInkPenWords(holder);
			if (found.words.length) sets.push(found);
		}
		if (!sets.length) return _rapierInkPenRefuse(host, state, stroke, doors);
		const em = parseFloat(getComputedStyle(sets[0].words[0].node.parentElement || host).fontSize) || 16;
		if (!state.down && ink.strokeLength(points) < ink.INK_EM.dot * em) return;
		let kind = ink.classifyStroke(points, sets[0].lines, em);
		const arrow = kind === 'strike' || kind === 'under' || kind === 'ring' ? null : _rapierInkPenArrow(host, points, doors, em, state.hex, state.width);
		let tailOnly = false;
		if (arrow) {
			let applied = false;
			try { applied = await doors.applyArrow(arrow.tail, arrow.head, arrow.mark); } catch (_) { applied = false; }
			if (applied) return applied;
			kind = 'free'; tailOnly = true;
		}
		for (const set of sets) {
			let applied = false;
			try { applied = await _rapierInkPenLand(host, state, stroke, doors, set, kind, tailOnly, em); } catch (_) { applied = false; }
			if (applied) return applied;
			kind = 'free'; tailOnly = false;
		}
		return _rapierInkPenRefuse(host, state, stroke, doors);
	};
	if (doors.allowed && !doors.allowed() && typeof doors.settled === 'function') return doors.settled().then(open => open ? commit() : false, () => false);
	return commit();
}

function _rapierApplyInk(opener, quiet = false) {
	if (_rapierUserMutationBlocked(!quiet)) return false;
	const spec = globalThis.RapierMarkdownSpec;
	if (!spec || !spec.parseInkOpen(opener)) return false;
	const selection = window.getSelection && window.getSelection();
	if (!selection || selection.isCollapsed) return false;
	const refusal = _rapierFormatRefusal(selection.rangeCount ? selection.getRangeAt(0) : null);
	if (refusal) { if (!quiet) showToast(refusal, 'info'); return false; }
	const context = _rapierSelectionContext(selection);
	if (!context || context.wrappers.length !== 1) return false;
	for (const wrapper of context.wrappers) {
		const live = _liveBlockEl(wrapper);
		if (wrapper.classList.contains('block-wrapper--editing') && live && live._rapierCheckpointFresh === false) _rapierCheckpointEdit(live);
		const bound = _rapierBoundBlock(wrapper);
		if (!bound || (_blockUsesRawEditor(bound.raw) && !wrapper.classList.contains('block-wrapper--editing'))) return false;
	}
	const wrappers = context.wrappers.filter(wrapper => wrapper && wrapper.isConnected);
	const state = wrappers.length === 1 ? _rapierFormatSnapshot(selection, wrappers) : null;
	if (!state || !_rapierFormatCanTake(state)) return false;
	const segments = _rapierHighlightSegments(state);
	if (!segments || segments.length !== 1 || segments[0].start >= segments[0].end) return false;
	const before = String(state.blocksBefore[0].raw || '');
	const planned = segments[0].cells
		? _rapierPlanTableCells(before, segments[0].cells.slice(0, 1), (cell, words, start, end) => _rapierPlanExactSourceInk(cell, words, opener, start, end))
		: _rapierPlanExactSourceInk(before, segments[0].selected, opener, segments[0].start, segments[0].end);
	if (planned == null) { if (!quiet) showToast('Can’t mark these words.', 'error'); return false; }
	const changed = _rapierApplyRawRange(state, [planned], { keepEditing: true, segments });
	requestAnimationFrame(refreshFormatToolbar);
	return changed;
}

async function _rapierApplyInkArrow(tailRange, headRange, mark) {
	if (_rapierUserMutationBlocked()) return false;
	if (_rapierFormatRefusal(tailRange) || _rapierFormatRefusal(headRange)) return false;
	const spec = globalThis.RapierMarkdownSpec, captured = _rapierInkSourceRanges([tailRange, headRange]);
	if (!spec || !captured) return false;
	const [tail, head] = captured.ranges, source = captured.source;
	if (tail.start < head.end && tail.end > head.start) return false;
	const runs = spec.pairInkSpans(source).runs;
	if (runs.some(run => [tail, head].some(range => range.start < run.end && range.end > run.start))) return false;
	const used = new Set(spec.scanInkMarkers(source).filter(m => m.mark?.id != null).map(m => m.mark.id));
	let id = 1;
	while (used.has(id)) id++;
	let opener, end;
	try { opener = spec.formatInkOpen({ ...mark, kind: 'arrow', id }); end = spec.formatInkOpen({ kind: 'end', id }); }
	catch (_) { return false; }
	const splices = [[tail, opener], [head, end]].flatMap(([range, open]) => [
		{ pos: range.end, removed: '', inserted: spec.INK_CLOSE }, { pos: range.start, removed: '', inserted: open },
	]).sort((a, b) => b.pos - a.pos);
	const viewport = _rapierCaptureEditorViewport();
	try { return !!await _rapierApplyCanonicalSplices(splices, { operation: 'document.ink', selectionBefore: { start: tail.start, end: tail.end } }); }
	finally { _rapierRestoreEditorViewport(viewport); }
}

async function _rapierRemoveInk(ranges, marks = null) {
	if (_rapierUserMutationBlocked()) return false;
	const spec = globalThis.RapierMarkdownSpec;
	if (!spec) return false;
	const identities = [];
	if (marks != null) {
		if (!Array.isArray(marks) || !marks.length) return false;
		for (const mark of new Set(marks)) {
			const wrapper = _blockWrapperOf(mark), live = wrapper && _liveBlockEl(wrapper);
			if (!live || !live.contains(mark)) return false;
			const spans = Array.from(live.querySelectorAll('span[data-rapier-ink]'));
			const index = spans.indexOf(mark);
			if (index < 0) return false;
			identities.push({wrapper, index, body: mark.getAttribute('data-rapier-ink')});
		}
	}
	const capture = _rapierInkSourceRanges(ranges);
	if (!capture) return false;
	const { source, spans } = capture, paired = spec.pairInkMarkers(source, _rapierInkSourceMarkers(source));
	const requested = marks == null ? null : new Set();
	for (const wrapper of new Set(identities.map(identity => identity.wrapper))) {
		const block = _rapierBoundBlock(wrapper), live = _liveBlockEl(wrapper), span = block && spans.get(Number(block.id));
		if (!span || !live || source.slice(span.start, span.end) !== block.raw) return false;
		const raw = block.raw, local = spec.pairInkSpans(raw, _rapierInkSourceMarkers(raw)).runs;
		const bodies = local.map(run => spec.inkOpenBody(raw.slice(run.start, run.innerStart)));
		const projected = _rapierRenderedInkProbe(raw)?.runs.map(run => run.body);
		const shown = Array.from(live.querySelectorAll('span[data-rapier-ink]'), mark => mark.getAttribute('data-rapier-ink'));
		if (JSON.stringify(bodies) !== JSON.stringify(projected) || JSON.stringify(bodies) !== JSON.stringify(shown)) return false;
		for (const identity of identities.filter(identity => identity.wrapper === wrapper)) {
			if (bodies[identity.index] !== identity.body) return false;
			requested.add(span.start + local[identity.index].start);
		}
	}
	const touched = new Set(paired.runs.filter(run => requested ? requested.has(run.start)
		: capture.ranges.some(hit => hit.start < run.innerEnd && hit.end > run.innerStart)).map(run => run.start));
	for (const arrow of paired.arrows) if (touched.has(arrow.tail.start) || touched.has(arrow.head.start)) {
		touched.add(arrow.tail.start); touched.add(arrow.head.start);
	}
	if (!touched.size) return false;
	const selected = paired.runs.filter(run => touched.has(run.start)), splices = [];
	let plannedRuns = 0;
	for (const block of rapier.document.blocks) {
		const span = spans.get(Number(block.id));
		if (!span) continue;
		const jobs = selected.filter(run => run.start >= span.start && run.end <= span.end).map(run => ({
			start: run.start - span.start, end: run.end - span.start,
			innerStart: run.innerStart - span.start, innerEnd: run.innerEnd - span.start,
			whole: run.mark.kind === 'free' || run.mark.kind === 'arrow' || run.mark.kind === 'end',
		}));
		if (!jobs.length) continue;
		const raw = String(block.raw || '');
		if (source.slice(span.start, span.end) !== raw) return false;
		const hits = capture.ranges.filter(hit => hit.start < span.end && hit.end > span.start)
			.map(hit => ({ start: hit.start - span.start, end: hit.end - span.start }));
		const plan = _rapierPlanExactSourceInkRemoval(raw, jobs, hits);
		if (!plan) return false;
		for (const splice of plan.splices) splices.push({ ...splice, pos: span.start + splice.pos });
		plannedRuns += jobs.length;
	}
	if (plannedRuns !== selected.length || !splices.length || _rapierSourceText() !== source) return false;
	splices.sort((a, b) => b.pos - a.pos || b.removed.length - a.removed.length);
	const first = capture.ranges[0], caret = _rapierTransformSourceOffset(first.start, splices);
	if (caret == null) return false;
	const viewport = _rapierCaptureEditorViewport();
	try {
		return !!await _rapierApplyCanonicalSplices(splices, {
			operation: 'document.ink-erase',
			selectionBefore: { start: first.start, end: first.end }, selectionAfter: { start: caret, end: caret },
		});
	} finally { _rapierRestoreEditorViewport(viewport); requestAnimationFrame(refreshFormatToolbar); }
}

function _rapierPlanExactSourceInk(raw, selectedText, opener, targetStart, targetEnd) {
	const source = String(raw || ''), spec = globalThis.RapierMarkdownSpec;
	let selected = String(selectedText || '').replace(/\u2060/g, '\n');
	const leading = /^\n+/.exec(selected);
	if (leading) { selected = selected.slice(leading[0].length); targetStart += leading[0].length; }
	const trailing = /\n+$/.exec(selected);
	if (trailing) { selected = selected.slice(0, -trailing[0].length); targetEnd -= trailing[0].length; }
	if (!selected || targetEnd <= targetStart || !spec.parseInkOpen(opener)) return null;
	if (spec.hasInkMarker(selected)) return null;
	const markers = spec.scanInkMarkers(source);
	const map = [];
	let stripped = '', cursor = 0;
	const take = (from, to) => { for (let index = from; index < to; index++) { map.push(index); stripped += source[index]; } };
	for (const marker of markers) { if (marker.start < cursor) continue; take(cursor, marker.start); cursor = marker.end; }
	take(cursor, source.length);
	map.push(source.length);
	const runs = spec.pairInkSpans(source).runs;
	const before = _rapierRenderedInkProbe(source);
	const semantics = _rapierOtherSemanticsFingerprint(source, 'ink');
	if (!before || before.text.slice(targetStart, targetEnd) !== selected || semantics == null) return null;
	const fingerprint = rows => JSON.stringify(rows.map(run => [run.start, run.end, run.body]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2])));
	const wanted = fingerprint([...before.runs, {start: targetStart, end: targetEnd, body: spec.inkOpenBody(opener)}]);
	const visibleAt = at => {
		let low = 0, high = map.length;
		while (low < high) { const mid = (low + high) >> 1; if (map[mid] < at) low = mid + 1; else high = mid; }
		return low;
	};
	const valid = [];
	for (const index of _rapierAllIndicesOf(stripped, selected)) {
		const end = index + selected.length;
		let sourceStart = map[index], sourceEnd = map[end - 1] + 1, crossing = false;
		for (const run of runs) {
			const a = visibleAt(run.innerStart), b = visibleAt(run.innerEnd);
			if (end <= a || index >= b || index >= a && end <= b) continue;
			if (index <= a && end >= b) { sourceStart = Math.min(sourceStart, run.start); sourceEnd = Math.max(sourceEnd, run.end); }
			else { crossing = true; break; }
		}
		if (crossing) continue;
		const next = source.slice(0, sourceStart) + opener + source.slice(sourceStart, sourceEnd) + spec.INK_CLOSE + source.slice(sourceEnd);
		const after = _rapierRenderedInkProbe(next);
		if (!after || after.text !== before.text || fingerprint(after.runs) !== wanted ||
			_rapierOtherSemanticsFingerprint(next, 'ink') !== semantics) continue;
		valid.push(next);
	}
	return valid.length === 1 ? valid[0] : null;
}
function _rapierPlanExactSourceInkRemoval(raw, jobs, hits) {
	const source = String(raw || ''), spec = globalThis.RapierMarkdownSpec;
	const before = _rapierRenderedMarkProbe(source, 'bold'), semantics = _rapierCutSemantics(source);
	if (!spec || !before || !semantics) return null;
	const map = _rapierCutSourceMap(source, before.text, semantics.formulas) || _rapierCutSourceMap(source, before.text, semantics.formulas, true);
	if (!map) return null;
	const rendered = _rapierInkRuns(before.root), paint = rendered.paint, kept = [], splices = [];
	const indexAt = (positions, at, after) => {
		let low = 0, high = positions.length;
		while (low < high) { const mid = (low + high) >> 1; if (after ? positions[mid] <= at : positions[mid] < at) low = mid + 1; else high = mid; }
		return low;
	};
	const sourceRuns = spec.pairInkSpans(source, _rapierInkSourceMarkers(source)).runs.map(run => ({...run,
		from: indexAt(map.from, run.innerStart, false), to: indexAt(map.to, run.innerEnd, true),
		body: spec.inkOpenBody(source.slice(run.start, run.innerStart)),
	}));
	const fingerprint = runs => JSON.stringify(runs.map(run => [run.start, run.end, run.body]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2])));
	if (fingerprint(sourceRuns.map(run => ({start: run.from, end: run.to, body: run.body}))) !== fingerprint(rendered.runs)) return null;
	const selected = new Set(jobs.map(job => job.start));
	const wanted = sourceRuns.filter(run => !selected.has(run.start)).map(run => ({start: run.from, end: run.to, body: run.body}));
	const erased = new Array(before.text.length).fill(false);
	for (const word of before.text.matchAll(/\S+/g)) {
		const end = word.index + word[0].length;
		if (!hits.some(hit => map.from[word.index] < hit.end && map.to[end - 1] > hit.start)) continue;
		for (let i = word.index; i < end; i++) erased[i] = true;
	}
	let changed = false;
	for (const job of jobs) {
		const opener = source.slice(job.start, job.innerStart);
		splices.push({ pos: job.start, removed: opener, inserted: '' },
			{ pos: job.innerEnd, removed: source.slice(job.innerEnd, job.end), inserted: '' });
		let start = -1;
		for (let i = 0; i <= before.text.length; i++) {
			const inside = i < before.text.length && map.from[i] >= job.innerStart && map.to[i] <= job.innerEnd;
			const keep = inside && !job.whole && !erased[i];
			if (inside && !keep && paint[i] && /\S/.test(before.text[i])) changed = true;
			if (keep && start < 0) start = i;
			else if (!keep && start >= 0) { kept.push({ start, end: i, opener }); start = -1; }
		}
	}
	if (!changed) return null;
	const boundaries = new Set();
	for (const runs of Object.values(semantics.runs)) for (const run of runs) { boundaries.add(run.start); boundaries.add(run.end); }
	for (const run of wanted) { boundaries.add(run.start); boundaries.add(run.end); }
	for (const run of kept) {
		const cuts = [run.start, ...Array.from(boundaries).filter(at => at > run.start && at < run.end).sort((a, b) => a - b), run.end];
		for (let i = 1; i < cuts.length; i++) {
			let start = cuts[i - 1], end = cuts[i];
			while (start < end && /\s/.test(before.text[start])) start++;
			while (end > start && /\s/.test(before.text[end - 1])) end--;
			if (start >= end) continue;
			wanted.push({start, end, body: spec.inkOpenBody(run.opener)});
			splices.push({ pos: map.from[start], removed: '', inserted: run.opener },
				{ pos: map.to[end - 1], removed: '', inserted: spec.INK_CLOSE });
		}
	}
	splices.sort((a, b) => b.pos - a.pos || b.removed.length - a.removed.length);
	const next = _rapierTransformSplices(source, splices);
	if (next == null || next === source) return null;
	const after = _rapierRenderedMarkProbe(next, 'bold');
	if (!after || after.text !== before.text || JSON.stringify(_rapierCutSemantics(next)) !== JSON.stringify(semantics)) return null;
	if (fingerprint(_rapierInkRuns(after.root).runs) !== fingerprint(wanted)) return null;
	return { raw: next, splices };
}

function _rapierInkPenDefaultDoors() {
	return {
		colour: () => RapierPreferences.read('inkColour'),
		setColour: hex => RapierPreferences.write('inkColour', hex),
		width: () => RapierPreferences.read('inkWidth'),
		setWidth: n => RapierPreferences.write('inkWidth', String(n)),
		allowed: () => !_rapierUserMutationBlocked(),
		settled: () => _rapierAwaitMutationBarrier(5000),
		spec: globalThis.RapierMarkdownSpec,
		ink: globalThis.RapierInk,
		draw: globalThis.RapierInkDraw,
		apply: _rapierApplyInk,
		applyArrow: _rapierApplyInkArrow,
		erase: _rapierRemoveInk,
		liveOf: _liveBlockEl,
		dark: _rapierDeriveDarkColor,
		say: text => showToast(text, 'info'),
		stylus: () => RapierPreferences.read('inkStylus') !== 'off',
		setStylus: on => RapierPreferences.write('inkStylus', on ? 'on' : 'off'),
	};
}

async function _rapierInkPenAdoptDoor(host, door) {
	if (!host || !door) return;
	const state = _rapierInkPenState(host);
	door.teardown?.();
	const finalDown = door.down, finalTool = door.tool, finalPanel = door.pencilPanel;
	if (finalDown) {
		_rapierInkPenSet(host, true);
		if (finalTool !== 'pen' || finalPanel) {
			state.tool = finalTool;
			if (finalPanel === 'colours') { state.colours = true; state.widthRow = false; }
			else if (finalPanel === 'width') { state.widthRow = true; state.colours = false; }
			_rapierInkPenMode(host);
			_rapierInkPenPaintStrip(document.getElementById(_RAPIER_INK_STRIP_ID), state);
		}
	}
	if (door.swallowClick) {
		state.swallowClick = true;
		setTimeout(() => { state.swallowClick = false; }, 700);
	}
	const synth = (base, extra = {}) => ({
		...base,
		...extra,
		preventDefault() {},
		stopPropagation() {},
		getCoalescedEvents: base.samples ? () => base.samples : undefined,
	});
	for (const entry of door.queue) {
		if (entry.canceled) continue;
		const target = entry.down.target?.isConnected
			? entry.down.target
			: (document.elementFromPoint(entry.down.clientX, entry.down.clientY) || host);
		if (entry.up && (entry.downAt !== state.down || entry.toolAt !== state.tool)) {
			state.down = entry.downAt;
			state.tool = entry.toolAt;
		}
		_rapierInkPenDown(synth(entry.down, { target }));
		for (const move of entry.moves) _rapierInkPenMove(synth(move, { target }));
		if (entry.up) {
			await _rapierInkPenUp(synth(entry.up));
			if (door.queue.length > 1 && typeof state.doors?.settled === 'function') {
				await state.doors.settled().catch(() => {});
			}
		}
	}
	if (!state.stroke) {
		if (state.down !== finalDown) _rapierInkPenSet(host, finalDown);
		if (finalDown && state.tool !== finalTool) {
			state.tool = finalTool;
			_rapierInkPenMode(host);
			_rapierInkPenPaintStrip(document.getElementById(_RAPIER_INK_STRIP_ID), state);
		}
		if (door.hover) _rapierInkPenMove(synth(door.hover));
	}
}

function _rapierInkPenBoot() {
	const host = _rapierInkHost();
	if (!host) return;
	const door = host._rapierInkPenDoor || null;
	_rapierInkPenInstall(_rapierInkPenDefaultDoors());
	if (door) void _rapierInkPenAdoptDoor(host, door);
}

if (typeof window !== 'undefined') {
	if (_rapierInkHost()) _rapierInkPenBoot();
	else if (typeof _rapierBootFactsPublished !== 'undefined') _rapierBootFactsPublished.then(_rapierInkPenBoot, () => {});
}

function _rapierRenderedInkProbe(raw) {
	return _rapierRenderedColorProbe(raw, root => { _rapierTrimProjectionEdgeWhitespace(root); return _rapierInkRuns(root); });
}
