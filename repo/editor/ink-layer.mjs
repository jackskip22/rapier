// SPDX-License-Identifier: AGPL-3.0-only

function _rapierInkHost() {
	return document.getElementById('editor-blocks');
}

function _rapierInkState(host) {
	return host._rapierInk || (host._rapierInk = { frame: 0, observer: null, resize: null, pieces: [], spec: null, ink: null, draw: null, dark: null, codePaint: null });
}

function _rapierInkLayerOf(host) {
	const state = _rapierInkState(host);
	return state.draw ? state.draw.inkLayerOf(host, 'end') : null;
}

function _rapierInkDraw(host) {
	const state = _rapierInkState(host);
	state.frame = 0;
	if (!state.spec || !state.ink || !state.draw) return;
	if (state.markFree) return;
	let layer = host.lastElementChild;
	while (layer && !layer.classList.contains(state.draw.LAYER_CLASS)) layer = layer.previousElementSibling;
	if (layer && !layer.firstElementChild && !_rapierInkMarked(host, state.draw.SPAN_SELECTOR)) { state.pieces = []; state.markFree = true; return; }
	state.pieces = state.draw.drawInk(host, { spec: state.spec, ink: state.ink, dark: state.dark, place: 'end' });
}

function _rapierInkMarked(host, selector) {
	for (const node of host.children) if (node.classList.contains('block-wrapper') && node.querySelector(selector)) return true;
	return false;
}

function _rapierInkSchedule(host) {
	const state = _rapierInkState(host);
	if (state.frame) return;
	state.frame = requestAnimationFrame(() => _rapierInkDraw(host));
}

function _rapierInkOnResize() {
	const host = _rapierInkHost();
	if (host) _rapierInkSchedule(host);
}

function _rapierInkOnMutation(records) {
	const host = _rapierInkHost();
	if (!host) return;
	const state = _rapierInkState(host);
	if (state.markFree && state.draw) {
		const selector = state.draw.SPAN_SELECTOR;
		for (const record of records) {
			if (record.type === 'attributes' ? record.target.nodeType === 1 && record.target.matches(selector)
				: record.type === 'childList' && Array.from(record.addedNodes).some(node => node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector)))) { state.markFree = false; break; }
		}
		if (state.markFree) return;
	}
	for (const record of records) {
		const target = record.target;
		const element = target.nodeType === 1 ? target : target.parentElement;
		if (element && element.closest && element.closest('.rapier-ink-layer') || state.codePaint && state.codePaint(record)) continue;
		_rapierInkSchedule(host);
		return;
	}
}

function _rapierInkInstall(spec, ink, draw, dark, codePaint) {
	const host = _rapierInkHost();
	if (!host || !spec || !ink || !draw) return;
	const state = _rapierInkState(host);
	state.spec = spec; state.ink = ink; state.draw = draw; state.dark = typeof dark === 'function' ? dark : null; state.codePaint = typeof codePaint === 'function' ? codePaint : null;
	if (state.observer) { _rapierInkSchedule(host); return; }
	state.observer = new MutationObserver(_rapierInkOnMutation);
	state.observer.observe(host, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'data-rapier-ink', 'hidden'] });
	state.resize = new ResizeObserver(_rapierInkOnResize);
	state.resize.observe(host);
	window.addEventListener('resize', _rapierInkOnResize);
	if (document.fonts && typeof document.fonts.addEventListener === 'function') document.fonts.addEventListener('loadingdone', _rapierInkOnResize);
	_rapierInkSchedule(host);
}
