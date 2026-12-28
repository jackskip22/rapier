#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {constants, existsSync, readFileSync} from 'node:fs';
import {mkdir, lstat, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OWN_ROOT = existsSync(join(HERE, '../package.json')) && existsSync(join(HERE, '../skills/rapier-math/SKILL.md'))
  ? resolve(HERE, '..') : HERE;
const PLACES = ['html', 'npm', 'react', 'vue', 'svelte', 'astro', 'next', 'agents'];
const NOFOLLOW = constants.O_NOFOLLOW || 0;
const usage = 'usage: rapier-math add [place] [--path <dir>] [--from <spec>] [--json]\n       rapier-math remove [place] [--path <dir>] [--json]';

const fault = (code, message, hint) => Object.assign(new Error(message), {code, ...(hint ? {hint} : {})});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function setupArguments(argv) {
  const [command, ...rest] = argv, options = {command, path: process.cwd(), json: false};
  for (let at = 0; at < rest.length; at++) {
    const token = rest[at];
    if (token === '--json') options.json = true;
    else if ((token === '--path' || token === '--from') && rest[at + 1] !== undefined) options[token.slice(2)] = rest[++at];
    else if (!token.startsWith('--') && options.place === undefined) options.place = token;
    else throw fault('MATH_OPTIONS', usage, 'Valid places: ' + PLACES.join(', ') + '. Omit place to detect automatically.');
  }
  if (options.place !== undefined && !PLACES.includes(options.place))
    throw fault('MATH_OPTIONS', 'Unknown place: ' + options.place, 'Choose one of: ' + PLACES.join(', ') + ', or omit place to detect automatically.');
  options.directory = resolve(options.path);
  return options;
}

async function destinationPath(root, name, create) {
  const parts = name.split('/'); let directory = root;
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    if (create) await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await lstat(directory).catch(error => { if (!create && error.code === 'ENOENT') return null; throw error; });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fault('MATH_SETUP', 'Project directories cannot traverse symbolic links: ' + name);
  }
  return join(directory, parts.at(-1));
}

function readOwnMeta() {
  const pkgPath = join(OWN_ROOT, 'package.json');
  if (existsSync(pkgPath)) return JSON.parse(readFileSync(pkgPath, 'utf8'));
  const classic = readFileSync(join(OWN_ROOT, 'classic.js'), 'utf8');
  const version = /version:\s*'([^']+)'/.exec(classic)?.[1] || '3.1.1';
  return {name: 'rapier-math', version};
}

function readClassicBytes() {
  const staged = join(OWN_ROOT, 'dist/rapier-math.js');
  if (existsSync(staged)) return readFileSync(staged);
  throw fault('MATH_SETUP', 'Classic bundle dist/rapier-math.js is missing from this package.', 'Run from the built rapier-math package.');
}

function readProject(directory) {
  const pkgPath = join(directory, 'package.json');
  if (!existsSync(pkgPath)) return {pkg: null, deps: {}, isTs: false};
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); }
  catch { throw fault('MATH_SETUP', 'Invalid JSON in ' + pkgPath, 'Fix package.json syntax and rerun `npx rapier-math add`.'); }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
    throw fault('MATH_SETUP', 'package.json must contain a JSON object', 'Fix package.json and rerun `npx rapier-math add`.');
  const deps = {...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies};
  const isTs = existsSync(join(directory, 'tsconfig.json')) || Boolean(deps.typescript);
  return {pkg, deps, isTs};
}

function detectPlace(directory, {pkg, deps}) {
  const has = list => list.some(name => existsSync(join(directory, name)));
  if (!pkg) return 'html';
  if (deps.next || has(['next.config.mjs', 'next.config.js', 'next.config.ts', 'next.config.cjs'])) return 'next';
  if (deps.astro || has(['astro.config.mjs', 'astro.config.js', 'astro.config.ts'])) return 'astro';
  if (deps['@sveltejs/kit'] || deps.svelte || has(['svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts'])) return 'svelte';
  if (deps.nuxt || deps.vue) return 'vue';
  if (deps.react || deps['react-dom'] || deps.preact) return 'react';
  return 'npm';
}

