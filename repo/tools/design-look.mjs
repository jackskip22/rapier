// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {encodePng, decodePng} from './water-look.mjs';
export {encodePng, decodePng};

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ACCEPTED = join(ROOT, 'tools', 'design-look', 'accepted');
export const DESIGN_TOLERANCE = Object.freeze({channel: 4, share: 0.0005, mean: 0.05});

export const DESIGN_CELLS = Object.freeze([
	{key: '390-dark', width: 390, height: 844, theme: 'dark', mobile: true},
	{key: '390-light', width: 390, height: 844, theme: 'light', mobile: true},
	{key: '1280-dark', width: 1280, height: 800, theme: 'dark', mobile: false},
	{key: '1280-light', width: 1280, height: 800, theme: 'light', mobile: false},
]);

export const DESIGN_VIEWS = Object.freeze(['settings-top', 'settings-bottom', 'notes-settings']);

export const DESIGN_SHOTS = Object.freeze(
	DESIGN_VIEWS.flatMap(view => DESIGN_CELLS.map(cell => Object.freeze({
		id: `${view}-${cell.key}`,
		view,
		...cell,
	}))),
);

const NO_MOTION_SCRIPT = `(() => {
	const css = '#stat-words, #stat-chars, #stat-lines, #stat-read { color: transparent !important; } *, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; transition-duration: 0s !important; transition-delay: 0s !important; scroll-behavior: auto !important; caret-color: transparent !important; }';
	const apply = () => {
		if (document.getElementById('rapier-design-look-still')) return;
		const s = document.createElement('style');
		s.id = 'rapier-design-look-still';
		s.textContent = css;
		(document.head || document.documentElement).appendChild(s);
	};
	if (document.head || document.documentElement) apply();
	document.addEventListener('DOMContentLoaded', apply, {once: true});
})();`;

export function designDifference(a, b) {
	if (a.width !== b.width || a.height !== b.height) {
		return {
			moved: 1,
			mean: 255,
			changedPixels: Math.max(a.width * a.height, b.width * b.height),
			area: {x: 0, y: 0, width: Math.max(a.width, b.width), height: Math.max(a.height, b.height)},
			size: [a.width, a.height, b.width, b.height],
		};
	}
	let moved = 0, sum = 0;
	let minX = a.width, minY = a.height, maxX = -1, maxY = -1;
	const {width, height} = a, n = width * height;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			let worst = 0;
			for (let k = 0; k < 3; k++) {
				const d = Math.abs(a.data[i + k] - b.data[i + k]);
				sum += d;
				if (d > worst) worst = d;
			}
			if (worst > DESIGN_TOLERANCE.channel) {
				moved++;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
			}
		}
	}
	return {
		moved: moved / n,
		mean: sum / (3 * n),
		changedPixels: moved,
		area: moved ? {x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1} : null,
	};
}

export const designPasses = d => d.moved <= DESIGN_TOLERANCE.share && d.mean <= DESIGN_TOLERANCE.mean;

export function formatFailure(r) {
	if (r.missing) return `FAIL ${r.name}: missing accepted picture`;
	if (r.size) return `FAIL ${r.name}: size changed from ${r.size[0]}x${r.size[1]} to ${r.size[2]}x${r.size[3]}`;
	const pct = (r.moved * 100).toFixed(3);
	const area = r.area ? `changed area x=${r.area.x}..${r.area.x + r.area.width} y=${r.area.y}..${r.area.y + r.area.height} (${r.area.width}x${r.area.height})` : 'no bounding area';
	return `FAIL ${r.name}: ${pct}% pixels moved (${r.changedPixels} px, mean ${r.mean.toFixed(2)}/255), ${area}`;
}

async function waitPaint(page) {
	await page.evalFn(async () => {
		if (document.fonts?.ready) await document.fonts.ready;
		await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
	});
}

async function capturePng(page) {
	const r = await page.send('Page.captureScreenshot', {format: 'png'});
	return Buffer.from(r.data, 'base64');
}

