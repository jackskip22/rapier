#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mcpDescriptors, UI_RESOURCE} from '../agent/catalog.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = resolve(here, '../../docs/agents.md');

export function checkAgentsPage(page = readFileSync(PAGE, 'utf8'), tools = mcpDescriptors({uiResource: UI_RESOURCE})) {
  const problems = [];
  const lines = new Set(page.split('\n'));
  for (const tool of tools) {
    if (!lines.has('- **`' + tool.name + '`**: ' + tool.description)) problems.push('docs/agents.md does not quote the ' + tool.name + ' description as the catalog has it');
  }
  const quoted = [...page.matchAll(/^- \*\*`(\w+)`\*\*: /gm)].map(match => match[1]);
  for (const name of quoted) if (!tools.some(tool => tool.name === name)) problems.push('docs/agents.md quotes ' + name + ', which is not a tool');
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkAgentsPage();
  for (const problem of problems) console.error(problem);
  console.log('agents page: ' + problems.length + ' problems');
  process.exitCode = problems.length ? 1 : 0;
}
