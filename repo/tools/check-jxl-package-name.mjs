// SPDX-License-Identifier: AGPL-3.0-only
import {readdir, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const OLD_ADVICE = Object.freeze([/\buse rapier-jxl(?![-\w])/, /\bfrom rapier-jxl\//, /\bnpx rapier-jxl(?![-\w])/]);
const TEXT = /\.(?:mjs|cjs|js|mts|ts|html|md)$/;

export async function packageNameHits(staged, docs) {
  const hits = [];
  const scan = async (directory, label, only) => {
    if (!existsSync(directory)) return;
    for (const entry of await readdir(directory, {recursive: true, withFileTypes: true})) {
      const path = join(entry.parentPath ?? entry.path, entry.name), rel = relative(directory, path);
      if (!entry.isFile() || !TEXT.test(entry.name) || (only && !only.test(rel))) continue;
      (await readFile(path, 'utf8')).split('\n').forEach((line, index) => {
        for (const pattern of OLD_ADVICE) { const match = pattern.exec(line); if (match) hits.push(label + rel + ':' + (index + 1) + ': "' + match[0] + '"'); }
      });
    }
  };
  await scan(staged, '', /^(?:dist|types)\//);
  if (docs) await scan(docs, 'jxl/docs/');
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hits = await packageNameHits(resolve(process.argv[2] || '.'), process.argv[3] && resolve(process.argv[3]));
  for (const hit of hits) console.log(hit);
  process.exitCode = hits.length ? 1 : 0;
}
