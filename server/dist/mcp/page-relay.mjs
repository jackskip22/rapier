// SPDX-License-Identifier: AGPL-3.0-only
import {createKernel, documentEdit} from '../agent/kernel.mjs';
import {sha256} from '../kit/ledger/hash.mjs';
import {oauthGrantCurrent} from './oauth.mjs';
import {openCustodyKey} from './editor-keys.mjs';
import {LIVE_LIMITS, passed} from './live-session.mjs';
import {relayable, validAck, sourceHash, custodyBytes, CUSTODY_LIMITS} from './custody-wire.mjs';
import {copyStamp, storedText} from './copy-stamp.mjs';
import {validHandover} from './page-door.mjs';
import {queueIntent, waitingIntents, acknowledgeIntent, queuedConflict} from './page-queue.mjs';
import {deleteCheckpoint} from './page-checkpoint.mjs';

const plain = value => value && typeof value === 'object' && !Array.isArray(value);
const turnId = () => 'turn_' + crypto.randomUUID().replaceAll('-', '');
const unavailable = {outcome: 'refused', reason: 'editor_unavailable',
  hint: 'Rapier could not reach the person\'s page, so call open {document}, which shows Rapier\'s view and brings the page back, then read {document} and repeat this call.'};
export const IN_BROWSER = 'This document is in the person\'s browser and comes back when they open editor_url.';
const BROWSER_CLOSED_HINT = IN_BROWSER + ' Sooner, open {document, text, filename, revision} with your copy and its stamp brings it back. The two copies then meet.';
export const OPEN_PAGE_HINT = 'No Rapier page holds this document right now, so call open {document} to show Rapier\'s view in this chat and retry once it reports, or where this chat shows no view call open {document, text, filename, revision} with your stamped copy or open {text, filename} to start a new one.';
export const NO_VIEW_PAGE_CLOSED_HINT = 'No Rapier page holds this document and this chat shows no view, so call open {document, text, filename, revision} with your stamped copy, or open {text, filename} to start a new one.';
const pageClosed = {outcome: 'refused', reason: 'page_closed', hint: OPEN_PAGE_HINT};
const OLDER_COPY_CLOSED_HINT = 'A Rapier page held a newer revision of this document before closing, so call open {document} to show Rapier\'s view in this chat, or call open {text, filename} to start a new one.';
const noViewPageClosed = {outcome: 'refused', reason: 'page_closed', hint: NO_VIEW_PAGE_CLOSED_HINT};
const olderCopyClosed = {outcome: 'refused', reason: 'page_closed', hint: OLDER_COPY_CLOSED_HINT};
const ZERO_HASH = '0'.repeat(64);
const ROTATE_WAIT_MS = 1000;
const pageOf = message => typeof message?.page === 'string' && /^[\w-]{16,64}$/.test(message.page) ? message.page : '';
const SILENT_MS = 20000, BRINGS_MS = 120000;
const STATE_FREE = new Set(['document.rotate_capability', 'document.delete']);
const WORKSPACE_FORMAT = 'rapier-workspace/2';

const PAINTS = /rapier-(?:water|paint)\b|"(?:kind|recognized)"\s*:\s*"paint"/;
const paints = value => typeof value === 'string' ? PAINTS.test(value) : !!value && typeof value === 'object' && Object.values(value).some(paints);
export function pendingTurnAnswer(operation, args, operationId) {
  const painting = operation === 'edit' && paints(args);
  return {outcome: 'pending', reason: 'editor_unavailable', ...(painting ? {painting: true} : {}),
    ...(typeof operationId === 'string' && operationId ? {operation_id: operationId} : {}),
    retry: painting ? 'Still painting in the editor. Send the same call with the same operation_id to receive the finished painting.'
      : 'Send the same call with the same operation_id once the editor is open. It answers what the page decided.'};
}

const lineOfHead = head => typeof head?.line === 'string' ? {line: head.line, lineBase: head.lineBase, lineFrom: head.lineFrom,
  ...(head.lineOf ? {lineOf: head.lineOf} : {}), ...(head.lines ? {lines: head.lines} : {}), ...(head.overAgent ? {overAgent: true} : {}), ...(head.lineVersion ? {lineVersion: head.lineVersion} : {})} : {};

export class PageRelay {
  constructor(owner, bind) {
    this.owner = owner; this.bind = bind;
    this.turns = new Map(); this.recalling = null; this.memory = null; this.granted = null; this.editedAt = 0;
    this.asking = 0; this.waiting = new Set();
  }

  async ask(work) {
    this.asking++;
    try { return await work(); }
    finally { this.asking--; this.offer(); }
  }
  asked(head) {
    return this.asking > 0 || [head?.viewIntent, head?.editorIntent, head?.visualIntent, head?.exportIntent].some(row =>
      ['pending', 'waiting'].includes(row?.status) && row.expiresAt > Date.now());
  }
  offer() {
    if (!this.waiting.size || this.asked(this.head())) return;
    for (const socket of this.waiting) this.owner.live.close(socket, 4001, 'custody_released');
    this.waiting.clear();
  }

