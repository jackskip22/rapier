// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import '../agent/markdown-server.mjs';
import {normalizeSVG} from '../images/assets.mjs';
import {inkForPaper} from '../images/inspection.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';
import {fencedBlocks} from '../agent/text-surface.mjs';
import {
	buildSignatureSVG,
	readSignatureSVG,
	isSignatureDataUrl,
	findMarkdownSignatureBoxes,
	markdownHasEmptySignatureBox,
	addMarkdownSignatureBox,
	updateMarkdownSignatureBox,
	removeMarkdownSignatureBox,
} from '../signature/box.mjs';

const SAMPLE_STROKES = [
	[[24, 78, 0], [42, 26, 35], [58, 76, 72], [36, 54, 108], [86, 52, 145], [122, 70, 185]],
	[[148, 74, 240], [156, 28, 275], [174, 62, 310], [192, 26, 345], [206, 74, 385]],
];

test('signature box SVG model roundtrips empty and signed states, preserves date, and passes SVG sanitizer and dark-paper ink', () => {
	const emptySvg = buildSignatureSVG({id: 'buyer_1', label: 'Buyer & Co.', width: 340, height: 110});
	const emptyRead = readSignatureSVG(emptySvg);
	assert.deepEqual(emptyRead, {
		v: 1,
		id: 'buyer_1',
		label: 'Buyer & Co.',
		width: 340,
		height: 110,
		signed: false,
		date: '',
		strokes: [],
	});
	assert.equal(emptySvg.includes('data-signature-ink'), false);

	const signedSvg = buildSignatureSVG({
		id: 'buyer_1',
		label: 'Buyer & Co.',
		width: 340,
		height: 110,
		signed: true,
		date: '2026-12-08',
		strokes: SAMPLE_STROKES,
	});
	assert.ok(signedSvg.includes('data-signature-ink="1"'), 'signed SVG carries vector stroke paths');
	assert.ok(signedSvg.includes('>2026-12-08</text>'), 'signed SVG displays date signed');
	assert.ok(signedSvg.includes('>Buyer &amp; Co.</text>'), 'signed SVG displays escaped label');

	const sanitized = new TextDecoder().decode(normalizeSVG(new TextEncoder().encode(signedSvg)));
	const signedRead = readSignatureSVG(sanitized);
	assert.equal(signedRead.signed, true);
	assert.equal(signedRead.date, '2026-12-08');
	assert.equal(signedRead.label, 'Buyer & Co.');
	assert.equal(signedRead.strokes.length, 2);

	const darkSvg = inkForPaper(sanitized, {dark: true, paperInk: '#fafafa'});
	assert.ok(darkSvg.includes('<style>[fill="#121212"]{fill:#fafafa}'), 'dark paper activates dark ink rules without media wrapper');
	const printSvg = inkForPaper(sanitized, {dark: false});
	assert.equal(printSvg.includes('prefers-color-scheme:dark'), false, 'print/Word light paper strips dark media rule');

	const dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(signedSvg, 'utf8').toString('base64');
	assert.equal(isSignatureDataUrl(dataUrl), true);
	assert.equal(isSignatureDataUrl(dataUrl, true), true);
	assert.equal(isSignatureDataUrl(dataUrl, false), false);
});

