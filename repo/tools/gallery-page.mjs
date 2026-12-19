// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {STANDALONE, pageData} from '../door-worker.js';
import {pageLinks} from './seo-page.mjs';

const PATH = '/gallery', ORIGIN = 'https://rapier.website', INK = '#121212';
const page = STANDALONE[PATH];
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsonInScript = value => JSON.stringify(value).replace(/</g, '\\u003c');
const FIRST = Object.freeze({elements: 4, borders: 6, bordersUnder: 100000, pictureUnder: 30000});

const PARTS = /^(?:body(?:\.light|:not\(\.light\))?\s+)?(?:\.theme-switcher|\.onoff-btn|\.settings-action-btn|\.link-dialog(?!,| \*)|\.navigator-close|\.rapier-gallery__(?:grid|card|picture|name|tabs))/;
const BASE = new Set([':root', 'body.light', '*', '*::before', '*::after', 'html', 'body', 'a', 'img', 'button', ':focus', 'body :focus-visible',
	'body :where(button,[role="button"],a[href]):focus-visible svg', 'button:focus-visible', 'a:focus-visible', '[hidden]', '::selection', '.sr-only']);
function rules(css) {
	const out = [];
	let at = 0;
	css = css.replace(/\/\*[\s\S]*?\*\//g, '');
	while (at < css.length) {
		const open = css.indexOf('{', at);
		if (open < 0) break;
		const head = css.slice(at, open).trim();
		let depth = 1, end = open + 1;
		for (; end < css.length && depth; end++) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
		out.push({head, body: css.slice(open + 1, end - 1)});
		at = end;
	}
	return out;
}
function selectorsOf(head) {
	const list = [];
	let depth = 0, from = 0;
	for (let i = 0; i < head.length; i++) {
		if (head[i] === '(') depth++; else if (head[i] === ')') depth--;
		else if (head[i] === ',' && !depth) { list.push(head.slice(from, i).trim()); from = i + 1; }
	}
	list.push(head.slice(from).trim());
	return list;
}
export function partsCss(css, parts = PARTS) {
	const kept = [];
	for (const {head, body} of rules(css)) {
		if (head.startsWith('@media') || head.startsWith('@supports')) {
			const inner = partsCss(body, parts);
			if (inner) kept.push(head + '{' + inner + '}');
			continue;
		}
		if (head.startsWith('@')) continue;
		if (selectorsOf(head).every(selector => BASE.has(selector) || parts.test(selector))) kept.push(head + '{' + body.trim() + '}');
	}
	return kept.join('\n');
}

const TILES = `.rapier-gallery__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(76px,1fr));gap:var(--space-2)}
.rapier-gallery__grid--large{grid-template-columns:repeat(auto-fill,minmax(104px,1fr))}
@media (min-width:700px) and (min-height:600px){.rapier-gallery__grid{grid-template-columns:repeat(auto-fill,minmax(100px,1fr))}.rapier-gallery__grid--large{grid-template-columns:repeat(auto-fill,minmax(132px,1fr))}}
.rapier-gallery__card{--tile-pad:var(--space-2);position:relative;display:block;contain:strict;aspect-ratio:1;min-width:0;padding:0;background:var(--color-surface-2);color:var(--color-text);border:0;border-radius:0;cursor:pointer;touch-action:manipulation;-webkit-user-select:none;user-select:none}
.rapier-gallery__grid--large>.rapier-gallery__card{aspect-ratio:3/4}
@media (hover:hover) and (pointer:fine){.rapier-gallery__card:hover{background:var(--color-surface-hover)}}
.rapier-gallery__card:focus-visible{outline:none;background:var(--color-surface-hover)}
.rapier-gallery__card:active{background:color-mix(in srgb,var(--color-text) 22%,var(--color-surface-2));transition:none}
.rapier-gallery__picture{position:absolute;left:var(--tile-pad);top:var(--tile-pad);display:block;width:calc(100% - 2 * var(--tile-pad));height:calc(100% - 2 * var(--tile-pad));object-fit:contain;pointer-events:none;-webkit-user-drag:none}
.rapier-gallery__picture--preview{mix-blend-mode:multiply}
body:not(.light) .rapier-gallery__picture--preview{filter:invert(1);mix-blend-mode:screen}`;

export const LAYOUT = `body{min-height:100dvh}
.gallery-page{max-width:1120px;margin:0 auto;padding:calc(var(--space-2) + env(safe-area-inset-top,0px)) max(var(--space-4),env(safe-area-inset-right,0px)) calc(var(--space-8) + env(safe-area-inset-bottom,0px)) max(var(--space-4),env(safe-area-inset-left,0px))}
.gallery-page__bar{display:flex;align-items:center;justify-content:space-between;gap:var(--space-2);min-height:48px}
.gallery-page__home{color:var(--color-text);font:var(--fw-semibold) var(--text-lg)/1 var(--font-mono);letter-spacing:-.02em}
.gallery-page__open{width:auto}
.gallery-page h1{margin:var(--space-6) 0 var(--space-2);color:var(--color-text);font:var(--fw-semibold) clamp(2.5rem,9vw,4rem)/1 var(--font-sans);letter-spacing:-.035em;text-transform:lowercase}
.gallery-page__lead{margin:0 0 var(--space-6);color:var(--color-text);font:var(--fw-regular) var(--text-base)/1.5 var(--font-sans)}
.gallery-page__tabs{position:sticky;top:0;z-index:5;display:flex;margin:0 calc(-1 * var(--space-4));padding:var(--space-2) var(--space-4);background:var(--color-bg)}
.gallery-page__tabs .theme-switcher{flex:1 1 auto;min-width:0}
.gallery-page__tabs .theme-switcher__btn{flex:1 1 0;width:auto;min-width:0;padding:0 2px;white-space:nowrap;text-decoration:none}
.gallery-page__tabs .theme-switcher__btn:focus-visible{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:4px}
.gallery-page h2,.gallery-page h3{margin:var(--space-6) 0 var(--space-2);color:var(--color-text);font:var(--fw-semibold) var(--text-xs)/1.25 var(--font-mono);letter-spacing:var(--track-caps-ui);text-transform:uppercase}
.gallery-page h2{font-size:var(--text-sm)}
.gallery-page--live h2{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;margin:0}
.gallery-page--live .gallery-page__section>h3:first-of-type{margin-top:var(--space-3)}
.gallery-page__credit,.gallery-page__links{margin:var(--space-8) 0 0;color:var(--color-text);font:var(--fw-regular) var(--text-xs)/1.6 var(--font-sans)}
.gallery-page__links{margin-top:var(--space-4)}
.gallery-page__credit a,.gallery-page__links a{color:var(--color-text);text-decoration:underline;text-underline-offset:.2em}
.gallery-view.link-dialog__overlay{z-index:20}
.gallery-view .link-dialog{max-width:min(640px,calc(100vw - var(--space-8)));height:min(820px,calc(100dvh - var(--space-8)));padding-bottom:var(--space-4)}
.gallery-view__head{flex:none;display:flex;align-items:center;gap:var(--space-2);min-height:48px}
.gallery-view__head>.link-dialog__title{flex:1 1 auto;min-width:0;color:var(--color-text)}
.gallery-view__head>.navigator-close{width:48px;height:48px;margin-right:calc(-1 * var(--space-2))}
.gallery-view__stage{position:relative;flex:1 1 auto;min-height:160px;background:var(--color-surface-2)}
.gallery-view__stage>.rapier-gallery__picture{--tile-pad:var(--space-4)}
.gallery-view .settings-action-btn{flex:none;justify-content:center;text-align:center;text-decoration:none}
@media (max-width:699px),(max-height:599px){.gallery-view.link-dialog__overlay{padding:0}.gallery-view .link-dialog{max-width:none;width:100%;height:100%;padding:calc(var(--space-2) + env(safe-area-inset-top,0px)) var(--space-4) calc(var(--space-4) + env(safe-area-inset-bottom,0px))}}`;

const sha384 = bytes => createHash('sha384').update(bytes).digest('base64');
function moduleObject(source, name) {
	if (/^\s*import\b/m.test(source)) throw new Error(name + ' must import nothing to run on the Gallery page');
	const names = [...source.matchAll(/^export (?:async )?(?:function|const) ([A-Za-z_$][\w$]*)/gm)].map(match => match[1]);
	return 'const ' + name + ' = (() => {\n' + source.replace(/^export (async )?(function|const) /gm, '$1$2 ') + '\nreturn {' + names.join(', ') + '};\n})();';
}

async function gallery(root) {
	const pins = await import(pathToFileURL(join(root, 'presets/pins.mjs')).href);
	const shapes = await import(pathToFileURL(join(root, 'presets/ornaments.mjs')).href);
	const admit = await import(pathToFileURL(join(root, 'draw/ornaments.mjs')).href);
	const origin = /const RAPIER_ORNAMENTS_URL = '([^']+)'/.exec(await readFile(join(root, 'editor/composer.js'), 'utf8'))?.[1];
	if (!origin) throw new Error('editor/composer.js must name RAPIER_ORNAMENTS_URL');
	const pinned = async (file, pin) => {
		const bytes = await readFile(join(root, 'draw', file));
		if (bytes.length !== pin.bytes || sha384(bytes) !== pin.sha384) throw new Error('draw/' + file + ' is not the file presets/pins.mjs pins');
		return bytes;
	};
	const borders = [...pins.BORDER_PINS.filter(pin => /^Title/.test(pin.name)), ...pins.BORDER_PINS.filter(pin => !/^Title/.test(pin.name))];
	const shown = new Map();
	for (const pin of borders) {
		if (shown.size >= FIRST.borders) break;
		if (pin.bytes > FIRST.bordersUnder) continue;
		const row = admit.admitTemplate(await pinned('templates/' + pin.id + '.json', pin));
		shown.set(pin.id, {file: 'gallery/' + pin.id + '.svg', svg: shapes.thumbnailSVG(row, INK)});
	}
	const groups = new Map(), packs = pins.ELEMENT_PINS;
	for (const [index, pin] of packs.entries()) {
		const pack = admit.admitElements(await pinned('elements/' + pin.id + '.json', pin));
		if (!pack) throw new Error('elements/' + pin.id + '.json is not an elements pack');
		for (const item of pack.items) {
			if (!groups.has(item.group)) groups.set(item.group, {name: item.group, count: 0, packs: [], first: []});
			const group = groups.get(item.group);
			group.count++;
			if (!group.packs.includes(index)) group.packs.push(index);
			if (group.first.length < FIRST.elements) group.first.push({piece: 'elements/' + pin.id + '/' + item.id, name: item.name, file: 'gallery/' + item.id + '.svg',
				svg: item.tile === true ? shapes.elementSVG(item, {ink: INK, tiles: Math.min(3, shapes.bandTiles(item))}) : shapes.thumbnailSVG(item, INK)});
		}
	}
	const letters = [];
	for (const pin of [...pins.LETTERSET_PINS.filter(pin => !pin.partial), ...pins.LETTERSET_PINS.filter(pin => pin.partial)]) {
		const gz = await readFile(join(root, 'draw', pin.file + '.gz'));
		if (gz.length !== pin.zbytes || sha384(gz) !== pin.zsha384 || Buffer.compare(gunzipSync(gz), await readFile(join(root, 'draw', pin.file)))) throw new Error('draw/' + pin.file + ' is not the file presets/pins.mjs pins');
		const set = admit.admitLetterGallery(gunzipSync(gz));
		if (!set) throw new Error(pin.file + ' is not a letter set');
		const entry = set.letters[0], box = admit.outlineBox(entry.path);
		letters.push({id: pin.id, name: set.name, count: set.letters.length, zsha384: pin.zsha384,
			first: {piece: 'lettersets/' + pin.id + '/' + entry.key, name: set.name + ' ' + (entry.letter || entry.key), file: 'gallery/letter-' + pin.id + '-' + entry.key.toLowerCase() + '.svg',
				svg: shapes.letterSVG(set, entry, {ink: INK, box})}});
	}
	return {origin, borders, shown, groups: [...groups.values()], packs, letters};
}

