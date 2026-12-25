// SPDX-License-Identifier: AGPL-3.0-only
import {OAUTH_OWNER_SECONDS} from './oauth.mjs';
import {storedStorage} from './memory-storage.mjs';

const KEPT_MS = OAUTH_OWNER_SECONDS * 1000, RETIRED_MAX = 200;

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
    if (!ends.length) { if (!was) return; this.storage.kv.delete('agentsOff'); this.read = null; await this.storage.deleteAlarm(); }
    else {
      this.storage.kv.put('agentsOff', next); this.read = next;
      if (await this.storage.getAlarm() !== Math.max(...ends)) await this.storage.setAlarm(Math.max(...ends));
    }
    await this.storage.sync();
  }
  async renew(now = Date.now()) {
    const row = this.row(now); if (!row) return;
    const until = now + KEPT_MS, ends = [row.stopped, ...Object.values(row.retired)].filter(Boolean);
    if (Math.min(...ends) - now > KEPT_MS / 2) return;
    const next = {...row, stopped: row.stopped ? until : 0, retired: Object.fromEntries(Object.keys(row.retired).map(digest => [digest, until]))};
    this.storage.kv.put('agentsOff', next); this.read = next;
    await this.storage.setAlarm(until); await this.storage.sync();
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
    if (!this.row()) await this.storage.deleteAll();
    return true;
  }
}
