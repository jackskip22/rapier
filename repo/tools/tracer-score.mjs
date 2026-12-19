#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, appendFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {execFileSync, spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {resolve, join} from 'node:path';
import {performance} from 'node:perf_hooks';

const args = process.argv.slice(2), flag = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
const [dir, out] = args.filter((a, i) => !a.startsWith('--') && !(i && args[i - 1].startsWith('--')));
if (!dir || !out) {
  console.error('usage: tracer-score.mjs <picture dir> <out dir> [--modes a,b|--configs file.json] [--only a,b] [--runs 3]');
  process.exit(2);
}

const here = import.meta.dirname;
const trace = await import(pathToFileURL(resolve(here, '../images/svg-trace.mjs')).href);
const {createPaintPNGCodec} = await import(pathToFileURL(resolve(here, '../draw/paint-png.mjs')).href);
const {ssimulacra2, linearFromRGBA} = await import(pathToFileURL(resolve(here, '../images/jxl/ssimulacra2.mjs')).href);
const {chromePath} = await import(pathToFileURL(resolve(here, './witness.mjs')).href);
const SSIM = [process.env.SSIMULACRA2, '/dev/shm/libjxl-tools/tools/ssimulacra2', '/home/user/libjxl-tools/tools/ssimulacra2'].find(path => path && existsSync(path)) || null;

const defaultModes = (trace.TRACE_MODES || ['high', 'medium', 'low']).join(',');
const modes = flag('configs')
  ? JSON.parse(readFileSync(flag('configs'), 'utf8'))
  : Object.fromEntries(flag('modes', defaultModes).split(',').filter(Boolean).map(m => [m, m]));
const only = flag('only') ? new Set(flag('only').split(',')) : null, RUNS = +flag('runs', 3);
const files = readdirSync(dir).filter(f => f.endsWith('.png') && (!only || only.has(f.slice(0, -4)))).sort();
for (const d of ['svg', 'png']) mkdirSync(join(out, d), {recursive: true});
const log = join(out, 'rows.jsonl'), rows = [], codec = createPaintPNGCodec();
const done = new Set(existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => {
  const r = JSON.parse(l);
  rows.push(r);
  return r.pic + '|' + r.mode;
}) : []);

const boxScale = (rgba, w, h, s) => {
  const w2 = Math.max(1, Math.round(w * s)), h2 = Math.max(1, Math.round(h * s)), o = new Uint8Array(w2 * h2 * 4);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const x0 = Math.floor(x * w / w2), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / w2));
    const y0 = Math.floor(y * h / h2), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / h2));
    const acc = [0, 0, 0, 0]; let n = 0;
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * w + xx) * 4; for (let c = 0; c < 4; c++) acc[c] += rgba[i + c]; n++; }
    for (let c = 0; c < 4; c++) o[(y * w2 + x) * 4 + c] = Math.round(acc[c] / n);
  }
  return [o, w2, h2];
};

const decodePngRgba = async bytes => {
  const quick = await codec.decode('data:image/png;base64,' + Buffer.from(bytes).toString('base64')).catch(() => null);
  if (quick) return quick;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = v.getUint32(16), height = v.getUint32(20), colorType = bytes[25];
  const channels = {0: 1, 2: 3, 4: 2, 6: 4}[colorType];
  const idats = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const len = v.getUint32(at), tag = v.getUint32(at + 4);
    if (tag === 0x49444154) idats.push(bytes.subarray(at + 8, at + 8 + len));
    else if (tag === 0x49454e44) break;
    at += len + 12;
  }
  const raw = new Uint8Array(await new Response(new Blob(idats).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = width * channels, recon = new Uint8Array(stride * height);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], s0 = y * (stride + 1) + 1, d0 = y * stride, p0 = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[s0 + x], a = x >= channels ? recon[d0 + x - channels] : 0, b = y > 0 ? recon[p0 + x] : 0, c = y > 0 && x >= channels ? recon[p0 + x - channels] : 0;
      recon[d0 + x] = (val + (f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : paeth(a, b, c))) & 255;
    }
  }
  if (colorType === 6) return {width, height, data: recon};
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const q = i * 4;
    if (colorType === 2) { rgba[q] = recon[i * 3]; rgba[q + 1] = recon[i * 3 + 1]; rgba[q + 2] = recon[i * 3 + 2]; rgba[q + 3] = 255; }
    else { rgba[q] = rgba[q + 1] = rgba[q + 2] = recon[i]; rgba[q + 3] = 255; }
  }
  return {width, height, data: rgba};
};

const run = (rgba, w, h, opts) => {
  const [m, size] = typeof opts === 'string' ? opts.split(':') : [];
  const o = typeof opts !== 'string' ? opts : ['high', 'medium', 'low'].includes(m) ? {colors: 'auto', detail: m} : {colors: 'auto', mode: m, size: size || 'full'};
  if (!(o.scale < 1)) return trace.traceRgbaToSvg(rgba, w, h, o);
  const [r2, w2, h2] = boxScale(rgba, w, h, o.scale), res = trace.traceRgbaToSvg(r2, w2, h2, {...o, scale: 1});
  return {...res, svg: res.svg.replace(/^<svg ([^>]*?)viewBox="0 0 \d+ \d+" width="\d+" height="\d+"/, `<svg $1viewBox="0 0 ${w2} ${h2}" width="${w}" height="${h}"`)};
};

