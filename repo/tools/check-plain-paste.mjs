import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {loadSatellite, plain} from './check-satellite-support.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';
import {_rapierPasteDecision, _rapierPasteContent} from '../editor/plain-paste.mjs';

const names = ['_rapierPlainPasteLineKind',
  '_rapierPasteEndsSentence', '_rapierPasteFirstCharacter', '_rapierPasteStartsSentence',
  '_rapierPasteLooksProse', '_rapierPasteRunLooksCode', '_rapierNormalizePlainTextPaste'];
const seeds = [0x41535032, 0x761122, 1, 0xffffffff];
export async function checkPlainPaste({engine = false} = {}) {
  const loaded = await loadSatellite('plain-paste.mjs', names, engine);
  const owner = Object.fromEntries(names.map(name => [name, loaded[name]]));
  let literal = 0, generated = 0, shrinkAttempts = 0;
  const invoke = (owner, name, args) => plain(owner[name](...args));
  for (const row of JSON.parse(readFileSync(new URL('./vectors/plain-paste-a2.json', import.meta.url)))) {
    assert.deepEqual(invoke(owner, row.function, row.args), row.expected, row.name);
    literal++;
  }
  {
    const words = Array.from({length: 2600}, (_, index) => 'word' + index), raw = words.join(' ');
    assert.equal(plain(owner._rapierNormalizePlainTextPaste(raw)), raw, 'one long line stays one paragraph');
    const two = raw + '.\n' + raw + '.';
    assert.equal(plain(owner._rapierNormalizePlainTextPaste(two)).split('\n\n').length <= 2, true, 'long lines are never cut inside');
    assert.ok(plain(owner._rapierNormalizePlainTextPaste(two)).replace(/\n+/g, ' ') === two.replace('\n', ' '), 'every word kept, in order');
  }
  for (const raw of [' ', '  \t', '\n\n', ' \t\n\n\t ']) for (const insideCode of [false, true]) {
    const payload = {plain: raw, insideCode};
    const decision = _rapierPasteDecision(payload, () => false);
    assert.equal(decision, insideCode ? 'code' : 'plain', 'whitespace-only clipboard text remains a paste');
    assert.equal(_rapierPasteContent(decision, payload).markdown, raw, 'the paste decision keeps whitespace-only source');
  }
  assert.equal(_rapierPasteDecision({plain: ''}, () => false), null, 'an empty clipboard has no text to paste');
  assert.equal(_rapierPasteDecision({plain: ' \n', html: '<p>kept words</p>'}, () => true), 'html',
    'whitespace-only plain fallback does not replace the HTML words');
  const markdownPayload = {markdown: ' \t\n\n\t ', plain: 'other words', html: '<p>other words</p>'};
  const markdownDecision = _rapierPasteDecision(markdownPayload, () => true);
  assert.equal(markdownDecision, 'markdown', 'explicit whitespace-only Markdown retains flavor precedence');
  assert.equal(_rapierPasteContent(markdownDecision, markdownPayload).markdown, markdownPayload.markdown,
    'explicit whitespace-only Markdown reaches the parser intact');
  for (const [raw, expected] of [
    ['\nflowchart LR\n  A --> B  \n\n \t', '```mermaid\n\nflowchart LR\n  A --> B  \n\n \t\n```'],
    ['flowchart LR\n  A --> B  \n\n', '```mermaid\nflowchart LR\n  A --> B  \n\n```'],
  ]) assert.equal(_rapierPasteContent('plain', {plain: raw}).markdown, expected,
    'a generated diagram fence keeps every source space and blank line');
  const rawTransform = raw => raw.replace(/\r\n?|[\u2028\u2029]/g, '\n');
  const verify = (raw, expected) => {
    assert.equal(owner._rapierNormalizePlainTextPaste(raw), expected);
  };
  for (const seed of seeds) {
    const random = rng(seed);
    for (let index = 0; index < 250; index++) {
      const newline = random.pick(['\n', '\r\n', '\r', '\u2028', '\u2029']);
      const words = Array.from({length: random.int(1, 20)}, () => random.pick(['alpha', 'beta', '😀', 'café', '東京', 'مرحبا']));
      const fence = random.pick(['```', '~~~~', '$$']);
      const kind = random.int(0, 3);
      const make = values => {
        const body = values.join(' ');
        return kind === 0 ? body : kind === 1 ? fence + newline + body + newline + fence
          : kind === 2 ? '- ' + body + newline + '- ' + body
          : '| ' + body + ' | x |' + newline + '| --- | --- |';
      };
      const raw = make(words);
      const expected = rawTransform(raw);
      try { verify(raw, expected); } catch (error) {
        const shrunk = await minimizeSequence(words, values => {
          if (!values.length) return false;
          const value = make(values);
          try { verify(value, rawTransform(value)); return false; } catch { return true; }
        });
        shrinkAttempts += shrunk.attempts;
        throw new Error(JSON.stringify({seed, index, raw, expected, shrunk}), {cause: error});
      }
      generated++;
    }
  }
  let fencedRuns = 0;
  for (const row of JSON.parse(readFileSync(new URL('./vectors/plain-paste-a3.json', import.meta.url)))) {
    assert.equal(owner._rapierNormalizePlainTextPaste(row.raw), row.expected, row.name);
    literal++;
  }
  for (const fence of ['```', '~~~~', '$$']) for (const newline of ['\n', '\r\n', '\r', '\u2028', '\u2029']) {
    for (let inside = 1; inside <= 8; inside++) for (let outside = 2; outside <= 7; outside++) {
      const raw = 'before' + newline.repeat(outside) + fence + newline + 'a' + newline.repeat(inside) + 'b' + newline
        + fence + newline.repeat(outside) + 'after';
      const expected = rawTransform(raw);
      assert.equal(owner._rapierNormalizePlainTextPaste(raw), expected, 'fence payload and surrounding blank runs survive');
      fencedRuns++;
    }
  }
  return {owner: engine ? 'engine' : 'plain-paste', literal, generated, fencedRuns, strict: true,
    seeds, shrinkAttempts, knownGaps: [], scope: 'Exact projected helpers; browser worker handler, transport and clipboard are separate gates.'};
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await checkPlainPaste({engine: process.argv.includes('--engine')})));
  console.log('1 passed, 0 failed');
}
