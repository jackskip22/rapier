// SPDX-License-Identifier: MIT
import {_rapierPrepareHistoryRecords, _rapierValidMetadata, _rapierTransformMetadata, _rapierValidDrawingPayload, _rapierInvertDrawingPayload, _rapierRecordDrawing} from './journal-records.mjs';
import {pictureHistorySplices} from './history.mjs';
import {HistorySource} from './source.mjs';
import {authoredHistory} from './transport-core.mjs';
import {textRoot, rootAfter, sha256, sha256PartsAsync, createSHA256} from './hash.mjs';
import {canonicalJSON, canonicalParts, canonicalRowsParts, ownRow, ownLedger, isOwnedLedger, plainData, documentText, utf8Length, exactKeys, nonnegative, fault} from './data.mjs';
import {diff} from '../../packages/rapier-diff/diff.mjs';
import {minimalHistorySplice} from './inverse-source.mjs';
import {evaluateWill} from '../../agent/will.mjs';
export {textRoot, rootAfter};
const rootShape = value => typeof value === 'string' && /^\d+:[a-z0-9]+:[a-z0-9]+$/.test(value);
function* checkedRecords(ledger, prepared, from = null) {
  if (!prepared.ok || ledger.records.length !== prepared.records.length) throw fault('record chain differs');
  let root = from ? from.root : ledger.start.root, revision = from ? from.revision : ledger.start.revision;
  for (let index = from ? from.index : 0; index < prepared.records.length; index++) {
    const record = ledger.records[index];
    if (!Array.isArray(record.splices) || !prepared.validRecord(index,
        ledger.documentAuthority, 64 * 1024 * 1024, utf8Length, !ledger.complete) ||
        record.transaction.baseRevision < revision || (record.transaction.baseRevision !== revision && ledger.complete) ||
        (record.transaction.baseRevision === revision && record.beforeHash !== root)) throw fault('record chain differs');
    if (record.transaction.baseRevision !== revision) root = record.beforeHash;
    for (const row of record.splices) root = rootAfter(root, row);
    if (root !== record.afterHash) throw fault('record root differs');
    revision = record.transaction.revision;
    yield record;
  }
  if (ledger.head.revision !== revision || ledger.head.root !== root) throw fault('history does not describe this document');
}
function* envelopeParts(envelope) {
  const keys = Object.keys(envelope).sort();
  yield '{';
  for (let i = 0; i < keys.length; i++) {
    if (i) yield ',';
    yield JSON.stringify(keys[i]); yield ':';
    yield* keys[i] === 'records' ? canonicalRowsParts(envelope.records, 1) : canonicalParts(envelope[keys[i]], 1, new Set());
  }
  yield '}';
}
const proofs = new WeakMap();
function ownedRows(ledger) {
  if (ledger && Array.isArray(ledger.records)) for (const row of ledger.records) if (row && typeof row === 'object') ownRow(row);
  return ledger;
}
function copiedLedger(input, proof) {
  if (!proof || !input || typeof input !== 'object') return ownedRows(plainData(input));
  const fields = Object.getOwnPropertyDescriptors(input), start = fields.start;
  if (!start || !Object.hasOwn(start, 'value') || !start.value || typeof start.value !== 'object') return ownedRows(plainData(input));
  const parts = Object.getOwnPropertyDescriptors(start.value), text = parts.text;
  if (!text || !Object.hasOwn(text, 'value') || text.value !== proof.startText) return ownedRows(plainData(input));
  const shell = Object.create(Object.getPrototypeOf(input), {...fields, start: {...start,
    value: Object.create(Object.getPrototypeOf(start.value), {...parts, text: {...text, value: ''}})}});
  const ledger = ownedRows(plainData(shell));
  ledger.start.text = proof.startText;
  return ledger;
}
function ledgerAdmission(input) {
  const held = input && typeof input === 'object' ? proofs.get(input) : undefined;
  if (held && isOwnedLedger(input)) return {ledger: input, shell: held.shell, proof: held};
  const ledger = copiedLedger(input, held);
  if (!exactKeys(ledger, ['format','documentAuthority','start','records','head','complete','sha256']) || ledger.format !== 'rapier-ledger/2' ||
      typeof ledger.documentAuthority !== 'string' || !ledger.documentAuthority || ledger.documentAuthority.length > 256 ||
      typeof ledger.complete !== 'boolean' || !Array.isArray(ledger.records) ||
      !exactKeys(ledger.start, ['text','revision','root','sha256','metadata']) || !exactKeys(ledger.head, ['revision','root','sha256','metadata'])) throw fault('unsupported or invalid envelope');
  const shell = Array.from(envelopeParts({...ledger, start: {...ledger.start, text: ''}})).join('');
  const proof = held?.shell === shell && held.startText === ledger.start.text ? held : null;
  return {ledger, shell, proof};
}
function ledgerResult(ledger, proof, expectedText, expectedMetadata) {
  proofs.set(ledger, proof); ownLedger(ledger);
  const {text, metadata, root, revision, prepared, source} = proof;
  if (expectedMetadata !== undefined && (!_rapierValidMetadata(expectedMetadata) || canonicalJSON(metadata) !== canonicalJSON(expectedMetadata)))
    throw fault('metadata does not describe this document');
  if (expectedText !== undefined && text !== expectedText) throw fault('history does not describe this document');
  return {value: {ledger, text, metadata: {...metadata}, root, revision, complete: ledger.complete}, prepared, source, proof};
}
function readLedgerState(input, expectedText, expectedMetadata) {
  const {ledger, shell, proof: held} = ledgerAdmission(input);
  const proof = held || {shell, startText: ledger.start.text, ...finish(proveLedger(ledger))};
  if (typeof input === 'object') proofs.set(input, proof);
  return ledgerResult(ledger, proof, expectedText, expectedMetadata);
}
function* proveLedger(ledger, native = false) {
  const {sha256: claimed, ...payload} = ledger;
  if (claimed !== (yield* checksum(envelopeParts(payload), native))) throw fault('envelope checksum differs');
  let text = ledger.start.text, root = ledger.start.root, revision = ledger.start.revision;
  const startFacts = yield* sourceFacts(text, native);
  if (!_rapierValidMetadata(ledger.start.metadata) || !_rapierValidMetadata(ledger.head.metadata)) throw fault('invalid document metadata');
  if (!nonnegative(revision) || !rootShape(root) || (revision === 0 && root !== startFacts.contentRoot) || ledger.start.sha256 !== startFacts.sha256 ||
      (ledger.complete && revision !== 0)) throw fault('invalid start');
  const prepared = _rapierPrepareHistoryRecords(ledger.records);
  if (!prepared.ok) throw fault('record chain differs');
  let source = new HistorySource(text), bytes = startFacts.utf8Bytes;
  for (const record of checkedRecords(ledger, prepared)) {
    const next = source.apply(record.splices);
    if (next === null) throw fault('splice does not replay');
    source = next;
    for (const row of record.splices) bytes += utf8Length(row.inserted) - utf8Length(row.removed);
    if (bytes > 64 * 1024 * 1024) throw fault('document exceeds the editor text limit');
    root = record.afterHash; revision = record.transaction.revision; yield;
  }
  text = source.slice();
  if (ledger.records.some(row => Object.hasOwn(row, 'authored'))) {
    try { authoredHistory(ledger.start.text, ledger.records); } catch (_) { throw fault('authored origin differs'); }
  }
  const metadata = prepared.replayMetadata(ledger.start.metadata);
  if (!metadata || canonicalJSON(metadata) !== canonicalJSON(ledger.head.metadata)) throw fault('metadata does not describe this document');
  const headFacts = ledger.records.every(row => !row.splices.length) ? startFacts : yield* sourceFacts(text, native);
  if (ledger.head.revision !== revision || ledger.head.root !== root || ledger.head.sha256 !== headFacts.sha256) throw fault('history does not describe this document');
  return {text, metadata, root, revision, prepared, source};
}
export function ledgerWithStart(input, text) {
  let source = new HistorySource(documentText(text));
  for (let i = input.records.length - 1; i >= 0; i--) {
    source = source.apply(input.records[i].splices, true);
    if (source === null) throw fault('history does not reverse from this document');
  }
  return {...input, start: {...input.start, text: source.slice()}};
}
export function readLedger(input, expectedText, expectedMetadata) {
  return readLedgerState(input, expectedText, expectedMetadata).value;
}
export async function readLedgerAsync(input, expectedText, expectedMetadata, options = {}) {
  options.signal?.throwIfAborted();
  const {ledger, shell, proof: held} = ledgerAdmission(input);
  const metadata = expectedMetadata === undefined ? undefined : plainData(expectedMetadata);
  const proof = held || {shell, startText: ledger.start.text,
    ...await finishAsync(proveLedger(ledger, !!globalThis.crypto?.subtle), options)};
  options.signal?.throwIfAborted();
  if (typeof input === 'object') proofs.set(input, proof);
  return ledgerResult(ledger, proof, expectedText, metadata).value;
}
function* checksum(parts, native = false) {
  if (native) return yield {parts};
  const hash = createSHA256();
  for (const part of parts) { hash.update(part); yield; }
  return hash.digest();
}
function* sourceFacts(text, native = false) {
  if (typeof text !== 'string') throw fault('document is not whole-character text');
  const hash = native ? null : createSHA256();
  let fnv = 0x811c9dc5, a = 1, b = 0, bytes = 0;
  for (let at = 0; at < text.length;) {
    const start = at, end = Math.min(text.length, at + 65536);
    for (; at < end;) {
      const stop = Math.min(end, at + 4096);
      for (; at < stop; at++) {
        const code = text.charCodeAt(at);
        fnv = Math.imul(fnv ^ code, 16777619); a += code; b += a;
        if (code < 0x80) bytes++;
        else if (code < 0x800) bytes += 2;
        else if ((code & 0xfc00) === 0xd800) {
          if ((text.charCodeAt(at + 1) & 0xfc00) !== 0xdc00) throw fault('document is not whole-character text');
          bytes += 3;
        } else if ((code & 0xfc00) === 0xdc00) {
          if (!at || (text.charCodeAt(at - 1) & 0xfc00) !== 0xd800) throw fault('document is not whole-character text');
          bytes++;
        } else bytes += 3;
      }
      a %= 65521; b %= 65521;
    }
    if (bytes > 64 * 1024 * 1024) throw fault('document exceeds the editor text limit');
    hash?.update(text.slice(start, end)); yield;
  }
  const digest = hash ? hash.digest() : yield {parts: [text], byteLength: bytes};
  return {utf8Bytes: bytes, sha256: digest, contentRoot: text.length + ':' +
    (fnv >>> 0).toString(36) + ':' + (((b << 16) | a) >>> 0).toString(36)};
}
const expandedRows = new WeakMap();
const sameSplices = (a, b) => a === b || a.length === b.length &&
  a.every((row, i) => row.pos === b[i].pos && row.removed === b[i].removed && row.inserted === b[i].inserted);
