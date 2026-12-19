// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unsteppedSource as fold} from './jxl-unstepped.mjs';

const AT = {file: '/codec/v7/steps.mjs', journal: '/codec/step-journal.mjs'};
const unsteppedSource = (text, at = AT) => fold(text, at);

const SOURCE = `import {unit, carried, stage, journaling} from '../step-journal.mjs';
export function* steps(log, n) {
  const a = yield* unit('a', () => n + 1, {save: () => log.push('saved')});
  const b = yield* carried('b-' + n, function () { log.push('b'); return a * 2; });
  const c = yield* stage('c', function* () { const got = yield a; return got + b; }, null, true);
  const d = yield* unit('d-' + n++, () => n);
  const e = journaling() ? -1 : yield* stage('e', () => inner(n));
  return [a, b, c, d, e];
}
function* inner(n) { yield 'inner'; return n * 10; }
`;
const JOURNAL = `function* unit(name, run) { return run(); }
function* carried(name, run) { return run(); }
function* stage(name, steps) { return yield* steps(); }
const journaling = () => false;
`;
const load = text => new Function(JOURNAL + text.replace(/^import[^\n]*\n/, '').replace('export function*', 'function*') + '\nreturn steps;')();
const drive = steps => { const out = [], log = []; const it = steps(log, 3); let r = it.next(); while (!r.done) { out.push(r.value); r = it.next(7); } return {out, log, value: r.value}; };

test('folds the imported calls whose dropped arguments do nothing', () => {
  const folded = unsteppedSource(SOURCE);
  assert.doesNotMatch(folded, /unit\('a'|carried\(|stage\('c'|stage\('e'|journaling\(\)/);
  assert.match(folded, /unit\('d-' \+ n\+\+/, 'a name that counts stays a call');
  assert.deepEqual(drive(load(folded)), drive(load(SOURCE)));
});

test('leaves a file whose unit is not step-journal.mjs’s', () => {
  const text = `import {unit} from './units.mjs';\nexport function* steps() { return yield* unit('a', () => 1); }\n`;
  assert.equal(unsteppedSource(text), text);
});

test('finds the journal by the module an import resolves to, never by its spelling (ruling 123)', () => {
  const moved = SOURCE.replace("'../step-journal.mjs'", "'../core/../step-journal.mjs'");
  assert.deepEqual(drive(load(unsteppedSource(moved))), drive(load(SOURCE)));
  assert.doesNotMatch(unsteppedSource(moved), /unit\('a'/);
  const deeper = {file: '/codec/core/v7/steps.mjs', journal: '/codec/core/step-journal.mjs'};
  assert.doesNotMatch(unsteppedSource(SOURCE, deeper), /unit\('a'|journaling\(\)/);
  const elsewhere = SOURCE.replace("'../step-journal.mjs'", "'./step-journal.mjs'");
  assert.equal(unsteppedSource(elsewhere), elsewhere, 'v7/step-journal.mjs is another module');
  const aliased = `import {unit as u, journaling as j} from '../step-journal.mjs';\nexport function* steps() { const a = j() ? 0 : yield* u('a', () => 1); return a; }\n`;
  assert.equal(unsteppedSource(aliased).includes("u('a'"), false);
  assert.match(unsteppedSource(aliased), /false \? 0/);
});
