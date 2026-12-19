// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {WriterNode, parseMarkup, NodeFilter, createTreeWalker} from './witnesses/_writer-dom.mjs';
import * as plainPaste from '../editor/plain-paste.mjs';
import * as reading from '../spec/html-reading.mjs';
import * as spec from '../agent/markdown-spec.mjs';
import * as renderSanitizer from '../kit/render-sanitize.mjs';

Object.defineProperties(WriterNode.prototype, {
  data: {get() { return this.nodeValue; }, set(value) { this.nodeValue = value; }, configurable: true},
  outerHTML: {
    get() {
      if (typeof this._onOuterHTML === 'function') this._onOuterHTML();
      return this.serialize();
    },
    configurable: true,
  },
  ownerDocument: {get() { return inert; }, configurable: true},
});

const inert = {
  createElement: name => {
    const node = new WriterNode(name, {}, {html: true});
    if (name === 'template') {
      const content = new WriterNode('div', {}, {html: true});
      Object.defineProperty(node, 'innerHTML', {
        get() { return content.innerHTML; },
        set(v) { content.innerHTML = v; },
        configurable: true,
      });
      node.content = content;
    }
    return node;
  },
  createDocumentFragment: () => new WriterNode('div', {}, {html: true}),
  createTextNode: value => new WriterNode('', {}, {type: 3, value: String(value)}),
  createTreeWalker,
};

function makePasteHarness() {
  const pasteSrc = readFileSync(new URL('../editor/paste.js', import.meta.url), 'utf8');
  let sanitizeCalls = 0;
  let turndownInputs = [];
  const unwrapEl = el => {
    while (el.firstChild) el.before(el.firstChild);
    el.remove();
  };
  const ctx = vm.createContext({
    console, URL, TextEncoder, TextDecoder, Set, Map, WeakMap, Error, Number, Math, Object, Array, String, RegExp, Boolean,
    ...plainPaste,
    _RAPIER_LARGE_PASTE_CHARS: 128 * 1024,
    _rapierPastePart: null,
    Node: {TEXT_NODE: 3, ELEMENT_NODE: 1, COMMENT_NODE: 8},
    NodeFilter,
    document: inert,
    window: {getSelection: () => null},
    rapier: {
      document: {docKind: 'markdown', blocks: [], frontmatter: '', markdownPrefix: '', markdownTail: ''},
      view: {mode: 'edit'},
      access: {readOnly: false},
      semantic: {references: new Map(), referenceRevision: 0},
      identity: {nextBlockId: 1},
    },
    RapierMarkdownSpec: {...reading, ...spec},
    _rapierParsePasteCssColor: () => null,
    _rapierInkSourceMarkers: () => [],
    _rapierSourceText: () => '',
    _rapierReuseDocumentAssets: md => md,
    _rapierRenderModule: name => {
      if (name === 'render-sanitize') {
        return {
          sanitizeRapierHtml(html) {
            sanitizeCalls++;
            return String(html || '');
          },
          escapeRapierHtmlText: renderSanitizer.escapeRapierHtmlText,
        };
      }
      if (name === 'render-markdown') {
        return {
          _rapierUnwrapElement: unwrapEl,
          _rapierPortablePlainText: root => root.textContent || '',
        };
      }
      return {};
    },
    turndown: {
      escape: s => String(s),
      turndown(input) {
        turndownInputs.push(input);
        const node = typeof input === 'string' ? parseMarkup(input, {html: true, fragment: true}) : input;
        return (node.innerHTML || '').trim();
      },
    },
  });
  vm.runInContext(pasteSrc, ctx);
  return {
    ctx,
    getSanitizeCalls: () => sanitizeCalls,
    resetCounts: () => { sanitizeCalls = 0; turndownInputs = []; },
    getTurndownInputs: () => turndownInputs,
  };
}

