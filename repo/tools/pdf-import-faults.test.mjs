import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {deflateSync} from 'node:zlib';
import {existsSync} from 'node:fs';
import {mkdtemp, rm, readFile, writeFile, stat, readdir, copyFile, mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, dirname, extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {importMarkdown} from './probes/docx-roundtrip-dom.mjs';
import {DOCX_FONTS} from '../shell/fonts/docx-fonts.mjs';

Promise.try ||= (fn, ...args) => new Promise(r => r(fn(...args)));
Uint8Array.prototype.toHex ||= function() { return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('hex'); };
Uint8Array.prototype.toBase64 ||= function() { return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64'); };
Uint8Array.fromHex ||= hex => new Uint8Array(Buffer.from(hex, 'hex'));
Uint8Array.fromBase64 ||= b64 => new Uint8Array(Buffer.from(b64, 'base64'));
for (const C of [Map, WeakMap]) {
  C.prototype.getOrInsert ||= function(k, v) { if (!this.has(k)) this.set(k, v); return this.get(k); };
  C.prototype.getOrInsertComputed ||= function(k, fn) { if (!this.has(k)) this.set(k, fn(k)); return this.get(k); };
}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const FIXTURE_DIR = resolve(HERE, 'fixtures/pdf-import-faults');

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = buf => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const pngChunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};
const encodePng = (w, h, rgba) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (1 + w * 4) + 1);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
};

globalThis.OffscreenCanvas ||= class {
  constructor(w, h) { this.width = w; this.height = h; this._data = new Uint8ClampedArray(Math.max(1, w * h * 4)); }
  getContext(kind) {
    if (kind !== '2d') return null;
    const self = this;
    return {
      createImageData: (w, h) => ({width: w, height: h, data: new Uint8ClampedArray(w * h * 4)}),
      putImageData: img => { self._data = new Uint8ClampedArray(img.data); },
      getImageData: (_x, _y, w, h) => ({width: w, height: h, data: self._data.length === w * h * 4 ? self._data : new Uint8ClampedArray(w * h * 4)}),
      drawImage() {},
    };
  }
  async convertToBlob() { return new Blob([encodePng(this.width, this.height, this._data)], {type: 'image/png'}); }
};

let pdfjsStageDir = null, pdfjsApi = null;

async function getPdfjsApi() {
  if (pdfjsApi) return pdfjsApi;
  if (process.env.RAPIER_PDFJS && existsSync(process.env.RAPIER_PDFJS)) {
    pdfjsApi = await import(pathToFileURL(resolve(process.env.RAPIER_PDFJS)).href);
    return pdfjsApi;
  }
  pdfjsStageDir = await mkdtemp(join(tmpdir(), 'rapier-pdfjs-'));
  await mkdir(join(pdfjsStageDir, 'build'), {recursive: true});
  await copyFile(resolve(REPO, 'dist/plugin-cache/rapier-pdf-build-pdf.mjs'), join(pdfjsStageDir, 'build/pdf.mjs'));
  await copyFile(resolve(REPO, 'dist/plugin-cache/rapier-pdf-build-pdf.worker.mjs'), join(pdfjsStageDir, 'build/pdf.worker.mjs'));
  pdfjsApi = await import(pathToFileURL(join(pdfjsStageDir, 'build/pdf.mjs')).href);
  return pdfjsApi;
}

async function importPdfPagesToMarkdown(pdfBytes) {
  const api = await getPdfjsApi();
  const {readPdf} = await import(pathToFileURL(resolve(REPO, 'interchange/pdf-reader.mjs')).href + '?t=' + Date.now());
  let count = 0;
  const plugin = {
    async createSession() {
      return {api, options: {isEvalSupported: false}, failure: new Promise(() => {}), close() {}};
    },
  };
  const out = await readPdf(new Blob([pdfBytes], {type: 'application/pdf'}), {
    mode: 'text',
    embedImage: async () => 'pic-' + (++count),
  }, plugin);
  return {markdown: importMarkdown(out.html), html: out.html, pics: count};
}

