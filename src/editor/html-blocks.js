(() => {
  const blocks = globalThis.RapierRenderMarkdown;
  blocks.mountHtmlBlocks(document, {identity: () => rapier.identity.authority, source: () => _rapierSourceText(), notice: message => showToast(message, 'info'),
    ready: () => document.body.classList.contains('rapier-first-ready')});
  let selected = null;
  document.addEventListener('pointerdown', event => {
    if (!event.isTrusted) return;
    const image = event.target.closest?.('img[data-rapier-html]');
    if (image) selected = image;
    else if (event.target.closest?.('#editor-blocks')) selected = null;
  }, true);
  globalThis.RapierHtmlSelection = () => {
    if (!selected?.isConnected) return null;
    const wrapper = selected.closest('.block-wrapper');
    const block = wrapper && rapier.document.blocks.find(row => row.id === Number(wrapper.dataset.blockId));
    const span = block && _rapierExcerptCanonicalBlockSpans().get(block.id);
    return span ? {start: span.start, end: span.start + block.raw.length} : null;
  };
})();

function _rapierHtmlTableCells(raw) {
	const source = String(raw || '');
	if (rapier.document.docKind !== 'markdown' || !/^ {0,3}<table[\s>]/i.test(source)) return null;
	const known = _rapierHtmlTableCells.known ||= new Map();
	if (known.has(source)) return known.get(source);
	const cells = [], open = [], tag = /<!--[\s\S]*?-->|<(\/?)([a-z][^\s\/>]*)(?:"[^"]*"|'[^']*'|[^"'>])*>/gi;
	const shut = at => { const cell = open.at(-1); if (cell) cell.end = at; if (open.length) open[open.length - 1] = null; };
	let plain = true;
	for (let found; (found = tag.exec(source));) {
		const name = String(found[2] || '').toLowerCase(), closes = !!found[1];
		if (/^(?:script|style|textarea|title|xmp|template|noscript|iframe|noembed|noframes|plaintext|select|svg|math)$/.test(name)) plain = false;
		else if (name === 'table') { if (closes) { shut(found.index); open.pop(); } else open.push(null); }
		else if (/^(?:td|th|tr|thead|tbody|tfoot|caption|colgroup|col)$/.test(name)) {
			shut(found.index);
			if (!closes && /^(?:t[dh]|caption)$/.test(name) && open.length) cells.push(open[open.length - 1] = {start: tag.lastIndex, end: -1});
		}
	}
	let spans = null;
	const blocks = plain && cells.length && cells.every(cell => cell.end >= 0) ? md.parse(source, {}) : [];
	if (blocks.length === 1 && blocks[0].type === 'html_block') {
		let marked = '', from = 0;
		for (const [at, mark] of cells.flatMap((cell, index) => [[cell.start, '<!--' + index + '-->'], [cell.end, '<!--/' + index + '-->']]).sort((a, b) => a[0] - b[0])) {
			marked += source.slice(from, at) + mark; from = at;
		}
		const read = new DOMParser().parseFromString(marked + source.slice(from), 'text/html').body;
		const seen = Array.from(read.querySelectorAll('td, th, caption')), table = read.firstElementChild;
		const shown = _rapierRenderModule('render-sanitize').sanitizeRapierFragment(source, 'source');
		if (read.children.length === 1 && table.tagName === 'TABLE' && read.textContent.trim() === table.textContent.trim() &&
			seen.length === cells.length && shown.querySelectorAll('td, th, caption').length === cells.length &&
			seen.every((cell, index) => cell.firstChild?.data === String(index) && cell.lastChild.data === '/' + index)) spans = cells;
	}
	if (known.size > 7) known.delete(known.keys().next().value);
	known.set(source, spans);
	return spans;
}
function _rapierHtmlTableMend(editDiv, block, wrapper) {
	const spans = _rapierHtmlTableCells(block.raw), places = () => Array.from(editDiv.querySelectorAll('td, th, caption')), cells = spans && places();
	if (!spans) return;
	const outside = document.createTreeWalker(editDiv.querySelector('table') || editDiv, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
		node => /^(?:T[DH]|CAPTION)$/.test(node.nodeName) ? NodeFilter.FILTER_REJECT : node.nodeType === Node.TEXT_NODE && /[^\s\u200b\ufeff]/.test(node.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP);
	if (cells.length === spans.length && !outside.nextNode()) return;
	const at = cells.indexOf(_nodeAsElement(window.getSelection()?.anchorNode)?.closest('td, th, caption'));
	_writeBlockDOM(wrapper, block, {writeEdit: true});
	_setCursorCharOffset(places()[Math.max(0, Math.min(at, spans.length - 1))], 0);
}
function _rapierHtmlCellAt(node) {
	const cell = node && _nodeAsElement(node)?.closest('td, th, caption'), context = cell && _activeBlockEditContext();
	return context && context.editDiv.contains(cell) && _rapierHtmlTableCells(context.block.raw) ? cell : null;
}

function _rapierHtmlSelectedCell() {
	const selection = window.getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	if (range && !range.collapsed && !_nodeInsideActiveEdit(range.startContainer) &&
		_rapierHtmlTableCells(_rapierBoundBlock(_blockWrapperOf(range.startContainer))?.raw)) _rapierOpenSameBlockSelection(range, 'mark');
	return _rapierHtmlCellAt(selection?.anchorNode);
}

const _rapierDocumentObjects = (() => {
  let lastIssues = [];
  const renderer = () => globalThis.RapierRenderMarkdown;
  async function materialize(source, {root = null, signal, strict = false} = {}) {
    const assets = globalThis.RapierImageAssets;
    if (!root) {
      const renderMod = _rapierRenderModule('render-markdown');
      root = typeof renderMod._rapierRenderSemanticRootAsync === 'function'
        ? await renderMod._rapierRenderSemanticRootAsync(source, {docKind: 'markdown'}, {parseWork: true})
        : renderMod._rapierRenderSemanticRoot(source, {docKind: 'markdown'});
      await globalThis.RapierEmbeddedImages.materialize(root, source, null, {compat: false, signal});
    }
    if (!root.querySelector('[data-rapier-html],[data-rapier-animation]')) {
      lastIssues = [];
      return {source, root, issues: [], appended: [], missing: 0};
    }
    const index = assets.documentAssets(source), labels = new Map(), held = new Set(), issues = [];
    const poster = async image => {
      const label = await renderer().objectPosterLabel(image); labels.set(image, label);
      const row = index.assets.get(assets.normalizeLabel(label));
      if (!row || index.duplicateLabels.has?.(assets.normalizeLabel(label)) || row.codec !== 'image/png') return null;
      const match = /^object-poster-v1 (sampled|animation-box|unavailable-box) ([1-9]\d*)x([1-9]\d*)$/.exec(row.title);
      if (!match) return null;
      const {bytes, codec} = assets.decodeDataImageBytes(row.url), size = assets.imageDimensions(bytes, codec);
      if (size.width !== +match[2] || size.height !== +match[3] || size.width * size.height > 1048576) return null;
      held.add(label); return {url: row.url, contour: match[1], width: size.width, height: size.height};
    };
    await renderer().materializeObjects(root, {signal, poster, bestEffort: !strict, issues, document});
    let next = source, missing = 0;
    const appended = [];
    for (const [image, label] of labels) {
      signal?.throwIfAborted();
      if (!image.hasAttribute('data-rapier-animation') && image.dataset.rapierContour !== 'animation-box') continue;
      const url = image.dataset.rapierFirstFrame;
      if (held.has(label)) continue;
      if (!url?.startsWith('data:image/png;base64,') || url.length > 4 * 1024 * 1024) {missing++; continue;}
      if (index.references[assets.normalizeLabel(label)]) throw new Error('An object poster label conflicts with the captured source. The definition is unchanged.');
      const {bytes, codec} = assets.decodeDataImageBytes(url), size = assets.imageDimensions(bytes, codec);
      const contour = image.dataset.rapierContour === 'sampled' ? 'sampled' : 'animation-box';
      const asset = {id: assets.normalizeLabel(label), label, url, title: 'object-poster-v1 ' + contour + ' ' + size.width + 'x' + size.height};
      next = assets.appendAssetText(next, asset, undefined, {preserveLabel: true}).source; appended.push(asset);
    }
    lastIssues = issues;
    return {source: next, root, issues, appended, missing};
  }
  async function posterSplices(before, splices, object, {signal} = {}) {
    if (rapier.document.docKind !== 'markdown') return [];
    let candidate = before, delta = 0, last = 0;
    for (const row of splices.toSorted((a, b) => b.pos - a.pos)) candidate = candidate.slice(0, row.pos) + row.inserted + candidate.slice(row.pos + row.removed.length);
    for (const row of splices) {delta += row.inserted.length - row.removed.length; last = Math.max(last, row.pos + row.removed.length);}
    try {
      const result = await materialize(object, {signal}), assets = globalThis.RapierImageAssets;
      if (result.missing) return null;
      let next = candidate;
      for (const asset of result.appended) if (!assets.documentAssets(next).assets.has(asset.id)) next = assets.appendAssetText(next, asset, undefined, {preserveLabel: true}).source;
      if (next === candidate) return [];
      const row = next.startsWith(candidate) ? {pos: candidate.length, removed: '', inserted: next.slice(candidate.length)}
        : _rapierPrefixSuffixDiff(candidate, next), pos = row.pos - delta;
      return pos >= last ? [{...row, pos}] : null;
    } catch (error) { if (error?.name === 'AbortError') throw error; return null; }
  }
  return {materialize, posterSplices, issues: () => lastIssues.slice()};
})();
