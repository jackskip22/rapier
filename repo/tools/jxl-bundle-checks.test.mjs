// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import acorn from '../agent/vendor/acorn.mjs';
import {deadBindings, foldedButCalled, foldedMethodsCalled, lostThrows, refuseAssumingOptions, declarationLayouts, importCalls, codedMessages, provenDead} from './jxl-bundle-checks.mjs';

test('a binding set to null and called by code the module reaches is found, with its caller', () => {
  const found = deadBindings(`var banded = null;\nfunction image(x) { return banded(x); }\nexport function entry(x) { return image(x); }`);
  assert.deepEqual(found.map(f => [f.name, f.from]), [['banded', 'image']]);
});
test('a call in a function nothing reaches is the stub doing its job', () => {
  assert.deepEqual(deadBindings(`var banded = null;\nfunction image(x) { return banded(x); }\nexport function entry(x) { return x; }`), []);
});
test('a function declared inside another and named by nothing does not reach what it calls', () => {
  assert.deepEqual(deadBindings(`var curve = null;\nfunction follow() { return curve(1); }\nexport function search() { function fit() { return follow(); } return 1; }`), []);
});
test('a call the module guards, an optional call and a rebound name are not faults', () => {
  assert.deepEqual(deadBindings(`var hook = null, late = null;\nexport function a() { if (hook) hook(); hook && hook(); return late?.(); }`), []);
  assert.deepEqual(deadBindings(`var hook = null;\nexport function set(f) { hook = f; }\nexport function a() { return hook(); }`), []);
});
test('an empty function called for nothing is a cut probe; its result used, or built with new, is a fault', () => {
  assert.deepEqual(deadBindings(`var trace = () => {};\nexport function a() { trace('x'); return 1; }`), []);
  assert.equal(deadBindings(`var trace = () => {};\nexport function a() { return trace('x').length; }`).length, 1);
  assert.equal(deadBindings(`var Maker = () => {};\nexport function a() { return new Maker(); }`).length, 1);
});
test('only what the folds cut is asked: a source flag that nulls a binding is the module\'s design', () => {
  const designed = `var photo = null;\nexport function a() { return photo(); }`;
  assert.deepEqual(foldedButCalled(designed, designed), []);
  assert.deepEqual(foldedButCalled(designed, `var photo = function() { return 1; };\nexport function a() { return photo(); }`).map(f => f.name), ['photo']);
});
test('a method the folds cut and the module still calls is found, with its caller (FOLD-E5-SHAPES-9)', () => {
  const unfolded = `const lexer = {plan() { return 1; }, guide() { return 2; }};\nexport function shapes() { return lexer.guide(); }`;
  const folded = `const lexer = {plan() { return 1; }};\nexport function shapes() { return lexer.guide(); }`;
  assert.deepEqual(foldedMethodsCalled(folded, unfolded).map(f => [f.name, f.from]), [['guide', 'shapes']]);
  assert.deepEqual(foldedMethodsCalled(`const lexer = {plan() { return 1; }};\nexport function shapes() { return lexer.plan(); }`, unfolded), []);
  const guarded = `const lexer = {plan() { return 1; }};\nexport function shapes() { return typeof lexer.guide === 'function' ? lexer.guide() : lexer.guide?.(); }`;
  assert.deepEqual(foldedMethodsCalled(guarded, unfolded), []);
  assert.deepEqual(foldedMethodsCalled(`const o = {};\nexport function a(x) { return Math.max(x, 1); }`, `const o = {max() { return 0; }};\nexport function a(x) { return Math.max(x, 1); }`), []);
});
test('a coded refusal the minifier removed is named, one it moved is not', () => {
  const before = `function reach(b) { try { new Uint8Array(b); } catch { throw fail('JXL_INPUT', 'The ArrayBuffer is detached or too small.'); } }\nfunction two() { throw fail('JXL_SIZE', 'Too big: ' + 3); }`;
  assert.deepEqual(lostThrows(before, `function two() { throw fail('JXL_SIZE', 'Too big: ' + 3); }`).map(l => l.message), ['The ArrayBuffer is detached or too small.']);
  assert.deepEqual(lostThrows(before, `const x = fail; throw x('JXL_INPUT', 'The ArrayBuffer is detached or too small.'); throw x('JXL_SIZE', 'Too big: ' + 3);`), []);
});
test('a terser set that assumes constructors, getters or named functions have no effect is refused', () => {
  assert.throws(() => refuseAssumingOptions('x', {pure_new: true}), /pure_new/);
  assert.throws(() => refuseAssumingOptions('x', {keep_fargs: false, unsafe: true}), /keep_fargs: false, unsafe|unsafe, keep_fargs/);
  assert.doesNotThrow(() => refuseAssumingOptions('x', {passes: 2, inline: 1, pure_new: false, keep_fargs: true}));
});

