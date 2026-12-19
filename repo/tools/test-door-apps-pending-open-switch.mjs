import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, realBudgetBinding, authHeaders, APPS_CAPABILITIES} from './witnesses/_hosted-lib.mjs';
import {functionSource, SOURCE_ROOT} from './witnesses/_export-source-lib.mjs';

test('Apps editor already showing a document switches to a newly created fenced document whose open returns outcome pending', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  let session = null, serial = 0;
  const send = async (method, params, notify = false) => {
    const response = await handleMcp(new Request('https://rapier.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        ...await authHeaders(env),
        ...(session ? {'Mcp-Session-Id': session} : {}),
      },
      body: JSON.stringify(notify ? {jsonrpc: '2.0', method, params} : {jsonrpc: '2.0', id: ++serial, method, params}),
    }), env);
    session = response.headers.get('Mcp-Session-Id') || session;
    return response.status === 202 ? null : response.json();
  };
  await send('initialize', {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'claude-ai', version: '1'}});
  await send('notifications/initialized', {}, true);

  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const metadata = result => object(result?._meta?.rapier) ? result._meta.rapier : {};
  const toolData = result => metadata(result).open || result?.structuredContent;

  const firstOpen = (await send('tools/call', {name: 'open', arguments: {text: '# First\n\nOpening words.\n', filename: 'first.md'}})).result;
  const firstData = toolData(firstOpen);
  assert.equal(firstData.outcome, 'created');
  assert.equal(firstData.created, true);

  const fenced = '# Second\n\n```rapier-paint id=sun alt="A sunset" seed=3\n{"strokes":[{"brush":"dieterle/round-1","colour":"#e8603c","size":30,"points":[[100,200,0.7],[300,200,0.8]]}]}\n```\n';
  const secondOpen = (await send('tools/call', {name: 'open', arguments: {text: fenced, filename: 'second.md'}})).result;
  const secondData = toolData(secondOpen);
  assert.equal(secondData.outcome, 'pending');
  assert.equal(secondData.created, true);
  assert.equal(secondData.resumed, false);

  const switches = [];
  const state = vm.createContext({
    Math,
    globalThis: {},
    object,
    metadata,
    toolData,
    validToken: value => typeof value === 'string' && /^rpr_[A-Za-z0-9_-]{43}(?:[A-Za-z0-9_-]{43})?$/.test(value),
    rememberEditorKey() {},
    modeButtons: [],
    paintModeButton() {},
    editorPage: '',
    openConverter: async () => {},
    setStatus() {},
    failed(error) { throw error; },
    captureIncoming() {},
    schedule() {},
    hydrateHostFile: async result => result,
    switchDocument: async (data, result) => { switches.push({document: data.document, snapshotId: metadata(result).snapshot?.documentId}); },
    token: firstData.document,
    base: metadata(firstOpen).snapshot,
    status: 'ready',
    receiveSequence: 1,
    latestOpenSequence: 1,
    pendingFileResult: null,
    fileOpenEpoch: 0,
    switching: false,
    openingSwitch: false,
    closed: false,
    closing: false,
    deferredOpen: null,
    fileHydrations: new Map(),
    hydratedFiles: new Set(),
    fileBindings: new Map(),
    homeRequested: false,
  });
  vm.runInContext(functionSource(SOURCE_ROOT, 'agent/apps.js', 'receive'), state);

  await state.receive({
    structuredContent: {outcome: 'pending', document: secondData.document},
    _meta: {rapier: {snapshot: metadata(secondOpen).snapshot}},
  });
  assert.equal(switches.length, 0);

  await state.receive(secondOpen);
  assert.equal(switches.length, 1);
  assert.equal(switches[0].document, secondData.document);
  assert.equal(switches[0].snapshotId, metadata(secondOpen).snapshot.documentId);

  const resumedPending = structuredClone(firstOpen);
  Object.assign(toolData(resumedPending), {outcome: 'pending', created: false, resumed: true});
  state.token = secondData.document;
  state.receiveSequence = 2;
  await state.receive(resumedPending);
  assert.equal(switches.length, 2);
  assert.equal(switches[1].document, firstData.document);
});