function reactTemplate(ts, client) {
  const head = client ? "'use client';\n" : '';
  if (ts) return `${head}import {useEffect, useMemo, useRef} from 'react';
import {render, observe} from 'rapier-math';

export function Equation({source, displayMode = false}: {source: string; displayMode?: boolean}) {
  const ref = useRef<HTMLSpanElement>(null);
  const result = useMemo(() => {
    try { return render(source, {displayMode}); }
    catch { return null; }
  }, [source, displayMode]);
  const svg = result && result.errors.length === 0 ? result.svg : null;
  useEffect(() => {
    if (ref.current && svg) return observe(ref.current);
  }, [svg]);
  if (!svg) return <code>{source}</code>;
  return <span ref={ref} dangerouslySetInnerHTML={{__html: svg}} />;
}
`;
  return `${head}import {useEffect, useMemo, useRef} from 'react';
import {render, observe} from 'rapier-math';

export function Equation({source, displayMode = false}) {
  const ref = useRef(null);
  const result = useMemo(() => {
    try { return render(source, {displayMode}); }
    catch { return null; }
  }, [source, displayMode]);
  const svg = result && result.errors.length === 0 ? result.svg : null;
  useEffect(() => {
    if (ref.current && svg) return observe(ref.current);
  }, [svg]);
  if (!svg) return <code>{source}</code>;
  return <span ref={ref} dangerouslySetInnerHTML={{__html: svg}} />;
}
`;
}

const vueTemplate = ts => `<script setup${ts ? ' lang="ts"' : ''}>
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch} from 'vue';
import {render, observe} from 'rapier-math';

const props = defineProps({
  source: {type: String, required: true},
  displayMode: {type: Boolean, default: false},
});

const root = ref${ts ? '<HTMLElement | null>' : ''}(null);
let stop = () => {};

const svg = computed(() => {
  try {
    const result = render(props.source, {displayMode: props.displayMode});
    return result.errors.length === 0 ? result.svg : null;
  } catch { return null; }
});

function syncObserver() {
  stop(); stop = () => {};
  if (root.value && svg.value) stop = observe(root.value);
}

onMounted(syncObserver);
watch(svg, () => { nextTick(syncObserver); });
onBeforeUnmount(() => { stop(); stop = () => {}; });
</script>

<template>
  <span v-if="svg" ref="root" v-html="svg"></span>
  <code v-else>{{ props.source }}</code>
</template>
`;

function svelteTemplate(svelte5, ts) {
  if (svelte5) return `<script${ts ? ' lang="ts"' : ''}>
  import {render, observe} from 'rapier-math';

  let {source = '', displayMode = false} = $props();
  let root${ts ? ': HTMLElement | undefined' : ''} = $state();
  let svg = $derived.by(() => {
    try {
      const result = render(source, {displayMode});
      return result.errors.length === 0 ? result.svg : null;
    } catch { return null; }
  });

  $effect(() => {
    if (root && svg) return observe(root);
  });
</script>

{#if svg}
  <span bind:this={root}>{@html svg}</span>
{:else}
  <code>{source}</code>
{/if}
`;
  return `<script>
  import {afterUpdate, onDestroy} from 'svelte';
  import {render, observe} from 'rapier-math';

  export let source = '';
  export let displayMode = false;

  let root;
  let stop = () => {};
  $: svg = (() => {
    try {
      const result = render(source, {displayMode});
      return result.errors.length === 0 ? result.svg : null;
    } catch { return null; }
  })();

  afterUpdate(() => {
    stop(); stop = () => {};
    if (root && svg) stop = observe(root);
  });
  onDestroy(() => { stop(); });
</script>

{#if svg}
  <span bind:this={root}>{@html svg}</span>
{:else}
  <code>{source}</code>
{/if}
`;
}

