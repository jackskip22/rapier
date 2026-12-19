#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const {PAGE_TOOLS, DOOR_ONLY_TOOLS, annotations, publishedSchema} = await import(
  pathToFileURL(path.join(root, 'agent/catalog.mjs')).href
);
const {inspect} = await import(pathToFileURL(path.join(root, 'tools/size-ledger.mjs')).href);
const {createKernel, createState} = await import(pathToFileURL(path.join(root, 'agent/kernel.mjs')).href);
const {boundedResult, modelReply} = await import(pathToFileURL(path.join(root, 'agent/page-result.mjs')).href);

function expectedWebMcpDescriptors(tools = PAGE_TOOLS) {
  return tools.map(tool => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: publishedSchema(tool.inputSchema),
    annotations: annotations(tool.effect, 'webmcp'),
  }));
}

function expectedWebMcpTuples(tools = PAGE_TOOLS) {
  return tools.map(tool => [
    tool.name,
    tool.title,
    tool.description,
    publishedSchema(tool.inputSchema),
    annotations(tool.effect, 'webmcp'),
  ]);
}

function tuplesToDescriptors(tuples) {
  return tuples.map(([name, title, description, inputSchema, toolAnnotations]) => ({
    name,
    title,
    description,
    inputSchema,
    annotations: toolAnnotations,
  }));
}

export function verifyWebMcpStubDescriptors(actual, tools = PAGE_TOOLS) {
  const expected = JSON.parse(JSON.stringify(expectedWebMcpDescriptors(tools)));
  const normalized = JSON.parse(JSON.stringify(actual));
  assert.equal(Array.isArray(normalized), true, 'WebMCP stand-in descriptors must be an array');
  assert.equal(normalized.length, expected.length, 'WebMCP stand-in count must match PAGE_TOOLS');
  for (let i = 0; i < expected.length; i++) {
    assert.deepEqual(normalized[i], expected[i], `WebMCP stand-in descriptor drifted for tool "${expected[i].name}"`);
  }
}

