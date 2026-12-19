// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, shell, withHistory} from './witnesses/_notes-folder-fixture.mjs';
import * as M from '../notes/model.mjs';

test('door-notes fixture boots Notes shell with structuredClone and part faces for Door host calls', async () => {
  const index = M.reconcile(M.emptyIndex(), ['Packing.md']).index;
  const seeded = await withHistory({bodies: {'Packing.md': '# Packing\n\n- Passport\n'}, index});
  const env = fixture(seeded);
  const page = await shell(env, {history: true});
  try {
    const rows = await page.context.rapierNotesHost.find();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].file, 'Packing.md');
    const read = await page.context.rapierNotesHost.read(rows[0].note_ref);
    assert.equal(read.text, '# Packing\n\n- Passport\n');
    await new Promise(resolve => setTimeout(resolve, 20));
  } finally {
    await page.close?.();
  }
});

test('headless Workspace Notes Door refuses open {note} and export {to:"sync"} honestly with next steps', async () => {
  const {workspaceHarness} = await import('./witnesses/workspace-storage.mjs');
  const {stubRuntime, rpc, toolValue} = await import('./witnesses/_hosted-lib.mjs');
  const {parseReply} = await import('../agent/page-result.mjs');
  const h = await workspaceHarness();
  const call = async (name, args) => {
    const res = await h.call(name, args);
    return {isError: res.isError, parsed: parseReply(res.content[0].text)};
  };
  try {
    const opened = await call('open', {filename: 'scratch.md', text: '# Scratch\n'});
    const doc = opened.parsed.document;
    const created = await call('open', {document: doc, note: 'new', title: 'Packing list', text: '# Packing list\n\n- Socks\n'});
    assert.equal(created.parsed.applied, true);
    const found = await call('read', {document: doc, search: 'packing'});
    const noteRef = found.parsed.notes[0].note_ref;

    const openNote = await call('open', {document: doc, note: noteRef});
    assert.equal(openNote.isError, true);
    assert.equal(openNote.parsed.reason, 'notes_open_unavailable');
    assert.equal(openNote.parsed.found, undefined);
    assert.match(openNote.parsed.hint, /read \{note\}.*edit \{note, revision, changes\}/);

    const showNote = await call('show', {document: doc, target: 'note', note: noteRef});
    assert.equal(showNote.isError, true);
    assert.equal(showNote.parsed.reason, 'notes_open_unavailable');
    assert.match(showNote.parsed.hint, /read \{note\}/);

    const syncNote = await call('export', {document: doc, to: 'sync'});
    assert.equal(syncNote.isError, true);
    assert.equal(syncNote.parsed.reason, 'notes_sync_unavailable');
    assert.match(syncNote.parsed.hint, /directly to the store/);

    const pub = stubRuntime({FIXTURE_KIND: 'anonymous'});
    const pubDoc = toolValue((await rpc(pub, 'tools/call', {name: 'open', arguments: {text: '# Public\n'}})).result).document;
    const pubSync = toolValue((await rpc(pub, 'tools/call', {name: 'export', arguments: {document: pubDoc, to: 'sync'}})).result);
    assert.equal(pubSync.reason, 'notes_not_configured');
  } finally {
    for (const owner of h.owners.values()) owner.notesProvider?.folder.close();
  }
});

