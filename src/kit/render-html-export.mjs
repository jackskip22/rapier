// SPDX-License-Identifier: MIT
import {finish, finishAsync} from './render-work.mjs';
import {sourceForOthers} from '../spec/source-for-others.mjs';
import {freezePublishedInk} from './render-ink.mjs';
import {_rapierArtifactFactoryModules} from './artifact-modules.mjs';

const _RAPIER_SHARED_SOURCE_TYPE = 'text/markdown';
const _RAPIER_SHARED_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/;
const _rapierSharedEncode = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/#/g, '&#35;').replace(/\r/g, '&#13;');
function* _rapierSharedEncodeSteps(text) {
	const parts = [];
	for (let at = 0; at < text.length; at += 16384) { parts.push(_rapierSharedEncode(text.slice(at, at + 16384))); yield; }
	return parts.join('');
}
const RAPIER_SHARE_LONG_CODE_LINES = 40;

export function __rapierCreateHtmlExportRenderer(runtime) {
  const {RapierLedgerCarried, RapierTextCodec, _rapierBuildArtifact, _rapierDataImageDestinationsAsync, _rapierDrawReadSVGRecipe, _rapierDrawShapeProfileFor, _rapierImageDestinations, _rapierLedgerParts, _rapierPrepareInterchangeContext, _rapierSharedSourceHash, document, escapeRapierHtmlText, globalThis} = runtime;
  const md = runtime.md;
async function render(source, options = {}) {
    if (typeof source !== 'string') throw new TypeError('Document source must be a string');
    const filename = options.filename || 'document.md';
    if (typeof filename !== 'string' || !filename || /[\\/\u0000-\u001f\u007f]/.test(filename)) throw new TypeError('Invalid document filename');
    const bom = source.charCodeAt(0) === 0xfeff;
    let canonical = RapierTextCodec.normalizeDocument(source);
    if ((!options.docKind || options.docKind === 'markdown') && runtime.materializeDocumentFonts)
      canonical = await runtime.materializeDocumentFonts(canonical, {parser: md});
    const captured = {canonical, metadata: {filename, docKind: options.docKind || 'markdown', codeLang: options.codeLang || '', bom}, baseName: filename.replace(/\.[^.]*$/, '') || 'document'};
    const written = await _rapierBuildSharedPage(captured);
    return {html: await written.blob.text(), filename: written.filename};
  }

async function _rapierBuildPublishedPage(context) {
	if (typeof context?.canonical !== 'string' || !context.semanticRoot)
		throw new TypeError('Publishing requires a captured document.');
	const current = {...context, ledger: null, carried: 'none', comparisonBase: null};
	return _rapierBuildArtifact({
		kind: 'standalone', scripts: false,
		afterFonts: (root, style) => freezePublishedInk(root, {...style, document, work: current.work,
			spec: globalThis.RapierMarkdownSpec, ink: globalThis.RapierInk, draw: globalThis.RapierInkDraw}),
	}, current);
}

function _rapierAnnotateExportBoxPolygons(root) {
	for (const image of root.querySelectorAll('img[data-rapier-image-layout]')) {
		const layout = globalThis.RapierMarkdownLayout.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
		if (layout?.wrap !== 'box' && layout?.wrap !== 'around') continue;
		const url = image.getAttribute('src') || '';
		if (globalThis.RapierImageAssets.dataImage(url)?.codec !== 'image/svg+xml') continue;
		let text;
		try { text = new TextDecoder('utf-8', { fatal: true }).decode(globalThis.RapierImageAssets.decodeDataImageBytes(url).bytes); }
		catch (_) { continue; }
		let recipe;
		try { recipe = _rapierDrawReadSVGRecipe(text); } catch (_) { continue; }
		if (!recipe) continue;
		const view = recipe.view && recipe.view.w > 0 && recipe.view.h > 0 ? recipe.view : { x: 0, y: 0, w: recipe.canvas.w, h: recipe.canvas.h };
		if (layout.wrap === 'around') {
			try {
				let glyphs = null;
				if (recipe.shapes.some(shape => shape.recognized === 'text' || shape.recognized === 'paint' || shape.label)) {
					const src = image.getAttribute('src') || '';
					const live = [...document.querySelectorAll('#editor-blocks img[data-rapier-markdown-image]')].find(candidate => candidate.getAttribute('src') === src || candidate.currentSrc === src);
					glyphs = live ? globalThis.RapierImageLayout.alphaProfile(live) : null;
				}
				const profile = typeof _rapierDrawShapeProfileFor === 'function' ? _rapierDrawShapeProfileFor(recipe, glyphs) : null;
				const serialized = profile ? globalThis.RapierImageLayout.serializeProfile(profile) : '';
				if (serialized) image.setAttribute('data-rapier-occupancy', serialized);
			} catch (_) {}
			continue;
		}
		const corners = globalThis.RapierDrawEdit?.contentTiltBox(recipe);
		if (!corners || corners.length < 3) continue;
		const normalized = corners.map(([x, y]) => [(x - view.x) / view.w, (y - view.y) / view.h]);
		if (normalized.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) continue;
		const round = value => Math.round(value * 1e6) / 1e6;
		image.setAttribute('data-rapier-box-polygon', normalized.map(([x, y]) => round(x) + ' ' + round(y)).join(' '));
	}
}

function _rapierSharedSourceForms(source, root) { return finish(_rapierSharedSourceFormsSteps(source, root)); }

async function _rapierSharedSourceFormsAsync(source, root, work) {
	const destinations = await _rapierDataImageDestinationsAsync(source, work);
	return finishAsync(_rapierSharedSourceFormsSteps(source, root, destinations), work);
}

function* _rapierSharedSourceFormsSteps(source, root, preparedDestinations = null) {
	const assets = globalThis.RapierImageAssets;
	const destinations = (preparedDestinations || _rapierImageDestinations(source, url => !!assets.dataImage(url))).sort((a, b) => b.start - a.start);
	const byUrl = new Map(), ids = new Map(), labels = new Map();
	for (const node of root.querySelectorAll('[id]')) ids.set(node.id, (ids.get(node.id) || 0) + 1);
	for (const match of source.matchAll(/^ {0,3}\[([^\]\r\n]+)\]:[ \t]*(data:image\/\S+)/gim)) if (!labels.has(match[2])) labels.set(match[2], match[1]);
	for (const image of root.querySelectorAll('img[src^="data:image/" i]')) {
		const url = image.getAttribute('src');
		if (!assets.dataImage(url) || byUrl.has(url)) continue;
		byUrl.set(url, image);
	}
	const carrierEdits = [];
	const used = [], definitions = [];
	for (const row of destinations) {
		yield;
		const image = byUrl.get(row.destination);
		if (!image) continue;
		let id = image.id;
		if (!id || ids.get(id) !== 1 || !_RAPIER_SHARED_ID.test(id)) {
			const label = labels.get(row.destination);
			id = label && _RAPIER_SHARED_ID.test(label) && !ids.has(label) ? label : null;
			for (let number = 1; !id || ids.has(id); number++) id = 'image-' + number;
			image.id = id;
			ids.set(id, 1);
		}
		if (!used.includes(id)) used.push(id);
		if (row.reference && !definitions.includes(row.reference)) definitions.push(row.reference);
		carrierEdits.push({start: row.start, end: row.end, text: '#' + id});
	}
	let carried = '', cursor = source.length;
	for (const edit of carrierEdits) {
		yield;
		carried = edit.text + (yield* _rapierSharedEncodeSteps(source.slice(edit.end, cursor))) + carried;
		cursor = edit.start;
	}
	carried = (yield* _rapierSharedEncodeSteps(source.slice(0, cursor))) + carried;
	return { resolved: source, carried, ids: used, definitions };
}

