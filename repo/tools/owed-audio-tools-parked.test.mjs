import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function hasNotesMediaTrimConvertUi(src) {
  return /data-notes-(?:audio|video)-trim|Trim\s+voice\s+note|Convert\s+note\s+audio/i.test(src);
}

test('Notes recorder and attachments keep audio and video trimming/converting parked', () => {
  for (const rel of ['notes/notes.js', 'notes/attachments.js', 'notes/recorder.js']) {
    const src = fs.readFileSync(path.join(REPO, rel), 'utf8');
    assert.equal(hasNotesMediaTrimConvertUi(src), false, `${rel} carries no parked trim/convert UI`);
  }
});

test('negative control flags parked audio trim button in Notes', () => {
  assert.equal(hasNotesMediaTrimConvertUi('<button data-notes-audio-trim="1">Trim voice note</button>'), true);
});
