import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKernel, createState } from '../agent/kernel.mjs';
import { getTool as getSurfaceTool, validateInput } from '../agent/catalog.mjs';
import { getTool as getOperation } from '../agent/operation-contracts.mjs';
import '../agent/markdown-server.mjs';

const getTool = name => getSurfaceTool(name) || getOperation(name);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const suite = JSON.parse(await readFile(resolve(root, 'tools/vectors/decision-vectors.json'), 'utf8'));

const who = spec => { const [actor, principal, transport] = String(spec).split(':'); return { actor, principal, transport, requestId: 'schema-check' }; };
const dig = (value, path) => path.split('.').reduce((v, key) => {
  if (v == null) return v;
  const m = /^(\w+)\[(\d+)\]$/.exec(key);
  return m ? v[m[1]]?.[Number(m[2])] : v[key];
}, value);
const substitute = (value, bound) => {
  if (typeof value === 'string') return value.startsWith('$') ? (value in bound ? bound[value] : undefined) : value;
  if (Array.isArray(value)) return value.map(v => substitute(v, bound));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, bound)]));
  return value;
};
const host = {
  commit: async ({documentId, baseRevision, author, metadata, afterMetadata}) => ({ok: true, documentId,
    transactionId: 'host-act-' + (baseRevision + 1), revision: baseRevision + 1, createdAt: 1700000000000, author,
    ...(metadata ? {metadata: afterMetadata} : {})}),
  save: async request => ({ok: true, saved: true, confirmed: true, verified: true, destination: 'workspace', savedDocumentId: request.documentId, savedDocumentRevision: request.revision}),
  open: async () => ({ ok: true }),
  reveal: async () => ({ ok: true }),
  revealChange: async () => ({ ok: true }),
  compare: async () => ({ ok: true }),
  closeCompare: async () => ({ ok: true }),
};

let checked = 0, skippedNoTool = 0, failed = 0;
const problems = [];

for (const vector of suite.vectors) {
  let minted = 0, now = 1700000000000;
  const mintId = prefix => prefix + String(++minted).padStart(8, '0');
  const clock = () => now;
  let kernel = createKernel({ state: createState({ documentId: 'doc_schema', filename: vector.filename || 'Notes.md', text: vector.document }), host, clock, mintId });
  const bound = {};
  for (const step of vector.steps) {
    if (step.recreateKernel) kernel = createKernel({ state: kernel.snapshot(), host, clock, mintId, invocationJournal: kernel.invocationJournal() });
    if (step.advanceMs) now += Number(step.advanceMs);
    let input, result;
    try {
      const context = { ...who(step.as),
        ...(step.world !== undefined ? { world: substitute(step.world, bound) } : {}),
        ...(step.continues !== undefined ? { continues: substitute(step.continues, bound) } : {}) };
      input = substitute(step.input || {}, bound);
      result = await kernel.invoke(step.op, input, context);
    } catch (error) {
      continue;
    }
    for (const [name, path] of Object.entries(step.bind || {})) {
      const value = dig(result, path);
      if (value !== undefined) bound['$' + name] = value;
    }
    const tool = getTool(step.op);
    if (!tool) { skippedNoTool++; continue; }
    checked++;
    try { validateInput(tool.outputSchema, result, step.op); }
    catch (error) {
      failed++;
      problems.push(`${vector.name} :: step ${step.op}: ${error.message} -- got ${JSON.stringify(result).slice(0, 300)}`);
    }
  }
}

try {
  const principal = {actor: 'agent', principal: 'catalog-schema', transport: 'webmcp', requestId: 'catalog-schema'};
  let minted = 0;
  const kernel = createKernel({state: createState({documentId: 'doc_admission', filename: 'Notes.md', text: '# Plan\n\nKeep this.\n'}), host,
    clock: () => 1700000000000, mintId: prefix => prefix + String(++minted).padStart(8, '0')});
  const inspect = await kernel.invoke('document.read', {target: {kind: 'source'}}, principal);
  assert.equal(inspect.outcome, 'ok');
  assert.equal(inspect.kind, 'source');
  assert.equal(inspect.text, kernel.snapshot().text);
  const malformed = [
    ['document.read', {target: {kind: 'source'}, cursor: 'another'}],
    ['document.read', {target: {kind: 'return', context_handle: inspect.handle}}],
    ['document.read', {target: {kind: 'comparison', change_id: 'a', context_handle: 'b'}}],
    ['document.find', {query: 'Keep'}],
    ['document.edit', {edits: [{context_handle: inspect.handle, text: 'Lost', unknown: true}]}],
    ['document.draw', {target: {kind: 'edit'}, figures: []}],
    ['document.draw', {target: {kind: 'create'}, svg_handle: 'foreign', node_edits: []}],
    ['comparison.present', {action: 'close', text: 'Lost'}],
    ['comparison.present', {action: 'show', target: {kind: 'act'}}],
    ['document.replace', {text: 'Lost', expected_revision: 0}],
    ['document.undo', {target: {kind: 'act', act_id: 'one', turn_id: 'other'}}],
    ['editor.set_preferences', {preference: 'readOnly', value: false}],
    ['editor.set_preferences', {preference: 'theme', value: true}],
    ['editor.copy', {text: 'Not inspected', format: 'complete'}],
    ['notes.write', {target: {kind: 'create', note_ref: 'other'}, text: 'Lost'}],
    ['notes.write', {target: {kind: 'note'}, text: 'Lost'}],
  ];
  for (const [name, input] of malformed) {
    assert.throws(() => validateInput(getTool(name).inputSchema, input, 'arguments', true), error => error.code === 'invalid_arguments', name);
    const before = kernel.snapshot().text;
    const result = await kernel.invoke(name, input, principal);
    assert.equal(result.outcome, 'invalid', name + ': ' + JSON.stringify(result));
    assert.equal(kernel.snapshot().text, before, name + ' changed source after invalid admission');
    checked++;
  }
  const find = await kernel.invoke('document.find', {scope: 'source', query: 'Keep'}, principal);
  assert.equal(find.outcome, 'ok');
  const edited = await kernel.invoke('document.edit', {edits: [{context_handle: find.matches[0].handle, text: 'Preserve'}]}, principal);
  assert.equal(edited.outcome, 'applied');
  assert.equal(kernel.snapshot().text, '# Plan\n\nPreserve this.\n');
  validateInput(getTool('document.edit').outputSchema, edited);
  const unchanged = kernel.snapshot().text;
  const alias = await kernel.invoke('document.apply_edits', {edits: [{context_handle: inspect.handle, text: 'Lost'}]}, principal);
  assert.equal(alias.outcome, 'invalid');
  assert.equal(alias.reason, 'operation_unknown');
  assert.equal(kernel.snapshot().text, unchanged);
  const cosmetic = validateInput(getTool('document.edit').inputSchema, {edits: [{context_handle: 'read', text: 'exact'}], label: 'x'.repeat(121)}, 'arguments', true);
  assert.equal(cosmetic.label, 'x'.repeat(120));
  assert.equal(cosmetic.edits[0].text, 'exact');
  checked++;
} catch (error) {
  checked++; failed++;
  problems.push('catalog input/source boundary: ' + error.stack);
}

console.log(`check-schemas: ${checked} outputs checked against agent/catalog.mjs output schemas (${skippedNoTool} steps named an unregistered operation)`);
if (problems.length) {
  for (const p of problems.slice(0, 40)) console.log('FAIL ' + p);
  if (problems.length > 40) console.log(`  ... and ${problems.length - 40} more`);
}
console.log(`${checked - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
