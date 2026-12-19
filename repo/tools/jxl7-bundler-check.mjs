// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir} from 'node:fs/promises';
import {join, posix} from 'node:path';
import {fileURLToPath} from 'node:url';

const NODE_IMPORT = /\bimport\s*\(\s*["'`](node:[^"'`]+)["'`]|\bfrom\s*["'](node:[^"']+)["']|\bimport\s*["'](node:[^"']+)["']|\brequire\s*\(\s*["'`](node:[^"'`]+)["'`]/g;
const FREE_PROCESS = /(?<![.\w$])process\.[A-Za-z]/;
const RELATIVE_IMPORT = /\bimport\s*\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]\s*\)|\bfrom\s*["'](\.{1,2}\/[^"']+)["']|\bimport\s*["'](\.{1,2}\/[^"']+)["']/g;
const WORKER_URL = /new URL\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]\s*,\s*import\.meta\.url\s*\)/g;

export async function bundlerRefusals(folder, paths, metafile) {
  const shipped = new Set(paths), refusals = [];
  const manifest = JSON.parse(await readFile(join(folder, 'package.json'), 'utf8'));
  const commands = new Set(Object.values(manifest.bin ?? {}).map(path => posix.normalize(path)));
  for (const path of commands) if (JSON.stringify(manifest.exports ?? {}).includes(path)) refusals.push(`${path} is the command and an export`);
  const exported = JSON.stringify(manifest.exports ?? {}), importsOf = async path => [...(await readFile(join(folder, path), 'utf8'))
    .matchAll(RELATIVE_IMPORT)].map(match => posix.normalize(posix.join(posix.dirname(path), match.slice(1).find(Boolean))));
  const code = paths.filter(path => path.startsWith('dist/') && /\.(mjs|js)$/.test(path));
  const importers = new Map();
  for (const path of code) for (const target of await importsOf(path)) importers.set(target, [...(importers.get(target) ?? []), path]);
  for (const [target, from] of importers) if (!commands.has(target) && !exported.includes(target.replace(/^dist\//, '')) && from.every(path => commands.has(path))) commands.add(target);
  for (const path of paths.filter(path => path.startsWith('dist/') && /\.(mjs|js)$/.test(path))) {
    if (commands.has(path)) continue;
    const text = await readFile(join(folder, path), 'utf8');
    const specifiers = [...text.matchAll(NODE_IMPORT)].map(match => match.slice(1).find(Boolean));
    for (const specifier of new Set(specifiers)) {
      const count = specifiers.filter(other => other === specifier).length;
      refusals.push(`${path} imports ${specifier}` + (count > 1 ? ` (${count} times)` : ''));
    }
    if (FREE_PROCESS.test(text)) refusals.push(`${path} reads a free process`);
    for (const [, name] of text.matchAll(WORKER_URL)) {
      const target = posix.normalize(posix.join(posix.dirname(path), name));
      if (!shipped.has(target)) refusals.push(`${path} names ${name}, which does not ship`);
    }
  }
  const texts = new Map();
  for (const path of code) texts.set(path, await readFile(join(folder, path), 'utf8'));
  const resolve = (from, name) => posix.normalize(posix.join(posix.dirname(from), name));
  const spawns = path => [...texts.get(path).matchAll(WORKER_URL)].map(([, name]) => resolve(path, name));
  for (const path of code) for (const worker of new Set(spawns(path))) {
    if (!texts.has(worker)) continue;
    const seen = new Set([worker]), queue = [worker];
    while (queue.length) for (const match of texts.get(queue.shift()).matchAll(RELATIVE_IMPORT)) {
      const next = resolve(worker, match.slice(1).find(Boolean));
      if (texts.has(next) && !seen.has(next)) { seen.add(next); queue.push(next); }
    }
    const cycle = [...seen].filter(file => spawns(file).includes(worker));
    if (cycle.length) refusals.push(`${worker}'s import graph starts ${worker} again (${cycle.join(', ')})`);
  }
  return [...new Set(refusals)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2], paths = [];
  const walk = async (dir, prefix) => { for (const entry of await readdir(dir, {withFileTypes: true}))
    entry.isDirectory() ? await walk(join(dir, entry.name), prefix + entry.name + '/') : paths.push(prefix + entry.name);
  };
  await walk(folder, '');
  const metafilePath = process.argv[3] ?? folder.replace(/\/$/, '') + '.records/metafile.json';
  const metafile = await readFile(metafilePath, 'utf8').then(JSON.parse, () => null);
  const refusals = await bundlerRefusals(folder, paths, metafile);
  console.log(refusals.length ? refusals.join('\n') : 'static scan passed: no node: import or free process in shipped code ' +
    '(none excepted but the command, package.json bin: metadata.mjs loads node:zlib by getBuiltinModule since Q8, 30 Oct), every new URL file ships, and no worker\'s import graph ' +
    'starts that worker. This does not run a bundler.');
  process.exitCode = refusals.length ? 1 : 0;
}
