#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {constants, existsSync, readFileSync} from 'node:fs';
import {mkdir, lstat, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const OWN_ROOT = dirname(fileURLToPath(import.meta.url));
const BUILDS = ['reader', 'full'];
const PLACES = ['html', 'npm', 'react', 'vue', 'svelte', 'astro', 'next', 'agents'];
const MANIFEST_BYTES = 1024 * 1024, FILE_BYTES = 64 * 1024 * 1024, TOTAL_BYTES = 512 * 1024 * 1024;
const NOFOLLOW = constants.O_NOFOLLOW || 0;
const usage = 'usage: rapier-embed add [place] [--path <dir>] [--from <spec>] [--json]\n       rapier-embed remove [place] [--path <dir>] [--json]\n       rapier-embed plugins <directory> [--build reader|full] [--with ocr] [--only name,name] [--from <address>] [--manifest <file or address>] [--check]';
const OPTIONAL = {reader: ['ocr']};

const fault = (code, message, hint) => Object.assign(new Error(message), {code, ...(hint ? {hint} : {})});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sha384 = bytes => createHash('sha384').update(bytes).digest('hex');

function arguments_(argv) {
  const [command, directory, ...rest] = argv, options = {};
  if (command !== 'plugins' || !directory || directory.startsWith('--')) throw fault('EMBED_OPTIONS', usage, 'Run `npx rapier-embed add` to install into a project, or `npx rapier-embed plugins <dir>` to fetch plug-in files.');
  for (let at = 0; at < rest.length; at++) {
    const name = rest[at];
    if (name === '--check') options.check = true;
    else if (['--build', '--with', '--only', '--from', '--manifest'].includes(name) && rest[at + 1] !== undefined) options[name.slice(2)] = rest[++at];
    else throw fault('EMBED_OPTIONS', usage);
  }
  if (options.build !== undefined && !BUILDS.includes(options.build)) throw fault('EMBED_OPTIONS', '--build is ' + BUILDS.join(', ') + ' (the page that will read the directory)');
  return {directory: resolve(directory), ...options};
}

function setupArguments(argv) {
  const [command, ...rest] = argv, options = {command, path: process.cwd(), json: false};
  for (let at = 0; at < rest.length; at++) {
    const token = rest[at];
    if (token === '--json') options.json = true;
    else if ((token === '--path' || token === '--from') && rest[at + 1] !== undefined) options[token.slice(2)] = rest[++at];
    else if (!token.startsWith('--') && options.place === undefined) options.place = token;
    else throw fault('EMBED_OPTIONS', usage, 'Valid places: ' + PLACES.join(', ') + '. Omit place to detect automatically.');
  }
  if (options.place !== undefined && !PLACES.includes(options.place))
    throw fault('EMBED_OPTIONS', 'Unknown place: ' + options.place, 'Choose one of: ' + PLACES.join(', ') + ', or omit place to detect automatically.');
  options.directory = resolve(options.path);
  return options;
}

async function readManifest(source) {
  const own = fileURLToPath(new URL('./rapier-plugins.json', import.meta.url));
  const bytes = /^https?:\/\//.test(source || '') ? await fetchChecked(source, MANIFEST_BYTES) : await readBoundedFile(source || own, MANIFEST_BYTES);
  const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
  if (manifest.schema !== 1 || !Array.isArray(manifest.plugins)) throw new Error('not a Rapier plug-in manifest');
  const paths = new Set(); let total = 0;
  for (const plugin of manifest.plugins) {
    if (!plugin || typeof plugin !== 'object' || !Array.isArray(plugin.files)) throw new Error('not a Rapier plug-in file list');
    for (const file of plugin.files) {
      if (!file || typeof file !== 'object') throw new Error('not a Rapier plug-in file');
      if ([plugin.builds, file.builds].some(builds => builds !== undefined && !(Array.isArray(builds) && builds.every(build => BUILDS.includes(build)))))
        throw new Error('the manifest names a build this command does not know: ' + JSON.stringify(file.file));
      if (typeof file.file !== 'string' || file.file.length > 1024 || !/^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(file.file) || file.file.split('/').some(part => part.endsWith('.')) ||
          paths.has(file.file) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || file.bytes > FILE_BYTES || !/^[0-9a-f]{96}$/.test(file.sha384) || typeof file.url !== 'string')
        throw new Error('the manifest names a file it cannot pin: ' + JSON.stringify(file.file));
      paths.add(file.file); total += file.bytes;
      if (total > TOTAL_BYTES) throw new Error('the manifest exceeds the total plug-in byte limit');
    }
  }
  return manifest;
}

async function boundedBytes(source, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    if (size > limit) throw new Error('response exceeds the permitted ' + limit + ' bytes');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
async function fetchChecked(address, limit) {
  const url = new URL(address);
  if (url.username || url.password || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('a plug-in address needs HTTPS, or HTTP on localhost, without credentials');
  const ask = () => fetch(url, {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(60000)});
  let response = await ask();
  if (response.status === 503 || response.status === 504) {
    await response.body?.cancel();
    await new Promise(done => setTimeout(done, 2000));
    response = await ask();
    if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP ' + response.status + ' from ' + url.href + ' twice; try again later, or fetch from another address with --from'); }
  }
  if (!response.ok) { await response.body?.cancel(); throw new Error('HTTP ' + response.status + ' from ' + url.href); }
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)) || Number(length) > limit)) {
    await response.body?.cancel(); throw new Error('response exceeds the permitted ' + limit + ' bytes');
  }
  return response.body ? boundedBytes(response.body, limit) : Buffer.alloc(0);
}

