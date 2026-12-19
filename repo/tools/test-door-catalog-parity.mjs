// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TOOLS, PAGE_TOOLS, UI_RESOURCE, mcpDescriptors, publishedSchema} from '../agent/catalog.mjs';
import {convertOnDoor, CONVERTER} from '../mcp/convert-door.mjs';
import {createDoorIngress} from '../mcp/door-ingress.mjs';
import {checkControlParity} from './agent-control-parity.mjs';
import {reviewedControlRoutes} from './agent-control-routes.mjs';
import {stubRuntime, rpc, appsRpc, modernAppsRpc, toolValue} from './witnesses/_hosted-lib.mjs';
import worker, {PROTOCOL_VERSION} from '../mcp/worker.mjs';

const HOSTED_TOOLS_LIST_CEILING = 14485;
const PLAIN_DESCRIPTOR_CEILING = 14109;
const EXPECTED_TOOLS = ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'];
const EXPECTED_PAGE_TOOLS = ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert'];

async function rawToolsList(env, path, extensions = null) {
  const ingress = createDoorIngress({
    origin: 'https://rapier.example',
    currentFetch: (req, ctx) => worker.fetch(req, env, ctx),
  });
  const initBody = {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: extensions ? {extensions} : {},
      clientInfo: {name: 'parity-check', version: '1.0.0'},
    },
  };
  const headers = {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'};
  const initRes = await ingress(new Request('https://rapier.example' + path, {method: 'POST', headers, body: JSON.stringify(initBody)}));
  const session = initRes.headers.get('MCP-Session-Id');
  const listRes = await ingress(new Request('https://rapier.example' + path, {
    method: 'POST',
    headers: {...headers, ...(session ? {'MCP-Session-Id': session} : {})},
    body: JSON.stringify({jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}),
  }));
  const raw = await listRes.text();
  return {status: listRes.status, bytes: Buffer.byteLength(raw, 'utf8'), tools: JSON.parse(raw).result.tools};
}

test('one catalog serves AGENT-TOOLS.json, every Door endpoint, WebMCP and plugins with JPEG XL both ways and marked undoable edits', async () => {
  const agentToolsJson = JSON.parse(readFileSync(new URL('../AGENT-TOOLS.json', import.meta.url), 'utf8'));
  assert.deepEqual(TOOLS.map(tool => tool.name), EXPECTED_TOOLS);
  assert.deepEqual(PAGE_TOOLS.map(tool => tool.name), EXPECTED_PAGE_TOOLS);
  assert.match(PAGE_TOOLS.find(tool => tool.name === 'open').description, /^Use this when reading this page or opening or creating a Note\./);
  for (const pageTool of PAGE_TOOLS.filter(tool => tool.name !== 'open')) {
    const coreTool = TOOLS.find(tool => tool.name === pageTool.name);
    assert.ok(coreTool);
    assert.equal(pageTool.description, coreTool.description);
  }
  assert.deepEqual(
    agentToolsJson.core.map(tool => ({name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema})),
    TOOLS.map(tool => ({name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema})),
  );
  assert.deepEqual(
    agentToolsJson.mcp,
    mcpDescriptors({uiResource: UI_RESOURCE}).map(tool => ({...tool, inputSchema: publishedSchema(tool.inputSchema)})),
  );

  const convert = TOOLS.find(tool => tool.name === 'convert');
  assert.match(convert.description, /pictures and video to JPEG XL or SVG, or JXL to JPEG\/PNG/);
  const noViewConvert = convertOnDoor({}, 0, 'codex');
  assert.match(noViewConvert.reply.converter, new RegExp('^' + CONVERTER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(noViewConvert.reply.hint, /Where no view shows, https:\/\/rapier\.website\/jxl\?from=codex converts the pictures on the person's device\./);

  const env = stubRuntime();
  const appsExt = {'io.modelcontextprotocol/ui': {mimeTypes: ['text/html;profile=mcp-app']}};
  const doorApps = await rawToolsList(env, '/door/mcp', appsExt);
  const mcpApps = await rawToolsList(env, '/mcp', appsExt);
  const doorPlain = await rawToolsList(env, '/door/mcp', null);
  assert.deepEqual(doorApps.tools.map(tool => tool.name), EXPECTED_TOOLS);
  assert.deepEqual(mcpApps.tools, doorApps.tools);
  assert.deepEqual(doorPlain.tools.map(tool => tool.name), EXPECTED_TOOLS);

  const opened = toolValue((await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nHuman line.\n', filename: 'plan.md'}})).result);
  assert.match(opened.editor_url, /^https:\/\/rapier\.example\/d\//);
  const edited = toolValue((await rpc(env, 'tools/call', {
    name: 'edit',
    arguments: {document: opened.document, revision: opened.revision, changes: [{after: 'Human line.', insert: '\nAgent line.'}]},
  })).result);
  assert.equal(edited.outcome, 'applied');
  assert.match(edited.act, /^change_/);

  const history = toolValue((await rpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, state: true, history: true}})).result);
  const actRow = (history.history?.acts || []).find(entry => entry.id === edited.act);
  assert.ok(actRow);
  assert.equal(actRow.author?.kind, 'agent');

  const undone = toolValue((await rpc(env, 'tools/call', {name: 'undo', arguments: {document: opened.document, act: edited.act}})).result);
  assert.equal(undone.outcome, 'applied');
  const afterUndo = toolValue((await rpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document}})).result);
  assert.equal(afterUndo.text, '# Plan\n\nHuman line.\n');
});

