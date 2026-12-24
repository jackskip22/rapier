async function _rapierCommitSourceProjection(splices, operation, selection = null, navigationCurrent = null,
    viewport = _rapierCaptureEditorViewport(), commit = null, current = null) {
  let cancelled = false;
  const admitted = () => {
    try { if (!current || current() === true) return true; } catch (_) {}
    cancelled = true; return false;
  };
  if (!admitted() || _rapierUserMutationBlocked()) return false;
  if (!splices.length) return true;
  const measured = _rapierSourceText();
  if (!_rapierSettlePendingDocumentChange()) return false;
  if (_rapierSourceText() !== measured) { showToast('Document changed. Try again.', 'error'); return false; }
  const textarea = document.getElementById('source-textarea');
  const mode = rapier.view.mode;
  const selectionContext = mode !== 'source' && _rapierSelectionContext(window.getSelection());
  const writing = mode !== 'source' && !!_activeBlockEditContext() && document.activeElement === _editorHostEl();
  const bookmark = selectionContext ? _rapierSelectionBookmark({...selectionContext, selection: window.getSelection()}) : null;
  const before = _rapierSourceText(), stamp = Object.freeze(_rapierMutationStamp());
  const selectionBefore = mode === 'source' && textarea ? {
    start: _rapierAbsPos(textarea.selectionStart), end: _rapierAbsPos(textarea.selectionEnd),
  } : null;
  const deriving = rapier.document.docKind === 'markdown' && commit?.derive !== false &&
    !commit?.sourceTransactionId && commit?.navigation !== false;
  let candidate, retired = [], comments = [], ink = [];
  try {
    const preview = rapier.document.source.preview();
    for (const row of splices) preview.splice(row.pos, row.removed, row.inserted);
    candidate = preview.read();
    retired = rapier.document.docKind === 'markdown'
      ? globalThis.RapierKernel.imageDeletionSplices(before, candidate, splices) : [];
    for (const row of retired) preview.splice(row.pos, row.removed, row.inserted);
    if (retired.length) {
      splices = splices.concat(retired); candidate = preview.read();
      selection = _rapierAfterImageRetirement(selection, retired);
    }
    if (deriving && before.includes('md-comments:') && globalThis.RapierComments) {
      comments = globalThis.RapierComments.commentSplices(
        globalThis.RapierComments.commentSourcePrepared?.(rapier.document.source) ? rapier.document.source : before,
        splices);
      for (const row of comments) preview.splice(row.pos, row.removed, row.inserted);
      if (comments.length) {
        splices = splices.concat(comments); candidate = preview.read();
        selection = _rapierAfterImageRetirement(selection, comments);
      }
    }
    if (deriving && before.includes('<!--') && typeof _rapierSpliceNearComment === 'function' &&
        _rapierSpliceNearComment(splices) && globalThis.RapierMarkdownSpec?.mayRetireInk?.(rapier.document.source, splices) &&
        globalThis.RapierMarkdownSpec.hasInkMarker(before)) {
      ink = globalThis.RapierKernel.inkDeletionSplices(before, candidate, splices,
        _rapierNormalizeTransactionContext(commit?.context || _rapierTransactionRuntime.context).actor.kind,
        {get before() { return _rapierInkSourceMarkers(before); }, get after() { return _rapierInkSourceMarkers(candidate); }});
      for (const row of ink) preview.splice(row.pos, row.removed, row.inserted);
      if (ink.length) {
        splices = splices.concat(ink); candidate = preview.read();
        selection = _rapierAfterImageRetirement(selection, ink);
      }
    }
  } catch (error) {
    showToast(error?.code === 'target_changed' ? 'Document changed. Try again.' :
      String(error?.message || 'That change cannot be applied'), 'error');
    return false;
  }
  if (rapier.document.docKind === 'markdown' && md && globalThis.RapierMarkdownLayout &&
      splices.some(row => before.slice(Math.max(0, row.pos - 500), Math.min(before.length, row.pos + row.removed.length + 500)).includes('md-layout'))) {
    const badMarkers = text => {
      try { return globalThis.RapierMarkdownLayout.layoutTargets(text, md, _rapierMarkdownEnvironment())
        .filter(target => target.reason).length; }
      catch (_) { return 0; }
    };
    let checkBefore = before, checkAfter = candidate;
    if (typeof _rapierSplitOpeningFrontmatter === 'function' && globalThis.RapierMarkdownLayout.layoutWindow) {
      const openBefore = _rapierSplitOpeningFrontmatter(before), openAfter = _rapierSplitOpeningFrontmatter(candidate);
      const firstPos = Math.min(...splices.map(row => row.pos));
      const lastBefore = Math.max(...splices.map(row => row.pos + row.removed.length));
      const delta = splices.reduce((sum, row) => sum + row.inserted.length - row.removed.length, 0);
      if (openBefore.bodyOffset === openAfter.bodyOffset && firstPos >= openBefore.bodyOffset) {
        const relStart = Math.max(0, firstPos - openBefore.bodyOffset - 500);
        const relEndBefore = Math.min(openBefore.body.length, lastBefore - openBefore.bodyOffset + 500);
        const relEndAfter = Math.min(openAfter.body.length, Math.max(relStart, relEndBefore + delta));
        const winBefore = globalThis.RapierMarkdownLayout.layoutWindow(openBefore.body, relStart, relEndBefore);
        const winAfter = globalThis.RapierMarkdownLayout.layoutWindow(openAfter.body, relStart, relEndAfter);
        if (winBefore && winAfter) {
          const from = Math.min(winBefore.start, winAfter.start);
          const toBefore = Math.min(openBefore.body.length, Math.max(winBefore.end, winAfter.end - delta));
          const toAfter = toBefore + delta;
          if (toAfter >= from && toAfter <= openAfter.body.length) {
            checkBefore = openBefore.body.slice(from, toBefore);
            checkAfter = openAfter.body.slice(from, toAfter);
          }
        }
      }
    }
    if (badMarkers(checkAfter) > badMarkers(checkBefore)) {
      showToast('Document changed. Try again.', 'error');
      return false;
    }
  }
  const busy = _rapierBeginSourceTransitionBusy();
  let loaded = false, committed = false, failure = null;
  try {
    loaded = await _loadMarkdownDoc(candidate, rapier.document.filename, stamp.loadToken, {
      sameDocument: true, preserveHistory: true, deferFlush: true, sourceSplices: splices,
      mutationOwner: rapier.sourceTransition, loadCommitGuard: stamp,
      requireVisualProjection: mode !== 'source',
      sourceProjectionCommit: prepared => {
        if (prepared !== candidate || !_rapierMutationStampIsCurrent(stamp) ||
            rapier.access.readOnly || before !== _rapierSourceText() || !admitted()) return false;
        committed = !!_rapierCommitSplices(splices, {...commit, operation, selectionBefore, selectionAfter: selection,
          retiredImages: retired, retireProjection: false, derive: false});
        if (committed) {
          if (comments.length) globalThis.RapierCommentsUI?.project(comments);
          if (ink.length && typeof _rapierRetireInkProjection === 'function') _rapierRetireInkProjection(ink);
          try { _bumpDocGeneration(); }
          catch (error) { console.warn('[rapier] source projection generation presentation', error); }
          _rapierArmAutosave();
          try { _notifyHistoryState(); }
          catch (error) { console.warn('[rapier] source projection history presentation', error); }
        }
        return committed;
      },
    });
  } catch (error) { failure = error; console.warn('[rapier] source projection', error); }
  finally {
    try { _rapierEndSourceTransitionBusy(busy); }
    catch (error) { console.warn('[rapier] source transition presentation', error); }
  }
  try {
  if (!loaded) {
    if (cancelled && !failure) { _rapierRestoreEditorViewport(viewport); return committed; }
    showToast(committed ? 'Done. Reopen to see the change.' :
      !_rapierMutationStampIsCurrent(stamp) ? 'Document changed. Try again.' :
      /(?:limit|budget)$/.test(String(failure?.code || '')) ? 'Too large here. Use source view.' :
      'Couldn’t show the change. Nothing changed.', 'error');
    _rapierRestoreEditorViewport(viewport);
    return committed;
  }
  if (!committed) return false;
  if (!_rapierMutationStampSharesDocument(stamp) || candidate !== _rapierSourceText()) return true;
  globalThis.RapierEmbeddedImages?.schedule();
  const retainSelection = (!viewport || viewport.token === rapier.view.restoreToken) &&
    (!navigationCurrent || navigationCurrent());
  if (mode === 'source') {
    const surface = document.getElementById('source-textarea');
    if (surface && selection && retainSelection) {
      _rapierFlatSelectAndReveal(selection.start, selection.end, false);
      surface.setSelectionRange(_rapierTaPos(selection.start), _rapierTaPos(selection.end), selection.direction || 'none');
    }
  } else if (retainSelection && _rapierRestoreSelectionBookmark(bookmark) && writing && document.activeElement === _editorHostEl())
    _rapierOpenBlockUnderSelection();
  _rapierRestoreEditorViewport(viewport, splices, {hold: true});
  return true;
  } catch (error) {
    console.warn('[rapier] source projection presentation', error);
    return committed;
  }
}

