// SPDX-License-Identifier: AGPL-3.0-only
import {readFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {currentDiscoveryText} from './current-discovery-text.mjs';

export const PUBLIC_DOC_FILES = ['rapier.md', 'agents.md', 'embed-contract.md', 'markdown-standard.md',
  'markdown-profile.md', 'standard-adoption.md', 'will.md', 'ledger-format.md', 'build.json'];

export function publicReferenceParts({out, repo, encoder, pluginDir = 'plugin'}) {
  const rapier = 'https://github.com/jackskip22/rapier/blob/main/', plugins = 'https://github.com/jackskip22/rapier-plugins/blob/main/npm/';
  return [[join(out, 'README.md'), rapier + 'README.md'],
		...PUBLIC_DOC_FILES.filter(f => f.endsWith('.md')).map(f => [join(out, 'docs', f), rapier + 'docs/' + f]),
		...['rapier-agent-door', 'rapier-html', 'rapier-markdown', 'embed-rapier'].map(s => [join(out, pluginDir, 'skills', s, 'SKILL.md'), rapier + pluginDir + '/skills/' + s + '/SKILL.md']),
		[join(repo, 'kit/README.md'), plugins + 'rapier-markdown-kit/README.md'],
		[join(repo, 'packages/rapier-embed/README.md'), plugins + 'rapier-embed/README.md'],
		[join(encoder, 'README.md'), 'https://github.com/jackskip22/rapier-jxl/blob/main/README.md']];
}

export async function publicReference({out, repo, encoder, pluginDir, target}) {
  const head = currentDiscoveryText(await readFile(join(repo, 'llms.txt'), 'utf8'), 'llms.txt', target).split(/\n(?=##? |[-*] )/)[0].trim();
  let full = head + '\n';
  for (const [path, url] of publicReferenceParts({out, repo, encoder, pluginDir}))
    full += '\n# ' + url + '\n\n' + currentDiscoveryText(await readFile(path, 'utf8'), basename(path), target).trim() + '\n';
  return full;
}