function findChromeBinary() {
  for (const candidate of [process.env.RAPIER_CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

async function exportRapierMarkdownBatchToPdf(markdownList) {
  const chromeBin = findChromeBinary();
  assert.ok(chromeBin, 'Chrome or Chromium binary required for print export round-trip');
  const profileDir = await mkdtemp(join(tmpdir(), 'rapier-print-cdp-'));
  const proc = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-crash-reporter',
    '--disable-breakpad',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--use-mock-keychain',
    '--disable-field-trial-config',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'about:blank',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {...process.env, HOME: profileDir, XDG_CONFIG_HOME: profileDir, XDG_CACHE_HOME: profileDir},
  });
  const killProc = () => { try { proc.kill('SIGKILL'); } catch (_) {} };
  process.on('exit', killProc);
  try {
    let stderr = '';
    const wsUrl = await new Promise((ok, no) => {
      const timer = setTimeout(() => no(new Error('Chromium startup timeout: ' + stderr)), 20000);
      proc.stderr.on('data', chunk => {
        stderr += chunk.toString();
        const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(timer); ok(m[1]); }
      });
      proc.on('exit', code => { clearTimeout(timer); no(new Error('Chromium exited ' + code + ': ' + stderr)); });
    });
    const httpBase = wsUrl.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
    const connectWs = async url => {
      const ws = new WebSocket(url);
      await new Promise((ok, no) => {
        ws.addEventListener('open', ok, {once: true});
        ws.addEventListener('error', e => no(e.error || new Error('WebSocket failed')), {once: true});
      });
      let nextId = 0;
      const pending = new Map(), listeners = new Map();
      ws.addEventListener('message', ev => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id) {
          const entry = pending.get(msg.id);
          if (entry) {
            pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
            else entry.resolve(msg.result);
          }
        } else if (msg.method) {
          for (const fn of listeners.get(msg.method) || []) fn(msg.params);
        }
      });
      return {
        send(method, params = {}) {
          const id = ++nextId;
          return new Promise((res, rej) => { pending.set(id, {resolve: res, reject: rej}); ws.send(JSON.stringify({id, method, params})); });
        },
        on(method, fn) { if (!listeners.has(method)) listeners.set(method, []); listeners.get(method).push(fn); },
        close() { try { ws.close(); } catch (_) {} },
      };
    };
    const origin = 'https://rapier-pdf.invalid';
    const mime = {'.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf'};
    const browserCdp = await connectWs(wsUrl);
    await browserCdp.send('Fetch.enable', {patterns: [{urlPattern: '*'}]});
    browserCdp.on('Fetch.requestPaused', async params => {
      try {
        const url = new URL(params.request.url);
        if (url.origin !== origin) { await browserCdp.send('Fetch.failRequest', {requestId: params.requestId, errorReason: 'BlockedByClient'}); return; }
        const pathname = decodeURIComponent(url.pathname);
        if (pathname === '/blank.html') {
          await browserCdp.send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{name: 'content-type', value: 'text/html; charset=utf-8'}],
            body: Buffer.from('<!doctype html><meta charset="utf-8"><title>pdf</title><body></body>').toString('base64'),
          });
          return;
        }
        const target = resolve(REPO, pathname.replace(/^\/+/, ''));
        if (!target.startsWith(REPO + '/') || !existsSync(target)) {
          await browserCdp.send('Fetch.fulfillRequest', {requestId: params.requestId, responseCode: 404, responseHeaders: [{name: 'content-type', value: 'text/plain'}], body: ''});
          return;
        }
        const bytes = await readFile(target);
        await browserCdp.send('Fetch.fulfillRequest', {
          requestId: params.requestId,
          responseCode: 200,
          responseHeaders: [{name: 'content-type', value: mime[extname(target)] || 'application/octet-stream'}],
          body: bytes.toString('base64'),
        });
      } catch (_) {
        try { await browserCdp.send('Fetch.failRequest', {requestId: params.requestId, errorReason: 'Failed'}); } catch (_) {}
      }
    });
    const created = await (await fetch(httpBase + '/json/new?about:blank', {method: 'PUT'})).json();
    const pageCdp = await connectWs(created.webSocketDebuggerUrl);
    await pageCdp.send('Page.enable');
    await pageCdp.send('Runtime.enable');
    await pageCdp.send('Page.setBypassCSP', {enabled: true});
    const loaded = new Promise(ok => { pageCdp.on('Page.loadEventFired', () => ok()); setTimeout(ok, 10000); });
    await pageCdp.send('Page.navigate', {url: origin + '/blank.html'});
    await loaded;

    const fonts = DOCX_FONTS.map(f => ({
      family: f.family,
      weight: f.weight,
      style: f.style,
      data: Buffer.from(f.read()).toString('base64'),
    }));

    const fn = async ({fonts, markdownList}) => {
      const {createMarkdownRenderer} = await import('/kit/render-markdown.mjs');
      const {renderMath} = await import('/math/api.js');
      const {mathToMathML} = await import('/math/semantic-api.js');
      const mdSpec = await import('/agent/markdown-spec.mjs');
      const reading = await import('/spec/html-reading.mjs');
      const mdLayout = await import('/layout/markdown.mjs');
      const assets = await import('/images/assets.mjs');
      const renderSanitize = await import('/kit/render-sanitize.mjs');
      const colourMath = await import('/editor/colour-math.mjs');
      const wiki = await import('/kit/wiki.mjs');
      const markdownitMod = await import('/agent/vendor/markdownit.mjs');
      const {markdownPlugins} = await import('/agent/markdown-plugins.mjs');
      const {createPrintRenderer} = await import('/kit/render-print.mjs?t=' + Date.now());
      const {createRenderStyles} = await import('/kit/render-styles.mjs');
      const {collectPdfGlyphs} = await import('/kit/pdf-glyphs.mjs');
      const {parseWill} = await import('/agent/will.mjs');
      const exportFonts = await import('/editor/export-fonts.mjs');

      Object.assign(globalThis, {
        RapierMarkdownSpec: {...reading, ...mdSpec},
        RapierMarkdownLayout: mdLayout,
        RapierImageAssets: assets,
        RapierRenderSanitizer: renderSanitize,
        RapierExportFonts: exportFonts,
        markdownit: markdownitMod.default,
        ...markdownPlugins,
      });

      const mdRenderer = createMarkdownRenderer({
        window,
        document,
        globalThis,
        Node,
        NodeFilter,
        Element,
        HTMLElement,
        RapierMarkdownSpec: globalThis.RapierMarkdownSpec,
        RapierMarkdownLayout: mdLayout,
        RapierImageAssets: assets,
        RapierRenderSanitizer: renderSanitize,
        ...colourMath,
        _rapierDeriveDarkColorCache: new Map(),
        _rapierRenderedAnchorOriginalIds: new WeakMap(),
        RAPIER_RENDERED_HEADING_SELECTOR: 'h1,h2,h3,h4,h5,h6',
        _rapierDormantHeadings: (root, selector) => Array.from(root.querySelectorAll(selector)),
        _rapierBidiStrong: () => null,
        RAPIER_MARKDOWN_SPEC: mdSpec.RAPIER_MARKDOWN_SPEC,
        RAPIER_HIGHLIGHT_COLORS: mdSpec.RAPIER_HIGHLIGHT_COLORS,
        RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(Object.entries(mdSpec.RAPIER_HIGHLIGHT_COLORS).map(([n, m]) => [m, n])),
        _rapierApplyMarkdownSpec: mdSpec.applyMarkdownSpec,
        _rapierInstallMarkdownMath: mdSpec.installMarkdownMath,
        _rapierSplitOpeningFrontmatter: mdSpec.splitOpeningFrontmatter,
        _rapierSourceCharEscaped: mdSpec.sourceCharEscaped,
        _rapierProviders: {
          math: {
            status: 'ready',
            renderToString: (tex, opts) => renderMath(tex, opts).svg,
            renderWithMathML: (tex, opts) => ({svg: renderMath(tex, opts).svg, semantics: {mathml: mathToMathML(tex, opts).mathml}, errors: []}),
          },
        },
        _rapierUiMath: {request() {}},
        _rapierRemoteContent: {allowed: false},
        _rapierPlainLayout: () => false,
        darkPaper: () => false,
        installWikiParser: wiki.installWikiParser,
        wikiAddress: wiki.wikiAddress,
        sanitizeRapierHtml: v => v,
        escapeRapierHtmlText: t => String(t).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c])),
      });
      mdRenderer.initMarkdownIt();

      const styles = createRenderStyles({_rapierArtifactAccent: () => '#111111', _rapierStyleText: () => ''});
      const fontCss = fonts.map(f =>
        `@font-face{font-family:"${f.family}";font-weight:${f.weight};font-style:normal;src:url("data:font/ttf;base64,${f.data}")}`
      ).join('\n');
      const css = styles._rapierArtifactPrintCss() + '\n' + styles._rapierDocumentPrintCss('') +
        '\nmain.md-render{font-family:"Geist",sans-serif;font-size:14.6667px;line-height:1.5}code,pre{font-family:"Geist Mono",monospace}strong,th,h1,h2,h3,h4,h5,h6{font-weight:560}h1{font-size:34px}h2{font-size:25px}h3{font-size:20px}h4{font-size:17px}h5{font-size:15.5px}h6{font-size:14.6667px}p.rapier-table-caption,p.rapier-figure-caption{font-style:italic;font-size:14px}';
      const print = createPrintRenderer({Node, crypto, document, globalThis, _rapierWillParse: parseWill, collectPdfGlyphs});

      const results = [];
      for (const canonical of markdownList) {
        const bodyHtml = mdRenderer.parser().render(canonical, {});
        const holder = document.createElement('div');
        holder.innerHTML = `<div class="rapier-print-root"><main class="rapier-page md-render" data-md-theme="light">${bodyHtml}</main></div>`;
        const mainEl = holder.querySelector('main');
        mdRenderer._rapierMarkTableCaptions(mainEl);
        mdRenderer._rapierMarkFigureCaptions(mainEl);
        const made = await print._rapierWritePrintPdf({
          root: holder.firstElementChild,
          css,
          fontCss,
          canonical,
          bom: false,
          filename: 'roundtrip.md',
          title: 'Roundtrip',
        }, {
          capture: async (_node, opts) => {
            const w = Math.max(1, Math.ceil(opts?.width || 64)), h = Math.max(1, Math.ceil(opts?.height || 32));
            return {width: w, height: h, rgba: new Uint8Array(w * h * 4)};
          },
          film: async () => ({
            raster: async ({width, height}) => ({width, height, rgb: new Uint8Array(width * height * 3).fill(255)}),
            close() {},
          }),
        });
        let bin = '';
        for (let i = 0; i < made.bytes.length; i += 16384) bin += String.fromCharCode(...made.bytes.subarray(i, i + 16384));
        results.push(btoa(bin));
      }
      return results;
    };

    const evalRes = await pageCdp.send('Runtime.evaluate', {
      expression: `(${fn.toString()})(${JSON.stringify({fonts, markdownList})})`,
      awaitPromise: true,
      returnByValue: true,
    });
    pageCdp.close();
    browserCdp.close();
    if (evalRes.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text || 'Export evaluation failed');
    }
    return evalRes.result.value.map(b64 => new Uint8Array(Buffer.from(b64, 'base64')));
  } finally {
    process.off('exit', killProc);
    killProc();
    await new Promise(r => setTimeout(r, 80));
    await rm(profileDir, {recursive: true, force: true}).catch(() => {});
  }
}

