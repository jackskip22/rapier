import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HELP_TEXT = 'Press Escape, then Tab to leave the editor. Tab within a table moves between cells; Tab within a list changes its indent. Control or Command with Shift and slash lists every keyboard shortcut.';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

async function startHarness() {
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.2');
      const rel = u.pathname === '/' ? 'rapier.html' : decodeURIComponent(u.pathname.slice(1));
      const full = path.resolve(repoDir, rel);
      if (!full.startsWith(repoDir)) {
        res.writeHead(403);
        res.end();
        return;
      }
      const body = await fsp.readFile(full);
      res.writeHead(200, {
        'content-type': MIME[path.extname(full)] || 'application/octet-stream',
        'cache-control': 'no-store',
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise(r => server.listen(0, '127.0.0.2', r));
  const port = server.address().port;
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rapier-a11y-faults-'));
  const chromeBin = process.env.RAPIER_CHROME || '/usr/bin/chromium';
  const proc = spawn(chromeBin, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-field-trial-config',
    '--hide-scrollbars',
    '--force-renderer-accessibility',
    '--remote-debugging-port=0',
    '--window-size=1400,1000',
    '--user-data-dir=' + path.join(tmpDir, 'profile'),
    'about:blank',
  ], {
    env: {...process.env, LC_ALL: 'C.UTF-8'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let browserWs = '';
  const stderr = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chromium startup timeout')), 20000);
    proc.stderr.on('data', chunk => {
      stderr.push(chunk.toString());
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(stderr.join(''));
      if (m) {
        clearTimeout(timer);
        browserWs = m[1];
        resolve();
      }
    });
  });

  const httpBase = browserWs.replace(/^ws:\/\/([^/]+).*/, 'http://$1');
  const list = await (await fetch(httpBase + '/json/list')).json();
  const target = list.find(t => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });

  let seq = 1;
  const pending = new Map();
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.rej(new Error(p.method + ': ' + JSON.stringify(msg.error)));
      else p.res(msg.result);
    }
  };
  const cdp = (method, params = {}, timeoutMs = 15000) => new Promise((res, rej) => {
    const id = seq++;
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error('Timeout on ' + method));
    }, timeoutMs);
    pending.set(id, {res, rej, timer, method});
    ws.send(JSON.stringify({id, method, params}));
  });
  const evalJs = async (expression, timeoutMs = 12000) => {
    const r = await cdp('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, timeoutMs);
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    }
    return r.result?.value;
  };

  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('DOM.enable');
  await cdp('Accessibility.enable');

  async function waitBoot() {
    await evalJs(`typeof _rapierRuntimeReady === 'undefined' ? true : _rapierRuntimeReady`, 15000).catch(() => {});
    for (let i = 0; i < 80; i++) {
      const ok = await evalJs(`!!document.getElementById('editor-blocks') && !!document.getElementById('file-input')`).catch(() => false);
      if (ok) return;
      await new Promise(r => setTimeout(r, 60));
    }
    throw new Error('Editor did not finish booting');
  }

  async function setFileInput(name, content) {
    const file = path.join(tmpDir, name);
    await fsp.writeFile(file, content, 'utf8');
    const {root} = await cdp('DOM.getDocument', {depth: 0});
    const {nodeId} = await cdp('DOM.querySelector', {nodeId: root.nodeId, selector: '#file-input'});
    await cdp('DOM.setFileInputFiles', {nodeId, files: [file]});
  }

  async function linearStaticTexts() {
    const ax = await cdp('Accessibility.getFullAXTree');
    const byId = new Map(ax.nodes.map(n => [n.nodeId, n]));
    const root = ax.nodes.find(n => n.role?.value === 'RootWebArea') || ax.nodes[0];
    const texts = [];
    function walk(id) {
      const n = byId.get(id);
      if (!n) return;
      if (!n.ignored && n.role?.value === 'StaticText') {
        const v = (n.name?.value || '').trim();
        if (v) texts.push(v);
      }
      for (const cid of n.childIds || []) walk(cid);
    }
    if (root) walk(root.nodeId);
    return {ax, texts};
  }

  async function close() {
    try { ws.close(); } catch {}
    await new Promise(r => {
      if (proc.exitCode !== null) { r(); return; }
      proc.once('exit', r);
      try { proc.kill('SIGKILL'); } catch { r(); }
    });
    try { server.closeAllConnections?.(); server.close(); } catch {}
    await fsp.rm(tmpDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}).catch(() => {});
  }

  return {port, cdp, evalJs, waitBoot, setFileInput, linearStaticTexts, close};
}

