// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import {COPIER_PRESETS, copierPreset} from './effects.mjs';
import {LIQUID_PRESETS, liquidPreset} from './liquid.mjs';
import {REFRACTION_PRESETS, refractionPreset} from './refraction.mjs';
import {importFonts} from './font.mjs';
import {WATER_PAPERS} from './water-data.mjs';
import {encode, close} from '../images/vendor/rapier-jxl/rapier.mjs';

export {close};

const POLYGONS = ['diamond', 'pentagon', 'hexagon', 'octagon', 'star'];
const BOXES = ['rect', 'cylinder', 'subroutine', 'asymmetric'];
const KINDS = ['ink', 'circle', 'ellipse', 'triangle', 'line', 'arrow', 'arc', 'parabola', 'text', 'paint', 'ornament', ...POLYGONS, ...BOXES];
const LINE = kind => kind === 'line' || kind === 'arrow';
const INK_NAMES = ['green', 'red', 'blue', 'gold', 'purple'];
const STROKE_LOOKS = ['spring', 'rope', 'tube', 'ray', 'light'];
function looks(kind, stroke) {
  const sketch = ['sketch', 'hatched'];
  if (stroke && !['ink', 'line', 'arrow'].includes(kind)) return [...new Set([...looks(kind, false), ...STROKE_LOOKS])];
  if (kind === 'circle') return ['ink', 'brush', ...sketch, 'sphere', 'wheel', 'pulley', 'wood', 'knot'];
  if (kind === 'ellipse') return ['ink', 'brush', ...sketch, 'sphere', 'lens', 'wood', 'knot'];
  if (kind === 'rect' || kind === 'triangle' || POLYGONS.includes(kind)) return ['ink', 'brush', ...sketch, 'wood', 'knot'];
  if (LINE(kind) || kind === 'ink') return ['ink', 'brush', ...sketch, ...STROKE_LOOKS];
  if (kind === 'arc' || kind === 'parabola') return ['ink', 'brush', ...sketch];
  return ['ink'];
}
const styles = kind => LINE(kind) ? ['plain', 'arrow', 'dimension'] : kind === 'ornament' ? ['outline', 'solid']
  : ['arc', 'parabola', 'ink', 'text', 'paint'].includes(kind) ? [] : ['outline', 'hatch', 'stipple', 'solid'];
const usualStyle = kind => kind === 'line' ? 'plain' : kind === 'arrow' ? 'arrow'
  : kind === 'circle' || kind === 'ellipse' || kind === 'triangle' || BOXES.includes(kind) || POLYGONS.includes(kind) ? 'outline' : null;

const WORDS = ['a', 'Ferry', 'κόσμος', '日本語の長い名前', 'مرحبا', 'שלום', '👨‍👩‍👧‍👦', '🇦🇺', 'é', '<svg>', '</metadata>', ']]>', '&amp;', '"quoted"', "it's",
  '<image data-rapier-paint="x" href="y"/>', 'id="rapier-ledger"', 'data:image/png;base64,AA', '--', '<!--', '$&', '\\', '%20', 'constructor', '__proto__', ' lead', 'trail ', 'tab\there'];
const ODD_IDS = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', '-', '_', '0', '1', 'x'.repeat(64), 'rapier-ledger', 'rapier-draw'];

