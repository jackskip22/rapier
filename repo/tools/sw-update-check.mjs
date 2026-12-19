// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFileSync, readdirSync, existsSync, mkdtempSync, rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve, extname, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DOORS, doorPage} from '../door-worker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const STALE = args.includes('--stale');
const LOOPS = STALE ? 6 : 60, NAVIGATE = STALE ? 3000 : 60000;
const chromeAt = args.indexOf('--chrome');
const built = resolve(args.find((arg, index) => !arg.startsWith('--') && (chromeAt < 0 || index !== chromeAt + 1)) || ROOT);
const chrome = chromeAt >= 0 ? args[chromeAt + 1] : process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium';
const require = createRequire(import.meta.url);
const {chromium} = require(['playwright', 'playwright-core', '/opt/node22/lib/node_modules/playwright']
  .find(name => { try { require.resolve(name); return true; } catch (_) { return false; } }));

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const SHELL = ['rapier.html', 'manifest.json', 'icon-192.png', 'icon-512.png'];

function release(version, {truncate = false} = {}) {
  const page = readFileSync(resolve(built, 'rapier.html'));
  const worker = readFileSync(resolve(built, 'sw.js'), 'utf8');
  const boot = /const SHELL_BOOT_ID = '([0-9a-f]{64})';/.exec(worker)[1];
  const current = /<meta name="rapier-version" content="([^"]+)">/.exec(page.toString())[1];
  const own = version === current ? boot : sha(boot + version);
  const text = page.toString().replaceAll(boot, own)
    .replace(`<meta name="rapier-version" content="${current}">`, `<meta name="rapier-version" content="${version}">`);
  const html = Buffer.from(text);
  const files = new Map(SHELL.slice(1).map(name => [name, readFileSync(resolve(built, name))]));
  files.set('rapier.html', html);
  const rows = SHELL.map(name => `./${name}\t${files.get(name).length}\t${sha(files.get(name))}`);
  const generation = sha(rows.join('\n')).slice(0, 32);
  const doors = Object.fromEntries(['/', ...Object.keys(DOORS)].map(path => [path, sha(path === '/' ? html : Buffer.from(doorPage(html, path)))]));
  files.set('sw.js', Buffer.from(worker
    .replace(/const SHELL_RELEASE_SHA256 = '[0-9a-f]{64}';/, `const SHELL_RELEASE_SHA256 = '${sha(rows.join('\n'))}';`)
    .replace(/const SHELL_PAGE_SHA256 = '[0-9a-f]{64}';/, `const SHELL_PAGE_SHA256 = '${sha(html)}';`)
    .replace(/const SHELL_BOOT_ID = '[0-9a-f]{64}';/, `const SHELL_BOOT_ID = '${own}';`)
    .replace(/const SHELL_DOOR_SHA256 = \{[^\n]*\};/, `const SHELL_DOOR_SHA256 = ${JSON.stringify(doors)};`)));
  for (const path of Object.keys(DOORS)) files.set('door-' + path.slice(1) + '.html', Buffer.from(doorPage(html, path)));
  for (const name of readdirSync(resolve(built, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) files.set('parts/' + name, readFileSync(resolve(built, 'parts', name)));
  if (truncate) files.set('rapier.html', html.subarray(0, html.length >> 1));
  return {version, files, generation};
}

function host(initial) {
  let current = initial;
  const types = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain'};
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path.length > 1 && path.endsWith('/') && DOORS[path.slice(0, -1)]) {
      response.writeHead(308, {Location: path.slice(0, -1)}); response.end(); return;
    }
    const name = path === '/' ? 'rapier.html' : DOORS[path] ? 'door-' + path.slice(1) + '.html' : path.slice(1);
    const body = current.files.get(name);
    if (!body) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, {'Content-Type': types[extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache'});
    response.end(body);
  });
  return new Promise(ready => server.listen(0, '127.0.0.1', () => ready({
    origin: `http://localhost:${server.address().port}`,
    deploy(next) { if (!STALE) current = next; },
    close: () => new Promise(done => server.close(done)),
  })));
}