async function _rapierSharedSourceCarrier(context, root) {
	const history = !!context.ledger && ['history', 'authorship'].includes(context.carried), bare = !history && (context.metadata.docKind || 'markdown') === 'markdown';
	const source = (context.metadata.bom ? '\uFEFF' : '') + (bare ? sourceForOthers(context.canonical) : context.canonical);
	const forms = context.work ? await _rapierSharedSourceFormsAsync(source, root, context.work)
		: _rapierSharedSourceForms(source, root);
	const esc = escapeRapierHtmlText;
	return '<script type="' + _RAPIER_SHARED_SOURCE_TYPE + '" data-filename="' + esc(context.metadata.filename) +
		'" data-kind="' + esc(context.metadata.docKind) + '" data-sha256="' + await _rapierSharedSourceHash(forms.resolved, context.work) +
		'"' + (forms.ids.length ? ' data-images="' + forms.ids.join(' ') + '"' : '') +
		(forms.definitions.length ? ' data-image-definitions="' + forms.definitions.map(encodeURIComponent).join(' ') + '"' : '') + '>\n' +
		forms.carried + '\n</script>\n' +
		(RapierLedgerCarried ? RapierLedgerCarried.writeParts(forms.resolved, _rapierLedgerParts(forms.resolved, context.ledger, context.carried)) +
			(history ? RapierLedgerCarried.writeBase(forms.resolved, context.comparisonBase) : '') : '');
}