  enabled() { return this.owner.env?.DOOR_PAGE_CUSTODY === '1'; }
  keeps() { return this.owner.env?.DOOR_PAGE_KEEPS === '1'; }
  binding(head, connection = '') { return {workspace: head.documentId, connection: 'custody:' + head.capabilityHash + connection}; }
  head() { return this.owner.ctx.storage.kv.get('head'); }
  attachment(socket) { try { return socket.deserializeAttachment(); } catch { return null; } }
  holder(head = this.head()) {
    if (!head?.custody) { this.goneSince = 0; return null; }
    const socket = this.owner.live.sockets().find(socket => this.attachment(socket)?.custody === true && this.owner.live.valid(socket, head)) || null;
    this.goneSince = socket ? 0 : this.goneSince || Date.now();
    return socket;
  }
  letGo() {
    return !!this.goneSince && Date.now() - this.goneSince >= SILENT_MS;
  }
  send(socket, value) {
    if (this.owner.env.ACCESS_PROFILE === true && !this.owner.live.valid(socket, this.head())) {
      this.owner.live.closeUnavailable(socket, this.head()); return false;
    }
    try { socket.send(JSON.stringify(value)); return true; } catch { return false; }
  }

  custodyHeadOf(head, rev, hash) {
    return {documentId: head.documentId, filename: head.filename || 'Untitled.md', docKind: head.docKind || 'markdown',
      version: head.version || 1, revision: rev, chars: head.chars ?? 0, since: head.custody.since, at: head.custody.at,
      createdAt: head.createdAt || Date.now(), pairEpoch: head.pairEpoch || 0,
      ...(head.rotations ? {rotations: head.rotations} : {}),
      ...(head.pairedAt ? {pairedAt: head.pairedAt} : {}),
      ...(head.objectAddress ? {objectAddress: head.objectAddress} : {}),
      ...lineOfHead(head), ...(head.notKept ? {notKept: head.notKept} : {}), ...(Number.isSafeInteger(head.restoredRevision) ? {restoredRevision: head.restoredRevision} : {}),
      ...(head.notesGrantId ? {notesGrantId: head.notesGrantId, notesGrantHad: true} : head.notesGrantHad ? {notesGrantHad: true} : {}),
      ...(head.syncedNote ? {syncedNote: head.syncedNote} : {}),
      ...(hash ? {hash} : {})};
  }

  rememberSyncedNote(head) {
    const socket = this.holder(head);
    const attached = socket && this.attachment(socket);
    if (!attached?.custodyHead) return;
    const custodyHead = {...attached.custodyHead};
    if (head?.syncedNote) custodyHead.syncedNote = head.syncedNote;
    else delete custodyHead.syncedNote;
    try { socket.serializeAttachment({...attached, custodyHead}); } catch (_) {}
  }

  forgetNotKept() {
    const socket = this.holder();
    const attached = socket && this.attachment(socket);
    if (!attached?.custodyHead?.notKept) return;
    const {notKept: _told, ...custodyHead} = attached.custodyHead;
    try { socket.serializeAttachment({...attached, custodyHead}); } catch (_) {}
  }

  purgeStoredCopy(head) {
    if (this.owner.ctx.keepsNothing !== true) return;
    const kv = this.owner.ctx.storage.kv;
    for (const prefix of ['state:', 'human:', 'journal:']) {
      for (const [key] of kv.list({prefix})) kv.delete(key);
    }
    delete head.stateIds; delete head.stateSpare;
    delete head.contextIds; delete head.contextSpare;
    delete head.journalIds; delete head.journalSpare;
    Object.assign(head, {parts: 0, stateBytes: 0, contextParts: 0, contextBytes: 0, journalParts: 0, journalBytes: 0});
    this.owner.cachedState = null;
    this.owner.cachedJournal = null;
    this.owner.writtenChunks?.clear?.();
    this.owner.leased = null;
    this.owner.persisted = null;
    this.owner.live?.reset?.();
  }