test('Notes refusals carry actionable next-step hints across read, edit and undo', async () => {
  const {workspaceHarness} = await import('./witnesses/workspace-storage.mjs');
  const {parseReply} = await import('../agent/page-result.mjs');
  const h = await workspaceHarness();
  const call = async (name, args) => parseReply((await h.call(name, args)).content[0].text);
  try {
    const doc = (await call('open', {filename: 's.md', text: '# S\n'})).document;
    const created = await call('open', {document: doc, note: 'new', title: 'Groceries', text: '# Groceries\n\n- Milk\n'});
    const badRef = await call('read', {document: doc, note: 'Groceries.md'});
    assert.equal(badRef.reason, 'notes_reference_invalid');
    assert.match(badRef.hint, /note_ref from read \{search\}/);

    const doc2 = (await call('open', {filename: 's2.md', text: '# S2\n'})).document;
    const ref2 = (await call('read', {document: doc2, search: 'groceries'})).notes[0].note_ref;
    const unread = await call('edit', {document: doc2, note: ref2, revision: created.revision, changes: [{after: '- Milk', insert: '\n- Bread'}]});
    assert.equal(unread.reason, 'notes_read_required');
    assert.match(unread.hint, /read \{note\}/);

    const missingNoteField = await call('edit', {document: doc2, revision: 0, fields: {pinned: true}});
    assert.equal(missingNoteField.reason, 'note_required');
    assert.match(missingNoteField.hint, /note_ref/);

    const readOk = await call('read', {document: doc2, note: ref2});
    const reminderRefused = await call('edit', {document: doc2, note: ref2, revision: readOk.revision, fields: {reminder: {at: 1700000000000}}});
    assert.equal(reminderRefused.reason, 'notes_reminder_app_only');
    assert.match(reminderRefused.hint, /Rapier app/);

    const badAct = await call('undo', {document: doc2, act: 'notes-source:bad:0000'});
    assert.equal(badAct.reason, 'notes_act_unavailable');
    assert.match(badAct.hint, /act.*edit or open/);
  } finally {
    for (const owner of h.owners.values()) owner.notesProvider?.folder.close();
  }
});

test('drawing, watercolor, comparison and edit refusals name valid guides, live tools and follow-on steps', async () => {
  const {stubRuntime, modernAppsRpc} = await import('./witnesses/_hosted-lib.mjs');
  const {parseReply} = await import('../agent/page-result.mjs');
  const env = stubRuntime();
  const FENCE = '\x60\x60\x60';
  const send = async (name, args) => {
    const res = await modernAppsRpc(env, 'tools/call', {name, arguments: args});
    return {isError: res.result.isError, parsed: parseReply(res.result.content[0].text)};
  };

  const badWater = await send('open', {filename: 'cliffs.md', text: '# Cliffs\n\n' + FENCE + 'rapier-water id=cliffs alt="Cliffs" paper=cold-press seed=1\n{"strokes":[{"brush":"bad"}]}\n' + FENCE + '\n'});
  assert.equal(badWater.parsed.reason, 'paint_strokes_invalid');
  assert.match(badWater.parsed.hint, /guide:"water"/);
  assert.doesNotMatch(badWater.parsed.hint, /paint guide/i);
  const waterGuide = await send('read', {guide: 'water'});
  assert.equal(waterGuide.isError, undefined);

  const badDraw = await send('open', {filename: 'arch.md', text: '# Arch\n\n' + FENCE + 'rapier-draw id=signup alt="Sign-up"\n{"figures":[{"type":"box","id":"a","label":"Start"}]}\n' + FENCE + '\n'});
  assert.equal(badDraw.parsed.reason, 'figures_invalid');
  assert.match(badDraw.parsed.hint, /guide:"draw"/);
  assert.doesNotMatch(badDraw.parsed.hint, /tool description lists/);
  const drawGuide = await send('read', {guide: 'draw'});
  assert.equal(drawGuide.isError, undefined);
  const goodDraw = await send('open', {filename: 'arch.md', text: '# Arch\n\n' + FENCE + 'rapier-draw id=signup alt="Sign-up"\n{"figures":[{"kind":"rect","id":"a","label":"Start"},{"kind":"rect","id":"b","label":"Done"},{"kind":"arrow","from":"a","to":"b"}]}\n' + FENCE + '\n'});
  assert.equal(goodDraw.parsed.outcome, 'created');
  const doc = goodDraw.parsed.document;

  const badRecipe = await send('edit', {document: doc, revision: goodDraw.parsed.revision, changes: [{after: '# Arch', insert: '\n\n' + FENCE + 'rapier-draw id=d2 alt="Bad"\n{"recipe":{"background":{"lines":true},"shapes":[]}}\n' + FENCE}]});
  assert.equal(badRecipe.parsed.reason, 'recipe_invalid');
  assert.doesNotMatch(badRecipe.parsed.hint, /document\.read/);
  assert.match(badRecipe.parsed.hint, /guide:"draw"/);

  const noChanges = await send('edit', {document: doc, revision: goodDraw.parsed.revision});
  assert.equal(noChanges.parsed.reason, 'changes_required');
  assert.match(noChanges.parsed.hint, /changes/);

  const edited = await send('edit', {document: doc, revision: goodDraw.parsed.revision, changes: [{old: '# Arch', new: '# System Architecture'}]});
  assert.equal(edited.parsed.outcome, 'applied');
  const bareCompare = await send('show', {document: doc, target: 'comparison'});
  assert.equal(bareCompare.parsed.reason, 'text_required');
  assert.match(bareCompare.parsed.hint, /act or turn_id/);
  const actCompare = await send('show', {document: doc, target: 'comparison', act: edited.parsed.act});
  assert.equal(actCompare.parsed.outcome, 'ok');
  assert.equal(actCompare.parsed.mode, 'applied_changes');
});

