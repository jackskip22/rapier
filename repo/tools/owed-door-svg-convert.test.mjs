import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../agent/catalog.mjs';
import { convertOnDoor } from '../mcp/convert-door.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function supportsSvgInConvertSchema(convertTool) {
  const toProp = convertTool?.inputSchema?.properties?.to;
  const raw = JSON.stringify(toProp || {});
  return /"svg"/i.test(raw);
}

test('Door MCP convert schema and convertOnDoor handoff support SVG tracing and ChatGPT staging exists', () => {
  const convertTool = TOOLS.find((t) => t.name === 'convert');
  assert.ok(convertTool, 'convert tool present in catalog');
  assert.equal(supportsSvgInConvertSchema(convertTool), true);

  const reply = convertOnDoor({ to: 'svg', files: [{ file_id: 'f1', name: 'logo.png', mime_type: 'image/png' }] }, 'openai');
  assert.ok(reply && JSON.stringify(reply).toLowerCase().includes('svg'), 'convertOnDoor hands off to=svg');
  assert.ok(fs.existsSync(path.join(REPO, 'tools/stage-openai-package.mjs')));
});

test('negative control fails when svg is omitted from convert target formats', () => {
  const stripped = { inputSchema: { properties: { to: { enum: ['jxl', 'png', 'webp'] } } } };
  assert.equal(supportsSvgInConvertSchema(stripped), false);
});
