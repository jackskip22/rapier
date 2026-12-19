import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations, engineURL} from './check-satellite-support.mjs';
import {editorAcceptanceParser} from './witnesses/_exactness-browser-parser.mjs';
import {_rapierLineStartOffsets} from '../editor/source-facts.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';

const names = ['_rapierMarkdownDelimiterEscaped', '_rapierProtectedCodeMask',
  '_rapierNextReferenceId', '_rapierNextNumericFootnoteLabel'];
const vectorsURL = new URL('./vectors/reference-reservations-a3.json', import.meta.url);
const hash = text => createHash('sha256').update(text).digest('hex');

function freeze(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  Object.values(value).forEach(item => freeze(item, seen));
  return Object.freeze(value);
}

function owner(source, parser) {
  const all = [...names, '_rapierNormalizeReferenceLabel'];
  return vm.runInNewContext("'use strict';\n" + declarations(source, all) + '\n({' + names.join(',') + '})',
    {md: parser, _rapierLineStartOffsets}, {timeout: 2000});
}

function maskFromSpans(source, spans) {
  const mask = Array(source.length).fill(0);
  for (const {start, end} of spans) {
    assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0
      && end >= start && end <= source.length, 'retained source span has valid coordinates');
    for (let index = start; index < end; index++) mask[index] = 1;
  }
  return mask;
}

function maskRuns(mask) {
  const runs = [];
  for (let index = 0; index < mask.length;) {
    if (!mask[index]) { index++; continue; }
    const start = index;
    while (index < mask.length && mask[index]) index++;
    runs.push({start, end: index});
  }
  return runs;
}

function fixtureAtEol(row, eol) {
  const at = index => index + (eol.length - 1) * (row.source.slice(0, index).match(/\n/g) || []).length;
  return {...row, source: row.source.replaceAll('\n', eol),
    protected: row.protected.map(span => ({start: at(span.start), end: at(span.end)}))};
}

function parserEvidence(parser, source) {
  return parser.parse(source, {}).map(token => ({type: token.type, map: token.map, content: token.content,
    ...(token.children ? {children: token.children.map(child => ({type: child.type, content: child.content}))} : {})}));
}

function verifyFixture(api, row) {
  const expected = maskFromSpans(row.source, row.protected), actual = Array.from(api._rapierProtectedCodeMask(row.source));
  const result = {mask: maskRuns(actual), reference: api._rapierNextReferenceId(row.source),
    footnote: api._rapierNextNumericFootnoteLabel(row.source)};
  assert.deepEqual(result, {mask: maskRuns(expected), reference: row.reference, footnote: row.footnote},
    'protect exactly the code extents and reserve the lowest unused label');
  assert.equal(actual.length, row.source.length, 'mask is indexed in raw UTF-16 coordinates');
  assert.ok(actual.every(value => value === 0 || value === 1), 'mask is binary');
  return result;
}

function constructed(parts, eol) {
  let source = '';
  const protectedSpans = [], refs = new Set(), footnotes = new Set();
  for (const part of parts) {
    const start = source.length, ref = '[' + (part.upper ? 'REF' : 'ref') + part.number + ']';
    const footnote = '[^' + part.number + ']', text = ref + ' ' + footnote;
    let raw;
    if (part.kind === 'visible') {
      raw = text;
      refs.add(part.number); footnotes.add(part.number);
    } else if (part.kind === 'escaped') raw = '\\' + ref + ' \\' + footnote;
    else if (part.kind === 'inline') raw = '``' + text + '``';
    else if (part.kind === 'fence') raw = '```text' + eol + text + eol + '```';
    else if (part.kind === 'indented') raw = '    ' + text;
    else throw new Error('unknown constructed part');
    source += raw + eol + eol + 'separator' + eol + eol;
    if (part.kind === 'inline') protectedSpans.push({start, end: start + raw.length});
    if (part.kind === 'fence' || part.kind === 'indented') protectedSpans.push({start, end: start + raw.length + eol.length});
  }
  const next = occupied => { let number = 1; while (occupied.has(number)) number++; return number; };
  return {source, protected: protectedSpans, reference: 'ref' + next(refs), footnote: String(next(footnotes))};
}

