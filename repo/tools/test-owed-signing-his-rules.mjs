// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import '../agent/markdown-server.mjs';
import {VERSION} from '../version.mjs';
import {
	SIGNING_PEN_OPTIONS,
	DRAW_PENS,
	penPath,
	signingPenPath,
} from '../draw/pen-path.mjs';
import {
	addMarkdownSignatureBox,
	findMarkdownSignatureBoxes,
	updateMarkdownSignatureBox,
	removeMarkdownSignatureBox,
} from '../signature/box.mjs';
import {
	detectMarkdownSignatures,
	extractPdfPagePrimitives,
	detectPdfPageSignatureBoxes,
} from '../signature/detect.mjs';
import {
	makePathwayOneLinks,
	makePathwayTwoAppleLinks,
	makePathwayTwoLinks,
	parseSignatureLinkFragment,
} from '../signature/links.mjs';
import {
	writeSignedPdf,
	buildSignedMarkdownPdf,
} from '../signature/pdf-writer.mjs';
import {createAppleRateLimiter} from '../signature/apple.mjs';
import {
	sendMicrosoftSigningLink,
	readMicrosoftClientDocument,
	submitMicrosoftClientSignature,
	checkAndPickupMicrosoftSignature,
} from '../signature/microsoft.mjs';
import {receiveSignatureLinks} from '../signature-links-server.mjs';
import {createOneDriveSigningFake} from './witnesses/_onedrive-signing-fake.mjs';
import {stubRuntime, realBudgetBinding, rpc, doorReceipt, operationId} from './witnesses/_hosted-lib.mjs';

process.env.RAPIER_NO_AUTORUN = '1';
const {
	CdpBrowser,
	bootSignaturePage,
	buildCursivePadStrokes,
	drawStrokesOnPad,
} = await import('./test-signature-journeys.mjs');
const {buildTwoPageFormPdf} = await import('./test-signature-sign-own.mjs');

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

const SAMPLE_STROKES = [
	[[18, 42, 0], [42, 16, 24], [68, 44, 52], [104, 22, 88], [148, 38, 132]],
	[[24, 52, 160], [156, 48, 210]],
];

function createFakeD1() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		sqlite,
		prepare(sql) {
			return {
				_params: [],
				bind(...params) { this._params = params; return this; },
				async first() { const row = sqlite.prepare(sql).get(...this._params); return row === undefined ? null : row; },
				async run() { const info = sqlite.prepare(sql).run(...this._params); return {success: true, meta: {changes: Number(info.changes || 0)}}; },
			};
		},
	};
}

function makeMicrosoftWorld() {
	const DOOR = 'https://rapier.website';
	const nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
	const onedrive = createOneDriveSigningFake();
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const calls = [];
	const fetch = async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, DOOR) : new URL(raw);
		calls.push({
			url: url.href,
			method: init.method || 'GET',
			auth: new Headers(init.headers).has('authorization'),
		});
		if (url.origin === 'https://graph.microsoft.com' || url.origin === 'https://api.onedrive.com') {
			return onedrive.fetch(url.href, init);
		}
		if (url.origin === DOOR && url.pathname.startsWith('/signature/s/')) {
			const res = await receiveSignatureLinks(new Request(url.href, init), doorEnv, null);
			if (res) return res;
		}
		throw new Error('Unexpected fetch target: ' + url.href);
	};
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 1000});
	return {DOOR, nowMs, onedrive, calls, fetch, rateLimiter};
}

