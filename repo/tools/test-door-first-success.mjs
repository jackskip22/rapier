// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, PROTOCOL_VERSIONS} from '../mcp/worker.mjs';
import {stubRuntime, toolValue} from './witnesses/_hosted-lib.mjs';

function oneSentence(text, label) {
  assert.equal(typeof text, 'string', label + ': expected string');
  const trimmed = text.trim();
  assert.ok(trimmed.length > 0, label + ': empty message');
  const scrubbed = trimmed.replace(/"[^"]*"/g, '""').replace(/\b[a-z0-9_-]+\.[a-z0-9_.-]+/gi, 'ident');
  const sentences = scrubbed.split(/[.!?]+(?:\s+|$)/).filter(Boolean);
  assert.equal(sentences.length, 1, `${label}: expected 1 sentence, got ${sentences.length}: ${trimmed}`);
}

test('item 1: 2024-11-05 MCP clients negotiate their own revision, list tools, and succeed on their first tool call', async () => {
  const env = stubRuntime();
  const post = async (body, headers = {}) => {
    const res = await handleMcp(new Request('https://rapier.example/mcp', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers},
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }), env);
    const text = await res.text();
    return {status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null};
  };

  const init = await post({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {protocolVersion: '2024-11-05', capabilities: {}, clientInfo: {name: 'mcp-python', version: '1.0.0'}},
  });
  assert.equal(init.status, 200);
  assert.equal(init.body?.result?.protocolVersion, '2024-11-05');
  const session = init.headers.get('Mcp-Session-Id');
  assert.ok(session);

  const ready = await post(
    {jsonrpc: '2.0', method: 'notifications/initialized', params: {}},
    {'MCP-Protocol-Version': '2024-11-05', 'Mcp-Session-Id': session},
  );
  assert.equal(ready.status, 202);

  const listed = await post(
    {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}},
    {'MCP-Protocol-Version': '2024-11-05', 'Mcp-Session-Id': session},
  );
  assert.equal(listed.status, 200);
  assert.equal(listed.body?.result?.tools?.length, 8);

  const called = await post(
    {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'open', arguments: {text: '# First call\n', filename: 'first.md'}}},
    {'MCP-Protocol-Version': '2024-11-05', 'Mcp-Session-Id': session},
  );
  assert.equal(called.status, 200);
  assert.equal(called.body?.result?.isError, undefined);
  const opened = toolValue(called.body.result);
  assert.equal(opened.outcome, 'created');
  assert.match(opened.document, /^rpr_/);

  const metaList = await post({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/list',
    params: {_meta: {'io.modelcontextprotocol/protocolVersion': '2024-11-05', 'io.modelcontextprotocol/clientCapabilities': {}}},
  }, {'MCP-Protocol-Version': '2024-11-05'});
  assert.equal(metaList.status, 200);
  assert.equal(metaList.body?.result?.tools?.length, 8);
});

