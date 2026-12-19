// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const args = process.argv.slice(2);
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : null;
const root = resolve(option('--root') || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const require = createRequire(import.meta.url);
const {JSDOM} = require(option('--jsdom') || process.env.JSDOM_PATH || 'jsdom');
const moduleAt = path => import(pathToFileURL(resolve(root, path)));
const {editorAcceptanceParser, acceptanceFingerprint} = await moduleAt('tools/witnesses/_exactness-browser-parser.mjs');
const visible = await moduleAt('editor/visible-source.mjs');
const {createRenderSanitizer} = await moduleAt('kit/render-sanitize.mjs');
const tableSourceModule = await moduleAt('spec/md-source.mjs');
const {_rapierVisibleSourceProjection: project, _rapierVisibleHits: visibleHits,
  _rapierPlanVisibleReplacement: plan} = visible;

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'https://rapier.invalid/', runScripts: 'outside-only',
});
dom.window.eval(readFileSync(resolve(root, 'shell/vendor/dompurify-3.4.17.es2024.min.js'), 'utf8'));
const sanitize = createRenderSanitizer({DOMPurify: dom.window.DOMPurify,
  document: dom.window.document, location: dom.window.location, URL: dom.window.URL,
  globalThis: dom.window, _rapierSanitizeRuntime: {context: 'render'},
  _rapierRemoteContent: {allowed: true}, RAPIER_RASTER_DATA_URL_RE: /^data:image\/(png|jpeg|webp|jxl);base64,([A-Za-z0-9+/=]+)$/i,
});
sanitize._rapierInstallSanitizeHooks();
const parser = editorAcceptanceParser({sanitizeRapierHtml: sanitize.sanitizeRapierHtml,
  _rapierChromeOwnsId: sanitize._rapierChromeOwnsId, document: dom.window.document, _rapierRemoteContent: {allowed: true}});
const html = source => sanitize.sanitizeRapierHtml(parser.render(source, {rapierImagePresentation: false}), 'render');
const cellsOf = source => {
  const container = dom.window.document.createElement('div');
  container.innerHTML = html(source);
  return Array.from(container.querySelectorAll('th,td'), cell => cell.textContent);
};
const hash = value => createHash('sha256').update(value).digest('hex');
const failures = [], parserCorpus = [], counts = {attemptedFixtures: 0, fixtures: 0, visibleCoordinates: 0, hiddenCoordinates: 0, exactBatchSplices: 0,
  helperCoordinates: 0, parserFingerprints: 0, controls: 0, findAllQueries: 0, deletionSplices: 0};
const run = (name, operation) => {
  counts.attemptedFixtures++;
  try { operation(); counts.fixtures++; }
  catch (error) { failures.push({name, message: error.message, actual: error.actual, expected: error.expected}); }
};

