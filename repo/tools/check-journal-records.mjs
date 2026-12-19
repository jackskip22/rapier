// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {declarations, engineURL, plain} from './check-satellite-support.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';
import * as undoChain from '../editor/undo-chain.mjs';
import * as ledgerApi from '../kit/rapier-ledger.mjs';
import * as RapierJournalRecords from '../kit/ledger/journal-records.mjs';
import {plainData} from '../kit/ledger/data.mjs';
const documentMetadata = {filename: 'journal.txt', docKind: 'text'};

const names = ['_rapierTransformSplices', '_rapierRecordSplices', '_rapierValidLedgerRecord'];
const limits = ['_RAPIER_TRANSACTION_ACTOR_LIMIT', '_RAPIER_TRANSACTION_OPERATION_LIMIT', '_RAPIER_TRANSACTION_REQUEST_LIMIT'];
const vectors = JSON.parse(readFileSync(new URL('./vectors/journal-records-a3.json', import.meta.url)));
const clone = value => structuredClone(value);
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze); Object.freeze(value);
  }
  return value;
}
function setPath(value, path, replacement, remove = false) {
  const parts = path.split('.'), last = parts.pop();
  const parent = parts.reduce((object, key) => object[key], value);
  if (remove) delete parent[last]; else parent[last] = clone(replacement);
}

function replay(text, splices, inverse = false) {
  const chars = String(text ?? '').split('');
  const rows = inverse ? [...splices].reverse() : splices;
  for (const row of rows) {
    const pos = Number(row.pos), removed = inverse ? row.inserted : row.removed;
    const inserted = inverse ? row.removed : row.inserted;
    if (!Number.isSafeInteger(pos) || pos < 0 || pos > chars.length ||
        chars.slice(pos, pos + removed.length).join('') !== removed) return null;
    chars.splice(pos, removed.length, ...inserted.split(''));
  }
  return chars.join('');
}
const inverseRows = rows => [...rows].reverse().map(row => ({pos: row.pos, removed: row.inserted, inserted: row.removed}));

async function load(engine, explicit) {
  const source = readFileSync(typeof engine === 'string' ? resolve(engine) : engineURL, 'utf8');
  const platform = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
  const codec = vm.runInNewContext(declarations(platform, ['RapierTextCodec']) + '\nRapierTextCodec');
  let encoderConstructions = 0;
  class CountedEncoder extends TextEncoder { constructor() { super(); encoderConstructions++; } }
  const storeScope = {TextEncoder: CountedEncoder};
  vm.runInNewContext(readFileSync(new URL('../editor/source-store.js', import.meta.url), 'utf8'), storeScope);
  const byteCounter = vm.runInNewContext(declarations(source, ['_rapierSourceEncoder', '_rapierJournalUtf8Length']) +
    '\n_rapierJournalUtf8Length', {RapierSourceStore: storeScope.RapierSourceStore});
  const state = {identity: {authority: vectors.authority}, undo: {ledger: []}};
  const trap = new Proxy({}, {get() { throw new Error('journal satellite read live state'); }});
  const context = explicit ? {rapier: trap, RapierTextCodec: trap,
    _rapierJournalUtf8Length() { throw new Error('journal satellite read an implicit byte counter'); }}
    : {rapier: state, RapierTextCodec: codec, _rapierJournalUtf8Length: byteCounter};
  const api = engine
    ? vm.runInNewContext("'use strict';\n" + declarations(source, [...limits, ...names]) + '\n({' + [...limits, ...names].join(',') + '})', context)
    : await import('../editor/journal-records.mjs');
  const normalize = vm.runInNewContext(declarations(source, ['_rapierBoundTransactionText', '_rapierNormalizeTransactionContext']) +
    '\n_rapierNormalizeTransactionContext', Object.fromEntries(limits.map(name => [name, api[name]])));
  const validate = (record, prior = null, earlier = [], options = {}) => {
    const {authority = vectors.authority, maximum = codec.maxDocumentBytes, utf8Length = byteCounter, allowGap = false} = options;
    freeze(record); freeze(prior); freeze(earlier);
    if (explicit) return api._rapierValidLedgerRecord(record, prior, earlier, authority, maximum, utf8Length, allowGap);
    state.identity.authority = authority;
    context.RapierTextCodec = {maxDocumentBytes: maximum};
    context._rapierJournalUtf8Length = utf8Length;
    return api._rapierValidLedgerRecord(record, prior, earlier, allowGap);
  };
  return {api, validate, source, codec, byteCounter, normalize, engine, Store: storeScope.RapierSourceStore,
    encoderConstructions: () => encoderConstructions};
}