  rehydrate() {
    if (this.owner.ctx.keepsNothing !== true || this.head()) return null;
    const now = Date.now(), secret = this.owner.env?.EDITOR_KEY_SECRET;
    const root = this.owner.env?.ACCESS_PROFILE === true || !secret ? null : sha256(secret);
    for (const socket of this.owner.live.sockets()) {
      const attached = this.attachment(socket), saved = attached?.custodyHead;
      if (attached?.custody !== true || !plain(saved) || !(attached.expiresAt >= now) || this.owner.agentsOff?.shuts(attached.capabilityHash)) continue;
      if (this.owner.env.ACCESS_PROFILE === true) {
        if (attached.access?.kind !== 'browser' || !(this.owner.env.accessLease(attached.access) > now)) continue;
      } else if (!root || attached.root !== root || typeof attached.ownerKey !== 'string' || typeof attached.prefix !== 'string') continue;
      const head = {
        stateFormat: WORKSPACE_FORMAT,
        documentId: saved.documentId,
        capabilityHash: attached.capabilityHash,
        ownerKey: attached.access ? sha256(attached.access.ownerId) : attached.ownerKey,
        ...(attached.prefix ? {prefix: attached.prefix} : {}),
        ...(attached.bearer ? {bearer: true} : {}),
        ...(saved.objectAddress ? {objectAddress: saved.objectAddress} : {}),
        filename: saved.filename || 'Untitled.md',
        docKind: saved.docKind || 'markdown',
        revision: saved.revision ?? saved.since ?? 0,
        chars: saved.chars ?? 0,
        version: saved.version || 1,
        pairEpoch: saved.pairEpoch || 0,
        ...(saved.rotations ? {rotations: saved.rotations} : {}),
        ...(saved.pairedAt ? {pairedAt: saved.pairedAt} : {}),
        ...(saved.notKept ? {notKept: saved.notKept} : {}),
        ...(Number.isSafeInteger(saved.restoredRevision) ? {restoredRevision: saved.restoredRevision} : {}),
        ...(saved.notesGrantId ? {notesGrantId: saved.notesGrantId, notesGrantHad: true} : saved.notesGrantHad ? {notesGrantHad: true} : {}),
        ...(saved.syncedNote ? {syncedNote: saved.syncedNote} : {}),
        createdAt: saved.createdAt || now,
        expiresAt: now + this.owner.retention,
        receipts: [],
        parts: 0,
        exportBytes: 0,
        viewIntent: null,
        rehydrated: true,
        ...(attached.grant && attached.grantRow ? {liveGrants: {[attached.grantRow.connection]: {grant: attached.grant, at: attached.grantRow.at}}} : {}),
        custody: {since: saved.since ?? 0, at: saved.at || now},
      };
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', head));
      if (Number.isSafeInteger(saved.revision) && typeof saved.hash === 'string') this.memory = {rev: saved.revision, hash: saved.hash};
      return head;
    }
    return null;
  }

