import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, RapierBudget, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {DOOR_LIMITS} from '../mcp/limits.mjs';
import {stubRuntime, createStorage, call, rpc, editorKeyFromPage, doorReceipt} from './witnesses/_hosted-lib.mjs';

function meteredBudgetBinding() {
  const budgets = new Map();
  const stats = {writes: 0, requests: 0, byKey: new Map()};
  const record = (id, field, amount = 1) => {
    if (id === 'door-rows') return;
    stats[field] += amount;
    const entry = stats.byKey.get(id) || {writes: 0, requests: 0};
    entry[field] += amount;
    stats.byKey.set(id, entry);
  };
  return {
    stats,
    budgets,
    idFromName: name => name,
    get(id) {
      if (!budgets.has(id)) {
        const storage = createStorage();
        const kv = storage.kv;
        const put = kv.put.bind(kv);
        const del = kv.delete.bind(kv);
        const setAlarm = storage.setAlarm.bind(storage);
        const deleteAll = storage.deleteAll.bind(storage);
        kv.put = (k, v) => {
          record(id, 'writes', 1);
          return put(k, v);
        };
        kv.delete = k => {
          if (kv.get(k) !== undefined) record(id, 'writes', 1);
          return del(k);
        };
        storage.setAlarm = at => {
          record(id, 'writes', 1);
          return setAlarm(at);
        };
        storage.deleteAll = () => {
          record(id, 'writes', storage.dump().keys.length);
          return deleteAll();
        };
        const instance = new RapierBudget({storage}, {});
        const origFetch = instance.fetch.bind(instance);
        const origAlarm = instance.alarm.bind(instance);
        instance.fetch = req => {
          record(id, 'requests', 1);
          return origFetch(req);
        };
        instance.alarm = () => {
          record(id, 'requests', 1);
          return origAlarm();
        };
        budgets.set(id, instance);
      }
      return budgets.get(id);
    },
  };
}

let rpcSeq = 0;
function makeToolRequest(name, args, ip = '198.51.100.10') {
  return new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'ib-' + (++rpcSeq),
      method: 'tools/call',
      params: {name, arguments: args},
    }),
  });
}

test('an ordinary tool call writes nothing to a budget object on its request path', async () => {
  const BUDGET = meteredBudgetBinding();
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', ALLOW_UNMETERED_CREATE: 'false', BUDGET});
  const created = await call(env, 'open', {text: '# Isolate Budget\n\nSteady words.\n', filename: 'budget.md'});
  assert.equal(created.outcome, 'created');

  const beforeSingleCaller = BUDGET.stats.writes;
  const beforeRequests = BUDGET.stats.requests;
  for (let i = 0; i < 100; i++) {
    const res = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'read-1c-' + i}, '198.51.100.10'), env);
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.result?.isError, undefined);
  }
  assert.equal(BUDGET.stats.writes - beforeSingleCaller, 0);
  assert.equal(BUDGET.stats.requests - beforeRequests, 0);

  const pending = [];
  const ctx = {waitUntil(promise) { pending.push(promise); }};
  const beforeWithCtx = BUDGET.stats.writes;
  const singleRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'read-ctx-0'}, '198.51.100.99'), env, ctx);
  await singleRes.json();
  assert.equal(singleRes.status, 200);
  assert.equal(BUDGET.stats.writes - beforeWithCtx, 0);
  await Promise.all(pending);

  const BUDGET_100 = meteredBudgetBinding();
  const env100 = stubRuntime({FIXTURE_KIND: 'anonymous', ALLOW_UNMETERED_CREATE: 'false', BUDGET: BUDGET_100});
  for (let i = 0; i < 100; i++) {
    const res = await handleMcp(makeToolRequest('read', {guide: 'start'}, '203.0.113.' + ((i % 250) + 1)), env100);
    assert.equal(res.status, 200);
    await res.json();
  }
  assert.equal(BUDGET_100.stats.writes, 0);
  assert.equal(BUDGET_100.stats.requests, 0);
});

