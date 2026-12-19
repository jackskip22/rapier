import {readFile, writeFile, unlink, mkdtemp, mkdir, cp, rm} from 'node:fs/promises';
import {resolve, dirname, relative, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import acorn from '../agent/vendor/acorn.mjs';
import parseCSS from './vendor/postcss-parse.cjs';
import {stageKit, KIT_OWNED} from '../kit/stage.mjs';
import {markdownVendorFiles} from '../kit/markdown-vendor.mjs';
import {loadReferenceStyleExample} from './witnesses/_reference-style-example.mjs';

await stageKit();

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const kit = resolve(root, 'kit');
const rel = path => relative(root, path).replaceAll('\\', '/');
const problems = [];
let checked = 0;

const pkg = JSON.parse(await readFile(resolve(kit, 'package.json'), 'utf8'));
if (pkg.name !== 'rapier-markdown-kit' || pkg.license !== 'MIT' || pkg.type !== 'module')
  problems.push('kit/package.json: name/license/type must be rapier-markdown-kit/MIT/module');
if (pkg.dependencies && Object.keys(pkg.dependencies).length)
  problems.push('kit/package.json: dependencies must stay empty (Pretext is vendored, not a package dependency)');

for (const [specifier, target] of Object.entries(pkg.exports)) {
  if (specifier === './package.json') continue;
  checked++;
  const file = typeof target === 'string' ? target : target.default;
  if (typeof target !== 'string') try { await readFile(resolve(kit, target.types)); } catch (error) { problems.push(`export ${specifier}: its declarations (${target.types}) are not staged`); }
  const path = resolve(kit, file);
  if (specifier === './style.css') {
    if (file !== './style.css') problems.push('style export must resolve to the package root style.css');
    try { await readFile(path); } catch (error) { problems.push(`style export (${file}) cannot be read: ${error.message}`); }
    continue;
  }
  let ns;
  try { ns = await import(pathToFileUrl(path)); }
  catch (error) { problems.push(`export ${specifier} (${file}) failed to import: ${error.message}`); continue; }
  const names = Object.keys(ns);
  if (!names.length) { problems.push(`export ${specifier} (${file}) has no named exports`); continue; }
  for (const name of names) if (ns[name] === undefined) problems.push(`export ${specifier}: ${name} is undefined`);
}
function pathToFileUrl(path) { return 'file://' + path; }

const MIT_OWNED = [...KIT_OWNED, 'packages/rapier-embed/embed.mjs'];
for (const path of MIT_OWNED) {
  checked++;
  const head = (await readFile(resolve(root, path), 'utf8')).slice(0, 400);
  if (!/SPDX-License-Identifier:\s*MIT\b/.test(head)) problems.push(`${path}: missing the MIT SPDX line`);
}

const ALLOW_EXACT = new Set([...MIT_OWNED, ...markdownVendorFiles(root)]);
const ALLOW_PREFIXES = ['agent/vendor/pretext/', 'agent/vendor/hyphen-en-us/'];
const parse = (source, extra = {}) => acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', ...extra});
const seen = new Set();
async function walkImports(path) {
  if (seen.has(path)) return;
  seen.add(path);
  checked++;
  const inKit = path.startsWith('kit/');
  const allowed = ALLOW_EXACT.has(path) || ALLOW_PREFIXES.some(prefix => path.startsWith(prefix));
  if (!allowed) { problems.push(`import graph reaches ${path}, outside the kit's allow-list`); return; }
  const source = await readFile(resolve(root, path), 'utf8');
  let tree;
  try { tree = parse(source); } catch (error) { problems.push(`${path}: failed to parse (${error.message})`); return; }
  const specifiers = [];
  for (const node of tree.body) {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') specifiers.push(node.source.value);
    else if (node.type === 'ExportNamedDeclaration' && node.source) specifiers.push(node.source.value);
  }
  for (const specifier of specifiers) {
    const target = rel(resolve(root, dirname(path), specifier));
    await walkImports(target);
  }
  if (inKit && specifiers.some(s => !s.startsWith('./') && !s.startsWith('../')))
    problems.push(`${path}: bare (non-relative) import specifier ${specifiers.find(s => !s.startsWith('./') && !s.startsWith('../'))}`);
}
for (const file of ['kit/index.mjs', 'kit/markdown-it.mjs', 'kit/layout.mjs', 'kit/marks.mjs', 'kit/model.mjs', 'kit/will.mjs', 'kit/assets.mjs', 'packages/rapier-embed/embed.mjs', 'kit/rapier-ledger.mjs']) await walkImports(file);

{
  checked++;
  const embed = resolve(root, 'packages/rapier-embed');
  const manifest = JSON.parse(await readFile(join(embed, 'package.json'), 'utf8'));
  if (manifest.name !== 'rapier-embed' || manifest.license !== 'MIT' || manifest.type !== 'module' || Object.keys(manifest.dependencies || {}).length || manifest.scripts)
    problems.push('rapier-embed must remain MIT ESM with no dependencies or install scripts');
  const source = await readFile(join(embed, 'embed.mjs'), 'utf8');
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (['ImportDeclaration', 'ImportExpression', 'ExportAllDeclaration'].includes(node.type) || node.type === 'ExportNamedDeclaration' && node.source)
      problems.push('rapier-embed must ship as one module without an external import');
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(visit); else if (value && typeof value === 'object') visit(value);
  };
  visit(parse(source));
  const {embedWithContract} = await import('./sync-embed-contract.mjs');
  const {embed: current, next: synced} = await embedWithContract();
  if (current !== synced) problems.push('rapier-embed/embed.mjs does not carry contract.mjs as it stands: run node tools/sync-embed-contract.mjs');
  const isolated = await mkdtemp(join(tmpdir(), 'rapier-embed-isolated-'));
  try {
    const installed = join(isolated, 'node_modules/rapier-embed');
    await mkdir(installed, {recursive: true});
    for (const file of ['package.json', ...manifest.files]) await cp(join(embed, file), join(installed, file), {recursive: true});
    await writeFile(join(isolated, 'probe.mjs'), "import {Rapier, RapierEditor, defineRapierEditor} from 'rapier-embed';\nif (typeof Rapier.mount !== 'function' || typeof Rapier.conflict !== 'function' || !RapierEditor.formAssociated || typeof defineRapierEditor !== 'function') throw new Error('missing host/form exports');\n");
    const outcome = spawnSync(process.execPath, [join(isolated, 'probe.mjs')], {cwd: isolated, encoding: 'utf8'});
    if (outcome.status !== 0 || outcome.error) problems.push('isolated rapier-embed import failed: ' + (outcome.error?.message || outcome.stderr.trim()));
  } finally { await rm(isolated, {recursive: true, force: true}); }
}

