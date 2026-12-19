// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';

const engine = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../editor/engine.js'), 'utf8');

async function save({bound = false, quiet = false} = {}) {
	const seen = {toasts: [], performed: []};
	const ctx = vm.createContext({
		Promise, Object, Number, String, Math, setTimeout, clearTimeout,
		rapier: {identity: {authority: 'doc-a', epoch: 1, loadToken: 1, saveAsRequired: false}, document: {filename: 'untitled.md'},
			revision: {generation: 1, settled: 1}, composition: {block: false, source: false}},
		_rapierSaveRuntime: {inFlight: null, activeRequests: 0, queue: Promise.resolve(true), admissionTimeoutMs: 30000},
		_rapierSettleInput() {}, _rapierCloseTypingStep() {}, showToast: msg => seen.toasts.push(msg),
		_rapierIsBuiltInWelcomeDocument: () => false, _rapierMutationBarrierActive: () => false, _rapierIsDirty: () => false,
		_rapierDocumentFonts: {isPrepared: () => true}, _rapierSourceText: () => '',
		_rapierGetDocumentMetadata: () => ({saveName: 'untitled.md'}), _rapierBoundSaveDocument: () => bound ? {filename: 'a.md'} : null,
		_rapierDirtyMarkOwner: {}, RapierPlatform: {files: {hasWritable: () => bound, hasOriginal: () => false}},
		_rapierPerformSave: async options => { seen.performed.push(options); return {status: 'confirmed', saved: true}; },
	});
	ctx.globalThis = ctx;
	vm.runInContext(declarations(engine, ['rapierSave']), ctx);
	await ctx.rapierSave({returnReceipt: true, ...(quiet ? {quiet: true} : {})});
	return seen;
}

test('a never-saved clean document asks where', async () => {
	const seen = await save();
	assert.deepEqual(seen.toasts, []);
	assert.equal(seen.performed.length, 1);
});

test('a document with a file and nothing new is already saved', async () => {
	const seen = await save({bound: true});
	assert.deepEqual(seen.toasts, ['Already saved.']);
	assert.equal(seen.performed.length, 0);
});

test('autosave never asks where for a file-less document', async () => {
	const seen = await save({quiet: true});
	assert.equal(seen.performed.length, 0);
});
