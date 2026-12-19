// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import worker from '../door-worker.js';
import {
  DOCS_CSS,
  DOCS_CSS_ETAG,
  DOCS_JS,
  DOCS_JS_ETAG,
  DOCS_RENDERER_REV,
  SHARED,
  computeDocsRendererRev,
  createDocsContext,
  createJxlDocsHandler,
  docSlugs,
  extractCliHelp,
  parseReadmeSizes,
  renderAllPages,
  renderDocPage,
  resetDocsRuntimeCache,
  serveJxlDocs,
  sha256Hex,
  verifyRendererSourceHash,
} from '../jxl-docs-server.js';
import {buildPage, buildPages} from './jxl-docs.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const codecDir = join(repo, 'images/jxl');
const v7Dir = join(codecDir, 'v7');

function makePackageFiles(version = '8.5.0', extra = {}) {
  const files = new Map();
  const surface = JSON.parse(readFileSync(join(v7Dir, 'api-surface.json'), 'utf8'));
  const exportsMap = {};
  for (const [key, info] of Object.entries(surface.packageExports)) {
    exportsMap[key] = {types: info.types, import: info.runtime};
  }
  exportsMap['./package.json'] = './package.json';
  files.set('package.json', JSON.stringify({
    name: 'jpegxl',
    version,
    description: 'JPEG XL in JavaScript. One file, no dependencies.',
    exports: exportsMap,
  }));
  const rawReadme = readFileSync(join(v7Dir, 'README.md'), 'utf8');
  const sizesTable = [
    '',
    '## Modules',
    '',
    '| Entry | Purpose | Brotli 11 |',
    '| --- | --- | --- |',
    '| `jpegxl/rapier` | Still encoder | 340 KB |',
    '| `jpegxl/max` | Maximum compression | 420 KB |',
    '| `jpegxl/upload` | Browser uploads | 92 KB |',
    '| `jpegxl/decode` | Decoder | 150 KB |',
    '| `jpegxl/jpeg` | Lossless JPEG recompression | 135 KB |',
    '',
  ].join('\n');
  files.set('README.md', rawReadme + sizesTable);
  for (const name of readdirSync(v7Dir)) {
    if (!name.endsWith('.d.mts')) continue;
    const text = readFileSync(join(v7Dir, name), 'utf8')
      .replace(/(['"])\.\.\/([^'"\n]+)\1/g, (_, q, rel) => q + './codec/' + rel + q);
    files.set('types/' + name, text);
  }
  for (const name of readdirSync(codecDir)) {
    if (name.endsWith('.d.mts')) files.set('types/codec/' + name, readFileSync(join(codecDir, name), 'utf8'));
  }
  files.set('examples/page-rects.d.ts', readFileSync(join(v7Dir, 'examples/page-rects.d.ts'), 'utf8'));
  files.set('examples/svg-jxl.d.ts', readFileSync(join(v7Dir, 'examples/svg-jxl.d.ts'), 'utf8'));
  files.set('examples/snapdom/README.md', readFileSync(join(v7Dir, 'examples/snapdom/README.md'), 'utf8'));
  files.set('examples/emdash/README.md', readFileSync(join(v7Dir, 'examples/emdash/README.md'), 'utf8'));
  files.set('skills/rapier-jxl/SKILL.md', readFileSync(join(v7Dir, 'skills/rapier-jxl/SKILL.md'), 'utf8'));
  const cliSource = readFileSync(join(v7Dir, 'cli.mjs'), 'utf8');
  const rawHelp = /export const HELP_TEXT = `([\s\S]*?)`;/.exec(cliSource)[1];
  const minifiedHelp = rawHelp.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  files.set('dist/cli.mjs', `const c="jpegxl",h=\`${minifiedHelp}\`;export{h};`);
  for (const [k, v] of Object.entries(extra)) files.set(k, v);
  return files;
}

function makeMemoryCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      const hit = store.get(key);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req.url;
      store.set(key, res.clone());
    },
  };
}

