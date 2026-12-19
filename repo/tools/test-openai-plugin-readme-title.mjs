import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('OpenAI plugin public README title leads with Markdown Editor & Art', () => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const staged = mkdtempSync(join(tmpdir(), 'rapier-openai-readme-'));
  try {
    execFileSync(process.execPath, [join(repoRoot, 'tools/stage-plugin.mjs'), staged, '--openai'], {
      cwd: repoRoot,
      stdio: 'pipe',
    });
    const readme = readFileSync(join(staged, 'README.md'), 'utf8');
    const firstLine = readme.split('\n')[0];
    assert.match(firstLine, /^# Markdown Editor & Art\b/);
    assert.doesNotMatch(firstLine, /^# Rapier, the OpenAI plugin$/);
  } finally {
    rmSync(staged, {recursive: true, force: true});
  }
});
