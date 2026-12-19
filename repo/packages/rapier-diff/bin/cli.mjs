#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {constants, existsSync, readFileSync} from 'node:fs';
import {mkdir, lstat, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const OWN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLACES = ['html', 'npm', 'react', 'vue', 'svelte', 'astro', 'next', 'agents'];
const HTML_MODULES = ['index.mjs', 'diff.mjs', 'merge.mjs', 'walk.mjs', 'tokens.mjs', 'matching.mjs', 'moves.mjs', 'concerns.mjs', 'structure.mjs', 'html.mjs', 'review.mjs', 'restore.mjs', 'lines.mjs', 'patch.mjs', 'summary.mjs', 'markdown.mjs', 'js.mjs'];
const NOFOLLOW = constants.O_NOFOLLOW || 0;
const usage = 'usage: rapier-diff add [place] [--path <dir>] [--from <spec>] [--json]\n       rapier-diff remove [place] [--path <dir>] [--json]';

const fault = (code, message, hint) => Object.assign(new Error(message), {code, ...(hint ? {hint} : {})});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function setupArguments(argv) {
  const [command, ...rest] = argv, options = {command, path: process.cwd(), json: false};
  for (let at = 0; at < rest.length; at++) {
    const token = rest[at];
    if (token === '--json') options.json = true;
    else if ((token === '--path' || token === '--from') && rest[at + 1] !== undefined) options[token.slice(2)] = rest[++at];
    else if (!token.startsWith('--') && options.place === undefined) options.place = token;
    else throw fault('DIFF_OPTIONS', usage, 'Valid places: ' + PLACES.join(', ') + '. Omit place to detect automatically.');
  }
  if (options.place !== undefined && !PLACES.includes(options.place))
    throw fault('DIFF_OPTIONS', 'Unknown place: ' + options.place, 'Choose one of: ' + PLACES.join(', ') + ', or omit place to detect automatically.');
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
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fault('DIFF_SETUP', 'Project directories cannot traverse symbolic links: ' + name);
  }
  return join(directory, parts.at(-1));
}

function readProject(directory) {
  const pkgPath = join(directory, 'package.json');
  if (!existsSync(pkgPath)) return {pkg: null, deps: {}, isTs: false};
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); }
  catch { throw fault('DIFF_SETUP', 'Invalid JSON in ' + pkgPath, 'Fix package.json syntax and rerun `npx rapier-diff add`.'); }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
    throw fault('DIFF_SETUP', 'package.json must contain a JSON object', 'Fix package.json and rerun `npx rapier-diff add`.');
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

function reactTemplate(ts) {
  if (ts) return `import {useMemo} from 'react';
import {diff, type DiffOptions} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';

export interface DiffViewProps {
  before: string;
  after: string;
  as?: DiffOptions['as'];
}

export function DiffView({before, after, as = 'auto'}: DiffViewProps) {
  const html = useMemo(() => toHTML(before, after, diff(before, after, {as})), [before, after, as]);
  return <div className="rapier-diff" style={{whiteSpace: 'pre-wrap'}} dangerouslySetInnerHTML={{__html: html}} />;
}
`;
  return `import {useMemo} from 'react';
import {diff} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';

export function DiffView({before, after, as = 'auto'}) {
  const html = useMemo(() => toHTML(before, after, diff(before, after, {as})), [before, after, as]);
  return <div className="rapier-diff" style={{whiteSpace: 'pre-wrap'}} dangerouslySetInnerHTML={{__html: html}} />;
}
`;
}

const VUE_TEMPLATE = `<script setup>
import {computed} from 'vue';
import {diff} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';

const props = defineProps({
  before: {type: String, required: true},
  after: {type: String, required: true},
  as: {type: String, default: 'auto'},
});

const html = computed(() => toHTML(props.before, props.after, diff(props.before, props.after, {as: props.as})));
</script>

<template>
  <div class="rapier-diff" style="white-space:pre-wrap" v-html="html"></div>
</template>
`;

