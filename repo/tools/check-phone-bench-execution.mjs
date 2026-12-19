// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {beginMeasurement, measureExecution} from '../bench/measure.mjs';
import {BENCH_MANIFEST} from '../bench/manifest.mjs';
import {DOCUMENT_FIXTURES, generateDocumentFixture} from '../bench/fixtures.mjs';

const clone = value => JSON.parse(JSON.stringify(value));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; };
function recordedEnvironment({observer = true, observeError = false, drainError = false, raf = true} = {}) {
 const state = {now: 0, heap: 7, executed: false, records: [], connected: false, frames: new Map(), nextFrame: 0};
 class Observer {
  static supportedEntryTypes = ['longtask'];
  constructor(callback) { this.callback = callback; }
  observe() { if (observeError) throw new Error('Observer registration refused'); state.connected = true; }
  takeRecords() { if (drainError) throw new Error('Entry delivery failed'); const records = state.records; state.records = []; return records; }
  disconnect() { state.connected = false; }
 }
 const env = {performance: {now: () => state.now, get memory() { return {usedJSHeapSize: state.heap}; }},
  setTimeout(fn) { queueMicrotask(() => { state.now = state.executed ? 900 : 100; if (state.executed) state.heap = 9999; fn(); }); },
  ...(observer ? {PerformanceObserver: Observer} : {}),
  ...(raf ? {requestAnimationFrame(fn) { const id = state.nextFrame++; state.frames.set(id, fn); return id; },
   cancelAnimationFrame(id) { state.frames.delete(id); }} : {}),
 };
 const emitFrame = time => {
  state.now = time;
  const pending = [...state.frames.values()]; state.frames.clear();
  for (const fn of pending) fn(time);
 };
 return {state, env, emitFrame};
}
async function startupRecords() {
 const a = recordedEnvironment(); a.state.now = 10;
 const meter = beginMeasurement(a.env);
 a.emitFrame(14); a.emitFrame(31);
 a.state.now = 100; a.state.heap = 321; a.state.executed = true;
 a.state.records = [{startTime: 0, duration: 10}, {startTime: 10, duration: 90}, {startTime: 100, duration: 800}];
 const finishing = meter.finish({details: {boundary: 'editor-ready'}});
 assert.equal(a.state.frames.size, 0);
 a.state.heap = 8888; a.state.now = 777;
 const measured = await finishing;
 assert.equal(measured.sample.durationMs, 90);
 assert.equal(measured.sample.heapBytes, 321);
 assert.equal(measured.sample.longestTaskMs, 90);
 assert.equal(measured.sample.extra.observedRafIntervalMs, 17);
 assert.equal(a.state.connected, false);
 await assert.rejects(meter.finish(), /closed/);
 const b = recordedEnvironment();
 const interrupted = beginMeasurement(b.env);
 interrupted.cancel(); interrupted.cancel();
 assert.equal(b.state.frames.size, 0); assert.equal(b.state.connected, false);
 await assert.rejects(interrupted.finish(), /closed/);
 const c = recordedEnvironment();
 const draining = beginMeasurement(c.env);
 c.state.now = 1;
 const delivery = draining.finish(); draining.cancel();
 await assert.rejects(delivery, error => error.code === 'BENCH_STOPPED');
 assert.equal(c.state.frames.size, 0); assert.equal(c.state.connected, false);
 const d = recordedEnvironment();
 const invalid = beginMeasurement(d.env); d.state.now = NaN;
 await assert.rejects(invalid.finish(), /invalid interval/);
 assert.equal(d.state.frames.size, 0); assert.equal(d.state.connected, false);
}
async function meterRecords() {
 const a = recordedEnvironment();
 const measured = await measureExecution(async () => {
  a.state.executed = true;
  a.emitFrame(110); a.emitFrame(130);
  a.state.now = 200; a.state.heap = 40;
  a.state.records = [{startTime: 0, duration: 100}, {startTime: 110, duration: 70}, {startTime: 200, duration: 500}];
  return {extra: {ownerCompletionMs: 99}, details: {source: 'record-vector'}};
 }, a.env);
 assert.equal(measured.sample.durationMs, 100);
 assert.equal(measured.sample.longestTaskMs, 70);
 assert.equal(measured.sample.heapBytes, 40);
 assert.equal(measured.sample.droppedFrames, 3);
 assert.equal(measured.sample.extra.observedRafIntervalMs, 20);
 assert.deepEqual(measured.sample.details, {source: 'record-vector'});
 assert.equal(a.state.connected, false);
 assert.equal(a.state.frames.size, 0);
 const noFrame = recordedEnvironment();
 const frozen = await measureExecution(() => { noFrame.state.executed = true; noFrame.state.now = 200; }, noFrame.env);
 assert.equal(frozen.sample.droppedFrames, 5);
 assert.equal(frozen.sample.longestTaskMs, 0);
 assert.ok(frozen.sample.extra.observedRafIntervalMs.unavailable);
 for (const options of [{observer: false, raf: false}, {observeError: true}, {drainError: true}]) {
  const b = recordedEnvironment(options);
  const output = await measureExecution(() => { b.state.executed = true; b.state.now = 101; b.state.heap = undefined; }, b.env);
  assert.ok(output.sample.longestTaskMs.unavailable);
  assert.ok(output.sample.heapBytes.unavailable);
  if (options.raf === false) {
   assert.ok(output.sample.droppedFrames.unavailable);
   assert.ok(output.sample.extra.observedRafCallbacks.unavailable);
  }
  assert.equal(b.state.connected, false);
  assert.equal(b.state.frames.size, 0);
 }
 const failed = recordedEnvironment();
 await assert.rejects(measureExecution(() => { failed.state.executed = true; throw new Error('Owner failed'); }, failed.env), /Owner failed/);
 assert.equal(failed.state.connected, false);
 assert.equal(failed.state.frames.size, 0);
}