async function readBoundedFile(path, limit, {missing = false} = {}) {
  let handle;
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new Error('a plug-in path must be an ordinary file without links');
    if (before.size > limit) throw new Error('file exceeds the permitted ' + limit + ' bytes');
    handle = await open(path, constants.O_RDONLY | NOFOLLOW);
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || before.ino !== after.ino || before.dev !== after.dev) throw new Error('the plug-in file changed while opening');
    return await boundedBytes(handle.createReadStream({autoClose: false}), limit);
  } catch (error) { if (missing && error.code === 'ENOENT') return null; throw error; }
  finally { await handle?.close(); }
}
async function destinationPath(root, name, create) {
  const parts = name.split('/'); let directory = root;
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    if (create) await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
    const stat = await lstat(directory).catch(error => { if (!create && error.code === 'ENOENT') return null; throw error; });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw fault('EMBED_SETUP', 'Project directories cannot traverse symbolic links: ' + name);
  }
  return join(directory, parts.at(-1));
}

export async function plugins(argv) {
  const options = arguments_(argv), manifest = await readManifest(options.manifest);
  const only = options.only ? new Set(options.only.split(',')) : null, names = new Set(manifest.plugins.map(plugin => plugin.name));
  for (const name of only || []) if (!names.has(name)) throw new Error('no plug-in named ' + name + '; the manifest has ' + [...names].join(', '));
  let failed = 0;
  await mkdir(options.directory, {recursive: true});
  const directory = await realpath(options.directory);
  const wanted = new Set(options.with ? options.with.split(',') : []);
  for (const name of wanted) if (!names.has(name)) throw new Error('no plug-in named ' + name + '; the manifest has ' + [...names].join(', '));
  const optional = plugin => !!options.build && (OPTIONAL[options.build] || []).includes(plugin.name) && !wanted.has(plugin.name) && !only?.has(plugin.name);
  const uses = (plugin, file) => !options.build || !optional(plugin) && (file.builds || plugin.builds || BUILDS).includes(options.build);
  const jobs = manifest.plugins.filter(plugin => !only || only.has(plugin.name)).flatMap(plugin => plugin.files.filter(file => uses(plugin, file)).map(file => ({plugin, file})));
  if (!jobs.length) throw new Error('nothing in the manifest matches that --build and --only');
  const total = jobs.reduce((sum, {file}) => sum + file.bytes, 0);
  const skipped = manifest.plugins.filter(optional).map(plugin => plugin.name);
  console.log(jobs.length + ' files, ' + (total / 1048576).toFixed(1) + ' MiB' + (options.build ? ' for the ' + options.build + ' build' : ' for every build; --build reader or full keeps only what that page uses') +
    (skipped.length ? '; without ' + skipped.join(', ') + ' (add --with ' + skipped.join(',') + ')' : ''));
  const work = async ({plugin, file}) => {
    const name = plugin.name + '  ' + file.file;
    let temp = null;
    try {
      const path = await destinationPath(directory, file.file, !options.check);
      const existing = path ? await readBoundedFile(path, FILE_BYTES, {missing: true}) : null;
      if (existing && existing.length === file.bytes && sha384(existing) === file.sha384) return console.log('kept      ' + name);
      if (options.check) { console.log((existing ? 'WRONG     ' : 'MISSING   ') + name); failed++; return; }
      const address = options.from ? new URL(file.file, options.from.endsWith('/') ? options.from : options.from + '/').href : file.url;
      const bytes = await fetchChecked(address, file.bytes);
      if (bytes.length !== file.bytes) throw new Error('expected ' + file.bytes + ' bytes, got ' + bytes.length);
      if (sha384(bytes) !== file.sha384) throw new Error('SHA-384 does not match the manifest');
      await destinationPath(directory, file.file, false);
      const staged = join(dirname(path), '.rapier-plugin-' + randomBytes(18).toString('hex'));
      const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o644);
      temp = staged;
      try { await handle.writeFile(bytes); } finally { await handle.close(); }
      await destinationPath(directory, file.file, false);
      await rename(temp, path); temp = null;
      console.log('fetched   ' + name + '  (' + file.bytes + ' bytes)');
    } catch (error) {
      console.error('FAILED    ' + name + ': ' + error.message);
      failed++;
    } finally { if (temp) await rm(temp, {force: true}); }
  };
  let next = 0;
  await Promise.all(Array.from({length: 6}, async () => { while (next < jobs.length) await work(jobs[next++]); }));
  return failed;
}