const CLOSE = '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

function script() {
	const data = JSON.parse(document.getElementById('gallery-data').textContent);
	const INK = '#121212', root = document.querySelector('.gallery-page');
	root.classList.add('gallery-page--live');
	const element = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text) node.textContent = text; return node; };
	const svgUrl = svg => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
	const files = new Map();
	const fetched = (kind, id, sha) => {
		const key = kind + '/' + id;
		if (!files.has(key)) files.set(key, fetch(data.origin + key + '.json.gz', {integrity: 'sha384-' + sha, credentials: 'omit'}).then(response => {
			if (!response.ok) throw new Error(response.status);
			return new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
		}).then(bytes => new Uint8Array(bytes)).catch(error => { files.delete(key); throw error; }));
		return files.get(key);
	};
	const pack = index => fetched('elements', data.packs[index].id, data.packs[index].zsha384).then(Ornaments.admitElements);
	const letterSet = set => fetched('lettersets', set.id, set.zsha384).then(Ornaments.admitLetterGallery);
	const border = pin => fetched('templates', pin.id, pin.zsha384).then(Ornaments.admitTemplate);
	const seen = new IntersectionObserver(entries => {
		for (const entry of entries) if (entry.isIntersecting) { seen.unobserve(entry.target); entry.target._draw?.(); }
	}, {rootMargin: '600px 0px'});
	const picture = (card, draw) => {
		card._draw = async () => {
			try {
				const svg = await draw();
				const image = card.querySelector('img') || card.appendChild(element('img', 'rapier-gallery__picture rapier-gallery__picture--preview'));
				image.alt = card.dataset.name; image.decoding = 'async'; image.draggable = false; image.src = svgUrl(svg);
			} catch (_) { card._draw = null; card.dataset.failed = ''; }
		};
		seen.observe(card);
	};
	const card = (piece, name) => {
		const node = element('a', 'rapier-gallery__card');
		node.href = '/?gallery=' + piece; node.dataset.piece = piece; node.dataset.name = name;
		return node;
	};
	const thumbnail = item => item.tile === true ? Shapes.elementSVG(item, {ink: INK, tiles: Math.min(3, Shapes.bandTiles(item))}) : Shapes.thumbnailSVG(item, INK);
	const letterPicture = (set, entry) => Shapes.letterSVG(set, entry, {ink: INK, box: Ornaments.outlineBox(entry.path)});

	async function piece(name) {
		const [kind, file, key] = name.split('/');
		if (kind === 'templates') {
			const row = await border(data.borders.find(pin => pin.id === file));
			return {name: row.name, svg: Shapes.borderSVG(row, {ink: INK})};
		}
		if (kind === 'elements') {
			const at = data.packs.findIndex(row => row.id === file), item = (await pack(at)).items.find(each => each.id === key);
			return {name: item.name, svg: Shapes.elementSVG(item, {ink: INK})};
		}
		const set = await letterSet(data.letters.find(row => row.id === file)), entry = set.letters.find(each => each.key === key);
		return {name: set.name + ' ' + (entry.letter || entry.key), svg: letterPicture(set, entry)};
	}

	const loaders = {
		borders(section) {
			for (const node of section.querySelectorAll('.rapier-gallery__card')) {
				if (node.querySelector('img')) continue;
				const pin = data.borders.find(row => 'templates/' + row.id === node.dataset.piece);
				picture(node, async () => Shapes.thumbnailSVG(await border(pin), INK));
			}
		},
		elements(section) {
			for (const [at, group] of data.groups.entries()) {
				const grid = section.querySelector('[data-group="' + at + '"]');
				grid._fill = async () => {
					const shown = new Set([...grid.children].map(node => node.dataset.piece));
					for (const index of group.packs) {
						const rows = await pack(index);
						const fragment = document.createDocumentFragment();
						for (const item of rows.items) {
							if (item.group !== group.name) continue;
							const name = 'elements/' + data.packs[index].id + '/' + item.id;
							if (shown.has(name)) continue;
							const node = card(name, item.name);
							picture(node, async () => thumbnail(item));
							fragment.append(node);
						}
						grid.append(fragment);
					}
					grid.style.minHeight = '';
				};
				reserve(grid, group.count);
				groupsSeen.observe(grid);
			}
		},
		letters(section) {
			for (const set of data.letters) {
				const grid = section.querySelector('[data-set="' + set.id + '"]');
				grid._fill = async () => {
					const rows = await letterSet(set), shown = new Set([...grid.children].map(node => node.dataset.piece));
					const fragment = document.createDocumentFragment();
					for (const entry of rows.letters) {
						const name = 'lettersets/' + set.id + '/' + entry.key;
						if (shown.has(name)) continue;
						const node = card(name, rows.name + ' ' + (entry.letter || entry.key));
						picture(node, async () => letterPicture(rows, entry));
						fragment.append(node);
					}
					grid.append(fragment);
					grid.style.minHeight = '';
				};
				reserve(grid, set.count);
				groupsSeen.observe(grid);
			}
		},
	};
	const reserve = (grid, count) => {
		grid._count = count;
		const first = grid.firstElementChild, style = getComputedStyle(grid);
		if (!first) return;
		const columns = style.gridTemplateColumns.split(' ').length, gap = parseFloat(style.rowGap) || 0;
		grid.style.minHeight = Math.ceil(count / columns) * (first.offsetHeight + gap) - gap + 'px';
	};
	const groupsSeen = new IntersectionObserver(entries => {
		for (const entry of entries) {
			const grid = entry.target;
			if (!entry.isIntersecting || grid._filling || grid.closest('[hidden]')) continue;
			grid._filling = true; groupsSeen.unobserve(grid);
			grid._fill().catch(() => { grid._filling = false; groupsSeen.observe(grid); });
		}
	}, {rootMargin: '800px 0px'});
	addEventListener('resize', () => { for (const grid of document.querySelectorAll('[data-group],[data-set]')) if (grid.style.minHeight) reserve(grid, grid._count); }, {passive: true});

	const tabs = [...document.querySelectorAll('.gallery-page__tabs .theme-switcher__btn')], started = new Set();
	const show = (id, focus = false) => {
		for (const tab of tabs) {
			const on = tab.dataset.tab === id;
			tab.toggleAttribute('data-active', on); tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1;
			document.getElementById(tab.dataset.tab).hidden = !on;
			if (on && focus) tab.focus();
		}
		const section = document.getElementById(id);
		if (!started.has(id)) { started.add(id); loaders[id](section); }
		else for (const grid of section.querySelectorAll('[data-group],[data-set]')) if (!grid._filling) { groupsSeen.unobserve(grid); groupsSeen.observe(grid); }
	};
	for (const tab of tabs) tab.addEventListener('click', event => {
		event.preventDefault();
		if (tab.hasAttribute('data-active')) return;
		show(tab.dataset.tab);
		history.replaceState(history.state, '', '#' + tab.dataset.tab);
		const top = document.querySelector('.gallery-page__tabs');
		if (top.getBoundingClientRect().top <= 0) scrollTo({top: top.offsetTop});
	});
	document.querySelector('.gallery-page__tabs [role="tablist"]').addEventListener('keydown', event => {
		const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
		if (!step) return;
		const at = tabs.findIndex(tab => tab.hasAttribute('data-active')), next = tabs[(at + step + tabs.length) % tabs.length];
		event.preventDefault(); next.click(); next.focus();
	});

	const overlay = element('div', 'link-dialog__overlay gallery-view'), box = element('div', 'link-dialog');
	const head = element('div', 'gallery-view__head'), title = element('div', 'link-dialog__title'), shut = element('button', 'navigator-close');
	const stage = element('div', 'gallery-view__stage'), image = element('img', 'rapier-gallery__picture rapier-gallery__picture--preview');
	const open = element('a', 'settings-action-btn', 'Open in Rapier'), save = element('button', 'settings-action-btn', 'Download SVG');
	title.id = 'gallery-view-title'; shut.type = 'button'; shut.setAttribute('aria-label', 'close'); shut.innerHTML = data.close; save.type = 'button';
	box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-labelledby', title.id);
	head.append(title, shut); stage.append(image); box.append(head, stage, open, save); overlay.append(box); overlay.hidden = true; open.href = '/';
	document.body.append(overlay);
	let current = null, shown = 0, returnTo = null;
	const close = () => { if (overlay.hidden) return; overlay.hidden = true; current = null; document.documentElement.style.overflow = ''; returnTo?.focus({preventScroll: true}); };
	async function view(node, push = true) {
		const mine = ++shown;
		current = node; returnTo = node;
		title.textContent = node.dataset.name; open.href = node.href;
		image.alt = node.dataset.name; image.src = node.querySelector('img')?.src || '';
		save.disabled = true; save.dataset.svg = '';
		if (overlay.hidden) { overlay.hidden = false; document.documentElement.style.overflow = 'hidden'; if (push) history.pushState({galleryView: true}, ''); }
		shut.focus({preventScroll: true});
		try {
			const made = await piece(node.dataset.piece);
			if (mine !== shown) return;
			image.src = svgUrl(made.svg); save.dataset.svg = made.svg; save.dataset.name = made.name; save.disabled = false;
		} catch (_) { if (mine === shown) save.disabled = true; }
	}
	const leave = () => { if (history.state?.galleryView) history.back(); else close(); };
	addEventListener('popstate', () => close());
	shut.addEventListener('click', leave);
	overlay.addEventListener('click', event => { if (event.target === overlay) leave(); });
	save.addEventListener('click', () => {
		if (!save.dataset.svg) return;
		const link = element('a'), url = URL.createObjectURL(new Blob([save.dataset.svg], {type: 'image/svg+xml'}));
		link.href = url; link.download = save.dataset.name + '.svg'; document.body.append(link); link.click(); link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	});
	overlay.addEventListener('keydown', event => {
		if (event.key === 'Escape') { event.preventDefault(); leave(); return; }
		const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
		const next = step && current && (step > 0 ? current.nextElementSibling : current.previousElementSibling);
		if (next?.classList.contains('rapier-gallery__card')) { event.preventDefault(); void view(next, false); }
		if (event.key === 'Tab') {
			const stops = [shut, open, save].filter(node => !node.disabled), at = stops.indexOf(document.activeElement);
			event.preventDefault(); stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
		}
	});
	document.addEventListener('click', event => {
		const node = event.target.closest?.('.gallery-page .rapier-gallery__card');
		if (!node || event.ctrlKey || event.metaKey || event.shiftKey || event.button) return;
		event.preventDefault(); void view(node);
	});

	show(tabs.some(tab => '#' + tab.dataset.tab === location.hash) ? location.hash.slice(1) : tabs[0].dataset.tab);
}

