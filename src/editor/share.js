function _rapierPortableRequiredPlugins(source, options = {}) {
  const required = new Set(), assets = globalThis.RapierImageAssets;
  if (options.docKind && options.docKind !== 'markdown') return required;
  const parser = assets.markdownParser();
  const drawing = text => {
    const recipe = globalThis.RapierDrawCore?._rapierDrawReadRecipeFromSVGText(text);
    if (recipe) required.add('drawing');
    for (const shape of recipe?.shapes || []) {
      if (typeof shape.textFont === 'string' && shape.textFont.startsWith('letters:')) required.add('letters-' + shape.textFont.slice(8));
    }
  };
  const visit = tokens => {
    for (const token of tokens || []) {
      if (token.type === 'math_inline' || token.type === 'math_block') required.add('math');
      else if (token.type === 'fence' && token.meta?.rapierFenceClosed === true &&
        token.info.trim().split(/\s+/)[0].toLowerCase() === 'math') required.add('math');
      else if (token.type === 'fence' && token.info.trim().split(/\s+/)[0].toLowerCase() === 'mermaid' &&
        globalThis.RapierFlowchart?.parseFlowchart(token.content).ok !== true) {
        required.add('mermaid');
        if (globalThis.RapierPluginLoader?.zenumlSource(token.content) != null) required.add('mermaid-zenuml');
        if (_rapierProviders.mermaid?.requiresMath?.(token.content)) required.add('math');
      }
      else if (token.type === 'image') {
        const url = token.attrGet('src');
        if (assets.dataImage(url)?.codec === 'image/svg+xml') drawing(new TextDecoder('utf-8', {fatal: true}).decode(assets.decodeDataImageBytes(url).bytes));
      } else if (/^html_(?:block|inline)$/.test(token.type) && /^\s*<svg[\s>]/i.test(token.content)) drawing(token.content);
      if (token.children) visit(token.children);
    }
  };
  for (const text of [source, options.base]) if (typeof text === 'string' && globalThis.RapierMarkdownSpec.isTemplatePage(text)) required.add('layout');
  for (const text of [source, options.base]) if (typeof text === 'string' && /[$\\]|math|mermaid|svg/i.test(text)) visit(parser.parse(text.slice(assets.markdownBodyOffset(text)), {}));
  return required;
}

async function _rapierVendorEnvelope(spans) {
  const stream = new Blob(spans.map(span => span.value)).stream().pipeThrough(new CompressionStream('gzip'));
  let offset = 0, group = '/* RAPIER_VENDOR_GROUP bytes=' + spans.reduce((sum, span) => sum + span.bytes, 0) + ' stored=gzip+base124 */\n' +
    globalThis.RapierBase124.encodeBase124(new Uint8Array(await new Response(stream).arrayBuffer())) + '\n/* RAPIER_VENDOR_GROUP_END */\n';
  for (const span of spans) {
    group += '/* RAPIER_VENDOR_SPAN ' + span.name + ' offset=' + offset + ' bytes=' + span.bytes + ' */\n';
    offset += span.bytes;
  }
  return group + '/* RAPIER_VENDOR_SPANS_END */\n';
}

async function _rapierPackPortablePlugins(groups) {
  const out = {groups: [], bodies: new Map()};
  for (const group of groups) {
    const element = 'rapier-plugin-' + group.id, files = group.files.map(({value, ...file}) => file);
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
    const payload = '<script type="application/rapier-runtime" id="' + element + '">\n' + await _rapierVendorEnvelope(group.files) + '</script>\n';
    out.bodies.set(group.id, payload);
    out.groups.push({id: group.id, delivery: 'built-in', kind: group.kind, element, bytes, packedBytes: new TextEncoder().encode(payload).length, files});
  }
  return out;
}

async function _rapierPackPlainGroups(html) {
  const plain = /(<script\b[^>]*\bid="([^"]+)"[^>]*>)\n?(\/\* RAPIER_VENDOR_GROUP bytes=\d+ stored=plain \*\/\n[^<]*)<\/script>/g;
  const groups = new Map();
  for (const [, , id, text] of html.matchAll(plain)) groups.set(id, await _rapierInflateVendor(id, text));
  if (!groups.size) return html;
  const pack = spans => _rapierVendorEnvelope(spans.map(span => ({name: span.name, bytes: span.bytes.length, value: span.bytes})));
  const pin = ({file, bytes, sri}) => 'file:' + JSON.stringify(file) + ',bytes:' + bytes + ',sri:' + JSON.stringify(sri);
  const packed = new Map(), pins = [];
  for (const [id, spans] of groups) {
    if (!id.startsWith('rapier-part-')) continue;
    const body = await pack(spans), bytes = new TextEncoder().encode(body);
    packed.set(id, body);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-384', bytes)), held = RapierParts.pin(id.slice('rapier-part-'.length));
    pins.push([pin(held), pin({file: held.file, bytes: bytes.length, sri: digest.toBase64()})]);
  }
  for (const [id, spans] of groups) {
    if (packed.has(id)) continue;
    packed.set(id, await pack(spans.map(span => {
      if (span.name !== 'rapier-parts.js') return span;
      const source = pins.reduce((text, [from, to]) => {
        if (text.split(from).length !== 2) throw new Error('Offline editor not written: the part pins could not be carried.');
        return text.replace(from, () => to);
      }, span.source);
      pins.length = 0;
      return {...span, bytes: new TextEncoder().encode(source)};
    })));
  }
  if (pins.length) throw new Error('Offline editor not written: the part pins could not be carried.');
  return html.replace(plain, (whole, open, id) => open + (id.startsWith('rapier-part-') ? '' : '\n') + packed.get(id) + '</script>');
}

const _RAPIER_PORTABLE_PAYLOAD_TYPES = new Set(['application/rapier-runtime', 'application/rapier-jxl-worker', 'text/rapier-vendor', 'application/speedracer-app+json']);