function readProject(directory) {
  const pkgPath = join(directory, 'package.json');
  if (!existsSync(pkgPath)) return {pkg: null, deps: {}, isTs: false};
  let pkg;
  try { pkg = JSON.parse(readFileSync(pkgPath, 'utf8')); }
  catch { throw fault('EMBED_SETUP', 'Invalid JSON in ' + pkgPath, 'Fix package.json syntax and rerun `npx rapier-embed add`.'); }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
    throw fault('EMBED_SETUP', 'package.json must contain a JSON object', 'Fix package.json and rerun `npx rapier-embed add`.');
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
  if (ts) return `${head}import {useEffect, useRef} from 'react';
import {Rapier, type MountedEditor, type SaveRequest, type Theme} from 'rapier-embed';

export interface RapierEditorProps {
  content?: string;
  filename?: string;
  revision?: number | string;
  src?: string;
  plugins?: string;
  theme?: Theme;
  height?: string;
  onSave?: (request: SaveRequest) => Promise<{revision: number | string}> | {revision: number | string};
}

export function RapierEditor({
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  src,
  plugins,
  theme = 'system',
  height = '32rem',
  onSave,
}: RapierEditorProps) {
  const ref = useRef<HTMLDivElement>(null);
  const rev = useRef<number | string>(revision);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  useEffect(() => {
    if (!ref.current) return;
    rev.current = revision;
    const editor: MountedEditor = Rapier.mount(ref.current, {
      ...(src ? {src} : {}),
      ...(plugins ? {plugins} : {}),
      theme,
      load: {content, filename, revision: rev.current},
      async save(request) {
        if (saveRef.current) {
          const next = await saveRef.current(request);
          rev.current = next.revision;
          return next;
        }
        const next = typeof rev.current === 'number' ? rev.current + 1 : String(Date.now());
        localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: next}));
        rev.current = next;
        return {revision: next};
      },
    });
    return () => editor.disconnect();
  }, [src, plugins, filename]);

  return <div ref={ref} style={{width: '100%', height}} />;
}
`;
  return `${head}import {useEffect, useRef} from 'react';
import {Rapier} from 'rapier-embed';

export function RapierEditor({
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  src,
  plugins,
  theme = 'system',
  height = '32rem',
  onSave,
}) {
  const ref = useRef(null);
  const rev = useRef(revision);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;

  useEffect(() => {
    if (!ref.current) return;
    rev.current = revision;
    const editor = Rapier.mount(ref.current, {
      ...(src ? {src} : {}),
      ...(plugins ? {plugins} : {}),
      theme,
      load: {content, filename, revision: rev.current},
      async save(request) {
        if (saveRef.current) {
          const next = await saveRef.current(request);
          rev.current = next.revision;
          return next;
        }
        const next = typeof rev.current === 'number' ? rev.current + 1 : String(Date.now());
        localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: next}));
        rev.current = next;
        return {revision: next};
      },
    });
    return () => editor.disconnect();
  }, [src, plugins, filename]);

  return <div ref={ref} style={{width: '100%', height}} />;
}
`;
}

