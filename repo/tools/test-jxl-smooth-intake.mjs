// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import * as C from '../jxl/convert.mjs';
import * as M from '../jxl/maker.mjs';
import {createPicture} from '../jxl/preview.mjs';
import {mediaKind} from '../jxl/frames.mjs';

const BARE_JXL = new Uint8Array([0xff, 0x0a, 0x00, 0x10, 0xb0, 0x00, 0x48, 0x80, 0x4b, 0x00]);
const BOX_JXL = new Uint8Array([
	0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a,
	0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x6a, 0x78, 0x6c, 0x20, 0x00, 0x00, 0x00, 0x00, 0x6a, 0x78, 0x6c, 0x20,
	0x00, 0x00, 0x00, 0x12, 0x6a, 0x78, 0x6c, 0x63, 0xff, 0x0a, 0x00, 0x10, 0xb0, 0x00, 0x48, 0x80, 0x4b, 0x00,
]);

test('pastedFiles accepts untyped and octet-stream media files from clipboardData.files and items', () => {
	assert.equal(typeof C.pastedFiles, 'function', 'pastedFiles helper exported');
	const jxl = new File([BARE_JXL], 'photo.jxl', {type: ''});
	const heic = new File([new Uint8Array(16)], 'IMG_4012.HEIC', {type: 'application/octet-stream'});
	const png = new File([new Uint8Array(16)], 'clip', {type: 'image/png'});
	const txt = new File(['hello'], 'notes.txt', {type: 'text/plain'});
	assert.deepEqual(C.pastedFiles({files: [jxl, heic, png, txt]}), [jxl, heic, png]);

	const viaItem = new File([BOX_JXL], 'from-finder.jxl', {type: ''});
	const items = [
		{kind: 'string', getAsFile: () => null},
		{kind: 'file', getAsFile: () => viaItem},
	];
	assert.deepEqual(C.pastedFiles({files: [], items}), [viaItem]);
});

test('createPicture previews untyped .jxl files on both fallback and native browsers', async t => {
	const saved = {images: globalThis.RapierEmbeddedImages, assets: globalThis.RapierImageAssets, create: URL.createObjectURL, revoke: URL.revokeObjectURL};
	const live = new Set(), blobs = new Map(), shown = [];
	let seq = 0, previewCalls = 0, nativeDisplay = false;
	globalThis.RapierImageAssets = {inspectJPEGXL: () => ({width: 2, height: 1, hdr: false})};
	const decodedPng = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], {type: 'image/png'});
	URL.createObjectURL = blob => { const u = 'blob:p-' + ++seq; live.add(u); blobs.set(u, blob); return u; };
	URL.revokeObjectURL = u => { live.delete(u); };
	globalThis.RapierEmbeddedImages = {
		whenJxlDisplayKnown: async () => nativeDisplay,
		previewBlob: async bytes => { previewCalls++; assert.equal(bytes[0], 0xff); return decodedPng; },
		nativeImage: async url => {
			const blob = blobs.get(url);
			if (!nativeDisplay && blob.type !== 'image/png') throw new Error('cannot decode untyped JXL natively');
			if (nativeDisplay && blob.type !== 'image/jxl') throw new Error('native JXL needs image/jxl MIME');
		},
	};
	t.after(() => {
		globalThis.RapierEmbeddedImages = saved.images;
		globalThis.RapierImageAssets = saved.assets;
		URL.createObjectURL = saved.create;
		URL.revokeObjectURL = saved.revoke;
	});

	const pic = createPicture(v => shown.push(v));
	await pic.source(new File([BARE_JXL], 'untyped.jxl', {type: ''}));
	assert.equal(previewCalls, 1, 'untyped bare JXL routes through previewBlob when native JXL display is absent');
	assert.equal(blobs.get(shown.at(-1)?.url), decodedPng);

	nativeDisplay = true;
	await pic.source(new File([BOX_JXL], 'container.jxl', {type: 'application/octet-stream'}));
	assert.equal(blobs.get(shown.at(-1)?.url)?.type, 'image/jxl', 'untyped JXL gets image/jxl MIME when native JXL display is present');
	pic.close();
	assert.equal(live.size, 0);
});

