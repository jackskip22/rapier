// SPDX-License-Identifier: AGPL-3.0-only
import {clientRegistered, OTHER_SYNC} from '../notes/sync-config.mjs';
import {createRequire} from 'node:module';
import {parseTree} from './parse-cache.mjs';
import {cachedCodeIdentity, cachedCodeIdentitySync, cachedStep, cachedStepSync, keepStep, keepStepSync, runtimeIdentity, runtimeIdentitySync, sha256, stepKey} from './build-cache.mjs';
import {runWorkerPool} from './build-worker.mjs';
const {minify} = createRequire(import.meta.url)('./vendor/terser/bundle.min.js');

export const PARTS = Object.freeze([
  {id: 'acorn', label: 'JavaScript parser', scripts: ['editor/acorn-part.js'], styles: [], globals: {}},
  {id: 'structure', keep: true, label: 'Code structure', scripts: ['editor/structure-worker.js'], styles: [], globals: {}},
  {id: 'sheets', keep: true, label: 'Sheets', needs: ['partshared'],
    scripts: ['editor/sheets.js', 'editor/sheets-plugins.js', 'editor/sheets-document.js', 'editor/info.js', 'editor/feedback.js'],
    styles: ['rapier-info-style', 'rapier-pro-style', 'rapier-feedback-style'],
    globals: {}},
  {id: 'document', label: 'Document layout', scripts: ['editor/document-layout.js'], styles: ['rapier-document-style'],
    globals: {RapierClipboardPictures: 'interchange/clipboard-pictures.mjs'}},
  {id: 'tables', keep: true, label: 'Tables', scripts: ['editor/tables.js'], styles: ['rapier-tables-style'], globals: {}},
  {id: 'paste', keep: true, label: 'Paste', needs: ['tables'], scripts: ['editor/paste.js'], styles: [], globals: {}},
  {id: 'imagetools', keep: true, label: 'Image tools', needs: ['partshared'], scripts: ['interchange/raster.js', 'editor/imagetools.js'], styles: [], globals: {}},
  {id: 'zoom', keep: true, label: 'Zoom', scripts: ['editor/pinch-zoom.js'], styles: [], globals: {}},
  {id: 'partshared', label: 'Shared', scripts: ['editor/shared-glyphs.js', 'editor/house-names.js', 'editor/field-dialog.js', 'editor/picture-place.js'], styles: [], roots: ['jxl/choices.mjs', 'editor/document-fonts.mjs', 'agent/visual-limits.mjs', 'kit/pdf-source-digest.mjs', 'spec/source-for-others.mjs', 'notes/plain-icloud.mjs'],
    globals: {RapierPicturePlace: 'jxl/meta.mjs', RapierDrawEdit: 'draw/edit.mjs', RapierWatercolorControls: 'agent/controls.mjs', RapierNotesIntegrity: 'notes/integrity.mjs', RapierLedger: 'kit/rapier-ledger.mjs', RapierSignatureBox: 'signature/box.mjs'}},
  {id: 'presets', label: 'Gallery', needs: ['partshared'], scripts: ['presets/browser.js', 'editor/composer.js'], styles: ['rapier-composer-style'],
    globals: {RapierPresets: 'presets/presets.mjs', RapierOrnaments: 'presets/ornaments.mjs', RapierPins: 'presets/pins.mjs', RapierGalleryPreviews: 'presets/gallery-previews.mjs', RapierDrawOrnaments: 'draw/ornaments.mjs'}},
  {id: 'pen', label: 'Pen', needs: ['tables'], scripts: ['editor/ink-pen.js'], styles: [], globals: {}},
  {id: 'drawing', label: 'Drawing', needs: ['partshared'],
    scripts: ['draw/flowchart-editor.js', 'draw/flowchart-touch.js', 'draw/draw-document.js', 'draw/draw.js', 'draw/effects-tool.js', 'draw/liquid-live.js', 'draw/copier-live.js', 'draw/background-tool.js',
      'draw/paint-tool.js', 'draw/water-tool.js', 'draw/water-pro.js', 'draw/controls.js'],
    styles: ['rapier-draw-style'],
    globals: {RapierFlowchartEdit: 'draw/flowchart-edit.mjs', RapierDrawRefractionPart: 'draw/refraction-browser.mjs', RapierDrawLiquidSim: 'draw/liquid-sim.mjs', RapierDrawEditSnap: 'draw/edit-snap.mjs', RapierDrawCoreEdit: 'draw/core-edit.mjs', RapierDrawLetterPreviews: 'draw/letter-previews.mjs', RapierDrawFit: 'draw/fit.mjs', RapierDrawWaterVideo: 'draw/water-video.mjs', RapierDrawPaint: 'draw/paint.mjs',
      RapierDrawBrushes: 'draw/brushes.mjs', RapierDrawAgentPaint: 'draw/agent-paint.mjs', RapierDrawPaintWorker: 'draw/paint-worker.mjs',
      RapierDrawPaintRows: 'draw/paint-parallel.mjs', RapierDrawPaintRemote: 'draw/paint-remote.mjs', RapierDrawLiquid: 'draw/liquid-gpu.mjs',
      RapierDrawLiquidWorker: 'draw/liquid-worker.mjs', RapierDrawCopier: 'draw/copier-gpu.mjs', RapierDrawWater: 'draw/water.mjs', RapierWatercolorOrder: 'draw/watercolor-order.mjs',
      RapierDrawWaterWorker: 'draw/water-worker.mjs', RapierDrawWaterPaths: 'draw/water-paths.mjs'}},
  {id: 'archive', keep: true, label: 'Archive', scripts: [], styles: [], roots: ['spec/word-signs.mjs'],
    globals: {RapierDamagedPicture: 'images/damaged.mjs', RapierSameColor: 'images/same-color.mjs', RapierImageArchive: 'images/archive.mjs', RapierZipRecords: 'notes/zip-records.mjs', RapierZipReader: 'notes/zip-reader.mjs'}},
  {id: 'largephoto', label: 'Large photo', needs: ['archive', 'partshared'], scripts: ['jxl/large-photo.js'], styles: [], globals: {RapierLargePhoto: 'jxl/large-photo.mjs', RapierHeic: 'images/heic.mjs'}},
  {id: 'jxl', label: 'JPEG XL converter', needs: ['archive', 'partshared', 'largephoto'], scripts: ['jxl/crop.js', 'jxl/maker.js', 'jxl/view.js'], styles: ['rapier-jxl-style', 'rapier-jxl-maker-style'],
    globals: {RapierJxlConvert: 'jxl/convert.mjs', RapierJxlMaker: 'jxl/maker.mjs'}},
  {id: 'convert', label: 'Document converter', needs: ['tables'], scripts: ['interchange/convert-import.js', 'interchange/convert-view.js'], styles: ['rapier-convert-style'], globals: {}},
  {id: 'diff', label: 'Compare', scripts: ['editor/diff-view.js'], styles: ['rapier-diff-style'],
    globals: {RapierDiff: 'agent/diff.mjs', RapierDiffStructure: 'agent/diff-structure.mjs'}},
  {id: 'review', label: 'Review', needs: ['diff'], scripts: ['agent/comments-ui.js', 'editor/changes-draw.js', 'editor/changes.js', 'editor/seen-margin.js'], styles: ['rapier-changes-style'],
    globals: {RapierComments: 'agent/comments.mjs', RapierCommentDrafts: 'agent/comment-drafts.mjs'}},
  {id: 'print', label: 'Print', needs: ['partshared'], scripts: ['editor/print-part.js'], styles: [], globals: {RapierRenderPrint: 'kit/render-print.mjs'}},
  {id: 'word', label: 'Word', needs: ['archive', 'diff', 'tables', 'review', 'print', 'partshared'], scripts: ['editor/word-part.js'], styles: [], roots: ['kit/render-docx.mjs'], globals: {RapierDocxImport: 'interchange/docx.mjs', RapierDocxFonts: 'shell/fonts/docx-fonts.mjs'}},
  {id: 'pagelayout', label: 'Page layout', scripts: [], styles: [], globals: {RapierPageLayout: 'interchange/page-layout.mjs'}},
  {id: 'words', label: 'Make editable', needs: ['pagelayout'], scripts: ['images/words.js'], styles: [], globals: {RapierDiagram: 'images/diagram.mjs'}},
  {id: 'pdf', label: 'PDF import', needs: ['tables', 'partshared', 'pagelayout'], scripts: ['interchange/pdf-plugin.js', 'interchange/pdf-part.js'], styles: [], globals: {RapierPdf: 'interchange/pdf.mjs'}},
  {id: 'ocr', label: 'Text in pictures', scripts: ['images/ocr.js'], styles: [], globals: {RapierOcr: 'images/ocr.mjs'}},
  {id: 'trace', label: 'SVG trace', needs: ['archive'], scripts: ['images/svg-trace.js'], styles: [], globals: {RapierSvgTrace: 'images/svg-trace.mjs', RapierTraceBodies: 'draw/trace-bodies.mjs'}},
  {id: 'diagrams', keep: true, label: 'Diagrams', scripts: ['diagrams/view.js'], styles: ['rapier-diagrams-style'], globals: {}},
  {id: 'diagramtheme', label: 'Diagram theme', scripts: [], styles: [], globals: {RapierDiagramTheme: 'shell/diagram-theme.mjs'}},
  {id: 'jxlcomplete', label: 'JPEG XL complete', scripts: ['jxl/complete.js'], styles: [], globals: {RapierVideoTrim: 'family/video-trim.mjs'}},
  {id: 'openjpeg', label: 'JPEG 2000', scripts: ['jxl/openjpeg-part.js'], styles: [], globals: {}},
  {id: 'mediabunny', label: 'Mediabunny', scripts: ['jxl/mediabunny-part.js'], styles: [], globals: {RapierMediabunnyReader: 'jxl/mediabunny-reader.mjs'}, fetched: true},
  {id: 'jxlmax', label: 'JPEG XL effort 10', scripts: ['jxl/max.js'], styles: [], globals: {}, fetched: true},
  {id: 'jxlscene', label: '3D scene', scripts: ['jxl/scene.js'], styles: [], globals: {RapierJxlScene: 'jxl/scene.mjs'}},
  {id: 'jxlexample', label: 'Animated example', scripts: [], styles: [], globals: {RapierJxlExample: 'jxl/example.mjs'},
    fetched: true},
  {id: 'jxlclip', label: 'Animated clip', scripts: [], styles: [], globals: {RapierJxlClip: 'jxl/clip.mjs'}, fetched: true},
  {id: 'jxlglitch', label: 'Glitch', scripts: ['jxl/glitch.js'], styles: ['rapier-jxl-glitch-style'], globals: {RapierJxlGlitchRing: 'jxl/glitch-ring.mjs'}, fetched: true},
  {id: 'jxlbig', label: 'Big picture', scripts: [], styles: [], globals: {RapierJxlBig: 'jxl/big.mjs'}, fetched: true},
  {id: 'canvas', label: 'Canvas', scripts: [], styles: [], globals: {}, fetched: true},
  {id: 'watercolorpage', keep: true, label: 'Watercolor', scripts: ['draw/watercolor-page.js'], styles: ['rapier-watercolor-page-style'], globals: {}, fetched: true},
  {id: 'mathview', keep: true, label: 'Equation editor', scripts: ['editor/math-view.js'], styles: ['rapier-math-style'], globals: {}},
  {id: 'keystrips', keep: true, label: 'Key strips', scripts: ['editor/math-keys.js', 'editor/code-keys.js'], styles: [], globals: {}},
  {id: 'speech', keep: true, label: 'Read aloud', scripts: ['editor/speech.js'], styles: [], globals: {}},
  {id: 'find', keep: true, label: 'Find', scripts: ['editor/find-controller.js', 'images/picture-find.js'], styles: [],
    globals: {RapierPictureMarks: 'images/picture-marks.mjs'}},
  {id: 'fonts', label: 'Font library', scripts: ['editor/font-library.js'], styles: [],
    globals: {RapierFontSheet: 'fonts/sheet.mjs', RapierFontCatalog: 'fonts/catalog.mjs', RapierFontInstall: 'fonts/install.mjs', RapierFontWoff2: 'draw/font-woff2.mjs'}},
  {id: 'listen', keep: true, label: 'Voice typing', scripts: ['editor/listen.js'], styles: [], globals: {}},
  {id: 'notes', label: 'Notes', needs: ['archive', 'partshared', 'listen'],
    scripts: ['editor/live.js', 'notes/notes.js', 'notes/todo.js', 'notes/library.js', 'notes/fields.js', 'notes/ocr.js', 'notes/pdf.js', 'notes/recorder.js', 'notes/sync-ui.js', 'notes/attachments.js'],
    styles: ['rapier-notes-style', 'rapier-todo-style', 'rapier-live-style'],
    globals: Object.fromEntries(Object.entries({Model: 'model', LibraryWindow: 'library-window', LibraryReads: 'library-reads', Takeout: 'takeout',
      ImportNotion: 'import-notion', ImportSimplenote: 'import-simplenote', ImportStandardNotes: 'import-standardnotes', ImportJoplin: 'import-joplin',
      ImportTextBundle: 'import-textbundle', ImportDayOne: 'import-dayone', ImportRoam: 'import-roam', ImportLogseq: 'import-logseq', Import: 'import',
      ImportPictures: 'import-pictures', ImportReceipt: 'import-receipt', ImportPlan: 'import-plan',
      FrontMatter: 'frontmatter', Links: 'links', Search: 'search', SearchCache: 'search-cache', ImportMarkdown: 'import-markdown', ImportEnex: 'import-enex',
      ImportHtml: 'import-html', Trash: 'trash', History: 'history', Backup: 'backup',
      BackupWorker: 'backup-worker', OPFSWorker: 'opfs-worker', OPFS: 'opfs', IdbStore: 'idb-store', WorkspaceStore: 'workspace-store', Folder: 'folder', Todo: 'todo',
      Audio: 'audio', Voice: 'voice', Attachments: 'attachments', NoteFiles: 'note-files', HostWords: 'host-words', SyncSession: 'sync-api'})
      .map(([name, file]) => ['RapierNotes' + name, 'notes/' + file + '.mjs'])
        .concat([['RapierOriginalFolderCore', 'notes/original-folder/index.mjs']]))},
  {id: 'agent', label: 'Agent', needs: ['partshared', 'diff', 'review'], scripts: ['editor/agent-bar.js', 'agent/presence.js', 'editor/will.js', 'agent/browser.js'], styles: [],
    globals: {RapierKernel: 'agent/kernel.mjs', RapierAgentCatalog: 'agent/catalog.mjs', RapierAgentEditor: 'agent/editor.mjs',
      RapierAgentMarkdown: 'agent/markdown.mjs', RapierAgentVisual: 'agent/visual.mjs', RapierPageRules: 'editor/page-rules.mjs',
      RapierCursorMotion: 'agent/cursor-motion.mjs', RapierDoorIdentity: 'agent/door-identity.mjs', RapierCustodyBridge: 'editor/custody-bridge.mjs',
      RapierLiveMerge: 'kernel/live-merge.mjs', RapierLiveSession: 'editor/live-session.mjs'}},
  {id: 'compare', label: 'Compare', needs: ['diff'], scripts: ['editor/compare-block.js'], styles: ['rapier-compare-style'],
    globals: {RapierDiffHtml: 'packages/rapier-diff/html.mjs'}},
  {id: 'share', label: 'Share', needs: ['partshared'], scripts: ['editor/share-part.js', 'editor/open-app.js'], styles: ['rapier-share-style'], roots: ['kit/render-html-export.mjs'], globals: {RapierVisualCapture: 'agent/visual-browser.mjs', RapierExportWorker: 'editor/export-worker.mjs', RapierExportDialect: 'editor/export-dialect.mjs', RapierExportFonts: 'editor/export-fonts.mjs', RapierOpenLink: 'agent/open-link.mjs', RapierTextMerge: 'kit/ledger/text-merge.mjs'}},
  {id: 'sourceview', keep: true, label: 'Source view', scripts: ['editor/heavy-window.js', 'editor/source-assets.js'], styles: [], globals: {}},
  {id: 'embed', label: 'Embed', scripts: ['editor/embed-part.js'], styles: [], globals: {RapierEmbedContract: 'packages/rapier-embed/contract.mjs'}},
  {id: 'navigator', keep: true, label: 'Navigation', scripts: ['editor/navigator.js'], styles: [], globals: {}},
  {id: 'signature', label: 'Signature', needs: ['partshared', 'archive'], scripts: ['signature/view.js'], styles: ['rapier-signature-style'], globals: {RapierSignatureRuntime: 'signature/runtime.mjs'}},
]);
export const PART_IDS = Object.freeze(PARTS.map(part => part.id));