  intercept(socket, raw) {
    if (typeof raw !== 'string' || raw.length > LIVE_LIMITS.frameBytes || !raw.startsWith('{"type":"')) return undefined;
    const type = /^\{"type":"([a-z]{2,16})"/.exec(raw)?.[1];
    if (type === 'ack') { this.acked(socket, raw); return Promise.resolve(); }
    if (type === 'kept') { if (this.granted?.socket === socket) this.granted = null; return Promise.resolve(); }
    if (type === 'source') { this.sourced(socket, raw); return Promise.resolve(); }
    if (type === 'here') { if (this.silent?.socket === socket) { if (this.recalling) this.dropSilent(socket, BRINGS_MS); else this.answered(socket); } return Promise.resolve(); }
    if (type === 'release') return this.released(socket, raw) || Promise.resolve();
    if (type === 'custody') return this.owner.exclusive(() => this.claim(socket, raw));
    if (type === 'checkpoint') return this.owner.exclusive(() => this.checkpoint(socket));
    this.rehydrate();
    if (type === 'hello' && this.head()?.custody && this.attachment(socket)?.custody !== true)
      return this.recall().then(ok => ok ? this.owner.exclusive(() => this.owner.live.message(socket, raw)) : this.refuseJoin(socket));
    return undefined;
  }

  async claimReclaiming(socket, message) {
    const attached = this.attachment(socket);
    const fail = (reason, closeReason = 'session_unavailable') => {
      this.send(socket, {type: 'custody', refused: reason});
      this.owner.live.close(socket, 1008, closeReason);
      return null;
    };
    if (!this.enabled()) return fail('custody_unavailable');
    if (!plain(message)) return fail('custody_refused');
    const opened = await openCustodyKey(this.owner.env.EDITOR_KEY_SECRET, message.key);
    if (!opened) return fail('custody_refused');
    const claims = opened.claims;
    if (typeof claims.ownerKey !== 'string' || typeof claims.prefix !== 'string') return fail('custody_refused');
    if (attached.liveAddress && claims.objectAddress && attached.liveAddress !== claims.objectAddress) return fail('custody_refused');
    if (claims.grant && !await oauthGrantCurrent(claims.grant, this.owner.env)) return fail('custody_refused');
    const now = Date.now();
    const liveGrants = claims.grant && claims.connectionKey ? {[claims.connectionKey]: {grant: claims.grant, at: claims.grantAt}} : undefined;
    const candidate = {
      stateFormat: WORKSPACE_FORMAT,
      documentId: claims.documentId,
      capabilityHash: claims.capabilityHash,
      ownerKey: claims.ownerKey,
      prefix: claims.prefix,
      ...(claims.bearer ? {bearer: true} : {}),
      ...(claims.objectAddress ? {objectAddress: claims.objectAddress} : {}),
      filename: claims.filename || 'Untitled.md',
      docKind: claims.docKind || 'markdown',
      revision: Number.isSafeInteger(message.rev) && message.rev >= 0 ? message.rev : 0,
      chars: 0,
      version: 1,
      pairEpoch: claims.pairEpoch || 0,
      ...(claims.rotations ? {rotations: claims.rotations} : {}),
      createdAt: now,
      expiresAt: now + this.owner.retention,
      receipts: [],
      parts: 0,
      exportBytes: 0,
      viewIntent: null,
      ...(liveGrants ? {liveGrants} : {}),
    };
    const liveVerdict = await this.owner.live.admit(candidate, attached.liveKey, this.owner.live.binding.bind(this.owner.live), undefined);
    const custodyVerdict = liveVerdict.ok ? await this.owner.live.admit(candidate, opened.baseKey, this.binding.bind(this), undefined) : {ok: false};
    if (!custodyVerdict.ok) return fail('custody_refused');
    const page = pageOf(message), promoted = {...(page ? {page} : {}), capabilityHash: candidate.capabilityHash, root: attached.root, ownerKey: candidate.ownerKey, prefix: candidate.prefix,
      ...(candidate.bearer ? {bearer: true} : {}), expiresAt: custodyVerdict.issuedAt + 86400000, helloBy: attached.helloBy,
      client: null, sentGen: -1, ...(claims.grant && claims.connectionKey ? {grant: claims.grant, grantRow: {connection: claims.connectionKey, at: claims.grantAt}} : {})};
    const validHeld = message.held === true && Number.isSafeInteger(message.rev) && message.rev >= 0 &&
      /^[a-f0-9]{64}$/.test(message.hash || '') && message.hash !== ZERO_HASH;
    const head = this.head();
    if (!head) {
      if (this.owner.agentsOff?.shuts(candidate.capabilityHash)) return fail('custody_refused');
      if (!validHeld) return fail('custody_unavailable', 'document_forgotten');
      const resumedHead = {...candidate, custody: {since: message.rev, at: now}};
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', resumedHead));
      socket.serializeAttachment({...promoted, client: 'custody', custody: true, custodyHead: this.custodyHeadOf(resumedHead, message.rev, message.hash)});
      this.memory = {rev: message.rev, hash: message.hash};
      this.send(socket, {type: 'custody', resumed: true, rev: message.rev, ...(page ? {here: true} : {}), ...(this.keeps() ? {keep: true} : {})});
      return null;
    }
    if (head.ownerKey !== candidate.ownerKey || head.capabilityHash !== candidate.capabilityHash || head.expiresAt <= now ||
        head.liveStopped || head.agentAccess === false) return fail('custody_refused');
    if (head.unproven === true && head.revision === 0 && validHeld) {
      const resumedHead = {...candidate, expiresAt: head.expiresAt, custody: {since: message.rev, at: now}};
      this.owner.ctx.storage.transactionSync(() => {
        this.purgeStoredCopy(resumedHead);
        this.owner.ctx.storage.kv.put('head', resumedHead);
      });
      socket.serializeAttachment({...promoted, client: 'custody', custody: true, custodyHead: this.custodyHeadOf(resumedHead, message.rev, message.hash)});
      this.memory = {rev: message.rev, hash: message.hash};
      this.send(socket, {type: 'custody', resumed: true, rev: message.rev, ...(page ? {here: true} : {}), ...(this.keeps() ? {keep: true} : {})});
      return null;
    }
    if (head.documentId !== candidate.documentId) return fail('custody_held', 'custody_held');
    if (liveGrants) {
      const updated = {...head, liveGrants: {...head.liveGrants, ...liveGrants}};
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', updated));
    }
    socket.serializeAttachment(promoted);
    return {promoted, opened};
  }

  async claim(socket, raw) {
    this.rehydrate();
    let message;
    try { message = JSON.parse(raw); } catch { message = null; }
    if (this.attachment(socket)?.reclaiming === true) {
      const reclaimed = await this.claimReclaiming(socket, message);
      if (!reclaimed) return;
    }
    let head = this.head();
    const attached = this.owner.live.valid(socket, head);
    const refuse = reason => { this.send(socket, {type: 'custody', refused: reason}); };
    if (!this.enabled()) return refuse('custody_unavailable');
    if (!attached || attached.client || !plain(message) || attached.grant && !await oauthGrantCurrent(attached.grant, this.owner.env))
      return refuse('custody_refused');
    let rawKey = message.key, opened = null;
    if (typeof rawKey === 'string' && rawKey.split('.').length > 4) {
      opened = await openCustodyKey(this.owner.env.EDITOR_KEY_SECRET, rawKey);
      if (!opened) return refuse('custody_refused');
      rawKey = opened.baseKey;
    }
    const verdict = typeof rawKey === 'string' ? await this.owner.live.admit(head, rawKey, this.binding.bind(this), attached.access) : {ok: false};
    if (!verdict.ok) return refuse('custody_refused');
    const page = pageOf(message);
    const old = page && this.owner.live.sockets().find(other => other !== socket && this.attachment(other)?.custody === true && this.attachment(other).page === page);
    if (old) {
      if (this.granted?.socket === old && message.held === true) this.granted = null;
      this.owner.live.close(old, 1012, 'custody_resumed'); this.disconnected(old);
    }
    if (page) attached.page = page;
    if (this.owner.live.sockets().some(other => other !== socket && (this.attachment(other)?.client || this.attachment(other)?.listens))) return refuse('custody_shared');
    if (head.custody) {
      if (!this.holder(head) && typeof this.owner.recoverCustody === 'function') {
        const kept = await this.owner.recoverCustody(head);
        if (!await this.adopt(kept, null)) return refuse('custody_held');
        head = this.head();
      }
    }
    if (!head.custody && this.asked(head)) { this.waiting.add(socket); return refuse('custody_asked'); }
    if (head.custody) {
      if (!Number.isSafeInteger(message.rev) || message.rev < head.custody.since || !/^[a-f0-9]{64}$/.test(message.hash || '') ||
          message.hash === ZERO_HASH || message.held !== true) return refuse('custody_held');
      if (this.holder(head)) return refuse('custody_held');
      socket.serializeAttachment({...attached, client: 'custody', custody: true, custodyHead: this.custodyHeadOf(head, message.rev, message.hash)});
      this.memory = {rev: message.rev, hash: message.hash};
      this.send(socket, {type: 'custody', resumed: true, rev: message.rev, ...(page ? {here: true} : {}), ...(this.keeps() ? {keep: true} : {})});
      if (waitingIntents(this.owner.ctx.storage.kv).length) void this.replayQueued(socket);
      return;
    }
    const validHeld = message.held === true && Number.isSafeInteger(message.rev) && message.rev >= 0 &&
      /^[a-f0-9]{64}$/.test(message.hash || '') && message.hash !== ZERO_HASH;
    if (validHeld && (head.adopted === true || head.unproven === true && head.revision === 0 ||
        Number.isSafeInteger(head.restoredRevision) && head.restoredRevision === head.revision)) {
      const sameRevMatches = message.rev === head.revision && head.parts && message.hash === sourceHash(this.owner.readState(head).text);
      if (head.unproven === true && head.revision === 0 || message.rev > head.revision || sameRevMatches) {
        const {restoredRevision: _r, adopted: _a, unproven: _u, ...rest} = head;
        const next = {...rest, ...(opened?.claims?.documentId ? {documentId: opened.claims.documentId} : {}),
          revision: message.rev, custody: {since: message.rev, at: Date.now()}};
        this.owner.ctx.storage.transactionSync(() => {
          this.purgeStoredCopy(next);
          this.owner.ctx.storage.kv.put('head', next);
        });
        await this.owner.ctx.storage.sync();
        socket.serializeAttachment({...attached, client: 'custody', custody: true, custodyHead: this.custodyHeadOf(next, message.rev, message.hash)});
        this.memory = {rev: message.rev, hash: message.hash};
        this.send(socket, {type: 'custody', resumed: true, rev: message.rev, ...(page ? {here: true} : {}), ...(this.keeps() ? {keep: true} : {})});
        if (waitingIntents(this.owner.ctx.storage.kv).length) void this.replayQueued(socket);
        return;
      }
    }
    const state = this.owner.readState(head), journal = this.owner.readJournal();
    const handover = {state, journal, head: {documentId: state.documentId, capabilityHash: head.capabilityHash, version: head.version, ...lineOfHead(head), ...(head.bearer ? {bearer: true} : {}),
      ...(typeof this.owner.keepCustody === 'function' ? {durable: true,
        durabilityPath: this.owner.durabilityPath(head)} : {}),
      inFlight: head.collaboration?.agentPresence?.inFlight || 0}};
    const tells = this.keeps() && message.tellsKept === true;
    const frame = {type: 'custody', handover, ...(page ? {here: true} : {}), ...(this.keeps() ? {keep: true} : {}), ...(tells ? {tellKept: true} : {})};
    if (raw.length > LIVE_LIMITS.frameBytes || custodyBytes(frame) > CUSTODY_LIMITS.handbackBytes) return refuse('custody_too_large');
    const hash = sourceHash(state.text);
    const next = {...head, custody: {since: state.revision, at: Date.now()}};
    let claimDay = null;
    if (typeof this.owner.recordHeadRows === 'function') {
      try { claimDay = this.owner.recordHeadRows(next, 1); }
      catch { return refuse('document_write_budget'); }
    }
    this.owner.ctx.storage.transactionSync(() => {
      this.purgeStoredCopy(next);
      this.owner.ctx.storage.kv.put('head', next);
    });
    await this.owner.ctx.storage.sync();
    if (claimDay) await this.owner.reportRows?.(claimDay, 1);
    socket.serializeAttachment({...attached, client: 'custody', custody: true, custodyHead: this.custodyHeadOf(next, state.revision, hash)});
    this.memory = {rev: state.revision, hash};
    if (tells) this.granted = {socket, custody: {state, journal, head: handover.head}};
    this.send(socket, frame);
    if (waitingIntents(this.owner.ctx.storage.kv).length) void this.replayQueued(socket);
  }

  closedOpenValue(input) { return this.owner.agentsOff?.inBrowser() ? {...pageClosed, hint: BROWSER_CLOSED_HINT} : input.appsCall === true ? pageClosed : noViewPageClosed; }
  closedHint() { return this.owner.agentsOff?.inBrowser() ? BROWSER_CLOSED_HINT : OPEN_PAGE_HINT; }

  async route(input, signal) {
    this.rehydrate();
    let head = this.head();
    if (!head?.custody) return null;
    if (!input.page) {
      try { await this.owner.assertAuthority(input); } catch { return null; }
      head = this.head();
      if (!head?.custody) return null;
      if (head.ownerKey !== input.ownerKey || head.capabilityHash !== input.capabilityHash || head.expiresAt <= Date.now()) return null;
    }
    const rotates = input.operation === 'document.rotate_capability';
    const soon = recalled => rotates ? Promise.race([recalled, new Promise(done => setTimeout(done, ROTATE_WAIT_MS, false))]) : recalled;
    const restores = this.owner.ctx.keepsNothing === true && input.editorAuthorized === true && input.operation === 'document.restore';
    if (this.recalling) return await soon(this.recalling) || rotates || restores ? null : this.bind.envelope(input.operation, unavailable, head);
    const args = input.operation === 'edit' && input.args ? documentEdit(input.args) : input.args;
    const notesTurnUndo = this.owner.env.ACCESS_PROFILE !== true && input.operation === 'undo' &&
      typeof args?.turn_id === 'string' && this.owner.notesUndoLog?.some(row => row.turnId === args.turn_id.slice(0, 160));
    const doorNotesOnly = this.owner.env.ACCESS_PROFILE !== true && typeof this.owner.notesHost === 'function' && (
      args?.note !== undefined || args?.search !== undefined ||
      args?.cursor?.startsWith('notes') || /^notes-(?:controls|source):/.test(args?.act || '') || notesTurnUndo
    );
    if (doorNotesOnly) return null;
    const workspaceNotes = (this.owner.env.ACCESS_PROFILE === true || typeof this.owner.notesHost === 'function') && (args?.note !== undefined ||
      args?.search !== undefined || args?.to === 'sync' || args?.cursor?.startsWith('notes') || /^notes-(?:controls|source):/.test(args?.act || ''));
    const handBackOpen = !workspaceNotes && input.operation === 'open' && input.handBack === true && !input.page && !input.editorAuthorized;
    if (workspaceNotes || !handBackOpen && !relayable(input, head)) {
      if (await soon(this.recall())) return null;
      if (workspaceNotes || STATE_FREE.has(input.operation)) return null;
      if (restores) return null;
      if (this.owner.ctx.keepsNothing === true && input.editorAuthorized === true) {
        if (['document.sync', 'document.commit'].includes(input.operation) && this.bind.gone) return this.bind.gone();
      }
      if (this.owner.ctx.keepsNothing === true && input.operation === 'editor.pair' && !this.holder() && this.bind.gone) return this.bind.gone();
      return this.bind.envelope(input.operation, unavailable, head);
    }
    if (head.agentAccess === false) return null;
    const socket = this.holder(head);
    if (!socket && typeof this.owner.recoverCustody === 'function') {
      return await this.recall() ? null : this.bind.envelope(input.operation, unavailable, head);
    }
    if (!socket) return this.closed(input, head);
    const grant = this.attachment(socket)?.grant;
    if ((head.rehydrated || this.renewDue(head)) && grant && !await oauthGrantCurrent(grant, this.owner.env)) {
      this.owner.live.close(socket, 1008, 'session_unavailable');
      this.disconnected(socket);
      return this.bind.envelope(input.operation, unavailable, head);
    }
    if (head.rehydrated) {
      const {rehydrated: _rehydrated, ...clean} = head;
      this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', clean));
    }
    if (this.recalling) return await this.recalling ? null : this.bind.envelope(input.operation, unavailable, this.head());
    const current = this.head();
    if (!current?.custody) return null;
    if (this.holder(current) !== socket || current.capabilityHash !== head.capabilityHash)
      return this.bind.envelope(input.operation, unavailable, current);
    const conflict = queuedConflict(this.owner.ctx.storage.kv, {operationId: input.operationId,
      agent: {principal: this.bind.caller(input).principal}, same: {operation: input.operation, args: input.args}});
    if (conflict) return this.bind.envelope(input.operation, conflict, current);
    if (handBackOpen && args.documentId === current.documentId && args.revision > this.memory?.rev && this.memory.rev === current.restoredRevision) {
      if (!await this.recall()) return this.bind.envelope(input.operation, unavailable, current);
      const {revision, journal} = this.owner.readState(this.head());
      if (revision && (journal[0]?.baseRevision !== 0 || journal.some(row => row.actor !== 'agent'))) input.behind = true;
      return null;
    }
    if (input.operation === 'edit') this.editedAt = Date.now();
    return this.turn(socket, input, current, signal);
  }

  async closed(input, head) {
    const kv = this.owner.ctx.storage.kv;
    if (input.operation === 'edit' && this.owner.ctx.keepsNothing !== true) {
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
    if (input.operation === 'open' && input.handBack === true) {
      const knownRev = Math.max(head.custody.since || 0, this.memory?.rev ?? 0, head.revision || 0);
      if (typeof input.args.documentId === 'string' && input.args.documentId === head.documentId &&
          Number.isSafeInteger(input.args.revision)) {
        if (input.args.revision >= knownRev) return null;
        return this.bind.envelope('open', olderCopyClosed, head);
      }
      return this.bind.envelope('open', this.closedOpenValue(input), head);
    }
    if (input.operation === 'open') {
      if (this.owner.ctx.keepsNothing !== true) return null;
      if (input.appsCall === true && this.bind.reopenClosed) return this.bind.reopenClosed(input, head);
      return this.bind.envelope('open', this.closedOpenValue(input), head);
    }
    return this.bind.envelope(input.operation, {...pageClosed, hint: this.closedHint()}, head);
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
      if (ack.pending || ack.unsent || ack.released || ack.refused || ['pending', 'uncertain'].includes(ack.value?.outcome)) return;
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
    if (this.attachment(socket)?.page && this.silent?.socket !== socket) this.dropSilent(socket, SILENT_MS);
    const {signal: _signal, ...wireCaller} = caller;
    const wireArgs = input.operation === 'open' && input.handBack === true
      ? (typeof input.args?.agent === 'string' ? {agent: input.args.agent} : {}) : input.args;
    if (!this.send(socket, {type: 'turn', turn: id, operation: input.operation, args: wireArgs, caller: wireCaller,
      inFlight: this.bind.inFlight(input, head, caller), facts: this.bind.facts(head, input.operation)})) {
      this.settle(id, {unsent: true});
    }
    return answered;
  }

  async turn(socket, input, head, signal) {
    const ack = await this.exchange(socket, input, head, signal);
    if (ack.released) {
      if (this.recalling) await this.recalling;
      return (await this.route(input, signal)) ?? null;
    }
    if (ack.unsent) return this.bind.envelope(input.operation, unavailable, head);
    if (ack.pending) return this.bind.envelope(input.operation, pendingTurnAnswer(input.operation, input.args, input.operationId), head);
    if (ack.refused) return this.bind.envelope(input.operation, {outcome: 'refused', reason: ack.refused}, head);
    this.memory = {rev: ack.rev, hash: ack.hash};
    await this.renew(head);
    const projected = {documentId: ack.head.documentId, revision: ack.head.revision, filename: ack.head.filename,
      docKind: ack.head.docKind, text: {length: ack.head.chars}};
    const currentHead = this.head() || head;
    const described = this.owner.describe(projected, currentHead, ack.head.version, ack.collaboration);
    const attached = this.attachment(socket);
    if (attached?.custody === true) {
      socket.serializeAttachment({...attached, custodyHead: this.custodyHeadOf(described, ack.rev, ack.hash)});
      if (this.owner.ctx.keepsNothing === true && (ack.head.filename !== head.filename || ack.head.docKind !== head.docKind))
        this.owner.ctx.storage.transactionSync(() => this.owner.ctx.storage.kv.put('head', described));
    }
    if (ack.head.filename && ack.head.filename !== head.filename)
      await this.owner.recordOwnerDocument?.('put', described, ack.head.filename);
    if (input.operation === 'open') {
      if (!plain(ack.snapshot) || typeof ack.snapshot.text !== 'string' || ack.snapshot.revision !== ack.rev) return this.bind.envelope(input.operation, unavailable, head);
      let openedValue = await this.stamped(ack.value, ack, ack.snapshot.text);
      if (input.handBack === true && ack.snapshot.text !== input.args?.text) {
        const ignored = ['text', 'filename'].filter(key => Object.hasOwn(input.args || {}, key));
        if (ignored.length && this.bind.heldOtherText)
          openedValue = {...openedValue, ignored, hint: this.bind.heldOtherText(ignored)};
      }
      return this.bind.opened(input, openedValue, described, ack.snapshot, ack.collaboration);
    }
    return this.bind.envelope(input.operation, await this.stamped(this.bind.decorate(input.operation, ack.value, described), ack,
      input.operation === 'edit' && ack.value?.outcome === 'applied' && ack.value.revision === ack.rev ? null : ack.value?.text), described);
  }

  async stamped(value, ack, text) {
    if (this.owner.ctx.keepsNothing !== true || !plain(value) || text !== null && (typeof text !== 'string' || sourceHash(text) !== ack.hash &&
      (value.complete !== true || sourceHash(await storedText(text, ack.head.filename) ?? '') !== ack.hash))) return value;
    const stamp = await copyStamp(this.owner.env.EDITOR_KEY_SECRET, ack.head.documentId, ack.rev, ack.hash, true);
    return stamp ? {...value, stamp} : value;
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
    if (this.granted?.socket === socket && message.rev > this.granted.custody.state.revision) this.granted = null;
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
    this.rehydrate();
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
      if (this.silent?.socket !== socket) this.dropSilent(socket, SILENT_MS);
      const finish = value => { clearTimeout(timer); if (this.recalled === finish) this.recalled = null; resolve(value); };
      this.recalled = finish; this.recallSocket = socket;
      if (!this.send(socket, {type: 'recall'})) finish(false);
    }).then(async message => {
      if (!message) return false;
      return this.owner.exclusive(() => this.adopt(message, socket));
    }).finally(() => { this.recalling = null; });
    return this.recalling;
  }

