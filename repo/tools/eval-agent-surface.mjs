import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { createKernel, createState } from '../agent/kernel.mjs';
import { TOOLS } from '../agent/catalog.mjs';
import {wrap, unwrap} from '../skills/rapier-html/page.mjs';
import '../agent/markdown-server.mjs';

const schemaBytes = Buffer.byteLength(JSON.stringify(TOOLS));

function kernel(text, extra = {}) {
  let minted = 0;
  return createKernel({
    state: createState({ documentId: 'doc_eval', filename: extra.filename || 'Notes.md', text }),
    host: {
      commit: async ({ baseRevision }) => ({ ok: true, revision: baseRevision + 1 }),
      reveal: async () => ({ ok: true }),
      revealChange: async () => ({ ok: true }),
      ...extra.host,
    },
    clock: () => 1700000000000,
    mintId: prefix => prefix + String(++minted).padStart(8, '0'),
  });
}

const who = { actor: 'agent', principal: 'p1', transport: 'webmcp', requestId: 'eval' };

function classify(result) {
  if (!result) return 'error';
  if (result.reason === 'operation_unknown' || result.reason === 'context_handle_wrong_kind' ||
      /_not_applicable$/.test(result.reason || '')) return 'wrong-tool';
  if (result.reason === 'invocation_key_collision') return 'retry-collision';
  if (['ok', 'applied', 'rebased', 'unchanged', 'pending'].includes(result.outcome)) return 'ok';
  if (result.outcome === 'invalid' || result.outcome === 'refused' || result.outcome === 'target_gone' ||
      result.outcome === 'conflict' || result.outcome === 'yielded') return 'refused';
  return result.outcome || 'error';
}

async function run(task) {
  const k = kernel(task.document, task);
  const bound = {};
  const calls = [];
  const outputs = [];
  let wrong = 0, retries = 0, completed = true;
  for (const step of task.steps) {
    const input = JSON.parse(JSON.stringify(step.input || {}), (_, v) =>
      typeof v === 'string' && v.startsWith('$') ? bound[v] : v);
    const result = await k.invoke(step.op, input, { ...who, ...(step.invocationKey ? { invocationKey: step.invocationKey } : {}) });
    const kind = classify(result);
    if (kind === 'wrong-tool' && step.expect?.outcome !== 'invalid') wrong++;
    if (step.invocationKey && kind === 'ok' && calls.some(c => c.invocationKey === step.invocationKey)) retries++;
    if (step.bind) for (const [name, path] of Object.entries(step.bind)) {
      bound['$' + name] = path.split('.').reduce((v, key) => {
        const m = /^(\w+)\[(\d+)\]$/.exec(key);
        return m ? v?.[m[1]]?.[Number(m[2])] : v?.[key];
      }, result);
    }
    if (step.expect) {
      for (const [key, want] of Object.entries(step.expect)) {
        if (result?.[key] !== want) completed = false;
      }
    }
    calls.push({ op: step.op, kind, reason: result?.reason, invocationKey: step.invocationKey });
    outputs.push(result);
  }
  if (task.expectText !== undefined) {
    const text = k.snapshot().text;
    const want = task.expectText === 'unchanged' ? task.document : task.expectText;
    if (text !== want) completed = false;
  }
  let detail, delivery;
  if (task.verify) {
    try { delivery = task.verify(k, outputs); }
    catch (error) { completed = false; detail = error.message; }
  }
  return { name: task.name, completed, wrong, retries, calls, detail, delivery };
}

