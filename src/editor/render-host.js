const _rapierRenderOwners = {};
function _rapierRenderModule(kind) {
  return md ? _rapierRenderOwners[kind] ||= _rapierBindRenderOwner(kind) : _rapierBindRenderOwner(kind);
}
function _rapierBindRenderOwner(kind) {
  switch (kind) {
    case 'render': return globalThis.RapierRender.createRenderer({
      materializeDocumentFonts: async (source, options) => { if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share'); return globalThis.RapierExportFonts.materializeDocumentFonts(source, options); },
      validateFont: async (bytes, options) => { if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share'); return globalThis.RapierExportFonts.validateFont(bytes, options); },
      houseFontCss: async (source, options) => { if (!/gothic web|851 gothic cut|m plus u|font/i.test(source)) return ''; if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share'); return globalThis.RapierExportFonts.houseFontCss(source, {...options, factory: async () => { if (!globalThis.RapierDocxFonts && typeof RapierParts !== 'undefined') await RapierParts.need('word'); return globalThis.RapierDocxFonts?.DOCX_FONTS || []; }, kept: name => _rapierDocumentFonts.fonts().find(font => (font.origin?.family || font.family || font.name).replace(/ VF$/, '') === name), subset: (bytes, characters) => globalThis.RapierFontSubsetPlugin.subset(bytes, characters)}); },
      cutFontCss: async root => {
        if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share');
        return globalThis.RapierExportFonts.cutFontCss(root.textContent, globalThis.RapierDocxFonts?.DOCX_FONTS || [],
          {leans: globalThis.RapierExportFonts.leaning(root), subset: (...args) => globalThis.RapierFontSubsetPlugin.subset(...args)});
      },
      dataImageDestinationsAsync: (source, work) => _rapierExportWorkerCall('destinations', {}, [], work, source),
      RapierLedgerCarried: typeof RapierLedgerCarried === 'undefined' ? undefined : RapierLedgerCarried,
      RapierPageReturnAddress: typeof RapierPageReturnAddress === 'undefined' ? undefined : RapierPageReturnAddress,
      RapierTextCodec: typeof RapierTextCodec === 'undefined' ? undefined : RapierTextCodec,
      _rapierArtifactHighlight: typeof _rapierArtifactHighlight === 'undefined' ? undefined : _rapierArtifactHighlight,
      _rapierArtifactPreference: typeof _rapierArtifactPreference === 'undefined' ? undefined : _rapierArtifactPreference,
      _rapierArtifactStyles: (...args) => _rapierRenderModule('render-styles')._rapierArtifactStyles(...args),
      _rapierBlobDataUrl: typeof _rapierBlobDataUrl === 'undefined' ? undefined : _rapierBlobDataUrl,
      _rapierBuildInterchangeContext: typeof _rapierBuildInterchangeContext === 'undefined' ? undefined : _rapierBuildInterchangeContext,
      _rapierDocumentNameIsAdmissible: typeof _rapierDocumentNameIsAdmissible === 'undefined' ? undefined : _rapierDocumentNameIsAdmissible,
      _rapierLedgerParts: typeof _rapierLedgerParts === 'undefined' ? undefined : _rapierLedgerParts,
      _rapierDrawReadSVGRecipe: typeof _rapierDrawReadSVGRecipe === 'undefined' ? undefined : _rapierDrawReadSVGRecipe,
      _rapierDrawShapeProfileFor: typeof _rapierDrawShapeProfileFor === 'undefined' ? undefined : _rapierDrawShapeProfileFor,
      _rapierExportFontCss: async (root, options) => {
        if (!globalThis.RapierExportFonts && typeof RapierParts !== 'undefined' && RapierParts.has('share')) await RapierParts.need('share');
        if (!globalThis.RapierDocxFonts && typeof RapierParts !== 'undefined') await RapierParts.need('word').catch(() => {});
        return globalThis.RapierExportFonts.exportFontCss(root, {
        ...options,
        fontCss: _rapierStyleText('rapier-font-style') + (options.portableFactory ? '' : await globalThis.RapierExportFonts.cutFontCss(root.textContent, globalThis.RapierDocxFonts?.DOCX_FONTS || [], {leans: globalThis.RapierExportFonts.leaning(root), subset: (...args) => globalThis.RapierFontSubsetPlugin.subset(...args)})) + (root.querySelector('svg[aria-roledescription="zenuml"]')
          ? (_rapierProviders?.mermaid?.exportFontCss?.() || '') : ''),
        subset: (bytes, characters) => globalThis.RapierFontSubsetPlugin.subset(bytes, characters),
        validateFont: (bytes, metadata) => globalThis.RapierExportFonts.validateFont(bytes, metadata),
        });
      },
      _rapierFillDiagram: typeof _rapierFillDiagram === 'undefined' ? undefined : _rapierFillDiagram,
      _rapierFinalizeExportCode: async root => {
        const codes = [...root.querySelectorAll('pre > code')].filter(code =>
          !code.parentElement?.classList.contains('diagram-source') &&
          _rapierCodeReading(_rapierRenderModule('render-markdown')._rapierLanguageClass(code) || 'text') === 'code' && _rapierHighlightAdmitted(code.textContent || ''));
        if (!codes.length || !RapierLexer.available(navigator) || !_rapierEnsureLexer()) return;
        await Promise.all(codes.map(async code => {
          const source = code.textContent || '';
          try {
            const answer = await RapierLexer.ask(window, source, _rapierLexerRefused);
            _rapierRenderModule('render')._rapierPaintCode(code, _rapierTokensHtml(source, answer.spans));
          } catch (_) {   }
        }));
      },
      _rapierLanguageClass: (...args) => _rapierRenderModule('render-markdown')._rapierLanguageClass(...args),
      _rapierLineStartOffsets: typeof _rapierLineStartOffsets === 'undefined' ? undefined : _rapierLineStartOffsets,
      _rapierMarkdownEnvironment: typeof _rapierMarkdownEnvironment === 'undefined' ? undefined : _rapierMarkdownEnvironment,
      _rapierPortableHtml: (...args) => _rapierRenderModule('render-markdown')._rapierPortableHtml(...args),
      _rapierPrepareInterchangeContext: typeof _rapierPrepareInterchangeContext === 'undefined' ? undefined : _rapierPrepareInterchangeContext,
      _rapierProjectPortableRoot: (...args) => _rapierRenderModule('render-markdown')._rapierProjectPortableRoot(...args),
      _rapierProjectPortableRootAsync: (...args) => _rapierRenderModule('render-markdown')._rapierProjectPortableRootAsync(...args),
      _rapierPortableHtmlAsync: (...args) => _rapierRenderModule('render-markdown')._rapierPortableHtmlAsync(...args),
      _rapierProviders: typeof _rapierProviders === 'undefined' ? undefined : _rapierProviders,
      _rapierSourceCharEscaped: typeof _rapierSourceCharEscaped === 'undefined' ? undefined : _rapierSourceCharEscaped,
      _rapierSourceLineSpan: typeof _rapierSourceLineSpan === 'undefined' ? undefined : _rapierSourceLineSpan,
      crypto: typeof crypto === 'undefined' ? undefined : crypto,
      document: typeof document === 'undefined' ? undefined : document,
      escapeRapierHtmlText: (...args) => _rapierRenderModule('render-sanitize').escapeRapierHtmlText(...args),
      globalThis: typeof globalThis === 'undefined' ? undefined : globalThis,
      md: typeof md === 'undefined' ? undefined : md,
      rapierConfirm: globalThis.__rapierServerRenderHost === true ? async () => false : (typeof rapierConfirm === 'undefined' ? undefined : rapierConfirm),
      sanitizeRapierHtml: (...args) => _rapierRenderModule('render-sanitize').sanitizeRapierHtml(...args)
    });
    case 'render-styles': return globalThis.RapierRenderStyles.createRenderStyles({
      _rapierArtifactAccent: typeof _rapierArtifactAccent === 'undefined' ? undefined : _rapierArtifactAccent,
      _rapierStyleText: typeof _rapierStyleText === 'undefined' ? undefined : _rapierStyleText
    });
    case 'render-markdown': return globalThis.RapierRenderMarkdown.createMarkdownRenderer({
      sanitizeRapierFragment: (...args) => _rapierRenderModule('render-sanitize').sanitizeRapierFragment(...args),
      Node: typeof Node === 'undefined' ? undefined : Node,
      parseAsync: typeof _rapierExportParse === 'undefined' ? undefined : _rapierExportParse,
      prefixAnchorsSteps: (...args) => _rapierRenderModule('render')._rapierPrefixPortableAnchorsSteps(...args),
      _rapierPrefixPortableAnchors: (...args) => _rapierRenderModule('render')._rapierPrefixPortableAnchors(...args),
      RAPIER_HIGHLIGHT_COLOR_BY_MARKER: typeof RAPIER_HIGHLIGHT_COLOR_BY_MARKER === 'undefined' ? undefined : RAPIER_HIGHLIGHT_COLOR_BY_MARKER,
      RAPIER_MARKDOWN_SPEC: typeof RAPIER_MARKDOWN_SPEC === 'undefined' ? undefined : RAPIER_MARKDOWN_SPEC,
      RAPIER_RENDERED_HEADING_SELECTOR: typeof RAPIER_RENDERED_HEADING_SELECTOR === 'undefined' ? undefined : RAPIER_RENDERED_HEADING_SELECTOR,
      _rapierApplyMarkdownSpec: typeof _rapierApplyMarkdownSpec === 'undefined' ? undefined : _rapierApplyMarkdownSpec,
      _rapierChromeOwnsId: (...args) => _rapierRenderModule('render-sanitize')._rapierChromeOwnsId(...args),
      _rapierCodeHtml: typeof _rapierLexedCodeHtml === 'undefined' ? undefined : _rapierLexedCodeHtml,
      _rapierCodePartsHtml: typeof _rapierCodePartsHtml === 'undefined' ? undefined : _rapierCodePartsHtml,
      _rapierDeriveDarkColor: typeof _rapierDeriveDarkColor === 'undefined' ? undefined : _rapierDeriveDarkColor,
      _rapierDormantHeadings: typeof _rapierDormantHeadings === 'undefined' ? undefined : _rapierDormantHeadings,
      _rapierEmbedAssetSource: typeof _rapierEmbedAssetSource === 'undefined' ? undefined : _rapierEmbedAssetSource,
      _rapierHeadingSlugBase: typeof _rapierHeadingSlugBase === 'undefined' ? undefined : _rapierHeadingSlugBase,
      _rapierNextHeadingSlug: typeof _rapierNextHeadingSlug === 'undefined' ? undefined : _rapierNextHeadingSlug,
      _rapierHighlightAdmitted: typeof _rapierHighlightAdmitted === 'undefined' ? undefined : _rapierHighlightAdmitted,
      _rapierInstallMarkdownMath: typeof _rapierInstallMarkdownMath === 'undefined' ? undefined : _rapierInstallMarkdownMath,
      _rapierMarkdownPreview: typeof _rapierMarkdownPreview === 'undefined' ? undefined : _rapierMarkdownPreview,
      _rapierPlainLayout: typeof _rapierPlainLayout === 'undefined' ? undefined : _rapierPlainLayout,
      _rapierProviders: typeof _rapierProviders === 'undefined' ? undefined : _rapierProviders,
      _rapierRemoteContent: typeof _rapierRenderRemoteContent === 'undefined' ? undefined : _rapierRenderRemoteContent,
      _rapierRemoteImagePlaceholder: typeof _rapierRemoteImagePlaceholder === 'undefined' ? undefined : _rapierRemoteImagePlaceholder,
      _rapierRemoteSubresourceOrigin: (...args) => _rapierRenderModule('render-sanitize')._rapierRemoteSubresourceOrigin(...args),
      _rapierRenderedAnchorOriginalIds: typeof _rapierReadProjectionRuntime === 'undefined' ? undefined : _rapierReadProjectionRuntime.anchorOriginalIds,
      _rapierSourceCharEscaped: typeof _rapierSourceCharEscaped === 'undefined' ? undefined : _rapierSourceCharEscaped,
      _rapierSplitOpeningFrontmatter: typeof _rapierSplitOpeningFrontmatter === 'undefined' ? undefined : _rapierSplitOpeningFrontmatter,
      _rapierUiDiagram: typeof _rapierUiDiagram === 'undefined' ? undefined : _rapierUiDiagram,
      _rapierUiMath: typeof _rapierUiMath === 'undefined' ? undefined : _rapierUiMath,
      document: typeof document === 'undefined' ? undefined : document,
      escapeRapierHtmlText: (...args) => _rapierRenderModule('render-sanitize').escapeRapierHtmlText(...args),
      globalThis: typeof globalThis === 'undefined' ? undefined : globalThis,
      md: typeof md === 'undefined' ? undefined : md,
      sanitizeRapierHtml: (...args) => _rapierRenderModule('render-sanitize').sanitizeRapierHtml(...args),
      window: typeof window === 'undefined' ? undefined : window
    });
    case 'render-sanitize': return globalThis.RapierRenderSanitizer.createRenderSanitizer({
      CSSStyleSheet: typeof CSSStyleSheet === 'undefined' ? undefined : CSSStyleSheet,
      DOMPurify: typeof DOMPurify === 'undefined' ? undefined : DOMPurify,
      RAPIER_RASTER_DATA_URL_RE: typeof RAPIER_RASTER_DATA_URL_RE === 'undefined' ? undefined : RAPIER_RASTER_DATA_URL_RE,
      RAPIER_SANITIZE_FORBID_ATTR: typeof RAPIER_SANITIZE_FORBID_ATTR === 'undefined' ? undefined : RAPIER_SANITIZE_FORBID_ATTR,
      RAPIER_SANITIZE_FORBID_TAGS: typeof RAPIER_SANITIZE_FORBID_TAGS === 'undefined' ? undefined : RAPIER_SANITIZE_FORBID_TAGS,
      URL: typeof URL === 'undefined' ? undefined : URL,
      _rapierCssDeclaration: typeof _rapierCssDeclaration === 'undefined' ? undefined : _rapierCssDeclaration,
      _rapierDropRemoteDeclarations: typeof _rapierDropRemoteDeclarations === 'undefined' ? undefined : _rapierDropRemoteDeclarations,
      _rapierRemoteContent: typeof _rapierRenderRemoteContent === 'undefined' ? undefined : _rapierRenderRemoteContent,
      _rapierRuleDescriptorIsRemote: typeof _rapierRuleDescriptorIsRemote === 'undefined' ? undefined : _rapierRuleDescriptorIsRemote,
      _rapierSanitizeRuntime: typeof _rapierSanitizeRuntime === 'undefined' ? undefined : _rapierSanitizeRuntime,
      document: typeof document === 'undefined' ? undefined : document,
      globalThis: typeof globalThis === 'undefined' ? undefined : globalThis,
      location: typeof location === 'undefined' ? undefined : location
    });
    case 'render-print': return globalThis.RapierRenderPrint.createPrintRenderer({
      Node: typeof Node === 'undefined' ? undefined : Node,
      _rapierWillParse: typeof _rapierWillParse === 'undefined' ? undefined : _rapierWillParse,
      crypto: typeof crypto === 'undefined' ? undefined : crypto,
      document: typeof document === 'undefined' ? undefined : document,
      globalThis: typeof globalThis === 'undefined' ? undefined : globalThis
    });
    default: throw new Error('Unknown render owner');
  }
}

let _rapierPersistentExportWorker = null;
let _rapierExportWorkerChain = Promise.resolve();
function _rapierAcquireExportWorker() {
  if (_rapierPersistentExportWorker && _rapierPersistentExportWorker.mode !== 'closed') return _rapierPersistentExportWorker;
  _rapierPersistentExportWorker = globalThis.RapierWorkerExecution.createWorkerExecution({
    name: 'rapier-export',
    source: () => globalThis.RapierExportWorker.workerSource(),
    install: globalThis.RapierExportWorker.installExportWorker,
  });
  return _rapierPersistentExportWorker;
}
function _rapierDropExportWorker(worker) {
  if (_rapierPersistentExportWorker === worker) _rapierPersistentExportWorker = null;
  try { worker?.terminate(); } catch (_) {}
}

async function _rapierExportWorkerCall(kind, payload = {}, transfer = [], work = null, streamedSource = null) {
  if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share')) await RapierParts.need('share');
  if (work?.signal?.aborted) throw Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'});
  const run = async () => {
    if (work?.signal?.aborted) throw Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'});
    const worker = _rapierAcquireExportWorker();
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        work?.signal?.removeEventListener('abort', abort);
        if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; }
      };
      const finish = (value, error, drop = false) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (drop) _rapierDropExportWorker(worker);
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(null, Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'}), true);
      work?.signal?.addEventListener('abort', abort, {once: true});
      worker.onerror = event => finish(null, new Error(event.message || 'The export worker failed.'), true);
      worker.onmessageerror = () => finish(null, new Error('The export worker returned invalid data.'), true);
      worker.onmessage = event => {
        if (settled) return;
        const data = event.data || {};
        if (data.error) return finish(null, Object.assign(new Error(data.error), data.code ? {code: data.code} : {}), false);
        if (data.progress != null) { work?.onProgress?.(data.progress); return; }
        finish(data.result !== undefined ? data.result : data, null, false);
      };
      void (async () => {
        if (typeof streamedSource === 'string') {
          worker.postMessage({operation: 'begin', kind, payload}, transfer);
          const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null};
          for (let at = 0; at < streamedSource.length; at += 65536) {
            if (settled) return;
            if (work?.signal?.aborted) return abort();
            worker.postMessage({operation: 'part', text: streamedSource.slice(at, at + 65536)});
            if (clock.began && performance.now() - clock.began >= 12) {
              if (work?.yield) await work.yield();
              else await new Promise(done => setTimeout(done, 0));
            }
          }
          if (settled) return;
          if (work?.signal?.aborted) return abort();
          worker.postMessage({operation: 'finish'});
        } else {
          worker.postMessage({kind, payload}, transfer);
        }
      })().catch(error => finish(null, error, true));
    });
  };
  const next = _rapierExportWorkerChain.then(run, run);
  _rapierExportWorkerChain = next.catch(() => {});
  return next;
}
globalThis._rapierExportWorkerCall = _rapierExportWorkerCall;
async function _rapierTextBlobAsync(text, type, work = null) {
  const value = String(text ?? '');
  if (work && typeof _rapierExportWorkerCall === 'function' && value.length > 65536) {
    const encoded = await _rapierExportWorkerCall('utf8', {}, [], work, value);
    return new Blob([encoded.bytes], {type});
  }
  return new Blob([value], {type});
}
globalThis._rapierTextBlobAsync = _rapierTextBlobAsync;