const ASTRO_TEMPLATE = `---
import {render} from 'rapier-math';

const {source = '', displayMode = false} = Astro.props;
let svg = null;
try {
  const result = render(source, {displayMode});
  if (result.errors.length === 0) svg = result.svg;
} catch {}
---
{svg ? <span data-rapier-equation set:html={svg} /> : <code>{source}</code>}
<script>
  import {observe} from 'rapier-math';
  const stop = observe(document.body);
  addEventListener('pagehide', () => stop(), {once: true});
</script>
`;

function npmTemplate(ts) {
  if (ts) return `import {render, renderToString, parse, fit, observe, type RenderOptions, type RenderResult} from 'rapier-math';
export {render, renderToString, parse, fit, observe};

export function typeset(source: string, options?: RenderOptions): RenderResult {
  return render(source, options);
}
`;
  return `import {render, renderToString, parse, fit, observe} from 'rapier-math';
export {render, renderToString, parse, fit, observe};

export function typeset(source, options) {
  return render(source, options);
}
`;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Equation</title>
<div id="equation"></div>
<script src="./rapier-math.js"></script>
<script>
const source = String.raw\`\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}\`;
const target = document.querySelector('#equation');
const result = RapierMath.render(source, {displayMode: true});
if (result.errors.length) target.textContent = source;
else {
  target.innerHTML = result.svg;
  const stop = RapierMath.observe(target);
  addEventListener('pagehide', () => stop(), {once: true});
}
</script>
</html>
`;

function plannedFiles(directory, place, {deps, isTs}) {
  const hasSrc = existsSync(join(directory, 'src'));
  const skillBytes = readFileSync(join(OWN_ROOT, 'skills/rapier-math/SKILL.md'));
  const list = [{rel: '.agents/skills/rapier-math/SKILL.md', bytes: skillBytes}];
  if (place === 'agents') return list;
  if (place === 'html') {
    const htmlBytes = Buffer.from(HTML_TEMPLATE, 'utf8');
    const indexPath = join(directory, 'index.html');
    const htmlRel = !existsSync(indexPath) || sha256(readFileSync(indexPath)) === sha256(htmlBytes) ? 'index.html' : 'rapier-math.html';
    return [{rel: 'rapier-math.js', bytes: readClassicBytes()}, {rel: htmlRel, bytes: htmlBytes, removeCandidates: ['index.html', 'rapier-math.html']}, ...list];
  }
  if (place === 'npm') {
    const rel = (hasSrc ? 'src/' : '') + 'rapier-math' + (isTs ? '.ts' : '.mjs');
    return [{rel, bytes: Buffer.from(npmTemplate(isTs), 'utf8'),
      removeCandidates: ['src/rapier-math.ts', 'src/rapier-math.mjs', 'rapier-math.ts', 'rapier-math.mjs'],
      matchers: [npmTemplate(true), npmTemplate(false)]}, ...list];
  }
  if (place === 'react' || place === 'next') {
    const client = place === 'next';
    const ext = isTs ? '.tsx' : '.jsx';
    const prefix = place === 'next' ? (hasSrc ? 'src/components/' : 'components/') : (existsSync(join(directory, 'src/components')) ? 'src/components/' : hasSrc ? 'src/' : 'components/');
    return [{rel: prefix + 'Equation' + ext, bytes: Buffer.from(reactTemplate(isTs, client), 'utf8'),
      removeCandidates: ['src/components/Equation.tsx', 'src/components/Equation.jsx', 'src/Equation.tsx', 'src/Equation.jsx', 'components/Equation.tsx', 'components/Equation.jsx'],
      matchers: [reactTemplate(true, client), reactTemplate(false, client)]}, ...list];
  }
  if (place === 'vue') {
    const prefix = hasSrc ? 'src/components/' : 'components/';
    return [{rel: prefix + 'Equation.vue', bytes: Buffer.from(vueTemplate(isTs), 'utf8'),
      removeCandidates: ['src/components/Equation.vue', 'components/Equation.vue'],
      matchers: [vueTemplate(true), vueTemplate(false)]}, ...list];
  }
  if (place === 'svelte') {
    const svelte5 = /^\D*5\b/.test(String(deps.svelte || ''));
    const prefix = existsSync(join(directory, 'src/lib')) || deps['@sveltejs/kit'] ? 'src/lib/' : hasSrc ? 'src/' : '';
    return [{rel: prefix + 'Equation.svelte', bytes: Buffer.from(svelteTemplate(svelte5, svelte5 && isTs), 'utf8'),
      removeCandidates: ['src/lib/Equation.svelte', 'src/Equation.svelte', 'Equation.svelte'],
      matchers: [svelteTemplate(true, true), svelteTemplate(true), svelteTemplate(false)]}, ...list];
  }
  return [{rel: 'src/components/Equation.astro', bytes: Buffer.from(ASTRO_TEMPLATE, 'utf8'),
    removeCandidates: ['src/components/Equation.astro', 'components/Equation.astro']}, ...list];
}

async function installDependency(directory, ownPkg, fromSpec) {
  const installedPkg = join(directory, 'node_modules', ownPkg.name, 'package.json');
  if (!fromSpec && existsSync(installedPkg)) {
    try {
      if (JSON.parse(readFileSync(installedPkg, 'utf8')).name === ownPkg.name) {
        const pkgPath = join(directory, 'package.json');
        const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
        if (!pkg.dependencies?.[ownPkg.name] && !pkg.devDependencies?.[ownPkg.name]) {
          pkg.dependencies = {...pkg.dependencies, [ownPkg.name]: '^' + ownPkg.version};
          await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
        }
        return 'existing';
      }
    } catch {}
  }
  const spec = fromSpec ? (/^(?:https?:|git\+|npm:|@|[A-Za-z0-9._-]+@)/.test(fromSpec) && !existsSync(fromSpec) ? fromSpec : resolve(fromSpec)) : ownPkg.name + '@^' + ownPkg.version;
  const [cmd, args] = existsSync(join(directory, 'pnpm-lock.yaml')) ? ['pnpm', ['add', spec]]
    : existsSync(join(directory, 'yarn.lock')) ? ['yarn', ['add', spec]]
    : existsSync(join(directory, 'bun.lock')) || existsSync(join(directory, 'bun.lockb')) ? ['bun', ['add', spec]]
    : ['npm', ['install', '--no-audit', '--no-fund', spec]];
  const run = process.platform === 'win32' ? spawnSync([cmd, ...args.map(arg => `"${arg}"`)].join(' '), {cwd: directory, encoding: 'utf8', shell: true})
    : spawnSync(cmd, args, {cwd: directory, encoding: 'utf8'});
  if (run.status !== 0)
    throw fault('MATH_INSTALL', (run.stderr || run.stdout || cmd + ' failed').trim().split('\n').slice(-4).join(' '),
      'Check network access or pass a local tarball with `--from <path>`.');
  return cmd;
}

async function writeManaged(root, rel, bytes) {
  const path = await destinationPath(root, rel, true);
  const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink()) throw fault('MATH_SETUP', 'Refusing non-regular target file: ' + rel);
    const current = await readFile(path);
    return sha256(current) === sha256(bytes) ? 'kept' : 'preserved';
  }
  const staged = join(dirname(path), '.rapier-add-' + randomBytes(12).toString('hex'));
  const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o644);
  try { await handle.writeFile(bytes); } finally { await handle.close(); }
  await rename(staged, path);
  return 'written';
}