const activation = JSON.parse(readFileSync(new URL('./fixtures/agent-activation.json', import.meta.url), 'utf8'));
assert.equal(activation.mode, 'expected-verdicts');
const skillNames = ['rapier-agent-door', 'rapier-html', 'rapier-markdown', 'embed-rapier'];
const activationKinds = {direct: 0, indirect: 0, negative: 0};
const activationIds = new Set();
for (const item of activation.cases) {
  assert.ok(!activationIds.has(item.id) && typeof item.prompt === 'string' && item.prompt.trim());
  activationIds.add(item.id);
  assert.ok(Object.hasOwn(activationKinds, item.kind)); activationKinds[item.kind]++;
  assert.equal(typeof item.activate, 'boolean');
  assert.equal(item.activate, item.skills.length > 0);
  assert.equal(item.activate, item.kind !== 'negative');
  assert.ok(item.skills.every(name => skillNames.includes(name)));
  assert.ok(typeof item.reason === 'string' && item.reason.trim());
}
assert.deepEqual(activationKinds, {direct: 4, indirect: 4, negative: 4});
assert.equal(activation.cases.find(row => row.id === 'negative-sentence')?.activate, false);
assert.equal(activation.cases.find(row => row.id === 'indirect-edit-after-chat')?.activate, true);

const fullPage = readFileSync(new URL('../rapier.html', import.meta.url), 'utf8');
const workingText = '# Working plan\r\n\r\nMeet on 5 October. Budget: £240.\r\n\r\n- Confirm the room\r\n- Invite 12 guests\r\n';
const voiceText = '# Invitation\r\n\r\nI reckon we can recieve 12 guests on 5 October. We have £240 for the room.\r\n\r\nBring your odd ideas.\r\n';
const deliveryText = '# Dispatch\r\n\r\nDelivery is guaranteed within 24 hours.\r\n\r\nPhoto placement. <!--md-layout:v1 align=diagonal-->\r\n\r\n![One pixel sample][sample]\r\n\r\n[sample]: data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhN8AAAAASUVORK5CYII=\r\n';
const returnURL = 'https://mcp.rapier.website/return/scripted-first-result';

