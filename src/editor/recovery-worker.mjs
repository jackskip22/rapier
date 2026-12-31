// SPDX-License-Identifier: AGPL-3.0-only
import {createWorkerExecution} from '../shell/worker-execution.mjs';
import {prepareLedgerAsync, readLedger, historyEnvelope, ledgerWithStart, textRoot} from '../kit/ledger/format.mjs';
import {jsonPartsKnown, jsonTextAt, ownTable, plainPrototype} from '../kit/ledger/data.mjs';
import {_rapierRecoveryBomManifest, _rapierRecoveryEncodingManifest, _rapierRecoveryStamp} from './recovery-policy.mjs';
import {compactRecoveryLedger, recoveryHistoryDigest, recoveryHistoryDigestAsync, recoveryHeaderIntegrity, recoveryHeaderMatches, recoveryBodyParts,
  recoveryRecord, readRecoveryBody, parseRecoveryBody} from './recovery-storage.mjs';
export {recoveryHistoryDigest, recoveryHistoryDigestAsync, recoveryHeaderIntegrity, recoveryHeaderMatches, recoveryBodyParts,
  recoveryRecord, readRecoveryBody, parseRecoveryBody};

const abort = () => Object.assign(new Error('Canceled'), {name: 'AbortError'});
let turns = null;
const waiting = [];
const nextTurn = () => new Promise(resolve => {
  if (!turns) {
    turns = new MessageChannel();
    turns.port1.onmessage = () => { waiting.shift()?.(); if (!waiting.length) turns.port1.unref?.(); };
  }
  waiting.push(resolve); turns.port1.ref?.(); turns.port2.postMessage(0);
});
const freeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freeze(child);
  return Object.freeze(value);
};
const settled = new WeakSet();
const copies = new WeakMap();
function packet(value) {
  const strings = [], active = new Set(), local = new WeakMap();
  let streamed = 0;
  const pathOf = at => { const path = []; for (; at; at = at.up) path.unshift(at.key); return path; };
  let fixed = true;
  const copy = (value, at) => {
    fixed = true;
    if (typeof value === 'function' || typeof value === 'symbol') throw new TypeError('Recovery needs plain data');
    if (typeof value === 'string' && value.length > 65536) { streamed++; strings.push({path: pathOf(at), value}); fixed = false; return null; }
    if (value === null || typeof value !== 'object') return value;
    if (settled.has(value) && Object.isFrozen(value)) return value;
    const held = copies.get(value);
    if (held) return held;
    if (active.has(value)) throw new TypeError('Recovery contains a cycle');
    if (!Array.isArray(value) && !plainPrototype(Object.getPrototypeOf(value))) throw new TypeError('Recovery needs plain data');
    const prior = local.get(value);
    if (prior) { if (prior.streamed) streamed++; fixed = prior.fixed; return prior.value; }
    active.add(value);
    const out = Array.isArray(value) ? new Array(value.length) : {}, descriptors = Object.getOwnPropertyDescriptors(value), before = streamed;
    let deep = Object.isFrozen(value);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (Array.isArray(value) && key === 'length') continue;
      const field = descriptors[key];
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) || !field.enumerable || !Object.hasOwn(field, 'value'))
        throw new TypeError('Recovery needs plain data');
      out[key] = copy(field.value, {up: at, key});
      deep &&= fixed;
    }
    const hasStreams = streamed !== before;
    if (!hasStreams) settled.add(out);
    if (deep) { Object.freeze(out); copies.set(value, out); }
    local.set(value, {value: out, streamed: hasStreams, fixed: deep});
    active.delete(value); fixed = deep; return out;
  };
  return {value: copy(value, null), strings};
}
export function recoveryRow(...values) {
  if (values.some(value => typeof value !== 'number' && typeof value !== 'string')) throw new TypeError('Recovery needs plain data');
  const row = Object.freeze(values);
  settled.add(row);
  return row;
}
export function recoveryRows(rows) {
  const list = Object.freeze(Array.from(rows));
  if (!list.every(row => settled.has(row))) throw new TypeError('Recovery needs plain data');
  settled.add(list);
  return list;
}
const facts = new WeakMap();
export function tableFact(table, key, make) {
  if (!settled.has(table)) return make();
  let known = facts.get(table);
  if (!known) facts.set(table, known = new Map());
  if (!known.has(key)) known.set(key, make());
  return known.get(key);
}
function place(value, path, text) {
  if (!path.length) return text;
  let parent = value;
  for (const key of path.slice(0, -1)) parent = parent[key];
  parent[path.at(-1)] = text;
  return value;
}
function captured(value) {
  const packed = packet(value);
  let result = packed.value;
  for (const row of packed.strings) result = place(result, row.path, row.value);
  return freeze(result);
}
function receiver() {
  let value, path = null, text = '';
  return data => {
    if (data.operation === 'begin') value = data.value;
    else if (data.operation === 'string') { path = data.path; text = ''; }
    else if (data.operation === 'part') text += data.text;
    else if (data.operation === 'end-string') { value = place(value, path, text); text = ''; path = null; }
    return data.operation === 'finish' ? {value} : null;
  };
}
function* textParts(value) { for (let at = 0; at < value.length; at += 65536) yield value.slice(at, at + 65536); }
function* sourceParts(source) { for (const part of source.parts()) yield* textParts(part); }
async function sendPacket(port, packed, current = () => true) {
  if (!current()) return;
  port.postMessage({operation: 'begin', value: packed.value});
  let turn = performance.now();
  for (const {path, value, parts} of packed.strings) {
    port.postMessage({operation: 'string', path});
    let text = '';
    for (const part of parts || textParts(value)) {
      if (!current()) return;
      text += part;
      if (text.length < 65536) continue;
      port.postMessage({operation: 'part', text}); text = '';
      if (performance.now() - turn >= 4) { await nextTurn(); turn = performance.now(); }
    }
    if (!current()) return;
    if (text) port.postMessage({operation: 'part', text});
    port.postMessage({operation: 'end-string'});
  }
  if (current()) port.postMessage({operation: 'finish'});
}
const integrityFromRoot = root => {
  const [chars, fnv, adler] = root.split(':');
  return {chars: Number(chars), fnv, adler};
};
const integrityOf = text => integrityFromRoot(textRoot(text));
async function integrityParts(parts, signal) {
  let chars = 0, fnv = 0x811c9dc5, a = 1, b = 0, turn = performance.now();
  for (const text of parts) {
    signal?.throwIfAborted();
    chars += text.length;
    for (let at = 0; at < text.length;) {
      const end = Math.min(text.length, at + 4096);
      for (; at < end; at++) { const code = text.charCodeAt(at); fnv = Math.imul(fnv ^ code, 16777619); a += code; b += a; }
      a %= 65521; b %= 65521;
    }
    if (performance.now() - turn >= 4) { await nextTurn(); turn = performance.now(); }
  }
  signal?.throwIfAborted();
  return {chars, fnv: (fnv >>> 0).toString(36), adler: (((b << 16) | a) >>> 0).toString(36)};
}
async function recoveryBlob(text, ledger, signal) {
  const chunks = [];
  let pending = '', turn = performance.now();
  for (const part of recoveryBodyParts(text, null, ledger)) {
    signal?.throwIfAborted(); pending += part;
    if (pending.length >= 65536) { chunks.push(new Blob([pending])); pending = ''; }
    if (performance.now() - turn >= 4) { await nextTurn(); turn = performance.now(); }
  }
  signal?.throwIfAborted();
  if (pending) chunks.push(new Blob([pending]));
  const body = new Blob(chunks, {type: 'application/json'});
  signal?.throwIfAborted(); return body;
}
const frozenRecords = new WeakSet(), recordTexts = new WeakMap();
const height = value => value && typeof value === 'object' ? 1 + Math.max(0, ...Object.values(value).map(height)) : 0;
const recordText = (value, depth) => {
  if (!frozenRecords.has(value)) return undefined;
  let held = recordTexts.get(value);
  if (!held) { held = {text: jsonTextAt(value, 0), height: height(value)}; recordTexts.set(value, held); }
  return depth + held.height <= 65 ? held.text : undefined;
};
async function preparation(core, state, signal, reuseLedger = false) {
  signal?.throwIfAborted();
  if ((state.needLedger || state.undo) && !core.ledger) {
    if (core.input.carriedLedger) {
      core.ledger = readLedger(core.input.carriedLedger, core.input.text, core.input.metadata).ledger;
      core.integrity ||= await integrityParts(textParts(core.input.text), signal);
    } else {
      let turn = performance.now();
      const prepared = await prepareLedgerAsync(core.input, {signal, yield: () => {
        if (performance.now() - turn < 4) return;
        return nextTurn().then(() => { turn = performance.now(); });
      }});
      core.ledger = prepared.ledger; core.integrity = integrityFromRoot(prepared.contentRoot);
      core.utf8Bytes = prepared.utf8Bytes;
    }
  }
  if (core.ledger && !Object.hasOwn(core.ledger.start, 'text') &&
      (state.needLedger && !reuseLedger || (state.undo || state.snapshot || state.needBody) && !core.historyDigest))
    core.ledger = ledgerWithStart(core.ledger, core.input.text);
  core.integrity ||= await integrityParts(textParts(core.input.text), signal);
  const ledger = state.needLedger ? core.ledger : null, integrity = core.integrity;
  if (state.undo) ownTable(state.undo.segmentIdentity);
  const undo = state.undo ? {...state.undo, ledger: core.input.records} : null;
  if (undo) delete undo.integrity;
  const undoIntegrity = undo ? await integrityParts(jsonPartsKnown(undo, recordText), signal) : null;
  if ((undo || state.needBody) && !core.historyDigest) core.historyDigest = await recoveryHistoryDigestAsync(historyEnvelope(core.ledger), {signal});
  if (state.snapshot && !core.historyDigest) core.historyDigest = await recoveryHistoryDigestAsync(historyEnvelope(ledger), {signal});
  const historyDigest = undo || state.needBody ? core.historyDigest : null;
  const seenIntegrity = typeof state.seenText === 'string'
    ? state.seenText === core.input.text ? integrity : await integrityParts(textParts(state.seenText), signal) : null;
  const snapshot = state.snapshot ? {...state.snapshot, integrity,
    historyDigest: core.historyDigest,
    bomIntegrity: integrityOf(_rapierRecoveryBomManifest({...state.snapshot, integrity})),
    ...(state.snapshot.encoding !== undefined ? {encodingIntegrity: integrityOf(_rapierRecoveryEncodingManifest({...state.snapshot, integrity}))} : {}),
    sourceRootId: ledger?.head?.root, checkpointId: String(core.input.documentAuthority || 'document') + ':' +
      Number(core.input.revision || 0).toString(36) + ':' + String(ledger?.head?.root || '')} : null;
  if (snapshot && snapshot.sourceRootId === undefined) delete snapshot.sourceRootId;
  signal?.throwIfAborted();
  return {ledger, integrity, undoIntegrity, historyDigest, seenIntegrity, snapshotHeader: snapshot,
    ...(state.needBody ? {body: await recoveryBlob(core.input.text, ledger, signal)} : {}),
    encoded: null, parts: snapshot ? recoveryBodyParts(core.input.text, null, ledger) : null};
}
const databases = new Map();
function recoveryDatabase(idb, {name, version}) {
  if (databases.has(name)) return databases.get(name);
  const opening = new Promise((resolve, reject) => {
    const request = idb.open(name, version);
    request.onupgradeneeded = () => request.transaction.abort();
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { try { db.close(); } catch (_) {} databases.delete(name); };
      resolve(db);
    };
    request.onerror = () => { databases.delete(name); reject(request.error || new Error('IndexedDB unavailable')); };
  });
  databases.set(name, opening);
  return opening;
}
function storeRecords(text, write, db, signal, records = null) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let tx;
    try { tx = db.transaction(write.stores, 'readwrite', {durability: write.durability}); }
    catch (_) { tx = db.transaction(write.stores, 'readwrite'); }
    const cancel = () => { try { tx.abort(); } catch (_) {} };
    const finish = (error, value) => {
      signal?.removeEventListener('abort', cancel);
      if (error) reject(error); else resolve(value);
    };
    signal?.addEventListener('abort', cancel, {once: true});
    const current = tx.objectStore('meta').get(write.docId);
    current.onsuccess = () => {
      if (write.base != null && _rapierRecoveryStamp(current.result) !== write.base) { finish(null, true); tx.abort(); return; }
      try {
        let body = null, bodyUndo = null, bodyLedger = null;
        const expandedUndo = new WeakMap();
        for (const row of write.records) {
          let value = row.value;
          if (value?.undo) ownTable(value.undo.segmentIdentity);
          if (row.undoRecords === true) {
            if (!Array.isArray(records) || !value.undo || value.undo.ledger !== null) throw new Error('Recovery records are not this revision\'s');
            let undo = expandedUndo.get(value.undo);
            if (!undo) { undo = {...value.undo, ledger: records}; expandedUndo.set(value.undo, undo); }
            value = {...value, undo};
          }
          if (row.text || Object.hasOwn(value, 'canonicalText')) {
            const undo = value.undo || null, ledger = value.ledger || null;
            value = recoveryRecord(value, row.text ? text : value.canonicalText, undo, ledger,
              row.text && body && undo === bodyUndo && ledger === bodyLedger ? body : null, recordText);
            if (row.text) { body = value.body; bodyUndo = undo; bodyLedger = ledger; }
          }
          tx.objectStore(row.store).put(value);
        }
      } catch (error) { try { tx.abort(); } catch (_) {} finish(error); }
    };
    tx.oncomplete = () => finish(null, false);
    tx.onerror = tx.onabort = () => finish(signal?.aborted ? signal.reason : tx.error || new Error('IndexedDB transaction failed'));
  });
}
export function installRecoveryWorker(scope) {
  const receiving = new Map(), running = new Map(), revisions = new Map();
  scope.onmessage = ({data}) => {
    try {
      if (data.operation === 'cancel') { receiving.delete(data.id); running.get(data.id)?.abort(); return; }
      if (data.operation === 'release') { revisions.delete(data.revisionId); return; }
      if (data.operation === 'begin') receiving.set(data.id, receiver());
      const receive = receiving.get(data.id);
      if (!receive) return;
      const complete = receive(data);
      if (!complete) return;
      receiving.delete(data.id);
      const controller = new AbortController(); running.set(data.id, controller);
      const current = () => running.get(data.id) === controller && !controller.signal.aborted;
      const port = {postMessage: message => { if (current()) scope.postMessage({id: data.id, ...message}); }};
      let core;
      void (async () => {
        const request = complete.value;
        core = revisions.get(request.revisionId);
        if (!core) {
          if (!request.core) throw new Error('Recovery revision expired');
          let input = request.core;
          if (request.recordsFrom !== undefined) {
            const base = revisions.get(request.baseRevisionId)?.input, from = request.recordsFrom;
            if (!base) throw Object.assign(new Error('Recovery base expired'), {code: 'recovery_base_expired'});
            if (base.documentAuthority !== input.documentAuthority || !Array.isArray(base.records) || !Array.isArray(input.records) ||
                !Number.isSafeInteger(from) || from < 1 || from > base.records.length) throw new Error('Recovery delta is invalid');
            input = {...input, records: base.records.slice(0, from).concat(input.records)};
          }
          if (request.textChange) {
            const base = revisions.get(request.baseRevisionId)?.input;
            if (!base) throw Object.assign(new Error('Recovery base expired'), {code: 'recovery_base_expired'});
            const {start, removed, inserted} = request.textChange;
            if (base.documentAuthority !== input.documentAuthority || typeof base.text !== 'string' ||
                !Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(removed) || removed < 0 ||
                start + removed > base.text.length || typeof inserted !== 'string' || input.text !== null)
              throw new Error('Recovery delta is invalid');
            input = {...input, text: base.text.slice(0, start) + inserted + base.text.slice(start + removed)};
          }
          if (Array.isArray(input.records)) {
            freeze(input.records);
            for (const record of input.records) if (record && typeof record === 'object') frozenRecords.add(record);
          }
          core = {input, ledger: null, integrity: null};
        }
        if (request.write) {
          if (!scope.indexedDB) throw new Error('IndexedDB unavailable');
          const newer = await storeRecords(core.input.text, request.write, await recoveryDatabase(scope.indexedDB, request.write.db), controller.signal,
            core.input.records);
          await sendPacket(port, packet({newer}), current);
          if (current()) revisions.set(request.revisionId, core);
          return;
        }
        const state = request.state.seenCurrent ? {...request.state, seenText: core.input.text} : request.state;
        const result = await preparation(core, state, controller.signal, request.reuseLedger === true);
        const {parts, body, ...value} = result;
        if (value.ledger && request.reuseLedger) { value.ledger = null; value.reusedLedger = true; }
        const packed = packet(value);
        if (body) packed.value.body = body;
        if (parts) packed.strings.push({path: ['encoded'], parts});
        await sendPacket(port, packed, current);
        if (current()) revisions.set(request.revisionId, core);
      })().catch(error => port.postMessage({error: error.message, code: error.code, name: error.name}))
        .finally(() => {
          if (core?.ledger) {
            core.ledger = compactRecoveryLedger(core.ledger);
            if (core.input.carriedLedger) core.input = {...core.input, carriedLedger: null};
          }
          if (running.get(data.id) === controller) running.delete(data.id);
        });
    } catch (error) { receiving.delete(data.id); scope.postMessage({id: data.id, error: error.message, code: error.code, name: error.name}); }
  };
  scope.postMessage({ready: true});
  return () => { for (const job of running.values()) job.abort(); receiving.clear(); revisions.clear(); };
}

