import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

const SYNC_DATE_RE = /\bSync\b[^.\n]{0,60}\b(?:ships?|launches?|arrives?|releasing|live\s+on)\s+(?:on\s+|in\s+)?(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?|\d{4}-\d{2}-\d{2}|Q[1-4]\s+202\d)/i;

test('public docs, welcome, Door, and sync UI quote no Sync 1.3.0 ship date', () => {
  for (const rel of ['README.md', 'editor/engine.js', 'door-worker.js', 'notes/sync-ui.js', 'llms.txt']) {
    const p = path.join(REPO, rel);
    if (!fs.existsSync(p)) continue;
    assert.doesNotMatch(fs.readFileSync(p, 'utf8'), SYNC_DATE_RE, `${rel} must quote no Sync ship date`);
  }
});

test('negative control catches a quoted Sync launch date', () => {
  assert.match('Rapier Sync ships on December 18, 2026.', SYNC_DATE_RE);
});