test.after(async () => {
  if (pdfjsStageDir) await rm(pdfjsStageDir, {recursive: true, force: true}).catch(() => {});
});

test('1. untagged tables with cells over 48 chars and 7 words import as Markdown tables', async () => {
  const bytes = await readFile(resolve(FIXTURE_DIR, '01-untagged-table.pdf'));
  const {markdown} = await importPdfPagesToMarkdown(bytes);
  const expected = [
    '# Equipment Maintenance Schedule',
    '',
    'The quarterly maintenance review covers the primary station hardware and records every required service action for the engineering crew on duty.',
    '',
    '| Subsystem | Inspection Notes |',
    '| --- | --- |',
    '| Primary coolant pump | Replace the worn intake gasket before winter pressure testing begins on site |',
    '| Backup battery array | Verify float voltage across all twelve cells during the monthly load check |',
    '',
    'All completed checks are logged in the station register at shift handover.',
  ].join('\n');
  assert.equal(markdown, expected);
});

test('2. listMarker bullets are preserved before heading rules and merge small bullet glyphs', async () => {
  const bytes = await readFile(resolve(FIXTURE_DIR, '02-bullets.pdf'));
  const {markdown} = await importPdfPagesToMarkdown(bytes);
  const expected = [
    '# Field Checklist',
    '',
    'Follow these steps during the morning walkdown of the pumping station before opening the main bypass line or starting the auxiliary feed pump.',
    '',
    '- **Verify valve clearance before startup**',
    '- **Record manifold pressure every hour**',
    '- Check sight glass level after warmup',
  ].join('\n');
  assert.equal(markdown, expected);
});