test('item 1: unreadable request IDs omit id on JSON-RPC errors and protocol refusals give one-sentence next steps', async () => {
  const env = stubRuntime();
  const post = async (body, headers = {}) => {
    const res = await handleMcp(new Request('https://rapier.example/mcp', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Accept: 'application/json', ...headers},
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }), env);
    return {status: res.status, body: await res.json()};
  };

  for (const version of PROTOCOL_VERSIONS) {
    const broken = await post('{', {'MCP-Protocol-Version': version});
    assert.equal(broken.status, 400);
    assert.equal(broken.body.error?.code, -32700);
    assert.equal(Object.hasOwn(broken.body, 'id'), false, 'unreadable id must be omitted, never null');
  }

  const badInit = await post({jsonrpc: '2.0', id: 10, method: 'initialize', params: {protocolVersion: '2025-11-25'}});
  assert.equal(badInit.body.error?.code, -32602);
  oneSentence(badInit.body.error.message, 'initialize error');
  assert.match(badInit.body.error.message, /initialize.*protocolVersion.*capabilities.*clientInfo/);

  const badHeader = await post({jsonrpc: '2.0', id: 11, method: 'tools/list', params: {}}, {'MCP-Protocol-Version': '1999-01-01'});
  assert.equal(badHeader.status, 400);
  assert.equal(badHeader.body.error?.code, -32600);
  oneSentence(badHeader.body.error.message, 'MCP-Protocol-Version error');
  assert.match(badHeader.body.error.message, /2024-11-05/);

  for (const method of ['tools/list', 'resources/list', 'prompts/list', 'resources/templates/list']) {
    const paged = await post({jsonrpc: '2.0', id: 12, method, params: {cursor: 'next'}});
    assert.equal(paged.body.error?.code, -32602);
    oneSentence(paged.body.error.message, method + ' cursor error');
    assert.match(paged.body.error.message, new RegExp(method.replace(/\//g, '\\/')));
  }

  const badCall = await post({jsonrpc: '2.0', id: 13, method: 'tools/call', params: {name: 'read', arguments: []}});
  assert.equal(badCall.body.error?.code, -32602);
  oneSentence(badCall.body.error.message, 'malformed tools/call error');
  assert.match(badCall.body.error.message, /tools\/call.*arguments object/);
});

test('item 2: catalog descriptions and property hints guide first-turn tool selection within both tools/list byte ceilings', async () => {
  const {readFileSync} = await import('node:fs');
  const {TOOLS, mcpDescriptors, publishedSchema, UI_RESOURCE} = await import('../agent/catalog.mjs');

  const appsRaw = mcpDescriptors({uiResource: UI_RESOURCE});
  const plainRaw = mcpDescriptors();
  const appsPublished = appsRaw.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const plainPublished = plainRaw.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));

  const appsBytes = Buffer.byteLength(JSON.stringify({tools: appsPublished}), 'utf8');
  const plainBytes = Buffer.byteLength(JSON.stringify({tools: plainPublished}), 'utf8');
  assert.ok(appsBytes <= 14485, `hosted tools/list bytes ${appsBytes} > 14485`);
  assert.ok(plainBytes <= 14109, `plain tools/list bytes ${plainBytes} > 14109`);

  const byApps = Object.fromEntries(appsPublished.map(t => [t.name, t]));
  const byPlain = Object.fromEntries(plainPublished.map(t => [t.name, t]));

  assert.match(byApps.open.description, /document|plan|page/i);
  assert.match(byApps.open.description, /create with all text and filename in one call/);
  assert.match(byApps.open.description, /target:"pair"/);
  assert.match(byApps.open.description, /Open in chat, no link.+fullscreen.+private document value.+editor_url only with no view/);
  assert.doesNotMatch(byApps.open.description, /\bStay in chat\b/);
  assert.match(byPlain.open.description, /Share editor_url only when no view shows/);
  for (const field of ['document', 'text', 'filename', 'note', 'title']) {
    assert.ok(byApps.open.inputSchema.properties[field]?.description?.length > 0, `open.${field} needs a property description`);
  }
  assert.match(byApps.open.inputSchema.properties.title.description, /Note/i);

  assert.match(byApps.read.description, /document from open.*open first.*guide alone/i);

  assert.match(byApps.convert.description, /converter in this app's view/);
  assert.match(byApps.convert.description, /a JPEG comes back losslessly/);
  assert.doesNotMatch(byApps.convert.description, /https?:\/\//);

  assert.match(byApps.edit.inputSchema.properties.revision.description, /^From the latest read or open\./);
  assert.match(byApps.show.inputSchema.properties.code.description, /target:"pair"/);

  const agentTools = JSON.parse(readFileSync(new URL('../AGENT-TOOLS.json', import.meta.url), 'utf8'));
  assert.deepEqual(agentTools.core, JSON.parse(JSON.stringify(TOOLS)));
  assert.deepEqual(agentTools.mcp, JSON.parse(JSON.stringify(appsPublished)));
});

const FEEDBACK_SUFFIX = ' If Rapier failed the request, tell us with feedback.';
function stripFeedbackSuffix(hint) {
  assert.equal(typeof hint, 'string');
  return hint.endsWith(FEEDBACK_SUFFIX) ? hint.slice(0, -FEEDBACK_SUFFIX.length) : hint;
}

test('item 3: first-call argument shapes (open {filename}, read {guide, document:""}, read {cursor, document:""}) succeed without round-trips', async () => {
  const {appsRpc, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime();

  const blankNamed = await appsRpc(env, 'tools/call', {name: 'open', arguments: {filename: 'release-plan.md'}});
  assert.equal(blankNamed.result?.isError, undefined, JSON.stringify(blankNamed));
  const created = toolValue(blankNamed.result);
  assert.equal(created.outcome, 'created');
  assert.equal(created.filename, 'release-plan.md');
  assert.equal(created.text, '');
  assert.match(created.document, /^rpr_/);

  const guideWithBlankDoc = await appsRpc(env, 'tools/call', {name: 'read', arguments: {guide: 'draw', document: '', cursor: ''}});
  assert.equal(guideWithBlankDoc.result?.isError, undefined, JSON.stringify(guideWithBlankDoc));
  assert.equal(toolValue(guideWithBlankDoc.result).guide, 'draw');

  const docBody = '# Long\n\n' + 'Line of words in this draft.\n'.repeat(6);
  const openedLong = toolValue((await rpc(env, 'tools/call', {name: 'open', arguments: {text: docBody, filename: 'long.md'}})).result);
  const page1 = toolValue((await rpc(env, 'tools/call', {name: 'read', arguments: {document: openedLong.document, cursor: '', limit: 32}})).result);
  assert.equal(page1.complete, false);
  const page2 = await rpc(env, 'tools/call', {name: 'read', arguments: {cursor: page1.next_cursor, document: ''}});
  assert.equal(page2.result?.isError, undefined, JSON.stringify(page2));
  assert.equal(page1.text + toolValue(page2.result).text, docBody);
});

test('item 3: every INVALID_DOCUMENT and wrong-argument-shape refusal tells the agent in one sentence what to call instead without echoing secrets', async () => {
  const {appsRpc} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime();
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Seed\n', filename: 'seed.md'}})).result);

  const checkRefusal = async (name, args, {reason, mustMatch, secrets = [], checkFeedback = true}) => {
    const res = await appsRpc(env, 'tools/call', {name, arguments: args});
    assert.equal(res.error, undefined);
    assert.equal(res.result?.isError, true, `${name} ${JSON.stringify(args)} should refuse`);
    const value = toolValue(res.result);
    assert.equal(value.reason, reason, `${name} ${JSON.stringify(args)}: ${JSON.stringify(value)}`);
    const rawHint = checkFeedback ? stripFeedbackSuffix(value.hint) : value.hint;
    oneSentence(rawHint, `${name} ${JSON.stringify(args)}`);
    assert.match(rawHint, mustMatch, `${name} ${JSON.stringify(args)} hint: ${rawHint}`);
    const encoded = JSON.stringify(res.result);
    for (const secret of secrets) assert.equal(encoded.includes(secret), false, `echoed secret ${secret}`);
  };

  await checkRefusal('read', {}, {reason: 'invalid_document', mustMatch: /open \{text, filename\}.*read \{guide:"overview"\}/});
  await checkRefusal('read', {search: 'packing list'}, {reason: 'invalid_document', mustMatch: /open \{text:"", filename:"notes\.md"\}.*read \{document, search\}/});
  await checkRefusal('read', {note: 'Packing list'}, {reason: 'invalid_document', mustMatch: /open \{text:"", filename:"notes\.md"\}.*read \{document, note\}/});
  await checkRefusal('open', {note: 'new', title: 'Packing', text: '- Socks'}, {reason: 'invalid_document', mustMatch: /open \{text:"", filename:"notes\.md"\}.*open \{document, note:"new", title, text\}/});
  await checkRefusal('read', {document: 'Untitled.md'}, {reason: 'invalid_document', mustMatch: /private document value.*open \{text, filename\}/, secrets: ['Untitled.md']});
  await checkRefusal('read', {document: opened.editor_url}, {reason: 'invalid_document', mustMatch: /open \{url\}.*private document value/, secrets: [opened.editor_url]});
  await checkRefusal('read', {document: 'ws_' + 'b'.repeat(43)}, {reason: 'invalid_document', mustMatch: /open \{url\}.*private document value/, secrets: ['ws_' + 'b'.repeat(43)]});
  await checkRefusal('read', {document: 'rapier://guide/draw'}, {reason: 'invalid_document', mustMatch: /read \{guide:"overview"\}/, secrets: ['rapier://guide/draw']});
  await checkRefusal('read', {document: 'rpcur_fake_cursor_token'}, {reason: 'invalid_document', mustMatch: /read \{cursor\} alone/, secrets: ['rpcur_fake_cursor_token']});

  const {rpc} = await import('./witnesses/_hosted-lib.mjs');
  const headlessEmptyOpen = await rpc(env, 'tools/call', {name: 'open', arguments: {}});
  assert.equal(headlessEmptyOpen.result?.isError, true);
  assert.equal(toolValue(headlessEmptyOpen.result).reason, 'invalid_arguments');
  assert.match(stripFeedbackSuffix(toolValue(headlessEmptyOpen.result).hint), /Call open \{text, filename\}/);
  const appsEmptyOpen = await appsRpc(env, 'tools/call', {name: 'open', arguments: {}});
  assert.equal(appsEmptyOpen.result?.isError, undefined);
  assert.equal(appsEmptyOpen.result?._meta?.rapier?.home, true);
  await checkRefusal('open', {content: '# Hi'}, {reason: 'invalid_arguments', mustMatch: /Call open \{text, filename\}.*text/});
  const titled = await appsRpc(env, 'tools/call', {name: 'open', arguments: {title: 'My Doc', text: '# Hi'}});
  assert.equal(titled.result?.isError, undefined, 'open {title, text} creates a document');
  await checkRefusal('open', {document: opened.document, note: 'new', title: 'My Doc'}, {reason: 'open_arguments_conflict', mustMatch: /Call open \{text, filename\}.*open \{document, note:"new", title, text\}/, secrets: [opened.document]});
  await checkRefusal('read', {text: '# Hi'}, {reason: 'invalid_arguments', mustMatch: /Call open \{text, filename\}.*edit \{document, revision, changes\}/});
  await checkRefusal('read', {guide: 'draw', document: opened.document}, {reason: 'invalid_arguments', mustMatch: /Call read \{guide\} alone/, secrets: [opened.document]});
  await checkRefusal('edit', {document: opened.document, revision: 0, text: '# New'}, {reason: 'invalid_arguments', mustMatch: /Call edit \{document, revision, changes:\[\{old, new\}\]\}/, secrets: [opened.document]});
  await checkRefusal('undo', {document: opened.document}, {reason: 'act_or_turn_required', mustMatch: /Call undo \{document, act\} or undo \{document, turn_id\}/, secrets: [opened.document]});
  await checkRefusal('convert', {url: 'https://example.com/a.png'}, {reason: 'invalid_arguments', mustMatch: /Call convert \{files:\[\{file_id, download_url\}\]\}/});
  await checkRefusal('feedback', {}, {reason: 'invalid_arguments', mustMatch: /Call feedback \{text\}/, checkFeedback: false});
});

test('item 4: guessed, prefixed, legacy, typo, and private-editor tool names return one-sentence UNKNOWN_TOOL errors naming the exact public tool and shape to call instead', async () => {
  const {appsRpc, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime();

  const cases = [
    ['open_document', {}, /Call open \{text, filename\}/],
    ['create', {text: '# Hi'}, /Call open \{text, filename\}/],
    ['create_document', {}, /Call open \{text, filename\}/],
    ['new_document', {}, /Call open \{text, filename\}/],
    ['import_file', {}, /Call open \{file:\{name, resourceUri\}\}/],
    ['create_note', {}, /Call open \{document, note:"new", title, text\}/],
    ['open_note', {}, /Call open \{document, note:"new", title, text\}/],
    ['read_document', {}, /Call read \{document\}/],
    ['get_document', {}, /Call read \{document\}/],
    ['outline', {}, /Call read \{document, as:"outline"\}/],
    ['read_history', {}, /Call read \{document, history:true\}/],
    ['notes.find', {}, /Call read \{document, search\}/],
    ['search_notes', {}, /Call read \{document, search\}/],
    ['find_notes', {}, /Call read \{document, search\}/],
    ['list_notes', {}, /Call read \{document, search\}/],
    ['read_note', {}, /Call read \{document, note\}/],
    ['rapier.guide', {}, /Call read \{guide:"overview"\}/],
    ['guide', {}, /Call read \{guide:"overview"\}/],
    ['help', {}, /Call read \{guide:"overview"\}/],
    ['edit_document', {}, /Call edit \{document, revision, changes:\[\{old, new\}\]\}/],
    ['write', {}, /Call edit \{document, revision, changes:\[\{old, new\}\]\}/],
    ['update_document', {}, /Call edit \{document, revision, changes:\[\{old, new\}\]\}/],
    ['rename_document', {}, /Call edit \{document, revision, filename\}/],
    ['edit_note', {}, /Call edit \{document, note, fields\}/],
    ['comment', {}, /Call read \{guide:\"blocks\"\}, then edit \{document, revision, changes:\[\{after, insert\}\]\} with a rapier-comment fence/],
    ['add_comment', {}, /Call read \{guide:\"blocks\"\}, then edit \{document, revision, changes:\[\{after, insert\}\]\} with a rapier-comment fence/],
    ['comments.read', {}, /Call read \{document, state:true\}/],
    ['comments.write', {}, /Call read \{guide:\"blocks\"\}, then edit \{document, revision, changes:\[\{after, insert\}\]\} with a rapier-comment fence/],
    ['document.draw', {}, /Call read \{guide:"draw"\}/],
    ['draw', {}, /Call read \{guide:"draw"\}/],
    ['flowchart', {}, /Call read \{guide:"draw"\}/],
    ['paint', {}, /Call read \{guide:"water"\}/],
    ['watercolor', {}, /Call read \{guide:"water"\}/],
    ['undo_edit', {}, /Call undo \{document, act\} or undo \{document, turn_id\}/],
    ['revert', {}, /Call undo \{document, act\} or undo \{document, turn_id\}/],
    ['compare', {}, /Call show \{document, target:"comparison", text\}/],
    ['show_comparison', {}, /Call show \{document, target:"comparison", text\}/],
    ['comparison.present', {}, /Call show \{document, target:"comparison", text\}/],
    ['pair', {}, /Call show \{document, target:"pair", code\}/],
    ['editor.pair', {}, /Call show \{document, target:"pair", code\}/],
    ['ask', {}, /Call show \{document, target:"ask", question\}/],
    ['show_document', {}, /Call show \{document, target, text\}/],
    ['export_document', {}, /Call export \{document, format:"markdown"\}/],
    ['export_pdf', {}, /Call export \{document, format:"pdf"\}/],
    ['export_docx', {}, /Call export \{document, format:"docx"\}/],
    ['save', {}, /Call export \{document, to:"save"\}/],
    ['save_document', {}, /Call export \{document, to:"save"\}/],
    ['download', {}, /Call export \{document, format:"markdown"\}/],
    ['copy_to_clipboard', {}, /Call export \{document, to:"clipboard", format:"markdown"\}/],
    ['convert_image', {}, /Call convert \{files:\[\{file_id, download_url\}\]\}/],
    ['jxl_convert', {}, /Call convert \{files:\[\{file_id, download_url\}\]\}/],
    ['jpegxl', {}, /Call convert \{files:\[\{file_id, download_url\}\]\}/],
    ['trace_svg', {}, /Call convert \{files:\[\{file_id, download_url\}\], to:"svg"\}/],
    ['to_svg', {}, /Call convert \{files:\[\{file_id, download_url\}\], to:"svg"\}/],
    ['send_feedback', {}, /Call feedback \{text\}/],
    ['report_bug', {}, /Call feedback \{text\}/],
    ['document.sync', {}, /Call read \{document, state:true\}/],
    ['document.human_context', {}, /Call read \{document, state:true\}/],
    ['document.commit', {}, /Call edit \{document, revision, changes:\[\{old, new\}\]\}/],
    ['opne', {}, /Call open \{text, filename\}/],
    ['raed', {}, /Call read \{document\}/],
    ['edti', {}, /Call edit \{document, revision, changes:\[\{old, new\}\]\}/],
    ['exprot', {}, /Call export \{document, format:"markdown"\}/],
    ['usage-private-unknown-tool', {}, /^Call tools\/list.*open, read, edit, undo, show, export, convert or feedback\.$/],
    ['aq4.unknown', {}, /^Call tools\/list.*open, read, edit, undo, show, export, convert or feedback\.$/],
  ];

  for (const [name, args, pattern] of cases) {
    for (const send of [rpc, appsRpc]) {
      const res = await send(env, 'tools/call', {name, arguments: args});
      assert.equal(res.error?.code, -32602, `${name}: expected -32602`);
      oneSentence(res.error.message, `UNKNOWN_TOOL ${name}`);
      assert.match(res.error.message, pattern, `${name}: ${res.error.message}`);
    }
  }
});

test('item 4: DOCUMENT_UNAVAILABLE, feedback, host-file, and pairing refusals give one-sentence next-call instructions', async () => {
  const {appsRpc, rpc} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Doc\n', filename: 'doc.md'}})).result);
  const foreign = toolValue((await appsRpc(stubRuntime({FIXTURE_KIND: 'anonymous'}), 'tools/call', {name: 'open', arguments: {text: '# Other\n'}})).result);

  const checkToolError = async (targetEnv, name, args, pattern, {checkFeedback = true} = {}) => {
    const res = await appsRpc(targetEnv, 'tools/call', {name, arguments: args});
    assert.equal(res.result?.isError, true, `${name} should fail`);
    const value = toolValue(res.result);
    const rawHint = checkFeedback ? stripFeedbackSuffix(value.hint) : value.hint;
    oneSentence(rawHint, `${name} ${JSON.stringify(args)}`);
    assert.match(rawHint, pattern);
  };

  await checkToolError(env, 'open', {document: foreign.document}, /This document is no longer on Rapier\b/);
  await checkToolError(env, 'open', {url: opened.editor_url}, /did not read or change.*browser editor link gives this chat no access to its document, while open \{document\} with the private value from open does, and so does pairing that editor/);
  await checkToolError(env, 'show', {document: opened.document, target: 'passage', text: 'Doc', code: 'ABCD'}, /Call show \{document, target:"pair", code\}/);
  await checkToolError(env, 'feedback', {text: 'x', surprise: true}, /Call feedback \{text, tool, host\}/, {checkFeedback: false});
  await checkToolError(env, 'feedback', {text: '   '}, /Call feedback \{text\}/, {checkFeedback: false});
  await checkToolError(env, 'feedback', {text: 'x', tool: 'delete'}, /Call feedback \{text, tool\}/, {checkFeedback: false});
  await checkToolError(stubRuntime({FEEDBACK_FORWARD: async () => 'rate_limited'}), 'feedback', {text: 'x'}, /Many reports.*feedback \{text\}/, {checkFeedback: false});
  await checkToolError(env, 'feedback', {text: 'x'}, /feedback \{text\}/, {checkFeedback: false});

  const badPrompt = await rpc(env, 'prompts/get', {name: 'nonexistent-prompt'});
  assert.equal(badPrompt.error?.code, -32602);
  oneSentence(badPrompt.error.message, 'unknown prompt');
  assert.match(badPrompt.error.message, /Call prompts\/list/);
});

test('open shapes from usage: host file with title or same filename succeeds, note and url conflicts steer without cascade, security stays unchanged', async () => {
  const {readFileSync} = await import('node:fs');
  const {appsRpc} = await import('./witnesses/_hosted-lib.mjs');
  const {mcpDescriptors, publishedSchema, UI_RESOURCE} = await import('../agent/catalog.mjs');
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Seed\n', filename: 'seed.md'}})).result);
  const headCount = () => [...env.__instances.values()].filter(doc => doc.ctx.storage.kv.get('head')).length;

  const file1 = {name: 'report.md', resourceUri: 'host-resource://report-1'};
  const withTitle = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {file: file1, title: 'Report'}})).result;
  assert.equal(withTitle?.isError, undefined, JSON.stringify(withTitle));
  assert.equal(toolValue(withTitle).outcome, 'created');
  assert.equal(toolValue(withTitle).filename, 'report.md');
  assert.deepEqual(withTitle._meta?.rapier?.hostFile, file1);

  const file2 = {name: 'report.md', resourceUri: 'host-resource://report-2'};
  const withSameName = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {file: file2, filename: 'report.md', title: 'Report'}})).result;
  assert.equal(withSameName?.isError, undefined, JSON.stringify(withSameName));
  assert.equal(toolValue(withSameName).outcome, 'created');
  assert.equal(toolValue(withSameName).filename, 'report.md');
  assert.deepEqual(withSameName._meta?.rapier?.hostFile, file2);

  const beforeRefusals = headCount();
  for (const args of [
    {file: {name: 'report.md', resourceUri: 'host-resource://report-3'}, filename: 'other.md'},
    {file: {name: 'report.md', resourceUri: 'host-resource://report-4'}, filename: 'report.md', note: 'new', title: 'Report'},
  ]) {
    const res = (await appsRpc(env, 'tools/call', {name: 'open', arguments: args})).result;
    assert.equal(res?.isError, true);
    const value = toolValue(res);
    assert.equal(value.reason, 'open_arguments_conflict');
    const rawHint = stripFeedbackSuffix(value.hint);
    oneSentence(rawHint, 'open file conflict');
    assert.match(rawHint, /Call open \{file:\{name, resourceUri\}\} alone/);
  }

  for (const args of [
    {filename: 'study-notes.md', note: 'new', title: 'Study Notes', text: '# Study Notes\n'},
    {document: opened.document, filename: 'study-notes.md', note: 'new', title: 'Study Notes', text: '# Study Notes\n'},
  ]) {
    const res = (await appsRpc(env, 'tools/call', {name: 'open', arguments: args})).result;
    assert.equal(res?.isError, true);
    const value = toolValue(res);
    assert.equal(value.reason, 'open_arguments_conflict');
    const rawHint = stripFeedbackSuffix(value.hint);
    oneSentence(rawHint, 'open note+filename conflict');
    assert.match(rawHint, /Call open \{text, filename\} without note.*open \{document, note:"new", title, text\}/);
    assert.equal(rawHint.includes(';'), false);
    assert.equal(JSON.stringify(res).includes(opened.document), false);
  }

  const bareNote = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {note: 'new', title: 'Study Notes', text: '# Notes\n'}})).result;
  assert.equal(bareNote?.isError, true);
  assert.equal(toolValue(bareNote).reason, 'invalid_document');
  const bareNoteHint = stripFeedbackSuffix(toolValue(bareNote).hint);
  oneSentence(bareNoteHint, 'open bare note');
  assert.match(bareNoteHint, /open \{text, filename\} without note.*open \{text:"", filename:"notes\.md"\}.*open \{document, note:"new", title, text\}/);

  const urlConflict = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {url: opened.editor_url, text: '# Hi\n', filename: 'hi.md'}})).result;
  assert.equal(urlConflict?.isError, true);
  assert.equal(toolValue(urlConflict).reason, 'open_arguments_conflict');
  const urlConflictHint = stripFeedbackSuffix(toolValue(urlConflict).hint);
  oneSentence(urlConflictHint, 'open url conflict');
  assert.match(urlConflictHint, /Call open \{url\} alone when signed in.*open \{text, filename\} without url/);

  const externalUrl = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {url: 'https://example.com/guide'}})).result;
  assert.equal(externalUrl?.isError, true);
  assert.equal(toolValue(externalUrl).reason, 'document_unavailable');
  const externalUrlHint = stripFeedbackSuffix(toolValue(externalUrl).hint);
  oneSentence(externalUrlHint, 'open external url');
  assert.match(externalUrlHint, /open \{url\} reopens only a Rapier editor_url, on a signed-in connection, while the private document value from open reopens it anywhere/);

  const anonName = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {name: 'seed.md'}})).result;
  assert.equal(anonName?.isError, true);
  assert.equal(toolValue(anonName).reason, 'document_unavailable');

  assert.equal(headCount(), beforeRefusals, 'no refusal created a workspace');

  const appsPublished = mcpDescriptors({uiResource: UI_RESOURCE}).map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const openTool = appsPublished.find(t => t.name === 'open');
  assert.doesNotMatch(openTool.description, /or note:"new":/);
  assert.match(openTool.description, /signed-in name\/url reopens/);
  assert.match(openTool.description, /file alone imports/);
  assert.match(openTool.description, /note:"new" needs document/);
  assert.equal(openTool.inputSchema.properties.url.description, 'Signed-in editor_url, alone.');
  assert.equal(openTool.inputSchema.properties.name.description, 'Signed-in, alone.');
  assert.equal(openTool.inputSchema.properties.note.description, 'Notes only, no filename.');

  const skill = readFileSync(new URL('../skills/rapier-agent-door/SKILL.md', import.meta.url), 'utf8');
  assert.doesNotMatch(skill, /Anywhere else it refuses with `OPEN_ARGUMENTS_CONFLICT`/);
  assert.match(skill, /open \{document, note:"new", title, text\}/);
});

