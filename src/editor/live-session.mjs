// SPDX-License-Identifier: AGPL-3.0-only
import {applySplices, parallelSplices, reconcileQueue, undoQueue, rebasePresence, mergeSplices, inverseSplices} from '../kernel/live-merge.mjs';
import {_rapierTransformSplices as transformSplices, _rapierTransformMetadata as transformMetadata,
  _rapierHistoryEffects as historyEffects} from '../kit/ledger/journal-records.mjs';
import {sha256, rootAfter, textRoot} from '../kit/ledger/hash.mjs';
import {exportLedger, readLedger} from '../kit/ledger/format.mjs';
import {canonicalJSON} from '../kit/ledger/data.mjs';
import {authoredBasis, authoredPlacement} from '../kit/ledger/transport.mjs';
import {canonicalLiveAct, placedLiveAct} from '../kernel/live-act.mjs';
import {initialLiveLedger, historiesFrom, earlierLiveLedger, placeless, carriedLiveLedger, appendLiveJournal, liveLedgerPrefix, liveLedgerPatch, liveRows} from './live-ledger.mjs';
import {createPrivateInvitation, sharedAct, ownersAct, sealPrivate, openPrivateInitial, openPrivatePresence, openPrivateRecord, privateAuthor} from './live-private.mjs';
import {PRIVATE_LIVE_PROTOCOL, privateId, privatePeer, privateInteger, privateSecret} from '../kernel/live-private-wire.mjs';
import {portSocket, soundSocket} from './port-socket.mjs';
import {JsonDepthGuard} from '../kit/json-depth.mjs';
import {underSignature} from '../agent/signed.mjs';

function movePresence(source, presence, changes, client) {
  let text = source;
  const log = changes.map((entry, index) => {
    const undo = inverseSplices(text, entry.splices); text = applySplices(text, entry.splices);
    return {...entry, undo, gen: index + 1};
  });
  return rebasePresence({text, base: 0, gen: log.length, log}, presence, 0, client);
}

function freshPlainLog(message) {
  const base = message.base ?? 0;
  if (!Array.isArray(message.log) || !Array.isArray(message.history) || !Number.isSafeInteger(base) || base < 0 ||
      message.log.length !== message.gen - base ||
      message.history.length !== message.log.length) throw new Error('live_history_unavailable');
  let source = message.source, metadata = {filename: message.filename, docKind: message.docKind};
  for (let index = message.history.length - 1; index >= 0; index--) {
    const act = message.history[index], entry = message.log[index];
    if (!act || act.id !== entry.actId || act.revision !== base + index + 1 || act.baseRevision !== base + index || entry.gen !== base + index + 1)
      throw new Error('live_history_invalid');
    source = transformSplices(source, act.splices, true);
    metadata = transformMetadata(metadata, act.metadata, true);
    if (source === null || !metadata) throw new Error('live_history_invalid');
  }
  const baseline = initialLiveLedger({documentId: message.documentId, source, ...metadata, revision: base});
  const log = message.log.map((entry, index) => {
    const act = message.history[index], undo = inverseSplices(source, entry.splices);
    const next = applySplices(source, entry.splices);
    if (transformSplices(source, act.splices) !== next) throw new Error('live_history_invalid');
    source = next; return {...entry, act, undo};
  });
  if (source !== message.source) throw new Error('live_snapshot_mismatch');
  return {log, baseline};
}

function joinedBaselineLog(rows, source, gen, base = 0, expectedStart = null) {
  if (!Array.isArray(rows) || !Number.isSafeInteger(base) || base < 0 || base > gen || rows.length !== gen - base)
    throw new Error('live_history_unavailable');
  let text = source;
  for (let index = rows.length - 1; index >= 0; index--) {
    const entry = rows[index];
    if (!entry?.act || !Number.isSafeInteger(entry.gen) || entry.gen < 1 || typeof entry.client !== 'string' || !entry.client ||
        !Number.isSafeInteger(entry.seq) || entry.seq < 1 || !Array.isArray(entry.splices) ||
        entry.actId !== entry.act.id || entry.gen !== gen - (rows.length - 1 - index))
      throw new Error('live_history_invalid');
    text = transformSplices(text, entry.act.splices, true);
    if (text === null) throw new Error('live_history_invalid');
  }
  if (expectedStart !== null && text !== expectedStart) throw new Error('live_history_invalid');
  return rows.map(entry => {
    const undo = inverseSplices(text, entry.splices), next = applySplices(text, entry.splices);
    if (transformSplices(text, entry.act.splices) !== next) throw new Error('live_history_invalid');
    text = next; return {...entry, undo, baseline: true};
  });
}

const NAMES = ['reverts', 'reapplies', 'sourceTransactionId', 'sourceTransactionIds'];
function named(rows, records) {
  const own = new Map(records.map(row => [row.transaction.id, row.transaction]));
  return rows.map(entry => {
    const record = own.get(entry.actId);
    return !record || NAMES.some(key => entry.act[key]) ? entry : {...entry, act: {...entry.act, ...Object.fromEntries(NAMES.filter(key => record[key]).map(key => [key, record[key]]))}};
  });
}

function openLiveDatabase(indexedDB, name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('sessions');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('live_store_blocked'));
  });
}

export async function claimLiveSlot({indexedDB, locks, name, url, preferred, documentId = null, privateId = null, fresh = false, keepOld = false, newSlot = () => crypto.randomUUID()}) {
  if (!locks?.request) throw new Error('live_store_lock_unavailable');
  const database = await openLiveDatabase(indexedDB, name), candidates = [], stopped = [];
  try {
    await new Promise((resolve, reject) => {
      const tx = database.transaction('sessions'), request = tx.objectStore('sessions').openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const value = cursor.value;
        if (typeof cursor.key !== 'string' || value?.url !== url) return cursor.continue();
        if (value.sharingStopped || value.private?.stopped) { if (!value.pending?.length) stopped.push(cursor.key); }
        else if (fresh && !privateId && !value.private && (!value.documentId || value.documentId === documentId)) { if (!keepOld) stopped.push(cursor.key); }
        else if ((!documentId || !value.documentId || value.documentId === documentId) &&
            (!privateId ? !value.private : value.private?.id === privateId))
          candidates.push({slot: cursor.key, pending: !!value.pending?.length});
        cursor.continue();
      };
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('live_store_failed'));
    });
  } finally { database.close(); }
  candidates.sort((a, b) => Number(b.slot === preferred) - Number(a.slot === preferred) || Number(b.pending) - Number(a.pending));
  const claim = slot => new Promise((resolve, reject) => {
    let release;
    const held = new Promise(done => { release = done; });
    Promise.resolve().then(() => locks.request('rapier:live-store:' + JSON.stringify([name, slot]), {ifAvailable: true}, lock => {
      resolve(lock ? {slot, release} : null);
      return lock ? held : undefined;
    })).catch(reject);
  });
  for (const slot of stopped) {
    const held = await claim(slot).catch(() => null);
    if (!held) continue;
    try { await deleteLiveSlot(indexedDB, name, slot); } catch (_) {} finally { held.release(); }
  }
  for (const {slot} of candidates) {
    const held = await claim(slot);
    if (held) return held;
  }
  const held = await claim(newSlot());
  if (!held) throw new Error('live_store_lock_unavailable');
  return held;
}

async function deleteLiveSlot(indexedDB, name, slot) {
  const database = await openLiveDatabase(indexedDB, name);
  try {
    await new Promise((resolve, reject) => {
      const tx = database.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').delete(slot);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('live_store_failed'));
    });
  } finally { database.close(); }
}

function durableStore(indexedDB, name, slot) {
  let opened;
  const open = () => opened ||= openLiveDatabase(indexedDB, name);
  return {
    async read() {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction('sessions').objectStore('sessions').get(slot);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    },
    async write(value) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction('sessions', 'readwrite');
        tx.objectStore('sessions').put({...value, keptAt: Date.now()}, slot);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error || new Error('live_store_failed'));
      });
    },
    async beside(url) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const request = db.transaction('sessions').objectStore('sessions').getAll();
        request.onsuccess = () => resolve(request.result.find(row => row?.url === url && row.private && row.baselineLedger?.records.length)?.baselineLedger || null);
        request.onerror = () => reject(request.error);
      });
    },
    async close() { if (opened) (await opened).close(); },
  };
}

