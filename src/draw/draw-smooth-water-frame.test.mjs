// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {WaterGPU} from './water-gpu.mjs';

function makeMockWaterGPU(width = 2048, height = 1536) {
	const stats = {draws: [], regions: [], clears: 0};
	const gpu = Object.create(WaterGPU.prototype);
	let idSeq = 1;
	const mkTex = (w = width, h = height, written = null) => ({
		id: idSeq++, w, h, width: w, height: h, written,
		view: {}, texture: {createView: () => ({})},
	});
	Object.assign(gpu, {
		width, height,
		paperId: 'cold-press',
		params: {flow: 0.45, bleed: 0.5, edge: 0.5, granulation: 0.45, dry: 0.4},
		brushNow: [0, 0, 0],
		sw: 512, sh: 384,
		texelScale: 1,
		_scratch: new Float32Array(64),
		frame: 10,
		inFlight: [],
		output: mkTex(),
		outputCanonical: false,
		ink: {read: [mkTex(width, height, [300, 400, 460, 520]), mkTex()], write: [mkTex(), mkTex()]},
		wet: {read: [mkTex(width, height, [305, 405, 455, 515])], write: [mkTex()]},
		fixed: [mkTex(), mkTex()],
		base: mkTex(),
		paper: Object.assign(mkTex(), {field: {unknown: false}}),
		queued: new Map(),
		device: {
			queue: {
				onSubmittedWorkDone: () => new Promise(r => setImmediate(r)),
			},
		},
		_check() {},
		_poison(e) { throw e; },
		_ensurePaper(box) { this.lastEnsurePaper = box; },
		submit() {},
		_clear(target) { target.written = null; stats.clears++; },
		_draw(name, dest, inputs, data, rect = null, clear = false) {
			stats.draws.push({name, rect, clear});
			dest.written = rect ? [...rect] : [0, 0, dest.w, dest.h];
		},
		_region(name, dest, inputs, data, box) {
			stats.regions.push({name, box});
			dest.written = [...box];
		},
	});
	return {gpu, stats};
}

test('WaterGPU.render and WaterGPU.present scissor live display and swapchain present to painted material bounds', async () => {
	const {gpu, stats} = makeMockWaterGPU(2048, 1536);
	const swapTex = {createView: () => ({})};
	await gpu.present(swapTex);

	assert.equal(stats.regions.length, 1, 'display used regional pass instead of full-canvas pass');
	assert.deepEqual(stats.regions[0], {name: 'display', box: [296, 396, 464, 524]}, 'display shaded only padded active material bounds');
	assert.equal(gpu.outputCanonical, true, 'transparent background keeps outputCanonical true');
	assert.equal(stats.draws.length, 1, 'present issued one swapchain pass');
	assert.deepEqual(stats.draws[0], {name: 'present', rect: [296, 396, 464, 524], clear: true},
		'present cleared swapchain in hardware and scissored fragment shader to output.written');
});

test('WaterGPU._pace allows two distinct frames in flight across paired step() and present() calls', async () => {
	const {gpu} = makeMockWaterGPU(512, 512);
	const resolvers = [];
	gpu.device.queue.onSubmittedWorkDone = () => new Promise(r => resolvers.push(r));
	gpu.frame = 1;
	await gpu._pace();
	await gpu._pace();
	gpu.frame = 2;
	let settled = false;
	const p = gpu._pace().then(() => { settled = true; });
	await new Promise(r => setImmediate(r));
	assert.equal(settled, true, 'frame 2 must not stall on frame 1 paired fences');
	for (const r of resolvers) r();
	await p;
});
