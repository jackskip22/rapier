import assert from 'node:assert/strict';
import {enterPanorama} from '../jxl/scene.mjs';

function install(stage) {
  const count = {ended: 0, bitmapClosed: 0};
  const session = {
    updateRenderState() { if (stage === 'render') throw new Error('render failed'); },
    async requestReferenceSpace() {
      if (stage === 'reference') throw new Error('reference unavailable');
      return {};
    },
    requestAnimationFrame() { if (stage === 'frame') throw new Error('frame failed'); },
    async end() {
      count.ended++;
      if (stage === 'end-fails') throw new Error('ending failed');
    },
  };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {xr: {
    async requestSession() {
      if (stage === 'request') throw new Error('session refused');
      return session;
    },
  }}});
  globalThis.XRWebGLLayer = class {
    constructor(_, gl) { if (!gl) throw new Error('no WebGL2 context'); }
  };
  const gl = {
    TEXTURE_2D: 3553, RGBA: 6408, UNSIGNED_BYTE: 5121,
    VERTEX_SHADER: 35633, FRAGMENT_SHADER: 35632,
    createTexture() { return {}; }, bindTexture() {},
    texImage2D() { if (stage === 'texture') throw new Error('texture failed'); },
    generateMipmap() {}, createShader() { return {}; },
    shaderSource() {}, compileShader() { if (stage === 'shader') throw new Error('shader failed'); },
    createProgram() { return {}; }, attachShader() {}, linkProgram() {},
    getUniformLocation() { return {}; },
  };
  globalThis.document = {createElement() {
    if (stage === 'canvas') throw new Error('canvas failed');
    return {
    getContext() { return stage === 'context' || stage === 'end-fails' ? null : gl; },
  }; }};
  const bitmap = {close() {
    count.bitmapClosed++;
    if (stage === 'bitmap-close-fails') throw new Error('bitmap close failed');
  }};
  return {session, bitmap, count};
}

const cases = [
  ['request', /session refused/, 0],
  ['canvas', /canvas failed/, 1],
  ['context', /no WebGL2 context/, 1],
  ['render', /render failed/, 1],
  ['reference', /reference unavailable/, 1],
  ['texture', /texture failed/, 1],
  ['shader', /shader failed/, 1],
  ['frame', /frame failed/, 1],
  ['end-fails', /no WebGL2 context/, 1],
];
for (const [stage, expected, endCount] of cases) {
  const {bitmap, count} = install(stage);
  await assert.rejects(enterPanorama(bitmap), expected, stage);
  assert.equal(count.bitmapClosed, 1, stage + ': caller bitmap released');
  assert.equal(count.ended, endCount, stage + ': acquired session ended');
}
const {session: survived, bitmap: throwingBitmap, count: throwingCount} = install('bitmap-close-fails');
assert.equal(await enterPanorama(throwingBitmap), survived, 'bitmap close fault cannot invalidate an active session');
assert.deepEqual(throwingCount, {ended: 0, bitmapClosed: 1}, 'bitmap close attempted only once');
const {session, bitmap, count} = install('success');
assert.equal(await enterPanorama(bitmap), session, 'successful entry returns live session');
assert.deepEqual(count, {ended: 0, bitmapClosed: 1}, 'success preserves session and releases bitmap');
console.log('XR panorama lifecycle: 11/11 mocked source contract cases passed');
