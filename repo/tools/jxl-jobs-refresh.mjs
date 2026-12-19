import {createHash} from 'node:crypto';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repo = resolve(fileURLToPath(new URL('..', import.meta.url))), jobs = join(repo, 'images/jxl/v7/jobs');
const CORE = /(\/\/ selftest\.mjs begin\n)[\s\S]*?(\/\/ selftest\.mjs end)/;

export async function selftestExpected(pkg, version) {
  const load = name => import(pathToFileURL(join(pkg, 'dist', name + '.mjs')).href);
  const [{encode}, {recompress, restore}, {decode}, {verify}] = await Promise.all(['max', 'jpeg', 'decode', 'verify.node'].map(load));
  const {selftest} = await import(pathToFileURL(join(repo, 'images/jxl/v7/selftest.mjs')).href);
  const manifest = {...JSON.parse(await readFile(join(jobs, 'pictures/manifest.json'), 'utf8')), version, expected: {}};
  const record = await selftest({modules: {encode, recompress, restore, decode, verify}, manifest, picture: file => readFile(join(jobs, 'pictures', file))});
  if (record.status !== 'pass') throw new Error('The self-test fails on the built package: ' + record.rows.filter(row => row.status !== 'pass').map(row => row.id + ' ' + (row.error?.message || '')).join('; '));
  for (const row of record.rows) manifest.expected[row.id] = row.sha256;
  return manifest;
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function jobsRelease(pkg) {
  const {version} = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8'));
  const html = await readFile(join(jobs, 'run.html'), 'utf8');
  const line = html.match(/^const RELEASE = (\{.*\});$/m);
  if (!line) throw new Error('jobs/run.html has no RELEASE line');
  const modules = {};
  for (const name of ['max', 'rapier', 'jpeg', 'decode', 'verify']) {
    const bytes = await readFile(join(pkg, 'dist', name + '.mjs'));
    modules[name] = {bytes: bytes.length, sha256: sha256(bytes)};
  }
  return {version, release: {version, modules}, html, line: line[0]};
}

export async function refreshJobs(pkg, check = false, into = jobs) {
  const {version, release, html, line} = await jobsRelease(pkg), stale = [], writes = [];
  const manifest = await selftestExpected(pkg, version), manifestText = JSON.stringify(manifest, null, 2) + '\n';
  if (manifestText !== await readFile(join(jobs, 'pictures/manifest.json'), 'utf8')) { stale.push('pictures/manifest.json'); writes.push(['pictures/manifest.json', manifestText]); }
  const coreFile = await readFile(join(repo, 'images/jxl/v7/selftest.mjs'), 'utf8'), core = coreFile.replace(/^\/\/ SPDX[^\n]*\n/, '').replace(/^export /gm, '').trimEnd();
  if (!CORE.test(html)) throw new Error('jobs/run.html has no selftest.mjs section');
  const page = html.replace(line, 'const RELEASE = ' + JSON.stringify({...release, selftest: manifest}) + ';').replace(CORE, (_, begin, end) => begin + core + '\n' + end);
  if (page !== html) { stale.push('run.html'); writes.push(['run.html', page]); }
  const workerCore = coreFile;
  if (workerCore !== await readFile(join(jobs, 'cloudflare-workers/selftest.mjs'), 'utf8').catch(() => '')) { stale.push('cloudflare-workers/selftest.mjs'); writes.push(['cloudflare-workers/selftest.mjs', workerCore]); }
  for (const name of [...(await readdir(jobs)).filter(name => name.endsWith('.md')), 'cloudflare-workers/package.json']) {
    const text = await readFile(join(jobs, name), 'utf8'), next = text.replace(/rapier-jxl@\d+\.\d+\.\d+/g, 'rapier-jxl@' + version)
      .replace(/"rapier-jxl": "\d+\.\d+\.\d+"/g, `"rapier-jxl": "${version}"`);
    if (next !== text) { stale.push(name); writes.push([name, next]); }
  }
  if (!check) for (const [name, text] of writes) await writeFile(join(into, name), text);
  return {version, stale};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), at = args.indexOf('--package');
  const pkg = resolve(at >= 0 ? args[at + 1] : join(repo, 'dist/jxl7')), check = args.includes('--check');
  const {version, stale} = await refreshJobs(pkg, check);
  if (check && stale.length) {
    console.error(`jobs/ pins another release than ${version}: ${stale.join(', ')}. Run node tools/jxl-jobs-refresh.mjs and commit.`);
    process.exitCode = 1;
  } else console.log(stale.length ? `jobs/ now pins ${version}: ${stale.join(', ')}` : `jobs/ pins ${version}`);
}
