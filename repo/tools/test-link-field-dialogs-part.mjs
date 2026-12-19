// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {EXTRACTED_PARTS, declarations} from './check-satellite-support.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath, unwrapIife = false) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const body = unwrapIife ? (tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body) : tree.body;
  const out = [];
  for (const node of body) {
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      if (node.id) out.push(node.id.name);
    } else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('_openFieldDialog, _rapierLinkAddress, and _openLinkDialog move out of editor/engine.js into editor/sheets.js in the carried sheets part', () => {
  assert.ok(PART_IDS.includes('sheets'), 'PART_IDS includes sheets');
  const sheetsPart = PARTS.find(row => row.id === 'sheets');
  assert.ok(sheetsPart, 'sheets part exists');
  assert.equal(sheetsPart.fetched, undefined, 'sheets part is carried in saved copies');
  assert.ok(sheetsPart.scripts.includes('editor/sheets.js'));
  assert.ok(EXTRACTED_PARTS.includes('editor/sheets.js'), 'EXTRACTED_PARTS includes editor/sheets.js');

  const enginePath = path.join(ROOT, 'editor/engine.js');
  const sheetsPath = path.join(ROOT, 'editor/sheets.js');
  const engineNames = new Set(topDeclaredNames(enginePath, true));
  const sheetsNames = new Set([...topDeclaredNames(sheetsPath), ...topDeclaredNames(path.join(ROOT, 'editor/field-dialog.js'))]);

  for (const moved of ['_openFieldDialog', '_rapierLinkAddress', '_openLinkDialog']) {
    assert.equal(engineNames.has(moved), false, `${moved} left editor/engine.js`);
    assert.ok(sheetsNames.has(moved), `${moved} is top-level in editor/sheets.js`);
  }
  for (const kept of ['_escHtml', '_escAttr', '_insertLink']) {
    assert.ok(engineNames.has(kept), `${kept} stays in editor/engine.js`);
    assert.equal(sheetsNames.has(kept), false, `${kept} is not duplicated in editor/sheets.js`);
  }

  const engineSrc = fs.readFileSync(enginePath, 'utf8');
  const resolved = declarations(engineSrc, ['_openFieldDialog', '_rapierLinkAddress', '_openLinkDialog']);
  assert.match(resolved, /function _openFieldDialog\(/);
  assert.match(resolved, /function _rapierLinkAddress\(/);
  assert.match(resolved, /function _openLinkDialog\(/);

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'sheets'/.test(shareLoop[1]), 'editor/share.js parts loop carries sheets');

  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-sheets'"), 'wrap.mjs carry() retains rapier-part-sheets');

  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-sheets-*.txt"'), 'build.gradle.kts stages rapier-sheets-*.txt');

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const carried = carry(inlineParts(shell, PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}))), []);
  assert.ok(carried.includes('id="rapier-part-sheets"'), 'minimal carried copy keeps rapier-part-sheets');
});

