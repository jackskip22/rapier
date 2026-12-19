// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../images/jxl');
const files = [root, resolve(root, 'v7')].flatMap(dir => readdirSync(dir).filter(name => name.endsWith('.mjs')).map(name => resolve(dir, name)));
const IMPORT = /^\s*(?:import|export)\b[^'"\n]*?from\s*['"](\.[^'"]+)['"]|^\s*import\s*['"](\.[^'"]+)['"]/gm;
const edges = new Map();
const importsOf = file => {
  if (!edges.has(file)) {
    let text = '';
    try { text = readFileSync(file, 'utf8'); } catch {}
    edges.set(file, [...text.matchAll(IMPORT)].map(match => resolve(dirname(file), match[1] || match[2])).filter(to => to !== file));
  }
  return edges.get(file);
};
const done = new Set(), cycles = new Map();
const walk = (file, path) => {
  const at = path.indexOf(file);
  if (at >= 0) {
    const cycle = path.slice(at), least = cycle.reduce((a, b) => a < b ? a : b), from = cycle.indexOf(least);
    const ordered = [...cycle.slice(from), ...cycle.slice(0, from)];
    cycles.set(ordered.join('>'), ordered);
    return;
  }
  if (done.has(file)) return;
  path.push(file);
  for (const to of importsOf(file)) walk(to, path);
  path.pop();
  done.add(file);
};
for (const file of files) walk(file, []);
for (const cycle of cycles.values()) console.log('import cycle: ' + [...cycle, cycle[0]].map(file => relative(root, file)).join(' -> '));
if (cycles.size) process.exit(1);
console.log('no import cycle in ' + files.length + ' modules');
