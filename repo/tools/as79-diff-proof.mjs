// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import vm from 'node:vm';

const SELF = fileURLToPath(import.meta.url);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const words = new Intl.Segmenter('und', {granularity: 'word'});
const graphemes = new Intl.Segmenter('und', {granularity: 'grapheme'});
const quantile = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(p * values.length))] : 0;

function args(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (['fetch', 'baseline-only', 'calibrate', 'production-calibration'].includes(key)) parsed[key] = true;
    else if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error('Expected --name value');
    else parsed[key] = argv[++i];
  }
  return parsed;
}

function mergeSpans(spans) {
  const result = [];
  for (const span of spans.filter(row => row[1] > row[0]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = result.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else result.push([...span]);
  }
  return result;
}

export function projectParts(parts, before, after) {
  assert.ok(Array.isArray(parts), 'A completed diff returns components');
  let oldText = '', newText = '';
  const oldSpans = [], newSpans = [];
  for (const part of parts) {
    assert.equal(typeof part.value, 'string');
    assert.ok(!(part.added && part.removed));
    if (!part.added) {
      if (part.removed) oldSpans.push([oldText.length, oldText.length + part.value.length]);
      oldText += part.value;
    }
    if (!part.removed) {
      if (part.added) newSpans.push([newText.length, newText.length + part.value.length]);
      newText += part.value;
    }
  }
  assert.equal(oldText, before, 'Old components reconstruct every source code unit');
  assert.equal(newText, after, 'New components reconstruct every source code unit');
  return {before: mergeSpans(oldSpans), after: mergeSpans(newSpans), formatBefore: [], formatAfter: []};
}

export function projectRegions(result, before, after) {
  assert.ok(result && Array.isArray(result.regions), 'Comparison returns regions');
  const answer = {before: [], after: [], formatBefore: [], formatAfter: [], typoBefore: [], typoAfter: []};
  for (const [side, source, partKey, formatKey, typoKey] of [['before', before, 'oldParts', 'formatBefore', 'typoBefore'], ['after', after, 'newParts', 'formatAfter', 'typoAfter']]) {
    const top = result.regions.filter(region => region[side] && region[side].to > region[side].from)
      .sort((a, b) => a[side].from - b[side].from || a[side].to - b[side].to);
    let at = 0;
    for (const region of top) {
      assert.equal(region[side].from, at, side + ': non-overlapping complete root coverage');
      assert.equal(region[side].text, source.slice(region[side].from, region[side].to));
      at = region[side].to;
    }
    assert.equal(at, source.length, side + ': root regions reach exact EOF');
    function visit(region) {
      const span = region[side];
      if (!span) return;
      assert.ok(Number.isSafeInteger(span.from) && Number.isSafeInteger(span.to) && span.from >= 0 && span.to >= span.from && span.to <= source.length,
        side + ': every source range is finite and contained');
      assert.equal(span.text, source.slice(span.from, span.to), side + ': every range denotes exact source');
      if (region.children?.length) {
        const children = region.children.filter(child => child[side] && child[side].to > child[side].from)
          .sort((a, b) => a[side].from - b[side].from);
        let childAt = span.from;
        for (const child of children) {
          assert.equal(child[side].from, childAt, side + ': children partition their parent');
          assert.ok(child[side].to <= span.to);
          childAt = child[side].to;
        }
        assert.equal(childAt, span.to);
        for (const child of region.children) visit(child);
      } else {
        const parts = region[partKey];
        assert.ok(Array.isArray(parts), side + ': leaves carry exact display components');
        assert.equal(parts.map(part => part.text).join(''), span.text, side + ': display components reconstruct source');
        let position = span.from;
        for (const part of parts) {
          if (part.text.length && (part.changed || part.format || region.change === 'format')) {
            answer[part.format || region.change === 'format' ? formatKey : side].push([position, position + part.text.length]);
            if (part.changed && region.granularity === 'grapheme') answer[typoKey].push([position, position + part.text.length]);
          }
          position += part.text.length;
        }
      }
    }
    for (const region of result.regions) visit(region);
    answer[side] = mergeSpans(answer[side]);
    answer[formatKey] = mergeSpans(answer[formatKey]);
  }
  return answer;
}

export async function compareWorker(sourcePath, engine) {
  const source = await readFile(sourcePath, 'utf8');
  const start = source.indexOf('function _rapierCompareWorkerMain() {');
  const end = source.indexOf('\nfunction _rapierCompareCaptureView()', start);
  assert.ok(start >= 0 && end > start, 'Find the actual comparison worker');
  const workerSource = source.slice(start, end), messages = [];
  const context = vm.createContext({RapierDiff: engine, self: {postMessage: value => messages.push(value)}, console});
  vm.runInContext(workerSource + '\n_rapierCompareWorkerMain();', context, {timeout: 30000});
  return (before, after) => {
    context.self.onmessage({data: {type: 'compare', jobId: 1, currentName: 'before', incomingName: 'after',
      currentText: before, incomingText: after, exact: true, context: 3, maxEditLength: 20000}});
    const result = messages.shift();
    assert.equal(messages.length, 0);
    assert.ok(result?.status === 'ok' || result?.status === 'same', 'Baseline worker completes: ' + result?.status);
    const answer = {before: [], after: [], formatBefore: [], formatAfter: []};
    const oldLines = before.match(/[^\n]*\n|[^\n]+$/g) || [];
    const newLines = after.match(/[^\n]*\n|[^\n]+$/g) || [];
    const starts = rows => { let at = 0; return rows.map(line => { const old = at; at += line.length; return old; }); };
    const oldAt = starts(oldLines), newAt = starts(newLines);
    let cursor = 0, assembled = '';
    for (const hunk of result.hunks) {
      const left = [], right = [];
      let previous;
      for (const row of hunk.rows) {
        if (row.type === 'meta') {
          if (previous.type !== 'add') left[left.length - 1] = left.at(-1).slice(0, -1);
          if (previous.type !== 'remove') right[right.length - 1] = right.at(-1).slice(0, -1);
          continue;
        }
        if (row.type !== 'add') left.push(row.text + '\n');
        if (row.type !== 'remove') right.push(row.text + '\n');
        const side = row.type === 'remove' ? 'before' : row.type === 'add' ? 'after' : null;
        if (side) {
          let at = (side === 'before' ? oldAt : newAt)[(side === 'before' ? row.oldLine : row.newLine) - 1];
          if (row.wordParts) {
            assert.equal(row.wordParts.map(part => part.text).join(''), row.text);
            for (const part of row.wordParts) {
              if (part.changed) answer[side].push([at, at + part.text.length]);
              at += part.text.length;
            }
          } else answer[side].push([at, at + row.text.length]);
        }
        previous = row;
      }
      const from = Math.max(0, hunk.oldStart - 1), to = Math.max(0, hunk.newStart - 1);
      assert.equal(left.join(''), oldLines.slice(from, from + hunk.oldLines).join(''), 'Worker old hunk reconstruction');
      assert.equal(right.join(''), newLines.slice(to, to + hunk.newLines).join(''), 'Worker new hunk reconstruction');
      assert.ok(from >= cursor);
      assembled += oldLines.slice(cursor, from).join('') + right.join('');
      cursor = from + hunk.oldLines;
    }
    assembled += oldLines.slice(cursor).join('');
    assert.equal(assembled, after, 'Worker patch reconstructs the exact incoming source');
    answer.before = mergeSpans(answer.before);
    answer.after = mergeSpans(answer.after);
    return answer;
  };
}

function paragraphs(text) {
  const rows = [];
  const breaks = /\r?\n[\t ]*\r?\n/g;
  let from = 0, match;
  while ((match = breaks.exec(text))) {
    if (match.index > from) rows.push([from, match.index]);
    from = breaks.lastIndex;
  }
  if (from < text.length) rows.push([from, text.length]);
  return rows;
}

export function readability(text, spans, typoSpans = []) {
  const rows = [];
  for (const [from, to] of paragraphs(text)) {
    const changes = spans.filter(span => span[0] < to && span[1] > from)
      .map(span => [Math.max(span[0], from) - from, Math.min(span[1], to) - from]);
    if (!changes.length) continue;
    const source = text.slice(from, to);
    const tokens = [...words.segment(source)].filter(segment => segment.isWordLike)
      .map(segment => [segment.index, segment.index + segment.segment.length]);
    const internal = position => tokens.some(word => word[0] < position && word[1] > position);
    const inside = changes.filter(span => internal(span[0]) || internal(span[1])).length;
    const typoInside = changes.filter(span => (internal(span[0]) || internal(span[1])) && typoSpans.some(typo => typo[0] <= span[0] + from && typo[1] >= span[1] + from)).length;
    const boundaries = changes.reduce((n, span) => n + +internal(span[0]) + +internal(span[1]), 0);
    const changedWords = tokens.filter(word => changes.some(span => span[0] < word[1] && span[1] > word[0])).length;
    const scattered = tokens.filter(word => changes.filter(span => span[0] < word[1] && span[1] > word[0]).length > 1).length;
    const islands = changes.slice(1).map((span, index) => tokens.filter(word => word[0] >= changes[index][1] && word[1] <= span[0]).length);
    const graphemeBoundaries = new Set([0, source.length, ...[...graphemes.segment(source)].map(segment => segment.index)]);
    const atLineEnding = at => source[at - 1] === '\r' && source[at] === '\n';
    const splitGraphemes = changes.reduce((n, span) => n + +(!graphemeBoundaries.has(span[0]) && !atLineEnding(span[0])) + +(!graphemeBoundaries.has(span[1]) && !atLineEnding(span[1])), 0);
    const splitLineEndings = changes.reduce((n, span) => n + +atLineEnding(span[0]) + +atLineEnding(span[1]), 0);
    rows.push({from, to, words: tokens.length, changedWords, changedRatio: tokens.length ? changedWords / tokens.length : 0,
      fragments: changes.length, fragmentsInsideWords: inside, intentionalTypoFragmentsInsideWords: typoInside, splitWordBoundaries: boundaries, scatteredWords: scattered,
      splitGraphemeBoundaries: splitGraphemes, splitLineEndingBoundaries: splitLineEndings, strandedWords: islands.reduce((n, count) => n + count, 0),
      shortStrandedWords: islands.filter(count => count <= 3).reduce((n, count) => n + count, 0), islands});
  }
  return rows;
}

function aggregate(rows) {
  const sum = key => rows.reduce((n, row) => n + row[key], 0);
  return {changedParagraphs: rows.length, fragments: sum('fragments'), fragmentsPerChangedParagraph: rows.length ? sum('fragments') / rows.length : 0,
    fragmentsP95: quantile(rows.map(row => row.fragments), .95), fragmentsMax: Math.max(0, ...rows.map(row => row.fragments)),
    fragmentsInsideWords: sum('fragmentsInsideWords'), intentionalTypoFragmentsInsideWords: sum('intentionalTypoFragmentsInsideWords'), splitWordBoundaries: sum('splitWordBoundaries'), scatteredWords: sum('scatteredWords'),
    splitGraphemeBoundaries: sum('splitGraphemeBoundaries'), splitLineEndingBoundaries: sum('splitLineEndingBoundaries'), strandedWords: sum('strandedWords'), shortStrandedWords: sum('shortStrandedWords')};
}

export function calibrate(rows) {
  const eligible = rows.filter(row => row.corpus === 'documents' && row.words >= 8 && row.fragments > 1);
  const training = eligible.filter(row => parseInt(hash(row.id).slice(0, 8), 16) % 5 !== 0);
  const heldOut = eligible.filter(row => parseInt(hash(row.id).slice(0, 8), 16) % 5 === 0);
  function measure(samples, config) {
    let fragments = 0, stranded = 0, absorbed = 0, coarseParagraphs = 0;
    for (const row of samples) {
      const joined = row.islands.filter(count => count <= config.strandedWords);
      let count = row.fragments - joined.length;
      let consumed = joined.reduce((n, value) => n + value, 0);
      if (count > config.maxFragments || row.changedRatio >= config.rewriteRatio) {
        consumed = row.words - row.changedWords;
        count = 1;
        coarseParagraphs++;
      }
      fragments += count;
      absorbed += consumed;
      stranded += count === 1 ? 0 : row.islands.filter(value => value <= 3 && value > config.strandedWords).reduce((n, value) => n + value, 0);
    }
    return {paragraphs: samples.length, fragments, stranded, absorbed, coarseParagraphs};
  }
  const candidates = [];
  for (const maxFragments of [3, 4, 5, 6, 7, 8]) for (const rewriteRatio of [.45, .5, .55, .6, .65, .7, .75]) for (const strandedWords of [1, 2, 3]) {
    const config = {maxFragments, rewriteRatio, strandedWords};
    candidates.push({config, training: measure(training, config)});
  }
  const dimensions = ['fragments', 'stranded', 'absorbed'];
  const bounds = Object.fromEntries(dimensions.map(key => [key, [Math.min(...candidates.map(row => row.training[key])), Math.max(...candidates.map(row => row.training[key]))]]));
  for (const row of candidates) row.score = dimensions.reduce((sum, key) => {
    const [low, high] = bounds[key];
    return sum + Math.pow(high === low ? 0 : (row.training[key] - low) / (high - low), 2);
  }, 0);
  candidates.sort((a, b) => a.score - b.score || b.config.rewriteRatio - a.config.rewriteRatio || b.config.maxFragments - a.config.maxFragments || a.config.strandedWords - b.config.strandedWords);
  return {method: 'Deterministic 80/20 pair-hash split. Sweep 126 policies on real changed paragraph sides. Minimize equal-weight normalized squared regret in fragments, stranded equal words in islands of at most three words, and absorbed equal words. Ties preserve detail. The measured proxy applies short-island joining and paragraph coarsening to the AS64 word script; it is not a human preference study.',
    selected: candidates[0].config, training: candidates[0].training, heldOut: measure(heldOut, candidates[0].config), bounds,
    candidatePolicies: candidates.length, candidates, inputParagraphs: eligible.length, trainingPairs: [...new Set(training.map(row => row.id))].length,
    heldOutPairs: [...new Set(heldOut.map(row => row.id))].length};
}

export async function loadCorpus(manifestPath, corpusRoot, fetchMissing = false, historyRoot) {
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  assert.equal(new Set(manifest.pairs.map(pair => pair.id)).size, manifest.pairs.length, 'Revision IDs are unique');
  assert.ok(new Set(manifest.pairs.filter(pair => pair.corpus === 'code').map(pair => pair.language)).size >= 5, 'Code corpus spans five languages');
  assert.ok(manifest.pairs.some(pair => pair.repository === 'jackskip22/claude' && pair.corpus === 'documents'), 'Include the repository Markdown history');
  assert.ok(manifest.pairs.some(pair => pair.repository === 'jackskip22/claude' && pair.corpus === 'code' && pair.language === 'javascript'), 'Include the repository JavaScript history');
  const snapshots = new Map();
  for (const pair of manifest.pairs) for (const side of ['before', 'after']) {
    const record = pair[side];
    if (snapshots.has(record.sha256)) continue;
    const file = join(corpusRoot, record.file);
    let bytes;
    try { bytes = await readFile(file); }
    catch (error) {
      if (!fetchMissing) throw new Error('Missing revision snapshot ' + record.identity + '; use --fetch and --history-root for private Git history.', {cause: error});
      if (pair.repository === 'jackskip22/claude') {
        if (!historyRoot) throw new Error('Private revisions require --history-root or pre-fetched, hash-verified blobs.');
        bytes = execFileSync('git', ['-C', resolve(historyRoot), 'show', record.identity], {maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
      } else {
        bytes = execFileSync('curl', ['-fsSL', '--max-time', '45', '--retry', '2', record.url], {maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']});
        if (pair.source === 'wikipedia') {
          const page = Object.values(JSON.parse(bytes).query.pages)[0];
          bytes = Buffer.from(page.revisions[0].slots.main['*'], 'utf8');
        }
      }
      assert.equal(hash(bytes), record.sha256, record.identity + ': fetched revision identity');
      await mkdir(dirname(file), {recursive: true});
      await writeFile(file, bytes);
    }
    assert.equal(hash(bytes), record.sha256, record.identity + ': snapshot identity');
    assert.equal(bytes.length, record.bytes);
    const text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    assert.equal(text.length, record.utf16);
    snapshots.set(record.sha256, text);
  }
  return {manifest, pairs: manifest.pairs.map(pair => ({...pair, beforeText: snapshots.get(pair.before.sha256), afterText: snapshots.get(pair.after.sha256)}))};
}

export function representativeCases(pairs, engine) {
  const chosen = [
    ['own-docs-rapier-md-1', 'Rapier document revision'],
    ['own-docs-architecture-md-2', 'Architecture paragraph revision'],
    ['own-docs-paint-architecture-md-1', 'Painting documentation'],
    ['rust-lang-book-English-3', 'Rust book prose and wrapping'],
    ['microsoft-TypeScript-Website-English-2', 'A handbook with code blocks'],
    ['mdn-content-English-1', 'MDN documentation edit'],
    ['vuejs-docs-English-3', 'Vue documentation edit'],
    ['nodejs-node-English-3', 'Node documentation formatting'],
    ['wikipedia-ja-1', 'Japanese document revision'],
    ['wikipedia-zh-1', 'Chinese document revision'],
    ['wikipedia-th-1', 'Thai document revision'],
    ['wikipedia-ar-1', 'Arabic document revision'],
    ['wikipedia-he-1', 'Hebrew document revision'],
    ['python-cpython-python-2', 'Python fraction formatting'],
    ['golang-go-go-1', 'Go JSON decoder'],
    ['rust-lang-rust-rust-2', 'Rust integer square root'],
    ['torvalds-linux-c-3', 'C string formatting'],
    ['openjdk-jdk-java-3', 'Java array list'],
    ['microsoft-TypeScript-typescript-3', 'TypeScript scanner'],
    ['own-repo-agent-structure-mjs-1', 'Rapier JavaScript structure reader'],
  ];
  return chosen.map(([id, title]) => {
    const pair = pairs.find(value => value.id === id);
    assert.ok(pair, 'Representative case exists: ' + id);
    const patch = engine.structuredPatch('before', 'after', pair.beforeText, pair.afterText, '', '', {context: 3, maxEditLength: 20000});
    assert.ok(patch?.hunks.length);
    const hunk = [...patch.hunks].sort((a, b) => b.lines.filter(line => line[0] === '+' || line[0] === '-').length - a.lines.filter(line => line[0] === '+' || line[0] === '-').length)[0];
    const data = {id, title, docKind: pair.docKind, language: pair.language, provenance: {source: pair.source, repository: pair.repository, path: pair.path, description: pair.description}};
    for (const [side, start, count] of [['before', hunk.oldStart, hunk.oldLines], ['after', hunk.newStart, hunk.newLines]]) {
      const source = pair[side + 'Text'], lines = source.match(/[^\n]*\n|[^\n]+$/g) || [];
      const line = Math.max(0, start - 1);
      let from = lines.slice(0, line).join('').length;
      let to = from + lines.slice(line, line + count).join('').length;
      if (id === 'rust-lang-book-English-3') {
        const closingFence = /^`{3,}[ \t]*\r?\n(?:[ \t]*\r?\n)*/.exec(source.slice(from, to));
        assert.ok(closingFence, 'Pinned Rust prose context begins after a closing fence');
        from += closingFence[0].length;
        const paragraphEnd = source.indexOf('\n\n', to);
        to = paragraphEnd < 0 ? source.length : paragraphEnd + 1;
        data.provenance.excerptSelection = 'Complete prose paragraphs after the original closing fence';
      } else if (id === 'python-cpython-python-2') {
        const literal = source.lastIndexOf('re.compile(r"""', from);
        assert.ok(literal >= 0, 'Pinned Python context includes its original raw-string opener');
        from = source.lastIndexOf('\n', literal) + 1;
        data.provenance.excerptSelection = 'Complete original regex assignment and multiline literal';
      } else if (id === 'own-repo-agent-structure-mjs-1') {
        const declaration = source.lastIndexOf('\nexport function ', from);
        assert.ok(declaration >= 0, 'Pinned JavaScript context includes its original function declaration');
        from = declaration + 1;
        data.provenance.excerptSelection = 'Complete original exported function declaration';
      }
      data[side] = source.slice(from, to);
      data.provenance[side] = {...pair[side], from, to, excerptSha256: hash(Buffer.from(data[side], 'utf8'))};
    }
    return data;
  });
}

export function calibrateReading(pairs, engine, grammar, baseline) {
  const cases = [];
  for (const pair of pairs.filter(pair => pair.corpus === 'documents')) {
    const options = {docKind: pair.docKind, language: pair.language};
    const result = engine.compare(pair.beforeText, pair.afterText, {...options,
      structure: {before: grammar(pair.beforeText, options), after: grammar(pair.afterText, options)}});
    function visit(regions) {
      for (const region of regions) {
        if (region.children?.length) { visit(region.children); continue; }
        if (!region.before || !region.after || !['edit', 'replace'].includes(region.change) || ['grapheme', 'line', 'token'].includes(region.granularity)) continue;
        if (!['paragraph', 'text', 'heading', 'html_block', 'footnote'].includes(region.kind)) continue;
        const before = region.before.text, after = region.after.text;
        const projection = projectParts(baseline.diffWordsWithSpace(before, after), before, after);
        const rows = [...readability(before, projection.before), ...readability(after, projection.after)];
        if (!rows.some(row => row.words >= 8 && row.fragments > 1)) continue;
        const tokenRanges = text => [...words.segment(text)].filter(segment => segment.isWordLike).map(segment => [segment.index, segment.index + segment.segment.length]);
        cases.push({id: pair.id + ':' + region.before.from + ':' + region.after.from, pairId: pair.id, kind: region.kind,
          beforeFrom: region.before.from, beforeTo: region.before.to, afterFrom: region.after.from, afterTo: region.after.to,
          before, after, options, projection, tokens: {before: tokenRanges(before), after: tokenRanges(after)},
          structure: {before: grammar(before, options), after: grammar(after, options)},
          heldOut: parseInt(hash(pair.id).slice(0, 8), 16) % 5 === 0});
      }
    }
    visit(result.regions);
  }
  const measured = [];
  for (const maxFragments of [3, 4, 5, 6, 7, 8]) for (const rewriteRatio of [.45, .5, .55, .6, .65, .7, .75]) for (const strandedWords of [1, 2, 3]) {
    const config = {maxFragments, rewriteRatio, strandedWords};
    const empty = () => ({cases: 0, changedParagraphs: 0, fragments: 0, stranded: 0, absorbed: 0});
    const training = empty(), heldOut = empty();
    for (const item of cases) {
      const output = engine.compare(item.before, item.after, {...item.options, thresholds: config, structure: structuredClone(item.structure)});
      const projection = projectRegions(output, item.before, item.after), measure = item.heldOut ? heldOut : training;
      const rows = [...readability(item.before, projection.before), ...readability(item.after, projection.after)];
      measure.cases++; measure.changedParagraphs += rows.length;
      measure.fragments += rows.reduce((n, row) => n + row.fragments, 0);
      measure.stranded += rows.reduce((n, row) => n + row.shortStrandedWords, 0);
      for (const side of ['before', 'after']) for (const [from, to] of item.tokens[side]) {
        if (projection[side].some(span => span[0] < to && span[1] > from) && !item.projection[side].some(span => span[0] < to && span[1] > from)) measure.absorbed++;
      }
    }
    measured.push({config, training, heldOut});
  }
  const dimensions = ['fragments', 'stranded', 'absorbed'];
  const bounds = Object.fromEntries(dimensions.map(key => [key, [Math.min(...measured.map(row => row.training[key])), Math.max(...measured.map(row => row.training[key]))]]));
  for (const row of measured) row.score = dimensions.reduce((n, key) => { const [low, high] = bounds[key]; return n + Math.pow(high === low ? 0 : (row.training[key] - low) / (high - low), 2); }, 0);
  measured.sort((a, b) => a.score - b.score || b.config.rewriteRatio - a.config.rewriteRatio || b.config.maxFragments - a.config.maxFragments || a.config.strandedWords - b.config.strandedWords);
  return {method: 'Actual comparison core and production grammar on exact changed prose-region excerpts from the fetched corpus. Each source pair belongs wholly to the same deterministic 80/20 pair-hash cohort. Sweep 126 policies; every output reconstructs both excerpts. Minimize equal-weight normalized squared regret in fragment count, short stranded words, and equal words absorbed relative to the AS64 word script. Ties preserve detail. This measures display structure; it is not a human preference study.',
    caseCount: cases.length, trainingPairs: [...new Set(cases.filter(item => !item.heldOut).map(item => item.pairId))].length,
    heldOutPairs: [...new Set(cases.filter(item => item.heldOut).map(item => item.pairId))].length, best: measured[0],
    defaultPolicy: measured.find(row => row.config.maxFragments === 6 && row.config.rewriteRatio === .75 && row.config.strandedWords === 3), bounds,
    candidates: measured, cases: cases.map(({id, pairId, kind, beforeFrom, beforeTo, afterFrom, afterTo, heldOut}) => ({id, pairId, kind, beforeFrom, beforeTo, afterFrom, afterTo, heldOut}))};
}

async function main() {
  const options = args(process.argv.slice(2));
  for (const required of ['manifest', 'corpus', 'as64', 'jsdiff', 'out']) if (!options[required]) throw new Error('Required: --' + required);
  const {manifest, pairs} = await loadCorpus(resolve(options.manifest), resolve(options.corpus), options.fetch, options['history-root']);
  const baselineModule = await import(pathToFileURL(resolve(options.as64)).href);
  const reference = await import(pathToFileURL(resolve(options.jsdiff)).href);
  const baseline = baselineModule.createDiff();
  const candidatePath = resolve(options.candidate || join(dirname(SELF), '../agent/diff.mjs'));
  const structurePath = resolve(options.structure || join(dirname(SELF), '../agent/diff-structure-server.mjs'));
  const candidate = options['baseline-only'] ? null : await import(pathToFileURL(candidatePath).href);
  const grammar = candidate ? await import(pathToFileURL(structurePath).href) : null;
  const implementations = [['jsdiff', reference], ['AS64', baseline], ...(options.worker ? [['AS64-word-script', baseline]] : []), ...(candidate ? [['AS79', candidate.createDiff()]] : [])];
  const workers = options.worker ? new Map(await Promise.all([['jsdiff', reference], ['AS64', baseline]].map(async ([name, engine]) => [name, await compareWorker(resolve(options.worker), engine)]))) : new Map();
  const results = [], allRows = [], failures = [], wordProjections = new Map(), displayProjections = new Map();
  for (const pair of pairs) for (const [name, engine] of implementations) {
    const start = performance.now();
    try {
      const input = {docKind: pair.docKind, language: pair.language};
      let output, projection;
      if (name === 'AS79') {
        const structure = {before: grammar.diffStructure(pair.beforeText, input), after: grammar.diffStructure(pair.afterText, input)};
        output = engine.compare(pair.beforeText, pair.afterText, {...input, structure});
        projection = projectRegions(output, pair.beforeText, pair.afterText);
      } else if (workers.has(name)) {
        output = {};
        projection = workers.get(name)(pair.beforeText, pair.afterText);
      } else {
        output = engine.diffWordsWithSpace(pair.beforeText, pair.afterText, {timeout: 10000});
        projection = projectParts(output, pair.beforeText, pair.afterText);
      }
      const elapsedMs = performance.now() - start;
      if (name === 'AS79') {
        const structure = {before: grammar.diffStructure(pair.beforeText, input), after: grammar.diffStructure(pair.afterText, input)};
        const repeated = engine.compare(pair.beforeText, pair.afterText, {...input, structure});
        projectRegions(repeated, pair.beforeText, pair.afterText);
        assert.equal(JSON.stringify(repeated.regions), JSON.stringify(output.regions), 'Repeated comparison preserves source ranges, move identities and display components');
        assert.equal(repeated.bounded, output.bounded, 'Repeated comparison preserves bounded completion');
      }
      if (name === 'AS64-word-script' || name === 'AS64' && !options.worker) wordProjections.set(pair.id, projection);
      const rows = ['before', 'after'].flatMap(side => readability(pair[side + 'Text'], projection[side], projection[side === 'before' ? 'typoBefore' : 'typoAfter']).map(row => ({...row, id: pair.id, side, corpus: pair.corpus, engine: name})));
      allRows.push(...rows);
      if (!displayProjections.has(pair.id)) displayProjections.set(pair.id, new Map());
      displayProjections.get(pair.id).set(name, projection);
      const record = {id: pair.id, corpus: pair.corpus, language: pair.language, engine: name, exact: true, elapsedMs,
        bounded: !!output.bounded, ...aggregate(rows), formattingRuns: projection.formatBefore.length + projection.formatAfter.length,
        formattingUtf16: [...projection.formatBefore, ...projection.formatAfter].reduce((n, span) => n + span[1] - span[0], 0), absorbedEqualWords: null,
        projectionSha256: hash(JSON.stringify(projection))};
      results.push(record);
      process.stderr.write(JSON.stringify({id: pair.id, engine: name, exact: true, fragments: record.fragments, elapsedMs: +elapsedMs.toFixed(3)}) + '\n');
    } catch (error) {
      const failure = {id: pair.id, engine: name, exact: false, error: String(error?.stack || error)};
      failures.push(failure);
      process.stderr.write(JSON.stringify(failure) + '\n');
    }
  }
  for (const pair of pairs) {
    const reference = wordProjections.get(pair.id);
    if (!reference) continue;
    const equalWords = Object.fromEntries(['before', 'after'].map(side => [side,
      [...words.segment(pair[side + 'Text'])].filter(segment => segment.isWordLike)
        .map(segment => [segment.index, segment.index + segment.segment.length])
        .filter(([from, to]) => !reference[side].some(span => span[0] < to && span[1] > from))]));
    for (const [name, projection] of displayProjections.get(pair.id) || []) {
      const record = results.find(row => row.id === pair.id && row.engine === name);
      record.equalWordPopulation = equalWords.before.length + equalWords.after.length;
      record.absorbedEqualWords = ['before', 'after'].reduce((count, side) => count + equalWords[side]
        .filter(([from, to]) => projection[side].some(span => span[0] < to && span[1] > from)).length, 0);
      record.preservedEqualWords = record.equalWordPopulation - record.absorbedEqualWords;
    }
  }
  const summaries = [];
  for (const [engine] of implementations) for (const corpus of ['documents', 'code']) {
    const selected = allRows.filter(row => row.engine === engine && row.corpus === corpus);
    const timings = results.filter(row => row.engine === engine && row.corpus === corpus);
    const population = new Set(allRows.filter(row => row.corpus === corpus && row.engine !== 'AS64-word-script')
      .map(row => [row.id, row.side, row.from, row.to].join(':'))).size;
    summaries.push({engine, corpus, completedPairs: timings.length, ...aggregate(selected),
      unionChangedParagraphs: population, fragmentsPerUnionParagraph: population ? selected.reduce((count, row) => count + row.fragments, 0) / population : 0, formattingRuns: timings.reduce((n, row) => n + row.formattingRuns, 0),
      formattingUtf16: timings.reduce((n, row) => n + row.formattingUtf16, 0), equalWordPopulation: timings.reduce((n, row) => n + (row.equalWordPopulation || 0), 0),
      absorbedEqualWords: timings.reduce((n, row) => n + (row.absorbedEqualWords || 0), 0),
      preservedEqualWords: timings.reduce((n, row) => n + (row.preservedEqualWords || 0), 0),
      totalMs: timings.reduce((n, row) => n + row.elapsedMs, 0)});
  }
  const modulePaths = {proof: SELF, as64: resolve(options.as64), jsdiff: resolve(options.jsdiff), ...(options.worker ? {worker: resolve(options.worker)} : {}),
    ...(candidate ? {candidate: candidatePath, structure: structurePath, structureCore: resolve(dirname(SELF), '../agent/diff-structure.mjs'),
      structureParser: resolve(dirname(SELF), '../agent/structure.mjs'), markdown: resolve(dirname(SELF), '../agent/markdown.mjs'),
      markdownServer: resolve(dirname(SELF), '../agent/markdown-server.mjs'), codeTokens: resolve(dirname(SELF), '../editor/code-tokens.mjs')} : {})};
  const receipt = {schema: 1, ok: failures.length === 0, createdAt: new Date().toISOString(), node: process.version, icu: process.versions.icu,
    manifestSha256: hash(await readFile(options.manifest)), pairCount: pairs.length, documents: pairs.filter(pair => pair.corpus === 'documents').length,
    code: pairs.filter(pair => pair.corpus === 'code').length, languages: [...new Set(pairs.filter(pair => pair.corpus === 'code').map(pair => pair.language))].sort(),
    modules: Object.fromEntries(await Promise.all(Object.entries(modulePaths).map(async ([key, path]) => [key, {path, sha256: hash(await readFile(path))}]))),
    metrics: {baseline: options.worker ? 'Actual AS64 Compare Worker with jsdiff and AS64 public APIs, exact mode, three context lines, 20000 edit limit. The additional AS64-word-script column is used for calibration. AS79 uses display parts with the production grammar adapter.' : 'Public diffWordsWithSpace components with exact whitespace, 10-second cooperative deadline. AS79 uses display parts with the production grammar adapter.',
      paragraphs: 'Both source sides, nonempty spans separated by blank lines. Fragment = maximal changed run within that paragraph; quiet formatting is counted separately. changedParagraphs is each engine\'s own nonzero population, so those means have different denominators. unionChangedParagraphs is the fixed union across the three display engines, excluding the AS64 raw calibration script; fragmentsPerUnionParagraph uses that common denominator.',
      absorbedEqualWords: 'Counted over both complete source sides. equalWordPopulation contains Intl.Segmenter words untouched by the raw AS64 word script. absorbedEqualWords counts members subsequently covered by substantive display highlights; preservedEqualWords is the remainder. This is relative to that script, not a unique semantic minimum.',
      fragmentsInsideWords: 'Changed runs whose start or end is strictly inside an Intl.Segmenter word. An isolated grapheme typo may intentionally contribute one; scatteredWords distinguishes multiple separated runs in one word.',
      intentionalTypoFragmentsInsideWords: 'Inside-word fragments from AS79 regions explicitly marked granularity:grapheme. Other inside-word fragments remain visible in the total.',
      formattingUtf16: 'Extent of quiet formatting parts on both sources, including unchanged context carried by that part; this is not a minimal edited-byte count.',
      splitGraphemeBoundaries: 'Changed boundaries inside grapheme clusters, with CRLF boundaries reported separately because the baseline view displays line terminators separately.',
      determinism: 'Every AS79 case repeats with freshly constructed grammar evidence; all source ranges, move identities, display components and bounded status must agree.',
      strandedWords: 'Complete equal words in islands bounded by changes in one paragraph; shortStrandedWords counts islands of at most three words.',
      timing: 'Includes comparison structure construction and source projection; excludes readability measurement. Shared-host Node timing, without CPU throttling.'},
    acquisitionErrors: manifest.errors, summaries, results, failures, paragraphRows: allRows,
    calibration: options.calibrate ? calibrate(allRows.filter(row => row.engine === (options.worker ? 'AS64-word-script' : 'AS64'))) : undefined,
    productionCalibration: options['production-calibration'] && candidate ? calibrateReading(pairs, candidate.createDiff(), grammar.diffStructure, baseline) : undefined};
  await mkdir(dirname(resolve(options.out)), {recursive: true});
  await writeFile(resolve(options.out), JSON.stringify(receipt, null, 2) + '\n');
  if (options.boards) {
    await mkdir(dirname(resolve(options.boards)), {recursive: true});
    await writeFile(resolve(options.boards), JSON.stringify({schema: 1, scope: 'Twenty exact excerpts of the pinned real revisions, selected for manual comparison-view boards. These source bytes are never committed.',
      cases: representativeCases(pairs, baseline)}, null, 2) + '\n');
  }
  process.stdout.write(JSON.stringify({ok: receipt.ok, pairs: pairs.length, failures: failures.length, summaries, calibration: receipt.calibration?.selected}) + '\n');
  if (failures.length) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) await main();