const AUDIT_SCRIPT = `((selectors, options = {}) => {
  const vw = window.innerWidth;
  const docClientW = document.documentElement.clientWidth;
  const maxRight = Math.max(vw, docClientW);
  const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'range', 'file', 'color', 'hidden', 'button', 'submit', 'reset', 'image']);
  const roots = selectors.map(s => document.querySelector(s)).filter(Boolean);
  if (!roots.length) return {missing: selectors};

  function elLabel(el) {
    if (!el || el.nodeType !== 1) return '';
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string' && el.className.trim()
      ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.')
      : '';
    return el.tagName.toLowerCase() + id + cls;
  }

  function isHiddenOrSrOnly(el) {
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.id === 'toast-root') return true;
      if (cur.hidden) return true;
      if (cur.tagName === 'DIALOG' && !cur.open && !cur.hasAttribute('open') && !cur.classList.contains('open')) return true;
      if (cur.inert) return true;
      if (cur.getAttribute('data-open') === 'false') return true;
      if (cur.getAttribute('aria-hidden') === 'true' && (cur.classList.contains('theme-switcher__selection') || cur.id === 'format-toolbar' || cur.classList.contains('source-highlight'))) return true;
      if (cur.classList.contains('sr-only') || cur.classList.contains('visually-hidden')) return true;
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return true;
      if ((cs.clipPath && cs.clipPath.includes('inset(50%)')) || (cs.width === '1px' && cs.height === '1px' && cs.overflow === 'hidden')) return true;
    }
    return false;
  }

  const clipped = [];
  const overlaps = [];
  const offscreen = [];
  const textBoxes = [];

  for (const scopeRoot of roots) {
    function canScrollX(el) {
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const cs = getComputedStyle(cur);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && cur.scrollWidth > cur.clientWidth + 1) return true;
        if (cur === scopeRoot) break;
      }
      return false;
    }

    function visibleClipBox(el) {
      let left = -1e9, top = -1e9, right = 1e9, bottom = 1e9;
      for (let cur = el.parentElement; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const cs = getComputedStyle(cur);
        const ox = cs.overflowX;
        const oy = cs.overflowY;
        const cr = cur.getBoundingClientRect();
        const bl = parseFloat(cs.borderLeftWidth) || 0;
        const br = parseFloat(cs.borderRightWidth) || 0;
        const bt = parseFloat(cs.borderTopWidth) || 0;
        const bb = parseFloat(cs.borderBottomWidth) || 0;
        if (ox === 'hidden' || ox === 'clip' || ox === 'auto' || ox === 'scroll') {
          left = Math.max(left, cr.left + bl);
          right = Math.min(right, cr.right - br);
        }
        if (oy === 'hidden' || oy === 'clip' || oy === 'auto' || oy === 'scroll') {
          top = Math.max(top, cr.top + bt);
          bottom = Math.min(bottom, cr.bottom - bb);
        }
        if (cur === scopeRoot || cur === document.body) break;
      }
      return {left, top, right, bottom};
    }

    function findClipAncestor(el, rect) {
      let scrollHandledX = false;
      let scrollHandledY = false;
      for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
        const cs = getComputedStyle(cur);
        const ox = cs.overflowX;
        const oy = cs.overflowY;
        const cr = cur.getBoundingClientRect();
        const bl = parseFloat(cs.borderLeftWidth) || 0;
        const br = parseFloat(cs.borderRightWidth) || 0;
        const bt = parseFloat(cs.borderTopWidth) || 0;
        const bb = parseFloat(cs.borderBottomWidth) || 0;
        const cl = cr.left + bl;
        const cRight = cr.right - br;
        const ct = cr.top + bt;
        const cb = cr.bottom - bb;
        if (!scrollHandledX) {
          if (ox === 'hidden' || ox === 'clip') {
            if (rect.left < cl - 1.5 || rect.right > cRight + 1.5) {
              return {axis: 'x', ancestor: elLabel(cur)};
            }
          } else if ((ox === 'auto' || ox === 'scroll') && cur.scrollWidth > cur.clientWidth + 1) {
            scrollHandledX = true;
          }
        }
        if (!scrollHandledY) {
          if (options.allowCardClamp && cur.classList.contains('rapier-notes-card-body--clamped')) {
            scrollHandledY = true;
          } else if (oy === 'hidden' || oy === 'clip') {
            if (rect.top < ct - 1.5 || rect.bottom > cb + 1.5) {
              return {axis: 'y', ancestor: elLabel(cur)};
            }
          } else if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 1) {
            scrollHandledY = true;
          }
        }
        if (cur === scopeRoot || cur === document.body) break;
      }
      return null;
    }

    function pushVisibleBox(item) {
      const cb = visibleClipBox(item.el);
      const l = Math.max(item.left, cb.left);
      const t = Math.max(item.top, cb.top);
      const r = Math.min(item.right, cb.right);
      const b = Math.min(item.bottom, cb.bottom);
      if (r - l > 1 && b - t > 1) {
        textBoxes.push({...item, scopeRoot, left: l, top: t, right: r, bottom: b});
      }
    }

    const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const txt = node.nodeValue.replace(/\\s+/g, ' ').trim();
      if (!txt) continue;
      const el = node.parentElement;
      if (!el || isHiddenOrSrOnly(el)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5);
      if (!rects.length) continue;
      const union = range.getBoundingClientRect();
      const clipHit = findClipAncestor(el, union);
      if (clipHit) {
        clipped.push({el: elLabel(el), text: txt.slice(0, 50), ...clipHit});
      }
      if (!canScrollX(el) && (union.left < -1.5 || union.right > maxRight + 1.5)) {
        offscreen.push({el: elLabel(el), text: txt.slice(0, 50), left: Math.round(union.left), right: Math.round(union.right), maxRight: Math.round(maxRight)});
      }
      for (const r of rects) {
        pushVisibleBox({kind: 'text', node, el, label: elLabel(el), text: txt.slice(0, 40), left: r.left, top: r.top, right: r.right, bottom: r.bottom});
      }
    }

    for (const el of scopeRoot.querySelectorAll('button, input, textarea, select, label, [role="button"], [role="tab"], [role="radio"], [role="switch"], h1, h2, h3, summary, .settings-section__title, .rapier-notes-card')) {
      if (isHiddenOrSrOnly(el)) continue;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        if (el.tagName === 'INPUT' && NON_TEXT_INPUTS.has((el.type || 'text').toLowerCase())) continue;
        const val = el.value || el.placeholder || '';
        if (val && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2 && el.tagName === 'INPUT') {
          clipped.push({el: elLabel(el), text: val.slice(0, 40), axis: 'x', ancestor: elLabel(el)});
        }
        if (val && el.tagName === 'INPUT') {
          pushVisibleBox({
            kind: 'input',
            node: el,
            el,
            label: elLabel(el),
            text: val.slice(0, 40),
            left: r.left + (parseFloat(cs.paddingLeft) || 0),
            top: r.top + (parseFloat(cs.paddingTop) || 0),
            right: r.right - (parseFloat(cs.paddingRight) || 0),
            bottom: r.bottom - (parseFloat(cs.paddingBottom) || 0),
          });
        }
      } else {
        const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (txt && (cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 2) {
          clipped.push({el: elLabel(el), text: txt.slice(0, 50), axis: 'x', ancestor: elLabel(el)});
        }
        if (txt && !(options.allowCardClamp && el.classList.contains('rapier-notes-card-body--clamped')) && (cs.overflowY === 'hidden' || cs.overflowY === 'clip') && el.scrollHeight > el.clientHeight + 2) {
          clipped.push({el: elLabel(el), text: txt.slice(0, 50), axis: 'y', ancestor: elLabel(el)});
        }
      }
    }

    for (const svg of scopeRoot.querySelectorAll('button svg, .top-bar svg, .find-bar svg, .rapier-notes-head svg, .rapier-notes-addsbar svg, .rapier-notes-selbar svg, .settings-panel svg')) {
      if (isHiddenOrSrOnly(svg)) continue;
      const r = svg.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      pushVisibleBox({kind: 'svg', node: svg, el: svg, label: elLabel(svg.parentElement) + '>svg', text: '[svg]', left: r.left, top: r.top, right: r.right, bottom: r.bottom});
    }
  }

  function sharedInlineFlow(a, b) {
    if (a.node === b.node) return true;
    if (a.kind === 'svg' || b.kind === 'svg') return false;
    if (a.el === b.el) return true;
    if (a.el.contains(b.el) || b.el.contains(a.el)) return true;
    const blockParent = (x, root) => {
      let cur = x;
      while (cur && cur !== root) {
        const d = getComputedStyle(cur).display;
        if (!d.startsWith('inline')) return cur;
        cur = cur.parentElement;
      }
      return cur;
    };
    if (a.scopeRoot === b.scopeRoot) {
      const ba = blockParent(a.el, a.scopeRoot);
      const bb = blockParent(b.el, b.scopeRoot);
      if (ba && ba === bb && getComputedStyle(a.el).position === 'static' && getComputedStyle(b.el).position === 'static') return true;
    }
    return false;
  }

  for (let i = 0; i < textBoxes.length; i++) {
    for (let j = i + 1; j < textBoxes.length; j++) {
      const a = textBoxes[i];
      const b = textBoxes[j];
      if (a.kind === 'svg' && b.kind === 'svg') continue;
      if (sharedInlineFlow(a, b)) continue;
      const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ix > 2 && iy > 2) {
        overlaps.push({a: a.label + '(' + a.text + ')', b: b.label + '(' + b.text + ')', ix: Math.round(ix * 10) / 10, iy: Math.round(iy * 10) / 10});
      }
    }
  }

  return {clipped, overlaps, offscreen};
})`;

