// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile, writeFile, mkdtemp, rm, mkdir} from 'node:fs/promises';
import {existsSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, extname, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DOORS, doorAssetPath} from '../door-worker.js';
import {launch, openPage} from './witness.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');
const out = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const PATHS = ['/', ...Object.keys(DOORS).filter(path => DOORS[path].h1 && (DOORS[path].view || 'editor') === 'editor')];
const PHONE = [360, 375, 384, 390, 393, 400, 412, 414, 428, 430], DESKTOP = [1280, 1366, 1440, 1536, 1600, 1920];
const VIEWS = [...PHONE.map(width => ({width, height: 1000, coarse: true})), ...DESKTOP.map(width => ({width, height: 1200, coarse: false}))];
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
const EARLY = [...JSON.parse(await readFile(join(root, 'editor/styles.json'), 'utf8')).map(row => row.id), 'rapier-boot-style', 'rapier-boot-theme-style'];
const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
	'.png': 'image/png', '.css': 'text/css', '.txt': 'text/plain', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.xml': 'application/xml'};
const server = createServer(async (req, res) => {
	const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	const file = join(root, path === '/' ? '/index.html' : DOORS[path] ? doorAssetPath(path) : path);
	if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
	res.writeHead(200, {'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache'});
	res.end(await readFile(file));
}).listen(0, '127.0.0.1');
await new Promise(done => server.once('listening', done));
const origin = 'http://127.0.0.1:' + server.address().port;
const receipt = JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8'));
if (receipt.profile !== 'full' || !receipt.firstPaint?.key) throw new Error('Build the full page first: node tools/build.mjs');
const version = /<meta name="rapier-version" content="([^"]+)">/.exec(await readFile(join(root, 'rapier.html'), 'utf8'))?.[1];
if (!version) throw new Error('The built page names no version');

