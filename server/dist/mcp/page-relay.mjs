// SPDX-License-Identifier: AGPL-3.0-only
import {createKernel} from '../agent/kernel.mjs';
import {oauthGrantCurrent} from './oauth.mjs';
import {LIVE_LIMITS} from './live-session.mjs';
import {relayable, validAck, sourceHash, custodyBytes, CUSTODY_LIMITS} from './custody-wire.mjs';
import {validHandover} from './page-door.mjs';
import {queueIntent, waitingIntents, acknowledgeIntent, queuedConflict} from './page-queue.mjs';
import {deleteCheckpoint} from './page-checkpoint.mjs';

const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const turnId = () => 'turn_' + crypto.randomUUID().replaceAll('-', '');
const unavailable = {outcome: 'refused', reason: 'editor_unavailable'};
export const OPEN_PAGE_HINT = 'No Rapier page holds this document right now, so call open {document}, which shows Rapier\'s view in this chat, and retry once it reports.';
const pageClosed = {outcome: 'refused', reason: 'page_closed', hint: OPEN_PAGE_HINT};
const ZERO_HASH = '0'.repeat(64);
const STATE_FREE = new Set(['document.rotate_capability', 'document.delete']);

const PAINTS = /rapier-(?:water|paint)\b|"(?:kind|recognized)"\s*:\s*"paint"/;
const paints = value => typeof value === 'string' ? PAINTS.test(value) : !!value && typeof value === 'object' && Object.values(value).some(paints);
export function pendingTurnAnswer(operation, args) {
  const painting = operation === 'edit' && paints(args);
  return {outcome: 'pending', reason: 'editor_unavailable', ...(painting ? {painting: true} : {}),
    retry: painting ? 'Still painting in the editor. Send the same call with the same operation_id to receive the finished painting.'
      : 'Send the same call with the same operation_id once the editor is open. It answers what the page decided.'};
}

export class PageRelay {
  constructor(owner, bind) {
    this.owner = owner; this.bind = bind;
    this.turns = new Map(); this.recalling = null; this.memory = null;
  }

  enabled() { return this.owner.env?.DOOR_PAGE_CUSTODY === '1'; }
  keeps() { return this.owner.env?.DOOR_PAGE_KEEPS === '1'; }
  binding(head, connection = '') { return {workspace: head.documentId, connection: 'custody:' + head.capabilityHash + connection}; }
  head() { return this.owner.ctx.storage.kv.get('head'); }
  attachment(socket) { try { return socket.deserializeAttachment(); } catch { return null; } }
  holder(head = this.head()) {
    if (!head?.custody) return null;
    return this.owner.live.sockets().find(socket => this.attachment(socket)?.custody === true && this.owner.live.valid(socket, head)) || null;
  }
  send(socket, value) {
    if (this.owner.env.ACCESS_PROFILE === true && !this.owner.live.valid(socket, this.head())) {
      this.owner.live.closeUnavailable(socket, this.head()); return false;
    }
    try { socket.send(JSON.stringify(value)); return true; } catch { return false; }
  }