test('catalog and door-prompts: first calls find/edit Notes, export Word/PDF, trace logos and stay under byte ceilings', async () => {
  const {readFileSync} = await import('node:fs');
  const {mcpDescriptors, publishedSchema, UI_RESOURCE} = await import('../agent/catalog.mjs');
  const appsPublished = mcpDescriptors({uiResource: UI_RESOURCE}).map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const plainPublished = mcpDescriptors().map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const appsBytes = Buffer.byteLength(JSON.stringify({tools: appsPublished}), 'utf8');
  const plainBytes = Buffer.byteLength(JSON.stringify({tools: plainPublished}), 'utf8');
  assert.ok(appsBytes <= 14485, 'hosted tools/list bytes: ' + appsBytes);
  assert.ok(plainBytes <= 14109, 'plain tools/list bytes: ' + plainBytes);

  const byName = Object.fromEntries(appsPublished.map(t => [t.name, t]));
  assert.match(byName.read.description, /^Use this when finding or reading Notes \(search, note\)/);
  assert.match(byName.open.description, /note:"new"/);
  assert.match(byName.open.description, /Not for finding Notes/);
  assert.match(byName.edit.description, /after reading \(read guide draw or water first, paint with operation_id\)/);
  assert.match(byName.export.description, /Word DOCX, PDF or SVG/);
  assert.match(byName.read.inputSchema.properties.search.description, /note_ref/);
  assert.match(byName.show.inputSchema.properties.text.description, /act/);
  assert.match(byName.undo.inputSchema.properties.act.description, /history/);

  const prompts = JSON.parse(readFileSync(new URL('./door-prompts.json', import.meta.url), 'utf8')).prompts;
  assert.equal(prompts.length, 36);
  const ids = new Map(prompts.map(p => [p.id, p.tool]));
  assert.equal(ids.get('direct-convert-photo-jxl'), 'convert');
  assert.equal(ids.get('direct-trace-logo-svg'), 'convert');
  assert.equal(ids.get('direct-find-note'), 'read');
  assert.equal(ids.get('direct-edit-note'), 'edit');
});

