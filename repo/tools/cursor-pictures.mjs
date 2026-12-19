// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile, mkdir} from 'node:fs/promises';
import {join, extname, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromePath} from './witness.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'tools/cursor-pictures');
const require = createRequire(process.env.PLAYWRIGHT_ROOT ? join(process.env.PLAYWRIGHT_ROOT, '/') : '/opt/node22/lib/node_modules/');
const {chromium} = require('playwright');
const chrome = chromePath();
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2'};
const server = createServer(async (req, res) => {
  try {
    const path = join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!path.startsWith(root + '/')) throw new Error('outside');
    res.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream'}); res.end(await readFile(path));
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + server.address().port + '/rapier.html';
const agent = {actor: 'agent', principal: 'webmcp', transport: 'webmcp'};

const PLAN = `# Launch plan

Ship it.

## Steps

1. Test it in Cursor.
2. Submit the listing.
3. Share it.
`;
const FLOW = '\n```rapier-draw id=flow alt="Launch flow"\n' + JSON.stringify({figures: [
  {kind: 'rect', id: 'a', label: 'Test'}, {kind: 'rect', id: 'b', label: 'Submit'}, {kind: 'rect', id: 'c', label: 'Share'},
  {kind: 'arrow', from: 'a', to: 'b'}, {kind: 'arrow', from: 'b', to: 'c'}]}) + '\n```\n';

async function opened(page, name, text) {
  await page.goto(url);
  await page.waitForFunction(() => globalThis.RapierAgentBrowser?.status().ready, null, {timeout: 30000});
  await page.setInputFiles('#file-input', {name, mimeType: 'text/markdown', buffer: Buffer.from(text)});
  await page.waitForTimeout(1500);
}
const agentEdit = (page, changes, operation_id) => page.evaluate(async ([changes, operation_id, agent]) => {
  const read = await RapierAgentBrowser.invoke('read', {}, agent);
  return RapierAgentBrowser.invoke('edit', {revision: read.revision, changes, ...(operation_id ? {operation_id} : {})}, agent);
}, [changes, operation_id, agent]);
async function openDraw(page) {
  const picture = page.locator('#editor-blocks .block-wrapper--image img').first();
  await picture.scrollIntoViewIfNeeded(); await picture.tap().catch(() => picture.click()); await page.waitForTimeout(500);
  await page.evaluate(() => document.querySelector('[data-image-act="draw"]').click());
  await page.waitForFunction(() => document.getElementById('rapier-draw-surface')?.hidden === false, null, {timeout: 20000});
  await page.waitForTimeout(6000);
}
async function drag(page, points, step = 16) {
  await page.mouse.move(...points[0]); await page.mouse.down();
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    for (let k = 1; k <= 6; k++) { await page.mouse.move(a[0] + (b[0] - a[0]) * k / 6, a[1] + (b[1] - a[1]) * k / 6); await page.waitForTimeout(step); }
  }
}

const SCENES = {
  async write(page, file) {
    await opened(page, 'launch-plan.md', PLAN);
    const result = await agentEdit(page, [{after: '3. Share it.\n', insert: FLOW}, {old: '3. Share it.', new: '3. Share it, with a picture made in Rapier.'}]);
    if (result.outcome !== 'applied') throw new Error('write: ' + JSON.stringify(result).slice(0, 300));
    await page.waitForFunction(() => /Finished/.test(document.body.innerText), null, {timeout: 15000});
    await page.waitForTimeout(400);
    await page.screenshot({path: file});
  },
  async diagram(page, file) {
    await opened(page, 'launch-plan.md', PLAN);
    await agentEdit(page, [{after: '3. Share it.\n', insert: FLOW}]);
    await openDraw(page);
    const box = await page.evaluate(() => {
      const label = [...document.querySelectorAll('#rapier-draw-surface text, #rapier-draw-surface tspan')].find(node => node.textContent.trim() === 'Share');
      const rect = label?.getBoundingClientRect(); return rect ? [rect.x + rect.width / 2, rect.y + rect.height / 2] : null;
    });
    const from = box || [193, 718];
    await drag(page, [from, [from[0] + 57, from[1] - 28]]);
    await page.waitForTimeout(300);
    await page.screenshot({path: file});
    await page.mouse.up();
  },
};

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENES);
await mkdir(out, {recursive: true});
const browser = await chromium.launch({executablePath: chrome, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader']});
try {
  for (const scene of wanted) for (const [width, height, phone] of [[390, 844, true], ...(scene === 'write' ? [[1280, 800, false]] : [])]) for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({viewport: {width, height}, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1.5, colorScheme: scheme});
    const page = await context.newPage();
    const file = join(out, scene + '-' + width + '-' + scheme + '.png');
    await SCENES[scene](page, file);
    console.log(file);
    await context.close();
  }
} finally { await browser.close(); server.close(); }