test('cold _insertLink and _rapierImportFields stay silent before use, load sheets on first open without losing selection, and mount link and field dialogs', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const convertSrc = fs.readFileSync(path.join(ROOT, 'interchange/convert-import.js'), 'utf8');
  const coreSlice = declarations(engineSrc, ['_escHtml', '_escAttr', '_insertLink']);
  const importFieldsSlice = declarations(convertSrc, ['_rapierImportFields']);

  let sheetsRequested = 0;
  let resolveSheets;
  const sheetsPromise = new Promise(resolve => { resolveSheets = resolve; });

  const mounted = new Map();
  let insertedHtml = null;
  let restoredRanges = 0;

  function makeDialogElement() {
    let html = '';
    const listeners = new Map();
    const input = {
      value: '',
      type: 'url',
      tagName: 'INPUT',
      checked: true,
      disabled: false,
      focus() {},
      select() {},
      addEventListener() {},
    };
    const okBtn = {
      disabled: false,
      dataset: {act: 'ok'},
      focus() {},
      closest: sel => sel === '[data-act]' ? okBtn : null,
    };
    const cancelBtn = {
      disabled: false,
      dataset: {act: 'cancel'},
      focus() {},
      closest: sel => sel === '[data-act]' ? cancelBtn : null,
    };
    const statusEl = {textContent: '', hidden: true, toggleAttribute() {}};
    const roleDialog = {setAttribute() {}, removeAttribute() {}};
    const overlay = {
      id: '',
      className: '',
      get innerHTML() { return html; },
      set innerHTML(v) {
        html = v;
        if (/type="checkbox"/.test(v)) input.type = 'checkbox';
      },
      remove() { mounted.delete(this.id); },
      contains: () => false,
      querySelector(sel) {
        if (sel === '.link-dialog__input' || sel.startsWith('[data-field=')) return input;
        if (sel === '[data-act="ok"]') return okBtn;
        if (sel === '[data-act="cancel"]') return cancelBtn;
        if (sel === '.link-dialog__status') return statusEl;
        if (sel === '[role="dialog"]') return roleDialog;
        return null;
      },
      querySelectorAll() { return []; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
      _input: input,
      _okBtn: okBtn,
    };
    return overlay;
  }

  const blockEdit = {
    tagName: 'DIV',
    classList: {contains: cls => cls === 'block-edit'},
    closest: sel => sel === '.block-edit' ? blockEdit : null,
    focus() {},
  };
  const textNode = {nodeType: 3, parentElement: blockEdit};
  const liveRange = {
    collapsed: true,
    startContainer: textNode,
    commonAncestorContainer: textNode,
    cloneRange() { return {...this}; },
  };

  const ctx = vm.createContext({
    Node: {TEXT_NODE: 3},
    AbortController,
    Date,
    Promise,
    String,
    Array,
    Number,
    requestAnimationFrame: fn => fn(),
    matchMedia: () => ({matches: true}),
    showToast(msg) { throw new Error('unexpected toast: ' + msg); },
    srAnnounce() {},
    _rapierNotesPart: null,
    _rapierUserMutationBlocked: () => false,
    _rapierSelectWordAroundCaret: () => null,
    _rapierMutationStamp: () => 'stamp-1',
    _rapierMutationStampIsCurrent: s => s === 'stamp-1',
    _rapierMutationStampSharesDocument: s => s === 'stamp-1',
    _rapierDialogRuntime: {serial: 0, active: null},
    _rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
    _rapierEngineDialogSubmitAdmission: () => true,
    _rapierBeginEngineDialog(overlay, onCancel) {
      mounted.set(overlay.id, overlay);
      const state = {
        close() { mounted.delete(overlay.id); ctx._rapierDialogRuntime.active = null; return true; },
        cancel() { mounted.delete(overlay.id); ctx._rapierDialogRuntime.active = null; onCancel?.(); return true; },
      };
      ctx._rapierDialogRuntime.active = state;
      return state;
    },
    _rangeInsertHTML(html) { insertedHtml = html; },
    _rapierPartReady(id) {
      assert.equal(id, 'sheets');
      sheetsRequested++;
      return sheetsPromise;
    },
    document: {
      activeElement: null,
      getElementById: id => mounted.get(id) || null,
      createElement: tag => {
        assert.equal(tag, 'dialog');
        return makeDialogElement();
      },
    },
    window: {
      getSelection: () => ({
        rangeCount: 1,
        getRangeAt: () => liveRange,
        removeAllRanges() {},
        addRange() { restoredRanges++; },
      }),
    },
  });
  ctx.globalThis = ctx;

  vm.runInContext(coreSlice + '\n' + importFieldsSlice, ctx);
  assert.equal(typeof ctx._openLinkDialog, 'undefined', '_openLinkDialog is absent before sheets loads');
  assert.equal(typeof ctx._openFieldDialog, 'undefined', '_openFieldDialog is absent before sheets loads');
  assert.equal(sheetsRequested, 0, 'silent before first dialog action');

  ctx._insertLink();
  assert.equal(sheetsRequested, 1, 'first _insertLink requests sheets part');
  assert.equal(mounted.has('rapier-link-dialog'), false, 'dialog waits for sheets part');

  const movedDialogsSlice = declarations(engineSrc, ['_openFieldDialog', '_rapierLinkAddress', '_openLinkDialog']);
  vm.runInContext(movedDialogsSlice, ctx);
  resolveSheets(true);
  await sheetsPromise;
  await new Promise(resolve => setImmediate(resolve));

  const linkOverlay = mounted.get('rapier-link-dialog');
  assert.ok(linkOverlay, '#rapier-link-dialog mounted as soon as sheets resolved');
  linkOverlay._input.value = 'example.com/docs';
  linkOverlay.dispatch('click', {target: linkOverlay._okBtn});
  assert.equal(restoredRanges, 1, 'restores captured selection range');
  assert.equal(insertedHtml, '<a href="https://example.com/docs">https://example.com/docs</a>');

  const fieldsPromise = ctx._rapierImportFields({
    title: 'import DOCX',
    fields: [{label: 'Keep original format', type: 'toggle', value: true}],
  });
  const fieldOverlay = mounted.get('rapier-field-dialog');
  assert.ok(fieldOverlay, '#rapier-field-dialog mounted');
  fieldOverlay.dispatch('click', {target: fieldOverlay._okBtn});
  const values = await fieldsPromise;
  assert.deepEqual(values, [true]);
});