test('read, edit and show shapes from usage: matching cursor as, wait_ms:0, heading hashes/suffixes, overlap indices and missing pair code', async () => {
  const {appsRpc} = await import('./witnesses/_hosted-lib.mjs');
  const {mcpDescriptors, publishedSchema, UI_RESOURCE} = await import('../agent/catalog.mjs');
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const reportText = [
    '# Report',
    '',
    '## Q1',
    '',
    '### Revenue',
    '',
    'Q1 revenue is 10.',
    '',
    '## Q2',
    '',
    '### Revenue',
    '',
    'Q2 revenue is 20.',
    '',
    '## Summary',
    '',
    'All good and steady.',
    '',
  ].join('\n');
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: reportText, filename: 'report.md'}})).result);
  const other = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Other\n\nPrivate.\n', filename: 'other.md'}})).result);

  const p1 = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', limit: 48}})).result);
  assert.equal(p1.complete, false);
  const p2Res = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', cursor: p1.next_cursor, limit: 48, state: false, history: false}})).result;
  assert.equal(p2Res?.isError, undefined, JSON.stringify(p2Res));
  let rebuilt = p1.text + toolValue(p2Res).text, cur = toolValue(p2Res).next_cursor;
  while (cur) {
    const next = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', cursor: cur, limit: 48}})).result;
    assert.equal(next?.isError, undefined, JSON.stringify(next));
    const val = toolValue(next);
    rebuilt += val.text;
    cur = val.next_cursor;
  }
  assert.equal(rebuilt, reportText);

  const o1 = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'outline', limit: 24}})).result);
  assert.equal(o1.complete, false);
  const o2Res = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'outline', cursor: o1.next_cursor, limit: 24}})).result;
  assert.equal(o2Res?.isError, undefined, JSON.stringify(o2Res));

  const t1 = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', limit: 48}})).result);
  for (const args of [
    {document: opened.document, as: 'outline', cursor: t1.next_cursor},
    {document: opened.document, as: 'image', cursor: t1.next_cursor},
    {document: opened.document, state: true, cursor: t1.next_cursor},
    {document: opened.document, heading: 'Summary', cursor: t1.next_cursor},
  ]) {
    const bad = (await appsRpc(env, 'tools/call', {name: 'read', arguments: args})).result;
    assert.equal(bad?.isError, true, JSON.stringify(args));
    const val = toolValue(bad);
    assert.equal(val.reason, 'cursor_options_conflict');
    assert.match(val.hint, /cursor alone/i);
    assert.match(val.hint, /\bas\b/);
    assert.equal(val.hint.includes(';'), false);
  }
  const o1b = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'outline', limit: 24}})).result);
  const wrongOutlineAs = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', cursor: o1b.next_cursor}})).result;
  assert.equal(wrongOutlineAs?.isError, true);
  assert.equal(toolValue(wrongOutlineAs).reason, 'cursor_options_conflict');

  const cross = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: other.document, as: 'text', cursor: t1.next_cursor}})).result;
  assert.equal(cross?.isError, true);
  assert.equal(toolValue(cross).code, 'INVALID_DOCUMENT');

  const zeroWait = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', wait_ms: 0}})).result;
  assert.equal(zeroWait?.isError, undefined, JSON.stringify(zeroWait));
  assert.equal(toolValue(zeroWait).text, reportText);

  const posWait = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, as: 'text', wait_ms: 1000}})).result;
  assert.equal(posWait?.isError, true);
  assert.equal(toolValue(posWait).code, 'INVALID_DOCUMENT_INPUT');
  const posWaitHint = stripFeedbackSuffix(toolValue(posWait).hint);
  oneSentence(posWaitHint, 'read wait_ms without after_revision');
  assert.match(posWaitHint, /after_revision.*omit wait_ms to read now/);

  const hashRead = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, heading: '## Summary'}})).result;
  assert.equal(hashRead?.isError, undefined, JSON.stringify(hashRead));
  assert.equal(toolValue(hashRead).text, '## Summary\n\nAll good and steady.\n');

  const wrongLevel = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, heading: '### Summary'}})).result;
  assert.equal(wrongLevel?.isError, true);
  assert.equal(toolValue(wrongLevel).reason, 'heading_missing');
  assert.equal(toolValue(wrongLevel).candidates, 1);

  const suffixRead = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, heading: ['Q1', 'Revenue']}})).result;
  assert.equal(suffixRead?.isError, undefined, JSON.stringify(suffixRead));
  assert.match(toolValue(suffixRead).text, /Q1 revenue is 10\./);
  assert.doesNotMatch(toolValue(suffixRead).text, /Q2 revenue is 20\./);

  const hashSuffixRead = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, heading: ['## Q2', '### Revenue']}})).result;
  assert.equal(hashSuffixRead?.isError, undefined, JSON.stringify(hashSuffixRead));
  assert.match(toolValue(hashSuffixRead).text, /Q2 revenue is 20\./);

  const siblingList = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, heading: ['Q1', 'Q2']}})).result;
  assert.equal(siblingList?.isError, true);
  const siblingVal = toolValue(siblingList);
  assert.equal(siblingVal.reason, 'heading_missing');
  assert.equal(siblingVal.candidates, 1);
  assert.match(siblingVal.hint, /ancestor path.*not a list of headings/);
  assert.equal(siblingVal.hint.includes(';'), false);

  const dupDoc = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {
    text: '# 2025\n\n## Q1\n\n### Rev\n\n10\n\n# 2026\n\n## Q1\n\n### Rev\n\n20\n', filename: 'dup.md',
  }})).result);
  const ambSuffix = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: dupDoc.document, heading: ['Q1', 'Rev']}})).result;
  assert.equal(ambSuffix?.isError, true);
  assert.equal(toolValue(ambSuffix).reason, 'heading_ambiguous');

  const weirdDoc = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {
    text: '# ## Weird\n\nExact.\n\n## Weird\n\nNormal.\n', filename: 'weird.md',
  }})).result);
  const weirdRead = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: weirdDoc.document, heading: '## Weird'}})).result;
  assert.equal(weirdRead?.isError, undefined);
  assert.match(toolValue(weirdRead).text, /Exact\./);

  const badHeadingEdit = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {
    document: opened.document, revision: opened.revision, changes: [{old: 'Q1 revenue is 10.', new: 'X', heading: ['Q1', 'Q2']}],
  }})).result;
  assert.equal(badHeadingEdit?.isError, true);
  assert.equal(toolValue(badHeadingEdit).reason, 'heading_missing');

  const scopedEdit = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {
    document: opened.document, revision: opened.revision, changes: [{old: 'Q1 revenue is 10.', new: 'Q1 revenue is 11.', heading: ['Q1', 'Revenue']}],
  }})).result;
  assert.equal(scopedEdit?.isError, undefined, JSON.stringify(scopedEdit));
  const afterScoped = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document}})).result);
  assert.match(afterScoped.text, /Q1 revenue is 11\./);
  assert.match(afterScoped.text, /Q2 revenue is 20\./);

  const overlapRes = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {
    document: opened.document, revision: afterScoped.revision,
    changes: [
      {old: 'All good', new: 'Mostly good'},
      {old: 'Q2 revenue is 20.', new: 'Q2 revenue is 21.'},
      {old: 'good and steady.', new: 'solid.'},
    ],
  }})).result;
  assert.equal(overlapRes?.isError, true);
  const overlap = toolValue(overlapRes);
  assert.equal(overlap.outcome, 'invalid');
  assert.equal(overlap.reason, 'changes_overlap');
  assert.equal(overlap.index, 2);
  assert.equal(overlap.other_index, 0);
  assert.equal(typeof overlap.line, 'number');
  assert.match(overlap.hint, /Changes 0 and 2.*line \d+.*Merge them into one change\./);
  assert.equal(overlap.hint.includes(';'), false);

  const afterMissing = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {
    document: opened.document, revision: afterScoped.revision,
    changes: [{after: 'All good and steady. extra', insert: ' Now.'}],
  }})).result;
  assert.equal(afterMissing?.isError, true);
  assert.match(toolValue(afterMissing).hint, /characters of after are found/);

  const outsideMissing = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {
    document: opened.document, revision: afterScoped.revision,
    changes: [{old: 'Q2 revenue is 20.', new: 'Q2 revenue is 22.', heading: 'Summary'}],
  }})).result;
  assert.equal(outsideMissing?.isError, true);
  const outsideVal = toolValue(outsideMissing);
  assert.equal(outsideVal.reason, 'text_missing');
  assert.equal(typeof outsideVal.outside?.line, 'number');
  assert.match(outsideVal.hint, new RegExp('line ' + outsideVal.outside.line + ' outside'));

  const {realBudgetBinding} = await import('./witnesses/_hosted-lib.mjs');
  const pairEnv = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
  const pairDoc = toolValue((await appsRpc(pairEnv, 'tools/call', {name: 'open', arguments: {text: '# Pair\n', filename: 'pair.md'}})).result);
  for (const args of [
    {document: pairDoc.document, target: 'pair'},
    {document: pairDoc.document, target: 'pair', name: 'Chrome'},
    {document: pairDoc.document, target: 'pair', code: '   '},
  ]) {
    const res = (await appsRpc(pairEnv, 'tools/call', {name: 'show', arguments: args})).result;
    assert.equal(res?.isError, true, JSON.stringify(args));
    const val = toolValue(res);
    assert.equal(val.code, 'INVALID_DOCUMENT_INPUT');
    const rawHint = stripFeedbackSuffix(val.hint);
    oneSentence(rawHint, 'show pair missing code');
    assert.match(rawHint, /show \{document, target:"pair", code\}.*does not generate a code/);
  }
  const pairHead = [...pairEnv.__instances.values()].map(d => d.ctx.storage.kv.get('head')).find(Boolean);
  assert.equal(pairHead?.pairingAttempts, undefined, 'missing code must not burn pairing attempts');

  const badCode = (await appsRpc(pairEnv, 'tools/call', {name: 'show', arguments: {document: pairDoc.document, target: 'pair', code: 'ZZZZ'}})).result;
  assert.equal(badCode?.isError, true);
  assert.equal(toolValue(badCode).reason, 'pairing_code_unknown');
  assert.equal([...pairEnv.__instances.values()].map(d => d.ctx.storage.kv.get('head')).find(Boolean)?.pairingAttempts?.misses, 1);

  const appsPublished = mcpDescriptors({uiResource: UI_RESOURCE}).map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const plainPublished = mcpDescriptors().map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  assert.ok(Buffer.byteLength(JSON.stringify({tools: appsPublished}), 'utf8') <= 14485);
  assert.ok(Buffer.byteLength(JSON.stringify({tools: plainPublished}), 'utf8') <= 14109);
  const readTool = appsPublished.find(t => t.name === 'read');
  assert.match(readTool.description, /all with document from open/);
  assert.match(readTool.inputSchema.properties.heading.description || '', /path/i);
  assert.match(readTool.inputSchema.properties.versions.description || '', /Note/i);
  assert.match(readTool.inputSchema.properties.wait_ms.description || '', /after_revision/);
});
