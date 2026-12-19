import test from 'node:test';
import assert from 'node:assert/strict';
import '../agent/markdown-server.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';

const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const agent = {actor: 'agent', principal: 'playback', transport: 'platform'};
const text = '# One\n\nfirst ![a](' + gif + ') line\n\n## Two\n\nsecond ![b](' + gif + ') line\n\nthird\n';

async function open() {
  let serial = 0;
  const kernel = createKernel({state: createState({text, filename: 'p.md', documentId: 'playback-lines'}), clock: () => 1, mintId: prefix => prefix + (++serial)});
  const read = await kernel.invoke('read', {}, agent);
  return {kernel, read};
}
const range = result => result.pending?.requirements?.sourceRange;

test('playback by heading names that section, whole', async () => {
  const {kernel, read} = await open();
  const result = await kernel.invoke('show', {target: 'playback', heading: 'Two', revision: read.revision, value: true}, agent);
  assert.equal(result.reason, 'surface_fact_required', JSON.stringify(result).slice(0, 300));
  assert.ok(range(result).start >= text.indexOf('## Two') && range(result).end <= text.length);
});

test('playback by heading finds the text read there and refuses text from outside the section', async () => {
  const {kernel, read} = await open();
  const inside = read.text.match(/!\[b\]\([^)]*\)/)[0], outside = read.text.match(/!\[a\]\([^)]*\)/)[0];
  const found = await kernel.invoke('show', {target: 'playback', heading: 'Two', text: inside, revision: read.revision, value: false}, agent);
  assert.equal(found.reason, 'surface_fact_required', JSON.stringify(found).slice(0, 300));
  assert.deepEqual(range(found), {start: text.indexOf('![b]'), end: text.indexOf(') line', text.indexOf('![b]')) + 1});
  const refused = await kernel.invoke('show', {target: 'playback', heading: 'Two', text: outside, revision: read.revision, value: false}, agent);
  assert.equal(refused.reason, 'text_missing');
});