const VUE_TEMPLATE = `<script setup>
import {onBeforeUnmount, onMounted, ref} from 'vue';
import {Rapier} from 'rapier-embed';

const props = defineProps({
  content: {type: String, default: '# Notes\\n'},
  filename: {type: String, default: 'notes.md'},
  revision: {type: [Number, String], default: 1},
  src: {type: String, default: undefined},
  plugins: {type: String, default: undefined},
  theme: {type: String, default: 'system'},
  height: {type: String, default: '32rem'},
  onSave: {type: Function, default: undefined},
});

const root = ref(null);
let editor = null;
let rev = props.revision;

onMounted(() => {
  if (!root.value) return;
  rev = props.revision;
  editor = Rapier.mount(root.value, {
    ...(props.src ? {src: props.src} : {}),
    ...(props.plugins ? {plugins: props.plugins} : {}),
    theme: props.theme,
    load: {content: props.content, filename: props.filename, revision: rev},
    async save(request) {
      if (props.onSave) {
        const next = await props.onSave(request);
        rev = next.revision;
        return next;
      }
      const next = typeof rev === 'number' ? rev + 1 : String(Date.now());
      localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: next}));
      rev = next;
      return {revision: next};
    },
  });
});

onBeforeUnmount(() => { editor?.disconnect(); editor = null; });
</script>

<template>
  <div ref="root" :style="{width: '100%', height: props.height}"></div>
</template>
`;

function svelteTemplate(svelte5) {
  const decl = svelte5
    ? `  let {content = '# Notes\\n', filename = 'notes.md', revision = 1, src = undefined, plugins = undefined, theme = 'system', height = '32rem', onSave = undefined} = $props();`
    : `  export let content = '# Notes\\n';\n  export let filename = 'notes.md';\n  export let revision = 1;\n  export let src = undefined;\n  export let plugins = undefined;\n  export let theme = 'system';\n  export let height = '32rem';\n  export let onSave = undefined;`;
  return `<script>
  import {onMount} from 'svelte';
  import {Rapier} from 'rapier-embed';

${decl}
  let root;

  onMount(() => {
    let rev = revision;
    const editor = Rapier.mount(root, {
      ...(src ? {src} : {}),
      ...(plugins ? {plugins} : {}),
      theme,
      load: {content, filename, revision: rev},
      async save(request) {
        if (onSave) {
          const next = await onSave(request);
          rev = next.revision;
          return next;
        }
        const next = typeof rev === 'number' ? rev + 1 : String(Date.now());
        localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: next}));
        rev = next;
        return {revision: next};
      },
    });
    return () => editor.disconnect();
  });
</script>

<div bind:this={root} style={\`width:100%;height:\${height}\`}></div>
`;
}