  intercept(socket, raw) {
    if (typeof raw !== 'string' || raw.length > LIVE_LIMITS.frameBytes || !raw.startsWith('{"type":"')) return undefined;
    const type = /^\{"type":"([a-z]{2,16})"/.exec(raw)?.[1];
    if (type === 'ack') { this.acked(socket, raw); return Promise.resolve(); }
    if (type === 'source') { this.sourced(socket, raw); return Promise.resolve(); }
    if (type === 'release') return this.released(socket, raw) || Promise.resolve();
    if (type === 'custody') return this.owner.exclusive(() => this.claim(socket, raw));
    if (type === 'checkpoint') return this.owner.exclusive(() => this.checkpoint(socket));
    if (type === 'hello' && this.head()?.custody && this.attachment(socket)?.custody !== true)
      return this.recall().then(ok => ok ? this.owner.exclusive(() => this.owner.live.message(socket, raw)) : this.refuseJoin(socket));
    return undefined;
  }

  async claim(socket, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { message = null; }
    let head = this.head();
    const attached = this.owner.live.valid(socket, head);
    const refuse = reason => { this.send(socket, {type: 'custody', refused: reason}); };
    if (!this.enabled()) return refuse('custody_unavailable');
    if (!attached || attached.client || !plain(message) || attached.grant && !await oauthGrantCurrent(attached.grant, this.owner.env))
      return refuse('custody_refused');
    const verdict = typeof message.key === 'string' ? await this.owner.live.admit(head, message.key, this.binding.bind(this), attached.access) : {ok: false};
    if (!verdict.ok) return refuse('custody_refused');
    if (this.owner.live.sockets().some(other => other !== socket && this.attachment(other)?.client)) return refuse('custody_shared');
    if (head.custody) {
      if (!this.holder(head) && typeof this.owner.recoverCustody === 'function') {
        const kept = await this.owner.recoverCustody(head);
        if (!await this.adopt(kept, null)) return refuse('custody_held');
        head = this.head();
      }
    }
    if (head.custody) {
      if (!Number.isSafeInteger(message.rev) || message.rev < head.custody.since || !/^[a-f0-9]{64}$/.test(message.hash || '') ||
          message.hash === ZERO_HASH || message.held !== true) return refuse('custody_held');
      if (this.holder(head)) return refuse('custody_held');
      socket.serializeAttachment({...attached, client: 'custody', custody: true});
      this.memory = {rev: message.rev, hash: message.hash};
      this.send(socket, {type: 'custody', resumed: true, rev: message.rev, ...(this.keeps() ? {keep: true} : {})});
      if (waitingIntents(this.owner.ctx.storage.kv).length) void this.replayQueued(socket);
      return;
    }
    const state = this.owner.readState(head), journal = this.owner.readJournal();
    const handover = {state, journal, head: {documentId: state.documentId, capabilityHash: head.capabilityHash, version: head.version, ...(head.bearer ? {bearer: true} : {}),
      ...(typeof this.owner.keepCustody === 'function' ? {durable: true,
        durabilityPath: this.owner.durabilityPath(head)} : {}),
      inFlight: head.collaboration?.agentPresence?.inFlight || 0}};
    const frame = {type: 'custody', handover, ...(this.keeps() ? {keep: true} : {})};
    if (raw.length > LIVE_LIMITS.frameBytes || custodyBytes(frame) > CUSTODY_LIMITS.handbackBytes) return refuse('custody_too_large');
    const next = {...head, custody: {since: state.revision, at: Date.now()}};
    let claimDay = null;
    if (typeof this.owner.recordHeadRows === 'function') {
      try { claimDay = this.owner.recordHeadRows(next, 1); }
      catch { return refuse('document_write_budget'); }
    }
    this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', next));
    await this.owner.ctx.storage.sync();
    if (claimDay) await this.owner.reportRows?.(claimDay, 1);
    socket.serializeAttachment({...attached, client: 'custody', custody: true});
    this.memory = {rev: state.revision, hash: sourceHash(state.text)};
    this.send(socket, frame);
    if (waitingIntents(this.owner.ctx.storage.kv).length) void this.replayQueued(socket);
  }

  async route(input, signal) {
    let head = this.head();
    if (!head?.custody) return null;
    if (!input.page) {
      try { await this.owner.assertAuthority(input); } catch { return null; }
      head = this.head();
      if (!head?.custody) return null;
      if (head.ownerKey !== input.ownerKey || head.capabilityHash !== input.capabilityHash || head.expiresAt <= Date.now()) return null;
    }
    if (this.recalling) return await this.recalling ? null : this.bind.envelope(input.operation, unavailable, head);
    const workspaceNotes = (this.owner.env.ACCESS_PROFILE === true || typeof this.owner.notesHost === 'function') && (input.args?.note !== undefined ||
      input.args?.search !== undefined || input.args?.to === 'sync' || input.args?.cursor?.startsWith('notes') || /^notes-(?:controls|source):/.test(input.args?.act || ''));
    if (workspaceNotes || !relayable(input, head)) {
      if (await this.recall()) return null;
      if (workspaceNotes || STATE_FREE.has(input.operation)) return null;
      return this.bind.envelope(input.operation, unavailable, head);
    }
    if (head.agentAccess === false) return null;
    const socket = this.holder(head);
    if (!socket && typeof this.owner.recoverCustody === 'function') {
      return await this.recall() ? null : this.bind.envelope(input.operation, unavailable, head);
    }
    if (!socket) return this.closed(input, head);
    const grant = this.attachment(socket)?.grant;
    if (this.renewDue(head) && grant && !await oauthGrantCurrent(grant, this.owner.env)) {
      this.owner.live.close(socket, 1008, 'session_unavailable');
      this.disconnected(socket);
      return this.bind.envelope(input.operation, unavailable, head);
    }
    if (this.recalling) return await this.recalling ? null : this.bind.envelope(input.operation, unavailable, this.head());
    const current = this.head();
    if (!current?.custody) return null;
    if (this.holder(current) !== socket || current.capabilityHash !== head.capabilityHash)
      return this.bind.envelope(input.operation, unavailable, current);
    const conflict = queuedConflict(this.owner.ctx.storage.kv, {operationId: input.operationId,
      agent: {principal: this.bind.caller(input).principal}, same: {operation: input.operation, args: input.args}});
    if (conflict) return this.bind.envelope(input.operation, conflict, current);
    return this.turn(socket, input, current, signal);
  }

  async closed(input, head) {
    const kv = this.owner.ctx.storage.kv;
    if (input.operation === 'edit') {
      if (typeof this.owner.preflightWriteBudget === 'function') this.owner.preflightWriteBudget(head, 2);
      const {signal: _signal, requestKey: _key, requestExpiresAt: _expires, ...intent} = input;
      const value = this.owner.ctx.storage.transactionSync(() => queueIntent(kv, {intent, operationId: input.operationId ?? null,
        agent: {principal: this.bind.caller(input).principal}, same: {operation: input.operation, args: input.args}}));
      if (value?.outcome === 'pending' && typeof this.owner.recordHeadRows === 'function') {
        const nextHead = {...head};
        const writeDay = this.owner.recordHeadRows(nextHead, 2);
        this.owner.ctx.storage.transactionSync(() => kv.put('head', nextHead));
        await this.owner.reportRows?.(writeDay, 2);
      }
      return this.bind.envelope(input.operation, value, head);
    }
    if (input.operation === 'open') return null;
    return this.bind.envelope(input.operation, pageClosed, head);
  }

  async replayQueued(socket) {
    const kv = this.owner.ctx.storage.kv;
    for (const entry of waitingIntents(kv)) {
      const head = this.head();
      if (!head?.custody || this.holder(head) !== socket) return;
      const input = entry.intent;
      let admitted = head.agentAccess !== false && head.ownerKey === input.ownerKey && head.capabilityHash === input.capabilityHash && relayable(input, head);
      if (admitted) try { await this.owner.assertAuthority(input); } catch { admitted = false; }
      const current = this.head();
      if (this.recalling || !current?.custody || this.holder(current) !== socket ||
          current.capabilityHash !== head.capabilityHash || current.agentAccess === false) return;
      if (!admitted) continue;
      const ack = await this.exchange(socket, input, current);
      if (ack.pending || ack.unsent || ack.refused || ['pending', 'uncertain'].includes(ack.value?.outcome)) return;
      if (this.recalling || !this.head()?.custody || this.holder() !== socket) return;
      if (Number.isSafeInteger(ack.rev)) this.memory = {rev: ack.rev, hash: ack.hash};
      this.owner.ctx.storage.transactionSync(() => acknowledgeIntent(kv, entry.id));
    }
  }

  checkpoint(socket) {
    const head = this.head();
    if (!head?.custody || this.holder(head) !== socket) return;
    const kv = this.owner.ctx.storage.kv;
    if (kv.get('checkpoint:head') !== undefined) this.owner.ctx.storage.transactionSync(() => deleteCheckpoint(kv));
    this.send(socket, {type: 'checkpoint', outcome: 'refused', reason: 'checkpoint_not_kept'});
  }

  exchange(socket, input, head, signal) {
    const id = turnId(), caller = this.bind.caller(input);
    const answered = new Promise(resolve => {
      const timer = setTimeout(() => this.settle(id, {pending: true}), CUSTODY_LIMITS.turnMs);
      const abort = () => this.settle(id, {pending: true});
      signal?.addEventListener('abort', abort, {once: true});
      this.turns.set(id, {socket, resolve: value => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(value); }});
    });
    const {signal: _signal, ...wireCaller} = caller;
    if (!this.send(socket, {type: 'turn', turn: id, operation: input.operation, args: input.args, caller: wireCaller,
      inFlight: this.bind.inFlight(input, head, caller), facts: this.bind.facts(head, input.operation)})) {
      this.settle(id, {unsent: true});
    }
    return answered;
  }

