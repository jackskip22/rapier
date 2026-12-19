// SPDX-License-Identifier: MIT
import {register} from 'node:module';
import {MessageChannel} from 'node:worker_threads';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

if (process.argv[2] === '--all') {
  const {execFileSync} = await import('node:child_process');
  const offline = [['rapier', 'rapier'], ['max', 'still'], ['upload', 'upload'], ['capture', 'capture'], ['capture-complete', 'capture-complete'],
    ['animation', 'animation'], ['format', 'format'], ['decode', 'decode'], ['decode.node', 'decode'],
    ['jpeg', 'jpeg'], ['jpeg.node', 'jpeg'], ['metadata', 'metadata'], ['serve', 'serve'], ['serve.node', 'serve']];
  for (const [module, set] of offline)
    execFileSync(process.execPath, [new URL(import.meta.url).pathname, resolve(process.argv[3], 'dist', module + '.mjs'), set], {stdio: ['ignore', 2, 2]});
  console.log(JSON.stringify(offline));
  process.exit(0);
}
const [file, set] = process.argv.slice(2);
const {port1, port2} = new MessageChannel();
register(new URL('./jxl-offline-hook.mjs', import.meta.url), {data: {port: port2}, transferList: [port2]});
const armed = () => new Promise(done => { port1.once('message', done); port1.postMessage('arm'); });
const fixture = name => new Uint8Array(readFileSync(new URL('../images/jxl/public/test/fixtures/' + name, import.meta.url)));
const FILES = ['decode', 'jpeg', 'metadata', 'serve'].includes(set) ?
  ['foreign/baseline', 'foreign/exif', 'foreign/eight', 'foreign/restart', 'foreign/progressive', 'foreign/inner-brotli', 'foreign/tiny8x8']
    .map(name => ({name, jxl: fixture(name + '.jxl'), jpeg: fixture(name + '.jpg')})) : [];
const boxed = codestream => { const box = (type, body) => { const out = new Uint8Array(8 + body.length); new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i); out.set(body, 8); return [...out]; };
  return Uint8Array.from([0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10, ...box('ftyp', [106, 120, 108, 32, 0, 0, 0, 0, 106, 120, 108, 32]), ...box('jxlc', codestream)]); };
const CODESTREAM = set === 'metadata' ? new Uint8Array(readFileSync(new URL('../images/jxl/v7/test/fixtures/features/still-noise.jxl', import.meta.url))) : null;
const CONTAINER = CODESTREAM && boxed(CODESTREAM);
const JPEGS = set === 'jpeg' ? ['small.jpg', 'plasma-444.jpg', 'small-progressive.jpg', 'small-restart.jpg', 'small-gray-progressive.jpg', 'jpeg-js-aligned.jpg'].map(fixture) : [];
const oracleURL = new URL('./decode.node.mjs', pathToFileURL(resolve(file)));
const oracle = set === 'capture-complete' && existsSync(oracleURL) ? await import(oracleURL) : null;
const module = await import(pathToFileURL(resolve(file)).href);
await armed();
const fetches = [];
globalThis.fetch = async url => { fetches.push(String(url)); throw Object.assign(new Error('offline check: fetch after import: ' + url), {code: 'OFFLINE_FETCH'}); };

const photo = (w, h, seed = 1, alpha = false) => {
  const d = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; seed = Math.imul(seed, 1103515245) + 12345 >>> 0; const n = (seed >>> 27) - 16;
    d[i] = Math.max(0, Math.min(255, 120 + 90 * Math.sin(x / 23) + n)); d[i + 1] = Math.max(0, Math.min(255, 100 + 70 * Math.cos(y / 17) + n)); d[i + 2] = Math.max(0, Math.min(255, (x * y) % 256 / 2 + 60 + n)); d[i + 3] = alpha ? (x + y) % 255 : 255; }
  return {data: d, width: w, height: h};
};
const screen = (w, h, withPhoto = false) => {
  const d = new Uint8Array(w * h * 4).fill(255), p = photo(w, h, 11).data;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4;
    if (withPhoto && x > w / 2 && y > h / 3 && y < h * 0.8) { d[i] = p[i]; d[i + 1] = p[i + 1]; d[i + 2] = p[i + 2]; continue; }
    if ((y % 14) < 9 && (x * 7 + y) % 11 < 3) d[i] = d[i + 1] = d[i + 2] = 30; if (x < 40) { d[i] = 40; d[i + 1] = 60; d[i + 2] = 120; } }
  return {data: d, width: w, height: h};
};
const copy = p => ({...p, data: p.data.slice()});
let calls = 0;
const hashes = {};
const run = async (label, promise) => { try { const bytes = await promise; if (!(bytes?.length > 0)) throw new Error('no bytes'); calls++;
    if (ArrayBuffer.isView(bytes)) hashes[label] = createHash('sha256').update(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)).digest('hex'); }
  catch (error) { console.error(`FAIL ${label}: ${error.code ?? ''} ${error.message}`); process.exitCode = 1; } };