test('convertBack falls back to codec decode when native createImageBitmap rejects a JXL file', async t => {
	const saved = {
		images: globalThis.RapierEmbeddedImages,
		assets: globalThis.RapierImageAssets,
		doc: globalThis.document,
		bitmap: globalThis.createImageBitmap,
		imageData: globalThis.ImageData,
	};
	let completed = 0, decoded = 0;
	globalThis.RapierImageAssets = {inspectJPEGXL: () => ({width: 2, height: 1, reconstruction: false})};
	globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => true};
	globalThis.createImageBitmap = async () => { throw new DOMException('Unsupported JXL bit depth', 'InvalidStateError'); };
	globalThis.ImageData = class ImageData { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };
	const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
	globalThis.document = {
		createElement(tag) {
			assert.equal(tag, 'canvas');
			return {
				width: 0, height: 0,
				getContext: () => ({putImageData() {}, drawImage() {}}),
				toBlob: cb => cb(new Blob([fakePng], {type: 'image/png'})),
			};
		},
	};
	t.after(() => {
		globalThis.RapierEmbeddedImages = saved.images;
		globalThis.RapierImageAssets = saved.assets;
		globalThis.document = saved.doc;
		globalThis.createImageBitmap = saved.bitmap;
		globalThis.ImageData = saved.imageData;
	});

	const out = await C.convert(new File([BARE_JXL], 'hdr16.jxl', {type: 'image/jxl'}), {
		complete: async () => { completed++; },
		codec: async (op) => {
			if (op === 'decode') {
				decoded++;
				return {width: 2, height: 1, data: new Uint8Array(8)};
			}
			throw new Error('unexpected codec op: ' + op);
		},
	});
	assert.equal(completed, 1);
	assert.equal(decoded, 1);
	assert.equal(out.ext, '.png');
});

test('mediaKind classifies animated AVIF (ftypavis) as image/avif while keeping still avif empty', () => {
	const avis = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x73, 0, 0, 0, 0]);
	const avif = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0]);
	assert.equal(mediaKind(avis, ''), 'image/avif');
	assert.equal(mediaKind(avif, 'image/avif'), '');
});

test('open file input routes .jxl and octet-stream pictures through _rapierLaunchPicture instead of text reader', async () => {
	const engineSource = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const launchStart = engineSource.indexOf('function _rapierLaunchPicture(file)');
	const launchEnd = engineSource.indexOf('\nfunction _rapierStageFileLaunch', launchStart);
	const openStart = engineSource.indexOf('async function _rapierOpenFileInputChanged(event)');
	const openEnd = engineSource.indexOf("\ndocument.getElementById('file-input')", openStart);
	assert.ok(launchStart > 0 && launchEnd > launchStart && openStart > 0 && openEnd > openStart);

	const payloads = [];
	let textReads = 0;
	const ctx = vm.createContext({
		File, Blob, Object, String, RegExp, console, setTimeout,
		_rapierEmbed: {active: false},
		_rapierBootstrapRuntime: {complete: true, failed: false},
		_rapierUntouchedEdge: () => false,
		_rapierSettlePendingDocumentChange: () => {},
		rapier: {identity: {userLoadEpoch: 0}},
		_rapierMutationStamp: () => ({epoch: 1}),
		_rapierIsVectorFile: f => /\.svg$/i.test(f.name || ''),
		_rapierRasterInputType: t => /^image\/(?:png|jpeg|webp|gif|jxl|avif|heic|heif)$/.test(t),
		_rapierImportKind: () => '',
		rapierOpenPlatformPayload: async payload => { payloads.push(payload); return true; },
		_rapierProgressTask: () => ({signal: new AbortController().signal, yield: async () => {}, set() {}, end() {}}),
		RapierTextCodec: {readDocumentRecord: async () => { textReads++; return {text: '', bytes: 0}; }},
		showToast: () => {},
		_rapierDocumentReadError: e => String(e),
	});
	vm.runInContext(engineSource.slice(launchStart, launchEnd) + '\n' + engineSource.slice(openStart, openEnd), ctx);

	const untypedJxl = new File([BOX_JXL], 'sample.jxl', {type: ''});
	const octetJxl = new File([BARE_JXL], 'camera.jxl', {type: 'application/octet-stream'});
	await ctx._rapierOpenFileInputChanged({target: {files: [untypedJxl], value: 'x'}});
	await ctx._rapierOpenFileInputChanged({target: {files: [octetJxl], value: 'x'}});

	assert.equal(textReads, 0, '.jxl must not be read as UTF-8 text');
	assert.equal(payloads.length, 2);
	assert.equal(payloads[0].blob.type, 'image/jxl');
	assert.equal(payloads[1].blob.type, 'image/jxl');
});