function makeUpstream({versions, latest, failNpm = false, failJsdelivrMeta = false, failJsdelivrFiles = false, failGithubFiles = false}) {
  const calls = [];
  const fetcher = async url => {
    const href = String(url);
    calls.push(href);
    if (href === 'https://registry.npmjs.org/-/package/jpegxl/dist-tags') {
      if (failNpm) return new Response('down', {status: 503});
      return new Response(JSON.stringify({latest: typeof latest === 'function' ? latest() : latest}), {status: 200});
    }
    if (href === 'https://data.jsdelivr.com/v1/packages/npm/jpegxl') {
      if (failJsdelivrMeta) return new Response('down', {status: 503});
      return new Response(JSON.stringify({tags: {latest: typeof latest === 'function' ? latest() : latest}}), {status: 200});
    }
    let match = /^https:\/\/cdn\.jsdelivr\.net\/npm\/jpegxl@([^/]+)\/(.+)$/.exec(href);
    if (match) {
      if (failJsdelivrFiles) return new Response('cdn error', {status: 502});
      const pkg = versions.get(match[1]);
      if (!pkg || !pkg.has(match[2])) return new Response('missing', {status: 404});
      return new Response(pkg.get(match[2]), {status: 200});
    }
    match = /^https:\/\/raw\.githubusercontent\.com\/jackskip22\/rapier-jxl\/v([^/]+)\/(.+)$/.exec(href);
    if (match) {
      if (failGithubFiles) return new Response('gh error', {status: 502});
      const pkg = versions.get(match[1]);
      if (!pkg || !pkg.has(match[2])) return new Response('missing', {status: 404});
      return new Response(pkg.get(match[2]), {status: 200});
    }
    throw new Error('Unexpected fetch URL: ' + href);
  };
  return {fetcher, calls};
}

test('extractCliHelp matches unminified and minified dist/cli.mjs identically', () => {
  const cliSrc = readFileSync(join(v7Dir, 'cli.mjs'), 'utf8');
  const expected = extractCliHelp(cliSrc, 'jpegxl');
  assert.ok(expected && expected.startsWith('Usage: jpegxl '));
  const rawHelp = /export const HELP_TEXT = `([\s\S]*?)`;/.exec(cliSrc)[1];
  const minified = `const a="jpegxl",b=\`${rawHelp.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}\`;`;
  assert.equal(extractCliHelp(minified, 'jpegxl'), expected);
});

test('parseReadmeSizes reads module table and inline fallback', () => {
  const table = '| `jpegxl` | Still | 340 KB |\n| `jpegxl/upload` | Upload | about 92 KB |\n';
  const map = parseReadmeSizes(table);
  assert.deepEqual(map.get('.'), {brotliKb: 340});
  assert.deepEqual(map.get('./upload'), {brotliKb: 92});
  const inline = "Brotli 11 size of each module's file: `jpegxl` 340 KB, `decode` 150 KB.";
  const map2 = parseReadmeSizes(inline);
  assert.deepEqual(map2.get('.'), {brotliKb: 340});
  assert.deepEqual(map2.get('./decode'), {brotliKb: 150});
});

