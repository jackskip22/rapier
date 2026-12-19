// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {signingHandOver, handSigningLinkToApps, dropSigningLinkFromApps} from '../signature/hand-over.mjs';

const link = {id: 'abcdefgh12345678', provider: 'icloud', senderToken: 'token-123456', filename: 'Lease.pdf', expiresAt: 1_800_000_000_000.7};

test('only what a status read needs goes to Rapier Sync', () => {
	assert.deepEqual(signingHandOver(link), {id: 'abcdefgh12345678', provider: 'icloud', origin: 'https://rapier.website', statusToken: 'token-123456', filename: 'Lease.pdf', expiresAt: 1_800_000_000_000});
	assert.equal(signingHandOver({...link, provider: 'cloudflare', workerOrigin: 'https://w.example.workers.dev/'}).origin, 'https://w.example.workers.dev');
	assert.equal(signingHandOver({...link, provider: 'cloudflare', workerOrigin: 'http://w.example'}), null);
	assert.equal(signingHandOver({...link, provider: 'dropbox'}), null);
	assert.equal(signingHandOver({...link, senderToken: ''}), null);
	assert.equal(signingHandOver({...link, expiresAt: 0}), null);
	assert.ok(!Object.keys(signingHandOver({...link, key: 'secret-key'})).includes('key'));
});

test('a page without Rapier Sync hands nothing and says so', async () => {
	assert.equal(await handSigningLinkToApps(link, {}), false);
	assert.equal(await dropSigningLinkFromApps(link.id, {host: {}}), false);
});

test('the hand-over names the two sync verbs and survives a refusal', async () => {
	const calls = [];
	const platform = {host: {syncTransport: async (operation, args) => { calls.push([operation, args]); }}};
	assert.equal(await handSigningLinkToApps(link, platform), true);
	assert.equal(await dropSigningLinkFromApps(link.id, platform), true);
	assert.deepEqual(calls.map(c => c[0]), ['signing.put', 'signing.remove']);
	assert.deepEqual(calls[1][1], {id: link.id});
	const refusing = {host: {syncTransport: async () => { throw new Error('PRO_REQUIRED'); }}};
	assert.equal(await handSigningLinkToApps(link, refusing), false);
});