const v = text => ({text, visibility: 'visible'});
const h = text => ({text, visibility: 'hidden'});
const s = text => ({text, visibility: 'structural'});
const cell = (shown, ...chunks) => ({shown, chunks, raw: chunks.map(chunk => chunk.text).join('')});
const literal = raw => cell(raw, v(raw));
const empty = () => cell('');
const rowShape = [
  {name: 'outer-pipes', leading: '| ', trailing: ' |'},
  {name: 'no-leading-pipe', leading: '', trailing: ' |'},
  {name: 'no-trailing-pipe', leading: '| ', trailing: ''},
  {name: 'no-outer-pipes', leading: '', trailing: ''},
];
const contexts = [
  {name: 'plain', prefix: '', continuation: ''},
  {name: 'quoted', prefix: '> ', continuation: '> '},
  {name: 'list', preamble: '- item\n\n', prefix: '  ', continuation: '  '},
  {name: 'quoted-list', preamble: '> - item\n>\n', prefix: '>   ', continuation: '>   '},
];
function table(rows, shape, context, eol = '\n') {
  let source = (context.preamble || '').replace(/\n/g, eol), expectedCells = [], probes = [], rawCells = [];
  const width = rows[0].length;
  const appendRow = (cells, index, delimiter = false) => {
    source += index ? context.continuation : context.prefix;
    source += shape.leading;
    cells.forEach((entry, column) => {
      if (column) source += ' | ';
      const start = source.length;
      source += entry.raw;
      rawCells.push({row: index, column, start, end: source.length, raw: entry.raw});
      if (!delimiter && column < width) {
        expectedCells.push(entry.shown);
        let at = start;
        for (const chunk of entry.chunks) {
          if (chunk.visibility !== 'structural') {
            for (const character of chunk.text) {
              probes.push({start: at, end: at + character.length, visibility: chunk.visibility});
              at += character.length;
            }
          } else at += chunk.text.length;
        }
      }
    });
    if (!delimiter && cells.length < width) expectedCells.push(...Array(width - cells.length).fill(''));
    source += shape.trailing + eol;
  };
  appendRow(rows[0], 0);
  appendRow(Array.from({length: width}, () => literal('---')), 1, true);
  rows.slice(1).forEach((cells, i) => appendRow(cells, i + 2));
  return {source, expectedCells, probes, rawCells};
}
function ruleSnapshot() {
  return {keys: Reflect.ownKeys(parser), parse: parser.parse, render: parser.render,
    inline: parser.inline, inlineParse: parser.inline.parse, tokenize: parser.inline.tokenize,
    statePush: parser.inline.State.prototype.push,
    rules: [parser.core.ruler, parser.block.ruler, parser.inline.ruler, parser.inline.ruler2]
      .map(ruler => ruler.__rules__.map(({name, enabled, fn}) => ({name, enabled, fn})))};
}
function apply(source, splices) {
  let out = source;
  for (const splice of [...splices].sort((a, b) => b.pos - a.pos)) {
    assert.equal(out.slice(splice.pos, splice.pos + splice.removed.length), splice.removed, 'splice removes the exact original source');
    out = out.slice(0, splice.pos) + splice.inserted + out.slice(splice.pos + splice.removed.length);
  }
  return out;
}
function checkFixture(fixture) {
  const {source, probes} = fixture;
  const beforeRules = ruleSnapshot();
  const beforeTokens = acceptanceFingerprint(parser.parse(source, {}));
  const beforeHtml = html(source);
  parserCorpus.push({source: hash(source), tokens: hash(JSON.stringify(beforeTokens)), sanitizedHtml: hash(beforeHtml)});
  if (fixture.expectedCells) assert.deepEqual(cellsOf(source), fixture.expectedCells, 'actual sanitized cell text agrees with independently authored fixture');
  const projection = project(source, parser);
  assert.equal(project(source, parser, projection), projection, 'same source/parser reuses the same reading');
  assert.equal(projection.source, source, 'projection retains the complete canonical source');
  for (const probe of probes) {
    const hit = {start: probe.start, end: probe.end};
    const found = visibleHits([hit], projection.hidden);
    const result = plan(source, [hit], '🟩', true, parser, projection);
    if (probe.visibility === 'visible') {
      assert.deepEqual(found, [hit], `visible source hit ${JSON.stringify(source.slice(hit.start, hit.end))} at ${hit.start}`);
      assert.equal(found[0], hit, 'Find retains original match identity');
      assert.deepEqual(result, {splices: [{pos: hit.start, removed: source.slice(hit.start, hit.end), inserted: '🟩'}], refused: []}, 'Replace plans the exact visible source slice');
      assert.equal(apply(source, result.splices), source.slice(0, hit.start) + '🟩' + source.slice(hit.end), 'every other source byte stays intact');
      counts.visibleCoordinates++;
    } else {
      assert.deepEqual(found, [], `hidden source hit ${JSON.stringify(source.slice(hit.start, hit.end))} at ${hit.start}`);
      assert.equal(result.splices.length, 0, 'hidden syntax is not replaceable');
      assert.equal(result.refused.length, 1, 'hidden syntax is explicitly refused');
      assert.equal(result.refused[0].match, hit, 'refusal retains original match identity');
      assert.equal(apply(source, result.splices), source, 'a hidden hit cannot alter source');
      counts.hiddenCoordinates++;
    }
  }
  const accepted = probes.filter(probe => probe.visibility === 'visible').map(({start, end}) => ({start, end}));
  const result = plan(source, [...accepted].reverse(), 'Q', true, parser, projection);
  assert.deepEqual(result.splices, accepted.map(hit => ({pos: hit.start, removed: source.slice(hit.start, hit.end), inserted: 'Q'})), 'batch replacement uses authored coordinates, including repeats');
  assert.deepEqual(result.refused, [], 'every independently visible coordinate is replaceable');
  let independentlySpliced = '', at = 0;
  for (const hit of accepted) { independentlySpliced += source.slice(at, hit.start) + 'Q'; at = hit.end; }
  independentlySpliced += source.slice(at);
  assert.equal(apply(source, result.splices), independentlySpliced, 'batch preserves all unselected source, delimiters, prefixes, escapes, empty/missing/extra cells and line endings');
  counts.exactBatchSplices += result.splices.length;
  const deletion = plan(source, accepted, '', true, parser, projection);
  assert.deepEqual(deletion.splices, accepted.map(hit => ({pos: hit.start, removed: source.slice(hit.start, hit.end), inserted: ''})), 'deleting visible source retains every unselected byte');
  let independentlyDeleted = '', deletionAt = 0;
  for (const hit of accepted) { independentlyDeleted += source.slice(deletionAt, hit.start); deletionAt = hit.end; }
  independentlyDeleted += source.slice(deletionAt);
  assert.equal(apply(source, deletion.splices), independentlyDeleted, 'deletion result matches independent source splice model');
  counts.deletionSplices += deletion.splices.length;
  assert.deepEqual(acceptanceFingerprint(parser.parse(source, {})), beforeTokens, 'Find/Replace does not change parser acceptance/fingerprint');
  assert.equal(html(source), beforeHtml, 'Find/Replace does not change parser render or sanitizer output');
  assert.deepEqual(ruleSnapshot(), beforeRules, 'Find/Replace does not replace live parser rules, methods, prototypes or owner');
  counts.parserFingerprints++;
}

