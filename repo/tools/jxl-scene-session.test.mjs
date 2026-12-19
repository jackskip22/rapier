import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL(process.env.SCENE_JS || '../jxl/scene.js', import.meta.url), 'utf8');

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}

function makeNode(tag) {
  const listeners = {};
  const attrs = new Set();
  return {
    tag, listeners, children: [], dataset: {}, clientWidth: 512, hidden: false,
    setAttribute(name) { attrs.add(name); },
    hasAttribute(name) { return attrs.has(name); },
    toggleAttribute(name, enabled) { if (enabled) attrs.add(name); else attrs.delete(name); },
    append(...nodes) { this.children.push(...nodes); },
    prepend(...nodes) { this.children.unshift(...nodes); },
    after(...nodes) { this.afterNodes = nodes; },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(name, fn) { listeners[name] = fn; },
    closest(selector) { return selector === 'button' && tag === 'button' ? this : null; },
    focus() {},
  };
}

function makeSession() {
  let ended = 0;
  const listeners = {};
  return {
    get ended() { return ended; },
    end() { ended++; return Promise.resolve(); },
    addEventListener(type, listener) { listeners[type] = listener; },
    emitEnd() { listeners.end?.(); },
  };
}

function fixture() {
  const state = {enters: 0, closes: 0};
  let enter = async image => { image.close(); return makeSession(); };
  let bitmap = async () => ({close() { state.closes++; }});
  const scene = () => ({draw() {}, lost() { return false; }, release() {}, async read() { return null; }});
  const env = {
    RapierJxlScene: {scene, enterPanorama(image) { state.enters++; return enter(image); }},
    document: {createElement: makeNode},
    navigator: {xr: {isSessionSupported: async () => true}},
    OffscreenCanvas: class {constructor(width, height) { this.width = width; this.height = height; }},
    IntersectionObserver: class {observe() {} disconnect() {}},
    Blob, URL: {createObjectURL: () => 'blob:unit', revokeObjectURL() {}},
    performance: {now: () => 100},
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    devicePixelRatio: 1,
    _rapierSwitchSlide() {},
    RapierEmbeddedImages: {async codec(operation) {
      if (operation === 'encode') return new Uint8Array([1, 2, 3]);
      return {data: new Uint8Array()};
    }},
    createImageBitmap(value) { return bitmap(value); },
    console,
  };
  runInNewContext(script, env, {filename: 'repo/jxl/scene.js'});
  const stage = makeNode('section'), section = makeNode('section');
  const mounted = env._rapierJxlScenePart.mount(section, stage, async () => {});
  const [part, save, list, vr] = stage.afterNodes;
  async function savePanorama() {
    const picture = part.children[0];
    picture.listeners.click({target: picture.children[1]});
    await save.listeners.click();
  }
  return {
    state, mounted, vr, savePanorama,
    setEnter(fn) { enter = fn; },
    setBitmap(fn) { bitmap = fn; },
    clickVr() { return vr.listeners.click(); },
  };
}

{
  const f = fixture(), session = makeSession();
  f.setEnter(async image => { image.close(); return session; });
  await f.savePanorama();
  await f.clickVr();
  f.mounted.unmount();
  assert.equal(session.ended, 1, 'unmount must end an acquired XR session');
}

{
  const f = fixture(), pending = deferred(), entered = deferred(), session = makeSession();
  f.setEnter(async image => { image.close(); entered.resolve(); return pending.promise; });
  await f.savePanorama();
  const click = f.clickVr();
  await entered.promise;
  f.mounted.unmount();
  pending.resolve(session);
  await click;
  assert.equal(session.ended, 1, 'session acquired after unmount must end');
}

{
  const f = fixture(), pending = deferred();
  let closed = 0;
  f.setBitmap(() => pending.promise);
  await f.savePanorama();
  const click = f.clickVr();
  f.mounted.unmount();
  pending.resolve({close() { closed++; }});
  await click;
  assert.equal(f.state.enters, 0, 'unmount before bitmap readiness prevents XR entry');
  assert.equal(closed, 1, 'late decoded bitmap closes exactly once');
}

{
  const f = fixture(), sessions = [makeSession(), makeSession()];
  f.setEnter(async image => { image.close(); return sessions[f.state.enters - 1]; });
  await f.savePanorama();
  await f.clickVr();
  sessions[0].emitEnd();
  await f.clickVr();
  assert.equal(f.state.enters, 2, 'new session can start after the previous one ended');
  f.mounted.unmount();
  assert.equal(sessions[1].ended, 1, 'new live session ends on unmount');
}

{
  const f = fixture(), pending = deferred(), entered = deferred(), session = makeSession();
  f.setEnter(async image => { image.close(); entered.resolve(); return pending.promise; });
  await f.savePanorama();
  const first = f.clickVr(), second = f.clickVr();
  await entered.promise;
  assert.equal(f.state.enters, 1, 'one in-flight entry per mounted scene');
  pending.resolve(session);
  await Promise.all([first, second]);
  f.mounted.unmount();
  assert.equal(session.ended, 1);
}

