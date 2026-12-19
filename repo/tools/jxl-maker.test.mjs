// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../jxl/maker.mjs';
import {DOORS} from '../door-worker.js';

const picture = (width, height, fill = 0) => ({width, height, data: Uint8Array.from({length: width * height * 4}, (_, i) => (i * 7 + fill) & 255)});
const ids = frames => frames.map(frame => frame.id);
const strip = n => Array.from({length: n}, (_, i) => M.frameOf(picture(2, 2, i), 100 + i));

test('edits: remove, duplicate, skip and restore, delay', () => {
	const frames = strip(5), [a, b, c, d, e] = ids(frames);
	assert.deepEqual(ids(M.remove(frames, new Set([b, d]))), [a, c, e]);
	const {frames: copied, made} = M.duplicate(frames, new Set([c]));
	assert.equal(copied.length, 6); assert.equal(copied[3].picture, copied[2].picture); assert.ok(made.has(copied[3].id));
	const skipped = M.skip(frames, new Set([a, b]));
	assert.deepEqual(skipped.map(f => f.skip), [true, true, false, false, false]);
	assert.deepEqual(M.skip(skipped, new Set([a, b])).map(f => f.skip), [false, false, false, false, false], 'all chosen skipped: restore');
	assert.deepEqual(M.delay(frames, new Set([e]), 40).map(f => f.duration), [100, 101, 102, 103, 40]);
	assert.deepEqual(M.delay(frames, new Set(), 0).map(f => f.duration), [100, 100, 100, 100, 100], 'none chosen: all; 0 is no delay, the start');
	assert.equal(M.delayOf(-5), 1); assert.equal(M.delayOf(1e9), M.DELAY.max);
});

test('edits: move a block, nudge, reverse, boomerang', () => {
	const frames = strip(6), [a, b, c, d, e, f] = ids(frames);
	assert.deepEqual(ids(M.move(frames, new Set([b, c]), 5)), [a, d, e, b, c, f]);
	assert.deepEqual(ids(M.move(frames, new Set([e]), 0)), [e, a, b, c, d, f]);
	assert.deepEqual(ids(M.move(frames, new Set([a, f]), 3)), [b, c, a, f, d, e], 'a scattered choice moves as one block');
	assert.deepEqual(ids(M.nudge(frames, new Set([c, d]), -1)), [a, c, d, b, e, f]);
	assert.deepEqual(ids(M.nudge(frames, new Set([c, d]), 1)), [a, b, e, c, d, f]);
	assert.equal(M.nudge(frames, new Set([a]), -1), frames);
	assert.deepEqual(ids(M.reverse(frames, new Set([b, d, f]))), [a, f, c, d, e, b]);
	assert.deepEqual(ids(M.reverse(frames, new Set())), [f, e, d, c, b, a]);
	const there = M.boomerang(frames, new Set([b, c, d]));
	assert.deepEqual(there.map(frame => frame.picture), [a, b, c, d, c, e, f].map(id => frames.find(frame => frame.id === id).picture));
	assert.equal(new Set(ids(there)).size, there.length, 'every frame has its own id');
});

test('choosing: a range, every nth, shift spans', () => {
	const frames = strip(10), all = ids(frames);
	assert.deepEqual([...M.pick(frames, {from: 2, to: 9, every: 3})], [all[1], all[4], all[7]]);
	assert.deepEqual([...M.pick(frames, {from: 0, to: 99, every: 0})], all);
	assert.deepEqual([...M.span(frames, all[6], all[3])], all.slice(3, 7));
});

test('the canvas: first, largest, smallest, scaled; skipped frames do not count', () => {
	const frames = [M.frameOf(picture(40, 30)), M.frameOf(picture(100, 50)), M.frameOf(picture(10, 40))];
	assert.deepEqual(M.canvasOf(frames, {size: 'first'}), {width: 40, height: 30});
	assert.deepEqual(M.canvasOf(frames, {size: 'largest'}), {width: 100, height: 50});
	assert.deepEqual(M.canvasOf(frames, {size: 'smallest'}), {width: 10, height: 40});
	assert.deepEqual(M.canvasOf(frames, {size: 'largest', scale: 0.25}), {width: 25, height: 13});
	assert.deepEqual(M.canvasOf(M.skip(frames, new Set([frames[0].id])), {size: 'first'}), {width: 100, height: 50});
	assert.equal(M.canvasOf(M.skip(frames, new Set(ids(frames)))), null);
});

