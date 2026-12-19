// SPDX-License-Identifier: MIT
import {readFile, readdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join, relative, resolve, sep} from 'node:path';

const REQUIRED = Object.freeze({'./verify': 'verify', './resumable': 'resumable'});
const digest = data => createHash('sha256').update(data).digest('hex');
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function checkedNewExportReceipt(entry, runtime, runtimeSha256, probeSha256, receipt) {
  if (receipt?.entry !== entry || receipt.runtime !== runtime || receipt.runtimeSha256 !== runtimeSha256 ||
      receipt.passed !== true || !Number.isSafeInteger(receipt.calls) || receipt.calls < 1 ||
      receipt.fetchAttempts !== 0 || receipt.loaderAttempts !== 0 ||
      !isHash(runtimeSha256) || !isHash(probeSha256))
    throw new Error(`${entry}: installed-package probe did not prove the exact runtime, nonempty execution and zero post-import loads/fetches`);
  return {entry, runtime, runtimeSha256, probeSha256, calls: receipt.calls,
    fetchAttempts: 0, loaderAttempts: 0, passed: true, scope: 'default import only; native/conditional hosts require separate receipts'};
}

export async function runNewExportProbes({out, imageRoot, exportsMap, stagedFiles = []}) {
  const proofs = [];
  if (Object.keys(REQUIRED).some(entry => Object.hasOwn(exportsMap, entry)) && !stagedFiles.length)
    throw new Error('new public export probes require a complete staged file inventory');
  for (const [entry, moduleName] of Object.entries(REQUIRED)) {
    if (!Object.hasOwn(exportsMap, entry)) continue;
    const runtime = exportsMap[entry]?.import;
    if (typeof runtime !== 'string' || !/^\.\/dist\/[\w.-]+\.mjs$/.test(runtime))
      throw new Error(`${entry}: missing explicit shipped default import runtime`);
    const shipped = resolve(out, runtime);
    if (!shipped.startsWith(resolve(out) + sep)) throw new Error(`${entry}: runtime outside staged package`);
    const runtimeSha256 = digest(await readFile(shipped));
    const probeFile = join(imageRoot, 'v7/test', `${moduleName}-installed-probe.mjs`);
    let probeSha256;
    try { probeSha256 = digest(await readFile(probeFile)); }
    catch { throw new Error(`${entry}: missing owner-maintained installed-package probe ${probeFile}`); }
    let receipt;
    try {
      receipt = JSON.parse(execFileSync(process.execPath, [probeFile, out, entry], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 300_000,
      }).trim());
    } catch (error) { throw new Error(`${entry}: installed-package probe failed: ${error.message}`); }
    const proof = checkedNewExportReceipt(entry, runtime, runtimeSha256, probeSha256, receipt);
    if (digest(await readFile(shipped)) !== runtimeSha256) throw new Error(`${entry}: probe changed the tested module`);
    proofs.push(proof);
  }
  for (const file of stagedFiles) {
    if (digest(await readFile(join(out, file.path))) !== file.sha256)
      throw new Error(`installed-package probe changed staged file ${file.path}`);
  }
  const present = (await readdir(out, {recursive: true, withFileTypes: true}))
    .filter(entry => !entry.isDirectory())
    .map(entry => relative(out, join(entry.parentPath ?? entry.path, entry.name))).sort();
  const expected = stagedFiles.map(file => file.path).sort();
  if (JSON.stringify(present) !== JSON.stringify(expected))
    throw new Error('installed-package probe changed staged file set');
  return proofs;
}