function _rapierLayoutEmptyLine(wrapper, change) {
  const edit = wrapper.classList.contains('block-wrapper--editing') ? wrapper.querySelector(':scope > .block-edit') : null;
  if (!edit || /\S/.test(String(edit.textContent || '')) || edit.querySelector('li, blockquote, pre, table, img, svg, hr, math, .math-rendered')) return false;
  let line = edit.querySelector('p, h1, h2, h3, h4, h5, h6');
  if (!line) {
    line = document.createElement('p');
    line.dir = 'ltr';
    while (edit.firstChild) line.appendChild(edit.firstChild);
    edit.appendChild(line);
  }
  const layout = globalThis.RapierMarkdownLayout, next = {...(layout.parseLayoutAttribute(line.getAttribute('data-md-layout')) || {})};
  for (const key of Object.keys(change)) { if (change[key] == null) delete next[key]; else next[key] = change[key]; }
  let marker;
  try { marker = layout.formatLayout(next); } catch (_) { return false; }
  if (marker) line.setAttribute('data-md-layout', encodeURIComponent(marker)); else line.removeAttribute('data-md-layout');
  for (const key of ['align', 'first', 'indent', 'lines', 'hyphens', 'caps', 'hanging']) { if (next[key]) line.setAttribute('data-md-' + key, String(next[key])); else line.removeAttribute('data-md-' + key); }
  if (next.lines) line.style.setProperty('--md-drop-lines', String(next.lines)); else line.style.removeProperty('--md-drop-lines');
  for (const key of ['first', 'indent']) line.style.removeProperty('--md-' + key);
  const style = layout.textStyle(next);
  if (style) line.setAttribute('style', (line.getAttribute('style') || '') + ';' + style);
  _rapierSeatCaretAtBlockStart(edit);
  _rapierRememberToolbarSelection(window.getSelection(), edit);
  _rapierUpdateAlignmentButton(window.getSelection());
  refreshFormatToolbar();
  return true;
}

