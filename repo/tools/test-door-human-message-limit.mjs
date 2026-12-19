// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';
import * as contracts from '../agent/operation-contracts.mjs';
import * as catalog from '../agent/catalog.mjs';
import {validateInput} from '../agent/validate-input.mjs';

const files = Object.fromEntries(['agent/operation-contracts.mjs', 'agent/catalog.mjs', 'agent/apps.js', 'mcp/worker.mjs', 'editor/engine.js', 'editor/agent-bar.js', 'editor/ui.html']
  .map(path => [path, readFileSync(new URL('../' + path, import.meta.url), 'utf8')]));
const source = path => files[path];
function ownerFunction(path, name, read = source) {
  const text = read(path), found = new RegExp('(?:async )?function ' + name + '\\(').exec(text);
  assert.ok(found, path + ' owns ' + name);
  const node = acorn.parseExpressionAt(text, found.index, {ecmaVersion: 'latest'});
  return text.slice(node.start, node.end);
}
function between(path, start, end, read = source) {
  const text = read(path), from = text.indexOf(start), to = text.indexOf(end, from);
  assert.ok(from >= 0 && to > from, path + ' owns the requested operation');
  return text.slice(from, to);
}
const workerMessage = read => between('mcp/worker.mjs', "    if (operation === 'document.human_message') {", "    if (operation === 'document.material_ack') {", read);