export const PAGE_ABSENT = Object.freeze(['notes/plain-drive.mjs', ...(clientRegistered(OTHER_SYNC.dropbox) ? [] : ['notes/plain-dropbox.mjs']), 'draw/paint-layer-encoder.mjs']);
export function pageAbsentStub(path, tree) {
  const names = [];
  for (const node of tree.body) if (node.type === 'ExportNamedDeclaration') {
    if (node.source || node.declaration?.type !== 'FunctionDeclaration') throw new Error('A page-absent module exports only its own functions: ' + path);
    names.push(node.declaration.id.name);
  } else if (node.type === 'ExportDefaultDeclaration' || node.type === 'ExportAllDeclaration') throw new Error('A page-absent module exports only its own functions: ' + path);
  if (!names.length) throw new Error('A page-absent module exports nothing: ' + path);
  return `// ${path} is left out of the built page (tools/parts.mjs PAGE_ABSENT).\n` +
    "const absent = () => { throw Object.assign(new Error('this service is coming soon.'), {code: 'unavailable'}); };\n" +
    names.map(name => `export function ${name}() { return absent(); }`).join('\n') + '\n';
}
export const PART_DIRECTORY = 'parts';

export function partition({roots, partRoots, deps, order, partNeeds}) {
  const closure = starts => {
    const seen = new Set(), visit = path => { if (seen.has(path)) return; seen.add(path); for (const dep of deps.get(path) || []) visit(dep); };
    for (const start of starts) visit(start);
    return seen;
  };
  const core = closure(roots), owner = new Map();
  for (const [id, starts] of partRoots) for (const path of closure(starts)) {
    if (core.has(path)) continue;
    if (owner.has(path) && owner.get(path) !== id) {
      if (partNeeds?.get(id)?.includes(owner.get(path))) continue;
      throw new Error('A module two parts reach must be in core or one part: ' + path + ' (' + owner.get(path) + ', ' + id + ')');
    }
    owner.set(path, id);
  }
  const unplaced = order.filter(path => !core.has(path) && !owner.has(path));
  if (unplaced.length) throw new Error('Modules no root reaches: ' + unplaced.join(', '));
  return {core, owner};
}

