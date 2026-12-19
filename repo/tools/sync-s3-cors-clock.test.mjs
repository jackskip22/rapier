// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import {createPlainKeySession, plainCorsRule, createRememberedDevice} from '../notes/sync-api.mjs';
import {owned, memoryDevice} from './witnesses/_notes-rig.mjs';
import {S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const CORS_SAFELIST = new Set(['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma']);

test('S3 plainCorsRule exposes Date and Retry-After so browser CORS classifies +25m HEAD 403 skew as clock instead of permission', async t => {
  const rules = plainCorsRule('https://rapier.website');
  assert.equal(Array.isArray(rules) && rules.length === 1, true);
  const exposed = new Set((rules[0].ExposeHeaders || []).map(h => h.toLowerCase()));

  const folder = owned('s3-clock-skew').folder;
  t.after(() => folder.close());

  const serverTime = new Date(Date.now() - 25 * 60 * 1000).toUTCString();
  const browserCorsFetch = async (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const rawHeaders = new Headers({
      'date': serverTime,
      'x-amz-request-id': 'skew-check-1',
    });
    const filtered = new Headers();
    for (const [k, v] of rawHeaders.entries()) {
      const lower = k.toLowerCase();
      if (CORS_SAFELIST.has(lower) || exposed.has(lower)) filtered.set(k, v);
    }
    const body = method === 'HEAD' ? null : '<Error><Code>RequestTimeTooSkewed</Code></Error>';
    return new Response(body, {status: 403, headers: filtered});
  };

  const session = createPlainKeySession({
    folder,
    fetch: browserCorsFetch,
    origin: 'https://rapier.website',
    device: createRememberedDevice({storage: memoryDevice()}),
  });

  await assert.rejects(
    () => session.connect({
      provider: 's3',
      place: 'Notes',
      settings: {
        endpoint: S3_FIXTURE.endpoint,
        bucket: S3_FIXTURE.bucket,
        region: S3_FIXTURE.region,
        accessKeyId: S3_FIXTURE.accessKeyId,
        secretAccessKey: S3_FIXTURE.secretAccessKey,
      },
    }),
    err => {
      assert.equal(err?.code, 'clock', `expected S3 +25m skew under browser CORS to report code 'clock', got '${err?.code}' (${err?.message})`);
      return true;
    }
  );
  assert.equal(exposed.has('retry-after'), true, 'plainCorsRule must also expose Retry-After for 429/503 backoff');
});
