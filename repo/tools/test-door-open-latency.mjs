// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierDocument} from '../mcp/worker.mjs';

function gatedBudget(seen) {
  let open; const gate = new Promise(resolve => { open = resolve; });
  const budget = {idFromName: name => name, get: name => ({fetch: async request => {
    const body = await request.json();
    seen.push({name, body});
    await gate;
    return new Response(JSON.stringify(name === 'door-rows' ? {day: body.day, rows: body.rows} : {ok: true}), {headers: {'Content-Type': 'application/json'}});
  }})};
  return {budget, open};
}
function object() {
  const seen = [], waited = [], {budget, open} = gatedBudget(seen);
  const storage = {kv: {get: () => undefined, put() {}, delete() {}, list: () => []}, sql: {exec: () => ({toArray: () => [], one: () => null, [Symbol.iterator]: function* () {}})},
    transactionSync: fn => fn(), getAlarm: async () => null, setAlarm: async () => {}, sync: async () => {}};
  const doc = new RapierDocument({storage, waitUntil: promise => waited.push(promise)}, {BUDGET: budget});
  return {doc, seen, waited, open};
}

test('the row report and the document list return while their round trips are still out, and finish after', async () => {
  const {doc, seen, waited, open} = object();
  await doc.reportRows('2026-12-16', 150);
  await doc.recordOwnerDocument('put', {ownerKey: 'a'.repeat(64), prefix: 'rpr_' + 'b'.repeat(22), filename: 'plan.md', expiresAt: Date.now() + 1000});
  assert.equal(waited.length, 2, 'both were handed to waitUntil, and both calls returned with their requests held');
  let settled = false;
  void Promise.all(waited).then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'neither has finished while the gate is shut');
  open();
  await Promise.all(waited);
  assert.deepEqual(seen.map(row => row.name).sort(), ['door-rows', 'owner-documents:' + 'a'.repeat(64)].sort());
  assert.deepEqual(doc.accountRows, {day: '2026-12-16', rows: 150});
});

test('rows written while a report is out are kept for the next one, and one report runs at a time', async () => {
  const {doc, seen, waited, open} = object();
  await doc.reportRows('2026-12-16', 150);
  await doc.reportRows('2026-12-16', 30);
  await doc.reportRows('2026-12-16', 200);
  assert.equal(waited.length, 1, 'no second report while one is out');
  open();
  await Promise.all(waited);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].body.rows, 150, 'the report sent what it held when it started');
  assert.equal(doc.unreportedRows.rows, 230, 'the rows written meanwhile wait for the next report');
  assert.equal(doc.rowsSending, null, 'the next report may start');
  await doc.reportRows('2026-12-16', 0);
  assert.equal(waited.length, 1, 'zero rows send nothing');
  await doc.reportRows('2026-12-16', 1);
  assert.equal(waited.length, 2, 'the next write sends the kept rows');
  await Promise.all(waited);
  assert.equal(seen[1].body.rows, 231);
});
