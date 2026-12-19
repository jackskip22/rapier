// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {androidPluginFiles} from './android-plugin-packs.mjs';
import {checkPackedPluginPins} from './check-packed-plugin-pins.mjs';

export async function stagePluginCatalogue(assets, output, page, {app = 'rapier'} = {}) {
  if (!page) throw new Error('Android plugin catalogue: staged HTML is required');
  if (!['rapier', 'watercolor'].includes(app)) throw new Error('Android plugin catalogue: unknown app');
  const files = app === 'watercolor' ? [] : await androidPluginFiles();
  const ids = files.map(file => file.id);
  if (new Set(ids).size !== ids.length || ids.some(id => !/^[A-Za-z0-9._-]+$/.test(id))) {
    throw new Error('Android plugin catalogue: duplicate or invalid resource id');
  }
  const actual = app === 'watercolor' ? [] : await readdir(assets, {withFileTypes: true});
  if (actual.some(entry => !entry.isFile()) ||
      JSON.stringify(actual.map(entry => entry.name).sort()) !== JSON.stringify([...ids].sort())) {
    throw new Error('Android plugin catalogue: staged file set differs from canonical resource pins');
  }
  const rows = [];
  for (const file of files) {
    const bytes = await readFile(join(assets, file.id));
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 1 || bytes.length !== file.bytes ||
        createHash('sha384').update(bytes).digest('base64') !== file.sri) {
      throw new Error('Android plugin catalogue: staged resource differs from its length/SHA-384 pin: ' + file.id);
    }
    rows.push({id: file.id, bytes: bytes.length, pack: file.pack});
  }
  if (app === 'rapier') await checkPackedPluginPins(page, files);
  const packs = [...new Set(rows.map(row => row.pack))];
  if (rows.some(row => /[\t\n"\\]/.test(row.id))) throw new Error('Android plugin catalogue: an id cannot ride in the table string');
  const table = rows.map(row => row.id + '\t' + row.bytes + '\t' + packs.indexOf(row.pack)).join('\n');
  if (Buffer.byteLength(table) > 60000) throw new Error('Android plugin catalogue: the table outgrew one string constant');
  const source = '// Generated from verified androidPluginFiles(); do not hand-edit.\n' +
    'package app.rapier;\n\nfinal class RapierPluginFiles {\n' +
    '    static final java.util.Map<String, Long> FILES;\n    static final java.util.Map<String, String> PACKS;\n    static {\n' +
    '        String[] packs = {' + packs.map(pack => JSON.stringify(pack)).join(', ') + '};\n' +
    '        java.util.LinkedHashMap<String, Long> files = new java.util.LinkedHashMap<>();\n' +
    '        java.util.LinkedHashMap<String, String> packOf = new java.util.LinkedHashMap<>();\n' +
    '        for (String row : ' + (table ? JSON.stringify(table) + '.split("\\n")' : 'new String[0]') + ') {\n' +
    '            String[] cell = row.split("\\t");\n' +
    '            files.put(cell[0], Long.parseLong(cell[1]));\n' +
    '            packOf.put(cell[0], packs[Integer.parseInt(cell[2])]);\n' +
    '        }\n' +
    '        FILES = java.util.Collections.unmodifiableMap(files);\n        PACKS = java.util.Collections.unmodifiableMap(packOf);\n    }\n' +
    '    private RapierPluginFiles() {}\n}\n';
  const folder = join(output, 'app/rapier');
  await mkdir(folder, {recursive: true});
  await writeFile(join(folder, 'RapierPluginFiles.java'), source);
  return {files: rows.length, bytes: rows.reduce((sum, row) => sum + row.bytes, 0)};
}

export function readPluginCatalogue(java) {
  const packs = JSON.parse('[' + /String\[\] packs = \{([^}]*)\};/.exec(java)[1] + ']');
  if (/for \(String row : new String\[0\]\)/.test(java)) return [];
  const table = JSON.parse(/for \(String row : ("(?:[^"\\]|\\.)*")\.split/.exec(java)[1]);
  return table.split('\n').map(row => { const [id, bytes, pack] = row.split('\t'); return {id, bytes: Number(bytes), pack: packs[Number(pack)]}; });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [assets, output, page] = process.argv.slice(2);
  if (!assets || !output || !page) throw new Error('usage: node tools/stage-plugin-catalogue.mjs staged-assets generated-sources staged-rapier.html');
  const at = process.argv.indexOf('--app');
  console.log(JSON.stringify(await stagePluginCatalogue(resolve(assets), resolve(output), resolve(page), {app: at < 0 ? 'rapier' : process.argv[at + 1]})));
}