async function _rapierExportParse(source, options = {}) {
  if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share')) { try { await RapierParts.need('share'); } catch (_) {} }
  if (!globalThis.RapierExportWorker) return null;
  const work = options.work || options;
  if (work.signal?.aborted) throw Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'});
  const run = async () => {
    if (work.signal?.aborted) throw Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'});
    const tokens = [], segments = [], text = [], prototype = new md.core.State('', md, {}).Token.prototype;
    const worker = _rapierAcquireExportWorker();
    let env = {}, assembled = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        work.signal?.removeEventListener('abort', abort);
        if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; }
      };
      const finish = (value, error, drop = false) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (drop) _rapierDropExportWorker(worker);
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(null, Object.assign(new Error('The operation was canceled.'), {name: 'AbortError', code: 'cancelled'}), true);
      const restore = token => { Object.setPrototypeOf(token, prototype); for (const child of token.children || []) restore(child); };
      work.signal?.addEventListener('abort', abort, {once: true});
      worker.onerror = event => finish(null, new Error(event.message || 'The document parser could not start.'), true);
      worker.onmessageerror = () => finish(null, new Error('The document parser returned invalid data.'), true);
      worker.onmessage = async event => {
        if (settled) return;
        try {
          if (work.signal?.aborted) return abort();
          const data = event.data;
          if (data.error) return finish(null, new Error(data.error), false);
          if (data.progress != null) { work.onProgress?.(.05 + data.progress * .1); return; }
          if (data.result) return finish(data.result, null, false);
          if (data.done) return finish(data.value ? text.join('') : assembled ? {segments, env} : {tokens, env}, null, false);
          if (data.value) { worker.postMessage({next: true}); return; }
          if (data.fraction != null && !data.tokens && !data.segments && data.text === undefined) { work.onProgress?.(data.fraction); return; }
          if (data.env) { env = data.env; assembled = data.assembled === true; worker.postMessage({next: true}); return; }
          const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null};
          const incoming = data.tokens || [];
          for (let i = 0; i < incoming.length; i++) {
            restore(incoming[i]);
            tokens.push(incoming[i]);
            if ((i & 127) === 127 && clock.began && performance.now() - clock.began >= 4) {
              if (work.yield) await work.yield();
              else await new Promise(done => setTimeout(done, 0));
              if (settled) return;
              if (work.signal?.aborted) return abort();
            }
          }
          if (data.segments) {
            let restored = 0;
            for (const seg of data.segments) {
              if (seg && typeof seg === 'object' && Array.isArray(seg.tokens)) {
                for (let i = 0; i < seg.tokens.length; i++) {
                  restore(seg.tokens[i]);
                  if ((++restored & 127) === 0 && clock.began && performance.now() - clock.began >= 4) {
                    if (work.yield) await work.yield();
                    else await new Promise(done => setTimeout(done, 0));
                    if (settled) return;
                    if (work.signal?.aborted) return abort();
                  }
                }
              }
              segments.push(seg);
            }
          }
          if (data.text !== undefined) text.push(data.text);
          work.onProgress?.(data.text !== undefined ? .7 + data.fraction * .25 : .15 + data.fraction * .15);
          if (work.yield) await work.yield();
          else await new Promise(done => setTimeout(done, 0));
          if (settled) return;
          if (work.signal?.aborted) return abort();
          worker.postMessage({next: true});
        } catch (error) { finish(null, error, true); }
      };
      void (async () => {
        worker.postMessage({
          operation: 'begin',
          kind: options.kind,
          page: options.page === true,
          assemble: options.assembleBlocks === true,
          imagePresentation: options.imagePresentation === true,
          passive: options.passive === true,
        });
        const clock = globalThis.__rapierFrameClock ||= {began: 0, pending: null};
        let began = performance.now();
        for (let at = 0; at < source.length; at += 65536) {
          if (settled) return;
          if (work.signal?.aborted) return abort();
          worker.postMessage({operation: 'part', text: source.slice(at, at + 65536)});
          if ((clock.began && performance.now() - clock.began >= 4) || performance.now() - began >= 4) {
            work.onProgress?.(.03 * Math.min(1, (at + 65536) / source.length));
            if (work.yield) await work.yield(); else await new Promise(done => setTimeout(done, 0));
            began = performance.now();
          }
        }
        if (settled) return;
        if (work.signal?.aborted) return abort();
        worker.postMessage({operation: 'finish'});
      })().catch(error => finish(null, error, true));
    });
  };
  const next = _rapierExportWorkerChain.then(run, run);
  _rapierExportWorkerChain = next.catch(() => {});
  return next;
}