const crossPairs = [
  ['emphasis', '*alpha', 'beta*'], ['strong', '**alpha', 'beta**'],
  ['strike', '~~alpha', 'beta~~'], ['underline', '++alpha', 'beta++'],
  ['highlight', '==alpha', 'beta=='], ['link', '[alpha', 'beta](u)'],
  ['image', '![alpha', 'beta](u "title")'], ['backticks', '`alpha', 'beta`'],
];
for (const [family, left, right] of crossPairs) for (const shape of rowShape)
  for (const context of contexts) for (const eol of ['\n', '\r\n', '\r']) {
    run(`cross-cell/${family}/${shape.name}/${context.name}/${JSON.stringify(eol)}`, () =>
      checkFixture(table([[literal(left), literal(right)], [literal(right), literal(left)]], shape, context, eol)));
  }

const markCells = [
  cell('alpha', h('*'), v('alpha'), h('*')),
  cell('beta', h('**'), v('beta'), h('**')),
  cell('gamma', h('~~'), v('gamma'), h('~~')),
  cell('delta', h('++'), v('delta'), h('++')),
  cell('epsilon', h('=='), v('epsilon'), h('==')),
  cell('label', h('['), v('label'), h('](u "hidden title")')),
  cell('', h('![hidden alt](u "hidden title")')),
  cell('code *literal*', h('`'), v('code *literal*'), h('`')),
  cell('a|b', h('*'), v('a'), s('\\'), v('|b'), h('*')),
  cell('|', h('`'), s('\\'), v('|'), h('`')),
  cell('😀é漢字', h('**'), v('😀é漢字'), h('**')),
];
for (const shape of rowShape) for (const context of contexts) for (const eol of ['\n', '\r\n', '\r']) {
  run(`complete-cells/${shape.name}/${context.name}/${JSON.stringify(eol)}`, () => checkFixture(table([
    markCells,
    [...markCells].reverse(),
    [shape.leading ? empty() : literal('first'), markCells[0], empty(), markCells[0], empty(), markCells[5], empty(), markCells[7]],
    [...markCells, literal('ignored **extra')],
  ], shape, context, eol)));
}
for (const context of contexts) for (const eol of ['\n', '\r\n', '\r']) {
  run(`repeated-empty/${context.name}/${JSON.stringify(eol)}`, () => checkFixture(table([
    [empty(), markCells[0], empty(), markCells[0], empty(), markCells[9]],
    [markCells[0], empty(), markCells[0], empty(), markCells[9]],
    [empty(), empty(), markCells[0]],
  ], rowShape[0], context, eol)));
}

