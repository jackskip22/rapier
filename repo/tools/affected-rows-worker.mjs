// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {affectedRows} from './affected-rows.mjs';

const [requestPath, resultPath, extra] = process.argv.slice(2);
if (!requestPath || !resultPath || extra) {
  throw new Error('Usage: node tools/affected-rows-worker.mjs <request.json> <result.json>');
}
const request = JSON.parse(readFileSync(resolve(requestPath), 'utf8'));
if (!request || typeof request !== 'object' || Array.isArray(request)) {
  throw new Error('The affected-row request must be a JSON object');
}
const {repoRoot, base, head, knownFailures = []} = request;
if (typeof repoRoot !== 'string' || typeof base !== 'string' || typeof head !== 'string'
    || !Array.isArray(knownFailures) || knownFailures.some(name => typeof name !== 'string')) {
  throw new Error('The request requires repoRoot, base, head and an optional knownFailures string array');
}
const result = await affectedRows({repoRoot, base, head, knownFailures});
const target = resolve(resultPath), pending = target + '.pending-' + process.pid;
try {
  writeFileSync(pending, JSON.stringify(result, null, 2) + '\n', {flag: 'wx'});
  renameSync(pending, target);
} finally { rmSync(pending, {force: true}); }
