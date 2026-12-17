// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {createLocalPaintClient} from './paint-worker.mjs';
import {createPaintRemote} from './paint-remote.mjs';
import {parseBrush} from './paint.mjs';
import {paintBrushById} from './brushes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

function extractFn(src, name) {
	const ast = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
	for (const n of ast.body) if (n.type === 'FunctionDeclaration' && n.id?.name === name) return src.slice(n.start, n.end);
	throw new Error('missing ' + name);
}

test('_rapierPaintStartPainter dispatches idle stroke batches on microtask without waiting for next rAF while keeping rAF backpressure', async () => {
	const baseClient = createLocalPaintClient();
	const batches = [];
	let holdNextBatch = null;
	const client = {
		request(op, payload, ...rest) {
			if (op === 'batch' && payload?.commands?.length) {
				const p = baseClient.request(op, payload, ...rest);
				const rec = {commands: payload.commands.length, reply: null};
				batches.push(rec);
				if (holdNextBatch) {
					const gate = holdNextBatch;
					holdNextBatch = null;
					return gate.then(() => p).then(r => { rec.reply = r; return r; });
				}
				return p.then(r => { rec.reply = r; return r; });
			}
			return baseClient.request(op, payload, ...rest);
		},
	};
	const toolSrc = readFileSync(resolve(repoRoot, 'draw/paint-tool.js'), 'utf8');
	const startSrc = extractFn(toolSrc, '_rapierPaintStartPainter');
	const rafQueue = [];
	const ctx = vm.createContext({
		Promise, Map, Error,
		_rapierDrawState: {session: 1, waterLost: null},
		_rapierPaintPainters: new Map(),
		_rapierPaintMode: () => 'paint',
		_rapierDrawPaintClient: async () => client,
		_rapierPaintPainterLost() {},
		requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
		globalThis: {RapierDrawPaintRemote: {createPaintRemote}},
	});
	vm.runInContext(startSrc, ctx);

	const remote = await ctx._rapierPaintStartPainter('paint');
	const def = parseBrush(paintBrushById('rapier/pen').myb);
	const surf = remote.surface(80, 60, {});
	const brush = remote.brush(def);
	await remote.sync(surf);
	batches.length = 0;
	rafQueue.length = 0;

	let releaseFirst;
	holdNextBatch = new Promise(r => { releaseFirst = r; });
	const tok = surf.beginStroke();
	brush.setColor(0.1, 0.3, 0.7);
	brush.newStroke();
	brush.strokeTo(surf, 15, 20, 0.8, 0, 0, 0.016);
	brush.strokeTo(surf, 55, 35, 0.8, 0, 0, 0.016);
	await Promise.resolve();
	await Promise.resolve();

	assert.equal(rafQueue.length, 0, 'idle stroke batch (inFlight === 0) must flush via microtask rather than waiting up to 16.7ms for rAF');
	assert.equal(batches.length, 1, 'synchronous input turn coalesced into exactly 1 worker batch immediately');
	assert.equal(remote.inFlight, 1, 'batch is now in flight on worker');

	brush.strokeTo(surf, 65, 40, 0.8, 0, 0, 0.016);
	surf.endStroke(tok);
	assert.equal(rafQueue.length, 1, 'while a batch is inFlight > 0, next flush paces on requestAnimationFrame');

	releaseFirst();
	while (rafQueue.length) rafQueue.shift()();
	await remote.sync(surf);
	assert.ok(surf.bounds(), 'stroke painted non-empty bounds on worker surface');
});

test('_rapierPaintDisplay stamps _rapierDrawState.paintTiming.blit on WebGPU gpuDisplay layers', () => {
	const toolSrc = readFileSync(resolve(repoRoot, 'draw/paint-tool.js'), 'utf8');
	const dispSrc = extractFn(toolSrc, '_rapierPaintDisplay');
	const timing = {begin: 10, seat: 14, blit: 0};
	let adopted = 0;
	const ctx = vm.createContext({
		_rapierDrawState: {paintTiming: timing},
		performance: {now: () => 22.5},
		_rapierPaintFrameReadable: true,
		_rapierPaintWaterFrame() {},
		_rapierPaintShowLive() {},
		_rapierPaintReplaceDisplay() {},
		_rapierPaintAwaitFrame() {},
		_rapierPaintWatchOverlay() {},
		_rapierPaintRecordLiveBox() {},
		_rapierPaintPlaceLive() {},
		_rapierPaintAdoptAfterSwap() {},
		_rapierPaintAfterFrame() {},
		_rapierPaintSyncSet() {},
		_rapierPaintLearnReadback() {},
		_rapierPaintRepaintAll() {},
		ImageData: class {},
	});
	vm.runInContext(dispSrc, ctx);
	const layer = {
		canvas: {style: {}, remove() {}},
		gpuDisplay: true,
		mode: 'paint',
		liveWanted: true,
		canvasGeneration: 1,
		surface: {gone: false, displayGeneration: 1, adoptDisplay: () => { adopted++; }},
	};
	ctx._rapierPaintDisplay(layer, {
		meta: {width: 64, height: 64, toothOX: 0, toothOY: 0, bounds: null},
		display: {generation: 1, submitted: true, canvasGeneration: 1},
	});
	assert.equal(adopted, 1);
	assert.equal(timing.blit, 22.5, 'gpuDisplay branch must stamp paintTiming.blit');
});