  async turn(socket, input, head, signal) {
    const ack = await this.exchange(socket, input, head, signal);
    if (ack.unsent) return this.bind.envelope(input.operation, unavailable, head);
    if (ack.pending) return this.bind.envelope(input.operation, pendingTurnAnswer(input.operation, input.args), head);
    if (ack.refused) return this.bind.envelope(input.operation, {outcome: 'refused', reason: ack.refused}, head);
    this.memory = {rev: ack.rev, hash: ack.hash};
    await this.renew(head);
    const projected = {documentId: ack.head.documentId, revision: ack.head.revision, filename: ack.head.filename,
      docKind: ack.head.docKind, text: {length: ack.head.chars}};
    const described = this.owner.describe(projected, this.head(), ack.head.version, ack.collaboration);
    if (ack.head.filename && ack.head.filename !== head.filename)
      await this.owner.recordOwnerDocument?.('put', described, ack.head.filename);
    if (input.operation === 'open') {
      if (!plain(ack.snapshot) || typeof ack.snapshot.text !== 'string' || ack.snapshot.revision !== ack.rev) return this.bind.envelope(input.operation, unavailable, head);
      return this.bind.opened(input, ack.value, described, ack.snapshot, ack.collaboration);
    }
    return this.bind.envelope(input.operation, this.bind.decorate(input.operation, ack.value, described), described);
  }

