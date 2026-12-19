// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, copyFileSync, writeFileSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {nameUses, renamed} from './jxl-names.mjs';

const workflow = readFileSync(new URL('../images/jxl/v7/github/publish.yml', import.meta.url), 'utf8');
test('the workflow names no npm secret: every publish is trusted', () => {
  assert.doesNotMatch(workflow, /secrets\.(?!GITHUB_TOKEN)|secrets:\s*inherit|toJSON\(\s*secrets|secrets\[/);
});

test('a rename follows the name where a resolver or a reader types it, and nowhere else', () => {
  const apply = text => nameUses('rapier-jxl', 'jpegxl').reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), text);
  const cases = [
    ["import {encode} from 'rapier-jxl/upload';", "import {encode} from 'jpegxl/upload';"],
    ["const m = await import('rapier-jxl/codec/decode');", "const m = await import('jpegxl/codec/decode');"],
    ["createRequire(u).resolve('rapier-jxl/package.json')", "createRequire(u).resolve('jpegxl/package.json')"],
    ['npm install rapier-jxl @zumer/snapdom', 'npm install jpegxl @zumer/snapdom'],
    ['npx rapier-jxl photo.png', 'npx jpegxl photo.png'],
    ['https://cdn.jsdelivr.net/npm/rapier-jxl@8/dist/index.mjs', 'https://cdn.jsdelivr.net/npm/jpegxl@8/dist/index.mjs'],
    ['"input": "node_modules/rapier-jxl/dist"', '"input": "node_modules/jpegxl/dist"'],
    ['https://img.shields.io/npm/v/rapier-jxl', 'https://img.shields.io/npm/v/jpegxl'],
    ['`recompress` in `rapier-jxl/jpeg` accepts a `Blob`; `rapier-jxl` is the project.', '`recompress` in `jpegxl/jpeg` accepts a `Blob`; `rapier-jxl` is the project.'],
    ["createCodec({module: 'rapier-jxl/upload'})", "createCodec({module: 'rapier-jxl/upload'})"],
    ["// Options: module ('rapier-jxl/capture')", "// Options: module ('rapier-jxl/capture')"],
    ['https://github.com/jackskip22/rapier-jxl#readme', 'https://github.com/jackskip22/rapier-jxl#readme'],
    ['# rapier-jxl', '# rapier-jxl'],
  ];
  for (const [before, after] of cases) assert.equal(apply(before), after, before);
});