function random(seed) {
  let state = (seed * 2654435761 + 1) >>> 0;
  const next = () => { state = state + 0x6d2b79f5 >>> 0; let t = state; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const r = {
    f: next,
    n: (low, high) => low + Math.floor(next() * (high - low + 1)),
    q: (low, high) => r.n(low * 4, high * 4) / 4,
    yes: (chance = .5) => next() < chance,
    of: list => list[Math.floor(next() * list.length)],
  };
  return r;
}

const color = r => '#' + r.n(0, 0xffffff).toString(16).padStart(6, '0');
const inkColor = r => r.yes(.4) ? r.of(INK_NAMES) : color(r);
const words = r => Array.from({length: r.yes(.05) ? r.n(20, 80) : r.n(1, 4)}, () => r.of(WORDS)).join(r.of([' ', ' ', '\n', '']));
const coordinate = r => r.yes(.06) ? r.of([-64000, -40000, 40000, 64000]) : r.yes(.15) ? r.q(-3000, 6000) : r.q(0, 1200);
const size = r => r.yes(.05) ? .25 : r.yes(.01) ? r.n(1500, 4000) : r.q(2, 400);

function crc(bytes) {
  let c = ~0;
  for (const b of bytes) { c ^= b; for (let k = 0; k < 8; k++) c = c >>> 1 ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(w, h, seed) {
  const r = random(seed), raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) for (let x = 0; x < w * 4; x++) raw[y * (1 + w * 4) + 1 + x] = r.n(0, 255);
  const chunk = (name, data) => { const body = Buffer.concat([Buffer.from(name), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8);
  return 'data:image/png;base64,' + Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}

export async function stock() {
  const pictures = [];
  for (const [w, h] of [[1, 1], [3, 7], [16, 12], [64, 48], [257, 3]]) pictures.push({w, h, url: png(w, h, w * 1000 + h)});
  for (const [w, h] of [[1, 1], [16, 12], [40, 64], [300, 200]]) {
    const data = new Uint8Array(w * h * 4), r = random(w + h * 7);
    for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? 255 - (i % 97) : r.n(0, 255);
    const {bytes} = await encode({width: w, height: h, data}, {fidelity: 'exact', effort: 2});
    pictures.push({w, h, url: 'data:image/jxl;base64,' + Buffer.from(bytes).toString('base64')});
  }
  const files = ['rapier-sans-mono', 'gothic-web'];
  const {readdirSync} = await import('node:fs');
  const root = new URL('../fonts/house/', import.meta.url), names = readdirSync(root).filter(n => n.endsWith('.woff2'));
  const {fonts} = await importFonts(names.slice(0, 3).map(name => ({name, bytes: new Uint8Array(readFileSync(new URL(name, root)))})));
  return {pictures, fonts, files};
}

function geometry(r, kind) {
  const cx = coordinate(r), cy = coordinate(r), turn = () => r.yes(.35) ? {rot: r.of([.25, -1.5, 3, 6, -6, .001])} : {};
  if (kind === 'circle') return {cx, cy, r: size(r), ...turn()};
  if (kind === 'ellipse') return {cx, cy, rx: size(r), ry: size(r), ...turn()};
  if (LINE(kind)) return {x1: cx, y1: cy, x2: r.yes(.05) ? cx : coordinate(r), y2: coordinate(r)};
  if (kind === 'arc') { const a0 = r.q(-6, 6); return {cx, cy, r: size(r), a0, a1: a0 + r.of([.25, 1.5, -1.5, 3, 6, -6])}; }
  if (kind === 'triangle' || kind === 'parabola') return {p: [[cx, cy], [cx + r.q(-200, 200), cy + r.q(20, 200)], [cx + r.q(20, 200), cy + r.q(-200, 200)]]};
  if (kind === 'text') return {cx, cy, ...(r.yes(.3) ? {w: r.q(20, 400)} : {}), ...turn()};
  const w = size(r), h = size(r);
  if (kind !== 'ornament' && r.yes(.15) && w < 4000 && h < 4000 && w >= 2 && h >= 2) return {p: [[cx, cy], [cx + w, cy + 1], [cx + w + 2, cy + h + 1], [cx + 2, cy + h]]};
  return {cx, cy, w, h, ...turn(), ...(kind === 'star' && r.yes() ? {...(r.yes() ? {points: 6} : {}), ...(r.yes() ? {inner: r.of([.15, .3, .75])} : {})} : {})};
}

export function drawing(seed, kit) {
  const r = random(seed), strokes = [], shapes = [], used = new Set(), groups = ['g1', 'g2', '__proto__'];
  const count = r.yes(.03) ? 0 : r.yes(.04) ? r.n(30, 80) : r.n(1, 9);
  let paints = 0;
  const stroke = () => {
    const x = coordinate(r), y = coordinate(r), pressure = r.yes(.3);
    strokes.push({pts: Array.from({length: r.yes(.05) ? r.n(100, 400) : r.n(2, 14)}, (_, i) => [x + i * r.q(-6, 6), y + r.q(-40, 40), i * 8, ...(pressure ? [r.n(0, 16) / 16] : [])])});
    return strokes.length - 1;
  };
  for (let at = 0; at < count; at++) {
    let kind = r.of(KINDS);
    if (kind === 'paint' && ++paints > 6) kind = 'rect';
    let id = r.yes(.12) ? r.of(ODD_IDS) : 'n' + at;
    if (used.has(id)) id = 'n' + at;
    used.add(id);
    const hasStroke = kind === 'ink' || !['text', 'paint', 'ornament'].includes(kind) && r.yes(.12);
    const shape = {id, recognized: kind};
    if (kind !== 'ink') shape.geom = geometry(r, kind);
    if (hasStroke) { shape.stroke = stroke(); if (kind !== 'ink' && r.yes()) shape.asDrawn = true; if (kind === 'ink') shape.asDrawn = true; }
    const look = r.yes(.45) ? r.of(looks(kind, hasStroke)) : 'ink';
    if (look !== 'ink') shape.brush = look;
    if (styles(kind).length && r.yes(.6)) shape.style = r.of(styles(kind));
    if (r.yes(.4)) shape.ink = inkColor(r);
    if (r.yes(.3)) shape.seed = r.of([0, 1, 4294967295, r.n(2, 1e6)]);
    if (look === 'brush' && hasStroke) for (const end of ['cutStart', 'cutEnd']) if (r.yes(.2)) shape[end] = true;
    if ((hasStroke || look === 'brush') && r.yes(.3)) shape.pen = r.of(['ink', 'writing', 'fine']);
    if (r.yes(.2)) shape.opacity = r.of([.05, .25, .5, .75]);
    if (r.yes(.2)) shape.nib = r.of([2, 3, 12, 24]);
    if (r.yes(.15)) shape.smooth = r.of([0, 50, 100]);
    if (r.yes(.25)) shape.group = r.of(groups);
    if (r.yes(.18)) shape.locked = true;
    if (r.yes(.2)) shape.hidden = true;
    if (r.yes(.15)) shape.dash = r.of(['dashed', 'dotted']);
    if (kind === 'rect' && r.yes(.15)) shape.corner = r.of([.1, .5]);
    if (kind === 'hexagon' && r.yes(.3)) shape.flat = true;
    const figure = ['circle', 'ellipse', 'triangle'].includes(kind) || BOXES.includes(kind) || POLYGONS.includes(kind);
    if (figure && r.yes(.15)) shape.authorStyle = {...(shape.style === 'solid' ? {fill: color(r)} : {}), stroke: color(r), ...(r.yes() ? {color: color(r)} : {})};
    const solid = shape.style === 'solid';
    if (r.yes(.25) && (figure && solid && !shape.asDrawn && look === 'ink' || kind === 'ornament' && solid && look === 'ink')) shape.border = inkColor(r);
    if (kind === 'ornament') {
      shape.ornament = {d: r.of(['M0 0l100 0 0 100z', 'M5 5c10 0 20 10 20 20l-20 0z']), w: r.n(1, 2000), h: r.n(1, 2000), ...(r.yes(.3) ? {layers: [{d: 'M10 10l50 0 0 50z', opacity: r.n(1, 254)}]} : {})};
    }
    if (kind === 'paint') {
      const picture = r.of(kit.pictures);
      shape.raster = picture.url;
      if (r.yes(.7)) shape.paint = {px: [picture.w, picture.h], scale: r.of([1, .5, 2, 16]),
        ...(r.yes(.5) ? {mode: 'water', paper: r.of(WATER_PAPERS).id} : {}), ...(r.yes(.2) ? {brush: 'classic/brush'} : {}),
        ...(r.yes(.2) ? {seed: r.n(0, 0x7fffffff)} : {}), ...(r.yes(.15) ? {group: id.length <= 64 ? id : 'g1'} : {})};
    }
    if (kind !== 'paint' && (kind === 'text' || r.yes(.3))) {
      shape.label = words(r);
      if (r.yes(.4)) shape.textSize = r.of([6, 14, 48, 512]);
      if (r.yes(.2)) shape.lineHeight = r.of([1, 1.5, 2.5]);
      if (r.yes(.2)) shape.letterSpacing = r.of([-.2, .1, .6]);
      if (r.yes(.2)) shape.wordSpacing = r.of([-.2, .5, 1]);
      if (r.yes(.2)) shape.labelWidth = r.of([6, 200, 65536]);
      if (r.yes(.15)) shape.labelPos = r.of([0, .25, 1]);
      if (r.yes(.2)) shape.labelAlign = r.of(kind === 'text' ? ['middle', 'end'] : ['start', 'end']);
      if (r.yes(.2)) shape.labelVAlign = r.of(['top', 'bottom']);
      if (r.yes(.2)) shape.textWrap = 'balance';
      for (const key of ['textBold', 'textItalic', 'textUnderline']) if (r.yes(.2)) shape[key] = true;
      if (r.yes(.15)) shape.textKern = false;
      if (r.yes(.15)) shape.textCase = r.of(['upper', 'lower', 'small']);
      if (r.yes(.15)) shape.textFigures = r.of(['oldstyle', 'lining', 'tabular']);
      if (r.yes(.4)) shape.textFont = r.of(['serif', 'mono', ...kit.fonts.map(f => f.id)]);
      if (kind === 'text' && r.yes(.2)) {
        shape.textEffect = r.of(['pressed', 'garden']);
        if (r.yes()) shape.textEffectSeed = r.of([0, 7, 2147483647]);
        if (r.yes()) shape.effectFlower = color(r);
        if (r.yes()) shape.effectStem = color(r);
      }
      if (!['text', 'line', 'arrow', 'arc', 'parabola', 'ink'].includes(kind) && r.yes(.25)) { shape.labelIn = true; if (r.yes()) shape.step = r.n(1, 99); }
    }
    if ((LINE(kind) || kind === 'triangle') && r.yes(.2)) shape.angle = true;
    if (LINE(kind)) {
      if (r.yes(.2)) shape.len = true;
      for (const key of ['headStart', 'headEnd']) if (r.yes(.3)) shape[key] = r.of(['none', 'arrow', 'triangle', 'dot', 'diamond', 'bar']);
      for (const key of ['trimStart', 'trimEnd']) if (r.yes(.15)) shape[key] = r.q(0, 20);
      if (r.yes(.3)) shape.route = r.of(['curved', 'elbow', 'auto']);
      if (r.yes(.2)) shape.bend = r.q(-80, 80);
      if (r.yes(.2)) shape.curveT = r.of([0, .25, 1]);
      if (r.yes(.2)) shape.elbow = r.of([0, .25, 1]);
    }
    if (kind === 'ink' && r.yes(.15)) { shape.cut = true; if (r.yes()) shape.cutWidth = r.of([.25, 4, 64]); }
    if (LINE(kind) && r.yes(.1)) shape.cutWidth = r.of([1, 64]);
    shapes.push(shape);
  }
  for (const shape of shapes) if (LINE(shape.recognized) && r.yes(.2)) {
    const others = shapes.filter(s => s !== shape && !LINE(s.recognized) && !['ink', 'arc', 'parabola'].includes(s.recognized) && !s.asDrawn && Math.abs(s.geom.cx ?? s.geom.p[0][0]) < 30000 && Math.abs(s.geom.cy ?? s.geom.p[0][1]) < 30000);
    if (others.length) shape.bind = {[r.of(['start', 'end'])]: {to: r.of(others).id, ax: r.of([0, .5, 1]), ay: r.of([0, .5, 1])}};
  }
  for (const shape of shapes) if (shape.group && shapes.filter(s => s.group === shape.group).length < 2) delete shape.group;
  const recipe = {version: 1, canvas: {w: r.of([1, 320, 1200, 65536]), h: r.of([1, 240, 900, 65536])}, strokes, shapes};
  if (r.yes(.5)) recipe.tool = r.of(['select', 'brush', 'pen', 'paint', 'water', 'shape', 'text', 'erase', 'effects']);
  if (r.yes(.2)) recipe.smooth = r.of([0, 50, 100]);
  if (r.yes(.2)) recipe.nib = r.of([2, 24]);
  if (r.yes(.15)) recipe.light = r.of([-2, 0, 1.5]);
  if (r.yes(.15)) recipe.angle = r.n(1, 359);
  if (r.yes(.3)) recipe.paper = r.of(['white', 'black']);
  if (r.yes(.25)) recipe.background = background(r);
  if (r.yes(.1)) { const one = background(r); recipe.backgrounds = {[one.kind]: one}; }
  if (r.yes(.15)) recipe.frame = {x: r.n(-200, 200), y: r.n(-200, 200), w: r.n(1, 2000), h: r.n(1, 2000)};
  if (r.yes(.1)) recipe.crop = false;
  if (r.yes(.08)) {
    const kind = r.of(['copier', 'liquid']);
    recipe.effect = kind === 'copier' ? copierPreset(r.of(COPIER_PRESETS).id, r.n(1, 9999)) : liquidPreset(r.of(LIQUID_PRESETS).id, r.n(1, 9999));
  }
  const fonts = kit.fonts.filter(font => shapes.some(shape => shape.textFont === font.id));
  if (fonts.length) recipe.fonts = fonts;
  return recipe;
}

function background(r) {
  const stops = () => [{at: 0, color: color(r)}, {at: 1, color: color(r), ...(r.yes(.3) ? {ease: 'smooth'} : {})}];
  const u = () => r.of([0, .25, .5, 1]);
  return r.of([
    () => ({kind: 'solid', color: color(r)}),
    () => ({kind: 'linear', x1: 0, y1: u(), x2: 1, y2: u(), stops: stops()}),
    () => ({kind: 'radial', cx: u(), cy: u(), r: r.of([.25, 3]), stops: stops()}),
    () => ({kind: 'freeform', points: [{x: u(), y: u(), color: color(r), spread: .25}], ...(r.yes() ? {base: color(r)} : {})}),
    () => ({kind: 'wave', x1: 0, y1: 0, x2: 1, y2: 1, flow: u(), size: u(), seed: r.n(0, 9999), stops: stops()}),
    () => ({kind: 'rays', glow: u(), form: r.of(['fan', 'hourglass', 'perspective']), count: r.n(3, 64), cx: u(), cy: u(), spread: u(), curve: u(), stops: stops()}),
    () => ({kind: 'aurora', seed: r.n(0, 9999), curtains: r.n(1, 6), height: u(), sway: u(), rays: u(), stars: u(), glow: u(), stops: stops()}),
    () => ({kind: 'texture', texture: r.of(['weave', 'linen', 'dots', 'lines', 'grid', 'grain']), scale: .25, strength: u(), seed: r.n(0, 9999), ...(r.yes() ? {color: color(r)} : {})}),
    () => ({kind: 'paper', paper: r.of(WATER_PAPERS).id, strength: u()}),
  ])();
}

const usual = (key, value, shape) => (key === 'stroke' || key === 'geom' && shape.recognized === 'ink') && value === null || key === 'brush' && value === 'ink' || key === 'asDrawn' && value === false ||
  key === 'style' && value === usualStyle(shape.recognized);
const same = (a, b) => {
  if (Object.is(a, b) || a === 0 && b === 0) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && same(a[k], b[k]));
};

export function judge(drawn, back) {
  const wrong = [];
  if (!back) return ['nothing came back'];
  const ids = drawn.shapes.map(s => s.id), got = back.shapes.map(s => s.id);
  if (!same(ids, got)) return ['shapes: drawn ' + ids.join() + ' back ' + got.join()];
  drawn.shapes.forEach((shape, at) => {
    const read = back.shapes[at], name = shape.recognized + ' ' + shape.id + ': ';
    for (const [key, value] of Object.entries(shape)) {
      if ((key === 'geom' || key === 'stroke') && shape.bind) continue;
      if (key === 'stroke') {
        const pts = back.strokes[read.stroke]?.pts, mine = drawn.strokes[value].pts.map(p => [p[0], p[1], p[2] || 0, ...p.slice(3)]);
        if (!same(mine, pts && Array.from(pts, p => Array.from(p)))) wrong.push(name + 'stroke points');
        continue;
      }
      if (!same(value, read[key])) wrong.push(name + key + ' drawn ' + JSON.stringify(value)?.slice(0, 80) + ' back ' + JSON.stringify(read[key])?.slice(0, 80));
    }
    for (const [key, value] of Object.entries(read)) if (value !== undefined && !(key in shape) && !usual(key, value, shape)) wrong.push(name + 'came back with ' + key + ' ' + JSON.stringify(value)?.slice(0, 80));
  });
  for (const key of ['canvas', 'tool', 'smooth', 'nib', 'angle', 'paper', 'background', 'backgrounds', 'frame', 'crop', 'effect']) {
    if (drawn[key] === undefined && back[key] === undefined) continue;
    if (!same(drawn[key], back[key])) wrong.push(key + ' drawn ' + JSON.stringify(drawn[key])?.slice(0, 120) + ' back ' + JSON.stringify(back[key])?.slice(0, 120));
  }
  if (drawn.light !== undefined && drawn.light !== back.light) wrong.push('light');
  const fonts = list => (list || []).map(f => [f.id, f.data?.length]).sort();
  if (!same(fonts(drawn.fonts), fonts(back.fonts))) wrong.push('fonts drawn ' + JSON.stringify(fonts(drawn.fonts)) + ' back ' + JSON.stringify(fonts(back.fonts)));
  return wrong;
}