  source(head = this.head(), signal) {
    const socket = head?.custody ? this.holder(head) : null;
    if (!socket) return Promise.resolve(null);
    const id = turnId();
    return new Promise(resolve => {
      const timer = setTimeout(() => this.settle(id, null), CUSTODY_LIMITS.turnMs);
      const abort = () => this.settle(id, null);
      signal?.addEventListener('abort', abort, {once: true});
      this.turns.set(id, {socket, source: true, resolve: value => {
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        resolve(value && typeof value.text === 'string' ? value : null);
      }});
      if (!this.send(socket, {type: 'source', turn: id})) this.settle(id, null);
    });
  }

  sourced(socket, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const row = typeof message?.turn === 'string' && this.turns.get(message.turn);
    if (!row?.source || row.socket !== socket) return;
    const valid = typeof message.text === 'string' && Number.isSafeInteger(message.revision) && message.revision >= 0 &&
      typeof message.filename === 'string' && typeof message.docKind === 'string' && message.hash === sourceHash(message.text);
    this.settle(message.turn, valid ? {text: message.text, revision: message.revision, filename: message.filename, docKind: message.docKind} : null);
  }

  settle(id, value) {
    const row = this.turns.get(id);
    if (!row) return;
    this.turns.delete(id);
    row.resolve(value);
  }

  acked(socket, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { return; }
    const row = validAck(message) && this.turns.get(message.turn);
    if (!row || row.socket !== socket) return;
    this.settle(message.turn, message);
  }

