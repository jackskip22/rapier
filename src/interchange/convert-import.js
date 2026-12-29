// SPDX-License-Identifier: AGPL-3.0-only
const _rapierDocumentImport = {active: null};

function _rapierImportFields(options) {
  if (typeof _openFieldDialog !== 'function') {
    return typeof _rapierPartReady === 'function' ? _rapierPartReady('sheets').then(ready => ready ? _rapierImportFields(options) : null) : Promise.resolve(null);
  }
  return new Promise(resolve => _openFieldDialog({...options, onOk: resolve, onCancel: () => resolve(null)}));
}

function _rapierImportProgress(run, words, fraction = null) {
  if (_rapierDocumentImport.active !== run || run.controller.signal.aborted) return;
  if (!run.banner) run.banner = _rapierProgressOpen({label: words, cancel: () => run.controller.abort()});
  run.banner.set(fraction, words);
}

async function _rapierReadImportedDocument(file, name = file?.name || '', {quiet = false, original = false, plain = false} = {}) {
  const kind = _rapierImportKind(name, file?.type);
  if (!kind) throw new Error('Choose a DOCX, PDF or TextPack document.');
  if (file instanceof Blob && !file.size) throw new Error('This document is empty.');
  const archiveByteLimit = globalThis.RapierImageArchive ? globalThis.RapierImageArchive.ARCHIVE_LIMITS.bytes : 134217728;
  if (!(file instanceof Blob) || file.size > archiveByteLimit)
    throw new Error('Choose a document smaller than 128 MiB.');
  if (_rapierDocumentImport.active) throw new Error('Another document is still being imported.');
  const settled = await _rapierWithSettledExternalDocument(() => Object.freeze(_rapierMutationStamp()), {quiet: true});
  if (!settled.settled) throw new Error('Finish the current edit, then import the document again.');
  if (_rapierDocumentImport.active) throw new Error('Another document is still being imported.');
  const run = {stamp: settled.value, controller: new AbortController(), banner: null};
  _rapierDocumentImport.active = run;
  const checkCurrent = () => {
    if (run.controller.signal.aborted) throw new DOMException('Import canceled', 'AbortError');
    if (!_rapierMutationStampIsCurrent(run.stamp)) {
      run.controller.abort();
      throw new Error('The document changed; import the file again.');
    }
  };
  try {
    const words = kind === 'ora' ? 'Opening document' : kind === 'textpack' ? 'Importing TextPack' : kind === 'pdf' ? 'Importing PDF' : 'Importing Word';
    const onProgress = progress => _rapierImportProgress(run, words,
      typeof progress === 'number' ? progress : Number.isFinite(progress?.fraction) ? progress.fraction :
        progress?.pages > 0 ? (progress.page - 1) / progress.pages : null);
    if ((kind === 'ora' || kind === 'textpack') && !globalThis.RapierImageArchive && typeof RapierParts !== 'undefined') {
      if (typeof _rapierPartReady === 'function') { if (!await _rapierPartReady('archive', 'Archive')) return null; }
      else await RapierParts.need('archive');
    }
    const work = globalThis.RapierImageArchive
      ? globalThis.RapierImageArchive.createImportWork({signal: run.controller.signal, checkCurrent, onProgress})
      : (() => {
        let sliceStart = performance.now();
        const check = () => { run.controller.signal.throwIfAborted(); checkCurrent(); };
        return {
          signal: run.controller.signal,
          check,
          progress(value) { check(); onProgress(value); },
          async checkpoint() {
            check();
            if (performance.now() - sliceStart < 12) return;
            await new Promise(resolve => setTimeout(resolve, 0));
            sliceStart = performance.now();
            check();
          },
        };
      })();
    const textBytes = async text => {
      let bytes = 0;
      const encoder = new TextEncoder();
      for (let start = 0; start < text.length;) {
        await work.checkpoint();
        let end = Math.min(text.length, start + 65536);
        if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
        const part = text.slice(start, end);
        if (!RapierTextCodec.isDocumentFragment(part)) throw new Error('document is not plain UTF-8 text');
        bytes += encoder.encode(part).length;
        if (bytes > RapierTextCodec.maxDocumentBytes) throw new Error('document is too large for Rapier (max 64 MiB)');
        start = end;
      }
      work.check();
      return bytes;
    };
    if (kind === 'ora') {
      _rapierImportProgress(run, words);
      const picture = await RapierImageArchive.readOpenRaster(file, {work});
      const asset = await RapierImageAssets.createAsset(picture.bytes, undefined, {codec: picture.codec});
      checkCurrent();
      const base = String(name).replace(/\.ora$/i, '').replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'imported';
      const occurrence = '![' + RapierImageAssets.escapeImageAlt(base) + '][' + asset.label + ']';
      const text = RapierImageAssets.appendAssetText(occurrence, asset).source;
      return {text, filename: base + '.md', admittedBytes: await textBytes(text), importStamp: run.stamp, warnings: []};
    }
    if (kind === 'pdf' && !await _rapierPdfPart('PDF import')) return null;
    if (kind === 'pdf') {
      const original = await globalThis.RapierPdf.readAttachedSource(file, {checkCurrent, signal: run.controller.signal});
      if (original) {
        checkCurrent();
        const text = original.canonical, admittedBytes = await textBytes(text);
        const filename = String(original.filename).replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'imported.md';
        return {text, filename, admittedBytes, importStamp: run.stamp, warnings: original.warnings,
          importSummary: 'PDF source restored'};
      }
    }
    if (kind === 'textpack') {
      _rapierImportProgress(run, 'Importing TextPack');
      const text = await _rapierReadTextPackDocument(file, {work, profile: RapierPreferences.read('imageStorage')});
      checkCurrent();
      const base = String(name).replace(/\.(textpack|zip)$/i, '').replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'imported';
      return {text, filename: base + '.md', admittedBytes: await textBytes(text),
        importStamp: run.stamp, importSummary: 'TextPack imported'};
    }
    let asksPictures = true;
    if (kind === 'docx') {
      if (!globalThis.RapierDocxImport && typeof RapierParts !== 'undefined') await RapierParts.need('word');
      const looked = await globalThis.RapierDocxImport.readDocx(file, {name, checkCurrent, signal: work.signal, work, inspect: true});
      await work.checkpoint();
      if (typeof looked.canonical === 'string') {
        const admittedBytes = await textBytes(looked.canonical);
        const stem = String(name).replace(/\.docx$/i, '').replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'imported';
        return {text: looked.canonical, filename: stem + '.md', admittedBytes, importStamp: run.stamp, warnings: [], importSummary: 'Word source restored'};
      }
      asksPictures = looked.pictures > 0;
    }
    const fields = kind === 'pdf' ? [{label: 'import as', type: 'select', value: 'text', options: [
      {value: 'text', label: 'Editable text'}, {value: 'pages', label: 'Page images'},
    ]}] : [];
    if (asksPictures) fields.push({label: 'Keep original image format', type: 'toggle', value: RapierPreferences.read('imageStorage') === 'original'});
    const values = !fields.length ? [] : quiet ? fields.map(field => field.type === 'toggle' && original || field.value) : await _rapierImportFields({title: 'import ' + kind.toUpperCase(),
      description: kind === 'pdf'
        ? 'Editable text reconstructs text and pictures; check the reading order. Page images preserve appearance. Pictures use JPEG XL unless the original format is kept.'
        : 'Create an editable copy with headings, lists, tables, alignment and pictures. Pictures use JPEG XL unless the original format is kept.',
      fields, okLabel: 'import'});
    if (!values) return null;
    checkCurrent();
    const profile = asksPictures && values.at(-1) ? 'original' : 'jxl';
    const mode = kind === 'pdf' ? values[0] : null;
    if (kind === 'pdf' && !await _rapierEnsurePdfImportPlugin(run)) return null;
    checkCurrent();
    const assets = new Map(), converted = new Map(), imageWarnings = new Set();
    let imageCount = 0, embeddedChars = 0, asked = 0;
    const embedImage = async image => {
      const turn = image.turn ?? asked++;
      await work.checkpoint();
      let bytes = image.bytes instanceof Uint8Array ? image.bytes : new Uint8Array(image.bytes);
      if (!bytes.length || bytes.length > RapierImageAssets.PICTURE_BYTES) throw new Error('Images must be smaller than 16 MiB.');
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      checkCurrent();
      if (typeof _rapierPictureWithoutPlace !== 'function' && typeof RapierParts !== 'undefined' && RapierParts.has('imagetools')) await RapierParts.need('imagetools');
      const transform = _rapierCanonicalImportedTransform(image.transform);
      const key = RapierBundleIO.toBase64(new Uint8Array(digest)) + ':' + JSON.stringify(transform);
      if (!converted.has(key)) converted.set(key, (async () => {
        ++imageCount;
        bytes = await _rapierPictureWithoutPlace(bytes, work.signal);
        const isJxl = RapierImageAssets.isJxl(bytes), info = isJxl ? RapierImageAssets.inspectJPEGXL(bytes, false, {animatedPixels: RapierImageAssets.PLAYBACK_PIXELS}) : image.mime === 'image/svg+xml' ? null : RapierImageAssets.inspectRaster(bytes, {maximumPixels: RapierImageAssets.ASSET_PIXELS});
        const effort = image.count > 10 ? info?.width * info?.height <= 2e5 ? 3 : 5 : 7;
        const raster = profile => _rapierNormaliseRaster(null, profile, transform, {
          input: {bytes, isJxl, info, mime: isJxl ? 'image/jxl' : info.type}, signal: work.signal, effort,
          progress: () => work.check(),
        });
        let normalized = info ? await raster(profile) : await _rapierNormaliseVector(null, {input: {bytes, info: RapierImageAssets.inspectSVG(bytes)}, signal: work.signal});
        if (info && !transform && profile === 'jxl' && normalized.bytes > bytes.length) normalized = await raster('original');
        await work.checkpoint();
        if (!assets.has(normalized.asset.id)) {
          const {id, label, url, title} = normalized.asset;
          assets.set(id, {id, label, url, title, turn});
          embeddedChars += normalized.asset.block.length;
        }
        if (embeddedChars > (globalThis.RapierImageArchive ? globalThis.RapierImageArchive.ARCHIVE_LIMITS.bytes : archiveByteLimit))
          throw new Error('The embedded pictures exceed 128 MiB.');
        return {id: normalized.asset.id, reference: normalized.asset.label, url: normalized.asset.url, width: normalized.width, height: normalized.height};
      })());
      const normalized = await converted.get(key), kept = assets.get(normalized.id);
      kept.turn = Math.min(kept.turn, turn);
      if (image.displayWidth > 0 && image.displayHeight > 0 &&
          Math.abs(normalized.width / normalized.height / (image.displayWidth / image.displayHeight) - 1) > .03)
        imageWarnings.add('Stretched pictures use their natural proportions in Markdown.');
      return kind === 'docx' ? {reference: normalized.reference, url: normalized.url} : normalized.reference;
    };
    const imagesAtOnce = globalThis.matchMedia?.('(pointer: coarse)').matches || globalThis.navigator?.deviceMemory <= 4 ? 1 : 4;
    _rapierImportProgress(run, words);
    const reader = kind === 'docx' ? globalThis.RapierDocxImport.readDocx : mode === 'text' && await _rapierPartReady('words') ? globalThis.RapierPictureWords.readPdf : globalThis.RapierPdf.readPdf;
    const result = await reader(file, {name, mode, embedImage, imagesAtOnce, checkCurrent, signal: work.signal, onProgress, work, plain});
    await work.checkpoint();
    const ordered = [...assets.values()].sort((a, b) => a.turn - b.turn);
    let text = result.canonical;
    if (typeof text !== 'string') {
      const inert = document.createElement('template');
      inert.innerHTML = result.html;
      const expectedImages = _rapierImportedImageSources(inert.content, assets, true);
      await work.checkpoint();
      if (kind === 'pdf') {
        const parts = [], chunk = document.createDocumentFragment();
        let characters = 0;
        for (const node of [...inert.content.childNodes]) {
          chunk.append(node); characters += node.textContent.length;
          if (characters < 16000) continue;
          parts.push(turndown.turndown(chunk).trim());
          chunk.replaceChildren(); characters = 0;
          await work.checkpoint();
        }
        if (chunk.childNodes.length) parts.push(turndown.turndown(chunk).trim());
        text = parts.filter(Boolean).join('\n\n');
      } else text = turndown.turndown(inert.content).trim();
      await work.checkpoint();
      text = (await _rapierAppendImportedImageAssets(text, ordered.filter(asset => text.includes('[' + asset.label + ']')), work)).source;
      const actualImages = _rapierImportedMarkdownImageSources(text, assets);
      if (actualImages.length !== expectedImages.length || actualImages.some((src, index) => src !== expectedImages[index]))
        throw new Error('The pictures could not all be preserved in Markdown. The current document is unchanged.');
      text += text.endsWith('\n') ? '' : '\n';
      if (kind === 'docx') text = globalThis.RapierDocxImport.finishDocxMarkdown(text, result, {convertHtml: html => turndown.turndown(html)});
      if (kind === 'docx' && /^ {0,3}\[[^\]\n]+\]: data:image\/gif;/m.test(text)) text = (await _rapierDocumentObjects.materialize(text, {signal: work.signal})).source;
      if (!text.trim()) throw new Error(kind === 'pdf' ? 'This PDF has no editable text. Import it as page images.' : 'This document has no supported content.');
    }
    const admittedBytes = await textBytes(text);
    checkCurrent();
    const warnings = [...new Set([...(result.warnings || []).map(row => typeof row === 'string' ? row : row.message).filter(Boolean), ...imageWarnings])];
    const baseName = String(name).replace(/\.(docx|pdf)$/i, '').replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'imported';
    return {text, filename: baseName + '.md', admittedBytes, importStamp: run.stamp, pdfCopy: kind === 'pdf', imageStorage: imageCount ? profile : null, warnings,
      importSummary: kind.toUpperCase() + ' imported' + (imageCount ? ' · ' + imageCount + ' embedded picture' + (imageCount === 1 ? '' : 's') : '')};
  } catch (error) {
    error.rapierImport = true;
    throw error;
  } finally {
    run.controller.abort(); run.banner?.end();
    if (_rapierDocumentImport.active === run) _rapierDocumentImport.active = null;
    _rapierPdfSettingsRefresh();
  }
}

