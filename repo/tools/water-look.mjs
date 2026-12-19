// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, dirname, join, extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {deflateSync, inflateSync, crc32} from 'node:zlib';
import {LOOK_SHEET, LOOK_ALL_STROKES as LOOK_STROKES, lookAction} from './water-look-strokes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ACCEPTED = join(ROOT, 'tools', 'water-look', 'accepted');
export const LOOK_TOLERANCE = Object.freeze({channel: 6, share: .005, mean: .6});
const WET_FRAMES = 30;

function chunk(type, data) { const head = Buffer.alloc(8); head.writeUInt32BE(data.length); head.write(type, 4, 'latin1'); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data]))); return Buffer.concat([head, data, crc]); }
export function encodePng({width, height, data}) {
	const raw = Buffer.alloc((width * 4 + 1) * height);
	for (let y = 0; y < height; y++) { raw[y * (width * 4 + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1); }
	const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
}
export function decodePng(bytes) {
	let at = 8, width = 0, height = 0, kind = 0; const idat = [];
	while (at < bytes.length) { const n = bytes.readUInt32BE(at), type = bytes.toString('latin1', at + 4, at + 8), body = bytes.subarray(at + 8, at + 8 + n); at += 12 + n;
		if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); kind = body[9]; if (body[8] !== 8 || ![2, 6].includes(kind) || body[12]) throw new Error('Only 8-bit RGB(A) PNG'); }
		else if (type === 'IDAT') idat.push(body); else if (type === 'IEND') break; }
	const channels = kind === 6 ? 4 : 3, stride = width * channels, raw = inflateSync(Buffer.concat(idat)), px = Buffer.alloc(stride * height), data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) { const filter = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
		for (let x = 0; x < stride; x++) { const a = x >= channels ? px[y * stride + x - channels] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= channels && y ? px[(y - 1) * stride + x - channels] : 0;
			const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			px[y * stride + x] = (row[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]) & 255; } }
	for (let i = 0; i < width * height; i++) { for (let k = 0; k < 3; k++) data[i * 4 + k] = px[i * channels + k]; data[i * 4 + 3] = channels === 4 ? px[i * channels + 3] : 255; }
	return {width, height, data};
}

export function lookDifference(a, b) {
	if (a.width !== b.width || a.height !== b.height) return {moved: 1, mean: 255, size: [a.width, a.height, b.width, b.height]};
	let moved = 0, sum = 0; const n = a.width * a.height;
	for (let i = 0; i < n; i++) { let worst = 0; for (let k = 0; k < 3; k++) { const d = Math.abs(a.data[i * 4 + k] - b.data[i * 4 + k]); sum += d; if (d > worst) worst = d; } if (worst > LOOK_TOLERANCE.channel) moved++; }
	return {moved: moved / n, mean: sum / (3 * n)};
}
export const lookPasses = d => d.moved <= LOOK_TOLERANCE.share && d.mean <= LOOK_TOLERANCE.mean;

function serve(dir) {
	const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm', '.html': 'text/html'};
	return new Promise(ok => { const server = createServer(async (req, res) => {
		const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
		if (path === '/') { res.writeHead(200, {'Content-Type': 'text/html'}); return res.end('<!doctype html><title>Water look</title>'); }
		try { const body = await readFile(join(dir, path)); res.writeHead(200, {'Content-Type': types[extname(path)] || 'application/octet-stream'}); res.end(body); }
		catch { res.writeHead(404); res.end(); }
	}); server.listen(0, '127.0.0.1', () => ok(server)); });
}

const PAGE = `async (action, sheet, wetFrames) => {
	const W = await import('/draw/water.mjs');
	W.waterSoftwareAdmitted?.(true);
	const surface = new W.WaterSurface(sheet.width * sheet.pixelScale, sheet.height * sheet.pixelScale, {pixelScale: sheet.pixelScale, paper: sheet.paper, ...(sheet.maxBytes ? {maxBytes: sheet.maxBytes} : {})});
	await surface.ready;
	const started = performance.now();
	try {
		await surface.applyWater(action, {replayFrames: true});
		await surface.step(wetFrames);
		const wet = await surface.gpu.read({paper: true});
		const tick = surface.tick; await surface.applyWater({kind: 'dry'}); const frames = surface.tick - tick;
		const dry = await surface.gpu.read({paper: true});
		const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768)); return btoa(s); };
		return {width: surface.width, height: surface.height, wet: b64(new Uint8Array(wet.buffer, wet.byteOffset, wet.byteLength)), dry: b64(new Uint8Array(dry.buffer, dry.byteOffset, dry.byteLength)), dryFrames: frames, stillWet: surface.wet, ms: Math.round(performance.now() - started), bounds: surface.bounds()};
	} finally { surface.dispose(); }
}`;

