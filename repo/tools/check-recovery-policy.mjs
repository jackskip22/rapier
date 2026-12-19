// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {declarations, engineURL} from './check-satellite-support.mjs';
import {rng} from './witnesses/_proving-ground.mjs';
import {heldRecoveryCells} from './witnesses/_held-recovery-cells.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import * as RapierRecoveryWorker from '../editor/recovery-worker.mjs';
import {_rapierRecoveryLedger} from '../editor/recovery-policy.mjs';
import {recoveryLedgerFixture} from './witnesses/_recovery-ledger-fixture.mjs';
import {startupRecoveryCells} from './witnesses/_startup-recovery-cells.mjs';
import {bootRecoveryExportCells} from './witnesses/_boot-recovery-export-cells.mjs';
import {_rapierRecoveryBomManifest, _rapierRecoveryEncodingManifest, _rapierRecoveryStateFields, _rapierSavedBaseline, _rapierSavedBaselineValid} from '../editor/recovery-policy.mjs';

const VECTORS = JSON.parse(readFileSync(new URL('./vectors/recovery-policy-a3.json', import.meta.url), 'utf8'));
const NAMES = ['_rapierRecoveryStateManifest', '_rapierRecoveryStateEntry', '_rapierRecoveryStateIntegrity',
  '_rapierRecoveryStateIntegrityMatches', '_rapierParseLocalSnapshot', '_canonicalFromIdb',
  '_rapierValidateIdbDocument', '_rapierTrustedDocumentAuthority', '_rapierCheckpointCandidate',
  '_rapierSelectRestoreCandidate'];
const HELPERS = ['_extOf', '_classifyDocKind', '_rapierNormalizeVirtualDocumentKind',
  '_rapierSegmentIdentity', '_rapierTextIntegrity', '_rapierIntegrityMatches', '_rapierHeldSlot', '_rapierIsHeldSlot', 'rapierHolds'];
const clone = value => structuredClone(value);
const json = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value); Object.values(value).forEach(freeze);
  }
  return value;
}