test('3. tagged two-column page with pictures sorts reading order and splices extra items by column', async () => {
  const bytes = await readFile(resolve(FIXTURE_DIR, '03-reading-order-pictures.pdf'));
  const {markdown} = await importPdfPagesToMarkdown(bytes);
  const expected = [
    '## Left Column',
    '',
    'First left paragraph introduces the intake stage and settles the left column cleanly.',
    '',
    '![Intake stage][pic-1]',
    '',
    'Second left paragraph follows the left diagram before reading moves right.',
    '',
    '## Right Column',
    '',
    'First right paragraph starts at the top of column two beside the left heading.',
    '',
    '![][pic-2]',
    '',
    'Second right paragraph finishes column two beneath the right picture.',
  ].join('\n');
  assert.equal(markdown, expected);
});

test('4. untagged bold headings and run-in bold headings at body size become Markdown headings', async () => {
  const bytes = await readFile(resolve(FIXTURE_DIR, '04-headings.pdf'));
  const {markdown} = await importPdfPagesToMarkdown(bytes);
  const expected = [
    '# Station Manual',
    '',
    'The manual describes daily operation of the cooling loop and emergency procedures for every watch engineer assigned to the central plant.',
    '',
    '## Cooling Circuit',
    '',
    '### Valve Alignment',
    '',
    'Open the bypass valve slowly until the gauge settles at nominal pressure.',
    '',
    '### Emergency Shutdown',
    '',
    'Close the main breaker immediately and record the fault code in the shift register before restarting any auxiliary pump.',
  ].join('\n');
  assert.equal(markdown, expected);
});