test('animated maker batch add preserves failure notices when a subsequent valid picture succeeds', async () => {
	const makerSource = readFileSync(new URL('../jxl/maker.js', import.meta.url), 'utf8');
	const makeNode = (tag = 'div') => {
		const attrs = new Map(), children = [], listeners = new Map();
		const el = {
			tagName: tag.toUpperCase(), className: '', textContent: '', value: '', hidden: false, disabled: false,
			dataset: {}, style: {setProperty() {}}, children,
			classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
			setAttribute(k, v) { attrs.set(k, String(v)); if (k.startsWith('data-')) this.dataset[k.slice(5)] = String(v); },
			getAttribute(k) { return attrs.get(k) ?? null; },
			removeAttribute(k) { attrs.delete(k); },
			toggleAttribute(k, f) { if (f ?? !attrs.has(k)) attrs.set(k, ''); else attrs.delete(k); },
			hasAttribute(k) { return attrs.has(k); },
			insertBefore(n) { el.append(n); },
			append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') { n.parentNode = el; children.push(n); } },
			replaceChildren(...nodes) { children.length = 0; el.append(...nodes); },
			remove() {},
			addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
			removeEventListener() {},
			dispatch(type, ev) { for (const fn of listeners.get(type) || []) fn(ev); },
			querySelector(sel) {
				const visit = list => {
					for (const c of list) {
						if (sel === '[role="tablist"]' && c.getAttribute?.('role') === 'tablist') return c;
						if (sel.startsWith('[data-panel="') && c.dataset?.panel === sel.slice(13, -2)) return c;
						if (sel.startsWith('[data-act="') && c.dataset?.act === sel.slice(11, -2)) return c;
						if (sel.startsWith('.') && String(c.className || '').split(/\s+/).includes(sel.slice(1))) return c;
						const sub = c.children && visit(c.children);
						if (sub) return sub;
					}
					return null;
				};
				return visit(children);
			},
			querySelectorAll(sel) {
				const out = [];
				const visit = list => {
					for (const c of list) {
						if (sel === '[role="tab"]' && c.getAttribute?.('role') === 'tab') out.push(c);
						if (c.children) visit(c.children);
					}
				};
				const match = c => (sel === '[role="tab"]' && c.getAttribute?.('role') === 'tab') || (sel.startsWith('.') && String(c.className || '').split(/\s+/).includes(sel.slice(1)));
				const walk = list => { for (const c of list) { if (match(c)) out.push(c); if (c.children) walk(c.children); } };
				walk(children);
				return out;
			},
			closest: () => null,
			focus() {},
			getContext: () => ({putImageData() {}, drawImage() {}, clearRect() {}}),
			contains: () => false,
		};
		return el;
	};
	const root = makeNode('div');

	const ctx = vm.createContext({
		File, Blob, Uint8Array, AbortController, ImageData: class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } },
		Set, Map, Math, Number, String, Object, Array, Promise, RegExp,
		setTimeout, clearTimeout,
		requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
		createImageBitmap: async () => ({width: 2, height: 2, close() {}}),
		location: {hash: '', pathname: '/jxl', search: ''},
		history: {state: null, replaceState() {}},
		document: {
			activeElement: null,
			createElement: tag => makeNode(tag),
			createElementNS: (_ns, tag) => makeNode(tag),
			createTextNode: text => ({textContent: text}),
			getElementById: () => null,
		},
		_rapierSwitchSlide: () => {},
		_rapierToolFooter: () => makeNode('div'),
		_rapierToolAlso: () => makeNode('div'),
		_rapierJxlDoor: null,
		_rapierJxlMakerPart: null,
		RapierJxlMaker: M,
		RapierJxlConvert: {
			...C,
			pixelsOf: async file => {
				if (file.name === 'a-bad.png') throw Object.assign(new Error('Not added: unreadable picture.'), {shown: true});
				return {width: 2, height: 2, data: new Uint8Array(16)};
			},
		},
	});
	vm.runInContext(makerSource, ctx);
	ctx._rapierJxlMakerPart.tabs(root, [], []);
	const bound = ctx._rapierJxlMakerPart.bind(root, {save: async () => {}, complete: async () => {}});
	bound.show('animated');

	const animatedPanel = root.children.find(c => c.dataset?.tab === 'animated');
	const bad = new File([new Uint8Array([1, 2, 3, 4])], 'a-bad.png', {type: 'image/png'});
	const good = new File([new Uint8Array([5, 6, 7, 8])], 'b-good.png', {type: 'image/png'});
	let dropFn = null;
	root.dispatch('drop', {
		type: 'drop',
		dataTransfer: {files: [bad, good]},
		preventDefault() {},
		stopPropagation() {},
	});
	for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 5));
	const helpNode = animatedPanel.querySelector('.rapier-jxl-maker__status');
	assert.ok(helpNode, 'animated maker help node exists');
	assert.match(helpNode.textContent, /a-bad\.png/, 'earlier failure in batch must remain visible after later valid file');
});

