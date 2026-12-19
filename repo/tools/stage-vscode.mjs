// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {extensionFindings, stageExtension} from '../vscode/stage.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function stageVscodePublic(out) {
  const staged = await stageExtension(join(out, 'vscode'));
  await mkdir(join(out, '.github/workflows'), {recursive: true});
  await cp(join(repo, 'vscode/github/vscode.yml'), join(out, '.github/workflows/vscode.yml'));
  const findings = extensionFindings(out);
  if (findings.length) throw new Error('refused: ' + findings.join('; '));
  return staged;
}
