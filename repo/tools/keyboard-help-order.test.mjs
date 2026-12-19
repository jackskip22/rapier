import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('editor-keyboard-help uses hidden so unpaired and empty pages do not read it first', () => {
	const ui = readFileSync(resolve(ROOT, 'editor/ui.html'), 'utf8');
	assert.match(ui, /id="editor-blocks"[\s\S]{0,160}aria-describedby="editor-keyboard-help"/);
	assert.match(ui, /id="source-textarea"[\s\S]{0,160}aria-describedby="editor-keyboard-help"/);
	const match = ui.match(/<span\s+id="editor-keyboard-help"([^>]*)>/);
	assert.ok(match);
	assert.match(match[1], /\bhidden\b/);
	assert.doesNotMatch(match[1], /\bsr-only\b/);
});