async function insertionConsequence(source, parser, action, mode, eol, fault = null) {
  const state = {source: '[ref9] [^9]', dialog: null, transactions: [], parseSources: [], writes: [], toasts: []};
  const target = {target: {kind: 'block-range', startBlockId: 1, endBlockId: 1}};
  const block = {id: 1, raw: '[ref9] [^9]'};
  const resolved = {outcome: 'applied', kind: 'block-range', startBlock: block, endBlock: block};
  const editDiv = {}, wrapper = {};
  const context = {
    md: {
      parse(value, env) {
        state.parseSources.push(value);
        if (fault === 'parse') throw new Error('retained parser failure');
        return parser.parse(value, env);
      },
      utils: parser.utils,
    },
    _rapierLineStartOffsets,
    rapier: {document: {docKind: 'markdown', blocks: [block], markdownPrefix: '', markdownTail: ''}, view: {mode}},
    document: {getElementById(id) { assert.equal(id, 'source-textarea'); return {value: state.source}; }},
    window: {getSelection() { return {rangeCount: 1, getRangeAt() { return {toString() { return 'linked'; }}; }}; }},
    _activeBlockEditContext() { return {block, editDiv, wrapper}; },
    _rapierLiveEditRaw() { return state.source; },
    _rapierUserMutationBlocked() { return false; },
    _rapierCurrentSelectionTarget() { return target; },
    _rapierCaptureStableTargetRecord() { return target; },
    _rapierResolveStableTargetRecord() { return fault === 'target' ? null : resolved; },
    _rapierSelectResolvedMarkdownRange() { return true; },
    _rapierActiveEditDiv() { return editDiv; },
    _rapierReadOnlyBlocked() { return fault === 'read-only'; },
    _rapierWithCompoundTransaction(options, task) { return task(); },
    async _rapierReplaceMarkdownResolved(marker) { state.writes.push({kind: 'marker', text: marker}); return true; },
    _insertBlockAfter(_, definition) { state.writes.push({kind: 'definition', text: definition}); return 2; },
    _openFieldDialog(options) { state.dialog = options; },
    showToast(message) { state.toasts.push(message); },
  };
  const exact = [...names, '_rapierNormalizeReferenceLabel', '_rapierDefinitionReservationSource',
    '_rapierMarkdownBodyFromBlocks', '_rapierMarkdownBodyFromRows', '_rapierInsertDefinitionTransaction',
    'rapierInsertFootnote', 'rapierInsertRefLink'];
  vm.createContext(context);
  vm.runInContext("'use strict';\n" + declarations(source, exact), context, {timeout: 2000});
  const transact = context._rapierInsertDefinitionTransaction;
  context._rapierInsertDefinitionTransaction = (...args) => {
    const promise = transact(...args);
    state.transactions.push(promise);
    return promise;
  };
  context[action === 'reference' ? 'rapierInsertRefLink' : 'rapierInsertFootnote']();
  assert.ok(state.dialog, 'actual action opens its field dialog');
  state.source = '[ref1] [^1]' + eol + '[ref2] [^2]';
  state.dialog.onOk(action === 'reference' ? ['linked', 'https://example.test/'] : ['note']);
  assert.equal(state.transactions.length, 1);
  const outcomes = await Promise.allSettled(state.transactions);
  await Promise.resolve();
  if (fault) {
    assert.equal(state.writes.length, 0, 'a ' + fault + ' failure refuses all marker/definition writes');
    assert.equal(outcomes[0].status, 'rejected', 'failed admission propagates through the actual transaction');
    assert.equal(state.parseSources.length, fault === 'parse' ? 1 : 0, 'parser runs only after target/read-only admission');
  } else {
    assert.deepEqual(state.parseSources, [state.source], 'one parser call observes the fresh transaction source exactly');
    assert.deepEqual(state.writes, action === 'reference'
      ? [{kind: 'marker', text: '[linked][ref3]'}, {kind: 'definition', text: '[ref3]: https://example.test/'}]
      : [{kind: 'marker', text: '[^3]'}, {kind: 'definition', text: '[^3]: note'}],
    'both planned writes use the same freshly reserved label');
    assert.equal(outcomes[0].status, 'fulfilled');
  }
  return {parseSources: state.parseSources, writes: state.writes, outcomes: outcomes.map(row => row.status)};
}

