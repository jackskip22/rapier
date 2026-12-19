import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../shell/bundle-io.js', import.meta.url), 'utf8');
const hung = {open: () => ({}), databases: () => new Promise(() => {})};
const quick = (fn, ms) => setTimeout(fn, Math.min(ms, 20));
const sandbox = {indexedDB: hung, setTimeout: quick, clearTimeout, console, URL, URLSearchParams, Blob, Uint8Array, ArrayBuffer, Promise, Error, Object, Array, String, Number, Math, JSON, location: {search: '', href: 'https://example.test/'}};
vm.createContext(sandbox);
vm.runInContext(source + '\nglobalThis.RapierBundleIO = RapierBundleIO;', sandbox);
const store = sandbox.RapierBundleIO.store('parts');

const outcome = (promise) => Promise.race([
  promise.then(() => 'answered', () => 'refused'),
  new Promise(resolve => setTimeout(() => resolve('hung'), 500)),
]);

assert.notEqual(await outcome(store.get('a')), 'hung', 'get waits forever on a database that never answers');
assert.notEqual(await outcome(store.has('a')), 'hung', 'has waits forever');
assert.notEqual(await outcome(store.keys()), 'hung', 'keys waits forever');

const openHung = {open: () => ({}), databases: () => Promise.resolve([{name: 'rapier:cache'}])};
sandbox.indexedDB = openHung;
const second = vm.runInContext(source + '\nRapierBundleIO', vm.createContext({...sandbox, indexedDB: openHung}));
const stuck = second.store('parts');
assert.notEqual(await outcome(stuck.get('a')), 'hung', 'get waits forever on an open that never completes');
assert.notEqual(await outcome(stuck.put('a', new Uint8Array(1))), 'hung', 'put waits forever');
assert.notEqual(await outcome(stuck.remove('a')), 'hung', 'remove waits forever');
console.log('ok');
