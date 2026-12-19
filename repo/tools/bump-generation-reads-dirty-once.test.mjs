import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const source = fs.readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const code = declarations(source, ['_bumpDocGeneration', '_rapierIsDirty']);

function run(dirty) {
  let reads = 0, events = 0;
  const owner = {
    isDirty() { reads++; return dirty; },
    refresh() { return this.isDirty(); },
    acknowledge() {}
  };
  const context = {
    rapier: {revision: {generation: 0}},
    _rapierDirtyMarkOwner: owner,
    _rapierEmbed: {}, _rapierMarkSemanticFactsStale() {}, _rapierApplyDocumentSettings() {},
    _rapierNotesPart: null, window: {dispatchEvent: () => { events++; }}, CustomEvent: class {}
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  const generation = vm.runInContext('_bumpDocGeneration', context)();
  return {reads, events, generation};
}

assert.deepEqual(run(true), {reads: 1, events: 1, generation: 1}, 'a dirty key reads the dirty state once and still tells Keep');
assert.deepEqual(run(false), {reads: 1, events: 0, generation: 1}, 'a clean state tells no one');
console.log('bump generation reads dirty once: ok');
