// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {paper, wetBytes, createWetState, deposit, step, settle, createBrushStore, loadBrush, holdAmount, brushTotals, MAX_XFER_QUANTITY} from '../draw/paper.mjs';
import {rgbToSpectral, spectralToRgb} from '../draw/paint.mjs';
import {rng} from './witnesses/_proving-ground.mjs';

export const PAPER_VECTORS = JSON.parse(readFileSync(new URL('./vectors/paper-a4.json', import.meta.url)));
const absTol = PAPER_VECTORS.massAbsoluteTolerance, relTol = PAPER_VECTORS.massRelativeTolerance;
const sum = values => values.reduce((a, b) => a + b, 0);
const near = (value, wanted, label) => assert.ok(Number.isFinite(value) && Math.abs(value - wanted) <= absTol + relTol * Math.abs(wanted), `${label}: ${value} != ${wanted}`);

export function paperState({seed = PAPER_VECTORS.seeds[0], width = 49, height = 49, tooth = 0,
  absorbency = 0.5, granulation = 0, dryingTime = 1600, edgeDarkening = 1, backrun = 1} = {}) {
  const pixels = new Float32Array(width * height * 4);
  return createWetState(paper(seed, width, height, {tooth, absorbency}), {
    pixels, maxBytes: wetBytes(width, height), toSpectral: rgbToSpectral, fromSpectral: spectralToRgb,
    granulation, dryingTime, edgeDarkening, backrun
  });
}

export function diskDab(state, {cx, cy, radius, water = .8, pigment = .4, opaque = .6, color = [.08, .22, .55]} = {}) {
  const width = state.paper.width, height = state.paper.height, mask = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (Math.hypot(x - cx, y - cy) <= radius) mask[y * width + x] = 1;
  return {x0: 0, y0: 0, w: width, h: height, mask, water, pigment, opaque, r: color[0], g: color[1], b: color[2]};
}

export function advancePaper(state, duration) {
  for (let remaining = duration; remaining > 0;) {
    const dt = Math.min(PAPER_VECTORS.maxFuzzDtMs, remaining); step(state, dt); remaining -= dt;
  }
  settle(state);
  return state;
}

function snapshot(state) {
  const visit = value => ArrayBuffer.isView(value) ? {type: value.constructor.name, bytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex')}
    : Array.isArray(value) ? value.map(visit) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().filter(key => typeof value[key] !== 'function').map(key => [key, visit(value[key])])) : value;
  return JSON.stringify(visit(state));
}

function pigmentTotals(state) {
  const bands = Array(10).fill(0);
  for (let i = 0; i < state.suspended.length; i++) bands[i % 10] += state.suspended[i] + state.settled[i];
  return {amount: sum(state.amount) + sum(state.settledAmount), bands};
}

function assertMass(state, before, label) {
  const after = pigmentTotals(state);
  near(after.amount, before.amount, label + ' amount');
  after.bands.forEach((value, band) => near(value, before.bands[band], label + ' spectral log mass ' + band));
  return Math.abs(after.amount - before.amount) / Math.max(1, before.amount);
}

function assertFinite(state, label) {
  for (const [key, values] of Object.entries(state)) if (ArrayBuffer.isView(values)) {
    for (let i = 0; i < values.length; i++) {
      assert.ok(Number.isFinite(values[i]), `${label}: nonfinite ${key}[${i}]`);
      if (['w', 'amount', 'settledAmount', 'clock'].includes(key)) assert.ok(values[i] >= 0, `${label}: negative ${key}[${i}]`);
    }
  }
  for (let p = 0; p < state.pixels.length; p += 4) {
    const alpha = state.pixels[p + 3];
    assert.ok(alpha >= 0 && alpha <= 1, `${label}: alpha outside [0,1]`);
    for (let c = 0; c < 3; c++) assert.ok(state.pixels[p + c] >= -1e-7 && state.pixels[p + c] <= alpha + 1e-7, `${label}: channel is not bounded premultiplied light`);
  }
}

export function paperDarkness(state) {
  const out = new Float64Array(state.paper.width * state.paper.height), pixels = state.pixels;
  for (let i = 0; i < out.length; i++) {
    const p = i * 4, alpha = pixels[p + 3];
    out[i] = alpha - (.2126 * pixels[p] + .7152 * pixels[p + 1] + .0722 * pixels[p + 2]);
  }
  return out;
}