function _rapierAcceptDocumentImport(result) {
  if (result.imageStorage) RapierPreferences.write('imageStorage', result.imageStorage);
  const said = result.importSummary || 'Document imported', warnings = result.warnings || [];
  if (!warnings.length) { showToast(said, 'success'); return; }
  showToast(said + ' · ' + warnings.length + (warnings.length === 1 ? ' note' : ' notes'), 'info',
    {label: 'Show', stay: true, fn: () => _rapierInfoSheetShow('import notes', warnings)});
}

async function _rapierOpenImportedFile(file, name = file?.name || '', options = {}) {
  try {
    const result = await _rapierReadImportedDocument(file, name);
    if (!result) return false;
    if (options.expectedMutationStamp && !_rapierMutationStampIsCurrent(options.expectedMutationStamp)) {
      showToast('Document changed. Open the file again.', 'info'); return false;
    }
    const bom = result.text.charCodeAt(0) === 0xFEFF;
    if (result.pdfCopy) {
      const initial = RapierLedger.exportLedger({text: '', records: [], revision: 0, complete: true,
        documentAuthority: _rapierCreateDocumentAuthority(), metadata: {filename: result.filename, docKind: 'markdown'}});
      const carriedLedger = RapierLedger.replaceLedgerText(initial, bom ? result.text.slice(1) : result.text,
        {actor: {kind: 'human', id: 'human'}, operation: 'document.import-pdf'});
      options = {...options, carriedLedger, documentAuthority: carriedLedger.documentAuthority};
    }
    const work = _rapierProgressTask({label: 'Opening document', after: 0, signal: options.signal});
    let opened;
    try {
      opened = await rapierOpenPlatformPayload({name: result.filename, text: bom ? result.text.slice(1) : result.text,
        admittedBytes: result.admittedBytes - (bom ? 3 : 0), bom, transient: true}, {...options, work, expectedMutationStamp: result.importStamp});
    } finally { work.end(); }
    if (opened) _rapierAcceptDocumentImport(result);
    return !!opened;
  } catch (error) {
    const fault = /^(?:Type|Range|Reference|Syntax)Error$/.test(error?.name);
    if (fault) console.error(error);
    if (error.name !== 'AbortError') showToast(fault ? 'Couldn’t import.' : _rapierErrorWords(error, 'Couldn’t import.'), 'error');
    return false;
  }
}
function _rapierImportedImageSources(root, assets, sourceTokens) {
  const sources = [];
  const visit = node => {
    if (sourceTokens && node.nodeType === 1 && node.hasAttribute('data-rapier-source')) {
      const source = _rapierRenderModule('render-markdown')._rapierSourceTokenValue(node);
      if (source !== null && /^(?:<table[ >]|<section class="footnotes">)/i.test(source)) {
        const fragment = document.createElement('template');
        fragment.innerHTML = source;
        for (const child of fragment.content.childNodes) visit(child);
        return;
      }
    }
    if (node.nodeName === 'IMG') {
      const label = node.getAttribute('data-rapier-asset');
      const url = label ? assets.get(RapierImageAssets.normalizeLabel(label))?.url : node.getAttribute('src');
      if (!RapierImageAssets.dataImage(url)) throw new Error('An imported picture is missing its embedded source.');
      sources.push(md.normalizeLink(url));
    }
    for (const child of node.childNodes || []) visit(child);
  };
  visit(root);
  return sources;
}

