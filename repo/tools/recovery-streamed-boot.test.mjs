import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {readRecoveryBody, parseRecoveryBody, recoveryRecord, recoveryHistoryDigest, recoveryHistoryDigestAsync, recoveryHeaderMatches, recoveryHeaderIntegrity} from '../editor/recovery-storage.mjs';
import {_rapierSelectRestoreCandidate, _rapierRecoveryLedger, _rapierRecoveryBomManifest, _rapierRecoveryEncodingManifest, _rapierRecoveryStateFields, _rapierRecoveryStamp, _rapierSavedBaseline, _rapierSavedBaselineValid} from '../editor/recovery-policy.mjs';
import * as RapierLedger from '../kit/ledger/format.mjs';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('L18: readRecoveryBody streams multi-chunk UTF-8 Blob bodies with cooperative yields without materializing full raw body.text()', async () => {
  const unit = 'Station log "alpha" \\ path\r\n東京 😀 line\tentry\n' + 'x'.repeat(8192);
  const bigText = unit.repeat(96);
  const baseRow = recoveryRecord({docId: 'current', filename: 'field-50mb.md'}, bigText);
  const rawBuf = Buffer.from(await baseRow.body.arrayBuffer());

  const smallParts = [];
  for (let at = 0; at < rawBuf.length; at += 16381) {
    smallParts.push(rawBuf.subarray(at, Math.min(rawBuf.length, at + 16381)));
  }
  const streamedBlob = new Blob(smallParts, {type: 'application/json'});
  let fullTextCalls = 0;
  const origText = streamedBlob.text.bind(streamedBlob);
  streamedBlob.text = () => {
    fullTextCalls++;
    return origText();
  };

  const row = {...baseRow, body: streamedBlob};
  row.headerIntegrity = recoveryHeaderIntegrity(row);

  let turns = 0;
  let clockMs = 0;
  const origPerf = globalThis.performance;
  let result;
  try {
    globalThis.performance = {now: () => (clockMs += 5)};
    result = await readRecoveryBody(row, {
      yield: async () => {
        turns++;
      },
    });
  } finally {
    globalThis.performance = origPerf;
  }

  assert.equal(fullTextCalls, 0, 'cooperative readRecoveryBody must stream header.body.stream() instead of calling header.body.text()');
  assert.ok(turns >= 4, `expected cooperative yields across streamed chunks, got ${turns}`);
  assert.equal(result.text, bigText);
  assert.equal(result.undo, null);
  assert.deepEqual(result, parseRecoveryBody(rawBuf.toString('utf8')));
});

