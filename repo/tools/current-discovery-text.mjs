// SPDX-License-Identifier: AGPL-3.0-only
import {MCP_DOOR} from './discovery.mjs';

export const OPENAI_PACKAGE_DOOR = 'https://mcp.rapier.website/openai/mcp';

export function currentDiscoveryText(source, kind, {endpoint = MCP_DOOR} = {}) {
  if (endpoint === MCP_DOOR) return source;
  const anonymous = new URL(endpoint).pathname === '/door/mcp';
  const line = (from, to) => {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    source = source.replace(new RegExp('^' + escaped, 'm'), () => to);
  };
  if (['README.md', 'AGENTS.md', 'SKILL.md'].includes(kind))
    line('1. **Work together live.** Connect to `' + MCP_DOOR + '`, then call `open`',
      '1. **Work together live.** Connect to `' + endpoint + '`, then call `open`');
  if (kind === 'README.md') {
    line('Claude, ChatGPT and any MCP client can work in a document with you. Connect to `' + MCP_DOOR + '` and say',
      'Claude, ChatGPT and any MCP client can work in a document with you. Connect to `' + endpoint + '` and say');
  }
  if (kind === 'llms.txt') {
    line('Connect an MCP client to `' + MCP_DOOR + '` (Streamable HTTP, with or without OAuth)',
      'Connect an MCP client to `' + endpoint + '` (Streamable HTTP, ' + (anonymous ? 'anonymous, without OAuth' : 'with or without OAuth') + ')');
    line('- [1. Work with a person in one live document](https://rapier.website/agents): connect to `' + MCP_DOOR + '`',
      '- [1. Work with a person in one live document](https://rapier.website/agents): connect to `' + endpoint + '`');
    line('Official routes: the Rapier app in ChatGPT, the Rapier plugin in Codex and the Rapier editor extension for VS Code (`rapier.rapier`). Any other MCP client uses `' + MCP_DOOR + '`.',
      'Official routes: the Rapier app in ChatGPT, the Rapier plugin in Codex and the Rapier editor extension for VS Code (`rapier.rapier`). Any other MCP client uses `' + endpoint + '`.');
  }
  if (kind === 'agents.md') {
    if (anonymous) line('OAuth supports `rapier:read`, `rapier:write` and optional `offline_access`.',
      'OAuth on the OpenAI connector at `' + OPENAI_PACKAGE_DOOR + '` and Muse supports `rapier:read`, `rapier:write` and optional `offline_access`.');
  }
  if (kind === 'CONTRIBUTING.md')
    line('For agent integrations, see the [MCP endpoint](' + MCP_DOOR + ')',
      'For agent integrations, see the [MCP endpoint](' + endpoint + ')');
  return source;
}