function authoredControl(chunks, eol) {
  let source = '', probes = [];
  for (const chunk of chunks) {
    const text = chunk.text.replace(/\n/g, eol);
    let at = source.length;
    source += text;
    if (chunk.visibility === 'structural') continue;
    for (const character of text) {
      if (character !== '\r' && character !== '\n') probes.push({start: at, end: at + character.length, visibility: chunk.visibility});
      at += character.length;
    }
  }
  return {source, probes};
}
const controls = [
  ['ordinary-prose-pipe', [h('*'), v('alpha | beta'), h('*'), s('\n')]],
  ['multiline-emphasis', [h('*'), v('first\nsecond'), h('*'), s('\n')]],
  ['multiline-link', [h('['), v('first\nsecond'), h('](u "title")'), s('\n')]],
  ['reference-link', [h('['), v('visible label'), h('][ref]'), s('\n\n'), h('[ref]: /hidden "title"'), s('\n')]],
  ['image', [v('left '), h('![hidden alt](/hidden "title")'), v(' right'), s('\n')]],
  ['inline-code', [h('``'), v('code ` * [x](u) <!-- literal -->'), h('``'), s('\n')]],
  ['fenced-code', [h('```\n'), v('alpha * literal [x](u) <!-- literal -->\n'), h('```\n')]],
  ['ordinary-comment', [v('alpha'), h('<!-- hidden -->'), v('beta'), s('\n')]],
  ['inline-html', [h('<span>'), v('alpha'), h('</span>'), s('\n')]],
  ['frontmatter', [h('---\nkey: secret\n---\n'), v('alpha'), s('\n')]],
];
for (const [name, chunks] of controls) for (const eol of ['\n', '\r\n', '\r']) {
  run(`control/${name}/${JSON.stringify(eol)}`, () => { checkFixture(authoredControl(chunks, eol)); counts.controls++; });
}

for (const eol of ['\n', '\r\n', '\r']) {
  run(`find-all/${JSON.stringify(eol)}`, () => {
    const fixture = table([[literal('*needle'), literal('needle*'),
      cell('needle', h('**'), v('needle'), h('**')),
      cell('needle', h('['), v('needle'), h('](u)')),
      cell('needle', h('`'), v('needle'), h('`')),
      cell('', h('![needle](u)'))]], rowShape[0], contexts[0], eol);
    checkFixture(fixture);
    const projection = project(fixture.source, parser);
    const visiblePositions = new Set(fixture.probes.filter(probe => probe.visibility === 'visible').flatMap(probe =>
      Array.from({length: probe.end - probe.start}, (_, index) => probe.start + index)));
    for (const query of ['needle', '*', '*needle', 'needle*', '![needle](u)']) {
      const matches = [];
      for (let at = 0; (at = fixture.source.indexOf(query, at)) >= 0; at += query.length)
        matches.push({start: at, end: at + query.length});
      const expected = matches.filter(hit => Array.from({length: hit.end - hit.start}, (_, index) => hit.start + index)
        .every(pos => visiblePositions.has(pos)));
      const found = visibleHits(matches, projection.hidden);
      assert.deepEqual(found, expected, `Find-all exact visible matches for ${JSON.stringify(query)}`);
      found.forEach(hit => assert.ok(matches.includes(hit), 'Find-all retains canonical match identities'));
      const replacement = plan(fixture.source, found, 'replacement', true, parser, projection);
      assert.deepEqual(replacement.splices, expected.map(hit => ({pos: hit.start,
        removed: fixture.source.slice(hit.start, hit.end), inserted: 'replacement'})), 'Find-all and Replace use the same source coordinates');
      assert.deepEqual(replacement.refused, [], 'all admitted Find-all hits remain replaceable');
      const rawPlan = plan(fixture.source, matches, 'replacement', true, parser, projection);
      assert.deepEqual(rawPlan.splices, replacement.splices, 'direct planner rejects hidden matches and agrees with Find');
      counts.findAllQueries++;
    }
  });
}

for (const eol of ['\n', '\r\n', '\r']) {
  run(`table-reference-environment/${JSON.stringify(eol)}`, () => {
    const body = table([[cell('visible', h('['), v('visible'), h('][target]')),
      cell('', h('![hidden alt][target]')), literal('last')]], rowShape[0], contexts[0], eol);
    const definitions = authoredControl([s('\n'), h('[target]: /kept-destination "kept-title"'), s('\n')], eol);
    checkFixture({...body, source: body.source + definitions.source, probes: [...body.probes,
      ...definitions.probes.map(probe => ({...probe, start: body.source.length + probe.start, end: body.source.length + probe.end}))]});
  });
}