const tasks = [
  {
    name: 'orient → read → edit',
    document: '# Title\n\nHello world.\n',
    expectText: '# Title\n\nGoodbye world.\n',
    steps: [
      { op: "document.observe", input: {}, expect: { outcome: 'ok' } },
      { op: "document.find", input: {scope: 'source', query: 'Hello'}, bind: { h: 'matches[0].handle' }, expect: { outcome: 'ok' } },
      { op: "document.read", input: {target: {kind: 'source', context_handle: '$h'}}, expect: { outcome: 'ok' } },
      { op: "document.edit", input: { edits: [{ context_handle: '$h', text: 'Goodbye' }] }, expect: { outcome: 'applied' } },
    ],
  },
  {
    id: 'one-experience-labelled-act-v1',
    name: 'find → read → immediate labelled act',
    document: '# Title\n\nHello world.\n',
    expectText: '# Title\n\nGoodbye world.\n',
    steps: [
      { op: "document.find", input: {scope: 'source', query: 'Hello'}, bind: { h: 'matches[0].handle' } },
      { op: "document.read", input: {target: {kind: 'source', context_handle: '$h'}} },
      { op: "document.edit", input: { edits: [{ context_handle: '$h', text: 'Goodbye' }], turn_id: 'greeting', label: 'Greeting' }, expect: { outcome: 'applied' } },
    ],
    verify(k, outputs) {
      const act = outputs[2].act;
      assert.equal(act.turn_id, 'greeting'); assert.equal(act.label, 'Greeting');
      assert.equal(act.document_id, 'doc_eval'); assert.equal(act.base_revision, 0); assert.equal(act.revision, 1);
      assert.equal(act.author.kind, 'agent'); assert.equal(act.at, '2023-11-14T22:13:20.000Z');
      assert.equal(k.snapshot().journal.at(-1).id, act.id);
    },
  },
  {
    id: 'one-experience-compare-edit-v1',
    name: 'compare open → inspect alternatives → edit one source passage → close',
    document: '# Title\n\nHello.\n\nStay.\n\nWorld.\n',
    expectText: '# Title\n\nHello zz.\n\nStay.\n\nWorld.\n',
    steps: [
      { op: "comparison.present", input: {action: 'open', text: '# Title\n\nHello zz.\n\nStay.\n\nWorld zz.\n'}, bind: { compare: 'compareId', a: 'items[0].change_id', b: 'items[1].change_id' }, expect: { outcome: 'ok' } },
      { op: "document.read", input: {target: {kind: 'comparison', change_id: '$a'}}, expect: { outcome: 'ok' } },
      { op: "document.read", input: {target: {kind: 'comparison', change_id: '$b'}}, expect: { outcome: 'ok' } },
      { op: "document.find", input: {scope: 'source', query: 'Hello.'}, bind: {h: 'matches[0].handle'} },
      { op: "document.edit", input: {edits: [{context_handle: '$h', text: 'Hello zz.'}]}, expect: {outcome: 'applied'} },
      { op: "comparison.present", input: { action: 'close' }, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'undo own change',
    document: '# Title\n\nHello world.\n',
    expectText: '# Title\n\nHello world.\n',
    steps: [
      { op: "document.find", input: {scope: 'source', query: 'Hello'}, bind: { h: 'matches[0].handle' } },
      { op: "document.edit", input: { edits: [{ context_handle: '$h', text: 'Goodbye' }] }, bind: { ch: 'act.id' }, expect: { outcome: 'applied' } },
      { op: "document.undo", input: {target: {kind: 'act', act_id: '$ch'}}, expect: { outcome: 'applied' } },
    ],
  },
  {
    name: 'draw → edit drawing',
    document: '# Title\n\nA paragraph.\n',
    steps: [
      { op: "document.draw", input: {target: {kind: 'create'}, alt: 'Box', figures: [{ kind: 'rect', id: 'k', x: 0, y: 0, w: 40, h: 40 }]}, bind: { rh: 'recipe_handle' }, expect: { outcome: 'applied' } },
      { op: "document.draw", input: {target: {kind: 'edit', recipe_handle: '$rh'}, operations: [{ type: 'move', ids: ['k'], dx: 4, dy: 4 }]}, expect: { outcome: 'applied' } },
    ],
  },
  {
    name: 'wrong-tool: change handle into apply_edits',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, bind: { compare: 'compareId', cid: 'items[0].change_id' } },
      { op: "document.edit", input: { edits: [{ context_handle: '$cid', text: 'Nope' }] }, expect: { outcome: 'invalid' } },
    ],
  },
  {
    name: 'wrong-tool: draw handle into apply_edits',
    document: '# Title\n\nA paragraph.\n',
    steps: [
      { op: "document.draw", input: {target: {kind: 'create'}, alt: 'Box', figures: [{ kind: 'rect', id: 'k', x: 0, y: 0, w: 10, h: 10 }]}, bind: { rh: 'recipe_handle' } },
      { op: "document.edit", input: { edits: [{ context_handle: '$rh', text: '' }] }, expect: { outcome: 'invalid' } },
    ],
  },
  {
    name: 'draw handle into reveal still works (not wrong-tool)',
    document: '# Title\n\nA paragraph.\n',
    steps: [
      { op: "document.draw", input: {target: {kind: 'create'}, alt: 'Box', figures: [{ kind: 'rect', x: 0, y: 0, w: 10, h: 10 }]}, bind: { rh: 'recipe_handle' } },
      { op: "editor.reveal", input: { context_handle: '$rh' }, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'get_context orients with and without a comparison',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "document.observe", input: {}, expect: { outcome: 'ok' } },
      { op: "comparison.present", bind: {compare: 'compareId'}, input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, expect: { outcome: 'ok' } },
      { op: "document.observe", input: {}, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'find under an open comparison does not accept source-search fields',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", bind: {compare: 'compareId'}, input: {action: 'open', text: '# Title\n\nGoodbye world.\n'} },
      { op: "document.find", input: {scope: 'comparison', query: 'Goodbye', case_sensitive: true}, expect: { outcome: 'invalid' } },
    ],
  },
  {
    id: 'one-experience-comparison-disclosure-v1',
    name: 'comparison disclosure cannot authorize a source edit',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, bind: { cid: 'items[0].change_id' } },
      { op: "document.read", input: {target: {kind: 'comparison', change_id: '$cid'}}, expect: {outcome: 'ok'} },
      { op: "document.edit", input: {edits: [{context_handle: '$cid', text: 'No source authority'}]}, expect: {outcome: 'invalid'} },
    ],
  },
  {
    name: 'close of own comparison',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", bind: {compare: 'compareId'}, input: {action: 'open', text: '# Title\n\nGoodbye world.\n'} },
      { op: "comparison.present", input: { action: 'close' }, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'show_changes then undo',
    document: '# Title\n\nHello world.\n',
    expectText: '# Title\n\nHello world.\n',
    steps: [
      { op: "document.find", input: {scope: 'source', query: 'Hello'}, bind: { h: 'matches[0].handle' } },
      { op: "document.edit", input: { edits: [{ context_handle: '$h', text: 'Goodbye' }] }, bind: { ch: 'act.id' } },
      { op: "comparison.present", input: {target: {kind: 'act', act_id: '$ch'}, action: 'show'}, expect: { outcome: 'ok' } },
      { op: "document.undo", input: {target: {kind: 'act', act_id: '$ch'}}, expect: { outcome: 'applied' } },
    ],
  },
  {
    name: 'outline then read a heading',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "document.outline", input: {}, bind: { r: 'items[0].ref' }, expect: { outcome: 'ok' } },
      { op: "document.read", input: {target: {kind: 'source', ref: '$r'}}, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'wait is unavailable headless',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "document.wait_for_user", input: { mode: 'message' }, expect: { outcome: 'refused' } },
    ],
  },
  {
    name: 'save is refused without a destination',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "document.save", input: {}, expect: { outcome: 'refused' } },
    ],
  },
  {
    name: 'unknown tool is invalid, not refused',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: 'compare.read_change', input: { change_id: 'diff_1' }, expect: { outcome: 'invalid' } },
    ],
  },
  {
    name: 'retired compare.get_context is operation_unknown',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: 'compare.get_context', input: {}, expect: { outcome: 'invalid' } },
    ],
  },
  {
    name: 'retry of the same compare action replays',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", bind: {compare: 'compareId'}, input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, invocationKey: 'k-open', expect: { outcome: 'ok' } },
      { op: "comparison.present", bind: {compare: 'compareId'}, input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, invocationKey: 'k-open', expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'retry of compare with a different action collides',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, bind: { compare: 'compareId', cid: 'items[0].change_id' } },
      { op: "comparison.present", input: {action: 'close'}, invocationKey: 'k-act', expect: { outcome: 'ok' } },
      { op: "comparison.present", input: {action: 'open', text: 'Another alternative.'}, invocationKey: 'k-act', expect: { outcome: 'invalid' } },
    ],
  },
  {
    id: 'one-experience-turn-undo-v1',
    name: 'turn Undo keeps a later independent edit',
    document: '# Title\n\nHello world.\n',
    expectText: '# Heading\n\nHello world.\n',
    steps: [
      { op: "document.find", input: {scope: 'source', query: 'Hello'}, bind: {h: 'matches[0].handle'} },
      { op: "document.edit", input: {edits: [{context_handle: '$h', text: 'Goodbye'}], turn_id: 'greeting', label: 'Greeting'}, expect: {outcome: 'applied'} },
      { op: "document.find", input: {scope: 'source', query: 'world'}, bind: {h: 'matches[0].handle'} },
      { op: "document.edit", input: {edits: [{context_handle: '$h', text: 'everyone'}], turn_id: 'greeting'}, expect: {outcome: 'applied'} },
      { op: "document.find", input: {scope: 'source', query: 'Title'}, bind: {h: 'matches[0].handle'} },
      { op: "document.edit", input: {edits: [{context_handle: '$h', text: 'Heading'}]}, expect: {outcome: 'applied'} },
      { op: "comparison.present", input: {action: 'show', target: {kind: 'turn', turn_id: 'greeting'}}, expect: {outcome: 'ok'} },
      { op: "document.undo", input: {target: {kind: 'turn', turn_id: 'greeting'}}, expect: {outcome: 'applied'} },
    ],
    verify(k, outputs) {
      assert.deepEqual(new Set(outputs[7].act.reverses), new Set([outputs[1].act.id, outputs[3].act.id]));
    },
  },
  {
    name: 'reveal a comparison leaves source unchanged',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "comparison.present", input: {action: 'open', text: '# Title\n\nGoodbye world.\n'}, bind: { compare: 'compareId', cid: 'items[0].change_id' } },
      { op: "editor.reveal", input: { context_handle: '$cid' }, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'open_text replaces the working document',
    document: '# Title\n\nHello world.\n',
    expectText: '# Other\n',
    steps: [
      { op: "document.replace", input: {expected_document_id: 'doc_eval', expected_revision: 0, text: '# Other\n' }, expect: { outcome: 'applied' } },
    ],
  },
  {
    name: 'get_outline stays a separate tool from find',
    document: '# Title\n\nHello world.\n',
    expectText: 'unchanged',
    steps: [
      { op: "document.outline", input: {}, expect: { outcome: 'ok' } },
      { op: "document.find", input: {scope: 'source', query: 'Title'}, expect: { outcome: 'ok' } },
    ],
  },
  {
    name: 'first result: make this a working document',
    document: '',
    expectText: workingText,
    host: {createReturn: async () => ({outcome: 'ok', return_url: returnURL, return_id: 'ret_eval',
      return_expires_at: '2023-11-15T22:13:20.000Z', max_bytes: 25 * 1024 * 1024})},
    steps: [
      {op: "document.replace", input: {expected_document_id: 'doc_eval', expected_revision: 0,text: workingText, filename: 'working-plan.md'}, expect: {outcome: 'applied'}},
      {op: "document.observe", expect: {outcome: 'ok'}},
      {op: "document.read", input: {target: {kind: 'source'}}, expect: {outcome: 'ok', text: workingText, complete: true}},
      {op: 'document.create_return', expect: {outcome: 'ok', return_url: returnURL}},
    ],
    verify(k, results) {
      assert.deepEqual(results[1].surface, {kind: 'headless', next: 'deliver_page'});
      const delivered = unwrap(wrap(fullPage, results[2].text, 'working-plan.md', {
        return: results[3].return_url, return_expires_at: results[3].return_expires_at}));
      assert.equal(delivered.text, workingText); assert.equal(delivered.name, 'working-plan.md');
      assert.equal(delivered.return, returnURL); assert.equal(delivered.return_expires_at, results[3].return_expires_at);
      assert.equal(k.snapshot().text, delivered.text);
    },
  },
  {
    id: 'one-experience-portable-before-v1',
    name: 'first result: correct one spelling and carry its before',
    document: voiceText,
    expectText: voiceText.replace('recieve', 'receive'),
    steps: [
      {op: "document.observe", expect: {outcome: 'ok'}},
      {op: "document.find", input: {scope: 'source', query: 'recieve'}, bind: {h: 'matches[0].handle'}, expect: {outcome: 'ok'}},
      {op: "document.read", input: {target: {kind: 'source', context_handle: '$h'}}, expect: {outcome: 'ok', text: 'recieve'}},
      {op: "document.edit", input: {edits: [{context_handle: '$h', text: 'receive'}], label: 'Spelling'}, expect: {outcome: 'applied'}},
    ],
    verify(k, results) {
      const state = k.snapshot(), act = results[3].act;
      assert.equal(act.label, 'Spelling'); assert.equal(state.journal.at(-1).id, act.id);
      assert.equal(state.text, voiceText.replace('recieve', 'receive'));
      const delivered = unwrap(wrap(fullPage, state.text, 'invitation.md', {base: voiceText}));
      assert.equal(delivered.text, state.text); assert.equal(delivered.comparisonBase.text, voiceText);
    },
  },
  {
    name: 'first result: check it before I send it',
    document: deliveryText,
    expectText: 'unchanged',
    steps: [
      {op: "document.observe", input: {facets: ['structure']}, expect: {outcome: 'ok'}},
      {op: "document.find", input: {scope: 'source', query: 'Delivery is guaranteed within 24 hours.'}, bind: {h: 'matches[0].handle'}, expect: {outcome: 'ok'}},
      {op: "document.read", input: {target: {kind: 'source', context_handle: '$h'}}, expect: {outcome: 'ok', text: 'Delivery is guaranteed within 24 hours.'}},
    ],
    verify(k, results) {
      const context = results[0];
      assert.equal(context.layout.malformed, 1); assert.equal(context.layout.complete, true);
      assert.equal(context.images.total, 1); assert.equal(context.images.profiles.embedded, 1);
      assert.equal(context.images.complete, true);
      const delivered = unwrap(wrap(fullPage, k.snapshot().text, 'dispatch.md'));
      assert.equal(delivered.text, deliveryText);
      return {checked: ['complete layout and image indexes', 'exact source round trip'],
        flagged: [{kind: 'malformed_layout', count: context.layout.malformed},
          {kind: 'unsupported_claim', text: results[2].text}],
        notChecked: ['factual truth', 'image rendering', 'remote links', 'save on the person’s device']};
    },
  },
];

