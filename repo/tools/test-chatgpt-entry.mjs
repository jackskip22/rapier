// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE, MAX_TEXT_BYTES} from '../agent/catalog.mjs';
import {fileInput, readHostFile, readHostBytes, createHostFileBinding} from '../agent/host-files.mjs';
import {stubRuntime, rpc, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const appsSource = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
const closureTree = acorn.parse(appsSource, {ecmaVersion: 'latest'});
const closureDecls = new Map();
for (const node of closureTree.body[0].expression.callee.body.body) {
  if (node.type === 'FunctionDeclaration') {
    closureDecls.set(node.id.name, appsSource.slice(node.start, node.end));
  } else if (node.type === 'VariableDeclaration') {
    for (const row of node.declarations) {
      if (row.id.type === 'Identifier') {
        closureDecls.set(row.id.name, node.kind + ' ' + appsSource.slice(row.start, row.end) + ';');
      }
    }
  }
}

function bindApps(names, overrides = {}) {
  const storage = new Map();
  const state = {
    Blob,
    File,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    URL,
    AbortController,
    ReadableStream,
    structuredClone,
    setTimeout,
    clearTimeout,
    crypto,
    atob,
    btoa,
    console,
    listeners: new AbortController(),
    origin: 'https://chatgpt.com',
    closed: false,
    closing: false,
    switching: false,
    openingSwitch: false,
    initialized: true,
    pairedId: null,
    modelAvailable: false,
    status: 'ready',
    token: 'rpr_' + 'a'.repeat(43),
    base: null,
    incoming: null,
    version: 0,
    incomingVersion: 0,
    presentationBlocked: false,
    agentAccess: null,
    withheld: false,
    dirty: false,
    flight: null,
    composing: false,
    editEpoch: 0,
    uploadRunning: false,
    importRunning: false,
    homeDialog: null,
    homeRequested: false,
    boundFile: null,
    fileOpenEpoch: 0,
    pendingFileResult: null,
    receiveSequence: 0,
    latestOpenSequence: 0,
    deferredOpen: null,
    fileHydrations: new Map(),
    fileAttempts: new Map(),
    hydratedFiles: new Set(),
    fileBindings: new Map(),
    editorKeys: new Map(),
    editorTransports: new Map(),
    liveBindings: new Map(),
    materialFlight: null,
    exportWork: null,
    capabilities: {},
    localStorage: {
      getItem: key => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, val) => storage.set(key, String(val)),
    },
    document: {
      createElement: tag => ({
        tagName: tag.toUpperCase(),
        type: '',
        textContent: '',
        className: '',
        dataset: {},
        style: {},
        addEventListener() {},
        click() {},
      }),
    },
    RapierHostFiles: {fileInput, readHostFile, readHostBytes, createHostFileBinding},
    RapierAgentCatalog: {
      MAX_TEXT_BYTES,
      validateInput: () => {},
      getTool: () => ({inputSchema: {}}),
    },
    RAPIER_FILE_DOWNLOAD_ORIGINS: ['https://files.chatgpt.example'],
    window: {openai: null},
    host: {
      notify() {},
      sheet: spec => ({...spec, open: true, close() { this.open = false; }}),
      snapshot: async () => null,
      prepareSave: async () => true,
      isSavePrepared: () => true,
      readFile: async (blob, name) => ({
        text: await blob.text(),
        filename: name,
        docKind: /\.md$/i.test(name) ? 'markdown' : undefined,
      }),
      importCurrent: () => true,
      acceptImport() {},
      replaceDocument: async () => ({outcome: 'applied'}),
      acknowledge: async () => ({ok: true}),
    },
    request: async () => ({}),
    call: async () => ({}),
    setStatus(next) { state.status = next; },
    publishModelContext: async () => {},
    contextChanged() {},
    schedule() {},
    joinLive: async () => false,
    unlock() {},
    lock() {},
    failed(err) { throw err; },
    openedLocally: null,
    ...overrides,
  };
  state.globalThis = state;
  const ctx = vm.createContext(state);
  const code = [
    'object',
    'same',
    'documentMetadata',
    'validToken',
    'snapshot',
    'metadata',
    'toolData',
    'viewVersion',
    'canImport',
    'canUpload',
    ...names,
  ]
    .filter((name, idx, arr) => arr.indexOf(name) === idx)
    .map(name => {
      const decl = closureDecls.get(name);
      assert.ok(decl, `Missing declaration ${name} in agent/apps.js`);
      return decl;
    })
    .join('\n');
  vm.runInContext(code, ctx);
  return state;
}