let _rapierServerReadyPromise;
async function _rapierServerRenderReady() {
  if (!_rapierServerReadyPromise) _rapierServerReadyPromise = (async () => {
    if (!await _rapierRuntimeReady || !await _rapierVendorsReady())
      throw new Error('The retained render libraries could not start');
    const manifest = document.getElementById('rapier-server-plugins');
    if (!manifest) throw new Error('The server render resources are missing');
    const groups = JSON.parse(manifest.textContent);
    const carriedManifest = document.getElementById('rapier-builtin-plugins');
    const carried = carriedManifest ? JSON.parse(carriedManifest.textContent) : [];
    const host = window.RapierPlatform?.resources;
    if (typeof RapierBundledPlugins !== 'undefined' && Array.isArray(carried) &&
        typeof host?.status === 'function' && typeof host.read === 'function' && typeof host.ensure === 'function' &&
        groups.every(group => {
          const matching = carried.filter(item => item.id === group.id);
          return matching.length === 1 && JSON.stringify(matching[0]) === JSON.stringify(group) &&
            group.files.every(file => RapierBundledPlugins.has(file.id));
        }) && (await Promise.all(groups.flatMap(group => group.files.map(file => host.status(file.id)))))
          .every(state => state?.status === 'ready')) return;
    const resources = new Map();
    for (const group of groups) {
      const spans = await _rapierInflateVendor(group.element);
      if (spans.length !== group.files.length) throw new Error('The server render resources are incomplete');
      group.files.forEach((file, index) => {
        if (spans[index].name !== file.name || spans[index].bytes.byteLength !== file.bytes || resources.has(file.id))
          throw new Error('The server render resource is invalid: ' + file.id);
        resources.set(file.id, spans[index].bytes);
      });
    }
    const read = async id => {
      const bytes = resources.get(id);
      if (!bytes) throw new Error('The server does not carry this render resource: ' + id);
      return bytes.slice();
    };
    _rapierPlatformPortRuntime.port = {...window.RapierPlatform, resources: Object.freeze({
      status: async id => ({status: resources.has(id) ? 'ready' : 'absent'}), read, ensure: read,
    })};
  })();
  return _rapierServerReadyPromise;
}
async function _rapierServerRenderDocument({source, filename = 'document.md', format = 'html', docKind = 'markdown'}) {
  if (typeof source !== 'string' || !_rapierDocumentNameIsAdmissible(filename) || !['markdown', 'text', 'code'].includes(docKind))
    throw new TypeError('A document source and admissible filename are required');
  await _rapierServerRenderReady();
  const canonical = RapierTextCodec.normalizeDocument(source);
  const captured = {canonical, metadata: {filename, docKind, bom: source.charCodeAt(0) === 0xfeff}, plain: docKind !== 'markdown'};
  if (format === 'html') {
    if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share')) await RapierParts.need('share');
    return _rapierRenderModule('render').render(source, {filename, docKind});
  }
  if (format === 'txt') {
    const preparedRoot = captured.metadata?.docKind === 'markdown'
      ? await _rapierRenderModule('render-markdown')._rapierRenderSemanticRootAsync(canonical, captured.metadata, {parseWork: true})
      : null;
    const context = _rapierBuildInterchangeContext({format: 'txt'}, captured, preparedRoot);
    return {text: _rapierRenderModule('render-markdown')._rapierPlainTextFile(context), filename: context.baseName + '.txt'};
  }
  if (format === 'semantic') return {html: (await _rapierRenderModule('render-markdown')._rapierRenderSemanticRootAsync(canonical, captured.metadata, {providers: false, parseWork: true})).innerHTML};
  if (format === 'pdf') {
    if (typeof _rapierBuildPrintArtifact !== 'function' && typeof RapierParts !== 'undefined') await RapierParts.need('print');
    const artifact = await _rapierBuildPrintArtifact(captured);
    return {html: artifact.html, filename: artifact.filename, fontRequests: artifact.fontRequests};
  }
  if (format === 'docx') {
    if ((typeof _rapierBuildDocxHtml !== 'function' || !globalThis.RapierDocxImport || !globalThis.RapierDocxFonts) && typeof RapierParts !== 'undefined') await RapierParts.need('word');
    const context = await _rapierPrepareInterchangeContext({format: 'docx'}, captured);
    await _rapierRenderModule('render')._rapierRequireOfflinePageImages(context.semanticRoot);
    const prepared = await _rapierBuildDocxHtml(context);
    const blob = await _rapierConvertPortableHtmlToDocx(prepared);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return {base64: bytes.toBase64(), filename: context.baseName + '.docx'};
  }
  throw new TypeError('Unknown document export format');
}
async function _rapierServerReadWord(base64) {
  await _rapierServerRenderReady();
  if (!globalThis.RapierDocxImport && typeof RapierParts !== 'undefined') await RapierParts.need('word');
  const bytes = Uint8Array.fromBase64(base64);
  let index = 0; const pictures = new Map();
  const result = await globalThis.RapierDocxImport.readDocx(new Blob([bytes]), {embedImage: async image => {
    const reference = 'server-word-' + (++index);
    const url = await _rapierBlobDataUrl(new Blob([image.bytes], {type: image.type}));
    pictures.set(reference, url);
    return {reference, url};
  }});
  if (result.error) throw new Error(result.error);
  let markdown = result.canonical;
  if (typeof markdown !== 'string') {
    markdown = turndown.turndown(result.html).trim();
    for (const [reference, url] of pictures) markdown += '\n\n[' + reference + ']: ' + url;
    markdown = globalThis.RapierDocxImport.finishDocxMarkdown(markdown + '\n', result, {convertHtml: html => turndown.turndown(html)});
  }
  return {...result, markdown};
}
if (globalThis.__rapierServerRenderHost === true) {
  Object.defineProperty(globalThis, 'RapierServerRenderer', {value: Object.freeze({render: _rapierServerRenderDocument, readWord: _rapierServerReadWord})});
}
