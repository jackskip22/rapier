// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {writeSignedPdf, buildSignedMarkdownPdf} from '../signature/pdf-writer.mjs';

test('signing-mode-in-1-3-0-has-both-routes-a-pdf-opened-in-rapier-sho', async () => {
	const strokes = [[[12, 18, 0], [48, 34, 30], [96, 16, 70]]];
	const mdPdf = await buildSignedMarkdownPdf({
		markdown: '# Service Agreement\n\nClient signature below.\n',
		boxes: [{id: 'sig-1', label: 'Client', pageIndex: 0, x: 72, y: 620, width: 180, height: 48, strokes}],
		signedAt: '2026-12-10T08:00:00Z',
		documentSha256: 'a'.repeat(64),
	});
	assert.ok(mdPdf instanceof Uint8Array && mdPdf.byteLength > 200, 'Markdown route exports signed PDF');
	assert.equal(new TextDecoder().decode(mdPdf.subarray(0, 5)), '%PDF-');

	const basePdf = await buildSignedMarkdownPdf({
		markdown: '# Lease\n\nSign on page 1.\n',
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
	const signedPdf = await writeSignedPdf(
		basePdf,
		[{id: 'sig-1', label: 'Tenant', pageIndex: 0, x: 72, y: 600, width: 180, height: 48, strokes}],
		{signedAt: '2026-12-10T08:05:00Z'}
	);
	assert.ok(signedPdf.byteLength > basePdf.byteLength, 'PDF route appends incremental signature update');
	assert.deepEqual(signedPdf.subarray(0, basePdf.byteLength), basePdf, 'Original PDF bytes stay intact at the start of the signed PDF');
});