test('web page paste strips copy buttons, noscript/template noise, and decorative heading permalink anchors while keeping real heading links', () => {
  const {ctx} = makePasteHarness();
  const webHtml = [
    '<article>',
    '<h2>Getting started <a class="anchor" href="#getting-started" aria-hidden="true">#</a></h2>',
    '<h3><a href="#api">§</a> API overview</h3>',
    '<h3><a href="#guide">Read the guide</a></h3>',
    '<div class="code-wrap"><button type="button" class="copy">Copy</button><pre><code class="language-js">const ok = 1;</code></pre></div>',
    '<noscript>Enable JavaScript to view comments.</noscript>',
    '<template><div>Template chrome</div></template>',
    '<p>Body prose with <a href="https://example.com">a link</a>.</p>',
    '</article>',
  ].join('');
  const prepared = ctx._rapierPreparePasteHtml(webHtml);
  assert.equal(prepared.includes('Copy'), false, 'copy button text must be stripped');
  assert.equal(prepared.includes('Enable JavaScript'), false, 'noscript fallback must be stripped');
  assert.equal(prepared.includes('Template chrome'), false, 'template chrome must be stripped');
  assert.equal(prepared.includes('href="#getting-started"'), false, 'aria-hidden heading permalink must be stripped');
  assert.equal(prepared.includes('href="#api"'), false, 'decorative § heading permalink must be stripped');
  assert.equal(prepared.includes('href="#guide"'), true, 'real heading link must be preserved');
  assert.equal(prepared.includes('Read the guide'), true, 'real heading link text must be preserved');
  assert.equal(prepared.includes('data-rapier-fence-info="js"'), true, 'code fence language must be preserved');
  assert.equal(prepared.includes('https://example.com'), true, 'body links must be preserved');
});

test('rich HTML paste sanitizes once and hands Turndown the prepared DOM tree without re-parsing', () => {
  const {ctx, getSanitizeCalls, getTurndownInputs, resetCounts} = makePasteHarness();
  resetCounts();
  const payload = {
    html: '<div><h2>Heading</h2><p>Paragraph with <strong>bold</strong> words.</p></div>',
    plain: 'Heading\nParagraph with bold words.',
  };
  const resolved = ctx._rapierPastePart.resolvePayload(payload);
  assert.ok(resolved && resolved.markdown.includes('Heading'));
  assert.equal(getSanitizeCalls(), 1, 'rich HTML paste must call sanitizeRapierHtml once, not twice');
  assert.equal(typeof getTurndownInputs()[0], 'object', 'Turndown must receive the prepared detached DOM node directly');
});

test('large HTML chunking descends neutral wrappers without serializing ancestor outerHTML at every depth', () => {
  const {ctx} = makePasteHarness();
  const sections = Array.from({length: 60}, (_, i) =>
    `<section><h2>Section ${i}</h2><p>${'Words inside a long pasted web article. '.repeat(25)}</p></section>`
  ).join('');
  const bigHtml = `<main><article><div class="prose">${sections}</div></article></main>`;

  let outerReadsOnWrappers = 0;
  const origCreate = inert.createElement;
  inert.createElement = name => {
    const el = origCreate(name);
    if (name === 'template') {
      const origDesc = Object.getOwnPropertyDescriptor(el, 'innerHTML');
      Object.defineProperty(el, 'innerHTML', {
        get: origDesc.get,
        set(v) {
          origDesc.set.call(el, v);
          for (const tag of ['main', 'article', 'div']) {
            for (const w of el.content.querySelectorAll(tag)) {
              w._onOuterHTML = () => { outerReadsOnWrappers++; };
            }
          }
        },
        configurable: true,
      });
    }
    return el;
  };
  try {
    const chunks = ctx._rapierChunkPasteHtml(bigHtml, 16 * 1024);
    assert.ok(chunks.length >= 3, 'large HTML must split into bounded chunks');
    assert.equal(outerReadsOnWrappers, 0, 'neutral ancestor wrappers exceeding targetChars must not serialize outerHTML');
  } finally {
    inert.createElement = origCreate;
  }
});