const results = [];
for (const task of tasks) results.push(await run(task));
const completed = results.filter(r => r.completed).length;
const wrong = results.reduce((n, r) => n + r.wrong, 0);
const retries = results.reduce((n, r) => n + r.retries, 0);
for (const r of results) {
  console.log((r.completed ? 'PASS' : 'FAIL') + ' ' + r.name + (r.wrong ? ' wrong-tool=' + r.wrong : '') + (r.retries ? ' retries=' + r.retries : ''));
  if (!r.completed) for (const c of r.calls) console.log('     ' + c.op + ' ' + c.kind + (c.reason ? ' ' + c.reason : ''));
  if (r.detail) console.log('     ' + r.detail);
  if (r.delivery) console.log('     delivery report: ' + JSON.stringify(r.delivery));
}

const exercised = new Set(results.flatMap(r => r.calls.map(c => c.op)));
const measured = {tasks: results.length, completed, wrongTool: wrong, retries,
  toolCount: TOOLS.length, exercisedAdvertisedTools: TOOLS.filter(t => exercised.has(t.name)).length,
  unexercisedTools: TOOLS.filter(t => !exercised.has(t.name)).map(t => t.name),
  schemaBytes, tokenMeasurement: 'Use tools/catalog-tokens.mjs for actual tokenizer measurements'};
console.log('---');
console.log('mode: hand-written trajectories against current createKernel and page wrapper; host commit/reveal/return are doubles; no live model or browser');
console.log('activation fixture: ' + activation.cases.length + ' expected verdicts (' + activationKinds.direct + ' direct, ' + activationKinds.indirect + ' indirect, ' + activationKinds.negative + ' negative); no host activation run');
for (const item of activation.cases) console.log('EXPECT ' + (item.activate ? 'activate' : 'stay in conversation') + ' ' + item.id + ': ' + item.prompt);
if (results.slice(-3).every(row => row.completed)) console.log('delivery: exact source and return address; immediate act and exact before; malformed layout flagged and unsupported claim unverified');
console.log('current core catalog:', JSON.stringify(measured));
console.log('historical comparison: NOT RUN; this script measures current scripted trajectories only.');
console.log('result:', results.length > 0 && completed === results.length ? 'PASS scripted trajectories (not all tools covered)' : 'FAIL');
process.exit(results.length > 0 && completed === results.length ? 0 : 1);
