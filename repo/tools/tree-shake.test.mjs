// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {shakeModule, pruneImports, declaresOnly, dropBareImports} from './tree-shake.mjs';

test('one dropped binding or alias preserves its directly exported siblings', async () => {
  const source = 'let calls = 0; function init() { calls++; return [() => calls, 9]; }\n' +
    'export const [prepare, secondary] = init(); export {prepare as alternate};';
  const partial = shakeModule(source, ['secondary', 'alternate']);
  const live = await import('data:text/javascript,' + encodeURIComponent(partial.source));
  assert.equal(live.prepare(), 1);
  assert.equal(live.secondary, 9);
  assert.equal(live.alternate, undefined);
  assert.deepEqual(partial.unexported, ['alternate']);
  const all = shakeModule(source, ['prepare', 'secondary', 'alternate']);
  assert.equal(all.source.includes('init()'), false);
});

test('a dropped re-export becomes a bare import, and an unread import too', () => {
  const plugin = "import {capture} from './container.mjs';\nexport function header(x) { return x; }\nexport {inspect, edit} from './inspect-edit.mjs';\nexport function stream(s) { return capture(s); }\n";
  const shaken = pruneImports(shakeModule(plugin, ['inspect', 'edit', 'stream']).source);
  assert.match(shaken, /import '\.\/inspect-edit\.mjs';/);
  assert.match(shaken, /import '\.\/container\.mjs';/);
  assert.match(shaken, /export function header/);
  assert.doesNotMatch(shaken, /stream|capture\(/);
});

test('declaresOnly: declarations and quiet initializers only', () => {
  for (const source of ["import './a.mjs';\nexport function f() { g(); }\nconst x = 1, y = [1, 'a', {b: 2}], z = () => h();\nexport class C {}\nexport {f as g};",
    "const DETAILS = ['metadata', 'layout'];\nexport const capture = options => options;", "export const s = `a${1}`;"])
    assert.equal(declaresOnly(source), true, source);
  for (const source of ["register();", "const x = Object.freeze({});", "const m = new Map();", "addPart('features', {});", "export const y = f();",
    "class D extends B {}", "const o = {[k]: 1};", "const a = [...list()];", "if (x) y();"])
    assert.equal(declaresOnly(source), false, source);
});

test('dropBareImports removes only the named bare imports', () => {
  const source = "import './a.mjs';\nimport './b.mjs';\nimport {c} from './a.mjs';\nexport const d = c;\n";
  const out = dropBareImports(source, new Set(['a']), node => node.source.value.slice(2, -4));
  assert.equal(out.includes("import './a.mjs';"), false);
  assert.ok(out.includes("import './b.mjs';") && out.includes("import {c} from './a.mjs';"));
});
