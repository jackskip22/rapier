// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {declarations} from './check-satellite-support.mjs';

const source = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const plan = vm.runInNewContext(declarations(source, [
  '_rapierListItemTree', '_rapierListItemGroup', '_rapierListItemMovePlan',
]) + '\n_rapierListItemMovePlan', {}, {timeout: 3000});

for (const row of [
  {
    name: 'bullet move preserves words and line endings',
    source: '- alpha\n- βeta\n- gamma', at: 0, parent: -1, before: -1,
    expected: '- βeta\n- gamma\n- alpha',
  },
  {
    name: 'task move carries the checked value with its text',
    source: '- [x] paid\n- [ ] unpaid\n- [x] done', at: 0, parent: -1, before: 2,
    expected: '- [ ] unpaid\n- [x] paid\n- [x] done',
  },
  {
    name: 'ordered move keeps destination markers and inline formatting',
    source: '7. first\n8. **second**\n9. third', at: 0, parent: -1, before: -1,
    expected: '7. **second**\n8. third\n9. first',
  },
  {
    name: 'mixed LF and CRLF stay mixed rather than normalizing every row',
    source: '- α😀\r\n- 蘑菇\n- grapheme é\r\n', at: 0, parent: -1, before: -1,
    expected: '- 蘑菇\r\n- grapheme é\n- α😀\r\n',
  },
  {
    name: 'a final line without newline stays without newline',
    source: '- a\n- b', at: 0, parent: -1, before: -1,
    expected: '- b\n- a',
  },
  {
    name: 'fenced child text is not accidentally treated as a list item',
    source: '- parent\n  ```js\n  - not a list item\n  ```\n  continuation\n- sibling\n- tail',
    at: 0, parent: -1, before: -1,
    expected: '- sibling\n- tail\n- parent\n  ```js\n  - not a list item\n  ```\n  continuation',
  },
  {
    name: 'nested descendants travel with parent without changing indentation',
    source: '- parent\n  - child\n    - grandchild\n- sibling\n- tail',
    at: 0, parent: -1, before: -1,
    expected: '- sibling\n- tail\n- parent\n  - child\n    - grandchild',
  },
  {
    name: 'nested siblings reorder only under their own parent',
    source: '- parent\n  - first\n  - second\n- other',
    at: 1, parent: 0, before: -1,
    expected: '- parent\n  - second\n  - first\n- other',
  },
  {
    name: 'uniform CRLF remains CRLF including trailing final break',
    source: '- a\r\n- b\r\n- c\r\n', at: 0, parent: -1, before: -1,
    expected: '- b\r\n- c\r\n- a\r\n',
  },
  {
    name: 'adjacent placement is a no-op, not a second Undo transaction',
    source: '- a\n- b', at: 0, parent: -1, before: 1,
    expected: null,
  },
]) {
  test(row.name, () => {
    const result = plan({raw: row.source, at: row.at}, {
      raw: null, parent: row.parent, before: row.before,
    });
    assert.equal(result?.from ?? null, row.expected);
  });
}

test('cross-list move inherits destination newline style and preserves source remainder', () => {
  const result = plan({raw: '- a\n- b', at: 0}, {
    raw: '- x\r\n- y\r\n', parent: -1, before: 1,
  });
  assert.equal(result.from, '- b');
  assert.equal(result.to, '- x\r\n- a\r\n- y\r\n');
  assert.equal(result.landing, 1);
});
