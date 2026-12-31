// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	function currentMode() {
		if (typeof _rapierSignaturePart === 'object' && _rapierSignaturePart?.isOpen?.()) return 'sign';
		if (typeof _rapierJxlPart === 'object' && _rapierJxlPart?.state?.open) return 'jxl';
		if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) return 'draw';
		if (typeof _rapierNotesPart === 'object' && (_rapierNotesPart?.state?.open || _rapierNotesPart?.currentFile?.())) return 'notes';
		return 'docs';
	}
	function launchWord(mode) {
		return mode === 'docs' ? 'editor' : mode === 'draw' ? 'paint' : mode === 'sign' ? 'signature' : mode;
	}
	function keepsLastMode() {
		return !((typeof _rapierEmbed === 'object' && _rapierEmbed?.active) || globalThis.RAPIER_APPS_HOST === true ||
			window.self !== window.top || typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string' ||
			document.documentElement.hasAttribute('data-rapier-sealed'));
	}
	function visibleButtons(row) {
		return [...(row?.querySelectorAll('.mode-switch__btn[data-mode]') || [])]
			.filter(btn => !btn.hidden && !btn.disabled && btn.checkVisibility());
	}
	let touched = false;
	for (const type of ['pointerdown', 'keydown']) addEventListener(type, event => { if (event.isTrusted) touched = true; }, {capture: true, passive: true});
	function keepMode() {
		if (!touched || !keepsLastMode()) return;
		try {
			const word = launchWord(currentMode());
			if (RapierPreferences.read('lastMode') !== word) RapierPreferences.write('lastMode', word);
		} catch (_) {}
	}
	function renderRow(row) {
		const sw = row?.querySelector('.mode-switch');
		if (!sw) return;
		const mode = currentMode();
		const buttons = [...sw.querySelectorAll('.mode-switch__btn[data-mode]')];
		const active = buttons.find(btn => btn.dataset.mode === mode && !btn.hidden) || buttons.find(btn => !btn.hidden) || buttons[0];
		for (const btn of buttons) {
			const isCurrent = btn === active;
			btn.setAttribute('aria-checked', isCurrent ? 'true' : 'false');
			btn.tabIndex = isCurrent ? 0 : -1;
			if (isCurrent) btn.setAttribute('data-active', '');
			else btn.removeAttribute('data-active');
		}
	}
	function renderAll() {
		for (const row of document.querySelectorAll('.settings-mode-row')) renderRow(row);
		keepMode();
	}
	function openDocsMode() {
		if (typeof _rapierSignaturePart === 'object' && _rapierSignaturePart?.isOpen?.()) _rapierSignaturePart.close();
		if (typeof _rapierJxlPart === 'object' && _rapierJxlPart?.state?.open) _rapierJxlPart.close();
		if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) _rapierDrawPart?.back?.();
		if (typeof _rapierNotesPart === 'object' && (_rapierNotesPart?.state?.open || _rapierNotesPart?.currentFile?.())) void _rapierNotesPart.editor();
	}
	async function switchMode(mode, row) {
		if (mode === 'notes' && globalThis._rapierNotesLeadOut?.()) return;
		if (typeof row?._rapierBeforeSwitch === 'function') {
			const proceed = await row._rapierBeforeSwitch(mode);
			if (proceed === false) return;
		}
		if (typeof _rapierFeelWhen === 'function' && currentMode() !== mode) _rapierFeelWhen(() => currentMode() === mode, 'press');
		const docsOverlay = typeof _rapierUi === 'object' ? _rapierUi?.refs?.settingsOverlay : document.getElementById('settings-overlay');
		if (docsOverlay?.classList.contains('open')) closeDialog(docsOverlay);
		const notesOverlay = document.getElementById('rapier-notes-settings-overlay');
		if (notesOverlay?.classList.contains('open')) {
			if (typeof _rapierNotesSettingsOpen === 'function') _rapierNotesSettingsOpen(false);
			else closeDialog(notesOverlay);
		}
		if (mode !== 'sign' && typeof _rapierSignaturePart === 'object' && _rapierSignaturePart?.isOpen?.()) _rapierSignaturePart.close();
		if (mode !== 'jxl' && typeof _rapierJxlPart === 'object' && _rapierJxlPart?.state?.open) _rapierJxlPart.close();
		if (mode !== 'draw' && typeof _rapierDrawShown === 'function' && _rapierDrawShown()) {
			await _rapierDrawPart?.back?.();
			if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) return;
		}
		if (mode !== 'notes' && typeof _rapierNotesPart === 'object' && (_rapierNotesPart?.state?.open || _rapierNotesPart?.currentFile?.())) {
			const hadNotesHistory = (_rapierNotesPart.state?.historyDepth || 0) > 0;
			await _rapierNotesPart.editor();
			if (hadNotesHistory) await new Promise(resolve => {
				let done = false;
				const finish = () => { if (!done) { done = true; removeEventListener('popstate', finish); resolve(); } };
				addEventListener('popstate', finish, {once: true});
				setTimeout(finish, 120);
			});
		}
		if (mode === 'docs') return;
		if (mode === 'notes') {
			if (typeof _rapierNotesPart === 'object' && _rapierNotesPart?.state?.open) return;
			if (typeof _rapierNotesPart === 'object' && _rapierNotesPart?.open) void _rapierNotesPart.open();
			else if (typeof _rapierPartReady === 'function') void _rapierPartReady('notes').then(done => { if (done && _rapierNotesPart?.open) void _rapierNotesPart.open(); });
			return;
		}
		if (mode === 'draw') {
			if (typeof _rapierDrawShown === 'function' && _rapierDrawShown()) return;
			if (typeof _rapierOpenDrawPart === 'function') _rapierOpenDrawPart();
			return;
		}
		if (mode === 'jxl') {
			if (typeof _rapierJxlPart === 'object' && _rapierJxlPart?.state?.open) return;
			if (typeof _rapierOpenJxlPart === 'function') _rapierOpenJxlPart();
			return;
		}
		if (mode === 'sign') {
			if (typeof _rapierSignaturePart === 'object' && _rapierSignaturePart?.isOpen?.()) return;
			if (typeof _rapierOpenSignaturePart === 'function') _rapierOpenSignaturePart();
		}
	}
	function handleKeydown(row, event) {
		const btn = event.target instanceof Element ? event.target.closest('.mode-switch__btn[data-mode]') : null;
		if (!btn) return;
		const items = visibleButtons(row);
		if (!items.length) return;
		const at = items.indexOf(btn);
		if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
			event.preventDefault();
			items[(at < 0 ? 0 : (at + 1) % items.length)].focus({preventScroll: true});
		} else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
			event.preventDefault();
			items[(at < 0 ? items.length - 1 : (at - 1 + items.length) % items.length)].focus({preventScroll: true});
		} else if (event.key === 'Home') {
			event.preventDefault();
			items[0].focus({preventScroll: true});
		} else if (event.key === 'End') {
			event.preventDefault();
			items[items.length - 1].focus({preventScroll: true});
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			event.stopPropagation();
			void switchMode(btn.dataset.mode, row);
		}
	}
	function wireRow(row, options = {}) {
		if (!row) return row;
		if (options.onBeforeSwitch) row._rapierBeforeSwitch = options.onBeforeSwitch;
		if (row.dataset.modeWired === 'true') return row;
		row.dataset.modeWired = 'true';
		const sw = row.querySelector('.mode-switch');
		if (!sw) return row;

		sw.addEventListener('keydown', event => handleKeydown(row, event));
		sw.addEventListener('click', event => {
			const btn = event.target instanceof Element ? event.target.closest('.mode-switch__btn[data-mode]') : null;
			if (!btn) return;
			event.stopPropagation();
			void switchMode(btn.dataset.mode, row);
		});

		renderRow(row);
		return row;
	}
	function createModeSelector(options = {}) {
		const template = document.getElementById('settings-mode-row');
		if (!template) return null;
		const row = template.cloneNode(true);
		row.removeAttribute('id');
		delete row.dataset.modeWired;
		for (const el of row.querySelectorAll('[id]')) el.removeAttribute('id');
		if (options.labeled === false || options.bare === true) row.classList.add('settings-mode-row--bare');
		if (options.host) row.dataset.modeHost = options.host;
		return wireRow(row, options);
	}
	function createModeMenu(root, host) {
		const row = createModeSelector({labeled: false, host});
		if (!row) return null;
		const kebab = document.createElement('button'), menu = document.createElement('div');
		menu.id = 'rapier-' + host + '-menu'; menu.className = 'rapier-mode-menu'; menu.hidden = true; menu.append(row);
		kebab.type = 'button'; kebab.className = 'icon-btn rapier-mode-kebab';
		kebab.setAttribute('aria-label', 'modes'); kebab.setAttribute('aria-expanded', 'false'); kebab.setAttribute('aria-controls', menu.id);
		kebab.append(document.querySelector('#btn-overflow svg').cloneNode(true));
		const show = on => {
			menu.hidden = !on; kebab.setAttribute('aria-expanded', String(on));
			if (on) { renderRow(row); _rapierSwitchSlide?.(row); }
		};
		kebab.addEventListener('click', () => show(menu.hidden));
		root.addEventListener('pointerdown', event => { if (!menu.hidden && !menu.contains(event.target) && !kebab.contains(event.target)) show(false); });
		root.addEventListener('keydown', event => { if (event.key === 'Escape' && !menu.hidden) { event.stopPropagation(); show(false); kebab.focus(); } }, true);
		return {kebab, menu, hide: () => show(false)};
	}

	addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') keepMode(); });
	addEventListener('pagehide', keepMode);
	const watch = () => new MutationObserver(keepMode).observe(document.body, {childList: true, attributes: true, attributeFilter: ['class']});
	if (document.body) watch(); else addEventListener('DOMContentLoaded', watch, {once: true});

	globalThis._rapierCurrentMode = currentMode;
	globalThis._rapierRenderModeSelector = renderAll;
	globalThis._rapierOpenDocsMode = openDocsMode;
	globalThis._rapierWireModeSelector = wireRow;
	globalThis._rapierCreateModeSelector = createModeSelector;
	globalThis._rapierCreateModeMenu = createModeMenu;
})();
