// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {PARTS} from './parts.mjs';
import {DOORS} from '../door-worker.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(root, rel), 'utf8');

test('signature part is registered, lazy-loaded, and carried by Share and wrap.mjs', () => {
  const part = PARTS.find(p => p.id === 'signature');
  assert.ok(part, 'PARTS has signature part');
  assert.deepEqual(part.scripts, ['signature/view.js']);
  assert.deepEqual(part.styles, ['rapier-signature-style']);
  assert.equal(part.globals.RapierSignatureRuntime, 'signature/runtime.mjs');
  assert.notEqual(part.fetched, true, 'signature part is carried in saved copies');

  const shared = PARTS.find(p => p.id === 'partshared');
  assert.equal(shared.globals.RapierSignatureBox, 'signature/box.mjs');

  const scripts = JSON.parse(read('editor/scripts.json'));
  assert.ok(scripts.includes('signature/door.js'), 'core scripts include signature/door.js');
  assert.ok(scripts.includes('signature/view.js'), 'part scripts include signature/view.js');
  assert.ok(scripts.indexOf('signature/door.js') < scripts.indexOf('signature/view.js'));

  const shareJs = read('editor/share.js');
  assert.ok(shareJs.includes("'signature'"), 'editor/share.js carries signature part');

  const wrapMjs = read('skills/rapier-html/wrap.mjs');
  assert.ok(wrapMjs.includes("'rapier-part-signature'"), 'wrap.mjs carries rapier-part-signature');
});

test('/signature door in door-worker.js obeys public copy rules (no semicolons, no filler, American spelling)', () => {
  const door = DOORS['/signature'];
  assert.ok(door, 'DOORS has /signature');
  assert.equal(door.name, 'Signature');
  assert.equal(door.view, 'signature');
  assert.ok(/sign a pdf free online/i.test(door.title + ' ' + door.description + ' ' + door.h1 + ' ' + door.lead));

  const howToStrings = Array.isArray(door.howTo) ? door.howTo.flat(3).filter(x => typeof x === 'string') : [];
  const strings = [
    door.name,
    door.title,
    door.description,
    door.h1,
    door.lead,
    ...howToStrings,
    ...(door.faq || []).flat(),
  ];
  for (const s of strings) {
    assert.ok(!s.includes(';'), `public copy must contain zero semicolons: ${s}`);
    assert.ok(!/\b(simply|easily|seamlessly|effortlessly|right here|on this device)\b/i.test(s), `public copy must contain zero banned filler: ${s}`);
    assert.ok(!/\b(colour|honour|organise|licence|centre)\b/i.test(s), `public copy must use American spelling: ${s}`);
  }
});

test('privacy-words in editor/ui.html and signature/door.js + signature/view.js obey copy and zero-sink rules', () => {
  const uiHtml = read('editor/ui.html');
  const privacyBlock = /<div class="licenses-app privacy-words">([\s\S]*?)<\/div>/.exec(uiHtml)?.[1] || '';
  assert.ok(privacyBlock.includes('signatures are stored encrypted for up to 7 days'), 'privacy policy says signatures are stored encrypted for up to 7 days');
  assert.ok(privacyBlock.includes('are not readable by Rapier or your chosen storage provider'), 'privacy policy says Rapier and the storage provider cannot read them');
  assert.ok(!privacyBlock.replace(/&[a-z]+;/gi, '').includes(';'), 'privacy-words contains zero prose semicolons');

  const doorJs = read('signature/door.js');
  assert.ok(doorJs.includes('atob('), 'door.js uses native atob');
  assert.ok(!doorJs.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'), 'bespoke B64 table removed from core door.js');
  assert.ok(doorJs.includes('(?:s|st|p2|st2)'), 'door.js detects #s=, #st=, #p2=, #st2= fragments');

  const viewJs = read('signature/view.js');
  assert.ok(!/\.(?:innerHTML|outerHTML|srcdoc)\s*=/.test(viewJs), 'view.js has zero HTML sink assignments');
  assert.ok(!/\b(?:insertAdjacentHTML|document\.write)\b/.test(viewJs), 'view.js has zero HTML sink calls');
  assert.ok(viewJs.includes('WRITE OR PASTE A DOCUMENT'), 'Pathway 1 choice label');
  assert.ok(viewJs.includes('CHOOSE A FILE'), 'Send-for-signing file choice label');
  assert.ok(viewJs.includes('SIGN YOUR OWN DOCUMENT'), 'Pathway 3 choice label');
  assert.ok(viewJs.includes('Write or paste your document'), 'Pathway 1 editor placeholder');
  assert.ok(!viewJs.includes('buildExpiryControl'), 'Make-link step cuts expiry picker');
  assert.ok(!viewJs.includes("TELL ME WHEN IT'S SIGNED") && !viewJs.includes("EMAIL ME WHEN IT'S SIGNED"), 'Make-link step cuts notify and email controls');
  assert.ok(viewJs.includes('SIGN IN WITH CLOUDFLARE'), 'Pathway 2 reuses Sync Cloudflare button');
});