test('declaration orders retain original text and compact safe boundaries without raw growth', () => {
  const source = '/*! banner */\n"use strict";const trace=[];function first(){return 1}trace.push(first());function second(){return 2}trace.push(second());export{trace,first,second};';
  const layouts = declarationLayouts(source);
  assert.equal(layouts[0], source);
  assert.equal(layouts.length, 3);
  for (const text of layouts.slice(1)) {
    assert.ok(text.startsWith('/*! banner */\n"use strict";'));
    assert.equal(text.split('\n').length, source.split('\n').length);
    assert.ok(Buffer.byteLength(text) <= Buffer.byteLength(source));
    assert.ok(text.indexOf('function first') < text.indexOf('function second'));
    assert.ok(text.indexOf('trace.push(first())') < text.indexOf('trace.push(second())'));
  }
});

test('compact declarations preserve initialization, calls, function source and coded refusals', async () => {
  const source = 'const trace=[];trace.push(first());function first(){return second()}trace.push("after");function second(){return "before"}export{trace,first,second};export function refuse(){throw Object.assign(new Error("kept"),{code:"JXL_INPUT"})}';
  const layouts = declarationLayouts(source);
  assert.equal(layouts.length, 3);
  for (const [index, text] of layouts.entries()) {
    const module = await import('data:text/javascript;base64,' + Buffer.from(text + '\n// layout ' + index).toString('base64'));
    assert.deepEqual(module.trace, ['before', 'after']);
    assert.equal(module.first.toString(), 'function first(){return second()}');
    assert.equal(module.second.toString(), 'function second(){return "before"}');
    assert.throws(module.refuse, {code: 'JXL_INPUT', message: 'kept'});
  }
});

test('a valid parse with merged call and bracket expressions is refused', () => {
  const source = 'const values=[];function first(){return 1}function second(){return 2}values.push(first())\nfunction third(){return 3}\n[second()].forEach(value=>values.push(value));export{values};';
  assert.deepEqual(declarationLayouts(source), [source]);
});

test('ASI boundaries that need a separator keep the valid original', () => {
  const source = 'const value=1\nfunction first(){return value}\nfunction second(){return first()}\nexport{second}';
  assert.deepEqual(declarationLayouts(source), [source]);
});

test('an ordinary string cannot become a directive through declaration movement', () => {
  const source = 'function first(){}"custom";function second(){}export{first,second};';
  const layouts = declarationLayouts(source);
  assert.equal(layouts.length, 2);
  assert.equal(layouts[0], source);
  assert.ok(layouts[1].startsWith('function first(){}function second(){}"custom";'));
  assert.ok(layouts.every(text => !text.startsWith('"custom"')));
});

test('async and generator declarations keep safe tokens, prefix and suffix', () => {
  const source = '/*! keep */\nconst answer=1;async function first(){return answer}const other=2;function* second(){yield other}export{first,second};\n//# sourceURL=unchanged.mjs';
  const layouts = declarationLayouts(source);
  assert.equal(layouts.length, 3);
  for (const text of layouts) {
    assert.ok(text.startsWith('/*! keep */\n'));
    assert.ok(text.endsWith('\n//# sourceURL=unchanged.mjs'));
    assert.ok(Buffer.byteLength(text) <= Buffer.byteLength(source));
  }
  assert.ok(layouts.slice(1).some(text => text.includes('}function* second')));
});

test('interstitial comments retain their original attachment', () => {
  const source = 'const value=1;/*! keep with declaration */function first(){return value}function second(){return first()}export{second};';
  assert.deepEqual(declarationLayouts(source), [source]);
});

