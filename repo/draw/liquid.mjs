// SPDX-License-Identifier: AGPL-3.0-only
const DEFAULTS = Object.freeze({ strength: 1, swirl: .55, turbulence: .8, scale: .3, curl: .85, speed: .9, detail: .6,
	refresh: .3, focus: .7, zoom: .55, spin: .2, x: .5, y: .5, cycle: .85, dispersion: .55, refract: .6, iridescence: .35,
	film: .45, sheen: .45, palette: 'opal', tint: .9, bands: .2, fill: 1, time: 4 });
const RANGES = Object.freeze({ strength: [0, 1], swirl: [-1, 1], turbulence: [0, 1], scale: [0, 1], curl: [0, 1],
	speed: [0, 2], detail: [0, 1], refresh: [0, 1], focus: [0, 1], zoom: [-1, 1], spin: [-1, 1], x: [0, 1], y: [0, 1], cycle: [0, 1],
	dispersion: [0, 1], refract: [0, 1], iridescence: [0, 1], film: [0, 1], sheen: [0, 1], tint: [0, 1], bands: [0, 1],
	fill: [0, 1], time: [0, 12] });
const KEYS = new Set(['type', 'version', 'preset', 'seed', ...Object.keys(DEFAULTS)]);
export const LIQUID_PALETTES = Object.freeze([
	['source', 'Picture', []],
	['opal', 'Opal', ['#25206f', '#4c5fc4', '#9ab8ef', '#f3cdee']],
	['ink', 'Ink', ['#070a1c', '#18308a', '#4f8fd8', '#eef3fb']],
	['ember', 'Ember', ['#160403', '#7d1608', '#ea7a1f', '#ffe7b0']],
	['mint', 'Mint', ['#032222', '#147a6c', '#86e3c4', '#f4fff6']],
	['chrome', 'Chrome', ['#0d0e12', '#5d626c', '#c9ced6', '#ffffff']],
	['candy', 'Candy', ['#2a0a7a', '#c4237c', '#ff9ec8', '#fff1f8']],
	['oil', 'Oil', ['#06060a', '#2a1648', '#14607a', '#d8e27a']],
].map(([id, name, stops]) => Object.freeze({ id, name, stops: Object.freeze(stops) })));
const PALETTE_IDS = LIQUID_PALETTES.map(row => row.id);
export const LIQUID_PRESETS = Object.freeze([
	['opal-vortex', 'Opal vortex', {}],
	['oil-slick', 'Oil slick', { palette: 'source', tint: 0, iridescence: .9, film: .6, swirl: .2, turbulence: .55, zoom: .1, spin: .05, refresh: .45, cycle: 0, dispersion: .7, fill: 0 }],
	['marbling', 'Marbled paper', { swirl: 0, turbulence: .85, scale: .75, curl: .3, detail: .3, refresh: .05, focus: 0, zoom: 0, spin: 0, cycle: 0, dispersion: .12, refract: .15, iridescence: 0, sheen: .1, palette: 'source', tint: 0, fill: .85, time: 6 }],
	['whirlpool', 'Whirlpool', { swirl: 1, turbulence: .45, scale: .4, curl: .6, zoom: -.6, spin: .6, refresh: .2, cycle: .7, dispersion: .6, palette: 'ink', tint: .85 }],
	['ink-drop', 'Ink in water', { swirl: .1, turbulence: .6, scale: .3, curl: .95, speed: .35, detail: .4, refresh: .08, zoom: .2, spin: 0, cycle: .2, dispersion: .3, refract: .35, iridescence: .1, sheen: .25, palette: 'ink', tint: .85 }],
	['molten', 'Molten glass', { swirl: .3, turbulence: .5, scale: .35, curl: .5, speed: .3, refresh: .3, zoom: .15, spin: .1, cycle: .3, dispersion: .4, refract: 1, iridescence: .2, film: .3, sheen: .8, palette: 'ember', tint: .85 }],
	['mercury', 'Mercury', { swirl: .35, turbulence: .55, scale: .45, curl: .6, refresh: .3, cycle: .15, dispersion: .25, refract: .9, iridescence: .15, sheen: 1, palette: 'chrome', tint: .9, bands: .35, fill: .75 }],
	['galaxy', 'Galaxy', { swirl: .9, turbulence: .5, scale: .55, curl: .8, zoom: -.3, spin: .7, refresh: .15, cycle: .8, dispersion: .8, iridescence: .4, palette: 'candy', tint: .75, bands: .4 }],
	['gentle-stir', 'Gentle stir', { strength: .7, swirl: .2, turbulence: .3, scale: .45, curl: .4, speed: .4, detail: .3, refresh: .75, zoom: .05, spin: 0, cycle: 0, dispersion: .35, refract: .3, iridescence: .15, sheen: .25, palette: 'source', tint: 0, fill: 0 }],
].map(([id, name, values]) => Object.freeze({ id, name, values: Object.freeze(values) })));
export function liquidPreset(id = 'opal-vortex', seed = 1) {
	const preset = LIQUID_PRESETS.find(row => row.id === id);
	return preset ? { type: 'liquid', version: 1, preset: id, seed, ...DEFAULTS, ...preset.values } : null;
}
export function fillLiquid(input) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
	const start = liquidPreset(input.preset ?? 'opal-vortex', input.seed ?? 1);
	return start ? { ...start, ...input } : input;
}
export function admitLiquid(raw) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.type !== 'liquid' || raw.version !== 1 ||
		Object.keys(raw).some(key => !KEYS.has(key)) || !Number.isInteger(raw.seed) || raw.seed < 0 || raw.seed > 2147483646 ||
		!PALETTE_IDS.includes(raw.palette)) return null;
	const out = liquidPreset(raw.preset, raw.seed);
	if (!out) return null;
	for (const [key, [min, max]] of Object.entries(RANGES)) {
		const value = raw[key];
		if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return null;
		out[key] = value;
	}
	out.palette = raw.palette;
	return out;
}
export function liquidBounds(_effect, box) { return { ...box }; }
export function liquidStillKey(effect, body, box) {
	const text = JSON.stringify(admitLiquid(effect)) + '|' + [box.minX, box.minY, box.maxX, box.maxY].join(' ') + '|' + body;
	let a = 0x811c9dc5, b = 0x050c5d1f;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x01000193) ^ (a >>> 15);
	}
	return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
