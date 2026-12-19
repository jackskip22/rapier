// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {
  LISTING_RPC_METHODS,
  USAGE_DAILY_SCHEMA,
  countDoorRequest,
  createUsageCounter,
  detailRows,
  isListingSuccess,
  usageCounterFor,
} from '../mcp/usage-counter.mjs';
import {createDoorIngress} from '../mcp/door-ingress.mjs';
import {handleMcp, PROTOCOL_VERSION, PROTOCOL_VERSIONS} from '../mcp/worker.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://mcp.rapier.website';
const MODERN_VERSION = PROTOCOL_VERSIONS[0];

function createSqliteUsageDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(USAGE_DAILY_SCHEMA);
  let dailyWrites = 0;
  let detailWrites = 0;
  let batchCalls = 0;

  function runStmt({sql, params}) {
    sqlite.prepare(sql).run(...params);
    if (sql.includes('INSERT INTO usage_daily')) dailyWrites++;
    else if (sql.includes('INSERT INTO usage_detail_daily')) detailWrites++;
    else throw new Error('Unexpected SQL: ' + sql);
  }

  return {
    sqlite,
    get rowsWritten() { return dailyWrites + detailWrites; },
    get dailyWrites() { return dailyWrites; },
    get detailWrites() { return detailWrites; },
    get batchCalls() { return batchCalls; },
    dailyRows() {
      return sqlite.prepare('SELECT * FROM usage_daily ORDER BY day, origin_route, rpc_family, client_family, latency_bucket').all();
    },
    detailRowsAll() {
      return sqlite.prepare('SELECT * FROM usage_detail_daily ORDER BY day, origin_route, rpc_family, tool, kind, value').all();
    },
    prepare(sql) {
      return {
        bind(...params) {
          return {
            sql,
            params,
            async run() {
              batchCalls++;
              runStmt({sql, params});
              return {success: true};
            },
          };
        },
      };
    },
    async batch(statements) {
      batchCalls++;
      sqlite.exec('BEGIN');
      try {
        for (const stmt of statements) runStmt(stmt);
        sqlite.exec('COMMIT');
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
      return statements.map(() => ({success: true}));
    },
  };
}

function makeRpcRequest(method, params = {}, headers = {}, path = '/mcp') {
  const modernOnly = method === 'server/discover';
  const version = modernOnly ? MODERN_VERSION : PROTOCOL_VERSION;
  const fullParams = modernOnly
    ? {
        ...params,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
          'io.modelcontextprotocol/clientCapabilities': {extensions: {'io.modelcontextprotocol/skills': {}}},
          ...(params._meta || {}),
        },
      }
    : params;
  const body = JSON.stringify({jsonrpc: '2.0', id: 1, method, params: fullParams});
  return new Request(ORIGIN + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(body)),
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': version,
      ...(modernOnly ? {'Mcp-Method': method} : {}),
      'User-Agent': 'Claude-User/1.0',
      ...headers,
    },
    body,
  });
}

let cachedRelease = null;
const VALID_SKILLS_ASSETS = {
  fetch: async () => {
    if (!cachedRelease) {
      const h = await (await handleMcp(new Request(ORIGIN + '/health'), {})).json();
      cachedRelease = h.serverInfo.version;
    }
    return new Response(JSON.stringify({release: cachedRelease, cursorKey: '0'.repeat(64), skills: [], contents: {}}));
  },
};