export const PART_MARK = '__RAPIER_PART__';
export const partMark = id => '\n' + PART_MARK + '(' + JSON.stringify(id) + ');\n';

export function splitProgram(code, ids) {
  const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
  const key = stepKey('split-program', {tool, runtime, ids, code: sha256(code)});
  const hit = cachedStepSync(key, value => value && typeof value.core === 'string' && Array.isArray(value.parts));
  if (hit) return {core: hit.core, parts: new Map(hit.parts)};
  const tree = parseTree(code, {sourceType: 'script', cache: false});
  const isMark = node => node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === PART_MARK &&
    node.arguments.length === 1 && node.arguments[0].type === 'Literal';
  const cuts = [];
  for (const statement of tree.body) {
    if (statement.type !== 'ExpressionStatement') continue;
    const expression = statement.expression;
    if (isMark(expression)) cuts.push({id: expression.arguments[0].value, from: statement.start, to: statement.end});
    else if (expression.type === 'SequenceExpression') {
      const at = expression.expressions.findIndex(isMark);
      if (at < 0) continue;
      if (expression.expressions.filter(isMark).length > 1) throw new Error('Two part marks in one statement');
      const before = expression.expressions[at - 1], after = expression.expressions[at + 1];
      cuts.push({id: expression.expressions[at].arguments[0].value,
        from: before ? before.end : statement.start, to: after ? after.start : statement.end,
        open: before ? ';' : '', lead: ''});
    }
  }
  if (cuts.length !== ids.length || cuts.some((cut, index) => cut.id !== ids[index]))
    throw new Error('The compiled program lost or reordered its part marks: ' + cuts.map(cut => cut.id).join(', '));
  if (code.split(PART_MARK).length - 1 !== ids.length) throw new Error('A part mark survived outside the top level');
  const strict = '"use strict";';
  const slices = [];
  let from = 0;
  for (const cut of cuts) { slices.push(code.slice(from, cut.from) + (cut.open || '')); from = cut.to; }
  slices.push(code.slice(from));
  const [core, ...rest] = slices;
  if (!core.startsWith(strict)) throw new Error('The compiled editor must open strict');
  const parts = new Map(ids.map((id, index) => {
    const text = rest[index].replace(/^[;,\s]+/, '');
    return [id, text.startsWith(strict) ? text : strict + text];
  }));
  for (const [id, text] of [['core', core], ...parts]) {
    const okKey = stepKey('slice-syntax', {tool, runtime, text: sha256(text)});
    if (cachedStepSync(okKey, v => v === true) !== true) {
      try { parseTree(text, {sourceType: 'script', cache: false}); }
      catch (error) { throw new Error('The ' + id + ' slice is not a script of its own: ' + error.message); }
      keepStepSync(okKey, true);
    }
  }
  keepStepSync(key, {core, parts: [...parts.entries()]});
  return {core, parts};
}

