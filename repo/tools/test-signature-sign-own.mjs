// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import '../agent/markdown-server.mjs';
import {
	extractPdfPagePrimitives,
	detectPdfPageSignatureBoxes,
	detectPdfPageTextFields,
} from '../signature/detect.mjs';
import {writeSignedPdf} from '../signature/pdf-writer.mjs';
import {
	CdpBrowser,
	bootSignaturePage,
	buildCursivePadStrokes,
	drawStrokesOnPad,
} from './test-signature-journeys.mjs';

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

export function buildTwoPageFormPdf() {
	const page1Stream = [
		'BT /F1 18 Tf 72 720 Td (Equipment Checkout Form) Tj ET',
		'BT /F1 11 Tf 72 686 Td (Complete your details, add notes, and sign below.) Tj ET',
		'BT /F1 11 Tf 72 644 Td (Full Name:) Tj ET',
		'0.6 w 148 636 220 22 re S',
		'BT /F1 11 Tf 72 604 Td (Department:) Tj ET',
		'0.6 w 148 596 220 22 re S',
		'BT /F1 11 Tf 72 564 Td (Date:) Tj ET',
		'0.6 w 148 562 m 300 562 l S',
		'BT /F1 12 Tf 72 470 Td (Borrower Signature:) Tj ET',
		'0.75 w 195 468 m 425 468 l S',
	].join('\n');

	const page2Stream = [
		'BT /F1 16 Tf 72 720 Td (Return & Condition Notes) Tj ET',
		'BT /F1 11 Tf 72 686 Td (Add any remarks or notes for return handoff below.) Tj ET',
		'BT /F1 12 Tf 72 470 Td (Sign here) Tj ET',
		'0.8 w 72 400 230 52 re S',
	].join('\n');

	const objs = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [8 0 R 9 0 R] >> >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
		'3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R /Annots [8 0 R 9 0 R] >>\nendobj\n',
		'4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n',
		'5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
		`6 0 obj\n<< /Length ${page1Stream.length} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
		`7 0 obj\n<< /Length ${page2Stream.length} >>\nstream\n${page2Stream}\nendstream\nendobj\n`,
		'8 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (FullName) /TU (Full Name) /Rect [148 636 368 658] /V (Draft User) /DA (/Helv 11 Tf 0 g) >>\nendobj\n',
		'9 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Tx /T (Department) /TU (Department) /Rect [148 596 368 618] /DA (/Helv 11 Tf 0 g) >>\nendobj\n',
	];

	const header = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
	const parts = [header];
	let len = header.length;
	const offsets = [0];
	for (const o of objs) {
		offsets.push(len);
		const b = Buffer.from(o, 'utf8');
		parts.push(b);
		len += b.length;
	}
	const xrefOffset = len;
	let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) tail += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
	tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
	parts.push(Buffer.from(tail, 'utf8'));
	return new Uint8Array(Buffer.concat(parts));
}

function buildRotatedPdf(rotateDeg = 90) {
	const stream = 'BT /F1 14 Tf 72 520 Td (Rotated Sheet) Tj ET';
	const objs = [
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
		`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate ${rotateDeg} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
		'4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
		`5 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
	];
	const header = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
	const parts = [header];
	let len = header.length;
	const offsets = [0];
	for (const o of objs) {
		offsets.push(len);
		const b = Buffer.from(o, 'utf8');
		parts.push(b);
		len += b.length;
	}
	let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) tail += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
	tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
	parts.push(Buffer.from(tail, 'utf8'));
	return new Uint8Array(Buffer.concat(parts));
}

if (process.env.RAPIER_NO_AUTORUN !== '1') {
test('PDF detector + incremental writer round-trip signatures, free text boxes, AcroForm text fields, and rotated pages without altering original bytes', async () => {
	const pdfjs = await getPdfJs();
	const original = buildTwoPageFormPdf();
	const beforeDoc = await pdfjs.getDocument({data: original.slice(), isEvalSupported: false}).promise;
	assert.equal(beforeDoc.numPages, 2);

	const p1Before = await beforeDoc.getPage(1);
	const p2Before = await beforeDoc.getPage(2);
	const prim1 = await extractPdfPagePrimitives(p1Before, pdfjs.OPS);
	const prim2 = await extractPdfPagePrimitives(p2Before, pdfjs.OPS);
	const sigs1 = detectPdfPageSignatureBoxes(prim1, 0, 1);
	const sigs2 = detectPdfPageSignatureBoxes(prim2, 1, sigs1.length + 1);
	const fields1 = detectPdfPageTextFields(prim1, 0, 1);
	const fields2 = detectPdfPageTextFields(prim2, 1, fields1.length + 1);

	assert.equal(sigs1.length, 1, 'page 1 has 1 detected signature box');
	assert.equal(sigs2.length, 1, 'page 2 has 1 detected signature box');
	assert.equal(fields1.length, 2, 'page 1 has 2 detected AcroForm text fields');
	assert.equal(fields2.length, 0, 'page 2 has 0 AcroForm text fields');
	assert.equal(fields1[0].fieldName, 'FullName');
	assert.equal(fields1[0].value, 'Draft User');
	assert.equal(fields1[1].fieldName, 'Department');
	assert.equal(fields1[1].value, '');

	const beforeOps1 = (await p1Before.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
	const beforeOps2 = (await p2Before.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;

	const signed = await writeSignedPdf(
		original,
		[
			{...sigs1[0], strokes: SAMPLE_SIG_1, svgWidth: 160, svgHeight: 50},
			{pageIndex: 1, x: 340, y: 200, width: 180, height: 46, strokes: SAMPLE_SIG_2, svgWidth: 160, svgHeight: 50},
		],
		{signedAt: '2026-12-09T03:15:00.000Z'},
		[
			{...fields1[0], text: 'Maya Chen', isFormField: true, dirty: true},
			{...fields1[1], text: 'Field Ops', isFormField: true, dirty: true},
			{pageIndex: 0, x: 150, y: 212, width: 140, height: 24, fontSize: 12, text: '2026-12-09'},
			{pageIndex: 1, x: 72, y: 150, width: 280, height: 44, fontSize: 11, text: 'Checked battery health\nAll cables included'},
		]
	);

	assert.equal(
		Buffer.compare(Buffer.from(signed.subarray(0, original.length)), Buffer.from(original)),
		0,
		'original PDF prefix stays untouched'
	);

	const afterDoc = await pdfjs.getDocument({data: signed.slice(), isEvalSupported: false}).promise;
	assert.equal(afterDoc.numPages, 2);
	const p1After = await afterDoc.getPage(1);
	const p2After = await afterDoc.getPage(2);

	const p1Items = (await p1After.getTextContent()).items;
	const p2Items = (await p2After.getTextContent()).items;
	const p1Text = p1Items.map(i => i.str).join(' ');
	const p2Text = p2Items.map(i => i.str).join(' ');

	assert.ok(p1Text.includes('Equipment Checkout Form'), 'page 1 original heading intact');
	assert.ok(p1Text.includes('Borrower Signature:'), 'page 1 original label intact');
	assert.ok(p1Text.includes('Maya Chen'), 'page 1 edited form field text present');
	assert.ok(p1Text.includes('Field Ops'), 'page 1 filled empty form field text present');
	assert.ok(p1Text.includes('2026-12-09'), 'page 1 free text box present');

	const dateItem = p1Items.find(i => i.str.includes('2026-12-09'));
	assert.ok(Math.abs(dateItem.transform[4] - 152) <= 2, `date text X near 152 (got ${dateItem.transform[4]})`);
	assert.ok(Math.abs(dateItem.transform[5] - (792 - (212 + 2 + 12 * 0.88))) <= 2, `date text Y matches viewport coord (got ${dateItem.transform[5]})`);

	assert.ok(p2Text.includes('Return & Condition Notes'), 'page 2 original heading intact');
	assert.ok(p2Text.includes('Checked battery health'), 'page 2 multi-line text line 1 present');
	assert.ok(p2Text.includes('All cables included'), 'page 2 multi-line text line 2 present');

	const afterOps1 = (await p1After.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
	const afterOps2 = (await p2After.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
	assert.equal(afterOps1, beforeOps1 + SAMPLE_SIG_1.length, 'page 1 gained exact signature vector paths');
	assert.equal(afterOps2, beforeOps2 + SAMPLE_SIG_2.length, 'page 2 gained exact free-spot signature vector paths');

	const afterAnns1 = await p1After.getAnnotations();
	assert.equal(afterAnns1.find(a => a.fieldName === 'FullName')?.fieldValue, 'Maya Chen');
	assert.equal(afterAnns1.find(a => a.fieldName === 'Department')?.fieldValue, 'Field Ops');

	const rotOrig = buildRotatedPdf(90);
	const rotSigned = await writeSignedPdf(rotOrig, [], null, [
		{pageIndex: 0, x: 100, y: 120, width: 200, height: 24, fontSize: 12, text: 'Rotated Label'},
	]);
	assert.equal(Buffer.compare(Buffer.from(rotSigned.subarray(0, rotOrig.length)), Buffer.from(rotOrig)), 0);
	const rotDoc = await pdfjs.getDocument({data: rotSigned.slice(), isEvalSupported: false}).promise;
	const rotPage = await rotDoc.getPage(1);
	const rotItem = (await rotPage.getTextContent()).items.find(i => i.str.includes('Rotated Label'));
	assert.ok(rotItem, 'rotated page carries typed text');
	assert.ok(Math.abs(rotItem.transform[1] - 12) <= 0.5 && Math.abs(rotItem.transform[2] + 12) <= 0.5, 'rotated 90deg text matrix stays upright');
});

test('Chromium E2E: Sign your own document (PDF with form fields + detected box + free spot + two text boxes + move/resize/delete + non-PDF .md) sends zero network requests and reads back right', async () => {
	const pdfjs = await getPdfJs();
	const browser = await new CdpBrowser().start();
	try {
		const page = await browser.newPage({width: 1280, height: 800, dpr: 2, mobile: false, dark: false});
		const outbound = [];
		const onNetworkMsg = msg => {
			if (msg.method === 'Network.requestWillBeSent') {
				const u = String(msg.params?.request?.url || '');
				if (u && !u.startsWith('http://localhost/') && !u.startsWith('blob:') && !u.startsWith('data:')) {
					outbound.push(u);
				}
				if (u.includes('/signature/s/')) outbound.push(u);
			}
		};
		browser.listeners.add(onNetworkMsg);
		try {
			await bootSignaturePage(page, {dark: false});

			const choiceInfo = await page.evaluate(`(() => {
				const choices = document.querySelector('.rapier-signature-empty > .rapier-signature-choices:not(.rapier-signature-send)');
				const beta = choices?.querySelector('.rapier-signature-beta');
				const buttons = [...(choices?.querySelectorAll(':scope > [data-action]') || [])];
				const p2Input = document.querySelector('[data-action="pathway-two"] input[type="file"]');
				const ownInput = document.querySelector('[data-action="sign-own"] input[type="file"]');
				const styles = buttons.map(b => {
					const cs = getComputedStyle(b);
					return {
						action: b.dataset.action,
						text: b.textContent.trim(),
						radius: cs.borderRadius,
						shadow: cs.boxShadow,
						borderTop: cs.borderTopWidth,
						height: Math.round(b.getBoundingClientRect().height),
					};
				});
				return {
					betaText: beta?.textContent?.trim() || '',
					styles,
					sameAccept: p2Input?.accept === ownInput?.accept && Boolean(ownInput?.accept),
				};
			})()`);

			assert.equal(choiceInfo.betaText, 'BETA');
			assert.equal(choiceInfo.styles.length, 2, 'choice screen shows the two pathways under BETA');
			assert.deepEqual(
				choiceInfo.styles.map(s => s.action),
				['sign-own', 'send-for-signing']
			);
			assert.equal(choiceInfo.styles[0].text, 'SIGN A DOCUMENT');
			assert.equal(choiceInfo.styles[1].text, 'SEND FOR SIGNING');
			assert.equal(choiceInfo.sameAccept, true, 'sign-own accepts the exact same file formats as pathway-two');
			for (const s of choiceInfo.styles) {
				assert.equal(s.radius, '0px', `${s.action} has square corners`);
				assert.equal(s.shadow, 'none', `${s.action} has zero shadow`);
				assert.equal(s.borderTop, '0px', `${s.action} has zero border`);
				assert.ok(s.height >= 56, `${s.action} is at least 56px tall`);
			}

			const pdfBytes = buildTwoPageFormPdf();
			const pdfB64 = Buffer.from(pdfBytes).toString('base64');
			const openedState = await page.evaluate(`(async () => {
				const bin = Uint8Array.from(atob(${JSON.stringify(pdfB64)}), c => c.charCodeAt(0));
				const file = new File([bin], 'checkout-form.pdf', {type: 'application/pdf'});
				await _rapierSignaturePart.openSignOwnFile(file);
				return {
					mode: _rapierSignaturePart.mode(),
					flow: _rapierSignaturePart.flow(),
					tool: _rapierSignaturePart.tool(),
					boxes: _rapierSignaturePart.boxes(),
					textBoxes: _rapierSignaturePart.textBoxes(),
					p2DockHidden: !document.querySelector('.rapier-signature-p2-dock') || document.querySelector('.rapier-signature-p2-dock').hidden,
					typeBtnVisible: !document.querySelector('[data-action="sign-own-tool-text"]')?.hidden,
					signBtnVisible: !document.querySelector('[data-action="sign-own-tool-sign"]')?.hidden,
				};
			})()`);

			assert.equal(openedState.mode, 'pdf');
			assert.equal(openedState.flow, 'sign-own');
			assert.equal(openedState.tool, 'text');
			assert.equal(openedState.p2DockHidden, true, 'Cloudflare/Apple dock stays hidden in sign-own');
			assert.equal(openedState.typeBtnVisible, true, 'TYPE tool button visible');
			assert.equal(openedState.signBtnVisible, true, 'SIGN tool button visible');
			assert.equal(openedState.boxes.length, 2, 'detected 2 signature boxes across 2 pages');
			assert.equal(openedState.textBoxes.length, 2, 'detected 2 AcroForm text fields on page 1');
			assert.equal(openedState.textBoxes[0].fieldName, 'FullName');
			assert.equal(openedState.textBoxes[0].text, 'Draft User');

			await page.evaluate(`(() => {
				const nameEl = document.querySelector('.rapier-signature-text[data-field-name="FullName"] .rapier-signature-text-input');
				const deptEl = document.querySelector('.rapier-signature-text[data-field-name="Department"] .rapier-signature-text-input');
				nameEl.focus();
				nameEl.value = 'Maya Chen';
				nameEl.dispatchEvent(new Event('input', {bubbles: true}));
				deptEl.focus();
				deptEl.value = 'Field Ops';
				deptEl.dispatchEvent(new Event('input', {bubbles: true}));
				deptEl.blur();
			})()`);

			const textEditCheck = await page.evaluate(`(() => {
				const p1 = document.querySelector('.rapier-signature-page[data-page-index="0"]');
				const r1 = p1.getBoundingClientRect();
				const tapPage = (el, fx, fy) => {
					const r = el.getBoundingClientRect();
					const cx = r.left + r.width * fx;
					const cy = r.top + r.height * fy;
					el.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: cx, clientY: cy}));
					el.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: cx, clientY: cy}));
				};
				tapPage(p1, 0.25, 0.28);
				const firstId = _rapierSignaturePart.activeTextId();
				const firstInput = document.querySelector('.rapier-signature-text[data-text-id="' + firstId + '"] .rapier-signature-text-input');
				firstInput.value = '2026-12-09';
				firstInput.dispatchEvent(new Event('input', {bubbles: true}));
				const beforeMove = _rapierSignaturePart.textBoxes().find(t => t.id === firstId);
				_rapierSignaturePart.moveTextBox(firstId, {x: 152, y: 214});
				_rapierSignaturePart.resizeTextBox(firstId, {width: 150, height: 28});
				const afterMove = _rapierSignaturePart.textBoxes().find(t => t.id === firstId);

				tapPage(p1, 0.65, 0.28);
				const tempId = _rapierSignaturePart.activeTextId();
				const tempInput = document.querySelector('.rapier-signature-text[data-text-id="' + tempId + '"] .rapier-signature-text-input');
				tempInput.value = 'To Delete';
				tempInput.dispatchEvent(new Event('input', {bubbles: true}));
				document.querySelector('.rapier-signature-text[data-text-id="' + tempId + '"] .rapier-signature-text-delete').click();
				const tempStillExists = _rapierSignaturePart.textBoxes().some(t => t.id === tempId);

				const p2 = document.querySelector('.rapier-signature-page[data-page-index="1"]');
				p2.scrollIntoView({block: 'center'});
				tapPage(p2, 0.14, 0.22);
				const secondId = _rapierSignaturePart.activeTextId();
				const secondInput = document.querySelector('.rapier-signature-text[data-text-id="' + secondId + '"] .rapier-signature-text-input');
				secondInput.value = 'Approved for handoff';
				secondInput.dispatchEvent(new Event('input', {bubbles: true}));
				secondInput.blur();

				return {
					firstId,
					beforeMoveX: beforeMove?.x,
					afterMoveX: afterMove?.x,
					afterResizeW: afterMove?.width,
					tempStillExists,
					secondId,
					textCount: _rapierSignaturePart.textBoxes().length,
				};
			})()`);

			assert.ok(textEditCheck.firstId, 'tap on page 1 placed a text box');
			assert.equal(textEditCheck.afterMoveX, 152, 'text box moved to x=152');
			assert.equal(textEditCheck.afterResizeW, 150, 'text box resized to width=150');
			assert.equal(textEditCheck.tempStillExists, false, 'delete button removed temporary text box');
			assert.ok(textEditCheck.secondId, 'tap on page 2 placed second text box');
			assert.equal(textEditCheck.textCount, 4, '2 form fields + 2 typed free text boxes remain');

			const cursive = buildCursivePadStrokes();
			await page.evaluate(`(() => {
				const boxEl = document.querySelector('.rapier-signature-page[data-page-index="0"] .rapier-signature-box');
				boxEl.scrollIntoView({block: 'center'});
				boxEl.click();
			})()`);
			assert.equal(await page.evaluate('_rapierSignaturePart.isPadOpen()'), true, 'tapping detected box opens signing pad');
			await drawStrokesOnPad(page, cursive);
			await page.evaluate(`document.querySelector('[data-action="signature-place"]').click()`);
			assert.equal(await page.evaluate('_rapierSignaturePart.isPadOpen()'), false, 'pad closes after signing in sign-own');

			await page.evaluate(`(() => {
				document.querySelector('[data-action="sign-own-tool-sign"]').click();
				const p2 = document.querySelector('.rapier-signature-page[data-page-index="1"]');
				p2.scrollIntoView({block: 'center'});
				const r = p2.getBoundingClientRect();
				const cx = r.left + r.width * 0.65;
				const cy = r.top + r.height * 0.35;
				p2.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: cx, clientY: cy}));
				p2.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, button: 0, clientX: cx, clientY: cy}));
			})()`);
			assert.equal(await page.evaluate('_rapierSignaturePart.isPadOpen()'), true, 'tapping free spot with SIGN tool opens signing pad');
			await drawStrokesOnPad(page, cursive.slice(0, 2));
			await page.evaluate(`document.querySelector('[data-action="signature-place"]').click()`);

			const barCheck = await page.evaluate(`(() => ({
				nextHidden: document.querySelector('[data-action="signature-next"]').hidden,
				doneText: document.querySelector('[data-action="signature-done"]').textContent,
				doneState: document.querySelector('[data-action="signature-done"]').dataset.state,
			}))()`);
			assert.equal(barCheck.nextHidden, false, 'NEXT stays available while an unsigned box remains');
			assert.equal(barCheck.doneText, 'DONE', 'DONE is immediately available once user has signed/typed');
			assert.equal(barCheck.doneState, 'done');

			const savedInfo = await page.evaluate(`(async () => {
				let eventDetail = null;
				window.addEventListener('rapier:signature-pdf-saved', e => { eventDetail = {name: e.detail.name, size: e.detail.bytes.length}; }, {once: true});
				document.querySelector('[data-action="signature-done"]').click();
				const deadline = Date.now() + 8000;
				while (!eventDetail && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
				const saved = _rapierSignaturePart.lastSavedPdf();
				let bin = '';
				for (let i = 0; i < saved.bytes.length; i += 32768) bin += String.fromCharCode(...saved.bytes.subarray(i, i + 32768));
				return {name: saved.name, eventDetail, b64: btoa(bin)};
			})()`);

			assert.equal(savedInfo.name, 'checkout-form-signed.pdf');
			assert.ok(savedInfo.eventDetail, 'rapier:signature-pdf-saved fired');
			const savedBytes = new Uint8Array(Buffer.from(savedInfo.b64, 'base64'));
			assert.equal(
				Buffer.compare(Buffer.from(savedBytes.subarray(0, pdfBytes.length)), Buffer.from(pdfBytes)),
				0,
				'saved PDF keeps original PDF bytes untouched at prefix'
			);

			const origDoc = await pdfjs.getDocument({data: pdfBytes.slice(), isEvalSupported: false}).promise;
			const baseOps1 = (await (await origDoc.getPage(1)).getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
			const baseOps2 = (await (await origDoc.getPage(2)).getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;

			const readBackDoc = await pdfjs.getDocument({data: savedBytes.slice(), isEvalSupported: false}).promise;
			assert.equal(readBackDoc.numPages, 2);
			const rbP1 = await readBackDoc.getPage(1);
			const rbP2 = await readBackDoc.getPage(2);
			const rbP1Text = (await rbP1.getTextContent()).items.map(i => i.str).join(' ');
			const rbP2Text = (await rbP2.getTextContent()).items.map(i => i.str).join(' ');
			assert.ok(rbP1Text.includes('Equipment Checkout Form'), 'page 1 original text unchanged');
			assert.ok(rbP1Text.includes('Maya Chen'), 'page 1 edited form field persisted');
			assert.ok(rbP1Text.includes('Field Ops'), 'page 1 filled empty form field persisted');
			assert.ok(rbP1Text.includes('2026-12-09'), 'page 1 free text box persisted');
			assert.ok(rbP2Text.includes('Return & Condition Notes'), 'page 2 original text unchanged');
			assert.ok(rbP2Text.includes('Approved for handoff'), 'page 2 free text box persisted');

			const rbOps1 = (await rbP1.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
			const rbOps2 = (await rbP2.getOperatorList()).fnArray.filter(op => op === pdfjs.OPS.constructPath).length;
			assert.equal(rbOps1, baseOps1 + cursive.length, 'page 1 carries detected-box signature strokes');
			assert.equal(rbOps2, baseOps2 + 2, 'page 2 carries free-spot signature strokes');

			const mdSavedB64 = await page.evaluate(`(async () => {
				const md = '# Simple Receipt\\n\\nReceived laptop charger in good order.\\n\\nClient Signature: _______________________\\n';
				const file = new File([md], 'receipt.md', {type: 'text/markdown'});
				await _rapierSignaturePart.openSignOwnFile(file);
				const boxCount = _rapierSignaturePart.boxes().length;
				const tid = _rapierSignaturePart.addTextBox({pageIndex: 0, x: 54, y: 190, width: 180, height: 24, fontSize: 11, focus: false});
				_rapierSignaturePart.setTextBoxValue(tid, 'Serial #RPR-42');
				const boxEl = document.querySelector('.rapier-signature-box');
				boxEl.click();
				return {boxCount, mode: _rapierSignaturePart.mode(), flow: _rapierSignaturePart.flow()};
			})()`);
			assert.equal(mdSavedB64.mode, 'pdf');
			assert.equal(mdSavedB64.flow, 'sign-own');
			assert.equal(mdSavedB64.boxCount, 1, 'Markdown signature line detected on converted PDF');
			await drawStrokesOnPad(page, cursive.slice(0, 2));
			await page.evaluate(`document.querySelector('[data-action="signature-place"]').click()`);
			const mdPdfInfo = await page.evaluate(`(async () => {
				await _rapierSignaturePart.done();
				const saved = _rapierSignaturePart.lastSavedPdf();
				let bin = '';
				for (let i = 0; i < saved.bytes.length; i += 32768) bin += String.fromCharCode(...saved.bytes.subarray(i, i + 32768));
				return {name: saved.name, b64: btoa(bin)};
			})()`);
			assert.equal(mdPdfInfo.name, 'receipt-signed.pdf');
			const mdDoc = await pdfjs.getDocument({data: new Uint8Array(Buffer.from(mdPdfInfo.b64, 'base64')), isEvalSupported: false}).promise;
			const mdText = (await (await mdDoc.getPage(1)).getTextContent()).items.map(i => i.str).join(' ');
			assert.ok(mdText.includes('Simple Receipt'), 'converted Markdown heading in saved PDF');
			assert.ok(mdText.includes('Serial #RPR-42'), 'typed text box in converted Markdown saved PDF');

			assert.deepEqual(outbound, [], 'zero network requests leave the device in sign-own');
			assert.deepEqual(page.pageErrors, [], 'zero uncaught browser errors');
		} finally {
			browser.listeners.delete(onNetworkMsg);
			await page.dispose();
		}

		const phone = await browser.newPage({width: 390, height: 844, dpr: 2, mobile: true, dark: false});
		try {
			await bootSignaturePage(phone, {dark: false});
			const pdfB64 = Buffer.from(buildTwoPageFormPdf()).toString('base64');
			const phoneResult = await phone.evaluate(`(async () => {
				const bin = Uint8Array.from(atob(${JSON.stringify(pdfB64)}), c => c.charCodeAt(0));
				await _rapierSignaturePart.openSignOwnFile(new File([bin], 'phone-form.pdf', {type: 'application/pdf'}));
				const p1 = document.querySelector('.rapier-signature-page[data-page-index="0"]');
				const pr = p1.getBoundingClientRect();
				const cx = pr.left + pr.width * 0.28;
				const cy = pr.top + pr.height * 0.30;
				p1.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, clientX: cx, clientY: cy}));
				p1.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0, clientX: cx, clientY: cy}));
				const tid = _rapierSignaturePart.activeTextId();
				const wrap = document.querySelector('.rapier-signature-text[data-text-id="' + tid + '"]');
				const input = wrap.querySelector('.rapier-signature-text-input');
				input.value = 'Phone Note';
				input.dispatchEvent(new Event('input', {bubbles: true}));
				const before = _rapierSignaturePart.textBoxes().find(t => t.id === tid);
				const formInput = document.querySelector('.rapier-signature-text[data-field-name="FullName"] .rapier-signature-text-input');
				const formWrap = formInput.closest('.rapier-signature-text');
				const formBoxH = formWrap.getBoundingClientRect().height;
				const formInputH = formInput.getBoundingClientRect().height;
				const formFontPx = parseFloat(getComputedStyle(formInput).fontSize);

				const moveBtn = wrap.querySelector('.rapier-signature-text-move');
				const mr = moveBtn.getBoundingClientRect();
				moveBtn.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0, clientX: mr.left + 6, clientY: mr.top + 6}));
				moveBtn.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, cancelable: true, pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0, clientX: mr.left + 46, clientY: mr.top + 26}));
				moveBtn.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 2, pointerType: 'touch', isPrimary: true, button: 0, clientX: mr.left + 46, clientY: mr.top + 26}));
				const afterMove = _rapierSignaturePart.textBoxes().find(t => t.id === tid);

				const resizeEl = wrap.querySelector('.rapier-signature-text-resize');
				const rr = resizeEl.getBoundingClientRect();
				resizeEl.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 3, pointerType: 'touch', isPrimary: true, button: 0, clientX: rr.left + 4, clientY: rr.top + 4}));
				resizeEl.dispatchEvent(new PointerEvent('pointermove', {bubbles: true, cancelable: true, pointerId: 3, pointerType: 'touch', isPrimary: true, button: 0, clientX: rr.left + 34, clientY: rr.top + 14}));
				resizeEl.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 3, pointerType: 'touch', isPrimary: true, button: 0, clientX: rr.left + 34, clientY: rr.top + 14}));
				const afterResize = _rapierSignaturePart.textBoxes().find(t => t.id === tid);

				const boxesBefore = _rapierSignaturePart.boxes().length;
				document.querySelector('[data-action="sign-own-tool-sign"]').click();
				p1.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true, cancelable: true, pointerId: 4, pointerType: 'touch', isPrimary: true, button: 0, clientX: pr.left + pr.width * 0.65, clientY: pr.top + pr.height * 0.72}));
				p1.dispatchEvent(new PointerEvent('pointerup', {bubbles: true, cancelable: true, pointerId: 4, pointerType: 'touch', isPrimary: true, button: 0, clientX: pr.left + pr.width * 0.65, clientY: pr.top + pr.height * 0.72}));
				const padOpened = _rapierSignaturePart.isPadOpen();
				_rapierSignaturePart.closePad();
				const boxesAfterCancel = _rapierSignaturePart.boxes().length;

				return {
					pageWidth: Math.round(pr.width),
					formBoxH,
					formInputH,
					formFontPx,
					movedDx: Math.round(afterMove.x - before.x),
					movedDy: Math.round(afterMove.y - before.y),
					resizedDw: Math.round(afterResize.width - afterMove.width),
					resizedDh: Math.round(afterResize.height - afterMove.height),
					fontGrew: afterResize.fontSize > before.fontSize,
					padOpened,
					boxesBefore,
					boxesAfterCancel,
				};
			})()`);

			assert.ok(phoneResult.pageWidth >= 375 && phoneResult.pageWidth <= 390, `phone PDF spans width (${phoneResult.pageWidth}px)`);
			assert.ok(Math.abs(phoneResult.formInputH - phoneResult.formBoxH) <= 2, `phone form input matches box height (${phoneResult.formInputH} vs ${phoneResult.formBoxH})`);
			assert.ok(phoneResult.formFontPx < 10, `phone form input font scales to PDF points (${phoneResult.formFontPx}px, not global 16px)`);
			assert.ok(phoneResult.movedDx > 30 && phoneResult.movedDy > 15, `touch drag moved text box (${phoneResult.movedDx}, ${phoneResult.movedDy})`);
			assert.ok(phoneResult.resizedDw > 20 && phoneResult.resizedDh > 8, `touch drag resized text box (${phoneResult.resizedDw}, ${phoneResult.resizedDh})`);
			assert.equal(phoneResult.fontGrew, true, 'vertical corner resize scales single-line text size');
			assert.equal(phoneResult.padOpened, true);
			assert.equal(phoneResult.boxesAfterCancel, phoneResult.boxesBefore, 'canceling pad removes temporary free-spot signature box');
			assert.deepEqual(phone.pageErrors, [], 'zero browser errors on phone');
		} finally {
			await phone.dispose();
		}
	} finally {
		await browser.close();
	}
});
}