run(new Uint8Array(16 * 16 * 4).fill(255), 16, 16, 'high');

const profile = mkdtempSync(join(tmpdir(), 'rapier-tracer-score-'));
const proc = spawn(chromePath(), [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
  '--hide-scrollbars', '--disable-field-trial-config', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank',
], {stdio: ['ignore', 'pipe', 'pipe']});

let pageWs = null;
try {
  const wsUrl = await new Promise((ok, no) => {
    let err = '';
    const t = setTimeout(() => no(new Error('Chromium DevTools timeout')), 20000);
    proc.stderr.on('data', d => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) { clearTimeout(t); ok(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(t); no(new Error('Chromium exited ' + code)); });
  });
  const httpUrl = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
  const targets = await (await fetch(httpUrl + '/json/list')).json();
  pageWs = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((ok, no) => { pageWs.onopen = ok; pageWs.onerror = no; });
  let seq = 0;
  const pending = new Map();
  pageWs.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); }
  };
  const send = (method, params = {}) => new Promise((ok, no) => {
    const id = ++seq;
    pending.set(id, m => m.error ? no(new Error(m.error.message)) : ok(m.result));
    pageWs.send(JSON.stringify({id, method, params}));
  });
  await send('Page.enable');
  await send('Runtime.enable');
  const {frameTree} = await send('Page.getFrameTree');
  const frameId = frameTree.frame.id;

  for (const file of files) {
    const pic = file.slice(0, -4), src = join(dir, file);
    const {width: w, height: h, data} = await decodePngRgba(readFileSync(src));
    const srcLin = SSIM ? null : linearFromRGBA(data, w * h);
    await send('Emulation.setDeviceMetricsOverride', {width: w, height: h, deviceScaleFactor: 1, mobile: false});
    for (const [mode, opts] of Object.entries(modes)) {
      if (done.has(pic + '|' + mode)) continue;
      const times = [];
      let res;
      for (let r = 0; r < RUNS; r++) {
        const t0 = performance.now();
        res = run(data, w, h, opts);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const svg = res.svg, safeMode = mode.replace(/:/g, '_');
      writeFileSync(join(out, 'svg', `${pic}_${safeMode}.svg`), svg);
      await send('Page.setDocumentContent', {
        frameId,
        html: `<!doctype html><html><body style="margin:0;background:#fff"><div style="width:${w}px;height:${h}px">${svg}</div></body></html>`,
      });
      await send('Runtime.evaluate', {expression: 'new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', awaitPromise: true});
      const png = join(out, 'png', `${pic}_${safeMode}.png`);
      const shot = await send('Page.captureScreenshot', {format: 'png', clip: {x: 0, y: 0, width: w, height: h, scale: 1}});
      const pngBytes = Buffer.from(shot.data, 'base64');
      writeFileSync(png, pngBytes);
      let ssim2;
      if (SSIM) {
        ssim2 = +parseFloat(execFileSync(SSIM, [src, png]).toString()).toFixed(2);
      } else {
        const dec = await decodePngRgba(new Uint8Array(pngBytes));
        ssim2 = +ssimulacra2(srcLin, linearFromRGBA(dec.data, w * h), w, h, {arithmetic: 'libjxl'}).score.toFixed(2);
      }
      const bytes = Buffer.byteLength(svg);
      const row = {
        pic, mode, w, h, bytes, gzip: gzipSync(svg).length,
        shapes: res.stats?.shapes ?? 0,
        kind: res.stats?.kind || res.stats?.mode || mode,
        bpp: +(bytes * 8 / (w * h)).toFixed(4),
        ssim2, ms: Math.round(times[RUNS >> 1]),
      };
      rows.push(row);
      appendFileSync(log, JSON.stringify(row) + '\n');
    }
  }
} finally {
  try { pageWs?.close(); } catch (_) {}
  if (proc.exitCode === null) {
    await new Promise(resolve => {
      proc.once('exit', resolve);
      try { proc.kill('SIGKILL'); } catch (_) { resolve(); }
    });
  }
  try { rmSync(profile, {recursive: true, force: true, maxRetries: 30, retryDelay: 200}); } catch (error) { console.error(`left ${profile}: ${error.code}`); }
}

const pics = [...new Set(rows.map(r => r.pic))], ms = [...new Set(rows.map(r => r.mode))];
console.log(['picture', ...ms.map(m => `${m}: bytes shapes bpp ssim2 ms`)].join('\t'));
for (const p of pics) {
  console.log([p, ...ms.map(m => {
    const r = rows.find(x => x.pic === p && x.mode === m);
    return r ? `${r.bytes} ${r.shapes} ${r.bpp} ${r.ssim2} ${r.ms}` : '-';
  })].join('\t'));
}
