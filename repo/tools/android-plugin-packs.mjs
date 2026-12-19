// SPDX-License-Identifier: AGPL-3.0-only
import {link, mkdir, readdir, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {pluginPackFiles, readPluginFile} from './stage-plugin-pack.mjs';

export const ANDROID_PLUGIN_PACKS = Object.freeze([
  {pack: 'rapierplugins', module: 'plugins', plugins: ['math', 'diagrams', 'heic']},
  {pack: 'rapierdocument', module: 'document', plugins: ['pdf', 'font-subset']},
  {pack: 'rapierocr', module: 'ocr', plugins: ['ocr']},
  {pack: 'rapierborders', module: 'borders', plugins: ['templates']},
  {pack: 'rapierletters', module: 'letters', plugins: ['lettersets', 'letters']},
  {pack: 'rapierpresets', module: 'presets', plugins: []},
  {pack: 'rapierelementsac', module: 'elementsac', plugins: ['elements'], families: /^[a-c]/},
  {pack: 'rapierelementsdn', module: 'elementsdn', plugins: ['elements'], families: /^[d-n]/},
  {pack: 'rapierelementsoz', module: 'elementsoz', plugins: ['elements'], families: /^[o-z]/},
].map(Object.freeze));

const family = id => id.replace(/^rapier-elements-(?:elements-)?/, '');

export async function androidPluginFiles() {
  return (await pluginPackFiles()).map(file => {
    const owners = ANDROID_PLUGIN_PACKS.filter(row => row.plugins.includes(file.plugin) && (!row.families || row.families.test(family(file.id))));
    if (owners.length !== 1) throw new Error('Android plug-in packs: ' + file.id + ' (' + file.plugin + ') belongs to ' + owners.length + ' packs');
    return {...file, pack: owners[0].pack, module: owners[0].module};
  });
}

export async function stageAndroidPluginPacks(android, all) {
  const files = await androidPluginFiles();
  await mkdir(all, {recursive: true});
  const ids = new Set(files.map(file => file.id));
  for (const name of await readdir(all)) if (!ids.has(name)) await rm(join(all, name), {force: true});
  let fetched = 0, total = 0;
  const sizes = new Map();
  for (const file of files) {
    const result = await readPluginFile(file, join(all, file.id));
    fetched += Number(result.fetched); total += result.bytes.length; sizes.set(file.id, result.bytes.length);
  }
  const packs = {};
  for (const row of ANDROID_PLUGIN_PACKS) {
    const folder = join(android, row.module, 'src/main/assets/plugins'), own = files.filter(file => file.pack === row.pack);
    await rm(folder, {recursive: true, force: true});
    await mkdir(folder, {recursive: true});
    for (const file of own) await link(join(all, file.id), join(folder, file.id)).catch(() => readPluginFile(file, join(folder, file.id)));
    packs[row.pack] = {files: own.length, bytes: own.reduce((sum, file) => sum + sizes.get(file.id), 0)};
  }
  return {files: files.length, fetched, bytes: total, packs};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [android, all] = process.argv.slice(2);
  if (!android || !all) { console.error('usage: node tools/android-plugin-packs.mjs <android-dir> <all-files-dir>'); process.exit(2); }
  stageAndroidPluginPacks(resolve(android), resolve(all)).then(result => console.log(JSON.stringify(result)),
    error => { console.error(String(error && error.message || error)); process.exit(1); });
}
