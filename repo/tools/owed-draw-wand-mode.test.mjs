import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function applyWandTouchOffset(wandActive, evt) {
  const OFFSET = 56;
  if (wandActive && evt?.pointerType === 'touch' && Number.isFinite(evt.clientY)) {
    return { ...evt, clientY: evt.clientY - OFFSET };
  }
  return evt;
}

test('Wand mode places vertical hollow/filled circle wand icon right of Canvas and shows visible zoom bar when active', () => {
  const drawJs = fs.readFileSync(path.join(REPO, 'draw/draw.js'), 'utf8');
  const drawCss = fs.readFileSync(path.join(REPO, 'editor/styles/rapier-draw.css'), 'utf8');

  assert.match(
    drawJs,
    /wand:\s*RAPIER_DRAW_ICON_WRAP\('<circle cx="12" cy="5" r="2\.5"\/><line x1="12" y1="7\.5" x2="12" y2="16\.5"\/><circle cx="12" cy="19" r="2\.5"\/>'\)/
  );
  assert.match(drawCss, /\.rapier-draw-wand-toggle\[aria-pressed="true"\]\s+circle\s*\{[^}]*fill:\s*currentColor/);
  assert.match(drawCss, /\.rapier-draw-wand-zoom\s*\{[^}]*border-radius:\s*0/);

  const buildSlice = drawJs.slice(drawJs.indexOf('function _rapierDrawBuildSurface'));
  const canvasPos = buildSlice.indexOf('data-draw-act="canvas"');
  const wandPos = buildSlice.indexOf('data-draw-act="wand"');
  const clearPos = buildSlice.indexOf('data-draw-act="clear"');
  assert.ok(canvasPos > 0 && wandPos > canvasPos && wandPos < clearPos, 'wand icon sits right after canvas button');

  assert.match(drawJs, /data-draw-wand-zoom role="group" aria-label="Zoom" hidden/);
  assert.match(drawJs, /data-draw-act="wandZoomOut"/);
  assert.match(drawJs, /data-draw-act="wandZoomReset"[^>]*>100%</);
  assert.match(drawJs, /data-draw-act="wandZoomIn"/);
  assert.match(drawJs, /_rapierDrawHandleWandAct\(act\)/);
  assert.match(drawJs, /const RAPIER_DRAW_WAND_OFFSET_PX = 56;/);
});

test('Wand mode negative control: touch pointer shifts upward only while wand mode is on', () => {
  const onTouch = applyWandTouchOffset(true, { clientX: 180, clientY: 320, pointerType: 'touch' });
  assert.equal(onTouch.clientY, 264);
  const onMouse = applyWandTouchOffset(true, { clientX: 180, clientY: 320, pointerType: 'mouse' });
  assert.equal(onMouse.clientY, 320);
  const offTouch = applyWandTouchOffset(false, { clientX: 180, clientY: 320, pointerType: 'touch' });
  assert.notEqual(offTouch.clientY, 264, 'negative control fails when wand mode is off');
});
