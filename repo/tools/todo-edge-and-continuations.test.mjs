import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { configureParser } from '../spec/md-assets.mjs';
import { editorAcceptanceParser } from './witnesses/_exactness-browser-parser.mjs';
import { firstList, hideBoxes } from '../notes/todo.mjs';

configureParser(
  editorAcceptanceParser({
    _rapierHighlightAdmitted: () => false,
    _rapierImageAltSize: () => null,
    _rapierImageSizeAttributes: () => '',
    _rapierRemoteContent: { allowed: true },
  })
);

function extractFn(source, name) {
  const idx = source.indexOf('function ' + name + '(');
  assert.ok(idx >= 0, 'expected function ' + name);
  let depth = 0;
  let end = source.indexOf('{', idx);
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++;
    else if (source[end] === '}' && --depth === 0) return source.slice(idx, end + 1);
  }
  throw new Error('Unclosed ' + name);
}

test('hideBoxes outdents six-space task continuations cleanly without leaving four-space indented code blocks', () => {
  const input = '- [ ] Buy milk\n      and oat cream\n- [x] Call Sam\n      about Friday\n';
  const range = firstList(input);
  assert.ok(range && range.boxed);
  const hidden = hideBoxes(input, range);
  assert.equal(hidden, 'Buy milk\nand oat cream\nCall Sam\nabout Friday\n');
});

test('_rapierTodoDeleteAcrossRows preserves word spacing across merged rows and guards empty unwrapped word arrays', () => {
  const dom = new JSDOM('<!doctype html><html><body><div class="block-edit" contenteditable="true"></div></body></html>');
  const { window } = dom;
  const { document } = window;
  try {
    const edit = document.querySelector('.block-edit');
    Object.defineProperty(edit, 'isContentEditable', { value: true, configurable: true });
    const todoJs = readFileSync(new URL('../notes/todo.js', import.meta.url), 'utf8');
    const pieces = [
      "const RAPIER_TODO_SHOWN = 'img, svg, video, audio, iframe, canvas, math, input, .math-rendered';",
      ...[
        '_rapierTodoUnwrapLabel',
        '_rapierTodoDeleteAcrossRows',
        '_rapierTodoRowContent',
        '_rapierTodoRowNests',
        '_rapierTodoLastLine',
        '_rapierTodoRowLast',
        '_rapierTodoRowIsEmpty',
        '_rapierTodoCaretAtRowEdge',
        '_rapierTodoRowEnd',
        '_rapierTodoRowStart',
        '_rapierTodoRowTexts',
      ].map(fn => extractFn(todoJs, fn)),
    ];
    const ctx = vm.createContext({
      window,
      document,
      Node: window.Node,
      NodeFilter: window.NodeFilter,
      Range: window.Range,
      Array,
      String,
      Number,
      Object,
      RegExp,
      Math,
    });
    ctx.globalThis = ctx;
    vm.runInContext(
      pieces.join('\n') + '\nglobalThis.deleteAcrossRows = _rapierTodoDeleteAcrossRows;',
      ctx
    );

    edit.innerHTML =
      '<ul>' +
      '<li class="rapier-todo-item"><input type="checkbox"> Buy milk</li>' +
      '<li class="rapier-todo-item"><input type="checkbox"> oat cream</li>' +
      '</ul>';
    for (const li of edit.querySelectorAll('li')) li.getClientRects = () => [{ width: 100, height: 20 }];
    const items = edit.querySelectorAll('li');
    const lowerText = items[1].lastChild;
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(lowerText, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
    let prevented = false;
    ctx.deleteAcrossRows({
      inputType: 'deleteContentBackward',
      cancelable: true,
      defaultPrevented: false,
      isComposing: false,
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(edit.querySelectorAll('li').length, 1);
    assert.equal(items[0].textContent.trim(), 'Buy milk oat cream');

    edit.innerHTML =
      '<ul>' +
      '<li class="rapier-todo-item"><input type="checkbox"> Buy milk</li>' +
      '<li class="rapier-todo-item"><span class="rapier-todo-label"><input type="checkbox"> </span></li>' +
      '</ul>';
    for (const li of edit.querySelectorAll('li')) li.getClientRects = () => [{ width: 100, height: 20 }];
    const rows2 = edit.querySelectorAll('li');
    const r2 = document.createRange();
    r2.setStart(rows2[0].lastChild, rows2[0].lastChild.data.length);
    r2.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r2);
    assert.doesNotThrow(() => {
      ctx.deleteAcrossRows({
        inputType: 'deleteContentForward',
        cancelable: true,
        defaultPrevented: false,
        isComposing: false,
        preventDefault() {},
      });
    });
    assert.equal(edit.querySelectorAll('li').length, 1);
    assert.equal(rows2[0].textContent.trim(), 'Buy milk');
  } finally {
    dom.window.close();
  }
});
