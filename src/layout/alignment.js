// SPDX-License-Identifier: AGPL-3.0-only

const _rapierAlignmentIcons = Object.freeze({
  left: 'M17 10H3M21 6H3M21 14H3M17 18H3',
  center: 'M18 10H6M21 6H3M21 14H3M18 18H6',
  right: 'M21 10H7M21 6H3M21 14H3M21 18H7',
  justify: 'M21 10H3M21 6H3M21 14H3M21 18H3',
});

function _rapierSourceLayoutEnvironment(windowText, source) {
  if (!windowText.includes('![')) {
    const refs = rapier.semantic?.references?.linkReferences;
    return {references: refs || Object.create(null)};
  }
  const store = rapier.document?.source;
  if (!(store && typeof store.contains === 'function' ? store.contains(']:') : source.includes(']:'))) return {references: Object.create(null)};
  const labels = new Set();
  for (const match of windowText.matchAll(/\[((?:\\.|[^\]\\\r\n])+)\]/g)) {
    const norm = match[1].trim().replace(/\s+/g, ' ');
    if (norm) labels.add(norm);
  }
  if (!labels.size) return {references: Object.create(null)};
  const snippets = [windowText];
  for (const norm of labels) {
    const pat = norm.split(' ').map(tok => tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
    const defRe = new RegExp('^[ \\t]{0,3}(?:>[ \\t]*)*\\[' + pat + '\\]:[^\r\n]*(?:\r?\n[ \\t]+[^\r\n]*){0,2}', 'gim');
    for (const found of source.matchAll(defRe)) snippets.push(found[0]);
  }
  return globalThis.RapierImageAssets.imageEnvironment(snippets.join('\n\n'));
}

function _rapierSelectionAlignment(selection = window.getSelection()) {
  if (rapier.view.mode === 'source') {
    const textarea = document.getElementById('source-textarea');
    if (!textarea) return 'left';
    const store = rapier.document?.source;
    if (store && typeof store.contains === 'function' && !store.contains('<!--md-layout:')) return 'left';
    const source = _rapierSourceText();
    if (!source.includes('<!--md-layout:')) return 'left';
    const opening = _rapierSplitOpeningFrontmatter(source);
    const start = _rapierAbsPos(textarea.selectionStart) - opening.bodyOffset,
      end = _rapierAbsPos(textarea.selectionEnd) - opening.bodyOffset;
    const part = _rapierSourceLayoutWindow(opening.body, start, end);
    if (!/md-layout/i.test(part.text)) return 'left';
    const from = start - part.start, to = end - part.start;
    const env = _rapierSourceLayoutEnvironment(part.text, source);
    const target = globalThis.RapierMarkdownLayout.layoutTargets(part.text, md, env)
      .find(row => from === to ? row.start <= from && from <= row.end : row.start < to && row.end > from);
    return target?.layout?.align || 'left';
  }
  const image = _rapierImageRuntime.image;
  let node = image?.isConnected ? image : null;
  if (!node && selection?.rangeCount) {
    const range = selection.getRangeAt(0);
    node = range.startContainer;
    if (node.nodeType === Node.ELEMENT_NODE && node.childNodes.length) {
      node = node.childNodes[Math.min(range.startOffset, node.childNodes.length - 1)];
    }
  }
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const wrapper = element?.closest('.block-wrapper');
  if (!wrapper) return 'left';
  const live = _liveBlockEl(wrapper);
  let paragraph = element.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote');
  if (!paragraph || !wrapper.contains(paragraph)) {
    paragraph = live?.querySelector('p,h1,h2,h3,h4,h5,h6,li') || live;
  }
  if (!paragraph) return 'left';
  const explicit = paragraph.closest('[data-md-align]')?.getAttribute('data-md-align');
  if (Object.hasOwn(_rapierAlignmentIcons, explicit)) return explicit;
  const projected = globalThis.RapierImageFlow?.paragraphStyle?.(paragraph);
  const style = projected || getComputedStyle(paragraph), align = projected ? projected.align : style.textAlign;
  if (Object.hasOwn(_rapierAlignmentIcons, align)) return align;
  return (align === 'end' ? style.direction !== 'rtl' : style.direction === 'rtl') ? 'right' : 'left';
}

function _rapierNextAlignment(align) {
  return align === 'left' ? 'center' : align === 'center' ? 'right' : align === 'right' ? 'justify' : 'left';
}

function _rapierUpdateAlignmentButton(selection) {
  const button = document.getElementById('fmt-btn-alignment');
  if (!button) return;
  const align = _rapierSelectionAlignment(selection);
  const [tip, label] = {left: ['alignment: left · tap for center', 'Alignment: left. Change to center alignment'], center: ['alignment: center · tap for right', 'Alignment: center. Change to right alignment'],
    right: ['alignment: right · tap for justify', 'Alignment: right. Change to justify alignment'], justify: ['alignment: justify · tap for left', 'Alignment: justify. Change to left alignment']}[align];
  if (button.dataset.alignment !== align) button.dataset.alignment = align;
  if (button.dataset.tip !== tip) button.dataset.tip = tip;
  if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
  const path = button.querySelector('path');
  if (path && path.getAttribute('d') !== _rapierAlignmentIcons[align]) path.setAttribute('d', _rapierAlignmentIcons[align]);
  if (button.hasAttribute('data-active') !== (align !== 'left')) button.toggleAttribute('data-active', align !== 'left');
}

function rapierCycleAlignment() {
  if (_rapierUserMutationBlocked() || rapier.document.docKind !== 'markdown') return false;
  if (rapier.view.mode !== 'source') {
    _rapierRestoreToolbarSelection();
  }
  if (rapier.view.mode === 'source' && !rapierCheckpointMarkdownSource()) return false;
  return rapierAlign(_rapierNextAlignment(_rapierSelectionAlignment()));
}
