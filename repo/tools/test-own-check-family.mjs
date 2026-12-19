// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {clientFamily, agentFamily, createUseObservation, USE_ENUMS} from '../mcp/use-observation.mjs';

test('d1-read-replay is own_check and a known family is unchanged', () => {
  assert.equal(clientFamily('d1-read-replay'), 'own_check');
  assert.equal(clientFamily('codex'), 'codex');
  assert.equal(clientFamily('something-else'), 'other');
  assert.equal(clientFamily(undefined), 'unknown');
  assert.ok(USE_ENUMS.client_family.has ? USE_ENUMS.client_family.has('own_check') : USE_ENUMS.client_family.includes('own_check'));
});

test('a User-Agent never moves an own_check row to another family', () => {
  let row;
  const observation = createUseObservation('mcp', {sink: (line, value) => { row = value; }, now: () => 0});
  observation.client(clientFamily('d1-read-replay'));
  observation.agent(agentFamily('openai-mcp/1.0'));
  assert.equal(observation.family(), 'own_check');
  observation.finish(200);
  assert.equal(row.client_family, 'own_check');
});
