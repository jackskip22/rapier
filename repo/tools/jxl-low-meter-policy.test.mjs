// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';

const meter = process.env.JXL_LOOK === 'meter';
globalThis.__RAPIER_JXL_S2_LOOK__ = !meter;
const {lookReference, lookReferenceLinear, lookWhole, prepareLook, over, overFrom} = await import('../images/jxl/photo-look.mjs');
const {finitePlanes} = await import('../images/jxl/ssimulacra2-input.mjs');
const {linearFromTransform} = await import('../images/jxl/color-bytes.mjs');
const {P3_TRANSFORM} = await import('../images/jxl/color-transform.mjs');
const {worstRegionFloor, LAND_KEEP, singleGroup, subSixScale, smallPicture} = await import('../images/jxl/photo-quality-table.mjs');
const {wholePhotoTarget} = await import('../images/jxl/photo-whole-policy.mjs');
const {lookMetadata} = await import('../images/jxl/look-table.mjs');
const {bespokeLookMeasure: lookMeasure} = await import('../images/jxl/photo-look-bespoke.mjs');
const {complete} = await import('../images/jxl/bits.mjs');
const {photoXYBSteps} = await import('../images/jxl/photo-xyb.mjs');
const {prepareKernels} = await import('../images/jxl/kernels.mjs');
const {prepareRebuildKernels} = await import('../images/jxl/rebuild-kernels.mjs');
const {rebuildPicture} = await import('../images/jxl/photo-rebuild.mjs');

const SMALL_OFF = {smallPictures: () => false, singleGroup, subSixScale, smallPicture, smallLanding: () => false,
  wholePhotoTarget, journaling: () => false, stage: (_name, run) => run()};
function locals(file, names, given) {
  const bindings = {...SMALL_OFF, ...given};
  const source = readFileSync(new URL('../images/jxl/v7/' + file, import.meta.url), 'utf8');
  const ast = acorn.parse(source, {sourceType: 'module', ecmaVersion: 'latest'}), declarations = new Map();
  for (const entry of ast.body) {
    const node = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry;
    if (node?.type === 'FunctionDeclaration') declarations.set(node.id.name, source.slice(node.start, node.end));
    if (node?.type === 'VariableDeclaration') for (const value of node.declarations)
      if (value.id.type === 'Identifier') declarations.set(value.id.name, 'const ' + source.slice(value.start, value.end) + ';');
  }
  const body = names.map(name => { assert.ok(declarations.has(name), 'private declaration ' + name); return declarations.get(name); }).join('\n');
  return new Function(...Object.keys(bindings), '"use strict";\n' + body + '\nreturn {' + names.join(',') + '};')(...Object.values(bindings));
}

const actual = locals('ordinary-still-window.mjs', ['refOf', 'windowLook'], {
  lookReference, lookReferenceLinear, finitePlanes, linearFromTransform, P3_TRANSFORM,
  rebuildPicture: image => ({linear: image.planes}), rebuildShown: image => ({rgba: image.rgba}),
});
await prepareLook();

function pixels(width = 16, height = 16) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    data[i] = 40 + (x * 7 + y * 3) % 160;
    data[i + 1] = 50 + (x * 3 + y * 5) % 140;
    data[i + 2] = 60 + (x * 5 + y * 7) % 120;
    data[i + 3] = 255;
  }
  return data;
}

