// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stageVscodePublic} from './stage-vscode.mjs';
import {STAGED, extensionFindings} from '../vscode/stage.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {checkPublicVoice} from './public-voice.mjs';

test('vscode/ and its workflow are staged, and nothing private', async () => {
  const out = await mkdtemp(join(tmpdir(), 'stage-vscode-'));
  try {
    const staged = await stageVscodePublic(out);
    assert.equal(staged.id, 'rapier.rapier');
    assert.deepEqual(extensionFindings(out), []);
    assert.ok(STAGED.includes('dist/host.js') && !STAGED.includes('dist/rapier.html'), 'the page is the root one, copied at packaging');
    const workflow = await readFile(join(out, '.github/workflows/vscode.yml'), 'utf8');
    assert.match(workflow, /cp rapier\.html vscode\/dist\/rapier\.html/);
    checkPublicTree(out);
    checkPublicVoice(out);
    await writeFile(join(out, 'vscode/README.md'), (await readFile(join(out, 'vscode/README.md'), 'utf8')) + '\n' + 'Co-' + 'Authored-By: someone\n');
    assert.throws(() => checkPublicTree(out), /internal naming word/);
    await writeFile(join(out, 'vscode/notes.md'), 'x');
    assert.ok(extensionFindings(out).some(f => /notes\.md/.test(f)));
  } finally { await rm(out, {recursive: true, force: true}); }
});
