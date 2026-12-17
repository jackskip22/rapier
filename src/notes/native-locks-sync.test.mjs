// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createNativeNotesLocks} from './native-store.mjs';

test('the Sync run lock is granted in the Web Locks form without asking the native lease', async () => {
	const calls = [];
	const locks = createNativeNotesLocks({call: async (op, args) => { calls.push(op); return {acquired: true}; }, webLocks: null});
	const value = await locks.request('rapier-notes-sync:notes', () => 'ran');
	assert.equal(value, 'ran');
	assert.deepEqual(calls, [], 'the page-only run lock never reaches the native lease');
});

test('two Sync runs on one page never overlap', async () => {
	const locks = createNativeNotesLocks({call: async () => ({acquired: true}), webLocks: null});
	const order = [];
	let release;
	const first = locks.request('rapier-notes-sync:notes', async () => { order.push('first in'); await new Promise(done => { release = done; }); order.push('first out'); });
	const second = locks.request('rapier-notes-sync:notes', async () => { order.push('second in'); });
	await new Promise(done => setTimeout(done, 10));
	assert.deepEqual(order, ['first in'], 'the second run waits for the first');
	release();
	await Promise.all([first, second]);
	assert.deepEqual(order, ['first in', 'first out', 'second in']);
});

test('the page Web Locks, where the WebView has them, hold the Sync run lock', async () => {
	const seen = [];
	const webLocks = {request: (name, options, run) => { seen.push(name); return run({name}); }};
	const locks = createNativeNotesLocks({call: async () => { throw new Error('native lease asked'); }, webLocks});
	assert.equal(await locks.request('rapier-notes-sync:notes', () => 7), 7);
	assert.deepEqual(seen, ['rapier-notes-sync:notes']);
});

test('the Notes owner lease is still native and still refuses unknown names', async () => {
	const calls = [];
	const locks = createNativeNotesLocks({call: async (op, args) => { calls.push([op, args.name]); return {acquired: true}; }, webLocks: null, token: () => 'id'});
	assert.equal(await locks.request('rapier-notes:notes', {mode: 'exclusive'}, () => 'owned'), 'owned');
	assert.deepEqual(calls[0], ['notes.store.lock.acquire', 'rapier-notes:notes']);
	await assert.rejects(locks.request('rapier-notes-other:notes', {mode: 'exclusive'}, () => 0), /Unknown native Notes lock/);
});
