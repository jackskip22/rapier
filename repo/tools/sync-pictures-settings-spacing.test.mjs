// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('Settings notes sync stack spaces Cloudflare, Apple, Microsoft and Other Sync Options uniformly', () => {
	const css = readFileSync(resolve(repoRoot, 'editor/styles/rapier-source.css'), 'utf8');
	assert.match(css, /#settings-notes-section\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;[^}]*gap:\s*var\(--space-2\)/);
});