function svelteTemplate(svelte5) {
  if (svelte5) return `<script>
  import {diff} from 'rapier-diff';
  import {toHTML} from 'rapier-diff/html';

  let {before = '', after = '', mode = 'auto'} = $props();
  let html = $derived(toHTML(before, after, diff(before, after, {as: mode})));
</script>

<div class="rapier-diff" style="white-space:pre-wrap">{@html html}</div>
`;
  return `<script>
  import {diff} from 'rapier-diff';
  import {toHTML} from 'rapier-diff/html';

  export let before = '';
  export let after = '';
  export let mode = 'auto';

  $: html = toHTML(before, after, diff(before, after, {as: mode}));
</script>

<div class="rapier-diff" style="white-space:pre-wrap">{@html html}</div>
`;
}

const ASTRO_TEMPLATE = `---
import {diff} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';

const {before = '', after = '', as = 'auto'} = Astro.props;
const html = toHTML(before, after, diff(before, after, {as}));
---
<div class="rapier-diff" style="white-space:pre-wrap" set:html={html} />
`;

function npmTemplate(ts) {
  if (ts) return `import {diff, merge, type DiffOptions, type DiffResult} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';
import {restore} from 'rapier-diff/restore';
export {diff, merge, toHTML, restore};

export function compareText(before: string, after: string, options?: DiffOptions): DiffResult & {html: string} {
  const result = diff(before, after, options);
  return {...result, html: toHTML(before, after, result)};
}
`;
  return `import {diff, merge} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';
import {restore} from 'rapier-diff/restore';
export {diff, merge, toHTML, restore};

export function compareText(before, after, options) {
  const result = diff(before, after, options);
  return {...result, html: toHTML(before, after, result)};
}
`;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Compare</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem}#diff{white-space:pre-wrap}del{background:#f9e1df}ins{background:#ddf4e0;text-decoration:none}</style>
<div id="diff"></div>
<script type="module">
import {diff} from './rapier-diff/index.mjs';
import {toHTML} from './rapier-diff/html.mjs';

