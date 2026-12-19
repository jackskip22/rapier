// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
process.env.RAPIER_NATIVE_APPS ||= '1';
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hash = (bytes, algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding);

export function selectWindowsPlugins(app, plugins, packFiles) {
  const all = plugins === true, named = Array.isArray(plugins) ? plugins : [];
  for (const id of named) if (!packFiles.some(file => file.plugin === id))
    throw new Error(app + ' names the plug-in ' + id + ', which the pack does not have');
  return {all, named, embedded: packFiles.filter(file => all || named.includes(file.plugin))};
}

export async function stageWindowsResources(out = join(root, 'windows/build/plugins'), app = 'rapier') {
  const [{pluginPackFiles, readPluginFile}, {PDF_JS_RESOURCE_ROOT, pdfResourceRootText},
    {PART_DIRECTORY}, {appSet}] = await Promise.all([
    import('./stage-plugin-pack.mjs'), import('../interchange/pdf-resources.mjs'), import('./parts.mjs'), import('./app-sets.mjs'),
  ]);
  const set = appSet(app);
  await mkdir(out, {recursive: true});
  const assets = join(out, 'pack');
  const needsPack = set.plugins === true || Array.isArray(set.plugins) && set.plugins.length > 0;
  const carriesPdf = set.plugins === true || Array.isArray(set.plugins) && set.plugins.includes('pdf');
  const pins = carriesPdf ? JSON.parse(await readFile(join(root, 'interchange/pdf-pins.json'), 'utf8')) : null;
  if (pins && hash(pdfResourceRootText(pins.files), 'sha384', 'base64') !== PDF_JS_RESOURCE_ROOT)
    throw new Error('PDF source pins differ from the shipped reader.');
  const packFiles = needsPack ? (await pluginPackFiles()).map(file => ({...file, staged: join(assets, file.id)})) : [];
  const {all, named, embedded} = selectWindowsPlugins(app, set.plugins, packFiles);
  let fetched = 0;
  if (embedded.length) {
    await mkdir(assets, {recursive: true});
    for (const file of embedded) fetched += Number((await readPluginFile(file, file.staged)).fetched);
  }
  const pack = {fetched};
  const pluginOf = new Map(packFiles.map(file => [file.id, file.plugin]));
  const files = [...embedded];
  const folder = join(root, app === 'watercolor' ? 'dist/watercolor' : '', PART_DIRECTORY);
  const partIds = app === 'watercolor' ? JSON.parse(await readFile(join(root, 'dist/watercolor/BUILD.json'), 'utf8')).page.parts.map(part => part.id) : set.parts;
  for (const id of partIds) {
    const names = (await readdir(folder)).filter(name => new RegExp('^rapier-' + id + '-[0-9a-f]{16}\\.txt$').test(name));
    const bytes = names.length === 1 ? await readFile(join(folder, names[0])) : null;
    if (!bytes || hash(bytes, 'sha256', 'hex').slice(0, 16) !== names[0].slice(-20, -4)) throw new Error('The ' + id + ' part is not in parts/ beside the page: ' + (names.join(', ') || 'none'));
    files.push({id: names[0], sri: hash(bytes, 'sha384', 'base64'), bytes: bytes.length, staged: join(folder, names[0])});
  }
  const ids = new Set();
  for (const file of files) {
    if (!/^[A-Za-z0-9_.-]+$/.test(file.id) || ids.has(file.id)) throw new Error('Invalid or repeated resource id.');
    ids.add(file.id);
  }
  for (const {id} of files) {
    const part = /^rapier-([a-z]+)-[0-9a-f]{16}\.txt$/.exec(id);
    if (part && !partIds.includes(part[1])) throw new Error(app + ' would carry the ' + part[1] + ' part, which its set does not name');
    if (!part && !all && !named.includes(pluginOf.get(id))) throw new Error(app + ' would carry the plug-in file ' + id + ', and its set does not name that plug-in');
  }
  if (pins) for (const [path] of pins.files)
    if (!ids.has('rapier-pdf-' + path.replaceAll('/', '-').replace(/-[0-9a-f]{16}(?=\.mjs$)/, ''))) throw new Error('The plug-ins pack does not carry the PDF reader: ' + path);
  const declarations = [], table = [];
  let total = 0;
  for (const [index, file] of files.entries()) {
    const path = file.staged, bytes = await readFile(path), id = 2000 + index;
    if (hash(bytes, 'sha384', 'base64') !== file.sri || file.bytes != null && bytes.length !== file.bytes)
      throw new Error('Resource changed before packaging: ' + file.id);
    declarations.push(id + ' RCDATA ' + JSON.stringify(path));
    table.push('  {L' + JSON.stringify(file.id) + ', ' + id + ', ' + bytes.length + ', L"' + hash(bytes, 'sha256', 'hex') + '"},');
    total += bytes.length;
  }
  await writeFile(join(out, 'resources.rc'), '// Generated from the verified resource pins.\n' + declarations.join('\n') + '\n');
  const words = list => list.map(word => 'L' + JSON.stringify(word)).join(', ');
  const pluginArray = table.length ? '{{\n' + table.join('\n') + '\n}}' : '{}';
  const stringArray = (name, list) => 'static const std::array<const wchar_t*, ' + list.length + '> ' + name + ' = ' + (list.length ? '{{' + words(list) + '}}' : '{}') + ';';
  await writeFile(join(out, 'resources.h'), '// Generated from the verified resource pins.\n' +
    '[[maybe_unused]] static const std::array<PluginResource, ' + table.length + '> kPluginResources = ' + pluginArray + ';\n' +
    stringArray('kPartIds', partIds) + '\n');
  return {app, files: files.length, bytes: total, fetched: pack.fetched, parts: partIds.length};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await stageWindowsResources(process.argv[2] && resolve(process.argv[2]), process.argv[3] || 'rapier')));
