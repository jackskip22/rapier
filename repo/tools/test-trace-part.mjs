// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';
import {scanSinksAST} from './check-sinks-ast.mjs';
import {inspect} from './size-ledger.mjs';
import * as RapierSvgTrace from '../images/svg-trace.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS registers trace without fetched so Share, wrap.mjs carry(), inlineParts and Android stage and carry it', () => {
	assert.ok(PART_IDS.includes('trace'), 'trace is in PART_IDS');
	const part = PARTS.find(row => row.id === 'trace');
	assert.ok(part);
	assert.equal(part.label, 'SVG trace');
	assert.equal(part.fetched, undefined);
	assert.deepEqual(part.scripts, ['images/svg-trace.js']);
	assert.deepEqual(part.styles, []);
	assert.deepEqual(part.globals, {RapierSvgTrace: 'images/svg-trace.mjs'});

	const scriptsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
	assert.ok(scriptsJson.includes('images/svg-trace.js'), 'editor/scripts.json includes images/svg-trace.js');

	const shareJs = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
	assert.ok(shareJs.includes("'trace'"), 'editor/share.js portable parts loop carries trace');

	const wrapMjs = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
	assert.ok(wrapMjs.includes("'rapier-part-trace'"), 'wrap.mjs carry() carries rapier-part-trace');

	const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
	assert.ok(gradle.includes('"rapier-trace-*.txt"'), 'Android build.gradle.kts stages rapier-trace-*.txt');

	const baseHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
	const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
	const inlined = inlineParts(baseHtml, dummyParts);
	assert.ok(inlined.includes('id="rapier-part-trace"'), 'inlineParts includes rapier-part-trace');
	const cut = carry(inlined, []);
	assert.ok(cut.includes('id="rapier-part-trace"'), 'wrap.mjs carry() retains rapier-part-trace in base portable copies');

	for (const rel of ['images/svg-trace.js', 'images/svg-trace.mjs']) {
		const scan = scanSinksAST(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel.endsWith('.mjs') ? 'module' : 'script');
		assert.deepEqual(scan.sinks, [], `${rel} introduces zero HTML sinks`);
	}
});

test('RapierSvgTracePart runs tracing in a dedicated Web Worker with progress and cancellation', async () => {
	const partScript = fs.readFileSync(path.join(ROOT, 'images/svg-trace.js'), 'utf8');
	const blobs = new Map();
	let blobSeq = 0, workersCreated = 0, workersTerminated = 0;

	class MockWorker {
		constructor(url) {
			workersCreated++;
			const code = blobs.get(url);
			assert.ok(code, 'Worker created from Blob URL');
			this._terminated = false;
			const selfScope = {
				fetch: () => {},
				postMessage: data => {
					if (this._terminated) return;
					queueMicrotask(() => this.onmessage?.({data}));
				},
			};
			selfScope.self = selfScope;
			this._self = selfScope;
			vm.runInNewContext(code, selfScope);
		}
		postMessage(msg) {
			if (this._terminated) return;
			queueMicrotask(() => this._self.onmessage({data: msg}));
		}
		terminate() {
			this._terminated = true;
			workersTerminated++;
		}
	}

	const ctx = vm.createContext({
		RapierSvgTrace,
		Blob: class { constructor(parts) { this.text = parts.join(''); } },
		URL: {
			createObjectURL(blob) { const u = 'blob:trace-' + (++blobSeq); blobs.set(u, blob.text); return u; },
			revokeObjectURL(u) { blobs.delete(u); },
		},
		Worker: MockWorker,
		Uint8Array, ArrayBuffer, Object, Number, String, Math, Map, Promise, Error,
		setTimeout, clearTimeout,
	});
	ctx.globalThis = ctx;
	vm.runInContext(partScript, ctx);
	assert.equal(workersCreated, 0, 'evaluating the part script does not spawn a Worker before tracing');

	const w = 32, h = 32, rgba = new Uint8Array(w * h * 4).fill(255);
	for (let y = 8; y < 24; y++) {
		for (let x = 8; x < 24; x++) {
			const o = (y * w + x) * 4;
			rgba[o] = 18; rgba[o + 1] = 165; rgba[o + 2] = 148;
		}
	}
	const progressSteps = [];
	const res = await ctx.RapierSvgTracePart.traceRgba(rgba, w, h, {colors: 'auto', detail: 'high'}, {
		progress: p => progressSteps.push(p),
	});
	assert.equal(workersCreated, 1, 'first trace spawns one worker');
	assert.ok(progressSteps.length > 0, 'worker streams progress updates');
	assert.ok(res.svg.includes('<svg ') && res.svg.includes('data-rapier-traced="1"'));
	assert.ok(res.shapes.length >= 2);

	const ac = new AbortController();
	const canceledPromise = ctx.RapierSvgTracePart.traceRgba(rgba, w, h, {}, {signal: ac.signal});
	ac.abort();
	await assert.rejects(canceledPromise, {name: 'AbortError'});
	assert.equal(workersTerminated >= 1, true, 'aborting terminates the running worker');
	ctx.RapierSvgTracePart.close();
});

test('Built artifacts omit trace from rapier.html and emit parts/rapier-trace-*.txt', () => {
	const partsDir = path.join(ROOT, 'parts');
	if (!fs.existsSync(partsDir)) return;
	const files = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-trace-') && f.endsWith('.txt'));
	if (!files.length) return;

	const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
	assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
	const artifact = inspect(page);
	assert.equal(artifact.text('rapier-editor.js').includes('RapierSvgTracePart'), false, 'RapierSvgTracePart stays out of core rapier-editor.js');
});
