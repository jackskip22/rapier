import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function verifyDocumentCards({ notesJs, engineJs, uiHtml, notesCss }) {
  const combined = notesJs + '\n' + engineJs + '\n' + uiHtml + '\n' + notesCss;
  return (
    notesJs.includes('rapier-notes-card__doc-strip') &&
    /document/i.test(notesJs) &&
    notesJs.includes('rapier-notes-card__doc-page') &&
    notesCss.includes('rapier-notes-card__doc-strip') &&
    /save note/i.test(combined) &&
    /save as/i.test(combined)
  );
}

test('Rapier documents live in Notes as DOCUMENT strip cards with Save note and Save as', () => {
  const notesJs = fs.readFileSync(path.join(REPO, 'notes/notes.js'), 'utf8');
  const engineJs = fs.readFileSync(path.join(REPO, 'editor/engine.js'), 'utf8');
  const uiHtml = fs.readFileSync(path.join(REPO, 'editor/ui.html'), 'utf8');
  const notesCss = fs.readFileSync(path.join(REPO, 'editor/styles/rapier-notes.css'), 'utf8');
  assert.equal(verifyDocumentCards({ notesJs, engineJs, uiHtml, notesCss }), true);
});

test('negative control fails if DOCUMENT card strip or Save note action is missing', () => {
  assert.equal(verifyDocumentCards({ notesJs: '', engineJs: '', uiHtml: '', notesCss: '' }), false);
});
