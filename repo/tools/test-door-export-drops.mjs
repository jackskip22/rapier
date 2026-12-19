// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {stubRuntime, appsRpc, toolValue, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

configureHostedExportRenderer();
const exportOf = async (text, format) => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
  const call = async (name, args) => toolValue((await appsRpc(env, 'tools/call', {name, arguments: args})).result);
  const {document} = await call('open', {text, filename: 'drops.md'});
  return call('export', {document, format, to: 'file'});
};
const codes = answer => Object.fromEntries((answer.issues || []).map(row => [row.code, row.count]));
const rich = ['# Drops', '', 'Inline $e^{i\\pi}+1=0$.', '', '$$\n\\int_0^1 x\\,dx\n$$', '',
  '```mermaid\nsequenceDiagram\n  A->>B: hi\n```', '', '![remote](https://example.com/pic.png)', ''].join('\n');

test('a Word receipt names the diagram kept as source, the equations kept as TeX and the linked picture', async () => {
  const answer = await exportOf(rich, 'docx');
  assert.equal(answer.outcome, 'ok');
  assert.deepEqual(codes(answer), {'diagram-source': 1, 'math-source': 2, 'linked-images': 1});
  for (const row of answer.issues) assert.ok(row.message && row.severity, JSON.stringify(row));
});

test('a PDF receipt names the diagram and the linked picture, and not the equations it draws', async () => {
  const answer = await exportOf(rich, 'pdf');
  assert.equal(answer.outcome, 'ok');
  assert.deepEqual(codes(answer), {'diagram-source': 1, 'linked-images': 1});
});

test('a document the files carry whole has no issues', async () => {
  for (const format of ['docx', 'pdf']) {
    const answer = await exportOf('# Plain\n\nWords and a list.\n\n- one\n- two\n', format);
    assert.equal(answer.outcome, 'ok');
    assert.deepEqual(codes(answer), {}, format);
  }
});