export function pearson(a, b) {
  const aa = sum(a) / a.length, bb = sum(b) / b.length;
  let numerator = 0, av = 0, bv = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] - aa, y = b[i] - bb; numerator += x * y; av += x * x; bv += y * y; }
  return av && bv ? numerator / Math.sqrt(av * bv) : 0;
}

function radialMean(values, width, cx, cy, min, max) {
  let total = 0, count = 0;
  for (let i = 0; i < values.length; i++) { const d = Math.hypot(i % width - cx, Math.floor(i / width) - cy); if (d >= min && d <= max) { total += values[i]; count++; } }
  assert.ok(count, 'radial measurement has samples'); return total / count;
}

export function washEffect(edgeDarkening = 1, capture = null) {
  const v = PAPER_VECTORS.wash, state = paperState({...v, edgeDarkening});
  deposit(state, diskDab(state, v)); const before = pigmentTotals(state);
  advancePaper(state, v.duration); assertMass(state, before, 'wash');
  assert.ok(sum(state.w) <= 1e-4, `wash remains wet at ${v.duration}ms: ${sum(state.w)}`);
  const values = paperDarkness(state), rim = radialMean(values, v.width, v.cx, v.cy, v.rimMinRadius, v.radius), centre = radialMean(values, v.width, v.cx, v.cy, 0, v.centreMaxRadius);
  if (capture) capture(state);
  return {rim, centre, ratio: rim / centre};
}

export function granulationEffect(granulation = 1, capture = null) {
  const v = PAPER_VECTORS.granulation, state = paperState({...v, granulation, edgeDarkening: 0});
  deposit(state, {x0: 0, y0: 0, w: v.width, h: v.height, mask: new Float32Array(v.width * v.height).fill(1), water: v.water, pigment: v.pigment, opaque: v.opaque, r: .08, g: .22, b: .55});
  const before = pigmentTotals(state); advancePaper(state, v.duration); assertMass(state, before, 'granulation');
  const darkness = paperDarkness(state), heights = state.paper.heightField, valleys = [], values = [];
  for (let y = v.inset; y < v.height - v.inset; y++) for (let x = v.inset; x < v.width - v.inset; x++) { const i = y * v.width + x; valleys.push(-heights[i]); values.push(darkness[i]); }
  if (capture) capture(state);
  return {correlation: pearson(valleys, values), minimum: Math.min(...values), maximum: Math.max(...values)};
}

export function backrunEffect(backrun = 1, capture = null) {
  const v = PAPER_VECTORS.backrun, state = paperState({...v, backrun, edgeDarkening: 0});
  deposit(state, diskDab(state, v)); advancePaper(state, v.preDryMs);
  deposit(state, diskDab(state, {cx: v.freshCx, cy: v.freshCy, radius: v.freshRadius, water: v.freshWater, pigment: 0, opaque: 1}));
  const before = pigmentTotals(state); advancePaper(state, v.postDryMs); assertMass(state, before, 'backrun');
  const values = paperDarkness(state), ring = radialMean(values, v.width, v.freshCx, v.freshCy, v.freshRadius - 2, v.freshRadius + 1), centre = radialMean(values, v.width, v.freshCx, v.freshCy, 0, 3);
  if (capture) capture(state);
  return {ring, centre, contrast: ring - centre};
}

function fuzzCase(vector) {
  const {seed, size, tooth, water, pigment, dryingTime, dts} = vector, state = paperState({seed, width: size, height: size, tooth, dryingTime, granulation: .8});
  const dab = diskDab(state, {cx: size / 2 - 1, cy: size / 2, radius: size / 3, water, pigment, color: vector.color});
  deposit(state, dab); deposit(state, {...dab, r: .55, g: .08, b: .15, water: water * .25, pigment: pigment * .3});
  const before = pigmentTotals(state); let maxMassError = 0;
  let previousWater = sum(state.w);
  for (let i = 0; i < dts.length; i++) {
    step(state, dts[i]); assertFinite(state, 'fuzz ' + i); maxMassError = Math.max(maxMassError, assertMass(state, before, 'fuzz ' + i));
    const waterNow = sum(state.w); assert.ok(waterNow <= previousWater + absTol + relTol * previousWater, 'evaporation and transport create no water'); previousWater = waterNow;
  }
  near(state.elapsed, sum(dts), 'every dt is consumed');
  settle(state); assertFinite(state, 'fuzz composed'); assertMass(state, before, 'fuzz composed');
  settle(state, {finish: true}); assertFinite(state, 'fuzz finished'); assertMass(state, before, 'fuzz finished');
  assert.equal(sum(state.amount), 0, 'finish has no suspended amount'); assert.equal(sum(state.w), 0, 'finish has no water');
  const rendered = snapshot(state); settle(state, {finish: true}); assert.equal(snapshot(state), rendered, 'settlement is idempotent');
  return {state, maxMassError};
}

