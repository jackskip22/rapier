// SPDX-License-Identifier: AGPL-3.0-only
import './test-baseline-standin.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {durationWords, recordingLine, recordingsOf} from '../notes/audio.mjs';
import {clockWords, remindWords} from '../notes/model.mjs';

test('Idea 5: Intl.DurationFormat formats short and multi-hour recordings and round-trips recordingsOf', () => {
  assert.equal(durationWords(-1), '--:--');
  const shortLine = recordingLine({name: 'memo.1.webm', duration: 65});
  const longLine = recordingLine({name: 'lecture.1.webm', duration: 3723});
  const parsed = recordingsOf(shortLine + '\n\n' + longLine);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].duration, 65);
  assert.equal(parsed[1].duration, 3723);
  assert.match(parsed[1].label, /1:02:03/);
});

test('Idea 5: Intl.DateTimeFormat powers clockWords and remindWords', () => {
  const sample = new Date(2026, 10, 14, 16, 5, 0);
  assert.match(clockWords(sample), /4:05\s*pm/);
  const now = new Date(2026, 10, 14, 9, 0, 0).getTime();
  assert.match(remindWords({at: sample.getTime()}, now), /^Today /);
});

test('Idea 8: scrollend settles agent-bar reveal and source-textarea slab promotion without fallback timers', async () => {
  const vm = await import('node:vm');
  const agentBarSrc = fs.readFileSync(new URL('../editor/agent-bar.js', import.meta.url), 'utf8');
  assert.equal(agentBarSrc.includes('_RAPIER_REVEAL_SCROLL_MS'), false);
  const engineSrc = fs.readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  assert.equal(engineSrc.includes('onscrollend'), false);
  assert.equal(engineSrc.includes('viewportHighlightTimer'), false);

  const fnMatch = /function _rapierAwaitScrollRest\([\s\S]*?\n\}/.exec(agentBarSrc);
  assert.ok(fnMatch);
  const listeners = new Map();
  const scroller = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const ctx = vm.createContext({ requestAnimationFrame: cb => cb() });
  vm.runInContext(fnMatch[0], ctx);
  let settled = null;
  const p = ctx._rapierAwaitScrollRest(scroller, null).then(v => { settled = v; });
  assert.equal(settled, null);
  assert.equal(typeof listeners.get('scrollend'), 'function');
  listeners.get('scrollend')();
  await p;
  assert.equal(settled, true);
});

test('Idea 9: CSS anchor positioning binds format-toolbar popovers, toolbar tips, and draw menus without JS rect clamping', () => {
  const editorCss = fs.readFileSync(new URL('../editor/styles/rapier-editor.css', import.meta.url), 'utf8');
  const appCss = fs.readFileSync(new URL('../editor/styles/rapier-app.css', import.meta.url), 'utf8');
  const drawCss = fs.readFileSync(new URL('../editor/styles/rapier-draw.css', import.meta.url), 'utf8');
  const engineSrc = fs.readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const ftSrc = fs.readFileSync(new URL('../editor/format-toolbar.js', import.meta.url), 'utf8');

  assert.match(editorCss, /anchor-name:\s*--rapier-format-bar/);
  assert.match(editorCss, /position-anchor:\s*--rapier-format-bar/);
  assert.match(editorCss, /width:\s*anchor-size\(width\)/);
  assert.match(appCss, /position-anchor:\s*--rapier-tip-anchor/);
  assert.match(drawCss, /anchor-name:\s*--rapier-draw-head/);
  assert.match(drawCss, /position-anchor:\s*--rapier-draw-head/);
  assert.equal(engineSrc.includes('--tip-x'), false);
  assert.equal(ftSrc.includes('_rapierClearDesktopFormatToolbarPlacement'), false);
});

test('Idea 10: field-sizing: content replaces JS scrollWidth/scrollHeight measurement on auto-growing textareas', () => {
  const fcSrc = fs.readFileSync(new URL('../draw/flowchart-editor.js', import.meta.url), 'utf8');
  const editorCss = fs.readFileSync(new URL('../editor/styles/rapier-editor.css', import.meta.url), 'utf8');
  const appCss = fs.readFileSync(new URL('../editor/styles/rapier-app.css', import.meta.url), 'utf8');

  assert.equal(fcSrc.includes('scrollWidth'), false);
  assert.equal(fcSrc.includes('scrollHeight'), false);
  assert.match(editorCss, /\.rapier-diagram-label\{[^}]*field-sizing:content/);
  assert.match(editorCss, /\.rapier-diagram-label\{[^}]*width:auto/);
  assert.match(appCss, /\.link-dialog__input--multiline\{[^}]*field-sizing:content/);
});

