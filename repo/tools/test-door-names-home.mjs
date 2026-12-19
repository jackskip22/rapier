// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {stubRuntime, appsRpc, rpc, toolValue, realBudgetBinding, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';

const SAVE_YOUR_WORK = 'Save your work to your own storage: Rapier lets a document go after about half a minute with no call.';
const DAY = 24 * 60 * 60 * 1000;

function door(overrides = {}) {
  const env = stubRuntime({FIXTURE_KIND: 'oauth', BUDGET: realBudgetBinding(), DOOR_KEEPS_NOTHING: '1', ...overrides});
  const writes = [];
  const budgets = env.BUDGET, get = budgets.get.bind(budgets);
  budgets.get = id => {
    const object = get(id);
    if (String(id).startsWith('owner-documents:') && !object.__counted) {
      object.__counted = true;
      const fetch = object.fetch.bind(object);
      object.fetch = async request => {
        const body = await request.clone().json().catch(() => null);
        if (body?.op && body.op !== 'list') writes.push(body);
        return fetch(request);
      };
    }
    return object;
  };
  return {env, writes};
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const rows = env => [...env.BUDGET.__budgets].filter(([id]) => id.startsWith('owner-documents:'))
  .flatMap(([, object]) => object.ctx.storage.kv.list({prefix: 'd:'}).map(([, row]) => row));
const forget = env => { for (const id of env.__instances.keys()) env.__instances.delete(id); };
const anotherChat = {'X-Rapier-Witness-Chat': 'second'};

async function made(env, text = '# Plan\n\nAlpha.\n', filename = 'plan.md') {
  const opened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {text, filename}});
  const value = toolValue(opened.result);
  return {document: value.document, value, editorKey: await editorKeyFromPage(env, value.document)};
}
const saved = (env, document, editorKey, fileId, revision) =>
  rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey, saved: {file_id: fileId, revision}}});

test('a saved document opens by name from another chat as its saved copy once the Door no longer holds it', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env);
  const noted = await saved(env, document, editorKey, 'file-Plan123', 0);
  assert.equal(noted.result.isError, undefined, JSON.stringify(noted.result).slice(0, 300));
  await settle();
  const [row] = rows(env);
  assert.deepEqual({name: row.name, fileId: row.saved.fileId, revision: row.saved.revision}, {name: 'plan.md', fileId: 'file-Plan123', revision: 0});
  assert.doesNotMatch(JSON.stringify(rows(env)), /Alpha/, 'no document text on the list');
  const realNow = Date.now;
  Date.now = () => realNow() + 120000;
  try {
    forget(env);
    const reopened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat);
    assert.equal(reopened.result.isError, undefined, JSON.stringify(reopened.result).slice(0, 400));
    const value = toolValue(reopened.result);
    assert.equal(value.outcome, 'not_held');
    assert.equal(value.saved_copy.file_id, 'file-Plan123');
    assert.equal(value.saved_copy.revision, 0);
    const words = JSON.stringify(reopened.result);
    assert.match(value.message, /^Rapier no longer holds "plan.md"\./);
    assert.match(words, /saved copy is ChatGPT file file-Plan123 \(revision 0\), and open \{file:\{file_id\}\} opens it\./);
    assert.doesNotMatch(words, /;/);
  } finally { Date.now = realNow; }
  assert.equal(rows(env).length, 1, 'the saved row stays after the Door forgot the document');
});

test('while the Door holds the document, open by name opens it, says so, and names no false expiry', async () => {
  const {env} = door();
  const {document, editorKey, value: created} = await made(env);
  assert.equal(created.expiresAt, undefined, 'a memory-only document has no 30-day expiry');
  await saved(env, document, editorKey, 'file-Plan123', 0);
  await settle();
  const reopened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
  assert.equal(reopened.document.slice(0, 26), document.slice(0, 26), 'the same document');
  assert.notEqual(reopened.outcome, 'not_held');
  assert.equal(reopened.expiresAt, undefined);
  assert.ok(reopened.message.includes(SAVE_YOUR_WORK), reopened.message);
  const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
  assert.equal(read.expiresAt, undefined);
});

test('a stored document still names its real expiry', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth', BUDGET: realBudgetBinding()});
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Old\n', filename: 'old.md'}})).result);
  assert.ok(Date.parse(opened.expiresAt) > Date.now());
  assert.doesNotMatch(opened.message, /Save your work/);
});

test('without a saved copy, a forgotten document is not found by name, as before', async () => {
  const {env} = door();
  await made(env);
  await settle();
  forget(env);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
  assert.equal(value.reason, 'document_not_found');
});