function _rapierImportedMarkdownImageSources(text, assets) {
  const sources = [];
  const visit = tokens => { for (const token of tokens) {
    if (token.type === 'image') sources.push(token.attrGet('src') || '');
    else if ((token.type === 'html_block' || token.type === 'html_inline') && /<img(?:\s|\/|>)/i.test(token.content)) {
      const fragment = document.createElement('template');
      fragment.innerHTML = token.content;
      sources.push(..._rapierImportedImageSources(fragment.content, assets, false));
    } else if (token.children) visit(token.children);
  }};
  visit(md.parse(text, {}));
  return sources;
}

function _rapierImageSources(...args) { return _rapierRenderModule('render')._rapierImageSources(...args); }

function _rapierApplyImageDestinationEdits(source, edits) {
  let end = source.length;
  const parts = [];
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    if (!Number.isSafeInteger(edit.start) || !Number.isSafeInteger(edit.end) || edit.start < 0 ||
        edit.end < edit.start || edit.end > end || source.slice(edit.start, edit.end) !== edit.source)
      throw new Error('An image source range could not be preserved');
    parts.push(source.slice(edit.end, end), String(edit.text));
    end = edit.start;
  }
  parts.push(source.slice(0, end));
  return parts.reverse().join('');
}

function _rapierAssertTextPackResources(source, files, parsed, htmlOnly = false) {
  const resource = value => {
    const raw = String(value || '').trim();
    if (!raw || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(raw)) return null;
    try {
      const path = decodeURIComponent(new URL(raw, 'https://rapier-textpack.invalid/').pathname.slice(1));
      return files.has(path) ? path : null;
    } catch (_) { return null; }
  };
  const reject = path => { throw new Error('Unsupported package resource: ' + path + '. Its link cannot be preserved in self-contained Markdown.'); };
  const html = [];
  const inspectLinks = tokens => {
    for (const token of tokens || []) {
      if (token.type === 'link_open') {
        const path = resource(token.attrGet('href'));
        if (path) reject(path);
      }
      if (htmlOnly && (token.type === 'html_block' || token.type === 'html_inline')) html.push(token.content);
      if (token.type !== 'image' && token.children) inspectLinks(token.children);
    }
  };
  inspectLinks(parsed.tokens);

  const template = document.createElement('template');
  template.innerHTML = _rapierRenderModule('render-sanitize').sanitizeRapierHtml(htmlOnly ? html.join('\n') : md.renderer.render(parsed.tokens, md.options, parsed.env), 'export');
  for (const element of template.content.querySelectorAll('img,[data-rapier-remote-src]')) {
    const label = element.getAttribute('data-rapier-asset');
    const destination = element.getAttribute('data-rapier-image-url') || element.getAttribute('data-rapier-remote-src') || element.getAttribute('src') ||
      (label ? parsed.assets.assets.get(label)?.url : '') || '';
    if (!_rapierRenderModule('render-sanitize')._rapierSafeRasterDataUrl(destination))
      throw new Error('An image resource cannot be embedded from this bundle');
  }
  const attributes = ['src', 'href', 'poster', 'xlink:href', 'data-rapier-remote-src'];
  for (const element of template.content.querySelectorAll('[src],[href],[srcset],[poster],[xlink\\:href],[data-rapier-remote-src]')) {
    if (element.closest('pre,code')) continue;
    for (const attribute of attributes) {
      const path = resource(element.getAttribute(attribute));
      if (path) reject(path);
    }
    const srcset = element.getAttribute('srcset') || '';
    for (let at = 0; at < srcset.length;) {
      while (at < srcset.length && /[\t\n\f\r ,]/.test(srcset[at])) at++;
      const start = at;
      while (at < srcset.length && !/[\t\n\f\r ]/.test(srcset[at])) at++;
      const value = srcset.slice(start, at);
      const path = resource(value.replace(/,+$/, ''));
      if (path) reject(path);
      if (value.endsWith(',')) continue;
      let depth = 0;
      while (at < srcset.length) {
        const character = srcset[at++];
        if (character === '(') depth++;
        else if (character === ')' && depth) depth--;
        else if (character === ',' && !depth) break;
      }
    }
  }
}

