// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions, PRESENCE_FANOUT_MS} from '../mcp/live-session.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() >= end) assert.fail(label);
    await sleep(10);
  }
}
const owner = () => ({ctx: {storage: {kv: {get: () => null}}}, env: {}});
test('first caret movement is immediate, a burst emits only one latest trailing fanout', async () => {
  const live = new LiveSessions(owner()), observations = [];
  let latest = 0;
  live.broadcastPresence = () => observations.push(latest);
  live.schedulePresenceFanout();
  assert.deepEqual(observations, [0], 'first movement must be visible immediately');
  for (let i = 1; i <= 50; i++) {
    latest = i;
    live.schedulePresenceFanout();
  }
  assert.deepEqual(observations, [0], 'burst must not create 50 broadcasts');
  await until(() => observations.length >= 2, 'plain trailing presence never arrived');
  assert.deepEqual(observations, [0, 50], 'trailing broadcast carries the latest cursor');
  await sleep(PRESENCE_FANOUT_MS + 20);
  assert.equal(observations.length, 2, 'no periodic work when idle');
});

test('a second burst after the window can publish immediately and cancels stale timer', async () => {
  const live = new LiveSessions(owner());
  let broadcasts = 0;
  live.broadcastPresence = () => { broadcasts++; };
  const now = Date.now();
  live.schedulePresenceFanout(now);
  live.schedulePresenceFanout(now + 1);
  assert.equal(broadcasts, 1);
  live.schedulePresenceFanout(now + PRESENCE_FANOUT_MS + 1);
  assert.equal(broadcasts, 2, 'the next window starts with an immediate broadcast');
  assert.equal(live.presenceTimer, null, 'immediate fanout cancels its stale timer');
  assert.equal(broadcasts, 2, 'the canceled timer must not duplicate the fanout');
});

test('broadcast failure in an ephemeral trailing callback cannot leave an unhandled rejection', async () => {
  const live = new LiveSessions(owner());
  let sends = 0;
  live.broadcastPresence = () => {
    sends++;
    if (sends === 2) throw new Error('disconnected peer');
  };
  live.schedulePresenceFanout();
  live.schedulePresenceFanout();
  await until(() => sends >= 2, 'failed trailing presence callback was not observed');
  assert.equal(sends, 2);
  assert.equal(live.presenceTimer, null);
});
