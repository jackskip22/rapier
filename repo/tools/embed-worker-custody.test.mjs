// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const page = process.env.EMBED_PAGE || join(ROOT, 'embed.html');
const worker = process.env.EMBED_WORKER || join(ROOT, 'embed-sw.js');

test('embed.html registers its worker with a scope under /embed', () => {
	const calls = [...readFileSync(page, 'utf8').matchAll(/serviceWorker\.register\(([^)]*)\)/g)].map(match => match[1]);
	assert.equal(calls.length, 1, 'one registration');
	const scope = /scope:\s*['"]([^'"]+)['"]/.exec(calls[0])?.[1];
	assert.ok(scope, 'the registration names a scope: ' + calls[0]);
	assert.equal(new URL(scope, 'https://rapier.website/embed').pathname, '/embed', 'the scope resolves to /embed');
});

test('activating the embed worker deletes only its own older caches', async () => {
	const names = new Set([
		'rapier-shell:https://rapier.website/:0123456789abcdef0123456789abcdef', 'rapier-pages:https://rapier.website/:v1',
		'rapier-share:https://rapier.website/:v1', 'someone-else', 'rapier-embed-try-v0',
	]);
	const listeners = {};
	const caches = {
		keys: async () => [...names],
		delete: async name => names.delete(name),
		open: async name => { names.add(name); return {add: async () => {}, put: async () => {}, match: async () => undefined}; },
	};
	const self = {addEventListener: (type, fn) => { listeners[type] = fn; }, skipWaiting: async () => {}, clients: {claim: async () => {}}, location: new URL('https://rapier.website/embed-sw.js')};
	vm.runInNewContext(readFileSync(worker, 'utf8'), {self, caches, Request: class { constructor(url) { this.url = url; } }, URL, Response, fetch: async () => { throw new Error('offline'); }});
	let done; listeners.install({waitUntil: promise => { done = promise; }}); await done;
	listeners.activate({waitUntil: promise => { done = promise; }}); await done;
	for (const kept of ['rapier-shell:https://rapier.website/:0123456789abcdef0123456789abcdef', 'rapier-pages:https://rapier.website/:v1', 'rapier-share:https://rapier.website/:v1', 'someone-else'])
		assert.ok(names.has(kept), 'kept ' + kept);
	assert.ok(!names.has('rapier-embed-try-v0'), 'its own older cache goes');
	assert.ok([...names].some(name => name.startsWith('rapier-embed-try-')), 'its current cache stays');
});