function wideWorld({large = false, noProbes = false, failReference = 0, failImage = false, cancel = false, target = 80, altered = false, improve = false} = {}) {
  const tile = {pixels: pixels(), x: 0, y: 0, width: 16, height: 16}, hard = {...tile};
  const planes = finitePlanes(linearFromTransform(tile.pixels, 256, P3_TRANSFORM));
  const distorted = planes.map(plane => Float64Array.from(plane, value => value * 0.05));
  const raised = planes.map(plane => Float64Array.from(plane, value => value * 0.06));
  const held = [], visited = [], readings = [], signal = {aborted: false, reason: new Error('cancelled fixture')};
  let refs = 0;
  const {WIDE, wideStillWindow} = locals('ordinary-still-window.mjs', ['WIDE', 'wideMargin', 'wideStillWindow'], {
    S2_LOOK: !meter, over, overFrom, measuredLook: () => target, worstRegionFloor,
    NATIVE_STILL_CALIBRATION: {maximumLossy: 99.99},
    photoWindow: () => tile, hardestCrop: () => hard,
    refOf(window, wide) {
      if (++refs === failReference) throw new Error('reference fixture');
      const handle = actual.refOf(window, wide), record = {handle, releases: 0};
      held.push(record);
      return {...handle, release() { record.releases++; handle.release(); }};
    },
    windowLook(reference, window, image, wide) {
      const score = actual.windowLook(reference, window, image, wide);
      readings.push({quality: image.quality, hard: window === hard, score});
      return score;
    },
    windowProbes(_data, _width, _height, decision) {
      visited.push(decision.quality);
      if (noProbes) return [];
      return [{image(window) {
        if (failImage) throw new Error('producer fixture');
        if (cancel) signal.aborted = true;
        return {quality: decision.quality, planes: altered && window !== hard ? improve && decision.quality > 90 ? raised : distorted : planes};
      }}];
    },
  });
  return {
    held, visited, readings, planes, distorted, tile, liftFloor: target + over('wide', WIDE.lift),
    run: () => wideStillWindow(.9, {data: tile.pixels, width: large ? 2048 : 16, height: large ? 1024 : 16}, {quality: 90}, signal),
    assertReleased(count) {
      assert.equal(held.length, count);
      for (const {handle, releases} of held) {
        assert.equal(releases, 1, 'one release per acquired reference');
        if (meter) assert.throws(() => handle.readLinear(planes), /released/, 'the actual WASM-backed adapter no longer reads');
      }
    },
    close() { for (const {handle} of held) handle.release(); },
  };
}

for (const scenario of [
  {name: 'completed whole-window descent', count: 1},
  {name: 'completed two-window descent', large: true, count: 2},
  {name: 'empty probe early return', large: true, noProbes: true, count: 2},
  {name: 'producer failure', large: true, failImage: true, count: 2, error: /producer fixture/},
  {name: 'cancellation after a meter read', large: true, cancel: true, count: 2, error: /cancelled fixture/},
  {name: 'second reference acquisition failure', large: true, failReference: 2, count: 1, error: /reference fixture/},
]) test('wide landing releases actual references: ' + scenario.name, () => {
  const world = wideWorld(scenario);
  try {
    if (scenario.error) assert.throws(world.run, scenario.error); else world.run();
    world.assertReleased(scenario.count);
  } finally { world.close(); }
});

if (meter) test('unified wide-window surplus uses the fitted wide and region margins', () => {
  const witness = wideWorld(), reference = actual.refOf(witness.tile, true);
  let score;
  try { score = reference.readLinear(witness.distorted); } finally { reference.release(); witness.close(); }
  assert.ok(Number.isFinite(score) && score < 90, 'fixture leaves room for the hard-window floor');
  const world = wideWorld({large: true, altered: true, target: score - 1});
  try {
    const out = world.run();
    assert.ok(out.quality < 90, 'one look unit of measured room exceeds the fitted wide margin');
    assert.ok(world.visited.length > 1, 'the lower candidate is read before it is kept');
    world.assertReleased(2);
  } finally { world.close(); }
});

for (const [delta, raises] of [[0.1, true], [0, true], [-0.1, true], [-0.3, false]])
if (meter) test('wide affine floor: measured window minus target = ' + (-delta), () => {
  const witness = wideWorld(), reference = actual.refOf(witness.tile, true);
  let score;
  try { score = reference.readLinear(witness.distorted); } finally { reference.release(); witness.close(); }
  const world = wideWorld({large: true, altered: true, improve: true, target: score + delta});
  try {
    const out = world.run();
    assert.equal(out.quality > 90, raises, 'a signed calibration margin retains its positive fitted intercept');
    assert.equal(world.visited.length > 1, raises, 'a raised candidate is actually read');
    const last = world.readings.filter(reading => !reading.hard).at(-1);
    assert.equal(last.quality, out.quality);
    assert.ok(last.score >= world.liftFloor, 'the kept candidate actually meets the fitted wide floor');
    world.assertReleased(2);
  } finally { world.close(); }
});

await Promise.all([prepareKernels(), prepareRebuildKernels()]);
const photoData = pixels(32, 32);
const pictureAt = quality => complete(photoXYBSteps(photoData, 32, 32, quality, {}));
const initialImage = pictureAt(90), ownImage = pictureAt(65);
const readFixture = lookMeasure(photoData, 32, 32);
let initialScore, ownScore;
try {
  const measured = image => { const result = readFixture.measure(image, {ssimulacra2: true, butteraugli: false}); return (typeof result?.next === 'function' ? complete(result) : result).ssimulacra2; };
  initialScore = measured(initialImage); ownScore = measured(ownImage);
} finally { readFixture.destroy(); }