const prepared = new WeakMap(), captures = new WeakMap(), revisions = new WeakMap();
let revisionSequence = 0;
export function captureRecoveryRevision(input, baseToken = null, source = null) {
  const value = captured(input), base = baseToken == null ? null : revisions.get(baseToken);
  if (baseToken != null && !base) throw new Error('Recovery capture is not owned');
  if (source !== null && (value.text !== null || !Object.isFrozen(source) || !Number.isSafeInteger(source.length) ||
      typeof source.read !== 'function' || typeof source.parts !== 'function' || typeof source.changeFrom !== 'function'))
    throw new TypeError('Recovery source is not a view');
  const token = Object.freeze({});
  const deltaBase = base?.input && (base.remote || base.preparing > 0) && base.input.documentAuthority === value.documentAuthority
    ? {entry: base, release: retainRecoveryRevision(baseToken)} : null;
  revisions.set(token, {input: value, source, id: ++revisionSequence, lifetime: 0, users: 0, preparing: 0, base: deltaBase,
    remote: null, ledger: null, local: null, chain: Promise.resolve()});
  return token;
}
function dropInput(entry) { entry.input = null; entry.source = null; }
const revisionText = entry => typeof entry.input.text === 'string' ? entry.input.text : entry.source.read();
const revisionLength = entry => typeof entry.input.text === 'string' ? entry.input.text.length : entry.source.length;
const revisionInput = entry => typeof entry.input.text === 'string' ? entry.input : {...entry.input, text: entry.source.read()};
function releaseBase(entry) {
  const base = entry.base; entry.base = null; base?.release();
}
function releaseRemote(entry) {
  if (entry.remote) {
    try { entry.remote.worker.postMessage({operation: 'release', revisionId: entry.id}); } catch (_) {}
  }
  entry.remote = null; entry.ledger = null; entry.local = null;
  releaseBase(entry);
}
export function retireRecoveryRevision(token) {
  const entry = revisions.get(token);
  if (!entry) return;
  revisions.delete(token); entry.retiring = true;
  if (!entry.users) { releaseRemote(entry); entry.lifetime++; dropInput(entry); }
}
export function retainRecoveryRevision(token) {
  const entry = revisions.get(token);
  if (!entry) throw new Error('Recovery capture is not owned');
  entry.users++;
  let held = true;
  return () => {
    if (!held) return;
    held = false; entry.users--;
    if (!entry.users && entry.retiring) { releaseRemote(entry); entry.lifetime++; dropInput(entry); }
  };
}
function keep(value, entry, state) {
  freeze(value);
  const proof = {entry, lifetime: entry.lifetime};
  if (value.ledger) prepared.set(value.ledger, {...proof,
    filename: entry.input.metadata.filename, docKind: entry.input.metadata.docKind});
  captures.set(value, {...proof, seenText: state.seenText, snapshot: state.snapshot});
  return value;
}
const alive = held => !!held && held.lifetime === held.entry.lifetime;
export function preparedLedger(ledger, text, metadata) {
  const held = prepared.get(ledger);
  return alive(held) && held.entry.input.text === text && held.filename === metadata.filename && held.docKind === metadata.docKind;
}
export function preparedIntegrity(value, text) {
  const held = captures.get(value);
  if (!alive(held)) return null;
  return held.entry.input.text === text ? value.integrity : held.seenText === text ? value.seenIntegrity : null;
}
export function preparedRecoveryBody(value, text, ledger, metadata) {
  const held = captures.get(value), input = held?.entry.input;
  if (!alive(held) || !input || value.ledger !== ledger || !(value.body instanceof Blob) || input.text !== text ||
      input.metadata.filename !== metadata?.filename || input.metadata.docKind !== metadata?.docKind) return null;
  return value.body;
}
export function preparedSnapshot(value, text, ledger, state, docId) {
  const held = captures.get(value);
  if (!alive(held) || !held.snapshot || held.entry.input.text !== text || value.ledger !== ledger || held.snapshot.docId !== docId) return null;
  const keys = new Set(['docId', 'ts', ...Object.keys(state)]);
  if (!Number.isFinite(held.snapshot.ts) || Object.keys(held.snapshot).some(key => !keys.has(key))) return null;
  for (const [key, field] of Object.entries(state)) {
    if (field && typeof field === 'object' ? JSON.stringify(field) !== JSON.stringify(held.snapshot[key]) : field !== held.snapshot[key]) return null;
  }
  return value.encoded;
}

