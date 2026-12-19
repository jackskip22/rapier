// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, readdirSync, statSync, existsSync} from 'node:fs';
import {join, dirname, relative, resolve, basename, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import acorn from '../agent/vendor/acorn.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), work = dirname(repo);
const CODEC = 'images/jxl', V7 = 'images/jxl/v7', MAP = join(work, 'docs/rapier-jxl-map.md');
const rel = path => relative(repo, path).split(sep).join('/');
const abs = path => join(repo, path);

const tracked = execFileSync('git', ['-C', repo, 'ls-files', '-z'], {encoding: 'utf8'}).split('\0').filter(Boolean);
const trackedHandover = existsSync(join(work, 'handover/tools'))
  ? execFileSync('git', ['-C', work, 'ls-files', '-z', '--', 'handover/tools'], {encoding: 'utf8'}).split('\0').filter(Boolean) : [];
const isScript = path => /\.(mjs|js)$/.test(path);
const TEST = /(^|\/)(test|re1-test|rs1-test|fixtures)\/|\.test\.mjs$/;
const isPackageModule = path => /^images\/jxl\/(v7\/)?[^/]+\.mjs$/.test(path);
const EXAMPLE = /^images\/jxl\/v7\/examples\//;
const PUBLIC_COPY = /^images\/jxl\/public\//;

const buildPath = 'tools/jxl7-build.mjs';
const parsed = new Map();
function parse(path) {
  if (parsed.has(path)) return parsed.get(path);
  let info = null;
  try {
    const text = readFileSync(abs(path), 'utf8').replace(/^#![^\n]*\n/, '\n');
    const comments = [];
    const ast = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, onComment: comments});
    const keepSource = path === buildPath || isPackageModule(path);
    info = {text: keepSource ? text : null, ast: path === buildPath ? ast : null,
      headerEnd: ast.body.find(node => node.type !== 'ImportDeclaration')?.start ?? Infinity, comments: keepSource ? comments : [],
      edges: [], exports: new Set(), stars: [], imports: [], namespace: new Set(), loose: [], literals: []};
    const edge = (specifier, kind, names) => {
      info.edges.push({specifier, kind});
      if (names) info.imports.push({specifier, names});
    };
    for (const node of ast.body) {
      if (node.type === 'ImportDeclaration') {
        const names = [];
        for (const s of node.specifiers) {
          if (s.type === 'ImportSpecifier') names.push(s.imported.name ?? s.imported.value);
          else if (s.type === 'ImportDefaultSpecifier') names.push('default');
          else names.push('*');
        }
        edge(node.source.value, 'import', names);
      } else if (node.type === 'ExportNamedDeclaration') {
        if (node.declaration) {
          const d = node.declaration;
          if (d.id) info.exports.add(d.id.name);
          else for (const v of d.declarations ?? []) for (const name of patternNames(v.id)) info.exports.add(name);
        }
        for (const s of node.specifiers ?? []) info.exports.add(s.exported.name ?? s.exported.value);
        if (node.source) edge(node.source.value, 'import', node.specifiers.map(s => s.local.name ?? s.local.value));
      } else if (node.type === 'ExportDefaultDeclaration') info.exports.add('default');
      else if (node.type === 'ExportAllDeclaration') {
        if (node.exported) { info.exports.add(node.exported.name ?? node.exported.value); edge(node.source.value, 'import', ['*']); }
        else { info.stars.push(node.source.value); edge(node.source.value, 'import', []); }
      }
    }
    walk(ast, node => {
      if (node.type === 'Literal' && typeof node.value === 'string' && /^[\w./-]+\.mjs$/.test(node.value)) info.literals.push(node.value);
      if (node.type === 'ImportExpression') {
        if (node.source.type === 'Literal' && typeof node.source.value === 'string') edge(node.source.value, 'dynamic', ['*']);
        else if (node.source.type === 'TemplateLiteral' && !node.source.expressions.length) edge(node.source.quasis[0].value.cooked, 'dynamic', ['*']);
        else {
          const names = [];
          walk(node.source, child => { if (child.type === 'Literal' && typeof child.value === 'string' && /\.mjs$/.test(child.value)) names.push(child.value); });
          if (names.length) for (const name of names) edge(name, 'computed', ['*']); else info.loose.push(node.start);
        }
      }
      if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL' && node.arguments.length === 2
        && node.arguments[0].type === 'Literal' && typeof node.arguments[0].value === 'string' && /\.m?js$/.test(node.arguments[0].value)
        && node.arguments[1].type === 'MemberExpression' && node.arguments[1].object.type === 'MetaProperty') edge(node.arguments[0].value, 'url', null);
    });
  } catch (error) {
    info = {error: error.message, edges: [], exports: new Set(), stars: [], imports: [], comments: [], loose: [], literals: []};
  }
  parsed.set(path, info);
  return info;
}
function patternNames(node) {
  if (!node) return [];
  if (node.type === 'Identifier') return [node.name];
  if (node.type === 'ObjectPattern') return node.properties.flatMap(p => patternNames(p.type === 'RestElement' ? p.argument : p.value));
  if (node.type === 'ArrayPattern') return node.elements.flatMap(patternNames);
  if (node.type === 'AssignmentPattern') return patternNames(node.left);
  if (node.type === 'RestElement') return patternNames(node.argument);
  return [];
}
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child, visit);
}
const trackedSet = new Set(tracked);
function resolveSpecifier(from, specifier, kind) {
  if (kind === 'computed') {
    if (/^\.{1,2}\//.test(specifier)) return resolveSpecifier(from, specifier);
    return [dirname(from), CODEC, V7, '.'].map(dir => (dir === '.' ? '' : dir + '/') + specifier.replace(/^(\/|repo\/)/, '')).find(path => trackedSet.has(path)) ?? null;
  }
  if (!/^\.{1,2}\//.test(specifier)) return null;
  const target = rel(resolve(dirname(abs(from)), specifier.replace(/[?#].*$/, '')));
  return trackedSet.has(target) ? target : null;
}

const build = parse(buildPath);
const lists = {};
for (const node of build.ast.body) if (node.type === 'ExportNamedDeclaration' && node.declaration?.type === 'VariableDeclaration')
  for (const d of node.declaration.declarations) if (d.init?.type === 'ArrayExpression' && d.init.elements.every(e => e?.type === 'Literal'))
    lists[d.id.name] = d.init.elements.map(e => e.value);
for (const name of ['ONE_FILE', 'NODE_FILES', 'WORKER_MODULES', 'WASM_MODULES']) if (!lists[name]) throw new Error('jxl7-build.mjs no longer declares ' + name + ' as a literal list');
const extra = [];
walk(build.ast, node => {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'oneFile' || node.arguments[0]?.type !== 'Literal') return;
  const [name, file, from] = node.arguments;
  const explicit = from?.type === 'CallExpression' && from.callee.type === 'Identifier' && from.callee.name === 'join' &&
    from.arguments.length === 2 && from.arguments[0].type === 'Identifier' && from.arguments[0].name === 'repo' &&
    from.arguments[1].type === 'Literal' && typeof from.arguments[1].value === 'string' ? from.arguments[1].value : null;
  const named = from?.type === 'Identifier' ? from.name : null;
  if (from && !explicit && !['codec', 'v7', 'undefined'].includes(named)) throw new Error(`oneFile('${name.value}'): unknown source folder argument`);
  const folder = explicit ?? (named === 'codec' ? CODEC : V7);
  extra.push({name: name.value, file: folder + '/' + (file?.type === 'Literal' ? file.value : name.value + '.mjs')});
});
const EXAMPLES = (() => { let found = null; walk(build.ast, node => {
  if (node.type === 'VariableDeclarator' && node.id.name === 'EXAMPLES' && node.init?.type === 'ArrayExpression') found = node.init.elements.map(e => e.value);
}); if (!found) throw new Error('jxl7-build.mjs no longer lists EXAMPLES'); return found; })();
const ALIASES = [
  {when: entry => /\.node$/.test(entry), from: `${CODEC}/brotli-dictionary.mjs`, to: `${CODEC}/brotli-dictionary-native.mjs`, replace: true},
  {when: entry => entry === 'verify' || entry === 'resumable', from: `${V7}/verify-own.mjs`, to: `${V7}/verify-own.browser.mjs`, replace: true},
  {when: entry => entry === 'resumable.node', from: `${V7}/verify-own.mjs`, to: `${V7}/verify-own.resumable.mjs`, replace: true},
  {when: entry => entry === 'cli', from: `${V7}/verify.mjs`, to: `${V7}/verify.node.mjs`, replace: true, importer: `${V7}/cli.mjs`},
];
const buildEntries = [];
const publicName = name => './' + name;
for (const name of lists.ONE_FILE) buildEntries.push({build: name, file: `${V7}/${name}.mjs`, entry: publicName(name),
  conditions: ['import', ...(lists.NODE_FILES.includes(name) ? ['node'] : []), ...(lists.WASM_MODULES.includes(name) ? ['workerd', 'edge-light'] : [])]});
for (const name of lists.NODE_FILES) buildEntries.push({build: name + '.node', file: `${V7}/${name}.mjs`, entry: publicName(name), conditions: ['node']});
for (const {name, file} of extra) buildEntries.push({build: name, file, entry: name === 'cli' ? 'bin rapier-jxl' : null,
  conditions: name === 'cli' ? ['bin'] : undefined});
const exampleEntry = (entry, files) => buildEntries.push({build: entry, files, entry, conditions: ['import'], source: true});
exampleEntry('./page-rects', [`${V7}/examples/page-rects.js`]);
exampleEntry('./svg-jxl', [`${V7}/examples/svg-jxl.js`]);
exampleEntry('./emdash', tracked.filter(path => path.startsWith(`${V7}/examples/emdash/`) && path.endsWith('.mjs') && !path.includes('/registry/')));
for (const entry of buildEntries) entry.files ??= [entry.file];
for (const entry of buildEntries) for (const file of entry.files) if (!trackedSet.has(file)) throw new Error(`The build compiles ${file}, which the source does not hold`);

function reach(roots, entryName = null, named = false) {
  const seen = new Set(), stack = [...roots];
  while (stack.length) {
    const path = stack.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const info = parse(path), spelled = named && !isPackageModule(path) ? info.literals.map(specifier => ({specifier, kind: 'computed'})) : [];
    for (const {specifier, kind} of [...info.edges, ...spelled]) {
      let target = resolveSpecifier(path, specifier, kind);
      if (!target) continue;
      for (const alias of ALIASES) if (entryName && alias.when(entryName) && target === alias.from && (!alias.importer || alias.importer === path)) target = alias.to;
      if (!seen.has(target)) stack.push(target);
    }
  }
  return seen;
}
const reachedBy = new Map();
const entryReach = new Map();
for (const entry of buildEntries) {
  const seen = reach(entry.files, entry.build);
  entryReach.set(entry.build, seen);
  for (const path of seen) (reachedBy.get(path) ?? reachedBy.set(path, new Set()).get(path)).add(entry.build);
}
const publics = new Map();
for (const entry of buildEntries) if (entry.entry) {
  const record = publics.get(entry.entry) ?? publics.set(entry.entry, {entry: entry.entry, files: new Set(), conditions: new Set(), modules: new Set()}).get(entry.entry);
  for (const file of entry.files) record.files.add(file);
  for (const condition of entry.conditions ?? []) record.conditions.add(condition);
  for (const path of entryReach.get(entry.build)) record.modules.add(path);
}
const byEntries = new Set([...reachedBy.keys()]);
const toolRoots = [...tracked.filter(path => isScript(path) && !TEST.test(path) && !isPackageModule(path) && !EXAMPLE.test(path)
  && (!path.startsWith(CODEC + '/') || /^images\/jxl\/(gpu-search|public)\//.test(path)))];
const handoverRoots = trackedHandover.filter(path => /\.mjs$/.test(path) && !/\.test\.mjs$/.test(path));
const toolReached = new Set();
for (const path of reach(toolRoots, null, true)) toolReached.add(path);
for (const path of reach(handoverRoots.map(root => rel(join(work, root))), null, true)) if (trackedSet.has(path)) toolReached.add(path);
for (const root of handoverRoots) {
  const text = readFileSync(join(work, root), 'utf8');
  for (const [, specifier] of text.matchAll(/(?:from|import\()\s*['"]((?:\.\.\/)+repo\/[^'"]+)['"]/g)) {
    const target = rel(resolve(dirname(join(work, root)), specifier));
    if (trackedSet.has(target)) for (const path of reach([target], null, true)) toolReached.add(path);
  }
}
const tests = tracked.filter(path => isScript(path) && TEST.test(path) && (path.startsWith(CODEC + '/') || /^tools\/jxl/.test(path)));
const testReached = new Set();
for (const path of reach(tests)) testReached.add(path);

const packageModules = tracked.filter(isPackageModule).sort();
const lineOf = new Map(), missing = [];
for (const path of packageModules) {
  const info = parse(path);
  if (info.error) { missing.push(`${path}: does not parse (${info.error})`); continue; }
  const head = info.headerEnd;
  const first = info.comments.find(c => !/^\s*SPDX-License-Identifier|^!/.test(c.value) && c.start < head);
  if (!first) { missing.push(path); continue; }
  let words = '';
  if (first.type === 'Line') {
    const runs = info.comments.filter(c => c.type === 'Line' && c.start >= first.start && c.start < head);
    let end = first.end;
    for (const c of runs) { if (c === first || /^\s*$/.test(info.text.slice(end, c.start))) { words += ' ' + c.value.trim(); end = c.end; } else break; }
  } else words = first.value.replace(/^\*+/, '').split('\n').map(l => l.replace(/^\s*\*\s?/, '').trim()).join(' ');
  lineOf.set(path, sentence(words.trim()));
}
function sentence(text) {
  text = text.replace(/\s+/g, ' ').replace(/^(MIT|BSD-3-Clause|Apache-2\.0)\.\s+(?=\S)/, '');
  const match = /^(.+?[.!?])(\s|$)/.exec(text), first = match ? match[1] : text;
  if (first.length <= 200) return first;
  const cut = first.slice(0, 197); return cut.slice(0, cut.lastIndexOf(' ')) + ' ...';
}

const CONCERNS = [
  ['Kernels (WebAssembly and WebGPU)', /kernel|^wasm|-bytes$|^int-ops|^int-spec|^gpu-|^webgpu|^webgl|^acceleration|^memory-device|^capture-wasm/],
  ['Workers and resumable steps', /worker|helper|^parallel|^resumable|journal|step|^drive|job|^offload|^arena|^turn|^module-runtime|^protocol|^transport|^client|^session|runtime|^codec|^split-hooks|^preview|^settle|^instant|^async|^door|^verb/],
  ['The meter', /ssimulacra2|butteraugli|^score|^s2-|metric|measure|^fidelity|^verify-(score|compare|pixels)|^target-search|^fit-model|^quality-calibration/],
  ['JPEG', /jpeg|^jfif/],
  ['Animation', /animation|^video|^atlas|^gif/],
  ['Capture', /capture|^screen|^text-floor|^region|^first-region|^shown|^rows|^groups|^page|^svg|^surface/],
  ['Readers', /^decode|^brotli|^verify|^inspect|^polyfill|^source|png|^input|^image-source|^exif|^half-samples|^sample-|^admit|^ownership|^webp/],
  ['Lossy', /photo|vardct|varblock|dct|quant|^aq|^xyb|^opsin|^lossy|^noise|^lf-|^ac-|^coefficient|^reconstruct|^afv|^splines|^patch|^smooth|^hdr|^low|^band|^whole|^still|^texture|^rgb8|^hybrid|^block-split|^local|^fault|^limits|^effort|^preparation|^search/],
  ['Lossless', /lossless|modular|^channel|^palette|^small-palette|^delta-palette|^implicit-palette|^squeeze|^planar|^weighted|^rct|^prefix|^ans|^entropy|^context-map|^exact|^sample|^graphics|^core-steps|^rapier/],
  ['The format and its writers', /^format|^container|^frame|^writer|^bits|^icc|^color|^header|^metadata|^toc|^section|^progressive|^layers|^jxl-size|^framing|^sha256|^author|^phone-container|^bytes|^common|^primitives|^records|^result|^identity|^describe|^encode-options|^upload|^storage|^serve|^delivery|^build-version|^index|^cli|^selftest|^edit|^bound|^options|^native|^ordinary|^feature|^first|^measured|^low|^author/],
];
const concernOf = path => {
  const name = basename(path).replace(/\.m?js$/, '');
  return (CONCERNS.find(([, rule]) => rule.test(name)) ?? ['Shared'])[0];
};
const ORDER = [...CONCERNS.map(([name]) => name), 'Shared', 'Examples and tools'];

const unreached = packageModules.filter(path => !byEntries.has(path) && !toolReached.has(path));
const toolOnly = packageModules.filter(path => !byEntries.has(path) && toolReached.has(path));
const testOnly = unreached.filter(path => testReached.has(path));
const usage = new Map(), testUsage = new Map();
const mark = (map, path, names) => { const set = map.get(path) ?? map.set(path, new Set()).get(path); for (const name of names) set.add(name); };
function noteImports(importer, map) {
  const info = parse(importer);
  for (const {specifier, names} of info.imports) { const target = resolveSpecifier(importer, specifier); if (target) mark(map, target, names); }
  for (const specifier of info.stars) { const target = resolveSpecifier(importer, specifier); if (target) mark(map, target, ['*star']); }
}
const sourceImporters = new Set([...byEntries, ...toolReached, ...toolRoots]);
for (const path of sourceImporters) noteImports(path, usage);
for (const path of sourceImporters) if (!isPackageModule(path)) for (const specifier of parse(path).literals) {
  const target = resolveSpecifier(path, specifier, 'computed'); if (target) mark(usage, target, ['*']);
}
for (const path of [...tests, ...testReached]) if (!sourceImporters.has(path)) noteImports(path, testUsage);
const surface = new Set(buildEntries.flatMap(entry => entry.files));
for (let changed = true; changed;) {
  changed = false;
  for (const path of sourceImporters) {
    const info = parse(path), names = usage.get(path);
    if (!names || !info.stars.length) continue;
    const passing = surface.has(path) || names.has('*') ? ['*'] : [...names].filter(name => !info.exports.has(name) && name !== '*star');
    for (const specifier of info.stars) {
      const target = resolveSpecifier(path, specifier); if (!target) continue;
      const before = usage.get(target)?.size ?? 0; mark(usage, target, passing); if ((usage.get(target)?.size ?? 0) !== before) changed = true;
    }
  }
}
const unusedExports = [], testOnlyExports = [];
for (const path of packageModules) {
  if (!byEntries.has(path) && !toolReached.has(path)) continue;
  if (surface.has(path)) continue;
  const info = parse(path), used = usage.get(path) ?? new Set(), tested = testUsage.get(path) ?? new Set();
  if (used.has('*')) continue;
  for (const name of info.exports) if (!used.has(name)) {
    (tested.has(name) || tested.has('*') ? testOnlyExports : unusedExports).push(`${path} ${name}`);
  }
}
const testsOfUnreached = tests.filter(test => {
  const targets = parse(test).edges.map(({specifier}) => resolveSpecifier(test, specifier)).filter(path => path && (isPackageModule(path)));
  return targets.length && targets.every(path => unreached.includes(path));
}).sort();

const kernelBuild = readFileSync(abs('images/build-jxl-kernels.mjs'), 'utf8');
const compiled = new Map();
for (const [, name] of kernelBuild.matchAll(/readWat\('([\w-]+)'\)/g)) compiled.set(name, ['KERNELS']);
const constants = Object.fromEntries([...kernelBuild.matchAll(/const (\w+) = '([\w-]+)'/g)].map(([, name, value]) => [name, value]));
const compiledC = new Map();
for (const [, name, , c] of kernelBuild.matchAll(/\['([\w-]+)', \[[^\]]*\], '[^']*'(, (\w+|'[\w-]+'))?\]/g)) {
  compiled.set(name, ['KERNELS']);
  const source = !c ? name : /^'/.test(c) ? c.slice(1, -1) : constants[c];
  compiledC.set(source, [...new Set([...(compiledC.get(source) ?? []), 'KERNELS'])]);
}
for (const [, name, symbol] of kernelBuild.matchAll(/\[\['([\w-]+)', '([A-Z0-9_]+)'\]/g)) compiled.set(name, [...(compiled.get(name) ?? []), symbol]);
for (const [, name, symbol] of kernelBuild.matchAll(/, \['([\w-]+)', '([A-Z0-9_]+)'\]/g)) compiled.set(name, [...(compiled.get(name) ?? []), symbol]);
const metric = /metricSource\('([\w-]+)'/g; for (const [, name] of kernelBuild.matchAll(metric)) compiled.set(name, [...new Set([...(compiled.get(name) ?? []), 'KERNELS'])]);
compiled.set('decode-kernels', [...new Set([...(compiled.get('decode-kernels') ?? []), 'REBUILD_KERNELS'])]);
compiled.set('unified-meter', ['BESPOKE_METER']);
const symbolUsers = new Map();
for (const path of byEntries) for (const {names} of parse(path).imports) for (const name of names) symbolUsers.set(name, (symbolUsers.get(name) ?? 0) + 1);
const kernelSources = tracked.filter(path => /^images\/jxl\/[^/]+\.(wat|c|h)$/.test(path)).sort();
const idleKernels = [];
for (const path of kernelSources) {
  const name = basename(path).replace(/\.(wat|c|h)$/, '');
  if (path.endsWith('.h')) { if (!kernelBuild.includes(basename(path))) idleKernels.push(`${path}: the kernel build never reads it`); continue; }
  const symbols = path.endsWith('.c') ? compiledC.get(name) : compiled.get(name);
  if (!symbols) idleKernels.push(`${path}: the kernel build never compiles it`);
  else if (!symbols.some(symbol => symbolUsers.get(symbol))) idleKernels.push(`${path}: compiled into ${symbols.join(', ')}, which no entry's module imports`);
}
const stager = existsSync(abs('tools/stage-jxl-repo.mjs')) ? readFileSync(abs('tools/stage-jxl-repo.mjs'), 'utf8') : '';
const named = file => build.text.includes(`'${basename(file)}'`) || build.text.includes(`/${basename(file)}'`) || stager.includes(basename(file));
const declarations = new Set(), queue = tracked.filter(path => /^images\/jxl\/v7\/[^/]+\.d\.mts$/.test(path));
while (queue.length) {
  const path = queue.pop(); if (declarations.has(path)) continue; declarations.add(path);
  for (const [, specifier] of readFileSync(abs(path), 'utf8').matchAll(/from ['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const target = rel(resolve(dirname(abs(path)), specifier.replace(/\.mjs$/, '.d.mts'))); if (trackedSet.has(target)) queue.push(target);
  }
}
const shippedExamples = new Set(tracked.filter(path => EXAMPLE.test(path) && EXAMPLES.some(name => path === `${V7}/examples/${name}` || path.startsWith(`${V7}/examples/${name}/`))));
const unloaded = tracked.filter(path => path.startsWith(CODEC + '/') && !TEST.test(path) && !PUBLIC_COPY.test(path) && !/\/(jobs|github|skills)\//.test(path)
  && !isPackageModule(path) && !EXAMPLE.test(path) && !declarations.has(path) && !(/\.(wat|c|h)$/.test(path) && /^images\/jxl\/[^/]+$/.test(path)) && !named(path)).sort();
const idleExamples = tracked.filter(path => EXAMPLE.test(path) && !shippedExamples.has(path) && !TEST.test(path)).sort();
const looseImports = packageModules.filter(path => byEntries.has(path) && parse(path).loose.length).map(path => `${path}: ${parse(path).loose.length} import() with a computed specifier`);

const importers = new Map();
for (const path of sourceImporters) for (const {specifier} of parse(path).edges) {
  const target = resolveSpecifier(path, specifier); if (target && isPackageModule(target) && target !== path) (importers.get(target) ?? importers.set(target, new Set()).get(target)).add(path);
}

const short = path => path.replace(/^images\/jxl\//, '');
const out = [];
out.push('# rapier-jxl source map', '',
  'Generated by `node repo/tools/jxl-map.mjs` from the package\'s exports, every condition, and the build\'s entry lists',
  '(`repo/tools/jxl7-build.mjs`). Never edit it by hand: change the module\'s first comment and run the tool;',
  '`--check` refuses a stale map. Paths are under `repo/images/jxl/`. Edges are static imports and re-exports, literal',
  'dynamic imports and `new URL(..., import.meta.url)` worker and helper loads, with the build\'s aliases. A module the',
  'graph reaches may still be cut from a file by the build\'s defines; the bundle\'s own inputs are in `sizes.json`.', '');
out.push('## Public entries', '', '| Entry | Source | Conditions | Modules |', '| --- | --- | --- | --- |');
for (const record of publics.values()) out.push(`| \`${record.entry}\` | ${[...record.files].map(f => '`' + short(f) + '`').join(', ').slice(0, 120)}${record.files.size > 3 ? ' ...' : ''} | ${[...record.conditions].join(', ')} | ${record.modules.size} |`);
out.push('', 'Worker and helper files the build compiles, each reached by URL from the entries that start it:', '');
for (const entry of buildEntries.filter(entry => !entry.entry)) {
  const starters = [...publics.values()].filter(record => record.modules.has(entry.file)).map(record => '`' + record.entry + '`');
  out.push(`- \`${short(entry.file)}\` (${entry.build}): ${starters.length ? starters.join(', ') : 'no public entry starts it'}; ${entryReach.get(entry.build).size} modules.`);
}
out.push('', '## What each entry reaches, by concern', '');
for (const record of publics.values()) {
  out.push(`### \`${record.entry}\``, '');
  const groups = new Map();
  for (const path of [...record.modules].sort()) { const concern = EXAMPLE.test(path) || !isPackageModule(path) ? 'Examples and tools' : concernOf(path); (groups.get(concern) ?? groups.set(concern, []).get(concern)).push(path); }
  for (const concern of ORDER) if (groups.has(concern)) out.push(`- ${concern} (${groups.get(concern).length}): ${groups.get(concern).map(p => short(p).replace(/\.m?js$/, '')).join(', ')}`);
  out.push('');
}
out.push('## Modules, by concern', '', 'One line each, from the module\'s first comment; the count is how many public entries reach it.', '');
const catalog = new Map();
for (const path of packageModules) (catalog.get(concernOf(path)) ?? catalog.set(concernOf(path), []).get(concernOf(path))).push(path);
for (const concern of ORDER) if (catalog.has(concern)) {
  out.push(`### ${concern}`, '');
  for (const path of catalog.get(concern)) {
    const count = [...publics.values()].filter(record => record.modules.has(path)).length;
    const where = count ? `${count}` : toolReached.has(path) ? 'tools only' : testReached.has(path) ? 'tests only' : 'nothing';
    out.push(`- \`${short(path)}\` (${where}): ${lineOf.get(path) ?? ''}`);
  }
  out.push('');
}
const list = (title, why, items) => { out.push(`## ${title}`, '', why, ''); out.push(...(items.length ? items.map(item => `- ${item}`) : ['None.']), ''); };
list('Modules no entry and no tool reaches', 'Candidates to delete. A module only a test reaches is a question, not a deletion.',
  unreached.map(path => `\`${short(path)}\`${testReached.has(path) ? ' (a test imports it)' : ''}`));
list('Modules only tools reach', 'Build, check and measurement code: kept while its tool is kept.', toolOnly.map(path => '`' + short(path) + '`'));
list('Exports nothing imports', 'An export of a reached module that no module or tool imports (a public entry\'s file is its surface and is not listed). The function may still be used in its own module: then only the `export` keyword is idle.',
  unusedExports.map(item => '`' + short(item.split(' ')[0]) + '` ' + item.split(' ')[1]));
list('Exports only tests import', 'A question for each: the test proves a rule through it, or the export should go with its test.', testOnlyExports.map(item => '`' + short(item.split(' ')[0]) + '` ' + item.split(' ')[1]));
list('Tests that import only modules nothing reaches', 'They test code no entry ships.', testsOfUnreached.map(path => '`' + path.replace(/^images\/jxl\//, '') + '`'));
list('Kernels nothing instantiates', 'WebAssembly text and C sources in the package that the kernel build (`repo/images/build-jxl-kernels.mjs`) does not compile into a module an entry imports.', idleKernels.map(item => '`' + short(item.split(':')[0]) + '`:' + item.split(':').slice(1).join(':')));
const folders = new Map(), folderOf = path => { const [, prefix, rest] = /^(images\/jxl\/(?:v7\/)?)(.*)$/.exec(path); return rest.includes('/') ? prefix + rest.split('/')[0] + '/' : null; };
for (const path of unloaded) { const folder = folderOf(path); if (folder) folders.set(folder, (folders.get(folder) ?? 0) + 1); }
const unloadedLines = [...unloaded.filter(path => !folderOf(path)).map(path => '`' + short(path) + '`'),
  ...[...folders].map(([folder, count]) => `\`${short(folder)}\` (${count} files)`)].sort();
list('Package files no entry loads', 'Files in `repo/images/jxl/` (outside tests, `public/`, `v7/jobs/`, `v7/github/` and `v7/skills/`) that are not a reached module, a shipped declaration, a kernel source, or a file the build or the stager names.', unloadedLines);
list('Examples the package does not ship', 'Files in `v7/examples/` outside the build\'s EXAMPLES list (the numbered examples drive tests).', idleExamples.map(path => '`' + short(path) + '`'));
list('Computed dynamic imports', 'The graph cannot follow these; their targets are named by hand where they matter.', looseImports);
const doc = out.join('\n').replace(/\n+$/, '') + '\n';

const json = {publics: [...publics.values()].map(r => ({entry: r.entry, files: [...r.files], conditions: [...r.conditions], modules: [...r.modules].sort()})),
  unreached, toolOnly, testOnly, unusedExports, testOnlyExports, testsOfUnreached, idleKernels, unloaded, idleExamples, looseImports,
  sizes: packageModules.map(path => [path, statSync(abs(path)).size]).sort((a, b) => b[1] - a[1]),
  importers: packageModules.map(path => [path, importers.get(path)?.size ?? 0]).sort((a, b) => b[1] - a[1]),
  lines: Object.fromEntries(lineOf), missing};

if (missing.length && !process.argv.includes('--json')) {
  console.error('A module has no first comment to give the map its line; write one in the module:\n' + missing.map(m => '  ' + m).join('\n'));
  process.exit(1);
}
if (process.argv.includes('--json')) process.stdout.write(JSON.stringify(json, null, 1) + '\n');
else if (process.argv.includes('--check')) {
  const current = existsSync(MAP) ? readFileSync(MAP, 'utf8') : '';
  if (current !== doc) { console.error('docs/rapier-jxl-map.md is stale: run node repo/tools/jxl-map.mjs'); process.exit(1); }
  console.log('docs/rapier-jxl-map.md is current: ' + packageModules.length + ' modules, ' + publics.size + ' public entries.');
} else {
  writeFileSync(MAP, doc);
  console.log(`docs/rapier-jxl-map.md: ${packageModules.length} modules, ${publics.size} public entries; ${unreached.length} reached by nothing, ${toolOnly.length} by tools only, ${unusedExports.length} exports nothing imports.`);
}