const runnerSource = readFileSync(new URL('../bench/runner.js', import.meta.url), 'utf8');
function dispatcher({phase, failPrepare, failCleanup, adapterMissing = false} = {}) {
 const outputs = [], live = {captured: null, custody: null}, gate = deferred(), entered = deferred();
 const boundary = async name => { if (phase === name) { entered.resolve(); await gate.promise; } };
 const adapter = {
  async prepare(run, context) { live.captured = {id: run.id, fixture: run.fixture}; await boundary('prepare'); if (failPrepare) throw failPrepare; },
  async execute(run, context) { await boundary('execute'); return {details: {fixed: run.parameters}}; },
  async verify(run, value, context) { await boundary('verify'); if (!context.signal.aborted) live.custody = {id: run.id}; return live.custody; },
  async cleanup(context) { await boundary('cleanup'); live.captured = null; if (failCleanup) throw new Error('Retirement failed'); },
 };
 const parent = {}, session = {active: true, nonce: 'private-session', capture: {}};
 let listener;
 const world = {RapierBenchSession: session, RapierPhoneBenchCore: {BENCH_MANIFEST, DOCUMENT_FIXTURES, generateDocumentFixture,
  measureExecution: execute => measureExecution(execute, {performance: {now: () => 0}, setTimeout: fn => queueMicrotask(fn)})},
  RapierPhoneBenchAdapters: adapterMissing ? {} : {document: adapter, graphics: adapter},
  parent, AbortController, DOMException,
  addEventListener(type, callback) { if (type === 'message') listener = callback; },
 };
 world.globalThis = world;
 vm.runInContext(runnerSource, vm.createContext(world));
 const makePort = () => ({onmessage: null, start() {}, postMessage(data) { outputs.push(clone(data)); }});
 const port = makePort();
 const connect = (source = parent, nonce = session.nonce, target = port) => listener({source, data: {type: 'rapier-bench-connect', nonce}, ports: [target]});
 const send = (data, target = port) => target.onmessage?.({data: {nonce: session.nonce, requestId: 1, type: 'run', runId: BENCH_MANIFEST.runs[0].id, ...data}});
 return {world, session, parent, outputs, live, gate, entered, connect, send, port, makePort};
}
async function dispatcherAuthority() {
 const guarded = dispatcher();
 guarded.connect({}); await guarded.send();
 assert.deepEqual(guarded.outputs, []);
 guarded.connect(guarded.parent, 'forged-session'); await guarded.send();
 assert.deepEqual(guarded.outputs, []);
 guarded.connect();
 await guarded.send({nonce: 'forged-session'});
 assert.deepEqual(guarded.outputs, []);
 await guarded.send({runId: 'arbitrary-operation'});
 assert.equal(guarded.outputs.at(-1).error.code, 'BENCH_UNKNOWN_RUN');
 await guarded.send({requestId: 2, runId: 'start.cold'});
 assert.equal(guarded.outputs.at(-1).error.code, 'BENCH_UNKNOWN_RUN');
 await guarded.send({requestId: 3, parameters: {fixture: 'untrusted-input'}});
 const response = guarded.outputs.at(-1);
 assert.equal(response.type, 'result');
 assert.deepEqual(response.result.sample.details.fixed, BENCH_MANIFEST.runs[0].parameters);
 assert.equal(guarded.live.captured, null);
 assert.equal(guarded.session.signal, null);
 const retained = clone(guarded.outputs);
 await guarded.send({requestId: 3});
 assert.deepEqual(guarded.outputs, retained);
 const foreign = guarded.makePort(); guarded.connect(guarded.parent, guarded.session.nonce, foreign);
 await guarded.send({requestId: 4}, foreign);
 assert.deepEqual(guarded.outputs, retained);
 for (const setup of [{adapterMissing: true}, {failPrepare: Object.assign(new Error('No device'), {code: 'BENCH_UNSUPPORTED'})}, {failCleanup: true}]) {
  const d = dispatcher(setup); d.connect(); await d.send();
  assert.equal(d.outputs.at(-1).type, 'error');
  assert.equal(d.outputs.at(-1).error.code, setup.failCleanup ? 'BENCH_CLEANUP_FAILED' : 'BENCH_UNSUPPORTED');
  assert.equal(d.live.captured, null);
  assert.ok(d.session.signal == null);
 }
 for (const phase of ['prepare', 'execute', 'verify', 'cleanup']) {
  const d = dispatcher({phase}); d.connect(); const pending = d.send(); await d.entered.promise;
  await d.send({type: 'stop'}); d.gate.resolve(); await pending;
  assert.deepEqual(d.outputs, []);
  assert.equal(d.live.captured, null);
  assert.ok(d.session.signal == null);
  if (phase !== 'cleanup') assert.equal(d.live.custody, null);
  await d.send({requestId: 2});
  assert.deepEqual(d.outputs, []);
 }
 const stale = dispatcher({phase: 'execute'}); stale.connect(); const pending = stale.send(); await stale.entered.promise;
 stale.world.RapierBenchSession = {active: true, nonce: 'replacement-session', signal: 'new-owner'};
 stale.gate.resolve(); await pending;
 assert.deepEqual(stale.outputs, []);
 assert.equal(stale.live.custody, null);
 assert.equal(stale.world.RapierBenchSession.signal, 'new-owner');
 const busy = dispatcher({phase: 'prepare'}); busy.connect(); const active = busy.send(); await busy.entered.promise;
 await busy.send({requestId: 2});
 assert.equal(busy.outputs.at(-1).error.code, 'BENCH_BUSY');
 busy.gate.resolve(); await active;
 assert.equal(busy.outputs.at(-1).type, 'result');
 assert.equal(busy.outputs.at(-1).requestId, 1);
}
export async function checkPhoneBenchExecution() {
 await startupRecords();
 await meterRecords();
 await dispatcherAuthority();
 return {measurementRecordCustody: true, fixedOperationAuthority: true, stoppedSessionsRetired: true};
}