test('agent control parity inventory matches current controls and excludes Android Pro and person-only actions', async () => {
  const counts = await checkControlParity();
  assert.ok(counts.route >= 270);
  assert.ok(counts['person only'] >= 150);
  const parityDoc = readFileSync(new URL('../../docs/agent-control-parity.md', import.meta.url), 'utf8');
  for (const proKey of ['pro-buy', 'pro-restore']) {
    assert.match(parityDoc, new RegExp(`\\| action:${proKey} \\|[^\\n]*\\| person only \\|`));
  }
  const remind = reviewedControlRoutes.get('editor\0action:notes-remind');
  assert.ok(remind);
  assert.match(remind.detail, /Android app only/);
});

test('eight frontier-trimmed tools open with user jobs and formats, keep settings words in schema properties, and validate door-prompts.json', async () => {
  const env = stubRuntime();
  const appsExt = {'io.modelcontextprotocol/ui': {mimeTypes: ['text/html;profile=mcp-app']}};
  const hosted = await rawToolsList(env, '/door/mcp', appsExt);
  const plainPublished = mcpDescriptors().map(tool => ({...tool, inputSchema: publishedSchema(tool.inputSchema)}));
  const plainBytes = Buffer.byteLength(JSON.stringify({tools: plainPublished}), 'utf8');

  assert.ok(hosted.bytes <= HOSTED_TOOLS_LIST_CEILING, `hosted tools/list ${hosted.bytes} > ${HOSTED_TOOLS_LIST_CEILING}`);
  assert.ok(plainBytes <= PLAIN_DESCRIPTOR_CEILING, `plain tools/list ${plainBytes} > ${PLAIN_DESCRIPTOR_CEILING}`);

  for (const tool of hosted.tools) {
    assert.match(tool.description, /^Use this when /, `${tool.name} must open with jobs and formats`);
    assert.doesNotMatch(tool.description, /\b(?:best free|SEO|search engine|compared to|unlike)\b/i);
  }

  const convert = hosted.tools.find(tool => tool.name === 'convert');
  assert.match(convert.description, /JPEG XL or SVG/);
  assert.deepEqual(convert.inputSchema.properties.to.enum, ['jxl', 'svg']);
  assert.deepEqual(convert.inputSchema.properties.trace.enum, ['auto', 'small', 'photo', 'logo', 'text']);
  assert.match(convert.description, /Not for documents or audio\./);
  assert.ok(convert.inputSchema.properties.quality.description.includes('1-100'));
  assert.ok(convert.inputSchema.properties.effort.description.includes('1-10'));
  assert.doesNotMatch(convert.description, /veryhigh|lossless=exact|7 default/);

  const emptyRead = (await appsRpc(env, 'tools/call', {name: 'read', arguments: {}})).result;
  assert.equal(emptyRead.isError, true);
  const emptyReadValue = JSON.parse(emptyRead.content[0].text);
  assert.equal(emptyReadValue.recovery, 'document_required');
  assert.match(emptyReadValue.hint, /pass document from a successful open in this chat, call open \{text, filename\} first to create one/);

  const modernList = (await modernAppsRpc(env, 'tools/list', {})).result.tools;
  assert.deepEqual(modernList.map(tool => tool.name), EXPECTED_TOOLS);

  const promptSet = JSON.parse(readFileSync(new URL('./door-prompts.json', import.meta.url), 'utf8'));
  assert.deepEqual(promptSet.tools, EXPECTED_TOOLS);
  assert.ok(Array.isArray(promptSet.prompts) && promptSet.prompts.length >= 20);
  const seenIds = new Set();
  const coveredTools = new Set();
  let negatives = 0;
  for (const row of promptSet.prompts) {
    assert.ok(typeof row.id === 'string' && row.id && !seenIds.has(row.id));
    seenIds.add(row.id);
    assert.ok(['direct', 'indirect', 'negative'].includes(row.kind));
    assert.ok(typeof row.prompt === 'string' && row.prompt.length >= 10);
    if (row.kind === 'negative') {
      assert.equal(row.tool, null);
      negatives++;
    } else {
      assert.ok(EXPECTED_TOOLS.includes(row.tool));
      coveredTools.add(row.tool);
    }
  }
  assert.ok(negatives >= 5);
  assert.deepEqual([...coveredTools].sort(), [...EXPECTED_TOOLS].sort());
  assert.ok(promptSet.prompts.some(row => row.tool === 'convert' && /svg|vector/i.test(row.prompt)));
});
