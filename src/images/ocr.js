// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierOcrSource(url, {linked = false} = {}) {
	if (typeof url !== 'string') return null;
	if (/^data:image\//i.test(url)) {
		const comma = url.indexOf(',');
		if (comma < 0) return null;
		const header = url.slice(5, comma), type = header.split(';', 1)[0].toLowerCase(), body = url.slice(comma + 1);
		if (/;base64(?:;|$)/i.test(header)) return {type, bytes: RapierBundleIO.fromBase64(body.includes('%') ? decodeURIComponent(body) : body)};
		const bytes = new TextEncoder().encode(body), hex = byte => byte >= 48 && byte <= 57 ? byte - 48 :
			byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : -1;
		let length = 0;
		for (let at = 0; at < bytes.length; at++) {
			const high = hex(bytes[at + 1]), low = hex(bytes[at + 2]);
			if (bytes[at] === 37 && high >= 0 && low >= 0) { bytes[length++] = high * 16 + low; at += 2; }
			else bytes[length++] = bytes[at];
		}
		return {type, bytes: bytes.subarray(0, length)};
	}
	const local = /^blob:/i.test(url);
	if (!local && !(linked && /^https?:/i.test(url))) return null;
	const response = await fetch(url, {mode: 'cors', credentials: local || new URL(url).origin === location.origin ? 'same-origin' : 'omit',
		referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(15000)});
	if (!response.ok) return null;
	const blob = await response.blob(), type = blob.type.split(';', 1)[0].toLowerCase();
	return {type, bytes: await blob.bytes()};
}

