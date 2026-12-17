// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const versionMeta = () => {
		const raw = document.querySelector('meta[name="rapier-version"]')?.content?.trim() || '';
		return /^\d+\.\d+(?:\.\d+)?$/.test(raw) ? raw : '0.0';
	};
	const proUnlocked = () => {
		const pro = globalThis.RapierPlatform?.pro;
		if (!pro?.supported) return pro?.offered !== true;
		try { return !!globalThis.RapierPro?.proStateUnlocked?.(pro.state?.()); }
		catch (_) { return false; }
	};

	globalThis._rapierWatercolorRequireFeature = function () {
		if (proUnlocked()) return true;
		if (typeof _rapierWatercolorProOffer === 'function') _rapierWatercolorProOffer();
		return false;
	};
	globalThis._rapierWatercolorOpenProSheet = function () {
		if (typeof _rapierWatercolorProOffer === 'function') _rapierWatercolorProOffer();
	};

	globalThis.RapierAdultGate = Object.freeze({check: _rapierAdultGate});

	let activeConfirmId = '', reopenSettingsOnCancel = false;
	function resolveConfirm(answer) {
		const overlay = document.getElementById('confirm-overlay');
		if (!overlay || !activeConfirmId) return;
		const id = activeConfirmId, reopen = reopenSettingsOnCancel && answer === false;
		activeConfirmId = '';
		reopenSettingsOnCancel = false;
		closeDialog(overlay);
		rapierResolveConfirm(id, answer);
		if (reopen) openSettings();
	}
	globalThis._rapierWatercolorConfirm = function (request) {
		const overlay = document.getElementById('confirm-overlay');
		if (!overlay) return false;
		const requestId = String(request.requestId || '');
		if (!requestId) return false;
		if (activeConfirmId) rapierResolveConfirm(activeConfirmId, false);
		const settings = document.getElementById('settings-overlay');
		reopenSettingsOnCancel = !!settings?.classList?.contains('open');
		if (reopenSettingsOnCancel) closeDialog(settings);
		activeConfirmId = requestId;
		const title = document.getElementById('confirm-title');
		const message = document.getElementById('confirm-message');
		const note = document.getElementById('confirm-note');
		const accept = document.getElementById('confirm-accept');
		const secondary = document.getElementById('confirm-secondary');
		const third = document.getElementById('confirm-third');
		const cancel = document.getElementById('confirm-cancel');
		title.textContent = String(request.title || 'confirm').slice(0, 120);
		if (title.parentElement) title.parentElement.hidden = !!request.bare;
		message.textContent = String(request.message || '');
		message.style.whiteSpace = 'pre-line';
		note.textContent = String(request.note || '');
		note.hidden = !request.note;
		accept.textContent = String(request.confirmLabel || 'continue').slice(0, 60);
		const secLabel = request.secondaryLabel ? String(request.secondaryLabel).slice(0, 60) : '';
		secondary.hidden = !secLabel;
		secondary.textContent = secLabel || 'discard';
		const thirdLabel = request.thirdLabel ? String(request.thirdLabel).slice(0, 60) : '';
		third.hidden = !thirdLabel;
		third.textContent = thirdLabel || 'third';
		accept.dataset.pop = request.destructive && !secLabel ? 'destructive' : 'affirm';
		secondary.dataset.pop = request.destructive ? 'destructive' : 'affirm';
		accept.parentElement.toggleAttribute('data-pop-plain', !!request.plain && !request.destructive);
		accept.onclick = () => resolveConfirm(true);
		secondary.onclick = secLabel ? () => resolveConfirm('secondary') : null;
		third.onclick = thirdLabel ? () => resolveConfirm('third') : null;
		cancel.onclick = () => resolveConfirm(false);
		if (typeof _rapierPopArrange === 'function') _rapierPopArrange(accept.parentElement);
		openDialog(overlay, {panel: '.settings-panel', onEscape: () => resolveConfirm(false)});
		return true;
	};

	function openExternalLink(href) {
		const raw = String(href || '').trim();
		if (!/^(?:https?:\/\/|mailto:)/i.test(raw)) return false;
		let target = '';
		try {
			const url = new URL(raw);
			if (!/^(?:https?:|mailto:)$/i.test(url.protocol)) return false;
			if (url.origin === 'https://rapier.website' && !url.search && !url.hash && /^\/privacy\/?$/.test(url.pathname)) {
				openPrivacy();
				return true;
			}
			target = url.href;
		} catch (_) { return false; }
		const hostOpen = globalThis.RapierPlatform?.host?.externalOpen;
		if (typeof hostOpen === 'function') {
			Promise.resolve(hostOpen(target)).catch(() => showToast('Couldn’t open link', 'error'));
			return true;
		}
		try { window.open(target, '_blank', 'noopener,noreferrer'); return true; }
		catch (_) { return false; }
	}

	function syncThemeSwitch() {
		const sw = document.getElementById('switch-theme');
		if (!sw) return;
		const val = typeof RapierPreferences?.look === 'function' ? RapierPreferences.look('theme')
			: typeof RapierPreferences?.read === 'function' ? RapierPreferences.read('theme') : 'system';
		if (typeof renderSwitch === 'function') renderSwitch(sw, val);
	}
	function openSettings() {
		const overlay = document.getElementById('settings-overlay');
		if (!overlay) return;
		const title = document.getElementById('settings-panel-title');
		if (title) title.textContent = 'watercolor by rapier.website V' + versionMeta();
		try { globalThis._rapierWatercolorSettingsShape?.(); } catch (_) {}
		openDialog(overlay, {panel: '.settings-panel', onEscape: () => closeDialog(overlay)});
		syncThemeSwitch();
	}
	function openPrivacy() {
		closeDialog(document.getElementById('settings-overlay'));
		const overlay = document.getElementById('privacy-overlay');
		if (!overlay) return;
		openDialog(overlay, {panel: '.settings-panel', onEscape: () => closePrivacy()});
	}
	function closePrivacy() {
		closeDialog(document.getElementById('privacy-overlay'));
		openSettings();
	}
	function openLicenses() {
		closeDialog(document.getElementById('settings-overlay'));
		const overlay = document.getElementById('licenses-overlay');
		if (!overlay) return;
		openDialog(overlay, {panel: '.settings-panel', onEscape: () => closeLicenses()});
		const title = document.getElementById('licenses-app-title');
		if (title) title.textContent = 'Rapier v' + versionMeta() + ' · copyright 2026 · AGPL-3.0-only';
		const commercial = document.getElementById('licenses-commercial');
		if (commercial) {
			const sells = globalThis.RapierPlatform?.pro?.supported === true || globalThis.RapierPlatform?.pro?.offered === true;
			if (!sells) commercial.removeAttribute('href');
			else commercial.href = 'https://rapier.website/commercial';
		}
		for (const notice of overlay.querySelectorAll('.license-text[data-license="rapier-mit"]')) {
			if (typeof RAPIER_MIT_NOTICE === 'string') notice.textContent = RAPIER_MIT_NOTICE;
		}
		for (const notice of overlay.querySelectorAll('.license-text[data-license="pretext"]')) {
			notice.textContent = globalThis.RapierArtifactLayoutDependencies?.license || '';
		}
	}
	function closeLicenses() {
		closeDialog(document.getElementById('licenses-overlay'));
		openSettings();
	}

	function reviewDoor() {
		const pro = globalThis.RapierPlatform?.pro;
		return pro?.supported && typeof pro.review === 'function' ? pro.review : null;
	}
	async function redeemReview() {
		const door = reviewDoor();
		if (!door) return;
		const field = document.getElementById('about-review-code');
		const code = String(field?.value || '').trim();
		if (!code) return;
		field.value = '';
		try {
			await door(code);
			const state = globalThis.RapierPlatform?.pro?.state?.();
			const unlocked = proUnlocked();
			if (unlocked) {
				const row = document.getElementById('about-review-row');
				if (row) row.hidden = true;
			}
			if (state?.message) showToast(String(state.message), unlocked ? 'success' : 'info');
		} catch (_) {
			showToast('Couldn’t check access.', 'info');
		}
	}

	function mount() {
		const trigger = document.getElementById('btn-overflow');
		if (trigger) trigger.addEventListener('click', openSettings);
		const settings = document.getElementById('settings-overlay');
		if (settings) {
			settings.addEventListener('click', event => { if (event.target === settings) closeDialog(settings); });
			settings.querySelector('[data-action="settings-close"]')?.addEventListener('click', () => closeDialog(settings));
			settings.querySelector('[data-action="privacy"]')?.addEventListener('click', openPrivacy);
			settings.querySelector('[data-action="licenses"]')?.addEventListener('click', openLicenses);
		}
		const privacy = document.getElementById('privacy-overlay');
		if (privacy) {
			privacy.addEventListener('click', event => { if (event.target === privacy) closePrivacy(); });
			privacy.querySelector('[data-action="privacy-close"]')?.addEventListener('click', closePrivacy);
		}
		const licenses = document.getElementById('licenses-overlay');
		if (licenses) {
			licenses.addEventListener('click', event => { if (event.target === licenses) closeLicenses(); });
			licenses.querySelector('[data-action="licenses-close"]')?.addEventListener('click', closeLicenses);
			licenses.querySelector('[data-action="licenses-source"]')?.addEventListener('click', () => {
				if (typeof rapierDownloadSource === 'function') void rapierDownloadSource();
			});
		}
		const confirmOverlay = document.getElementById('confirm-overlay');
		if (confirmOverlay) {
			confirmOverlay.addEventListener('click', event => { if (event.target === confirmOverlay) resolveConfirm(false); });
		}
		const themeSwitch = document.getElementById('switch-theme');
		if (themeSwitch) {
			themeSwitch.addEventListener('click', event => {
				const button = event.target instanceof Element ? event.target.closest('button[data-value]') : null;
				if (!button) return;
				const value = button.dataset.value;
				try { RapierPreferences?.write?.('theme', value); } catch (_) {}
				if (typeof applyTheme === 'function') applyTheme(value);
				syncThemeSwitch();
			});
		}
		const aboutName = document.getElementById('about-name');
		if (aboutName) {
			let taps = 0, startedAt = 0, bound = false;
			aboutName.addEventListener('click', () => {
				if (!reviewDoor() || proUnlocked()) return;
				const now = Date.now();
				if (now - startedAt > 3000) { startedAt = now; taps = 0; }
				if (++taps < 7) return;
				taps = 0;
				const row = document.getElementById('about-review-row');
				const field = document.getElementById('about-review-code');
				if (!row || !field) return;
				row.hidden = false;
				row.scrollIntoView?.({block: 'center'});
				if (!bound) {
					bound = true;
					field.addEventListener('keydown', evt => {
						if (evt.key !== 'Enter' || evt.isComposing) return;
						evt.preventDefault();
						void redeemReview();
					});
				}
				field.focus();
			});
		}
		document.getElementById('about-review')?.addEventListener('click', () => { void redeemReview(); });
		if (document.documentElement.dataset.rapierExternalLinks !== '1') {
			document.documentElement.dataset.rapierExternalLinks = '1';
			document.addEventListener('click', event => {
				const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
				if (!link) return;
				if (link.target !== '_blank' && typeof globalThis.RapierPlatform?.host?.externalOpen !== 'function') return;
				const href = link.getAttribute('href') || '';
				if (!openExternalLink(href)) return;
				event.preventDefault();
				event.stopPropagation();
			});
		}
		window.addEventListener('rapier:pro-changed', () => {
			if (proUnlocked()) {
				const row = document.getElementById('about-review-row');
				if (row) row.hidden = true;
			}
		});
	}

	if (typeof document !== 'undefined') {
		if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once: true});
		else mount();
	}
})();
