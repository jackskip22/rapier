import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mcpDescriptors, UI_RESOURCE} from '../agent/catalog.mjs';
import {INSTRUCTIONS} from '../agent/guide.mjs';

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--capture')) throw new Error('Usage: node tools/catalog-tokens.mjs [--capture tools-list.json]');
const captured = args.length ? JSON.parse(readFileSync(args[1], 'utf8')) : null;
const listing = captured ? captured.jsonrpc === '2.0' ? captured.result : captured : {tools: mcpDescriptors({uiResource: UI_RESOURCE})};
if (!Array.isArray(listing?.tools)) throw new Error('The capture must be a tools/list result, with or without its JSON-RPC envelope.');
const model = listing.tools.filter(tool => !tool._meta?.ui?.visibility || tool._meta.ui.visibility.includes('model'));
const texts = [], measured = value => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const result = {bytes_utf8: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex')};
  texts.push({text, result});
  return result;
};
const report = {
  source: captured ? {kind: 'captured-tools-list', path: args[1]} : {kind: 'canonical-catalog-projection', profile: 'anonymous-mcp-with-ui'},
  method: {
    compact: 'JSON.stringify(result), with captured property order and no whitespace or trailing newline; excludes JSON-RPC framing.',
    model_visible: 'Keep every field of rows whose _meta.ui.visibility contains model or is absent.',
    input_projection: 'Only name, description and inputSchema; this is an analytical projection, not an observed host prompt.',
    tokens: 'Exact stated text under o200k_base and cl100k_base; special-token spellings are ordinary text. No host framing, caching or billing is inferred.',
  },
  tools: {all: listing.tools.length, model_visible: model.length},
  all_rows: measured(listing),
  model_visible: measured({...listing, tools: model}),
  name_description_input: measured({tools: model.map(({name, description, inputSchema}) => ({name, description, inputSchema}))}),
  ...(!captured ? {instructions: {full: measured(INSTRUCTIONS), first_2048_utf16_units: measured(INSTRUCTIONS.slice(0, 2048))}} : {}),
  per_tool: model.map(tool => ({name: tool.name, descriptor: measured(tool), input: measured(tool.inputSchema), output: measured(tool.outputSchema || {}), description: measured(tool.description || '')})),
};
const python = String.raw`import json, sys, tiktoken
encodings = {name: tiktoken.get_encoding(name) for name in ['o200k_base', 'cl100k_base']}
texts = json.load(sys.stdin)
print(json.dumps({'version': tiktoken.__version__, 'python': sys.version.split()[0],
  'counts': [{name: len(enc.encode(text, disallowed_special=())) for name, enc in encodings.items()} for text in texts]}))`;
const child = spawnSync(process.env.TOKENIZER_PYTHON || 'python3', ['-c', python], {input: JSON.stringify(texts.map(row => row.text)), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024});
if (child.error || child.status !== 0) throw new Error('Exact tokenizer unavailable. Install the official Python tiktoken package or set TOKENIZER_PYTHON.\n' + (child.stderr || child.error?.message || 'Tokenizer failed.'));
const {counts, ...tokenizer} = JSON.parse(child.stdout);
if (counts.length !== texts.length) throw new Error('Tokenizer returned incomplete measurements.');
texts.forEach((row, index) => { row.result.tokens = counts[index]; });
console.log(JSON.stringify({...report, tokenizer}, null, 2));