(() => {
	const state = typeof _rapierOcr === 'object' && _rapierOcr ? _rapierOcr : {
		provider: null, reader: null, cache: null, bound: false, dismissed: false,
		asked: 0, input: 0, pointers: new Set(), composing: false, turn: 0, readings: new Map(), readingsStore: null, clearing: Promise.resolve(),
	};
	state.asked ||= 0;
	if (state.provider && typeof state.provider.check !== 'function') state.provider = null;
	const MAX_SIDE = 2048;
	const moduleOf = () => globalThis.RapierOcr;
	const live = () => state.provider?.status === 'ready';
	const busy = () => state.composing || state.pointers.size > 0 || Date.now() - state.input < 1500;
	async function idle(current) {
		while (current() && !state.asked && (document.hidden || busy())) await new Promise(resolve => setTimeout(resolve, 250));
		return current();
	}
	function createWorker() {
		let url = URL.createObjectURL(new Blob([moduleOf().ocrWorkerSource()], {type: 'text/javascript'}));
		const release = () => { if (!url) return; const held = url; url = ''; URL.revokeObjectURL(held); };
		let worker;
		try { worker = new Worker(url, {type: 'module', name: 'rapier-text-in-pictures'}); }
		catch (error) { release(); throw error; }
		const waiting = new Map();
		let serial = 0, stopped = null;
		const fail = error => { release(); stopped = error; for (const [, w] of waiting) { clearTimeout(w.timer); w.reject(error); } waiting.clear(); worker.terminate(); };
		worker.onmessage = event => { release(); if (event.data?.part !== undefined) { state.tell?.(event.data.part); return; } const w = waiting.get(event.data?.id); if (!w) return; clearTimeout(w.timer); waiting.delete(event.data.id); if (event.data.ok) w.resolve(event.data); else w.reject(new Error(event.data.error || 'The text reader failed')); };
		worker.onerror = event => { event.preventDefault?.(); fail(new Error(event.message || 'The text reader stopped')); };
		worker.onmessageerror = () => fail(new Error('The text reader returned an unreadable result'));
		return {
			post(message, transfer) { const id = ++serial; return new Promise((resolve, reject) => {
				if (stopped) { reject(stopped); return; }
				const timer = setTimeout(() => fail(new Error('The text reader timed out')), 180000);
				waiting.set(id, {resolve, reject, timer});
				try { worker.postMessage({...message, id}, transfer || []); } catch (error) { clearTimeout(timer); waiting.delete(id); reject(error); }
			}); },
			terminate() { fail(new Error('The text reader was closed')); },
		};
	}
	function collectUserWords() {
		const words = new Set(), cap = 2000;
		const take = text => {
			if (typeof text !== 'string' || !text || words.size >= cap) return;
			const clean = text.replace(/data:image\/[^\s)\]"']+/gi, ' ');
			for (const match of clean.matchAll(/[A-Za-z]+(?:'[A-Za-z]+)?/g)) {
				const w = match[0].toLowerCase();
				if (w.length >= 2 && w.length <= 32) { words.add(w); if (words.size >= cap) return; }
			}
		};
		try { if (typeof _rapierSourceText === 'function') take(_rapierSourceText()); } catch (_) {}
		try { if (typeof reader === 'object' && typeof reader?.source === 'string') take(reader.source); } catch (_) {}
		try {
			const postings = typeof _rapierNotesLib === 'object' ? _rapierNotesLib?.sidx?.postings : null;
			if (postings && typeof postings.entries === 'function') {
				for (const [token, files] of postings) {
					if (words.size >= cap) break;
					if (token.length < 2 || token.length > 32 || !/^[a-z]+(?:'[a-z]+)?$/.test(token)) continue;
					for (const rec of files.values()) { if (rec.title || rec.headings || rec.tags || rec.body) { words.add(token); break; } }
				}
			}
		} catch (_) {}
		return words.size ? [...words] : undefined;
	}
	function readingsStore() {
		return state.readingsStore ||= RapierBundleIO.store('ocr-readings');
	}
	async function extractPixels(source) {
		const image = new Image(), canvas = document.createElement('canvas');
		const bytes = source.type === 'image/svg+xml' ? moduleOf().prepareSvgForOcr(globalThis.RapierImageAssets.normalizeSVG(source.bytes)) : source.bytes;
		const picture = source.type === 'image/jxl' && globalThis.RapierEmbeddedImages ? await globalThis.RapierEmbeddedImages.previewBlob(bytes).catch(() => null) : new Blob([bytes], {type: source.type});
		if (!picture) return null;
		const url = URL.createObjectURL(picture);
		image.decoding = 'async'; image.src = url;
		try {
			await image.decode();
			const w = image.naturalWidth, h = image.naturalHeight;
			if (!(w > 0 && h > 0)) return null;
			const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
			const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
			canvas.width = width; canvas.height = height;
			const ctx = canvas.getContext('2d', {willReadFrequently: true});
			if (!ctx) return null;
			ctx.drawImage(image, 0, 0, width, height);
			return {rgba: ctx.getImageData(0, 0, width, height).data, width, height};
		} catch (_) { return null; }
		finally { canvas.width = 0; canvas.height = 0; image.removeAttribute('src'); URL.revokeObjectURL(url); }
	}
	function setup() {
		const M = moduleOf();
		if (state.provider || !M || typeof _rapierProviders !== 'object' || typeof RapierBundleIO !== 'object' || !globalThis.RapierPluginLoader) return;
		if (!state.bound) {
			state.bound = true;
			document.addEventListener('click', event => {
				const control = event.target instanceof Element ? event.target.closest('[data-action]') : null;
				const act = control?.dataset.action;
				if (act === 'ocr-install') request(true);
				else if (act === 'ocr-install-now') void install();
				else if (act === 'ocr-dismiss') dismiss();
			});
			const touched = () => { state.input = Date.now(); };
			for (const type of ['keydown', 'input', 'wheel', 'scroll', 'compositionupdate']) document.addEventListener(type, touched, {capture: true, passive: true});
			document.addEventListener('compositionstart', () => { state.composing = true; touched(); }, {capture: true, passive: true});
			document.addEventListener('compositionend', () => { state.composing = false; touched(); }, {capture: true, passive: true});
			document.addEventListener('pointerdown', event => { state.pointers.add(event.pointerId); touched(); }, {capture: true, passive: true});
			document.addEventListener('pointermove', event => { if (event.buttons || state.pointers.has(event.pointerId)) touched(); }, {capture: true, passive: true});
			for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, event => { state.pointers.delete(event.pointerId); touched(); }, {capture: true, passive: true});
			window.addEventListener('blur', () => { state.pointers.clear(); state.composing = false; touched(); });
			window.addEventListener('rapier:ocrplugin', event => apply(event.detail || {}));
			window.addEventListener('online', bringLater);
			const overlay = document.getElementById('ocr-plugin-overlay');
			overlay?.addEventListener('click', event => { if (event.target === overlay) dismiss(); });
		}
		state.provider = RapierPluginLoader.files({key: 'ocr', noun: 'text reader', dash: ' — ', version: M.OCR_VERSION, files: M.OCR_FILES, timeoutMs: 180000});
		state.later = {whole: false, coming: null, files: Object.fromEntries(M.ocrLater(navigator.languages).map(file => [file.name, RapierPluginLoader.data({key: 'ocr-' + file.name,
			noun: 'text reader', dash: ' — ', version: M.OCR_VERSION, files: [file], timeoutMs: 180000, store: RapierBundleIO.store('ocr-' + file.name)})])),
			bytes: async () => Object.assign({}, ...await Promise.all(Object.values(state.later.files).map(held => held.bytes())))};
		state.reader = M.createOcrReader(state.provider, createWorker, state.later);
		state.cache = M.createPictureReadings({
			store: {get: key => readingsStore().get(key), put: (key, value) => readingsStore().put(key, value),
				keys: async () => (await readingsStore().keys()).filter(key => !String(key).startsWith('pdf:')), remove: key => readingsStore().remove(key)},
			available: live, close: () => state.reader.close(),
			read: async (source, current) => {
				if (!await idle(current)) return null;
				const pixels = await extractPixels(source);
				if (!await idle(current)) return null;
				if (!pixels) return null;
				const answer = await state.reader.read(pixels.rgba, pixels.width, pixels.height, collectUserWords(), state.asked > 0);
				return {width: answer.width, height: answer.height, lines: answer.lines, ...(answer.unfinished ? {unfinished: true} : {})};
			},
		});
		state.readings = state.cache.readings;
	}
	function providerOf() { setup(); return state.provider; }
	function bringLater() {
		const {later, turn} = state;
		if (!later || later.whole || later.coming || !live()) return;
		later.coming = (async () => {
			for (const held of Object.values(later.files)) if (await held.check() !== 'ready') await held.install();
			if (turn !== state.turn || !live()) return;
			later.whole = true;
			if (state.cache.renew()) window.dispatchEvent(new CustomEvent('rapier:ocrplugin', {detail: {status: 'ready', installed: true, error: null, progress: 100}}));
		})().catch(() => {}).finally(() => { later.coming = null; });
	}
	function apply(detail) {
		paint();
		if (detail.status === 'ready') { closeDialog(document.getElementById('ocr-plugin-overlay')); bringLater(); }
		else {
			state.turn++;
			if (detail.status === 'absent') {
				state.clearing = state.cache?.forget() || Promise.resolve();
				void state.clearing.catch(() => {});
			}
			else state.cache?.pause();
		}
	}
	async function forget() {
		const provider = providerOf();
		if (!provider) return false;
		const removed = await provider.forget();
		if (removed) { state.later.whole = false; await Promise.all([state.clearing, ...Object.values(state.later.files).map(held => held.forget())]); }
		return removed;
	}
	function labelOf(provider) {
		const status = provider?.status || 'checking';
		if (status === 'ready') return 'TEXT IN PICTURES INSTALLED';
		if (status === 'downloading') return 'DOWNLOADING TEXT IN PICTURES… ' + (provider.progress || 0) + '%';
		if (status === 'installing') return 'INSTALLING TEXT IN PICTURES…';
		if (status === 'error') return 'INSTALL TEXT IN PICTURES (RETRY)';
		return 'INSTALL TEXT IN PICTURES';
	}
	function paint() {
		const provider = state.provider, action = document.getElementById('ocr-plugin-action'), installed = document.getElementById('ocr-plugin-installed');
		const isBusy = provider?.status === 'downloading' || provider?.status === 'installing';
		if (action && installed) {
			action.hidden = provider?.status === 'ready';
			installed.hidden = provider?.status !== 'ready';
			action.disabled = isBusy;
			action.textContent = labelOf(provider);
		}
		const title = document.getElementById('ocr-plugin-title');
		if (!title) return;
		const status = provider?.status;
		title.textContent = status === 'downloading' ? 'Text in pictures plug-in downloading'
			: status === 'installing' ? 'Text in pictures plug-in installing'
			: status === 'error' ? 'Text in pictures plug-in unavailable' : 'Install text in pictures plug-in?';
		const M = moduleOf();
		const hostWords = phase => window.RapierPlatform?.resources.installMessage?.('ocr', phase) || '';
		document.getElementById('ocr-plugin-body').textContent = status === 'error'
			? hostWords('error') || (window.RapierPlatform?.environment.native === true ? 'Rapier could not read or verify its text reader. Tap retry.' : 'Rapier could not reach or verify the text reader. Check your internet connection and tap retry.')
			: hostWords('prompt') || '• Search finds words in pictures.\n• ' + Math.round((M ? M.ocrLater(navigator.languages).reduce((sum, file) => sum + file.bytes, M.OCR_TRANSFER_BYTES) : 0) / 1e6) + ' MB, once.\n• Pictures never leave your device.';
		document.getElementById('ocr-plugin-body').style.whiteSpace = 'pre-line';
		const progress = document.getElementById('ocr-plugin-progress'), error = document.getElementById('ocr-plugin-error'), installBtn = document.getElementById('ocr-plugin-install');
		progress.hidden = !isBusy;
		progress.textContent = status === 'downloading' ? 'Downloading the text reader… ' + (provider.progress || 0) + '%' : 'Installing the reader…';
		error.hidden = status !== 'error';
		error.textContent = 'Last attempt failed: ' + (provider?.error || 'unknown error');
		installBtn.disabled = isBusy;
		installBtn.textContent = status === 'downloading' ? 'downloading…' : status === 'installing' ? 'installing…' : status === 'error' ? 'retry' : 'install now';
	}
	function ensureOverlay() {
		return document.getElementById('ocr-plugin-overlay') || _rapierPopPrompt('ocr', dismiss);
	}
	function request(asked) {
		const provider = providerOf();
		if (!provider || provider.status === 'ready' || provider.status === 'downloading' || provider.status === 'installing') return;
		if (!asked && state.dismissed) return;
		if (provider.status !== 'error' && typeof _rapierPersonal !== 'undefined' && _rapierPersonal?.pluginWished?.('ocr')) { void install(); return; }
		const overlay = ensureOverlay();
		paint();
		openDialog(overlay, {panel: '.settings-panel', onEscape: dismiss});
	}
	async function install() {
		const provider = providerOf();
		if (!provider) return;
		closeDialog(document.getElementById('ocr-plugin-overlay'));
		const end = _rapierPluginProgress('ocr', 'text reader');
		try { await (provider.status === 'error' ? provider.reinstall() : provider.install()); }
		catch (error) { if (error?.code === 'rapier_update_required') return; console.warn('[rapier] text in pictures plug-in install failed', error); request(true); }
		finally { end(); }
		paint();
	}
	function dismiss() {
		state.dismissed = true;
		window.dispatchEvent(new CustomEvent('rapier:ocrdismissed'));
		closeDialog(document.getElementById('ocr-plugin-overlay'));
	}
	async function reading(url, options) {
		setup();
		if (!live()) return null;
		const turn = state.turn;
		const source = await _rapierOcrSource(url, options);
		return source && live() && turn === state.turn ? state.cache.reading(source, !!options?.asked) : null;
	}
	async function cached(url) {
		if (!live()) return null;
		const turn = state.turn;
		const source = await _rapierOcrSource(url);
		return source && live() && turn === state.turn ? state.cache.cached(source) : null;
	}
	async function page(url, options) {
		state.asked++;
		state.tell = options?.onProgress || null;
		try {
			let read = await reading(url, {...options, asked: true});
			if (read?.unfinished && state.later?.coming) { await Promise.race([state.later.coming, new Promise(done => setTimeout(done, 30000))]); read = await reading(url, {...options, asked: true}); }
			const pixels = read && await extractPixels(await _rapierOcrSource(url, options));
			return pixels && pixels.width === read.width && pixels.height === read.height ? moduleOf().ocrCore().upright({reading: read, ...pixels}) : null;
		} finally { state.asked--; state.tell = null; }
	}

	state.impl = {paint, request, install, dismiss, forget, reading, cached, page};
	setTimeout(setup, 0);
	setup();
})();
