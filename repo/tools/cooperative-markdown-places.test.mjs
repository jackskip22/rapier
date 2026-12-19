import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {JSDOM} from './node_modules/jsdom/lib/api.js';
import * as mdSpec from '../agent/markdown-spec.mjs';
import * as mdLayout from '../layout/markdown.mjs';
import * as assets from '../images/assets.mjs';
import * as colourMath from '../editor/colour-math.mjs';
import * as renderSanitizerMod from '../kit/render-sanitize.mjs';
import * as renderMarkdownMod from '../kit/render-markdown.mjs';
import markdownit from '../agent/vendor/markdownit.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';

function makeRenderer() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: 'https://rapier.invalid/'});
  const {window} = dom;
  const {document} = window;
  Object.assign(window, {
    ...colourMath,
    RapierImageAssets: assets,
    RapierMarkdownLayout: mdLayout,
  });
  const DOMPurify = {
    cfg: {},
    setConfig(c) { this.cfg = c || {}; },
    addHook() {},
    removeHook() {},
    sanitize(dirty) {
      if (this.cfg.RETURN_DOM_FRAGMENT) {
        const d = new window.DOMParser().parseFromString('<!doctype html><html><body>' + String(dirty ?? '') + '</body></html>', 'text/html');
        const frag = d.createDocumentFragment();
        while (d.body.firstChild) frag.appendChild(d.body.firstChild);
        return frag;
      }
      return String(dirty ?? '');
    },
  };
  const sanitizer = renderSanitizerMod.createRenderSanitizer({
    CSSStyleSheet: window.CSSStyleSheet,
    DOMPurify,
    RAPIER_RASTER_DATA_URL_RE: /^data:image\/(?:png|jpeg|webp|gif|bmp|avif|jxl);base64,/i,
    URL: window.URL,
    _rapierCssDeclaration: () => null,
    _rapierDropRemoteDeclarations: () => '',
    _rapierRemoteContent: {allowed: false},
    _rapierRuleDescriptorIsRemote: () => false,
    _rapierSanitizeRuntime: {chromeIds: null},
    document,
    globalThis: window,
    location: window.location,
  });
  const renderer = renderMarkdownMod.createMarkdownRenderer({
    Node: window.Node,
    document,
    window: {markdownit, ...markdownPlugins},
    globalThis: window,
    RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(Object.entries(mdSpec.RAPIER_HIGHLIGHT_COLORS).map(([c, m]) => [m, c])),
    RAPIER_MARKDOWN_SPEC: mdSpec.RAPIER_MARKDOWN_SPEC,
    RAPIER_RENDERED_HEADING_SELECTOR: 'h1,h2,h3,h4,h5,h6',
    _rapierApplyMarkdownSpec: mdSpec.applyMarkdownSpec,
    _rapierChromeOwnsId: sanitizer._rapierChromeOwnsId,
    _rapierDeriveDarkColor: c => c,
    _rapierDormantHeadings: () => [],
    _rapierEmbedAssetSource: () => null,
    _rapierHeadingSlugBase: s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    _rapierNextHeadingSlug: (base, used) => { const b = base || 'section'; let id = b, n = 1; while (Object.hasOwn(used, id)) id = b + '-' + (++n); used[id] = 0; return id; },
    _rapierHighlightAdmitted: () => false,
    _rapierInstallMarkdownMath: mdSpec.installMarkdownMath,
    _rapierPlainLayout: () => false,
    _rapierProviders: {math: null, mermaid: null},
    _rapierRemoteContent: {allowed: false},
    _rapierRemoteImagePlaceholder: () => '',
    _rapierRemoteSubresourceOrigin: sanitizer._rapierRemoteSubresourceOrigin,
    _rapierSourceCharEscaped: mdSpec.sourceCharEscaped,
    _rapierSplitOpeningFrontmatter: mdSpec.splitOpeningFrontmatter,
    sanitizeRapierHtml: sanitizer.sanitizeRapierHtml,
    sanitizeRapierFragment: sanitizer.sanitizeRapierFragment,
    escapeRapierHtmlText: sanitizer.escapeRapierHtmlText,
  });
  renderer.initMarkdownIt();
  return renderer;
}

test('Place 2: _rapierReadPartDecorationsAsync parses cooperatively via parseMarkdownWork with exact sync parity', async () => {
  const renderer = makeRenderer();
  assert.equal(typeof renderer._rapierReadPartDecorationsAsync, 'function', '_rapierReadPartDecorationsAsync must exist');

  const sections = [];
  for (let i = 1; i <= 180; i++) {
    sections.push('## Heading ' + i + '\n\nParagraph body ' + i + ' with **bold** and *italic* text.\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\nTable: Caption ' + i + '\n');
  }
  const bigDoc = sections.join('\n');

  const parser = renderer.parser();
  let syncParseCalls = 0;
  const origParse = parser.parse;
  parser.parse = function (...args) {
    syncParseCalls++;
    return origParse.apply(this, args);
  };

  let yields = 0;
  const carryAsync = {slugs: Object.create(null), captions: 0, continued: true};
  const asyncDec = await renderer._rapierReadPartDecorationsAsync(bigDoc, {docKind: 'markdown'}, {
    maxNesting: 400,
    carry: carryAsync,
    work: {
      onParseYield() {},
      async yield() {
        yields++;
        await new Promise(r => setImmediate(r));
      },
    },
  });
  assert.equal(syncParseCalls, 0, '_rapierReadPartDecorationsAsync must not call synchronous md.parse');
  assert.ok(yields > 0, '_rapierReadPartDecorationsAsync must yield cooperatively on multi-slice input');

  parser.parse = origParse;
  const carrySync = {slugs: Object.create(null), captions: 0, continued: true};
  const syncDec = renderer._rapierReadPartDecorations(bigDoc, {docKind: 'markdown'}, {maxNesting: 400, carry: carrySync});
  assert.deepEqual(asyncDec, syncDec, 'cooperative part decorations must match synchronous decorations');
  assert.equal(carryAsync.captions, carrySync.captions, 'table caption carry counter must match synchronous run');
});

test('Place 2: async callers route semantic root and part decorations through cooperative async entry points', () => {
  const shareSrc = readFileSync(new URL('../editor/share.js', import.meta.url), 'utf8');
  const htmlBlocksSrc = readFileSync(new URL('../editor/html-blocks.js', import.meta.url), 'utf8');
  const readerSrc = readFileSync(new URL('../reader/app.js', import.meta.url), 'utf8');
  const mcpExportSrc = readFileSync(new URL('../mcp/render-export.mjs', import.meta.url), 'utf8');

  assert.match(shareSrc, /async\s+function\s+_rapierReadableWithoutScripts\b/);
  assert.match(shareSrc, /_rapierRenderSemanticRootAsync/);
  assert.match(htmlBlocksSrc, /_rapierRenderSemanticRootAsync/);
  assert.match(readerSrc, /_rapierReadPartDecorationsAsync/);
  assert.match(mcpExportSrc, /_rapierRenderSemanticRootAsync/);
});
