// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createOAuthClient as oneDriveOAuth} from '../notes/onedrive-oauth.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';

const bytes = text => new TextEncoder().encode(text);

async function driveFixture() {
  const world = otherWorld();
  const oauth = oneDriveOAuth({...REGISTRATIONS.onedrive, fetch: world.fetch});
  const pending = await oauth.begin(), token = await pending.finish(world.consent(pending.url));
  const mutations = [];
  let returnedTag = null;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input)), method = (init.method || 'GET').toUpperCase();
    if (url.pathname.includes(':/keep.md') && ['PUT', 'DELETE'].includes(method)) {
      mutations.push(new Headers(init.headers).get('if-match'));
    }
    const response = await world.fetch(input, init);
    if (returnedTag !== null && method === 'GET' && url.pathname.endsWith(':/keep.md') && response.status === 200) {
      const row = await response.json();
      return new Response(JSON.stringify({...row, eTag: returnedTag}), {status: 200, headers: {'content-type': 'application/json'}});
    }
    return response;
  };
  const store = createOneDrivePlainStore({folder: 'Notes', token, fetch});
  await store.destinationIdentity({create: true});
  await store.put('keep.md', bytes('original'), {ifAbsent: true});
  const row = [...world.stores.onedrive.values()].find(r => r.name === 'keep.md');
  assert.ok(row);
  row.tag = '{01234567-89ab-cdef-0123-456789abcdef},1';
  mutations.length = 0;
  return {store, world, mutations, row, returnTag: value => { returnedTag = value; }};
}

test('OneDrive actual adapter must not send wildcard or multiple If-Match validators', async () => {
  const {store, row, mutations} = await driveFixture();
  const original = row.bytes.slice();
  const exact = (await store.get('keep.md')).rev;
  assert.equal(exact, '"{01234567-89ab-cdef-0123-456789abcdef},1"');
  for (const invalid of ['*', '"one", "two"']) {
    const before = mutations.length;
    await assert.rejects(() => store.put('keep.md', bytes('must not overwrite'), {ifRev: invalid}), {code: 'conditional'});
    await assert.rejects(() => store.remove('keep.md', {ifRev: invalid}), {code: 'conditional'});
    assert.equal(mutations.length, before, 'invalid condition must not reach the provider');
    assert.deepEqual(row.bytes, original);
  }
  await store.put('keep.md', bytes('normal edit'), {ifRev: exact});
  assert.deepEqual(mutations, [exact]);
});

for (const invalid of ['*', '"one", "two"']) {
  test('OneDrive actual read refuses an unusable returned validator: ' + invalid, async () => {
    const {store, returnTag, mutations} = await driveFixture();
    returnTag(invalid);
    await assert.rejects(() => store.get('keep.md'));
    assert.deepEqual(mutations, []);
  });
}