function taker(early) {
	const SKIP_TAGS = new Set(['script', 'template', 'style', 'noscript', 'link', 'meta', 'dialog', 'iframe', 'object', 'embed']);
	const SKIP_IDS = new Set(['toast-root', 'rapier-seo', 'sr-live', 'editor-keyboard-help']);
	const DROP = /^(?:on|aria-)|^(?:contenteditable|tabindex|autofocus|draggable|role|title|aria-label|loading)$/;
	const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	const quote = text => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
	const blobs = globalThis.__rapierFirstPaintBlobs = new Map(), create = URL.createObjectURL;
	URL.createObjectURL = function (value) { const url = create.call(URL, value); if (value instanceof Blob) blobs.set(url, value); return url; };
	const take = () => {
		const width = innerWidth, height = innerHeight, problems = [];
		const element = node => {
			const tag = node.localName;
			if (SKIP_TAGS.has(tag) || SKIP_IDS.has(node.id) || node.classList.contains('sr-only') || node.classList.contains('rapier-boot-failure')) return '';
			if (node.hasAttribute('inert')) return '';
			const style = getComputedStyle(node);
			if (style.display === 'none' || style.opacity === '0') return '';
			if (style.visibility === 'hidden' && ![...node.querySelectorAll('*')].some(child => getComputedStyle(child).visibility === 'visible')) return '';
			if (style.display !== 'contents') {
				const box = node.getBoundingClientRect();
				if (box.bottom <= 0 || box.top >= height || box.right <= 0 || box.left >= width) return '';
				if (node.scrollTop || node.scrollLeft) problems.push('scrolled ' + tag + '.' + node.className);
			}
			if (tag === 'canvas' || tag === 'video') { problems.push('a ' + tag + ' is on screen'); return ''; }
			if (tag === 'svg') {
				const copy = node.cloneNode(true);
				for (const use of copy.querySelectorAll('use')) {
					const symbol = document.getElementById((use.getAttribute('href') || use.getAttribute('xlink:href') || '').slice(1));
					if (!symbol) { problems.push('an icon names a missing shape'); continue; }
					const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
					group.innerHTML = symbol.innerHTML;
					use.replaceWith(group);
				}
				return copy.outerHTML;
			}
			let attributes = '';
			for (const {name, value} of [...node.attributes].sort((x, y) => x.name < y.name ? -1 : x.name > y.name ? 1 : 0)) {
				if (DROP.test(name)) continue;
				let kept = value;
				if (name === 'style') kept = value.replace(/--rapier-intrinsic-height:\s*[^;]+;?\s*/g, '');
				attributes += ' ' + name + '="' + quote(kept) + '"';
			}
			const box = tag === 'input' && /^(?:checkbox|radio)$/.test(node.type);
			if (box && node.checked && !node.hasAttribute('checked')) attributes += ' checked=""';
			if ((tag === 'input' && !box || tag === 'textarea') && node.value) problems.push('a field holds a value');
			if (tag === 'img' && node.naturalWidth === 1 && Number(node.getAttribute('data-rapier-natural-width')) > 1) problems.push('placeholder: a picture had not arrived');
			let inner = '';
			for (const child of node.childNodes) inner += child.nodeType === 3 ? escape(child.data) : child.nodeType === 1 ? element(child) : '';
			return /^(?:img|br|hr|input|wbr|source)$/.test(tag) ? '<' + tag + attributes + '>' : '<' + tag + attributes + '>' + inner + '</' + tag + '>';
		};
		let html = '';
		for (const child of document.body.childNodes) html += child.nodeType === 1 ? element(child) : '';
		const rootAttributes = [...document.documentElement.attributes].map(({name, value}) => [name, value]);
		const known = new Set(early), css = [];
		for (const style of document.querySelectorAll('style'))
			if (!known.has(style.id) && !(style.id === '' && style.parentNode === document.head && style.textContent === '#rapier-seo{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}#rapier-seo>:not(.rapier-page-id){display:none}')) css.push(style.textContent);
		for (const sheet of document.adoptedStyleSheets) css.push([...sheet.cssRules].map(rule => rule.cssText).join('\n'));
		return {html, css, root: rootAttributes, body: document.body.className, width, height, problems,
			coarse: matchMedia('(pointer: coarse)').matches, fontSize: getComputedStyle(document.documentElement).fontSize};
	};
	const watch = new MutationObserver(() => {
		if (!document.body?.classList.contains('rapier-first-ready') || globalThis.__rapierFirstPaintTaken) return;
		watch.disconnect();
		globalThis.__rapierFirstPaintTaken = take();
	});
	watch.observe(document, {attributes: true, attributeFilter: ['class'], subtree: true});
}

async function fresh(browser, {width, height, coarse}, scheme) {
	const page = await openPage(browser);
	await page.send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: coarse ? 3 : 1, mobile: coarse});
	await page.send('Emulation.setTouchEmulationEnabled', coarse ? {enabled: true, maxTouchPoints: 5} : {enabled: false});
	await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: scheme}, {name: 'pointer', value: coarse ? 'coarse' : 'fine'}, {name: 'hover', value: coarse ? 'none' : 'hover'}]});
	await page.send('Emulation.setUserAgentOverride', {userAgent: coarse ? PHONE_UA : DESKTOP_UA});
	return page;
}

async function take(browser, path, view, scheme, attempt = 1) {
	try { return await takeOnce(browser, path, view, scheme); }
	catch (error) { if (attempt < 4 && /placeholder/.test(error.message)) return take(browser, path, view, scheme, attempt + 1); throw error; }
}

