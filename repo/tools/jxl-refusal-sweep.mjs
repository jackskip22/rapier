// SPDX-License-Identifier: AGPL-3.0-only
import {pathToFileURL, fileURLToPath} from 'node:url';
import {dirname, join, resolve} from 'node:path';

const argv = process.argv.slice(2), flag = name => argv.includes(name), value = name => argv[argv.indexOf(name) + 1];
const source = resolve(flag('--source') ? value('--source') : join(dirname(fileURLToPath(import.meta.url)), '../images/jxl'));
const only = flag('--only') ? value('--only') : null, quick = flag('--quick');
await import(pathToFileURL(join(source, 'kernels.mjs')));
const [rapier, max] = await Promise.all(['rapier', 'max'].map(name => import(pathToFileURL(join(source, `v7/${name}.mjs`)))));
const encode = (picture, options) => (options.effort === 1 ? max : rapier).encode(picture, options);
const {format} = await import(pathToFileURL(join(source, 'v7/format.mjs')));

const {srgbProfile} = await import(pathToFileURL(join(source, 'v7/test/fixtures/preparation-srgb.mjs')));
function linearProfile() {
  const profile = srgbProfile.slice(), view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  for (let i = 0, tags = view.getUint32(128); i < tags; i++) {
    const at = 132 + i * 12, name = String.fromCharCode(...profile.subarray(at, at + 4));
    if (!['rTRC', 'gTRC', 'bTRC'].includes(name)) continue;
    const offset = view.getUint32(at + 4);
    for (const [k, v] of [1, 1, 0, 1, 0].entries()) view.setInt32(offset + 12 + k * 4, v * 65536);
  }
  return profile;
}
const icc = linearProfile();

let seed = 1;
const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296;
const PICTURES = ['ramp', 'noise', 'white', 'black', 'alpha'];
function picture(T, w, h, kind, max) {
  const a = new T(w * h * 4), one = T === Float32Array ? 1 : max;
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = i / w | 0;
    for (let c = 0; c < 3; c++) a[i * 4 + c] = kind === 'white' ? max : kind === 'black' ? 0 : kind === 'noise' ? rnd() * max
      : ((x * (c + 1) * 37 + y * 11) % 256) / 255 * max;
    a[i * 4 + 3] = kind === 'alpha' ? rnd() * one : one;
  }
  return a;
}
const grey = a => { for (let i = 0; i < a.length; i += 4) a[i + 1] = a[i + 2] = a[i]; return a; };
const SAMPLES = {
  u8: (w, h, k) => ({data: picture(Uint8Array, w, h, k, 255)}),
  u8linear: (w, h, k) => ({data: picture(Uint8Array, w, h, k, 255), transferFunction: 'linear'}),
  u8icc: (w, h, k) => ({data: picture(Uint8Array, w, h, k, 255), icc}),
  u8p3: (w, h, k) => ({data: picture(Uint8Array, w, h, k, 255), colorSpace: 'display-p3'}),
  grey8: (w, h, k) => ({data: grey(picture(Uint8Array, w, h, k, 255))}),
  u16: (w, h, k) => ({data: picture(Uint16Array, w, h, k, 65535)}),
  grey16: (w, h, k) => ({data: grey(picture(Uint16Array, w, h, k, 65535))}),
  u16pq: (w, h, k) => ({data: picture(Uint16Array, w, h, k, 65535), colorSpace: 'rec2020', transferFunction: 'pq'}),
  f32: (w, h, k) => ({data: picture(Float32Array, w, h, k, k === 'white' ? 4 : 1), transferFunction: 'linear'}),
};

const cases = [];
if (quick) {
  for (const s of ['u8linear', 'u8icc']) for (const e of [1, 3, 7]) cases.push([s, 96, 64, 'ramp', {quality: 80}, e]);
  for (const k of ['alpha', 'noise']) for (const q of [30, 80]) cases.push(['f32', 7, 5, k, {quality: q}, 3], ['f32', 64, 48, k, {quality: q}, 5]);
  cases.push(['u16', 257, 130, 'ramp', {quality: 30}, 3], ['f32', 300, 200, 'ramp', {quality: 30}, 3], ['u8', 44000, 24, 'ramp', {quality: 80}, 7]);
  for (const s of ['u8', 'u16', 'f32', 'grey8', 'u16pq']) for (const [w, h] of [[1, 1], [7, 3], [300, 1], [1, 300]])
    for (const f of ['exact', {quality: 30}]) cases.push([s, w, h, 'noise', f, 3]);
} else {
  for (const [w, h] of [[1, 1], [2, 2], [7, 3], [33, 9], [300, 1], [1, 300], [96, 64], [130, 257], [257, 130]])
    for (const s of Object.keys(SAMPLES)) for (const k of PICTURES)
      for (const f of ['exact', {quality: 30}, {quality: 80}, {quality: 99}, {quality: 100}]) for (const e of [1, 3, 5, 7, 9]) cases.push([s, w, h, k, f, e]);
}

const faults = [];
let runs = 0;
const started = performance.now();
for (const [s, w, h, k, fidelity, effort] of cases) {
  const name = `encode ${s} ${w}x${h} ${k} ${JSON.stringify(fidelity)} e${effort}`;
  if (only && !name.includes(only)) continue;
  runs++;
  try { await encode({...SAMPLES[s](w, h, k), width: w, height: h}, {fidelity, effort, webgpu: false}); }
  catch (error) { if (error?.code === 'JXL_INTERNAL' || error?.code === 'JXL_WASM' || !error?.code) faults.push(`${name}: ${error?.code ?? 'uncoded'} ${error?.message}`); }
}
for (const settings of quick ? [{progressive: true}] : [{progressive: true}, {progressive: 'responsive'}, {lfFrames: 1, progressive: true}, {upsampling: 2}, {coefficientOrders: 'learned'}, {noise: 'photon'}, {transforms: 'auto'}])
  for (const s of quick ? ['u8', 'f32'] : ['u8', 'grey8', 'u16', 'f32']) for (const effort of quick ? [3] : [1, 5, 7]) {
    const name = `format ${s} ${JSON.stringify(settings)} e${effort}`;
    if (only && !name.includes(only)) continue;
    runs++;
    try { await format({kind: 'photo', ...SAMPLES[s](96, 64, 'ramp'), width: 96, height: 64}, {fidelity: {quality: 80}, effort, ...settings}); }
    catch (error) { if (error?.code === 'JXL_INTERNAL' || error?.code === 'JXL_WASM' || !error?.code) faults.push(`${name}: ${error?.code ?? 'uncoded'} ${error?.message}`); }
  }
console.log(`${quick ? 'quick' : 'full'}: ${runs} calls in ${((performance.now() - started) / 1000).toFixed(0)} s, ${faults.length} internal errors`);
for (const f of faults) console.log('  ' + f);
process.exitCode = faults.length ? 1 : 0;
