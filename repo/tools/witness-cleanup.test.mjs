import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import vm from 'node:vm';
import test from 'node:test';

const path = resolve(process.argv[2] || new URL('./witness.mjs', import.meta.url).pathname);
const source = readFileSync(path, 'utf8');
const timeoutSource = source.slice(source.indexOf('const withTimeout ='), source.indexOf('async function sha256('));
const resetSource = source.slice(source.indexOf('async function resetOrigin('), source.indexOf('function seededShuffle('));
assert(timeoutSource && resetSource, 'actual cleanup helpers must be present');
function harness() {
  let id = 0;
  const timers = new Map();
  const context = vm.createContext({
    setTimeout: (callback, ms) => { timers.set(++id, {callback, ms}); return id; },
    clearTimeout: key => timers.delete(key),
  });
  vm.runInContext(timeoutSource + '\n' + resetSource + '\nglobalThis.helpers = {withTimeout, resetOrigin};', context);
  return {...context.helpers, timers};
}
test('successful and refused waits retire their deadline timer', async () => {
  const h = harness();
  assert.equal(await h.withTimeout(Promise.resolve('kept'), 3000, 'proof'), 'kept');
  assert.equal(h.timers.size, 0);
  await assert.rejects(h.withTimeout(Promise.reject(new Error('refused')), 3000, 'proof'), /refused/);
  assert.equal(h.timers.size, 0);
});
test('an unanswered storage reset cannot hide the row verdict', async () => {
  const h = harness(), commands = [];
  let complete = false;
  const pending = h.resetOrigin({send: (method, params) => { commands.push({method, params}); return new Promise(() => {}); }}, 'http://127.0.0.1:1234')
    .then(() => { complete = true; });
  assert.equal(h.timers.size, 1, 'storage reset needs its own deadline');
  const timer = [...h.timers.values()][0];
  assert.equal(timer.ms, 3000); assert.equal(complete, false);
  timer.callback(); await pending;
  assert.equal(complete, true); assert.equal(h.timers.size, 0);
  assert.equal(commands[0].method, 'Storage.clearDataForOrigin');
  assert.equal(commands[0].params.origin, 'http://127.0.0.1:1234');
  assert(commands[0].params.storageTypes.includes('indexeddb'));
});