function lowWorld(target, own = ownImage) {
  const qualities = [], held = [], selected = [], released = [];
  const {lowMeasuredSteps} = locals('still-whole-low.mjs', ['lowMeasuredSteps', 'runLowMeasuredSteps'], {
    S2_LOOK: !meter, over, LAND_KEEP, lookMetadata, measuredLook: () => target,
    usesCoeffLookLanding: () => false,
    lexerPlanOn: () => false, lexerQuantOn: () => false,
    fail: (_code, message) => new Error(message), part: steps => steps,
    lowPhotoSteps: function* (_data, _width, _height, settings) { settings.observe(own); return new Uint8Array(4); },
    lowRouteSteps: function* (_data, _width, _height, settings) { settings.observe(own); return new Uint8Array(4); },
    lowPlanSteps: function* (_data, _width, _height, settings) {
      qualities.push(settings.quality);
      return {image: qualities.length === 1 ? initialImage : pictureAt(settings.quality),
        write: function* () { return new Uint8Array(qualities.length === 1 ? 3 : 2); },
        release() { released.push(settings.quality); }};
    },
    lookMeasure(...args) {
      const reader = lookMeasure(...args), record = {reader, destroys: 0}; held.push(record);
      return {...reader, destroy() { record.destroys++; reader.destroy(); }};
    },
    lowShownMeasure(...args) {
      const reader = lookMeasure(...args), record = {reader, destroys: 0}; held.push(record);
      return {...reader, destroy() { record.destroys++; reader.destroy(); }};
    },
    bespokeLookMeasure(...args) {
      const reader = lookMeasure(...args), record = {reader, destroys: 0}; held.push(record);
      return {...reader, destroy() { record.destroys++; reader.destroy(); }};
    },
  });
  return {
    qualities, selected,
    run: () => complete(lowMeasuredSteps(photoData, 32, 32, {quality: 90, effort: 4}, {intent: .9, selected: facts => selected.push(facts)}, {})),
    assertReleased() {
      assert.equal(held.length, 1);
      assert.equal(held[0].destroys, 1);
      assert.equal(released.length, qualities.length, 'each candidate producer is released');
      if (meter) assert.throws(() => held[0].reader.measure(initialImage, {ssimulacra2: true}), /released/);
    },
    close() { for (const {reader} of held) reader.destroy(); },
  };
}

if (meter) test('unified low-plan descent waits for its fitted whole-picture margin', () => {
  assert.ok(ownScore < initialScore - 1, 'the own-file bar permits the measured plan');
  const surplus = (0.6 + over('rebuild', 0.6)) / 2;
  const world = lowWorld(initialScore - surplus);
  try {
    const out = world.run();
    assert.equal(out.length, 3);
    assert.deepEqual(world.qualities, [90], 'room below the fitted threshold makes no lower proposal');
    assert.equal(world.selected[0].measurements[0].score, initialScore);
    world.assertReleased();
  } finally { world.close(); }
});

test('low-plan descent converts the target and predicted slope once', () => {
  const target = initialScore - 2, world = lowWorld(target, initialImage);
  const expected = Math.round((90 - (initialScore - (target + over('rebuild', 0.3))) / over('slope', 1.3)) * 100) / 100;
  try {
    world.run();
    assert.equal(world.qualities.length, 2);
    assert.ok(Object.is(world.qualities[1], expected), 'the proposal is in the active meter units');
    world.assertReleased();
  } finally { world.close(); }
});

function floorWorld(target, extra = {}) {
  const qualities = [], references = [];
  const {stillFloorNow} = locals('ordinary-still-window.mjs', ['FLOOR', 'WHOLE', 'WRITTEN_UNDER', 'MEASURED_LANDING', 'LOW_LANDING', 'tileEdges', 'landOnWhole', 'bandedLook', 'floorNow', 'stillFloorNow'], {
    S2_LOOK: !meter, over, measuredLook: () => target, LAND_KEEP, TILE_SIDE: 1024, TILE_UNDER: 1.0,
    NATIVE_STILL_CALIBRATION: {maximumLossy: 99.99},
    timed: (_name, fn) => fn(),
    closedLoopCfl: () => false,
    tileSampler: () => null,
    clearFloorStrips() {}, saveFloorStrips() {}, uploadCacheBudget: () => 0,
    sharedVulnWindow: () => null, photoWindow: () => null,
    lookReference, lookTileDims: () => null, lookTileScores: () => null,
    getCbrtQ12: () => null, s2ScaleFirsts: () => null, scorePackedTile: () => NaN,
    floorProbes(_data, _width, _height, decision) {
      const q = decision.lowFilteredQuality ?? decision.quality;
      qualities.push(q);
      return [{splittable: false, band: () => pictureAt(q)}];
    },
    rebuildPicture,
    lookWhole(...args) { const handle = lookWhole(...args); references.push(handle); return handle; },
  });
  return {
    qualities,
    run: () => stillFloorNow(.9, {data: photoData, width: 32, height: 32}, {quality: 90, landSteps: 1, calibratedWindow: true, facts: {}, ...extra}, null, 4),
    assertReleased() {
      assert.equal(references.length, 1, 'one row arena is reused across the floor probes');
      if (meter) assert.equal(references[0].memoryBytes, 0, 'the real row arena is released at the floor boundary');
    },
    close() { for (const handle of references) handle.release(); },
  };
}

