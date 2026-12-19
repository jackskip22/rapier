// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsCall, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

const NAME = 'ARKA & ALENA — DOKUMEN UTAMA UNTUK REVISI.MD';

test('open {name} finds a name with an ampersand, an em dash, capitals and .MD however the agent writes it', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth', BUDGET: realBudgetBinding()});
  const made = await appsCall(env, 'open', {text: '# Arka & Alena\n\nDraft.\n', filename: NAME});
  assert.equal(made.outcome, 'created');
  for (const asked of [NAME, 'ARKA &amp; ALENA — DOKUMEN UTAMA UNTUK REVISI.MD', 'ARKA &#38; ALENA &#8212; DOKUMEN UTAMA UNTUK REVISI.MD',
    'ARKA & ALENA - DOKUMEN UTAMA UNTUK REVISI.MD', 'ARKA & ALENA – DOKUMEN UTAMA UNTUK REVISI.MD', 'arka & alena — dokumen utama untuk revisi.md',
    'ARKA &amp; ALENA — DOKUMEN UTAMA UNTUK REVISI', '  ARKA &  ALENA —  DOKUMEN UTAMA UNTUK REVISI.MD ']) {
    const opened = await appsCall(env, 'open', {name: asked});
    assert.equal(opened.outcome, 'resumed', asked + ': ' + JSON.stringify(opened).slice(0, 200));
    assert.equal(opened.filename, NAME);
  }
  const other = await appsCall(env, 'open', {name: 'ARKA & ALENA — DOKUMEN LAIN.MD'});
  assert.equal(other.reason, 'document_not_found', 'a different name is still not found');
});
