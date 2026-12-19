import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('editor-keyboard-help states that Enter returns to the document without semicolons', () => {
	const ui = readFileSync(resolve(ROOT, 'editor/ui.html'), 'utf8');
	const match = ui.match(/<span\s+id="editor-keyboard-help"[^>]*>([^<]+)<\/span>/);
	assert.ok(match);
	assert.match(match[1], /Press Escape, then Tab to leave the editor/);
	assert.match(match[1], /Enter to return to the document/);
	assert.equal(match[1].includes(';'), false);
});
