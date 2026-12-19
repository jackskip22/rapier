// SPDX-License-Identifier: AGPL-3.0-only
import {spawn} from 'node:child_process';
import {readFile, writeFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {SITE_PAGES} from '../door-worker.js';
import {chromePath} from './witness.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chrome = chromePath();
const font = async name => 'data:font/woff2;base64,' + (await readFile(join(root, 'shell/fonts', name))).toString('base64');
const SANS = await font('Geist.wght400-700.woff2'), MONO = await font('GeistMono.wght400-700.woff2');
const CARDS = [
	{file: 'og.png', logo: true},
	{file: 'og-draw.png', kept: true, name: 'rapier draw', line: 'Draw and paint in Markdown.', detail: 'Editable SVG, connected arrows, typographic art, MyPaint brushes and watercolor inside your Markdown file.', site: 'rapier.website/draw'},
	{file: 'og-watercolor.png', kept: true, name: 'rapier watercolor', line: 'Water, pigment, paper.', detail: 'Free watercolor painting in your browser.', site: 'rapier.website/watercolor', picture: 'watercolor-painting.png'},
	{file: 'og-signature.png', kept: true, name: 'rapier signature', line: 'Sign a PDF free online.', detail: 'Private, no account, nothing uploaded.', site: 'rapier.website/signature'},
	{file: 'og-paint.png', name: 'rapier paint', line: 'Paint on your phone.', detail: 'Oil, bristle, pencil, pen and watercolor brushes. Free, in your browser.', site: 'rapier.website/paint'},
];
for (const [path, page] of Object.entries(SITE_PAGES)) if (page.image && !CARDS.some(card => card.file === page.image))
	CARDS.push({file: page.image, name: 'rapier', line: page.name, detail: page.description || '', site: 'rapier.website' + path});
const esc = value => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const cardHtml = ({name, line, detail, site, picture, logo}) => logo ? logoHtml() : `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
@font-face{font-family:Geist;src:url(${SANS}) format("woff2");font-weight:400 700}
@font-face{font-family:"Geist Mono";src:url(${MONO}) format("woff2");font-weight:400 700}
html,body{margin:0;width:1200px;height:630px;overflow:hidden;background:#fff;color:#000;font-family:Geist}
.card{position:relative;width:1200px;height:630px;display:flex;align-items:center;gap:72px;padding:0 96px;box-sizing:border-box}
.logo{width:260px;height:260px;flex:none;background:#000;color:#fff;display:flex;align-items:center;justify-content:center;font:400 200px/1 "Geist Mono"}
.logo span{transform:translateY(-6%)}
.words{display:flex;flex-direction:column;gap:22px;min-width:0}
h1{margin:0;font:600 112px/1 "Geist Mono";letter-spacing:-.04em}
.line{font-size:46px;line-height:1.15;font-weight:600;letter-spacing:-.01em}
.detail{font-size:27px;line-height:1.4;color:#555;max-width:640px}
.site{position:absolute;right:96px;bottom:52px;font:500 28px/1 "Geist Mono";color:#000}
.painting{position:absolute;inset:0 0 0 auto;width:70%;height:100%;object-fit:contain;object-position:right center}
.water .logo{position:absolute;left:64px;top:54px;width:66px;height:66px;font-size:50px}
.water .words{position:absolute;left:64px;top:160px;max-width:465px;gap:18px;z-index:1}
.water h1{font-size:52px;line-height:1.05;max-width:350px}
.water .line{font-size:36px;max-width:330px}
.water .detail{font-size:25px;max-width:320px}
.water .site{left:64px;right:auto;bottom:55px;font-size:24px}
</style></head><body><div class="card${picture ? ' water' : ''}">${picture ? '<img class="painting" src="' + esc(picture) + '" alt="">' : ''}<div class="logo"><span>r</span></div><div class="words"><h1${picture ? '' : ' style="font-size:' + (name.length > 6 ? 80 : 112) + 'px"'}>${esc(name)}</h1><div class="line">${esc(line)}</div><div class="detail">${esc(detail)}</div></div><div class="site">${esc(site)}</div></div></body></html>`;

export
const logoHtml = () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
@font-face{font-family:"Geist Mono";src:url(${MONO}) format("woff2");font-weight:400 700}
html,body{margin:0;background:#000}
.card{width:1200px;height:630px;background:#000;color:#fff;display:flex;align-items:center;justify-content:center;font:400 581px/1 "Geist Mono"}
.card span{transform:translateY(-8.9%)}
</style></head><body><div class="card"><span>r</span></div></body></html>`;

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await drawCards(new Set(process.argv.slice(2)));
async function drawCards(requested) {
if ([...requested].some(file => !CARDS.some(card => card.file === file))) throw new Error('Name a preview PNG from the card list');
const dir = await mkdtemp(join(tmpdir(), 'rapier-og-'));
const proc = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + join(dir, 'profile'), 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
try {
	const ws = await new Promise((ok, no) => { let err = ''; proc.stderr.on('data', d => { err += d; const m = err.match(/DevTools listening on (ws:\S+)/); if (m) ok(m[1]); }); proc.on('exit', c => no(new Error('Chromium exited ' + c + '\n' + err.slice(-800)))); });
	const http = ws.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
	const target = (await (await fetch(http + '/json')).json()).find(t => t.type === 'page');
	const sock = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((ok, no) => { sock.onopen = ok; sock.onerror = no; });
	let id = 0; const pending = new Map();
	sock.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
	const send = (method, params = {}) => new Promise((ok, no) => { const i = ++id; pending.set(i, m => m.error ? no(new Error(method + ': ' + m.error.message)) : ok(m.result)); sock.send(JSON.stringify({id: i, method, params})); });
	await send('Page.enable');
	await send('Emulation.setDeviceMetricsOverride', {width: 1200, height: 630, deviceScaleFactor: 1, mobile: false});
	for (const item of CARDS.filter(card => requested.size ? requested.has(card.file) : !card.kept)) {
		const inline = async file => 'data:image/png;base64,' + (await readFile(join(root, file))).toString('base64');
		const card = item.picture ? {...item, picture: await inline(item.picture)} : item.art ? {...item, art: await inline(item.art)} : item;
		const page = join(dir, card.file + '.html');
		await writeFile(page, cardHtml(card));
		await send('Page.navigate', {url: pathToFileURL(page).href});
		await send('Runtime.enable'); await send('Runtime.evaluate', {expression: 'document.fonts.ready', awaitPromise: true}); await new Promise(r => setTimeout(r, 600));
		const shot = await send('Page.captureScreenshot', {format: 'png', clip: {x: 0, y: 0, width: 1200, height: 630, scale: 1}});
		const out = join(root, card.file);
		await writeFile(out, Buffer.from(shot.data, 'base64'));
		console.log('wrote ' + out + ' (' + Buffer.from(shot.data, 'base64').length + ' bytes)');
	}
	sock.close();
} finally {
	const exited = new Promise(r => proc.once('exit', r));
	proc.kill('SIGTERM');
	await exited;
	await rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
}
}
