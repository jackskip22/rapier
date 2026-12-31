// SPDX-License-Identifier: AGPL-3.0-only
(() => {
const _sheetsComments = (() => {
  const host = () => globalThis.RapierAgentBrowser;
  let openSheet = null, keepActiveDraft = () => true, draftStore = null;
  const tab = crypto.randomUUID();
  let draftStorage = null;
  try { draftStorage = localStorage; } catch (_) {}
  const getDrafts = () => (draftStore ||= globalThis.RapierCommentDrafts.createCommentDraftStore(draftStorage));
  const node = (tag, value, className) => {
    const element = document.createElement(tag);
    if (value != null) element.textContent = value;
    if (className) element.className = className;
    return element;
  };
  const button = (label, action) => {
    const element = node('button', label, 'settings-action-btn');
    element.type = 'button'; element.addEventListener('click', action); return element;
  };
  const message = value => host() ? host().notify(value, 'info') : showToast(value, 'info');

  function localSnapshot() {
    return {docKind: rapier.document.docKind, documentId: String(rapier.identity.authority || ''), filename: rapier.document.filename, text: _rapierSourceText()};
  }

  async function writeLocal(args, heldRange) {
    if (_rapierReadOnlyBlocked()) return {outcome: 'refused', reason: 'read_only'};
    if (!await _rapierAwaitExternalDocumentBytes({quiet: true})) return {outcome: 'conflict', reason: 'mutation_in_progress'};
    const comments = globalThis.RapierComments, source = _rapierSourceText(), parsed = comments.parseComments(source);
    if (parsed.reason) return {outcome: 'conflict', reason: parsed.reason};
    const threads = comments.commentThreads(source, parsed);
    const person = _rapierLive.author() || (typeof _rapierLocalAuthor === 'function' ? _rapierLocalAuthor() : {id: 'local'});
    const author = {kind: 'human', name: person.name || 'Person'};
    const now = Date.now(), date = new Date(now).toISOString();
    const mint = prefix => prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    if (args.action === 'create') {
      const body = String(args.text || '').trim();
      if (!body) return {outcome: 'invalid', reason: 'comment_empty'};
      let anchor;
      try {
        anchor = args.anchor === 'text' && heldRange ? comments.commentAnchor('text', heldRange.start, heldRange.end, source, parsed)
          : comments.commentAnchor('document', 0, 0, source, parsed);
      } catch (_) { return {outcome: 'conflict', reason: 'target_changed'}; }
      threads.push({id: mint('thr_'), anchor, resolved: false, messages: [{id: mint('msg_'), text: body,
        ...(args.recipient ? {recipient: args.recipient} : {}), author, createdAt: now, date}]});
    } else if (args.action === 'reply') {
      const body = String(args.text || '').trim();
      if (!body) return {outcome: 'invalid', reason: 'comment_empty'};
      const thread = threads.find(item => item.id === args.thread_id);
      if (!thread) return {outcome: 'conflict', reason: 'thread_not_found'};
      thread.messages.push({id: mint('msg_'), text: body, ...(args.recipient ? {recipient: args.recipient} : {}), author, createdAt: now, date});
    } else if (args.action === 'resolve' || args.action === 'reopen') {
      const thread = threads.find(item => item.id === args.thread_id);
      if (!thread) return {outcome: 'conflict', reason: 'thread_not_found'};
      thread.resolved = args.action === 'resolve';
    } else return {outcome: 'invalid', reason: 'operation_unknown'};
    const splice = comments.writeComments(source, threads, parsed);
    const committed = await _rapierApplyCanonicalSplices([splice], {
      operation: 'document.comment', derive: false, keepSourceMode: rapier.view.mode === 'source', changeSet: {label: 'Comment'},
    });
    return committed?.transaction ? {outcome: 'applied'} : {outcome: 'conflict', reason: 'document_changed'};
  }

  async function call(name, args, event, heldRange = null) {
    if (event?.isTrusted !== true) return {outcome: 'refused', reason: 'human_action_required'};
    if (globalThis.RAPIER_APPS_HOST === true) {
      const result = await globalThis.RapierMcpApp?.invokeComment(name, args, event);
      return result?.structuredContent || result || {outcome: 'refused', reason: 'host_not_connected'};
    }
    if (host()) return host().invoke(name, args, {actor: 'human', principal: 'local', transport: 'platform', requestId: crypto.randomUUID(), authorName: _rapierLive.author()?.name});
    if (name === 'comments.write') return writeLocal(args, heldRange);
    return {outcome: 'refused', reason: 'host_not_connected'};
  }

  async function open(event) {
    if (event?.isTrusted !== true || openSheet) return false;
    const chosen = rapier.view.mode !== 'source' && !_rapierToolbarRangeStale() ? _rapierToolbarRuntime.range : null, taken = _rangeSelectedWrappers(chosen);
    const bookmark = chosen && _rangeIntersectsEditor(chosen) ? _rapierSelectionBookmark({range: chosen, wrappers: taken, selection: null}) : null;
    const left = !_activeBlockEditContext() && rapier.view.caret?.authority === rapier.identity.authority ? rapier.view.caret : null;
    const strayed = left && (!bookmark || chosen.collapsed && (left.blockId !== bookmark.endId || left.offset !== bookmark.endOffset));
    if (bookmark && !strayed) _rapierInstallSelectionRange(window.getSelection(), chosen, !chosen.collapsed && _rapierToolbarRuntime.selectionBackward);
    const wordsOf = id => id != null && _liveBlockEl(_rapierBlockWrapperById(id))?.textContent;
    const last = strayed || !taken.length ? null : Number(taken.at(-1).dataset.blockId), id = strayed ? left.blockId : last ?? bookmark?.endId, words = wordsOf(id);
    const offset = strayed ? left.offset : id === bookmark?.endId ? bookmark?.endOffset : words?.length, place = rapier.document.blocks.findIndex(block => block.id === id);
    const wordsAt = at => { const block = rapier.document.blocks[at]; return block && wordsOf(block.id); };
    const now = (at, text) => wordsAt(at) === text ? at : rapier.document.blocks.map((_, k) => k).filter(k => wordsAt(k) === text).sort((x, y) => Math.abs(x - at) - Math.abs(y - at))[0] ?? -1;
    const beside = [place - 1, place + 1].map(wordsAt);
    const placeNow = () => {
      const at = now(place, words); if (at >= 0) return at;
      const changed = place ? now(place - 1, beside[0]) + 1 : 0;
      return place && !changed || wordsAt(changed) == null || (wordsAt(changed + 1) || '') !== (beside[1] || '') ? -1 : changed;
    };
    const moved = text => {
      let head = 0, tail = 0;
      while (head < offset && words[head] === text[head]) head++;
      if (head === offset) return offset;
      while (tail < words.length - offset && words.at(-1 - tail) === text.at(-1 - tail)) tail++;
      return text.length - tail;
    };
    const giveBack = () => {
      if (!bookmark && !strayed || place < 0 || _editorHostEl().closest('[inert]')) return;
      const at = placeNow(); if (at < 0) return;
      const held = _activeBlockEditContext();
      if (held && held.block !== rapier.document.blocks[at] && leaveBlockEdit(held.block, held.wrapper, held.wrapper.querySelector(':scope > .block-read'), held.editDiv) === false) return;
      const blockId = rapier.document.blocks[at]?.id, text = wordsOf(blockId);
      if (typeof text !== 'string') return;
      const to = moved(text), surface = _liveBlockEl(_rapierBlockWrapperById(blockId)), point = strayed && left.tableCell && text !== words && _rapierPointForTextOffset(surface, to);
      _editorHostEl()._rapierLastPress = null;
      rapier.view.caret = {...strayed && left, ...point && {tableCell: _rapierCellUnderCaret(surface, {startContainer: point.node, startOffset: point.offset})}, blockId, offset: to, at: _rapierNow(), authority: rapier.identity.authority};
      if (strayed) return;
      rapierFocusEditingHost();
      _rapierRestoreSelectionBookmark({startId: blockId, endId: blockId, startOffset: to, endOffset: to, startText: text, endText: text});
    };
    if (!globalThis.RapierComments && !await _rapierPartReady('review', 'Comments')) return false;
    if (globalThis.RAPIER_APPS_HOST === true && !host() && !await _rapierPartReady('agent', 'Comments')) return false;
    const comments = globalThis.RapierComments, drafts = getDrafts(), useHost = Boolean(host());
    const snapshot = useHost ? await host().snapshot() : localSnapshot();
    const pointer = useHost ? await host().humanContext() : {context: null};
    if (snapshot.docKind !== 'markdown') { message('Comments belong to Markdown documents.'); return false; }
    const documentId = snapshot.documentId;
    const draftId = tab + ':' + documentId, previousDraft = drafts.read(draftId);
    const pointing = pointer.context || snapshot;
    let range = globalThis.RapierHtmlSelection?.() || (pointing.selection?.end > pointing.selection?.start ? pointing.selection : pointing.focus);
    let held = null, heldRange = null, selectedKind = 'text', shapes = [];
    if (range?.end > range?.start) {
      const selected = snapshot.text.slice(range.start, range.end), trimmed = selected.trim();
      if (trimmed.startsWith('![')) {
        const leading = selected.length - selected.trimStart().length;
        range = {start: range.start + leading, end: range.start + leading + trimmed.length};
        selectedKind = 'image';
      }
      if (useHost) {
        let read = await call('document.read', {target: {kind: selectedKind === 'image' ? 'drawing' : 'source', start: range.start, end: range.end}}, event);
        if (read.reason === 'read_kind_mismatch') read = await call('document.read', {target: {kind: 'source', start: range.start, end: range.end}}, event);
        let recipe = read.text || '';
        while (read.outcome === 'ok' && !read.complete && read.next_cursor) {
          read = await call('document.read', {cursor: read.next_cursor}, event); recipe += read.text || '';
        }
        if (read.outcome === 'ok' && (read.complete_handle || read.handle || read.comment_handle)) {
          if (selectedKind === 'image') {
            try {
              const value = JSON.parse(recipe);
              if (Array.isArray(value.shapes) && value.canvas) { selectedKind = 'drawing'; shapes = value.shapes; }
            } catch (_) {}
          }
          held = read.comment_handle || read.complete_handle || (selectedKind === 'drawing' || read.start === range.start && read.end === range.end ? read.handle : null);
        }
      } else if (selectedKind === 'text') {
        held = 'local'; heldRange = {start: range.start, end: range.end};
      }
    }
    rapierCloseDocumentNavigator(false);
    const sheet = node('dialog');
    sheet.style.cssText = 'font:inherit;color:var(--color-text);background:var(--color-surface);border:0;margin:auto;padding:24px;box-sizing:border-box;width:min(560px,calc(100vw - 32px));max-height:85dvh;overflow:auto';
    const title = node('h2', 'Comments'), list = node('div'), status = node('p');
    title.id = 'rapier-comments-title'; sheet.setAttribute('aria-labelledby', title.id);
    status.setAttribute('aria-live', 'polite');
    const field = node('textarea'); field.rows = 3; field.maxLength = 4096;
    field.placeholder = 'Add a comment'; field.setAttribute('aria-label', 'Comment');
    field.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;resize:vertical;border:0;padding:10px 12px;background:var(--color-surface-2);color:var(--color-text)';
    const recipient = node('input'); recipient.type = 'text'; recipient.maxLength = 64;
    recipient.placeholder = 'Recipient (optional)'; recipient.setAttribute('aria-label', 'Comment recipient');
    recipient.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;border:0;min-height:40px;padding:8px 12px;margin-top:8px;background:var(--color-surface-2);color:var(--color-text)';
    const target = node('select'); target.setAttribute('aria-label', 'Comment location');
    target.style.cssText = 'width:100%;box-sizing:border-box;font:inherit;border:0;min-height:40px;padding:8px 12px;margin-top:8px;background:var(--color-surface-2);color:var(--color-text)';
    if (held) {
      const choice = node('option', selectedKind === 'text' ? 'Selected passage' : selectedKind === 'image' ? 'Selected image' : 'Selected drawing');
      choice.value = selectedKind; target.append(choice);
      for (const shape of shapes) {
        const choice = node('option', String(shape.label || shape.id));
        choice.value = 'object:' + shape.id; target.append(choice);
      }
    }
    const whole = node('option', 'Whole document'); whole.value = 'document'; target.append(whole);
    let replyId = previousDraft?.replyId || null, busy = false, subscription = null;
    if (previousDraft) {
      field.value = previousDraft.text; recipient.value = previousDraft.recipient;
      if (!replyId && previousDraft.target !== 'document') {
        const pending = node('option', 'Choose a location for the saved draft'); pending.value = 'unavailable'; target.prepend(pending); target.value = 'unavailable';
      } else target.value = 'document';
      target.disabled = !!replyId;
    }
    const current = () => String(rapier.identity.authority) === documentId;
    const draft = () => ({documentId, filename: snapshot.filename, text: field.value, recipient: recipient.value,
      replyId, target: target.value});
    const keepDraft = () => {
      const value = draft();
      if (!value.text && !value.recipient) {
        const prior = drafts.read(draftId); return !prior || drafts.remove(draftId, prior);
      }
      const kept = drafts.write(draftId, value);
      if (!kept) status.textContent = 'This draft could not be saved on this device. Keep comments open or copy your text before leaving.';
      return kept;
    };
    keepActiveDraft = keepDraft;
    field.addEventListener('input', keepDraft); recipient.addEventListener('input', keepDraft); target.addEventListener('change', keepDraft);
    const render = async () => {
      if (!sheet.open || busy) return;
      if (!current()) { status.textContent = 'The document changed. Close comments and open them again.'; submit.disabled = true; return; }
      const saved = useHost ? await host().snapshot() : localSnapshot();
      if (!current()) return;
      const parsed = comments.parseComments(saved.text), threads = comments.commentThreads(saved.text, parsed);
      list.replaceChildren();
      if (parsed.reason) { status.textContent = 'This file contains a comment record that cannot be read. Its source is kept.'; return; }
      for (const thread of threads) {
        const article = node('article'), heading = node('p', thread.resolved ? 'Resolved' : 'Open');
        article.append(heading);
        if (thread.anchor.kind !== 'document' && thread.anchor.quote) article.append(node('blockquote', thread.anchor.quote));
        if (thread.anchor.status === 'stale') article.append(node('p', 'The original location changed; this thread is kept without a live anchor.'));
        for (const item of thread.messages) {
          const by = item.author.kind === 'human' ? item.author.name || 'Person' : item.author.name;
          article.append(node('p', by + (item.recipient ? ' → ' + item.recipient : '') + (item.date ? ' · ' + item.date : '')), node('p', item.text));
        }
        const actions = node('div', null, 'settings-action-row');
        actions.append(button('Reply', e => {
          if (!e.isTrusted) return;
          replyId = thread.id; target.disabled = true; field.placeholder = 'Reply to this thread'; keepDraft(); field.focus();
        }), button(thread.resolved ? 'Reopen' : 'Resolve', e => void mutate({action: thread.resolved ? 'reopen' : 'resolve', thread_id: thread.id}, e)));
        if (globalThis.RapierMcpApp?.askAboutSelection) actions.append(button('Ask agent', e => {
          if (!e.isTrusted || !current()) return;
          const context = {threadId: thread.id, anchor: {...thread.anchor, ...comments.commentSourceRange(thread.anchor, parsed)}, messages: thread.messages};
          void globalThis.RapierMcpApp.askAboutSelection(JSON.stringify(context));
        }));
        article.append(actions); list.append(article);
      }
      globalThis.RapierChanges?.commentsRead?.(threads.flatMap(thread => thread.messages.map(message => message.id)));
    };
    const mutate = async (args, e) => {
      if (!e.isTrusted || busy || !current()) return;
      const submitted = draft();
      keepDraft();
      busy = true; submit.disabled = true;
      try {
        const result = await call('comments.write', args, e, heldRange);
        if (['applied', 'rebased', 'unchanged'].includes(result?.outcome)) {
          if ((args.action === 'create' || args.action === 'reply') && JSON.stringify(draft()) === JSON.stringify(submitted)) {
            drafts.remove(draftId, submitted);
            field.value = ''; recipient.value = ''; replyId = null; target.disabled = false; field.placeholder = 'Add a comment';
          }
          status.textContent = '';
        } else status.textContent = result?.reason === 'context_expired' || result?.reason === 'target_changed'
          ? 'The selected location changed. Your comment is kept here; choose the whole document or reopen comments to select a fresh location.'
          : 'The comment was not applied. Your text is kept here. ' + String(result?.reason || 'Try again.');
      } catch (_) { status.textContent = 'The comment was not confirmed. Your text is kept here; try again.'; }
      finally { busy = false; submit.disabled = !current(); void render(); }
    };
    const submit = button('Add comment', e => {
      if (!replyId && target.value === 'unavailable') { status.textContent = 'Choose where this saved draft belongs before adding it.'; return; }
      const kind = target.value.startsWith('object:') ? 'drawing' : target.value;
      const args = {action: replyId ? 'reply' : 'create', text: field.value,
        ...(recipient.value.trim() ? {recipient: recipient.value.trim()} : {}),
        ...(replyId ? {thread_id: replyId} : {anchor: kind, ...(kind === 'document' ? {} : {context_handle: held}),
          ...(target.value.startsWith('object:') ? {object_id: target.value.slice(7)} : {})})};
      void mutate(args, e);
    });
    const actions = node('div', null, 'settings-action-row');
    actions.append(submit, button('New thread', e => {
      if (!e.isTrusted) return;
      replyId = null; target.disabled = false; field.placeholder = 'Add a comment'; keepDraft(); field.focus();
    }), button('Close', e => { if (e.isTrusted && !busy && keepDraft()) sheet.close(); }));
    const recovery = node('details'), recoveryTitle = node('summary', 'Saved comment drafts');
    recovery.append(recoveryTitle);
    for (const saved of drafts.list()) if (saved.id !== draftId && (saved.text || saved.recipient)) {
      const recovered = node('article');
      recovered.append(node('p', saved.filename), node('p', saved.text), node('p', saved.recipient), button('Use draft in this document', e => {
        if (!e.isTrusted || busy || !current()) return;
        if (field.value || recipient.value) { status.textContent = 'Finish or clear the current draft before recovering another.'; return; }
        field.value = saved.text; recipient.value = saved.recipient;
        replyId = saved.documentId === documentId ? saved.replyId : null;
        target.disabled = !!replyId;
        if (!replyId && saved.target !== 'document') {
          if (![...target.options].some(option => option.value === 'unavailable')) {
            const pending = node('option', 'Choose a location for the saved draft'); pending.value = 'unavailable'; target.prepend(pending);
          }
          target.value = 'unavailable';
        } else target.value = 'document';
        keepDraft(); field.focus();
      }), button('Discard saved draft', e => {
        if (!e.isTrusted || busy) return;
        const {id, ...value} = saved;
        if (drafts.remove(id, value)) recovered.remove();
      }));
      recovery.append(recovered);
    }
    recovery.hidden = recovery.children.length === 1;
    sheet.append(title, recovery, list, target, recipient, field, actions, status);
    sheet.addEventListener('cancel', e => { if (busy || !keepDraft()) e.preventDefault(); });
    const departing = event => { if ((field.value || recipient.value) && !keepDraft()) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', departing);
    sheet.addEventListener('close', () => { keepDraft(); keepActiveDraft = () => true; window.removeEventListener('beforeunload', departing); subscription?.(); openSheet = null; sheet.remove(); if (current()) giveBack(); });
    document.body.append(sheet); openSheet = sheet; sheet.showModal();
    subscription = useHost ? host().subscribe(() => void render()) : null;
    await render(); field.focus(); return true;
  }

  return Object.freeze({open, keepDraft: () => keepActiveDraft()});
})();




function _sheetsOpenImagePreview() {
	if (typeof _rapierEnsureImageUi !== 'function') {
		if (_rapierPartAvailable('imagetools')) void _rapierPartReady('imagetools').then(ready => { if (ready) _sheetsOpenImagePreview(); });
		return;
	}
	_rapierEnsureImageUi();
	const source = _rapierImageRuntime.image?.getAttribute('src') || '';
	if (!source) return;
	const preview = _rapierImageRuntime.lightbox;
	const image = preview.querySelector('img');
	image.src = source;
	image.alt = _rapierImageRuntime.image?.getAttribute('alt') || '';

	openDialog(preview);
}

function _rapierPictureFormatNote() {
    return _rapierJxlEncoderPresent() ?
        'Pictures are saved as JPEG XL: small files at full quality. ' +
        'GitHub and Obsidian don’t show JPEG XL yet; choose PNG or JPEG for files you post there.' :
        'Pictures are saved as PNG, or JPEG for photos.';
}

async function _rapierConvertImageFormat(blockId, imageIndex, format, alt) {
    if (_rapierUserMutationBlocked()) return false;
    const record = _rapierImageRecord(blockId, imageIndex);
    if (!record) { showToast('Picture not found.', 'info'); return false; }
    const assets = globalThis.RapierImageAssets, embedded = globalThis.RapierEmbeddedImages;
    const image = _rapierImageRuntime.image;
    const id = image?.getAttribute('data-rapier-asset') || image?.getAttribute('data-rapier-image-url') || record.image.reference || record.image.destination;
    const stamp = _rapierMutationStamp(), occurrence = record.image.source, loadToken = rapier.identity.loadToken;
    const fresh = () => {
        const now = _rapierImageRecord(blockId, imageIndex);
        return _rapierMutationStampIsCurrent(stamp) && loadToken === rapier.identity.loadToken && !!now && now.image.source === occurrence;
    };
    let file;
    const controller = new AbortController();
    const popup = _rapierProgressOpen({still: true, label: 'Saving picture', after: 500, cancel: () => controller.abort()});
    try {
        const row = await embedded.portable(_rapierSourceText(), id, {png: format === 'png'});
        controller.signal.throwIfAborted();
        let bytes = assets.decodeDataImage(row.url), type = row.type;
        if (format === 'jpeg' && type !== 'image/jpeg') {
            (await _rapierPictureChecks()).checkCanvas();
            const decoded = await _rapierDecodeAdded(new Blob([bytes], {type}));
            const canvas = document.createElement('canvas');
            canvas.width = row.width; canvas.height = row.height;
            try {
                const context = canvas.getContext('2d', {alpha: false});
                if (!context) throw new Error('Image conversion is unavailable.');
                context.fillStyle = '#fff'; context.fillRect(0, 0, row.width, row.height);
                context.drawImage(decoded, 0, 0, row.width, row.height);
                const blob = await _rapierCanvasBlob(canvas, 'image/jpeg', 0.92);
                if (!blob || blob.type !== 'image/jpeg') throw new Error(_rapierUiHere() + ' cannot make a JPEG.');
                bytes = new Uint8Array(await blob.arrayBuffer()); type = 'image/jpeg';
            } finally {
                canvas.width = 0; canvas.height = 0;
                if (decoded?.close) decoded.close(); else if (decoded?.nodeName === 'IMG') decoded.removeAttribute('src');
            }
        }
        const ext = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : type === 'image/jxl' ? 'jxl' : 'png';
        file = new File([bytes], 'picture.' + ext, {type});
        controller.signal.throwIfAborted();
    } catch (error) {
        popup.end();
        if (error?.name !== 'AbortError') showToast('Couldn’t change the picture format.', 'error', null, error);
        return false;
    }
    if (!fresh()) { popup.end(); showToast('Picture changed. Open it again.', 'info'); return false; }
    return _rapierPasteRasterImage(file, {replaceImage: {blockId, imageIndex}, defaultAlt: alt,
        direct: {profile: format === 'jxl' ? 'jxl' : 'original', fresh, signal: controller.signal, progress: fraction => popup.set(fraction)}}).finally(popup.end);
}

function _sheetsEditSelectedImage() {
    if (_rapierUserMutationBlocked()) return;
    if (typeof _rapierSelectedImageCodec !== 'function') {
        if (_rapierPartAvailable('imagetools')) void _rapierPartReady('imagetools').then(ready => { if (ready) _sheetsEditSelectedImage(); });
        return;
    }
    const record = _rapierImageRecord(_rapierImageRuntime.blockId, _rapierImageRuntime.imageIndex);
    if (!record) { showToast('Picture not found.', 'info'); return; }
    const alt = _rapierImageRuntime.image?.getAttribute('alt') ??
        _rapierRenderModule('render-markdown')._rapierImageAltText(_rapierRenderModule('render-markdown')._rapierImageAltSourceParts(record.image.altSource).alt);
    const codec = _rapierSelectedImageCodec(record);
    const convertible = !!codec && codec !== 'image/svg+xml';
    const current = codec === 'image/jxl' ? 'jxl' : codec === 'image/jpeg' ? 'jpeg' : codec === 'image/webp' ? 'webp' : 'png';
    const formats = [
        ...(_rapierJxlEncoderPresent() ? [{value: 'jxl', label: 'Compact', detail: 'JPEG XL · smallest file, full quality'}] : []),
        {value: 'png', label: 'PNG', detail: 'Opens everywhere · exact pixels, larger file'},
        {value: 'jpeg', label: 'JPEG', detail: 'Opens everywhere · for photos'},
    ];
    if (current === 'webp') formats.push({value: 'webp', label: 'WebP', detail: 'As embedded now'});
    _openFieldDialog({
        title: 'image description',
        fields: [{label: 'description (alt text)', placeholder: 'what the picture shows', value: alt}].concat(convertible ? [
            {label: 'Picture format', type: 'choice', advanced: true, value: current, options: formats, description: _rapierPictureFormatNote()},
        ] : []),
        secondaryActions: [{label: 'replace image', onSelect(values) {
            _rapierChooseRasterFile({replaceImage: {blockId: record.block.id, imageIndex: record.imageIndex}}, values[0]);
        }}].concat(convertible && _rapierPartAvailable('trace') && typeof _rapierTraceSelectedImage === 'function' ? [{
            label: 'trace to svg', onSelect() { _rapierTraceSelectedImage(); },
        }] : []),
        okLabel: 'save',
        onOk(values) {
            if (convertible && values[1] && values[1] !== current) void _rapierConvertImageFormat(record.block.id, record.imageIndex, values[1], values[0]);
            else _rapierSetImageAlt(record.block.id, record.imageIndex, values[0]);
        },
    });
}

globalThis.RapierSheetsDocument = Object.freeze({
  commentsOpen: event => _sheetsComments.open(event),
  commentsKeepDraft: () => _sheetsComments.keepDraft(),
  imagePreview: _sheetsOpenImagePreview,
  editImage: _sheetsEditSelectedImage,
});
})();
