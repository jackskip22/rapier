// SPDX-License-Identifier: AGPL-3.0-only
export function portSocket(post) {
  const open = new Map();
  let sequence = 0;
  class PortSocket {
    constructor(url, protocols) {
      this.readyState = 0; this.id = ++sequence;
      open.set(this.id, this);
      post({type: 'socket', op: 'open', id: this.id, url, protocols});
    }
    send(data) { if (this.readyState === 1) post({type: 'socket', op: 'send', id: this.id, data}); }
    close(code = 1000, reason = '') {
      if (this.readyState === 3) return;
      this.readyState = 3; open.delete(this.id);
      post({type: 'socket', op: 'close', id: this.id, code, reason});
    }
  }
  PortSocket.receive = value => {
    const socket = open.get(value.id);
    if (!socket) return;
    if (value.event === 'open') { socket.readyState = 1; socket.onopen?.({}); }
    else if (value.event === 'message') socket.onmessage?.({data: value.data});
    else if (value.event === 'error') socket.onerror?.({});
    else if (value.event === 'close') { socket.readyState = 3; open.delete(value.id); socket.onclose?.({code: value.code, reason: value.reason}); }
  };
  return PortSocket;
}

const CHECK = '{"type":"check"}', ANSWER_MS = 5000, LETTERS_A_MS = 10;
export const soundSocket = Real => class SoundSocket {
  constructor(url, protocols) {
    const real = this.real = new Real(url, protocols);
    this.heard = Date.now(); this.sent = 0; this.due = 0; this.quiet = this.dead = false;
    real.onopen = event => this.onopen?.(event);
    real.onerror = event => this.onerror?.(event);
    real.onmessage = event => { this.heard = Date.now(); this.sent = 0; this.rest(); this.onmessage?.(event); };
    real.onclose = event => this.over(event);
  }
  get readyState() { return this.dead ? 3 : this.real.readyState; }
  send(data) {
    this.real.send(data); this.sent += data.length;
    if (!this.quiet && !this.due && !data.startsWith('{"type":"presence"')) this.wait(false);
  }
  ask(ms) { if (!this.quiet && !this.due && this.readyState === 1 && Date.now() - this.heard >= ms) this.check(); }
  check() { if (this.readyState === 1) { this.real.send(CHECK); this.wait(true); } }
  wait(asked) {
    const from = Date.now(), look = ms => { const at = Date.now(); this.due = setTimeout(() => {
      const now = Date.now(), left = asked ? from + ANSWER_MS + this.sent / LETTERS_A_MS - now : 0;
      if (left > 0) return look(left);
      this.due = 0;
      if (!asked || now - at > ms + 2000) this.check(); else this.over({code: 1006, reason: 'line_silent'});
    }, ms); };
    look(ANSWER_MS);
  }
  rest() { clearTimeout(this.due); this.due = 0; }
  over(event) {
    if (this.dead) return;
    this.dead = true; this.rest();
    try { this.real.close(); } catch (_) {}
    this.onclose?.(event);
  }
  close(code, reason) { this.rest(); this.real.close(code, reason); }
};
