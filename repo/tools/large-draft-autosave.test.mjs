import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {declarations} from './check-satellite-support.mjs';

const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const source = declarations(engine, ['_rapierArmAutosave']);

function armed({length, embed = false, linux = false}) {
	const delays = [];
	const context = {
		globalThis: {}, window: {RapierPlatform: linux ? {environment: {id: 'linux'}} : null},
		_rapierEmbed: {active: embed}, rapierFlushDirty() {}, _rapierPersistenceCaptureBlocked: () => false,
		_rapierReleaseDeferredAutosave() {}, _rapierNotesOwnTheDocument: () => false,
		RAPIER_MAX_WAIT_MS: 10000, RAPIER_CHECKPOINT_WAIT_MS: 60000,
		rapier: {autosave: {deferred: false, debounceTimer: 0, maxWaitTimer: 1, checkpointTimer: 1}, document: {source: {length}}},
		setTimeout: (fn, ms) => { delays.push(ms); return delays.length; }, clearTimeout() {},
	};
	vm.runInNewContext(source + '\n_rapierArmAutosave();', context);
	return delays[0];
}

test('large drafts are kept 1.2 s after typing stops', () => {
	assert.equal(armed({length: 262145}), 1200);
	assert.equal(armed({length: 8 * 1024 * 1024}), 1200);
});

test('other drafts keep their wait', () => {
	assert.equal(armed({length: 262144}), 2000);
	assert.equal(armed({length: 10}), 2000);
	assert.equal(armed({length: 1e6, embed: true}), 250);
	assert.equal(armed({length: 10, linux: true}), 250);
});
