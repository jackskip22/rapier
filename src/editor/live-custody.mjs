// SPDX-License-Identifier: AGPL-3.0-only
import {PageDoor, validHandover} from '../mcp/page-door.mjs';
import {CUSTODY_PROTOCOL, sourceHash} from '../mcp/custody-wire.mjs';
import {checkpointOf, createCheckpointSchedule} from '../agent/checkpoint.mjs';

const underKey = (held, key) => {
  try {
    const {documentId, capabilityHash} = JSON.parse(atob(String(key).split('.')[4].replaceAll('-', '+').replaceAll('_', '/')));
    return documentId === held.head.documentId && /^[a-f0-9]{64}$/.test(capabilityHash) && capabilityHash !== held.head.capabilityHash
      ? {...held, head: {...held.head, capabilityHash}} : held;
  } catch (_) { return held; }
};

export function custodySocket(RealSocket, {store, key, rules, host = {}, events = {}, clock = () => Date.now(), tickMs = 60000, handbackBytes, stranded = null, page = ''}) {
  let storageRefused = false;
  return class CustodySocket {
    constructor(url, protocols) {
      this.readyState = 0;
      this.mode = 'claiming';
      this.door = null; this.local = null;
      const real = this.real = new RealSocket(url, protocols);
      real.quiet = true;
      real.onopen = async () => {
        if (!rules || storageRefused) { this.mode = 'plain'; real.quiet = false; return this.open(); }
        let held = null;
        try { held = await store.read(); } catch (_) {}
        this.held = validHandover(held) ? underKey(held, key) : null;
        real.send(JSON.stringify({type: 'custody', protocol: CUSTODY_PROTOCOL, key, tellsKept: true, page, held: !!this.held,
          rev: this.held?.state.revision ?? 0, hash: this.held?.hash ?? '0'.repeat(64)}));
      };
      real.onmessage = event => { void this.fromObject(event); };
      real.onerror = event => this.onerror?.(event);
      real.onclose = event => {
        this.readyState = 3;
        this.stopCheckpoints?.();
        this.local?.close(1000, 'left');
        if (event.code === 4001 && !this.leaving) void store.clear?.();
        this.onclose?.(event);
      };
    }

    open() { this.readyState = 1; this.onopen?.({}); }

    async attach(custody) {
      this.door = new PageDoor({handover: custody, rules, host, save: async value => {
        try { await store.write(value); }
        catch (error) { void this.storageFailure(); throw error; }
      }, handbackBytes,
        oversize: () => { if (this.mode === 'custody') void this.release(); }});
      this.local = this.door.connect();
      this.local.listeners.add(data => this.onmessage?.({data}));
      this.mode = 'custody';
      try { await store.write(this.door.custody()); }
      catch (_) { await this.storageFailure(); return; }
      if (this.mode !== 'custody' || this.real.readyState !== 1) return;
      if (this.tellKept) this.real.send(JSON.stringify({type: 'kept'}));
      this.checkpoints();
      this.open();
    }

    async storageFailure() {
      storageRefused = true;
      if (this.mode !== 'custody') return;
      await this.release();
      this.stopCheckpoints?.();
      try { this.real.close(1011, 'custody_store_failed'); } catch (_) {}
    }

    checkpoints() {
      let written = this.door.state.revision;
      this.schedule = createCheckpointSchedule({clock, linked: () => this.mode === 'custody' && this.real.readyState === 1,
        write: () => {
          if (this.checkpointsRefused) return;
          const state = this.door.state;
          written = state.revision;
          this.real.send(JSON.stringify({type: 'checkpoint', ...checkpointOf({text: state.text, revision: state.revision, filename: state.filename})}));
        }});
      const changed = () => { if (this.door.state.revision !== written) this.schedule.changed(); };
      const hidden = event => {
        if (event?.type === 'pagehide' && event.persisted !== true) { this.releaseNow(); return; }
        if (event?.type === 'visibilitychange' && events.document?.visibilityState !== 'hidden') return;
        changed(); void this.schedule.pagehide();
      };
      this.timer = setInterval(() => { changed(); void this.schedule.tick(); }, tickMs);
      this.timer.unref?.();
      events.addEventListener?.('pagehide', hidden);
      events.addEventListener?.('visibilitychange', hidden);
      this.stopCheckpoints = () => {
        this.stopCheckpoints = null;
        clearInterval(this.timer);
        events.removeEventListener?.('pagehide', hidden);
        events.removeEventListener?.('visibilitychange', hidden);
      };
    }

    async fromObject(event) {
      if (this.mode === 'plain') return this.onmessage?.(event);
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (this.mode === 'claiming' && message.type === 'custody') {
        this.keep = message.keep === true;
        this.tellKept = message.tellKept === true;
        this.real.quiet = !(this.here = message.here === true) && !message.refused;
        if (validHandover(message.handover)) {
          if (this.held && this.held.state.text !== message.handover.state.text) await this.keepStranded(false);
          return this.attach(message.handover);
        }
        if (message.resumed === true && this.held) return this.attach(this.held);
        this.mode = 'plain';
        if (this.held) void this.keepStranded(true);
        return this.open();
      }
      if (this.mode !== 'custody') return;
      if (message.type === 'checkpoint' && message.reason === 'checkpoint_not_kept') { this.checkpointsRefused = true; return; }
      if (message.type === 'source' && typeof message.turn === 'string') {
        await this.door.pending;
        const state = this.door.state;
        try { this.real.send(JSON.stringify({type: 'source', turn: message.turn, text: state.text, revision: state.revision,
          filename: state.filename, docKind: state.docKind, hash: sourceHash(state.text)})); } catch (_) {}
        return;
      }
      if (this.here && ['turn', 'recall'].includes(message.type)) try { this.real.send('{"type":"here"}'); } catch (_) {}
      if (message.type === 'turn') {
        const ack = await this.door.turn(message).catch(() => ({refused: 'editor_unavailable'}));
        this.real.send(JSON.stringify({type: 'ack', turn: message.turn, ...ack}));
      } else if (message.type === 'recall') {
        await this.release();
      }
    }

    async keepStranded(clear) {
      const copy = this.held;
      this.held = null;
      let kept = false;
      try { kept = await stranded?.(copy) === true; } catch (_) {}
      if (kept && clear) { try { await store.clear?.(); } catch (_) {} }
      return kept;
    }

    async release() {
      this.mode = 'released';
      await this.door.pending;
      try { this.real.send(JSON.stringify({type: 'release', custody: this.door.custody()})); } catch (_) {}
    }

    detachClient() { this.local?.close(1000, 'renamed'); this.local = null; }
    attachClient() {
      this.local = this.door.connect();
      this.local.listeners.add(data => this.onmessage?.({data}));
      this.open();
    }

    releaseNow() {
      if (this.mode !== 'custody' || this.real.readyState !== 1) return;
      if (this.keep) { this.mode = 'released'; return; }
      this.mode = 'released';
      try { this.real.send(JSON.stringify({type: 'release', custody: this.door.custody()})); } catch (_) {}
    }

    context(args) { return this.mode === 'custody' ? this.door.context(args) : null; }
    sync(args) { return this.mode === 'custody' ? this.door.sync(args) : null; }

    send(data) {
      if (this.mode === 'custody') {
        if (!data.startsWith('{"type":"presence"')) this.real.ask?.(data === '{"type":"check"}' ? 50000 : 20000);
        return this.local.send(data);
      }
      if (this.mode === 'released') return;
      return this.real.send(data);
    }

    close(code = 1000, reason = '') {
      this.stopCheckpoints?.();
      const closing = () => { try { this.real.close(code, reason); } catch (_) {} };
      this.leaving = this.keep === true && reason === 'left';
      if (this.mode === 'custody' && this.real.readyState === 1 && (!this.keep || this.leaving)) return void this.release().then(closing, closing);
      closing();
    }
  };
}
