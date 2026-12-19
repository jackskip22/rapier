// SPDX-License-Identifier: AGPL-3.0-only

export const LOOK_SOURCE = `(node => {
	const box = node.getBoundingClientRect(), style = getComputedStyle(node), bar = node.querySelector('.rapier-progress__bar');
	const label = node.querySelector('.rapier-progress__label, .toast__msg, .restore-notice__msg') || node;
	let opacity = 1;
	for (let el = label; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
	const barStyle = bar ? getComputedStyle(bar) : null;
	const size = barStyle ? barStyle.backgroundSize.split(',')[0].trim().split(/\s+/)[0] : '0%', barWidth = bar ? bar.getBoundingClientRect().width : 0;
	const fill = size.endsWith('%') ? parseFloat(size) / 100 : size.endsWith('px') ? parseFloat(size) / (barWidth || 1) : size === 'auto' ? 1 : 0;
	const runs = !!barStyle && barStyle.animationName !== 'none' && barStyle.animationPlayState === 'running' && fill > 0;
	return {words: (label.textContent || '').trim(), middle: (box.top + box.bottom) / 2, height: innerHeight,
		background: style.backgroundColor, edge: parseFloat(style.borderTopWidth), shadow: style.boxShadow, wordsColor: getComputedStyle(label).color, wordsOpacity: opacity,
		bar: bar ? bar.getBoundingClientRect().height : 0, barColor: barStyle ? barStyle.color : '', trackColor: barStyle ? barStyle.backgroundColor : '',
		fill, fills: !!bar && (fill > 0 || runs)};
})`;

export async function watchPress(page, press) {
	const pressCode = typeof press === 'function' ? `(${press})()` : `document.querySelector(${JSON.stringify(press)}).click()`;
	return page.eval(`new Promise(resolveSeen => {
		const look = ${LOOK_SOURCE}, pressed = performance.now();
		let seen = null, fillMs = null;
		const popup = () => [...document.querySelectorAll('.rapier-progress')].find(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
		const tick = () => {
			const node = popup(), now = performance.now();
			if (node) {
				const at = look(node);
				const mid = Math.abs(at.middle - innerHeight / 2) < innerHeight * 0.2;
				if (!seen && mid) seen = {...at, ms: now - pressed};
				if (seen && !seen.late && mid && at.fills && fillMs === null) fillMs = now - pressed - seen.ms;
				else if (seen && !seen.late && mid && at.wordsOpacity >= seen.wordsOpacity) seen = {...at, ms: seen.ms};
				else if (!seen) seen = {...at, ms: now - pressed, late: true};
				else if (seen.late && mid) seen = {...at, ms: now - pressed};
			}
			if ((seen && !seen.late && now - pressed - seen.ms > 600) || now - pressed > 3000) { resolveSeen(seen && {...seen, fillMs}); return; }
			requestAnimationFrame(tick);
		};
		${pressCode};
		requestAnimationFrame(tick);
	})`);
}

export function assertNoEarlyPopup(seen, what, assert) {
	assert.ok(!seen || seen.ms >= 1000, `${what}: no popup before one second (one showed at ${Math.round(seen?.ms)} ms)`);
}

export async function watchNoPopup(page, press, ms = 950) {
	const pressCode = typeof press === 'function' ? `(${press})()` : `document.querySelector(${JSON.stringify(press)}).click()`;
	return page.eval(`new Promise(done => {
		const pressed = performance.now();
		const tick = () => {
			const node = [...document.querySelectorAll('.rapier-progress')].find(node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
			if (node) { done({shownAt: performance.now() - pressed}); return; }
			if (performance.now() - pressed > ${ms}) { done({shownAt: null}); return; }
			requestAnimationFrame(tick);
		};
		${pressCode};
		requestAnimationFrame(tick);
	})`);
}
export function assertNoPopup(seen, what, assert) {
	assert.ok(seen, `${what}: the press was watched`);
	assert.equal(seen.shownAt, null, `${what}: no popup shows for a wait under one second (one showed at ${Math.round(seen.shownAt)} ms)`);
}