const ASTRO_TEMPLATE = `---
const {content = '# Notes\\n', filename = 'notes.md', src, plugins, theme = 'system', height = '32rem'} = Astro.props;
---
<div
  data-rapier-editor
  data-content={content}
  data-filename={filename}
  data-src={src}
  data-plugins={plugins}
  data-theme={theme}
  style={\`width:100%;height:\${height}\`}
></div>
<script>
  import {Rapier} from 'rapier-embed';
  for (const el of document.querySelectorAll('[data-rapier-editor]')) {
    if (el.dataset.mounted) continue;
    el.dataset.mounted = '1';
    const filename = el.dataset.filename || 'notes.md';
    const stored = JSON.parse(localStorage.getItem('rapier:' + filename) || 'null');
    let revision = stored?.revision ?? 1;
    Rapier.mount(el, {
      ...(el.dataset.src ? {src: el.dataset.src} : {}),
      ...(el.dataset.plugins ? {plugins: el.dataset.plugins} : {}),
      theme: el.dataset.theme || 'system',
      load: {content: stored?.content ?? el.dataset.content ?? '# Notes\\n', filename, revision},
      async save({content}) {
        revision = typeof revision === 'number' ? revision + 1 : 1;
        localStorage.setItem('rapier:' + filename, JSON.stringify({content, revision}));
        return {revision};
      },
    });
  }
</script>
`;

