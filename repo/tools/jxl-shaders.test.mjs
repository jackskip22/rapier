import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';
import {SHADER, shrinkShaders} from './jxl-shaders.mjs';

const codec = new URL('../images/jxl/', import.meta.url);
const files = readdirSync(codec).filter(name => /^(gpu-[\w-]+|int-ops)\.mjs$/.test(name));
const literals = source => { const found = []; const visit = node => {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'TemplateLiteral' && node.quasis.some(quasi => SHADER.test(quasi.value.raw))) found.push({raws: node.quasis.map(q => q.value.raw), expressions: node.expressions.map(e => source.slice(e.start, e.end))});
  for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child.type === 'string') visit(child);
}; visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'})); return found; };
const TOKEN = /\s+|\/\/[^\n\0]*|\/\*[^\0]*?\*\/|\0|[A-Za-z_]\w*|0[xX][\da-fA-F]+[iu]?|(?:\d+\.\d*|\.\d+)(?:[eE][+-]?\d+)?[fh]?|\d+[eE][+-]?\d+[fh]?|\d+[iufh]?|->|<<=|>>=|&&|\|\||<<|>>|<=|>=|==|!=|\+\+|--|[-+*\/%&|^]=|[^\s]/g;
const tokens = raws => (raws.join('\0').match(TOKEN) ?? []).filter(token => !/^(\s|\/\/|\/\*)/.test(token));

test('shader body fragments lose indentation without a declaration header', () => {
  const source = 'const part = `\n  let base: u32 = ${offset}; // one invocation\n  var value = pixels[base];\n  value = value + 1.0;\n`;';
  const shrunk = shrinkShaders(source);
  assert.ok(shrunk.length < source.length - 20, 'the body fragment is shrunk');
  assert.deepEqual(tokens([shrunk.slice(shrunk.indexOf('`') + 1, shrunk.lastIndexOf('`'))]),
    tokens([source.slice(source.indexOf('`') + 1, source.lastIndexOf('`'))]));
  assert.ok(shrunk.includes('${offset}'), 'the JavaScript expression stays intact');
});

test('every shrunk shader keeps its tokens and expressions', () => {
  let shaders = 0, saved = 0;
  for (const name of files) {
    const source = readFileSync(new URL(name, codec), 'utf8'), shrunk = shrinkShaders(source), before = literals(source), after = literals(shrunk);
    assert.equal(after.length, before.length, name);
    before.forEach((literal, at) => {
      assert.deepEqual(after[at].expressions, literal.expressions.map(e => shrinkShaders(`(${e})`).slice(1, -1)), `${name} literal ${at}`);
      assert.deepEqual(tokens(after[at].raws), tokens(literal.raws), `${name} literal ${at}`);
      saved += literal.raws.join('').length - after[at].raws.join('').length; shaders++;
    });
  }
  assert.ok(shaders > 20 && saved > 9000, `${shaders} shaders, ${saved} characters saved`);
});

test('the tokenizer tells apart blanks that separate tokens', () => {
  for (const [spaced, joined] of [['a - -b', 'a--b'], ['x > >y', 'x>>y'], ['1 .5', '1.5'], ['let a', 'leta'], ['< =', '<='], ['/ /x', '//x']])
    assert.notDeepEqual(tokens([spaced]), tokens([joined]), spaced);
  assert.deepEqual(tokens(['fn f ( a : i32 ) -> i32 { return a ; }']), tokens(['fn f(a:i32)->i32{return a;}']));
});

test('shader names shorten as one map: tokens rename one to one, entry points, bindings and builtins stay', async () => {
  const {shaderNames} = await import('./jxl-shaders.mjs');
  const sources = files.map(name => readFileSync(new URL(name, codec), 'utf8')), names = shaderNames(sources), back = new Map();
  assert.ok(Object.keys(names).length > 100, 'names to shorten');
  for (const [name, short] of Object.entries(names)) { assert.ok(short.length < name.length && /^[A-Z]+$/.test(short), name); assert.ok(!back.has(short), short); back.set(short, name); }
  sources.forEach((source, f) => {
    const plain = literals(shrinkShaders(source)), short = literals(shrinkShaders(source, names));
    assert.equal(short.length, plain.length, files[f]);
    plain.forEach((literal, at) => {
      const a = tokens(literal.raws), b = tokens(short[at].raws);
      assert.equal(b.length, a.length, `${files[f]} literal ${at}`);
      a.forEach((token, i) => assert.equal(b[i], Object.hasOwn(names, token) ? names[token] : token, `${files[f]} literal ${at} token ${i}`));
      const text = literal.raws.join('\0');
      for (const [, entry] of text.matchAll(/@compute[^\0]*?@workgroup_size\([^)]*\)\s*fn\s+(\w+)/g)) assert.ok(!Object.hasOwn(names, entry), entry);
      for (const [, binding] of text.matchAll(/@binding\([^)]*\)\s*var(?:<[^>]*>)?\s+(\w+)/g)) assert.ok(!Object.hasOwn(names, binding), binding);
    });
  });
  for (const builtin of ['dot', 'sign', 'step', 'select', 'abs', 'vec2f', 'f32']) assert.ok(!Object.hasOwn(names, builtin), builtin);
});

for (const local of ['A', 'AA']) test(`shader function shortening cannot shadow an unchanged ${local} local`, async () => {
  const {shaderNames} = await import('./jxl-shaders.mjs');
  const kept = local.length === 2 ? `const kept = "${[...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].join(' ')}";\n` : '';
  const source = kept + 'const code = `fn accumulate(value: f32) -> f32 { return value; } ' +
    '@compute @workgroup_size(1) fn main() { let ' + local + ' = 1.0; ' +
    'let result = accumulate(accumulate(accumulate(' + local + '))); }`;';
  const names = shaderNames([source]), shrunk = literals(shrinkShaders(source, names))[0].raws.join('');
  const functionName = /\bfn\s+(\w+)\(/.exec(shrunk)[1];
  assert.equal(names[local], undefined, 'the local keeps its original name');
  assert.ok(functionName.length < 'accumulate'.length, 'the function still shortens');
  assert.notEqual(functionName, local, 'the call must name the function, not the local f32');
  assert.ok(shrunk.includes(`let ${local}=1.0;`), 'the local declaration is present');
  assert.ok(shrunk.includes(`${functionName}(${functionName}(${functionName}(${local})))`), 'nested calls retain the function');
});