export async function loadPolicy({sourceURL, engine: beforeMove}) {
  const engine = readFileSync(engineURL, 'utf8');
  const source = readFileSync(sourceURL || engineURL, 'utf8');
  const seamed = /^function _rapierAdmitRecoveryRecords\(/m.test(source);
  const moduleMode = !beforeMove && !sourceURL;
  if (moduleMode) assert(seamed, 'engine admission result is required by the module selector');
  const names = (moduleMode ? NAMES.filter(name => name !== '_rapierSelectRestoreCandidate') : NAMES).concat(seamed ? ['_rapierAdmitRecoveryRecords'] : []);
  const platform = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
  const context = vm.createContext({TextEncoder, Blob, crypto: webcrypto, RapierLedger, RapierRecoveryWorker, _rapierRecoveryBomManifest, _rapierRecoveryEncodingManifest, _rapierRecoveryStateFields, _rapierSavedBaseline, _rapierSavedBaselineValid,
    _rapierRecoveryLedger: (candidate, undo) => _rapierRecoveryLedger(candidate, undo, RapierLedger), RAPIER_DOC_ID: VECTORS.documentId,
    RAPIER_DOWNLOAD_DRAFT_PREFIX: VECTORS.downloadDraftPrefix, _rapierSeenAwaiting: () => false});
  vm.runInContext(readFileSync(new URL('../editor/source-store.js', import.meta.url), 'utf8'), context);
  vm.runInContext(declarations(platform, ['RAPIER_DOCUMENT_NAME_MAX_CHARS', '_rapierDocumentNameIsAdmissible']) +
    declarations(engine, HELPERS) + declarations(source, names), context);
  const writers = ['_writeLocalSnapshot', '_rapierDownloadDraftRecord', '_srRecoveryStateManifest'];
  vm.runInContext(declarations(engine, ['_rapierCreatePersistenceRuntime', '_rapierPersistenceRuntime', '_rapierDownloadDraftSlot',
    '_rapierSourceText', '_rapierIntegrityOf', '_rapierDepartureDocKey', '_writeLocalSnapshot', '_rapierLocalSnapshotFits', '_rapierDownloadDraftRecord', '_rapierSeenAwaiting']) +
    declarations(platform, ['_srRecoveryStateManifest']), context);
  const writes = [], local = new Map();
  context._rapierRecoverySnapshotKey = () => 'recovery-proof:local';
  context.rapier = {access: {holds: {'other-window': false}}, review: {moved: new Set()},
    document: {source: context.RapierSourceStore.create('another retained source')}};
  vm.runInContext('_rapierPersistenceRuntime.recoveryBase = null', context);
  context.window = {};
  context._rapierEmbed = {active: false, refused: false};
  context.localStorage = {getItem: key => local.get(key) ?? null, removeItem: key => local.delete(key),
    setItem(key, value) { writes.push({key, value}); local.set(key, value); }};
  const policy = vm.runInContext('({' + [...names, ...writers, '_rapierTextIntegrity', '_rapierHeldSlot'].join(',') + '})', context);
  const selector = moduleMode
    ? (await import(new URL('../editor/recovery-policy.mjs', import.meta.url)))._rapierSelectRestoreCandidate
    : policy._rapierSelectRestoreCandidate;
  assert.equal(typeof selector, 'function');
  const isolatedSelector = seamed ? vm.runInNewContext('(' + selector.toString() + ')', {_rapierSavedBaseline, _rapierSavedBaselineValid}) : null;
  return {policy, seamed, selector, isolatedSelector, moduleMode, writes, local};
}

export async function checkHostRecoveryAdmission() {
  const platform = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
  const engine = readFileSync(engineURL, 'utf8');
  const b = VECTORS.base;
  const context = vm.createContext({TextEncoder, TextDecoder, Blob, ArrayBuffer, Uint8Array, DataView, RapierLedger, _rapierSavedBaseline, _rapierSavedBaselineValid,
    _rapierJournalRecord: (await import('../editor/journal-records.mjs'))._rapierJournalRecord,
    _srReady: Promise.resolve(null), _srDetachCurrent: async () => {}, _srPost() {}, document: {querySelector: () => null},
    setTimeout: (callback, ms) => { const timer = setTimeout(callback, ms); timer.unref(); return timer; }, clearTimeout,
    _srRequest: (method, params) => context.host(method, params),
    rapier: {identity: {authority: b.documentAuthority}, revision: {generation: b.generation, settled: b.documentRevision},
      document: {filename: b.filename, docKind: b.docKind}, undo: {ledger: [], branch: [], cursor: 0, earliestRevision: b.documentRevision}},
    _rapierUndoEarliestHash: () => 'host-source-root', _rapierCurrentSegmentIdentity: () => []});
  vm.runInContext(readFileSync(new URL('../editor/source-store.js', import.meta.url), 'utf8'), context);
  const names = ['RAPIER_DOCUMENT_NAME_MAX_CHARS', '_rapierDocumentNameIsAdmissible',
    '_rapierTextHasDocumentScalars', '_rapierNormalizeAdmittedText', 'RapierTextCodec',
    '_SR_RECOVERY_MAGIC', '_SR_RECOVERY_HEADER_MAX_BYTES', '_srRecoveryStateManifest',
    '_srRecoveryStateIntegrity', '_srRecoveryStateIntegrityMatches', '_srUndoIntegrityMatches',
    '_srRecoveryBlob', '_srRecoveryPayload', '_SR_EXTENSION', '_srCall', '_srMissingOnly',
    '_srSameDocument', '_srRecoveryKind', '_srInitialise', '_srDecideBoot', '_srCurrentAuthority', '_srSaveAs', '_srSaveInPlace', '_createSpeedracerPlatform'];
  vm.runInContext(declarations(engine, ['_rapierTextIntegrity', '_rapierIntegrityMatches',
    '_rapierNormalizeVirtualDocumentKind', '_rapierSegmentIdentity',
    '_rapierCreateHostUndoCheckpoint']) + declarations(platform, names), context);
  const record = {schemaVersion: 4, checkpointId: 'host-checkpoint', sourceRootId: 'host-source-root',
    generation: b.generation, documentRevision: b.documentRevision, savedGeneration: b.savedGeneration, savedBaseline: b.savedBaseline,
    nextBlockId: b.nextBlockId, historyComplete: true, dirty: true, baseFileGeneration: null,
    snapshot: {filename: b.filename, documentAuthority: b.documentAuthority,
      virtualDocumentKind: b.virtualDocumentKind, saveAsRequired: b.saveAsRequired,
      docKind: b.docKind, canonicalText: VECTORS.text}};
  const undo = context._rapierCreateHostUndoCheckpoint({...clone(b), sourceRootId: record.sourceRootId,
    history: {ledger: [], branch: [], cursor: 0}});
  undo.checkpointId = record.checkpointId;
  undo.integrity = context._rapierTextIntegrity(JSON.stringify(undo));
  record.undo = undo;
  const encoded = await context._srRecoveryBlob(record).arrayBuffer();
  const bytes = new Uint8Array(encoded), offset = 8 + new DataView(encoded).getUint32(4, true);
  const original = JSON.parse(new TextDecoder().decode(bytes.subarray(8, offset)));
  const payload = (change, rebind = true) => {
    const metadata = clone(original); change(metadata);
    if (rebind) metadata.stateIntegrity = context._srRecoveryStateIntegrity(metadata);
    const header = new TextEncoder().encode(JSON.stringify(metadata));
    const prefix = bytes.slice(0, 8); new DataView(prefix.buffer).setUint32(4, header.byteLength, true);
    return new Blob([prefix, header, bytes.subarray(offset)]);
  };
  const valid = await context._srRecoveryPayload(new Blob([bytes]));
  assert.equal(valid.snapshot.canonicalText, VECTORS.text);
  assert.equal(valid.savedGeneration, b.savedGeneration);
  assert.deepEqual(json(valid.savedBaseline), b.savedBaseline);
  assert.equal((await context._srRecoveryPayload(payload(v => { v.savedGeneration = null; }))).savedGeneration, null);
  assert.equal((await context._srRecoveryPayload(payload(v => { v.savedBaseline = null; }))).savedBaseline, null);
  await assert.rejects(context._srRecoveryPayload(payload(v => { v.savedBaseline.contentId += '-changed'; }, false)),
    /integrity/i, 'a changed saved baseline cannot borrow the prior recovery receipt');
  const refused = [
    ['old schema', v => { v.schemaVersion = 3; }],
    ['string schema', v => { v.schemaVersion = '5'; }],
    ['string integrity schema', v => { v.integritySchema = '1'; }],
    ...[{}, {rootId: 'root', metadata: {filename: 'notes.md', docKind: 'markdown'}},
      {...b.savedBaseline, contentId: ''}, {...b.savedBaseline, metadata: {filename: 'notes.md', docKind: 'unknown'}}]
      .map(savedBaseline => ['malformed saved baseline', v => { v.savedBaseline = savedBaseline; }]),
    ...['generation', 'documentRevision', 'nextBlockId', 'savedGeneration', 'savedBaseline', 'historyComplete', 'dirty',
      'checkpointId', 'sourceRootId', 'baseFileGeneration'].map(key => ['missing ' + key, v => { delete v[key]; }]),
    ...['filename', 'documentAuthority', 'virtualDocumentKind', 'saveAsRequired', 'docKind']
      .map(key => ['missing snapshot.' + key, v => { delete v.snapshot[key]; }]),
  ];
  for (const [name, change] of refused)
    await assert.rejects(context._srRecoveryPayload(payload(change)), /recovery/i, name + ' cannot restore source');

  const start = async change => {
    const history = clone(undo); delete history.integrity; change(history);
    history.integrity = context._rapierTextIntegrity(JSON.stringify(history));
    const historyBytes = new TextEncoder().encode(JSON.stringify(history));
    const metadata = clone(original); metadata.undoBytes = historyBytes.byteLength;
    const header = new TextEncoder().encode(JSON.stringify(metadata));
    const prefix = bytes.slice(0, 8); new DataView(prefix.buffer).setUint32(4, header.byteLength, true);
    const atomic = new Blob([prefix, header, bytes.subarray(offset, offset + original.canonicalBytes), historyBytes]);
    context._srState = {preferences: {}, recents: [], current: null, writeChain: Promise.resolve(), recoveryChain: Promise.resolve(null)};
    const gets = [];
    context.host = async (method, params) => {
      if (method === 'ui/initialize') return {hostCapabilities: {extensions: {'website.rapier/speedracer': {store: {}, files: {}}}}};
      if (method === 'speedracer/store/get') { gets.push(params.key); return params.key === 'recovery' ? {value: atomic, version: 1} : {value: null, version: 0}; }
      if (method === 'speedracer/store/put') return context.put(params);
      throw new Error('unexpected ' + method);
    };
    context._srReady = context._srInitialise();
    const initial = await context._srDecideBoot();
    assert.deepEqual(gets, ['preferences', 'document', 'recents', 'recovery'], 'history has no separate durable owner');
    assert.equal(initial.recovery.snapshot.canonicalText, VECTORS.text);
    return initial.recovery.undo;
  };
  assert.equal((await start(() => {})).documentRevision, b.documentRevision);
  const obsoleteUndo = [
    ['old schema', v => { v.schemaVersion = 4; }], ['string schema', v => { v.schemaVersion = '5'; }],
    ['string generation', v => { v.generation = String(v.generation); }],
    ['string revision', v => { v.documentRevision = String(v.documentRevision); }],
    ['missing virtual kind', v => { delete v.virtualDocumentKind; }],
    ['missing save disposition', v => { delete v.saveAsRequired; }],
  ];
  for (const [name, change] of obsoleteUndo) await assert.rejects(start(change), /recovery/i,
    name + ' cannot admit a partial source-only checkpoint');
  const oldMagic = bytes.slice(); oldMagic[3] = 49;
  await assert.rejects(context._srRecoveryPayload(new Blob([oldMagic])), /recovery/i, 'old split format is retained but unsupported');

  await start(() => {});
  const adapter = context._createSpeedracerPlatform();
  let retained = new Blob([bytes]), puts = 0;
  context.put = async ({key, value, ifVersion}) => {
    assert.equal(key, 'recovery'); assert.equal(ifVersion, 1);
    puts++; retained = value; return {version: 2};
  };
  await adapter.persistRecovery(record);
  assert.equal(puts, 1);
  assert.equal((await context._srRecoveryPayload(retained)).undo.checkpointId, record.checkpointId);
  for (const committed of [false, true]) {
    await start(() => {});
    const previous = context._srState.recovery, priorBytes = retained;
    const next = clone(record); next.checkpointId += '-next'; next.undo.checkpointId = next.checkpointId;
    delete next.undo.integrity; next.undo.integrity = context._rapierTextIntegrity(JSON.stringify(next.undo));
    context.put = async ({value}) => { puts++; if (committed) retained = value; throw new Error(committed ? 'lost reply' : 'quota'); };
    await assert.rejects(adapter.persistRecovery(next), /quota|lost reply/);
    assert.equal(context._srState.recovery, previous, 'failed publication retains previous canonical memory');
    if (!committed) assert.equal(retained, priorBytes, 'quota refusal preserves previous bytes');
    const count = puts;
    await assert.rejects(adapter.persistRecovery(next), /uncertain/);
    await assert.rejects(adapter.clearRecovery(), /uncertain/);
    assert.equal(puts, count, 'unknown publication cannot be blindly retried');
  }
  const clean = {...valid, dirty: false, snapshot: {...valid.snapshot, saveAsRequired: false}};
  const resumed = {documentAuthority: clean.snapshot.documentAuthority, name: clean.snapshot.filename,
    text: clean.snapshot.canonicalText, bom: clean.snapshot.bom, generation: 'resumed'};
  assert.equal(context._srRecoveryKind(clean, resumed), 'recovery-bound', 'clean resumed bytes keep canonical history');
  assert.equal(context._srRecoveryKind(clean, {...resumed, text: resumed.text + '!'}), 'recovery-conflict');
  assert.equal(context._srRecoveryKind(clean, {...resumed, name: 'external-name.md'}), 'recovery-conflict');
  assert.equal(context._srRecoveryKind(clean, {...resumed, bom: !resumed.bom}), 'recovery-conflict');
  return {refusedRecoveryForms: refused.length, refusedUndoForms: obsoleteUndo.length, cleanBoundHistoryForms: 4};
}

export async function checkRecoveryPolicy({sourceURL = null, engine = false} = {}) {
  const {policy: p, seamed, selector, isolatedSelector, moduleMode, writes, local} = await loadPolicy({sourceURL, engine});
  let passed = 0;
  const failures = [];
  const check = (name, fn) => {
    try { fn(); passed++; }
    catch (error) { failures.push({name, message: error.message}); }
  };
  const record = (kind, change = {}) => {
    const {text = VECTORS.text, ...metadata} = change;
    const value = {...clone(VECTORS.base), ...metadata, docId: VECTORS.documentId, integritySchema: 6,
      checkpointId: 'proof-checkpoint', sourceRootId: 'proof-root'};
    const safeMetadata = RapierLedger._rapierValidMetadata({filename: value.filename, docKind: value.docKind})
      ? value : {...value, filename: VECTORS.base.filename, docKind: VECTORS.base.docKind};
    const ledger = recoveryLedgerFixture(text, safeMetadata);
    value.sourceRootId = ledger.head.root;
    if (kind === 'local') Object.assign(value, {ledger, markdown: text, charCount: text.length, ts: metadata.ts ?? 10});
    else {
      Object.assign(value, {canonicalText: text, updatedAt: metadata.ts ?? 10});
      value.undo = {...RapierLedger.historyEnvelope(ledger, value.segmentIdentity),
        filename: value.filename, docKind: value.docKind, generation: value.generation, checkpointId: value.checkpointId};
      value.undo.integrity = p._rapierTextIntegrity(JSON.stringify(value.undo));
    }
    if (kind === 'checkpoint') value.slot = metadata.slot || VECTORS.documentId + ':a';
    value[kind === 'idb' ? 'canonicalIntegrity' : 'integrity'] = p._rapierTextIntegrity(text);
    value.authorityIntegrity = p._rapierTextIntegrity(value.documentAuthority);
    value.stateIntegrity = p._rapierRecoveryStateIntegrity(value);
    return value;
  };
  const parseLocal = value => {
    if (!value) return null;
    if (value.bodyKey && !Object.hasOwn(value, 'markdown')) return p._rapierParseLocalSnapshot(JSON.stringify(value));
    try {
      const {markdown, ledger, undo, ...header} = value;
      header.bodyKey = 'recovery-proof:local:body:fixture';
      header.historyDigest = RapierRecoveryWorker.recoveryHistoryDigest(RapierLedger.historyEnvelope(ledger));
      header.headerIntegrity = RapierRecoveryWorker.recoveryHeaderIntegrity(header);
      local.set(header.bodyKey, Array.from(RapierRecoveryWorker.recoveryBodyParts(markdown, null, ledger)).join(''));
      return p._rapierParseLocalSnapshot(JSON.stringify(header));
    } catch (_) { return null; }
  };
  const choose = (meta = null, local = null, checkpoints = []) => {
    const db = freeze(clone({meta, checkpoints, undo: meta?.undo || null})), snapshot = freeze(parseLocal(local));
    const before = JSON.stringify({db, snapshot});
    const result = seamed
      ? selector(freeze(p._rapierAdmitRecoveryRecords(db, snapshot)))
      : selector(db, snapshot);
    assert.equal(JSON.stringify({db, snapshot}), before, 'borrowed inputs changed');
    return json(result);
  };
  const admit = (kind, value) => kind === 'idb' ? p._rapierValidateIdbDocument(freeze(value)).valid
    : kind === 'local' ? !!parseLocal(value) : !!p._rapierCheckpointCandidate(freeze(value));
  const assertUnsafe = result => {
    assert.equal(result.integrityIssue, true);
    assert.equal(result.candidate.savedGeneration, null);
    assert.equal(result.candidate.saveAsRequired, true);
  };

  check('literal-manifest-field-order-and-values', () => assert.equal(p._rapierRecoveryStateManifest(VECTORS.base), VECTORS.manifest));
  check('obsolete-ten-field-manifest-refused', () => {
    const value = record('checkpoint'); delete value.segmentIdentity;
    value.stateIntegrity = p._rapierTextIntegrity(VECTORS.obsoleteManifest);
    assert.equal(p._rapierRecoveryStateIntegrityMatches(value), false);
  });
  check('current-manifest-with-absent-identity-is-canonical', () => {
    const value = record('checkpoint'); delete value.segmentIdentity;
    value.stateIntegrity = p._rapierRecoveryStateIntegrity(value);
    assert.equal(p._rapierRecoveryStateIntegrityMatches(value), true);
  });
  check('actual-local-writer-round-trips-canonical-manifest', () => {
    const b = VECTORS.base;
    assert.equal(p._writeLocalSnapshot(VECTORS.text, b.filename, b.generation, b.documentRevision,
      b.historyComplete, b.savedGeneration, b.documentAuthority, b.virtualDocumentKind,
      b.saveAsRequired, b.docKind, b.nextBlockId, b.segmentIdentity, recoveryLedgerFixture(VECTORS.text, b), false, b.savedBaseline), true);
    const value = JSON.parse(writes.at(-1).value), admitted = parseLocal(value);
    assert.equal(admitted.markdown, VECTORS.text); assert.equal(admitted.metadataVerified, true);
    assert.equal(p._rapierRecoveryStateManifest(value), VECTORS.manifest);
  });
  check('actual-download-draft-writer-round-trips-canonical-manifest', () => {
    const b = VECTORS.base;
    const value = p._rapierDownloadDraftRecord({...clone(b), canonicalText: VECTORS.text, sourceRootId: 'proof-root'}, b.generation, b.documentRevision);
    const admitted = p._rapierCheckpointCandidate(value);
    assert.equal(admitted.text, VECTORS.text); assert.equal(admitted.metadataVerified, true);
    assert.equal(p._rapierRecoveryStateManifest(value), VECTORS.manifest);
  });
  for (const kind of ['idb', 'local', 'checkpoint']) {
    check(kind + '-bom-bound-to-canonical-source-and-authority', () => {
      const value = record(kind, {bom: true});
      value.bomIntegrity = p._rapierTextIntegrity(_rapierRecoveryBomManifest(value));
      const selected = choose(kind === 'idb' ? value : null, kind === 'local' ? value : null, kind === 'checkpoint' ? [value] : []);
      assert.equal(selected.candidate.bom, true); assert.equal(selected.integrityIssue, false);
      assert.equal(p._rapierRecoveryStateManifest(value), VECTORS.manifest, 'BOM adds no state-manifest migration');
      for (const change of [v => { v.bom = false; }, v => { delete v.bom; }, v => { delete v.bomIntegrity; },
        v => { v.documentAuthority += '-changed'; v.stateIntegrity = p._rapierRecoveryStateIntegrity(v); },
        v => { v[kind === 'idb' ? 'canonicalIntegrity' : 'integrity'] = p._rapierTextIntegrity('other source'); }]) {
        const damaged = clone(value); change(damaged);
        assert.equal(p._rapierRecoveryStateIntegrityMatches(damaged), false, 'an altered BOM declaration cannot regain file metadata');
      }
    });
  }
  check('active-host-manifest-binds-the-saved-baseline', () => {
    const b = VECTORS.base;
    const manifest = p._srRecoveryStateManifest({...clone(b), snapshot: {...clone(b), bom: true}, dirty: true, baseFileGeneration: 'file-7'});
    assert.equal(manifest, '["notes.md",true,"recovery-proof-a","",false,"markdown",7,4,7,{"rootId":"45:1jlb0xv:m280i3","contentId":"31:1qo73j7:i1fycr","metadata":{"filename":"notes.md","docKind":"markdown"}},3,true,true,"file-7"]');
  });
  check('empty-evidence-has-no-candidate', () => {
    const result = choose(); assert.equal(result.candidate, null); assert.equal(result.integrityIssue, false);
  });
  for (const kind of ['idb', 'local', 'checkpoint']) {
    check(kind + '-exact-source-and-confirmed-generation', () => {
      const value = record(kind);
      const result = choose(kind === 'idb' ? value : null, kind === 'local' ? value : null, kind === 'checkpoint' ? [value] : []);
      assert.equal(result.candidate.kind, kind); assert.equal(result.candidate.text, VECTORS.text);
      assert.equal(result.candidate.savedGeneration, 7); assert.equal(result.integrityIssue, false);
    });
    for (const change of VECTORS.refusedShapes) check(kind + '-refuses-' + change.field + '-' + JSON.stringify(change.value), () => {
      const value = record(kind); value[change.field] = change.value;
      value.stateIntegrity = p._rapierRecoveryStateIntegrity(value);
      assert.equal(admit(kind, value), false);
    });
    check(kind + '-content-damage-refused', () => {
      const value = record(kind); value[kind === 'local' ? 'markdown' : 'canonicalText'] += ' damaged';
      assert.equal(admit(kind, value), false);
    });
    check(kind + '-metadata-damage-refused', () => {
      const value = record(kind); value.generation++;
      assert.equal(admit(kind, value), false);
    });
    check(kind + '-unverified-authority-not-borrowed-from-live-document', () => {
      const value = record(kind); value.authorityIntegrity = p._rapierTextIntegrity('other');
      const result = choose(kind === 'idb' ? value : null, kind === 'local' ? value : null, kind === 'checkpoint' ? [value] : []);
      assert.equal(result.candidate.documentAuthority, '');
    });
  }
  for (const name of VECTORS.invalidNames) {
    for (const kind of ['local', 'checkpoint']) check(kind + '-inadmissible-name-' + JSON.stringify(name), () => {
      const value = record(kind, {filename: name});
      const result = choose(null, kind === 'local' ? value : null, kind === 'checkpoint' ? [value] : []);
      if (kind === 'local') { assert.equal(result.candidate, null); return; }
      assertUnsafe(result); assert.equal(result.candidate.filename, 'recovered.txt');
      assert.equal(result.candidate.docKind, 'text'); assert.equal(result.candidate.documentAuthority, '');
    });
    check('idb-inadmissible-name-salvage-' + JSON.stringify(name), () => {
      const result = choose(record('idb', {filename: name}));
      assertUnsafe(result); assert.equal(result.candidate.kind, 'idb-salvage');
      assert.equal(result.candidate.filename, 'recovered.txt'); assert.equal(result.candidate.documentAuthority, '');
    });
  }
  for (const difference of VECTORS.peerDifferences) check('peer-divergence-' + difference.field, () => {
    const result = choose(record('idb'), record('local', {[difference.field]: difference.value}));
    assert.equal(result.candidate.kind, 'idb');
    if (difference.field === 'documentAuthority') assert.equal(result.integrityIssue, false, 'foreign generations cannot compete with a valid primary');
    else assertUnsafe(result);
  });
  check('equal-head-copies-with-different-authors-are-divergent-history', () => {
    const primary = record('idb'), safety = record('local');
    const records = structuredClone(safety.ledger.records);
    records[0].transaction.actor = {kind: 'agent', id: 'different-author', name: 'Other writer'};
    safety.ledger = RapierLedger.exportLedger({text: safety.markdown,
      metadata: {filename: safety.filename, docKind: safety.docKind}, records,
      documentAuthority: safety.documentAuthority, revision: safety.documentRevision,
      root: safety.sourceRootId, complete: safety.historyComplete});
    assertUnsafe(choose(primary, safety));
  });
  check('same-generation-different-timestamp-is-not-divergence', () => {
    const result = choose(record('idb'), record('local', {ts: 20}));
    assert.equal(result.candidate.kind, 'local'); assert.equal(result.integrityIssue, false);
  });
  check('corrupt-newer-idb-does-not-install-or-confirm', () => {
    const damaged = record('idb', {generation: 20}); damaged.canonicalText += ' corrupt';
    const result = choose(damaged, record('local'));
    assert.equal(result.candidate.kind, 'local'); assertUnsafe(result); assert.equal(result.idb.valid, false);
  });
  check('corrupt-older-idb-remains-visible-integrity-evidence', () => {
    const damaged = record('idb', {generation: 1}); damaged.canonicalText += ' corrupt';
    const result = choose(damaged, record('local')); assertUnsafe(result); assert.equal(result.idb.valid, false);
  });
  for (const schema of VECTORS.idbEvidenceSchemas) for (const generation of VECTORS.idbEvidenceGenerations) {
    check('idb-evidence-' + JSON.stringify(schema.value) + '-' + JSON.stringify(generation.value), () => {
      const damaged = record('idb');
      damaged.integritySchema = schema.value; damaged.generation = generation.value;
      damaged.canonicalText += ' damaged';
      const local = record('local');
      const result = choose(damaged, local);
      assert.equal(result.candidate.kind, 'local');
      assert.equal(result.idb.valid, false); assert.equal(result.idb.canonical, damaged.canonicalText);
      const issue = schema.issue;
      assert.equal(result.integrityIssue, issue);
      assert.equal(result.candidate.savedGeneration, issue ? null : VECTORS.base.savedGeneration);
      assert.equal(result.candidate.saveAsRequired, issue);
      if (seamed) {
        const admission = p._rapierAdmitRecoveryRecords(freeze({meta: damaged, checkpoints: [], undo: damaged.undo}), freeze(parseLocal(local)));
        assert.equal(admission.idbEvidence, schema.issue);
        assert.deepEqual(json(isolatedSelector(freeze(admission))), result);
      }
    });
  }
  check('invalid-idb-only-salvages-exact-text-with-no-authority', () => {
    const damaged = record('idb'); damaged.canonicalText += ' partial';
    const result = choose(damaged); assertUnsafe(result);
    assert.equal(result.candidate.kind, 'idb-salvage'); assert.equal(result.candidate.text, damaged.canonicalText);
    assert.equal(result.candidate.documentAuthority, ''); assert.equal(result.candidate.historyComplete, false);
  });
  check('old-schema-is-not-salvaged', () => {
    const value = record('idb'); value.integritySchema = 3;
    assert.equal(choose(value).candidate, null);
  });
  check('foreign-download-draft-cannot-outrank-primary-authority', () => {
    const draft = record('checkpoint', {generation: 99, documentAuthority: 'foreign', slot: VECTORS.downloadDraftPrefix + 'foreign'});
    assert.equal(choose(record('idb'), null, [draft]).candidate.kind, 'idb');
  });
  check('download-draft-remains-recoverable-without-primary-record', () => {
    const draft = record('checkpoint', {generation: 99, documentAuthority: 'foreign', slot: VECTORS.downloadDraftPrefix + 'foreign'});
    assert.equal(choose(null, null, [draft]).candidate.documentAuthority, 'foreign');
  });
  check('matching-authority-download-draft-can-win', () => {
    const draft = record('checkpoint', {generation: 99, slot: VECTORS.downloadDraftPrefix + 'same'});
    assert.equal(choose(record('idb'), null, [draft]).candidate.generation, 99);
  });

  const rank = {idb: 4, local: 3, checkpoint: 2, 'idb-salvage': 1};
  const better = (a, b) => {
    const left = [a.generation, Number(a.verified), a.ts, rank[a.kind]];
    const right = [b.generation, Number(b.verified), b.ts, rank[b.kind]];
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return left[i] > right[i];
    return false;
  };
  const random = rng(VECTORS.seed);
  for (let i = 0; i < 384; i++) check('generated-ranking-' + i, () => {
    const rows = ['idb', 'local', 'checkpoint'].map(kind => ({kind, generation: random.int(1, 4), ts: random.int(1, 4), verified: true}));
    let expected = rows[0]; for (const row of rows.slice(1)) if (better(row, expected)) expected = row;
    const result = choose(record('idb', rows[0]), record('local', rows[1]), [record('checkpoint', rows[2])]);
    assert.equal(result.candidate.kind, expected.kind); assert.equal(result.candidate.generation, expected.generation);
  });
  if (seamed) {
    check('admission-result-has-no-source-record-or-callback', () => {
      const admitted = p._rapierAdmitRecoveryRecords(freeze({meta: record('idb'), checkpoints: []}), null);
      assert.deepEqual(Object.keys(admitted).sort(), ['candidates', 'idb', 'idbEvidence']);
      const visit = value => {
        assert.notEqual(typeof value, 'function');
        if (value && typeof value === 'object') Object.values(value).forEach(visit);
      };
      visit(admitted);
      isolatedSelector(freeze(admitted));
    });
    check('checkpoint-authority-is-independent-of-slot-prefix', () => {
      const draft = record('checkpoint', {generation: 99, documentAuthority: 'foreign', slot: 'another-scope:foreign'});
      assert.equal(choose(record('idb'), null, [draft]).candidate.kind, 'idb');
    });
    check('held-slot-is-never-a-candidate', () => {
      const held = record('checkpoint', {generation: 99, slot: p._rapierHeldSlot()});
      assert.equal(p._rapierHeldSlot(), VECTORS.documentId + ':held');
      assert.equal(choose(record('idb'), null, [held]).candidate.generation, VECTORS.base.generation);
      assert.equal(choose(null, null, [held]).candidate, null);
      assert.equal(choose(null, null, [held, record('checkpoint', {generation: 99})]).candidate.generation, 99);
    });
    for (let i = 0; i < 192; i++) check('admitted-ranking-independent-of-engine-' + i, () => {
      const rows = ['idb', 'local', 'checkpoint'].map(kind => ({kind, generation: random.int(1, 4), ts: random.int(1, 4),
        verified: random.bool(), metadataVerified: true, text: 'same', filename: 'notes.md', savedGeneration: null, savedBaseline: null, saveAsRequired: false}));
      let expected = rows[0]; for (const row of rows.slice(1)) if (better(row, expected)) expected = row;
      const admission = freeze({candidates: rows, idb: {valid: true}, idbEvidence: null});
      const result = isolatedSelector(admission);
      assert.equal(result.candidate.kind, expected.kind); assert.equal(result.candidate.verified, expected.verified);
    });
  }
  check('segment-rows-are-the-recovery-modules-own-data', () => {
    const blocks = [{id: 1, type: 'heading', raw: '# One'}, {id: 2, type: 'paragraph', raw: 'Two'}];
    const c = vm.createContext({RapierRecoveryWorker, RapierSourceStore: {fnv1a32: text => 'h' + text.length},
      rapier: {document: {docKind: 'markdown', blocks}}, _rapierCurrentBodyBlockSpans: () => [{start: 0, end: 5}, {start: 7, end: 10}]});
    vm.runInContext(declarations(readFileSync(engineURL, 'utf8'), ['_rapierSegmentIdentity', '_rapierBlockRawHash', '_fnv1a32',
      '_rapierCurrentSegmentIdentity']) + '\nglobalThis.RapierRecoveryWorker = RapierRecoveryWorker;', c);
    const rows = vm.runInContext('_rapierCurrentSegmentIdentity()', c);
    assert.deepEqual(json(rows), [[1, 'heading', 0, 5, 'h5'], [2, 'paragraph', 7, 10, 'h3']]);
    assert(Object.isFrozen(rows) && rows.every(row => Object.isFrozen(row)));
    assert.equal(c._rapierSegmentIdentity(rows), rows);
    assert.deepEqual(json(c._rapierSegmentIdentity([['1', 'p', '0', '2', 'h']])), [[1, 'p', 0, 2, 'h']]);
    assert.throws(() => RapierRecoveryWorker.recoveryRows([[1, 'p', 0, 2, 'h']]), /plain data/);
    assert.throws(() => RapierRecoveryWorker.recoveryRow(1, {}), /plain data/);
  });
  const held = await heldRecoveryCells({sourceURL});
  passed += held.passed;
  failures.push(...held.failures);
  const startup = await startupRecoveryCells({sourceURL});
  passed += startup.cells.length;
  failures.push(...startup.failures);

  let rescue;
  try { rescue = await bootRecoveryExportCells(); passed += rescue.cells; }
  catch (error) { failures.push({name: 'boot-recovery-export', error: String(error.stack || error)}); }
  return {scope: VECTORS.scope, node: process.version, source: sourceURL ? String(sourceURL) : String(engineURL), seamed, moduleMode,
    seed: VECTORS.seed, passed, failed: failures.length, failures,
    held, startup, rescue,
    limits: ['No browser storage persistence or load-fence proof', 'No packed-size measurement', 'Selector closure is proven separately; admission helpers retain their existing owners']};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert(args.length <= 1 && (!args.length || args[0] === '--engine' || args[0].startsWith('--source=')), 'usage: node tools/check-recovery-policy.mjs [--engine | --source=/absolute/proposal.js]');
  const report = await checkRecoveryPolicy({engine: args[0] === '--engine', sourceURL: args[0]?.startsWith('--source=') ? pathToFileURL(args[0].slice('--source='.length)) : null});
  console.log(JSON.stringify(report, null, 2)); process.exitCode = report.failed ? 1 : 0;
}
