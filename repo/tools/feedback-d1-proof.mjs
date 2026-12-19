#!/usr/bin/env node
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg('--url');
const bankFile = arg('--bank') || `feedback-proof-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
const bank = {url: url || 'local', ids: [], responses: []};
const save = () => writeFileSync(bankFile, JSON.stringify(bank, null, 1));
const report = (extra = {}) => { const r = {id: randomUUID(), kind: 'bug', message: 'proof, safe to delete', version: '0.0.0', source: 'proof', ...extra}; bank.ids.push(r.id); return r; };
let post, state = null, cleanup = async () => {};
if (url) {
  post = async body => {
    const r = await fetch(url, {method: 'POST', headers: {origin: 'https://rapier.website', 'content-type': 'application/json'}, body: JSON.stringify(body)});
    return {status: r.status, body: await r.json().catch(() => null)};
  };
} else {
  let Miniflare;
  try { ({Miniflare} = createRequire(process.cwd() + '/')('miniflare')); }
  catch (_) { console.error('BLOCKED: install miniflare@3 (see header)'); process.exit(2); }
  const mf = new Miniflare({modules: true, script: 'export default {fetch(){return new Response("x")}}', d1Databases: {FEEDBACK_DB: 'proof'}});
  const db = await mf.getD1Database('FEEDBACK_DB');
  await db.batch([
    db.prepare("CREATE TABLE feedback (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')), message TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare('CREATE TABLE feedback_rate (bucket INTEGER NOT NULL, identity TEXT NOT NULL, count INTEGER NOT NULL CHECK(count >= 1), PRIMARY KEY (bucket,identity))')]);
  const src = readFileSync(new URL('../feedback-server.js', import.meta.url));
  const {receiveFeedback} = await import('data:text/javascript;base64,' + src.toString('base64'));
  const pending = [];
  post = async (body, ip = '192.0.2.9') => {
    const r = await receiveFeedback(new Request('https://rapier.website/api/feedback', {method: 'POST',
      headers: {origin: 'https://rapier.website', 'content-type': 'application/json', 'CF-Connecting-IP': ip}, body: JSON.stringify(body)}),
      {FEEDBACK_DB: db}, {waitUntil: p => pending.push(p)});
    return {status: r.status, body: await r.json().catch(() => null)};
  };
  state = async () => [(await db.prepare('SELECT COUNT(*) n FROM feedback').first()).n, (await db.prepare('SELECT COALESCE(SUM(count),0) n FROM feedback_rate').first()).n];
  cleanup = async () => { await Promise.all(pending); await mf.dispose(); };
}
const send = async body => {
  const res = await post(body);
  bank.responses.push({id: body.id, sent: body.message, ...res}); save();
  if (res.status === 200) assert.deepEqual(res.body, {received: true, id: body.id}, 'success needs received:true and the same ID');
  return res.status;
};
const run = async () => {
  const a = report(); save();
  const twin = await Promise.all([send(a), send(a)]);
  assert.deepEqual(twin, [200, 200], 'same ID twice: both receive the receipt');
  assert.equal(await send({...a, message: 'changed'}), 409, 'same ID, other payload');
  const rest = [];
  for (let i = 0; i < 4; i++) { const r = report(); save(); rest.push(await send(r)); }
  assert.deepEqual(rest, [200, 200, 200, 429], 'twin cost one unit: three more fit, the fourth is refused');
  assert.equal(await send(a), 200, 'stored ID still answers when over quota');
  if (state) assert.deepEqual(await state(), [4, 4], '4 rows, 4 units: no double charge, refund held at the cap');
};
try { await run(); }
catch (e) { save(); console.error(`FAIL: ${e.message}\nbanked: ${bankFile}`); await cleanup(); process.exit(1); }
save();
await cleanup();
if (url) console.log(`Read the rows back, then delete only this run's:\nDELETE FROM feedback WHERE id IN (${bank.ids.map(i => `'${i}'`).join(',')});`);
console.log(`banked: ${bankFile}`);
console.log(`PASS feedback proof (${url ? 'live HTTP ' + url : 'local workerd D1'})`);