const built = process.env.JXL_PACKAGE || new URL('../dist/jxl7', import.meta.url).pathname;
const skip = !existsSync(join(built, 'package.json')) && 'no built package';
test('a rename never touches dist/ or types/', {skip}, async () => {
  const manifest = JSON.parse(readFileSync(join(built, 'package.json'), 'utf8'));
  const {files, changed} = await renamed(built, 'jpegxl');
  assert.ok(changed.every(({path}) => !/^(dist|types)\//.test(path)));
  assert.ok(Object.entries(files).every(([path, text]) => !/^(dist|types)\//.test(path) || text === null));
  const real = JSON.parse(files['package.json']);
  assert.equal(real.name, 'jpegxl');
  assert.deepEqual(Object.keys(real.bin), ['jpegxl']);
  assert.deepEqual({...real, name: manifest.name, bin: manifest.bin}, manifest, 'only the name and the command change in package.json');
});

test('generated SnapDOM examples import the published name and use admitted module IDs', {
  skip: !existsSync(join(built, 'sizes.json')) && 'no built package metadata',
}, async () => {
  const {buildPages} = await import('./jxl-docs.mjs');
  const {files} = await buildPages(built), capture = files.get('capture.html');
  const acorn = (await import('../agent/vendor/acorn.mjs')).default;
  const examples = [...capture.matchAll(/<code class="language-js">([\s\S]*?)<\/code>/g)]
    .map(([, text]) => text.replace(/&(amp|lt|gt|quot);/g, (_, entity) => ({amp: '&', lt: '<', gt: '>', quot: '"'})[entity]))
    .map(text => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}));
  const example = examples.find(program => program.body.some(statement => statement.type === 'ImportDeclaration' &&
    statement.specifiers.some(specifier => specifier.type === 'ImportNamespaceSpecifier' && specifier.local.name === 'capture')));
  assert.ok(example, 'the generated page carries the configured capture example');
  assert.equal(example.body.find(statement => statement.type === 'ImportDeclaration').source.value, 'jpegxl/capture');
  const options = example.body.find(statement => statement.type === 'ExpressionStatement').expression.arguments[0];
  const module = options.properties.find(property => property.key.name === 'module').value.value;
  assert.equal(options.properties.find(property => property.key.name === 'codec').value.name, 'capture');
  const defaultCell = capture.match(/<tr>\s*<td><code>module<\/code><\/td>\s*<td>([\s\S]*?)<\/td>/)?.[1] ??
    capture.match(/<code>module<\/code><\/p>\s*<p><span class="label">Default<\/span>\s*([\s\S]*?)<\/p>/)?.[1];
  assert.ok(defaultCell, 'the module option has a documented default');
  const defaultModule = acorn.parseExpressionAt(defaultCell.replace(/<[^>]*>/g, ''), 0, {ecmaVersion: 'latest'}).value;
  const {jxl} = await import(pathToFileURL(join(built, 'examples/snapdom/jxl.js')).href);
  const codec = {};
  assert.equal(jxl({module, codec}).name, 'jxl', 'the literal example module is admitted by the artifact');
  assert.equal(jxl({module: defaultModule, codec}).name, 'jxl', 'the literal documented default is admitted by the artifact');
});

test('a rename reaches every specifier in every example\'s code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jxl-names-examples-'));
  try {
    execFileSync('cp', ['-r', new URL('../images/jxl/v7/examples', import.meta.url).pathname, join(dir, 'examples')]);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '8.4.0'}));
    const {files} = await renamed(dir, 'jpegxl');
    const acorn = (await import('../agent/vendor/acorn.mjs')).default, left = [];
    for (const [path, text] of Object.entries(files)) {
      if (!/^examples\/.*\.(?:mjs|js)$/.test(path)) continue;
      const source = text ?? readFileSync(join(dir, path), 'utf8');
      let program;
      try { program = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true}); } catch { continue; }
      (function walk(node) {
        if (!node || typeof node.type !== 'string') return;
        const source = ['ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration', 'ImportExpression'].includes(node.type) ? node.source
          : node.type === 'CallExpression' && (node.callee.name === 'require' || node.callee.type === 'CallExpression' && node.callee.callee.name === 'createRequire') ? node.arguments[0] : null;
        if (source?.type === 'Literal' && /^rapier-jxl(?:\/|$)/.test(source.value)) left.push(path + ': ' + source.value);
        for (const value of Object.values(node))
          if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') walk(value);
      })(program);
    }
    assert.deepEqual(left, []);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('generated API reference pages render @example as code and keep zero semicolons in prose', async () => {
  const {buildPages} = await import('./jxl-docs.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'jxl-docs-prose-'));
  try {
    const codec = new URL('../images/jxl/', import.meta.url).pathname, v7 = join(codec, 'v7');
    mkdirSync(join(dir, 'types/codec'), {recursive: true});
    mkdirSync(join(dir, 'examples'), {recursive: true});
    for (const f of readdirSync(v7)) if (f.endsWith('.d.mts')) {
      const text = readFileSync(join(v7, f), 'utf8').replace(/(['"])\.\.\/([^'"\n]+)\1/g, (_, q, r) => q + './codec/' + r + q);
      writeFileSync(join(dir, 'types', f), text);
    }
    for (const f of readdirSync(codec)) if (f.endsWith('.d.mts')) copyFileSync(join(codec, f), join(dir, 'types/codec', f));
    for (const f of ['page-rects.d.ts', 'svg-jxl.d.ts']) copyFileSync(join(v7, 'examples', f), join(dir, 'examples', f));
    copyFileSync(join(v7, 'README.md'), join(dir, 'README.md'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({name: 'rapier-jxl', version: '8.5.0', description: 'JPEG XL encoder.'}));
    writeFileSync(join(dir, 'sizes.json'), JSON.stringify({version: '8.5.0', files: {}}));
    const {files} = await buildPages(dir);
    const hits = [];
    for (const [name, html] of files) {
      if (!name.endsWith('.html')) continue;
      if (/<p\b[^>]*>[^<]*@example\b/.test(html)) hits.push(name + ': @example rendered in paragraph');
      const prose = html
        .replace(/<(pre|code|script|style)\b[\s\S]*?<\/\1>/gi, ' ')
        .replace(/\{[^{}<>\n]*\}/g, ' ')
        .replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, ' ')
        .replace(/<\/?[A-Za-z][^<>]*>/g, ' ');
      prose.split('\n').forEach((line, i) => {
        if (line.includes(';')) hits.push(`${name}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    assert.deepEqual(hits, []);
    assert.match(files.get('rapier.html'), /<pre><code class="language-js">const \{bytes\} = await encode\(/);
    assert.doesNotMatch(files.get('jpeg.html'), /<p class="lede">[^<]*@example/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
