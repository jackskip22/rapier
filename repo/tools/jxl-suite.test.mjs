import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const suite = resolve(process.env.JXL_SUITE_RUNNER ?? fileURLToPath(new URL('./jxl-suite.mjs', import.meta.url)));
const temporary = mkdtempSync(join(tmpdir(), 'jxl-suite-admission-'));
const marker = join(temporary, 'ran'), poison = join(temporary, 'poison.test.mjs');
const passing = join(temporary, 'passing.test.mjs'), empty = join(temporary, 'empty');
const mark = `import {writeFileSync} from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\n`;
writeFileSync(poison, mark + "throw new Error('The requested poison test ran.');\n");
writeFileSync(passing, mark + "import test from 'node:test';\ntest('requested test', () => {});\n");
mkdirSync(empty);
after(() => rmSync(temporary, {recursive: true, force: true}));

function run(flags, file = poison, context, runner = suite, tools = {}) {
  rmSync(marker, {force: true});
  const env = {...process.env, ...tools, NODE_OPTIONS: '--max-old-space-size=512'};
  delete env.JXL_PACKAGE; delete env.JXL_STAGED; delete env.NODE_TEST_CONTEXT;
  if (context) env.NODE_TEST_CONTEXT = context;
  const result = spawnSync(process.execPath, ['--max-old-space-size=512', runner,
    ...(!flags.some(f => f === '--jobs' || f.startsWith('--jobs=')) ? ['--jobs=1'] : []),
    ...(!flags.some(f => f === '--timeout' || f.startsWith('--timeout=')) ? ['--timeout=30'] : []),
    ...flags, ...[file].flat()],
    {cwd: resolve(dirname(runner), '../..'), encoding: 'utf8', timeout: 40000, env});
  assert.ifError(result.error);
  assert.equal(result.signal, null, result.stderr);
  return {...result, ran: existsSync(marker)};
}

for (const flag of ['--jobs=1=0', '--timeout=5=0', '--jobs=0', '--jobs=NaN', '--jobs=0.5', '--jobs=-1', '--jobs=Infinity', '--jobs=9007199254740992', '--jobs',
  '--timeout=0', '--timeout=NaN', '--timeout=-1', '--timeout=Infinity', '--timeout=2147483.648', '--timeout']) {
  test(`${flag} refuses before executing a test`, () => {
    const result = run([flag]);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.ran, false);
  });
}

for (const flag of ['--jobs=1', '--jobs=2', '--jobs=9007199254740991', '--timeout=2147483.647']) {
  test(`${flag} executes and reports the requested failing test`, () => {
    const result = run([flag]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.ran, true);
    assert.match(result.stdout, /1 files, 1 not green/);
  });
}

test('an empty selected directory cannot report green', () => {
  const result = run([], empty);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(result.ran, false);
});

for (const context of [undefined, 'child-v8']) test(`a passing test is counted with ${context ?? 'ordinary'} runner context`, () => {
  const result = run([], passing, context);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, true);
  assert.match(result.stdout, /\t1\t1\t0\t0\t/);
  assert.match(result.stdout, /1 files, 0 not green/);
});

const miniTools = join(temporary, 'quick/repo/tools'), miniTests = join(temporary, 'quick/repo/images/jxl/public/test');
mkdirSync(miniTools, {recursive: true}); mkdirSync(miniTests, {recursive: true});
const miniSuite = join(miniTools, 'jxl-suite.mjs'), excluded = join(miniTests, 'native-atlas.test.mjs');
const surviving = join(miniTests, 'remaining.test.mjs');
copyFileSync(suite, miniSuite); copyFileSync(join(dirname(suite), 'jxl-suite-full-only.txt'), join(miniTools, 'jxl-suite-full-only.txt'));
copyFileSync(poison, excluded); copyFileSync(passing, surviving);
const toolNames = ['JXL_DJXL', 'JXL_CJXL', 'JXL_SSIMULACRA2', 'JXL_OXIDE', 'ESBUILD', 'TERSER', 'JXL_TSC'];
const fixtureTools = Object.fromEntries(toolNames.map(name => [name, 'unused-fixture-tool']));
const quick = (files, flags = []) => run(['--tier=quick', ...flags], files, undefined, miniSuite, fixtureTools);

