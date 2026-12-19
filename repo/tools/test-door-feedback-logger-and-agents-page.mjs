// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS} from '../agent/catalog.mjs';
import {INSTRUCTIONS} from '../agent/guide.mjs';
import * as FeedbackDoor from '../mcp/feedback-door.mjs';
import {FEEDBACK_REPLY, checkFeedback, storeFeedback} from '../mcp/feedback-door.mjs';
import {agentFamily, createUseObservation} from '../mcp/use-observation.mjs';
import worker, {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {mailFeedback, scheduleFeedbackMail} from '../feedback-mail.js';
import {checkAgentsPage} from './check-agents-page.mjs';
import {stubRuntime, toolValue} from './witnesses/_hosted-lib.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function parseJsonc(raw) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    const n = raw[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += n || '';
        i++;
      } else if (c === '"') {
        inStr = false;
      }
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === '/' && n === '/') {
      while (i < raw.length && raw[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && n === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out);
}

function makeLocalFeedbackD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE feedback (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')), " +
    "message TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
    "tool TEXT, host TEXT, ip_hash TEXT)",
  );
  const prepared = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => prepared(sql, values),
    run: async () => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}),
    first: async () => {
      const row = db.prepare(sql).get(...args);
      return row ? {...row} : null;
    },
  });
  return {
    db,
    prepare: sql => prepared(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const res = statements.map(({sql, args}) => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}));
        db.exec('COMMIT');
        return res;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('Door feedback tool shares rapier-feedback D1 table with Settings, has no digest, and is pointed to by INSTRUCTIONS and failing results', async t => {
  assert.equal(TOOLS.length, 8);
  const feedbackTool = TOOLS[7];
  assert.equal(feedbackTool.name, 'feedback');
  assert.match(feedbackTool.description, /one short line where Rapier failed a request\. Not for edits, chat, document text or personal details\./);
  assert.equal(feedbackTool.inputSchema.properties.text.minLength, 1);
  assert.equal(feedbackTool.inputSchema.properties.text.maxLength, 500);
  assert.equal(feedbackTool.inputSchema.additionalProperties, false);

  assert.ok(checkFeedback({text: 'DOCX table border dropped on export', tool: 'export', host: 'ChatGPT'}).text);
  assert.ok(checkFeedback({text: ''}).error);
  assert.ok(checkFeedback({text: 'x'.repeat(501)}).error);
  assert.ok(checkFeedback({text: 'failed', document: 'secret doc'}).error);
  assert.ok(checkFeedback({text: 'failed', email: 'user@example.com'}).error);

  assert.match(INSTRUCTIONS, /On failure, use feedback: one line, no document text\./);

  const mcpWrangler = parseJsonc(readFileSync(join(REPO_ROOT, 'mcp/wrangler.jsonc'), 'utf8'));
  const siteWrangler = parseJsonc(readFileSync(join(REPO_ROOT, 'wrangler.jsonc'), 'utf8'));
  const mcpD1 = mcpWrangler.d1_databases?.find(d => d.binding === 'FEEDBACK_DB');
  const siteD1 = siteWrangler.d1_databases?.find(d => d.binding === 'FEEDBACK_DB');
  assert.ok(mcpD1 && siteD1);
  assert.equal(mcpD1.database_name, 'rapier-feedback');
  assert.equal(siteD1.database_name, 'rapier-feedback');
  assert.equal(mcpD1.database_id, siteD1.database_id);
  assert.equal(mcpWrangler.triggers, undefined, 'Door wrangler config has no digest cron');
  assert.equal(worker.scheduled, undefined, 'Door worker has no scheduled digest handler');
  assert.equal(
    Object.keys(FeedbackDoor).some(k => /digest/i.test(k)),
    false,
  );
  assert.equal(
    mcpWrangler.assets.run_worker_first.some(route => /digest/i.test(route)),
    false,
  );

  const d1 = makeLocalFeedbackD1();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const mailed = [];
  globalThis.fetch = async (url, init) => {
    mailed.push({url: String(url), body: JSON.parse(init.body)});
    return Response.json({id: 'mail_1'});
  };

  const pending = [];
  const outcome = await storeFeedback(
    {FEEDBACK_DB: d1, RESEND_API_KEY: 're_test_key'},
    checkFeedback({text: 'SVG trace clipped wide viewBox', tool: 'convert', host: 'ChatGPT'}),
    1800000000000,
    {waitUntil: p => pending.push(p)},
  );
  await Promise.all(pending);
  assert.equal(outcome, 'stored');

  d1.db.prepare(
    "INSERT INTO feedback (id, kind, message, version, source) VALUES ('settings_1', 'bug', 'Dark mode flicker', '1.3.9', 'rapier')",
  ).run();

  const rows = d1.db.prepare('SELECT source, kind, message, tool, host, ip_hash FROM feedback ORDER BY source').all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].source, 'agent');
  assert.equal(rows[0].message, 'SVG trace clipped wide viewBox');
  assert.equal(rows[0].tool, 'convert');
  assert.equal(rows[0].ip_hash, null);
  assert.equal(rows[1].source, 'rapier');

  const rateCols = d1.db.prepare('PRAGMA table_info(agent_feedback_rate)').all().map(col => col.name);
  assert.deepEqual(rateCols, ['bucket', 'count']);

  const env = stubRuntime({FEEDBACK_DB: d1});
  const failRes = await handleMcp(new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json', 'MCP-Protocol-Version': PROTOCOL_VERSION},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'read', arguments: {}}}),
  }), env);
  const failBody = await failRes.json();
  assert.equal(failBody.result.isError, true);
  assert.match(failBody.result.content[0].text, /If Rapier failed the request, tell us with feedback\./);
});

