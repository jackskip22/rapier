// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MOVED_SPEECH_FUNCTIONS = [
  '_readIsSpeakable',
  '_readArmManualScrollDetector',
  '_readAutoFollow',
  '_readCommitActiveEdit',
  '_rapierSpeechEngine',
  '_rapierSpeechUtterance',
  '_readClearBoundaryTimer',
  '_readCancelUtterance',
  '_readBoundaryPacer',
  'rapierStopReading',
  '_readFail',
  '_readAdvanceQueue',
  '_readSpeakBlock',
  '_readTogglePause',
  '_readSeekToPoint',
  'rapierReadAloud',
  '_readFlatDoc',
];

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const body = tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body;
  const out = [];
  for (const node of body) {
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      if (node.id) out.push(node.id.name);
    } else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('speech part is registered in PARTS, out of editor/engine.js, and carried in saved copies, Share, and Android', () => {
  const part = PARTS.find(row => row.id === 'speech');
  assert.ok(part, 'speech part exists in tools/parts.mjs');
  assert.deepEqual(part.scripts, ['editor/speech.js']);
  assert.notEqual(part.delivery, 'fetched', 'speech part is carried, not fetched-only');

  const scriptsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scriptsJson.includes('editor/speech.js'), 'editor/scripts.json lists editor/speech.js');

  const engineNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/engine.js')));
  const speechNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/speech.js')));
  for (const fn of MOVED_SPEECH_FUNCTIONS) {
    assert.ok(speechNames.has(fn), `${fn} is declared in editor/speech.js`);
    assert.equal(engineNames.has(fn), false, `${fn} left editor/engine.js`);
  }
  for (const kept of ['_readTextProjection', '_readSegmentWords', '_readRangeForOffsets', '_readOffsetForNode', '_readHighlightRange', '_readClearHighlight', 'updateReadAloudButton']) {
    assert.ok(engineNames.has(kept), `${kept} stays in editor/engine.js`);
    assert.equal(speechNames.has(kept), false, `${kept} is not duplicated in editor/speech.js`);
  }

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.match(shareSrc, /'speech'/, 'editor/share.js carries speech part');

  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.match(gradleSrc, /rapier-speech-\*\.txt/, 'android/app/build.gradle.kts stages rapier-speech-*.txt');

  const sampleHtml = '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="application/rapier-runtime" id="rapier-part-speech">/* speech */</script></body></html>';
  const carried = carry(sampleHtml);
  assert.match(carried, /id="rapier-part-speech"/, 'carry() preserves rapier-part-speech');
});

test('cold read-aloud action stays silent before tap, loads speech on first tap, and reads first speakable block without losing tap', async () => {
  const spoken = [];
  const speechState = {
    active: false,
    paused: false,
    queue: [],
    position: -1,
    utterance: null,
    passage: null,
    boundaryTimer: null,
    autoFollow: true,
    lastWordStart: 0,
    scrollDetectorArmed: false,
  };
  let partRequests = 0;
  let resolveSpeech;
  const speechPromise = new Promise(resolve => { resolveSpeech = resolve; });

  const readDiv = {
    childNodes: [{nodeType: 3, textContent: 'Spoken Heading'}],
    getBoundingClientRect: () => ({top: 10, bottom: 40}),
    scrollIntoView() {},
  };
  const wrapper = {querySelector: sel => sel === '.block-read' ? readDiv : null};

  const ctx = vm.createContext({
    Intl,
    Range: class { setStart() {} setEnd() {} },
    Highlight: class {},
    CSS: {highlights: new Map()},
    setTimeout,
    clearTimeout,
    matchMedia: () => ({matches: true}),
    rapier: {
      speech: speechState,
      document: {
        docKind: 'markdown',
        blocks: [
          {id: 1, raw: '```js\nconst x = 1;\n```'},
          {id: 2, raw: '# Spoken Heading'},
        ],
      },
    },
    _rapierProviders: {
      speech: {cancel() {}, speak(utt) { spoken.push(utt.text); }},
      speechUtterance: class { constructor(text) { this.text = text; } },
    },
    window: {
      innerHeight: 844,
      addEventListener() {},
    },
    document: {
      activeElement: null,
      getElementById: () => null,
      querySelector: sel => sel === '.block-wrapper[data-block-id="2"]' ? wrapper : null,
    },
    _rapierEmbedFeatureAllowed: () => true,
    _rapierUiWords: () => ({device: 'This browser'}),
    _rapierWysiwygWake: w => w,
    rapierSetMode() {},
    showToast() {},
    updateReadAloudButton() {},
    _readTextProjection: () => ({text: 'Spoken Heading\n', runs: [], positions: new Map()}),
    _readSegmentWords: text => [{start: 0, end: 6}, {start: 7, end: 14}],
    _readHighlightRange() {},
    _readClearHighlight() {},
    _rapierPartReady: id => {
      assert.equal(id, 'speech');
      partRequests++;
      return speechPromise;
    },
  });
  ctx.globalThis = ctx;

  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const actionLine = engineSrc.split('\n').find(line => line.includes("'read-aloud':"));
  assert.ok(actionLine, 'read-aloud UI action exists in editor/engine.js');
  vm.runInContext(`const actions = { ${actionLine} }; globalThis.triggerReadAloud = actions['read-aloud'];`, ctx);

  assert.equal(partRequests, 0, 'speech part is silent before Play tap');
  ctx.triggerReadAloud();
  assert.equal(partRequests, 1, 'pressing Play requests speech part');
  assert.equal(speechState.active, false, 'not active before speech part resolves');

  vm.runInContext(fs.readFileSync(path.join(ROOT, 'editor/speech.js'), 'utf8'), ctx);
  resolveSpeech(true);
  await speechPromise;
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(speechState.active, true, 'speech becomes active on initial Play tap');
  assert.deepEqual(speechState.queue, [2], 'code block skipped and heading queued');
  assert.deepEqual(spoken, ['Spoken Heading\n'], 'first speakable block spoken immediately');

  ctx.rapierStopReading();
  assert.equal(speechState.active, false);
});

