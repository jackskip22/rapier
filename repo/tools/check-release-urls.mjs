// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function hostedResources(report, repository = 'all') {
  if (!['all', 'rapier', 'rapier-plugins', 'external'].includes(repository)) throw new Error('Invalid repository filter');
  if (!Array.isArray(report.resources) || !report.resources.length) throw new Error('Empty resource manifest');
  const entries = new Map();
  for (const file of report.resources) {
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256 || '') ||
        !/^[A-Za-z0-9+/]{64}$/.test(file.sri || '')) throw new Error('Invalid resource identity');
    for (const address of new Set([file.url, file.manifestUrl].filter(Boolean))) {
      const url = new URL(address);
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('Unsafe resource URL');
      const owner = /^https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/(rapier(?:-plugins)?)@v[^/]+\//.exec(address)?.[1] || 'external';
      if (repository !== 'all' && owner !== repository) continue;
      const row = {url: address, repository: owner, bytes: file.bytes, sha256: file.sha256, sri: file.sri};
      if (entries.has(address) && JSON.stringify(entries.get(address)) !== JSON.stringify(row))
        throw new Error('Conflicting resource identities: ' + address);
      entries.set(address, row);
    }
  }
  if (!entries.size) throw new Error('No resource URLs selected');
  return [...entries.values()].sort((a, b) => a.url.localeCompare(b.url, 'en'));
}

export async function checkHostedResources(report, {repository = 'all', timeout = 20000, jobs = 6, fetcher = globalThis.fetch} = {}) {
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 16 || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 120000)
    throw new Error('Invalid bounded fetch settings');
  const entries = hostedResources(report, repository), results = new Array(entries.length);
  let next = 0;
  await Promise.all(Array.from({length: Math.min(jobs, entries.length)}, async () => {
    for (let at; (at = next++) < entries.length;) {
      const expected = entries[at];
      let response;
      try {
        response = await fetcher(expected.url, {signal: AbortSignal.timeout(timeout), redirect: 'error'});
        if (response.status !== 200) throw new Error('HTTP ' + response.status);
        if (!response.body) throw new Error('Missing response body');
        const sha256 = createHash('sha256'), sha384 = createHash('sha384');
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > expected.bytes) throw new Error('Body exceeds pinned byte length');
          sha256.update(chunk); sha384.update(chunk);
        }
        const actual = {bytes, sha256: sha256.digest('hex'), sri: sha384.digest('base64')};
        const status = ['bytes', 'sha256', 'sri'].every(key => actual[key] === expected[key]) ? 'PASS' : 'FAIL';
        results[at] = {...expected, status, actual, ...(status === 'FAIL' ? {error: 'Hosted bytes differ from pinned resource'} : {})};
      } catch (error) {
        await response?.body?.cancel().catch(() => {});
        results[at] = {...expected, status: 'FAIL', error: error.message};
      }
    }
  }));
  return {release: report.release, repository, observedAt: new Date().toISOString(), timeout, jobs,
    status: results.every(row => row.status === 'PASS') ? 'PASS' : 'FAIL',
    checked: results.length, passed: results.filter(row => row.status === 'PASS').length, results};
}

async function main(args) {
  const [input, repository = 'all', output] = args;
  if (!input || args.length > 3) throw new Error('Usage: check-release-urls.mjs <resources.json> [all|rapier|rapier-plugins|external] [receipt.json]');
  const bytes = await readFile(input), report = JSON.parse(bytes);
  const result = {manifestSha256: createHash('sha256').update(bytes).digest('hex'),
    ...await checkHostedResources(report, {repository})};
  if (output) await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({status: result.status, release: result.release, checked: result.checked, passed: result.passed,
    failures: result.results.filter(row => row.status !== 'PASS').map(({url, error}) => ({url, error}))}, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
