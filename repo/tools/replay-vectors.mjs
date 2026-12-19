import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKernel, createState } from '../agent/kernel.mjs';
import { replay } from './vectors/replay.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const suite = JSON.parse(await readFile(resolve(root, 'tools/vectors/decision-vectors.json'), 'utf8'));
const results = await replay(suite, { createKernel, createState });
console.log(`replaying ${suite.vectors.length} decision vectors in node, ${new Date().toISOString().replace('T', ' ').slice(0, 19)} UTC`);
for (const row of results) {
  if (row.problems.length) { console.log('FAIL ' + row.name); for (const p of row.problems) console.log('     ' + p); }
  else console.log('PASS ' + row.name);
}
const failed = results.filter(r => r.problems.length).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
