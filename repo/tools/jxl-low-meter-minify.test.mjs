// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import acorn from '../agent/vendor/acorn.mjs';
import {fault} from '../images/jxl/fault.mjs';
import {lostThrows} from './jxl-bundle-checks.mjs';

const repo = resolve(import.meta.dirname, '..'), read = file => readFileSync(resolve(repo, file), 'utf8');
const require = createRequire(import.meta.url), terserRoot = process.env.TERSER || resolve(repo, 'tools/vendor/terser');
const terser = require(terserRoot);
assert.equal(JSON.parse(readFileSync(resolve(terserRoot, 'package.json'), 'utf8')).version, '5.51.2');
const parse = text => acorn.parse(text, {sourceType: 'module', ecmaVersion: 'latest'});
function declarations(text, names) {
  const found = new Map();
  for (const entry of parse(text).body) {
    const node = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry;
    if (node?.type === 'FunctionDeclaration') found.set(node.id.name, text.slice(node.start, node.end));
    if (node?.type === 'VariableDeclaration') for (const value of node.declarations)
      if (value.id.type === 'Identifier') found.set(value.id.name, node.kind + ' ' + text.slice(value.start, value.end) + ';');
  }
  return names.map(name => { assert.ok(found.has(name), 'production declaration ' + name); return found.get(name); }).join('\n');
}
const adapter = declarations(read('images/jxl/photo-look-bespoke.mjs'), ['GUARD', 'bespokeLookMeasure']);
const policy = read('images/jxl/v7/still-whole-low.mjs');
const low = declarations(policy, ['runLowMeasuredSteps']), calls = [];
(function walk(node) {
  if (node.type === 'ConditionalExpression' && low.slice(node.start, node.end).includes('bespokeLookMeasure(')) calls.push(low.slice(node.start, node.end));
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) { if (child?.type) walk(child); }
    else if (value?.type) walk(value);
  }
})(parse(low));
assert.equal(calls.length, 1, 'one actual low-plan reader selection');
const fixture = s2 => `const __RAPIER_JXL_S2_LOOK__=${s2};\n${adapter}\nexport function run(data,width,height,signal){return ${calls[0]};}`;
const build = read('tools/jxl7-build.mjs');
const sets = new Function(build.slice(build.indexOf('const SAFE_COMPRESS ='), build.indexOf('for (const [name, set]')) + '\nreturn {SAFE_COMPRESS, PACKED_COMPRESS};')();
const compiled = new Map();
for (const s2 of [false, true]) {
  const source = fixture(s2), row = {source};
  for (const [name, compress] of Object.entries(sets)) row[name] = (await terser.minify(source, {module: true, ecma: 2020, compress, mangle: false})).code;
  compiled.set(s2, row);
}
function load(text, bindings, name = 'run') {
  const body = parse(text).body.map(node => text.slice(node.type === 'ExportNamedDeclaration' ? node.declaration.start : node.start, node.end)).join('\n');
  return new Function(...Object.keys(bindings), '"use strict";\n' + body + '\nreturn ' + name + ';')(...Object.values(bindings));
}

test('the actual sRGB low-plan call loses no additional refusal under packed compression', () => {
  const {source, SAFE_COMPRESS, PACKED_COMPRESS} = compiled.get(false);
  const baselineLost = new Set(lostThrows(source, SAFE_COMPRESS).map(row => row.message));
  assert.deepEqual(lostThrows(source, PACKED_COMPRESS).filter(row => !baselineLost.has(row.message)), []);
  assert.ok(lostThrows(source, '').some(row => row.message === 'photo-look:want'));
  assert.deepEqual(lostThrows(source, SAFE_COMPRESS), []);
  assert.deepEqual(lostThrows(source, PACKED_COMPRESS), []);
});

test('source and both compression sets keep the low reader scores, cancellation, refusals and release', () => {
  for (const text of Object.values(compiled.get(false))) {
    const data = new Uint8Array(4), image = {}, shown = {}, native = {}, seen = [];
    let released = 0, aborted = false;
    const reason = new Error('fixture cancellation'), signal = {throwIfAborted() { if (aborted) throw reason; }};
    const run = load(text, {fault,
      meterTiles: () => [{x0: 0, y0: 0, tw: 1, th: 1}],
      lowShownMeasure() { assert.fail('the bespoke arm must not create an S2 reader'); },
      selectedYCbCrRGBA() { assert.fail('opaque sRGB fixture stays XYB'); },
      meterScorer(...args) { assert.deepEqual(args, [data, 1, 1]); return {
        score(value) { assert.equal(value, shown); return 8; },
        scoreBounded(value, bound) { assert.equal(value, shown); seen.push(bound); return {jod: 7}; },
        release() { released++; },
      }; },
      nativeBandOf(width) { assert.equal(width, 1); return native; },
      bandedRGBA(...args) { assert.deepEqual(args, [image, 512, native]); return shown; },
      lookOf: value => value * 10, jodAt: value => value / 10,
    });
    const reader = run(data, 1, 1, signal);
    assert.deepEqual(reader.measure(image), {ssimulacra2: 80});
    assert.deepEqual(reader.measure(image, {minScore: 75}), {ssimulacra2: 70});
    assert.deepEqual(seen, [7.5 - 1e-9]);
    for (const want of [{arithmetic: true}, {butteraugli: true}])
      assert.throws(() => reader.measure(image, want), {code: 'JXL_INTERNAL', message: 'photo-look:want'});
    aborted = true;
    assert.throws(() => reader.measure(image), error => error === reason);
    reader.destroy(); assert.equal(released, 1);
  }
});

test('the source and minified legacy arm delegate the same dimensions to lowShownMeasure', () => {
  for (const text of Object.values(compiled.get(true))) {
    const data = new Uint8Array(4), signal = {}, answer = {}, calls = [];
    const run = load(text, {lowShownMeasure(...args) { calls.push(args); return answer; }});
    assert.equal(run(data, 3, 4, signal), answer);
    assert.deepEqual(calls, [[data, 3, 4]]);
  }
});

test('the production low-plan gate passes sRGB and leaves other colour spaces to their own route', () => {
  let entered = 0;
  const run = load(declarations(policy, ['LOW_MEASURED_PIXELS', 'stillWholeLowTargetSteps']), {
    TILE_SIDE: 1024, settledFacts: new Map(), smallLanding: () => false, smoothPhoto: () => false,
    subSixScale: () => false, usesCoeffLookLanding: () => false, settlesOnCoefficients: () => false,
    smallPicture: () => false, opaque: () => true, inspectPixels: () => ({palette: false}),
    textFloorEligible: () => false, lowPhotoRoute: () => ({}), planGate: () => ({plan: {}}),
    timedSteps: (_name, steps) => steps, lowLexer: () => true,
    lowMeasuredSteps() { entered++; return 'low-plan'; },
  }, 'stillWholeLowTargetSteps');
  for (const colorSpace of ['display-p3', 'linear-srgb', 'rec2020'])
    assert.equal(run(new Uint8Array(4), 64, 64, {effort: 3, lowIntent: .8, quality: 80, colorSpace}, {intent: .8, lexer: {}}), null);
  assert.equal(entered, 0);
  for (const colorSpace of [undefined, 'srgb'])
    assert.equal(run(new Uint8Array(4), 64, 64, {effort: 3, lowIntent: .8, quality: 80, colorSpace}, {intent: .8, lexer: {}}), 'low-plan');
  assert.equal(entered, 2);
});
