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

test('L8: _rapierKeepPortableTemplate performs zero cloneNode calls at boot and preserves pristine shell across live mutations and boot failure display', () => {
  const loaderSrc = readFileSync(new URL('./runtime-loader.js', import.meta.url), 'utf8');
  const keepSrc = extractFunction(loaderSrc, '_rapierKeepPortableTemplate');
  const failShowSrc = extractFunction(loaderSrc, '_rapierBootFailureShow');

  const initialHtml = [
    '<!doctype html><html>',
    '<head>',
    '<meta charset="UTF-8">',
    '<title>Rapier</title>',
    '<script type="application/rapier-runtime" id="rapier-platform-runtime">PACKED_PAYLOAD_70KB</script>',
    '<style id="rapier-boot-style">body{margin:0}</style>',
    '</head>',
    '<body>',
    '<template id="rapier-boot-failure-later"><main class="rapier-boot-failure"><p id="rapier-boot-failure-detail">Reload</p></main></template>',
    '<div id="rapier-first-screen"></div>',
    '<script data-rapier-owned="" id="rapier-loader">window.__boot = true;</script>',
    '</body></html>',
  ].join('');

  const dom = new JSDOM(initialHtml, {url: 'https:\x2f\x2frapier.website/'});
  const {window} = dom;
  const {document} = window;
  const loaderEl = document.getElementById('rapier-loader');

  const expectedHead = document.head.innerHTML;
  const expectedFirst =
    document.getElementById('rapier-boot-failure-later').outerHTML +
    '\n' +
    document.getElementById('rapier-first-screen').outerHTML +
    '\n' +
    loaderEl.outerHTML;

  let cloneCalls = 0;
  let innerReads = 0;
  let outerReads = 0;
  const origClone = window.Node.prototype.cloneNode;
  window.Node.prototype.cloneNode = function (deep) {
    cloneCalls++;
    return origClone.call(this, deep);
  };
  const innerDesc = Object.getOwnPropertyDescriptor(window.Element.prototype, 'innerHTML');
  const outerDesc = Object.getOwnPropertyDescriptor(window.Element.prototype, 'outerHTML');
  Object.defineProperty(window.Element.prototype, 'innerHTML', {
    configurable: true,
    enumerable: innerDesc.enumerable,
    get() {
      innerReads++;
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
      outerReads++;
      return outerDesc.get.call(this);
    },
  });

  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    get: () => loaderEl,
  });

  vm.runInNewContext(failShowSrc + '\n' + keepSrc + '\n_rapierKeepPortableTemplate();', {
    globalThis: window,
    window,
    document,
    Object: window.Object,
  });

  Object.defineProperty(document, 'currentScript', {
    configurable: true,
    get: () => null,
  });

  assert.equal(cloneCalls, 0, `expected 0 cloneNode calls at boot, got ${cloneCalls}`);
  assert.equal(innerReads, 0, `expected 0 innerHTML reads at boot, got ${innerReads}`);
  assert.equal(outerReads, 0, `expected 0 outerHTML reads at boot, got ${outerReads}`);

  document.title = 'Mutated Live Document - Rapier';
  const injectedStyle = document.createElement('style');
  injectedStyle.id = 'injected-runtime-style';
  injectedStyle.textContent = '.block-wrapper { color: #111; }';
  document.head.appendChild(injectedStyle);

  const screenEl = document.getElementById('rapier-first-screen');
  screenEl.setAttribute('data-rapier-early', '');
  screenEl.innerHTML = '<div id="editor-blocks"><p>Live user content</p></div>';

  vm.runInNewContext(failShowSrc + '\n_rapierBootFailureShow();', {
    globalThis: window,
    window,
    document,
    Object: window.Object,
  });

  const shell = window.RapierPortableShell;
  assert.ok(shell && window.Object.isFrozen(shell));
  assert.equal(shell.head, expectedHead);
  assert.equal(shell.first, expectedFirst);
});
