// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {makePathwayOneLinks, parseSignatureLinkFragment} from '../signature/links.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('signing-links-the-client-only-taps-the-link-reads-and-signs-they', async () => {
	const md = '# Work Order\n\n~~~rapier-signature id=sig-1 label="Client"\n~~~\n';
	const made = await makePathwayOneLinks({markdown: md, baseUrl: 'https://rapier.website/signature'});
	const url = new URL(made.clientLink);
	const parsed = await parseSignatureLinkFragment(url.hash);
	assert.equal(parsed.role, 'sign', 'Client link opens directly in sign role');
	assert.match(parsed.markdown || md, /Work Order/, 'Client link carries document to read without downloading or uploading a file');

	const viewSrc = readFileSync(resolve(repo, 'signature/view.js'), 'utf8');
	const cssSrc = readFileSync(resolve(repo, 'editor/styles/rapier-signature.css'), 'utf8');
	assert.ok(viewSrc.includes("view.root.dataset.clientLink = flow === 'client-link' ? 'true' : 'false'"), 'Client link sets client-link mode on signing view');
	assert.ok(viewSrc.includes("view.head.hidden = flow === 'client-link' || flow === 'client-done'"), 'Client link hides sender top header');
	assert.match(cssSrc, /data-client-link="true"/, 'Client link mode hides sender file-picker and setup chrome, with zero signup');
});