test('detailRows matches 13 Dec policy: routine successes empty, openings keep protocol + agent_kind, tools keep body + prior + mode + convert, failures keep all', () => {
  const baseDetail = {
    method: 'tools/list', rpc_code: 'none', error_code: 'none', protocol: '2025-11-25',
    capabilities: 'none', era: 'legacy', shape: null, prior: 'none', body: 'le256',
    task: 'none', apps: 'unknown', agent_kind: 'other', pictures: 'none',
    picture_format: 'none', unpassed: 'none', quality: 'none', effort: 'none',
    http_method: 'POST', accept: 'json_and_stream',
  };

  assert.equal(isListingSuccess({rpc_family: 'discover', outcome: 'succeeded'}, {...baseDetail, method: 'server/discover'}), true);
  assert.equal(isListingSuccess({rpc_family: 'tools_list', outcome: 'succeeded'}, {...baseDetail, method: 'tools/list'}), true);
  for (const m of ['prompts/list', 'resources/list', 'skills/list', 'resources/templates/list']) {
    assert.equal(isListingSuccess({rpc_family: 'other', outcome: 'succeeded'}, {...baseDetail, method: m}), true, m);
    assert.deepEqual(detailRows({rpc_family: 'other', outcome: 'succeeded'}, {...baseDetail, method: m}), []);
  }
  assert.equal(isListingSuccess({rpc_family: 'other', outcome: 'succeeded'}, {...baseDetail, method: 'ping'}), false);
  assert.equal(isListingSuccess({rpc_family: 'tools_list', outcome: 'protocol_error'}, {...baseDetail, method: 'tools/list'}), false);

  assert.deepEqual(
    detailRows({rpc_family: 'initialize', outcome: 'succeeded'}, {...baseDetail, method: 'initialize'}),
    [['protocol', '2025-11-25'], ['agent_kind', 'other']],
  );

  assert.deepEqual(
    detailRows(
      {rpc_family: 'tool_call', tool: 'read', outcome: 'succeeded'},
      {...baseDetail, method: 'tools/call', body: 'le1k', prior: 'resume_handle', era: 'legacy', apps: 'apps', task: 'sync'},
    ),
    [['body', 'le1k'], ['prior', 'resume_handle'], ['mode', 'legacy:apps:sync']],
  );

  assert.deepEqual(
    detailRows(
      {rpc_family: 'tool_call', tool: 'convert', outcome: 'succeeded'},
      {
        ...baseDetail, method: 'tools/call', body: 'le1k', prior: 'none', era: 'legacy', apps: 'apps', task: 'sync',
        pictures: '1', picture_format: 'png', unpassed: 'all_ids', quality: 'high', effort: '7',
      },
    ),
    [
      ['body', 'le1k'],
      ['mode', 'legacy:apps:sync'],
      ['pictures', '1'],
      ['picture_format', 'png'],
      ['unpassed', 'all_ids'],
      ['quality', 'high'],
      ['effort', '7'],
    ],
  );

  const failedRows = detailRows(
    {rpc_family: 'tool_call', tool: 'open', outcome: 'tool_error'},
    {
      ...baseDetail,
      method: 'tools/call',
      error_code: 'INVALID_ARGUMENTS',
      prior: 'fresh',
      era: 'legacy',
      apps: 'no_apps',
      task: 'sync',
      shape: {count: '1', keys: [['bad', 'string']], missing: ['filename'], extra: 1},
    },
  );
  const failedKinds = new Set(failedRows.map(([k]) => k));
  for (const expected of ['method', 'error_code', 'protocol', 'era', 'mode', 'prior', 'body', 'agent_kind', 'http_method', 'accept', 'arg_count', 'arg_key', 'arg_missing', 'arg_extra']) {
    assert.ok(failedKinds.has(expected), 'failure keeps detail kind ' + expected);
  }
});

test('burst of 1,000 live Door listings across all 6 listing methods writes at most one row per key per minute and preserves exact daily totals', async () => {
  const db = createSqliteUsageDb();
  let clock = Date.parse('2026-12-13T10:00:02.000Z');
  const waitPromises = [];
  const ctx = {waitUntil(p) { waitPromises.push(p); }};
  const env = stubRuntime({
    OAUTH_ORIGIN: ORIGIN,
    ASSETS: VALID_SKILLS_ASSETS,
    USAGE_DB: db,
    USAGE_LOG: '0',
    USAGE_COUNTER_OPTIONS: {
      now: () => clock,
      flushIntervalMs: 60_000,
      batchIdleMs: 25_000,
      scheduleTimer: () => 0,
      clearTimer: () => {},
    },
  });

  const ingress = createDoorIngress({
    origin: ORIGIN,
    currentFetch: (incoming, context, observed) => handleMcp(incoming, env, context, observed),
  });
  const doorFetch = req => countDoorRequest(req, env, ctx, observed => ingress(req, ctx, observed));

  assert.equal(LISTING_RPC_METHODS.length, 6);
  for (let i = 0; i < 1000; i++) {
    const method = LISTING_RPC_METHODS[i % LISTING_RPC_METHODS.length];
    clock = Date.parse('2026-12-13T10:00:02.000Z') + i * 40;
    const res = await doorFetch(makeRpcRequest(method, {}, {}, '/mcp'));
    assert.equal(res.status, 200, method + ' status 200');
  }

  assert.equal(db.rowsWritten, 0, 'zero D1 writes during 1,000-listing burst within the minute');
  const counter = usageCounterFor(db, env.USAGE_COUNTER_OPTIONS);
  const distinctKeys = counter.pendingKeys();
  assert.ok(distinctKeys >= 3 && distinctKeys <= 6, 'distinct usage_daily keys buffered: ' + distinctKeys);

  await counter.flush();
  await Promise.all(waitPromises.splice(0));

  assert.equal(db.dailyWrites, distinctKeys, 'at most one D1 row written per distinct key for the minute');
  assert.equal(db.detailWrites, 0, 'zero detail rows written for routine listing successes');
  assert.equal(db.batchCalls, 1, 'flushed in a single D1 batch');

  const rows = db.dailyRows();
  const totalCount = rows.reduce((sum, r) => sum + Number(r.count), 0);
  assert.equal(totalCount, 1000, 'daily totals equal the 1,000-listing burst exactly');
  const byFamily = new Map();
  for (const r of rows) {
    assert.equal(r.day, '2026-12-13');
    assert.equal(r.client_family, 'claude');
    assert.equal(r.outcome, 'succeeded');
    byFamily.set(r.rpc_family, (byFamily.get(r.rpc_family) || 0) + Number(r.count));
  }
  assert.equal(byFamily.get('discover'), 167, 'server/discover count exact');
  assert.equal(byFamily.get('tools_list'), 167, 'tools/list count exact');
  assert.equal(byFamily.get('other'), 666, 'prompts/list + resources/list + skills/list + resources/templates/list count exact');
});