function shrinkFailure(vector) {
  let shrunk = structuredClone(vector), attempts = 0;
  const fails = candidate => { attempts++; try { fuzzCase(candidate); return false; } catch { return true; } };
  for (let chunk = Math.max(1, Math.floor(shrunk.dts.length / 2)); chunk >= 1; chunk = Math.floor(chunk / 2)) {
    for (let i = 0; i < shrunk.dts.length;) { const candidate = {...shrunk, dts: shrunk.dts.slice(0, i).concat(shrunk.dts.slice(i + chunk))}; if (fails(candidate)) shrunk = candidate; else i += chunk; }
  }
  for (const key of ['tooth', 'water', 'pigment']) for (const value of [0, .01, shrunk[key] / 2]) if (value < shrunk[key]) { const candidate = {...shrunk, [key]: value}; if (fails(candidate)) shrunk = candidate; }
  return {shrunk, attempts};
}

export function paperDeterminismDigest() {
  const result = [];
  for (const seed of PAPER_VECTORS.seeds) {
    const vector = {seed, size: 11, tooth: .7, water: 1.7, pigment: .6, dryingTime: 640, dts: [0, .125, 1, 8, 15.75, 32, 3, 24, 8, 32, 32]};
    result.push(snapshot(fuzzCase(vector).state));
  }
  for (const effect of [washEffect, granulationEffect, backrunEffect]) for (const setting of [0, 1]) effect(setting, state => result.push(snapshot(state)));
  return createHash('sha256').update(result.join('\n')).digest('hex');
}

