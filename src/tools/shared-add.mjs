// SPDX-License-Identifier: MIT
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export const ADD = 'packages/add.mjs';
export function besideAdd(text) {
  const beside = text.replace(/(?<=^import \{library\} from ')(?:\.\.\/)+(?:packages\/)?add\.mjs(?=';$)/m, './add.mjs');
  if (beside === text) throw new Error('refused: this cli.mjs does not import ' + ADD);
  return beside;
}
export function putAdd(repo, folder) {
  const cli = join(folder, 'cli.mjs');
  writeFileSync(cli, besideAdd(readFileSync(cli, 'utf8')));
  copyFileSync(join(repo, ADD), join(folder, 'add.mjs'));
}
