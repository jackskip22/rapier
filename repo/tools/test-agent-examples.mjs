// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkExamples, exampleKeys} from './check-agent-examples.mjs';

test('current shared guidance names only accepted inputs and combinations', () => {
  const {problems, examples} = checkExamples();
  assert.deepEqual(problems, []);
  assert.ok(examples.length > 40, 'the checker must find the guidance examples');
});

test('removed inputs and refused combinations are reported', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rapier-examples-'));
  try {
    const file = join(dir, 'bad.md');
    writeFileSync(file, [
      'open {sync:true}', 'open {title:"Plan", text}', 'open {filename, note:"new", title, text}',
      'export {to:"sync", format:"markdown"}', 'read {guide:"draw", query:"x"}', 'show {document, code:"ABCD"}',
      'open {text:"# Plan\\n", filename:"plan.md"}', 'open {note:"new", title, text}', 'export {document, to:"sync"}',
      'read {document, guide:"draw"}', 'show {document, target:"pair", code:"ABCD"}',
    ].join('\n'));
    const {problems, examples} = checkExamples([file]);
    assert.equal(examples.length, 11);
    for (const fragment of ['names sync', 'title outside note', 'mixes an ordinary filename', 'to:"sync" with an export selector',
      'guide with another read selector', 'without target:"pair"']) assert.ok(problems.some(problem => problem.includes(fragment)), fragment);
    assert.equal(problems.length, 6, problems.join("\n"));
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('example keys keep quoted commas and arrays inside one value', () => {
  assert.deepEqual(exampleKeys('query:"a, b", lines:[1,2], cursor').keys, ['query', 'lines', 'cursor']);
});

test('the agents page quotes every tool description as the catalog has it', async () => {
  const {checkAgentsPage} = await import('./check-agents-page.mjs');
  assert.deepEqual(checkAgentsPage(), []);
  const page = '- **`open`**: an older description\n';
  assert.ok(checkAgentsPage(page, [{name: 'open', description: 'a newer one'}]).length > 0, 'drift is reported');
});
