import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {proveLink, offLive} from './feedback-link-proof.mjs';
import {shoot} from './feedback-shot.mjs';
import {WORDS} from '../images/jxl/v7/examples/emdash/media-words.mjs';
import {FEEDBACK_WORDS as W} from '../shell/feedback-link.mjs';
const {chromium} = createRequire(import.meta.url)('playwright');

const deps = process.env.KUMO_DEPS && resolve(process.env.KUMO_DEPS), pkg = process.env.JXL_PACKAGE && resolve(process.env.JXL_PACKAGE);
const skip = !deps || !pkg ? 'set JXL_PACKAGE (a built codec package) and KUMO_DEPS (node_modules with react, react-dom, @cloudflare/kumo)' : false;
const example = fileURLToPath(new URL('../images/jxl/v7/examples/emdash/', import.meta.url));
const version = skip ? '' : JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version;

let bundle, css;
if (!skip) {
  const {build} = createRequire(import.meta.url)(process.env.ESBUILD || join(deps, 'esbuild'));
  const dir = mkdtempSync(join(tmpdir(), 'emdash-feedback-'));
  writeFileSync(join(dir, 'stub.mjs'), 'export const apiFetch = () => Promise.reject(new Error("not used"));');
  writeFileSync(join(dir, 'entry.mjs'), `import {createElement as h} from 'react'; import {createRoot} from 'react-dom/client'; import {Feedback} from ${JSON.stringify(join(example, 'media-admin.mjs'))};
    createRoot(document.getElementById('root')).render(h('div', {style: {maxWidth: 600, margin: '0 auto'}}, h(Feedback)));`);
  const out = await build({entryPoints: [join(dir, 'entry.mjs')], bundle: true, write: false, format: 'iife', platform: 'browser', logLevel: 'error', nodePaths: [deps],
    alias: {'emdash/plugin-utils': join(dir, 'stub.mjs'), 'rapier-jxl/package.json': join(pkg, 'package.json')}, define: {'process.env.NODE_ENV': '"production"'}, loader: {'.css': 'empty'}});
  bundle = out.outputFiles[0].text;
  css = readFileSync(join(deps, '@cloudflare/kumo/dist/styles/kumo-standalone.css'), 'utf8');
}
const pageHtml = scheme => `<!doctype html><html data-mode="${scheme}" class="${scheme}"><head><meta charset="utf-8"><style>${css}</style><style>body{margin:0;padding:24px;background:${scheme === 'dark' ? '#0f0f10' : '#fff'};color:${scheme === 'dark' ? '#f0f0f0' : '#222'};font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script>${bundle.replaceAll('</script', '<\\/script')}</script></body></html>`;

test('Report opens a link the reader reads back as the same other report', {skip}, async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage(), errors = [];
    await offLive(page);
    page.on('pageerror', error => errors.push(String(error)));
    await page.setContent(pageHtml('light'));
    assert.equal((await page.textContent('#rapier-feedback-note')).trim(), W.note);
    assert.equal(await page.getAttribute('#rapier-feedback-note a', 'href'), 'https://github.com/jackskip22');
    assert.equal(await page.getAttribute('#rapier-feedback-note a', 'target'), '_blank');
    const message = 'Show the saved size for each image in Recent.';
    await page.click('#rapier-feedback-other');
    await page.fill('#rapier-feedback-message', message);
    const popup = page.waitForEvent('popup');
    await page.click('button:has-text("Report")');
    const url = (await popup).url();
    assert.deepEqual(errors, []);
    await proveLink(url, {kind: 'other', message, version, source: 'jxl-emdash'}, assert);
    await page.fill('#rapier-feedback-message', ' ');
    await page.click('button:has-text("Report")');
    assert.equal(await page.textContent('[role=alert]'), W.empty);
  } finally { await browser.close(); }
});

test('the card carries the shared words', () => {
  for (const key of ['Bug', 'Idea', 'Other', 'Ask', 'Hint', 'Help', 'Report', 'Empty', 'Long', 'Note']) assert.equal(WORDS['feedback' + key], W[key.toLowerCase()], key);
  assert.equal(WORDS.feedback, W.title);
  assert.equal(WORDS.feedbackAsk, 'Report a bug or request a feature');
  assert.equal(WORDS.feedbackHint, '');
});

if (process.argv.includes('--shots') && !skip) {
  console.log((await shoot('jxl-emdash-feedback', async (page, scheme) => {
    await page.setContent(pageHtml(scheme));
    await page.fill('#rapier-feedback-message', 'Show the saved size for each image in Recent.');
  }, {width: 680, height: 420})).join('\n'));
}