function npmTemplate(ts) {
  if (ts) return `import {Rapier, defineRapierEditor, type MountOptions, type MountedEditor} from 'rapier-embed';
export {Rapier, defineRapierEditor};

export function mountEditor(target: HTMLElement, {
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  ...options
}: MountOptions & {content?: string; filename?: string; revision?: number | string} = {}): MountedEditor {
  let rev: number | string = revision;
  return Rapier.mount(target, {
    load: {content, filename, revision: rev},
    async save(request) {
      rev = typeof rev === 'number' ? rev + 1 : String(Date.now());
      if (typeof localStorage !== 'undefined')
        localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: rev}));
      return {revision: rev};
    },
    ...options,
  });
}
`;
  return `import {Rapier, defineRapierEditor} from 'rapier-embed';
export {Rapier, defineRapierEditor};

export function mountEditor(target, {
  content = '# Notes\\n',
  filename = 'notes.md',
  revision = 1,
  ...options
} = {}) {
  let rev = revision;
  return Rapier.mount(target, {
    load: {content, filename, revision: rev},
    async save(request) {
      rev = typeof rev === 'number' ? rev + 1 : String(Date.now());
      if (typeof localStorage !== 'undefined')
        localStorage.setItem('rapier:' + request.filename, JSON.stringify({content: request.content, revision: rev}));
      return {revision: rev};
    },
    ...options,
  });
}
`;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Notes</title>
<style>html,body,#editor{margin:0;height:100%}</style>
<div id="editor"></div>
<script type="module">
import {Rapier} from './rapier-embed.mjs';

const key = 'rapier:notes.md';
const saved = JSON.parse(localStorage.getItem(key) || 'null');
let revision = saved?.revision ?? 1;
Rapier.mount(document.querySelector('#editor'), {
  load: {content: saved?.content ?? '# Notes\\n', filename: 'notes.md', revision},
  async save({content}) {
    localStorage.setItem(key, JSON.stringify({content, revision: ++revision}));
    return {revision};
  },
});
</script>
</html>
`;

function plannedFiles(directory, place, {deps, isTs}) {
  const hasSrc = existsSync(join(directory, 'src'));
  const embedBytes = readFileSync(join(OWN_ROOT, 'embed.mjs'));
  const skillBytes = readFileSync(join(OWN_ROOT, 'skills/rapier-embed/SKILL.md'));
  const list = [{rel: '.agents/skills/rapier-embed/SKILL.md', bytes: skillBytes}];
  if (place === 'agents') return list;
  if (place === 'html') {
    const htmlBytes = Buffer.from(HTML_TEMPLATE, 'utf8');
    const indexPath = join(directory, 'index.html');
    const htmlRel = !existsSync(indexPath) || sha256(readFileSync(indexPath)) === sha256(htmlBytes) ? 'index.html' : 'rapier-editor.html';
    return [{rel: 'rapier-embed.mjs', bytes: embedBytes}, {rel: htmlRel, bytes: htmlBytes, removeCandidates: ['index.html', 'rapier-editor.html']}, ...list];
  }
  if (place === 'npm') {
    const rel = (hasSrc ? 'src/' : '') + 'rapier-editor' + (isTs ? '.ts' : '.mjs');
    return [{rel, bytes: Buffer.from(npmTemplate(isTs), 'utf8'), removeCandidates: ['src/rapier-editor.ts', 'src/rapier-editor.mjs', 'rapier-editor.ts', 'rapier-editor.mjs'], matchers: [npmTemplate(true), npmTemplate(false)]}, ...list];
  }
  if (place === 'react' || place === 'next') {
    const client = place === 'next';
    const ext = isTs ? '.tsx' : '.jsx';
    const prefix = place === 'next' ? (hasSrc ? 'src/components/' : 'components/') : (existsSync(join(directory, 'src/components')) ? 'src/components/' : hasSrc ? 'src/' : 'components/');
    const rel = prefix + 'RapierEditor' + ext;
    return [{rel, bytes: Buffer.from(reactTemplate(isTs, client), 'utf8'),
      removeCandidates: ['src/components/RapierEditor.tsx', 'src/components/RapierEditor.jsx', 'src/RapierEditor.tsx', 'src/RapierEditor.jsx', 'components/RapierEditor.tsx', 'components/RapierEditor.jsx'],
      matchers: [reactTemplate(true, client), reactTemplate(false, client)]}, ...list];
  }
  if (place === 'vue') {
    const prefix = hasSrc ? 'src/components/' : 'components/';
    return [{rel: prefix + 'RapierEditor.vue', bytes: Buffer.from(VUE_TEMPLATE, 'utf8'),
      removeCandidates: ['src/components/RapierEditor.vue', 'components/RapierEditor.vue']}, ...list];
  }
  if (place === 'svelte') {
    const svelte5 = /^\D*5\b/.test(String(deps.svelte || ''));
    const prefix = existsSync(join(directory, 'src/lib')) || deps['@sveltejs/kit'] ? 'src/lib/' : hasSrc ? 'src/' : '';
    return [{rel: prefix + 'RapierEditor.svelte', bytes: Buffer.from(svelteTemplate(svelte5), 'utf8'),
      removeCandidates: ['src/lib/RapierEditor.svelte', 'src/RapierEditor.svelte', 'RapierEditor.svelte'],
      matchers: [svelteTemplate(true), svelteTemplate(false)]}, ...list];
  }
  return [{rel: 'src/components/RapierEditor.astro', bytes: Buffer.from(ASTRO_TEMPLATE, 'utf8'),
    removeCandidates: ['src/components/RapierEditor.astro', 'components/RapierEditor.astro']}, ...list];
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
    throw fault('EMBED_INSTALL', (run.stderr || run.stdout || cmd + ' failed').trim().split('\n').slice(-4).join(' '),
      'Check network access or pass a local tarball with `--from <path>`.');
  return cmd;
}

async function writeManaged(root, rel, bytes) {
  const path = await destinationPath(root, rel, true);
  const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (stat) {
    if (!stat.isFile() || stat.isSymbolicLink()) throw fault('EMBED_SETUP', 'Refusing non-regular target file: ' + rel);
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
    throw fault('EMBED_SETUP', 'No package.json in ' + directory + ' for place `' + place + '`', 'Run `npm init -y` first, or omit `' + place + '` for plain HTML.');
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
  if (!existsSync(options.directory)) throw fault('EMBED_SETUP', 'Directory does not exist: ' + options.directory);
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
    else if (command === 'plugins') {
      const failed = await plugins(argv);
      if (failed) process.exitCode = 1;
    } else throw fault('EMBED_OPTIONS', usage, 'Run `npx rapier-embed add` in your project directory.');
  } catch (error) {
    process.exitCode = 1;
    if (json) console.log(JSON.stringify({type: 'error', error: {code: error.code || 'EMBED_ERROR', message: error.message, ...(error.hint ? {hint: error.hint} : {})}}));
    else console.error(error.message + (error.hint ? '\n' + error.hint : ''));
  }
}

if (process.argv[1] && await realpath(fileURLToPath(import.meta.url)) === await realpath(process.argv[1]).catch(() => null)) {
  await main(process.argv.slice(2));
}