function transaction(revision, parent, extra = {}) {
  return {...clone(vectors.baseRecord.transaction), id: 'journal:' + revision, revision,
    baseRevision: revision - 1, parent, ...extra};
}

function history(Store, events, initial = 'a\r\n🙂z') {
  const store = Store.create(initial), initialRoot = store.rootId;
  const ledger = [], snapshots = [initial]; let branch = [], cursor = 0;
  for (const event of events) {
    let rows, target = null, after;
    if (event.kind === 'undo') {
      if (!cursor) continue;
      target = branch[--cursor]; rows = inverseRows(target.splices); after = target.before;
    } else if (event.kind === 'redo') {
      if (cursor >= branch.length) continue;
      target = branch[cursor++]; rows = target.splices; after = target.after;
    } else {
      let value = store.read(); rows = [];
      for (const edit of event.edits) {
        const units = Array.from(value), at = edit.at % (units.length + 1);
        const pos = units.slice(0, at).join('').length;
        const removed = units.slice(at, at + edit.remove).join('');
        const row = {pos, removed, inserted: edit.insert};
        units.splice(at, edit.remove, ...Array.from(edit.insert));
        value = units.join(''); rows.push(row);
      }
      after = value;
    }
    const before = store.read(), beforeHash = store.rootId;
    for (const row of rows) store.splice(row.pos, row.removed, row.inserted);
    assert.equal(store.read(), after, 'independent branch snapshot agrees with the real source store');
    const tx = transaction(ledger.length + 1, ledger.at(-1)?.transaction.id || null,
      target ? {[event.kind === 'undo' ? 'reverts' : 'reapplies']: target.id} : {});
    const record = {beforeHash, afterHash: store.rootId, transaction: tx, ...(target ? {} : {splices: rows})};
    if (!target) {
      branch = branch.slice(0, cursor);
      branch.push({id: tx.id, before, after, splices: rows}); cursor = branch.length;
    }
    ledger.push(record); snapshots.push(after);
  }
  return {initial, snapshots, current: store.read(),
    envelope: {schemaVersion: 5, earliestMetadata: {...documentMetadata}, documentMetadata: {...documentMetadata}, documentAuthority: vectors.authority, documentRevision: ledger.length,
      ledger, branch: branch.map(row => row.id), cursor, earliestRevision: 0, earliestHash: initialRoot,
      sourceRootId: store.rootId, segmentIdentity: [], historyComplete: true, trimReason: '', trimmedBytes: 0}};
}

function checkHistory(owner, fixture) {
  const {api, validate} = owner, {ledger} = fixture.envelope;
  freeze(fixture);
  let current = fixture.initial;
  for (let index = 0; index < ledger.length; index++) {
    const prefix = ledger.slice(0, index), row = ledger[index];
    assert.equal(validate(row, ledger[index - 1] || null, prefix), true, 'valid preceding prefix admits the row');
    const splices = api._rapierRecordSplices(row, prefix);
    assert.ok(splices, 'row resolves against its preceding prefix');
    const expected = fixture.snapshots[index + 1];
    assert.equal(replay(current, splices), expected, 'array replay equals independently retained snapshot');
    assert.equal(api._rapierTransformSplices(current, splices), expected, 'forward replay is exact');
    assert.equal(api._rapierTransformSplices(expected, splices, true), current, 'inverse replay is exact');
    assert.equal(validate(row, ledger[index - 1] || null, prefix, {authority: 'different'}), false,
      'the same row cannot be admitted under a different supplied authority');
    current = expected;
  }
  assert.equal(current, fixture.current);
  for (let index = ledger.length - 1; index >= 0; index--) {
    current = api._rapierTransformSplices(current, api._rapierRecordSplices(ledger[index], ledger.slice(0, index)), true);
  }
  assert.equal(current, fixture.initial, 'full reverse replay returns the exact initial CR/LF and Unicode source');
}

