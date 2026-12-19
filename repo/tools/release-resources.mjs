// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {lstat, mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {VERSION} from '../version.mjs';
import {pluginPackFiles, readPluginFile, PLUGIN_ORIGIN, CDN_ORIGIN, GALLERY_ORIGIN} from './stage-plugin-pack.mjs';
import {pluginManifest, builtFromManifest} from './reader-plugins.mjs';
import {mathComponents} from './math-components.mjs';
import {pluginNotices} from './compliance-pack.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = 'packages/rapier-embed/rapier-plugins.json';
const hash = (bytes, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(bytes).digest(encoding);
const refuse = message => { throw new Error('refused: release resources: ' + message); };
const safePath = path => {
  if (typeof path !== 'string' || !path || path.split('/').some(part => !part || part === '.' || part === '..') || /[\\?#%:\x00-\x1f]/.test(path))
    refuse('unsafe resource path ' + path);
  return path;
};
const exact = (file, bytes) => bytes.length === file.bytes && hash(bytes, 'sha384', 'base64') === file.sri;
function putEntry(entries, path, bytes) {
  safePath(path); bytes = Buffer.from(bytes);
  if (entries.has(path) && !entries.get(path).equals(bytes)) refuse('conflicting bytes at ' + path);
  entries.set(path, bytes);
}

export function resourceDestinations(file) {
  const result = {plugins: [], site: [], offline: [safePath(file.hostFile)], native: file.id ? [safePath(file.id)] : []};
  for (const url of new Set([file.url, file.manifestUrl].filter(Boolean))) {
    if (!/^https:\/\//.test(url)) refuse('invalid resource URL ' + url);
    if (url.startsWith(PLUGIN_ORIGIN)) {
      const sub = safePath(url.slice(PLUGIN_ORIGIN.length));
      result.site.push('plugins/' + sub);
      if (!file.upstreamUrl) result.plugins.push(sub.includes('/') ? sub : 'plugins/' + sub);
      continue;
    }
    const origin = [CDN_ORIGIN, GALLERY_ORIGIN].find(each => url.startsWith(each));
    if (origin) {
      const path = safePath(url.slice(origin.length));
      result.plugins.push(path);
      if (path.startsWith('plugins/')) result.site.push(path);
    }
  }
  return result;
}

export async function libheifResources({root = ROOT} = {}) {
  const dir = join(root, 'images/vendor/libheif');
  const provenance = JSON.parse(await readFile(join(dir, 'PROVENANCE.json'), 'utf8'));
  const checked = {};
  for (const name of ['LGPL-3.0.txt', 'GPL-3.0.txt', 'NOTICES.txt']) {
    const bytes = await readFile(join(dir, name)), pin = provenance.licenseFiles?.[name];
    if (!pin || bytes.length !== pin.bytes || hash(bytes) !== pin.sha256)
      refuse('libheif license file differs from PROVENANCE.json: ' + name);
    checked[name] = bytes;
  }
  for (const name of ['libheif.js', 'libheif.wasm']) {
    const bytes = await readFile(join(dir, name)), pin = provenance.files?.[name];
    if (!pin || bytes.length !== pin.bytes || hash(bytes) !== pin.sha256 || hash(bytes, 'sha384', 'base64') !== pin.sri)
      refuse('libheif binary file differs from PROVENANCE.json: ' + name);
    checked[name] = bytes;
  }
  const combined = Buffer.concat([
    checked['NOTICES.txt'], Buffer.from('\n---\n\n'),
    checked['LGPL-3.0.txt'], Buffer.from('\n---\n\n'),
    checked['GPL-3.0.txt'],
  ]);
  return {notices: combined, lgpl: checked['LGPL-3.0.txt'], gpl: checked['GPL-3.0.txt'], js: checked['libheif.js'], wasm: checked['libheif.wasm']};
}

async function localResource(file, cache) {
  if (file.path && !(await lstat(file.path)).isFile()) refuse('resource is not a regular file: ' + file.path);
  return (await readPluginFile(file, file.path ? null : join(cache, file.id))).bytes;
}

export async function siteResourcePaths({root = ROOT} = {}) {
  const paths = new Set();
  for (const file of await pluginPackFiles({root})) for (const path of resourceDestinations(file).site) paths.add(path);
  const manifestText = await readFile(join(root, MANIFEST), 'utf8').catch(() => null);
  if (manifestText) {
    const manifest = JSON.parse(manifestText);
    for (const plugin of manifest.plugins || []) for (const file of plugin.files || [])
      if (file.url?.startsWith(PLUGIN_ORIGIN)) paths.add('plugins/' + safePath(file.url.slice(PLUGIN_ORIGIN.length)));
    paths.add('plugins/rapier-plugins.json');
  }
  paths.add('plugins/rapier-zenuml-NOTICES.txt');
  paths.add('plugins/rapier-font-subset-NOTICES.txt');
  for (const extra of ['plugins/rapier-libheif-NOTICES.txt', 'plugins/libheif-LGPL-3.0.txt', 'plugins/libheif-GPL-3.0.txt']) paths.add(extra);
  return [...paths];
}

export async function prepareSiteResources({root = ROOT} = {}) {
  const files = (await pluginPackFiles({root})).filter(file => resourceDestinations(file).site.length);
  const notices = await pluginNotices({root}), entries = new Map();
  for (const file of files) for (const path of resourceDestinations(file).site)
    putEntry(entries, path, await localResource(file, join(root, 'dist/plugin-cache')));
  const manifestBytes = await readFile(join(root, MANIFEST));
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  for (const key of ['flowchart', 'docx', 'pdf']) {
    const built = manifest.plugins?.find(plugin => plugin.name === key)?.files?.[0];
    if (built?.url?.startsWith(PLUGIN_ORIGIN)) {
      const bytes = await readFile(join(root, 'dist/plugins', built.file)).catch(() => null);
      if (bytes) putEntry(entries, 'plugins/' + safePath(built.url.slice(PLUGIN_ORIGIN.length)), bytes);
    }
  }
  putEntry(entries, 'plugins/rapier-plugins.json', manifestBytes);
  putEntry(entries, 'plugins/rapier-zenuml-NOTICES.txt', notices['zenuml-NOTICE.txt']);
  putEntry(entries, 'plugins/rapier-font-subset-NOTICES.txt', notices['font-subset-NOTICE.txt']);
  const libheif = await libheifResources({root});
  putEntry(entries, 'plugins/rapier-libheif-NOTICES.txt', libheif.notices);
  putEntry(entries, 'plugins/libheif-LGPL-3.0.txt', libheif.lgpl);
  putEntry(entries, 'plugins/libheif-GPL-3.0.txt', libheif.gpl);
  return entries;
}

async function artifact(root, record, name, pages) {
  if (!record?.path || !Number.isSafeInteger(record.bytes) || !/^[a-f0-9]{64}$/.test(record.sha256 || '')) refuse(name + ' has no artifact identity');
  const path = safePath(record.path), at = join(root, path);
  if (!(await lstat(at)).isFile()) refuse(name + ' is not a regular file');
  const bytes = await readFile(at);
  if (bytes.length !== record.bytes || hash(bytes) !== record.sha256) refuse(name + ' differs from dist/BUILD.json');
  pages.set(path, bytes);
  return {path, bytes: bytes.length, sha256: hash(bytes)};
}

export async function prepareReleaseResources({root = ROOT, cache = join(root, 'dist/plugin-cache')} = {}) {
  const {BUILD_PROFILES, checkBuildInputs} = await import('./build-reuse.mjs');
  const {checkPackedPluginPins} = await import('./check-packed-plugin-pins.mjs');
  const receipt = JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8'));
  if (receipt.release !== VERSION || receipt.profile !== 'full' || receipt.mode !== 'release' || receipt.packing !== 'zopfli' || receipt.unchecked?.length)
    refuse('a full release build must finish the coherent profile set');
  if (receipt.toolchain?.canonical !== true) console.warn('release resources: build toolchain differs from the preferred pin; checking its actual artifacts and input certificates');
  const artifacts = {}, inputs = {}, pages = new Map();
  for (const [profile, path] of Object.entries(BUILD_PROFILES)) {
    const record = receipt.profiles?.[profile];
    if (record?.path !== path || record.mode !== 'release' || record.packing !== 'zopfli') refuse(profile + ' is not a release build');
    if (record.canonical !== true) console.warn('release resources: ' + profile + ' toolchain differs from the preferred pin; checking its actual artifacts and input certificate');
    artifacts[profile] = await artifact(root, record, profile, pages);
    inputs[profile] = await checkBuildInputs({root, profile, record});
  }
  if (receipt.editor?.sha256 !== artifacts.full.sha256 || receipt.editor?.bytes !== artifacts.full.bytes) refuse('full build envelope disagrees with its profile');
  for (const [name, path] of [['offline', 'dist/chatgpt/rapier.html'], ['apps', 'dist/chatgpt/rapier-app.html']]) {
    if (JSON.stringify(receipt[name]) !== JSON.stringify(receipt.profiles.full.reuse.envelope[name])) refuse(name + ' metadata differs from its build certificate');
    if (receipt[name]?.path !== path) refuse(name + ' artifact path changed');
    artifacts[name] = await artifact(root, receipt[name], name, pages);
    const output = receipt.profiles.full.reuse.outputs.find(row => row.path === path);
    if (output?.sha256 !== artifacts[name].sha256 || output?.bytes !== artifacts[name].bytes) refuse(name + ' was not written by this full build');
  }
  const manifestText = await readFile(join(root, MANIFEST), 'utf8'), manifest = JSON.parse(manifestText);
  if (manifest.release !== VERSION || await readFile(join(root, 'dist/plugins/rapier-plugins.json'), 'utf8') !== manifestText)
    refuse('the built host manifest and package manifest differ');
  const manifestOutput = receipt.profiles.reader.reuse.outputs.find(row => row.path === 'dist/plugins/rapier-plugins.json');
  if (manifestOutput?.bytes !== Buffer.byteLength(manifestText) || manifestOutput?.sha256 !== hash(manifestText))
    refuse('the host manifest was not written by this reader build');
  const regenerated = await pluginManifest({root, version: VERSION, loader: await readFile(join(root, 'shell/plugin-loader.js'), 'utf8'), built: builtFromManifest(manifest)});
  if (JSON.stringify(regenerated) !== JSON.stringify(manifest)) refuse('the host manifest differs from current resource owners');
  const native = await pluginPackFiles({root}), byHost = new Map();
  for (const file of native) {
    safePath(file.id); safePath(file.hostFile);
    if (byHost.has(file.hostFile)) refuse('duplicate host resource ' + file.hostFile);
    byHost.set(file.hostFile, file);
  }
  if (new Set(native.map(file => file.id)).size !== native.length) refuse('duplicate native resource id');
  const resources = [], used = new Set();
  for (const plugin of manifest.plugins) for (const file of plugin.files) {
    safePath(file.file);
    if (used.has(file.file) || Buffer.from(file.sri, 'base64').toString('hex') !== file.sha384) refuse('duplicate or inconsistent manifest pin ' + file.file);
    used.add(file.file);
    let source = byHost.get(file.file);
    if (source) {
      if (source.plugin !== plugin.name || source.bytes !== file.bytes || source.sri !== file.sri || (source.manifestUrl || source.url) !== file.url)
        refuse('native and host resource identities disagree: ' + file.file);
    } else {
      const path = 'dist/plugins/' + file.file;
      const output = receipt.profiles.reader.reuse.outputs.find(row => row.path === path);
      if (!output || output.bytes !== file.bytes) refuse('no resource owner or reader build output for ' + file.file);
      const bytes = await readFile(join(root, path));
      if (hash(bytes) !== output.sha256 || !exact(file, bytes)) refuse('reader build output changed: ' + file.file);
      source = {path: join(root, path), hostFile: file.file, url: file.url, bytes: file.bytes, sri: file.sri};
    }
    resources.push({...source, builds: file.builds || plugin.builds, plugin: plugin.name, destinations: resourceDestinations(source)});
  }
  if (native.some(file => !used.has(file.hostFile))) refuse('the native inventory contains resources absent from the host manifest');
  const pins = {};
  for (const [name, page] of Object.entries(artifacts)) {
    pins[name] = await checkPackedPluginPins(join(root, page.path), native, {root, profile: ['offline', 'apps'].includes(name) ? 'portable' : name, manifest});
    if (pins[name].artifact.sha256 !== page.sha256 || pins[name].artifact.bytes !== page.bytes) refuse(name + ' changed during resource verification');
  }
  const math = await mathComponents({root, created: receipt.builtAt}), notices = await pluginNotices({root});
  const letters = await readFile(join(root, 'draw/vendor-notices/british-library-letters-CC0.txt'));
  const ornaments = await readFile(join(root, 'draw/vendor-notices/luidl-huber-ornaments-CC0.txt'));
  const license = await readFile(join(root, 'LICENSE'));
  for (let at = 0; at < resources.length; at += 8) await Promise.all(resources.slice(at, at + 8).map(async file => {
    file.payload = await localResource(file, cache);
    file.sha256 = hash(file.payload);
  }));
  const entries = {plugins: new Map(), site: new Map(), offline: new Map(), native: new Map()};
  const put = (target, path, bytes) => putEntry(entries[target], path, bytes);
  for (const file of resources) for (const [target, paths] of Object.entries(file.destinations)) for (const path of paths) put(target, path, file.payload);
  for (const [file, bytes] of Object.entries(math.files)) { put('plugins', 'math/' + file, bytes); put('offline', 'licenses/' + file, bytes); }
  put('plugins', 'letters/british-library-letters-CC0.txt', letters);
  put('offline', 'licenses/british-library-letters-CC0.txt', letters);
  for (const kind of ['templates', 'elements', 'lettersets']) put('plugins', kind + '/luidl-huber-ornaments-CC0.txt', ornaments);
  put('plugins', 'lettersets/british-library-letters-CC0.txt', letters);
  put('offline', 'licenses/luidl-huber-ornaments-CC0.txt', ornaments);
  put('offline', 'licenses/rapier-LICENSE.txt', license);
  for (const [file, bytes] of Object.entries(notices)) put('offline', 'licenses/' + file, bytes);
  put('site', 'plugins/rapier-plugins.json', Buffer.from(manifestText, 'utf8'));
  put('site', 'plugins/rapier-zenuml-NOTICES.txt', notices['zenuml-NOTICE.txt']);
  put('site', 'plugins/rapier-font-subset-NOTICES.txt', notices['font-subset-NOTICE.txt']);
  const libheif = await libheifResources({root});
  put('site', 'plugins/rapier-libheif-NOTICES.txt', libheif.notices);
  put('site', 'plugins/libheif-LGPL-3.0.txt', libheif.lgpl);
  put('site', 'plugins/libheif-GPL-3.0.txt', libheif.gpl);
  const report = {release: VERSION, artifacts, inputs, pins, manifest: {path: MANIFEST, bytes: Buffer.byteLength(manifestText), sha256: hash(manifestText)},
    resources: resources.map(({payload, path, ...file}) => file), targets: Object.fromEntries(Object.entries(entries).map(([target, files]) => [target,
      {files: files.size, bytes: [...files.values()].reduce((sum, bytes) => sum + bytes.length, 0)}]))};
  return {receipt, manifest, pages, entries, report};
}

export async function writeResourceEntries(out, entries) {
  await mkdir(out, {recursive: true});
  if (!(await lstat(out)).isDirectory()) refuse('output is not a regular directory: ' + out);
  for (const [path, bytes] of entries) {
    const destination = join(out, safePath(path));
    let parent = out;
    for (const part of path.split('/').slice(0, -1)) {
      parent = join(parent, part);
      await mkdir(parent, {recursive: true});
      if (!(await lstat(parent)).isDirectory()) refuse('output contains a linked or non-directory component: ' + parent);
    }
    const held = await lstat(destination).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (held && !held.isFile()) refuse('output resource is not a regular file: ' + destination);
    await writeFile(destination, bytes);
  }
}
export async function checkReleaseResources(out, prepared, target = 'plugins') {
  const entries = prepared.entries[target];
  if (!entries) refuse('unknown destination ' + target);
  for (const [path, expected] of entries) {
    const at = join(out, path), held = await lstat(at).catch(() => null);
    if (!held?.isFile() || !(await readFile(at)).equals(expected)) refuse('staged bytes differ: ' + target + '/' + path);
  }
  return entries.size;
}
export async function stageReleaseResources(out, prepared, target = 'plugins') {
  if (!prepared.entries[target]) refuse('unknown destination ' + target);
  await writeResourceEntries(out, prepared.entries[target]);
  return checkReleaseResources(out, prepared, target);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/release-resources.mjs <out>');
  const out = resolve(process.argv[2]), prepared = await prepareReleaseResources();
  for (const target of Object.keys(prepared.entries)) await stageReleaseResources(join(out, target), prepared, target);
  await writeFile(join(out, 'resources.json'), JSON.stringify(prepared.report, null, 2) + '\n');
  console.log(JSON.stringify(prepared.report.targets));
}