export function createLiveClient({post, socket: Socket, store, clock, timer, cancelTimer, fetch: fetcher}) {
  let descriptor, state, ws, stopped = false, connected = false, greeted = false, replaying = false;
  let serial = Promise.resolve(), reconnect = 0, retry = 0, retryDelay = 300, seldom = 60000, received = 0;
  let view = '', localSerial = 0, projectionId = 0, projection = null, ready = false, mounted = false, presence = null;
  let corrections = [], privateFresh = false, canonical = null, inFlight = null, vouched = null, hadKept = false;
  let ledgerEpoch = 0, ledgerSavedEpoch = -1;
  let pendingActs = [], remotePeers = [], lastStatus = '', lastError = '';
  const emit = value => post(value);
  const undoReplies = new Map();
  const finishUndo = (actId, changed) => {
    if (!undoReplies.has(actId)) return;
    const id = undoReplies.get(actId); undoReplies.delete(actId);
    emit({type: 'undo', id, changed});
  };
  const past = () => {
    const seqs = new Map(), gens = state.before?.length || 0;
    for (const row of state.before || []) seqs.set(row.client, Math.max(seqs.get(row.client) || 0, row.seq));
    const ref = target => ({client: target.client, seq: target.seq + (seqs.get(target.client) || 0)});
    const row = entry => ({...entry, seq: ref(entry).seq, ...(entry.gen ? {gen: entry.gen + gens} : {}),
      ...(Array.isArray(entry.undoes) ? {undoes: entry.undoes.map(gen => gen + gens)} : entry.undoes != null ? {undoes: entry.undoes + gens} : {}),
      ...(entry.undoTarget ? {undoTarget: ref(entry.undoTarget)} : {}), ...(entry.undoTargets ? {undoTargets: entry.undoTargets.map(ref)} : {})});
    return {ref, row, old: target => target.seq <= (seqs.get(target.client) || 0),
      back: target => ({client: target.client, seq: target.seq - (seqs.get(target.client) || 0)})};
  };
  const history = () => {
    if (!state.before?.length) return {log: state.log, pending: state.pending, seq: state.nextSeq};
    const {row} = past(), log = [...state.before, ...state.log.map(row)], pending = state.pending.map(row);
    const named = new Map(log.concat(pending).map(entry => [entry.actId, entry]));
    for (const entry of log.concat(pending)) {
      const refs = state.undid?.[entry.actId]?.map(id => named.get(id)).filter(Boolean);
      if (!refs?.length) continue;
      if (entry.gen) entry.undoes = refs.map(target => target.gen).filter(Boolean);
      else entry.undoTargets = refs.map(target => ({client: target.client, seq: target.seq}));
    }
    return {log, pending, seq: past().ref({client: state.client, seq: state.nextSeq}).seq};
  };
  const redoRef = target => !target || !state.before?.length || target.before ? target : past().ref(target);
  const status = () => {
    let canUndo = false, canRedo = false;
    try {
      const seen = state?.client || state?.initial ? history() : null;
      canUndo = !!(seen && undoQueue(state.base, seen.log, seen.pending, state.client, seen.seq));
      canRedo = !!(seen && state.redo?.length && undoQueue(state.base, seen.log, seen.pending, state.client, seen.seq, redoRef(state.redo.at(-1))));
    } catch (_) {}
    const value = {type: 'status', state: lastError ? 'stopped' : !connected ? 'offline' : !ready ? 'connecting' : state.pending.length ? 'syncing' : 'live',
      ready, again, gen: state?.gen ?? 0, pending: state?.pending?.length ?? 0, client: state?.client || '',
      author: state?.author || null, received, atLocal: localSerial, saved: !lastError, error: lastError,
      canUndo,
      canRedo, encrypted: !!descriptor?.private, canStop: lastError !== 'sharing_stopped' && (descriptor?.private
        ? !!state?.private?.owner && !state.private.stopped : !!state?.stopKey && !state.sharingStopped)};
    const signature = JSON.stringify(value);
    if (signature !== lastStatus) { lastStatus = signature; emit(value); }
  };
  const fail = error => {
    for (const actId of undoReplies.keys()) finishUndo(actId, false);
    lastError = String(error?.message || error || 'live_session_failed');
    cancelTimer(retry); cancelTimer(reconnect); retry = reconnect = 0;
    status();
  };
  const run = action => {
    serial = serial.then(action).catch(fail);
    return serial;
  };
  let again = false;
  const comesAgain = so => { again = so; if (so) timer(() => run(() => { if (again) { again = false; status(); } }), 5000); };
  let saves = 0;
  const save = async () => { saves++; await store.write({...state, url: descriptor.url,
    ui: {...state.ui, source: view}, corrections}); };
  const noteLedgerChanged = () => { ledgerEpoch++; };
  let proven = null;
  const historyOf = rows => canonicalJSON([state.baselineLedger.sha256, state.text, rows.map(row => {
    const {actor: _actor, baseRevision: _base, revision: _revision, splices: _splices, ...act} = row.act;
    return {id: row.actId, act: JSON.parse(JSON.stringify(act)), splices: row.splices};
  })]);
  const ledgerFor = () => {
    if (canonical) return canonical;
    const saved = state.ui?.ledger;
    if (saved && ledgerEpoch === ledgerSavedEpoch && !corrections.length && !state.pending.length && view === state.text &&
        state.ui.digest === sha256(view) && saved.documentAuthority === state.documentId) return canonical = saved;
    const log = state.log.filter(row => !row.baseline), key = historyOf([...log, ...state.pending]);
    if (proven?.key !== key) proven = {key, ledger: carriedLiveLedger(state.baselineLedger, log, state.pending, state.text)};
    return canonical = proven.ledger;
  };
  let handed = null;
  const hand = () => (handed = {ledger: state.ui?.ledger || ledgerFor(), epoch: ledgerEpoch}).ledger;
  const checkpoint = (revision, root, journal = null, carried = null) => {
    const prior = state.ui, checkpoints = prior?.checkpoints?.slice() || [];
    let ledger = carried;
    if (journal) {
      const tx = journal.transaction, before = transformSplices(view, journal.splices, true);
      if (!prior?.ledger || before === null || tx.documentAuthority !== state.documentId || tx.baseRevision !== prior.revision ||
          tx.revision !== revision || journal.beforeHash !== prior.root || journal.afterHash !== root ||
          sha256(before) !== prior.digest || journal.splices.reduce(rootAfter, prior.root) !== root)
        throw new Error('live_checkpoint_history_mismatch');
      ledger = appendLiveJournal(prior.ledger, journal, view);
    }
    ledger ||= prior?.ledger;
    const checked = readLedger(ledger, view);
    if (checked.revision !== revision || checked.root !== root || ledger.documentAuthority !== state.documentId)
      throw new Error('live_checkpoint_history_mismatch');
    if (prior?.ledger && prior.ledger.sha256 !== ledger.sha256)
      checkpoints.push({revision: prior.revision, root: prior.root, digest: prior.digest, sha256: prior.ledger.sha256});
    let bytes = 0;
    for (let index = checkpoints.length - 1; index >= 0; index--) {
      bytes += new TextEncoder().encode(JSON.stringify(checkpoints[index])).length;
      if (bytes > 4 * 1024 * 1024) { checkpoints.splice(0, index + 1); break; }
    }
    state.ui = {revision, root, digest: sha256(view), checkpoints, ledger};
    ledgerSavedEpoch = ledgerEpoch;
  };
  const packet = value => {
    if (descriptor.private && !['hello', 'private-edit', 'private-presence', 'private-can', 'private-kept', 'private-anew'].includes(value.type)) throw new Error('live_private_plaintext_refused');
    if (!ws || ws.readyState !== 1 || !connected) return false;
    if (descriptor.handsBack && ready && !descriptor.private && !['hello', 'check', 'restore'].includes(value.type)) {
      if (handing) return false;
      if (gone) return value.type === 'presence' || handBack();
      if (asking || clock() - busy > 5000) {
        if (!asking) { asking = []; ws.send('{"type": "check"}'); }
        if (value.type === 'presence') asking = asking.filter(row => row.type !== 'presence');
        if (!asking.includes(value)) asking.push(value);
        return true;
      }
    }
    busy = clock();
    ws.send(JSON.stringify(value));
    return true;
  };
  let busy = 0, asking = null, gone = false, handing = false;
  const handBack = () => {
    if (!descriptor.kept) return false;
    handing = packet({type: 'restore', documentId: descriptor.documentId, revision: state.gen, ...descriptor.kept, text: state.base, ...state.back,
      ...(state.back?.lines ? {lines: {path: state.back.lines.path, acts: [...state.back.lines.acts, ...state.log.flatMap(row => row.actId ? [row.actId.slice(-10)] : [])].slice(-256)}} : {})});
    return false;
  };
  const answered = message => {
    if (message.type === 'alive') return;
    busy = clock();
    if (message.type === 'changed' && message.forgotten === true) gone = true;
    const held = asking; asking = null;
    for (const value of held || []) packet(value);
  };
  const projectedPeers = () => {
    if (!state?.client) return;
    let text = view;
    const back = corrections.map(row => {
      const splices = inverseSplices(text, row.splices); text = applySplices(text, row.splices);
      return {client: row.client, splices};
    }).reverse();
    const acknowledged = {text: state.base, gen: state.gen, base: state.log.length ? state.log[0].gen - 1 : state.gen, log: state.log};
    const rows = [];
    for (const peer of remotePeers) {
      if (peer.client === state.client) continue;
      try {
        const known = rebasePresence(acknowledged, peer, peer.gen ?? state.gen, peer.client);
        const at = movePresence(state.base, known, [...state.pending, ...back], peer.client);
        rows.push({...peer, ...at, gen: state.gen});
      } catch (_) { rows.push({...peer, anchor: null, head: null}); }
    }
    emit({type: 'peers', peers: rows, atLocal: localSerial});
  };
  let handedAt = 0, restUntil = 0, resting = 0;
  const project = () => {
    if (!mounted || projection || anew || stopped || lastError) return;
    if (clock() < restUntil && !undoReplies.size) {
      resting ||= timer(() => run(async () => { resting = 0; project(); await sendPresence(); }), restUntil - clock());
      return;
    }
    const ledger = ledgerFor();
    if (!corrections.length && state.ui?.ledger?.sha256 === ledger.sha256) {
      if (view !== state.text) throw new Error('live_projection_history_missing');
      if (pendingActs.length) { emit({type: 'acts', acts: pendingActs}); pendingActs = []; }
      projectedPeers();
      return;
    }
    let text = view; const rows = [];
    for (const correction of corrections) {rows.push(...liveRows(text, correction.splices)); text = applySplices(text, correction.splices);}
    if (text !== state.text) throw new Error('live_projection_history_missing');
    projection = {id: ++projectionId, atLocal: localSerial, text, before: view,
      splices: parallelSplices(view, rows), ledger, ...(state.aside ? {aside: true} : {}), ...(state.late ? {late: true} : {}), correctionCount: corrections.length, actCount: pendingActs.length,
      acts: [...pendingActs, ...corrections.flatMap(row => row.act ? [row.act] : [])]};
    handedAt = clock(); emit({type: 'project', ...projection});
  };
  const sendPresence = async () => {
    if (!ready || !presence || lastError) return;
    let text = state.base;
    const back = state.pending.map(row => {
      const splices = inverseSplices(text, row.splices); text = applySplices(text, row.splices);
      return {client: row.client, splices};
    }).reverse();
    try {
      const changes = [...corrections, ...back], at = movePresence(view, presence, changes, state.client);
      const composing = presence.composing ? movePresence(view, presence.composing, changes, state.client) : false;
      const value = {gen: state.gen, anchor: at.anchor, head: at.head,
        composing: composing ? {anchor: composing.anchor, head: composing.head} : false};
      if (descriptor.private) packet({type: 'private-presence', ciphertext: await sealPrivate(descriptor.private, 'presence',
        {...value, author: state.author}, state.client)});
      else packet({type: 'presence', ...value});
    } catch (_) {
    }
  };
  const send = async (retrying = false) => {
    if (!ready || stopped || lastError || !state.pending.length) { status(); return; }
    if (staleRefusals?.socket === ws && staleRefusals.left > 0) { status(); return; }
    const head = state.pending[0];
    if (!retrying && inFlight?.socket === ws && inFlight.seq === head.seq) { status(); return; }
    if (!head.sent) {
      const undoes = head.undoTargets ? head.undoTargets.map(target => {
        const entry = state.log.find(row => row.client === target.client && row.seq === target.seq);
        if (!entry) throw new Error('live_undo_history_unavailable');
        return entry.gen;
      }) : head.undoes;
      head.sent = {type: 'edit', seq: head.seq, gen: state.gen, splices: head.splices, act: structuredClone(head.act),
        ...(head.undoTarget ? {undoTarget: head.undoTarget} : {}),
        ...(undoes ? {undoes} : {}), ...(head.prejoin ? {prejoin: true} : {})};
      if (!descriptor.private) await save();
    }
    if (descriptor.private && !head.ciphertext) {
      head.ciphertext = await sealPrivate(descriptor.private, 'edit', state.private.earlier
        ? {...head.sent, act: sharedAct(head.sent.act, state.baselineLedger.records)} : head.sent, state.client, head.seq);
      await save();
    }
    if (packet(descriptor.private ? {type: 'private-edit', seq: head.seq, ciphertext: head.ciphertext} : head.sent)) {
      const copies = sentCopies.get(head.seq);
      sentCopies.set(head.seq, {socket: ws, count: copies?.socket === ws ? copies.count + 1 : 1});
      const sent = inFlight = {socket: ws, seq: head.seq};
      cancelTimer(retry);
      retry = timer(() => run(() => { if (inFlight === sent) return send(true); }), 4000);
    }
    status();
  };
  const typingBurst = (last, since = 0, seen = history()) => {
    const history = [...seen.log, ...seen.pending];
    let index = history.findIndex(row => row.client === last?.client && row.seq === last.seq);
    const typed = row => row?.act?.operation === 'document.edit-block' && row.act.affectedBlockIds?.length === 1 &&
      !row.undoTarget && !row.undoTargets && !row.act.metadata;
    const time = row => Number(row.act.createdAt);
    const breaks = text => String(text || '').split(/\r\n?|\n/).length;
    const entered = row => (row.splices || []).some(splice => breaks(splice.inserted) > breaks(splice.removed));
    if (index < 0 || !typed(history[index])) return null;
    const group = [history[index]];
    while (index > 0) {
      const before = history[index - 1], after = history[index];
      if (before.client !== last.client) break;
      if (!typed(before) || entered(before) || before.act.affectedBlockIds[0] !== after.act.affectedBlockIds[0] ||
          before.act.author?.id !== after.act.author?.id || !(time(after) - time(before) <= 2000) || time(before) < since) break;
      group.unshift(before); index--;
    }
    return group.length > 1 ? group.map(row => ({client: row.client, seq: row.seq})) : null;
  };
  const unproven = (act, placed) => !act.reverts && !act.reapplies && act.authored && (!act.authored.basis.length && state.doorBase > 0 ||
    act.authored.basis.some(id => placed.has(id) ||
      state.baselineLedger?.records.some(row => row.transaction.id === id && row.transaction.revision <= state.doorBase) ||
      state.log.some(row => row.actId === id && (row.gen <= state.doorBase ||
        !placedLiveAct(row.act, row.splices).authored && corrections.length > 0))));
  const placePending = () => {
    const placed = new Set();
    for (const row of state.pending) {
      if (!row.act.authored || placedLiveAct(row.act, row.splices) !== row.act) placed.add(row.actId);
      else if (!row.sent && unproven(row.act, placed)) {
        const {authored: _, ...act} = row.act;
        row.act = act; placed.add(row.actId);
      }
    }
  };
  const superseded = seq => {
    const head = state.pending[0];
    if (!head || head.seq !== seq || head.splices.length || head.undoTarget || head.undoTargets || head.undoes != null ||
        state.pending.slice(1).some(row => row.sent)) throw new Error('live_superseded_mismatch');
    const renumber = target => !target.before && target.client === state.client && target.seq > seq ? {...target, seq: target.seq - 1} : target;
    state.pending = state.pending.slice(1).map(row => ({...row, seq: row.seq - 1,
      ...(row.undoTarget ? {undoTarget: renumber(row.undoTarget)} : {}),
      ...(row.undoTargets ? {undoTargets: row.undoTargets.map(renumber)} : {})}));
    state.redo = state.redo.map(renumber);
    state.nextSeq--;
    inFlight = null; cancelTimer(retry); retry = 0; canonical = null;
    return true;
  };
  const sentCopies = new Map();
  let staleRefusals = null;
  const refusedUndo = seq => {
    const head = state.pending[0];
    if (!head || head.seq !== seq || state.pending.length !== 1 || !(head.undoTarget || head.undoTargets || head.undoes != null)) return false;
    finishUndo(head.actId, false);
    const copies = sentCopies.get(seq);
    staleRefusals = copies?.socket === ws && copies.count > 1 ? {socket: ws, seq, left: copies.count - 1} : null;
    sentCopies.delete(seq);
    corrections.push({client: state.client, splices: inverseSplices(state.base, head.splices)});
    state.pending = []; state.text = state.base; state.nextSeq--;
    state.redo = state.redo.filter(target => !(!target.before && target.client === state.client && target.seq === head.seq));
    inFlight = null; cancelTimer(retry); retry = 0; canonical = null;
    return true;
  };
  const staleAccepted = entry => {
    if (!staleRefusals || staleRefusals.socket !== ws || entry?.client !== state.client || entry.seq !== staleRefusals.seq ||
        state.pending.some(row => row.actId === entry.actId || row.sent)) return;
    const move = target => !target.before && target.client === state.client && target.seq >= entry.seq ? {...target, seq: target.seq + 1} : target;
    state.pending = state.pending.map(row => ({...row, seq: row.seq + 1, ...(row.undoTarget ? {undoTarget: move(row.undoTarget)} : {}),
      ...(row.undoTargets ? {undoTargets: row.undoTargets.map(move)} : {})}));
    state.redo = state.redo.map(move); state.nextSeq++; staleRefusals = null; canonical = null;
  };
  let before = null, anew = false, waits = false, apart = '';
  const APART = new Set(['generation_unavailable', 'edit_conflict', 'journal_source_mismatch', 'history_invalid', 'live_act_invalid', 'live_act_inverse_mismatch',
    'edit_not_applied', 'live_history_unavailable', 'live_history_invalid', 'sequence_gap', 'operation_reused', 'live_snapshot_mismatch', 'live_generation_gap',
    'live_record_invalid', 'live_acknowledgement_unproven', 'live_projection_history_missing']);
  const comes = () => descriptor.handsBack && !descriptor.private ? {back: !!(descriptor.kept && state.back), ...(state.line ? {line: state.line} : {})} : {};
  const elsewhere = error => descriptor?.handsBack && !descriptor.private && state?.client && !anew && (before || !apart && APART.has(error?.message));
  const joinAnew = () => {
    if (before) { ({state, corrections, pendingActs} = before); before = null; canonical = null; }
    const previous = ws; ws = null; connected = ready = replaying = false;
    try { previous?.close(1000, 'joins_anew'); } catch (_) {}
    if (projection) { waits = true; return; }
    comesAgain(true); anew = true; inFlight = null; staleRefusals = null; sentCopies.clear(); cancelTimer(retry); cancelTimer(reconnect); retry = reconnect = 0;
    connect();
  };
  const between = (from, to) => from === to ? [] : parallelSplices(from, [{pos: 0, removed: from, inserted: to}]);
  const size = splices => splices.reduce((sum, row) => sum + row.remove + row.insert.length, 0);
  const keepLate = () => {
    if (!state.pending.length || !/rapier-signature|data:image\/svg/.test(state.base) || !underSignature(view, state.base, state.text)) return;
    const first = state.pending.findIndex(row => !row.sent), kept = first >= 0, rows = kept ? state.pending.slice(0, first) : state.pending;
    if (kept) { state.nextSeq = state.pending[first].seq; state.redo = []; state.late = true; }
    state.pending = rows.map(row => ({...row, late: row.late || {kept}}));
    if (!kept) return;
    state.text = state.pending.reduce((text, row) => applySplices(text, row.splices), state.base);
    showWhole();
  };
  const withoutLate = (base, queue) => {
    const rest = queue.filter(row => !row.late), typed = queue.filter(row => row.late).reduce((text, row) => applySplices(text, row.splices), base);
    return !rest.length || typed === base ? rest : reconcileQueue(typed, rest.map(({undoTarget, undoTargets, undoes, ...row}) => ({...row, act: standing(row.act, undoTarget || undoTargets || undoes)})),
      {client: 'door', seq: 1, gen: 1, splices: between(typed, base)}, []).pending.filter(row => row.splices.length);
  };
  const dropLate = () => {
    const [first] = state.pending; if (!first?.late) return;
    if (!state.pending.every(row => !row.late || row.late.kept)) state.late = true;
    state.pending = withoutLate(state.base, state.pending).map((row, index) => ({...row, seq: first.seq + index}));
    state.nextSeq = first.seq + state.pending.length; state.redo = [];
    state.text = state.pending.reduce((text, row) => applySplices(text, row.splices), state.base);
    showWhole();
  };
  const showWhole = () => {
    const taking = projection && !projection.behind, shown = taking ? corrections.slice(0, projection.correctionCount) : [], from = taking ? projection.text : view;
    pendingActs.push(...corrections.slice(shown.length).flatMap(row => row.act ? [row.act] : []));
    const rest = between(from, state.text);
    corrections = [...shown, ...(rest.length ? [{client: 'door', splices: rest}] : [])];
    noteLedgerChanged(); canonical = null;
  };
  const takeOver = (message, exact = false) => {
    const fresh = freshPlainLog(message), there = new Set(message.log.map(row => row.actId));
    let base = state.base, waiting = state.pending, change = between(base, message.source);
    while (!exact && waiting.length) {
      const next = applySplices(base, waiting[0].splices), rest = between(next, message.source);
      if (!there.has(waiting[0].actId) && size(rest) !== size(change) - size(waiting[0].splices)) break;
      base = next; change = rest; waiting = waiting.slice(1);
    }
    if (waiting.some(row => row.late && !row.late.kept)) state.late = true;
    waiting = withoutLate(base, waiting).map((row, index) => {
      const {authored: _a, sourceTransactionId: _s, sourceTransactionIds: _t, reverts: _v, reapplies: _r, ...act} = row.act;
      return {client: message.client, seq: index + 1, splices: row.splices, localId: row.localId, actId: row.actId,
        act: {...act, author: {...message.author}, ...(row.undoTarget || row.undoTargets ? {operation: 'document.edit'} : {})}};
    });
    const over = change.length ? reconcileQueue(base, waiting, {client: 'door', seq: 1, gen: 1, splices: change}, []) : {pending: waiting};
    const cuts = message.history.filter(act => (act.actor?.kind ?? act.actor) === 'agent').flatMap(act => act.splices.map(row => row.removed)).filter(Boolean);
    const stood = ({at, remove}) => cuts.some(cut => { for (let i = cut.indexOf(base.slice(at, at + remove)); i >= 0 && i <= at; i = cut.indexOf(base.slice(at, at + remove), i + 1)) if (base.startsWith(cut, at - i)) return true; return false; });
    state.aside = !exact && !change.every(row => !base.slice(row.at, row.at + row.remove).trim() || stood(row));
    state.formerly = [...state.formerly ?? [], ...(state.author ? [state.author.id] : [])].slice(-20);
    state.client = message.client; state.token = message.token; state.author = message.author; delete state.rejoin; delete state.initial;
    state.base = message.source; state.gen = message.gen; state.log = fresh.log; state.baselineLedger = fresh.baseline;
    state.pending = over.pending.filter(row => row.splices.length).map((row, index) => ({...row, seq: index + 1}));
    state.text = state.pending.reduce((text, row) => applySplices(text, row.splices), state.base);
    state.nextSeq = state.pending.length + 1; state.redo = []; state.foreign = true;
    corrections = between(view, state.text).length ? [{client: 'door', splices: between(view, state.text)}] : []; pendingActs = [];
    noteLedgerChanged(); canonical = null; anew = false;
    keepLate();
  };
  const standing = (act, undid) => {
    const {authored: _a, sourceTransactionId: _s, sourceTransactionIds: _t, reverts: _v, reapplies: _r, ...rest} = act;
    return {...rest, ...(undid ? {operation: 'document.edit'} : {})};
  };
  const takeLine = (initial, line, digest, had = 0) => {
    const applied = (text, row) => applySplices(text, row.splices);
    const held = state.pending.filter(row => row.seq <= had), owed = state.pending.filter(row => row.seq > had);
    inFlight = null; cancelTimer(retry); retry = 0; sentCopies.clear(); staleRefusals = null;
    const {row, ref} = past(), before = [...state.before || [], ...state.log.map(row)];
    let text = state.base;
    const keep = entry => { before.push({...entry, gen: before.length + 1, undo: inverseSplices(text, entry.splices)}); text = applied(text, entry); };
    for (const entry of held.map(row)) keep({...entry, undoes: entry.undoTargets || entry.undoTarget
      ? (entry.undoTargets || [entry.undoTarget]).map(to => before.find(old => old.client === to.client && old.seq === to.seq)?.gen).filter(Boolean) : []});
    const base = text, change = between(base, initial.source);
    if (change.length) keep({client: 'door', seq: before.length + 1, splices: change, actId: 'copy:' + line, act: {id: 'copy:' + line}, undoes: []});
    state.redo = state.redo.map(target => target.before ? target : {...ref(target), before: true});
    state.base = base; state.pending = owed;
    if (!change.length) {
      state.baselineLedger = carriedLiveLedger(state.baselineLedger, state.log.filter(row => !row.baseline), held, base);
      state.log = []; state.gen = 0;
      state.pending = owed.map(({sent: _sent, ciphertext: _ciphertext, undoTarget, undoTargets, undoes, ...row}, index) =>
        ({...row, seq: index + 1, act: standing(row.act, undoTarget || undoTargets || undoes)}));
      state.text = state.pending.reduce(applied, base); state.nextSeq = state.pending.length + 1;
      noteLedgerChanged(); canonical = null;
    } else {
      const redo = state.redo;
      takeOver({source: initial.source, gen: 0, log: [], history: [], client: state.client, token: state.token, author: state.author,
        documentId: initial.documentId, filename: initial.filename, docKind: initial.docKind}, true);
      state.redo = redo;
    }
    state.before = before;
    Object.assign(state.private, {line, initialDigest: digest, transcript: digest, seen: {}, cut: false});
  };
  let older = null;
  const takeOlder = () => {
    const {log, base, gen, seen, transcript, next, offered} = older; older = null;
    let at = log.filter(row => row.gen > state.gen).reduceRight((text, row) => applySplices(text, row.undo), base), text = state.base;
    let waiting = state.pending.map(({sent: _sent, ciphertext: _ciphertext, undoTarget, undoTargets, undoes, ...row}) =>
      ({...row, act: standing(row.act, undoTarget || undoTargets || undoes)}));
    const over = splices => { if (splices.length) ({base: text, pending: waiting} = reconcileQueue(text, waiting, {client: 'door', seq: 1, gen: 1, splices}, [])); };
    over(between(text, at));
    for (const row of log.slice(state.gen)) {
      at = applySplices(at, row.splices);
      if (waiting[0]?.actId !== row.actId) { over(row.splices); continue; }
      text = applySplices(text, waiting[0].splices); waiting = waiting.slice(1); over(between(text, at));
    }
    inFlight = null; cancelTimer(retry); retry = 0; sentCopies.clear(); staleRefusals = null;
    state.base = base; state.gen = gen; state.log = log; state.redo = []; state.foreign = true;
    state.pending = waiting.filter(row => row.splices.length).map((row, index) => ({...row, seq: next + index}));
    state.text = state.pending.reduce((text, row) => applySplices(text, row.splices), base); state.nextSeq = next + state.pending.length;
    Object.assign(state.private, {seen, transcript, offered});
    corrections = between(view, state.text).length ? [{client: 'door', splices: between(view, state.text)}] : []; pendingActs = [];
    noteLedgerChanged(); canonical = null;
    keepLate();
  };
  let cutTimer = 0;
  const restAfterCut = () => {
    cancelTimer(cutTimer); cutTimer = 0;
    if (!descriptor?.private || !state.private.offered || !state.private.cut) return;
    cutTimer = timer(() => run(async () => {
      cutTimer = 0;
      if (!ready || stopped || lastError || !state.private.cut) return;
      if (state.pending.length || presence?.composing || remotePeers.some(peer => peer.composing)) return restAfterCut();
      const ciphertext = await sealPrivate(descriptor.private, 'initial', {documentId: state.documentId, filename: descriptor.filename,
        docKind: descriptor.docKind, ledger: initialLiveLedger({documentId: state.documentId, source: state.base,
          filename: descriptor.filename, docKind: descriptor.docKind})});
      packet({type: 'private-anew', gen: state.gen, transcript: state.private.transcript, ciphertext});
    }), 10000);
  };
  const rejoin = async () => {
    dropLate();
    const old = state.client, seqs = new Map(state.pending.map((row, index) => [row.seq, index + 1]));
    const move = target => {
      if (target?.client !== old) return target;
      if (!seqs.has(target.seq)) throw new Error('live_resume_committed');
      return {client: old, seq: seqs.get(target.seq)};
    };
    state.pending = state.pending.map(({sent: _sent, ciphertext: _ciphertext, ...row}) => ({...row,
      seq: seqs.get(row.seq), ...(row.undoTarget ? {undoTarget: move(row.undoTarget)} : {}),
      ...(row.undoTargets ? {undoTargets: row.undoTargets.map(move)} : {})}));
    state.redo = state.redo.map(move);
    state.rejoin = old; state.token = null; state.nextSeq = state.pending.length + 1;
    inFlight = null; sentCopies.clear(); cancelTimer(retry); retry = 0;
    if (!vouched) await save();
    packet({type: 'hello', gen: state.gen, name: descriptor.name, ...(descriptor.view ? {view: true} : {}), ...comes()});
    status();
  };
  const inOwnHistory = entry => {
    if (!(state.doorBase > 0) || entry.act?.authored?.basis?.length !== 0) return entry;
    const earlier = [...state.baselineLedger?.records.filter(row => row.transaction.revision <= state.doorBase) || [],
      ...state.log.filter(row => !row.baseline && row.gen <= state.doorBase).map(row => ({transaction: {id: row.actId}, authored: row.act.authored}))];
    return earlier.length ? {...entry, act: {...entry.act, authored: {...entry.act.authored, basis: authoredBasis(earlier)}}} : entry;
  };
  const accepted = (entry, fromReplay = false) => {
    staleAccepted(entry);
    if (!Number.isSafeInteger(entry?.gen) || entry.gen < 1 || typeof entry.client !== 'string' || !entry.client ||
        !Number.isSafeInteger(entry.seq) || entry.seq < 1 || !Array.isArray(entry.splices) || entry.actId !== entry.act?.id)
      throw new Error('live_record_invalid');
    entry = inOwnHistory(entry);
    if (entry.gen <= state.gen) {
      if (fromReplay) throw new Error('live_recovery_branch_unproven');
      const known = state.log.find(row => row.gen === entry.gen);
      if (known && (known.actId !== entry.actId || known.client !== entry.client || known.seq !== entry.seq))
        throw new Error('live_record_invalid');
      return false;
    }
    if (entry.gen !== state.gen + 1) throw new Error('live_generation_gap');
    if (state.log.some(row => row.actId === entry.actId)) throw new Error('live_recovery_branch_unproven');
    let pending = state.pending, move = null;
    const sameAct = pending.findIndex(row => row.actId === entry.actId);
    if (sameAct >= 0 && (pending[sameAct].client !== entry.client || pending[sameAct].seq !== entry.seq)) {
      const head = state.rejoin ? {...pending[0], act: {...pending[0].act, author: entry.act.author}} : pending[0];
      if (sameAct !== 0 || entry.client === state.client || pending.slice(1).some(row => row.sent) ||
          placedLiveAct(head.act, head.splices) !== head.act) throw new Error('live_acknowledgement_unproven');
      const baseline = carriedLiveLedger(state.baselineLedger, state.log.filter(row => !row.baseline));
      const proposed = carriedLiveLedger(baseline, [], [head]);
      const acknowledged = carriedLiveLedger(baseline, [entry]);
      if (!liveLedgerPrefix(proposed, acknowledged)) throw new Error('live_acknowledgement_unproven');
      move = target => target.client !== state.client ? target : target.seq === head.seq
        ? {client: entry.client, seq: entry.seq} : target.seq > head.seq ? {...target, seq: target.seq - 1} : target;
      pending = pending.map((row, index) => ({...row, ...(index ? {seq: row.seq - 1} : {client: entry.client, seq: entry.seq}),
        ...(row.undoTarget ? {undoTarget: move(row.undoTarget)} : {}),
        ...(row.undoTargets ? {undoTargets: row.undoTargets.map(move)} : {})}));
    }
    const undo = inverseSplices(state.base, entry.splices);
    const localId = pending.find(row => row.client === entry.client && row.seq === entry.seq)?.localId;
    const witnessed = {...entry, undo, ...(localId ? {localTransactionId: localId} : {})};
    const result = reconcileQueue(state.base, pending, entry, [...state.log, witnessed]);
    if (result.splices.length) corrections.push({client: entry.client, actId: entry.actId, splices: result.splices, act: witnessed});
    else pendingActs.push(witnessed);
    state.base = result.base; state.text = result.text; state.pending = result.pending;
    if (move) { state.nextSeq--; state.redo = state.redo.map(move); }
    placePending();
    state.gen = entry.gen;
    state.log.push(witnessed);
    noteLedgerChanged();
    keepLate();
    canonical = null;
    received++;
    if (result.accepted) { inFlight = null; cancelTimer(retry); retry = 0; apart = ''; }
    if (vouched) vouch();
    return true;
  };
  const enqueue = value => {
    if (value.baseRevision != null && state.ui && (value.baseRevision !== state.ui.revision || value.beforeRoot !== state.ui.root))
      throw new Error('live_local_history_mismatch');
    const nextView = transformSplices(view, value.splices);
    if (nextView === null) throw new Error('live_local_source_mismatch');
    if (projection) projection.behind = true;
    if (!value.journal || value.journal.transaction.id !== value.id || !state.ui?.ledger) throw new Error('live_local_act_missing');
    if (state.late) { view = nextView; showWhole(); checkpoint(value.revision, value.root, value.journal); canonical = null; return; }
    const raw = parallelSplices(view, value.splices, {authoredRanges: true});
    const act = canonicalLiveAct(value.journal, {source: view, basis: authoredBasis(state.ui.ledger.records)});
    if (state.foreign) delete act.authored;
    if (state.formerly?.includes(act.author.id) || act.author.kind === 'human' && byDevice(act.author.id)) act.author = {...state.author};
    const pending = {client: state.client, seq: state.nextSeq, splices: raw, localId: value.id, actId: act.id, act,
      ...(!state.client || act.author.id === 'local' ? {prejoin: true} : {})};
    const navigation = value.journal?.transaction, history = [...state.log, ...state.pending];
    const effects = historyEffects([...state.ui.ledger.records, value.journal]);
    if (!effects.ok) throw new Error('live_local_effect_invalid');
    const references = effects.references.get(act.id);
    const targets = references.map(id => history.find(row => row.actId === id)).filter(Boolean);
    const target = targets.length === 1 && references.length === 1 ? targets[0] : null;
    const earlier = !!state.private?.line;
    if (earlier && act.authored?.basis.some(id => !history.some(row => row.actId === id))) delete pending.act.authored;
    if (targets.length < references.length && earlier) pending.act = standing(pending.act, true);
    else if (targets.length < references.length) {
      if (!state.client) pending.references = references;
      else throw new Error('live_undo_history_unavailable');
    } else if (target) pending.undoTarget = {client: target.client, seq: target.seq};
    else if (targets.length) pending.undoTargets = targets.map(row => ({client: row.client, seq: row.seq}));
    let authored = raw, behind = view;
    const movedCorrections = [];
    for (const correction of corrections) {
      const moved = mergeSplices(pending.actId, authored, [correction], behind);
      authored = moved.splices;
      behind = applySplices(behind, correction.splices);
      if (moved.remote.length) movedCorrections.push({...correction, splices: moved.remote[0].splices});
      else if (correction.act) pendingActs.push(correction.act);
    }
    if ((pending.undoTarget || pending.undoTargets) && view === state.text) {
      const inverse = undoQueue(state.base, state.log, state.pending, state.client, pending.seq,
        pending.undoTargets || pending.undoTarget, pending.actId);
      const same = inverse && canonicalJSON(inverse.undoTargets || [inverse.undoTarget]) ===
        canonicalJSON(pending.undoTargets || [pending.undoTarget]);
      if (same && canonicalJSON(inverse.splices) !== canonicalJSON(authored)) {
        const shown = applySplices(state.text, authored), stands = applySplices(state.text, inverse.splices);
        if (shown !== stands) movedCorrections.push({client: state.client, splices: parallelSplices(shown, [{pos: 0, removed: shown, inserted: stands}])});
        authored = inverse.splices;
        pending.act = act.authored ? {...act, authored: authoredPlacement(state.text, liveRows(state.text, authored), act.authored.basis)} : act;
      }
    }
    pending.splices = authored; corrections = movedCorrections; view = nextView;
    if (raw.length || act.metadata || effects.references.get(act.id).length) {
      state.nextSeq++; state.pending.push(pending); state.text = applySplices(state.text, pending.splices);
      if (navigation?.reverts && target) state.redo.push({client: state.client, seq: pending.seq});
      else if (navigation?.reapplies && target) state.redo.pop();
      else state.redo = [];
    }
    placePending(); keepLate();
    checkpoint(value.revision, value.root, value.journal);
    canonical = null;
  };
  const vouch = () => {
    const doorLedger = carriedLiveLedger(state.baselineLedger, state.log.filter(row => !row.baseline), [], state.base);
    if (!liveLedgerPrefix(doorLedger, vouched.ledger)) throw new Error('live_recovery_author_unproven');
    if (doorLedger.records.length < vouched.ledger.records.length) return;
    if (state.pending.length || state.base !== vouched.text || !liveLedgerPrefix(vouched.ledger, doorLedger))
      throw new Error('live_recovery_author_unproven');
    const pending = vouched, loggedIds = new Set(state.log.map(row => row.actId));
    if (pending.unsent.some(row => loggedIds.has(row.transaction.id))) throw new Error('live_recovery_branch_unproven');
    vouched = null;
    view = pending.text; corrections = []; pendingActs = [];
    checkpoint(doorLedger.head.revision, doorLedger.head.root, null, doorLedger);
    for (const row of pending.unsent) enqueue({id: row.transaction.id, splices: row.splices,
      revision: row.transaction.revision, root: row.afterHash, baseRevision: row.transaction.baseRevision,
      beforeRoot: row.beforeHash, journal: row});
    if (view !== pending.local.source || state.ui.ledger.records.length !== pending.local.ledger.records.length ||
        !liveLedgerPrefix(state.ui.ledger, pending.local.ledger)) throw new Error('live_recovery_branch_unproven');
    if (state.rejoin && state.author) {
      state.pending = state.pending.map(row => row.act.author?.id === state.rejoin
        ? {...row, act: {...row.act, author: {...state.author}}} : row);
      noteLedgerChanged(); canonical = null;
    }
  };
  const recoverAcknowledgements = () => {
    const byId = new Map(state.log.map(row => [row.actId, row]));
    if (!state.pending.some(row => byId.has(row.actId))) return;
    const firstUnaccepted = state.pending.findIndex(row => !byId.has(row.actId));
    const count = firstUnaccepted < 0 ? state.pending.length : firstUnaccepted;
    const acknowledged = state.pending.slice(0, count), remaining = state.pending.slice(count);
    if (!count || remaining.some(row => byId.has(row.actId) || row.sent)) throw new Error('live_acknowledgement_unproven');
    const baseline = carriedLiveLedger(state.baselineLedger, state.log.filter(row => !row.baseline), [], state.base);
    const ui = readLedger(state.ui.ledger, state.ui.source);
    if (!liveLedgerPrefix(baseline, ui.ledger) || ui.ledger.records.length !== baseline.records.length + remaining.length)
      throw new Error('live_acknowledgement_unproven');
    const targets = new Map();
    for (const row of acknowledged) {
      const known = byId.get(row.actId), index = state.log.indexOf(known);
      if (known.baseline || known.client === state.client || row.client !== state.client || !row.act.authored ||
          placedLiveAct(row.act, known.splices) !== row.act) throw new Error('live_acknowledgement_unproven');
      const before = carriedLiveLedger(state.baselineLedger, state.log.slice(0, index).filter(row => !row.baseline));
      const proposed = carriedLiveLedger(before, [{...known, act: row.act}]);
      if (!liveLedgerPrefix(proposed, carriedLiveLedger(before, [known]))) throw new Error('live_acknowledgement_unproven');
      targets.set(row.seq, {client: known.client, seq: known.seq});
    }
    const move = target => target.client !== state.client ? target : targets.get(target.seq) ||
      {...target, seq: target.seq - acknowledged.filter(row => row.seq < target.seq).length};
    let text = state.base;
    const pending = remaining.map((row, index) => {
      const journal = ui.ledger.records[baseline.records.length + index];
      if (journal.transaction.id !== row.actId || row.client !== state.client) throw new Error('live_acknowledgement_unproven');
      const splices = parallelSplices(text, journal.splices, {authoredRanges: true});
      text = applySplices(text, splices);
      return {...row, seq: row.seq - count, splices,
        ...(row.undoTarget ? {undoTarget: move(row.undoTarget)} : {}),
        ...(row.undoTargets ? {undoTargets: row.undoTargets.map(move)} : {})};
    });
    const carried = carriedLiveLedger(baseline, [], pending, ui.text);
    if (!liveLedgerPrefix(carried, ui.ledger)) throw new Error('live_acknowledgement_unproven');
    state.pending = pending; state.nextSeq -= count; state.redo = state.redo.map(move);
    state.text = text; corrections = state.corrections = []; canonical = null;
  };
  const contiguousSuffix = (revision, root, parent, records) => {
    for (const row of records) {
      const tx = row?.transaction;
      if (!tx || !Array.isArray(row.splices) || tx.baseRevision !== revision || tx.revision !== revision + 1 ||
          row.beforeHash !== root || tx.parent !== parent || row.splices.reduce(rootAfter, root) !== row.afterHash)
        return false;
      revision = tx.revision; root = row.afterHash; parent = tx.id;
    }
    return true;
  };
  const byDevice = id => !!state?.author && typeof id === 'string' && id !== 'local' && !id.startsWith('peer_') &&
    (descriptor?.private ? id === descriptor.device : descriptor?.handsBack === true);
  const ownUnsent = (record, allowId = state?.author?.id) => {
    const tx = record?.transaction, actor = tx?.actor;
    if (!tx || tx.documentAuthority !== state.documentId || tx.remoteTransactionId !== undefined ||
        tx.operation === 'document.remote_edit' || tx.transport !== 'platform' || tx.requestId !== null ||
        tx.turnId != null || tx.turnLabel != null || tx.turnBaseRevision !== undefined ||
        tx.contribution !== undefined || tx.contributionBaseRevision !== undefined || actor?.kind !== 'human')
      return false;
    if (allowId && actor.id === allowId) return actor.name === undefined || actor.name === state.author?.name;
    if (byDevice(actor.id)) return true;
    if (actor.id !== 'local') return false;
    const expectedName = state?.author?.name ?? descriptor?.name;
    return actor.name === undefined || (typeof expectedName === 'string' && expectedName.length > 0 && actor.name === expectedName);
  };
  const proveUnsent = (startText, startRecords, unsent, forbiddenIds, allowId = state?.author?.id) => {
    let text = startText;
    const records = startRecords.slice();
    for (const row of unsent) {
      if (!ownUnsent(row, allowId)) throw new Error('live_recovery_author_unproven');
      if (forbiddenIds.has(row.transaction.id)) throw new Error('live_recovery_branch_unproven');
      if (row.authored !== undefined && canonicalJSON(row.authored) !==
          canonicalJSON(authoredPlacement(text, row.splices, authoredBasis(records))))
        throw new Error('live_recovery_branch_unproven');
      text = transformSplices(text, row.splices);
      if (text === null) throw new Error('live_recovery_branch_unproven');
      records.push(row);
    }
    return text;
  };
  const recover = local => {
    const hasLocal = local !== undefined || Object.hasOwn(descriptor, 'local');
    if (hasLocal && (!local || typeof local !== 'object' || typeof local.source !== 'string' || !local.ledger))
      throw new Error('live_recovery_branch_unproven');
    const checked = hasLocal ? readLedger(local.ledger, local.source) : null;
    if (state.ui && Object.hasOwn(state.ui, 'ledger') && !state.ui.ledger)
      throw new Error('live_recovery_history_missing');
    const current = state.ui?.ledger ? readLedger(state.ui.ledger, view).ledger : null;
    if (current && current.documentAuthority !== state.documentId)
      throw new Error('live_recovery_branch_unproven');
    const accepted = readLedger(ledgerFor(), state.text).ledger;
    if (!current && state.pending.length) throw new Error('live_recovery_history_missing');
    let capturedBaseline = null, baselineIndex = -1;
    if (!descriptor.private && descriptor.baseline != null) {
      const base = descriptor.baseline;
      if (!base || typeof base !== 'object' || base.documentId !== state.documentId ||
          !Number.isSafeInteger(base.gen) || base.gen < 0 || typeof base.source !== 'string')
        throw new Error('live_recovery_branch_unproven');
      if (base.ledger !== undefined) {
        const captured = readLedger(base.ledger, base.source);
        if (captured.ledger.documentAuthority !== state.documentId || captured.revision !== base.gen ||
            captured.ledger.start.revision + captured.ledger.records.length !== captured.revision)
          throw new Error('live_recovery_branch_unproven');
        capturedBaseline = captured;
      }
    }
    if (!checked) {
      if (capturedBaseline && !liveLedgerPrefix(capturedBaseline.ledger, current || accepted))
        throw new Error('live_recovery_branch_unproven');
      if (!descriptor.private && descriptor.baseline && !capturedBaseline &&
          (current || accepted).head.revision < descriptor.baseline.gen)
        throw new Error('live_recovery_branch_unproven');
      return;
    }
    if (checked.ledger.documentAuthority !== state.documentId) {
      if (descriptor.requestedId || descriptor.baseline || descriptor.resumeAuthority)
        throw new Error('live_recovery_branch_unproven');
      return;
    }
    if (capturedBaseline) {
      if (!liveLedgerPrefix(capturedBaseline.ledger, checked.ledger))
        throw new Error('live_recovery_branch_unproven');
    } else if (!descriptor.private && descriptor.baseline) {
      const base = descriptor.baseline, startRev = checked.ledger.start.revision, at = base.gen - startRev;
      if (checked.revision < base.gen || at < 0 || at > checked.ledger.records.length ||
          !contiguousSuffix(startRev, checked.ledger.start.root, null, checked.ledger.records.slice(0, at)))
        throw new Error('live_recovery_branch_unproven');
      let baseText = checked.ledger.start.text;
      for (let index = 0; index < at; index++) {
        baseText = transformSplices(baseText, checked.ledger.records[index].splices);
        if (baseText === null) throw new Error('live_recovery_branch_unproven');
      }
      if (baseText !== base.source) throw new Error('live_recovery_branch_unproven');
      baselineIndex = at;
    }
    if (!current) {
      if (checked.ledger.sha256 === accepted.sha256) {
        view = local.source; corrections = []; pendingActs = [];
        checkpoint(checked.revision, checked.root, null, checked.ledger); return;
      }
      throw new Error('live_recovery_history_missing');
    }
    if (checked.ledger.sha256 === current.sha256) return;
    if (checked.ledger.sha256 === accepted.sha256) {
      view = local.source; corrections = []; pendingActs = [];
      checkpoint(checked.revision, checked.root, null, checked.ledger); return;
    }
    const known = state.ui.checkpoints.some(row => row.sha256 === checked.ledger.sha256 && row.revision === checked.revision &&
      row.root === checked.root && row.digest === sha256(local.source)) || liveLedgerPrefix(checked.ledger, current);
    if (known) {
      const splices = liveLedgerPatch(checked.ledger, current), last = current.records.at(-1)?.transaction;
      if (!last) throw new Error('live_recovery_history_missing');
      return {before: local.source, revision: checked.revision, root: checked.root,
        records: [{transaction: last, splices}], ledger: current, acts: state.log};
    }
    const committed = !descriptor.private && state.pending.length
      ? carriedLiveLedger(state.baselineLedger, state.log.filter(row => !row.baseline), [], state.base) : null;
    const candidates = accepted.records.length >= current.records.length ? [accepted, current] : [current, accepted];
    const prefix = candidates.find(value => liveLedgerPrefix(value, checked.ledger)) ||
      (committed && liveLedgerPrefix(committed, checked.ledger) ? committed : null);
    if (!prefix) throw new Error('live_recovery_branch_unproven');
    const suffix = checked.ledger.records.slice(prefix.records.length);
    if (!suffix.length || !contiguousSuffix(prefix.head.revision, prefix.head.root,
        prefix.records.at(-1)?.transaction.id ?? null, suffix))
      throw new Error('live_recovery_branch_unproven');
    let baseCount = 0;
    if (capturedBaseline) {
      if (capturedBaseline.revision > prefix.head.revision) {
        if (!liveLedgerPrefix(prefix, capturedBaseline.ledger)) throw new Error('live_recovery_branch_unproven');
        baseCount = capturedBaseline.ledger.records.length - prefix.records.length;
      } else if (!liveLedgerPrefix(capturedBaseline.ledger, prefix)) {
        throw new Error('live_recovery_branch_unproven');
      }
    } else if (baselineIndex >= 0 && baselineIndex > prefix.records.length) {
      baseCount = baselineIndex - prefix.records.length;
    }
    let split = baseCount;
    if (!descriptor.private) {
      while (split < suffix.length && suffix[split].transaction.remoteTransactionId === suffix[split].transaction.id) split++;
    }
    if (committed && prefix === committed) {
      if (!split) throw new Error('live_recovery_branch_unproven');
      const vouchedSlice = suffix.slice(0, split), pairs = rows => rows.map(({removed, inserted}) => ({removed, inserted}));
      for (const row of state.pending) {
        const match = vouchedSlice.find(record => record.transaction.id === row.actId);
        if (!match) throw new Error('live_recovery_branch_unproven');
        const tx = match.transaction;
        const sameEffect = !row.act.authored ||
          match.authored && canonicalJSON(match.authored) === canonicalJSON(row.act.authored) ||
          canonicalJSON(pairs(match.splices)) === canonicalJSON(pairs(row.act.authored.splices));
        if (!sameEffect || canonicalJSON(match.metadata ?? null) !== canonicalJSON(row.act.metadata ?? null) ||
            tx.actor?.kind !== row.act.author?.kind || tx.actor?.id !== row.act.author?.id ||
            (tx.actor?.name ?? null) !== (row.act.author?.name ?? null) || tx.createdAt !== row.act.createdAt ||
            tx.operation !== row.act.operation || (match.changeSet?.label ?? tx.label ?? null) !== (row.act.label ?? null))
          throw new Error('live_recovery_author_unproven');
      }
    }
    const forbiddenIds = new Set([...state.log.map(row => row.actId), ...state.pending.map(row => row.actId)]);
    if (!split) {
      const prefixText = readLedger(prefix).text;
      if (proveUnsent(prefixText, prefix.records, suffix, forbiddenIds) !== local.source)
        throw new Error('live_recovery_branch_unproven');
      if (prefix.sha256 !== current.sha256) {
        view = prefixText; corrections = []; pendingActs = [];
        checkpoint(prefix.head.revision, prefix.head.root, null, prefix);
      }
      for (const row of suffix) enqueue({id: row.transaction.id, splices: row.splices, revision: row.transaction.revision,
        root: row.afterHash, baseRevision: row.transaction.baseRevision, beforeRoot: row.beforeHash, journal: row});
      if (view !== local.source || state.ui.ledger.records.length !== checked.ledger.records.length ||
          !liveLedgerPrefix(state.ui.ledger, checked.ledger)) throw new Error('live_recovery_branch_unproven');
      return;
    }
    let vouchedText = readLedger(prefix).text, vouchedLedger = prefix;
    for (let index = 0; index < split; index++) {
      const row = suffix[index];
      vouchedText = transformSplices(vouchedText, row.splices);
      if (vouchedText === null) throw new Error('live_recovery_branch_unproven');
      vouchedLedger = appendLiveJournal(vouchedLedger, row, vouchedText);
    }
    readLedger(vouchedLedger, vouchedText);
    const unsent = suffix.slice(split);
    if (proveUnsent(vouchedText, vouchedLedger.records, unsent, forbiddenIds) !== local.source)
      throw new Error('live_recovery_branch_unproven');
    if (committed && prefix === committed) {
      state.nextSeq -= state.pending.length;
      state.pending = []; state.redo = []; state.text = state.base; corrections = []; pendingActs = []; canonical = null;
    }
    vouched = {ledger: vouchedLedger, text: vouchedText, unsent, local: {source: local.source, ledger: checked.ledger}};
  };
  const completeHello = async () => {
    if (older) takeOlder();
    if (vouched) vouch();
    if (vouched) throw new Error('live_recovery_author_unproven');
    if (state.expected && (state.gen !== state.expected.gen || (descriptor.private
      ? state.private.transcript !== state.expected.transcript : state.base !== state.expected.source))) throw new Error('live_snapshot_mismatch');
    if (privateFresh) {
      const earlier = earlierLiveLedger(descriptor.local?.ledger, state.baselineLedger, state.log) ||
        earlierLiveLedger(await store.beside?.(descriptor.url), state.baselineLedger, state.log);
      if (earlier) {
        state.private.earlier = true; state.baselineLedger = earlier; canonical = null;
        state.log = state.log.map(row => ({...row, act: ownersAct(row.act, earlier.records)}));
      }
      view = state.text; corrections = []; pendingActs = [];
      privateFresh = false;
    }
    delete state.expected; delete state.rejoin; before = null;
    ready = true; replaying = again = false; seldom = 60000;
    await save();
    if (!greeted) {
      greeted = true;
      emit({type: 'ready', source: view, gen: state.gen, client: state.client, author: state.author,
        documentId: descriptor.documentId, filename: descriptor.filename, docKind: descriptor.docKind, recovered: hadKept || state.pending.length > 0,
        ledger: hand(),
        initial: !hadKept && state.initial === true, acts: state.log, ...(!state.pending.length && !corrections.length && view === state.base
          ? {history: state.log.map(row => row.act)} : {})});
    }
    project();
    if (descriptor.private && !presence) presence = {anchor: 0, head: 0, composing: false};
    await sendPresence(); await send(); status();
  };
  let waiting = 0, unshown = false;
  const show = async () => { unshown = false; project(); await sendPresence(); };
  const moved = async () => { const before = saves; await send(); if (saves === before) await save(); if (waiting) unshown = true; else await show(); status(); };
  const receivePrivate = async message => {
    if (message.type === 'alive') return;
    const config = descriptor.private;
    const accept = async row => {
      if (!privateInteger(row?.gen, 1)) throw new Error('live_private_record_invalid');
      const into = older || state, line = older || state.private;
      if (row.gen <= into.gen) {
        const known = into.log.find(entry => entry.gen === row.gen);
        if (!known || known.client !== row.client || known.seq !== row.seq || known.wireDigest !== sha256(row.ciphertext) ||
            known.transcript !== row.digest) throw new Error('live_private_replay_changed');
        return false;
      }
      const result = await openPrivateRecord(config, row, {text: into.base, gen: into.gen,
        base: into.log[0]?.gen - 1 || 0, log: into.log, seen: line.seen,
        baselineRecords: state.baselineLedger.records, baselineRevision: state.baselineLedger.head.revision}, line.transcript);
      if (state.private.earlier) {
        const {entry} = result, sent = entry.client === state.client && state.pending.find(own => own.actId === entry.actId)?.sent;
        entry.act = sent ? {...entry.act, ...sent.act} : ownersAct(entry.act, state.baselineLedger.records);
      }
      if (older) {
        older.log.push({...result.entry, undo: inverseSplices(older.base, result.entry.splices)});
        older.base = applySplices(older.base, result.entry.splices); older.gen = result.entry.gen;
      } else accepted(result.entry);
      line.seen = result.seen; line.transcript = result.transcript;
      if (result.entry.splices.some(splice => splice.remove)) state.private.cut = true;
      return true;
    };
    if (message.type === 'private-hello') {
      const line = message.line ?? 0, moved = !!state.client && line !== (state.private.line ?? 0);
      if (message.id !== config.id || !privatePeer(message.client) || !privateInteger(message.gen) || !moved && message.gen < state.gen ||
          state.client && state.client !== message.client || !state.client && !privateSecret(message.token))
        throw new Error('live_private_hello_invalid');
      const opened = await openPrivateInitial(config, message.ciphertext, moved ? undefined : state.private.initialDigest);
      const initial = opened.initial, known = !!state.client && line > 0;
      if (state.documentId && state.documentId !== initial.documentId || descriptor.requestedId && descriptor.requestedId !== initial.documentId)
        throw new Error('live_document_identity_changed');
      if (!moved) { state.private.initialDigest = opened.digest; state.private.transcript ||= opened.digest; }
      descriptor.documentId = state.documentId = initial.documentId;
      descriptor.filename = state.filename = initial.filename; descriptor.docKind = initial.docKind;
      if (!known) {
        if (state.baselineLedger && state.baselineLedger.sha256 !== initial.ledger.sha256) {
          if (initial.ledger.records.length || readLedger(state.baselineLedger).text !== initial.source) throw new Error('live_private_initial_changed');
          state.private.earlier = true;
        } else state.baselineLedger = initial.ledger;
        canonical = null;
      }
      if (!state.client) {
        state.client = message.client; state.token = message.token;
        if (state.initial) {
          if (state.gen !== 0 || state.base !== initial.source) throw new Error('live_initial_baseline_invalid');
          state.pending = state.pending.map(row => ({...row, client: state.client,
            ...(row.undoTarget ? {undoTarget: {...row.undoTarget, client: row.undoTarget.client || state.client}} : {}),
            ...(row.undoTargets ? {undoTargets: row.undoTargets.map(target => ({...target, client: target.client || state.client}))} : {})}));
          corrections = corrections.map(row => row.client ? row : {...row, client: state.client,
            ...(row.act ? {act: {...row.act, client: state.client}} : {})});
          state.redo = state.redo.map(row => ({...row, client: row.client || state.client}));
        } else {
          noteLedgerChanged();
          state.base = state.text = view = initial.source; state.gen = 0; state.pending = []; state.log = [];
          state.private.seen = {}; state.private.transcript = opened.digest; privateFresh = true;
        }
      }
      state.author = privateAuthor(state.client, state.author?.name || descriptor.name || 'Guest');
      if (moved) takeLine(initial, line, opened.digest, message.had ?? 0);
      else state.private.line = line;
      if (moved) older = null;
      if (older) Object.assign(older, {base: initial.source, seen: {}, transcript: opened.digest, next: message.nextSeq, offered: message.anew === true});
      else state.private.offered = message.anew === true;
      if (message.anew === true) { packet({type: 'private-can'}); if (moved) packet({type: 'private-kept', line}); }
      if (!older) state.nextSeq = Math.max(state.nextSeq, Number(message.nextSeq) || 1);
      state.expected = {gen: message.gen, transcript: message.transcript};
      remotePeers = []; retryDelay = 300; replaying = true; return;
    }
    if (message.type === 'private-edit' || message.type === 'private-ack' || message.type === 'private-replay') {
      const rows = message.type === 'private-replay' ? message.records : [message.type === 'private-ack' ? message.record : message];
      if (!Array.isArray(rows)) throw new Error('live_private_record_invalid');
      let changed = false;
      for (const row of rows) changed = await accept(row) || changed;
      if (changed && !replaying) {await moved(); restAfterCut();}
      return;
    }
    if (message.type === 'private-ready') {
      if (!state.expected || message.gen !== state.expected.gen || message.transcript !== state.expected.transcript)
        throw new Error('live_private_transcript_mismatch');
      await completeHello(); restAfterCut(); return;
    }
    if (message.type === 'private-anew') {
      if (!privateInteger(message.line, 1) || message.line <= (state.private.line ?? 0)) throw new Error('live_private_message_invalid');
      const opened = await openPrivateInitial(config, message.ciphertext);
      if (opened.initial.documentId !== state.documentId) throw new Error('live_document_identity_changed');
      takeLine(opened.initial, message.line, opened.digest);
      await save(); packet({type: 'private-kept', line: message.line});
      await show(); await send(); status(); return;
    }
    if (message.type === 'private-presence') {
      const peer = await openPrivatePresence(config, message);
      remotePeers = [...remotePeers.filter(row => row.client !== peer.client), peer];
      if (!replaying) projectedPeers(); return;
    }
    if (message.type === 'private-left') {
      if (!privatePeer(message.client)) throw new Error('live_private_presence_invalid');
      remotePeers = remotePeers.filter(row => row.client !== message.client); projectedPeers(); return;
    }
    throw new Error('live_private_message_invalid');
  };
  const receive = async message => {
    if (!message || typeof message.type !== 'string') throw new Error('live_message_invalid');
    if (descriptor.private && !['error', 'resync'].includes(message.type)) return receivePrivate(message);
    if (message.type === 'hello') {
      if (!anew && state.client && descriptor.handsBack && message.line && message.line !== state.line)
        before = {state: {...state, log: state.log.slice()}, corrections: corrections.slice(), pendingActs: pendingActs.slice()};
      if (typeof message.source !== 'string' || !Number.isSafeInteger(message.gen) || message.gen < 0 ||
          (state.client || state.initial || state.rejoin) && !anew && message.gen < state.gen || typeof message.client !== 'string')
        throw new Error('live_hello_invalid');
      if (message.records !== undefined && !Array.isArray(message.records)) throw new Error('live_record_invalid');
      if (state.client && !state.rejoin && !anew && state.client !== message.client) throw new Error('live_identity_changed');
      if (state.documentId && state.documentId !== message.documentId || descriptor.requestedId && descriptor.requestedId !== message.documentId)
        throw new Error('live_document_identity_changed');
      descriptor.documentId = message.documentId;
      descriptor.kept = state.kept = {filename: message.filename, docKind: message.docKind};
      if (typeof message.way === 'string' && typeof message.stamp === 'string') { state.back = {way: message.way, stamp: message.stamp, ...(message.lines ? {lines: message.lines} : {})}; state.line = message.line; }
      descriptor.filename = message.filename;
      descriptor.docKind = message.docKind;
      state.documentId = message.documentId;
      state.filename = message.filename;
      state.doorBase = message.base ?? 0;
      if (anew) takeOver(message);
      else if (!state.client || state.rejoin) {
        const old = state.rejoin;
        state.client = message.client; state.token = message.token;
        if (old) {
          const bind = id => id === old || id == null ? state.client : id, target = row => ({...row, client: bind(row.client)});
          state.pending = state.pending.map(row => ({...row, client: bind(row.client), act: {...row.act, author: {...message.author}},
            ...(row.undoTarget ? {undoTarget: target(row.undoTarget)} : {}),
            ...(row.undoTargets ? {undoTargets: row.undoTargets.map(target)} : {})}));
          corrections = corrections.map(row => ({...row, client: bind(row.client), ...(row.act ? {act: {...row.act, client: bind(row.act.client)}} : {})}));
          state.redo = state.redo.map(target);
          placePending();
          for (const row of state.pending) if (row.references) {
            const history = [...state.log, ...state.pending], found = row.references.map(id => history.find(entry => entry.actId === id));
            if (found.some(entry => !entry)) throw new Error('live_undo_history_unavailable');
            if (found.length === 1) row.undoTarget = {client: found[0].client, seq: found[0].seq};
            else row.undoTargets = found.map(entry => ({client: entry.client, seq: entry.seq}));
            delete row.references;
          }
          if (state.author && state.author.id !== message.author.id) state.formerly = [...state.formerly ?? [], state.author.id].slice(-20);
          state.author = message.author;
          state.nextSeq = Math.max(state.nextSeq, Number(message.nextSeq) || 1);
          state.expected = {source: message.source, gen: message.gen};
          for (const entry of message.records || []) accepted(entry, true);
        } else if (state.initial) {
          const baselineChecked = readLedger(state.baselineLedger);
          const baseGen = state.log.length ? state.log[0].gen - 1 : state.gen, doorBase = message.base ?? 0;
          const histories = historiesFrom(state.baselineLedger, doorBase), whole = state.baselineLedger.records;
          if (!histories && whole.length) throw new Error('live_recovery_branch_unproven');
          const baselineLog = named(joinedBaselineLog(message.log, baselineChecked.text, baseGen, doorBase, whole.length ? readLedger(histories.before).text : null), whole);
          if (whole.length) {
            const {before, own} = histories;
            const doorBaseline = carriedLiveLedger(before, own === state.baselineLedger ? baselineLog : baselineLog.map(row => ({...row, act: placeless(row.act)})), [], baselineChecked.text);
            if (!liveLedgerPrefix(doorBaseline, own) || !liveLedgerPrefix(own, doorBaseline)) throw new Error('live_recovery_author_unproven');
          }
          if (state.pending.some(row => baselineLog.some(entry => entry.actId === row.actId)))
            throw new Error('live_recovery_branch_unproven');
          state.pending = state.pending.map(row => ({...row, client: state.client,
            ...(row.undoTarget ? {undoTarget: {...row.undoTarget, client: row.undoTarget.client || state.client}} : {}),
            ...(row.undoTargets ? {undoTargets: row.undoTargets.map(target => ({...target, client: target.client || state.client}))} : {})}));
          corrections = corrections.map(row => row.client ? row : {...row, client: state.client,
            ...(row.act ? {act: {...row.act, client: state.client}} : {})});
          state.redo = state.redo.map(row => ({...row, client: row.client || state.client}));
          noteLedgerChanged();
          state.log = [...baselineLog, ...state.log];
          for (const row of state.pending) if (row.references) {
            const history = [...state.log, ...state.pending], found = row.references.map(id => history.find(entry => entry.actId === id));
            if (found.some(entry => !entry)) throw new Error('live_undo_history_unavailable');
            if (found.length === 1) row.undoTarget = {client: found[0].client, seq: found[0].seq};
            else row.undoTargets = found.map(entry => ({client: entry.client, seq: entry.seq}));
            delete row.references;
          }
          state.author = message.author;
          state.nextSeq = Math.max(state.nextSeq, Number(message.nextSeq) || 1);
          state.expected = {source: message.source, gen: message.gen};
          for (const entry of message.records || []) accepted(entry, true);
        } else {
          const fresh = freshPlainLog(message);
          noteLedgerChanged();
          state.base = state.text = message.source; state.gen = message.gen; state.pending = []; state.log = fresh.log;
          state.baselineLedger = fresh.baseline; canonical = null;
          view = message.source;
          state.author = message.author;
          state.nextSeq = Math.max(state.nextSeq, Number(message.nextSeq) || 1);
        }
      } else {
        state.author = message.author;
        state.nextSeq = Math.max(state.nextSeq, Number(message.nextSeq) || 1);
        state.expected = {source: message.source, gen: message.gen};
        for (const entry of message.records || []) accepted(entry, true);
      }
      remotePeers = message.peers || [];
      retryDelay = 300; replaying = message.replaying === true;
      if (!replaying) await completeHello();
      return;
    }
    if (message.type === 'replay') {
      if (!replaying || !Array.isArray(message.records) || !message.records.length) throw new Error('live_record_invalid');
      for (const entry of message.records) accepted(entry, true);
      return;
    }
    if (message.type === 'ready') {
      if (!replaying || message.gen !== undefined && message.gen !== state.expected?.gen) throw new Error('live_snapshot_mismatch');
      await completeHello(); return;
    }
    if (message.type === 'edit') {
      if (accepted(message)) { await moved(); }
      return;
    }
    if (message.type === 'ack') {
      sentCopies.delete(message.seq);
      let changed = false;
      if (message.record) changed = accepted(message.record);
      else if (message.status === 'superseded') changed = superseded(message.seq);
      else if (!['duplicate', 'applied', 'noop'].includes(message.status)) throw new Error(message.reason || 'live_edit_refused');
      if (changed) { await moved(); }
      return;
    }
    if (message.type === 'presence') { remotePeers = message.peers || []; projectedPeers(); return; }
    if (message.type === 'changed' && message.wanted === true && descriptor.handsBack && descriptor.kept && !descriptor.private) {
      if (!handing) handBack();
      return;
    }
    if (message.type === 'changed') { emit({type: 'changed', notice: message}); return; }
    if (message.type === 'asked') { emit({type: 'asked', id: message.id, text: message.text, selection: message.selection ?? null, revision: message.revision}); return; }
    if (message.type === 'ask') { emit({type: 'ask-state', id: message.id, state: message.state}); return; }
    if (message.type === 'alive') { emit({type: 'alive'}); return; }
    if (message.type === 'context') { emit({type: 'door-context', sequence: message.sequence, isError: message.isError === true,
      structuredContent: message.structuredContent}); return; }
    if (message.type === 'error' && message.reason === 'workspace_unacknowledged') { ready = false; status(); return; }
    if (message.type === 'error' && message.reason === 'invalid_resume' && !descriptor.private && state.client && !state.rejoin) {
      await rejoin(); return;
    }
    if (message.type === 'error' && message.reason === 'edit_conflict' && staleRefusals?.socket === ws && staleRefusals.seq === message.seq) {
      if (!--staleRefusals.left) { staleRefusals = null; await send(); }
      return;
    }
    if (message.type === 'error' && message.reason === 'edit_conflict' && refusedUndo(message.seq)) {
      await save(); project(); status(); emit({type: 'undo-refused', reason: message.reason}); return;
    }
    if (message.type === 'resync' || message.type === 'error') throw new Error(message.reason || message.code || 'live_history_unavailable');
  };
  const connect = () => {
    if (stopped || lastError) return;
    ready = false; connected = false;
    const key = descriptor.key, opening = new Socket(descriptor.url, [descriptor.private ? PRIVATE_LIVE_PROTOCOL : 'rapier-live-v1', key]);
    ws = opening;
    opening.onopen = () => run(() => {
      if (ws !== opening || stopped) return;
      connected = true; busy = clock(); asking = null; gone = handing = false;
      older = descriptor.private && state.client && state.private.offered === undefined ? {gen: 0, log: []} : null;
      packet({type: 'hello', ...(anew ? {} : state.client && !state.rejoin ? {client: state.client, token: state.token, gen: older ? 0 : state.gen}
        : state.initial || state.rejoin || descriptor.private ? {gen: state.gen} : {}), ...(descriptor.private ? {} : {name: descriptor.name}), ...(descriptor.view ? {view: true} : {}), ...comes()});
      status();
    });
    opening.onmessage = event => { waiting++; return run(async () => {
      waiting--;
      if (ws !== opening || stopped || lastError) return;
      if (typeof event.data !== 'string' || event.data.length > 32 * 1024 * 1024 ||
          new TextEncoder().encode(event.data).byteLength > 32 * 1024 * 1024) throw new Error('message_too_large');
      new JsonDepthGuard(128).write(event.data);
      const message = JSON.parse(event.data);
      answered(message);
      const was = state && {state: {...state}, log: state.log?.length, corrections: corrections.slice(), pendingActs: pendingActs.slice()};
      try { await receive(message); if (unshown && !waiting) await show(); } catch (error) {
        if (!elsewhere(error)) throw apart && APART.has(error?.message) ? new Error(apart) : error;
        if (!before) {
          apart = error.message; ({state, corrections, pendingActs} = was); canonical = null;
          if (state.log) state.log.length = was.log;
        }
        joinAnew();
      }
    }); };
    opening.onerror = () => {};
    opening.onclose = event => run(() => {
      if (ws !== opening || stopped) return;
      const forgotten = event.code === 1008 && event.reason === 'document_forgotten' && comes().back, rare = forgotten && !ready;
      comesAgain(ready && (forgotten || event.code === 1012 || event.code === 4001));
      connected = ready = false; replaying = false;
      cancelTimer(retry); retry = 0;
      if (forgotten) retryDelay = 300;
      else if (event.code === 1008 || event.code === 1009) lastError ||= event.reason || (event.code === 1009 ? 'message_too_large' : 'session_unavailable');
      if (lastError === 'session_unavailable' && descriptor.key !== key) lastError = '';
      status();
      if (!lastError) {
        if (event.code === 1012) retryDelay = 300;
        reconnect = timer(connect, rare ? seldom : retryDelay);
        if (rare) seldom = Math.min(3600000, seldom * 2);
        else retryDelay = Math.min(15000, retryDelay * 2);
      }
    });
    status();
  };
  return {
    start(options) { return run(async () => {
      descriptor = options;
      const kept = await store.read();
      hadKept = !!kept;
      if (kept && kept.url !== descriptor.url) throw new Error('live_store_document_mismatch');
      state = kept || {client: '', token: '', author: null, gen: 0, nextSeq: 1, base: '', text: '', pending: [], log: []};
      if (kept?.author?.name) descriptor.name = kept.author.name;
      if (kept?.back) { descriptor.kept = kept.kept; descriptor.documentId = kept.documentId; }
      else if (!state.client && options.carried) {
        const {text, revision, documentId, way, stamp, filename, docKind} = options.carried;
        descriptor.kept = {filename, docKind}; descriptor.documentId = documentId;
        state.back = {way, stamp}; state.base = state.text = text; state.gen = revision;
      }
      if (options.stopKey != null) {
        if (typeof options.stopKey !== 'string' || !options.stopKey) throw new Error('live_stop_credential_invalid');
        state.stopKey = options.stopKey;
      }
      if (state.sharingStopped) throw new Error('sharing_stopped');
      state.redo ||= [];
      if (!!kept?.private !== !!descriptor.private && kept) throw new Error('live_store_document_mismatch');
      if (descriptor.private) {
        if (!privateId(descriptor.private.id) || !privateSecret(descriptor.private.key) ||
            descriptor.private.owner && !privateSecret(descriptor.private.owner)) throw new Error('live_private_binding_invalid');
        if (state.private?.id && state.private.id !== descriptor.private.id) throw new Error('live_store_document_mismatch');
        state.private ||= {id: descriptor.private.id, initialDigest: null, transcript: null, seen: {}, owner: null};
        if (descriptor.private.owner) {
          if (state.private.owner && state.private.owner !== descriptor.private.owner) throw new Error('live_private_owner_changed');
          state.private.owner = descriptor.private.owner;
        }
        if (state.private.stopped) throw new Error('sharing_stopped');
      }
      if (!kept && options.baseline) {
        const baseline = options.baseline, local = options.local;
        if (!baseline || typeof baseline !== 'object' || !local || typeof local !== 'object' || typeof local.source !== 'string' ||
            !local.ledger || baseline.documentId !== descriptor.requestedId || baseline.documentId !== local.ledger?.documentAuthority ||
            !Number.isSafeInteger(baseline.gen) || baseline.gen < 0 || descriptor.private && baseline.gen !== 0 ||
            typeof baseline.source !== 'string') throw new Error('live_initial_baseline_invalid');
        const localChecked = readLedger(local.ledger, local.source);
        let captured;
        if (baseline.ledger !== undefined) {
          captured = readLedger(baseline.ledger, baseline.source);
        } else if (baseline.gen === 0) {
          captured = readLedger(initialLiveLedger({documentId: baseline.documentId,
            source: baseline.source, filename: descriptor.filename, docKind: descriptor.docKind || 'markdown'}), baseline.source);
        } else {
          const startRev = localChecked.ledger.start.revision, at = baseline.gen - startRev;
          if (localChecked.revision < baseline.gen || at < 0 || at > localChecked.ledger.records.length ||
              !contiguousSuffix(startRev, localChecked.ledger.start.root, null, localChecked.ledger.records.slice(0, at)))
            throw new Error('live_initial_branch_unproven');
          let baseText = localChecked.ledger.start.text;
          for (let index = 0; index < at; index++) {
            baseText = transformSplices(baseText, localChecked.ledger.records[index].splices);
            if (baseText === null) throw new Error('live_initial_branch_unproven');
          }
          if (baseText !== baseline.source) throw new Error('live_initial_branch_unproven');
          const baseRoot = at ? localChecked.ledger.records[at - 1].afterHash : localChecked.ledger.start.root;
          captured = readLedger(exportLedger({documentAuthority: baseline.documentId, text: baseline.source,
            metadata: {filename: descriptor.filename, docKind: descriptor.docKind || 'markdown'},
            records: localChecked.ledger.records.slice(0, at), revision: baseline.gen, root: baseRoot,
            complete: localChecked.ledger.complete}), baseline.source);
        }
        if (!descriptor.private && (captured.revision !== baseline.gen ||
            captured.ledger.start.revision + captured.ledger.records.length !== captured.revision))
          throw new Error('live_initial_baseline_invalid');
        if (captured.ledger.documentAuthority !== baseline.documentId || !liveLedgerPrefix(captured.ledger, localChecked.ledger) ||
            captured.ledger.records.some((row, index) => canonicalJSON(row) !== canonicalJSON(localChecked.ledger.records[index])))
          throw new Error('live_initial_branch_unproven');
        const initialSuffix = localChecked.ledger.records.slice(captured.ledger.records.length);
        if (!contiguousSuffix(captured.revision, captured.root,
            captured.ledger.records.at(-1)?.transaction.id ?? null, initialSuffix))
          throw new Error('live_initial_branch_unproven');
        state.initial = state.prejoined = true; state.documentId = baseline.documentId; state.filename = descriptor.filename;
        state.gen = baseline.gen; state.base = state.text = view = baseline.source; state.baselineLedger = captured.ledger;
        if (proveUnsent(baseline.source, captured.ledger.records, initialSuffix,
            new Set(captured.ledger.records.map(row => row.transaction.id)), null) !== local.source)
          throw new Error('live_initial_branch_unproven');
        checkpoint(captured.revision, captured.root, null, captured.ledger);
        for (const journal of initialSuffix) enqueue({id: journal.transaction.id, splices: journal.splices,
          revision: journal.transaction.revision, root: journal.afterHash, baseRevision: journal.transaction.baseRevision,
          beforeRoot: journal.beforeHash, journal});
        await save();
      }
      if (state.documentId && descriptor.requestedId && state.documentId !== descriptor.requestedId) throw new Error('live_store_document_mismatch');
      if (state.client || state.initial || state.rejoin) {
        if (state.rejoin && state.pending.some(row => state.log.some(entry => entry.actId === row.actId)))
          throw new Error('live_resume_committed');
        if (!state.rejoin) recoverAcknowledgements();
        state.text = state.pending.reduce((text, row) => applySplices(text, row.splices), state.base);
        view = state.ui?.source ?? state.text; corrections = state.corrections || [];
        if (corrections.reduce((text, row) => applySplices(text, row.splices), view) !== state.text)
          throw new Error('live_recovery_projection_mismatch');
        const recovery = recover(options.local);
        if (!vouched) {
          await save();
          greeted = true;
          emit({type: 'ready', source: view, gen: state.gen, client: state.client, author: state.author,
            documentId: state.documentId, filename: state.filename, recovered: !!kept, initial: !kept && state.initial === true,
            acts: state.log, ledger: hand(),
            ...(recovery ? {recovery} : {}),
            ...(!state.pending.length && !corrections.length && view === state.base
              ? {history: state.log.map(row => row.act)} : {})});
        }
      }
      if (descriptor.private && !state.client && !state.initial) await save();
      connect();
    }); },
    local(value) { return run(async () => {
      if (!state?.client && !state?.initial && !state?.rejoin) throw new Error('live_not_joined');
      if (value.serial !== localSerial + 1) throw new Error('live_local_generation_gap');
      enqueue(value); localSerial = value.serial;
      await save(); project(); await sendPresence(); await send();
    }); },
    loaded(value) { return run(async () => {
      if (!value || !value.ledger) throw new Error('live_checkpoint_history_mismatch');
      const prior = state.ui?.ledger, checked = readLedger(value.ledger), incoming = checked.ledger;
      if (incoming.documentAuthority !== state.documentId || checked.revision !== value.revision || checked.root !== value.root)
        throw new Error('live_checkpoint_history_mismatch');
      if (prior && incoming.sha256 !== prior.sha256) {
        if (!liveLedgerPrefix(prior, incoming)) throw new Error('live_checkpoint_history_mismatch');
        const suffix = incoming.records.slice(prior.records.length);
        if (!suffix.length || !contiguousSuffix(prior.head.revision, prior.head.root,
            prior.records.at(-1)?.transaction.id ?? null, suffix))
          throw new Error('live_checkpoint_history_mismatch');
        const forbiddenIds = new Set([...state.log.map(row => row.actId), ...state.pending.map(row => row.actId),
          ...prior.records.map(row => row.transaction.id)]);
        if (proveUnsent(view, prior.records, suffix, forbiddenIds) !== checked.text)
          throw new Error('live_recovery_branch_unproven');
        for (const row of suffix) {
          const journal = structuredClone(row);
          delete journal.authored;
          enqueue({id: journal.transaction.id, splices: journal.splices, revision: journal.transaction.revision,
            root: journal.afterHash, baseRevision: journal.transaction.baseRevision, beforeRoot: journal.beforeHash,
            journal});
        }
        if (state.ui.revision !== incoming.head.revision || state.ui.root !== incoming.head.root || view !== checked.text)
          throw new Error('live_checkpoint_history_mismatch');
      } else {
        if (!prior) {
          const expected = handed.ledger;
          if (incoming.records.length !== expected.records.length ||
              incoming.records.length && !liveLedgerPrefix(expected, incoming))
            throw new Error('live_checkpoint_history_mismatch');
        }
        checkpoint(value.revision, value.root, null, incoming);
        if (!prior) ledgerSavedEpoch = handed.epoch;
      }
      mounted = true;
      if (state.client) state.initial = false;
      await save(); project();
    }); },
    projected(value) { return run(async () => {
      if (!projection || projection.id !== value.id) return;
      const took = clock() - handedAt; restUntil = took > 120 ? clock() + Math.min(2000, 3 * took) : 0;
      if (value.reason) throw new Error(value.reason);
      const completed = value.ok ? projection.acts.map(row => row.actId).filter(id => undoReplies.has(id)) : [];
      if (value.ok) {
        view = projection.text; corrections = corrections.slice(projection.correctionCount);
        if (!value.ledger || value.ledger.sha256 !== projection.ledger.sha256) throw new Error('live_projection_history_mismatch');
        checkpoint(value.revision, value.root, null, value.ledger);
        pendingActs = pendingActs.slice(projection.actCount);
        delete state.aside; delete state.foreign;
        if (projection.late) delete state.late;
      }
      projection = null;
      if (waits) { waits = false; joinAnew(); return; }
      await save();
      for (const actId of completed) finishUndo(actId, true);
      project(); await sendPresence();
    }); },
    presence(value) { return run(async () => { presence = value; await sendPresence(); }); },
    saved(value) { return run(() => emit({type: 'saved', id: value.id, documentId: state?.documentId || '', gen: state?.gen ?? 0, text: state?.base ?? '',
      taken: (state?.log || []).slice(-200).map(row => row.actId)})); },
    check() { return run(() => { if (ready && !descriptor.private) packet({type: 'check'}); }); },
    ask(value) { return run(() => { if (ready && !descriptor.private) packet(value.state === 'posted' ? {type: 'ask', id: value.id, state: 'posted'} : {type: 'ask', id: value.id, text: value.text, selection: value.selection ?? null}); }); },
    'door-context'(value) { return run(() => {
      if (!(ready && !descriptor.private && packet({type: 'context', args: value.args})))
        emit({type: 'door-context', sequence: value.args?.sequence, unsent: true});
    }); },
    rename(value) { return run(async () => {
      if (!state?.client || state.author?.kind !== 'human') throw new Error('live_not_joined');
      state.author = privateAuthor(state.client, value.name); descriptor.name = value.name;
      await save();
      if (descriptor.private) await sendPresence();
      else {
        const previous = ws; ws = null;
        if (previous?.readyState === 0) {
          previous.onopen = () => { try { previous.close(1000, 'renamed'); } catch (_) {} };
          previous.onerror = () => {}; previous.onmessage = () => {}; previous.onclose = () => {};
        } else previous?.close(1000, 'renamed');
        cancelTimer(reconnect); reconnect = 0; connect();
      }
      status();
    }); },
    undo(value = {}) { return run(async () => {
      if (!state?.client && !state?.initial && !state?.rejoin) return emit({type: 'undo', id: value.id, changed: false});
      const seen = history();
      let target = value.redo ? redoRef(state.redo.at(-1)) : value.target;
      if (target?.actId) {
        const found = seen.log.find(row => row.actId === target.actId);
        if (!found) return emit({type: 'undo', id: value.id, changed: false});
        target = {client: found.client, seq: found.seq};
      }
      if (value.redo && !target) return emit({type: 'undo', id: value.id, changed: false});
      const id = state.documentId.slice(0, 48) + ':' + crypto.randomUUID();
      let next = undoQueue(state.base, seen.log, seen.pending, state.client, seen.seq, target, id);
      if (!next) return emit({type: 'undo', id: value.id, changed: false});
      const group = !target && !value.redo ? typingBurst(next.undoTarget, Number.isSafeInteger(value.since) ? value.since : 0, seen) : null;
      if (group) next = undoQueue(state.base, seen.log, seen.pending, state.client, seen.seq, group, id) || next;
      const acts = [...seen.log, ...seen.pending];
      const originals = (next.undoTargets || [next.undoTarget]).map(ref => acts.find(row => row.client === ref.client && row.seq === ref.seq));
      if (originals.some(row => !row?.actId)) throw new Error('live_undo_history_unavailable');
      const plain = !!state.before?.length && originals.some(row => past().old(row));
      if (state.before?.length) {
        next = {...next, seq: state.nextSeq};
        if (!plain) {
          if (next.undoTarget) next.undoTarget = past().back(next.undoTarget);
          if (next.undoTargets) next.undoTargets = next.undoTargets.map(past().back);
        } else {
          delete next.undoTarget; delete next.undoTargets;
          state.undid = {...state.undid, [id]: originals.map(row => row.actId)};
        }
      }
      const original = originals.at(-1);
      const ledger = ledgerFor();
      const author = state.author || {kind: 'human', id: 'local', ...(descriptor.name ? {name: descriptor.name} : {})};
      const act = plain ? {id, author: {...author}, createdAt: clock(), operation: 'document.edit'} : {id, author: {...author},
        createdAt: clock(), operation: 'document.undo',
        ...(originals.length > 1 ? {sourceTransactionId: null, sourceTransactionIds: originals.map(row => row.actId)}
          : {sourceTransactionId: original.actId, sourceTransactionIds: [original.actId]}),
        authored: authoredPlacement(state.text, liveRows(state.text, next.splices), authoredBasis(ledger.records))};
      Object.assign(next, {actId: id, localId: id, act, ...(!state.client || author.id === 'local' ? {prejoin: true} : {})});
      if (value.redo) state.redo.pop();
      else state.redo.push(plain ? {client: state.client, seq: past().ref({client: state.client, seq: next.seq}).seq, before: true}
        : {client: state.client, seq: next.seq});
      state.nextSeq++; state.pending.push(next); state.text = applySplices(state.text, next.splices);
      canonical = null;
      corrections.push({client: state.client, actId: id, splices: next.splices, act: {client: state.client, seq: next.seq,
        author, actId: id, at: act.createdAt, splices: next.splices, act,
        ...(next.undoTargets ? {undoTargets: next.undoTargets} : next.undoTarget ? {undoTarget: next.undoTarget} : {}), localUndo: true,
        localRedo: value.redo === true}});
      undoReplies.set(id, value.id);
      await save(); project(); await send();
    }); },
    reconnect() { return run(() => {
      if (stopped || lastError || ws?.readyState === 1) return;
      cancelTimer(reconnect); reconnect = 0; connect();
    }); },
    credential(value) { return run(() => {
      if (typeof value.key !== 'string' || !value.key || value.key === descriptor.key) return;
      descriptor.key = value.key;
      if (lastError && !['session_unavailable', 'workspace_unacknowledged'].includes(lastError)) { status(); return; }
      if (!lastError && (ws?.readyState === 0 || ws?.readyState === 1)) return;
      lastError = '';
      const old = ws; ws = null;
      old?.close(1000, 'renewed');
      cancelTimer(reconnect); reconnect = 0; connect();
    }); },
    stop(value = {}) { return run(async () => {
      const owner = descriptor.private ? state.private?.owner : state.stopKey;
      if (!owner || typeof fetcher !== 'function') {
        emit({type: 'stop', id: value.id, stopped: false, reason: 'live_stop_unavailable'}); return;
      }
      try {
        const url = new URL(descriptor.url);
        url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
        if (descriptor.private) {
          if (!url.pathname.endsWith('/socket')) throw new Error('live_stop_unavailable');
          url.pathname = url.pathname.slice(0, -7) + '/stop';
        } else url.pathname = url.pathname.replace(/\/$/, '') + '/stop';
        const response = await fetcher(url.href, {method: 'POST', headers: {'X-Rapier-Live-Owner': owner}});
        const result = await response.json();
        if (!response.ok || result.stopped !== true || descriptor.private && result.id !== descriptor.private.id)
          throw new Error(result.reason || 'live_stop_unconfirmed');
        if (descriptor.private) state.private.stopped = true; else state.sharingStopped = true;
        await save();
        lastError = 'sharing_stopped'; stopped = true; connected = ready = false;
        for (const actId of undoReplies.keys()) finishUndo(actId, false);
        cancelTimer(reconnect); cancelTimer(retry); reconnect = retry = 0;
        ws?.close(1000, 'sharing_stopped');
        emit({type: 'stop', id: value.id, stopped: true}); status();
      } catch (error) {emit({type: 'stop', id: value.id, stopped: false, reason: error.message || 'live_stop_unconfirmed'});}
    }); },
    close() { return run(async () => {
      for (const actId of undoReplies.keys()) finishUndo(actId, false);
      stopped = true; connected = ready = false;
      cancelTimer(reconnect); cancelTimer(retry); cancelTimer(cutTimer); reconnect = retry = cutTimer = 0;
      if (ws) {
        const closing = ws; ws = null;
        if (closing.readyState === 0) {
          closing.onopen = () => { try { closing.close(1000, 'left'); } catch (_) {} };
          closing.onerror = () => {};
          closing.onmessage = () => {};
          closing.onclose = () => {};
        } else {
          try { closing.close(1000, 'left'); } catch (_) {}
        }
      }
      await store.close(); status();
    }); },
  };
}