function _rapierAlignEmptyLine(wrapper, align) { return _rapierLayoutEmptyLine(wrapper, {align: align === 'left' ? null : align}); }

function _rapierTargetDirection(source, target) {
  try {
    const words = [];
    const walk = tokens => tokens.forEach(token => {
      if (token.type === 'text' || token.type === 'code_inline') words.push(token.content);
      if (token.children) walk(token.children);
    });
    walk(md.parse(String(source).slice(target.start, target.end), {}));
    return _rapierRenderModule('render-markdown')._rapierFirstStrongDir(words.join(' '));
  } catch (_) { return 'ltr'; }
}

function _rapierLeftAlignPatch(target, text) {
  return {align: _rapierTargetDirection(text, target) === 'rtl' ? 'left' : null, wrap: null, x: null, y: null};
}

async function rapierAlign(align) {
  if (!['left', 'center', 'right', 'justify'].includes(align)) return false;
  const patch = align === 'left' ? _rapierLeftAlignPatch : target => ({align, wrap: null, x: null, y: null,
    ...(align === 'justify' && target.kind === 'paragraph' && !target.imageOnly ? {hyphens: 'auto'} : {})});
  return _rapierEditLayout(patch, 'document.align', wrapper => {
    const paragraph = wrapper.querySelector(':scope > .block-edit > p');
    return align === 'justify' && paragraph ? _rapierLayoutEmptyLine(wrapper, {align, hyphens: 'auto'}) :
      _rapierAlignEmptyLine(wrapper, align);
  }, () => _rapierUpdateAlignmentButton(window.getSelection()));
}

function rapierFirstLine(step) {
  const change = target => ({first: globalThis.RapierMarkdownLayout.stepIndent(target.layout.first, step) || null});
  return _rapierEditLayout(change, 'document.first-line', wrapper => {
    const line = wrapper.querySelector(':scope > .block-edit > p');
    const now = line && globalThis.RapierMarkdownLayout.parseLayoutAttribute(line.getAttribute('data-md-layout'));
    return _rapierLayoutEmptyLine(wrapper, change({layout: now || {}}));
  }, () => {});
}

function rapierIndent(step) {
  const change = target => ({indent: globalThis.RapierMarkdownLayout.stepIndent(target.layout.indent, step) || null});
  return _rapierEditLayout(change, 'document.indent', wrapper => {
    const line = wrapper.querySelector(':scope > .block-edit > p, :scope > .block-edit > h1, :scope > .block-edit > h2, :scope > .block-edit > h3, :scope > .block-edit > h4, :scope > .block-edit > h5, :scope > .block-edit > h6');
    const now = line && globalThis.RapierMarkdownLayout.parseLayoutAttribute(line.getAttribute('data-md-layout'));
    return _rapierLayoutEmptyLine(wrapper, change({layout: now || {}}));
  }, () => {});
}

