#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, rm, lstat, readdir, realpath, rename} from 'node:fs/promises';
import {dirname, relative, resolve, join, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomBytes} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {pairedShell} from '../mcp/paired.mjs';
import {stageMcpSkills} from './plugin-package.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {publicBuildReceipt} from './public-build-receipt.mjs';
import {stripperFor} from './strip-comments.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ENTRY = 'workspace/worker.mjs', ASSET_MODULE = 'workspace/app-assets.mjs';
const WORKER_BYTES = 64 * 1024 * 1024;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const slash = path => path.split(sep).join('/');
const inside = (root, path) => { const name = relative(root, path); return name !== '..' && !name.startsWith('..' + sep) && !name.startsWith(sep); };
const exactVersion = value => typeof value === 'string' && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(value);
const packageName = spec => spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
const sorted = object => Object.fromEntries(Object.entries(object || {}).sort(([a], [b]) => a.localeCompare(b)));
const same = (left, right) => JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
const legalName = /^(?:LICEN[CS]E|NOTICE|COPYING)(?:[._-].*)?$|^(?:SOURCE|PROVENANCE)\.json$/i;
const runtimeUrl = node => node?.type === 'MemberExpression' && !node.computed && node.property?.name === 'url' &&
  node.object?.type === 'MetaProperty' && node.object.meta?.name === 'import' && node.object.property?.name === 'meta';

async function ordinaryFile(root, name) {
  const file = resolve(root, name);
  if (!inside(root, file) || file === root) throw new Error('A workspace input leaves its source root: ' + name);
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || await realpath(file) !== file)
    throw new Error('Workspace inputs must be ordinary files without symlink parents: ' + name);
  return readFile(file);
}

export async function workspaceSourceFiles(root = ROOT, {generated = new Map(), dependencies = {}} = {}) {
  root = await realpath(resolve(root));
  const files = new Map(), external = new Set();
  async function visit(name) {
    const file = resolve(root, name), path = slash(relative(root, file));
    if (!inside(root, file) || file === root || path.split('/').includes('node_modules'))
      throw new Error('A workspace import leaves its retained source set: ' + name);
    if (files.has(path)) return;
    const bytes = generated.has(path) ? generated.get(path) : await ordinaryFile(root, path);
    files.set(path, bytes);
    if (!/\.[cm]?js$/.test(path)) return;
    const imports = [];
    function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) && node.source) {
        if (node.source.type !== 'Literal' || typeof node.source.value !== 'string') throw new Error('Computed workspace import in ' + path);
        imports.push(node.source.value);
      }
      if (node.type === 'NewExpression' && node.callee?.name === 'URL' && runtimeUrl(node.arguments?.[1])) {
        const value = node.arguments[0];
        if (value?.type !== 'Literal' || typeof value.value !== 'string' || !value.value || /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/)/.test(value.value))
          throw new Error('Unbounded import-relative workspace resource in ' + path);
        imports.push(value.value.startsWith('.') ? value.value : './' + value.value);
      }
      if (node.type === 'CallExpression' && node.callee?.name === 'require') throw new Error('Unbounded require in ' + path);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(walk);
        else if (value && typeof value === 'object') walk(value);
      }
    }
    walk(acorn.parse(bytes.toString('utf8'), {ecmaVersion: 'latest', sourceType: 'module'}));
    for (const spec of imports) {
      if (spec.startsWith('node:') || spec === 'cloudflare:workers' || spec === 'cloudflare:sockets') continue;
      if (spec.startsWith('.')) {
        if (/[?#\0\\]/.test(spec)) throw new Error('Unsupported workspace import path: ' + path + ' -> ' + spec);
        await visit(relative(root, resolve(dirname(file), spec)));
      } else {
        const name = packageName(spec);
        if (!exactVersion(dependencies[name])) throw new Error('Workspace dependency is not declared with an exact version: ' + spec);
        external.add(name);
      }
    }
  }
  await visit(ENTRY);
  if (!files.has(ASSET_MODULE)) throw new Error('The workspace Worker must import its generated app-assets.mjs');
  return {files, external: [...external].sort()};
}

function assetPath(path) {
  if (typeof path !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_./-]*$/.test(path) ||
      path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid editor asset path: ' + path);
  return path;
}

const contentType = path => path.endsWith('.html') ? 'text/html; charset=utf-8' : path.endsWith('.css') ? 'text/css; charset=utf-8' :
  path.endsWith('.json') ? 'application/json; charset=utf-8' : path.endsWith('.png') ? 'image/png' : 'text/plain; charset=utf-8';

