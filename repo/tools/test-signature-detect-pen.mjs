// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import '../agent/markdown-server.mjs';
import {detectMarkdownSignatures, applyDetectedMarkdownBoxes} from '../signature/detect.mjs';
import {findMarkdownSignatureBoxes} from '../signature/box.mjs';
import {signingPenPath, SIGNING_PEN_OPTIONS} from '../draw/pen-path.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('signing-mode-simple-code-finds-signature-lines-and-boxes-in-a-do', async () => {
	const sample = '# Agreement\n\nAgreed by client:\n\nSignature: ______________________\n';
	const detected = detectMarkdownSignatures(sample);
	assert.ok(detected.length >= 1, 'Simple detector finds signature line in document');
	const applied = await applyDetectedMarkdownBoxes(sample, detected);
	const boxes = findMarkdownSignatureBoxes(applied);
	assert.equal(boxes.length, detected.length, 'Detected line becomes tappable signature box');

	const penSrc = readFileSync(resolve(repo, 'draw/pen-path.mjs'), 'utf8');
	assert.ok(SIGNING_PEN_OPTIONS.thinning > 0 && SIGNING_PEN_OPTIONS.thinning < 0.6, 'Pen width variation is turned down a little, not off');
	assert.ok(penSrc.includes('const taper = signing || !preset.taper || length < nib ? 0 : nib * preset.taper;'), 'Signing pen removes pointy taper for rounder marker-like ends');
	const svgPath = signingPenPath([[10, 20, 0], [50, 25, 25], [95, 18, 55]]);
	assert.ok(svgPath.startsWith('M'), 'Pen emits smooth SVG path');
});
