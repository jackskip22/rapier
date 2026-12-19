import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL(process.env.SCENE_JS || '../jxl/scene.js', import.meta.url), 'utf8');

function deferred() {
  let resolve;
  const promise = new Promise(yes => { resolve = yes; });
  return {promise, resolve};
}
function makeNode(tag) {
  const listeners = {}, attrs = new Set();
  return {
    tag, listeners, children: [], dataset: {}, clientWidth: 512, hidden: false,
    setAttribute(name) { attrs.add(name); },
    hasAttribute(name) { return attrs.has(name); },
    toggleAttribute(name, enabled) { if (enabled) attrs.add(name); else attrs.delete(name); },
    append(...nodes) { this.children.push(...nodes); },
    prepend(...nodes) { this.children.unshift(...nodes); },
    after(...nodes) { this.afterNodes = nodes; },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(type, fn) { listeners[type] = fn; },
    closest(selector) { return selector === 'button' && tag === 'button' ? this : null; },
    querySelector() { return {textContent: ''}; },
    focus() {},
  };
}
function fixture(delayed = false) {
  const urls = {created: [], revoked: []}, pending = deferred();
  let releases = 0;
  const scene = () => ({
    draw() {}, lost() { return false; },
    release() { releases++; },
    async read() { return null; },
  });
  const env = {
    RapierJxlScene: {scene, async enterPanorama() { throw new Error('not part of this test'); }},
    document: {createElement: makeNode},
    navigator: {xr: {isSessionSupported: async () => true}},
    OffscreenCanvas: class {constructor(width, height) { this.width = width; this.height = height; }},
    IntersectionObserver: class {observe() {} disconnect() {}},
    Blob,
    URL: {
      createObjectURL() { const url = 'blob:fixture:' + urls.created.length; urls.created.push(url); return url; },
      revokeObjectURL(url) { urls.revoked.push(url); },
    },
    performance: {now: () => 100},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    devicePixelRatio: 1,
    _rapierSwitchSlide() {},
    RapierEmbeddedImages: {async codec(operation) {
      return operation === 'encode'
        ? (delayed ? pending.promise : new Uint8Array([1, 2, 3]))
        : {data: new Uint8Array()};
    }},
    createImageBitmap: async () => ({close() {}}),
    console,
  };
  runInNewContext(script, env, {filename: 'repo/jxl/scene.js'});
  const stage = makeNode('section'), section = makeNode('section');
  const mounted = env._rapierJxlScenePart.mount(section, stage, async () => {});
  const [part, save] = stage.afterNodes;
  const picture = part.children[0];
  picture.listeners.click({target: picture.children[1]});
  return {
    urls, mounted, save: () => save.listeners.click(),
    settleEncode() { pending.resolve(new Uint8Array([1, 2, 3])); },
    get releases() { return releases; },
  };
}

{
  const f = fixture();
  await f.save();
  assert.equal(f.urls.created.length, 1, 'mounted save should create one usable URL');
  assert.equal(f.urls.revoked.length, 0, 'mounted save must not revoke before unmount');
  f.mounted.unmount();
  assert.deepEqual(f.urls.revoked, f.urls.created, 'unmount revokes the existing result');
  console.log('PASS completed save is live until unmount');
}

{
  const f = fixture(true);
  const save = f.save();
  await Promise.resolve();
  f.mounted.unmount();
  f.settleEncode();
  await save;
  assert.deepEqual(
    f.urls.revoked, f.urls.created,
    'save completion after unmount must not leave an unrevoked object URL'
  );
  console.log('PASS late save cannot leak an object URL');
}

console.log('XR save-after-unmount: 2/2 direct-source mocked cases passed');
