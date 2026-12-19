// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import markdownit from '../agent/vendor/markdownit.mjs';
import {rapierMarkdown} from '../kit/markdown-it.mjs';
import {projectMarkdown, projectionMatches} from '../kit/parsed.mjs';
import {splitOpeningFrontmatter} from '../spec/frontmatter.mjs';
import {markdownProfileCases} from './corpus/markdown-gen.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {installMarkdownLayout} from '../layout/markdown.mjs';

const grammar = {id: 'self-contained-markdown-test', options: {html: true, linkify: false}, plugins: ['rapierMarkdown']};
function parse(source, revision = 1) {
  const parser = markdownit(grammar.options).use(rapierMarkdown);
  parser.core.ruler.disable('strip_references');
  const {body, bodyOffset} = splitOpeningFrontmatter(source), env = {};
  return {source, revision, grammar, bodyOffset, tokens: parser.parse(body, env), env, complete: true};
}
const walk = tokens => tokens.flatMap(token => [token, ...walk(token.children || [])]);
const current = parsed => ({source: parsed.source, revision: parsed.revision, grammar: parsed.grammar});

test('one parse produces detached, frozen JSON preserving references, pictures and typography', () => {
  const source = '# Plan <!--md-layout:v1 align=right-->\n\n' +
    '<span style="color:#123456">Exact</span> ![A][pic]\n\n[pic]: /a.png "Title"\n';
  const parsed = parse(source), before = JSON.stringify(parsed), projection = projectMarkdown(parsed);
  assert.equal(JSON.stringify(parsed), before);
  assert.deepEqual(JSON.parse(JSON.stringify(projection)), projection);
  assert.deepEqual(projection.tokens[0].attrs, [['data-md-align', 'right']]);
  const picture = walk(projection.tokens).find(token => token.type === 'image');
  assert.equal(picture.meta.mdImage.reference, 'PIC');
  assert.deepEqual(projection.definitions.references.PIC, {href: '/a.png', title: 'Title'});
  assert.equal(walk(projection.tokens).find(token => token.type === 'rapier_typography_open').meta.typography.style.color, '#123456');
  assert.throws(() => { picture.attrs[0][1] = '/changed'; }, TypeError);
  assert.throws(() => { projection.grammar.options.html = false; }, TypeError);
  const original = walk(parsed.tokens).find(token => token.type === 'image');
  original.attrs[0][1] = '/later-render';
  assert.equal(picture.attrs[0][1], '/a.png');
  assert.equal(parsed.source, source);
});

test('block spans use original UTF-16 with BOM, front matter, CRLF, CR, astral text and NUL', () => {
  for (const eol of ['\r\n', '\r', '\n']) {
    const source = '\uFEFF---' + eol + 'title: old' + eol + '---' + eol +
      '# A 😁' + eol + eol + '```text' + eol + 'kept\0 text' + eol + '```' + eol;
    const parsed = parse(source), projection = projectMarkdown(parsed);
    const heading = projection.tokens.find(token => token.type === 'heading_open');
    assert.equal(source.slice(heading.span.start, heading.span.end), '# A 😁' + eol);
    const fence = projection.tokens.find(token => token.type === 'fence');
    assert.equal(source.slice(fence.span.start, fence.span.end), '```text' + eol + 'kept\0 text' + eol + '```' + eol);
    assert.equal(fence.content, 'kept\ufffd text\n');
    assert.deepEqual(projection.frontmatter, {start: 0, end: parsed.bodyOffset, unit: 'utf16'});
    assert.equal(projection.source.chars, source.length);
    assert.equal(projection.source.hash.value, createHash('sha256').update(Buffer.from(source, 'utf16le')).digest('hex'));
    assert.equal(projectionMatches(projection, current(parsed)), true);
  }
});

test('a changed revision, source or grammar cannot reuse a binding', () => {
  const parsed = parse('word\r\n', 'r7'), projection = projectMarkdown(parsed), held = current(parsed);
  assert.equal(projectionMatches(projection, held), true);
  assert.equal(projectionMatches(projection, {...held, revision: 'r8'}), false);
  assert.equal(projectionMatches(projection, {...held, source: 'word\n'}), false);
  assert.equal(projectionMatches(projection, {...held, source: 'wOrd\r\n'}), false);
  assert.equal(projectionMatches(projection, {...held, grammar: {...grammar, options: {...grammar.options, html: false}}}), false);
  assert.equal(projectionMatches(projection, {...held, grammar: {plugins: grammar.plugins, options: {linkify: false, html: true}, id: grammar.id}}), true);
  assert.equal(projectionMatches(JSON.parse(JSON.stringify(projection)), held), true);
});