const sameEffect = (a, b) => a === b || !!a && !!b && canonicalJSON(a) === canonicalJSON(b);
const RECENT_TEXT_LIMIT = 1 << 19;
let recentLedgers = [];
function* produceLedger({text, metadata, records, documentAuthority, revision, root, complete = false, earlier = records} = {}, native = false) {
  if (!_rapierValidMetadata(metadata)) throw fault('document metadata required');
  metadata = {...metadata};
  if (!Array.isArray(records) || !Array.isArray(earlier)) throw fault('records required');
  const prepared = _rapierPrepareHistoryRecords(records, earlier);
  if (!prepared.ok) throw fault('navigation target was not retained');
  const headFacts = yield* sourceFacts(text, native);
  let bytes = headFacts.utf8Bytes;
  const expanded = [];
  for (const {record, splices: rows, metadata: effect, drawing} of prepared.rows) {
    if (!rows || effect === undefined || drawing === undefined) throw fault('navigation target was not retained');
    const held = expandedRows.get(record);
    if (held && sameSplices(held.rows, rows) && sameEffect(held.effect, effect) && sameEffect(held.drawing, drawing)) { expanded.push(held.row); yield; continue; }
    expanded.push(ownRow({transaction: plainData(record.transaction), splices: rows.map(row => ({pos: row.pos, removed: row.removed, inserted: row.inserted})),
      beforeHash: record.beforeHash, afterHash: record.afterHash, ...(Object.hasOwn(record, 'authored') ? {authored: plainData(record.authored)} : {}), ...(effect ? {metadata: plainData(effect)} : {}), ...(drawing ? {drawing: plainData(drawing)} : {}),
      ...(record.changeSet && Object.hasOwn(record.changeSet, 'label') ? {changeSet: {label: typeof record.changeSet.label === 'string' ? record.changeSet.label : plainData(record.changeSet.label)}} : {}),
      ...(record.derivedCommentIndex == null ? {} : {derivedCommentIndex: typeof record.derivedCommentIndex === 'string' ? record.derivedCommentIndex : plainData(record.derivedCommentIndex)})}));
    expandedRows.set(record, {row: expanded.at(-1), rows, effect, drawing});
    yield;
  }
  const headBytes = bytes;
  let base = recentLedgers.find(row => row.rows.length <= expanded.length && row.rows.every((value, at) => value === expanded[at]));
  let startSource = new HistorySource(text), startMetadata = {...metadata};
  for (let i = expanded.length - 1; i >= (base ? base.rows.length : 0); i--) {
    startSource = startSource.apply(expanded[i].splices, true);
    if (expanded[i].metadata) startMetadata = _rapierTransformMetadata(startMetadata, expanded[i].metadata, true);
    if (startSource === null || !startMetadata) throw fault('history does not reverse from this document');
    for (const row of expanded[i].splices) bytes += utf8Length(row.removed) - utf8Length(row.inserted);
    if (bytes > 64 * 1024 * 1024) throw fault('document exceeds the editor text limit');
    yield;
  }
  if (base && (bytes !== base.headBytes || startSource.length !== base.headText.length || !startSource.matches(0, base.headText) ||
      canonicalJSON(startMetadata) !== base.headMetadata)) {
    base = null; bytes = headBytes; startSource = new HistorySource(text); startMetadata = {...metadata};
    for (let i = expanded.length - 1; i >= 0; i--) {
      startSource = startSource.apply(expanded[i].splices, true);
      if (expanded[i].metadata) startMetadata = _rapierTransformMetadata(startMetadata, expanded[i].metadata, true);
      if (startSource === null || !startMetadata) throw fault('history does not reverse from this document');
      for (const row of expanded[i].splices) bytes += utf8Length(row.removed) - utf8Length(row.inserted);
      if (bytes > 64 * 1024 * 1024) throw fault('document exceeds the editor text limit');
      yield;
    }
  }
  if (base) { startMetadata = {...base.startMetadata}; bytes = base.startBytes; }
  const startText = base ? base.startText : startSource.slice();
  const unchangedText = expanded.every(row => !row.splices.length);
  const contentRoot = headFacts.contentRoot;
  revision ??= expanded.at(-1)?.transaction.revision ?? 0;
  root ??= expanded.at(-1)?.afterHash ?? contentRoot;
  documentAuthority ??= expanded[0]?.transaction.documentAuthority;
  const startRevision = expanded[0]?.transaction.baseRevision ?? revision, startRoot = expanded[0]?.beforeHash ?? root;
  if (typeof documentAuthority !== 'string' || !documentAuthority || documentAuthority.length > 256) throw fault('unsupported or invalid envelope');
  if (!nonnegative(startRevision) || !rootShape(startRoot)) throw fault('invalid start');
  const startFacts = unchangedText ? headFacts : base ? base.startFacts : yield* sourceFacts(startText, native);
  if (startRevision === 0 && startRoot !== startFacts.contentRoot) throw fault('invalid start');
  const headSHA = headFacts.sha256, startSHA = startFacts.sha256;
  const payload = {format: 'rapier-ledger/2', documentAuthority,
    start: {text: startText, revision: startRevision, root: startRoot, sha256: startSHA, metadata: startMetadata},
    records: expanded, head: {revision, root, sha256: headSHA, metadata: {...metadata}}, complete: complete === true && startRevision === 0 && expanded.every((row, i) => !i || row.transaction.baseRevision === expanded[i - 1].transaction.revision)};
  const from = base && base.documentAuthority === documentAuthority && base.complete === payload.complete &&
    base.startRoot === startRoot && base.startRevision === startRevision ? {index: base.rows.length, root: base.chainRoot, revision: base.chainRevision} : null;
  for (const _record of checkedRecords(payload, prepared, from)) yield;
  while (expanded.some(row => Object.hasOwn(row, 'authored'))) {
    try { authoredHistory(startText, expanded); break; } catch (error) {
      const at = expanded.findIndex(row => row.transaction.id === error.act), own = row => Object.hasOwn(row, 'authored');
      const from = at < 0 ? expanded.length - 1 : at, before = expanded.slice(0, from + 1).findLastIndex(own), index = before < 0 ? expanded.findIndex(own) : before;
      const {authored: _, ...row} = expanded[index], record = prepared.rows[index].record;
      expanded[index] = ownRow(row); expandedRows.set(record, {...expandedRows.get(record), row: expanded[index]});
    }
    yield;
  }
  const replayedMetadata = prepared.replayMetadata(startMetadata);
  if (!replayedMetadata || canonicalJSON(replayedMetadata) !== canonicalJSON(metadata)) throw fault('metadata does not describe this document');
  const ledger = {...payload, sha256: yield* checksum(envelopeParts(payload), native)};
  const others = recentLedgers.filter(row => row.rows[0] !== expanded[0] && row.documentAuthority === documentAuthority);
  recentLedgers = text.length + startText.length > RECENT_TEXT_LIMIT ? [] : [{rows: expanded, headText: text, headMetadata: canonicalJSON(metadata),
    headBytes, startText, startMetadata: {...startMetadata}, startFacts, startBytes: bytes, documentAuthority, complete: payload.complete,
    startRoot, startRevision, chainRoot: payload.head.root, chainRevision: payload.head.revision}, ...others].slice(0, 4);
  ownLedger(ledger);
  const own = _rapierPrepareHistoryRecords(ledger.records);
  for (const [at, row] of (own.rows || []).entries()) expandedRows.set(row.record, {row: expanded[at], rows: row.splices, effect: row.metadata, drawing: row.drawing});
  proofs.set(ledger, {shell: Array.from(envelopeParts({...ledger, start: {...ledger.start, text: ''}})).join(''), startText,
    text, metadata: {...metadata}, root, revision, prepared: own,
    source: new HistorySource(text)});
  return {ledger, contentRoot, utf8Bytes: headBytes};
}
function finish(producer) {
  let step;
  do { step = producer.next(); } while (!step.done);
  return step.value;
}
export function exportLedger(input) { return finish(produceLedger(input)).ledger; }
async function finishAsync(producer, {yield: yieldWork, signal} = {}) {
  let step, digest;
  do {
    signal?.throwIfAborted();
    step = producer.next(digest); digest = undefined;
    if (!step.done && step.value) digest = await sha256PartsAsync(step.value.parts,
      {yield: yieldWork, signal, byteLength: step.value.byteLength});
    else if (!step.done && yieldWork) {
      const pending = yieldWork();
      if (pending) await pending;
    }
  } while (!step.done);
  signal?.throwIfAborted();
  return step.value;
}
export function prepareLedgerAsync(input, options = {}) {
  return finishAsync(produceLedger(input, !!globalThis.crypto?.subtle), options);
}
function historyNavigation(ledger, text, metadata, prepared, source) {
  const {byId, effects: {pictures}} = prepared;
  let branch = [], cursor = 0;
  for (const {transaction: tx} of ledger.records) {
    if (pictures.has(tx.id)) continue;
    const target = tx.reverts || tx.reapplies;
    if (target) {
      if (!byId.has(target)) continue;
      if (tx.reverts && branch[cursor - 1] === target) cursor--;
      else if (tx.reapplies && branch[cursor] === target) cursor++;
      else throw fault('invalid navigation order');
    } else { branch.length = cursor; branch.push(tx.id); cursor = branch.length; }
  }
  const step = (source, id, redo) => {
    const target = byId.get(id), folded = pictures.size
      ? pictureHistorySplices({get source() { return source.slice(); }, records: prepared.records}, target, redo) : null;
    return source.apply(folded || target.splices, !folded && !redo);
  };
  let traversed = source, traversedMetadata = {...metadata};
  for (let i = cursor - 1; i >= 0; i--) {
    traversed = step(traversed, branch[i], false);
    if (byId.get(branch[i]).metadata) traversedMetadata = _rapierTransformMetadata(traversedMetadata, byId.get(branch[i]).metadata, true);
    if (traversed === null || !traversedMetadata) throw fault('undo branch does not reverse');
  }
  if (ledger.complete) {
    if (ledger.records.length && !branch.length) throw fault('complete history lost its branch');
    if (traversed.length !== ledger.start.text.length || !traversed.matches(0, ledger.start.text) ||
        canonicalJSON(traversedMetadata) !== canonicalJSON(ledger.start.metadata)) throw fault('complete branch differs');
  }
  traversed = source; traversedMetadata = {...metadata};
  for (let i = cursor; i < branch.length; i++) {
    traversed = step(traversed, branch[i], true);
    if (byId.get(branch[i]).metadata) traversedMetadata = _rapierTransformMetadata(traversedMetadata, byId.get(branch[i]).metadata);
    if (traversed === null || !traversedMetadata) throw fault('redo branch does not replay');
  }
  if (ledger.complete && pictures.size) {
    let active = new HistorySource(ledger.start.text), activeMetadata = {...ledger.start.metadata};
    for (let i = 0; i < branch.length; i++) {
      active = step(active, branch[i], true);
      activeMetadata = _rapierTransformMetadata(activeMetadata, byId.get(branch[i]).metadata);
      if (active === null || !activeMetadata || (i + 1 === cursor && (active.length !== text.length || !active.matches(0, text) || canonicalJSON(activeMetadata) !== canonicalJSON(metadata)))) throw fault('complete branch differs');
    }
  }
  return {branch, cursor};
}
export function historyEnvelope(input, segmentIdentity = [], expectedText, expectedMetadata) {
  const {value: {ledger, text, metadata}, prepared, source, proof} = readLedgerState(input, expectedText, expectedMetadata);
  const {branch, cursor} = proof.navigation ??= historyNavigation(ledger, text, metadata, prepared, source);
  return {schemaVersion: 5, documentAuthority: ledger.documentAuthority, documentRevision: ledger.head.revision,
    ledger: ledger.records, branch: branch.slice(), cursor, earliestRevision: ledger.start.revision, earliestHash: ledger.start.root,
    sourceRootId: ledger.head.root, earliestMetadata: {...ledger.start.metadata}, documentMetadata: {...metadata}, segmentIdentity, historyComplete: ledger.complete,
    trimReason: ledger.complete ? '' : 'carried_start', trimmedBytes: 0};
}
export function agentActorId(door, agent) {
  if (typeof door !== 'string' || !door || door.length > 160 || /[\u0000-\u001f\u007f]/.test(door)) throw fault('invalid door');
  if (agent == null) return door;
  agent = plainData(agent);
  if (!exactKeys(agent, ['name']) || typeof agent.name !== 'string' || !agent.name.trim() || agent.name.length > 96 ||
      /[\u0000-\u001f\u007f]/.test(agent.name) || door.length + agent.name.length + 1 > 160) throw fault('invalid host-given name');
  return door + '/' + agent.name;
}

