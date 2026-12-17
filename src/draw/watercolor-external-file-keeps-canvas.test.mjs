// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const doorSrc = readFileSync(new URL('./door.js', import.meta.url), 'utf8');
const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const sliceFn = (src, name) => {
	const at = src.indexOf('function ' + name + '(');
	assert.ok(at >= 0, name + ' exists');
	return src.slice(at, src.indexOf('\n}\n', at) + 3);
};

test('Watercolor never yields its startup canvas door when the host has a pending boot file', () => {
	const fnSrc = [
		sliceFn(doorSrc, '_rapierExternalFileRoute'),
		sliceFn(doorSrc, '_rapierHostFilePending'),
		sliceFn(doorSrc, '_rapierYieldStartToExternalFile'),
	].join('\n');
	const makeCtx = app => {
		const classes = new Set(['rapier-draw-start']);
		const ctx = vm.createContext({
			window: {RapierPlatform: {environment: {app}, files: {hasPendingBoot: () => true}}},
			RapierPreferences: {read: () => 'edit'},
			_rapierDrawStartClass: on => { if (on) classes.add('rapier-draw-start'); else classes.delete('rapier-draw-start'); },
			document: {documentElement: {classList: {remove: (...items) => items.forEach(i => classes.delete(i))}}},
		});
		ctx.globalThis = ctx;
		vm.runInContext(fnSrc + '\n_rapierYieldStartToExternalFile();', ctx);
		return {yielded: ctx._rapierDrawDoorYielded === true, toEditor: ctx._rapierExternalFileToEditor === true, hasDrawStart: classes.has('rapier-draw-start')};
	};
	assert.deepEqual(makeCtx('watercolor'), {yielded: false, toEditor: false, hasDrawStart: true});
	assert.deepEqual(makeCtx('rapier'), {yielded: true, toEditor: true, hasDrawStart: false});
});

test('external platform-open and share-inbox checks do not yield Watercolor to the editor', () => {
	assert.match(sliceFn(engineSrc, '_rapierYieldPaintIfExternalShare'), /environment\?\.app === 'watercolor'/);
	const hostOpen = engineSrc.slice(engineSrc.indexOf("window.addEventListener('rapier:platform-open'"), engineSrc.indexOf('async function _rapierHostNewDocument'));
	assert.match(hostOpen, /payload\.purpose === 'external' && window\.RapierPlatform\?\.environment\?\.app !== 'watercolor'/);
});