function assetModule(assets) {
  const rows = [...assets].sort(([a], [b]) => a.localeCompare(b));
  const imports = rows.map(([path], i) => 'import asset' + i + ' from ' + JSON.stringify('./app-assets/' + path + '.asset') + ';');
  const manifest = Object.fromEntries(rows.map(([path, bytes]) => ['/' + path, {
    bytes: bytes.length, sha256: sha256(bytes), contentType: contentType(path), immutable: path.startsWith('editor-assets/'),
  }]));
  const bodies = rows.map(([path], i) => JSON.stringify('/' + path) + ': asset' + i).join(',\n  ');
  return Buffer.from('// SPDX-License-Identifier: AGPL-3.0-only\n' + imports.join('\n') + '\n\n' +
    'export const workspaceAssetManifest = Object.freeze(' + JSON.stringify(manifest, null, 2) + ');\n' +
    'for (const record of Object.values(workspaceAssetManifest)) Object.freeze(record);\n' +
    'const bodies = Object.freeze({\n  ' + bodies + '\n});\n\n' +
    'export const workspaceAssets = Object.freeze({\n' +
    '  async fetch(input, init) {\n' +
    '    const request = input instanceof Request && init === undefined ? input : new Request(input, init);\n' +
    '    const path = new URL(request.url).pathname, record = workspaceAssetManifest[path];\n' +
    '    if (!record) return new Response("Not found", {status: 404, headers: {"Cache-Control": "no-store"}});\n' +
    '    if (request.method !== "GET" && request.method !== "HEAD")\n' +
    '      return new Response("Method not allowed", {status: 405, headers: {Allow: "GET, HEAD", "Cache-Control": "no-store"}});\n' +
    '    const etag = "\\\"" + record.sha256 + "\\\"";\n' +
    '    const headers = new Headers({"Content-Type": record.contentType, "Content-Length": String(record.bytes),\n' +
    '      "X-Content-Type-Options": "nosniff", ETag: etag,\n' +
    '      "Cache-Control": record.immutable ? "public, max-age=31536000, immutable" : "private, no-cache"});\n' +
    '    if (record.immutable) { headers.set("Access-Control-Allow-Origin", "*"); headers.set("Cross-Origin-Resource-Policy", "cross-origin"); }\n' +
    '    if ((request.headers.get("If-None-Match") || "").split(",").some(value => value.trim().replace(/^W\\//, "") === etag || value.trim() === "*")) {\n' +
    '      headers.delete("Content-Length");\n' +
    '      return new Response(null, {status: 304, headers});\n' +
    '    }\n' +
    '    return new Response(request.method === "HEAD" ? null : bodies[path], {headers});\n' +
    '  }\n' +
    '});\n');
}

async function readAssets(root, assetRoot, receipt, skillFile) {
  const assets = new Map();
  async function retain(path, record = null) {
    assetPath(path);
    if (assets.has(path)) throw new Error('Repeated editor asset: ' + path);
    const bytes = await ordinaryFile(assetRoot, path);
    if (record && (record.bytes !== bytes.length || record.sha256 !== sha256(bytes)))
      throw new Error('Editor asset differs from its build receipt: ' + path);
    assets.set(path, bytes);
  }
  if (receipt.apps?.path !== 'dist/chatgpt/rapier-app.html' || receipt.offline?.path !== 'dist/chatgpt/rapier.html' ||
      !Array.isArray(receipt.apps.assets) || !receipt.apps.assets.length) throw new Error('Build the full editor before staging its workspace');
  await retain('rapier-app.html', receipt.apps);
  await retain('rapier.html', receipt.offline);
  for (const row of receipt.apps.assets) {
    if (!row.path?.startsWith('editor-assets/')) throw new Error('An editor build asset is outside editor-assets/');
    await retain(row.path, row);
  }
  for (const path of ['paired-editor.html', 'privacy.html', 'licensing.html', 'fonts.css', 'icon-192.png', 'icon-512.png']) await retain(path);
  if (!assets.get('paired-editor.html').equals(Buffer.from(pairedShell(assets.get('rapier-app.html').toString('utf8')))))
    throw new Error('The paired editor differs from the full build\'s paired shell');
  for (const path of ['icon-192.png', 'icon-512.png']) {
    if (!assets.get(path).equals(await ordinaryFile(root, path))) throw new Error('The editor icon differs from its source: ' + path);
  }
  stageMcpSkills(root, skillFile);
  assets.set('rapier-skills.json', await readFile(skillFile));
  return assets;
}

