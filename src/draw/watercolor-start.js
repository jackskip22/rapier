// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const applySavedTheme = () => {
		try {
			const value = typeof RapierPreferences?.read === 'function' ? RapierPreferences.read('theme') : 'system';
			if (typeof applyTheme === 'function') applyTheme(value);
		} catch (_) {}
	};
	const start = async () => {
		applySavedTheme();
		document.body.classList.add('rapier-first-ready');
		try {
			RapierPreferences?.subscribe?.('theme', value => { if (typeof applyTheme === 'function') applyTheme(value); });
			matchMedia('(prefers-color-scheme: light)')?.addEventListener?.('change', () => {
				if (RapierPreferences?.read?.('theme') === 'system' && typeof applyTheme === 'function') applyTheme('system');
			});
		} catch (_) {}
		const platform = globalThis.RapierPlatform;
		const ready = typeof platform?.environment?.ready === 'function' ? platform.environment.ready().catch(() => {}) : Promise.resolve();
		const drawing = typeof RapierParts?.need === 'function'
			? RapierParts.need('drawing').catch(error => { console.error('Watercolor could not load its painting', error); })
			: Promise.resolve();
		await Promise.all([ready, drawing]);
		applySavedTheme();
		let documentConsumed = false;
		try { documentConsumed = !!(await globalThis.RapierDocumentPort?.restoreBoot?.()); }
		catch (error) { console.error('Watercolor could not restore its painting', error); }
		if (!documentConsumed && !globalThis.RapierDocumentPort?.filename?.()) {
			try { platform?.host?.publishTitle?.(''); } catch (_) {}
			try { void platform?.host?.publishDirty?.(false); } catch (_) {}
		}
		if (typeof _rapierBootstrapRuntime === 'object' && _rapierBootstrapRuntime) _rapierBootstrapRuntime.complete = true;
		_rapierPublishBootFacts();
		try { globalThis.RapierDocumentPort?.backHold?.(); } catch (_) {}
		await new Promise(resolve => setTimeout(resolve, 0));
		try { platform?.files?.finishBoot?.({documentConsumed}); } catch (_) {}
		void _rapierEarlyActsPlay();
	};
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void start(); }, {once: true});
	else queueMicrotask(() => { void start(); });
})();