test('the newest save leads home, and one list write a minute at most', async () => {
  const {env, writes} = door();
  const {document, editorKey} = await made(env);
  await settle();
  const before = writes.length;
  await saved(env, document, editorKey, 'file-One', 0);
  await settle();
  assert.equal(writes.length - before, 1);
  await saved(env, document, editorKey, 'file-One', 0);
  await saved(env, document, editorKey, 'file-Two', 3);
  await settle();
  assert.equal(writes.length - before, 1, 'the second save in the same minute waits');
  const object = [...env.__instances.values()].find(row => row.savedTimer);
  assert.ok(object, 'the later save is written when the minute ends');
  clearTimeout(object.savedTimer); object.savedTimer = null;
  await object.writeSavedCopy();
  await settle();
  assert.equal(writes.length - before, 2);
  forget(env);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
  assert.equal(value.saved_copy.file_id, 'file-Two');
  assert.equal(value.saved_copy.revision, 3);
});

test('only the editor names a saved copy, and an odd file id is not kept', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env);
  const agent = await appsRpc(env, 'tools/call', {name: 'document.sync', arguments: {document, saved: {file_id: 'file-X', revision: 0}}});
  assert.ok(agent.error || agent.result?.isError === true, 'an agent cannot: ' + JSON.stringify(agent).slice(0, 200));
  const forged = await saved(env, document, 'ek1.forged.1.x', 'file-X', 0);
  assert.ok(forged.error || forged.result?.isError === true, 'a forged key cannot');
  await saved(env, document, editorKey, 'file id with spaces', 0);
  await settle();
  assert.equal(rows(env).every(row => !row.saved), true);
});

test('a saved row is kept 30 days after its last use, then goes', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env);
  await saved(env, document, editorKey, 'file-Plan123', 0);
  await settle();
  const object = [...env.BUDGET.__budgets].find(([id]) => id.startsWith('owner-documents:'))[1];
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 29 * DAY;
    forget(env);
    assert.equal(toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result).outcome, 'not_held');
    Date.now = () => realNow() + 61 * DAY;
    await object.alarm();
    assert.equal(rows(env).length, 0, 'gone after its time');
  } finally { Date.now = realNow; }
});

test('list writes for an hour of work on one document: one at creation and one per save', async () => {
  const {env, writes} = door();
  const {document, editorKey} = await made(env);
  let revision = 0;
  const realNow = Date.now, start = realNow();
  try {
    for (let minute = 0; minute < 60; minute++) {
      Date.now = () => start + minute * 60000;
      const edit = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision, changes: [{after: 'Alpha.\n', insert: 'Line ' + minute + '.\n'}]}})).result);
      assert.equal(edit.outcome, 'applied', JSON.stringify(edit).slice(0, 200));
      revision = edit.revision;
      if (minute % 5 === 0) await saved(env, document, editorKey, 'file-Save' + minute, revision);
    }
  } finally { Date.now = realNow; }
  await settle();
  const perHour = writes.length;
  console.log('# owner-documents row writes for one document over an hour of work (60 edits, 12 saves): ' + perHour);
  assert.ok(perHour <= 13, 'at most one at creation and one per save: ' + perHour);
});

test('the tools every host lists are unchanged: the saved copy rides the editor\'s own sync', async () => {
  const env = stubRuntime();
  for (const call of [appsRpc, rpc]) {
    const listed = (await call(env, 'tools/list', {})).result;
    assert.equal(listed.tools.some(tool => tool.name.startsWith('document.')), false);
    assert.equal(createHash('sha256').update(JSON.stringify(listed)).digest('hex'), '3b2711741e86c728ee300ce183c3ecf07fd44fb12b02c09cc4491f9e07671960',
      'tools/list as on app/next b0bf592dd6f');
  }
});

test('a save the minute held back is written by the next call even if its timer never runs', async () => {
  const {env, writes} = door();
  const {document, editorKey} = await made(env);
  await saved(env, document, editorKey, 'file-One', 0);
  await saved(env, document, editorKey, 'file-Two', 1);
  await settle();
  const object = [...env.__instances.values()].find(row => row.savedTimer);
  clearTimeout(object.savedTimer); object.savedTimer = null;
  const before = writes.length;
  const realNow = Date.now;
  Date.now = () => realNow() + 61000;
  try {
    await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
    await settle();
    assert.equal(writes.length - before, 1);
    assert.equal(writes.at(-1).saved.fileId, 'file-Two');
    forget(env);
    const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
    assert.equal(value.saved_copy.file_id, 'file-Two');
  } finally { Date.now = realNow; }
});