test('entrypoints metadata & Door admission: hosted open declares global, thread and file (.md, .svg, .jxl) entrypoints; Apps open {} opens home while headless refuses', async () => {
  const hosted = mcpDescriptors({uiResource: UI_RESOURCE});
  const plain = mcpDescriptors();

  assert.equal(hosted.length, 8);
  assert.deepEqual(
    hosted.map(t => t.name),
    ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'],
  );

  const openHosted = hosted.find(t => t.name === 'open');
  const openPlain = plain.find(t => t.name === 'open');
  assert.deepEqual(openHosted._meta['openai/ui'], {
    entrypoints: [
      {type: 'global'},
      {type: 'thread'},
      {type: 'file', extensions: ['.md', '.svg', '.jxl']},
    ],
  });
  assert.equal(openPlain._meta?.['openai/ui'], undefined);
  assert.equal(openHosted.annotations?.readOnlyHint, false);

  for (const tool of hosted) {
    if (tool.name !== 'open') assert.equal(tool._meta?.['openai/ui'], undefined);
    assert.equal(tool._meta?.['openai/extensions']?.['mentions/search'], undefined);
  }

  const hostedBytes = Buffer.byteLength(
    JSON.stringify({tools: hosted.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}))}),
    'utf8',
  );
  const plainBytes = Buffer.byteLength(
    JSON.stringify({tools: plain.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}))}),
    'utf8',
  );
  assert.ok(hostedBytes <= 14485, `hosted tools/list bytes ${hostedBytes} > 14485`);
  assert.ok(plainBytes <= 14109, `plain tools/list bytes ${plainBytes} > 14109`);

  const env = stubRuntime();
  const headlessEmpty = await rpc(env, 'tools/call', {name: 'open', arguments: {}});
  assert.equal(headlessEmpty.result?.isError, true);
  assert.equal(toolValue(headlessEmpty.result).reason, 'invalid_arguments');

  const appsEmpty = await appsRpc(env, 'tools/call', {name: 'open', arguments: {}});
  assert.equal(appsEmpty.result?.isError, undefined);
  assert.equal(appsEmpty.result?._meta?.rapier?.home, true);
  assert.equal(toolValue(appsEmpty.result).outcome, 'created');
});

test('global and thread entrypoints: Apps open {} launches Your documents home sheet with mocked window.openai and omits missing host actions', async () => {
  const env = stubRuntime();
  const appsEmpty = await appsRpc(env, 'tools/call', {name: 'open', arguments: {}});
  const sheets = [];

  const withHost = bindApps(
    [
      'recentHostFiles',
      'rememberHostFile',
      'button',
      'uploadCurrent',
      'showHome',
      'rememberEditorKey',
      'captureIncoming',
      'learnAccess',
      'adoptHostFile',
      'holdBaseLedger',
      'heldLedger',
      'joinedLive',
      'receive',
      'loadIncoming',
    ],
    {
      token: '',
      modelTextFor: new Set(),
      librarySaveFor: new Set(),
      libraryAfterEdit: () => {},
      window: {
        openai: {
          selectFiles: async () => [],
          getFileDownloadUrl: async () => ({downloadUrl: 'https://files.chatgpt.example/a'}),
          uploadFile: async () => ({fileId: 'f1'}),
        },
      },
      host: {
        notify() {},
        sheet: spec => {
          const s = {...spec, open: true, close() { this.open = false; }};
          sheets.push(s);
          return s;
        },
        snapshot: async () => ({
          documentId: appsEmpty.result._meta.rapier.snapshot.documentId,
          revision: 0,
          text: '',
          filename: 'untitled.md',
          docKind: 'markdown',
          journal: [],
        }),
        replaceDocument: async () => ({outcome: 'applied'}),
        acknowledge: async () => ({ok: true}),
      },
      acknowledged: () => true,
      _rapierSourceText: () => '',
      _rapierLedgerCapture: () => null,
    },
  );

  await withHost.receive(appsEmpty.result);
  await withHost.loadIncoming(true);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].title, 'Your documents');
  const labelsWithHost = sheets[0].body.flat().map(el => el.textContent).filter(Boolean);
  assert.ok(labelsWithHost.includes('Open from ChatGPT Files'));
  assert.ok(labelsWithHost.includes('Save to ChatGPT Files'));

  const sheetsBare = [];
  const withoutHost = bindApps(['recentHostFiles', 'button', 'showHome'], {
    base: appsEmpty.result._meta.rapier.snapshot,
    window: {},
    host: {
      sheet: spec => {
        const s = {...spec, open: true, close() { this.open = false; }};
        sheetsBare.push(s);
        return s;
      },
    },
  });
  withoutHost.showHome();
  assert.equal(sheetsBare.length, 1);
  const labelsWithoutHost = sheetsBare[0].body.flat().map(el => el.textContent).filter(Boolean);
  assert.ok(!labelsWithoutHost.includes('Open from ChatGPT Files'));
  assert.ok(!labelsWithoutHost.includes('Save to ChatGPT Files'));
});