test('completeFor waits on an already-downloading jxlcomplete part instead of opening a duplicate confirm modal', async () => {
	const viewSource = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8');
	let confirms = 0, waited = 0;
	let partStatus = 'downloading';
	const ctx = vm.createContext({
		Object, String, Number, Math, Array, Set, Map, Promise, RegExp, Error, AbortController, AbortSignal,
		window: {RapierPlatform: {environment: {id: 'web'}}},
		document: {querySelector: () => null, getElementById: () => null, addEventListener() {}},
		RapierPreferences: {read: () => undefined, write() {}},
		RapierJxlConvert: C,
		RapierParts: {
			status: () => ({status: partStatus}),
			check: async () => {},
			pin: () => ({bytes: 820933}),
			need: async () => { partStatus = 'ready'; },
		},
		_rapierPartWait: async id => { assert.equal(id, 'jxlcomplete'); waited++; partStatus = 'ready'; },
		rapierConfirm: async () => { confirms++; return true; },
		_rapierProgressOpen: () => ({set() {}, now() {}, end() {}}),
		_rapierErrorWords: (_e, d) => d,
		_rapierJxlDoor: null,
		_rapierJxlPart: null,
		addEventListener() {},
		removeEventListener() {},
	});
	vm.runInContext(viewSource.replace('JSON.parse(\'RAPIER_JXL_VERSION\')', '"8.5.0"').replace('JSON.parse(\'RAPIER_JXL_UPLOAD_KB\')', '353'), ctx);
	await ctx._rapierJxlPart.complete({});
	assert.equal(confirms, 0, 'must not show Download JPEG XL complete? modal when part is already downloading');
	assert.equal(waited, 1, 'must await _rapierPartWait for in-flight download');
});

test('convertBack preserves straight RGBA pixels (including RGB at alpha=0 and low alpha) when converting transparent JXL to PNG', async () => {
	const {inspectJPEGXL} = await import('../images/header.mjs');
	const {readPng} = await import('../jxl/png.mjs');
	const C = await import('../jxl/convert.mjs');

	const jxlBytes = new Uint8Array(Buffer.from('/woAAACClQgIEACYAAAAAAEIAEsYk46DQ5SAGgEgvLkI0zH5QDC1/AsIAUCQBSZIe6M9RA4N7uMAcwZvBzMA', 'base64'));
	const width = 257, height = 1, orig = new Uint8Array(width * height * 4);
	for (let x = 0; x < 257; x++) orig.set(x < 256 ? [200, 10, 30, x ? 2 : 0] : [7, 9, 11, 1], x * 4);

	const hdr = inspectJPEGXL(jxlBytes);
	assert.equal(hdr.alpha, true, 'inspectJPEGXL reports alpha channel');

	const prevAssets = globalThis.RapierImageAssets;
	const prevEmbedded = globalThis.RapierEmbeddedImages;
	const prevDoc = globalThis.document;
	const prevCIB = globalThis.createImageBitmap;
	try {
		globalThis.RapierImageAssets = {inspectJPEGXL};
		globalThis.RapierEmbeddedImages = {
			whenJxlDisplayKnown: async () => true,
			codec: async (op) => {
				if (op === 'decode') return {width, height, data: orig.slice()};
				throw new Error('unexpected op ' + op);
			},
		};
		globalThis.createImageBitmap = async () => ({width, height, close() {}});
		globalThis.document = {
			createElement(tag) {
				if (tag !== 'canvas') throw new Error('unexpected tag ' + tag);
				return {
					width: 0, height: 0,
					getContext: () => ({drawImage() {}, putImageData() {}}),
					toBlob: cb => cb(new Blob([new Uint8Array(0)], {type: 'image/png'})),
				};
			},
		};
		const file = new File([jxlBytes], 'cutout.jxl', {type: 'image/jxl'});
		const res = await C.convert(file, {mode: 'lossless', effort: 3, complete: async () => {}});
		assert.equal(res.ext, '.png');
		const pngBytes = new Uint8Array(await res.blob.arrayBuffer());
		const parsed = await readPng(pngBytes);
		assert.ok(parsed?.data, 'PNG decoded cleanly by readPng');
		assert.deepEqual([...parsed.data], [...orig], 'every straight-RGBA sample including alpha=0 RGB must match 100%');
	} finally {
		globalThis.RapierImageAssets = prevAssets;
		globalThis.RapierEmbeddedImages = prevEmbedded;
		globalThis.document = prevDoc;
		globalThis.createImageBitmap = prevCIB;
	}
});

test('readAnimation catches WebKit ImageDecoder.isTypeSupported TypeError rejection and throws shown message', async () => {
	const {readAnimation} = await import('../jxl/frames.mjs');
	const prev = globalThis.ImageDecoder;
	try {
		globalThis.ImageDecoder = function () {};
		globalThis.ImageDecoder.isTypeSupported = async () => { throw new TypeError('Image type is not supported'); };
		await assert.rejects(
			() => readAnimation(new Uint8Array([71, 73, 70, 56, 57, 97]), 'image/unknown'),
			err => err?.shown === true && err.message === 'This browser cannot read animations.'
		);
	} finally {
		globalThis.ImageDecoder = prev;
	}
});
