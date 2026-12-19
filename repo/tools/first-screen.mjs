// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile, writeFile, mkdtemp} from 'node:fs/promises';
import {existsSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, extname, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DOORS, GUIDES, doorAssetPath} from '../door-worker.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PART_SURFACES = Object.freeze({
	jxl: Object.freeze({part: 'jxl', selector: '.rapier-jxl-view', sheets: ['rapier-jxl-style'], ready: `!document.documentElement.classList.contains('rapier-jxl-start') && !!document.querySelector('.rapier-jxl-view')`}),
	notes: Object.freeze({part: 'notes', selector: '#rapier-notes-surface', sheets: ['rapier-notes-style', 'rapier-todo-style'], built: true,
		ready: `document.body.classList.contains('rapier-notes-open') && !document.querySelector('#toast-root .rapier-progress') && !document.documentElement.classList.contains('rapier-notes-start')`}),
});
function takerInit() {
	new MutationObserver(() => document.getElementById('rapier-first-early')?.remove()).observe(document, {childList: true, subtree: true});
	const append = Node.prototype.appendChild;
	Node.prototype.appendChild = function (node) {
		if (node?.id && !globalThis.__rapierBuilt?.[node.id]) (globalThis.__rapierBuilt ||= {})[node.id] = node.outerHTML;
		return append.call(this, node);
	};
}
export const FIRST_SCREEN_PATHS = Object.freeze(['/', ...Object.keys(DOORS).filter(path => DOORS[path].h1 &&
	((DOORS[path].view || 'editor') === 'editor' || PART_SURFACES[DOORS[path].view])), ...Object.keys(GUIDES)]);

export {firstScreenKey, firstScreenElement} from './first-screen-record.mjs';

function capture() {
	const rootAttributes = () => Object.fromEntries([...document.documentElement.attributes].map(({name, value}) => [name, value])
		.filter(([name]) => !/^data-(?:rapier-external-links|rapier-inline-host|command-palette|pasting|compare|focus)$/.test(name)));
	const host = document.getElementById('editor-blocks');
	if (!host) return {problem: 'the editor has no block list'};
	const wrappers = [...host.querySelectorAll(':scope > .block-wrapper, :scope > .block-sleep-group > .block-wrapper')];
	const flows = [];
	for (const image of host.querySelectorAll('img[data-rapier-image-layout]')) {
		if (image.style.position !== 'absolute') continue;
		const picture = image.closest('.block-wrapper'), at = wrappers.indexOf(picture);
		const owner = wrappers.slice(at + 1).find(wrapper => wrapper.querySelector('[data-rapier-flow]'));
		const words = owner?.querySelector('[data-rapier-flow]'), line = words?.querySelector('.rapier-flow-line');
		const read = picture.querySelector(':scope > .block-read'), held = image.closest('p');
		if (!owner || !line || !read || !held) return {problem: 'the picture flow placed a picture without its words'};
		const column = words.getBoundingClientRect(), first = line.getBoundingClientRect(), frame = read.getBoundingClientRect();
		const at2 = name => parseFloat(image.style.getPropertyValue(name));
		const box = {left: frame.left + at2('left'), top: frame.top + at2('top'), width: at2('width')};
		if (![box.left, box.top, box.width].every(Number.isFinite)) return {problem: 'the picture flow placed a picture without its box'};
		box.right = box.left + box.width;
		const top = frame.top;
		if (frame.top > innerHeight) continue;
		const side = Math.abs(box.right - column.right) < 0.75 ? 'right' : Math.abs(box.left - column.left) < 0.75 ? 'left' : '';
		if (!side) return {problem: 'the picture flow placed a picture away from the column edge: ' + JSON.stringify([box.left, box.right, column.left, column.right])};
		const size = parseFloat(getComputedStyle(held).fontSize);
		const height = at2('height'), wordsTop = words.getBoundingClientRect().top, wordsSize = parseFloat(getComputedStyle(words).fontSize);
		flows.push({picture: at, owner: wrappers.indexOf(owner), side, width: box.width / column.width * 100, top: (box.top - top) / size,
			aspect: height / box.width, drop: (box.top - wordsTop) / wordsSize,
			gap: side === 'right' ? box.left - first.right : first.left - box.right, src: image.currentSrc || image.src,
			styles: [picture, read, held].map(element => [...element.style].filter(name => !name.startsWith('--') && !/^(?:margin|padding)-(?:left|right)$/.test(name))
				.map(name => name + ':' + element.style.getPropertyValue(name)).join(';')),
			text: [...owner.style].filter(name => !name.startsWith('--')).map(name => name + ':' + owner.style.getPropertyValue(name)).join(';')});
	}
	const keep = /^(?:class|data-heading-level|data-folded|data-section-collapsible)$/;
	const sourceMark = list => {
		let hash = 2166136261;
		for (const raw of list) {
			const text = raw + '\u0000';
			for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
		}
		return list.length + ':' + (hash >>> 0).toString(36);
	};
	const reach = innerHeight * 1.5, shown = wrappers.findIndex(wrapper => wrapper.getBoundingClientRect().top > reach);
	const carried = shown < 0 ? wrappers.length : Math.max(1, shown);
	if (wrappers.some(wrapper => !wrapper._rapierBlock)) return {problem: 'a block wrapper has no block'};
	const raws = wrappers.map(wrapper => String(wrapper._rapierBlock.raw ?? ''));
	const blocks = [];
	for (const wrapper of wrappers.slice(0, carried)) {
		const block = wrapper._rapierBlock;
		if (!block) return {problem: 'a block wrapper has no block'};
		const attributes = {};
		for (const {name, value} of wrapper.attributes) if (keep.test(name)) attributes[name] = value;
		const gap = wrapper.style.getPropertyValue('--md-block-gap'), anchor = wrapper.style.getPropertyValue('--md-rhythm-anchor');
		const style = (gap ? '--md-block-gap: ' + gap.trim() + ';' : '') + (anchor ? ' --md-rhythm-anchor: ' + anchor.trim() + ';' : '');
		if (style) attributes.style = style.trim();
		const read = wrapper.querySelector(':scope > .block-read');
		let controls = '';
		for (const child of wrapper.children) if (child !== read) {
			const copy = child.cloneNode(true);
			copy.removeAttribute('data-block-id');
			controls += copy.outerHTML;
		}
		blocks.push({attributes, html: read ? String(block.rendered ?? '') : null, controls});
	}
	const attributesOf = element => Object.fromEntries([...element.attributes].map(({name, value}) => [name, value]));
	const named = id => { const element = document.getElementById(id); return element ? {attributes: attributesOf(element), text: element.childElementCount ? null : element.textContent} : null; };
	const editor = Object.fromEntries(Object.entries(attributesOf(host)).filter(([name]) => /^(?:class|lang|dir)$/.test(name)));
	if (flows.some(flow => !blocks[flow.owner])) return {problem: 'a flowed picture\'s words lie past the first screen'};
	for (const flow of flows) { blocks[flow.picture].attributes['data-rapier-early-flow'] = String(flow.picture); blocks[flow.owner].attributes['data-rapier-early-flow-words'] = ''; }
	return {
		mark: sourceMark(raws), blocks, flows,
		theme: {root: rootAttributes(), body: document.body.className.split(/\s+/).filter(token => token === 'light' || token === 'dark').join(' ')},
		shell: {'editor-blocks': {attributes: editor, text: null}, ...Object.fromEntries(['filename-btn', 'filename-ext-btn', 'btn-undo', 'btn-redo'].map(id => [id, named(id)]))},
	};
}