  dropSilent(socket, ms) {
    const began = this.silent?.socket === socket ? this.silent.began : Date.now();
    this.answered(this.silent?.socket);
    this.silent = {socket, began, timer: setTimeout(() => {
      this.silent = null;
      if (this.holder() !== socket) return;
      this.owner.live.close(socket, 1012, 'custody_unanswered'); this.disconnected(socket);
      this.goneSince = began;
    }, ms)};
    this.silent.timer.unref?.();
  }

  answered(socket) {
    if (!this.silent || this.silent.socket !== socket) return;
    clearTimeout(this.silent.timer); this.silent = null;
  }

  refuseJoin(socket) {
    this.send(socket, {type: 'error', reason: 'custody_held'});
    this.owner.live.close(socket, 1008, 'custody_held');
  }

  released(socket, raw) {
    this.answered(socket);
    let message;
    try { message = JSON.parse(raw); } catch { message = null; }
    const custody = validHandover(message?.custody) ? message.custody : null;
    if (socket === this.recallSocket && this.recalled) return this.recalled(custody);
    this.rehydrate();
    if (!custody || this.attachment(socket)?.custody !== true || !this.head()?.custody) return;
    const adopting = this.owner.exclusive(() => this.adopt(custody, socket)).finally(() => {
      if (this.recalling === adopting) this.recalling = null;
    });
    this.recalling = adopting;
    return adopting;
  }

