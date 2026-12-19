import {readFile, writeFile, readdir} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseBrush, serializeBrush, PaintSurface, PaintBrush, paintStroke} from '../draw/paint.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const previous = process.argv.includes('--metadata-only') ? (await import('../draw/brushes.mjs')).RAPIER_PAINT_BRUSHES : null;
const PACKS = [
	{ dir: 'dieterle', group: 'Dieterle', author: 'Brien Dieterle', licence: 'CC0 1.0 (public domain)', source: 'https://github.com/briend/Brushes (Dieterle-Brushes-v4.zip)' },
	{ dir: 'rapier', group: 'Rapier', author: 'Rapier', licence: 'AGPL-3.0-only', source: '' },
];
const WORDS = { 'Watercolour': 'Watercolor', '8B_Pencil#1': '8B pencil', 'Flat2#1': 'Flat', 'HalfToneCMY#1': 'Halftone CMY', 'Round#1': 'Round', 'arrow#1': 'Arrows', 'Fan#1': 'Fan', 'Fountain_SF#1': 'Fountain pen', 'Fount-offset#1': 'Fountain pen, offset',
	'HalfTone#1': 'Halftone', 'Pencil-_Left_Handed': 'Pencil, left hand', 'Blender': 'Blender', 'Dissolver': 'Water, erode', 'Eraser': 'Eraser', 'Splash': 'Splash', 'Flight_Feathers': 'Flight feathers', 'Tail_Feathers2': 'Tail feathers 2',
	'Tail_Feathers': 'Tail feathers', 'Posterizer': 'Posterize', 'WateryFlatbrush': 'Water', 'Smudge': 'Smudge', 'Smear': 'Smear' };
const FINGER_TOOLS = new Set(['rapier/smudge', 'rapier/smear', 'rapier/eraser', 'rapier/blend', 'rapier/dissolve', 'rapier/erode',
	'dieterle/blender', 'dieterle/dissolver', 'dieterle/eraser', 'dieterle/wateryflatbrush', 'dieterle/posterizer',
	'dieterle/splash',
	'rapier/soft']);