async function retainLicenses(root, files) {
  const names = new Set(['LICENSE', 'LICENSE-MIT', 'agent/vendor/NOTICE.txt', 'agent/vendor/markdown-plugins.json',
    'agent/vendor/pretext/LICENSE', 'agent/vendor/pretext/NOTICE', 'agent/vendor/pretext/SOURCE.json']);
  const visited = new Set();
  for (const name of files.keys()) {
    if (!name.includes('/vendor/')) continue;
    let directory = dirname(name);
    while (directory.includes('/vendor') && !visited.has(directory)) {
      visited.add(directory);
      for (const entry of await readdir(join(root, directory), {withFileTypes: true}))
        if (legalName.test(entry.name)) names.add(slash(join(directory, entry.name)));
      directory = dirname(directory);
    }
  }
  for (const name of names) files.set(name, await ordinaryFile(root, name));
}

function deployRepository(value) {
  if (value === undefined) return null;
  let url;
  try { url = new URL(value); } catch { }
  if (!url || url.protocol !== 'https:' || !['github.com', 'gitlab.com'].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash || url.pathname.split('/').filter(Boolean).length < 2)
    throw new Error('--repository must name a public HTTPS GitHub or GitLab template without credentials, a query or a fragment');
  return url.href;
}

export async function stageWorkspace(destination, {root = ROOT, assets: assetDirectory, development = false, repository} = {}) {
  root = await realpath(resolve(root));
  const out = resolve(destination || join(root, 'dist/workspace-template'));
  if (inside(out, root) || inside(root, out) && !inside(join(root, 'dist'), out)) throw new Error('Refusing to write a workspace package over its source tree');
  try { await lstat(out); throw new Error('Workspace output already exists; choose a new directory: ' + out); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const toolchain = JSON.parse(await ordinaryFile(root, 'tools/toolchain.json'));
  if (process.version !== toolchain.node.version) throw new Error('Workspace staging requires the canonical Node ' + toolchain.node.version);
  const pkg = JSON.parse(await ordinaryFile(root, 'workspace/package.json'));
  if (pkg.name !== 'rapier-workspace' || pkg.private !== true || pkg.type !== 'module' || pkg.license !== 'AGPL-3.0-only' ||
      pkg.engines?.node !== toolchain.node.version.replace(/^v/, '') || !exactVersion(pkg.devDependencies?.wrangler) ||
      Object.values(pkg.dependencies || {}).some(value => !exactVersion(value))) throw new Error('Invalid workspace package identity or dependency pins');
  const lockBytes = await ordinaryFile(root, 'workspace/package-lock.json');
  const lock = JSON.parse(lockBytes), lockRoot = lock.packages?.[''];
  if (lock.lockfileVersion !== 3 || lock.name !== pkg.name || lockRoot?.name !== pkg.name ||
      !same(lockRoot.dependencies, pkg.dependencies) || !same(lockRoot.devDependencies, pkg.devDependencies) ||
      !same(lockRoot.engines, pkg.engines)) throw new Error('Regenerate the workspace package lock from its pinned package.json');
  const release = /export const VERSION = '([^']+)'/.exec((await ordinaryFile(root, 'version.mjs')).toString('utf8'))?.[1];
  const receipt = JSON.parse(await ordinaryFile(root, 'dist/BUILD.json')), full = receipt.profiles?.full;
  if (!release || receipt.release !== release || receipt.profile !== 'full' || full?.path !== 'rapier.html')
    throw new Error('Build the matching full editor profile last');
  if (!development && (full.mode !== 'release' || full.canonical !== true || full.node !== toolchain.node.version))
    throw new Error('A release workspace needs the canonical release build; --development explicitly labels a local development package');
  const fullBytes = await ordinaryFile(root, full.path);
  if (full.bytes !== fullBytes.length || full.sha256 !== sha256(fullBytes)) throw new Error('The full editor differs from its build receipt');
  const repoUrl = deployRepository(repository);
  const assetRoot = await realpath(resolve(assetDirectory || join(root, 'dist/chatgpt')));
  const temp = out + '.staging-' + randomBytes(8).toString('hex');
  await mkdir(dirname(out), {recursive: true});
  await mkdir(temp, {mode: 0o700});
  try {
    const skillFile = join(temp, 'rapier-skills.json');
    const assets = await readAssets(root, assetRoot, receipt, skillFile);
    await rm(skillFile);
    const generated = new Map([...assets].map(([name, bytes]) => ['workspace/app-assets/' + name + '.asset', bytes]));
    generated.set(ASSET_MODULE, assetModule(assets));
    const {files, external} = await workspaceSourceFiles(root, {generated, dependencies: pkg.dependencies});
    await retainLicenses(root, files);
    for (const [name, bytes] of files) {
      const strip = !generated.has(name) && stripperFor(name);
      if (strip) files.set(name, Buffer.from(strip(bytes.toString('utf8'))));
    }
    const retainedBytes = [...files.values()].reduce((total, bytes) => total + bytes.length, 0);
    const assetBytes = [...assets.values()].reduce((total, bytes) => total + bytes.length, 0);
    if (assetBytes >= WORKER_BYTES) throw new Error('The editor Data modules already meet the 64 MiB Worker upload limit');
    for (const [name, bytes] of files) {
      const target = join(temp, 'src', name);
      await mkdir(dirname(target), {recursive: true});
      await writeFile(target, bytes);
    }
    let readme = (await ordinaryFile(root, 'workspace/README.md')).toString('utf8');
    const button = repoUrl ? '[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=' + encodeURIComponent(repoUrl) + ')' :
      'This package has no published template address yet. A maintainer supplies the public repository URL when staging it. Publication and deployment are separate steps.';
    if (readme.split('<!-- WORKSPACE_DEPLOY_BUTTON -->').length !== 2) throw new Error('The workspace README needs its one deploy button position');
    readme = readme.replace('<!-- WORKSPACE_DEPLOY_BUTTON -->', button);
    for (const [name, bytes] of new Map([
      ['package.json', Buffer.from(JSON.stringify(pkg, null, 2) + '\n')], ['package-lock.json', lockBytes],
      ['wrangler.jsonc', Buffer.from((stripperFor('wrangler.jsonc') || (s => s))((await ordinaryFile(root, 'workspace/wrangler.jsonc')).toString('utf8')))], ['README.md', Buffer.from(readme)],
      ['LICENSE', await ordinaryFile(root, 'LICENSE')], ['.node-version', Buffer.from(pkg.engines.node + '\n')],
      ['.nvmrc', Buffer.from(pkg.engines.node + '\n')], ['.gitignore', Buffer.from('node_modules/\n.wrangler/\n')],
    ])) await writeFile(join(temp, name), bytes);
    const sourceManifest = Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, bytes]) => ['src/' + name, {bytes: bytes.length, sha256: sha256(bytes)}]));
    const assetManifest = Object.fromEntries([...assets].sort(([a], [b]) => a.localeCompare(b))
      .map(([name, bytes]) => ['/' + name, {bytes: bytes.length, sha256: sha256(bytes)}]));
    await writeFile(join(temp, 'BUILD.json'), JSON.stringify({release, development, node: process.version, entry: 'src/' + ENTRY,
      retainedBytes, assetBytes, maximumWorkerBytes: WORKER_BYTES, external, profiles: publicBuildReceipt(receipt).profiles,
      assets: assetManifest, files: sourceManifest,
      validation: 'Retained source closure and editor asset bytes only. Run npm ci and npm run check, then the account acceptance steps.'}, null, 2) + '\n');
    checkPublicTree(temp);
    await rename(temp, out);
    const result = {out, release, development, sourceFiles: files.size, editorAssets: assets.size, retainedBytes, external, repository: repoUrl};
    console.log(JSON.stringify(result));
    return result;
  } finally { await rm(temp, {recursive: true, force: true}); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {}, positional = [];
  for (const arg of args) {
    if (arg === '--development') options.development = true;
    else if (arg.startsWith('--source=')) options.root = arg.slice('--source='.length);
    else if (arg.startsWith('--assets=')) options.assets = arg.slice('--assets='.length);
    else if (arg.startsWith('--repository=')) options.repository = arg.slice('--repository='.length);
    else if (arg.startsWith('--')) throw new Error('Unknown workspace staging option: ' + arg);
    else positional.push(arg);
  }
  if (positional.length > 1) throw new Error('Usage: node tools/stage-workspace.mjs [new-output-dir] [--source=<repo>] [--assets=<dist/chatgpt>] [--development] [--repository=<public-template-url>]');
  await stageWorkspace(positional[0], options);
}
