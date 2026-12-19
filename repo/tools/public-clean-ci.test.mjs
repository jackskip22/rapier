// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {publicationFiles} from './publication-files.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const PUBLISHED_BYTES = 'cb498d7a3b45a683cbfb32feaad3e15e4709409e3ce18a2f099bc6035667af30';

test('the public stage carries the clean-ci workflow exactly as published', async () => {
  const source = new URL('../.github/clean-ci-workflow.yml', import.meta.url);
  assert.equal(createHash('sha256').update(readFileSync(source)).digest('hex'), PUBLISHED_BYTES);
  const files = await publicationFiles('public', repo, {artifacts: false});
  assert.ok(files.some(row => row.source === fileURLToPath(source)), 'the public publication does not read it');
  assert.match(readFileSync(new URL('./stage-public.mjs', import.meta.url), 'utf8'),
    /cp\(join\(repo, '\.github\/clean-ci-workflow\.yml'\), join\(out, '\.github\/workflows\/clean-ci\.yml'\)\)/);
  const listed = readFileSync(new URL('../../handover/public-edits.tsv', import.meta.url), 'utf8').split('\n')
    .some(line => line.startsWith('public\t00e67f6bbf61f5caad15196b1919a6fd8200a8d1\t'));
  assert.ok(listed, 'handover/public-edits.tsv does not list it');
});