export function replaceLedgerText(input, text, {actor = {kind: 'system', id: 'rapier'}, operation = 'document.replace', at} = {}) {
  const current = readLedger(input); documentText(text);
  if (current.text === text) return current.ledger;
  const splices = diff(current.text, text, {_unit: 'word'}).edits.map(edit =>
    minimalHistorySplice(current.text.slice(...edit.before), text.slice(...edit.after), edit.before[0])).reverse();
  const revision = current.revision + 1, root = splices.reduce(rootAfter, current.root);
  if (actor.kind === 'agent' && current.metadata.docKind === 'markdown' && evaluateWill(current.text, splices).outcome !== 'applied')
    throw fault('will_violation');
  const identity = sha256(canonicalJSON({before: current.ledger.sha256, text, actor, operation, at: at ?? null}));
  const record = {beforeHash: current.root, afterHash: root, splices, transaction: {
    id: current.ledger.documentAuthority.slice(0, 48) + ':export:' + identity,
    documentAuthority: current.ledger.documentAuthority, baseRevision: current.revision, revision,
    actor, transport: 'platform', operation, requestId: null, sourceTransactionId: null,
    affectedBlockIds: [], parent: current.ledger.records.at(-1)?.transaction.id ?? null,
    reverts: null, reapplies: null, createdAt: at ?? null,
  }};
  return exportLedger({text, metadata: current.metadata, records: [...current.ledger.records, record], documentAuthority: current.ledger.documentAuthority,
    revision, root, complete: current.complete});
}

export function validDrawingPayload(payload) {
  return _rapierValidDrawingPayload(payload);
}

export function invertDrawingPayload(payload) {
  const inverted = _rapierInvertDrawingPayload(payload);
  if (!inverted) throw fault('invalid drawing payload');
  return inverted;
}

const DRAWING_META_KEYS = ['tool', 'smooth', 'nib', 'angle', 'light', 'paper', 'effect', 'frame', 'crop', 'background', 'backgrounds'];
const drawingLedgerMeta = new WeakMap();
const drawingStateRuntime = new WeakMap();

function cleanLedgerScalar(value, resources, key = '') {
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
  if (typeof value === 'string') {
    if ((key === 'raster' || key === 'beforeRaster' || key === 'afterRaster' || key === 'baseRaster') && value.startsWith('data:image/')) {
      return internRasterUrl(resources, value);
    }
    return value;
  }
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return undefined;
  if (Array.isArray(value)) {
    const arr = [];
    for (let i = 0; i < value.length; i++) {
      const item = cleanLedgerScalar(value[i], resources, '');
      arr.push(item === undefined ? null : item);
    }
    return arr;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value)) {
      if (k === 'paintHistory') continue;
      const v = cleanLedgerScalar(value[k], resources, k);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return undefined;
}

function uninternLedgerValue(value, resources, key = '') {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && (key === 'raster' || key === 'beforeRaster' || key === 'afterRaster' || key === 'baseRaster') && value.startsWith('raster:')) {
      return resources.refToRaster.get(value) || value;
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(item => uninternLedgerValue(item, resources, ''));
  const out = {};
  for (const k of Object.keys(value)) out[k] = uninternLedgerValue(value[k], resources, k);
  return out;
}

function makeResources(seed = null) {
  const rasterToRef = new Map();
  const refToRaster = new Map();
  const fontsById = new Map();
  let nextRef = 1;
  if (seed) {
    if (seed.refToRaster instanceof Map) {
      for (const [ref, url] of seed.refToRaster) {
        refToRaster.set(ref, url);
        rasterToRef.set(url, ref);
        const n = Number(ref.slice(7));
        if (Number.isSafeInteger(n) && n >= nextRef) nextRef = n + 1;
      }
    } else if (seed.rasters && typeof seed.rasters === 'object') {
      for (const [ref, url] of Object.entries(seed.rasters)) {
        if (typeof url === 'string') {
          refToRaster.set(ref, url);
          rasterToRef.set(url, ref);
          const n = Number(ref.slice(7));
          if (Number.isSafeInteger(n) && n >= nextRef) nextRef = n + 1;
        }
      }
    }
    if (seed.fontsById instanceof Map) {
      for (const [id, font] of seed.fontsById) fontsById.set(id, font);
    } else if (Array.isArray(seed.fonts)) {
      for (const font of seed.fonts) if (font?.id) fontsById.set(font.id, font);
    }
  }
  return {
    rasterToRef,
    refToRaster,
    fontsById,
    get nextRef() { return nextRef; },
    bump() { return 'raster:' + (nextRef++); },
  };
}

function internRasterUrl(resources, url) {
  if (!resources || typeof url !== 'string' || !url.startsWith('data:image/')) return url;
  const existing = resources.rasterToRef.get(url);
  if (existing) return existing;
  const ref = resources.bump();
  resources.rasterToRef.set(url, ref);
  resources.refToRaster.set(ref, url);
  return ref;
}

function fontSummary(fonts, resources) {
  if (!Array.isArray(fonts) || !fonts.length) return undefined;
  const out = [];
  for (const font of fonts) {
    if (!font || typeof font.id !== 'string') continue;
    if (resources && (font.data || font.bytes)) resources.fontsById.set(font.id, font);
    out.push({id: font.id, ...(typeof font.name === 'string' ? {name: font.name} : {})});
  }
  return out.length ? out : undefined;
}

function canonicalDrawingObject(recipe, resources) {
  const src = recipe && typeof recipe === 'object' ? recipe : {};
  const out = {
    version: Number.isSafeInteger(src.version) ? src.version : 1,
    canvas: {
      w: Number(src.canvas?.w || 1) || 1,
      h: Number(src.canvas?.h || 1) || 1,
    },
    strokes: cleanLedgerScalar(Array.isArray(src.strokes) ? src.strokes : [], resources) || [],
    shapes: cleanLedgerScalar(Array.isArray(src.shapes) ? src.shapes : [], resources) || [],
  };
  for (const key of DRAWING_META_KEYS) {
    if (src[key] !== undefined && src[key] !== null) {
      const cleaned = cleanLedgerScalar(src[key], resources, key);
      if (cleaned !== undefined) out[key] = cleaned;
    }
  }
  const fonts = fontSummary(src.fonts, resources);
  if (fonts) out.fonts = fonts;
  return out;
}

const shapeTexts = new WeakMap(), RASTER_KEYS = new Set(['raster', 'beforeRaster', 'afterRaster', 'baseRaster']);
const lastingData = (value, depth = 0) => value === null || typeof value !== 'object' || depth < 60 && Object.isFrozen(value) && !ArrayBuffer.isView(value) &&
  !(value instanceof ArrayBuffer) && Reflect.ownKeys(value).every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value') && !RASTER_KEYS.has(key) && lastingData(value[key], depth + 1));
