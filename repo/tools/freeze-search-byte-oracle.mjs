// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import '../agent/markdown-server.mjs';
import {documentAssets} from '../images/assets.mjs';
import {projectText} from './witnesses/_notes-search-body-reference.mjs';
import {projectCard} from '../notes/model.mjs';
import {buildLinkIndex} from '../notes/links.mjs';
import {BYTE_CORPUS} from './witnesses/_notes-search-byte-corpus.mjs';

const args = process.argv.slice(2);
if (args.length > 1 || args.length && args[0] !== '--write') throw new Error('Use --write to regenerate the search byte oracle, or no option to check it.');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hash = value => sha(JSON.stringify(value)), encoder = new TextEncoder();
const rows = {};
for (const {name, source, bytes} of BYTE_CORPUS) {
  const file = name + '.md', {blocks} = documentAssets(source);
  rows[name] = {
    sourceSha256: sha(bytes),
    grammar: blocks.map(({id, start, end, payloadStart, payloadEnd, active, topLevel}) => ({id, start, end, payloadStart, payloadEnd, active, topLevel})),
    payloads: blocks.filter(row => row.payloadStart != null).map(row => ({
      start: encoder.encode(source.slice(0, row.payloadStart)).length,
      end: encoder.encode(source.slice(0, row.payloadEnd)).length,
    })),
    projection: hash(projectText(source)),
    card: hash(projectCard(file, source)),
    links: hash([...buildLinkIndex(new Map([[file, source], ['Other.md', '# Other']])).out]),
  };
}
const output = JSON.stringify(rows, null, 2) + '\n';
const target = new URL('./witnesses/_notes-search-byte-oracle.json', import.meta.url);
if (args[0] === '--write') await writeFile(target, output);
else if (await readFile(target, 'utf8') !== output) throw new Error('Search byte oracle differs. Review the corpus and reference before regenerating with --write.');
console.log('Search byte oracle ' + (args[0] === '--write' ? 'written' : 'unchanged') + ': ' + BYTE_CORPUS.length + ' vectors; SHA-256 ' + sha(output));