  async adopt(custody, socket, unkept = false) {
    const head = this.head();
    if (head?.custody && typeof this.owner.recoverCustody === 'function') custody = await this.owner.recoverCustody(head);
    if (!head?.custody || custody.head.capabilityHash !== head.capabilityHash || custody.state.documentId !== head.documentId ||
        custody.state.revision < head.custody.since) return false;
    const {custody: _held, rehydrated: _rehydrated, letIn, ...rest} = head;
    if (!rest.line && passed(custody.head.lines)) Object.assign(rest, lineOfHead({lineFrom: 'page', ...custody.head}));
    if (letIn) { rest.version = Math.max(custody.head.version, head.version); custody = {...custody, state: this.owner.asItStands(rest, custody.state) ?? custody.state}; }
    const kernel = createKernel({state: custody.state, host: {retainHistory: true, liveSession: true}, clock: Date.now,
      mintId: prefix => prefix + crypto.randomUUID().replaceAll('-', ''), invocationJournal: custody.journal});
    const collaboration = kernel.collaboration();
    if (unkept) rest.restoredRevision = custody.state.revision;
    rest.pageSeen = true;
    const next = this.owner.describe(custody.state, rest, Math.max(custody.head.version, head.version, rest.version ?? 0), collaboration);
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
    if (socket) {
      this.owner.live.close(socket, 4001, 'custody_released');
      for (const [id, row] of this.turns) if (row.socket === socket) {
        this.settle(id, row.source ? {text: custody.state.text, revision: custody.state.revision,
          filename: custody.state.filename, docKind: custody.state.docKind} : {released: true});
      }
    }
    return true;
  }

  disconnected(socket) {
    this.answered(socket);
    this.waiting.delete(socket);
    for (const [id, row] of this.turns) if (row.socket === socket) this.settle(id, {pending: true});
    if (socket === this.recallSocket) this.recalled?.(null);
    const granted = this.granted;
    if (granted?.socket !== socket) return;
    this.granted = null;
    void this.owner.exclusive(() => this.adopt(granted.custody, null, true));
  }
}