test('an import() in a worker or helper file is found; a string that spells one is not', () => {
  assert.deepEqual(importCalls(`const q = 'addEventListener("message",k);import(' + JSON.stringify(u) + ')';\nexport const a = () => import('./jpeg.mjs');`).map(f => f.source), ["'./jpeg.mjs'"]);
  assert.deepEqual(importCalls(`export const a = () => Promise.resolve(1);`), []);
});

let reviewedKeys;
const deadRefusalOwners = () => reviewedKeys ??= (async () => {
  const text = await readFile(new URL('./jxl-bundle-checks.mjs', import.meta.url), 'utf8');
  const ast = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'});
  const table = ast.body.filter(node => node.type === 'VariableDeclaration').flatMap(node => node.declarations)
    .find(node => node.id.name === 'PROVEN_DEAD');
  assert.equal(table?.init.type, 'ArrayExpression');
  const rows = table.init.elements.map(row => {
    assert.equal(row.type, 'ArrayExpression');
    assert.ok(row.elements.every(part => part.type === 'Literal' && typeof part.value === 'string'));
    return row.elements.map(part => part.value);
  });
  const pngChunks = '../images/jxl/png-chunks.mjs';
  const owners = {
    'cli.mjs': ['../images/jxl/icc-profile.mjs', pngChunks],
    'codec.mjs': ['../images/jxl/v7/preparation-jpeg.mjs'],
    'resumable.mjs': ['../images/jxl/v7/verify-steps.mjs'],
    'animation.mjs': [pngChunks], 'format.mjs': [pngChunks], 'rapier.mjs': [pngChunks], 'max.mjs': [pngChunks],
    'upload.mjs': [pngChunks], 'verify.mjs': [pngChunks], 'verify.node.mjs': [pngChunks],
    'jpeg.mjs': ['../images/jxl/vardct.mjs'], 'jpeg.node.mjs': ['../images/jxl/vardct.mjs'],
  };
  const messages = new Map(await Promise.all(Object.entries(owners).map(async ([file, sources]) => [file,
    (await Promise.all(sources.map(async source => [...codedMessages(await readFile(new URL(source, import.meta.url), 'utf8')).keys()]))).flat()])));
  return {rows, owners, messages};
})();

test('reviewed dead-refusal keys still name a coded refusal in their own source', async () => {
  const {rows, owners, messages} = await deadRefusalOwners();
  const stale = rows.filter(([file, prefix]) => !messages.get(file)?.some(message => message.startsWith(prefix)))
    .map(([file, prefix]) => ({file, prefix, source: owners[file] ?? 'missing reviewed owner'}));
  assert.deepEqual(stale, [], 'update a renamed message key with its existing source proof');
});

test('renamed dead refusals retain only their reviewed bundle exemptions', async () => {
  const {messages} = await deadRefusalOwners();
  const message = 'JPEG deferred height: use host pixels';
  assert.ok(messages.get('codec.mjs').includes(message));
  assert.equal(provenDead('codec.mjs', message), true);
  for (const other of ['resumable.mjs', 'resumable.node.mjs', 'rapier.mjs', 'jpeg.mjs', 'cli.mjs'])
    assert.equal(provenDead(other, message), false, other);
  assert.equal(provenDead('codec.mjs', 'JPEG: a height left to a DNL marker'), false, 'the stale key is not an alias');
  assert.equal(provenDead('resumable.mjs', 'Bounded JPEG references'), false, 'the stale exemption is removed');
});

test('shared live restoration and unrelated refusals remain build failures', async () => {
  const {rows, messages} = await deadRefusalOwners();
  const restoration = 'restore: configureDecoder(decode, restore) from jpegxl/jpeg';
  assert.ok(messages.get('resumable.mjs').includes(restoration));
  for (const message of [restoration, 'AS95 unreviewed refusal.']) {
    const removed = lostThrows(`export function input() { throw fail('JXL_INPUT', ${JSON.stringify(message)}); }`, '');
    assert.deepEqual(removed.map(row => row.message), [message]);
    for (const file of new Set([...rows.map(([file]) => file), 'resumable.mjs', 'resumable.node.mjs']))
      assert.equal(provenDead(file, message), false, file);
  }
});