{
  const declared = source => new Set([...source.matchAll(/^export (?:declare )?(?:async )?(?:function|const|let|class|type|interface) ([A-Za-z_$][\w$]*)/gm)].map(m => m[1])
    .concat([...source.matchAll(/^export (?:type )?\{([^}]*)\}/gm)].flatMap(m => m[1].split(',').map(name => name.trim().split(/\s+as\s+/).pop()).filter(Boolean)))
    .concat([...source.matchAll(/^export \* as ([A-Za-z_$][\w$]*)/gm)].map(m => m[1])));
  const typed = [['packages/rapier-embed/embed.mjs', 'packages/rapier-embed/embed.d.mts'], ['packages/rapier-embed/contract.mjs', 'packages/rapier-embed/contract.d.mts'], ['skills/rapier-html/page.mjs', 'skills/rapier-html/page.d.mts'],
    ...Object.entries(pkg.exports).filter(([, target]) => typeof target === 'object' && target.types).map(([, target]) => [rel(resolve(kit, target.default)), rel(resolve(kit, target.types))])];
  const diffManifest = JSON.parse(await readFile(resolve(root, 'packages/rapier-diff/package.json'), 'utf8'));
  for (const target of Object.values(diffManifest.exports)) typed.push(['packages/rapier-diff/' + target.default.slice(2), 'packages/rapier-diff/' + target.types.slice(2)]);
  const embedManifest = JSON.parse(await readFile(resolve(root, 'packages/rapier-embed/package.json'), 'utf8'));
  for (const [specifier, target] of Object.entries(embedManifest.exports)) if (typeof target === 'object' && !embedManifest.files.includes(target.types.slice(2))) problems.push('rapier-embed ' + specifier + ': its declarations are not packed');
  for (const [module, types] of typed) {
    checked++;
    let names;
    try { names = Object.keys(await import(pathToFileUrl(resolve(root, module)))); } catch (error) { problems.push(module + ': ' + error.message); continue; }
    const have = declared(await readFile(resolve(root, types), 'utf8'));
    const missing = names.filter(name => !have.has(name));
    if (missing.length) problems.push(types + ' does not declare ' + missing.join(', '));
  }
}

{
  checked++;
  const source = await readFile(resolve(root, 'spec/md-assets.mjs'), 'utf8');
  const comments = [];
  parse(source, {onComment: comments});
  let code = source;
  for (const {start, end} of comments) code = code.slice(0, start) + ' '.repeat(end - start) + code.slice(end);
  const hit = /\bdocument\.|(?<![\w.])window\.|globalThis\.Rapier\w*/.exec(code);
  if (hit) problems.push(`spec/md-assets.mjs: forbidden reference "${hit[0]}" (DOM or globalThis.Rapier* dependency)`);
}