async function takeOnce(browser, path, view, scheme) {
	const page = await fresh(browser, view, scheme);
	try {
		await page.send('Page.addScriptToEvaluateOnNewDocument', {source: '(' + taker.toString() + ')(' + JSON.stringify(EARLY) + ');'});
		await page.send('Page.navigate', {url: origin + path});
		await page.waitFor('!!globalThis.__rapierFirstPaintTaken', {timeout: 60_000, label: path + ' released its first screen'});
		const taken = await page.evalFn(async () => {
			const taken = globalThis.__rapierFirstPaintTaken;
			const urls = [...new Set(taken.html.match(/blob:[^"]+/g) || [])];
			for (const url of urls) {
				const blob = globalThis.__rapierFirstPaintBlobs.get(url);
				if (!blob) throw new Error('A picture on screen has no kept bytes: ' + url);
				const data = await new Promise(done => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsDataURL(blob); });
				taken.html = taken.html.split(url).join(data);
			}
			return taken;
		});
		if (taken.problems.length) throw new Error(path + ' ' + view.width + ' ' + scheme + ': ' + taken.problems.join('; '));
		if (taken.coarse !== view.coarse) throw new Error('The browser did not take the pointer it was given');
		return taken;
	} finally { await dispose(browser, page); }
}

async function dispose(browser, page) {
	await page.close();
	await browser.send('Target.closeTarget', {targetId: page.targetId}).catch(() => {});
	if (page.browserContextId) await browser.send('Target.disposeBrowserContext', {browserContextId: page.browserContextId}).catch(() => {});
}

async function pool(items, size, work) {
	const results = new Array(items.length);
	let next = 0;
	await Promise.all(Array.from({length: size}, async () => { while (next < items.length) { const at = next++; results[at] = await work(items[at]); } }));
	return results;
}

const profile = await mkdtemp(join(tmpdir(), 'rapier-first-paint-'));
const browser = await launch(profile);
try {
	if (!check) {
		const jobs = PATHS.flatMap(path => VIEWS.map(view => ({path, view}))).filter(job => !process.env.RAPIER_FIRST_PAINT_ONLY || new RegExp(process.env.RAPIER_FIRST_PAINT_ONLY).test(job.path + ':' + job.view.width));
		const rows = (await pool(jobs, 2, async ({path, view}) => {
			let light, dark;
			try {
				for (let attempt = 0; attempt < 3 && (!light || light.html !== dark.html); attempt++)
					[light, dark] = [await take(browser, path, view, 'light'), await take(browser, path, view, 'dark')];
				if (light.html !== dark.html) throw new Error('placeholder: the light and dark screens never agreed');
			}
			catch (error) {
				console.log(path, view.width, 'left out:', error.message);
				return null;
			}
			console.log(path, view.width, view.coarse ? 'phone' : 'desktop', light.html.length, 'chars');
			return {path, coarse: view.coarse, width: view.width, css: [...light.css, ...dark.css], html: light.html.split(version).join('\u0001'),
				light: {root: light.root, body: light.body}, dark: {root: dark.root, body: dark.body}};
		})).filter(Boolean);
		let paths = {};
		if (process.env.RAPIER_FIRST_PAINT_ONLY) {
			const kept = await readFile(join(root, 'editor/first-paint.json'), 'utf8').then(JSON.parse).catch(() => null);
			if (kept?.key === receipt.firstPaint.key) for (const [path, list] of Object.entries(kept.paths)) {
				const rest = list.map(row => ({...row, widths: row.widths.filter(width => !rows.some(taken => taken.path === path && taken.width === width && taken.coarse === row.coarse))}))
					.filter(row => row.widths.length);
				if (rest.length) paths[path] = rest;
			}
		}
		for (const row of rows) {
			if (!row.html.trim()) { console.log(row.path, row.width, 'left out: nothing on screen at its release'); continue; }
			const list = paths[row.path] ||= [];
			const same = list.find(kept => kept.coarse === row.coarse && kept.html === row.html &&
				JSON.stringify([kept.light, kept.dark]) === JSON.stringify([row.light, row.dark]));
			if (same) same.widths.push(row.width);
			else list.push({coarse: row.coarse, widths: [row.width], html: row.html, light: row.light, dark: row.dark});
		}
		const kept = process.env.RAPIER_FIRST_PAINT_ONLY ? await readFile(join(root, 'editor/first-paint.json'), 'utf8').then(JSON.parse).catch(() => null) : null;
		const css = [...new Set([...(kept?.key === receipt.firstPaint.key ? kept.css || [] : []), ...rows.flatMap(row => row.css)])];
		const record = {key: receipt.firstPaint.key, version: '\u0001', css, paths};
		const text = JSON.stringify(record, null, '\t') + '\n';
		await writeFile(join(root, 'editor/first-paint.json'), text);
		console.log('wrote editor/first-paint.json (' + text.length + ' chars, ' + Object.values(paths).flat().length + ' pictures); build again to carry it');
	} else {
		if (!receipt.firstPaint.current) throw new Error('editor/first-paint.json is stale: run node tools/first-paint.mjs, then node tools/build.mjs');
		if (out) await mkdir(out, {recursive: true});
		const failures = [];
		const record = JSON.parse(await readFile(join(root, 'editor/first-paint.json'), 'utf8'));
		for (const path of PATHS) for (const view of [{width: 390, height: 844, coarse: true}, {width: 1280, height: 800, coarse: false}]) for (const scheme of ['light', 'dark']) {
			if (!record.paths[path]?.some(row => row.coarse === view.coarse && row.widths.includes(view.width))) { console.log(path, view.width, scheme, 'has no picture'); continue; }
			const page = await fresh(browser, view, scheme);
			try {
				await page.send('Network.enable');
				await page.send('Network.emulateNetworkConditions', {offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 1.6e6 / 8});
				await page.send('Page.addScriptToEvaluateOnNewDocument', {source: 'document.addEventListener("DOMContentLoaded",()=>{});new MutationObserver((m,o)=>{if(document.head){const s=document.createElement("style");s.textContent="#toast-root{visibility:hidden!important}";document.head.append(s);o.disconnect();}}).observe(document,{childList:true,subtree:true});'});
				await page.send('Page.navigate', {url: origin + path});
				await page.waitFor(`performance.getEntriesByName('rapier-first-paint').length > 0`, {timeout: 60_000, label: path + ' showed its picture'});
				await page.sleep(300);
				const early = await page.send('Page.captureScreenshot', {format: 'png'});
				const shownEarly = await page.evalFn(() => !document.body.classList.contains('rapier-first-ready'));
				await page.send('Network.emulateNetworkConditions', {offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1});
				await page.waitFor(`document.body.classList.contains('rapier-first-ready')`, {timeout: 120_000, label: path + ' released its document'});
				await page.sleep(1500);
				const ready = await page.send('Page.captureScreenshot', {format: 'png'});
				const differing = await page.evalFn(async (a, b) => {
					const pixels = async data => { const image = new Image(); image.src = 'data:image/png;base64,' + data; await image.decode();
						const canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
						return context.getImageData(0, 0, image.width, image.height).data; };
					const [x, y] = [await pixels(a), await pixels(b)];
					if (x.length !== y.length) return -1;
					let count = 0;
					for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 48) count++;
					return count;
				}, early.data, ready.data);
				const name = (path.slice(1) || 'home') + '-' + view.width + '-' + scheme;
				if (out) for (const [kind, shot] of [['picture', early], ['editor', ready]]) await writeFile(join(out, name + '-' + kind + '.png'), Buffer.from(shot.data, 'base64'));
				console.log(name, shownEarly ? '' : '(editor arrived first)', 'pixels differing:', differing);
				if (!shownEarly || differing !== 0) failures.push(name + (shownEarly ? ' differs in ' + differing + ' pixels' : ' showed no picture before the editor'));
			} finally { await dispose(browser, page); }
		}
		if (failures.length) throw new Error('The first visit\'s pictures differ from the editor: ' + failures.join('; ') + '. Take them again: node tools/first-paint.mjs, then build.');
		console.log('first paint: every picture matches the editor\'s first screen');
	}
} finally {
	try { await browser.send('Browser.close'); } catch (_) {}
	browser.proc.kill('SIGTERM');
	server.close();
	await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
}