test('minute rollover across UTC midnight keeps each day exact to the minute while openings, tool calls and failures write immediately', async () => {
  const db = createSqliteUsageDb();
  let clock = Date.parse('2026-12-12T23:59:40.000Z');
  const waitPromises = [];
  const ctx = {waitUntil(p) { waitPromises.push(p); }};
  const env = stubRuntime({
    OAUTH_ORIGIN: ORIGIN,
    ASSETS: VALID_SKILLS_ASSETS,
    USAGE_DB: db,
    USAGE_LOG: '0',
    USAGE_COUNTER_OPTIONS: {
      now: () => clock,
      flushIntervalMs: 60_000,
      batchIdleMs: 25_000,
      scheduleTimer: () => 0,
      clearTimer: () => {},
    },
  });

  const ingress = createDoorIngress({
    origin: ORIGIN,
    currentFetch: (incoming, context, observed) => handleMcp(incoming, env, context, observed),
  });
  const doorFetch = req => countDoorRequest(req, env, ctx, observed => ingress(req, ctx, observed));

  for (let i = 0; i < 3; i++) {
    const res = await doorFetch(makeRpcRequest('tools/list', {}, {}, '/door/mcp'));
    assert.equal(res.status, 200);
  }
  assert.equal(db.rowsWritten, 0, '23:59 listings stay buffered in isolate');

  const settleImmediate = () => new Promise(r => setImmediate(r));
  clock = Date.parse('2026-12-13T00:00:05.000Z');
  for (let i = 0; i < 2; i++) {
    const res = await doorFetch(makeRpcRequest('tools/list', {}, {}, '/door/mcp'));
    assert.equal(res.status, 200);
  }
  await settleImmediate();
  assert.equal(db.dailyWrites, 1, 'completed 23:59 minute flushed as 1 row on rollover');
  const dec12Row = db.dailyRows().find(r => r.day === '2026-12-12' && r.origin_route === 'door_mcp' && r.rpc_family === 'tools_list');
  assert.equal(Number(dec12Row?.count), 3, 'Dec 12 total exact to the minute');

  const beforeInit = db.rowsWritten;
  const initRes = await doorFetch(
    makeRpcRequest('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: {name: 'claude-ai', version: '1.0'},
    }),
  );
  assert.equal(initRes.status, 200);
  await settleImmediate();
  assert.equal(db.rowsWritten - beforeInit, 3, 'initialize writes main + protocol + agent_kind immediately');

  const beforeOpen = db.rowsWritten;
  const openRes = await doorFetch(
    makeRpcRequest('tools/call', {name: 'open', arguments: {text: '# Hi\n', filename: 'a.md'}}, {}, '/door/mcp'),
  );
  assert.equal(openRes.status, 200);
  await openRes.text();
  await settleImmediate();
  assert.equal(db.rowsWritten - beforeOpen, 4, 'successful open writes main + body + prior + mode immediately');

  const beforeFail = db.rowsWritten;
  const failRes = await doorFetch(
    makeRpcRequest('tools/list', {}, {'MCP-Protocol-Version': '1999-01-01'}),
  );
  assert.equal(failRes.status, 400);
  await settleImmediate();
  assert.ok(db.rowsWritten - beforeFail >= 5, 'failed listing writes main + failure detail rows immediately');

  await usageCounterFor(db, env.USAGE_COUNTER_OPTIONS).flush();
  await Promise.all(waitPromises.splice(0));
  const dec13ListRow = db.dailyRows().find(r => r.day === '2026-12-13' && r.origin_route === 'door_mcp' && r.rpc_family === 'tools_list' && r.outcome === 'succeeded');
  assert.equal(Number(dec13ListRow?.count), 2, 'Dec 13 buffered listings flushed accurately');
});
