// SPDX-License-Identifier: AGPL-3.0-only
(function () {
	'use strict';
	if (typeof RapierParts === 'undefined' || !RapierParts.has('zoom') || RapierParts.ready('zoom')) return;
	const host = document.getElementById('editor-blocks');
	if (!host) return;
	const desk = document.getElementById('document-main'), surface = desk || host;
	const OWNERS = '.rapier-image-grip, .rapier-image-move, .rapier-image-tools, img[data-rapier-image-selected], [data-rapier-diagram-edit], .section-fold-btn, .section-move-btn, .scroll-fab, input, textarea, select';
	const pageView = () => document.documentElement.dataset.layout === 'docx';
	const copyTouch = t => ({target: t.target, clientX: t.clientX, clientY: t.clientY});
	const spanOf = list => Math.hypot(list[0].clientX - list[1].clientX, list[0].clientY - list[1].clientY) || 1;
	let loading = null, touch = null;
	const wheels = [];

	function load() {
		if (!loading) loading = RapierParts.need('zoom').catch(() => { loading = null; clearTouch(); wheels.length = 0; });
	}
	function clearTouch() {
		if (!touch) return;
		document.removeEventListener('touchmove', onTouchMove, true);
		document.removeEventListener('touchend', onTouchEnd, true);
		document.removeEventListener('touchcancel', onTouchEnd, true);
		touch = null;
	}
	function touchMayStart(event) {
		if (host.hidden || event.touches.length !== 2 || document.body.classList.contains('rapier-draw-open')) return false;
		const a = event.touches[0], b = event.touches[1];
		if (pageView()) {
			if (!desk) return false;
			for (const item of [a, b]) if (!(item.target instanceof Element) || !desk.contains(item.target) || item.target.closest(OWNERS)) return false;
			return true;
		}
		const mid = document.elementFromPoint((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
		for (const node of [a.target, b.target, mid]) {
			if (!(node instanceof Element) || !host.contains(node) || node.closest(OWNERS)) return false;
			if (node.closest('.table-scroll-wrap[data-rapier-wide]')) return false;
		}
		return true;
	}
	function onTouchMove(event) {
		if (!touch || event.touches.length < 2) return;
		const now = [copyTouch(event.touches[0]), copyTouch(event.touches[1])];
		if (!touch.pinched) {
			if (Math.abs(spanOf(now) - touch.span0) <= Math.max(0.08 * touch.span0, 24)) return;
			touch.pinched = true;
			load();
		}
		if (event.cancelable) event.preventDefault();
		touch.move = now;
	}
	function onTouchEnd(event) {
		if (!touch || event.touches && event.touches.length >= 2) return;
		if (!touch.pinched) { clearTouch(); return; }
		if (event.cancelable) event.preventDefault();
		touch.ended = true;
		document.removeEventListener('touchmove', onTouchMove, true);
		document.removeEventListener('touchend', onTouchEnd, true);
		document.removeEventListener('touchcancel', onTouchEnd, true);
	}
	function onTouchStart(event) {
		if (event.touches.length !== 2) { if (touch && !touch.pinched) clearTouch(); return; }
		if (!touchMayStart(event)) return;
		clearTouch();
		const start = [copyTouch(event.touches[0]), copyTouch(event.touches[1])];
		touch = {start, span0: spanOf(start), move: null, pinched: false, ended: false, pageView: pageView()};
		document.addEventListener('touchmove', onTouchMove, {capture: true, passive: false});
		document.addEventListener('touchend', onTouchEnd, {capture: true, passive: false});
		document.addEventListener('touchcancel', onTouchEnd, {capture: true, passive: false});
		load();
	}
	function onWheel(event) {
		if (!event.ctrlKey || !(event.target instanceof Element) || event.target.closest(OWNERS)) return;
		const container = pageView() ? desk : host;
		if (!container || !container.contains(event.target)) return;
		event.preventDefault();
		if (wheels.length < 32) wheels.push({target: event.target, clientX: event.clientX, clientY: event.clientY, deltaY: event.deltaY, deltaMode: event.deltaMode, pageView: pageView()});
		load();
	}
	function onGesture(event) {
		event.preventDefault();
		load();
	}
	function detach() {
		surface.removeEventListener('touchstart', onTouchStart, true);
		surface.removeEventListener('wheel', onWheel, true);
		surface.removeEventListener('gesturestart', onGesture, true);
		surface.removeEventListener('gesturechange', onGesture, true);
		const held = {touch: touch?.pinched ? {...touch} : null, wheels: wheels.splice(0)};
		clearTouch();
		window._rapierZoomDoor = null;
		return held;
	}
	surface.addEventListener('touchstart', onTouchStart, {capture: true, passive: true});
	surface.addEventListener('wheel', onWheel, {capture: true, passive: false});
	surface.addEventListener('gesturestart', onGesture, {capture: true, passive: false});
	surface.addEventListener('gesturechange', onGesture, {capture: true, passive: false});
	window._rapierZoomDoor = {detach};
})();
