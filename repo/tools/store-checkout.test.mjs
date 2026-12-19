// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test as nodeTest} from 'node:test';
import vm from 'node:vm';
import {nativeProduct, pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {declarations} from './check-satellite-support.mjs';

const read = path => readFileSync(process.env.RAPIER_CHECKOUT_SOURCE
  ? join(process.env.RAPIER_CHECKOUT_SOURCE, path) : new URL('../' + path, import.meta.url), 'utf8');
const platformSource = read('shell/platform.js'), converterSource = read('windows/converter/host.js');
const test = (name, run) => nodeTest(name, {timeout: 2000}, run);
const turn = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
};
function receipts(platform, app) {
  const product = nativeProduct(platform === 'native' ? 'android' : platform, app || 'rapier');
  let revision = 0;
  return (owned = false, message = '', fields = {}) => ({app: product.app, product: product.product,
    revision: ++revision, state: owned ? 'unlocked' : 'locked', ownership: owned ? 'owned' : 'absent', message, ...fields});
}

function platformHost(id, app = '') {
  const calls = [], gates = [], events = [], receipt = receipts(id, app);
  const context = vm.createContext({hasNative: true, navigator: {}, RapierPro, RapierProducts: pageProducts(),
    __RAPIER_NATIVE_PLATFORM_ID: id, __RAPIER_NATIVE_APP: app,
    RapierAdultGate: {check() { const gate = deferred(); gates.push(gate); return gate.promise; }},
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    dispatchEvent(event) { events.push(event); },
    _nativeHostCall(operation, args) { const reply = deferred(); calls.push({operation, args, ...reply}); return reply.promise; },
  });
  context.window = context;
  const names = ['_nativePlatformId', '_nativeAppId', '_nativeStoreRapier', '_nativeStoreWatercolor', '_nativeHostRuntime', '_nativeIntakeRuntime',
    '_defaultProState', platformSource.includes('function _nativeProProduct(') ? '_nativeProProduct' : '_lockedProState',
    '_nativeAdultGate', '_nativeProAuthority', '_normalizeProState', '_currentProState', '_emitPro', '_callPro',
    '_nativeCapability', '_nativeHostEvent', '_applyNativeHostState', '_createNativePlatform', '_createPlatformPort'];
  vm.runInContext(declarations(platformSource, names) + '\n' +
    'globalThis.port = _createPlatformPort(_createNativePlatform()); globalThis.hostState = _nativeHostRuntime.state; ' +
    'globalThis.hostEvent = _nativeHostEvent; globalThis.applyState = _applyNativeHostState;', context);
  context.hostEvent('pro.changed', receipt());
  return {port: context.port, state: context.hostState, event: context.hostEvent, applyState: context.applyState, calls, gates, events, receipt,
    publish(...args) { const value = receipt(...args); context.hostEvent('pro.changed', value); return value; },
    finish() { for (const gate of gates) gate.resolve(false); for (const call of calls) call.resolve(receipt()); }};
}

for (const app of ['rapier', 'watercolor']) for (const success of [true, false])
  test(app + ': held purchase admits one checkout through Buy, Restore and refresh, ' + (success ? 'success' : 'canceled'), async t => {
    const host = platformHost('windows', app); t.after(() => host.finish());
    const first = host.port.pro.purchase(); await turn();
    const blocked = [host.port.pro.purchase(), host.port.pro.restore(), host.port.pro.refresh()]; await turn();
    assert.deepEqual(host.calls.map(row => row.operation), ['pro.purchase']);
    for (const state of await Promise.all(blocked)) assert.equal(state.state, 'purchasing', 'ignored actions retain the held action');
    host.publish();
    assert.equal(host.events.at(-1).detail.state, 'purchasing', 'a progress event retains the held page action');
    host.calls[0].resolve(host.receipt(success, success ? 'confirmed' : 'canceled'));
    const result = await first;
    assert.equal(RapierPro.proStateUnlocked(result), success);
    assert.equal(result.message, success ? 'confirmed' : 'canceled');
    assert.equal(result.state, success ? 'unlocked' : 'locked');
    assert.equal(RapierPro.proStateUnlocked(host.port.pro.state()), success);
    assert.equal(host.events.at(-1).detail.state, result.state, 'completion publishes the settled receipt');
    assert.deepEqual(Object.keys(result).sort(), [...RapierPro.PRO_RECEIPT_KEYS].sort());
    const restored = host.port.pro.restore(); await turn();
    assert.equal(host.calls.length, 2, 'completion releases the action');
    host.calls[1].resolve(host.receipt(success)); await restored;
  });