function install(owner, fixture) {
  const {api, source, Store, byteCounter, codec} = owner;
  let authorityReads = 0;
  const identity = {};
  Object.defineProperty(identity, 'authority', {get() { authorityReads++; return vectors.authority; }});
  const rapier = {identity, revision: {settled: fixture.revision ?? fixture.envelope.documentRevision},
    document: {source: Store.create(fixture.current, fixture.root ?? fixture.envelope.sourceRootId),
      ...documentMetadata, projection: {wysiwyg: 'unavailable'}},
    undo: {ledger: [{transaction: {id: 'previous'}}], branch: [], cursor: 0, trimmedBytes: 0}};
  const persistence = {durable: null};
  const bindings = {...api, ...undoChain, RapierJournalRecords, RapierLedger: ledgerApi, rapier, RapierSourceStore: Store, RapierTextCodec: codec,
    _rapierJournalUtf8Length: byteCounter, _rapierPersistenceRuntime: persistence,
    _rapierCurrentSegmentIdentity() { throw new Error('text history must not read a Markdown projection'); }};
  const functions = ['_rapierInstallRestoredHistory', '_rapierSourceText',
    '_rapierResetSource', '_rapierCreateSourceStore', '_rapierSourceRootAfter', '_rapierSpliceHash',
    '_rapierTextIntegrity', '_rapierSegmentIdentity', '_rapierJournalEntryBytes',
    '_rapierUndoEarliestHash', '_rapierHistoryStateId', '_rapierDocumentMetadata', '_rapierSameDocumentMetadata'];
  const installer = vm.runInNewContext(declarations(source, owner.engine ? [...limits, ...names, ...functions] : functions) +
    '\n_rapierInstallRestoredHistory', bindings);
  freeze(fixture.envelope);
  const snapshot = JSON.stringify(fixture.envelope), accepted = installer(fixture.envelope);
  assert.equal(JSON.stringify(fixture.envelope), snapshot, 'installer does not mutate the admitted envelope');
  assert.equal(rapier.document.source.read(), fixture.current, 'install/refusal leaves exact current source unchanged');
  if (!accepted) assert.equal(rapier.undo.ledger[0]?.transaction.id, 'previous', 'refusal preserves the previous live history');
  return {accepted, rapier, persistence, authorityReads};
}

function callerInventory(source, explicit) {
  const tree = acorn.parse(source, {ecmaVersion: 'latest', locations: true});
  const calls = [], signatures = {};
  const walk = (node, parentName = 'top level') => {
    if (!node || typeof node.type !== 'string') return;
    const name = node.type === 'FunctionDeclaration' ? node.id.name : parentName;
    if (node.type === 'FunctionDeclaration' && names.includes(node.id.name)) signatures[node.id.name] = node.params;
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
        ['_rapierRecordSplices', '_rapierValidLedgerRecord'].includes(node.callee.name)) {
      calls.push({name: node.callee.name, caller: name, line: node.loc.start.line, arguments: node.arguments.length});
      if (node.callee.name === '_rapierRecordSplices') assert.ok(node.arguments.length >= 2, 'every runtime caller supplies its ledger');
      else {
        assert.equal(name, '_rapierInstallRestoredHistory', 'the installer is the sole validation caller');
        assert.equal(node.arguments.length, explicit ? 7 : 4, 'caller matches the declared validator seam');
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc') continue;
      if (Array.isArray(value)) value.forEach(child => walk(child, name));
      else if (value && typeof value === 'object') walk(value, name);
    }
  };
  walk(tree);
  if (explicit && signatures._rapierRecordSplices) assert.equal(signatures._rapierRecordSplices[1].type, 'Identifier', 'no live-ledger default remains');
  return calls;
}