function extractEmittedDescriptors(editorJs) {
  const start = editorJs.indexOf('[["open","Open Rapier"');
  assert(start >= 0, 'compiled rapier-editor.js must carry the build-generated WebMCP descriptor table');
  let depth = 0;
  let inString = false;
  let escape = false;
  let end = -1;
  for (let i = start; i < editorJs.length; i++) {
    const ch = editorJs[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert(end > start, 'compiled WebMCP descriptor table must terminate cleanly');
  const parsed = vm.runInNewContext('(' + editorJs.slice(start, end) + ')');
  return tuplesToDescriptors(parsed);
}

function createChrome156ModelContext() {
  const active = new Map();
  const history = [];
  const events = [];
  return {
    active,
    history,
    events,
    async registerTool(tool, options = {}) {
      if (options.signal?.aborted) return;
      if (active.has(tool.name)) {
        const err = new Error('Duplicate tool name');
        err.name = 'InvalidStateError';
        throw err;
      }
      const entry = {tool, options, aborted: false};
      active.set(tool.name, entry);
      history.push(entry);
      events.push({type: 'toolchange', op: 'register', name: tool.name});
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          entry.aborted = true;
          if (active.get(tool.name) === entry) {
            active.delete(tool.name);
            events.push({type: 'toolchange', op: 'abort', name: tool.name});
          }
        }, {once: true});
      }
    },
    async getTools() {
      return [...active.values()]
        .map(({tool}) => ({
          name: tool.name,
          title: tool.title || '',
          description: tool.description,
          inputSchema: structuredClone(tool.inputSchema),
          annotations: structuredClone(tool.annotations),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async executeTool(registered, input = {}, options = {}) {
      const live = active.get(registered.name);
      if (!live) throw new Error(`Tool "${registered.name}" is not registered`);
      events.push({type: 'toolactivated', name: registered.name});
      const out = await live.tool.execute(structuredClone(input), options);
      return JSON.stringify(out);
    },
  };
}

function buildPartsSandbox({
  protocol = 'https:',
  hasModelContext = true,
  webdriver = false,
  appsHost = false,
  pairedDoc = undefined,
  carriedAgentTag = false,
  sealed = false,
} = {}) {
  const partsSrcRaw = fs.readFileSync(path.join(root, 'editor/parts.js'), 'utf8');
  assert(
    partsSrcRaw.includes('/* RAPIER_WEBMCP_TOOLS */ null'),
    'editor/parts.js must carry the build-time /* RAPIER_WEBMCP_TOOLS */ null slot, never a hand-kept copy'
  );
  const injected = partsSrcRaw.replace(
    '/* RAPIER_WEBMCP_TOOLS */ null',
    () => JSON.stringify(expectedWebMcpTuples())
  );

  const mc = hasModelContext ? createChrome156ModelContext() : undefined;
  let needCalls = 0;
  let agentLoaded = false;

  const kernel = createKernel({
    state: createState({id: 'doc-1', filename: 'notes.md', text: '# Heading\n\nInitial line.\n'}),
    host: {reveal: async () => ({ok: true})},
    clock: () => 1700000000000,
    mintId: prefix => prefix + webcrypto.randomUUID().replaceAll('-', ''),
  });

  const realRegistrations = new Map();
  const realFailures = new Map();
  let realOwner = null;

  const makeEl = id => ({
    id,
    tagName: 'DIV',
    hidden: false,
    dataset: {},
    style: {},
    classList: {add() {}, remove() {}, toggle() {}, contains: () => false},
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => ({textContent: '', replaceChildren() {}, focus() {}}),
    querySelectorAll: () => [],
    cloneNode: () => makeEl(id),
    after() {},
  });

  const infoOverlay = makeEl('info-overlay');
  const agentScriptTag = {id: 'rapier-part-agent', tagName: 'SCRIPT', type: 'application/rapier-runtime'};

  const sandbox = {
    console,
    Date, Math, Set, Map, Object, Array, String, Number, Boolean, Promise, Error, TypeError, RegExp, Symbol,
    AbortController, AbortSignal, DOMException, structuredClone,
    crypto: webcrypto,
    setTimeout: (fn, ms = 0) => { if (ms < 200) setImmediate(fn); return 1; },
    clearTimeout() {},
    queueMicrotask,
    addEventListener() {},
    removeEventListener() {},
    RAPIER_APPS_HOST: appsHost,
    RAPIER_PAIRED_DOCUMENT: pairedDoc,
    _rapierBootFactsPublished: {then: () => ({then: () => ({})})},
    _rapierBootstrapRuntime: {complete: true, failed: false},
    _rapierEmbed: {active: false, framed: false, local: false, connected: false, loaded: false, hostOrigin: ''},
    _rapierUi: {refs: {infoOverlay}},
    _rapierErrorWords: err => String(err?.message || err),
    _rapierProgressOpen: () => ({set() {}, end() {}}),
    openDialog() {},
    closeDialog() {},
    showToast() {},
    location: {protocol, origin: 'https://rapier.website'},
    navigator: {webdriver, onLine: true},
    document: {
      readyState: 'complete',
      documentElement: {dataset: {}, classList: {contains: () => false}},
      modelContext: mc,
      getElementById: id => {
        if (id === 'info-overlay') return infoOverlay;
        if (id === 'rapier-part-agent' && carriedAgentTag) return agentScriptTag;
        return null;
      },
      querySelector: () => null,
      querySelectorAll: () => (carriedAgentTag ? [agentScriptTag] : []),
      addEventListener() {},
      removeEventListener() {},
      createElement: () => makeEl('el'),
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  async function installRealAgentBrowser() {
    if (agentLoaded) return;
    agentLoaded = true;
    const browser = {
      status: () => ({
        available: realRegistrations.size > 0,
        ready: true,
        registered: [...realRegistrations.keys()],
        failures: Object.fromEntries(realFailures),
      }),
      nameAtDoor() {},
      async executeWebMcp(name, args, options = {}) {
        const ctrl = realRegistrations.get(name);
        if (!ctrl?.execute) return {outcome: 'refused', reason: 'host_not_connected'};
        return ctrl.execute(args, options);
      },
      async refresh() {
        if (typeof sandbox._rapierRetireWebMcpStub === 'function') {
          await sandbox._rapierRetireWebMcpStub('', true).catch(() => {});
        }
        const owner = sandbox.document.modelContext;
        if (sandbox.location.protocol === 'file:' || !owner?.registerTool) {
          if (typeof sandbox._rapierRetireWebMcpStub === 'function') sandbox._rapierRetireWebMcpStub();
          return browser.status();
        }
        realOwner = owner;
        for (const tool of PAGE_TOOLS) {
          if (appsHost && tool.name === 'open') continue;
          if (realRegistrations.has(tool.name)) continue;
          if (typeof sandbox._rapierRetireWebMcpStub === 'function') {
            sandbox._rapierRetireWebMcpStub(tool.name);
          }
          const controller = new AbortController();
          const execute = async (args, options = {}) => {
            if (controller.signal.aborted || owner !== realOwner) {
              return {outcome: 'refused', reason: 'host_not_connected'};
            }
            const res = await kernel.invoke(tool.name, args, {
              actor: 'agent',
              principal: 'webmcp',
              transport: 'webmcp',
              requestId: webcrypto.randomUUID(),
              signal: options.signal || controller.signal,
            });
            const reply = modelReply(tool.name, res, {notesVersions: false});
            return boundedResult(reply, {readOnly: tool.effect === 'read'});
          };
          controller.execute = execute;
          realRegistrations.set(tool.name, controller);
          try {
            await owner.registerTool({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: publishedSchema(tool.inputSchema),
              annotations: annotations(tool.effect, 'webmcp'),
              execute,
            }, {signal: controller.signal});
          } catch (err) {
            controller.abort();
            realRegistrations.delete(tool.name);
            realFailures.set(tool.name, String(err?.name || 'registration_failed'));
          }
        }
        if (typeof sandbox._rapierRetireWebMcpStub === 'function') sandbox._rapierRetireWebMcpStub();
        return browser.status();
      },
    };
    sandbox.RapierAgentBrowser = browser;
    queueMicrotask(() => { void browser.refresh(); });
  }

  let loadingPromise = null;
  sandbox.RapierParts = {
    has: id => id === 'agent',
    ready: id => id === 'agent' && agentLoaded,
    sealed: () => sealed,
    status: id => ({status: id === 'agent' && agentLoaded ? 'ready' : carriedAgentTag ? 'carried' : 'absent'}),
    pin: () => ({label: 'Agent'}),
    check: async () => {},
    warm() {},
    need: id => {
      assert.equal(id, 'agent');
      needCalls++;
      loadingPromise ||= new Promise(resolve => setImmediate(resolve)).then(installRealAgentBrowser);
      return loadingPromise;
    },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(injected, ctx);
  return {
    ctx,
    sandbox,
    mc,
    kernel,
    getNeedCalls: () => needCalls,
    isAgentLoaded: () => agentLoaded,
    realFailures,
  };
}

test('WebMCP stand-ins: build-time slot matches PAGE_TOOLS and drift check rejects any schema/description/annotation drift', () => {
  assert.deepEqual(DOOR_ONLY_TOOLS, ['feedback'], 'feedback remains Door-only in agent/catalog.mjs');
  const buildSrc = fs.readFileSync(path.join(root, 'tools/build.mjs'), 'utf8');
  assert(buildSrc.includes('RAPIER_WEBMCP_TOOLS'), 'tools/build.mjs must populate /* RAPIER_WEBMCP_TOOLS */ from PAGE_TOOLS');

  const canonical = expectedWebMcpDescriptors();
  verifyWebMcpStubDescriptors(canonical);

  const driftedDesc = structuredClone(canonical);
  driftedDesc[0].description += ' (stale)';
  assert.throws(() => verifyWebMcpStubDescriptors(driftedDesc), /drifted for tool "open"/);

  const driftedSchema = structuredClone(canonical);
  delete driftedSchema[2].inputSchema.properties.revision;
  assert.throws(() => verifyWebMcpStubDescriptors(driftedSchema), /drifted for tool "edit"/);

  const driftedAnnotations = structuredClone(canonical);
  driftedAnnotations[1].annotations.readOnlyHint = false;
  assert.throws(() => verifyWebMcpStubDescriptors(driftedAnnotations), /drifted for tool "read"/);

  const driftedCount = canonical.slice(0, -1);
  assert.throws(() => verifyWebMcpStubDescriptors(driftedCount), /count must match PAGE_TOOLS/);

  const pagePath = path.join(root, 'rapier.html');
  if (fs.existsSync(pagePath)) {
    const pageHtml = fs.readFileSync(pagePath, 'utf8');
    assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
    const coreEditor = inspect(pageHtml).text('rapier-editor.js');
    const emitted = extractEmittedDescriptors(coreEditor);
    verifyWebMcpStubDescriptors(emitted);
  }
});

test('WebMCP stand-ins: Chrome 156 plain open registers all 7 PAGE_TOOLS without loading agent, and concurrent first calls hand off cleanly', async () => {
  const h = buildPartsSandbox();
  vm.runInContext('_rapierSyncAgentWebMcp()', h.ctx);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  assert.equal(h.getNeedCalls(), 0, 'plain open on Chrome 156 must NOT load agent part');
  assert.equal(h.isAgentLoaded(), false);

  const listed = await h.mc.getTools();
  assert.deepEqual(
    listed.map(t => t.name),
    ['convert', 'edit', 'export', 'open', 'read', 'show', 'undo'],
    'getTools() returns all 7 WebMCP PAGE_TOOLS in alphabetical order before agent loads'
  );
  const byCatalogOrder = PAGE_TOOLS.map(pt => listed.find(t => t.name === pt.name));
  verifyWebMcpStubDescriptors(byCatalogOrder);

  const readTool = listed.find(t => t.name === 'read');
  const editTool = listed.find(t => t.name === 'edit');
  const [readRaw, editRaw] = await Promise.all([
    h.mc.executeTool(readTool, {}),
    h.mc.executeTool(editTool, {revision: 0, changes: [{old: 'Initial line.', new: 'Updated via stand-in.'}]}),
  ]);

  const readRes = JSON.parse(readRaw);
  const editRes = JSON.parse(editRaw);
  assert.equal(h.isAgentLoaded(), true, 'first tool call loaded agent part');
  assert.equal(readRes.outcome, 'ok');
  assert.equal(editRes.outcome, 'applied');
  assert.equal(h.kernel.snapshot().text, '# Heading\n\nUpdated via stand-in.\n');
  assert.deepEqual(Object.fromEntries(h.realFailures), {}, 'zero Duplicate tool name errors during replacement');
  assert.equal((await h.mc.getTools()).length, PAGE_TOOLS.length, 'no tool is registered twice after replacement');
});

test('WebMCP stand-ins: loading agent for another reason replaces stand-ins cleanly, and webdriver/recovery/Door/saved-copy/file:/non-WebMCP rules hold', async () => {
  {
    const h = buildPartsSandbox();
    vm.runInContext('_rapierSyncAgentWebMcp()', h.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(h.getNeedCalls(), 0);
    assert.equal((await h.mc.getTools()).length, PAGE_TOOLS.length);

    await h.sandbox.RapierParts.need('agent');
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    assert.equal(h.isAgentLoaded(), true);
    assert.deepEqual(Object.fromEntries(h.realFailures), {}, 'loading agent independently replaces stand-ins with zero errors');
    assert.equal((await h.mc.getTools()).length, PAGE_TOOLS.length);
  }

  {
    const h = buildPartsSandbox({webdriver: true});
    vm.runInContext('_rapierSyncAgentWebMcp()', h.ctx);
    assert.equal(h.getNeedCalls(), 1, 'navigator.webdriver loads agent at once');
  }

  {
    const h = buildPartsSandbox();
    vm.runInContext('_rapierSyncAgentWebMcp({documentId: "doc-1", revision: 1})', h.ctx);
    assert.equal(h.getNeedCalls(), 1, 'recovery loads agent at once');
  }

  {
    const hApps = buildPartsSandbox({appsHost: true});
    vm.runInContext('_rapierSyncAgentWebMcp()', hApps.ctx);
    assert.equal(hApps.getNeedCalls(), 1, 'RAPIER_APPS_HOST loads agent at once');

    const hPaired = buildPartsSandbox({pairedDoc: 'paired-doc-id'});
    vm.runInContext('_rapierSyncAgentWebMcp()', hPaired.ctx);
    assert.equal(hPaired.getNeedCalls(), 1, 'RAPIER_PAIRED_DOCUMENT loads agent at once');
  }

  {
    const hSaved = buildPartsSandbox({carriedAgentTag: true, sealed: true});
    vm.runInContext('_rapierSyncAgentWebMcp()', hSaved.ctx);
    assert.equal(hSaved.getNeedCalls(), 1, 'saved offline copy carrying id="rapier-part-agent" loads carried agent at once');
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    assert.equal(hSaved.isAgentLoaded(), true);
    assert.equal((await hSaved.mc.getTools()).length, PAGE_TOOLS.length);
    assert.equal(hSaved.mc.history.length, PAGE_TOOLS.length, 'saved offline copy registered real tools directly without stand-ins');
  }

  {
    const hFile = buildPartsSandbox({protocol: 'file:', carriedAgentTag: true, sealed: true});
    vm.runInContext('_rapierSyncAgentWebMcp()', hFile.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(hFile.getNeedCalls(), 0, 'file: page does not load agent on plain open');
    assert.equal((await hFile.mc.getTools()).length, 0, 'file: page registers nothing on document.modelContext');
  }

  {
    const hPlain = buildPartsSandbox({hasModelContext: false});
    vm.runInContext('_rapierSyncAgentWebMcp()', hPlain.ctx);
    await new Promise(r => setImmediate(r));
    assert.equal(hPlain.getNeedCalls(), 0, 'browser without document.modelContext loads nothing');
  }
});