test('renderAllPages renders every page under 60 KB with zero third-party scripts or fonts and zero semicolons in prose', async () => {
  const pkgFiles = makePackageFiles('8.5.0');
  const {files, pages, version} = await renderAllPages({readText: async rel => pkgFiles.get(rel) ?? null});
  assert.equal(version, '8.5.0');
  assert.ok(pages.length >= 22, 'renders all reference pages');
  assert.equal(files.get('docs.css'), DOCS_CSS);
  assert.equal(files.get('docs.js'), DOCS_JS);
  assert.ok(files.has('index.html') && files.has('rapier.html') && files.has('cli.html') && files.has('errors.html') && files.has('formats.html') && files.has('options.html') && files.has('emdash.html'));
  assert.match(files.get('index.html'), /Version 8\.5\.0\./);
  assert.match(files.get('formats.html'), /version 8\.5\.0\./);
  assert.match(files.get('index.html'), /about 340 KB/);
  assert.match(files.get('rapier.html'), /about 340 KB Brotli/);
  assert.deepEqual(SHARED, ['signal', 'onProgress', 'maxPixels', 'readAs', 'webgpu']);

  for (const [name, content] of files) {
    if (!name.endsWith('.html')) continue;
    assert.ok(Buffer.byteLength(content) <= 60 * 1024, `${name} stays under 60 KB`);
    assert.doesNotMatch(content, /<script\b[^>]*\bsrc=["']https?:/i, `${name} loads no third-party script`);
    assert.doesNotMatch(content, /<link\b[^>]*\bhref=["']https?:\/\/fonts\./i, `${name} loads no third-party font`);
    assert.match(content, /<link rel="stylesheet" href="\/fonts\.css">/);
    assert.match(content, /<link rel="stylesheet" href="\/jxl\/docs\/docs\.css">/);
    assert.match(content, /<script src="\/jxl\/docs\/docs\.js" defer><\/script>/);
    const prose = content
      .replace(/<(pre|code|script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/\{[^{}<>\n]*\}/g, ' ')
      .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, ' ')
      .replace(/<\/?[A-Za-z][^<>]*>/g, ' ');
    assert.doesNotMatch(prose, /;/, `${name} has zero semicolons in prose`);
  }
});

test('serveJxlDocs routing: 308 redirect, static assets, HTML, HEAD, ETag 304, 404, 405', async () => {
  resetDocsRuntimeCache();
  const versions = new Map([['8.5.0', makePackageFiles('8.5.0')]]);
  const {fetcher} = makeUpstream({versions, latest: '8.5.0'});
  const cache = makeMemoryCache();
  const env = {ASSETS: {fetch: async req => new URL(req.url).pathname === '/404.html' ? new Response('<h1>Custom 404</h1>', {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}}) : new Response('', {status: 404})}};
  const opts = {fetcher, cache, now: () => 1_000_000};

  const redir = await serveJxlDocs(new Request('https://rapier.website/jxl/docs?q=1'), env, null, opts);
  assert.equal(redir.status, 308);
  assert.equal(redir.headers.get('location'), 'https://rapier.website/jxl/docs/?q=1');

  const css = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/docs.css'), env, null, opts);
  assert.equal(css.status, 200);
  assert.equal(await css.text(), DOCS_CSS);
  const css304 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/docs.css', {headers: {'if-none-match': css.headers.get('etag')}}), env, null, opts);
  assert.equal(css304.status, 304);

  const js = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/docs.js'), env, null, opts);
  assert.equal(js.status, 200);
  assert.equal(await js.text(), DOCS_JS);

  const idx = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), env, null, opts);
  assert.equal(idx.status, 200);
  assert.equal(idx.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.match(idx.headers.get('content-security-policy') || '', /font-src data:/);
  const idxHtml = await idx.text();
  assert.match(idxHtml, /Version 8\.5\.0\./);

  const head = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {method: 'HEAD'}), env, null, opts);
  assert.equal(head.status, 200);
  assert.equal(head.body, null);

  const idx304 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {headers: {'if-none-match': idx.headers.get('etag')}}), env, null, opts);
  assert.equal(idx304.status, 304);

  for (const badPath of ['/jxl/docs/no-such-page.html', '/jxl/docs/nested/page.html', '/jxl/docs/not-html.txt']) {
    const miss = await serveJxlDocs(new Request('https://rapier.website' + badPath), env, null, opts);
    assert.equal(miss.status, 404, badPath);
    assert.match(await miss.text(), /Custom 404/);
  }

  const linked = [...idxHtml.matchAll(/href="([a-z0-9-]+(?:\/[a-z0-9-]+)*)\.html"/g)].map(match => match[1]);
  assert.ok(linked.some(slug => slug.includes('/')), 'the index links a two-part page');
  for (const slug of linked) {
    const page = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/' + slug + '.html'), env, null, opts);
    assert.equal(page.status, 200, slug + '.html');
  }

  const post = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {method: 'POST'}), env, null, opts);
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');

  const doorRedir = await worker.fetch(new Request('https://rapier.website/jxl/docs'), env);
  assert.equal(doorRedir.status, 308);
  const doorCss = await worker.fetch(new Request('https://rapier.website/jxl/docs/docs.css'), env);
  assert.equal(doorCss.status, 200);
});