function shapeText(shape, resources) {
  const held = shape && typeof shape === 'object' ? shapeTexts.get(shape) : undefined;
  if (held !== undefined) return held;
  const cleaned = cleanLedgerScalar(shape, resources), text = canonicalJSON(cleaned === undefined ? null : cleaned, 2);
  if (shape && typeof shape === 'object' && lastingData(shape)) shapeTexts.set(shape, text);
  return text;
}
function canonicalDrawingText(recipe, resources) {
  const shapes = Array.isArray(recipe?.shapes) ? recipe.shapes : [], strokes = cleanLedgerScalar(Array.isArray(recipe?.strokes) ? recipe.strokes : [], resources) || [];
  const texts = []; for (let i = 0; i < shapes.length; i++) texts.push(shapeText(shapes[i], resources));
  const rest = canonicalDrawingObject({...recipe, strokes: [], shapes: []}, resources), out = [];
  for (const key of Object.keys(rest).sort()) out.push(JSON.stringify(key) + ':' + (key === 'shapes' ? '[' + texts.join(',') + ']' : canonicalJSON(key === 'strokes' ? strokes : rest[key], 1)));
  return '{' + out.join(',') + '}';
}
function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameData(a[key], b[key]));
}

function fastStringSplice(before, after) {
  if (before === after) return [];
  let start = 0;
  const minLen = Math.min(before.length, after.length);
  while (start < minLen && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (start > 0 && (before.charCodeAt(start - 1) & 0xfc00) === 0xd800) start--;
  let endBefore = before.length, endAfter = after.length;
  while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
    endBefore--;
    endAfter--;
  }
  if (endBefore < before.length && (before.charCodeAt(endBefore) & 0xfc00) === 0xdc00) {
    endBefore++;
    endAfter++;
  }
  return [{pos: start, removed: before.slice(start, endBefore), inserted: after.slice(start, endAfter)}];
}

export function drawingPayloadFromDelta(entry, options = {}) {
  const resources = options.resources || makeResources();
  const rawDelta = entry?.delta || {};
  const shapeEntries = Object.entries(rawDelta.shapes || {});
  let hasWater = options.kind === 'watercolor-layer';
  let hasPaint = options.kind === 'raster-tile';
  for (const [, pair] of shapeEntries) {
    const sh = pair?.after || pair?.before;
    if (sh?.recognized === 'paint') {
      if (sh.paint?.mode === 'water' || sh.paint?.paper) hasWater = true;
      else hasPaint = true;
    }
  }
  if (!shapeEntries.length && rawDelta.afterMeta?.background?.kind === 'paper' && rawDelta.afterMeta?.tool === 'water') hasWater = true;
  const kind = hasWater ? 'watercolor-layer' : hasPaint ? 'raster-tile' : 'vector-stroke';
  const payload = {kind};
  if (kind === 'watercolor-layer') {
    const layers = [];
    for (const [id, pair] of shapeEntries) {
      const sh = pair?.after || pair?.before;
      if (!sh || sh.recognized !== 'paint') continue;
      const beforeR = pair?.before?.raster ? internRasterUrl(resources, pair.before.raster) : null;
      const afterR = pair?.after?.raster ? internRasterUrl(resources, pair.after.raster) : null;
      const px = Array.isArray(sh.paint?.px) && sh.paint.px.length === 2 ? [Number(sh.paint.px[0]), Number(sh.paint.px[1])] : null;
      const paper = typeof sh.paint?.paper === 'string' ? sh.paint.paper : (typeof rawDelta.afterMeta?.background?.paper === 'string' ? rawDelta.afterMeta.background.paper : null);
      const layerRow = {id, paper, px, beforeRaster: beforeR, afterRaster: afterR};
      if (typeof sh.opacity === 'number' && Number.isFinite(sh.opacity)) layerRow.opacity = sh.opacity === 0 ? 0 : sh.opacity;
      layers.push(layerRow);
    }
    if (!layers.length) layers.push({id: 'paper', paper: typeof rawDelta.afterMeta?.background?.paper === 'string' ? rawDelta.afterMeta.background.paper : null, px: null, beforeRaster: null, afterRaster: null});
    payload.layers = layers;
  } else if (kind === 'raster-tile') {
    const tiles = [];
    for (const [id, pair] of shapeEntries) {
      const sh = pair?.after || pair?.before;
      if (!sh || sh.recognized !== 'paint') continue;
      const beforeR = pair?.before?.raster ? internRasterUrl(resources, pair.before.raster) : null;
      const afterR = pair?.after?.raster ? internRasterUrl(resources, pair.after.raster) : null;
      const px = Array.isArray(sh.paint?.px) && sh.paint.px.length === 2 ? [Number(sh.paint.px[0]), Number(sh.paint.px[1])] : null;
      tiles.push({id, px, beforeRaster: beforeR, afterRaster: afterR});
    }
    if (!tiles.length) tiles.push({id: 'tile', px: null, beforeRaster: null, afterRaster: null});
    payload.tiles = tiles;
  } else {
    const strokeAt = rawDelta.strokes?.at || {};
    payload.strokes = Object.entries(strokeAt).map(([idx, pair]) => ({
      index: Number(idx),
      before: pair?.before ? cleanLedgerScalar(pair.before, resources) : null,
      after: pair?.after ? cleanLedgerScalar(pair.after, resources) : null,
    }));
    payload.shapes = shapeEntries.map(([id, pair]) => ({
      id,
      recognized: String((pair?.after || pair?.before)?.recognized || 'shape'),
    }));
  }
  const cleanedDelta = {};
  if (rawDelta.shapes && Object.keys(rawDelta.shapes).length) cleanedDelta.shapes = cleanLedgerScalar(rawDelta.shapes, resources);
  if (rawDelta.order) cleanedDelta.order = cleanLedgerScalar(rawDelta.order, resources);
  if (rawDelta.strokes) cleanedDelta.strokes = cleanLedgerScalar(rawDelta.strokes, resources);
  if (rawDelta.beforeMeta) cleanedDelta.beforeMeta = cleanLedgerScalar(rawDelta.beforeMeta, resources);
  if (rawDelta.afterMeta) cleanedDelta.afterMeta = cleanLedgerScalar(rawDelta.afterMeta, resources);
  if (rawDelta.fonts) {
    cleanedDelta.fonts = {
      before: fontSummary(rawDelta.fonts.before, resources) || [],
      after: fontSummary(rawDelta.fonts.after, resources) || [],
    };
  }
  payload.delta = cleanedDelta;
  if (Array.isArray(entry?.selection)) payload.selection = entry.selection.filter(s => typeof s === 'string' && s.length > 0);
  if (Array.isArray(entry?.redoSelection)) payload.redoSelection = entry.redoSelection.filter(s => typeof s === 'string' && s.length > 0);
  if (typeof entry?.solo === 'boolean') payload.solo = entry.solo;
  if (typeof entry?.redoSolo === 'boolean') payload.redoSolo = entry.redoSolo;
  if (entry?.shift && (entry.shift.dx || entry.shift.dy)) {
    payload.shift = {dx: entry.shift.dx ? Number(entry.shift.dx) : 0, dy: entry.shift.dy ? Number(entry.shift.dy) : 0};
  }
  if (entry?.agent) {
    payload.agent = {
      before: String(entry.agent.before || ''),
      after: String(entry.agent.after || ''),
      ...(entry.agent.transactionId ? {transactionId: String(entry.agent.transactionId)} : {}),
    };
  }
  return payload;
}

function entryFromLedgerRecord(record, resources, extras = null) {
  const drawing = record.drawing || _rapierRecordDrawing(record, []);
  const rawDelta = drawing?.delta ? uninternLedgerValue(drawing.delta, resources) : {};
  const fontsDelta = rawDelta.fonts ? {
    before: (rawDelta.fonts.before || []).map(f => resources.fontsById.get(f.id) || f),
    after: (rawDelta.fonts.after || []).map(f => resources.fontsById.get(f.id) || f),
  } : undefined;
  const tx = record.transaction;
  const entry = {
    delta: {
      shapes: rawDelta.shapes || {},
      ...(rawDelta.order ? {order: rawDelta.order} : {}),
      ...(rawDelta.strokes ? {strokes: rawDelta.strokes} : {}),
      ...(rawDelta.beforeMeta ? {beforeMeta: rawDelta.beforeMeta} : {}),
      ...(rawDelta.afterMeta ? {afterMeta: rawDelta.afterMeta} : {}),
      ...(fontsDelta ? {fonts: fontsDelta} : {}),
    },
    selection: (drawing?.selection || []).slice(),
    solo: !!drawing?.solo,
    redoSelection: (drawing?.redoSelection || []).slice(),
    redoSolo: !!drawing?.redoSolo,
    act: {
      id: tx.id,
      actor: {...tx.actor},
      createdAt: tx.createdAt,
      operation: tx.operation,
      ...(tx.turnId ? {turnId: tx.turnId} : {}),
      ...(tx.turnLabel ? {turnLabel: tx.turnLabel} : {}),
      ...(tx.sourceTransactionIds ? {sourceActIds: tx.sourceTransactionIds.slice()} : tx.sourceTransactionId ? {sourceActIds: [tx.sourceTransactionId]} : {}),
    },
  };
  if (drawing?.shift) entry.shift = {dx: drawing.shift.dx, dy: drawing.shift.dy};
  if (drawing?.agent) {
    entry.agent = {
      before: drawing.agent.before,
      after: drawing.agent.after,
      transactionId: drawing.agent.transactionId,
      savedBefore: extras?.savedBefore || null,
      savedAfter: extras?.savedAfter || null,
    };
  }
  if (extras?.paintHistory) Object.defineProperty(entry, 'paintHistory', {value: extras.paintHistory, configurable: true});
  return entry;
}

