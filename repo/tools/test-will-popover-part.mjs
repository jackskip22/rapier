#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const {PARTS} = await import(pathToFileURL(path.join(root, 'tools/parts.mjs')).href);
const {inspect} = await import(pathToFileURL(path.join(root, 'tools/size-ledger.mjs')).href);
const {EXTRACTED_PARTS} = await import(pathToFileURL(path.join(root, 'tools/check-satellite-support.mjs')).href);

test('Row 2 manifest: agent part owns editor/will-popover.js and keeps it carried', () => {
  const agent = PARTS.find(part => part.id === 'agent');
  assert(agent, 'tools/parts.mjs must declare the agent part');
  assert.equal(agent.fetched, undefined, 'agent part must remain carried');
  assert(agent.scripts.includes('editor/will-popover.js'), 'agent part must own editor/will-popover.js');
  assert(fs.existsSync(path.join(root, 'editor/will-popover.js')), 'editor/will-popover.js must exist');
  assert(EXTRACTED_PARTS.includes('editor/will-popover.js'), 'EXTRACTED_PARTS must list editor/will-popover.js');
});

test('Row 2 built artifact: rapier.html drops #rapier-will-dialog popover from core while keeping Will grammar and plate display', () => {
  const pageHtml = fs.readFileSync(path.join(root, 'rapier.html'), 'utf8');
  assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

  const artifact = inspect(pageHtml);
  const coreEditor = artifact.text('rapier-editor.js');
  const coreShared = artifact.text('rapier-shared.js');

  assert(!coreEditor.includes('rapier-will-dialog'), '#rapier-will-dialog popover must be out of core rapier-editor.js');
  assert(!coreEditor.includes('write your intent, or choose another option'), 'Will popover commit validation must be out of core rapier-editor.js');
  assert(coreShared.includes('modules["agent/will.mjs"]='), 'agent/will.mjs stays in core for print and kernel-core');
  assert(coreEditor.includes('will-plate__law'), '.will-plate offline rendering stays in core');

  const portablePath = path.join(root, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portableHtml = fs.readFileSync(portablePath, 'utf8');
    assert(portableHtml.includes('id="rapier-part-agent"'), 'saved copy carries id="rapier-part-agent"');
  }
});

