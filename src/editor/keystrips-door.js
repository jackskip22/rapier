// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	if (typeof RapierParts === 'undefined' || !RapierParts.has('keystrips') || RapierParts.ready('keystrips')) return;
	const coarse = matchMedia('(pointer: coarse)');
	const load = () => {
		if (!coarse.matches) return;
		document.removeEventListener('focusin', load);
		void RapierParts.need('keystrips').catch(() => document.addEventListener('focusin', load));
	};
	document.addEventListener('focusin', load);
})();