const RECOVERY_TIMEOUT_MS = 120000;
let client = null, sequence = 0;
async function sharedWorker(workerSource) {
  if (typeof workerSource !== 'function') throw new Error('Recovery execution is unavailable');
  if (client?.source === workerSource && client.constructor === globalThis.Worker) return client.ready;
  const owner = {source: workerSource, constructor: globalThis.Worker, jobs: new Map(), worker: null};
  client = owner;
  owner.stop = error => {
    if (client === owner) client = null;
    if (owner.worker) { owner.worker.onmessage = owner.worker.onerror = owner.worker.onmessageerror = null; owner.worker.terminate(); }
    for (const job of owner.jobs.values()) job.finish(error);
  };
  owner.ready = (async () => {
    owner.worker = createWorkerExecution({source: workerSource, name: 'rapier-recovery',
      install: installRecoveryWorker, scope: {indexedDB: globalThis.indexedDB}});
    owner.worker.onmessage = ({data}) => {
      const job = owner.jobs.get(data?.id);
      if (!job) return;
      try {
        if (Object.hasOwn(data, 'error')) { job.finish(Object.assign(new Error(data.error), {code: data.code, name: data.name || 'Error'})); return; }
        const complete = job.receive(data);
        if (complete) job.finish(null, complete.value);
      } catch (error) { job.finish(error); }
    };
    owner.worker.onerror = event => { event.preventDefault?.(); owner.stop(new Error(event.message || 'Recovery worker stopped')); };
    owner.worker.onmessageerror = () => owner.stop(new Error('Recovery worker returned unreadable data'));
    await owner.worker.ready;
    return owner;
  })().catch(error => { owner.stop(error); throw error; });
  return owner.ready;
}
async function prepareEntry(entry, state, {workerSource, signal} = {}) {
  signal?.throwIfAborted();
  if (typeof document === 'undefined') {
    const core = entry.local || {input: revisionInput(entry), ledger: null, integrity: null};
    const {parts, ...value} = await preparation(core, state.seenCurrent ? {...state, seenText: core.input.text} : state, signal);
    if (parts) {
      let encoded = '', turn = performance.now();
      for (const part of parts) {
        signal?.throwIfAborted(); encoded += part;
        if (performance.now() - turn >= 4) { await nextTurn(); turn = performance.now(); }
      }
      value.encoded = encoded;
    }
    signal?.throwIfAborted(); entry.local = core; releaseBase(entry);
    return keep(value, entry, state);
  }
  if (entry.base && !entry.base.entry.remote) { await entry.base.entry.chain; signal?.throwIfAborted(); }
  const owner = await sharedWorker(workerSource);
  signal?.throwIfAborted();
  const reuse = entry.remote === owner;
  const value = await ask(owner, entry, reuse, {reuseLedger: reuse && !!entry.ledger, state}, signal);
  signal?.throwIfAborted();
  if (value.reusedLedger) {
    if (!entry.ledger || !reuse) throw new Error('Recovery ledger expired');
    value.ledger = entry.ledger; delete value.reusedLedger;
  } else if (value.ledger) entry.ledger = value.ledger;
  return keep(value, entry, state);
}
function textChange(before, after) {
  const limit = Math.min(before.length, after.length);
  let start = 0, end = 0;
  for (const step of [65536, 1024, 1])
    while (start + step <= limit && before.slice(start, start + step) === after.slice(start, start + step)) start += step;
  for (const step of [65536, 1024, 1])
    while (end + step <= limit - start && before.slice(before.length - end - step, before.length - end) === after.slice(after.length - end - step, after.length - end)) end += step;
  return {start, removed: before.length - start - end, inserted: after.slice(start, after.length - end)};
}
async function ask(owner, entry, reuse, request, signal, full = false) {
  const id = ++sequence;
  const base = !reuse && !full && entry.base?.entry.remote === owner ? entry.base.entry : null;
  const change = !base?.input ? null : base.source && entry.source ? entry.source.changeFrom(base.source)
    : textChange(revisionText(base), revisionText(entry));
  const delta = change && change.inserted.length < revisionLength(entry);
  const records = entry.input.records, baseRecords = base?.input?.records;
  let recordsFrom = 0;
  if (Array.isArray(records) && Array.isArray(baseRecords) && base.input.documentAuthority === entry.input.documentAuthority)
    while (recordsFrom < records.length && recordsFrom < baseRecords.length && records[recordsFrom] === baseRecords[recordsFrom]) recordsFrom++;
  const recordDelta = recordsFrom > 0;
  const state = request.state?.seenCurrent === true || (typeof entry.input.text === 'string' && request.state?.seenText === entry.input.text)
    ? {...request.state, seenText: null, seenCurrent: true} : request.state;
  const streamed = !reuse && !delta && typeof entry.input.text !== 'string';
  const core = reuse ? null : {...entry.input, ...(delta || streamed ? {text: null} : {}), ...(recordDelta ? {records: records.slice(recordsFrom)} : {})};
  const packed = packet({revisionId: entry.id, core, ...request, ...(state ? {state} : {}),
    ...(delta || recordDelta ? {baseRevisionId: base.id} : {}), ...(delta ? {textChange: change} : {}), ...(recordDelta ? {recordsFrom} : {})});
  if (streamed) packed.strings.push({path: ['core', 'text'], parts: sourceParts(entry.source)});
  const value = await new Promise((resolve, reject) => {
    let settled = false, timer = 0;
    const cancel = () => finish(abort());
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel); owner.jobs.delete(id);
      if (error) {
        try {
          owner.worker.postMessage({id, operation: 'cancel'});
          if (!reuse) owner.worker.postMessage({operation: 'release', revisionId: entry.id});
        } catch (_) {}
        reject(error);
      }
      else resolve(value);
    };
    timer = setTimeout(() => finish(new Error('Recovery preparation took too long')), RECOVERY_TIMEOUT_MS);
    owner.jobs.set(id, {receive: receiver(), finish});
    signal?.addEventListener('abort', cancel, {once: true});
    if (signal?.aborted) { cancel(); return; }
    const port = {postMessage: message => owner.worker.postMessage({id, ...message})};
    void sendPacket(port, packed, () => !settled).catch(error => finish(error));
  }).catch(error => {
    if ((delta || recordDelta) && error.code === 'recovery_base_expired') return ask(owner, entry, false, request, signal, true);
    throw error;
  });
  entry.remote = owner;
  releaseBase(entry);
  return value;
}
export async function writeRecoveryRecords(prepared, write, {workerSource, signal, db} = {}) {
  const held = captures.get(prepared);
  if (!alive(held) || !held.entry.input) throw new Error('Recovery capture is not owned');
  const {entry} = held;
  if (typeof document === 'undefined') return storeRecords(revisionText(entry), write, db, signal);
  const records = entry.input.records;
  const own = ledger => Array.isArray(ledger) && Array.isArray(records) && ledger.length === records.length &&
    ledger.every((record, at) => (copies.get(record) ?? record) === records[at]);
  const marked = new Map(), mark = undo => marked.get(undo) || marked.set(undo, {...undo, ledger: null}).get(undo);
  write = {...write, records: write.records.map(row => row.text === true && own(row.value?.undo?.ledger)
    ? {...row, undoRecords: true, value: {...row.value, undo: mark(row.value.undo)}} : row)};
  const owner = await sharedWorker(workerSource);
  signal?.throwIfAborted();
  return (await ask(owner, entry, entry.remote === owner, {write}, signal)).newer;
}
export async function prepareRecoveryCapture(input, options = {}) {
  options.signal?.throwIfAborted();
  const descriptor = input && Object.getOwnPropertyDescriptor(input, 'capture');
  let data = input;
  if (descriptor) {
    data = {};
    for (const key of Reflect.ownKeys(input)) {
      const field = Object.getOwnPropertyDescriptor(input, key);
      if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) ||
          !field.enumerable || !Object.hasOwn(field, 'value')) throw new TypeError('Recovery needs plain data');
      if (key !== 'capture') data[key] = field.value;
    }
  }
  data = captured(data);
  const reusable = !!descriptor;
  const token = reusable ? descriptor.value : captureRecoveryRevision(Object.fromEntries(
    Object.entries(data).filter(([key]) => !['undo', 'seenText', 'seenCurrent', 'snapshot', 'needLedger', 'needBody'].includes(key))));
  const entry = revisions.get(token);
  if (!entry) throw new Error('Recovery capture is not owned');
  if (reusable && Object.keys(data).some(key => !['undo', 'seenText', 'seenCurrent', 'snapshot', 'needLedger', 'needBody'].includes(key)))
    throw new Error('A captured recovery revision cannot change');
  const state = {undo: data.undo || null, seenText: data.seenText ?? null, ...(data.seenCurrent === true ? {seenCurrent: true} : {}),
    snapshot: data.snapshot || null, needLedger: data.needLedger === true || data.needBody === true, needBody: data.needBody === true};
  entry.users++; entry.preparing++;
  const pending = entry.chain.catch(() => undefined).then(() => prepareEntry(entry, state, options));
  entry.chain = pending.then(() => undefined, () => undefined);
  try { return await pending; }
  finally {
    entry.users--; entry.preparing--;
    if (!reusable) releaseRemote(entry);
    else if (!entry.users && entry.retiring) { releaseRemote(entry); entry.lifetime++; dropInput(entry); }
  }
}
