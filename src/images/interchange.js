const _rapierPlaceless = new Map();
async function _rapierSourceWithoutPlace(source, metadata, signal) {
  if (metadata?.docKind !== 'markdown') return source;
  return RapierWordRecord.picturesWritten(source, async url => {
    const comma = url.indexOf(',') + 1;
    let bytes;
    try { bytes = globalThis.RapierImageAssets.decodeDataImage(url); } catch (_) { return url; }
    const key = RapierBundleIO.toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
    if (!_rapierPlaceless.has(key)) {
      if (typeof _rapierPictureWithoutPlace !== 'function' && !await _rapierPartReady('imagetools')) throw new Error('The picture tools did not load.');
      const clean = await _rapierPictureWithoutPlace(bytes, signal);
      if (_rapierPlaceless.size > 63) _rapierPlaceless.delete(_rapierPlaceless.keys().next().value);
      _rapierPlaceless.set(key, clean === bytes ? '' : RapierBundleIO.toBase64(clean));
    }
    const clean = _rapierPlaceless.get(key);
    return clean ? url.slice(0, comma) + clean : url;
  });
}
async function _rapierInterchangeFonts(snapshot, comparison) {
  const base = comparison && snapshot.comparisonBase && RapierLedgerCarried.readBase(snapshot.comparisonBase);
  const away = async text => snapshot.prepared === true || typeof _rapierSourceWithoutPlace !== 'function' ? text
    : _rapierSourceWithoutPlace(text, snapshot.metadata, snapshot.work?.signal);
  const before = base && await away(base.text);
  return {...snapshot, canonical: snapshot.prepared === true ? snapshot.canonical : await _rapierDocumentFonts.materialize(await away(snapshot.canonical)),
    ...(base ? {comparisonBase: await _rapierDocumentFonts.materialize(before === base.text ? base : {...base, text: before, sha256: RapierLedger.sha256(before)}, {comparison: true})} : {})};
}