export function openDrawingLedger(recipe, options = {}) {
  const resources = makeResources(options);
  const text = canonicalDrawingText(recipe, resources);
  const filename = typeof options.filename === 'string' && _rapierValidMetadata({filename: options.filename, docKind: 'drawing'}) ? options.filename : 'drawing.svg';
  const docKind = ['drawing', 'svg', 'ora'].includes(options.docKind) ? options.docKind : (/\.ora$/i.test(filename) ? 'ora' : /\.svg$/i.test(filename) ? 'svg' : 'drawing');
  const documentAuthority = typeof options.documentAuthority === 'string' && options.documentAuthority ? options.documentAuthority : ('drawing:' + sha256(text).slice(0, 32));
  const ledger = exportLedger({
    text,
    metadata: {filename, docKind},
    records: [],
    documentAuthority,
    revision: 0,
    root: textRoot(text),
    complete: true,
  });
  drawingLedgerMeta.set(ledger, {resources, headText: text});
  return ledger;
}

export function readDrawingLedger(envelope, options = {}) {
  const resources = makeResources(options);
  const verified = readLedger(envelope, options.expectedText, options.expectedMetadata);
  drawingLedgerMeta.set(verified.ledger, {resources, headText: verified.text});
  return verified.ledger;
}

export function drawingLedgerRasters(ledger) {
  const meta = drawingLedgerMeta.get(ledger);
  if (!meta) return {};
  const used = new Set();
  const scan = text => {
    for (const m of String(text || '').matchAll(/raster:\d+/g)) used.add(m[0]);
  };
  scan(ledger?.start?.text);
  for (const rec of ledger?.records || []) {
    for (const sp of rec.splices || []) { scan(sp.removed); scan(sp.inserted); }
    if (rec.drawing) scan(JSON.stringify(rec.drawing));
  }
  const out = {};
  for (const ref of used) {
    const url = meta.resources.refToRaster.get(ref);
    if (url) out[ref] = url;
  }
  return out;
}

export function syncDrawingLedgerRecipe(ledger, recipe, options = {}) {
  if (!ledger || ledger.format !== 'rapier-ledger/2') return openDrawingLedger(recipe, options);
  const meta = drawingLedgerMeta.get(ledger) || {resources: makeResources(options), headText: readLedger(ledger).text};
  const resources = meta.resources;
  if (options.rasterReplacements instanceof Map) {
    for (const [fromUrl, toUrl] of options.rasterReplacements) {
      const ref = resources.rasterToRef.get(fromUrl);
      if (ref && typeof toUrl === 'string') {
        resources.refToRaster.set(ref, toUrl);
        resources.rasterToRef.set(toUrl, ref);
      }
    }
  }
  const headObj = JSON.parse(meta.headText);
  if (Array.isArray(headObj?.shapes) && Array.isArray(recipe?.shapes)) {
    const byId = new Map(recipe.shapes.filter(s => s?.recognized === 'paint' && typeof s.raster === 'string').map(s => [s.id, s.raster]));
    for (const sh of headObj.shapes) {
      if (sh?.recognized === 'paint' && typeof sh.raster === 'string' && sh.raster.startsWith('raster:') && byId.has(sh.id)) {
        const nextUrl = byId.get(sh.id);
        resources.refToRaster.set(sh.raster, nextUrl);
        resources.rasterToRef.set(nextUrl, sh.raster);
      }
    }
  }
  const targetText = canonicalDrawingText(recipe, resources);
  if (targetText === meta.headText) {
    drawingLedgerMeta.set(ledger, {resources, headText: targetText});
    return ledger;
  }
  if (!ledger.records.length && ledger.complete) {
    const fresh = exportLedger({
      text: targetText,
      metadata: ledger.head.metadata,
      records: [],
      documentAuthority: ledger.documentAuthority,
      revision: 0,
      root: textRoot(targetText),
      complete: true,
    });
    drawingLedgerMeta.set(fresh, {resources, headText: targetText});
    return fresh;
  }
  const splices = fastStringSplice(meta.headText, targetText);
  let root = ledger.head.root;
  for (const sp of splices) root = rootAfter(root, sp);
  const rev = ledger.head.revision + 1;
  const lastRecord = ledger.records.at(-1);
  if (lastRecord && (lastRecord.transaction.reverts || lastRecord.transaction.reapplies) && options.preserveNavigation !== false) {
    const headShapes = Array.isArray(headObj?.shapes) ? headObj.shapes : [];
    const recShapes = Array.isArray(recipe?.shapes) ? recipe.shapes : [];
    if (headShapes.length === recShapes.length && headShapes.every((sh, idx) => sh?.id === recShapes[idx]?.id)) {
      drawingLedgerMeta.set(ledger, {resources, headText: meta.headText});
      return ledger;
    }
  }
  if (lastRecord && !lastRecord.transaction.reverts && !lastRecord.transaction.reapplies && options.foldIntoHead !== false) {
    const prevRecords = ledger.records.slice(0, -1);
    let prevText = ledger.start.text;
    for (const r of prevRecords) prevText = new HistorySource(prevText).apply(r.splices).slice();
    const mergedSplices = fastStringSplice(prevText, targetText);
    if (mergedSplices.length) {
      let mergedRoot = lastRecord.beforeHash;
      for (const sp of mergedSplices) mergedRoot = rootAfter(mergedRoot, sp);
      const updatedLast = {...lastRecord, splices: mergedSplices, afterHash: mergedRoot};
      const updated = exportLedger({
        text: targetText,
        metadata: ledger.head.metadata,
        records: [...prevRecords, updatedLast],
        documentAuthority: ledger.documentAuthority,
        revision: lastRecord.transaction.revision,
        root: mergedRoot,
        complete: ledger.complete,
      });
      drawingLedgerMeta.set(updated, {resources, headText: targetText});
      return updated;
    }
  }
  const rec = {
    beforeHash: ledger.head.root,
    afterHash: root,
    splices,
    drawing: {kind: 'vector-stroke', strokes: [], shapes: [], delta: {}},
    transaction: {
      id: ledger.documentAuthority.slice(0, 48) + ':sync:' + rev,
      documentAuthority: ledger.documentAuthority,
      baseRevision: ledger.head.revision,
      revision: rev,
      actor: {kind: 'human', id: 'local'},
      transport: 'platform',
      operation: options.operation || 'drawing.save',
      requestId: null,
      sourceTransactionId: null,
      affectedBlockIds: [],
      parent: lastRecord?.transaction.id ?? null,
      reverts: null,
      reapplies: null,
      createdAt: null,
    },
  };
  const next = exportLedger({
    text: targetText,
    metadata: ledger.head.metadata,
    records: [...ledger.records, rec],
    documentAuthority: ledger.documentAuthority,
    revision: rev,
    root,
    complete: ledger.complete,
  });
  drawingLedgerMeta.set(next, {resources, headText: targetText});
  return next;
}

