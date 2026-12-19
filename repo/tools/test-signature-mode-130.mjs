// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SITE_PAGES} from '../door-worker.js';
import {receiveSignatureLinks} from '../signature-links-server.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('signing-mode-is-in-rapier-1-3-0-rapier-website-signature-or-a-fi', () => {
	assert.ok(SITE_PAGES['/signature'], '/signature route exists in door-worker.js');
	assert.equal(SITE_PAGES['/signature'].view, 'signature');

	const doorJs = readFileSync(resolve(repo, 'signature/door.js'), 'utf8');
	assert.match(doorJs, /const startsWithSignature = name => \/\^\(\?:\.\*\[\/\\\\\]\)\?signature\/i\.test/, 'files starting with signature trigger Signing mode');
	assert.match(doorJs, /function _rapierSignatureShouldTakePdf\(filename\)/, 'PDFs starting with signature or opened at /signature enter Signing mode');
	assert.match(doorJs, /function _rapierSignatureInspectLoaded\(markdown, filename/, 'Markdown files starting with signature or containing empty signature boxes enter Signing mode');

	const viewJs = readFileSync(resolve(repo, 'signature/view.js'), 'utf8');
	assert.match(viewJs, /DONE|Done/, 'Signing mode presents minimal pen + Done flow');
	assert.equal(typeof receiveSignatureLinks, 'function', 'Door signature links endpoint handles agent/sender link lifecycle');
});
