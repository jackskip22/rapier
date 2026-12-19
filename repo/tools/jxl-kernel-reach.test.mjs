// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bundleKernelNeeds as scan} from './jxl-kernel-reach.mjs';
const declaration = (family, name='exports') => `const {exports: ${name}} = new WebAssembly.Instance(wasmModule('${family}', () => bytes));`;
const has = (source, family='kernels') => scan(source,['fill'],family).needs.has('fill');
test('two modules can share an export name without keeping each other’s function',()=>{
 assert.equal(has(declaration('jpeg')+' exports.fill();'),false);
 assert.equal(has(declaration('jpeg')+' exports.fill();','jpeg'),true);
 assert.equal(has(declaration('kernels')+' exports.fill();'),true);
 assert.equal(has(declaration('kernels')+' exports.fill();','jpeg'),false);
});
test('explicit instance and export aliases retain their module',()=>{
 const source=`const module = wasmModule('jpeg', () => bytes); const instance = new WebAssembly.Instance(module); const held = instance.exports; const alias = held; alias.fill();`;
 assert.equal(has(source),false); assert.equal(has(source,'jpeg'),true);
 assert.equal(has(`new WebAssembly.Instance(wasmModule('jpeg', () => bytes)).exports.fill();`),false);
 assert.equal(has(declaration('jpeg')+' const {fill} = exports; fill();'),false);
});
test('block scopes do not share their exports binding',()=>{
 const source=declaration('kernels')+` { ${declaration('jpeg')} exports.fill(); }`;
 assert.equal(has(source),false);
 assert.equal(has(source+' exports.fill();'),true);
 assert.equal(has(source+' exports.fill();','jpeg'),true);
});
test('switch discriminants use the outer binding and cases share a new scope',()=>{
 assert.equal(has(declaration('kernels')+` switch (exports.fill()) { case 1: ${declaration('jpeg')} break; }`),true);
 assert.equal(has(declaration('kernels')+` switch (tag) { case 1: ${declaration('jpeg')} exports.fill(); break; }`),false);
});
test('a nested parameter or catch binding with the same name remains unknown',()=>{
 assert.equal(has(declaration('jpeg')+` function read(exports) { exports.fill(); }`),true);
 assert.equal(has(declaration('jpeg')+` try { work(); } catch (exports) { exports.fill(); }`),true);
 assert.equal(has(declaration('jpeg')+` function read() { let exports = unknown; exports.fill(); }`),true);
});
test('var declarations are hoisted within their function, not into the outer function',()=>{
 assert.equal(has(declaration('jpeg')+` function read() { { var exports = unknown; } exports.fill(); }`),true);
 assert.equal(has(`function read() { { var exports = new WebAssembly.Instance(wasmModule('jpeg', () => bytes)).exports; } exports.fill(); }`),false);
 assert.equal(has(`function read(exports) { exports.fill(); var exports = new WebAssembly.Instance(wasmModule('jpeg', () => bytes)).exports; }`),true);
});
test('parameter defaults cannot see body var bindings',()=>{
 const source=declaration('kernels')+` function read(value = exports.fill()) { var exports = new WebAssembly.Instance(wasmModule('jpeg', () => bytes)).exports; }`;
 assert.equal(has(source),true);
});
test('a write or unknown source cannot prove a module exclusion',()=>{
 assert.equal(has(declaration('jpeg').replace('const ','let ')+' exports = unknown; exports.fill();'),true);
 assert.equal(has(declaration('jpeg').replace('const ','let ')+' function replace() { exports = unknown; } exports.fill();'),true);
 assert.equal(has(declaration('jpeg','held').replace('const ','let ')+' held = unknown; held.fill();'),true);
 assert.equal(has(`const exports = makeKernels(); exports.fill();`),true);
 assert.equal(has(`const held = new WebAssembly.Instance(unknown).exports; held.fill();`),true);
 assert.equal(has(`const held = new WebAssembly.Instance(wasmModule(dynamic, () => bytes)).exports; held.fill();`),true);
});
test('loop assignments invalidate an earlier explicit var origin',()=>{
 const start=declaration('jpeg').replace('const ','var ');
 assert.equal(has(start+` for (var exports of values) {} exports.fill();`),true);
 assert.equal(has(start+` for (exports of values) {} exports.fill();`),true);
 assert.equal(has(start+` for (var exports in values) {} exports.fill();`),true);
});
test('shadowed constructors and module loaders are not classified as explicit instances',()=>{
 assert.equal(has(`function read(wasmModule) { ${declaration('jpeg')} exports.fill(); }`),true);
 assert.equal(has(`function read(WebAssembly) { ${declaration('jpeg')} exports.fill(); }`),true);
 assert.equal(has(`function wasmModule(name) { return compile(name); } ${declaration('jpeg')} exports.fill();`),false);
 assert.equal(has(`function wasmModule(name) { return compile(name); } wasmModule = unknown; ${declaration('jpeg')} exports.fill();`),true);
});
test('no family keeps the existing conservative union',()=>{
 assert.equal(has(declaration('jpeg')+' exports.fill();',null),true);
});

