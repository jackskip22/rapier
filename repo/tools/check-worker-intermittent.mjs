// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {scheduledRuntime} from './witnesses/_worker-fuzz.mjs';
import {call, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';
import {runWorkerFaults} from './vectors/worker-fuzz.mjs';
import {recordKeys} from '../mcp/worker.mjs';

async function syncFixture(clock, schedule = []) {
  const runtime = scheduledRuntime();
  const opened = await call(runtime.env, 'rapier.open', {text: '# Title\n\nHello world.\n', filename: 'notes.md'}, 'boot-A1-sync-41233');
  const editorKey = await editorKeyFromPage(runtime.env);
  const target = [...runtime.documents.values()][0].ctx.storage;
  const head = target.kv.get('head');
  const human = JSON.parse(recordKeys(head, 'human:').map(key => target.kv.get(key)).join(''));
  for (const key of recordKeys(head, 'human:')) target.kv.delete(key);
  delete head.contextIds;
  human.clock = clock;
  const humanText = JSON.stringify(human);
  const parts = Math.ceil(humanText.length / 32768);
  for (let i = 0; i < parts; i++) target.kv.put('human:' + i, humanText.slice(i * 32768, (i + 1) * 32768));
  for (let i = parts; i < head.contextParts; i++) target.kv.delete('human:' + i);
  head.contextParts = parts;
  head.contextBytes = Buffer.byteLength(humanText);
  head.nextExpiryAt = 1;
  target.kv.put('head', head);
  runtime.restart();
  target.arm(schedule);
  return {target, invoke: () => call(runtime.env, 'document.sync', {document: opened.document, editorKey}, 'A1-sync-41233')};
}

export async function checkWorkerIntermittent({repeat = 0} = {}) {
  assert(Number.isSafeInteger(repeat) && repeat >= 0 && repeat <= 1000, 'repeat must be an integer from 0 to 1000');
  const schedule = [{method: 'put', phase: 'before', hit: 2}];
  const cases = [];
  for (const [name, clock, plan] of [
    ['clock-advances', 0, []],
    ['clock-unchanged', Number.MAX_SAFE_INTEGER, []],
    ['second-write-fault-reached', 0, schedule],
    ['second-write-fault-unreachable', Number.MAX_SAFE_INTEGER, schedule],
  ]) {
    const ws = await syncFixture(clock, plan);
    const before = JSON.stringify(ws.target.dump().values);
    const result = await ws.invoke();
    const inspection = ws.target.inspect();
    cases.push({name, outcome: result.outcome, code: result.code,
      writes: inspection.trace.filter(row => row.method === 'put' && row.phase === 'before').map(({key, hit}) => ({key, hit})),
      remaining: inspection.remaining, fired: inspection.fired,
      unchangedOnFault: before === JSON.stringify(ws.target.dump().values)});
  }
  assert.deepEqual(cases[0].writes, [{key: 'human', hit: 1}, {key: 'head', hit: 2}]);
  assert.deepEqual(cases[1].writes, [{key: 'head', hit: 1}]);
  assert.equal(cases[2].code, 'WORKSPACE_UNAVAILABLE');
  assert.equal(cases[2].remaining.length, 0);
  assert.equal(cases[2].unchangedOnFault, true);
  assert.equal(cases[3].outcome, 'current');
  assert.equal(cases[3].code, undefined);
  assert.deepEqual(cases[3].remaining, schedule);
  const report = {node: process.version, scope: 'Real worker and local scheduled storage; diagnostic, not a release gate',
    finding: 'A separately sampled baseline may contain a second put that the fault fixture does not execute when its retained clock is unchanged.', cases};
  if (repeat) {
    const runs = {seed: 41233, operations: 'unchanged 16-operation corpus order', count: repeat, pass: 0, fail: 0, failures: []};
    for (let i = 0; i < repeat; i++) {
      try { await runWorkerFaults({seeds: [41233]}); runs.pass++; }
      catch (error) { runs.fail++; runs.failures.push({run: i + 1, law: error.law, message: error.message}); }
    }
    report.repeatedCorpus = runs;
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert(args.length <= 1 && (!args.length || /^--repeat=\d+$/.test(args[0])), 'usage: node tools/check-worker-intermittent.mjs [--repeat=100]');
  const report = await checkWorkerIntermittent({repeat: args.length ? Number(args[0].slice('--repeat='.length)) : 0});
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.repeatedCorpus?.fail ? 1 : 0;
}
