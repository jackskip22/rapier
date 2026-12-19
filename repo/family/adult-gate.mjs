// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const POP_URL = new URL('../editor/pop.js', import.meta.url);
const START_MARKER = 'const _rapierAdultGateRuntime =';
const END_MARKER = 'globalThis.RapierAdultGate = Object.freeze({check: _rapierAdultGate});';
const APP_NAME_EXPR = "(globalThis.RapierPlatform?.environment?.app === 'watercolor' ? 'Watercolor' : 'Rapier')";

const ADULT_GATE_CSS = '.rapier-adult-gate-overlay{position:fixed;inset:0;z-index:60;background:var(--scrim,rgba(0,0,0,.62));display:flex;align-items:flex-end;justify-content:center}'
  + '.rapier-adult-gate-sheet{width:min(100%,560px);max-height:min(88svh,760px);margin:0 auto;background:var(--surface,#111);color:var(--text,#f5f5f3);display:flex;flex-direction:column;overflow:hidden}'
  + '.rapier-adult-gate-sheet:focus{outline:none}'
  + '.rapier-adult-gate-head{flex-shrink:0;min-height:56px;display:flex;align-items:center;padding:8px 22px 2px}'
  + '.rapier-adult-gate-title{margin:0;font:620 18px/1.2 var(--sans,system-ui,sans-serif);letter-spacing:-.035em;text-transform:lowercase}'
  + '.rapier-adult-gate-body{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:8px 22px max(28px,env(safe-area-inset-bottom));text-align:left}'
  + '.rapier-adult-gate-msg{margin:0 0 8px;font:500 16px/1.45 var(--sans,system-ui,sans-serif);color:var(--text,#f5f5f3);overflow-wrap:anywhere}'
  + '.rapier-adult-gate-note{margin:0 0 20px;font:500 12px/1.5 var(--sans,system-ui,sans-serif);color:var(--muted,#8b8b87);overflow-wrap:anywhere}'
  + '.rapier-adult-gate-actions{display:flex;flex-direction:column;gap:8px;margin:0}'
  + '.rapier-adult-gate-btn{appearance:none;-webkit-appearance:none;width:100%;min-height:48px;padding:0 16px;border:0;border-radius:0;background:var(--surface-2,#1c1c1c);color:var(--text,#f5f5f3);font:600 13px/1 var(--mono,monospace);letter-spacing:.04em;text-transform:uppercase;text-align:left;cursor:pointer;touch-action:manipulation}'
  + '.rapier-adult-gate-btn:focus-visible{outline:2px solid var(--text,#f5f5f3);outline-offset:3px}'
  + '@media(hover:hover) and (pointer:fine){.rapier-adult-gate-btn:hover{opacity:.78}}'
  + '.rapier-adult-gate-actions[data-pop-plain]>[data-pop="cancel"]:last-child{margin-top:24px}';

export function extractRapierAdultGate(appName = 'Rapier') {
  if (typeof appName !== 'string' || !appName.trim()) {
    throw new Error('adult-gate: appName must be a non-empty string.');
  }
  const popSource = readFileSync(POP_URL, 'utf8');
  const start = popSource.indexOf(START_MARKER);
  if (start < 0) throw new Error('adult-gate: missing _rapierAdultGateRuntime in repo/editor/pop.js.');
  const end = popSource.indexOf(END_MARKER, start);
  if (end < 0) throw new Error('adult-gate: missing RapierAdultGate export in repo/editor/pop.js.');
  const block = popSource.slice(start, end + END_MARKER.length);
  if (!block.includes(APP_NAME_EXPR)) {
    throw new Error('adult-gate: expected app-name expression not found in repo/editor/pop.js.');
  }
  return block.replace(APP_NAME_EXPR, JSON.stringify(appName.trim()));
}

export function createRapierAdultGate({ appName = 'Rapier', confirm, now = () => Date.now(), random = Math.random } = {}) {
  const math = Object.create(Math, { random: { value: random, configurable: true } });
  const sandbox = { Math: math, Object, Promise, String, _rapierNow: now, rapierConfirm: confirm };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(extractRapierAdultGate(appName), sandbox, { filename: 'rapier-adult-gate.js' });
  return sandbox.RapierAdultGate;
}

export function adultGateSource({ appName }) {
  return appName === 'Opus Converter' ? opusAdultGateSource(appName) : sharedAdultGateSource(appName);
}