const wait = ms => new Promise(done => setTimeout(done, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({name, ok}); console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`);
  if (STALE && !ok) throw new Error('stale release caught: ' + name);
};

const A = release('1.2.3'), B = release(/<meta name="rapier-version" content="([^"]+)">/.exec(readFileSync(resolve(built, 'rapier.html'), 'utf8'))[1]);
const C = release('9.9.8'), broken = release('9.9.9', {truncate: true});
const site = await host(A);
const profile = mkdtempSync(resolve(tmpdir(), 'rapier-sw-update-'));
const context = await chromium.launchPersistentContext(profile, {executablePath: chrome, headless: true, viewport: {width: 390, height: 844}});

const version = page => page.evaluate(() => document.querySelector('meta[name=rapier-version]')?.content);
const started = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready') &&
  typeof rapier !== 'undefined' && !!navigator.serviceWorker.controller, null, {timeout: 60000});
const settled = (page, next) => page.evaluate(async name => {
  const registration = await navigator.serviceWorker.getRegistration();
  return registration?.active?.state === 'activated' && !registration.installing && !registration.waiting &&
    (await caches.keys()).some(key => key.endsWith(name));
}, next.generation);
const seen = (page, state) => page.evaluate(state => {
  Object.defineProperty(document, 'visibilityState', {configurable: true, get: () => state});
  Object.defineProperty(document, 'hidden', {configurable: true, get: () => state === 'hidden'});
  document.dispatchEvent(new Event('visibilitychange'));
}, state);
const idle = page => page.evaluate(() => navigator.serviceWorker.getRegistration().then(registration => registration.update()));
const away = page => seen(page, 'hidden'), back = page => seen(page, 'visible');
const open = async path => {
  const page = await context.newPage();
  await page.goto(site.origin + path);
  await started(page);
  return page;
};

try {
  for (let i = 0; i < 2; i++) await (await open('/')).close();
  const tab = await open('/');
  await tab.evaluate(() => document.querySelector('[contenteditable="true"]')?.focus());
  await tab.keyboard.type('unsaved words J118 ');
  await wait(500);
  check('A is open with unsaved typing', await version(tab) === A.version &&
    (await tab.evaluate(() => rapier.document.source.read())).includes('unsaved words J118'));

  await idle(tab); site.deploy(B);
  await away(tab); await back(tab);
  for (let i = 0; i < LOOPS && !await settled(tab, B); i++) await wait(500);
  check('B takes over the open tab without reloading it in front of the person', await version(tab) === A.version);
  const turned = tab.waitForNavigation({timeout: NAVIGATE}).then(() => true, () => false);
  await away(tab);
  check('the tab they left reopens into B', await turned && (await started(tab), await version(tab) === B.version));
  check('their unsaved typing is there, still unsaved', await tab.evaluate(() =>
    rapier.document.source.read().includes('unsaved words J118') && rapier.revision.generation !== rapier.revision.savedGeneration));
  await idle(tab); await tab.close();

  site.deploy(C);
  const page = await open('/');
  const firstVersion = await version(page);
  check('the first open after C deploys starts B (the browser learns of C as it opens)', firstVersion === B.version, 'started ' + firstVersion);
  for (let i = 0; i < LOOPS && !await settled(page, C); i++) await wait(500);
  const turnedPage = page.waitForNavigation({timeout: NAVIGATE}).then(() => true, () => false);
  await away(page);
  check('that page, left, reopens into C', await turnedPage && (await started(page), await version(page) === C.version));
  await page.close();
  const next = await open('/');
  check('the next open is C', await version(next) === C.version);
  await next.close();

  for (const door of Object.keys(DOORS)) {
    const doorPage = await open(door);
    check(`${door} opens C`, await version(doorPage) === C.version && new URL(doorPage.url()).pathname === door);
    await doorPage.close();
  }

  site.deploy(broken);
  for (let i = 0; i < 2; i++) { const tried = await open('/'); await wait(3000); await tried.close(); }
  const after = await open('/');
  check('a broken download leaves C in place', await version(after) === C.version);
  await after.close();

  site.deploy(C);
  await context.setOffline(true);
  const offline = await open('/');
  check('offline opens C, the last complete release', await version(offline) === C.version);
  await context.setOffline(false);
} catch (error) {
  if (!STALE) throw error;
  console.log(String(error.message));
} finally {
  await context.close();
  await site.close();
  rmSync(profile, {recursive: true, force: true});
}
const failed = results.filter(result => !result.ok);
console.log(`${results.length - failed.length} of ${results.length} pass`);
process.exit(failed.length ? 1 : 0);
