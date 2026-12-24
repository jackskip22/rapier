(function () {
  if (globalThis.RapierFlowchartEdit && globalThis.RapierFlowchart && !globalThis.RapierFlowchart.editFlowchartLabel) {
    globalThis.RapierFlowchart = Object.freeze({...globalThis.RapierFlowchart, ...globalThis.RapierFlowchartEdit});
  }
  let active = null;
  let opening = 0;

  function fence(raw) {
    const found = /^(?:\uFEFF)?[ \t]*(?:`{3,}|~{3,})[ \t]*mermaid[^\r\n]*(?:\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r)[ \t]*(?:`{3,}|~{3,})[ \t\r\n]*$/id.exec(raw);
    return found && found.indices[1][0] >= 0 ? {body: found[1], bodyStart: found.indices[1][0]} : null;
  }

  function flush(announce = true) {
    const held = active;
    if (!held) return true;
    if (held.composing) return false;
    clearTimeout(held.timer);
    const block = rapier.document.blocks.find(row => row.id === held.blockId);
    if (rapier.identity.authority !== held.authority || !block || block.raw !== held.raw ||
        _rapierUserMutationBlocked(false)) return false;
    if (held.input.value === held.value) return true;
    const changed = globalThis.RapierFlowchart.editFlowchartLabel(held.base ?? held.body, held.target, held.input.value);
    if (!changed.ok) {
      held.refused = changed.reason;
      held.input.setCustomValidity(changed.reason);
      if (announce) { showToast(changed.reason, 'info'); held.input.focus({preventScroll: true}); }
      return false;
    }
    held.input.setCustomValidity('');
    const next = held.raw.slice(0, held.bodyStart) + changed.source + held.raw.slice(held.bodyStart + held.body.length);
    if (!_rapierCommitBlockEdit(block.id, held.raw, next, {operation: held.operation})) return false;
    block.raw = next;
    block.rendered = renderBlock(next);
    held.raw = next;
    held.body = changed.source;
    held.value = held.input.value;
    const created = held.pending;
    held.pending = false; held.base = null; held.restore = null; held.operation = 'document.edit-diagram-label';
    if (held.target.kind === 'edge') {
      const labels = {}, parsed = globalThis.RapierFlowchart.parseFlowchart(changed.source, labels);
      if (parsed.ok) held.target = {kind: 'edge', id: [...labels.edges].find(([, span]) => span?.start === changed.splice.pos)?.[0] ?? held.target.id};
    }
    rapierDirty(block.id);
    _notifyHistoryState();
    _scheduleStatsUpdate();
    if (created) held.created?.(changed.source);
    return true;
  }

  function close(leaving = false) {
    ++opening;
    const held = active;
    if (!held) return true;
    held.refused = '';
    if (!flush(!leaving)) {
      if (!leaving || !held.refused) return false;
      showToast(held.refused, 'info');
      held.input.value = held.value;
    }
    active = null;
    clearTimeout(held.timer);
    held.listeners.abort();
    held.input.remove();
    for (const text of held.texts) text.style.removeProperty('visibility');
    const block = rapier.document.blocks.find(row => row.id === held.blockId);
    if (held.diagram.isConnected && block && block.raw === held.raw && held.raw !== held.openRaw) {
      const viewport = _rapierCaptureEditorViewport(held.diagram, true, true);
      const scroll = {left: held.diagram.scrollLeft, top: held.diagram.scrollTop};
      _writeBlockDOM(held.wrapper, block, {exitEditing: true});
      const next = held.wrapper.querySelector('.diagram-block');
      if (next) next._rapierDiagramScroll = scroll;
      _rapierFillDiagram(next);
      _rapierRestoreEditorViewport(viewport);
    } else if (held.restore && held.diagram.isConnected) held.restore();
    return true;
  }

  function bind(diagram, source, recipe, labels) {
    if (active && !active.input.isConnected && active.input.value === active.value) {
      clearTimeout(active.timer); active.listeners.abort(); active = null;
    }
    diagram._rapierFlowchart = {source, recipe, labels};
    for (const group of diagram.querySelectorAll('[data-shape-id]')) if (labels[group.dataset.shapeId]) {
      group.setAttribute('tabindex', '0');
      group.setAttribute('role', 'button');
      group.setAttribute('aria-label', 'Edit ' + (recipe.shapes.find(shape => shape.id === group.dataset.shapeId)?.label || 'label'));
      group.addEventListener('pointerdown', event => { if (active) event.preventDefault(); });
      group.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault(); event.stopPropagation(); open(diagram, group);
      });
    }
  }

  async function open(diagram, pressed, pending = null) {
    let group = pressed.closest('[data-shape-id]'), data = diagram._rapierFlowchart;
    let target = group && data?.labels[group.dataset.shapeId];
    if (!target || _rapierUserMutationBlocked()) return false;
    const wrapper = diagram.closest('.block-wrapper'), authority = rapier.identity.authority;
    const replacing = active?.diagram === diagram && (active.raw !== active.openRaw || active.input.value !== active.value);
    let edge = target.kind === 'edge' ? globalThis.RapierFlowchart.parseFlowchart(data.source).graph.edges[target.id] : null;
    if (edge && active?.shapeId === group.dataset.shapeId && active.diagram === diagram) edge = {...edge, label: active.input.value};
    if (!close()) return false;
    const request = ++opening;
    _leaveAllEditingBlocks();
    if (replacing) {
      diagram = wrapper.querySelector('.diagram-block');
      await _rapierFillDiagram(diagram);
      if (request !== opening || rapier.identity.authority !== authority) return false;
      data = diagram?._rapierFlowchart;
      if (!data) return false;
      if (edge) target = {kind: 'edge', id: globalThis.RapierFlowchart.parseFlowchart(data.source).graph.edges.findIndex(row => JSON.stringify(row) === JSON.stringify(edge))};
      group = [...diagram.querySelectorAll('[data-shape-id]')].find(node => {
        const label = data.labels[node.dataset.shapeId];
        return label?.kind === target.kind && label.id === target.id;
      });
      if (!group) return false;
    }
    const block = _rapierBoundBlock(wrapper);
    if (!block || !diagram.isConnected) return false;
    const found = fence(block.raw);
    if (!found) return false;
    const body = found.body, shape = data.recipe.shapes.find(row => row.id === group.dataset.shapeId);
    if ((pending ? pending.base.replace(/\r\n?/g, '\n') : body.replace(/\r\n?/g, '\n')) !== data.source) return false;
    const texts = [...group.querySelectorAll('text')];
    if (!shape || !texts.length) return false;
    const bodyStart = found.bodyStart;
    const layout = globalThis.RapierDrawCore._rapierDrawTextLayout(shape, data.recipe);
    const svg = diagram.querySelector('svg'), matrix = svg?.getScreenCTM();
    if (!matrix) return false;
    const at = new DOMPoint(layout.box.minX, layout.box.minY).matrixTransform(matrix);
    const scaleX = Math.hypot(matrix.a, matrix.b), scaleY = Math.hypot(matrix.c, matrix.d);
    const bounds = diagram.getBoundingClientRect(), style = getComputedStyle(texts[0]);
    const input = document.createElement('textarea');
    input.className = 'rapier-diagram-label';
    input.value = pending ? '' : shape.label;
    input.setAttribute('aria-label', 'Diagram label');
    input.setAttribute('enterkeyhint', 'done');
    Object.assign(input.style, {
      left: (at.x - bounds.left + diagram.scrollLeft) + 'px', top: (at.y - bounds.top + diagram.scrollTop) + 'px',
      minWidth: Math.max(32, layout.width * scaleX + 2) + 'px', minHeight: Math.max(layout.height * scaleY + 2, 24) + 'px',
      fontFamily: layout.fontFamily, fontSize: layout.fontSize * scaleY + 'px', lineHeight: layout.lineHeight * scaleY + 'px',
      fontWeight: style.fontWeight, fontStyle: style.fontStyle, color: style.fill,
      letterSpacing: style.letterSpacing, textAlign: {start: 'left', middle: 'center', end: 'right'}[layout.align] || 'left'
    });
    const listeners = new AbortController();
    active = {diagram, wrapper, shapeId: group.dataset.shapeId, blockId: block.id, authority: rapier.identity.authority, raw: block.raw, openRaw: block.raw,
      body, openBody: body, bodyStart, target, value: pending ? '' : shape.label, openValue: pending ? '' : shape.label, input, texts, listeners, timer: 0, composing: false,
      pending: !!pending, base: pending ? pending.base : null, restore: pending?.restore, created: pending?.created,
      operation: pending?.operation || 'document.edit-diagram-label'};
    const held = active;
    for (const text of texts) text.style.visibility = 'hidden';
    diagram.append(input);
    input.addEventListener('compositionstart', () => { held.composing = true; }, {signal: listeners.signal});
    input.addEventListener('compositionend', () => { held.composing = false; schedule(); }, {signal: listeners.signal});
    function schedule() {
      clearTimeout(held.timer);
      if (held.pending) return;
      held.timer = setTimeout(() => { if (active === held) flush(false); }, 600);
    }
    input.addEventListener('input', schedule, {signal: listeners.signal});
    input.addEventListener('keydown', event => {
      if (event.isComposing || held.composing || event.keyCode === 229) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') close();
      if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && held.target.kind === 'node' && globalThis.RapierFlowchartTouch) {
        event.preventDefault();
        const from = held.target.id, view = held.wrapper;
        if (close()) globalThis.RapierFlowchartTouch.add(view, from);
        return;
      }
      if (event.key === 'Escape') {
        clearTimeout(held.timer);
        const curBlock = rapier.document.blocks.find(row => row.id === held.blockId);
        if (held.raw !== held.openRaw && rapier.identity.authority === held.authority && curBlock && curBlock.raw === held.raw &&
            !_rapierUserMutationBlocked(false) && _rapierCommitBlockEdit(curBlock.id, held.raw, held.openRaw, {operation: held.operation})) {
          curBlock.raw = held.openRaw;
          curBlock.rendered = renderBlock(held.openRaw);
          held.raw = held.openRaw;
          held.body = held.openBody;
          held.value = held.openValue;
          rapierDirty(curBlock.id);
          _notifyHistoryState();
          _scheduleStatsUpdate();
        }
        input.value = held.value;
      }
      if (event.key === 'Enter' && !event.shiftKey || event.key === 'Escape') { event.preventDefault(); close(event.key === 'Escape'); }
    }, {signal: listeners.signal});
    input.addEventListener('blur', () => { if (active === held) close(true); }, {signal: listeners.signal});
    input.addEventListener('click', event => event.stopPropagation(), {signal: listeners.signal});
    input.focus({preventScroll: true});
    input.select();
    return true;
  }

  globalThis.RapierFlowchartEditor = Object.freeze({bind, open, flush, close, fence, editing: () => !!active});
  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    for (const d of document.querySelectorAll('.diagram-block')) {
      const f = d._rapierFlowchart;
      if (f) bind(d, f.source, f.recipe, f.labels);
    }
  }
})();
