// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {collectRelativeImports} from './plugin-package.mjs';

test('code imports are read, a template literal is not', () => {
  const text = "import {a} from './a.mjs';\nexport {b} from '../b.mjs';\nconst page = `<script type=module>\nimport {Rapier} from './rapier-embed.mjs';\n</script>`;\nawait import('./c.mjs');\n";
  assert.deepEqual(collectRelativeImports(text, 'code.mjs'), ['./a.mjs', '../b.mjs', './c.mjs']);
});

test('rapier-embed cli.mjs needs no file beside it but its own', () => {
  const file = fileURLToPath(new URL('../packages/rapier-embed/cli.mjs', import.meta.url));
  assert.ok(!collectRelativeImports(readFileSync(file, 'utf8'), file).includes('./rapier-embed.mjs'));
});
