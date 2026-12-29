// SPDX-License-Identifier: MIT
export const PART_CHARS = 8192;

function frameClock() {
  return globalThis.__rapierFrameClock ||= {began: 0, pending: null};
}

export function needFrameYield(budget = 12) {
  const clock = frameClock(), now = performance.now();
  if (!clock.began) { clock.began = now; return false; }
  return now - clock.began >= Math.max(budget, 12);
}

export function yieldToFrame() {
  const clock = frameClock();
  if (clock.pending) return clock.pending;
  const inFrame = typeof globalThis.requestAnimationFrame === 'function' && !globalThis.document?.hidden;
  clock.pending = new Promise(resolve => {
    let done = false, timer = 0, handle = 0;
    const settle = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (handle && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(handle);
      clock.pending = null;
      clock.began = performance.now();
      resolve();
    };
    if (inFrame) {
      handle = globalThis.requestAnimationFrame(settle);
      timer = setTimeout(settle, 250);
    } else setTimeout(settle, 0);
  });
  return clock.pending;
}

export async function deflate(bytes) {
  const stream = new CompressionStream('deflate'), writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {}); writer.close().catch(() => {});
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

export function finish(iterator) {
  let next;
  do { next = iterator.next(); } while (!next.done);
  return next.value;
}

export function check(work) {
	work?.check?.();
  if (work?.signal?.aborted) throw Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'});
}

export async function pause(work, fraction, label) {
  check(work);
  if (fraction !== undefined || label !== undefined) work?.onProgress?.(fraction, label);
  if (work?.yield) {
    await work.yield(fraction, label);
    if (typeof globalThis.requestAnimationFrame === 'function' && !globalThis.document?.hidden && needFrameYield(12)) await yieldToFrame();
  } else await yieldToFrame();
  check(work);
}

export function htmlBoundary() {
  const stack = [], voids = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  const rawTags = new Set('script style textarea title xmp iframe noembed noframes'.split(' '));
  let pending = '', raw = '', uncertain = false;
  return fragment => {
    if (uncertain) return false;
    pending += fragment;
    let at = 0;
    while (at < pending.length) {
      if (raw) {
        const close = new RegExp('</' + raw + '(?=[\\t\\n\\f\\r />])', 'i').exec(pending.slice(at));
        if (!close) { pending = pending.slice(Math.max(at, pending.length - raw.length - 3)); return false; }
        at += close.index; raw = '';
      }
      const open = pending.indexOf('<', at);
      if (open < 0) { pending = ''; return stack.length === 0; }
      if (pending.startsWith('<!--', open)) {
        const close = pending.indexOf('-->', open + 4);
        if (close < 0) { pending = pending.slice(open); return false; }
        at = close + 3; continue;
      }
      if (open + 1 === pending.length) { pending = '<'; return false; }
      const match = /^<\/?([A-Za-z][A-Za-z0-9:.-]*)/.exec(pending.slice(open));
      if (!match) { uncertain = true; return false; }
      const name = match[1].toLowerCase();
      if (['html', 'head', 'body', 'noscript', 'plaintext', 'template'].includes(name)) { uncertain = true; return false; }
      let end = open + match[0].length, quote = '';
      for (; end < pending.length; end++) {
        const character = pending[end];
        if (quote) { if (character === quote) quote = ''; }
        else if (character === '"' || character === "'") quote = character;
        else if (character === '>') break;
      }
      if (end === pending.length) { pending = pending.slice(open); return false; }
      const closing = pending[open + 1] === '/';
      if (closing) {
        if (stack.at(-1) !== name) { uncertain = true; return false; }
        stack.pop();
      } else {
        const foreign = name === 'svg' || name === 'math' || stack.includes('svg') || stack.includes('math');
        if (!(foreign && pending[end - 1] === '/') && !(voids.has(name) && !foreign)) stack.push(name);
        if (rawTags.has(name)) raw = name;
      }
      at = end + 1;
    }
    pending = '';
    return stack.length === 0 && !raw;
  };
}

export const FORCE_FRAME_YIELD = Symbol('frame');

export async function finishAsync(iterator, work) {
  let next;
  try {
    do {
      check(work);
      next = iterator.next();
      if (!next.done) {
        if (next.value === FORCE_FRAME_YIELD) {
          await yieldToFrame();
          check(work);
        } else if (needFrameYield(12)) {
          await pause(work);
        }
      }
    } while (!next.done);
    check(work);
    return next.value;
  } finally { if (!next?.done) iterator.return?.(); }
}

export function* cloneTree(root) {
  const copy = root.cloneNode(false), stack = [{target: copy, child: root.firstChild}];
  while (stack.length) {
    const top = stack.at(-1), source = top.child;
    if (!source) { stack.pop(); continue; }
    top.child = source.nextSibling;
    const node = source.cloneNode(false);
    top.target.appendChild(node);
    const children = source.content || source;
    if (children.firstChild) stack.push({target: node.content || node, child: children.firstChild});
    yield;
  }
  return copy;
}

