import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {installExportWorker} from '../editor/export-worker.mjs';
import {exportFontCss} from '../kit/export-fonts.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {markdownItConstructor} from '../agent/vendor/markdown-runtime.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {RAPIER_MARKDOWN_SPEC, RAPIER_HIGHLIGHT_COLORS, applyMarkdownSpec, installMarkdownMath, splitOpeningFrontmatter, sourceCharEscaped, parseInkBody, fontFamilyCss, typography} from '../agent/markdown-spec.mjs';
import {installMarkdownImages, dataImage} from '../spec/md-assets.mjs';
import {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle, layoutTargets} from '../layout/markdown.mjs';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('L23: _rapierExportParse reuses persistent export worker, assembles worker-safe block HTML off-thread, and preserves exact semantic DOM parity', async () => {
  const hostSrc = readFileSync(resolve(REPO, 'editor/render-host.js'), 'utf8');
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const {window} = dom;

  const winWithMd = Object.assign(window, {
    markdownit: markdownItConstructor(),
    ...markdownPlugins,
  });
  const sharedGlobals = {
    RapierMarkdownSpec: {parseInkBody, fontFamilyCss, typography},
    RapierImageAssets: {installMarkdownImages, configureParser() {}, dataImage, imagePlaceholderDimensions: () => ({})},
    RapierMarkdownLayout: {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle, layoutTargets},
    document: window.document,
  };
  Object.assign(globalThis, sharedGlobals);

  const escapeHtml = v =>
    String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  let parseAsyncFn = null;
  const renderer = createMarkdownRenderer({
    Node: window.Node,
    window: winWithMd,
    document: window.document,
    globalThis,
    parseAsync: (src, opts) => parseAsyncFn(src, opts),
    RAPIER_MARKDOWN_SPEC,
    RAPIER_RENDERED_HEADING_SELECTOR: 'h1,h2,h3,h4,h5,h6',
    RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(
      Object.entries(RAPIER_HIGHLIGHT_COLORS).map(([color, marker]) => [marker, color])
    ),
    _rapierApplyMarkdownSpec: applyMarkdownSpec,
    _rapierInstallMarkdownMath: installMarkdownMath,
    _rapierSplitOpeningFrontmatter: splitOpeningFrontmatter,
    _rapierSourceCharEscaped: sourceCharEscaped,
    _rapierHighlightAdmitted: () => true,
    _rapierCodeHtml: (code, lang) => `<span class="hl-${lang}">${escapeHtml(code)}</span>`,
    _rapierChromeOwnsId: id => id === 'source-textarea',
    _rapierDeriveDarkColor: c => c,
    _rapierDormantHeadings: () => [],
    _rapierHeadingSlugBase: t =>
      String(t || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'section',
    _rapierNextHeadingSlug: (base, slugs) => {
      const n = (slugs[base] = (slugs[base] || 0) + 1);
      return n === 1 ? base : `${base}-${n}`;
    },
    _rapierProviders: {math: null, mermaid: null},
    _rapierRemoteContent: {allowed: true},
    _rapierRemoteSubresourceOrigin: () => false,
    escapeRapierHtmlText: escapeHtml,
    sanitizeRapierHtml: html => html,
  });
  renderer.initMarkdownIt();
  const md = renderer.parser();

  let workerCreations = 0;
  let activeWorkers = [];
  const createWorkerExecution = ({install}) => {
    workerCreations++;
    let terminated = false;
    const workerSide = {
      markdownit: markdownItConstructor(),
      ...markdownPlugins,
      postMessage(msg) {
        if (terminated) return;
        queueMicrotask(() => {
          if (!terminated) hostSide.onmessage?.({data: structuredClone(msg)});
        });
      },
    };
    const hostSide = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(msg) {
        if (terminated) return;
        queueMicrotask(() => {
          if (!terminated) workerSide.onmessage?.({data: structuredClone(msg)});
        });
      },
      terminate() {
        terminated = true;
      },
      isTerminated: () => terminated,
    };
    install(workerSide);
    activeWorkers.push(hostSide);
    return hostSide;
  };

  const hostCtx = vm.createContext({
    md,
    performance,
    setTimeout,
    clearTimeout,
    Promise,
    Object,
    Error,
    RapierExportWorker: {
      workerSource: () => '',
      installExportWorker,
    },
    RapierWorkerExecution: {createWorkerExecution},
  });
  hostCtx.globalThis = hostCtx;
  vm.runInContext(
    declarations(hostSrc, ['_rapierRenderOwners', '_rapierExportParse']) +
      '\nglobalThis._rapierExportParse = _rapierExportParse; globalThis._rapierRenderOwners = _rapierRenderOwners;',
    hostCtx
  );
  parseAsyncFn = (src, opts) => hostCtx._rapierExportParse(src, opts);

  const sampleDoc = [
    '# Field Report',
    '',
    'Opening paragraph with **bold**, *italic*, `code`, and a [station](https:\x2f\x2fexample.com).',
    '',
    '| Metric | Value |',
    '| --- | ---: |',
    '| Alpha | 42 |',
    '',
    '- First item',
    '- Second item',
    '',
    'Paragraph with <span style="color:#04917a">inline span</span>.',
    '',
    '```javascript',
    'const x = 1;',
    '```',
    '',
    '## Closing Notes',
    '',
    'Final summary paragraph.',
    '',
  ].join('\n');

  try {
    const first = await hostCtx._rapierExportParse(sampleDoc, {assembleBlocks: true});
    const second = await hostCtx._rapierExportParse(sampleDoc, {assembleBlocks: true});

    assert.equal(workerCreations, 1, `expected persistent export worker reuse (1 creation), got ${workerCreations}`);
    assert.ok(Array.isArray(first.segments), 'expected worker-assembled segments array');
    const htmlSegmentCount = first.segments.filter(s => typeof s === 'string').length;
    const fallbackSegmentCount = first.segments.filter(s => s && typeof s === 'object' && Array.isArray(s.tokens)).length;
    assert.ok(htmlSegmentCount >= 5, `expected >= 5 worker-assembled HTML block segments, got ${htmlSegmentCount}`);
    assert.ok(fallbackSegmentCount >= 2, `expected fallback token slices for highlighted fence and raw HTML, got ${fallbackSegmentCount}`);
    assert.deepEqual(second.segments.filter(s => typeof s === 'string'), first.segments.filter(s => typeof s === 'string'));

    const syncRoot = renderer._rapierRenderSemanticRoot(sampleDoc, {docKind: 'markdown'});
    const asyncRoot = await renderer._rapierRenderSemanticRootAsync(sampleDoc, {docKind: 'markdown'});
    assert.equal(asyncRoot.innerHTML, syncRoot.innerHTML, 'async worker-assembled semantic root must match sync semantic root byte-for-byte');
  } finally {
    for (const w of activeWorkers) w.terminate();
  }
});

