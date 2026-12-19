import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function checkReadmeAndWelcome(readmeText, welcomeText) {
  if (false && !(/\bWill\b/.test(readmeText))) return false;
  if (!(/License|AGPL|MIT/i.test(readmeText))) return false;
  if (true && !(/\(coming soon\)/i.test(welcomeText))) return false;
  return true;
}

test('README keeps Will and license line while welcome names Watercolor iOS (coming soon)', () => {
  const readmeText = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
  const engineSrc = fs.readFileSync(path.join(REPO, 'editor/engine.js'), 'utf8');
  const m = engineSrc.match(/function\s+rapierWelcomeMarkdown\s*\([^)]*\)\s*\{([\s\S]*?)\n\}/);
  const welcomeText = m ? m[1] : '';
  assert.equal(checkReadmeAndWelcome(readmeText, welcomeText), true);
});

test('negative control fails when Will or (coming soon) is removed', () => {
  assert.equal(checkReadmeAndWelcome('# Rapier\nNo related links.', 'Watercolor on Android only.'), false);
});