for (const context of contexts) for (const eol of ['\n', '\r\n', '\r']) {
  run(`helper-escaped-pipe/${context.name}/${JSON.stringify(eol)}`, () => {
    const fixture = table([[cell('|', s('\\'), v('|')), empty(), cell('|', s('\\'), v('|')), literal('*last*')]], rowShape[0], context, eol);
    const authored = fixture.rawCells.filter(entry => entry.row === 0);
    let entries;
    if (tableSourceModule.markdownTableSources) {
      const {tokens, cells} = tableSourceModule.markdownTableSources(fixture.source, parser, {});
      const actual = tokens.filter(token => token.type === 'inline' && cells.has(token));
      assert.equal(actual.length, authored.length, 'the parser gives one provenance entry for each actual cell, including empty cells');
      entries = authored.map((entry, index) => ({entry, content: actual[index].content, offset: cells.get(actual[index])}));
    } else {
      const start = fixture.source.lastIndexOf(eol, authored[0].start - 1) + eol.length;
      const rowStart = start === eol.length - 1 ? 0 : start;
      const end = fixture.source.indexOf(eol, authored[0].start) + eol.length;
      assert.equal(typeof tableSourceModule.markdownTableSource, 'function', 'table provenance helper is publicly reusable');
      const mapCell = tableSourceModule.markdownTableSource(fixture.source, rowStart, end);
      entries = authored.filter(entry => entry.raw).map(entry => {
        const content = entry.raw.replace(/\\\|/g, '|');
        return {entry, content, offset: mapCell(content)};
      });
    }
    for (const {entry, content, offset} of entries) {
      assert.equal(content, entry.raw.replace(/\\\|/g, '|'), 'parser content agrees with authored escaped-pipe projection');
      let raw = entry.start;
      for (let pos = 0; pos < content.length; pos++) {
        if (fixture.source[raw] === '\\' && fixture.source[raw + 1] === '|') raw++;
        assert.equal(offset(pos), raw, `helper maps ${JSON.stringify(content)} character ${pos} to its cell, not row syntax`);
        raw++; counts.helperCoordinates++;
      }
      if (content.length) assert.equal(offset(content.length), entry.end, 'helper endpoint is the exact nonempty cell end');
      else assert.ok(Number.isSafeInteger(offset(0)) && offset(0) >= entry.start && offset(0) <= entry.end + 1, 'empty cell maps within its empty padded source extent');
    }
  });
}

for (const shape of rowShape) for (const context of contexts) for (const eol of ['\n', '\r\n', '\r']) {
  run(`helper-aliases/${shape.name}/${context.name}/${JSON.stringify(eol)}`, () => {
    assert.equal(typeof tableSourceModule.markdownTableSources, 'function', 'parser-owned cell provenance is available');
    const fixture = table([[literal('>'), literal('-'), cell('|', s('\\'), v('|')),
      cell('||', s('\\'), v('|'), s('\\'), v('|')), literal('*repeat*'), literal('*repeat*'),
      cell('�', v('\0')), empty(), literal('last')]], shape, context, eol);
    const before = ruleSnapshot(), fingerprint = acceptanceFingerprint(parser.parse(fixture.source, {}));
    const {tokens, cells} = tableSourceModule.markdownTableSources(fixture.source, parser, {});
    assert.deepEqual(acceptanceFingerprint(tokens), fingerprint, 'provenance observer preserves complete parser token fingerprint');
    const actual = tokens.filter(token => token.type === 'inline' && cells.has(token));
    const authored = fixture.rawCells.filter(entry => entry.row === 0);
    assert.equal(actual.length, authored.length, 'exactly the authored header cells are mapped');
    actual.forEach((token, index) => {
      const entry = authored[index], offset = cells.get(token);
      assert.equal(token.content, entry.raw.replace(/\\\|/g, '|').replace(/\0/g, '�'), 'normalization leaves a parser-owned cell content witness');
      let raw = entry.start;
      for (let pos = 0; pos < token.content.length; pos++) {
        if (fixture.source[raw] === '\\' && fixture.source[raw + 1] === '|') raw++;
        assert.equal(offset(pos), raw, 'literal row syntax cannot alias a structural delimiter or prefix');
        raw++; counts.helperCoordinates++;
      }
      if (token.content.length) assert.equal(offset(token.content.length), entry.end, 'exact source end survives normalization');
    });
    assert.deepEqual(ruleSnapshot(), before, 'direct provenance observer does not mutate the live parser');
  });
}