test('the action is acquired before Android adult approval and cancel releases it', async t => {
  const host = platformHost('android'); t.after(() => host.finish());
  const first = host.port.pro.purchase(); await turn();
  const blocked = [host.port.pro.purchase(), host.port.pro.restore(), host.port.pro.refresh()]; await turn();
  assert.equal(host.gates.length, 1, 'a second Buy must not start a second adult gate');
  assert.equal(host.calls.length, 0, 'Restore and refresh must not overtake adult approval');
  assert.equal(host.port.pro.state().state, 'purchasing');
  for (const state of await Promise.all(blocked)) assert.equal(state.state, 'purchasing');
  host.gates[0].resolve(false);
  const canceled = await first;
  assert.equal(canceled.state, 'locked');
  assert.equal(host.events.at(-1).detail.state, 'locked', 'adult cancel publishes the settled state');
  const second = host.port.pro.purchase(); await turn();
  assert.equal(host.gates.length, 2, 'cancel releases the action');
  host.gates[1].resolve(true); await turn();
  assert.equal(host.calls.length, 1); host.calls[0].resolve(host.receipt(true));
  assert.equal(RapierPro.proStateUnlocked(await second), true);
});

test('a failed host call releases the action without deleting a held grant', async t => {
  const host = platformHost('windows', 'rapier'); t.after(() => host.finish());
  host.publish(true, 'confirmed');
  const first = host.port.pro.restore(); first.catch(() => {}); await turn();
  const blocked = host.port.pro.purchase(); await turn();
  assert.equal(host.calls.length, 1);
  assert.equal(host.port.pro.state().ownership, 'owned', 'checking keeps native-owned access');
  const failed = assert.rejects(first, /offline/);
  host.calls[0].reject(new Error('offline')); await failed; await blocked;
  assert.equal(RapierPro.proStateUnlocked(host.port.pro.state()), true);
  assert.equal(host.port.pro.state().message, 'confirmed');
  assert.equal(host.events.at(-1).detail.state, 'unlocked', 'failure settles without dropping the held grant');
  const retry = host.port.pro.restore(); await turn();
  assert.equal(host.calls.length, 2); host.calls[1].resolve(host.receipt(true)); await retry;
});

test('native checking blocks another action until its newer terminal receipt', async t => {
  const host = platformHost('windows', 'watercolor'); t.after(() => host.finish());
  host.publish(false, '', {state: 'checking'});
  const blocked = ['purchase', 'restore', 'refresh'].map(method => host.port.pro[method]()); await turn();
  assert.equal(host.calls.length, 0);
  for (const state of await Promise.all(blocked)) assert.equal(state.state, 'checking');
  host.publish();
  const next = host.port.pro.restore(); await turn();
  assert.equal(host.calls.length, 1); host.calls[0].resolve(host.receipt()); await next;
});

test('an owned or Play pending purchase never opens another checkout; pending can be refreshed', async t => {
  const host = platformHost('android'); t.after(() => host.finish());
  for (const fields of [{state: 'unlocked', ownership: 'owned'}, {state: 'pending', ownership: 'absent'}]) {
    host.publish(false, '', fields);
    const answer = host.port.pro.purchase(); await turn();
    assert.equal(host.gates.length, 0); assert.equal(host.calls.length, 0);
    await answer;
  }
  const first = host.port.pro.refresh(); await turn();
  assert.equal(host.calls.length, 1, 'pending must be able to learn about settlement');
  await host.port.pro.restore(); assert.equal(host.calls.length, 1, 'the pending query is still serialized');
  host.calls[0].resolve(host.receipt(true)); await first;
  assert.equal(RapierPro.proStateUnlocked(host.port.pro.state()), true);
});

