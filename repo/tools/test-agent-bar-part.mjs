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

test('Row 1 manifest: agent part owns editor/agent-bar.js and agent/presence.js and stays carried', () => {
  const agent = PARTS.find(part => part.id === 'agent');
  assert(agent, 'tools/parts.mjs must declare the agent part');
  assert.equal(agent.fetched, undefined, 'agent part must be carried in saved copies');
  assert(agent.scripts.includes('editor/agent-bar.js'), 'agent part must own editor/agent-bar.js');
  assert(agent.scripts.includes('agent/presence.js'), 'agent part must own agent/presence.js');
  assert(
    agent.scripts.indexOf('editor/agent-bar.js') < agent.scripts.indexOf('agent/browser.js') &&
    agent.scripts.indexOf('agent/presence.js') < agent.scripts.indexOf('agent/browser.js'),
    'agent-bar.js and presence.js must run before agent/browser.js in agent part'
  );
  const gradle = fs.readFileSync(path.join(root, 'android/app/build.gradle.kts'), 'utf8');
  assert(gradle.includes('"rapier-agent-*.txt"'), 'android/app/build.gradle.kts must stage rapier-agent-*.txt');
});

test('Row 1 built artifact: rapier.html drops #agent-note, agent-bar, presence, and wait prompts from core', () => {
  const pageHtml = fs.readFileSync(path.join(root, 'rapier.html'), 'utf8');
  assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], [], 'rapier.html must have no inline part elements');

  const artifact = inspect(pageHtml);
  const coreUi = artifact.text('rapier-ui.html');
  const coreEditor = artifact.text('rapier-editor.js');

  assert(!coreUi.includes('id="agent-note"'), '#agent-note must be out of core rapier-ui.html');
  assert(!coreEditor.includes('WAITING FOR YOU'), 'editor/agent-bar.js status words must be out of core rapier-editor.js');
  assert(!coreEditor.includes('rapier:agent-self'), 'agent/presence.js storage owner must be out of core rapier-editor.js');
  assert(!coreEditor.includes('context_handle_not_applicable'), '_rapierWaitForUser implementation must be out of core rapier-editor.js');
  assert(!coreEditor.includes('rapier-agent-presence-style'), '_rapierAgentMarker style injection must be out of core rapier-editor.js');

  const portablePath = path.join(root, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portableHtml = fs.readFileSync(portablePath, 'utf8');
    assert(portableHtml.includes('id="rapier-part-agent"'), 'saved copy dist/chatgpt/rapier.html must carry id="rapier-part-agent"');
  }

  const shareSrc = fs.readFileSync(path.join(root, 'editor/share.js'), 'utf8');
  assert(shareSrc.includes("RapierParts.element('agent'") || shareSrc.includes('options.agentHistory'), 'Share carries agent when agentHistory is chosen');
});