export async function galleryPage(root) {
	const made = await gallery(root);
	const files = new Map();
	const tile = (piece, name, first = null) => {
		if (first && (first.svg.length > FIRST.pictureUnder && !piece.startsWith('templates/'))) first = null;
		if (first) files.set(first.file, first.svg);
		return '<a class="rapier-gallery__card" href="/?gallery=' + escape(piece) + '" data-piece="' + escape(piece) + '" data-name="' + escape(name) + '">' +
			(first ? '<img class="rapier-gallery__picture rapier-gallery__picture--preview" src="/' + escape(first.file) + '" alt="' + escape(name) + '" loading="lazy" decoding="async">' : '<span class="sr-only">' + escape(name) + '</span>') + '</a>';
	};
	const borders = made.borders.map(pin => tile('templates/' + pin.id, pin.name, made.shown.get(pin.id))).join('');
	const elements = made.groups.map((group, at) => '<h3>' + escape(group.name) + '</h3>\n<div class="rapier-gallery__grid" data-group="' + at + '">' +
		group.first.map(item => tile(item.piece, item.name, item)).join('') + '</div>').join('\n');
	const letters = made.letters.map(set => '<h3>' + escape(set.name) + '</h3>\n<div class="rapier-gallery__grid" data-set="' + escape(set.id) + '">' +
		tile(set.first.piece, set.first.name, set.first) + '</div>').join('\n');
	const data = {origin: made.origin, close: CLOSE,
		borders: made.borders.map(pin => ({id: pin.id, zsha384: pin.zsha384})),
		packs: made.packs.map(pin => ({id: pin.id, zsha384: pin.zsha384})),
		groups: made.groups.map(group => ({name: group.name, count: group.count, packs: group.packs})),
		letters: made.letters.map(set => ({id: set.id, count: set.count, zsha384: set.zsha384}))};
	const [app, source, composer, shapes, admit] = await Promise.all(['editor/styles/rapier-app.css', 'editor/styles/rapier-source.css', 'editor/styles/rapier-composer.css',
		'presets/ornaments.mjs', 'draw/ornaments.mjs'].map(file => readFile(join(root, file), 'utf8')));
	const tiles = composer.includes('.rapier-gallery__grid--large') ? partsCss(composer) : TILES;
	const parts = partsCss(app) + '\n' + partsCss(source) + '\n' + tiles;
	const font = async (family, file) => '@font-face{font-family:\'' + family + '\';src:url(data:font/woff2;base64,' + (await readFile(join(root, 'shell/fonts', file))).toString('base64') + ') format(\'woff2\');font-weight:400 700;font-display:swap}';
	const css = await font('Geist', 'Geist.wght400-700.woff2') + '\n' + await font('Geist Mono', 'GeistMono.wght400-700.woff2') + '\n' + parts + '\n' +
		LAYOUT;
	const url = ORIGIN + PATH, card = ORIGIN + '/' + page.image;
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escape(page.title)}</title>
<meta name="description" content="${escape(page.description)}">
<link rel="canonical" href="${url}">
<meta name="theme-color" content="#000000">
<link rel="icon" href="/icon-192.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Rapier">
<meta property="og:title" content="${escape(page.title)}">
<meta property="og:description" content="${escape(page.description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${card}">
<meta property="og:image:width" content="${page.imageSize[0]}">
<meta property="og:image:height" content="${page.imageSize[1]}">
<meta property="og:image:alt" content="${escape(page.imageAlt)}">
<meta property="og:locale" content="en_US">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escape(page.title)}">
<meta name="twitter:description" content="${escape(page.description)}">
<meta name="twitter:image" content="${card}">
<script type="application/ld+json">${jsonInScript(pageData(PATH))}</script>
<style>
${css}
</style>
</head>
<body>
<script>(() => { let theme = 'system'; try { theme = JSON.parse(localStorage.getItem('rapier:preference:theme')) || theme; } catch (_) {}
const light = theme === 'light' || theme !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches;
document.body.classList.toggle('light', light); document.documentElement.style.colorScheme = light ? 'light' : 'dark';
document.querySelector('meta[name="theme-color"]').content = light ? '#ffffff' : '#000000'; })();</script>
<div class="gallery-page">
<header class="gallery-page__bar"><a class="gallery-page__home" href="/">rapier</a><a class="settings-action-btn gallery-page__open" href="/">Open Rapier</a></header>
<main>
<h1>${escape(page.h1)}</h1>
<p class="gallery-page__lead">${escape(page.lead)}</p>
<nav class="gallery-page__tabs" aria-label="Gallery"><div class="theme-switcher theme-switcher--joined theme-switcher--onoff" role="tablist">` +
	[['borders', 'borders'], ['elements', 'elements'], ['letters', 'letters']].map(([id, word]) => '<a class="theme-switcher__btn onoff-btn" role="tab" href="#' + id + '" data-tab="' + id + '">' + word + '</a>').join('') + `</div></nav>
