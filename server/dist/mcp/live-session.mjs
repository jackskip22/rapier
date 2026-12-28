// SPDX-License-Identifier: AGPL-3.0-only
import {createKernel, canonicalJson, admissibleText, transformSplices, signedStands, underSignature, standsRow, signsStill, unseenBy, paperBefore, asWritten} from '../agent/kernel.mjs';
import {createDoc, applyEdit, rebasePresence, undoEdit, parallelSplices} from '../kernel/live-merge.mjs';
import {validateLiveAct, placedLiveAct} from '../kernel/live-act.mjs';
import {_rapierHistoryEffects, _rapierTransformMetadata, _rapierMetadataState, _rapierMetadataDelta} from '../kit/ledger/journal-records.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {resolveCaller, base64url} from '../agent/door-identity.mjs';
import {mintEditorKey, verifyEditorKey, unexpiredEditorKey, sealCustodyKey, sealWay, openWay, editorSecretUsable, EDITOR_KEY_LIFETIME_MS} from './editor-keys.mjs';
import {mint, goesOn} from './stamp.mjs';
import {sourceHash} from './custody-wire.mjs';
import {getTool} from '../agent/catalog.mjs';
import {validateInput} from '../agent/validate-input.mjs';
import {JsonDepthGuard} from '../kit/json-depth.mjs';
import {admittedUtf8Frame} from './live-admission.mjs';
import {jsonUtf8Bytes} from '../kit/json-utf8-bytes.mjs';

export const LIVE_PROTOCOL = 'rapier-live-v1';
export const LIVE_LIMITS = Object.freeze({frameBytes: 32 * 1024 * 1024, replayBytes: 1024 * 1024,
  composingMs: 15000, helloMs: 15000, contextBytes: 4 * 1024 * 1024, heldContextMs: 10 * 60 * 1000});
const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const names = (rows, most) => Array.isArray(rows) && rows.length <= most && rows.every(row => typeof row === 'string' && row.length <= 64);
export const passed = lines => !!lines && typeof lines === 'object' && names(lines.path, 32) && names(lines.acts, 256);
const integer = value => Number.isSafeInteger(value) && value >= 0;
const known = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
const secret = () => base64url(crypto.getRandomValues(new Uint8Array(32)));
const refused = (reason, nonMutating = false) => Object.assign(new Error(reason), {liveReason: reason, nonMutating});
const label = value => typeof value === 'string' && value.length > 0 && [...value].length <= 80 && !/[\u0000-\u001f\u007f]/.test(value);

export const LIVE_SESSION_PRUNE = 256;
export function liveRetireBound(env) {
  const value = env?.LIVE_RETIRE_SESSIONS;
  if (value === 'on') return LIVE_SESSION_PRUNE;
  return /^[0-9]{1,3}$/.test(value ?? '') && +value >= 2 && +value <= LIVE_SESSION_PRUNE ? +value : 0;
}
export function retiredSessions(state, connected, bound = LIVE_SESSION_PRUNE) {
  const sessions = state.live.sessions;
  if (sessions.length < bound) return sessions;
  const keep = new Set(connected.filter(Boolean));
  for (const row of state.journal) if (row.live?.client) keep.add(row.live.client);
  return sessions.filter(row => keep.has(row.client));
}

function compactRequest(request, row) {
  return {...request, splices: request.splices.map(splice => {
    if (!splice.insert) return {...splice};
    for (let index = 0; index < row.splices.length; index++) {
      const at = row.splices[index].inserted.indexOf(splice.insert);
      if (at >= 0) return {...splice, insert: [index, at, splice.insert.length]};
    }
    return {...splice};
  })};
}
function expandedRequest(row) {
  return {...row.live.request, splices: row.live.request.splices.map(splice => {
    if (typeof splice.insert === 'string') return {...splice};
    const [index, at, length] = splice.insert;
    const text = row.splices[index]?.inserted;
    if (![index, at, length].every(integer) || typeof text !== 'string' || at + length > text.length) throw refused('journal_source_mismatch');
    return {...splice, insert: text.slice(at, at + length)};
  })};
}

export const jsonBytes = (value, limit = LIVE_LIMITS.frameBytes) => jsonUtf8Bytes(value, limit);

function participant(row, state) {
  const kind = row.actor === 'agent' ? 'agent' : row.actor === 'system' ? 'system' : 'human';
  const name = kind === 'agent' ? row.hostAgent || row.agent || 'Agent' : kind === 'human' ? 'Person' : 'Rapier';
  if (row.author?.id && row.author.kind === row.actor)
    return {...row.author, name: label(row.author.name) ? row.author.name : label(name) ? name : kind === 'agent' ? 'Agent' : 'Person'};
  const identity = JSON.stringify([String(row.transport || 'platform'), kind, String(row.principal || 'session')]);
  return {id: state?.authorIdentities?.[identity] || 'author_' + crypto.randomUUID().replaceAll('-', ''),
    name: label(name) ? name : kind === 'agent' ? 'Agent' : 'Person', kind};
}

function liveJournal(row) {
  const value = {id: row.id, actor: row.actor, author: {...row.author}, baseRevision: row.baseRevision,
    revision: row.revision, operation: row.operation, splices: structuredClone(row.splices), createdAt: row.createdAt ?? null};
  for (const key of ['metadata', 'authored', 'label', 'turnId', 'turnLabel', 'affectedBlockIds',
    'sourceTransactionId', 'sourceTransactionIds', 'reverts', 'reapplies'])
    if (row[key] !== undefined) value[key] = structuredClone(row[key]);
  return value;
}

function record(entry, row) {
  return {type: 'edit', client: entry.client, seq: entry.seq, gen: entry.gen, splices: entry.splices,
    author: row.live.author, actId: row.id, at: row.createdAt, undoes: entry.undoes,
    act: liveJournal(row)};
}

export function preflightLiveEditAck(entry, row, seq, gen, limit = LIVE_LIMITS.frameBytes) {
  const ack = {type: 'ack', seq, gen, status: 'applied', record: record(entry, row)};
  const retryOverhead = 'duplicate'.length - 'applied'.length;
  if (jsonBytes(ack, limit - retryOverhead) > limit - retryOverhead) throw refused('message_too_large');
  return ack;
}

export const FORGOTTEN_WAIT_MS = 8000;
const UNHEARD_MS = 1500;
const LIVE_GRANT_RENEW_MS = 60 * 60 * 1000;
export const LIVE_SOCKET_LIMITS = Object.freeze({peers: 32, joinsPerMinute: 64});
export const PRESENCE_FANOUT_MS = 100;

const listened = ({revision, agent, waiting, pairing}) => JSON.stringify([revision, agent, waiting, !!pairing]);
export class LiveSessions {
  constructor(owner) { this.owner = owner; this.cached = null; this.prepared = new WeakMap(); this.joinWindow = {start: 0, count: 0}; this.nextPresenceFanout = 0; this.presenceTimer = null; this.asking = 0; this.newest = -1; this.left = 0; this.heard = 0; this.copies = []; }

