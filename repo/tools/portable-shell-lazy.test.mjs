import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing ' + name);
  let depth = 0;
  let i = source.indexOf('{', start);
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unclosed ' + name);
}

test('Place 1: RapierPortableShell defers serialization until first read and preserves pristine template across edits', () => {
  const loaderSrc = readFileSync(new URL('./runtime-loader.js', import.meta.url), 'utf8');
  const fnSrc = extractFunction(loaderSrc, '_rapierKeepPortableTemplate');

  const initialHtml = [
    '<!doctype html><html>',
    '<head><meta charset="utf-8"><title>Rapier</title><style id="rapier-boot-style">body{margin:0}</style></head>',
    '<body>',
    '<template id="rapier-boot-failure-later"><div class="rapier-boot-failure">Failure</div></template>',
    '<main id="rapier-first-screen"><div id="editor-blocks"></div></main>',
    '<script id="rapier-loader">window.__loader = 1;</script>',
    '</body></html>',
  ].join('');

  const dom = new JSDOM(initialHtml, {url: 'https://rapier.website/'});
  const {window} = dom;
  const {document} = window;
  const loaderEl = document.getElementById('rapier-loader');

  const expectedHead = document.head.innerHTML;
  const expectedFailure = document.getElementById('rapier-boot-failure-later').outerHTML;
  const expectedScreen = document.getElementById('rapier-first-screen').outerHTML;
  const expectedLoader = loaderEl.outerHTML;
  const expectedFirst = expectedFailure + '\n' + expectedScreen + '\n' + expectedLoader;

  let innerHtmlReads = 0;
  let outerHtmlReads = 0;
  const innerDesc = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML');
  const outerDesc = Object.getOwnPropertyDescriptor(window.Element.prototype, 'outerHTML');

  Object.defineProperty(window.Element.prototype, 'innerHTML', {
    configurable: true,
    enumerable: innerDesc.enumerable,
    get() {
      innerHtmlReads++;
      return innerDesc.get.call(this);
    },
    set(v) {
      return innerDesc.set.call(this, v);
    },
  });
  Object.defineProperty(window.Element.prototype, 'outerHTML', {
    configurable: true,
    enumerable: outerDesc.enumerable,
    get() {
      outerHtmlReads++;
      return outerDesc.get.call(this);
    },
  });

  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    get: () => loaderEl,
  });

  vm.runInNewContext(fnSrc + '\n_rapierKeepPortableTemplate();', {
    globalThis: window,
    window,
    document,
    Object: window.Object,
  });

  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    get: () => null,
  });

  assert.equal(innerHtmlReads, 0, 'boot must not read Element.innerHTML inside _rapierKeepPortableTemplate');
  assert.equal(outerHtmlReads, 0, 'boot must not read Element.outerHTML inside _rapierKeepPortableTemplate');

  const desc = window.Object.getOwnPropertyDescriptor(window, 'RapierPortableShell');
  assert.ok(desc && typeof desc.get === 'function', 'RapierPortableShell must be installed as a lazy getter');

  document.title = 'Edited Document.md - Rapier';
  const extraStyle = document.createElement('style');
  extraStyle.id = 'live-editor-theme';
  extraStyle.textContent = ':root { --ink: #111; }';
  document.head.appendChild(extraStyle);
  document.getElementById('rapier-first-screen').innerHTML = '<div id="editor-blocks"><p>User secret edits</p></div>';
  document.getElementById('rapier-boot-failure-later').remove();

  const shell = window.RapierPortableShell;
  assert.ok(shell && window.Object.isFrozen(shell), 'RapierPortableShell must return a frozen object');
  assert.equal(shell.head, expectedHead, 'head must match pristine boot head byte-for-byte after edits');
  assert.equal(shell.first, expectedFirst, 'first must match pristine boot shell byte-for-byte after edits');

  const readsAfterFirst = innerHtmlReads + outerHtmlReads;
  assert.ok(readsAfterFirst > 0, 'first read of RapierPortableShell must serialize the kept DOM');
  const shellAgain = window.RapierPortableShell;
  assert.equal(shellAgain, shell, 'subsequent reads must return the memoized frozen object');
  assert.equal(innerHtmlReads + outerHtmlReads, readsAfterFirst, 'subsequent reads must not re-serialize');
});
