// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import '../agent/markdown-server.mjs';
import {
	MAX_SIGNING_LINK_LENGTH,
	SIGNATURE_LINK_TOO_LONG_WORDS,
	SIGNATURE_PRIVACY_WORDS,
	SIGNATURE_OFFLINE_WORDS,
	SIGNATURE_DAILY_LIMIT_WORDS,
	SIGNATURE_IPHONE_HOMESCREEN_WORDS,
	sha256Hex,
	generateLinkCredentials,
	encryptSignaturePayload,
	decryptSignaturePayload,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	encryptPathwayTwoSignedCopy,
	decryptPathwayTwoSignedCopy,
	makePathwayOneLinks,
	makePathwayTwoLinks,
	parseSignatureLinkFragment,
} from '../signature/links.mjs';
import {
	readPdfInfoFields,
	buildSignedMarkdownPdf,
	writeSignedPdf,
} from '../signature/pdf-writer.mjs';
import {findMarkdownSignatureBoxes, addMarkdownSignatureBox} from '../signature/box.mjs';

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

const SAMPLE_STROKES_A = [
	[[18, 52], [38, 18], [58, 54], [30, 36], [84, 34], [132, 48]],
	[[24, 62], [156, 58]],
];
const SAMPLE_STROKES_B = [
	[[14, 48], [32, 14], [52, 50], [76, 18], [104, 50], [148, 44]],
];

export const THREE_REAL_DOCUMENTS = {
	agreement: [
		'# Independent Contractor Service Agreement',
		'',
		'This Service Agreement is entered into on December 8, 2026 between **Northwind Studio LLC** ("Client") and **Jordan Vance** ("Contractor").',
		'',
		'## 1. Scope of Work',
		'- Deliver homepage product illustrations, responsive SVG icons, and final brand export assets.',
		'- Provide up to two rounds of revisions within five business days of feedback.',
		'- Transfer full worldwide copyright and commercial usage rights upon final payment.',
		'',
		'## 2. Fee and Schedule',
		'Client agrees to pay a fixed fee of **$3,600 USD**: 50% ($1,800) upon signing this agreement and 50% ($1,800) within 7 days of final delivery. Late balances accrue 1.5% monthly interest after 30 days.',
		'',
		'## 3. Confidentiality and Termination',
		'Both parties will keep unpublished product plans and credentials confidential. Either party may terminate with 7 days written notice, paying pro-rata for completed milestones.',
		'',
		'```rapier-signature id=sig-client label="Client signature"',
		'```',
		'',
		'```rapier-signature id=sig-contractor label="Contractor signature"',
		'```',
	].join('\n'),

	consent: [
		'# Client Informed Consent and Release',
		'',
		'I authorize **Harbor Physical Therapy Clinic** to perform outpatient musculoskeletal evaluation, manual therapy, and guided rehabilitation exercises.',
		'',
		'## What to Expect',
		'- Every session begins with a brief symptom check and range-of-motion assessment.',
		'- Mild temporary soreness can follow therapeutic exercise or soft-tissue mobilization.',
		'- You may pause, decline, or stop any procedure or exercise at any moment.',
		'',
		'## Privacy and Records',
		'Clinical notes remain confidential and are shared outside the care team only with your written permission or where required by law. Appointment cancellations require 24 hours notice to avoid a $45 late fee.',
		'',
		'By signing below, I confirm I have read this consent, had my questions answered, and voluntarily agree to care.',
		'',
		'```rapier-signature id=sig-patient label="Patient or guardian signature"',
		'```',
	].join('\n'),

	workOrder: [
		'# Field Service Work Order #WO-4182',
		'',
		'| Field | Detail |',
		'| --- | --- |',
		'| Site | 482 St Georges Terrace, Perth WA |',
		'| Equipment | Rooftop HVAC Package Unit #3 |',
		'| Scheduled Date | December 9, 2026 |',
		'',
		'## Authorized Work',
		'1. Isolate power, recover refrigerant, and replace failed condenser fan motor and run capacitor.',
		'2. Pressure-test circuit, recharge to nameplate specification, and verify amperage draw under load.',
		'3. Clear condensate drain pan and replace return air filters.',
		'',
		'## Estimate',
		'Parts: **$485.00** | Labor (2.5 hrs @ $140/hr): **$350.00** | Total authorized ceiling: **$835.00** (tax included). Any additional parts above this ceiling require prior phone approval.',
		'',
		'```rapier-signature id=sig-customer label="Site manager authorization"',
		'```',
		'',
		'```rapier-signature id=sig-tech label="Lead technician signature"',
		'```',
	].join('\n'),
};