function capturePart(spec) {
	const rootAttributes = () => Object.fromEntries([...document.documentElement.attributes].map(({name, value}) => [name, value])
		.filter(([name]) => !/^data-(?:rapier-external-links|rapier-inline-host|command-palette|pasting|compare|focus)$/.test(name)));
	const surface = document.querySelector(spec.selector);
	if (!surface) return {problem: 'the view is not up'};
	const copy = surface.cloneNode(true);
	copy.querySelector('#toast-root')?.remove();
	for (const media of copy.querySelectorAll('[src^="blob:"]')) media.removeAttribute('src');
	const sheets = spec.sheets.map(id => ({id, css: document.getElementById(id)?.textContent ?? null}));
	if (sheets.some(sheet => sheet.css === null || /<\/style/i.test(sheet.css))) return {problem: 'a part sheet is missing'};
	const attributesOf = element => Object.fromEntries([...element.attributes].map(({name, value}) => [name, value]));
	let built = null;
	if (spec.built) {
		const markup = globalThis.__rapierBuilt?.[surface.id];
		if (!markup) return {problem: 'the surface was not seen as built'};
		let hash = 2166136261;
		for (let index = 0; index < markup.length; index++) hash = Math.imul(hash ^ markup.charCodeAt(index), 16777619);
		built = markup.length + ':' + (hash >>> 0).toString(36);
	}
	return {part: {id: spec.part, html: copy.outerHTML, sheets, built, ...spec.gpu ? {gpu: !!navigator.gpu} : {}, ...spec.viewport ? {viewport: [innerWidth, innerHeight]} : {}}, theme: {root: rootAttributes(), body: document.body.className.split(/\s+/).filter(token => token === 'light' || token === 'dark').join(' ')}};
}

