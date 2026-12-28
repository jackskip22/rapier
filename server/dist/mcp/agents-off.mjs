// SPDX-License-Identifier: AGPL-3.0-only
import {OAUTH_OWNER_SECONDS} from './oauth.mjs';
import {storedStorage} from './memory-storage.mjs';
import {PairingStore} from './pairing-store.mjs';

const KEPT_MS = OAUTH_OWNER_SECONDS * 1000, RETIRED_MAX = 200, CODES_MAX = 32, PAGE_KEEPS_MS = 30 * 86400000;

export class AgentsOff {
  constructor(ctx) { this.storage = ctx.keepsNothing === true ? storedStorage(ctx) : null; }
  row(now = Date.now()) {
    if (!this.storage) return null;
    if (this.read === undefined) this.read = this.storage.kv.get('agentsOff') ?? null;
    if (!this.read) return null;
    const retired = Object.fromEntries(Object.entries(this.read.retired).filter(([, until]) => until > now)), stopped = this.read.stopped > now ? this.read.stopped : 0;
    return stopped || Object.keys(retired).length ? {...this.read, retired, stopped} : null;
  }
  async keep(head, retiring = [], edited = undefined, now = Date.now(), by = undefined) {
    if (!this.storage) return;
    const was = this.row(now), off = head.liveStopped === true || head.agentAccess === false, until = now + KEPT_MS;
    const stopped = !off ? 0 : was?.stopped && was.stopped - now > KEPT_MS / 2 ? was.stopped : until;
    const retired = Object.fromEntries([...Object.entries(was?.retired || {}), ...retiring.map(digest => [digest, until])].slice(-RETIRED_MAX));
    delete retired[head.capabilityHash];
    const alone = head.bearer === true && (retiring.length > 0 || was?.alone === true && was.key === head.capabilityHash);
    const next = {key: head.capabilityHash, epoch: head.pairEpoch || 0, stopped, ...(head.liveStopped === true ? {ended: true} : {}), ...(alone ? {alone} : {}), ...(edited || was?.edited ? {edited: edited || was.edited} : {}), ...(retiring.length ? by ? {by} : {} : was?.by ? {by: was.by} : {}), retired};
    if (was && JSON.stringify(was) === JSON.stringify(next)) return;
    const ends = [stopped, ...Object.values(retired)].filter(Boolean);
    if (!ends.length) { if (!was) return; this.storage.kv.delete('agentsOff'); this.read = null; }
    else { this.storage.kv.put('agentsOff', next); this.read = next; }
    await this.wake();
  }
  async wake(now = Date.now()) {
    const row = this.row(now), ends = [this.storage.kv.get('browser'), Math.max(0, ...(this.storage.kv.get('codes')?.rows || []).map(row => row.expiresAt)), row && Math.max(row.stopped, ...Object.values(row.retired)),
      this.storage.kv.get('owed') !== undefined && this.storage.kv.get('browser') === undefined && now + PAGE_KEEPS_MS].filter(Boolean);
    if (!ends.length) await this.storage.deleteAll();
    else {
      const at = await this.storage.getAlarm(), first = Math.min(...ends, at > now ? at : Infinity);
      if (at !== first) await this.storage.setAlarm(first);
    }
    await this.storage.sync();
  }
  bringCodes(kv, now = Date.now()) {
    const kept = this.storage?.kv.get('codes');
    if (kept) for (const row of kept.rows) if (row.expiresAt > now) new PairingStore(kv, kept.epoch).put(row, now);
  }
  async keepCodes(store, lasts, now = Date.now()) {
    if (!this.storage) return;
    const was = this.storage.kv.get('codes'), had = new Map(was?.epoch === store.epoch ? was.rows.filter(row => row.expiresAt > now).map(row => [row.secretHash, row]) : []);
    const all = store.rows(now).map(({where: _where, askedAt: _asked, ...row}) => row), rows = [...all.filter(row => had.has(row.secretHash)), ...all.filter(row => !had.has(row.secretHash))].slice(0, CODES_MAX);
    const same = ({expiresAt: _end, ...row}) => JSON.stringify(row), stands = row => { const old = had.get(row.secretHash); return old && same(old) === same(row) && row.expiresAt - old.expiresAt < lasts / 2; };
    if (rows.length === had.size && rows.every(stands)) return;
    if (rows.length) this.storage.kv.put('codes', {epoch: store.epoch, rows}); else this.storage.kv.delete('codes');
    await this.wake(now);
  }
  inBrowser(now = Date.now()) { return this.storage?.kv.get('browser') > now; }
  async browserHas(has = true, now = Date.now()) {
    if (!this.storage || (has ? this.inBrowser(now + PAGE_KEEPS_MS / 2) : !this.inBrowser(now))) return;
    if (has) this.storage.kv.put('browser', now + PAGE_KEEPS_MS); else { this.storage.kv.delete('browser'); this.storage.kv.delete('owed'); }
    await this.wake(now);
  }
  async owe(revision) { if (this.storage) { this.storage.kv.put('owed', revision); await this.wake(); } }
  missed(revision) {
    if (!(this.storage?.kv.get('owed') > revision)) return null;
    this.storage.kv.put('owed', Number.MAX_SAFE_INTEGER);
    return {after: revision};
  }
  async told() { if (this.storage?.kv.get('owed') !== undefined) { this.storage.kv.delete('owed'); await this.wake(); } }
  async renew(now = Date.now()) {
    const row = this.row(now); if (!row) return;
    const until = now + KEPT_MS, ends = [row.stopped, ...Object.values(row.retired)].filter(Boolean);
    if (Math.min(...ends) - now > KEPT_MS / 2) return;
    const next = {...row, stopped: row.stopped ? until : 0, retired: Object.fromEntries(Object.keys(row.retired).map(digest => [digest, until]))};
    this.storage.kv.put('agentsOff', next); this.read = next;
    await this.wake(now);
  }
  tells(head) {
    const row = this.row();
    return head.liveStopped === true || head.agentAccess === false || row?.alone === true && row.key === head.capabilityHash ? head.capabilityHash : null;
  }
  heard(digest) {
    const row = this.row();
    if (row?.alone !== true || row.key !== digest) return;
    const {alone: _alone, ...rest} = row;
    this.storage.kv.put('agentsOff', rest); this.read = rest;
  }
  shuts(digest, own = false) {
    const row = this.row();
    return !!row && (Object.hasOwn(row.retired, digest) || !own && row.stopped > 0);
  }
  before(page) {
    const row = this.row();
    return !!row && typeof page?.ownerKey !== 'string' && (page?.pairEpoch || 0) < row.epoch;
  }
  pressed(page) {
    const row = this.row();
    return !!row?.by && page?.pairSessionHash === row.by && page.pairEpoch === row.epoch - 1 ? row.epoch : null;
  }
  async alarm() {
    if (!this.storage) return false;
    this.read = undefined;
    const now = Date.now();
    if (!this.inBrowser(now)) { this.storage.kv.delete('browser'); this.storage.kv.delete('owed'); }
    if (!this.storage.kv.get('codes')?.rows.some(row => row.expiresAt > now)) this.storage.kv.delete('codes');
    if (!this.row(now)) this.storage.kv.delete('agentsOff');
    await this.storage.deleteAlarm();
    await this.wake(now);
    return true;
  }
}
