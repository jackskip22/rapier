// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {loadSatellite} from './check-satellite-support.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';

const vectors = JSON.parse(readFileSync(new URL('./vectors/document-checks-a3.json', import.meta.url)));
const lineStarts = source => [0, ...Array.from(source.matchAll(/\r\n|\r|\n/g), match => match.index + match[0].length)];
const plain = value => JSON.parse(JSON.stringify(value));
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }

export async function checkDocumentChecks(engine = false) {
  const {_rapierBuildDocumentIssues: build} = await loadSatellite('document-checks.mjs', ['_rapierBuildDocumentIssues'], engine);
  let literal = 0, generated = 0;
  const invoke = (facts, source) => {
    freeze(facts);
    const before = JSON.stringify(facts), offsets = freeze(lineStarts(source));
    const result = build(facts, source, offsets);
    assert.equal(JSON.stringify(facts), before, 'observation never mutates facts');
    for (const row of result) {
      assert.equal(row.expectedText, source.slice(row.targetStart, row.targetEnd));
      assert.equal(row.location, 'line ' + (1 + Array.from(source.slice(0, row.targetStart).matchAll(/\r\n|\r|\n/g)).length));
      assert.ok(!facts.some(fact => fact.evidence === row.evidence), 'issue owns its flat evidence');
      assert.deepEqual(Object.keys(row).sort(), ['action', 'evidence', 'expectedText', 'id', 'kind', 'label', 'location',
        'message', 'normalizedKey', 'sourceEnd', 'sourceStart', 'targetEnd', 'targetStart'].sort());
    }
    return plain(result);
  };
  const fact = (kind, start, end, key = 'x', evidence = {}) => ({kind, sourceStart: start, sourceEnd: end,
    normalizedKey: key, label: key, evidence});
  for (const eol of ['\n', '\r\n', '\r']) {
    const source = 'one' + eol + 'two' + eol + 'three' + eol + '[x]', at = source.indexOf('[x]');
    for (const family of vectors.families) {
      const use = fact(family.use, at, source.length);
      const missing = invoke([use], source);
      assert.equal(missing.length, 1); assert.equal(missing[0].kind, family.issue);
      assert.equal(missing[0].action, family.action); assert.equal(missing[0].location, 'line 4');
      assert.equal(invoke([use, fact(family.definition, 0, 3)], source).length, 0);
      literal += 2;
    }
  }
  const source = 'first\nsecond\nthird';
  for (const [kind, evidence, issue] of [
    ['link-definition', [{href: '/a', title: 'first'}, {href: '/b', title: 'second'}], 'conflicting-link-definition'],
    ['footnote-definition', [{signature: 'a'}, {signature: 'b'}], 'conflicting-footnote-definition'],
  ]) {
    const first = fact(kind, 0, 5, 'x', evidence[0]), last = fact(kind, 6, 12, 'x', evidence[1]);
    const answer = invoke([last, first], source);
    assert.equal(answer.length, 1); assert.equal(answer[0].kind, issue);
    assert.equal(answer[0].targetStart, kind === 'link-definition' ? 6 : 0, 'first link / last footnote wins');
    assert.equal(invoke([first, {...last, evidence: evidence[0]}], source).length, 0);
    assert.equal(invoke([first, {...last, evidence: {}}], source).length, 0);
    literal += 3;
  }
  const fence = fact('fence', 0, 5, '', {closed: false, openingStart: 0, openingEnd: 3, markup: '~~~~', minimumLength: 4});
  const issue = invoke([fence], '~~~\nx')[0];
  assert.equal(issue.kind, 'unclosed-fence'); assert.equal(issue.action, 'close-fence');
  assert.equal(issue.evidence.closingMarker, '~~~~'); assert.equal(issue.targetEnd, 3);
  assert.equal(invoke([{...fence, evidence: {...fence.evidence, closed: true}}], '~~~\nx').length, 0);
  assert.equal(invoke([fact('local-link-use', 0, 5, 'caf%C3%A9'), fact('heading', 6, 12, 'café')], source).length, 0);
  assert.equal(invoke([fact('link-reference-use', -1, 2), fact('footnote-use', 0, 99)], source).length, 0);
  assert.equal(invoke([null, {}, fact('heading', 0, 5)], source).length, 0);
  assert.equal(invoke([], '').length, 0);
  assert.equal(build(null, null, [0]).length, 0);
  literal += 7;

  const random = rng(vectors.seed);
  function verify(rows, eol) {
    let source = '', facts = [];
    const expected = [];
    for (const row of rows) {
      const start = source.length, raw = '[' + row.key + ']'; source += raw + eol;
      facts.push(fact(vectors.families[row.family].use, start, start + raw.length, row.key));
      if (!row.defined) expected.push({kind: vectors.families[row.family].issue, targetStart: start, expectedText: raw});
    }
    rows.filter(row => row.defined).forEach(row => {
      const start = source.length; source += row.key + eol;
      facts.push(fact(vectors.families[row.family].definition, start, start + row.key.length, row.key));
    });
    facts.reverse();
    const actual = invoke(facts, source);
    assert.deepEqual(actual.map(({kind, targetStart, expectedText}) => ({kind, targetStart, expectedText})), expected);
    assert.deepEqual(invoke(facts, source), actual, 'same inputs produce independent identical decisions');
  }
  for (let index = 0; index < 1000; index++) {
    const rows = Array.from({length: random.int(1, 14)}, (_, i) => ({family: random.int(0, 3),
      key: 'k' + index + '😀' + i, defined: random.bool()}));
    const eol = ['\n', '\r\n', '\r'][index % 3];
    try { verify(rows, eol); }
    catch (error) {
      const reduced = await minimizeSequence(rows, candidate => {try {verify(candidate, eol); return false;} catch {return true;}}, 64);
      throw new Error(JSON.stringify({seed: vectors.seed, index, eol, reduced}), {cause: error});
    }
    generated++;
  }
  return {owner: engine ? 'engine' : 'document-checks', literal, generated, seed: vectors.seed,
    scope: 'Issue decisions and raw coordinates; publisher authority/UI freshness are separate browser gates'};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(await checkDocumentChecks(process.argv.includes('--engine'))));
