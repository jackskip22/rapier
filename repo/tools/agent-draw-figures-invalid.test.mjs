import assert from 'node:assert/strict';
import {createKernel, createState} from '../agent/kernel.mjs';
await import('../agent/markdown-server.mjs');

const fence = '`'.repeat(3);
let time = 1700000000000, serial = 0;
const kernel = createKernel({state: createState({documentId: 'fig', filename: 'w.md', text: '# A\n\nbody\n'}), clock: () => (time += 1000), mintId: p => p + String(++serial).padStart(8, '0')});
const who = {actor: 'agent', principal: 'writer', transport: 'webmcp'};
const read = await kernel.invoke('read', {}, who);
const out = await kernel.invoke('edit', {revision: read.revision, changes: [{after: 'body', insert: '\n' + fence + 'rapier-draw id=signup alt="Sign-up"\n{"figures":[{"type":"box","id":"a","label":"Start"}]}\n' + fence + '\n'}]}, who);
assert.equal(out.outcome, 'invalid');
assert.equal(out.reason, 'figures_invalid');
assert.equal(out.figure, 0);
assert.equal(out.field, 'kind');
assert.equal(out.block, 'signup');
const after = await kernel.invoke('read', {}, who);
assert.equal(after.revision, read.revision, 'a refused edit leaves the document as it was');
console.log('ok');