test('Idea 1: stacked native dialogs close one layer on Escape and return focus to Settings', () => {
  const engineSrc = fs.readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const readerSrc = fs.readFileSync(new URL('../reader/app.js', import.meta.url), 'utf8');

  const openFn = /function openDialog\([\s\S]*?\n\}/.exec(engineSrc)?.[0] || '';
  assert.ok(openFn.indexOf('document.activeElement') < openFn.indexOf('_rapierUiRaise(overlay, true)'));
  const readerOpenFn = /function readerOpenDialog\([\s\S]*?\n\}/.exec(readerSrc)?.[0] || '';
  assert.ok(readerOpenFn.indexOf('document.activeElement') < readerOpenFn.indexOf('_rapierUiRaise(overlay, true)'));

  assert.match(engineSrc, /if \(surfacesOpen \|\| _rapierDialogRuntime\.isolation\.length\) e\.preventDefault\(\)/);
  assert.match(engineSrc, /if \(\(record\.opener \|\| _rapierDialogRuntime\.isolation\.at\(-1\)\) && ownedFocus\) _rapierModalReturnFocus\(record\.opener\)/);
  assert.match(engineSrc, /filter\(dialog => !_rapierDialogRuntime\.open\.has\(dialog\)\)\.at\(-1\)/);
  assert.match(readerSrc, /if \(readerDialogs\.length\) event\.preventDefault\(\)/);
});

test('Idea 6: browser-only modules adopt Uint8Array toBase64 and fromBase64 while Node-loaded modules keep Node 22 helpers', async () => {
  const browserChecks = [
    ['../agent/browser.js', /Uint8Array\.fromBase64\(file\.data\)/],
    ['../agent/visual-browser.mjs', /bytes\.toBase64\(\)/],
    ['../bench/graphics.js', /Uint8Array\.fromBase64\(raster\.slice/],
    ['../draw/paint-tool.js', /Uint8Array\.fromBase64\(match\[3\]\)/],
    ['../editor/composer.js', /Uint8Array\.fromBase64\(url\.slice/],
    ['../feedback.html', /Uint8Array\.fromBase64\(raw,\{alphabet:'base64url'\}\)/],
    ['../notes/notes.js', /const base64 = bytes => bytes\.toBase64\(\)/],
    ['../notes/original-folder/native.mjs', /bytes\.subarray\(at, at \+ 8192\)\.toBase64\(\)/],
    ['../notes/recorder.js', /new Uint8Array\(pcm\.buffer\)\.toBase64\(\)/],
    ['../presets/browser.js', /Uint8Array\.fromBase64\(url\.slice/],
  ];
  for (const [rel, pattern] of browserChecks) {
    assert.match(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'), pattern, rel);
  }

  const {encodeBase64, decodeDataImageBytes} = await import('../images/assets.mjs');
  const {feedbackUrl} = await import('../shell/feedback-link.mjs');
  const {createPaintPNGCodec} = await import('../draw/paint-png.mjs');
  const embedContract = await import('../packages/rapier-embed/contract.mjs');
  assert.equal(typeof embedContract.normalizeSettings, 'function');

  const big = new Uint8Array(70000);
  for (let i = 0; i < big.length; i++) big[i] = (i * 131 + 17) & 255;
  const b64 = encodeBase64(big);
  const decoded = decodeDataImageBytes('data:image/png;base64,' + b64);
  assert.deepEqual(decoded.bytes, big);

  const codec = createPaintPNGCodec();
  const px = {width: 4, height: 3, data: new Uint8ClampedArray(4 * 3 * 4)};
  for (let i = 0; i < px.data.length; i++) px.data[i] = (i * 29) & 255;
  const pngUrl = await codec.compressed(px);
  assert.deepEqual((await codec.decode(pngUrl)).data, px.data);

  const fb = feedbackUrl({kind: 'idea', message: 'Café ✓', version: '2.0.0', source: 'rapier-test'});
  assert.match(fb, /#r=[A-Za-z0-9_-]+$/);
});

test('Idea 7: all 12 dynamic regex-escape modules keep Node 22 helpers because Node tests, witnesses, build, and kit load them', async () => {
  const {_rapierFindLiteralHits, _rapierFindFlexibleSeparatorHits} = await import('../editor/visible-source.mjs');
  const {escapeRe, buildLinkIndex, unlinkedMentions} = await import('../notes/links.mjs');

  const nodeLoadedFiles = [
    '../agent/kernel.mjs',
    '../draw/flowchart-mermaid.mjs',
    '../draw/font.mjs',
    '../editor/engine.js',
    '../editor/source-store.js',
    '../editor/visible-source.mjs',
    '../interchange/docx.mjs',
    '../kit/render.mjs',
    '../notes/links.mjs',
    '../reader/app.js',
    '../spec/md-marks.mjs',
    '../spec/md-parser-config.mjs',
  ];
  for (const rel of nodeLoadedFiles) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.equal(src.includes('RegExp.escape'), false, rel + ' must run in Node 22 without RegExp.escape');
  }

  const hits = _rapierFindLiteralHits(' test [foo.*bar] and [foo.*bar] ', '[foo.*bar]');
  assert.equal(hits.hits.length, 2);
  const flex = _rapierFindFlexibleSeparatorHits('alpha/beta_gamma', 'alpha beta-gamma');
  assert.equal(flex.hits.length, 1);
  assert.equal(flex.flexible, true);

  assert.equal(escapeRe('a+b'), 'a\\+b');
  const texts = {'a.md': '# C++ Guide', 'b.md': 'Read the C++ Guide today'};
  const mentions = unlinkedMentions(buildLinkIndex(texts), texts, 'a.md', {titles: ['C++ Guide']});
  assert.equal(mentions.length, 1);
});
