// SPDX-License-Identifier: MIT
export function __rapierCreateDocxStyleRenderer(runtime) {
  const {_rapierArtifactHighlight, _rapierArtifactPreference, _rapierArtifactStyles, _rapierLanguageClass, _rapierPaintCode, document} = runtime;
function _rapierDocxRenderStyles(root) {
	const codes = Array.from(root.querySelectorAll('pre > code'));
	for (const code of codes) {
		const lang = _rapierLanguageClass(code);
		if (lang) _rapierPaintCode(code, _rapierArtifactHighlight(code.textContent || '', lang));
	}
	const coloured = codes.filter(code => code.querySelector('span'));
	const quotes = Array.from(root.querySelectorAll('blockquote'));
	const diagrams = Array.from(root.querySelectorAll('svg.pele'));
	if (!coloured.length && !quotes.length && !diagrams.length) return;
	const frame = document.createElement('iframe');
	frame.setAttribute('aria-hidden', 'true');
	frame.style.cssText = 'position:fixed;left:-100000px;top:0;width:1px;height:1px;border:0;pointer-events:none';
	document.body.appendChild(frame);
	try {
		const into = frame.contentDocument;
		if (!into?.body) throw new Error('Word text styles could not be read.');
		into.open(); into.write('<!doctype html><html><head></head><body></body></html>'); into.close();
		into.documentElement.setAttribute('data-rapier-theme', 'light');
		into.documentElement.setAttribute('data-highlights', _rapierArtifactPreference('highlights', ['accent', 'standard']));
		into.body.className = 'light';
		const sheet = into.createElement('style');
		sheet.textContent = _rapierArtifactStyles('light', false, false);
		into.head.appendChild(sheet);
		const surface = into.createElement('div'); surface.className = 'md-render';
		surface.setAttribute('data-md-theme', 'light'); into.body.appendChild(surface);
		const canvas = into.createElement('canvas'); canvas.width = canvas.height = 1;
		const paint = canvas.getContext('2d'), colours = new Map();
		if (!paint) throw new Error('Word text colors could not be read.');
		const hex = colour => {
			if (!colours.has(colour)) {
				paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 1, 1);
				paint.fillStyle = colour; paint.fillRect(0, 0, 1, 1);
				colours.set(colour, '#' + Array.from(paint.getImageData(0, 0, 1, 1).data).slice(0, 3)
					.map(byte => byte.toString(16).padStart(2, '0')).join(''));
			}
			return colours.get(colour);
		};
		for (const diagram of diagrams) {
			const host = into.createElement('div'); host.className = 'diagram-block';
			const probe = into.importNode(diagram, true); host.appendChild(probe); surface.appendChild(host);
			const originals = [diagram, ...diagram.querySelectorAll('*')];
			[probe, ...probe.querySelectorAll('*')].forEach((element, index) => {
				const computed = into.defaultView.getComputedStyle(element), target = originals[index];
				for (const property of ['fill', 'stroke', 'color', 'stop-color', 'stroke-width', 'stroke-dasharray',
					'font-family', 'font-size', 'font-weight', 'font-style', 'rx', 'ry']) {
					const value = computed.getPropertyValue(property);
					if (value && !/url\(/i.test(value)) target.style.setProperty(property, value);
				}
			});
			host.remove();
		}
		for (const code of coloured) {
			const pre = into.createElement('pre'), probe = into.importNode(code, true);
			pre.appendChild(probe); surface.appendChild(pre);
			const originals = Array.from(code.querySelectorAll('span'));
			Array.from(probe.querySelectorAll('span')).forEach((span, index) => {
				const style = into.defaultView.getComputedStyle(span), target = originals[index];
				target.style.color = hex(style.color);
				target.style.fontWeight ||= style.fontWeight === style.getPropertyValue('--md-fw-semibold').trim() ? 'bold' : style.fontWeight;
				target.style.fontStyle = style.fontStyle;
			});
			pre.remove();
		}
		const quoteProbes = new Map();
		for (const quote of quotes) {
			const probe = into.createElement('blockquote'); probe.className = quote.className;
			probe.style.borderInlineStartColor = quote.style.borderInlineStartColor;
			const parent = quoteProbes.get(quote.parentElement?.closest('blockquote')) || surface;
			parent.appendChild(probe); quoteProbes.set(quote, probe);
		}
		for (const [quote, probe] of quoteProbes)
			quote.style.borderInlineStartColor = hex(into.defaultView.getComputedStyle(probe).borderInlineStartColor);
	} finally { frame.remove(); }
}
  return {_rapierDocxRenderStyles};
}
