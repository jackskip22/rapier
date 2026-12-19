// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {FAMILY_PRODUCTS, nativeProduct} from '../family/products.mjs';
import {PRO_STATES, PRO_OWNERSHIPS, PRO_RECEIPT_KEYS, createProState, reduceProState,
	proStateUnlocked, proStateWaits, canActProState, beginProAction, proStateSource} from '../family/pro-state.mjs';

const target = nativeProduct('windows', 'rapier');
const initial = () => createProState(target.app, target.product);
const receipt = (revision, state = 'locked', ownership = 'absent', other = {}) =>
	({app: target.app, product: target.product, revision, state, ownership, message: '', ...other});

test('receipts bind app, product and increasing native revision, with exactly six data fields', () => {
	let state = initial();
	assert.equal(proStateUnlocked(state), false);
	state = reduceProState(state, receipt(0));
	assert.deepEqual(Object.keys(state), PRO_RECEIPT_KEYS);
	assert.ok(Object.isFrozen(state));
	state = reduceProState(state, receipt(1, 'unlocked', 'owned', {message: 'confirmed'}));
	assert.equal(proStateUnlocked(state), true);
	for (const revision of [0, 1]) assert.equal(reduceProState(state, receipt(revision)), state);
	for (const row of FAMILY_PRODUCTS.filter(row => row.platform === 'windows' && row.app !== target.app))
		assert.equal(reduceProState(state, receipt(2, 'locked', 'absent', {app: row.app, product: row.purchase.id})), state);
	assert.equal(reduceProState(state, receipt(2, 'locked', 'absent', {product: target.product + '-other'})), state);
});

test('invalid and transient input cannot throw, revoke, or consume a valid revision', () => {
	const owned = reduceProState(initial(), receipt(1, 'unlocked', 'owned'));
	const getter = {...receipt(2)};
	Object.defineProperty(getter, 'ownership', {get() { throw new Error('getter'); }});
	const revoked = Proxy.revocable({}, {}); revoked.revoke();
	for (const value of [null, undefined, false, '', 12, [], {}, {state: 'unlocked'},
		{...receipt(2), price: 'localized'}, {...receipt(2), [Symbol('extra')]: true}, getter, revoked.proxy,
		receipt(-1), receipt(1.5), receipt(NaN), receipt(Infinity), receipt(Number.MAX_SAFE_INTEGER + 1),
		receipt(2, 'unknown'), receipt(2, 'locked', 'unknown-value'), receipt(2, 'unlocked', 'unknown'),
		receipt(2, 'locked', 'owned'), receipt(2, 'purchasing', 'owned'), receipt(2, 'pending', 'owned'),
		receipt(2, 'unavailable', 'owned'), receipt(2, 'locked', 'absent', {message: null})])
		assert.equal(reduceProState(owned, value), owned);
	assert.equal(reduceProState(owned, receipt(2)).ownership, 'absent');
});

test('only explicit authoritative absence revokes a confirmed grant', () => {
	const owned = reduceProState(initial(), receipt(1, 'unlocked', 'owned'));
	for (const state of PRO_STATES.filter(value => value !== 'unlocked')) {
		const kept = reduceProState(owned, receipt(2, state, 'unknown'));
		assert.equal(kept.ownership, 'owned');
		assert.equal(kept.state, state === 'checking' ? 'checking' : 'unlocked');
		assert.equal(kept.revision, 2);
	}
	const absent = reduceProState(owned, receipt(2));
	assert.equal(proStateUnlocked(absent), false);
	assert.equal(reduceProState(absent, receipt(1, 'unlocked', 'owned')), absent, 'stale grants cannot resurrect ownership');
	assert.equal(reduceProState(absent, receipt(3, 'unlocked', 'owned')).ownership, 'owned', 'a later account grant may restore');
});

test('pending survives restart receipts and offline uncertainty until purchased or canceled', () => {
	const pending = reduceProState(initial(), receipt(0, 'pending', 'unknown'));
	assert.equal(canActProState(pending, 'purchase'), false);
	for (const phase of ['checking', 'locked', 'unavailable']) {
		const offline = reduceProState(pending, receipt(1, phase, 'unknown'));
		assert.equal(offline.state, 'pending');
		assert.equal(proStateUnlocked(offline), false);
		assert.equal(canActProState(offline, 'purchase'), false);
	}
	for (const action of ['refresh', 'restore']) {
		assert.equal(canActProState(pending, action), true, 'a native read can settle pending');
		assert.equal(beginProAction(pending, action).state, 'pending');
	}
	assert.equal(reduceProState(pending, receipt(2, 'unlocked', 'owned')).state, 'unlocked');
	assert.equal(reduceProState(pending, receipt(2)).state, 'locked');
});

test('named states and actions admit no duplicate checkout while preserving owned access during checking', () => {
	for (const state of PRO_STATES) for (const ownership of PRO_OWNERSHIPS) {
		const current = {...initial(), state, ownership};
		assert.equal(proStateUnlocked(current), ownership === 'owned');
		assert.equal(proStateWaits(current), ['checking', 'purchasing', 'pending'].includes(state));
		for (const action of ['purchase', 'restore', 'refresh', 'other']) {
			const expected = action !== 'other' && !['checking', 'purchasing'].includes(state) &&
				(action !== 'purchase' || ownership !== 'owned' && state !== 'pending');
			assert.equal(canActProState(current, action), expected, state + '/' + ownership + '/' + action);
			const next = beginProAction(current, action);
			assert.equal(next.ownership, current.ownership);
			assert.equal(next.revision, current.revision);
			if (!expected) assert.equal(next, current);
		}
	}
});

test('every receipt transition is decided by evidence rather than a throwing state graph', () => {
	for (const from of PRO_STATES) for (const to of PRO_STATES) {
		const previous = {...initial(), state: from, revision: 0, ownership: from === 'unlocked' ? 'owned' : 'unknown'};
		const next = reduceProState(previous, receipt(1, to, to === 'unlocked' ? 'owned' : 'absent'));
		assert.equal(next.state, to, from + ' -> ' + to);
	}
});

test('the exact reducer injected into packaged pages follows the module contract', () => {
	const scope = vm.createContext({}); vm.runInContext(proStateSource(), scope);
	const api = scope.RapierPro;
	let module = initial(), page = api.createProState(target.app, target.product);
	for (const value of [receipt(0, 'pending', 'unknown'), null, receipt(1, 'unavailable', 'unknown'),
		receipt(2, 'unlocked', 'owned'), receipt(1), receipt(3, 'checking', 'owned'), receipt(4)]) {
		module = reduceProState(module, value); page = api.reduceProState(page, value);
		assert.deepEqual(JSON.parse(JSON.stringify(page)), module);
	}
});