test('calls are counted in the isolate and written to the budget object in the background at most once a minute per caller', async () => {
  const realNow = Date.now;
  let now = Date.UTC(2026, 11, 17, 6, 0, 0);
  Date.now = () => now;
  try {
    const BUDGET = meteredBudgetBinding();
    const env = stubRuntime({FIXTURE_KIND: 'anonymous', ALLOW_UNMETERED_CREATE: 'false', BUDGET});
    const openReply = await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Background Flush\n\nBody.\n', filename: 'bg.md'}}, {'CF-Connecting-IP': '203.0.113.10'});
    const created = doorReceipt(openReply.result);
    assert.equal(created.outcome, 'created');

    const background = [];
    const ctx = {waitUntil(promise) { background.push(promise); }};

    const firstRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'bg-a-0'}, '203.0.113.10'), env, ctx);
    await firstRes.json();
    assert.equal(firstRes.status, 200);
    const toolWritesOnPath = [...BUDGET.stats.byKey.entries()]
      .filter(([k]) => k.startsWith('tool-'))
      .reduce((sum, [, v]) => sum + v.writes, 0);
    assert.equal(toolWritesOnPath, 0);
    assert.ok(background.length >= 1, 'expected ctx.waitUntil to be called for background budget write');

    for (let i = 1; i < 100; i++) {
      now += 100;
      const res = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'bg-a-' + i}, '203.0.113.10'), env, ctx);
      assert.equal(res.status, 200);
      await res.json();
    }
    await Promise.all(background.splice(0));

    const callerEntriesMinute1 = [...BUDGET.stats.byKey.entries()].filter(([k]) => k.startsWith('tool-model:'));
    assert.equal(callerEntriesMinute1.length, 1);
    const [callerAKey, callerAStats1] = callerEntriesMinute1[0];
    assert.equal(callerAStats1.writes, 1);
    assert.equal(callerAStats1.requests, 1);

    for (let i = 0; i < 35; i++) {
      now += 50;
      const res = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'bg-b-' + i}, '203.0.113.11'), env, ctx);
      assert.equal(res.status, 200);
      await res.json();
    }
    await Promise.all(background.splice(0));

    const callerEntriesAfterB = [...BUDGET.stats.byKey.entries()].filter(([k]) => k.startsWith('tool-model:'));
    assert.equal(callerEntriesAfterB.length, 2);
    assert.equal(BUDGET.stats.byKey.get(callerAKey).writes, 1);
    const [, callerBStats] = callerEntriesAfterB.find(([k]) => k !== callerAKey);
    assert.equal(callerBStats.writes, 1);

    now = Date.UTC(2026, 11, 17, 6, 0, 0) + DOOR_LIMITS.minuteMs + 10;
    const secondMinuteRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'bg-a-next'}, '203.0.113.10'), env, ctx);
    await secondMinuteRes.json();
    assert.equal(secondMinuteRes.status, 200);
    assert.equal(BUDGET.stats.byKey.get(callerAKey).writes, 1);
    await Promise.all(background.splice(0));

    assert.equal(BUDGET.stats.byKey.get(callerAKey).writes, 2);
    const storedCalls = BUDGET.budgets.get(callerAKey).ctx.storage.kv.get('calls');
    assert.equal(storedCalls?.count, 102);
  } finally {
    Date.now = realNow;
  }
});

test('one caller over the per-minute ceiling in limits.mjs gets the existing limit answer and a caller under it never does', async () => {
  assert.equal(DOOR_LIMITS.toolCallsPerMinute, 600);
  const realNow = Date.now;
  const start = Date.UTC(2026, 11, 17, 7, 0, 0);
  let now = start;
  Date.now = () => now;
  try {
    const BUDGET = meteredBudgetBinding();
    const env = stubRuntime({FIXTURE_KIND: 'anonymous', ALLOW_UNMETERED_CREATE: 'false', BUDGET});
    const created = await call(env, 'open', {text: '# Ceiling\n\nProtected words.\n', filename: 'ceiling.md'});
    assert.equal(created.outcome, 'created');
    const editorKey = await editorKeyFromPage(env, created.document);

    now = start + DOOR_LIMITS.minuteMs;
    const windowStart = now;
    for (let i = 0; i < DOOR_LIMITS.toolCallsPerMinute; i++) {
      const res = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'ceil-' + i}, '192.0.2.50'), env);
      assert.equal(res.status, 200, 'caller under ceiling was refused at call ' + i);
      await res.json();
    }

    now = windowStart + 30_000;
    const overRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'ceil-over'}, '192.0.2.50'), env);
    const overBody = await overRes.json();
    assert.equal(overRes.status, 429);
    assert.equal(overRes.headers.get('Retry-After'), '30');
    assert.deepEqual(overBody, {
      error: {
        code: 'TOOL_BUDGET_EXCEEDED',
        message: 'This caller has reached its tool invocation limit. Retry after the current minute window resets.',
        retryAfter: 30,
      },
    });

    const otherCallerRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'ceil-other'}, '192.0.2.51'), env);
    assert.equal(otherCallerRes.status, 200);
    await otherCallerRes.json();

    const editorSync = await call(env, 'document.sync', {document: created.document, editorKey});
    assert.equal(editorSync.outcome, 'current');

    now = windowStart + DOOR_LIMITS.minuteMs;
    const resetRes = await handleMcp(makeToolRequest('read', {document: created.document, operation_id: 'ceil-reset'}, '192.0.2.50'), env);
    assert.equal(resetRes.status, 200);
    await resetRes.json();
  } finally {
    Date.now = realNow;
  }
});

test('a document create keeps its existing allowance', async () => {
  const BUDGET = meteredBudgetBinding();
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', ALLOW_UNMETERED_CREATE: 'false', BUDGET});
  const created = await call(env, 'open', {text: '# Create Allowance\n\nKept.\n', filename: 'create.md'});
  assert.equal(created.outcome, 'created');
  assert.equal(BUDGET.budgets.has('create-anonymous-hour'), true);
  assert.equal([...BUDGET.budgets.keys()].some(k => k.startsWith('tool-')), false);

  const createBudget = BUDGET.budgets.get('create-anonymous-hour');
  createBudget.window.count = DOOR_LIMITS.anonymousCreatesPerHour;

  const refusedCreate = await call(env, 'open', {text: '# Over\n', filename: 'over.md'});
  assert.equal(refusedCreate.code, 'CREATE_BUDGET_EXCEEDED');

  const reopened = await call(env, 'open', {document: created.document});
  assert.equal(reopened.outcome, 'resumed');
  const readBack = await call(env, 'read', {document: created.document});
  assert.equal(readBack.outcome, 'ok');
});
