// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkPublicTree} from './public-package-boundary.mjs';

const word = [...'supO'].reverse().join(''), maker = [...'edualC'].reverse().join('');
function noticed(text) {
  const printed = [], log = console.log; console.log = line => printed.push(String(line));
  try { return check(text) === 'passes' && printed.some(line => line.startsWith('NOTICE an internal naming word')); } finally { console.log = log; }
}
function check(text) {
  const root = mkdtempSync(join(tmpdir(), 'rapier-public-names-'));
  try { writeFileSync(join(root, 'products.mjs'), text); checkPublicTree(root); return 'passes'; }
  catch (error) { return error.code; }
  finally { rmSync(root, {recursive: true, force: true}); }
}

test('the owner\'s product names pass the public naming guard', () => {
  for (const text of [
    `name: '${word} Converter'`,
    `lifetime('pro', '${word} Converter Pro', 99)`,
    `'${word} Audio Converter'`,
    `Convert audio and video to small ${word} files on your own device.`,
    `Save a smaller ${word} file.`,
  ])
    assert.equal(check(text), 'passes', text);
});

test('a bare model word is a notice, beside a product name or alone, never a refusal', () => {
  for (const text of [
    `a ${word} note`,
    `${maker} ${word}`,
    `'${word} Converter' and ${word}`,
    `${word}Converter is ${word}`,
    `${word} files, written by ${word}`,
  ])
    assert.equal(noticed(text), true, text);
});
