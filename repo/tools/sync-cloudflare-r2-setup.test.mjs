// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {receiveCloudflareSetup, RAPIER_SYNC_WORKER_VERSION, cloudflareR2BucketName} from '../cloudflare-setup-server.mjs';

const account = 'ab'.repeat(16), bucket = cloudflareR2BucketName(account), script = `/client/v4/accounts/${account}/workers/scripts/rapier-sync`;
const ok = result => Response.json({success: true, result});
const base = [
	{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
	{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
	{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
	{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
];
function cloudflare({bindings = base, scope = true, dashboard = true, exists = false} = {}) {
	const state = {bindings, calls: [], deployments: [], created: [], exists};
	const fetchFn = async (input, init = {}) => {
		const request = new Request(input, init), url = new URL(request.url), path = url.pathname;
		state.calls.push(request.method + ' ' + path);
		if (path === '/client/v4/accounts') return Response.json({success: true, result: [{id: account, name: 'A'}], result_info: {page: 1, per_page: 50, total_count: 1, total_pages: 1}});
		if (path === script + '/settings') return ok({bindings: state.bindings});
		if (path === `/client/v4/accounts/${account}/workers/subdomain`) return ok({subdomain: 'me'});
		if (path.startsWith(`/client/v4/accounts/${account}/r2/buckets`)) {
			if (!scope) return Response.json({success: false, errors: [{code: 10000}]}, {status: 403});
			if (!dashboard) return Response.json({success: false, errors: [{code: 10042}]}, {status: 403});
			if (request.method === 'GET') return state.exists ? ok({name: bucket}) : Response.json({success: false, errors: [{code: 10006}]}, {status: 404});
			const body = await request.json(); state.created.push(body); state.exists = true; return ok({name: body.name});
		}
		if (request.method === 'PUT' && path === script) {
			const form = await request.formData(), metadata = JSON.parse(String(form.get('metadata')));
			state.deployments.push(metadata); state.bindings = metadata.bindings.map(b => b.type === 'plain_text' ? b : {...b}); return ok({id: 'rapier-sync'});
		}
		if (path === script + '/subdomain') return ok({enabled: true});
		return Response.json({success: false}, {status: 502});
	};
	return {state, fetch: fetchFn};
}
const relay = (cf, route, body = {accountId: account}) => receiveCloudflareSetup(new Request('https://rapier.website/api/sync/cloudflare/' + route, {
	method: 'POST', headers: {authorization: 'Bearer token', 'content-type': 'application/json'}, body: JSON.stringify(body)}), {__cloudflareFetch: cf.fetch});

test('a missing R2 scope and a dashboard that has not turned R2 on are told apart, and neither changes the Worker', async () => {
	const noScope = cloudflare({scope: false});
	const first = await relay(noScope, 'r2');
	assert.equal(first.status, 403);
	assert.equal((await first.json()).error.code, 'r2_scope_required');
	assert.equal(noScope.state.deployments.length, 0);
	const off = cloudflare({dashboard: false});
	const second = await relay(off, 'r2');
	assert.equal(second.status, 409);
	assert.equal((await second.json()).error.code, 'r2_not_enabled');
	assert.equal(off.state.deployments.length, 0);
});

test('R2 is added in one deploy: a Standard bucket, the binding, the same Worker version and no migration', async () => {
	const cf = cloudflare();
	const reply = await relay(cf, 'r2');
	assert.equal(reply.status, 200);
	const result = await reply.json();
	assert.equal(result.r2, true);
	assert.equal(result.bucketName, bucket);
	assert.deepEqual(cf.state.created, [{name: bucket, storageClass: 'Standard'}]);
	assert.equal(cf.state.deployments.length, 1);
	const names = cf.state.deployments[0].bindings.map(b => b.name).sort();
	assert.deepEqual(names, ['FILES', 'R2', 'RAPIER_ACCOUNT_ID', 'RAPIER_SYNC_WORKER_VERSION', 'SHARDS']);
	assert.equal(cf.state.deployments[0].bindings.find(b => b.name === 'RAPIER_SYNC_WORKER_VERSION').text, RAPIER_SYNC_WORKER_VERSION);
	assert.equal(cf.state.deployments[0].migrations, undefined, 'a Worker that already has the shard class migrates nothing');
});

test('a Worker that already has R2 is kept as it is by a later connect, and by R2 setup run again', async () => {
	const cf = cloudflare();
	await relay(cf, 'r2');
	const before = cf.state.deployments.length;
	const connect = await relay(cf, 'connect');
	assert.equal(connect.status, 200);
	assert.equal(cf.state.deployments.length, before, 'connecting redeploys nothing');
	await relay(cf, 'r2');
	assert.equal(cf.state.deployments.length, before, 'R2 setup run again redeploys nothing');
	assert.equal(cf.state.created.length, 1);
});

test('an older Worker gains the shard class and R2 in the one deploy', async () => {
	const older = [base[0], {...base[1], text: '4'}, base[2]];
	const cf = cloudflare({bindings: older});
	const reply = await relay(cf, 'r2');
	assert.equal(reply.status, 200);
	const deployed = cf.state.deployments[0];
	assert.deepEqual(deployed.migrations, {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']});
	assert.ok(deployed.bindings.some(b => b.name === 'R2' && b.bucket_name === bucket));
});

test('a Worker whose R2 binding is another bucket is not the person\'s own and nothing is changed', async () => {
	const stranger = [...base, {type: 'r2_bucket', name: 'R2', bucket_name: 'someone-elses'}];
	const cf = cloudflare({bindings: stranger});
	const reply = await relay(cf, 'r2');
	assert.equal(reply.status, 409);
	assert.equal(cf.state.deployments.length, 0);
	assert.equal(cf.state.created.length, 0);
});

test('R2 setup accepts only an account', async () => {
	const cf = cloudflare();
	assert.equal((await relay(cf, 'r2', {accountId: account, create: true})).status, 400);
	assert.equal(cf.state.deployments.length, 0);
});