function _rapierShareCapLongCodeBlocks(root) { return finish(_rapierShareCapLongCodeBlocksSteps(root)); }

function* _rapierShareCapLongCodeBlocksSteps(root) {
	for (const pre of root.querySelectorAll('pre')) { yield;
		const code = pre.querySelector(':scope > code') || pre;
		const text = String(code.textContent || '').replace(/\n$/, '');
		const lineCount = text === '' ? 0 : text.split('\n').length;
		if (lineCount <= RAPIER_SHARE_LONG_CODE_LINES) continue;
		pre.setAttribute('data-rapier-code-lines', String(lineCount));
		const note = document.createElement('span');
		note.className = 'rapier-code-lines-note';
		note.setAttribute('contenteditable', 'false');
		note.textContent = lineCount + ' lines';
		pre.appendChild(note);
	}
}

async function _rapierBuildSharedPage(captured) {
	const context = await _rapierPrepareInterchangeContext({kind: 'share', work: captured?.work}, captured);
	const artifact = await _rapierBuildArtifact({kind: 'standalone'}, context);
	const blob = captured?.work && typeof globalThis._rapierTextBlobAsync === 'function'
		? await globalThis._rapierTextBlobAsync(artifact.html, 'text/html;charset=utf-8', captured.work)
		: new Blob([artifact.html], {type: 'text/html;charset=utf-8'});
	return {blob, filename: context.baseName + '.html'};
}

