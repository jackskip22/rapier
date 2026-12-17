// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const drawSrc = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const uiHtml = readFileSync(new URL('../editor/ui.html', import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.indexOf('function ' + name + '(');
	assert.notEqual(start, -1, 'missing function ' + name);
	let depth = 0;
	for (let i = start; i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error('unclosed function ' + name);
}

test('ui.html omits a heading above #switch-theme and _rapierWatercolorSettingsShape still adds print and set as desktop background', () => {
	const swPos = uiHtml.indexOf('id="switch-theme"');
	assert.notEqual(swPos, -1);
	assert.match(uiHtml.slice(swPos - 140, swPos + 40), /Theme:\s*no title/);

	const ownCode = extractFunction(drawSrc, '_rapierWatercolorSettingsOwn');
	const shapeCode = extractFunction(drawSrc, '_rapierWatercolorSettingsShape');

	function makeEl(tag, attrs = {}) {
		const rawAttrs = new Map();
		const el = {
			tagName: tag.toUpperCase(),
			id: attrs.id || '',
			type: attrs.type || '',
			className: attrs.className || '',
			textContent: attrs.textContent || '',
			style: Object.assign({}, attrs.style || {}),
			dataset: {},
			children: [],
			parentElement: null,
			listeners: {},
			get nextElementSibling() {
				if (!el.parentElement) return null;
				const idx = el.parentElement.children.indexOf(el);
				return idx >= 0 && idx + 1 < el.parentElement.children.length ? el.parentElement.children[idx + 1] : null;
			},
			setAttribute(k, v) { rawAttrs.set(k, String(v)); },
			getAttribute(k) { return rawAttrs.has(k) ? rawAttrs.get(k) : null; },
			hasAttribute(k) { return rawAttrs.has(k); },
			classList: {
				contains(cls) { return (el.className || '').split(/\s+/).includes(cls); },
			},
			append(...nodes) {
				for (const n of nodes) {
					if (!n) continue;
					if (n.parentElement) {
						const i = n.parentElement.children.indexOf(n);
						if (i !== -1) n.parentElement.children.splice(i, 1);
					}
					n.parentElement = el;
					el.children.push(n);
				}
			},
			prepend(...nodes) {
				for (let i = nodes.length - 1; i >= 0; i--) {
					const n = nodes[i];
					if (!n) continue;
					if (n.parentElement) {
						const idx = n.parentElement.children.indexOf(n);
						if (idx !== -1) n.parentElement.children.splice(idx, 1);
					}
					n.parentElement = el;
					el.children.unshift(n);
				}
			},
			after(...nodes) {
				if (!el.parentElement) return;
				let idx = el.parentElement.children.indexOf(el);
				for (const n of nodes) {
					if (n.parentElement) {
						const old = n.parentElement.children.indexOf(n);
						if (old !== -1) n.parentElement.children.splice(old, 1);
						idx = el.parentElement.children.indexOf(el);
					}
					n.parentElement = el.parentElement;
					el.parentElement.children.splice(++idx, 0, n);
				}
			},
			querySelectorAll() { return []; },
			addEventListener(ev, fn) { el.listeners[ev] = fn; },
		};
		return el;
	}

	const panel = makeEl('div', {id: 'settings-panel'});
	const body = makeEl('div', {className: 'settings-panel__body'});
	const primaryActions = makeEl('div', {id: 'settings-primary-actions'});
	const switcher = makeEl('div', {id: 'switch-theme', className: 'theme-switcher', style: {marginTop: '48px'}});
	const typographyTitle = makeEl('div', {className: 'settings-section__title', textContent: 'typography'});
	const aboutSection = makeEl('div', {id: 'settings-about-section'});
	body.append(primaryActions, switcher, typographyTitle, aboutSection);
	panel.append(body);

	function findById(root, id) {
		if (root.id === id) return root;
		for (const c of root.children) {
			const hit = findById(c, id);
			if (hit) return hit;
		}
		return null;
	}

	const ctx = {
		window: {RapierPlatform: {host: {setDesktopBackground: async () => ({set: true})}}},
		document: {
			querySelector(sel) { return sel === '#settings-panel .settings-panel__body' ? body : null; },
			getElementById(id) { return findById(panel, id); },
			createElement(tag) { return makeEl(tag); },
		},
		_rapierWatercolorPrint: async () => {},
		_rapierWatercolorSetDesktopBackground: async () => {},
		Set,
		String,
	};
	ctx.globalThis = ctx;
	vm.runInNewContext(ownCode + '\n' + shapeCode + '\n_rapierWatercolorSettingsShape();', ctx);

	assert.equal(body.dataset.watercolorOrder, '1');
	assert.equal(body.children[0], switcher, 'theme switcher moves to top of settings body');
	assert.equal(switcher.style.marginTop, '0', 'top margin cleared when no theme heading precedes switcher');
	assert.equal(primaryActions.hasAttribute('data-watercolor-hide'), true, 'Markdown primary actions hidden');
	assert.equal(typographyTitle.hasAttribute('data-watercolor-hide'), true, 'Markdown typography heading hidden');

	const printBtn = findById(panel, 'settings-watercolor-print');
	const desktopSection = findById(panel, 'settings-desktop-section');
	const wallpaperBtn = findById(panel, 'settings-watercolor-wallpaper');
	assert.ok(printBtn, 'print button created');
	assert.equal(printBtn.textContent, 'print');
	assert.ok(desktopSection, 'desktop section created');
	assert.ok(wallpaperBtn, 'set as desktop background button created');
	assert.equal(wallpaperBtn.textContent, 'set as desktop background');
});

test('renderSettings invokes _rapierWatercolorSettingsShape in Watercolor mode', () => {
	const start = engineSrc.indexOf('function renderSettings()');
	const end = engineSrc.indexOf('\nfunction renderRecents()', start);
	assert.notEqual(start, -1);
	assert.notEqual(end, -1);
	const renderBlock = engineSrc.slice(start, end);
	assert.match(renderBlock, /_rapierWatercolorSettingsShape/);
	assert.match(drawSrc, /globalThis\._rapierWatercolorSettingsShape\s*=\s*_rapierWatercolorSettingsShape/);
});