function sharedAdultGateSource(appName) {
  const core = extractRapierAdultGate(appName);
  return `(() => {
  'use strict';
  const _rapierNow = () => Date.now();
  const P = 'rapier-adult-gate-';
  const CSS = ${JSON.stringify(ADULT_GATE_CSS)};
  let activeClose = null;

  function rapierConfirm(options = {}) {
    if (typeof document !== 'object' || !document?.body) return Promise.resolve(false);
    if (!document.getElementById(P + 'style')) {
      const style = document.createElement('style');
      style.id = P + 'style';
      style.textContent = CSS;
      (document.head || document.documentElement || document.body).appendChild(style);
    }
    if (activeClose) { try { activeClose(false); } catch {} }
    return new Promise(resolve => {
      const mk = (tag, suffix, parent, text) => {
        const node = document.createElement(tag);
        if (suffix) node.className = P + suffix;
        if (text != null) node.textContent = String(text);
        if (parent) parent.appendChild(node);
        return node;
      };
      const previousFocus = document.activeElement;
      const savedInert = new Map();
      const backdropNodes = [];
      const appNode = document.querySelector?.('.app');
      if (appNode) backdropNodes.push(appNode);
      if (typeof document.querySelectorAll === 'function') {
        for (const node of document.querySelectorAll('.overlay.open')) backdropNodes.push(node);
      }
      for (const node of backdropNodes) {
        if (!savedInert.has(node)) { savedInert.set(node, Boolean(node.inert)); node.inert = true; }
      }

      const overlay = mk('div', 'overlay');
      overlay.dataset.adultGate = '1';
      const sheet = mk('div', 'sheet', overlay);
      for (const [k, v] of [['role', 'dialog'], ['aria-modal', 'true'], ['aria-labelledby', P + 'title'], ['aria-describedby', P + 'msg']]) {
        sheet.setAttribute(k, v);
      }
      sheet.tabIndex = -1;

      const head = mk('div', 'head', sheet);
      mk('h2', 'title', head, options.title || 'for grown-ups').id = P + 'title';
      const body = mk('div', 'body', sheet);
      mk('p', 'msg', body, options.message || '').id = P + 'msg';
      if (options.note) mk('p', 'note', body, options.note);

      const actions = mk('div', 'actions', body);
      actions.setAttribute('data-pop-row', '');
      if (options.plain !== false) actions.setAttribute('data-pop-plain', '');

      const buttons = [];
      let settled = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (activeClose === finish) activeClose = null;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        for (const [node, wasInert] of savedInert) node.inert = wasInert;
        if (previousFocus?.isConnected && !previousFocus.disabled && typeof previousFocus.focus === 'function') {
          try { previousFocus.focus({ preventScroll: true }); } catch {}
        }
        resolve(result);
      }
      const addBtn = (label, pop, attr, attrVal, result) => {
        const btn = mk('button', 'btn', actions, label);
        btn.type = 'button';
        btn.setAttribute('data-pop', pop);
        btn.setAttribute(attr, attrVal);
        btn.addEventListener('click', () => finish(result));
        buttons.push(btn);
      };
      for (const [label, value, index] of [[options.confirmLabel, true, '0'], [options.secondaryLabel, 'secondary', '1'], [options.thirdLabel, 'third', '2']]) {
        if (label != null && label !== '') addBtn(label, 'affirm', 'data-adult-answer', index, value);
      }
      addBtn(options.cancelLabel || 'Cancel', 'cancel', 'data-adult-cancel', '1', false);

      overlay.addEventListener('click', event => { if (event.target === overlay) finish(false); });

      function onKeydown(event) {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          finish(false);
          return;
        }
        if (event.key !== 'Tab' || !buttons.length) return;
        const first = buttons[0], last = buttons[buttons.length - 1], active = document.activeElement;
        if (!buttons.includes(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }

      activeClose = finish;
      document.addEventListener('keydown', onKeydown, true);
      document.body.appendChild(overlay);
      const focusSheet = () => { if (!settled) sheet.focus({ preventScroll: true }); };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(focusSheet);
      else focusSheet();
    });
  }

  globalThis.RapierAdultGateUI = Object.freeze({
    isOpen: () => !!activeClose,
    dismiss: () => activeClose ? (activeClose(false), true) : false,
  });

${core}
})();`;
}