export async function checkPaper() {
  let checks = 0, fuzzCases = 0, maxMassRelativeError = 0;
  const first = paper(PAPER_VECTORS.seeds[0], 17, 13, {tooth: .8}), again = paper(PAPER_VECTORS.seeds[0], 17, 13, {tooth: .8}), other = paper(PAPER_VECTORS.seeds[0] + 1, 17, 13, {tooth: .8});
  assert.equal(snapshot(first), snapshot(again), 'same seed makes exactly the same paper');
  assert.notEqual(snapshot(first), snapshot(other), 'different seed makes a different paper'); checks += 2;

  const dry = paperState({width: 7, height: 7}), beforeDry = snapshot(dry), dryDab = diskDab(dry, {cx: 3, cy: 3, radius: 2, water: 0});
  assert.equal(deposit(dry, dryDab), false); assert.equal(snapshot(dry), beforeDry, 'dry dab mutates no fields');
  const absent = {...dryDab}; delete absent.water; delete absent.pigment;
  assert.equal(deposit(dry, absent), false); assert.equal(snapshot(dry), beforeDry, 'absent wet settings mutate no fields'); checks += 4;

  const target = new Float32Array(7 * 7 * 4).fill(.25), beforeBudget = Buffer.from(target.buffer).toString('hex');
  assert.throws(() => createWetState(paper(7, 7, 7), {pixels: target, maxBytes: wetBytes(7, 7) - 1, toSpectral: rgbToSpectral, fromSpectral: spectralToRgb}), error => error.code === 'PAINT_WET_BUDGET');
  assert.equal(Buffer.from(target.buffer).toString('hex'), beforeBudget, 'budget refusal precedes any pixel mutation');
  assert.throws(() => createWetState(paper(7, 7, 7), {pixels: target, maxBytes: wetBytes(7, 7) + 9, reservedBytes: 10, toSpectral: rgbToSpectral, fromSpectral: spectralToRgb}), error => error.code === 'PAINT_WET_BUDGET'); checks += 3;
  const countedBuffers = new Set([dry.pixels.buffer]); let ownedBytes = 0;
  const countOwned = object => { for (const value of Object.values(object)) {
    if (ArrayBuffer.isView(value) && !countedBuffers.has(value.buffer)) { countedBuffers.add(value.buffer); ownedBytes += value.byteLength; }
    else if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) countOwned(value);
  } };
  countOwned(dry); assert.equal(ownedBytes, wetBytes(7, 7), 'declared wet budget accounts for every owned typed array exactly once'); checks++;

  const clock = paperState({width: 7, height: 7}); deposit(clock, diskDab(clock, {cx: 3, cy: 3, radius: 2}));
  for (const dt of [NaN, Infinity, -1]) { const before = snapshot(clock); assert.throws(() => step(clock, dt)); assert.equal(snapshot(clock), before, 'invalid dt refused atomically'); checks++; }
  const beforeZero = snapshot(clock); step(clock, 0); assert.equal(snapshot(clock), beforeZero, 'zero time is an exact no-op'); checks++;
  const together = paperState({width: 7, height: 7}), partitioned = paperState({width: 7, height: 7});
  for (const state of [together, partitioned]) deposit(state, diskDab(state, {cx: 3, cy: 3, radius: 2}));
  step(together, 32); for (let i = 0; i < 4; i++) step(partitioned, 8);
  assert.equal(snapshot(together), snapshot(partitioned), '32ms consumes four 8ms steps, without a dropped tail'); checks++;
  step(together, PAPER_VECTORS.maxHeldTickDtMs + .125);
  for (let remaining = PAPER_VECTORS.maxHeldTickDtMs + .125; remaining > 0;) { const dt = Math.min(8, remaining); step(partitioned, dt); remaining -= dt; }
  assert.equal(snapshot(together), snapshot(partitioned), '500ms plus fractional tail consumes every matched substep'); checks++;

  const f = PAPER_VECTORS.footprintRegression, padded = paperState(f), tight = paperState(f), fullDab = diskDab(padded, f);
  const side = f.radius * 2 + 1, x0 = f.cx - f.radius, y0 = f.cy - f.radius, tightMask = new Float32Array(side * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) tightMask[y * side + x] = fullDab.mask[(y0 + y) * f.width + x0 + x];
  deposit(padded, fullDab); deposit(tight, {...fullDab, x0, y0, w: side, h: side, mask: tightMask});
  for (const dt of f.dts) {
    for (const state of [padded, tight]) { step(state, dt); settle(state); }
    for (const key of ['w', 'suspended', 'settled', 'amount', 'settledAmount', 'clock', 'vx', 'vy', 'pixels']) assert.deepEqual(tight[key], padded[key], `mask padding cannot change ${key} after ${dt}ms`);
  }
  checks++;
  const c = PAPER_VECTORS.dryFrontRegression, front = paperState(c);
  deposit(front, diskDab(front, {cx: c.oldX, cy: c.oldY, radius: .1, water: .25, pigment: .4, opaque: .7}));
  advancePaper(front, c.preDryMs); settle(front, {finish: true});
  assert.ok(front.clock[c.oldY * c.width + c.oldX] > 0, 'old dry pigment has positive age');
  deposit(front, diskDab(front, {cx: c.freshX, cy: c.freshY, radius: .1, water: 1, pigment: 0, opaque: .7}));
  for (const dt of c.dts) { step(front, dt); assertFinite(front, 'fresh front into dry pigment'); }
  checks++;
  const m = PAPER_VECTORS.clockMixRegression, mixedClock = paperState({...m, edgeDarkening: 0}), point = {y0: 0, w: 1, h: 1, mask: new Float32Array([1]), opaque: 1, r: .1, g: .2, b: .3};
  deposit(mixedClock, {...point, x0: 1, water: 1, pigment: .4}); step(mixedClock, m.preDryMs); settle(mixedClock, {finish: true});
  assert.ok(mixedClock.clock[1] > 0); deposit(mixedClock, {...point, x0: 0, water: m.freshWater, pigment: 0}); step(mixedClock, m.dt);
  assert.deepEqual([...mixedClock.clock], [m.dt, m.dt], 'fresh water has exactly zero age before the tick ages it'); checks++;

  {
    const off = paperState({width: 9, height: 9}), on = paperState({width: 9, height: 9});
    const dab = diskDab(off, {cx: 4, cy: 4, radius: 3});
    deposit(off, dab);
    const logs = new Float32Array(10); rgbToSpectral(.2, .3, .8, logs); for (let k = 0; k < 10; k++) logs[k] = Math.log(logs[k]);
    const store = createBrushStore(); loadBrush(store, {mass: 4, logs});
    deposit(on, {...dab, brush: store, hold: 0, velocity: 1});
    assert.equal(snapshot(on), snapshot(off), 'hold 0 ignores the store');
    assert.equal(brushTotals(store).amount, 4, 'hold 0 does not spend the store'); checks += 2;
  }
  {
    const s = paperState({width: 11, height: 11});
    const logs = new Float32Array(10); rgbToSpectral(.08, .22, .55, logs); for (let k = 0; k < 10; k++) logs[k] = Math.log(logs[k]);
    const store = createBrushStore(); loadBrush(store, {mass: 8, logs});
    const before = pigmentTotals(s).amount + brushTotals(store).amount;
    deposit(s, {...diskDab(s, {cx: 5, cy: 5, radius: 4}), brush: store, hold: .8, velocity: 1});
    const after = pigmentTotals(s).amount + brushTotals(store).amount;
    near(after, before, 'hold transfer conserves canvas+brush');
    assert.ok(pigmentTotals(s).amount > 0, 'a moving loaded brush lays pigment');
    assert.ok(brushTotals(store).amount < 8, 'a moving loaded brush depletes'); checks += 3;
  }
  {
    const s = paperState({width: 9, height: 9});
    const logs = new Float32Array(10); rgbToSpectral(.2, .2, .2, logs); for (let k = 0; k < 10; k++) logs[k] = Math.log(logs[k]);
    const store = createBrushStore(); loadBrush(store, {mass: 4, logs});
    deposit(s, {...diskDab(s, {cx: 4, cy: 4, radius: 3}), brush: store, hold: 1, velocity: 0});
    assert.equal(brushTotals(store).amount, 4, 'held brush does not ooze');
    assert.equal(pigmentTotals(s).amount, 0, 'held brush lays no pigment'); checks += 2;
  }
  {
    assert.equal(holdAmount(.5, .5, 1, 1), 0, 'equal-paint cutoff is zero at equality');
    assert.equal(holdAmount(1, 0, 0, 1), 0, 'velocity cutoff is zero when held');
    const moving = holdAmount(1, 0, 1, 1);
    assert.ok(moving > 0 && moving <= MAX_XFER_QUANTITY, 'moving loaded brush transfers, clamped');
    const slow = holdAmount(.02, 0, .25, 1), fast = holdAmount(.02, 0, 1, 1);
    assert.ok(slow > 0 && slow < fast, 'velocity smoothstep is partial between 0.2 and 0.3'); checks += 4;
  }
  {
    const s = paperState({width: 9, height: 9});
    deposit(s, diskDab(s, {cx: 4, cy: 4, radius: 3, pigment: .8, water: .8}));
    const store = createBrushStore();
    const before = pigmentTotals(s).amount + brushTotals(store).amount;
    deposit(s, {...diskDab(s, {cx: 4, cy: 4, radius: 3, pigment: 0, water: .2}), brush: store, hold: 1, velocity: 1});
    near(pigmentTotals(s).amount + brushTotals(store).amount, before, 'pickup conserves canvas+brush');
    assert.ok(brushTotals(store).amount > 0, 'an empty brush picks colour up'); checks += 2;
  }

  for (const seed of PAPER_VECTORS.seeds) {
    const random = rng(seed);
    for (let index = 0; index < PAPER_VECTORS.fuzzCasesPerSeed; index++) {
      const vector = {seed: random.int(0, 0xffffffff), size: random.int(5, 12), tooth: random(), water: random() * 4, pigment: random() * 4, color: index === 0 ? [1, 1, 1] : index === 1 ? [0, 0, 0] : [random(), random(), random()], dryingTime: random.int(160, 1600), dts: [PAPER_VECTORS.maxHeldTickDtMs, .125, ...Array.from({length: 30}, () => random() * PAPER_VECTORS.maxFuzzDtMs)]};
      try { const result = fuzzCase(vector); maxMassRelativeError = Math.max(maxMassRelativeError, result.maxMassError); }
      catch (error) { throw new Error(JSON.stringify({law: 'paper conservative stable fuzz', seed, index, vector, ...shrinkFailure(vector)}), {cause: error}); }
      fuzzCases++;
    }
  }
  checks += fuzzCases;
  const effects = {wash: {enabled: washEffect(), control: washEffect(0)}, granulation: {enabled: granulationEffect(), control: granulationEffect(0)}, backrun: {enabled: backrunEffect(), control: backrunEffect(0)}};
  console.table(Object.entries(effects).map(([effect, value]) => ({effect, enabled: JSON.stringify(value.enabled), control: JSON.stringify(value.control)})));
  const w = effects.wash, g = effects.granulation, b = effects.backrun;
  assert.ok(w.enabled.ratio > PAPER_VECTORS.wash.minimumRimCentreRatio, 'wash dry rim is darker than the centre');
  assert.ok(w.enabled.ratio - w.control.ratio > PAPER_VECTORS.wash.minimumOverControlRatio, 'edge darkening differs from its disabled control');
  assert.ok(g.enabled.correlation >= PAPER_VECTORS.granulation.minimumValleyCorrelation, 'granules follow tooth valleys');
  assert.ok(g.enabled.correlation - g.control.correlation >= PAPER_VECTORS.granulation.minimumOverControlCorrelation, 'granulation differs from its disabled control');
  assert.ok(b.enabled.contrast >= PAPER_VECTORS.backrun.minimumRingCentreContrast, 'fresh water creates a darker ring than its centre');
  assert.ok(b.enabled.contrast - b.control.contrast >= PAPER_VECTORS.backrun.minimumOverControlContrast, 'backrun differs from its disabled control'); checks += 6;
  {
    const {paperTile, paperTileRequest, PAPER_TILE_VERSION} = await import('../draw/paper-field.mjs'), {createHash} = await import('node:crypto');
    const tile = await paperTile('cold-press', {density: .25, strength: 1});
    assert.equal(PAPER_TILE_VERSION + ':' + createHash('sha256').update(tile.rgb).update(tile.paper).digest('hex'), 'paper-tile-1:80995a6dcff0b43ed59f54b21051d49bfa0066c385b3f1f867cd46f34153763c', 'the paper field changed: bump PAPER_TILE_VERSION and this line'); checks++;
    const kept = new Map(), store = {get: async key => kept.get(key) ?? null, set: async (key, value) => { kept.set(key, value); }};
    let made = 0; const render = async (id, options) => { made++; return paperTile(id, options); };
    const first = await paperTileRequest('kraft', {density: .25, strength: 1, render, store});
    assert.equal(made, 1); assert.equal(kept.size, 1, 'a made sheet is kept');
    const again = await paperTileRequest('kraft', {density: .25, strength: .5, render, store}), later = await paperTileRequest('kraft', {density: .25, strength: 1, render: async () => { throw new Error('field made again'); }, store});
    assert.equal(later.url, first.url, 'a kept sheet is the same image'); assert.ok(again.url !== first.url); checks += 3;
  }
  const digest = paperDeterminismDigest(); assert.equal(paperDeterminismDigest(), digest, 'same process repeat produces exact bytes'); checks++;
  const script = fileURLToPath(import.meta.url), candidates = [process.env.RAPIER_NODE22, /^v22\./.test(process.version) ? process.execPath : null].filter(Boolean);
  const node22 = candidates.find(existsSync), crossNode = [];
  for (const executable of new Set([node22, process.env.RAPIER_NODE24 || 'node'].filter(Boolean))) {
    const run = spawnSync(executable, [script, '--digest'], {encoding: 'utf8'});
    if (run.error?.code === 'ENOENT') continue;
    assert.equal(run.status, 0, run.stderr); const child = JSON.parse(run.stdout.trim());
    assert.equal(child.sha256, digest, 'independent Node process produces the same complete state bytes'); crossNode.push(child); checks++;
  }
  const versions = new Set([process.version, ...crossNode.map(row => row.node)].map(value => Number(/^v(\d+)/.exec(value)[1])));
  return {checks, fuzzCases, seeds: PAPER_VECTORS.seeds, maxMassRelativeError, effects, deterministicState: {node: process.version, sha256: digest}, crossNode,
    crossNodeLimit: versions.has(22) && versions.has(24) ? null : 'Both Node 22 and 24 are required; set RAPIER_NODE22 and RAPIER_NODE24 to their absolute paths before claiming cross-version proof'};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.includes('--digest')) console.log(JSON.stringify({node: process.version, sha256: paperDeterminismDigest()}));
  else { const result = await checkPaper(); console.log(JSON.stringify(result)); console.log(`${result.checks} passed, 0 failed`); }
}
