// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {personOf, callerOf, takeDailyShare, GOVERNOR} from '../mcp/governor.mjs';
import {stubRuntime, rpc, createStorage} from './witnesses/_hosted-lib.mjs';
import {RapierBudget} from '../mcp/worker.mjs';

function budget(unlimited = () => false) {
  const counts = new Map();
  return {counts, idFromName: name => name, get: name => ({fetch: async request => {
    const body = await request.json(), {limit: asked, peek} = body, limit = unlimited(name) ? Infinity : asked;
    const count = counts.get(name) || 0, allowed = count < Math.min(limit, body.below ?? Infinity);
    if (peek) return Response.json({allowed, remaining: Math.max(0, limit - count), resetAt: Date.now() + 1000, peeked: true});
    if (allowed) counts.set(name, count + 1);
    return Response.json({allowed, remaining: Math.max(0, limit - count - (allowed ? 1 : 0)), resetAt: Date.now() + 1000});
  }})};
}
const limits = {...GOVERNOR, anonymousWorkspacePerDay: 5, doorSample: 1, doorPerDay: 1000};
const crafted = i => 'rpr_' + String(i).padStart(43, 'A');

test('one connected person stops at their own share; another person keeps theirs', async () => {
  const env = {DOOR_GOVERNOR: 'on', BUDGET: budget()};
  const alice = personOf({source: 'oauth', ownerId: 'owner_a'}, {}), bob = personOf({source: 'oauth', ownerId: 'owner_b'}, {});
  const small = {...limits, personPerDay: 3};
  for (let i = 0; i < 3; i++) assert.equal(await takeDailyShare(env, alice, {limits: small}), null);
  assert.equal((await takeDailyShare(env, alice, {limits: small}))?.code, 'DAILY_LIMIT');
  assert.equal(await takeDailyShare(env, bob, {limits: small}), null);
});

const small = {...limits, anonymousCallerPerDay: 5, anonymousWorkspacePerDay: 3};
const SECRET = Buffer.alloc(32, 0x41).toString('base64');
const from = address => new Request('https://rapier.example/mcp', {headers: {'CF-Connecting-IP': address}});

test('an anonymous caller cannot reset its share by naming new document values', async () => {
  const env = {DOOR_GOVERNOR: 'on', BUDGET: budget(), EDITOR_KEY_SECRET: SECRET};
  const caller = await callerOf(from('203.0.113.7'), env);
  let refused = 0;
  for (let i = 0; i < small.anonymousCallerPerDay * 4; i++)
    if (await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(i)}, caller), {limits: small})) refused++;
  assert.equal(refused, small.anonymousCallerPerDay * 3, 'the caller stops at its own share whatever document it names');
  assert.equal((await takeDailyShare(env, personOf({source: 'anonymous'}, {}, caller), {limits: small}))?.code, 'DAILY_LIMIT', 'a create too');
});

test('two callers keep separate shares, and one workspace keeps its own limit on top', async () => {
  const env = {DOOR_GOVERNOR: 'on', BUDGET: budget(), EDITOR_KEY_SECRET: SECRET};
  const one = await callerOf(from('203.0.113.7'), env), two = await callerOf(from('198.51.100.9'), env);
  for (let i = 0; i < small.anonymousCallerPerDay; i++) assert.equal(await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(100 + i)}, one), {limits: small}), null);
  assert.equal((await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(200)}, one), {limits: small}))?.code, 'DAILY_LIMIT');
  assert.equal(await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(200)}, two), {limits: small}), null, 'the second caller keeps its share');
  const three = await callerOf(from('192.0.2.1'), env);
  assert.equal(await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(200)}, three), {limits: small}), null);
  assert.equal(await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(200)}, two), {limits: small}), null);
  assert.equal((await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(200)}, three), {limits: small}))?.code, 'DAILY_LIMIT', 'the workspace\'s own limit');
});

test('the caller is a keyed hash: no address kept, none when the share is off', async () => {
  const on = {DOOR_GOVERNOR: 'on', EDITOR_KEY_SECRET: SECRET};
  const a = await callerOf(from('203.0.113.7'), on);
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.equal(a, await callerOf(from('203.0.113.7'), on));
  assert.notEqual(a, await callerOf(from('203.0.113.8'), on));
  assert.notEqual(a, await callerOf(from('203.0.113.7'), {...on, EDITOR_KEY_SECRET: Buffer.alloc(32, 0x42).toString('base64')}));
  assert.equal(a.includes('203'), false);
  assert.equal(await callerOf(from('203.0.113.7'), {EDITOR_KEY_SECRET: SECRET}), null);
  assert.equal(await callerOf(from('203.0.113.7'), {DOOR_GOVERNOR: 'off', EDITOR_KEY_SECRET: SECRET}), null);
});