test('empty page reading order starts with the page and preserves editor keyboard help on focus', {timeout: 60_000}, async () => {
  assert.ok(fs.existsSync(path.join(repoDir, 'rapier.html')), 'rapier.html must exist');
  const h = await startHarness();
  try {
    await h.cdp('Emulation.setDeviceMetricsOverride', {width: 1200, height: 900, deviceScaleFactor: 1, mobile: false});

    await h.cdp('Page.navigate', {url: `http://127.0.0.2:${h.port}/rapier.html`});
    await h.waitBoot();
    await new Promise(r => setTimeout(r, 150));
    const bootRead = await h.linearStaticTexts();
    const bootInner = await h.evalJs(`document.body.innerText`);
    assert.ok(!bootRead.texts.some(t => t.includes('Press Escape, then Tab')), 'default empty page AX reading order must not expose keyboard help text: ' + JSON.stringify(bootRead.texts));
    assert.ok(!bootInner.includes('Press Escape, then Tab'), 'default empty page innerText must not expose keyboard help text');
    assert.equal(bootRead.texts[0], 'untitled', 'first AX text on empty page is the page title');

    await h.cdp('Page.navigate', {url: `http://127.0.0.2:${h.port}/rapier.html?new=1`});
    await h.waitBoot();
    await new Promise(r => setTimeout(r, 150));
    const newRead = await h.linearStaticTexts();
    const newInner = await h.evalJs(`document.body.innerText`);
    assert.ok(!newRead.texts.some(t => t.includes('Press Escape, then Tab')), '?new=1 AX reading order must not expose keyboard help text: ' + JSON.stringify(newRead.texts));
    assert.ok(!newInner.includes('Press Escape, then Tab'), '?new=1 innerText must not expose keyboard help text');
    assert.equal(newRead.texts[0], 'untitled', 'first AX text on ?new=1 is the page title');

    await h.setFileInput('empty-check.md', '');
    await new Promise(r => setTimeout(r, 200));
    await h.evalJs(`document.activeElement?.blur?.()`);
    await new Promise(r => setTimeout(r, 100));
    const emptyRead = await h.linearStaticTexts();
    assert.ok(!emptyRead.texts.some(t => t.includes('Press Escape, then Tab')), 'empty file AX reading order must not expose keyboard help text');
    assert.equal(emptyRead.texts[0], 'empty-check', 'first AX text on opened empty file is its filename, not live announcer noise: ' + JSON.stringify(emptyRead.texts.slice(0, 5)));

    await h.evalJs(`document.getElementById('editor-blocks').focus()`);
    await new Promise(r => setTimeout(r, 80));
    const focusedEditorAx = await h.cdp('Accessibility.getFullAXTree');
    const editorNode = focusedEditorAx.nodes.find(n => n.name?.value === 'document editor');
    assert.equal(editorNode?.description?.value, HELP_TEXT, 'focused #editor-blocks announces keyboard help description');

    await h.evalJs(`(() => {
      document.getElementById('btn-overflow')?.click();
      document.getElementById('view-btn-source')?.click();
    })()`);
    for (let i = 0; i < 50; i++) {
      const ready = await h.evalJs(`!document.getElementById('source-mode')?.hidden && !!document.getElementById('source-textarea')`);
      if (ready) break;
      await new Promise(r => setTimeout(r, 60));
    }
    await h.evalJs(`(() => {
      document.querySelector('[data-action="settings-close"]')?.click();
      document.getElementById('source-textarea')?.focus();
    })()`);
    await new Promise(r => setTimeout(r, 120));
    const sourceObj = await h.cdp('Runtime.evaluate', {expression: "document.getElementById('source-textarea')"});
    const focusedSourceAx = await h.cdp('Accessibility.getPartialAXTree', {objectId: sourceObj.result.objectId, fetchRelatives: false});
    const sourceNode = focusedSourceAx.nodes.find(n => !n.ignored && n.role?.value === 'textbox');
    assert.equal(sourceNode?.description?.value, HELP_TEXT, 'focused #source-textarea announces keyboard help description');
  } finally {
    await h.close();
  }
});

