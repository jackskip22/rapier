import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkspaceFilesOwner} from '../workspace/files.mjs';

function owner() {
  const map = new Map(), calls = [];
  const kv = {get: key => map.get(key), put: (key, value) => void map.set(key, value), delete: key => void map.delete(key)};
  const ctx = {storage: {kv, transactionSync: fn => fn(), sync: async () => {}}};
  const object = {key: 'notes/a.md', size: 2, etag: 'g1', httpEtag: '"g1"', httpMetadata: {}, writeHttpMetadata() {},
    body: new Response('hi').body};
  const bucket = {list: async () => ({objects: [], truncated: false}),
    head: async () => (calls.push('head'), object), get: async () => (calls.push('get'), object)};
  const env = {BUCKET: bucket, accessCurrent: async () => true};
  return {instance: new WorkspaceFilesOwner(ctx, env), calls};
}
const ask = (instance, headers) => instance.fetch(new Request('https://x/files?path=notes%2Fa.md',
  {headers: {'X-Rapier-Access': JSON.stringify({kind: 'browser', principalId: 'p'}), ...headers}}));

test('a stale If-Match on GET is refused before the body is opened', async () => {
  const {instance, calls} = owner();
  const response = await ask(instance, {'If-Match': '"old"'});
  assert.equal(response.status, 412);
  assert.ok(!calls.includes('get'));
});

test('a current If-Match on GET still reads the object', async () => {
  const {instance, calls} = owner();
  const response = await ask(instance, {'If-Match': '"g1"'});
  assert.equal(response.status, 200);
  assert.ok(calls.includes('get'));
});
