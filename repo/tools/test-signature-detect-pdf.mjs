// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import '../agent/markdown-server.mjs';
import {findMarkdownSignatureBoxes} from '../signature/box.mjs';
import {
	detectMarkdownSignatures,
	applyDetectedMarkdownBoxes,
	detectPdfDocumentSignatures,
} from '../signature/detect.mjs';
import {writeSignedPdf} from '../signature/pdf-writer.mjs';

Promise.try ??= (fn, ...args) => new Promise(resolve => resolve(fn(...args)));
Uint8Array.prototype.toHex ??= function () { return Buffer.from(this).toString('hex'); };
Map.prototype.getOrInsertComputed ??= function (k, fn) { if (this.has(k)) return this.get(k); const v = fn(k); this.set(k, v); return v; };

let pdfjsLib = null;
async function getPdfJs() {
	if (!pdfjsLib) {
		globalThis.pdfjsWorker = await import('../dist/plugin-cache/rapier-pdf-build-pdf.worker.mjs');
		pdfjsLib = await import('../dist/plugin-cache/rapier-pdf-build-pdf.mjs');
	}
	return pdfjsLib;
}

const SAMPLE_SIG_1 = [
	[[18, 36, 0], [34, 12, 32], [48, 36, 65], [26, 25, 96], [68, 24, 130], [108, 34, 168]],
	[[22, 41, 210], [136, 38, 255]],
];
const SAMPLE_SIG_2 = [
	[[16, 32, 0], [28, 10, 28], [42, 34, 58], [64, 14, 92], [88, 34, 126], [124, 30, 164]],
];

function buildTwoPageTestPdf() {
	const page1Stream = [
		'BT /F1 16 Tf 72 720 Td (Independent Contractor Agreement) Tj ET',
		'BT /F1 11 Tf 72 680 Td (This agreement becomes effective once signed by both parties in duplicate.) Tj ET',
		'BT /F1 12 Tf 72 240 Td (Client Signature:) Tj ET',
		'0.75 w 185 238 m 410 238 l S',
	].join('\n');

	const page2Stream = [
		'BT /F1 12 Tf 72 520 Td (Sign here) Tj ET',
		'0.8 w 72 450 240 56 re S',
		'BT /F1 12 Tf 72 340 Td (Signed:) Tj ET',
		'140 338 220 0.8 re f',
	].join('\n');

	const objs = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
		'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
		'4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n',
		'5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
		`6 0 obj\n<< /Length ${page1Stream.length} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
		`7 0 obj\n<< /Length ${page2Stream.length} >>\nstream\n${page2Stream}\nendstream\nendobj\n`,
	];

	let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
	const parts = [Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
	let len = parts[0].length;
	const offsets = [0];
	for (const o of objs) {
		offsets.push(len);
		const b = Buffer.from(o, 'utf8');
		parts.push(b);
		len += b.length;
	}
	const xrefOffset = len;
	let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) {
		tail += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
	}
	tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	parts.push(Buffer.from(tail, 'utf8'));
	return new Uint8Array(Buffer.concat(parts));
}

test('Markdown detector finds signature lines, underscore runs, blank lines after labels, and table cells while skipping prose and code', async () => {
	const md = [
		'# Lease Addendum',
		'',
		'This lease is binding once signed by all tenants listed on the schedule.',
		'',
		'```markdown',
		'Signature: ________________',
		'```',
		'',
		'Tenant Signature: ____________________',
		'',
		'Sign here:',
		'',
		'Landlord Signed',
		'____________________',
		'',
		'| Party | Signature | Date |',
		'| --- | --- | --- |',
		'| Witness | _________ | 2026-12-08 |',
		'',
		'| Field | Entry |',
		'| --- | --- |',
		'| Co-signer Signature: | |',
		'',
	].join('\n');

	const found = detectMarkdownSignatures(md);
	assert.equal(found.length, 5, `expected 5 signature spots, got ${found.length}: ${JSON.stringify(found.map(f => [f.kind, f.label]))}`);
	assert.equal(found[0].kind, 'inline-line');
	assert.equal(found[0].label, 'Tenant Signature');
	assert.equal(found[1].kind, 'label-blank');
	assert.equal(found[1].label, 'Sign here');
	assert.equal(found[2].kind, 'label-underscore');
	assert.equal(found[2].label, 'Landlord Signed');
	assert.equal(found[3].kind, 'table-cell');
	assert.equal(found[3].label, 'Witness — Signature');
	assert.equal(found[4].kind, 'table-cell');
	assert.equal(found[4].label, 'Co-signer Signature');

	const signedMd = await applyDetectedMarkdownBoxes(md, [
		{...found[0], signed: true, date: '2026-12-08', strokes: SAMPLE_SIG_1},
		{...found[3], signed: true, date: '2026-12-08', strokes: SAMPLE_SIG_2},
	]);
	const boxes = findMarkdownSignatureBoxes(signedMd);
	assert.equal(boxes.length, 2);
	assert.equal(boxes[0].box.signed, true);
	assert.equal(boxes[0].box.label, 'Tenant Signature');
	assert.equal(boxes[1].box.signed, true);
	assert.equal(boxes[1].box.label, 'Witness — Signature');
	assert.ok(/\|\s*Witness\s*\|\s*!\[Witness — Signature\]\[[^\]]+\]\s*\|\s*2026-12-08\s*\|/.test(signedMd), 'table row remains valid single-line Markdown table syntax');
});