async function take(openPage, browser, origin, path, scheme) {
	const page = await openPage(browser);
	try {
		await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 3, mobile: true});
		await page.send('Emulation.setEmulatedMedia', {features: [{name: 'hover', value: 'none'}, {name: 'any-hover', value: 'none'},
			{name: 'pointer', value: 'coarse'}, {name: 'any-pointer', value: 'coarse'}, {name: 'prefers-color-scheme', value: scheme}]});
		await page.send('Page.addScriptToEvaluateOnNewDocument', {source: '(' + takerInit.toString() + ')();'});
		await page.send('Page.navigate', {url: origin + path});
		await page.waitFor(`document.body?.classList.contains('rapier-first-ready')`, {timeout: 60_000, label: path + ' released its document'});
		const spec = PART_SURFACES[DOORS[path]?.view];
		if (spec) await page.waitFor(spec.ready, {timeout: 60_000, label: path + ' opened its view'});
		await page.sleep(1000);
		const taken = spec ? await page.evalFn(capturePart, {part: spec.part, selector: spec.selector, sheets: spec.sheets, built: !!spec.built, gpu: !!spec.gpu, viewport: !!spec.viewport}) : await page.evalFn(capture);
		if (taken.problem) throw new Error(path + ' ' + scheme + ': ' + taken.problem);
		for (const flow of taken.flows || []) flow.src = await page.evalFn(src => {
			const image = [...document.querySelectorAll('#editor-blocks img[data-rapier-image-layout]')].find(node => (node.currentSrc || node.src) === src);
			if (!image?.naturalWidth) return null;
			const canvas = document.createElement('canvas');
			canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
			canvas.getContext('2d').drawImage(image, 0, 0);
			return canvas.toDataURL('image/png');
		}, flow.src);
		if ((taken.flows || []).some(flow => !flow.src)) throw new Error(path + ' ' + scheme + ': a flowed picture had not arrived');
		return taken;
	} finally {
		await page.close();
		await browser.send('Target.closeTarget', {targetId: page.targetId}).catch(() => {});
		if (page.browserContextId) await browser.send('Target.disposeBrowserContext', {browserContextId: page.browserContextId}).catch(() => {});
	}
}