for (let slashes = 1; slashes <= 6; slashes++) for (const shape of rowShape) for (const eol of ['\n', '\r\n', '\r']) {
  run(`helper-backslashes/${slashes}/${shape.name}/${JSON.stringify(eol)}`, () => {
    assert.equal(typeof tableSourceModule.markdownTableSources, 'function', 'parser-owned cell provenance is available');
    const raw = '\\'.repeat(slashes) + '|';
    const fixture = table([[literal(raw), literal('`' + raw + '`'), cell('�', v('\0')), literal('last')]], shape, contexts[1], eol);
    const {tokens, cells} = tableSourceModule.markdownTableSources(fixture.source, parser, {});
    const actual = tokens.filter(token => token.type === 'inline' && cells.has(token));
    const authored = fixture.rawCells.filter(entry => entry.row === 0);
    assert.equal(actual.length, authored.length, 'backslashes retain the actual four cells');
    actual.forEach((token, index) => {
      const entry = authored[index], offset = cells.get(token);
      assert.equal(token.content, entry.raw.replace(/\\\|/g, '|').replace(/\0/g, '�'), 'table source normalization agrees with the shipped parser');
      let rawAt = entry.start;
      for (let pos = 0; pos < token.content.length; pos++) {
        if (fixture.source[rawAt] === '\\' && fixture.source[rawAt + 1] === '|') rawAt++;
        assert.equal(offset(pos), rawAt, 'escaped-pipe provenance keeps every surviving source character');
        rawAt++; counts.helperCoordinates++;
      }
      assert.equal(offset(token.content.length), entry.end, 'escaped-pipe cell endpoint stays exact');
    });
  });
}
for (const eol of ['\n', '\r\n', '\r']) {
  run(`frontmatter-table/${JSON.stringify(eol)}`, () => {
    const body = table([[literal('*alpha'), literal('beta*'), cell('�', v('\0'))],
      [cell('a|b', h('*'), v('a'), s('\\'), v('|b'), h('*')), literal('last'), literal('last')]], rowShape[0], contexts[1], eol);
    const front = ['\ufeff---', 'private: untouched', '---', ''].join(eol), base = front.length;
    checkFixture({...body, source: front + body.source, probes: body.probes.map(probe => ({...probe, start: probe.start + base, end: probe.end + base}))});
    assert.equal(typeof tableSourceModule.markdownTableSources, 'function', 'parser-owned cell provenance is available');
    const lineStarts = [base];
    for (const ending of body.source.matchAll(/\r\n?|\n/g)) lineStarts.push(base + ending.index + ending[0].length);
    const {tokens, cells} = tableSourceModule.markdownTableSources(body.source, parser, {}, lineStarts);
    const actual = tokens.filter(token => token.type === 'inline' && cells.has(token));
    const authored = body.rawCells.filter(entry => entry.row !== 1);
    assert.equal(actual.length, authored.length);
    actual.forEach((token, index) => {
      const entry = authored[index], offset = cells.get(token);
      let rawAt = entry.start + base;
      for (let pos = 0; pos < token.content.length; pos++) {
        if ((front + body.source)[rawAt] === '\\' && (front + body.source)[rawAt + 1] === '|') rawAt++;
        assert.equal(offset(pos), rawAt, 'caller-supplied absolute line starts preserve frontmatter/BOM offset');
        rawAt++; counts.helperCoordinates++;
      }
      assert.equal(offset(token.content.length), entry.end + base, 'frontmatter table endpoint stays absolute');
    });
  });
}

const report = {scope: 'Shipped parser/render + DOMPurify/render-sanitizer semantic admission; exact UTF-16 Find and replacement splices; no browser, native layout, telemetry or UI metrics.',
  root, node: process.version, parserCorpusCount: parserCorpus.length, parserCorpusHash: hash(JSON.stringify(parserCorpus)),
  sourceHashes: Object.fromEntries(['editor/visible-source.mjs', 'spec/md-source.mjs', 'agent/vendor/markdownit.mjs', 'agent/vendor/markdown-plugins.mjs', 'agent/markdown-plugins.mjs', 'agent/markdown-spec.mjs', 'kit/render-markdown.mjs', 'kit/render-sanitize.mjs']
    .map(path => [path, hash(readFileSync(resolve(root, path)))])),
  ...counts, failureGroups: failures.reduce((groups, failure) => { const group = failure.name.split('/')[0]; groups[group] = (groups[group] || 0) + 1; return groups; }, {}), failures};
if (option('--report')) writeFileSync(resolve(option('--report')), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({...report, failures: failures.slice(0, 12), totalFailures: failures.length}, null, 2));
dom.window.close();
process.exitCode = failures.length ? 1 : 0;