export async function checkJournalRecords({engine = false, explicit = true} = {}) {
  const started = performance.now(), owner = await load(engine, explicit), {api, validate} = owner;
  const results = [], counts = {recordVectors: 0, spliceVectors: 0, generatedSchedules: 0, generatedRecords: 0, installerCases: 0};
  const check = (name, fn) => {
    try { fn(); results.push({name, ok: true}); }
    catch (error) { results.push({name, ok: false, detail: error.message}); }
  };
  const calls = callerInventory(owner.source, explicit);
  check('one shared transaction limit owner', () => {
    assert.deepEqual(limits.map(name => api[name]), [vectors.limits.actor, vectors.limits.operation, vectors.limits.request]);
    const normalized = owner.normalize({actor: {kind: 'agent', id: 'a'.repeat(200)}, operation: 'o'.repeat(200), requestId: 'r'.repeat(200)});
    assert.deepEqual([normalized.actor.id.length, normalized.operation.length, normalized.requestId.length], limits.map(name => api[name]));
  });
  check('plain data runs no accessor: a constructor whose name is a getter is refused untouched', () => {
    let ran = 0;
    const proto = Object.create(null); proto.constructor = {get name() { ran++; return 'Object'; }};
    const hostile = () => Object.assign(Object.create(proto), {filename: 'a.md', docKind: 'markdown'});
    assert.throws(() => plainData(hostile()), {code: 'ledger_invalid'});
    assert.equal(RapierJournalRecords._rapierValidMetadata(hostile()), false);
    assert.equal(ran, 0, 'no getter ran');
  });
  for (const row of vectors.recordCases) {
    check('record: ' + row.name, () => {
      const record = Object.hasOwn(row, 'record') ? clone(row.record) : clone(vectors.baseRecord);
      for (const [path, value] of Object.entries(row.set || {})) setPath(record, path, value);
      for (const path of row.delete || []) setPath(record, path, null, true);
      assert.equal(validate(record), row.expected);
    }); counts.recordVectors++;
  }
  for (const row of vectors.spliceCases) {
    check('splice: ' + row.name, () => {
      freeze(row.splices);
      assert.equal(replay(row.text, row.splices, row.inverse), row.expected, 'literal agrees with the independent oracle');
      assert.equal(api._rapierTransformSplices(row.text, row.splices, row.inverse), row.expected);
    }); counts.spliceVectors++;
  }
  check('UTF-8 counter at its actual owner', () => {
    for (const row of vectors.utf8) assert.equal(owner.byteCounter(row.text), row.bytes);
    assert.equal(owner.encoderConstructions(), 1, 'the suite uses the one actual journal encoder');
  });
  check('UTF-8 admission uses bytes, exact ceiling and supplied capability', () => {
    for (const text of ['é', '漢', '🙂', 'e\u0301', '\r\n']) {
      const record = clone(vectors.baseRecord); record.splices[0].inserted = text;
      const bytes = Buffer.byteLength(text), seen = [];
      const utf8Length = value => { seen.push(value); return owner.byteCounter(value); };
      assert.equal(validate(record, null, [], {maximum: bytes, utf8Length}), true);
      assert.deepEqual(seen, ['b', text], 'same byte owner receives the removed and inserted text');
      assert.equal(validate(record, null, [], {maximum: bytes - 1}), false);
    }
    const ceiling = owner.codec.maxDocumentBytes;
    assert.equal(ceiling % 4, 0);
    const text = '🙂'.repeat(ceiling / 4), at = clone(vectors.baseRecord), over = clone(vectors.baseRecord);
    at.splices[0].inserted = text; over.splices[0].inserted = text + 'a';
    assert.equal(validate(at), true, 'actual codec ceiling is inclusive');
    assert.equal(validate(over), false, 'one UTF-8 byte above the actual codec ceiling refuses');
  });
  check('prior, parent, root and explicit gap relations', () => {
    const prior = clone(vectors.baseRecord), next = clone(prior);
    next.beforeHash = prior.afterHash; next.afterHash = '12:3221225473:987654321';
    next.transaction = transaction(2, prior.transaction.id);
    assert.equal(validate(next, prior, [prior]), true);
    for (const [path, value] of [['transaction.parent', 'other'], ['beforeHash', 'wrong'], ['transaction.revision', 1]]) {
      const wrong = clone(next); setPath(wrong, path, value); assert.equal(validate(wrong, prior, [prior]), false);
    }
    const gap = clone(next); gap.transaction.revision = 4; gap.transaction.baseRevision = 3;
    gap.transaction.parent = 'trimmed'; gap.beforeHash = 'trimmed-root';
    assert.equal(validate(gap, prior, [prior]), false);
    assert.equal(validate(gap, prior, [prior], {allowGap: true}), true);
    assert.equal(validate({...gap, transaction: {...gap.transaction, revision: 1, baseRevision: 0}}, prior, [prior], {allowGap: true}), false);
  });
  check('navigation resolves only the supplied preceding material record', () => {
    const material = clone(vectors.baseRecord);
    material.splices = [{pos: 0, removed: 'a', inserted: 'bc'}, {pos: 2, removed: 'd', inserted: ''}];
    freeze(material);
    const undo = {...clone(vectors.baseRecord), beforeHash: material.afterHash,
      afterHash: '9:1099511628211:2166136261',
      transaction: transaction(2, material.transaction.id, {reverts: material.transaction.id})};
    delete undo.splices;
    const redo = {...clone(undo), beforeHash: undo.afterHash, afterHash: '31:16777619:305419896',
      transaction: transaction(3, undo.transaction.id, {reapplies: material.transaction.id})};
    delete redo.splices;
    assert.equal(api._rapierRecordSplices(material, []), material.splices, 'material rows are borrowed');
    assert.deepEqual(plain(api._rapierRecordSplices(undo, [material])), inverseRows(material.splices));
    assert.equal(api._rapierRecordSplices(redo, [material]), material.splices, 'redo borrows its material rows');
    assert.equal(validate(undo, material, [material]), true);
    assert.equal(validate(redo, undo, [material, undo]), true);
    assert.equal(validate(redo, material, [material]), false, 'redo requires an effective preceding Undo');
    assert.equal(validate(undo, null, []), false, 'future/unvalidated target is unavailable');
    assert.equal(api._rapierRecordSplices(undo, []), null);
    if (explicit) assert.equal(api._rapierRecordSplices(undo), null, 'omission never reads live history');
    const open = [clone(material)];
    const inverse = api._rapierRecordSplices(undo, open);
    inverse[0].inserted = 'changed';
    assert.deepEqual(plain(api._rapierRecordSplices(undo, open)), inverseRows(material.splices), 'inverse output has no retained mutable state');
    const deepFreeze = value => { if (value && typeof value === 'object') { for (const key of Object.keys(value)) deepFreeze(value[key]); Object.freeze(value); } return value; };
    const frozen = deepFreeze([structuredClone(material), structuredClone(undo)]);
    const shared = api._rapierRecordSplices(frozen[1], frozen);
    assert.throws(() => { shared[0].inserted = 'changed'; }, TypeError, 'a shared inverse refuses a writer');
    assert.throws(() => { shared.push({pos: 0, removed: '', inserted: 'x'}); }, TypeError, 'a shared inverse array refuses a writer');
    assert.deepEqual(plain(api._rapierRecordSplices(frozen[1], frozen)), inverseRows(material.splices), 'a frozen history inverse has no retained mutable state');
  });

  const fixtureEvents = [{kind: 'edit', edits: [{at: 1, remove: 1, insert: 'x'}]}, {kind: 'undo'},
    {kind: 'redo'}, {kind: 'edit', edits: [{at: 2, remove: 1, insert: '💾'}]}];
  const fixture = history(owner.Store, fixtureEvents);
  check('constructed material/undo/redo caller fixture', () => checkHistory(owner, fixture));
  for (const seed of vectors.seeds) {
    const random = rng(seed);
    for (let index = 0; index < vectors.generatedSchedulesPerSeed; index++) {
      const events = Array.from({length: random.int(1, 18)}, () => random.int(0, 3) === 0
        ? {kind: random.pick(['undo', 'redo'])}
        : {kind: 'edit', edits: Array.from({length: random.int(1, 3)}, () => ({at: random.int(0, 100),
          remove: random.int(0, 3), insert: random.pick(['', 'x', '\r', '\n', '\r\n', '🙂', 'é', '漢字'])}))});
      const generated = history(owner.Store, events);
      try { checkHistory(owner, generated); }
      catch (error) {
        const shrunk = await minimizeSequence(events, candidate => {
          try { checkHistory(owner, history(owner.Store, candidate)); return false; } catch { return true; }
        });
        results.push({name: `generated seed ${seed} case ${index}`, ok: false, detail: error.message, shrunk});
      }
      counts.generatedSchedules++; counts.generatedRecords += generated.envelope.ledger.length;
    }
  }

  const installerCases = [
    ['complete material/navigation history', value => value, true],
    ['wrong schema', value => { value.envelope.schemaVersion = 3; return value; }, false],
    ['wrong envelope authority', value => { value.envelope.documentAuthority = 'other'; return value; }, false],
    ['wrong row authority', value => { value.envelope.ledger[1].transaction.documentAuthority = 'other'; return value; }, false],
    ['wrong current revision', value => { value.revision = 99; return value; }, false],
    ['wrong current root', value => { value.root = 'wrong'; return value; }, false],
    ['wrong envelope root', value => { value.envelope.sourceRootId = 'wrong'; return value; }, false],
    ['wrong earliest root', value => { value.envelope.earliestHash = 'wrong'; return value; }, false],
    ['wrong earliest revision', value => { value.envelope.earliestRevision = 1; return value; }, false],
    ['wrong row root', value => { value.envelope.ledger[1].afterHash = 'wrong'; return value; }, false],
    ['future navigation target', value => { value.envelope.ledger[1].transaction.reverts = 'journal:4'; return value; }, false],
    ['missing navigation target', value => { value.envelope.ledger[1].transaction.reverts = 'absent'; return value; }, false],
    ['duplicate transaction id', value => { value.envelope.ledger[1].transaction.id = 'journal:1'; return value; }, false],
    ['wrong branch order', value => { value.envelope.branch.reverse(); return value; }, false],
    ['navigation id in branch', value => { value.envelope.branch[0] = 'journal:2'; return value; }, false],
    ['repeated branch id', value => { value.envelope.branch[1] = value.envelope.branch[0]; return value; }, false],
    ['wrong active cursor', value => { value.envelope.cursor = 0; return value; }, false],
    ['unproved segment identity', value => { value.envelope.segmentIdentity = [[0, 'p', 0, 1, 'hash']]; return value; }, false],
    ['trimmed zero-net navigation pair', value => { value.envelope.ledger.splice(1, 2); value.envelope.trimReason = 'ledger_count'; value.envelope.historyComplete = false; return value; }, true],
    ['gap without recorded trimming', value => { value.envelope.ledger.splice(1, 2); return value; }, false],
  ];
  for (const [name, change, expected] of installerCases) {
    check('installer: ' + name, () => {
      const value = change(clone(fixture)), result = install(owner, value);
      assert.equal(result.accepted, expected);
      if (expected) {
        assert.equal(result.rapier.undo.ledger.length, value.envelope.ledger.length);
        assert.deepEqual(plain(result.rapier.undo.branch.map(record => record.transaction.id)), value.envelope.branch);
        assert.equal(result.rapier.undo.cursor, value.envelope.cursor);
        assert.equal(result.persistence.durable.complete, !value.envelope.trimReason);
        if (explicit) assert.equal(result.authorityReads, 1, 'installer captures live authority once');
      }
    }); counts.installerCases++;
  }
  check('installer: empty complete window', () => assert.equal(install(owner, history(owner.Store, [])).accepted, true));
  counts.installerCases++;
  assert.equal(owner.encoderConstructions(), 1);
  check('filename: platform admission is the ledger metadata rule', () => {
    const scope = {};
    vm.runInNewContext(declarations(readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8'),
      ['RAPIER_DOCUMENT_NAME_MAX_CHARS', '_rapierDocumentNameIsAdmissible']) + ';this.admit = _rapierDocumentNameIsAdmissible;', scope);
    const names = ['a.md', ' a.md', '.', '..', '...', '.md', 'a\ud800.md', 'a\udc00', '\ud83d\ude00.md', 'a/b', 'a\\b', 'a<b', 'a"b',
      'a\u202eb', 'a\u2066b', '\ufeffa', 'a\u200bb', 'a\x7fb', 'a\x1fb', ' ', 'x'.repeat(512), 'x'.repeat(513), 'é.md', 'a:b?.md'];
    for (const name of names) assert.equal(scope.admit(name), RapierJournalRecords._rapierValidMetadata({filename: name, docKind: 'markdown'}), JSON.stringify(name));
  }); counts.filenameCases = 24;
  check('journal operations: the piece walk answers as the whole-text walk', () => {
    const {journalOperations, _rapierTransformSplices: transform} = RapierJournalRecords;
    const walk = (before, after, journal) => {
      let text = after; const groups = [];
      for (let index = journal.length - 1; index >= 0; index--) {
        const rows = journal[index].splices ?? journal.find(row => row.transaction.id === journal[index].transaction.reverts)?.splices
          .slice().reverse().map(row => ({pos: row.pos, removed: row.inserted, inserted: row.removed}));
        const prior = transform(text, rows, true);
        if (prior === null) return;
        groups.push(rows);
        if (prior === before) return groups.reverse().flat().map(({pos, removed, inserted}) => ({pos, removed, inserted}));
        text = prior;
      }
    };
    const reference = (before, after, journal) => before === after ? [] : walk(before, after, journal) ??
      walk(after, before, journal)?.reverse().map(({pos, removed, inserted}) => ({pos, removed: inserted, inserted: removed}));
    const random = rng(97), letters = ['a', 'b', '\n', ' ', '\u{1F600}', '\u00e9', 'x'];
    const text = n => Array.from({length: n}, () => letters[random.int(0, letters.length - 1)]).join('');
    let walked = 0;
    for (let c = 0; c < 4000; c++) {
      const before = text(random.int(0, 30)), journal = [], records = random.int(1, 5);
      let after = before;
      for (let r = 0; r < records; r++) {
        const rows = [];
        for (let k = random.int(1, 3); k > 0; k--) {
          let pos = random.int(0, after.length);
          let removed = after.slice(pos, pos + random.int(0, Math.min(4, after.length - pos))), inserted = text(random.int(0, 3));
          const fault = random.int(0, 24);
          if (fault === 0) removed += 'q'; if (fault === 1) pos = -1; if (fault === 2) inserted = '\uD800';
          rows.push({pos, removed, inserted});
          if (fault > 2 || fault === 0) after = after.slice(0, pos) + inserted + after.slice(pos + removed.length);
        }
        journal.push({splices: rows, transaction: {id: 't' + r, revision: r + 1}});
      }
      if (random.int(0, 5) === 0) journal.push({transaction: {id: 'u', revision: 99, reverts: 't' + random.int(0, records - 1)}});
      const target = random.int(0, 7) === 0 ? text(random.int(0, 10)) : after;
      for (const [x, y] of [[before, target], [target, before]]) {
        const expected = reference(x, y, journal);
        assert.deepEqual(journalOperations(x, y, journal), expected, JSON.stringify({x, y, journal}));
        if (expected?.length) walked++;
      }
    }
    assert(walked > 1000, 'walks found: ' + walked);
  });
  const failures = results.filter(row => !row.ok);
  return {law: 'journal-records', owner: engine ? 'engine' : 'satellite', explicitInputs: explicit,
    node: process.version, ok: !failures.length, checks: results.length, passed: results.length - failures.length,
    ...counts, seeds: vectors.seeds, runtimeCallers: calls, failures, wallMs: Math.round(performance.now() - started),
    scope: 'Exact text replay, record admission and actual text-document installer. No browser, native durability or Markdown projection claim.'};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const supplied = process.argv.find(value => value.startsWith('--engine='));
  const engine = supplied ? supplied.slice(9) : process.argv.includes('--engine');
  const result = await checkJournalRecords({engine, explicit: !engine || process.argv.includes('--explicit')});
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
}