export function* htmlParts(root, limit = 16384, consume = false) {
  limit = Math.max(2, limit);
  const text = root.ownerDocument.createElement('div');
  const small = node => {
    let count = 0, chars = 0, at = node;
    while (at) {
      if (++count > 32) return false;
      if (at.nodeType === 1) for (const attribute of at.attributes) chars += attribute.value.length + attribute.name.length;
      else chars += at.nodeValue?.length || 0;
      if (chars > limit) return false;
      if (at.firstChild) at = at.firstChild;
      else {
        while (at !== node && !at.nextSibling) at = at.parentNode;
        at = at === node ? null : at.nextSibling;
      }
    }
    return true;
  };
  const nativeHtml = node => {
    if (node.nodeType === 1) return node.outerHTML;
    text.replaceChildren(node.cloneNode(false)); return text.innerHTML;
  };
  const nodeHtml = function* (node) {
    if (small(node)) return nativeHtml(node);
    const pieces = [], stack = [];
    let at = node;
    while (at) {
      yield null;
      if (at.nodeType === 1) {
        if (small(at)) pieces.push(at.outerHTML);
        else {
          const empty = at.cloneNode(false);
          if (at.firstChild) empty.appendChild(root.ownerDocument.createTextNode(''));
          const shell = empty.outerHTML, close = /<\/[^<>]+>$/.exec(shell)?.[0] || '';
          if (close && at.firstChild) {
            pieces.push(shell.slice(0, -close.length));
            stack.push({node: at, close}); at = at.firstChild; continue;
          }
          pieces.push(shell);
        }
      } else if (at.nodeType === 3 && at.nodeValue.length > limit) {
        const parent = at !== node && at.parentNode?.nodeType === 1 ? at.parentNode.cloneNode(false) : text;
        const value = at.nodeValue;
        for (let start = 0; start < value.length;) {
          let end = Math.min(start + limit, value.length);
          if (end < value.length && value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
          parent.replaceChildren(root.ownerDocument.createTextNode(value.slice(start, end)));
          pieces.push(parent.innerHTML); start = end; yield null;
        }
        parent.replaceChildren();
      } else if (at.nodeType === 3 && at.parentNode?.nodeType === 1) {
        const parent = at.parentNode.cloneNode(false);
        parent.appendChild(at.cloneNode(false)); pieces.push(parent.innerHTML);
      } else pieces.push(nativeHtml(at));
      while (at !== node && !at.nextSibling) { const frame = stack.pop(); pieces.push(frame.close); at = frame.node; }
      at = at === node ? null : at.nextSibling;
    }
    return pieces.join('');
  };
  let part = '';
  for (let node = root.firstChild; node;) {
    yield null;
    const next = node.nextSibling;
    const html = yield* nodeHtml(node);
    if (part && part.length + html.length > limit) { yield part; part = ''; }
    part += html;
    if (consume) { if (root.removeChild) root.removeChild(node); else node.remove?.(); }
    node = next;
  }
  if (part) yield part;
}

export function admitHtml(root, html, sanitize, fragment = null, context = 'export') {
  if (fragment) root.appendChild(fragment(html, context));
  else {
    const part = root.ownerDocument.createElement('div');
    part.innerHTML = sanitize(html, context);
    while (part.firstChild) root.appendChild(part.firstChild);
  }
}

export function* cleanTree(root, sanitize, context = 'export', fragment = null, consume = false) {
  const DECOMPOSABLE_HTML = new Set(['div', 'figure', 'section', 'article', 'main', 'blockquote']);
  const SVG_NS = 'http:' + String.fromCharCode(47, 47) + 'www.w3.org/2000/svg';
  const isSmallSubtree = (node, limit, maxNodes = 32) => {
    let count = 0, chars = 0, at = node;
    while (at) {
      if (++count > maxNodes) return false;
      if (at.nodeType === 1) for (const attribute of at.attributes) chars += attribute.value.length + attribute.name.length;
      else chars += at.nodeValue?.length || 0;
      if (chars > limit) return false;
      if (at.firstChild) at = at.firstChild;
      else {
        while (at !== node && !at.nextSibling) at = at.parentNode;
        at = at === node ? null : at.nextSibling;
      }
    }
    return true;
  };
  const canDecomposeNode = node => {
    if (node?.nodeType !== 1 || !node.firstChild) return false;
    const tag = node.localName?.toLowerCase();
    if (node.namespaceURI === SVG_NS) {
      if (tag !== 'svg' && tag !== 'g') return false;
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 1 && c.localName?.toLowerCase() === 'style') return false;
      }
      return true;
    }
    return DECOMPOSABLE_HTML.has(tag);
  };
  const doc = root.ownerDocument;
  let decompose = false;
  for (let node = root.firstChild; node && !decompose; node = node.nextSibling) {
    decompose = canDecomposeNode(node) && !isSmallSubtree(node, 4096, 64);
  }
  if (!decompose) {
    const flat = doc.createElement('div');
    for (const html of htmlParts(root, PART_CHARS, consume)) {
      if (html !== null) admitHtml(flat, html, sanitize, fragment, context);
      yield;
    }
    return flat;
  }
  const clean = doc.createElement('div');
  const scratch = doc.createElement('div');
  const svgOpen = diagramSvg => '<svg xmlns="' + SVG_NS + '"' + (diagramSvg ? ' class="rapier-diagram"' : '') + '>';
  const admitChunk = (target, chunkHtml, inSvg, diagramSvg) => {
    if (!chunkHtml) return;
    if (!inSvg) {
      admitHtml(target, chunkHtml, sanitize, fragment, context);
      return;
    }
    scratch.replaceChildren();
    admitHtml(scratch, svgOpen(diagramSvg) + chunkHtml + '</svg>', sanitize, fragment, context);
    const svgWrap = scratch.firstElementChild;
    if (svgWrap) while (svgWrap.firstChild) target.appendChild(svgWrap.firstChild);
    scratch.replaceChildren();
  };
  function* cleanChildren(sourceParent, targetParent, topConsume, diagramSvg = false) {
    const inSvg = sourceParent.namespaceURI === SVG_NS;
    let batch = '';
    const flushBatch = function* () {
      if (!batch) return;
      if (batch.length > 4096 && globalThis.performance) {
        const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null}, now = globalThis.performance.now();
        if (!clock.began) clock.began = now;
        else if (now - clock.began >= 12) yield FORCE_FRAME_YIELD;
      }
      admitChunk(targetParent, batch, inSvg, diagramSvg);
      batch = '';
      yield;
    };
    for (let node = sourceParent.firstChild; node;) {
      yield;
      const next = node.nextSibling;
      if (node.nodeType === 1 && isSmallSubtree(node, 4096, 32)) {
        const html = node.outerHTML;
        if (topConsume) sourceParent.removeChild(node);
        if (batch && batch.length + html.length > PART_CHARS) yield* flushBatch();
        batch += html;
        node = next;
        continue;
      }
      if ((inSvg || node.namespaceURI !== SVG_NS) && !isSmallSubtree(node, 4096, 64) && canDecomposeNode(node)) {
        yield* flushBatch();
        const shellClone = node.cloneNode(false);
        const childInSvg = node.namespaceURI === SVG_NS;
        if (childInSvg) shellClone.appendChild(doc.createTextNode(''));
        const shellHtml = shellClone.outerHTML;
        scratch.replaceChildren();
        if (inSvg) {
          admitHtml(scratch, svgOpen(diagramSvg) + shellHtml + '</svg>', sanitize, fragment, context);
        } else {
          admitHtml(scratch, shellHtml, sanitize, fragment, context);
        }
        const admittedShell = inSvg ? scratch.firstElementChild?.firstElementChild : scratch.firstElementChild;
        if (admittedShell && admittedShell.localName === node.localName) {
          while (admittedShell.firstChild) admittedShell.removeChild(admittedShell.firstChild);
          targetParent.appendChild(admittedShell);
          scratch.replaceChildren();
          const nextDiagramSvg = childInSvg && admittedShell.localName === 'svg'
            ? !!admittedShell.classList?.contains('rapier-diagram')
            : diagramSvg;
          yield;
          yield* cleanChildren(node, admittedShell, false, nextDiagramSvg);
          if (topConsume) sourceParent.removeChild(node);
          node = next;
          continue;
        }
        scratch.replaceChildren();
      }
      const holder = doc.createElement('div');
      holder.appendChild(topConsume ? node : node.cloneNode(true));
      for (const html of htmlParts(holder, PART_CHARS, true)) {
        if (html === null) { yield; continue; }
        if (batch && batch.length + html.length > PART_CHARS) yield* flushBatch();
        batch += html;
      }
      node = next;
    }
    yield* flushBatch();
  }
  yield* cleanChildren(root, clean, consume, false);
  return clean;
}

