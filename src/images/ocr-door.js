// SPDX-License-Identifier: AGPL-3.0-only
const RAPIER_EDITABLE_WORD = 'Make editable';
const _rapierOcr = {
	provider: {status: 'absent'}, reader: null, cache: null, bound: false, dismissed: false,
	input: 0, pointers: new Set(), composing: false, turn: 0, readings: new Map(), readingsStore: null, clearing: Promise.resolve(),
	impl: null,
};
function _rapierOcrModule() { return globalThis.RapierOcr; }
function _rapierOcrLive() { return _rapierOcr.provider?.status === 'ready'; }
function _rapierOcrBusy() { return _rapierOcr.composing || _rapierOcr.pointers.size > 0 || Date.now() - _rapierOcr.input < 1500; }
for (const type of ['keydown', 'input']) document.addEventListener(type, () => { _rapierOcr.input = Date.now(); }, {capture: true, passive: true});
function _rapierOcrImageUrl(image, index) {
	const key = image.getAttribute('data-rapier-asset') || image.getAttribute('data-rapier-image-url');
	if (!key) return image.currentSrc || image.src || '';
	const source = _rapierEmbedAssetSource(key) || key;
	if (/^(?:data:image\/|blob:|https?:\/\/)/i.test(source)) return source;
	index ||= RapierImageAssets.documentAssets(_rapierSourceText());
	const label = RapierImageAssets.normalizeLabel(source);
	return index.assets.get(label)?.url || index.references[label]?.href || '';
}
async function _rapierOcrStored() {
	const resources = globalThis.RapierPlatform?.resources;
	const status = typeof resources?.status === 'function' ? await resources.status('rapier-ocr-wasm').catch(() => null) : null;
	if (status && (status.status === 'ready' || status.status === 'downloading' || status.status === 'installing')) return true;
	if (typeof RapierBundleIO !== 'object') return false;
	return (await RapierBundleIO.store('ocr').keys().catch(() => [])).length > 0;
}
async function _rapierOcrEnsurePart(interactive = false) {
	if (_rapierOcr.impl) return true;
	if (typeof RapierParts === 'undefined' || !RapierParts.has('ocr')) return false;
	if (interactive && typeof globalThis._rapierPartReady === 'function') {
		return !!(await globalThis._rapierPartReady('ocr', 'Text in pictures')) && !!_rapierOcr.impl;
	}
	await RapierParts.need('ocr');
	return !!_rapierOcr.impl;
}
function _rapierOcrPaint() { if (_rapierOcr.impl) _rapierOcr.impl.paint(); }
function _rapierOcrDismiss() {
	if (_rapierOcr.impl) { _rapierOcr.impl.dismiss(); return; }
	_rapierOcr.dismissed = true;
	window.dispatchEvent(new CustomEvent('rapier:ocrdismissed'));
	closeDialog(document.getElementById('ocr-plugin-overlay'));
}
function _rapierOcrRequest(asked) {
	if (_rapierOcr.impl) { _rapierOcr.impl.request(asked); return; }
	if (!asked && _rapierOcr.dismissed) return;
	void _rapierOcrEnsurePart(!!asked).then(ok => { if (ok) _rapierOcr.impl.request(asked); }, () => {});
}
async function _rapierOcrInstall() {
	if (!await _rapierOcrEnsurePart(true)) return;
	return _rapierOcr.impl.install();
}
async function _rapierOcrForgetPlugin() {
	if (!await _rapierOcrEnsurePart(false)) return false;
	return _rapierOcr.impl.forget();
}
async function _rapierOcrReading(url, options) {
	return _rapierOcr.impl ? _rapierOcr.impl.reading(url, options) : null;
}
async function _rapierOcrCached(url) {
	return _rapierOcr.impl ? _rapierOcr.impl.cached(url) : null;
}
document.addEventListener('click', event => {
	if (_rapierOcr.impl) return;
	const control = event.target instanceof Element ? event.target.closest('[data-action]') : null;
	const act = control?.dataset.action;
	if (act === 'ocr-install') _rapierOcrRequest(true);
	else if (act === 'ocr-install-now') void _rapierOcrInstall();
	else if (act === 'ocr-dismiss') _rapierOcrDismiss();
});
window.addEventListener('rapier:platform-resources', event => {
	if (_rapierOcr.impl || typeof RapierParts === 'undefined' || !RapierParts.has('ocr')) return;
	const plugins = event?.detail?.plugins;
	if (!Array.isArray(plugins) || plugins.includes('ocr')) void RapierParts.need('ocr').catch(() => {});
});
if (typeof _rapierBootFactsPublished === 'object' && typeof _rapierBootFactsPublished?.then === 'function') {
	_rapierBootFactsPublished.then(() => _rapierOcrStored()).then(stored => {
		if (stored && !_rapierOcr.impl && typeof RapierParts !== 'undefined' && RapierParts.has('ocr')) return RapierParts.need('ocr');
	}).catch(() => {});
}
