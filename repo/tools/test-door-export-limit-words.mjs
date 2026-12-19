// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {configureHostedExportRenderer, RENDER_LIMITS} from '../mcp/render-export.mjs';
import {stubRuntime, rpc, toolValue, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

configureHostedExportRenderer();
const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('over the limit, Word and PDF are refused by name and the answer sends the agent to the editor', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
  const call = async (name, args) => toolValue((await rpc(env, 'tools/call', {name, arguments: args})).result);
  const line = 'A paragraph that fills the page with ordinary words.\n\n';
  const text = '# Big\n\n' + line.repeat(Math.ceil((RENDER_LIMITS.sourceBytes + 1024) / line.length));
  const {document} = await call('open', {text, filename: 'big.md'});
  for (const format of ['pdf', 'docx']) {
    const answer = await call('export', {document, format, to: 'file'});
    assert.equal(answer.reason, 'export_render_limit');
    assert.match(answer.hint, /256 KiB/);
    assert.match(answer.hint, /Word or PDF\./);
    assert.match(answer.hint, /open \{document\}/);
    assert.doesNotMatch(answer.hint, /as txt or page\./);
  }
});

test('the guide and the Door skill name the limit, and a Rapier PDF is not said to lose its source', () => {
  const guide = read('agent/guide.mjs').replace(/\s+/g, ' ');
  for (const [name, words] of [['guide', guide], ['rapier-agent-door', read('skills/rapier-agent-door/SKILL.md').replace(/\s+/g, ' ')]]) {
    assert.match(words, /Word and PDF (itself|exports itself) for up to 256 KiB of source/, name);
    assert.match(words, /A larger document needs that editor for Word and PDF/, name);
  }
  const markdown = read('skills/rapier-markdown/SKILL.md');
  assert.doesNotMatch(markdown, /A PDF alone doesn't keep editable source/);
  assert.match(markdown, /A Rapier PDF carries its exact source/);
  assert.doesNotMatch(read('mcp/worker.mjs'), /Rapier\\'s editor makes the PDF/);
});
