// SPDX-License-Identifier: AGPL-3.0-only
const RAPIER_HASH_AT_BIRTH = (() => { try { return String(location.hash || ''); } catch (_) { return ''; } })();
const RAPIER_DRAW_DOOR_AT_BIRTH = (() => { try {
	const view = document.getElementById('rapier-document')?.dataset.view;
	if (view === 'draw' || view === 'watercolor') return view;
	const fragment = /^#v\/(draw|watercolor|paint)\/?$/.exec(String(location.hash || ''));
	if (fragment) { history.replaceState(history.state, '', location.pathname + location.search); return fragment[1]; }
	if (/^#v\/notes\/?$/.test(RAPIER_HASH_AT_BIRTH)) return null;
	const path = /^\/(draw|watercolor|paint)\/?$/.exec(String(location.pathname || ''))?.[1];
	if (path) return path;
	if (_rapierBareLaunch() && window.RapierPlatform?.environment?.app === 'watercolor') return 'watercolor';
	return _rapierBareLaunch() && RapierPreferences.read('lastMode') === 'paint' ? 'paint' : null;
} catch (_) { return null; } })();
const RAPIER_DRAW_START_IN_PAINT = (() => { try {
	return (RAPIER_DRAW_DOOR_AT_BIRTH === 'paint' || RAPIER_DRAW_DOOR_AT_BIRTH === 'watercolor' && window.RapierPlatform?.environment?.app === 'watercolor') && _rapierBareLaunch();
} catch (_) { return false; } })();
function _rapierWatercolorOwnAddress() {
	return window.RapierPlatform?.environment?.app === 'watercolor' && /^#d\/[0-9a-f-]+$/i.test(RAPIER_HASH_AT_BIRTH);
}
function _rapierBareLaunch() {
	try {
		return window.self === window.top && (!RAPIER_HASH_AT_BIRTH || _rapierWatercolorOwnAddress()) && !location.search &&
			!/^\/(?:notes|draw|watercolor|privacy|commercial|agents|paint|jxl|diff|convert|math|markdown-to-pdf|markdown-to-word|word-to-markdown|pdf-to-markdown|diagrams|signature)\/?$/.test(String(location.pathname || '')) &&
			!document.getElementById('rapier-document') && globalThis.RAPIER_APPS_HOST !== true &&
			typeof globalThis.RAPIER_PAIRED_DOCUMENT !== 'string' &&
			(window.RapierPlatform?.environment?.app === 'watercolor' || !window.RapierPlatform?.files?.hasPendingBoot?.());
	} catch (_) { return false; }
}
function _rapierExternalFileRoute(startIn, filePending) {
	if (filePending !== true) return null;
	return startIn === 'notes' ? 'notes' : 'editor';
}
function _nativeIntakeDocumentName(name, contentType) {
	const trimmed = String(name == null ? '' : name).trim();
	if (trimmed) return trimmed;
	const type = String(contentType || '').split(';')[0].trim().toLowerCase();
	if (type === 'text/plain' || type === 'text/txt') return 'shared.txt';
	return 'shared';
}
function _rapierHostFilePending() {
	try { return window.RapierPlatform?.files?.hasPendingBoot?.() === true; } catch (_) { return false; }
}
function _rapierYieldStartToExternalFile() {
	if (window.RapierPlatform?.environment?.app === 'watercolor') return;
	try {
		if (_rapierExternalFileRoute(RapierPreferences.read('lastMode'), _rapierHostFilePending()) !== 'editor') return;
	} catch (_) { return; }
	globalThis._rapierExternalFileToEditor = true;
	globalThis._rapierDrawDoorYielded = true;
	_rapierDrawStartClass(false);
	try { document.documentElement.classList.remove('rapier-notes-start', 'rapier-jxl-start', 'rapier-signature-start', 'rapier-commercial-start'); } catch (_) {}
}
function _rapierDrawStartClass(on) {
	try { document.documentElement.classList.toggle('rapier-draw-start', on === true); } catch (_) {}
	if (on !== true && typeof _rapierEarlyPictureLeave === 'function') _rapierEarlyPictureLeave(document.querySelector('.rapier-watercolor-page:not([data-rapier-early-part]), #rapier-draw-surface:not([hidden])'));
	if (on !== true && globalThis._rapierCanvasFirst === true) void _rapierEarlyActsPlay();
}
const _rapierWantWatercolorPagePart = () => {
	try {
		const env = window.RapierPlatform?.environment;
		return RAPIER_DRAW_DOOR_AT_BIRTH === 'watercolor' && /^\/watercolor\/?$/.test(String(location.pathname || '')) &&
			window.self === window.top && env?.id === 'web' && !env.native && !env.app &&
			globalThis.RAPIER_APPS_HOST !== true &&
			_rapierPartAvailable('watercolorpage');
	} catch (_) { return false; }
};
if (typeof window !== 'undefined' && RAPIER_DRAW_DOOR_AT_BIRTH && (_rapierPartAvailable('drawing') || _rapierPartAvailable('watercolorpage'))) {
	const openPart = _rapierWantWatercolorPagePart() ? 'watercolorpage' : 'drawing';
	if (_rapierPartAvailable(openPart)) {
		_rapierDrawStartClass(true);
		_rapierPartWait(openPart).catch(error => { _rapierDrawStartClass(false); void _rapierPartRetry(openPart, error); });
	}
}
if (typeof window !== 'undefined' && !RAPIER_DRAW_DOOR_AT_BIRTH && _rapierPartAvailable('drawing') && globalThis.RapierBenchSession?.active !== true &&
		RAPIER_STORAGE_FORBIDDEN !== true) {
	const kept = async () => {
		if (_rapierNotesDoor?.born) return false;
		const native = globalThis.RapierPlatform?.recovery?.binaryStore;
		if (!native && typeof indexedDB.databases === 'function') {
			try { if (!(await indexedDB.databases()).some(db => db.name === 'rapier-draw')) return false; } catch (_) {}
		}
		const keys = native ? (await native.list()).map(name => String(name).replace(/^drawing-([0-9a-f-]{36})-([1-9]\d*)\.body$/, 'pending.$1.$2.json')) : await new Promise(done => {
		const request = indexedDB.open('rapier-draw');
		request.onupgradeneeded = () => request.transaction.abort();
		request.onerror = () => done(null);
		request.onsuccess = () => {
			const db = request.result;
			try {
				const store = db.transaction('pending').objectStore('pending');
				const read = typeof store.getAllKeys === 'function' ? store.getAllKeys() : store.count();
				read.onsuccess = () => done(read.result);
				read.onerror = () => done(null);
			} catch (_) { done(null); } finally { db.close(); }
		};
		});
		if (!keys) return false;
		if (!Array.isArray(keys)) return keys > 0;
		const ids = new Set();
		for (const key of keys) {
			const match = /^pending\.([0-9a-f-]{36})\.([1-9]\d*)\.json$/.exec(String(key));
			if (match) ids.add(match[1]);
		}
		if (!ids.size) return false;
		if (typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') return true;
		for (const id of ids) {
			try { if (await navigator.locks.request('rapier.draw.' + id, { ifAvailable: true }, lock => !!lock)) return true; }
			catch (_) { return true; }
		}
		return false;
	};
	_rapierBootFactsPublished.then(kept).then(found => found && RapierParts.need('drawing')).catch(() => {});
}
if (typeof window !== 'undefined') {
	window.addEventListener('rapier:platform-state', _rapierYieldStartToExternalFile);
	_rapierYieldStartToExternalFile();
}
function _rapierDrawShown() { return !!_rapierDrawPart?.state.open; }
async function _rapierDrawResumeFinishes() {
	const embedded = globalThis.RapierEmbeddedImages, running = _rapierDrawResumeFinishes;
	const inspect = globalThis.RapierImageInspection?.inspectDrawing;
	if (running.busy || !_rapierDrawOffered() || !embedded || !inspect) return;
	if (typeof _rapierDefaultImageProfile === 'function' && _rapierDefaultImageProfile() !== 'jxl') return;
	running.busy = true;
	const scope = globalThis.RapierDocumentPort.authority(), pause = ms => new Promise(done => setTimeout(done, ms));
	const ready = async () => {
		for (let waited = 0; (_rapierDrawShown() || !embedded.canFinishLater()) && waited <= 600000; waited += 2000) {
			if (scope !== globalThis.RapierDocumentPort.authority()) return false;
			await pause(2000);
		}
		return scope === globalThis.RapierDocumentPort.authority() && !_rapierDrawShown() && embedded.canFinishLater();
	};
	try {
		if (await embedded.whenJxlDisplayKnown?.() === false) return;
		for (const label of [...embedded.index().index.assets.keys()]) {
			await pause(0);
			if (scope !== globalThis.RapierDocumentPort.authority()) return;
			const record = embedded.index().index.assets.get(label);
			if (record?.codec !== 'image/svg+xml' || record.status !== 'unverified') continue;
			let text, recipe, size, paintPixels, resources;
			try {
				const inspected = await inspect(record.url, {kind: 'paint'});
				if (!inspected) continue;
				({text, recipe, size, paintPixels, resources} = inspected);
			} catch (_) { continue; }
			if (scope !== globalThis.RapierDocumentPort.authority()) return;
			if (embedded.index().index.assets.get(label)?.url !== record.url) continue;
			_rapierDrawAdoptInspection(resources);
			const waiting = recipe?.shapes.filter(shape => shape.recognized === 'paint' && shape.raster?.startsWith('data:image/png;')) || [];
			if (!waiting.length) continue;
			const rasters = waiting.map(shape => [shape.id, shape.raster]);
			const spelled = /^\[([^\]]+)\]/.exec(record.source)?.[1];
			if (!spelled) continue;
			if (!await ready()) return;
			await embedded.finishLater({
				asset: {...record, label: spelled, ...size}, title: record.title, resumed: true, busy: _rapierDrawShown,
				final: async report => {
					await RapierParts.need('drawing');
					const pixels = paintPixels; paintPixels = null;
					return _rapierDrawPart.finishPaint({recipe, rasters, text, pixels}, report);
				},
			});
		}
		await _rapierDrawLiquidResume();
	} catch (error) { console.warn('[rapier] resume finish', error); }
	finally {
		running.busy = false;
		if (scope !== globalThis.RapierDocumentPort.authority()) void _rapierDrawResumeFinishes();
	}
}
async function _rapierDrawLiquidResume() {
	const assets = globalThis.RapierImageAssets, embedded = globalThis.RapierEmbeddedImages, core = globalThis.RapierDrawCore;
	const running = _rapierDrawLiquidResume, scope = globalThis.RapierDocumentPort.authority();
	const inspect = globalThis.RapierImageInspection?.inspectDrawing;
	if (running.busy || !_rapierDrawOffered() || !assets || !embedded?.canFinishLater?.() || !inspect) return;
	running.busy = true;
	try {
		for (const label of [...embedded.index().index.assets.keys()]) {
			await new Promise(resolve => setTimeout(resolve, 0));
			if (scope !== globalThis.RapierDocumentPort.authority() || _rapierDrawShown()) return;
			const record = embedded.index().index.assets.get(label);
			if (record?.codec !== 'image/svg+xml') continue;
			let text, recipe, size, resources;
			try {
				const inspected = await inspect(record.url, {kind: 'liquid'});
				if (!inspected) continue;
				({text, recipe, size, resources} = inspected);
			} catch (_) { continue; }
			if (scope !== globalThis.RapierDocumentPort.authority() || _rapierDrawShown()) return;
			if (!recipe || embedded.index().index.assets.get(label)?.url !== record.url) continue;
			_rapierDrawAdoptInspection(resources);
			core.liquidStillsWanted();
			_rapierDrawBuildSVG(recipe, undefined, true);
			if (!core.liquidStillsWanted().length) continue;
			const spelled = /^\[([^\]]+)\]/.exec(record.source)?.[1], defs = /<defs>([\s\S]*?)<\/defs>/.exec(text)?.[1] || '';
			if (!spelled) continue;
			await embedded.finishLater({
				asset: { ...record, label: spelled, ...size }, title: record.title, resumed: true, busy: _rapierDrawShown,
				final: async report => { await RapierParts.need('drawing'); return _rapierDrawPart.finishLiquid(recipe, defs, report); },
			});
		}
	} catch (error) { console.warn('[rapier] liquid light still', error); }
	finally { running.busy = false; }
}