test('through the Door: fresh crafted documents from one address meet the daily limit', async () => {
  const realNow = Date.now;
  let clock = Date.UTC(2026, 11, 17, 1, 0, 0);
  Date.now = () => clock;
  try {
    const env = stubRuntime({DOOR_GOVERNOR: 'on', BUDGET: budget(name => name.startsWith('tool-'))});
    let refused = 0;
    for (let i = 0; i < GOVERNOR.anonymousCallerPerDay + 5; i++) {
      clock += 200;
      const reply = await rpc(env, 'tools/call', {name: 'read', arguments: {document: crafted(i)}}, {'CF-Connecting-IP': '203.0.113.7'});
      if (JSON.stringify(reply).includes('DAILY_LIMIT')) { refused = i; break; }
    }
    assert.equal(refused, GOVERNOR.anonymousCallerPerDay, 'one address met the anonymous caller share');
    const other = await rpc(env, 'tools/call', {name: 'read', arguments: {document: crafted(9999)}}, {'CF-Connecting-IP': '198.51.100.9'});
    assert.equal(JSON.stringify(other).includes('DAILY_LIMIT'), false, 'another address keeps its share');
  } finally { Date.now = realNow; }
});

test('a caller past its own share spends nothing of the Door\'s day, one at a time or all at once', async () => {
  const env = {DOOR_GOVERNOR: 'on', BUDGET: budget(), EDITOR_KEY_SECRET: SECRET};
  const tight = {...limits, anonymousCallerPerDay: 2, doorPerDay: 5, doorSample: 1};
  const always = () => 0;
  const mallory = await callerOf(from('203.0.113.66'), env), bob = await callerOf(from('198.51.100.9'), env);
  const asMallory = () => takeDailyShare(env, personOf({source: 'anonymous'}, {}, mallory), {limits: tight, random: always});
  assert.equal(await asMallory(), null);
  assert.equal(await asMallory(), null);
  for (let i = 0; i < 3; i++) assert.equal((await asMallory())?.code, 'DAILY_LIMIT', 'capped retry ' + i);
  const concurrent = await Promise.all(Array.from({length: 20}, asMallory));
  assert.equal(concurrent.every(row => row?.code === 'DAILY_LIMIT'), true, 'concurrent capped retries');
  for (let i = 0; i < 3; i++)
    assert.equal(await takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(300 + i)}, i ? await callerOf(from('192.0.2.' + i), env) : bob), {limits: tight, random: always}), null, 'another caller ' + i);
  assert.equal((await takeDailyShare(env, personOf({source: 'oauth', ownerId: 'owner_z'}, {}), {limits: tight, random: always}))?.code, 'DAILY_LIMIT', 'the Door\'s day is spent only by admitted calls');
});

test('a call refused by any counter debits none: not the caller\'s own, not the Door\'s', async () => {
  const env = {DOOR_GOVERNOR: 'on', BUDGET: budget(), EDITOR_KEY_SECRET: SECRET};
  const tight = {...limits, anonymousCallerPerDay: 10, anonymousWorkspacePerDay: 1, doorPerDay: 100, doorSample: 1};
  const always = () => 0, caller = await callerOf(from('203.0.113.70'), env);
  const at = () => takeDailyShare(env, personOf({source: 'anonymous'}, {document: crafted(400)}, caller), {limits: tight, random: always});
  assert.equal(await at(), null);
  const spent = () => [...env.BUDGET.counts.values()].reduce((sum, n) => sum + n, 0);
  const before = spent();
  for (let i = 0; i < 5; i++) assert.equal((await at())?.code, 'DAILY_LIMIT', 'the workspace is full');
  assert.equal(spent(), before, 'refused calls spent nothing anywhere');
  const full = {DOOR_GOVERNOR: 'on', BUDGET: budget(), EDITOR_KEY_SECRET: SECRET};
  const one = {...tight, doorPerDay: 1};
  assert.equal(await takeDailyShare(full, personOf({source: 'oauth', ownerId: 'owner_q'}, {}), {limits: one, random: always}), null);
  const owned = [...full.BUDGET.counts.values()].reduce((sum, n) => sum + n, 0);
  for (let i = 0; i < 3; i++) assert.equal((await takeDailyShare(full, personOf({source: 'oauth', ownerId: 'owner_q'}, {}), {limits: one, random: always}))?.code, 'DAILY_LIMIT');
  assert.equal([...full.BUDGET.counts.values()].reduce((sum, n) => sum + n, 0), owned);
});