test('a document made before the person connected gets its saved copy on their list too', async () => {
  const {env} = door({FIXTURE_KIND: 'anonymous'});
  const {document, editorKey} = await made(env, '# Notes\n\nBefore connecting.\n', 'notes.md');
  await saved(env, document, editorKey, 'file-Notes1', 0);
  env.FIXTURE_KIND = 'oauth';
  const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
  assert.match(read.text, /Before connecting/);
  await settle();
  const [row] = rows(env);
  assert.equal(typeof row.kept, 'string', 'kept on the person\'s list');
  assert.equal(row.saved?.fileId, 'file-Notes1', 'with the save made before the agent\'s call');
  assert.doesNotMatch(JSON.stringify(rows(env)), /Before connecting/);
  forget(env);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'notes.md'}}, anotherChat)).result);
  assert.equal(value.outcome, 'not_held', JSON.stringify(value).slice(0, 300));
  assert.equal(value.saved_copy.file_id, 'file-Notes1');
});

test('a kept document saved after the agent\'s call is on the list as soon as it is saved', async () => {
  const {env} = door({FIXTURE_KIND: 'anonymous'});
  const {document, editorKey} = await made(env, '# Notes\n\nBefore connecting.\n', 'notes.md');
  env.FIXTURE_KIND = 'oauth';
  await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
  await settle();
  assert.equal(rows(env)[0].saved, undefined);
  await saved(env, document, editorKey, 'file-Notes2', 0);
  await settle();
  assert.equal(rows(env)[0].saved?.fileId, 'file-Notes2');
});

test('the newest save survives the Door forgetting a held-back write: the view sends it again on its next sync', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env);
  const view = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  await saved(env, document, editorKey, 'file-One', 0);
  await saved(env, document, editorKey, 'file-Two', 0);
  await settle();
  for (const object of env.__instances.values()) { clearTimeout(object.savedTimer); object.savedTimer = null; }
  forget(env);
  const restored = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document, editorKey, documentId: view.documentId,
    revision: view.revision, filename: view.filename, docKind: view.docKind, text: view.text}});
  assert.equal(toolValue(restored.result).outcome, 'restored');
  await saved(env, document, editorKey, 'file-Two', 0);
  await settle();
  forget(env);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
  assert.equal(value.saved_copy.file_id, 'file-Two');
});

test('the view sends its newest saved copy on every sync to the Door', async () => {
  const {readFileSync} = await import('node:fs');
  const source = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
  const sync = source.slice(source.indexOf('  async function sync(force = false) {'), source.indexOf('if (!ensureResult(result)) return false;', source.indexOf('  async function sync(force = false) {')));
  assert.match(sync, /librarySaved\.get\(base\.documentId\)/);
  assert.match(sync, /call\('document\.sync',\s*saved && Number\.isSafeInteger\(saved\.revision\) \? \{\.\.\.args, saved: \{file_id: saved\.fileId, revision: saved\.revision\}\} : args\)/);
});

test('every open answer tells the agent to save its work, and names the quiet time', async () => {
  const {env} = door();
  const {value} = await made(env);
  assert.match(value.message, /Save your work to your own storage: Rapier lets a document go after about half a minute with no call\./);
  assert.doesNotMatch(value.message, /90 seconds/);
  assert.doesNotMatch(value.message, /;/);
});

test('a call by document value on a forgotten page answers with the same saved copy as open by name', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env);
  await saved(env, document, editorKey, 'file-Plan123', 0);
  await settle();
  forget(env);
  const realNow = Date.now;
  Date.now = () => realNow() + 10000;
  try {
    const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
    assert.equal(read.reason, 'document_unavailable');
    assert.equal(read.saved_copy?.file_id, 'file-Plan123', JSON.stringify(read).slice(0, 300));
    assert.match(read.hint, /saved copy is ChatGPT file file-Plan123 \(revision 0\)/);
  } finally { Date.now = realNow; }
});

test('a failed list write is tried again with the next save of the same file', async () => {
  const {env, writes} = door();
  const {document, editorKey} = await made(env);
  await settle();
  const object = [...env.BUDGET.__budgets].find(([id]) => id.startsWith('owner-documents:'))[1];
  const fetch = object.fetch;
  object.fetch = async () => new Response('down', {status: 503});
  await saved(env, document, editorKey, 'file-Plan123', 0);
  await settle();
  object.fetch = fetch;
  assert.equal(rows(env)[0].saved, undefined);
  await saved(env, document, editorKey, 'file-Plan123', 0);
  await settle();
  assert.equal(rows(env)[0].saved?.fileId, 'file-Plan123');
});

test('two saved documents with one name are both named', async () => {
  const {env} = door();
  const one = await made(env, '# One\n', 'plan.md');
  await saved(env, one.document, one.editorKey, 'file-One', 0);
  const two = await made(env, '# Two\n', 'plan.md');
  await saved(env, two.document, two.editorKey, 'file-Two', 0);
  await settle();
  forget(env);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'plan.md'}}, anotherChat)).result);
  assert.equal(value.outcome, 'not_held');
  assert.deepEqual(value.saved_copies.map(row => row.file_id).sort(), ['file-One', 'file-Two']);
  assert.match(value.message, /file-One/);
  assert.match(value.message, /file-Two/);
});