test('L18: _rapierReadBootRecovery extends boot step budget for browser IndexedDB Blobs and _rapierReadRecoveryCandidate yields cooperatively', async () => {
  const engineSrc = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const storeSrc = readFileSync(resolve(REPO, 'editor/source-store.js'), 'utf8');
  const text = ('# Heading\n\nParagraph雪😀 with words. ' + 'y'.repeat(4000) + '\n\n').repeat(40);
  const metadata = {filename: 'draft.md', docKind: 'markdown'};
  const prepared = await RapierLedger.prepareLedgerAsync({
    text,
    metadata,
    records: [],
    documentAuthority: 'doc-l18',
    revision: 0,
    complete: true,
  });
  const ledger = prepared.ledger;
  const env = RapierLedger.historyEnvelope(ledger, []);
  const historyDigest = recoveryHistoryDigest(env);
  const [charsStr, fnv, adler] = prepared.contentRoot.split(':');
  const canonicalIntegrity = {chars: Number(charsStr), fnv, adler};

  let yieldCount = 0;
  let readBodyWithYield = false;
  let extendedBy = 0;

  const ctx = vm.createContext({
    TextEncoder,
    TextDecoder,
    Blob,
    Uint8Array,
    Uint32Array,
    Int32Array,
    Float64Array,
    Array,
    Object,
    Map,
    WeakMap,
    Set,
    RegExp,
    String,
    Number,
    Math,
    Error,
    Promise,
    Symbol,
    Intl,
    DOMException,
    structuredClone,
    crypto: webcrypto,
    performance: {now: (() => { let t = 0; return () => (t += 10); })()},
    console,
    RapierLedger,
    RAPIER_STORAGE_FORBIDDEN: false,
    RAPIER_DOC_ID: 'current',
    RAPIER_SEEN_SLOT: 'current:seen',
    RAPIER_AGENT_SLOT: 'current:agent',
    _rapierRecoverySnapshotKey: () => 'snap',
    _rapierNotesDoor: {born: false},
    _rapierPersistenceRuntime: {recoveryHeld: false, captures: new WeakMap(), seenWritten: null, historyUnavailable: false},
    _rapierRecoveryBomManifest,
    _rapierRecoveryEncodingManifest,
    _rapierRecoveryStateFields,
    _rapierRecoveryStamp,
    _rapierSavedBaseline,
    _rapierSavedBaselineValid,
    _rapierSelectRestoreCandidate,
    _rapierRecoveryLedger,
    _rapierDocumentNameIsAdmissible: () => true,
    _rapierYieldUserVisibleWork: async () => {
      yieldCount++;
    },
    _rapierBeginBootRecovery: () => ({held: false}),
    _rapierBootProgress: () => {},
    _rapierHoldBootRecovery: async () => {},
    _rapierReadNativeRecovery: async () => null,
    _rapierNativeRecoveryBody: async () => {},
    _rapierRetireParkedNativeRecovery: async () => {},
    _readLocalSnapshot: () => null,
    window: {},
    localStorage: {getItem: () => null},
    RapierRecoveryWorker: {
      recoveryHeaderMatches,
      recoveryHeaderIntegrity,
      recoveryHistoryDigest,
      recoveryHistoryDigestAsync,
      parseRecoveryBody,
      readRecoveryBody: async (hdr, opts) => {
        if (opts && typeof opts.yield === 'function') readBodyWithYield = true;
        return readRecoveryBody(hdr, opts);
      },
    },
  });
  ctx.globalThis = ctx;
  vm.runInContext(storeSrc, ctx);

  const names = [
    '_rapierTextIntegrity',
    '_rapierIntegrityMatches',
    '_rapierRecoveryStateManifest',
    '_rapierRecoveryStateEntry',
    '_rapierRecoveryStateIntegrity',
    '_rapierRecoveryStateIntegrityMatches',
    '_rapierSegmentIdentity',
    '_rapierNormalizeVirtualDocumentKind',
    '_extOf',
    '_classifyDocKind',
    '_canonicalFromIdb',
    '_rapierValidateIdbDocument',
    '_rapierTrustedDocumentAuthority',
    '_rapierCheckpointCandidate',
    '_rapierAdmitRecoveryRecords',
    '_rapierHeldSlot',
    '_rapierIsHeldSlot',
    '_rapierRecoveryHeaderCandidate',
    '_rapierReadRecoveryCandidate',
    '_rapierReadBootRecovery',
  ];
  vm.runInContext(
    declarations(engineSrc, names) + '\nObject.assign(globalThis, {' + names.join(',') + '});',
    ctx
  );

  const authorityIntegrity = ctx._rapierTextIntegrity('doc-l18');
  const rawRecord = {
    docId: 'current',
    filename: 'draft.md',
    docKind: 'markdown',
    documentAuthority: 'doc-l18',
    authorityIntegrity,
    virtualDocumentKind: '',
    saveAsRequired: false,
    generation: 2,
    documentRevision: 0,
    savedGeneration: null,
    savedBaseline: null,
    nextBlockId: 10,
    historyComplete: true,
    segmentIdentity: [],
    canonicalIntegrity,
    historyDigest,
    sourceRootId: prepared.contentRoot,
    checkpointId: 'doc-l18:0:' + prepared.contentRoot,
    seenCurrent: true,
    bom: false,
    updatedAt: 1700000000000,
  };
  rawRecord.stateIntegrity = ctx._rapierRecoveryStateIntegrity(rawRecord);
  rawRecord.bomIntegrity = ctx._rapierTextIntegrity(_rapierRecoveryBomManifest(rawRecord));
  const storedMeta = recoveryRecord(rawRecord, text, null, ledger);

  ctx.openRapierDB = async () => ({});
  ctx._rapierReadDbState = async () => ({
    meta: storedMeta,
    undo: null,
    checkpoints: [],
    seen: null,
    agent: null,
  });

  const bootCtx = {
    extendStep(ms) {
      extendedBy += ms;
    },
  };
  const out = await ctx._rapierReadBootRecovery(bootCtx);
  assert.equal(out.outcome, 'candidate');
  assert.equal(out.selection.candidate.text, text);
  assert.ok(readBodyWithYield, '_rapierReadRecoveryCandidate must pass {yield} to readRecoveryBody');
  assert.ok(extendedBy >= text.length / 100, `expected boot step budget extension >= ${text.length / 100}, got ${extendedBy}`);
  assert.ok(yieldCount > 0, `expected cooperative yields during candidate admission, got ${yieldCount}`);
});