export async function renderLook({tree = ROOT, only = null, material = false, log = () => {}} = {}) {
	process.env.RAPIER_WITNESS_WEBGPU = '1';
	const {launch, openPage} = await import('./witness.mjs');
	const data = await import(pathToFileURL(join(tree, 'draw', 'water-data.mjs')).href);
	const sizeFromUi = material ? (ui => ui) : data.waterHandFromUi ?? (ui => ui);
	const server = await serve(tree), origin = 'http://127.0.0.1:' + server.address().port + '/';
	const browser = await launch(join(ROOT, 'dist', 'water-look', 'profile-' + process.pid));
	const results = [];
	try {
		const page = await openPage(browser, origin, null);
		const adapter = await page.eval(`navigator.gpu?.requestAdapter().then(a => a ? (a.info?.description || a.info?.vendor || 'adapter') : null)`);
		if (!adapter) throw new Error('No WebGPU adapter: Water cannot render here.');
		for (const stroke of LOOK_STROKES) {
			if (only && !only.includes(stroke.id)) continue;
			const action = lookAction(stroke, data.waterBrushById(stroke.brush), sizeFromUi);
			const r = await page.eval(`(${PAGE})(${JSON.stringify(action)}, ${JSON.stringify(stroke.sheet ?? LOOK_SHEET)}, ${WET_FRAMES})`);
			const picture = key => ({width: r.width, height: r.height, data: new Uint8Array(Buffer.from(r[key], 'base64'))});
			results.push({stroke, size: action.controls.size, wet: picture('wet'), dry: picture('dry'), dryFrames: r.dryFrames, stillWet: r.stillWet, ms: r.ms, bounds: r.bounds});
			log(stroke.id + ' size ' + action.controls.size + ' ' + r.ms + ' ms, dried in ' + r.dryFrames + ' frames' + (r.stillWet ? ' (still wet)' : ''));
		}
		if (page.exceptions.length) throw new Error('Page exceptions: ' + page.exceptions.join('; '));
		return {adapter, browser: browser.browser, results};
	} finally { try { browser.proc.kill(); } catch (_) {} server.close(); }
}

export async function writeLook(results, out) {
	await mkdir(out, {recursive: true});
	for (const r of results) { await writeFile(join(out, r.stroke.id + '.png'), encodePng(r.dry)); await writeFile(join(out, r.stroke.id + '.wet.png'), encodePng(r.wet)); }
	await writeFile(join(out, 'look.json'), JSON.stringify(results.map(r => ({id: r.stroke.id, size: r.size, ms: r.ms, dryFrames: r.dryFrames, stillWet: r.stillWet, bounds: r.bounds})), null, 1) + '\n');
}