<section class="gallery-page__section" id="borders" aria-label="Borders">
<h2>Borders</h2>
<div class="rapier-gallery__grid rapier-gallery__grid--large">${borders}</div>
</section>
<section class="gallery-page__section" id="elements" aria-label="Elements">
<h2>Elements</h2>
${elements}
</section>
<section class="gallery-page__section" id="letters" aria-label="Letter sets">
<h2>Letter sets</h2>
${letters}
</section>
</main>
<footer>
<p class="gallery-page__credit">Borders, elements and some letter sets are traced by Rapier from the plates of Philipp Luidl and Helmut Huber, <a href="https://archive.org/details/luidl-p.-huber-h.-ornamente-ornaments">Ornamente / Ornaments</a> (Bruckmann, Munich, 1983). The other letter sets are traced from the <a href="https://github.com/jackskip22/rapier/blob/main/src/draw/vendor-notices/british-library-letters-CC0.txt">British Library's scanned book images</a>. The traces are dedicated to the public domain under <a href="https://creativecommons.org/publicdomain/zero/1.0/">CC0 1.0</a> (<a href="https://github.com/jackskip22/rapier/blob/main/src/draw/vendor-notices/luidl-huber-ornaments-CC0.txt">notice</a>).</p>
<nav class="gallery-page__links" aria-label="Rapier pages"><p>${pageLinks(PATH, escape)}</p></nav>
</footer>
</div>
<script type="application/json" id="gallery-data">${jsonInScript(data)}</script>
<script>
${moduleObject(shapes, 'Shapes')}
${moduleObject(admit, 'Ornaments')}
(${script.toString()})();
</script>
</body>
</html>
`;
	return {html, files};
}

export async function writeGalleryPage(root, out) {
	const {html, files} = await galleryPage(root);
	await rm(join(out, 'gallery'), {recursive: true, force: true});
	await mkdir(join(out, 'gallery'), {recursive: true});
	for (const [file, svg] of files) await writeFile(join(out, file), svg);
	await writeFile(join(out, page.file), html);
	return {html, files};
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
	const root = join(new URL('..', import.meta.url).pathname);
	const out = process.argv[2];
	if (!out) throw new Error('node tools/gallery-page.mjs <site-directory>');
	const {html, files} = await writeGalleryPage(root, out);
	const bytes = [...files.values()].reduce((sum, svg) => sum + Buffer.byteLength(svg), 0);
	console.log('gallery.html ' + Buffer.byteLength(html) + ' bytes; ' + files.size + ' pictures, ' + bytes + ' bytes');
}
