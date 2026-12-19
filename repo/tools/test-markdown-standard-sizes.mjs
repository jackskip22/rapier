import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css = readFileSync(new URL('../spec/markdown-style.css', import.meta.url), 'utf8');
const doc = readFileSync(new URL('../../docs/markdown-standard.md', import.meta.url), 'utf8');

test('the type table in the Markdown standard matches the stylesheet', () => {
  const set = {};
  for (let level = 1; level <= 6; level++) {
    const rule = new RegExp('^& h' + level + '\\{([^}]*)\\}', 'm').exec(css)?.[1] || '';
    set['h' + level] = {size: Number(/font-size:calc\(var\(--md-text-body\) \* ([\d.]+)\)/.exec(rule)?.[1] ?? 1),
      lines: Number(/line-height:calc\(var\(--md-line\) \* ([\d.]+)\)/.exec(rule)?.[1] ?? 1)};
  }
  const table = doc.split('\n').filter(row => /^\| h[1-6](?:, h[1-6])* \|/.test(row));
  assert.ok(table.length >= 3, 'the heading rows are in the table');
  const said = {};
  for (const row of table) {
    const [names, sizes, box] = row.split('|').slice(1, 4).map(cell => cell.trim());
    const levels = names.split(', '), numbers = sizes.split(', ').map(Number), lines = Number(/^([\d.]+) lines?$/.exec(box)?.[1]);
    levels.forEach((level, index) => { said[level] = {size: numbers[index], lines}; });
  }
  assert.deepEqual(said, set);
});
