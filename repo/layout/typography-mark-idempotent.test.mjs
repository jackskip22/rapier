import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from '../tools/node_modules/jsdom/lib/api.js';

const makeCanvasCtx = () => {
	const ctx = {
		font: '',
		letterSpacing: '0px',
		measureText(s) {
			const ls = parseFloat(ctx.letterSpacing) || 0;
			return {width: s.length * 8 + Math.max(0, s.length - 1) * ls, actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 4};
		},
	};
	return ctx;
};
globalThis.OffscreenCanvas = class { getContext() { return makeCanvasCtx(); } };

const dom = new JSDOM('<!doctype html><html><body><div id="host" class="block-read"></div></body></html>', {url: 'https://rapier.website/'});
Object.defineProperty(dom.window.navigator, 'userAgent', {value: 'Mozilla/5.0 Chrome/156.0.0.0', configurable: true});
globalThis.document = dom.window.document;
dom.window.HTMLCanvasElement.prototype.getContext = () => makeCanvasCtx();
dom.window.document.fonts = {status: 'loaded', check: () => true, [Symbol.iterator]: () => [][Symbol.iterator]()};
dom.window.matchMedia = () => ({matches: false, addEventListener() {}, removeEventListener() {}});
const rawGcs = dom.window.getComputedStyle.bind(dom.window);
dom.window.getComputedStyle = (el, pseudo) => {
	if (pseudo) return {content: 'none', width: '0px', height: '0px', fontSize: '16px', fontFamily: 'serif'};
	const base = rawGcs(el);
	return new Proxy(base, {
		get(t, prop) {
			if (prop === 'transform') return 'none';
			if (prop === 'zoom') return '1';
			if (prop === 'whiteSpace') return 'normal';
			if (prop === 'cssFloat') return 'none';
			if (prop === 'position') return 'static';
			if (prop === 'display') return el.tagName === 'SPAN' ? 'inline' : 'block';
			if (prop === 'fontSize') return '16px';
			if (prop === 'fontWeight') return '400';
			if (prop === 'fontFamily') return 'serif';
			if (prop === 'textAlign') return 'left';
			if (prop === 'fontStyle' || prop === 'fontStretch' || prop === 'letterSpacing' || prop === 'wordSpacing' || prop === 'lineHeight') return 'normal';
			if (prop === 'direction') return 'ltr';
			if (prop === 'writingMode') return 'horizontal-tb';
			const v = t[prop];
			return typeof v === 'function' ? v.bind(t) : (v ?? '');
		},
	});
};
Object.defineProperty(dom.window, 'innerHeight', {value: 800, configurable: true});

const {createTypography} = await import('./typography.mjs');

function makeParagraph(initialWidth) {
	const p = dom.window.document.createElement('p');
	p.setAttribute('data-md-hyphens', 'auto');
	p.setAttribute('data-md-align', 'justify');
	p.textContent = 'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon.';
	let width = initialWidth;
	p.getClientRects = () => [{width, height: 48}];
	p.getBoundingClientRect = () => ({left: 0, top: 0, right: width, bottom: 48, width, height: 48});
	let markWrites = 0;
	const origSet = p.setAttribute.bind(p);
	p.setAttribute = (name, val) => {
		if (name === 'data-rapier-typography') markWrites++;
		return origSet(name, val);
	};
	return {p, setWidth: w => { width = w; }, getMarkWrites: () => markWrites};
}

test('reusable width updates and suspended continuations do not re-write an already-present data-rapier-typography attribute', () => {
	const host = dom.window.document.getElementById('host');
	const typo = createTypography();
	const first = makeParagraph(321);
	host.replaceChildren(first.p);
	const r1 = typo.apply(dom.window.document.body, {all: true});
	assert.ok(r1.released > 0);
	assert.equal(first.getMarkWrites(), 1);
	first.setWidth(322);
	const r2 = typo.apply(dom.window.document.body, {all: true});
	assert.equal(r2.changed, 1);
	assert.equal(first.getMarkWrites(), 1);

	const second = makeParagraph(321);
	host.replaceChildren(second.p);
	const origNow = globalThis.performance.now;
	let calls = 0;
	globalThis.performance.now = () => (calls++ === 0 ? 1000 : 1020);
	try {
		const s1 = typo.apply(dom.window.document.body, {all: false});
		assert.equal(s1.pending, true);
		assert.equal(second.getMarkWrites(), 1);
		calls = 0;
		const s2 = typo.apply(dom.window.document.body, {all: false});
		assert.equal(s2.pending, true);
		assert.equal(second.getMarkWrites(), 1);
	} finally {
		globalThis.performance.now = origNow;
	}
	const s3 = typo.apply(dom.window.document.body, {all: true});
	assert.ok(s3.released > 0);
	assert.equal(second.getMarkWrites(), 2);
});