test('Markdown signature boxes support add, move, resize (md-layout:v1), sign, clear, and delete', async () => {
	let doc = '# Consulting Agreement\n\nAgreed by the parties below.\n';
	assert.equal(markdownHasEmptySignatureBox(doc), false);

	const added1 = await addMarkdownSignatureBox(doc, {
		id: 'client',
		label: 'Client signature',
		width: 320,
		height: 110,
		layout: {width: 50},
	});
	doc = added1.source;
	assert.equal(markdownHasEmptySignatureBox(doc), true);
	assert.ok(doc.includes('<!--md-layout:v1 width=50%-->'));

	const added2 = await addMarkdownSignatureBox(doc, {
		id: 'witness',
		label: 'Witness',
		layout: {width: 45, x: 55},
	});
	doc = added2.source;
	let boxes = findMarkdownSignatureBoxes(doc);
	assert.equal(boxes.length, 2);
	assert.deepEqual(boxes.map(b => b.id), ['client', 'witness']);
	assert.equal(boxes[1].layoutProps.width, 45);
	assert.equal(boxes[1].layoutProps.x, 55);

	const signed1 = await updateMarkdownSignatureBox(doc, 'client', {
		signed: true,
		date: '2026-12-08',
		strokes: SAMPLE_STROKES,
	});
	doc = signed1.source;
	assert.equal(markdownHasEmptySignatureBox(doc), true, 'second box is still empty');

	const moved2 = await updateMarkdownSignatureBox(doc, 'witness', {
		width: 360,
		height: 120,
		layout: {align: 'right', width: 60},
		signed: true,
		date: '2026-12-08',
		strokes: [SAMPLE_STROKES[0]],
	});
	doc = moved2.source;
	assert.equal(markdownHasEmptySignatureBox(doc), false, 'all boxes are now signed');

	boxes = findMarkdownSignatureBoxes(doc);
	assert.equal(boxes.length, 2);
	assert.equal(boxes[0].box.signed, true);
	assert.equal(boxes[0].box.date, '2026-12-08');
	assert.equal(boxes[1].box.width, 360);
	assert.equal(boxes[1].layout, '<!--md-layout:v1 align=right width=60%-->');

	const assetBefore = boxes[1].assetLabel;
	const removed = removeMarkdownSignatureBox(doc, 'witness');
	doc = removed.source;
	assert.equal(findMarkdownSignatureBoxes(doc).length, 1);
	assert.equal(doc.includes('[' + assetBefore + ']:'), false, 'deleted signature box retires its SVG definition');
});

test('Door agent creates document with signature boxes, human signs keeping same workspace, and agent reads signed revision back', async () => {
	const state = createState({
		documentId: 'doc_sig_test',
		filename: 'agreement.md',
		docKind: 'markdown',
		text: '# Engagement Letter\n\nTerms accepted:\n',
	});
	let clock = 1765180000000;
	let idSeq = 1;
	const kernel = createKernel({
		state,
		clock: () => (clock += 10),
		mintId: prefix => prefix + (idSeq++),
	});
	const agent = {actor: 'agent', principal: 'agent:claude', agent: 'claude'};

	const initialRead = await kernel.invoke('read', {}, agent);
	assert.equal(initialRead.revision, 0);

	const fenceInsert = [
		'',
		'```rapier-signature id=client label="Client signature"',
		'{}',
		'```',
		'<!--md-layout:v1 width=50%-->',
		'',
		'```rapier-signature id=advisor label="Advisor signature"',
		'```',
		'',
	].join('\n');

	const edited = await kernel.invoke('edit', {
		revision: initialRead.revision,
		changes: [{after: 'Terms accepted:', insert: fenceInsert}],
	}, agent);
	assert.equal(edited.outcome, 'applied');

	assert.ok(kernel.snapshot().text.includes('<!-- rapier-block:client rapier-signature -->'));
	assert.ok(kernel.snapshot().text.includes('<!-- rapier-block:advisor rapier-signature -->'));
	assert.ok(kernel.snapshot().text.includes('<!--md-layout:v1 width=50%-->'));
	assert.equal(markdownHasEmptySignatureBox(kernel.snapshot().text), true);

	const beforeSigning = await kernel.invoke('read', {}, agent);
	const emptyFences = fencedBlocks(beforeSigning.text).filter(b => b.kind === 'rapier-signature');
	assert.equal(emptyFences.length, 2);
	assert.equal(JSON.parse(emptyFences[0].body).signed, false);
	assert.equal(emptyFences[0].layout, '<!--md-layout:v1 width=50%-->');

	let signedSource = (await updateMarkdownSignatureBox(kernel.snapshot().text, 'client', {
		signed: true,
		date: '2026-12-08',
		strokes: SAMPLE_STROKES,
	})).source;
	signedSource = (await updateMarkdownSignatureBox(signedSource, 'advisor', {
		signed: true,
		date: '2026-12-08',
		strokes: [SAMPLE_STROKES[1]],
	})).source;

	kernel.reconcile({text: signedSource});

	assert.equal(kernel.snapshot().documentId, 'doc_sig_test', 'document identity and link stay unchanged');
	assert.equal(markdownHasEmptySignatureBox(kernel.snapshot().text), false);

	const afterSigning = await kernel.invoke('read', {}, agent);
	assert.ok(afterSigning.revision > edited.revision);
	const signedFences = fencedBlocks(afterSigning.text).filter(b => b.kind === 'rapier-signature');
	assert.equal(signedFences.length, 2);
	assert.equal(signedFences[0].attrs.id, 'client');
	assert.equal(signedFences[0].attrs.signed, '2026-12-08');
	assert.deepEqual(JSON.parse(signedFences[0].body), {
		signed: true,
		date: '2026-12-08',
		width: 320,
		height: 110,
		strokes: 2,
	});
	assert.equal(signedFences[1].attrs.id, 'advisor');
	assert.equal(signedFences[1].attrs.signed, '2026-12-08');

	const resized = await kernel.invoke('edit', {
		revision: afterSigning.revision,
		changes: [{
			old: '<!--md-layout:v1 width=50%-->',
			new: '<!--md-layout:v1 width=65%-->',
		}],
	}, agent);
	assert.equal(resized.outcome, 'applied');
	const boxesAfterResize = findMarkdownSignatureBoxes(kernel.snapshot().text);
	assert.equal(boxesAfterResize[0].box.signed, true, 'resizing via Door preserves signed strokes');
	assert.equal(boxesAfterResize[0].box.strokes.length, 2);
	assert.equal(boxesAfterResize[0].layout, '<!--md-layout:v1 width=65%-->');
});

