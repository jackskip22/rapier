// SPDX-License-Identifier: AGPL-3.0-only
import {registerHooks} from 'node:module';
import {Worker as ThreadWorker, isMainThread, parentPort, workerData} from 'node:worker_threads';
import {appendFileSync, readFileSync, existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, relative, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

if (!isMainThread) {
  const {dist: workerDist, log, url} = workerData;
  hook(workerDist, file => appendFileSync(log, file + '\n'));
  Object.assign(globalThis, {
    addEventListener: (type, callback) => { if (type === 'message') parentPort.on('message', data => callback({data})); },
    removeEventListener() {}, postMessage: (value, transfer) => parentPort.postMessage(value, transfer)});
  await import(url);
}
function hook(root, record) {
  registerHooks({load(url, context, next) {
    if (url.startsWith('file:')) { const file = relative(root, fileURLToPath(url)); if (!file.startsWith('..' + sep) && file !== '..') record(file.split(sep).join('/')); }
    return next(url, context);
  }});
}
const [distArg, flag, stepName, work] = isMainThread ? process.argv.slice(2) : [];
const dist = isMainThread ? resolve(distArg) : null;
const fixtures = fileURLToPath(new URL('../images/jxl/v7/fixtures/', import.meta.url));

const STEPS = {
  capture: ['index', async ({capture}) => {
    for (const picture of pictures()) for (const maxError of [0, 2]) {
      const bytes = await capture(picture, {fidelity: maxError ? {maxError} : 'exact'});
      if (!maxError && picture.kind === 'screen') await save('capture.jxl', bytes);
    }
  }],
  instant: ['index', async ({encode}) => {
    for (const picture of pictures()) { await encode(picture, {fidelity: {quality: 90}, effort: 1}); await encode(picture, {fidelity: 'exact', effort: 1}); }
  }],
  still: ['index', async ({encode}) => {
    for (const picture of pictures()) for (let effort = 2; effort <= 7; effort++) {
      const bytes = await encode(picture, {fidelity: {quality: 90}, effort});
      if (effort === 7 && picture.kind === 'photo') await save('still.jxl', bytes);
      await encode(picture, {fidelity: 'exact', effort});
    }
  }],
  upload: ['index', async queue => {
    queue.configure({helpers: {count: 3, memoryBytes: 1024 * 1024 * 1024}});
    const [photo] = pictures(1200, 900);
    const sizes = [[1200, 900], [1024, 768], [768, 576], [600, 450], [300, 225], [150, 150]];
    await Promise.all(sizes.map(([width, height]) => queue.encode(scaled(photo, width, height), {fidelity: {quality: 82}, effort: 3})));
    await queue.close(); queue.configure();
  }],
  measured: ['index', async ({encode}) => { for (const picture of pictures(64, 48)) for (const effort of [8, 9]) await encode(picture, {fidelity: {quality: 90}, effort}); }],
  recompress: ['index', async ({recompress}) => {
    const jpeg = await readFile(join(fixtures, 'small.jpg'));
    await recompress(new Uint8Array(jpeg), {effort: 1});
    await save('recompressed.jxl', await recompress(new Uint8Array(jpeg)));
  }],
  restore: ['index', async ({restore}) => { await restore(await load('recompressed.jxl')); }],
  animation: ['index', async ({encode}) => {
    const [first, second] = pictures();
    const frames = [{data: first.data, duration: 100}, {data: second.data, duration: 80}];
    await save('animation.jxl', await encode({width: first.width, height: first.height, loops: 0, frames}, {fidelity: {quality: 90}, effort: 7}));
    await encode({width: first.width, height: first.height, loops: 0, frames}, {fidelity: 'exact', effort: 1});
  }],
  decode: ['index', async ({decode}) => { for (const file of ['still.jxl', 'capture.jxl', 'animation.jxl']) await decode(await load(file)); }],
};
const ORDER = ['capture', 'instant', 'still', 'upload', 'measured', 'recompress', 'restore', 'animation', 'decode'];

function scaled({data, width, height}, w, h) {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set(data.subarray(((Math.floor(y * height / h) * width) + Math.floor(x * width / w)) * 4, ((Math.floor(y * height / h) * width) + Math.floor(x * width / w)) * 4 + 4), (y * w + x) * 4);
  return {data: out, width: w, height: h};
}
function pictures(width = 300, height = 200) {
  const photo = new Uint8Array(width * height * 4), screen = new Uint8Array(width * height * 4);
  let seed = 1;
  const noise = () => (seed = (seed * 1103515245 + 12345) >>> 0) >>> 24;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    photo.set([(x * 255 / width + noise() / 16) & 255, (y * 255 / height + noise() / 16) & 255, ((x + y) * 2 + noise() / 8) & 255, 255], i);
    const ink = y % 16 < 10 && x % 8 < 6 && (x >> 3) % 5 !== 4;
    screen.set(ink ? [20, 24, 32, 255] : y < 24 ? [40, 90, 200, 255] : [255, 255, 255, 255], i);
  }
  return [Object.defineProperty({data: photo, width, height}, 'kind', {value: 'photo'}), Object.defineProperty({data: screen, width, height}, 'kind', {value: 'screen'})];
}
const save = (name, bytes) => writeFile(join(work, name), bytes);
const load = async name => new Uint8Array(await readFile(join(work, name)));

if (!isMainThread) {
} else if (flag === '--step') {
  const loaded = new Set(), log = join(work, stepName + '.worker.log');
  hook(dist, file => loaded.add(file));
  const self = fileURLToPath(import.meta.url);
  globalThis.document = {};
  globalThis.Worker = class extends ThreadWorker {
    constructor(url) { super(self, {workerData: {dist, log, url: String(url)}}); }
  };
  const [entry, run] = STEPS[stepName];
  const module = await import(pathToFileURL(join(dist, entry + '.mjs')).href);
  const imported = [...loaded];
  await run(module);
  const lines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const worker = [...new Set([...lines(log), ...lines(process.env.JXL7_FIRST_USE_LOG ?? '')])];
  process.stdout.write(JSON.stringify({entry, imported: imported.sort(), loaded: [...loaded].sort(), worker: worker.sort()}));
  process.exit(0);
} else {
  const scratch = await mkdtemp(join(tmpdir(), 'rapier-jxl-first-use-'));
  const result = {};
  try {
    const preload = pathToFileURL(fileURLToPath(new URL('./jxl7-first-use-hook.mjs', import.meta.url))).href;
    for (const step of ORDER) result[step] = JSON.parse(execFileSync(process.execPath, ['--import', preload, fileURLToPath(import.meta.url), dist, '--step', step, scratch],
      {encoding: 'utf8', maxBuffer: 1 << 24, env: {...process.env, JXL7_FIRST_USE_DIST: dist, JXL7_FIRST_USE_LOG: join(scratch, step + '.threads.log')}}));
  } finally { await rm(scratch, {recursive: true, force: true}); }
  process.stdout.write(JSON.stringify(result, null, flag === '--json' ? 1 : 0) + '\n');
}