test('with no view, the agent hands its own copy back under the same value, and every step it is told works', async () => {
  const {env} = door();
  const {document} = await made(env, '# Plan\n\nAlpha.\n', 'plan.md');
  const edit = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: 0, changes: [{old: 'Alpha.', new: 'Beta.'}]}})).result);
  assert.equal(edit.outcome, 'applied');
  assert.match(JSON.stringify(edit), /Save your work to your own storage: Rapier lets a document go after about half a minute with no call\./);
  forget(env);
  const gone = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
  assert.equal(gone.reason, 'document_unavailable');
  assert.match(gone.hint, /call open \{document, text, filename\} with your own copy of the text, which brings it back under the same document value, then repeat this call\. With no copy, it cannot be reopened here\./);
  const back = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document, text: '# Plan\n\nBeta.\n', filename: 'plan.md'}})).result);
  assert.ok(['restored', 'resumed'].includes(back.outcome), JSON.stringify(back).slice(0, 300));
  const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
  assert.match(read.text, /Beta\./, 'the same document value reads the copy handed back');
  const again = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: read.revision, changes: [{old: 'Beta.', new: 'Gamma.'}]}})).result);
  assert.equal(again.outcome, 'applied');
  const held = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document, text: 'Other.\n', filename: 'plan.md'}})).result);
  assert.equal(held.reason, 'open_arguments_conflict');
  assert.match(held.hint, /^Rapier still holds this document, so the text was not used/);
  assert.match(toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result).text, /Gamma\./, 'a hand-back never replaces what the Door holds');
});

test('a hand-back pays the creation budget, so an invented value is not a free document', async () => {
  const {env} = door();
  const {document} = await made(env, '# Plan\n', 'plan.md');
  forget(env);
  const realTake = env.BUDGET.get;
  let asked = 0;
  env.BUDGET.get = id => { const object = realTake(id); if (String(id).startsWith('create-principal:') && !object.__counting) { object.__counting = true; const f = object.fetch.bind(object); object.fetch = request => { asked++; return f(request); }; } return object; };
  const back = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document, text: '# Plan\n', filename: 'plan.md'}})).result);
  assert.equal(back.outcome, 'restored', JSON.stringify(back).slice(0, 300));
  assert.ok(asked >= 1, 'the hand-back asked the creation budget');
});

test('an export link on a Door that keeps nothing names no false date and says to download it now', async () => {
  const {env} = door();
  const {document} = await made(env);
  const exported = await appsRpc(env, 'tools/call', {name: 'export', arguments: {document, format: 'html'}});
  const value = toolValue(exported.result);
  assert.equal(value.outcome, 'ok', JSON.stringify(value).slice(0, 300));
  assert.equal(value.artifact?.expiresAt, undefined);
  assert.equal(value.exportExpiresAt, undefined);
  assert.match(JSON.stringify(exported.result), /Download it now: the link ends when Rapier lets the document go\./);
});

test('a stored document\'s export link still names its real date', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth', BUDGET: realBudgetBinding()});
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Old\n', filename: 'old.md'}})).result);
  const value = toolValue((await appsRpc(env, 'tools/call', {name: 'export', arguments: {document: opened.document, format: 'html'}})).result);
  assert.ok(Date.parse(value.artifact?.expiresAt) > Date.now(), JSON.stringify(value).slice(0, 300));
  assert.doesNotMatch(JSON.stringify(value), /Download it now/);
});

test('a read of a document the Door let go gets the person\'s words from their open view', async () => {
  const {env} = door();
  const {document, editorKey} = await made(env, '# Plan\n\nAlpha.\n', 'plan.md');
  const view = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  const ids = [...env.__instances.keys()];
  forget(env);
  let asked = 0;
  for (const id of ids) env.DOCUMENTS.get(id).live.wanted = async () => {
    asked++;
    const back = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document, editorKey, documentId: view.documentId,
      revision: view.revision, filename: view.filename, docKind: view.docKind, text: '# Plan\n\nTyped by the person.\n'}});
    return toolValue(back.result).outcome === 'restored';
  };
  const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result);
  assert.ok(asked >= 1, 'the open view was asked for its copy');
  assert.match(read.text || '', /Typed by the person\./, 'the agent reads the person\'s words: ' + JSON.stringify(read).slice(0, 300));
  const theirs = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document, text: 'Older.\n', filename: 'plan.md'}})).result);
  assert.equal(theirs.reason, 'open_arguments_conflict', 'an agent\'s copy never takes the person\'s place');
  assert.match(toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}})).result).text, /Typed by the person\./,
    'and the read its answer names works');
});