test('PDF detector finds drawn lines and rectangles near signature words while ignoring body prose', async () => {
	const pdfjs = await getPdfJs();
	const bytes = buildTwoPageTestPdf();
	const doc = await pdfjs.getDocument({data: bytes.slice(), isEvalSupported: false}).promise;
	assert.equal(doc.numPages, 2);

	const boxes = await detectPdfDocumentSignatures(doc, pdfjs.OPS);
	assert.equal(boxes.length, 3, `expected 3 boxes across 2 pages, got ${JSON.stringify(boxes)}`);

	assert.equal(boxes[0].pageIndex, 0);
	assert.equal(boxes[0].label, 'Client Signature');
	assert.ok(Math.abs(boxes[0].x - 185) <= 4 && Math.abs(boxes[0].width - 225) <= 4);

	assert.equal(boxes[1].pageIndex, 1);
	assert.equal(boxes[1].label, 'Sign here');
	assert.ok(Math.abs(boxes[1].x - 72) <= 3 && Math.abs(boxes[1].width - 240) <= 3 && Math.abs(boxes[1].height - 56) <= 3);

	assert.equal(boxes[2].pageIndex, 1);
	assert.equal(boxes[2].label, 'Signed');
	assert.ok(Math.abs(boxes[2].x - 140) <= 4 && Math.abs(boxes[2].width - 220) <= 4);
});