export const WINDOW_SHORT_NAMES = Object.freeze(['Attr', 'Blob', 'CSS', 'Date', 'File', 'Ink', 'Intl', 'JSON', 'Map', 'Math', 'NaN', 'Node', 'Set', 'Text',
  'URL', 'atob', 'blur', 'btoa', 'eval', 'find', 'name', 'open', 'self', 'stop', 'top', 'when', 'dump', 'GPU', 'XRay', 'ai', 'Infinity', 'undefined',
  'window', 'document', 'location', 'gc', 'status', 'parent', 'event', 'external', 'print']);
export async function realmNames(sources) {
  const [tool, runtime] = await Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
  const items = sources.map(item => {
    const module = typeof item === 'object', source = module ? item.source : item;
    return {module, source, hash: sha256(source)};
  });
  const wholeKey = stepKey('realm-names', {tool, runtime, items: items.map(row => [row.module, row.hash])});
  const wholeHit = await cachedStep(wholeKey, value => value && Array.isArray(value.read) && Array.isArray(value.declared));
  if (wholeHit) return {read: new Set(wholeHit.read), declared: new Set(wholeHit.declared)};

  const read = new Set(WINDOW_SHORT_NAMES), declared = new Set();
  const unique = new Map();
  for (const row of items) {
    const memoKey = (row.module ? 'm:' : 's:') + row.hash;
    if (!unique.has(memoKey)) unique.set(memoKey, row);
  }
  const uniqueList = [...unique.entries()];
  const lookups = await Promise.all(uniqueList.map(async ([memoKey, {module, source, hash}]) => {
    const itemKey = stepKey('realm-item', {tool, runtime, module, source: hash});
    const entry = await cachedStep(itemKey, value => value && Array.isArray(value.read) && Array.isArray(value.declared));
    return {memoKey, itemKey, module, source, entry};
  }));
  const misses = lookups.filter(row => !row.entry);
  if (misses.length >= 2) {
    const results = await runWorkerPool('realm-item', misses.map(row => ({module: row.module, source: row.source})));
    await Promise.all(misses.map(async (row, i) => {
      row.entry = results[i];
      await keepStep(row.itemKey, row.entry);
    }));
  } else {
    for (const row of misses) {
      const {ast} = await minify(row.source, {module: row.module, compress: false, mangle: false, format: {ast: true, code: false}});
      ast.figure_out_scope({module: row.module});
      row.entry = {
        read: [...ast.globals.keys()],
        declared: row.module ? [] : [...ast.variables.keys()],
      };
      await keepStep(row.itemKey, row.entry);
    }
  }
  for (const {entry} of lookups) {
    for (const name of entry.read) read.add(name);
    for (const name of entry.declared) declared.add(name);
  }
  await keepStep(wholeKey, {read: [...read], declared: [...declared]});
  return {read, declared};
}

