// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {VERSION} from '../version.mjs';
import {collectRelativeImports, stageSkills, currentPluginTarget, checkInstalledPlugin} from './plugin-package.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'rapier-plugin-imports-'));
test.after(() => rmSync(root, {recursive: true, force: true}));

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]).sort();
function resealFiles(staged) {
  const manifestPath = join(staged, 'SKILLS.json');
  const identity = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const files = walk(join(staged, 'skills')).map(file => ({path: relative(staged, file).split('\\').join('/'), sha256: sha256(readFileSync(file))})).sort((a, b) => a.path.localeCompare(b.path));
  identity.files = files;
  identity.filesSha256 = sha256(JSON.stringify(files));
  writeFileSync(manifestPath, JSON.stringify(identity, null, 2) + '\n');
}

test('collectRelativeImports extracts static, dynamic, require, and single-quasi cooked template operands while ignoring HTML templates', () => {
  const dir = join(root, 'esm');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, 'entry.mjs');
  const code = [
    `import a from './a.mjs';`,
    `export {b} from './b.mjs';`,
    `export * from '../c.mjs';`,
    `import('node:fs');`,
    `const dyn1 = () => import('./dyn-lit.mjs');`,
    'const dyn2 = () => import(`./dyn-tpl.mjs`);',
    'const dynEsc = () => import(`./dyn\\x2desc.mjs`);',
    'const computed = x => import(`./${x}.mjs`);',
    'const html = `<script type="module">import "./not-a-dep.mjs"; require("./also-not.cjs");</script>`;',
    `export {a, dyn1, dyn2, dynEsc, computed, html};`,
  ].join('\n');
  assert.deepEqual(collectRelativeImports(code, file), [
    './a.mjs', './b.mjs', '../c.mjs', './dyn-lit.mjs', './dyn-tpl.mjs', './dyn-esc.mjs',
  ]);
});

test('collectRelativeImports honors .mjs strict module grammar, .cjs top-level return, and .js package.json context', () => {
  const mjsFile = join(root, 'bad-with.mjs');
  assert.throws(
    () => collectRelativeImports('with (globalThis) { console.log(1); }\n', mjsFile),
    err => err.message.includes('bad-with.mjs') && err.message.includes('module'),
  );

  const brokenMjs = join(root, 'broken.mjs');
  assert.throws(
    () => collectRelativeImports('import { from "./dep.mjs";\n', brokenMjs),
    err => err.message.includes('broken.mjs'),
  );

  const cjsFile = join(root, 'wrapper.cjs');
  const cjsCode = [
    `const a = require('./dep-a.cjs');`,
    'const b = require(`./dep-b.cjs`);',
    `if (!a) return require('./early.cjs');`,
    `module.exports = {a, b};`,
    `return;`,
  ].join('\n');
  assert.deepEqual(collectRelativeImports(cjsCode, cjsFile), ['./dep-a.cjs', './dep-b.cjs', './early.cjs']);

  const modPkg = join(root, 'pkg-mod'), cjsPkg = join(root, 'pkg-cjs');
  mkdirSync(modPkg, {recursive: true});
  mkdirSync(cjsPkg, {recursive: true});
  writeFileSync(join(modPkg, 'package.json'), '{"type":"module"}\n');
  writeFileSync(join(cjsPkg, 'package.json'), '{"type":"commonjs"}\n');
  assert.deepEqual(collectRelativeImports(`import x from './x.js'; export default x;\n`, join(modPkg, 'a.js')), ['./x.js']);
  assert.throws(() => collectRelativeImports(`return require('./x.js');\n`, join(modPkg, 'b.js')), /b\.js.*module/);
  assert.deepEqual(collectRelativeImports(`return require('./x.js');\n`, join(cjsPkg, 'b.js')), ['./x.js']);
  assert.throws(() => collectRelativeImports(`import x from './x.js';\n`, join(cjsPkg, 'a.js')), /a\.js.*commonjs/);
});

test('checkInstalledPlugin refuses missing constant-template targets and malformed JS while accepting valid constant-template deps and JSONC server digest', () => {
  const target = currentPluginTarget(repo);
  const staged = join(root, 'carried');
  stageSkills(repo, staged, target.endpoint, VERSION, {helpers: 'carried'});
  for (const [file, text] of [
    ['plugin.json', JSON.stringify({name: 'rapier', version: VERSION, $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', description: 'x', homepage: 'https://rapier.website', repository: 'https://github.com/jackskip22/rapier-plugins', license: 'AGPL-3.0-only', author: {name: 'x'}, keywords: []})],
    ['mcp.json', JSON.stringify({$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {rapier: {type: 'streamable-http', url: target.endpoint}}})],
    ['mcp_config.json', JSON.stringify({mcpServers: {rapier: {serverUrl: target.endpoint}}})],
  ]) writeFileSync(join(staged, file), text + '\n');
  assert.deepEqual(checkInstalledPlugin(staged, 'agent').problems, []);

  const cliPath = join(staged, 'skills/rapier-html/cli.mjs');
  const helperDep = join(staged, 'skills/rapier-html/present-tpl-dep.mjs');
  writeFileSync(helperDep, 'export const ok = true;\n');
  writeFileSync(cliPath, 'export const load = () => import(`./present-tpl-dep.mjs`);\nexport const html = `<script>import "./ignored-html.mjs";</script>`;\n');
  resealFiles(staged);
  assert.deepEqual(checkInstalledPlugin(staged, 'agent').problems, []);

  writeFileSync(cliPath, 'export const load = () => import(`./does-not-exist.mjs`);\n');
  resealFiles(staged);
  const missingCheck = checkInstalledPlugin(staged, 'agent');
  assert.ok(missingCheck.problems.some(p => p.includes('unresolved installed reference: ./does-not-exist.mjs')),
    `expected unresolved reference error, got: ${JSON.stringify(missingCheck.problems)}`);

  writeFileSync(cliPath, 'export const broken = (;\n');
  resealFiles(staged);
  const syntaxCheck = checkInstalledPlugin(staged, 'agent');
  assert.ok(syntaxCheck.problems.some(p => p.includes('Failed to parse') && p.includes('cli.mjs')),
    `expected filename-specific parse error, got: ${JSON.stringify(syntaxCheck.problems)}`);
});