test('quick filtering cannot turn an explicitly selected excluded test green', () => {
  const result = quick(excluded);
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.equal(result.ran, false);
  assert.match(result.stderr, /No test files selected/);
});

test('quick filtering runs a surviving test beside an excluded poison test', () => {
  const result = quick([excluded, surviving]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, true);
  assert.match(result.stdout, /\t1\t1\t0\t0\t/);
  assert.match(result.stdout, /1 files, 0 not green/);
});

test('listing a filtered-empty quick selection succeeds without a run summary', () => {
  const result = quick(excluded, ['--list']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, false); assert.equal(result.stdout.trim(), '');
});

test('listing an empty directory succeeds without a run summary', () => {
  const result = run(['--list'], empty);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, false); assert.equal(result.stdout.trim(), '');
});

for (const kind of ['skipped', 'todo']) {
  const path = join(temporary, kind + '.test.mjs');
  writeFileSync(path, "import test from 'node:test';\ntest('" + kind + "', {" + (kind === 'skipped' ? 'skip' : 'todo') + ": true}, () => {});\n");
  test('an all-' + kind + ' child cannot report green', () => {
    const result = run([], path);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.ran, false);
    assert.match(result.stdout, /1 files, 1 not green/);
  });
}

for (const flag of ['--tier', '--tier=', '--tier=invalid']) {
  test(`${flag} cannot bypass tier admission`, () => {
    const result = run([flag], passing);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.ran, false);
  });
}

for (const flag of ['--tir=quick', '--job=1']) {
  test(`${flag} rejects an unknown suite option before starting`, () => {
    const result = run([flag], passing);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.ran, false);
  });
}

test('a passing child with a todo sibling cannot report green', () => {
  const path = join(temporary, 'mixed-todo.test.mjs');
  writeFileSync(path, "import test from 'node:test';\ntest('pass', () => {});\ntest('unrun', {todo: true}, () => {});\n");
  const result = run([], path);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /1 files, 1 not green/);
});


for (const flag of ['--out', '--out=', '--logs', '--logs=', '--list=1', '--list=']) {
  test(`${flag} rejects an absent path or unexpected list value before running`, () => {
    const result = run([flag], passing);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.ran, false);
  });
}

test('a nonempty --out path writes a test row', () => {
  const output = join(temporary, 'valid-rows.tsv');
  const result = run([`--out=${output}`], passing);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, true);
  assert.match(readFileSync(output, 'utf8'), /\t1\t1\t0\t0\t/);
});

test('a nonempty --logs path writes the child TAP log', () => {
  const logs = join(temporary, 'valid-logs');
  const result = run([`--logs=${logs}`], passing);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.ran, true);
  assert.equal(readdirSync(logs).length, 1);
});

for (const flags of [
  ['--'], ['--=ignored'],
  [`--out=${join(temporary, 'first.tsv')}`, `--out=${join(temporary, 'second.tsv')}`],
  [`--logs=${join(temporary, 'first-logs')}`, `--logs=${join(temporary, 'second-logs')}`],
]) {
  test(`malformed or repeated suite options ${flags.join(' ')} refuse before a child runs`, () => {
    const result = run(flags, passing);
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(result.ran, false);
  });
}
test('log filenames do not collide with nested test paths', () => {
  const nested = join(miniTests, 'log-collision');
  mkdirSync(nested, {recursive: true});
  const flat = join(miniTests, 'log-collision__one.test.mjs');
  const deep = join(nested, 'one.test.mjs');
  writeFileSync(flat, "import test from 'node:test';\ntest('flat receipt', () => {});\n");
  writeFileSync(deep, "import test from 'node:test';\ntest('nested receipt', () => {});\n");
  const logs = join(temporary, 'collision-logs');
  const result = run([`--logs=${logs}`], [flat, deep], undefined, miniSuite);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const entries = readdirSync(logs);
  assert.equal(entries.length, 2, 'a receipt was overwritten by another path');
  const bodies = entries.map(name => readFileSync(join(logs, name), 'utf8')).join('\n');
  assert.match(bodies, /flat receipt/);
  assert.match(bodies, /nested receipt/);
});
