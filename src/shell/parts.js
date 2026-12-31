// SPDX-License-Identifier: AGPL-3.0-only
const RapierParts = (() => {
	const PINS = /* RAPIER_PARTS */ null;
	const CDN = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@cdn-v1.3.26/';
	const OWN = 'https://rapier.website/';
	const PART_DIRECTORY = 'parts/';
	const pins = new Map((PINS || []).map((pin, order) => [pin.id, {...pin, order}]));
	const carriedOnly = Array.isArray(window.__RAPIER_CARRIED_PARTS) ? new Set(window.__RAPIER_CARRIED_PARTS) : null;
	if (carriedOnly) for (const id of [...pins.keys()]) if (!carriedOnly.has(id)) pins.delete(id);
	const runs = new Map(), states = new Map(), kept = new Set();
	const FORMAT = 1;
	const STORED_PATIENCE_MS = 1500;
	const local = () => !!carriedOnly || ['android', 'windows', 'ios', 'linux', 'native'].includes(window.RapierPlatform?.environment.id);
	let cache = null;
	const store = () => cache ||= RapierBundleIO.store('parts');
	const say = (id, status, error, progress = null, play = null) => {
		states.set(id, {status, error: error ? String(error.message || error) : null, progress, ...(play ? {play} : {})});
		dispatchEvent(new CustomEvent('rapier:part', {detail: {id, ...states.get(id)}}));
	};
	const verified = (pin, bytes, source) => RapierBundleIO.verifySha384(bytes, pin.sri,
		{source, byteLength: pin.bytes, sizeMessage: 'unexpected size from ' + source});
	const sealed = () => {
		const policy = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content || '';
		const connect = /(?:^|;)\s*connect-src([^;]*)/.exec(policy) || /(?:^|;)\s*default-src([^;]*)/.exec(policy);
		if (!connect) return false;
		const sources = connect[1].trim().split(/\s+/);
		if (sources.includes("'self'") || sources.includes(new URL(CDN).origin)) return false;
		const hosted = !document.getElementById('rapier-document') && RapierBundleIO.hostedUrl('');
		return !hosted || !sources.includes(new URL(hosted).origin);
	};
	const carried = pin => {
		const element = document.getElementById('rapier-part-' + pin.id);
		return element?.tagName === 'SCRIPT' && element.type === 'application/rapier-runtime' ? element : null;
	};
	async function stored(pin) {
		const record = await store().get(pin.file).catch(() => null);
		if (!record?.bytes) return null;
		try { return await verified(pin, record.bytes, 'stored copy'); }
		catch (error) {
			if (/secure hash API unavailable/.test(String(error?.message))) throw error;
			await store().remove(pin.file).catch(() => {});
			return null;
		}
	}
	async function fetched(pin, quiet = false) {
		const hosted = RapierBundleIO.hostedUrl(pin.file) || RapierBundleIO.pluginUrl(pin.file);
		const primary = RapierBundleIO.sameOriginUrl((/^\/embed\//.test(globalThis.location?.pathname) ? '/' : '') + PART_DIRECTORY + pin.file);
		const urls = hosted ? [hosted] : [...new Set([primary, OWN + PART_DIRECTORY + pin.file, CDN + PART_DIRECTORY + pin.file].filter(Boolean))];
		const badPin = err => /SHA-384|unexpected size|incomplete download/.test(String(err?.message));
		let failure = null, gone = false;
		for (const url of urls) {
			const onBytes = quiet ? undefined : at => say(pin.id, 'downloading', null, at / pin.bytes);
			const attempt = cache => RapierBundleIO.fetchBytes(url, 60000, {length: pin.bytes, cache, onBytes}).then(bytes => verified(pin, bytes, RapierBundleIO.shortUrl(url)));
			try { return await attempt(hosted ? 'no-store' : 'default').catch(error => {
				if (hosted || !badPin(error)) throw error;
				return attempt('reload');
			}); }
			catch (error) {
				if (!badPin(failure)) failure = error;
				if (url === primary && /HTTP 404/.test(String(error?.message))) gone = true;
			}
		}
		if (gone && failure) failure.gone = true;
		throw failure || new Error('could not download ' + pin.id);
	}
	async function body(pin, availableOnly = false) {
		if (document.readyState === 'loading') await new Promise(done => document.addEventListener('DOMContentLoaded', done, {once: true}));
		const element = carried(pin);
		if (element) return element.textContent;
		if (availableOnly) {
			if (pin.held) {
				const text = await Promise.race([pin.held, Promise.resolve(null)]).catch(() => null);
				if (text !== null) return text;
			}
			if (sealed() || local()) return null;
			if (pin.warmed) {
				const warmed = await Promise.race([pin.warmed, Promise.resolve(null)]).catch(() => null);
				if (warmed) return new TextDecoder('utf-8', {fatal: true}).decode(warmed);
			}
			const bytes = await stored(pin);
			return bytes ? new TextDecoder('utf-8', {fatal: true}).decode(bytes) : null;
		}
		return pin.held ||= held(pin).then(bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes)).catch(error => { pin.held = null; throw error; });
	}
	async function held(pin) {
		if (sealed()) throw Object.assign(new Error('not in this file'), {code: 'part_not_carried'});
		if (local()) {
			const packed = window.RapierPlatform?.resources?.part?.(pin.id, step => say(pin.id, step.phase === 'installing' ? 'installing' : 'downloading', null, step.progress, step));
			if (packed) { say(pin.id, 'downloading', null, null, {phase: 'waiting'}); await packed; }
			return fetched(pin);
		}
		const copy = stored(pin);
		let bytes = await Promise.race([copy, new Promise(done => setTimeout(done, STORED_PATIENCE_MS))]);
		if (bytes === undefined) {
			say(pin.id, 'downloading');
			try { bytes = await fetched(pin); }
			catch (error) { if (!(bytes = await copy)) throw error; return bytes; }
			void keep(pin, bytes);
			return bytes;
		}
		if (!bytes) {
			say(pin.id, 'downloading');
			const early = pin.warmed; pin.warmed = null;
			bytes = await early?.catch(() => null) || await fetched(pin);
			await Promise.race([keep(pin, bytes), new Promise(done => setTimeout(done, STORED_PATIENCE_MS))]);
			return bytes;
		}
		kept.add(pin.id);
		await dropOlder(pin);
		return bytes;
	}
	async function keep(pin, bytes) {
		if (!await store().put(pin.file, {bytes, savedAt: Date.now(), format: pin.format || FORMAT, sri: pin.sri, size: pin.bytes, release: pin.release}).catch(() => false)) return;
		kept.add(pin.id);
		await dropOlder(pin);
	}
	const num = release => String(release || '').split('.').map(Number);
	function earlier(a, b) {
		const x = num(a), y = num(b);
		for (let at = 0; at < Math.max(x.length, y.length); at++) if ((x[at] || 0) !== (y[at] || 0)) return (x[at] || 0) < (y[at] || 0);
		return false;
	}
	const otherKeys = async pin => (await store().keys().catch(() => [])).filter(key => String(key).startsWith('rapier-' + pin.id + '-') && key !== pin.file);
	async function dropOlder(pin) {
		const older = [], drop = [];
		for (const key of await otherKeys(pin)) {
			const record = await store().get(key).catch(() => null);
			if (!record?.release) drop.push(key); else if (earlier(record.release, pin.release)) older.push([key, record.release]);
		}
		if (older.length > 1) {
			older.sort((a, b) => earlier(a[1], b[1]) ? 1 : -1);
			const held = new Set(((await navigator.locks?.query().catch(() => null))?.held || []).map(lock => lock.name));
			for (const [key, release] of older.slice(1)) if (!held.has('rapier-release:' + release)) drop.push(key);
		}
		for (const key of drop) await store().remove(key).catch(() => {});
	}
	if (PINS?.[0]?.release) navigator.locks?.request('rapier-release:' + PINS[0].release, {mode: 'shared'}, () => new Promise(() => {})).catch(() => {});
	function warmNeeds(pin) {
		if (sealed() && !carried(pin)) return null;
		const letters = pin.id === 'drawing' && typeof RapierBundledPlugins !== 'undefined'
			? RapierBundledPlugins.need('letters') : null;
		if (letters) letters.catch(() => {});
		const seen = new Set([pin.id]), queue = [...(pin.needs || [])];
		while (queue.length) {
			const id = queue.shift();
			if (seen.has(id)) continue;
			seen.add(id);
			const req = pins.get(id);
			if (!req || runs.has(id) || (sealed() && !carried(req)) || globalThis.RapierViewFiles?.['rapier-part-' + id]) continue;
			body(req).catch(() => {});
			if (req.needs) queue.push(...req.needs);
		}
		return letters;
	}
	async function run(pin) {
		const letters = warmNeeds(pin);
		const beside = globalThis.RapierViewFiles?.['rapier-part-' + pin.id];
		const text = beside ? '' : await body(pin);
		say(pin.id, 'installing');
		if ((pin.bytes || 0) > 100000 && document.querySelector('.rapier-progress')) {
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))));
		}
		const spans = await _rapierInflateVendor('rapier-part-' + pin.id, text);
		const names = ['-shared.js', '-styles.json', '.js'].map(end => 'rapier-part-' + pin.id + end);
		if (spans.length !== 3 || spans.some((span, index) => span.name !== names[index])) throw new Error('The ' + pin.id + ' part is incomplete');
		if (letters) await letters;
		else if (pin.id === 'drawing') await RapierBundledPlugins.need('letters');
		if (pin.needs) for (const req of pin.needs) await need(req);
		pin.started = true;
		await _rapierExecuteBootSource(spans[0]);
		const later = [...document.querySelectorAll('style[data-rapier-part]')].find(sheet => Number(sheet.dataset.rapierPart) > pin.order);
		const sheets = _rapierStyleElements(spans[1].source, later ? later.previousElementSibling
			: [...document.querySelectorAll('head > style[id^="rapier-"]:not([data-rapier-part])')].at(-1));
		for (const sheet of sheets) sheet.dataset.rapierPart = String(pin.order);
		await _rapierExecuteBootSource(spans[2]);
	}
	function need(id) {
		const pin = pins.get(id);
		if (!pin) return Promise.reject(Object.assign(new Error('This Rapier does not carry ' + id), {code: 'part_unavailable', part: id}));
		if (runs.has(id)) return runs.get(id);
		const running = run(pin).then(() => {
			say(id, 'ready');
		}, error => {
			if (!pin.started) runs.delete(id);
			if (error?.code === 'part_not_carried') say(id, 'absent');
			else {
				say(id, 'error', error);
				try { console.error('[rapier] the ' + id + ' part did not start', error); } catch (_) {}
			}
			const noun = id === 'drawing' ? 'Draw' : pin.label;
			throw Object.assign(new Error(pin.started ? 'The ' + pin.label + ' part could not start. Reload Rapier.'
				: /^Google Play /.test(String(error?.message)) ? error.message
				: error?.code === 'part_not_carried' ? 'This file was saved without ' + noun + '. Open it at rapier.website to use ' + noun + '.'
				: 'The ' + pin.label + ' part could not be loaded: ' + String(error?.message || error), {cause: error}), {code: 'part_unavailable', part: id, started: !!pin.started});
		});
		runs.set(id, running);
		return running;
	}
	async function needInstalled(id) {
		const pin = pins.get(id);
		const platform = window.RapierPlatform?.environment?.id;
		if (pin && (platform === 'android' || platform === 'native') && !sealed() && !carried(pin) && !pin.held && !runs.has(id)) {
			const url = RapierBundleIO.sameOriginUrl(PART_DIRECTORY + pin.file);
			if (!url) throw new Error('The app part has no local address');
			const bytes = await verified(pin, await RapierBundleIO.fetchBytes(url, 60000, {length: pin.bytes, cache: 'no-store'}), url);
			pin.held ||= Promise.resolve(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
		}
		return need(id);
	}
	async function forget(id) {
		const pin = pins.get(id);
		if (!pin) return false;
		for (const key of (await store().keys().catch(() => [])).filter(key => key === pin.file || String(key).startsWith('rapier-' + id + '-'))) await store().remove(key).catch(() => {});
		kept.delete(id);
		say(id, 'absent');
		return true;
	}
	async function element(id, {availableOnly = false} = {}) {
		const pin = pins.get(id);
		if (!pin) throw new Error('This Rapier does not carry ' + id);
		const text = await body(pin, availableOnly);
		return text === null ? null : '<script type="application/rapier-runtime" id="rapier-part-' + id + '">' + text + '</script>\n';
	}
	async function check(id) {
		const pin = pins.get(id);
		if (!pin || runs.has(id) || carried(pin)) return RapierParts.status(id);
		const here = local() ? false : await store().has(pin.file).catch(() => false);
		if (here) kept.add(id); else kept.delete(id);
		if (!runs.has(id)) say(id, local() ? 'carried' : here ? 'stored' : 'absent');
		return states.get(id);
	}
	function warm(id, active = false) {
		const pin = pins.get(id);
		if (!pin || local() || sealed() || carried(pin) || runs.has(id) || pin.held || pin.warmed || kept.has(id)) return false;
		if (!active && pin.bytes > 262144) {
			const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
			if (conn && (conn.saveData || conn.type === 'cellular' || (conn.downlink > 0 && conn.downlink < 8))) return false;
			if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches) return false;
		}
		if (pin.needs) for (const req of pin.needs) warm(req, active);
		pin.warmed = fetched(pin, true);
		pin.warmed.catch(() => { pin.warmed = null; });
		return true;
	}
	async function keepSmall() {
		const conn = typeof navigator !== 'undefined' ? navigator.connection : null;
		if (local() || sealed() || globalThis.RAPIER_ASSET_BASE !== undefined || [...pins.values()].some(carried) || (typeof navigator !== 'undefined' && navigator.onLine === false) || (conn && (conn.saveData || conn.type === 'cellular'))) return;
		const wanted = new Set();
		for (const pin of pins.values()) if (pin.keep) wanted.add(pin.id);
		for (let grew = true; grew;) { grew = false; for (const id of [...wanted]) for (const req of pins.get(id)?.needs || []) if (pins.has(req) && !wanted.has(req)) { wanted.add(req); grew = true; } }
		for (const pin of pins.values()) {
			if (!wanted.has(pin.id) || carried(pin) || runs.has(pin.id) || pin.held || kept.has(pin.id) || await store().has(pin.file).catch(() => true)) continue;
			let bytes;
			try { bytes = await fetched(pin, true); } catch (_) { continue; }
			if (!await store().put(pin.file, {bytes, savedAt: Date.now(), format: pin.format || FORMAT, sri: pin.sri, size: pin.bytes, release: pin.release}).catch(() => false)) return;
			kept.add(pin.id); await dropOlder(pin);
			if (!states.has(pin.id)) say(pin.id, 'stored');
		}
	}
	const keepLater = () => setTimeout(() => { if (globalThis._rapierCanvasFirst || document.documentElement?.classList.contains('rapier-draw-start')) { keepLater(); return; } const run = () => { keepSmall().catch(() => {}); }; if (typeof requestIdleCallback === 'function') requestIdleCallback(run, {timeout: 10000}); else setTimeout(run, 1000); }, 3000);
	try { if (typeof setTimeout === 'function') { if (document.readyState === 'complete') keepLater(); else addEventListener('load', keepLater, {once: true}); } } catch (_) {}
	try {
		const doorParts = {'/jxl': 'jxl', '/notes': 'notes', '/draw': 'drawing', '/paint': 'drawing', '/watercolor': 'watercolorpage', '/convert': 'convert', '/markdown-to-pdf': 'convert', '/markdown-to-word': 'convert', '/word-to-markdown': 'convert', '/pdf-to-markdown': 'convert', '/diff': 'diff', '/diagrams': 'diagrams', '/math': 'mathview', '/signature': 'signature', '/commercial': 'sheets'};
		const activePart = doorParts[String(location.pathname || '').replace(/\/+$/, '')];
		if (activePart && pins.has(activePart)) queueMicrotask(() => { try { warm(activePart, true); if (activePart === 'drawing' || activePart === 'watercolorpage') warm('canvas', true); } catch (_) {} });
	} catch (_) {}
	return Object.freeze({
		has: id => pins.has(id),
		ready: id => states.get(id)?.status === 'ready',
		status: id => states.get(id) || (pins.has(id) ? {status: carried(pins.get(id)) || local() ? 'carried' : 'absent', error: null} : null),
		ids: () => [...pins.keys()],
		pin: id => pins.has(id) ? {id, label: pins.get(id).label, file: pins.get(id).file, bytes: pins.get(id).bytes, sri: pins.get(id).sri} : null,
		deletable: id => kept.has(id),
		need, needInstalled, check, warm, forget, element, sealed,
	});
})();
globalThis.RapierParts = RapierParts;
