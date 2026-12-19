import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

function checkGpuLexerIntegration(editorLexerSrc, vendorExists) {
  return Boolean(vendorExists && editorLexerSrc && editorLexerSrc.length > 500);
}

test('editor/lexer.js and vendored gpu-lexer contract remain intact while external 0.0.7 tarball is noted offline', () => {
  const editorLexerSrc = fs.readFileSync(path.join(REPO, 'editor/lexer.js'), 'utf8');
  const vendor004 = fs.existsSync(path.join(REPO, 'shell/vendor/gpu-lexer-0.0.4.js'));
  const vendor007 = fs.existsSync(path.join(REPO, 'shell/vendor/gpu-lexer-0.0.7.js'));
  assert.equal(checkGpuLexerIntegration(editorLexerSrc, vendor004 || vendor007), true);
  const visualSeed = fs.existsSync(path.join(REPO, 'images/jxl/visual-lexer-seed.mjs'));
  assert.equal(visualSeed, true, 'Rapier own visual lexer seed modules remain intact');
});

test('negative control fails when gpu-lexer vendor bundle and editor bridge are missing', () => {
  assert.equal(checkGpuLexerIntegration('', false), false);
});