async function makeSandbox() {
  const partsDoorSrc = fs.readFileSync(path.join(root, 'editor/parts.js'), 'utf8');
  const agentBarSrc = fs.readFileSync(path.join(root, 'editor/agent-bar.js'), 'utf8');
  const presenceSrc = fs.readFileSync(path.join(root, 'agent/presence.js'), 'utf8');
  const humanMessage = await import(pathToFileURL(path.join(root, 'agent/human-message.mjs')).href);

  const elements = new Map();
  const makeEl = (tag, id = '') => {
    const listeners = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      value: '',
      placeholder: '',
      textContent: '',
      dataset: {},
      style: {},
      children: [],
      parentElement: null,
      isConnected: true,
      classList: {
        add: (...names) => names.forEach(n => classes.add(n)),
        remove: (...names) => names.forEach(n => classes.delete(n)),
        contains: n => classes.has(n),
      },
      setAttribute(k, v) { this['attr:' + k] = String(v); },
      getAttribute(k) { return this['attr:' + k] ?? null; },
      removeAttribute(k) { delete this['attr:' + k]; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatch(type, extra = {}) {
        for (const fn of [...(listeners.get(type) || [])]) {
          fn({type, target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...extra});
        }
      },
      append(...nodes) {
        for (const n of nodes) this.appendChild(n);
      },
      appendChild(node) {
        if (!node) return node;
        if (node.fragments) {
          for (const child of node.fragments) this.appendChild(child);
          return node;
        }
        node.parentElement = this;
        this.children.push(node);
        return node;
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      querySelector(sel) {
        if (sel === '.agent-note__said') return elements.get('__said');
        if (sel === '.agent-note__who') return elements.get('__who');
        if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
        return null;
      },
      querySelectorAll() { return []; },
      closest() { return null; },
      getBoundingClientRect: () => ({top: 100, bottom: 140, left: 20, right: 200, width: 180, height: 40}),
      focus() {},
    };
    if (id) elements.set(id, el);
    return el;
  };

  for (const id of [
    'info-overlay', 'navigator-overlay', 'agent-row', 'agent-row-who', 'agent-row-state',
    'agent-row-under', 'agent-row-said', 'agent-row-jump', 'agent-row-follow',
    'agent-row-note', 'agent-row-note-input', 'agent-row-send', 'agent-row-queued',
    'agent-self', 'agent-self-name', 'scroll-fab', 'scroll-fab-acorn', 'scroll-fab-mark',
  ]) {
    const el = makeEl('div', id);
    if (id === 'agent-row') el.hidden = true;
    if (id === 'navigator-overlay') el.setAttribute('aria-hidden', 'true');
  }
  const body = makeEl('body', '');

  let needCalls = 0;
  let agentLoaded = false;

  const sandbox = {
    console,
    Date,
    Math,
    Set,
    Map,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    RegExp,
    Symbol,
    DOMException,
    CSS: {escape: String},
    crypto: {randomUUID: () => 'uuid-1'},
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    location: {protocol: 'https:', origin: 'https://rapier.website'},
    navigator: {webdriver: false, onLine: true},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    _rapierBootFactsPublished: {then: () => ({then: () => ({})})},
    _rapierUi: {refs: {infoOverlay: elements.get('info-overlay')}},
    openDialog() {},
    closeDialog() {},
    showToast() {},
    _rapierNow: () => 1000,
    _rapierDocumentIdentity: () => ({authority: 'doc-1', epoch: 1}),
    _rapierIdentityIsCurrent: id => id?.authority === 'doc-1' && id?.epoch === 1,
    _rapierFlatSurface: () => false,
    _rapierLiveContexts: new Map(),
    _rapierRecentTransactions: () => [],
    _rapierStructureDocKind: () => '',
    _rapierStructureRuntime: {active: 0, identity: null},
    _rapierStructureActiveHere: () => false,
    _rapierOutlineFromBlocks: () => [],
    _rapierRefreshScrollFabs() {},
    _rapierApplyModalIsolation() {},
    _rapierCurrentSelectionTarget: () => null,
    RapierAgentCatalog: {clipHumanMessage: humanMessage.clipHumanMessage},
    rapier: {
      identity: {authority: 'doc-1', epoch: 1},
      revision: {settled: 1, generation: 1},
      document: {docKind: 'markdown', filename: 'note.md', blocks: [], source: {length: 0, readSlice: () => '', integrity: () => ({chars: 0, fnv: '', adler: ''})}},
      view: {mode: 'edit', restoreToken: 1},
      access: {readOnly: false},
      compare: {active: false},
      composition: {block: null, source: null},
      sourceTransition: {busy: false},
      undo: {flatBurstOpen: false},
    },
    document: {
      readyState: 'complete',
      documentElement: {dataset: {}, classList: {contains: () => false}},
      body,
      activeElement: null,
      getElementById: id => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      createElementNS: (_ns, tag) => makeEl(tag),
      createElement(tag) {
        if (tag === 'template') {
          const tpl = {
            _html: '',
            content: {fragments: []},
            set innerHTML(html) {
              this._html = html;
              if (html.includes('id="agent-note"')) {
                const note = makeEl('div', 'agent-note');
                note.hidden = true;
                const open = makeEl('button', 'agent-note-open');
                const who = makeEl('span', '__who');
                const said = makeEl('span', '__said');
                open.append(who, said);
                const paint = makeEl('button', 'agent-note-paint'); paint.hidden = true;
                const undo = makeEl('button', 'agent-note-undo'); undo.hidden = true;
                const go = makeEl('button', 'agent-note-go'); go.hidden = true;
                note.append(open, paint, undo, go);
                this.content.fragments = [note];
              }
            },
            get innerHTML() { return this._html; },
          };
          return tpl;
        }
        return makeEl(tag);
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox._RAPIER_WAIT_HANDLE_LIMIT = 128;
  sandbox._rapierWaitRuntime = Object.seal({pending: null});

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
        vm.runInContext(agentBarSrc + '\n' + presenceSrc, ctx);
        sandbox.RapierAgentBrowser = {refresh: async () => true, nameAtDoor() {}};
      }
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(partsDoorSrc, ctx);
  return {
    elements,
    sandbox,
    ctx,
    get needCalls() { return needCalls; },
    get agentLoaded() { return agentLoaded; },
  };
}

test('Row 1 VM behavior: silent on plain first open, mounts #agent-note and answers wait_for_user on first use', async () => {
  const view = await makeSandbox();
  const {elements, sandbox, ctx} = view;

  assert.equal(view.needCalls, 0, 'startup must not load agent part');
  assert.equal(elements.has('agent-note'), false, '#agent-note is not in DOM before agent loads');
  assert.equal(vm.runInContext('_rapierAgentBar.running', ctx), 0, 'idle _rapierAgentBar.running === 0 in core');
  assert.equal(sandbox._rapierWaitRuntime.pending, null, 'idle _rapierWaitRuntime.pending === null in core');

  vm.runInContext('_rapierSyncAgentWebMcp(false)', ctx);
  assert.equal(view.needCalls, 0, 'plain human first open must never fetch agent part');

  vm.runInContext('_rapierSyncAgentWebMcp(true)', ctx);
  await new Promise(r => setImmediate(r));
  assert.equal(view.needCalls, 1, 'agent recovery triggers first-use load of agent part');
  assert.equal(view.agentLoaded, true);
  assert(elements.has('agent-note'), 'loading agent part lazily mounts #agent-note');
  assert(elements.has('agent-note-undo') && elements.has('agent-note-paint') && elements.has('agent-note-go'), '#agent-note buttons mounted');

  const waitPromise = vm.runInContext("_rapierWaitForUser({event: 'message', prompt: 'Ready for review?', timeout_ms: 5000}, {signal: {aborted: false, throwIfAborted() {}, addEventListener() {}}})", ctx);
  await new Promise(r => setImmediate(r));
  assert(sandbox._rapierWaitRuntime.pending, 'wait_for_user parks pending wait');
  assert.equal(elements.get('agent-row').hidden, false, '#agent-row becomes visible during wait');
  assert.equal(elements.get('agent-row-state').textContent, 'WAITING FOR YOU');
  assert.equal(elements.get('__said').textContent, 'Ready for review?', '#agent-note displays prompt');

  const input = elements.get('agent-row-note-input');
  input.value = 'Looks good';
  elements.get('agent-row-note').dispatch('submit');
  const reply = await waitPromise;
  assert.equal(reply.outcome, 'message');
  assert.equal(reply.text, 'Looks good');
  assert.equal(sandbox._rapierWaitRuntime.pending, null, 'wait clears after human reply');

  elements.delete('agent-row');
  const fab = elements.get('scroll-fab');
  delete fab.dataset.presence;
  vm.runInContext("_rapierAgentBarMarkConnected({documentAuthority: 'doc-1', documentEpoch: 1}); _rapierAgentBarRender();", ctx);
  assert.equal(fab.dataset.presence, 'settled', 'with the headings panel not mounted, the scroll button shows the agent connected');
});

test('Row 1 VM behavior: document.read under one heading shows Reading under <heading> and across two headings shows Reading', async () => {
  const {elements, sandbox, ctx} = await makeSandbox();
  vm.runInContext('_rapierSyncAgentWebMcp(true)', ctx);
  await new Promise(r => setImmediate(r));

  sandbox.rapier.document.blocks = [
    {id: 1, raw: '# Methods'},
    {id: 2, raw: 'First step.'},
    {id: 3, raw: 'Second step.'},
    {id: 4, raw: '# Results'},
    {id: 5, raw: 'Outcome.'},
  ];
  sandbox._rapierOutlineFromBlocks = () => [
    {level: 1, label: 'Methods', blockIndex: 0},
    {level: 1, label: 'Results', blockIndex: 3},
  ];

  vm.runInContext(`
    _rapierAgentBar.invocations.add({
      id: 'read-1',
      operation: 'document.read',
      blocks: [2, 3],
      structural: false,
      painting: false,
      painted: '',
      ask: false,
      documentAuthority: 'doc-1',
      documentEpoch: 1,
    });
    _rapierAgentBarRender();
  `, ctx);
  assert.equal(elements.get('agent-row').hidden, false);
  assert.equal(elements.get('agent-row-state').textContent, 'WORKING');
  assert.equal(elements.get('agent-row-under').textContent, 'Reading under Methods');

  vm.runInContext(`
    _rapierAgentBar.invocations.clear();
    _rapierAgentBar.invocations.add({
      id: 'read-2',
      operation: 'document.read',
      blocks: [2, 5],
      structural: false,
      painting: false,
      painted: '',
      ask: false,
      documentAuthority: 'doc-1',
      documentEpoch: 1,
    });
    _rapierAgentBarRender();
  `, ctx);
  assert.equal(elements.get('agent-row-state').textContent, 'WORKING');
  assert.equal(elements.get('agent-row-under').textContent, 'Reading');
});