const FLOW_WIDTHS = [320, 360, 375, 390, 412, 430, 480, 540, 600, 720, 768, 820, 1024, 1280, 1440, 1920];
async function flowReach(openPage, browser, origin, path) {
	let reach = 0;
	for (const width of FLOW_WIDTHS) {
		const page = await openPage(browser);
		try {
			const phone = width <= 600;
			await page.send('Emulation.setDeviceMetricsOverride', {width, height: phone ? 844 : 900, deviceScaleFactor: phone ? 3 : 1, mobile: phone});
			await page.send('Emulation.setTouchEmulationEnabled', {enabled: phone, maxTouchPoints: phone ? 5 : 1});
			await page.send('Emulation.setEmulatedMedia', {features: [{name: 'hover', value: phone ? 'none' : 'hover'}, {name: 'any-hover', value: phone ? 'none' : 'hover'},
				{name: 'pointer', value: phone ? 'coarse' : 'fine'}, {name: 'any-pointer', value: phone ? 'coarse' : 'fine'}]});
			await page.send('Page.addScriptToEvaluateOnNewDocument', {source: 'new MutationObserver(() => document.getElementById("rapier-first-early")?.remove()).observe(document, {childList: true, subtree: true});'});
			await page.send('Page.navigate', {url: origin + path});
			await page.waitFor(`document.body?.classList.contains('rapier-first-ready')`, {timeout: 60_000, label: path + ' at ' + width});
			await page.sleep(1000);
			const holds = await page.evalFn(() => [...document.querySelectorAll('#editor-blocks img[data-rapier-image-layout]')].every(image => {
				if (image.style.position !== 'absolute') return true;
				const read = image.closest('.block-read'), frame = read.getBoundingClientRect();
				if (frame.top > innerHeight) return true;
				const wrappers = [...document.querySelectorAll('#editor-blocks > .block-wrapper, #editor-blocks > .block-sleep-group > .block-wrapper')];
				const words = wrappers.slice(wrappers.indexOf(image.closest('.block-wrapper')) + 1).find(wrapper => wrapper.querySelector('[data-rapier-flow]'))?.querySelector('[data-rapier-flow]');
				const bottom = frame.top + parseFloat(image.style.top) + parseFloat(image.style.height);
				return !!words && words.getBoundingClientRect().bottom >= bottom - 0.5;
			}));
			if (!holds) break;
			reach = width;
		} finally {
			await page.close();
			await browser.send('Target.closeTarget', {targetId: page.targetId}).catch(() => {});
			if (page.browserContextId) await browser.send('Target.disposeBrowserContext', {browserContextId: page.browserContextId}).catch(() => {});
		}
	}
	return reach;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const {launch, openPage} = await import('./witness.mjs');
	const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8',
		'.png': 'image/png', '.css': 'text/css', '.txt': 'text/plain', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.xml': 'application/xml'};
	const staged = await mkdtemp(join(tmpdir(), 'rapier-first-screen-docs-'));
	const {stageDocumentation} = await import('./stage-site.mjs');
	await stageDocumentation(join(root, '../docs'), staged, Object.values(GUIDES).map(guide => guide.file));
	const server = createServer(async (req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		const file = /^\/docs\/[a-z0-9-]+\.md$/.test(path) ? join(staged, path) : join(root, path === '/' ? '/index.html' : DOORS[path] || GUIDES[path] ? doorAssetPath(path) : path);
		if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
		res.writeHead(200, {'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache'});
		res.end(await readFile(file));
	}).listen(0, '127.0.0.1');
	await new Promise(done => server.once('listening', done));
	const origin = 'http://127.0.0.1:' + server.address().port;
	const receipt = JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8'));
	if (receipt.profile !== 'full' || !receipt.firstScreen?.key) throw new Error('Build the full page first: node tools/build.mjs');
	const version = /<meta name="rapier-version" content="([^"]+)">/.exec(await readFile(join(root, 'rapier.html'), 'utf8'))?.[1];
	if (!version) throw new Error('The built page names no version');
	const browser = await launch(await mkdtemp(join(tmpdir(), 'rapier-first-screen-')));
	const paths = {};
	try {
		for (const path of FIRST_SCREEN_PATHS.filter(path => !process.env.RAPIER_FIRST_SCREEN_ONLY || new RegExp(process.env.RAPIER_FIRST_SCREEN_ONLY).test(path))) {
			try {
				let light, dark;
				for (let attempt = 0; attempt < 3; attempt++) {
					[light, dark] = [await take(openPage, browser, origin, path, 'light'), await take(openPage, browser, origin, path, 'dark')];
					if (JSON.stringify([light.mark, light.blocks, light.shell]) === JSON.stringify([dark.mark, dark.blocks, dark.shell])) break;
				}
				const hide = text => typeof text === 'string' ? text.split(version).join('\u0001') : text;
				if (light.part) {
					const {html: lightHtml, ...lightRest} = light.part, {html: darkHtml, ...darkRest} = dark.part;
					if (JSON.stringify(lightRest) !== JSON.stringify(darkRest)) throw new Error('the light and dark views differ beyond their surface');
					paths[path] = {part: {...lightRest, html: hide(lightHtml), ...darkHtml !== lightHtml ? {darkHtml: hide(darkHtml)} : {}}, light: light.theme, dark: dark.theme};
					console.log(path, 'view', light.part.id, lightHtml.length, 'chars', darkHtml !== lightHtml ? '(own dark surface)' : '');
					continue;
				}
				const flowShape = flows => (flows || []).map(({src, darkSrc, ...rest}) => rest);
				for (const [index, flow] of (light.flows || []).entries()) if (dark.flows?.[index] && dark.flows[index].src !== flow.src) flow.darkSrc = dark.flows[index].src;
				const same = JSON.stringify([light.mark, light.blocks, light.shell, flowShape(light.flows)]) === JSON.stringify([dark.mark, dark.blocks, dark.shell, flowShape(dark.flows)]);
				if (!same) {
					const parts = ['mark', 'blocks', 'shell'].filter(key => JSON.stringify(light[key]) !== JSON.stringify(dark[key]));
					if (process.env.DUMP) (await import('node:fs')).writeFileSync(process.env.DUMP, JSON.stringify({light, dark}));
					throw new Error('the light and dark releases differ beyond their theme: ' + parts.join(', '));
				}
				const reach = light.flows?.length ? await flowReach(openPage, browser, origin, path) : 0;
				if (light.flows?.length && reach < 390) throw new Error('the picture flow hangs its picture past its words on phones');
				paths[path] = {mark: light.mark, blocks: light.blocks.map(block => ({...block, html: hide(block.html)})), shell: light.shell,
					flows: light.flows, ...reach ? {reach} : {}, light: light.theme, dark: dark.theme};
				console.log(path, light.blocks.length, 'blocks', reach ? 'up to ' + reach + ' px' : '');
			} catch (error) { console.log(path, 'left out:', error.message); }
		}
	} finally { try { await browser.send('Browser.close'); } catch (_) {} server.close(); }
	const text = JSON.stringify({key: receipt.firstScreen.key, paths}, null, '\t') + '\n';
	await writeFile(join(root, 'editor/first-screen.json'), text);
	console.log('wrote editor/first-screen.json (' + text.length + ' chars); build again to carry it');
}
