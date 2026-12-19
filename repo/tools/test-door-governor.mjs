// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {meter, routeClass, personOf, takeDailyShare, GOVERNOR, DAILY_LIMIT_WORDS} from '../mcp/governor.mjs';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';
import {handleMcp} from '../mcp/worker.mjs';

const points = () => { const rows = []; return {rows, writeDataPoint: row => rows.push(row)}; };
function budget() {
	const counts = new Map(), calls = [];
	return {calls, idFromName: name => name, get: name => ({fetch: async request => {
		const body = await request.json(), {limit, peek} = body; calls.push(name);
		const count = counts.get(name) || 0, allowed = count < Math.min(limit, body.below ?? Infinity);
		if (peek) return Response.json({allowed, remaining: Math.max(0, limit - count), resetAt: Date.now() + 1000, peeked: true});
		if (allowed) counts.set(name, count + 1);
		return Response.json({allowed, remaining: Math.max(0, limit - count - (allowed ? 1 : 0)), resetAt: Date.now() + 1000});
	}})};
}

test('routes are classed without reading a body', () => {
	const at = (path, headers = {}) => routeClass(new Request('https://rapier.example' + path, {headers}));
	assert.deepEqual([at('/d/ws_x'), at('/editor/ws_x'), at('/live/abc/socket', {Upgrade: 'websocket'}), at('/oauth/token'), at('/authorize'),
		at('/.well-known/oauth-authorization-server'), at('/export/x'), at('/return/x'), at('/health'), at('/fonts.css')],
		['page', 'page-transport', 'socket', 'oauth', 'oauth', 'oauth', 'export', 'return', 'health', 'other']);
});

test('the meter writes counts only: class, door and a day-salted person hash', async () => {
	const env = {DOOR_METER: points()}, person = personOf({source: 'oauth', ownerId: 'owner_' + 'a'.repeat(43)});
	await meter(env, 'rpc:tools/call:edit', '/mcp', person);
	await meter(env, 'page');
	const [first, second] = env.DOOR_METER.rows;
	assert.deepEqual(first.blobs, ['rpc:tools/call:edit', '/mcp', 'owner']);
	assert.match(first.indexes[0], /^[0-9a-f]{24}$/);
	assert.ok(!JSON.stringify(first).includes('owner_'), 'no owner id travels');
	assert.deepEqual([second.blobs, second.indexes], [['page', '', ''], ['']]);
	await meter({}, 'page');
	await meter({DOOR_METER: {writeDataPoint() { throw new Error('full'); }}}, 'page');
});

test('the daily share is off unless DOOR_GOVERNOR is on', async () => {
	const BUDGET = budget();
	assert.equal(await takeDailyShare({BUDGET}, {key: 'owner:x', anonymous: false}), null);
	assert.equal(await takeDailyShare({BUDGET, DOOR_GOVERNOR: 'off'}, {key: 'owner:x', anonymous: false}), null);
	assert.equal(BUDGET.calls.length, 0, 'off spends no object request');
});

test('on: a person, an anonymous workspace and the whole Door each stop at their share, by name', async () => {
	const limits = {...GOVERNOR, personPerDay: 3, anonymousWorkspacePerDay: 2, doorPerDay: 160, doorSample: 16};
	const env = {DOOR_GOVERNOR: 'on', BUDGET: budget()}, never = () => 1, always = () => 0;
	const owner = {key: 'owner:x', anonymous: false}, workspace = {key: 'workspace:ws_y', anonymous: true};
	const now = Date.UTC(2026, 10, 2, 23, 0, 0);
	for (let at = 0; at < 3; at++) assert.equal(await takeDailyShare(env, owner, {limits, random: never, now}), null);
	const refused = await takeDailyShare(env, owner, {limits, random: never, now});
	assert.deepEqual(refused, {status: 429, code: 'DAILY_LIMIT', message: DAILY_LIMIT_WORDS, retryAfter: 3600});
	assert.match(DAILY_LIMIT_WORDS, /resets at 8 am AWST \(00:00 UTC\)\. Your document is safe in the editor/);
	assert.equal(await takeDailyShare(env, {key: 'owner:z', anonymous: false}, {limits, random: never}), null, 'another person keeps their share');
	for (let at = 0; at < 2; at++) assert.equal(await takeDailyShare(env, workspace, {limits, random: never}), null);
	assert.equal((await takeDailyShare(env, workspace, {limits, random: never}))?.code, 'DAILY_LIMIT', 'an anonymous workspace has the smaller share');
	const door = {DOOR_GOVERNOR: 'on', BUDGET: budget()}, fresh = n => ({key: 'owner:' + n, anonymous: false});
	for (let at = 0; at < 8; at++) assert.equal(await takeDailyShare(door, fresh(at), {limits, random: always}), null);
	assert.equal((await takeDailyShare(door, {key: 'workspace:new', anonymous: true}, {limits, random: always, creating: true}))?.code, 'DAILY_LIMIT', 'past 80% no new anonymous workspace');
	assert.equal(await takeDailyShare(door, fresh(9), {limits, random: always}), null, 'a known person still works past 80%');
	assert.equal(await takeDailyShare(door, fresh(10), {limits, random: always}), null, 'the refused create spent none of the Door\'s day');
	assert.equal((await takeDailyShare(door, fresh(11), {limits, random: always}))?.code, 'DAILY_LIMIT', 'past the Door\'s day, every new call');
	assert.equal(await takeDailyShare({DOOR_GOVERNOR: 'on', BUDGET: {idFromName: x => x, get: () => ({fetch: async () => new Response('', {status: 500})})}}, owner, {limits}), null);
});

test('the Door meters each request by route or method, and the default config leaves calls unlimited', async () => {
	const env = stubRuntime({DOOR_METER: points()});
	const opened = await call(env, 'open', {text: 'Metered.\n', filename: 'meter.md'});
	assert.ok(opened, 'the call works with the governor off');
	await handleMcp(new Request(env.OAUTH_ORIGIN + '/health'), env);
	const kinds = env.DOOR_METER.rows.map(row => row.blobs[0]);
	assert.ok(kinds.includes('rpc:tools/call:open'), kinds.join());
	assert.ok(kinds.includes('health'), kinds.join());
	assert.ok(env.DOOR_METER.rows.every(row => !JSON.stringify(row).includes('Metered.')), 'no document text');
});