const CROP_MARGIN = 24;
export async function acceptLook(out, accepted = ACCEPTED) {
	await mkdir(accepted, {recursive: true});
	const crops = {}, facts = JSON.parse(await readFile(join(out, 'look.json'), 'utf8'));
	for (const stroke of LOOK_STROKES) {
		const fact = facts.find(f => f.id === stroke.id); if (!fact) continue;
		const p = decodePng(await readFile(join(out, stroke.id + '.png'))), b = fact.bounds;
		const r = [Math.max(0, b.x0 - CROP_MARGIN), Math.max(0, b.y0 - CROP_MARGIN), Math.min(p.width, b.x1 + 1 + CROP_MARGIN), Math.min(p.height, b.y1 + 1 + CROP_MARGIN)];
		crops[stroke.id] = r; await writeFile(join(accepted, stroke.id + '.png'), encodePng(crop(p, r)));
	}
	await writeFile(join(accepted, 'crops.json'), JSON.stringify({sheet: LOOK_SHEET, crops}, null, 1) + '\n');
	return Object.keys(crops).length;
}
function crop(p, [x0, y0, x1, y1]) {
	const width = x1 - x0, height = y1 - y0, data = new Uint8Array(width * height * 4);
	for (let y = 0; y < height; y++) data.set(p.data.subarray(((y0 + y) * p.width + x0) * 4, ((y0 + y) * p.width + x1) * 4), y * width * 4);
	return {width, height, data};
}
async function cropsOf(dir) { const f = join(dir, 'crops.json'); return existsSync(f) ? JSON.parse(await readFile(f, 'utf8')).crops : null; }
async function picture(dir, id, suffix) {
	const path = join(dir, id + suffix + '.png'); if (!existsSync(path)) return null;
	const p = decodePng(await readFile(path)), r = (await cropsOf(dir))?.[id];
	if (!r || suffix) return r ? null : p;
	const sheet = LOOK_STROKES.find(s => s.id === id)?.sheet ?? LOOK_SHEET, W = sheet.width * sheet.pixelScale, H = sheet.height * sheet.pixelScale, data = new Uint8Array(W * H * 4).fill(255);
	for (let y = 0; y < p.height; y++) data.set(p.data.subarray(y * p.width * 4, (y + 1) * p.width * 4), ((r[1] + y) * W + r[0]) * 4);
	return {width: W, height: H, data};
}

export async function compareLook(out, accepted = ACCEPTED) {
	const rows = [], crops = await cropsOf(accepted) ?? {};
	for (const stroke of LOOK_STROKES) {
		const name = stroke.id + '.png', a = join(accepted, name), b = join(out, name);
		if (!existsSync(b)) continue;
		if (!existsSync(a) || !crops[stroke.id]) { rows.push({name, missing: true, pass: false}); continue; }
		const d = lookDifference(decodePng(await readFile(a)), crop(decodePng(await readFile(b)), crops[stroke.id]));
		rows.push({name, ...d, pass: lookPasses(d)});
	}
	return rows;
}