async function _rapierMathOfferAnswered(canonical, {loadMath = false, signal = null} = {}) {
  const provider = typeof _rapierProviders === 'undefined' ? null : _rapierProviders.math;
  if (!provider || provider.status === 'ready' || typeof _rapierPortableRequiredPlugins !== 'function' || !_rapierPortableRequiredPlugins(canonical).has('math')) return;
  if (loadMath) {
    await provider.install();
    if (provider.status !== 'ready') throw Object.assign(new Error('Rapier Math could not load, so the equations cannot be written.'), {code: 'math_unavailable'});
    return;
  }
  if (typeof _rapierUiMath === 'undefined') return;
  _rapierUiMath.request(true);
  while (provider.status !== 'ready' && !(_rapierUiMath.dismissed && !_rapierUiMath.busy())) {
    signal?.throwIfAborted();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function _rapierPrepareInterchangeContext(options, captured, progress = null) {
  const work = options?.work || captured?.work || null;
  let parsed;
  const offlinePage = ['share', 'standalone', 'page'].includes(options?.kind) || options?.format === 'html';
  let snapshot = captured || {canonical: _rapierGetCanonicalText(), metadata: _rapierGetDocumentMetadata(), plain: _rapierPlainLayout()};
  if (snapshot.metadata.docKind === 'markdown' && !options?.comparison) snapshot = await _rapierInterchangeFonts(snapshot, offlinePage);
  work?.signal?.throwIfAborted();
  if (!offlinePage && snapshot.metadata.docKind === 'markdown') await _rapierMathOfferAnswered(snapshot.canonical, {loadMath: options?.loadMath === true || snapshot.loadMath === true, signal: work?.signal});
  if (offlinePage && options?.kind !== 'page' && snapshot.metadata.docKind === 'markdown') {
    const needed = new Set();
    const visit = tokens => { for (const token of tokens) {
      if (token.type === 'math_inline' || token.type === 'math_block') needed.add('math');
      if (token.type === 'fence' && token.meta?.rapierFenceClosed !== false &&
          String(token.info || '').trim().split(/\s+/)[0].toLowerCase() === 'mermaid' &&
          globalThis.RapierFlowchart?.parseFlowchart(token.content).ok !== true) {
        needed.add('mermaid');
        if (_rapierProviders.mermaid?.requiresMath?.(token.content)) needed.add('math');
      }
      if (token.children) visit(token.children);
    }};
    const body = _rapierSplitOpeningFrontmatter(snapshot.canonical).body;
    const renderModForParse = _rapierRenderModule('render-markdown');
    const parseEnv = _rapierMarkdownEnvironment();
    parsed = work ? await _rapierExportParse(body, {work})
      : typeof renderModForParse?._rapierParseMarkdownAsync === 'function'
        ? {tokens: await renderModForParse._rapierParseMarkdownAsync(body, parseEnv), env: parseEnv}
        : {tokens: md.parse(body, parseEnv), env: parseEnv};
    visit(parsed.tokens);
    await Promise.all([...needed].map(async key => {
      const provider = _rapierProviders[key];
      if (!provider) throw new Error('The ' + key + ' renderer is unavailable.');
      if (provider.status !== 'ready') await provider.install();
      if (provider.status !== 'ready') throw new Error('The ' + key + ' renderer could not start.');
    }));
  }
  const renderMod = _rapierRenderModule('render-markdown');
  const preparedRoot = snapshot.metadata?.docKind === 'markdown' && typeof renderMod?._rapierRenderSemanticRootAsync === 'function'
    ? await renderMod._rapierRenderSemanticRootAsync(snapshot.canonical, snapshot.metadata, {work, parsed, authoredTableDirection: options?.format === 'docx', parseWork: !work}) : null;
  if (work?.yield) await work.yield();
  const context = _rapierBuildInterchangeContext(options, snapshot, preparedRoot);
  context.imageSubstitutions = new Map();
  if (work?.yield) await work.yield();
  await globalThis.RapierEmbeddedImages.materialize(context.semanticRoot, context.canonical, context.imageSubstitutions,
    {compat: context.imageCompat !== false, drawn: options?.print === true, progress: progress || (work ? fraction => work.onProgress?.(.6 + .1 * fraction) : null), signal: work?.signal || options?.signal, work});
  if (context.metadata.docKind === 'markdown') {
    if (work?.yield) await work.yield();
    const objects = await _rapierDocumentObjects.materialize(context.canonical, {root: context.semanticRoot, signal: work?.signal || options?.signal,
      strict: options?.preserveObjects !== true});
    if (options?.preserveObjects !== true) context.canonical = objects.source;
  }
  if (work?.yield) await work.yield();
  const images = [...context.semanticRoot.querySelectorAll('img')];
  context.stats.embeddedImages = images.filter(image => /^data:image\//i.test(image.getAttribute('src') || '')).length;
  context.stats.unresolvedImages = images.filter(image => !/^data:image\//i.test(image.getAttribute('src') || '')).length;
  context.stats.embeddedImageBytes = images.reduce((total, image) =>
    total + (globalThis.RapierImageAssets.dataImage(image.getAttribute('src') || '')?.byteLength || 0), 0);
  return context;
}


function _rapierImageReferences(source, context = source, includeLinks = false) {
  const env = globalThis.RapierImageAssets.imageEnvironment(context), ids = new Set();
  const visit = tokens => { for (const token of tokens || []) {
    if (token.type === 'image' && token.meta?.mdImage?.reference) ids.add(token.meta.mdImage.reference);
    else if (token.children) visit(token.children);
  }};
  visit(md.parse(source, env));
  if (includeLinks) for (const row of env.__rapierInlineCandidates || []) {
    if (row.kind === 'link-reference-use' || row.kind === 'image-reference-use') ids.add(md.utils.normalizeReference(row.rawKey));
  }
  return ids;
}

function _rapierImageDestinations(...args) { return _rapierRenderModule('render')._rapierImageDestinations(...args); }



function _rapierCompleteImageExcerpt(excerpt, source) {
  const assets = globalThis.RapierImageAssets;
  const existing = assets.parseAssets(excerpt), parsed = assets.documentAssets(source);
  let text = excerpt;
  for (const id of _rapierImageReferences(excerpt, source, true)) {
    if (existing.references[id]) continue;
    const record = parsed.assets.get(id);
    if (!record) continue;
    if (record.status !== 'unverified') throw new Error('The excerpt contains an unavailable embedded image');
    text += '\n\n' + source.slice(record.start, record.end);
  }
  const root = _rapierRenderModule('render-markdown')._rapierRenderSemanticRoot(text, {docKind: 'markdown'});
  const copied = new Set();
  for (const image of root.querySelectorAll('img')) {
    if (!image.hasAttribute('data-rapier-html')) {
      const id = image.getAttribute('data-rapier-asset'), url = id ? parsed.assets.get(assets.normalizeLabel(id))?.url :
        image.getAttribute('data-rapier-image-url') || image.getAttribute('src');
      if (!url || !assets.imageAnimation(url)?.animated) continue;
      image.dataset.rapierAnimation = url;
    }
    const label = globalThis.RapierRenderMarkdown.objectPosterLabel(image), id = assets.normalizeLabel(label);
    const record = parsed.assets.get(id);
    if (!record || existing.references[id] || copied.has(id) || !/^object-poster-v1 /.test(record.title)) continue;
    copied.add(id); text += '\n\n' + source.slice(record.start, record.end);
  }
  return text;
}

function _rapierReuseDocumentAssets(markdown, source) {
  const text = String(markdown ?? '');
  if (!text.includes(']:')) return text;
  const owner = globalThis.RapierImageAssets;
  let pasted, current;
  try { pasted = owner.parseAssets(text); current = owner.documentAssets(String(source ?? '')); } catch (_) { return text; }
  if (!pasted?.blocks?.length || !current?.assets?.size) return text;
  const byBytes = new Map(current.assets.values().map(row => [row.url + '\n' + row.title, row]));
  const used = new Set([...Object.keys(current.references), ...Object.keys(pasted.references)]);
  const renames = new Map(), edits = [];
  for (const row of pasted.blocks) {
    if (!row.active) continue;
    const same = byBytes.get(row.url + '\n' + row.title);
    if (same) {
      if (same.id !== row.id) renames.set(row.id, /^[ \t]*\[((?:\\.|[^\]\\])*)\]:/.exec(same.source)?.[1] ?? same.label);
      edits.push({start: row.start, end: row.end, drop: true});
    } else if (current.references[row.id]) {
      const spelled = /^[ \t]*\[((?:\\.|[^\]\\])*)\]:/.exec(row.source)?.[1] ?? row.label;
      let n = 2, label = spelled + '-' + n;
      while (used.has(owner.normalizeLabel(label))) label = spelled + '-' + ++n;
      used.add(owner.normalizeLabel(label)); renames.set(row.id, label);
      const open = text.indexOf('[', row.start), close = text.indexOf(']:', open);
      edits.push({start: open + 1, end: close, text: label});
    }
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    if (!edit.drop) { out = out.slice(0, edit.start) + edit.text + out.slice(edit.end); continue; }
    const tail = /^[ \t]*(?:\r\n?|\n)?/.exec(out.slice(edit.end))[0], atEnd = !out.slice(edit.end + tail.length).trim();
    const blank = atEnd ? /(?:\r\n?|\n){2}$/.exec(out.slice(0, edit.start))?.[0] || '' : '';
    out = out.slice(0, edit.start - blank.length) + (atEnd ? '' : out.slice(edit.end + tail.length));
  }
  if (!renames.size) return out;
  return out.replace(/!\[((?:\\.|[^\]\\\n])*)\](?:\[((?:\\.|[^\]\\\n])*)\])?(?!\()/g, (all, alt, label) => {
    const id = owner.normalizeLabel(label == null || label === '' ? alt : label), next = renames.get(id);
    return next == null ? all : '![' + alt + '][' + next + ']';
  });
}

async function _rapierAppendImportedImageAssets(source, pending, work) {
  const owner = globalThis.RapierImageAssets, existing = owner.documentAssets(source);
  const identities = new Set(existing.assets.values().map(row => row.url + '\n' + row.title));
  const additions = new Map(), blocks = [];
  for (const asset of pending) {
    await work.checkpoint();
    if (!asset || owner.normalizeLabel(asset.label) !== asset.id) throw new Error('image_source_invalid');
    const identity = asset.url + '\n' + (asset.title || '');
    if (identities.has(identity)) continue;
    const previous = additions.get(asset.id) || existing.references[asset.id];
    if (previous) {
      if (previous.href !== asset.url || (previous.title || '') !== (asset.title || '')) throw new Error('image_label_conflict');
      continue;
    }
    blocks.push(owner.serializeAsset(asset));
    additions.set(asset.id, {href: asset.url, title: asset.title || ''});
    identities.add(identity);
  }
  if (!blocks.length) return {source, assets: existing};
  const eol = /\r\n|\n|\r/.exec(source)?.[0] || '\n', tail = /(?:\r\n?|\n)[ \t]*$/.exec(source);
  const separator = !source || tail && /[\r\n][ \t]*$/.test(source.slice(0, tail.index)) ? '' : tail ? eol : eol + eol;
  const suffix = separator + blocks.join(eol + eol) + eol;
  if (source.length + suffix.length > owner.IMAGE_LIMITS.sourceChars) throw new Error('image_source_limit');
  source += suffix;
  await work.checkpoint();
  const assets = owner.documentAssets(source);
  for (const [id, expected] of additions) {
    if (assets.references[id]?.href !== expected.href) throw new Error('image_appendix_not_available');
  }
  return {source, assets};
}

