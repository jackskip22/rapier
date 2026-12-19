// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, rm, readdir, copyFile} from 'node:fs/promises';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const REAL_NAME = 'jpegxl', SOURCE_NAME = 'rapier-jxl';
export const PLAIN_NAME = true;
async function files(folder, base = folder) {
  const out = [];
  for (const entry of (await readdir(folder, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : 1)) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) out.push(...await files(path, base)); else out.push(path.slice(base.length + 1));
  }
  return out;
}

export function nameUses(from, to) {
  const n = from.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  return [
    [new RegExp(`(\\b(?:from|import|require|resolve|declare module)\\s*\\(?\\s*)(['"\`])${n}(?=[/'"\`])`, 'g'), `$1$2${to}`],
    [new RegExp(`\\b((?:npm (?:install|i)|npx|pnpm (?:add|dlx)|yarn (?:add|dlx)|bun add|bunx)(?: -{1,2}[\\w-]+)*) ${n}\\b`, 'g'), `$1 ${to}`],
    [new RegExp(`\`${n}(/[\\w./-]+)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`\`${n}(@\\d[\\w.-]*)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`("dependencies"|"devDependencies"|"peerDependencies")(\\s*:\\s*\\{[^}]*?)"${n}"(\\s*:\\s*"\\d)`, 'g'), `$1$2"${to}"$3`],
    [new RegExp(`\\bnode_modules/${n}\\b`, 'g'), `node_modules/${to}`],
    [new RegExp(`\\bnpm:${n}\\b`, 'g'), `npm:${to}`],
    [new RegExp(`\\b(cdn\\.jsdelivr\\.net/npm|unpkg\\.com|esm\\.sh|esm\\.run)/${n}\\b`, 'g'), `$1/${to}`],
    [new RegExp(`\\bnpmjs\\.com/package/${n}\\b`, 'g'), `npmjs.com/package/${to}`],
    [new RegExp(`\\bimg\\.shields\\.io/npm/(\\w+)/${n}\\b`, 'g'), `img.shields.io/npm/$1/${to}`],
  ];
}
const TEXT = /\.(?:md|mjs|js|cjs|ts|mts|d\.ts|html|json|jsonc|toml|txt|astro|tsx|jsx)$/;

export async function renamed(dir, name) {
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')), from = manifest.name, rules = nameUses(from, name);
  const out = {}, changed = [];
  for (const path of await files(dir)) {
    if (path === 'package.json') continue;
    if (/^(dist|types)\//.test(path) || !TEXT.test(path)) { out[path] = null; continue; }
    const text = await readFile(join(dir, path), 'utf8');
    let uses = 0, next = text;
    for (const [pattern, replacement] of rules) next = next.replace(pattern, (...match) => { uses++; return replacement.replace(/\$(\d)/g, (_, i) => match[+i]); });
    if (next === text) out[path] = null; else { out[path] = next; changed.push({path, uses}); }
  }
  const bin = Object.fromEntries(Object.entries(manifest.bin || {}).map(([command, path]) => [command === from ? name : command, path]));
  out['package.json'] = JSON.stringify({...manifest, name, bin}, null, 1) + '\n';
  changed.unshift({path: 'package.json', uses: 1 + Object.keys(bin).filter(command => command === name).length});
  return {from, files: out, changed};
}

export async function write(out, entries, from) {
  await rm(out, {recursive: true, force: true});
  for (const [path, text] of Object.entries(entries)) {
    await mkdir(dirname(join(out, path)), {recursive: true});
    if (text === null) await copyFile(join(from, path), join(out, path)); else await writeFile(join(out, path), text);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, dir, out, name] = process.argv.slice(2);
  if (operation !== 'rename' || !dir || !out || !name) {
    console.error('usage: node tools/jxl-names.mjs rename <package dir> <out> <name>'); process.exit(2);
  }
  const {from, files: entries, changed} = await renamed(resolve(dir), name);
  await write(resolve(out), entries, resolve(dir));
  console.log(JSON.stringify({renamed: from + ' -> ' + name, changed}, null, 1));
}