export async function lookAt(page, find) {
	const findCode = typeof find === 'function' ? `(${find})()` : `document.querySelector(${JSON.stringify(find)})`;
	return page.eval(`new Promise(done => {
		const look = ${LOOK_SOURCE}, start = performance.now();
		let best = null;
		const tick = () => {
			try {
				const node = ${findCode};
				if (node) { const at = look(node); if (!best || at.wordsOpacity >= best.wordsOpacity) best = at; }
			} catch (error) { done({error: String(error && error.stack || error)}); return; }
			if (performance.now() - start > 600) done(best); else setTimeout(tick, 16);
		};
		tick();
	})`);
}

const channels = color => {
	const rgb = /rgba?\(([^)]+)\)/.exec(color);
	if (rgb) { const [r, g, b, a = 1] = rgb[1].split(/[ ,/]+/).filter(Boolean).map(Number); return {r: r / 255, g: g / 255, b: b / 255, a}; }
	const srgb = /color\(srgb ([^)]+)\)/.exec(color);
	if (srgb) { const [r, g, b, a = 1] = srgb[1].split(/[ /]+/).filter(Boolean).map(Number); return {r, g, b, a}; }
	return null;
};
const luminance = ({r, g, b}) => [r, g, b].map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
export const over = (top, under) => { const x = channels(top), y = channels(under); if (!x || !y) return ''; const mix = k => Math.round((x[k] * x.a + y[k] * (1 - x.a)) * 255); return `rgb(${mix('r')}, ${mix('g')}, ${mix('b')})`; };
export const contrast = (a, b) => { const x = channels(a), y = channels(b); if (!x || !y) return 0; const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };

export function assertSolidBox(look, what, assert, {outline = false} = {}) {
	assert.ok(look, `${what}: a popup shows`);
	assert.equal(look.error, undefined, `${what}: measuring it failed`);
	assert.ok(Math.abs(look.middle - look.height / 2) < look.height * 0.2, `${what}: in the middle of the screen (${Math.round(look.middle)} of ${look.height})`);
	assert.equal(channels(look.background)?.a, 1, `${what}: in its own solid box, not the page showing through (${look.background})`);
	if (outline) assert.ok(look.edge >= 1, `${what}: edged off the page`);
	else assert.equal(look.edge, 0, `${what}: no outline, its shadow edges it off the page (${look.edge} px)`);
	assert.ok(look.shadow && look.shadow !== 'none', `${what}: a shadow edges it off the page (${look.shadow})`);
	assert.ok(look.words.length > 0, `${what}: its words say what is happening`);
	assert.equal(channels(look.wordsColor)?.a, 1, `${what}: its words are solid (${look.wordsColor})`);
	assert.ok(look.wordsOpacity >= 0.9, `${what}: its words are never faint see-through text (opacity ${look.wordsOpacity.toFixed(2)})`);
	assert.ok(contrast(look.wordsColor, look.background) >= 4.5, `${what}: its words read clearly on the box (${contrast(look.wordsColor, look.background).toFixed(1)}:1)`);
}

export function assertWaitShown(seen, what, assert, {ahead = false, outline = false} = {}) {
	assert.ok(seen && !seen.late, `${what}: a progress popup shows in the middle of the screen`);
	if (!ahead) assert.ok(seen.ms >= 1000, `${what}: it never shows before one second (showed at ${Math.round(seen.ms)} ms)`);
	assert.ok(seen.ms <= 1150, `${what}: it shows within 1150 ms of the press (took ${Math.round(seen.ms)} ms)`);
	assertSolidBox(seen, what, assert, {outline});
	assert.ok(seen.bar >= 6, `${what}: with a thick bar, never a thin line (${seen.bar} px)`);
	assert.ok(seen.fillMs !== null && seen.fillMs !== undefined && seen.fillMs <= 300, `${what}: within 300 ms of the box its bar has a fill that grows or runs, never an empty track (${seen.fillMs === null || seen.fillMs === undefined ? 'no fill' : Math.round(seen.fillMs) + ' ms'})`);
	const track = over(seen.trackColor, seen.background);
	assert.ok(contrast(seen.barColor, track) >= 3, `${what}: the fill stands out from its track (${contrast(seen.barColor, track).toFixed(1)}:1, ${seen.barColor} on ${track})`);
	assert.ok(contrast(track, seen.background) >= 3, `${what}: the track stands out from its box (${contrast(track, seen.background).toFixed(1)}:1, ${track} on ${seen.background})`);
}
