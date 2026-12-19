import {spawn} from 'node:child_process';
import {mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, lstatSync, unlinkSync, writeFileSync, appendFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..'), jxl = join(repo, 'images/jxl');
const optionPairs = process.argv.slice(2).filter(a => a.startsWith('--')).map(a => a.slice(2).split(/=(.*)/s));
const flags = Object.fromEntries(optionPairs);
if (Object.keys(flags).length !== optionPairs.length || '' in flags) { console.error('Empty or repeated suite option'); process.exit(2); }
const unknown = Object.keys(flags).find(name => !['jobs', 'timeout', 'tier', 'out', 'logs', 'list'].includes(name));
if (unknown) { console.error(`Unknown suite option --${unknown}`); process.exit(2); }
for (const name of ['out', 'logs']) {
  if (name in flags && !flags[name]?.trim()) { console.error(`--${name} needs a nonempty path`); process.exit(2); }
}
if ('list' in flags && flags.list !== undefined) { console.error('--list takes no value'); process.exit(2); }
const jobs = Number('jobs' in flags ? flags.jobs : 3);
const timeout = Number('timeout' in flags ? flags.timeout : (flags.tier === 'package' ? 1800 : 600)) * 1000;
if (!Number.isSafeInteger(jobs) || jobs < 1) { console.error('--jobs must be a positive safe integer'); process.exit(2); }
if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483647) { console.error('--timeout must be greater than 0 and at most 2147483.647 seconds'); process.exit(2); }
const named = process.argv.slice(2).filter(a => !a.startsWith('--')).map(a => resolve(a));
const tests = (dir, end = '.test.mjs') => readdirSync(dir).filter(f => f.endsWith(end)).sort().map(f => join(dir, f));
const folders = [join(jxl, 'v7/test'), join(jxl, 'rs1-test'), join(jxl, 're1-test'), join(repo, 'tools/jxl-gate'), join(repo, 'tools/jxl-laws')];
const defaults = () => [...folders.flatMap(dir => tests(dir)), ...tests(join(repo, 'tools')).filter(f => /jxl/.test(f)), ...tests(join(jxl, 'public/test'))];
const tier = flags.tier;
if ('tier' in flags && !['quick', 'full', 'timing', 'package'].includes(tier)) { console.error('--tier is quick, full, timing or package'); process.exit(2); }
const tools = ['JXL_DJXL', 'JXL_CJXL', 'JXL_SSIMULACRA2', 'JXL_OXIDE', 'ESBUILD', 'TERSER', 'JXL_TSC'];
const needs = {quick: tools, full: [...tools, 'JXL_PACKAGE', 'JXL_CORPUS'], timing: [], package: ['JXL_PACKAGE']}[tier] ?? [];
const missing = needs.filter(name => !process.env[name]);
if (missing.length) { console.error(`--tier=${tier} needs ${missing.join(', ')} (docs/testing.md, "The whole rapier-jxl suite")`); process.exit(2); }
const fullOnly = new Set(readFileSync(join(repo, 'tools/jxl-suite-full-only.txt'), 'utf8').split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split('\t')[0]));
const quick = file => !fullOnly.has(relative(repo, file));
const timingFiles = () => [...folders.flatMap(dir => tests(dir, '.timing.mjs')), ...defaults().filter(file => readFileSync(file, 'utf8').includes('process.env.JXL_TIMING'))];
const defaultFiles = () => {
  if (tier === 'package') return tests(join(jxl, 'v7/test'), '-package.test.mjs');
  return tier === 'timing' ? timingFiles() : defaults();
};
let files = named.length ? named.flatMap(p => statSync(p).isDirectory() ? tests(p) : [p]) : defaultFiles();
if (tier === 'quick') { files = files.filter(quick); delete process.env.JXL_PACKAGE; }
if (tier === 'timing') process.env.JXL_TIMING = '1';
if (tier === 'full' || tier === 'timing') process.env.JXL_LARGE = '1';
if ('list' in flags) { for (const file of files) console.log(relative(repo, file)); process.exit(0); }
if (!files.length) { console.error('No test files selected'); process.exit(2); }
if (tier === 'package' && !named.length) {
  const long = file => /[/\\](?:resumable-small-photo|jpeg-still-entry)-package\.test\.mjs$/.test(file);
  files.sort((a, b) => Number(long(b)) - Number(long(a)));
}

const folder = file => file.startsWith(join(jxl, 'v7') + '/') ? join(jxl, 'v7') : file.startsWith(jxl + '/') ? jxl : repo;
const nodeFlags = file => /float16/.test(file) ? ['--js-float16array'] : [];

if (process.env.JXL_PACKAGE) {
  const link = join(jxl, 'node_modules/rapier-jxl'), target = resolve(process.env.JXL_PACKAGE);
  process.env.JXL_PACKAGE = target;
  mkdirSync(dirname(link), {recursive: true});
  const kind = (() => { try { return lstatSync(link); } catch { return null; } })();
  if (kind && !kind.isSymbolicLink()) throw new Error(`${link} is not a link; move it away first.`);
  if (kind) unlinkSync(link);
  symlinkSync(target, link, 'dir');
}

const header = 'file\ttests\tpass\tfail\tskipped\tseconds\texit';
const childEnv = {...process.env};
delete childEnv.NODE_TEST_CONTEXT;
if (flags.out) writeFileSync(flags.out, header + '\n');
if (flags.logs) mkdirSync(flags.logs, {recursive: true});
console.log(header);
let bad = 0, at = 0;
const running = new Set();
const stop = child => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
process.once('SIGTERM', () => { at = files.length; bad++; for (const child of running) stop(child); });
const started = performance.now();
function run(file) {
  return new Promise(done => {
    const t = performance.now(), child = spawn(process.execPath, [...nodeFlags(file), '--test', '--test-reporter=tap', relative(folder(file), file)],
      {cwd: folder(file), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true});
    let text = '', timedOut = false;
    child.stdout.on('data', d => { text += d; }); child.stderr.on('data', d => { text += d; });
    running.add(child);
    const timer = setTimeout(() => { timedOut = true; stop(child); }, timeout);
    child.on('close', (code, signal) => {
      running.delete(child);
      clearTimeout(timer);
      const count = key => Number(text.match(new RegExp(`^# ${key} (\\d+)`, 'm'))?.[1] ?? 0);
      const exit = timedOut ? 'timeout' : signal ?? code;
      if (exit !== 0 || !count('tests') || !count('pass') || count('fail') || count('cancelled') || count('todo') || (tier && count('skipped'))) {
        bad++;
        if (tier === 'package') process.stderr.write(text);
      }
      const row = [relative(repo, file), count('tests'), count('pass'), count('fail') + count('cancelled'), count('skipped'),
        ((performance.now() - t) / 1000).toFixed(1), exit].join('\t');
      console.log(row);
      if (flags.out) appendFileSync(flags.out, row + '\n');
      if (flags.logs) writeFileSync(join(flags.logs, encodeURIComponent(relative(repo, file)) + '.log'), text);
      done();
    });
  });
}
await Promise.all(Array.from({length: Math.min(jobs, files.length)}, async () => { while (at < files.length) await run(files[at++]); }));
console.log(`${files.length} files, ${bad} not green, ${((performance.now() - started) / 1000).toFixed(0)} s on ${jobs} at once`);
process.exitCode = bad ? 1 : 0;
