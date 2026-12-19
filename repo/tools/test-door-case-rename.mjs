import test from 'node:test';
import assert from 'node:assert/strict';
import '../agent/markdown-server.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const agent = {actor: 'agent', principal: 'case-rename', transport: 'platform'};

test('the kernel renames notes.md to Notes.md', async () => {
  let serial = 0;
  const kernel = createKernel({state: createState({text: '# A\n', filename: 'notes.md', documentId: 'case'}), clock: () => 1, mintId: p => p + (++serial)});
  const read = await kernel.invoke('read', {}, agent);
  const renamed = await kernel.invoke('edit', {revision: read.revision, filename: 'Notes.md'}, agent);
  assert.equal(renamed.outcome, 'applied', JSON.stringify(renamed).slice(0, 300));
  const after = await kernel.invoke('read', {}, agent);
  assert.equal(after.filename, 'Notes.md');
  assert.equal(after.text, '# A\n');
});

test('the hosted Door renames notes.md to Notes.md', async () => {
  const env = stubRuntime({});
  const call = async (name, args) => toolValue((await appsRpc(env, 'tools/call', {name, arguments: args})).result);
  const opened = await call('open', {filename: 'notes.md', text: '# A\n'});
  assert.ok(opened.document, JSON.stringify(opened).slice(0, 300));
  const read = await call('read', {document: opened.document});
  const renamed = await call('edit', {document: opened.document, revision: read.revision, filename: 'Notes.md'});
  assert.ok(['applied', 'rebased'].includes(renamed.outcome), JSON.stringify(renamed).slice(0, 300));
  assert.equal(renamed.renamed, 'Notes.md', JSON.stringify(renamed).slice(0, 300));
});