const stills = new Map(), wanted = new Map();
const JXL_STILL = /^data:image\/jxl;base64,[A-Za-z0-9+/]+=*$/;
export function liquidStillPut(key, href) {
	if (typeof key !== 'string' || !/^[0-9a-f]{16}$/.test(key) || typeof href !== 'string' || href.length > 4 * 1024 * 1024 || !JXL_STILL.test(href)) return false;
	stills.delete(key); stills.set(key, href);
	while (stills.size > 48) stills.delete(stills.keys().next().value);
	wanted.delete(key);
	return true;
}
export function liquidStillHas(key) { return stills.has(key); }
export function liquidStillsWanted() { const jobs = [...wanted.values()]; wanted.clear(); return jobs; }
export function liquidStillsFromSVG(svg, restored) {
	if (typeof svg !== 'string' || !svg.includes('data-rapier-liquid-still')) return 0;
	let found = 0;
	for (const match of svg.matchAll(/<image\b[^>]*\sdata-rapier-liquid-still="([0-9a-f]{16})"[^>]*\shref="([^"]+)"/g)) if (liquidStillPut(match[1], match[2])) {
		found++; restored?.(match[1], match[2]);
	}
	return found;
}
const fmt = n => String(Math.round(n * 1e5) / 1e5);
export function liquidMarkup(effect, body, box, key, scene = false) {
	const e = admitLiquid(effect);
	if (!e) throw new TypeError('Invalid liquid light effect');
	if (!e.strength) return body;
	const id = 'rapier-liquid-' + Array.from(String(key), c => c.codePointAt(0).toString(16)).join('-');
	const still = liquidStillKey(e, body, box), href = stills.get(still);
	if (!href) { wanted.set(still, { key: still, effect: e, body, box: { ...box } }); while (wanted.size > 16) wanted.delete(wanted.keys().next().value); }
	const frame = ' x="' + fmt(box.minX) + '" y="' + fmt(box.minY) + '" width="' + fmt(box.maxX - box.minX) + '" height="' + fmt(box.maxY - box.minY) + '"';
	return '<g data-rapier-effect="liquid" data-effect-filter="' + id + '" data-liquid-frame="' + [box.minX, box.minY, box.maxX, box.maxY].map(fmt).join(' ') + '">' +
		'<g data-rapier-liquid-source=""' + (scene ? ' data-rapier-effect-scene=""' : '') + (href ? ' display="none"' : '') + '>' + body + '</g>' +
		(href ? '<image data-rapier-liquid-still="' + still + '"' + frame + ' preserveAspectRatio="none" href="' + href + '"/>' : '') + '</g>';
}