function _rapierProjectArtifactLayout(root, metadata, geometry, preparation, typography) {
  if (!root || !metadata || !geometry || !preparation) return null;
  const doc = root.ownerDocument, view = doc.defaultView;
  const styles = new Map(), spacers = [], profiles = new WeakMap();
  const prepared = preparation.createPreparationScope(doc);
  const css = node => view.getComputedStyle(node);
  const box = node => node.getBoundingClientRect();
  const pixels = value => (Number.isFinite(value) ? Math.round(value * 100) / 100 : 0) + 'px';
  let scheduled = 0, busy = false, stopped = false, printing = false, lastWidth = -1;

  function style(node, values) {
    if (!styles.has(node)) styles.set(node, node.getAttribute('style'));
    for (const [key, value] of Object.entries(values)) node.style.setProperty(key, value);
  }

  function restore() {
    flow.clear();
    for (const [node, value] of styles) {
      if (value === null) node.removeAttribute('style');
      else node.setAttribute('style', value);
    }
    styles.clear();
    for (const spacer of spacers) spacer.remove();
    spacers.length = 0;
  }

  const flow = geometry.createFlow({style, page: () => ({left: 0, top: box(root).top}), prepare: (paragraph, items, options) => prepared.prepare(paragraph, items, options), model: geometry, floorOf: metadata.wrapColumnFloor,
    fit: {set: (words, rows) => typography?.fitRows(words, rows), leave: words => typography?.leaveRows(words)}});

  function profile(image, layout) {
    if (layout.wrap === 'around' && image.dataset?.rapierContour?.endsWith('-box')) return null;
    const src = image.currentSrc || image.getAttribute('src') || '', rotateRad = (layout.rotate || 0) * Math.PI / 180;
    const cached = profiles.get(image);
    if (cached?.src === src && cached.width === image.naturalWidth && cached.height === image.naturalHeight &&
        cached.wrap === layout.wrap && cached.angle === rotateRad) return cached.profile;
    let value;
    if (layout.wrap === 'box') {
      value = boxProfile(image);
      if (!value && rotateRad) value = geometry.rasterTiltProfile(image.naturalWidth, image.naturalHeight, rotateRad);
    } else if (layout.wrap === 'beside') {
      value = rotateRad ? geometry.rasterTiltProfile(image.naturalWidth, image.naturalHeight, rotateRad) : null;
    } else {
      const occupancy = typeof geometry.parseProfile === 'function' && geometry.parseProfile(image.getAttribute('data-rapier-occupancy'));
      value = occupancy || geometry.alphaProfile(image);
      if (!occupancy && rotateRad && value) value = geometry.rotatedRasterAlpha(value, image.naturalWidth, image.naturalHeight, rotateRad) || value;
    }
    profiles.set(image, {src, width: image.naturalWidth, height: image.naturalHeight, wrap: layout.wrap, angle: rotateRad, profile: value});
    return value;
  }

  function boxProfile(image) {
    const raw = image.getAttribute('data-rapier-box-polygon');
    if (!raw) return null;
    const numbers = raw.trim().split(/\s+/).map(Number);
    if (numbers.length < 6 || numbers.length % 2 || numbers.some(value => !Number.isFinite(value))) return null;
    const corners = [];
    for (let index = 0; index < numbers.length; index += 2) corners.push([numbers[index], numbers[index + 1]]);
    return geometry.polygonProfile(corners);
  }

  function syncInlineRotatedPictures(exclude) {
    for (const image of root.querySelectorAll('img[data-rapier-image-layout]')) {
      if (exclude.has(image) || !image.complete || !image.naturalWidth || !image.naturalHeight) continue;
      const layout = metadata.parseLayoutAttribute(image.getAttribute('data-rapier-image-layout'));
      if (!layout?.rotate || !!layout.wrap) continue;
      const width = image.offsetWidth, height = image.offsetHeight;
      if (!(width > 0 && height > 0)) continue;
      const paragraph = image.closest('p');
      const alone = !!paragraph && imageOnly(paragraph, image);
      const baseLeft = parseFloat(css(image).marginLeft) || 0;
      const rotated = geometry.rotatedBoundsRad(width, height, layout.rotate * Math.PI / 180);
      const dx = (rotated.width - width) / 2, dy = (rotated.height - height) / 2;
      const values = {transform: `rotate(${layout.rotate}deg)`, 'transform-origin': '50% 50%',
        'margin-left': pixels(baseLeft + dx), 'margin-right': pixels(dx)};
      if (alone) { values.display = 'block'; values['margin-top'] = pixels(dy); values['margin-bottom'] = pixels(dy); }
      style(image, values);
    }
  }

  function clearTo(element, bottom, origin) {
    for (let pass = 0; pass < 3; pass++) {
      const distance = bottom - (box(element).top - origin);
      if (Math.abs(distance) <= 0.5) return;
      style(element, {'margin-top': pixels(Math.max(0, (parseFloat(css(element).marginTop) || 0) + distance))});
    }
  }

  const imageOnly = geometry.imageOnly;

  function neighbourKind(element) {
    if (metadata.wrapTextBlock(element)) return 'prose';
    const image = element.tagName === 'P' ? element.querySelector('img') : null;
    if (image && imageOnly(element, image)) return 'picture';
    if (element.tagName === 'P' && !element.textContent.trim() && !image) return 'metadata';
    return null;
  }

  const wraps = element => /^(P|H[1-6])$/.test(element.tagName) || /^(UL|OL|BLOCKQUOTE|DETAILS|DL)$/.test(element.tagName) && !element.querySelector('table, pre, figure, img, .math-rendered');

  function reflow() {
    if (stopped || busy) return;
    busy = true;
    try {
      restore();

      if (!root.isConnected || printing || view.matchMedia?.('print').matches) return;
      const children = [...root.children].filter(element => !element.hasAttribute('data-rapier-html-preview'));
      if (children.length > 8192) return;
      const outOfFlow = value => value?.wrap === 'behind' || value?.wrap === 'front';
      const origin = box(root).top, obstacles = [], anchors = new Map(), wrapped = new Set(), placed = [], positionedImages = new Set();
      for (const element of children) {
        const layout = metadata.parseLayoutAttribute(element.getAttribute('data-md-layout'));
        const image = !!layout?.wrap && element.tagName === 'P'
          ? element.querySelector('img[data-rapier-image-layout]') : null;
        if (!image?.complete || !image.naturalWidth || !image.naturalHeight || !imageOnly(element, image)) continue;

        const owner = metadata.wrapNeighbour(element, neighbourKind);
        const computed = owner && css(owner);
        if (!owner || computed.writingMode !== 'horizontal-tb' || computed.transform !== 'none') continue;
        if (wrapped.size === 1024) { restore(); return; }
        const records = anchors.get(owner) || [];
        records.push({element, image, layout, width: box(image).width}); anchors.set(owner, records); wrapped.add(element); positionedImages.add(image);
        style(element, {position: 'relative', height: '0', 'min-height': '0', 'margin-top': '0', 'margin-bottom': '0', 'padding-top': '0', 'padding-bottom': '0', 'line-height': '0'});
        style(image, {position: 'absolute', margin: '0'});
      }
      syncInlineRotatedPictures(positionedImages);
      const lines = new Map(anchors.size ? children.filter(element => !wrapped.has(element) && /^(UL|OL|BLOCKQUOTE|DL|DETAILS)$/.test(element.tagName) && wraps(element)).map(element => [element, geometry.edgeLines(element)]) : []);
      let group = null;
      for (const element of children) {
        if (wrapped.has(element)) continue;
        const bounds = box(element), from = obstacles.length;
        if (group && bounds.top - origin >= group.end) group = null;
        if (!bounds.width || !bounds.height) continue;
        const computed = css(element), side = name => (parseFloat(computed['padding' + name]) || 0) + (parseFloat(computed['border' + name + 'Width']) || 0);
        const insets = {left: side('Left'), top: side('Top'), right: side('Right')}, inset = insets.left, width = bounds.width - inset - insets.right;

        for (const {element: source, image, layout, width: imageWidth} of anchors.get(element) || []) {
          const lines = layout.lines != null ? geometry.lineMetrics(element) : null;
          const unrotated = geometry.imageBox(width, image.naturalWidth, image.naturalHeight, layout, layout.wrap === 'inside' ? image.naturalWidth : imageWidth, lines);
          if (!unrotated) { restore(); return; }
          if (image.hasAttribute('data-rapier-html')) {
            const attrs = JSON.parse(decodeURIComponent(image.getAttribute('data-rapier-html'))).attrs;
            const line = parseFloat(computed.lineHeight) || (parseFloat(computed.fontSize) || 16) * 1.6;
            unrotated.height = metadata.objectHeight(unrotated.width, Number(image.dataset.rapierNaturalHeight) || box(image).height, attrs, line);
          }
          const rasterRad = (layout.rotate || 0) * Math.PI / 180;
          const fit = geometry.rasterReserved(width, unrotated, rasterRad);
          if (!fit) { restore(); return; }
          const rectangle = fit.reserved, visualDeltaX = fit.visualDeltaX, visualDeltaY = fit.visualDeltaY;
          const left = bounds.left + inset + rectangle.x;
          const em = parseFloat(computed.fontSize) || 16;
          const topInset = (parseFloat(computed.paddingTop) || 0) + (parseFloat(computed.borderTopWidth) || 0);
          const height = Math.max(0, bounds.height - topInset - (parseFloat(computed.paddingBottom) || 0) - (parseFloat(computed.borderBottomWidth) || 0));
          let y = bounds.top - origin + topInset + geometry.linesTop(layout, lines) + Math.min(layout.y || 0, height / em) * em;
          const scale = geometry.frameScale(image), room = 10 * scale;
          if (!outOfFlow(layout)) {
            for (const obstacle of [...obstacles].sort((left, right) => left.y - right.y)) {
              if (obstacle.x < left + rectangle.width + room && obstacle.x + obstacle.width > left - room &&
                  obstacle.y + obstacle.height > y - room && obstacle.y < y + rectangle.height + room)
                y = obstacle.y + obstacle.height + room;
            }
            let slices = geometry.pictureSlices(profile(image, layout), left, y, rectangle.width, rectangle.height, scale);
            if (layout.wrap === 'beside') slices = geometry.besideSlices(slices, bounds.left + inset, bounds.left + inset + width, left, rectangle.width);
            if (layout.wrap === 'inside') slices = geometry.insideSlices(slices, bounds.left + inset, bounds.left + inset + width, left, y, rectangle.width, rectangle.height, scale, em * 5);
            obstacles.push(...geometry.linesSlices(slices, layout, lines, y, rectangle.height));
          }
          placed.push({source, image, rectangle, left, y, wrap: layout.wrap,
            visualLeft: left + visualDeltaX, visualTop: y + visualDeltaY, visualWidth: fit.fit.width, visualHeight: fit.fit.height,
            rotateDeg: layout.rotate || 0});
        }
        const added = obstacles.slice(from), words = wraps(element) && width > 0 ? element : null, top = bounds.top - origin, em = parseFloat(computed.fontSize) || 16;
        if (!group && !added.length) continue;
        if (!group) {
          let host = element, column = {left: bounds.left + inset, top: top + insets.top, width};
          if (element.tagName === 'DETAILS') {
            host = doc.createElement('div'); host.setAttribute('aria-hidden', 'true'); element.before(host); spacers.push(host);
            column = {left: bounds.left, top: box(host).top - origin, width: bounds.width};
          }
          group = flow.open(host, column, em);
        }
        if (added.length) flow.add(group, added);
        flow.lay(group, {element, box: element, words, top, left: bounds.left + inset, width, insets, em, holds: anchors.has(element), drawn: () => [box(element)], push: below => clearTo(element, below, origin)});
      }
      for (const [element, starts] of lines) if (flow.groupOf(element)) flow.moveMarks(element, starts);
      for (const {source, image, rectangle, left, y, wrap, visualLeft, visualTop, visualWidth, visualHeight, rotateDeg} of placed) {
        const anchor = box(source);
        style(image, {position: 'absolute', left: pixels((visualLeft ?? left) - anchor.left), top: pixels((visualTop ?? y) - (anchor.top - origin)),
          width: pixels(visualWidth ?? rectangle.width), height: pixels(visualHeight ?? rectangle.height), 'max-width': 'none', margin: '0',
          transform: rotateDeg ? `rotate(${rotateDeg}deg)` : 'none', 'transform-origin': '50% 50%',
          ...(wrap === 'behind' || wrap === 'inside' ? {'z-index': '-1'} : {})});
      }
      if (obstacles.length) {
        const end = Math.max(...obstacles.map(obstacle => obstacle.y + obstacle.height));
        const bottom = box(root).bottom - origin - (parseFloat(css(root).paddingBottom) || 0);
        if (end > bottom) {
          const tail = doc.createElement('div');
          tail.setAttribute('aria-hidden', 'true'); tail.style.height = pixels(end - bottom);
          root.append(tail); spacers.push(tail);
        }
      }
    } catch (_) { restore(); }
    finally { busy = false; }
  }

  function schedule() {
    if (scheduled || stopped) return;
    scheduled = view.requestAnimationFrame(() => { scheduled = 0; reflow(); });
  }

  function beforePrint() { printing = true; restore(); }
  function afterPrint() { printing = false; schedule(); }
  function fontChanged() { prepared.invalidateFonts(); flow.fonts(); schedule(); }

  const observer = typeof view.ResizeObserver === 'function' ? new view.ResizeObserver(() => {
    const width = root.clientWidth;
    if (width !== lastWidth) { lastWidth = width; schedule(); }
  }) : null;
  observer?.observe(root);
  root.addEventListener('load', schedule, true);
  root.addEventListener('error', schedule, true);
  root.addEventListener('rapier-html-resize', schedule);
  root.addEventListener('toggle', schedule, true);
  view.addEventListener('resize', schedule);
  view.addEventListener('pageshow', schedule);
  view.addEventListener('beforeprint', beforePrint);
  view.addEventListener('afterprint', afterPrint);
  for (const event of ['loading', 'loadingdone', 'loadingerror']) doc.fonts?.addEventListener?.(event, fontChanged);
  const scheme = view.matchMedia?.('(prefers-color-scheme: dark)'); scheme?.addEventListener('change', schedule);
  Promise.resolve(doc.fonts?.ready).then(schedule, schedule);
  schedule();
  return Object.freeze({reflow, destroy({documentChanged = false} = {}) {
    stopped = true;
    if (scheduled) view.cancelAnimationFrame(scheduled);
    observer?.disconnect(); restore(); prepared.retire({documentChanged});
    root.removeEventListener('load', schedule, true);
    root.removeEventListener('error', schedule, true);
    root.removeEventListener('rapier-html-resize', schedule);
    root.removeEventListener('toggle', schedule, true);
    view.removeEventListener('resize', schedule);
    view.removeEventListener('pageshow', schedule);
    view.removeEventListener('beforeprint', beforePrint);
    view.removeEventListener('afterprint', afterPrint);
    for (const event of ['loading', 'loadingdone', 'loadingerror']) doc.fonts?.removeEventListener?.(event, fontChanged);
    scheme?.removeEventListener('change', schedule);
  }});
}