test('use-case logger emits one identifier-free content-free observation per request and hello@rapier.website is never an owner workflow step', async t => {
  const d1 = makeLocalFeedbackD1();
  const env = stubRuntime({FEEDBACK_DB: d1});
  const secretSentence = 'PRIVATE-CANARY-WORDS-99421';
  const secretFeedback = 'FEEDBACK-CANARY-LINE-77123';
  const secretEmail = 'person-secret@example.org';

  async function callObserved(name, args) {
    const emitted = [];
    const ua = `openai-mcp/1.0 (${secretEmail})`;
    const obs = createUseObservation('mcp', {
      now: () => 100,
      sink: (line, row, detail) => emitted.push({line, row: {...row}, detail}),
    });
    obs.agent(agentFamily(ua));
    const res = await handleMcp(new Request('https://rapier.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        'User-Agent': ua,
        'CF-Connecting-IP': '198.51.100.42',
      },
      body: JSON.stringify({jsonrpc: '2.0', id: 'req-secret-id-888', method: 'tools/call', params: {name, arguments: args}}),
    }), env, {}, obs);
    const json = await res.json();
    obs.finish(res.status);
    return {emitted, result: json.result};
  }

  const openRun = await callObserved('open', {text: `# ${secretSentence}\n`, filename: 'secret-plan.md'});
  assert.equal(openRun.emitted.length, 1, 'exactly one observation per request');
  const docSecret = toolValue(openRun.result).document;

  const editRun = await callObserved('edit', {
    document: docSecret,
    revision: 0,
    changes: [{old: secretSentence, new: `${secretSentence}-updated`}],
  });
  assert.equal(editRun.emitted.length, 1);

  const feedbackRun = await callObserved('feedback', {text: secretFeedback, tool: 'edit', host: 'ChatGPT'});
  assert.equal(feedbackRun.emitted.length, 1);
  assert.equal(toolValue(feedbackRun.result).message, FEEDBACK_REPLY);
  assert.doesNotMatch(FEEDBACK_REPLY, /hello@rapier\.website/i);

  for (const run of [openRun, editRun, feedbackRun]) {
    const serialized = JSON.stringify(run.emitted[0]);
    for (const forbidden of [
      secretSentence,
      secretFeedback,
      secretEmail,
      'secret-plan.md',
      '198.51.100.42',
      'req-secret-id-888',
      docSecret,
    ]) {
      assert.equal(serialized.includes(forbidden), false, `observation leaked ${forbidden}`);
    }
    assert.equal(run.emitted[0].row.client_family, 'openai');
    assert.equal(run.emitted[0].row.request_count, 1);
  }

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  let resendPayload = null;
  globalThis.fetch = async (_url, init) => {
    resendPayload = JSON.parse(init.body);
    return Response.json({id: 'email_ok'});
  };
  await mailFeedback({RESEND_API_KEY: 're_key'}, {
    id: 'fb_1',
    kind: 'bug',
    message: 'Table paste glitch',
    version: '1.3.9',
    source: 'agent',
  });
  assert.ok(resendPayload);
  assert.deepEqual(resendPayload.to, ['hello@rapier.website']);

  globalThis.fetch = async () => new Response('upstream down', {status: 502});
  const background = [];
  scheduleFeedbackMail({RESEND_API_KEY: 're_key'}, {id: 'fb_2', message: 'Still non-blocking'}, {waitUntil: p => background.push(p)});
  await Promise.all(background);

  assert.doesNotMatch(INSTRUCTIONS, /hello@rapier\.website/i);
  const agentsMd = readFileSync(join(REPO_ROOT, '../docs/agents.md'), 'utf8');
  assert.doesNotMatch(agentsMd, /hello@rapier\.website/i);
});

