// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {identityStyles} from './bench-identity.mjs';

test('the benchmark identity does not change with a sheet comment', () => {
  const whole = [{id: 'a', path: 'a.css', css: '/* SPDX-License-Identifier: MIT\n * Self-contained.\n */@property --x{syntax:"*"}.a{color:red}'}];
  const trimmed = [{id: 'a', path: 'a.css', css: '/* SPDX-License-Identifier: MIT */@property --x{syntax:"*"}.a{color:red}'}];
  assert.deepEqual(identityStyles(whole), identityStyles(trimmed));
  assert.notDeepEqual(identityStyles(whole), identityStyles([{id: 'a', path: 'a.css', css: '.a{color:blue}'}]));
});
