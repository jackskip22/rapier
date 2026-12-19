import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const example = resolve(here, '../images/jxl/v7/examples/ios');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const report = {status: 'FAIL', cases: []};
let scratch, server, browser;
try {
  assert(process.env.JXL_PACKAGE, 'JXL_PACKAGE must name a built package.');
  scratch = await mkdtemp(join(tmpdir(), 'jxl-ios-'));
  await cp(example, join(scratch, 'ios'), {recursive: true, filter: path => !path.includes('/Web/jpegxl')});
  const copy = join(scratch, 'ios');
  const {prepareAssets} = await import(pathToFileURL(join(copy, 'prepare-assets.mjs')).href);
  const {web, report: assets} = await prepareAssets({example: copy, packageDir: resolve(process.env.JXL_PACKAGE)});
  report.assets = {totalBytes: assets.totalBytes, totalDeflateBytes: assets.totalDeflateBytes, totalBrotliBytes: assets.totalBrotliBytes, files: assets.files.map(f => [f.path, f.bytes])};
  for (const extra of ['upload.mjs', 'animation.browser.mjs'])
    await assert.rejects(readFile(join(web, 'jpegxl', extra)), {code: 'ENOENT'}, `iOS example should not copy ${extra}`);
  const headers = JSON.parse(await readFile(join(web, 'headers.json'), 'utf8'));
  const inputs = new Map(), outputs = new Map(), outside = [], served = {};
  const types = {'.html': 'text/html', '.mjs': 'text/javascript'};
  server = createServer(async (request, response) => {
    const parts = new URL(request.url, 'http://x').pathname.split('/').filter(Boolean);
    served[parts.join('/')] = (served[parts.join('/')] ?? 0) + 1;
    const send = (status, type, body = '') => { response.writeHead(status, {...headers, 'Content-Type': type}); response.end(body); };
    if (parts[0] === 'in' && inputs.has(parts[1])) return send(200, 'application/octet-stream', inputs.get(parts[1]));
    if (parts[0] === 'out' && request.method === 'POST') {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      outputs.set(`${parts[1]}/${parts[2]}`, Buffer.concat(chunks)); return send(204, 'text/plain');
    }
    const name = parts.join('/') || 'encoder.html';
    if (name === 'headers.json' || name.includes('..')) return send(404, 'text/plain');
    try { send(200, types[extname(name)] || 'text/plain', await readFile(join(web, name))); } catch { send(404, 'text/plain'); }
  }).listen(0, '127.0.0.1');
  await new Promise(yes => server.once('listening', yes));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const pw = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const engine = process.env.PLAYWRIGHT_BROWSER === 'chromium' ? 'chromium' : 'webkit';
  browser = engine === 'chromium'
    ? await pw.chromium.launch({headless: true, ...(process.env.CHROME && {executablePath: process.env.CHROME}), args: ['--no-sandbox', '--disable-dev-shm-usage']})
    : await pw.webkit.launch();
  report.browser = `${engine} ${browser.version()}`;
  const context = await browser.newContext();
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    outside.push(route.request().url()); return route.abort();
  });
  const page = await context.newPage();
  const pageErrors = []; page.on('pageerror', error => pageErrors.push(error.message));
  const waiting = new Map(), started = new Map(), progress = []; let ready;
  const readyPromise = new Promise(yes => { ready = yes; });
  await page.exposeFunction('__tell', text => {
    const message = JSON.parse(text);
    if (message.type === 'ready') return ready();
    if (message.type === 'started') return started.get(message.id)?.();
    if (message.type === 'progress') return progress.push(message.fraction);
    const key = message.id ?? 'global';
    waiting.get(key)?.(message);
  });
  await page.addInitScript(() => { window.webkit = {messageHandlers: {rapier: {postMessage: text => {
    const {type, id} = JSON.parse(text);
    if (type === 'progress' && id === window.cancelOnProgress) { window.cancelOnProgress = null; rapier.cancel(id); }
    window.__tell(text);
  }}}}; });
  await page.addInitScript(() => Object.defineProperty(Document.prototype, 'visibilityState', {get: () => 'hidden'}));
  await page.goto(`${origin}/`);
  await readyPromise;
  assert.deepEqual(Object.keys(served).filter(p => p.startsWith('jpegxl/')), [], 'Codec modules must load only when used, not on startup.');
  assert(await page.evaluate(() => crossOriginIsolated), 'The headers did not isolate the page.');
  let counter = 0;
  const call = async (op, bytes, options = {}, cancelAfter) => {
    const id = `job${++counter}`, t0 = Date.now();
    if (bytes) inputs.set(id, bytes);
    const done = new Promise(yes => waiting.set(id, yes)), begun = new Promise(yes => started.set(id, yes));
    await page.evaluate(job => rapier.run(job), {op, id, mime: options.mime ?? 'application/octet-stream', quality: options.quality ?? 80, effort: options.effort ?? 3, end: options.end});
    if (cancelAfter !== undefined) { await begun; await page.evaluate(id => rapier.cancel(id), id); }
    let timer;
    const message = await Promise.race([done, new Promise(yes => { timer = setTimeout(() => yes({type: 'error', code: 'TEST_TIMEOUT'}), 180000); timer.unref(); })]);
    clearTimeout(timer);
    const result = outputs.get(`${id}/result`); outputs.delete(`${id}/result`); inputs.delete(id);
    report.ms = {...report.ms, [`${op}#${counter}`]: Date.now() - t0};
    return {message, result};
  };
  const photo = await readFile(join(example, 'Tests/RapierJXLTests/Fixtures/photo.jpg'));
  const gif = await readFile(join(example, 'Tests/RapierJXLTests/Fixtures/two-frames.gif'));
  const row = (name, extra) => report.cases.push({name, ...extra});
  const isJxl = bytes => bytes && (bytes[0] === 0xff && bytes[1] === 0x0a || bytes.subarray(0, 4).equals(Buffer.from([0, 0, 0, 12])));

  let r = await call('encode', photo, {mime: 'image/jpeg'});
  assert.equal(r.message.type, 'done'); assert(isJxl(r.result));
  row('encode-e3-q80', {bytes: r.result.length, input: photo.length, sha256: sha(r.result)});

  r = await call('encodeExact', photo, {mime: 'image/jpeg'});
  assert.equal(r.message.type, 'done'); row('encode-exact', {bytes: r.result.length});

  r = await call('recompress', photo, {mime: 'image/jpeg'});
  assert.equal(r.message.type, 'done'); assert(r.result.length < photo.length);
  const jxl = r.result;
  r = await call('restore', jxl, {mime: 'image/jxl'});
  assert.equal(r.message.type, 'done'); assert.equal(sha(r.result), sha(photo));
  row('jpeg-restore', {jxlBytes: jxl.length, restoredSha256: sha(r.result)});

  r = await call('animate', gif, {mime: 'image/gif'});
  assert.equal(r.message.type, 'done'); assert(isJxl(r.result));
  const {decode} = await import(pathToFileURL(join(resolve(process.env.JXL_PACKAGE), 'dist/decode.mjs')).href);
  const shown = await decode(new Uint8Array(r.result));
  assert.equal(shown.frames.length, 2); assert.equal(shown.frames.length, 2);
  [0.1, 0.08].forEach((want, i) => assert(Math.abs(shown.frames[i].durationSeconds - want) < 1e-3, `frame ${i} delay ${shown.frames[i].durationSeconds}`));
  row('gif-animate', {bytes: r.result.length, frames: shown.frames.length, durations: shown.frames.map(f => f.durationSeconds)});

  const width = 144, height = 256, size = width * height * 4;
  const frame = i => { const data = Buffer.alloc(size); for (let p = 0; p < size; p += 4) { data[p] = (p / 4 % width) * 255 / width; data[p + 1] = i * 10; data[p + 2] = 128; data[p + 3] = 255; } return data; };
  const sendFrames = async (id, count) => {
    for (const [part, from, to] of [[0, 0, 12], [1, 12, count]]) {
      inputs.set(`${id}.${part}`, Buffer.concat(Array.from({length: to - from}, (_, k) => frame(from + k))));
      await page.evaluate(job => rapier.frames(job), {id, part, width, height, times: Array.from({length: to - from}, (_, k) => (from + k) / 12)});
      inputs.delete(`${id}.${part}`);
    }
  };
  progress.length = 0;
  await sendFrames(`job${counter + 1}`, 24);
  r = await call('animate', null, {mime: 'video/frames', end: 2, effort: 1});
  assert.equal(r.message.type, 'done', r.message.message); assert(isJxl(r.result));
  const clip = await decode(new Uint8Array(r.result)), seconds = clip.frames.reduce((sum, f) => sum + f.durationSeconds, 0);
  assert.equal(clip.frames.length, 24); assert(Math.abs(seconds - 2) < 0.01, `${seconds} s`);
  assert.deepEqual([clip.width, clip.height], [width, height]);
  assert(progress.length > 0 && progress.every((f, i) => f >= 0 && f <= 1 && (i === 0 || f >= progress[i - 1])));
  row('video-animate', {bytes: r.result.length, frames: clip.frames.length, seconds: +seconds.toFixed(3), progress: progress.length});
  await sendFrames(`job${counter + 1}`, 24);
  await page.evaluate(id => { window.cancelOnProgress = id; }, `job${counter + 1}`);
  r = await call('animate', null, {mime: 'video/frames', end: 2, effort: 3});
  assert.equal(r.message.type, 'error'); assert.equal(r.message.code, 'JXL_CANCELED'); assert(!r.result);
  row('video-cancel', {code: r.message.code});
  await sendFrames(`job${counter + 1}`, 24);
  await page.evaluate(id => rapier.drop(id), `job${counter + 1}`);
  r = await call('animate', null, {mime: 'video/frames', end: 2, effort: 1});
  assert.equal(r.message.type, 'error'); assert.equal(r.message.code, 'JXL_INPUT');
  row('video-dropped', {code: r.message.code});

  r = await call('recompress', Buffer.from([0, 1, 2]), {mime: 'image/jpeg'});
  assert.equal(r.message.type, 'error'); assert.match(r.message.code, /^JXL_[A-Z0-9_]+$/); assert(!r.result);
  row('bad-input', {code: r.message.code});

  r = await call('encodeExact', photo, {mime: 'image/jpeg', effort: 3}, 0);
  assert.equal(r.message.type, 'error'); assert.equal(r.message.code, 'JXL_CANCELED'); assert(!r.result);
  row('cancel', {code: r.message.code});

  r = await call('encode', photo, {mime: 'image/jpeg', quality: 60, effort: 1});
  assert.equal(r.message.type, 'done'); row('after-cancel', {bytes: r.result.length});

  assert.deepEqual(outside, [], 'A request left the page.'); assert.deepEqual(pageErrors, []);
  report.served = Object.fromEntries(Object.entries(served).filter(([path]) => /\.(mjs|wasm|html)$/.test(path)));
  report.status = 'PASS';
} catch (error) {
  report.error = {code: error.code || error.name, message: error.message};
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (scratch) await rm(scratch, {recursive: true, force: true});
  console.log(JSON.stringify(report, null, 2));
}