test('agents page matches catalog word-for-word, opens for agents with nothing to paste, and orders ChatGPT, Codex and VS Code before Manual MCP setup', () => {
  const actual = readFileSync(join(REPO_ROOT, '../docs/agents.md'), 'utf8');
  assert.deepEqual(checkAgentsPage(actual), []);

  const agentTools = JSON.parse(readFileSync(join(REPO_ROOT, 'AGENT-TOOLS.json'), 'utf8'));
  for (const tool of agentTools.mcp) {
    assert.ok(
      actual.includes(`- **\`${tool.name}\`**: ${tool.description}`),
      `docs/agents.md must include ${tool.name} description word-for-word`,
    );
  }

  const idxWhat = actual.indexOf('## What Rapier does for your user');
  const idxJxl = actual.indexOf('## JPEG XL for agents');
  const idxRules = actual.indexOf('## Rules');
  const idxConnect = actual.indexOf('## Connect a client');
  const idxManual = actual.indexOf('### Manual MCP setup');
  assert.ok(idxWhat > 0 && idxWhat < idxJxl && idxJxl < idxRules && idxRules < idxConnect && idxConnect < idxManual);

  const connectOfficialBlock = actual.slice(idxConnect, idxManual);
  assert.doesNotMatch(connectOfficialBlock, /```|mcpServers|https:\/\/mcp\.rapier\.website/);

  const posChatGpt = connectOfficialBlock.indexOf('- **ChatGPT:**');
  const posCodex = connectOfficialBlock.indexOf('- **Codex:**');
  const posVsCode = connectOfficialBlock.indexOf('- **VS Code:**');
  assert.ok(posChatGpt > 0 && posChatGpt < posCodex && posCodex < posVsCode, 'official routes must be ChatGPT -> Codex -> VS Code');
  assert.match(connectOfficialBlock, /`rapier\.rapier`/);
  assert.doesNotMatch(connectOfficialBlock, /Copilot/i);

  const manualEnd = actual.indexOf('\n## ', idxManual);
  const manualBlock = actual.slice(idxManual, manualEnd > 0 ? manualEnd : actual.length);
  assert.match(manualBlock, /`https:\/\/mcp\.rapier\.website\/door\/mcp`/);
  assert.match(manualBlock, /\*\*VS Code without the extension:\*\* In Copilot chat/);
});