export async function checkReferenceReservations({engine = engineURL} = {}) {
  const started = performance.now(), path = typeof engine === 'string' ? resolve(engine) : engine;
  const source = readFileSync(path, 'utf8'), parser = editorAcceptanceParser();
  const vectors = freeze(JSON.parse(readFileSync(vectorsURL, 'utf8')));
  const parserInputs = [];
  const api = owner(source, {
    parse(value, env) {
      const tokens = parser.parse(value, env);
      freeze(tokens);
      parserInputs.push({tokens, snapshot: JSON.stringify(tokens)});
      return tokens;
    },
    utils: parser.utils,
  });
  const counts = {delimiterCases: 0, literalCases: 0, generatedCases: 0, transactionCases: 0, immutableCases: 0};
  const failures = [];
  let passed = 0;
  const check = async (name, task, details = null) => {
    try { await task(); passed++; }
    catch (error) { failures.push({name, message: error.message, ...(details ? await details() : {})}); }
  };
  for (const prefix of ['', 'x', '😀']) for (let slashes = 0; slashes <= 8; slashes++) {
    const source = prefix + '\\'.repeat(slashes) + '[';
    await check('escape parity ' + JSON.stringify(source), () => {
      assert.equal(api._rapierMarkdownDelimiterEscaped(source, source.length - 1), slashes % 2 === 1);
    });
    counts.delimiterCases++;
  }
  for (const row of vectors.cases) for (const eol of vectors.eols) {
    const fixture = freeze(fixtureAtEol(row, eol));
    await check(row.name + ' ' + JSON.stringify(eol), () => verifyFixture(api, fixture), () => ({
      source: fixture.source, expected: {protected: fixture.protected, reference: fixture.reference, footnote: fixture.footnote},
      actual: {protected: maskRuns(api._rapierProtectedCodeMask(fixture.source)), reference: api._rapierNextReferenceId(fixture.source),
        footnote: api._rapierNextNumericFootnoteLabel(fixture.source)}, tokens: parserEvidence(parser, fixture.source),
    }));
    counts.literalCases++;
  }
  for (const seed of vectors.seeds) {
    const random = rng(seed);
    for (let index = 0; index < 150; index++) {
      const eol = random.pick(vectors.eols);
      const parts = freeze(Array.from({length: random.int(0, 9)}, () => ({
        kind: random.pick(['visible', 'escaped', 'inline', 'fence', 'indented']), number: random.int(1, 9), upper: random.bool(),
      })));
      await check('constructed seed ' + seed + ' case ' + index, () => verifyFixture(api, constructed(parts, eol)), async () => {
        const reduced = await minimizeSequence(parts, candidate => {
          try { verifyFixture(api, constructed(candidate, eol)); return false; } catch { return true; }
        });
        return {seed, case: index, eol, minimizedParts: reduced.value, shrinkAttempts: reduced.attempts};
      });
      counts.generatedCases++;
    }
  }
  for (const action of ['reference', 'footnote']) for (const mode of ['source', 'wysiwyg']) {
    for (const eol of vectors.eols) {
      await check('fresh insertion source ' + action + ' ' + mode + ' ' + JSON.stringify(eol),
        () => insertionConsequence(source, parser, action, mode, eol));
      counts.transactionCases++;
    }
    for (const fault of ['parse', 'target', 'read-only']) {
      await check('no writes after ' + fault + ' failure ' + action + ' ' + mode,
        () => insertionConsequence(source, parser, action, mode, '\n', fault));
      counts.transactionCases++;
    }
  }
  await check('immutable parser inputs and independent masks', () => {
    for (const input of parserInputs) assert.equal(JSON.stringify(input.tokens), input.snapshot, 'mask observes frozen parser facts');
    const source = '`[ref1]` [ref2]', first = api._rapierProtectedCodeMask(source);
    first.fill(0);
    assert.equal(api._rapierProtectedCodeMask(source)[0], 1, 'one returned mask cannot alter another');
    assert.equal(api._rapierNextReferenceId('[ref1]'), 'ref2');
    assert.equal(api._rapierNextReferenceId(''), 'ref1', 'no label cache survives a different source');
  });
  counts.immutableCases++;
  return {law: 'reference-reservation', disposition: 'held; unregistered strict diagnostic', owner: 'editor/engine.js',
    engineSha256: hash(source), declarations: names.map(name => ({name, sha256: hash(declarations(source, [name]))})),
    node: process.version, passed, failed: failures.length, ...counts, seeds: vectors.seeds,
    failures, wallMs: Math.round(performance.now() - started),
    scope: 'Exact engine declarations and both actual transaction callbacks in Node; UI, DOM application and real compound rollback are not witnessed.'};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv.find(value => value.startsWith('--engine='));
  const result = await checkReferenceReservations({engine: arg ? arg.slice(9) : engineURL});
  console.log(JSON.stringify(result));
  if (result.failed) process.exitCode = 1;
}