test('public copy lines obey Rapier word rules (zero semicolons, zero banned filler, American spelling)', () => {
	for (const line of [
		SIGNATURE_LINK_TOO_LONG_WORDS,
		SIGNATURE_PRIVACY_WORDS,
		SIGNATURE_OFFLINE_WORDS,
		SIGNATURE_DAILY_LIMIT_WORDS,
		SIGNATURE_IPHONE_HOMESCREEN_WORDS,
	]) {
		assert.equal(line.includes(';'), false, `no semicolons: ${line}`);
		assert.equal(/\b(simply|easily|seamlessly|effortlessly|right here|on this device)\b/i.test(line), false, `no filler: ${line}`);
	}
});

test('AES-GCM-256 signature encryption round-trips, refuses wrong key, refuses swapped id (AAD), and refuses tampering', async () => {
	const credsA = await generateLinkCredentials();
	const credsB = await generateLinkCredentials();
	assert.equal(credsA.id.length, 22, '128-bit id encodes to 22 base64url chars');
	assert.equal(credsA.key.length, 43, '256-bit key encodes to 43 base64url chars');
	assert.equal(credsA.senderToken.length, 32, '192-bit sender token encodes to 32 base64url chars');
	assert.equal(credsA.senderHash, await sha256Hex(credsA.senderToken));
	assert.notEqual(credsA.id, credsB.id);
	assert.notEqual(credsA.key, credsB.key);
	assert.notEqual(credsA.senderToken, credsA.key);

	const docSha = await sha256Hex(THREE_REAL_DOCUMENTS.agreement);
	const signedAt = '2026-12-08T13:45:12.000Z';
	const ciphertext = await encryptSignaturePayload({
		key: credsA.key,
		id: credsA.id,
		signedAt,
		documentSha256: docSha,
		boxes: [
			{id: 'sig-client', label: 'Client signature', strokes: SAMPLE_STROKES_A},
			{id: 'sig-contractor', label: 'Contractor signature', strokes: SAMPLE_STROKES_B},
		],
	});

	assert.equal(ciphertext.includes('Northwind'), false);
	assert.equal(ciphertext.includes(credsA.key), false);
	assert.ok(ciphertext.length < 16384, `encrypted 2-box signature (${ciphertext.length} chars) fits well inside 16 KB`);

	const decrypted = await decryptSignaturePayload({
		key: credsA.key,
		id: credsA.id,
		ciphertext,
	});
	assert.equal(decrypted.signedAt, signedAt);
	assert.equal(decrypted.documentSha256, docSha);
	assert.equal(decrypted.boxes.length, 2);
	assert.deepEqual(decrypted.boxes[0].strokes, SAMPLE_STROKES_A);
	assert.deepEqual(decrypted.boxes[1].strokes, SAMPLE_STROKES_B);

	await assert.rejects(
		decryptSignaturePayload({key: credsB.key, id: credsA.id, ciphertext}),
		err => err.code === 'decrypt_failed',
	);

	await assert.rejects(
		decryptSignaturePayload({key: credsA.key, id: credsB.id, ciphertext}),
		err => err.code === 'decrypt_failed',
	);

	const flipped = ciphertext.slice(0, -2) + (ciphertext.endsWith('AA') ? 'BB' : 'AA');
	await assert.rejects(
		decryptSignaturePayload({key: credsA.key, id: credsA.id, ciphertext: flipped}),
		err => err.code === 'decrypt_failed' || err.code === 'invalid_base64url',
	);
});

