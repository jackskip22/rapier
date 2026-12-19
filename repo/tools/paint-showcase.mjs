#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname, join, extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), flag = (name, fallback) => { const at = args.indexOf('--' + name); return at < 0 ? fallback : args.splice(at, 2)[1]; };
const look = args.includes('--look') && args.splice(args.indexOf('--look'), 1), lossless = args.includes('--lossless') && args.splice(args.indexOf('--lossless'), 1);
const wet = Number(flag('wet', 24)), every = Number(flag('every', 2)), scale = Number(flag('scale', 2)), quality = Number(flag('quality', 90));
const [input, output] = look ? [null, args[0]] : args;
if (!output || !look && !input || ![wet, every, scale, quality].every(Number.isFinite)) {
	console.error('node tools/paint-showcase.mjs <recording.json> <out.jxl> [--wet 24] [--every 2] [--scale 2] [--quality 90|--lossless]\nnode tools/paint-showcase.mjs --look <out.jxl>');
	process.exit(2);
}

async function recording() {
	if (!look) return JSON.parse(await readFile(resolve(input), 'utf8'));
	const strokes = await import(pathToFileURL(join(ROOT, 'tools/water-look-strokes.mjs')).href), data = await import(pathToFileURL(join(ROOT, 'draw/water-data.mjs')).href);
	const chosen = strokes.LOOK_STROKES.filter(stroke => stroke.ui === 50 && ['s', 'hook'].includes(stroke.gesture));
	return {sheet: strokes.LOOK_SHEET, actions: chosen.map(stroke => strokes.lookAction(stroke, data.waterBrushById(stroke.brush), data.waterHandFromUi ?? (ui => ui)))};
}

function serve(dir) {
	const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm'};
	return new Promise(ok => { const server = createServer(async (req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		if (path === '/') { res.writeHead(200, {'Content-Type': 'text/html'}); return res.end('<!doctype html><title>Paint showcase</title>'); }
		try { res.writeHead(200, {'Content-Type': types[extname(path)] || 'application/octet-stream'}); res.end(await readFile(join(dir, path))); }
		catch { res.writeHead(404); res.end(); }
	}); server.listen(0, '127.0.0.1', () => ok(server)); });
}

const PAGE = `async (rec, wet, every, scale) => {
	const W = await import('/draw/water.mjs');
	W.waterSoftwareAdmitted?.(true);
	const sheet = rec.sheet, surface = new W.WaterSurface(sheet.width * scale, sheet.height * scale, {pixelScale: scale, paper: sheet.paper || 'cold-press'});
	await surface.ready;
	const frames = [], b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return btoa(s); };
	const grab = async () => { const px = await surface.gpu.read({paper: true}); frames.push(b64(new Uint8Array(px.buffer, px.byteOffset, px.byteLength))); };
	try {
		await grab();
		for (const action of rec.actions) {
			await surface.applyWater(action, {replayFrames: true});
			await grab();
			for (let tick = 0; tick < wet; tick += every) { await surface.step(every); await grab(); }
		}
		await surface.applyWater({kind: 'dry'});
		await grab();
		return {width: surface.width, height: surface.height, frames};
	} finally { surface.dispose(); }
}`;

const rec = await recording();
process.env.RAPIER_WITNESS_WEBGPU = '1';
const {launch, openPage} = await import(pathToFileURL(join(ROOT, 'tools/witness.mjs')).href);
const server = await serve(ROOT), profile = join(ROOT, 'dist', 'paint-showcase', 'profile-' + process.pid);
await mkdir(profile, {recursive: true});
const browser = await launch(profile);
let result;
try {
	const page = await openPage(browser, 'http://127.0.0.1:' + server.address().port + '/', null);
	if (!await page.eval(`navigator.gpu?.requestAdapter().then(a => !!a)`)) throw new Error('No WebGPU adapter: watercolor cannot render here.');
	result = await page.eval(`(${PAGE})(${JSON.stringify(rec)}, ${wet}, ${every}, ${scale})`);
	if (page.exceptions.length) throw new Error('Page exceptions: ' + page.exceptions.join('; '));
} finally { try { browser.proc.kill(); } catch (_) {} server.close(); }

const {encodeAnimation} = await import(pathToFileURL(join(ROOT, 'images/jxl/animation.mjs')).href);
const tick = 1000 / 60, last = result.frames.length - 1;
const frames = result.frames.map((data, at) => ({data: new Uint8ClampedArray(Buffer.from(data, 'base64')), duration: Math.round(at === 0 ? 500 : at === last ? 2500 : every * tick)}));
const bytes = encodeAnimation({width: result.width, height: result.height, loops: 0, frames}, lossless ? {lossless: true} : {quality});
await writeFile(resolve(output), bytes);
console.log('wrote ' + resolve(output) + ': ' + frames.length + ' frames, ' + result.width + ' x ' + result.height + ', ' + bytes.length + ' bytes');