test('editor, Notes, and settings panel have no clipped or overlapping text at 200% font size, 200% zoom, and dir=rtl at 360 and 1200 px', {timeout: 120_000}, async () => {
  assert.ok(fs.existsSync(path.join(repoDir, 'rapier.html')), 'rapier.html must exist');
  const h = await startHarness();
  const failures = [];
  try {
    const widths = [360, 1200];
    const modes = [
      {name: 'font200', fontSize: '200%', zoom: '', reflow: false, rtl: false},
      {name: 'zoom200-css', fontSize: '', zoom: '2', reflow: false, rtl: false},
      {name: 'zoom200-reflow', fontSize: '', zoom: '', reflow: true, rtl: false},
      {name: 'rtl', fontSize: '', zoom: '', reflow: false, rtl: true},
      {name: 'font200-zoom200-rtl', fontSize: '200%', zoom: '2', reflow: false, rtl: true},
    ];

    async function setMode(width, m) {
      const vw = m.reflow ? Math.round(width / 2) : width;
      const dpr = m.reflow ? 2 : 1;
      await h.cdp('Emulation.setDeviceMetricsOverride', {width: vw, height: 900, deviceScaleFactor: dpr, mobile: width <= 480});
      await h.evalJs(`(() => {
        const html = document.documentElement;
        html.style.fontSize = ${JSON.stringify(m.fontSize)};
        html.style.zoom = ${JSON.stringify(m.zoom)};
        if (${m.rtl}) html.setAttribute('dir', 'rtl');
        else html.removeAttribute('dir');
        window.scrollTo(0, 0);
        window.dispatchEvent(new Event('resize'));
      })()`);
      await new Promise(r => setTimeout(r, 80));
    }

    function record(surface, width, modeName, res) {
      if (res.clipped?.length || res.overlaps?.length || res.offscreen?.length) {
        failures.push(`${surface} @ ${width}px [${modeName}]: clipped=${res.clipped.length} overlaps=${res.overlaps.length} offscreen=${res.offscreen.length} sample=${JSON.stringify({clipped: res.clipped.slice(0, 3), overlaps: res.overlaps.slice(0, 3), offscreen: res.offscreen.slice(0, 2)})}`);
      }
    }

    await h.cdp('Page.navigate', {url: `http://127.0.0.2:${h.port}/rapier.html`});
    await h.waitBoot();
    const md = [
      '# Project Accessibility Audit',
      '',
      'A paragraph with **bold emphasis**, *italic words*, `inline_code_identifier`, and [a link to rapier](https://rapier.website).',
      '',
      '## Action Items',
      '',
      '- First bullet point checking right-to-left and large text wrapping',
      '- [x] Completed checklist task',
      '- [ ] Open checklist task',
      '',
      '| Feature | 360 px | 1200 px |',
      '| --- | --- | --- |',
      '| Reading order | Clean | Clean |',
      '| Large text 200% | No clip | No overlap |',
      '',
      '```js',
      'const scale = 2.0;',
      '```',
    ].join('\n');
    await h.setFileInput('sample-audit.md', md);
    await new Promise(r => setTimeout(r, 250));

    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const res = await h.evalJs(`${AUDIT_SCRIPT}(['header.top-bar', '#document-main'])`);
        record('editor', width, m.name, res);
      }
    }

    await setMode(1200, {fontSize: '', zoom: '', reflow: false, rtl: false});
    await h.evalJs(`(() => {
      document.getElementById('btn-overflow')?.click();
      for (const btn of document.querySelectorAll('#settings-panel .settings-disclosure-word[aria-expanded="false"]')) btn.click();
      for (const box of document.querySelectorAll('#settings-panel .settings-disclosure[data-open="false"]')) {
        if (!box.closest('[hidden]')) box.setAttribute('data-open', 'true');
      }
    })()`);
    await new Promise(r => setTimeout(r, 200));

    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const res = await h.evalJs(`${AUDIT_SCRIPT}(['#settings-overlay'])`);
        record('settings-panel', width, m.name, res);
      }
    }

    await setMode(1200, {fontSize: '', zoom: '', reflow: false, rtl: false});
    await h.evalJs(`document.querySelector('[data-action="settings-close"]')?.click()`);
    await new Promise(r => setTimeout(r, 150));

    await h.evalJs(`(async () => {
      if (typeof RapierParts !== 'undefined') await RapierParts.need('notes');
      const docs = [
        {title: 'Field Audit Alpha', text: '# Field Audit Alpha\\n\\nChecking 200 percent large text, 200 percent zoom, and right-to-left card layout.\\n'},
        {title: 'Checklist Beta', text: '# Checklist Beta\\n\\n- [x] First verified item\\n- [ ] Second open task with longer words\\n'},
        {title: 'Pinned Gamma', text: '# Pinned Gamma\\n\\nA third note card to exercise multi-column masonry grid placement.\\n'},
      ];
      for (const doc of docs) {
        await rapierNotesHost.write({
          ...doc,
          target: {kind: 'create'},
          by: 'test',
          author: {kind: 'agent', id: 'test'},
          principal: 'test',
          transport: 'platform',
          requestId: crypto.randomUUID(),
        });
      }
      await rapierNotesWidgetOpen('', null);
    })()`);
    await new Promise(r => setTimeout(r, 250));

    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const resCards = await h.evalJs(`${AUDIT_SCRIPT}(['.rapier-notes-head', '.rapier-notes-scroll'], {allowCardClamp: true})`);
        record('notes-grid', width, m.name, resCards);
      }
    }

    await setMode(1200, {fontSize: '', zoom: '', reflow: false, rtl: false});
    await h.evalJs(`document.querySelector('[data-notes-act="search"]')?.click()`);
    await new Promise(r => setTimeout(r, 150));
    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const resSearch = await h.evalJs(`${AUDIT_SCRIPT}(['.rapier-notes-head', '#rapier-notes-find', '#rapier-notes-filters'])`);
        record('notes-search', width, m.name, resSearch);
      }
    }

    await setMode(1200, {fontSize: '', zoom: '', reflow: false, rtl: false});
    await h.evalJs(`document.querySelector('[data-notes-act="adds"]')?.click()`);
    await new Promise(r => setTimeout(r, 150));
    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const resAdds = await h.evalJs(`${AUDIT_SCRIPT}(['.rapier-notes-head', '#rapier-notes-addsbar'])`);
        record('notes-addsbar', width, m.name, resAdds);
      }
    }
    await h.evalJs(`document.querySelector('[data-notes-act="adds"]')?.click()`);

    await setMode(1200, {fontSize: '', zoom: '', reflow: false, rtl: false});
    await h.evalJs(`(() => {
      document.querySelector('[data-notes-act="menu"]')?.click();
      const ov = document.getElementById('rapier-notes-settings-overlay');
      if (ov) {
        for (const b of ov.querySelectorAll('.settings-disclosure-word[aria-expanded="false"]')) b.click();
        for (const box of ov.querySelectorAll('.settings-disclosure[data-open="false"]')) {
          if (!box.closest('[hidden]')) box.setAttribute('data-open', 'true');
        }
      }
    })()`);
    await new Promise(r => setTimeout(r, 200));

    for (const width of widths) {
      for (const m of modes) {
        await setMode(width, m);
        const resNotesSettings = await h.evalJs(`${AUDIT_SCRIPT}(['#rapier-notes-settings-overlay'])`);
        record('notes-settings', width, m.name, resNotesSettings);
      }
    }

    assert.equal(failures.length, 0, 'Layout clipping or overlap failures:\n' + failures.join('\n'));
  } finally {
    await h.close();
  }
});