async function configureCell(page, cell) {
	await page.send('Emulation.setDeviceMetricsOverride', {
		width: cell.width,
		height: cell.height,
		deviceScaleFactor: 1,
		mobile: cell.mobile,
	});
	await page.send('Emulation.setTouchEmulationEnabled', cell.mobile
		? {enabled: true, maxTouchPoints: 5}
		: {enabled: false});
	const media = [
		{name: 'prefers-color-scheme', value: cell.theme},
		{name: 'prefers-reduced-motion', value: 'reduce'},
		...(cell.mobile
			? [{name: 'hover', value: 'none'}, {name: 'any-hover', value: 'none'}, {name: 'pointer', value: 'coarse'}, {name: 'any-pointer', value: 'coarse'}]
			: [{name: 'hover', value: 'hover'}, {name: 'any-hover', value: 'hover'}, {name: 'pointer', value: 'fine'}, {name: 'any-pointer', value: 'fine'}]),
	];
	await page.send('Emulation.setEmulatedMedia', {features: media});
	const {product} = await page.send('Browser.getVersion');
	const major = /\/(\d+)\./.exec(String(product || ''))?.[1] || '140';
	const ua = cell.mobile
		? `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0 Mobile Safari/537.36`
		: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
	await page.send('Emulation.setUserAgentOverride', {userAgent: ua});
	await page.send('Page.addScriptToEvaluateOnNewDocument', {source: NO_MOTION_SCRIPT});
}

async function titleSizes(page, panelSelector) {
	return page.evalFn(sel => {
		const panel = document.querySelector(sel);
		if (!panel) return [];
		return [...panel.querySelectorAll('.settings-section__title')]
			.filter(el => el.getClientRects().length > 0)
			.map(el => ({
				text: (el.textContent || '').trim(),
				fontSize: getComputedStyle(el).fontSize,
			}));
	}, panelSelector);
}

async function openMainSettings(page, cell) {
	await page.waitFor(`!!document.getElementById('btn-overflow') && document.getElementById('btn-overflow').getClientRects().length > 0`, {timeout: 15000, label: 'settings gear visible'});
	await page.waitFor(`!!document.getElementById('settings-notes-btn') && !document.getElementById('settings-notes-btn').hidden`, {timeout: 15000, label: 'notes button ready'});
	await waitPaint(page);
	if (cell.mobile) await page.tap('#btn-overflow');
	else {
		const r = await page.rect('#btn-overflow');
		await page.mouseClick(r.cx, r.cy);
	}
	await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'main settings panel open'});
	await page.settle();
	await waitPaint(page);
}

async function scrollBody(page, panelSelector, atBottom) {
	return page.evalFn((sel, bottom) => {
		const body = document.querySelector(sel + ' .settings-panel__body');
		if (!body) return null;
		body.scrollTop = bottom ? body.scrollHeight : 0;
		if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
		return {scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight};
	}, panelSelector, atBottom);
}

async function openNotesSettings(page, cell) {
	await page.evalFn(() => {
		const b = document.getElementById('settings-notes-btn');
		b?.scrollIntoView({block: 'center'});
		b?.click();
	});
	await page.waitFor(`(() => {
		const s = document.getElementById('rapier-notes-surface');
		if (s && !s.hidden) return true;
		const o = document.getElementById('confirm-overlay');
		return !!o && !o.inert && o.getAttribute('aria-hidden') !== 'true';
	})()`, {timeout: 15000, label: 'notes surface or confirm'});
	const warned = await page.evalFn(() => {
		const s = document.getElementById('rapier-notes-surface');
		return !(s && !s.hidden);
	});
	if (warned) {
		await page.evalFn(() => document.getElementById('confirm-accept')?.click());
		await page.waitFor(`document.getElementById('confirm-overlay')?.inert === true`, {timeout: 10000, label: 'confirm closed'});
	}
	await page.waitFor(`(() => { const s = document.getElementById('rapier-notes-surface'); return !!s && !s.hidden; })()`, {timeout: 15000, label: 'notes surface open'});
	await page.waitFor(`(() => { const f = globalThis.rapierNotesFacts; return !!f && (!f.reading || f.reading.complete); })()`, {timeout: 15000, label: 'notes folder read'});
	await page.settle();
	await waitPaint(page);

	const menuSel = '.rapier-notes-head [data-notes-act="menu"]';
	await page.waitFor(`!!document.querySelector('${menuSel}') && document.querySelector('${menuSel}').getClientRects().length > 0`, {timeout: 10000, label: 'notes menu button'});
	if (cell.mobile) await page.tap(menuSel);
	else {
		const r = await page.rect(menuSel);
		await page.mouseClick(r.cx, r.cy);
	}
	await page.waitFor(`document.getElementById('rapier-notes-settings-overlay')?.classList.contains('open') === true`, {timeout: 10000, label: 'notes settings panel open'});
	await page.waitFor(`(() => {
		const panel = document.getElementById('rapier-notes-settings-panel');
		return !!panel && panel.querySelectorAll('.settings-section__title').length > 0;
	})()`, {timeout: 10000, label: 'notes settings titles painted'});
	await page.settle();
	await waitPaint(page);
}

