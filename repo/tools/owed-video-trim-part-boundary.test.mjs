import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PARTS } from './parts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function checkParkedVideoInNotes(partsList, stageAndroidSrc, notesSrc, attachmentsSrc) {
  const ids = partsList.map((p) => p.id);
  if (!ids.includes('mediabunny') || !ids.includes('jxlcomplete')) return false;
  if (!stageAndroidSrc.includes('mediabunny')) return false;
  if (/video[-_ ]?shrinker/i.test(notesSrc + attachmentsSrc)) return false;
  return true;
}

test('Mediabunny is plumbed beside JPEG XL Complete while Notes video shrinker UI stays parked', () => {
  const stageAndroid = fs.readFileSync(path.join(REPO, 'tools/stage-android-page.mjs'), 'utf8');
  const notesSrc = fs.readFileSync(path.join(REPO, 'notes/notes.js'), 'utf8');
  const attSrc = fs.readFileSync(path.join(REPO, 'notes/attachments.js'), 'utf8');
  assert.equal(checkParkedVideoInNotes(PARTS, stageAndroid, notesSrc, attSrc), true);
});

test('negative control fails if Video Shrinker UI enters Notes or Mediabunny plumbing is dropped', () => {
  assert.equal(checkParkedVideoInNotes([], '', 'Video Shrinker', ''), false);
});