async function pruneEmptyParents(root, rel) {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length) {
    const dir = join(root, ...parts);
    const entries = await readdir(dir).catch(() => ['keep']);
    if (entries.length) break;
    await rmdir(dir).catch(() => {});
    parts.pop();
  }
}

export async function add(argv) {
  const options = setupArguments(['add', ...argv]);
  await mkdir(options.directory, {recursive: true});
  const directory = await realpath(options.directory);
  const ownPkg = readOwnMeta();
  const info = readProject(directory);
  const place = options.place || detectPlace(directory, info);
  if (!['html', 'agents'].includes(place) && !info.pkg)
    throw fault('MATH_SETUP', 'No package.json in ' + directory + ' for place `' + place + '`', 'Run `npm init -y` first, or omit `' + place + '` for plain HTML.');
  const installed = ['html', 'agents'].includes(place) ? 'static' : await installDependency(directory, ownPkg, options.from);
  const written = [], kept = [], preserved = [];
  for (const item of plannedFiles(directory, place, info)) {
    const state = await writeManaged(directory, item.rel, item.bytes);
    if (state === 'written') written.push(item.rel);
    else if (state === 'kept') kept.push(item.rel);
    else preserved.push(item.rel);
  }
  const summary = {type: 'add', package: ownPkg.name, version: ownPkg.version, place, directory, installed, written, kept, preserved};
  if (options.json) console.log(JSON.stringify(summary));
  else console.log(`${ownPkg.name}: configured ${place} in ${directory}` + (written.length ? ` (wrote ${written.join(', ')})` : '') + (preserved.length ? ` (preserved ${preserved.join(', ')})` : ''));
  return summary;
}