const FONT = {'0':'0x1f,0x11,0x11,0x11,0x1f','1':'0x04,0x0c,0x04,0x04,0x0e','2':'0x1f,0x01,0x1f,0x10,0x1f','3':'0x1f,0x01,0x0f,0x01,0x1f','4':'0x11,0x11,0x1f,0x01,0x01','5':'0x1f,0x10,0x1f,0x01,0x1f','6':'0x1f,0x10,0x1f,0x11,0x1f','7':'0x1f,0x01,0x02,0x04,0x04','8':'0x1f,0x11,0x1f,0x11,0x1f','9':'0x1f,0x11,0x1f,0x01,0x1f','.':'0x00,0x00,0x00,0x00,0x04','-':'0x00,0x00,0x1f,0x00,0x00',' ':'0,0,0,0,0'};
for (const [i, c] of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').entries()) FONT[c] = ['0x0e,0x11,0x1f,0x11,0x11','0x1e,0x11,0x1e,0x11,0x1e','0x0f,0x10,0x10,0x10,0x0f','0x1e,0x11,0x11,0x11,0x1e','0x1f,0x10,0x1e,0x10,0x1f','0x1f,0x10,0x1e,0x10,0x10','0x0f,0x10,0x13,0x11,0x0f','0x11,0x11,0x1f,0x11,0x11','0x0e,0x04,0x04,0x04,0x0e','0x01,0x01,0x01,0x11,0x0e','0x11,0x12,0x1c,0x12,0x11','0x10,0x10,0x10,0x10,0x1f','0x11,0x1b,0x15,0x11,0x11','0x11,0x19,0x15,0x13,0x11','0x0e,0x11,0x11,0x11,0x0e','0x1e,0x11,0x1e,0x10,0x10','0x0e,0x11,0x15,0x12,0x0d','0x1e,0x11,0x1e,0x12,0x11','0x0f,0x10,0x0e,0x01,0x1e','0x1f,0x04,0x04,0x04,0x04','0x11,0x11,0x11,0x11,0x0e','0x11,0x11,0x11,0x0a,0x04','0x11,0x11,0x15,0x1b,0x11','0x11,0x0a,0x04,0x0a,0x11','0x11,0x0a,0x04,0x04,0x04','0x1f,0x02,0x04,0x08,0x1f'][i];
function text(img, x, y, s, scale = 3) {
	for (const ch of s.toUpperCase()) { const rows = (FONT[ch] || FONT[' ']).split(',').map(Number);
		for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) if (rows[r] >> (4 - c) & 1) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) { const px = x + c * scale + dx, py = y + r * scale + dy; if (px < img.width && py < img.height) img.data.fill(0, (py * img.width + px) * 4, (py * img.width + px) * 4 + 3); }
		x += 6 * scale; }
}
export async function contactSheet(columns, file, {suffix = '', crop = [0, 0, 1, 1], half = true} = {}) {
	const cells = [];
	for (const stroke of LOOK_STROKES) {
		const row = [];
		for (const {dir} of columns) row.push(await picture(dir, stroke.id, suffix));
		cells.push({stroke, row});
	}
	const sample = cells.flatMap(c => c.row).find(Boolean); if (!sample) throw new Error('No pictures to compose.');
	const step = half ? 2 : 1, cw = Math.floor(sample.width * (crop[2] - crop[0]) / step), ch = Math.floor(sample.height * (crop[3] - crop[1]) / step), gap = 8, head = 40, side = 230;
	const img = {width: side + columns.length * (cw + gap), height: head + cells.length * (ch + gap), data: null}; img.data = new Uint8Array(img.width * img.height * 4).fill(255);
	columns.forEach((c, i) => text(img, side + i * (cw + gap) + 4, 12, c.label));
	cells.forEach(({stroke, row}, j) => {
		const y0 = head + j * (ch + gap); text(img, 6, y0 + ch / 2 - 7, stroke.id, 2);
		row.forEach((p, i) => { if (!p) return; const x0 = side + i * (cw + gap), sx = Math.floor(p.width * crop[0]), sy = Math.floor(p.height * crop[1]);
			const ps = Math.max(step, Math.ceil(p.width * (crop[2] - crop[0]) / cw), Math.ceil(p.height * (crop[3] - crop[1]) / ch));
			for (let y = 0; y < ch && sy + y * ps < p.height; y++) for (let x = 0; x < cw && sx + x * ps < p.width; x++) { const s = ((sy + y * ps) * p.width + sx + x * ps) * 4, d = ((y0 + y) * img.width + x0 + x) * 4; img.data.set(p.data.subarray(s, s + 4), d); } });
	});
	await mkdir(dirname(file), {recursive: true}); await writeFile(file, encodePng(img));
	return file;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
	if (args[0] === '--sheet') {
		const columns = args.slice(2).filter(a => a.includes('=')).map(a => ({label: a.slice(0, a.indexOf('=')), dir: resolve(a.slice(a.indexOf('=') + 1))}));
		const full = args.includes('--full');
		console.log(await contactSheet(columns, resolve(args[1]), {suffix: args.includes('--wet') ? '.wet' : '', half: !full}));
	} else if (flag('--accept-from')) {
		console.log('Accepted ' + await acceptLook(resolve(flag('--accept-from'))) + ' strokes into ' + ACCEPTED);
	} else {
		const tree = resolve(flag('--tree') ?? ROOT), label = flag('--label') ?? 'candidate', out = resolve(flag('--out') ?? join(ROOT, 'dist', 'water-look', label));
		const only = flag('--only')?.split(',') ?? null;
		const {adapter, browser, results} = await renderLook({tree, only, material: args.includes('--material'), log: line => console.error(line)});
		await writeLook(results, out);
		if (args.includes('--accept')) console.error('Accepted ' + await acceptLook(out) + ' strokes.');
		const sheet = await contactSheet([...(existsSync(ACCEPTED) && !args.includes('--accept') ? [{label: 'accepted', dir: ACCEPTED}] : []), {label, dir: out}], join(out, 'sheet.png'));
		const rows = args.includes('--no-compare') || args.includes('--accept') ? [] : await compareLook(out);
		const failed = rows.filter(r => !r.pass);
		console.log(JSON.stringify({adapter, browser, out, sheet, strokes: results.length, failed: failed.map(r => ({name: r.name, moved: r.moved, mean: r.mean, missing: r.missing}))}, null, 1));
		if (failed.length) process.exitCode = 1;
	}
}