test('recorded layout targets use original-source offsets after front matter and CRLF normalization', () => {
  const source = '\uFEFF---\r\ntitle: Exact\r\n---\r\nFirst.\r\n\r\n' +
    'Words 😁. <!--md-layout:v1 align=right-->\r\n\r\n' +
    '```html\r\n<p>Object</p>\r\n```\r\n<!--md-layout:v1 width=50%-->\r\n';
  const parser = installMarkdownLayout(productionParser()), env = {};
  const {body, bodyOffset} = splitOpeningFrontmatter(source), tokens = parser.parse(body, env), before = JSON.stringify(tokens);
  const projection = projectMarkdown({source, revision: 3, grammar: {id: 'layout-test', options: parser.options}, bodyOffset, tokens, env, complete: true});
  const targets = walk(projection.tokens).map(token => token.meta?.mdLayoutSource).filter(target => target?.marker);
  assert.equal(targets.length, 2);
  for (const target of targets) {
    assert.equal(target.unit, 'utf16');
    assert.equal(target.marker.unit, 'utf16');
    assert.equal(source.slice(target.marker.start, target.marker.end), target.marker.text);
    assert.equal(target.insert, target.marker.end);
    assert.ok(target.start >= bodyOffset && target.end <= source.length);
  }
  assert.equal(source.slice(targets[0].start, targets[0].end), 'Words 😁. <!--md-layout:v1 align=right-->');
  assert.equal(source.slice(targets[1].start, targets[1].end), '```html\r\n<p>Object</p>\r\n```\r\n<!--md-layout:v1 width=50%-->\r\n');
  assert.equal(JSON.stringify(tokens), before);
});

test('hashes distinguish isolated surrogate code units that UTF-8 would replace', () => {
  const a = projectMarkdown(parse('a\ud800b')), b = projectMarkdown(parse('a\ud801b'));
  assert.equal(Buffer.from('a\ud800b').toString('hex'), Buffer.from('a\ud801b').toString('hex'));
  assert.notEqual(a.source.hash.value, b.source.hash.value);
  assert.equal(projectionMatches(a, current(parse('a\ud801b'))), false);
});

test('inline and generated spans stay explicitly unknown rather than guessing delimiters', () => {
  const projection = projectMarkdown(parse('> - **one** [two](/url)\n>   continuation\n\n'));
  const flat = walk(projection.tokens), inline = flat.filter(token => !token.block);
  assert.ok(inline.length > 2);
  assert.ok(inline.every(token => token.span === null));
  assert.equal(projection.coverage.spans, 'partial');
  assert.equal(projection.omissions.find(row => row.reason === 'inline-range-not-retained').count, inline.length);
  assert.equal(projection.coverage.tokenCount, flat.length);
  const quote = flat.find(token => token.type === 'blockquote_open');
  assert.deepEqual(quote.span, {start: 0, end: '> - **one** [two](/url)\n>   continuation\n'.length, unit: 'utf16', scope: 'lines'});
});

test('non-JSON metadata is omitted explicitly, without invoking accessors or retaining shared objects', () => {
  const parsed = parse('words\n'), meta = {label: 'kept', callback() {}, array: []};
  meta.self = meta;
  Object.defineProperty(meta, 'getter', {enumerable: true, get() { throw new Error('must not invoke'); }});
  Object.defineProperty(meta.array, '0', {get() { throw new Error('must not invoke'); }});
  parsed.tokens[0].meta = meta;
  const projection = projectMarkdown(parsed);
  assert.deepEqual(projection.tokens[0].meta, {array: [null], callback: null, getter: null, label: 'kept', self: null});
  assert.equal(projection.omissions.find(row => row.domain === 'metadata').count, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(projection)), projection);
});

test('partial parses, invalid source ranges and executable grammar options are refused', () => {
  const parsed = parse('word\n');
  assert.throws(() => projectMarkdown({...parsed, complete: false}), /completed/);
  assert.throws(() => projectMarkdown({...parsed, revision: undefined}), /revision/);
  assert.throws(() => projectMarkdown({...parsed, bodyOffset: 1}), /document body/);
  assert.throws(() => projectMarkdown({...parsed, grammar: {...grammar, options: {highlight() {}}}}), /JSON/);
  for (const map of [[0, 99], [-1, 1], [2, 1], 3]) {
    const token = {...parsed.tokens[0], map};
    assert.throws(() => projectMarkdown({...parsed, tokens: [token]}), /line range/);
  }
  const token = {...parsed.tokens[0], map: [0, 0]};
  assert.equal(projectMarkdown({...parsed, tokens: [token]}).tokens[0].span, null);
});

test('empty and front-matter-only documents remain bound to every source code unit', () => {
  for (const source of ['', '\uFEFF---\r\ntitle: A\r\n---\r\n']) {
    const parsed = parse(source, 0), projection = projectMarkdown(parsed);
    assert.deepEqual(projection.tokens, []);
    assert.equal(projection.source.chars, source.length);
    assert.equal(projectionMatches(projection, current(parsed)), true);
  }
});

test('production grammar and kit fixtures project generated tokens without changing the completed parse', async () => {
  const parser = productionParser(), rows = markdownProfileCases();
  const fixture = name => new URL('../kit/conformance/' + name, import.meta.url);
  for (const name of (await readdir(fixture(''))).filter(name => /^\d.*\.md$/.test(name)))
    rows.push({name, text: await readFile(fixture(name), 'utf8')});
  for (const {name, text: source} of rows) {
    const {body, bodyOffset} = splitOpeningFrontmatter(source), env = {}, tokens = parser.parse(body, env);
    const before = JSON.stringify({tokens, env});
    const parsed = {source, revision: name, grammar: {id: 'production-test', options: parser.options}, bodyOffset, tokens, env, complete: true};
    const projection = projectMarkdown(parsed);
    assert.equal(JSON.stringify({tokens, env}), before, name);
    assert.deepEqual(JSON.parse(JSON.stringify(projection)), projection, name);
    assert.equal(projectionMatches(projection, current(parsed)), true, name);
    assert.equal(projection.coverage.tokenCount, walk(tokens).length, name);
  }
});