{
  checked++;
  const readme = await readFile(resolve(kit, 'README.md'), 'utf8');
  const fence = [...readme.matchAll(/```js\n(import \{parseLayout\}[\s\S]*?)\n```/g)].find(m => m[1].includes("console.log('lines:'"));
  if (!fence) problems.push('README.md: could not find the three-call example fence to run');
  else {
    const scratch = resolve(kit, '.check-kit-example.mjs');
    await writeFile(scratch, fence[1] + '\n');
    const outcome = spawnSync(process.execPath, [scratch], {cwd: kit, encoding: 'utf8'});
    await unlink(scratch);
    if (outcome.status !== 0 || outcome.error)
      problems.push(`README.md example failed: ${outcome.error?.message || outcome.stderr.trim().split('\n').slice(-5).join(' | ')}`);
  }
}

{
  checked++;
  const isolated = await mkdtemp(join(tmpdir(), 'rapier-kit-isolated-'));
  try {
    const installed = join(isolated, 'node_modules', pkg.name);
    await mkdir(installed, {recursive: true});
    for (const file of ['package.json', ...pkg.files]) await cp(join(kit, file), join(installed, file), {recursive: true});
    const probe = join(isolated, 'probe.mjs');
    const subpaths = Object.keys(pkg.exports).filter(name => name !== './package.json' && name !== './style.css');
    await writeFile(probe,
      `import {readFile} from 'node:fs/promises';\n` +
      subpaths.map((name, i) => `import * as m${i} from '${pkg.name}${name === '.' ? '' : name.slice(1)}';\n`).join('') +
      `const modules = [${subpaths.map((_, i) => 'm' + i).join(', ')}];\n` +
      `let total = 0;\nfor (const m of modules) { const names = Object.keys(m); if (!names.length) throw new Error('a subpath module had no exports'); total += names.length; }\n` +
      `if (!(await readFile(new URL(import.meta.resolve('${pkg.name}/style.css')))).length) throw new Error('the stylesheet is empty');\n` +
      `const render = await import('${pkg.name}/render');\n` +
      `for (const name of ['createRenderer', 'createMarkdownRenderer', 'createRenderStyles', 'createRenderSanitizer', 'createPrintRenderer']) render[name]({globalThis});\n` +
      `const ledger = await import('${pkg.name}/rapier-ledger'), pdf = await import('${pkg.name}/pdf');\n` +
      `if (Object.keys(ledger).some(name => name.startsWith('_'))) throw new Error('rapier-ledger exports a private helper');\n` +
      `for (const name of ['openLedger', 'writeDocument', 'readDocument', 'mergeText', 'resolveTextConflict', 'inspectTextConflicts']) if (typeof ledger[name] !== 'function') throw new Error('rapier-ledger lacks ' + name);\n` +
      `if (typeof pdf.attachPdfSource !== 'function' || typeof pdf.readPdfPageCount !== 'function') throw new Error('the pdf subpath lacks its source functions');\n` +
      `const opened = ledger.openLedger('Hello\\n'), reopened = ledger.readDocument(ledger.writeDocument('Hello\\n', {ledger: opened}));\n` +
      `if (ledger.readLedger(reopened.ledger, reopened.text).text !== 'Hello\\n') throw new Error('openLedger does not round-trip through a carried document');\n` +
      `console.log('isolated import OK: ' + total + ' names across ' + modules.length + ' subpaths and style.css');\n`);
    const outcome = spawnSync(process.execPath, [probe], {cwd: isolated, encoding: 'utf8'});
    if (outcome.status !== 0 || outcome.error)
      problems.push(`isolated-copy import failed: ${outcome.error?.message || outcome.stderr.trim().split('\n').slice(-8).join(' | ')}`);
    else if (!/isolated import OK/.test(outcome.stdout))
      problems.push(`isolated-copy import produced no confirmation: ${outcome.stdout.trim()}`);
  } finally {
    await rm(isolated, {recursive: true, force: true});
  }
}

