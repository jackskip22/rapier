// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';
import {mcpDescriptors} from '../agent/catalog.mjs';
import {checkFeedback, storeFeedback, FEEDBACK_REPLY, FEEDBACK_WINDOW_LIMIT, FEEDBACK_WINDOW_MS} from '../mcp/feedback-door.mjs';
import {VERSION} from '../version.mjs';
import {INSTRUCTIONS} from '../agent/guide.mjs';

function localD1() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE feedback (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')), message TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, tool TEXT, host TEXT)");
  return {db, prepare: sql => ({sql, args: [], run: async () => { try { return {success: true, meta: {changes: db.prepare(sql).run().changes}}; } catch (error) { throw new Error('D1_ERROR: ' + error.message); } }, bind: (...args) => ({sql, args, run: async () => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}), first: async () => { const row = db.prepare(sql).get(...args); return row ? {...row} : null; }})}),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map(({sql, args}) => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}));
        db.exec('COMMIT'); return out;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }};
}

test('the listing has feedback with the brief\'s description and annotations on every Door address', () => {
  for (const listing of [mcpDescriptors(), mcpDescriptors({auth: 'oauth'}), mcpDescriptors({auth: 'server-bearer'})]) {
    assert.deepEqual(listing.map(tool => tool.name), ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback']);
    const tool = listing.find(entry => entry.name === 'feedback');
    assert.equal(tool.description, "Use this when reporting in one short line where Rapier failed a request. Not for edits, chat, document text or personal details.");
    assert.deepEqual(tool.inputSchema.required, ['text']);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.inputSchema.properties.text.maxLength, 500);
    assert.equal(tool.inputSchema.properties.host.maxLength, 40);
    assert.ok(tool.inputSchema.properties.tool.enum.includes('feedback'));
  }
  assert.match(INSTRUCTIONS, /use feedback: one line/);
});