test('placement: fit, fill and original, aligned', () => {
	const canvas = {width: 100, height: 50};
	assert.deepEqual(M.placement({width: 50, height: 50}, canvas, {fit: 'contain', align: [0.5, 0.5]}), {dx: 25, dy: 0, dw: 50, dh: 50, exact: true});
	assert.deepEqual(M.placement({width: 200, height: 200}, canvas, {fit: 'contain', align: [1, 0.5]}), {dx: 50, dy: 0, dw: 50, dh: 50, exact: false});
	assert.deepEqual(M.placement({width: 200, height: 200}, canvas, {fit: 'cover', align: [0.5, 0]}), {dx: 0, dy: 0, dw: 100, dh: 100, exact: false});
	assert.deepEqual(M.placement({width: 200, height: 200}, canvas, {fit: 'cover', align: [0.5, 1]}), {dx: 0, dy: -50, dw: 100, dh: 100, exact: false});
	assert.deepEqual(M.placement({width: 30, height: 20}, canvas, {fit: 'none', align: [0, 1]}), {dx: 0, dy: 30, dw: 30, dh: 20, exact: true});
	assert.deepEqual(M.placement({width: 100, height: 50}, canvas, {fit: 'cover', align: [0, 0]}).exact, true, 'the canvas size is never resampled');
});

test('blit: an unscaled picture lands exactly, cropped where it runs past', () => {
	const p = picture(3, 2), canvas = {width: 4, height: 3}, out = M.blit(p, canvas, {dx: 1, dy: 1});
	for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
		const inside = x >= 1 && y >= 1 && x - 1 < 3 && y - 1 < 2, at = (y * 4 + x) * 4, from = ((y - 1) * 3 + (x - 1)) * 4;
		assert.deepEqual([...out.subarray(at, at + 4)], inside ? [...p.data.subarray(from, from + 4)] : [0, 0, 0, 0]);
	}
	const left = M.blit(p, canvas, {dx: -2, dy: 0});
	assert.deepEqual([...left.subarray(0, 4)], [...p.data.subarray(8, 12)]);
	const same = M.blit(p, {width: 3, height: 2}, {dx: 0, dy: 0});
	assert.deepEqual(same, p.data); assert.notEqual(same.buffer, p.data.buffer, 'a copy: the encoder takes the buffer it is handed');
});

test('the animation for the encoder: shown frames only, a picture repeated is one frame, exact copies', async () => {
	const p = picture(4, 4), q = picture(4, 4, 9), r = picture(8, 8, 3);
	const frames = [M.frameOf(p, 50), M.frameOf(p, 70), M.frameOf(q, 30), M.frameOf(r, 20)];
	frames[2].skip = false;
	const draws = [];
	const out = await M.animationOf(M.skip(frames, new Set([frames[3].id])), {size: 'first', scale: 1, fit: 'contain', align: [0.5, 0.5], loops: 3}, async () => { draws.push(1); return new Uint8Array(64); });
	assert.equal(out.width, 4); assert.equal(out.loops, 3); assert.equal(out.frames.length, 2); assert.equal(draws.length, 0);
	assert.deepEqual(out.frames.map(frame => frame.duration), [120, 30]);
	assert.deepEqual(out.frames[0].data, p.data); assert.deepEqual(out.frames[1].data, q.data);
	assert.equal(M.exactOf(frames.slice(0, 3), {size: 'first', fit: 'contain'}), true);
	const mixed = await M.animationOf(frames, {size: 'first', fit: 'contain', align: [0.5, 0.5]}, async (_, canvas) => { draws.push(1); return new Uint8Array(canvas.width * canvas.height * 4); });
	assert.equal(draws.length, 1, 'only the 8x8 picture is resampled'); assert.equal(mixed.frames.length, 3);
	assert.equal(M.exactOf(frames, {size: 'first', fit: 'contain'}), false, 'the 8x8 picture is scaled down');
	assert.equal(M.exactOf(frames, {size: 'largest', fit: 'contain'}), false, 'Fit scales the 4x4 pictures up');
	assert.equal(M.exactOf(frames, {size: 'largest', fit: 'none'}), true, 'Original: the 4x4 pictures sit whole on the 8x8 canvas');
	assert.equal(M.exactOf(frames, {size: 'first', fit: 'none'}), false, 'the 8x8 picture is cropped');
});