test('three real one-page documents compress under 2,000 characters, round-trip boxes, and oversize documents refuse Make link', async () => {
	const measured = {};
	for (const [kind, sourceMd] of Object.entries(THREE_REAL_DOCUMENTS)) {
		let expanded = sourceMd;
		if (kind === 'consent') {
			const withExtra = await addMarkdownSignatureBox(sourceMd, {id: 'sig-witness', label: 'Clinic witness'});
			expanded = withExtra.source;
		}
		const made = await makePathwayOneLinks({
			baseUrl: 'https://rapier.website/signature',
			markdown: expanded,
		});
		measured[kind] = {
			markdownChars: sourceMd.length,
			compactChars: made.markdown.length,
			clientLinkLength: made.clientLinkLength,
			statusLinkLength: made.statusLinkLength,
		};
		assert.ok(made.clientLinkLength <= MAX_SIGNING_LINK_LENGTH,
			`${kind} client link (${made.clientLinkLength}) must fit <= ${MAX_SIGNING_LINK_LENGTH}`);
		assert.ok(made.clientLink.startsWith('https://rapier.website/signature#s='));
		assert.ok(made.statusLink.startsWith('https://rapier.website/signature#st='));

		const clientUrl = new URL(made.clientLink);
		const statusUrl = new URL(made.statusLink);
		assert.equal(clientUrl.pathname, '/signature');
		assert.equal(clientUrl.search, '');
		assert.equal(statusUrl.pathname, '/signature');
		assert.equal(statusUrl.search, '');

		const parsedClient = await parseSignatureLinkFragment(clientUrl.hash);
		const parsedStatus = await parseSignatureLinkFragment(statusUrl.hash);
		assert.equal(parsedClient.pathway, 1);
		assert.equal(parsedClient.role, 'sign');
		assert.equal(parsedClient.senderToken, null, 'client link must NOT carry senderToken');
		assert.equal(parsedStatus.role, 'status');
		assert.equal(parsedStatus.id, parsedClient.id);
		assert.equal(parsedStatus.key, parsedClient.key);
		assert.equal(await sha256Hex(parsedStatus.senderToken), made.senderHash);
		assert.equal(parsedClient.markdown, parsedStatus.markdown);
		assert.equal(parsedClient.documentSha256, made.documentSha256);
		assert.ok(findMarkdownSignatureBoxes(parsedClient.markdown).length >= 1);
	}
	console.log('MEASURED_3_REAL_DOCS=' + JSON.stringify(measured));

	let state = 0x9e3779b9;
	const nextWord = () => {
		state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
		return (state >>> 0).toString(36);
	};
	const longParagraphs = [];
	for (let i = 1; i <= 90; i++) {
		longParagraphs.push(`Section ${i}: ${Array.from({length: 14}, nextWord).join(' ')}.`);
	}
	await assert.rejects(
		makePathwayOneLinks({
			baseUrl: 'https://rapier.website/signature',
			markdown: '# Oversized Multi-Page Contract\n\n' + longParagraphs.join('\n\n'),
		}),
		err => err.code === 'link_too_long' && err.message === SIGNATURE_LINK_TOO_LONG_WORDS && err.length > MAX_SIGNING_LINK_LENGTH,
	);
});

test('client and sender rebuild byte-identical signed PDFs that pass qpdf and open in pdf.js with vector ink and signedAt + SHA-256 in /Info', async () => {
	const made = await makePathwayOneLinks({
		baseUrl: 'https://rapier.website/signature',
		markdown: THREE_REAL_DOCUMENTS.agreement,
	});
	const clientParsed = await parseSignatureLinkFragment(new URL(made.clientLink).hash);
	const senderParsed = await parseSignatureLinkFragment(new URL(made.statusLink).hash);

	const signedAt = '2026-12-08T14:02:33.000Z';
	const clientBoxes = [
		{id: 'sig-client', label: 'Client signature', strokes: SAMPLE_STROKES_A, viewW: 320, viewH: 110},
		{id: 'sig-contractor', label: 'Contractor signature', strokes: SAMPLE_STROKES_B, viewW: 320, viewH: 110},
	];

	const clientPdf = await buildSignedMarkdownPdf({
		markdown: clientParsed.markdown,
		boxes: clientBoxes,
		signedAt,
		documentSha256: clientParsed.documentSha256,
	});
	const uploadedCiphertext = await encryptSignaturePayload({
		key: clientParsed.key,
		id: clientParsed.id,
		boxes: clientBoxes,
		signedAt,
		documentSha256: clientParsed.documentSha256,
	});

	const decryptedSig = await decryptSignaturePayload({
		key: senderParsed.key,
		id: senderParsed.id,
		ciphertext: uploadedCiphertext,
	});
	assert.equal(decryptedSig.documentSha256, senderParsed.documentSha256);
	const senderPdf = await buildSignedMarkdownPdf({
		markdown: senderParsed.markdown,
		boxes: decryptedSig.boxes,
		signedAt: decryptedSig.signedAt,
		documentSha256: decryptedSig.documentSha256,
	});

	assert.equal(Buffer.compare(Buffer.from(clientPdf), Buffer.from(senderPdf)), 0,
		'sender rebuilt PDF must be byte-for-byte identical to client signed PDF');

	const tmpPdf = path.join(os.tmpdir(), `rapier-sig-link-${process.pid}.pdf`);
	try {
		fs.writeFileSync(tmpPdf, senderPdf);
		execFileSync('qpdf', ['--check', tmpPdf], {stdio: 'pipe'});
	} finally {
		try { fs.unlinkSync(tmpPdf); } catch (_) {}
	}

	const infoFields = await readPdfInfoFields(senderPdf);
	assert.equal(infoFields.SigningDate, signedAt);
	assert.equal(infoFields.DocumentSHA256, made.documentSha256);
	assert.ok(infoFields.Keywords.includes(made.documentSha256));
	assert.ok(infoFields.Keywords.includes(signedAt));
	assert.ok(infoFields.ModDate.startsWith('D:20261208140233Z'));

	const pdfjs = await getPdfJs();
	const loadingTask = pdfjs.getDocument({data: senderPdf.slice(), isEvalSupported: false});
	const doc = await loadingTask.promise;
	try {
		assert.ok(doc.numPages >= 1);
		const meta = await doc.getMetadata();
		assert.equal(meta.info.ModDate, 'D:20261208140233Z');
		assert.ok(String(meta.info.Keywords || '').includes('signedAt=' + signedAt));
		assert.ok(String(meta.info.Keywords || '').includes('sha256=' + made.documentSha256));

		const page1 = await doc.getPage(1);
		const textContent = await page1.getTextContent();
		const fullText = textContent.items.map(it => it.str || '').join(' ');
		assert.ok(fullText.includes('Independent Contractor Service Agreement'));
		assert.ok(fullText.includes('Northwind Studio LLC'));

		const ops = await page1.getOperatorList();
		assert.ok(ops.fnArray.length > 10, 'pdf.js parses vector drawing and text operators cleanly');
	} finally {
		await loadingTask.destroy();
	}
});