test('invalid, stale and mismatched replies or events preserve the retained grant and revision', async t => {
  const host = platformHost('windows', 'rapier'); t.after(() => host.finish());
  const grant = host.publish(true, 'confirmed');
  for (const invalid of [null, {}, {...grant, revision: grant.revision - 1},
    {...grant, revision: grant.revision + 1, app: 'watercolor'},
    {...grant, revision: grant.revision + 1, product: 'another-product'},
    {...grant, revision: grant.revision + 1, available: true},
    {...grant, revision: grant.revision + 1, ownership: 'absent'}]) {
    host.event('pro.changed', invalid);
    assert.equal(host.port.pro.state().ownership, 'owned');
    assert.equal(host.port.pro.state().revision, grant.revision);
  }
  host.applyState({platformId: 'windows'});
  assert.equal(host.port.pro.state().ownership, 'owned', 'a platform snapshot with no receipt cannot revoke');
  const invalidReply = host.port.pro.restore(); await turn();
  host.calls[0].resolve(null); await invalidReply;
  assert.equal(host.port.pro.state().revision, grant.revision, 'an invalid call reply cannot erase the receipt');
  host.publish(false, 'offline', {state: 'unavailable', ownership: 'unknown'});
  assert.equal(host.port.pro.state().ownership, 'owned');
  host.publish(false, 'verified absence');
  assert.equal(host.port.pro.state().ownership, 'absent', 'only authoritative absence revokes');
});

test('an early native grant retains access while the matching checkout call is still held', async t => {
  const host = platformHost('windows', 'rapier'); t.after(() => host.finish());
  const first = host.port.pro.purchase(); await turn();
  const grant = host.publish(true);
  assert.equal(host.port.pro.state().state, 'checking');
  assert.equal(host.port.pro.state().ownership, 'owned');
  await host.port.pro.restore(); assert.equal(host.calls.length, 1);
  host.calls[0].resolve(grant); await first;
  assert.equal(host.port.pro.state().state, 'unlocked');
});

class Element {
  constructor() { this.children = []; this.handlers = new Map(); this.style = {}; this.classList = {add() {}, remove() {}}; }
  append(...children) { this.children.push(...children); }
  setAttribute() {}
  focus() {}
  addEventListener(type, handler) { this.handlers.set(type, handler); }
  press() { this.handlers.get('click')?.({target: this}); }
}
function converterHost() {
  const calls = [], receipt = receipts('windows', 'converter'); let receive, serial = 0, throws = false;
  const context = vm.createContext({RapierProducts: pageProducts(), RapierPro,
    crypto: {randomUUID: () => 'checkout-' + ++serial},
    document: {body: new Element(), createElement: () => new Element()},
    native: {addEventListener(type, handler) { if (type === 'message') receive = handler; },
      postMessage(value) { if (throws) throw new Error('closed host'); calls.push({...value}); }},
    archivePaint() {}, archiveRun() {}, archiveHalt() {}, archiveEstimate() {},
  });
  const proStart = converterSource.indexOf('\n\tconst PRO = '), proEnd = converterSource.indexOf('\n\tconst going = ', proStart);
  const goingLine = converterSource.slice(proEnd + 1, converterSource.indexOf('\n', proEnd + 1));
  assert.ok(proStart >= 0 && proEnd > proStart, 'the converter owns one Pro sheet');
  const messageStart = converterSource.indexOf("\tnative.addEventListener('message',");
  const messageEnd = converterSource.indexOf('\n\t// The view stands', messageStart);
  assert.ok(messageStart >= 0 && messageEnd > messageStart);
  vm.runInContext(declarations(converterSource, ['archive', 'el', 'button', 'send', 'archiveState']) + '\n' + goingLine + '\n' +
    converterSource.slice(proStart, proEnd) + '\n' + converterSource.slice(messageStart, messageEnd) + '\n' +
    'globalThis.sheet = proSheet; globalThis.proState = pro; globalThis.archiveData = archive;', context);
  const snapshot = (value = {}) => receive({data: {op: 'archive', state: 'idle', samples: [], ...value}});
  snapshot({pro: receipt()}); context.sheet('archive');
  return {calls, pro: context.proState, state: context.archiveData, sheet: context.sheet, snapshot, receipt,
    publish(owned = false, message = '', fields = {}) { const pro = receipt(owned, message, fields); snapshot({pro}); return pro; },
    done: request => receive({data: {op: 'archive.storeDone', request}}), failSend: value => { throws = value; }};
}

