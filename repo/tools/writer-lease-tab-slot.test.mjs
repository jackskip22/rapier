// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const start = engine.indexOf('async function _rapierAcquireWriterLease(take) {');
const source = engine.slice(start, engine.indexOf('\n}\n', start) + 3);

test('the editor takes the writer lease this tab already reserved', async () => {
	const requests = [];
	const context = vm.createContext({
		window: {RapierPlatform: {recovery: {ownsWriterBoundary: false}}}, setTimeout, clearTimeout, Promise,
		navigator: {locks: {request: (...args) => { requests.push(args[0]); return new Promise(() => {}); }}},
		RapierStorage: {writerLease: 'rapier:recovery:writer:v1'}, _rapierBootstrapRuntime: {failed: false}, _rapierEmbed: {active: false, refused: false},
		_rapierFrameAuthoritySideEffectsAllowed: () => true, _rapierWriterRuntime: {release: null, attempt: null}, _rapierWriterLeaseLost: () => {}});
	vm.runInContext('const RapierTabSlot = {claim: {name: "rapier:recovery:writer:v1", release() {}}};', context);
	vm.runInContext(source, context);
	assert.equal(await vm.runInContext('_rapierAcquireWriterLease(false)', context), true);
	assert.deepEqual(requests, [], 'no second request for a lease this tab holds');
	assert.equal(typeof vm.runInContext('_rapierWriterRuntime.release', context), 'function');
});