function _rapierSourceLayoutWindow(body, start, end) {
  const found = globalThis.RapierMarkdownLayout.layoutWindow?.(body, start, end);
  return found ? {start: found.start, text: body.slice(found.start, found.end)} : {start: 0, text: body};
}

async function _rapierEditLayout(patch, operation, onEmptyLine, after) {
  if (_rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown') return false;
  const layout = globalThis.RapierMarkdownLayout;
  _rapierRestoreToolbarSelection();
  _rapierCheckpointPendingTyping();
  if (rapier.view.mode === 'source') {
    const textarea = document.getElementById('source-textarea');
    if (!textarea || !rapierCheckpointMarkdownSource()) return false;
    const source = _rapierSourceText();
    const range = {start: _rapierAbsPos(textarea.selectionStart), end: _rapierAbsPos(textarea.selectionEnd)};
    const opening = _rapierSplitOpeningFrontmatter(source), offset = opening.bodyOffset;
    if (range.start < offset) { showToast('Select text below the metadata.', 'info'); return false; }
    const part = _rapierSourceLayoutWindow(opening.body, range.start - offset, range.end - offset);
    const at = offset + part.start;
    const plan = layout.editLayout(part.text, md, {start: range.start - at, end: range.end - at},
      patch, _rapierSourceLayoutEnvironment(part.text, source));
    if (plan.reason) { showToast('Can’t change this layout here.', 'info'); return false; }
    for (const edit of plan.edits) { edit.start += at; edit.end += at; }
    const map = point => plan.edits.reduce((at, edit) => at + (edit.end <= point ? edit.text.length - (edit.end - edit.start) : 0), point);
    const committed = await _rapierCommitSourceProjection(plan.edits.slice().sort((a,b) => b.start-a.start)
      .map(edit => ({pos: edit.start, removed: source.slice(edit.start, edit.end), inserted: edit.text})),
      operation, {start: map(range.start), end: map(range.end), direction: textarea.selectionDirection});
    if (committed) after();
    return committed;
  }
  const selection = window.getSelection();
  const context = _rapierSelectionContext(selection);
  let wrappers = context && _rapierSelectionActionableForFormat(context) ? context.wrappers : [];
  let range = context?.range || null;
  const image = _rapierImageRuntime.image;
  if (image?.isConnected) {
    const wrapper = image.closest('.block-wrapper');
    if (wrapper) { wrappers = [wrapper]; range = null; }
  }
  if (!wrappers.length) return false;
  if (wrappers.length === 1 && range && range.collapsed && !image?.isConnected && onEmptyLine(wrappers[0])) return true;
  const state = {selection, range, wrappers,
    blocksBefore: wrappers.map(wrapper => _rapierHistoryBlock(_rapierBoundBlock(wrapper)))};
  const next = [];
  for (let index = 0; index < wrappers.length; index++) {
    const wrapper = wrappers[index], block = _rapierBoundBlock(wrapper);
    const raw = String(block.raw || '');
    if (wrappers.length > 1 && !_rapierSelectionWrapperActionable(wrapper)) { next.push(raw); continue; }
    let start = 0, end = raw.length;
    if (range) {
      const span = {start: 0, end: raw.length};
      if (wrapper.contains(range.startContainer)) start = _rapierRenderedBoundaryToCanonical(wrapper, block,
        range.startContainer, range.startOffset, span);
      if (wrapper.contains(range.endContainer)) end = _rapierRenderedBoundaryToCanonical(wrapper, block,
        range.endContainer, range.endOffset, span);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
        const targets = layout.layoutTargets(raw, md, _rapierMarkdownEnvironment());
        if (targets.length !== 1) { showToast('Select the paragraph again.', 'info'); return false; }
        start = targets[0].start; end = targets[0].end;
      }
    }
    const plan = layout.editLayout(raw, md, {start, end}, patch, _rapierMarkdownEnvironment());
    if (plan.reason === 'no_layout_target') { next.push(raw); continue; }
    if (plan.reason) { showToast('Can’t change this layout here.', 'info'); return false; }
    let value = raw;
    for (const edit of plan.edits.slice().sort((a,b) => b.start-a.start))
      value = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
    next.push(value);
  }
  const changed = _rapierApplyRawRange(state, next, {keepEditing: true});
  after();
  refreshFormatToolbar();
  return changed;
}