test('automatic discovery of future exports and seamless version rollover', async () => {
  resetDocsRuntimeCache();
  let current = '8.5.0';
  const v850 = makePackageFiles('8.5.0');
  const v900 = makePackageFiles('9.0.0');
  const pkg900 = JSON.parse(v900.get('package.json'));
  pkg900.exports['./future-entry'] = {types: './types/future-entry.d.mts', import: './dist/future-entry.mjs'};
  v900.set('package.json', JSON.stringify(pkg900));
  v900.set('types/future-entry.d.mts', '/** Encodes future formats cleanly. */\nexport declare function futureEncode(input: Uint8Array): Promise<Uint8Array>;\n');
  const versions = new Map([['8.5.0', v850], ['9.0.0', v900]]);
  const {fetcher, calls} = makeUpstream({versions, latest: () => current});
  const cache = makeMemoryCache();
  let clock = 10_000;

  const r1 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), null, null, {fetcher, cache, now: () => clock});
  assert.equal(r1.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.match(await r1.text(), /Version 8\.5\.0\./);

  const callsAfterWarm = calls.length;
  clock += 10_000;
  const t0 = performance.now();
  const r2 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {headers: {'cache-control': 'no-cache'}}), null, null, {fetcher, cache, now: () => clock});
  const cachedMs = performance.now() - t0;
  assert.equal(calls.length, callsAfterWarm, 'no upstream call within freshMs');
  assert.equal(r2.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.ok(cachedMs < 50, `cached answer took ${cachedMs.toFixed(2)} ms`);

  resetDocsRuntimeCache();
  const r3 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), null, null, {fetcher, cache, now: () => clock});
  assert.equal(calls.length, callsAfterWarm, 'cold isolate reads from Cache API with 0 upstream fetches');
  assert.equal(r3.headers.get('x-jxl-docs-version'), '8.5.0');

  current = '9.0.0';
  clock += 3_000;
  const r4 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {headers: {pragma: 'no-cache'}}), null, null, {fetcher, cache, now: () => clock});
  assert.equal(r4.headers.get('x-jxl-docs-version'), '9.0.0');
  const html900 = await r4.text();
  assert.match(html900, /Version 9\.0\.0\./);
  assert.match(html900, /future-entry\.html/);

  const futurePage = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/future-entry.html'), null, null, {fetcher, cache, now: () => clock});
  assert.equal(futurePage.status, 200);
  const futureHtml = await futurePage.text();
  assert.match(futureHtml, /<h1>jpegxl\/future-entry<\/h1>/);
  assert.match(futureHtml, /futureEncode/);
});

test('outage resilience: npm fallback, jsDelivr fallback, stale-on-outage, and cold 503', async () => {
  resetDocsRuntimeCache();
  const v850 = makePackageFiles('8.5.0');
  const versions = new Map([['8.5.0', v850]]);
  const cache = makeMemoryCache();

  const up1 = makeUpstream({versions, latest: '8.5.0', failNpm: true, failJsdelivrFiles: true});
  const ok = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), null, null, {fetcher: up1.fetcher, cache, now: () => 1_000});
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.match(await ok.text(), /Version 8\.5\.0\./);

  const up2 = makeUpstream({versions, latest: '8.5.0', failNpm: true, failJsdelivrMeta: true});
  const degraded = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), null, null, {fetcher: up2.fetcher, cache, now: () => 200_000});
  assert.equal(degraded.status, 200);
  assert.equal(degraded.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.equal(degraded.headers.get('cache-control'), 'no-store');

  const up3 = makeUpstream({versions, latest: '9.0.0', failJsdelivrFiles: true, failGithubFiles: true});
  const stale = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/', {headers: {'if-none-match': ok.headers.get('etag') || '*'}}), null, null, {fetcher: up3.fetcher, cache, now: () => 400_000});
  assert.equal(stale.status, 200);
  assert.equal(stale.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.equal(stale.headers.get('x-jxl-docs-renderer'), DOCS_RENDERER_REV);
  assert.equal(stale.headers.get('x-jxl-docs-stale'), '1');
  assert.equal(stale.headers.get('cache-control'), 'no-store');
  assert.equal(stale.headers.get('etag'), null);

  resetDocsRuntimeCache();
  const cold503 = await serveJxlDocs(new Request('https://rapier.website/jxl/docs/'), null, null, {
    fetcher: up2.fetcher,
    cache: makeMemoryCache(),
    now: () => 500_000,
  });
  assert.equal(cold503.status, 503);
  assert.equal(cold503.headers.get('retry-after'), '30');
  assert.equal(cold503.headers.get('cache-control'), 'no-store');
});

