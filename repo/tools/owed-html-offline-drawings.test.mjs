import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function verifyOfflineShell(htmlText, readerExists, flowchartExists) {
  if (!htmlText || !readerExists || !flowchartExists) return false;
  if (/id="rapier-part-[a-z0-9-]*"/.test(htmlText)) return false;
  return htmlText.length < 2_200_000;
}

test('rapier.html carries no inline fetched-part payloads and keeps offline drawing and flowchart display', () => {
  const htmlText = fs.readFileSync(path.join(REPO, 'rapier.html'), 'utf8');
  const readerExists = fs.existsSync(path.join(REPO, 'draw/reader.js'));
  const flowchartExists = fs.existsSync(path.join(REPO, 'draw/flowchart.mjs'));
  assert.equal(verifyOfflineShell(htmlText, readerExists, flowchartExists), true);
});

test('negative control rejects inlined fetched-part script tags inside rapier.html', () => {
  assert.equal(verifyOfflineShell('<script id="rapier-part-notes"></script>', true, true), false);
});
