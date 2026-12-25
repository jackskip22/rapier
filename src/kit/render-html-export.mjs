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

function _rapierProjectArtifactLayout(root, metadata, geometry, preparation) {
  if (!root || !metadata || !geometry || !preparation) return null;
  const doc = root.ownerDocument, view = doc.defaultView;
  const styles = new Map(), originals = new Map(), spacers = [], floats = [], steps = [], profiles = new WeakMap();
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
    for (const [paragraph, nodes] of originals) paragraph.replaceChildren(...nodes);
    originals.clear();
    for (const [node, value] of styles) {
      if (value === null) node.removeAttribute('style');
      else node.setAttribute('style', value);
    }
    styles.clear();
    for (const spacer of spacers) spacer.remove();
    spacers.length = 0;
    for (const float of floats) float.remove();
    floats.length = 0;
    for (const item of steps) item.removeAttribute('data-rapier-wrap-step');
    steps.length = 0;
  }

  function prepare(paragraph) {
    const refuse = () => { prepared.forget(paragraph); return null; };
    if (!/^(P|H[1-6])$/.test(paragraph.tagName) || !paragraph.textContent.trim() || paragraph.textContent.length > 8192 ||
        [...paragraph.querySelectorAll('[id]')].some(element => /^[\s\u00ad\u200b]*$/u.test(element.textContent)) ||
        paragraph.querySelector('img,svg,math,br,input,button,iframe,canvas,.math-rendered')) return refuse();
    const computed = css(paragraph);
    const language = paragraph.closest('[lang]')?.getAttribute('lang') || '';
    for (let parent = paragraph; parent; parent = parent.parentElement) {
      const inherited = css(parent);
      if (parent.style.textWrapStyle === 'pretty' || inherited.transform !== 'none' ||
          !['1', 'normal'].includes(inherited.zoom)) return refuse();
    }
    if (computed.textAlign === 'justify' || computed.textWrapStyle === 'balance' ||
        !preparation.supportsRichStyle(computed, language) || computed.whiteSpace !== 'normal' ||
        computed.transform !== 'none' ||
        ['::before', '::after'].some(pseudo => !['none', 'normal'].includes(view.getComputedStyle(paragraph, pseudo).content)) ||
        ['paddingLeft', 'paddingRight', 'paddingTop', 'borderLeftWidth', 'borderRightWidth', 'borderTopWidth']
          .some(key => parseFloat(computed[key]) > 0)) return refuse();
    const runs = [], items = [], walker = doc.createTreeWalker(paragraph, 4);
    for (let node; (node = walker.nextNode());) {
      if (runs.length === 192) return refuse();
      const parents = [];
      for (let parent = node.parentElement; parent !== paragraph; parent = parent.parentElement) {
        if (!parent || !/^(A|SPAN|EM|I|STRONG|B|DEL|S|MARK|CODE|KBD|SAMP|U|INS|ABBR|SUP|SUB)$/.test(parent.tagName) ||
            parent.hidden || parent.getAttribute('aria-hidden') === 'true' ||
            parent.style.textWrapStyle === 'pretty' ||
            parent.hasAttribute('lang') && parent.getAttribute('lang').toLowerCase() !== (language || '').toLowerCase()) return refuse();
        const parentStyle = css(parent);
        if (!preparation.supportsRichStyle(parentStyle, language) || parentStyle.display !== 'inline' ||
            parentStyle.cssFloat !== 'none' || !['static', 'relative'].includes(parentStyle.position) ||
            parentStyle.transform !== 'none' || !['1', 'normal'].includes(parentStyle.zoom) ||
            ['::before', '::after'].some(pseudo => !['none', 'normal'].includes(view.getComputedStyle(parent, pseudo).content))) return refuse();
        if (!/^(CODE|KBD|SAMP)$/.test(parent.tagName) &&
            ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'marginLeft', 'marginRight']
              .some(key => Math.abs(parseFloat(parentStyle[key]) || 0) > .01)) return refuse();
        parents.unshift(parent);
      }
      const computedRun = css(node.parentElement);
      if (!preparation.supportsRichStyle(computedRun, language) ||
          computedRun.whiteSpace !== computed.whiteSpace && computedRun.whiteSpace !== 'nowrap') return refuse();
      const font = `${computedRun.fontStyle} ${computedRun.fontWeight} ${computedRun.fontSize} ${computedRun.fontFamily}`;
      const letterSpacing = parseFloat(computedRun.letterSpacing) || 0;
      const boxed = parents.some(parent => /^(CODE|KBD|SAMP)$/.test(parent.tagName));
      if (boxed && (!/^(CODE|KBD|SAMP)$/.test(node.parentElement.tagName) || node.parentElement.childNodes.length !== 1)) return refuse();
      const extraWidth = boxed ? ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth', 'marginLeft', 'marginRight']
        .reduce((width, key) => width + (parseFloat(computedRun[key]) || 0), 0) : 0;
      runs.push({parents, raw: node.data, font, letterSpacing,
        directions: parents.map(parent => parent.getAttribute('dir') === 'auto' ? css(parent).direction : null)});
      items.push({text: node.data, font, letterSpacing,
        break: computedRun.whiteSpace === 'nowrap' || parents.some(parent => parent.hasAttribute('data-rapier-source')) ? 'never' : 'normal', extraWidth});
    }
    if (!runs.length) return refuse();
    const options = {whiteSpace: computed.whiteSpace, wordBreak: computed.wordBreak, language};
    const flow = prepared.prepare(paragraph, items, options);
    if (!flow) return refuse();
    const fontSize = parseFloat(computed.fontSize) || 16;
    return {paragraph, runs, flow, whiteSpace: computed.whiteSpace, direction: computed.direction,
      align: computed.textAlign, fontSize, lineHeight: parseFloat(computed.lineHeight) || fontSize * 1.65,
      balance: 0};
  }

  let inkIds = 0;
  function fragmentNode(record, fragment, idsKept) {
    const run = record.runs[fragment.itemIndex], mapped = geometry.mapFragment(run, fragment, {whiteSpace: record.whiteSpace});
    if (!mapped) return null;
    const kept = run.parents.length ? mapped.text.replace(/[ \t\n\r\f]+$/, '') : mapped.text;
    const split = kept && kept.length < mapped.text.length;
    let child = doc.createTextNode(split ? kept : mapped.text);
    for (let index = run.parents.length - 1; index >= 0; index--) {
      const shell = run.parents[index].cloneNode(false);
      if (shell.id) { if (idsKept.has(run.parents[index])) shell.removeAttribute('id'); else idsKept.add(run.parents[index]); }
      if (run.directions[index]) shell.setAttribute('dir', run.directions[index]);
      shell.append(child); child = shell;
    }
    if (!split) return child;
    const pair = doc.createDocumentFragment();
    pair.append(child, doc.createTextNode(mapped.text.slice(kept.length)));
    return pair;
  }

  function project(record, width, top, obstacles) {
    if (!prepared.current(record.flow)) return false;
    const plan = geometry.flowLines(record.flow, width, top, obstacles, record.lineHeight,
      metadata.wrapColumnFloor(record.fontSize), record.direction, record.balance, record.align);
    if (!plan) return false;
    const output = doc.createDocumentFragment();
    const idsKept = new Set();
    for (const run of record.runs) for (const parent of run.parents)
      if (parent.matches?.('span.rapier-ink-mark[data-rapier-ink]') && !parent.hasAttribute('data-rapier-ink-id')) parent.setAttribute('data-rapier-ink-id', String(++inkIds));
    let previous = null;
    for (const line of plan.lines) {
      const element = doc.createElement('span');
      element.style.cssText = `display:block;position:absolute;left:${pixels(line.x)};top:${pixels(line.y)};width:${pixels(line.width)};height:${pixels(record.lineHeight)};white-space:pre;direction:${record.direction}`;
      element.style.textAlign = ['left', 'center', 'right', 'start', 'end'].includes(record.align)
        ? record.align : record.direction === 'rtl' ? 'right' : 'left';
      for (const fragment of line.fragments) {
        const child = fragmentNode(record, fragment, idsKept);
        if (!child) return false;
        if (hasGap(record, previous, fragment)) {
          const gap = doc.createElement('span');
          const gapRun = record.runs[fragment.gapItemIndex];
          if (!gapRun && fragment.gapBefore !== 0) return false;
          gap.style.cssText = 'display:inline-block;width:' + pixels(fragment.gapBefore);
          if (gapRun) { gap.style.font = gapRun.font; gap.style.letterSpacing = pixels(gapRun.letterSpacing); }
          gap.textContent = ' '; element.append(gap);
        }
        element.append(child); previous = fragment;
      }
      output.append(element);
    }
    if (!prepared.current(record.flow)) return false;
    originals.set(record.paragraph, [...record.paragraph.childNodes]);
    record.paragraph.replaceChildren(output);
    style(record.paragraph, {position: 'relative', height: pixels(plan.height), 'min-height': '0'});
    return true;
  }

  function hasGap(record, previous, current) {
    if (!previous) return false;
    let found = false;
    for (let index = previous.itemIndex; index <= current.itemIndex; index++) {
      const run = record.runs[index];
      if (!run) return false;
      const start = index === previous.itemIndex ? previous.sourceEnd : 0;
      const end = index === current.itemIndex ? current.sourceStart : run.raw.length;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > run.raw.length) return false;
      const gap = run.raw.slice(start, end);
      if (gap && !/^[ \t\n\r\f]+$/.test(gap)) return false;
      found ||= !!gap;
    }
    return found;
  }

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
      if (!layout?.rotate || ['around', 'beside', 'box', 'behind', 'front'].includes(layout.wrap)) continue;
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

  const FLOAT_BLOCK = /^(P|H[1-6]|UL|OL|BLOCKQUOTE|DETAILS|SUMMARY|DL)$/;
  function floatAround(element, width, height, top, obstacles) {
    if (!FLOAT_BLOCK.test(element.tagName) || !/^(P|H[1-6])$/.test(element.tagName) && element.querySelector('table, pre, figure, img, .math-rendered')) return false;
    if (element.tagName === 'DETAILS') {
      const computed = css(element), outer = box(element), floor = metadata.wrapColumnFloor(parseFloat(computed.fontSize) || 16);
      const offset = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.borderLeftWidth) || 0);
      const own = obstacles.map(obstacle => ({...obstacle, x: obstacle.x + offset}));
      const marginLeft = parseFloat(computed.marginLeft) || 0, marginRight = parseFloat(computed.marginRight) || 0;
      let extent = height, clear = null;
      for (let pass = 0; pass < 3; pass++) {
        const next = geometry.boxClearance(own, outer.width, top, extent, floor);
        if (!next) break;
        if (!next.fits) return false;
        clear = {left: Math.max(clear?.left || 0, next.left), right: Math.max(clear?.right || 0, next.right)};
        style(element, {'margin-left': pixels(marginLeft + clear.left), 'margin-right': pixels(marginRight + clear.right)});
        const grown = box(element).height;
        if (Math.abs(grown - extent) < .5) break;
        extent = grown;
      }
      if (clear) return true;
    }
    if (element.tagName === 'DETAILS' && !element.open) {
      const summary = element.querySelector(':scope > summary');
      if (!summary) return false;
      const bounds = box(summary), outer = box(element), computed = css(summary);
      const inset = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.borderLeftWidth) || 0);
      const parentInset = (parseFloat(css(element).paddingLeft) || 0) + (parseFloat(css(element).borderLeftWidth) || 0);
      const contentWidth = bounds.width - inset - (parseFloat(computed.paddingRight) || 0) - (parseFloat(computed.borderRightWidth) || 0);
      return floatAround(summary, contentWidth, bounds.height, top + bounds.top - outer.top,
        obstacles.map(obstacle => ({...obstacle, x: obstacle.x - bounds.left - inset + outer.left + parentInset})));
    }
    const computed = css(element);
    const inset = (parseFloat(computed.paddingTop) || 0) + (parseFloat(computed.borderTopWidth) || 0);
    top += inset;
    const bottom = top + height;
    const inside = obstacles.filter(obstacle => obstacle.y < bottom + 4096 && obstacle.y + obstacle.height > top &&
      obstacle.x < width && obstacle.x + obstacle.width > 0);
    if (!inside.length) return false;
    const start = computed.direction === 'rtl' ? 'right' : 'left';
    const startInset = start === 'left' ? (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.borderLeftWidth) || 0)
      : -((parseFloat(computed.paddingRight) || 0) + (parseFloat(computed.borderRightWidth) || 0));
    const shapeFor = side => {
      const shape = geometry.wrapShape(side, side !== start ? inside : inside.map(obstacle => ({...obstacle, x: obstacle.x + startInset})), width, top);
      if (!shape) return null;
      return {...shape, shape: 'polygon(' + shape.points.map(point => pixels(point[0]) + ' ' + pixels(point[1])).join(',') + ') border-box'};
    };
    const shapes = {left: shapeFor('left'), right: shapeFor('right')};
    const spent = (shapes.left?.boxWidth || 0) + (shapes.right?.boxWidth || 0);
    if (!spent || spent > width - metadata.wrapColumnFloor(parseFloat(css(element).fontSize) || 16)) return false;
    const before = geometry.edgeLines(element), placed = [];
    for (const side of ['left', 'right']) {
      const shape = shapes[side];
      if (!shape) continue;
      const float = doc.createElement('span');
      float.className = 'rapier-flow-float';
      float.setAttribute('aria-hidden', 'true');
      float.style.cssText = `float:${side};width:${pixels(shape.boxWidth)};height:${pixels(shape.boxHeight)};margin-top:${pixels(shape.startY)};shape-outside:${shape.shape};pointer-events:none`;
      element.prepend(float); floats.push(float); placed.push([float, shape]);
    }
    const contentBottom = () => {
      let first = element.firstChild;
      while (first && placed.some(([float]) => float === first)) first = first.nextSibling;
      if (!first || !element.lastChild) return box(element).height - inset;
      const range = doc.createRange(); range.setStartBefore(first); range.setEndAfter(element.lastChild);
      return range.getBoundingClientRect().bottom - box(element).top - inset;
    };
    for (let pass = 0; pass < 4; pass++) {
      const content = contentBottom();
      let changed = false;
      for (const [float, shape] of [...placed]) {
        const bounded = Math.min(shape.boxHeight, content - shape.startY);
        if (bounded <= 0) { float.remove(); placed.splice(placed.findIndex(([value]) => value === float), 1); changed = true; }
        else if (Math.abs((parseFloat(float.style.height) || 0) - bounded) > 0.5) { float.style.height = pixels(bounded); changed = true; }
      }
      if (!changed) break;
    }
    const {markers, bars, steps: breaks} = geometry.edgeMarks(element, before);
    for (const {item, shift} of markers) style(item, {'--md-marker': 'calc(' + (item.style.getPropertyValue('--md-marker') || '0px') + ' + ' + pixels(shift) + ')'});
    for (const item of breaks) { item.setAttribute('data-rapier-wrap-step', ''); steps.push(item); }
    for (const {quote, runs} of bars) {
      const look = css(quote), edge = box(quote).top + (parseFloat(look.borderTopWidth) || 0), barWidth = parseFloat(look.borderInlineStartWidth), color = look.borderInlineStartColor;
      style(quote, {'border-inline-start-color': 'transparent', ...(look.position === 'static' ? {position: 'relative'} : {})});
      for (const run of runs) {
        const bar = doc.createElement('span');
        bar.setAttribute('aria-hidden', 'true');
        bar.style.cssText = `position:absolute;inset-inline-start:${pixels(run.shift - barWidth)};top:${pixels(run.top - edge)};width:${pixels(barWidth)};height:${pixels(run.bottom - run.top)};background:${color};pointer-events:none`;
        quote.prepend(bar); floats.push(bar);
      }
    }
    return true;
  }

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
        const image = ['around', 'beside', 'box', 'behind', 'front'].includes(layout?.wrap) && element.tagName === 'P'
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
      for (const element of children) {
        if (wrapped.has(element)) continue;
        const bounds = box(element);
        if (!bounds.width || !bounds.height) continue;
        const computed = css(element), inset = (parseFloat(computed.paddingLeft) || 0) + (parseFloat(computed.borderLeftWidth) || 0);
        const width = bounds.width - inset - (parseFloat(computed.paddingRight) || 0) - (parseFloat(computed.borderRightWidth) || 0);

        for (const {element: source, image, layout, width: imageWidth} of anchors.get(element) || []) {
          const lines = layout.lines != null ? geometry.lineMetrics(element) : null;
          const unrotated = geometry.imageBox(width, image.naturalWidth, image.naturalHeight, layout, imageWidth, lines);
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
            obstacles.push(...geometry.linesSlices(slices, layout, lines, y, rectangle.height));
          }
          placed.push({source, image, rectangle, left, y, wrap: layout.wrap,
            visualLeft: left + visualDeltaX, visualTop: y + visualDeltaY, visualWidth: fit.fit.width, visualHeight: fit.fit.height,
            rotateDeg: layout.rotate || 0});
        }
        const top = bounds.top - origin, active = obstacles.filter(obstacle => obstacle.y + obstacle.height > top);
        if (active.length) {
          const own = active.map(obstacle => ({...obstacle, x: obstacle.x - bounds.left - inset}));
          const prepared = prepare(element);
          if (!(prepared && width > 0 && project(prepared, width, top, own)) && !(width > 0 && floatAround(element, width, bounds.height, top, own))) {
            const overlapping = active.filter(obstacle => obstacle.y < top + bounds.height && obstacle.x < bounds.right && obstacle.x + obstacle.width > bounds.left);
            if (overlapping.length) clearTo(element, Math.max(...overlapping.map(obstacle => obstacle.y + obstacle.height)), origin);
          }
        }
      }
      for (const {source, image, rectangle, left, y, wrap, visualLeft, visualTop, visualWidth, visualHeight, rotateDeg} of placed) {
        const anchor = box(source);
        style(image, {position: 'absolute', left: pixels((visualLeft ?? left) - anchor.left), top: pixels((visualTop ?? y) - (anchor.top - origin)),
          width: pixels(visualWidth ?? rectangle.width), height: pixels(visualHeight ?? rectangle.height), 'max-width': 'none', margin: '0',
          transform: rotateDeg ? `rotate(${rotateDeg}deg)` : 'none', 'transform-origin': '50% 50%',
          ...(wrap === 'behind' ? {'z-index': '-1'} : {})});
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
  function fontChanged() { prepared.invalidateFonts(); schedule(); }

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
