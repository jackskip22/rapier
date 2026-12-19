// SPDX-License-Identifier: AGPL-3.0-only
export const LOOK_SHEET = Object.freeze({width: 360, height: 240, pixelScale: 3, paper: 'cold-press'});
export const LOOK_PIGMENT = 'phthalo-turquoise';
export const LOOK_BRUSHES = Object.freeze(['water/filbert', 'water/round']);
export const LOOK_SIZES = Object.freeze([20, 50, 80]);
export const LOOK_CONTROLS = Object.freeze({firm: true, light: 1, flow: .45, bleed: .5, edge: .5, granulation: .45, dry: .4});

const SAMPLE_MS = 1000 / 120, FRAME_S = 1 / 60;
const ease = t => t * t * t * (10 - 15 * t + 6 * t * t);

export const LOOK_GESTURES = Object.freeze({
	slow: {ms: 2000, at: t => [80 + 200 * t, 120 + 10 * Math.sin(t * Math.PI * 2)]},
	fast: {ms: 220, at: t => [80 + 200 * t, 175 - 110 * t]},
	hook: {ms: 1100, at: t => t < .6 ? [90 + 170 * (t / .6), 80] : (() => { const a = (t - .6) / .4 * Math.PI * 1.15; return [260 + 45 * Math.sin(a), 80 + 45 - 45 * Math.cos(a)]; })()},
	s: {ms: 1700, at: t => [70 + 220 * t, 120 - 70 * Math.sin(t * Math.PI * 2) * (1 - .15 * t)]},
});

export const LOOK_STROKES = Object.freeze(LOOK_BRUSHES.flatMap(brush => LOOK_SIZES.flatMap(ui => Object.keys(LOOK_GESTURES).map(gesture => ({
	id: brush.slice(6) + '-' + ui + '-' + gesture, brush, ui, gesture,
	seed: 1000 + LOOK_BRUSHES.indexOf(brush) * 100 + LOOK_SIZES.indexOf(ui) * 10 + Object.keys(LOOK_GESTURES).indexOf(gesture),
})))));

export const LOOK_PHONE_SHEET = Object.freeze({width: 390, height: 586, pixelScale: 3, paper: 'cold-press', maxBytes: 384 * 1024 * 1024});
const phoneDown = t => [390 * (.72 - .32 * t), 586 * (.04 + .8 * t)], phoneUp = t => [390 * (.40 + .2 * t), 586 * (.84 - .5 * t)];
const PHONE_GESTURES = {downUp: {ms: 5000, at: t => t < .55 ? phoneDown(t / .55) : phoneUp((t - .55) / .45)}};
export const LOOK_PHONE_STROKES = Object.freeze([
	{id: 'phone-cream', controls: {}},
	{id: 'phone-butter', controls: {load: .75, water: .45}},
	{id: 'phone-flood', controls: {water: 1, flow: 1, bleed: 1, edge: 1}},
].map((cell, i) => Object.freeze({...cell, brush: 'water/filbert', ui: 100, gesture: 'downUp', seed: 1900 + i, sheet: LOOK_PHONE_SHEET})));
export const LOOK_ALL_STROKES = Object.freeze([...LOOK_STROKES, ...LOOK_PHONE_STROKES]);

export function lookGesture(name) {
	const g = LOOK_GESTURES[name] ?? PHONE_GESTURES[name], count = Math.max(2, Math.round(g.ms / SAMPLE_MS) + 1), points = [];
	for (let i = 0; i < count; i++) {
		const t = i / (count - 1), [x, y] = g.at(ease(t)), time = 1000 + i * SAMPLE_MS;
		points.push([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, .45, Math.floor(i / 2), 0, 0, Math.round(time * 1000) / 1000]);
	}
	const frames = [];
	for (let used = 0; used < count;) { const n = Math.min(2, count - used); used += n; frames.push([FRAME_S, n, used === count]); }
	return {points, frames};
}

export function lookAction(stroke, brushPreset, sizeFromUi) {
	const {points, frames} = lookGesture(stroke.gesture);
	return {kind: 'stroke', seed: stroke.seed, tool: 'brush', brush: stroke.brush, pigment: LOOK_PIGMENT, paper: (stroke.sheet ?? LOOK_SHEET).paper, source: 'hand', inputKind: 'touch',
		controls: {size: sizeFromUi(stroke.ui), water: brushPreset.water, load: brushPreset.load, angle: brushPreset.angle, follow: brushPreset.follow, ...LOOK_CONTROLS, ...stroke.controls},
		paths: [points], frames};
}