function stateNow(state) {
  const value = typeof state?.now === 'function' ? state.now() : null;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function ensureStateRuntime(state) {
  if (!state || typeof state !== 'object') return null;
  let rt = drawingStateRuntime.get(state);
  if (!rt) {
    rt = {
      resources: makeResources(),
      entriesById: new Map(),
      extrasById: new Map(),
      checkpointsById: new Map(),
      pending: null,
      seq: 0,
      trimBase: 0,
      undoView: [],
      redoView: [],
      cachedLedger: null,
      cachedPending: null,
    };
    drawingStateRuntime.set(state, rt);
    bindDrawingLedgerState(state);
  }
  if (!state.ledger || state.ledger.format !== 'rapier-ledger/2') {
    const ledger = openDrawingLedger(state.recipe || {version: 1, canvas: {w: 1, h: 1}, strokes: [], shapes: []}, {
      documentAuthority: 'drawing:session:' + (state.session || 1),
    });
    const meta = drawingLedgerMeta.get(ledger);
    rt.resources = meta.resources;
    state.ledger = ledger;
  }
  return rt;
}

function refreshViews(state, rt) {
  if (rt.cachedLedger === state.ledger && rt.cachedPending === rt.pending) return;
  const nav = historyEnvelope(state.ledger);
  const byId = new Map(state.ledger.records.map(r => [r.transaction.id, r]));
  const undo = [];
  for (let i = 0; i < nav.cursor; i++) {
    const id = nav.branch[i];
    let entry = rt.entriesById.get(id);
    if (!entry) {
      const rec = byId.get(id);
      if (!rec) continue;
      entry = entryFromLedgerRecord(rec, rt.resources, rt.extrasById.get(id));
      rt.entriesById.set(id, entry);
    }
    undo.push(entry);
  }
  if (rt.pending) undo.push(rt.pending);
  const redo = [];
  for (let i = nav.branch.length - 1; i >= nav.cursor; i--) {
    const id = nav.branch[i];
    let entry = rt.entriesById.get(id);
    if (!entry) {
      const rec = byId.get(id);
      if (!rec) continue;
      entry = entryFromLedgerRecord(rec, rt.resources, rt.extrasById.get(id));
      rt.entriesById.set(id, entry);
    }
    redo.push(entry);
  }
  rt.undoView = undo;
  rt.redoView = redo;
  rt.cachedLedger = state.ledger;
  rt.cachedPending = rt.pending;
}

function pruneUnusedRasters(state, rt) {
  const active = new Set();
  const addText = text => {
    for (const m of String(text || '').matchAll(/raster:\d+/g)) active.add(m[0]);
  };
  addText(state.ledger?.start?.text);
  for (const r of state.ledger?.records || []) {
    for (const sp of r.splices || []) { addText(sp.removed); addText(sp.inserted); }
    if (r.drawing) addText(JSON.stringify(r.drawing));
  }
  for (const sh of state.recipe?.shapes || []) {
    if (typeof sh?.raster === 'string') {
      const ref = rt.resources.rasterToRef.get(sh.raster);
      if (ref) active.add(ref);
    }
  }
  if (rt.pending?.recipe?.shapes) {
    for (const sh of rt.pending.recipe.shapes) {
      if (typeof sh?.raster === 'string') {
        const ref = rt.resources.rasterToRef.get(sh.raster);
        if (ref) active.add(ref);
      }
    }
  }
  for (const [ref, url] of [...rt.resources.refToRaster.entries()]) {
    if (!active.has(ref)) {
      rt.resources.refToRaster.delete(ref);
      rt.resources.rasterToRef.delete(url);
    }
  }
}

const drawingActor = entry => entry.agent ? {kind: 'agent', id: 'agent'} : entry.act?.actor || {kind: 'human', id: 'local'};
const drawingOperation = (entry, drawing) => entry.act?.operation && entry.act.operation !== 'drawing.change' ? entry.act.operation
  : entry.agent ? 'drawing.agent' : drawing.kind === 'vector-stroke' ? 'drawing.vector-stroke' : 'drawing.' + drawing.kind;
function rebuildLedgerFromBranch(state, rt, branchEntries, cursorIndex, afterRecipe, completeFlag) {
  const resources = rt.resources;
  const currentText = canonicalDrawingText(afterRecipe, resources);
  if (!branchEntries.length) {
    const empty = exportLedger({
      text: currentText,
      metadata: state.ledger.head.metadata,
      records: [],
      documentAuthority: state.ledger.documentAuthority,
      revision: 0,
      root: textRoot(currentText),
      complete: completeFlag,
    });
    drawingLedgerMeta.set(empty, {resources, headText: currentText});
    state.ledger = empty;
    rt.cachedLedger = null;
    return empty;
  }
  const activeCount = Math.min(cursorIndex, branchEntries.length);
  const startRev = completeFlag ? 0 : Math.max(1, rt.trimBase);
  const firstBefore = rt.checkpointsById.get(branchEntries[0].act?.id)?.beforeText;
  let walkText = firstBefore;
  if (typeof walkText !== 'string') {
    walkText = currentText;
    for (let i = activeCount - 1; i >= 0; i--) {
      const cp = rt.checkpointsById.get(branchEntries[i].act?.id);
      if (!cp?.splices) break;
      const revSrc = new HistorySource(walkText).apply(cp.splices, true);
      if (!revSrc) break;
      walkText = revSrc.slice();
    }
  }
  let root = startRev === 0 ? textRoot(walkText) : (rt.checkpointsById.get(branchEntries[0].act?.id)?.beforeHash || textRoot(walkText));
  let rev = startRev;
  let parent = startRev === 0 ? null : ('trimmed:' + startRev);
  let text = walkText;
  const records = [], earlier = new Map(state.ledger.records.map(record => [record.transaction.id, record]));
  const nextEntries = new Map();
  const nextExtras = new Map();
  const nextCheckpoints = new Map();
  for (let i = 0; i < branchEntries.length; i++) {
    const entry = branchEntries[i];
    const id = entry.act?.id || ('draw:' + (state.session || 1) + ':' + (++rt.seq));
    if (!entry.act) entry.act = {id, actor: {kind: 'human', id: 'local'}, createdAt: stateNow(state), operation: 'drawing.change'};
    const cp = rt.checkpointsById.get(id);
    const afterT = i + 1 === activeCount && activeCount === branchEntries.length ? currentText : (cp?.afterText ?? currentText);
    const splices = fastStringSplice(text, afterT);
    const beforeHash = root;
    for (const sp of splices) root = rootAfter(root, sp);
    rev += 1;
    const drawing = drawingPayloadFromDelta(entry, {resources});
    const tx = {
      id,
      documentAuthority: state.ledger.documentAuthority,
      baseRevision: rev - 1,
      revision: rev,
      actor: drawingActor(entry),
      transport: 'platform',
      operation: drawingOperation(entry, drawing),
      requestId: null,
      sourceTransactionId: entry.act.sourceActIds?.length === 1 ? entry.act.sourceActIds[0] : null,
      ...(entry.act.sourceActIds?.length > 1 ? {sourceTransactionIds: entry.act.sourceActIds.slice()} : {}),
      affectedBlockIds: [],
      parent,
      reverts: null,
      reapplies: null,
      createdAt: Number.isSafeInteger(entry.act.createdAt) ? entry.act.createdAt : null,
      ...(entry.act.turnId ? {turnId: entry.act.turnId} : {}),
      ...(entry.act.turnLabel ? {turnLabel: entry.act.turnLabel} : {}),
    };
    const record = {beforeHash, afterHash: root, splices, drawing, transaction: tx}, was = earlier.get(id);
    records.push(was && sameData(record, was) ? was : record);
    nextEntries.set(id, entry);
    if (entry.paintHistory || entry.agent) nextExtras.set(id, {paintHistory: entry.paintHistory, savedBefore: entry.agent?.savedBefore, savedAfter: entry.agent?.savedAfter});
    nextCheckpoints.set(id, {beforeText: text, afterText: afterT, beforeHash, afterHash: root, splices});
    parent = id;
    text = afterT;
  }
  for (let i = branchEntries.length - 1; i >= activeCount; i--) {
    const targetEntry = branchEntries[i];
    const targetId = targetEntry.act.id;
    const cp = nextCheckpoints.get(targetId);
    const invSplices = cp.splices.slice().reverse().map(r => ({pos: r.pos, removed: r.inserted, inserted: r.removed}));
    const beforeHash = root;
    for (const sp of invSplices) root = rootAfter(root, sp);
    rev += 1;
    const undoId = targetId + ':undo:' + (++rt.seq);
    records.push({
      beforeHash,
      afterHash: root,
      splices: invSplices,
      drawing: invertDrawingPayload(records.find(r => r.transaction.id === targetId).drawing),
      transaction: {
        id: undoId,
        documentAuthority: state.ledger.documentAuthority,
        baseRevision: rev - 1,
        revision: rev,
        actor: {kind: 'human', id: 'local'},
        transport: 'platform',
        operation: 'drawing.undo',
        requestId: null,
        sourceTransactionId: targetId,
        affectedBlockIds: [],
        parent,
        reverts: targetId,
        reapplies: null,
        createdAt: null,
      },
    });
    parent = undoId;
    text = cp.beforeText;
  }
  const built = exportLedger({
    text,
    metadata: state.ledger.head.metadata,
    records,
    documentAuthority: state.ledger.documentAuthority,
    revision: rev,
    root,
    complete: completeFlag && startRev === 0,
  });
  rt.entriesById = nextEntries;
  rt.extrasById = nextExtras;
  rt.checkpointsById = nextCheckpoints;
  drawingLedgerMeta.set(built, {resources, headText: text});
  state.ledger = built;
  rt.cachedLedger = null;
  pruneUnusedRasters(state, rt);
  return built;
}

export function bindDrawingLedgerState(state) {
  if (!state || typeof state !== 'object') return state;
  const desc = Object.getOwnPropertyDescriptor(state, 'undoStack');
  if (desc?.get) return state;
  const initialUndo = Array.isArray(state.undoStack) ? state.undoStack : [];
  const initialRedo = Array.isArray(state.redoStack) ? state.redoStack : [];
  Object.defineProperties(state, {
    undoStack: {
      configurable: true,
      enumerable: true,
      get() {
        const rt = ensureStateRuntime(state);
        refreshViews(state, rt);
        return rt.undoView;
      },
      set(next) {
        const rt = ensureStateRuntime(state);
        if (!Array.isArray(next) || (!next.length && !rt.redoView.length)) {
          rt.pending = null;
          rt.entriesById.clear();
          rt.extrasById.clear();
          rt.checkpointsById.clear();
          rt.trimBase = 0;
          state.ledger = openDrawingLedger(state.recipe || {version: 1, canvas: {w: 1, h: 1}, strokes: [], shapes: []}, {
            documentAuthority: state.ledger?.documentAuthority || ('drawing:session:' + (state.session || 1)),
            filename: state.ledger?.head?.metadata?.filename || 'drawing.svg',
            docKind: state.ledger?.head?.metadata?.docKind || 'drawing',
          });
          rt.resources = drawingLedgerMeta.get(state.ledger).resources;
          rt.cachedLedger = null;
          return;
        }
        const tail = next.at(-1);
        const hasPending = tail && !tail.delta;
        const sealed = hasPending ? next.slice(0, -1) : next.slice();
        rt.pending = hasPending ? tail : null;
        rebuildLedgerFromBranch(state, rt, sealed, sealed.length, state.recipe, state.ledger.complete);
      },
    },
    redoStack: {
      configurable: true,
      enumerable: true,
      get() {
        const rt = ensureStateRuntime(state);
        refreshViews(state, rt);
        return rt.redoView;
      },
      set(next) {
        const rt = ensureStateRuntime(state);
        if (Array.isArray(next) && !next.length) {
          refreshViews(state, rt);
          if (rt.redoView.length) {
            const active = rt.undoView.filter(e => e?.delta);
            rebuildLedgerFromBranch(state, rt, active, active.length, state.recipe, state.ledger.complete);
          }
        }
      },
    },
  });
  if (initialUndo.length || initialRedo.length) state.undoStack = initialUndo;
  return state;
}

export function initDrawingLedgerState(state, recipe, options = {}) {
  bindDrawingLedgerState(state);
  const rt = ensureStateRuntime(state);
  rt.pending = null;
  rt.entriesById.clear();
  rt.extrasById.clear();
  rt.checkpointsById.clear();
  rt.seq = 0;
  rt.trimBase = 0;
  const incoming = options.ledger;
  if (incoming && incoming.format === 'rapier-ledger/2') {
    const incomingMeta = drawingLedgerMeta.get(incoming);
    const resources = makeResources({
      refToRaster: incomingMeta?.resources?.refToRaster,
      rasters: options.rasters,
      fonts: recipe?.fonts,
    });
    for (const sh of recipe?.shapes || []) {
      if (sh?.recognized === 'paint' && typeof sh.raster === 'string') {
        try {
          const headParsed = JSON.parse(readLedger(incoming).text);
          const match = headParsed?.shapes?.find(s => s?.id === sh.id && typeof s.raster === 'string' && s.raster.startsWith('raster:'));
          if (match) {
            resources.refToRaster.set(match.raster, sh.raster);
            resources.rasterToRef.set(sh.raster, match.raster);
          }
        } catch (_) {}
      }
    }
    const verified = readLedger(incoming);
    drawingLedgerMeta.set(verified.ledger, {resources, headText: verified.text});
    const synced = syncDrawingLedgerRecipe(verified.ledger, recipe, {foldIntoHead: true});
    rt.resources = drawingLedgerMeta.get(synced).resources;
    state.ledger = synced;
    let walk = synced.start.text;
    let walkRoot = synced.start.root;
    for (const rec of synced.records) {
      const nextSrc = new HistorySource(walk).apply(rec.splices);
      const afterT = nextSrc ? nextSrc.slice() : walk;
      if (!rec.transaction.reverts && !rec.transaction.reapplies) {
        rt.checkpointsById.set(rec.transaction.id, {
          beforeText: walk,
          afterText: afterT,
          beforeHash: rec.beforeHash,
          afterHash: rec.afterHash,
          splices: rec.splices,
        });
        const entry = entryFromLedgerRecord(rec, rt.resources);
        rt.entriesById.set(rec.transaction.id, entry);
      }
      walk = afterT;
      walkRoot = rec.afterHash;
    }
    if (!synced.complete) rt.trimBase = synced.start.revision;
  } else {
    const fresh = openDrawingLedger(recipe, {
      documentAuthority: options.documentAuthority || ('drawing:session:' + (state.session || 1)),
      filename: options.filename || 'drawing.svg',
      docKind: options.docKind || 'drawing',
    });
    rt.resources = drawingLedgerMeta.get(fresh).resources;
    state.ledger = fresh;
  }
  rt.cachedLedger = null;
  refreshViews(state, rt);
  return state.ledger;
}

export function drawingUndoEntries(state) {
  const rt = ensureStateRuntime(state);
  if (!rt) return [];
  refreshViews(state, rt);
  return rt.undoView;
}

export function drawingRedoEntries(state) {
  const rt = ensureStateRuntime(state);
  if (!rt) return [];
  refreshViews(state, rt);
  return rt.redoView;
}

export function drawingAllEntries(state) {
  const rt = ensureStateRuntime(state);
  if (!rt) return [];
  refreshViews(state, rt);
  return [...rt.undoView, ...rt.redoView];
}

export function drawingHeadEntry(state, redo = false) {
  const list = redo ? drawingRedoEntries(state) : drawingUndoEntries(state);
  return list.at(-1);
}

export function drawingUndoCount(state) {
  return drawingUndoEntries(state).length;
}

export function drawingRedoCount(state) {
  return drawingRedoEntries(state).length;
}

export function drawingHasHistory(state) {
  return drawingUndoCount(state) > 0 || drawingRedoCount(state) > 0;
}

export function drawingCaptureBranch(state) {
  const rt = ensureStateRuntime(state);
  refreshViews(state, rt);
  return {
    ledger: state.ledger,
    headText: drawingLedgerMeta.get(state.ledger)?.headText,
    pending: rt.pending,
    trimBase: rt.trimBase,
    entries: new Map(rt.entriesById),
    extras: new Map(rt.extrasById),
    checkpoints: new Map(rt.checkpointsById),
  };
}

export function drawingRestoreBranch(state, saved) {
  if (!saved) return;
  if (!saved.ledger && (saved.undo || saved.redo)) {
    if (saved.undo) state.undoStack = saved.undo;
    if (saved.redo) state.redoStack = saved.redo;
    return;
  }
  const rt = ensureStateRuntime(state);
  state.ledger = saved.ledger;
  if (saved.headText !== undefined) drawingLedgerMeta.set(saved.ledger, {resources: rt.resources, headText: saved.headText});
  rt.pending = saved.pending;
  rt.trimBase = saved.trimBase;
  rt.entriesById = new Map(saved.entries);
  rt.extrasById = new Map(saved.extras);
  rt.checkpointsById = new Map(saved.checkpoints);
  rt.cachedLedger = null;
  pruneUnusedRasters(state, rt);
  refreshViews(state, rt);
}

export function drawingPushSnapshot(state, snapshot, amend = false, restoreFn = null, historyRecipeFn = null) {
  const rt = ensureStateRuntime(state);
  refreshViews(state, rt);
  if (amend && rt.undoView.length) {
    const previous = rt.undoView.at(-1);
    if (rt.pending === previous) {
      rt.pending = null;
    } else if (previous?.act?.id) {
      const active = rt.undoView.filter(e => e?.delta).slice(0, -1);
      const cp = rt.checkpointsById.get(previous.act.id);
      const prevBaseRecipe = restoreFn ? restoreFn(previous) : state.recipe;
      if (cp?.beforeText) {
        rebuildLedgerFromBranch(state, rt, active, active.length, prevBaseRecipe, state.ledger.complete);
      } else {
        rebuildLedgerFromBranch(state, rt, active, active.length, prevBaseRecipe, state.ledger.complete);
      }
    }
    const baseSnap = restoreFn && historyRecipeFn ? historyRecipeFn(restoreFn(previous)) : snapshot;
    snapshot = {
      ...baseSnap,
      selection: previous.selection,
      solo: !!previous.solo,
      shift: previous.shift,
      agent: previous.agent,
      act: previous.act,
    };
    if (previous.paintHistory) Object.defineProperty(snapshot, 'paintHistory', {value: previous.paintHistory, configurable: true});
  } else if (rt.redoView.length) {
    const active = rt.undoView.filter(e => e?.delta);
    const currentBefore = snapshot?.recipe ? {...snapshot.recipe, fonts: snapshot.fonts} : state.recipe;
    rebuildLedgerFromBranch(state, rt, active, active.length, currentBefore, state.ledger.complete);
  } else if (rt.pending && rt.pending.recipe) {
    const pendingBefore = {...rt.pending.recipe, fonts: rt.pending.fonts};
    const currentBefore = snapshot?.recipe ? {...snapshot.recipe, fonts: snapshot.fonts} : state.recipe;
    const autoSealed = {
      delta: {shapes: {}},
      selection: rt.pending.selection || [],
      solo: !!rt.pending.solo,
      redoSelection: snapshot?.selection || [],
      redoSolo: !!snapshot?.solo,
      act: rt.pending.act,
      shift: rt.pending.shift,
      agent: rt.pending.agent,
      unsealedRecipe: rt.pending,
    };
    if (rt.pending.paintHistory) Object.defineProperty(autoSealed, 'paintHistory', {value: rt.pending.paintHistory, configurable: true});
    const pendingRef = rt.pending;
    rt.pending = pendingRef;
    drawingSealSnapshot(state, pendingRef, autoSealed, currentBefore, pendingBefore);
  }
  if (!snapshot.act) {
    snapshot.act = {
      id: 'draw:' + (state.session || 1) + ':' + (state.historyActSequence = (state.historyActSequence || 0) + 1),
      actor: {kind: 'human', id: 'local'},
      createdAt: stateNow(state),
      operation: 'drawing.change',
    };
  }
  rt.pending = snapshot;
  rt.cachedLedger = null;
  refreshViews(state, rt);
  return snapshot;
}

export function drawingSealSnapshot(state, before, entry, afterRecipe, explicitBeforeRecipe = null) {
  const rt = ensureStateRuntime(state);
  const resources = rt.resources;
  const beforeRecipe = explicitBeforeRecipe || (before?.recipe ? {...before.recipe, fonts: before.fonts} : (Array.isArray(before?.shapes) ? before : state.recipe));
  if (rt.pending === before) rt.pending = null;
  let meta = drawingLedgerMeta.get(state.ledger);
  const beforeText = meta?.headText ?? canonicalDrawingText(beforeRecipe, resources);
  if (meta && meta.headText !== beforeText && !state.ledger.records.length && state.ledger.complete) {
    state.ledger = openDrawingLedger(beforeRecipe, {
      documentAuthority: state.ledger.documentAuthority,
      filename: state.ledger.head.metadata.filename,
      docKind: state.ledger.head.metadata.docKind,
    });
    const freshMeta = drawingLedgerMeta.get(state.ledger);
    for (const [k, v] of resources.refToRaster) {
      freshMeta.resources.refToRaster.set(k, v);
      freshMeta.resources.rasterToRef.set(v, k);
    }
    rt.resources = freshMeta.resources;
    meta = freshMeta;
  }
  const actualBeforeText = drawingLedgerMeta.get(state.ledger).headText;
  const afterText = canonicalDrawingText(afterRecipe, rt.resources);
  const splices = fastStringSplice(actualBeforeText, afterText);
  let id = entry.act?.id || (entry.agent?.transactionId ? 'agent:' + entry.agent.transactionId + ':' + (++rt.seq) : 'draw:' + (state.session || 1) + ':' + (++rt.seq));
  while (state.ledger.records.some(r => r.transaction.id === id)) id = id + ':' + (++rt.seq);
  if (entry.act) entry.act = {...entry.act, id};
  else if (!entry.agent) entry.act = {id, actor: {kind: 'human', id: 'local'}, createdAt: stateNow(state), operation: 'drawing.change'};
  const drawing = drawingPayloadFromDelta(entry, {resources: rt.resources});
  const op = drawingOperation(entry, drawing), actor = drawingActor(entry);
  let afterHash = state.ledger.head.root;
  for (const sp of splices) afterHash = rootAfter(afterHash, sp);
  const rev = state.ledger.head.revision + 1;
  const sourceIds = entry.act?.sourceActIds?.filter(sid => state.ledger.records.some(r => r.transaction.id === sid)) || [];
  const rec = {
    beforeHash: state.ledger.head.root,
    afterHash,
    splices,
    drawing,
    transaction: {
      id,
      documentAuthority: state.ledger.documentAuthority,
      baseRevision: state.ledger.head.revision,
      revision: rev,
      actor,
      transport: 'platform',
      operation: op,
      requestId: null,
      sourceTransactionId: sourceIds.length === 1 ? sourceIds[0] : null,
      ...(sourceIds.length > 1 ? {sourceTransactionIds: sourceIds} : {}),
      affectedBlockIds: [],
      parent: state.ledger.records.at(-1)?.transaction.id ?? null,
      reverts: null,
      reapplies: null,
      createdAt: Number.isSafeInteger(entry.act?.createdAt) ? entry.act.createdAt : stateNow(state),
      ...(entry.act?.turnId ? {turnId: entry.act.turnId} : {}),
      ...(entry.act?.turnLabel ? {turnLabel: entry.act.turnLabel} : {}),
    },
  };
  Object.defineProperty(entry, '_ledgerActId', {value: id, configurable: true});
  rt.entriesById.set(id, entry);
  if (entry.paintHistory || entry.agent) {
    rt.extrasById.set(id, {paintHistory: entry.paintHistory, savedBefore: entry.agent?.savedBefore, savedAfter: entry.agent?.savedAfter});
  }
  rt.checkpointsById.set(id, {beforeText: actualBeforeText, afterText, beforeHash: rec.beforeHash, afterHash, splices});
  const navBefore = historyEnvelope(state.ledger);
  if (navBefore.cursor + 1 > 60) {
    const activeIds = navBefore.branch.slice(0, navBefore.cursor);
    const keepIds = activeIds.slice(activeIds.length - 59);
    const keptEntries = keepIds.map(aid => rt.entriesById.get(aid)).filter(Boolean);
    if (!keptEntries.at(-1)?.act) keptEntries.at(-1).act = {id: keepIds.at(-1), actor: {kind: 'human', id: 'local'}, createdAt: stateNow(state), operation: 'drawing.change'};
    if (!entry.act) entry.act = {id, actor, createdAt: stateNow(state), operation: op};
    keptEntries.push(entry);
    rt.trimBase += (activeIds.length - keepIds.length);
    rebuildLedgerFromBranch(state, rt, keptEntries, keptEntries.length, afterRecipe, false);
  } else {
    const nextLedger = exportLedger({
      text: afterText,
      metadata: state.ledger.head.metadata,
      records: [...state.ledger.records, rec],
      documentAuthority: state.ledger.documentAuthority,
      revision: rev,
      root: afterHash,
      complete: state.ledger.complete,
    });
    drawingLedgerMeta.set(nextLedger, {resources: rt.resources, headText: afterText});
    state.ledger = nextLedger;
    rt.cachedLedger = null;
    pruneUnusedRasters(state, rt);
  }
  refreshViews(state, rt);
  return entry;
}

export function drawingReplaceHead(state, entry, afterRecipe) {
  const rt = ensureStateRuntime(state);
  refreshViews(state, rt);
  const active = rt.undoView.filter(e => e?.delta);
  if (!active.length) return drawingSealSnapshot(state, null, entry, afterRecipe);
  const prevHead = active.at(-1);
  const id = prevHead._ledgerActId || prevHead.act?.id;
  if (id && !entry.act) entry.act = prevHead.act;
  if (id && entry.act) entry.act = {...entry.act, id};
  if (id && rt.checkpointsById.has(id)) {
    const cp = rt.checkpointsById.get(id);
    const afterText = canonicalDrawingText(afterRecipe, rt.resources);
    rt.checkpointsById.set(id, {...cp, afterText, splices: fastStringSplice(cp.beforeText, afterText)});
  }
  const updated = active.slice(0, -1).concat(entry);
  rebuildLedgerFromBranch(state, rt, updated, updated.length, afterRecipe, state.ledger.complete);
  refreshViews(state, rt);
  return entry;
}

export function drawingCoalesceFrom(state, topEntry, entry, afterRecipe) {
  const rt = ensureStateRuntime(state);
  refreshViews(state, rt);
  const active = rt.undoView.filter(e => e?.delta);
  const at = topEntry ? active.lastIndexOf(topEntry) : -1;
  if (topEntry && at < 0) return false;
  const firstReplaced = active[at + 1];
  const firstId = firstReplaced?._ledgerActId || firstReplaced?.act?.id;
  const id = entry.act?.id || firstId || ('draw:' + (state.session || 1) + ':' + (++rt.seq));
  entry.act = {...(entry.act || firstReplaced?.act || {actor: {kind: 'human', id: 'local'}, createdAt: stateNow(state), operation: 'drawing.change'}), id};
  if (firstId && rt.checkpointsById.has(firstId)) {
    const firstCp = rt.checkpointsById.get(firstId);
    const afterText = canonicalDrawingText(afterRecipe, rt.resources);
    rt.checkpointsById.set(id, {
      beforeText: firstCp.beforeText,
      afterText,
      beforeHash: firstCp.beforeHash,
      afterHash: firstCp.afterHash,
      splices: fastStringSplice(firstCp.beforeText, afterText),
    });
  }
  const updated = active.slice(0, at + 1).concat(entry);
  rebuildLedgerFromBranch(state, rt, updated, updated.length, afterRecipe, state.ledger.complete);
  refreshViews(state, rt);
  return true;
}

export function drawingStepAmendable(state, entry, ids) {
  const stack = drawingUndoEntries(state);
  const at = stack.indexOf(entry);
  if (at < 0 || !entry?.delta || !ids.every(id => entry.delta.shapes?.[id]?.after)) return false;
  return stack.slice(at + 1).every(later => later.delta && !later.shift && !ids.some(id => later.delta.shapes?.[id]));
}

export function drawingAmendEntry(state, entry, shapes, afterRecipe, copyShapeFn) {
  if (!drawingStepAmendable(state, entry, shapes.map(s => s.id))) return false;
  const rt = ensureStateRuntime(state);
  for (const shape of shapes) {
    entry.delta.shapes[shape.id] = {...entry.delta.shapes[shape.id], after: copyShapeFn ? copyShapeFn(shape) : shape};
  }
  refreshViews(state, rt);
  const active = rt.undoView.filter(e => e?.delta);
  const idx = active.indexOf(entry);
  if (idx >= 0) {
    for (let i = idx; i < active.length; i++) {
      const id = active[i]._ledgerActId || active[i].act?.id;
      const cp = id && rt.checkpointsById.get(id);
      if (cp) {
        const beforeObj = JSON.parse(i === idx ? cp.beforeText : rt.checkpointsById.get(active[i - 1]._ledgerActId || active[i - 1].act?.id).afterText);
        if (i > idx) cp.beforeText = canonicalJSON(beforeObj);
        const afterObj = i === active.length - 1 ? canonicalDrawingObject(afterRecipe, rt.resources) : JSON.parse(cp.afterText);
        if (i < active.length - 1 && Array.isArray(afterObj.shapes)) {
          for (const shape of shapes) {
            const cleaned = cleanLedgerScalar(shape, rt.resources);
            const sIdx = afterObj.shapes.findIndex(s => s.id === shape.id);
            if (sIdx >= 0) afterObj.shapes[sIdx] = cleaned;
          }
        }
        cp.afterText = canonicalJSON(afterObj);
        cp.splices = fastStringSplice(cp.beforeText, cp.afterText);
      }
    }
    rebuildLedgerFromBranch(state, rt, active, active.length, afterRecipe, state.ledger.complete);
  }
  refreshViews(state, rt);
  return true;
}

export function drawingNavigate(state, redo = false, currentHistoryRecipeFn = null) {
  const rt = ensureStateRuntime(state);
  refreshViews(state, rt);
  if (!redo && rt.pending) {
    const unsealed = rt.pending;
    const afterSnap = currentHistoryRecipeFn ? currentHistoryRecipeFn() : {recipe: state.recipe};
    const sealed = {
      delta: null,
      unsealedBefore: unsealed,
      unsealedAfter: afterSnap,
      selection: unsealed.selection || [],
      solo: !!unsealed.solo,
      redoSelection: afterSnap.selection || [],
      redoSolo: !!afterSnap.solo,
      act: unsealed.act,
      shift: unsealed.shift,
      agent: unsealed.agent,
    };
    if (unsealed.paintHistory) Object.defineProperty(sealed, 'paintHistory', {value: unsealed.paintHistory, configurable: true});
    drawingSealSnapshot(state, unsealed, sealed, state.recipe);
    refreshViews(state, rt);
  }
  const nav = historyEnvelope(state.ledger);
  const targetId = redo ? nav.branch[nav.cursor] : nav.branch[nav.cursor - 1];
  if (!targetId) return null;
  const targetRecord = state.ledger.records.find(r => r.transaction.id === targetId);
  if (!targetRecord) return null;
  const splices = redo
    ? targetRecord.splices.map(r => ({pos: r.pos, removed: r.removed, inserted: r.inserted}))
    : targetRecord.splices.slice().reverse().map(r => ({pos: r.pos, removed: r.inserted, inserted: r.removed}));
  const currentText = drawingLedgerMeta.get(state.ledger).headText;
  const nextSource = new HistorySource(currentText).apply(splices);
  if (!nextSource) return null;
  const nextText = nextSource.slice();
  let afterHash = state.ledger.head.root;
  for (const sp of splices) afterHash = rootAfter(afterHash, sp);
  const rev = state.ledger.head.revision + 1;
  const navId = targetId + (redo ? ':redo:' : ':undo:') + (++rt.seq);
  const navRecord = {
    beforeHash: state.ledger.head.root,
    afterHash,
    splices,
    drawing: redo ? targetRecord.drawing : invertDrawingPayload(targetRecord.drawing),
    transaction: {
      id: navId,
      documentAuthority: state.ledger.documentAuthority,
      baseRevision: state.ledger.head.revision,
      revision: rev,
      actor: {kind: 'human', id: 'local'},
      transport: 'platform',
      operation: redo ? 'drawing.redo' : 'drawing.undo',
      requestId: null,
      sourceTransactionId: redo ? null : targetId,
      affectedBlockIds: [],
      parent: state.ledger.records.at(-1)?.transaction.id ?? null,
      reverts: redo ? null : targetId,
      reapplies: redo ? targetId : null,
      createdAt: stateNow(state),
    },
  };
  const nextLedger = exportLedger({
    text: nextText,
    metadata: state.ledger.head.metadata,
    records: [...state.ledger.records, navRecord],
    documentAuthority: state.ledger.documentAuthority,
    revision: rev,
    root: afterHash,
    complete: state.ledger.complete,
  });
  drawingLedgerMeta.set(nextLedger, {resources: rt.resources, headText: nextText});
  state.ledger = nextLedger;
  rt.cachedLedger = null;
  let entry = rt.entriesById.get(targetId);
  if (!entry) {
    entry = entryFromLedgerRecord(targetRecord, rt.resources, rt.extrasById.get(targetId));
    rt.entriesById.set(targetId, entry);
  }
  refreshViews(state, rt);
  return entry;
}
