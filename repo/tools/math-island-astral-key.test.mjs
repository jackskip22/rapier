import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

function makeMathKeyRig() {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="host"><div class="block-wrapper"><div class="block-edit" contenteditable="true"><span class="math-rendered" data-math-src="%24x%24" contenteditable="false">x</span></div></div></div></body></html>'
  );
  const { window } = dom;
  const { document } = window;
  const host = document.getElementById('host');
  const wrapper = host.querySelector('.block-wrapper');
  const editDiv = wrapper.querySelector('.block-edit');
  const isle = editDiv.querySelector('.math-rendered');
  const block = { id: 1, raw: '$x$' };
  let lastTransform = null;

  const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const start = engineSrc.indexOf('function _rapierHandleMathIslandKeydown(e)');
  let depth = 0;
  let end = engineSrc.indexOf('{', start);
  for (; end < engineSrc.length; end++) {
    if (engineSrc[end] === '{') depth++;
    else if (engineSrc[end] === '}' && --depth === 0) {
      end++;
      break;
    }
  }
  const fnSrc = engineSrc.slice(start, end);

  const ctx = vm.createContext({
    window,
    document,
    Node: window.Node,
    Element: window.Element,
    Range: window.Range,
    String,
    Array,
    Object,
    decodeURIComponent,
    rapier: { access: { readOnly: false } },
    _rapierEnterTouchesEditor: () => true,
    _editorHostEl: () => host,
    _nodeAsElement: n => (n && n.nodeType === window.Node.ELEMENT_NODE ? n : n?.parentElement || null),
    _rapierBoundBlock: w => (w === wrapper ? block : null),
    _rapierOpenMathInPlace: () => false,
    _rapierMathIsWholeBlock: () => true,
    _rapierMathIslandToSource: (_w, _e, b, _isle, transform) => {
      lastTransform = transform(b.raw, 0, '$x$');
      return true;
    },
  });
  ctx.globalThis = ctx;
  vm.runInContext(fnSrc + '\nglobalThis.handleMathKey = _rapierHandleMathIslandKeydown;', ctx);
  return {
    ctx,
    window,
    document,
    editDiv,
    isle,
    getLastTransform: () => (lastTransform ? { ...lastTransform } : null),
    resetTransform: () => {
      lastTransform = null;
    },
    close: () => dom.window.close(),
  };
}

test('Astral printable keys insert beside or replace a math island while multi-character named keys are ignored', () => {
  const { ctx, window, document, editDiv, getLastTransform, resetTransform, close } = makeMathKeyRig();
  try {
    const sel = window.getSelection();
    const afterRange = document.createRange();
    afterRange.setStart(editDiv, 1);
    afterRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(afterRange);

    const handledAfter = ctx.handleMathKey({
      key: '𝕏',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: false,
    });
    assert.equal(handledAfter, true);
    assert.deepEqual(getLastTransform(), { content: '$x$𝕏', caretPos: 5 });

    resetTransform();
    const beforeRange = document.createRange();
    beforeRange.setStart(editDiv, 0);
    beforeRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(beforeRange);

    const handledBefore = ctx.handleMathKey({
      key: '😀',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: false,
    });
    assert.equal(handledBefore, true);
    assert.deepEqual(getLastTransform(), { content: '😀$x$', caretPos: 2 });

    resetTransform();
    const namedHandled = ctx.handleMathKey({
      key: 'F2',
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      defaultPrevented: false,
    });
    assert.equal(namedHandled, false);
    assert.equal(getLastTransform(), null);
  } finally {
    close();
  }
});
