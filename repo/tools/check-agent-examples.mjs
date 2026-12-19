#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS, inputGuide} from '../agent/catalog.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const walk = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? walk(path) : name.endsWith('.md') ? [path] : [];
});
export const DEFAULT_FILES = () => [...walk(join(repo, 'skills')), join(repo, '../docs/agents.md'), join(repo, 'llms.txt'),
  join(repo, 'tools/plugin-package.mjs'), join(repo, 'agent/guide.mjs')];
const NAMES = TOOLS.map(tool => tool.name);
const EXAMPLE = new RegExp('\\b(' + NAMES.join('|') + ')\\s*\\{([^{}]*)\\}', 'g');

export function exampleKeys(body) {
  const keys = [], values = {};
  let depth = 0, quote = null, start = 0;
  const flush = end => {
    const part = body.slice(start, end).trim();
    if (!part) return;
    const match = /^["']?([A-Za-z_][\w]*)["']?\s*(?::\s*([\s\S]*))?$/.exec(part);
    if (match) { keys.push(match[1]); values[match[1]] = match[2]?.trim(); } else keys.push('<unparsed:' + part + '>');
  };
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (quote) { if (char === '\\') index++; else if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") quote = char;
    else if ('[('.includes(char)) depth++;
    else if ('])'.includes(char)) depth--;
    else if (char === ',' && !depth) { flush(index); start = index + 1; }
  }
  flush(body.length);
  return {keys, values};
}

export function checkExamples(files = DEFAULT_FILES()) {
  const problems = [], seen = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(EXAMPLE)) {
      const [whole, name, body] = match;
      const line = text.slice(0, match.index).split('\n').length, where = relative(repo, file) + ':' + line;
      const {keys, values} = exampleKeys(body);
      if (keys.some(key => key.startsWith('<unparsed'))) continue;
      const schema = inputGuide(name, {mcp: true}), allowed = new Set(Object.keys(schema.properties));
      seen.push(where + ' ' + whole);
      for (const key of keys) if (!allowed.has(key)) problems.push(`${where}: ${whole} names ${key}, which ${name} does not accept`);
      if (name === 'open' && keys.includes('title') && !/^["']new["']$/.test(values.note || ''))
        problems.push(`${where}: ${whole} uses title outside note:"new" (name documents with filename)`);
      if (name === 'open' && keys.includes('filename') && keys.includes('note'))
        problems.push(`${where}: ${whole} mixes an ordinary filename with a Note`);
      if (name === 'export' && /^["']sync["']$/.test(values.to || '') && keys.some(key => ['format', 'text', 'block', 'heading', 'revision', 'compare_id'].includes(key)))
        problems.push(`${where}: ${whole} combines to:"sync" with an export selector`);
      if (name === 'read' && keys.includes('guide') && keys.some(key => !['guide', 'document', 'agent', 'operation_id'].includes(key)))
        problems.push(`${where}: ${whole} combines guide with another read selector`);
      if (name === 'show' && keys.includes('code') && !/^["']pair["']$/.test(values.target || ''))
        problems.push(`${where}: ${whole} sends a pairing code without target:"pair"`);
    }
  }
  return {problems, examples: seen};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), {problems, examples} = checkExamples(args.length ? args.map(arg => resolve(arg)) : undefined);
  for (const problem of problems) console.error(problem);
  console.log(`${examples.length} examples checked; ${problems.length} problems`);
  process.exitCode = problems.length ? 1 : 0;
}