test('the budget: pixels times frames, and the frame count', () => {
	const big = picture(1, 1); big.width = 4000; big.height = 4000;
	assert.equal(M.fits([M.frameOf(big)], {width: 4000, height: 4000}).ok, true);
	const many = Array.from({length: 6}, () => M.frameOf(big));
	assert.deepEqual(M.fits(many, {width: 4000, height: 4000}), {ok: false, why: 'memory', most: 5});
	assert.equal(M.fits([], {width: 1, height: 1}).ok, false);
});

test('a video plan: frames a second, longer side, budget, trim length', () => {
	const plan = M.videoPlan(1920, 1080, 10, {fps: 15, longSide: 480});
	assert.deepEqual([plan.width, plan.height, plan.fps, plan.seconds, plan.cut], [480, 270, 15, 10, false]);
	const full = M.videoPlan(1920, 1080, 10);
	assert.equal(full.fps, 30); assert.ok(full.width <= 1920 && full.width * full.height <= 16e6 / 30 + 1);
	const tight = M.videoPlan(1280, 720, 30, {fps: 30, longSide: 1280, budget: 4e6});
	assert.ok(tight.cut && tight.seconds * tight.fps * tight.width * tight.height <= 4e6 + tight.width * tight.height);
	assert.equal(M.videoPlan(160, 90, 999).seconds, M.SECONDS);
	const chosen = M.videoPlan(1920, 1080, 3, {width: 854, height: 480});
	assert.deepEqual([chosen.width, chosen.height, chosen.fps, chosen.seconds, chosen.cut, chosen.scaled], [854, 480, 30, 3, false, true]);
});

test('the summary under the strip', () => {
	const frames = [M.frameOf(picture(48, 27), 500), M.frameOf(picture(48, 27), 1500)];
	assert.equal(M.summary(frames, {size: 'first', scale: 1}), '2 frames · 2.00 s · 48 × 27');
});

test("the page's questions are the maker's answers, word for word", () => {
	const faq = DOORS['/jxl'].faq;
	for (const item of M.ANSWERS.items) assert.ok(faq.some(([q, a]) => q === item[0] && a === item[1]), item[0]);
	assert.equal(DOORS['/animated-jxl'], undefined, 'one page: the maker is a tab of /jxl');
});

test('a fade: blended frames between neighbours, around the loop, holding no pixels; made exactly when encoded', async () => {
	const a = picture(2, 1, 0), b = picture(2, 1, 50), c = picture(2, 1, 100);
	a.data.set([0, 0, 0, 255, 200, 100, 0, 255]); b.data.set([100, 200, 50, 255, 0, 0, 0, 0]);
	const frames = [M.frameOf(a), M.frameOf(b), M.frameOf(c)];
	const {frames: faded, made} = M.fade(frames, new Set(), {count: 2, ms: 30});
	assert.equal(faded.length, 3 + 3 * 2); assert.equal(made.size, 6);
	assert.deepEqual(faded.map(frame => frame.picture.mix ? +frame.picture.mix.t.toFixed(3) : 'p'), ['p', 0.333, 0.667, 'p', 0.333, 0.667, 'p', 0.333, 0.667]);
	assert.equal(faded[8].picture.mix.b, a, 'the last fades into the first');
	const part = M.fade(frames, new Set([frames[0].id, frames[1].id]), {count: 1});
	assert.equal(M.fade(frames, new Set([frames[0].id]), {count: 1}).frames.length, 6, 'one chosen frame: the whole strip fades');
	assert.equal(part.frames.length, 4, 'a chosen run fades only within itself');
	assert.equal(M.exactOf(faded, {size: 'first'}), false);
	const out = await M.animationOf(faded.slice(0, 3), {size: 'first'}, async () => assert.fail('unscaled: no draw'));
	assert.deepEqual([...out.frames[1].data], [...M.mixed(a.data, b.data, 1 / 3)]);
	assert.deepEqual([...M.mixed(Uint8Array.of(200, 100, 0, 255), Uint8Array.of(0, 0, 0, 0), 0.5)], [200, 100, 0, 128]);
	assert.deepEqual([...M.mixed(Uint8Array.of(9, 9, 9, 0), Uint8Array.of(7, 7, 7, 0), 0.5)], [0, 0, 0, 0]);
});

test('files chosen together go in name order, numbers by value', () => {
	const names = ['frame-10.png', 'frame-2.png', 'Frame-1.png', 'a.gif'].map(name => ({name}));
	assert.deepEqual(M.byName(names).map(file => file.name), ['a.gif', 'Frame-1.png', 'frame-2.png', 'frame-10.png']);
});