export function installLiveWorker(scope) {
  let client, port = null;
  scope.onmessage = event => {
    const value = event.data;
    if (value?.type === 'invitation' && !client) {
      const {documentId, filename, docKind, source, ledger} = value;
      void createPrivateInvitation({documentId, filename, docKind, source, ledger}).then(invitation =>
        scope.postMessage({type: 'invitation', requestId: value.requestId, invitation}), error =>
        scope.postMessage({type: 'invitation', requestId: value.requestId, error: error.message || 'live_private_create_failed'}));
    } else if (value?.type === 'start' && !client) {
      if (typeof value.custodyKey === 'string' && value.custodyKey && !value.private) port = portSocket(message => scope.postMessage(message));
      client = createLiveClient({post: message => scope.postMessage(message), socket: port || soundSocket(scope.WebSocket),
        store: durableStore(scope.indexedDB, value.scope + ':live', value.slot), clock: () => Date.now(),
        timer: (fn, ms) => scope.setTimeout(fn, ms), cancelTimer: id => scope.clearTimeout(id),
        fetch: (...args) => scope.fetch(...args)});
      void client.start(value);
    } else if (value?.type === 'socket' && port) {
      port.receive(value);
    } else if (client && ['local', 'loaded', 'projected', 'presence', 'saved', 'check', 'ask', 'door-context', 'rename', 'undo', 'reconnect', 'credential', 'stop', 'close'].includes(value?.type)) {
      void client[value.type](value);
    }
  };
}
