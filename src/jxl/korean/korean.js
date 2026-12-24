// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const WORDS = KOREAN_WORDS, CSS = KOREAN_CSS, FONTS = KOREAN_FONTS, {lang: LANG, family: FAMILY, range: RANGE, weight: WEIGHT} = KOREAN_LANGUAGE;
	const SIZE = '[\\d,.]+ (?:B|KB|MB|GB|TB)', HOLES = {n: '[\\d,.]+', m: '[\\d,.]+', s: SIZE, z: SIZE, d: '\\d[\\d,.]* × .+', t: '.+', u: '.+', name: '.+'};
	const HOLE = /\{(n|m|s|z|d|t|u|name)\}/g, TERM = {t: 1, u: 1};
	const patterns = Object.entries(WORDS).filter(([english]) => english.search(HOLE) >= 0).map(([english, korean]) => {
		const holes = [...english.matchAll(HOLE)].map(([, hole]) => hole);
		return {holes, korean, plain: english.replace(HOLE, '').length, named: holes.includes('name') && !holes.includes('t'),
			shape: new RegExp('^' + english.split(HOLE).map((part, at) => at % 2 ? '(' + HOLES[part] + ')' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('') + '$')};
	}).sort((a, b) => a.named - b.named || b.plain - a.plain);
	const exact = text => Object.hasOwn(WORDS, text) && text.search(HOLE) < 0 ? WORDS[text] : null;
	function one(text, whole) {
		const said = exact(text);
		if (said !== null) return said;
		for (const {holes, korean, named, shape} of patterns) {
			if (named && !whole) continue;
			const found = shape.exec(text);
			if (!found) continue;
			const value = {};
			if (holes.every((hole, at) => (value[hole] = TERM[hole] ? line(found[at + 1], false) : found[at + 1]) !== null)) return korean.replace(HOLE, (_, hole) => value[hole]);
		}
		return null;
	}
	function line(text, whole) {
		const said = one(text, whole);
		if (said !== null) return said;
		for (const mark of ['\n', ' · ']) {
			if (!text.includes(mark)) continue;
			let any = false;
			const parts = text.split(mark).map(part => { const own = mark === '\n' ? line(part, whole) : one(part, false); if (own !== null) any = true; return own ?? part; });
			if (any) return parts.join(mark);
		}
		return null;
	}
	function sentence(text, only = false) {
		const [, before, own, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
		if (!/[A-Za-z]/.test(own)) return null;
		const said = only ? exact(own) : line(own, true);
		return said === null || said === own ? null : before + said + after;
	}

	const VIEW = '.rapier-jxl-view', PLACES = [VIEW, 'dialog.link-dialog__overlay', '.rapier-progress', '.toast', '#sr-live', '#confirm-overlay', '#info-overlay', '#rapier-jxl-large-photo', '.rapier-jxl-view__tip', '.rapier-jxl-crop', '[id^="rapier-converter-"]', '.rapier-image-lightbox', '.video-trim-host'].join(',');
	const NAMES = '.rapier-jxl-view__row-name,.rapier-jxl-crop__name', QUIET = 'script,style,[contenteditable="true"],#editor-blocks', LABELS = ['aria-label', 'aria-valuetext', 'placeholder', 'title', 'alt'];
	const placeOf = element => {
		const place = element?.closest?.(PLACES);
		if (!place || element.closest(QUIET) || !place.matches(VIEW) && !document.querySelector(VIEW)) return null;
		if (place.lang !== LANG) place.lang = LANG;
		return place;
	};
	const switches = new Set();
	const letters = new Set(Object.values(WORDS).join('')), WIDE = /[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uffef]|[\ud840-\ud8ff]/;
	const drawn = (element, text) => {
		if (!element) return;
		const lacks = [...text].some(letter => WIDE.test(letter) && !letters.has(letter));
		if (lacks !== element.hasAttribute('data-own-font')) element.toggleAttribute('data-own-font', lacks);
	};
	function words(node) {
		const element = node.parentElement;
		if (!node.data.trim() || !placeOf(element) || element.closest('textarea')) return;
		say1(node, element);
		drawn(element, element.childElementCount ? node.data : element.textContent);
	}
	function say1(node, element) {
		const said = element.closest('[data-copy]') ? node.data.split(' · ').map((part, at) => at ? one(part, false) ?? part : part).join(' · ') : sentence(node.data, !!element.closest(NAMES));
		if (said === null || said === node.data) return;
		node.data = said;
		const group = element.closest('.theme-switcher');
		if (group) switches.add(group);
	}
	function label(element, name) {
		const text = element.getAttribute(name);
		if (!text || !placeOf(element)) return;
		const said = sentence(text, name === 'alt' || name === 'title');
		if (said === null) return;
		if (name === 'aria-label') element.dataset.english = text;
		element.setAttribute(name, said);
	}
	function all(node) {
		if (node.nodeType === 3) { words(node); return; }
		if (node.nodeType !== 1) return;
		for (const name of LABELS) if (node.hasAttribute(name)) label(node, name);
		for (const child of [...node.childNodes]) all(child);
	}
	const settle = () => { for (const group of switches) if (group.isConnected && typeof _rapierSwitchSlide === 'function') _rapierSwitchSlide(group); switches.clear(); };
	let stood = false;
	const put = records => {
		const stands = !!document.querySelector(VIEW);
		if (stands && !stood) for (const place of document.querySelectorAll(PLACES)) all(place);
		stood = stands;
		for (const record of records) {
			if (record.type === 'childList') record.addedNodes.forEach(all);
			else if (record.type === 'characterData') words(record.target);
			else label(record.target, record.attributeName);
		}
		settle();
	};
	const seen = new MutationObserver(records => queueMicrotask(() => put(records)));
	globalThis.RapierSaid = Object.freeze({say: text => sentence(text) ?? text});
	void (async () => {
		if (typeof FontFace !== 'function') return;
		for (const address of FONTS) {
			const answer = await fetch(address);
			if (!answer.ok) throw new Error('font ' + answer.status);
			document.fonts.add(await new FontFace(FAMILY, await answer.arrayBuffer(), {weight: WEIGHT, unicodeRange: RANGE}).load());
		}
	})().catch(error => console.warn(FAMILY + ' font', error));
	const style = document.createElement('style');
	style.textContent = CSS;
	const start = () => {
		(document.head || document.documentElement).append(style);
		seen.observe(document.documentElement, {subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: LABELS});
		all(document.documentElement); settle();
	};
	if (document.documentElement) start();
	else new MutationObserver((_, wait) => { if (document.documentElement) { wait.disconnect(); start(); } }).observe(document, {childList: true});
})();
