// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function makePartsRuntime({sealedCsp = false, rttMs = 15} = {}) {
	const raw = readFileSync(resolve(repoRoot, 'shell/parts.js'), 'utf8');
	const pins = [
		{id: 'partshared', label: 'Shared', file: 'rapier-partshared.txt', bytes: 16, sri: 'sha384-a', release: '1.0.0'},
		{id: 'sheets', label: 'Sheets', file: 'rapier-sheets.txt', bytes: 16, sri: 'sha384-b', release: '1.0.0'},
		{id: 'drawing', label: 'Drawing', needs: ['partshared', 'sheets'], file: 'rapier-drawing.txt', bytes: 16, sri: 'sha384-c', release: '1.0.0'},
	];
	const code = raw.replace('/* RAPIER_PARTS */ null', JSON.stringify(pins));
	let active = 0, peakConcurrency = 0;
	const execOrder = [], mem = new Map();
	const wait = () => new Promise(r => {
		active++;
		if (active > peakConcurrency) peakConcurrency = active;
		setTimeout(() => { active--; r(new Uint8Array(16)); }, rttMs);
	});
	const ctx = vm.createContext({
		window: null,
		document: {
			readyState: 'complete',
			getElementById: () => null,
			querySelector: sel => sealedCsp && sel.includes('Content-Security-Policy') ? {content: "default-src 'none'; connect-src 'none'"} : null,
			querySelectorAll: () => [],
		},
		CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
		dispatchEvent() {}, TextDecoder, URL, Promise, Map, Set, Array, Object, String, Number, Error, RegExp, Math, Date, console,
		RapierBundledPlugins: {need: async id => { await wait(); execOrder.push('plugin:' + id); }},
		RapierBundleIO: {
			store: () => ({get: async k => mem.get(k) || null, put: async (k, v) => { mem.set(k, v); return true; }, remove: async k => mem.delete(k), keys: async () => [...mem.keys()]}),
			verifySha384: async bytes => bytes, hostedUrl: () => '', pluginUrl: () => '', sameOriginUrl: p => 'https://rapier.website/' + p, shortUrl: u => u,
			fetchBytes: () => wait(),
		},
		_rapierInflateVendor: async p => [{name: p + '-shared.js', source: p + ':shared'}, {name: p + '-styles.json', source: '[]'}, {name: p + '.js', source: p + ':main'}],
		_rapierExecuteBootSource: async span => { execOrder.push(span.name); },
		_rapierStyleElements: () => [],
	});
	ctx.window = ctx;
	const parts = vm.runInContext(code + '\nRapierParts;', ctx);
	return {parts, getPeakConcurrency: () => peakConcurrency, execOrder};
}

test('RapierParts.need("drawing") acquires drawing, letters, partshared, and sheets in parallel with unchanged execution order', async () => {
	const {parts, getPeakConcurrency, execOrder} = makePartsRuntime({rttMs: 15});
	await parts.need('drawing');
	assert.equal(getPeakConcurrency(), 4);
	assert.deepEqual(execOrder, [
		'plugin:letters',
		'rapier-part-partshared-shared.js',
		'rapier-part-partshared.js',
		'rapier-part-sheets-shared.js',
		'rapier-part-sheets.js',
		'rapier-part-drawing-shared.js',
		'rapier-part-drawing.js',
	]);
});

test('sealed offline document without carried drawing fails cleanly with zero fetches', async () => {
	const {parts, getPeakConcurrency} = makePartsRuntime({sealedCsp: true, rttMs: 10});
	await assert.rejects(() => parts.need('drawing'), /saved without Draw/);
	assert.equal(getPeakConcurrency(), 0);
});

test('paint door, pointerdown head-start, and Notes new drawing warm Draw dependencies early', () => {
	const doorSrc = readFileSync(resolve(repoRoot, 'draw/door.js'), 'utf8');
	const editorPartsSrc = readFileSync(resolve(repoRoot, 'editor/parts.js'), 'utf8');
	const notesSrc = readFileSync(resolve(repoRoot, 'notes/notes.js'), 'utf8');
	assert.match(doorSrc, /RAPIER_DRAW_DOOR_AT_BIRTH\s*===\s*'paint'[\s\S]*RapierParts\.need\('notes'\)/);
	assert.match(editorPartsSrc, /data-notes-add="drawing"/);
	const fnIdx = notesSrc.indexOf('_rapierNotesNewDrawing');
	const liftIdx = notesSrc.indexOf('lift.grown', fnIdx);
	const warmIdx = notesSrc.indexOf("RapierParts.need('drawing')", fnIdx);
	assert.ok(fnIdx >= 0 && warmIdx > fnIdx && (liftIdx < 0 || warmIdx < liftIdx));
});
