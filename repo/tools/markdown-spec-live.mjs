// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {frontmatterEngine} from './witnesses/_frontmatter-engine.mjs';
import {createMarkdownRenderEngine} from './witnesses/_markdown-render-engine.mjs';
import {productionParser, normalizeOutput} from './witnesses/_markdown-standard-lib.mjs';
import {documentMeaning} from './witnesses/_markdown-standard-profile.mjs';

const SOURCES = Object.freeze([
  {id: 'commonmark-0.31.2', url: 'https://spec.commonmark.org/0.31.2/spec.json', count: 652},
  {id: 'gfm-0.29.0.gfm.13', url: 'https://raw.githubusercontent.com/github/cmark-gfm/0.29.0.gfm.13/test/spec.txt', count: 672},
]);
const digest = data => createHash('sha256').update(data).digest('hex');

async function download(url) {
  const response = await fetch(url, {signal: AbortSignal.timeout(45000)});
  if (!response.ok) throw new Error('Upstream ' + response.status + ': ' + url);
  return Buffer.from(await response.arrayBuffer());
}

export function readGfmExamples(source) {
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const rows = [];
  let section = '';
  for (let at = 0; at < lines.length; at++) {
    const heading = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(lines[at]);
    if (heading) section = heading[2];
    const open = /^(\x60{10,}) example(?:[ \t].*)?$/.exec(lines[at]);
    if (!open) continue;
    const fence = open[1];
    const markdown = [], html = [];
    at++;
    while (at < lines.length && lines[at] !== '.') markdown.push(lines[at++]);
    assert(at < lines.length, 'GFM example missing separator: ' + (rows.length + 1));
    at++;
    while (at < lines.length && lines[at] !== fence) html.push(lines[at++]);
    assert(at < lines.length, 'GFM example missing closing fence: ' + (rows.length + 1));
    rows.push({example: rows.length + 1, section,
      markdown: (markdown.join('\n') + '\n').replaceAll('→', '\t'),
      html: (html.join('\n') + '\n').replaceAll('→', '\t')});
  }
  return rows;
}

async function examples() {
  const fetched = [];
  for (const source of SOURCES) {
    const bytes = await download(source.url), text = bytes.toString('utf8');
    const rows = source.id.startsWith('gfm') ? readGfmExamples(text) : JSON.parse(text);
    assert.equal(rows.length, source.count, source.id + ': unexpected upstream example count');
    for (const [at, row] of rows.entries()) {
      assert.equal(row.example, at + 1, source.id + ': example order');
      assert.equal(typeof row.markdown, 'string');
      assert.equal(typeof row.html, 'string');
      assert.equal(typeof row.section, 'string');
    }
    fetched.push({id: source.id, url: source.url, sha256: digest(bytes), rows});
  }
  const dir = new URL('../kit/conformance/', import.meta.url), files = (await readdir(dir))
    .filter(name => /^\d+.*\.md$/.test(name)).sort();
  const documents = await Promise.all(files.map(async name => ({example: name, section: 'Rapier conformance',
    markdown: (await readFile(new URL(name, dir))).toString('utf8')})));
  fetched.push({id: 'kit-conformance', url: null, sha256: null, rows: documents});
  return fetched;
}

function lineStarts(source) {
  const offsets = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) offsets.push(match.index + match[0].length);
  return offsets;
}

function paragraphKeystroke(parser, source) {
  const offsets = lineStarts(source), tokens = parser.parse(source, {});
  for (const token of tokens) {
    if (token.type !== 'paragraph_open' || !Array.isArray(token.map)) continue;
    const start = offsets[token.map[0]] ?? source.length;
    const end = offsets[token.map[1]] ?? source.length;
    const matched = /[\p{L}\p{N}]/u.exec(source.slice(start, end));
    if (!matched) continue;
    const pos = start + matched.index + matched[0].length;
    return {pos, start, end, inserted: 'x', expected: source.slice(0, pos) + 'x' + source.slice(pos)};
  }
  return null;
}

function variants(source) {
  const eol = source.replace(/\r\n|\r|\n/g, '\r\n');
  const trail = source.replace(/\r\n|\r|\n/, match => '  ' + match);
  const noFinal = source.replace(/(?:\r\n|\r|\n)$/, '');
  return [
    ['original', source],
    ['crlf', eol],
    ['bom', '\ufeff' + source],
    ['tabs', source + '\t'],
    ['trailing-spaces', trail],
    ['no-final-newline', noFinal],
    ['combined', '\ufeff' + noFinal.replace(/\r\n|\r|\n/g, '\r\n') + '  \t'],
  ];
}