function opusAdultGateSource(appName) {
  const core = extractRapierAdultGate(appName);
  return `(() => {
  'use strict';
  const _rapierNow = () => Date.now();
  const STYLE_ID = 'rapier-adult-gate-style';
  const CSS = ${JSON.stringify(ADULT_GATE_CSS)};
  let activeClose = null;

  function ensureStyle() {
    if (typeof document !== 'object' || !document || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement || document.body).appendChild(style);
  }

  function rapierConfirm(options = {}) {
    if (typeof document !== 'object' || !document?.body) return Promise.resolve(false);
    ensureStyle();
    if (activeClose) {
      try { activeClose(false); } catch {}
    }
    return new Promise(resolve => {
      const previousFocus = document.activeElement;
      const savedInert = new Map();
      const backdropNodes = [];
      const appNode = document.querySelector?.('.app');
      if (appNode) backdropNodes.push(appNode);
      if (typeof document.querySelectorAll === 'function') {
        for (const node of document.querySelectorAll('.overlay.open')) backdropNodes.push(node);
      }
      for (const node of backdropNodes) {
        if (!savedInert.has(node)) {
          savedInert.set(node, Boolean(node.inert));
          node.inert = true;
        }
      }

      const overlay = document.createElement('div');
      overlay.className = 'rapier-adult-gate-overlay';
      overlay.dataset.adultGate = '1';

      const sheet = document.createElement('div');
      sheet.className = 'rapier-adult-gate-sheet';
      sheet.setAttribute('role', 'dialog');
      sheet.setAttribute('aria-modal', 'true');
      sheet.setAttribute('aria-labelledby', 'rapier-adult-gate-title');
      sheet.setAttribute('aria-describedby', 'rapier-adult-gate-msg');
      sheet.tabIndex = -1;

      const head = document.createElement('div');
      head.className = 'rapier-adult-gate-head';
      const title = document.createElement('h2');
      title.id = 'rapier-adult-gate-title';
      title.className = 'rapier-adult-gate-title';
      title.textContent = String(options.title || 'for grown-ups');
      head.appendChild(title);

      const body = document.createElement('div');
      body.className = 'rapier-adult-gate-body';
      const msg = document.createElement('p');
      msg.id = 'rapier-adult-gate-msg';
      msg.className = 'rapier-adult-gate-msg';
      msg.textContent = String(options.message || '');
      body.appendChild(msg);

      if (options.note) {
        const note = document.createElement('p');
        note.className = 'rapier-adult-gate-note';
        note.textContent = String(options.note);
        body.appendChild(note);
      }

      const actions = document.createElement('div');
      actions.className = 'rapier-adult-gate-actions';
      actions.setAttribute('data-pop-row', '');
      if (options.plain !== false) actions.setAttribute('data-pop-plain', '');

      const buttons = [];
      const choices = [
        [options.confirmLabel, true, '0'],
        [options.secondaryLabel, 'secondary', '1'],
        [options.thirdLabel, 'third', '2'],
      ];
      let settled = false;
      function finish(result) {
        if (settled) return;
        settled = true;
        if (activeClose === finish) activeClose = null;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        for (const [node, wasInert] of savedInert) node.inert = wasInert;
        if (previousFocus && previousFocus.isConnected && !previousFocus.disabled && typeof previousFocus.focus === 'function') {
          try { previousFocus.focus({ preventScroll: true }); } catch {}
        }
        resolve(result);
      }

      for (const [label, value, index] of choices) {
        if (label == null || label === '') continue;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rapier-adult-gate-btn';
        btn.setAttribute('data-pop', 'affirm');
        btn.setAttribute('data-adult-answer', index);
        btn.textContent = String(label);
        btn.addEventListener('click', () => finish(value));
        actions.appendChild(btn);
        buttons.push(btn);
      }

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'rapier-adult-gate-btn';
      cancelBtn.setAttribute('data-pop', 'cancel');
      cancelBtn.setAttribute('data-adult-cancel', '1');
      cancelBtn.textContent = String(options.cancelLabel || 'Cancel');
      cancelBtn.addEventListener('click', () => finish(false));
      actions.appendChild(cancelBtn);
      buttons.push(cancelBtn);

      body.appendChild(actions);
      sheet.appendChild(head);
      sheet.appendChild(body);
      overlay.appendChild(sheet);

      overlay.addEventListener('click', event => {
        if (event.target === overlay) finish(false);
      });

      function onKeydown(event) {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          finish(false);
          return;
        }
        if (event.key !== 'Tab' || !buttons.length) return;
        const first = buttons[0];
        const last = buttons[buttons.length - 1];
        const active = document.activeElement;
        if (!buttons.includes(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus({ preventScroll: true });
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }

      activeClose = finish;
      document.addEventListener('keydown', onKeydown, true);
      document.body.appendChild(overlay);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { if (!settled) sheet.focus({ preventScroll: true }); });
      } else {
        sheet.focus({ preventScroll: true });
      }
    });
  }

  globalThis.RapierAdultGateUI = Object.freeze({
    isOpen: () => !!activeClose,
    dismiss: () => {
      if (!activeClose) return false;
      activeClose(false);
      return true;
    },
  });

${core}
})();`;
}