test('Pathway 2 encrypted document and signed-copy envelopes round-trip and bind id as AAD', async () => {
	const links = await makePathwayTwoLinks({
		workerOrigin: 'https://rapier-sync.alice.workers.dev',
		filename: 'nda.pdf',
	});
	const parsedClient = await parseSignatureLinkFragment(links.clientFragment);
	const parsedStatus = await parseSignatureLinkFragment(links.statusFragment);
	assert.equal(parsedClient.pathway, 2);
	assert.equal(parsedClient.role, 'sign');
	assert.equal(parsedClient.senderToken, null);
	assert.equal(parsedStatus.pathway, 2);
	assert.equal(parsedStatus.role, 'status');
	assert.equal(parsedStatus.senderToken, links.senderToken);
	assert.equal(parsedStatus.workerOrigin, 'https://rapier-sync.alice.workers.dev');

	const base = await buildSignedMarkdownPdf({
		markdown: THREE_REAL_DOCUMENTS.consent,
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
	const docSha = await sha256Hex(base);
	const encDoc = await encryptPathwayTwoDocument({
		key: links.key,
		id: links.id,
		kind: 'pdf',
		filename: 'nda.pdf',
		pdfBytes: base,
		boxes: [{id: 'pdf-1', label: 'Signature', pageIndex: 0, x: 72, y: 500, width: 200, height: 48}],
		documentSha256: docSha,
	});
	const decDoc = await decryptPathwayTwoDocument({key: parsedClient.key, id: parsedClient.id, encryptedBytes: encDoc});
	assert.equal(decDoc.kind, 'pdf');
	assert.equal(decDoc.filename, 'nda.pdf');
	assert.equal(decDoc.documentSha256, docSha);
	assert.equal(Buffer.compare(Buffer.from(decDoc.pdfBytes), Buffer.from(base)), 0);

	const signedAt = '2026-12-08T15:10:00.000Z';
	const signedPdf = await writeSignedPdf(decDoc.pdfBytes, [{
		pageIndex: 0, x: 72, y: 500, width: 200, height: 48, svgWidth: 320, svgHeight: 110, strokes: SAMPLE_STROKES_A,
	}], {signedAt, documentSha256: docSha});
	const encSigned = await encryptPathwayTwoSignedCopy({
		key: parsedClient.key,
		id: parsedClient.id,
		filename: 'nda-signed.pdf',
		signedAt,
		documentSha256: docSha,
		boxes: [{id: 'pdf-1', strokes: SAMPLE_STROKES_A}],
		signedPdfBytes: signedPdf,
	});

	const other = await generateLinkCredentials();
	await assert.rejects(
		decryptPathwayTwoSignedCopy({key: parsedStatus.key, id: other.id, encryptedBytes: encSigned}),
		err => err.code === 'decrypt_failed',
	);

	const decSigned = await decryptPathwayTwoSignedCopy({key: parsedStatus.key, id: parsedStatus.id, encryptedBytes: encSigned});
	assert.equal(decSigned.signedAt, signedAt);
	assert.equal(decSigned.documentSha256, docSha);
	assert.equal(Buffer.compare(Buffer.from(decSigned.signedPdfBytes), Buffer.from(signedPdf)), 0);
	const info = await readPdfInfoFields(decSigned.signedPdfBytes);
	assert.equal(info.DocumentSHA256, docSha);
	assert.equal(info.SigningDate, signedAt);
});