{
  const seenConformance = new Set();
  async function walkConformanceImports(path) {
    if (seenConformance.has(path)) return;
    seenConformance.add(path);
    checked++;
    const allowed = path.startsWith('kit/') || ALLOW_PREFIXES.some(prefix => path.startsWith(prefix));
    if (!allowed) { problems.push(`kit/conformance import graph reaches ${path}, outside the kit`); return; }
    const source = await readFile(resolve(root, path), 'utf8');
    let tree;
    try { tree = parse(source); } catch (error) { problems.push(`${path}: failed to parse (${error.message})`); return; }
    const specifiers = [];
    for (const node of tree.body) {
      if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') specifiers.push(node.source.value);
      else if (node.type === 'ExportNamedDeclaration' && node.source) specifiers.push(node.source.value);
    }
    for (const specifier of specifiers) {
      if (specifier.startsWith('node:')) continue;
      await walkConformanceImports(rel(resolve(root, dirname(path), specifier)));
    }
  }
  await walkConformanceImports('kit/conformance/run.mjs');
  await walkConformanceImports('kit/conformance/measurer.mjs');

  checked++;
  const outcome = spawnSync(process.execPath, [resolve(kit, 'conformance/run.mjs')], {cwd: resolve(kit, 'conformance'), encoding: 'utf8'});
  if (outcome.status !== 0 || outcome.error) {
    problems.push(`kit/conformance/run.mjs failed to run: ${outcome.error?.message || outcome.stderr.trim().split('\n').slice(-8).join(' | ')}`);
  } else {
    const hits = /Measurer: (\d+) queries answered from Rapier's own real browser trace/.exec(outcome.stdout);
    if (!hits) problems.push(`kit/conformance/run.mjs's output no longer names its measurer as Rapier's own real browser trace (it may have reverted to a synthetic stand-in)`);
    else if (Number(hits[1]) === 0) problems.push(`kit/conformance/run.mjs's default measurer answered zero queries from the real trace -- it is not actually driving Pretext with real data`);
    if (!/^\d+\/\d+ documents with a layout comment round-trip it exactly/m.test(outcome.stdout)) problems.push(`kit/conformance/run.mjs's preservation table is missing from its own output`);
  }
}

{
  checked++;
  if (pkg.exports['./style.css'] !== './style.css' || !pkg.files?.includes('style.css'))
    problems.push('kit/package.json: style.css must be an exported, packed root file');
  if (!Array.isArray(pkg.sideEffects) || pkg.sideEffects.length !== 1 || pkg.sideEffects[0] !== './style.css')
    problems.push('kit/package.json: style.css alone has side effects (bundlers must retain its import)');
  const source = await readFile(resolve(root, 'spec/markdown-style.css'));
  const staged = await readFile(resolve(kit, 'style.css'));
  if (!source.equals(staged)) problems.push('kit/style.css differs from spec/markdown-style.css');
  const tree = parseCSS(source.toString('utf8'), {from: 'spec/markdown-style.css'});
  const used = new Set(), required = new Set(), defined = new Set();
  tree.walkAtRules(rule => {
    if (/^(?:import|font-face)$/i.test(rule.name)) problems.push(`style.css: @${rule.name} makes the sheet depend on another resource`);
  });
  tree.walkDecls(declaration => {
    if (declaration.prop.startsWith('--')) defined.add(declaration.prop);
    for (const match of declaration.value.matchAll(/var\(\s*(--[a-z0-9-]+)\s*([,)])/gi)) {
      used.add(match[1]);
      if (match[2] === ')') required.add(match[1]);
    }
    for (const match of declaration.value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
      const url = (match[1] ?? match[2] ?? match[3]).trim();
      if (!url.startsWith('data:image/') && !url.startsWith('#')) problems.push(`style.css: external asset in ${declaration.prop}`);
    }
  });
  const unresolved = [...required].filter(name => !defined.has(name));
  if (unresolved.length) problems.push('style.css: properties supplied from outside the sheet: ' + unresolved.join(', '));
  const foreign = [...new Set([...used, ...defined])].filter(name => !name.startsWith('--md-'));
  if (foreign.length) problems.push('style.css: properties outside the --md- namespace: ' + foreign.join(', '));
  const license = await readFile(resolve(root, 'LICENSE-MIT'));
  if (!(await readFile(resolve(kit, 'LICENSE'))).equals(license) || !license.includes('spec/markdown-style.css'))
    problems.push('kit/LICENSE must carry the MIT grant including spec/markdown-style.css');
  try {
    const {renderReferenceDocument, exampleSource} = await loadReferenceStyleExample(root);
    const html = renderReferenceDocument(exampleSource);
    for (const pattern of [/<h1>/, /<ol>/, /<div class="table-scroll-wrap">\s*<table>/, /<\/table>\s*<\/div>/, /data-md-align="center"/, /data-md-color="#175dc4"/, /data-md-break="page"/, /<img /])
      if (!pattern.test(html)) problems.push('README reference-style example does not render ' + pattern);
  } catch (error) { problems.push('README reference-style example failed: ' + error.message); }
}

console.log(`check-kit: ${checked} checks over ${seen.size} files in the kit's import graph (repo/kit/, its MIT re-exports, packages/rapier-embed, the reference sheet, agent/vendor/pretext)`);
if (problems.length) for (const p of problems) console.log('FAIL ' + p);
console.log(`${checked - problems.length} passed, ${problems.length} failed`);
process.exit(problems.length ? 1 : 0);
