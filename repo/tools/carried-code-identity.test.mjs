import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function buildHarness(carriedDom = null) {
  const engineSrc = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const shareSrc = readFileSync(resolve(REPO, 'editor/share.js'), 'utf8');
  const sharePartSrc = readFileSync(resolve(REPO, 'editor/share-part.js'), 'utf8');
  const names = [
    'EXT_TO_LANG', '_RAPIER_CODE_LANG_EXTENSIONS', '_RAPIER_MEDIA_TYPES',
    '_extOf', '_classifyDocKind', '_langForExt',
    '_rapierFilenameExtension', '_rapierMediaTypeForFilename', '_rapierGetDocumentMetadata',
    '_rapierDocumentMetadata', '_rapierApplyDocumentMetadata',
    '_rapierBootCarriedRestored',
  ];
  const extracted = declarations(engineSrc, names) + '\n' +
    declarations(shareSrc, ['_rapierCarriedKeep', '_rapierPrepareEditablePage', '_rapierReadableWithoutScripts']);
  const docEl = carriedDom ? {
    tagName: 'SCRIPT',
    type: 'text/markdown',
    dataset: {name: carriedDom.name},
    getAttribute: k => k === 'data-name' ? carriedDom.name : k === 'data-kind' ? carriedDom.kind : null,
    textContent: carriedDom.text || '',
  } : null;
  const ctx = vm.createContext({
    RapierLedger,
    RapierTextCodec: {maxDocumentBytes: 67108864},
    RapierPortableShell: {},
    RapierPortablePage: {
      wrap: (_shell, text, carrierName, opts) => JSON.stringify({carrierName, kind: opts.kind, text}),
    },
    Blob,
    Map, Set, WeakMap, Object, Array, String, Number, RegExp, Math, Promise, JSON,
    document: {
      body: {classList: {contains: () => true}},
      documentElement: {classList: {contains: () => false}},
      getElementById: id => id === 'rapier-document' ? docEl : null,
      createElement: () => ({set textContent(v) { this.outerHTML = '<pre>' + v + '</pre>'; }, outerHTML: ''}),
    },
    window: {RapierPlatform: {recovery: {ownsStore: false}}},
    rapier: {
      document: {
        filename: 'engine.rapier.html',
        docKind: 'code',
        codeLang: '',
        codeName: '',
        bom: false,
        encoding: 'utf-8',
      },
      identity: {authority: 'auth-1', saveAsRequired: false, epoch: 1},
      revision: {settled: 1, generation: 1},
    },
    _rapierEditablePageFilename: name => String(name).replace(/\.[^.]+$/, '') + '.rapier.html',
    _rapierPortableChoices: async () => ({
      choices: [],
      needs: new Set(),
      assemble: () => '<html></html>',
      missingParts: () => [],
      missingWords: () => '',
    }),
    _rapierLedgerParts: () => ({}),
    _rapierInterchangeFonts: async c => c,
    _rapierPrepareInterchangeContext: async (_o, c) => ({canonical: c.canonical, comparisonBase: null, semanticRoot: null}),
    _rapierRenderModule: () => ({_rapierRenderSemanticRoot: () => ({})}),
    _bumpDocGeneration() {},
    _rapierArmAutosave() {},
    _rapierBindPageReturn() {},
    _rapierMutationStamp: () => ({documentEpoch: 1, documentAuthority: 'auth-1'}),
    renderDocumentKind() {},
    _rapierSyncSourceLayers() {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(extracted + '\nObject.assign(globalThis, {_rapierGetDocumentMetadata, _rapierDocumentMetadata, _rapierApplyDocumentMetadata, _rapierPrepareEditablePage, _rapierBootCarriedRestored, _langForExt});', ctx);
  return {ctx, engineSrc, sharePartSrc};
}

test('direct boot, metadata replay, Share/Save editable page, and boot draft restore preserve carried code filename and language', async () => {
  const {ctx, engineSrc, sharePartSrc} = buildHarness(null);

  assert.match(engineSrc, /rapierLoad\(carried\.text,\s*filename,\s*\{[^}]*codeName:\s*carried\.name/,
    '_rapierRestoreBootDocument must pass codeName: carried.name to rapierLoad');

  ctx.rapier.document.filename = 'shared-copy.rapier.html';
  ctx.rapier.document.docKind = 'code';
  ctx.rapier.document.codeName = 'engine.mjs';
  ctx.rapier.document.codeLang = ctx._langForExt('engine.mjs');
  assert.equal(ctx.rapier.document.codeLang, 'javascript');

  ctx._rapierApplyDocumentMetadata({filename: 'shared-copy.rapier.html', docKind: 'code'});
  assert.equal(ctx.rapier.document.codeName, 'engine.mjs');
  assert.equal(ctx.rapier.document.codeLang, 'javascript');

  for (const [innerName, expectedLang] of [['engine.mjs', 'javascript'], ['app.tsx', 'typescript'], ['Makefile', 'makefile']]) {
    ctx.rapier.document.filename = 'portable-copy.rapier.html';
    ctx.rapier.document.docKind = 'code';
    ctx.rapier.document.codeName = innerName;
    ctx.rapier.document.codeLang = ctx._langForExt(innerName);
    assert.equal(ctx.rapier.document.codeLang, expectedLang);
    const metadata = ctx._rapierGetDocumentMetadata();
    assert.equal(metadata.codeName, innerName);
    const prepared = await ctx._rapierPrepareEditablePage({
      canonical: 'export const x = 1;\n',
      metadata,
      ledger: null,
      carried: 'none',
      comparisonBase: null,
    });
    const out = prepared.write(new Set());
    const wrapped = JSON.parse(await out.blob.text());
    assert.equal(wrapped.carrierName, innerName);
    assert.equal(wrapped.kind, 'code');
  }

  ctx.rapier.document.filename = 'engine.rapier.html';
  ctx.rapier.document.docKind = 'code';
  ctx.rapier.document.codeName = '';
  ctx.rapier.document.codeLang = 'xml';
  ctx._rapierBootCarriedRestored({name: 'engine.mjs', return: null, return_expires_at: null});
  assert.equal(ctx.rapier.document.codeName, 'engine.mjs');
  assert.equal(ctx.rapier.document.codeLang, 'javascript');

  assert.match(sharePartSrc, /captured\.metadata\.codeName/,
    'share-part.js plain file share must preserve captured.metadata.codeName for carried code');
});
