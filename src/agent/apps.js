(() => {
  'use strict';
  if (globalThis.RAPIER_APPS_HOST !== true || window.RapierMcpApp) return;

  const VERSION = '2026-01-26';
  const STRANDED_DRAFT_LIMIT = 8;
  const pending = new Map(), listeners = new AbortController();
  const nonce = crypto.randomUUID();
  let nextId = 0, origin = null, initialized = false, closed = false, closing = false, teardownFlight = null;
  let host, capabilities = {}, context = {}, token = '', base = null, incoming = null;
  let version = 0, incomingVersion = 0, presentationBlocked = false;
  let dirty = false, flight = null, switching = false;
  let lastFailure = null, composeTimer = 0, coalesceUntil = 0;
  const COMPOSING_IDLE_MS = 4000;
  let editEpoch = 0, lastEdit = 0, composing = false, contextEditing = false, contextEditingAt = 0;
  let staleContexts = 0, staleRevision = null, staleStuck = false;
  let running = null, timer = 0, failures = 0, connecting = null, notice;
  const modeButtons = [];
  const SOCKETLESS_SYNC_MS = 2000;
  const LIVE_CHECK_MS = 60000, LIVE_HTTP_MS = 21600000, LIVE_CATCH_UP_MS = 60000, QUIET_DELAYS = [1500, 5000, 15000, 30000, 60000, 120000, 300000];
  const TYPING_CONTEXT_MS = 15000, SETTLED_CONTEXT_MS = 4000;
  let liveNotice = null, syncedNotice = null, syncWanted = Infinity, catchUpAt = Infinity, lastSyncAt = 0, quietSyncs = 0, handedOver = null, otherLine = null, otherHeard = null;
  let timerAt = Infinity, checkTimer = 0, checkSentAt = 0, liveReady = '';
  let contextSentAt = 0, contextSentBusy = false, contextLeaseMs = 0, httpContextAt = Date.now();
  let unsubscribe, observer, locked = [], status = 'opening', openedLocally = null;
  const OPEN_WAIT_MS = 5000;
  let importRunning = false, uploadRunning = false, homeDialog, fileDialog, homeRequested = false;
  let boundFile = null, fileOpenEpoch = 0, pendingFileResult = null;
  let receiveSequence = 0, latestOpenSequence = 0, deferredOpen = null;
  const fileHydrations = new Map(), fileAttempts = new Map(), hydratedFiles = new Set(), fileBindings = new Map();
  const editorKeys = new Map(), editorTransports = new Map();
  const liveBindings = new Map();
  const modelTextFor = new Set(), MODEL_TEXT_CHARS = 12000;
  const librarySaveFor = new Set(), librarySaved = new Map(),
    LIBRARY_EDIT_MS = Number(globalThis.RAPIER_LIBRARY_EDIT_MS) > 0 ? Number(globalThis.RAPIER_LIBRARY_EDIT_MS) : 300000;
  let librarySaving = null, libraryTimer = 0;
  const chatLibrary = Object.freeze({
    available: () => typeof window.openai?.uploadFile === 'function' && typeof window.openai?.getFileDownloadUrl === 'function',
    save: async (text, fileName, mimeType) => {
      const result = await window.openai.uploadFile(new File([text], fileName, {type: mimeType}), {library: true});
      return typeof result?.fileId === 'string' && result.fileId ? result.fileId : null;
    },
    has: async fileId => { try { return !!(await window.openai.getFileDownloadUrl({fileId}))?.downloadUrl; } catch (_) { return false; } }
  });
  const textSum = async text => btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)), 0, 12)));
  let liveJoin = null, liveJoinAt = 0;
  let editorActivity = '';
  let contextFlight = null, contextFailedAt = -Infinity, contextTimer = 0, contextExpiryTimer = 0, contextEpoch = 0, contextSequence = 0, contextFailures = 0;
  let contextQueued = false, contextAck = null, contextIssue = '', unsubscribeContext;
  const pendingDrawingReceipts = new Map();
  let modelFlight = null, modelQueued = false, modelAvailable = true, modelFailures = 0, modelSent = '';
  let viewFlight = null, visualFlight = null, exportFlight = null, exportWork = null, materialFlight = null;
  const editorRequests = new Map();
  let editorFlight = null, editorResolving = false;
  let openingSwitch = false;
  let hostWork = null;
  let imageSupportNoticeStarted = false;
  let withheld = false, agentsShut = false;
  const pairedId = window.parent === window && typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string' &&
    /^w[su]_[A-Za-z0-9_-]{43}$/.test(globalThis.RAPIER_PAIRED_DOCUMENT) ? globalThis.RAPIER_PAIRED_DOCUMENT : null;
  let shareable = '', pairDialog = null, pairEscape = null;
  let agentsOut = null, disconnects = 0, heldBefore = false, heldAskedAt = 0;
  let agentAccess = null;
  let strandedDrafts = [];
  const viewed = new Set();

  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const same = (a, b) => !!a && !!b && a.documentId === b.documentId && a.text === b.text &&
    a.filename === b.filename && a.docKind === b.docKind;
  const actId = row => row.remoteTransactionId || row.id;
  const documentMetadata = value => ({filename: value.filename, docKind: value.docKind});
  function canonicalActs(value) {
    if (!Array.isArray(value?.journal)) throw new Error('CANONICAL_HISTORY_UNAVAILABLE');
    const ids = new Map(value.journal.map(row => [row.id, actId(row)]));
    const reference = id => ids.get(id) || id;
    return value.journal.map(row => ({id: actId(row), baseRevision: row.baseRevision, revision: row.revision,
      author: {...row.author}, operation: row.operation, createdAt: row.createdAt ?? null,
      ...(row.label !== undefined ? {label: row.label} : {}),
      ...(row.affectedBlockIds ? {affectedBlockIds: row.affectedBlockIds.slice()} : {}),
      ...(row.turnId ? {turnId: row.turnId} : {}),
      ...(row.sourceTransactionId ? {sourceTransactionId: reference(row.sourceTransactionId)} : {}),
      ...(row.sourceTransactionIds?.length ? {sourceTransactionIds: row.sourceTransactionIds.map(reference)} : {}),
      ...(row.reverts ? {reverts: reference(row.reverts)} : {}), ...(row.reapplies ? {reapplies: reference(row.reapplies)} : {}),
      splices: row.splices.map(splice => ({pos: splice.pos, removed: splice.removed, inserted: splice.inserted})),
      ...(row.metadata ? {metadata: structuredClone(row.metadata)} : {}),
      ...(Object.hasOwn(row, 'authored') ? {authored: structuredClone(row.authored)} : {})}));
  }
  function sameActs(one, other) {
    const [left, right] = [one, other].map(value => globalThis.RapierKernel.canonicalJson(canonicalActs(value).map(({label, affectedBlockIds, ...row}) =>
      ({...row, label: label ?? null, affectedBlockIds: affectedBlockIds || []}))));
    return left === right;
  }
  function localSuffix(local, acknowledged) {
    const rows = canonicalActs(local), known = new Set((acknowledged.journal || []).map(actId));
    const first = rows.findIndex(row => !known.has(row.id));
    if (first < 0) return [];
    const suffix = rows.slice(first);
    if (suffix.some(row => known.has(row.id))) throw new Error('CANONICAL_HISTORY_DIVERGED');
    return suffix;
  }
  function acknowledged(local, value = base) {
    if (!same(local, value)) return false;
    try {
      const ids = new Set(local.journal.map(actId));
      return localSuffix(local, value).length === 0 && (value.journal || []).every(row => ids.has(actId(row)));
    }
    catch (_) { return false; }
  }
  function replayLocalActs(before, rows, expected) {
    let text = before.text, metadata = documentMetadata(before), revision = rows[0]?.baseRevision;
    for (const row of rows) {
      if (row.baseRevision !== revision || row.revision !== revision + 1) throw new Error('CANONICAL_HISTORY_DIVERGED');
      text = RapierLedger._rapierTransformSplices(text, row.splices);
      metadata = RapierLedger._rapierTransformMetadata(metadata, row.metadata);
      if (text === null || !metadata) throw new Error('CANONICAL_HISTORY_DIVERGED');
      revision = row.revision;
    }
    if (expected && (text !== expected.text || metadata.filename !== expected.filename || metadata.docKind !== expected.docKind))
      throw new Error('CANONICAL_HISTORY_DIVERGED');
    return {text, ...metadata};
  }
  const validToken = value => typeof value === 'string' && (/^rpr_[A-Za-z0-9_-]{43}(?:[A-Za-z0-9_-]{43})?$/.test(value) || value === pairedId);
  const snapshot = value => object(value) && typeof value.documentId === 'string' &&
    value.documentId.length > 0 && value.documentId.length <= 256 && Number.isSafeInteger(value.revision) &&
    value.revision >= 0 && typeof value.text === 'string' && typeof value.filename === 'string' &&
    value.filename.length <= 512 && ['markdown', 'text', 'code'].includes(value.docKind);
  const visible = () => document.visibilityState !== 'hidden';
  const contextBusy = () => contextEditing && Date.now() - contextEditingAt < 3000;
  const editing = () => composing || contextBusy() || Date.now() - lastEdit < 1500;
  let contextRested = -1;
  function contextAgain(now) {
    if (contextQueued) return 80;
    if (!contextSentBusy || composing) return 5000;
    if (editing()) return Math.min(5000, Math.max(100, lastEdit + 1550 - now, contextEditing ? contextEditingAt + 3050 - now : 0));
    if (dirty || flight || contextRested === contextEpoch) return 5000;
    contextRested = contextEpoch; return 1000;
  }
  let handedBack = null;
  const unplaced = new Map(), unnamed = new Map();
  const nameless = rows => {
    const before = new Set(handedBack?.documentId === base.documentId ? handedBack.journal.map(actId) : []);
    return rows.map(row => {
      const {reverts, reapplies, sourceTransactionId, sourceTransactionIds, ...rest} = row, names = Object.entries({reverts, reapplies, sourceTransactionId, sourceTransactionIds}).filter(([, value]) => value);
      if (!names.flatMap(([, value]) => value).some(id => before.has(id) || unnamed.has(id))) return row;
      unnamed.set(row.id, Object.fromEntries(names)); return rest;
    });
  };
  const doorOwn = new WeakMap(), doorOwnOf = value => { while (doorOwn.has(value)) value = doorOwn.get(value); return value; };
  const wholeHistory = value => {
    const whole = journal => { const read = {...value, ...journal}; doorOwn.set(read, value); return read; };
    if (!object(value) || !Array.isArray(value.journal) || !handedBack || value.documentId !== handedBack.documentId) return value;
    const rows = value.journal.map(row => ({...row, ...unnamed.get(row.id), ...(!Object.hasOwn(row, 'authored') && unplaced.has(row.id) ? {authored: unplaced.get(row.id)} : {})}));
    if ((rows.length ? rows[0].baseRevision : value.revision) !== handedBack.revision) return whole({journal: rows});
    const ends = handedBack.journal.reduce((ends, row) => row.authored ? [...ends.filter(id => !row.authored.basis.includes(id)), row.id] : [row.id], []).sort();
    const placed = rows.map(row => unplaced.has(row.id) ? {...row, authored: unplaced.get(row.id)}
      : ends.length && row.authored?.basis.length === 0 ? {...row, authored: {...row.authored, basis: ends}} : row);
    return whole({journal: [...handedBack.journal, ...placed], historyComplete: handedBack.historyComplete});
  };
  const forgetOwn = () => { handedBack = null; unplaced.clear(); unnamed.clear(); };
  const metadata = result => {
    const meta = object(result?._meta?.rapier) ? result._meta.rapier : {};
    return !handedBack ? meta : {...meta, ...(meta.snapshot ? {snapshot: wholeHistory(meta.snapshot)} : {}),
      ...(meta.currentSnapshot ? {currentSnapshot: wholeHistory(meta.currentSnapshot)} : {})};
  };
  const toolData = result => metadata(result).open || result?.structuredContent;
  const viewVersion = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const canImport = () => typeof window.openai?.selectFiles === 'function' &&
    typeof window.openai?.getFileDownloadUrl === 'function';
  const canUpload = () => typeof window.openai?.uploadFile === 'function';
  const activeFile = () => boundFile?.document === token && boundFile.documentId === base?.documentId ? boundFile.store : null;
  const blockDirty = () => { const open = typeof _activeBlockEditContext === 'function' ? _activeBlockEditContext() : null, typed = open?.editDiv._rapierCheckpointFresh === true ? open.block : null; return typeof rapier === 'object' && Array.isArray(rapier?.document?.blocks) && rapier.document.blocks.some(block => block?.dirty && block !== typed) && !(!base && _rapierSourceText() === ''); };
  const fileDirty = () => !!activeFile() && (activeFile().pending || !activeFile().isSaved(base.text));
  const filePreserved = local => !activeFile() || (!activeFile().pending && (activeFile().isSaved(local.text) ||
    (boundFile.savedCopy?.text === local.text && boundFile.savedCopy.filename === local.filename)));

  function post(message) {
    if (closed || pairedId) return;
    if (origin === null && (message.method !== 'ui/initialize' || pending.get(message.id)?.method !== 'ui/initialize')) throw new Error('HOST_UNBOUND');
    window.parent.postMessage({jsonrpc: '2.0', ...message}, origin ?? '*');
  }

  function request(method, params, timeout = 20000) {
    if (closed) return Promise.reject(new Error('CLOSED'));
    if (pairedId) return method === 'tools/call' ? pageCall(params, timeout) : Promise.reject(new Error('HOST_UNAVAILABLE'));
    const id = `${nonce}:${++nextId}`;
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        pending.delete(id);
        reject(new Error('TIMEOUT'));
      }, timeout);
      pending.set(id, {resolve, reject, timeoutId, method});
      try { post({id, method, params}); }
      catch (error) { clearTimeout(timeoutId); pending.delete(id); reject(error); }
    });
  }

  async function pageCall(params, timeout) {
    try {
      const response = await fetch(globalThis.RAPIER_DOOR, {method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout), keepalive: leaving,
        headers: {'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': '2025-11-25'},
        body: JSON.stringify({jsonrpc: '2.0', id: `${nonce}:${++nextId}`, method: 'tools/call', params})});
      const body = await response.json();
      if (!object(body) || object(body.error) || !object(body.result)) throw Object.assign(new Error('HOST_REQUEST_FAILED'), {code: body?.error?.code});
      return body.result;
    } catch (error) {
      throw error?.name === 'TimeoutError' || error?.name === 'AbortError' ? new Error('TIMEOUT') : error;
    }
  }

  async function editorCall(params, timeout = 20000) {
    const transport = editorTransports.get(params.arguments?.document);
    if (!transport) throw new Error('EDITOR_UNBOUND');
    const body = JSON.stringify({jsonrpc: '2.0', id: `${nonce}:${++nextId}`, method: 'tools/call', params});
    const response = await fetch(transport.url, {method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout), keepalive: leaving && new Blob([body]).size < 60000,
      headers: {'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + transport.ticket, 'MCP-Protocol-Version': '2025-11-25'}, body});
    const answer = await response.json();
    if (!response.ok || answer.error || !object(answer.result)) throw new Error('EDITOR_REQUEST_FAILED');
    return answer.result;
  }

  function editorKeyFor(document) {
    if (pairedId) return document === pairedId && typeof globalThis.RAPIER_EDITOR_KEY === 'string' ? globalThis.RAPIER_EDITOR_KEY : '';
    return editorKeys.get(document) || '';
  }

  function rememberEditorKey(result, document = toolData(result)?.document) {
    const meta = metadata(result);
    if (!result?.isError && validToken(document) && (pairedId ? document === pairedId : meta.editorDocument === document) &&
        typeof meta.live?.url === 'string' && typeof meta.live?.key === 'string') {
      const first = !liveBindings.has(document);
      liveBindings.set(document, meta.live);
      if (document === token) { agentsShut = false; if (movedFrom && first) void keepMoved(); }
    }
    else if (!result?.isError && validToken(document) && meta.live?.stopped === true) { liveBindings.delete(document); if (document === token) agentsShut = true; }
    if (!result?.isError && validToken(document) && meta.editorDocument === document && meta.modelText === true) modelTextFor.add(document);
    if (!result?.isError && validToken(document) && meta.editorDocument === document && meta.librarySave === true) librarySaveFor.add(document);
    if (result?.isError || !validToken(document) || meta.editorDocument !== document ||
        typeof meta.editorKey !== 'string' || !meta.editorKey.length || meta.editorKey.length > 512) return;
    if (pairedId) {
      if (document === pairedId) globalThis.RAPIER_EDITOR_KEY = meta.editorKey;
    } else {
      editorKeys.set(document, meta.editorKey);
      if (movedFrom && document === token && Date.now() - movedAt > 600000) void keepMoved();
      if (typeof meta.editorTransport?.url === 'string' && typeof meta.editorTransport?.ticket === 'string') {
        const url = new URL(meta.editorTransport.url);
        if (url.pathname === '/editor' && !url.username && !url.password && !url.search && !url.hash &&
            (url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) editorTransports.set(document, meta.editorTransport);
      }
    }
  }

  function joinedLive() {
    const current = window.Rapier?.live?.status();
    return current?.active && current.documentId === base?.documentId ? current : null;
  }

  const AWAKE_MS = 120000, LISTEN_SILENT_MS = 60000, LISTEN_AGAIN_MS = 30000, LISTEN_JOIN_MS = 600000;
  let signAt = Date.now(), listening = null, listenRefusedAt = -Infinity, quickly = 0;
  const untouched = () => Date.now() - signAt >= AWAKE_MS;
  const resting = () => !!base && failures < 5 && !closed && !switching && visible() && !joinedLive() && !liveJoin && !dirty && !flight && !restoring &&
    !editing() && untouched() && (agentsShut || typeof liveBindings.get(token)?.way === 'string');
  function look() {
    listening?.abort(); listening = null;
    if (visible()) { quietSyncs = 0; void publishHumanContext(); schedule(0); }
  }
  function sign() {
    if (untouched() && !joinedLive()) liveRetryAt = Math.max(liveRetryAt, Date.now() + LIVE_RETRY_MS);
    signAt = Date.now();
    if (listening) look();
  }
  async function listen() {
    const {url, key, way} = liveBindings.get(token) || {}, mine = listening = new AbortController();
    clearTimeout(contextTimer);
    if (agentsShut) return;
    let heard = '', refused = false, silent = 0; const began = Date.now();
    try {
      const answer = await fetch(url.replace(/^ws/, 'http') + '/listen', {method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: mine.signal,
        body: [key, way, base.revision + ' ' + (base.line || '')].join('\n')});
      refused = !answer.ok;
      for (const words = answer.body?.getReader(), text = new TextDecoder(); words && !refused;) {
        silent = setTimeout(() => mine.abort(), LISTEN_SILENT_MS);
        const {done, value} = await words.read();
        clearTimeout(silent);
        if (done) break;
        heard += text.decode(value);
      }
    } catch (_) {
      clearTimeout(silent);
      if (listening === mine) await new Promise(done => setTimeout(done, LISTEN_AGAIN_MS));
      heard = 'again';
    }
    if (listening !== mine || refused && Date.now() - listenRefusedAt < 3600000) return;
    if (refused) listenRefusedAt = Date.now();
    quickly = heard.trim() === 'changed' && Date.now() - began < 3000 ? quickly + 1 : 0;
    if (quickly > 3) { await new Promise(done => setTimeout(done, 2000)); if (listening !== mine) return; }
    if (refused || heard.trim()) look(); else void listen();
  }

  const liveCarries = () => ['live', 'syncing'].includes(joinedLive()?.state);

  const LIVE_OFFLINE_MS = 8000, LIVE_RETRY_MS = 60000;
  let liveDownSince = 0, liveRetryAt = 0, freshLive = null, restoredNotice = null;
  let liveStops = 0, liveSince = 0, liveTaken = null;
  const liveStood = () => { if (liveSince && Date.now() - liveSince >= 10000) liveStops = 0; };
  let liveOpened = false;
  const restTry = () => { if (liveOpened) restLive(); else liveRetryAt = Date.now() + LIVE_RETRY_MS; };
  const restLive = () => { if (Date.now() >= liveRetryAt) liveRetryAt = Date.now() + Math.min(LIVE_RETRY_MS, 1000 * 2 ** ++liveStops); };
  let liveLine = null, doorAway = false;
  let laidOn = null;
  let documentForgotten = null;
  const blockedTries = new Set();
  function triesAgain(way) {
    const tried = way + ':' + base?.documentId + ':' + base?.revision;
    return !!base && !blockedTries.has(tried) && !!blockedTries.add(tried);
  }

  let awayTries = 0;
  function asksOnAway(result) {
    if (base || !awayTries && result.structuredContent?.reason !== 'page_away') return;
    const again = () => {
      if (closed || base || status !== 'unavailable') return;
      if (!visible()) return void setTimeout(again, 5000);
      failures = 0; schedule(0);
    };
    setTimeout(again, Math.min(300000, 5000 * 2 ** awayTries++));
  }

  let heldLedger = null;
  function holdBaseLedger() {
    if (!base || heldLedger?.base === base || _rapierSourceText() !== base.text) return;
    const ledger = _rapierLedgerCapture();
    if (ledger?.head.revision === base.revision) heldLedger = {base, ledger};
  }

  async function liveSessions() {
    const name = (globalThis.RapierStorage?.scope || location.pathname) + ':live';
    const database = await new Promise((resolve, reject) => {
      let late = false;
      const heard = inTime(() => { late = true; resolve(null); }), done = value => { heard(); if (late) value?.close(); else resolve(value); };
      Promise.resolve(indexedDB.databases?.()).then(all => {
        if (!all?.some(each => each.name === name)) return done(undefined);
        const at = indexedDB.open(name); at.onsuccess = () => done(at.result); at.onerror = () => done(null);
      }).catch(error => { heard(); reject(error); });
    });
    if (database === undefined) return {name, rows: []};
    if (!database) throw new Error('live_store_failed');
    const rows = await new Promise((resolve, reject) => {
      const store = database.transaction('sessions').objectStore('sessions'), keys = store.getAllKeys(), all = store.getAll();
      all.onsuccess = () => resolve(keys.result.map((key, at) => [key, all.result[at]])); all.onerror = () => reject(all.error);
    }).finally(() => database.close());
    return {name, rows};
  }
  const savedAhead = async value => Math.max(0, ...(await liveSessions()).rows.filter(([, session]) => session?.documentId === value.documentId && !session.private &&
    session.gen > value.revision && session.text !== value.text).map(([, session]) => session.gen));
  async function liveBrings(generation) {
    await joinLive().catch(failed);
    for (let tries = 0; tries < 100 && !closed; tries++) {
      const live = joinedLive();
      if (live && live.gen >= generation && live.state !== 'connecting') return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  let owesHere = false;
  async function joinLive(saved = false) {
    const link = liveBindings.get(token);
    if (untouched() && !joinedLive() && Date.now() - liveJoinAt < LISTEN_JOIN_MS) return false;
    if (!link || !base || flight || Date.now() < liveRetryAt || globalThis.RapierWorkerExecution.workerStartupRefused('rapier-live')) return false;
    if (liveJoin) return joinAnswer();
    const documentId = base.documentId;
    const fresh = freshLive === documentId || liveLine?.documentId === documentId && (base.line !== liveLine.line || base.revision !== liveLine.revision);
    const line = {documentId, line: base.line, revision: base.revision};
    if (fresh) {
      if (typeof _rapierSettlePendingDocumentChange === 'function' && !_rapierSettlePendingDocumentChange()) return false;
      if (_rapierSourceText() !== base.text && !saved) return false;
      heldLedger = null;
    }
    holdBaseLedger();
    const held = heldLedger?.base === base ? heldLedger.ledger : null;
    if (fresh && !held && !saved) return false;
    liveJoinAt = Date.now();
    liveJoin = window.Rapier.live.join({...link, documentId, filename: base.filename, view: true, ...(fresh ? {fresh: true, ...(owesHere ? {keepOld: true} : {})} : {}),
      baseline: {documentId, gen: base.revision, source: base.text, ...(held ? {ledger: held} : {})}}).then(value =>
      value?.documentId === documentId && base?.documentId === documentId).then(joined => {
      if (joined) liveLine = line;
      if (joined && fresh && freshLive === documentId) freshLive = null;
      return joined;
    }).finally(() => { liveJoin = null; });
    return joinAnswer();
  }

  async function joinAnswer() {
    if (Date.now() - liveJoinAt >= LIVE_OFFLINE_MS) { await endWaitingJoin(); return false; }
    let late = 0;
    const waited = new Promise(resolve => { late = setTimeout(resolve, Math.max(0, liveJoinAt + SOCKETLESS_SYNC_MS - Date.now()), false); });
    return Promise.race([liveJoin, waited]).finally(() => clearTimeout(late));
  }

  async function endWaitingJoin() {
    if (!liveJoin) return;
    await window.Rapier.live.leave?.();
    liveDownSince = 0; restTry(); freshLive = base.documentId;
  }

  function recordEditorActivity(event) {
    if (event?.isTrusted === true && base && token && !closed && !closing && !switching && visible()) editorActivity = token;
  }

  function call(name, args, timeout, human = false, exportKey) {
    if (!initialized || !object(capabilities.serverTools)) return Promise.reject(new Error('HOST_UNAVAILABLE'));
    const own = globalThis.RapierAgentCatalog?.getTool?.(name)?.visibility?.includes('app') ||
      (human && (['comments.write', 'comments.read', 'document.read'].includes(name) || name === 'comparison.present' && args?.action === 'close'));
    const editorKey = own ? (name === 'document.export_ack' && exportKey ? exportKey : editorKeyFor(args?.document)) : '';
    const asked = disconnects;
    const run = async () => {
      const visual = name === 'document.visual_ack' ? globalThis.RapierAgentVisual.visualAcknowledgement(args) : null;
      const wire = visual?.arguments || args;
      const params = {name, arguments: editorKey ? {...wire, editorKey} : wire};
      if (editorKey && !pairedId) params._meta = {'rapier/editorKey': editorKey};
      if (visual) params._meta = {...params._meta, 'rapier/visual': visual.metadata};
      if (editorKey && editorActivity === args?.document && ['document.commit', 'document.human_context'].includes(name)) {
        params._meta = {...params._meta, 'rapier/editorActivity': true};
        editorActivity = '';
      }
      const result = own && !pairedId ? await editorCall(params, timeout) : await request('tools/call', params, timeout);
      if (asked !== disconnects && name !== 'document.rotate_capability') {
        if (result?.isError) throw new Error('AGENTS_DISCONNECTED_MEANWHILE');
        return result;
      }
      rememberEditorKey(result, args?.document);
      if (pairedId && !result?.isError && Object.hasOwn(metadata(result), 'agentsOut')) {
        agentsOut = metadata(result).agentsOut;
        if (agentAccess === null) withheld = typeof agentsOut === 'string';
      }
      if (name !== 'document.pair_pending' && name !== 'document.pair_confirm') notePairing(result);
      return result;
    };
    return !own && host?.trackInvocation ? host.trackInvocation(name, args, run, crypto.randomUUID()) : run();
  }

  function finishHostWork() {
    const current = hostWork;
    hostWork = null;
    current?.();
  }

  let hostWorkPaints = false;
  const paintsIn = params => { try { return /rapier-(?:water|paint)\b|\\?"(?:kind|recognized)\\?"\s*:\s*\\?"paint/.test(JSON.stringify(params?.arguments ?? null)); } catch (_) { return false; } };
  function streamHostWork(params) {
    if (hostWork && (hostWorkPaints || !paintsIn(params))) return;
    beginHostWork(params);
  }

  let waterProbe = 'unknown', waterProbing = null;
  function waterState() {
    if (!waterProbing) waterProbing = (async () => {
      const gpu = globalThis.navigator?.gpu;
      if (!gpu) return 'unavailable';
      const adapter = await gpu.requestAdapter({powerPreference: 'high-performance'});
      if (!adapter) return 'unavailable';
      const info = adapter.info || {};
      const software = info.isFallbackAdapter === true ||
        /swiftshader|llvmpipe|lavapipe|softpipe|microsoft basic render|\bwarp\b/i.test([info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' '));
      if (software && globalThis.__rapierWaterSoftwareTest !== true) return 'unavailable';
      const device = await adapter.requestDevice();
      device.destroy();
      return 'verified';
    })().catch(() => 'unavailable').then(value => { waterProbe = value; contextChanged(); return value; });
    return waterProbe;
  }

  function beginHostWork(params) {
    finishHostWork();
    hostWorkPaints = paintsIn(params);
    if (!host?.trackInvocation || !token || params?.arguments?.document !== token) return;
    const done = new Promise(resolve => { hostWork = resolve; });
    void host.trackInvocation('agent', params.arguments,
      () => done, crypto.randomUUID()).catch(() => {});
  }

  function button(label, action, className = '') {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.className = className;
    element.addEventListener('click', event => Promise.resolve().then(() => action(event)).catch(failed), {signal: listeners.signal});
    return element;
  }

  function setStatus(value) {
    status = value;
    if (['unavailable', 'expired', 'unsupported', 'detached', 'unpaired'].includes(value)) {
      cancelEditorRequests('editor_unavailable', {forget: true});
      cancelMaterial('editor_unavailable', {forget: true});
      cancelExport('editor_unavailable');
    } else if (value === 'offline') {
      cancelEditorRequests('editor_unavailable', {waitingOnly: true});
    }
    if (value === 'ready') { void explainImageSupport(); keepPairedCopy(); }
    if (!notice) return;
    const strandedText = strandedDrafts.some(draft => draft.key) ? 'This update needs attention' : strandedDrafts.length === 1 ? 'A draft from a document you switched away from is unsaved'
      : strandedDrafts.length > 1 ? `${strandedDrafts.length} drafts from documents you switched away from are unsaved` : '';
    const fileIssue = activeFile()?.issue;
    const fileText = {
      conflict: 'The ChatGPT file also changed. Your draft is safe here.',
      read_only: 'This file is read only. Save your edits as a new file.',
      unversioned: 'This host cannot protect concurrent file edits. Save a new file.',
      unconfirmed: 'The file save is not confirmed. Your draft is safe here.',
      too_large: 'This draft exceeds the host’s file size limit. Download a copy.'
    }[fileIssue] || '';
    const text = {
      opening: 'Opening document', reconnecting: 'Reconnecting', offline: 'Connection interrupted',
      unpaired: 'This browser is not paired with the document',
      unavailable: 'Document unavailable', expired: 'This editor session has expired. Open the document again from your assistant’s link',
      unsupported: 'This host cannot connect to Rapier', detached: 'This document is open elsewhere',
      coalescing: 'Saving once a minute while this document changes fast',
      blocked: 'This update needs attention',
      comparison_changed: 'The comparison changed. Review it again.', comparison_refused: 'This comparison needs another look.'
    }[value] || strandedText || fileText;
    notice.hidden = !text;
    notice.firstElementChild.textContent = text || '';
    notice.children[1].hidden = !['reconnecting', 'offline', 'opening', 'blocked', 'unpaired'].includes(value);
    notice.children[2].hidden = !fileIssue;
    notice.children[3].hidden = !base || !(['offline', 'unavailable', 'unsupported', 'detached', 'blocked', 'expired', 'unpaired'].includes(value) || strandedDrafts.length > 0 || fileIssue);
    document.documentElement.dataset.rapierSync = value;
    publishModelContext();
  }

  async function explainImageSupport() {
    if (imageSupportNoticeStarted) return;
    imageSupportNoticeStarted = true;
    const images = globalThis.RapierEmbeddedImages;
    if (!images || await images.whenJxlDisplayKnown() || closed) return;
    const panel = document.createElement('aside');
    panel.className = 'rapier-app-image-notice';
    panel.setAttribute('aria-labelledby', 'rapier-app-image-notice-title');
    const title = document.createElement('strong');
    title.id = 'rapier-app-image-notice-title';
    title.textContent = 'Update to see every picture';
    const explanation = document.createElement('p');
    explanation.textContent = 'This browser is too old to show JPEG XL pictures, so some pictures and paintings may look blank. They are safe in your document.';
    const schedule = document.createElement('p');
    schedule.textContent = 'Update your browser or app to see them.';
    panel.append(title, explanation, schedule, button('Got it', () => panel.remove()));
    (document.getElementById('toast-root') || document.body).append(panel);
    notifySize();
  }

  function mountUi() {
    const style = document.createElement('style');
    style.textContent = `
      .rapier-app-notice{pointer-events:auto;display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding:12px 16px;background:var(--color-surface-2);color:var(--color-text);font:var(--text-sm)/1.5 var(--font-mono)}
      .rapier-app-notice[hidden]{display:none}.rapier-app-notice>span{flex:1 1 auto}.rapier-app-notice button{text-transform:uppercase;letter-spacing:var(--track-caps-ui)}
      .rapier-app-notice button{font:inherit;color:inherit;background:var(--color-surface-hover);border:0;border-radius:0;min-height:48px;padding:8px 14px;cursor:pointer}
      .rapier-app-image-notice{pointer-events:auto;width:min(440px,calc(100vw - 32px));box-sizing:border-box;padding:20px;background:var(--color-bg);color:var(--color-text);font:inherit}
      .rapier-app-image-notice strong{font-size:1.05em}.rapier-app-image-notice p{margin:12px 0;line-height:1.5}
      .rapier-app-image-notice button{font:inherit;text-transform:uppercase;color:var(--color-accent-foreground,#fff);background:var(--color-accent);border:0;border-radius:0;padding:12px 16px;cursor:pointer}
      .rapier-app-pop{z-index:300}.rapier-app-pop p{margin:0 0 var(--space-4);line-height:1.5}.rapier-app-pop input{flex:0 0 auto;width:100%;height:48px;box-sizing:border-box;margin:0 0 var(--space-4);background:var(--color-surface-2);font-family:var(--font-mono)}
      .rapier-app-pair-code{font:var(--fw-medium) 3.5rem/1 var(--font-mono);letter-spacing:.2em;text-transform:uppercase}
      .rapier-jxl-view__bar>.navigator-close{margin-inline-start:auto;margin-right:0}
      .rapier-jxl-view__bar>.rapier-app-fullscreen{flex:none;width:48px;height:48px;margin-right:calc(-1 * var(--space-2))}
      .rapier-notes-head>.rapier-app-fullscreen{flex:none}.rapier-notes-head:has(>.rapier-app-fullscreen){flex-wrap:nowrap}.rapier-notes-head:has(>.rapier-app-fullscreen) .rapier-notes-wordmark{min-width:0;flex:0 1 auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      @media (max-width:599px){.rapier-draw-head-end:has(>.rapier-app-fullscreen) .rapier-draw-head-clear{padding-right:0}.rapier-draw-head-end:has(>.rapier-app-fullscreen) .rapier-draw-btn--clear{min-width:0;padding:0 6px}.rapier-draw-head-end:has(>.rapier-app-fullscreen) .rapier-draw-btn--done{padding:0 6px}}
      @media (min-width:375px) and (max-width:599px){.rapier-draw-head-end:has(>.rapier-app-fullscreen) .rapier-draw-head-clear{container-type:normal}.rapier-draw-head-end:has(>.rapier-app-fullscreen) .rapier-draw-btn--clear{font-size:var(--text-sm)}}
      html{height:var(--rapier-app-height,560px);overflow:hidden;scroll-behavior:auto}
      body{height:100%;min-height:0;overflow:hidden}
      .editor-area,.compare-mode{min-height:0;overscroll-behavior-y:auto;margin-block-end:max(var(--native-inset-bottom,0px),var(--rapier-keyboard-occlusion,0px))}

    `;
    document.head.append(style);
    notice = document.createElement('div');
    notice.className = 'rapier-app-notice';
    notice.setAttribute('role', 'region');
    notice.setAttribute('aria-label', 'Document connection');
    const label = document.createElement('span');
    label.setAttribute('role', 'status');
    label.setAttribute('aria-live', 'polite');
    notice.append(label, button('Retry', retry), button('Review', reviewHostFile), button('Copy draft', downloadDraft));
    (document.getElementById('toast-root') || document.body).append(notice);

    document.getElementById('top-actions')?.append(modeButton());
    const toolSize = new ResizeObserver(() => { updateFrameLayout(); notifySize(); });
    const toolBars = () => {
      for (const bar of document.querySelectorAll('.rapier-jxl-view__bar')) if (!bar.querySelector('.rapier-app-fullscreen')) bar.append(modeButton());
      for (const view of document.querySelectorAll('.rapier-jxl-view')) {
        const bar = view.querySelector('.rapier-jxl-view__bar'), strip = view.querySelector('.rapier-jxl-view__strip:not([hidden])');
        if (bar?.hidden && strip && !strip.querySelector('.rapier-app-fullscreen')) strip.append(modeButton());
      }
      for (const head of document.querySelectorAll('.rapier-signature-head__inner'))
        if (!head.querySelector('.rapier-app-fullscreen')) head.append(modeButton());
      const notesHead = document.querySelector('#rapier-notes-surface .rapier-notes-head');
      if (notesHead && !notesHead.querySelector('.rapier-app-fullscreen')) {
        const made = modeButton();
        made.className = 'rapier-notes-btn rapier-app-fullscreen';
        notesHead.append(made);
      }
      const drawHead = document.querySelector('#rapier-draw-surface .rapier-draw-head-end');
      if (drawHead && !drawHead.querySelector('.rapier-app-fullscreen')) {
        const made = modeButton();
        made.className = 'rapier-draw-btn rapier-draw-btn--icon rapier-app-fullscreen';
        drawHead.append(made);
      }
      toolSize.disconnect();
      for (const part of document.querySelectorAll('.rapier-jxl-view__panel > *')) toolSize.observe(part);
      updateFrameLayout(); notifySize();
    };
    new MutationObserver(toolBars).observe(document.body, {childList: true});
    toolBars();
    let swipe = null;
    document.addEventListener('touchstart', event => {
      const area = event.touches.length === 1 && !larger() && event.target.closest?.('#editor-blocks');
      swipe = area ? {area, x: event.touches[0].clientX, y: event.touches[0].clientY, top: area.scrollTop, dx: 0, dy: 0} : null;
    }, {capture: true, passive: true, signal: listeners.signal});
    document.addEventListener('touchmove', event => {
      if (!swipe || event.touches.length !== 1) return;
      swipe.dx = event.touches[0].clientX - swipe.x; swipe.dy = event.touches[0].clientY - swipe.y;
    }, {capture: true, passive: true, signal: listeners.signal});
    const swipeCancelled = () => {
      const seen = swipe;
      if (!seen || stepArrows || swipePasses) return;
      setTimeout(() => {
        const {area, dx, dy, top} = seen, room = area.scrollHeight - area.clientHeight;
        if (Math.abs(dy) < 12 || Math.abs(dy) < Math.abs(dx) || area.scrollTop !== top) return;
        if (dy < 0 ? top < room - 1 : top > 0) showStepArrows(area);
      }, 250);
    };
    document.addEventListener('touchcancel', swipeCancelled, {capture: true, signal: listeners.signal});
    document.addEventListener('pointercancel', event => { if (event.pointerType === 'touch') swipeCancelled(); }, {capture: true, signal: listeners.signal});
    document.addEventListener('touchend', () => { swipe = null; }, {capture: true, passive: true, signal: listeners.signal});
    document.addEventListener('scroll', event => {
      if (!swipe || event.target !== swipe.area || swipe.area.scrollTop === swipe.top) return;
      swipePasses = true;
      if (stepArrows) { stepArrows.up.remove(); stepArrows.down.remove(); stepArrows = null; }
    }, {capture: true, passive: true, signal: listeners.signal});
    const quiet = document.createElement('style');
    quiet.textContent = '.rapier-live-bar{display:none!important}';
    document.head.append(quiet);
    lock();
    setStatus(status);
    setTimeout(() => {
      if (base || closed || pairedId || switching) return;
      void host.snapshot().then(local => {
        if (base || closed || switching) return;
        openedLocally = local.text;
        unlock();
        void (async () => {
          for (let tries = 0; tries < 60 && !closed; tries++) {
            const state = await globalThis.RapierAgentBrowser?.refresh?.();
            if (state?.reason !== 'document_not_ready') return;
            await new Promise(resolve => setTimeout(resolve, 500));
          }
        })();
      }).catch(() => {});
    }, OPEN_WAIT_MS);
  }

  var stepArrows = null, swipePasses = false;
  function offerStepArrows() {
    const area = document.getElementById('editor-blocks');
    if (!swipePasses && !stepArrows && area && area.scrollHeight > area.clientHeight + 1 && matchMedia('(pointer: coarse)').matches) showStepArrows(area);
  }
  function showStepArrows(area) {
    if (stepArrows || pairedId || larger()) return;
    const make = (direction, points) => {
      const arrow = document.createElement('button');
      arrow.type = 'button';
      arrow.className = 'rapier-app-step';
      arrow.setAttribute('aria-label', direction < 0 ? 'Scroll up' : 'Scroll down');
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
      for (const [key, value] of Object.entries({width: '22', height: '22', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'})) svg.setAttribute(key, value);
      line.setAttribute('points', points);
      svg.append(line);
      arrow.append(svg);
      arrow.style.cssText = 'position:fixed;right:0;width:44px;height:44px;border-radius:50%;border:0;padding:0;display:flex;align-items:center;' +
        'justify-content:center;background:var(--color-accent);color:var(--color-on-accent,#fff);opacity:0.5;z-index:150;touch-action:none;cursor:pointer';
      let timer = 0;
      const step = () => area.scrollBy({top: direction * Math.round(area.clientHeight * 0.8), behavior: 'smooth'});
      const stop = () => { clearTimeout(timer); timer = 0; };
      arrow.addEventListener('pointerdown', event => {
        event.preventDefault();
        stop(); step();
        const again = () => { step(); timer = setTimeout(again, 350); };
        timer = setTimeout(again, 450);
      });
      for (const type of ['pointerup', 'pointercancel', 'pointerleave']) arrow.addEventListener(type, stop);
      arrow.addEventListener('click', event => event.preventDefault());
      return arrow;
    };
    const up = make(-1, '6 15 12 9 18 15'), down = make(1, '6 9 12 15 18 9');
    document.body.append(up, down);
    stepArrows = {up, down};
    const place = () => {
      if (!stepArrows) return;
      if (larger()) { up.hidden = down.hidden = true; return; }
      up.hidden = down.hidden = false;
      const circle = document.getElementById('scroll-fab')?.getBoundingClientRect(), view = area.getBoundingClientRect();
      const middle = circle && circle.height ? (circle.top + circle.bottom) / 2 : (view.top + view.bottom) / 2, half = circle && circle.height ? circle.height / 2 : 30;
      up.style.top = Math.max(view.top + 4, Math.round(middle - half - 48)) + 'px';
      down.style.top = Math.min(view.bottom - 48, Math.round(middle + half + 4)) + 'px';
    };
    area.addEventListener('scroll', place, {passive: true, signal: listeners.signal});
    window.addEventListener('resize', place, {signal: listeners.signal});
    stepArrows.place = place;
    place();
  }

  function modeButton() {
    const made = button('', async () => {
      if (larger()) return requestDisplayMode('inline');
      const mode = largerMode();
      if (mode && (await expandTo(mode)) !== false) return;
      if (mode) {
        fullscreenRefused = true;
        for (const each of modeButtons) if (each.isConnected) paintModeButton(each);
      }
      if (editorPage) return openEditorPage();
    }, 'icon-btn rapier-app-fullscreen');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const [key, value] of Object.entries({width: '22', height: '22', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true'})) svg.setAttribute(key, value);
    svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
    made.append(svg);
    modeButtons.push(made);
    paintModeButton(made);
    return made;
  }

  var fullscreenRefused = false, editorPage = '', editorWay = '', longRefused = false;
  async function documentLink() {
    const words = async () => { const local = await host.snapshot(); return snapshot(local) && local.documentId === base?.documentId ? local : null; };
    const proof = () => [base, flight?.answer].find(value => value?.stamp && value.text === local?.text)?.stamp;
    let local = await words();
    if (local && !proof()) {
      await Promise.race([flush().catch(() => {}), new Promise(done => setTimeout(done, 1500))]);
      local = await words();
    }
    if (!local) return null;
    if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share')) await RapierParts.need('share');
    const page = new URL(editorPage), session = new URLSearchParams(page.hash.slice(1));
    const payload = await RapierOpenLink.writePayload({text: local.text, filename: local.filename,
      stamp: proof(), session: {url: session.get('live'), key: session.get('key'), way: editorWay}});
    if (page.hostname === 'mcp.rapier.website') return RapierOpenLink.rapierLink(payload);
    page.search = '?open=1'; page.hash = payload || '';
    return payload && page.href.length <= RapierOpenLink.LINK_MAX ? page.href : null;
  }
  async function openEditorPage() {
    const long = longRefused ? null : await documentLink().catch(() => null);
    if (!long) return openExternalLink(editorPage);
    longRefused = await openExternalLink(long) === false;
    return !longRefused;
  }
  const larger = () => context.displayMode === 'fullscreen' || context.displayMode === 'pip';
  function largerMode() {
    if (fullscreenRefused) return '';
    const modes = context.availableDisplayModes || [];
    return modes.includes('fullscreen') || typeof window.openai?.requestDisplayMode === 'function' ? 'fullscreen' : modes.includes('pip') ? 'pip' : '';
  }

  function paintModeButton(made) {
    const expand = !larger(), browser = expand && !largerMode() && !!editorPage;
    made.hidden = !!pairedId || expand && !largerMode() && !editorPage;
    made.style.display = made.hidden ? 'none' : '';
    made.setAttribute('aria-label', browser ? 'Open in browser' : expand ? 'Expand editor' : 'Exit fullscreen');
    made.title = made.getAttribute('aria-label');
    made.querySelector('path').setAttribute('d', browser ? 'M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'
      : expand ? 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5' : 'M3 8h5V3m8 0v5h5M3 16h5v5m8 0v-5h5');
  }

  function lock() {
    for (const child of document.body.children) {
      if (['SCRIPT', 'STYLE'].includes(child.tagName) || child === notice || child === pairDialog || child.id === 'toast-root' || child.inert) continue;
      child.inert = true;
      locked.push(child);
    }
  }

  function unlock() {
    for (const element of locked) element.inert = false;
    locked = [];
  }

  function updateFrameLayout() {
    const dimensions = context.containerDimensions || {};
    const fixed = larger() || Number.isFinite(dimensions.height);
    document.documentElement.style.setProperty('--rapier-app-height', fixed ? '100dvh' : `${contentHeight()}px`);
    document.documentElement.classList.toggle('rapier-app-inline', !larger());
    if (!larger() && initialized) offerStepArrows();
  }

  function contentHeight() {
    const dimensions = context.containerDimensions || {};
    const named = Number.isFinite(dimensions.maxHeight) && dimensions.maxHeight > 0 ? dimensions.maxHeight : Infinity;
    const most = Math.min(named, Number.isFinite(window.openai?.maxHeight) && window.openai.maxHeight > 0 ? window.openai.maxHeight : Infinity);
    const tool = toolViewHeight();
    if (tool) return Math.min(most, Math.max(560, tool));
    const compared = comparisonHeight();
    if (compared) return Math.min(most < Infinity ? most : COMPARISON_MOST, Math.max(560, compared));
    return Math.min(most, named < Infinity ? Infinity : 560, documentHeight() || 560);
  }

  var watchedArea = null;
  function documentHeight() {
    const area = document.getElementById('editor-blocks');
    if (!area || !area.getClientRects().length) return 0;
    if (watchedArea !== area) {
      watchedArea = area;
      let queued = false;
      new MutationObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; updateFrameLayout(); notifySize(); });
      }).observe(area, {childList: true, subtree: true, characterData: true});
    }
    const top = area.getBoundingClientRect().top, bottoms = [...area.children].map(child => child.getBoundingClientRect())
      .filter(box => box.height > 0).map(box => box.bottom - top + area.scrollTop);
    if (!bottoms.length) return 0;
    const length = Math.max(...bottoms) + (parseFloat(getComputedStyle(area).paddingBottom) || 0);
    return Math.ceil(document.documentElement.getBoundingClientRect().height - area.clientHeight + Math.min(area.scrollHeight, length));
  }

  function toolViewHeight() {
    const view = larger() ? null : document.querySelector('.rapier-jxl-view');
    const body = view?.querySelector('.rapier-jxl-view__body');
    const panel = body && [...body.querySelectorAll('.rapier-jxl-view__panel')].find(each => !each.hidden);
    const bottoms = panel ? [...panel.children].filter(part => part.getClientRects().length).map(part => part.getBoundingClientRect().bottom) : [];
    if (!bottoms.length) return 0;
    return Math.ceil(Math.max(...bottoms) - view.getBoundingClientRect().top + body.scrollTop +
      (parseFloat(getComputedStyle(body).paddingBottom) || 0));
  }

  const COMPARISON_MOST = 960;
  let comparedJob = 0;
  function comparisonHeight() {
    const mode = larger() ? null : document.getElementById('compare-mode'), content = document.getElementById('compare-content');
    if (!mode?.getClientRects().length) return 0;
    const length = content.getBoundingClientRect().bottom - mode.getBoundingClientRect().top + mode.scrollTop + (parseFloat(getComputedStyle(mode).paddingBottom) || 0);
    return Math.ceil(document.documentElement.getBoundingClientRect().height - mode.clientHeight + length);
  }
  function comparisonDrawn() {
    updateFrameLayout(); notifySize();
    const first = larger() ? null : document.querySelector('#compare-content .compare-hunk'), mode = document.getElementById('compare-mode');
    if (!first || comparedJob === _rapierCompareRuntime.jobId) return;
    comparedJob = _rapierCompareRuntime.jobId;
    const room = mode.getBoundingClientRect(), box = first.getBoundingClientRect();
    if (box.bottom > room.bottom) mode.scrollTop += box.top - room.top;
  }

  function updateContext(value) {
    if (!object(value)) return;
    for (const key of ['theme', 'displayMode', 'availableDisplayModes', 'containerDimensions', 'safeAreaInsets', 'styles']) {
      if (Object.hasOwn(value, key)) context[key] = value[key];
    }
    if (context.theme === 'light' || context.theme === 'dark') {
      document.body.classList.toggle('light', context.theme === 'light');
      document.documentElement.style.colorScheme = context.theme;
    }
    updateFrameLayout();
    stepArrows?.place?.();
    for (const made of modeButtons) if (made.isConnected) paintModeButton(made);
    modeButtons.splice(0, modeButtons.length, ...modeButtons.filter(made => made.isConnected));
    if (notice) notice.children[3].textContent = object(capabilities.downloadFile) ? 'Download draft' : 'Copy draft';
    updateSafeArea();
    if (initialized) notifySize();
  }

  function updateSafeArea() {
    const insets = object(context.safeAreaInsets) ? context.safeAreaInsets : window.openai?.safeArea?.insets;
    const style = document.documentElement.style;
    let changed = false;
    for (const edge of ['top', 'right', 'bottom', 'left']) {
      const value = insets?.[edge], property = `--native-inset-${edge}`;
      const next = Number.isFinite(value) && value >= 0 ? `${value}px` : '';
      if (style.getPropertyValue(property) === next) continue;
      if (next) style.setProperty(property, next);
      else style.removeProperty(property);
      changed = true;
    }
    if (changed) window.dispatchEvent(new Event('rapier:native-insets'));
  }

  let lastSize = '', lastIntrinsic = 0;
  function notifySize() {
    if (!initialized || closed || larger()) return;
    const intrinsic = Math.round(contentHeight());
    if (intrinsic > 0 && intrinsic !== lastIntrinsic && typeof window.openai?.notifyIntrinsicHeight === 'function') {
      lastIntrinsic = intrinsic;
      try { window.openai.notifyIntrinsicHeight(intrinsic); } catch (_) {}
    }
    if (Number.isFinite(context.containerDimensions?.height)) return;
    const height = Math.round(document.documentElement.getBoundingClientRect().height);
    if (height > 0 && height !== lastSize) {
      lastSize = height;
      post({method: 'ui/notifications/size-changed', params: {height}});
    }
  }

  let displayModeIntent = {};

  const FULLSCREEN_WAIT_MS = 2500;
  async function requestDisplayMode(mode) {
    if (!['inline', 'fullscreen', 'pip'].includes(mode)) return false;
    const intent = displayModeIntent = {};
    const wait = mode === 'inline' ? 20000 : FULLSCREEN_WAIT_MS;
    let result = await request('ui/request-display-mode', {mode}, wait).catch(() => null);
    if (intent === displayModeIntent && !intent.hostMode && result?.mode !== mode && typeof window.openai?.requestDisplayMode === 'function')
      result = await Promise.race([window.openai.requestDisplayMode({mode}), new Promise(resolve => setTimeout(resolve, wait, null))]).catch(() => null) || result;
    if (intent !== displayModeIntent) return;
    if (intent.hostMode) return intent.hostMode === mode ? true : undefined;
    if (['inline', 'fullscreen', 'pip'].includes(result?.mode)) updateContext({displayMode: result.mode});
    if (result?.mode !== mode && mode !== 'inline') host.notify('Fullscreen isn\u2019t available here.', 'info');
    return result?.mode === mode;
  }

  async function expandTo(mode) {
    const {innerWidth, innerHeight} = window;
    const granted = await requestDisplayMode(mode);
    if (granted !== true) return granted;
    const grew = () => window.innerHeight > innerHeight || window.innerWidth > innerWidth;
    const room = await new Promise(resolve => {
      const done = value => { clearTimeout(timer); window.removeEventListener('resize', check); resolve(value); };
      const check = () => grew() && done(true);
      const timer = setTimeout(done, FULLSCREEN_WAIT_MS, false);
      window.addEventListener('resize', check);
      check();
    });
    if (!room) updateContext({displayMode: 'inline'});
    return room;
  }

  function sourceRange(value, length) {
    return object(value) && Number.isSafeInteger(value.start) && Number.isSafeInteger(value.end) &&
      value.start >= 0 && value.end >= value.start && value.end <= length ? {start: value.start, end: value.end,
        ...(typeof value.objectId === 'string' ? {objectId: value.objectId} : {})} : null;
  }

  function contextRanges(captured, source) {
    if (!captured || captured.documentId !== source.documentId ||
        typeof captured.text !== 'string' || typeof source.text !== 'string') return null;
    let splices;
    try {
      splices = RapierLiveMerge.sourceSplices(captured.text, source.text).reverse().map(row =>
        ({pos: row.at, removed: captured.text.slice(row.at, row.at + row.remove), inserted: row.insert}));
    } catch (_) { return null; }
    const move = value => {
      const range = sourceRange(value, captured.text.length);
      const moved = range && sourceRange(RapierLedger.transportTouchedInterval(range.start, range.end, splices), source.text.length);
      return moved && {...moved, ...(range.objectId ? {objectId: range.objectId} : {})};
    };
    return {selection: move(captured.context?.selection), focus: move(captured.context?.focus)};
  }

  function contextChanged(event) {
    contextEpoch++;
    if (typeof event?.editing === 'boolean') { contextEditing = event.editing; contextEditingAt = Date.now(); }
    if (event?.editing === true) { cancelMaterial('human_edit_in_progress'); cancelExport('human_edit_in_progress'); }
    contextQueued = true;
    contextFailures = 0;
    clearTimeout(contextTimer);
    if (!closed && !switching && initialized && base) contextTimer = setTimeout(() => void publishHumanContext(), 80);
    if (typeof viewPlace !== 'undefined') viewPlace.touch();
    void publishModelContext();
  }

  async function publishHumanContext(release = false) {
    clearTimeout(contextTimer);
    if (contextFlight) {
      contextQueued = true;
      if (release) { await contextFlight; return publishHumanContext(true); }
      return contextFlight;
    }
    if (!release && editorContextBusy()) { contextQueued = true; return false; }
    if (closed || !initialized || !token || !base || (!release && (switching || Date.now() < quietUntil))) return false;
    if (!release && (agentsShut || documentForgotten && contextEpoch === documentForgotten.epoch)) return false;
    if (!release && visible()) {
      const wait = Math.max(joinedLive() ? contextWait(Date.now(), editing(), contextSentBusy, contextSentAt, lastEdit) : 0, contextFailedAt + SOCKETLESS_SYNC_MS - Date.now());
      if (wait > 0) { contextQueued = true; contextTimer = setTimeout(() => void publishHumanContext(), wait); return false; }
    }
    const documentToken = token, epoch = contextEpoch;
    let source = base;
    contextQueued = false;
    contextFlight = (async () => {
      let captured;
      if (!release) {
        try { captured = await host.humanContext(); }
        catch (_) { captured = {ok: false}; }
      }
      if (token !== documentToken || closed) return false;
      if (epoch === contextEpoch && typeof captured?.context?.editing === 'boolean') { contextEditing = captured.context.editing; contextEditingAt = Date.now(); }
      const active = !release && !closing && visible();
      const live = joinedLive();
      const atLive = !!live && live.pending === 0 && !flight && !composing && captured?.ok === true &&
        captured.documentId === source.documentId && typeof captured.text === 'string';
      if (atLive) source = {...source, revision: live.gen, text: captured.text};
      const exact = captured?.ok === true && same(captured, source) && (atLive || !dirty) && !flight && !composing;
      const busy = active && (!exact || editing() || captured?.context?.editing === true);
      const args = {document: documentToken, expectedRevision: source.revision, contextId: nonce,
        sequence: ++contextSequence, visible: active, editing: busy, ...(status === 'blocked' ? {ahead: true} : {})};
      if (active && captured?.documentId === source.documentId && ['formatted', 'source', 'notes'].includes(captured?.context?.view)) args.view = captured.context.view;
      if (active && captured?.documentId === source.documentId && Number.isSafeInteger(captured?.context?.navigationSequence)) args.navigationSequence = captured.context.navigationSequence;
      if (active) args.water = waterState();
      if (active && exact) {
        const receipts = new Map((captured?.context?.drawingReceipts || []).map(row => [row.transactionId, row]));
        for (const row of pendingDrawingReceipts.values()) if (row.documentId === source.documentId) receipts.set(row.transactionId, row);
        if (receipts.size) args.drawingReceipts = [...receipts.values()];
        if (Array.isArray(captured.context?.objects)) args.objects = captured.context.objects;
      }
      const ranges = active && contextRanges(captured, source);
      if (ranges) Object.assign(args, ranges);
      if (active && exact && captured.context?.drawing?.open) {
        args.drawing = {...captured.context.drawing};
        if (args.drawing.recipe) {
          const recipe = JSON.stringify(globalThis.RapierKernel.disclosedRecipe(args.drawing.recipe)), limits = globalThis.RapierKernel.LIMITS;
          args.drawing.recipeDigest = globalThis.RapierKernel.drawingRecipeDigest(args.drawing.recipe);
          if (new TextEncoder().encode(recipe).byteLength > limits.authorityBytes) {
            delete args.drawing.recipe;
            args.drawing.recipeUnavailable = 'target_over_edit_budget';
          } else {
            const held = contextAck?.drawing, occurrence = args.drawing.occurrence, priorOccurrence = held?.occurrence;
            const sameOccurrence = !occurrence && !priorOccurrence || occurrence && priorOccurrence &&
              occurrence.start === priorOccurrence.start && occurrence.end === priorOccurrence.end && occurrence.reference === priorOccurrence.reference;
            if (contextAck?.documentId === source.documentId && contextAck.revision === source.revision && held?.recipeReference === true &&
                held.session === args.drawing.session && held.surfaceGeneration === args.drawing.surfaceGeneration &&
                held.assetGeneration === args.drawing.assetGeneration && held.recipeDigest === args.drawing.recipeDigest && sameOccurrence) {
              delete args.drawing.recipe;
              args.drawing.recipeReference = true;
            }
          }
        }
      }
      if (active && typeof host.editorContext === 'function') {
        const editor = host.editorContext();
        if (object(editor?.preferences)) args.editor = {preferences: editor.preferences};
      }
      const {document: ignored, ...socketArgs} = args;
      let result = live?.custody ? await globalThis.RapierLiveCustody?.context(args) : null;
      if (!result && live && !live.custody && Date.now() - httpContextAt < LIVE_HTTP_MS) result = await _rapierLive.doorContext?.(socketArgs);
      if (!result) { result = await call('document.human_context', args, 5000); httpContextAt = Date.now(); }
      contextFailedAt = -Infinity; contextSentAt = Date.now(); contextSentBusy = busy;
      if (token !== documentToken || closed) return false;
      if (result.structuredContent?.reason === 'human_context_recipe_required' || result.structuredContent?.code === 'HUMAN_CONTEXT_RECIPE_REQUIRED') {
        contextAck = null; contextQueued = true; contextIssue = ''; contextFailures = 0;
        return false;
      }
      if (result.isError) {
        contextIssue = result.structuredContent?.code === 'HUMAN_CONTEXT_STALE' ? 'stale' : 'unavailable';
        captureIncoming(result);
        if (status === 'blocked' && result.structuredContent?.code === 'DOCUMENT_UNAVAILABLE' && triesAgain('gone')) {
          flight = null; restoredFor = null; failures = 0;
          ensureResult(result);
          return false;
        }
        if (contextIssue === 'stale' && live?.custody) { schedule(250); return false; }
        if (contextIssue === 'stale' && live) syncWanted = Date.now();
        else if (contextIssue === 'stale' && !busy) {
          staleContexts = staleRevision === source.revision ? staleContexts + 1 : 1;
          staleRevision = source.revision;
          if (staleContexts >= 3 && base === source) {
            staleStuck = true; contextFailures = 3;
            setStatus('offline');
            return false;
          }
        }
        schedule(0);
        return false;
      }
      contextFailures = 0;
      staleContexts = 0; staleRevision = null;
      if (staleStuck) { staleStuck = false; if (status === 'offline' && !failures) setStatus('ready'); }
      const receipt = result.structuredContent;
      if (receipt?.acknowledged !== true || receipt.contextId !== nonce || receipt.sequence !== args.sequence) return false;
      contextLeaseMs = Number.isFinite(receipt.contextExpiresAt) ? receipt.contextExpiresAt - Date.now() : 0;
      if (syncedNotice && Number.isSafeInteger(receipt.version) && receipt.version === syncedNotice.version + 1 &&
          receipt.revision === syncedNotice.revision && syncedNotice.documentId === base?.documentId)
        syncedNotice = {...syncedNotice, version: receipt.version, at: Date.now()};
      for (const row of args.drawingReceipts || []) if (pendingDrawingReceipts.get(row.transactionId) === row) pendingDrawingReceipts.delete(row.transactionId);
      contextIssue = '';
      const drawingAck = args.drawing && {...args.drawing, recipeReference: !!(args.drawing.recipe || args.drawing.recipeReference)};
      if (drawingAck) delete drawingAck.recipe;
      contextAck = {documentId: source.documentId, revision: source.revision, epoch,
        selection: receipt.revision === source.revision ? args.selection || null : null,
        focus: receipt.revision === source.revision ? args.focus || null : null,
        visible: active, editing: busy, ...(drawingAck ? {drawing: drawingAck} : {})};
      clearTimeout(contextExpiryTimer);
      if (Number.isFinite(receipt.contextExpiresAt) && contextLeaseMs <= 120000) contextExpiryTimer = setTimeout(() => {
        contextAck = null;
        void publishModelContext();
      }, Math.max(0, Math.min(15000, receipt.contextExpiresAt - Date.now())));
      void publishModelContext();
      return true;
    })().catch(() => { contextIssue = 'unavailable'; contextFailures++; contextFailedAt = Date.now(); void publishModelContext(); return false; }).finally(() => {
      contextFlight = null;
      if (!closed && !closing && !switching && initialized && base && contextFailures < 3 && visible() && !listening && !resting() && (contextQueued || contextLeaseMs <= 120000))
        contextTimer = setTimeout(() => void publishHumanContext(), contextAgain(Date.now()));
    });
    return contextFlight;
  }

  function modelContext() {
    if (!base) return null;
    const unsent = dirty || !!flight || composing;
    const current = !withheld && !unsent && visible() && contextAck?.visible && contextAck.revision === base.revision &&
      contextAck.epoch === contextEpoch;
    const selection = current ? contextAck.selection : null, focus = current ? contextAck.focus : null;
    return {document: withheld ? null : token, agentsDisconnected: withheld, documentId: base.documentId, revision: base.revision, filename: base.filename,
      docKind: base.docKind, visible: visible(), dirty: unsent, selection, focus,
      file: activeFile() ? {name: activeFile().file.name, writable: activeFile().resource.writable,
        saved: !fileDirty(), conflict: activeFile().issue === 'conflict'} : null,
      comparison: base.compare ? {id: base.compare.id, changes: base.compare.changes.length} : null};
  }

  async function modelText(value) {
    if (!value || withheld) return value;
    value = withFile(value);
    if (!modelTextFor.has(token)) return value;
    let local = null;
    try { local = await host.snapshot(); } catch (_) {}
    if (typeof local?.text !== 'string' || local.documentId !== base?.documentId) return value;
    return withText(value, local.text);
  }
  function withFile(value) {
    const saved = base ? librarySaved.get(base.documentId) : null;
    return saved ? {...value, file: {file_id: saved.fileId, file_name: saved.fileName, revision: saved.revision}} : value;
  }
  function withText(value, text) {
    const cut = text.length > MODEL_TEXT_CHARS;
    return {...value, text: cut ? text.slice(0, MODEL_TEXT_CHARS) : text, chars: text.length, ...(cut ? {truncated: true} : {})};
  }

  function libraryLine(value) {
    return 'The person\'s view of the Rapier document. ' + value.file.file_name + ' is saved in the person\'s ChatGPT files as file_id ' +
      value.file.file_id + ' (revision ' + value.file.revision + '): if open {document} cannot show it on this device, call open {chat_file} with that file_id to continue the whole document. Each save adds a copy, since Rapier cannot replace files in the ChatGPT library.' +
      (value.dirty ? ' The person has unsaved edits. Edit after they sync.' : ' Use read for current text and its revision before editing.');
  }

  async function saveToLibrary(again) {
    if (!base || !librarySaveFor.has(token) || !chatLibrary.available() || pairedId || closed) return;
    if (librarySaving) return librarySaving;
    const last = librarySaved.get(base.documentId);
    if (last && !again) return;
    librarySaving = (async () => {
      let local = null;
      try { local = await host.snapshot(); } catch (_) { return; }
      if (typeof local?.text !== 'string' || local.documentId !== base?.documentId) return;
      if (last && last.text === local.text) return;
      const fileName = (typeof local.filename === 'string' && local.filename) || base.filename || 'document.md';
      const mimeType = /\.svg$/i.test(fileName) ? 'image/svg+xml' : /\.md$|\.markdown$/i.test(fileName) ? 'text/markdown' : 'text/plain';
      const held = last ? null : recentHostFiles().find(row => row.documentId === local.documentId && row.fileName === fileName);
      let fileId = null, sum = '';
      try {
        if (held && held.sum === await textSum(local.text) && await chatLibrary.has(held.fileId)) fileId = held.fileId;
        else fileId = await chatLibrary.save(local.text, fileName, mimeType);
        sum = await textSum(local.text);
      } catch (_) { return; }
      if (!fileId) return;
      librarySaved.set(local.documentId, {fileId, fileName, revision: local.revision, text: local.text, at: Date.now()});
      if (Number.isSafeInteger(local.revision)) call('document.sync', {document: token, saved: {file_id: fileId, revision: local.revision}}).catch(() => {});
      rememberHostFile({fileId, fileName, mimeType, documentId: local.documentId, sum});
      if (again) modelSent = null;
    })().finally(() => { librarySaving = null; });
    return librarySaving;
  }
  function libraryAfterEdit() {
    const last = base && librarySaveFor.has(token) ? librarySaved.get(base.documentId) : null;
    if (!last || libraryTimer) return;
    libraryTimer = setTimeout(() => { libraryTimer = 0; void saveToLibrary(true).then(() => publishModelContext()); }, Math.max(0, last.at + LIBRARY_EDIT_MS - Date.now()));
  }

  const contextMessage = value => ({structuredContent: {rapier: value}, content: [{type: 'text',
    text: value.file ? libraryLine(value) : value.text !== undefined ? (value.truncated
      ? 'The person\'s view of the Rapier document. text holds the first ' + value.text.length + ' of its ' + value.chars + ' characters: if open {document} cannot show it on this device, call open {text, filename} with text and filename, and say the document continues from its first ' + value.text.length + ' characters while the full text stays on the first device until it comes back.'
      : 'The person\'s view of the Rapier document. text holds their words: if open {document} cannot show it on this device, call open {text, filename} with text and filename to continue it.') :
      value.dirty ? 'The person has unsaved edits; edit after they sync.' :
      'The person\'s view of the Rapier document; selection is a source range. Use read for current text and its revision before editing.',
    _meta: {'openai/title': value.filename ? 'Rapier: ' + value.filename : 'Rapier document'}}]});
  function tellLastWords() {
    if (!initialized || closed || switching || !modelAvailable || !base || composing || withheld || !modelTextFor.has(token) || !_rapierSettlePendingDocumentChange() ||
        String(rapier.identity.authority) !== base.documentId) return;
    const value = withText(withFile(modelContext()), _rapierSourceText()), signature = JSON.stringify(value);
    if (signature === modelSent) return;
    modelSent = signature;
    void request('ui/update-model-context', contextMessage(value), 5000).catch(() => {});
  }
  let leaving = false;
  function sendLastWords() {
    if (pairedId || !initialized || closed || switching || !base || composing || liveCarries() || !editorTransports.has(token)) return;
    try {
      const local = host.settled(), acts = local?.documentId === base.documentId ? localSuffix(local, base).slice(0, 1024) : [];
      if (!acts.length) return;
      leaving = true;
      void call('document.commit', {document: token, expectedRevision: base.revision, ...replayLocalActs(base, acts), acts, commitId: crypto.randomUUID()}).catch(() => {});
    } catch (_) {} finally { leaving = false; }
  }
  function sayGone() {
    if (!initialized || closed || !base || !token) return;
    const row = exportWork, live = joinedLive();
    leaving = true;
    try {
      if (row) void call('document.export_ack', {document: row.document, exportId: row.id, expectedRevision: row.revision,
        fact: {...row.identity, outcome: 'refused', reason: 'editor_unavailable'}}, 5000, false, row.editorKey).catch(() => {});
      const args = {expectedRevision: base.revision, contextId: nonce, sequence: ++contextSequence, visible: false, editing: false};
      if (!live) void call('document.human_context', {document: token, ...args}, 5000).catch(() => {});
      else if (!live.custody) void _rapierLive.doorContext?.(args);
    } catch (_) {} finally { leaving = false; }
  }
  async function publishModelContext() {
    if (!initialized || closed || switching || !modelAvailable || !base) return;
    if (modelFlight) { modelQueued = true; return modelFlight; }
    await saveToLibrary(false);
    const value = await modelText(modelContext()), signature = JSON.stringify(value);
    if (!initialized || closed || switching || !modelAvailable || !base) return;
    if (signature === modelSent) return;
    modelQueued = false;
    modelFlight = request('ui/update-model-context', contextMessage(value), 5000)
      .then(() => { modelSent = signature; modelFailures = 0; })
      .catch(error => { if (error?.code === -32601 || ++modelFailures >= 3) modelAvailable = false; })
      .finally(() => { modelFlight = null; if (modelQueued) void publishModelContext(); });
    return modelFlight;
  }

  async function acknowledgeView() {
    const sent = viewFlight;
    if (!sent || sent.status !== 'expired' && (dirty || flight || composing)) return;
    const result = await call('document.view_ack', sent);
    if (viewFlight === sent) viewFlight = null;
    captureIncoming(result);
    schedule(0);
  }

  async function presentVisual(local, expected) {
    const intent = base?.visualIntent;
    if (!intent || intent.status !== 'pending' || intent.revision !== base.revision || intent.documentId !== base.documentId) {
      visualFlight = null;
      return;
    }
    if (!visualFlight || visualFlight.visualId !== intent.id) {
      const target = {document: token, documentId: base.documentId, revision: base.revision};
      let fact;
      try {
        fact = typeof host.inspectVisual === 'function'
          ? await host.inspectVisual({...intent, signal: AbortSignal.timeout(Math.max(0, intent.expiresAt - Date.now()))}, expected)
          : {outcome: 'refused', reason: 'capture_unavailable'};
      } catch (_) { fact = {outcome: 'refused', reason: 'capture_unavailable'}; }
      if (token !== target.document || closed || closing || switching) return;
      const current = await host.snapshot();
      if (dirty || composing || !same(current, local) || current.generation !== local.generation ||
          current.revision !== local.revision || base.revision !== target.revision) fact = {outcome: 'refused', reason: 'document_changed'};
      visualFlight = {document: target.document, visualId: intent.id, expectedRevision: target.revision,
        fact: {...fact, documentId: target.documentId, revision: target.revision, scope: intent.scope}};
    }
    const sent = visualFlight;
    const result = await call('document.visual_ack', sent);
    if (visualFlight === sent) visualFlight = null;
    captureIncoming(result);
  }

  function cancelExport(reason) {
    exportFlight = null;
    const row = exportWork;
    if (!row) return;
    row.reason ||= reason;
    clearTimeout(row.timer); clearTimeout(row.renewTimer);
    row.controller.abort();
  }

  const exportCurrent = row => exportWork === row && row.active && !row.controller.signal.aborted && !closed && !closing && !switching &&
    visible() && !dirty && !composing && editEpoch === row.editEpoch && token === row.document &&
    base?.documentId === row.documentId && base.revision === row.revision;
  const exportSnapshot = (row, value) => same(value, row.local) && value.generation === row.local.generation && value.revision === row.local.revision;
  function armExport(row, retry = false) {
    clearTimeout(row.timer); clearTimeout(row.renewTimer);
    if (exportWork !== row || !row.active) return;
    if (!exportCurrent(row)) return cancelExport(row.reason || 'document_changed');
    const remaining = row.expiresAt - Date.now();
    if (remaining <= 0) return cancelExport('export_expired');
    row.timer = setTimeout(() => { if (exportWork === row) cancelExport('export_expired'); }, remaining);
    if (row.expiresAt < row.deadline) row.renewTimer = setTimeout(() => void renewExport(row),
      row.sequence === 0 && !retry ? 0 : retry ? Math.min(1000, remaining) : Math.min(30000, Math.max(1, Math.floor(remaining / 3))));
  }

  async function renewExport(row) {
    if (exportWork !== row || !row.active) return;
    if (!exportCurrent(row)) return cancelExport(row.reason || 'document_changed');
    let retry = false;
    try {
      const local = await host.snapshot();
      if (exportWork !== row || !row.active) return;
      if (!exportCurrent(row) || !exportSnapshot(row, local)) return cancelExport('document_changed');
      row.renewedFrom ??= row.expiresAt;
      const result = await call('document.export_ack', {document: row.document, exportId: row.id, expectedRevision: row.revision,
        fact: {...row.identity, outcome: 'pending', expiresAt: row.renewedFrom, leaseSequence: row.sequence}},
        Math.max(1, Math.min(10000, row.expiresAt - Date.now())), false, row.editorKey);
      if (!exportCurrent(row)) return;
      const current = await host.snapshot();
      if (exportWork !== row || !row.active) return;
      if (!exportCurrent(row) || !exportSnapshot(row, current)) return cancelExport('document_changed');
      const value = toolData(result);
      if (result.isError || value?.outcome !== 'pending' || value.exportId !== row.id ||
          !Number.isSafeInteger(value.leaseExpiresAt) || value.leaseExpiresAt <= Date.now() || value.leaseExpiresAt > row.deadline ||
          value.leaseSequence !== row.sequence || value.deadline !== row.deadline) return cancelExport(value?.reason || 'export_expired');
      row.expiresAt = value.leaseExpiresAt; row.renewedFrom = null; row.sequence++;
    } catch (_) { retry = true; }
    finally { if (exportWork === row && row.active && !row.controller.signal.aborted) armExport(row, retry); }
  }

  async function presentExport(local, expected) {
    const intent = base?.exportIntent;
    if (!intent || intent.status !== 'pending' || intent.revision !== base.revision || intent.documentId !== base.documentId) {
      cancelExport('export_expired');
      return;
    }
    if (exportWork) return;
    if (!exportFlight || exportFlight.exportId !== intent.id) {
      const target = {document: token, documentId: base.documentId, revision: base.revision};
      const controller = new AbortController();
      const identity = {documentId: target.documentId, revision: target.revision, format: intent.format,
        ...(intent.part ? {part: intent.part.sha256} : {})};
      const row = {id: intent.id, ...target, local, identity, controller, editEpoch, editorKey: editorKeyFor(token), active: true, sequence: 0,
        expiresAt: intent.expiresAt, deadline: intent.deadline};
      exportWork = row;
      let fact, abort;
      const canceled = new Promise(resolve => {
        abort = () => resolve({outcome: 'refused', reason: row.reason || 'cancelled'});
        controller.signal.addEventListener('abort', abort, {once: true});
      });
      armExport(row);
      try {
        const rendered = () => {row.active = false; clearTimeout(row.timer); clearTimeout(row.renewTimer);};
        const rendering = Promise.resolve().then(() => controller.signal.aborted
          ? {outcome: 'refused', reason: row.reason || 'cancelled'} : typeof host.exportDocument === 'function'
            ? host.exportDocument({...intent, signal: controller.signal}, expected)
            : {outcome: 'refused', reason: 'editor_unavailable'}).then(value => {rendered(); return value;}, error => {rendered(); throw error;});
        fact = await Promise.race([canceled, rendering]);
      } catch (_) { fact = {outcome: 'refused', reason: 'export_unavailable'}; }
      finally {
        row.active = false;
        clearTimeout(row.timer); clearTimeout(row.renewTimer);
        controller.signal.removeEventListener('abort', abort);
        if (exportWork === row) exportWork = null;
      }
      if (token !== target.document || closed || closing || switching) return;
      const current = await host.snapshot();
      if (dirty || composing || !same(current, local) || current.generation !== local.generation ||
          current.revision !== local.revision || base.revision !== target.revision || base.exportIntent?.id !== row.id)
        fact = {outcome: 'refused', reason: 'document_changed'};
      else if (controller.signal.aborted || !visible()) fact = {outcome: 'refused', reason: row.reason || 'cancelled'};
      exportFlight = {document: target.document, editorKey: row.editorKey, exportId: intent.id, expectedRevision: target.revision,
        fact: {...fact, ...identity}};
    }
    const sent = exportFlight;
    const result = await call('document.export_ack', sent, 60000, false, sent.editorKey);
    if (exportFlight === sent) exportFlight = null;
    captureIncoming(result);
  }

  const materialIdentity = row => ({kind: 'material', documentId: row.documentId, revision: row.revision, job: row.job});
  const materialRefusal = (row, reason) => ({...materialIdentity(row), outcome: 'refused',
    reason: /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(reason || '') ? reason : 'material_unavailable'});
  const materialIntentMatches = (row, source) => source?.documentId === row.documentId && source.revision === row.revision &&
    source.materialIntent?.status === 'pending' && source.materialIntent.id === row.id && source.materialIntent.job === row.job &&
    source.materialIntent.documentId === row.documentId && source.materialIntent.revision === row.revision;

  function endMaterialDrawingTurn(reason) {
    if (typeof host?.closeAgentDrawingTurn === 'function') void host.closeAgentDrawingTurn(reason);
  }

  function cancelMaterial(reason, {forget = false} = {}) {
    const row = materialFlight;
    if (!row) return;
    row.cancelReason ||= reason;
    row.controller.abort();
    if (row.args?.fact.outcome === 'ok') {
      if (row.dispatched) {
        row.settled = true; row.args = null; row.request = null; row.local = null;
        clearTimeout(row.timer);
      }
      else row.args = {...row.args, fact: materialRefusal(row, row.cancelReason)};
    }
    if (reason === 'material_request_expired') {
      clearTimeout(row.timer);
      row.settled = true; row.request = null; row.local = null; row.args = null;
    }
    if (forget) {
      clearTimeout(row.timer);
      row.request = null; row.local = null; row.args = null;
      materialFlight = null;
    }
    if (reason === 'material_request_expired' || reason === 'document_changed' ||
        (reason === 'material_request_replaced' && base?.materialIntent?.status !== 'pending'))
      endMaterialDrawingTurn(reason);
  }

  function pauseMaterial() {
    const row = materialFlight;
    if (!row || row.settled || row.dispatched || row.cancelReason) return;
    cancelMaterial('editor_unavailable', {forget: true});
  }

  function reconcileMaterial() {
    const row = materialFlight;
    if (row && (row.document !== token || !materialIntentMatches(row, incoming || base)))
      cancelMaterial('material_request_replaced', {forget: true});
  }

  async function acknowledgeMaterial(row) {
    if (materialFlight !== row || row.sending || row.settled || !row.args) return;
    if (closed || closing || switching || openingSwitch || row.document !== token) {
      cancelMaterial('editor_unavailable', {forget: true}); return;
    }
    if (row.expiresAt <= Date.now()) {
      cancelMaterial('material_request_expired');
      row.settled = true; row.args = null; row.request = null; row.local = null;
      return;
    }
    if (!visible()) { pauseMaterial(); return; }
    row.sending = true;
    try {
      if (row.args.fact.outcome === 'ok') {
        const current = await host.snapshot();
        if (materialFlight !== row || row.settled || !row.args) return;
        if (!visible()) { pauseMaterial(); return; }
        if (row.controller.signal.aborted || dirty || composing || editEpoch !== row.editEpoch || Date.now() - lastEdit < 1500 ||
            !same(current, row.local) || current.revision !== row.local.revision ||
            current.drawing?.busy?.human || !materialIntentMatches(row, incoming || base) ||
            !globalThis.RapierKernel.materialMatches(row.request, {...current, revision: row.revision}, current.drawing))
          cancelMaterial('document_changed');
      }
      if (materialFlight !== row || row.settled || !row.args) return;
      if (closed || closing || switching || openingSwitch || row.document !== token || !materialIntentMatches(row, incoming || base)) {
        cancelMaterial('material_request_replaced', {forget: true}); return;
      }
      const sent = row.args;
      row.dispatched = true;
      const result = await call('document.material_ack', sent, 20000);
      if (materialFlight !== row) return;
      captureIncoming(result);
      if (result?.isError) {
        const data = result.structuredContent;
        if (data?.outcome === 'uncertain' || ['WORKSPACE_UNAVAILABLE', 'WORKSPACE_UNACKNOWLEDGED'].includes(data?.code))
          throw new Error('MATERIAL_ACK_UNCONFIRMED');
        if (data?.code) ensureResult(result);
      } else if (result?.structuredContent?.outcome !== 'ok' || result.structuredContent.materialId !== row.id)
        throw new Error('INVALID_MATERIAL_ACK');
      row.settled = true;
      clearTimeout(row.timer);
      row.args = null; row.request = null; row.local = null;
      schedule(0);
    } catch (error) {
      if (materialFlight === row && !row.settled) failed(error);
    } finally { row.sending = false; }
  }

  function presentMaterial(local, expected) {
    const intent = base?.materialIntent;
    if (!visible() || !intent || intent.status !== 'pending' || intent.documentId !== base.documentId || intent.revision !== base.revision) return;
    if (materialFlight) { void acknowledgeMaterial(materialFlight); return; }
    const row = {id: intent.id, job: intent.job, document: token, documentId: intent.documentId, revision: intent.revision, editEpoch,
      expiresAt: intent.expiresAt, request: intent, local, controller: new AbortController(), cancelReason: '',
      args: null, sending: false, dispatched: false, settled: false};
    materialFlight = row;
    row.timer = setTimeout(() => { if (materialFlight === row) cancelMaterial('material_request_expired'); },
      Math.max(0, intent.expiresAt - Date.now()));
    void (async () => {
      let fact;
      try {
        fact = typeof host.prepareMaterial === 'function'
          ? await host.prepareMaterial({...intent, signal: row.controller.signal}, expected)
          : materialRefusal(row, 'material_unavailable');
      } catch (_) { fact = materialRefusal(row, 'material_unavailable'); }
      if (materialFlight !== row || row.settled) return;
      row.args = {document: row.document, expectedRevision: row.revision, materialId: row.id,
        fact: fact?.outcome === 'ok' && !row.cancelReason
          ? {...materialIdentity(row), outcome: 'ok', value: fact.value}
          : materialRefusal(row, row.cancelReason || fact?.reason)};
      await acknowledgeMaterial(row);
      if (row.args?.fact?.outcome === 'refused') endMaterialDrawingTurn(row.args.fact.reason || 'material_refused');
    })();
  }

  function editorContextBusy() {
    return editorResolving || !!editorFlight || [...editorRequests.values()].some(row => row.initial || row.later);
  }

  function editorUnavailable(row, reason) {
    return {kind: 'editor', documentId: row.documentId, revision: row.revision, operation: row.operation,
      receipt: {id: row.id, status: 'unavailable', ...(row.preference ? {preference: row.preference} : {action: row.action}), reason}};
  }

  function queueEditorReceipt(row, fact, initial = false) {
    if (editorRequests.get(row.id) !== row || row.document !== token || closed ||
        fact?.documentId !== row.documentId || fact.revision !== row.revision || fact.operation !== row.operation ||
        fact.receipt?.id !== row.id || !['applied', 'waiting', 'done', 'declined', 'unavailable'].includes(fact.receipt.status)) return false;
    const captured = {...fact, receipt: {...fact.receipt}, ...(fact.file ? {file: {...fact.file}} : {})};
    if (initial) { row.initial = captured; row.status = captured.receipt.status; }
    else row.later = captured;
    clearTimeout(contextTimer);
    schedule(0);
    return true;
  }

  function forgetEditorRequest(row, reason) {
    editorRequests.delete(row.id);
    if (editorFlight?.row === row) editorFlight = null;
    host?.cancelEditorRequest?.(row.id, reason);
    row.controller.abort();
  }

  function editorReceiptStatus(row) {
    return row.later?.receipt.status || row.initial?.receipt.status || row.status;
  }

  function cancelEditorRequests(reason, {forget = false, waitingOnly = false} = {}) {
    for (const row of editorRequests.values()) {
      const status = editorReceiptStatus(row);
      if (waitingOnly && !['resolving', 'waiting'].includes(status)) continue;
      if (forget) { forgetEditorRequest(row, reason); continue; }
      row.cancelReason = reason;
      const cancelled = host?.cancelEditorRequest?.(row.id, reason);
      row.controller.abort();
      if (editorReceiptStatus(row) === 'waiting' && !cancelled) queueEditorReceipt(row, editorUnavailable(row, reason));
    }
  }

  function reconcileEditorRequests() {
    const intent = base?.editorIntent;
    for (const row of editorRequests.values()) {
      if (row.document !== token || row.documentId !== base?.documentId) forgetEditorRequest(row, 'document_changed');
      else if (['resolving', 'waiting'].includes(editorReceiptStatus(row)) && (!intent || intent.id !== row.id ||
          intent.documentId !== row.documentId || intent.revision !== row.revision || intent.expiresAt <= Date.now())) {
        forgetEditorRequest(row, 'editor_request_unavailable');
      }
      else if (row.acknowledged && !row.initial && !row.later && row.status !== 'applied' && base.editorIntent?.id !== row.id) {
        forgetEditorRequest(row, 'editor_request_unavailable');
      }
    }
  }

  async function acknowledgeEditor() {
    if (editorResolving) return false;
    if (!editorFlight) {
      for (const row of editorRequests.values()) {
        const slot = row.initial ? 'initial' : row.acknowledged && row.later ? 'later' : null;
        if (!slot) continue;
        editorFlight = {row, slot, fact: row[slot], args: {document: row.document,
          expectedRevision: row.revision, editorId: row.id, fact: row[slot]}};
        break;
      }
    }
    const sent = editorFlight;
    if (!sent) return true;
    const {row} = sent;
    if (row.document !== token || row.documentId !== base?.documentId || closed) {
      forgetEditorRequest(row, 'document_changed');
      return false;
    }
    clearTimeout(contextTimer);
    if (contextFlight) await contextFlight;
    clearTimeout(contextTimer);
    if (editorFlight !== sent) return false;
    const result = await call('document.editor_ack', sent.args, 5000);
    if (editorFlight !== sent) return false;
    captureIncoming(result);
    if (result?.isError) {
      const data = result.structuredContent;
      if (data?.outcome === 'uncertain' || ['WORKSPACE_UNAVAILABLE', 'WORKSPACE_UNACKNOWLEDGED'].includes(data?.code)) throw new Error('EDITOR_ACK_UNCONFIRMED');
      forgetEditorRequest(row, data?.reason || 'editor_request_unavailable');
      if (data?.code) ensureResult(result);
    } else {
      if (result?.structuredContent?.editorId !== row.id || !object(result.structuredContent.receipt)) throw new Error('INVALID_EDITOR_ACK');
      if (row[sent.slot] === sent.fact) row[sent.slot] = null;
      row.acknowledged = true;
      row.status = result.structuredContent.receipt.status;
      editorFlight = null;
    }
    contextChanged();
    schedule(0);
    return true;
  }

  async function presentEditor(expected) {
    const intent = base?.editorIntent;
    if (!intent || !['pending', 'waiting'].includes(intent.status) || intent.documentId !== base.documentId || intent.revision !== base.revision) return;
    if (editorRequests.has(intent.id)) return;
    const row = {id: intent.id, document: token, documentId: intent.documentId, revision: intent.revision,
      operation: intent.operation, preference: intent.preference, action: intent.action, status: 'resolving',
      controller: new AbortController(), initial: null, later: null, acknowledged: false};
    if (row.preference) for (const prior of editorRequests.values()) {
      if (prior.preference === row.preference && prior.status === 'applied') forgetEditorRequest(prior, 'editor_request_replaced');
    }
    editorRequests.set(row.id, row);
    editorResolving = true;
    clearTimeout(contextTimer);
    let fact;
    try {
      if (contextFlight) await contextFlight;
      clearTimeout(contextTimer);
      fact = typeof host.resolveEditorRequest === 'function'
        ? await host.resolveEditorRequest({...intent, signal: row.controller.signal}, expected,
          {onReceipt: value => queueEditorReceipt(row, value)})
        : editorUnavailable(row, 'editor_unavailable');
    } catch (_) { fact = editorUnavailable(row, 'editor_unavailable'); }
    finally { editorResolving = false; }
    if (editorRequests.get(row.id) !== row) return;
    if (row.cancelReason && !['applied', 'done'].includes(fact?.receipt?.status)) fact = editorUnavailable(row, row.cancelReason);
    if (!queueEditorReceipt(row, fact, true)) queueEditorReceipt(row, editorUnavailable(row, 'editor_unavailable'), true);
    await acknowledgeEditor();
  }

  async function presentDrawing(expected) {
    const intent = base?.collaboration?.drawingIntent;
    if (!intent || !['pending', 'replaying'].includes(intent.status) || intent.documentId !== base.documentId || intent.revision !== base.revision ||
        typeof host.presentDrawing !== 'function' || intent.contextId && intent.contextId !== nonce) return;
    const documentToken = token;
    const keepReceipt = value => {
      if (token !== documentToken || closed || closing || switching || value?.transactionId !== intent.transactionId || value.documentId !== intent.documentId) return;
      pendingDrawingReceipts.set(value.transactionId, value);
      contextChanged();
      schedule(0);
    };
    const expanded = globalThis.RapierKernel.expandDrawingIntent(intent, base);
    const result = expanded ? await host.presentDrawing(expanded, {...expected,
      ...(Number.isSafeInteger(intent.navigationSequence) ? {expectedNavigationSequence: intent.navigationSequence} : {})}, {
      onReceipt: keepReceipt
    }) : {transactionId: intent.transactionId, documentId: intent.documentId, status: 'unavailable',
      reason: 'drawing_history_unavailable', presentation: {status: 'unavailable'}};
    keepReceipt(result);
    if (token === documentToken && !closed) await publishHumanContext();
  }

  let askSignature = '';
  function announceAsk() {
    const signature = JSON.stringify([base?.askIntent?.id || null, base?.messagesQueued || 0]);
    if (signature === askSignature) return;
    askSignature = signature;
    if (typeof window._rapierAgentBarRender === 'function') window._rapierAgentBarRender();
  }

  async function sendMessage(text, referent) {
    if (!base || closed || withheld || typeof text !== 'string' || !text.trim()) return {outcome: 'refused', reason: 'message_unavailable'};
    const result = await call('document.human_message', {
      document: token, text: globalThis.RapierAgentCatalog.clipHumanMessage(text).text,
      ...(referent && typeof referent === 'object' ? {referent} : {}),
    });
    captureIncoming(result);
    const value = toolData(result);
    announceAsk();
    schedule(0);
    if (value?.delivered === 'queued' && object(capabilities.message))
      await request('ui/message', {role: 'user', content: [{type: 'text', text: 'The person wrote to you in Rapier. Read this document for their message and answer there.\n' +
        JSON.stringify({document: token, documentId: base?.documentId})}]}).catch(() => {});
    return object(value) ? value : {outcome: 'refused', reason: 'message_unavailable'};
  }

  async function presentCollaboration() {
    reconcileEditorRequests();
    reconcileMaterial();
    if (!base || closed || closing || switching || !visible() || dirty || flight ||
        incoming || editing()) return;
    if (editorContextBusy()) { await acknowledgeEditor(); return; }
    if (viewFlight) { await acknowledgeView(); return; }
    const local = await host.snapshot();
    if (!acknowledged(local)) { dirty = true; contextChanged(); return; }
    const expected = {expectedDocumentId: local.documentId, expectedRevision: local.revision,
      expectedText: local.text, expectedGeneration: local.generation};
    if (base.materialIntent?.status === 'pending') { presentMaterial(local, expected); return; }
    if (base.exportIntent?.status === 'pending') { await presentExport(local, expected); return; }
    if (base.editorIntent) { await presentEditor(expected); return; }
    if (base.visualIntent?.status === 'pending') { await presentVisual(local, expected); return; }
    if (['pending', 'replaying'].includes(base.collaboration?.drawingIntent?.status)) { if (typeof viewPlace !== 'undefined') viewPlace.interrupt(); await presentDrawing(expected); return; }
    const intent = base.viewIntent;
    if (!intent || intent.status !== 'pending' || intent.revision !== base.revision || viewed.has(intent.id)) return;
    if (typeof viewPlace !== 'undefined') viewPlace.interrupt();
    const documentToken = token;
    let ended = null;
    const result = await host.applyView(intent, expected, base, {onPointResult: receipt => {
      if (documentToken !== token || closed || closing || switching || base?.viewIntent?.id !== intent.id) return;
      ended = receipt;
      if (!viewed.has(intent.id)) return;
      viewFlight = {document: documentToken, expectedRevision: base.revision, viewId: intent.id,
        status: 'expired', reason: receipt.reason || 'pointer_expired'};
      schedule(0);
    }});
    if (dirty || composing || !acknowledged(await host.snapshot())) return;
    if (!result?.ok && (result?.outcome === 'yielded' || ['document_not_settled', 'foreground_hand_wins', 'human_edit_in_progress'].includes(result?.reason))) return;
    viewed.add(intent.id);
    if (viewed.size > 64) viewed.delete(viewed.values().next().value);
    viewFlight = {document: token, expectedRevision: base.revision, viewId: intent.id,
      status: ended ? 'expired' : result?.ok ? 'presented' : 'refused',
      ...(ended ? {reason: ended.reason || 'pointer_expired'} : result?.ok ? (result.reason ? {reason: String(result.reason).slice(0, 128)} : {}) : {reason: String(result?.reason || 'view_unavailable').slice(0, 128)})};
    await acknowledgeView();
  }

  function noticeSyncAt(heard, synced, live, now) {
    if (!heard) return [Infinity, false];
    if (!synced || heard.agent !== synced.agent || heard.waiting !== synced.waiting) return [now, false];
    let at = Infinity, lazy = false;
    if (heard.version !== synced.version || heard.revision !== synced.revision) {
      lazy = heard.revision > synced.revision && heard.version - synced.version === heard.revision - synced.revision &&
        !!live && live.pending === 0 && live.gen >= heard.revision;
      at = lazy ? now + LIVE_CATCH_UP_MS : now;
    }
    if (Number.isFinite(heard.expiry) && heard.expiry >= synced.at && heard.expiry + 50 < at) { at = Math.max(now, heard.expiry + 50); lazy = false; }
    return [at, lazy];
  }

  function contextWait(now, typing, sentBusy, sentAt, editedAt) {
    if (!sentBusy) return 0;
    const settled = editedAt + SETTLED_CONTEXT_MS;
    return Math.max(0, Math.min(sentAt + TYPING_CONTEXT_MS, typing && settled <= now ? Infinity : settled) - now);
  }

  const WORDS_WAIT_MS = 12000;
  let wordsSince = 0, wordsAt = -1, wordsTimer = 0;
  function watchWords() {
    if (waitingWords() && status === 'ready') setStatus('reconnecting');
    if (!wordsTimer && wordsSince && !closed) wordsTimer = setTimeout(() => { wordsTimer = 0; watchWords(); }, 3000);
  }
  function waitingWords(now = Date.now()) {
    const live = joinedLive(), at = Math.max(base?.revision ?? -1, live?.gen ?? -1);
    if (!base || composing || !(dirty || flight || live?.pending > 0)) { wordsSince = 0; return false; }
    if (!wordsSince || at > wordsAt) { wordsSince = now; wordsAt = at; }
    return now - wordsSince >= WORDS_WAIT_MS;
  }

  function downFor(live) { return pairedId && !liveSince && live.pending > 0 ? 3000 : LIVE_OFFLINE_MS; }
  function liveFallbackDelay(now = Date.now()) {
    const live = joinedLive();
    if (!live || live.state === 'live' || live.state === 'syncing') { liveDownSince = 0; return Infinity; }
    liveDownSince ||= now;
    return Math.max(0, liveDownSince + downFor(live) - now);
  }

  function quietDelay(live, now) {
    if (live) return Math.max(0, Math.min(syncWanted, catchUpAt, lastSyncAt + (pairedId && withheld && joinedLive()?.custody ? 2000 : LIVE_HTTP_MS)) - now);
    const slow = QUIET_DELAYS[Math.min(quietSyncs, QUIET_DELAYS.length - 1)];
    return pairedId ? Math.min(slow, socketlessDelay()) : slow;
  }

  function socketlessDelay() { return quietSyncs < 60 ? SOCKETLESS_SYNC_MS : quietSyncs < 110 ? 10000 : 30000; }

  function schedule(delay = 1500) {
    clearTimeout(timer); timer = 0; timerAt = Infinity;
    if (closed || closing || switching || failures >= 5 || !initialized || !visible()) {
      return;
    }
    timerAt = Date.now() + delay;
    timer = setTimeout(() => { timer = 0; timerAt = Infinity; void cycle(); }, delay);
  }

  function scheduleBy(delay) {
    if (running) return;
    if (!timer || Date.now() + delay < timerAt) schedule(delay);
  }

  function heardNotice(heard) {
    if (!base || !heard || heard.documentId !== base.documentId) return;
    if (exportWork && heard.version >= version && (heard.revision !== exportWork.revision || heard.waiting === 0))
      cancelExport(heard.revision !== exportWork.revision ? 'document_changed' : 'export_expired');
    liveNotice = heard; checkSentAt = 0;
    if (heard.forgotten === true) {
      documentForgotten ??= {epoch: contextEpoch};
      syncWanted = catchUpAt = Infinity;
      if (heard.wanted === true && token && editorKeyFor(token) && !restoring) {
        restoredFor = null;
        void Promise.resolve(window.Rapier.live.leave?.()).catch(() => {}).then(() => restoreCopy());
      }
      return;
    }
    documentForgotten = null;
    const adopted = restoredNotice;
    restoredNotice = null;
    if (adopted && heard.documentId === adopted.documentId && heard.version === adopted.version && heard.revision === adopted.revision &&
        heard.waiting === 0 && heard.pairing !== true && !Number.isFinite(heard.expiry)) { syncedNotice = {...heard, at: Date.now()}; return; }
    if (heard.pairing === true) lookForPairing();
    const [at, lazy] = noticeSyncAt(heard, syncedNotice, joinedLive(), Date.now());
    if (lazy) catchUpAt = Math.min(catchUpAt, at); else syncWanted = Math.min(syncWanted, at);
    const next = Math.min(syncWanted, catchUpAt);
    if (Number.isFinite(next)) scheduleBy(Math.max(0, next - Date.now()));
  }

  function ensureLiveCheck() {
    if (checkTimer || closed) return;
    checkTimer = setTimeout(() => {
      checkTimer = 0;
      if (closed || !visible() || !joinedLive()) return;
      if (checkSentAt && Date.now() - checkSentAt > 10000) { syncWanted = Date.now(); scheduleBy(0); }
      checkSentAt = Date.now();
      _rapierLive.check?.();
      ensureLiveCheck();
    }, LIVE_CHECK_MS);
  }

  const SAVE_WHILE_TYPING_MS = 5000;
  let saveBy = 0;
  function humanEdit() {
    noteTyped();
    editEpoch++;
    lastEdit = Date.now();
    quietSyncs = 0;
    if (base) dirty = true;
    watchWords();
    cancelEditorRequests('document_changed', {waitingOnly: true});
    cancelMaterial('document_changed');
    cancelExport('document_changed');
    publishModelContext();
    contextChanged();
    const now = Date.now();
    if (!saveBy) saveBy = now + SAVE_WHILE_TYPING_MS;
    schedule(liveCarries() ? 500 : Math.max(0, Math.min(500, saveBy - now)));
  }

  function failed(error) {
    if (closed) return;
    failures++;
    lastFailure = {code: String(error?.message || 'UNKNOWN').slice(0, 64), at: Date.now()};
    if (error?.message === 'HOST_UNAVAILABLE' || error?.message === 'PROTOCOL_VERSION') {
      unsubscribe?.(); unsubscribe = null;
      unsubscribeContext?.(); unsubscribeContext = null;
      setStatus('unsupported');
      return;
    }
    if (['CANONICAL_HISTORY_UNAVAILABLE', 'CANONICAL_HISTORY_DIVERGED', 'CANONICAL_ACT_REBASE_CONFLICT',
      'DOCUMENT_METADATA_CHANGED'].includes(error?.message)) {
      failures = 5;
      setStatus('blocked');
      return;
    }
    doorAway = true;
    const offline = failures >= 5;
    if (offline) failures = 4;
    setStatus(offline || status === 'offline' ? 'offline' : 'reconnecting');
    schedule(offline ? 30000 : 1500 * 2 ** (failures - 1));
  }

  let pairedIdentity = null;
  function pairedCopies(mode, run, last = false) {
    if (forgotten && !last) return Promise.resolve(null);
    return new Promise(resolve => {
      let open, late = false;
      try { open = indexedDB.open('rapier-paired-copy', 1); } catch (_) { resolve(null); return; }
      const heard = inTime(() => { late = true; resolve(null); });
      open.onupgradeneeded = () => open.result.createObjectStore('copies');
      open.onerror = () => { heard(); resolve(null); };
      open.onsuccess = () => {
        heard();
        const db = open.result;
        if (late) { db.close(); if (missed) void lookAgain(); return; }
        try {
          const done = db.transaction('copies', mode), asked = run(done.objectStore('copies'));
          done.oncomplete = () => { db.close(); resolve(asked?.result ?? null); };
          done.onerror = done.onabort = () => { db.close(); resolve(null); };
        } catch (_) { db.close(); resolve(null); }
      };
    });
  }
  let unheard = 0, silences = 0;
  function inTime(none) {
    if (pairedId) return () => {};
    let from = unheard ||= Date.now(), timer = 0;
    const look = () => { const at = Date.now(), ms = Math.max(0, from + 8000 - at);
      timer = setTimeout(() => { if (Date.now() - at > ms + 1000) { from = unheard = Date.now(); look(); } else { silences++; missed = true; none(); } }, ms); };
    look();
    return () => { clearTimeout(timer); unheard = 0; };
  }
  let lineSeen = null;
  const seenLine = copy => lineSeen?.documentId === copy.documentId ? lineSeen.line : undefined;
  const keepPairedCopy = () => { void keepCopy(base); };
  let liveKept = '', liveKeeping = 0;
  function keepLiveCopy() {
    const live = joinedLive();
    if (liveKeeping || !live || live.custody || !live.ready || live.gen < base.revision || liveKept === live.documentId + ':' + live.gen) return;
    liveKeeping = setTimeout(async () => {
      const value = await _rapierLive.saved?.().catch(() => null);
      const kept = value && value.documentId === base?.documentId && value.gen >= base.revision && !joinedLive()?.custody
        ? await keepCopy({documentId: value.documentId, revision: value.gen, text: value.text, taken: value.taken}) : null;
      if (kept !== null) liveKept = value.documentId + ':' + value.gen;
      liveKeeping = kept !== null ? 0 : setTimeout(() => { liveKeeping = 0; keepLiveCopy(); }, 5000);
      keepLiveCopy();
    }, 250);
  }
  const keepHeldCopy = value => {
    const held = value?.state;
    return held?.documentId === base?.documentId && Number.isSafeInteger(held?.revision) && typeof held.text === 'string' ? keepCopy(held) : null;
  };
  (globalThis.RapierHeldListeners ||= new Set()).add(keepHeldCopy);
  let identityAsk = null, identityAskedAt = 0;
  const identityKnown = () => object(pairedIdentity) && !pairedIdentity.empty;
  const taken = new Set();
  const onDevice = new Set();
  const noteTaken = ids => { for (const id of ids || []) if (typeof id === 'string') { taken.delete(id); taken.add(id); } while (taken.size > 200) taken.delete(taken.values().next().value); };
  let keptLater = null;
  async function keepCopy(value) {
    if (!base || !value || pairedId && !pairedIdentity) return null;
    const {line, lines} = lineSeen?.documentId === base.documentId ? lineSeen : {};
    if (value !== base) keptLater = {documentId: value.documentId, revision: value.revision};
    else if (keptLater?.documentId === base.documentId && (keptLater.over ? keptLater.over === base : keptLater.revision > base.revision)) return null;
    if (!pairedId) return keepViewCopy(value);
    const row = {documentId: value.documentId, revision: value.revision, filename: value.filename || base.filename, docKind: value.docKind || base.docKind,
      text: value.text, taken: (noteTaken(value.taken || (value.journal || []).map(actId)), [...taken]), ...(line ? {line, ...(lines ? {lines} : {})} : {})};
    if (!identityKnown()) await learnIdentity();
    if (!identityKnown()) return null;
    const heard = [...value.taken || (value.journal || []).map(actId)];
    let beside = false;
    const kept = await pairedCopies('readwrite', store => {
      const at = store.get(pairedId), put = {result: null};
      at.onsuccess = () => {
        const last = at.result, here = last?.documentId === row.documentId;
        if (here && (value === base || last.page !== typedKey) && typeof last.text === 'string' && last.own !== false && !(last.newest && heard.includes(last.newest)) &&
            !holdsAllWords(row.text, last.text) && !grewFrom(value, last.text)) { putAside(store, last); beside = true; }
        store.put({...row, own: typedHere || here && last.own !== false, newest: heard.at(-1), page: typedKey, identity: pairedIdentity, keptAt: Date.now()}, pairedId);
        put.result = pairedId;
      };
      return put;
    });
    if (beside || strandedDrafts.some(draft => draft.key)) void offerAside();
    if (kept !== null) for (const id of row.taken) onDevice.add(id);
    if (typedHere) noteTyped();
    return kept;
  }
  let typedHere = false;
  function holdsAllWords(text, copy, half = false) {
    const wordsOf = value => value.match(/\S+/g) || [], lines = text.split('\n').map(wordsOf);
    let line = 0;
    return copy.split('\n').map(wordsOf).every(words => {
      if (!words.length) return true;
      while (line < lines.length) {
        let at = 0;
        for (const word of lines[line++]) if (word === words[at] || half && at === words.length - 1 && /[\p{L}\p{N}]$/u.test(words[at]) && word.startsWith(words[at])) at++;
        if (at === words.length) return true;
      }
      return false;
    });
  }
  function alreadyIn(text, met, rows, texts) {
    const words = new Set(text.match(/\S+/g));
    const wrote = at => {
      const now = texts[at], {pos = 0, inserted = ''} = rows[at - 1].splices[0] || {}; let from = pos, to = pos + inserted.length;
      while (from && /\S/.test(now[from - 1])) from--;
      while (to < now.length && /\S/.test(now[to])) to++;
      const touched = now.slice(from, to).match(/\S+/g) || [], before = inserted ? null : new Set(texts[at - 1].match(/\S+/g));
      return touched.every(word => words.has(word)) && (!before || touched.some(word => !before.has(word)));
    };
    let at = rows.length;
    while (at && !(wrote(at) && holdsAllWords(text, texts[at]) && !holdsAllWords(met, texts[at]))) at--;
    return at;
  }
  function grewFrom(value, text) {
    let at = value.text;
    for (const act of (value.journal || []).slice(-200).reverse()) {
      if (at === text) return true;
      at = act.splices ? RapierLedger._rapierTransformSplices(at, act.splices, true) : null;
      if (at === null) return false;
    }
    return at === text;
  }
  function heldHalfTyped(value, text) {
    if (!holdsAllWords(value.text, text, true)) return false;
    const linesOf = text => { const lines = new Map(); for (const line of text.split('\n')) if (line.trim()) lines.set(line, (lines.get(line) || 0) + 1); return lines; };
    const wanted = linesOf(text);
    for (let at = value.text, acts = (value.journal || []).slice(-200); at !== null;) {
      const lines = linesOf(at);
      for (const [line, times] of wanted) if (lines.get(line) >= times) wanted.delete(line);
      if (!wanted.size) return true;
      const act = acts.pop(); at = act?.splices ? RapierLedger._rapierTransformSplices(at, act.splices, true) : null;
    }
    return false;
  }
  const ASIDE_MS = 30 * 86400000, asidePrefix = () => 'kept:aside:' + wordsOwner + ':';
  const asideKey = text => asidePrefix() + RapierLedger.textRoot(text);
  const putAside = (store, {documentId, filename, docKind, text}) => {
    const key = asideKey(text), at = store.get(key);
    at.onsuccess = () => store.put({documentId, filename, docKind, text, aside: true, ...at.result, keptAt: Date.now()}, key);
    return at;
  };
  async function keepAside(row) {
    await pairedCopies('readwrite', store => putAside(store, row));
    if (!object(await pairedCopies('readonly', store => store.get(asideKey(row.text))))) return false;
    void offerAside();
    return true;
  }
  async function offerAside() {
    const rows = wordsOwner ? await pairedCopies('readonly', store => store.getAll(IDBKeyRange.bound(asidePrefix(), asidePrefix() + '\uffff'))) : null;
    if (closed || !base || !rows) return;
    const left = [];
    for (const row of rows) {
      if (row.keptAt < Date.now() - ASIDE_MS || !row.taken && row.documentId === base.documentId && (holdsAllWords(base.text, row.text) || heldHalfTyped(base, row.text))) {
        if (row.keptAt < Date.now() - 10000) await pairedCopies('readwrite', store => store.delete(asideKey(row.text)));
      } else if (!row.taken && row.documentId === base.documentId) left.push(row);
    }
    const before = strandedDrafts.filter(draft => draft.key);
    const gone = before.filter(draft => !rows.some(row => asideKey(row.text) === draft.key) && !holdsAllWords(base.text, draft.text) && !heldHalfTyped(base, draft.text));
    const now = gone.concat(left.filter((row, at) => !left.some((other, index) => index !== at && holdsAllWords(other.text, row.text) && (index < at || !holdsAllWords(row.text, other.text))))
      .map(row => before.find(draft => draft.key === asideKey(row.text)) || {text: row.text, filename: row.filename, docKind: row.docKind, delivered: false, key: asideKey(row.text)}));
    if (now.length === before.length && now.every(draft => before.includes(draft))) return;
    strandedDrafts = [...strandedDrafts.filter(draft => !draft.key), ...now];
    setStatus(status);
  }
  function learnIdentity() {
    if (identityAsk || Date.now() - identityAskedAt < 10000) return identityAsk;
    identityAskedAt = Date.now();
    return identityAsk = (async () => {
      const kept = (await keptPairedCopy())?.identity;
      const known = kept || (await fetch(globalThis.RAPIER_DOOR + '/admit', {method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: {'Content-Type': 'application/json'}, body: '{}'}).then(response => response.ok ? response.json() : null, () => null))?.identity;
      if (object(known) && !known.empty && !identityKnown()) pairedIdentity = known;
    })().finally(() => { identityAsk = null; });
  }
  const lineStores = async () => ((await indexedDB.databases?.().catch(() => [])) || []).map(({name}) => name || '')
    .filter(name => /:(?:live|custody)$/.test(name) && name.startsWith(pairedId ? '/d/' : globalThis.RapierStorage?.scope || location.pathname));
  const inLineStore = (name, run) => new Promise(resolve => {
    const at = indexedDB.open(name); at.onerror = () => resolve(null);
    at.onsuccess = () => { const done = () => { at.result.close(); resolve(null); };
      try { const kind = name.endsWith(':live') ? 'sessions' : 'custody', change = at.result.transaction(kind, 'readwrite'); run(change.objectStore(kind)); change.oncomplete = change.onabort = done; } catch (_) { done(); } };
  });
  async function clearOld() {
    const old = Date.now() - ASIDE_MS, open = ((await navigator.locks?.query())?.held || []).map(lock => lock.name + ':'),
      left = key => { const own = 'rapier-typed:' + String(key).replace(/:value$/, '') + ':'; return !open.some(name => name.startsWith(own)); };
    const clear = (store, left) => {
      const kept = new Set(), values = [], each = store.openCursor();
      each.onsuccess = () => {
        const at = each.result, row = at?.value, key = at?.key;
        if (!at) { for (const key of values) if (!kept.has(key.slice(0, -6))) store.delete(key); return; }
        const gone = row?.keptAt < old && left(key);
        if (gone && String(key).endsWith(':value')) values.push(key);
        else if (gone) at.delete();
        else { kept.add(key); if (object(row) && (!Number.isFinite(row.keptAt) || row.keptAt < old)) at.update({...row, keptAt: Date.now()}); }
        at.continue();
      };
      return each;
    };
    await pairedCopies('readwrite', store => clear(store, left));
    const lines = async own => { for (const name of names) if (name.startsWith(scope + ':') === own) await inLineStore(name, store => clear(store, key => !open.includes('rapier:live-store:' + JSON.stringify([name.replace(/custody$/, 'live'), key]) + ':'))); };
    const scope = globalThis.RapierStorage?.scope || location.pathname, names = await lineStores();
    await lines(true); void lines(false).catch(() => {});
    let rows = [];
    try { rows = Object.keys(localStorage); } catch (_) {}
    for (const name of rows) if (name.startsWith(LEFT) && left(name.slice(LEFT.length))) try { if (JSON.parse(localStorage.getItem(name))?.at < old) localStorage.removeItem(name); } catch (_) {}
  }
  let forgotten = false;
  async function forgetHere() {
    if (pairedId && base) await offerAside().catch(() => {});
    if (!pairedId || !base || forgotten || switching || !await flush() || dirty || flight || strandedDrafts.length) return 'unsent';
    if ((await navigator.locks?.query())?.held.some(lock => lock.name.startsWith('rapier-typed:' + pairedId + ':') && lock.name !== 'rapier-typed:' + typedKey)) return 'open';
    forgotten = closed = true;
    clearTimeout(timer); clearTimeout(typedTimer);
    typedStore?.close(); typedStore = null;
    await window.Rapier?.live?.leave?.();
    await new Promise(done => setTimeout(done, 1500));
    await pairedCopies('readwrite', store => { for (const [from, to] of [[pairedId, pairedId], [pairedId + ':', pairedId + ':\uffff'], [asidePrefix(), asidePrefix() + '\uffff']]) store.delete(IDBKeyRange.bound(from, to)); return store.count(); }, true);
    const scope = globalThis.RapierStorage?.scope || location.pathname;
    for (const name of await lineStores()) if (name === scope + ':live' || name === scope + ':custody') await inLineStore(name, store => { store.clear(); });
    try { for (const name of Object.keys(localStorage)) if (name.startsWith(LEFT + pairedId + ':') || name.startsWith('rapier:live:' + JSON.stringify([scope]).slice(0, -1))) localStorage.removeItem(name); } catch (_) {}
    const ended = await fetch(globalThis.RAPIER_DOOR + '/admit', {method: 'DELETE', credentials: 'same-origin', cache: 'no-store'}).then(answer => answer.ok, () => false);
    return ended ? '' : 'paired';
  }

  let wordsOwner = pairedId || '', typedKey = pairedId ? pairedId + ':' + crypto.randomUUID() : '';
  let typedTimer = 0, typedStore = null, typedHeld = '';
  const openTyped = () => new Promise(resolve => {
    const open = indexedDB.open('rapier-paired-copy', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('copies');
    open.onerror = resolve;
    open.onsuccess = () => { typedStore = open.result; typedStore.onclose = typedStore.onversionchange = () => { typedStore?.close(); typedStore = null; }; resolve(); };
  });
  function noteTyped() {
    typedHere = true;
    if (typedKey && base && !typedTimer) typedTimer = setTimeout(() => keepTyped(), 300);
  }
  const LEFT = 'rapier:typed:', LEFT_CHARS = 65536;
  const throughActs = (text, acts, back) => (back ? acts.toReversed() : acts).reduce((now, act) => now === null ? null : RapierLedger._rapierTransformSplices(now, act.splices, back), text);
  let storedActs = [], leftRow = false, leftMoved = null, leftCopy = null;
  const leftKeys = () => { try { return Object.keys(localStorage).filter(name => name.startsWith(LEFT + wordsOwner + ':')).map(name => name.slice(LEFT.length)); } catch (_) { return []; } };
  function leaveRow({text, ...row}) {
    let at = 0;
    while (at < row.acts.length && JSON.stringify(row.acts[at]) === storedActs[at]) at++;
    const acts = row.acts.slice(at), before = throughActs(text, acts, true);
    if (!acts.length || before === null) return;
    const value = JSON.stringify({...row, acts, before: RapierLedger.textRoot(before), at: Date.now()});
    if (value.length > LEFT_CHARS) return;
    try { localStorage.setItem(LEFT + typedKey, value); leftRow = true; } catch (_) {}
  }
  async function takeLeft(key) {
    try {
      const {before, at: _at, ...left} = JSON.parse(localStorage.getItem(LEFT + key)) || {};
      if (!before) return;
      const row = await pairedCopies('readonly', store => store.get(key)), copy = await pairedCopies('readonly', store => store.get(wordsOwner));
      let made = null;
      for (let k = row?.acts?.length ?? -1, text = row?.text; k >= 0 && typeof text === 'string' && !made; text = k ? throughActs(text, [row.acts[k - 1]], true) : null, k--)
        if (RapierLedger.textRoot(text) === before) made = {acts: [...row.acts.slice(0, k), ...left.acts], text: throughActs(text, left.acts)};
      for (const {text} of [copy, leftCopy].filter(object)) if (!made && typeof text === 'string' && RapierLedger.textRoot(text) === before) made = {acts: left.acts, text: throughActs(text, left.acts)};
      const words = left.acts.flatMap(act => act.splices).map(({inserted}) => inserted).join('').trim();
      if (typeof made?.text === 'string' ? await pairedCopies('readwrite', store => store.put({...left, ...made}, key)) !== null
        : !words || await keepAside({documentId: left.documentId, filename: left.filename, docKind: left.docKind, text: words})) localStorage.removeItem(LEFT + key);
    } catch (_) {}
  }
  const moveLeft = () => leftMoved ||= (async () => {
    const keys = leftKeys();
    if (keys.length) leftCopy = await pairedCopies('readonly', store => store.get(wordsOwner));
    for (const key of keys) if (key !== typedKey) await navigator.locks?.request('rapier-typed:' + key, {ifAvailable: true}, lock => lock ? takeLeft(key) : null);
  })();
  function keepTyped(leaving = false) {
    clearTimeout(typedTimer); typedTimer = 0;
    if (!typedKey || !base || forgotten) return;
    let again = true;
    try {
      const settled = _rapierSettlePendingDocumentChange();
      const known = pairedId ? onDevice : new Set([...taken, ...(base.journal || []).map(actId)]), rows = rapier.undo.ledger.filter(entry => entry.transaction);
      const acts = (!pairedId && liveCarries() ? [] : rows.slice(rows.findLastIndex(entry => known.has(actId(entry.transaction))) + 1))
        .map(entry => ({id: actId(entry.transaction), splices: (RapierLedger._rapierRecordSplices(entry, rapier.undo.ledger) || []).map(({pos, removed, inserted}) => ({pos, removed, inserted}))}));
      const held = acts.length ? acts.at(-1).id + ':' + acts.length + ':' + rapier.revision.generation : pairedId && typedHere && settled ? 'ground:' + rapier.revision.generation : '';
      again = !settled || acts.length > 0;
      const row = held && {documentId: base.documentId, filename: rapier.document.filename, docKind: rapier.document.docKind, text: _rapierSourceText(), acts, keptAt: Date.now()};
      if (leftRow) { leftRow = false; localStorage.removeItem(LEFT + typedKey); }
      if (leaving && row) leaveRow(row);
      if (held !== typedHeld) {
        if (!typedStore) { void openTyped(); again = true; }
        else {
          const change = typedStore.transaction('copies', 'readwrite'), store = change.objectStore('copies');
          if (row) store.put(row, typedKey);
          else store.delete(typedKey);
          const acts = (row?.acts || []).map(act => JSON.stringify(act));
          change.onabort = () => { typedHeld = ''; };
          change.oncomplete = () => { storedActs = acts; };
          change.commit?.();
          typedHeld = held;
        }
      }
    } catch (_) { typedStore = null; }
    if (again) typedTimer = setTimeout(() => keepTyped(), 600);
  }
  const brought = new Set();
  const holdTyped = () => void navigator.locks?.request('rapier-typed:' + typedKey, () => new Promise(() => {}));
  function ownWords(value) {
    wordsOwner = 'v:' + value.documentId; typedKey = wordsOwner + ':' + crypto.randomUUID(); typedHeld = '';
    holdTyped();
  }
  async function bringTyped() {
    if (!typedKey || !navigator.locks) return;
    await openTyped();
    await moveLeft();
    holdTyped();
    const keys = new Set([...await pairedCopies('readonly', store => store.getAllKeys(IDBKeyRange.bound(wordsOwner + ':', wordsOwner + ':\uffff'))) || [], ...leftKeys()]);
    const bring = async (key, opening) => {
      await takeLeft(key);
      const row = await pairedCopies('readonly', store => store.get(key));
      if (!object(row) || typeof row.text !== 'string' || !Array.isArray(row.acts)) return true;
      if (!row.acts.length) { await pairedCopies('readwrite', store => store.delete(key)); return true; }
      row.refused = 0;
      while (!closed && !await placeTyped(row, opening)) { if (opening) return false; await new Promise(resolve => setTimeout(resolve, 500)); }
      if (closed) return true;
      for (const {id} of row.acts) brought.add(id);
      keepTyped();
      await pairedCopies('readwrite', store => store.delete(key));
      return true;
    };
    for (const key of keys) if (key !== typedKey) {
      const name = 'rapier-typed:' + key;
      if (!await navigator.locks.request(name, {ifAvailable: true}, lock => lock ? bring(key, true) : false)) void navigator.locks.request(name, () => bring(key, false));
    }
  }
  async function laterCopy(kept) {
    await moveLeft();
    const open = new Set((await navigator.locks?.query())?.held.map(lock => lock.name));
    const range = IDBKeyRange.bound(pairedId + ':', pairedId + ':\uffff'), keys = await pairedCopies('readonly', store => store.getAllKeys(range));
    for (const key of keys || []) {
      const row = open.has('rapier-typed:' + key) ? null : await pairedCopies('readonly', store => store.get(key));
      if (row?.documentId !== kept.documentId || !Array.isArray(row.acts)) continue;
      const known = new Set(kept.taken), acts = row.acts.slice(row.acts.findLastIndex(act => known.has(act.id)) + 1);
      let before = row.text;
      for (const act of acts.slice().reverse()) before = before === null ? null : RapierLedger._rapierTransformSplices(before, act.splices, true);
      if (acts.length && before === kept.text) return {...kept, text: row.text, revision: kept.revision + acts.length, later: true, first: kept};
    }
    return null;
  }
  const spliceBetween = (before, after) => {
    let start = 0, end = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    while (end < before.length - start && end < after.length - start && before.at(-1 - end) === after.at(-1 - end)) end++;
    return {pos: start, removed: before.slice(start, before.length - end), inserted: after.slice(start, after.length - end)};
  };
  async function placeTyped(row, opening) {
    if (!base || flight || switching || restoring && !opening || liveJoin || composing || contextBusy()) return false;
    const live = joinedLive();
    if (live && !(live.ready && live.state === 'live')) return false;
    let local;
    try { local = await host.snapshot(); } catch (_) { return false; }
    const known = new Set([...taken, ...brought, ...(base.journal || []).map(actId), ...local.journal.map(actId)]);
    const acts = row.acts.slice(row.acts.findLastIndex(act => known.has(act.id)) + 1);
    if (local.text === row.text) return true;
    if (!acts.length) return holdsAllWords(local.text, row.text) || grewFrom(local, row.text) || await keepAside(row);
    let before = row.text;
    for (const act of acts.slice().reverse()) before = before === null ? null : RapierLedger._rapierTransformSplices(before, act.splices, true);
    const {paperOf, unsign} = globalThis.RapierKernel, unsigned = before === null ? row.text : unsign(before, row.text, row.text);
    const waits = unsigned !== row.text && (local.documentId !== row.documentId || paperOf(local.text) !== paperOf(before));
    const kept = waits ? {...row, text: unsigned} : row;
    const linesOf = value => value.split('\n').filter(line => line.trim()).sort().join('\n');
    if (waits && linesOf(unsigned) === linesOf(before)) { if (!live) freshLive = base.documentId; host.signAgain(); return true; }
    let text = null;
    if (local.documentId === row.documentId && before !== null) {
      if (local.text === before) text = kept.text;
      else {
        const other = spliceBetween(before, local.text), stop = other.pos + other.removed.length;
        const mine = spliceBetween(before, kept.text), last = mine.pos + mine.removed.length;
        if (last < other.pos) text = local.text.slice(0, mine.pos) + mine.inserted + local.text.slice(last);
        else if (mine.pos > stop) {
          const moved = local.text.length - before.length;
          text = local.text.slice(0, mine.pos + moved) + mine.inserted + local.text.slice(last + moved);
        } else {
          const from = mine.pos && before.lastIndexOf('\n', mine.pos - 1) + 1, to = before.indexOf('\n', last), end = to < 0 ? before.length : to;
          const lines = '\n' + before.slice(from, end) + '\n', here = ('\n' + local.text + '\n').split(lines);
          if (lines.trim() && ('\n' + before + '\n').split(lines).length === 2 && here.length === 2)
            text = (here[0] + '\n' + before.slice(from, mine.pos) + mine.inserted + before.slice(last, end) + '\n' + here[1]).slice(1, -1);
        }
      }
    }
    if (text === null) return await keepAside(kept);
    if (!live) freshLive = base.documentId;
    const placed = await host.bringWords(local, text).catch(() => null);
    if (placed?.ok) { if (waits) host.signAgain(); humanEdit(); schedule(0); }
    else if (++row.refused > 20) return await keepAside(kept);
    return placed?.ok === true;
  }
  const VIEW_COPY_MS = 30 * 86400000;
  const digestOf = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
  const viewCopyKey = async (value = token) => value ? 'v:' + await digestOf(value) : null;
  let missed = false, looking = null;
  const lookAgain = () => looking ||= (async () => {
    const before = silences, kept = await keptViewCopy();
    if (silences !== before || !base) return;
    if (kept?.documentId === base.documentId && !holdsAllWords(base.text, kept.text) && !await keepAside(kept)) return;
    missed = false;
  })().finally(() => { looking = null; });
  async function keepViewCopy(value = base) {
    if (pairedId || !base || !token) return;
    if (missed) { await lookAgain(); if (missed || !base) return; }
    const key = await viewCopyKey();
    if (key && base) return pairedCopies('readwrite', store => store.put({documentId: value.documentId, revision: value.revision, filename: value.filename || base.filename,
      docKind: value.docKind || base.docKind, text: value.text, line: seenLine(value), taken: [...taken, ...value.taken || (value.journal || []).map(actId)].slice(-1000), keptAt: Date.now()}, key));
  }
  async function keptViewCopy(value = token) {
    if (pairedId || !value) return null;
    const key = await viewCopyKey(value), copy = key ? await pairedCopies('readonly', store => store.get(key)) : null;
    if (!object(copy) || typeof copy.text !== 'string') return null;
    if (!(copy.keptAt > Date.now() - VIEW_COPY_MS)) { void pairedCopies('readwrite', store => store.delete(key)); return null; }
    return copy;
  }
  let viewAsked = false;
  async function viewWords(value) {
    if (pairedId || base || viewAsked || !token || !value) return false;
    viewAsked = true;
    wordsOwner = 'v:' + value.documentId; typedKey = wordsOwner + ':' + crypto.randomUUID();
    let kept = await keptViewCopy();
    if (kept?.documentId !== value.documentId) kept = null;
    const {name, rows} = await liveSessions().catch(() => { owesHere = true; return {rows: []}; });
    const sessions = rows.filter(([, session]) => session?.documentId === value.documentId && !session.private && typeof session.base === 'string');
    for (const [, session] of sessions) {
      const last = kept || value;
      if (session.gen > last.revision) kept = {documentId: value.documentId, revision: session.gen, filename: session.filename || last.filename, docKind: last.docKind,
        text: session.base, line: last.line, log: session.log};
    }
    if (sessions.some(([, session]) => session.pending?.length)) kept ||= value;
    if (!(kept?.revision >= value.revision) || !editorKeyFor(token)) return false;
    for (const id of [...kept.taken || [], ...(kept.log || []).map(row => row.actId)]) brought.add(id);
    const open = new Set((await navigator.locks?.query())?.held.map(lock => lock.name));
    const unsent = await pairedCopies('readonly', store => store.getAll(IDBKeyRange.bound(wordsOwner + ':', wordsOwner + ':\uffff')));
    const written = new Set((unsent || []).flatMap(row => row.acts || []).map(act => act.id));
    for (const [slot, session] of sessions) if (session.pending?.some(({actId: id}) => !brought.has(id) && !written.has(id)) && !open.has('rapier:live-store:' + JSON.stringify([name, slot])) &&
        !await owedRow({documentId: kept.documentId, filename: kept.filename, docKind: kept.docKind, text: session.text}, session.base, session.pending)) owesHere = true;
    freshLive = value.documentId;
    await restoreCopy(kept).catch(() => {});
    if (!base) { incoming = {...value, revision: kept.revision, filename: kept.filename, docKind: kept.docKind, text: kept.text, journal: undefined}; restoredFor = null; failures = 0; }
    return !!base;
  }
  async function owedRow(row, at, rows) {
    const splice = (text, {at: pos, remove, insert}) => text.slice(0, pos) + insert + text.slice(pos + remove);
    const acts = rows.map(({actId: id, splices}) => {
      const before = at; at = splices.toReversed().reduce(splice, at);
      return {id, splices: splices.map(row => ({pos: row.at, removed: before.slice(row.at, row.at + row.remove), inserted: row.insert})).reverse()};
    });
    return at === row.text ? await pairedCopies('readwrite', store => store.put({...row, acts}, wordsOwner + ':' + crypto.randomUUID())) !== null : keepAside(row);
  }
  let movedFrom = null, movedAt = 0, movedOpened = null;
  async function keepMoved() {
    if (!movedFrom) return;
    movedAt = Date.now();
    await pairedCopies('readwrite', store => store.put({moved: token, editorKey: editorKeyFor(token), editorTransport: editorTransports.get(token), live: liveBindings.get(token), withheld, keptAt: movedAt, ...(movedOpened ? {opened: movedOpened} : {})}, movedFrom));
  }
  async function movedTo(value, shownAgain) {
    let last = null;
    for (const seen = new Set(); value && !seen.has(value);) {
      seen.add(value);
      const at = await viewCopyKey(value); value = null;
      for (const key of shownAgain ? ['opened:' + at, at] : [at]) {
        const row = await pairedCopies('readonly', store => store.get(key));
        if (!object(row) || !validToken(row.moved) || !(row.keptAt > Date.now() - VIEW_COPY_MS)) continue;
        last = {...row, from: key, begun: row.opened || last?.begun}; value = row.moved;
        break;
      }
    }
    return last;
  }
  async function asKeptHere(result) {
    const data = toolData(result), moved = await movedTo(data.document, data.created === true);
    if (!moved || base || token && token !== data.document) return result;
    token = moved.moved; movedFrom = moved.from; movedAt = moved.keptAt; movedOpened = moved.opened || null; withheld = moved.withheld === true;
    return {...result, structuredContent: {...data, ...(moved.begun ? {documentId: moved.begun.value.documentId, version: moved.begun.version} : {}), document: token},
      _meta: {...result._meta, rapier: {editorKey: moved.editorKey, editorTransport: moved.editorTransport, live: moved.live, editorDocument: token, snapshot: moved.begun?.value || metadata(result).snapshot}}};
  }
  async function keptPairedCopy() {
    const copy = pairedId ? await pairedCopies('readonly', store => store.get(pairedId)) : null;
    if (!object(copy) || !object(copy.identity) || typeof copy.text !== 'string') return null;
    return copy;
  }

  async function keptHere(local) {
    for (let tries = 0; tries < 10; tries++, await new Promise(done => setTimeout(done, 200))) {
      const copy = pairedId ? await keptPairedCopy() : await keptViewCopy();
      if (copy?.documentId === local.documentId && copy.text === local.text) return true;
    }
    return false;
  }

  let restoring = false, restoredFor = '', restoredAt = 0, quietUntil = 0, heldAsks = 0;
  const LET_GO_MS = 13000;
  const RESTORE_FLOOR_MS = 5000;
  async function restoreCopy(kept = null) {
    const held = kept || base;
    restoring = true;
    restoredFor = held.documentId + ':' + held.revision;
    try {
      const identity = kept?.identity || (pairedId ? (pairedIdentity && !pairedIdentity.empty ? pairedIdentity : (await keptPairedCopy())?.identity) : null);
      const {prefix, ownerKey, capabilityHash, bearer} = identity || {};
      const result = await call('document.restore', {document: token, documentId: held.documentId, revision: held.revision,
        filename: held.filename, ...(held.docKind ? {docKind: held.docKind} : {}), text: held.text,
        ...(typeof held.line === 'string' ? {line: held.line, ...(held.lines ? {lines: {path: held.lines.path, acts: [...new Set([...held.lines.acts, ...(held.journal ? held.journal.map(actId) : held.taken || []).map(id => id.slice(-10))])].slice(-256)}} : {})} : {}),
        ...(identity ? {identity: {prefix, ownerKey, capabilityHash, ...(bearer === true ? {bearer: true} : {})}} : {})});
      const outcome = result?.structuredContent?.outcome ?? toolData(result)?.outcome;
      const waits = ['editor_unavailable', 'EDITOR_REQUEST_EXPIRED'].includes(result?.structuredContent?.reason ?? result?.structuredContent?.code);
      if (!waits && (result?.isError || !['restored', 'held'].includes(outcome))) { failures = 5; setStatus('unavailable'); return; }
      if (waits || outcome === 'held' && !snapshot(metadata(result).snapshot)) {
        const later = kept?.identity && !kept.later ? await laterCopy(kept) : null;
        if (later) return await restoreCopy(later);
        const pause = heldAsks++ ? LET_GO_MS : 1500;
        restoredFor = null; quietUntil = Date.now() + pause;
        setStatus('reconnecting');
        setTimeout(() => {
          if (closed || restoring) return;
          if (joinedLive()?.state === 'live') schedule(0); else void restoreCopy(kept?.later ? kept.first : kept);
        }, pause);
        return;
      }
      heldAsks = 0;
      if (identity && pairedIdentity?.empty === true) pairedIdentity = identity;
      if (outcome === 'restored') {
        keptLater = keptLater?.documentId === held.documentId && keptLater.revision > held.revision ? {...keptLater, over: base} : null;
        await window.Rapier?.live?.leave?.();
        freshLive = held.documentId; if (!liveStops) liveRetryAt = 0; liveDownSince = 0;
      }
      const stands = metadata(result).snapshot?.line;
      if (outcome === 'held' && typeof stands === 'string' && stands !== held.line) freshLive = held.documentId;
      if (outcome === 'restored') handedBack = held === base && Array.isArray(held.journal) && held.journal.length
        ? {documentId: held.documentId, revision: held.revision, journal: held.journal, historyComplete: held.historyComplete} : null;
      lastSyncAt = Date.now(); syncWanted = catchUpAt = Infinity; checkSentAt = 0; documentForgotten = null;
      const restoredData = toolData(result);
      restoredNotice = Number.isSafeInteger(restoredData?.version) && Number.isSafeInteger(restoredData?.revision)
        ? {documentId: held.documentId, version: restoredData.version, revision: restoredData.revision} : null;
      if (outcome === 'restored' && base && base.documentId === held.documentId && restoredNotice) {
        version = viewVersion(restoredData.version) ?? version;
        const {line, lineBase, lines} = metadata(result).snapshot || {};
        if (held === base && typeof line === 'string') Object.assign(base, {line, lineBase, lines});
      }
      if (!base) { captureIncoming(result); await loadIncoming(false, null, true); }
      restoredFor = null; restoredAt = Date.now();
      failures = 0;
      setStatus('ready');
      schedule(0);
    } catch (error) {
      restoredFor = handedOver = null; restoredAt = Date.now(); failed(error);
    }
    finally { restoring = false; }
  }

  function ensureResult(result) {
    if (!object(result)) throw new Error('INVALID_RESULT');
    if (!result.isError) {
      if (!restoring) restoredFor = null;
      if (doorAway) { doorAway = false; liveRetryAt = liveStops = 0; }
      return true;
    }
    const code = result.structuredContent?.code;
    const latest = metadata(result).snapshot, latestVersion = viewVersion(result.structuredContent?.version);
    if (snapshot(latest) && latestVersion !== null && (!base || latest.documentId === base.documentId)) {
      incoming = latest;
      incomingVersion = latestVersion;
    }
    if (code === 'REVISION_CONFLICT') {
      setStatus('comparison_changed');
      return false;
    }
    if (['CANONICAL_ACT_REBASE_CONFLICT', 'INVALID_CANONICAL_ACTS', 'DOCUMENT_METADATA_CHANGED',
      'DRAFT_BASE_UNAVAILABLE', 'COMMIT_RECEIPT_EXPIRED'].includes(code)) {
      failures = 5;
      setStatus('blocked');
      flight = null;
      contextChanged();
      if (triesAgain('anew')) setTimeout(() => { if (status === 'blocked' && !closed) { failures = 0; schedule(0); } }, 5000);
      return false;
    }
    if (code === 'DOCUMENT_UNAVAILABLE' && base && token && editorKeyFor(token) && !restoring && restoredFor !== base.documentId + ':' + base.revision) {
      const wait = restoredAt + RESTORE_FLOOR_MS - Date.now();
      if (wait > 0) schedule(wait); else void restoreCopy();
      return false;
    }
    if (code === 'DOCUMENT_UNAVAILABLE' && !base && pairedId && token && editorKeyFor(token) && !restoring && !restoredFor) {
      restoring = true;
      void keptPairedCopy().then(kept => {
        restoring = false;
        if (kept) return restoreCopy(kept);
        failures = 5; setStatus('unavailable'); asksOnAway(result);
      });
      return false;
    }
    if (code === 'DOCUMENT_UNAVAILABLE' && !base && !pairedId && token && editorKeyFor(token) && !restoring && !restoredFor) {
      restoring = true;
      void keptViewCopy().then(kept => {
        restoring = false;
        if (kept) return restoreCopy(kept);
        failures = 5; setStatus('unavailable'); asksOnAway(result);
      });
      return false;
    }
    if (code === 'DOCUMENT_UNAVAILABLE') {
      failures = 5;
      setStatus('unavailable'); asksOnAway(result);
      return false;
    }
    if (code === 'SAVES_COALESCED') {
      coalesceUntil = Date.now() + Math.min(60000, Math.max(1000, Number(result.structuredContent?.retryAfter) * 1000 || 60000));
      setStatus('coalescing');
      schedule(coalesceUntil - Date.now());
      return false;
    }
    if (code === 'PAIRING_REQUIRED') {
      failures = 5;
      setStatus('unpaired');
      return false;
    }
    if (code === 'HUMAN_AUTHORITY_REQUIRED') {
      failures = 5;
      setStatus('expired');
      return false;
    }
    throw new Error('TOOL_ERROR');
  }

  const chatFileId = file => /^openai-file:((?:sediment:\/\/)?[A-Za-z0-9_-]{1,200})$/.exec(file?.resourceUri || '')?.[1] || '';
  async function readChatFile(file, maxBytes, picture = false) {
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const id = chatFileId(file), parts = await hostDownload(id, maxBytes, controller.signal, undefined, {fallback: chatLinks.get(id) || ''});
      const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
      return {...(picture ? {} : {text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes)}), bytes, mimeType: ''};
    } finally { clearTimeout(timeout); }
  }

  async function hydrateHostFile(result, file) {
    const chatFile = Boolean(chatFileId(file));
    const openaiResource = object(capabilities.extensions?.['openai/resource']) || object(capabilities.experimental?.['openai/resource']);
    if (!chatFile && !openaiResource && !object(capabilities.serverResources)) return null;
    const hostAdapter = openaiResource ? undefined : 'standard';
    const data = toolData(result), initial = metadata(result).snapshot, hydration = metadata(result).fileHydration;
    if (!snapshot(initial) || !validToken(data.document) ||
        !hydration?.id || !['pending', 'complete', 'superseded'].includes(hydration.status)) throw new Error('FILE_HOST_UNAVAILABLE');
    const epoch = ++fileOpenEpoch;
    if (/\.(?:jxl|png|jpe?g|gif|webp|avif|heic|heif|tiff?|bmp)$/i.test(file.name)) {
      const limit = typeof CHAT_PICTURE_BYTES === 'number' ? CHAT_PICTURE_BYTES : 256 * 1024 * 1024;
      const resource = chatFile ? await readChatFile(file, limit, true) : await globalThis.RapierHostFiles.readHostBytes(request, file, limit, hostAdapter);
      if (closed || closing || epoch !== fileOpenEpoch) return null;
      hydratedFiles.add(data.document);
      pendingFileResult = null;
      if (typeof base !== 'undefined' && !base && status === 'opening') setStatus('converter');
      await openConverter({localFiles: [new File([resource.bytes], file.name, {type: resource.mimeType || (/\.jxl$/i.test(file.name) ? 'image/jxl' : '')})]});
      return null;
    }
    pendingFileResult = result;
    const work = (async () => {
      let attempt = fileAttempts.get(data.document);
      if (!attempt) {
        const resource = chatFile ? await readChatFile(file, globalThis.RapierAgentCatalog.MAX_TEXT_BYTES)
          : await globalThis.RapierHostFiles.readHostFile(request, file, globalThis.RapierAgentCatalog.MAX_TEXT_BYTES, hostAdapter);
        attempt = {resource, args: {document: data.document, expectedRevision: hydration.baseRevision,
          text: resource.text, filename: file.name,
          docKind: /\.(?:md|markdown)$/i.test(file.name) ? 'markdown' : /\.svg$/i.test(file.name) ? 'code' : 'text',
          hydration_id: hydration.id, commitId: hydration.id}};
        fileAttempts.set(data.document, attempt);
      }
      const {resource} = attempt;
      if (closed || closing || epoch !== fileOpenEpoch) return null;
      let committed = hydration.status === 'pending' ? await call('document.commit', attempt.args) : result;
      const late = committed.structuredContent?.code === 'DOCUMENT_UNAVAILABLE', signed = late && globalThis.RapierKernel.signedRefusal('', resource.text);
      if (late && !signed)
        committed = await call('document.restore', {document: data.document, documentId: initial.documentId, revision: initial.revision + 1,
          filename: attempt.args.filename, docKind: attempt.args.docKind, text: resource.text});
      if (signed || (committed.structuredContent?.reason || committed.structuredContent?.code) === 'signature_person_only') {
        hydratedFiles.add(data.document);
        fileAttempts.delete(data.document);
        pendingFileResult = null;
        host.notify('This file is signed. Choose Open file to see it.', 'info');
        return result;
      }
      const value = metadata(committed).currentSnapshot || metadata(committed).snapshot;
      if (committed.isError || !snapshot(value) || value.documentId !== initial.documentId) throw new Error('FILE_OPEN_CONFLICT');
      if (closed || closing || epoch !== fileOpenEpoch) return null;
      if (!chatFile) {
        const store = globalThis.RapierHostFiles.createHostFileBinding({request, file, resource,
          baselineVerified: value.text === resource.text,
          maxBytes: globalThis.RapierAgentCatalog.MAX_TEXT_BYTES, changed: () => { setStatus(status); void publishModelContext(); }});
        fileBindings.set(data.document, {document: data.document, documentId: value.documentId, store});
      }
      else if (value.text === resource.text) rememberHostFile({fileId: chatFileId(file), fileName: value.filename, documentId: value.documentId, sum: await textSum(value.text)});
      hydratedFiles.add(data.document);
      fileAttempts.delete(data.document);
      pendingFileResult = null;
      return {...committed, structuredContent: {...toolData(committed), document: data.document,
        created: data.created === true, resumed: data.resumed === true, outcome: data.outcome,
        hydration: {status: hydration.status === 'pending' ? 'complete' : hydration.status, destination: 'host_file'}}};
    })();
    fileHydrations.set(data.document, work);
    try { return await work; }
    catch (error) { if (epoch !== fileOpenEpoch) return null; throw error; }
    finally {
      fileHydrations.delete(data.document);
      if (epoch !== fileOpenEpoch) fileAttempts.delete(data.document);
    }
  }

  function adoptHostFile() {
    if (boundFile?.document === token) return;
    const previous = boundFile;
    boundFile = fileBindings.get(token) || null;
    fileBindings.delete(token);
    if (previous) {
      previous.store.dispose();
      void request('resources/unsubscribe', {uri: previous.store.file.resourceUri}).catch(() => {});
    }
    if (boundFile) {
      const current = boundFile;
      void request('resources/subscribe', {uri: current.store.file.resourceUri}).catch(() => {});
      void refreshHostFile(current).catch(() => {});
    }
  }

  async function saveHostFile() {
    const store = activeFile();
    if (!store) return true;
    const documentToken = token;
    if (!await host.prepareSave() || activeFile() !== store || token !== documentToken) return false;
    const local = await host.snapshot();
    if (activeFile() !== store || token !== documentToken || !host.isSavePrepared(local.text) || !acknowledged(local) || dirty || flight || composing) return false;
    try { await store.save(local.text); }
    catch (_) { setStatus(status); return false; }
    const current = await host.snapshot();
    return activeFile() === store && token === documentToken && same(local, current) && store.isSaved(current.text);
  }

  async function refreshHostFile(binding = boundFile) {
    if (!binding || binding !== boundFile || closed || closing) return;
    try {
      await binding.store.refresh();
      if (binding !== boundFile || closed) return;
      if (binding.store.incoming) {
        if (running) await running;
        if (binding === boundFile && !closed && !closing && !switching && !editing()) {
          await useHostFileVersion(binding.store, binding.store.incoming, true);
        }
        setStatus(status);
      }
    } catch (_) {
      if (binding === boundFile && !closed) host.notify('The ChatGPT file could not be refreshed. Your draft is still here.', 'info');
    }
  }

  async function useHostFileVersion(store, resource, onlyIfUnedited = false) {
    if (!resource || activeFile() !== store || resource !== store.incoming || switching || closed || closing) return false;
    cancelMaterial('document_changed');
    cancelExport('document_changed');
    if (!await flush()) return false;
    const local = await host.snapshot(), currentBase = base;
    if (activeFile() !== store || resource !== store.incoming || !same(local, currentBase) || dirty || composing) return false;
    if (onlyIfUnedited && (local.text !== store.resource.text || editing())) return false;
    clearTimeout(timer);
    switching = true;
    lock();
    try {
      const draft = {...local, text: resource.text};
      delete draft.journal;
      const adopted = await host.replaceDocument(draft, {expectedDocumentId: local.documentId,
        expectedRevision: local.revision, expectedText: local.text});
      if (adopted?.outcome !== 'applied') return false;
      store.accept(resource);
      dirty = true;
      await commit();
      return !dirty && !flight;
    } finally {
      switching = false;
      unlock();
      contextChanged();
      schedule();
      resumeOpen();
    }
  }

  function reviewHostFile() {
    const store = activeFile();
    if (!store || closed || closing || switching) return;
    fileDialog?.close();
    const resource = store.incoming, boxes = [];
    const act = (label, action, pop = 'affirm') => {
      const box = button(label, async event => {
        if (event?.isTrusted !== true || activeFile() !== store) return;
        for (const child of boxes) child.disabled = true;
        try { if (await action(event)) sheet.close(); }
        finally { for (const child of boxes) child.disabled = false; }
      });
      box.dataset.pop = pop;
      boxes.push(box);
      return box;
    };
    act(object(capabilities.downloadFile) ? 'Download draft' : 'Copy draft', downloadDraft);
    if (canUpload()) act('Save to ChatGPT Files', uploadCurrent);
    if (resource) {
      act('Keep my version', () => keepMyVersion(store, resource));
      act('Use file version', () => useHostFileVersion(store, resource), 'destructive');
    } else act('Retry save', saveHostFile);
    const keep = button('Keep editing', () => sheet.close());
    keep.dataset.pop = 'cancel';
    boxes.push(keep);
    const sheet = fileDialog = host.sheet({title: store.file.name, words: resource
      ? 'The file changed outside this editor. Keep my version replaces the file and keeps its version for Copy draft; Use file version replaces this draft.'
      : 'Your draft is safe in this editor. Save a new copy to ChatGPT Files or download it, or retry saving the original.',
      body: [boxes], onEscape: current => current.close(), onClose: () => { if (fileDialog === sheet) fileDialog = null; }});
  }

  async function keepMyVersion(store, resource) {
    if (!await flush() || activeFile() !== store || store.incoming !== resource) return false;
    if (typeof resource.text === 'string') {
      const name = store.file.name, record = {text: resource.text, filename: name, docKind: /\.(?:md|markdown)$/i.test(name) ? 'markdown' : /\.svg$/i.test(name) ? 'code' : 'text', delivered: false};
      strandedDrafts.push(record);
      record.delivered = !!(object(capabilities.downloadFile) && await exportFile(new Blob([resource.text], {type: 'text/plain;charset=utf-8'}), name));
    }
    if (!store.accept(resource)) return false;
    return saveHostFile();
  }

  function resumeOpen() {
    if (!deferredOpen || switching || openingSwitch || closed || closing) return;
    const next = deferredOpen;
    deferredOpen = null;
    void receive(next.result, next.sequence).catch(failed);
  }

  async function receive(result, sequence = ++receiveSequence) {
    let data = toolData(result);
    if (!object(data)) return;
    if (data.outcome === 'converter' && !result.isError) {
      if (!base && status === 'opening') setStatus('converter');
      void openConverter(data).catch(failed);
      return;
    }
    if (!pairedId && !base && validToken(data.document) && !result.isError) {
      result = await asKeptHere(result);
      data = toolData(result);
    }
    rememberEditorKey(result);
    const page = metadata(result).live?.joinUrl;
    if (!result.isError && typeof page === 'string' && /^https?:\/\/[^/]+\/rapier\.html#live=/.test(page)) {
      editorPage = page; editorWay = metadata(result).live.way || '';
      for (const made of modeButtons) if (made.isConnected) paintModeButton(made);
    }
    const opened = !result.isError && (data.created === true && (data.outcome === 'created' || data.outcome === 'pending') || data.resumed === true && (data.outcome === 'resumed' || data.outcome === 'pending')) && validToken(data.document);
    if (opened) {
      if (sequence > latestOpenSequence && pendingFileResult && toolData(pendingFileResult)?.document !== data.document) {
        pendingFileResult = null;
        fileOpenEpoch++;
      }
      latestOpenSequence = Math.max(latestOpenSequence, sequence);
    }
    if (switching || openingSwitch || closing) {
      if (opened && (!deferredOpen || sequence >= deferredOpen.sequence)) deferredOpen = {result, sequence};
      return;
    }
    if (opened && sequence < latestOpenSequence) return;
    if (fileHydrations.has(data.document)) return;
    const file = globalThis.RapierHostFiles?.fileInput(metadata(result).hostFile);
    if (file && !hydratedFiles.has(data.document) && !result.isError) {
      result = await hydrateHostFile(result, file);
      if (!result) return;
      data = toolData(result);
      if (sequence < latestOpenSequence || closed || closing) {
        fileBindings.get(data.document)?.store.dispose();
        fileBindings.delete(data.document);
        return;
      }
      if (switching || openingSwitch) { deferredOpen = {result, sequence}; return; }
    }
    if (metadata(result).home === true && !base) homeRequested = true;
    if (!token && validToken(data.document)) token = data.document;
    if (data.document && data.document !== token) {
      if (base && opened) {
        await switchDocument(data, result);
      }
      return;
    }
    if (base && data.documentId && data.documentId !== base.documentId) return;
    if (result.isError) {
      captureIncoming(result);
      schedule(0);
      return;
    }
    captureIncoming(result);
    schedule(0);
  }

  function captureIncoming(result) {
    const data = toolData(result);
    if (!object(data)) return;
    const meta = metadata(result);
    const value = meta.currentSnapshot || meta.snapshot;
    const nextVersion = viewVersion(meta.currentSnapshot ? data.currentVersion : data.version);
    if (nextVersion !== null && (nextVersion >= version || value?.line && value.line === otherLine) && snapshot(value) &&
        (!base || value.documentId === base.documentId) && (!incoming || nextVersion >= incomingVersion)) {
      incoming = value;
      incomingVersion = nextVersion;
      if (typeof value.line === 'string' && lineSeen && lineSeen.line !== value.line && !(keptLater?.over && keptLater.over === base)) keptLater = null;
      if (typeof value.line === 'string') lineSeen = {documentId: value.documentId, line: value.line, lines: value.lines};
      if (materialFlight) {
        if (!materialIntentMatches(materialFlight, value)) cancelMaterial('material_request_replaced', {forget: true});
        else if (materialFlight.local && !same(value, materialFlight.local)) cancelMaterial('document_changed');
      }
      if (exportWork && (!same(value, exportWork.local) ||
          value.revision !== exportWork.revision || value.exportIntent?.id !== exportWork.id || value.exportIntent.status !== 'pending' || value.agentAccess === false))
        cancelExport('document_changed');
      learnAccess(value);
    }
  }

  function learnAccess(value) {
    if (typeof value?.agentAccess === 'boolean') { agentAccess = value.agentAccess; withheld = !value.agentAccess; }
  }

  async function earlierHere(value) {
    const revision = value.journal?.[0]?.baseRevision ?? value.revision;
    if (handedBack || !Array.isArray(value.journal) || !revision) return value;
    for (const [, session] of (await liveSessions().catch(() => ({rows: []}))).rows) {
      const ledger = session?.documentId === value.documentId && !session.private && session.ui?.ledger, count = ledger ? revision - ledger.start.revision : 0;
      const records = count > 0 && ledger.records.length >= count ? ledger.records.slice(0, count) : [];
      if (!records.length || records.reduce((text, row) => text === null ? null : RapierLedger._rapierTransformSplices(text, row.splices), ledger.start.text) !== copyAt(value, revision).text) continue;
      handedBack = {documentId: value.documentId, revision, historyComplete: ledger.complete, journal: records.map(({transaction: act, splices, authored, metadata}) =>
        ({...act, splices, author: {...act.actor}, actor: act.actor.kind, principal: act.actor.id, ...(authored ? {authored} : {}), ...(metadata ? {metadata} : {})}))};
      return wholeHistory(value);
    }
    return value;
  }

  let firstAgentReport = null, heldIncoming = null;
  async function loadIncoming(force = false, expected = null, immediate = false, tries = 0) {
    const first = !base;
    if (await viewWords(incoming)) return;
    if (first && pairedId && !tries && incoming) {
      await moveLeft();
      const held = (await keptPairedCopy())?.taken;
      noteTaken(held);
      for (const id of held || []) onDevice.add(id);
    }
    if (first && !tries && incoming) { const came = incoming, whole = await earlierHere(came); if (incoming === came) incoming = whole; }
    const nextVersion = incomingVersion; let value = incoming;
    if (!value || (base && value.line !== otherLine && (value.revision < base.revision || nextVersion < version))) { incoming = null; return; }
    if (!force && base && (dirty || flight || composing || contextBusy() || (!immediate && editing()))) return;
    const epoch = editEpoch;
    const local = expected || await host.snapshot();
    if (!snapshot(local)) throw new Error('INVALID_EDITOR_STATE');
    const live = joinedLive();
    if (live && (live.pending || live.gen !== value.revision || local.text !== value.text)) return;
    const begins = ({journal, revision}) => journal?.[0]?.baseRevision ?? revision;
    if (base && !flight && value.documentId === base.documentId && incoming === value && begins(value) > begins(local)) {
      try { baseAtLine(value, localSuffix(local, base)); } catch (_) {}
      incoming = value = wholeHistory(value);
    }
    if (!live && !force && base && !acknowledged(local)) { dirty = true; return; }
    if (!live && value.revision > base?.revision) await endWaitingJoin();
    if (epoch !== editEpoch) return;
    if (base && local.documentId !== base.documentId) { failures = 5; setStatus('detached'); return; }
    if (!base && openedLocally !== null && local.text !== openedLocally && local.text.trim())
      strandedDrafts.push({text: local.text, filename: local.filename, docKind: local.docKind, delivered: false});
    openedLocally = null;
    const ahead = !base && !pairedId && liveBindings.has(token) ? await savedAhead(value).catch(() => 0) : 0;
    const beforeFirstPaint = !base && typeof viewPlace !== 'undefined' ? viewPlace.prepareRestore(value) : null;
    const other = !!base && value.line === otherLine && value.line !== base.line;
    if (other && !await wordsAside(value)) return;
    const place = {expectedDocumentId: local.documentId, expectedRevision: local.revision, expectedText: local.text, expectedMetadata: documentMetadata(local),
      ...(beforeFirstPaint ? {beforeFirstPaint} : {})};
    let result = await host.replaceDocument(value, place);
    if (other && ['snapshot_history_unavailable', 'snapshot_history_invalid'].includes(result?.reason)) result = await host.replaceDocument(value, {...place, anew: true});
    else if (base && /^snapshot_history_/.test(result?.reason)) {
      if (live) { heldIncoming = value; return; }
      if (!holdsAllWords(value.text, local.text)) {
        if (await laysAnew(value, nextVersion)) { if (incoming === value) incoming = null; return; }
        if (!await wordsAside(value)) return;
      }
      const door = doorOwnOf(value);
      result = await host.replaceDocument(door, {...place, over: true});
      if (result?.outcome === 'applied') { value = door; forgetOwn(); }
    }
    if (result?.outcome !== 'applied') {
      if (live && (result?.reason === 'draw_session_open' || result?.reason === 'drawing_busy')) { heldIncoming = value; return; }
      if (result?.sourceApplied === true && acknowledged(await host.snapshot(), value)) {
        base = value;
        version = nextVersion;
        keepPairedCopy();
      }
      dirty = !!base && !acknowledged(await host.snapshot());
      if (!base && incoming === value && result?.outcome === 'conflict' && tries < 3) return loadIncoming(force, null, immediate, tries + 1);
      if (['conflict', 'yielded'].includes(result?.outcome) || result?.reason === 'draw_session_open' || result?.reason === 'drawing_busy') return;
      failures = 5;
      setStatus('blocked');
      return;
    }
    base = value;
    version = nextVersion;
    keepPairedCopy();
    adoptHostFile();
    if (incoming === value) incoming = null;
    dirty = !acknowledged(await host.snapshot());
    if (!dirty) holdBaseLedger();
    if (!dirty && !(await host.acknowledge(base))?.ok) dirty = true;
    if (other) void offerAside();
    presentationBlocked = result.comparison?.ok === false;
    if (ahead) await liveBrings(ahead);
    unlock();
    const restoredPlace = typeof viewPlace !== 'undefined' ? viewPlace.finishRestore() : false;
    failures = 0;
    setStatus(presentationBlocked ? 'comparison_refused' : 'ready');
    if (first) { await bringTyped().catch(() => {}); void offerAside(); }
    if (liveBindings.has(token)) void joinLive().catch(failed);
    contextChanged();
    libraryAfterEdit();
    if (homeRequested) { homeRequested = false; if (!restoredPlace) showHome(); }
  }

  async function keptWinsOver(value) {
    if (base || !pairedId || restoring || restoredFor || !snapshot(value) || typeof value.line !== 'string') return false;
    restoring = true;
    const kept = await keptPairedCopy().finally(() => { restoring = false; });
    if (!kept || kept.line === value.line || kept.documentId === value.documentId && !(kept.revision > value.lineBase || value.unnamed === true && kept.filename !== value.filename)) return false;
    incoming = null; incomingVersion = 0;
    await restoreCopy(kept);
    return true;
  }

  async function handOver(value) {
    if (!base || !token || !editorKeyFor(token) || restoring || !snapshot(value) || handedOver === value.line) return false;
    if (value.documentId === base.documentId && (value.line === base.line || typeof base.line !== 'string' || !(base.revision > value.lineBase))) return false;
    handedOver = value.line; await restoreCopy(); return true;
  }

  function heardOtherLine(value) {
    if (!base || dirty || flight || joinedLive() || !snapshot(value) || typeof value.line !== 'string' || value.documentId !== base.documentId ||
        value.line === base.line || typeof base.line !== 'string' && value.revision >= base.revision) return;
    if (otherHeard?.line !== value.line) otherHeard = {line: value.line, at: Date.now()};
    if (Date.now() - otherHeard.at < LIVE_OFFLINE_MS + (liveBindings.has(token) ? LIVE_RETRY_MS : 0)) return;
    otherLine = value.line; incoming = null; incomingVersion = 0;
  }
  async function wordsAside(value) {
    const begun = Array.isArray(value.journal) && value.journal[0]?.baseRevision === value.lineBase ? copyAt(value, value.lineBase).text : value.text;
    if (!(base.revision > value.lineBase) || holdsAllWords(begun ?? value.text, base.text) || holdsAllWords(value.text, base.text)) return true;
    return setAside();
  }
  async function setAside(text = base.text) {
    const {documentId, filename, docKind} = base;
    if (pairedId) return keepAside({documentId, filename, docKind, text});
    strandedDrafts.push({text, filename, docKind, delivered: false});
    return true;
  }

  async function sync(force = false) {
    const args = {document: token}, heard = liveNotice, started = Date.now(), held = base;
    if (base && !force) { args.afterRevision = base.revision; args.afterVersion = version; }
    const saved = base ? librarySaved.get(base.documentId) : null;
    const own = joinedLive()?.custody && await globalThis.RapierLiveCustody?.sync(args);
    if (own && pairedId && agentAccess === null && object(own.structuredContent?.agent)) { agentsOut = null; withheld = false; }
    if (own && !heldBefore && pairedId && withheld && agentAccess === null && Date.now() - heldAskedAt >= 60000) {
      heldAskedAt = Date.now();
      const asked = disconnects, {out} = await fetch(globalThis.RAPIER_DOOR + '/admit', {method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: {'Content-Type': 'application/json'}, body: '{}', signal: AbortSignal.timeout(10000)}).then(response => response.json()).catch(() => ({}));
      if (out === false && asked === disconnects) { agentsOut = null; withheld = false; }
      heldBefore = typeof out === 'boolean';
    } else if (!own) { heldBefore = false; heldAskedAt = 0; }
    const result = own || await call('document.sync',
      saved && Number.isSafeInteger(saved.revision) ? {...args, saved: {file_id: saved.fileId, revision: saved.revision}} : args);
    if (!ensureResult(result)) return false;
    lastSyncAt = started;
    if (heard) syncedNotice = {...heard, at: started};
    if (liveNotice === heard) syncWanted = catchUpAt = Infinity;
    quietSyncs = result.structuredContent?.unchanged === true ? quietSyncs + 1 : 0;
    if (base) host.noteRemoteCall?.(result.structuredContent?.agent); else firstAgentReport = result.structuredContent?.agent;
    let value = metadata(result).snapshot;
    const nextVersion = viewVersion(result.structuredContent?.version);
    if (base && base === held && typeof value?.line === 'string' && value.line !== base.line && !flight && !joinedLive() && snapshot(value)) {
      const local = await host.snapshot();
      if (base === held && !flight && snapshot(local) && local.documentId === base.documentId) {
        try { baseAtLine(value, localSuffix(local, base)); } catch (_) {}
        value = metadata(result).snapshot;
      }
    }
    if (nextVersion === 0 && typeof value?.line === 'string' && value.line === base?.line) version = 0;
    if (await handOver(value)) return false;
    if (base && base === held && !dirty && !flight && !joinedLive() && snapshot(value) && typeof value.line === 'string' && value.line !== base.line && value.line !== laidOn &&
        !holdsAllWords(value.text, base.text)) { laidOn = value.line; if (await laysAnew(value, nextVersion)) return true; }
    if (base === held) heardOtherLine(value);
    if (snapshot(value) && nextVersion !== null && (!base || value.documentId === base.documentId)) {
      captureIncoming(result);
    }
    else if (result.structuredContent?.unchanged !== true) throw new Error('MISSING_SNAPSHOT');
    failures = 0;
    return true;
  }

  const copyAt = (value, revision) => {
    let at = {text: value.text, ...documentMetadata(value)};
    for (const row of value.journal.toReversed()) if (row.revision > revision && at.text !== null)
      at = {text: RapierLedger._rapierTransformSplices(at.text, row.splices, true), ...RapierLedger._rapierTransformMetadata(documentMetadata(at), row.metadata, true)};
    return at;
  };
  function baseAtLine(value, acts) {
    if (!snapshot(value) || value.documentId !== base.documentId || !Array.isArray(value.journal)) return false;
    const revision = value.journal[0]?.baseRevision ?? value.revision, count = revision - base.revision;
    if (count < 0 && base.journal?.length && base.journal[0].baseRevision < revision) {
      const begun = copyAt(value, revision), own = copyAt(base, revision);
      if (own.text === begun.text && own.filename === begun.filename && own.docKind === begun.docKind)
        handedBack = {documentId: base.documentId, revision, journal: base.journal.filter(row => row.revision <= revision), historyComplete: base.historyComplete};
      return false;
    }
    if (!(count >= 0) || count > acts.length) return false;
    const begun = copyAt(value, revision);
    const rows = acts.slice(0, count), own = replayLocalActs(base, rows);
    if (own.text !== begun.text || own.filename !== begun.filename || own.docKind !== begun.docKind) return false;
    const journal = [...(base.journal || []), ...rows.map((row, index) => ({...row, ...(unplaced.has(row.id) ? {authored: unplaced.get(row.id)} : {}), actor: row.author.kind, principal: row.author.id,
      transport: 'platform', baseRevision: base.revision + index, revision: base.revision + index + 1}))];
    handedBack = {documentId: base.documentId, revision, journal, historyComplete: base.historyComplete};
    base = {...base, ...own, revision, journal, line: value.line, lineBase: value.lineBase, lines: value.lines, stamp: undefined};
    return count > 0;
  }

  async function signsAnew(value, nextVersion) {
    const local = await host.snapshot(), {paperOf, unsign} = globalThis.RapierKernel;
    if (!wordsOwner || !snapshot(value) || nextVersion === null || !snapshot(local) || local.documentId !== base.documentId || value.documentId !== base.documentId ||
        unsign(base.text, local.text, local.text) === local.text || paperOf(value.text) === paperOf(base.text)) return false;
    const {documentId, filename, docKind, text} = local, key = wordsOwner + ':' + crypto.randomUUID();
    const row = {documentId, filename, docKind, text, acts: localSuffix(local, base).map(({id, splices}) => ({id, splices})), keptAt: Date.now(), refused: 0};
    if (await pairedCopies('readwrite', store => store.put(row, key)) === null) return false;
    const place = {expectedDocumentId: documentId, expectedRevision: local.revision, expectedText: text, expectedMetadata: documentMetadata(local)};
    let result = await host.replaceDocument(value, place);
    if (['snapshot_history_unavailable', 'snapshot_history_invalid'].includes(result?.reason)) result = await host.replaceDocument(value, {...place, anew: true});
    if (result?.outcome !== 'applied') { await pairedCopies('readwrite', store => store.delete(key)); return false; }
    flight = incoming = null; base = value; version = nextVersion; failures = 0;
    keepPairedCopy(); holdBaseLedger();
    dirty = !acknowledged(await host.snapshot()) || !(await host.acknowledge(base))?.ok;
    setStatus('ready');
    void (async () => {
      while (!closed && !await placeTyped(row)) await new Promise(resolve => setTimeout(resolve, 500));
      if (!closed) await pairedCopies('readwrite', store => store.delete(key));
    })().catch(() => {});
    return true;
  }

  async function laysAnew(value, nextVersion) {
    const local = await host.snapshot(), back = (text, row) => text === null ? null : RapierLedger._rapierTransformSplices(text, row.splices, true);
    if (!snapshot(value) || !Array.isArray(value.journal) || nextVersion === null || !snapshot(local) || local.documentId !== base.documentId || value.documentId !== base.documentId) return false;
    const door = doorOwnOf(value), acts = canonicalActs(local), {parallelSplices, mergeSource, liveOrder} = RapierLiveMerge;
    if (door.revision === base.revision && door.text === base.text || JSON.stringify(documentMetadata(door)) !== JSON.stringify(documentMetadata(base))) return false;
    const known = new Set([RapierLedger.textRoot(door.text)]);
    for (let index = door.journal.length - 1, text = door.text; index >= 0 && (text = back(text, door.journal[index])) !== null; index--) known.add(RapierLedger.textRoot(text));
    let first = acts.length, met = local.text;
    while (first && met !== null && !known.has(RapierLedger.textRoot(met))) met = back(met, acts[--first]);
    const common = met !== null && known.has(RapierLedger.textRoot(met)), own = base.journal || [], mine = base.lines?.path || [], theirs = value.lines?.path || [];
    const last = mine.findLastIndex(line => theirs.includes(line)), left = [mine[last + 1], theirs[theirs.indexOf(mine[last]) + 1]];
    const split = last < 0 ? null : Math.min(base.revision, ...left.filter(Boolean).map(line => Number(line.split('@')[1])));
    const never = split === null || split < (own[0]?.baseRevision ?? base.revision) ? null : own.find(row => row.baseRevision >= split);
    if (never === null && !holdsAllWords(door.text, base.text) && !await setAside()) return false;
    const at = never ? acts.findIndex(row => row.id === actId(never)) : acts.length - localSuffix(local, base).length;
    if (at < 0) return false;
    first = common ? Math.max(first, at) : at;
    met = acts.slice(first).reduceRight(back, local.text);
    if (met === null) return false;
    const rows = acts.slice(first), texts = [met]; for (const row of rows) texts.push(RapierLedger._rapierTransformSplices(texts.at(-1), row.splices));
    if (rows.some(row => row.metadata) || texts.at(-1) !== local.text) return false;
    const sent = alreadyIn(door.text, met, rows, texts);
    const there = new Set([...door.journal.map(row => actId(row).slice(-10)), ...(value.lines?.acts || [])]), journal = door.journal.slice(), from = at => texts[at] === text ? [] : [{client: 'door', splices: parallelSplices(texts[at], [{pos: 0, removed: texts[at], inserted: text}])}];
    let text = door.text, revision = door.revision, remote = from(sent);
    for (let index = sent; index < rows.length; index++) {
      const {authored, reverts, reapplies, sourceTransactionId, sourceTransactionIds, ...row} = rows[index];
      if (there.has(actId(row).slice(-10))) { remote = from(index + 1); continue; }
      const merged = mergeSource(texts[index], row.splices, 'act:' + row.id, remote), splices = liveOrder(text, merged.splices);
      ({text, remote} = merged);
      if (splices.length) journal.push({...row, ...(reverts || reapplies || sourceTransactionId || sourceTransactionIds ? {operation: 'document.edit'} : {}), actor: row.author.kind,
        principal: row.author.id, transport: 'platform', baseRevision: revision, revision: ++revision, splices});
    }
    const {paperOf, unsign} = globalThis.RapierKernel;
    if (unsign(met, local.text, local.text) !== local.text && paperOf(text) !== paperOf(local.text)) return false;
    if (globalThis.RapierKernel.underSignature(local.text, door.text, text)) { if (!await setAside(local.text)) return false; ({text, revision} = door); journal.length = door.journal.length; }
    const applied = await host.replaceDocument({...door, text, revision, journal}, {expectedDocumentId: local.documentId, expectedRevision: local.revision,
      expectedText: local.text, expectedMetadata: documentMetadata(local), over: true});
    if (applied?.outcome === 'yielded' || applied?.reason === 'document_changed') { flight = null; dirty = true; return true; }
    if (applied?.outcome !== 'applied') return false;
    forgetOwn(); base = door; version = nextVersion; flight = incoming = null; failures = 0; dirty = !acknowledged(await host.snapshot());
    keepPairedCopy(); setStatus('ready');
    return true;
  }

  async function commit() {
    if (joinedLive()) {
      if (!await window.Rapier.live.flush()) return;
      dirty = false;
      await sync(true); await loadIncoming(false, null, true);
      return;
    }
    await endWaitingJoin();
    if (!flight) {
      const local = await host.snapshot();
      if (!snapshot(local) || local.documentId !== base.documentId) { failures = 5; setStatus('detached'); return; }
      const suffix = localSuffix(local, base);
      replayLocalActs(base, suffix, local);
      if (!suffix.length) { dirty = false; return; }
      const acts = nameless(suffix.slice(0, 1024)), submitted = replayLocalActs(base, acts);
      flight = {args: {document: token, expectedRevision: base.revision, ...submitted, acts, commitId: crypto.randomUUID()},
        submitted, journal: [...(base.journal || []), ...acts]};
    }
    const sent = flight.args;
    const result = await call('document.commit', sent);
    if (result?.structuredContent?.code === 'DRAFT_BASE_UNAVAILABLE' && sent.acts.some(row => Object.hasOwn(row, 'authored'))) {
      for (const row of sent.acts) if (Object.hasOwn(row, 'authored')) unplaced.set(row.id, row.authored);
      flight.args = {...sent, commitId: crypto.randomUUID(), acts: sent.acts.map(({authored, ...row}) => row)};
      return commit();
    }
    if (result?.structuredContent?.code === 'DRAFT_BASE_UNAVAILABLE' && baseAtLine(metadata(result).snapshot, sent.acts)) { flight = null; return commit(); }
    if (result?.isError && ['DRAFT_BASE_UNAVAILABLE', 'INVALID_CANONICAL_ACTS', 'CANONICAL_ACT_REBASE_CONFLICT'].includes(result.structuredContent?.code) &&
        (await signsAnew(metadata(result).snapshot, viewVersion(result.structuredContent?.version)) || await handOver(metadata(result).snapshot))) return;
    if (['DRAFT_BASE_UNAVAILABLE', 'INVALID_CANONICAL_ACTS', 'CANONICAL_ACT_REBASE_CONFLICT'].includes(result?.structuredContent?.code) && await laysAnew(metadata(result).snapshot, viewVersion(result.structuredContent?.version))) return;
    if (!ensureResult(result)) return;
    const taken = metadata(result).snapshot;
    const bare = new Set((taken?.journal || []).filter(row => !Object.hasOwn(row, 'authored')).map(actId));
    for (const row of sent.acts) if (Object.hasOwn(row, 'authored') && bare.has(row.id)) unplaced.set(row.id, row.authored);
    if (snapshot(taken) && base.journal?.length && (taken.journal?.[0]?.baseRevision ?? 0) > base.journal[0].baseRevision) baseAtLine(taken, sent.acts);
    const meta = metadata(result); let value = meta.snapshot;
    const nextVersion = viewVersion(result.structuredContent?.version);
    if (!snapshot(value) || nextVersion === null || value.documentId !== base.documentId || value.revision < sent.expectedRevision) throw new Error('MISSING_SNAPSHOT');
    flight.answer = value;
    const local = await host.snapshot();
    if (!snapshot(local) || local.documentId !== base.documentId) { failures = 5; setStatus('detached'); return; }
    const {mergeSource, liveOrder, replay} = RapierLiveMerge;
    const remote = value.draftEdits, client = value.draftClient;
    if (!Array.isArray(remote) || remote.some(row => typeof row.client !== 'string' || !Array.isArray(row.splices)) ||
        typeof client !== 'string' || !client || !Array.isArray(value.journal) ||
        replay(sent.text, remote) !== value.text) throw new Error('MISSING_COMMIT_EDITS');
    const later = localSuffix(local, flight);
    replayLocalActs(flight.submitted, later, local);
    let beforeText = sent.text, text = value.text, nextRemote = remote, nextMetadata = documentMetadata(value), revision = value.revision;
    const journal = value.journal.slice(), canonical = row => ({transaction: row, splices: row.splices,
      ...(Object.hasOwn(row, 'authored') ? {authored: row.authored} : {})});
    let initialSource = value.text;
    for (let index = journal.length - 1; index >= 0; index--) initialSource = RapierLedger._rapierTransformSplices(initialSource, journal[index].splices, true);
    try {
      for (const row of later) {
        const submittedIds = local.journal.slice(0, local.journal.findIndex(entry => actId(entry) === row.id)).map(actId),
          transported = journal.some(entry => !submittedIds.includes(actId(entry)));
        let authored = null, merged;
        try {
          const placement = row.authored ?? RapierLedger.authoredPlacement(beforeText, row.splices,
            RapierLedger.authoredBasis(local.journal.slice(0, submittedIds.length).map(entry => ({...entry, transaction: {id: actId(entry)}}))));
          const proved = RapierLedger.transposeAuthored(initialSource, journal.map(canonical), {...canonical(row), authored: placement}, submittedIds);
          if (proved.submittedBefore !== beforeText || proved.submitted !== RapierLedger._rapierTransformSplices(beforeText, row.splices))
            throw new Error('CANONICAL_ACT_REBASE_CONFLICT');
          merged = {...proved, remote: proved.against.flatMap(record => record.splices.map(splice => ({client: 'act:' + record.transaction.id,
            splices: [{at: splice.pos, remove: splice.removed.length, insert: splice.inserted}]})))};
          authored = placement;
        } catch (error) {
          const after = RapierLedger._rapierTransformSplices(beforeText, row.splices);
          if (error?.message === 'CANONICAL_ACT_REBASE_CONFLICT' || globalThis.RapierKernel.unsign(beforeText, after, after) !== after) throw error;
          merged = mergeSource(beforeText, row.splices, 'act:' + row.id, nextRemote);
          merged.splices = liveOrder(text, merged.splices);
        }
        nextMetadata = RapierLedger._rapierTransformMetadata(nextMetadata, row.metadata);
        if (!nextMetadata) throw new Error('DOCUMENT_METADATA_CHANGED');
        beforeText = RapierLedger._rapierTransformSplices(beforeText, row.splices);
        text = merged.text; nextRemote = merged.remote;
        const turnBaseRevision = row.turnId ? journal.find(entry => entry.turnId === row.turnId &&
          entry.author?.kind === row.author.kind && entry.author?.id === row.author.id)?.turnBaseRevision ?? revision : null;
        journal.push({...row, actor: row.author.kind, principal: row.author.id, transport: 'platform',
          baseRevision: revision, revision: ++revision, splices: merged.splices, ...(authored && (row.authored || transported) ? {authored} : {}),
          ...(row.turnId ? {turnBaseRevision} : {})});
      }
    } catch (error) {
      if (error?.message?.toUpperCase() === 'CANONICAL_ACT_REBASE_CONFLICT' && await signsAnew(value, nextVersion)) return;
      throw error;
    }
    const sentIds = new Set(sent.acts?.map(row => row.id)), since = value.journal.filter(row => row.revision > sent.expectedRevision);
    const off = !!globalThis.RapierKernel.underSignature(local.text, value.text, text);
    if (off) {
      if (!await setAside(local.text)) { dirty = true; return; }
      ({text, revision} = value); journal.length = value.journal.length; nextMetadata = documentMetadata(value);
    }
    const stands = later.length && !off ? globalThis.RapierKernel.signedStands({read: sent.text, signed: beforeText, text,
      start: since.reduceRight((source, row) => RapierLedger._rapierTransformSplices(source, row.splices, true), value.text),
      rows: journal.filter(row => row.revision > sent.expectedRevision), others: since.filter(row => !sentIds.has(actId(row))), still: globalThis.RapierKernel.signsStill(later)}) : null;
    if (stands) {
      journal.push({id: 'change_' + crypto.randomUUID().replaceAll('-', ''), author: {kind: 'human', id: 'local'}, actor: 'human', principal: 'local', transport: 'platform', baseRevision: revision, revision: ++revision,
        createdAt: Date.now(), ...globalThis.RapierKernel.standsRow(stands)});
      text = stands.text;
    }
    const adopted = {...value, text, ...nextMetadata, revision, journal};
    const sameHistory = sameActs(local, adopted);
    if (!same(local, adopted) || !sameHistory) {
      const place = {expectedDocumentId: local.documentId, expectedRevision: local.revision, expectedText: local.text, expectedMetadata: documentMetadata(local)};
      let applied = await host.replaceDocument(adopted, off ? {...place, over: true} : place);
      if (/^snapshot_history_/.test(applied?.reason)) {
        const later = journal.slice(value.journal.length).map(({authored, ...row}) => row);
        value = doorOwnOf(value);
        applied = await host.replaceDocument({...adopted, historyComplete: value.historyComplete, journal: [...value.journal, ...later]}, {...place, over: true});
        if (applied?.outcome === 'applied') forgetOwn();
      }
      if (applied?.outcome !== 'applied') {
        dirty = true;
        if (!['conflict', 'yielded'].includes(applied?.outcome) && applied?.reason !== 'draw_session_open' && applied?.reason !== 'drawing_busy') { failures = 5; setStatus('blocked'); }
        return;
      }
    }
    base = value;
    version = nextVersion;
    keepPairedCopy();
    flight = null;
    if (incoming && incomingVersion <= version) incoming = null;
    if (!incoming) { incoming = value; incomingVersion = version; }
    if (snapshot(meta.currentSnapshot) && meta.currentSnapshot.documentId === base.documentId &&
        viewVersion(result.structuredContent?.currentVersion) > version) {
      incoming = meta.currentSnapshot;
      incomingVersion = result.structuredContent.currentVersion;
    }
    dirty = !acknowledged(await host.snapshot());
    if (!dirty) holdBaseLedger();
    if (!dirty && !(await host.acknowledge(base))?.ok) dirty = true;
    failures = 0;
    setStatus('ready');
    contextChanged();
  }

  function cycle(force = false) {
    saveBy = 0;
    if (running) return running;
    if (closed || switching || !initialized || !token || !host || (!force && (!visible() || failures >= 5))) return Promise.resolve(false);
    if (!editorKeyFor(token)) return Promise.resolve(false);
    if (Date.now() < quietUntil) return Promise.resolve(false);
    running = (async () => {
      if (viewFlight?.status === 'expired') await acknowledgeView();
      await acknowledgeEditor();
      heldIncoming = null;
      if (!base) {
        if (!incoming && !await sync()) return false;
        if (await keptWinsOver(incoming)) return true;
        await loadIncoming(false, null, force);
        if (base && firstAgentReport) { host.noteRemoteCall?.(firstAgentReport); firstAgentReport = null; }
      } else if (liveBindings.has(token)) {
        const before = window.Rapier?.live?.status?.();
        liveStood();
        if (before?.state === 'stopped' && !before.joining) { liveSince = 0; freshLive = base.documentId; restLive(); await window.Rapier.live.leave?.(); }
        const joined = await joinLive().catch(() => { restLive(); return false; });
        let live = joined ? joinedLive() : null;
        if (live && liveLine?.documentId === base.documentId) Object.assign(liveLine, {line: base.line, revision: base.revision});
        if (['live', 'syncing'].includes(live?.state)) { liveOpened = true; liveSince ||= Date.now(); } else if (!live) liveSince = 0;
        if (live && live.state !== 'live' && live.state !== 'syncing') {
          liveDownSince ||= Date.now();
          if (Date.now() - liveDownSince >= downFor(live)) {
            await window.Rapier.live.leave?.();
            liveDownSince = 0; restTry(); live = null;
          }
        } else liveDownSince = 0;
        if (live && pairedId && live.state !== 'live' && live.state !== 'syncing' && Date.now() - liveDownSince >= SOCKETLESS_SYNC_MS && !live.custody && !(live.pending > 0) && !editing()) {
          if (await sync() && incoming && incoming !== heldIncoming && incoming.revision > base.revision) {
            await window.Rapier.live.leave?.();
            liveDownSince = 0; restTry(); live = null;
          }
        }
        if (live && (live.state === 'live' || live.state === 'syncing') && status === 'reconnecting') setStatus('ready');
        if (live?.state === 'live' && staleStuck) { staleStuck = false; staleContexts = 0; contextChanged(); }
        if (live) {
          dirty = live.pending > 0 || blockDirty();
          if (force && dirty) { if (!await window.Rapier.live.flush()) return false; dirty = blockDirty() || (joinedLive()?.pending > 0); }
          const now = Date.now();
          if (live.custody || force || !documentForgotten && (now >= syncWanted || now >= catchUpAt && !editing() || now - lastSyncAt >= LIVE_HTTP_MS)) {
            if (!await sync(force)) return false;
            await loadIncoming(false, null, force);
            for (let waited = 0; force && incoming && incoming !== heldIncoming && (joinedLive()?.gen ?? Infinity) < incoming.revision &&
              waited < 3000; waited += 100) {
              await new Promise(resolve => setTimeout(resolve, 100));
              await loadIncoming(false, null, force);
            }
          } else if (incoming) await loadIncoming(false, null, force);
          ensureLiveCheck();
        } else {
          const stalled = window.Rapier?.live?.status?.();
          if ((stalled?.state === 'stopped' || stalled?.error) && !stalled?.joining && stalled?.state !== 'connecting') {
            freshLive = base.documentId; restLive();
            window.Rapier.live.leave?.();
          }
          const local = await host.snapshot();
          if (local.documentId !== base.documentId) { failures = 5; setStatus('detached'); return false; }
          dirty = !acknowledged(local) || blockDirty();
          if (!flight && !dirty && !editing() && /^live_recovery_/.test(before?.error || stalled?.error)) {
            const door = doorOwnOf(base), taken = await host.replaceDocument(door, {expectedDocumentId: local.documentId, expectedRevision: local.revision,
              expectedText: local.text, expectedMetadata: documentMetadata(local), over: true});
            if (taken?.outcome === 'applied') {
              base = door; forgetOwn();
              if (liveTaken !== base.revision) { liveTaken = base.revision; liveRetryAt = 0; }
            }
          } else if (flight || dirty) {
            if (composing) return false;
            if (Date.now() < coalesceUntil) { schedule(coalesceUntil - Date.now()); return false; }
            await commit();
            if (!dirty && incoming) await loadIncoming(false, null, force);
            if (!flight && status === 'ready') await joinLive(true).catch(restLive);
          } else if (!editing() || force) {
            if (!await sync()) return false;
            await loadIncoming(false, null, force);
          }
        }
      } else {
        const local = await host.snapshot();
        if (local.documentId !== base.documentId) { failures = 5; setStatus('detached'); return false; }
        dirty = !acknowledged(local) || blockDirty();
        if (flight || dirty) {
          if (composing) return false;
          if (Date.now() < coalesceUntil) { schedule(coalesceUntil - Date.now()); return false; }
          await commit();
          if (!dirty && incoming) await loadIncoming(false, null, force);
        } else if (!editing() || force) {
          if (!await sync()) return false;
          await loadIncoming(false, null, force);
        }
      }
      const joinedNow = joinedLive();
      if (!failures && !staleStuck && !waitingWords() && (status === 'offline' || status === 'reconnecting') && (!joinedNow || joinedNow.state === 'live' || joinedNow.state === 'syncing')) setStatus('ready');
      await presentCollaboration();
      announceAsk();
      if (base && !dirty && !flight) await saveHostFile();
      return !!base && !dirty && !flight && (!incoming || incoming === heldIncoming);
    })().catch(error => { failed(error); return false; }).finally(() => {
      running = null;
      publishModelContext();
      if (resting()) { if (!listening) void listen(); return; }
      const live = !!joinedLive(), now = Date.now();
      const delay = failures ? Math.min(30000, 1500 * 2 ** (failures - 1)) : editorContextBusy() ? 0 : dirty ? Math.max(500, coalesceUntil - now) :
        live && now >= catchUpAt ? 5000 : quietDelay(live, now);
      const socketDown = pairedId && live && ((l => l && l.state !== 'live' && l.state !== 'syncing')(joinedLive()));
      schedule(failures ? delay : Math.min(delay, liveFallbackDelay(now), socketDown ? socketlessDelay() : Infinity));
    });
    return running;
  }

  async function flush() {
    clearTimeout(timer);
    if (running) await running;
    return cycle(true);
  }

  async function flushed(wait = 5000, signal = null) {
    const documentToken = token;
    for (const end = Date.now() + wait; ;) {
      const sent = await flush(), filed = token === documentToken && await saveHostFile(), local = await host.snapshot();
      const held = sent && token === documentToken && !dirty && !flight && acknowledged(local);
      if (held && (filed || filePreserved(local)) || Date.now() >= end || token !== documentToken || signal?.aborted) return held && filed;
      await new Promise(done => setTimeout(done, 400));
    }
  }

  async function retry() {
    if (pairedId && status === 'unpaired') { location.reload(); return; }
    if (pairedId && staleStuck && !dirty && !flight && !composing && !(joinedLive()?.pending > 0)) { location.reload(); return; }
    staleStuck = false; staleContexts = 0;
    failures = 0;
    contextFailures = 0;
    if (!initialized) await connect();
    if (pendingFileResult && !fileHydrations.size) await receive(pendingFileResult);
    contextChanged();
    await flush();
  }

  async function invokeOperation(name, args = {}, human = false) {
    const tool = globalThis.RapierAgentCatalog?.TOOLS?.find(entry => entry.name === name) || (human ? globalThis.RapierAgentCatalog?.getHumanOperation(name) : null);
    if (!tool) throw new Error('UNKNOWN_TOOL');
    globalThis.RapierAgentCatalog.validateInput(tool.inputSchema, args);
    const target = {document: token, documentId: base?.documentId};
    const current = () => !!base && token === target.document && base.documentId === target.documentId && !closed && !closing && !switching;
    if (!current()) return {isError: true, structuredContent: {outcome: 'refused', reason: 'document_changed'}};
    if (!await flush()) return {isError: true, structuredContent: {outcome: 'refused', reason: 'unsent_draft'}};
    if (!current()) return {isError: true, structuredContent: {outcome: 'refused', reason: 'document_changed'}};
    const local = await host.snapshot();
    if (!current() || !acknowledged(local) || dirty || flight || composing) {
      return {isError: true, structuredContent: {outcome: 'refused', reason: 'document_changed'}};
    }
    clearTimeout(timer);
    running = (async () => {
      const result = await call(name, {...args, document: target.document, operation_id: crypto.randomUUID()}, undefined, human);
      if (!result.isError) {
        await receive(result);
        if (incoming) await loadIncoming();
      }
      return result;
    })().finally(() => { running = null; schedule(); });
    return running;
  }

  function invoke(name, args = {}) { return invokeOperation(name, args); }

  async function invokeComment(name, args, event) {
    if (!(event instanceof Event) || event.isTrusted !== true || !['comments.write', 'comments.read', 'document.read'].includes(name)) {
      return {isError: true, structuredContent: {outcome: 'refused', reason: 'human_authority_required'}};
    }
    return invokeOperation(name, args, true);
  }

  async function putInPlace(value, outgoing) {
    let replaced = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      replaced = await host.replaceDocument(value, {firstLineByOpener: true,
        expectedDocumentId: outgoing.documentId, expectedRevision: outgoing.revision, expectedText: outgoing.text, expectedMetadata: documentMetadata(outgoing)
      });
      if (replaced?.outcome === 'applied' || !['yielded', 'conflict'].includes(replaced?.outcome)) break;
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    return replaced;
  }

  async function openHere(args) {
    const result = await call('open', args);
    if (!result?.isError || !/signature_person_only/.test(result.content?.[0]?.text)) return result;
    const empty = await call('open', {...args, text: ''}), document = toolData(empty)?.document;
    if (empty.isError || !validToken(document) || !snapshot(metadata(empty).snapshot)) return empty;
    const written = await call('document.commit', {document, expectedRevision: metadata(empty).snapshot.revision, text: args.text, commitId: crypto.randomUUID()});
    return written.isError ? written : {...written, structuredContent: {...toolData(written), document}};
  }

  async function openDocument({docKind, ...args} = {}, {admission = () => true} = {}) {
    const catalog = globalThis.RapierAgentCatalog;
    catalog.validateInput(catalog.getTool('open').inputSchema, args);
    if (pairedId) { host.notify('This page edits one document. Ask your assistant to open another.', 'info'); return false; }
    if (Object.hasOwn(args, 'document') || Object.hasOwn(args, 'file') || switching || closing || closed || fileHydrations.size) return false;
    cancelEditorRequests('document_changed', {waitingOnly: true});
    cancelMaterial('document_changed');
    cancelExport('document_changed');
    if (base) await flushed(); else if (token) return false;
    const local = await host.snapshot();
    if (switching || !admission() || (base && !acknowledged(local)) || !filePreserved(local) || dirty || flight) return false;
    clearTimeout(timer);
    keepTyped();
    switching = true;
    lock();
    setStatus('opening');
    running = (async () => {
      await publishHumanContext(true);
      const shown = await viewCopyKey(), result = await openHere(args);
      const nextToken = toolData(result)?.document;
      const synced = !result.isError && !snapshot(metadata(result).snapshot) && validToken(nextToken) ? await call('document.sync', {document: nextToken}) : null;
      const value = metadata(synced && !synced.isError ? synced : result).snapshot;
      const nextVersion = viewVersion((synced && !synced.isError ? synced.structuredContent : toolData(result))?.version);
      if (result.isError || !snapshot(value) || nextVersion === null || !validToken(nextToken)) throw new Error('OPEN_FAILED');
      const replaced = await putInPlace(value, local);
      if (replaced?.outcome !== 'applied') throw new Error('OPEN_REFUSED');
      cancelEditorRequests('document_changed', {forget: true});
      cancelMaterial('document_changed', {forget: true});
      cancelExport('document_changed');
      token = nextToken;
      base = value;
      version = nextVersion;
      keepPairedCopy();
      ownWords(value);
      movedFrom = shown && 'opened:' + shown; movedOpened = {value, version};
      await keepMoved();
      if (typeof viewPlace !== 'undefined') viewPlace.reset();
      adoptHostFile();
      incoming = null;
      contextAck = null;
      viewFlight = null;
      visualFlight = null;
      exportFlight = null;
      viewed.clear();
      presentationBlocked = replaced.comparison?.ok === false;
      dirty = !acknowledged(await host.snapshot());
      if (!dirty) holdBaseLedger();
      if (!dirty && !(await host.acknowledge(base))?.ok) dirty = true;
      failures = 0;
      setStatus(presentationBlocked ? 'comparison_refused' : 'ready');
      homeDialog?.close();
      return !dirty;
    })().catch(error => { failed(error); return false; }).finally(() => {
      switching = false;
      running = null;
      unlock();
      host.firstLine();
      publishModelContext();
      contextChanged();
      schedule();
      resumeOpen();
    });
    return running;
  }

  async function switchDocument(data, result) {
    if (openingSwitch || switching || closed) return false;
    const nextToken = data.document;
    const synced = !result.isError && !snapshot(metadata(result).snapshot) && validToken(nextToken) && base ? await call('document.sync', {document: nextToken}) : null;
    const value = metadata(synced && !synced.isError ? synced : result).snapshot;
    const nextVersion = viewVersion((synced && !synced.isError ? synced.structuredContent : toolData(result))?.version);
    if (!snapshot(value) || nextVersion === null || !validToken(nextToken) || !base || value.documentId === base.documentId) return false;
    openingSwitch = true;
    cancelMaterial('document_changed');
    cancelExport('document_changed');
    try {
      let notice = '';
      cancelEditorRequests('document_changed', {waitingOnly: true});
      const before = await host.snapshot();
      if (dirty || flight || !acknowledged(before)) {
        dirty = true;
        await flushed();
      }
      const fileSaved = await saveHostFile();
      const settled = await host.snapshot();
      const outgoing = settled;
      if (dirty || flight || !acknowledged(settled) || (!fileSaved && !filePreserved(settled))) {
        const record = {text: settled.text, filename: settled.filename, docKind: settled.docKind, delivered: false};
        strandedDrafts.push(record);
        const sent = object(capabilities.downloadFile) && await exportFile(new Blob([settled.text], {type: 'text/plain;charset=utf-8'}), settled.filename);
        record.delivered = !!sent;
        while (strandedDrafts.length > STRANDED_DRAFT_LIMIT) {
          const dropIndex = strandedDrafts.findIndex(entry => entry.delivered);
          if (dropIndex === -1) break;
          strandedDrafts.splice(dropIndex, 1);
        }
        notice = sent ? `Switched to a new document. Your unsent changes to “${settled.filename}” were downloaded first.`
          : `Switched to a new document. Your unsent changes to “${settled.filename}” are kept -- use Copy draft to recover them.`;
      } else {
        notice = base.filename ? `Switched to a new document. “${base.filename}” was saved.` : 'Switched to a new document.';
      }
      clearTimeout(timer);
      switching = true;
      lock();
      setStatus('opening');
      const replaced = await putInPlace(value, outgoing);
      if (replaced?.outcome !== 'applied') throw new Error('OPEN_REFUSED');
      cancelEditorRequests('document_changed', {forget: true});
      cancelMaterial('document_changed', {forget: true});
      cancelExport('document_changed');
      token = nextToken;
      base = value;
      version = nextVersion;
      keepPairedCopy();
      if (typeof viewPlace !== 'undefined') viewPlace.reset();
      adoptHostFile();
      incoming = null;
      contextAck = null;
      viewFlight = null;
      visualFlight = null;
      exportFlight = null;
      viewed.clear();
      presentationBlocked = replaced.comparison?.ok === false;
      dirty = !acknowledged(await host.snapshot());
      if (!dirty) holdBaseLedger();
      if (!dirty && !(await host.acknowledge(base))?.ok) dirty = true;
      failures = 0;
      setStatus(presentationBlocked ? 'comparison_refused' : 'ready');
      homeDialog?.close();
      host.notify(notice, 'info');
      return true;
    } catch (error) {
      failed(error);
      return false;
    } finally {
      openingSwitch = false;
      switching = false;
      unlock();
      host.firstLine();
      publishModelContext();
      contextChanged();
      schedule();
      resumeOpen();
    }
  }

  async function saveCurrent(options = {}) {
    const documentToken = token;
    let saved = false, outcome = 'pending';
    if (options.signal?.aborted) outcome = 'cancelled';
    else if (base && (!await host.prepareSave() || token !== documentToken)) outcome = 'pending';
    else if (base && options.forceSaveAs === true) {
      const binding = boundFile;
      const local = await host.snapshot();
      if (token === documentToken && boundFile === binding && host.isSavePrepared(local.text)) {
        const mimeType = local.docKind === 'markdown' ? 'text/markdown;charset=utf-8'
          : /\.svg$/i.test(local.filename) ? 'image/svg+xml;charset=utf-8' : 'text/plain;charset=utf-8';
        const accepted = await exportFile(new Blob([local.text], {type: mimeType}), local.filename);
        if (accepted) rememberFileCopy(binding, local);
        outcome = accepted ? 'dispatched' : 'cancelled';
      }
    } else if (base) {
      saved = await flushed(options.quiet === true ? 0 : 5000, options.signal);
      outcome = saved ? 'confirmed' : 'pending';
      if (saved && options.quiet !== true && !activeFile()) {
        await saveToLibrary(true);
        const local = await host.snapshot(), file = librarySaved.get(local.documentId);
        if (file?.text !== local.text && await keptHere(local)) host.notify('Your changes are kept on this device.', 'success');
      }
    }
    const local = host && base ? await host.snapshot() : null;
    const receipt = Object.freeze({status: outcome, saved, confirmed: saved, verified: saved,
      filename: local?.filename || '', documentAuthority: local?.documentId || '',
      generation: local?.generation ?? 0, documentRevision: local?.revision ?? 0});
    return options.returnReceipt === true ? receipt : saved;
  }

  async function closeComparison(event) {
    if (event?.isTrusted !== true || !base?.compare || switching || dirty || flight) return false;
    const target = {document: token, documentId: base.documentId, compareId: base.compare.id};
    if (!await flush() || target.document !== token || target.documentId !== base.documentId || target.compareId !== base.compare?.id) return false;
    const result = await call('comparison.present', {document: token, action: 'close', compare_id: target.compareId, operation_id: crypto.randomUUID()}, undefined, true);
    if (target.document !== token || !ensureResult(result)) return false;
    captureIncoming(result);
    await loadIncoming(false, null, true);
    contextChanged();
    return result.structuredContent?.closed === true;
  }

  function saveInTab(blob, filename) {
    if (closed || !(blob instanceof Blob)) return false;
    const link = document.createElement('a'), url = URL.createObjectURL(blob);
    link.hidden = true; link.href = url; link.download = typeof filename === 'string' && filename ? filename : 'document.txt';
    document.body.append(link); link.click();
    setTimeout(() => { link.remove(); URL.revokeObjectURL(url); }, 60000);
    return true;
  }

  async function exportFile(blob, filename) {
    if (typeof pairedId !== 'undefined' && pairedId) return saveInTab(blob, filename);
    if (!object(capabilities.downloadFile) || typeof globalThis.window?.openai?.uploadFile === 'function') {
      if ((typeof closed !== 'undefined' && closed) || !(blob instanceof Blob) || typeof globalThis.window?.openai?.uploadFile !== 'function') return false;
      const fileName = typeof filename === 'string' && filename ? filename : 'document.txt';
      const mimeType = blob.type || (/\.(?:md|markdown)$/i.test(fileName) ? 'text/markdown'
        : /\.svg$/i.test(fileName) ? 'image/svg+xml'
        : /\.html?$/i.test(fileName) ? 'text/html'
        : /\.pdf$/i.test(fileName) ? 'application/pdf'
        : /\.docx$/i.test(fileName) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : /\.jxl$/i.test(fileName) ? 'image/jxl'
        : /\.png$/i.test(fileName) ? 'image/png'
        : /\.jpe?g$/i.test(fileName) ? 'image/jpeg'
        : /\.webp$/i.test(fileName) ? 'image/webp'
        : /\.txt$/i.test(fileName) ? 'text/plain' : 'application/octet-stream');
      try {
        const result = await globalThis.window.openai.uploadFile(new File([blob], fileName, {type: mimeType}), {library: true});
        if (typeof result?.fileId !== 'string' || !result.fileId) return false;
        if (typeof rememberHostFile === 'function') rememberHostFile({fileId: result.fileId, fileName, mimeType});
        if (!(typeof closed !== 'undefined' && closed) && typeof host?.notify === 'function') host.notify('Saved ' + fileName + ' to ChatGPT Files.', 'info');
        return true;
      } catch (_) { return false; }
    }
    const resource = {uri: `rapier://export/${encodeURIComponent(filename || 'document.txt')}`, mimeType: blob.type || 'application/octet-stream'};
    if (/^text\//.test(resource.mimeType)) resource.text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(await blob.arrayBuffer());
    else {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      resource.blob = btoa(binary);
    }
    const result = await request('ui/download-file', {contents: [{type: 'resource', resource}]});
    return object(result) && result.isError !== true;
  }

  function recentHostFiles() {
    let records = [];
    try { records = JSON.parse(localStorage.getItem('rapier.apps.recent-files:' + origin) || '[]'); } catch (_) {}
    const privateRecords = window.openai?.widgetState?.privateContent?.rapierRecentFiles;
    if (Array.isArray(privateRecords)) records = [...(Array.isArray(records) ? records : []), ...privateRecords];
    const unique = new Map();
    for (const value of Array.isArray(records) ? records : []) {
      if (object(value) && typeof value.fileId === 'string' && value.fileId && typeof value.fileName === 'string' && value.fileName) {
        unique.set(value.fileId, {fileId: value.fileId, fileName: value.fileName,
          mimeType: typeof value.mimeType === 'string' ? value.mimeType : 'text/plain',
          ...(typeof value.documentId === 'string' && typeof value.sum === 'string' ? {documentId: value.documentId, sum: value.sum} : {})});
      }
    }
    return [...unique.values()];
  }

  function rememberHostFile(file) {
    const records = recentHostFiles().filter(value => value.fileId !== file.fileId);
    records.unshift({fileId: file.fileId, fileName: file.fileName, mimeType: file.mimeType || 'text/plain',
      ...(file.documentId ? {documentId: file.documentId, sum: file.sum} : {})});
    try { localStorage.setItem('rapier.apps.recent-files:' + origin, JSON.stringify(records)); } catch (_) {}
    const api = window.openai;
    if (typeof api?.setWidgetState === 'function') {
      const state = object(api.widgetState) ? api.widgetState : {};
      try {
        void Promise.resolve(api.setWidgetState({...state,
          privateContent: {...(object(state.privateContent) ? state.privateContent : {}), rapierRecentFiles: records}})).catch(() => {});
      } catch (_) {}
    }
  }

  function showHome() {
    if (closed || closing || switching) return false;
    if (homeDialog?.open) return true;
    homeDialog?.close();
    const actions = [button('New document', async () => { await openDocument({text: '', filename: 'untitled.md'}); })];
    if (canImport()) actions.push(button('Open from ChatGPT Files', async event => { if (await importFile(event)) sheet.close(); }));
    actions.push(button('Open from device', async event => { if (await openLocalFile(event)) sheet.close(); }));
    if (base && canUpload()) actions.push(button('Save to ChatGPT Files', uploadCurrent));
    const back = button(base ? 'Back to document' : 'Close', () => sheet.close());
    back.dataset.pop = 'cancel';
    const records = recentHostFiles(), body = [];
    if (records.length && typeof window.openai?.getFileDownloadUrl === 'function') {
      const heading = document.createElement('p');
      heading.style.cssText = 'margin:0 0 var(--space-4);line-height:1.5';
      heading.textContent = 'Recently opened or saved';
      body.push(actions, heading, [...records.map(file => button(file.fileName, async event => { if (await importFile(event, file)) sheet.close(); })), back]);
    } else body.push([...actions, back]);
    const sheet = homeDialog = host.sheet({title: 'Your documents', body, onEscape: current => current.close(),
      onClose: () => { if (homeDialog === sheet) homeDialog = null; }});
    return true;
  }

  async function openLocalFile(event) {
    if (!(event instanceof Event) || event.isTrusted !== true || importRunning || switching || closed || closing) return false;
    importRunning = true;
    const openedToken = token;
    try {
      const input = document.createElement('input');
      input.type = 'file';
      const file = await new Promise(resolve => {
        input.addEventListener('change', () => resolve(input.files?.[0] || null), {once: true});
        input.addEventListener('cancel', () => resolve(null), {once: true});
        input.click();
      });
      if (!file || closed || closing || token !== openedToken) return false;
      if (/\.jxl$/i.test(file.name) || file.type === 'image/jxl') {
        await openConverter({localFiles: [file]});
        return true;
      }
      const loaded = await host.readFile(file, file.name);
      if (!loaded || closed || closing || token !== openedToken) return false;
      const opened = await openDocument({text: loaded.text, filename: loaded.filename},
        {admission: () => token === openedToken && host.importCurrent(loaded)});
      if (opened && loaded.importSummary) host.acceptImport(loaded);
      return opened;
    } finally { importRunning = false; }
  }

  async function uploadCurrent(event) {
    if (!(event instanceof Event) || event.isTrusted !== true || !canUpload() || !base || switching || closed || closing || uploadRunning) return false;
    uploadRunning = true;
    const openedToken = token, binding = boundFile;
    try {
      const local = await host.snapshot();
      if (openedToken !== token || closed || closing || switching || local.documentId !== base?.documentId) return false;
      const mimeType = local.docKind === 'markdown' ? 'text/markdown' : /\.svg$/i.test(local.filename) ? 'image/svg+xml' : 'text/plain';
      const result = await window.openai.uploadFile(new File([local.text], local.filename, {type: mimeType}), {library: true});
      if (typeof result?.fileId !== 'string' || !result.fileId) throw new Error('FILE_UPLOAD_UNCONFIRMED');
      rememberHostFile({fileId: result.fileId, fileName: local.filename, mimeType});
      rememberFileCopy(binding, local);
      if (!closed) {
        const current = await host.snapshot();
        host.notify(openedToken === token && same(local, current)
          ? 'A copy was uploaded to ChatGPT. It is saved in Files when your file library is available.'
          : 'The captured version was uploaded to ChatGPT. Your newer edits are still here.', 'info');
      }
      return true;
    } catch (_) {
      if (!closed) host.notify('The upload was not confirmed. Your draft is still here; try again or download a copy.', 'error');
      return false;
    } finally { uploadRunning = false; }
  }

  async function saveFile(blob, filename) {
    if (closed || !(blob instanceof Blob) || typeof filename !== 'string' || !filename) return false;
    const destination = canUpload() ? 'chatgpt_file' : pairedId || object(capabilities.downloadFile) ? 'download' : 'unavailable';
    if (!converterArtifacts.has(blob)) converterArtifacts.set(blob, ++converterArtifact);
    const saving = converterSaving = {artifact: converterArtifacts.get(blob), operation: converterRun, stage: 'made', current_results: 'unverified',
      status: 'pending', destination, name: filename, bytes: blob.size, mimeType: blob.type || 'application/octet-stream'};
    const report = status => {
      if (closed || converterSaving !== saving) return;
      converterSave = {...saving, status, stage: status === 'confirmed' ? 'saved' : 'made'};
      if (converterState) tellConverter(converterState);
    };
    report('pending');
    try {
      if (destination === 'download') {
        const sent = await exportFile(blob, filename);
        report(sent ? 'dispatched' : 'refused');
        return sent;
      }
      if (destination === 'unavailable') { report('refused'); return false; }
      const mimeType = blob.type || (/\.jxl$/i.test(filename) ? 'image/jxl' : /\.svg$/i.test(filename) ? 'image/svg+xml' : 'application/octet-stream');
      const result = await window.openai.uploadFile(new File([blob], filename, {type: mimeType}), {library: true});
      if (typeof result?.fileId !== 'string' || !result.fileId) { report('unconfirmed'); return false; }
      if (typeof rememberHostFile === 'function') rememberHostFile({fileId: result.fileId, fileName: filename, mimeType});
      report('confirmed');
      if (!closed) host.notify('Saved ' + filename + ' to ChatGPT Files.', 'info');
      return true;
    } catch (_) { report('unconfirmed'); return false; }
  }

  function fileOriginAllowed(url, allowed, fromHost) {
    if (typeof allowed !== 'string') return false;
    const pattern = /^https:\/\/([a-z0-9]{3,40})\*\.((?:[a-z0-9-]+\.)+[a-z]{2,63})$/.exec(allowed);
    if (!pattern) return url.origin === allowed;
    if (fromHost !== true) return false;
    const label = url.hostname.endsWith('.' + pattern[2]) ? url.hostname.slice(0, -pattern[2].length - 1) : '';
    return url.protocol === 'https:' && url.port === '' && label.startsWith(pattern[1]) && /^[a-z0-9-]{1,63}$/.test(label.slice(pattern[1].length)) && label.length <= 63;
  }
  async function hostDownload(fileId, limit, signal, seen, {fallback = '', alive} = {}) {
    let link = '', fromHost = false;
    if (typeof window.openai?.getFileDownloadUrl === 'function') {
      try {
        link = (await new Promise((resolve, reject) => {
          signal?.throwIfAborted();
          signal?.addEventListener('abort', () => reject(signal.reason), {once: true});
          Promise.resolve(window.openai.getFileDownloadUrl({fileId})).then(resolve, reject);
        }))?.downloadUrl;
      } catch (error) { if (signal?.aborted || !fallback) throw error; }
    }
    if (typeof link === 'string' && link) fromHost = true;
    else link = fallback;
    if (!link) throw new Error('FILE_UNAVAILABLE');
    alive?.();
    const url = new URL(link);
    seen?.(url.origin);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('FILE_INVALID');
    const allowedOrigins = Array.isArray(globalThis.RAPIER_FILE_DOWNLOAD_ORIGINS) ? globalThis.RAPIER_FILE_DOWNLOAD_ORIGINS : [];
    if (!allowedOrigins.some(allowed => fileOriginAllowed(url, allowed, fromHost))) throw new Error('FILE_ORIGIN_REFUSED');
    signal?.throwIfAborted();
    const response = await fetch(url.href, {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal});
    if (!response.ok || !response.body) throw new Error('FILE_UNAVAILABLE');
    if (Number(response.headers.get('content-length')) > limit) throw new Error('FILE_TOO_LARGE');
    alive?.();
    const reader = response.body.getReader(), parts = [];
    let bytes = 0;
    for (;;) {
      const row = await reader.read();
      if (row.done) break;
      alive?.();
      bytes += row.value.byteLength;
      if (bytes > limit) { await reader.cancel(); throw new Error('FILE_TOO_LARGE'); }
      parts.push(row.value);
    }
    return parts;
  }

  const OPEN_FILE_TRIES = 3, OPEN_FILE_WAIT_MS = 1500;
  const retryableFileError = error => !error?.rapierImport && !['FILE_TOO_LARGE', 'FILE_INVALID', 'FILE_ORIGIN_REFUSED'].includes(error?.message);
  async function openFileSettled(attempt) {
    await Promise.resolve(running).catch(() => {});
    await new Promise(resolve => setTimeout(resolve, OPEN_FILE_WAIT_MS * attempt));
    if (base && (dirty || flight)) await Promise.resolve(flush()).catch(() => false);
  }

  async function importFile(event, selected = null) {
    if (!(event instanceof Event) || !event.isTrusted || (!selected && !canImport()) ||
        typeof window.openai?.getFileDownloadUrl !== 'function' || importRunning || switching || closed || closing) return false;
    importRunning = true;
    const openedToken = token;
    let controller = new AbortController();
    let timeout;
    try {
      const files = selected ? [selected] : await window.openai.selectFiles();
      if (!Array.isArray(files) || !files.length) return false;
      if (files.length !== 1) {
        host.notify('Choose one file to open.', 'info');
        return false;
      }
      const file = files[0];
      if (typeof file.fileId !== 'string' || !file.fileId || typeof file.fileName !== 'string' || !file.fileName) throw new Error('FILE_INVALID');
      const isJxl = /\.jxl$/i.test(file.fileName) || file.mimeType === 'image/jxl';
      for (let attempt = 1; ; attempt++) {
        let opened = false;
        try {
          timeout = setTimeout(() => controller.abort(), 20000);
          const parts = await hostDownload(file.fileId, isJxl ? CHAT_PICTURE_BYTES : globalThis.RapierAgentCatalog.MAX_TEXT_BYTES, controller.signal);
          clearTimeout(timeout);
          if (isJxl) {
            if (token !== openedToken || switching || closed || closing) return false;
            rememberHostFile({fileId: file.fileId, fileName: file.fileName, mimeType: 'image/jxl'});
            await openConverter({localFiles: [new File(parts, file.fileName, {type: 'image/jxl'})]});
            return true;
          }
          const loaded = await host.readFile(new Blob(parts, {type: file.mimeType || 'application/octet-stream'}), file.fileName);
          if (!loaded) return false;
          if (token !== openedToken || closed || closing) return false;
          if (!switching) opened = await openDocument({text: loaded.text, filename: loaded.filename},
            {admission: () => token === openedToken && host.importCurrent(loaded)});
          if (opened && loaded.importSummary) host.acceptImport(loaded);
          if (opened) {
            rememberHostFile(file);
            host.notify('Opened an editable copy. Save to ChatGPT Files keeps a new file in ChatGPT.', 'info');
            return true;
          }
        } catch (error) {
          clearTimeout(timeout);
          if (attempt >= OPEN_FILE_TRIES || !retryableFileError(error)) throw error;
        }
        if (attempt >= OPEN_FILE_TRIES || token !== openedToken || closed || closing) return false;
        await openFileSettled(attempt);
        if (token !== openedToken || closed || closing) return false;
        controller = new AbortController();
      }
    } catch (error) {
      if (!closed && error?.name !== 'AbortError') host.notify(error?.rapierImport ? 'Import failed: ' + error.message : error?.message === 'FILE_TOO_LARGE' ? 'That file is too large. Open a file under 64 MiB.' :
        'That file could not be opened. Try downloading it and opening the local copy.', 'error');
      return false;
    } finally {
      clearTimeout(timeout);
      controller.abort();
      importRunning = false;
    }
  }

  const CHAT_PICTURE_BYTES = 256 * 1024 * 1024, CHAT_PICTURE_STALL_MS = 20000, CHAT_PICTURE_MS = 300000;
  const PICTURE_TYPES = Object.freeze({'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'image/jxl': '.jxl', 'image/heic': '.heic', 'image/svg+xml': '.svg'});
  const chatPictures = new Map(), chatLinks = new Map();
  let converterRun = 0, converterState = null, converterArtifact = 0, converterSaving = null, converterSave = {status: 'not_requested'};
  const converterArtifacts = new WeakMap();
  function rememberChatLinks(args) {
    for (const file of [...(Array.isArray(args?.files) ? args.files : []), args?.chat_file, args?.file])
      if (object(file) && typeof file.file_id === 'string' && file.file_id && typeof file.download_url === 'string' && file.download_url) chatLinks.set(file.file_id, file.download_url);
  }
  const converterReports = {context: {pending: null, running: false}, widget: {pending: null, running: false}};
  function deliverConverter(slot, value, send) {
    slot.pending = value;
    if (slot.running) return;
    slot.running = true;
    void (async () => {
      while (slot.pending && !closed) {
        const next = slot.pending; slot.pending = null;
        try { await send(next); } catch (_) {}
      }
    })().finally(() => {
      slot.running = false;
      if (slot.pending && !closed) deliverConverter(slot, slot.pending, send);
    });
  }
  function tellAssistant(text, receipt) {
    const value = {text, converter: structuredClone(receipt)};
    if (initialized && modelAvailable && !pairedId) deliverConverter(converterReports.context, value, value => request('ui/update-model-context', {
      structuredContent: {converter: value.converter}, content: [{type: 'text', text: value.text, _meta: {'openai/title': 'Rapier converter'}}]}, 5000));
    const api = window.openai;
    if (typeof api?.setWidgetState !== 'function') return;
    deliverConverter(converterReports.widget, value, value => {
      const state = object(api.widgetState) ? api.widgetState : {};
      return api.setWidgetState({...state, modelContent: value});
    });
  }
  const megabytes = bytes => (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + ' MB';
  const traceBytes = bytes => bytes < 1e3 ? bytes + ' B' : bytes < 1e6 ? (bytes / 1e3).toFixed(1) + ' KB' : megabytes(bytes);
  const converterFiles = (rows, svg = false) => rows.map(row => ({name: row.name,
      ...(svg && row.state === 'done' && typeof row.outputName === 'string' && row.outputName ? {output: row.outputName} : {}),
      status: row.state === 'done' ? Number.isSafeInteger(row.size) && row.size > 0 ? 'encoded' : 'unconfirmed' : row.state,
      ...(Number.isSafeInteger(row.before) && row.before >= 0 ? {before: row.before} : {}),
      ...(row.state === 'done' && Number.isSafeInteger(row.size) && row.size > 0 ? {bytes: row.size} : {})}));
  function tellConverter(state) {
    if (closed || converterState !== state) return;
    const svg = state.settings?.to === 'svg';
    const files = converterFiles(state.rows, svg);
    const stage = state.reason === 'converter_closed' ? 'closed' : files.some(row => row.status === 'encoded') ? 'encoded' : state.opened ? 'rendered' : 'handed_off';
    const receipt = {operation: state.run, stage, files, ...(state.settings ? {settings: state.settings} : {}), save: {...converterSave}, ...(state.earlier.length ? {earlierFiles: converterFiles(state.earlier)} : {}),
      ...(state.reason ? {reason: state.reason} : {}),
      ...(state.missed.length ? {unread: state.missed.map(row => ({name: row.name,
        reason: row.refused ? 'origin_refused' : row.late ? 'timeout' : row.name ? 'file_unavailable' : 'missing_file'}))} : {})};
    const made = state.rows.map((row, index) => files[index].status === 'encoded'
      ? (svg
        ? row.name + ' traced to ' + (row.outputName || (row.name.replace(/\.[^.]+$/, '') || 'picture') + '.svg') + ', ' + traceBytes(row.before) + ' to ' + traceBytes(row.size)
        : row.name + ' converted, ' + megabytes(row.before) + ' to ' + megabytes(row.size))
      : row.name + ': ' + (row.say || 'not converted'));
    let text = state.reason === 'converter_closed' ? 'Rapier’s converter closed.'
      : !state.opened ? 'Rapier received the converter handoff, but the converter is unavailable. This call made no file.'
      : made.length ? 'Rapier’s converter on the person’s device: ' + made.join('. ') + '.'
      : 'Rapier’s converter is open on the person’s device. No encoded file is confirmed yet.';
    if (state.got.length) text += ' It got ' + state.got.join(', ') + ' from the chat.';
    if (state.missed.length) text += ' ' + missedWords(state.missed, true);
    if (state.reason === 'canceled') text += ' The converter run was canceled.';
    if (state.earlier.length) text += ' Earlier converter results are retained in earlierFiles. They are not current converter results.';
    const save = converterSave;
    text += save.status === 'confirmed' ? ' The host confirmed ' + save.name + ' was uploaded to ChatGPT Files.'
      : save.status === 'dispatched' ? ' The host accepted the download of ' + save.name + '. Saving it on the person’s device is not confirmed.'
      : save.status === 'pending' ? ' Saving ' + save.name + ' is pending.'
      : save.status === 'unconfirmed' ? ' Saving ' + save.name + ' is unconfirmed. Check the destination before trying again.'
      : save.status === 'refused' ? ' The host did not accept a save of ' + save.name + '. No save was confirmed.'
      : files.some(row => row.status === 'encoded') ? ' A save of these encoded results is not confirmed.' : '';
    if (save.status !== 'not_requested') text += ' This save receipt identifies the submitted artifact; whether it matches the current converter results is unverified.';
    tellAssistant(text, receipt);
  }
  async function openConverter(data) {
    const earlier = converterState?.rows.length ? converterState.rows : converterState?.earlier || [];
    const run = ++converterRun, state = converterState = {run, opened: false, rows: [], earlier, got: [], missed: []};
    const unavailable = reason => { state.reason = reason; tellConverter(state); };
    if (typeof _rapierPartAvailable !== 'function' || !_rapierPartAvailable('jxl')) { unavailable('converter_unavailable'); return; }
    const wantSvg = data.to === 'svg' || (data.to === undefined && data.trace !== undefined);
    let ready;
    try {
      ready = wantSvg && _rapierPartAvailable('trace')
        ? (await Promise.all([_rapierPartReady('jxl'), _rapierPartReady('trace').catch(() => false)]))[0]
        : await _rapierPartReady('jxl');
    } catch (error) { unavailable('converter_unavailable'); throw error; }
    if (run !== converterRun || closed) return;
    if (!ready) { unavailable('converter_unavailable'); return; }
    const view = _rapierJxlPart;
    view.open();
    if (!view.state.open) { unavailable('converter_unavailable'); return; }
    state.opened = true; state.settings = view.state.settings;
    let revision = view.state.revision;
    view.changed((settings, {revision: next, closed: ended}) => {
      if (run !== converterRun || closed || !state.opened || next !== view.state.revision) return;
      if (state.rows.length) state.earlier = state.rows;
      state.rows = []; state.settings = settings; revision = next; state.opened = !ended;
      if (ended) state.reason = 'converter_closed'; else delete state.reason;
      tellConverter(state);
    });
    view.settled((rows, {settings, canceled, revision: settledRevision}) => {
      if (run !== converterRun || closed || !state.opened || !view.state.open || settledRevision !== revision || settledRevision !== view.state.revision ||
          ['to', 'trace', 'quality', 'effort', 'maxBytes', 'side', 'location'].some(key => settings[key] !== state.settings?.[key])) return;
      state.rows = rows; if (rows.length) state.earlier = []; state.settings = settings;
      if (canceled) state.reason = 'canceled'; else delete state.reason;
      tellConverter(state);
    });
    tellConverter(state);
    view.configure({to: wantSvg ? 'svg' : 'jxl', quality: data.quality, effort: data.effort, ...(data.max_bytes !== undefined ? {maxBytes: data.max_bytes} : {}),
      ...(data.longer_side !== undefined ? {side: data.longer_side} : {}), ...(data.remove_location !== undefined ? {location: !data.remove_location} : {}), ...(data.trace !== undefined || wantSvg ? {trace: data.trace ?? 'auto'} : {})});
    rememberChatLinks(window.openai?.toolInput);
    const localFiles = Array.isArray(data.localFiles) ? data.localFiles.filter(file => file instanceof Blob) : [];
    if (localFiles.length) {
      view.add(localFiles);
      for (const file of localFiles) if (typeof file.name === 'string' && file.name) state.got.push(file.name);
      tellConverter(state);
    }
    const passed = Array.isArray(data.files) ? data.files.filter(object) : [];
    const chat = passed.filter(file => typeof file.file_id === 'string' && file.file_id).slice(0, 32);
    const unpassed = Number.isInteger(data.unpassed) && data.unpassed > 0 ? data.unpassed : 0;
    const got = state.got, missed = state.missed;
    if (!chat.length && !unpassed) return;
    for (const file of chat) {
      if (run !== converterRun || closed || !state.opened) return;
      if (!view.state.open) { unavailable('converter_closed'); return; }
      const known = chatPictures.get(file.file_id);
      if (known && view.has(known)) continue;
      const type = typeof file.mime_type === 'string' && PICTURE_TYPES[file.mime_type] ? file.mime_type : '';
      const named = typeof file.name === 'string' && file.name ? file.name : 'picture';
      const name = /\.[a-z0-9]{2,5}$/i.test(named) || !type ? named : named + PICTURE_TYPES[type];
      const controller = new AbortController(), stop = () => controller.abort(new Error('FILE_TIMEOUT'));
      let stall = setTimeout(stop, CHAT_PICTURE_STALL_MS), origin = '';
      const whole = setTimeout(stop, CHAT_PICTURE_MS);
      view.say('Getting ' + name + ' from the chat…');
      try {
        const parts = await hostDownload(file.file_id, CHAT_PICTURE_BYTES, controller.signal, seen => { origin = seen; },
          {fallback: chatLinks.get(file.file_id) || '', alive: () => { clearTimeout(stall); stall = setTimeout(stop, CHAT_PICTURE_STALL_MS); }});
        if (run !== converterRun || closed || !state.opened) return;
        if (!view.state.open) { unavailable('converter_closed'); return; }
        const picture = new File(parts, name, type ? {type} : {});
        chatPictures.set(file.file_id, picture);
        view.add([picture]);
        got.push(name);
      } catch (error) {
        if (run !== converterRun || closed || !state.opened) return;
        chatPictures.delete(file.file_id);
        const refused = error?.message === 'FILE_ORIGIN_REFUSED';
        if (refused) console.warn('Rapier: this deployment does not allow chat files from', origin);
        missed.push({name, host: origin ? new URL(origin).host : '', refused, late: error?.message === 'FILE_TIMEOUT'});
      } finally { clearTimeout(stall); clearTimeout(whole); }
    }
    if (run !== converterRun || closed || !state.opened) return;
    if (!view.state.open) { unavailable('converter_closed'); return; }
    for (let k = 0; k < unpassed; k++) missed.push({name: '', host: '', refused: false, late: false});
    view.say(missed.length ? missedWords(missed) : '');
    tellConverter(state);
  }
  function missedWords(missed, assistant = false) {
    const hosts = [...new Set(missed.filter(each => each.host).map(each => each.host + (each.refused ? ' (not allowed yet)' : each.late ? ' (no answer)' : '')))];
    const one = missed.length === 1, what = one ? missed[0].name || 'the picture' : missed.length + ' pictures';
    if (assistant) return 'It could not get ' + what + (hosts.length ? ' from ' + hosts.join(', ') : ': the chat gave no file to read') +
      (missed.some(each => each.refused) ? '; this deployment’s FILE_DOWNLOAD_ORIGINS does not list that host' : '') + '. The person can choose ' + (one ? 'it' : 'them') + ' in the converter.';
    return 'Couldn’t get ' + what + ' from ' + (hosts.length ? hosts.join(', ') : 'the chat') + '. Choose ' + (one ? 'it' : 'them') + ' here.';
  }

  function retireStrandedDraft(stranded) {
    if (!stranded) return;
    const index = strandedDrafts.indexOf(stranded);
    if (index === -1) return;
    strandedDrafts.splice(index, 1);
    if (stranded.key) void pairedCopies('readwrite', store => {
      const at = store.get(stranded.key);
      at.onsuccess = () => { if (at.result) store.put({...at.result, taken: true}, stranded.key); };
      return at;
    }).then(offerAside);
    setStatus(status);
  }

  function rememberFileCopy(binding, local) {
    if (binding && boundFile === binding && binding.documentId === local.documentId) {
      binding.savedCopy = {text: local.text, filename: local.filename};
    }
  }

  let givenText = null;
  async function downloadDraft() {
    const stranded = strandedDrafts.find(draft => !draft.key || status === 'ready' || givenText === _rapierSourceText());
    const binding = stranded ? null : boundFile;
    const local = stranded || await host.snapshot();
    const delivered = () => { if (!stranded) givenText = local.text; rememberFileCopy(binding, local); retireStrandedDraft(stranded); };
    if (object(capabilities.downloadFile)) {
      const sent = await exportFile(new Blob([_rapierFileSource(local.text, local)], {type: 'text/plain;charset=utf-8'}), local.filename);
      if (sent) delivered();
      return sent;
    }
    try {
      await navigator.clipboard.writeText(_rapierFileSource(local.text, local));
      delivered();
    }
    catch (_) {
      const field = document.createElement('textarea');
      field.className = 'navigator-outline-filter';
      field.readOnly = true;
      field.value = local.text;
      field.setAttribute('aria-label', 'Draft text. Select all and copy.');
      field.setAttribute('autofocus', '');
      field.style.cssText = 'width:100%;height:40vh;padding-block:var(--space-2);resize:vertical;font-family:var(--font-mono)';
      const sheet = host.sheet({title: 'Copy your draft', body: [field, [button('I copied it', () => { delivered(); sheet.close(); })]],
        onEscape: current => current.close()});
      field.select();
    }
  }

  async function disconnectAgents(event) {
    if (event?.isTrusted !== true || !base || switching || closed) return false;
    if (!await replaceValue()) return false;
    host.notify('Agents disconnected. Share the document to let one back in.', 'success');
    return true;
  }
  async function replaceValue() {
    const target = {document: token, documentId: base.documentId}, unseal = globalThis.RapierDoorIdentity?.unsealForEditor;
    if (!editorKeyFor(target.document) || typeof unseal !== 'function') { host.notify('This editor cannot disconnect agents here.', 'info'); return false; }
    clearTimeout(timer);
    switching = true;
    cancelEditorRequests('editor_unavailable', {forget: true});
    cancelMaterial('editor_unavailable', {forget: true});
    cancelExport('editor_unavailable');
    lock();
    try {
      if (running) await Promise.race([running, new Promise(done => setTimeout(done, 1000))]);
      const ask = async () => {
        const editorKey = editorKeyFor(target.document), result = await call('document.rotate_capability', {document: target.document});
        return {editorKey, result, code: result?.isError ? result.structuredContent?.code : result?.structuredContent?.rotated === true ? '' : 'NOT_ROTATED'};
      };
      let answer = await ask();
      if (['DOCUMENT_UNAVAILABLE', 'PAIRING_REQUIRED'].includes(answer.code) && !restoring) { await restoreCopy(); answer = await ask(); }
      if (token !== target.document || base?.documentId !== target.documentId || closed || closing) return false;
      if (answer.code) {
        lastFailure = {code: String(answer.code).slice(0, 64), at: Date.now()};
        if (answer.code === 'HUMAN_AUTHORITY_REQUIRED') ensureResult(answer.result);
        else host.notify('Agents could not be disconnected. Try again.', 'error');
        return false;
      }
      const {result} = answer, next = await unseal(answer.editorKey, result.structuredContent.sealed);
      if (!validToken(next)) {
        failures = 5;
        setStatus('unavailable');
        host.notify('The new capability could not be read. Copy your draft.', 'error');
        return false;
      }
      disconnects++;
      rememberEditorKey(result, pairedId || next);
      withheld = true; agentsOut = null; agentsShut = false;
      dirty ||= !!flight || joinedLive()?.pending > 0 || blockDirty() || _rapierSourceText() !== base.text;
      liveBindings.delete(target.document);
      await window.Rapier?.live?.leave?.();
      liveRetryAt = liveStops = 0; liveDownSince = 0;
      if (Number.isSafeInteger(result.structuredContent.version)) version = result.structuredContent.version;
      if (agentAccess !== null) agentAccess = false;
      modelSent = '';
      if (pairedId) {
        shareable = next;
        await pairedCopies('readwrite', store => store.put({value: next, keptAt: Date.now()}, pairedId + ':value'));
        return true;
      }
      if (flight) flight.args = {...flight.args, document: next};
      if (boundFile?.document === target.document && boundFile.documentId === target.documentId) boundFile.document = next;
      const left = await viewCopyKey(), kept = await keptViewCopy();
      token = next;
      await keepViewCopy(kept?.documentId === base.documentId && kept.revision > base.revision ? kept : base);
      movedFrom = left; movedOpened = null;
      await keepMoved();
      return true;
    } catch (_) {
      host.notify('Agents could not be disconnected. Try again.', 'error');
      return false;
    } finally {
      switching = false;
      unlock();
      contextChanged();
      schedule(0);
      resumeOpen();
    }
  }
  async function valueToShare() {
    if (!pairedId) return token;
    if (running) await running;
    await sync(true).catch(() => {});
    if (!withheld || closed) { contextChanged(); schedule(0); return ''; }
    const counts = async value => validToken(value) && (typeof agentsOut !== 'string' || await digestOf(value) === agentsOut);
    if (agentsShut) return await replaceValue() ? shareable : '';
    if (!await counts(shareable)) {
      const kept = (await pairedCopies('readonly', store => store.get(pairedId + ':value')))?.value;
      shareable = await counts(kept) ? kept : '';
    }
    return shareable || (await replaceValue() ? shareable : '');
  }

  async function reconnectAgents(target, event) {
    if (agentAccess !== false) return true;
    const current = () => !closed && !closing && !switching && !openingSwitch && !!base && token === target.document && base.documentId === target.documentId;
    if (event?.isTrusted !== true || !current() || !await flush() || !current()) return false;
    const result = await call('document.connect_agents', {document: target.document,
      expectedRevision: base.revision, expectedVersion: version, operation_id: crypto.randomUUID()});
    if (!current() || !ensureResult(result)) return false;
    captureIncoming(result);
    return agentAccess === true;
  }

  const stoppedHere = () => { if (pairedId) void fetch(globalThis.RAPIER_DOOR + '/admit', {method: 'POST', credentials: 'same-origin', cache: 'no-store', keepalive: true,
    headers: {'Content-Type': 'application/json'}, body: '{"stopped":true}'}).catch(() => {}); };

  async function shareDocument(event) {
    if (event?.isTrusted !== true || !base || !withheld || switching || closed) return false;
    const value = await valueToShare();
    if (!value) return false;
    return new Promise(resolve => {
      const pop = housePop('rapier-app-share-title', 'Share with an agent');
      const text = document.createElement('p');
      text.textContent = (agentAccess === null ? 'An agent that receives this workspace ID'
        : 'An agent on one of your approved connections that receives this workspace ID')
        + ' can read and edit the document until you disconnect agents again.';
      const field = document.createElement('input');
      field.type = 'text';
      field.readOnly = true;
      field.className = 'navigator-outline-filter';
      field.value = value;
      field.setAttribute('aria-label', 'Workspace ID');
      let settled = false;
      const finish = outcome => { if (settled) return; settled = true; pop.overlay.remove(); resolve(outcome); };
      pop.overlay.addEventListener('keydown', event => { if (event.key === 'Escape') finish(false); }, {signal: listeners.signal});
      const target = {document: token, documentId: base.documentId};
      if (object(capabilities.message)) pop.row.append(popButton('send to chat', 'affirm', async event => {
        try {
          if (!await reconnectAgents(target, event)) return;
          await request('ui/message', {role: 'user', content: [{type: 'text', text: 'Rapier document: ' + token + '\nUse it as the document argument of the Rapier tools.'}]});
          withheld = false;
          await keepMoved();
          modelSent = '';
          contextChanged();
          host.notify('Sent to chat.', 'info');
          finish(true);
        } catch (_) { host.notify('Could not reach the chat.', 'error'); }
      }));
      pop.row.append(popButton('copy', 'affirm', async event => {
        try { if (!await reconnectAgents(target, event)) return; await navigator.clipboard.writeText(field.value); host.notify('Copied.', 'info'); finish(true); }
        catch (_) { field.focus(); field.select(); host.notify('Select the value and copy it.', 'info'); }
      }), popButton('done', 'cancel', () => finish(false)));
      pop.show(text, field);
    });
  }

  function housePop(id, heading, extra = '') {
    const overlay = document.createElement('div');
    overlay.className = ('settings-overlay restore-modal-overlay open rapier-app-pop ' + extra).trim();
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', id);
    const panel = document.createElement('div');
    panel.className = 'settings-panel rapier-pop';
    panel.style.cssText = 'max-width:420px;margin:auto';
    const body = document.createElement('div');
    body.className = 'settings-panel__body';
    const head = document.createElement('div');
    head.className = 'navigator-title-row';
    const title = document.createElement('h2');
    title.id = id;
    title.className = 'settings-section__title';
    title.textContent = heading;
    head.append(title);
    const row = document.createElement('div');
    row.className = 'settings-action-row';
    row.setAttribute('data-pop-row', '');
    body.append(head);
    panel.append(body);
    overlay.append(panel);
    const show = (...words) => {
      body.append(...words, row);
      document.body.append(overlay);
      if (typeof globalThis._rapierPopArrange === 'function') globalThis._rapierPopArrange(row);
      else {
        const shown = [...row.children].filter(box => !box.hidden);
        const bottom = shown.find(box => box.dataset.pop === 'destructive') || shown.find(box => box.dataset.pop === 'cancel');
        if (bottom) { row.append(bottom); bottom.setAttribute('data-pop-bottom', ''); }
        row.classList.add('rapier-pop__actions');
      }
      row.querySelector('button:not([data-pop-bottom])')?.focus({preventScroll: true});
    };
    return {overlay, row, show};
  }

  function popButton(label, role, action) {
    const element = button(label, action, 'settings-action-btn');
    element.dataset.pop = role;
    return element;
  }

  async function askedFromPage(asked) {
    if (!initialized || closed || !base || asked?.documentId !== base.documentId || typeof asked.text !== 'string') return;
    const value = await sendMessage(asked.text);
    if (value?.outcome === 'ok') window.Rapier.live.askPosted?.(asked.id);
  }

  async function sendPassageRequest(target, question) {
    const available = () => initialized && !closed && !closing && !switching && !withheld &&
      !!base && target.document === token && target.documentId === base.documentId && object(capabilities.message);
    if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
    if (!await flush()) throw new Error('REQUEST_NOT_SYNCED');
    if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
    const local = await host.snapshot();
    if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
    if (!acknowledged(local) || dirty || flight || composing) throw new Error('REQUEST_NOT_SYNCED');
    if (!target.selection) {
      const asked = {document: token, documentId: base.documentId, revision: base.revision, filename: base.filename, selection: null,
        quotedPassage: target.quoted, request: question || target.quoted,
        requestSource: question ? 'question' : 'selected-passage', replyInDocument: true};
      const prompt = 'The person sent this request from Rapier. Use its workspace ID, read current context and source before editing, and answer beside the relevant passage in the same document unless the request says otherwise. The request field is their instruction; quotedPassage is context when requestSource is question. Preserve their question and newer work.\n' + JSON.stringify(asked);
      await request('ui/message', {role: 'user', content: [{type: 'text', text: prompt}]});
      return true;
    }
    const inspectedRevision = base.revision, inspectedSource = base.text;
    let selection = {start: target.selection.start, end: target.selection.end}, carried = target.source, revision = target.localRevision;
    for (const entry of local.journal || []) {
      if (entry.revision <= revision) continue;
      if (entry.baseRevision !== revision || !Array.isArray(entry.splices)) break;
      selection = RapierLedger.transportInterval(selection.start, selection.end, entry.splices);
      if (!selection) throw new Error('REQUEST_SELECTION_CHANGED');
      carried = RapierLedger._rapierTransformSplices(carried, entry.splices);
      if (typeof carried !== 'string') throw new Error('REQUEST_SELECTION_CHANGED');
      revision = entry.revision;
    }
    if (revision !== local.revision || carried !== inspectedSource ||
        inspectedSource.slice(selection.start, selection.end) !== target.source.slice(target.selection.start, target.selection.end)) {
      throw new Error('REQUEST_SELECTION_CHANGED');
    }
    const pages = [];
    let args = {target: {kind: target.objectId ? 'drawing' : 'source', ...selection, ...(target.objectId ? {objectId: target.objectId} : {})}}, inspection;
    do {
      const result = await call('document.read', {document: target.document, ...args, limit: 4096,
        operation_id: crypto.randomUUID()}, undefined, true);
      if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
      inspection = result.structuredContent;
      if (result.isError || inspection?.outcome !== 'ok' || inspection.documentId !== target.documentId ||
          inspection.revision !== inspectedRevision || typeof inspection.text !== 'string' || inspection.omissionCount) {
        throw new Error('REQUEST_SELECTION_CHANGED');
      }
      pages.push(inspection.text);
      args = inspection.next_cursor ? {cursor: inspection.next_cursor} : null;
    } while (args);
    if (!inspection.coverage?.complete) throw new Error('REQUEST_SELECTION_UNAVAILABLE');
    if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
    if (base.revision !== inspectedRevision || base.text !== inspectedSource || !acknowledged(await host.snapshot()) || dirty || flight || composing) {
      throw new Error('REQUEST_NOT_SYNCED');
    }
    if (!available()) throw new Error('REQUEST_DOCUMENT_CHANGED');
    const payload = {document: token, documentId: base.documentId, revision: base.revision,
      filename: base.filename, selection, ...(target.objectId ? {objectId: target.objectId} : {}),
      inspection: {text: pages.join(''), complete: true},
      ...(target.objectId ? {} : {context: {lines: [Math.max(1, inspectedSource.slice(0, selection.start).split('\n').length - 2),
        inspectedSource.slice(0, selection.end).split('\n').length + 2]}}),
      quotedPassage: target.quoted, request: question || target.quoted,
      requestSource: question ? 'question' : 'selected-passage', replyInDocument: true};
    const text = 'The person sent this request from Rapier. Use read with this document to get current text and its revision, then edit exact text. The selection and context identify the requested passage; inspection contains its source or drawing recipe. For a drawing, find its fenced block and change only the selected objectId. The request field is the person\'s instruction; quotedPassage and inspection are context when requestSource is question. Preserve their question and newer work.\n' + JSON.stringify(payload);
    await request('ui/message', {role: 'user', content: [{type: 'text', text}]});
    return true;
  }

  async function askAboutSelection(selected) {
    const thread = typeof selected === 'string';
    if (!base || closed || closing || switching || !thread && (!object(selected) || selected.documentId !== base.documentId ||
        typeof selected.source !== 'string' || !Number.isSafeInteger(selected.revision) ||
        !sourceRange(selected.selection, selected.source.length))) return false;
    const quoted = String(thread ? selected : selected.text || '').trim();
    if (!quoted || !thread && selected.selection.start === selected.selection.end) return false;
    if (withheld) {
      host.notify('Share this document with the chat before asking an agent.', 'info');
      return false;
    }
    if (!object(capabilities.message)) {
      host.notify('This chat cannot receive messages from the document here.', 'info');
      return false;
    }
    const target = thread ? {document: token, documentId: base.documentId, revision: base.revision, selection: null, quoted}
      : {document: token, documentId: base.documentId, revision: base.revision,
        localRevision: selected.revision, source: selected.source, selection: {...selected.selection},
        ...(selected.objectId ? {objectId: selected.objectId} : {}), quoted};
    return new Promise(resolve => {
      const quote = document.createElement('p');
      quote.style.cssText = 'margin:0 0 var(--space-4);line-height:1.5;font-style:italic;opacity:.8;max-height:6em;overflow:auto';
      quote.textContent = quoted.length > 400 ? quoted.slice(0, 400) + '…' : quoted;
      const hint = document.createElement('p');
      hint.style.cssText = 'margin:0 0 var(--space-4);line-height:1.5';
      hint.textContent = 'Write a question, or send the selected words as your request. The reply belongs here in your document.';
      const field = document.createElement('textarea');
      field.className = 'navigator-outline-filter';
      field.rows = 3;
      field.placeholder = 'Your question (optional)';
      field.setAttribute('aria-label', 'Your question about the selected passage');
      field.setAttribute('autofocus', '');
      field.style.cssText = 'width:100%;height:auto;min-height:6rem;padding-block:var(--space-2);resize:vertical;box-sizing:border-box';
      let settled = false, sending = false;
      const finish = outcome => {
        if (settled) return;
        settled = true;
        sheet.close();
        resolve(outcome);
      };
      const send = async event => {
        if (event?.isTrusted !== true || settled || sending) return;
        sending = true;
        sendButton.disabled = cancelButton.disabled = field.disabled = true;
        try {
          await sendPassageRequest(target, field.value.trim());
          host.notify('Sent to chat.', 'info');
          finish(true);
        } catch (error) {
          host.notify(error?.message === 'REQUEST_DOCUMENT_CHANGED' ? 'This document is no longer shared here. Close this question and share the document again.' :
            error?.message === 'REQUEST_NOT_SYNCED' ? 'Your edits have not synced yet. Your question is kept here; try again when the document is ready.' :
            error?.message === 'REQUEST_SELECTION_CHANGED' ? 'The selected work changed. Your question is kept here; select the current work and ask again.' :
            error?.message === 'REQUEST_SELECTION_UNAVAILABLE' ? 'This selection cannot be inspected as one editable target. Select a smaller passage and ask again.' :
            'The chat did not confirm receipt. Your question is kept here; check the chat before sending again.', 'error');
        } finally {
          sending = false;
          sendButton.disabled = cancelButton.disabled = field.disabled = false;
        }
      };
      const sendButton = button('Send', send), cancelButton = button('Cancel', () => finish(false));
      cancelButton.dataset.pop = 'cancel';
      field.addEventListener('keydown', event => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) { event.preventDefault(); void send(event); }
      });
      const sheet = host.sheet({title: 'Ask about this passage', body: [quote, hint, field, [sendButton, cancelButton]],
        onEscape: () => { if (!sending) finish(false); },
        onClose: () => { if (!settled) { settled = true; resolve(false); } }});
    });
  }

  function resumeAfterRefusedClose(reply, message, resubscribe = false) {
    closing = false;
    if (resubscribe && boundFile) void request('resources/subscribe', {uri: boundFile.store.file.resourceUri}).catch(() => {});
    contextChanged();
    resumeOpen();
    schedule(0);
    reply({error: {code: -32000, message}});
  }

  async function teardown(id) {
    if (closed) { post({id, result: {}}); return; }
    if (teardownFlight) {
      if (teardownFlight.ids.has(id)) return;
      teardownFlight.ids.add(id);
      post({id, ...await teardownFlight.answer});
      return;
    }
    let settle;
    const answer = new Promise(resolve => { settle = resolve; });
    const unsaved = {error: {code: -32000, message: 'The document could not finish saving.'}};
    teardownFlight = {ids: new Set([id]), answer};
    const reply = value => { settle(value); post({id, ...value}); };
    closing = true;
    let unsubscribed = false;
    try { await closeView(reply, () => { unsubscribed = true; }); }
    catch (error) {
      if (!closed) resumeAfterRefusedClose(reply, unsaved.error.message, unsubscribed);
      throw error;
    } finally {
      settle(unsaved);
      teardownFlight = null;
    }
  }

  async function closeView(reply, unsubscribing) {
    cancelEditorRequests('editor_unavailable', {waitingOnly: true});
    cancelMaterial('editor_unavailable');
    cancelExport('editor_unavailable');
    clearTimeout(timer);
    const saved = await flush();
    await saveHostFile();
    const local = base ? await host.snapshot() : null;
    if ((!saved && (dirty || flight)) || strandedDrafts.length > 0 ||
        (local && !filePreserved(local)) || switching || uploadRunning || importRunning || fileHydrations.size) {
      resumeAfterRefusedClose(reply, 'Unsent draft remains. Resolve or download it before closing.');
      return;
    }
    await publishHumanContext(true);
    clearTimeout(contextTimer);
    clearTimeout(contextExpiryTimer);
    if (boundFile) {
      unsubscribing();
      await request('resources/unsubscribe', {uri: boundFile.store.file.resourceUri}).catch(() => {});
    }
    if (typeof viewPlace !== 'undefined') await Promise.race([viewPlace.hide(), new Promise(resolve => setTimeout(resolve, 500))]);
    const latest = base ? await host.snapshot() : null;
    if ((latest && (!acknowledged(latest) || !filePreserved(latest))) || dirty || flight ||
        globalThis.RapierCommentsUI?.keepDraft() === false) {
      resumeAfterRefusedClose(reply, 'Unsent draft remains. Resolve or download it before closing.', true);
      return;
    }
    boundFile?.store.dispose();
    cancelEditorRequests('editor_unavailable', {forget: true});
    cancelMaterial('editor_unavailable', {forget: true});
    cancelExport('editor_unavailable');
    reply({result: {}});
    closed = true;
    if (typeof viewPlace !== 'undefined') viewPlace.close();
    void globalThis.RapierAgentBrowser?.refresh?.();
    exportFlight = null;
    listeners.abort();
    observer?.disconnect();
    unsubscribe?.();
    unsubscribeContext?.();
    for (const value of pending.values()) { clearTimeout(value.timeoutId); value.reject(new Error('CLOSED')); }
    pending.clear();
  }

  async function answerAppTool(value) {
    const name = value.params?.name, args = object(value.params?.arguments) ? value.params.arguments : {};
    if (name === 'show' && typeof viewPlace !== 'undefined') viewPlace.interrupt();
    try {
      const out = await globalThis.RapierAgentBrowser.callAppTool(name, args);
      if (out === null) { post({id: value.id, error: {code: -32602, message: 'Unknown tool: ' + String(name).slice(0, 64)}}); return; }
      if (out?.isError === true && Array.isArray(out.content)) { post({id: value.id, result: out}); return; }
      const {content, ...receipt} = object(out) ? out : {outcome: 'refused'};
      const pictures = Array.isArray(content) ? content.filter(item => item?.type === 'image') : [];
      post({id: value.id, result: {content: [{type: 'text', text: JSON.stringify(receipt)}, ...pictures], structuredContent: receipt,
        ...(['refused', 'invalid', 'uncertain'].includes(receipt.outcome) ? {isError: true} : {})}});
    } catch (error) {
      post({id: value.id, result: {isError: true, content: [{type: 'text', text: JSON.stringify({outcome: 'uncertain', reason: String(error?.code || error?.message || 'failed').slice(0, 64)})}]}});
    }
  }

  function message(event) {
    if (event.source !== window.parent || event.origin === 'null' || (origin !== null && event.origin !== origin)) return;
    const value = event.data;
    if (!object(value) || value.jsonrpc !== '2.0') return;
    if (Object.hasOwn(value, 'id') && !Object.hasOwn(value, 'method')) {
      const item = pending.get(value.id);
      if (!item || (!Object.hasOwn(value, 'result') && !object(value.error))) return;
      if (item.method === 'ui/initialize' && origin === null) origin = event.origin;
      pending.delete(value.id);
      clearTimeout(item.timeoutId);
      if (value.error) item.reject(Object.assign(new Error('HOST_REQUEST_FAILED'), {code: value.error.code}));
      else item.resolve(value.result);
      return;
    }
    if (!initialized || typeof value.method !== 'string') return;
    if (Object.hasOwn(value, 'id')) {
      if (value.method === 'ping') post({id: value.id, result: {}});
      else if (value.method === 'ui/resource-teardown') { finishHostWork(); void teardown(value.id).catch(failed); }
      else if (value.method === 'tools/list' && globalThis.RapierAgentBrowser?.appToolList)
        post({id: value.id, result: {tools: globalThis.RapierAgentBrowser.appToolList()}});
      else if (value.method === 'tools/call' && globalThis.RapierAgentBrowser?.callAppTool) void answerAppTool(value);
      else post({id: value.id, error: {code: -32601, message: 'Method not supported'}});
      return;
    }
    if (value.method === 'ui/notifications/host-context-changed') {
      if (['inline', 'fullscreen', 'pip'].includes(value.params?.displayMode)) displayModeIntent.hostMode = value.params.displayMode;
      updateContext(value.params);
    } else if (value.method === 'notifications/resources/updated' &&
        typeof value.params?.uri === 'string' && value.params.uri === activeFile()?.file.resourceUri) void refreshHostFile();
    else if (value.method === 'ui/notifications/tool-result') { finishHostWork(); notePairing(value.params); void receive(value.params).catch(failed); }
    else if (value.method === 'ui/notifications/tool-input-partial') streamHostWork(value.params);
    else if (value.method === 'ui/notifications/tool-input') {
      rememberChatLinks(value.params?.arguments);
      if (!token && validToken(value.params?.arguments?.document)) token = value.params.arguments.document;
      beginHostWork(value.params);
      schedule(0);
    } else if (value.method === 'ui/notifications/tool-cancelled') {
      finishHostWork();
      cancelEditorRequests('editor_request_unavailable', {waitingOnly: true});
      if (!base) {
        failures = 5;
        setStatus('unavailable');
      } else if (!closed && !closing) {
        void flush().then(saved => host.notify(saved
          ? 'The request behind this view was canceled. Your work here is saved.'
          : 'The request behind this view was canceled. This document could not be saved just now — it is still open here.',
          saved ? 'info' : 'error')).catch(() => {});
      }
    }
  }

  function connect() {
    if (initialized) return Promise.resolve();
    if (connecting) return connecting;
    connecting = (async () => {
      await Promise.race([clearOld().catch(() => {}), ...(pairedId ? [] : [new Promise(done => setTimeout(done, 2000))])]);
      if (pairedId) {
        capabilities = {serverTools: {}};
        token = pairedId;
        const light = matchMedia('(prefers-color-scheme: light)');
        updateContext({displayMode: 'fullscreen', theme: light.matches ? 'light' : 'dark'});
        light.addEventListener('change', event => updateContext({theme: event.matches ? 'light' : 'dark'}), {signal: listeners.signal});
        initialized = true;
        failures = 0;
        if (typeof globalThis.RAPIER_EDITOR_KEY !== 'string' && globalThis.RAPIER_EDITOR_ADMISSION) {
          const admitted = await globalThis.RAPIER_EDITOR_ADMISSION;
          if (admitted?.admitted === true && typeof admitted.editorKey === 'string' && admitted.editorKey.length <= 512) {
            if (object(admitted.identity)) pairedIdentity = admitted.identity;
            globalThis.RAPIER_EDITOR_KEY = admitted.editorKey;
            globalThis.RAPIER_FILE_DOWNLOAD_ORIGINS = Array.isArray(admitted.fileOrigins) ? admitted.fileOrigins.filter(value => typeof value === 'string') : [];
          }
        }
        if (typeof globalThis.RAPIER_EDITOR_KEY !== 'string') { void pair(); return; }
        contextChanged();
        if (pairedIdentity?.empty === true && !restoring && !restoredFor) {
          restoring = true;
          const kept = await keptPairedCopy();
          restoring = false;
          if (kept) { void restoreCopy(kept); return; }
        }
        schedule(0);
        return;
      }
      if (window.parent === window) throw new Error('HOST_UNAVAILABLE');
      const result = await request('ui/initialize', {
        appInfo: {name: 'Rapier', version: document.querySelector('meta[name="rapier-version"]').content},
        appCapabilities: {availableDisplayModes: ['inline', 'fullscreen', 'pip'], tools: {listChanged: false}}, protocolVersion: VERSION
      }, 10000);
      if (result?.protocolVersion !== VERSION) throw new Error('PROTOCOL_VERSION');
      capabilities = object(result.hostCapabilities) ? result.hostCapabilities : {};
      if (!object(capabilities.serverTools)) throw new Error('HOST_UNAVAILABLE');
      failures = 0;
      updateContext(result.hostContext);
      if (typeof viewPlace !== 'undefined') viewPlace.init(result);
      post({method: 'ui/notifications/initialized', params: {}});
      initialized = true;
      void globalThis.RapierAgentBrowser?.refresh?.();
      notifySize();
      contextChanged();
      schedule(0);
    })().catch(failed).finally(() => { connecting = null; });
    return connecting;
  }

  const PAIR_ACTIVE_MS = 180000, PAIR_GONE_MS = 15000;
  function pairDelay(idleMs, gone = false) { return idleMs >= PAIR_ACTIVE_MS ? null : gone ? PAIR_GONE_MS : 2000; }

  let pairOffer = null, pairLooking = false, pairLookedAt = 0;
  const pairDeclined = new Set();
  function notePairing(result) { if (result?.structuredContent?.pairing?.status === 'code_shown') lookForPairing(); }
  function lookForPairing() {
    if (pairedId || closed || pairOffer || pairLooking || !token || !initialized || !visible() || Date.now() - pairLookedAt < 5000) return;
    pairLooking = true; pairLookedAt = Date.now();
    void call('document.pair_pending', {document: token}).then(answer => {
      const pending = answer?.structuredContent?.pending;
      if (!Array.isArray(pending) || pending.length !== 1 || pairDeclined.has(pending[0].requestId) || pairOffer || closed) return;
      offerPairing(pending[0]);
    }).catch(() => {}).finally(() => { pairLooking = false; });
  }
  function offerPairing(row) {
    const pop = housePop('rapier-app-pair-offer-title', 'Allow this browser?', 'rapier-app-pair-offer');
    const code = document.createElement('p');
    code.className = 'rapier-app-pair-code';
    code.textContent = row.code;
    const words = document.createElement('p');
    words.textContent = 'This code should match the one in your browser. Allow it to edit this document for a day.';
    let settled = false;
    const finish = () => { if (settled) return; settled = true; pop.overlay.remove(); pairOffer = null; };
    const allow = popButton('allow', 'affirm', async event => {
      if (event?.isTrusted !== true) return;
      allow.disabled = later.disabled = true;
      let answer = null;
      try { answer = (await call('document.pair_confirm', {document: token, requestId: row.requestId, code: row.code}))?.structuredContent; } catch (_) {}
      if (answer?.outcome === 'confirmation_required') {
        words.textContent = answer.ownerApprovalId ? 'Approve it as the owner first; your browser shows how. Then choose Allow there.' : 'Now choose Allow on your browser.';
        allow.hidden = true; later.textContent = 'done'; later.disabled = false;
        globalThis._rapierPopArrange?.(pop.row);
        return;
      }
      words.textContent = answer?.message || 'That browser could not be allowed. Tell your assistant the code your browser shows.';
      allow.hidden = true; later.textContent = 'close'; later.disabled = false;
      globalThis._rapierPopArrange?.(pop.row);
    });
    const later = popButton('cancel', 'cancel', () => { pairDeclined.add(row.requestId); finish(); });
    pop.overlay.addEventListener('keydown', event => { if (event.key === 'Escape') { pairDeclined.add(row.requestId); finish(); } }, {signal: listeners.signal});
    pop.row.append(allow, later);
    pairOffer = pop.overlay;
    pop.show(code, words);
  }

  async function pair() {
    const pop = housePop('rapier-app-pair-title', 'Pair this browser', 'rapier-app-pairing');
    const lead = document.createElement('p');
    lead.textContent = 'Tell your assistant this code.';
    const code = document.createElement('p'), codeText = document.createElement('span');
    code.className = 'rapier-app-pair-code';
    code.setAttribute('aria-live', 'polite');
    codeText.textContent = '····';
    const copy = document.createElement('button'), svgNS = 'http://www.w3.org/2000/svg';
    copy.type = 'button'; copy.className = 'fence-copy'; copy.setAttribute('aria-label', 'copy the code'); copy.title = 'copy the code';
    copy.style.cssText = 'position:static;background:transparent;flex:none';
    const glyph = (name, child) => {
      const svg = document.createElementNS(svgNS, 'svg');
      for (const [key, value] of [['class', 'fence-copy__' + name], ['viewBox', '0 0 24 24'], ['fill', 'none'], ['stroke', 'currentColor'],
        ['stroke-width', '2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(key, value);
      svg.append(child); return svg;
    };
    const use = document.createElementNS(svgNS, 'use'), check = document.createElementNS(svgNS, 'polyline');
    use.setAttribute('href', '#i-copy'); check.setAttribute('points', '20 6 9 17 4 12');
    copy.append(glyph('copy', use), glyph('done', check));
    code.style.cssText = 'display:flex;align-items:center;gap:var(--space-2)';
    code.append(codeText, copy);
    const words = document.createElement('p');
    words.textContent = 'The page will guide you through approving this browser for a day. A code works once.';
    const ownerApproval = document.createElement('p'), ownerLink = document.createElement('a');
    ownerLink.textContent = 'Open browser approval';
    ownerLink.target = '_blank'; ownerLink.rel = 'noopener noreferrer';
    ownerApproval.append(ownerLink); ownerApproval.hidden = true;
    let open = true, deciding = false, poll = null, activeAt = Date.now(), codeEnds = 0, resting = false, wake = null;
    const close = () => { open = false; wake?.(); pop.overlay.remove(); pairDialog = null; pairEscape = null; setStatus('unpaired'); };
    const touched = () => { activeAt = Date.now(); if (resting) wake?.(); };
    const rest = ms => new Promise(resolve => { const timer = ms === null ? 0 : setTimeout(resolve, ms); wake = () => { clearTimeout(timer); wake = null; resolve(); }; });
    document.addEventListener('visibilitychange', () => { if (visible()) { touched(); wake?.(); } }, {signal: listeners.signal});
    pop.overlay.addEventListener('pointerdown', touched, {signal: listeners.signal});
    addEventListener('focus', touched, {signal: listeners.signal});
    const decide = async decision => {
      if (!open || deciding) return;
      deciding = true;
      allow.disabled = cancel.disabled = true;
      await poll;
      let value = null;
      try { value = (await call('document.pair_status', {document: pairedId, decision}))?.structuredContent; } catch (_) {}
      if (!open) return;
      if (decision === 'cancel') { close(); return; }
      if (value?.outcome === 'paired') { location.reload(); return; }
      deciding = false;
      allow.disabled = cancel.disabled = false;
      lead.textContent = 'Pairing could not finish. Try again.';
    };
    const allow = popButton('allow', 'affirm', () => { void decide('allow'); });
    const cancel = popButton('cancel', 'cancel', () => { void decide('cancel'); });
    const again = popButton('new code', 'affirm', () => { again.hidden = true; touched(); wake?.(); });
    let copiedTimer = 0;
    copy.addEventListener('click', async () => {
      touched();
      try { await navigator.clipboard.writeText(codeText.textContent); } catch (_) { getSelection()?.selectAllChildren(codeText); return; }
      copy.setAttribute('data-copied', ''); clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => copy.removeAttribute('data-copied'), 1500);
    }, {signal: listeners.signal});
    const offerCopy = offer => { copy.style.display = offer ? '' : 'none'; };
    const showCode = value => { codeText.textContent = value; offerCopy(/^[A-Z]{4}$/.test(value)); };
    allow.hidden = again.hidden = true; offerCopy(false);
    pop.row.append(allow, again, cancel);
    pairEscape = () => { void decide('cancel'); };
    pairDialog = pop.overlay;
    pop.show(lead, code, words, ownerApproval);
    document.body.prepend(pop.overlay);
    lock();
    let gone = false;
    while (open && !closed) {
      if (deciding) { await new Promise(resolve => setTimeout(resolve, 2000)); continue; }
      if (!visible()) { await rest(null); continue; }
      const delay = pairDelay(Date.now() - activeAt, gone);
      if (delay === null) {
        const left = codeEnds - Date.now();
        if (left > 0) { resting = true; await rest(left); resting = false; continue; }
        allow.hidden = true;
        showCode('');
        if (!gone) {
          lead.textContent = 'This code has expired.';
          words.hidden = false;
          words.textContent = 'Get a new code when you are ready to tell it to your assistant.';
        }
        if (again.hidden) { again.hidden = false; globalThis._rapierPopArrange?.(pop.row); }
        await rest(null);
        continue;
      }
      again.hidden = true;
      poll = call('document.pair_status', {document: pairedId}).then(result => result?.structuredContent).catch(() => null);
      const value = await poll;
      if (!open) return;
      if (deciding) continue;
      gone = value?.code === 'DOCUMENT_UNAVAILABLE';
      codeEnds = Date.now() + (value?.codeLeftMs || 0);
      ownerApproval.hidden = true; words.hidden = false;
      if (value?.outcome === 'owner_confirmation_required') {
        allow.hidden = true; offerCopy(false);
        lead.textContent = 'Approve this browser with Rapier.';
        words.textContent = 'Open the approval link in the browser where you connected Rapier. Return here once approved.';
        try {
          const url = new URL(value.owner_approval_url);
          if (url.origin === location.origin && url.pathname === '/editor/' + pairedId && /^\?pair=[a-f0-9]{64}$/.test(url.search) && !url.hash) {
            ownerLink.href = url.href; ownerApproval.hidden = false;
          }
        } catch (_) {}
      } else if (value?.outcome === 'confirmation_required') {
        offerCopy(false);
        lead.textContent = 'Allow this browser to edit the document?';
        words.textContent = 'This browser stays connected for a day. Disconnect agents in the document to stop agent access.';
        if (allow.hidden) {
          allow.hidden = false;
          globalThis._rapierPopArrange?.(pop.row);
          allow.focus({preventScroll: true});
        }
      } else if (value?.outcome === 'waiting' && /^[A-Z]{4}$/.test(value.pairingCode)) {
        allow.hidden = true;
        showCode(value.pairingCode);
        if (value.inChat === true) { offerCopy(false); lead.textContent = 'This code should match the one in the chat.'; words.hidden = true; }
        else {
          words.hidden = false;
          lead.textContent = 'Tell your assistant this code.';
          words.textContent = 'The page will guide you through approving this browser for a day. A code works once.';
        }
      }
      else if (value?.reason === 'busy') {
        allow.hidden = true;
        showCode('');
        lead.textContent = 'Pairing is busy. Try again in a minute.';
      }
      else if (gone) {
        allow.hidden = true;
        showCode('');
        lead.textContent = 'Rapier is not holding this document right now.';
        words.textContent = 'Ask your assistant to open it again. This page updates by itself.';
      }
      await rest(pairDelay(Date.now() - activeAt, gone) ?? 0);
    }
  }

  async function openExternalLink(url) {
    if (!object(capabilities.openLinks)) { window.open(String(url), '_blank', 'noopener,noreferrer'); return true; }
    try { await request('ui/open-link', {url: String(url)}); return true; }
    catch (_) { return false; }
  }

  const PLACE_IDLE_MS = 1000, PLACE_MIN_GAP_MS = 5000;
  const viewPlace = (() => {
    let pending = null, applied = null, restoredOnce = false, interrupted = false, restoring = false;
    let saveTimer = 0, lastSavedKey = '', lastSaveAt = 0, saving = null;
    let hasHostViewState = false, protocolDisabled = false, lastRestoredAt = 0, lastRestoredTop = 0;
    const validHash = value => typeof value === 'string' && /^[0-9a-z]{1,16}$/.test(value);
    const placeKey = place => JSON.stringify([place.doc, place.mode, place.top, place.caret || null]);
    const agentHasFocus = value => value?.viewIntent?.status === 'pending' || Boolean(value?.compare) ||
      ['pending', 'replaying'].includes(value?.collaboration?.drawingIntent?.status);
    const replacedSince = (saved, value) => Number.isSafeInteger(saved.r) && Array.isArray(value?.journal) &&
      value.journal.some(row => row?.operation === 'document.replace' && row.revision > saved.r);
    function parse(raw) {
      if (!object(raw) || raw.v !== 1 || typeof raw.doc !== 'string' || !raw.doc || raw.doc.length > 256) return null;
      if (raw.mode !== 'formatted' && raw.mode !== 'source') return null;
      if (!object(raw.top) || !Number.isSafeInteger(raw.top.i) || raw.top.i < 0 || !validHash(raw.top.h) ||
          typeof raw.top.d !== 'number' || !Number.isFinite(raw.top.d) || Math.abs(raw.top.d) > 1000000) return null;
      const top = {i: raw.top.i, h: raw.top.h, d: Math.round(raw.top.d),
        ...(validHash(raw.top.p) ? {p: raw.top.p} : {}),
        ...(validHash(raw.top.n) ? {n: raw.top.n} : {})};
      let caret = null;
      const maxChars = globalThis.RapierAgentCatalog?.MAX_TEXT_BYTES || 67108864;
      if (object(raw.caret) && Number.isSafeInteger(raw.caret.i) && raw.caret.i >= 0 && validHash(raw.caret.h) &&
          Number.isSafeInteger(raw.caret.o) && raw.caret.o >= 0 && raw.caret.o <= maxChars) {
        caret = {i: raw.caret.i, h: raw.caret.h, o: raw.caret.o};
      }
      return {v: 1, doc: raw.doc, ...(Number.isSafeInteger(raw.r) && raw.r >= 0 ? {r: raw.r} : {}), mode: raw.mode, top, ...(caret ? {caret} : {})};
    }
    function canWrite() {
      if (closed || pairedId || !initialized) return false;
      if (hasHostViewState) {
        return !protocolDisabled && capabilities.viewState.readOnly !== true &&
          Number.isFinite(capabilities.viewState.maxBytes) && capabilities.viewState.maxBytes > 0;
      }
      return typeof window.openai?.setWidgetState === 'function';
    }
    function init(initResult) {
      hasHostViewState = object(capabilities.viewState);
      if (hasHostViewState) {
        pending = parse(initResult?.hostContext?.viewState);
        if (object(context) && Object.hasOwn(initResult?.hostContext || {}, 'viewState')) context.viewState = initResult.hostContext.viewState;
      } else if (typeof window.openai?.setWidgetState === 'function' || object(window.openai?.widgetState?.privateContent)) {
        pending = parse(window.openai?.widgetState?.privateContent?.rapierPlace);
      } else {
        pending = null;
      }
    }
    function interrupt() { interrupted = true; pending = null; applied = null; }
    function reset() {
      interrupted = true; pending = null; applied = null; restoredOnce = true;
      lastSavedKey = ''; clearTimeout(saveTimer); saveTimer = 0;
    }
    function prepareRestore(value) {
      if (restoredOnce) return null;
      if (!hasHostViewState && !pending && !interrupted) {
        pending = parse(window.openai?.widgetState?.privateContent?.rapierPlace);
      }
      if (!pending || interrupted || pairedId || pending.doc !== value.documentId || replacedSince(pending, value) || agentHasFocus(value)) {
        pending = null; applied = null; restoredOnce = true;
        return null;
      }
      const target = pending;
      return () => {
        if (restoredOnce || interrupted || closed || !host?.viewPlace?.apply) return;
        restoredOnce = true;
        pending = null;
        restoring = true;
        try {
          applied = host.viewPlace.apply(target, {prepareLayout: () => { updateFrameLayout(); notifySize(); }});
          if (applied) { lastRestoredAt = Date.now(); lastRestoredTop = applied.scrollTop; }
        } finally { restoring = false; }
      };
    }
    function finishRestore() {
      restoredOnce = true;
      pending = null;
      const done = applied;
      applied = null;
      if (done && !interrupted && !closed && !agentHasFocus(base) && !agentHasFocus(incoming)) {
        restoring = true;
        try {
          if (done.caret) host?.viewPlace?.caret?.(done);
          lastRestoredAt = Date.now(); lastRestoredTop = done.scrollTop;
        } finally { restoring = false; }
      }
      const current = host?.viewPlace?.read?.();
      if (current && current.doc === base?.documentId) lastSavedKey = placeKey(current);
      return Boolean(done && !interrupted);
    }
    function save(immediate = false) {
      if (!base || closed || switching || restoring || !canWrite()) return Promise.resolve(false);
      if (saving) return saving;
      const place = host?.viewPlace?.read?.();
      if (!place || place.doc !== base.documentId) return Promise.resolve(false);
      const key = placeKey(place);
      if (key === lastSavedKey) return Promise.resolve(false);
      const gap = lastSaveAt ? Date.now() - lastSaveAt : PLACE_MIN_GAP_MS;
      if (gap < PLACE_MIN_GAP_MS) {
        if (!immediate && visible()) {
          clearTimeout(saveTimer);
          saveTimer = setTimeout(() => { saveTimer = 0; void save(false); }, PLACE_MIN_GAP_MS - gap);
        }
        return Promise.resolve(false);
      }
      const json = JSON.stringify(place);
      if (hasHostViewState) {
        if (new TextEncoder().encode(json).length > capabilities.viewState.maxBytes) return Promise.resolve(false);
        lastSaveAt = Date.now();
        saving = request('ui/set-view-state', {state: place}, 5000).then(() => {
          lastSavedKey = key;
          if (object(context)) context.viewState = place;
          return true;
        }).catch(error => {
          if (error?.code === -32601) protocolDisabled = true;
          else if (error?.code === -32602) lastSavedKey = key;
          return false;
        }).finally(() => { saving = null; });
        return saving;
      }
      const api = window.openai;
      if (typeof api?.setWidgetState !== 'function') return Promise.resolve(false);
      const state = object(api.widgetState) ? api.widgetState : {};
      const next = {...state, privateContent: {...(object(state.privateContent) ? state.privateContent : {}), rapierPlace: place}};
      lastSaveAt = Date.now();
      saving = Promise.resolve().then(() => api.setWidgetState(next)).then(() => {
        lastSavedKey = key;
        return true;
      }).catch(() => false).finally(() => { saving = null; });
      return saving;
    }
    function touch() {
      if (!base || closed || switching || restoring || !visible() || !canWrite()) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveTimer = 0; void save(false); }, PLACE_IDLE_MS);
    }
    function hide() {
      clearTimeout(saveTimer); saveTimer = 0;
      return save(true);
    }
    function mount() {
      const cap = {capture: true, passive: true, signal: listeners.signal};
      for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown', 'beforeinput', 'compositionstart'])
        window.addEventListener(type, interrupt, cap);
      document.addEventListener('scroll', event => {
        const id = event.target?.id;
        if (id !== 'editor-blocks' && id !== 'source-textarea') return;
        if (restoring) return;
        const top = event.target.scrollTop;
        if (applied && Math.abs(top - applied.scrollTop) <= 1) return;
        if (lastRestoredAt && Date.now() - lastRestoredAt < 300 && Math.abs(top - lastRestoredTop) <= 1) return;
        if (top > 0) interrupt();
        touch();
      }, cap);
      document.addEventListener('selectionchange', () => { if (!restoring && base) touch(); }, {signal: listeners.signal});
      for (const type of ['keyup', 'pointerup', 'click'])
        document.addEventListener(type, () => { if (!restoring && base) touch(); }, cap);
    }
    function close() { clearTimeout(saveTimer); saveTimer = 0; }
    return {parse, init, interrupt, reset, prepareRestore, finishRestore, touch, hide, save, mount, close};
  })();

  async function start() {
    mountUi();
    host = window.RapierAgentBrowser;
    if (!host) throw new Error('EDITOR_UNAVAILABLE');
    if (typeof viewPlace !== 'undefined') viewPlace.mount();
    if (!pairedId) window.addEventListener('message', message, {signal: listeners.signal});
    window.addEventListener('openai:set_globals', event => {
      if (Object.hasOwn(event.detail?.globals || {}, 'safeArea')) {
        updateContext({safeAreaInsets: event.detail.globals.safeArea?.insets || {}});
      }
    }, {signal: listeners.signal});
    updateSafeArea();
    const blockBeforeOpen = event => {
      if ((base || openedLocally !== null) && !switching) return;
      if (!base && status === 'converter' && !pairedId && !pairDialog && !switching && !closing && !closed &&
          !homeDialog && !fileDialog && ['keydown', 'beforeinput', 'cut', 'paste', 'drop'].includes(event.type) &&
          typeof _rapierJxlPart !== 'undefined' && _rapierJxlPart?.ownsInputTarget?.(event.target)) return;
      const own = notice.contains(event.target) || pairDialog?.contains(event.target) ||
        homeDialog?.overlay.contains(event.target) || fileDialog?.overlay.contains(event.target);
      if (event.type === 'keydown' && (event.key === 'Tab' ||
          (own && !event.ctrlKey && !event.metaKey && ['Enter', ' ', 'Escape'].includes(event.key)))) {
        if (event.key !== 'Escape' || !pairDialog?.contains(event.target)) return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.type === 'keydown' && event.key === 'Escape' && !event.repeat && !event.isComposing && pairEscape &&
          !homeDialog?.overlay.contains(event.target) && !fileDialog?.overlay.contains(event.target)) pairEscape();
    };
    for (const type of ['keydown', 'beforeinput', 'cut', 'paste', 'drop']) {
      window.addEventListener(type, blockBeforeOpen, {capture: true, signal: listeners.signal});
    }
    const options = {capture: true, signal: listeners.signal};
    for (const type of ['pointerdown', 'keydown', 'beforeinput', 'compositionend']) document.addEventListener(type, recordEditorActivity, options);
    document.addEventListener('beforeinput', event => { if (event.isTrusted) humanEdit(); }, options);
    const composeIdle = () => { clearTimeout(composeTimer); composeTimer = setTimeout(() => { if (composing) { composing = false; humanEdit(); } }, COMPOSING_IDLE_MS); };
    document.addEventListener('compositionstart', event => { if (event.isTrusted) { composing = true; composeIdle(); humanEdit(); } }, options);
    document.addEventListener('compositionupdate', event => { if (event.isTrusted && composing) composeIdle(); }, options);
    document.addEventListener('compositionend', event => { if (event.isTrusted) { clearTimeout(composeTimer); composing = false; humanEdit(); } }, options);
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'touchstart', 'keydown', 'beforeinput', 'focus'])
      window.addEventListener(type, event => { if (event.isTrusted) sign(); }, {capture: true, passive: true, signal: listeners.signal});
    document.addEventListener('visibilitychange', () => {
      if (visible()) sign(); else if (listening) look();
      contextChanged();
      if (visible() && liveNotice?.pairing === true) lookForPairing();
      if (visible()) quietSyncs = 0;
      if (visible()) schedule(0);
      else { keepTyped(true); cancelEditorRequests('editor_unavailable', {waitingOnly: true}); pauseMaterial(); cancelExport('editor_unavailable'); clearTimeout(timer); if (typeof viewPlace !== 'undefined') void viewPlace.hide(); void publishHumanContext(true); void flush(); void saveToLibrary(true).then(() => publishModelContext()); }
    }, {signal: listeners.signal});
    document.addEventListener('rapier:live-changed', event => heardNotice(event.detail), {signal: listeners.signal});
    document.addEventListener('rapier:live-alive', () => { checkSentAt = 0; }, {signal: listeners.signal});
    document.addEventListener('rapier:live-asked', event => void askedFromPage(event.detail), {signal: listeners.signal});
    document.addEventListener('rapier:live-state', event => {
      const value = event.detail;
      if (value?.documentId && value.documentId !== base?.documentId) return;
      const healthy = value?.state === 'live' || value?.state === 'syncing';
      keepLiveCopy();
      const key = value?.active && value.ready && healthy ? value.client + ':' + value.documentId : '';
      const wasReady = !!liveReady;
      if (key && key !== liveReady && base && value.documentId === base.documentId) {
        liveReady = key; checkSentAt = 0; contextChanged();
      } else if (!key) liveReady = '';
      if (value?.state === 'stopped' && value.error === 'document_forgotten' && base && value.documentId === base.documentId && token &&
          editorKeyFor(token) && !restoring && restoredFor !== base.documentId + ':' + base.revision) {
        void Promise.resolve(window.Rapier.live.leave?.()).catch(() => {}).then(() => restoreCopy());
        return;
      }
      if (base && value?.documentId === base.documentId && liveBindings.has(token)) {
        const delay = joinedLive() ? liveFallbackDelay() : wasReady || value.error === 'generation_unavailable' && !value.joining ? 0 : Infinity;
        if (!failures && Number.isFinite(delay)) scheduleBy(delay);
      }
    }, {signal: listeners.signal});
    window.addEventListener('pagehide', () => {
      keepTyped(true); tellLastWords(); sendLastWords(); sayGone();
      if (typeof viewPlace !== 'undefined') void viewPlace.hide();
      cancelEditorRequests('editor_unavailable', {forget: true});
      cancelMaterial('editor_unavailable', {forget: true});
      cancelExport('editor_unavailable');
    }, {signal: listeners.signal});
    window.addEventListener('beforeunload', event => { if (dirty || blockDirty() || joinedLive()?.pending > 0 || flight || strandedDrafts.some(draft => !draft.key) || fileDirty() || uploadRunning || fileHydrations.size) { event.preventDefault(); event.returnValue = ''; } }, {signal: listeners.signal});
    if (pairedId) document.addEventListener('input', noteTyped, {capture: true, passive: true, signal: listeners.signal});
    unsubscribe = host.subscribe(event => { if (event?.actor === 'human') humanEdit(); });
    unsubscribeContext = host.subscribeContext(contextChanged);
    observer = new ResizeObserver(rows => { if (rows.some(row => row.target.id === 'compare-content')) comparisonDrawn(); else notifySize(); });
    observer.observe(document.documentElement);
    new MutationObserver(() => { if (document.documentElement.dataset.compare === 'on') void _rapierPartReady('compare', 'Compare').then(ready => {
      const content = ready && !closed && document.getElementById('compare-content'); if (content) observer.observe(content); }); })
      .observe(document.documentElement, {attributes: true, attributeFilter: ['data-compare']});
    await connect();
    if (host.ready) await host.ready;
  }

  function documentOpening() {
    if (closed || status === 'unsupported') return false;
    if (switching || openingSwitch || deferredOpen || fileHydrations.size) return true;
    if (base || status === 'converter' && !incoming && !latestOpenSequence) return false;
    return !!pairedId || initialized || window.parent !== window && openedLocally === null;
  }

  const documentAwaited = () => openedLocally === null && documentOpening();

  window.RapierMcpApp = Object.freeze({
    documentOpening, documentAwaited,
    flush, retry, invoke, invokeComment, sendMessage, openDocument, saveCurrent, closeComparison, requestDisplayMode, exportFile, saveFile, importFile, uploadCurrent, showHome, askAboutSelection, openExternalLink, disconnectAgents, forgetHere, shareDocument, stoppedHere,
    keepAside: row => pairedId ? keepAside(row) : null,
    hostOrigin: () => closed ? null : origin,
    get closed() { return closed; },
    get documentId() { return base?.documentId || null; },
    get status() { return Object.freeze({state: status, documentId: base?.documentId || null, revision: base?.revision ?? null, version,
      dirty: dirty || blockDirty() || !!(joinedLive()?.pending > 0) || !!flight || fileDirty(),
      file: activeFile() ? Object.freeze({name: activeFile().file.name, writable: activeFile().resource.writable,
        saved: !fileDirty(), issue: activeFile().issue}) : null,
      agentsDisconnected: withheld, switching, forgotten: !!documentForgotten,
      ask: base?.askIntent ? Object.freeze({id: base.askIntent.id, question: base.askIntent.question}) : null, messagesQueued: base?.messagesQueued || 0, canDownload: object(capabilities.downloadFile), canImport: canImport(), canUpload: canUpload(),
      failure: lastFailure ? Object.freeze({...lastFailure}) : null}); }
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void start().catch(failed); }, {once: true});
  else void start().catch(failed);
})();