test('a failed edit says how to fix it and is stored by its own reason, never as other', async () => {
  const {stubRuntime, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const {parseReply} = await import('../agent/page-result.mjs');
  const {errorCodeLabel} = await import('../mcp/use-observation.mjs');
  const rt = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const call = async (name, args) => parseReply((await rpc(rt, 'tools/call', {name, arguments: args})).result.content[0].text);
  const opened = await call('open', {text: '# Plan\n\nAlpha beta.\n\nAlpha gamma.\n', filename: 'plan.md'});
  const at = {document: opened.document, revision: opened.revision};
  const answers = {
    text_missing: await call('edit', {...at, changes: [{old: 'delta', new: 'D'}]}),
    text_ambiguous: await call('edit', {...at, changes: [{old: 'Alpha', new: 'A'}]}),
    changes_overlap: await call('edit', {...at, changes: [{old: 'Alpha beta', new: 'x'}, {old: 'beta.', new: 'y'}]}),
    revision_format: await call('edit', {...at, revision: 'v1', changes: [{old: 'beta', new: 'b'}]}),
  };
  for (const [reason, answer] of Object.entries(answers)) {
    assert.equal(answer.reason, reason);
    assert.equal(errorCodeLabel(reason), reason, reason + ' is stored by name');
    assert.match(answer.hint.replace(/ ?If Rapier failed the request, tell us with feedback\.$/, ''), /\w/, reason + ' says what to do next');
  }
  assert.match(answers.changes_overlap.hint, /Merge them into one change/);
});

test('the guides and the Door skill name only tools an agent can call', async () => {
  const {stubRuntime, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const {readFileSync} = await import('node:fs');
  const rt = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const internal = /\b(?:document|comments|comparison|editor|svg|notes)\.[a-z]+\b/;
  for (const guide of ['overview', 'draw', 'water', 'blocks']) {
    const text = (await rpc(rt, 'tools/call', {name: 'read', arguments: {guide}})).result.content.map(part => part.text).join('\n');
    assert.doesNotMatch(text.replace(/rapier-[a-z]+\.[a-z]+|[\w-]+\.(?:md|mjs|js|json|svg|png|jpg|html|txt)\b/g, ''), internal, guide);
  }
  assert.doesNotMatch(readFileSync(new URL('../skills/rapier-agent-door/SKILL.md', import.meta.url), 'utf8'), /`document\.draw`/);
});

test('edit refusals name the next call, malformed edits are invalid, and draw words fit each figure kind', async () => {
  const {HINTS} = await import('../agent/kernel.mjs');
  const {stubRuntime, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const {parseReply} = await import('../agent/page-result.mjs');
  assert.doesNotMatch(HINTS.foreground_hand_wins, /resend the same edit/);
  assert.match(HINTS.foreground_hand_wins, /call read/);
  for (const code of ['human_changed_target', 'whole_document_must_be_alone', 'change_invalid']) assert.ok(HINTS[code], code + ' has a hint');
  assert.match(HINTS.figures_invalid, /text for kind "text"/);
  assert.match(HINTS.figures_invalid, /title and members for "group"/);
  const rt = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const call = async (name, args) => parseReply((await rpc(rt, 'tools/call', {name, arguments: args})).result.content.map(part => part.text).join('\n'));
  const opened = await call('open', {text: '# Plan\n\nShe said "yes" today.\n\nAlpha beta.\n', filename: 'plan.md'});
  const at = {document: opened.document, revision: opened.revision};
  const copy = await call('open', {text: '# Plan\n\nShe said "yes" today.\n\nAlpha beta.\n', filename: 'plan.md'});
  const quotes = await call('edit', {document: copy.document, revision: copy.revision, changes: [{old: 'said “yes” today', new: 'x'}]});
  assert.equal(quotes.outcome, 'applied');
  assert.deepEqual(quotes.matched, [{index: 0, found: 'said "yes" today'}]);
  const overlap = await call('edit', {...at, changes: [{old: 'Alpha beta', new: 'x'}, {old: 'beta.', new: 'y'}]});
  assert.equal(overlap.outcome, 'invalid');
  const alone = await call('edit', {...at, changes: [{text: '# New\n'}, {old: 'Alpha', new: 'A'}]});
  assert.equal(alone.reason, 'whole_document_must_be_alone');
  assert.equal(alone.outcome, 'invalid');
  assert.match(alone.hint, /only entry in changes/);
  const draw = await call('read', {guide: 'draw'});
  assert.match(JSON.stringify(draw), /kind \\?"text\\?" uses text/);
});
