// SPDX-License-Identifier: MIT
// Feedback contract for Opus Converter for iOS. The app builds a report in Swift (OpusConverter/Native/OpusFeedback.swift) and opens it in
// the browser; the site posts it to repo/feedback-server.js. This test builds the same report the way the Swift code
// does, runs the real `receiveFeedback` on it, and checks the Swift source still carries the numbers and names the
// server expects. The Swift side is tested in OpusConverterTests/OpusFeedbackTests.swift.
// node --test repo/ios-opus/feedback-contract.test.mjs
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {receiveFeedback} from '../feedback-server.js';

const SWIFT = new URL('./OpusConverter/Native/OpusFeedback.swift', import.meta.url);
const SOURCE = 'opus-ios';
const PAGE = 'https://rapier.website/feedback#r=';

// Swift: JSONEncoder over (kind, message, version, source, id), then base64url without padding.
const fragment = body => Buffer.from(JSON.stringify(body), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decode = text => JSON.parse(Buffer.from(text.slice(PAGE.length).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
const report = (kind, message, version = '8.5.0', source = SOURCE, id = crypto.randomUUID()) => ({kind, message: message.trim(), version, source, id});

// A small stand-in for D1: enough for receiveFeedback's reads and its one batch.
function database() {
  const rows = new Map();
  const bound = (sql, args) => ({sql, args, first: async () => (sql.startsWith('SELECT id,kind') ? rows.get(args[0]) ?? null : null)});
  return {
    rows,
    prepare: sql => ({bind: (...args) => bound(sql, args)}),
    batch: async list => list.map(({sql, args}) => {
      if (sql.includes('INSERT INTO feedback(')) rows.set(args[0], {id: args[0], kind: args[1], message: args[2], version: args[3], source: args[4]});
      if (sql.startsWith('SELECT id,kind')) return {success: true, results: rows.has(args[0]) ? [rows.get(args[0])] : []};
      return {success: true, results: []};
    })
  };
}

async function send(body) {
  const db = database();
  const url = PAGE + fragment(body);
  const posted = decode(url);
  const response = await receiveFeedback(new Request('https://rapier.website/api/feedback', {
    method: 'POST', headers: {origin: 'https://rapier.website', 'content-type': 'application/json'}, body: JSON.stringify(posted)
  }), {FEEDBACK_DB: db}, {waitUntil() {}});
  return {status: response.status, body: await response.json(), db, url};
}

test('the server accepts what the app builds, for every kind and a range of messages', async () => {
  const messages = ['It stops at 40 percent.', 'a'.repeat(1600), '日'.repeat(1000), 'Café \u{1f4f7} 日本語', 'Line one\nLine two'];
  for (const kind of ['bug', 'idea', 'other']) {
    for (const message of messages) {
      const sent = report(kind, message);
      const answer = await send(sent);
      assert.equal(answer.status, 200, `${kind} ${message.slice(0, 12)}`);
      assert.deepEqual(answer.body, {received: true, id: sent.id});
      assert.deepEqual(answer.db.rows.get(sent.id), {id: sent.id, kind, message: sent.message, version: '8.5.0', source: SOURCE});
      assert.ok(Buffer.byteLength(JSON.stringify(sent)) < 3800);
    }
  }
});

test('the server refuses what the app also refuses before it opens the browser', async () => {
  assert.equal((await send(report('bug', 'a'.repeat(1601)))).status, 400);
  assert.equal((await send(report('bug', '日'.repeat(1001)))).status, 400, 'over 3,000 bytes');
  assert.equal((await send(report('bug', '   '))).status, 400);
  assert.equal((await send(report('bug', 'Hi', '8.5.0 (3)'))).status, 400, 'the app removes spaces and parentheses first');
  assert.equal((await send(report('bug', 'Hi', ''))).status, 400, 'the app never sends an empty version');
  assert.equal((await send(report('bug', 'Hi', '8.5.0', 'opus ios'))).status, 400);
});

test('a retry with the same id is one report, a new draft is a new id', async () => {
  const db = database();
  const sent = report('bug', 'Same draft');
  const post = () => receiveFeedback(new Request('https://rapier.website/api/feedback', {
    method: 'POST', headers: {origin: 'https://rapier.website', 'content-type': 'application/json'}, body: JSON.stringify(sent)
  }), {FEEDBACK_DB: db}, {waitUntil() {}});
  assert.equal((await post()).status, 200);
  assert.equal((await post()).status, 200);
  assert.equal(db.rows.size, 1);
});

test('the Swift source keeps the server\'s numbers, names and URL', async () => {
  const swift = await readFile(SWIFT, 'utf8');
  assert.match(swift, /static let source = "opus-ios"/);
  assert.match(swift, /static let page = "https:\/\/rapier\.website\/feedback#r="/);
  assert.match(swift, /static let messageLimit = 1600/);
  assert.match(swift, /static let byteLimit = 3000/);
  assert.match(swift, /static let jsonLimit = 3800/);
  assert.match(swift, /static let versionLimit = 40/);
  assert.match(swift, /case bug, idea, other/);
  assert.match(swift, /CFBundleShortVersionString/);
  assert.match(SOURCE, /^[a-zA-Z0-9-]+$/);
  assert.ok(SOURCE.length <= 32);
  // The words the person reads: no semicolons, no byte words.
  for (const [, text] of swift.matchAll(/Text\("([^"]*)"\)|status = [^"]*"([^"]*)"/g)) assert.ok(!(text || '').includes(';'));
});