function humanMessageLimitFaults(read = source) {
  const owner = 'repo/agent/operation-contracts.mjs', faults = [];
  const refuse = path => faults.push(path + ': read ' + owner + ' for the shared human-message limit');
  const schema = read('agent/operation-contracts.mjs').split('\n').find(line => line.includes("tool('document.human_message'"));
  if (!/text:\s*\{\s*\.\.\.string\(HUMAN_MESSAGE_CODE_POINTS\)/.test(schema || '')) refuse('agent/operation-contracts.mjs');
  const scopes = [
    ['agent/apps.js', 'sendMessage'],
    ['editor/agent-bar.js', '_rapierMessageQueueAdd'],
    ['editor/agent-bar.js', '_rapierWaitForUser'],
    ['editor/agent-bar.js', '_rapierBindAgentNoteInput'],
  ];
  for (const [path, name] of scopes) {
    let text;
    try { text = ownerFunction(path, name, read); } catch { refuse(path + ' ' + name); continue; }
    if (!text.includes('clipHumanMessage(') || /\b(?:1500|2000)\b|\.slice\(0,\s*(?:\d|_RAPIER_WAIT_TEXT_LIMIT|HUMAN_MESSAGE_CHARS)/.test(text)) refuse(path + ' ' + name);
  }
  const worker = read('mcp/worker.mjs'), body = workerMessage(read);
  if (!body.includes('clipHumanMessage(') || /\bHUMAN_MESSAGE_(?:CHARS|CODE_POINTS)\s*=\s*\d/.test(worker) ||
      /\.slice\(0,\s*(?:\d|HUMAN_MESSAGE_CHARS)/.test(body)) refuse('mcp/worker.mjs');
  const input = read('editor/ui.html').match(/<input\b[^>]*\bid="agent-row-note-input"[^>]*>/)?.[0];
  if (!input || /\bmaxlength\s*=/i.test(input)) refuse('editor/ui.html agent-row-note-input');
  return faults;
}

test('F10: every human-message owner reads the shared contract', () => {
  assert.deepEqual(humanMessageLimitFaults(), []);
});

test('F10 refuses a second message limit and names its owner', t => {
  const mutations = [
    ['agent/operation-contracts.mjs', text => text.replace('...string(HUMAN_MESSAGE_CODE_POINTS)', '...string(2000)')],
    ['agent/apps.js', text => text.replace('async function sendMessage(text, referent) {', 'async function sendMessage(text, referent) {\n    text = text.slice(0, 2000);')],
    ['mcp/worker.mjs', text => text + '\nconst HUMAN_MESSAGE_CHARS = 2000;\n'],
    ['editor/agent-bar.js', text => text.replace('function _rapierMessageQueueAdd(text, referent) {', 'function _rapierMessageQueueAdd(text, referent) {\n\ttext = text.slice(0, 2000);')],
    ['editor/agent-bar.js', text => text.replace('clipHumanMessage(input.value)', 'clipHumanMessage(input.value.slice(0, 2000))')],
    ['editor/ui.html', text => text.replace('id="agent-row-note-input"', 'id="agent-row-note-input" maxlength="2000"')],
  ];
  for (const [path, mutate] of mutations) {
    const changed = mutate(source(path));
    assert.notEqual(changed, source(path), path + ' mutation took effect');
    const faults = humanMessageLimitFaults(file => file === path ? changed : source(file));
    assert.ok(faults.some(line => line.startsWith(path) && line.includes('repo/agent/operation-contracts.mjs')), path);
    t.diagnostic(faults.find(line => line.startsWith(path)));
  }
});

const lengths = [1999, 2000, 2001];
const expected = text => ({text: [...text].slice(0, 2000).join(''), truncated: [...text].length > 2000});

test('the host schema and shared helper count code points, including the non-BMP boundary', () => {
  assert.equal(contracts.HUMAN_MESSAGE_CODE_POINTS, 2000);
  assert.equal(catalog.clipHumanMessage, contracts.clipHumanMessage, 'the page catalog exposes the owner unchanged');
  const schema = contracts.HOST_TOOLS.find(tool => tool.name === 'document.human_message').inputSchema.properties.text;
  assert.equal(schema.maxLength, contracts.HUMAN_MESSAGE_CODE_POINTS);
  for (const letter of ['x', '😀']) for (const count of lengths) {
    const text = letter.repeat(count);
    if (count <= 2000) assert.doesNotThrow(() => validateInput(schema, text));
    else assert.throws(() => validateInput(schema, text), {code: 'invalid_arguments'});
    assert.deepEqual(contracts.clipHumanMessage(text), expected(text));
  }
  const mixed = 'a'.repeat(1999) + '😀' + 'z';
  assert.deepEqual(contracts.clipHumanMessage(mixed), {text: mixed.slice(0, -1), truncated: true});
});

test('the Apps client sends the complete permitted message through its real transport owner', async () => {
  const sent = [];
  const send = new Function('globalThis', 'sent', `
    const base = {}, closed = false, withheld = false, token = 'document';
    const call = async (name, args) => { sent.push({name, args}); return {outcome: 'ok'}; };
    const captureIncoming = () => {}, toolData = value => value, announceAsk = () => {}, schedule = () => {}, object = value => !!value;
    ${ownerFunction('agent/apps.js', 'sendMessage')}
    return sendMessage;
  `)({RapierAgentCatalog: catalog}, sent);
  for (const count of lengths) {
    const text = '😀'.repeat(count);
    assert.equal((await send(text, {revision: 2})).outcome, 'ok');
    assert.equal(sent.at(-1).name, 'document.human_message');
    assert.equal(sent.at(-1).args.text, expected(text).text);
    assert.deepEqual(sent.at(-1).args.referent, {revision: 2});
  }
});

function workerDelivery(text, waiting) {
  const declarations = source('mcp/worker.mjs').match(/^const HUMAN_MESSAGE_(?:CHARS|KEEP) = .*;$/gm)?.join('\n') || '';
  return new Function('contracts', 'text', 'waiting', `
    const {clipHumanMessage} = contracts;
    ${declarations}
    const head = {version: 0}, args = {text}, operation = 'document.human_message', state = {};
    let answered;
    const current = () => ({}), envelope = value => value, mintId = () => 'message';
    const admitHumanReferent = value => value, resolveHumanReferent = value => value;
    const owner = {ctx: {storage: {kv: {put() {}}}}, returnWaiter: waiting ? {mode: 'message', askId: 'ask', finish(value) { answered = value; return true; }} : null};
    const receipt = (function () { ${workerMessage()} }).call(owner);
    return {receipt, message: answered || head.humanMessages[0]};
  `)(contracts, text, waiting);
}

test('the Worker preserves the same code-point boundary in waiting and queued messages', () => {
  for (const waiting of [false, true]) for (const count of lengths) {
    const text = '😀'.repeat(count), {receipt, message} = workerDelivery(text, waiting);
    assert.equal(receipt.delivered, waiting ? 'answered' : 'queued');
    assert.deepEqual({text: message.text, truncated: message.truncated}, expected(text));
  }
});

function editor() {
  class Input extends EventTarget { value = ''; }
  const input = new Input(), form = new EventTarget();
  const document = {getElementById: id => id === 'agent-row-note-input' ? input : id === 'agent-row-note' ? form : null};
  const names = ['_rapierMessageQueueHere', '_rapierMessageQueueAdd', '_rapierMessageQueueTake', '_rapierMessageDelivery',
    '_rapierWaitDispose', '_rapierWaitForUser', '_rapierWaitEditResolution', '_rapierWaitSelectionResult'];
  const bindNote = source('editor/agent-bar.js').includes('function _rapierBindAgentNoteInput(')
    ? ownerFunction('editor/agent-bar.js', '_rapierBindAgentNoteInput') : '';
  const declarations = [source('editor/engine.js'), source('editor/agent-bar.js')].join('\n').match(/^const _RAPIER_(?:WAIT_[A-Z_]+|MESSAGE_QUEUE_LIMIT) = [^;\n]+;/gm).join('\n');
  return new Function('globalThis', 'document', 'input', 'form', `
    ${declarations}
    const rapier = {identity: {authority: 'document', epoch: 0}, access: {readOnly: false}};
    const _rapierWaitRuntime = {pending: null}, _rapierMessageQueue = {authority: 'document', epoch: 0, minted: 0, dropped: 0, messages: []};
    let _rapierAgentNoteComposing = false;
    const _rapierNow = () => 1, _rapierDocumentIdentity = () => ({}), _rapierIdentityIsCurrent = () => true, _rapierFlatSurface = () => false;
    const _rapierAgentBarRender = () => {}, _rapierAgentNoteShow = () => {}, _rapierAgentNoteRetire = () => {}, _rapierAgentBarMarkConnected = () => {}, showToast = () => {};
    const _rapierMessageReferentFreeze = () => ({revision: 1}), _rapierMessageReferentResolve = value => value, _rapierHostedSend = () => false;
    const _rapierWaitPendingHere = () => _rapierWaitRuntime.pending;
    const setInterval = () => 1, clearInterval = () => {}, cancelAnimationFrame = () => {};
    let selection;
    const _rapierCurrentSelectionTarget = () => selection, _rapierMintContextHandleFromTarget = target => ({id: 'context', target}), _rapierWaitTargetProjection = record => record.target;
    ${names.map(name => ownerFunction('editor/agent-bar.js', name)).join('\n')}
    ${bindNote}
    ${between('editor/agent-bar.js', "document.getElementById('agent-row-jump')?.addEventListener('click'", '\nfunction _rapierHostedTalk()')}
    return {input, form, add: _rapierMessageQueueAdd, take: _rapierMessageQueueTake,
      wait: () => _rapierWaitForUser({event: 'message', timeout_ms: 1000}, {signal: new AbortController().signal}),
      reply: text => _rapierWaitRuntime.pending.reply(text),
      select: text => { selection = {text, selectedLength: text.length}; return _rapierWaitSelectionResult({selectionMoved: true}); },
      edit: (before, after) => _rapierWaitEditResolution(null, before, after)};
  `)({RapierAgentCatalog: catalog}, document, input, form);
}

test('the editor queues and answers complete messages at the shared code-point boundary', async () => {
  const page = editor();
  for (const count of lengths) {
    const text = '😀'.repeat(count);
    page.add(text); const queued = page.take();
    assert.deepEqual({text: queued.text, truncated: queued.truncated}, expected(text));
    const waiting = page.wait(); page.reply(text); const answer = await waiting;
    assert.deepEqual({text: answer.text, truncated: answer.truncated}, expected(text));
  }
});

test('the note input uses the shared limit without cutting an IME composition', () => {
  const page = editor();
  for (const count of lengths) {
    page.input.value = '😀'.repeat(count); page.input.dispatchEvent(new Event('input'));
    assert.equal(page.input.value, '😀'.repeat(Math.min(count, 2000)));
  }
  page.input.dispatchEvent(new Event('compositionstart'));
  page.input.value = '😀'.repeat(2001); page.input.dispatchEvent(new Event('input'));
  assert.equal(page.input.value, '😀'.repeat(2001));
  page.input.dispatchEvent(new Event('compositionend'));
  assert.equal(page.input.value, '😀'.repeat(2000));
  page.form.dispatchEvent(new Event('submit', {cancelable: true}));
  assert.equal(page.take().text, '😀'.repeat(2000));
  assert.equal(page.input.value, '');
});

test('selection and edit context retain their separate 1500 UTF-16-unit budget', () => {
  const page = editor(), text = '😀'.repeat(1000);
  const selection = page.select(text);
  assert.equal(selection.text, text.slice(0, 1500));
  assert.equal(selection.text.length, 1500);
  assert.equal(selection.truncated, true);
  const edit = page.edit(text, text);
  assert.equal(edit.before, text.slice(0, 750));
  assert.equal(edit.after, text.slice(0, 750));
  assert.equal(edit.truncated, true);
});