export function* serializeTree(root, sanitize = null, trim = false) {
  const parts = [];
  for (const html of htmlParts(root, PART_CHARS)) {
    if (html !== null && sanitize && html.length > 4096 && globalThis.performance) {
      const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null}, now = globalThis.performance.now();
      if (!clock.began) clock.began = now;
      else if (now - clock.began >= 12) yield FORCE_FRAME_YIELD;
    }
    if (html !== null) parts.push(sanitize ? sanitize(html, 'export') : html);
    yield;
  }
  const result = parts.join('');
  return trim ? result.trim() : result;
}

export function* encodeUtf8Steps(source, size = 32768) {
  const encoder = new TextEncoder(), parts = [];
  let length = 0;
  for (let at = 0; at < source.length;) {
    let end = Math.min(source.length, at + size);
    if (end < source.length && source.charCodeAt(end - 1) >= 0xd800 && source.charCodeAt(end - 1) <= 0xdbff) end--;
    const part = encoder.encode(source.slice(at, end));
    parts.push(part); length += part.length; at = end; yield;
  }
  if (parts.length === 1) return parts[0];
  const bytes = new Uint8Array(length); let at = 0;
  for (const part of parts) {
    for (let offset = 0; offset < part.length; offset += 65536) {
      const slice = part.subarray(offset, offset + 65536);
      bytes.set(slice, at); at += slice.length; yield;
    }
  }
  return bytes;
}
