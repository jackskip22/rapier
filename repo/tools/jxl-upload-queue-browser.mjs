#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {readFile, readdir} from 'node:fs/promises';
import {join, extname, resolve} from 'node:path';
import {createRequire} from 'node:module';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, a, i, all) => a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') ? true : all[i + 1] ?? true]] : pairs, []));
const pkg = resolve(args.package), sizes = resolve(args.sizes), isolate = !args.open;
const list = arg => String(arg).split(',').map(Number);
const names = (await readdir(sizes)).filter(f => /^sub-.*\.ppm$/.test(f));
const worker = `import {createEncoder} from './pkg/dist/index.mjs';
async function ppm(name) {
  const b = new Uint8Array(await (await fetch('./sizes/' + name)).arrayBuffer()); let at = 0;
  const f = () => { for (;;) { while (b[at] <= 32) at++; if (b[at] !== 35) break; while (b[at] !== 10) at++; } let s = ''; while (b[at] > 32) s += String.fromCharCode(b[at++]); return s; };
  f(); const width = +f(), height = +f(); f(); at++;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, k = at; i < width * height; i++, k += 3) { data[i * 4] = b[k]; data[i * 4 + 1] = b[k + 1]; data[i * 4 + 2] = b[k + 2]; data[i * 4 + 3] = 255; }
  return {data, width, height};
}
onmessage = async ({data: {names, helpers, effort, quality, rounds, settle, acceleration}}) => {
  const pictures = await Promise.all(names.map(ppm));
  const encoder = createEncoder({worker: false, ...(helpers ? {helpers: {count: helpers, memoryBytes: 2 ** 32}} : {})});
  await new Promise(resolve => setTimeout(resolve, settle));
  const walls = []; let bytes = 0;
  for (let r = 0; r < rounds; r++) {
    const t = performance.now();
    const out = await Promise.all(pictures.map(p => encoder.encode({...p, data: p.data.slice()}, {quality, effort, ...(acceleration && {acceleration})})));
    walls.push(Math.round(performance.now() - t)); bytes = out.reduce((sum, o) => sum + o.length, 0);
  }
  encoder.close();
  postMessage({helpers, effort, quality, settle, acceleration, walls, bytes, isolated: crossOriginIsolated, cores: navigator.hardwareConcurrency});
};`;
const pages = {
  '/page.html': '<!doctype html><meta charset=utf-8><script type=module src=page.mjs></script>',
  '/page.mjs': `window.run = setting => new Promise((resolve, reject) => {
  const w = new Worker('./work.mjs', {type: 'module'});
  w.onmessage = e => { w.terminate(); resolve(e.data); }; w.onerror = e => reject(e.message); w.postMessage(setting); });`,
  '/work.mjs': worker,
};
const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.html': 'text/html'};
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  let body = pages[path];
  if (body === undefined) {
    const [, top, rest] = path.match(/^\/(pkg|sizes)\/(.*)$/) || [];
    try { body = top && !rest.split('/').includes('..') ? await readFile(join(top === 'pkg' ? pkg : sizes, rest)) : undefined; } catch {}
  }
  if (body === undefined) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream',
    ...(isolate ? {'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp'} : {})});
  response.end(body);
}).listen(0, '127.0.0.1');
const {chromium} = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.on('pageerror', error => console.error('page error:', String(error)));
  await page.goto(`http://127.0.0.1:${server.address().port}/page.html`);
  await page.waitForFunction(() => typeof window.run === 'function');
  for (const effort of list(args.efforts ?? '3,7')) for (const helpers of list(args.helpers ?? '0,3'))
    console.log(JSON.stringify({...await page.evaluate(setting => window.run(setting), {names, helpers, effort, quality: Number(args.quality ?? 82), rounds: Number(args.rounds ?? 4),
      settle: Number(args.settle ?? 0), acceleration: args.acceleration}), chromium: browser.version()}));
} finally { await browser.close(); server.close(); }