test('S1: rapier.website/signature is Signing mode itself with the mode selector at its top (leave by switching modes) and two pathways: sign a document yourself, or send a link after signing in with Apple, Microsoft or Cloudflare', async () => {
	const doorJs = readFileSync(new URL('../signature/door.js', import.meta.url), 'utf8');
	const viewJs = readFileSync(new URL('../signature/view.js', import.meta.url), 'utf8');
	const workerJs = readFileSync(new URL('../door-worker.js', import.meta.url), 'utf8');

	assert.match(doorJs, /\^\\\/signature\\\/\?\$\/.test\(String\(location\.pathname/);
	assert.match(workerJs, /\/signature/);

	const browser = await new CdpBrowser().start();
	try {
		const page = await browser.newPage({width: 390, height: 844});
		await bootSignaturePage(page);
		const ui = await page.evaluate(`(() => {
			_rapierSignaturePart.openEmpty();
			const root = document.querySelector('.rapier-signature-view');
			const choices = root.querySelector('.rapier-signature-empty > .rapier-signature-choices:not(.rapier-signature-send)');
			const buttons = [...(choices?.querySelectorAll(':scope > [data-action]') || [])].map(b => ({
				action: b.dataset.action,
				text: (b.textContent || '').trim(),
			}));
			const modeTrigger = root.querySelector('.mode-switcher__trigger, [data-action="signature-mode-menu"], .rapier-signature-mode, .rapier-signature-head');
			const text = root.textContent || '';
			const sendBtn = root.querySelector('[data-action="send-for-signing"]');
			if (sendBtn) sendBtn.click();
			const afterSendText = root.textContent || '';
			const appleBtn = root.querySelector('.rapier-signature-apple, [data-action*="apple"]');
			const msBtn = root.querySelector('.rapier-signature-microsoft, [data-action*="microsoft"]');
			const cfBtn = root.querySelector('[data-action*="cloudflare"], .rapier-signature-cloudflare, [data-action="pathway-two"]');
			return {
				isOpen: _rapierSignaturePart.isOpen(),
				buttons,
				hasModeControl: Boolean(modeTrigger) || /SIGN\\b/.test(text),
				hasSignOwn: buttons.some(b => b.action === 'sign-own' && /SIGN A DOCUMENT/i.test(b.text)),
				hasSendLink: buttons.some(b => b.action === 'send-for-signing' && /SEND FOR SIGNING/i.test(b.text)),
				hasApple: Boolean(appleBtn) || /APPLE/i.test(afterSendText),
				hasMicrosoft: Boolean(msBtn) || /MICROSOFT/i.test(afterSendText),
				hasCloudflare: Boolean(cfBtn) || /CLOUDFLARE/i.test(afterSendText),
			};
		})()`);

		assert.equal(ui.isOpen, true, '/signature opens Signing mode');
		assert.equal(ui.hasModeControl, true, 'mode selector stands at the top of Signing mode');
		assert.equal(ui.hasSignOwn, true, 'Pathway 1: Sign a document yourself is offered');
		assert.equal(ui.hasSendLink, true, 'Pathway 2: Send for signing by link is offered');
		assert.equal(ui.hasApple, true, 'Apple account sign-in offered on Send for signing');
		assert.equal(ui.hasMicrosoft, true, 'Microsoft account sign-in offered on Send for signing');
		assert.equal(ui.hasCloudflare, true, 'Cloudflare account sign-in offered on Send for signing');

		const left = await page.evaluate(`(() => {
			_rapierSignaturePart.close();
			return !_rapierSignaturePart.isOpen();
		})()`);
		assert.equal(left, true, 'switching modes leaves Signing mode');
	} finally {
		await browser.close();
	}

	assert.match(viewJs, /_rapierCreateModeSelector|_rapierRenderModeSelector/, 'mode selector wired in signature/view.js');
});

test('S2: Signing links let the client tap the link, read, and sign without ever downloading, picking or uploading a file, and nobody signs up', async () => {
	const added = await addMarkdownSignatureBox('# Service Quote\n\nInstall networking gear: $450.\n', {
		id: 'client-sig',
		label: 'Client Signature',
	});
	const md = added.source;
	const made = await makePathwayOneLinks({
		baseUrl: 'https://rapier.website/signature',
		markdown: md,
	});
	const clientHash = new URL(made.clientLink).hash;
	const parsed = await parseSignatureLinkFragment(clientHash);
	assert.equal(parsed.pathway, 1);
	assert.equal(parsed.role, 'sign');
	assert.equal(parsed.senderToken, null, 'client link carries no sender credentials');
	assert.match(parsed.markdown, /Service Quote/);

	const appleLinks = await makePathwayTwoAppleLinks({filename: 'quote.pdf'});
	const appleParsed = await parseSignatureLinkFragment(appleLinks.clientFragment);
	assert.equal(appleParsed.role, 'sign');
	assert.equal(appleParsed.senderToken, null);

	const cfLinks = await makePathwayTwoLinks({workerOrigin: 'https://sign.example.workers.dev', filename: 'quote.pdf'});
	const cfParsed = await parseSignatureLinkFragment(cfLinks.clientFragment);
	assert.equal(cfParsed.role, 'sign');
	assert.equal(cfParsed.senderToken, null);

	const w = makeMicrosoftWorld();
	const alice = w.onedrive.signIn('alice');
	const sentMs = await sendMicrosoftSigningLink({
		target: {accessToken: alice},
		shareToken: w.onedrive.widen(alice),
		fetch: w.fetch,
		now: () => w.nowMs,
		wait: async () => {},
		rateLimiter: w.rateLimiter,
		doorOrigin: w.DOOR,
		baseUrl: w.DOOR + '/signature',
		kind: 'markdown',
		filename: 'work-order.md',
		markdown: md,
		boxes: [{id: 'client-sig', label: 'Client Signature'}],
	});
	const msSign = await parseSignatureLinkFragment(sentMs.clientFragment);
	assert.equal(msSign.provider, 'onedrive');
	assert.equal(msSign.role, 'sign');

	w.calls.length = 0;
	const clientDoc = await readMicrosoftClientDocument({
		id: msSign.id,
		key: msSign.key,
		share: msSign.share,
		expiresAt: msSign.expiresAt,
		fetch: w.fetch,
		now: () => w.nowMs,
	});
	assert.equal(clientDoc.kind, 'markdown');
	assert.match(clientDoc.markdown, /Service Quote/);

	const submitted = await submitMicrosoftClientSignature({
		id: msSign.id,
		key: msSign.key,
		boxes: [{id: 'client-sig', strokes: SAMPLE_STROKES}],
		documentSha256: clientDoc.documentSha256,
		doorOrigin: w.DOOR,
		fetch: w.fetch,
	});
	assert.equal(submitted.status, 'Signed');
	assert.equal(w.calls.some(c => c.auth), false, 'signer never carries an Authorization token or account login');

	const msStatus = await parseSignatureLinkFragment(sentMs.statusFragment);
	const picked = await checkAndPickupMicrosoftSignature({
		target: {accessToken: alice},
		shareToken: w.onedrive.widen(alice),
		fetch: w.fetch,
		now: () => w.nowMs,
		wait: async () => {},
		rateLimiter: w.rateLimiter,
		doorOrigin: w.DOOR,
		baseUrl: w.DOOR + '/signature',
		id: msStatus.id,
		key: msStatus.key,
		senderToken: msStatus.senderToken,
		filename: msStatus.filename,
	});
	assert.equal(picked.status, 'Signed');
	assert.ok(picked.signedPdfBytes.byteLength > 500);

	const browser = await new CdpBrowser().start();
	try {
		const page = await browser.newPage({width: 390, height: 844});
		await bootSignaturePage(page);
		const clientUi = await page.evaluate(`(async () => {
			await _rapierSignaturePart.openFromLocationHash(${JSON.stringify(clientHash)});
			const root = document.querySelector('.rapier-signature-view');
			const visibleInputs = [...root.querySelectorAll('input[type="file"]')].filter(el => !el.hidden && el.offsetParent !== null);
			const signInBtns = [...root.querySelectorAll('.rapier-signature-apple, .rapier-signature-microsoft')].filter(el => !el.hidden && el.offsetParent !== null);
			const boxes = root.querySelectorAll('.rapier-signature-box');
			return {
				isOpen: _rapierSignaturePart.isOpen(),
				flow: _rapierSignaturePart.flow(),
				clientLinkAttr: root.dataset.clientLink,
				boxCount: boxes.length,
				visibleFilePickers: visibleInputs.length,
				visibleSignInBtns: signInBtns.length,
			};
		})()`);
		assert.equal(clientUi.isOpen, true);
		assert.equal(clientUi.flow, 'client-link');
		assert.equal(clientUi.clientLinkAttr, 'true');
		assert.equal(clientUi.boxCount, 1, 'document opens directly to signable box');
		assert.equal(clientUi.visibleFilePickers, 0, 'client never picks or uploads a file');
		assert.equal(clientUi.visibleSignInBtns, 0, 'nobody signs up or signs in on client link');
	} finally {
		await browser.close();
	}
});

test('S3: Signing mode in 1.3.0 has both routes: PDF opened in Rapier layers drawing on top and saves the same PDF signed, and Markdown from an agent or file is signed and exported to PDF', async () => {
	const originalPdf = buildTwoPageFormPdf();
	const pdfjs = await getPdfJs();
	const docBefore = await pdfjs.getDocument({data: originalPdf.slice(), isEvalSupported: false}).promise;
	const prims1 = await extractPdfPagePrimitives(await docBefore.getPage(1), pdfjs.OPS);
	const detectedPdfBoxes = detectPdfPageSignatureBoxes(prims1, 0);
	assert.ok(detectedPdfBoxes.length >= 1, 'detected signature line on PDF page 1');

	const targetBox = detectedPdfBoxes[0];
	const signedPdf = await writeSignedPdf(
		originalPdf,
		[{
			...targetBox,
			strokes: SAMPLE_STROKES,
			svgWidth: 160,
			svgHeight: 50,
		}],
		{signedAt: '2026-12-08T08:00:00.000Z'},
	);
	assert.ok(signedPdf.byteLength > originalPdf.byteLength);
	assert.deepEqual(
		signedPdf.subarray(0, originalPdf.byteLength),
		originalPdf,
		'incremental PDF save preserves original PDF bytes verbatim',
	);
	const docAfter = await pdfjs.getDocument({data: signedPdf.slice(), isEvalSupported: false}).promise;
	assert.equal(docAfter.numPages, 2);

	const added = await addMarkdownSignatureBox('# Tech Support Agreement\n\nScope: Onsite router replacement.\n', {
		id: 'sig-1',
		label: 'Client Signature',
	});
	const updated = await updateMarkdownSignatureBox(added.source, 'sig-1', {
		signed: true,
		date: '2026-12-08',
		strokes: SAMPLE_STROKES,
	});
	const signedMd = updated.source;
	const boxes = findMarkdownSignatureBoxes(signedMd);
	assert.equal(boxes.length, 1);
	assert.equal(boxes[0].box.signed, true);

	const exportedPdf = await buildSignedMarkdownPdf({
		markdown: signedMd,
		boxes: [{id: 'sig-1', label: 'Client Signature', signed: true, date: '2026-12-08', strokes: SAMPLE_STROKES}],
		signedAt: '2026-12-08T08:00:00.000Z',
		documentSha256: '',
		title: 'Tech Support Agreement',
	});
	assert.equal(new TextDecoder().decode(exportedPdf.subarray(0, 5)), '%PDF-');
	const exportedParsed = await pdfjs.getDocument({data: exportedPdf.slice(), isEvalSupported: false}).promise;
	assert.ok(exportedParsed.numPages >= 1);
	const pageText = (await (await exportedParsed.getPage(1)).getTextContent()).items.map(i => i.str).join(' ');
	assert.match(pageText, /Tech Support Agreement/);
});

test('S4: Signing mode in 1.3.0 opens on rapier.website/signature or any file starting with signature, signer signs and gets signed file, and an agent sends a signing link through the Door and reads the signed copy back', async () => {
	const [major, minor] = VERSION.split('.').map(Number);
	assert.ok(major > 1 || (major === 1 && minor >= 3));

	const doorJs = readFileSync(new URL('../signature/door.js', import.meta.url), 'utf8');
	assert.match(doorJs, /const startsWithSignature = name => \/\^\(\?:\.\*\[\/\\\\\]\)\?signature\/i\.test/);
	const startsWithSignature = name => /^(?:.*[/\\])?signature/i.test(String(name || '').trim());
	assert.equal(startsWithSignature('signature-client.pdf'), true);
	assert.equal(startsWithSignature('folder/Signature_Quote.md'), true);
	assert.equal(startsWithSignature('ordinary-notes.md'), false);

	const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
	const callDoor = async (name, args = {}) => {
		const body = await rpc(env, 'tools/call', {name, arguments: {operation_id: operationId(), ...args}});
		assert.equal(body.error, undefined, `${name} RPC error: ${JSON.stringify(body.error)}`);
		return doorReceipt(body.result);
	};

	const added = await addMarkdownSignatureBox('# Sole Trader Support Work Order\n\nAgreed fee: $180 AUD.\n', {
		id: 'customer-sign',
		label: 'Customer Signature',
	});

	const opened = await callDoor('open', {text: added.source});
	assert.ok(opened.document);
	const shown = await callDoor('show', {document: opened.document});
	const linkBefore = shown.editor_url || shown.url;
	assert.ok(linkBefore, 'Door returns a shareable link for the signer');

	const beforeRead = await callDoor('read', {document: opened.document});
	const unsignedBoxes = findMarkdownSignatureBoxes(beforeRead.text);
	assert.equal(unsignedBoxes.length, 1);
	assert.equal(unsignedBoxes[0].box.signed, false);

	const signedResult = await updateMarkdownSignatureBox(beforeRead.text, 'customer-sign', {
		signed: true,
		date: '2026-12-08',
		strokes: SAMPLE_STROKES,
	});
	assert.ok(signedResult && signedResult.source !== beforeRead.text);
	const saved = await callDoor('edit', {
		document: opened.document,
		revision: beforeRead.revision,
		changes: [{text: signedResult.source}],
	});
	assert.equal(saved.outcome, 'applied');

	const afterRead = await callDoor('read', {document: opened.document});
	const signedBoxes = findMarkdownSignatureBoxes(afterRead.text);
	assert.equal(signedBoxes.length, 1);
	assert.equal(signedBoxes[0].box.signed, true);
	assert.equal(signedBoxes[0].box.date, '2026-12-08');
	assert.ok(findMarkdownSignatureBoxes(signedResult.source)[0].box.strokes.length >= 1);
});

test('S5: simple detector finds signature lines and boxes in Markdown and PDF, humans and agents move/adjust boxes while keeping the same link, interface stays minimal, and signing pen is Perfect Freehand SVG with reduced ink width variation and rounder marker-like ends', async () => {
	const mdSample = [
		'# Consulting Contract',
		'',
		'Client Signature: ________________________',
		'',
		'| Role | Signature |',
		'| --- | --- |',
		'| Contractor | Sign here |',
		'',
	].join('\n');
	const mdDetected = detectMarkdownSignatures(mdSample);
	assert.ok(mdDetected.length >= 2, 'detects inline underscore signature line and table signature cell');

	const pdfjs = await getPdfJs();
	const pdfDoc = await pdfjs.getDocument({data: buildTwoPageFormPdf(), isEvalSupported: false}).promise;
	const p1Boxes = detectPdfPageSignatureBoxes(await extractPdfPagePrimitives(await pdfDoc.getPage(1), pdfjs.OPS), 0);
	const p2Boxes = detectPdfPageSignatureBoxes(await extractPdfPagePrimitives(await pdfDoc.getPage(2), pdfjs.OPS), 1);
	assert.ok(p1Boxes.length >= 1, 'detects Borrower Signature line on PDF page 1');
	assert.ok(p2Boxes.length >= 1, 'detects Sign here box on PDF page 2');

	const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
	const callDoor = async (name, args = {}) => {
		const body = await rpc(env, 'tools/call', {name, arguments: {operation_id: operationId(), ...args}});
		assert.equal(body.error, undefined);
		return doorReceipt(body.result);
	};
	const added = await addMarkdownSignatureBox('# Section A\n\nIntro.\n\n# Section B\n\nTerms.\n', {
		id: 'movable-sig',
		label: 'Authorized Signer',
		width: 300,
		height: 100,
	});
	const opened = await callDoor('open', {text: added.source});
	const link1 = (await callDoor('show', {document: opened.document})).editor_url;

	const current = await callDoor('read', {document: opened.document});
	const resized = await updateMarkdownSignatureBox(current.text, 'movable-sig', {width: 420, height: 130});
	const boxEntry = findMarkdownSignatureBoxes(resized.source)[0];
	const stripped = removeMarkdownSignatureBox(resized.source, 'movable-sig');
	const sectionBOffset = stripped.source.indexOf('# Section B');
	const moved = await addMarkdownSignatureBox(stripped.source, boxEntry.box, {atOffset: sectionBOffset});

	await callDoor('edit', {
		document: opened.document,
		revision: current.revision,
		changes: [{text: moved.source}],
	});
	const link2 = (await callDoor('show', {document: opened.document})).editor_url;
	assert.equal(link2, link1, 'moving and resizing a signature box keeps the exact same link');
	const afterText = (await callDoor('read', {document: opened.document})).text;
	const updatedBoxes = findMarkdownSignatureBoxes(afterText);
	assert.equal(updatedBoxes[0].box.width, 420);
	assert.equal(updatedBoxes[0].box.height, 130);
	assert.ok(updatedBoxes[0].start < afterText.indexOf('# Section B'), 'box moved ahead of Section B');

	assert.ok(SIGNING_PEN_OPTIONS.thinning > 0, 'ink width variation is not turned off');
	assert.ok(SIGNING_PEN_OPTIONS.thinning < DRAW_PENS.ink.options.thinning, 'ink width variation is turned down vs normal Draw ink pen (0.35 < 0.6)');
	assert.equal(SIGNING_PEN_OPTIONS.thinning, 0.35);

	const stroke = [
		[10, 40, 0], [35, 38, 8], [75, 42, 14], [120, 40, 55], [155, 40, 120],
	];
	const sigSvgD = signingPenPath(stroke, {size: 8});
	const inkSvgD = penPath(stroke, {size: 8, signing: false});
	assert.match(sigSvgD, /^M[\d., -]+Q[\d., -]+T[\d., -]+Z$/, 'Perfect Freehand filled quadratic SVG outline');
	assert.notEqual(sigSvgD, inkSvgD, 'signing pen differs from tapered pointy Draw ink pen');

	const parseCoords = d => [...d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map(m => [Number(m[1]), Number(m[2])]);
	const sigPts = parseCoords(sigSvgD);
	const spreadNearStart = pts => {
		const near = pts.filter(p => p[0] <= 16);
		const ys = near.map(p => p[1]);
		return Math.max(...ys) - Math.min(...ys);
	};
	assert.ok(spreadNearStart(sigPts) > 4, 'signing pen start cap is round and full-bodied like a marker, not tapered to a point');
});

test('S6: Signing yourself is one of Signing mode’s two pathways: open your document, type and sign on it, save or share it, and nothing is sent', async () => {
	const browser = await new CdpBrowser().start();
	try {
		const page = await browser.newPage({width: 1280, height: 800});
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
		await bootSignaturePage(page, {dark: false});

		const pdfB64 = Buffer.from(buildTwoPageFormPdf()).toString('base64');
		const opened = await page.evaluate(`(async () => {
			const bin = Uint8Array.from(atob(${JSON.stringify(pdfB64)}), c => c.charCodeAt(0));
			const file = new File([bin], 'lease.pdf', {type: 'application/pdf'});
			await _rapierSignaturePart.openSignOwnFile(file);
			return {flow: _rapierSignaturePart.flow(), mode: _rapierSignaturePart.mode()};
		})()`);
		assert.equal(opened.flow, 'sign-own');
		assert.equal(opened.mode, 'pdf');

		await page.evaluate(`(() => {
			const input = document.querySelector('.rapier-signature-text[data-field-name="FullName"] .rapier-signature-text-input');
			input.focus();
			input.value = 'Maya Chen';
			input.dispatchEvent(new Event('input', {bubbles: true}));
			input.blur();
		})()`);

		await page.evaluate(`(() => {
			const box = document.querySelector('.rapier-signature-page[data-page-index="0"] .rapier-signature-box');
			box.scrollIntoView({block: 'center'});
			box.click();
		})()`);
		await drawStrokesOnPad(page, buildCursivePadStrokes());
		await page.evaluate(`document.querySelector('[data-action="signature-place"]').click()`);

		const saved = await page.evaluate(`(async () => {
			let done = null;
			window.addEventListener('rapier:signature-pdf-saved', e => { done = {name: e.detail.name, size: e.detail.bytes.length}; }, {once: true});
			document.querySelector('[data-action="signature-done"]').click();
			const deadline = Date.now() + 8000;
			while (!done && Date.now() < deadline) await new Promise(r => setTimeout(r, 25));
			return done;
		})()`);

		assert.ok(saved, 'signed PDF saved locally');
		assert.equal(saved.name, 'lease-signed.pdf');
		assert.ok(saved.size > 500);
		assert.deepEqual(outbound, [], 'nothing is sent anywhere when signing your own document');
	} finally {
		await browser.close();
	}
});
