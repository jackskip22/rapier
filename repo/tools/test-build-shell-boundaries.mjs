// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildShellSource} from './build-reuse.mjs';

test('deferred vendor boundaries ignore separators left by earlier assemblies', () => {
  const vendor = id => `<script type="text/rapier-vendor" id="${id}">\npacked\n</script>`;
  const compact = '<main></main>\n' + vendor('lib-gpu-lexer') + '\n' + vendor('lib-acorn') + '\n</body>';
  const previous = '<main></main>\n\n' + vendor('lib-gpu-lexer') + '\n\n<!-- RAPIER_RUNTIME_BEGIN -->generated<!-- RAPIER_RUNTIME_END -->\n' + vendor('lib-acorn') + '\n\n</body>';
  const normalized = buildShellSource(compact);
  assert.equal(buildShellSource(previous), normalized);
  assert.equal(buildShellSource(normalized), normalized);
  assert.match(normalized, /<main><\/main>/);
  const built = '<main></main>\n\n' + vendor('lib-gpu-lexer') + '\n\n<!-- RAPIER_RUNTIME_BEGIN -->\ngenerated' + vendor('lib-acorn') + '\n<!-- RAPIER_RUNTIME_END -->\n\n</body>';
  assert.equal(buildShellSource(built), normalized);
});

test('the head scripts the build writes (charset repair, boot theme) are not template', () => {
  const head = '<meta name="viewport" content="width=device-width">';
  const built = '<script id="rapier-charset">(function(){})()</script>\n<script id="rapier-boot-theme">x</script>\n<style id="rapier-boot-theme-style">html{}</style>\n' + head;
  const older = '<script id="rapier-boot-theme">y</script>\n<style id="rapier-boot-theme-style">body{}</style>\n' + head;
  assert.equal(buildShellSource(built), buildShellSource(older));
  assert.equal(buildShellSource(built), buildShellSource(head));
});