test('L23: exportFontCss indexes CSS selectors by rightmost key and yields cooperatively under work budget', async () => {
  const rules = [];
  for (let i = 0; i < 120; i++) {
    rules.push(`.rule-class-${i} { font-weight: ${400 + (i % 4) * 100}; }`);
  }
  rules.push('strong { font-weight: 700; }');
  rules.push('#hero-heading { font-style: italic; }');
  const css = rules.join('\n');

  const fakeWoff = Buffer.concat([Buffer.from('wOFF'), Buffer.alloc(60, 1)]).toString('base64');
  const fontCss = [
    `@font-face { font-family: "Geist"; font-style: normal; font-weight: 400 800; src: url("data:font/woff;base64,${fakeWoff}") format("woff"); }`,
    `@font-face { font-family: "Geist"; font-style: italic; font-weight: 400 800; src: url("data:font/woff;base64,${fakeWoff}") format("woff"); }`,
  ].join('\n');

  const bodyParts = ['<h1 id="hero-heading">Station Title</h1>'];
  for (let i = 0; i < 600; i++) {
    const cls = i % 20 === 0 ? ` class="rule-class-${i % 120}"` : '';
    bodyParts.push(`<p${cls}>Observation ${i} recorded with <strong>verified</strong> numbers.</p>`);
  }
  const dom = new JSDOM(`<!doctype html><html><body><div id="root">${bodyParts.join('')}</div></body></html>`);
  const root = dom.window.document.getElementById('root');

  let matchesCalls = 0;
  const origMatches = dom.window.Element.prototype.matches;
  dom.window.Element.prototype.matches = function (sel) {
    matchesCalls++;
    return origMatches.call(this, sel);
  };

  let yieldCalls = 0;
  let fakeNow = 0;
  const origPerf = globalThis.performance;
  let subsetCalls = [];
  let outCss;
  try {
    globalThis.performance = {now: () => (fakeNow += 3)};
    outCss = await exportFontCss(root, {
      css,
      fontCss,
      subset: async (bytes, chars) => {
        subsetCalls.push(chars);
        return bytes.subarray(0, 32);
      },
      validateFont: async () => true,
      work: {
        yield: async () => {
          yieldCalls++;
        },
      },
    });
  } finally {
    globalThis.performance = origPerf;
  }

  assert.ok(outCss.includes('@font-face'), 'expected subsetted @font-face output');
  assert.equal(subsetCalls.length, 2, 'expected both normal and italic faces subsetted');
  assert.ok(
    matchesCalls < 6000,
    `expected rightmost-selector rule index to keep element.matches calls < 6000 across 600+ elements and 122 rules, got ${matchesCalls}`
  );
  assert.ok(yieldCalls > 0, `expected cooperative yields during exportFontCss DOM/font walk, got ${yieldCalls}`);
});