test('the line is stored in the same feedback table as Settings, as source agent, with tool and host', async () => {
  const env = {FEEDBACK_DB: localD1()}, db = env.FEEDBACK_DB.db;
  db.prepare("INSERT INTO feedback(id,kind,message,version,source) VALUES('h','bug','Settings report','1.2.62','settings')").run();
  const fields = checkFeedback({text: '  Export to PDF failed.  ', tool: 'export', host: 'Test Assistant'});
  assert.deepEqual(fields, {text: 'Export to PDF failed.', tool: 'export', host: 'Test Assistant'});
  assert.equal(await storeFeedback(env, fields), 'stored');
  assert.equal(await storeFeedback(env, checkFeedback({text: 'No tool or host.'})), 'stored');
  const rows = db.prepare("SELECT * FROM feedback WHERE source='agent' ORDER BY rowid").all().map(row => ({...row}));
  assert.equal(rows.length, 2);
  assert.match(rows[0].id, /^[0-9a-f-]{36}$/);
  assert.deepEqual([rows[0].kind, rows[0].message, rows[0].version, rows[0].tool, rows[0].host], ['other', 'Export to PDF failed.', VERSION, 'export', 'Test Assistant']);
  assert.deepEqual([rows[1].tool, rows[1].host], [null, null]);
  assert.match(rows[0].received_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.equal(db.prepare("SELECT tool FROM feedback WHERE id='h'").get().tool, null, 'Settings rows keep null tool and host');
  assert.deepEqual(db.prepare('PRAGMA table_info(feedback)').all().map(column => column.name),
    ['id', 'kind', 'message', 'version', 'source', 'received_at', 'tool', 'host'], 'no IP, account, session or document column');
});

test('refusals: unknown keys, empty or long text, a bad tool, a long host', () => {
  for (const bad of [null, [], 'x', {}, {text: ''}, {text: '   '}, {text: 'a'.repeat(501)}, {text: 1}, {text: 'ok', extra: 1}, {text: 'ok', tool: 'delete'},
    {text: 'ok', tool: 5}, {text: 'ok', host: 'h'.repeat(41)}, {text: 'ok', host: 7}])
    assert.ok(checkFeedback(bad).error, JSON.stringify(bad));
  assert.equal(checkFeedback({text: 'a'.repeat(500), host: 'h'.repeat(40), tool: 'feedback'}).error, undefined);
});

test('the limit is shared and holds, a new window starts fresh, and an old window is pruned', async () => {
  const env = {FEEDBACK_DB: localD1()}, fields = {text: 'again', tool: null, host: null}, now = Date.UTC(2026, 10, 23, 5, 0, 0);
  for (let at = 0; at < FEEDBACK_WINDOW_LIMIT; at++) assert.equal(await storeFeedback(env, fields, now), 'stored', 'report ' + at);
  for (let at = 0; at < 3; at++) assert.equal(await storeFeedback(env, fields, now), 'rate_limited');
  assert.equal(env.FEEDBACK_DB.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, FEEDBACK_WINDOW_LIMIT);
  assert.equal(env.FEEDBACK_DB.db.prepare('SELECT count FROM agent_feedback_rate').get().count, FEEDBACK_WINDOW_LIMIT, 'refused attempts are refunded');
  assert.equal(await storeFeedback(env, fields, now + FEEDBACK_WINDOW_MS), 'stored');
  assert.equal(await storeFeedback(env, fields, now + 8 * FEEDBACK_WINDOW_MS), 'stored');
  assert.equal(env.FEEDBACK_DB.db.prepare('SELECT COUNT(*) AS n FROM agent_feedback_rate').get().n, 1, 'windows older than six are pruned');
});

test('no database answers unavailable', async () => {
  assert.equal(await storeFeedback({}, {text: 'x', tool: null, host: null}), 'unavailable');
  const broken = {prepare: () => ({bind: () => ({})}), batch: async () => { throw new Error('down'); }};
  assert.equal(await storeFeedback({FEEDBACK_DB: broken}, {text: 'x', tool: null, host: null}), 'unavailable');
});

test('through the Door: thanks, the stored row, a refusal and the pointer on a failing result', async () => {
  const env = stubRuntime({FEEDBACK_DB: localD1()});
  const sent = await call(env, 'feedback', {text: 'Could not paste a table.', tool: 'edit', host: 'Witness'});
  assert.ok(!sent.isError, JSON.stringify(sent));
  assert.match(JSON.stringify(sent), new RegExp(FEEDBACK_REPLY.replace(/\./g, '\\.')));
  assert.deepEqual(env.FEEDBACK_DB.db.prepare('SELECT message AS text,tool,host FROM feedback').all().map(row => ({...row})),
    [{text: 'Could not paste a table.', tool: 'edit', host: 'Witness'}]);
  const refused = await call(env, 'feedback', {text: 'x', surprise: true});
  assert.ok(refused.isError, 'an unknown key is refused');
  assert.equal(env.FEEDBACK_DB.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 1);
  const failed = await call(env, 'read', {document: 'not-a-document'});
  assert.ok(failed.isError);
  assert.match(JSON.stringify(failed), /If Rapier failed the request, tell us with feedback\./);
  assert.equal(env.FEEDBACK_DB.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 1, 'the hint never files a report');
  const bare = await call(stubRuntime(), 'feedback', {text: 'No store.'});
  assert.ok(bare.isError, 'without the binding the Door says so');
});

test('a call over the limit writes nothing to D1, so rejected calls cost no writes', async () => {
  const env = {FEEDBACK_DB: localD1()}, now = Date.UTC(2026, 10, 23, 8);
  for (let i = 0; i < FEEDBACK_WINDOW_LIMIT; i++) assert.equal(await storeFeedback(env, {text: 'report ' + i, tool: null, host: null}, now), 'stored');
  const changes = () => env.FEEDBACK_DB.db.prepare('SELECT total_changes() AS n').get().n, before = changes();
  for (let i = 0; i < 200; i++) assert.equal(await storeFeedback(env, {text: 'over ' + i, tool: null, host: null}, now), 'rate_limited');
  assert.equal(changes(), before, 'no row changed by 200 rejected calls');
  assert.equal(env.FEEDBACK_DB.db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE source='agent'").get().n, FEEDBACK_WINDOW_LIMIT);
});

function failingWrites(d1, mode) {
  return {...d1, prepare(sql) {
    const statement = d1.prepare(sql);
    if (!sql.startsWith('INSERT INTO feedback(')) return statement;
    return {...statement, bind: (...args) => ({...statement.bind(...args), run: async () => {
      if (mode === 'throw') throw new Error('D1_ERROR: storage');
      return {success: false};
    }})};
  }};
}
test('a write that fails after admission gives its slot back, returned or thrown, first report or later', async () => {
  const fields = {text: 'again', tool: null, host: null}, now = Date.UTC(2026, 10, 23, 5, 0, 0);
  for (const mode of ['false', 'throw']) {
    const base = localD1(), rate = () => base.db.prepare('SELECT count FROM agent_feedback_rate').get()?.count ?? 0;
    assert.equal(await storeFeedback({FEEDBACK_DB: failingWrites(base, mode)}, fields, now), 'unavailable', mode);
    assert.equal(rate(), 0, mode + ': the first report of a window takes nothing');
    assert.equal(await storeFeedback({FEEDBACK_DB: base}, fields, now), 'stored');
    assert.equal(await storeFeedback({FEEDBACK_DB: base}, fields, now), 'stored');
    assert.equal(await storeFeedback({FEEDBACK_DB: failingWrites(base, mode)}, fields, now), 'unavailable', mode);
    assert.equal(rate(), 2, mode + ': a later report takes nothing');
    assert.equal(base.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, 2);
  }
});

function interleaved(d1, failing) {
  const turn = () => new Promise(next => setImmediate(next));
  return {...d1, prepare(sql) {
    const statement = d1.prepare(sql);
    const bound = (...args) => {
      const inner = statement.bind(...args);
      return {...inner, run: async () => { await turn(); if (failing && sql.startsWith('INSERT INTO feedback(')) return {success: false}; return inner.run(); },
        first: async () => { await turn(); return inner.first(); }};
    };
    return {...statement, bind: bound, run: async () => { await turn(); return statement.run(); }};
  }, batch: async statements => { await turn(); return d1.batch(statements); }};
}
test('overlapping failed writes each give their slot back whole', async () => {
  const now = Date.UTC(2026, 10, 26, 13, 0, 0), fields = {text: 'overlap', tool: null, host: null};
  for (const before of [0, 1, 5]) {
    const base = localD1(), rate = () => base.db.prepare('SELECT count FROM agent_feedback_rate').get()?.count ?? 0;
    for (let i = 0; i < before; i++) assert.equal(await storeFeedback({FEEDBACK_DB: base}, fields, now), 'stored');
    const env = {FEEDBACK_DB: interleaved(base, true)};
    assert.deepEqual(await Promise.all([storeFeedback(env, fields, now), storeFeedback(env, fields, now), storeFeedback(env, fields, now)]),
      ['unavailable', 'unavailable', 'unavailable']);
    assert.equal(rate(), before, before + ' stored before: three overlapping failures give back three slots');
    const mixed = await Promise.all([storeFeedback(env, fields, now), storeFeedback({FEEDBACK_DB: interleaved(base, false)}, fields, now)]);
    assert.deepEqual(mixed, ['unavailable', 'stored']);
    assert.equal(rate(), before + 1, before + ' stored before: one success overlapping one failure keeps one slot');
    assert.equal(base.db.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, before + 1);
  }
});