const {bandedLook: readFloor} = locals('ordinary-still-window.mjs', ['bandedLook'], {lookWhole, rebuildPicture, uploadCacheBudget: () => 0});
const floorHeld = {whole: null};
let floorScore;
try { floorScore = readFloor(photoData, 32, 32, {splittable: false, band: () => initialImage}, () => {}, null, floorHeld) - over('rebuild', 0); }
finally { floorHeld.whole?.release(); }

test('ordinary floor descent prices its target without charging the rebuild residual twice', () => {
  const world = floorWorld(floorScore - 0.4);
  try {
    world.run();
    assert.deepEqual(world.qualities, [90], meter ? 'the meter keeps a whole reading within T + 0.6' : 'root S2 keeps a floor with less than 0.6 room');
    world.assertReleased();
  } finally { world.close(); }
});

if (meter) test('ordinary floor descent over the band steps down to the decoded-domain aim', () => {
  const world = floorWorld(floorScore - 2);
  try {
    world.run();
    const expected = Math.round((90 - (2 - 0.15) / over('slope', 1.3)) * 100) / 100;
    assert.ok(world.qualities.length > 1);
    assert.ok(Object.is(world.qualities[1], expected));
    world.assertReleased();
  } finally { world.close(); }
});

test('ordinary floor lift converts the predicted slope and decoded-domain aim', () => {
  const world = floorWorld(floorScore + 0.1);
  try {
    world.run();
    const margin = meter ? 0.15 : 0.3;
    const expected = Math.round((90 + (0.1 + margin) / over('slope', 1.3)) * 100) / 100;
    assert.ok(world.qualities.length > 1);
    assert.ok(Object.is(world.qualities[1], expected));
    world.assertReleased();
  } finally { world.close(); }
});

test('coeffOneCheck: measured whole-floor targets use the selected units', () => {
  const world = floorWorld(floorScore - (meter ? 2 : 0.4), {coeffOneCheck: true});
  try {
    const out = world.run();
    if (meter) assert.ok(out.lowFilteredQuality < 90, 'the priced whole-floor target permits a smaller proposal');
    else assert.equal(out.lowFilteredQuality, 90, 'root S2 leaves its middle band untouched');
    world.assertReleased();
  } finally { world.close(); }
});

if (meter) test('whole calibrated window prices one rebuild margin', () => {
  const reference = lookReference(photoData, 32, 32);
  let rawScore;
  try { rawScore = reference.read(rebuildPicture(initialImage).rgba); } finally { reference.release(); }
  const target = rawScore - over('rebuild', 0) - 0.05, qualities = [], refs = [];
  const {calibrateVulnWindow} = locals('ordinary-still-window.mjs', ['calibrateVulnWindow'], {
    S2_LOOK: !meter, over, overFrom,
    measuredLook: () => target, measuredTarget: T => T + 1.1, uploadCacheBudget: () => 0,
    NATIVE_STILL_CALIBRATION: {maximumLossy: 99.99},
    refOf(...args) { const handle = actual.refOf(...args); refs.push(handle); return handle; },
    windowLook(handle, _window, image) { return handle.read(rebuildPicture(image).rgba); },
    windowProbes(_data, _width, _height, decision) {
      const quality = decision.lowFilteredQuality ?? decision.quality; qualities.push(quality);
      return [{image: () => pictureAt(quality)}];
    },
  });
  try {
    const out = calibrateVulnWindow(.9, {data: photoData, width: 32, height: 32}, {quality: 90, facts: {}}, null, false, 4);
    assert.deepEqual(qualities, [90], 'the first actual reading is already within the priced aim');
    assert.equal(out.lowFilteredQuality, 90);
    assert.equal(refs.length, 1);
    assert.throws(() => refs[0].read(photoData), /released/);
  } finally { for (const ref of refs) ref.release(); }
});
