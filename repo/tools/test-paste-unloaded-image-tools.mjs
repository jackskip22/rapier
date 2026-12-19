// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('paste.js never reads an image tool name bare inside typeof', () => {
	const source = fs.readFileSync(path.join(ROOT, 'editor/paste.js'), 'utf8');
	assert.doesNotMatch(source, /typeof \([^)]*\?\s*_rapierPaste(Vector|Raster)Image\s*:/, 'typeof of a ternary evaluates the bare name');
	assert.ok(/typeof _rapierPasteVectorImage/.test(source) && /typeof _rapierPasteRasterImage/.test(source));
});

test('build reserves page globals other code installs', () => {
	const source = fs.readFileSync(path.join(ROOT, 'tools/build.mjs'), 'utf8');
	assert.match(source, /PAGE_GLOBALS_OF_OTHERS = \[[^\]]*'axe'/);
});