const before = 'Check the draft before Friday.\\n';
const after = 'Check the final draft before Monday.\\n';
document.querySelector('#diff').innerHTML = toHTML(before, after, diff(before, after));
</script>
</html>
`;

function plannedFiles(directory, place, {deps, isTs}) {
  const hasSrc = existsSync(join(directory, 'src'));
  const skillBytes = readFileSync(join(OWN_ROOT, 'skills/rapier-diff/SKILL.md'));
  const list = [{rel: '.agents/skills/rapier-diff/SKILL.md', bytes: skillBytes}];
  if (place === 'agents') return list;
  if (place === 'html') {
    const htmlBytes = Buffer.from(HTML_TEMPLATE, 'utf8');
    const indexPath = join(directory, 'index.html');
    const htmlRel = !existsSync(indexPath) || sha256(readFileSync(indexPath)) === sha256(htmlBytes) ? 'index.html' : 'rapier-diff.html';
    const mods = HTML_MODULES.map(name => ({rel: 'rapier-diff/' + name, bytes: readFileSync(join(OWN_ROOT, name))}));
    return [...mods, {rel: htmlRel, bytes: htmlBytes, removeCandidates: ['index.html', 'rapier-diff.html']}, ...list];
  }
  if (place === 'npm') {
    const rel = (hasSrc ? 'src/' : '') + 'rapier-diff' + (isTs ? '.ts' : '.mjs');
    return [{rel, bytes: Buffer.from(npmTemplate(isTs), 'utf8'),
      removeCandidates: ['src/rapier-diff.ts', 'src/rapier-diff.mjs', 'rapier-diff.ts', 'rapier-diff.mjs'],
      matchers: [npmTemplate(true), npmTemplate(false)]}, ...list];
  }
  if (place === 'react' || place === 'next') {
    const ext = isTs ? '.tsx' : '.jsx';
    const prefix = place === 'next' ? (hasSrc ? 'src/components/' : 'components/') : (existsSync(join(directory, 'src/components')) ? 'src/components/' : hasSrc ? 'src/' : 'components/');
    return [{rel: prefix + 'DiffView' + ext, bytes: Buffer.from(reactTemplate(isTs), 'utf8'),
      removeCandidates: ['src/components/DiffView.tsx', 'src/components/DiffView.jsx', 'src/DiffView.tsx', 'src/DiffView.jsx', 'components/DiffView.tsx', 'components/DiffView.jsx'],
      matchers: [reactTemplate(true), reactTemplate(false)]}, ...list];
  }
  if (place === 'vue') {
    const prefix = hasSrc ? 'src/components/' : 'components/';
    return [{rel: prefix + 'DiffView.vue', bytes: Buffer.from(VUE_TEMPLATE, 'utf8'),
      removeCandidates: ['src/components/DiffView.vue', 'components/DiffView.vue']}, ...list];
  }
  if (place === 'svelte') {
    const svelte5 = /^\D*5\b/.test(String(deps.svelte || ''));
    const prefix = existsSync(join(directory, 'src/lib')) || deps['@sveltejs/kit'] ? 'src/lib/' : hasSrc ? 'src/' : '';
    return [{rel: prefix + 'DiffView.svelte', bytes: Buffer.from(svelteTemplate(svelte5), 'utf8'),
      removeCandidates: ['src/lib/DiffView.svelte', 'src/DiffView.svelte', 'DiffView.svelte'],
      matchers: [svelteTemplate(true), svelteTemplate(false)]}, ...list];
  }
  return [{rel: 'src/components/DiffView.astro', bytes: Buffer.from(ASTRO_TEMPLATE, 'utf8'),
    removeCandidates: ['src/components/DiffView.astro', 'components/DiffView.astro']}, ...list];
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
  const run = spawnSync(cmd, args, {cwd: directory, encoding: 'utf8'});
  if (run.status !== 0)
    throw fault('DIFF_INSTALL', (run.stderr || run.stdout || cmd + ' failed').trim().split('\n').slice(-4).join(' '),
      'Check network access or pass a local tarball with `--from <path>`.');
  return cmd;
}

async function writeManaged(root, rel, bytes) {
  const path = await destinationPath(root, rel, true);
  const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink()) throw fault('DIFF_SETUP', 'Refusing non-regular target file: ' + rel);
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
  const ownPkg = JSON.parse(await readFile(join(OWN_ROOT, 'package.json'), 'utf8'));
  const info = readProject(directory);
  const place = options.place || detectPlace(directory, info);
  if (!['html', 'agents'].includes(place) && !info.pkg)
    throw fault('DIFF_SETUP', 'No package.json in ' + directory + ' for place `' + place + '`', 'Run `npm init -y` first, or omit `' + place + '` for plain HTML.');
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
  if (!existsSync(options.directory)) throw fault('DIFF_SETUP', 'Directory does not exist: ' + options.directory);
  const directory = await realpath(options.directory);
  const ownPkg = JSON.parse(await readFile(join(OWN_ROOT, 'package.json'), 'utf8'));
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
    if (command === 'add') await add(rest);
    else if (command === 'remove') await remove(rest);
    else throw fault('DIFF_OPTIONS', usage, 'Run `npx rapier-diff add` in your project directory.');
  } catch (error) {
    process.exitCode = 1;
    if (json) console.log(JSON.stringify({type: 'error', error: {code: error.code || 'DIFF_ERROR', message: error.message, ...(error.hint ? {hint: error.hint} : {})}}));
    else console.error(error.message + (error.hint ? '\n' + error.hint : ''));
  }
}

if (process.argv[1] && await realpath(fileURLToPath(import.meta.url)) === await realpath(process.argv[1]).catch(() => null)) {
  await main(process.argv.slice(2));
}