test('renderer source digest, byte-derived asset ETags, and SHA-256 match node:crypto', () => {
  for (const sample of ['', 'abc', 'utf8 ✓ ' + 'x'.repeat(200), DOCS_CSS, DOCS_JS]) {
    assert.equal(sha256Hex(sample), createHash('sha256').update(sample).digest('hex'));
  }
  const source = readFileSync(join(repo, 'jxl-docs-server.js'), 'utf8');
  const check = verifyRendererSourceHash(source);
  assert.equal(check.ok, true, `DOCS_TEMPLATE_HASH is ${check.expected}, expected ${check.actual}`);
  assert.equal(DOCS_CSS_ETAG, `"jxl-docs-css-${createHash('sha256').update(DOCS_CSS).digest('hex').slice(0, 16)}"`);
  assert.equal(DOCS_JS_ETAG, `"jxl-docs-js-${createHash('sha256').update(DOCS_JS).digest('hex').slice(0, 16)}"`);
  assert.notEqual(computeDocsRendererRev({css: DOCS_CSS + '/* edited */\n'}), DOCS_RENDERER_REV);
  assert.notEqual(computeDocsRendererRev({js: DOCS_JS + '// edited\n'}), DOCS_RENDERER_REV);
});

test('two-handler shared-cache test: renderer deploy at same jpegxl version never serves old HTML or 304s, and cross-renderer fallback serves stale with no 304', async () => {
  const v850 = makePackageFiles('8.5.0');
  const versions = new Map([['8.5.0', v850]]);
  const sharedCache = makeMemoryCache();
  const up = makeUpstream({versions, latest: '8.5.0'});

  const handlerA = createJxlDocsHandler();
  const cssB = DOCS_CSS + '/* renderer-b */\n';
  const jsB = DOCS_JS + '// renderer-b\n';
  const handlerB = createJxlDocsHandler({
    templateHash: 'bbbbbbbbbbbbbbbb',
    css: cssB,
    js: jsB,
    renderPage: async (ctx, slug) => {
      const base = await renderDocPage(ctx, slug);
      return base && {...base, html: base.html.replace('</main>', '<p class="meta">Renderer B</p></main>')};
    },
  });
  assert.notEqual(handlerB.rendererRev, handlerA.rendererRev);
  assert.notEqual(handlerB.cssEtag, handlerA.cssEtag);
  assert.notEqual(handlerB.jsEtag, handlerA.jsEtag);

  const idxA = await handlerA.serve(new Request('https://rapier.website/jxl/docs/'), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 10_000});
  assert.equal(idxA.status, 200);
  const etagIdxA = idxA.headers.get('etag');
  assert.equal(idxA.headers.get('x-jxl-docs-renderer'), handlerA.rendererRev);
  assert.equal(etagIdxA, `"jxl-docs-8.5.0-${handlerA.rendererRev}-index"`);
  const htmlA = await idxA.text();
  assert.doesNotMatch(htmlA, /Renderer B/);

  const idxA304 = await handlerA.serve(new Request('https://rapier.website/jxl/docs/', {headers: {'if-none-match': etagIdxA}}), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 11_000});
  assert.equal(idxA304.status, 304);

  const cssA = await handlerA.serve(new Request('https://rapier.website/jxl/docs/docs.css'), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 11_000});
  const etagCssA = cssA.headers.get('etag');
  const jsA = await handlerA.serve(new Request('https://rapier.website/jxl/docs/docs.js'), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 11_000});
  const etagJsA = jsA.headers.get('etag');
  assert.equal(etagCssA, handlerA.cssEtag);
  assert.equal(etagJsA, handlerA.jsEtag);

  const errA = await handlerA.serve(new Request('https://rapier.website/jxl/docs/errors.html'), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 11_000});
  assert.equal(errA.status, 200);
  const etagErrA = errA.headers.get('etag');
  const errHtmlA = await errA.text();

  const idxB = await handlerB.serve(new Request('https://rapier.website/jxl/docs/', {headers: {'if-none-match': etagIdxA}}), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 12_000});
  assert.equal(idxB.status, 200, 'new renderer must not 304 an old renderer ETag');
  assert.equal(idxB.headers.get('x-jxl-docs-renderer'), handlerB.rendererRev);
  assert.equal(idxB.headers.get('x-jxl-docs-stale'), null);
  const etagIdxB = idxB.headers.get('etag');
  assert.equal(etagIdxB, `"jxl-docs-8.5.0-${handlerB.rendererRev}-index"`);
  assert.notEqual(etagIdxB, etagIdxA);
  assert.match(await idxB.text(), /Renderer B/, 'new renderer must render fresh HTML instead of serving old cached page');

  const idxB304 = await handlerB.serve(new Request('https://rapier.website/jxl/docs/', {headers: {'if-none-match': `"other", W/${etagIdxB}`}}), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 13_000});
  assert.equal(idxB304.status, 304);

  const cssBRes = await handlerB.serve(new Request('https://rapier.website/jxl/docs/docs.css', {headers: {'if-none-match': etagCssA}}), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 13_000});
  assert.equal(cssBRes.status, 200);
  assert.equal(cssBRes.headers.get('etag'), handlerB.cssEtag);
  assert.equal(cssBRes.headers.get('x-jxl-docs-renderer'), handlerB.rendererRev);
  assert.equal(await cssBRes.text(), cssB);

  const jsBRes = await handlerB.serve(new Request('https://rapier.website/jxl/docs/docs.js', {headers: {'if-none-match': etagJsA}}), null, null, {fetcher: up.fetcher, cache: sharedCache, now: () => 13_000});
  assert.equal(jsBRes.status, 200);
  assert.equal(jsBRes.headers.get('etag'), handlerB.jsEtag);
  assert.equal(jsBRes.headers.get('x-jxl-docs-renderer'), handlerB.rendererRev);
  assert.equal(await jsBRes.text(), jsB);

  for (const key of [...sharedCache.store.keys()]) {
    if (key.includes('/__jxl_docs_cache/v/')) sharedCache.store.delete(key);
  }
  const down = makeUpstream({versions, latest: '8.5.0', failNpm: true, failJsdelivrMeta: true, failJsdelivrFiles: true, failGithubFiles: true});
  const staleByOldEtag = await handlerB.serve(
    new Request('https://rapier.website/jxl/docs/errors.html', {headers: {'if-none-match': etagErrA}}),
    null,
    null,
    {fetcher: down.fetcher, cache: sharedCache, now: () => 14_000},
  );
  assert.equal(staleByOldEtag.status, 200, 'cross-renderer fallback must never 304 on old ETag');
  assert.equal(staleByOldEtag.headers.get('x-jxl-docs-stale'), '1');
  assert.equal(staleByOldEtag.headers.get('cache-control'), 'no-store');
  assert.equal(staleByOldEtag.headers.get('x-jxl-docs-version'), '8.5.0');
  assert.equal(staleByOldEtag.headers.get('x-jxl-docs-renderer'), handlerA.rendererRev);
  assert.equal(staleByOldEtag.headers.get('etag'), null, 'stale fallback omits ETag');
  assert.equal(await staleByOldEtag.text(), errHtmlA);

  const staleByNewEtag = await handlerB.serve(
    new Request('https://rapier.website/jxl/docs/errors.html', {headers: {'if-none-match': `"jxl-docs-8.5.0-${handlerB.rendererRev}-errors", *`}}),
    null,
    null,
    {fetcher: down.fetcher, cache: sharedCache, now: () => 15_000},
  );
  assert.equal(staleByNewEtag.status, 200, 'cross-renderer fallback must never 304 on new ETag or wildcard');
  assert.equal(staleByNewEtag.headers.get('x-jxl-docs-stale'), '1');
  assert.equal(staleByNewEtag.headers.get('x-jxl-docs-renderer'), handlerA.rendererRev);
});

test('docSlugs covers every package export cleanly', async () => {
  const pkgFiles = makePackageFiles('8.5.0');
  const ctx = await createDocsContext({readText: async rel => pkgFiles.get(rel) ?? null});
  const slugs = docSlugs(ctx);
  assert.equal(slugs[0], 'index');
  assert.ok(slugs.includes('rapier'));
  assert.ok(slugs.includes('cli') && slugs.includes('emdash') && slugs.includes('options') && slugs.includes('formats') && slugs.includes('errors'));
  assert.equal(typeof buildPages, 'function');
  assert.equal(typeof buildPage, 'function');
});
