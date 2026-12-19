// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = process.env.RAPIER_SKILL_SOURCE || fileURLToPath(new URL('../', import.meta.url));
const routes = [
  ['rapier-agent-door', [/open \{text, filename\}/, /open \{document\}/, /read \{document, state:true\}/],
    [/does not provide a shell/, /do not open a hosted workspace just to start/i]],
  ['rapier-html', [/The page opens in any browser, offline/, /It is the Rapier editor/, /Otherwise (?:run the published helper \(`npx`, below\) when Node 22, npm and a supported file surface|use the helper installed with this skill \(below\) when Node 22, a supported file surface and a Rapier `\.html` page to build on) are available/],
    [/do not call MCP `open` or `export` as a fallback/, /do not claim to have created the file/i]],
  ['rapier-markdown', [/preserve the supplied source/, /deliver a `\.md` file/, /Markdown standard and Will regions/, /embedded pictures and editable drawing recipes/],
    [/Do not call MCP `open` for this local route/, /only when the person asks to work in a shared document/]],
  ['embed-rapier', [/supplied application code/, /published embed contract/, /storage under the host application/],
    [/Do not create a hosted document/, /do not substitute connector calls for its browser API/i]],
];
for (const [name, positive, negative] of routes) test(name + ' chooses its route before the broader workflow', () => {
  const text = readFileSync(resolve(repo, 'skills', name, 'SKILL.md'), 'utf8');
  assert.match(text, new RegExp('^---\\nname: ' + name + '\\ndescription: [^\\n]+\\n---\\n'));
  const match = /^---\n[\s\S]*?\n---\n\n# [^\n]+\n\n## Start here\n\n([\s\S]*?)\n\n(?=\S)/.exec(text);
  assert.ok(match, 'The route must be the first section, after unchanged frontmatter and title');
  const start = text.indexOf('## Start here'), next = text.indexOf('\n## ', start + 1);
  const entry = text.slice(start, next < 0 ? text.length : next);
  for (const pattern of [...positive, ...negative]) assert.match(entry, pattern);
  assert.match(entry, /explanation-only request, answer in chat without creating a document/);
  assert.match(entry, /required content or integration details are missing, ask for them/);
  assert.match(entry, /do not create an empty hosted workspace/i);
  assert.match(entry, /Honor no-upload or no-host instructions/);
  assert.match(entry, /workflow choices below are alternatives, not steps to run/);
  assert.match(entry, /Skip hosted suggestions[\s\S]*for local-only or embed-only work/);
});
