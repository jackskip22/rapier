// SPDX-License-Identifier: AGPL-3.0-only
import {VERSION} from '../version.mjs';
import {scheduleFeedbackMail} from '../feedback-mail.js';
import {FEEDBACK_MAX_TEXT, FEEDBACK_MAX_HOST, FEEDBACK_TOOLS} from '../agent/catalog.mjs';

export const FEEDBACK_REPLY = 'Thanks. The Rapier team reads every report and works on a fix.';
export const FEEDBACK_WINDOW_MS = 600000, FEEDBACK_WINDOW_LIMIT = 60;
const TOOLS = new Set(FEEDBACK_TOOLS);

export const FEEDBACK_SCHEMA = [
  'ALTER TABLE feedback ADD COLUMN tool TEXT',
  'ALTER TABLE feedback ADD COLUMN host TEXT',
];
const RATE_SCHEMA = 'CREATE TABLE IF NOT EXISTS agent_feedback_rate (bucket INTEGER PRIMARY KEY, count INTEGER NOT NULL CHECK(count >= 1))';
const ADMIT = 'INSERT INTO agent_feedback_rate(bucket,count) VALUES(?,1) ON CONFLICT(bucket) DO UPDATE SET count=count+1 WHERE count < ? RETURNING count';
const WRITE = `INSERT INTO feedback(id,kind,message,version,source,tool,host) VALUES(?,'other',?,?,'agent',?,?)`;
const REFUND = ['DELETE FROM agent_feedback_rate WHERE bucket=? AND count=1', 'UPDATE agent_feedback_rate SET count=count-1 WHERE bucket=? AND count>1'];
const PRUNE = 'DELETE FROM agent_feedback_rate WHERE bucket < ?';
const ready = new WeakSet();

export function checkFeedback(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {error: 'Call feedback {text} with one short line (1 to 500 characters) describing what failed.'};
  for (const key of Object.keys(args)) if (!['text', 'tool', 'host', 'agent', 'operation_id'].includes(key)) return {error: 'Call feedback {text, tool, host} with only text and optional tool and host.'};
  const text = typeof args.text === 'string' ? args.text.trim() : '';
  if (!text || text.length > FEEDBACK_MAX_TEXT) return {error: `Call feedback {text} with 1 to ${FEEDBACK_MAX_TEXT} non-whitespace characters.`};
  if (args.tool !== undefined && !TOOLS.has(args.tool)) return {error: 'Call feedback {text, tool} with tool set to one of open, read, edit, undo, show, export, convert or feedback.'};
  if (args.host !== undefined && (typeof args.host !== 'string' || args.host.length > FEEDBACK_MAX_HOST)) return {error: `Call feedback {text, host} with host at most ${FEEDBACK_MAX_HOST} characters.`};
  return {text, tool: args.tool ?? null, host: args.host ? args.host.trim() || null : null};
}

export async function storeFeedback(env, fields, now = Date.now(), ctx = null) {
  const db = env?.FEEDBACK_DB;
  if (!db) return 'unavailable';
  try {
    if (!ready.has(db)) {
      await db.prepare(RATE_SCHEMA).run();
      for (const sql of FEEDBACK_SCHEMA) { try { await db.prepare(sql).run(); } catch (error) { if (!/duplicate column/i.test(String(error?.message))) throw error; } }
      ready.add(db);
    }
    const bucket = Math.floor(now / FEEDBACK_WINDOW_MS);
    const admitted = await db.prepare(ADMIT).bind(bucket, FEEDBACK_WINDOW_LIMIT).first();
    if (!admitted) return 'rate_limited';
    let write = null, id;
    try {
      if (admitted.count === 1) await db.prepare(PRUNE).bind(bucket - 6).run();
      id = crypto.randomUUID();
      write = await db.prepare(WRITE).bind(id, fields.text, VERSION, fields.tool, fields.host).run();
    } catch (_) { write = null; }
    if (!write?.success) {
      await db.batch(REFUND.map(sql => db.prepare(sql).bind(bucket))).catch(() => {});
      return 'unavailable';
    }
    scheduleFeedbackMail(env, {id, message: fields.text, version: VERSION, source: 'agent',
      kind: 'other', tool: fields.tool, host: fields.host, utc: new Date(now).toISOString()}, ctx);
    return 'stored';
  } catch (_) { return 'unavailable'; }
}
