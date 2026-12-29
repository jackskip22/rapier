// SPDX-License-Identifier: AGPL-3.0-only
const RAPIER_WATERCOLOR_APPS = Object.freeze([
	Object.freeze({label: 'Windows', href: 'https://apps.microsoft.com/detail/9P0C7CK0G1CM'}),
	Object.freeze({label: 'Android', href: ''}),
	Object.freeze({label: 'iPhone and iPad', href: ''}),
]);
function _rapierWatercolorPageWanted() {
	try {
		const environment = globalThis.RapierPlatform?.environment;
		return RAPIER_DRAW_DOOR_AT_BIRTH === 'watercolor' && /^\/watercolor\/?$/.test(String(location.pathname || '')) &&
			window.self === window.top && environment?.id === 'web' && !environment.native && !environment.app &&
			globalThis.RAPIER_APPS_HOST !== true;
	} catch (_) { return false; }
}
function _rapierWatercolorPageShow() {
	const make = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
	const root = make('div', 'rapier-jxl-view rapier-watercolor-page');
	root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Watercolor');
	const bar = make('div', 'rapier-jxl-view__bar'), heading = make('div', 'rapier-jxl-view__heading'), shut = make('button', 'navigator-close');
	heading.append(make('div', 'rapier-jxl-view__title', 'Watercolor'));
	shut.type = 'button'; shut.setAttribute('aria-label', 'close');
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
	for (const [name, value] of [['width', '22'], ['height', '22'], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
		['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(name, value);
	for (const [x1, y1, x2, y2] of [['18', '6', '6', '18'], ['6', '6', '18', '18']]) {
		const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
		line.setAttribute('x1', x1); line.setAttribute('y1', y1); line.setAttribute('x2', x2); line.setAttribute('y2', y2);
		svg.append(line);
	}
	shut.append(svg);
	bar.append(heading, shut);
	const body = make('div', 'rapier-jxl-view__body');
	body.append(make('p', 'rapier-jxl-view__note', 'Watercolor that flows, mixes and dries like paint on paper.'));
	const apps = RAPIER_WATERCOLOR_APPS.filter(app => app.href);
	if (apps.length) {
		const part = make('div', 'rapier-watercolor-page__part');
		part.append(make('p', 'rapier-watercolor-page__label', 'Get the app:'));
		for (const app of apps) {
			const link = make('a', 'settings-action-btn', app.label);
			link.href = app.href; link.target = '_blank'; link.rel = 'noopener';
			part.append(link);
		}
		body.append(part);
	}
	const web = make('div', 'rapier-watercolor-page__part'), paint = make('button', 'settings-action-btn', 'Paint now');
	paint.type = 'button';
	web.append(make('p', 'rapier-watercolor-page__label', 'Or paint here:'), paint);
	body.append(web, _rapierToolAlso('/watercolor'));
	root.append(bar, body);
	const close = () => {
		root.remove();
		if (typeof _rapierHoldBehind === 'function') _rapierHoldBehind(inert, false);
		document.removeEventListener('keydown', escape, true);
	};
	const escape = event => { if (event.key === 'Escape' && !event.isComposing) { event.preventDefault(); leave(); } };
	const leave = () => {
		close();
		try { history.replaceState(history.state, '', '/' + location.search); } catch (_) {}
		if (typeof _rapierDrawOfferArrival === 'function') _rapierDrawOfferArrival();
	};
	shut.addEventListener('click', leave);
	paint.addEventListener('click', async () => {
		if (typeof rapierOpenDraw !== 'function' && (typeof _rapierPartReady !== 'function' || !await _rapierPartReady('drawing'))) return;
		close();
		_rapierDrawState.painterNext = true;
		try { rapierOpenDraw( null,  'water'); } finally { _rapierDrawState.painterNext = false; }
		_rapierDrawOfferArrival();
	});
	document.addEventListener('keydown', escape, true);
	document.body.append(root);
	const inert = [], hold = () => { if (root.isConnected && typeof _rapierPageBehind === 'function') inert.push(..._rapierPageBehind(root)); };
	hold(); globalThis._rapierEditorRestReady?.then(hold, () => {});
	paint.focus({preventScroll: true});
	return root;
}
if (typeof window !== 'undefined' && typeof RAPIER_DRAW_DOOR_AT_BIRTH !== 'undefined' && RAPIER_DRAW_DOOR_AT_BIRTH === 'watercolor' && _rapierWatercolorPageWanted()) {
	const booted = globalThis._rapierCanvasFirst === true || typeof _rapierBootFactsPublished === 'undefined' ? Promise.resolve() : _rapierBootFactsPublished;
	booted.then(() => {
		if (globalThis._rapierDrawDoorYielded === true || globalThis._rapierDrawDoorHandled === true) return;
		globalThis._rapierDrawDoorHandled = true;
		if (!document.querySelector('.rapier-watercolor-page:not([data-rapier-early-part])')) _rapierWatercolorPageShow();
		setTimeout(() => { if (typeof RapierParts !== 'undefined' && RapierParts.has('drawing')) RapierParts.need('drawing').catch(() => {}); }, 1500);
	}).finally(() => {
		if (typeof _rapierDrawStartClass === 'function') _rapierDrawStartClass(false);
		if (globalThis._rapierCanvasFirst === true && typeof _rapierRevealFirstScreen === 'function') _rapierRevealFirstScreen();
	});
}