export async function remove(argv) {
  const options = setupArguments(['remove', ...argv]);
  if (!existsSync(options.directory)) throw fault('MATH_SETUP', 'Directory does not exist: ' + options.directory);
  const directory = await realpath(options.directory);
  const ownPkg = readOwnMeta();
  const info = readProject(directory);
  const place = options.place || detectPlace(directory, info);
  const removed = [], preserved = [];
  const seen = new Set();
  for (const item of plannedFiles(directory, place, info)) {
    const hashes = new Set([sha256(item.bytes), ...(item.matchers || []).map(text => sha256(Buffer.from(text, 'utf8')))]);
    for (const rel of item.removeCandidates || [item.rel]) {
      if (seen.has(rel)) continue;
      seen.add(rel);
      const path = await destinationPath(directory, rel, false);
      if (!path) continue;
      const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!stat || !stat.isFile() || stat.isSymbolicLink()) continue;
      const current = await readFile(path);
      if (hashes.has(sha256(current))) {
        await rm(path);
        await pruneEmptyParents(directory, rel);
        removed.push(rel);
      } else if (rel !== 'index.html') preserved.push(rel);
    }
  }
  const summary = {type: 'remove', package: ownPkg.name, version: ownPkg.version, place, directory, removed, preserved};
  if (options.json) console.log(JSON.stringify(summary));
  else console.log(`${ownPkg.name}: removed ${removed.length} file(s) from ${directory}` + (preserved.length ? ` (preserved edited ${preserved.join(', ')})` : ''));
  return summary;
}

async function main(argv) {
  const json = argv.includes('--json');
  try {
    const [command, ...rest] = argv;
    if (argv.includes('--help')) console.log(usage);
    else if (command === 'add') await add(rest);
    else if (command === 'remove') await remove(rest);
    else throw fault('MATH_OPTIONS', usage, 'Run `npx rapier-math add` in your project directory.');
  } catch (error) {
    process.exitCode = 1;
    if (json) console.log(JSON.stringify({type: 'error', error: {code: error.code || 'MATH_ERROR', message: error.message, ...(error.hint ? {hint: error.hint} : {})}}));
    else console.error(error.message + (error.hint ? '\n' + error.hint : ''));
  }
}

if (process.argv[1] && await realpath(fileURLToPath(import.meta.url)) === await realpath(process.argv[1]).catch(() => null)) {
  await main(process.argv.slice(2));
}
