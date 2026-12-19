// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PRIVATE_WORDS} from './check-jxl-public-words.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const TEXT = /\.(?:mjs|cjs|js|mts|ts|json|md|txt|html|css|yml|yaml|sh)$/, DATA = /(?:^|\/)brotli-dictionary\.mjs$/;
const pattern = new RegExp(PRIVATE_WORDS.find(([kind]) => kind === "another project's case or issue")[1].source, 'i');
const files = [];
for (const entry of await readdir(join(repo, 'images/jxl'), {recursive: true, withFileTypes: true}))
  if (entry.isFile() && TEXT.test(entry.name)) files.push(join(entry.parentPath ?? entry.path, entry.name));
for (const entry of await readdir(join(repo, 'tools'), {withFileTypes: true}))
  if (entry.isFile() && entry.name.startsWith('jxl') && TEXT.test(entry.name)) files.push(join(repo, 'tools', entry.name));
const allowed = [
  ['images/jxl/v7/examples/emdash/media-admin.mjs', '/_emdash/api/import/' + 'word' + 'press/', "EmDash's own import endpoints: the plug-in calls them as they are named"],
  ['images/jxl/v7/test/cli-epub.test.mjs', './fixtures/' + 'guten' + 'berg-peter-rabbit-excerpt.epub', 'Committed public-domain Peter Rabbit EPUB fixture path'],
];
const spared = (path, line) => allowed.some(([file, text]) => file === path && line.includes(text));
const hits = [];
for (const file of files) {
  const path = relative(repo, file);
  if (DATA.test(path)) continue;
  (await readFile(file, 'utf8')).split('\n').forEach((line, index) => {
    const match = pattern.exec(line);
    if (match && !spared(path, line)) hits.push(path + ':' + (index + 1) + ' ("' + match[0] + '")');
  });
}
assert.deepEqual(hits, [], 'rapier-jxl source names another project, case or issue:\n' + hits.join('\n'));
console.log('PASS source words: no other project, case or issue in ' + files.length + ' files of images/jxl and tools/jxl*');