function _rapierInkPenDoorInstall() {
	const host = _rapierInkHost();
	if (!host || host._rapierInkPen?.installed || host._rapierInkPenDoor) return;
	const door = host._rapierInkPenDoor = { down: false, tool: 'pen', pencilPanel: null, queue: [], active: null, hover: null, swallowClick: false, loading: null, teardown: null };
	const stylusOn = () => RapierPreferences.read('inkStylus') !== 'off';
	const inks = event => door.down ? door.tool !== 'scroll' : (event.pointerType === 'pen' && stylusOn());
	const syncControls = () => {
		host.style.touchAction = door.down && door.tool !== 'scroll' ? 'none' : '';
		if (door.down) host.setAttribute('data-rapier-pen', door.tool); else host.removeAttribute('data-rapier-pen');
		for (const button of document.querySelectorAll('[data-action="ink-pen"]')) button.setAttribute('aria-pressed', String(door.down));
	};
	const reset = () => {
		if (door.active) { try { host.releasePointerCapture(door.active.down.pointerId); } catch (_) {} door.active = null; }
		door.down = false; door.tool = 'pen'; door.queue.length = 0; door.hover = null;
		syncControls();
	};
	const ensure = () => {
		if (!_rapierPartAvailable('pen')) return;
		door.loading ||= _rapierPartWait('pen', 'Pen').catch(() => { door.loading = null; reset(); });
	};
	const onHeadStart = event => {
		const button = event.target instanceof Element ? event.target.closest('[data-action="ink-pen"]') : null;
		if (button && _rapierPartAvailable('pen') && !RapierParts.ready('pen')) RapierParts.need('pen').catch(() => {});
	};
	const onPenClick = () => {
		if (!_rapierPartAvailable('pen')) { void _rapierPartReady('pen', 'Pen'); return; }
		door.down = !door.down;
		if (!door.down) door.tool = 'pen';
		if (door.down && host.contains(document.activeElement)) document.activeElement.blur();
		syncControls();
		void _rapierPartReady('pen', 'Pen').then(ready => { if (!ready && host._rapierInkPenDoor === door) reset(); });
	};
	const onStripClick = event => {
		const button = event.target instanceof Element ? event.target.closest('[data-action]') : null;
		if (!button) return;
		const action = button.getAttribute('data-action');
		if (action === 'ink-draw') door.tool = 'pen';
		else if (action === 'ink-eraser') door.tool = door.tool === 'eraser' ? 'pen' : 'eraser';
		else if (action === 'ink-scroll') door.tool = 'scroll';
		else if (action === 'ink-done') { door.down = false; door.tool = 'pen'; }
		else return;
		event.preventDefault();
		syncControls();
	};
	const onKey = event => {
		if (event.key !== 'Escape' || !door.down) return;
		event.preventDefault(); event.stopPropagation();
		door.down = false; door.tool = 'pen';
		syncControls();
	};
	const onDown = event => {
		if (door.active && door.active.down.pointerType === 'touch' && !event.isPrimary && event.pointerType === 'touch') {
			try { host.releasePointerCapture(door.active.down.pointerId); } catch (_) {}
			door.active.canceled = true; door.active = null;
			return;
		}
		if (event.isPrimary && door.active && door.active.down.pointerId !== event.pointerId) { door.active.canceled = true; door.active = null; }
		if (!inks(event) || !event.isPrimary || (event.button !== 0 && !(event.pointerType === 'pen' && event.button === 5)) || door.active || !_rapierPartAvailable('pen')) return;
		if (!door.down && _rapierUserMutationBlocked()) return;
		const target = event.target;
		const refused = door.down ? '.rapier-ink-layer' : 'button, input, textarea, select, a[href], .rapier-image-tools, .rapier-ink-layer';
		if (target && target.closest && target.closest(refused)) return;
		const entry = {
			down: { pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: true, button: event.button, buttons: event.buttons, clientX: event.clientX, clientY: event.clientY, target },
			moves: [], up: null, canceled: false, downAt: door.down, toolAt: door.tool,
		};
		door.active = entry;
		door.hover = null;
		door.queue.push(entry);
		try { host.setPointerCapture(event.pointerId); } catch (_) {}
		event.preventDefault();
		event.stopPropagation();
		ensure();
	};
	const onMove = event => {
		if (!door.active || event.pointerId !== door.active.down.pointerId) {
			if (event.pointerType === 'pen' && !door.active && (event.buttons & 1) === 0 && inks(event) && _rapierPartAvailable('pen') && !_rapierUserMutationBlocked()) {
				door.hover = { pointerId: event.pointerId, pointerType: 'pen', isPrimary: event.isPrimary, button: event.button, buttons: event.buttons, clientX: event.clientX, clientY: event.clientY, target: event.target };
				ensure();
			}
			return;
		}
		const list = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
		const samples = (list.length ? list : [event]).map(e => ({ clientX: e.clientX, clientY: e.clientY }));
		door.active.moves.push({ pointerId: event.pointerId, pointerType: event.pointerType, button: event.button, buttons: event.buttons, clientX: event.clientX, clientY: event.clientY, samples });
		event.preventDefault();
		event.stopPropagation();
	};
	const onUp = event => {
		if (!door.active || event.pointerId !== door.active.down.pointerId) return;
		const entry = door.active;
		door.active = null;
		try { host.releasePointerCapture(event.pointerId); } catch (_) {}
		entry.up = { pointerId: event.pointerId, pointerType: event.pointerType, button: event.button, buttons: event.buttons, clientX: event.clientX, clientY: event.clientY };
		event.preventDefault();
		event.stopPropagation();
		door.swallowClick = true;
		setTimeout(() => { door.swallowClick = false; }, 700);
	};
	const onCancel = event => {
		if (!door.active || event.pointerId !== door.active.down.pointerId) return;
		door.active.canceled = true;
		door.active = null;
	};
	const onLeave = () => { door.hover = null; };
	const onTouchStart = event => { if (door.down && door.tool !== 'scroll' && event.cancelable) event.preventDefault(); };
	const onTouchMove = event => { if (door.active && event.cancelable) event.preventDefault(); };
	const onContextMenu = event => { if (door.down && door.tool !== 'scroll') event.preventDefault(); };
	const onClick = event => { if (!door.swallowClick) return; door.swallowClick = false; event.preventDefault(); event.stopPropagation(); };
	const onPencilAction = event => {
		if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) return;
		if (!_rapierPartAvailable('pen') || _rapierUserMutationBlocked()) return;
		const act = String(event?.detail?.action || '');
		if (!act) return;
		door.down = true;
		if (act === 'switchEraser' || act === 'switchPrevious') door.tool = door.tool === 'eraser' ? 'pen' : 'eraser';
		else if (act === 'showColorPalette' || act === 'showContextualPalette') door.pencilPanel = door.pencilPanel === 'colours' ? null : 'colours';
		else if (act === 'showInkAttributes') door.pencilPanel = door.pencilPanel === 'width' ? null : 'width';
		else return;
		syncControls();
		ensure();
	};
	const buttons = Array.from(document.querySelectorAll('[data-action="ink-pen"]'));
	const strip = document.getElementById('ink-strip');
	addEventListener('pointerdown', onHeadStart, true);
	addEventListener('rapier:pencil-action', onPencilAction);
	for (const button of buttons) button.addEventListener('click', onPenClick);
	if (strip) strip.addEventListener('click', onStripClick);
	document.addEventListener('keydown', onKey, { capture: true });
	host.addEventListener('pointerdown', onDown, { capture: true });
	host.addEventListener('pointermove', onMove, { capture: true });
	host.addEventListener('pointerup', onUp, { capture: true });
	host.addEventListener('pointercancel', onCancel, { capture: true });
	host.addEventListener('lostpointercapture', onCancel);
	host.addEventListener('pointerleave', onLeave);
	host.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
	host.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
	host.addEventListener('contextmenu', onContextMenu, { capture: true });
	host.addEventListener('click', onClick, { capture: true });
	door.teardown = () => {
		removeEventListener('pointerdown', onHeadStart, true);
		removeEventListener('rapier:pencil-action', onPencilAction);
		for (const button of buttons) button.removeEventListener('click', onPenClick);
		if (strip) strip.removeEventListener('click', onStripClick);
		document.removeEventListener('keydown', onKey, { capture: true });
		host.removeEventListener('pointerdown', onDown, { capture: true });
		host.removeEventListener('pointermove', onMove, { capture: true });
		host.removeEventListener('pointerup', onUp, { capture: true });
		host.removeEventListener('pointercancel', onCancel, { capture: true });
		host.removeEventListener('lostpointercapture', onCancel);
		host.removeEventListener('pointerleave', onLeave);
		host.removeEventListener('touchstart', onTouchStart, { capture: true });
		host.removeEventListener('touchmove', onTouchMove, { capture: true });
		host.removeEventListener('contextmenu', onContextMenu, { capture: true });
		host.removeEventListener('click', onClick, { capture: true });
		if (host._rapierInkPenDoor === door) delete host._rapierInkPenDoor;
	};
}