  sockets() { return (this.owner.ctx.getWebSockets?.() || []).filter(socket => socket.readyState === 1 && !this.attachment(socket)?.returnLine); }
  attachment(socket) { try { return socket.deserializeAttachment(); } catch { return null; } }
  close(socket, code = 1008, reason = 'session_unavailable') { try { socket.close(code, reason); } catch {} }
  forgottenPage(socket) {
    const attached = this.attachment(socket);
    return !!attached && !attached.reclaiming && !attached.access && attached.root === sha256(this.owner.env.EDITOR_KEY_SECRET) && attached.expiresAt >= Date.now();
  }
  async wanted(ms = FORGOTTEN_WAIT_MS, signal, unheard = ms) {
    const sockets = this.sockets().filter(socket => this.forgottenPage(socket));
    if (!sockets.length && (!this.asking || this.heard && Date.now() - this.heard >= ms)) return null;
    this.asking++;
    try {
      for (const socket of sockets) {
        const attached = this.attachment(socket);
        this.newest = Math.max(this.newest, attached.sentGen ?? -1);
        const ask = attached.custody === true ? {type: 'recall'} : {type: 'changed', forgotten: true, wanted: true};
        try { socket.send(JSON.stringify(ask)); socket.serializeAttachment({...attached, asked: true}); } catch {}
      }
      const began = Date.now(), left = () => (this.heard >= began ? began + ms : this.heard && !sockets.length ? this.heard + ms : began + unheard) - Date.now(), stands = () => { const head = this.owner.ctx.storage.kv.get('head'); return !!head && !(head.revision === head.restoredRevision && head.revision < this.newest); };
      while (left() > 0 && !signal?.aborted) {
        if (stands()) return true;
        if (this.owner.changes?.next) await this.owner.changes.next(Math.max(1, left()), signal);
        else await new Promise(done => setTimeout(done, Math.min(100, Math.max(1, left()))));
      }
      return Boolean(this.owner.ctx.storage.kv.get('head'));
    } finally { if (!--this.asking) { this.newest = -1; this.left = 0; this.heard = 0; } }
  }
  hasLeft(socket) {
    const attached = this.attachment(socket);
    if (!this.asking || !attached?.asked || attached.reclaiming) return;
    this.heard = Date.now();
    const last = this.copies.findLast(copy => copy.at > Date.now() - 1000);
    if (last) last.answers(); else this.left++;
  }
  async brought(args, signal) {
    if (this.owner.ctx.keepsNothing !== true || this.owner.ctx.storage.kv.get('head')) return false;
    const given = this.sockets().filter(socket => this.forgottenPage(socket)).map(socket => this.attachment(socket));
    if (!this.asking && given.every(row => typeof row.line === 'string' && row.line === args?.line && args.revision >= row.sentGen)) return false;
    if (this.left > 0) { this.left--; return false; }
    if (!this.asking) return await this.wanted(undefined, signal, UNHEARD_MS) === true;
    let copy; const answers = new Promise(done => { copy = {at: Date.now(), answers: () => { this.copies.splice(this.copies.indexOf(copy), 1); done(false); }}; });
    this.copies.push(copy);
    try { return await Promise.race([answers, this.wanted(undefined, signal, UNHEARD_MS)]) === true; } finally { this.copies = this.copies.filter(row => row !== copy); }
  }
  askFirst(socket, message) {
    const attached = this.attachment(socket);
    if (this.owner.ctx.keepsNothing !== true || attached?.reclaiming !== true || attached.waited || this.owner.ctx.storage.kv.get('head')) return;
    const own = typeof message === 'string' && message.length < 4096 && /"back":true/.test(message);
    return this.wanted(undefined, undefined, own ? UNHEARD_MS : undefined).then(behind => { try { socket.serializeAttachment({...attached, waited: true, ...(behind ? {behind} : {})}); } catch {} });
  }
  reset() { this.cached = null; this.prepared = new WeakMap(); }
  joinAdmission(now = Date.now()) {
    if (this.sockets().length >= LIVE_SOCKET_LIMITS.peers) return 'session_full';
    if (now < this.joinWindow.start || now - this.joinWindow.start >= 60000)
      this.joinWindow = {start: now, count: 0};
    if (this.joinWindow.count >= LIVE_SOCKET_LIMITS.joinsPerMinute) return 'session_busy';
    this.joinWindow.count++;
    return null;
  }
  binding(head, connection = '') { return {workspace: head.documentId, connection: 'live:' + head.capabilityHash + connection}; }
  stopBinding(head, connection = '') { return {workspace: head.documentId, connection: 'live-stop:' + head.capabilityHash + connection}; }
  async grant(head, authority = {}) {
    if (head.liveStopped || head.agentAccess === false) return {stopped: true};
    if (this.owner.env.ACCESS_PROFILE === true) {
      const access = authority.access;
      if (access?.kind !== 'browser' || head.ownerKey !== sha256(access.ownerId) || !await this.owner.env.accessCurrent(access)) return null;
      return {key: access.principalId, stopKey: access.principalId,
        ...(this.owner.relay?.enabled() ? {custodyKey: access.principalId} : {})};
    }
    const now = Date.now(), grant = authority.oauthGrant;
    if (grant && !grant.scopes?.includes('rapier:write')) return null;
    let connection = '', issuedAt = now;
    if (grant) {
      connection = ':' + authority.connectionKey;
      const held = head.liveGrants?.[authority.connectionKey];
      if (held && held.at <= now && now - held.at < LIVE_GRANT_RENEW_MS && canonicalJson(held.grant) === canonicalJson(grant)) issuedAt = held.at;
      else {
        let grantDay = null;
        if (typeof this.owner.recordHeadRows === 'function') {
          try { grantDay = this.owner.recordHeadRows(head, 1); } catch { return null; }
        }
        head.liveGrants = Object.fromEntries(Object.entries(head.liveGrants || {}).filter(([, row]) => row.at + EDITOR_KEY_LIFETIME_MS > now));
        head.liveGrants[authority.connectionKey] = {grant, at: now};
        this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', head));
        if (grantDay) await this.owner.reportRows?.(grantDay, 1);
      }
    }
    const baseCustodyKey = this.owner.relay?.enabled()
      ? await mintEditorKey(this.owner.env.EDITOR_KEY_SECRET, issuedAt, this.owner.relay.binding(head, connection)) : null;
    const objectAddress = head.objectAddress || this.owner.objectAddress;
    const custodyKey = baseCustodyKey && typeof head.prefix === 'string'
      ? await sealCustodyKey(this.owner.env.EDITOR_KEY_SECRET, baseCustodyKey, {
        documentId: head.documentId,
        capabilityHash: head.capabilityHash,
        ownerKey: head.ownerKey,
        prefix: head.prefix,
        ...(head.bearer ? {bearer: true} : {}),
        ...(objectAddress ? {objectAddress} : {}),
        filename: head.filename || 'Untitled.md',
        docKind: head.docKind || 'markdown',
        pairEpoch: head.pairEpoch || 0,
        ...(head.rotations ? {rotations: head.rotations} : {}),
        ...(grant ? {grant, connectionKey: authority.connectionKey, grantAt: issuedAt} : {}),
      }) : baseCustodyKey;
    return {key: await mintEditorKey(this.owner.env.EDITOR_KEY_SECRET, issuedAt, this.binding(head, connection)),
      stopKey: await mintEditorKey(this.owner.env.EDITOR_KEY_SECRET, issuedAt, this.stopBinding(head, connection)),
      ...(custodyKey ? {custodyKey} : {}),
      ...await this.wayFor(head, grant && {grant, grantRow: {connection: authority.connectionKey, at: issuedAt}}, issuedAt)};
  }
  async admit(head, key, bind, access) {
    if (this.owner.env.ACCESS_PROFILE === true) return access?.kind === 'browser' && key === access.principalId &&
      head.ownerKey === sha256(access.ownerId) && await this.owner.env.accessCurrent(access)
      ? {ok: true, issuedAt: access.issuedAt, expiresAt: access.expiresAt, access} : {ok: false};
    const now = Date.now(), secret = this.owner.env.EDITOR_KEY_SECRET;
    const verdict = await verifyEditorKey(secret, key, now, bind(head));
    if (verdict.ok) return verdict;
    for (const [connection, row] of Object.entries(head.liveGrants || {})) {
      const bound = await verifyEditorKey(secret, key, now, bind(head, ':' + connection));
      if (bound.ok) return await this.owner.grantCurrent(row.grant) ? {...bound, grant: row.grant, grantRow: {connection, at: row.at}} : {ok: false};
    }
    return verdict;
  }
  async stop(request) {
    this.owner.relay?.rehydrate?.();
    const head = this.owner.ctx.storage.kv.get('head');
    if (!head || head.expiresAt <= Date.now()) return new Response(null, {status: 410});
    let access;
    if (this.owner.env.ACCESS_PROFILE === true) {
      try {access = this.owner.requestAuthority(request).access;} catch {return new Response(null, {status: 403});}
    }
    const verdict = await this.admit(head, request.headers.get('X-Rapier-Live-Owner'), this.stopBinding.bind(this), access);
    if (!verdict.ok) return new Response(null, {status: 403});
    await this.end(head, access);
    return new Response(JSON.stringify({stopped: true}), {headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}});
  }

  async end(head, access) {
    const {custody: _custody, rehydrated: _rehydrated, ...current} = head;
    const next = {...current, liveStopped: true, agentAccess: false};
    if (head.parts) {
      await this.owner.persist(next, this.owner.readState(head), this.owner.readJournal(), false, null, undefined,
        access ? {ownerKey: head.ownerKey, access} : null);
    } else {
      if (this.owner.env.ACCESS_PROFILE === true && typeof this.owner.beforePersist === 'function')
        await this.owner.beforePersist(next, null, null, access ? {ownerKey: head.ownerKey, access} : null);
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', next));
      await this.owner.ctx.storage.sync();
    }
    await this.owner.agentsOff?.keep(next);
    for (const socket of this.sockets()) {
      this.send(socket, {type: 'error', reason: 'sharing_stopped'});
      this.close(socket, 1008, 'sharing_stopped');
    }
  }

  append(doc, row) {
    const actual = transformSplices(doc.text, row.splices);
    if (actual === null || row.baseRevision !== doc.gen || row.revision !== doc.gen + 1) throw refused('journal_source_mismatch');
    if (!row.live) {
      const author = participant(row), seq = (doc.seen[author.id]?.seq || 0) + 1;
      row.live = {client: author.id, seq, author,
        request: compactRequest({gen: doc.gen, splices: parallelSplices(doc.text, row.splices, {authoredRanges: true}), agent: row.actor === 'agent'}, row)};
    }
    const result = applyEdit(doc, {...expandedRequest(row), client: row.live.client, seq: row.live.seq, actId: row.id}, {door: true});
    if (result.status !== 'applied' || result.gen !== row.revision || result.state.text !== actual) throw refused('journal_source_mismatch');
    const entry = result.state.log.at(-1);
    const targets = this.undoTargets(doc, row);
    if (targets.some(gen => gen === undefined) || new Set(targets).size !== targets.length ||
        entry.undoes.length && canonicalJson(entry.undoes) !== canonicalJson(targets)) throw refused('journal_source_mismatch');
    entry.undoes = targets;
    entry.actId = row.id; entry.record = record(entry, row);
    return result.state;
  }

  undoTargets(doc, row) {
    const named = row.sourceTransactionIds || row.sourceTransactionId || row.reverts || row.reapplies;
    if (!named) {
      if (typeof row.id !== 'string' || !row.id || doc.log.some(item => item.actId === row.id)) throw refused('journal_source_mismatch');
      return [];
    }
    const effects = _rapierHistoryEffects([...doc.log.map(item => ({transaction: item.record.act})), {transaction: row}]);
    if (!effects.ok) throw refused('journal_source_mismatch');
    const ids = effects.references.get(row.id);
    if (!ids) throw refused('journal_source_mismatch');
    return ids.map(id => doc.log.find(item => item.actId === id)?.gen);
  }

  fillLive(state, from, text, gen) {
    const lastSeq = new Map();
    for (let i = 0; i < from; i++) {
      const prior = state.journal[i].live;
      if (prior) lastSeq.set(prior.client, prior.seq);
    }
    for (let i = from; i < state.journal.length; i++) {
      const row = state.journal[i];
      const actual = transformSplices(text, row.splices);
      if (actual === null || row.baseRevision !== gen || row.revision !== gen + 1) throw refused('journal_source_mismatch');
      if (!row.live) {
        const author = participant(row);
        const seq = lastSeq.has(author.id) ? lastSeq.get(author.id) + 1 : 1;
        row.live = {client: author.id, seq, author,
          request: compactRequest({gen, splices: parallelSplices(text, row.splices, {authoredRanges: true}), agent: row.actor === 'agent'}, row)};
      }
      lastSeq.set(row.live.client, row.live.seq);
      text = actual;
      gen = row.revision;
    }
    if (gen !== state.revision || text !== state.text) throw refused('journal_source_mismatch');
  }

  ensureLive(state) {
    let text = state.text;
    for (let index = state.journal.length - 1; index >= 0; index--) {
      text = transformSplices(text, state.journal[index].splices, true);
      if (text === null) throw refused('journal_source_mismatch');
    }
    this.fillLive(state, 0, text, state.journal[0]?.baseRevision ?? state.revision);
  }

  projectHeadless(state, previous) {
    if (!previous) { this.ensureLive(state); this.cached = null; return; }
    let start = 0;
    while (start < state.journal.length && state.journal[start].live) start++;
    if (start === state.journal.length) {
      if (state.revision !== previous.revision || state.text !== previous.text) throw refused('journal_source_mismatch');
      this.cached = null;
      return;
    }
    if (state.journal[start].baseRevision !== previous.revision) { this.ensureLive(state); this.cached = null; return; }
    this.fillLive(state, start, previous.text, previous.revision);
    this.cached = null;
  }

  document(state) {
    if (this.cached?.gen === state.revision && this.cached.text === state.text) return this.cached;
    let text = state.text;
    for (let index = state.journal.length - 1; index >= 0; index--) {
      if (!state.journal[index].live) throw refused('live_history_unavailable');
      text = transformSplices(text, state.journal[index].splices, true);
      if (text === null) throw refused('journal_source_mismatch');
    }
    let doc = createDoc(text);
    const base = state.journal[0]?.baseRevision ?? state.revision;
    doc = {...doc, base, gen: base};
    for (const row of state.journal) doc = this.append(doc, row);
    if (doc.text !== state.text || doc.gen !== state.revision) throw refused('journal_source_mismatch');
    this.cached = doc;
    return doc;
  }

  prepare(state, previous) {
    if (!previous) {
      state.live = Array.isArray(state.live?.sessions) ? state.live : {sessions: []};
      if (state.journal.length) {
        this.ensureLive(state);
        const doc = this.document(state);
        this.prepared.set(state, doc);
        return this.sockets().length ? doc : null;
      }
    } else if (!state.live || !Array.isArray(state.live.sessions)) throw refused('live_history_unavailable');
    const preparedAdvance = !!previous && state.journal.every(row => row.live) &&
      (state.revision !== previous.revision || state.text !== previous.text);
    if (!this.sockets().length && !preparedAdvance) { this.projectHeadless(state, previous); return null; }
    const held = this.prepared.get(state);
    if (held?.gen === state.revision && held.text === state.text) return held;
    let doc = previous ? this.document(previous) : {...createDoc(state.text), gen: state.revision, base: state.revision};
    if (previous) for (const row of state.journal) if (row.revision > doc.gen) doc = this.append(doc, row);
    if (doc.gen !== state.revision || doc.text !== state.text) throw refused('journal_source_mismatch');
    this.cached = doc;
    this.prepared.set(state, doc);
    return doc;
  }

  accessAttachment(socket, head) {
    const attached = this.attachment(socket), now = Date.now();
    return attached && head && !head.liveStopped && head.agentAccess !== false &&
      head.expiresAt > now && attached.capabilityHash === head.capabilityHash && attached.access?.kind === 'browser' &&
      head.ownerKey === sha256(attached.access.ownerId) && attached.expiresAt > now &&
      (attached.client || attached.helloBy >= now) ? attached : null;
  }

  valid(socket, head) {
    if (this.attachment(socket)?.reclaiming) return null;
    if (this.owner.env.ACCESS_PROFILE === true) {
      const attached = this.accessAttachment(socket, head);
      return attached && this.owner.env.accessLease(attached.access) > Date.now() ? attached : null;
    }
    const attached = this.attachment(socket), now = Date.now();
    if (this.owner.env.LOCAL_PAGE === true) return attached && head && !head.liveStopped && head.agentAccess !== false &&
      head.expiresAt > now && attached.capabilityHash === head.capabilityHash && attached.expiresAt >= now &&
      (attached.client || attached.helloBy >= now) ? attached : null;
    return attached && head && !head.liveStopped && head.agentAccess !== false && head.expiresAt > now && attached.capabilityHash === head.capabilityHash &&
      attached.root === sha256(this.owner.env.EDITOR_KEY_SECRET) && attached.expiresAt >= now &&
      (attached.client || attached.listens || attached.helloBy >= now) ? attached : null;
  }

  closeUnavailable(socket, head = this.owner.ctx.storage.kv.get('head'), reason = 'session_unavailable') {
    if (head && !head.liveStopped && this.attachment(socket)?.reclaiming) { this.close(socket, 1012, 'document_restored'); return; }
    const attached = this.owner.env.ACCESS_PROFILE === true && this.accessAttachment(socket, head);
    const refresh = attached && this.owner.env.accessRefreshNeeded?.(attached.access);
    this.close(socket, refresh ? 1011 : 1008, refresh ? 'access_refresh_required' : reason);
  }

  send(socket, value) {
    if (this.owner.env.ACCESS_PROFILE === true && !this.valid(socket, this.owner.ctx.storage.kv.get('head'))) {
      this.closeUnavailable(socket); return false;
    }
    try {
      if (jsonBytes(value) > LIVE_LIMITS.frameBytes) {
        socket.send(JSON.stringify({type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes}));
        this.close(socket, 1009, 'message_too_large'); return false;
      }
      socket.send(JSON.stringify(value)); return true;
    }
    catch { this.close(socket, 1011, 'connection_lost'); return false; }
  }

  catchUp(socket, doc) {
    const attached = this.attachment(socket);
    if (!attached?.client) return false;
    for (let index = Math.max(0, attached.sentGen - doc.base); index < doc.log.length; index++)
      if (!this.send(socket, doc.log[index].record)) return false;
    if (attached.sentGen !== doc.gen) { attached.sentGen = doc.gen; socket.serializeAttachment(attached); }
    return true;
  }

  publish(doc, head) {
    this.cached = doc;
    for (const socket of this.sockets()) {
      if (!this.valid(socket, head)) { this.closeUnavailable(socket, head, head.liveStopped ? 'sharing_stopped' : 'session_unavailable'); continue; }
      this.catchUp(socket, doc);
    }
    this.broadcastPresence(head);
  }

  presences(state, head, doc = this.document(state), joining = null) {
    const peers = [];
    let sessions;
    for (const socket of this.sockets()) {
      const attached = socket === joining?.socket ? joining.attached : this.valid(socket, head);
      if (!attached?.client || joining && socket !== joining.socket && attached.client === joining.attached.client) continue;
      if (!sessions) {
        sessions = new Map();
        for (const row of state.live.sessions)
          if (!sessions.has(row.client)) sessions.set(row.client, row);
      }
      const session = sessions.get(attached.client);
      if (!session) continue;
      const presence = attached.presence;
      if (!presence) { peers.push({client: session.client, author: session.author, gen: doc.gen, anchor: 0, head: 0, composing: false}); continue; }
      const moved = rebasePresence(doc, presence, presence.gen, session.client);
      const composing = presence.composing && presence.at + LIVE_LIMITS.composingMs > Date.now()
        ? rebasePresence(doc, presence.composing, presence.gen, session.client) : false;
      peers.push({client: session.client, author: session.author, ...moved,
        composing: composing ? {anchor: composing.anchor, head: composing.head} : false});
    }
    const agents = new Map();
    for (const call of this.owner.readJournal()) if (call.documentId === state.documentId && call.presence?.at + LIVE_LIMITS.composingMs > Date.now()) {
      const row = call.presence, prior = agents.get(row.client);
      if (!prior || prior.at <= row.at) agents.set(row.client, row);
    }
    for (const agent of agents.values()) {
      const moved = rebasePresence(doc, agent, agent.gen, agent.client);
      peers.push({client: agent.client, author: agent.author, ...moved, composing: false});
    }
    return peers;
  }

  observe(state, journal, who, value) {
    if (who.actor !== 'agent' || value.replayed) return;
    const entry = state.journal.findLast(row => row.requestId === who.requestId && row.principal === who.principal);
    const author = participant(entry || who, state);
    let range = integer(value.start) && integer(value.end) ? value : value.matches?.[0] || value.current;
    if (entry?.splices.length) {
      const before = transformSplices(state.text, entry.splices, true);
      const rows = before === null ? [] : parallelSplices(before, entry.splices, {authoredRanges: true});
      if (rows.length) range = {start: rows[0].at, end: rows[0].at + rows[0].insert.length};
    }
    if (!integer(range?.start) || !integer(range?.end) || range.start > state.text.length || range.end > state.text.length) return;
    const call = journal.find(row => row.key === who.invocationKey && row.documentId === state.documentId);
    if (call) call.presence = {client: author.id, author, anchor: range.start, head: range.end, gen: state.revision, at: Date.now()};
  }

  broadcastPresence(head = this.owner.ctx.storage.kv.get('head')) {
    const sockets = this.sockets();
    if (!sockets.length || !head || !head.parts || head.expiresAt <= Date.now()) return;
    const peers = this.presences(this.owner.readState(head), head);
    for (const socket of sockets) if (this.valid(socket, head)?.client) this.send(socket, {type: 'presence', peers});
  }
  schedulePresenceFanout(now = Date.now()) {
    if (now >= this.nextPresenceFanout || this.nextPresenceFanout - now > PRESENCE_FANOUT_MS) {
      if (this.presenceTimer !== null) clearTimeout(this.presenceTimer);
      this.presenceTimer = null;
      this.nextPresenceFanout = now + PRESENCE_FANOUT_MS;
      this.broadcastPresence();
      return;
    }
    if (this.presenceTimer !== null) return;
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      this.nextPresenceFanout = Date.now() + PRESENCE_FANOUT_MS;
      try { this.broadcastPresence(); } catch {   }
    }, Math.max(1, this.nextPresenceFanout - now));
  }

  notice(head, waiting) {
    const call = head.agentCall, named = call ? {...(call.operation ? {operation: call.operation} : {}), ...(call.kind ? {kind: call.kind} : {}),
      ...(call.name ? {name: call.name} : {})} : {};
    return {type: 'changed', version: head.version, revision: head.revision, agent: call?.id || null, ...named,
      waiting, expiry: Number.isFinite(head.nextExpiryAt) ? head.nextExpiryAt : null,
      ...(head.pairing?.codeUntil > Date.now() ? {pairing: true} : {})};
  }
  notify(waiting, asked = null) {
    const sockets = this.sockets();
    if (!sockets.length) return;
    const head = this.owner.ctx.storage.kv.get('head');
    if (!head || head.expiresAt <= Date.now()) return;
    const value = this.notice(head, waiting), mark = sha256(JSON.stringify(value)).slice(0, 16);
    for (const socket of sockets) {
      const attached = this.valid(socket, head);
      if (attached?.listens && attached.notice !== listened(value)) this.close(socket, 1000, 'changed');
      if (!attached?.client || attached.custody || attached.notice === mark && socket !== asked) continue;
      if (!this.send(socket, socket === asked ? {...value, check: true} : value)) continue;
      if (attached.notice !== mark) { attached.notice = mark; socket.serializeAttachment(attached); }
    }
  }

  holds(contextId) {
    if (typeof contextId !== 'string') return false;
    const head = this.owner.ctx.storage.kv.get('head');
    return this.sockets().some(socket => this.valid(socket, head)?.client && !this.attachment(socket).custody && this.attachment(socket).contextId === contextId);
  }
  async context(socket, message, head, attached) {
    if (typeof this.owner.operate !== 'function' || !known(message, ['type', 'args']) || !plain(message.args) ||
        jsonBytes(message.args) > LIVE_LIMITS.contextBytes) throw refused('invalid_context', true);
    let args;
    try {
      const {document, editorKey, ...rest} = validateInput(getTool('document.human_context').inputSchema,
        {...message.args, document: 'socket', editorKey: 'socket'}, 'arguments', false);
      args = rest;
    } catch { throw refused('invalid_context', true); }
    if (attached.contextId !== args.contextId) {
      attached.contextId = args.contextId;
      socket.serializeAttachment(attached);
    }
    const result = await this.owner.operate({operation: 'document.human_context', args, capabilityHash: head.capabilityHash,
      ownerKey: head.ownerKey, editorAuthorized: true, operationId: crypto.randomUUID(), ...(attached.access ? {access: attached.access} : {})});
    this.send(socket, {type: 'context', sequence: args.sequence, isError: result.isError === true,
      structuredContent: result.structuredContent});
  }
  heldState(state) {
    const sockets = this.sockets();
    if (!sockets.length || !state?.humanContexts) return state;
    const head = this.owner.ctx.storage.kv.get('head'), held = new Set(sockets.map(socket => this.valid(socket, head)?.client &&
      !this.attachment(socket).custody ? this.attachment(socket).contextId : null).filter(Boolean));
    const now = Date.now(), until = now + LIVE_LIMITS.heldContextMs;
    if (!Object.values(state.humanContexts).some(row => row.visible && held.has(row.contextId) && row.expiresAt < now + 15000)) return state;
    const humanContexts = Object.fromEntries(Object.entries(state.humanContexts).map(([key, row]) =>
      [key, row.visible && held.has(row.contextId) && row.expiresAt < now + 15000 ? {...row, expiresAt: until} : row]));
    return {...state, humanContexts};
  }
  async release(socket) {
    const contextId = this.attachment(socket)?.contextId;
    if (typeof contextId !== 'string' || this.holds(contextId)) return;
    const head = this.owner.ctx.storage.kv.get('head');
    if (!head || !head.parts || head.expiresAt <= Date.now()) return;
    const state = this.owner.readState(head), until = Date.now() + 15000;
    let changed = false;
    for (const row of Object.values(state.humanContexts || {})) if (row.contextId === contextId && row.expiresAt > until) {
      row.expiresAt = until; changed = true;
    }
    if (!changed) return;
    const next = structuredClone(head);
    if (!(next.nextExpiryAt <= until)) next.nextExpiryAt = until;
    await this.owner.persist(next, state, this.owner.readJournal(), true);
  }

  collision(state, splices) {
    const head = this.owner.ctx.storage.kv.get('head');
    if (!head || !this.sockets().length || !splices?.length) return null;
    const doc = this.prepare(state, this.owner.readState(head));
    const composing = this.presences(state, head, doc).filter(row => row.author.kind === 'human' && row.composing)
      .map(row => ({client: row.client, ...row.composing, gen: row.gen}));
    if (!composing.length) return null;
    const result = applyEdit(doc, {client: 'composition_probe', seq: 1, gen: doc.gen,
      splices: parallelSplices(state.text, splices, {authoredRanges: true}), agent: true}, {composing});
    if (result.status !== 'held') return null;
    const [start, end] = result.range;
    return {start, end, text: state.text.slice(start, end)};
  }

  acceptReclaiming(request, liveKey, issuedAt) {
    const admission = this.joinAdmission();
    if (admission) return new Response(null, {status: 429, headers: {'Retry-After': '60', 'Cache-Control': 'no-store'}});
    const [client, server] = Object.values(new WebSocketPair());
    this.owner.ctx.acceptWebSocket(server);
    const liveAddress = request.headers.get('X-Rapier-Live-Address');
    server.serializeAttachment({reclaiming: true, liveKey, ...(liveAddress ? {liveAddress} : {}),
      root: sha256(this.owner.env.EDITOR_KEY_SECRET), expiresAt: issuedAt + EDITOR_KEY_LIFETIME_MS,
      helloBy: Date.now() + LIVE_LIMITS.helloMs, client: null, sentGen: -1});
    return new Response(null, {status: 101, webSocket: client, headers: {'Sec-WebSocket-Protocol': LIVE_PROTOCOL}});
  }

  ended() {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept(); server.close(1008, 'sharing_stopped');
    return new Response(null, {status: 101, webSocket: client, headers: {'Sec-WebSocket-Protocol': LIVE_PROTOCOL}});
  }

  async upgrade(request) {
    this.owner.relay?.rehydrate?.();
    const head = this.owner.ctx.storage.kv.get('head');
    const key = request.headers.get('X-Rapier-Live-Key');
    const canReclaim = this.owner.ctx.keepsNothing === true && this.owner.env.ACCESS_PROFILE !== true && this.owner.relay?.enabled();
    if (!head || head.expiresAt <= Date.now()) {
      const off = !head && this.owner.agentsOff?.row();
      if (off?.stopped) return off.ended ? this.ended() : new Response(null, {status: 410});
      if (!head && canReclaim) {
        const checked = unexpiredEditorKey(this.owner.env.EDITOR_KEY_SECRET, key);
        if (checked) return this.acceptReclaiming(request, key, checked.issuedAt);
      }
      return new Response(null, {status: 404});
    }
    if (head.liveStopped) return this.ended();
    if (head.agentAccess === false) return new Response(null, {status: 410});
    let access;
    if (this.owner.env.ACCESS_PROFILE === true) {
      try {access = this.owner.requestAuthority(request).access;} catch {return new Response(null, {status: 403});}
    }
    const verdict = await this.admit(head, key, this.binding.bind(this), access);
    if (!verdict.ok) {
      if (canReclaim && (head.unproven === true || Number.isSafeInteger(head.restoredRevision) || head.adopted === true)) {
        const checked = unexpiredEditorKey(this.owner.env.EDITOR_KEY_SECRET, key);
        if (checked) return this.acceptReclaiming(request, key, checked.issuedAt);
      }
      return new Response(null, {status: 403});
    }
    this.expire(head);
    const admission = this.joinAdmission();
    if (admission) return new Response(null, {status: 429, headers: {'Retry-After': '60', 'Cache-Control': 'no-store'}});
    const [client, server] = Object.values(new WebSocketPair());
    this.owner.ctx.acceptWebSocket(server);
    server.serializeAttachment({capabilityHash: head.capabilityHash,
      ...(access ? {access} : {root: sha256(this.owner.env.EDITOR_KEY_SECRET), ownerKey: head.ownerKey, prefix: head.prefix, ...(head.bearer ? {bearer: true} : {})}),
      expiresAt: access ? access.expiresAt : verdict.issuedAt + EDITOR_KEY_LIFETIME_MS, helloBy: Date.now() + LIVE_LIMITS.helloMs, client: null, sentGen: -1,
      ...(verdict.grant ? {grant: verdict.grant, grantRow: verdict.grantRow} : {})});
    const next = Math.min(head.expiresAt, this.nextAlarm());
    const alarm = await this.owner.ctx.storage.getAlarm();
    if (alarm === null || alarm > next) await this.owner.ctx.storage.setAlarm(next);
    return new Response(null, {status: 101, webSocket: client, headers: {'Sec-WebSocket-Protocol': LIVE_PROTOCOL}});
  }

  async listen(request) {
    const secret = this.owner.env.EDITOR_KEY_SECRET, said = name => request.headers.get('X-Rapier-Live-' + name) || '';
    const way = await openWay(secret, said('Way')), verdict = way && await verifyEditorKey(secret, said('Key'), Date.now(), this.binding(way, way.grantRow ? ':' + way.grantRow.connection : ''));
    if (!verdict?.ok || way.objectAddress && way.objectAddress !== said('Address') || way.grant && !await this.owner.grantCurrent(way.grant)) return new Response(null, {status: 403});
    const head = this.owner.ctx.storage.kv.get('head'), [revision, line] = said('At').split(' ');
    if (this.owner.ctx.keepsNothing !== true || this.owner.agentsOff?.shuts(way.capabilityHash) || head && (head.custody || head.capabilityHash !== way.capabilityHash || head.liveStopped || head.agentAccess === false)) return new Response(null, {status: 410});
    if (head && (String(head.revision) !== revision || line && head.line !== line)) return new Response(null, {status: 409});
    if (this.joinAdmission()) return new Response(null, {status: 429});
    const [client, server] = Object.values(new WebSocketPair());
    this.owner.ctx.acceptWebSocket(server);
    server.serializeAttachment({listens: true, capabilityHash: way.capabilityHash, root: sha256(secret), ownerKey: way.ownerKey, prefix: way.prefix, client: null,
      sentGen: Number(revision), line, expiresAt: verdict.issuedAt + EDITOR_KEY_LIFETIME_MS, notice: head ? listened(this.notice(head, this.owner.waiting())) : null});
    return new Response(null, {status: 101, webSocket: client});
  }

  async hello(socket, message, state, head, attached) {
    if (!known(message, ['type', 'client', 'token', 'gen', 'name', 'view', 'back', 'line']) || message.gen !== undefined && !integer(message.gen) ||
        message.name !== undefined && !label(message.name) || (message.client === undefined) !== (message.token === undefined)) throw refused('invalid_hello', true);
    if (attached.client) throw refused('already_joined', true);
    const sourceBytes = jsonBytes(state.text);
    if (sourceBytes > LIVE_LIMITS.frameBytes) {
      this.send(socket, {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes});
      this.close(socket, 1009, 'message_too_large');
      return;
    }
    if (message.back === true && !head.custody && typeof message.line === 'string' && message.line !== head.line && integer(message.gen) &&
        Object.values(this.owner.copyOver(head, state, {documentId: state.documentId, revision: message.gen, line: message.line})).some(Boolean)) {
      socket.serializeAttachment({...attached, back: true}); this.send(socket, {type: 'changed', forgotten: true, wanted: true}); return;
    }
    const doc = this.document(state);
    const from = message.gen ?? doc.gen;
    if (from < doc.base || from > doc.gen) throw refused('generation_unavailable', true);
    let session, token, changed = false;
    if (message.client !== undefined) {
      if (!/^peer_[a-f0-9]{32}$/.test(message.client) || !/^[A-Za-z0-9_-]{43}$/.test(message.token)) throw refused('invalid_resume', true);
      session = state.live.sessions.find(row => row.client === message.client && row.tokenHash === sha256(message.token));
      if (!session) throw refused('invalid_resume', true);
      if (message.name && message.name !== session.author.name) {
        session = {...session, author: {...session.author, name: message.name}};
        state = {...state, live: {...state.live, sessions: state.live.sessions.map(row =>
          row.client === message.client ? session : row)}};
        changed = true;
      }
    } else {
      token = secret();
      const client = 'peer_' + crypto.randomUUID().replaceAll('-', '');
      const retiring = liveRetireBound(this.owner.env);
      const ordinal = (retiring && integer(state.live.joined) ? state.live.joined : state.live.sessions.length) + 1;
      session = {client, tokenHash: sha256(token), author: {id: client, name: message.name || 'Person ' + ordinal, kind: 'human'}};
      const sessions = retiring ? retiredSessions(state, this.sockets().map(socket => this.attachment(socket)?.client), retiring) : state.live.sessions;
      state = {...state, live: {...state.live, sessions: [...sessions, session], ...(retiring ? {joined: ordinal} : {})}};
      changed = true;
    }
    const joined = {...attached, client: session.client, sentGen: doc.gen, ...(typeof head.line === 'string' ? {line: head.line} : {}), ...(message.view === true ? {view: true} : {}), ...(typeof message.back === 'boolean' ? {back: true} : {})};
    const replayStart = message.gen === undefined ? doc.log.length : from - doc.base;
    const replaying = replayStart < doc.log.length;
    const fullHistory = message.gen === undefined;
    const includeLog = fullHistory || message.client === undefined;
    const firstHello = {type: 'hello', client: session.client, ...(token ? {token} : {}), author: session.author,
      documentId: state.documentId, filename: state.filename, docKind: state.docKind, source: state.text,
      gen: doc.gen, base: doc.base, nextSeq: (doc.seen[session.client]?.seq || 0) + 1,
      ...await this.wayOut(state, head, attached), records: [], ...(fullHistory ? {history: [], log: []} : includeLog ? {log: []} : {}),
      replaying, peers: this.presences(state, head, doc, {socket, attached: joined})};
    let helloBytes = jsonBytes({...firstHello, source: ''}) + sourceBytes - 2;
    if (fullHistory && helloBytes <= LIVE_LIMITS.frameBytes) {
      for (const row of state.journal) {
        const projected = liveJournal(row);
        helloBytes += jsonBytes(projected, LIVE_LIMITS.frameBytes - helloBytes) +
          (firstHello.history.length ? 1 : 0);
        if (helloBytes > LIVE_LIMITS.frameBytes) break;
        firstHello.history.push(projected);
      }
    }
    if (includeLog && helloBytes <= LIVE_LIMITS.frameBytes) {
      for (const row of doc.log) {
        if (!fullHistory && row.gen > from) continue;
        helloBytes += jsonBytes(row.record, LIVE_LIMITS.frameBytes - helloBytes) +
          (firstHello.log.length ? 1 : 0);
        if (helloBytes > LIVE_LIMITS.frameBytes) break;
        firstHello.log.push(row.record);
      }
    }
    if (helloBytes > LIVE_LIMITS.frameBytes) {
      this.send(socket, {type: 'error', reason: 'message_too_large', limitBytes: LIVE_LIMITS.frameBytes});
      this.close(socket, 1009, 'message_too_large');
      return;
    }
    if (changed) await this.owner.persist(head, structuredClone(state), this.owner.readJournal(), false, null, undefined,
      attached.access ? {ownerKey: head.ownerKey, access: attached.access} : null);
    for (const other of this.sockets()) if (other !== socket && this.attachment(other)?.client === session.client) this.close(other, 4000, 'session_resumed');
    socket.serializeAttachment(joined);
    if (!this.send(socket, firstHello)) return;
    if (replaying) {
      const envelopeBytes = jsonBytes({type: 'replay', records: []});
      let batch = [], size = envelopeBytes;
      for (let index = replayStart; index < doc.log.length; index++) {
        const row = doc.log[index].record, bytes = jsonBytes(row);
        if (batch.length && size + 1 + bytes > LIVE_LIMITS.replayBytes) {
          if (!this.send(socket, {type: 'replay', records: batch})) return;
          batch = []; size = envelopeBytes;
        }
        size += (batch.length ? 1 : 0) + bytes;
        batch.push(row);
      }
      if (batch.length && !this.send(socket, {type: 'replay', records: batch})) return;
      this.send(socket, {type: 'ready', gen: doc.gen});
    }
    this.broadcastPresence(head);
    if (joined.view) for (const [id, held] of this.asks || []) if (!held.sent) this.relayAsk(id, held, head);
  }
  relayAsk(id, held, head) {
    const views = this.sockets().filter(socket => this.valid(socket, head)?.view);
    held.sent = views.filter(socket => this.send(socket, {type: 'asked', id, text: held.text, selection: held.selection, revision: head.revision})).length > 0;
    this.tellAsker(id, held, held.sent ? 'sent' : 'waiting', head);
  }
  tellAsker(id, held, state, head) {
    for (const socket of this.sockets()) if (this.valid(socket, head)?.client === held.from) this.send(socket, {type: 'ask', id, state});
  }

  async edit(socket, message, state, head, attached) {
    const isUndo = message.type === 'undo';
    if (!known(message, isUndo ? ['type', 'seq', 'target', 'act', 'prejoin'] : ['type', 'seq', 'gen', 'splices', 'undoes', 'undoTarget', 'act', 'prejoin']) ||
        !integer(message.seq) || message.seq < 1 || isUndo && message.target !== undefined && !integer(message.target) ||
        message.prejoin !== undefined && message.prejoin !== true ||
        !isUndo && (!integer(message.gen) || !Array.isArray(message.splices) ||
          message.splices.some(row => !known(row, ['at', 'remove', 'insert']) || !integer(row.at) || !integer(row.remove) || typeof row.insert !== 'string')))
      throw refused('invalid_edit', true);
    const doc = this.document(state), session = state.live.sessions.find(row => row.client === attached.client);
    const hash = sha256(canonicalJson(message));
    const retained = state.journal.find(row => row.live?.client === session.client && row.live.seq === message.seq);
    if (retained) {
      if (retained.live.wireHash !== hash) throw refused('operation_reused', true);
      const entry = doc.log.find(row => row.gen === retained.revision);
      this.publish(doc, head);
      this.send(socket, {type: 'ack', seq: message.seq, gen: entry.gen, status: 'duplicate', record: entry.record});
      return;
    }
    if (message.seq !== (doc.seen[session.client]?.seq || 0) + 1) throw refused('sequence_gap', true);
    if (state.readOnly) throw refused('document_read_only', true);
    let act;
    try { act = validateLiveAct(message.act, {author: session.author, allowLocal: message.prejoin === true}); }
    catch (error) { throw refused(error.code || 'live_act_invalid', true); }
    if (state.journal.some(row => row.id === act.id)) throw refused('operation_reused', true);
    const canonical = row => ({transaction: row, splices: row.splices || [],
      ...(row.metadata ? {metadata: row.metadata} : {}), ...(row.authored ? {authored: row.authored} : {})});
    const records = state.journal.map(canonical), candidate = canonical(act);
    const effects = _rapierHistoryEffects([...records, candidate]);
    if (!effects.ok) throw refused('live_act_invalid', true);
    const targets = effects.references.get(act.id).map(id => doc.log.find(row => row.actId === id)?.gen);
    if (targets.some(gen => gen === undefined)) throw refused('live_act_invalid', true);
    const currentMetadata = {filename: state.filename, docKind: state.docKind};
    let metadata, acceptedMetadata = act.metadata;
    if (targets.length) {
      let initialMetadata = currentMetadata;
      for (let index = records.length - 1; index >= 0 && initialMetadata; index--)
        initialMetadata = _rapierTransformMetadata(initialMetadata, records[index].metadata, true);
      metadata = initialMetadata && _rapierMetadataState(initialMetadata, [...records, candidate], effects);
      acceptedMetadata = metadata && _rapierMetadataDelta(currentMetadata, metadata);
    } else metadata = _rapierTransformMetadata(currentMetadata, act.metadata);
    if (!metadata) throw refused('metadata_changed', true);
    let edit, result;
    try {
      edit = isUndo ? undoEdit(doc, session.client, message.seq, message.target)
        : {client: session.client, seq: message.seq, gen: message.gen, splices: message.splices,
          ...(message.undoes !== undefined ? {undoes: message.undoes} : {}), ...(message.undoTarget !== undefined ? {undoTarget: message.undoTarget} : {})};
      edit ||= {client: session.client, seq: message.seq, gen: doc.gen, splices: []};
      edit = {...edit, agent: false, actId: act.id};
      result = applyEdit(doc, edit, {door: true});
    } catch (error) {
      if (error && typeof error === 'object') error.nonMutating = true;
      throw error;
    }
    if (result.status !== 'applied') throw refused('edit_not_applied', true);
    if (canonicalJson(result.state.log.at(-1).undoes) !== canonicalJson(targets)) throw refused('live_act_inverse_mismatch', true);
    const invalid = admissibleText(result.state.text);
    if (invalid) throw refused(invalid, true);
    if (!result.splices.length && !acceptedMetadata && !targets.length) {
      this.send(socket, {type: 'ack', seq: message.seq, gen: doc.gen, status: 'superseded'}); return;
    }
    if (typeof this.owner.preflightWriteBudget === 'function') {
      try { this.owner.preflightWriteBudget(head); }
      catch (error) { if (error && typeof error === 'object') error.nonMutating = true; throw error; }
    }
    const who = resolveCaller({actor: 'human', principal: 'live:' + session.client, session: session.client,
      requestId: 'live:' + message.seq}, {transport: 'websocket'});
    const {authored: _said, ...placeless} = act;
    const entry = {...who, ...(result.state.log.at(-1).wordsOnly ? placeless : placedLiveAct(act, result.splices)), actor: 'human', baseRevision: state.revision, revision: result.gen,
      splices: result.splices.slice().reverse().map(row => ({pos: row.at, removed: state.text.slice(row.at, row.at + row.remove), inserted: row.insert}))};
    if (acceptedMetadata) entry.metadata = acceptedMetadata; else delete entry.metadata;
    const kernel = createKernel({state, clock: Date.now, mintId: prefix => prefix + crypto.randomUUID().replaceAll('-', ''),
      invocationJournal: this.owner.readJournal(), host: {retainHistory: true, liveSession: true}});
    try { kernel.reconcile({documentId: state.documentId, text: result.state.text, revision: result.gen,
      ...metadata, journal: [entry]}, who); }
    catch (error) { throw refused(/^[a-z_]{1,64}$/.test(error?.message) ? error.message : 'history_invalid'); }
    const next = kernel.snapshot(), stored = next.journal.at(-1);
    const {client, seq, ...request} = edit;
    stored.live = {client, seq, author: {...act.author}, request: compactRequest(request, stored), wireHash: hash};
    const ack = preflightLiveEditAck(result.state.log.at(-1), stored, seq, result.gen);
    const described = this.owner.describe(next, head, head.version + 1, kernel.collaboration());
    await this.owner.persist(described, next, kernel.invocationJournal({readonly: true}), false, null, undefined,
      attached.access ? {ownerKey: head.ownerKey, access: attached.access} : null);
    this.owner.typedAt = Date.now();
    this.send(socket, ack);
    const signs = edit.splices.some(row => /rapier-signature|data:image\/svg/.test(row.insert)), inked = /rapier-signature|data:image\/svg/.test(state.text);
    if (!signs && !inked) return;
    const others = (stored.authored ? unseenBy(stored.authored, state.journal) : state.journal.filter(row => row.revision > edit.gen)).filter(row => row.live?.client !== session.client);
    if (!others.length) return;
    const unread = new Set(others.map(row => row.id)), from = Math.min(...others.map(row => row.revision));
    let stands = null;
    if (inked) for (let index = state.journal.length - 1, text = state.text; index >= 0 && state.journal[index].revision >= from; index--) {
      const row = state.journal[index], after = text; text = transformSplices(after, row.splices, true);
      if (text === null) break;
      if (unread.has(row.id) && underSignature(text, after, '')) stands = underSignature(text, state.text, result.state.text) ?? stands;
    }
    if (!stands && signs) {
      const {start, read, rows} = paperBefore(state.journal, others, state.text);
      if (start === null) return;
      const signed = read === null ? null : entry.authored ? asWritten(read, entry) : edit.splices.toReversed().reduce((text, row) => text.slice(0, row.at) + row.insert + text.slice(row.at + row.remove), read);
      stands = signedStands({read: signed === null ? null : read, start, signed: signed ?? result.state.text, text: result.state.text, rows: [...rows, entry], others, still: signsStill([entry])});
    }
    if (!stands) return;
    const held = this.owner.ctx.storage.kv.get('head'), words = {...who, principal: 'signed', session: 'signed', requestId: act.id}, back = createKernel({state: this.owner.readState(held), clock: Date.now,
      mintId: prefix => prefix + crypto.randomUUID().replaceAll('-', ''), invocationJournal: this.owner.readJournal(), host: {retainHistory: true, liveSession: true}});
    back.reconcile({documentId: state.documentId, text: stands.text, revision: result.gen + 1, ...metadata, journal: [{...words, id: 'change_' + crypto.randomUUID().replaceAll('-', ''),
      author: {kind: 'human', id: 'local'}, actor: 'human', baseRevision: result.gen, revision: result.gen + 1, createdAt: Date.now(), ...standsRow(stands)}]}, words);
    await this.owner.persist(this.owner.describe(back.snapshot(), held, held.version + 1, back.collaboration()), back.snapshot(), back.invocationJournal({readonly: true}), false, null, undefined,
      attached.access ? {ownerKey: held.ownerKey, access: attached.access} : null);
  }

  async wayOut(state, head, attached) {
    const out = attached.access ? {} : await this.wayFor(head, attached.grant && attached.grantRow && attached, attached.expiresAt - EDITOR_KEY_LIFETIME_MS);
    return out.way ? {...out, line: head.line, ...(head.lines ? {lines: head.lines} : {}), stamp: await mint(this.owner.env.EDITOR_KEY_SECRET, state.documentId, state.revision, sourceHash(state.text), true)} : {};
  }
  async wayFor(head, granted, issuedAt) {
    const secret = this.owner.env.EDITOR_KEY_SECRET, objectAddress = head.objectAddress || this.owner.objectAddress;
    if (this.owner.ctx.keepsNothing !== true || this.owner.env.LOCAL_PAGE === true || typeof head.prefix !== 'string' || !editorSecretUsable(secret)) return {};
    return {way: await sealWay(secret, {documentId: head.documentId, capabilityHash: head.capabilityHash, ownerKey: head.ownerKey, prefix: head.prefix, line: head.line,
      ...(head.bearer ? {bearer: true} : {}), ...(objectAddress ? {objectAddress} : {}),
      ...(granted ? {grant: granted.grant, grantRow: granted.grantRow} : {})}, issuedAt)};
  }

  async comesBack(socket, raw) {
    const attached = this.attachment(socket), secret = this.owner.env.EDITOR_KEY_SECRET, head = this.owner.ctx.storage.kv.get('head');
    const refuse = reason => { this.send(socket, {type: 'error', reason}); this.close(socket, 1008, reason); };
    let sent = null;
    try { if (admittedUtf8Frame(raw, LIVE_LIMITS.frameBytes)) { new JsonDepthGuard(128, {failure: () => refused('message_too_deep')}).write(raw); sent = JSON.parse(raw); } } catch {}
    if (sent?.type === 'hello' && (head || sent.back === true)) {
      if (!head) { this.send(socket, {type: 'changed', forgotten: true, wanted: true}); return; }
      const verdict = await this.admit(head, attached.liveKey, this.binding.bind(this));
      return verdict.ok ? this.close(socket, 1012, 'document_restored') : this.close(socket);
    }
    if (sent?.type !== 'restore' || sent.way === undefined) return this.close(socket, 1008, head ? 'session_unavailable' : 'document_forgotten');
    const way = await openWay(secret, sent.way);
    if (!way || !known(sent, ['type', 'documentId', 'revision', 'filename', 'docKind', 'text', 'way', 'stamp', 'lines']) || way.documentId !== sent.documentId ||
        attached.liveAddress && way.objectAddress && attached.liveAddress !== way.objectAddress ||
        !(attached.reclaiming ? (await verifyEditorKey(secret, attached.liveKey, Date.now(), this.binding(way, way.grantRow ? ':' + way.grantRow.connection : ''))).ok
          : attached.capabilityHash === way.capabilityHash) ||
        way.grant && !await this.owner.grantCurrent(way.grant)) return refuse('way_refused');
    const copy = integer(sent.revision) && typeof sent.text === 'string' ? await goesOn(secret, sent.stamp, sent.documentId, sent.revision, sourceHash(sent.text)) : null;
    if (!copy) return refuse('stamp_refused');
    if (this.owner.agentsOff?.shuts(way.capabilityHash)) return refuse('sharing_stopped');
    await this.restored(socket, way, {...sent, revision: copy.revision, line: way.line, behind: attached.behind}) || this.close(socket, 1008, 'document_forgotten');
  }

  async restored(socket, kept, sent) {
    const back = await this.owner.operate({operation: 'document.restore', editorAuthorized: true, capabilityHash: kept.capabilityHash, ownerKey: kept.ownerKey,
      prefix: kept.prefix, ...(kept.bearer ? {bearer: true} : {}), ...(sent.behind ? {behind: true} : {}),
      args: {documentId: sent.documentId, revision: sent.revision, filename: sent.filename, docKind: sent.docKind, text: sent.text, ...(sent.line ? {line: sent.line} : {}), ...(passed(sent.lines) ? {lines: sent.lines} : {})}}).catch(() => null);
    if (!back || back.isError) return false;
    const held = this.owner.ctx.storage.kv.get('head');
    if (held && kept.grant && kept.grantRow) {
      held.liveGrants = {[kept.grantRow.connection]: {grant: kept.grant, at: kept.grantRow.at}};
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', held));
    }
    this.close(socket, 1012, 'document_restored');
    return true;
  }

  async message(socket, raw) {
    let message, mayHaveTouchedWorkspace = false;
    try {
      if (this.owner.env.ACCESS_PROFILE === true && !await this.owner.env.accessCurrent(this.attachment(socket)?.access)) {this.close(socket); return;}
      if (this.attachment(socket)?.reclaiming === true) { await this.comesBack(socket, raw); return; }
      const head = this.owner.ctx.storage.kv.get('head'), attached = this.valid(socket, head);
      if (!attached && !head && this.owner.ctx.keepsNothing === true && this.forgottenPage(socket)) {
        let sent = null;
        try { if (admittedUtf8Frame(raw, LIVE_LIMITS.frameBytes)) { new JsonDepthGuard(128, {failure: () => refused('message_too_deep')}).write(raw); sent = JSON.parse(raw); } } catch {}
        if (sent?.type === 'check') { try { socket.send(JSON.stringify({type: 'changed', forgotten: true})); } catch {} return; }
        const kept = this.attachment(socket);
        const restored = sent?.type === 'restore' && known(sent, ['type', 'documentId', 'revision', 'filename', 'docKind', 'text', 'way', 'stamp', 'lines']) &&
          typeof kept.ownerKey === 'string' && typeof kept.prefix === 'string' && await this.restored(socket, kept, sent);
        if (restored) return;
        this.close(socket, 1008, 'document_forgotten'); return;
      }
      if (!attached || attached.grant && !await this.owner.grantCurrent(attached.grant)) {this.close(socket); return;}
      if (!attached.client && attached.root && /^\s*\{\s*"type"\s*:\s*"restore"/.test(typeof raw === 'string' ? raw.slice(0, 64) : '')) {
        await this.comesBack(socket, raw); return;
      }
      if (!admittedUtf8Frame(raw, LIVE_LIMITS.frameBytes)) throw refused('message_too_large');
      new JsonDepthGuard(128, {failure: () => refused('message_too_deep')}).write(raw);
      try { message = JSON.parse(raw); } catch { throw refused('invalid_message'); }
      if (!plain(message)) throw refused('invalid_message');
      mayHaveTouchedWorkspace = true;
      const state = this.owner.readState(head);
      if (message.type === 'restore' && this.owner.ctx.keepsNothing === true) { this.close(socket, 1012, 'document_restored'); return; }
      if (message.type === 'hello') return await this.hello(socket, message, state, head, attached);
      if (!attached.client) throw refused('hello_required', true);
      if (!this.catchUp(socket, this.document(state))) return;
      if (message.type === 'edit' || message.type === 'undo') return await this.edit(socket, message, state, head, attached);
      if (message.type === 'check' && known(message, ['type'])) { this.notify(this.owner.waiting?.() ?? 0, socket); return; }
      if (message.type === 'context') return await this.context(socket, message, head, attached);
      if (message.type === 'ask' && typeof message.id === 'string' && /^[0-9a-f-]{36}$/.test(message.id)) {
        this.asks ??= new Map();
        if (message.state === 'posted' && known(message, ['type', 'id', 'state']) && attached.view) {
          const held = this.asks.get(message.id);
          if (held) { this.asks.delete(message.id); this.tellAsker(message.id, held, 'posted', head); }
          return;
        }
        const selection = message.selection;
        if (!known(message, ['type', 'id', 'text', 'selection']) || typeof message.text !== 'string' || !message.text.trim() || message.text.length > 4000 ||
            selection !== null && !(known(selection, ['start', 'end']) && integer(selection.start) && integer(selection.end) && selection.start <= selection.end))
          throw refused('invalid_message');
        if (this.asks.has(message.id)) return;
        const held = {text: message.text, selection, from: attached.client, sent: false};
        this.asks.set(message.id, held);
        this.relayAsk(message.id, held, head);
        return;
      }
      if (message.type !== 'presence' || !known(message, ['type', 'gen', 'anchor', 'head', 'composing']) ||
          !integer(message.gen) || !integer(message.anchor) || !integer(message.head) ||
          message.composing !== undefined && message.composing !== false &&
          (!known(message.composing, ['anchor', 'head']) || !integer(message.composing.anchor) || !integer(message.composing.head))) {
        mayHaveTouchedWorkspace = false;
        throw refused('invalid_presence');
      }
      let doc, moved, composing;
      try {
        doc = this.document(state);
        moved = rebasePresence(doc, message, message.gen, attached.client);
        composing = message.composing ? rebasePresence(doc, message.composing, message.gen, attached.client) : false;
      } catch (error) {
        if (error && typeof error === 'object') error.nonMutating = true;
        throw error;
      }
      if (moved.anchor > state.text.length || moved.head > state.text.length) throw refused('invalid_presence', true);
      if (composing && (composing.anchor > state.text.length || composing.head > state.text.length)) throw refused('invalid_presence', true);
      attached.presence = {...moved, composing, at: Date.now()};
      socket.serializeAttachment(attached);
      this.schedulePresenceFanout();
    } catch (error) {
      if (error?.nonMutating) mayHaveTouchedWorkspace = false;
      if (mayHaveTouchedWorkspace) {
        this.owner.cachedState = null; this.owner.cachedJournal = null; this.reset();
      }
      const capacity = error.code === 'WORKSPACE_STATE_LIMIT';
      const reason = error.liveReason || (capacity ? 'workspace_state_limit' : error.code === 'DOCUMENT_WRITE_BUDGET' || error.code === 'DOOR_WRITE_BUDGET' ? 'document_write_budget' : error.code === 'DOCUMENT_UNAVAILABLE'
        ? 'session_unavailable' : error instanceof RangeError ? 'edit_conflict' : 'workspace_unacknowledged');
      this.send(socket, {type: 'error', ...(integer(message?.seq) ? {seq: message.seq} : {}),
        reason, ...(capacity && integer(error.details?.limitBytes) ? {limitBytes: error.details.limitBytes} : {})});
      if (reason === 'workspace_unacknowledged') this.close(socket, 1011, reason);
      else if (reason === 'session_unavailable') this.close(socket, 1008, reason);
    }
  }

  nextAlarm() {
    const deadlines = this.sockets().map(socket => this.attachment(socket)).filter(Boolean)
      .map(row => Math.min(row.client || row.listens ? row.expiresAt : Math.min(row.expiresAt, row.helloBy),
        this.owner.env.ACCESS_PROFILE === true ? this.owner.env.accessLease(row.access) || Date.now() : Infinity));
    return deadlines.length ? Math.min(...deadlines) : Infinity;
  }

  expire(head, restored = false) {
    for (const socket of this.sockets()) if (!this.valid(socket, head)) {
      if (restored && this.attachment(socket)?.back === true) this.close(socket, 1012, 'document_restored'); else this.closeUnavailable(socket, head);
    }
  }
  async disconnected(socket) {
    this.close(socket, 1000, 'closed'); this.broadcastPresence();
    try { await this.release(socket); } catch { this.owner.cachedState = null; this.owner.cachedJournal = null; this.reset(); }
  }
}