test('5. tagged Caption elements on Figure and Table import as Rapier captions', async () => {
  const bytes = await readFile(resolve(FIXTURE_DIR, '05-captions.pdf'));
  const {markdown} = await importPdfPagesToMarkdown(bytes);
  const expected = [
    '# Flow Summary',
    '',
    '![Manifold][pic-1]',
    '',
    'Figure: Intake manifold layout.',
    '',
    '| Quarter | Liters |',
    '| --- | ---: |',
    '| Q3 | 412 |',
    '',
    'Table: Quarterly flow measurements.',
  ].join('\n');
  assert.equal(markdown, expected);
});

test('6. math writer preserves dollar delimiters and Rapier PDF round-trips all cases from page content', async () => {
  const mathFixturePath = resolve(FIXTURE_DIR, '06-math.pdf');
  const mathMd = [
    '# Equations and Structure',
    '',
    'Inline energy $E = mc^2$ and fraction $\\frac{1}{1+x}$ stay math.',
    '',
    '$$a^2 + b^2 = c^2$$',
  ].join('\n');
  const fullRoundtripMd = [
    '# System Report',
    '',
    '#### Fourth Level',
    '',
    '##### Fifth Level',
    '',
    '###### Sixth Level',
    '',
    '- First checklist item',
    '- Second checklist item',
    '',
    '| Component | Operational Notes |',
    '| --- | --- |',
    '| Primary pump | Inspect the intake manifold gasket before winter pressure testing begins on site |',
    '',
    'Table: Annual pump inspection summary.',
    '',
    'Rate formula $r = \\frac{k}{1+t}$ applies throughout.',
    '',
    '$$\\sum_{i=1}^n x_i = S$$',
  ].join('\n');

  const [mathPdf, fullPdf] = await exportRapierMarkdownBatchToPdf([mathMd + '\n', fullRoundtripMd + '\n']);
  await writeFile(mathFixturePath, mathPdf);

  const rereadMath = await importPdfPagesToMarkdown(mathPdf);
  assert.equal(rereadMath.markdown, mathMd);

  const rereadFull = await importPdfPagesToMarkdown(fullPdf);
  assert.equal(rereadFull.markdown, fullRoundtripMd);

  const names = (await readdir(FIXTURE_DIR)).filter(n => n.endsWith('.pdf'));
  let totalBytes = 0;
  for (const name of names) totalBytes += (await stat(resolve(FIXTURE_DIR, name))).size;
  assert.equal(names.length, 6);
  assert.ok(totalBytes > 0 && totalBytes < 400 * 1024, 'fixtures must stay under 400 KB together: ' + totalBytes);
});