test('library saving: exportFile, saveCurrent({forceSaveAs: true}), uploadCurrent and converter saveFile pass {library: true} to mocked window.openai.uploadFile and no-op when absent', async () => {
  class TrustedEvent { isTrusted = true; }
  const uploads = [];
  let widgetState = {};

  const state = bindApps(
    [
      'recentHostFiles',
      'rememberHostFile',
      'rememberFileCopy',
      'exportFile',
      'saveCurrent',
      'uploadCurrent',
      'converterArtifacts',
      'converterArtifact',
      'converterRun',
      'converterSaving',
      'converterSave',
      'converterState',
      'saveFile',
    ],
    {
      Event: TrustedEvent,
      base: {documentId: 'doc-1', revision: 1, text: '<svg xmlns="http://www.w3.org/2000/svg"/>', filename: 'logo.svg', docKind: 'code'},
      window: {
        openai: {
          get widgetState() { return widgetState; },
          setWidgetState: async next => { widgetState = next; },
          uploadFile: async (file, options) => {
            uploads.push({
              name: file.name,
              type: file.type,
              bytes: new Uint8Array(await file.arrayBuffer()),
              options: structuredClone(options),
            });
            return {fileId: `lib_${uploads.length}`};
          },
        },
      },
      host: {
        notify() {},
        prepareSave: async () => true,
        isSavePrepared: () => true,
        snapshot: async () => ({
          documentId: 'doc-1',
          revision: 1,
          generation: 1,
          text: '<svg xmlns="http://www.w3.org/2000/svg"/>',
          filename: 'logo.svg',
          docKind: 'code',
        }),
      },
    },
  );

  const mdOk = await state.exportFile(new Blob(['# Hello\n'], {type: 'text/markdown'}), 'readme.md');
  assert.equal(mdOk, true);
  assert.deepEqual(uploads[0].options, {library: true});
  assert.equal(uploads[0].name, 'readme.md');
  assert.equal(uploads[0].type, 'text/markdown');

  const docxOk = await state.exportFile(new Blob([new Uint8Array([0x50, 0x4b, 0x03, 0x04])]), 'report.docx');
  assert.equal(docxOk, true);
  assert.deepEqual(uploads[1].options, {library: true});
  assert.equal(uploads[1].type, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

  const receipt = await state.saveCurrent({forceSaveAs: true, returnReceipt: true});
  assert.equal(receipt.status, 'dispatched');
  assert.deepEqual(uploads[2].options, {library: true});
  assert.equal(uploads[2].name, 'logo.svg');
  assert.equal(uploads[2].type, 'image/svg+xml;charset=utf-8');

  const upOk = await state.uploadCurrent(new TrustedEvent());
  assert.equal(upOk, true);
  assert.deepEqual(uploads[3].options, {library: true});
  assert.equal(uploads[3].type, 'image/svg+xml');

  const convOk = await state.saveFile(new Blob([new Uint8Array([0xff, 0x0a])]), 'shot.jxl');
  assert.equal(convOk, true);
  assert.deepEqual(uploads[4].options, {library: true});
  assert.equal(uploads[4].type, 'image/jxl');

  const recent = state.recentHostFiles();
  assert.equal(recent[0].fileId, 'lib_5');
  assert.equal(recent[0].fileName, 'shot.jxl');
  assert.equal(recent.length, 5);

  const noHostState = bindApps(['exportFile'], {window: {openai: {}}});
  assert.equal(await noHostState.exportFile(new Blob(['hi']), 'hi.md'), false);

  const unconfirmedState = bindApps(['recentHostFiles', 'rememberHostFile', 'exportFile'], {
    window: {openai: {uploadFile: async () => ({})}},
  });
  assert.equal(await unconfirmedState.exportFile(new Blob(['hi']), 'hi.md'), false);
  assert.equal(unconfirmedState.recentHostFiles().length, 0);

  let chatgptUploads = 0;
  const chatgptState = bindApps(['recentHostFiles', 'rememberHostFile', 'exportFile'], {
    capabilities: {downloadFile: {}},
    window: {openai: {uploadFile: async () => { chatgptUploads++; return {fileId: 'lib_chatgpt'}; }}},
    request: async method => { throw new Error('must not ask ' + method + ' in ChatGPT'); },
  });
  assert.equal(await chatgptState.exportFile(new Blob(['# GPT\n'], {type: 'text/markdown'}), 'gpt.md'), true);
  assert.equal(chatgptUploads, 1);

  let downloadCalled = false;
  const mcpDownloadState = bindApps(['exportFile'], {
    capabilities: {downloadFile: {}},
    window: {},
    request: async method => {
      assert.equal(method, 'ui/download-file');
      downloadCalled = true;
      return {};
    },
  });
  assert.equal(await mcpDownloadState.exportFile(new Blob(['# MCP\n'], {type: 'text/markdown'}), 'mcp.md'), true);
  assert.equal(downloadCalled, true);
});

test('file entrypoint (.md, .svg, .jxl) & selectFiles: hydrates Markdown, SVG and binary JPEG XL behind feature detection and no-ops without host capability', async () => {
  const documentToken = 'rpr_' + 'b'.repeat(43);
  const jxlBytes = new Uint8Array([0xff, 0x0a, 0x98, 0x80, 0x10, 0x55, 0xfe, 0xc3]);
  const svgSource = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M2 2h12v12H2z"/></svg>';
  const mdSource = '# Heading\n\nBody paragraph.\n';

  function makeOpening(filename) {
    return {
      structuredContent: {document: documentToken, created: true, outcome: 'created'},
      _meta: {
        rapier: {
          snapshot: {documentId: 'doc-host', revision: 0, text: '', filename, docKind: 'markdown'},
          fileHydration: {id: 'hyd-' + filename, status: 'pending', baseRevision: 0},
        },
      },
    };
  }

  let rpcCount = 0;
  const bareHost = bindApps(['chatFileId', 'readChatFile', 'hydrateHostFile'], {
    capabilities: {},
    request: async () => { rpcCount++; return {}; },
  });
  const skipped = await bareHost.hydrateHostFile(makeOpening('notes.md'), {
    name: 'notes.md',
    resourceUri: 'file:///desk/notes.md',
  });
  assert.equal(skipped, null);
  assert.equal(rpcCount, 0);

  for (const [capShape, fileName, body, expectedKind] of [
    [{extensions: {'openai/resource': {}}}, 'notes.md', mdSource, 'markdown'],
    [{experimental: {'openai/resource': {}}}, 'figure.svg', svgSource, 'code'],
  ]) {
    const commits = [];
    const writes = [];
    const st = bindApps(['chatFileId', 'readChatFile', 'hydrateHostFile'], {
      capabilities: capShape,
      request: async (method, params) => {
        if (method === 'resources/read') {
          return {
            contents: [
              {
                uri: params.uri,
                blob: Buffer.from(body, 'utf8').toString('base64'),
                _meta: {'openai/resource': {writable: true, etag: 'etag-1'}},
              },
            ],
          };
        }
        if (method === 'openai/resources/write') {
          writes.push(params);
          return {outcome: 'saved', etag: 'etag-2'};
        }
        return {};
      },
      call: async (name, args) => {
        assert.equal(name, 'document.commit');
        commits.push(args);
        return {
          structuredContent: {document: documentToken, version: 1},
          _meta: {
            rapier: {
              snapshot: {documentId: 'doc-host', revision: 1, text: args.text, filename: args.filename, docKind: args.docKind},
            },
          },
        };
      },
    });

    const file = {name: fileName, resourceUri: 'file:///desk/' + fileName};
    const hydrated = await st.hydrateHostFile(makeOpening(fileName), file);
    assert.ok(hydrated);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].docKind, expectedKind);
    assert.equal(commits[0].text, body);

    const binding = st.fileBindings.get(documentToken);
    assert.ok(binding);
    const updated = body + '\n';
    assert.equal(await binding.store.save(updated), true);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ifMatch, 'etag-1');
    assert.equal(writes[0].text, updated);
  }

  const converterAdded = [];
  let commitCalledForJxl = false;
  const jxlState = bindApps(
    [
      'CHAT_PICTURE_BYTES',
      'PICTURE_TYPES',
      'chatPictures',
      'chatLinks',
      'converterRun',
      'converterState',
      'converterSave',
      'converterReports',
      'deliverConverter',
      'tellAssistant',
      'megabytes',
      'traceBytes',
      'converterFiles',
      'missedWords',
      'rememberChatLinks',
      'tellConverter',
      'openConverter',
      'chatFileId', 'readChatFile', 'hydrateHostFile',
    ],
    {
      status: 'opening',
      capabilities: {extensions: {'openai/resource': {}}},
      _rapierPartAvailable: part => part === 'jxl',
      _rapierPartReady: async () => true,
      _rapierJxlPart: {
        state: {open: false, revision: 1, settings: {to: 'jxl'}},
        open() { this.state.open = true; },
        changed() {},
        settled() {},
        configure() {},
        add(files) { converterAdded.push(...files); },
        has: () => false,
        say() {},
      },
      request: async (method, params) => {
        if (method === 'resources/read') {
          return {
            contents: [
              {
                uri: params.uri,
                mimeType: 'image/jxl',
                blob: Buffer.from(jxlBytes).toString('base64'),
                _meta: {'openai/resource': {writable: true, etag: 'etag-jxl'}},
              },
            ],
          };
        }
        return {};
      },
      call: async () => { commitCalledForJxl = true; return {}; },
    },
  );

  await assert.rejects(
    readHostFile(jxlState.request, {name: 'photo.jxl', resourceUri: 'file:///desk/photo.jxl'}, 4096),
  );
  const jxlHydrated = await jxlState.hydrateHostFile(makeOpening('photo.jxl'), {
    name: 'photo.jxl',
    resourceUri: 'file:///desk/photo.jxl',
  });
  assert.equal(jxlHydrated, null);
  assert.equal(commitCalledForJxl, false);
  assert.equal(jxlState.fileBindings.size, 0);
  assert.equal(jxlState.status, 'converter');
  assert.equal(converterAdded.length, 1);
  assert.equal(converterAdded[0].name, 'photo.jxl');
  assert.deepEqual(new Uint8Array(await converterAdded[0].arrayBuffer()), jxlBytes);

  class TrustedClick { isTrusted = true; }
  const openedDocs = [];
  const converterImported = [];
  let nextSelected = null;
  const importState = bindApps(
    ['CHAT_PICTURE_BYTES', 'recentHostFiles', 'rememberHostFile', 'fileOriginAllowed', 'hostDownload', 'importFile'],
    {
      Event: TrustedClick,
      fetch: async url => ({
        ok: true,
        headers: {get: () => null},
        body: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(url.endsWith('.jxl') ? jxlBytes : new TextEncoder().encode(svgSource));
            ctrl.close();
          },
        }),
      }),
      window: {
        openai: {
          selectFiles: async () => [nextSelected],
          getFileDownloadUrl: async ({fileId}) => ({downloadUrl: `https://files.chatgpt.example/${fileId}`}),
        },
      },
      openConverter: async ({localFiles}) => { converterImported.push(...localFiles); },
      openDocument: async args => { openedDocs.push(args); return true; },
    },
  );

  nextSelected = {fileId: 'sample.jxl', fileName: 'sample.jxl', mimeType: 'image/jxl'};
  assert.equal(await importState.importFile(new TrustedClick()), true);
  assert.equal(converterImported.length, 1);
  assert.equal(converterImported[0].name, 'sample.jxl');
  assert.deepEqual(new Uint8Array(await converterImported[0].arrayBuffer()), jxlBytes);

  nextSelected = {fileId: 'badge.svg', fileName: 'badge.svg', mimeType: 'image/svg+xml'};
  assert.equal(await importState.importFile(new TrustedClick()), true);
  assert.equal(openedDocs.length, 1);
  assert.equal(openedDocs[0].filename, 'badge.svg');
  assert.equal(openedDocs[0].docKind, 'code');
});