test('Row 2 VM behavior: marker-free docs never load agent, while first Will popover tap loads agent and opens dialog', async () => {
  const willMod = await import(pathToFileURL(path.join(root, 'agent/will.mjs')).href);
  const partsDoorSrc = fs.readFileSync(path.join(root, 'editor/parts.js'), 'utf8');
  const plateSrc = fs.readFileSync(path.join(root, 'editor/will-plate.js'), 'utf8');
  const popoverSrc = fs.readFileSync(path.join(root, 'editor/will-popover.js'), 'utf8');

  let needCalls = 0;
  let agentLoaded = false;
  let openedDialog = null;
  let docText = '# Plain Heading\n\nBody text without Will markers.\n';
  let blocks = [
    {id: 1, type: 'heading', raw: '# Plain Heading'},
    {id: 2, type: 'paragraph', raw: 'Body text without Will markers.'},
  ];

  const makeEl = (tag, id = '') => {
    const listeners = new Map();
    const attrs = new Map();
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      id,
      className: '',
      hidden: false,
      disabled: false,
      value: '',
      textContent: '',
      innerHTML: '',
      dataset: {},
      style: {},
      isConnected: true,
      children: [],
      classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
      remove() { this.isConnected = false; },
      focus() {},
      closest: () => null,
      querySelector(sel) {
        if (sel === '.will-controls__note') return {hidden: true, textContent: ''};
        if (sel === '.will-controls__intent-wrap') return {hidden: false};
        if (sel === '.will-controls__intent') return {value: '', disabled: false, focus() {}, select() {}, addEventListener() {}};
        if (sel.startsWith('input[value=')) return {checked: false, focus() {}};
        if (sel === 'input:checked') return {value: 'keep', focus() {}};
        return {focus() {}, addEventListener() {}};
      },
      querySelectorAll: () => [],
    };
  };

  const infoOverlay = makeEl('div', 'info-overlay');
  const sandbox = {
    console, Date, Math, Set, Map, Object, Array, String, Number, Boolean, Promise, Error, RegExp, Symbol, Uint8Array,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    crypto: {getRandomValues: arr => arr.fill(7), randomUUID: () => 'u1'},
    setTimeout: () => 11,
    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
    location: {protocol: 'https:', origin: 'https://rapier.website'},
    navigator: {webdriver: false, onLine: true},
    _rapierBootFactsPublished: {then: () => ({then: () => ({})})},
    _rapierUi: {refs: {infoOverlay}},
    openDialog() {},
    closeDialog() {},
    showToast() {},
    _rapierNow: () => 1000,
    _rapierMutationStamp: () => ({rev: 1}),
    _rapierMutationStampIsCurrent: () => true,
    _rapierMutationStampSharesDocument: () => true,
    _rapierOutlineRealm: () => 'blocks',
    _rapierOutlineFromBlocks: () => [{blockIndex: 0, id: 1, level: 1, label: 'Plain Heading'}],
    _rapierCurrentBodyBlockSpans: () => {
      let pos = 0;
      return blocks.map((b, idx) => {
        const start = pos;
        pos += b.raw.length + (idx < blocks.length - 1 ? 2 : 0);
        return {id: b.id, index: idx, start, end: start + b.raw.length};
      });
    },
    _rapierSourceText: () => docText,
    _rapierUserMutationBlocked: () => false,
    _rapierModalCancellable: () => true,
    _rapierBeginEngineDialog(overlay, retire) {
      openedDialog = overlay;
      return {cancel() { openedDialog = null; if (retire) retire(); }, close() { openedDialog = null; if (retire) retire(); }};
    },
    hideFormatToolbar() {},
    _rapierProgressOpen: () => ({set() {}, end() {}}),
    requestAnimationFrame: fn => { fn(); return 1; },
    _rapierErrorWords: err => String(err && err.message || err),
    _rapierSettlePendingDocumentChange: () => true,
    _rapierMarkdownBodyFromBlocks: bs => bs.map(b => b.raw).join('\n\n'),
    _rapierEngineDialogSubmitAdmission: () => true,
    _RAPIER_WAIT_HANDLE_LIMIT: 128,
    _rapierWaitRuntime: Object.seal({pending: null}),
    _RAPIER_PROTECTION_CHOICES: [
      {word: 'intent', law: 'edit'},
      {word: 'add-only', law: 'append'},
      {word: 'lock', law: 'keep'},
    ],
    _RAPIER_WILL_LAW_GLYPH: {edit: '<svg></svg>', append: '<svg></svg>', keep: '<svg></svg>'},
    _rapierWillMarkerOf: willMod.willMarkerOf,
    _rapierWillParse: willMod.parseWill,
    RapierAgentWill: willMod,
    rapier: {
      identity: {authority: 'doc-1', epoch: 1},
      revision: {settled: 1, generation: 1},
      document: {
        docKind: 'markdown',
        frontmatter: '',
        markdownPrefix: '',
        markdownTail: '',
        get blocks() { return blocks; },
        source: {contains: s => docText.includes(s)},
      },
      view: {mode: 'edit'},
      access: {readOnly: false},
    },
    document: {
      readyState: 'complete',
      documentElement: {dataset: {}, classList: {contains: () => false}},
      body: makeEl('body'),
      getElementById: id => id === 'info-overlay' ? infoOverlay : null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElement: tag => makeEl(tag),
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  sandbox.RapierParts = {
    has: id => id === 'agent',
    ready: id => id === 'agent' && agentLoaded,
    sealed: () => false,
    status: () => ({status: agentLoaded ? 'ready' : 'absent'}),
    pin: () => ({label: 'Agent'}),
    check: async () => {},
    warm() {},
    need: async id => {
      assert.equal(id, 'agent');
      needCalls++;
      if (!agentLoaded) {
        agentLoaded = true;
        vm.runInContext(popoverSrc, ctx);
      }
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(plateSrc + '\n' + partsDoorSrc, ctx);

  const plateHtml = vm.runInContext("_rapierWillPlateContent('keep', 'Hold exact wording')", ctx);
  assert(plateHtml.includes('lock') && plateHtml.includes('Hold exact wording'), '.will-plate renders in core without agent');
  vm.runInContext('_rapierWillPlateDecorate({querySelectorAll: () => []})', ctx);
  assert.equal(needCalls, 0, 'marker-free document must never fetch agent part');

  vm.runInContext('_rapierWillPopoverOpenDoor(1)', ctx);
  await new Promise(r => setImmediate(r));
  assert.equal(needCalls, 1, 'opening Will popover fetches agent part on first use');
  assert(openedDialog && openedDialog.id === 'rapier-will-dialog', 'first tap opens #rapier-will-dialog after loading agent');
});
