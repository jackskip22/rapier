import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {pathToFileURL} from 'node:url';
import {declarations} from './check-satellite-support.mjs';
import {editorAcceptanceParser} from './witnesses/_exactness-browser-parser.mjs';
import {rng, stableJSON, minimizeSequence} from './witnesses/_proving-ground.mjs';

const engineURL = new URL('../editor/engine.js', import.meta.url);
const indexName = '_rapierBuildSemanticFactIndex';
const excerptNames = ['_rapierExcerptUsesOverlapping', '_rapierExcerptDefinitionForUse', '_rapierPlanCompleteExcerpt',
  '_rapierExcerptPlanKey', '_rapierExcerptCleanSeparator', '_rapierMaterializeCompleteExcerpt'];
const vectors = JSON.parse(readFileSync(new URL('./vectors/complete-excerpt-a3.json', import.meta.url), 'utf8'));
const families = {link: 'link', image: 'link', footnote: 'footnote', abbreviation: 'abbreviation'};
const kinds = {link: 'link-reference-use', image: 'image-reference-use', footnote: 'footnote-use', abbreviation: 'abbreviation-use'};
const freeze = value => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const rangeOrder = (a, b) => a.sourceStart - b.sourceStart || a.sourceEnd - b.sourceEnd;

function engineOwners(names) {
  return runInNewContext(declarations(readFileSync(engineURL, 'utf8'), names) + '\n({' + names.join(',') + '})');
}
async function owners(engine) {
  if (engine) return engineOwners([indexName, ...excerptNames]);
  return {...await import('../editor/source-facts.mjs'), ...await import('../editor/excerpt-source.mjs')};
}
async function sourceFactsOwner() {
  if (existsSync(new URL('../editor/source-facts.mjs', import.meta.url))) return import('../editor/source-facts.mjs');
  return engineOwners(['_rapierLineStartOffsets', '_rapierSourceLineSpan', '_rapierHeadingSlugBase', '_rapierCollectTokenFacts']);
}

function compile(row, newline) {
  const facts = [], nodeRanges = new Map();
  let source = '';
  const append = text => { const at = source.length; source += text; return at; };
  const use = value => {
    const text = value.kind === 'link' ? '[link][' + value.key + ']'
      : value.kind === 'image' ? '![image][' + value.key + ']'
      : value.kind === 'footnote' ? '[^' + value.key + ']' : value.key;
    const sourceStart = append(text);
    facts.push({kind: kinds[value.kind], normalizedKey: value.key, sourceStart, sourceEnd: source.length,
      label: value.key, evidence: {fixture: row.id || 'generated'}, _id: 'use-' + facts.length});
  };
  for (const [index, value] of row.selected.entries()) { if (index) append(' and '); use(value); }
  if (!source) append('plain words');
  const initialEnd = source.length;
  for (const node of row.definitions) {
    append(newline + newline);
    const sourceStart = source.length;
    if (node.kind === 'link') append('[' + node.key + ']: /asset-' + node.id);
    else if (node.kind === 'abbreviation') append('*[' + node.key + ']: expansion-' + node.id);
    else {
      append('[^' + node.key + ']: note-' + node.id);
      for (const dependency of node.depends || []) { append(' '); use(dependency); }
    }
    const fact = {kind: node.kind + '-definition', normalizedKey: node.key, sourceStart, sourceEnd: source.length,
      label: node.key, evidence: {fixture: row.id || 'generated'}, _id: node.id};
    facts.push(fact); nodeRanges.set(node.id, fact);
  }
  const start = row.trimSelectionStart || 0;
  const end = row.selectionThrough ? nodeRanges.get(row.selectionThrough).sourceEnd
    : row.selectionInto ? nodeRanges.get(row.selectionInto).sourceStart + 1 : initialEnd;
  return {source, facts, nodeRanges, exact: {start, end, canonicalLength: source.length}, newline};
}

