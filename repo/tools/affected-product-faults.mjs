// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const cases = [
  {id: 'editor-line-offset', owner: 'editor', file: 'editor/source-facts.mjs', row: 'source-facts-exact',
    before: 'const offsets = [0];', after: 'const offsets = [1];',
    fault: 'Shift the first authored line offset by one source unit.'},
  {id: 'editor-heading-identity', owner: 'editor', file: 'editor/source-facts.mjs', row: 'source-facts-exact',
    before: 'function _rapierHeadingSlugBase(text) {', after: 'function _rapierHeadingSlugBase(text) { return "lost-heading";',
    fault: 'Give every heading the same base identity.'},
  {id: 'kernel-source-diff', owner: 'kernel', file: 'kernel/live-merge.mjs', row: 'live-merge',
    before: 'export function sourceSplices(before, after) {', after: 'export function sourceSplices(before, after) { return [];',
    fault: 'Lose every authored source difference before concurrent merge.'},
  {id: 'kernel-splice-insert', owner: 'kernel', file: 'kernel/live-merge.mjs', row: 'live-merge',
    before: 'text = text.slice(0, s.at) + s.insert + text.slice(s.at + s.remove);',
    after: 'text = text.slice(0, s.at) + text.slice(s.at + s.remove);',
    fault: 'Apply a deletion but discard the inserted words of each edit.'},
  {id: 'door-invocation-identity', owner: 'door', file: 'agent/door-identity.mjs', row: 'act-lapsed-authority',
    before: 'export function deriveInvocationKey({ requestId, principal, session } = {}) {',
    after: 'export function deriveInvocationKey({ requestId, principal, session } = {}) { return "key_collided";',
    fault: 'Collapse independent admitted operations onto one invocation identity.'},
  {id: 'draw-valid-recipe', owner: 'Draw', file: 'draw/core.mjs', row: 'draw-turned-route-values',
    before: 'function _rapierDrawAdmitRecipe(input, keepRasters = false) {',
    after: 'function _rapierDrawAdmitRecipe(input, keepRasters = false) { return null;',
    fault: 'Refuse an otherwise valid authored drawing recipe.'},
  {id: 'draw-background-colour', owner: 'Draw', file: 'draw/backgrounds.mjs', row: 'draw-backgrounds',
    before: "if (input.kind === 'solid') { const color = hex(input.color);", after: "if (input.kind === 'solid') { const color = '#000000';",
    fault: 'Admit an invalid background colour and replace it with black.'},
  {id: 'notes-filename-marks', owner: 'Notes', file: 'notes/model.mjs', row: 'notes-import-keeps-characters',
    before: 'let base = noteWords(text).replace(/[^\\p{L}\\p{M}\\p{N} _-]+/gu, \'\');',
    after: 'let base = noteWords(text).replace(/[^\\p{L}\\p{N} _-]+/gu, \'\');',
    fault: 'Discard combining marks from preserved imported note names.'},
  {id: 'notes-archive-depth', owner: 'Notes', file: 'notes/zip-walk.mjs', row: 'notes-zip-depth',
    before: 'export const ZIP_NESTING_LIMIT = 2;', after: 'export const ZIP_NESTING_LIMIT = 1;',
    fault: 'Reject the second supported archive edge, losing its imported note.'},
  {id: 'exports-source-carrier', owner: 'exports', file: 'skills/rapier-html/wrap.mjs', row: 'ink-marks',
    before: 'text = decodeCarried(pageHtml.slice(open + 1, b));', after: 'text = decodeCarried(pageHtml.slice(open + 1, b)).slice(1);',
    fault: 'Drop the first source unit when reopening an exported HTML document.'},
];

