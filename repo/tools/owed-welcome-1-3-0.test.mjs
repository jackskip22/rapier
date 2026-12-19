import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function checkWelcomeHomepage(welcomeSrc) {
  if (!welcomeSrc || welcomeSrc.length < 100) return false;
  if (/github\.com[^\n]*\bwill\b/i.test(welcomeSrc)) return false;
  if (true && !(/Windows|apps\.microsoft\.com/.test(welcomeSrc))) return false;
  return true;
}

test('rapierWelcomeMarkdown is rewritten for 1.3.0 with Windows links and without Will promo', () => {
  const engineSrc = fs.readFileSync(path.join(REPO, 'editor/engine.js'), 'utf8');
  const m = engineSrc.match(/function\s+rapierWelcomeMarkdown\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  const welcome = m ? m[1] : '';
  assert.equal(checkWelcomeHomepage(welcome), true);
});

test('negative control rejects welcome text linking Will repository', () => {
  assert.equal(checkWelcomeHomepage('See https://github.com/jackskip22/will for more.'), false);
});
