// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
const start = source.indexOf('  const FULLSCREEN_WAIT_MS'), end = source.indexOf('  function sourceRange(', start);
const harness = ({answer}) => {
  const notes = [], context = {displayMode: 'inline'};
  const request = (method, params, timeout = 20000) => new Promise((resolve, reject) => {
    if (answer) setTimeout(() => resolve(answer), 10);
    else setTimeout(() => reject(new Error('TIMEOUT')), timeout);
  });
  const make = new Function('request', 'window', 'host', 'context', 'updateContext',
    'let displayModeIntent = {};\n' + source.slice(start, end) + '\nreturn requestDisplayMode;');
  return {notes, requestDisplayMode: make(request, {}, {notify: text => notes.push(text)}, context, value => Object.assign(context, value))};
};

test('a host that never answers full screen is a refusal within 3 seconds, with the one line', async () => {
  const {notes, requestDisplayMode} = harness({});
  const started = Date.now();
  assert.equal(await requestDisplayMode('fullscreen'), false);
  assert.ok(Date.now() - started < 3000, 'answered in ' + (Date.now() - started) + ' ms');
  assert.deepEqual(notes, ['Fullscreen isn\u2019t available here.']);
});

test('a host that grants full screen goes full screen and says nothing', async () => {
  const {notes, requestDisplayMode} = harness({answer: {mode: 'fullscreen'}});
  assert.equal(await requestDisplayMode('fullscreen'), true);
  assert.deepEqual(notes, []);
});

test('the one button goes full screen where the host offers it, and after a refusal or without it opens the document\'s page', () => {
  const made = source.slice(source.indexOf('  function modeButton()'), source.indexOf('  function lock()'));
  assert.match(made, /if \(!offersFullscreen\(\) && editorPage\) return openExternalLink\(editorPage\);/);
  assert.match(made, /if \(granted !== false\) return;\s*fullscreenRefused = true;/);
  assert.match(made, /function offersFullscreen\(\) \{\s*return !fullscreenRefused && /);
  assert.doesNotMatch(source, /rapier-app-fullprompt/, 'no bar pops up on a touch');
});
