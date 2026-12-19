// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function jxlVersion(repo) {
  const found = /^const version = '([^']+)';$/m.exec(readFileSync(join(repo, 'tools/jxl7-build.mjs'), 'utf8'));
  if (!found) throw new Error('tools/jxl7-build.mjs declares no version');
  return found[1];
}