const FINGER_FLOOR = 0.5, FINGER_GAIN_MAX = 6;
const FINGER_W = 260, FINGER_H = 150, FINGER_G = 3;
function fingerPass(def, gain, fatten = 0) {
	const surface = new PaintSurface(FINGER_W * FINGER_G, FINGER_H * FINGER_G, {wet: {dryingTime: 1600, cell: 3, maxBytes: 24000000}});
	surface.scale = 1;
	const brush = new PaintBrush(def);
	if (gain !== 1) brush.setBaseValue('opaque', Math.min(1, brush.getBaseValue('opaque') * gain));
	const pts = [];
	for (let k = 0; k <= 48; k++) { const t = k / 48;
		pts.push([(20 + t * (FINGER_W - 40)) * FINGER_G, (FINGER_H * 0.5 + Math.sin(t * 3) * 12) * FINGER_G, 0.35 + 0.5 * Math.sin(t * Math.PI), 0.014]); }
	paintStroke(surface, brush, pts, {color: [0.12, 0.42, 0.28], seed: 5, radiusOffset: Math.log(FINGER_G) + fatten});
	if (surface.wet) { surface.stepWet(2.2); surface.settleWet(); }
	const box = surface.bounds();
	if (!box) return {strength: 0, width: 0};
	const D = surface.data, W = surface.width, inked = [];
	let seen = 0;
	for (let y = box.y0; y <= box.y1; y++) for (let x = box.x0; x <= box.x1; x++) {
		const a = D[(y * W + x) * 4 + 3];
		if (a > 0.004) inked.push(a);
		if (a > 0.15) seen++;
	}
	if (!inked.length) return {strength: 0, width: 0};
	inked.sort((a, b) => b - a);
	const top = Math.max(1, Math.round(inked.length * 0.1));
	let sum = 0; for (let i = 0; i < top; i++) sum += inked[i];
	const path = (FINGER_W - 40);
	return {strength: sum / top, width: seen / FINGER_G / FINGER_G / path};
}
const FINGER_WIDTH = 10, FINGER_FATTEN_MAX = 1.3;
function fingerGain(id, def) {
	if (FINGER_TOOLS.has(id)) return {gain: 1, fatten: 0, tool: true};
	const first = fingerPass(def, 1);
	const fatten = first.width > 0.05 && first.width < FINGER_WIDTH
		? Math.min(FINGER_FATTEN_MAX, Math.log(FINGER_WIDTH / first.width)) : 0;
	const measured = fatten ? fingerPass(def, 1, fatten) : first;
	if (measured.strength >= FINGER_FLOOR) return {gain: 1, fatten, laid: measured.strength, width: measured.width};
	for (const gain of [1.5, 2, 2.5, 3, 4, 5, FINGER_GAIN_MAX]) {
		const laid = fingerPass(def, gain, fatten);
		if (laid.strength >= FINGER_FLOOR) return {gain, fatten, laid: laid.strength, width: laid.width};
	}
	const last = fingerPass(def, FINGER_GAIN_MAX, fatten);
	return {gain: FINGER_GAIN_MAX, fatten, laid: last.strength, width: last.width, short: true};
}
const brushes = [];
for (const pack of PACKS) {
	const dir = resolve(root, 'draw/brushes', pack.dir);
	const order = (await readFile(resolve(dir, 'order.conf'), 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('Group:')).map(line => line.split('/').pop());
	const files = (await readdir(dir)).filter(name => name.endsWith('.myb')).map(name => name.slice(0, -4));
	for (const name of files) if (!order.includes(name)) console.log('  candidate not admitted (absent from order.conf): ' + pack.dir + '/' + name + '.myb');
	for (const name of order) {
		if (!files.includes(name)) continue;
		const text = await readFile(resolve(dir, name + '.myb'), 'utf8'), def = parseBrush(text), json = JSON.parse(text);
		const id = pack.dir + '/' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
		const myb = serializeBrush(def, { description: json.description || '', notes: json.notes || '', parent_brush_name: json.parent_brush_name || '' });
		const prior = previous?.find(row => row.id === id);
		if (previous && (!prior || JSON.stringify(prior.myb) !== JSON.stringify(myb))) throw new Error('Cannot retain finger fit for changed definition: ' + id);
		brushes.push({ id, ...(json.selectable === false ? {selectable: false} : {}), name: WORDS[name] || name.replace(/[_#]+/g, ' ').trim(), group: pack.group, author: pack.author, licence: pack.licence, source: pack.source, file: pack.dir + '/' + name + '.myb', notes: (json.notes || '').split('\n')[0].trim(), finger: prior ? prior.finger : (() => { const f = fingerGain(id, parseBrush(text));
			if (f.tool) console.log('  (moves paint, exempt from the finger floor): ' + id);
			else if (f.short) console.log('  FINGER FLOOR: ' + id + ' cannot reach it even at gain ' + FINGER_GAIN_MAX + ' (lays ' + f.laid.toFixed(3) + ' of ' + FINGER_FLOOR + ')');
			else if (f.gain !== 1 || f.fatten) console.log('  finger fit ' + id + ': gain ' + f.gain + ', fatten ' + f.fatten.toFixed(2) + ' (lays ' + f.laid.toFixed(3) + ', ' + f.width.toFixed(1) + ' units wide)');
			return f.fatten ? {gain: f.gain, fatten: +f.fatten.toFixed(3)} : (f.gain === 1 ? 0 : {gain: f.gain, fatten: 0}); })(), myb });
	}
}
const settings = [], keysets = [], settingsIndex = new Map(), keysetsIndex = new Map();
const intern = (value, values, index) => {
	const key = JSON.stringify(value);
	if (!index.has(key)) index.set(key, values.push(value) - 1);
	return index.get(key);
};
const packed = brushes.map(row => ({...row, myb: {...row.myb, settings: [
	intern(Object.keys(row.myb.settings), keysets, keysetsIndex),
	...Object.values(row.myb.settings).map(value => intern(value, settings, settingsIndex)),
]}}));
const out = '// SPDX-License-Identifier: AGPL-3.0-only\n// Generated by tools/brushes.mjs from draw/brushes/**/*.myb -- do not edit by hand.\n' +
	'// The factory Paint presets: MyPaint brush files (version 3) carried as their parsed settings --\n// settings-equivalent to the author\'s file, not its bytes -- so a brush paints here as its author tuned it and can be exported back as the same .myb.\n' +
	'export const RAPIER_PAINT_BRUSHES = (() => {\n' +
	'const keysets = ' + JSON.stringify(keysets) + ', settings = ' + JSON.stringify(settings) + ';\n' +
	'return Object.freeze(' + JSON.stringify(packed) + '.map(row => {\n' +
	'\tconst [keys, ...ids] = row.myb.settings;\n' +
	'\trow.myb.settings = Object.fromEntries(ids.map((id, i) => [keysets[keys][i], JSON.parse(JSON.stringify(settings[id]))]));\n' +
	'\treturn Object.freeze(row);\n}));\n})();\n' +
	'export function paintBrushById(id) { return RAPIER_PAINT_BRUSHES.find(row => row.id === id) || null; }\n';
await writeFile(resolve(root, 'draw/brushes.mjs'), out);
console.log(brushes.length + ' brushes, ' + settings.length + ' distinct settings, ' + keysets.length + ' key lists -> draw/brushes.mjs (' + out.length + ' chars)');
