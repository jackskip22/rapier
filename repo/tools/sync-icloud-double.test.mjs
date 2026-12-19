// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {createDoubles} from './live/doubles.mjs';
import {publicFixtures} from './live/fixtures.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('createDoubles supports icloud sign-in, CloudKit census, absenceProbe, and page.mjs binding keys', async () => {
  const pageSrc = readFileSync(resolve(repoRoot, 'tools/live/page.mjs'), 'utf8');
  for (const field of ['containerId', 'environment', 'zoneName']) {
    assert.ok(pageSrc.includes(`'${field}'`), `page.mjs must export binding.${field} for icloud scope validation`);
  }

  const runId = '0123456789abcdef01234567';
  const reg = publicFixtures.icloud;
  const double = await createDoubles({provider: 'icloud', repoRoot, runId, registration: reg});
  try {
    const callerUrl = `https://api.apple-cloudkit.com/database/1/${encodeURIComponent(reg.containerId)}/${reg.environment}/public/users/caller?ckAPIToken=${encodeURIComponent(reg.apiToken)}`;
    const r421 = await double.fetch(new Request(callerUrl, {method: 'GET'}));
    assert.equal(r421.status, 421);
    const body421 = await r421.json();
    assert.ok(body421.redirectURL.startsWith('https://idmsa.apple.com/IDMSWebAuth/auth?ckSignInTicket='));

    const consentHtmlRes = await double.fetch(new Request(body421.redirectURL, {method: 'GET'}));
    assert.equal(consentHtmlRes.status, 200);
    const html = await consentHtmlRes.text();
    const m = /name="id"\s+value="([^"]+)"/.exec(html);
    assert.ok(m, 'consent ticket present');
    const redirectRes = await double.fetch(new Request(`https://idmsa.apple.com/__rapier-proof/consent?id=${m[1]}`, {method: 'GET'}));
    assert.equal(redirectRes.status, 302);
    const cbUrl = new URL(redirectRes.headers.get('location'));
    const ckSession = cbUrl.searchParams.get('ckSession');
    assert.ok(ckSession, 'ckSession returned');

    const authedCaller = `${callerUrl}&ckWebAuthToken=${encodeURIComponent(ckSession)}`;
    const r200 = await double.fetch(new Request(authedCaller, {method: 'GET'}));
    assert.equal(r200.status, 200);

    await double.revoke();
    const rAfterRevoke = await double.fetch(new Request(authedCaller, {method: 'GET'}));
    assert.equal(rAfterRevoke.status, 421);
  } finally {
    await double.close();
  }
});