async function _rapierReadTextPackDocument(file, options = {}) {
  if (!globalThis.RapierImageArchive && typeof RapierParts !== 'undefined') {
    if (typeof _rapierPartReady === 'function') { if (!await _rapierPartReady('archive', 'Archive')) throw new DOMException('Import canceled', 'AbortError'); }
    else await RapierParts.need('archive');
  }
  const {profile} = options;
  const work = options.work || globalThis.RapierImageArchive.createImportWork(options);
  const bundle = await globalThis.RapierImageArchive.openTextBundle(file, {work});
  try {
    const textOptions = {bomSeparated: true, signal: work.signal, yield: () => work.checkpoint()};
    let source = await RapierTextCodec.normalizeDocumentAsync(bundle.markdown, undefined, textOptions);
    await work.checkpoint();
    const env = {}, tokens = md.parse(source, env), originalAssets = globalThis.RapierImageAssets.documentAssets(source);
    const body = _rapierSplitOpeningFrontmatter(source).body, bodyEnv = body === source ? env : {};
    _rapierAssertTextPackResources(source, bundle.assets,
      {tokens: body === source ? tokens : md.parse(body, bodyEnv), env: bodyEnv, assets: originalAssets}, true);
    const replacements = [], embedded = [], converted = new Map(), needed = new Map();
    const localAsset = destination => {
      if (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(destination)) return null;
      const suffix = destination.search(/[?#]/), bare = suffix >= 0 ? destination.slice(0, suffix) : destination;
      let path;
      try { path = decodeURIComponent(bare).replace(/^\.\//, ''); }
      catch (_) { throw new Error('Invalid bundle image path'); }
      if (!bundle.assets.has(path)) throw new Error('Image bytes are missing from the bundle: ' + path);
      if (suffix >= 0) throw new Error('A bundle image query or fragment cannot be preserved when embedding: ' + path);
      if (!needed.has(path)) needed.set(path, {path});
      return needed.get(path);
    };
    for (const destination of _rapierImageSources(tokens)) {
      if (_rapierRenderModule('render-sanitize')._rapierSafeRasterDataUrl(destination)) continue;
      if (!localAsset(destination)) throw new Error('The bundle does not contain bytes for an external image');
    }
    const destinations = _rapierImageDestinations(source, destination => !!localAsset(destination));
    for (const record of needed.values()) {
      const bytes = await bundle.readAsset(record.path);
      record.mime = [...RAPIER_RASTER_MIMES, 'image/svg+xml'].find(type => _rapierRenderModule('render-sanitize')._rapierVerifyRasterBytes(bytes, type));
      if (!record.mime) throw new Error('Unsupported bundle image: ' + record.path);
      const owner = globalThis.RapierImageAssets;
      if (!bytes.length || bytes.length > owner.PICTURE_BYTES) throw new Error('Images must be smaller than 16 MiB.');
      record.isJxl = record.mime === 'image/jxl';
      record.info = record.mime === 'image/svg+xml' ? owner.inspectSVG(bytes) : record.isJxl ? owner.inspectJPEGXL(bytes, false, {animatedPixels: owner.PLAYBACK_PIXELS}) : owner.inspectRaster(bytes, {maximumPixels: owner.ASSET_PIXELS});
      await work.checkpoint();
    }
    await bundle.verify();
    await work.checkpoint();
    const ready = [], aliases = new Map([...originalAssets.assets.values()].map(row => [row.url + '\n' + row.title, row.label]));
    let completed = 0;
    for (const image of destinations) {
      await work.checkpoint();
      const record = localAsset(image.destination), {path, mime} = record, title = image.image?.title || '';
      const key = path + '\n' + title;
      if (!converted.has(key)) {
        const input = {...record, bytes: await bundle.readAsset(path)};
        const conversion = {input, title, signal: work.signal,
          progress: fraction => { work.check(); work.onProgress?.({fraction: .2 + .6 * (completed + fraction) / destinations.length}); }};
        if ((mime === 'image/svg+xml' ? typeof _rapierNormaliseVector : typeof _rapierNormaliseRaster) !== 'function' && typeof RapierParts !== 'undefined' && RapierParts.has('imagetools')) await RapierParts.need('imagetools');
        const normalized = mime === 'image/svg+xml' ? await _rapierNormaliseVector(null, conversion) :
          await _rapierNormaliseRaster(null, profile, null, {...conversion, input: {...input, bytes: await _rapierPictureWithoutPlace(input.bytes, work.signal)}});
        const {id, label, url, title: assetTitle} = normalized.asset;
        converted.set(key, {dataUrl: normalized.dataUrl, reference: normalized.reference, asset: {id, label, url, title: assetTitle}});
        await work.checkpoint();
      }
      const normalized = converted.get(key);
      ready.push({image, normalized});
      if (!image.image) {
        replacements.push({...image, text: normalized.dataUrl});
        aliases.set(normalized.dataUrl + '\n' + image.title, image.reference);
      }
      work.onProgress?.({fraction: .2 + .6 * ++completed / destinations.length});
    }
    for (const {image, normalized} of ready) {
      if (!image.image) continue;
      const key = normalized.dataUrl + '\n' + (normalized.asset.title || '');
      let label = aliases.get(key);
      if (!label) { label = normalized.reference; aliases.set(key, label); embedded.push(normalized.asset); }
      const start = image.image.altEnd + 1, end = image.image.tokenEnd;
      replacements.push({start, end, source: source.slice(start, end), text: '[' + label + ']'});
    }
    source = _rapierApplyImageDestinationEdits(source, replacements);
    const assembled = await _rapierAppendImportedImageAssets(source, embedded, work);
    source = await RapierTextCodec.normalizeDocumentAsync(assembled.source, undefined, textOptions);
    await work.checkpoint();
    const finalEnv = {}, finalTokens = md.parse(source, finalEnv);
    if ([..._rapierImageSources(finalTokens)].some(destination => !_rapierRenderModule('render-sanitize')._rapierSafeRasterDataUrl(destination)))
      throw new Error('Some bundle images could not be embedded without changing source');
    const finalBody = _rapierSplitOpeningFrontmatter(source).body, finalBodyEnv = finalBody === source ? finalEnv : {};
    _rapierAssertTextPackResources(source, bundle.assets,
      {tokens: finalBody === source ? finalTokens : md.parse(finalBody, finalBodyEnv), env: finalBodyEnv, assets: assembled.assets});
    await work.checkpoint();
    work.onProgress?.({fraction: 1});
    return source;
  } finally { bundle.close(); }
}
