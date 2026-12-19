// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../workspace/sync-sqlite-worker.mjs', import.meta.url), 'utf8')
	.replace(/^import .*$/m, 'class DurableObject {}').replace(/^export default /m, 'const worker = ').replace(/^export /gm, '');
const {filePath} = vm.runInNewContext(source + '\n;({filePath})', {Response, TextEncoder, TextDecoder, URL, crypto});

const refused = path => { try { filePath(path); return null; } catch (error) { return error.status; } };

const at = name => 'Rapier Notes/' + name;

test('the Worker keeps a root .rapier-settings.json and the two it already kept', () => {
	for (const name of ['.rapier-settings.json', '.rapier-cards.json', '.rapier-sync', '.rapier-a1-b2.json', 'Note.md', 'attachments/pic.png']) assert.equal(refused(at(name)), null, name);
});

test('the Worker still refuses every other dotfile with 400', () => {
	for (const name of ['.rapier-x/evil', '.env', '.rapier-Settings.json', '.rapier-.json', '.rapier-settings.txt', '.rapier-set tings.json',
		'notes/.rapier-settings.json', '.rapier/evil.json', '.git/config', '.rapier-a_b.json']) assert.equal(refused(at(name)), 400, name);
});

const account = '1234567890abcdef1234567890abcdef';
function authorizing(answer) {
	let clock = 1_000_000, calls = 0;
	const fakeDate = Object.assign(function Date(...args) { return new globalThis.Date(...args); }, {now: () => clock});
	const fetchStub = async () => { calls++; return answer(); };
	const code = readFileSync(new URL('../workspace/sync-sqlite-worker.mjs', import.meta.url), 'utf8')
		.replace(/^import .*$/m, 'class DurableObject {}').replace(/^export default /m, 'const worker = ').replace(/^export /gm, '');
	const {authorize} = vm.runInNewContext(code + '\n;({authorize})', {Response, TextEncoder, TextDecoder, URL, crypto, AbortController,
		Date: fakeDate, fetch: fetchStub, setTimeout, clearTimeout});
	const env = {RAPIER_ACCOUNT_ID: account, RAPIER_SYNC_WORKER_VERSION: '4', FILES: {idFromName: () => ({toString: () => 'sync-id'})}};
	const request = new Request('https://rapier-sync.test.workers.dev/workspace/files', {headers: {Authorization: 'Bearer token-1'}});
	return {ask: () => authorize(request, env).then(() => null, error => error), get calls() { return calls; }, tick: ms => { clock += ms; }};
}

test('a 429 from api.cloudflare.com is waited out: nothing is asked again until Retry-After has passed', async () => {
	const world = authorizing(() => new Response('{}', {status: 429, headers: {'Retry-After': '120'}}));
	const first = await world.ask();
	assert.equal(first?.status, 503);
	const asked = world.calls;
	assert.ok(asked > 0);
	for (const wait of [1_000, 30_000, 60_000]) { world.tick(wait); const again = await world.ask(); assert.equal(again?.status, 503); assert.equal(again?.retryAfter > 0, true); }
	assert.equal(world.calls, asked, 'no request reaches api.cloudflare.com while it is limiting');
	world.tick(60_000);
	await world.ask();
	assert.ok(world.calls > asked, 'asked again once Retry-After has passed');
});