function graphOracle(row) {
  if (row.trimSelectionStart || row.selectionInto) return null;
  const selectedNodes = row.selectionThrough ? row.definitions.slice(0, row.definitions.findIndex(node => node.id === row.selectionThrough) + 1) : [];
  const initial = [...row.selected, ...selectedNodes.flatMap(node => node.depends || [])];
  const required = new Set();
  function visit(use) {
    const candidates = row.definitions.filter(node => node.kind === families[use.kind] && node.key === use.key);
    const node = use.kind === 'footnote' ? candidates.at(-1) : candidates[0];
    if (!node) return false;
    if (required.has(node.id)) return true;
    required.add(node.id);
    return (node.depends || []).every(visit);
  }
  if (!initial.length || !initial.every(visit)) return null;
  const selected = new Set(selectedNodes.map(node => node.id));
  const ids = row.definitions.filter(node => required.has(node.id) && !selected.has(node.id)).map(node => node.id);
  return ids.length ? ids : null;
}

function materialOracle(compiled, ids) {
  let text = compiled.source.slice(compiled.exact.start, compiled.exact.end);
  const selected = text;
  for (const id of ids) {
    let count = 0;
    while (text.endsWith(compiled.newline.repeat(count + 1))) count++;
    const span = compiled.nodeRanges.get(id);
    text += compiled.newline.repeat(Math.max(0, 2 - count)) + compiled.source.slice(span.sourceStart, span.sourceEnd);
  }
  return {selected, excerpt: text, newline: compiled.newline};
}

function graphCheck(api, row, newline, random = null) {
  const compiled = compile(row, newline), expected = graphOracle(row);
  if (Object.hasOwn(row, 'expected')) assert.deepEqual(expected, row.expected, 'declared graph oracle fixture');
  if (random) for (let index = compiled.facts.length - 1; index > 0; index--) {
    const other = random.int(0, index);
    [compiled.facts[index], compiled.facts[other]] = [compiled.facts[other], compiled.facts[index]];
  }
  freeze(compiled.facts); freeze(compiled.exact);
  const before = stableJSON({facts: compiled.facts, exact: compiled.exact});
  const index = api[indexName](compiled.facts);
  assert.ok(Object.isFrozen(index) && Object.isFrozen(index.uses) && Object.isFrozen(index.definitions), 'index roots are immutable');
  const expectedUses = compiled.facts.filter(fact => Object.values(kinds).includes(fact.kind)).sort(rangeOrder);
  assert.deepEqual(Array.from(index.uses, fact => fact._id), expectedUses.map(fact => fact._id), 'index uses source order');
  for (const fact of index.uses) assert.ok(compiled.facts.includes(fact), 'index borrows the published fact');
  for (const [kind, facts] of index.byKind) {
    assert.deepEqual(Array.from(facts, fact => fact._id), compiled.facts.filter(fact => fact.kind === kind).sort(rangeOrder).map(fact => fact._id), 'by-kind index is exact');
  }
  const plan = api._rapierPlanCompleteExcerpt(compiled.exact, compiled.facts, index);
  const implicit = api._rapierPlanCompleteExcerpt(compiled.exact, compiled.facts);
  assert.equal(api._rapierExcerptPlanKey(plan), api._rapierExcerptPlanKey(implicit), 'one index owner for both call paths');
  if (!expected) assert.equal(plan, null, 'missing/partial/empty closure is not an admitted excerpt action');
  else {
    assert.ok(plan && Object.isFrozen(plan) && Object.isFrozen(plan.definitions), 'complete closure is immutable');
    assert.deepEqual(Array.from(plan.definitions, fact => fact._id), expected, 'independent graph closure, precedence, source order and deduplication');
    for (const fact of plan.definitions) assert.equal(fact, compiled.nodeRanges.get(fact._id), 'plans borrow facts without mutating or deep-copying them');
    const result = api._rapierMaterializeCompleteExcerpt(compiled.exact, plan, compiled.source);
    assert.ok(result && Object.isFrozen(result), 'materialization is an immutable result');
    assert.equal(result.definitions, plan.definitions, 'materialization borrows the admitted definition list');
    const wanted = materialOracle(compiled, expected);
    assert.deepEqual({selected: result.selected, excerpt: result.excerpt, newline: result.newline}, wanted, 'exact selected bytes, definitions and preferred source newline');
  }
  assert.equal(stableJSON({facts: compiled.facts, exact: compiled.exact}), before, 'no input fact or selection mutation');
}