  renewDue(head) { return head.expiresAt <= Date.now() + this.owner.retention - CUSTODY_LIMITS.renewMs; }
  async renew(head) {
    const expiresAt = Date.now() + this.owner.retention;
    if (!this.renewDue(head)) return;
    const next = {...this.head(), expiresAt};
    this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', next));
    const alarm = await this.owner.ctx.storage.getAlarm();
    if (alarm === null || alarm === head.expiresAt) await this.owner.ctx.storage.setAlarm(expiresAt);
    await this.owner.ctx.storage.sync();
    await this.owner.recordOwnerDocument?.('put', next, next.filename);
  }

  recall() {
    if (this.recalling) return this.recalling;
    const head = this.head(), socket = this.holder(head);
    if (!head?.custody) return Promise.resolve(true);
    if (!socket) {
      if (typeof this.owner.recoverCustody !== 'function') return Promise.resolve(false);
      this.recalling = this.owner.exclusive(async () => this.adopt(await this.owner.recoverCustody(this.head()), null))
        .catch(() => false).finally(() => {this.recalling = null;});
      return this.recalling;
    }
    this.recalling = new Promise(resolve => {
      const timer = setTimeout(() => finish(false), CUSTODY_LIMITS.recallMs);
      const finish = value => { clearTimeout(timer); if (this.recalled === finish) this.recalled = null; resolve(value); };
      this.recalled = finish; this.recallSocket = socket;
      if (!this.send(socket, {type: 'recall'})) finish(false);
    }).then(async message => {
      if (!message) return false;
      return this.owner.exclusive(() => this.adopt(message, socket));
    }).finally(() => { this.recalling = null; });
    return this.recalling;
  }

  refuseJoin(socket) {
    this.send(socket, {type: 'error', reason: 'custody_held'});
    this.owner.live.close(socket, 1008, 'custody_held');
  }

  released(socket, raw) {
    let message;
    try { message = JSON.parse(raw); } catch { message = null; }
    const custody = validHandover(message?.custody) ? message.custody : null;
    if (socket === this.recallSocket && this.recalled) return this.recalled(custody);
    if (!custody || this.attachment(socket)?.custody !== true || !this.head()?.custody) return;
    const adopting = this.owner.exclusive(() => this.adopt(custody, socket)).finally(() => {
      if (this.recalling === adopting) this.recalling = null;
    });
    this.recalling = adopting;
    return adopting;
  }

  async adopt(custody, socket) {
    const head = this.head();
    if (head?.custody && typeof this.owner.recoverCustody === 'function') custody = await this.owner.recoverCustody(head);
    if (!head?.custody || custody.head.capabilityHash !== head.capabilityHash || custody.state.documentId !== head.documentId ||
        custody.state.revision < head.custody.since) return false;
    const {custody: _held, ...rest} = head;
    const kernel = createKernel({state: custody.state, host: {retainHistory: true, liveSession: true}, clock: Date.now,
      mintId: prefix => prefix + crypto.randomUUID().replaceAll('-', ''), invocationJournal: custody.journal});
    const collaboration = kernel.collaboration();
    const next = this.owner.describe(custody.state, rest, Math.max(custody.head.version, head.version), collaboration);
    const attached = socket && this.attachment(socket);
    await this.owner.persist(next, custody.state, custody.journal, false, null, undefined,
      attached?.access ? {access: attached.access, ownerKey: head.ownerKey} : null);
    const kv = this.owner.ctx.storage.kv;
    this.owner.ctx.storage.transactionSync(() => {
      deleteCheckpoint(kv);
      for (const entry of waitingIntents(kv)) {
        const input = entry.intent;
        const result = kernel.replay(input.operation, input.args, this.bind.caller(input));
        if (result?.replayed && !['pending', 'uncertain'].includes(result.outcome)) acknowledgeIntent(kv, entry.id);
      }
    });
    this.memory = null;
    if (socket) this.owner.live.close(socket, 4001, 'custody_released');
    return true;
  }

  disconnected(socket) {
    for (const [id, row] of this.turns) if (row.socket === socket) this.settle(id, {pending: true});
    if (socket === this.recallSocket) this.recalled?.(null);
  }
}