test('Incremental PDF writer keeps original bytes verbatim as prefix, passes qpdf --check, and reopens in pdf.js with vector strokes (classic xref + PDF 1.5 XRef/ObjStm + chained updates)', async () => {
	const pdfjs = await getPdfJs();
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rapier-pdf-sig-test-'));
	try {
		const original = buildTwoPageTestPdf();
		const origPath = path.join(tmpDir, 'original.pdf');
		fs.writeFileSync(origPath, original);
		execFileSync('/usr/bin/qpdf', ['--check', origPath], {stdio: 'pipe'});

		const beforeDoc = await pdfjs.getDocument({data: original.slice(), isEvalSupported: false}).promise;
		const beforeBoxes = await detectPdfDocumentSignatures(beforeDoc, pdfjs.OPS);
		const beforeOps1 = (await (await beforeDoc.getPage(1)).getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
		const beforeOps2 = (await (await beforeDoc.getPage(2)).getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;

		const signed1 = await writeSignedPdf(original, [
			{...beforeBoxes[0], strokes: SAMPLE_SIG_1, svgWidth: 160, svgHeight: 50},
		]);
		assert.ok(signed1.length > original.length, 'incremental update appended bytes');
		assert.equal(
			Buffer.compare(Buffer.from(signed1.subarray(0, original.length)), Buffer.from(original)),
			0,
			'prefix of signed PDF is byte-for-byte identical to original PDF'
		);
		const signed1Path = path.join(tmpDir, 'signed1.pdf');
		fs.writeFileSync(signed1Path, signed1);
		execFileSync('/usr/bin/qpdf', ['--check', signed1Path], {stdio: 'pipe'});

		const signed2 = await writeSignedPdf(signed1, [
			{...beforeBoxes[1], strokes: SAMPLE_SIG_2, svgWidth: 160, svgHeight: 50},
		]);
		assert.equal(
			Buffer.compare(Buffer.from(signed2.subarray(0, signed1.length)), Buffer.from(signed1)),
			0,
			'chained incremental update preserves prior signed PDF byte-for-byte as prefix'
		);
		const signed2Path = path.join(tmpDir, 'signed2.pdf');
		fs.writeFileSync(signed2Path, signed2);
		execFileSync('/usr/bin/qpdf', ['--check', signed2Path], {stdio: 'pipe'});

		const afterDoc = await pdfjs.getDocument({data: signed2.slice(), isEvalSupported: false}).promise;
		assert.equal(afterDoc.numPages, 2);
		const p1 = await afterDoc.getPage(1);
		const p2 = await afterDoc.getPage(2);
		const p1Text = (await p1.getTextContent()).items.map(i => i.str).join(' ');
		assert.ok(p1Text.includes('Independent Contractor Agreement'));
		const afterOps1 = (await p1.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
		const afterOps2 = (await p2.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
		assert.equal(afterOps1, beforeOps1 + SAMPLE_SIG_1.length, 'page 1 gained exact vector strokes from signature 1');
		assert.equal(afterOps2, beforeOps2 + SAMPLE_SIG_2.length, 'page 2 gained exact vector strokes from signature 2');

		const xrefStmPath = path.join(tmpDir, 'xref-stream.pdf');
		execFileSync('/usr/bin/qpdf', ['--object-streams=generate', origPath, xrefStmPath], {stdio: 'pipe'});
		const xrefOrig = new Uint8Array(fs.readFileSync(xrefStmPath));
		const xrefSigned = await writeSignedPdf(xrefOrig, [
			{...beforeBoxes[0], strokes: SAMPLE_SIG_1, svgWidth: 160, svgHeight: 50},
			{...beforeBoxes[2], strokes: SAMPLE_SIG_2, svgWidth: 160, svgHeight: 50},
		]);
		assert.equal(
			Buffer.compare(Buffer.from(xrefSigned.subarray(0, xrefOrig.length)), Buffer.from(xrefOrig)),
			0,
			'PDF 1.5+ XRef-stream incremental update preserves original bytes verbatim as prefix'
		);
		const xrefSignedPath = path.join(tmpDir, 'xref-stream-signed.pdf');
		fs.writeFileSync(xrefSignedPath, xrefSigned);
		execFileSync('/usr/bin/qpdf', ['--check', xrefSignedPath], {stdio: 'pipe'});

		const xrefDoc = await pdfjs.getDocument({data: xrefSigned.slice(), isEvalSupported: false}).promise;
		assert.equal(xrefDoc.numPages, 2);
		const xp1Ops = (await (await xrefDoc.getPage(1)).getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
		assert.equal(xp1Ops, beforeOps1 + SAMPLE_SIG_1.length, 'PDF 1.5+ ObjStm signed page 1 reopens in pdf.js with vector signature strokes');
	} finally {
		fs.rmSync(tmpDir, {recursive: true, force: true});
	}
});
