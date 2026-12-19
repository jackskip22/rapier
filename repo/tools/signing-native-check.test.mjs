// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handPendingToHost, hostEntries} from '../signature/native-check.mjs';

const link = (id, extra = {}) => ({id, senderToken: 'token-' + id, key: 'k', filename: id + '.pdf', expiresAt: 2e12, ...extra});

test('a link made anywhere reaches the host with the origin its status is read from', async () => {
	const kept = [];
	await handPendingToHost({
		targets: {icloud: {a: 1}, onedrive: {b: 1}, cloudflare: {c: 1}},
		lists: {
			icloud: async () => [link('apple')],
			onedrive: async () => [link('ms')],
			cloudflare: async () => [link('cf', {workerOrigin: 'https://sender.example.org/'})],
		},
		keep: async entries => { kept.push(...entries); return {count: entries.length}; },
	});
	assert.deepEqual(kept.map(entry => [entry.id, entry.origin]), [['apple', 'https://rapier.website'], ['ms', 'https://rapier.website'], ['cf', 'https://sender.example.org']]);
	assert.deepEqual(Object.keys(kept[0]).sort(), ['expiresAt', 'filename', 'id', 'origin', 'senderToken']);
});

test('nothing is handed over when nobody is signed in, and a failed listing leaves the host list as it was', async () => {
	let calls = 0;
	const keep = async () => { calls += 1; };
	assert.equal(await handPendingToHost({targets: {icloud: null, onedrive: null, cloudflare: null}, lists: {}, keep}), null);
	assert.equal(await handPendingToHost({
		targets: {icloud: {a: 1}, onedrive: {b: 1}},
		lists: {icloud: async () => [link('apple')], onedrive: async () => { throw new Error('offline'); }},
		keep,
	}), null);
	assert.equal(calls, 0);
});

test('a sender who is signed in with no open links empties the host list, and at most 20 are sent', async () => {
	const sent = [];
	const keep = async entries => { sent.push(entries.length); };
	await handPendingToHost({targets: {icloud: {a: 1}}, lists: {icloud: async () => []}, keep});
	await handPendingToHost({targets: {icloud: {a: 1}}, lists: {icloud: async () => Array.from({length: 30}, (_, i) => link('id' + i))}, keep});
	assert.deepEqual(sent, [0, 20]);
	assert.equal(await handPendingToHost({targets: {icloud: {a: 1}}, lists: {icloud: async () => []}}), null);
	assert.deepEqual(hostEntries({provider: 'cloudflare', links: [link('x', {workerOrigin: 'https://w.example.org///'})]})[0].origin, 'https://w.example.org');
});