test('Door open and edit accept guide JSON-id and bare rapier-signature fences, preserve signing editor_url on edit, and keep integer line count on fenced open', async () => {
	const {stubRuntime, realBudgetBinding, rpc, doorReceipt} = await import('./witnesses/_hosted-lib.mjs');
	const {guideResult} = await import('../agent/guide.mjs');
	const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});

	const blocksGuide = guideResult({topic: 'blocks'}).instructions;
	assert.equal(blocksGuide.includes('signedAt'), false, 'blocks guide names real date and strokes fields, not signedAt');
	const guideFence = blocksGuide.match(/```rapier-signature[^\n]*\n[\s\S]*?```/)?.[0];
	assert.ok(guideFence, 'blocks guide includes rapier-signature fence');

	const opened = doorReceipt((await rpc(env, 'tools/call', {
		name: 'open',
		arguments: {
			filename: 'nda.md',
			text: '# NDA\n\nAgreed.\n\n```rapier-signature\n{"id":"sig_json","label":"Party A"}\n```\n\n```rapier-signature\n```\n',
		},
	})).result);
	assert.equal(opened.outcome, 'created');
	assert.equal(typeof opened.lines, 'number', 'fenced open keeps integer document line count');
	assert.equal(opened.signing_ready, true);
	assert.match(opened.editor_url, /\/d\/w[su]_/);
	assert.equal(opened.blocks, undefined, 'complete fenced open avoids duplicating canonical blocks beside text');

	const plainOpen = doorReceipt((await rpc(env, 'tools/call', {
		name: 'open',
		arguments: {filename: 'sow.md', text: '# Statement of Work\n\nScope agreed.\n'},
	})).result);
	const editedSig = doorReceipt((await rpc(env, 'tools/call', {
		name: 'edit',
		arguments: {
			document: plainOpen.document,
			revision: plainOpen.revision,
			changes: [{after: 'Scope agreed.', insert: '\n\n' + guideFence}],
		},
	})).result);
	assert.equal(editedSig.outcome, 'applied');
	assert.equal(editedSig.signing_ready, true);
	assert.equal(editedSig.editor_url, plainOpen.editor_url);
});
