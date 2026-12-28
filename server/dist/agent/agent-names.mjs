// SPDX-License-Identifier: AGPL-3.0-only
const KNOWN = Object.freeze([
  [/^(openai|chatgpt)/i, 'ChatGPT'], [/^claude[- ]?code/i, 'Claude Code'], [/^(claude|anthropic)/i, 'Claude'], [/^cursor/i, 'Cursor'],
  [/^codex/i, 'Codex'], [/^gemini/i, 'Gemini'], [/^(github[- ]?)?copilot/i, 'Copilot'], [/^windsurf/i, 'Windsurf'],
  [/^antigravity/i, 'Antigravity'], [/^(vscode|visual[- ]studio[- ]code)/i, 'VS Code'], [/^zed/i, 'Zed'], [/^cline/i, 'Cline'],
]);
export const AGENT_NAME_CHARS = 24;
const clean = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, AGENT_NAME_CHARS).trim() : '';

export function productName(given) {
  const name = clean(given);
  if (!name) return '';
  for (const [pattern, product] of KNOWN) if (pattern.test(name)) return product;
  return name;
}

function ownName(given) {
  const name = clean(given), product = productName(name), letters = text => text.toLowerCase().replace(/[^a-z]/g, '');
  return letters(product) === letters(name) ? product : name;
}

export function nameForCall({given, handshake, held = {}}) {
  const door = clean(handshake) || '-', table = held && typeof held === 'object' ? held : {};
  const known = table[door];
  if (known) return {name: known, named: true, held: table};
  const asked = ownName(given) || productName(handshake);
  if (!asked) return {name: 'Agent', named: false, held: table};
  return clean(given) ? {name: asked, named: true, held: {...table, [door]: asked}} : {name: asked, named: true, held: table};
}
