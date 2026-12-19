import {spawn} from 'node:child_process';
import {existsSync, lstatSync, mkdirSync, readdirSync, symlinkSync, unlinkSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join, relative, resolve} from 'node:path';

export const ALONE = ['decode-capture-limits.test.mjs', 'e89-release.test.mjs', 'capture-photo-hinted.test.mjs'];

export const CORPUS = [];

const repo = join(dirname(fileURLToPath(import.meta.url)), '..'), dir = join(repo, 'images/jxl/v7/test');
const corpus = process.argv.includes('--corpus'), args = process.argv.slice(2).filter(a => a !== '--corpus'), flags = args.some(a => a.startsWith('--test-concurrency')) ? args : ['--test-concurrency=4', ...args];
const files = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && (corpus || !CORPUS.includes(f))).sort(), path = f => relative(repo, join(dir, f));
const built = join(repo, 'dist/jxl7');
if (!process.env.JXL_PACKAGE && existsSync(join(built, 'package.json'))) process.env.JXL_PACKAGE = built;
if (process.env.JXL_PACKAGE) {
  const link = join(repo, 'images/jxl/node_modules/rapier-jxl'), kind = (() => { try { return lstatSync(link); } catch { return null; } })();
  if (kind && !kind.isSymbolicLink()) throw new Error(`${link} is not a link; move it away first.`);
  mkdirSync(dirname(link), {recursive: true});
  if (kind) unlinkSync(link);
  symlinkSync(resolve(process.env.JXL_PACKAGE), link, 'dir');
}
const totals = {tests: 0, pass: 0, fail: 0, skipped: 0};
const run = list => new Promise(resolve => {
  const child = spawn(process.execPath, ['--test', ...flags, ...list.map(path)], {cwd: repo, env: corpus ? {...process.env, JXL_CORPUS: '1'} : process.env, stdio: ['ignore', 'pipe', 'inherit']});
  let tail = '';
  child.stdout.on('data', chunk => {
    process.stdout.write(chunk);
    tail = (tail + chunk).slice(-4096);
  });
  child.on('error', error => {
    console.error(`# suite: ${error.message}`);
    resolve(false);
  });
  child.on('close', (code, signal) => {
    for (const key of Object.keys(totals)) totals[key] += +(tail.match(new RegExp(`^# ${key} (\\d+)$`, 'm'))?.[1] ?? 0);
    if (signal) console.error(`# suite: stopped by ${signal}`);
    resolve(code === 0 && !signal);
  });
});
const codes = [await run(files.filter(f => !ALONE.includes(f)))];
for (const f of ALONE.filter(f => files.includes(f))) codes.push(await run([f]));
console.log(`# suite: tests ${totals.tests}, pass ${totals.pass}, fail ${totals.fail}, skipped ${totals.skipped}`);
process.exit(codes.every(Boolean) ? 0 : 1);
