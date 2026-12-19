// SPDX-License-Identifier: AGPL-3.0-only

(() => {
  const host = document.getElementById('editor-blocks');
  if (!host) return;
  const printMedia = matchMedia('print');
  let frame = 0, printing = printMedia.matches, awakeCache = null, editsDirty = true;
  const candidateSelector = 'p[data-md-hyphens="auto"],p[data-md-lines],p[data-md-hanging="on"],p[data-rapier-typography]';
  const options = {subtree: true, childList: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'style', 'lang', 'dir', 'data-md-layout', 'data-md-align', 'data-md-hyphens', 'data-md-lines', 'data-md-caps', 'data-md-hanging']};
  const isSleepingNode = node => !node || node._rapierUnrendered === true ||
    Boolean(node.classList && (node.classList.contains('block-sleep-group') || node.classList.contains('block-wrapper--dormant')));
  function awakeNodes() {
    if (awakeCache) return awakeCache;
    const edits = [], paragraphs = [];
    const children = host.children;
    if (children && typeof children.length === 'number') {
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (isSleepingNode(child)) continue;
        if (child.classList?.contains('block-edit')) edits.push(child);
        else if (child.getElementsByClassName) {
          for (const edit of child.getElementsByClassName('block-edit')) edits.push(edit);
        } else if (child.querySelectorAll) {
          for (const edit of child.querySelectorAll('.block-edit')) edits.push(edit);
        }
        if (child.matches?.(candidateSelector)) paragraphs.push(child);
        else if (child.getElementsByTagName) {
          for (const p of child.getElementsByTagName('p')) if (!isSleepingNode(p) && p.matches?.(candidateSelector)) paragraphs.push(p);
        } else if (child.querySelectorAll) {
          for (const p of child.querySelectorAll(candidateSelector)) if (!isSleepingNode(p)) paragraphs.push(p);
        }
      }
    }
    awakeCache = {edits, paragraphs};
    return awakeCache;
  }
  const invalidateAndSchedule = () => { awakeCache = null; editsDirty = true; schedule(); };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      const edit = (record.target.nodeType === 1 ? record.target : record.target.parentElement)?.closest('.block-edit');
      if (!edit || record.type !== 'characterData') { invalidateAndSchedule(); return; }
    }
  });
  function setEdits() {
    if (!editsDirty || printing || document.documentElement.dataset.layout === 'plain') return;
    editsDirty = false;
    for (const edit of awakeNodes().edits) globalThis.RapierTypography.apply(edit, {all: true, editing: true});
  }
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      observer.disconnect();
      try {
        if (printing || document.documentElement.dataset.layout === 'plain') globalThis.RapierTypography.clear(host);
        else {
          const awake = awakeNodes();
          setEdits();
          if (awake.paragraphs.length && globalThis.RapierTypography.apply(host, {list: awake.paragraphs}).pending) schedule();
        }
      } finally { observer.observe(host, options); }
    });
  }
  observer.observe(host, options);
  for (const event of ['copy','cut']) document.addEventListener(event, () => {
    observer.disconnect();
    try { if (globalThis.RapierTypography.clearSelection(host)) schedule(); }
    finally { observer.observe(host, options); }
  }, true);
  new MutationObserver(schedule).observe(document.documentElement, {attributes: true,
    attributeFilter: ['data-layout', 'data-font', 'data-size', 'style']});
  new ResizeObserver(schedule).observe(host);
  for (const event of ['loading', 'loadingdone', 'loadingerror']) document.fonts?.addEventListener(event, () => {
    globalThis.RapierTypography.invalidateFonts(document); schedule();
  });
  document.fonts?.ready.then(schedule);
  window.addEventListener('resize', schedule, {passive: true});
  function onScroll(event) {
    if (printing || host.hidden || document.documentElement.dataset.layout === 'plain') return;
    const target = event?.target;
    if (target && target !== document && target !== window && typeof target.contains === 'function' && !target.contains(host)) return;
    schedule();
  }
  window.addEventListener('scroll', onScroll, {passive: true, capture: true});
  host.addEventListener('focusout', invalidateAndSchedule);
  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(frame); frame = 0; globalThis.RapierTypography.retire(host);
  });
  printMedia.addEventListener('change', () => { printing = printMedia.matches; schedule(); });
  window.addEventListener('beforeprint', () => {
    printing = true; cancelAnimationFrame(frame); frame = 0; observer.disconnect();
    try { globalThis.RapierTypography.clear(host); }
    finally { observer.observe(host, options); }
  });
  window.addEventListener('afterprint', () => { printing = printMedia.matches; schedule(); });
  window.addEventListener('pageshow', schedule);
  schedule();
})();
