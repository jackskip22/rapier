import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {serve} from '../images/jxl/v7/test/serve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const report = {status: 'NOT PROVEN', phase: 'environment', cases: [], device: 'NOT PROVEN'};
let scratch, server, browser;
try {
  assert(process.env.JXL_PACKAGE, 'JXL_PACKAGE must name a built package.');
  report.phase = 'package';
  const pkg = resolve(process.env.JXL_PACKAGE), override = process.argv.indexOf('--example');
  const example = override < 0 ? join(pkg, 'examples/android') : resolve(process.argv[override + 1]);
  report.example = override < 0 ? 'built package' : 'source example against built modules; diagnostic';
  const original = await readFile(process.env.JXL_TEST_JPEG || join(here, 'witnesses/fixtures/w7-flower.jpg'));
  const manifestBytes = await readFile(join(pkg, 'package.json'));
  report.package = {...JSON.parse(manifestBytes), manifestSha256: hash(manifestBytes)};
  report.package = {name: report.package.name, version: report.package.version, manifestSha256: report.package.manifestSha256};
  report.input = {bytes: original.length, sha256: hash(original)};
  scratch = await mkdtemp(join(tmpdir(), 'jxl-android-example-'));
  const copy = join(scratch, 'example');
  await mkdir(join(copy, 'app/src/main/assets'), {recursive: true});
  await cp(join(example, 'app/src/main/assets'), join(copy, 'app/src/main/assets'), {recursive: true});
  await copyFile(join(example, 'prepare-assets.mjs'), join(copy, 'prepare-assets.mjs'));
  const {prepareAssets} = await import(pathToFileURL(join(copy, 'prepare-assets.mjs')).href);
  const staged = await prepareAssets({example: copy, packageDir: pkg});
  report.assets = staged.report;
  for (const name of ['jpeg', 'animation', 'animation.browser'])
    assert.equal(hash(await readFile(join(staged.generated, `jpegxl/${name}.mjs`))), hash(await readFile(join(pkg, `dist/${name}.mjs`))));
  await assert.rejects(readFile(join(staged.generated, 'jpegxl/upload.mjs')), {code: 'ENOENT'}, 'Android example should not copy upload.mjs beside animation.mjs');
  const site = join(scratch, 'site');
  await mkdir(join(site, 'assets'), {recursive: true});
  await cp(staged.source, join(site, 'assets'), {recursive: true});
  await cp(staged.generated, join(site, 'assets'), {recursive: true});
  await copyFile(join(pkg, 'dist/decode.mjs'), join(site, 'assets/jpegxl/decode.mjs'));
  await mkdir(join(site, 'test'));
  await writeFile(join(site, 'test/photo.jpg'), original);
  await copyFile(join(here, '../images/jxl/v7/examples/ios/Tests/RapierJXLTests/Fixtures/train.mp4'), join(site, 'test/train.mp4'));
  const requests = [];
  report.phase = 'browser-startup';
  server = serve(site, staged.headers['Content-Security-Policy'], requests);
  server.prependListener('request', (_request, response) => {
    for (const [key, value] of Object.entries(staged.headers)) response.setHeader(key, value);
  });
  if (!server.listening) await new Promise((yes, no) => { server.once('listening', yes); server.once('error', no); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || process.env.PLAYWRIGHT_CORE || 'playwright-core');
  browser = await chromium.launch({headless: true, ...(process.env.CHROME && {executablePath: process.env.CHROME}),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-features=JXLImageFormat']});
  report.browser = browser.version();
  report.phase = 'browser-run';
  const context = await browser.newContext(), outside = [], pageErrors = [], policies = [];
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    outside.push(route.request().url()); return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('console', message => { if (/Content.Security.Policy|Refused to/.test(message.text())) policies.push(message.text()); });
  const response = await page.goto(`${origin}/assets/encoder.html`);
  for (const [name, value] of Object.entries(staged.headers)) assert.equal(response.headers()[name.toLowerCase()], value);
  await page.evaluate(async () => {
    const channel = new MessageChannel(), port = channel.port1;
    let pending, readyResolve, readyReject;
    const ready = new Promise((yes, no) => { readyResolve = yes; readyReject = no; });
    const error = (code, message) => Object.assign(new Error(message), {code});
    port.onmessage = ({data}) => {
      try {
        if (typeof data === 'string') {
          const frame = JSON.parse(data);
          if (frame.type === 'ready') return readyResolve();
          if (frame.type === 'error') {
            const globalFailure = frame.id === null && (frame.code === 'JXL_WORKER' || frame.code === 'JXL_BRIDGE');
            if (!globalFailure && (!pending || frame.id !== pending.id)) throw error('TEST_FRAME', 'Refusal belongs to another request.');
            if (!pending) return readyReject(error(frame.code, frame.message));
            const p = pending; pending = null; clearTimeout(p.timer); p.reject(error(frame.code, frame.message)); return;
          }
          if (!pending || frame.id !== pending.id) throw error('TEST_FRAME', 'Unexpected response id.');
          if (frame.type === 'progress') {
            if (pending.header || !({encode: ['encode'], video: ['video']}[pending.type] ?? ['recompress', 'restore']).includes(frame.stage))
              throw error('TEST_FRAME', 'Progress interrupted result bytes or names the wrong stage.');
            pending.progress.push(frame); return;
          }
          if (!['result', 'restored'].includes(frame.type) || pending.header) throw error('TEST_FRAME', 'Invalid result framing.');
          pending.header = frame;
          return;
        }
        if (!(data instanceof ArrayBuffer) || !pending?.header || pending.header.byteLength !== data.byteLength)
          throw error('TEST_FRAME', 'Result bytes have no matching header.');
        const p = pending, kind = p.header.type;
        if (p.bytes[kind]) throw error('TEST_FRAME', 'Duplicate result.');
        p.bytes[kind] = data; p.header = null;
        if (kind === 'restored' || p.type !== 'jpeg') {
          pending = null; clearTimeout(p.timer); p.resolve({bytes: p.bytes, progress: p.progress});
        }
      } catch (failure) {
        readyReject(failure);
        if (pending) { const p = pending; pending = null; clearTimeout(p.timer); p.reject(failure); }
      }
    };
    globalThis.runNative = (type, bytes, id, mime) => new Promise((yes, no) => {
      if (pending) throw error('TEST_FRAME', 'A request is already active.');
      pending = {type, id, bytes: {}, progress: [], resolve: yes, reject: no,
        timer: setTimeout(() => { pending = null; no(error('TEST_TIMEOUT', 'No worker result.')); }, 120000)};
      port.postMessage(JSON.stringify({type, id, mime: mime ?? (bytes instanceof ArrayBuffer ? 'image/jpeg' : 'application/octet-stream')}));
      port.postMessage(bytes, bytes instanceof ArrayBuffer ? [bytes] : []);
      if (bytes instanceof ArrayBuffer && bytes.byteLength !== 0) no(error('TEST_TRANSFER', 'Input was not transferred.'));
    });
    window.postMessage('connect', location.origin, [channel.port2]);
    const timer = setTimeout(() => readyReject(error('TEST_TIMEOUT', 'Worker did not start.')), 30000);
    try { await ready; } finally { clearTimeout(timer); }
  });
  assert.deepEqual(requests.filter(path => path.startsWith('assets/jpegxl/')), [], 'Codec modules must load only when used, not on startup.');
  const rows = await page.evaluate(async () => {
    const insist = (condition, message) => { if (!condition) throw new Error(message); };
    const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
    insist(crossOriginIsolated, 'The asset-origin headers did not isolate the page.');
    const input = await (await fetch('/test/photo.jpg')).arrayBuffer(), originalHash = await digest(input);
    const original = await createImageBitmap(new Blob([input], {type: 'image/jpeg'}));
    const rows = [];
    const progress = values => { insist(values.length > 0, 'No progress arrived.'); insist(values.every(v => Number.isFinite(v.progress) && v.progress >= 0 && v.progress <= 1), 'Invalid progress.'); };
    const pixels = async bytes => {
      const bitmap = await createImageBitmap(new Blob([bytes], {type: 'image/jxl'}));
      insist(bitmap.width === original.width && bitmap.height === original.height, 'JPEG XL dimensions changed.');
      const size = [bitmap.width, bitmap.height]; bitmap.close(); return size;
    };
    const encoded = await runNative('encode', input.slice(0), 'photo');
    progress(encoded.progress);
    const {encode} = await import('/assets/jpegxl/animation.mjs');
    const direct = await encode(new Blob([input], {type: 'image/jpeg'}), {effort: 3, fidelity: {quality: 80}});
    insist(direct.bytes && await digest(encoded.bytes.result) === await digest(direct.bytes), 'Worker and public encode bytes differ.');
    rows.push({name: 'photo-e3-q80', bytes: encoded.bytes.result.byteLength, sha256: await digest(encoded.bytes.result), dimensions: await pixels(encoded.bytes.result), progressMessages: encoded.progress.length});
    const jpeg = await runNative('jpeg', input.slice(0), 'jpeg');
    progress(jpeg.progress);
    const {recompress} = await import('/assets/jpegxl/jpeg.mjs');
    const exact = await recompress(new Uint8Array(input), {effort: 3});
    insist(exact.bytes && await digest(jpeg.bytes.result) === await digest(exact.bytes), 'Worker and public recompress bytes differ.');
    insist(await digest(jpeg.bytes.restored) === originalHash, 'Restored JPEG differs from the original.');
    rows.push({name: 'jpeg-restore', bytes: jpeg.bytes.result.byteLength, sha256: await digest(jpeg.bytes.result), originalSha256: originalHash, restoredSha256: await digest(jpeg.bytes.restored), progressMessages: jpeg.progress.length});
    for (const [name, bytes] of [['invalid-jpeg', new Uint8Array([0, 1, 2]).buffer], ['invalid-payload', {wrong: 'payload'}]]) {
      let refusal;
      try { await runNative('jpeg', bytes, name); } catch (error) { refusal = error; }
      insist(refusal && /^JXL_[A-Z0-9_]+$/.test(refusal.code) && refusal.message, `${name} did not refuse with a code.`);
      rows.push({name, code: refusal.code, message: refusal.message});
    }
    const {decode} = await import('/assets/jpegxl/decode.mjs');
    const clip = await runNative('video', await (await fetch('/test/train.mp4')).arrayBuffer(), 'video', 'video/mp4');
    progress(clip.progress);
    const shown = await decode(new Uint8Array(clip.bytes.result)), seconds = shown.frames.reduce((sum, f) => sum + f.durationSeconds, 0);
    insist(shown.frames.length > 1 && Math.abs(seconds - 2) < 0.1, `The video read back as ${shown.frames.length} frames, ${seconds} s.`);
    rows.push({name: 'video-animate', bytes: clip.bytes.result.byteLength, frames: shown.frames.length, seconds: +seconds.toFixed(3), progressMessages: clip.progress.length});
    const recovered = await runNative('jpeg', input.slice(0), 'recovery');
    insist(await digest(recovered.bytes.restored) === originalHash, 'The next valid request did not recover.');
    rows.push({name: 'recovery', sha256: await digest(recovered.bytes.result), restoredSha256: originalHash});
    original.close();
    return rows;
  });
  report.cases.push(...rows);
  assert.ok(page.workers().some(worker => new URL(worker.url()).pathname === '/assets/encoder.mjs'), 'The example uses its dedicated worker.');
  assert.deepEqual(outside, [], 'The example attempted a network request.');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(policies, [], 'The page or worker violated the asset-origin policy.');
  report.requests = [...new Set(requests)];
  report.status = 'PASS';
} catch (error) {
  report.status = ['environment', 'browser-startup'].includes(report.phase) ? 'BLOCKED' : 'FAIL';
  report.error = {code: error.code || error.name, message: error.message};
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (scratch) await rm(scratch, {recursive: true, force: true});
  const text = JSON.stringify(report, null, 2) + '\n';
  if (process.env.JXL_ANDROID_REPORT) await writeFile(process.env.JXL_ANDROID_REPORT, text);
  console.log(text);
}