test('the budget object\'s peek answers without spending', async () => {
  const object = new RapierBudget({storage: createStorage()}, {});
  const ask = body => object.fetch(new Request('https://rapier.internal/take', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})).then(r => r.json());
  for (let i = 0; i < 5; i++) assert.equal((await ask({limit: 2, windowMs: 60000, peek: true})).allowed, true);
  assert.equal((await ask({limit: 2, windowMs: 60000})).allowed, true);
  assert.equal((await ask({limit: 2, windowMs: 60000})).allowed, true);
  assert.equal((await ask({limit: 2, windowMs: 60000, peek: true})).allowed, false);
  assert.equal((await ask({limit: 2, windowMs: 60000})).allowed, false);
});

test('concurrent anonymous creates at the 80% mark: the Door spends exactly what it admits', async () => {
  const objects = new Map();
  let armed = false, waiting = [];
  const BUDGET = {idFromName: name => name, get(name) {
    if (!objects.has(name)) objects.set(name, new RapierBudget({storage: createStorage()}, {}));
    const object = objects.get(name);
    return {fetch: async request => {
      const peek = name.startsWith('door-day:') && armed && (await request.clone().json()).peek === true;
      const answer = await object.fetch(request);
      if (peek) await new Promise(resolve => { waiting.push(resolve); if (waiting.length === 10) waiting.forEach(go => go()); });
      return answer;
    }};
  }};
  const env = {DOOR_GOVERNOR: 'on', BUDGET, EDITOR_KEY_SECRET: SECRET};
  const tight = {...limits, doorPerDay: 10, doorSample: 1, anonymousCreatesStopAt: 0.8};
  const always = () => 0;
  for (let i = 0; i < 5; i++) assert.equal(await takeDailyShare(env, personOf({source: 'oauth', ownerId: 'owner_' + i}, {}), {limits: tight, random: always}), null);
  const callers = await Promise.all(Array.from({length: 10}, (_, i) => callerOf(from('192.0.2.' + (10 + i)), env)));
  armed = true;
  const answers = await Promise.all(callers.map(caller => takeDailyShare(env, personOf({source: 'anonymous'}, {}, caller), {limits: tight, random: always, creating: true})));
  armed = false;
  const admitted = answers.filter(answer => answer === null).length;
  assert.equal(admitted, 3, 'creates stop at 8 of 10');
  const day = [...objects.entries()].find(([name]) => name.startsWith('door-day:'))[1];
  const spent = await day.fetch(new Request('https://rapier.internal/take', {method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({limit: 10, windowMs: 86400000, peek: true})})).then(r => r.json());
  assert.equal(10 - spent.remaining, 5 + admitted, 'the Door\'s day counts only admitted calls');
  assert.equal(await takeDailyShare(env, personOf({source: 'oauth', ownerId: 'owner_k'}, {}), {limits: tight, random: always}), null);
});

test('a create budget with takeId keeps exact count across idle DO evictions in one hour', async () => {
  const storage = createStorage(), now = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    const take = async (limit, id) => {
      const object = new RapierBudget({storage}, {});
      return (await object.fetch(new Request('https://rapier.internal/take', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({limit, windowMs: 3600_000, takeId: 'take_' + id}),
      }))).json();
    };
    for (let i = 1; i <= 15; i++) {
      const res = await take(1000, 'anon_' + i);
      assert.equal(res.allowed, true, 'eviction #' + i + ' must not exhaust a 1000/hr create budget');
      assert.equal(res.remaining, 1000 - i);
      clock += 3 * 60_000;
    }
    const smallStorage = createStorage();
    const takeSmall = async id => (await new RapierBudget({storage: smallStorage}, {}).fetch(new Request('https://rapier.internal/take', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({limit: 12, windowMs: 3600_000, takeId: 'take_' + id}),
    }))).json();
    const start = clock;
    for (let i = 1; i <= 12; i++) {
      const res = await takeSmall('s_' + i);
      assert.equal(res.allowed, true, 'take ' + i + ' of 12');
      assert.equal(res.remaining, 12 - i);
      clock += 2 * 60_000;
    }
    const denied = await takeSmall('s_13');
    assert.equal(denied.allowed, false, '13th create in the hour is refused');
    assert.equal(denied.remaining, 0);
    const replay = await takeSmall('s_1');
    assert.equal(replay.allowed, true);
    assert.equal(replay.replayed, true);
    clock = start + 3600_000;
    const nextHour = await takeSmall('next_1');
    assert.equal(nextHour.allowed, true);
    assert.equal(nextHour.remaining, 11);
  } finally { Date.now = now; }
});
