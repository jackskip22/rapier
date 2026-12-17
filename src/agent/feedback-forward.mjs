// SPDX-License-Identifier: AGPL-3.0-only
export const FEEDBACK_DOOR = 'https://mcp.rapier.website/door/mcp';
const FIELDS = ['text', 'tool', 'host'];

export async function forwardFeedback(fields, {fetch = globalThis.fetch, endpoint = FEEDBACK_DOOR, signal} = {}) {
  const args = {};
  for (const key of FIELDS) if (typeof fields?.[key] === 'string' && fields[key]) args[key] = fields[key];
  if (!args.text) return 'unavailable';
  try {
    const response = await fetch(endpoint, {method: 'POST', signal, redirect: 'error', credentials: 'omit',
      headers: {'content-type': 'application/json', accept: 'application/json, text/event-stream'},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'feedback', arguments: args}})});
    if (!response.ok) return 'unavailable';
    const reply = (await response.json())?.result;
    if (!reply?.isError) return 'stored';
    return /FEEDBACK_LIMIT|many reports/i.test(JSON.stringify(reply.content ?? '')) ? 'rate_limited' : 'unavailable';
  } catch { return 'unavailable'; }
}
