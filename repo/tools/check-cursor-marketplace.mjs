#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {cpSync, mkdtempSync, rmSync, existsSync, symlinkSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cursorSubmissionProblems} from './plugin-package.mjs';

export function runCursorValidator(staged, reference) {
  staged = resolve(staged); reference = resolve(reference);
  for (const file of ['scripts/validate-plugins.mjs', 'schemas/plugin.schema.json', 'schemas/marketplace.schema.json'])
    if (!existsSync(join(reference, file))) throw new Error('not a cursor/plugins checkout: missing ' + file);
  const copy = mkdtempSync(join(tmpdir(), 'rapier-cursor-validate-'));
  try {
    cpSync(staged, copy, {recursive: true});
    for (const dir of ['scripts', 'schemas']) cpSync(join(reference, dir), join(copy, dir), {recursive: true});
    if (existsSync(join(reference, 'node_modules'))) symlinkSync(join(reference, 'node_modules'), join(copy, 'node_modules'));
    const run = spawnSync(process.execPath, ['scripts/validate-plugins.mjs'], {cwd: copy, encoding: 'utf8'});
    const digest = file => createHash('sha256').update(readFileSync(join(reference, file))).digest('hex').slice(0, 8);
    return {status: run.status, output: (run.stdout + run.stderr).trim(),
      validator: digest('scripts/validate-plugins.mjs'), pluginSchema: digest('schemas/plugin.schema.json'), marketplaceSchema: digest('schemas/marketplace.schema.json')};
  } finally { rmSync(copy, {recursive: true, force: true}); }
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const [staged, reference] = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
  if (!staged || !reference) { console.error('usage: check-cursor-marketplace.mjs <staged-root> <cursor-plugins-checkout>'); process.exit(2); }
  const result = runCursorValidator(staged, reference);
  if (process.argv.includes('--submission')) result.submissionProblems = cursorSubmissionProblems(join(resolve(staged), 'cursor'));
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 0 && !result.submissionProblems?.length ? 0 : 1;
}