export async function proveProductFaults({sourceRoot = resolve(HERE, '..'), artifactsRoot = null, output, resumeSnapshot = null, selectorHeapMiB = '1024'} = {}) {
  assert(output, 'An evidence directory is required');
  const out = resolve(output), source = resolve(sourceRoot), worktree = execFileSync('git', ['-C', source, 'rev-parse', '--show-toplevel'], {encoding: 'utf8'}).trim();
  const sourceRevision = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim();
  assert(/^[1-9][0-9]*$/.test(String(selectorHeapMiB)), 'The selector heap limit must be a positive MiB count');
  const temporary = resumeSnapshot ? resolve(resumeSnapshot) : mkdtempSync(join(tmpdir(), 'rapier-product-faults-'));
  assert.equal(dirname(temporary), resolve(tmpdir()), 'Fault snapshots must live directly in the system temporary directory');
  assert(basename(temporary).startsWith('rapier-product-faults-'), 'Only an isolated fault snapshot may be resumed');
  const root = join(temporary, 'repo');
  mkdirSync(out, {recursive: true});
  const git = (...args) => execFileSync('git', ['-C', temporary, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
  const write = (name, value) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + '\n');
  const notice = (stage, value = {}) => console.log(JSON.stringify({stage, ...value}));
  const certificate = resumeSnapshot ? JSON.parse(readFileSync(join(out, 'product-faults.json'), 'utf8')) : {schema: 'rapier-product-fault-proof/1', complete: false, sourceRevision,
    node: process.version, nodeSha256: digest(readFileSync(process.execPath)),
    selectorSha256: digest(readFileSync(join(HERE, 'affected-rows.mjs'))),
    driverSha256: digest(readFileSync(fileURLToPath(import.meta.url))),
    scope: 'Ten real product faults; unchanged retained rows run at the passing baseline and at each fault. This is targeted fault execution, not a second full-registry backtest.',
    baseline: [], cells: []};
  assert.equal(certificate.schema, 'rapier-product-fault-proof/1');
  if (resumeSnapshot) {
    const pinnedTree = execFileSync('git', ['-C', source, 'rev-parse', certificate.sourceRevision + ':repo'], {encoding: 'utf8'}).trim();
    assert.equal(git('rev-parse', certificate.baseSnapshot + ':repo'), pinnedTree, 'A resumed proof must retain the exact archived source tree');
  }
  assert.equal(certificate.nodeSha256, digest(readFileSync(process.execPath)), 'A resumed proof must retain the exact Node executable');
  assert.equal(certificate.complete, false, 'Only an incomplete proof may be resumed');
  for (const cell of certificate.cells) {
    cell.selectorSha256 ||= certificate.selectorSha256;
    cell.executionDriverSha256 ||= certificate.driverSha256;
  }
  certificate.driverHistory = [...new Set([...(certificate.driverHistory || []), certificate.driverSha256])];
  certificate.selectorHistory = [...new Set([...(certificate.selectorHistory || []), certificate.selectorSha256])];
  certificate.driverSha256 = digest(readFileSync(fileURLToPath(import.meta.url)));
  certificate.selectorSha256 = digest(readFileSync(join(HERE, 'affected-rows.mjs')));
  certificate.selectorWorkerSha256 = digest(readFileSync(join(HERE, 'affected-rows-worker.mjs')));
  certificate.selectorHeapMiB = Number(selectorHeapMiB);
  try {
    if (!resumeSnapshot) {
      const tar = join(temporary, 'source.tar');
      execFileSync('git', ['-C', worktree, 'archive', '--format=tar', '--prefix=repo/', '--output=' + tar, sourceRevision + ':repo']);
      execFileSync('tar', ['-xf', tar, '-C', temporary]); rmSync(tar);
      git('init', '-q');
      writeFileSync(join(temporary, '.git/info/exclude'), '**/node_modules/\nrepo/dist/\n');
      git('add', 'repo');
      git('-c', 'user.name=Verification', '-c', 'user.email=verification@localhost', 'commit', '-qm', 'Exact lead product source for fault proof');
      const base = git('rev-parse', 'HEAD'); certificate.baseSnapshot = base;
      for (const path of ['tools/node_modules', 'mcp/node_modules']) if (existsSync(join(source, path))) {
        cpSync(join(source, path), join(root, path), {recursive: true});
      }
      certificate.builtArtifacts = [];
      if (artifactsRoot) for (const path of ['rapier.html', 'rapier-reader.html', 'dist']) {
        const from = join(artifactsRoot, path);
        if (existsSync(from)) {
          cpSync(from, join(root, path), {recursive: true});
          if (path !== 'dist') certificate.builtArtifacts.push({path, sha256: digest(readFileSync(from))});
        }
      }
    }
    assert.equal(git('rev-parse', '--show-toplevel'), temporary, 'Resume requires the isolated snapshot repository');
    const base = certificate.baseSnapshot;
    const files = new Set(cases.map(cell => cell.file));
    const original = new Map([...files].map(path => [path, execFileSync('git', ['-C', temporary, 'show', base + ':repo/' + path], {encoding: 'utf8'})]));
    const rows = [...new Set(cases.map(cell => cell.row))];
    const assertions = Object.fromEntries(rows.map(name => [name, digest(readFileSync(join(root, 'tools/witnesses', name + '.mjs')))]));
    if (resumeSnapshot) assert.deepEqual(assertions, certificate.witnessSha256, 'Resumed retained assertions must be unchanged');
    else certificate.witnessSha256 = assertions;
    const select = (cell, head) => {
      const request = cell.id + '-selection-request.json', resultPath = join(out, cell.id + '-selection.json');
      write(request, {repoRoot: root, base, head, knownFailures: []});
      const started = performance.now();
      const result = spawnSync(process.execPath, ['--max-old-space-size=' + selectorHeapMiB, join(HERE, 'affected-rows-worker.mjs'), join(out, request), resultPath],
        {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
      writeFileSync(join(out, cell.id + '-selection-worker.log'), (result.stdout || '') + (result.stderr || ''));
      if (result.error) throw result.error;
      assert.equal(result.status, 0, 'The isolated selector failed for ' + cell.id + ': ' + (result.signal || result.stderr));
      const selected = JSON.parse(readFileSync(resultPath, 'utf8'));
      const row = selected.rows.find(row => row.name === cell.row);
      assert(row?.selected, 'Affected selection omitted the actual fault target: ' + cell.id);
      assert(row.dependencies.includes('repo/' + cell.file), 'The real owner must be in its row dependency graph');
      return {selected, row, selectionMs: Math.round(performance.now() - started)};
    };
    const run = (name, label) => {
      const receipt = join(out, label + '.json'), log = join(out, label + '.log');
      const args = [join(root, 'tools/witness-node.mjs'), '--exact', '--jobs', '1', '--receipt', receipt, name];
      const result = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
        env: {...process.env, PATH: dirname(process.execPath) + ':' + process.env.PATH}});
      writeFileSync(log, (result.stdout || '') + (result.stderr || ''));
      if (result.error) throw result.error;
      assert(existsSync(receipt), name + ': runner wrote no receipt');
      const value = JSON.parse(readFileSync(receipt, 'utf8'));
      assert.equal(value.rows.length, 1, 'Exactly one unchanged retained row must execute');
      assert.equal(value.rows[0].name, name);
      return {...value.rows[0], exitCode: result.status, receipt: label + '.json', log: label + '.log'};
    };
    for (const name of rows) {
      const prior = certificate.baseline.find(row => row.name === name);
      if (prior) { assert.equal(prior.verdict, 'pass', 'A resumed target must have passed its baseline'); continue; }
      notice('baseline-start', {row: name});
      const result = run(name, 'baseline-' + name); certificate.baseline.push(result);
      write('product-faults.json', certificate);
      assert.equal(result.verdict, 'pass', 'A fault target must first pass: ' + name + ': ' + result.detail);
      notice('baseline-pass', {row: name, ms: result.ms});
    }
    for (const cell of cases) {
      const prior = certificate.cells.find(result => result.id === cell.id);
      if (prior) {
        assert.equal(prior.beforeSha256, digest(original.get(cell.file)), 'The resumed fault baseline must match');
        assert.equal(prior.afterSha256, digest(original.get(cell.file).replace(cell.before, cell.after)), 'The resumed fault expression must match');
        if (prior.selectorSha256 !== certificate.selectorSha256) {
          notice('fault-reselect', {id: cell.id, row: cell.row});
          assert.deepEqual(git('diff', '--name-only', base, prior.headSnapshot).split('\n'), ['repo/' + cell.file], 'A resumed fault must change only its product owner');
          const selected = select(cell, prior.headSnapshot);
          prior.selectionHistory = [...new Set([...(prior.selectionHistory || []), prior.selectorSha256])];
          prior.selectorSha256 = certificate.selectorSha256;
          prior.selectedRows = selected.selected.selected.length; prior.totalRows = selected.selected.rows.length;
          prior.selectionReasons = selected.row.reasons; prior.selectionMs = selected.selectionMs;
          write('product-faults.json', certificate);
        }
        continue;
      }
      notice('fault-start', {id: cell.id, row: cell.row});
      for (const [path, bytes] of original) writeFileSync(join(root, path), bytes);
      git('reset', '--mixed', base);
      const before = original.get(cell.file), occurrences = before.split(cell.before).length - 1;
      assert.equal(occurrences, 1, 'Fault must identify exactly one actual product expression: ' + cell.id);
      const after = before.replace(cell.before, cell.after); writeFileSync(join(root, cell.file), after);
      git('add', 'repo/' + cell.file);
      git('-c', 'user.name=Verification', '-c', 'user.email=verification@localhost', 'commit', '-qm', 'Fault: ' + cell.id);
      const head = git('rev-parse', 'HEAD');
      assert.deepEqual(git('diff', '--name-only', base, head).split('\n'), ['repo/' + cell.file], 'Only the product owner may change');
      const {selected, row, selectionMs} = select(cell, head);
      for (const [name, sha256] of Object.entries(assertions)) assert.equal(digest(readFileSync(join(root, 'tools/witnesses', name + '.mjs'))), sha256, 'Retained assertions changed');
      const result = run(cell.row, cell.id + '-execution');
      assert(['fail', 'error'].includes(result.verdict), 'The real fault did not fail its retained row: ' + cell.id + ': ' + result.verdict);
      assert.equal(result.exitCode, 1, 'An actual fault must make the runner nonzero');
      certificate.cells.push({...cell, headSnapshot: head, beforeSha256: digest(before), afterSha256: digest(after),
        selected: true, selectedRows: selected.selected.length, totalRows: selected.rows.length, selectionReasons: row.reasons,
        selectorSha256: certificate.selectorSha256, executionDriverSha256: certificate.driverSha256, selectionMs, execution: result});
      write('product-faults.json', certificate);
      notice('fault-caught', {id: cell.id, row: cell.row, verdict: result.verdict, ms: result.ms});
    }
    assert.equal(certificate.cells.length, cases.length, 'Every real product fault must be observed');
    assert(certificate.cells.every(cell => cell.selectorSha256 === certificate.selectorSha256), 'Every real fault must be checked with the final selector');
    certificate.complete = true; certificate.faultCases = certificate.cells.length; certificate.missedFailures = 0;
    write('product-faults.json', certificate);
    notice('complete', {faultCases: certificate.faultCases, missedFailures: 0});
    return certificate;
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = {'--source-root': 'sourceRoot', '--artifacts-root': 'artifactsRoot', '--out': 'output', '--resume-snapshot': 'resumeSnapshot', '--selector-heap-mib': 'selectorHeapMiB'}[args[index]];
    if (!key || !args[index + 1]) throw new Error('Usage: node tools/affected-product-faults.mjs --out <directory> [--source-root <repo>] [--artifacts-root <built repo>] [--resume-snapshot <temporary git root>] [--selector-heap-mib <MiB>]');
    options[key] = args[index + 1];
  }
  await proveProductFaults(options);
}
