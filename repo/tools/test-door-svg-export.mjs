// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS, mcpDescriptors, UI_RESOURCE} from '../agent/catalog.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {createUseObservation} from '../mcp/use-observation.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {stubRuntime, modernRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

test('catalog adds svg only to export format enum and adds zero words to any tool title or description', () => {
  const exportTool = TOOLS.find(t => t.name === 'export');
  assert.ok(exportTool);
  assert.deepEqual(
    exportTool.inputSchema.properties.format.enum,
    ['markdown', 'html', 'page', 'txt', 'docx', 'pdf', 'plain', 'formatted', 'complete', 'svg'],
  );

  const agentsMd = readFileSync(join(REPO, '../docs/agents.md'), 'utf8');
  const lines = new Set(agentsMd.split('\n'));
  for (const descriptor of mcpDescriptors({uiResource: UI_RESOURCE})) {
    assert.equal(
      lines.has('- **`' + descriptor.name + '`**: ' + descriptor.description),
      true,
      descriptor.name + ' description unchanged',
    );
  }
});

test('Door export with format svg traces an embedded picture in one call and serves valid SVG over resource_link', async () => {
  const w = 80, h = 80;
  const rgba = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const inDisc = (x - 40) ** 2 + (y - 40) ** 2 <= 24 ** 2;
      rgba[idx] = inDisc ? 22 : 252;
      rgba[idx + 1] = inDisc ? 98 : 250;
      rgba[idx + 2] = inDisc ? 205 : 246;
      rgba[idx + 3] = 255;
    }
  }
  const pngUrl = await createPaintPNGCodec().compressed({width: w, height: h, data: rgba});
  const markdown = `# Brand mark\n\n![Circle emblem][logo]\n\n[logo]: ${pngUrl}\n`;

  const env = stubRuntime();
  const opened = await modernRpc(env, 'tools/call', {
    name: 'open',
    arguments: {text: markdown, filename: 'emblem.md'},
  });
  const doc = toolValue(opened.result).document;
  assert.equal(typeof doc, 'string');

  let observedRow = null;
  const obs = createUseObservation('mcp', {sink: (_line, row) => { observedRow = row; }, now: () => 0});
  const req = new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'exp-svg-1',
      method: 'tools/call',
      params: {name: 'export', arguments: {document: doc, format: 'svg'}},
    }),
  });
  const rawRes = await handleMcp(req, env, {}, obs);
  obs.finish(rawRes.status);
  assert.equal(rawRes.status, 200);
  const rpcBody = await rawRes.json();
  assert.equal(rpcBody.result.isError, undefined, JSON.stringify(rpcBody));

  const value = toolValue(rpcBody.result);
  assert.equal(value.outcome, 'ok');
  assert.equal(value.format, 'svg');
  assert.equal(value.filename, 'emblem.svg');
  assert.equal(value.mimeType, 'image/svg+xml');
  assert.equal(value.fidelity?.representation, 'traced-svg');
  assert.equal(observedRow?.feature, 'export_file');
  assert.equal(observedRow?.format, 'svg');
  assert.equal(observedRow?.outcome, 'succeeded');

  const link = rpcBody.result.content.find(item => item.type === 'resource_link');
  assert.ok(link, 'resource_link returned in content');
  assert.equal(link.mimeType, 'image/svg+xml');
  assert.equal(link.name, 'emblem.svg');

  const readRes = await modernRpc(env, 'resources/read', {uri: link.uri});
  assert.equal(readRes.error, undefined);
  const svgBytes = Buffer.from(readRes.result.contents[0].blob, 'base64');
  const svgText = svgBytes.toString('utf8');
  assert.match(svgText, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svgText, /viewBox="0 0 80 80"/);
  assert.match(svgText, /<(?:circle|ellipse|path)\b/);

  const dlRes = await handleMcp(new Request(value.downloadUrl), env);
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers.get('content-type') || '', /^image\/svg\+xml/);
  assert.equal(await dlRes.text(), svgText);
});

test('Door export with format svg scopes to requested heading or text when multiple pictures exist', async () => {
  const codec = createPaintPNGCodec();
  const makeDot = async (r, g, b, w, h) => {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const hit = x >= 8 && x < w - 8 && y >= 8 && y < h - 8;
        data[idx] = hit ? r : 255;
        data[idx + 1] = hit ? g : 255;
        data[idx + 2] = hit ? b : 255;
        data[idx + 3] = 255;
      }
    }
    return codec.compressed({width: w, height: h, data});
  };
  const redUrl = await makeDot(220, 30, 40, 48, 48);
  const greenUrl = await makeDot(20, 170, 70, 96, 64);
  const md = `# First\n\n![Red square][red]\n\n# Second\n\n![Green banner][green]\n\n[red]: ${redUrl}\n[green]: ${greenUrl}\n`;

  const env = stubRuntime();
  const opened = await modernRpc(env, 'tools/call', {name: 'open', arguments: {text: md, filename: 'two.md'}});
  const doc = toolValue(opened.result).document;

  const second = await modernRpc(env, 'tools/call', {
    name: 'export',
    arguments: {document: doc, format: 'svg', heading: 'Second'},
  });
  const secondVal = toolValue(second.result);
  assert.equal(secondVal.outcome, 'ok');
  assert.ok(secondVal.svg?.includes('viewBox="0 0 96 64"'), 'heading scope selected second 96x64 picture');

  const emptyOpen = await modernRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Words only\n\nNo pictures here.\n', filename: 'words.md'}});
  const emptyDoc = toolValue(emptyOpen.result).document;
  const refused = await modernRpc(env, 'tools/call', {name: 'export', arguments: {document: emptyDoc, format: 'svg'}});
  assert.equal(refused.result.isError, true);
  assert.equal(toolValue(refused.result).reason, 'export_unavailable');
});