function _rapierArtifactInkScript(root, nonce = '') {
  const dependencies = globalThis.RapierArtifactLayoutDependencies;
  if (!dependencies?.factories || !dependencies.groups?.ink || !root.querySelector('span.rapier-ink-mark[data-rapier-ink]')) return '';
  const script = '/* Rapier export ink: the marks drawn from their own words. SPDX-License-Identifier: AGPL-3.0-only */\n' +
    '/* ' + dependencies.inkLicense + '\n*/\n' +
    '(() => {\nconst modules = {};\n' + _rapierArtifactFactoryModules(dependencies, 'ink') +
    '\nmodules["layout/ink-draw.mjs"].watchInk(document.querySelector("main.rapier-page"), modules["spec/md-marks.mjs"], modules["spec/ink.mjs"]);\n})();';
  return '<script' + (nonce ? ' nonce="' + nonce + '"' : '') + '>\n' + script.replace(/<\/script/gi, '<\\/script') + '\n</script>';
}

  function _rapierProjectArtifactLayoutSource() {
    return _rapierProjectArtifactLayout.toString();
  }

  return {
    render,
    _rapierBuildPublishedPage,
    _rapierAnnotateExportBoxPolygons,
    _rapierSharedSourceForms,
    _rapierSharedSourceFormsAsync,
    _rapierSharedSourceFormsSteps,
    _rapierSharedSourceCarrier,
    _rapierShareCapLongCodeBlocks,
    _rapierShareCapLongCodeBlocksSteps,
    _rapierBuildSharedPage,
    _rapierProjectArtifactLayout,
    _rapierProjectArtifactLayoutSource,
    _rapierArtifactInkScript,
  };
}
export const createHtmlExportRenderer = __rapierCreateHtmlExportRenderer;