export function topLevelNames(sources) {
  const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
  const hashes = sources.map(sha256);
  const key = stepKey('top-level-names', {tool, runtime, sources: hashes});
  const hit = cachedStepSync(key, Array.isArray);
  if (hit) return hit;
  const names = [], ids = pattern => pattern.type === 'Identifier' ? [pattern.name]
    : pattern.type === 'ObjectPattern' ? pattern.properties.flatMap(row => ids(row.value || row.argument))
    : pattern.type === 'ArrayPattern' ? pattern.elements.filter(Boolean).flatMap(ids)
    : pattern.type === 'AssignmentPattern' ? ids(pattern.left) : pattern.type === 'RestElement' ? ids(pattern.argument) : [];
  for (let i = 0; i < sources.length; i++) {
    const itemKey = stepKey('top-level-one', {tool, runtime, source: hashes[i]});
    let item = cachedStepSync(itemKey, Array.isArray);
    if (!item) {
      item = [];
      for (const node of parseTree(sources[i], {sourceType: 'script', cache: false}).body) {
        if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') item.push(node.id.name);
        else if (node.type === 'VariableDeclaration') for (const row of node.declarations) item.push(...ids(row.id));
      }
      keepStepSync(itemKey, item);
    }
    names.push(...item);
  }
  keepStepSync(key, names);
  return names;
}