const fixture = (use, binding='publicName') => `const kernelHooks = {}; const {kept: ${binding}} = (() => {
  const kept = () => engine.real();
  ${Array.from({length:10},(_,i)=>`kernelHooks.h${i} = kept;`).join('\n')}
  return {kept};
})(); ${use}`;
function bridgeHas(use, binding='publicName') { return scan(fixture(use,binding),['real']).needs.has('real'); }
test('renamed destructuring calls keep their kernel bridge',()=>{
 assert.equal(bridgeHas('export const run = () => publicName();'),true);
 assert.equal(bridgeHas('export {publicName as run};'),true);
 assert.equal(bridgeHas('export const run = () => kept();','kept'),true);
});
test('unrelated names do not keep a kernel bridge',()=>{
 assert.equal(bridgeHas('export const run = record => record.kept;'),false);
 assert.equal(bridgeHas('export const run = record => record.publicName;'),false);
 assert.equal(bridgeHas('export const run = () => ({kept: 1, publicName: 2});'),false);
 assert.equal(bridgeHas('export class Example { publicName() {} }'),false);
});
test('value references through shorthand and computed keys keep their bridge',()=>{
 assert.equal(bridgeHas('export const run = () => ({publicName});'),true);
 assert.equal(bridgeHas('export const run = record => record[publicName];'),true);
 assert.equal(bridgeHas('export const run = () => ({[publicName]: 1});'),true);
 assert.equal(bridgeHas('export const run = (value=publicName) => value();'),true);
});
test('a bridge reached through a live kernel hook remains',()=>{
 assert.equal(bridgeHas('export const run = () => kernelHooks.h4();'),true);
});

const auxiliaryNames=['memory','run','splineDot','srgb8','values'];
test('auxiliary plural and nested kernel receivers retain actual calls',()=>{
 const source='kernels2.run(); K.kernels.splineDot();';
 for(const family of ['decode','rebuild']) assert.deepEqual([...scan(source,auxiliaryNames,family).needs].sort(),['run','splineDot']);
 for(const family of ['kernels','jpeg']) assert.deepEqual([...scan(source,auxiliaryNames,family).needs],[]);
});
test('dead properties and unrelated values data are not auxiliary reads',()=>{
 const source='const engine = {srgb8:null}; failures.values(); fields.values; Object.values(fields); kernels.run();';
 assert.deepEqual([...scan(source,auxiliaryNames,'decode').needs],['run']);
});
test('auxiliary instance destructuring retains its named exports',()=>{
 const source='const {run: read, splineDot: draw} = K.kernels; read(); draw();';
 assert.deepEqual([...scan(source,auxiliaryNames,'decode').needs].sort(),['run','splineDot']);
});

const returnedFactory=`(()=>{const bridge=()=>engine.real(), spare=()=>engine.other(); ${Array.from({length:10},(_,i)=>`kernelHooks.h${i}=bridge;`).join(' ')} return {bridge,spare};})()`;
test('simple static destructuring still follows only the used returned binding',()=>{
 const out=scan(`const {bridge:call,spare}=${returnedFactory}; call();`,['real','other']);
 assert.deepEqual([...out.needs],['real']); assert.deepEqual(out.unreached,['spare']);
});
test('named, rest, immediate, escaped and default receivers retain returned bindings conservatively',()=>{
 for(const source of [
   `const api=${returnedFactory}; api.bridge();`,
   `const {unused,...api}=${returnedFactory}; api.bridge();`,
   `${returnedFactory}.bridge();`,
   `consume(${returnedFactory});`,
   `const {bridge,unused=bridge()}=${returnedFactory};`
 ]) {
  const out=scan(source,['real','other']);
  assert.deepEqual([...out.needs].sort(),['other','real']);assert.deepEqual(out.unreached,[]);
 }
});