function generatedGraph(random, number) {
  const definitions = [];
  for (const family of ['link', 'footnote', 'abbreviation']) {
    for (let count = random.int(1, 4); count > 0; count--) {
      const key = family === 'footnote' ? 'n' + count : family === 'link' ? 'L' + count : 'WORD' + count;
      definitions.push({id: family + '-' + count, kind: family, key, depends: []});
      if (random.bool()) definitions.push({id: family + '-' + count + '-duplicate', kind: family, key, depends: []});
    }
  }
  const reference = () => {
    const target = random.pick(definitions), missing = random.int(0, 15) === 0;
    return {kind: target.kind === 'link' && random.bool() ? 'image' : target.kind, key: missing ? 'MISSING' : target.key};
  };
  for (const node of definitions) if (node.kind === 'footnote') {
    node.depends = Array.from({length: random.int(0, 4)}, reference);
  }
  for (let index = definitions.length - 1; index > 0; index--) {
    const other = random.int(0, index); [definitions[index], definitions[other]] = [definitions[other], definitions[index]];
  }
  return {id: 'generated-' + number, selected: Array.from({length: random.int(0, 4)}, reference), definitions};
}

export async function checkCompleteExcerpt({engine = false} = {}) {
  const api = await owners(engine);
  for (const name of [indexName, ...excerptNames]) assert.equal(typeof api[name], 'function', 'one current export: ' + name);
  let passed = 0, failed = 0, literal = 0, generated = 0, intervals = 0, materializers = 0, parserCases = 0, shrinkAttempts = 0;
  const failures = [], groups = new Map();
  async function check(name, group, fn, shrink = null) {
    try { await fn(); passed++; }
    catch (error) {
      failed++;
      const prior = groups.get(group);
      groups.set(group, (prior || 0) + 1);
      if (!prior) {
        const failure = {name, group, message: error.message};
        if (shrink) {
          const result = await shrink(); failure.minimized = result.value; shrinkAttempts += result.attempts;
        }
        failures.push(failure);
      }
    }
  }
  for (const row of vectors.cases) for (const newline of ['\n', '\r\n', '\r']) {
    await check(row.id + ' ' + JSON.stringify(newline), 'literal-' + JSON.stringify(newline), () => graphCheck(api, row, newline)); literal++;
  }
  for (const seed of vectors.seeds) {
    const random = rng(seed);
    for (let number = 0; number < 64; number++) {
      const row = generatedGraph(random, number), newline = random.pick(['\n', '\r\n', '\r']);
      await check('graph seed ' + seed + ' case ' + number, 'generated-' + JSON.stringify(newline), () => graphCheck(api, row, newline, random),
        () => minimizeSequence(row.definitions, definitions => {
          try { graphCheck(api, {...row, definitions}, newline); return false; } catch { return true; }
        }));
      generated++;
    }
  }
  const random = rng(0xeca3);
  for (let number = 0; number < 512; number++) {
    const uses = Array.from({length: random.int(1, 16)}, (_, index) => {
      const sourceStart = random.int(0, 63), sourceEnd = random.int(sourceStart + 1, 64);
      return {kind: kinds[random.pick(Object.keys(kinds))], normalizedKey: 'k' + index, sourceStart, sourceEnd, _id: index};
    });
    freeze(uses);
    const index = api[indexName](uses);
    for (let query = 0; query < 6; query++) {
      const start = random.int(0, 64), end = random.int(start, 64);
      await check('interval seed 60579 set ' + number + ' query ' + query, 'overlapping-intervals', () => {
        const expected = end === start ? [] : uses.filter(fact => fact.sourceStart < end && fact.sourceEnd > start).sort(rangeOrder);
        const actual = api._rapierExcerptUsesOverlapping(index, start, end);
        assert.deepEqual(Array.from(actual, fact => fact._id), expected.map(fact => fact._id), 'all and only overlapping uses, including earlier enclosing intervals');
        for (const fact of actual) assert.ok(uses.includes(fact), 'interval results borrow facts');
      });
      intervals++;
    }
  }
  const sourceOwner = await sourceFactsOwner(), parser = editorAcceptanceParser();
  for (const newline of ['\n', '\r\n', '\r']) {
    const row = vectors.nestedParserCase, source = row.source.replaceAll('\n', newline), env = {}, tokens = parser.parse(source, env);
    const facts = sourceOwner._rapierCollectTokenFacts(source, tokens, sourceOwner._rapierHeadingSlugBase, parser.utils.normalizeReference, env);
    const start = source.indexOf('DEF'), end = start + 3;
    await check('actual parser overlapping abbreviation/link ' + JSON.stringify(newline), 'parser-overlapping-intervals', () => {
      const index = api[indexName](freeze(facts));
      const actual = api._rapierExcerptUsesOverlapping(index, start, end);
      assert.deepEqual(Array.from(actual, fact => fact.kind), row.expectedUseKinds, 'the editor parser supplies real nested source facts');
      assert.deepEqual(Array.from(actual, fact => [fact.sourceStart, fact.sourceEnd]), row.expectedUses, 'the enclosing reference remains in the overlap result');
    });
    const published = [...facts];
    for (const key of ['ABC', 'DEF']) {
      const start = source.indexOf('*[' + key + ']:');
      const next = source.indexOf(newline, start);
      published.push({kind: 'abbreviation-definition', normalizedKey: key, sourceStart: start, sourceEnd: next < 0 ? source.length : next});
    }
    await check('partial real reference is not an excerpt ' + JSON.stringify(newline), 'parser-partial-refusal', () => {
      const exact = freeze({start, end, canonicalLength: source.length});
      assert.equal(api._rapierPlanCompleteExcerpt(exact, freeze(published)), null, 'selecting an abbreviation inside part of a reference must refuse');
    });
    parserCases += 2;
  }
  for (const row of vectors.materializers) {
    await check(row.id, 'materialize-' + JSON.stringify(row.expected.newline), () => {
      const exact = freeze({start: row.selection[0], end: row.selection[1], canonicalLength: row.source.length});
      const plan = freeze({definitions: [{kind: 'link-definition', normalizedKey: 'D', sourceStart: row.definition[0], sourceEnd: row.definition[1]}]});
      const actual = api._rapierMaterializeCompleteExcerpt(exact, plan, row.source);
      assert.deepEqual({selected: actual.selected, excerpt: actual.excerpt, newline: actual.newline}, row.expected, 'exact source slices and minimal separator');
    }); materializers++;
  }
  for (const newline of ['\n', '\r\n', '\r']) for (let count = 0; count <= 5; count++) {
    await check('separator ' + JSON.stringify(newline) + ' trailing ' + count, 'clean-separator', () => {
      assert.equal(api._rapierExcerptCleanSeparator('text' + newline.repeat(count), newline), newline.repeat(Math.max(0, 2 - count)));
    }); materializers++;
  }
  const base = compile(vectors.cases.find(row => row.id === 'one link'), '\n');
  const invalid = [null, {...base.exact, start: -1}, {...base.exact, start: 0.5}, {...base.exact, end: base.exact.start},
    {...base.exact, end: base.source.length + 1}, {...base.exact, canonicalLength: NaN}];
  for (const exact of invalid) await check('invalid selection ' + stableJSON(exact), 'selection-admission', () => {
    assert.equal(api._rapierPlanCompleteExcerpt(exact, freeze(base.facts)), null);
  });
  await check('null/empty source materialization admission', 'materialize-admission', () => {
    assert.equal(api._rapierMaterializeCompleteExcerpt(null, {}, 'text'), null);
    assert.equal(api._rapierMaterializeCompleteExcerpt(base.exact, null, base.source), null);
    const plan = api._rapierPlanCompleteExcerpt(base.exact, base.facts);
    assert.equal(api._rapierMaterializeCompleteExcerpt(base.exact, plan, base.source + 'changed'), null);
    assert.equal(api._rapierExcerptPlanKey(null), '');
    for (const [start, end] of [[-1, 2], [0, 0], [1, base.source.length + 1], [0.5, 4]]) {
      assert.equal(api._rapierMaterializeCompleteExcerpt(base.exact, {definitions: [{sourceStart: start, sourceEnd: end}]}, base.source), null);
    }
  });
  const report = {law: 'complete-excerpt', owner: engine ? 'engine' : 'source-facts + excerpt-source', passed, failed,
    literal, generated, intervals, parserCases, materializers, seeds: vectors.seeds, intervalSeed: 0xeca3, shrinkAttempts,
    failureGroups: Object.fromEntries(groups), failures};
  if (failed) throw Object.assign(new Error(failed + ' complete-excerpt consequence cases failed'), {report});
  return report;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await checkCompleteExcerpt({engine: process.argv.includes('--engine')}))); }
  catch (error) {
    console.log(JSON.stringify(error.report || {error: error.message}));
    process.exitCode = 1;
  }
}
