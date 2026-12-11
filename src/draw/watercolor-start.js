// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const start = () => {
		document.body.classList.add('rapier-first-ready');
		RapierParts.need('drawing').catch(error => console.error('Watercolor could not load its painting', error));
		_rapierPublishBootFacts();
	};
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, {once: true});
	else queueMicrotask(start);
})();
