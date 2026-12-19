#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {seoSection, seoDoorSections} from './seo-page.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RETIRED = [/suggested edits?/i, /suggest(?:s|ing)? (?:changes|edits)/i, /mcp\.rapier\.website\/muse/];
const MODE = [/Rapier Water\b/, /\*\*Water\*\*/, /\bWater (?:needs|is|brush|selected|mode)\b/, /with Water\b/, /Paint and Water\b/, /compatible browser/i];
const texts = {};
for (const file of ['README.md', 'llms.txt', 'AGENTS.md', 'tools/seo-page.mjs', 'door-worker.js', 'tools/build.mjs', 'manifest.json', '../docs/agents.md'])
  texts[file] = await readFile(resolve(root, file), 'utf8');
const guides = {'/': seoSection(), ...seoDoorSections(await readFile(resolve(root, 'editor/engine.js'), 'utf8'), await readFile(resolve(root, 'editor/ui.html'), 'utf8'))};
for (const [path, html] of Object.entries(guides)) texts['guide ' + path] = html;
for (const [name, text] of Object.entries(texts)) {
  for (const pattern of RETIRED) assert.equal(pattern.test(text), false, name + ' names a removed feature: ' + pattern);
  if (name !== 'tools/build.mjs') for (const pattern of MODE) assert.equal(pattern.test(text), false, name + ' calls watercolor Water: ' + pattern);
}
assert.equal(/aurora/i.test(guides['/draw']), false, '/draw keeps the caption of a picture it left out');
assert.match(guides['/draw'], /use the paint brush icon in the formatting toolbar/);
for (const words of ['JPEG XL', 'oil', 'Linux', 'Grok Bot']) assert.ok(guides['/'].includes(words), 'home summary misses ' + words);
console.log('retired words: none in the public texts or the guides; /draw drops the specimens it leaves out; home names its tools');