function _rapierUniquePayloads(rows) {
	const seen = new Set();
	for (const row of document.querySelectorAll('script')) if (row.id && row.parentNode === document.head) seen.add(row.id);
	return rows.filter(row => {
		const key = row && (row.id || ('\n' + row.type + '\n' + row.textContent));
		if (!key || seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

const _RAPIER_PORTABLE_CHOICES = [{id: 'drawing', label: 'Draw'}, {id: 'layout', label: 'Document layout', part: 'document'}, {id: 'math', label: 'Math'}, {id: 'mermaid', label: 'Mermaid', part: 'diagramtheme'}];

async function _rapierPortableChoices(source, options = {}) {
  const {head, first} = globalThis.RapierPortableShell;
  for (const id of ['rapier-platform-runtime', 'rapier-codec-runtime', 'rapier-jxl-worker', 'rapier-styles-runtime', 'rapier-editor-runtime']) {
    await _rapierWhenRuntime(id);
  }
  const manifest = document.getElementById('rapier-builtin-plugins'), groups = manifest ? JSON.parse(manifest.textContent) : [];
  const optional = new Set(['rapier-builtin-plugins', ...groups.map(group => group.element)]);
  const payloads = _rapierUniquePayloads(Array.from(document.body.children).filter(row => row.tagName === 'SCRIPT' &&
    _RAPIER_PORTABLE_PAYLOAD_TYPES.has(row.type) && row.id !== 'rapier-apps-runtime' &&
    !optional.has(row.id) && !/^rapier-(?:part|plugin)-/.test(row.id))).map(row => {
    if (!row.hasAttribute?.('inert') && !row.hasAttribute?.('aria-hidden')) return row.outerHTML;
    const copy = row.cloneNode(true);
    copy.removeAttribute('inert');
    copy.removeAttribute('aria-hidden');
    return copy.outerHTML;
  });
  let historyPart = '', agentMissing = false;
  const absentBaseIds = [], absentContent = [];
  const localOnly = typeof RapierParts !== 'undefined' && Boolean(RapierParts.sealed?.() ||
    typeof navigator !== 'undefined' && navigator.onLine === false && !globalThis.RapierPlatform?.environment?.native);
  const readPart = async id => {
    if (typeof RapierParts === 'undefined' || !RapierParts.has(id)) return null;
    return RapierParts.element(id, {availableOnly: localOnly}).catch(error => {
      if (error?.bundleFetchUnavailable === true || error?.code === 'part_not_carried') return null;
      throw error;
    });
  };
  const neededBase = new Set(['fonts', 'sheets', 'find', 'diff', 'compare', 'review', 'share', 'partshared', 'sourceview', 'zoom', 'keystrips', 'speech', 'listen', 'print']);
  if (options.docKind !== 'code' && options.docKind !== 'text') for (const id of ['tables', 'paste', 'imagetools', 'pen', 'archive']) neededBase.add(id);
  if (options.docKind === 'code' || /^`{3,}|^~{3,}/m.test(source)) { neededBase.add('acorn'); neededBase.add('structure'); }
  if (/!\[|<(?:img|image|source)\b/i.test(source)) neededBase.add('trace');
  if (typeof RapierParts !== 'undefined') {
    if (RapierParts.has('fonts')) {
      const fonts = await readPart('fonts');
      if (fonts) payloads.push(fonts);
      else absentBaseIds.push('fonts');
    }
    if (options.agentHistory && RapierParts.has('agent')) {
      historyPart = await readPart('agent') || '';
      if (!historyPart) agentMissing = true;
    }
    for (const id of ['acorn', 'structure', 'sheets', 'find', 'tables', 'paste', 'imagetools', 'zoom', 'keystrips', 'speech', 'listen', 'diff', 'compare', 'archive', 'partshared', 'share', 'pen', 'review', 'ocr', 'convert', 'print', 'word', 'pdf', 'sourceview', 'trace', 'embed', 'navigator', 'signature']) {
      if (!RapierParts.has(id)) continue;
      const element = await readPart(id);
      if (element) payloads.push(element);
      else if (neededBase.has(id)) absentBaseIds.push(id);
    }
  }
  const required = _rapierPortableRequiredPlugins(source, options);
  const used = new Set([...required].map(key => key.startsWith('letters-') ? 'drawing' : key));
  for (const id of options.also || []) used.add(id);
  if (used.has('mermaid') && groups.some(group => group.id === 'mermaid-zenuml')) used.add('mermaid-zenuml');
  const keys = [...used].filter(id => id !== 'drawing' && id !== 'layout').concat(used.has('drawing') ? ['letters'] : []);
  const plugins = groups.length ? await RapierBundledPlugins.portable(keys) : {groups: [], bodies: new Map()};
  const rest = keys.filter(id => !plugins.bodies.has(id));
  if (rest.length && globalThis.RapierPluginLoader) {
    const packed = await _rapierPackPortablePlugins((await globalThis.RapierPluginLoader.portable([], {fetch: localOnly ? [] : rest})).filter(group => rest.includes(group.id)));
    plugins.groups.push(...packed.groups);
    for (const [id, body] of packed.bodies) plugins.bodies.set(id, body);
  }
  if (required.has('mermaid-zenuml') && !plugins.groups.some(group => group.id === 'mermaid-zenuml'))
    throw Object.assign(new Error('Offline editor not written; install the diagram plug-in before exporting this document.'), {code: 'offline_plugin_unavailable', plugin: 'mermaid-zenuml'});
  const choices = [];
  for (const choice of _RAPIER_PORTABLE_CHOICES) {
    if (!used.has(choice.id)) continue;
    let html;
    if (choice.id === 'drawing') {
      if (typeof RapierParts === 'undefined' || !RapierParts.has('drawing')) continue;
      try { html = await readPart('drawing'); } catch (_) { html = null; }
      if (!html) {
        if (required.has('drawing') || options.also?.includes('drawing')) absentContent.push(choice.label);
        continue;
      }
    }
    if (choice.part) {
      if (typeof RapierParts === 'undefined' || !RapierParts.has(choice.part)) continue;
      try { html = await readPart(choice.part); } catch (_) { html = null; }
      if (!html) {
        if (required.has(choice.id)) absentContent.push(choice.label);
        continue;
      }
    }
    const carried = plugins.groups.filter(group => group.id === choice.id || choice.id === 'mermaid' && group.id === 'mermaid-zenuml' || choice.id === 'drawing' && group.id === 'letters');
    if (choice.id !== 'drawing' && (!choice.part || choice.id === 'mermaid') && !carried.length) {
      if (required.has(choice.id)) absentContent.push(choice.label);
      continue;
    }
    choices.push({...choice, html: html || '', needed: required.has(choice.id), groups: carried});
  }
  const SEP = '\n<!--rapier-piece-->\n', pieces = [head, first, historyPart, ...payloads, ...choices.map(choice => choice.html)];
  const packed = (await _rapierPackPlainGroups(pieces.join(SEP))).split(SEP);
  if (packed.length !== pieces.length) throw new Error('The offline editor could not be packed.');
  const [shellHead, shellFirst, packedHistory, ...packedRest] = packed, payloadHtml = packedRest.slice(0, payloads.length);
  choices.forEach((choice, index) => { choice.html = packedRest[payloads.length + index]; });
  const encoder = new TextEncoder(), length = text => encoder.encode(text).length;
  for (const choice of choices) choice.bytes = length(choice.html) + choice.groups.reduce((sum, group) => sum + length(plugins.bodies.get(group.id)) + length(JSON.stringify(group)) + 1, 0);
  const held = /<script type="application\/json" id="rapier-builtin-plugins">[^<]*<\/script>\n?/.exec(shellHead);
  const assemble = (ids, ledgerChoice) => {
    const chosen = choices.filter(choice => ids.has(choice.id)), carried = chosen.flatMap(choice => choice.groups);
    const inventory = carried.length ? '<script type="application/json" id="rapier-builtin-plugins">' + JSON.stringify(carried).replace(/</g, '\\u003c') + '</script>\n' : '';
    const shell = held ? shellHead.slice(0, held.index) + inventory + shellHead.slice(held.index + held[0].length) : shellHead;
    return globalThis.RapierPortablePage.offlineTemplate('<!doctype html><html lang="en"><head>' + shell + '</head><body>' + shellFirst +
      '\n<template id="rapier-ui-slot"></template>\n' + payloadHtml.join('\n') + '\n' + (ledgerChoice === 'history' ? packedHistory : '') + chosen.map(choice => choice.html).join('') +
      (held ? '' : inventory) + carried.map(group => plugins.bodies.get(group.id)).join('') + '</body></html>');
  };
  const partNames = {fonts: 'Fonts', review: 'Comments', diff: 'Compare', compare: 'Compare', partshared: 'Shared tools'};
  const baseLabels = [...new Set(absentBaseIds.map(id => partNames[id] || (typeof RapierParts !== 'undefined' && RapierParts.pin?.(id)?.label) || id))];
  const missingParts = ledgerChoice => {
    const content = [...absentContent, ...(ledgerChoice === 'history' && agentMissing ? ['Agent'] : [])];
    return [...new Set([...content, ...baseLabels])];
  };
  const missingWords = ledgerChoice => {
    const content = [...new Set([...absentContent, ...(ledgerChoice === 'history' && agentMissing ? ['Agent'] : [])])];
    const all = [...new Set([...content, ...baseLabels])];
    if (!all.length) return '';
    if (all.length === 1) return 'This copy leaves out ' + all[0] + '.';
    if (all.length === 2) return 'This copy leaves out ' + all[0] + ' and ' + all[1] + '.';
    if (all.length === 3) return 'This copy leaves out ' + all[0] + ', ' + all[1] + ', and ' + all[2] + '.';
    if (content.length && content.length <= 2 && baseLabels.length) {
      return 'This copy leaves out ' + content.join(globalThis.RapierWords?.say(' and ') ?? ' and ') + ' and ' + baseLabels.length + ' editor parts.';
    }
    return 'This copy leaves out ' + all.length + ' editor parts.';
  };
  return {choices, assemble, needs: new Set(choices.filter(choice => choice.needed || options.also?.includes(choice.id)).map(choice => choice.id)), missingParts, missingWords};
}

function _rapierPandocDialectEnabled() {
	try { return localStorage.getItem('rapier:export.pandocDialect') === '1'; } catch (_) { return false; }
}
function _rapierSetPandocDialectEnabled(value) {
	try {
		if (typeof _rapierPersonal !== 'undefined') _rapierPersonal.rememberDrawing('exportDialect', value ? '1' : null);
		if (value) localStorage.setItem('rapier:export.pandocDialect', '1');
		else localStorage.removeItem('rapier:export.pandocDialect');
	} catch (_) {   }
}

function _rapierEditablePageFilename(name) {
	const filename = String(name || 'document'), carried = /\.rapier\.html$/i.exec(filename);
	const stem = (carried ? filename.slice(0, carried.index) : filename.replace(/(.)\.[a-z0-9]+$/i, '$1')) || 'document';
	let kept = '', bytes = 0;
	for (const character of stem) {
		const code = character.codePointAt(0);
		bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
		if (bytes > 243) break;
		kept += character;
	}
	return (kept || 'document') + (carried ? carried[0] : '.rapier.html');
}

async function _rapierReadSharedDocument(text, filename) {
	if (!/\.rapier\.html$/i.test(String(filename || ''))) {
		if (!/\.html?$/i.test(String(filename || '')) || !String(text).includes('<script type="text/markdown" id="rapier-document"'))
			return _rapierRenderModule('render')._rapierReadSharedDocument(text, filename);
		filename = _rapierEditablePageFilename(filename);
	}
	const template = document.createElement('template');
	template.innerHTML = String(text);
	const carriers = Array.from(template.content.querySelectorAll('#rapier-document'));
	if (carriers.length !== 1 || carriers[0].tagName !== 'SCRIPT' || carriers[0].type !== 'text/markdown') {
		if (!carriers.length) {
			const page = await _rapierRenderModule('render')._rapierReadSharedDocument(text, String(filename).replace(/\.rapier\.html$/i, '.html'));
			if (page) return page;
		}
		throw new Error('This portable editor file has no complete editable document.');
	}
	const carrier = carriers[0], name = carrier.getAttribute('data-name') || 'document.md';
	const kind = carrier.getAttribute('data-kind') || _classifyDocKind(name);
	if (!_rapierDocumentNameIsAdmissible(filename) || !_rapierDocumentNameIsAdmissible(name) || !['markdown', 'text', 'code'].includes(kind))
		throw new Error('This portable editor file has invalid document metadata.');
	const source = RapierLedgerCarried.decodeCarried(carrier.textContent), bom = source.charCodeAt(0) === 0xFEFF;
	if (globalThis.RapierPortablePage?.unwrap(String(text)).text !== source)
		throw new Error('This portable editor file has an incomplete or changed source carrier.');
	if (RapierTextCodec.normalizeDocument(source) !== (bom ? source.slice(1) : source))
		throw new Error('This portable editor file has invalid source text.');
	const parts = RapierLedgerCarried.readParts(source, Array.from(template.content.querySelectorAll('#rapier-ledger, #rapier-authorship')));
	const comparisonBase = RapierLedgerCarried.readBaseElements(Array.from(template.content.querySelectorAll('#rapier-base')));
	return {source: bom ? source.slice(1) : source, filename, name, kind, bom, ...parts, comparisonBase, editablePage: true};
}

async function _rapierBuildEditablePage(captured, options = {}) {
	const page = await _rapierPrepareEditablePage(captured, options);
	return page.write(options.include ? new Set(options.include) : page.needs);
}

async function _rapierWholeOfflineEditor(work = null) {
	if (!globalThis.RAPIER_ASSET_BASE) return null;
	const response = await fetch(new URL('/rapier.html', globalThis.RAPIER_ASSET_BASE), {signal: work?.signal}).catch(() => null);
	return response?.ok ? response.text() : null;
}

async function _rapierPrepareEditablePage(captured, options = {}) {
	const theme = document.body.classList.contains('light') ? 'light' : 'dark';
	const whole = globalThis.RapierPortableShell ? null : await _rapierWholeOfflineEditor(options.work);
	if (!globalThis.RapierPortablePage || !globalThis.RapierPortableShell && !whole)
		throw new Error('The offline editor package is unavailable on this host.');
	const pictured = text => /!\[|<(?:img|image|source)\b/i.test(text);
	let linked = 0, readableRoot = null;
	const keepLinks = async root => {
		try { await _rapierRenderModule('render')._rapierRequireOfflinePageImages(root); }
		catch (error) { if (error?.code !== 'offline_image_unavailable') throw error; linked = Math.max(linked, error.missing?.length || 1); }
	};
	if (pictured(captured.canonical)) {
		const current = await _rapierPrepareInterchangeContext({kind: 'page', imageCompat: false, preserveObjects: true}, captured);
		await keepLinks(current.semanticRoot);
		readableRoot = current.semanticRoot;
		captured = {...captured, canonical: current.canonical, comparisonBase: current.comparisonBase};
	} else if (captured.metadata.docKind === 'markdown') captured = await _rapierInterchangeFonts(captured, true);
	if (captured.comparisonBase && pictured(captured.comparisonBase.text)) {
		const base = await _rapierPrepareInterchangeContext({kind: 'page', imageCompat: false, comparison: true, preserveObjects: true}, {...captured, canonical: captured.comparisonBase.text});
		await keepLinks(base.semanticRoot);
	}
	const linkedWords = linked ? (linked === 1 ? '1 picture stays a web link.' : linked + ' pictures stay web links.') : '';
	const portable = whole ? {choices: [], needs: new Set(), assemble: () => whole} : await _rapierPortableChoices(captured.canonical,
		{docKind: captured.metadata.docKind, base: captured.comparisonBase?.text, also: options.also,
			agentHistory: captured.ledger?.records?.some(row => row.transaction?.actor?.kind === 'agent')});
	const mark = captured.metadata.bom ? '\uFEFF' : '', text = mark + await _rapierFileText(captured.canonical, captured.metadata);
	const {filename, codeLang, codeName} = captured.metadata, ext = codeLang && Object.keys(EXT_TO_LANG).find(e => EXT_TO_LANG[e] === codeLang);
	const own = codeName || document.getElementById('rapier-document')?.dataset.name;
	const ownMatches = own && !/\.rapier\.html$/i.test(own) && (captured.metadata.docKind === 'code'
		? _langForExt(own) === (codeLang || '') : !ext || own.endsWith('.' + ext));
	const carrierName = !/\.rapier\.html$/i.test(filename) ? filename
		: ownMatches && (codeName === own || _rapierEditablePageFilename(own) === _rapierEditablePageFilename(filename) || _rapierCarriedKeep.opened === filename) ? own
		: filename.replace(/\.rapier\.html$/i, '.' + (ext || (captured.metadata.docKind === 'text' ? 'txt' : 'md')));
	const carriedParts = new Map();
	const readable = RapierWordRecord.pageWithoutSteps(await _rapierReadableWithoutScripts(captured, readableRoot, options.work || captured.work || null));
	const write = (ids, carried = captured.carried) => {
		const held = captured.ledger && ['history', 'authorship'].includes(carried) ? mark + captured.canonical : text;
		if (!carriedParts.has(carried)) carriedParts.set(carried, _rapierLedgerParts(held, captured.ledger, carried));
		const parts = carriedParts.get(carried);
		const html = globalThis.RapierPortablePage.wrap(portable.assemble(ids, carried), held, carrierName, {
			kind: captured.metadata.docKind, theme, base: captured.comparisonBase || undefined, readable, ...parts,
		});
		const blob = new Blob([html], {type: 'text/html; charset=utf-8'});
		if (blob.size > RapierTextCodec.maxDocumentBytes) throw Object.assign(new Error('This portable editor file exceeds 64 MiB.'), {code: 'document_too_large'});
		const missingParts = portable.missingParts?.(carried) || [];
		const missingWords = portable.missingWords?.(carried) || '';
		const noticeWords = [linkedWords, missingWords].filter(Boolean).join(' ');
		return {blob, linkedWords: noticeWords, missingWords, missingParts, filename: _rapierEditablePageFilename(captured.metadata.filename), mime: blob.type, canonical: captured.canonical,
			included: portable.choices.filter(choice => ids.has(choice.id)).map(choice => choice.id)};
	};
	return {choices: portable.choices, needs: portable.needs, write};
}

async function _rapierReadableWithoutScripts(captured, preparedRoot = null, work = null) {
	const {docKind, filename} = captured.metadata;
	if (docKind !== 'markdown') {
		const pre = document.createElement('pre');
		pre.textContent = captured.canonical;
		return pre.outerHTML;
	}
	const render = _rapierRenderModule('render-markdown');
	const root = preparedRoot || (typeof render._rapierRenderSemanticRootAsync === 'function'
		? await render._rapierRenderSemanticRootAsync(captured.canonical, captured.metadata, {work, parseWork: true})
		: render._rapierRenderSemanticRoot(captured.canonical, captured.metadata));
	if (typeof render._rapierHeldPicturesAsWordsAsync === 'function' && typeof render._rapierProjectPortableRootAsync === 'function') {
		const held = await render._rapierHeldPicturesAsWordsAsync(root, work);
		return (await render._rapierProjectPortableRootAsync(held, {baseName: _rapierExportStem(filename), work})).innerHTML;
	}
	return render._rapierProjectPortableRoot(render._rapierHeldPicturesAsWords(root), {baseName: _rapierExportStem(filename)}).innerHTML;
}

function _rapierPortableLacks(name) {
	if (typeof RapierParts === 'undefined' || !RapierParts.sealed()) return false;
	showToast('No ' + name + ' in this file.', 'info');
	return true;
}

function _rapierEditablePageCarries() {
	if (!document.getElementById('rapier-document')) return 'history';
	return document.getElementById('rapier-ledger') ? 'history' : document.getElementById('rapier-authorship') ? 'authorship' : 'none';
}

function _rapierEditablePageKeeps() {
	return typeof RapierParts !== 'undefined' && RapierParts.has('drawing') &&
		(document.getElementById('rapier-part-drawing') || RapierParts.ready('drawing')) ? ['drawing'] : [];
}

const _rapierCarriedKeep = {authority: '', hinted: false, opened: ''};
function _rapierOwnPageFilename() {
	try {
		if (!/^(?:file|https?):$/.test(location.protocol)) return '';
		const base = decodeURIComponent(location.pathname.split('/').pop() || '');
		if (!/.\.html?$/i.test(base) || !_rapierDocumentNameIsAdmissible(base)) return '';
		const proper = /.\.rapier\.html$/i.test(base) && !/\.html?\.html?$/i.test(base);
		if (!proper && location.protocol !== 'file:') return '';
		const carried = document.getElementById('rapier-document')?.getAttribute('data-name') || '';
		return _rapierRecoveredPageFilename(base, carried);
	} catch (_) { return ''; }
}
function _rapierRecoveredPageFilename(filename, carriedName) {
	const base = String(filename || '');
	if (/.\.rapier\.html$/.test(base) && !/\.html?\.html?$/i.test(base)) return _rapierEditablePageFilename(base);
	let stem = base.replace(/(?:\.html?)+$/i, '');
	stem = stem.replace(/(?:\s*\(\d+\)|\[\d+\])+$/g, '').replace(/\s+-\s+copy$/i, '').replace(/\s*\(copy\)$/i, '');
	if (/_rapier$/i.test(stem)) stem = stem.replace(/_rapier$/i, '');
	else stem = stem.replace(/\.rapier$/i, '');
	const generic = /^(?:att\d+|winmail|untitled|noname|attachment)$/i.test(stem);
	if (generic) {
		const carried = String(carriedName || '');
		if (carried && _rapierDocumentNameIsAdmissible(carried)) return _rapierEditablePageFilename(carried);
		stem = 'document';
	}
	return stem ? _rapierEditablePageFilename(stem + '.rapier.html') : '';
}
function _rapierCarriedKeepSettled() {
	for (const toast of document.querySelectorAll('#toast-root .toast[data-notice-kind="carried-keep"]')) {
		if (typeof toast._rapierDismiss === 'function') toast._rapierDismiss({immediate: true}); else toast.remove();
	}
}
function _rapierCarriedKeepHint() {
	const authority = String(rapier.identity.authority || '');
	if (_rapierCarriedKeep.hinted || !authority || _rapierCarriedKeep.authority !== authority) return;
	const files = window.RapierPlatform?.files;
	if (files?.hasWritable?.(authority) || !/\.rapier\.html$/i.test(rapier.document.filename || '')) return;
	_rapierCarriedKeep.hinted = true;
	const name = String(rapier.document.filename);
	showToast(files?.savesChosenType === true
		? 'Save over ' + name + ' to keep changes.'
		: 'Press Save to keep changes.',
		'info', {label: 'Save', fn: () => rapierSave(), kind: 'carried-keep'});
}

const _rapierPageReturn = {address: null, expiresAt: null, stamp: null, state: 'ready', why: '', timer: null, watch: null, line: null, from: null, handed: new Map(), has: null, since: 0};
const _RAPIER_RETURN_WORDS = {waiting: 'Keep this page open and tell your agent it’s ready.', reading: 'Your agent is reading it. Keep this page open.', offline: 'No connection. Keep this page open.',
	taken: 'Your agent has it.', unsent: 'Can’t send. Save the file and give it to your agent.', ready: 'send this document back to the agent who gave you this page'};
const _rapierReturnKey = () => 'rapier:return:' + _rapierPageReturn.address.slice(-22);
const _rapierReturnMark = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
function _rapierReturnKept(waits) {
	let kept = null;
	try { kept = JSON.parse(localStorage.getItem(_rapierReturnKey())); } catch (_) {}
	const from = _rapierPageReturn.from = kept?.from || _rapierPageReturn.from || _rapierReturnMark();
	if (waits === undefined && kept?.copy && !_rapierPageReturn.handed.size) _rapierPageReturn.handed.set(...kept.copy);
	if (waits !== undefined) try { localStorage.setItem(_rapierReturnKey(), JSON.stringify({from, waits, ...(waits && _rapierPageReturn.handed.size ? {copy: [..._rapierPageReturn.handed].at(-1)} : {})})); } catch (_) {}
	return waits ?? !!kept?.waits;
}
function _rapierBindPageReturn(address, stamp = _rapierMutationStamp(), expiry = null) {
	let admitted = null, expiresAt = null;
	try {
		if (address) {
			expiresAt = Date.parse(RapierPageReturnAddress.returnExpiresAt(expiry));
			admitted = RapierPageReturnAddress.returnAddress(address);
		}
	} catch (_) { admitted = expiresAt = null; }
	if (!_rapierMutationStampSharesDocument(stamp)) return;
	Object.assign(_rapierPageReturn, {address: admitted, expiresAt, stamp, state: 'ready', why: '', from: null, handed: new Map(), has: null});
	_rapierRenderPageReturn();
	if (admitted && _rapierPageReturn.state === 'ready' && _rapierReturnKept()) void _rapierPartReady('share', 'Send back').then(ready => {
		if (!ready || !_rapierPageReturnCurrent() || _rapierPageReturn.state !== 'ready') return;
		if (!_rapierPageReturn.handed.size) showToast(_RAPIER_RETURN_WORDS.waiting, 'info');
		_rapierReturnWait();
	});
}
function _rapierPageReturnCurrent() {
	return !!_rapierPageReturn.address && _rapierMutationStampSharesDocument(_rapierPageReturn.stamp);
}
function _rapierRenderPageReturn() {
	clearTimeout(_rapierPageReturn.timer);
	_rapierPageReturn.timer = null;
	const current = _rapierPageReturnCurrent();
	if (current && _rapierPageReturn.state !== 'expired') {
		const remaining = _rapierPageReturn.expiresAt - Date.now();
		if (remaining <= 0) { _rapierPageReturn.state = 'expired'; _rapierReturnKept(false); }
		else _rapierPageReturn.timer = setTimeout(_rapierRenderPageReturn, Math.min(remaining, 2147483647));
	}
	clearInterval(_rapierPageReturn.watch);
	const same = _rapierPageReturn.has === null || _rapierSourceText() === _rapierPageReturn.has;
	if (current && !same && _rapierPageReturn.state === 'large') Object.assign(_rapierPageReturn, {state: 'ready', has: null});
	if (current && !same && _rapierPageReturn.state === 'taken') _rapierPageReturn.state = 'changed';
	else if (current && same && _rapierPageReturn.has !== null && _rapierPageReturn.state === 'changed') _rapierPageReturn.state = 'taken';
	_rapierPageReturn.watch = current && _rapierPageReturn.has !== null ? setInterval(() => { if (!_rapierPageReturnCurrent() || (_rapierSourceText() === _rapierPageReturn.has) !== (_rapierPageReturn.state !== 'changed')) _rapierRenderPageReturn(); }, 2000) : null;
	const {state} = _rapierPageReturn;
	if (!current || state !== 'waiting') { const line = _rapierPageReturn.line; _rapierPageReturn.line = null; line?.close(); }
	const button = document.getElementById('share-send-back');
	const status = document.getElementById('share-send-back-status');
	if (!button || !status) return;
	button.hidden = !current;
	button.querySelector('.export-choice__label').textContent = {waiting: 'Stop', expired: 'Save', large: 'Save', refused: 'Save'}[state] || 'Send back';
	const says = state === 'waiting' && _rapierPageReturn.why || state;
	status.textContent = _RAPIER_RETURN_WORDS[['busy', 'expired', 'large', 'refused'].includes(says) ? 'unsent' : says] || _RAPIER_RETURN_WORDS.ready;
}
window.addEventListener('beforeunload', event => { if (_rapierPageReturn.state === 'waiting' && _rapierPageReturnCurrent()) event.preventDefault(); });
const _rapierQuote = {held: null};
function _rapierQuoteHold(fallback = null) {
	_rapierQuote.held = null;
	const metadata = _rapierGetDocumentMetadata();
	if (metadata.docKind !== 'markdown') return;
	const exact = _rapierResolveExactCanonicalSelection() || _rapierQuoteWiden() && _rapierResolveExactCanonicalSelection();
	const source = _rapierGetCanonicalText();
	const {frontmatter, bodyOffset} = RapierMarkdownSpec.splitOpeningFrontmatter(source);
	if (!exact || source.length !== exact.canonicalLength) {
		const excerpt = String(fallback?.text || '').trim();
		if (!excerpt) return;
		_rapierQuote.held = {authority: String(rapier.identity.authority || ''), revision: Number(rapier.revision.settled || 0),
			generation: Number(rapier.revision.generation || 0),
			markdown: (frontmatter ? _rapierQuoteLook(frontmatter) : '') + excerpt, picture: fallback?.picture || null,
			name: _rapierExportStem(metadata.filename)};
		return;
	}
	const plan = _rapierPlanCompleteExcerpt(exact, rapier.semantic.facts, rapier.semantic.index);
	const excerpt = (plan && _rapierMaterializeCompleteExcerpt(exact, plan, source)?.excerpt) || source.slice(exact.start, exact.end);
	if (!excerpt.trim()) return;
	const selection = window.getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0) : null;
	_rapierQuote.held = {authority: exact.authority, revision: exact.revision, generation: exact.generation,
		markdown: (frontmatter && exact.start >= bodyOffset ? _rapierQuoteLook(frontmatter) : '') + excerpt,
		picture: fallback?.picture || _rapierQuotePicture(range),
		name: _rapierExportStem(metadata.filename)};
}
function _rapierQuoteLook(frontmatter) {
	const spec = RapierMarkdownSpec, settings = spec.readDocumentSettings(frontmatter), patch = {};
	for (const key of ['mainfont', 'sansfont', 'monofont', 'defaultfont']) if (settings[key]) patch[key] = settings[key].family;
	if (settings.linestretch) patch.linestretch = settings.linestretch.factor;
	const look = Object.keys(patch).length ? spec.updateDocumentSettings('', patch) : '';
	if (!settings.lang) return look;
	return look ? look.replace(/---\n$/, 'lang: ' + settings.lang + '\n---\n') : '---\nlang: ' + settings.lang + '\n---\n';
}
function _rapierQuoteWiden() {
	const selection = window.getSelection();
	if (!selection?.rangeCount) return false;
	const range = selection.getRangeAt(0).cloneRange(), inline = 'em,strong,a,code,del,s,u,mark,sub,sup,kbd,abbr';
	const outer = (node, offset, end) => {
		let moved = null;
		while (node.parentElement?.matches(inline) && (end
			? offset === (node.nodeType === 3 ? node.length : node.childNodes.length) && node === node.parentNode.lastChild
			: offset === 0 && node === node.parentNode.firstChild)) {
			node = moved = node.parentNode; offset = end ? node.childNodes.length : 0;
		}
		return moved;
	};
	const start = outer(range.startContainer, range.startOffset, false), end = outer(range.endContainer, range.endOffset, true);
	if (!start && !end) return false;
	if (start) start.previousSibling?.nodeType === 3 ? range.setStart(start.previousSibling, start.previousSibling.length) : range.setStartBefore(start);
	if (end) end.nextSibling?.nodeType === 3 ? range.setEnd(end.nextSibling, 0) : range.setEndAfter(end);
	selection.removeAllRanges(); selection.addRange(range);
	return true;
}
function _rapierQuotePicture(range) {
	const all = _blockWrapperChildren(_editorHostEl());
	const chosen = range ? _rangeSelectedWrappers(range) : [];
	if (!chosen.length) return null;
	const drawing = wrapper => [...wrapper.querySelectorAll('img')].find(_rapierDrawImageIsOurs);
	const heading = wrapper => !!wrapper.querySelector('h1,h2,h3,h4,h5,h6');
	for (const wrapper of chosen) { const image = drawing(wrapper); if (image) return _rapierDrawImageDataUrl(image); }
	let before = all.indexOf(chosen[0]), after = all.indexOf(chosen.at(-1));
	const open = {before: !heading(chosen[0]), after: true};
	while (open.before || open.after) {
		for (const side of ['before', 'after']) {
			if (!open[side]) continue;
			const wrapper = all[side === 'before' ? --before : ++after];
			if (!wrapper) { open[side] = false; continue; }
			const image = drawing(wrapper);
			if (image) return _rapierDrawImageDataUrl(image);
			if (heading(wrapper)) open[side] = false;
		}
	}
	return null;
}
function _rapierQuoteCurrent() {
	const held = _rapierQuote.held;
	return held && held.authority === String(rapier.identity.authority || '') && held.revision === Number(rapier.revision.settled || 0) &&
		held.generation === Number(rapier.revision.generation || 0) ? held : null;
}
async function _rapierQuoteCardDocument(blob, name) {
	const bytes = new Uint8Array(await blob.arrayBuffer()), view = new DataView(bytes.buffer), keyword = 'rapier:markdown\0';
	if (bytes.length < 8 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
	for (let at = 8; at + 12 <= bytes.length;) {
		const length = view.getUint32(at), end = at + 12 + length, type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
		if (end > bytes.length || type === 'IEND') return null;
		const data = bytes.subarray(at + 8, at + 8 + length);
		if (type === 'iTXt' && String.fromCharCode(...data.subarray(0, keyword.length)) === keyword && data[keyword.length] === 0 &&
			data[keyword.length + 2] === 0 && data[keyword.length + 3] === 0) {
			let markdown;
			try { markdown = new TextDecoder('utf-8', {fatal: true}).decode(data.subarray(keyword.length + 4)); } catch (_) { return null; }
			const card = new Uint8Array(bytes.length - length - 12);
			card.set(bytes.subarray(0, at)); card.set(bytes.subarray(end), at);
			let base64 = '';
			for (let i = 0; i < card.length; i += 32768) base64 += String.fromCharCode(...card.subarray(i, i + 32768));
			let label = 'quote-card';
			while (markdown.toLowerCase().includes('[' + label + ']')) label += '-1';
			const {frontmatter, bodyOffset} = RapierMarkdownSpec.splitOpeningFrontmatter(markdown);
			return {name: _rapierExportStem(name || 'quote.png') + '.md', text: (frontmatter || '') + '![Quote card][' + label + ']\n\n' +
				markdown.slice(bodyOffset).replace(/\n*$/, '\n\n') + '[' + label + ']: data:image/png;base64,' + btoa(base64) + '\n'};
		}
		at = end;
	}
	return null;
}
function _rapierLedgerCapture() {
	return RapierLedger.exportLedger({text: _rapierGetCanonicalText(), metadata: _rapierDocumentMetadata(),
		records: rapier.undo.ledger.map(_rapierJournalRecord), documentAuthority: String(rapier.identity.authority),
		revision: Number(rapier.revision.settled), root: rapier.document.source.rootId,
		complete: _rapierHistoryIsComplete() && !rapier.undo.trimReason});
}
function _rapierLedgerInput() {
	return Object.defineProperty({text: _rapierGetCanonicalText(), metadata: _rapierDocumentMetadata(),
		records: rapier.undo.ledger.map(_rapierJournalRecord), documentAuthority: String(rapier.identity.authority),
		revision: Number(rapier.revision.settled), root: rapier.document.source.rootId,
		complete: _rapierHistoryIsComplete() && !rapier.undo.trimReason}, 'rows', {value: rapier.undo.ledger.slice()});
}
function _rapierLedgerParts(text, ledger, choice) {
	if (!ledger || !['authorship', 'history'].includes(choice)) return {ledger: null, authorship: null};
	const canonical = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
	const carried = RapierLedger.replaceLedgerText(ledger, canonical, {operation: 'export.convert', actor: {kind: 'system', id: 'rapier'}});
	return choice === 'history' ? {ledger: carried, authorship: null} : {ledger: null, authorship: RapierLedger.authorship(carried)};
}
function _rapierLedgerAdmission(text, parts, metadata) {
	const checked = RapierLedgerCarried.validateParts(text, parts);
	const canonical = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
	const ledger = checked.ledger || (checked.authorship
		? RapierLedger.ledgerFromAuthorship(checked.authorship, canonical, _rapierCreateDocumentAuthority(), metadata || {filename: parts.name || parts.filename || rapier.document.filename, docKind: parts.kind || rapier.document.docKind}) : null);
	if (!ledger) return {};
	RapierLedger.historyEnvelope(ledger);
	return {documentAuthority: ledger.documentAuthority, documentKind: ledger.head.metadata.docKind, carriedLedger: ledger};
}
function _rapierPrepareLedgerInstall(ledger, text, metadata) {
	metadata = {...metadata};
	const envelope = RapierLedger.historyEnvelope(ledger, [], text, metadata);
	return () => {
		if (text !== _rapierSourceText() || !_rapierSameDocumentMetadata(metadata, _rapierDocumentMetadata()) ||
				envelope.documentAuthority !== String(rapier.identity.authority)) throw new Error('The carried history does not describe this document.');
		envelope.segmentIdentity = rapier.document.docKind === 'markdown' ? _rapierCurrentSegmentIdentity() : [];
		const previous = {revision: rapier.revision.settled, source: rapier.document.source, checkpoint: rapier.document.source.capture(),
			history: {...rapier.undo, ledger: rapier.undo.ledger.slice(), branch: rapier.undo.branch.slice()}, durable: _rapierPersistenceRuntime.durable};
		try {
			rapier.revision.settled = envelope.documentRevision;
			_rapierResetSource(text, envelope.sourceRootId);
			if (!_rapierInstallRestoredHistory(envelope)) throw new Error('The carried history could not be installed.');
		} catch (error) {
			rapier.revision.settled = previous.revision;
			rapier.document.source = previous.source; previous.checkpoint.restore();
			Object.assign(rapier.undo, previous.history); _rapierPersistenceRuntime.durable = previous.durable;
			throw error;
		}
		_notifyHistoryState();
	};
}
function _rapierLedgerInstall(ledger) {
	_rapierPrepareLedgerInstall(ledger, _rapierSourceText(), _rapierDocumentMetadata())();
}
async function _rapierLedgerMergeCopy(incoming, name) {
	const captured = await _rapierCaptureSettledExternalDocument({carried: 'history'});
	if (!captured || _rapierUserMutationBlocked()) return false;
	if (typeof RapierLedger.merge !== 'function' && typeof RapierParts !== 'undefined' && RapierParts.has('partshared')) await RapierParts.need('partshared');
	const merged = RapierLedger.merge(captured.ledger, incoming);
	if (!merged.clean) {
		if (merged.conflicts.some(row => row.kind === 'metadata')) throw Object.assign(
			new Error('The copies contain conflicting document metadata. The current document is unchanged.'), {code: 'metadata_assignment_conflict'});
		await _rapierCompareStart(captured.canonical, captured.metadata.filename, RapierLedger.readLedger(incoming).text, name);
		return false;
	}
	if (merged.ledger.sha256 === captured.ledger.sha256) return true;
	if (!_rapierMutationStampIsCurrent(captured.stamp)) return false;
	const ctx = {actor: {kind: 'human', id: 'local'}, transport: 'platform', operation: 'document.merge', requestId: null};
	const splice = _rapierPrefixSuffixDiff(captured.canonical, merged.text), rows = splice.removed || splice.inserted ? [splice] : [];
	const metadata = RapierLedger._rapierMetadataDelta(_rapierDocumentMetadata(), merged.metadata);
	if (metadata?.docKind && _rapierDrawShown()) return false;
	await _rapierWithCompoundTransaction(ctx, async compound => {
		if (!_rapierMutationStampIsCurrent(captured.stamp)) throw new Error('The document changed before merging.');
		if (rows.length && !await _rapierApplyCanonicalSplices(rows, {keepSourceMode: rapier.view.mode === 'source', retiredImages: []}))
			throw new Error('The merge could not be applied.');
		if (metadata) {
			if (!_rapierCommitSplices([], {metadata})) throw new Error('The document metadata changed before merging.');
			if (metadata.docKind && metadata.docKind.before !== metadata.docKind.after) await _rapierProjectDocumentMetadata(compound);
			else {updateFilenameDisplay(); renderDocumentKind();}
		}
	}, {carriedLedger: merged.ledger});
	await rapierFlushDirty({snapshot: true, durable: true});
	return true;
}
function _rapierReturnedActs(incoming) {
	if (!incoming || incoming.documentAuthority !== String(rapier.identity.authority)) return null;
	const seen = new Set(rapier.undo.ledger.map(row => row.transaction.id));
	const acts = incoming.records.filter(({transaction: tx}) => !seen.has(tx.id) && tx.revision > rapier.undo.earliestRevision && tx.actor.kind !== 'system');
	if (!acts.length) return null;
	const names = new Set(acts.map(({transaction: {actor}}) => actor.name || (actor.kind === 'agent' ? 'an agent' : 'a person')));
	return {ledger: incoming, ids: acts.map(row => row.transaction.id), by: new Intl.ListFormat('en').format([...names])};
}
function _rapierOfferReturnedCompare(returned) {
	showToast('New edits by ' + returned.by, 'info', {label: 'Compare', fn: async () => {
		const {ledger, ids} = returned, head = RapierLedger.readLedger(ledger);
		const before = RapierLedger.selectiveUndo({source: head.text, metadata: head.metadata, records: ledger.records,
			revision: ledger.head.revision, earliestRevision: ledger.start.revision, complete: ledger.complete}, ids);
		if (!before.ok) return showToast('Couldn’t compare these edits.', 'error');
		const c = rapier.compare;
		c.lens = 'file'; c.changeId = null;
		if (typeof _rapierCompareCaptureView !== 'function' && !await _rapierPartReady('compare', 'Compare')) return;
		if (!c.active) c.snapshot = _rapierCompareCaptureView();
		await _rapierCompareStart(before.after, head.metadata.filename, head.text, 'edits by ' + returned.by);
	}});
}

function _rapierLocalAuthor() {
	let id = '', name = '';
	try {
		id = localStorage.getItem('rapier:author-id') || '';
		if (!id) { id = 'person:' + _rapierCreateDocumentAuthority(); localStorage.setItem('rapier:author-id', id); }
		name = (localStorage.getItem('rapier:live-name') || '').trim();
	} catch (_) {}
	return {id: id || 'local', ...(name ? {name} : {})};
}

async function _rapierSelectiveUndoLocal(target) {
	const requested = typeof target === 'string' ? {actId: target} : target || {};
	const authorMatches = tx => (!requested.actorId || tx.actor?.id === requested.actorId) &&
		(!requested.actorKind || tx.actor?.kind === requested.actorKind);
	let matched;
	if (requested.actId) {
		const row = rapier.undo.ledger.find(item => item.transaction?.id === requested.actId);
		if (!row || !authorMatches(row.transaction)) return {outcome: 'conflict', reason: 'act_unavailable'};
		matched = [row];
	} else if (requested.turnId) {
		const turnRows = rapier.undo.ledger.filter(item => item.transaction?.turnId === requested.turnId && authorMatches(item.transaction));
		if (!turnRows.length) return {outcome: 'conflict', reason: 'act_unavailable'};
		const authors = new Set(turnRows.map(item => (item.transaction.actor?.kind || '') + ':' + (item.transaction.actor?.id || '')));
		if (authors.size > 1 && !requested.actorId && !requested.actorKind) return {outcome: 'conflict', reason: 'turn_ambiguous'};
		matched = turnRows;
	} else return {outcome: 'conflict', reason: 'act_unavailable'};
	const needsAgent = matched.some(row => row.drawingPatch || row.splices?.some(s =>
		s.removed?.includes('<!-- md-comments:v1 ') || s.inserted?.includes('<!-- md-comments:v1 ')));
	if (needsAgent) {
		if (await _rapierPartReady('agent', 'Undo')) return globalThis.RapierAgentBrowser.undoHistoryAct(target);
		return {outcome: 'conflict', reason: 'history_unavailable'};
	}
	const actIds = matched.map(row => row.transaction.id), source = _rapierSourceText();
	const plan = globalThis.RapierLedger.selectiveUndo({
		source, records: rapier.undo.ledger, revision: rapier.revision.settled,
		earliestRevision: rapier.undo.earliestRevision, earliestRoot: _rapierUndoEarliestHash(), metadata: _rapierDocumentMetadata(),
	}, actIds);
	if (!plan.ok) return {outcome: 'conflict', reason: plan.reason || 'history_unavailable'};
	if (plan.unchanged) return {outcome: 'unchanged', reason: 'nothing_to_undo', undoneChangeId: actIds.at(-1), undoneChangeIds: actIds};
	const reversedIds = plan.sourceTransactionIds?.length ? plan.sourceTransactionIds : actIds;
	const commentRows = rapier.document.docKind === 'markdown' && source.includes('md-comments:') && globalThis.RapierComments
		? globalThis.RapierComments.commentSplices(source, plan.splices) : [];
	const committed = await _rapierApplyCanonicalSplices(commentRows.length ? plan.splices.concat(commentRows) : plan.splices, {
		operation: 'document.undo', derive: false, keepSourceMode: rapier.view.mode === 'source',
		...(plan.metadata ? {metadata: plan.metadata} : {}),
		sourceTransactionId: reversedIds.length === 1 ? reversedIds[0] : null,
		...(reversedIds.length ? {sourceTransactionIds: reversedIds} : {}),
		changeSet: {label: 'Undo change'},
	});
	if (!committed?.transaction) return {outcome: 'conflict', reason: 'document_changed'};
	if (plan.metadata) { updateFilenameDisplay(); renderDocumentKind(); }
	return {outcome: 'applied', changeId: committed.transaction.id, undoneChangeId: actIds.at(-1), undoneChangeIds: actIds};
}