const imageBytes = result => {
  if (!(result?.bytes instanceof Uint8Array) || !result.bytes.length) throw new Error('image operation returned no ImageResult.bytes');
  return result.bytes;
};
const runImage = (label, promise) => run(label, promise.then(imageBytes));

if (set === 'capture') {
  await run('prepare', module.prepare().then(() => [1]));
  for (const fidelity of ['exact', {maxError: 2}]) for (const p of [screen(300, 200), photo(97, 41), screen(640, 400, true)]) await runImage(`capture ${p.width}x${p.height} ${JSON.stringify(fidelity)}`, module.capture(copy(p), {fidelity}));
  await runImage('capture P3', module.capture({...copy(screen(64, 32)), colorSpace: 'display-p3'}));
} else if (set === 'capture-complete') {
  await run('prepare', module.prepare().then(() => [1]));
  if (oracle) {
    if (typeof module.configureDecoder !== 'function') throw new Error('capture-complete has no configureDecoder');
    module.configureDecoder(oracle.decode);
  }
  for (let effort = 1; effort <= 9; effort++) {
    await runImage(`capture exact e${effort}`, module.capture(copy(screen(96, 64)), {fidelity: 'exact', effort}));
    for (const fidelity of [{quality: 82}, {quality: 80}])
      await runImage(`capture mixed e${effort} ${JSON.stringify(fidelity)}`, module.capture(copy(screen(320, 200, true)), {fidelity, effort}));
  }
  await runImage('capture bounded', module.capture(copy(screen(96, 64)), {fidelity: {maxError: 2}}));
  await runImage('capture P3', module.capture({...copy(photo(97, 41)), colorSpace: 'display-p3'}, {fidelity: {quality: 82}}));
  if (oracle) {
    const width = 320, height = 240, region = {x: 161, y: 81, width: 159, height: 111};
    const exactRects = [{x: 0, y: 0, width, height: region.y},
      {x: 0, y: region.y, width: region.x, height: region.height},
      {x: 0, y: region.y + region.height, width, height: height - region.y - region.height}];
    const scenes = [
      ['photo', photo(width, height), {photoRects: [{x: 0, y: 0, width, height}]}],
      ['mixed', screen(width, height, true), {photoRects: [region], exactRects}],
      ['mixed P3', {...screen(width, height, true), colorSpace: 'display-p3'}, {photoRects: [region], exactRects}],
    ];
    const photographic = new Set();
    const checked = async (picture, options) => {
      const input = copy(picture);
      const result = await module.capture(input, options), bytes = imageBytes(result);
      if (input.data.some((value, i) => value !== picture.data[i])) throw new Error('caller pixels changed');
      const decoded = await oracle.decode(bytes, {format: 'uint8', colorSpace: 'original'});
      if (decoded.width !== picture.width || decoded.height !== picture.height) throw new Error('decoded dimensions differ');
      if (decoded.colorSpace !== (picture.colorSpace || 'srgb')) throw new Error('source colour space changed');
      const channels = decoded.data.length / (picture.width * picture.height);
      if (channels !== 3 && channels !== 4) throw new Error('expected RGB or RGBA decoder samples');
      const rectangles = options.fidelity === 'exact' ? [{x: 0, y: 0, width: picture.width, height: picture.height}] : options.exactRects || [];
      for (const r of rectangles) for (let y = r.y; y < r.y + r.height; y++) for (let x = r.x; x < r.x + r.width; x++) {
        const pixel = y * picture.width + x;
        for (let c = 0; c < 4; c++) if ((c === 3 && channels === 3 ? 255 : decoded.data[pixel * channels + c]) !== picture.data[pixel * 4 + c])
          throw new Error(`exact sample changed at ${x},${y}, channel ${c}`);
      }
      for (let pixel = 0; pixel < picture.width * picture.height; pixel++) {
        if ((channels === 4 ? decoded.data[pixel * channels + 3] : 255) !== picture.data[pixel * 4 + 3]) throw new Error('alpha changed');
        if (result.kept !== 'pixels' && [0, 1, 2].some(c => decoded.data[pixel * channels + c] !== picture.data[pixel * 4 + c])) photographic.add(options.effort);
      }
      return bytes;
    };
    for (const [name, picture, hints] of scenes) for (let effort = 1; effort <= 9; effort++) for (const quality of [92, 80])
      await run(`capture-complete ${name} e${effort} quality ${quality}`, checked(picture, {...hints, effort, fidelity: {quality}}));
    await run('capture-complete exact P3', checked(scenes[2][1], {effort: 9, fidelity: 'exact'}));
    await run('capture-complete lossy efforts 1-9', Promise.resolve().then(() => {
      if (photographic.size !== 9) throw new Error('actual decoded lossy photo samples not exercised at every effort');
      return [1];
    }));
    await run('capture-complete WebAssembly only', module.supported('webgpu').then(available => {
      if (available) throw new Error("supported('webgpu') is true in a module with no GPU code");
      return [1];
    }));
  }
} else if (set === 'rapier') {
  const pictures = {photo: photo(320, 240), alpha: photo(200, 200, 3, true), screen: screen(400, 300), mixed: screen(640, 400, true), p3: {...photo(256, 256, 9), colorSpace: 'display-p3'}};
  for (const [name, p] of Object.entries(pictures)) {
    for (const effort of [2, 3, 4, 5, 6, 7, 8, 9])
      await runImage(`encode ${name} e${effort} "exact"`, module.encode(copy(p), {fidelity: 'exact', effort}));
    for (const effort of [6, 7, 8, 9]) for (const fidelity of [{quality: 50}, {quality: 90}])
      await runImage(`encode ${name} e${effort} ${JSON.stringify(fidelity)}`, module.encode(copy(p), {fidelity, effort}));
  }
  await runImage('encode 16-bit exact', module.encode({data: new Uint16Array(64 * 48 * 4).fill(30000), width: 64, height: 48, bitDepth: 16}, {fidelity: 'exact', effort: 6}));
  await runImage('encode HDR lossy', module.encode({data: new Float32Array(64 * 48 * 4).fill(0.5), width: 64, height: 48, sampleFormat: 'float32', bitDepth: 32, colorSpace: 'rec2020', transferFunction: 'pq'}, {fidelity: {quality: 90}, effort: 6}));
} else if (set === 'still') {
  const pictures = {photo: photo(320, 240), alpha: photo(200, 200, 3, true), screen: screen(400, 300), mixed: screen(640, 400, true), p3: {...photo(256, 256, 9), colorSpace: 'display-p3'}};
  for (const [name, p] of Object.entries(pictures)) for (let effort = 1; effort <= 9; effort++) for (const fidelity of [{quality: 50}, {quality: 90}, 'exact'])
    await runImage(`encode ${name} e${effort} ${JSON.stringify(fidelity)}`, module.encode(copy(p), {fidelity, effort}));
  await runImage('encode measured', module.encode(copy(photo(256, 192)), {fidelity: {ssimulacra2: 80}, effort: 3}));
  await runImage('encode 16-bit', module.encode({data: new Uint16Array(64 * 48 * 4).fill(30000), width: 64, height: 48, bitDepth: 16}, {fidelity: {quality: 90}, effort: 3}));
  if (module.capture) await runImage('capture', module.capture(copy(screen(300, 200))));
  if (module.inspect) {
    const file = imageBytes(await module.encode(copy(photo(64, 48)), {fidelity: {quality: 80}, effort: 3}));
    await run('inspect', module.inspect(file).then(info => [info.width]));
    await run('inspect details', module.inspect(file, {details: ['metadata', 'layout']}).then(() => [1]));
    await run('edit', module.edit(file, {xmp: new TextEncoder().encode('<x/>')}));
  }
} else if (set === 'upload') {
  const pictures = {photo: photo(320, 240), alpha: photo(200, 200, 3, true), screen: screen(400, 300), mixed: screen(640, 400, true), p3: {...photo(256, 256, 9), colorSpace: 'display-p3'}};
  for (const [name, p] of Object.entries(pictures)) for (const effort of [1, 2, 3, undefined]) for (const fidelity of [{quality: 50}, {quality: 82}, 'exact'])
    await runImage(`encode ${name} e${effort ?? 'default'} ${JSON.stringify(fidelity)}`, module.encode(copy(p), {fidelity, effort}));
  await runImage('encode 16-bit', module.encode({data: new Uint16Array(64 * 48 * 4).fill(30000), width: 64, height: 48, bitDepth: 16}, {fidelity: {quality: 90}, effort: 3}));
  await runImage('capture', module.capture(copy(screen(300, 200))));
} else if (set === 'decode') {
  await run('prepare', module.prepare().then(() => [1]));
  for (const {name, jxl} of FILES) await run(`decode ${name}`, module.decode(jxl.slice()).then(image => image.data));
  await run('decode small-libjxl', module.decode(fixture('small-libjxl.jxl')).then(image => image.data));
} else if (set === 'jpeg') {
  await run('prepare', module.prepare().then(() => [1]));
  for (const [index, jpeg] of JPEGS.entries()) for (const effort of [1, 3, 7, 9]) {
    let made;
    await run(`recompress ${index} e${effort}`, module.recompress(jpeg, {effort}).then(result => made = imageBytes(result)));
    if (made) await run(`restore ${index} e${effort}`, module.restore(made).then(result => {
      const back = imageBytes(result);
      if (back.length !== jpeg.length || back.some((value, at) => value !== jpeg[at])) throw new Error('restored bytes differ');
      return back;
    }));
  }
  for (const {name, jxl, jpeg} of FILES) await run(`restore ${name}`, module.restore(jxl).then(result => {
    const back = imageBytes(result);
    if (back.length !== jpeg.length || back.some((value, at) => value !== jpeg[at])) throw new Error('restored bytes differ');
    return back;
  }));
} else if (set === 'metadata') {
  for (const {name, jxl} of FILES) {
    await run(`header ${name}`, Promise.resolve().then(() => module.header(jxl)).then(info => [info.width]));
    await run(`header ${name} prefix`, Promise.resolve().then(() => module.header(jxl.subarray(0, name === "foreign/inner-brotli" ? jxl.length - 1 : 64))).then(info => [info.width]));
    await run(`inspect ${name}`, module.inspect(jxl, {details: ['layout']}).then(info => [info.width]));
  }
  await run('inspect metadata', module.inspect(FILES[0].jxl, {details: ['metadata']}).then(info => [info.width]));
  const exif = Uint8Array.of(77, 77, 0, 42, 0, 0, 0, 8, 0, 0);
  let edited;
  await run('edit', module.edit(CONTAINER, {exif}).then(bytes => edited = bytes));
  await run('edit read back', module.inspect(edited, {details: ['metadata']}).then(info => { if (!info.metadata?.exif) throw new Error('no exif'); return [1]; }));
  const chunks = [CODESTREAM.subarray(0, 30), CODESTREAM.subarray(30)];
  await run('stream', (async () => { const out = []; for await (const chunk of module.stream(chunks, {chunkSize: 64})) out.push(...chunk); return out; })());
} else if (set === 'serve') {
  for (const {name, jxl, jpeg} of FILES) for (const [accept, expected] of [['image/jxl', jxl], ['image/jpeg', jpeg]]) {
    await run(`serve ${name} ${accept}`, (async () => {
      const response = await module.serve(jxl, new Request('https://example.invalid/picture', {headers: {Accept: accept}}));
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.status !== 200 || response.headers.get('content-type') !== accept) throw new Error('wrong representation');
      if (bytes.length !== expected.length || bytes.some((value, at) => value !== expected[at])) throw new Error('served bytes differ');
      return bytes;
    })());
  }
} else if (set === 'animation') {
  const animation = () => ({width: 96, height: 64, loops: 0, frames: [1, 2, 3].map(seed => ({data: photo(96, 64, seed).data, duration: 100}))});
  for (const effort of [1, 3, 7, 9]) for (const fidelity of ['exact', {quality: 82}]) await runImage(`animation e${effort} ${JSON.stringify(fidelity)}`, module.encode(animation(), {fidelity, effort}));
  await runImage('encode still', module.encode(copy(photo(160, 120)), {fidelity: {quality: 90}, effort: 7}));
  if ('capture' in module) throw new Error(set + ' exports capture; rapier-jxl/capture and capture-complete own it');
} else if (set === 'format') {
  const picture = () => copy(photo(96, 64));
  for (const kind of ['palette', 'photo', 'hybrid', 'profile', 'graphics']) for (const options of [undefined, {fidelity: 'exact'}])
    await runImage(`format ${kind} ${JSON.stringify(options)}`, module.format({kind, ...picture()}, options));
  await runImage('format channels', module.format({kind: 'channels', image: {width: 6, height: 1, color: [Uint8Array.of(0, 40, 80, 120, 160, 200)]}}, {bitDepth: 8}));
  const spline = {controlPoints: [[1, 1], [40, 30]], colorDct: [new Int32Array(32), new Int32Array(32), new Int32Array(32)], sigmaDct: Int32Array.from({length: 32}, (_, i) => i ? 0 : 3)};
  await runImage('format splines', module.format({kind: 'splines', ...picture()}, {splines: [spline]}));
  await runImage('encode still', module.encode(copy(photo(160, 120)), {fidelity: {quality: 90}, effort: 7}));
  if ('capture' in module) throw new Error(set + ' exports capture; rapier-jxl/capture and capture-complete own it');
} else throw new Error('Unknown capability set: ' + set);
const {attempts} = await new Promise(done => { port1.once('message', done); port1.postMessage('count'); });
if (process.env.JXL_OFFLINE_HASHES) writeFileSync(process.env.JXL_OFFLINE_HASHES, JSON.stringify(hashes, null, 1) + '\n');
if (attempts.length || fetches.length) { console.error(`FAIL loads attempted after import: ${[...attempts, ...fetches].join(', ')}`); process.exitCode = 1; }
console.log(process.exitCode ? `${file}: FAILED: see above (${calls} calls succeeded)` : `${file}: ${calls} calls after import, nothing loaded or attempted`);