for (const success of [true, false]) test('converter: one checkout survives reopen and progress until its receipt, ' + (success ? 'success' : 'failure'), () => {
  const host = converterHost();
  host.pro.parts.buy.press(); host.pro.parts.buy.press(); host.pro.parts.redeem.press();
  assert.equal(host.calls.length, 1, 'button handlers must refuse duplicates themselves');
  const first = host.calls[0]; assert.equal(first.op, 'archive.buy');
  assert.equal(typeof first.request, 'string'); assert.ok(first.request.length <= 160 && first.request.length > 0);
  host.sheet('archive'); host.pro.parts.redeem.press();
  host.snapshot(); host.pro.parts.buy.press();
  host.publish(false, '', {state: 'checking'}); host.pro.parts.redeem.press();
  host.done('another-request'); host.pro.parts.buy.press();
  assert.equal(host.calls.length, 1, 'reopen, progress, and unrelated completion must retain the action');
  host.publish(success); host.pro.parts.redeem.press();
  assert.equal(host.calls.length, 1, 'the matching completion receipt releases the action');
  host.done(first.request); host.pro.parts.redeem.press();
  if (success) {
    assert.equal(host.calls.length, 1, 'owned Archive never asks for another checkout');
    assert.equal(host.pro.receipt?.ownership, 'owned');
  } else {
    assert.equal(host.calls.length, 2, 'failure permits a new Restore Purchase');
    assert.equal(host.calls[1].op, 'archive.redeemPage'); assert.notEqual(host.calls[1].request, first.request);
    host.done(first.request); host.pro.parts.buy.press();
    assert.equal(host.calls.length, 2, 'an old completion cannot finish a later action');
    host.done(host.calls[1].request);
  }
});

test('converter: a native action in another window blocks both controls', () => {
  const host = converterHost(); host.publish(false, '', {state: 'checking'});
  host.pro.parts.buy.press(); host.pro.parts.redeem.press(); assert.equal(host.calls.length, 0);
  host.publish(); host.pro.parts.redeem.press(); assert.equal(host.calls.length, 1);
});

test('converter: a failed send releases the page action for retry', () => {
  const host = converterHost(); host.failSend(true);
  assert.doesNotThrow(() => host.pro.parts.buy.press());
  host.failSend(false); host.pro.parts.redeem.press();
  assert.equal(host.calls.length, 1); assert.equal(host.calls[0].op, 'archive.redeemPage');
});

test('converter: only a valid newer matching receipt changes native ownership', () => {
  const host = converterHost(), grant = host.publish(true, 'confirmed');
  assert.equal(host.pro.receipt?.ownership, 'owned');
  for (const pro of [null, {}, {...grant, revision: grant.revision - 1},
    {...grant, revision: grant.revision + 1, app: 'rapier'},
    {...grant, revision: grant.revision + 1, product: 'another-product'},
    {...grant, revision: grant.revision + 1, unlocked: true}]) {
    host.snapshot({pro}); assert.equal(host.pro.receipt.ownership, 'owned');
    assert.equal(host.pro.receipt.revision, grant.revision);
  }
  host.publish(false, 'offline', {state: 'unavailable', ownership: 'unknown'});
  assert.equal(host.pro.receipt.ownership, 'owned');
  host.publish(false, 'verified absence');
  assert.equal(host.pro.receipt.ownership, 'absent');
  host.pro.parts.redeem.press(); assert.equal(host.calls.length, 1);
});