export async function renderDesign({tree = ROOT, only = null, log = () => {}} = {}) {
	const htmlPath = join(tree, 'rapier.html');
	if (!existsSync(htmlPath)) throw new Error('Missing built ' + htmlPath + '. Build it first with: node tools/build.mjs');
	if (!existsSync(join(tree, 'parts'))) throw new Error('Missing built ' + join(tree, 'parts') + '. Build it first with: node tools/build.mjs');
	const {launch, openPage, serve} = await import('./witness.mjs');
	const {server, origin} = await serve(tree);
	const profile = join(ROOT, 'dist', 'design-look', 'profile-' + process.pid + '-' + Date.now());
	const browser = await launch(profile);
	const results = [];
	try {
		for (const cell of DESIGN_CELLS) {
			const cellShots = DESIGN_SHOTS.filter(s => s.key === cell.key && (!only || only.includes(s.id)));
			if (!cellShots.length) continue;
			const page = await openPage(browser, null, null);
			try {
				await configureCell(page, cell);
				const loaded = page.once('Page.loadEventFired', 60_000);
				await page.send('Page.navigate', {url: origin + '/rapier.html'});
				await loaded;
				await page.runtimeSettled();
				const schemeOk = await page.evalFn(t => matchMedia(`(prefers-color-scheme: ${t})`).matches, cell.theme);
				if (!schemeOk) throw new Error(`prefers-color-scheme: ${cell.theme} did not take effect`);

				const needMain = cellShots.some(s => s.view === 'settings-top' || s.view === 'settings-bottom');
				const needNotes = cellShots.some(s => s.view === 'notes-settings');
				if (needMain || needNotes) await openMainSettings(page, cell);

				const topShot = cellShots.find(s => s.view === 'settings-top');
				if (topShot) {
					const started = performance.now();
					const scroll = await scrollBody(page, '#settings-panel', false);
					await waitPaint(page);
					const png = await capturePng(page);
					const titles = await titleSizes(page, '#settings-panel');
					const ms = Math.round(performance.now() - started);
					results.push({shot: topShot, png, ms, scroll, titles});
					log(`${topShot.id} ${ms} ms`);
				}

				const bottomShot = cellShots.find(s => s.view === 'settings-bottom');
				if (bottomShot) {
					const started = performance.now();
					const scroll = await scrollBody(page, '#settings-panel', true);
					await waitPaint(page);
					const png = await capturePng(page);
					const titles = await titleSizes(page, '#settings-panel');
					const ms = Math.round(performance.now() - started);
					results.push({shot: bottomShot, png, ms, scroll, titles});
					log(`${bottomShot.id} ${ms} ms`);
				}

				const notesShot = cellShots.find(s => s.view === 'notes-settings');
				if (notesShot) {
					const started = performance.now();
					await openNotesSettings(page, cell);
					const scroll = await scrollBody(page, '#rapier-notes-settings-panel', false);
					await waitPaint(page);
					const png = await capturePng(page);
					const titles = await titleSizes(page, '#rapier-notes-settings-panel');
					const ms = Math.round(performance.now() - started);
					results.push({shot: notesShot, png, ms, scroll, titles});
					log(`${notesShot.id} ${ms} ms`);
				}

				if (page.exceptions.length) throw new Error(`Page exceptions (${cell.key}): ${page.exceptions.join('; ')}`);
			} finally {
				await page.close().catch(() => {});
			}
		}
		const order = new Map(DESIGN_SHOTS.map((s, i) => [s.id, i]));
		results.sort((a, b) => order.get(a.shot.id) - order.get(b.shot.id));
		return {browser: browser.browser, results};
	} finally {
		try {
			const exited = browser.proc.exitCode === null ? new Promise(r => browser.proc.once('exit', r)) : Promise.resolve();
			browser.proc.kill();
			await Promise.race([exited, new Promise(r => setTimeout(r, 2000))]);
		} catch {}
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
}

export async function writeDesign(results, out) {
	await mkdir(out, {recursive: true});
	for (const r of results) await writeFile(join(out, r.shot.id + '.png'), r.png);
	await writeFile(join(out, 'look.json'), JSON.stringify(results.map(r => ({
		id: r.shot.id,
		width: r.shot.width,
		height: r.shot.height,
		theme: r.shot.theme,
		view: r.shot.view,
		ms: r.ms,
		scroll: r.scroll,
		titles: r.titles,
	})), null, 1) + '\n');
}

export async function acceptDesign(out, accepted = ACCEPTED) {
	await mkdir(accepted, {recursive: true});
	let count = 0;
	for (const shot of DESIGN_SHOTS) {
		const src = join(out, shot.id + '.png');
		if (!existsSync(src)) continue;
		await writeFile(join(accepted, shot.id + '.png'), await readFile(src));
		count++;
	}
	return count;
}

export async function compareDesign(out, accepted = ACCEPTED) {
	const rows = [];
	for (const shot of DESIGN_SHOTS) {
		const name = shot.id + '.png', a = join(accepted, name), b = join(out, name);
		if (!existsSync(b)) continue;
		if (!existsSync(a)) { rows.push({name, missing: true, pass: false}); continue; }
		const ab = await readFile(a), bb = await readFile(b);
		if (ab.equals(bb)) { rows.push({name, moved: 0, mean: 0, changedPixels: 0, area: null, pass: true}); continue; }
		const d = designDifference(decodePng(ab), decodePng(bb));
		rows.push({name, ...d, pass: designPasses(d)});
	}
	return rows;
}

const FONT = {'0':'0x1f,0x11,0x11,0x11,0x1f','1':'0x04,0x0c,0x04,0x04,0x0e','2':'0x1f,0x01,0x1f,0x10,0x1f','3':'0x1f,0x01,0x0f,0x01,0x1f','4':'0x11,0x11,0x1f,0x01,0x01','5':'0x1f,0x10,0x1f,0x01,0x1f','6':'0x1f,0x10,0x1f,0x11,0x1f','7':'0x1f,0x01,0x02,0x04,0x04','8':'0x1f,0x11,0x1f,0x11,0x1f','9':'0x1f,0x11,0x1f,0x01,0x1f','.':'0x00,0x00,0x00,0x00,0x04','-':'0x00,0x00,0x1f,0x00,0x00',' ':'0,0,0,0,0'};
for (const [i, c] of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').entries()) FONT[c] = ['0x0e,0x11,0x1f,0x11,0x11','0x1e,0x11,0x1e,0x11,0x1e','0x0f,0x10,0x10,0x10,0x0f','0x1e,0x11,0x11,0x11,0x1e','0x1f,0x10,0x1e,0x10,0x1f','0x1f,0x10,0x1e,0x10,0x10','0x0f,0x10,0x13,0x11,0x0f','0x11,0x11,0x1f,0x11,0x11','0x0e,0x04,0x04,0x04,0x0e','0x01,0x01,0x01,0x11,0x0e','0x11,0x12,0x1c,0x12,0x11','0x10,0x10,0x10,0x10,0x1f','0x11,0x1b,0x15,0x11,0x11','0x11,0x19,0x15,0x13,0x11','0x0e,0x11,0x11,0x11,0x0e','0x1e,0x11,0x1e,0x10,0x10','0x0e,0x11,0x15,0x12,0x0d','0x1e,0x11,0x1e,0x12,0x11','0x0f,0x10,0x0e,0x01,0x1e','0x1f,0x04,0x04,0x04,0x04','0x11,0x11,0x11,0x11,0x0e','0x11,0x11,0x11,0x0a,0x04','0x11,0x11,0x15,0x1b,0x11','0x11,0x0a,0x04,0x0a,0x11','0x11,0x0a,0x04,0x04,0x04','0x1f,0x02,0x04,0x08,0x1f'][i];
function drawText(img, x, y, s, scale = 3) {
	for (const ch of s.toUpperCase()) {
		const rows = (FONT[ch] || FONT[' ']).split(',').map(Number);
		for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (rows[r] >> (4 - c) & 1) {
			for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
				const px = x + c * scale + dx, py = y + r * scale + dy;
				if (px < img.width && py < img.height) img.data.fill(0, (py * img.width + px) * 4, (py * img.width + px) * 4 + 3);
			}
		}
		x += 6 * scale;
	}
}

export async function contactSheet(columns, file, {half = true} = {}) {
	const cells = [];
	for (const shot of DESIGN_SHOTS) {
		const row = [];
		for (const {dir} of columns) {
			const p = join(dir, shot.id + '.png');
			row.push(existsSync(p) ? decodePng(await readFile(p)) : null);
		}
		if (row.some(Boolean)) cells.push({shot, row});
	}
	if (!cells.length) throw new Error('No pictures to compose.');
	const step = half ? 2 : 1;
	const maxW = Math.max(...cells.flatMap(c => c.row.filter(Boolean).map(p => p.width)));
	const maxH = Math.max(...cells.flatMap(c => c.row.filter(Boolean).map(p => p.height)));
	const cw = Math.ceil(maxW / step), ch = Math.ceil(maxH / step), gap = 12, head = 44, side = 340;
	const img = {width: side + columns.length * (cw + gap), height: head + cells.length * (ch + gap), data: null};
	img.data = new Uint8Array(img.width * img.height * 4);
	for (let i = 0; i < img.data.length; i += 4) { img.data[i] = 236; img.data[i + 1] = 236; img.data[i + 2] = 236; img.data[i + 3] = 255; }
	columns.forEach((c, i) => drawText(img, side + i * (cw + gap) + 4, 14, c.label, 3));
	cells.forEach(({shot, row}, j) => {
		const y0 = head + j * (ch + gap);
		drawText(img, 8, y0 + Math.floor(ch / 2) - 6, shot.id, 2);
		row.forEach((p, i) => {
			if (!p) return;
			const x0 = side + i * (cw + gap);
			const ps = Math.max(step, Math.ceil(p.width / cw), Math.ceil(p.height / ch));
			const dw = Math.min(cw, Math.floor(p.width / ps)), dh = Math.min(ch, Math.floor(p.height / ps));
			for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
				const s = ((y * ps) * p.width + x * ps) * 4;
				const d = ((y0 + y) * img.width + x0 + x) * 4;
				img.data.set(p.data.subarray(s, s + 4), d);
			}
		});
	});
	await mkdir(dirname(file), {recursive: true});
	await writeFile(file, encodePng(img));
	return file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
	if (args[0] === '--sheet') {
		const columns = args.slice(2).filter(a => a.includes('=')).map(a => ({label: a.slice(0, a.indexOf('=')), dir: resolve(a.slice(a.indexOf('=') + 1))}));
		console.log(await contactSheet(columns, resolve(args[1]), {half: !args.includes('--full')}));
	} else if (flag('--accept-from')) {
		console.log('Accepted ' + await acceptDesign(resolve(flag('--accept-from'))) + ' pictures into ' + ACCEPTED);
	} else {
		const tree = resolve(flag('--tree') ?? ROOT), label = flag('--label') ?? 'candidate', out = resolve(flag('--out') ?? join(ROOT, 'dist', 'design-look', label));
		const only = flag('--only')?.split(',') ?? null;
		const {browser, results} = await renderDesign({tree, only, log: line => console.error(line)});
		await writeDesign(results, out);
		if (args.includes('--accept')) console.error('Accepted ' + await acceptDesign(out) + ' pictures.');
		const sheet = await contactSheet([...(existsSync(ACCEPTED) && !args.includes('--accept') ? [{label: 'accepted', dir: ACCEPTED}] : []), {label, dir: out}], join(out, 'sheet.png'));
		const rows = args.includes('--no-compare') || args.includes('--accept') ? [] : await compareDesign(out);
		const failed = rows.filter(r => !r.pass);
		for (const r of failed) console.error(formatFailure(r));
		console.log(JSON.stringify({
			browser,
			out,
			sheet,
			shots: results.length,
			failed: failed.map(r => ({name: r.name, moved: r.moved, mean: r.mean, changedPixels: r.changedPixels, area: r.area, size: r.size, missing: r.missing})),
		}, null, 1));
		if (failed.length) process.exitCode = 1;
	}
}
