// SPDX-License-Identifier: AGPL-3.0-only
(() => {
  const message = value => globalThis.RapierAgentBrowser?.notify(value, 'info');

  function project(rows) {
    const blocks = rapier.document.blocks;
    if (!blocks?.length || rapier.document.projection.wysiwyg !== 'available') return;
    for (const row of rows) {
      const before = globalThis.RapierComments.commentProjectionParts(row.removed);
      const after = globalThis.RapierComments.commentProjectionParts(row.inserted);
      const cached = project.carrier;
      const cacheCurrent = cached?.blocks === blocks && blocks[cached.index] === cached.block;
      if (!before && !after && globalThis.RapierComments.commentSourcePrepared(rapier.document.source)) {
        const record = globalThis.RapierComments.parseComments(rapier.document.source).record;
        if (!record || row.pos < record.start || row.pos + row.inserted.length > record.end) continue;
        const opening = record.raw.slice(0, record.raw.indexOf('-->') + 3), at = row.pos - record.start;
        for (let index = cacheCurrent ? cached.index : 0; index < blocks.length; index++) {
          const block = blocks[index], raw = String(block.raw || '');
          if (block.type !== 'html_block' || !raw.startsWith('<!-- md-comments:v1 ') || raw.slice(at, at + row.removed.length) !== row.removed) {
            if (cacheCurrent) break;
            continue;
          }
          const next = raw.slice(0, at) + row.inserted + raw.slice(at + row.removed.length);
          if (!next.startsWith(opening)) {if (cacheCurrent) break; continue;}
          block.raw = next; block.dirty = false;
          rapier.document.bodySpans?.invalidateBlock(block.id);
          rapier.autosave.dirty.add(block.id);
          project.carrier = {blocks, block, index};
          const wrapper = document.querySelector('.block-wrapper[data-block-id="' + block.id + '"]');
          if (wrapper) wrapper._rapierBlockRaw = next;
          break;
        }
        continue;
      }
      if (!before || !after) continue;
      for (let start = cacheCurrent ? cached.index : 0; start < blocks.length; start++) {
        const block = blocks[start], raw = String(block.raw || '');
        if (block.type !== 'html_block' || !raw.startsWith(row.removed) || !/^(?:\r\n|\n|\r)?$/.test(raw.slice(row.removed.length))) continue;
        const next = after.parts[0] + raw.slice(row.removed.length);
        if (block.raw !== next) {
          block.raw = next; block.dirty = false;
          rapier.document.bodySpans?.invalidateBlock(block.id);
          rapier.autosave.dirty.add(block.id);
          block.rendered = renderBlock(block.raw);
          const wrapper = document.querySelector('.block-wrapper[data-block-id="' + block.id + '"]');
          if (wrapper) {
            wrapper._rapierBlockRaw = block.raw;
            wrapper.querySelector('.block-read')?.replaceChildren();
          }
        }
        project.carrier = {blocks, block, index: start};
        break;
      }
    }
  }

  async function open(event) {
    if (_rapierSheetsPart) return _rapierSheetsPart.commentsOpen(event);
    if (!await _rapierPartReady('sheets', 'Comments')) return false;
    return _rapierSheetsPart.commentsOpen(event);
  }

  const entry = document.createElement('button');
  entry.textContent = 'Comments';
  entry.className = 'settings-action-btn';
  entry.type = 'button';
  entry.id = 'document-comments';
  entry.addEventListener('click', event => { void open(event).catch(() => message('Comments could not open. Finish the current edit and try again.')); });
  const mountNavigator = () => {
    const stale = document.getElementById('document-comments');
    if (stale && stale !== entry) stale.remove();
    if (!entry.isConnected) document.getElementById('navigator-actions')?.append(entry);
  };
  mountNavigator();
  globalThis.RapierCommentsUI = Object.freeze({project, open, keepDraft: () => _rapierSheetsPart ? _rapierSheetsPart.commentsKeepDraft() : true, mountNavigator});
})();