export function partElement(id, body) {
  if (typeof id !== 'string' || !/^[a-z]+$/.test(id)) throw new Error('A part id is one word: ' + id);
  if (typeof body !== 'string' || body.includes('<')) throw new Error('A part element is not one inert body: ' + id);
  const element = '<script type="application/rapier-runtime" id="rapier-part-' + id + '">' + body + '</script>\n';
  if (element.split('id="rapier-part-' + id + '"').length !== 2) throw new Error('A part element is not one inert body: ' + id);
  return element;
}

const EDITOR_RUNTIME = /<script type="application\/rapier-runtime" id="rapier-editor-runtime">[^<]*<\/script>\n/;

export function inlineParts(html, parts) {
  if (typeof html !== 'string' || html.split('id="rapier-editor-runtime"').length !== 2 || !EDITOR_RUNTIME.test(html))
    throw new Error('The full page has no single editor runtime to carry its parts');
  if (!Array.isArray(parts) || !parts.length) throw new Error('The full page has parts to carry');
  const seen = new Set();
  let extra = '';
  for (const part of parts) {
    if (!part || seen.has(part.id)) throw new Error('Each part is inlined once: ' + (part && part.id));
    seen.add(part.id);
    if (html.includes('id="rapier-part-' + part.id + '"') || PARTS.find(row => row.id === part.id)?.fetched) continue;
    extra += part.element || partElement(part.id, part.body);
  }
  if ([...seen].join() !== PART_IDS.join()) throw new Error('The carried page must hold every part: ' + [...seen].join(', '));
  if (!extra) return html;
  return html.replace(EDITOR_RUNTIME, element => element + extra);
}