async function testBytes(engine, parser, source) {
  const opened = Buffer.from(source, 'utf8');
  const record = await vm.runInContext('RapierTextCodec', engine.context).readDocumentRecord(new Blob([opened]));
  engine.open(record.text);
  const save = () => Buffer.concat([
    record.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0),
    Buffer.from(engine.saveProjection(), 'utf8'),
  ]);
  const unchanged = save().equals(opened);
  const edit = paragraphKeystroke(parser, record.text);
  if (!edit) return {unchanged, edited: null};
  engine.edit(edit.pos, '', edit.inserted);
  const admitted = await engine.commit();
  const expected = Buffer.concat([
    record.bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0),
    Buffer.from(edit.expected, 'utf8'),
  ]);
  const after = save();
  const edited = admitted && after.equals(expected) &&
    engine.saveProjection().slice(0, edit.start) === record.text.slice(0, edit.start) &&
    engine.saveProjection().slice(edit.end + edit.inserted.length) === record.text.slice(edit.end);
  return {unchanged, edited, ...(!edited ? {
    expectedHash: digest(expected), actualHash: digest(after), pos: edit.pos,
  } : {})};
}

function normalMeaning(engine, html, sanitized = false) {
  const document = documentMeaning(engine, html, {sanitized});
  return JSON.stringify({html: normalizeOutput(document.html), code: document.code});
}

async function measure() {
  const suites = await examples(), parser = productionParser(), sourceEngine = frontmatterEngine();
  const renderer = createMarkdownRenderEngine(), result = [];
  try {
    for (const suite of suites) {
      const failures = [], categories = new Map();
      const count = {examples: suite.rows.length, sourceCases: 0, unchanged: 0, edited: 0,
        editApplicable: 0, kitRaw: 0, kitMeaning: 0, parserRaw: 0};
      for (const row of suite.rows) {
        for (const [variant, text] of variants(row.markdown)) {
          count.sourceCases++;
          try {
            const result = await testBytes(sourceEngine, parser, text);
            if (result.unchanged) count.unchanged++;
            else failures.push({example: row.example, section: row.section, variant, kind: 'unchanged-bytes',
              expectedHash: digest(Buffer.from(text))});
            if (result.edited !== null) {
              count.editApplicable++;
              if (result.edited) count.edited++;
              else failures.push({example: row.example, section: row.section, variant, kind: 'edited-bytes', ...result});
            }
          } catch (error) { failures.push({example: row.example, section: row.section, variant,
            kind: 'source-exception', error: String(error.stack || error)}); }
        }
        if (!('html' in row)) continue;
        try {
          const expected = normalizeOutput(row.html);
          const parsed = parser.render(row.markdown);
          const raw = renderer.parse(row.markdown);
          const rendered = renderer.semantic(row.markdown);
          const parserPass = normalizeOutput(parsed) === expected;
          const rawPass = normalizeOutput(raw) === expected;
          const meaningPass = normalMeaning(renderer, rendered, true) === normalMeaning(renderer, row.html);
          if (parserPass) count.parserRaw++;
          if (rawPass) count.kitRaw++;
          if (meaningPass) count.kitMeaning++;
          if (!rawPass || !meaningPass || !parserPass) failures.push({example: row.example, section: row.section,
            kind: 'render', parserPass, rawPass, meaningPass, expected: row.html, actual: rendered,
            parser: parsed, raw});
        } catch (error) { failures.push({example: row.example, section: row.section, kind: 'render-exception',
          error: String(error.stack || error)}); }
      }
      for (const row of failures) {
        const key = row.kind + ' / ' + row.section;
        categories.set(key, (categories.get(key) || 0) + 1);
      }
      const summary = {id: suite.id, url: suite.url, upstreamSha256: suite.sha256, count,
        differences: [...categories.entries()].map(([category, cases]) => ({category, cases})), failures};
      result.push(summary);
      const rendered = suite.rows.some(row => 'html' in row);
      console.log(suite.id + ': unedited ' + count.unchanged + '/' + count.sourceCases +
        ', keystroke ' + count.edited + '/' + count.editApplicable +
        (rendered ? ', kit raw ' + count.kitRaw + '/' + count.examples +
        ', kit meaning ' + count.kitMeaning + '/' + count.examples +
        ', parser raw ' + count.parserRaw + '/' + count.examples : ', rendering n/a') +
        ', findings ' + failures.length);
    }
  } finally { renderer.close(); }
  return {schema: 1, node: process.version, suites: result};
}

const args = process.argv.slice(2);
if (args.length !== 0 && !(args.length === 2 && args[0] === '--receipt')) {
  console.error('Usage: node tools/markdown-spec-live.mjs [--receipt file.json]');
  process.exitCode = 2;
} else {
  try {
    const receipt = await measure();
    if (args.length) await writeFile(resolve(args[1]), JSON.stringify(receipt, null, 2) + '\n');
    if (receipt.suites.some(suite => suite.failures.length)) process.exitCode = 1;
  } catch (error) { console.error(error.stack || error); process.exitCode = 1; }
}
