// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {actMachine} from './witnesses/_act-continuity.mjs';
import {modelReply} from '../agent/page-result.mjs';

const human = {actor: 'human', principal: 'owner', transport: 'platform'};
const cursorOf = async m => (await m.call('document.observe', {facets: ['changes']})).observation_cursor;

{
  const m = actMachine(); const since = await cursorOf(m);
  await m.edit('Beta.', 'Beta, revised.', human);
  const read = await m.call('read', {since});
  const rows = read.sourceChanges.summary?.changes;
  assert.ok(rows?.length, 'person change is summarised: ' + JSON.stringify(read.sourceChanges));
  assert.ok(rows.some(row => /revised/.test(row.inserted || '')));
  assert.ok(modelReply('read', read).sourceChanges.summary, 'summary survives the compact receipt');
  assert.ok(JSON.stringify(read.sourceChanges.summary).length <= 2048);
}
{
  const m = actMachine(); const since = await cursorOf(m);
  await m.edit('Gamma.', 'Gamma by agent.');
  await m.edit('Beta.', 'Beta by person.', human);
  const read = await m.call('read', {since});
  assert.equal(JSON.stringify(read.sourceChanges.summary || {}).includes('agent'), false, 'own words leaked into the person summary');
}
{
  const m = actMachine(); const since = await cursorOf(m);
  await m.edit('Gamma.', 'Gamma by agent.');
  const read = await m.call('read', {since});
  assert.equal(read.sourceChanges.summary, undefined);
}
{
  const m = actMachine(); const since = await cursorOf(m);
  const edited = await m.edit('Beta.', 'Beta, revised.', human);
  const undone = await m.call('undo', {act: edited.act.id}, human);
  const read = await m.call('read', {since});
  assert.equal(JSON.stringify(read.sourceChanges?.summary || {}).includes('revised'), false, JSON.stringify(undone).slice(0, 300));
  assert.ok(['applied','rebased','undone','ok'].includes(undone.outcome), JSON.stringify(undone).slice(0, 300));
}
console.log('read since summary: ok');
